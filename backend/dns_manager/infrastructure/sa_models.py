"""ORM-модели SQLAlchemy для хранения таблиц модуля dns_manager в СУБД PostgreSQL.

Соответствуют Таблице 7 курсовой работы:
1. TimewebConnection  -> dns_provider_configs
2. DnsZone            -> dns_zones
3. DnsRecordModel     -> dns_records
4. SyncResult         -> dns_sync_results
5. DnsChangeLog       -> dns_change_logs
6. UserAuditLog       -> dns_user_audit_logs
+ вспомогательные таблицы:
7. DnsInAppNotification -> dns_in_app_notifications (внутренний канал InAppNotifier)
8. DnsUserRoleBinding   -> dns_user_role_bindings (назначение 4 ролевых групп DNS)
"""

from datetime import datetime, timezone

from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    JSON,
    String,
    Text,
)
from sqlalchemy.orm import relationship

from app.core.database import Base


def _utcnow_naive() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


class SATimewebConnection(Base):
    """Настройки подключения к API DNS-провайдера с зашифрованным токеном."""

    __tablename__ = "dns_provider_configs"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(128), unique=True, nullable=False, index=True)
    provider_type = Column(String(32), nullable=False, default="timeweb")
    encrypted_token = Column(Text, nullable=False, default="")
    timeout_sec = Column(Float, nullable=False, default=10.0)
    max_retries = Column(Integer, nullable=False, default=3)
    is_active = Column(Boolean, nullable=False, default=True)
    created_by_id = Column(Integer, nullable=True)
    created_at = Column(DateTime, nullable=False, default=_utcnow_naive)
    updated_at = Column(DateTime, nullable=False, default=_utcnow_naive, onupdate=_utcnow_naive)

    zones = relationship("SADnsZone", back_populates="connection")


class SADnsZone(Base):
    """Доменная зона и расписание её автоматической синхронизации."""

    __tablename__ = "dns_zones"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(255), unique=True, nullable=False, index=True)
    connection_id = Column(
        Integer,
        ForeignKey("dns_provider_configs.id", ondelete="SET NULL"),
        nullable=True,
    )
    auto_sync = Column(Boolean, nullable=False, default=False)
    sync_interval_min = Column(Integer, nullable=False, default=15)
    next_sync_at = Column(DateTime, nullable=True)
    last_sync_status = Column(String(32), nullable=False, default="pending")
    is_active = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime, nullable=False, default=_utcnow_naive)
    updated_at = Column(DateTime, nullable=False, default=_utcnow_naive, onupdate=_utcnow_naive)

    connection = relationship("SATimewebConnection", back_populates="zones")
    records = relationship(
        "SADnsRecordModel",
        back_populates="zone",
        cascade="all, delete-orphan",
    )
    sync_results = relationship(
        "SASyncResult",
        back_populates="zone",
        cascade="all, delete-orphan",
    )


