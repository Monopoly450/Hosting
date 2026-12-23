"""Реализации репозиториев в оперативной памяти для модульного тестирования ООП-ядра."""

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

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
from ..services.notifications import NotificationService


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


class InMemoryProviderConfigRepository:
    """Хранилище настроек подключения к DNS-провайдерам с шифрованием Fernet."""

    def __init__(self, cipher: Optional[ProviderTokenCipher] = None) -> None:
        self._cipher = cipher or ProviderTokenCipher()
        self._rows: Dict[int, Dict[str, Any]] = {}
        self._seq = 0

    def _to_entity(self, row: Dict[str, Any]) -> ProviderConfigEntity:
        return ProviderConfigEntity(
            id=row["id"],
            name=row["name"],
            provider_type=row["provider_type"],
            token=self._cipher.decrypt(row["encrypted_token"]),
            timeout_sec=row["timeout_sec"],
            max_retries=row["max_retries"],
            is_active=row["is_active"],
            created_by_id=row.get("created_by_id"),
        )

    def get_by_id(self, config_id: int) -> Optional[ProviderConfigEntity]:
        row = self._rows.get(int(config_id))
        return self._to_entity(row) if row else None

    def get_active(self) -> Optional[ProviderConfigEntity]:
        for row in reversed(list(self._rows.values())):
            if row["is_active"]:
                return self._to_entity(row)
        return None

    def raw_encrypted_token(self, config_id: int) -> str:
        row = self._rows.get(int(config_id))
        return row["encrypted_token"] if row else ""

    def get_env_primary_id(self) -> Optional[int]:
        items = [
            {
                "id": row["id"],
                "name": row["name"],
                "provider_type": row["provider_type"],
                "token": self._cipher.decrypt(row["encrypted_token"]),
                "is_active": bool(row["is_active"]),
            }
            for row in self._rows.values()
        ]
        return identify_env_primary_connection_id(items)

    def list_all(self) -> List[Dict[str, Any]]:
        decrypted = [
            (row, self._cipher.decrypt(row["encrypted_token"]))
            for row in self._rows.values()
        ]
        primary_id = identify_env_primary_connection_id([
            {
                "id": row["id"],
                "name": row["name"],
                "provider_type": row["provider_type"],
                "token": plain,
                "is_active": bool(row["is_active"]),
            }
            for row, plain in decrypted
        ])
        result: List[Dict[str, Any]] = []
        for row, plain in decrypted:
            result.append({
                "id": row["id"],
                "name": row["name"],
                "provider_type": row["provider_type"],
                "masked_token": mask_token(plain),
                "has_token": bool(plain),
                "timeout_sec": row["timeout_sec"],
                "max_retries": row["max_retries"],
                "is_active": row["is_active"],
                "is_env_primary": bool(primary_id is not None and row["id"] == primary_id),
                "created_by_id": row.get("created_by_id"),
            })
        return result

    def delete_by_id(self, config_id: int) -> Optional[int]:
        cid = int(config_id)
        if cid not in self._rows:
            return None
        del self._rows[cid]

        remaining = list(reversed(list(self._rows.values())))
        active_rem = next((r for r in remaining if r["is_active"]), None)
        if active_rem is None and remaining:
            rem_primary_id = self.get_env_primary_id()
            chosen = next((r for r in remaining if r["id"] == rem_primary_id), remaining[0])
            chosen["is_active"] = True
            return int(chosen["id"])
        return int(active_rem["id"]) if active_rem is not None else None

    def save(self, config: ProviderConfigEntity) -> ProviderConfigEntity:
        existing_id = config.id
        if existing_id is None:
            for row in self._rows.values():
                if row["name"] == config.name:
                    existing_id = row["id"]
                    break
        if existing_id is not None and existing_id in self._rows:
            prev = self._rows[existing_id]
            enc_tok = (
                self._cipher.encrypt(config.token)
                if config.token
                else prev["encrypted_token"]
            )
            cid = existing_id
        else:
            self._seq += 1
            cid = self._seq
            enc_tok = self._cipher.encrypt(config.token)

        if config.is_active:
            for r in self._rows.values():
                r["is_active"] = False

        self._rows[cid] = {
            "id": cid,
            "name": config.name,
            "provider_type": config.provider_type,
            "encrypted_token": enc_tok,
            "timeout_sec": float(config.timeout_sec),
            "max_retries": int(config.max_retries),
            "is_active": bool(config.is_active),
            "created_by_id": config.created_by_id,
        }
        return self._to_entity(self._rows[cid])


