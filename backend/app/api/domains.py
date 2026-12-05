"""API своих доменов с автоматическим TLS через Caddy."""
from datetime import datetime
import logging
import os
from typing import List, Optional

from fastapi import APIRouter, HTTPException, Depends, status, Request
from pydantic import BaseModel, Field

from app.db import SessionLocal
from app.models.models import User, Domain, AppDeployment, VMTask
from app.core.auth import get_current_user
from app.core.docker_client import HostDockerClient
from app.core.netutils import host_for_links
from app.services import domains as dsvc

router = APIRouter()
logger = logging.getLogger("app.api.domains")


def _docker():
    c = HostDockerClient()
    c.connect()
    return c


class DomainCreate(BaseModel):
    domain: str = Field(..., description="Полное доменное имя, напр. app.example.com")
    target_type: str = Field("deployment", description="deployment | vm")
    target_id: int = Field(..., description="ID деплоя или ВМ")
    target_port: Optional[int] = Field(None, ge=1, le=65535,
                                       description="Внутренний порт (для деплоя берётся автоматически)")


class SystemDomainsUpdate(BaseModel):
    panel_domain: Optional[str] = None
    mail_domain: Optional[str] = None
    storage_domain: Optional[str] = None
    rabbitmq_domain: Optional[str] = None
    acme_email: Optional[str] = None
    dns_provider: Optional[str] = "timeweb"
    dns_token: Optional[str] = None


class RetrySslRequest(BaseModel):
    domain: Optional[str] = None
    domain_id: Optional[int] = None


class DomainInfo(BaseModel):
    id: int
    domain: str
    target_type: str
    target_id: int
    target_port: int
    status: str
    dns_ok: bool
    ownership_ok: bool
    ssl_ok: bool = False
    ssl_status: str = "pending"
    ssl_error: Optional[str] = None
    challenge_record: str          # имя TXT-записи, которую нужно создать
    verification_token: Optional[str]
    last_error: Optional[str]
    last_checked: Optional[str]
    url: str
    # ВМ, на которой домен в итоге оказывается. Для target_type == "vm" это
    # сам target_id, а для деплоя — ВМ, где он крутится.
    #
    # Нужно карточке ВМ. Она искала домены только по target_type == "vm" и не
    # находила ничего у приложений маркетплейса: тот создаёт СРАЗУ ДВЕ записи
    # с одним именем — VMTask и AppDeployment (см. api/marketplace.py), и в
    # списке целей имя появляется дважды. Выбрав «Приложение», пользователь
    # получал домен с target_type == "deployment", и карточка ВМ честно
    # писала «Домен не привязан», хотя домен ведёт именно на неё.
    vm_id: Optional[int] = None
    auto: Optional[bool] = None
    auto_detail: Optional[str] = None


def _vm_id_of(db, d: Domain) -> Optional[int]:
    """ВМ, на которую в итоге ведёт домен (через деплой, если он есть)."""
    if d.target_type == "vm":
        return d.target_id
    dep = db.query(AppDeployment).filter(AppDeployment.id == d.target_id).first()
    return dep.vm_id if dep else None


def _to_info(d: Domain, db=None) -> DomainInfo:
    ssl_ok = bool(getattr(d, "ssl_ok", False))
    raw_ssl_status = getattr(d, "ssl_status", None) or "pending"
    if ssl_ok:
        eff_ssl_status = "active"
    elif d.dns_ok and d.ownership_ok and raw_ssl_status == "pending":
        eff_ssl_status = "issuing"
    elif not (d.dns_ok and d.ownership_ok):
        eff_ssl_status = "pending"
    else:
        eff_ssl_status = raw_ssl_status

    return DomainInfo(
        id=d.id, domain=d.domain, target_type=d.target_type, target_id=d.target_id,
        target_port=d.target_port, status=d.status or "pending", dns_ok=bool(d.dns_ok),
        ownership_ok=bool(d.ownership_ok),
        ssl_ok=ssl_ok,
        ssl_status=eff_ssl_status,
        ssl_error=None if ssl_ok else getattr(d, "ssl_error", None),
        challenge_record=dsvc.challenge_record_name(d.domain),
        verification_token=d.verification_token,
        last_error=d.last_error, last_checked=d.last_checked.isoformat() if d.last_checked else None,
        url=f"https://{d.domain}",
        vm_id=_vm_id_of(db, d) if db is not None else None,
    )


