"""Слой прикладных сервисов, команд, синхронизации, уведомлений и RBAC."""

from .commands import (
    CommandInvoker,
    CreateRecordCommand,
    DeleteRecordCommand,
    DnsCommand,
    SyncZoneCommand,
    UpdateRecordCommand,
)
from .facade import DnsManagementService
from .notifications import (
    BaseNotifier,
    EmailNotifier,
    InAppNotifier,
    NotificationService,
    WebhookTelegramNotifier,
)
from .rbac import (
    ALL_DNS_GROUPS,
    GROUP_PERMISSIONS,
    PERM_MANAGE_PROVIDERS,
    PERM_MANAGE_RECORDS,
    PERM_MANAGE_ROLES,
    PERM_MANAGE_SCHEDULE,
    PERM_SYNC_MANUAL,
    PERM_VIEW_LOGS,
    PERM_VIEW_ZONES,
    ROLE_ADMIN,
    ROLE_AUTOMATION,
    ROLE_EDITOR,
    ROLE_VIEWER,
    UserAuditService,
    UserContext,
)
from .sync import DnsSyncService, ZoneDiffCalculator

__all__ = [
    "DnsCommand",
    "CreateRecordCommand",
    "UpdateRecordCommand",
    "DeleteRecordCommand",
    "SyncZoneCommand",
    "CommandInvoker",
    "ZoneDiffCalculator",
    "DnsSyncService",
    "BaseNotifier",
    "InAppNotifier",
    "EmailNotifier",
    "WebhookTelegramNotifier",
    "NotificationService",
    "ROLE_VIEWER",
    "ROLE_EDITOR",
    "ROLE_AUTOMATION",
    "ROLE_ADMIN",
    "ALL_DNS_GROUPS",
    "GROUP_PERMISSIONS",
    "PERM_VIEW_ZONES",
    "PERM_VIEW_LOGS",
    "PERM_MANAGE_RECORDS",
    "PERM_SYNC_MANUAL",
    "PERM_MANAGE_SCHEDULE",
    "PERM_MANAGE_PROVIDERS",
    "PERM_MANAGE_ROLES",
    "UserContext",
    "UserAuditService",
    "DnsManagementService",
]