class SADnsRecordModel(Base):
    """Локальное эталонное состояние ресурсной DNS-записи зоны."""

    __tablename__ = "dns_records"

    id = Column(Integer, primary_key=True, index=True)
    zone_id = Column(
        Integer,
        ForeignKey("dns_zones.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    remote_id = Column(String(128), nullable=True, index=True)
    record_type = Column(String(16), nullable=False, index=True)
    subdomain = Column(String(255), nullable=False, default="@")
    value = Column(Text, nullable=False)
    ttl = Column(Integer, nullable=False, default=300)
    priority = Column(Integer, nullable=True)
    weight = Column(Integer, nullable=True)
    port = Column(Integer, nullable=True)
    sync_status = Column(String(32), nullable=False, default="synced")
    created_at = Column(DateTime, nullable=False, default=_utcnow_naive)
    updated_at = Column(DateTime, nullable=False, default=_utcnow_naive, onupdate=_utcnow_naive)

    zone = relationship("SADnsZone", back_populates="records")


class SASyncResult(Base):
    """Отчёт о результате запуска синхронизации доменной зоны."""

    __tablename__ = "dns_sync_results"

    id = Column(Integer, primary_key=True, index=True)
    zone_id = Column(
        Integer,
        ForeignKey("dns_zones.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    trigger_type = Column(String(32), nullable=False, default="manual")
    created_cnt = Column(Integer, nullable=False, default=0)
    updated_cnt = Column(Integer, nullable=False, default=0)
    deleted_cnt = Column(Integer, nullable=False, default=0)
    unchanged_cnt = Column(Integer, nullable=False, default=0)
    attempts = Column(Integer, nullable=False, default=1)
    http_status = Column(Integer, nullable=True)
    status = Column(String(32), nullable=False, default="success")
    error_text = Column(Text, nullable=False, default="")
    duration_ms = Column(Integer, nullable=False, default=0)
    summary = Column(JSON, nullable=False, default=dict)
    started_at = Column(DateTime, nullable=False, default=_utcnow_naive)
    finished_at = Column(DateTime, nullable=False, default=_utcnow_naive)

    zone = relationship("SADnsZone", back_populates="sync_results")


class SADnsChangeLog(Base):
    """Журнал изменений DNS-записей со снимками прежнего и нового состояния."""

    __tablename__ = "dns_change_logs"

    id = Column(Integer, primary_key=True, index=True)
    zone_id = Column(
        Integer,
        ForeignKey("dns_zones.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    user_id = Column(Integer, nullable=True, index=True)
    operation = Column(String(32), nullable=False)
    record_type = Column(String(16), nullable=False)
    fqdn = Column(String(255), nullable=False, index=True)
    old_state = Column(JSON, nullable=True)
    new_state = Column(JSON, nullable=True)
    attempts = Column(Integer, nullable=False, default=1)
    status = Column(String(32), nullable=False, default="success")
    error_text = Column(Text, nullable=False, default="")
    created_at = Column(DateTime, nullable=False, default=_utcnow_naive, index=True)


class SAUserAuditLog(Base):
    """Журнал аудита действий пользователей и отказов доступа по ролям (HTTP 403)."""

    __tablename__ = "dns_user_audit_logs"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, nullable=True, index=True)
    username = Column(String(128), nullable=False, default="anonymous")
    ip_address = Column(String(64), nullable=False, default="127.0.0.1")
    action_type = Column(String(64), nullable=False, index=True)
    target_object = Column(String(255), nullable=False, default="")
    is_allowed = Column(Boolean, nullable=False, default=True)
    details = Column(Text, nullable=False, default="")
    created_at = Column(DateTime, nullable=False, default=_utcnow_naive, index=True)


class SADnsInAppNotification(Base):
    """Внутрисистемная лента оповещений от NotificationService (колокольчик UI)."""

    __tablename__ = "dns_in_app_notifications"

    id = Column(Integer, primary_key=True, index=True)
    event_type = Column(String(64), nullable=False)
    severity = Column(String(32), nullable=False, default="warning")
    zone_name = Column(String(255), nullable=False, default="")
    title = Column(String(255), nullable=False)
    message = Column(Text, nullable=False, default="")
    attempts = Column(Integer, nullable=False, default=1)
    http_status = Column(Integer, nullable=True)
    sync_result_id = Column(Integer, nullable=True)
    is_read = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime, nullable=False, default=_utcnow_naive, index=True)


class SADnsUserRoleBinding(Base):
    """Привязка пользователей панели к четырём ролевым группам модуля DNS."""

    __tablename__ = "dns_user_role_bindings"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, unique=True, nullable=False, index=True)
    username = Column(String(128), nullable=False, default="")
    groups_json = Column(JSON, nullable=False, default=list)
    updated_at = Column(DateTime, nullable=False, default=_utcnow_naive, onupdate=_utcnow_naive)
