from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import or_

from app.core.auth import get_current_user
from app.db import SessionLocal
from app.models.models import SystemNotification, User

router = APIRouter()


def _visible_query(db, current_user: User):
    q = db.query(SystemNotification)
    if current_user.role != "admin":
        q = q.filter(
            or_(
                SystemNotification.owner_id == current_user.id,
                SystemNotification.username == current_user.username,
            )
        )
    return q


def _serialize(row: SystemNotification, is_admin: bool) -> dict:
    # Неадминам не раскрываем полный серверный стектрейс внутренних 500-х сбоев,
    # но показываем понятное описание операции и сообщение.
    details = row.details if is_admin else None
    location = row.location if is_admin else None
    return {
        "id": row.id,
        "created_at": (row.created_at.isoformat() + "Z") if row.created_at else None,
        "username": row.username,
        "level": row.level,
        "category": row.category,
        "title": row.title,
        "message": row.message,
        "operation": row.operation,
        "location": location,
        "details": details,
        "is_read": bool(row.is_read),
    }


@router.get("")
def list_notifications(
    limit: int = Query(60, ge=1, le=200),
    only_errors: bool = Query(False),
    current_user: User = Depends(get_current_user),
):
    """Список последних уведомлений о событиях хостинга + счётчик непрочитанных."""
    db = SessionLocal()
    try:
        base_q = _visible_query(db, current_user)
        unread_count = base_q.filter(SystemNotification.is_read == False).count()  # noqa: E712

        items_q = base_q
        if only_errors:
            items_q = items_q.filter(SystemNotification.level.in_(["error", "warning"]))
        rows = items_q.order_by(SystemNotification.id.desc()).limit(limit).all()
        is_admin = current_user.role == "admin"
        return {
            "unread_count": unread_count,
            "items": [_serialize(r, is_admin=is_admin) for r in rows],
        }
    finally:
        db.close()


@router.post("/read-all")
def mark_all_notifications_read(current_user: User = Depends(get_current_user)):
    """Помечает все видимые уведомления прочитанными."""
    db = SessionLocal()
    try:
        q = _visible_query(db, current_user).filter(SystemNotification.is_read == False)  # noqa: E712
        updated = q.update({"is_read": True}, synchronize_session=False)
        db.commit()
        return {"status": "ok", "updated": updated}
    finally:
        db.close()


@router.post("/{notif_id}/read")
def mark_notification_read(notif_id: int, current_user: User = Depends(get_current_user)):
    """Помечает конкретное уведомление прочитанным."""
    db = SessionLocal()
    try:
        row = _visible_query(db, current_user).filter(SystemNotification.id == notif_id).first()
        if not row:
            raise HTTPException(status_code=404, detail="Уведомление не найдено")
        row.is_read = True
        db.commit()
        return {"status": "ok"}
    finally:
        db.close()


@router.delete("")
def clear_notifications(current_user: User = Depends(get_current_user)):
    """Очищает список видимых уведомлений."""
    db = SessionLocal()
    try:
        deleted = _visible_query(db, current_user).delete(synchronize_session=False)
        db.commit()
        return {"status": "ok", "deleted": deleted}
    finally:
        db.close()
