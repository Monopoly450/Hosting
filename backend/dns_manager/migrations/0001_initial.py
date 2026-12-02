"""Начальная миграция таблиц PostgreSQL модуля dns_manager (Таблица 7 курсовой)."""

from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    initial = True

    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name="TimewebConnection",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("name", models.CharField(max_length=128, unique=True, verbose_name="Название подключения")),
                ("provider_type", models.CharField(default="timeweb", max_length=32, verbose_name="Провайдер")),
                ("encrypted_token", models.TextField(blank=True, default="", verbose_name="Зашифрованный токен Fernet")),
                ("timeout_sec", models.FloatField(default=10.0, verbose_name="Таймаут (сек)")),
                ("max_retries", models.PositiveIntegerField(default=3, verbose_name="Максимум повторов")),
                ("is_active", models.BooleanField(default=True, verbose_name="Активно")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                (
                    "created_by",
                    models.ForeignKey(
                        blank=True,
                        db_column="created_by_id",
                        db_constraint=False,
                        null=True,
                        on_delete=django.db.models.deletion.SET_NULL,
                        to=settings.AUTH_USER_MODEL,
                    ),
                ),
            ],
            options={"db_table": "dns_provider_configs"},
        ),
        migrations.CreateModel(
            name="DnsZone",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("name", models.CharField(max_length=255, unique=True, verbose_name="Доменная зона")),
                ("auto_sync", models.BooleanField(default=False, verbose_name="Автосинхронизация по расписанию")),
                ("sync_interval_min", models.PositiveIntegerField(default=15, verbose_name="Интервал (мин)")),
                ("next_sync_at", models.DateTimeField(blank=True, null=True, verbose_name="Следующая сверка")),
                ("last_sync_status", models.CharField(default="pending", max_length=32, verbose_name="Статус синхронизации")),
                ("is_active", models.BooleanField(default=True, verbose_name="Активна")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                (
                    "connection",
                    models.ForeignKey(
                        blank=True,
                        null=True,
                        on_delete=django.db.models.deletion.SET_NULL,
                        related_name="zones",
                        to="dns_manager.timewebconnection",
                    ),
                ),
            ],
            options={"db_table": "dns_zones", "ordering": ["name"]},
        ),
        migrations.CreateModel(
            name="DnsRecordModel",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("remote_id", models.CharField(blank=True, max_length=128, null=True)),
                ("record_type", models.CharField(max_length=16)),
                ("subdomain", models.CharField(default="@", max_length=255)),
                ("value", models.TextField()),
                ("ttl", models.PositiveIntegerField(default=300)),
                ("priority", models.IntegerField(blank=True, null=True)),
                ("weight", models.IntegerField(blank=True, null=True)),
                ("port", models.IntegerField(blank=True, null=True)),
                ("sync_status", models.CharField(default="synced", max_length=32)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                (
                    "zone",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="records",
                        to="dns_manager.dnszone",
                    ),
                ),
            ],
            options={"db_table": "dns_records", "ordering": ["record_type", "subdomain", "id"]},
        ),
        migrations.CreateModel(
            name="SyncResult",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("trigger_type", models.CharField(default="manual", max_length=32)),
                ("created_cnt", models.PositiveIntegerField(default=0)),
                ("updated_cnt", models.PositiveIntegerField(default=0)),
                ("deleted_cnt", models.PositiveIntegerField(default=0)),
                ("unchanged_cnt", models.PositiveIntegerField(default=0)),
                ("attempts", models.PositiveIntegerField(default=1)),
                ("http_status", models.IntegerField(blank=True, null=True)),
                ("status", models.CharField(default="success", max_length=32)),
                ("error_text", models.TextField(blank=True, default="")),
                ("duration_ms", models.PositiveIntegerField(default=0)),
                ("summary", models.JSONField(default=dict)),
                ("started_at", models.DateTimeField(auto_now_add=True)),
                ("finished_at", models.DateTimeField(auto_now=True)),
                (
                    "zone",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="sync_results",
                        to="dns_manager.dnszone",
                    ),
                ),
            ],
            options={"db_table": "dns_sync_results", "ordering": ["-id"]},
        ),
        migrations.CreateModel(
            name="DnsChangeLog",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("operation", models.CharField(max_length=32)),
                ("record_type", models.CharField(max_length=16)),
                ("fqdn", models.CharField(max_length=255)),
                ("old_state", models.JSONField(blank=True, null=True)),
                ("new_state", models.JSONField(blank=True, null=True)),
                ("attempts", models.PositiveIntegerField(default=1)),
                ("status", models.CharField(default="success", max_length=32)),
                ("error_text", models.TextField(blank=True, default="")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                (
                    "user",
                    models.ForeignKey(
                        blank=True,
                        db_column="user_id",
                        db_constraint=False,
                        null=True,
                        on_delete=django.db.models.deletion.SET_NULL,
                        to=settings.AUTH_USER_MODEL,
                    ),
                ),
                (
                    "zone",
                    models.ForeignKey(
                        blank=True,
                        null=True,
                        on_delete=django.db.models.deletion.SET_NULL,
                        related_name="change_logs",
                        to="dns_manager.dnszone",
                    ),
                ),
            ],
            options={"db_table": "dns_change_logs", "ordering": ["-id"]},
        ),
        migrations.CreateModel(
            name="UserAuditLog",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("username", models.CharField(default="anonymous", max_length=128)),
                ("ip_address", models.CharField(default="127.0.0.1", max_length=64)),
                ("action_type", models.CharField(max_length=64)),
                ("target_object", models.CharField(blank=True, default="", max_length=255)),
                ("is_allowed", models.BooleanField(default=True)),
                ("details", models.TextField(blank=True, default="")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                (
                    "user",
                    models.ForeignKey(
                        blank=True,
                        db_column="user_id",
                        db_constraint=False,
                        null=True,
                        on_delete=django.db.models.deletion.SET_NULL,
                        to=settings.AUTH_USER_MODEL,
                    ),
                ),
            ],
            options={"db_table": "dns_user_audit_logs", "ordering": ["-id"]},
        ),
        migrations.CreateModel(
            name="DnsInAppNotification",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("event_type", models.CharField(max_length=64)),
                ("severity", models.CharField(default="warning", max_length=32)),
                ("zone_name", models.CharField(blank=True, default="", max_length=255)),
                ("title", models.CharField(max_length=255)),
                ("message", models.TextField(blank=True, default="")),
                ("attempts", models.PositiveIntegerField(default=1)),
                ("http_status", models.IntegerField(blank=True, null=True)),
                ("sync_result_id", models.IntegerField(blank=True, null=True)),
                ("is_read", models.BooleanField(default=False)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
            ],
            options={"db_table": "dns_in_app_notifications", "ordering": ["-id"]},
        ),
    ]