class InMemoryRecordRepository:
    """Хранилище локальных ресурсных записей доменных зон в памяти."""

    def __init__(self) -> None:
        self._rows: Dict[int, Dict[str, Any]] = {}
        self._zone_names: Dict[int, str] = {}
        self._seq = 0

    def bind_zone_name(self, zone_id: int, zone_name: str) -> None:
        self._zone_names[int(zone_id)] = normalize_fqdn(zone_name)

    def _to_domain(self, row: Dict[str, Any]) -> DnsRecord:
        zname = self._zone_names.get(row["zone_id"], row.get("zone_name", ""))
        return DnsRecord(
            fqdn=build_fqdn(row["subdomain"], zname),
            subdomain=row["subdomain"],
            rtype=RecordType(row["record_type"]),
            value=row["value"],
            ttl=row["ttl"],
            priority=row["priority"],
            weight=row["weight"],
            port=row["port"],
            remote_id=row["remote_id"],
            local_id=row["id"],
        )

    def list_by_zone(self, zone_id: int) -> List[DnsRecord]:
        zid = int(zone_id)
        return [
            self._to_domain(r)
            for r in self._rows.values()
            if r["zone_id"] == zid
        ]

    def list_rows_by_zone(self, zone_id: int) -> List[Dict[str, Any]]:
        zid = int(zone_id)
        out: List[Dict[str, Any]] = []
        for r in self._rows.values():
            if r["zone_id"] == zid:
                dom = self._to_domain(r)
                d = dom.to_dict()
                d["id"] = r["id"]
                d["zone_id"] = zid
                d["sync_status"] = r["sync_status"]
                out.append(d)
        return out

    def get_by_id(self, record_id: int) -> Optional[DnsRecord]:
        row = self._rows.get(int(record_id))
        return self._to_domain(row) if row else None

    def save_synced_record(
        self,
        zone_id: int,
        record: DnsRecord,
        sync_status: str = SyncStatus.SYNCED.value,
        record_id: Optional[int] = None,
    ) -> DnsRecord:
        zid = int(zone_id)
        target_id = record_id or record.local_id
        if target_id is None:
            for r in self._rows.values():
                if r["zone_id"] != zid:
                    continue
                if record.remote_id and r["remote_id"] == record.remote_id:
                    target_id = r["id"]
                    break
                dom = self._to_domain(r)
                if dom.canonical_key() == record.canonical_key():
                    target_id = r["id"]
                    break
        if target_id is None or int(target_id) not in self._rows:
            self._seq += 1
            target_id = self._seq

        zname = self._zone_names.get(zid, "")
        sub = normalize_subdomain(record.subdomain, zname)
        self._rows[int(target_id)] = {
            "id": int(target_id),
            "zone_id": zid,
            "zone_name": zname,
            "remote_id": record.remote_id,
            "record_type": record.rtype_str,
            "subdomain": sub,
            "value": record.value,
            "ttl": record.ttl,
            "priority": record.priority,
            "weight": record.weight,
            "port": record.port,
            "sync_status": sync_status,
        }
        return self._to_domain(self._rows[int(target_id)])

    def mark_pending_on_error(self, zone_id: int, zone_status: str) -> None:
        zid = int(zone_id)
        for r in self._rows.values():
            if r["zone_id"] == zid and r["sync_status"] != SyncStatus.SYNCED.value:
                r["sync_status"] = zone_status

    def delete_by_id(self, record_id: int) -> bool:
        return self._rows.pop(int(record_id), None) is not None

    def delete_by_zone(self, zone_id: int) -> None:
        zid = int(zone_id)
        for rid in [k for k, v in self._rows.items() if v["zone_id"] == zid]:
            self._rows.pop(rid, None)


