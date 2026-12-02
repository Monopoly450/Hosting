"""Сигналы событий автоматического управления DNS и создания ролевых групп Django."""

import logging
from typing import Any, Callable, List

from .services.rbac import ALL_DNS_GROUPS

logger = logging.getLogger("dns_manager.signals")

_domain_event_listeners: List[Callable[..., None]] = []


def register_domain_event_listener(callback: Callable[..., None]) -> None:
    """Регистрирует обработчик события привязки домена (Observer/Event hook)."""
    if callback not in _domain_event_listeners:
        _domain_event_listeners.append(callback)


def emit_domain_attached_event(**payload: Any) -> None:
    """Генерирует внутреннее событие создания/привязки домена панели."""
    for listener in list(_domain_event_listeners):
        try:
            listener(**payload)
        except Exception as exc:
            logger.warning("Domain event listener failed: %s", exc)


from ._django_boot import ensure_django_ready

if ensure_django_ready():
    from django.contrib.auth.models import Group
    from django.db.models.signals import post_migrate
    from django.dispatch import Signal, receiver

    hosting_domain_attached = Signal()

    @receiver(post_migrate)
    def ensure_default_dns_groups(sender: Any, **kwargs: Any) -> None:
        """Автоматически создаёт 4 типовые группы ролевого доступа при миграции БД."""
        if getattr(sender, "name", "") != "dns_manager":
            return
        for group_name in ALL_DNS_GROUPS:
            Group.objects.get_or_create(name=group_name)

else:  # pragma: no cover
    hosting_domain_attached = None  # type: ignore[assignment]
