from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.core.auth import get_current_user
from app.db import SessionLocal
from app.models.models import ExternalServer, User, VMInspectionCredential, VMTask
from app.services.data_explorer import (
    build_data_explorer_overview,
    save_inspection_credential,
)

router = APIRouter()


class CollectRequest(BaseModel):
    node_key: Optional[str] = Field(None, description="Ключ узла (vm:<name> или ext:<id>); пусто — опросить все узлы")
    silent: bool = Field(False, description="Не создавать всплывающее уведомление при фоновом автоопросе")


class CredentialUpdateRequest(BaseModel):
    node_key: str = Field(..., description="Ключ узла (vm:<name> или ext:<id>)")
    protocol: str = Field("auto", description="Протокол опроса: auto | ssh | winrm")
    username: str = Field("Administrator", description="Имя пользователя гостевой ОС")
    password: str = Field("", description="Пароль гостевой ОС")
    port: Optional[int] = Field(None, ge=1, le=65535, description="Порт SSH/WinRM (опционально)")
    host_override: Optional[str] = Field(None, description="Переопределение IP/хоста для опроса (опционально)")
    collect_now: bool = Field(True, description="Сразу выполнить глубокий опрос узла после сохранения")


def _verify_node_access(db, current_user: User, node_key: str) -> None:
    nk = (node_key or "").strip()
    if nk.startswith("ext:"):
        if current_user.role != "admin":
            raise HTTPException(status_code=403, detail="Внешние серверы доступны только администратору.")
        ext_id_str = nk[4:].strip()
        if not ext_id_str:
            raise HTTPException(status_code=400, detail="Некорректный идентификатор внешнего сервера.")
        ext = db.query(ExternalServer).filter(ExternalServer.id == ext_id_str).first()
        if not ext:
            raise HTTPException(status_code=404, detail="Внешний сервер не найден.")
        return

    if nk.startswith("vm:"):
        vm_name = nk[3:].strip()
        if not vm_name:
            raise HTTPException(status_code=400, detail="Не указано имя виртуальной машины.")
        vtask = db.query(VMTask).filter(VMTask.name == vm_name).first()
        if current_user.role != "admin":
            if not vtask:
                raise HTTPException(status_code=404, detail="Виртуальная машина не найдена.")
            if vtask.owner_id != current_user.id:
                raise HTTPException(status_code=403, detail="Нет доступа к этой виртуальной машине.")
        return

    raise HTTPException(status_code=400, detail="Некорректный формат node_key (ожидается vm:<name> или ext:<id>).")


@router.get("")
def get_data_explorer_overview(
    live: bool = Query(False, description="Выполнить живой опрос гостевых ОС перед ответом"),
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        return build_data_explorer_overview(db, current_user, live_collect=live)
    finally:
        db.close()


@router.post("/collect")
def trigger_data_collection(
    request: Request,
    req: Optional[CollectRequest] = None,
    current_user: User = Depends(get_current_user),
):
    if req and req.silent:
        request.state.skip_auto_notification = True
    target_key = (req.node_key or "").strip() or None if req else None
    db = SessionLocal()
    try:
        if target_key:
            _verify_node_access(db, current_user, target_key)
        return build_data_explorer_overview(
            db,
            current_user,
            live_collect=True,
            target_node_key=target_key,
        )
    finally:
        db.close()


@router.post("/credentials")
def upsert_node_credentials(
    req: CredentialUpdateRequest,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        _verify_node_access(db, current_user, req.node_key)
        existing = db.query(VMInspectionCredential).filter(
            VMInspectionCredential.node_key == req.node_key.strip()
        ).first()
        if existing is None and not req.password:
            raise HTTPException(status_code=400, detail="Укажите пароль гостевой ОС для подключения коллектора.")
        try:
            saved = save_inspection_credential(
                db,
                node_key=req.node_key.strip(),
                username=req.username,
                password=req.password,
                protocol=req.protocol,
                port=req.port,
                host_override=req.host_override,
            )
        except ValueError as ve:
            raise HTTPException(status_code=400, detail=str(ve))

        overview = build_data_explorer_overview(
            db,
            current_user,
            live_collect=req.collect_now,
            target_node_key=req.node_key.strip() if req.collect_now else None,
        )
        matched_node = next((n for n in overview.get("nodes", []) if n["node_key"] == req.node_key.strip()), None)
        return {
            "credential": saved,
            "node": matched_node,
            "overview": overview,
        }
    finally:
        db.close()


@router.delete("/credentials/{node_key:path}")
def delete_node_credentials(
    node_key: str,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        _verify_node_access(db, current_user, node_key)
        row = db.query(VMInspectionCredential).filter(
            VMInspectionCredential.node_key == node_key.strip()
        ).first()
        if row:
            db.delete(row)
            db.commit()
        return {"status": "deleted", "node_key": node_key.strip()}
    finally:
        db.close()
