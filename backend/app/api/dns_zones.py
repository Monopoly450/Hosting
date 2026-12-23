"""REST API роутер управления DNS-зонами и провайдером Timeweb (/api/dns-zones)."""

import logging
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.core.auth import get_current_user
from app.db import SessionLocal
from app.models.models import User
from dns_manager.domain.exceptions import (
    DnsAuthError,
    DnsConflictError,
    DnsPermissionError,
    DnsProviderApiError,
    DnsValidationError,
    DnsZoneNotFoundError,
)
from dns_manager.domain.models import DnsZoneEntity, RecordType, SyncStatus, TriggerType
from dns_manager.forms import validate_record_payload
from dns_manager.infrastructure.sa_repositories import (
    NotificationRepository,
    ProviderConfigRepository,
    RecordRepository,
    RoleBindingRepository,
    SyncResultRepository,
    UserAuditRepository,
    ZoneRepository,
    build_sqlalchemy_dns_service,
)
from dns_manager.providers.factory import DnsProviderFactory
from dns_manager.services.rbac import (
    ALL_DNS_GROUPS,
    PERM_MANAGE_PROVIDERS,
    PERM_MANAGE_RECORDS,
    PERM_MANAGE_ROLES,
    PERM_MANAGE_SCHEDULE,
    UserAuditService,
    UserContext,
)

router = APIRouter()
logger = logging.getLogger("app.api.dns_zones")


class ProviderConfigPayload(BaseModel):
    id: Optional[int] = None
    name: str = Field(..., min_length=1, max_length=128)
    provider_type: str = Field("timeweb", max_length=32)
    token: str = Field("", description="API-токен (пусто — оставить прежний)")
    timeout_sec: float = Field(10.0, ge=1.0, le=120.0)
    max_retries: int = Field(3, ge=0, le=10)
    is_active: bool = True


class ProviderTestPayload(BaseModel):
    connection_id: Optional[int] = None


class ZonePayload(BaseModel):
    name: str = Field(..., min_length=3, max_length=255)
    connection_id: Optional[int] = None
    auto_sync: bool = False
    sync_interval_min: int = Field(15, ge=1, le=1440)
    is_active: bool = True


class ZoneSchedulePayload(BaseModel):
    connection_id: Optional[int] = None
    auto_sync: bool = False
    sync_interval_min: int = Field(15, ge=1, le=1440)
    is_active: bool = True


class RecordPayload(BaseModel):
    record_type: str = Field(..., description="A | AAAA | CNAME | MX | TXT | SRV | NS | CAA")
    subdomain: str = Field("@", max_length=255)
    value: str = Field(..., max_length=4096)
    ttl: int = Field(300)
    priority: Optional[int] = None
    weight: Optional[int] = None
    port: Optional[int] = None


class RoleUpdatePayload(BaseModel):
    groups: List[str] = Field(default_factory=list)


def _client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for", "")
    if xff:
        return xff.split(",")[0].strip()
    if request.client and request.client.host:
        return request.client.host
    return "127.0.0.1"


def _resolve_actor(db, user: User, request: Request) -> UserContext:
    role_repo = RoleBindingRepository(db)
    is_panel_admin = user.role == "admin"
    groups = role_repo.get_groups_for_user(user.id, default_is_admin=is_panel_admin)
    return UserContext.from_groups(
        user_id=user.id,
        username=user.username,
        groups=groups,
        is_superuser=False,
        ip_address=_client_ip(request),
    )


def _serialize_zone(z) -> Dict[str, Any]:
    return {
        "id": z.id,
        "name": z.name,
        "connection_id": z.connection_id,
        "auto_sync": z.auto_sync,
        "sync_interval_min": z.sync_interval_min,
        "is_active": z.is_active,
        "last_sync_status": z.last_sync_status,
        "next_sync_at": z.next_sync_at.isoformat() if z.next_sync_at else None,
        "records_count": len(z.records),
    }


