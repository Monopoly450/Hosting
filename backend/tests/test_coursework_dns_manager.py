"""Автоматизированный набор модульных и интеграционных тестов пакета dns_manager.

Покрывает все 12 проверочных сценариев Таблицы 10 курсовой работы:
1. Создание записей поддерживаемых типов (A, AAAA, CNAME, MX, TXT, SRV, NS, CAA)
2. Изменение и удаление корневых (@) и поддоменных записей
3. Идемпотентное обновление (upsert) без создания дубликатов и лишних вызовов API
4. Синхронизация локальной БД с Timeweb (ZoneDiffCalculator + DnsSyncService + SyncResult)
5. Валидация некорректных полей (DnsValidationError + привязка ошибок в DnsRecordForm)
6. Выявление межзаписных конфликтов (ZoneConflictChecker: CNAME в @ и совмещение с A)
7. Имитация ошибок авторизации API Timeweb (HTTP 401 и 403 -> DnsAuthError с 1-й попытки)
8. Ограничение частоты запросов HTTP 429 (Retry-After) и повторы при HTTP 503 (attempts=3)
9. Автоматизация по событию и расписанию + оповещения (InApp, Email, Webhook/Telegram)
10. Разграничение ролевого доступа по 4 группам пользователей (HTTP 403 и аудит отказов)
11. Корректность журнала изменений (DnsChangeLog), аудита (UserAuditLog) и шифрования Fernet
12. Расширяемость новым провайдером (OCP: DnsProviderFactory.register) + интеграция с FastAPI/SQLAlchemy
"""

from dataclasses import FrozenInstanceError
from datetime import datetime, timedelta, timezone
import json
import logging
import os
import sys
from typing import Any, Dict, List, Optional

from fastapi.testclient import TestClient
import httpx
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import tempfile

os.environ.setdefault("ADMIN_TOKEN", "test-admin-token-secure-2026")
os.environ.setdefault("AEGIS_SECRET_KEY", "test-aegis-fernet-secret-key-2026")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://postgres:postgres@localhost:5432/aegis")
os.environ.setdefault("IMAGES_DIR", os.path.join(tempfile.gettempdir(), "aegis-test-images"))

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.core.auth import create_access_token, hash_password
from app.core.database import Base
from app.models.models import User
from dns_manager.crypto import ProviderTokenCipher, mask_token
from dns_manager.domain.exceptions import (
    DnsAuthError,
    DnsConflictError,
    DnsPermissionError,
    DnsRateLimitError,
    DnsTransientError,
    DnsValidationError,
    DnsZoneNotFoundError,
)
from dns_manager.domain.models import (
    DnsRecord,
    DnsZoneEntity,
    ProviderConfigEntity,
    RecordType,
    SyncStatus,
    TriggerType,
    build_fqdn,
)
from dns_manager.domain.validators import DnsValidatorRegistry, ZoneConflictChecker
from dns_manager.forms import DnsRecordForm, DnsZoneForm, SyncTriggerForm, TimewebConnectionForm
from dns_manager.infrastructure.memory_repositories import build_in_memory_dns_service
from dns_manager.infrastructure.sa_models import (
    SADnsChangeLog,
    SADnsInAppNotification,
    SADnsRecordModel,
    SADnsUserRoleBinding,
    SADnsZone,
    SASyncResult,
    SATimewebConnection,
    SAUserAuditLog,
)
from dns_manager.infrastructure.sa_repositories import (
    NotificationRepository,
    ProviderConfigRepository,
    RecordRepository,
    RoleBindingRepository,
    SyncResultRepository,
    UserAuditRepository,
    ZoneRepository,
    build_sqlalchemy_dns_service,
)
from dns_manager.providers.base import DnsProvider, RetryPolicy, mask_secret
from dns_manager.providers.cloudflare import CloudflareDnsAdapter
from dns_manager.providers.factory import DnsProviderFactory
from dns_manager.providers.memory import InMemoryDnsProvider
from dns_manager.providers.timeweb import TimewebDnsAdapter
from dns_manager.services.notifications import (
    EmailNotifier,
    InAppNotifier,
    NotificationService,
    WebhookTelegramNotifier,
)
from dns_manager.services.rbac import (
    ROLE_ADMIN,
    ROLE_AUTOMATION,
    ROLE_EDITOR,
    ROLE_VIEWER,
    UserContext,
)
from dns_manager.services.sync import ZoneDiffCalculator
from dns_manager.signals import emit_domain_attached_event, register_domain_event_listener
from dns_manager.tasks import handle_hosting_domain_event, run_scheduled_dns_sync_tick


def _admin_actor() -> UserContext:
    return UserContext.from_groups(user_id=1, username="admin", groups=(ROLE_ADMIN,), ip_address="10.0.0.1")


def _editor_actor() -> UserContext:
    return UserContext.from_groups(user_id=2, username="editor", groups=(ROLE_EDITOR,), ip_address="10.0.0.2")


def _automation_actor() -> UserContext:
    return UserContext.from_groups(user_id=3, username="operator", groups=(ROLE_AUTOMATION,), ip_address="10.0.0.3")


def _viewer_actor() -> UserContext:
    return UserContext.from_groups(user_id=4, username="viewer", groups=(ROLE_VIEWER,), ip_address="10.0.0.4")


# ==============================================================================
# СЦЕНАРИЙ 1: Создание записей всех 8 типов (A, AAAA, CNAME, MX, TXT, SRV, NS, CAA)
# и неизменяемость доменных объектов (Value Object)
# ==============================================================================


@pytest.mark.parametrize(
    "rtype,subdomain,value,ttl,priority,weight,port",
    [
        ("A", "@", "203.0.113.10", 300, None, None, None),
        ("AAAA", "ipv6", "2001:db8::10", 600, None, None, None),
        ("CNAME", "www", "app.example.ru", 300, None, None, None),
        ("MX", "@", "mx1.timeweb.ru", 3600, 10, None, None),
        ("TXT", "@", "v=spf1 include:_spf.timeweb.ru ~all", 300, None, None, None),
        ("SRV", "_sip._tcp", "sip.example.ru", 600, 10, 20, 5060),
        ("NS", "sub", "ns1.timeweb.org", 3600, None, None, None),
        ("CAA", "@", '0 issue "letsencrypt.org"', 3600, None, None, None),
    ],
)
def test_scenario_1_create_all_8_record_types_via_form_and_service(
    rtype, subdomain, value, ttl, priority, weight, port
):
    provider = InMemoryDnsProvider(zones=["example.ru"])
    svc = build_in_memory_dns_service(provider_override=provider)
    actor = _editor_actor()
    zone = svc.create_or_update_zone(actor, name="example.ru")

    form = DnsRecordForm(
        {
            "record_type": rtype,
            "subdomain": subdomain,
            "value": value,
            "ttl": ttl,
            "priority": priority,
            "weight": weight,
            "port": port,
        },
        zone_name=zone.name,
        existing_records=svc.record_repo.list_by_zone(zone.id),
    )
    assert form.is_valid(), f"Ошибки формы для {rtype}: {form.errors}"
    assert form.domain_record is not None

    res = svc.save_record(actor, zone.id, form.domain_record)
    assert res.status == "success"
    assert res.record is not None
    assert res.record.remote_id is not None

    rows = svc.record_repo.list_rows_by_zone(zone.id)
    assert len(rows) == 1
    assert rows[0]["sync_status"] == SyncStatus.SYNCED.value
    assert rows[0]["type"] == rtype

    remote = provider.list_records("example.ru")
    assert len(remote) == 1
    assert remote[0].rtype_str == rtype


def test_scenario_1_dns_record_is_immutable_and_normalizes_attributes():
    rec = DnsRecord(
        fqdn="WWW.Example.RU.",
        subdomain="",
        rtype="cname",  # type: ignore[arg-type]
        value="Target.Example.RU.",
        ttl=300,
    )
    assert rec.fqdn == "www.example.ru"
    assert rec.subdomain == "@"
    assert rec.rtype == RecordType.CNAME
    assert rec.value == "target.example.ru"

    restored = DnsRecord.from_dict(rec.to_dict())
    assert restored.canonical_key() == rec.canonical_key()

    with pytest.raises(FrozenInstanceError):
        rec.value = "mutated.example.ru"  # type: ignore[misc]


