import os
import logging
import uuid
from fastapi import FastAPI, Depends, HTTPException, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from app.core.config import settings
from app.api import vms, host, vnc, images, docker_admin, external_servers, infra, clusters, auth, databases, s3, volumes, snapshots, mail, deployments, kubernetes as kubernetes_api, ssh_terminal, audit, tokens, backups, alerts, marketplace, registry as registry_api, domains as domains_api, projects as projects_api, dns_zones as dns_zones_api, notifications as notifications_api, data_explorer as data_explorer_api, helpdesk as helpdesk_api
import dns_manager.infrastructure.sa_models  # noqa: F401 — регистрация таблиц dns_* в Base.metadata
from app.core.auth import verify_admin_token

# Настройка логирования
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    handlers=[
        logging.StreamHandler()
    ]
)
logger = logging.getLogger("app.main")

app = FastAPI(
    title=settings.PROJECT_NAME,
    openapi_url=f"{settings.API_V1_STR}/openapi.json"
)

# Монтируем раздачу образов
IMAGES_DIR = os.getenv("IMAGES_DIR", "/app/data/images")
os.makedirs(IMAGES_DIR, exist_ok=True)
app.mount("/static/images", StaticFiles(directory=IMAGES_DIR), name="static-images")

@app.on_event("startup")
async def startup_event():
    from app.core.database import engine, Base
    from app.core.migrations import apply_migrations, encrypt_legacy_secrets
    from app.models.models import SystemState, AWSSecurityGroup, AWSS3Bucket, AWSIAMUser
    from sqlalchemy import select

    logger.info("Инициализация таблиц базы данных...")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await apply_migrations(conn)
    logger.info("Таблицы базы данных успешно проверены/созданы.")
    
    # Заполнение начальными данными при пустой БД
    from app.core.database import SessionLocal
    async with SessionLocal() as db:
        # 1. Проверяем настройки системы
        res = await db.execute(select(SystemState).filter_by(id=1))
        if not res.scalars().first():
            db.add(SystemState(id=1, balance=50.0, billing_rate=0.0, ddos_active=False))
            logger.info("Сид: Добавлены начальные настройки system_state.")

        # 2. Проверяем группу безопасности по умолчанию
        res = await db.execute(select(AWSSecurityGroup).filter_by(id="sg-01a2b3c4d"))
        if not res.scalars().first():
            db.add(AWSSecurityGroup(
                id="sg-01a2b3c4d",
                name="default-vpc-sg",
                description="Стандартная группа безопасности VPC",
                rules=[
                    {"type": "Inbound", "protocol": "tcp", "port_range": "22", "source": "0.0.0.0/0"},
                    {"type": "Inbound", "protocol": "tcp", "port_range": "80", "source": "0.0.0.0/0"},
                    {"type": "Inbound", "protocol": "tcp", "port_range": "443", "source": "0.0.0.0/0"},
                    {"type": "Outbound", "protocol": "all", "port_range": "all", "source": "0.0.0.0/0"}
                ],
                bound_instances=["client-my-db-vds", "client-web-app"]
            ))
            logger.info("Сид: Добавлена стандартная группа безопасности sg-01a2b3c4d.")

        # 3. Проверяем дефолтный бакет S3
        res = await db.execute(select(AWSS3Bucket).filter_by(name="aegis-backups-bucket"))
        if not res.scalars().first():
            db.add(AWSS3Bucket(
                name="aegis-backups-bucket",
                region="us-east-1",
                access_policy="Private",
                objects=[
                    {"key": "db-backup-2026-06-07.sql", "size": 154820, "last_update": "2026-06-07 14:02:11"},
                    {"key": "web-config.json", "size": 1242, "last_update": "2026-06-08 09:12:00"}
                ]
            ))
            logger.info("Сид: Добавлен стандартный бакет S3: aegis-backups-bucket.")

        # 4. Проверяем IAM пользователей
        res = await db.execute(select(AWSIAMUser).filter_by(username="admin-operator"))
        if not res.scalars().first():
            db.add(AWSIAMUser(
                username="admin-operator",
                joined_at="2026-06-08 10:00:00",
                policy='{\n  "Version": "2012-10-17",\n  "Statement": [\n    {\n      "Effect": "Allow",\n      "Action": ["ec2:*", "s3:*", "iam:*"],\n      "Resource": "*"\n    }\n  ]\n}'
            ))
            db.add(AWSIAMUser(
                username="dev-developer",
                joined_at="2026-06-08 10:15:00",
                policy='{\n  "Version": "2012-10-17",\n  "Statement": [\n    {\n      "Effect": "Allow",\n      "Action": ["ec2:StartInstance", "ec2:StopInstance", "s3:ListBucket"],\n      "Resource": "*"\n    },\n    {\n      "Effect": "Deny",\n      "Action": ["ec2:TerminateInstance"],\n      "Resource": "*"\n    }\n  ]\n}'
            ))
            logger.info("Сид: Добавлены стандартные IAM-пользователи.")
        
        # 5. Проверяем многопользовательского администратора
        from app.models.models import User
        from app.core.auth import hash_password, ADMIN_TOKEN
        res = await db.execute(select(User).filter_by(username="admin"))
        if not res.scalars().first():
            db.add(User(
                username="admin",
                password_hash=hash_password(ADMIN_TOKEN),
                role="admin",
                max_vcpus=999,
                max_ram_mb=999999,
                max_vms=999,
                max_storage_gb=999999
            ))
            logger.info("Сид: Добавлен дефолтный администратор 'admin'.")

        await db.commit()

        # 6. Разовое шифрование секретов, оставшихся в открытом виде от старых версий
        try:
            await encrypt_legacy_secrets(db)
        except Exception as enc_err:
            logger.warning(f"Не удалось зашифровать старые секреты: {enc_err}")

    # 7. Синхронизация настроек CDI (scratchSpaceStorageClass -> local-path) и лечение зависших импортов
    try:
        import asyncio as _asyncio_init
        from app.core.k8s_client import K8sClient
        await _asyncio_init.to_thread(lambda: K8sClient().reconcile_cdi_storage())
    except Exception as cdi_err:
        logger.debug(f"Пропуск reconcile_cdi_storage на старте: {cdi_err}")

    # 8. Инициализация служебных таблиц и 4 ролевых групп Django-интерфейса /dns-manager/
    try:
        import asyncio as _asyncio_dj
        from dns_manager._django_boot import ensure_django_ready

        if ensure_django_ready():
            from django.core.management import call_command

            await _asyncio_dj.to_thread(
                lambda: call_command("migrate", "--fake-initial", interactive=False, verbosity=0)
            )
    except Exception as dj_mig_err:
        logger.debug(f"Пропуск миграции Django на старте: {dj_mig_err}")

    # 9. Автоматическая синхронизация служебных доменов установки (.env) с Timeweb/Cloudflare
    try:
        from app.services import domains as _dsvc_init

        if os.path.isfile(_dsvc_init.REPO_ENV_PATH) and _dsvc_init.dns_token():
            import threading as _threading_init

            def _bg_sync_system_domains():
                from app.db import SessionLocal as _SyncSessionLocal
                _sdb = _SyncSessionLocal()
                try:
                    _res = _dsvc_init.sync_system_domains_dns(_sdb)
                    logger.info(
                        "Стартовая автосинхронизация доменов .env: шагов=%s, зон=%s, ошибок=%s",
                        len(_res.get("steps") or []),
                        _res.get("zones_imported", 0),
                        len(_res.get("errors") or []),
                    )
                except Exception as _bg_err:
                    logger.warning(f"Стартовая автосинхронизация доменов .env: {_bg_err}")
                finally:
                    _sdb.close()

            _threading_init.Thread(target=_bg_sync_system_domains, daemon=True).start()
    except Exception as _init_dom_err:
        logger.debug(f"Пропуск стартовой синхронизации доменов: {_init_dom_err}")