def _serialize_report(r) -> Dict[str, Any]:
    return {
        "id": r.id,
        "zone_name": r.zone_name,
        "trigger_type": r.trigger_type,
        "status": r.status,
        "created_cnt": r.created_cnt,
        "updated_cnt": r.updated_cnt,
        "deleted_cnt": r.deleted_cnt,
        "unchanged_cnt": r.unchanged_cnt,
        "attempts": r.attempts,
        "http_status": r.http_status,
        "error_text": r.error_text,
        "duration_ms": r.duration_ms,
        "summary": r.summary,
    }


@router.get("/meta")
def get_dns_meta(request: Request, current_user: User = Depends(get_current_user)):
    """Метаданные прав пользователя, счётчик проблемных зон и непрочитанных оповещений."""
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        zone_repo = ZoneRepository(db)
        prov_repo = ProviderConfigRepository(db)
        notif_repo = NotificationRepository(db)

        zones = zone_repo.list_all()
        problem_zones = [
            {"id": z.id, "name": z.name, "status": z.last_sync_status}
            for z in zones
            if z.is_active and z.last_sync_status in (SyncStatus.SYNC_ERROR.value, SyncStatus.AUTH_ERROR.value)
        ]
        active_cfg = prov_repo.get_active()
        unread = notif_repo.list_recent(limit=50, unread_only=True)
        return {
            "username": actor.username,
            "primary_role": actor.primary_role(),
            "groups": sorted(actor.groups),
            "permissions": sorted(actor.permissions()),
            "all_groups": list(ALL_DNS_GROUPS),
            "record_types": [t.value for t in RecordType],
            "available_providers": DnsProviderFactory.available_providers(),
            "has_active_provider": active_cfg is not None and bool(active_cfg.token),
            "active_provider_type": active_cfg.provider_type if active_cfg else None,
            "active_provider_name": active_cfg.name if active_cfg else None,
            "problem_zones": problem_zones,
            "problem_zones_count": len(problem_zones),
            "unread_notifications_count": len(unread),
            "django_portal_url": "/dns-manager/",
        }
    finally:
        db.close()


@router.get("/providers")
def list_providers(request: Request, current_user: User = Depends(get_current_user)):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        audit = UserAuditService(UserAuditRepository(db))
        try:
            audit.check_permission(
                actor,
                PERM_MANAGE_PROVIDERS,
                action_type="view_providers",
                target_object="dns_provider_configs",
            )
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))
        return ProviderConfigRepository(db).list_all()
    finally:
        db.close()


@router.post("/providers")
def save_provider(
    payload: ProviderConfigPayload,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        svc = build_sqlalchemy_dns_service(db)
        if payload.provider_type.strip().lower() not in DnsProviderFactory.available_provider_names():
            raise HTTPException(status_code=422, detail=f"Неподдерживаемый провайдер: {payload.provider_type}")
        clean_token = "".join((payload.token or "").split())
        try:
            saved = svc.save_provider_config(
                actor,
                config_id=payload.id,
                name=payload.name,
                provider_type=payload.provider_type,
                token=clean_token,
                timeout_sec=payload.timeout_sec,
                max_retries=payload.max_retries,
                is_active=payload.is_active,
            )
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))

        env_synced = False
        sync_summary = None
        from app.services import domains as dsvc
        dsvc.invalidate_zones_cache()
        if saved.is_active and clean_token:
            import os

            if os.path.isfile(dsvc.REPO_ENV_PATH):
                env_key = (
                    "CLOUDFLARE_DNS_API_TOKEN"
                    if saved.provider_type == "cloudflare"
                    else "TIMEWEB_DNS_API_TOKEN"
                )
                env_synced = dsvc.update_repo_env_vars({env_key: clean_token})
                try:
                    sync_summary = dsvc.sync_system_domains_dns(db)
                except Exception as sync_err:
                    logger.warning(f"Автосинхронизация доменов после сохранения токена: {sync_err}")

        return {
            "id": saved.id,
            "name": saved.name,
            "provider_type": saved.provider_type,
            "timeout_sec": saved.timeout_sec,
            "max_retries": saved.max_retries,
            "is_active": saved.is_active,
            "env_synced": env_synced,
            "sync_summary": sync_summary,
        }
    finally:
        db.close()