def test_scenario_1_timeweb_adapter_root_record_omits_subdomain_and_sends_srv_fields():
    captured_bodies: List[Dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            body = json.loads(request.content.decode("utf-8"))
            captured_bodies.append(body)
            return httpx.Response(
                201,
                json={
                    "dns_record": {
                        "id": 100 + len(captured_bodies),
                        "type": body["type"],
                        "ttl": body["ttl"],
                        "data": {
                            "subdomain": body.get("subdomain", ""),
                            "value": body["value"],
                            "priority": body.get("priority"),
                            "weight": body.get("weight"),
                            "port": body.get("port"),
                        },
                    }
                },
            )
        return httpx.Response(200, json={"dns_records": []})

    adapter = TimewebDnsAdapter(
        token="tw_secret_token_123456",
        http_transport=httpx.MockTransport(handler),
    )
    root_a = adapter.create_record(
        "example.ru",
        DnsRecord(fqdn="example.ru", subdomain="@", rtype=RecordType.A, value="198.51.100.5", ttl=300),
    )
    srv = adapter.create_record(
        "example.ru",
        DnsRecord(
            fqdn="_xmpp._tcp.example.ru",
            subdomain="_xmpp._tcp",
            rtype=RecordType.SRV,
            value="im.example.ru",
            ttl=600,
            priority=5,
            weight=10,
            port=5222,
        ),
    )
    assert "subdomain" not in captured_bodies[0]
    assert root_a.subdomain == "@"
    assert captured_bodies[1]["subdomain"] == "_xmpp._tcp"
    assert captured_bodies[1]["priority"] == 5
    assert captured_bodies[1]["weight"] == 10
    assert captured_bodies[1]["port"] == 5222
    assert srv.remote_id == "102"


# ==============================================================================
# СЦЕНАРИЙ 2: Изменение и удаление корневой (@) и поддоменной записей
# ==============================================================================


def test_scenario_2_update_and_delete_root_and_subdomain_records():
    provider = InMemoryDnsProvider(zones=["example.ru"])
    svc = build_in_memory_dns_service(provider_override=provider)
    actor = _editor_actor()
    zone = svc.create_or_update_zone(actor, name="example.ru")

    r_root = svc.save_record(
        actor,
        zone.id,
        DnsRecord(fqdn="example.ru", subdomain="@", rtype=RecordType.A, value="203.0.113.1", ttl=300),
    ).record
    r_sub = svc.save_record(
        actor,
        zone.id,
        DnsRecord(fqdn="api.example.ru", subdomain="api", rtype=RecordType.A, value="203.0.113.2", ttl=300),
    ).record
    assert r_root is not None and r_sub is not None

    # Модификация IP и TTL для корня @ и поддомена api
    upd_root = svc.save_record(
        actor,
        zone.id,
        DnsRecord(fqdn="example.ru", subdomain="@", rtype=RecordType.A, value="203.0.113.99", ttl=600),
        record_id=r_root.local_id,
    )
    assert upd_root.changed is True
    assert upd_root.record is not None and upd_root.record.value == "203.0.113.99"
    assert upd_root.record.ttl == 600

    # Смена типа поддоменной записи A -> TXT (ветка пересоздания DELETE + POST)
    upd_sub = svc.save_record(
        actor,
        zone.id,
        DnsRecord(fqdn="api.example.ru", subdomain="api", rtype=RecordType.TXT, value="service=v2", ttl=900),
        record_id=r_sub.local_id,
    )
    assert upd_sub.record is not None and upd_sub.record.rtype == RecordType.TXT

    # Удаление обеих записей
    svc.delete_record(actor, zone.id, r_root.local_id)
    svc.delete_record(actor, zone.id, r_sub.local_id)

    assert svc.record_repo.list_by_zone(zone.id) == []
    assert provider.list_records("example.ru") == []


def test_scenario_2_timeweb_put_fallback_to_delete_post_and_idempotent_404_delete():
    calls: List[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(f"{request.method} {request.url.path}")
        if request.method == "PUT":
            return httpx.Response(405, json={"message": "Method Not Allowed"})
        if request.method == "DELETE" and request.url.path.endswith("/999"):
            return httpx.Response(404, json={"message": "Not Found"})
        if request.method == "DELETE":
            return httpx.Response(204)
        if request.method == "POST":
            body = json.loads(request.content.decode("utf-8"))
            return httpx.Response(
                201,
                json={"dns_record": {"id": 777, "type": body["type"], "ttl": body["ttl"], "data": {"value": body["value"]}}},
            )
        return httpx.Response(200, json={"dns_records": []})

    adapter = TimewebDnsAdapter(token="tw_tok", http_transport=httpx.MockTransport(handler))
    updated = adapter.update_record(
        "example.ru",
        DnsRecord(fqdn="example.ru", subdomain="@", rtype=RecordType.A, value="198.51.100.77", ttl=300, remote_id="55"),
    )
    assert updated.remote_id == "777"
    assert calls[:3] == [
        "PUT /api/v1/domains/example.ru/dns-records/55",
        "DELETE /api/v1/domains/example.ru/dns-records/55",
        "POST /api/v1/domains/example.ru/dns-records",
    ]
    # Повторное удаление отсутствующей записи 404 — идемпотентный False без исключения
    assert adapter.delete_record("example.ru", "999") is False


# ==============================================================================
# СЦЕНАРИЙ 3: Идемпотентное обновление (upsert) без дубликатов и лишних вызовов API
# ==============================================================================


def test_scenario_3_idempotent_upsert_skips_unchanged_and_updates_modified():
    mutating_requests: List[str] = []
    remote_store: List[Dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET" and request.url.path == "/api/v1/domains":
            return httpx.Response(200, json={"domains": [{"fqdn": "example.ru"}]})
        if request.method == "GET" and request.url.path == "/api/v1/domains/example.ru/dns-records":
            return httpx.Response(200, json={"dns_records": remote_store})
        if request.method == "POST":
            mutating_requests.append("POST")
            body = json.loads(request.content.decode("utf-8"))
            created = {
                "id": 301,
                "type": body["type"],
                "ttl": body["ttl"],
                "data": {"subdomain": body.get("subdomain", ""), "value": body["value"]},
            }
            remote_store.append(created)
            return httpx.Response(201, json={"dns_record": created})
        if request.method == "PUT":
            mutating_requests.append("PUT")
            body = json.loads(request.content.decode("utf-8"))
            remote_store[0]["ttl"] = body["ttl"]
            remote_store[0]["data"]["value"] = body["value"]
            return httpx.Response(200, json={"dns_record": remote_store[0]})
        return httpx.Response(200, json={})

    adapter = TimewebDnsAdapter(token="tw_tok", http_transport=httpx.MockTransport(handler))
    target = DnsRecord(fqdn="app.example.ru", subdomain="app", rtype=RecordType.A, value="203.0.113.50", ttl=300)

    first = adapter.upsert(target, zone="example.ru")
    assert first.action == "created" and first.changed is True
    assert mutating_requests == ["POST"]

    # Повтор с теми же данными — НИ ОДНОГО мутирующего запроса к API!
    second = adapter.upsert(target, zone="example.ru")
    assert second.action == "unchanged" and second.changed is False
    assert mutating_requests == ["POST"]
    assert len(remote_store) == 1

    # Повтор с новым IP — ровно один PUT, дубликат не создаётся
    modified = DnsRecord(fqdn="app.example.ru", subdomain="app", rtype=RecordType.A, value="203.0.113.51", ttl=600)
    third = adapter.upsert(modified, zone="example.ru")
    assert third.action == "updated" and third.changed is True
    assert mutating_requests == ["POST", "PUT"]
    assert len(remote_store) == 1


# ==============================================================================
# СЦЕНАРИЙ 4: Синхронизация локальной БД с Timeweb (ZoneDiffCalculator + SyncResult)
# ==============================================================================


def test_scenario_4_zone_diff_and_full_sync_reconciliation():
    provider = InMemoryDnsProvider(zones=["example.ru"])
    # Предварительное состояние на стороне провайдера:
    unchanged_rem = provider.create_record(
        "example.ru",
        DnsRecord(fqdn="example.ru", subdomain="@", rtype=RecordType.TXT, value="v=spf1 ~all", ttl=300),
    )
    stale_rem = provider.create_record(
        "example.ru",
        DnsRecord(fqdn="web.example.ru", subdomain="web", rtype=RecordType.A, value="198.51.100.1", ttl=300),
    )
    orphan_rem = provider.create_record(
        "example.ru",
        DnsRecord(fqdn="old.example.ru", subdomain="old", rtype=RecordType.A, value="198.51.100.99", ttl=300),
    )
    assert orphan_rem.remote_id is not None

    svc = build_in_memory_dns_service(provider_override=provider)
    actor = _editor_actor()
    zone = svc.create_or_update_zone(actor, name="example.ru")

    # Заполняем эталонное состояние в локальной БД:
    # 1) неизменная TXT, 2) обновлённая web A, 3) совершенно новая mail MX (а old отсутствует -> к удалению)
    svc.record_repo.save_synced_record(zone.id, unchanged_rem, SyncStatus.SYNCED.value)
    svc.record_repo.save_synced_record(
        zone.id,
        DnsRecord(
            fqdn="web.example.ru",
            subdomain="web",
            rtype=RecordType.A,
            value="198.51.100.222",
            ttl=600,
            remote_id=stale_rem.remote_id,
        ),
        SyncStatus.PENDING.value,
    )
    svc.record_repo.save_synced_record(
        zone.id,
        DnsRecord(
            fqdn="example.ru",
            subdomain="@",
            rtype=RecordType.MX,
            value="mx.example.ru",
            ttl=3600,
            priority=10,
        ),
        SyncStatus.PENDING.value,
    )

    diff = ZoneDiffCalculator().calculate(
        svc.record_repo.list_by_zone(zone.id),
        provider.list_records("example.ru"),
    )
    assert len(diff.to_create) == 1
    assert len(diff.to_update) == 1
    assert len(diff.to_delete) == 1
    assert len(diff.unchanged) == 1

    report = svc.sync_zone(actor, zone.id)
    assert report.status == "success"
    assert report.created_cnt == 1
    assert report.updated_cnt == 1
    assert report.deleted_cnt == 1
    assert report.unchanged_cnt == 1

    saved_results = svc.sync_result_repo.list_recent(zone_id=zone.id)
    assert len(saved_results) == 1
    assert saved_results[0]["created_cnt"] == 1
    assert len(provider.list_records("example.ru")) == 3


def test_scenario_4_initial_import_when_local_zone_is_empty():
    provider = InMemoryDnsProvider(zones=["import.ru"])
    provider.create_record(
        "import.ru",
        DnsRecord(fqdn="import.ru", subdomain="@", rtype=RecordType.A, value="203.0.113.7", ttl=300),
    )
    svc = build_in_memory_dns_service(provider_override=provider)
    actor = _editor_actor()
    zone = svc.create_or_update_zone(actor, name="import.ru")

    report = svc.sync_zone(actor, zone.id)
    assert report.status == "success"
    assert report.unchanged_cnt == 1
    assert len(svc.record_repo.list_by_zone(zone.id)) == 1


# ==============================================================================
# СЦЕНАРИЙ 5: Обработка некорректных значений полей (DnsValidationError + форма)
# ==============================================================================


@pytest.mark.parametrize(
    "payload,expected_field",
    [
        ({"record_type": "A", "subdomain": "@", "value": "999.10.20.30", "ttl": 300}, "value"),
        ({"record_type": "A", "subdomain": "@", "value": "2001:db8::1", "ttl": 300}, "value"),
        ({"record_type": "AAAA", "subdomain": "@", "value": "not-an-ipv6", "ttl": 300}, "value"),
        ({"record_type": "AAAA", "subdomain": "@", "value": "203.0.113.1", "ttl": 300}, "value"),
        ({"record_type": "CNAME", "subdomain": "www", "value": "bad domain name!", "ttl": 300}, "value"),
        ({"record_type": "CNAME", "subdomain": "www", "value": "203.0.113.1", "ttl": 300}, "value"),
        ({"record_type": "A", "subdomain": "@", "value": "203.0.113.1", "ttl": 15}, "ttl"),
        ({"record_type": "A", "subdomain": "@", "value": "203.0.113.1", "ttl": 900000}, "ttl"),
        ({"record_type": "MX", "subdomain": "@", "value": "mx.example.ru", "ttl": 300, "priority": None}, "priority"),
        ({"record_type": "MX", "subdomain": "@", "value": "mx.example.ru", "ttl": 300, "priority": 70000}, "priority"),
        ({"record_type": "SRV", "subdomain": "invalid_srv", "value": "sip.example.ru", "ttl": 300, "priority": 10, "weight": 10, "port": 5060}, "subdomain"),
        ({"record_type": "SRV", "subdomain": "_sip._tcp", "value": "sip.example.ru", "ttl": 300, "priority": 10, "weight": 10, "port": 0}, "port"),
        ({"record_type": "NS", "subdomain": "sub", "value": "203.0.113.1", "ttl": 300}, "value"),
        ({"record_type": "CAA", "subdomain": "@", "value": "999 badtag val", "ttl": 300}, "value"),
        ({"record_type": "TXT", "subdomain": "@", "value": "", "ttl": 300}, "value"),
    ],
)
def test_scenario_5_invalid_fields_rejected_before_network_and_bound_to_form_field(payload, expected_field):
    network_called = False

    def fail_if_called(request: httpx.Request) -> httpx.Response:
        nonlocal network_called
        network_called = True
        return httpx.Response(500)

    adapter = TimewebDnsAdapter(token="tw_tok", http_transport=httpx.MockTransport(fail_if_called))
    svc = build_in_memory_dns_service(provider_override=adapter)
    actor = _editor_actor()
    zone = svc.create_or_update_zone(actor, name="example.ru")

    form = DnsRecordForm(payload, zone_name=zone.name)
    assert form.is_valid() is False
    assert expected_field in form.errors, f"Ожидалась ошибка у поля {expected_field}, получено: {form.errors}"
    assert network_called is False


def test_scenario_5_direct_service_call_raises_dns_validation_error_without_network():
    network_called = False

    def fail_if_called(request: httpx.Request) -> httpx.Response:
        nonlocal network_called
        network_called = True
        return httpx.Response(500)

    adapter = TimewebDnsAdapter(token="tw_tok", http_transport=httpx.MockTransport(fail_if_called))
    svc = build_in_memory_dns_service(provider_override=adapter)
    actor = _editor_actor()
    zone = svc.create_or_update_zone(actor, name="example.ru")

    bad_rec = DnsRecord(fqdn="example.ru", subdomain="@", rtype=RecordType.A, value="300.400.500.600", ttl=300)
    with pytest.raises(DnsValidationError) as exc_info:
        svc.save_record(actor, zone.id, bad_rec)
    assert exc_info.value.field == "value"
    assert network_called is False


# ==============================================================================
# СЦЕНАРИЙ 6: Выявление межзаписных конфликтов (ZoneConflictChecker)
# ==============================================================================


def test_scenario_6_cname_in_zone_root_is_blocked():
    checker = ZoneConflictChecker()
    cname_at_root = DnsRecord(
        fqdn="example.ru",
        subdomain="@",
        rtype=RecordType.CNAME,
        value="target.example.com",
    )
    with pytest.raises(DnsConflictError, match="корне доменной зоны"):
        checker.check(cname_at_root, [])


def test_scenario_6_cname_cannot_coexist_with_a_record_in_both_directions():
    provider = InMemoryDnsProvider(zones=["example.ru"])
    svc = build_in_memory_dns_service(provider_override=provider)
    actor = _editor_actor()
    zone = svc.create_or_update_zone(actor, name="example.ru")

    # 1. Создаём запись A на поддомене app
    svc.save_record(
        actor,
        zone.id,
        DnsRecord(fqdn="app.example.ru", subdomain="app", rtype=RecordType.A, value="203.0.113.10"),
    )
    # Попытка добавить CNAME на app -> DnsConflictError
    with pytest.raises(DnsConflictError):
        svc.save_record(
            actor,
            zone.id,
            DnsRecord(fqdn="app.example.ru", subdomain="app", rtype=RecordType.CNAME, value="alias.example.org"),
        )

    # 2. Обратное направление: есть CNAME на blog -> попытка добавить A или TXT на blog -> DnsConflictError
    svc.save_record(
        actor,
        zone.id,
        DnsRecord(fqdn="blog.example.ru", subdomain="blog", rtype=RecordType.CNAME, value="medium.example.org"),
    )
    with pytest.raises(DnsConflictError):
        svc.save_record(
            actor,
            zone.id,
            DnsRecord(fqdn="blog.example.ru", subdomain="blog", rtype=RecordType.A, value="203.0.113.20"),
        )

    # 3. Полный дубликат без флага idempotent блокируется
    with pytest.raises(DnsConflictError):
        svc.save_record(
            actor,
            zone.id,
            DnsRecord(fqdn="app.example.ru", subdomain="app", rtype=RecordType.A, value="203.0.113.10"),
            idempotent=False,
        )


# ==============================================================================
# СЦЕНАРИЙ 7: Имитация ошибок авторизации API (HTTP 401 и 403 без лишних повторов)
# ==============================================================================


@pytest.mark.parametrize("status_code", [401, 403])
def test_scenario_7_auth_error_401_and_403_raises_immediately_without_retries(status_code):
    call_count = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal call_count
        call_count += 1
        return httpx.Response(status_code, json={"message": "Unauthorized token"})

    adapter = TimewebDnsAdapter(
        token="revoked_token",
        retry_policy=RetryPolicy(max_retries=4, sleep_fn=lambda _: None),
        http_transport=httpx.MockTransport(handler),
    )
    svc = build_in_memory_dns_service(provider_override=adapter)
    actor = _editor_actor()
    zone = svc.create_or_update_zone(actor, name="example.ru")

    with pytest.raises(DnsAuthError) as exc_info:
        svc.save_record(
            actor,
            zone.id,
            DnsRecord(fqdn="example.ru", subdomain="@", rtype=RecordType.A, value="203.0.113.5"),
        )

    assert call_count == 1
    assert exc_info.value.attempts == 1
    assert exc_info.value.status_code == status_code

    # Отказ отражён в журнале изменений и в ленте InAppNotifier
    logs = svc.changelog_repo.list_recent()
    assert logs[0]["status"] == "error"
    assert logs[0]["attempts"] == 1
    notifs = svc.notification_repo.list_recent()
    assert notifs[0]["event_type"] == "auth_failed"
    assert notifs[0]["severity"] == "critical"


# ==============================================================================
# СЦЕНАРИЙ 8: Ограничение частоты запросов HTTP 429 (Retry-After) и повторы HTTP 503
# ==============================================================================


def test_scenario_8_rate_limit_429_retry_after_and_503_succeeds_on_3rd_attempt():
    sleeps: List[float] = []
    responses = [
        httpx.Response(429, headers={"Retry-After": "1.5"}, json={"message": "Too Many Requests"}),
        httpx.Response(503, json={"message": "Service Unavailable"}),
        httpx.Response(
            200,
            json={
                "dns_records": [
                    {"id": 11, "type": "A", "ttl": 300, "data": {"subdomain": "", "value": "203.0.113.88"}}
                ]
            },
        ),
    ]
    idx = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal idx
        resp = responses[idx]
        idx += 1
        return resp

    policy = RetryPolicy(
        max_retries=3,
        backoff_base=0.5,
        sleep_fn=sleeps.append,
    )
    adapter = TimewebDnsAdapter(
        token="tw_valid",
        retry_policy=policy,
        http_transport=httpx.MockTransport(handler),
    )
    svc = build_in_memory_dns_service(provider_override=adapter)
    actor = _editor_actor()
    zone = svc.create_or_update_zone(actor, name="example.ru")

    report = svc.sync_zone(actor, zone.id)
    assert report.status == "success"
    assert report.attempts == 3
    assert sleeps[0] == pytest.approx(1.5)
    assert sleeps[1] >= 1.0  # экспоненциальный бэкофф второй паузы


def test_scenario_8_exhausted_retries_raise_rate_limit_and_transient_errors_preserving_db():
    def always_429(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, headers={"Retry-After": "0.1"}, json={"message": "Rate limit"})

    adapter_429 = TimewebDnsAdapter(
        token="tw_tok",
        retry_policy=RetryPolicy(max_retries=2, sleep_fn=lambda _: None),
        http_transport=httpx.MockTransport(always_429),
    )
    with pytest.raises(DnsRateLimitError) as rl_err:
        adapter_429.zones()
    assert rl_err.value.attempts == 3

    def always_503(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, text="Gateway Unavailable")

    adapter_503 = TimewebDnsAdapter(
        token="tw_tok",
        retry_policy=RetryPolicy(max_retries=2, sleep_fn=lambda _: None),
        http_transport=httpx.MockTransport(always_503),
    )
    svc = build_in_memory_dns_service(provider_override=adapter_503)
    actor = _editor_actor()
    zone = svc.create_or_update_zone(actor, name="example.ru")
    svc.record_repo.save_synced_record(
        zone.id,
        DnsRecord(fqdn="example.ru", subdomain="@", rtype=RecordType.A, value="203.0.113.10"),
        SyncStatus.SYNCED.value,
    )

    report = svc.sync_zone(actor, zone.id)
    assert report.status == "error"
    assert report.attempts == 3
    assert report.summary["local_state_preserved"] is True
    assert len(svc.record_repo.list_by_zone(zone.id)) == 1


# ==============================================================================
# СЦЕНАРИЙ 9: Автоматизация по событию и расписанию + рассылка уведомлений
# ==============================================================================


def test_scenario_9_event_driven_domain_attachment_creates_txt_and_a_records():
    provider = InMemoryDnsProvider(zones=["example.ru", "sub.example.ru"])
    svc = build_in_memory_dns_service(provider_override=provider)

    received_events: List[Dict[str, Any]] = []
    register_domain_event_listener(lambda **kw: received_events.append(kw))
    emit_domain_attached_event(fqdn="portal.sub.example.ru")
    assert received_events and received_events[-1]["fqdn"] == "portal.sub.example.ru"

    res = handle_hosting_domain_event(
        fqdn="portal.sub.example.ru",
        challenge_fqdn="_aegis-challenge.portal.sub.example.ru",
        verification_token="aegis-verify-token-777",
        target_ip="203.0.113.77",
        service=svc,
    )
    assert res["auto"] is True
    assert res["zone"] == "sub.example.ru"  # самое длинное совпадение зоны!
    remote = provider.list_records("sub.example.ru")
    assert {(r.rtype_str, r.subdomain, r.value) for r in remote} == {
        ("TXT", "_aegis-challenge.portal", "aegis-verify-token-777"),
        ("A", "portal", "203.0.113.77"),
    }

    sync_results = svc.sync_result_repo.list_recent()
    assert sync_results[0]["trigger_type"] == TriggerType.EVENT.value


def test_scenario_9_scheduled_sync_failure_notifies_inapp_email_and_webhook():
    sent_emails: List[Any] = []
    webhook_payloads: List[Dict[str, Any]] = []

    def webhook_handler(request: httpx.Request) -> httpx.Response:
        webhook_payloads.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(200, json={"ok": True})

    def failing_timeweb(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("Connection timed out to api.timeweb.cloud")

    adapter = TimewebDnsAdapter(
        token="tw_tok",
        retry_policy=RetryPolicy(max_retries=1, sleep_fn=lambda _: None),
        http_transport=httpx.MockTransport(failing_timeweb),
    )

    svc = build_in_memory_dns_service(provider_override=adapter)
    email_ch = EmailNotifier(recipients=["ops@example.ru"], send_fn=sent_emails.append)
    webhook_ch = WebhookTelegramNotifier(
        webhook_url="https://hooks.example.ru/dns",
        telegram_bot_token="123:BOT",
        telegram_chat_id="-10042",
        http_transport=httpx.MockTransport(webhook_handler),
    )
    svc.notifier.register(email_ch)
    svc.notifier.register(webhook_ch)

    actor = _automation_actor()
    zone = svc.create_or_update_zone(actor, name="example.ru", auto_sync=True, sync_interval_min=10)
    # Сдвигаем время вперёд, чтобы наступил срок next_sync_at
    future = datetime.now(timezone.utc) + timedelta(minutes=15)
    reports = run_scheduled_dns_sync_tick(service=svc, now=future)

    assert len(reports) == 1
    assert reports[0].status == "error"
    assert reports[0].trigger_type == TriggerType.SCHEDULE.value
    assert reports[0].attempts == 2

    updated_zone = svc.zone_repo.get_by_id(zone.id)
    assert updated_zone is not None and updated_zone.last_sync_status == SyncStatus.SYNC_ERROR.value
    assert len(svc.notification_repo.list_recent()) == 1
    assert len(sent_emails) == 1
    assert len(webhook_payloads) == 2  # Telegram + корпоративный Webhook


# ==============================================================================
# СЦЕНАРИЙ 10: Разграничение ролевого доступа по 4 группам (Таблица 8 курсовой)
# ==============================================================================


def test_scenario_10_rbac_matrix_across_all_four_groups():
    provider = InMemoryDnsProvider(zones=["example.ru"])
    svc = build_in_memory_dns_service(provider_override=provider)

    viewer = _viewer_actor()
    editor = _editor_actor()
    automation = _automation_actor()
    admin = _admin_actor()

    # Администратор настраивает токен провайдера
    cfg = svc.save_provider_config(admin, name="Main Timeweb", token="tw_secret_999999")
    assert cfg.id is not None

    # Редактор создаёт зону и запись, выполняет ручную синхронизацию
    zone = svc.create_or_update_zone(editor, name="example.ru")
    rec_res = svc.save_record(
        editor,
        zone.id,
        DnsRecord(fqdn="example.ru", subdomain="@", rtype=RecordType.A, value="203.0.113.1"),
    )
    assert rec_res.status == "success"
    assert svc.sync_zone(editor, zone.id).status == "success"

    # Наблюдатель видит зоны и логи, но получает 403 при попытке правки или синхронизации
    assert len(svc.list_zones(viewer)) == 1
    assert "change_logs" in svc.list_logs(viewer)
    with pytest.raises(DnsPermissionError):
        svc.save_record(
            viewer,
            zone.id,
            DnsRecord(fqdn="v.example.ru", subdomain="v", rtype=RecordType.A, value="203.0.113.2"),
        )
    with pytest.raises(DnsPermissionError):
        svc.sync_zone(viewer, zone.id)

    # Редактору отклонена настройка расписания (403) и смена токена Timeweb (403)
    with pytest.raises(DnsPermissionError):
        svc.create_or_update_zone(editor, name="example.ru", auto_sync=True, sync_interval_min=5)
    with pytest.raises(DnsPermissionError):
        svc.save_provider_config(editor, name="Hijack", token="bad")

    # Оператору автоматизации разрешено расписание, но запрещена смена токена провайдера (403)
    updated_zone = svc.create_or_update_zone(automation, name="example.ru", auto_sync=True, sync_interval_min=5)
    assert updated_zone.auto_sync is True
    with pytest.raises(DnsPermissionError):
        svc.save_provider_config(automation, name="Hijack", token="bad")


# ==============================================================================
# СЦЕНАРИЙ 11: Журнал изменений (DnsChangeLog), аудит (UserAuditLog) и шифрование токена
# ==============================================================================


def test_scenario_11_changelog_snapshots_audit_denials_and_token_encryption(caplog):
    secret_token = "tw_super_secret_production_token_2026"

    def ok_handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            return httpx.Response(200, json={"domains": [{"fqdn": "example.ru"}], "dns_records": []})
        if request.method == "POST":
            body = json.loads(request.content.decode("utf-8"))
            return httpx.Response(
                201,
                json={"dns_record": {"id": 501, "type": body["type"], "ttl": body["ttl"], "data": {"value": body["value"]}}},
            )
        if request.method == "PUT":
            body = json.loads(request.content.decode("utf-8"))
            return httpx.Response(
                200,
                json={"dns_record": {"id": 501, "type": body["type"], "ttl": body["ttl"], "data": {"value": body["value"]}}},
            )
        return httpx.Response(204)

    caplog.set_level(logging.INFO, logger="dns_manager.providers")
    adapter = TimewebDnsAdapter(token=secret_token, http_transport=httpx.MockTransport(ok_handler))
    svc = build_in_memory_dns_service(provider_override=adapter, secret_key="fernet-master-key")

    admin = _admin_actor()
    viewer = _viewer_actor()

    cfg = svc.save_provider_config(admin, name="Prod Timeweb", token=secret_token)
    raw_stored = svc.provider_repo.raw_encrypted_token(cfg.id)
    assert raw_stored.startswith("fernet:v1:")
    assert secret_token not in raw_stored
    listed = svc.provider_repo.list_all()
    assert secret_token not in json.dumps(listed)
    assert "••••" in listed[0]["masked_token"]
    assert secret_token not in mask_secret(secret_token)
    assert secret_token not in mask_token(secret_token)

    zone = svc.create_or_update_zone(admin, name="example.ru")
    created = svc.save_record(
        admin,
        zone.id,
        DnsRecord(fqdn="example.ru", subdomain="@", rtype=RecordType.A, value="203.0.113.10", ttl=300),
    ).record
    assert created is not None

    svc.save_record(
        admin,
        zone.id,
        DnsRecord(fqdn="example.ru", subdomain="@", rtype=RecordType.A, value="203.0.113.20", ttl=600),
        record_id=created.local_id,
    )
    svc.delete_record(admin, zone.id, created.local_id)

    with pytest.raises(DnsPermissionError):
        svc.save_provider_config(viewer, name="Denied", token="x")

    logs = svc.list_logs(admin)
    ch = logs["change_logs"]
    # Последняя запись в обратном порядке: delete -> update -> create
    assert ch[0]["operation"] == "delete"
    assert ch[0]["old_state"]["value"] == "203.0.113.20"
    assert ch[0]["new_state"] is None
    assert ch[1]["operation"] == "update"
    assert ch[1]["old_state"]["value"] == "203.0.113.10"
    assert ch[1]["new_state"]["value"] == "203.0.113.20"
    assert ch[2]["operation"] == "create"
    assert ch[2]["old_state"] is None
    assert ch[2]["new_state"]["value"] == "203.0.113.10"

    denials = [a for a in logs["audit_logs"] if not a["is_allowed"]]
    assert len(denials) == 1
    assert denials[0]["username"] == "viewer"
    assert secret_token not in caplog.text


# ==============================================================================
# СЦЕНАРИЙ 12: Расширяемость новым провайдером (OCP) + интеграция с SQLAlchemy и FastAPI
# ==============================================================================


def test_scenario_12_ocp_custom_provider_registered_in_factory_without_core_changes():
    class CustomSelectelAdapter(InMemoryDnsProvider):
        name = "selectel_custom_test"
        label = "Selectel Cloud DNS"

        def __init__(self, token: str, **kwargs: Any) -> None:
            super().__init__(zones=["selectel-demo.ru"], token=token)

    DnsProviderFactory.register("selectel_custom_test", CustomSelectelAdapter)
    assert "selectel_custom_test" in DnsProviderFactory.available_provider_names()

    svc = build_in_memory_dns_service()
    admin = _admin_actor()
    svc.save_provider_config(
        admin,
        name="Selectel",
        provider_type="selectel_custom_test",
        token="sel_token_123456789",
    )
    conn_info = svc.test_connection(admin)
    assert conn_info["ok"] is True
    assert conn_info["provider"] == "selectel_custom_test"
    assert conn_info["zones"] == ["selectel-demo.ru"]

    zone = svc.create_or_update_zone(admin, name="selectel-demo.ru")
    res = svc.save_record(
        admin,
        zone.id,
        DnsRecord(fqdn="selectel-demo.ru", subdomain="@", rtype=RecordType.A, value="198.51.100.42"),
    )
    assert res.status == "success"


def test_cloudflare_adapter_crud_and_zones_via_mock_transport():
    records_db: List[Dict[str, Any]] = []

    def cf_handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET" and request.url.path == "/client/v4/zones":
            return httpx.Response(200, json={"success": True, "result": [{"id": "z1", "name": "cf-test.com"}]})
        if request.method == "GET" and request.url.path == "/client/v4/zones/z1/dns_records":
            return httpx.Response(200, json={"success": True, "result": records_db})
        if request.method == "POST":
            body = json.loads(request.content.decode("utf-8"))
            rec = {"id": "cf101", **body}
            records_db.append(rec)
            return httpx.Response(200, json={"success": True, "result": rec})
        if request.method == "PUT":
            body = json.loads(request.content.decode("utf-8"))
            records_db[0].update(body)
            return httpx.Response(200, json={"success": True, "result": records_db[0]})
        if request.method == "DELETE":
            records_db.clear()
            return httpx.Response(200, json={"success": True, "result": {"id": "cf101"}})
        return httpx.Response(404)

    cf = CloudflareDnsAdapter(token="cf_tok", http_transport=httpx.MockTransport(cf_handler))
    assert cf.zones() == ["cf-test.com"]
    created = cf.create_record(
        "cf-test.com",
        DnsRecord(fqdn="api.cf-test.com", subdomain="api", rtype=RecordType.A, value="203.0.113.9", ttl=300),
    )
    assert created.remote_id == "cf101"
    assert len(cf.list_records("cf-test.com")) == 1
    updated = cf.update_record(
        "cf-test.com",
        DnsRecord(fqdn="api.cf-test.com", subdomain="api", rtype=RecordType.A, value="203.0.113.11", ttl=600, remote_id="cf101"),
    )
    assert updated.value == "203.0.113.11"
    assert cf.delete_record("cf-test.com", "cf101") is True


def test_standalone_forms_validation_for_provider_zone_and_sync_trigger():
    p_bad = TimewebConnectionForm({"name": "", "provider_type": "unknown", "timeout_sec": 0, "max_retries": 99})
    assert p_bad.is_valid() is False
    assert {"name", "provider_type", "timeout_sec", "max_retries"} <= set(p_bad.errors.keys())

    p_ok = TimewebConnectionForm({"name": "TW", "provider_type": "timeweb", "token": "abc", "timeout_sec": 12, "max_retries": 3})
    assert p_ok.is_valid() is True

    z_bad = DnsZoneForm({"name": "invalid", "sync_interval_min": 0})
    assert z_bad.is_valid() is False
    assert {"name", "sync_interval_min"} <= set(z_bad.errors.keys())

    s_bad = SyncTriggerForm({"trigger_type": "invalid_mode"})
    assert s_bad.is_valid() is False
    assert "trigger_type" in s_bad.errors


# ==============================================================================
# ИНТЕГРАЦИОННЫЕ ТЕСТЫ SQLAlchemy РЕПОЗИТОРИЕВ И REST API /api/dns-zones (FastAPI)
# ==============================================================================


@pytest.fixture()
def sqlite_dns_env(monkeypatch):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSession = sessionmaker(
        autocommit=False,
        autoflush=False,
        expire_on_commit=False,
        bind=engine,
    )
    Base.metadata.create_all(
        bind=engine,
        tables=[
            User.__table__,
            SATimewebConnection.__table__,
            SADnsZone.__table__,
            SADnsRecordModel.__table__,
            SASyncResult.__table__,
            SADnsChangeLog.__table__,
            SAUserAuditLog.__table__,
            SADnsInAppNotification.__table__,
            SADnsUserRoleBinding.__table__,
        ],
    )

    db = TestingSession()
    admin_user = User(
        id=1,
        username="admin",
        password_hash=hash_password("adminpass"),
        role="admin",
    )
    student_user = User(
        id=2,
        username="student",
        password_hash=hash_password("studentpass"),
        role="student",
    )
    db.add_all([admin_user, student_user])
    db.commit()
    db.close()

    import app.api.dns_zones as dns_zones_mod
    import app.db as app_db_mod
    from app.core import auth as auth_mod

    fake_provider = InMemoryDnsProvider(zones=["panel.ru"])

    orig_builder = dns_zones_mod.build_sqlalchemy_dns_service

    def patched_builder(session):
        return orig_builder(session, provider_override=fake_provider)

    monkeypatch.setattr(dns_zones_mod, "SessionLocal", TestingSession)
    monkeypatch.setattr(app_db_mod, "SessionLocal", TestingSession)
    monkeypatch.setattr(dns_zones_mod, "build_sqlalchemy_dns_service", patched_builder)

    async def fake_get_current_user(request=None, credentials=None, x_admin_token=None):
        return admin_user

    return TestingSession, fake_provider, admin_user, student_user


def test_sqlalchemy_repositories_fernet_persistence_and_due_schedule(sqlite_dns_env):
    TestingSession, fake_provider, _, _ = sqlite_dns_env
    db = TestingSession()
    try:
        svc = build_sqlalchemy_dns_service(db, provider_override=fake_provider)
        admin = _admin_actor()
        cfg = svc.save_provider_config(admin, name="SA Timeweb", token="tw_db_secret_token_999")
        raw_row = db.query(SATimewebConnection).filter_by(id=cfg.id).first()
        assert raw_row is not None
        assert raw_row.encrypted_token.startswith("fernet:v1:")
        assert "tw_db_secret_token_999" not in raw_row.encrypted_token

        zone = svc.create_or_update_zone(admin, name="panel.ru", auto_sync=True, sync_interval_min=5)
        svc.save_record(
            admin,
            zone.id,
            DnsRecord(fqdn="panel.ru", subdomain="@", rtype=RecordType.A, value="203.0.113.55", ttl=300),
        )
        due = ZoneRepository(db).list_due_for_sync(datetime.now(timezone.utc) + timedelta(minutes=10))
        assert len(due) == 1 and due[0].name == "panel.ru"
    finally:
        db.close()


def test_fastapi_dns_zones_endpoints_full_lifecycle_and_rbac(sqlite_dns_env):
    TestingSession, fake_provider, admin_user, student_user = sqlite_dns_env
    from app.core.auth import get_current_user
    from app.main import app

    current_holder = {"user": admin_user}
    app.dependency_overrides[get_current_user] = lambda: current_holder["user"]
    client = TestClient(app)

    try:
        # 1. Метаданные для администратора
        meta_resp = client.get("/api/dns-zones/meta")
        assert meta_resp.status_code == 200
        assert meta_resp.json()["primary_role"] == ROLE_ADMIN

        # 2. Сохранение и тест провайдера
        prov_resp = client.post(
            "/api/dns-zones/providers",
            json={
                "name": "Timeweb Main",
                "provider_type": "timeweb",
                "token": "tw_api_key_abcdef123456",
                "timeout_sec": 10,
                "max_retries": 3,
                "is_active": True,
            },
        )
        assert prov_resp.status_code == 200
        list_prov = client.get("/api/dns-zones/providers").json()
        assert "tw_api_key_abcdef123456" not in json.dumps(list_prov)

        test_resp = client.post("/api/dns-zones/providers/test", json={})
        assert test_resp.status_code == 200
        assert test_resp.json()["zones"] == ["panel.ru"]

        # 3. Создание зоны и записей + проверка ошибок валидации 422 и конфликта CNAME
        zone_resp = client.post(
            "/api/dns-zones",
            json={"name": "panel.ru", "auto_sync": True, "sync_interval_min": 15, "is_active": True},
        )
        assert zone_resp.status_code == 200
        zone_id = zone_resp.json()["id"]

        bad_rec = client.post(
            f"/api/dns-zones/{zone_id}/records",
            json={"record_type": "A", "subdomain": "@", "value": "999.999.1.1", "ttl": 300},
        )
        assert bad_rec.status_code == 422
        assert bad_rec.json()["field"] == "value"

        cname_root = client.post(
            f"/api/dns-zones/{zone_id}/records",
            json={"record_type": "CNAME", "subdomain": "@", "value": "alias.example.com", "ttl": 300},
        )
        assert cname_root.status_code == 422
        assert cname_root.json()["field"] == "subdomain"

        ok_rec = client.post(
            f"/api/dns-zones/{zone_id}/records",
            json={"record_type": "A", "subdomain": "app", "value": "203.0.113.100", "ttl": 300},
        )
        assert ok_rec.status_code == 200
        recs = client.get(f"/api/dns-zones/{zone_id}/records").json()
        assert len(recs) == 1
        rec_id = recs[0]["id"]

        # Обновление записи
        upd_rec = client.put(
            f"/api/dns-zones/{zone_id}/records/{rec_id}",
            json={"record_type": "A", "subdomain": "app", "value": "203.0.113.101", "ttl": 600},
        )
        assert upd_rec.status_code == 200

        # Ручная синхронизация
        sync_resp = client.post(f"/api/dns-zones/{zone_id}/sync")
        assert sync_resp.status_code == 200
        assert sync_resp.json()["status"] == "success"

        # 4. Переключаемся на студента (по умолчанию Наблюдатель DNS): просмотр разрешён, запись — 403!
        current_holder["user"] = student_user
        assert client.get("/api/dns-zones").status_code == 200
        denied_create = client.post(
            f"/api/dns-zones/{zone_id}/records",
            json={"record_type": "TXT", "subdomain": "@", "value": "hello", "ttl": 300},
        )
        assert denied_create.status_code == 403
        assert client.get("/api/dns-zones/providers").status_code == 403

        # 5. Администратор выдаёт студенту группу «Редакторы DNS» — теперь создание записи работает!
        current_holder["user"] = admin_user
        role_upd = client.put(
            f"/api/dns-zones/roles/{student_user.id}",
            json={"groups": [ROLE_EDITOR]},
        )
        assert role_upd.status_code == 200

        current_holder["user"] = student_user
        allowed_create = client.post(
            f"/api/dns-zones/{zone_id}/records",
            json={"record_type": "TXT", "subdomain": "@", "value": "editor-allowed", "ttl": 300},
        )
        assert allowed_create.status_code == 200

        # 6. Проверяем журнал изменений и аудит отказов от имени администратора
        current_holder["user"] = admin_user
        logs_resp = client.get("/api/dns-zones/logs")
        assert logs_resp.status_code == 200
        logs_json = logs_resp.json()
        assert len(logs_json["change_logs"]) >= 3
        assert any(not a["is_allowed"] for a in logs_json["audit_logs"])

        # 7. Расписание зоны, список ролей, оповещения и удаление записи и зоны
        sched_resp = client.put(
            f"/api/dns-zones/{zone_id}",
            json={"auto_sync": False, "sync_interval_min": 30, "is_active": True},
        )
        assert sched_resp.status_code == 200
        assert sched_resp.json()["auto_sync"] is False

        roles_list = client.get("/api/dns-zones/roles")
        assert roles_list.status_code == 200
        assert len(roles_list.json()) == 2

        assert client.get("/api/dns-zones/notifications").status_code == 200
        assert client.post("/api/dns-zones/notifications/read-all").status_code == 200
        assert client.delete(f"/api/dns-zones/{zone_id}/records/{rec_id}").status_code == 200
        assert client.delete(f"/api/dns-zones/{zone_id}").status_code == 200

        # 8. Автоимпорт всех зон и записей из аккаунта провайдера одной кнопкой
        imp_resp = client.post("/api/dns-zones/import-from-provider")
        assert imp_resp.status_code == 200
        assert imp_resp.json()["zones_total"] == 1
        assert len(client.get("/api/dns-zones").json()) == 1
    finally:
        app.dependency_overrides.pop(get_current_user, None)


# ==============================================================================
# ДОПОЛНИТЕЛЬНЫЕ МОДУЛЬНЫЕ ТЕСТЫ ПОКРЫТИЯ ЯДРА, АДАПТЕРОВ И РЕПОЗИТОРИЕВ
# ==============================================================================


def test_zone_entity_active_records_and_fqdn_helpers():
    rec = DnsRecord(fqdn="api.example.ru", subdomain="api", rtype=RecordType.A, value="203.0.113.1")
    active_zone = DnsZoneEntity(name="Example.RU.", is_active=True, records=[rec])
    inactive_zone = DnsZoneEntity(name="Example.RU.", is_active=False, records=[rec])
    assert active_zone.name == "example.ru"
    assert len(active_zone.active_records()) == 1
    assert inactive_zone.active_records() == []
    assert build_fqdn("@", "example.ru") == "example.ru"
    assert build_fqdn("api.example.ru.", "example.ru") == "api.example.ru"


def test_timeweb_adapter_pagination_cache_and_longest_zone_match():
    pages = [
        [{"fqdn": f"zone-{i}.ru"} for i in range(100)],
        [{"fqdn": "corp.ru"}, {"fqdn": "dev.corp.ru"}],
    ]
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        offset = int(request.url.params.get("offset", "0"))
        page_idx = offset // 100
        return httpx.Response(200, json={"domains": pages[page_idx] if page_idx < len(pages) else []})

    adapter = TimewebDnsAdapter(token="tw_tok", http_transport=httpx.MockTransport(handler))
    zones = adapter.zones()
    assert len(zones) == 102
    assert calls == 2
    # Повторный вызов использует защищённый кэш _zones_cache
    assert adapter.zone_for("api.dev.corp.ru") == "dev.corp.ru"
    assert adapter.zone_for("api.corp.ru") == "corp.ru"
    assert adapter.zone_for("unrelated.org") is None
    assert calls == 2
    adapter.clear_cache()
    adapter.zones()
    assert calls == 4


def test_timeweb_adapter_list_records_parses_mx_txt_srv_and_skips_unknown_types():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "dns_records": [
                    {"id": 1, "type": "SOA", "ttl": 3600, "data": {"value": "ns1.timeweb.ru"}},
                    {"id": 2, "type": "MX", "ttl": 600, "data": {"subdomain": "@", "value": "mx.corp.ru", "priority": 20}},
                    {"id": 3, "type": "SRV", "ttl": 300, "data": {"subdomain": "_sip._tcp", "value": "sip.corp.ru", "priority": 5, "weight": 10, "port": 5060}},
                    {"id": 4, "type": "TXT", "ttl": 300, "data": {"subdomain": "_dmarc", "value": "v=DMARC1; p=none"}},
                ]
            },
        )

    adapter = TimewebDnsAdapter(token="tw_tok", http_transport=httpx.MockTransport(handler))
    recs = adapter.list_records("corp.ru")
    assert len(recs) == 3
    assert recs[0].rtype == RecordType.MX and recs[0].priority == 20
    assert recs[1].rtype == RecordType.SRV and recs[1].port == 5060
    assert recs[2].subdomain == "_dmarc"


def test_timeweb_adapter_404_and_invalid_json_raise_typed_exceptions():
    adapter_404 = TimewebDnsAdapter(
        token="tw_tok",
        http_transport=httpx.MockTransport(lambda req: httpx.Response(404, json={"message": "No such domain"})),
    )
    with pytest.raises(DnsZoneNotFoundError):
        adapter_404.list_records("missing.ru")

    adapter_bad_json = TimewebDnsAdapter(
        token="tw_tok",
        http_transport=httpx.MockTransport(lambda req: httpx.Response(200, content=b"<html>not json</html>")),
    )
    with pytest.raises(Exception, match="некорректный JSON"):
        adapter_bad_json.list_records("corp.ru")


def test_provider_token_cipher_rejects_tampered_ciphertext():
    c1 = ProviderTokenCipher(secret_key="key-one")
    c2 = ProviderTokenCipher(secret_key="key-two")
    enc = c1.encrypt("tw_secret_abc")
    assert c1.decrypt(enc) == "tw_secret_abc"
    assert c1.encrypt(enc) == enc  # идемпотентность шифрования уже зашифрованной строки
    assert c1.encrypt("") == ""
    assert c1.decrypt("") == ""
    with pytest.raises(ValueError, match="ключ шифрования"):
        c2.decrypt(enc)


def test_notification_service_isolates_failing_channel():
    from dns_manager.domain.models import DnsEvent
    from dns_manager.services.notifications import BaseNotifier

    class BrokenChannel(BaseNotifier):
        channel_name = "broken"

        def send(self, event: DnsEvent) -> bool:
            raise RuntimeError("SMTP socket broken")

    in_app = InAppNotifier()
    ns = NotificationService([BrokenChannel(), in_app])
    ev = DnsEvent(event_type="sync_failed", severity="warning", zone_name="a.ru", title="Err", message="Detail")
    delivered = ns.notify(ev)
    assert delivered == 1
    assert len(in_app.events) == 1


def test_provider_factory_rejects_non_provider_class_and_unknown_name():
    with pytest.raises(DnsValidationError):
        DnsProviderFactory.register("bad", object)  # type: ignore[arg-type]
    with pytest.raises(DnsValidationError):
        DnsProviderFactory.create(ProviderConfigEntity(name="X", provider_type="nonexistent_provider"))


def test_in_memory_provider_seed_update_delete_and_missing_zone():
    mem = InMemoryDnsProvider()
    mem.seed_zone(
        "demo.ru",
        [DnsRecord(fqdn="demo.ru", subdomain="@", rtype=RecordType.A, value="203.0.113.1")],
    )
    recs = mem.list_records("demo.ru")
    assert len(recs) == 1 and recs[0].remote_id is not None
    assert mem.delete_record("demo.ru", recs[0].remote_id) is True
    assert mem.delete_record("demo.ru", "non-existent") is False
    with pytest.raises(DnsZoneNotFoundError):
        mem.list_records("unknown.ru")


def test_sa_provider_env_seed_and_sync_result_detail(sqlite_dns_env, monkeypatch):
    TestingSession, _, _, _ = sqlite_dns_env
    monkeypatch.setenv("TIMEWEB_DNS_API_TOKEN", "tw_env_seeded_token_777")
    db = TestingSession()
    try:
        prov_repo = ProviderConfigRepository(db)
        active = prov_repo.get_active()
        assert active is not None
        assert active.provider_type == "timeweb"
        assert active.token == "tw_env_seeded_token_777"

        z = ZoneRepository(db).save(DnsZoneEntity(name="seeded.ru", connection_id=active.id))
        sr_repo = SyncResultRepository(db)
        from dns_manager.domain.models import SyncReport

        saved_rep = sr_repo.save_report(
            z.id,
            SyncReport(zone_name="seeded.ru", trigger_type="manual", status="success", created_cnt=2),
        )
        detail = sr_repo.get_by_id(saved_rep.id)
        assert detail is not None and detail["created_cnt"] == 2

        notif_repo = NotificationRepository(db)
        from dns_manager.domain.models import DnsEvent

        saved_n = notif_repo.save_notification(
            DnsEvent(event_type="sync_failed", severity="warning", zone_name="seeded.ru", title="Warn", message="Msg")
        )
        assert notif_repo.mark_read(saved_n["id"]) is True
    finally:
        db.close()


@pytest.mark.parametrize(
    "rtype,val,extra",
    [
        ("CAA", '128 issuewild "sectigo.com"', {}),
        ("CAA", '0 iodef "mailto:security@example.ru"', {}),
        ("MX", "alt1.aspmx.l.google.com", {"priority": 5}),
        ("NS", "ns2.timeweb.org", {}),
        ("TXT", "google-site-verification=abcdef1234567890", {}),
        ("AAAA", "fe80::1", {}),
        ("CNAME", "cdn.timeweb.cloud", {"subdomain": "static"}),
    ],
)
def test_validator_registry_accepts_diverse_valid_records(rtype, val, extra):
    sub = extra.get("subdomain", "@")
    rec = DnsRecord(
        fqdn=build_fqdn(sub, "example.ru"),
        subdomain=sub,
        rtype=RecordType(rtype),
        value=val,
        ttl=3600,
        priority=extra.get("priority"),
    )
    DnsValidatorRegistry().validate(rec)


def test_superuser_context_has_all_admin_permissions():
    su = UserContext.from_groups(user_id=99, username="root", groups=(), is_superuser=True)
    assert su.primary_role() == ROLE_ADMIN
    assert su.has_perm("manage_providers") is True
    assert su.has_perm("manage_roles") is True


def test_unconfigured_provider_sync_records_auth_error_without_crashing():
    svc = build_in_memory_dns_service()
    actor = _editor_actor()
    zone = svc.create_or_update_zone(actor, name="notoken.ru")
    report = svc.sync_zone(actor, zone.id)
    assert report.status == "error"
    assert report.http_status == 401
    updated = svc.zone_repo.get_by_id(zone.id)
    assert updated is not None and updated.last_sync_status == SyncStatus.AUTH_ERROR.value


def test_email_and_webhook_notifiers_return_false_when_unconfigured():
    from dns_manager.domain.models import DnsEvent

    ev = DnsEvent(event_type="sync_failed", severity="warning", zone_name="x.ru", title="T", message="M")
    assert EmailNotifier(recipients=[]).send(ev) is False
    assert WebhookTelegramNotifier().send(ev) is False


def test_build_user_context_from_django_like_user_object():
    from dns_manager.views import build_user_context_from_django_user

    class FakeGroup:
        def __init__(self, name: str) -> None:
            self.name = name

    class FakeGroupManager:
        def __init__(self, names: List[str]) -> None:
            self._items = [FakeGroup(n) for n in names]

        def all(self):
            return self._items

    class FakeDjangoUser:
        id = 7
        username = "dj_editor"
        is_authenticated = True
        is_superuser = False
        groups = FakeGroupManager([ROLE_EDITOR])

    ctx = build_user_context_from_django_user(FakeDjangoUser(), "192.168.1.10")
    assert ctx.username == "dj_editor"
    assert ctx.primary_role() == ROLE_EDITOR
    assert ctx.has_perm("manage_records") is True
    assert ctx.has_perm("manage_providers") is False


def test_tasks_with_db_session_and_sa_repositories_full_branches(sqlite_dns_env, monkeypatch):
    TestingSession, fake_provider, _, _ = sqlite_dns_env
    import dns_manager.tasks as tasks_mod

    orig_builder = tasks_mod.build_sqlalchemy_dns_service
    monkeypatch.setattr(
        tasks_mod,
        "build_sqlalchemy_dns_service",
        lambda session: orig_builder(session, provider_override=fake_provider),
    )

    db = TestingSession()
    try:
        ev = handle_hosting_domain_event(
            fqdn="web.panel.ru",
            challenge_fqdn="_aegis-challenge.web.panel.ru",
            verification_token="tok-db-1",
            target_ip="203.0.113.120",
            db=db,
        )
        assert ev["auto"] is True

        z = ZoneRepository(db).get_by_name("panel.ru")
        assert z is not None and z.id is not None
        rec_repo = RecordRepository(db)
        rows = rec_repo.list_rows_by_zone(z.id)
        assert len(rows) == 2
        rec_repo.mark_pending_on_error(z.id, SyncStatus.SYNC_ERROR.value)

        reports = run_scheduled_dns_sync_tick(
            db=db,
            now=datetime.now(timezone.utc) + timedelta(minutes=30),
        )
        assert len(reports) == 1 and reports[0].status == "success"
    finally:
        db.close()


def test_repository_update_and_lookup_branches_in_sa_and_memory(sqlite_dns_env, monkeypatch):
    TestingSession, fake_provider, _, _ = sqlite_dns_env
    import app.db as app_db_mod
    import dns_manager.tasks as tasks_mod

    orig_builder = tasks_mod.build_sqlalchemy_dns_service
    monkeypatch.setattr(app_db_mod, "SessionLocal", TestingSession)
    monkeypatch.setattr(
        tasks_mod,
        "build_sqlalchemy_dns_service",
        lambda session: orig_builder(session, provider_override=fake_provider),
    )

    # Проверка ветки own_db = SessionLocal() в tasks.py
    ev = handle_hosting_domain_event(
        fqdn="auto2.panel.ru",
        challenge_fqdn="_aegis-challenge.auto2.panel.ru",
        verification_token="tok-own-db",
        target_ip="203.0.113.121",
    )
    assert ev["auto"] is True
    assert isinstance(run_scheduled_dns_sync_tick(), list)

    db = TestingSession()
    try:
        p_repo = ProviderConfigRepository(db)
        c1 = p_repo.save(ProviderConfigEntity(name="P1", provider_type="timeweb", token="tok_1234567890"))
        assert p_repo.get_by_id(c1.id) is not None
        # Обновление без передачи нового токена сохраняет прежний зашифрованный ключ
        c2 = p_repo.save(ProviderConfigEntity(id=c1.id, name="P1-upd", provider_type="timeweb", token="", timeout_sec=15.0))
        assert c2.token == "tok_1234567890"
        assert len(p_repo.list_all()) >= 1

        z_repo = ZoneRepository(db)
        z = z_repo.get_by_name("panel.ru")
        assert z is not None and z.id is not None
        z_upd = z_repo.save(DnsZoneEntity(id=z.id, name="panel.ru", auto_sync=False, sync_interval_min=20))
        assert z_upd.auto_sync is False

        r_repo = RecordRepository(db)
        recs = r_repo.list_by_zone(z.id)
        assert recs and r_repo.get_by_id(recs[0].local_id) is not None
        r_upd = r_repo.save_synced_record(
            z.id,
            DnsRecord(fqdn="auto2.panel.ru", subdomain="auto2", rtype=RecordType.A, value="203.0.113.199", ttl=900),
            record_id=recs[0].local_id,
        )
        assert r_upd.ttl == 900
        assert r_repo.delete_by_id(recs[0].local_id) is True
        assert z_repo.delete_by_id(z.id) is True
    finally:
        db.close()

    # Проверка веток обновления и удаления в InMemory-репозиториях
    mem_svc = build_in_memory_dns_service(provider_override=fake_provider)
    adm = _admin_actor()
    mc = mem_svc.save_provider_config(adm, name="M1", token="mem_secret_12345")
    mc2 = mem_svc.save_provider_config(adm, config_id=mc.id, name="M1", token="", timeout_sec=20)
    assert mem_svc.provider_repo.get_by_id(mc2.id).token == "mem_secret_12345"
    mz = mem_svc.create_or_update_zone(adm, name="panel.ru", auto_sync=True)
    mnotif = mem_svc.notification_repo.save_notification(
        __import__("dns_manager.domain.models", fromlist=["DnsEvent"]).DnsEvent(
            event_type="sync_failed", severity="warning", zone_name="panel.ru", title="T", message="M"
        )
    )
    assert mem_svc.notification_repo.mark_read(mnotif["id"]) is True
    assert mem_svc.notification_repo.mark_all_read() == 0
    assert mem_svc.zone_repo.delete_by_id(mz.id) is True


def test_validator_and_env_seed_extra_branches(sqlite_dns_env, monkeypatch):
    TestingSession, _, _, _ = sqlite_dns_env
    reg = DnsValidatorRegistry()

    # SRV с точкой '.' (явный отказ от сервиса по RFC 2782) допустим
    reg.validate(
        DnsRecord(
            fqdn="_sip._tcp.example.ru",
            subdomain="_sip._tcp",
            rtype=RecordType.SRV,
            value=".",
            ttl=300,
            priority=0,
            weight=0,
            port=5060,
        )
    )
    # Слишком длинный TXT (>4096) отклоняется
    with pytest.raises(DnsValidationError):
        reg.validate(DnsRecord(fqdn="example.ru", subdomain="@", rtype=RecordType.TXT, value="x" * 4100))
    # Слишком длинная метка доменного имени (>63 символов) отклоняется
    with pytest.raises(DnsValidationError):
        reg.validate(
            DnsRecord(fqdn="example.ru", subdomain="a" * 65, rtype=RecordType.A, value="203.0.113.1")
        )
    # Отрицательный вес SRV отклоняется
    with pytest.raises(DnsValidationError):
        reg.validate(
            DnsRecord(
                fqdn="_sip._tcp.example.ru",
                subdomain="_sip._tcp",
                rtype=RecordType.SRV,
                value="sip.example.ru",
                priority=10,
                weight=-1,
                port=5060,
            )
        )

    # Автосид Cloudflare токена из .env при пустой таблице dns_provider_configs
    monkeypatch.delenv("TIMEWEB_DNS_API_TOKEN", raising=False)
    monkeypatch.setenv("CLOUDFLARE_DNS_API_TOKEN", "cf_seeded_env_token_888")
    db = TestingSession()
    try:
        db.query(SATimewebConnection).delete()
        db.commit()
        seeded = ProviderConfigRepository(db).get_active()
        assert seeded is not None and seeded.provider_type == "cloudflare"
    finally:
        db.close()