# Настройка CORS.
# Wildcard-источник ("*") несовместим с allow_credentials=True по спецификации
# CORS, поэтому при "*" отключаем credentials. Авторизация всё равно идёт через
# токен в заголовке Authorization, а не через куки, так что это безопасно.
if settings.BACKEND_CORS_ORIGINS:
    origins = [str(origin) for origin in settings.BACKEND_CORS_ORIGINS]
    allow_all = "*" in origins
    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_credentials=not allow_all,
        allow_methods=["*"],
        allow_headers=["*"],
    )

# --- Санитизация серверных ошибок ---
# Во многих обработчиках внутренние сбои оборачиваются как
# HTTPException(500, detail=str(e)). Это отдаёт наружу трейсбеки kubernetes,
# пути на диске, SQL и адреса внутренних сервисов. Чинить 60+ мест по одному
# рискованно, поэтому подменяем текст централизованно — и только для 5xx:
# сообщения 4xx осмысленные (квоты, валидация, TOTP_REQUIRED) и нужны клиенту.
# Полный текст уходит в лог с коротким кодом, чтобы админ нашёл его по обращению.

def _log_and_mask(request: Request, detail, exc: Exception = None, status_code: int = 500) -> str:
    error_id = uuid.uuid4().hex[:12]
    logger.error(
        "[%s] %s %s -> %s", error_id, request.method, request.url.path, detail,
        exc_info=exc is not None,
    )
    try:
        from app.core.audit import action_for, resolve_username
        from app.core.diagnostics import log_detailed_error
        diag = log_detailed_error(
            logger,
            operation=action_for(request.method, request.url.path),
            exc=exc,
            detail=detail,
            error_id=error_id,
            status_code=status_code,
            method=request.method,
            path=request.url.path,
            username=resolve_username(request),
            ip=request.client.host if request.client else "",
        )
        request.state.error_diag = diag
    except Exception:
        pass
    return error_id


