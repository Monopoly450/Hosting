"""Сущности и неизменяемые объекты-значения предметной области DNS."""

from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum
from typing import Any, Dict, List, Optional, Tuple


class RecordType(str, Enum):
    """Поддерживаемые типы ресурсных DNS-записей."""

    A = "A"
    AAAA = "AAAA"
    CNAME = "CNAME"
    MX = "MX"
    TXT = "TXT"
    SRV = "SRV"
    NS = "NS"
    CAA = "CAA"


class SyncStatus(str, Enum):
    """Статус синхронизации записи или доменной зоны с провайдером."""

    SYNCED = "synced"
    PENDING = "pending"
    SYNC_ERROR = "sync_error"
    AUTH_ERROR = "auth_error"


class TriggerType(str, Enum):
    """Источник запуска синхронизации доменной зоны."""

    MANUAL = "manual"
    SCHEDULE = "schedule"
    EVENT = "event"


def normalize_fqdn(value: str) -> str:
    return (value or "").strip().strip(".").lower()


def resolve_live_env_dns_tokens() -> Dict[str, str]:
    """Возвращает актуальные DNS-токены из .env / окружения: {'timeweb': ..., 'cloudflare': ...}."""
    import os

    tw_tok = ""
    cf_tok = ""
    try:
        from app.services import domains as dsvc
        tw_tok = (dsvc.timeweb_dns_token() or "").strip()
        cf_tok = (dsvc.cloudflare_dns_token() or "").strip()
    except Exception:
        pass
    if not tw_tok:
        tw_tok = os.getenv("TIMEWEB_DNS_API_TOKEN", "").strip()
    if not cf_tok:
        cf_tok = os.getenv("CLOUDFLARE_DNS_API_TOKEN", "").strip()
    out: Dict[str, str] = {}
    if tw_tok:
        out["timeweb"] = tw_tok
    if cf_tok:
        out["cloudflare"] = cf_tok
    return out


def identify_env_primary_connection_id(
    rows: List[Dict[str, Any]],
    env_tokens: Optional[Dict[str, str]] = None,
) -> Optional[int]:
    """Определяет ID основного подключения из .env, которое нельзя удалять.

    1) Если в .env задан токен провайдера — выбирается одно подключение с этим токеном
       (при дубликатах приоритет у записи с пометкой '.env' в имени, затем у активной).
    2) Если в .env токен не прочитан — выбирается подключение с пометкой '(из .env)' / '(.env)' в имени.
    """
    if not rows:
        return None
    tokens = env_tokens if env_tokens is not None else resolve_live_env_dns_tokens()

    def _has_env_label(name: str) -> bool:
        low = (name or "").lower()
        return "(из .env)" in low or "(.env)" in low

    token_matches = [
        r for r in rows
        if r.get("id") is not None
        and r.get("token")
        and tokens.get(str(r.get("provider_type") or "").strip().lower()) == r.get("token")
    ]
    if token_matches:
        token_matches.sort(
            key=lambda r: (
                not _has_env_label(str(r.get("name") or "")),
                not bool(r.get("is_active")),
                int(r["id"]),
            )
        )
        return int(token_matches[0]["id"])

    label_matches = [
        r for r in rows
        if r.get("id") is not None and _has_env_label(str(r.get("name") or ""))
    ]
    if label_matches:
        label_matches.sort(
            key=lambda r: (
                not bool(r.get("is_active")),
                int(r["id"]),
            )
        )
        return int(label_matches[0]["id"])

    return None


def normalize_subdomain(subdomain: Optional[str], zone_name: str = "") -> str:
    raw = (subdomain or "").strip().strip(".").lower()
    zone_clean = normalize_fqdn(zone_name)
    if not raw or raw == "@" or (zone_clean and raw == zone_clean):
        return "@"
    if zone_clean and raw.endswith("." + zone_clean):
        raw = raw[: -(len(zone_clean) + 1)]
    return raw or "@"


