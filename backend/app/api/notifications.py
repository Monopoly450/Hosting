from __future__ import annotations

import re
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import or_

from app.core.auth import get_current_user
from app.db import SessionLocal
from app.models.models import (
    AppDeployment,
    Domain,
    SystemNotification,
    User,
    VMArchive,
    VMTask,
)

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


def _parse_pct(raw: str | None, fallback: float = 0.0) -> float:
    if not raw:
        return fallback
    m = re.search(r"(\d+(?:\.\d+)?)", str(raw))
    if not m:
        return fallback
    return round(min(100.0, max(0.0, float(m.group(1)))), 1)


def _collect_active_tasks(db, current_user: User) -> list[dict]:
    """Собирает все текущие активные операции хостинга с реальным или этапным процентом прогресса."""
    tasks: list[dict] = []
    is_admin = current_user.role == "admin"

    try:
        vm_q = db.query(VMTask)
        if not is_admin:
            vm_q = vm_q.filter(VMTask.owner_id == current_user.id)
        db_vms = vm_q.all()
        db_vm_by_name = {v.name: v for v in db_vms}

        dep_q = db.query(AppDeployment)
        if not is_admin:
            dep_q = dep_q.filter(AppDeployment.owner_id == current_user.id)
        deps = dep_q.all()
        dep_by_vm_name = {d.vm_name: d for d in deps if d.vm_name}

        k8s_vms_by_name: dict[str, dict] = {}
        try:
            from app.core.k8s_client import K8sClient
            for kvm in K8sClient().list_vms():
                nm = kvm.get("name")
                if nm and (is_admin or nm in db_vm_by_name):
                    k8s_vms_by_name[nm] = kvm
        except Exception:
            k8s_vms_by_name = {}

        seen_vms: set[str] = set()

        # 1. Активные сборки приложений / маркетплейса
        for dep in deps:
            kvm = k8s_vms_by_name.get(dep.vm_name or "")
            k_status = (kvm or {}).get("status")
            db_v = db_vm_by_name.get(dep.vm_name or "")
            eff_vm_status = k_status or (db_v.status if db_v else None)
            if eff_vm_status == "Error" or dep.status == "Error":
                continue
            if dep.status in ("Deploying", "Building"):
                if dep.vm_name:
                    seen_vms.add(dep.vm_name)
                if eff_vm_status == "Pending":
                    pct, stage = 15.0, "В очереди на создание ВМ..."
                elif eff_vm_status == "Provisioning":
                    pct, stage = 28.0, "Подготовка виртуальной машины..."
                elif eff_vm_status == "Importing":
                    imp = _parse_pct((kvm or {}).get("import_progress"), 10.0)
                    pct = round(30.0 + imp * 0.35, 1)
                    stage = f"Импорт базового образа ОС ({imp}%)"
                elif eff_vm_status in ("Starting", "Scheduled", "Scheduling"):
                    pct, stage = 68.0, "Запуск выделенной ВМ..."
                else:
                    pct, stage = 84.0, "Клонирование кода и сборка контейнеров..."
                tasks.append({
                    "id": f"dep-{dep.id}",
                    "category": "deploy",
                    "title": f"Деплой приложения «{dep.name}»",
                    "stage": stage,
                    "progress": pct,
                    "indeterminate": False,
                })

        # 2. Переходные состояния самих ВМ (импорт, создание, запуск, выключение, настройка сети)
        for vm_name, kvm in k8s_vms_by_name.items():
            if vm_name in seen_vms:
                continue
            st = kvm.get("status")
            b_op = kvm.get("backup_operation")
            if b_op:
                tasks.append({
                    "id": f"vm-bkp-{vm_name}",
                    "category": "backup",
                    "title": f"Операция с диском ВМ «{vm_name}»",
                    "stage": f"Выполняется: {b_op}",
                    "progress": 55.0,
                    "indeterminate": True,
                })
                seen_vms.add(vm_name)
                continue
            if st == "Importing":
                imp = _parse_pct(kvm.get("import_progress"), 5.0)
                tasks.append({
                    "id": f"vm-imp-{vm_name}",
                    "category": "vm",
                    "title": f"Импорт образа ВМ «{vm_name}»",
                    "stage": f"Загрузка и развёртывание диска ({kvm.get('import_progress') or f'{imp}%'})",
                    "progress": imp,
                    "indeterminate": False,
                })
                seen_vms.add(vm_name)
            elif st in ("Starting", "Scheduled", "Scheduling"):
                tasks.append({
                    "id": f"vm-start-{vm_name}",
                    "category": "vm",
                    "title": f"Запуск ВМ «{vm_name}»",
                    "stage": "Выделение ресурсов и старт гостевой ОС...",
                    "progress": 68.0 if st == "Starting" else 48.0,
                    "indeterminate": False,
                })
                seen_vms.add(vm_name)
            elif st == "Stopping":
                tasks.append({
                    "id": f"vm-stop-{vm_name}",
                    "category": "vm",
                    "title": f"Выключение ВМ «{vm_name}»",
                    "stage": "Корректное завершение работы гостевой ОС...",
                    "progress": 62.0,
                    "indeterminate": False,
                })
                seen_vms.add(vm_name)
            elif st == "Running" and not kvm.get("ips"):
                tasks.append({
                    "id": f"vm-net-{vm_name}",
                    "category": "vm",
                    "title": f"Настройка сети ВМ «{vm_name}»",
                    "stage": "Ожидание IP-адреса от гостевого агента...",
                    "progress": 90.0,
                    "indeterminate": False,
                })
                seen_vms.add(vm_name)

        for db_v in db_vms:
            if db_v.name in seen_vms or db_v.name in k8s_vms_by_name or db_v.name in dep_by_vm_name:
                continue
            if db_v.status in ("Pending", "Provisioning"):
                tasks.append({
                    "id": f"vm-db-{db_v.id}",
                    "category": "vm",
                    "title": f"Создание ВМ «{db_v.name}»",
                    "stage": "В очереди воркера..." if db_v.status == "Pending" else "Генерация дисков и манифеста...",
                    "progress": 18.0 if db_v.status == "Pending" else 36.0,
                    "indeterminate": False,
                })

        # 3. Активные S3-бэкапы и восстановления (VMArchive)
        arch_q = db.query(VMArchive).filter(
            ~VMArchive.status.in_(["Ready", "Completed", "Succeeded", "Failed", "Error"])
        )
        if not is_admin:
            arch_q = arch_q.filter(VMArchive.owner_id == current_user.id)
        for arch in arch_q.limit(10).all():
            pct = float(arch.progress or 0)
            tasks.append({
                "id": f"arch-{arch.name}",
                "category": "backup",
                "title": f"{'Резервное копирование' if arch.kind == 'backup' else 'Снимок'} «{arch.vm_name}»",
                "stage": arch.operation or arch.status,
                "progress": pct if pct > 0 else 25.0,
                "indeterminate": pct <= 0,
            })

        # 4. Домены, ожидающие распространения DNS или выпуска SSL-сертификата
        dom_q = db.query(Domain).filter(
            or_(Domain.status == "pending", Domain.ssl_ok == False, Domain.ssl_ok.is_(None))  # noqa: E712
        )
        if not is_admin:
            dom_q = dom_q.filter(Domain.owner_id == current_user.id)
        for dom in dom_q.limit(8).all():
            if getattr(dom, "ssl_status", None) == "error":
                continue
            if dom.ownership_ok and dom.dns_ok:
                if bool(getattr(dom, "ssl_ok", False)):
                    continue
                pct = 82.0
                stage = "DNS подтверждён · Выпуск SSL-сертификата Let's Encrypt..."
            elif dom.ownership_ok:
                pct = 55.0
                stage = "Владение подтверждено · Ожидание A-записи DNS..."
            else:
                pct = 28.0
                stage = "Проверка TXT и DNS-записей..."
            tasks.append({
                "id": f"dom-{dom.id}",
                "category": "domain",
                "title": f"Подключение домена {dom.domain}",
                "stage": stage,
                "progress": pct,
                "indeterminate": False,
            })
    except Exception:
        pass

    return tasks


def _serialize(row: SystemNotification, is_admin: bool) -> dict:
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
    """Список последних уведомлений о событиях хостинга + активные процессы с прогрессом."""
    db = SessionLocal()
    try:
        base_q = _visible_query(db, current_user)
        unread_count = base_q.filter(SystemNotification.is_read == False).count()  # noqa: E712

        items_q = base_q
        if only_errors:
            items_q = items_q.filter(SystemNotification.level.in_(["error", "warning"]))
        rows = items_q.order_by(SystemNotification.id.desc()).limit(limit).all()
        is_admin = current_user.role == "admin"
        active_tasks = _collect_active_tasks(db, current_user)
        return {
            "unread_count": unread_count,
            "active_tasks": active_tasks,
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
