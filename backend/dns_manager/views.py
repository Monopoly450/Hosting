"""Классовые представления Django 4.2 (CBV) с проверкой ролей и прав доступа (views.py).

Представления не содержат SQL-запросов и прямых сетевых вызовов к Timeweb:
они принимают проверенные параметры из форм, делегируют выполнение фасаду
DnsManagementService и формируют контекст уведомлений Django messages.
"""

import json
import os
from typing import Any, Dict, Optional

from .domain.exceptions import (
    DnsAuthError,
    DnsConflictError,
    DnsPermissionError,
    DnsProviderApiError,
    DnsRateLimitError,
    DnsTransientError,
    DnsValidationError,
    DnsZoneNotFoundError,
)
from .domain.models import RecordType, SyncStatus, TriggerType
from .forms import DnsRecordForm, DnsZoneForm, SyncTriggerForm, TimewebConnectionForm
from .providers.factory import DnsProviderFactory
from .services.rbac import (
    ALL_DNS_GROUPS,
    PERM_MANAGE_PROVIDERS,
    PERM_MANAGE_RECORDS,
    PERM_MANAGE_ROLES,
    PERM_MANAGE_SCHEDULE,
    PERM_SYNC_MANUAL,
    PERM_VIEW_LOGS,
    PERM_VIEW_ZONES,
    ROLE_VIEWER,
    UserContext,
)

from ._django_boot import ensure_django_ready

if ensure_django_ready():
    from django.contrib import messages
    from django.contrib.auth.mixins import LoginRequiredMixin, PermissionRequiredMixin
    from django.http import HttpRequest, HttpResponse, HttpResponseForbidden, JsonResponse
    from django.shortcuts import redirect, render
    from django.utils.decorators import method_decorator
    from django.views import View
    from django.views.decorators.csrf import csrf_exempt
    from django.views.generic import DetailView, ListView, TemplateView

    from .models import DJANGO_ORM_AVAILABLE, DnsInAppNotification, DnsZone
    from .repositories import build_django_dns_service
else:  # pragma: no cover
    DJANGO_ORM_AVAILABLE = False


def build_user_context_from_django_user(user: Any, ip_address: str = "127.0.0.1") -> UserContext:
    """Формирует унифицированный UserContext из объекта пользователя и групп Django."""
    if user is None or not getattr(user, "is_authenticated", False):
        return UserContext.from_groups(user_id=None, username="anonymous", groups=(), ip_address=ip_address)
    groups = [g.name for g in user.groups.all()] if hasattr(user, "groups") else []
    if not groups and not getattr(user, "is_superuser", False):
        groups = [ROLE_VIEWER]
    return UserContext.from_groups(
        user_id=getattr(user, "id", None),
        username=getattr(user, "username", "user"),
        groups=groups,
        is_superuser=bool(getattr(user, "is_superuser", False)),
        ip_address=ip_address,
    )


