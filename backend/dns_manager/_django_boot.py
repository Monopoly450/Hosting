"""Безопасная ленивая инициализация Django-реестра приложений без рекурсивного вызова."""

import os


def ensure_django_ready() -> bool:
    """Возвращает True, если Django установлен и его реестр приложений готов к работе."""
    try:
        import django
        from django.apps import apps

        if not apps.ready and not apps.loading:
            os.environ.setdefault("DJANGO_SETTINGS_MODULE", "dns_portal.settings")
            django.setup()
        return True
    except Exception:
        return False
