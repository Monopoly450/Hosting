"""Классы-репозитории PostgreSQL на базе SQLAlchemy ORM с шифрованием токенов Fernet."""

from datetime import datetime, timedelta, timezone
import os
from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from ..crypto import ProviderTokenCipher, mask_token
from ..domain.models import (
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
from ..providers.base import DnsProvider
from ..services.facade import DnsManagementService
from ..services.notifications import (
    EmailNotifier,
    InAppNotifier,
    NotificationService,
    WebhookTelegramNotifier,
)
from ..services.rbac import ALL_DNS_GROUPS, ROLE_ADMIN, ROLE_VIEWER
from .sa_models import (
    SADnsChangeLog,
    SADnsInAppNotification,
    SADnsRecordModel,
    SADnsUserRoleBinding,
    SADnsZone,
    SASyncResult,
    SATimewebConnection,
    SAUserAuditLog,
)


def _to_naive_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def _to_aware_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _now_naive() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


class ProviderConfigRepository:
    """Репозиторий настроек подключения к внешнему DNS-провайдеру (TimewebConnection)."""

    def __init__(self, db: Session, cipher: Optional[ProviderTokenCipher] = None) -> None:
        self._db = db
        self._cipher = cipher or ProviderTokenCipher()

    def _to_entity(self, row: SATimewebConnection) -> ProviderConfigEntity:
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
        """Если БД пуста, но в окружении задан TIMEWEB_DNS_API_TOKEN — создаёт подключение."""
        existing = self._db.query(SATimewebConnection).first()
        if existing is not None:
            return None
        tw_token = os.getenv("TIMEWEB_DNS_API_TOKEN", "").strip()
        cf_token = os.getenv("CLOUDFLARE_DNS_API_TOKEN", "").strip()
        if tw_token:
            return self.save(
                ProviderConfigEntity(
                    name="Timeweb Cloud (из .env)",
                    provider_type="timeweb",
                    token=tw_token,
                    timeout_sec=10.0,
                    max_retries=3,
                    is_active=True,
                )
            )
        if cf_token:
            return self.save(
                ProviderConfigEntity(
                    name="Cloudflare DNS (из .env)",
                    provider_type="cloudflare",
                    token=cf_token,
                    timeout_sec=10.0,
                    max_retries=3,
                    is_active=True,
                )
            )
        return None

    def get_by_id(self, config_id: int) -> Optional[ProviderConfigEntity]:
        row = (
            self._db.query(SATimewebConnection)
            .filter(SATimewebConnection.id == int(config_id))
            .first()
        )
        return self._to_entity(row) if row else None

    def get_active(self) -> Optional[ProviderConfigEntity]:
        self.ensure_env_seed()
        row = (
            self._db.query(SATimewebConnection)
            .filter(SATimewebConnection.is_active.is_(True))
            .order_by(SATimewebConnection.id.desc())
            .first()
        )
        return self._to_entity(row) if row else None

    def get_env_primary_id(self) -> Optional[int]:
        self.ensure_env_seed()
        rows = (
            self._db.query(SATimewebConnection)
            .order_by(SATimewebConnection.id.desc())
            .all()
        )
        items = [
            {
                "id": r.id,
                "name": r.name,
                "provider_type": r.provider_type,
                "token": self._cipher.decrypt(r.encrypted_token),
                "is_active": bool(r.is_active),
            }
            for r in rows
        ]
        return identify_env_primary_connection_id(items)

    def list_all(self) -> List[Dict[str, Any]]:
        self.ensure_env_seed()
        rows = (
            self._db.query(SATimewebConnection)
            .order_by(SATimewebConnection.id.desc())
            .all()
        )
        decrypted_items = []
        for r in rows:
            plain = self._cipher.decrypt(r.encrypted_token)
            decrypted_items.append((r, plain))

        primary_id = identify_env_primary_connection_id([
            {
                "id": r.id,
                "name": r.name,
                "provider_type": r.provider_type,
                "token": plain,
                "is_active": bool(r.is_active),
            }
            for r, plain in decrypted_items
        ])

        out: List[Dict[str, Any]] = []
        for r, plain in decrypted_items:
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
                "updated_at": r.updated_at.isoformat() if r.updated_at else None,
            })
        return out

    def delete_by_id(self, config_id: int) -> Optional[int]:
        cid = int(config_id)
        row = (
            self._db.query(SATimewebConnection)
            .filter(SATimewebConnection.id == cid)
            .first()
        )
        if row is None:
            return None

        remaining = (
            self._db.query(SATimewebConnection)
            .filter(SATimewebConnection.id != cid)
            .order_by(SATimewebConnection.id.desc())
            .all()
        )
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
            chosen.updated_at = _now_naive()
            fallback_id: Optional[int] = int(chosen.id)
        else:
            fallback_id = int(active_rem.id) if active_rem is not None else None

        # Перепривязываем зоны ДО удаления строки подключения, иначе ORM relationship
        # успеет сбросить connection_id в NULL при flush().
        (
            self._db.query(SADnsZone)
            .filter(SADnsZone.connection_id == cid)
            .update({"connection_id": fallback_id}, synchronize_session=False)
        )
        self._db.flush()
        self._db.expire(row, ["zones"])
        self._db.delete(row)
        self._db.commit()
        return fallback_id

    def save(self, config: ProviderConfigEntity) -> ProviderConfigEntity:
        row: Optional[SATimewebConnection] = None
        if config.id is not None:
            row = (
                self._db.query(SATimewebConnection)
                .filter(SATimewebConnection.id == int(config.id))
                .first()
            )
        if row is None:
            row = (
                self._db.query(SATimewebConnection)
                .filter(SATimewebConnection.name == config.name)
                .first()
            )

        if config.is_active:
            self._db.query(SATimewebConnection).update({"is_active": False})

        if row is None:
            row = SATimewebConnection(
                name=config.name,
                provider_type=config.provider_type,
                encrypted_token=self._cipher.encrypt(config.token),
                timeout_sec=float(config.timeout_sec),
                max_retries=int(config.max_retries),
                is_active=bool(config.is_active),
                created_by_id=config.created_by_id,
            )
            self._db.add(row)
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
            row.updated_at = _now_naive()

        self._db.commit()
        self._db.refresh(row)
        return self._to_entity(row)


