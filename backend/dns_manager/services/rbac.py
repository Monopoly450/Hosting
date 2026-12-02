"""Матрица ролевого доступа пользователей и групп (RBAC) и служба аудита UserAuditService."""

from dataclasses import dataclass, field
from typing import Any, Dict, FrozenSet, Iterable, Optional, Set

from ..domain.exceptions import DnsPermissionError

# Четыре типовые ролевые группы из Таблицы 8 курсовой работы
ROLE_VIEWER = "Наблюдатели DNS"
ROLE_EDITOR = "Редакторы DNS"
ROLE_AUTOMATION = "Операторы автоматизации"
ROLE_ADMIN = "Администраторы DNS"

ALL_DNS_GROUPS = (ROLE_VIEWER, ROLE_EDITOR, ROLE_AUTOMATION, ROLE_ADMIN)

PERM_VIEW_ZONES = "view_zones"
PERM_VIEW_LOGS = "view_logs"
PERM_MANAGE_RECORDS = "manage_records"
PERM_SYNC_MANUAL = "sync_manual"
PERM_MANAGE_SCHEDULE = "manage_schedule"
PERM_MANAGE_PROVIDERS = "manage_providers"
PERM_MANAGE_ROLES = "manage_roles"

GROUP_PERMISSIONS: Dict[str, FrozenSet[str]] = {
    ROLE_VIEWER: frozenset({
        PERM_VIEW_ZONES,
        PERM_VIEW_LOGS,
    }),
    ROLE_EDITOR: frozenset({
        PERM_VIEW_ZONES,
        PERM_VIEW_LOGS,
        PERM_MANAGE_RECORDS,
        PERM_SYNC_MANUAL,
    }),
    ROLE_AUTOMATION: frozenset({
        PERM_VIEW_ZONES,
        PERM_VIEW_LOGS,
        PERM_MANAGE_RECORDS,
        PERM_SYNC_MANUAL,
        PERM_MANAGE_SCHEDULE,
    }),
    ROLE_ADMIN: frozenset({
        PERM_VIEW_ZONES,
        PERM_VIEW_LOGS,
        PERM_MANAGE_RECORDS,
        PERM_SYNC_MANUAL,
        PERM_MANAGE_SCHEDULE,
        PERM_MANAGE_PROVIDERS,
        PERM_MANAGE_ROLES,
    }),
}


@dataclass(frozen=True)
class UserContext:
    """Унифицированный контекст пользователя (Django User или пользователь панели хостинга)."""

    user_id: Optional[int]
    username: str
    groups: FrozenSet[str] = field(default_factory=frozenset)
    is_superuser: bool = False
    ip_address: str = "127.0.0.1"

    @classmethod
    def from_groups(
        cls,
        *,
        user_id: Optional[int],
        username: str,
        groups: Iterable[str] = (),
        is_superuser: bool = False,
        ip_address: str = "127.0.0.1",
    ) -> "UserContext":
        return cls(
            user_id=user_id,
            username=username,
            groups=frozenset(groups),
            is_superuser=is_superuser,
            ip_address=ip_address,
        )

    def permissions(self) -> Set[str]:
        if self.is_superuser:
            return set(GROUP_PERMISSIONS[ROLE_ADMIN])
        perms: Set[str] = set()
        for grp in self.groups:
            perms |= set(GROUP_PERMISSIONS.get(grp, frozenset()))
        return perms

    def has_perm(self, permission: str) -> bool:
        return permission in self.permissions()

    def primary_role(self) -> str:
        if self.is_superuser or ROLE_ADMIN in self.groups:
            return ROLE_ADMIN
        if ROLE_AUTOMATION in self.groups:
            return ROLE_AUTOMATION
        if ROLE_EDITOR in self.groups:
            return ROLE_EDITOR
        if ROLE_VIEWER in self.groups:
            return ROLE_VIEWER
        return "Без группы"


class UserAuditService:
    """Служба записи аудита действий пользователей и отказов доступа (HTTP 403)."""

    def __init__(self, audit_repo: Optional[Any] = None) -> None:
        self._repo = audit_repo

    def record(
        self,
        actor: UserContext,
        *,
        action_type: str,
        target_object: str,
        is_allowed: bool,
        details: str = "",
    ) -> None:
        if self._repo is not None:
            self._repo.log_action(
                user_id=actor.user_id,
                username=actor.username,
                ip_address=actor.ip_address,
                action_type=action_type,
                target_object=target_object,
                is_allowed=is_allowed,
                details=details,
            )

    def check_permission(
        self,
        actor: UserContext,
        permission: str,
        *,
        action_type: str,
        target_object: str,
    ) -> None:
        if actor.has_perm(permission):
            return
        self.record(
            actor,
            action_type=action_type,
            target_object=target_object,
            is_allowed=False,
            details=f"Отказ доступа: требуется разрешение '{permission}' (текущие группы: {', '.join(sorted(actor.groups)) or 'нет'})",
        )
        raise DnsPermissionError(
            f"Доступ запрещён (403): для операции '{action_type}' требуется роль с правом '{permission}'"
        )