if DJANGO_ORM_AVAILABLE:

    def _client_ip(request: HttpRequest) -> str:
        xff = request.META.get("HTTP_X_FORWARDED_FOR", "")
        if xff:
            return xff.split(",")[0].strip()
        return request.META.get("REMOTE_ADDR", "127.0.0.1")


    def dns_header_context(request: HttpRequest) -> Dict[str, Any]:
        """Контекстный процессор шапки: баннер проблемных зон и колокольчик оповещений."""
        if not getattr(request, "user", None) or not request.user.is_authenticated:
            return {}
        try:
            problem_zones = list(
                DnsZone.objects.filter(
                    is_active=True,
                    last_sync_status__in=[SyncStatus.SYNC_ERROR.value, SyncStatus.AUTH_ERROR.value],
                )
            )
            unread_cnt = DnsInAppNotification.objects.filter(is_read=False).count()
            actor = build_user_context_from_django_user(request.user, _client_ip(request))
            return {
                "dns_problem_zones": problem_zones,
                "dns_problem_zones_count": len(problem_zones),
                "dns_unread_notifications": unread_cnt,
                "dns_actor": actor,
                "dns_perms": actor.permissions(),
            }
        except Exception:
            return {}


    class DnsRoleAccessMixin(LoginRequiredMixin, PermissionRequiredMixin):
        """Миксин проверки групповых прав Django с записью отказов HTTP 403 в UserAuditLog."""

        required_dns_perm: str = PERM_VIEW_ZONES
        audit_action: str = "access_view"

        def get_service(self):
            return build_django_dns_service()

        def get_actor(self) -> UserContext:
            return build_user_context_from_django_user(self.request.user, _client_ip(self.request))

        def has_permission(self) -> bool:
            actor = self.get_actor()
            if actor.has_perm(self.required_dns_perm):
                return True
            svc = self.get_service()
            svc.audit.record(
                actor,
                action_type=self.audit_action,
                target_object=self.request.path,
                is_allowed=False,
                details=f"Отказ доступа на уровне представления (требуется {self.required_dns_perm})",
            )
            return False

        def handle_no_permission(self) -> HttpResponse:
            if not self.request.user.is_authenticated:
                return super().handle_no_permission()
            return HttpResponseForbidden(
                "403 Доступ запрещён: ваша ролевая группа не обладает необходимыми правами."
            )


    class ZoneListView(DnsRoleAccessMixin, ListView):
        """Реестр доменных зон и создание новой зоны."""

        template_name = "dns_manager/zone_list.html"
        context_object_name = "zones"
        required_dns_perm = PERM_VIEW_ZONES
        audit_action = "view_zone_list"

        def get_queryset(self):
            svc = self.get_service()
            return svc.list_zones(self.get_actor())

        def get_context_data(self, **kwargs: Any) -> Dict[str, Any]:
            ctx = super().get_context_data(**kwargs)
            ctx["zone_form"] = DnsZoneForm()
            ctx["providers"] = self.get_service().provider_repo.list_all()
            return ctx

        def post(self, request: HttpRequest, *args: Any, **kwargs: Any) -> HttpResponse:
            svc = self.get_service()
            actor = self.get_actor()
            form = DnsZoneForm(request.POST)
            if not form.is_valid():
                messages.error(request, "Проверьте корректность параметров доменной зоны.")
                return render(
                    request,
                    self.template_name,
                    {
                        "zones": svc.list_zones(actor),
                        "zone_form": form,
                        "providers": svc.provider_repo.list_all(),
                    },
                    status=400,
                )
            try:
                conn = form.cleaned_data.get("connection")
                zone = svc.create_or_update_zone(
                    actor,
                    name=form.cleaned_data["name"],
                    connection_id=conn.id if conn else None,
                    auto_sync=form.cleaned_data["auto_sync"],
                    sync_interval_min=form.cleaned_data["sync_interval_min"],
                    is_active=form.cleaned_data["is_active"],
                )
                messages.success(request, f"Доменная зона {zone.name} сохранена.")
                return redirect("dns_zone_detail", zone_id=zone.id)
            except DnsPermissionError as perr:
                return HttpResponseForbidden(str(perr))


    class ZoneDetailView(DnsRoleAccessMixin, DetailView):
        """Таблица ресурсных записей выбранной доменной зоны с поиском и фильтрацией."""

        template_name = "dns_manager/zone_detail.html"
        required_dns_perm = PERM_VIEW_ZONES
        audit_action = "view_zone_detail"

        def get(self, request: HttpRequest, zone_id: int, *args: Any, **kwargs: Any) -> HttpResponse:
            svc = self.get_service()
            zone = svc.zone_repo.get_by_id(zone_id)
            if zone is None:
                return HttpResponse("Доменная зона не найдена", status=404)
            records = svc.record_repo.list_rows_by_zone(zone_id)
            rtype_filter = (request.GET.get("type") or "").strip().upper()
            search_q = (request.GET.get("q") or "").strip().lower()
            if rtype_filter:
                records = [r for r in records if r["type"] == rtype_filter]
            if search_q:
                records = [
                    r for r in records
                    if search_q in r["fqdn"].lower() or search_q in r["value"].lower()
                ]
            sync_results = svc.sync_result_repo.list_recent(limit=10, zone_id=zone_id)
            return render(
                request,
                self.template_name,
                {
                    "zone": zone,
                    "records": records,
                    "record_types": [t.value for t in RecordType],
                    "selected_type": rtype_filter,
                    "search_q": search_q,
                    "sync_results": sync_results,
                    "sync_form": SyncTriggerForm(),
                },
            )


    class RecordCreateView(DnsRoleAccessMixin, View):
        """Классовое представление создания DNS-записи."""

        template_name = "dns_manager/record_form.html"
        required_dns_perm = PERM_MANAGE_RECORDS
        audit_action = "create_record"

        def get(self, request: HttpRequest, zone_id: int) -> HttpResponse:
            svc = self.get_service()
            zone = svc.zone_repo.get_by_id(zone_id)
            if zone is None:
                return HttpResponse("Доменная зона не найдена", status=404)
            form = DnsRecordForm(zone_name=zone.name, existing_records=zone.records)
            return render(
                request,
                self.template_name,
                {
                    "zone": zone,
                    "form": form,
                    "record_types": [t.value for t in RecordType],
                    "is_edit": False,
                },
            )

        def post(self, request: HttpRequest, zone_id: int) -> HttpResponse:
            svc = self.get_service()
            zone = svc.zone_repo.get_by_id(zone_id)
            if zone is None:
                return HttpResponse("Доменная зона не найдена", status=404)
            form = DnsRecordForm(
                request.POST,
                zone_name=zone.name,
                existing_records=zone.records,
            )
            if not form.is_valid() or form.domain_record is None:
                return render(
                    request,
                    self.template_name,
                    {
                        "zone": zone,
                        "form": form,
                        "record_types": [t.value for t in RecordType],
                        "is_edit": False,
                    },
                    status=400,
                )
            try:
                res = svc.save_record(self.get_actor(), zone_id, form.domain_record)
                messages.success(request, res.message)
            except DnsAuthError as aerr:
                messages.error(
                    request,
                    f"Ошибка токена Timeweb: {aerr}. Проверьте раздел «Подключение к Timeweb».",
                )
            except (DnsRateLimitError, DnsTransientError, DnsProviderApiError) as terr:
                messages.warning(
                    request,
                    f"Внешний API Timeweb временно недоступен (попыток: {terr.attempts}): {terr}. "
                    f"Запись сохранена в PostgreSQL со статусом ожидания повторной отправки.",
                )
            return redirect("dns_zone_detail", zone_id=zone_id)


    class RecordUpdateView(DnsRoleAccessMixin, View):
        """Классовое представление редактирования существующей DNS-записи."""

        template_name = "dns_manager/record_form.html"
        required_dns_perm = PERM_MANAGE_RECORDS
        audit_action = "update_record"

        def get(self, request: HttpRequest, zone_id: int, record_id: int) -> HttpResponse:
            svc = self.get_service()
            zone = svc.zone_repo.get_by_id(zone_id)
            rec = svc.record_repo.get_by_id(record_id)
            if zone is None or rec is None:
                return HttpResponse("Запись не найдена", status=404)
            form = DnsRecordForm(
                initial={
                    "record_type": rec.rtype_str,
                    "subdomain": rec.subdomain,
                    "value": rec.value,
                    "ttl": rec.ttl,
                    "priority": rec.priority,
                    "weight": rec.weight,
                    "port": rec.port,
                },
                zone_name=zone.name,
                existing_records=zone.records,
                ignore_local_id=record_id,
                ignore_remote_id=rec.remote_id,
            )
            return render(
                request,
                self.template_name,
                {
                    "zone": zone,
                    "form": form,
                    "record_types": [t.value for t in RecordType],
                    "is_edit": True,
                    "record_id": record_id,
                },
            )

        def post(self, request: HttpRequest, zone_id: int, record_id: int) -> HttpResponse:
            svc = self.get_service()
            zone = svc.zone_repo.get_by_id(zone_id)
            rec = svc.record_repo.get_by_id(record_id)
            if zone is None or rec is None:
                return HttpResponse("Запись не найдена", status=404)
            form = DnsRecordForm(
                request.POST,
                zone_name=zone.name,
                existing_records=zone.records,
                ignore_local_id=record_id,
                ignore_remote_id=rec.remote_id,
            )
            if not form.is_valid() or form.domain_record is None:
                return render(
                    request,
                    self.template_name,
                    {
                        "zone": zone,
                        "form": form,
                        "record_types": [t.value for t in RecordType],
                        "is_edit": True,
                        "record_id": record_id,
                    },
                    status=400,
                )
            try:
                res = svc.save_record(
                    self.get_actor(),
                    zone_id,
                    form.domain_record,
                    record_id=record_id,
                )
                messages.success(request, res.message)
            except DnsAuthError as aerr:
                messages.error(request, f"Ошибка токена Timeweb: {aerr}")
            except DnsProviderApiError as terr:
                messages.warning(
                    request,
                    f"Сбой связи с Timeweb (попыток: {terr.attempts}): {terr}. "
                    f"Изменение сохранено локально в PostgreSQL.",
                )
            return redirect("dns_zone_detail", zone_id=zone_id)


    class RecordDeleteView(DnsRoleAccessMixin, View):
        """Классовое представление удаления DNS-записи."""

        required_dns_perm = PERM_MANAGE_RECORDS
        audit_action = "delete_record"

        def post(self, request: HttpRequest, zone_id: int, record_id: int) -> HttpResponse:
            svc = self.get_service()
            try:
                res = svc.delete_record(self.get_actor(), zone_id, record_id)
                messages.success(request, res.message)
            except DnsProviderApiError as err:
                messages.error(request, f"Не удалось удалить запись в Timeweb: {err}")
            return redirect("dns_zone_detail", zone_id=zone_id)


    class SyncZoneView(DnsRoleAccessMixin, View):
        """Ручной запуск полной синхронизации доменной зоны с провайдером Timeweb."""

        required_dns_perm = PERM_SYNC_MANUAL
        audit_action = "sync_zone"

        def post(self, request: HttpRequest, zone_id: int) -> HttpResponse:
            svc = self.get_service()
            report = svc.sync_zone(self.get_actor(), zone_id, trigger_type=TriggerType.MANUAL.value)
            if report.status == "success":
                messages.success(
                    request,
                    f"Синхронизация зоны {report.zone_name} завершена успешно: "
                    f"создано {report.created_cnt}, обновлено {report.updated_cnt}, "
                    f"удалено {report.deleted_cnt}, без изменений {report.unchanged_cnt}.",
                )
            elif report.http_status in (401, 403):
                messages.error(
                    request,
                    f"Ошибка токена Timeweb ({report.http_status}): {report.error_text}. "
                    f"Обновите ключ в разделе «Подключение к Timeweb».",
                )
            else:
                messages.warning(
                    request,
                    f"Сбой связи с Timeweb после {report.attempts} попыток: {report.error_text}. "
                    f"Все локальные данные в PostgreSQL сохранены.",
                )
            return redirect("dns_zone_detail", zone_id=zone_id)


    class ProviderConfigView(DnsRoleAccessMixin, TemplateView):
        """Раздел настройки подключений и зашифрованного токена Timeweb."""

        template_name = "dns_manager/provider_config.html"
        required_dns_perm = PERM_MANAGE_PROVIDERS
        audit_action = "manage_providers"

        def get_context_data(self, **kwargs: Any) -> Dict[str, Any]:
            ctx = super().get_context_data(**kwargs)
            svc = self.get_service()
            ctx["connections"] = svc.provider_repo.list_all()
            ctx["available_providers"] = DnsProviderFactory.available_providers()
            edit_id = self.request.GET.get("edit")
            editing_cfg = svc.provider_repo.get_by_id(int(edit_id)) if edit_id and edit_id.isdigit() else None
            ctx["editing_cfg"] = editing_cfg
            if editing_cfg:
                ctx["form"] = TimewebConnectionForm(
                    initial={
                        "name": editing_cfg.name,
                        "provider_type": editing_cfg.provider_type,
                        "timeout_sec": editing_cfg.timeout_sec,
                        "max_retries": editing_cfg.max_retries,
                        "is_active": editing_cfg.is_active,
                    }
                )
            else:
                ctx["form"] = TimewebConnectionForm()
            return ctx

        def post(self, request: HttpRequest, *args: Any, **kwargs: Any) -> HttpResponse:
            svc = self.get_service()
            form = TimewebConnectionForm(request.POST)
            raw_cid = (request.POST.get("config_id") or "").strip()
            config_id = int(raw_cid) if raw_cid.isdigit() else None
            if not form.is_valid():
                messages.error(request, "Проверьте параметры подключения к провайдеру.")
                return render(
                    request,
                    self.template_name,
                    {
                        "connections": svc.provider_repo.list_all(),
                        "available_providers": DnsProviderFactory.available_providers(),
                        "editing_cfg": svc.provider_repo.get_by_id(config_id) if config_id else None,
                        "form": form,
                    },
                    status=400,
                )
            clean_tok = "".join((form.cleaned_data.get("token") or "").split())
            saved = svc.save_provider_config(
                self.get_actor(),
                config_id=config_id,
                name=form.cleaned_data["name"],
                provider_type=form.cleaned_data["provider_type"],
                token=clean_tok,
                timeout_sec=form.cleaned_data["timeout_sec"],
                max_retries=form.cleaned_data["max_retries"],
                is_active=form.cleaned_data["is_active"],
            )
            if saved.is_active and clean_tok:
                try:
                    import os
                    from app.services import domains as dsvc
                    if os.path.isfile(dsvc.REPO_ENV_PATH):
                        env_key = "CLOUDFLARE_DNS_API_TOKEN" if saved.provider_type == "cloudflare" else "TIMEWEB_DNS_API_TOKEN"
                        dsvc.update_repo_env_vars({env_key: clean_tok})
                except Exception:
                    pass
            messages.success(
                request,
                f"Подключение «{saved.name}» сохранено (токен зашифрован Fernet).",
            )
            return redirect("dns_provider_config")


    class ProviderTestView(DnsRoleAccessMixin, View):
        """Проверка связи с аккаунтом Timeweb одной кнопкой."""

        required_dns_perm = PERM_MANAGE_PROVIDERS
        audit_action = "test_provider"

        def post(self, request: HttpRequest, *args: Any, **kwargs: Any) -> HttpResponse:
            svc = self.get_service()
            conn_id = request.POST.get("connection_id")
            try:
                res = svc.test_connection(
                    self.get_actor(),
                    int(conn_id) if conn_id else None,
                )
                messages.success(
                    request,
                    f"Связь с {res['provider_label']} установлена! Доступно доменных зон: {res['zones_count']}.",
                )
            except DnsProviderApiError as err:
                messages.error(request, f"Проверка связи завершилась ошибкой: {err}")
            return redirect("dns_provider_config")


    class ProviderDeleteView(DnsRoleAccessMixin, View):
        """Удаление сохранённого подключения провайдера (кроме основного из .env)."""

        required_dns_perm = PERM_MANAGE_PROVIDERS
        audit_action = "delete_provider"

        def post(self, request: HttpRequest, config_id: int, *args: Any, **kwargs: Any) -> HttpResponse:
            svc = self.get_service()
            try:
                res = svc.delete_provider_config(self.get_actor(), config_id)
                messages.success(request, f"Подключение «{res['deleted_name']}» удалено.")
            except (DnsValidationError, DnsZoneNotFoundError) as err:
                messages.error(request, str(err))
            return redirect("dns_provider_config")


    class LogListView(DnsRoleAccessMixin, TemplateView):
        """Раздел истории операций (DnsChangeLog), отчётов SyncResult и аудита UserAuditLog."""

        template_name = "dns_manager/logs.html"
        required_dns_perm = PERM_VIEW_LOGS
        audit_action = "view_logs"

        def get_context_data(self, **kwargs: Any) -> Dict[str, Any]:
            ctx = super().get_context_data(**kwargs)
            svc = self.get_service()
            actor = self.get_actor()
            logs = svc.list_logs(actor, limit=100)
            ctx["change_logs"] = logs["change_logs"]
            ctx["sync_results"] = logs["sync_results"]
            ctx["audit_logs"] = logs["audit_logs"] if actor.has_perm(PERM_MANAGE_ROLES) else []
            ctx["notifications"] = (
                svc.notification_repo.list_recent(limit=30)
                if svc.notification_repo
                else []
            )
            ctx["all_groups"] = ALL_DNS_GROUPS
            return ctx


    @method_decorator(csrf_exempt, name="dispatch")
    class InternalHostingUpsertView(View):
        """Защищённый сервисный эндпоинт для автоматического создания записей панелью хостинга."""

        def post(self, request: HttpRequest, *args: Any, **kwargs: Any) -> HttpResponse:
            expected_secret = os.getenv("ADMIN_TOKEN", "")
            provided = request.headers.get("X-Admin-Token", "")
            if not expected_secret or provided != expected_secret:
                return JsonResponse({"detail": "Неверный сервисный ключ"}, status=403)
            try:
                data = json.loads(request.body.decode("utf-8") or "{}")
                svc = build_django_dns_service()
                res = svc.apply_hosting_domain_event(
                    fqdn=data["fqdn"],
                    challenge_fqdn=data["challenge_fqdn"],
                    verification_token=data["verification_token"],
                    target_ip=data["target_ip"],
                )
                return JsonResponse(res)
            except (DnsValidationError, DnsConflictError, DnsZoneNotFoundError, KeyError) as err:
                return JsonResponse({"auto": False, "error": str(err)}, status=400)
            except DnsProviderApiError as err:
                return JsonResponse({"auto": False, "error": str(err)}, status=502)
