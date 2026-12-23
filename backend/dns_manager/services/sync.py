"""Расчёт расхождений ZoneDiffCalculator и служба синхронизации DnsSyncService."""

import time
from typing import Any, Dict, List, Optional, Sequence, Tuple

from ..domain.exceptions import DnsAuthError, DnsProviderApiError
from ..domain.models import (
    DnsEvent,
    DnsRecord,
    DnsZoneEntity,
    SyncReport,
    SyncStatus,
    TriggerType,
    ZoneDiff,
)
from ..providers.base import DnsProvider
from .notifications import NotificationService


class ZoneDiffCalculator:
    """Калькулятор отличий между эталонным списком записей БД и состоянием у провайдера."""

    def calculate(
        self,
        local_records: Sequence[DnsRecord],
        remote_records: Sequence[DnsRecord],
    ) -> ZoneDiff:
        to_create: List[DnsRecord] = []
        to_update: List[Tuple[DnsRecord, DnsRecord]] = []
        unchanged: List[DnsRecord] = []

        matched_remote_indices: set[int] = set()

        # 1. Сначала сопоставляем по remote_id (если запись уже привязана к ID Timeweb)
        remote_by_id: Dict[str, Tuple[int, DnsRecord]] = {
            r.remote_id: (idx, r)
            for idx, r in enumerate(remote_records)
            if r.remote_id
        }
        unmatched_locals: List[DnsRecord] = []

        for loc in local_records:
            if loc.remote_id and loc.remote_id in remote_by_id:
                r_idx, rem = remote_by_id[loc.remote_id]
                matched_remote_indices.add(r_idx)
                if loc.canonical_key() == rem.canonical_key() and loc.ttl == rem.ttl:
                    unchanged.append(loc.with_remote_id(rem.remote_id))
                else:
                    to_update.append((rem, loc.with_remote_id(rem.remote_id)))
            else:
                unmatched_locals.append(loc)

        # 2. Сопоставляем оставшиеся записи по каноническому ключу (идемпотентная сверка)
        for loc in unmatched_locals:
            exact_idx = None
            slot_idx = None
            for idx, rem in enumerate(remote_records):
                if idx in matched_remote_indices:
                    continue
                if rem.canonical_key() == loc.canonical_key():
                    exact_idx = idx
                    break
                if (
                    slot_idx is None
                    and rem.subdomain == loc.subdomain
                    and rem.rtype == loc.rtype
                    and loc.rtype.value in ("A", "AAAA", "CNAME")
                ):
                    slot_idx = idx

            if exact_idx is not None:
                matched_remote_indices.add(exact_idx)
                rem = remote_records[exact_idx]
                if rem.ttl == loc.ttl:
                    unchanged.append(loc.with_remote_id(rem.remote_id))
                else:
                    to_update.append((rem, loc.with_remote_id(rem.remote_id)))
            elif slot_idx is not None:
                matched_remote_indices.add(slot_idx)
                rem = remote_records[slot_idx]
                to_update.append((rem, loc.with_remote_id(rem.remote_id)))
            else:
                to_create.append(loc)

        # 3. Удалённые локально записи, оставшиеся на стороне Timeweb
        # (временные ACME DNS-01 записи _acme-challenge / _aegis-challenge не трогаем
        # при фоновой сверке, чтобы не прервать выпуск сертификата Caddy)
        to_delete: List[DnsRecord] = [
            rem
            for idx, rem in enumerate(remote_records)
            if idx not in matched_remote_indices
            and not rem.subdomain.startswith("_acme-challenge")
            and not rem.subdomain.startswith("_aegis-challenge")
        ]

        return ZoneDiff(
            to_create=tuple(to_create),
            to_update=tuple(to_update),
            to_delete=tuple(to_delete),
            unchanged=tuple(unchanged),
        )


