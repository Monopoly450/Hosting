"""Автонастройка DNS: панель заводит записи домена сама.

Токен DNS-провайдера и раньше лежал в .env — он нужен Caddy для ACME DNS-01.
Тем же токеном можно создать и TXT подтверждения, и A на этот сервер, и тогда
от пользователя остаётся только ввести домен. Здесь проверяется то, что легко
сломать незаметно: выбор зоны, выбор провайдера и то, что сбой автонастройки
не превращается в исключение на добавлении домена.
"""
import os
import sys

import pytest

os.environ.setdefault("ADMIN_TOKEN", "test-admin-token")
os.environ.setdefault("AEGIS_SECRET_KEY", "test-secret-key")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://postgres:postgres@localhost:5432/aegis")

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services import dns_api


class FakeProvider(dns_api.DnsProvider):
    name = "fake"
    label = "Fake"

    def __init__(self, zones=("example.com",), fail=None):
        self._zones = list(zones)
        self.fail = fail
        self.calls = []

    def zones(self):
        return self._zones

    def upsert(self, fqdn, rtype, value):
        self.calls.append((rtype, fqdn, value))
        if self.fail:
            raise dns_api.DnsError(self.fail)
        return True, f"{rtype} {fqdn} создана"


# --------------------------------- зоны --------------------------------------

@pytest.mark.parametrize("fqdn,expected", [
    ("example.com", "example.com"),
    ("app.example.com", "example.com"),
    ("a.b.c.example.com", "example.com"),
    ("other.org", None),
])
def test_zone_for_picks_the_owning_zone(fqdn, expected):
    assert FakeProvider().zone_for(fqdn) == expected


def test_zone_for_prefers_the_longest_match():
    """У аккаунта могут быть и example.com, и dev.example.com. Для
    app.dev.example.com верна вторая — иначе запись уйдёт не в ту зону."""
    p = FakeProvider(zones=("example.com", "dev.example.com"))
    assert p.zone_for("app.dev.example.com") == "dev.example.com"
    assert p.zone_for("app.example.com") == "example.com"


def test_zone_lookup_ignores_case_and_trailing_dot():
    p = FakeProvider(zones=("Example.COM",))
    assert p.zone_for("App.Example.com.") == "example.com"


def test_a_similar_but_different_domain_is_not_matched():
    """notexample.com заканчивается на example.com только как строка —
    подставлять для него чужую зону нельзя."""
    assert FakeProvider().zone_for("notexample.com") is None


@pytest.mark.parametrize("fqdn,zone,expected", [
    ("example.com", "example.com", "@"),
    ("app.example.com", "example.com", "app"),
    ("_aegis-challenge.app.example.com", "example.com", "_aegis-challenge.app"),
])
def test_subdomain_split(fqdn, zone, expected):
    assert FakeProvider().subdomain_of(fqdn, zone) == expected


# ------------------------------ выбор провайдера ------------------------------

def test_no_provider_without_tokens(monkeypatch):
    monkeypatch.delenv("TIMEWEB_DNS_API_TOKEN", raising=False)
    monkeypatch.delenv("CLOUDFLARE_DNS_API_TOKEN", raising=False)
    assert dns_api.configured_provider() is None
    assert dns_api.automation()["dns_automation"] is False


def test_timeweb_token_selects_timeweb(monkeypatch):
    monkeypatch.delenv("CLOUDFLARE_DNS_API_TOKEN", raising=False)
    monkeypatch.setenv("TIMEWEB_DNS_API_TOKEN", "tok")
    p = dns_api.configured_provider()
    assert isinstance(p, dns_api.TimewebDns) and p.token == "tok"


def test_cloudflare_token_selects_cloudflare(monkeypatch):
    monkeypatch.delenv("TIMEWEB_DNS_API_TOKEN", raising=False)
    monkeypatch.setenv("CLOUDFLARE_DNS_API_TOKEN", "cf")
    p = dns_api.configured_provider()
    assert isinstance(p, dns_api.CloudflareDns) and p.token == "cf"


def test_choice_is_deterministic_when_both_tokens_are_set(monkeypatch):
    """Порядок зафиксирован намеренно: иначе поведение зависело бы от того,
    в каком порядке перебираются переменные, и «иногда работает» ловилось бы
    только на живом сервере."""
    monkeypatch.setenv("TIMEWEB_DNS_API_TOKEN", "tw")
    monkeypatch.setenv("CLOUDFLARE_DNS_API_TOKEN", "cf")
    assert dns_api.configured_provider().name == "cloudflare"