def _owned(db, domain_id: int, user: User) -> Domain:
    d = db.query(Domain).filter(Domain.id == domain_id).first()
    if not d:
        raise HTTPException(status_code=404, detail="Домен не найден")
    if user.role != "admin" and d.owner_id != user.id:
        raise HTTPException(status_code=403, detail="Доступ запрещён")
    return d


def _apply_config(db, *, force_vm_sync: bool = False):
    # Сама логика — в сервисе: ровно то же самое делает фоновая
    # доперепроверка доменов в воркере (dsvc.autoverify_tick).
    try:
        return dsvc.apply_config(db, force_vm_sync=force_vm_sync)
    except TypeError:
        return dsvc.apply_config(db)


@router.get("/status")
def status_(request: Request, current_user: User = Depends(get_current_user)):
    """Статус прокси и данные для настройки DNS и выпуска SSL."""
    docker_cli = _docker()
    st = dsvc.caddy_status(docker_cli, host=host_for_links(request))
    st["acme_email"] = dsvc.acme_email()
    domains = dsvc.system_domains()
    st.update(domains)

    from app.services import dns_api
    st.update(dns_api.automation())

    db = None
    try:
        db = SessionLocal()
    except Exception:
        db = None

    try:
        env_prov, env_tok = dsvc.dns_provider()
        eff_prov, eff_tok = dsvc.dns_provider_with_db(db)
        if not st.get("dns_automation") and eff_tok:
            st["dns_automation"] = True
            st["dns_provider"] = eff_prov
            st["dns_provider_label"] = "Cloudflare" if eff_prov == "cloudflare" else "Timeweb Cloud"

        in_pytest = bool(os.environ.get("PYTEST_CURRENT_TEST"))
        sys_services = []
        for env, _upstream, label in dsvc.SYSTEM_SERVICES:
            dom_val = domains.get(env.lower(), "")
            item = {
                "key": env.lower(),
                "label": label,
                "domain": dom_val,
                "ssl_ok": False,
                "ssl_status": "pending",
                "ssl_detail": "",
            }
            if dom_val and not in_pytest:
                ssl_info = dsvc.check_ssl(dom_val, timeout=1.2, db=db, docker_client=docker_cli)
                item["ssl_ok"] = bool(ssl_info["ssl_ok"])
                item["ssl_status"] = ssl_info["ssl_status"]
                item["ssl_detail"] = ssl_info["ssl_detail"]
            sys_services.append(item)
        st["system_services"] = sys_services

        if current_user.role == "admin":
            from dns_manager.crypto import mask_token
            st["has_dns_token"] = bool(eff_tok)
            st["dns_token_source"] = "env" if env_tok else ("db" if eff_tok else "")
            st["masked_dns_token"] = mask_token(eff_tok) if eff_tok else ""
    finally:
        if db is not None:
            try:
                db.close()
            except Exception:
                pass
    return st


@router.get("", response_model=List[DomainInfo])
def list_domains(current_user: User = Depends(get_current_user)):
    db = SessionLocal()
    try:
        q = db.query(Domain)
        if current_user.role != "admin":
            q = q.filter(Domain.owner_id == current_user.id)
        rows = q.order_by(Domain.id.desc()).all()
        if not os.environ.get("PYTEST_CURRENT_TEST"):
            now = datetime.utcnow()
            for d in rows:
                if d.ownership_ok and d.dns_ok and not bool(getattr(d, "ssl_ok", False)):
                    age = (now - d.last_checked).total_seconds() if d.last_checked else 999
                    if age >= 10:
                        try:
                            dsvc.verify_domain_ssl(db, d)
                        except Exception as err:
                            logger.debug(f"list_domains ssl check {d.domain}: {err}")
        return [_to_info(d, db) for d in rows]
    finally:
        db.close()