@router.post("/providers/test")
def test_provider(
    payload: ProviderTestPayload,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        svc = build_sqlalchemy_dns_service(db)
        try:
            return svc.test_connection(actor, connection_id=payload.connection_id)
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))
        except DnsAuthError as aerr:
            raise HTTPException(status_code=400, detail=str(aerr))
        except DnsProviderApiError as api_err:
            raise HTTPException(status_code=502, detail=str(api_err))
    finally:
        db.close()


@router.delete("/providers/{config_id}")
def delete_provider(
    config_id: int,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        svc = build_sqlalchemy_dns_service(db)
        try:
            res = svc.delete_provider_config(actor, config_id)
            from app.services import domains as _dsvc_inv
            _dsvc_inv.invalidate_zones_cache()
            return res
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))
        except DnsZoneNotFoundError as zerr:
            raise HTTPException(status_code=404, detail=str(zerr))
        except (DnsValidationError, DnsConflictError) as verr:
            raise HTTPException(status_code=400, detail=str(verr))
    finally:
        db.close()


@router.post("/import-from-provider")
def import_zones_from_provider(
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Автоматически загружает все доменные зоны и их DNS-записи из аккаунта Timeweb в панель."""
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        svc = build_sqlalchemy_dns_service(db)
        try:
            svc.audit.check_permission(
                actor,
                PERM_MANAGE_RECORDS,
                action_type="import_zones",
                target_object="provider_zones",
            )
            provider = svc._resolve_provider()
            remote_zones = provider.zones()
            imported_zones = 0
            imported_records = 0
            active_cfg = svc.provider_repo.get_active()
            for zname in remote_zones:
                zone_ent = svc.zone_repo.get_by_name(zname)
                if zone_ent is None:
                    zone_ent = svc.zone_repo.save(
                        DnsZoneEntity(
                            name=zname,
                            connection_id=active_cfg.id if active_cfg else None,
                            auto_sync=True,
                            sync_interval_min=15,
                            last_sync_status=SyncStatus.SYNCED.value,
                        )
                    )
                    imported_zones += 1
                for rem_rec in provider.list_records(zname):
                    svc.record_repo.save_synced_record(zone_ent.id, rem_rec, SyncStatus.SYNCED.value)
                    imported_records += 1
                svc.zone_repo.mark_synced(zone_ent.id, SyncStatus.SYNCED.value)
            svc.audit.record(
                actor,
                action_type="import_zones",
                target_object=provider.name,
                is_allowed=True,
                details=f"Импортировано зон: {len(remote_zones)}, записей: {imported_records}",
            )
            from app.services import domains as _dsvc_inv
            _dsvc_inv.invalidate_zones_cache()
            return {
                "ok": True,
                "zones_total": len(remote_zones),
                "zones_new": imported_zones,
                "records_imported": imported_records,
            }
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))
        except DnsAuthError as aerr:
            raise HTTPException(status_code=400, detail=str(aerr))
        except DnsProviderApiError as api_err:
            raise HTTPException(status_code=502, detail=str(api_err))
    finally:
        db.close()


@router.get("")
def list_zones(request: Request, current_user: User = Depends(get_current_user)):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        svc = build_sqlalchemy_dns_service(db)
        try:
            zones = svc.list_zones(actor)
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))
        return [_serialize_zone(z) for z in zones]
    finally:
        db.close()


@router.post("")
def create_zone(
    payload: ZonePayload,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        name_clean = payload.name.strip().strip(".").lower()
        if "." not in name_clean or len(name_clean) < 3:
            raise HTTPException(status_code=422, detail="Укажите корректное доменное имя зоны (например, example.ru)")
        actor = _resolve_actor(db, current_user, request)
        svc = build_sqlalchemy_dns_service(db)
        try:
            zone = svc.create_or_update_zone(
                actor,
                name=name_clean,
                connection_id=payload.connection_id,
                auto_sync=payload.auto_sync,
                sync_interval_min=payload.sync_interval_min,
                is_active=payload.is_active,
            )
            from app.services import domains as _dsvc_inv
            _dsvc_inv.invalidate_zones_cache()
            return _serialize_zone(zone)
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))
    finally:
        db.close()


@router.put("/{zone_id}")
def update_zone_schedule(
    zone_id: int,
    payload: ZoneSchedulePayload,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        svc = build_sqlalchemy_dns_service(db)
        existing = svc.zone_repo.get_by_id(zone_id)
        if existing is None:
            raise HTTPException(status_code=404, detail="Доменная зона не найдена")
        try:
            svc.audit.check_permission(
                actor,
                PERM_MANAGE_SCHEDULE,
                action_type="configure_schedule",
                target_object=existing.name,
            )
            saved = svc.zone_repo.save(
                type(existing)(
                    id=existing.id,
                    name=existing.name,
                    connection_id=payload.connection_id if payload.connection_id is not None else existing.connection_id,
                    auto_sync=payload.auto_sync,
                    sync_interval_min=payload.sync_interval_min,
                    is_active=payload.is_active,
                    last_sync_status=existing.last_sync_status,
                )
            )
            svc.audit.record(
                actor,
                action_type="configure_schedule",
                target_object=saved.name,
                is_allowed=True,
                details=f"auto_sync={saved.auto_sync}, interval={saved.sync_interval_min}m",
            )
            return _serialize_zone(saved)
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))
    finally:
        db.close()


@router.delete("/{zone_id}")
def delete_zone(
    zone_id: int,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        svc = build_sqlalchemy_dns_service(db)
        existing = svc.zone_repo.get_by_id(zone_id)
        if existing is None:
            raise HTTPException(status_code=404, detail="Доменная зона не найдена")
        try:
            svc.audit.check_permission(
                actor,
                PERM_MANAGE_RECORDS,
                action_type="delete_zone",
                target_object=existing.name,
            )
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))
        svc.zone_repo.delete_by_id(zone_id)
        from app.services import domains as _dsvc_inv
        _dsvc_inv.invalidate_zones_cache()
        svc.audit.record(
            actor,
            action_type="delete_zone",
            target_object=existing.name,
            is_allowed=True,
            details="Зона удалена из локальной БД",
        )
        return {"ok": True}
    finally:
        db.close()


@router.post("/{zone_id}/sync")
def sync_zone(
    zone_id: int,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        svc = build_sqlalchemy_dns_service(db)
        try:
            report = svc.sync_zone(actor, zone_id, trigger_type=TriggerType.MANUAL.value)
            zone_after = svc.zone_repo.get_by_id(zone_id)
            out = _serialize_report(report)
            out["next_sync_at"] = (
                zone_after.next_sync_at.isoformat()
                if zone_after and zone_after.next_sync_at
                else None
            )
            return out
        except DnsZoneNotFoundError as zerr:
            raise HTTPException(status_code=404, detail=str(zerr))
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))
    finally:
        db.close()


@router.get("/{zone_id}/records")
def list_zone_records(
    zone_id: int,
    request: Request,
    rtype: Optional[str] = Query(None),
    q: Optional[str] = Query(None),
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        svc = build_sqlalchemy_dns_service(db)
        try:
            svc.list_zones(actor)
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))
        zone = svc.zone_repo.get_by_id(zone_id)
        if zone is None:
            raise HTTPException(status_code=404, detail="Доменная зона не найдена")
        rows = RecordRepository(db).list_rows_by_zone(zone_id)
        if rtype:
            rt = rtype.strip().upper()
            rows = [r for r in rows if r["type"] == rt]
        if q:
            ql = q.strip().lower()
            rows = [r for r in rows if ql in r["fqdn"].lower() or ql in r["value"].lower()]
        return rows
    finally:
        db.close()


@router.post("/{zone_id}/records")
def create_zone_record(
    zone_id: int,
    payload: RecordPayload,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        svc = build_sqlalchemy_dns_service(db)
        zone = svc.zone_repo.get_by_id(zone_id)
        if zone is None:
            raise HTTPException(status_code=404, detail="Доменная зона не найдена")
        try:
            svc.audit.check_permission(
                actor,
                PERM_MANAGE_RECORDS,
                action_type="create_record",
                target_object=f"{zone.name}:{payload.subdomain}:{payload.record_type}",
            )
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))

        rec, field_errors = validate_record_payload(
            payload.model_dump(),
            zone_name=zone.name,
            existing_records=zone.records,
        )
        if field_errors or rec is None:
            first_field = next(iter(field_errors))
            first_msg = field_errors[first_field][0]
            return JSONResponse(
                status_code=422,
                content={
                    "detail": first_msg,
                    "field": first_field,
                    "field_errors": field_errors,
                },
            )

        try:
            res = svc.save_record(actor, zone_id, rec)
            return {
                "status": "synced",
                "message": res.message,
                "attempts": res.attempts,
                "changed": res.changed,
                "record": res.new_state,
            }
        except (DnsValidationError, DnsConflictError) as derr:
            field_name = getattr(derr, "field", "subdomain")
            return JSONResponse(
                status_code=422,
                content={"detail": str(derr), "field": field_name, "field_errors": {field_name: [str(derr)]}},
            )
        except DnsAuthError as aerr:
            return {
                "status": "auth_error",
                "warning": True,
                "attempts": aerr.attempts,
                "message": f"{aerr}. Запись сохранена в PostgreSQL со статусом ошибки токена.",
            }
        except DnsProviderApiError as api_err:
            return {
                "status": "pending",
                "warning": True,
                "attempts": api_err.attempts,
                "message": (
                    f"{api_err} (попыток: {api_err.attempts}). "
                    f"Запись сохранена в PostgreSQL со статусом ожидания повторной отправки."
                ),
            }
    finally:
        db.close()


@router.put("/{zone_id}/records/{record_id}")
def update_zone_record(
    zone_id: int,
    record_id: int,
    payload: RecordPayload,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        svc = build_sqlalchemy_dns_service(db)
        zone = svc.zone_repo.get_by_id(zone_id)
        existing_rec = svc.record_repo.get_by_id(record_id)
        if zone is None or existing_rec is None:
            raise HTTPException(status_code=404, detail="Запись или доменная зона не найдена")
        try:
            svc.audit.check_permission(
                actor,
                PERM_MANAGE_RECORDS,
                action_type="update_record",
                target_object=f"{zone.name}:{payload.subdomain}:{payload.record_type}",
            )
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))

        rec, field_errors = validate_record_payload(
            payload.model_dump(),
            zone_name=zone.name,
            existing_records=zone.records,
            ignore_local_id=record_id,
            ignore_remote_id=existing_rec.remote_id,
        )
        if field_errors or rec is None:
            first_field = next(iter(field_errors))
            first_msg = field_errors[first_field][0]
            return JSONResponse(
                status_code=422,
                content={"detail": first_msg, "field": first_field, "field_errors": field_errors},
            )

        try:
            res = svc.save_record(actor, zone_id, rec, record_id=record_id)
            return {
                "status": "synced",
                "message": res.message,
                "attempts": res.attempts,
                "changed": res.changed,
                "record": res.new_state,
            }
        except DnsAuthError as aerr:
            return {
                "status": "auth_error",
                "warning": True,
                "attempts": aerr.attempts,
                "message": f"{aerr}. Изменение сохранено локально в PostgreSQL.",
            }
        except DnsProviderApiError as api_err:
            return {
                "status": "pending",
                "warning": True,
                "attempts": api_err.attempts,
                "message": f"{api_err} (попыток: {api_err.attempts}). Изменение сохранено локально.",
            }
    finally:
        db.close()


@router.delete("/{zone_id}/records/{record_id}")
def delete_zone_record(
    zone_id: int,
    record_id: int,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        svc = build_sqlalchemy_dns_service(db)
        try:
            res = svc.delete_record(actor, zone_id, record_id)
            return {"ok": True, "message": res.message, "attempts": res.attempts}
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))
        except DnsZoneNotFoundError as zerr:
            raise HTTPException(status_code=404, detail=str(zerr))
        except DnsProviderApiError as api_err:
            raise HTTPException(status_code=400, detail=str(api_err))
    finally:
        db.close()


@router.get("/logs")
def get_dns_logs(
    request: Request,
    limit: int = Query(100, ge=1, le=500),
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        svc = build_sqlalchemy_dns_service(db)
        try:
            data = svc.list_logs(actor, limit=limit)
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))
        if not actor.has_perm(PERM_MANAGE_ROLES):
            data["audit_logs"] = []
        return data
    finally:
        db.close()


@router.get("/sync-results/{result_id}")
def get_sync_result_detail(
    result_id: int,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        svc = build_sqlalchemy_dns_service(db)
        try:
            svc.list_logs(actor, limit=1)
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))
        row = SyncResultRepository(db).get_by_id(result_id)
        if row is None:
            raise HTTPException(status_code=404, detail="Отчёт синхронизации не найден")
        return row
    finally:
        db.close()


@router.get("/notifications")
def list_notifications(
    request: Request,
    unread_only: bool = Query(False),
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        svc = build_sqlalchemy_dns_service(db)
        try:
            svc.list_zones(actor)
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))
        return NotificationRepository(db).list_recent(limit=50, unread_only=unread_only)
    finally:
        db.close()


@router.post("/notifications/{notification_id}/read")
def mark_notification_read(
    notification_id: int,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        NotificationRepository(db).mark_read(notification_id)
        return {"ok": True}
    finally:
        db.close()


@router.post("/notifications/read-all")
def mark_all_notifications_read(current_user: User = Depends(get_current_user)):
    db = SessionLocal()
    try:
        cnt = NotificationRepository(db).mark_all_read()
        return {"ok": True, "marked": cnt}
    finally:
        db.close()


@router.get("/roles")
def list_user_dns_roles(request: Request, current_user: User = Depends(get_current_user)):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        audit = UserAuditService(UserAuditRepository(db))
        try:
            audit.check_permission(
                actor,
                PERM_MANAGE_ROLES,
                action_type="view_roles",
                target_object="dns_user_role_bindings",
            )
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))

        role_repo = RoleBindingRepository(db)
        users = db.query(User).order_by(User.id.asc()).all()
        return [
            {
                "user_id": u.id,
                "username": u.username,
                "panel_role": u.role,
                "is_locked": (u.role == "admin"),
                "groups": role_repo.get_groups_for_user(u.id, default_is_admin=(u.role == "admin")),
            }
            for u in users
        ]
    finally:
        db.close()


@router.put("/roles/{target_user_id}")
def update_user_dns_roles(
    target_user_id: int,
    payload: RoleUpdatePayload,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        actor = _resolve_actor(db, current_user, request)
        audit = UserAuditService(UserAuditRepository(db))
        try:
            audit.check_permission(
                actor,
                PERM_MANAGE_ROLES,
                action_type="update_roles",
                target_object=f"user:{target_user_id}",
            )
        except DnsPermissionError as perr:
            raise HTTPException(status_code=403, detail=str(perr))

        target_user = db.query(User).filter(User.id == target_user_id).first()
        if not target_user:
            raise HTTPException(status_code=404, detail="Пользователь не найден")

        if target_user.role == "admin":
            audit.record(
                actor,
                action_type="update_roles",
                target_object=target_user.username,
                is_allowed=False,
                details="Попытка изменения ролевых групп администратора панели отклонена",
            )
            raise HTTPException(
                status_code=400,
                detail="Ролевые группы администратора панели защищены от изменения",
            )

        invalid = [g for g in payload.groups if g not in ALL_DNS_GROUPS]
        if invalid:
            raise HTTPException(status_code=422, detail=f"Неизвестные группы: {invalid}")

        saved_groups = RoleBindingRepository(db).set_groups_for_user(
            target_user.id,
            target_user.username,
            payload.groups,
        )
        audit.record(
            actor,
            action_type="update_roles",
            target_object=target_user.username,
            is_allowed=True,
            details=f"Назначены группы: {', '.join(saved_groups) or 'нет'}",
        )
        return {"user_id": target_user.id, "username": target_user.username, "groups": saved_groups}
    finally:
        db.close()