def test_automation_reports_the_provider_for_the_ui(monkeypatch):
    monkeypatch.delenv("TIMEWEB_DNS_API_TOKEN", raising=False)
    monkeypatch.setenv("CLOUDFLARE_DNS_API_TOKEN", "cf")
    st = dns_api.automation()
    assert st == {"dns_automation": True, "dns_provider": "cloudflare",
                  "dns_provider_label": "Cloudflare"}


# ------------------------------- setup_records --------------------------------

def test_setup_records_creates_both_records(monkeypatch):
    p = FakeProvider()
    monkeypatch.setattr(dns_api, "configured_provider", lambda: p)
    res = dns_api.setup_records("app.example.com", "aegis-verify-xyz", "203.0.113.5")

    assert res["auto"] is True
    assert p.calls == [
        ("TXT", "_aegis-challenge.app.example.com", "aegis-verify-xyz"),
        ("A", "app.example.com", "203.0.113.5"),
    ]


def test_setup_records_without_a_token_is_not_an_error(monkeypatch):
    """Без токена всё работает как раньше — панель показывает записи для
    ручного создания, а не падает."""
    monkeypatch.setattr(dns_api, "configured_provider", lambda: None)
    res = dns_api.setup_records("app.example.com", "tok", "1.2.3.4")
    assert res["auto"] is False and "API-токен" in res["reason"]


def test_provider_failure_is_reported_not_raised(monkeypatch):
    """Автонастройка — удобство поверх ручного пути. Её сбой обязан
    превратиться в понятное сообщение, а не в 500 на добавлении домена."""
    monkeypatch.setattr(dns_api, "configured_provider",
                        lambda: FakeProvider(fail="зона не найдена"))
    res = dns_api.setup_records("app.example.com", "tok", "1.2.3.4")
    assert res["auto"] is False
    assert "зона не найдена" in res["reason"]


def test_network_errors_are_caught_too(monkeypatch):
    class Exploding(FakeProvider):
        def upsert(self, *a):
            raise TimeoutError("read timed out")

    monkeypatch.setattr(dns_api, "configured_provider", lambda: Exploding())
    res = dns_api.setup_records("app.example.com", "tok", "1.2.3.4")
    assert res["auto"] is False and "TimeoutError" in res["reason"]


def test_records_get_a_short_ttl():
    """ACME-проверка идёт сразу после создания TXT: час кеширования у
    резолверов означал бы час ожидания сертификата."""
    assert dns_api.RECORD_TTL <= 300


# --------------------------------- пагинация ----------------------------------
#
# Без неё зона из «второй страницы» просто не находилась бы, и автонастройка
# молча падала бы на «домен не найден среди зон» — при том что домен есть.

class _RecordingCloudflare(dns_api.CloudflareDns):
    PER_PAGE = 2

    def __init__(self, pages):
        super().__init__("tok")
        self.pages = pages
        self.requests = []

    def _call(self, method, path, **kw):
        self.requests.append((method, path, kw.get("params")))
        page = (kw.get("params") or {}).get("page", 1)
        return self.pages[page - 1] if page <= len(self.pages) else []


def test_cloudflare_zones_follow_pagination():
    cf = _RecordingCloudflare([
        [{"name": "a.com"}, {"name": "b.com"}],
        [{"name": "c.com"}],
    ])
    assert cf.zones() == ["a.com", "b.com", "c.com"]


def test_cloudflare_stops_asking_once_a_page_is_short():
    cf = _RecordingCloudflare([[{"name": "a.com"}]])
    cf.zones()
    assert len(cf.requests) == 1


def test_zones_are_fetched_once_and_cached():
    """zone_for() дёргается на каждую запись — второй раз ходить в API незачем."""
    cf = _RecordingCloudflare([[{"name": "a.com"}]])
    cf.zones()
    cf.zones()
    assert len(cf.requests) == 1


class _RecordingTimeweb(dns_api.TimewebDns):
    PER_PAGE = 2

    def __init__(self, pages):
        super().__init__("tok")
        self.pages = pages
        self.offsets = []

    def _call(self, method, path, **kw):
        offset = (kw.get("params") or {}).get("offset", 0)
        self.offsets.append(offset)
        idx = offset // self.PER_PAGE
        return {"domains": self.pages[idx] if idx < len(self.pages) else []}