@router.post("", response_model=DomainInfo, status_code=status.HTTP_201_CREATED)
def create_domain(req: DomainCreate, current_user: User = Depends(get_current_user)):
    name = req.domain.strip().lower().rstrip(".")
    if not dsvc.is_valid_domain(name):
        raise HTTPException(status_code=400, detail="Некорректное доменное имя")
    if req.target_type not in ("deployment", "vm"):
        raise HTTPException(status_code=400, detail="target_type должен быть deployment или vm")

    db = SessionLocal()
    try:
        if db.query(Domain).filter(Domain.domain == name).first():
            raise HTTPException(status_code=400, detail="Такой домен уже добавлен")

        # Проверяем цель и права на неё, определяем порт
        if req.target_type == "deployment":
            dep = db.query(AppDeployment).filter(AppDeployment.id == req.target_id).first()
            if not dep:
                raise HTTPException(status_code=404, detail="Деплой не найден")
            if current_user.role != "admin" and dep.owner_id != current_user.id:
                raise HTTPException(status_code=403, detail="Доступ к деплою запрещён")
            port = req.target_port or dep.app_port
        else:
            vm = db.query(VMTask).filter(VMTask.id == req.target_id).first()
            if not vm:
                raise HTTPException(status_code=404, detail="ВМ не найдена")
            if current_user.role != "admin" and vm.owner_id != current_user.id:
                raise HTTPException(status_code=403, detail="Доступ к ВМ запрещён")
            # Порт определяем сами, если его не указали явно. Раньше здесь был
            # отказ «Для ВМ укажите target_port», и пользователь должен был
            # знать, что Grafana слушает 3000, а Portainer — 9000. Это ровно
            # то же самое, что уже знает шаблон (см. os_profiles.template_port),
            # и спрашивать об этом незачем.
            port = req.target_port or dsvc.default_target_port(vm)

        dom = Domain(
            domain=name, target_type=req.target_type, target_id=req.target_id,
            target_port=port, owner_id=current_user.id, status="pending", dns_ok=False,
            ownership_ok=False, ssl_ok=False, ssl_status="pending",
            verification_token=dsvc.generate_verification_token(),
        )
        db.add(dom)
        db.commit()
        db.refresh(dom)

        # Заводим DNS-записи сами, если в .env есть токен провайдера. Раньше
        # здесь всё заканчивалось: пользователь шёл к регистратору и создавал
        # TXT и A руками, хотя токен той же зоны уже лежал в .env для ACME.
        #
        # Сразу проверять созданное бессмысленно — публичные резолверы увидят
        # запись через десятки секунд. Домен доводит до готовности фоновая
        # проверка в воркере (dsvc.autoverify_tick), а кнопка «Проверить»
        # остаётся для тех, кто не хочет ждать тика.
        from app.services import dns_api
        auto = dns_api.setup_records(dom.domain, dom.verification_token, dsvc.host_ip())
        if not auto.get("auto") and not auto.get("errors"):
            # Если в .env нет токена, но администратор настроил Timeweb в модуле dns_manager (БД)
            try:
                from dns_manager.infrastructure.sa_repositories import ProviderConfigRepository
                from dns_manager.tasks import handle_hosting_domain_event

                active_cfg = ProviderConfigRepository(db).get_active()
                if active_cfg and active_cfg.token:
                    ev_res = handle_hosting_domain_event(
                        fqdn=dom.domain,
                        challenge_fqdn=dsvc.challenge_record_name(dom.domain),
                        verification_token=dom.verification_token,
                        target_ip=dsvc.host_ip(),
                        db=db,
                    )
                    auto = {
                        "auto": bool(ev_res.get("auto")),
                        "provider": ev_res.get("provider", active_cfg.provider_type),
                        "steps": ev_res.get("steps", []),
                        "errors": [],
                        "reason": "",
                    }
            except Exception as dns_mgr_err:
                logger.warning(f"Автонастройка через dns_manager для {dom.domain}: {dns_mgr_err}")
                auto = {"auto": False, "steps": [], "errors": [str(dns_mgr_err)], "reason": str(dns_mgr_err)}
        if auto.get("auto"):
            logger.info(f"DNS-записи для {dom.domain} созданы автоматически: {'; '.join(auto['steps'])}")
            # Отражаем созданные записи и саму зону в реестре модуля dns_manager,
            # чтобы пользователь сразу видел их и управлял ими во вкладке «DNS-зоны (Timeweb)».
            try:
                from dns_manager.domain.models import DnsRecord, DnsZoneEntity, RecordType, SyncReport, SyncStatus, TriggerType, build_fqdn
                from dns_manager.infrastructure.sa_repositories import (
                    ProviderConfigRepository,
                    RecordRepository,
                    SyncResultRepository,
                    ZoneRepository,
                )
                from dns_manager.providers.factory import DnsProviderFactory

                active_cfg = ProviderConfigRepository(db).get_active()
                if active_cfg and active_cfg.token:
                    prov = DnsProviderFactory.create(active_cfg)
                    zname = prov.zone_for(dom.domain)
                    if zname:
                        z_repo = ZoneRepository(db)
                        r_repo = RecordRepository(db)
                        zone_ent = z_repo.get_by_name(zname)
                        if zone_ent is None:
                            zone_ent = z_repo.save(
                                DnsZoneEntity(
                                    name=zname,
                                    connection_id=active_cfg.id,
                                    auto_sync=True,
                                    sync_interval_min=15,
                                    last_sync_status=SyncStatus.SYNCED.value,
                                )
                            )
                        for rem_rec in prov.list_records(zname):
                            r_repo.save_synced_record(zone_ent.id, rem_rec, SyncStatus.SYNCED.value)
                        z_repo.mark_synced(zone_ent.id, SyncStatus.SYNCED.value)
                        SyncResultRepository(db).save_report(
                            zone_ent.id,
                            SyncReport(
                                zone_name=zname,
                                trigger_type=TriggerType.EVENT.value,
                                status="success",
                                created_cnt=len(auto.get("steps") or []),
                                http_status=200,
                                summary={"trigger": "domain_attached", "fqdn": dom.domain},
                            ),
                        )
            except Exception as mirror_err:
                logger.debug(f"Пропуск синхронизации зоны в dns_manager для {dom.domain}: {mirror_err}")
        elif auto.get("errors"):
            logger.warning(f"Автонастройка DNS для {dom.domain} не удалась: {auto['reason']}")

        info = _to_info(dom, db)
        info.auto = bool(auto.get("auto"))
        info.auto_detail = "; ".join(auto.get("steps") or []) or auto.get("reason") or None
        return info
    finally:
        db.close()


