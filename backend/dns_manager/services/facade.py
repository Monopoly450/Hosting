"""Единый сервисный фасад DnsManagementService (паттерн Facade)."""

from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from ..domain.exceptions import (
    DnsAuthError,
    DnsProviderApiError,
    DnsValidationError,
    DnsZoneNotFoundError,
)
from ..domain.models import (
    CommandResult,
    DnsRecord,
    DnsZoneEntity,
    ProviderConfigEntity,
    RecordType,
    SyncReport,
    SyncStatus,
    TriggerType,
    build_fqdn,
    normalize_fqdn,
    normalize_subdomain,
)
from ..domain.validators import DnsValidatorRegistry, ZoneConflictChecker
from ..providers.base import DnsProvider
from ..providers.factory import DnsProviderFactory
from .commands import (
    CommandInvoker,
    CreateRecordCommand,
    DeleteRecordCommand,
    SyncZoneCommand,
    UpdateRecordCommand,
)
from .notifications import InAppNotifier, NotificationService
from .rbac import (
    PERM_MANAGE_PROVIDERS,
    PERM_MANAGE_RECORDS,
    PERM_MANAGE_SCHEDULE,
    PERM_SYNC_MANUAL,
    PERM_VIEW_LOGS,
    PERM_VIEW_ZONES,
    ROLE_ADMIN,
    UserAuditService,
    UserContext,
)
from .sync import DnsSyncService, ZoneDiffCalculator


def _system_actor() -> UserContext:
    return UserContext.from_groups(
        user_id=None,
        username="system-scheduler",
        groups=(ROLE_ADMIN,),
        is_superuser=True,
        ip_address="127.0.0.1",
    )