class InMemoryZoneRepository:
    """Хранилище доменных зон и расписания их автосинхронизации в памяти."""

    def __init__(self, record_repo: Optional[InMemoryRecordRepository] = None) -> None:
        self._rows: Dict[int, Dict[str, Any]] = {}
        self._record_repo = record_repo
        self._seq = 0

    def _to_entity(self, row: Dict[str, Any]) -> DnsZoneEntity:
        recs = self._record_repo.list_by_zone(row["id"]) if self._record_repo else []
        return DnsZoneEntity(
            id=row["id"],
            name=row["name"],
            connection_id=row["connection_id"],
            auto_sync=row["auto_sync"],
            sync_interval_min=row["sync_interval_min"],
            is_active=row["is_active"],
            last_sync_status=row["last_sync_status"],
            next_sync_at=row["next_sync_at"],
            records=recs,
        )

    def list_all(self) -> List[DnsZoneEntity]:
        return [self._to_entity(r) for r in self._rows.values()]

    def get_by_id(self, zone_id: int) -> Optional[DnsZoneEntity]:
        row = self._rows.get(int(zone_id))
        return self._to_entity(row) if row else None

    def get_by_name(self, name: str) -> Optional[DnsZoneEntity]:
        norm = normalize_fqdn(name)
        for r in self._rows.values():
            if r["name"] == norm:
                return self._to_entity(r)
        return None

    def save(self, zone: DnsZoneEntity) -> DnsZoneEntity:
        norm_name = normalize_fqdn(zone.name)
        zid = zone.id
        if zid is None:
            for r in self._rows.values():
                if r["name"] == norm_name:
                    zid = r["id"]
                    break
        now = _utc_now()
        if zid is None or int(zid) not in self._rows:
            self._seq += 1
            zid = self._seq
            next_at = (
                zone.next_sync_at
                or (now + timedelta(minutes=zone.sync_interval_min) if zone.auto_sync else None)
            )
        else:
            prev = self._rows[int(zid)]
            next_at = zone.next_sync_at or prev["next_sync_at"]
            if zone.auto_sync and next_at is None:
                next_at = now + timedelta(minutes=zone.sync_interval_min)
            elif not zone.auto_sync:
                next_at = None

        self._rows[int(zid)] = {
            "id": int(zid),
            "name": norm_name,
            "connection_id": zone.connection_id,
            "auto_sync": bool(zone.auto_sync),
            "sync_interval_min": max(1, int(zone.sync_interval_min)),
            "is_active": bool(zone.is_active),
            "last_sync_status": zone.last_sync_status,
            "next_sync_at": next_at,
        }
        if self._record_repo is not None:
            self._record_repo.bind_zone_name(int(zid), norm_name)
        return self._to_entity(self._rows[int(zid)])

    def mark_synced(
        self,
        zone_id: int,
        status: str,
        now: Optional[datetime] = None,
    ) -> None:
        row = self._rows.get(int(zone_id))
        if not row:
            return
        ts = now or _utc_now()
        row["last_sync_status"] = status
        if row["auto_sync"]:
            row["next_sync_at"] = ts + timedelta(minutes=row["sync_interval_min"])

    def list_due_for_sync(self, now: datetime) -> List[DnsZoneEntity]:
        due: List[DnsZoneEntity] = []
        for r in self._rows.values():
            if not r["is_active"] or not r["auto_sync"]:
                continue
            nxt = r["next_sync_at"]
            if nxt is None or nxt <= now:
                due.append(self._to_entity(r))
        return due

    def delete_by_id(self, zone_id: int) -> bool:
        zid = int(zone_id)
        removed = self._rows.pop(zid, None) is not None
        if removed and self._record_repo is not None:
            self._record_repo.delete_by_zone(zid)
        return removed


class InMemoryChangeLogRepository:
    """Журнал изменений DNS-записей (таблица DnsChangeLog) в памяти."""

    def __init__(self) -> None:
        self._items: List[Dict[str, Any]] = []
        self._seq = 0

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
        self._seq += 1
        entry = {
            "id": self._seq,
            "zone_id": zone_id,
            "user_id": user_id,
            "operation": operation,
            "record_type": record_type,
            "fqdn": fqdn,
            "old_state": old_state,
            "new_state": new_state,
            "attempts": int(attempts),
            "status": status,
            "error_text": error_text or "",
            "created_at": _utc_now().isoformat(),
        }
        self._items.append(entry)
        return entry

    def list_recent(self, limit: int = 100, zone_id: Optional[int] = None) -> List[Dict[str, Any]]:
        rows = [
            x for x in reversed(self._items)
            if zone_id is None or x["zone_id"] == zone_id
        ]
        return rows[:limit]


