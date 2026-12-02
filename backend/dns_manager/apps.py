"""Конфигурация Django-приложения dns_manager и инициализация ролевых групп."""

try:
    from django.apps import AppConfig

    class DnsManagerConfig(AppConfig):
        default_auto_field = "django.db.models.BigAutoField"
        name = "dns_manager"
        verbose_name = "Автоматическое управление DNS-записями (Timeweb)"

        def ready(self) -> None:
            from . import signals  # noqa: F401

except ImportError:  # pragma: no cover

    class DnsManagerConfig:  # type: ignore[no-redef]
        name = "dns_manager"
