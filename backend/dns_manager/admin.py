"""Регистрация моделей модуля dns_manager в административной панели Django (/dns-manager/admin/)."""

from ._django_boot import ensure_django_ready
from .crypto import ProviderTokenCipher, mask_token

if ensure_django_ready():
    from django.contrib import admin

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

    if DJANGO_ORM_AVAILABLE:

        @admin.register(TimewebConnection)
        class TimewebConnectionAdmin(admin.ModelAdmin):
            list_display = ("name", "provider_type", "masked_key", "timeout_sec", "max_retries", "is_active")
            exclude = ("encrypted_token",)

            @admin.display(description="Токен (маска)")
            def masked_key(self, obj: TimewebConnection) -> str:
                try:
                    return mask_token(ProviderTokenCipher().decrypt(obj.encrypted_token))
                except Exception:
                    return "••••"

        @admin.register(DnsZone)
        class DnsZoneAdmin(admin.ModelAdmin):
            list_display = ("name", "connection", "auto_sync", "sync_interval_min", "last_sync_status", "is_active")
            list_filter = ("auto_sync", "last_sync_status", "is_active")
            search_fields = ("name",)

        @admin.register(DnsRecordModel)
        class DnsRecordModelAdmin(admin.ModelAdmin):
            list_display = ("zone", "record_type", "subdomain", "value", "ttl", "priority", "sync_status")
            list_filter = ("record_type", "sync_status")
            search_fields = ("subdomain", "value", "zone__name")

        @admin.register(SyncResult)
        class SyncResultAdmin(admin.ModelAdmin):
            list_display = ("zone", "trigger_type", "status", "created_cnt", "updated_cnt", "deleted_cnt", "attempts", "duration_ms", "finished_at")
            readonly_fields = ("zone", "trigger_type", "status", "summary", "started_at", "finished_at")

        @admin.register(DnsChangeLog)
        class DnsChangeLogAdmin(admin.ModelAdmin):
            list_display = ("created_at", "operation", "record_type", "fqdn", "attempts", "status")
            readonly_fields = ("zone", "user", "operation", "record_type", "fqdn", "old_state", "new_state", "attempts", "status", "error_text", "created_at")

        @admin.register(UserAuditLog)
        class UserAuditLogAdmin(admin.ModelAdmin):
            list_display = ("created_at", "username", "ip_address", "action_type", "target_object", "is_allowed")
            list_filter = ("is_allowed", "action_type")
            readonly_fields = ("user", "username", "ip_address", "action_type", "target_object", "is_allowed", "details", "created_at")

        @admin.register(DnsInAppNotification)
        class DnsInAppNotificationAdmin(admin.ModelAdmin):
            list_display = ("created_at", "severity", "zone_name", "title", "attempts", "http_status", "is_read")