@app.exception_handler(HTTPException)
async def masked_http_exception_handler(request: Request, exc: HTTPException):
    if exc.status_code >= 500:
        error_id = _log_and_mask(request, exc.detail, exc=exc, status_code=exc.status_code)
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": f"Внутренняя ошибка сервера. Код обращения: {error_id}"},
            headers=getattr(exc, "headers", None),
        )
    if exc.status_code >= 400 and exc.detail != "TOTP_REQUIRED":
        try:
            from app.core.audit import action_for, resolve_username
            from app.core.diagnostics import log_detailed_error
            diag = log_detailed_error(
                logger,
                operation=action_for(request.method, request.url.path),
                exc=exc,
                detail=exc.detail,
                status_code=exc.status_code,
                method=request.method,
                path=request.url.path,
                username=resolve_username(request),
                ip=request.client.host if request.client else "",
            )
            request.state.error_diag = diag
        except Exception:
            pass
    return await http_exception_handler(request, exc)


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    error_id = _log_and_mask(request, repr(exc), exc=exc, status_code=500)
    return JSONResponse(
        status_code=500,
        content={"detail": f"Внутренняя ошибка сервера. Код обращения: {error_id}"},
    )


# Подключение роутеров с валидацией токена
app.include_router(auth.router, prefix=f"{settings.API_V1_STR}/auth", tags=["auth"])
app.include_router(vms.router, prefix=f"{settings.API_V1_STR}/vms", tags=["vms"])
app.include_router(clusters.router, prefix=f"{settings.API_V1_STR}/clusters", tags=["clusters"])
app.include_router(databases.router, prefix=f"{settings.API_V1_STR}/databases", tags=["databases"])
app.include_router(s3.router, prefix=f"{settings.API_V1_STR}/s3", tags=["s3"])
app.include_router(volumes.router, prefix=f"{settings.API_V1_STR}/volumes", tags=["volumes"])
app.include_router(snapshots.router, prefix=f"{settings.API_V1_STR}/snapshots", tags=["snapshots"])
app.include_router(mail.router, prefix=f"{settings.API_V1_STR}/mail", tags=["mail"])
app.include_router(deployments.router, prefix=f"{settings.API_V1_STR}/deployments", tags=["deployments"])
app.include_router(kubernetes_api.router, prefix=f"{settings.API_V1_STR}/kubernetes", tags=["kubernetes"], dependencies=[Depends(verify_admin_token)])
app.include_router(kubernetes_api.public_router, prefix=f"{settings.API_V1_STR}/cluster-join", tags=["kubernetes"])
app.include_router(host.router, prefix=f"{settings.API_V1_STR}/host", tags=["host"], dependencies=[Depends(verify_admin_token)])
app.include_router(vnc.router, prefix=f"{settings.API_V1_STR}/vnc", tags=["vnc"])
app.include_router(ssh_terminal.router, prefix=f"{settings.API_V1_STR}/ssh-terminal", tags=["ssh-terminal"])
app.include_router(images.router, prefix=f"{settings.API_V1_STR}/images", tags=["images"])
app.include_router(docker_admin.router, prefix=f"{settings.API_V1_STR}/docker", tags=["docker"], dependencies=[Depends(verify_admin_token)])
app.include_router(external_servers.router, prefix=f"{settings.API_V1_STR}/external-servers", tags=["external-servers"], dependencies=[Depends(verify_admin_token)])
app.include_router(infra.router, prefix=f"{settings.API_V1_STR}/infra", tags=["infra"], dependencies=[Depends(verify_admin_token)])
app.include_router(audit.router, prefix=f"{settings.API_V1_STR}/audit", tags=["audit"], dependencies=[Depends(verify_admin_token)])
app.include_router(tokens.router, prefix=f"{settings.API_V1_STR}/tokens", tags=["tokens"])
app.include_router(backups.router, prefix=f"{settings.API_V1_STR}/backup-schedules", tags=["backup-schedules"])
app.include_router(alerts.router, prefix=f"{settings.API_V1_STR}/alerts", tags=["alerts"])
app.include_router(marketplace.router, prefix=f"{settings.API_V1_STR}/marketplace", tags=["marketplace"])
app.include_router(registry_api.router, prefix=f"{settings.API_V1_STR}/registry", tags=["registry"], dependencies=[Depends(verify_admin_token)])
app.include_router(domains_api.router, prefix=f"{settings.API_V1_STR}/domains", tags=["domains"])
app.include_router(projects_api.router, prefix=f"{settings.API_V1_STR}/projects", tags=["projects"])
app.include_router(dns_zones_api.router, prefix=f"{settings.API_V1_STR}/dns-zones", tags=["dns-zones"])
app.include_router(notifications_api.router, prefix=f"{settings.API_V1_STR}/notifications", tags=["notifications"])
app.include_router(data_explorer_api.router, prefix=f"{settings.API_V1_STR}/data-explorer", tags=["data-explorer"])
app.include_router(helpdesk_api.router, prefix=f"{settings.API_V1_STR}/helpdesk", tags=["helpdesk"])