@router.post("/{domain_id}/verify")
def verify_domain(domain_id: int, request: Request, current_user: User = Depends(get_current_user)):
    """Проверяет A-запись и, если всё верно, включает домен в конфиг Caddy
    (после этого Caddy сам выпустит сертификат Let's Encrypt)."""
    db = SessionLocal()
    try:
        dom = _owned(db, domain_id, current_user)

        # Тот же адрес, что панель показывает в подсказке «A @ → ...». Если
        # сверять с другим, пользователь пропишет ровно то, что ему показали,
        # а проверка всё равно не пройдёт.
        expected = host_for_links(request)

        # 1) Владение доменом (TXT), 2) маршрутизация (A-запись).
        # Порядок важен: пока владение не доказано, домен в конфиг не попадает,
        # даже если A-запись уже указывает на этот сервер.
        res = dsvc.verify_domain_row(db, dom, expected)
        ready, own_ok = res["ready"], res["ownership_ok"]

        if ready:
            applied = _apply_config(db, force_vm_sync=True)
            ssl_res = dsvc.verify_domain_ssl(db, dom)
        else:
            applied = {
                "applied": False,
                "reason": "Владение доменом не подтверждено" if not own_ok else "DNS не подтверждён",
            }
            ssl_res = {
                "ssl_ok": False,
                "ssl_status": "pending",
                "ssl_detail": "Сначала необходимо подтвердить TXT и A-записи DNS",
            }
        db.refresh(dom)
        return {
            **{k: v for k, v in res.items() if k != "ready"},
            "expected_ip": expected,
            "challenge_record": dsvc.challenge_record_name(dom.domain),
            "verification_token": dom.verification_token,
            "ssl_ok": bool(ssl_res.get("ssl_ok", False)),
            "ssl_status": ssl_res.get("ssl_status", "pending"),
            "ssl_detail": ssl_res.get("ssl_detail"),
            **applied,
        }
    finally:
        db.close()


