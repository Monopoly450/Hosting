"""REST API модуля техподдержки и контроля SLA (HelpDesk) для ByteBurners Hosting.

Реализует единый контракт данных с TypeScript-модулем `frontend/helpdesk-ts`:
- ролевая изоляция (`student` видит только собственные обращения и не видит внутренних заметок `is_internal`);
- строгий конечный автомат переходов статусов (State Machine);
- автоматическая пауза и возобновление таймера SLA при ожидании ответа клиента (`waiting_customer`);
- подгрузка реальных ресурсов аккаунта (ВМ, БД, S3-бакеты, домены, квота).
"""
from __future__ import annotations

import datetime
import json
import re
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Response, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from sqlalchemy import or_, text
from app.core.auth import get_current_user
from app.core.rbac import visible_project_ids
from app.db import SessionLocal
from app.models.models import (
    AppDeployment,
    Cluster,
    Domain,
    ExternalAgentNode,
    HelpDeskMessage,
    HelpDeskTicket,
    User,
    UserBucket,
    UserDatabase,
    UserMailbox,
    UserVolume,
    VMTask,
)

router = APIRouter()

VALID_CATEGORIES = {
    "vm_compute",
    "network_dns_tls",
    "database_storage",
    "quota_billing",
    "deployment_ci",
    "security_access",
}
VALID_PRIORITIES = {"low", "normal", "high", "critical"}
TERMINAL_STATUSES = {"closed", "cancelled"}
MIN_RESOLUTION_LENGTH = 15

STATUS_LABELS = {
    "new": "Новое",
    "in_progress": "В работе",
    "waiting_customer": "Ожидает клиента",
    "resolved": "Решено",
    "closed": "Закрыто",
    "cancelled": "Отменено",
}

# Допустимые переходы: (from_status, to_status) -> набор разрешённых ролей
TRANSITION_ROLES = {
    ("new", "in_progress"): {"admin"},
    ("new", "waiting_customer"): {"admin"},
    ("new", "cancelled"): {"student", "admin"},
    ("in_progress", "waiting_customer"): {"admin"},
    ("in_progress", "resolved"): {"admin"},
    ("in_progress", "cancelled"): {"student", "admin"},
    ("waiting_customer", "in_progress"): {"student", "admin"},
    ("waiting_customer", "resolved"): {"admin"},
    ("waiting_customer", "cancelled"): {"student", "admin"},
    ("resolved", "closed"): {"student", "admin"},
    ("resolved", "in_progress"): {"student", "admin"},
}


class CreateTicketRequest(BaseModel):
    title: str = Field(..., description="Тема обращения")
    description: str = Field(..., description="Подробное описание")
    category: str = Field("vm_compute")
    priority: str = Field("normal")
    resource: Dict[str, Any] = Field(default_factory=lambda: {"kind": "general", "id": "general", "name": "Общий вопрос"})
    tagsRaw: str = Field("")
    preferredAssignee: Optional[str] = Field(None, description="Логин выбранного преподавателя/админа (пусто — автовыбор наименее загруженного)")


class AddMessageRequest(BaseModel):
    body: str
    isInternal: bool = False


class ChangeStatusRequest(BaseModel):
    nextStatus: str
    resolutionSummary: Optional[str] = None
    satisfactionRating: Optional[int] = None
    comment: Optional[str] = None


class UpdateTriageRequest(BaseModel):
    priority: str
    assigneeUsername: Optional[str] = None


class UpdateResourceRequest(BaseModel):
    resource: Dict[str, Any]


class SendLiveChatMessageRequest(BaseModel):
    body: str
    threadId: Optional[str] = None
    preferredAssignee: Optional[str] = None


class AssignLiveChatRequest(BaseModel):
    assigneeUsername: Optional[str] = None


