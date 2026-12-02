"""Фоновые и событийные задачи автоматического управления DNS-записями (tasks.py).

Поддерживает оба режима из раздела 3.3 курсовой работы:
1. Применение по расписанию (run_scheduled_dns_sync_tick) — сверка активных зон с auto_sync=True.
2. Применение по событию (handle_hosting_domain_event) — идемпотентное создание A и TXT-записей.
"""

from datetime import datetime, timezone
import logging
from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from .domain.models import SyncReport
from .infrastructure.sa_repositories import build_sqlalchemy_dns_service
from .services.facade import DnsManagementService

logger = logging.getLogger("dns_manager.tasks")


def run_scheduled_dns_sync_tick(
    *,
    service: Optional[DnsManagementService] = None,
    db: Optional[Session] = None,
    now: Optional[datetime] = None,
) -> List[SyncReport]:
    """Выполняет плановый цикл синхронизации всех зон, у которых наступило next_sync_at."""
    ts = now or datetime.now(timezone.utc)
    if service is not None:
        return service.run_due_scheduled_syncs(now=ts)

    if db is not None:
        svc = build_sqlalchemy_dns_service(db)
        return svc.run_due_scheduled_syncs(now=ts)

    from app.db import SessionLocal

    own_db = SessionLocal()
    try:
        svc = build_sqlalchemy_dns_service(own_db)
        return svc.run_due_scheduled_syncs(now=ts)
    finally:
        own_db.close()


def handle_hosting_domain_event(
    *,
    fqdn: str,
    challenge_fqdn: str,
    verification_token: str,
    target_ip: str,
    service: Optional[DnsManagementService] = None,
    db: Optional[Session] = None,
) -> Dict[str, Any]:
    """Обработчик автоматического создания DNS-записей по событию привязки домена."""
    if service is not None:
        return service.apply_hosting_domain_event(
            fqdn=fqdn,
            challenge_fqdn=challenge_fqdn,
            verification_token=verification_token,
            target_ip=target_ip,
        )

    if db is not None:
        svc = build_sqlalchemy_dns_service(db)
        return svc.apply_hosting_domain_event(
            fqdn=fqdn,
            challenge_fqdn=challenge_fqdn,
            verification_token=verification_token,
            target_ip=target_ip,
        )

    from app.db import SessionLocal

    own_db = SessionLocal()
    try:
        svc = build_sqlalchemy_dns_service(own_db)
        return svc.apply_hosting_domain_event(
            fqdn=fqdn,
            challenge_fqdn=challenge_fqdn,
            verification_token=verification_token,
            target_ip=target_ip,
        )
    finally:
        own_db.close()