def test_timeweb_zones_follow_pagination():
    tw = _RecordingTimeweb([
        [{"fqdn": "a.ru"}, {"fqdn": "b.ru"}],
        [{"fqdn": "c.ru"}],
    ])
    assert tw.zones() == ["a.ru", "b.ru", "c.ru"]
    assert tw.offsets == [0, 2]


def test_timeweb_ignores_entries_without_fqdn():
    tw = _RecordingTimeweb([[{"fqdn": "a.ru"}, {}]])
    assert tw.zones() == ["a.ru"]


def test_pagination_is_bounded():
    """Провайдер, всегда отдающий полную страницу, не должен закрутить нас
    в бесконечный цикл внутри HTTP-запроса пользователя."""
    cf = _RecordingCloudflare([[{"name": f"z{i}.com"}, {"name": f"y{i}.com"}]
                               for i in range(dns_api.MAX_PAGES + 5)])
    cf.zones()
    assert len(cf.requests) == dns_api.MAX_PAGES


def test_timeweb_upsert_handles_nested_data_and_subdomain_registration():
    calls = []

    class _MockTimeweb(dns_api.TimewebDns):
        def _call(self, method, path, **kw):
            calls.append((method, path, kw))
            if method == "GET" and path == "/domains":
                return {"domains": [{"fqdn": "byteburners.ru"}]}
            if method == "GET" and path == "/domains/byteburners.ru/dns-records":
                return {
                    "dns_records": [
                        {"id": 101, "type": "A", "data": {"subdomain": "mail", "value": "10.0.0.5"}},
                        {"id": 102, "type": "A", "data": {"subdomain": "minio", "value": "192.168.31.26"}},
                    ]
                }
            if method == "POST" and path == "/domains/byteburners.ru/dns-records":
                body = kw.get("json") or {}
                # Эмулируем требование сначала зарегистрировать поддомен home
                if body.get("subdomain") == "home" and not any(
                    c[0] == "POST" and c[1] == "/domains/byteburners.ru/subdomains/home" for c in calls
                ):
                    raise dns_api.DnsError("Timeweb ответил 404: Subdomain not found")
                return {"dns_record": {"id": 201}}
            return {}

    tw = _MockTimeweb("tok")

    # 1) Новый поддомен home — сначала ловит 404, сам создаёт /subdomains/home и повторяет POST
    ok1, msg1 = tw.upsert("home.byteburners.ru", "A", "192.168.31.26")
    assert ok1 is True and "создана" in msg1
    assert any(c[0] == "POST" and c[1] == "/domains/byteburners.ru/subdomains/home" for c in calls)

    # 2) Существующий поддомен mail с другим IP — удаляет id=101 и создаёт новую запись
    ok2, msg2 = tw.upsert("mail.byteburners.ru", "A", "192.168.31.26")
    assert ok2 is True and "обновлена" in msg2
    assert any(c[0] == "DELETE" and c[1] == "/domains/byteburners.ru/dns-records/101" for c in calls)

    # 3) Существующий поддомен minio с тем же самым IP — лишних DELETE/POST не делает
    before_len = len(calls)
    ok3, msg3 = tw.upsert("minio.byteburners.ru", "A", "192.168.31.26")
    assert ok3 is True and "актуальна" in msg3
    assert all(c[0] == "GET" for c in calls[before_len:])


def test_timeweb_adapter_parses_fqdn_based_subdomain_records():
    from dns_manager.providers.timeweb import TimewebDnsAdapter
    from dns_manager.domain.models import RecordType

    # Случай, когда Timeweb возвращает fqdn поддомена, а data.subdomain пустой
    rec = TimewebDnsAdapter._parse_record(
        "byteburners.ru",
        {
            "id": 999,
            "type": "A",
            "fqdn": "home.byteburners.ru",
            "ttl": 600,
            "data": {"value": "192.168.31.26", "subdomain": ""},
        },
    )
    assert rec is not None
    assert rec.rtype == RecordType.A
    assert rec.subdomain == "home"
    assert rec.fqdn == "home.byteburners.ru"
    assert rec.value == "192.168.31.26"


