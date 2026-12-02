"""ORM-модели Django 4.2 СУБД PostgreSQL для модуля управления DNS (Таблица 7 курсовой)."""

from ._django_boot import ensure_django_ready

if ensure_django_ready():
    from django.conf import settings
    from django.db import models

    DJANGO_ORM_AVAILABLE = True
else:  # pragma: no cover
    DJANGO_ORM_AVAILABLE = False


if DJANGO_ORM_AVAILABLE:

    class TimewebConnection(models.Model):
        """Настройки подключения к API Timeweb с зашифрованным токеном (dns_provider_configs)."""

        name = models.CharField("Название подключения", max_length=128, unique=True)
        provider_type = models.CharField("Провайдер", max_length=32, default="timeweb")
        encrypted_token = models.TextField("Зашифрованный токен Fernet", blank=True, default="")
        timeout_sec = models.FloatField("Таймаут (сек)", default=10.0)
        max_retries = models.PositiveIntegerField("Максимум повторов", default=3)
        is_active = models.BooleanField("Активно", default=True)
        created_by = models.ForeignKey(
            settings.AUTH_USER_MODEL,
            on_delete=models.SET_NULL,
            null=True,
            blank=True,
            db_column="created_by_id",
            db_constraint=False,
        )
        created_at = models.DateTimeField(auto_now_add=True)
        updated_at = models.DateTimeField(auto_now=True)

        class Meta:
            db_table = "dns_provider_configs"
            verbose_name = "Подключение к DNS-провайдеру"
            verbose_name_plural = "Подключения к DNS-провайдерам"

        def __str__(self) -> str:
            return f"{self.name} ({self.provider_type})"


    class DnsZone(models.Model):
        """Доменная зона и расписание её автоматической синхронизации (dns_zones)."""

        name = models.CharField("Доменная зона", max_length=255, unique=True)
        connection = models.ForeignKey(
            TimewebConnection,
            on_delete=models.SET_NULL,
            null=True,
            blank=True,
            related_name="zones",
        )
        auto_sync = models.BooleanField("Автосинхронизация по расписанию", default=False)
        sync_interval_min = models.PositiveIntegerField("Интервал (мин)", default=15)
        next_sync_at = models.DateTimeField("Следующая сверка", null=True, blank=True)
        last_sync_status = models.CharField("Статус синхронизации", max_length=32, default="pending")
        is_active = models.BooleanField("Активна", default=True)
        created_at = models.DateTimeField(auto_now_add=True)
        updated_at = models.DateTimeField(auto_now=True)

        class Meta:
            db_table = "dns_zones"
            ordering = ["name"]
            verbose_name = "DNS-зона"
            verbose_name_plural = "DNS-зоны"
            permissions = [
                ("sync_manual", "Ручной запуск синхронизации с Timeweb"),
                ("manage_schedule", "Настройка расписания и автоопераций"),
                ("manage_providers", "Настройка подключения и токена Timeweb"),
                ("manage_roles", "Управление группами и аудит безопасности"),
            ]

        def __str__(self) -> str:
            return self.name


    class DnsRecordModel(models.Model):
        """Локальное эталонное состояние ресурсной DNS-записи зоны (dns_records)."""

        zone = models.ForeignKey(
            DnsZone,
            on_delete=models.CASCADE,
            related_name="records",
        )
        remote_id = models.CharField("ID записи в Timeweb", max_length=128, null=True, blank=True)
        record_type = models.CharField("Тип записи", max_length=16)
        subdomain = models.CharField("Поддомен", max_length=255, default="@")
        value = models.TextField("Значение")
        ttl = models.PositiveIntegerField("TTL (сек)", default=300)
        priority = models.IntegerField("Приоритет", null=True, blank=True)
        weight = models.IntegerField("Вес", null=True, blank=True)
        port = models.IntegerField("Порт", null=True, blank=True)
        sync_status = models.CharField("Статус синхронизации", max_length=32, default="synced")
        created_at = models.DateTimeField(auto_now_add=True)
        updated_at = models.DateTimeField(auto_now=True)

        class Meta:
            db_table = "dns_records"
            ordering = ["record_type", "subdomain", "id"]
            verbose_name = "DNS-запись"
            verbose_name_plural = "DNS-записи"

        def __str__(self) -> str:
            return f"{self.record_type} {self.subdomain}.{self.zone.name} -> {self.value}"


    class SyncResult(models.Model):
        """Отчёт о результате запуска синхронизации зоны (dns_sync_results)."""

        zone = models.ForeignKey(
            DnsZone,
            on_delete=models.CASCADE,
            related_name="sync_results",
        )
        trigger_type = models.CharField("Источник запуска", max_length=32, default="manual")
        created_cnt = models.PositiveIntegerField("Создано", default=0)
        updated_cnt = models.PositiveIntegerField("Обновлено", default=0)
        deleted_cnt = models.PositiveIntegerField("Удалено", default=0)
        unchanged_cnt = models.PositiveIntegerField("Без изменений", default=0)
        attempts = models.PositiveIntegerField("Попыток API", default=1)
        http_status = models.IntegerField("HTTP-код", null=True, blank=True)
        status = models.CharField("Статус", max_length=32, default="success")
        error_text = models.TextField("Текст ошибки", blank=True, default="")
        duration_ms = models.PositiveIntegerField("Длительность (мс)", default=0)
        summary = models.JSONField("Сводка", default=dict)
        started_at = models.DateTimeField(auto_now_add=True)
        finished_at = models.DateTimeField(auto_now=True)

        class Meta:
            db_table = "dns_sync_results"
            ordering = ["-id"]
            verbose_name = "Результат синхронизации"
            verbose_name_plural = "Результаты синхронизации"


    class DnsChangeLog(models.Model):
        """Подробный журнал изменений DNS-записей со снимками до/после (dns_change_logs)."""

        zone = models.ForeignKey(
            DnsZone,
            on_delete=models.SET_NULL,
            null=True,
            blank=True,
            related_name="change_logs",
        )
        user = models.ForeignKey(
            settings.AUTH_USER_MODEL,
            on_delete=models.SET_NULL,
            null=True,
            blank=True,
            db_column="user_id",
            db_constraint=False,
        )
        operation = models.CharField("Операция", max_length=32)
        record_type = models.CharField("Тип записи", max_length=16)
        fqdn = models.CharField("FQDN", max_length=255)
        old_state = models.JSONField("Прежнее состояние", null=True, blank=True)
        new_state = models.JSONField("Новое состояние", null=True, blank=True)
        attempts = models.PositiveIntegerField("Попыток API", default=1)
        status = models.CharField("Статус", max_length=32, default="success")
        error_text = models.TextField("Ошибка", blank=True, default="")
        created_at = models.DateTimeField(auto_now_add=True)

        class Meta:
            db_table = "dns_change_logs"
            ordering = ["-id"]
            verbose_name = "Запись журнала изменений DNS"
            verbose_name_plural = "Журнал изменений DNS"


    class UserAuditLog(models.Model):
        """Аудит действий пользователей и отказов в доступе по ролям (dns_user_audit_logs)."""

        user = models.ForeignKey(
            settings.AUTH_USER_MODEL,
            on_delete=models.SET_NULL,
            null=True,
            blank=True,
            db_column="user_id",
            db_constraint=False,
        )
        username = models.CharField("Пользователь", max_length=128, default="anonymous")
        ip_address = models.CharField("IP-адрес", max_length=64, default="127.0.0.1")
        action_type = models.CharField("Действие", max_length=64)
        target_object = models.CharField("Целевой объект", max_length=255, blank=True, default="")
        is_allowed = models.BooleanField("Разрешено", default=True)
        details = models.TextField("Подробности", blank=True, default="")
        created_at = models.DateTimeField(auto_now_add=True)

        class Meta:
            db_table = "dns_user_audit_logs"
            ordering = ["-id"]
            verbose_name = "Запись аудита безопасности"
            verbose_name_plural = "Аудит действий пользователей"


    class DnsInAppNotification(models.Model):
        """Внутрисистемная лента оповещений о сбоях синхронизации (dns_in_app_notifications)."""

        event_type = models.CharField(max_length=64)
        severity = models.CharField(max_length=32, default="warning")
        zone_name = models.CharField(max_length=255, blank=True, default="")
        title = models.CharField(max_length=255)
        message = models.TextField(blank=True, default="")
        attempts = models.PositiveIntegerField(default=1)
        http_status = models.IntegerField(null=True, blank=True)
        sync_result_id = models.IntegerField(null=True, blank=True)
        is_read = models.BooleanField(default=False)
        created_at = models.DateTimeField(auto_now_add=True)

        class Meta:
            db_table = "dns_in_app_notifications"
            ordering = ["-id"]

else:  # pragma: no cover
    from .infrastructure.sa_models import (
        SADnsChangeLog as DnsChangeLog,
        SADnsInAppNotification as DnsInAppNotification,
        SADnsRecordModel as DnsRecordModel,
        SADnsZone as DnsZone,
        SASyncResult as SyncResult,
        SATimewebConnection as TimewebConnection,
        SAUserAuditLog as UserAuditLog,
    )