class RecordRepository:
    """Репозиторий ресурсных записей доменной зоны (DnsRecordModel)."""

    def __init__(self, db: Session) -> None:
        self._db = db

    def _to_domain(self, row: SADnsRecordModel, zone_name: Optional[str] = None) -> DnsRecord:
        zname = zone_name or (row.zone.name if row.zone else "")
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
        zone = self._db.query(SADnsZone).filter(SADnsZone.id == int(zone_id)).first()
        zname = zone.name if zone else ""
        rows = (
            self._db.query(SADnsRecordModel)
            .filter(SADnsRecordModel.zone_id == int(zone_id))
            .order_by(SADnsRecordModel.record_type.asc(), SADnsRecordModel.subdomain.asc(), SADnsRecordModel.id.asc())
            .all()
        )
        return [self._to_domain(r, zname) for r in rows]

    def list_rows_by_zone(self, zone_id: int) -> List[Dict[str, Any]]:
        zone = self._db.query(SADnsZone).filter(SADnsZone.id == int(zone_id)).first()
        zname = zone.name if zone else ""
        rows = (
            self._db.query(SADnsRecordModel)
            .filter(SADnsRecordModel.zone_id == int(zone_id))
            .order_by(SADnsRecordModel.record_type.asc(), SADnsRecordModel.subdomain.asc(), SADnsRecordModel.id.asc())
            .all()
        )
        out: List[Dict[str, Any]] = []
        for r in rows:
            dom = self._to_domain(r, zname)
            d = dom.to_dict()
            d["id"] = r.id
            d["zone_id"] = r.zone_id
            d["sync_status"] = r.sync_status
            d["updated_at"] = r.updated_at.isoformat() if r.updated_at else None
            out.append(d)
        return out

    def get_by_id(self, record_id: int) -> Optional[DnsRecord]:
        row = (
            self._db.query(SADnsRecordModel)
            .filter(SADnsRecordModel.id == int(record_id))
            .first()
        )
        return self._to_domain(row) if row else None

    def save_synced_record(
        self,
        zone_id: int,
        record: DnsRecord,
        sync_status: str = SyncStatus.SYNCED.value,
        record_id: Optional[int] = None,
    ) -> DnsRecord:
        zid = int(zone_id)
        zone = self._db.query(SADnsZone).filter(SADnsZone.id == zid).first()
        zname = zone.name if zone else ""
        sub = normalize_subdomain(record.subdomain, zname)

        row: Optional[SADnsRecordModel] = None
        lookup_id = record_id or record.local_id
        if lookup_id is not None:
            row = (
                self._db.query(SADnsRecordModel)
                .filter(SADnsRecordModel.id == int(lookup_id), SADnsRecordModel.zone_id == zid)
                .first()
            )
        if row is None and record.remote_id:
            row = (
                self._db.query(SADnsRecordModel)
                .filter(
                    SADnsRecordModel.zone_id == zid,
                    SADnsRecordModel.remote_id == str(record.remote_id),
                )
                .first()
            )
        if row is None:
            candidates = (
                self._db.query(SADnsRecordModel)
                .filter(
                    SADnsRecordModel.zone_id == zid,
                    SADnsRecordModel.record_type == record.rtype_str,
                    SADnsRecordModel.subdomain == sub,
                )
                .all()
            )
            for cand in candidates:
                if self._to_domain(cand, zname).canonical_key() == record.canonical_key():
                    row = cand
                    break

        if row is None:
            row = SADnsRecordModel(
                zone_id=zid,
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
            self._db.add(row)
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
            row.updated_at = _now_naive()

        self._db.commit()
        self._db.refresh(row)
        return self._to_domain(row, zname)

    def mark_pending_on_error(self, zone_id: int, zone_status: str) -> None:
        (
            self._db.query(SADnsRecordModel)
            .filter(
                SADnsRecordModel.zone_id == int(zone_id),
                SADnsRecordModel.sync_status != SyncStatus.SYNCED.value,
            )
            .update({"sync_status": zone_status}, synchronize_session=False)
        )
        self._db.commit()

    def delete_by_id(self, record_id: int) -> bool:
        deleted = (
            self._db.query(SADnsRecordModel)
            .filter(SADnsRecordModel.id == int(record_id))
            .delete(synchronize_session=False)
        )
        self._db.commit()
        return bool(deleted)


class ZoneRepository:
    """Репозиторий доменных зон и расписания их автоматической синхронизации (DnsZone)."""

    def __init__(self, db: Session, record_repo: Optional[RecordRepository] = None) -> None:
        self._db = db
        self._record_repo = record_repo or RecordRepository(db)

    def _to_entity(self, row: SADnsZone) -> DnsZoneEntity:
        recs = self._record_repo.list_by_zone(row.id)
        return DnsZoneEntity(
            id=row.id,
            name=row.name,
            connection_id=row.connection_id,
            auto_sync=bool(row.auto_sync),
            sync_interval_min=int(row.sync_interval_min),
            is_active=bool(row.is_active),
            last_sync_status=row.last_sync_status,
            next_sync_at=_to_aware_utc(row.next_sync_at),
            records=recs,
        )

    def list_all(self) -> List[DnsZoneEntity]:
        rows = self._db.query(SADnsZone).order_by(SADnsZone.name.asc()).all()
        return [self._to_entity(r) for r in rows]

    def get_by_id(self, zone_id: int) -> Optional[DnsZoneEntity]:
        row = self._db.query(SADnsZone).filter(SADnsZone.id == int(zone_id)).first()
        return self._to_entity(row) if row else None

    def get_by_name(self, name: str) -> Optional[DnsZoneEntity]:
        norm = normalize_fqdn(name)
        row = self._db.query(SADnsZone).filter(SADnsZone.name == norm).first()
        return self._to_entity(row) if row else None

    def save(self, zone: DnsZoneEntity) -> DnsZoneEntity:
        norm = normalize_fqdn(zone.name)
        row: Optional[SADnsZone] = None
        if zone.id is not None:
            row = self._db.query(SADnsZone).filter(SADnsZone.id == int(zone.id)).first()
        if row is None:
            row = self._db.query(SADnsZone).filter(SADnsZone.name == norm).first()

        now = _now_naive()
        interval = max(1, int(zone.sync_interval_min))
        if row is None:
            next_at = (
                _to_naive_utc(zone.next_sync_at)
                if zone.next_sync_at is not None
                else (now + timedelta(minutes=interval) if zone.auto_sync else None)
            )
            row = SADnsZone(
                name=norm,
                connection_id=zone.connection_id,
                auto_sync=bool(zone.auto_sync),
                sync_interval_min=interval,
                next_sync_at=next_at,
                last_sync_status=zone.last_sync_status or SyncStatus.PENDING.value,
                is_active=bool(zone.is_active),
            )
            self._db.add(row)
        else:
            row.name = norm
            row.connection_id = zone.connection_id
            row.auto_sync = bool(zone.auto_sync)
            row.sync_interval_min = interval
            row.is_active = bool(zone.is_active)
            if zone.last_sync_status:
                row.last_sync_status = zone.last_sync_status
            if zone.auto_sync:
                row.next_sync_at = _to_naive_utc(zone.next_sync_at) or row.next_sync_at or (
                    now + timedelta(minutes=interval)
                )
            else:
                row.next_sync_at = None
            row.updated_at = now

        self._db.commit()
        self._db.refresh(row)
        return self._to_entity(row)

    def mark_synced(
        self,
        zone_id: int,
        status: str,
        now: Optional[datetime] = None,
    ) -> None:
        row = self._db.query(SADnsZone).filter(SADnsZone.id == int(zone_id)).first()
        if not row:
            return
        ts = _to_naive_utc(now) or _now_naive()
        row.last_sync_status = status
        row.updated_at = ts
        if row.auto_sync:
            row.next_sync_at = ts + timedelta(minutes=max(1, int(row.sync_interval_min)))
        self._db.commit()

    def list_due_for_sync(self, now: datetime) -> List[DnsZoneEntity]:
        ts = _to_naive_utc(now) or _now_naive()
        rows = (
            self._db.query(SADnsZone)
            .filter(
                SADnsZone.is_active.is_(True),
                SADnsZone.auto_sync.is_(True),
            )
            .all()
        )
        due: List[DnsZoneEntity] = []
        for r in rows:
            if r.next_sync_at is None or r.next_sync_at <= ts:
                due.append(self._to_entity(r))
        return due

    def delete_by_id(self, zone_id: int) -> bool:
        row = self._db.query(SADnsZone).filter(SADnsZone.id == int(zone_id)).first()
        if not row:
            return False
        self._db.delete(row)
        self._db.commit()
        return True


class ChangeLogRepository:
    """Репозиторий журнала изменений DNS-записей (DnsChangeLog)."""

    def __init__(self, db: Session) -> None:
        self._db = db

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
        row = SADnsChangeLog(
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
        self._db.add(row)
        self._db.commit()
        self._db.refresh(row)
        return self._to_dict(row)

    @staticmethod
    def _to_dict(row: SADnsChangeLog) -> Dict[str, Any]:
        return {
            "id": row.id,
            "zone_id": row.zone_id,
            "user_id": row.user_id,
            "operation": row.operation,
            "record_type": row.record_type,
            "fqdn": row.fqdn,
            "old_state": row.old_state,
            "new_state": row.new_state,
            "attempts": row.attempts,
            "status": row.status,
            "error_text": row.error_text,
            "created_at": row.created_at.isoformat() if row.created_at else None,
        }

    def list_recent(self, limit: int = 100, zone_id: Optional[int] = None) -> List[Dict[str, Any]]:
        q = self._db.query(SADnsChangeLog)
        if zone_id is not None:
            q = q.filter(SADnsChangeLog.zone_id == int(zone_id))
        rows = q.order_by(SADnsChangeLog.id.desc()).limit(int(limit)).all()
        return [self._to_dict(r) for r in rows]


class SyncResultRepository:
    """Репозиторий отчётов синхронизации зон (SyncResult)."""

    def __init__(self, db: Session) -> None:
        self._db = db

    def save_report(self, zone_id: int, report: SyncReport) -> SyncReport:
        now = _now_naive()
        started = now - timedelta(milliseconds=max(0, int(report.duration_ms)))
        row = SASyncResult(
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
            started_at=started,
            finished_at=now,
        )
        self._db.add(row)
        self._db.commit()
        self._db.refresh(row)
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

    def _to_dict(self, row: SASyncResult) -> Dict[str, Any]:
        return {
            "id": row.id,
            "zone_id": row.zone_id,
            "zone_name": row.zone.name if row.zone else "",
            "trigger_type": row.trigger_type,
            "created_cnt": row.created_cnt,
            "updated_cnt": row.updated_cnt,
            "deleted_cnt": row.deleted_cnt,
            "unchanged_cnt": row.unchanged_cnt,
            "attempts": row.attempts,
            "http_status": row.http_status,
            "status": row.status,
            "error_text": row.error_text,
            "duration_ms": row.duration_ms,
            "summary": row.summary or {},
            "started_at": row.started_at.isoformat() if row.started_at else None,
            "finished_at": row.finished_at.isoformat() if row.finished_at else None,
        }

    def get_by_id(self, result_id: int) -> Optional[Dict[str, Any]]:
        row = self._db.query(SASyncResult).filter(SASyncResult.id == int(result_id)).first()
        return self._to_dict(row) if row else None

    def list_recent(self, limit: int = 100, zone_id: Optional[int] = None) -> List[Dict[str, Any]]:
        q = self._db.query(SASyncResult)
        if zone_id is not None:
            q = q.filter(SASyncResult.zone_id == int(zone_id))
        rows = q.order_by(SASyncResult.id.desc()).limit(int(limit)).all()
        return [self._to_dict(r) for r in rows]


class UserAuditRepository:
    """Репозиторий журнала безопасности и действий пользователей (UserAuditLog)."""

    def __init__(self, db: Session) -> None:
        self._db = db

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
        row = SAUserAuditLog(
            user_id=user_id,
            username=username or "anonymous",
            ip_address=ip_address or "127.0.0.1",
            action_type=action_type,
            target_object=target_object or "",
            is_allowed=bool(is_allowed),
            details=details or "",
        )
        self._db.add(row)
        self._db.commit()
        self._db.refresh(row)
        return self._to_dict(row)

    @staticmethod
    def _to_dict(row: SAUserAuditLog) -> Dict[str, Any]:
        return {
            "id": row.id,
            "user_id": row.user_id,
            "username": row.username,
            "ip_address": row.ip_address,
            "action_type": row.action_type,
            "target_object": row.target_object,
            "is_allowed": bool(row.is_allowed),
            "details": row.details,
            "created_at": row.created_at.isoformat() if row.created_at else None,
        }

    def list_recent(self, limit: int = 100) -> List[Dict[str, Any]]:
        rows = (
            self._db.query(SAUserAuditLog)
            .order_by(SAUserAuditLog.id.desc())
            .limit(int(limit))
            .all()
        )
        return [self._to_dict(r) for r in rows]


class NotificationRepository:
    """Репозиторий внутрисистемных уведомлений InAppNotifier."""

    def __init__(self, db: Session) -> None:
        self._db = db

    def save_notification(self, event: DnsEvent) -> Dict[str, Any]:
        row = SADnsInAppNotification(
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
        self._db.add(row)
        self._db.commit()
        self._db.refresh(row)
        return self._to_dict(row)

    @staticmethod
    def _to_dict(row: SADnsInAppNotification) -> Dict[str, Any]:
        return {
            "id": row.id,
            "event_type": row.event_type,
            "severity": row.severity,
            "zone_name": row.zone_name,
            "title": row.title,
            "message": row.message,
            "attempts": row.attempts,
            "http_status": row.http_status,
            "sync_result_id": row.sync_result_id,
            "is_read": bool(row.is_read),
            "created_at": row.created_at.isoformat() if row.created_at else None,
        }

    def list_recent(self, limit: int = 50, unread_only: bool = False) -> List[Dict[str, Any]]:
        q = self._db.query(SADnsInAppNotification)
        if unread_only:
            q = q.filter(SADnsInAppNotification.is_read.is_(False))
        rows = q.order_by(SADnsInAppNotification.id.desc()).limit(int(limit)).all()
        return [self._to_dict(r) for r in rows]

    def mark_read(self, notification_id: int) -> bool:
        updated = (
            self._db.query(SADnsInAppNotification)
            .filter(SADnsInAppNotification.id == int(notification_id))
            .update({"is_read": True}, synchronize_session=False)
        )
        self._db.commit()
        return bool(updated)

    def mark_all_read(self) -> int:
        updated = (
            self._db.query(SADnsInAppNotification)
            .filter(SADnsInAppNotification.is_read.is_(False))
            .update({"is_read": True}, synchronize_session=False)
        )
        self._db.commit()
        return int(updated)


class RoleBindingRepository:
    """Репозиторий привязки пользователей к 4 ролевым группам модуля DNS."""

    def __init__(self, db: Session) -> None:
        self._db = db

    def get_groups_for_user(self, user_id: int, default_is_admin: bool = False) -> List[str]:
        row = (
            self._db.query(SADnsUserRoleBinding)
            .filter(SADnsUserRoleBinding.user_id == int(user_id))
            .first()
        )
        if default_is_admin:
            # Системный администратор панели всегда сохраняет роль «Администраторы DNS»
            # и автоматически восстанавливается, если запись в БД была ранее очищена.
            if row is not None and row.groups_json != [ROLE_ADMIN]:
                row.groups_json = [ROLE_ADMIN]
                row.updated_at = _now_naive()
                self._db.commit()
            return [ROLE_ADMIN]
        if row is not None and isinstance(row.groups_json, list):
            return [g for g in row.groups_json if g in ALL_DNS_GROUPS]
        return [ROLE_VIEWER]

    def set_groups_for_user(self, user_id: int, username: str, groups: List[str]) -> List[str]:
        valid = [g for g in groups if g in ALL_DNS_GROUPS]
        row = (
            self._db.query(SADnsUserRoleBinding)
            .filter(SADnsUserRoleBinding.user_id == int(user_id))
            .first()
        )
        if row is None:
            row = SADnsUserRoleBinding(
                user_id=int(user_id),
                username=username,
                groups_json=valid,
            )
            self._db.add(row)
        else:
            row.username = username
            row.groups_json = valid
            row.updated_at = _now_naive()
        self._db.commit()
        return valid


def build_sqlalchemy_dns_service(
    db: Session,
    *,
    provider_override: Optional[DnsProvider] = None,
) -> DnsManagementService:
    """Собирает DnsManagementService с репозиториями PostgreSQL и каналами уведомлений."""
    provider_repo = ProviderConfigRepository(db)
    record_repo = RecordRepository(db)
    zone_repo = ZoneRepository(db, record_repo=record_repo)
    changelog_repo = ChangeLogRepository(db)
    sync_result_repo = SyncResultRepository(db)
    audit_repo = UserAuditRepository(db)
    notif_repo = NotificationRepository(db)

    channels = [InAppNotifier(notif_repo)]
    smtp_host = os.getenv("DNS_NOTIFY_SMTP_HOST", "").strip()
    email_to = [
        x.strip()
        for x in os.getenv("DNS_NOTIFY_EMAILS", "").split(",")
        if x.strip()
    ]
    if smtp_host and email_to:
        channels.append(EmailNotifier(smtp_host=smtp_host, recipients=email_to))

    webhook_url = os.getenv("DNS_NOTIFY_WEBHOOK_URL", "").strip()
    tg_token = os.getenv("DNS_NOTIFY_TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.getenv("DNS_NOTIFY_TELEGRAM_CHAT_ID", "").strip()
    if webhook_url or (tg_token and tg_chat):
        channels.append(
            WebhookTelegramNotifier(
                webhook_url=webhook_url,
                telegram_bot_token=tg_token,
                telegram_chat_id=tg_chat,
            )
        )

    return DnsManagementService(
        provider_repo=provider_repo,
        zone_repo=zone_repo,
        record_repo=record_repo,
        changelog_repo=changelog_repo,
        sync_result_repo=sync_result_repo,
        audit_repo=audit_repo,
        notification_repo=notif_repo,
        notifier=NotificationService(channels),
        provider_override=provider_override,
    )
