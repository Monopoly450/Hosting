"""Иерархия команд управления DNS-записями и исполнитель CommandInvoker (паттерн Command)."""

from abc import ABC, abstractmethod
from typing import Any, Optional, Sequence

from ..domain.exceptions import DnsAuthError, DnsProviderApiError
from ..domain.models import (
    CommandResult,
    DnsEvent,
    DnsRecord,
    DnsZoneEntity,
    SyncStatus,
    TriggerType,
)
from ..domain.validators import DnsValidatorRegistry, ZoneConflictChecker
from ..providers.base import DnsProvider
from .notifications import NotificationService
from .sync import DnsSyncService


class DnsCommand(ABC):
    """Абстрактная операция управления DNS-зоной или записью."""

    operation_name: str = "command"

    def __init__(self, zone_name: str, provider: DnsProvider) -> None:
        self.zone_name = zone_name
        self.provider = provider
        self.candidate_record: Optional[DnsRecord] = None
        self.previous_record: Optional[DnsRecord] = None
        self.ignore_local_id: Optional[int] = None
        self.ignore_remote_id: Optional[str] = None
        self.allow_same_canonical: bool = False

    @abstractmethod
    def execute(self) -> CommandResult:
        """Исполняет команду над провайдером и возвращает CommandResult."""


class CreateRecordCommand(DnsCommand):
    """Команда идемпотентного создания новой ресурсной DNS-записи."""

    operation_name = "create"

    def __init__(
        self,
        zone_name: str,
        provider: DnsProvider,
        record: DnsRecord,
        *,
        idempotent: bool = True,
    ) -> None:
        super().__init__(zone_name, provider)
        self.candidate_record = record
        self.allow_same_canonical = idempotent
        self._idempotent = idempotent

    def execute(self) -> CommandResult:
        assert self.candidate_record is not None
        if self._idempotent:
            up = self.provider.upsert(self.candidate_record, zone=self.zone_name)
            msg = (
                f"Запись {up.record.rtype_str} {up.record.fqdn} уже актуальна (дубликат не создан)"
                if not up.changed
                else f"Запись {up.record.rtype_str} {up.record.fqdn} успешно применена ({up.action})"
            )
            return CommandResult(
                status="success",
                operation=self.operation_name,
                zone_name=self.zone_name,
                record=up.record,
                old_state=None,
                new_state=up.record.to_dict(),
                changed=up.changed,
                attempts=up.attempts,
                message=msg,
            )
        created = self.provider.create_record(self.zone_name, self.candidate_record)
        return CommandResult(
            status="success",
            operation=self.operation_name,
            zone_name=self.zone_name,
            record=created,
            old_state=None,
            new_state=created.to_dict(),
            changed=True,
            attempts=max(1, self.provider.last_attempts),
            message=f"Запись {created.rtype_str} {created.fqdn} создана",
        )


class UpdateRecordCommand(DnsCommand):
    """Команда обновления существующей DNS-записи."""

    operation_name = "update"

    def __init__(
        self,
        zone_name: str,
        provider: DnsProvider,
        old_record: DnsRecord,
        new_record: DnsRecord,
    ) -> None:
        super().__init__(zone_name, provider)
        self.previous_record = old_record
        target = new_record.with_remote_id(new_record.remote_id or old_record.remote_id)
        self.candidate_record = target
        self.ignore_local_id = old_record.local_id
        self.ignore_remote_id = old_record.remote_id
        self.allow_same_canonical = True

    def execute(self) -> CommandResult:
        assert self.candidate_record is not None
        assert self.previous_record is not None

        # Если сменился тип записи — безопасное пересоздание DELETE + POST
        if (
            self.previous_record.remote_id
            and self.previous_record.rtype != self.candidate_record.rtype
        ):
            self.provider.delete_record(self.zone_name, self.previous_record.remote_id)
            del_attempts = max(1, self.provider.last_attempts)
            updated = self.provider.create_record(
                self.zone_name,
                self.candidate_record.with_remote_id(None),
            )
            attempts = del_attempts + max(1, self.provider.last_attempts) - 1
        else:
            updated = self.provider.update_record(self.zone_name, self.candidate_record)
            attempts = max(1, self.provider.last_attempts)

        return CommandResult(
            status="success",
            operation=self.operation_name,
            zone_name=self.zone_name,
            record=updated,
            old_state=self.previous_record.to_dict(),
            new_state=updated.to_dict(),
            changed=(self.previous_record.to_dict() != updated.to_dict()),
            attempts=attempts,
            message=f"Запись {updated.rtype_str} {updated.fqdn} обновлена",
        )


class DeleteRecordCommand(DnsCommand):
    """Команда идемпотентного удаления DNS-записи."""

    operation_name = "delete"

    def __init__(
        self,
        zone_name: str,
        provider: DnsProvider,
        record: DnsRecord,
    ) -> None:
        super().__init__(zone_name, provider)
        self.previous_record = record

    def execute(self) -> CommandResult:
        assert self.previous_record is not None
        deleted = True
        attempts = 1
        if self.previous_record.remote_id:
            deleted = self.provider.delete_record(self.zone_name, self.previous_record.remote_id)
            attempts = max(1, self.provider.last_attempts)
        return CommandResult(
            status="success",
            operation=self.operation_name,
            zone_name=self.zone_name,
            record=self.previous_record,
            old_state=self.previous_record.to_dict(),
            new_state=None,
            changed=deleted,
            attempts=attempts,
            message=f"Запись {self.previous_record.rtype_str} {self.previous_record.fqdn} удалена",
        )