def _iso_utc(dt: Optional[datetime.datetime]) -> Optional[str]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    return dt.astimezone(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def _validation_response(errors: List[Dict[str, str]], status_code: int = 422) -> JSONResponse:
    first_msg = errors[0]["message"] if errors else "Ошибка валидации данных."
    return JSONResponse(
        status_code=status_code,
        content={
            "detail": first_msg,
            "field_errors": errors,
        },
    )


def _effective_role(user: User) -> str:
    return "admin" if user.role in ("admin", "teacher") else "student"


def _list_specialists_with_load(db) -> List[Dict[str, Any]]:
    """Возвращает всех специалистов поддержки (основного админа и преподавателей)
    с подсчётом текущего числа активных и общего числа назначенных заявок."""
    staff_users = (
        db.query(User)
        .filter(User.role.in_(["admin", "teacher"]))
        .order_by(User.id.asc())
        .all()
    )
    ticket_rows = db.query(
        HelpDeskTicket.assignee_username,
        HelpDeskTicket.status,
        HelpDeskTicket.category,
    ).all()

    active_counts: Dict[str, int] = {}
    total_counts: Dict[str, int] = {}
    for assignee_uname, st, cat in ticket_rows:
        if not assignee_uname:
            continue
        total_counts[assignee_uname] = total_counts.get(assignee_uname, 0) + 1
        if cat == "live_chat":
            if st == "new":
                active_counts[assignee_uname] = active_counts.get(assignee_uname, 0) + 1
        elif st not in TERMINAL_STATUSES:
            active_counts[assignee_uname] = active_counts.get(assignee_uname, 0) + 1

    specialists: List[Dict[str, Any]] = []
    for u in staff_users:
        is_main_admin = u.username == "admin"
        role_label = "Основной администратор" if is_main_admin else "Преподаватель"
        specialists.append({
            "username": u.username,
            "displayName": f"{u.username} ({role_label})",
            "roleLabel": role_label,
            "activeTicketsCount": active_counts.get(u.username, 0),
            "totalTicketsCount": total_counts.get(u.username, 0),
        })

    specialists.sort(key=lambda s: (0 if s["username"] == "admin" else 1, s["username"]))
    return specialists


def _pick_specialist_username(
    specialists: List[Dict[str, Any]],
    preferred_username: Optional[str],
) -> Optional[str]:
    """Выбирает указанного пользователем специалиста, либо специалиста с наименьшим числом заявок."""
    if not specialists:
        return None
    pref = (preferred_username or "").strip()
    if pref:
        for spec in specialists:
            if spec["username"] == pref:
                return spec["username"]

    least_loaded = min(
        specialists,
        key=lambda s: (
            s["activeTicketsCount"],
            s["totalTicketsCount"],
            0 if s["username"] == "admin" else 1,
            s["username"],
        ),
    )
    return least_loaded["username"]


def _parse_tags(raw: str) -> tuple[List[str], Optional[str]]:
    trimmed = (raw or "").strip()
    if not trimmed:
        return [], None
    parts = [
        p.strip().lower().lstrip("#")
        for p in re.split(r"[,;]+", trimmed)
        if p.strip().lstrip("#")
    ]
    unique: List[str] = []
    for p in parts:
        if p not in unique:
            unique.append(p)
    if len(unique) > 6:
        return [], "Можно указать не более 6 тегов для одного обращения."
    for tag in unique:
        if len(tag) < 2 or len(tag) > 24 or not re.match(r"^[a-zа-яё0-9._-]+$", tag, re.IGNORECASE):
            return [], f"Некорректный тег «{tag}»: допустимы буквы, цифры, дефис и точка (2–24 символа)."
    return unique, None


def _serialize_ticket(db, ticket: HelpDeskTicket, viewer_role: str) -> Dict[str, Any]:
    msg_query = db.query(HelpDeskMessage).filter(HelpDeskMessage.ticket_id == ticket.id)
    if viewer_role != "admin":
        msg_query = msg_query.filter(HelpDeskMessage.is_internal.is_(False))
    messages = msg_query.order_by(HelpDeskMessage.id.asc()).all()

    try:
        resource = json.loads(ticket.resource_json or "{}")
    except Exception:
        resource = {"kind": "general", "id": "general", "name": "Общий вопрос"}
    if not isinstance(resource, dict) or "kind" not in resource or "name" not in resource:
        resource = {"kind": "general", "id": "general", "name": "Общий вопрос"}

    try:
        tags = json.loads(ticket.tags_json or "[]")
        if not isinstance(tags, list):
            tags = []
    except Exception:
        tags = []

    try:
        history = json.loads(ticket.history_json or "[]")
        if not isinstance(history, list):
            history = []
    except Exception:
        history = []

    return {
        "id": str(ticket.id),
        "code": ticket.code,
        "title": ticket.title,
        "description": ticket.description,
        "category": ticket.category,
        "priority": ticket.priority,
        "status": ticket.status,
        "authorUsername": ticket.author_username,
        "assigneeUsername": ticket.assignee_username,
        "resource": resource,
        "tags": tags,
        "resolutionSummary": ticket.resolution_summary,
        "satisfactionRating": ticket.satisfaction_rating,
        "createdAt": _iso_utc(ticket.created_at),
        "updatedAt": _iso_utc(ticket.updated_at),
        "firstRespondedAt": _iso_utc(ticket.first_responded_at),
        "resolvedAt": _iso_utc(ticket.resolved_at),
        "closedAt": _iso_utc(ticket.closed_at),
        "slaPausedTotalMs": int(ticket.sla_paused_total_ms or 0),
        "slaPausedAt": _iso_utc(ticket.sla_paused_at),
        "messages": [
            {
                "id": str(m.id),
                "authorUsername": m.author_username,
                "authorRole": "admin" if m.author_role == "admin" else "student",
                "body": m.body,
                "isInternal": bool(m.is_internal),
                "createdAt": _iso_utc(m.created_at),
                **(({"systemEvent": m.system_event}) if m.system_event else {}),
            }
            for m in messages
        ],
        "history": history,
    }


def _serialize_live_chat(db, ticket: HelpDeskTicket) -> Dict[str, Any]:
    messages = (
        db.query(HelpDeskMessage)
        .filter(HelpDeskMessage.ticket_id == ticket.id, HelpDeskMessage.is_internal.is_(False))
        .order_by(HelpDeskMessage.id.asc())
        .all()
    )
    awaiting_support = bool(messages and messages[-1].author_role != "admin")
    return {
        "id": str(ticket.id),
        "studentUsername": ticket.author_username,
        "assigneeUsername": ticket.assignee_username,
        "awaitingSupport": awaiting_support,
        "createdAt": _iso_utc(ticket.created_at),
        "updatedAt": _iso_utc(ticket.updated_at),
        "messages": [
            {
                "id": str(m.id),
                "authorUsername": m.author_username,
                "authorRole": "admin" if m.author_role == "admin" else "student",
                "body": m.body,
                "createdAt": _iso_utc(m.created_at),
            }
            for m in messages
        ],
    }


def _update_sla_pause_fields(ticket: HelpDeskTicket, next_status: str, now_dt: datetime.datetime) -> None:
    total_ms = int(ticket.sla_paused_total_ms or 0)
    if ticket.status == "waiting_customer" and next_status != "waiting_customer" and ticket.sla_paused_at:
        delta_ms = int((now_dt - ticket.sla_paused_at).total_seconds() * 1000)
        if delta_ms > 0:
            total_ms += delta_ms

    # При переоткрытии тикета из «Решено» (`resolved` -> `in_progress`) время,
    # пока решение ожидало подтверждения клиента, не штрафует SLA специалиста
    if ticket.status == "resolved" and next_status == "in_progress" and ticket.resolved_at:
        delta_resolved_ms = int((now_dt - ticket.resolved_at).total_seconds() * 1000)
        if delta_resolved_ms > 0:
            total_ms += delta_resolved_ms

    ticket.sla_paused_total_ms = total_ms
    if ticket.status != "waiting_customer" and next_status == "waiting_customer":
        ticket.sla_paused_at = now_dt
    elif next_status != "waiting_customer":
        ticket.sla_paused_at = None


def _get_accessible_ticket(db, ticket_id: str, user: User) -> HelpDeskTicket:
    if not str(ticket_id).isdigit():
        raise HTTPException(status_code=404, detail="Обращение не найдено")
    ticket = db.query(HelpDeskTicket).filter(HelpDeskTicket.id == int(ticket_id)).first()
    if not ticket:
        raise HTTPException(status_code=404, detail="Обращение не найдено")
    if _effective_role(user) != "admin" and ticket.author_username != user.username:
        raise HTTPException(status_code=403, detail="Нет доступа к чужому обращению")
    return ticket


@router.get("/resources")
def list_available_resources(current_user: User = Depends(get_current_user)):
    """Возвращает все реальные сервисы пользователя (включая ресурсы его проектов),
    сортируя запущенные/активные сервисы наверх списка."""
    db = SessionLocal()
    try:
        is_admin = _effective_role(current_user) == "admin"
        proj_ids = [] if is_admin else visible_project_ids(db, current_user)
        resources: List[Dict[str, Any]] = []

        def _owner_or_proj(model_cls):
            if is_admin:
                return db.query(model_cls)
            if hasattr(model_cls, "project_id") and proj_ids:
                return db.query(model_cls).filter(
                    or_(
                        model_cls.owner_id == current_user.id,
                        model_cls.project_id.in_(proj_ids),
                    )
                )
            return db.query(model_cls).filter(model_cls.owner_id == current_user.id)

        # Карта id ВМ -> имя ВМ для отображения связей БД и сетевых дисков
        all_user_vms = _owner_or_proj(VMTask).order_by(VMTask.id.desc()).limit(60).all()
        vm_name_by_id = {v.id: v.name for v in all_user_vms}

        # 1. Виртуальные машины (сначала Running)
        sorted_vms = sorted(
            all_user_vms,
            key=lambda v: (0 if (v.status or "").lower() == "running" else 1, -(v.id or 0)),
        )
        for vm in sorted_vms:
            resources.append({
                "kind": "vm",
                "id": f"vm-{vm.id}",
                "rawId": vm.id,
                "name": vm.name,
                "osName": vm.os_type or "Linux",
                "vcpus": vm.cpu_cores or 1,
                "ramMb": int((vm.memory_gb or 1) * 1024),
                "vmStatus": vm.status or "Running",
                **({"ipAddress": vm.static_ip} if getattr(vm, "static_ip", None) else {}),
            })

        # 2. Деплои приложений и сервисы из Маркетплейса
        deps = _owner_or_proj(AppDeployment).order_by(AppDeployment.id.desc()).limit(40).all()
        for dep in sorted(deps, key=lambda d: (0 if (d.status or "").lower() == "running" else 1, -(d.id or 0))):
            resources.append({
                "kind": "deployment",
                "id": f"dep-{dep.id}",
                "rawId": dep.id,
                "name": dep.name,
                "stack": dep.stack or "compose",
                "appPort": dep.app_port or 3000,
                "deployStatus": dep.status or "Running",
                **({"vmName": dep.vm_name} if dep.vm_name else {}),
            })

        # 3. Управляемые базы данных (PostgreSQL / MySQL)
        for udb in _owner_or_proj(UserDatabase).order_by(UserDatabase.id.desc()).limit(40).all():
            engine = "postgresql" if (udb.db_type or "").startswith("postgres") else "mysql"
            bound_vm = vm_name_by_id.get(udb.associated_vm_id) if udb.associated_vm_id else None
            resources.append({
                "kind": "database",
                "id": f"db-{udb.id}",
                "rawId": udb.id,
                "name": udb.db_name,
                "engine": engine,
                "dbStatus": udb.status or "Active",
                **({"boundVmName": bound_vm} if bound_vm else {}),
            })

        # 4. S3-бакеты
        b_q = _owner_or_proj(UserBucket).filter(UserBucket.purpose == "user")
        for bucket in b_q.order_by(UserBucket.id.desc()).limit(40).all():
            resources.append({
                "kind": "s3",
                "id": f"s3-{bucket.id}",
                "rawId": bucket.id,
                "name": bucket.bucket_name,
            })

        # 5. Сетевые LVM-диски
        vol_q = db.query(UserVolume) if is_admin else db.query(UserVolume).filter(UserVolume.owner_id == current_user.id)
        for vol in vol_q.order_by(UserVolume.id.desc()).limit(40).all():
            att_vm = vm_name_by_id.get(vol.attached_vm_id) if vol.attached_vm_id else None
            resources.append({
                "kind": "volume",
                "id": f"vol-{vol.id}",
                "rawId": vol.id,
                "name": vol.name,
                "sizeGb": vol.size_gb or 10,
                "volumeStatus": vol.status or "Available",
                **({"attachedVmName": att_vm} if att_vm else {}),
            })

        # 6. Кластеры ВМ
        cl_q = db.query(Cluster) if is_admin else db.query(Cluster).filter(Cluster.owner_id == current_user.id)
        for cl in cl_q.order_by(Cluster.id.desc()).limit(30).all():
            resources.append({
                "kind": "cluster",
                "id": f"cluster-{cl.id}",
                "rawId": cl.id,
                "name": cl.name,
                "clusterStatus": cl.status or "Active",
            })

        # 7. Домены и TLS
        d_q = db.query(Domain) if is_admin else db.query(Domain).filter(Domain.owner_id == current_user.id)
        for dom in d_q.order_by(Domain.id.desc()).limit(40).all():
            tls_st = "active" if dom.ssl_ok else ("error" if dom.ssl_status == "error" else "pending")
            resources.append({
                "kind": "domain",
                "id": f"dom-{dom.id}",
                "rawId": dom.id,
                "name": dom.domain,
                "tlsStatus": tls_st,
                "targetPort": dom.target_port,
            })

        # 8. Почтовые ящики
        m_q = db.query(UserMailbox) if is_admin else db.query(UserMailbox).filter(UserMailbox.owner_id == current_user.id)
        for mb in m_q.order_by(UserMailbox.id.desc()).limit(30).all():
            resources.append({
                "kind": "mail",
                "id": f"mail-{mb.id}",
                "rawId": mb.id,
                "name": mb.email,
                "quotaMb": mb.quota_mb or 500,
            })

        # 9. Подключённые внешние серверы (агенты)
        ext_q = db.query(ExternalAgentNode) if is_admin else db.query(ExternalAgentNode).filter(ExternalAgentNode.owner_id == current_user.id)
        for node in ext_q.order_by(ExternalAgentNode.id.desc()).limit(30).all():
            resources.append({
                "kind": "external_server",
                "id": f"ext-{node.id}",
                "rawId": node.id,
                "name": node.display_name or node.hostname,
                **({"ipAddress": node.ip_address} if node.ip_address else {}),
                "nodeStatus": node.status or "Online",
            })

        # 10. Квота аккаунта и общий вопрос
        resources.append({
            "kind": "quota",
            "id": "quota-account",
            "name": f"текущий лимит {current_user.max_vcpus} vCPU / {round((current_user.max_ram_mb or 4096) / 1024)} ГБ RAM",
            "requestedDelta": "+4 vCPU, +8 ГБ RAM",
        })
        resources.append({
            "kind": "general",
            "id": "general",
            "name": "Общий вопрос по панели ByteBurners",
        })

        return {
            "resources": resources,
            "specialists": _list_specialists_with_load(db),
        }
    finally:
        db.close()


@router.get("/health")
def helpdesk_db_health(current_user: User = Depends(get_current_user)):
    """Проверяет живое подключение модуля HelpDesk к системной БД PostgreSQL."""
    db = SessionLocal()
    try:
        db.execute(text("SELECT 1"))
        total_tickets = db.query(HelpDeskTicket).filter(HelpDeskTicket.category != "live_chat").count()
        total_chats = db.query(HelpDeskTicket).filter(HelpDeskTicket.category == "live_chat").count()
        total_messages = db.query(HelpDeskMessage).count()
        dialect = db.bind.dialect.name if db.bind is not None else "unknown"
        return {
            "connected": True,
            "dialect": dialect,
            "ticketsCount": total_tickets,
            "chatsCount": total_chats,
            "messagesCount": total_messages,
        }
    finally:
        db.close()


@router.get("/tickets")
def list_tickets(response: Response, current_user: User = Depends(get_current_user)):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    db = SessionLocal()
    try:
        role = _effective_role(current_user)
        q = db.query(HelpDeskTicket).filter(HelpDeskTicket.category != "live_chat")
        if role != "admin":
            q = q.filter(HelpDeskTicket.author_username == current_user.username)
        rows = q.order_by(HelpDeskTicket.id.desc()).all()
        dialect = db.bind.dialect.name if db.bind is not None else "postgresql"
        return {
            "storage": dialect,
            "connected": True,
            "tickets": [_serialize_ticket(db, t, role) for t in rows],
        }
    finally:
        db.close()


@router.post("/tickets", status_code=status.HTTP_201_CREATED)
def create_ticket(req: CreateTicketRequest, current_user: User = Depends(get_current_user)):
    db = SessionLocal()
    try:
        role = _effective_role(current_user)
        if role == "admin":
            raise HTTPException(
                status_code=403,
                detail="Администратор обрабатывает обращения пользователей и не создаёт клиентские тикеты.",
            )
        errors: List[Dict[str, str]] = []

        title = re.sub(r"\s+", " ", (req.title or "").strip())
        description = (req.description or "").strip()

        if len(title) < 6:
            errors.append({"field": "title", "message": "Тема обращения слишком короткая (минимум 6 символов)."})
        elif len(title) > 120:
            errors.append({"field": "title", "message": "Тема обращения не должна превышать 120 символов."})

        if len(description) < 15:
            errors.append({"field": "description", "message": "Опишите симптомы или запрос подробнее (минимум 15 символов)."})
        elif len(description) > 4000:
            errors.append({"field": "description", "message": "Описание не должно превышать 4000 символов."})

        if req.category not in VALID_CATEGORIES:
            errors.append({"field": "category", "message": "Недопустимая категория обращения."})

        if req.priority not in VALID_PRIORITIES:
            errors.append({"field": "priority", "message": "Недопустимый приоритет обращения."})

        if role == "student" and req.category == "quota_billing" and req.priority == "critical":
            errors.append({
                "field": "priority",
                "message": "Запросы по квотам и тарифам не могут создаваться с приоритетом «Критический».",
            })

        resource = req.resource if isinstance(req.resource, dict) else {}
        res_kind = str(resource.get("kind") or "general")
        res_name = str(resource.get("name") or "Общий вопрос").strip() or "Общий вопрос"
        if res_kind == "quota" and len(str(resource.get("requestedDelta") or "").strip()) < 3:
            errors.append({
                "field": "resource",
                "message": "Для запроса на расширение квоты укажите желаемый объём (например: «+4 vCPU, +8 ГБ RAM»).",
            })

        tags, tag_err = _parse_tags(req.tagsRaw)
        if tag_err:
            errors.append({"field": "tags", "message": tag_err})

        # Защита от дублирования открытого тикета по тому же ресурсу и теме
        if res_kind != "general" and not errors:
            open_same = (
                db.query(HelpDeskTicket)
                .filter(
                    HelpDeskTicket.author_username == current_user.username,
                    HelpDeskTicket.category == req.category,
                    HelpDeskTicket.status.in_(["new", "in_progress", "waiting_customer"]),
                )
                .all()
            )
            for existing in open_same:
                try:
                    ex_res = json.loads(existing.resource_json or "{}")
                except Exception:
                    ex_res = {}
                if (
                    ex_res.get("kind") == res_kind
                    and str(ex_res.get("name", "")).lower() == res_name.lower()
                    and existing.title.lower() == title.lower()
                ):
                    errors.append({
                        "field": "title",
                        "message": f"У вас уже открыто идентичное обращение {existing.code} по ресурсу «{res_name}».",
                    })
                    break

        if errors:
            return _validation_response(errors)

        now_dt = datetime.datetime.utcnow()
        last_row = db.query(HelpDeskTicket).order_by(HelpDeskTicket.id.desc()).first()
        next_num = 1001 + (last_row.id if last_row else 0)
        code = f"HD-{next_num}"

        normalized_resource = {
            **resource,
            "kind": res_kind,
            "id": str(resource.get("id") or res_kind),
            "name": res_name,
        }

        specialists = _list_specialists_with_load(db)
        assigned_specialist = _pick_specialist_username(specialists, req.preferredAssignee)

        ticket = HelpDeskTicket(
            code=code,
            title=title,
            description=description,
            category=req.category,
            priority=req.priority,
            status="new",
            author_id=current_user.id if getattr(current_user, "id", None) else None,
            author_username=current_user.username,
            assignee_username=assigned_specialist,
            resource_json=json.dumps(normalized_resource, ensure_ascii=False),
            tags_json=json.dumps(tags, ensure_ascii=False),
            history_json="[]",
            sla_paused_total_ms=0,
            created_at=now_dt,
            updated_at=now_dt,
        )
        db.add(ticket)
        db.commit()
        db.refresh(ticket)
        return _serialize_ticket(db, ticket, role)
    finally:
        db.close()


@router.post("/tickets/{ticket_id}/messages")
def add_ticket_message(
    ticket_id: str,
    req: AddMessageRequest,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        role = _effective_role(current_user)
        ticket = _get_accessible_ticket(db, ticket_id, current_user)
        body = (req.body or "").strip()

        errors: List[Dict[str, str]] = []
        if ticket.status in TERMINAL_STATUSES:
            errors.append({
                "field": "messageBody",
                "message": f"Обращение находится в финальном статусе «{STATUS_LABELS.get(ticket.status, ticket.status)}» — переписка закрыта.",
            })
        if req.isInternal and role != "admin":
            errors.append({
                "field": "messageBody",
                "message": "Внутренние инженерные заметки доступны только администраторам поддержки.",
            })
        if len(body) < 2:
            errors.append({"field": "messageBody", "message": "Текст сообщения не может быть пустым (минимум 2 символа)."})
        elif len(body) > 3000:
            errors.append({"field": "messageBody", "message": "Сообщение слишком длинное (максимум 3000 символов)."})

        if errors:
            return _validation_response(errors)

        now_dt = datetime.datetime.utcnow()
        is_internal = bool(req.isInternal) if role == "admin" else False

        msg = HelpDeskMessage(
            ticket_id=ticket.id,
            author_username=current_user.username,
            author_role=role,
            body=body,
            is_internal=is_internal,
            created_at=now_dt,
        )
        db.add(msg)

        if role == "admin" and not is_internal and ticket.first_responded_at is None:
            ticket.first_responded_at = now_dt
        if role == "admin" and not ticket.assignee_username:
            ticket.assignee_username = current_user.username

        # Если клиент отвечает на запрос в статусе `waiting_customer`, возобновляем таймер SLA и возвращаем в `in_progress`
        if role == "student" and ticket.status == "waiting_customer" and not is_internal:
            _update_sla_pause_fields(ticket, "in_progress", now_dt)
            try:
                history = json.loads(ticket.history_json or "[]")
            except Exception:
                history = []
            history.append({
                "fromStatus": "waiting_customer",
                "toStatus": "in_progress",
                "changedBy": current_user.username,
                "actorRole": role,
                "changedAt": _iso_utc(now_dt),
                "note": "Клиент предоставил ответ — таймер SLA возобновлён автоматически",
            })
            ticket.history_json = json.dumps(history, ensure_ascii=False)
            ticket.status = "in_progress"

        ticket.updated_at = now_dt
        db.commit()
        db.refresh(ticket)
        return _serialize_ticket(db, ticket, role)
    finally:
        db.close()


@router.patch("/tickets/{ticket_id}/status")
def change_ticket_status(
    ticket_id: str,
    req: ChangeStatusRequest,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        role = _effective_role(current_user)
        ticket = _get_accessible_ticket(db, ticket_id, current_user)
        next_status = (req.nextStatus or "").strip()

        if ticket.status == next_status:
            return _validation_response([{
                "field": "status",
                "message": f"Обращение уже находится в статусе «{STATUS_LABELS.get(ticket.status, ticket.status)}».",
            }])

        allowed_roles = TRANSITION_ROLES.get((ticket.status, next_status))
        if allowed_roles is None:
            return _validation_response([{
                "field": "status",
                "message": f"Переход «{STATUS_LABELS.get(ticket.status, ticket.status)}» → «{STATUS_LABELS.get(next_status, next_status)}» запрещён правилами жизненного цикла.",
            }])

        if role not in allowed_roles:
            raise HTTPException(
                status_code=403,
                detail=f"Роль «{role}» не имеет прав на переход в статус «{STATUS_LABELS.get(next_status, next_status)}».",
            )

        errors: List[Dict[str, str]] = []
        resolution_candidate = (req.resolutionSummary if req.resolutionSummary is not None else (ticket.resolution_summary or "")).strip()

        if next_status == "resolved" and len(resolution_candidate) < MIN_RESOLUTION_LENGTH:
            errors.append({
                "field": "resolutionSummary",
                "message": f"Для перевода в «Решено» необходимо описать принятое решение (минимум {MIN_RESOLUTION_LENGTH} символов).",
            })

        if next_status == "closed" and len((ticket.resolution_summary or "").strip()) < MIN_RESOLUTION_LENGTH:
            errors.append({
                "field": "status",
                "message": "Невозможно закрыть обращение без зафиксированного решения инженера.",
            })

        if ticket.status == "resolved" and next_status == "in_progress":
            if len((req.comment or "").strip()) < 8:
                errors.append({
                    "field": "messageBody",
                    "message": "При переоткрытии обращения укажите причину возврата в работу (не менее 8 символов).",
                })

        if req.satisfactionRating is not None and not (1 <= req.satisfactionRating <= 5):
            errors.append({
                "field": "general",
                "message": "Оценка качества решения должна быть целым числом от 1 до 5.",
            })

        if errors:
            return _validation_response(errors)

        now_dt = datetime.datetime.utcnow()
        prev_status = ticket.status
        _update_sla_pause_fields(ticket, next_status, now_dt)

        if req.resolutionSummary and req.resolutionSummary.strip():
            ticket.resolution_summary = req.resolutionSummary.strip()
        if req.satisfactionRating is not None:
            ticket.satisfaction_rating = req.satisfactionRating

        if role == "admin" and not ticket.assignee_username:
            ticket.assignee_username = current_user.username
        if role == "admin" and ticket.first_responded_at is None:
            ticket.first_responded_at = now_dt

        if next_status == "resolved":
            ticket.resolved_at = now_dt
        elif next_status == "in_progress":
            ticket.resolved_at = None

        if next_status in TERMINAL_STATUSES:
            ticket.closed_at = now_dt

        comment_text = (req.comment or "").strip()
        if comment_text:
            db.add(HelpDeskMessage(
                ticket_id=ticket.id,
                author_username=current_user.username,
                author_role=role,
                body=comment_text,
                is_internal=False,
                system_event=f"{STATUS_LABELS.get(prev_status, prev_status)} → {STATUS_LABELS.get(next_status, next_status)}",
                created_at=now_dt,
            ))

        try:
            history = json.loads(ticket.history_json or "[]")
        except Exception:
            history = []
        note = comment_text or (f"Оценка клиента: {req.satisfactionRating}/5" if req.satisfactionRating else None)
        entry: Dict[str, Any] = {
            "fromStatus": prev_status,
            "toStatus": next_status,
            "changedBy": current_user.username,
            "actorRole": role,
            "changedAt": _iso_utc(now_dt),
        }
        if note:
            entry["note"] = note
        history.append(entry)

        ticket.history_json = json.dumps(history, ensure_ascii=False)
        ticket.status = next_status
        ticket.updated_at = now_dt
        db.commit()
        db.refresh(ticket)
        return _serialize_ticket(db, ticket, role)
    finally:
        db.close()


@router.patch("/tickets/{ticket_id}/triage")
def update_ticket_triage(
    ticket_id: str,
    req: UpdateTriageRequest,
    current_user: User = Depends(get_current_user),
):
    if _effective_role(current_user) != "admin":
        raise HTTPException(
            status_code=403,
            detail="Изменять приоритет SLA и назначать инженера может только администратор.",
        )
    if req.priority not in VALID_PRIORITIES:
        return _validation_response([{"field": "priority", "message": "Недопустимый приоритет SLA."}])

    db = SessionLocal()
    try:
        ticket = _get_accessible_ticket(db, ticket_id, current_user)
        ticket.priority = req.priority
        ticket.assignee_username = (req.assigneeUsername or "").strip() or None
        ticket.updated_at = datetime.datetime.utcnow()
        db.commit()
        db.refresh(ticket)
        return _serialize_ticket(db, ticket, "admin")
    finally:
        db.close()


@router.patch("/tickets/{ticket_id}/resource")
def update_ticket_resource(
    ticket_id: str,
    req: UpdateResourceRequest,
    current_user: User = Depends(get_current_user),
):
    """Позволяет привязать или сменить привязанный работающий сервис у обращения."""
    db = SessionLocal()
    try:
        role = _effective_role(current_user)
        ticket = _get_accessible_ticket(db, ticket_id, current_user)
        res = req.resource if isinstance(req.resource, dict) else {}
        res_kind = str(res.get("kind") or "general")
        res_name = str(res.get("name") or "Общий вопрос").strip() or "Общий вопрос"

        normalized = {
            **res,
            "kind": res_kind,
            "id": str(res.get("id") or res_kind),
            "name": res_name,
        }
        ticket.resource_json = json.dumps(normalized, ensure_ascii=False)
        ticket.updated_at = datetime.datetime.utcnow()
        db.commit()
        db.refresh(ticket)
        return _serialize_ticket(db, ticket, role)
    finally:
        db.close()


@router.delete("/tickets/{ticket_id}")
def delete_ticket(
    ticket_id: str,
    current_user: User = Depends(get_current_user),
):
    """Удаляет обращение вместе с историей сообщений (доступно автору тикета и администратору)."""
    db = SessionLocal()
    try:
        ticket = _get_accessible_ticket(db, ticket_id, current_user)
        deleted_id = str(ticket.id)
        deleted_code = ticket.code
        db.query(HelpDeskMessage).filter(HelpDeskMessage.ticket_id == ticket.id).delete()
        db.delete(ticket)
        db.commit()
        return {"deleted": True, "deletedId": deleted_id, "code": deleted_code}
    finally:
        db.close()


# ==================== ЖИВОЙ ОНЛАЙН-ЧАТ ПОДДЕРЖКИ ====================


@router.get("/chats")
def list_live_chats(response: Response, current_user: User = Depends(get_current_user)):
    """Возвращает живые диалоги онлайн-чата (для студента — его чат, для админа/преподавателя — все чаты)."""
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    db = SessionLocal()
    try:
        role = _effective_role(current_user)
        q = db.query(HelpDeskTicket).filter(HelpDeskTicket.category == "live_chat")
        if role != "admin":
            q = q.filter(HelpDeskTicket.author_username == current_user.username)
        rows = q.order_by(HelpDeskTicket.updated_at.desc(), HelpDeskTicket.id.desc()).all()
        return {
            "threads": [_serialize_live_chat(db, row) for row in rows],
        }
    finally:
        db.close()


@router.post("/chats/messages")
def send_live_chat_message(
    req: SendLiveChatMessageRequest,
    current_user: User = Depends(get_current_user),
):
    """Отправка сообщения в живой чат (студент пишет напрямую без создания заявок, специалист сразу отвечает)."""
    body = (req.body or "").strip()
    if len(body) < 1:
        return _validation_response([{"field": "messageBody", "message": "Введите текст сообщения."}])
    if len(body) > 3000:
        return _validation_response([{"field": "messageBody", "message": "Сообщение слишком длинное (до 3000 символов)."}])

    db = SessionLocal()
    try:
        role = _effective_role(current_user)
        now_dt = datetime.datetime.utcnow()

        if role == "student":
            thread = (
                db.query(HelpDeskTicket)
                .filter(
                    HelpDeskTicket.category == "live_chat",
                    HelpDeskTicket.author_username == current_user.username,
                )
                .order_by(HelpDeskTicket.id.desc())
                .first()
            )
            if not thread:
                last_row = db.query(HelpDeskTicket).order_by(HelpDeskTicket.id.desc()).first()
                next_num = 1001 + (last_row.id if last_row else 0)
                specialists = _list_specialists_with_load(db)
                assigned = _pick_specialist_username(specialists, req.preferredAssignee)
                thread = HelpDeskTicket(
                    code=f"CHAT-{next_num}",
                    title=f"Онлайн-чат · {current_user.username}",
                    description=body[:300],
                    category="live_chat",
                    priority="normal",
                    status="new",
                    author_id=current_user.id if getattr(current_user, "id", None) else None,
                    author_username=current_user.username,
                    assignee_username=assigned,
                    resource_json=json.dumps({"kind": "general", "id": "general", "name": "Онлайн-чат"}, ensure_ascii=False),
                    tags_json="[]",
                    history_json="[]",
                    sla_paused_total_ms=0,
                    created_at=now_dt,
                    updated_at=now_dt,
                )
                db.add(thread)
                db.flush()
            else:
                if req.preferredAssignee and req.preferredAssignee.strip():
                    specialists = _list_specialists_with_load(db)
                    if any(s["username"] == req.preferredAssignee.strip() for s in specialists):
                        thread.assignee_username = req.preferredAssignee.strip()
                thread.status = "new"
                thread.updated_at = now_dt

            db.add(HelpDeskMessage(
                ticket_id=thread.id,
                author_username=current_user.username,
                author_role="student",
                body=body,
                is_internal=False,
                created_at=now_dt,
            ))
            db.commit()
            db.refresh(thread)
            return _serialize_live_chat(db, thread)

        # Ответ специалиста (администратора или преподавателя)
        if not req.threadId or not str(req.threadId).isdigit():
            raise HTTPException(status_code=404, detail="Диалог чата не найден")
        thread = (
            db.query(HelpDeskTicket)
            .filter(
                HelpDeskTicket.id == int(req.threadId),
                HelpDeskTicket.category == "live_chat",
            )
            .first()
        )
        if not thread:
            raise HTTPException(status_code=404, detail="Диалог чата не найден")

        if not thread.assignee_username:
            thread.assignee_username = current_user.username
        if thread.first_responded_at is None:
            thread.first_responded_at = now_dt
        thread.status = "in_progress"
        thread.updated_at = now_dt

        db.add(HelpDeskMessage(
            ticket_id=thread.id,
            author_username=current_user.username,
            author_role="admin",
            body=body,
            is_internal=False,
            created_at=now_dt,
        ))
        db.commit()
        db.refresh(thread)
        return _serialize_live_chat(db, thread)
    finally:
        db.close()


@router.patch("/chats/{thread_id}/assign")
def assign_live_chat(
    thread_id: str,
    req: AssignLiveChatRequest,
    current_user: User = Depends(get_current_user),
):
    if _effective_role(current_user) != "admin":
        raise HTTPException(status_code=403, detail="Переназначать диалоги может только специалист поддержки.")
    if not str(thread_id).isdigit():
        raise HTTPException(status_code=404, detail="Диалог не найден")

    db = SessionLocal()
    try:
        thread = (
            db.query(HelpDeskTicket)
            .filter(
                HelpDeskTicket.id == int(thread_id),
                HelpDeskTicket.category == "live_chat",
            )
            .first()
        )
        if not thread:
            raise HTTPException(status_code=404, detail="Диалог не найден")
        thread.assignee_username = (req.assigneeUsername or "").strip() or None
        thread.updated_at = datetime.datetime.utcnow()
        db.commit()
        db.refresh(thread)
        return _serialize_live_chat(db, thread)
    finally:
        db.close()


@router.delete("/chats/{thread_id}")
def delete_live_chat(
    thread_id: str,
    current_user: User = Depends(get_current_user),
):
    if not str(thread_id).isdigit():
        raise HTTPException(status_code=404, detail="Диалог не найден")

    db = SessionLocal()
    try:
        thread = (
            db.query(HelpDeskTicket)
            .filter(
                HelpDeskTicket.id == int(thread_id),
                HelpDeskTicket.category == "live_chat",
            )
            .first()
        )
        if not thread:
            raise HTTPException(status_code=404, detail="Диалог не найден")
        if _effective_role(current_user) != "admin" and thread.author_username != current_user.username:
            raise HTTPException(status_code=403, detail="Нет доступа к чужому диалогу")
        deleted_id = str(thread.id)
        db.query(HelpDeskMessage).filter(HelpDeskMessage.ticket_id == thread.id).delete()
        db.delete(thread)
        db.commit()
        return {"deleted": True, "deletedId": deleted_id}
    finally:
        db.close()