# Опциональное монтирование автономного Django 4.2 интерфейса (/dns-manager/)
try:
    from fastapi.middleware.wsgi import WSGIMiddleware
    from dns_portal.wsgi import application as _django_dns_wsgi

    app.mount("/dns-manager", WSGIMiddleware(_django_dns_wsgi))
except Exception as _dj_mount_err:
    logger.debug("Django WSGI mount skipped: %s", _dj_mount_err)


# Middleware аудита: пишет журнал по всем мутирующим запросам (кто, откуда, что, результат).
# Запись в БД выносим в отдельный поток (asyncio.to_thread), чтобы не блокировать
# событийный цикл синхронным commit'ом. Ссылки на задачи держим, чтобы их не собрал GC.
import asyncio as _asyncio
_audit_tasks = set()


@app.middleware("http")
async def audit_middleware(request, call_next):
    response = await call_next(request)
    try:
        path = request.url.path
        if path.startswith(settings.API_V1_STR) and not path.startswith(f"{settings.API_V1_STR}/notifications"):
            is_mutating = request.method in ("POST", "PUT", "DELETE", "PATCH")
            is_server_error = response.status_code >= 500
            if is_mutating or is_server_error:
                from app.core.audit import build_audit_entry_data
                # Собираем нужные данные СИНХРОННО (пока request жив), пишем в БД — в потоке
                data = build_audit_entry_data(request, response.status_code)
                skip_notif = bool(getattr(request.state, "skip_auto_notification", False))
                task = _asyncio.create_task(_asyncio.to_thread(_write_audit, data, is_mutating, skip_notif))
                _audit_tasks.add(task)
                task.add_done_callback(_audit_tasks.discard)
    except Exception:
        pass
    return response


def _write_audit(data: dict, write_audit_row: bool = True, skip_notif: bool = False):
    try:
        from app.db import SessionLocal
        from app.models.models import AuditLog
        from app.core.diagnostics import category_for_path, emit_notification
        db = SessionLocal()
        try:
            if write_audit_row:
                db.add(AuditLog(**data))
                db.commit()
                from app.core.audit import prune_old_audit
                prune_old_audit(db)

            if not skip_notif:
                path = data.get("path") or ""
                status_code = int(data.get("status_code") or 200)
                action = data.get("action") or f"{data.get('method')} {path}"
                username = data.get("username") or "system"
                cat = category_for_path(path)
                # Пропускаем промежуточный 401 при двухфакторном входе (TOTP_REQUIRED)
                if status_code == 401 and path == "/api/auth/login" and not data.get("error_message"):
                    return
                if status_code < 400:
                    # При создании ВМ подробное уведомление с именем и параметрами отправляет воркер,
                    # чтобы не дублировать две карточки в одну секунду.
                    if data.get("method") == "POST" and path == "/api/vms":
                        return
                    lvl = "info" if cat == "auth" else "success"
                    emit_notification(
                        title=action,
                        message=f"Выполнено пользователем {username}",
                        level=lvl,
                        category=cat,
                        username=username,
                        operation=f"{action} ({data.get('method')} {path})",
                        db=db,
                    )
                else:
                    lvl = "error" if status_code >= 500 or status_code in (400, 409, 422, 502, 503) else "warning"
                    err_msg = data.get("error_message") or f"Код ответа HTTP {status_code}"
                    dedup = f"5xx:{data.get('method')}:{path}" if not write_audit_row else None
                    emit_notification(
                        title=f"Ошибка: {action}",
                        message=err_msg,
                        level=lvl,
                        category=cat,
                        username=username,
                        operation=f"{action} ({data.get('method')} {path})",
                        location=data.get("error_location"),
                        details=data.get("details"),
                        dedup_key=dedup,
                        dedup_minutes=5,
                        db=db,
                    )
        finally:
            db.close()
    except Exception:
        pass

@app.get("/")
def read_root():
    return {
        "status": "online",
        "project": settings.PROJECT_NAME,
        "docs": "/docs"
    }

if __name__ == "__main__":
    import uvicorn
    logger.info(f"Запуск FastAPI сервера на {settings.HOST}:{settings.PORT}...")
    uvicorn.run(
        "main:app", 
        host=settings.HOST, 
        port=settings.PORT, 
        reload=True
    )