class SyncZoneCommand(DnsCommand):
    """Команда полной сверки и синхронизации доменной зоны с провайдером."""

    operation_name = "sync"

    def __init__(
        self,
        zone: DnsZoneEntity,
        provider: DnsProvider,
        sync_service: DnsSyncService,
        *,
        trigger_type: str = TriggerType.MANUAL.value,
        user_id: Optional[int] = None,
    ) -> None:
        super().__init__(zone.name, provider)
        self._zone = zone
        self._sync_service = sync_service
        self._trigger_type = trigger_type
        self._user_id = user_id

    def execute(self) -> CommandResult:
        report = self._sync_service.sync(
            self._zone,
            self.provider,
            trigger_type=self._trigger_type,
            user_id=self._user_id,
        )
        changed = bool(report.created_cnt or report.updated_cnt or report.deleted_cnt)
        return CommandResult(
            status=report.status,
            operation=self.operation_name,
            zone_name=self.zone_name,
            old_state=None,
            new_state=report.summary,
            changed=changed,
            attempts=report.attempts,
            message=(
                f"Синхронизация завершена: создано {report.created_cnt}, "
                f"обновлено {report.updated_cnt}, удалено {report.deleted_cnt}"
                if report.status == "success"
                else report.error_text
            ),
            error_text=report.error_text,
            sync_report=report,
        )


class CommandInvoker:
    """Единый исполнитель команд с предвалидацией, записью в DnsChangeLog и оповещением."""

    def __init__(
        self,
        *,
        validators: Optional[DnsValidatorRegistry] = None,
        conflicts: Optional[ZoneConflictChecker] = None,
        changelog_repo: Optional[Any] = None,
        notifier: Optional[NotificationService] = None,
    ) -> None:
        self.validators = validators or DnsValidatorRegistry()
        self.conflicts = conflicts or ZoneConflictChecker()
        self.changelog_repo = changelog_repo
        self.notifier = notifier

    def invoke(
        self,
        cmd: DnsCommand,
        *,
        existing_records: Sequence[DnsRecord] = (),
        zone_id: Optional[int] = None,
        user_id: Optional[int] = None,
    ) -> CommandResult:
        # 1. Предварительная проверка формата и конфликтов ДО сетевого обращения
        if cmd.candidate_record is not None:
            self.validators.validate(cmd.candidate_record)
            self.conflicts.check(
                cmd.candidate_record,
                existing_records,
                ignore_local_id=cmd.ignore_local_id,
                ignore_remote_id=cmd.ignore_remote_id,
                allow_same_canonical=cmd.allow_same_canonical,
            )

        # 2. Выполнение команды и журналирование снимков до/после
        try:
            result = cmd.execute()
            if cmd.operation_name != "sync" and self.changelog_repo is not None:
                target_rec = result.record or cmd.candidate_record or cmd.previous_record
                self.changelog_repo.log_change(
                    zone_id=zone_id,
                    user_id=user_id,
                    operation=cmd.operation_name,
                    record_type=target_rec.rtype_str if target_rec else "UNKNOWN",
                    fqdn=target_rec.fqdn if target_rec else cmd.zone_name,
                    old_state=result.old_state,
                    new_state=result.new_state,
                    attempts=result.attempts,
                    status=result.status,
                    error_text=result.error_text,
                )
            return result
        except DnsProviderApiError as api_err:
            target_rec = cmd.candidate_record or cmd.previous_record
            old_snap = cmd.previous_record.to_dict() if cmd.previous_record else None
            new_snap = cmd.candidate_record.to_dict() if cmd.candidate_record else None
            if self.changelog_repo is not None:
                self.changelog_repo.log_change(
                    zone_id=zone_id,
                    user_id=user_id,
                    operation=cmd.operation_name,
                    record_type=target_rec.rtype_str if target_rec else "ZONE",
                    fqdn=target_rec.fqdn if target_rec else cmd.zone_name,
                    old_state=old_snap,
                    new_state=new_snap,
                    attempts=api_err.attempts,
                    status="error",
                    error_text=str(api_err),
                )
            if self.notifier is not None:
                is_auth = isinstance(api_err, DnsAuthError)
                self.notifier.notify(
                    DnsEvent(
                        event_type="auth_failed" if is_auth else "sync_failed",
                        severity="critical" if is_auth else "warning",
                        zone_name=cmd.zone_name,
                        title=(
                            f"Ошибка токена провайдера ({cmd.zone_name})"
                            if is_auth
                            else f"Ошибка применения записи в зоне {cmd.zone_name}"
                        ),
                        message=str(api_err),
                        attempts=api_err.attempts,
                        http_status=api_err.status_code,
                        metadata={"status": SyncStatus.AUTH_ERROR.value if is_auth else SyncStatus.SYNC_ERROR.value},
                    )
                )
            raise