class DnsManagementService:
    """Главный фасад управления зонами, записями, провайдерами и расписанием."""

    def __init__(
        self,
        *,
        provider_repo: Any,
        zone_repo: Any,
        record_repo: Any,
        changelog_repo: Any,
        sync_result_repo: Any,
        audit_repo: Optional[Any] = None,
        notification_repo: Optional[Any] = None,
        factory: Optional[DnsProviderFactory] = None,
        notifier: Optional[NotificationService] = None,
        provider_override: Optional[DnsProvider] = None,
    ) -> None:
        self.provider_repo = provider_repo
        self.zone_repo = zone_repo
        self.record_repo = record_repo
        self.changelog_repo = changelog_repo
        self.sync_result_repo = sync_result_repo
        self.notification_repo = notification_repo
        self.factory = factory or DnsProviderFactory()
        self._provider_override = provider_override

        if notifier is None:
            notifier = NotificationService([InAppNotifier(notification_repo)])
        self.notifier = notifier
        self.audit = UserAuditService(audit_repo)
        self.validators = DnsValidatorRegistry()
        self.conflicts = ZoneConflictChecker()
        self.diff_calc = ZoneDiffCalculator()

        self.sync_service = DnsSyncService(
            diff_calc=self.diff_calc,
            zone_repo=self.zone_repo,
            record_repo=self.record_repo,
            sync_result_repo=self.sync_result_repo,
            changelog_repo=self.changelog_repo,
            notifier=self.notifier,
        )
        self.invoker = CommandInvoker(
            validators=self.validators,
            conflicts=self.conflicts,
            changelog_repo=self.changelog_repo,
            notifier=self.notifier,
        )

    def _resolve_provider(self, connection_id: Optional[int] = None) -> DnsProvider:
        if self._provider_override is not None:
            return self._provider_override
        cfg = (
            self.provider_repo.get_by_id(connection_id)
            if connection_id is not None
            else self.provider_repo.get_active()
        )
        if cfg is None:
            raise DnsAuthError(
                "Не настроено активное подключение к DNS-провайдеру Timeweb",
                status_code=401,
                attempts=1,
                provider="timeweb",
            )
        return self.factory.create(cfg)

    # ---- Зоны и записи ----

    def list_zones(self, actor: UserContext) -> List[DnsZoneEntity]:
        self.audit.check_permission(actor, PERM_VIEW_ZONES, action_type="list_zones", target_object="dns_zones")
        return self.zone_repo.list_all()

    def save_provider_config(
        self,
        actor: UserContext,
        *,
        name: str,
        provider_type: str = "timeweb",
        token: str = "",
        timeout_sec: float = 10.0,
        max_retries: int = 3,
        is_active: bool = True,
        config_id: Optional[int] = None,
    ) -> ProviderConfigEntity:
        self.audit.check_permission(
            actor,
            PERM_MANAGE_PROVIDERS,
            action_type="save_provider",
            target_object=name,
        )
        saved = self.provider_repo.save(
            ProviderConfigEntity(
                id=config_id,
                name=name.strip(),
                provider_type=provider_type.strip().lower(),
                token=token.strip(),
                timeout_sec=float(timeout_sec),
                max_retries=int(max_retries),
                is_active=bool(is_active),
                created_by_id=actor.user_id,
            )
        )
        self.audit.record(
            actor,
            action_type="save_provider",
            target_object=saved.name,
            is_allowed=True,
            details=f"Обновлено подключение {saved.provider_type} (max_retries={saved.max_retries}, timeout={saved.timeout_sec}s)",
        )
        return saved

    def delete_provider_config(
        self,
        actor: UserContext,
        config_id: int,
    ) -> Dict[str, Any]:
        cid = int(config_id)
        self.audit.check_permission(
            actor,
            PERM_MANAGE_PROVIDERS,
            action_type="delete_provider",
            target_object=f"connection:{cid}",
        )
        target = self.provider_repo.get_by_id(cid)
        if target is None:
            raise DnsZoneNotFoundError(
                f"Подключение провайдера ID={cid} не найдено",
                status_code=404,
            )

        primary_id = (
            self.provider_repo.get_env_primary_id()
            if hasattr(self.provider_repo, "get_env_primary_id")
            else None
        )
        if primary_id is not None and cid == int(primary_id):
            self.audit.record(
                actor,
                action_type="delete_provider",
                target_object=target.name,
                is_allowed=False,
                details="Попытка удаления основного подключения из .env отклонена",
            )
            raise DnsValidationError(
                "Основное подключение из .env нельзя удалить",
                field="id",
            )

        fallback_id = self.provider_repo.delete_by_id(cid)
        for z in self.zone_repo.list_all():
            if z.connection_id == cid:
                self.zone_repo.save(
                    DnsZoneEntity(
                        id=z.id,
                        name=z.name,
                        connection_id=fallback_id,
                        auto_sync=z.auto_sync,
                        sync_interval_min=z.sync_interval_min,
                        is_active=z.is_active,
                        last_sync_status=z.last_sync_status,
                        next_sync_at=z.next_sync_at,
                    )
                )

        self.audit.record(
            actor,
            action_type="delete_provider",
            target_object=target.name,
            is_allowed=True,
            details=f"Удалено подключение {target.provider_type} (активное подключение: {fallback_id})",
        )
        return {
            "ok": True,
            "deleted_id": cid,
            "deleted_name": target.name,
            "active_connection_id": fallback_id,
        }

    def test_connection(self, actor: UserContext, connection_id: Optional[int] = None) -> Dict[str, Any]:
        self.audit.check_permission(
            actor,
            PERM_MANAGE_PROVIDERS,
            action_type="test_provider",
            target_object=f"connection:{connection_id or 'active'}",
        )
        provider = self._resolve_provider(connection_id)
        zones = provider.zones()
        self.audit.record(
            actor,
            action_type="test_provider",
            target_object=provider.name,
            is_allowed=True,
            details=f"Успешная проверка связи, доступно зон: {len(zones)}",
        )
        return {
            "ok": True,
            "provider": provider.name,
            "provider_label": provider.label,
            "zones": zones,
            "zones_count": len(zones),
            "attempts": provider.last_attempts,
        }

    def create_or_update_zone(
        self,
        actor: UserContext,
        *,
        name: str,
        connection_id: Optional[int] = None,
        auto_sync: bool = False,
        sync_interval_min: int = 15,
        is_active: bool = True,
        zone_id: Optional[int] = None,
    ) -> DnsZoneEntity:
        existing = self.zone_repo.get_by_id(zone_id) if zone_id else self.zone_repo.get_by_name(name)
        if existing is not None and (
            existing.auto_sync != auto_sync or existing.sync_interval_min != sync_interval_min
        ):
            self.audit.check_permission(
                actor,
                PERM_MANAGE_SCHEDULE,
                action_type="configure_schedule",
                target_object=name,
            )
        else:
            self.audit.check_permission(
                actor,
                PERM_MANAGE_RECORDS,
                action_type="save_zone",
                target_object=name,
            )
        if connection_id is None:
            active_cfg = self.provider_repo.get_active()
            connection_id = active_cfg.id if active_cfg else None

        saved = self.zone_repo.save(
            DnsZoneEntity(
                id=zone_id or (existing.id if existing else None),
                name=normalize_fqdn(name),
                connection_id=connection_id,
                auto_sync=bool(auto_sync),
                sync_interval_min=max(1, int(sync_interval_min)),
                is_active=bool(is_active),
                last_sync_status=existing.last_sync_status if existing else SyncStatus.PENDING.value,
            )
        )
        self.audit.record(
            actor,
            action_type="save_zone",
            target_object=saved.name,
            is_allowed=True,
            details=f"auto_sync={saved.auto_sync}, interval={saved.sync_interval_min}m",
        )
        return saved

    def save_record(
        self,
        actor: UserContext,
        zone_id: int,
        record_input: DnsRecord,
        *,
        record_id: Optional[int] = None,
        idempotent: bool = True,
    ) -> CommandResult:
        zone = self.zone_repo.get_by_id(zone_id)
        if zone is None:
            raise DnsZoneNotFoundError(f"Зона ID={zone_id} не найдена", status_code=404)

        self.audit.check_permission(
            actor,
            PERM_MANAGE_RECORDS,
            action_type="update_record" if record_id else "create_record",
            target_object=f"{zone.name}:{record_input.subdomain}:{record_input.rtype_str}",
        )

        sub = normalize_subdomain(record_input.subdomain, zone.name)
        candidate = DnsRecord(
            fqdn=build_fqdn(sub, zone.name),
            subdomain=sub,
            rtype=record_input.rtype,
            value=record_input.value,
            ttl=record_input.ttl,
            priority=record_input.priority,
            weight=record_input.weight,
            port=record_input.port,
            remote_id=record_input.remote_id,
            local_id=record_id,
        )

        existing_records = self.record_repo.list_by_zone(zone.id)
        old_record: Optional[DnsRecord] = None
        if record_id is not None:
            old_record = self.record_repo.get_by_id(record_id)
            if old_record is None:
                raise DnsZoneNotFoundError(f"Запись ID={record_id} не найдена", status_code=404)

        provider = self._resolve_provider(zone.connection_id)
        cmd = (
            UpdateRecordCommand(zone.name, provider, old_record, candidate)
            if old_record is not None
            else CreateRecordCommand(zone.name, provider, candidate, idempotent=idempotent)
        )

        try:
            res = self.invoker.invoke(
                cmd,
                existing_records=existing_records,
                zone_id=zone.id,
                user_id=actor.user_id,
            )
            assert res.record is not None
            persisted = self.record_repo.save_synced_record(
                zone.id,
                res.record,
                SyncStatus.SYNCED.value,
                record_id=record_id,
            )
            self.zone_repo.mark_synced(zone.id, SyncStatus.SYNCED.value)
            self.audit.record(
                actor,
                action_type=cmd.operation_name + "_record",
                target_object=persisted.fqdn,
                is_allowed=True,
                details=f"{persisted.rtype_str} -> {persisted.value} (attempts={res.attempts})",
            )
            return CommandResult(
                status=res.status,
                operation=res.operation,
                zone_name=res.zone_name,
                record=persisted,
                old_state=res.old_state,
                new_state=persisted.to_dict(),
                changed=res.changed,
                attempts=res.attempts,
                message=res.message,
            )
        except DnsProviderApiError as api_err:
            err_status = (
                SyncStatus.AUTH_ERROR.value
                if isinstance(api_err, DnsAuthError)
                else SyncStatus.PENDING.value
            )
            # Сохраняем запись локально со статусом ожидания повторной отправки (ACID сохранность)
            self.record_repo.save_synced_record(
                zone.id,
                candidate,
                err_status,
                record_id=record_id,
            )
            self.zone_repo.mark_synced(
                zone.id,
                SyncStatus.AUTH_ERROR.value if isinstance(api_err, DnsAuthError) else SyncStatus.SYNC_ERROR.value,
            )
            raise

    def delete_record(self, actor: UserContext, zone_id: int, record_id: int) -> CommandResult:
        zone = self.zone_repo.get_by_id(zone_id)
        if zone is None:
            raise DnsZoneNotFoundError(f"Зона ID={zone_id} не найдена", status_code=404)
        rec = self.record_repo.get_by_id(record_id)
        if rec is None:
            raise DnsZoneNotFoundError(f"Запись ID={record_id} не найдена", status_code=404)

        self.audit.check_permission(
            actor,
            PERM_MANAGE_RECORDS,
            action_type="delete_record",
            target_object=f"{rec.fqdn}:{rec.rtype_str}",
        )
        provider = self._resolve_provider(zone.connection_id)
        cmd = DeleteRecordCommand(zone.name, provider, rec)
        res = self.invoker.invoke(cmd, zone_id=zone.id, user_id=actor.user_id)
        self.record_repo.delete_by_id(record_id)
        self.audit.record(
            actor,
            action_type="delete_record",
            target_object=rec.fqdn,
            is_allowed=True,
            details=f"Удалена запись {rec.rtype_str} ({rec.value})",
        )
        return res

    def sync_zone(
        self,
        actor: UserContext,
        zone_id: int,
        *,
        trigger_type: str = TriggerType.MANUAL.value,
    ) -> SyncReport:
        zone = self.zone_repo.get_by_id(zone_id)
        if zone is None:
            raise DnsZoneNotFoundError(f"Зона ID={zone_id} не найдена", status_code=404)

        perm = PERM_MANAGE_SCHEDULE if trigger_type == TriggerType.SCHEDULE.value else PERM_SYNC_MANUAL
        self.audit.check_permission(actor, perm, action_type="sync_zone", target_object=zone.name)

        try:
            provider = self._resolve_provider(zone.connection_id)
        except DnsAuthError as auth_err:
            self.zone_repo.mark_synced(zone.id, SyncStatus.AUTH_ERROR.value)
            report = SyncReport(
                zone_name=zone.name,
                trigger_type=trigger_type,
                status="error",
                attempts=1,
                http_status=401,
                error_text=str(auth_err),
                summary={"error": str(auth_err), "local_state_preserved": True},
            )
            report = self.sync_result_repo.save_report(zone.id, report)
            return report

        cmd = SyncZoneCommand(
            zone,
            provider,
            self.sync_service,
            trigger_type=trigger_type,
            user_id=actor.user_id,
        )
        res = self.invoker.invoke(cmd, zone_id=zone.id, user_id=actor.user_id)
        self.audit.record(
            actor,
            action_type="sync_zone",
            target_object=zone.name,
            is_allowed=True,
            details=f"trigger={trigger_type}, status={res.status}, attempts={res.attempts}",
        )
        assert res.sync_report is not None
        return res.sync_report

    def run_due_scheduled_syncs(self, now: Optional[datetime] = None) -> List[SyncReport]:
        """Фоновое автоматическое выполнение синхронизации по расписанию (auto_sync)."""
        ts = now or datetime.now(timezone.utc)
        due_zones = self.zone_repo.list_due_for_sync(ts)
        reports: List[SyncReport] = []
        sys_actor = _system_actor()
        for zone in due_zones:
            if zone.id is not None:
                reports.append(
                    self.sync_zone(sys_actor, zone.id, trigger_type=TriggerType.SCHEDULE.value)
                )
        return reports

    def apply_hosting_domain_event(
        self,
        *,
        fqdn: str,
        challenge_fqdn: str,
        verification_token: str,
        target_ip: str,
        actor: Optional[UserContext] = None,
    ) -> Dict[str, Any]:
        """Автоматическое создание A и проверочной TXT-записи по событию привязки домена панели."""
        eff_actor = actor or _system_actor()
        provider = self._resolve_provider()
        zone_name = provider.zone_for(fqdn)
        if not zone_name:
            raise DnsZoneNotFoundError(
                f"Домен '{fqdn}' не принадлежит ни одной зоне аккаунта {provider.label}",
                status_code=404,
                attempts=provider.last_attempts,
                provider=provider.name,
            )

        zone = self.zone_repo.get_by_name(zone_name)
        if zone is None:
            active_cfg = self.provider_repo.get_active()
            zone = self.zone_repo.save(
                DnsZoneEntity(
                    name=zone_name,
                    connection_id=active_cfg.id if active_cfg else None,
                    auto_sync=True,
                    sync_interval_min=15,
                    is_active=True,
                )
            )
        assert zone.id is not None

        steps: List[str] = []
        txt_sub = provider.subdomain_of(challenge_fqdn, zone_name)
        a_sub = provider.subdomain_of(fqdn, zone_name)

        # Сначала создаём A-запись (и сам поддомен в Timeweb), затем проверочную TXT-запись.
        for rtype, sub, val in (
            (RecordType.A, a_sub, target_ip),
            (RecordType.TXT, txt_sub, verification_token),
        ):
            rec = DnsRecord(
                fqdn=build_fqdn(sub, zone_name),
                subdomain=sub,
                rtype=rtype,
                value=val,
                ttl=300,
            )
            res = self.save_record(eff_actor, zone.id, rec, idempotent=True)
            steps.append(res.message)

        report = SyncReport(
            zone_name=zone_name,
            trigger_type=TriggerType.EVENT.value,
            status="success",
            created_cnt=len(steps),
            attempts=provider.last_attempts,
            http_status=200,
            summary={"trigger": "hosting_domain_attached", "fqdn": fqdn, "steps": steps},
        )
        self.sync_result_repo.save_report(zone.id, report)
        return {"auto": True, "provider": provider.name, "zone": zone_name, "steps": steps}

    def list_logs(self, actor: UserContext, limit: int = 100) -> Dict[str, Any]:
        self.audit.check_permission(actor, PERM_VIEW_LOGS, action_type="view_logs", target_object="dns_logs")
        return {
            "change_logs": self.changelog_repo.list_recent(limit=limit),
            "sync_results": self.sync_result_repo.list_recent(limit=limit),
            "audit_logs": self.audit._repo.list_recent(limit=limit) if self.audit._repo else [],
        }
