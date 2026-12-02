"""Инфраструктурный слой хранения данных, аудита и уведомлений пакета dns_manager."""

from .memory_repositories import (
    InMemoryChangeLogRepository,
    InMemoryNotificationRepository,
    InMemoryProviderConfigRepository,
    InMemoryRecordRepository,
    InMemorySyncResultRepository,
    InMemoryUserAuditRepository,
    InMemoryZoneRepository,
    build_in_memory_dns_service,
)

__all__ = [
    "InMemoryProviderConfigRepository",
    "InMemoryZoneRepository",
    "InMemoryRecordRepository",
    "InMemoryChangeLogRepository",
    "InMemorySyncResultRepository",
    "InMemoryUserAuditRepository",
    "InMemoryNotificationRepository",
    "build_in_memory_dns_service",
]
