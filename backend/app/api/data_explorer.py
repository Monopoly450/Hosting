import json
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

from app.core.auth import get_current_user
from app.db import SessionLocal
from app.models.models import (
    ExternalAgentNode,
    ExternalServer,
    NodeArchitectureSnapshot,
    User,
    VMInspectionCredential,
    VMTask,
)
from app.services.data_explorer import (
    build_data_explorer_overview,
    build_linux_agent_script,
    build_windows_agent_script,
    ensure_agent_token,
    ingest_agent_report,
    parse_linux_collector_output,
    poll_agent_refresh,
    request_agent_refresh,
    rotate_agent_token,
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

    if nk.startswith("agent:"):
        mid = nk[6:].strip()
        ag = db.query(ExternalAgentNode).filter(ExternalAgentNode.machine_id == mid).first()
        if not ag:
            raise HTTPException(status_code=404, detail="Внешний узел агента не найден.")
        if current_user.role != "admin" and ag.owner_id != current_user.id:
            raise HTTPException(status_code=403, detail="Нет доступа к этому внешнему серверу.")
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

    raise HTTPException(status_code=400, detail="Некорректный формат node_key (ожидается vm:<name>, ext:<id> или agent:<id>).")


def _resolve_public_panel_url(request: Request) -> str:
    fwd_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip()
    fwd_host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(",")[0].strip()
    scheme = fwd_proto or request.url.scheme or "http"
    host = fwd_host or request.url.netloc or "localhost:8000"
    return f"{scheme}://{host}"


@router.get("")
def get_data_explorer_overview(
    request: Request,
    live: bool = Query(False, description="Выполнить живой опрос гостевых ОС перед ответом"),
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        tok = ensure_agent_token(db, current_user.id)
        overview = build_data_explorer_overview(db, current_user, live_collect=live)
        overview["agent_token"] = tok
        overview["panel_url"] = _resolve_public_panel_url(request)
        return overview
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
        if target_key is None or target_key.startswith("agent:"):
            request_agent_refresh(db, current_user, node_key=target_key)
        tok = ensure_agent_token(db, current_user.id)
        overview = build_data_explorer_overview(
            db,
            current_user,
            live_collect=True,
            target_node_key=target_key,
        )
        overview["agent_token"] = tok
        overview["panel_url"] = _resolve_public_panel_url(request)
        return overview
    finally:
        db.close()


@router.post("/credentials")
def upsert_node_credentials(
    request: Request,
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

        tok = ensure_agent_token(db, current_user.id)
        overview = build_data_explorer_overview(
            db,
            current_user,
            live_collect=req.collect_now,
            target_node_key=req.node_key.strip() if req.collect_now else None,
        )
        overview["agent_token"] = tok
        overview["panel_url"] = _resolve_public_panel_url(request)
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


# ---------------------------------------------------------------------------
# Агент внешних серверов: генерация скриптов (.ps1 / .sh) и приём отчётов
# ---------------------------------------------------------------------------

@router.get("/agent/config")
def get_agent_config(
    request: Request,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        tok = ensure_agent_token(db, current_user.id)
        panel_url = _resolve_public_panel_url(request)
        return {
            "token": tok,
            "panel_url": panel_url,
            "windows_ps1_url": f"{panel_url}/api/data-explorer/agent/install.ps1?token={tok}",
            "linux_sh_url": f"{panel_url}/api/data-explorer/agent/install.sh?token={tok}",
        }
    finally:
        db.close()


@router.post("/agent/token/rotate")
def rotate_user_agent_token(
    request: Request,
    current_user: User = Depends(get_current_user),
):
    db = SessionLocal()
    try:
        tok = rotate_agent_token(db, current_user.id)
        panel_url = _resolve_public_panel_url(request)
        return {
            "token": tok,
            "panel_url": panel_url,
        }
    finally:
        db.close()


@router.get("/agent/install.ps1", response_class=PlainTextResponse)
def download_windows_agent_script(
    request: Request,
    token: str = Query(..., description="Ключ агента agk_..."),
    loop: int = Query(0, ge=0, le=3600, description="Интервал постоянного мониторинга в секундах (0 — разово)"),
    service: int = Query(0, description="1 — установить как фоновую службу Планировщика заданий Windows"),
    vm_name: str = Query("", description="Имя ВМ на хостинге, если скрипт запускается внутри неё"),
    label: str = Query("", description="Отображаемое имя внешнего компьютера/сервера"),
    base_url: str = Query("", description="Переопределённый базовый URL панели"),
    download: int = Query(0, description="1 — отдать заголовки скачивания файла install.ps1"),
):
    panel_url = (base_url or "").strip() or _resolve_public_panel_url(request)
    script = build_windows_agent_script(
        panel_url=panel_url,
        token=token,
        loop_seconds=loop,
        vm_name=vm_name,
        node_label=label,
        install_service=bool(service),
    )
    headers = {"Content-Disposition": 'attachment; filename="install.ps1"'} if download else {}
    return PlainTextResponse(content=script, media_type="text/plain; charset=utf-8", headers=headers)


@router.get("/agent/install.sh", response_class=PlainTextResponse)
def download_linux_agent_script(
    request: Request,
    token: str = Query(..., description="Ключ агента agk_..."),
    loop: int = Query(0, ge=0, le=3600, description="Интервал постоянного мониторинга в секундах (0 — разово)"),
    service: int = Query(0, description="1 — установить как фоновую службу systemd"),
    vm_name: str = Query("", description="Имя ВМ на хостинге, если скрипт запускается внутри неё"),
    label: str = Query("", description="Отображаемое имя внешнего компьютера/сервера"),
    base_url: str = Query("", description="Переопределённый базовый URL панели"),
    download: int = Query(0, description="1 — отдать заголовки скачивания файла install.sh"),
):
    panel_url = (base_url or "").strip() or _resolve_public_panel_url(request)
    script = build_linux_agent_script(
        panel_url=panel_url,
        token=token,
        loop_seconds=loop,
        vm_name=vm_name,
        node_label=label,
        install_service=bool(service),
    )
    headers = {"Content-Disposition": 'attachment; filename="install.sh"'} if download else {}
    return PlainTextResponse(content=script, media_type="text/plain; charset=utf-8", headers=headers)


@router.get("/agent/poll")
def poll_agent_refresh_endpoint(
    request: Request,
    token: str = Query(..., description="Ключ агента agk_..."),
    machine_id: str = Query("", description="Идентификатор машины агента"),
):
    request.state.skip_auto_notification = True
    db = SessionLocal()
    try:
        return poll_agent_refresh(db, token_str=token, machine_id=machine_id)
    except PermissionError as pe:
        raise HTTPException(status_code=401, detail=str(pe))
    finally:
        db.close()


@router.post("/agent/refresh")
def request_remote_agent_refresh_endpoint(
    request: Request,
    req: Optional[CollectRequest] = None,
    current_user: User = Depends(get_current_user),
):
    """Запрашивает немедленное обновление данных у запущенных агент-скриптов на других ПК."""
    request.state.skip_auto_notification = True
    target_key = (req.node_key or "").strip() or None if req else None
    db = SessionLocal()
    try:
        if target_key:
            _verify_node_access(db, current_user, target_key)
        flagged = request_agent_refresh(db, current_user, node_key=target_key)
        return {"status": "ok", "flagged_nodes": flagged}
    finally:
        db.close()


@router.post("/agent/report")
async def receive_agent_json_report(
    request: Request,
    token: str = Query("", description="Ключ агента agk_..."),
    vm_name: str = Query("", description="Имя ВМ хостинга (опционально)"),
    label: str = Query("", description="Подпись узла (опционально)"),
):
    request.state.skip_auto_notification = True
    eff_token = (token or request.headers.get("x-agent-token") or "").strip()
    if not eff_token:
        raise HTTPException(status_code=401, detail="Не передан ключ агента (token).")
    raw_bytes = await request.body()
    try:
        payload = json.loads(raw_bytes.decode("utf-8-sig", errors="replace"))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Некорректный JSON отчёта агента: {exc}")

    client_ip = (request.headers.get("x-forwarded-for") or "").split(",")[0].strip() or (
        request.client.host if request.client else ""
    )
    db = SessionLocal()
    try:
        return ingest_agent_report(
            db,
            token_str=eff_token,
            snapshot=payload,
            client_ip=client_ip,
            vm_name=vm_name,
            label=label,
        )
    except PermissionError as pe:
        raise HTTPException(status_code=401, detail=str(pe))
    finally:
        db.close()


@router.post("/agent/report-raw")
async def receive_agent_raw_posix_report(
    request: Request,
    token: str = Query("", description="Ключ агента agk_..."),
    vm_name: str = Query("", description="Имя ВМ хостинга (опционально)"),
    label: str = Query("", description="Подпись узла (опционально)"),
):
    request.state.skip_auto_notification = True
    eff_token = (token or request.headers.get("x-agent-token") or "").strip()
    if not eff_token:
        raise HTTPException(status_code=401, detail="Не передан ключ агента (token).")
    raw_txt = (await request.body()).decode("utf-8", errors="ignore")
    if "===SECTION:OS===" not in raw_txt:
        raise HTTPException(status_code=400, detail="Отчёт POSIX-агента не содержит секцию OS.")

    parsed = parse_linux_collector_output(raw_txt)
    client_ip = (request.headers.get("x-forwarded-for") or "").split(",")[0].strip() or (
        request.client.host if request.client else ""
    )
    db = SessionLocal()
    try:
        return ingest_agent_report(
            db,
            token_str=eff_token,
            snapshot=parsed,
            client_ip=client_ip,
            vm_name=vm_name,
            label=label,
        )
    except PermissionError as pe:
        raise HTTPException(status_code=401, detail=str(pe))
    finally:
        db.close()


@router.delete("/agent/nodes/{node_key:path}")
def delete_external_agent_node(
    node_key: str,
    current_user: User = Depends(get_current_user),
):
    nk = (node_key or "").strip()
    if not nk.startswith("agent:"):
        nk = f"agent:{nk}"
    db = SessionLocal()
    try:
        _verify_node_access(db, current_user, nk)
        mid = nk[6:]
        ag = db.query(ExternalAgentNode).filter(ExternalAgentNode.machine_id == mid).first()
        if ag:
            db.delete(ag)
        snap = db.query(NodeArchitectureSnapshot).filter(NodeArchitectureSnapshot.node_key == nk).first()
        if snap:
            db.delete(snap)
        db.commit()
        return {"status": "deleted", "node_key": nk}
    finally:
        db.close()