def build_fqdn(subdomain: str, zone_name: str) -> str:
    zone_clean = normalize_fqdn(zone_name)
    sub_clean = normalize_subdomain(subdomain, zone_clean)
    if sub_clean == "@" or not zone_clean:
        return zone_clean or sub_clean
    return f"{sub_clean}.{zone_clean}"


@dataclass(frozen=True)
class DnsRecord:
    """Неизменяемый объект-значение (Value Object) ресурсной DNS-записи."""

    fqdn: str
    subdomain: str = "@"
    rtype: RecordType = RecordType.A
    value: str = ""
    ttl: int = 300
    priority: Optional[int] = None
    weight: Optional[int] = None
    port: Optional[int] = None
    remote_id: Optional[str] = None
    local_id: Optional[int] = None

    def __post_init__(self) -> None:
        norm_fqdn = normalize_fqdn(self.fqdn)
        raw_sub = (self.subdomain or "").strip().strip(".").lower()
        norm_sub = "@" if raw_sub in ("", "@") else raw_sub

        if isinstance(self.rtype, RecordType):
            rtype_val = self.rtype
        else:
            rtype_str = str(self.rtype or "").strip().upper()
            try:
                rtype_val = RecordType(rtype_str)
            except ValueError:
                # Сохраняем для последующего отлова валидатором с точным сообщением
                rtype_val = self.rtype  # type: ignore[assignment]

        val_clean = (self.value or "").strip()
        if rtype_val in (RecordType.CNAME, RecordType.MX, RecordType.NS, RecordType.SRV):
            if val_clean != ".":
                val_clean = val_clean.rstrip(".").lower()
        elif rtype_val in (RecordType.A, RecordType.AAAA):
            val_clean = val_clean.lower()

        object.__setattr__(self, "fqdn", norm_fqdn)
        object.__setattr__(self, "subdomain", norm_sub)
        object.__setattr__(self, "rtype", rtype_val)
        object.__setattr__(self, "value", val_clean)
        object.__setattr__(self, "ttl", int(self.ttl) if self.ttl is not None else 300)
        object.__setattr__(
            self,
            "priority",
            int(self.priority) if self.priority is not None and str(self.priority) != "" else None,
        )
        object.__setattr__(
            self,
            "weight",
            int(self.weight) if self.weight is not None and str(self.weight) != "" else None,
        )
        object.__setattr__(
            self,
            "port",
            int(self.port) if self.port is not None and str(self.port) != "" else None,
        )
        object.__setattr__(
            self,
            "remote_id",
            str(self.remote_id) if self.remote_id is not None and str(self.remote_id) != "" else None,
        )

    @property
    def rtype_str(self) -> str:
        return self.rtype.value if isinstance(self.rtype, RecordType) else str(self.rtype)

    def canonical_key(self) -> Tuple[Any, ...]:
        """Ключ логической идентичности записи для идемпотентного upsert и сверки."""
        return (
            self.subdomain,
            self.rtype_str,
            self.value,
            self.priority,
            self.weight,
            self.port,
        )

    def slot_key(self) -> Tuple[Any, ...]:
        """Ключ слота обновления для одноадресных/приоритетных записей внутри зоны."""
        if self.rtype in (RecordType.CNAME,):
            return (self.subdomain, self.rtype_str)
        return self.canonical_key()

    def with_remote_id(self, remote_id: Optional[str]) -> "DnsRecord":
        return DnsRecord(
            fqdn=self.fqdn,
            subdomain=self.subdomain,
            rtype=self.rtype,
            value=self.value,
            ttl=self.ttl,
            priority=self.priority,
            weight=self.weight,
            port=self.port,
            remote_id=remote_id,
            local_id=self.local_id,
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "fqdn": self.fqdn,
            "subdomain": self.subdomain,
            "type": self.rtype_str,
            "value": self.value,
            "ttl": self.ttl,
            "priority": self.priority,
            "weight": self.weight,
            "port": self.port,
            "remote_id": self.remote_id,
            "local_id": self.local_id,
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "DnsRecord":
        return cls(
            fqdn=data.get("fqdn", ""),
            subdomain=data.get("subdomain", "@"),
            rtype=data.get("type") or data.get("rtype") or RecordType.A,
            value=data.get("value", ""),
            ttl=data.get("ttl", 300),
            priority=data.get("priority"),
            weight=data.get("weight"),
            port=data.get("port"),
            remote_id=data.get("remote_id"),
            local_id=data.get("local_id"),
        )


@dataclass
class DnsZoneEntity:
    """Сущность доменной зоны (Entity), владеющая коллекцией объектов DnsRecord."""

    name: str
    auto_sync: bool = False
    sync_interval_min: int = 15
    is_active: bool = True
    records: List[DnsRecord] = field(default_factory=list)
    id: Optional[int] = None
    connection_id: Optional[int] = None
    last_sync_status: str = SyncStatus.PENDING.value
    next_sync_at: Optional[datetime] = None

    def __post_init__(self) -> None:
        self.name = normalize_fqdn(self.name)

    def active_records(self) -> List[DnsRecord]:
        if not self.is_active:
            return []
        return list(self.records)


@dataclass(frozen=True)
class ProviderConfigEntity:
    """Параметры подключения к внешнему провайдеру DNS."""

    name: str
    provider_type: str = "timeweb"
    token: str = ""
    timeout_sec: float = 10.0
    max_retries: int = 3
    is_active: bool = True
    id: Optional[int] = None
    created_by_id: Optional[int] = None


@dataclass(frozen=True)
class ZoneDiff:
    """Неизменяемый план расхождений между локальной БД и провайдером."""

    to_create: Tuple[DnsRecord, ...] = ()
    to_update: Tuple[Tuple[DnsRecord, DnsRecord], ...] = ()
    to_delete: Tuple[DnsRecord, ...] = ()
    unchanged: Tuple[DnsRecord, ...] = ()

    @property
    def has_changes(self) -> bool:
        return bool(self.to_create or self.to_update or self.to_delete)


@dataclass(frozen=True)
class UpsertResult:
    """Результат идемпотентного применения записи у провайдера."""

    record: DnsRecord
    changed: bool
    action: str  # "created" | "updated" | "unchanged"
    attempts: int = 1


@dataclass(frozen=True)
class CommandResult:
    """Результат исполнения объекта-команды управления DNS."""

    status: str  # "success" | "error"
    operation: str
    zone_name: str
    record: Optional[DnsRecord] = None
    old_state: Optional[Dict[str, Any]] = None
    new_state: Optional[Dict[str, Any]] = None
    changed: bool = False
    attempts: int = 1
    message: str = ""
    error_text: str = ""
    sync_report: Optional["SyncReport"] = None


@dataclass(frozen=True)
class SyncReport:
    """Детальный отчёт синхронизации доменной зоны."""

    zone_name: str
    trigger_type: str
    status: str  # "success" | "error"
    created_cnt: int = 0
    updated_cnt: int = 0
    deleted_cnt: int = 0
    unchanged_cnt: int = 0
    attempts: int = 1
    http_status: Optional[int] = None
    error_text: str = ""
    duration_ms: int = 0
    summary: Dict[str, Any] = field(default_factory=dict)
    id: Optional[int] = None


@dataclass(frozen=True)
class DnsEvent:
    """Событие для подсистемы оповещений NotificationService."""

    event_type: str  # "sync_failed" | "auth_failed" | "record_changed" | "sync_completed"
    severity: str    # "info" | "warning" | "critical"
    zone_name: str
    title: str
    message: str
    attempts: int = 1
    http_status: Optional[int] = None
    sync_result_id: Optional[int] = None
    metadata: Dict[str, Any] = field(default_factory=dict)