@router.post("/reapply")
def reapply(current_user: User = Depends(get_current_user)):
    """Пересобрать и применить конфиг (например, после смены IP ВМ)."""
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Только для администратора")
    db = SessionLocal()
    try:
        return _apply_config(db, force_vm_sync=True)
    finally:
        db.close()


@router.post("/sync-system")
def sync_system_domains(
    payload: Optional[SystemDomainsUpdate] = None,
    current_user: User = Depends(get_current_user),
):
    """Проверяет и сохраняет служебные домены установки + токен DNS в .env и БД,
    создаёт A-записи в Timeweb/Cloudflare, импортирует зоны в dns_manager и перезагружает Caddy."""
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Только для администратора")

    db = SessionLocal()
    try:
        env_updates = {}
        if payload is not None:
            domain_map = {
                "PANEL_DOMAIN": payload.panel_domain,
                "MAIL_DOMAIN": payload.mail_domain,
                "STORAGE_DOMAIN": payload.storage_domain,
                "RABBITMQ_DOMAIN": payload.rabbitmq_domain,
            }
            for env_key, raw_dom in domain_map.items():
                if raw_dom is None:
                    continue
                cleaned_dom = raw_dom.strip().lower().rstrip(".")
                if cleaned_dom and not dsvc.is_valid_domain(cleaned_dom):
                    raise HTTPException(status_code=400, detail=f"Некорректное доменное имя: {raw_dom}")
                env_updates[env_key] = cleaned_dom

            if payload.acme_email is not None:
                env_updates["ACME_EMAIL"] = payload.acme_email.strip()

            if payload.dns_token is not None:
                clean_tok = "".join(payload.dns_token.split())
                prov_name = (payload.dns_provider or "timeweb").strip().lower()
                if prov_name not in ("timeweb", "cloudflare"):
                    raise HTTPException(status_code=400, detail=f"Неподдерживаемый провайдер: {prov_name}")
                if clean_tok:
                    from dns_manager.domain.exceptions import DnsAuthError, DnsProviderApiError
                    from dns_manager.domain.models import ProviderConfigEntity
                    from dns_manager.infrastructure.sa_repositories import ProviderConfigRepository
                    from dns_manager.providers.factory import DnsProviderFactory

                    temp_cfg = ProviderConfigEntity(
                        name=f"{prov_name.capitalize()} (.env)",
                        provider_type=prov_name,
                        token=clean_tok,
                        timeout_sec=10.0,
                        max_retries=2,
                        is_active=True,
                    )
                    try:
                        prov_client = DnsProviderFactory.create(temp_cfg)
                        prov_client.zones()
                    except DnsAuthError as aerr:
                        raise HTTPException(status_code=400, detail=str(aerr))
                    except DnsProviderApiError as perr:
                        raise HTTPException(status_code=502, detail=str(perr))

                    if prov_name == "cloudflare":
                        env_updates["CLOUDFLARE_DNS_API_TOKEN"] = clean_tok
                    else:
                        env_updates["TIMEWEB_DNS_API_TOKEN"] = clean_tok

                    p_repo = ProviderConfigRepository(db)
                    active_cfg = p_repo.get_active()
                    p_repo.save(
                        ProviderConfigEntity(
                            id=active_cfg.id if active_cfg and active_cfg.provider_type == prov_name else None,
                            name=active_cfg.name if active_cfg and active_cfg.provider_type == prov_name else (
                                "Timeweb Cloud (из .env)" if prov_name == "timeweb" else "Cloudflare DNS (из .env)"
                            ),
                            provider_type=prov_name,
                            token=clean_tok,
                            timeout_sec=active_cfg.timeout_sec if active_cfg else 10.0,
                            max_retries=active_cfg.max_retries if active_cfg else 3,
                            is_active=True,
                            created_by_id=current_user.id,
                        )
                    )

        if env_updates:
            dsvc.update_repo_env_vars(env_updates)
            for _sdom in dsvc.system_domains().values():
                if _sdom:
                    dsvc._record_acme_retry(_sdom)

        res = dsvc.sync_system_domains_dns(db)
        return res
    finally:
        db.close()