class InMemorySyncResultRepository:
    """Хранилище результатов синхронизации (модель SyncResult) в памяти."""

    def __init__(self) -> None:
        self._items: List[Dict[str, Any]] = []
        self._seq = 0

    def save_report(self, zone_id: int, report: SyncReport) -> SyncReport:
        self._seq += 1
        now_iso = _utc_now().isoformat()
        saved = SyncReport(
            id=self._seq,
            zone_name=report.zone_name,
            trigger_type=report.trigger_type,
            status=report.status,
            created_cnt=report.created_cnt,
            updated_cnt=report.updated_cnt,
            deleted_cnt=report.deleted_cnt,
            unchanged_cnt=report.unchanged_cnt,
            attempts=report.attempts,
            http_status=report.http_status,
            error_text=report.error_text,
            duration_ms=report.duration_ms,
            summary=dict(report.summary),
        )
        self._items.append({
            "id": saved.id,
            "zone_id": zone_id,
            "zone_name": saved.zone_name,
            "trigger_type": saved.trigger_type,
            "status": saved.status,
            "created_cnt": saved.created_cnt,
            "updated_cnt": saved.updated_cnt,
            "deleted_cnt": saved.deleted_cnt,
            "unchanged_cnt": saved.unchanged_cnt,
            "attempts": saved.attempts,
            "http_status": saved.http_status,
            "error_text": saved.error_text,
            "duration_ms": saved.duration_ms,
            "summary": saved.summary,
            "started_at": now_iso,
            "finished_at": now_iso,
        })
        return saved

    def get_by_id(self, result_id: int) -> Optional[Dict[str, Any]]:
        for item in self._items:
            if item["id"] == int(result_id):
                return item
        return None

    def list_recent(self, limit: int = 100, zone_id: Optional[int] = None) -> List[Dict[str, Any]]:
        rows = [
            x for x in reversed(self._items)
            if zone_id is None or x["zone_id"] == zone_id
        ]
        return rows[:limit]


class InMemoryUserAuditRepository:
    """Журнал аудита действий пользователей (таблица UserAuditLog) в памяти."""

    def __init__(self) -> None:
        self._items: List[Dict[str, Any]] = []
        self._seq = 0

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
        self._seq += 1
        entry = {
            "id": self._seq,
            "user_id": user_id,
            "username": username,
            "ip_address": ip_address,
            "action_type": action_type,
            "target_object": target_object,
            "is_allowed": bool(is_allowed),
            "details": details,
            "created_at": _utc_now().isoformat(),
        }
        self._items.append(entry)
        return entry

    def list_recent(self, limit: int = 100) -> List[Dict[str, Any]]:
        return list(reversed(self._items))[:limit]


class InMemoryNotificationRepository:
    """Хранилище внутрисистемной ленты оповещений InAppNotifier в памяти."""

    def __init__(self) -> None:
        self._items: List[Dict[str, Any]] = []
        self._seq = 0

    def save_notification(self, event: DnsEvent) -> Dict[str, Any]:
        self._seq += 1
        entry = {
            "id": self._seq,
            "event_type": event.event_type,
            "severity": event.severity,
            "zone_name": event.zone_name,
            "title": event.title,
            "message": event.message,
            "attempts": event.attempts,
            "http_status": event.http_status,
            "sync_result_id": event.sync_result_id,
            "is_read": False,
            "created_at": _utc_now().isoformat(),
        }
        self._items.append(entry)
        return entry

    def list_recent(self, limit: int = 50, unread_only: bool = False) -> List[Dict[str, Any]]:
        rows = [
            x for x in reversed(self._items)
            if not unread_only or not x["is_read"]
        ]
        return rows[:limit]

    def mark_read(self, notification_id: int) -> bool:
        for item in self._items:
            if item["id"] == int(notification_id):
                item["is_read"] = True
                return True
        return False

    def mark_all_read(self) -> int:
        cnt = 0
        for item in self._items:
            if not item["is_read"]:
                item["is_read"] = True
                cnt += 1
        return cnt


def build_in_memory_dns_service(
    *,
    provider_override: Optional[DnsProvider] = None,
    notifier: Optional[NotificationService] = None,
    secret_key: str = "unit-test-fernet-secret-key",
) -> DnsManagementService:
    """Фабричная функция сборки DnsManagementService с репозиториями в памяти."""
    cipher = ProviderTokenCipher(secret_key=secret_key)
    provider_repo = InMemoryProviderConfigRepository(cipher=cipher)
    record_repo = InMemoryRecordRepository()
    zone_repo = InMemoryZoneRepository(record_repo=record_repo)
    changelog_repo = InMemoryChangeLogRepository()
    sync_result_repo = InMemorySyncResultRepository()
    audit_repo = InMemoryUserAuditRepository()
    notif_repo = InMemoryNotificationRepository()
    return DnsManagementService(
        provider_repo=provider_repo,
        zone_repo=zone_repo,
        record_repo=record_repo,
        changelog_repo=changelog_repo,
        sync_result_repo=sync_result_repo,
        audit_repo=audit_repo,
        notification_repo=notif_repo,
        notifier=notifier,
        provider_override=provider_override,
    )
