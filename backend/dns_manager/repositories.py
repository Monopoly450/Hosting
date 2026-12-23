"""Репозитории хранения данных в СУБД PostgreSQL (Django ORM и SQLAlchemy) и Fernet-шифрование."""

from datetime import datetime, timedelta, timezone
import os
from typing import Any, Dict, List, Optional

from .crypto import ProviderTokenCipher, mask_token
from .domain.models import (
    DnsEvent,
    DnsRecord,
    DnsZoneEntity,
    ProviderConfigEntity,
    RecordType,
    SyncReport,
    SyncStatus,
    build_fqdn,
    identify_env_primary_connection_id,
    normalize_fqdn,
    normalize_subdomain,
)
from .infrastructure.memory_repositories import (
    InMemoryChangeLogRepository,
    InMemoryNotificationRepository,
    InMemoryProviderConfigRepository,
    InMemoryRecordRepository,
    InMemorySyncResultRepository,
    InMemoryUserAuditRepository,
    InMemoryZoneRepository,
    build_in_memory_dns_service,
)
from .infrastructure.sa_repositories import (
    ChangeLogRepository,
    NotificationRepository,
    ProviderConfigRepository,
    RecordRepository,
    RoleBindingRepository,
    SyncResultRepository,
    UserAuditRepository,
    ZoneRepository,
    build_sqlalchemy_dns_service,
)
from .providers.base import DnsProvider
from .services.facade import DnsManagementService
from .services.notifications import InAppNotifier, NotificationService

from ._django_boot import ensure_django_ready

if ensure_django_ready():
    from django.db import transaction
    from django.utils import timezone as dj_tz

    from .models import (
        DJANGO_ORM_AVAILABLE,
        DnsChangeLog,
        DnsInAppNotification,
        DnsRecordModel,
        DnsZone,
        SyncResult,
        TimewebConnection,
        UserAuditLog,
    )
else:  # pragma: no cover
    DJANGO_ORM_AVAILABLE = False