class DnsSyncService:
    """Служба двусторонней сверки и синхронизации доменной зоны с провайдером."""

    def __init__(
        self,
        *,
        diff_calc: Optional[ZoneDiffCalculator] = None,
        zone_repo: Optional[Any] = None,
        record_repo: Optional[Any] = None,
        sync_result_repo: Optional[Any] = None,
        changelog_repo: Optional[Any] = None,
        notifier: Optional[NotificationService] = None,
    ) -> None:
        self._diff_calc = diff_calc or ZoneDiffCalculator()
        self._zone_repo = zone_repo
        self._record_repo = record_repo
        self._sync_result_repo = sync_result_repo
        self._changelog_repo = changelog_repo
        self._notifier = notifier

    def sync(
        self,
        zone: DnsZoneEntity,
        provider: DnsProvider,
        *,
        trigger_type: str = TriggerType.MANUAL.value,
        user_id: Optional[int] = None,
        reconcile_remote_Deletions: bool = True,
    ) -> SyncReport:
        started_ts = time.perf_counter()
        local_records = (
            self._record_repo.list_by_zone(zone.id)
            if (self._record_repo is not None and zone.id is not None)
            else zone.active_records()
        )
        total_attempts = 0

        try:
            remote_records = provider.list_records(zone.name)
            total_attempts += max(1, provider.last_attempts)

            # Если локальная база зоны была пуста при первой синхронизации — импортируем записи из Timeweb
            if not local_records and remote_records and self._record_repo is not None and zone.id is not None:
                imported_cnt = 0
                for rem in remote_records:
                    self._record_repo.save_synced_record(zone.id, rem, SyncStatus.SYNCED.value)
                    imported_cnt += 1
                duration_ms = int((time.perf_counter() - started_ts) * 1000)
                summary = {
                    "mode": "initial_import",
                    "imported": imported_cnt,
                    "created": 0,
                    "updated": 0,
                    "deleted": 0,
                    "unchanged": imported_cnt,
                }
                report = SyncReport(
                    zone_name=zone.name,
                    trigger_type=trigger_type,
                    status="success",
                    created_cnt=0,
                    updated_cnt=0,
                    deleted_cnt=0,
                    unchanged_cnt=imported_cnt,
                    attempts=total_attempts,
                    http_status=200,
                    duration_ms=duration_ms,
                    summary=summary,
                )
                if self._zone_repo is not None and zone.id is not None:
                    self._zone_repo.mark_synced(zone.id, SyncStatus.SYNCED.value)
                if self._sync_result_repo is not None and zone.id is not None:
                    report = self._sync_result_repo.save_report(zone.id, report)
                return report

            diff = self._diff_calc.calculate(local_records, remote_records)
            created_cnt = 0
            updated_cnt = 0
            deleted_cnt = 0

            for rec in diff.to_create:
                created = provider.create_record(zone.name, rec)
                total_attempts += max(1, provider.last_attempts) - 1
                created_cnt += 1
                if self._record_repo is not None and zone.id is not None:
                    self._record_repo.save_synced_record(zone.id, created, SyncStatus.SYNCED.value)
                if self._changelog_repo is not None:
                    self._changelog_repo.log_change(
                        zone_id=zone.id,
                        user_id=user_id,
                        operation="sync_create",
                        record_type=created.rtype_str,
                        fqdn=created.fqdn,
                        old_state=None,
                        new_state=created.to_dict(),
                        attempts=provider.last_attempts,
                        status="success",
                    )

            for rem_old, loc_new in diff.to_update:
                updated = provider.update_record(zone.name, loc_new)
                total_attempts += max(1, provider.last_attempts) - 1
                updated_cnt += 1
                if self._record_repo is not None and zone.id is not None:
                    self._record_repo.save_synced_record(zone.id, updated, SyncStatus.SYNCED.value)
                if self._changelog_repo is not None:
                    self._changelog_repo.log_change(
                        zone_id=zone.id,
                        user_id=user_id,
                        operation="sync_update",
                        record_type=updated.rtype_str,
                        fqdn=updated.fqdn,
                        old_state=rem_old.to_dict(),
                        new_state=updated.to_dict(),
                        attempts=provider.last_attempts,
                        status="success",
                    )

            protected_fqdns = set()
            try:
                from app.services import domains as _dsvc_prot
                protected_fqdns = {
                    v.strip().lower().rstrip(".")
                    for v in _dsvc_prot.system_domains().values()
                    if v and v.strip()
                }
                db_sess = getattr(self._zone_repo, "_db", None)
                if db_sess is not None:
                    from app.models.models import Domain as _HostingDomain
                    for (dom_name,) in db_sess.query(_HostingDomain.domain).all():
                        if dom_name:
                            clean_d = str(dom_name).strip().lower().rstrip(".")
                            if clean_d:
                                protected_fqdns.add(clean_d)
                                protected_fqdns.add(_dsvc_prot.challenge_record_name(clean_d))
            except Exception:
                pass

            unchanged_list = list(diff.unchanged)
            if reconcile_remote_Deletions:
                for rem_del in diff.to_delete:
                    if rem_del.fqdn in protected_fqdns:
                        if self._record_repo is not None and zone.id is not None:
                            self._record_repo.save_synced_record(zone.id, rem_del, SyncStatus.SYNCED.value)
                        unchanged_list.append(rem_del)
                        continue
                    if rem_del.remote_id:
                        provider.delete_record(zone.name, rem_del.remote_id)
                        total_attempts += max(1, provider.last_attempts) - 1
                        deleted_cnt += 1
                        if self._changelog_repo is not None:
                            self._changelog_repo.log_change(
                                zone_id=zone.id,
                                user_id=user_id,
                                operation="sync_delete",
                                record_type=rem_del.rtype_str,
                                fqdn=rem_del.fqdn,
                                old_state=rem_del.to_dict(),
                                new_state=None,
                                attempts=provider.last_attempts,
                                status="success",
                            )

            for unch in unchanged_list:
                if self._record_repo is not None and zone.id is not None:
                    self._record_repo.save_synced_record(zone.id, unch, SyncStatus.SYNCED.value)

            duration_ms = int((time.perf_counter() - started_ts) * 1000)
            summary = {
                "created": created_cnt,
                "updated": updated_cnt,
                "deleted": deleted_cnt,
                "unchanged": len(unchanged_list),
            }
            report = SyncReport(
                zone_name=zone.name,
                trigger_type=trigger_type,
                status="success",
                created_cnt=created_cnt,
                updated_cnt=updated_cnt,
                deleted_cnt=deleted_cnt,
                unchanged_cnt=len(unchanged_list),
                attempts=max(1, total_attempts),
                http_status=200,
                duration_ms=duration_ms,
                summary=summary,
            )
            if self._zone_repo is not None and zone.id is not None:
                self._zone_repo.mark_synced(zone.id, SyncStatus.SYNCED.value)
            if self._sync_result_repo is not None and zone.id is not None:
                report = self._sync_result_repo.save_report(zone.id, report)
            return report

        except DnsProviderApiError as api_err:
            duration_ms = int((time.perf_counter() - started_ts) * 1000)
            is_auth = isinstance(api_err, DnsAuthError)
            zone_status = SyncStatus.AUTH_ERROR.value if is_auth else SyncStatus.SYNC_ERROR.value
            if self._zone_repo is not None and zone.id is not None:
                self._zone_repo.mark_synced(zone.id, zone_status)
            if self._record_repo is not None and zone.id is not None:
                self._record_repo.mark_pending_on_error(zone.id, zone_status)

            err_report = SyncReport(
                zone_name=zone.name,
                trigger_type=trigger_type,
                status="error",
                attempts=max(1, api_err.attempts),
                http_status=api_err.status_code,
                error_text=str(api_err),
                duration_ms=duration_ms,
                summary={
                    "error": str(api_err),
                    "http_status": api_err.status_code,
                    "attempts": api_err.attempts,
                    "local_state_preserved": True,
                },
            )
            if self._sync_result_repo is not None and zone.id is not None:
                err_report = self._sync_result_repo.save_report(zone.id, err_report)
            if self._changelog_repo is not None:
                self._changelog_repo.log_change(
                    zone_id=zone.id,
                    user_id=user_id,
                    operation="sync_zone",
                    record_type="ZONE",
                    fqdn=zone.name,
                    old_state=None,
                    new_state=None,
                    attempts=api_err.attempts,
                    status="error",
                    error_text=str(api_err),
                )
            if self._notifier is not None:
                self._notifier.notify(
                    DnsEvent(
                        event_type="auth_failed" if is_auth else "sync_failed",
                        severity="critical" if is_auth else "warning",
                        zone_name=zone.name,
                        title=(
                            f"Ошибка токена Timeweb для зоны {zone.name}"
                            if is_auth
                            else f"Сбой синхронизации зоны {zone.name}"
                        ),
                        message=(
                            f"{api_err}. Локальные записи в PostgreSQL полностью сохранены "
                            f"(выполнено попыток: {api_err.attempts})."
                        ),
                        attempts=api_err.attempts,
                        http_status=api_err.status_code,
                        sync_result_id=err_report.id,
                    )
                )
            return err_report