def test_timeweb_creates_subdomain_slot_even_for_challenge_txt_record():
    """Критичный баг: для _aegis-challenge.vm1.merch-tu.ru sub == '_aegis-challenge.vm1'
    начинается с '_', из-за чего старый _ensure_subdomain_slot сразу выходил и
    не создавал слот поддомена /subdomains/vm1 перед записью TXT."""
    calls = []

    class _StrictSubdomainTimeweb(dns_api.TimewebDns):
        def _call(self, method, path, **kw):
            calls.append((method, path, kw))
            if method == "GET" and path == "/domains":
                return {"domains": [{"fqdn": "merch-tu.ru"}]}
            if method == "GET" and path.startswith("/domains/merch-tu.ru/"):
                return {"dns_records": []}
            if method == "POST" and path == "/domains/merch-tu.ru/dns-records":
                body = kw.get("json") or {}
                sub = body.get("subdomain") or ""
                has_slot = any(
                    c[0] == "POST" and c[1] == "/domains/merch-tu.ru/subdomains/vm1"
                    for c in calls
                )
                if "vm1" in sub and not has_slot:
                    raise dns_api.DnsError("Timeweb ответил 404: Subdomain vm1 not found")
                return {"dns_record": {"id": 501}}
            return {}

    tw = _StrictSubdomainTimeweb("tok")
    ok_txt, _ = tw.upsert("_aegis-challenge.vm1.merch-tu.ru", "TXT", "aegis-verify-123")
    ok_a, _ = tw.upsert("vm1.merch-tu.ru", "A", "192.168.31.26")
    assert ok_txt is True
    assert ok_a is True
    assert any(c[0] == "POST" and c[1] == "/domains/merch-tu.ru/subdomains/vm1" for c in calls)


def test_ensure_domain_dns_records_falls_back_to_db_token_and_mirrors_records(monkeypatch, tmp_path):
    """Если токен в .env устарел (401), ensure_domain_dns_records обязан переключиться
    на актуальный токен из БД «DNS-зоны», создать A и TXT записи и сохранить их в SADnsRecordModel."""
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from app.services import domains as dsvc
    from dns_manager.domain.models import ProviderConfigEntity
    from dns_manager.infrastructure.sa_models import (
        SADnsRecordModel,
        SADnsZone,
        SASyncResult,
        SATimewebConnection,
    )
    from dns_manager.infrastructure.sa_repositories import ProviderConfigRepository, RecordRepository, ZoneRepository

    env_file = tmp_path / ".env"
    env_file.write_text("TIMEWEB_DNS_API_TOKEN=expired-env-tok\n", encoding="utf-8")
    monkeypatch.setattr(dsvc, "REPO_ENV_PATH", str(env_file))
    monkeypatch.setenv("TIMEWEB_DNS_API_TOKEN", "expired-env-tok")
    monkeypatch.delenv("CLOUDFLARE_DNS_API_TOKEN", raising=False)

    created_calls = []

    class _StubTw:
        name = "timeweb"
        label = "Timeweb Cloud"

        def __init__(self, token):
            self.token = token

        def zones(self):
            if self.token != "valid-db-tok":
                raise dns_api.DnsError("Timeweb ответил 401: Unauthorized")
            return ["merch-tu.ru"]

        def zone_for(self, fqdn):
            return "merch-tu.ru" if fqdn.endswith("merch-tu.ru") else None

        def upsert(self, fqdn, rtype, value):
            if self.token != "valid-db-tok":
                raise dns_api.DnsError("Timeweb ответил 401: Unauthorized")
            created_calls.append((rtype, fqdn, value))
            return True, f"{rtype} {fqdn} создана"

    monkeypatch.setattr(dns_api, "TimewebDns", _StubTw)

    eng = create_engine("sqlite:///:memory:")
    for tbl in (
        SATimewebConnection.__table__,
        SADnsZone.__table__,
        SADnsRecordModel.__table__,
        SASyncResult.__table__,
    ):
        tbl.create(eng)
    Sess = sessionmaker(bind=eng)
    db = Sess()
    try:
        ProviderConfigRepository(db).save(
            ProviderConfigEntity(
                name="Timeweb DB",
                provider_type="timeweb",
                token="valid-db-tok",
                is_active=True,
            )
        )

        class _Dom:
            domain = "vm1.merch-tu.ru"
            verification_token = "aegis-verify-db777"
            last_error = None

        dom = _Dom()
        res = dsvc.ensure_domain_dns_records(db, dom, target_ip="192.168.31.26")
        assert res["auto"] is True
        # A-запись создаётся первой (регистрирует поддомен), следом TXT
        assert created_calls == [
            ("A", "vm1.merch-tu.ru", "192.168.31.26"),
            ("TXT", "_aegis-challenge.vm1.merch-tu.ru", "aegis-verify-db777"),
        ]
        # Обе записи сразу отражены в локальной БД «DNS-зоны»
        zone = ZoneRepository(db).get_by_name("merch-tu.ru")
        assert zone is not None
        recs = RecordRepository(db).list_by_zone(zone.id)
        assert {(r.rtype_str, r.subdomain, r.value) for r in recs} >= {
            ("A", "vm1", "192.168.31.26"),
            ("TXT", "_aegis-challenge.vm1", "aegis-verify-db777"),
        }
        assert "TIMEWEB_DNS_API_TOKEN=valid-db-tok" in env_file.read_text(encoding="utf-8")
    finally:
        db.close()