if DJANGO_ORM_AVAILABLE:

    class DjangoProviderConfigRepository:
        """Репозиторий Django ORM для модели TimewebConnection с шифрованием Fernet."""

        def __init__(self, cipher: Optional[ProviderTokenCipher] = None) -> None:
            self._cipher = cipher or ProviderTokenCipher()

        def _to_entity(self, row: TimewebConnection) -> ProviderConfigEntity:
            return ProviderConfigEntity(
                id=row.id,
                name=row.name,
                provider_type=row.provider_type,
                token=self._cipher.decrypt(row.encrypted_token),
                timeout_sec=float(row.timeout_sec),
                max_retries=int(row.max_retries),
                is_active=bool(row.is_active),
                created_by_id=row.created_by_id,
            )

        def ensure_env_seed(self) -> Optional[ProviderConfigEntity]:
            if TimewebConnection.objects.exists():
                return None
            tw_tok = os.getenv("TIMEWEB_DNS_API_TOKEN", "").strip()
            if tw_tok:
                return self.save(
                    ProviderConfigEntity(
                        name="Timeweb Cloud (из .env)",
                        provider_type="timeweb",
                        token=tw_tok,
                        timeout_sec=10.0,
                        max_retries=3,
                        is_active=True,
                    )
                )
            return None

        def get_by_id(self, config_id: int) -> Optional[ProviderConfigEntity]:
            row = TimewebConnection.objects.filter(id=int(config_id)).first()
            return self._to_entity(row) if row else None

        def get_active(self) -> Optional[ProviderConfigEntity]:
            self.ensure_env_seed()
            row = TimewebConnection.objects.filter(is_active=True).order_by("-id").first()
            return self._to_entity(row) if row else None

        def get_env_primary_id(self) -> Optional[int]:
            self.ensure_env_seed()
            rows = list(TimewebConnection.objects.order_by("-id"))
            return identify_env_primary_connection_id([
                {
                    "id": r.id,
                    "name": r.name,
                    "provider_type": r.provider_type,
                    "token": self._cipher.decrypt(r.encrypted_token),
                    "is_active": bool(r.is_active),
                }
                for r in rows
            ])

        def list_all(self) -> List[Dict[str, Any]]:
            self.ensure_env_seed()
            rows = list(TimewebConnection.objects.order_by("-id"))
            decrypted = [(r, self._cipher.decrypt(r.encrypted_token)) for r in rows]
            primary_id = identify_env_primary_connection_id([
                {
                    "id": r.id,
                    "name": r.name,
                    "provider_type": r.provider_type,
                    "token": plain,
                    "is_active": bool(r.is_active),
                }
                for r, plain in decrypted
            ])
            out: List[Dict[str, Any]] = []
            for r, plain in decrypted:
                out.append({
                    "id": r.id,
                    "name": r.name,
                    "provider_type": r.provider_type,
                    "masked_token": mask_token(plain),
                    "has_token": bool(plain),
                    "timeout_sec": float(r.timeout_sec),
                    "max_retries": int(r.max_retries),
                    "is_active": bool(r.is_active),
                    "is_env_primary": bool(primary_id is not None and r.id == primary_id),
                    "created_by_id": r.created_by_id,
                })
            return out

        @transaction.atomic
        def delete_by_id(self, config_id: int) -> Optional[int]:
            cid = int(config_id)
            row = TimewebConnection.objects.filter(id=cid).first()
            if row is None:
                return None
            remaining = list(TimewebConnection.objects.exclude(id=cid).order_by("-id"))
            active_rem = next((r for r in remaining if r.is_active), None)
            if active_rem is None and remaining:
                rem_primary_id = identify_env_primary_connection_id([
                    {
                        "id": r.id,
                        "name": r.name,
                        "provider_type": r.provider_type,
                        "token": self._cipher.decrypt(r.encrypted_token),
                        "is_active": bool(r.is_active),
                    }
                    for r in remaining
                ])
                chosen = next((r for r in remaining if r.id == rem_primary_id), remaining[0])
                chosen.is_active = True
                chosen.save(update_fields=["is_active"])
                fallback_id: Optional[int] = int(chosen.id)
            else:
                fallback_id = int(active_rem.id) if active_rem is not None else None
            DnsZone.objects.filter(connection_id=cid).update(connection_id=fallback_id)
            row.delete()
            return fallback_id

        @transaction.atomic
        def save(self, config: ProviderConfigEntity) -> ProviderConfigEntity:
            row = (
                TimewebConnection.objects.filter(id=config.id).first()
                if config.id
                else TimewebConnection.objects.filter(name=config.name).first()
            )
            if config.is_active:
                TimewebConnection.objects.update(is_active=False)
            if row is None:
                row = TimewebConnection.objects.create(
                    name=config.name,
                    provider_type=config.provider_type,
                    encrypted_token=self._cipher.encrypt(config.token),
                    timeout_sec=float(config.timeout_sec),
                    max_retries=int(config.max_retries),
                    is_active=bool(config.is_active),
                    created_by_id=config.created_by_id,
                )
            else:
                row.name = config.name
                row.provider_type = config.provider_type
                if config.token:
                    row.encrypted_token = self._cipher.encrypt(config.token)
                row.timeout_sec = float(config.timeout_sec)
                row.max_retries = int(config.max_retries)
                row.is_active = bool(config.is_active)
                if config.created_by_id is not None:
                    row.created_by_id = config.created_by_id
                row.save()
            return self._to_entity(row)


    class DjangoRecordRepository:
        """Репозиторий Django ORM для модели DnsRecordModel."""

        @staticmethod
        def _to_domain(row: DnsRecordModel) -> DnsRecord:
            zname = row.zone.name
            return DnsRecord(
                fqdn=build_fqdn(row.subdomain, zname),
                subdomain=row.subdomain,
                rtype=RecordType(row.record_type),
                value=row.value,
                ttl=row.ttl,
                priority=row.priority,
                weight=row.weight,
                port=row.port,
                remote_id=row.remote_id,
                local_id=row.id,
            )

        def list_by_zone(self, zone_id: int) -> List[DnsRecord]:
            qs = DnsRecordModel.objects.select_related("zone").filter(zone_id=int(zone_id))
            return [self._to_domain(r) for r in qs]

        def list_rows_by_zone(self, zone_id: int) -> List[Dict[str, Any]]:
            qs = DnsRecordModel.objects.select_related("zone").filter(zone_id=int(zone_id))
            out: List[Dict[str, Any]] = []
            for r in qs:
                d = self._to_domain(r).to_dict()
                d["id"] = r.id
                d["zone_id"] = r.zone_id
                d["sync_status"] = r.sync_status
                out.append(d)
            return out

        def get_by_id(self, record_id: int) -> Optional[DnsRecord]:
            row = DnsRecordModel.objects.select_related("zone").filter(id=int(record_id)).first()
            return self._to_domain(row) if row else None

        @transaction.atomic
        def save_synced_record(
            self,
            zone_id: int,
            record: DnsRecord,
            sync_status: str = SyncStatus.SYNCED.value,
            record_id: Optional[int] = None,
        ) -> DnsRecord:
            zone = DnsZone.objects.get(id=int(zone_id))
            sub = normalize_subdomain(record.subdomain, zone.name)
            lookup = record_id or record.local_id
            row = (
                DnsRecordModel.objects.select_related("zone")
                .filter(id=int(lookup), zone_id=zone.id)
                .first()
                if lookup
                else None
            )
            if row is None and record.remote_id:
                row = (
                    DnsRecordModel.objects.select_related("zone")
                    .filter(zone_id=zone.id, remote_id=str(record.remote_id))
                    .first()
                )
            if row is None:
                for cand in DnsRecordModel.objects.select_related("zone").filter(
                    zone_id=zone.id,
                    record_type=record.rtype_str,
                    subdomain=sub,
                ):
                    if self._to_domain(cand).canonical_key() == record.canonical_key():
                        row = cand
                        break
            if row is None:
                row = DnsRecordModel.objects.create(
                    zone=zone,
                    remote_id=record.remote_id,
                    record_type=record.rtype_str,
                    subdomain=sub,
                    value=record.value,
                    ttl=record.ttl,
                    priority=record.priority,
                    weight=record.weight,
                    port=record.port,
                    sync_status=sync_status,
                )
            else:
                if record.remote_id is not None:
                    row.remote_id = record.remote_id
                row.record_type = record.rtype_str
                row.subdomain = sub
                row.value = record.value
                row.ttl = record.ttl
                row.priority = record.priority
                row.weight = record.weight
                row.port = record.port
                row.sync_status = sync_status
                row.save()
            return self._to_domain(row)

        def mark_pending_on_error(self, zone_id: int, zone_status: str) -> None:
            DnsRecordModel.objects.filter(zone_id=int(zone_id)).exclude(
                sync_status=SyncStatus.SYNCED.value
            ).update(sync_status=zone_status)

        def delete_by_id(self, record_id: int) -> bool:
            deleted, _ = DnsRecordModel.objects.filter(id=int(record_id)).delete()
            return bool(deleted)


    class DjangoZoneRepository:
        """Репозиторий Django ORM для модели DnsZone."""

        def __init__(self, record_repo: Optional[DjangoRecordRepository] = None) -> None:
            self._record_repo = record_repo or DjangoRecordRepository()

        def _to_entity(self, row: DnsZone) -> DnsZoneEntity:
            return DnsZoneEntity(
                id=row.id,
                name=row.name,
                connection_id=row.connection_id,
                auto_sync=row.auto_sync,
                sync_interval_min=row.sync_interval_min,
                is_active=row.is_active,
                last_sync_status=row.last_sync_status,
                next_sync_at=row.next_sync_at,
                records=self._record_repo.list_by_zone(row.id),
            )

        def list_all(self) -> List[DnsZoneEntity]:
            return [self._to_entity(r) for r in DnsZone.objects.all()]

        def get_by_id(self, zone_id: int) -> Optional[DnsZoneEntity]:
            row = DnsZone.objects.filter(id=int(zone_id)).first()
            return self._to_entity(row) if row else None

        def get_by_name(self, name: str) -> Optional[DnsZoneEntity]:
            row = DnsZone.objects.filter(name=normalize_fqdn(name)).first()
            return self._to_entity(row) if row else None

        @transaction.atomic
        def save(self, zone: DnsZoneEntity) -> DnsZoneEntity:
            norm = normalize_fqdn(zone.name)
            row = (
                DnsZone.objects.filter(id=zone.id).first()
                if zone.id
                else DnsZone.objects.filter(name=norm).first()
            )
            now = dj_tz.now()
            interval = max(1, int(zone.sync_interval_min))
            if row is None:
                nxt = zone.next_sync_at or (now + timedelta(minutes=interval) if zone.auto_sync else None)
                row = DnsZone.objects.create(
                    name=norm,
                    connection_id=zone.connection_id,
                    auto_sync=bool(zone.auto_sync),
                    sync_interval_min=interval,
                    next_sync_at=nxt,
                    last_sync_status=zone.last_sync_status or SyncStatus.PENDING.value,
                    is_active=bool(zone.is_active),
                )
            else:
                row.name = norm
                row.connection_id = zone.connection_id
                row.auto_sync = bool(zone.auto_sync)
                row.sync_interval_min = interval
                row.is_active = bool(zone.is_active)
                row.last_sync_status = zone.last_sync_status or row.last_sync_status
                row.next_sync_at = (
                    zone.next_sync_at or row.next_sync_at or (now + timedelta(minutes=interval))
                    if zone.auto_sync
                    else None
                )
                row.save()
            return self._to_entity(row)

        def mark_synced(self, zone_id: int, status: str, now: Optional[datetime] = None) -> None:
            row = DnsZone.objects.filter(id=int(zone_id)).first()
            if not row:
                return
            ts = now or dj_tz.now()
            row.last_sync_status = status
            if row.auto_sync:
                row.next_sync_at = ts + timedelta(minutes=max(1, int(row.sync_interval_min)))
            row.save()

        def list_due_for_sync(self, now: datetime) -> List[DnsZoneEntity]:
            out: List[DnsZoneEntity] = []
            for r in DnsZone.objects.filter(is_active=True, auto_sync=True):
                if r.next_sync_at is None or r.next_sync_at <= now:
                    out.append(self._to_entity(r))
            return out


    class DjangoChangeLogRepository:
        """Репозиторий Django ORM для модели DnsChangeLog."""

        def log_change(
            self,
            *,
            zone_id: Optional[int],
            user_id: Optional[int],
            operation: str,
            record_type: str,
            fqdn: str,
            old_state: Optional[Dict[str, Any]],
            new_state: Optional[Dict[str, Any]],
            attempts: int = 1,
            status: str = "success",
            error_text: str = "",
        ) -> Dict[str, Any]:
            row = DnsChangeLog.objects.create(
                zone_id=zone_id,
                user_id=user_id,
                operation=operation,
                record_type=record_type,
                fqdn=fqdn,
                old_state=old_state,
                new_state=new_state,
                attempts=max(1, int(attempts)),
                status=status,
                error_text=error_text or "",
            )
            return {"id": row.id, "fqdn": row.fqdn, "operation": row.operation, "status": row.status}

        def list_recent(self, limit: int = 100, zone_id: Optional[int] = None) -> List[Dict[str, Any]]:
            qs = DnsChangeLog.objects.all()
            if zone_id is not None:
                qs = qs.filter(zone_id=int(zone_id))
            return [
                {
                    "id": r.id,
                    "zone_id": r.zone_id,
                    "user_id": r.user_id,
                    "operation": r.operation,
                    "record_type": r.record_type,
                    "fqdn": r.fqdn,
                    "old_state": r.old_state,
                    "new_state": r.new_state,
                    "attempts": r.attempts,
                    "status": r.status,
                    "error_text": r.error_text,
                    "created_at": r.created_at.isoformat(),
                }
                for r in qs[: int(limit)]
            ]


    class DjangoSyncResultRepository:
        """Репозиторий Django ORM для модели SyncResult."""

        def save_report(self, zone_id: int, report: SyncReport) -> SyncReport:
            row = SyncResult.objects.create(
                zone_id=int(zone_id),
                trigger_type=report.trigger_type,
                created_cnt=report.created_cnt,
                updated_cnt=report.updated_cnt,
                deleted_cnt=report.deleted_cnt,
                unchanged_cnt=report.unchanged_cnt,
                attempts=max(1, int(report.attempts)),
                http_status=report.http_status,
                status=report.status,
                error_text=report.error_text or "",
                duration_ms=int(report.duration_ms),
                summary=dict(report.summary or {}),
            )
            return SyncReport(
                id=row.id,
                zone_name=report.zone_name,
                trigger_type=row.trigger_type,
                status=row.status,
                created_cnt=row.created_cnt,
                updated_cnt=row.updated_cnt,
                deleted_cnt=row.deleted_cnt,
                unchanged_cnt=row.unchanged_cnt,
                attempts=row.attempts,
                http_status=row.http_status,
                error_text=row.error_text,
                duration_ms=row.duration_ms,
                summary=dict(row.summary or {}),
            )

        def list_recent(self, limit: int = 100, zone_id: Optional[int] = None) -> List[Dict[str, Any]]:
            qs = SyncResult.objects.select_related("zone")
            if zone_id is not None:
                qs = qs.filter(zone_id=int(zone_id))
            return [
                {
                    "id": r.id,
                    "zone_id": r.zone_id,
                    "zone_name": r.zone.name if r.zone else "",
                    "trigger_type": r.trigger_type,
                    "created_cnt": r.created_cnt,
                    "updated_cnt": r.updated_cnt,
                    "deleted_cnt": r.deleted_cnt,
                    "unchanged_cnt": r.unchanged_cnt,
                    "attempts": r.attempts,
                    "http_status": r.http_status,
                    "status": r.status,
                    "error_text": r.error_text,
                    "duration_ms": r.duration_ms,
                    "summary": r.summary,
                    "finished_at": r.finished_at.isoformat(),
                }
                for r in qs[: int(limit)]
            ]


    class DjangoUserAuditRepository:
        """Репозиторий Django ORM для модели UserAuditLog."""

        def log_action(
            self,
            *,
            user_id: Optional[int],
            username: str,
            ip_address: str,
            action_type: str,
            target_object: str,
            is_allowed: bool,
            details: str = "",
        ) -> Dict[str, Any]:
            row = UserAuditLog.objects.create(
                user_id=user_id,
                username=username or "anonymous",
                ip_address=ip_address or "127.0.0.1",
                action_type=action_type,
                target_object=target_object or "",
                is_allowed=bool(is_allowed),
                details=details or "",
            )
            return {"id": row.id, "action_type": row.action_type, "is_allowed": row.is_allowed}

        def list_recent(self, limit: int = 100) -> List[Dict[str, Any]]:
            return [
                {
                    "id": r.id,
                    "user_id": r.user_id,
                    "username": r.username,
                    "ip_address": r.ip_address,
                    "action_type": r.action_type,
                    "target_object": r.target_object,
                    "is_allowed": r.is_allowed,
                    "details": r.details,
                    "created_at": r.created_at.isoformat(),
                }
                for r in UserAuditLog.objects.all()[: int(limit)]
            ]


    class DjangoNotificationRepository:
        """Репозиторий Django ORM для модели DnsInAppNotification."""

        def save_notification(self, event: DnsEvent) -> Dict[str, Any]:
            row = DnsInAppNotification.objects.create(
                event_type=event.event_type,
                severity=event.severity,
                zone_name=event.zone_name,
                title=event.title,
                message=event.message,
                attempts=max(1, int(event.attempts)),
                http_status=event.http_status,
                sync_result_id=event.sync_result_id,
                is_read=False,
            )
            return {"id": row.id}

        def list_recent(self, limit: int = 50, unread_only: bool = False) -> List[Dict[str, Any]]:
            qs = DnsInAppNotification.objects.all()
            if unread_only:
                qs = qs.filter(is_read=False)
            return [
                {
                    "id": r.id,
                    "event_type": r.event_type,
                    "severity": r.severity,
                    "zone_name": r.zone_name,
                    "title": r.title,
                    "message": r.message,
                    "attempts": r.attempts,
                    "http_status": r.http_status,
                    "sync_result_id": r.sync_result_id,
                    "is_read": r.is_read,
                    "created_at": r.created_at.isoformat(),
                }
                for r in qs[: int(limit)]
            ]

        def mark_read(self, notification_id: int) -> bool:
            return bool(DnsInAppNotification.objects.filter(id=int(notification_id)).update(is_read=True))


    def build_django_dns_service(
        *,
        provider_override: Optional[DnsProvider] = None,
    ) -> DnsManagementService:
        """Собирает DnsManagementService поверх Django ORM."""
        rec_repo = DjangoRecordRepository()
        notif_repo = DjangoNotificationRepository()
        return DnsManagementService(
            provider_repo=DjangoProviderConfigRepository(),
            zone_repo=DjangoZoneRepository(rec_repo),
            record_repo=rec_repo,
            changelog_repo=DjangoChangeLogRepository(),
            sync_result_repo=DjangoSyncResultRepository(),
            audit_repo=DjangoUserAuditRepository(),
            notification_repo=notif_repo,
            notifier=NotificationService([InAppNotifier(notif_repo)]),
            provider_override=provider_override,
        )

__all__ = [
    "ProviderConfigRepository",
    "ZoneRepository",
    "RecordRepository",
    "ChangeLogRepository",
    "SyncResultRepository",
    "UserAuditRepository",
    "NotificationRepository",
    "RoleBindingRepository",
    "InMemoryProviderConfigRepository",
    "InMemoryZoneRepository",
    "InMemoryRecordRepository",
    "InMemoryChangeLogRepository",
    "InMemorySyncResultRepository",
    "InMemoryUserAuditRepository",
    "InMemoryNotificationRepository",
    "build_sqlalchemy_dns_service",
    "build_in_memory_dns_service",
]