@router.post("/retry-ssl")
def retry_ssl_endpoint(
    req: RetrySslRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Перезапускает выпуск SSL-сертификата для служебного (.env) или клиентского домена:
    актуализирует DNS, сбрасывает очередь ожидания CertMagic в Caddy и старые ошибки логов."""
    db = SessionLocal()
    try:
        target_domain = (req.domain or "").strip().lower().rstrip(".")
        dom_row = None
        if req.domain_id is not None:
            dom_row = _owned(db, req.domain_id, current_user)
            target_domain = dom_row.domain
        elif target_domain:
            sys_set = {v.strip().lower().rstrip(".") for v in dsvc.system_domains().values() if v}
            if target_domain in sys_set:
                if current_user.role != "admin":
                    raise HTTPException(status_code=403, detail="Только администратор может управлять служебными доменами")
            else:
                dom_row = db.query(Domain).filter(Domain.domain == target_domain).first()
                if not dom_row:
                    raise HTTPException(status_code=404, detail="Домен не найден")
                if current_user.role != "admin" and dom_row.owner_id != current_user.id:
                    raise HTTPException(status_code=403, detail="Доступ запрещён")
        else:
            raise HTTPException(status_code=400, detail="Укажите domain или domain_id")

        # Если запрос к API пришёл через сам прокси Caddy (по одному из HTTPS-доменов),
        # пересоздание контейнера aegis-caddy выполняем отложенно через 0.35с,
        # чтобы HTTP-ответ успел вернуться браузеру без обрыва соединения.
        req_host = (request.headers.get("host") or "").split(":", 1)[0].strip().lower()
        active_caddy_domains = {
            v.strip().lower().rstrip(".") for v in dsvc.system_domains().values() if v
        } | {
            r.domain.lower() for r in db.query(Domain).filter(Domain.dns_ok == True).all()  # noqa: E712
        }
        via_caddy = bool(req_host and req_host in active_caddy_domains)

        expected = host_for_links(request)
        return dsvc.retry_ssl_issuance(
            db,
            target_domain,
            expected_ip=expected,
            async_recreate=via_caddy,
        )
    finally:
        db.close()


@router.delete("/{domain_id}", status_code=status.HTTP_200_OK)
def delete_domain(domain_id: int, current_user: User = Depends(get_current_user)):
    db = SessionLocal()
    try:
        dom = _owned(db, domain_id, current_user)
        name = dom.domain
        db.delete(dom)
        db.commit()
        _apply_config(db)
        # Убираем и сертификат: Caddy сам его из тома не вычищает, и файлы
        # удалённых доменов копились там неделями. Порядок важен — сначала
        # конфиг без домена, потом чистка, иначе Caddy тут же выпустит его
        # заново.
        cert = dsvc.remove_certificate(name)
        return {"status": "deleted", "id": domain_id, "certificate_removed": cert.get("removed", False)}
    finally:
        db.close()