def test_occupied_and_zone_guards_block_foreign_and_duplicate_domains(monkeypatch):
    from app.services import domains as dsvc

    monkeypatch.setenv("PANEL_DOMAIN", "home.merch-tu.ru")
    monkeypatch.setenv("MAIL_DOMAIN", "mail.merch-tu.ru")

    class _FakeDom:
        def __init__(self, domain):
            self.domain = domain

    class _FakeDb:
        def query(self, model):
            class _Q:
                def all(self):
                    return [_FakeDom("vm1.merch-tu.ru")]
            return _Q()

    occ = dsvc.occupied_domains_map(_FakeDb())
    assert "home.merch-tu.ru" in occ and "служебный" in occ["home.merch-tu.ru"]
    assert "mail.merch-tu.ru" in occ
    assert "vm1.merch-tu.ru" in occ

    zones = ["merch-tu.ru"]
    assert dsvc.zone_matching_domain("vm2.merch-tu.ru", zones) == "merch-tu.ru"
    assert dsvc.zone_matching_domain("merch-tu.ru", zones) == "merch-tu.ru"
    assert dsvc.zone_matching_domain("app.example.com", zones) is None
    assert dsvc.zone_matching_domain("fakemerch-tu.ru", zones) is None


def test_create_domain_endpoint_blocks_foreign_and_duplicate_domains_and_creates_records(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool

    from app.api import domains as dom_api
    from app.core.auth import get_current_user
    from app.models.models import AppDeployment, Domain, User, VMTask
    from app.services import domains as dsvc
    from dns_manager.domain.models import DnsZoneEntity
    from dns_manager.infrastructure.sa_models import (
        SADnsRecordModel,
        SADnsZone,
        SASyncResult,
        SATimewebConnection,
    )
    from dns_manager.infrastructure.sa_repositories import ZoneRepository

    eng = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    for tbl in (
        User.__table__,
        VMTask.__table__,
        AppDeployment.__table__,
        Domain.__table__,
        SATimewebConnection.__table__,
        SADnsZone.__table__,
        SADnsRecordModel.__table__,
        SASyncResult.__table__,
    ):
        tbl.create(eng)
    Sess = sessionmaker(bind=eng, autocommit=False, autoflush=False)

    db = Sess()
    admin = User(id=1, username="admin", password_hash="x", role="admin")
    vm = VMTask(id=10, name="vm-web", os_type="ubuntu", cpu_cores=2, memory_gb=2, disk_gb=20, owner_id=1)
    db.add_all([admin, vm])
    db.commit()
    ZoneRepository(db).save(DnsZoneEntity(name="merch-tu.ru", is_active=True))
    db.close()

    monkeypatch.setattr(dom_api, "SessionLocal", Sess)
    monkeypatch.setenv("PANEL_DOMAIN", "home.merch-tu.ru")
    fake_prov = FakeProvider(zones=("merch-tu.ru",))
    monkeypatch.setattr(dns_api, "configured_provider", lambda: fake_prov)
    monkeypatch.setattr(dsvc, "REPO_ENV_PATH", "/nonexistent/.env")

    test_app = FastAPI()
    test_app.include_router(dom_api.router, prefix="/api/domains")
    test_app.dependency_overrides[get_current_user] = lambda: User(id=1, username="admin", password_hash="x", role="admin")
    client = TestClient(test_app)

    # 1) Левый домен вне зоны merch-tu.ru отклоняется с 400
    r_foreign = client.post(
        "/api/domains",
        json={"domain": "app.example.com", "target_type": "vm", "target_id": 10},
    )
    assert r_foreign.status_code == 400
    assert "merch-tu.ru" in r_foreign.json()["detail"]

    # 2) Служебный домен панели home.merch-tu.ru отклоняется с 400
    r_sys = client.post(
        "/api/domains",
        json={"domain": "home.merch-tu.ru", "target_type": "vm", "target_id": 10},
    )
    assert r_sys.status_code == 400
    assert "служебный" in r_sys.json()["detail"]

    # 3) Допустимый домен vm1.merch-tu.ru создаётся вместе с A и TXT записями
    r_ok = client.post(
        "/api/domains",
        json={"domain": "vm1.merch-tu.ru", "target_type": "vm", "target_id": 10},
    )
    assert r_ok.status_code == 201, r_ok.text
    payload = r_ok.json()
    assert payload["auto"] is True
    assert payload["domain"] == "vm1.merch-tu.ru"
    assert [c[0] for c in fake_prov.calls] == ["A", "TXT"]

    # 4) Повторное добавление того же домена отклоняется с 400
    r_dup = client.post(
        "/api/domains",
        json={"domain": "VM1.MERCH-TU.RU.", "target_type": "vm", "target_id": 10},
    )
    assert r_dup.status_code == 400
    assert "уже добавлен" in r_dup.json()["detail"]


def test_provider_deletion_protects_env_primary_and_deletes_others(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool

    from app.api import dns_zones as dz_api
    from app.core.auth import get_current_user
    from app.models.models import User
    from app.services import domains as dsvc
    from dns_manager.domain.models import DnsZoneEntity, ProviderConfigEntity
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
    from dns_manager.infrastructure.sa_repositories import ProviderConfigRepository, ZoneRepository

    monkeypatch.setenv("TIMEWEB_DNS_API_TOKEN", "env-main-tok-999")
    monkeypatch.delenv("CLOUDFLARE_DNS_API_TOKEN", raising=False)
    monkeypatch.setattr(dsvc, "REPO_ENV_PATH", "/nonexistent/.env")

    eng = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    for tbl in (
        User.__table__,
        SATimewebConnection.__table__,
        SADnsZone.__table__,
        SADnsRecordModel.__table__,
        SASyncResult.__table__,
        SADnsChangeLog.__table__,
        SAUserAuditLog.__table__,
        SADnsInAppNotification.__table__,
        SADnsUserRoleBinding.__table__,
    ):
        tbl.create(eng)
    Sess = sessionmaker(bind=eng, autocommit=False, autoflush=False)

    db = Sess()
    p_repo = ProviderConfigRepository(db)
    z_repo = ZoneRepository(db)
    env_cfg = p_repo.save(
        ProviderConfigEntity(
            name="Timeweb Cloud (из .env)",
            provider_type="timeweb",
            token="env-main-tok-999",
            is_active=True,
        )
    )
    extra_cfg = p_repo.save(
        ProviderConfigEntity(
            name="Второе подключение",
            provider_type="timeweb",
            token="other-tok-111",
            is_active=True,
        )
    )
    dup_cfg = p_repo.save(
        ProviderConfigEntity(
            name="Дубликат .env токена",
            provider_type="timeweb",
            token="env-main-tok-999",
            is_active=False,
        )
    )
    zone = z_repo.save(DnsZoneEntity(name="merch-tu.ru", connection_id=extra_cfg.id, is_active=True))
    env_id, extra_id, dup_id, zone_id = env_cfg.id, extra_cfg.id, dup_cfg.id, zone.id
    db.close()

    monkeypatch.setattr(dz_api, "SessionLocal", Sess)
    current = {"user": User(id=1, username="admin", password_hash="x", role="admin")}
    test_app = FastAPI()
    test_app.include_router(dz_api.router, prefix="/api/dns-zones")
    test_app.dependency_overrides[get_current_user] = lambda: current["user"]
    client = TestClient(test_app)

    # 1) Только одно основное подключение (.env) помечено is_env_primary=True
    r_list = client.get("/api/dns-zones/providers")
    assert r_list.status_code == 200
    by_id = {item["id"]: item for item in r_list.json()}
    assert by_id[env_id]["is_env_primary"] is True
    assert by_id[extra_id]["is_env_primary"] is False
    assert by_id[dup_id]["is_env_primary"] is False

    # 2) Обычный пользователь без права manage_providers получает 403
    current["user"] = User(id=2, username="student", password_hash="x", role="student")
    assert client.delete(f"/api/dns-zones/providers/{extra_id}").status_code == 403
    current["user"] = User(id=1, username="admin", password_hash="x", role="admin")

    # 3) Основное подключение из .env удалить нельзя (400)
    r_del_env = client.delete(f"/api/dns-zones/providers/{env_id}")
    assert r_del_env.status_code == 400
    assert ".env" in r_del_env.json()["detail"]

    # 4) Дубликат и второе подключение успешно удаляются; активность и зоны возвращаются к основному .env
    assert client.delete(f"/api/dns-zones/providers/{dup_id}").status_code == 200
    r_del_extra = client.delete(f"/api/dns-zones/providers/{extra_id}")
    assert r_del_extra.status_code == 200
    assert r_del_extra.json()["active_connection_id"] == env_id

    r_after = client.get("/api/dns-zones/providers").json()
    assert len(r_after) == 1
    assert r_after[0]["id"] == env_id
    assert r_after[0]["is_active"] is True
    assert r_after[0]["is_env_primary"] is True

    db_check = Sess()
    try:
        updated_zone = ZoneRepository(db_check).get_by_id(zone_id)
        assert updated_zone.connection_id == env_id
    finally:
        db_check.close()


def test_admin_dns_roles_auto_recover_and_cannot_be_modified_while_other_users_can(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool

    from app.api import dns_zones as dz_api
    from app.core.auth import get_current_user
    from app.models.models import User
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
    from dns_manager.infrastructure.sa_repositories import RoleBindingRepository
    from dns_manager.services.rbac import ROLE_ADMIN, ROLE_EDITOR

    eng = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    for tbl in (
        User.__table__,
        SATimewebConnection.__table__,
        SADnsZone.__table__,
        SADnsRecordModel.__table__,
        SASyncResult.__table__,
        SADnsChangeLog.__table__,
        SAUserAuditLog.__table__,
        SADnsInAppNotification.__table__,
        SADnsUserRoleBinding.__table__,
    ):
        tbl.create(eng)
    Sess = sessionmaker(bind=eng, autocommit=False, autoflush=False)

    db = Sess()
    admin_u = User(id=1, username="admin", password_hash="x", role="admin")
    student_u = User(id=2, username="student1", password_hash="x", role="student")
    db.add_all([admin_u, student_u])
    db.commit()
    # Эмулируем ситуацию, когда у admin ранее сняли все группы (groups_json = [])
    RoleBindingRepository(db).set_groups_for_user(1, "admin", [])
    db.close()

    monkeypatch.setattr(dz_api, "SessionLocal", Sess)
    test_app = FastAPI()
    test_app.include_router(dz_api.router, prefix="/api/dns-zones")
    test_app.dependency_overrides[get_current_user] = lambda: User(id=1, username="admin", password_hash="x", role="admin")
    client = TestClient(test_app)

    # 1) Автовосстановление: admin снова видит все права и вкладку ролей
    r_meta = client.get("/api/dns-zones/meta")
    assert r_meta.status_code == 200
    assert ROLE_ADMIN in r_meta.json()["groups"]
    assert "manage_roles" in r_meta.json()["permissions"]

    r_roles = client.get("/api/dns-zones/roles")
    assert r_roles.status_code == 200
    rows = {r["user_id"]: r for r in r_roles.json()}
    assert rows[1]["is_locked"] is True
    assert rows[1]["groups"] == [ROLE_ADMIN]
    assert rows[2]["is_locked"] is False

    # 2) Администратору нельзя поменять или снять роли (400)
    r_deny_admin = client.put("/api/dns-zones/roles/1", json={"groups": []})
    assert r_deny_admin.status_code == 400
    assert "администратор" in r_deny_admin.json()["detail"].lower()

    # 3) Другому пользователю (student1) роли менять можно (200)
    r_ok_student = client.put("/api/dns-zones/roles/2", json={"groups": [ROLE_EDITOR]})
    assert r_ok_student.status_code == 200
    assert r_ok_student.json()["groups"] == [ROLE_EDITOR]
