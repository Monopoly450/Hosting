"""Объектные классы форм ввода и валидации пользовательских параметров (forms.py).

Реализует TimewebConnectionForm, DnsZoneForm, DnsRecordForm и SyncTriggerForm:
- делегирует проверку формата в DnsValidatorRegistry и конфликтов в ZoneConflictChecker;
- динамически контролирует обязательность числовых полей priority (MX/SRV), weight и port (SRV);
- привязывает перехваченные исключения DnsValidationError и DnsConflictError к конкретным полям формы.
"""

from typing import Any, Dict, List, Optional, Sequence

from .domain.exceptions import DnsConflictError, DnsValidationError
from .domain.models import (
    DnsRecord,
    RecordType,
    TriggerType,
    build_fqdn,
    normalize_fqdn,
    normalize_subdomain,
)
from .domain.validators import DnsValidatorRegistry, ZoneConflictChecker
from .providers.factory import DnsProviderFactory

from ._django_boot import ensure_django_ready

if ensure_django_ready():
    from django import forms as dj_forms

    from .models import DJANGO_ORM_AVAILABLE, DnsRecordModel, DnsZone, TimewebConnection
else:  # pragma: no cover
    dj_forms = None  # type: ignore[assignment]
    DJANGO_ORM_AVAILABLE = False


def _parse_optional_int(raw: Any, field_name: str, errors: Dict[str, List[str]]) -> Optional[int]:
    if raw is None or str(raw).strip() == "":
        return None
    try:
        return int(str(raw).strip())
    except (TypeError, ValueError):
        errors.setdefault(field_name, []).append("Введите целое число")
        return None


def validate_record_payload(
    raw_data: Dict[str, Any],
    *,
    zone_name: str,
    existing_records: Sequence[DnsRecord] = (),
    ignore_local_id: Optional[int] = None,
    ignore_remote_id: Optional[str] = None,
) -> tuple[Optional[DnsRecord], Dict[str, List[str]]]:
    """Единая логика очистки полей формы DNS-записи с делегированием в доменное ядро."""
    errors: Dict[str, List[str]] = {}
    z_clean = normalize_fqdn(zone_name)
    rtype_raw = str(raw_data.get("record_type") or raw_data.get("rtype") or "").strip().upper()
    try:
        rtype = RecordType(rtype_raw)
    except ValueError:
        errors.setdefault("record_type", []).append(f"Неподдерживаемый тип DNS-записи: '{rtype_raw}'")
        return None, errors

    subdomain = normalize_subdomain(raw_data.get("subdomain", "@"), z_clean)
    value = str(raw_data.get("value") or "").strip()
    ttl = _parse_optional_int(raw_data.get("ttl", 300), "ttl", errors)
    priority = _parse_optional_int(raw_data.get("priority"), "priority", errors)
    weight = _parse_optional_int(raw_data.get("weight"), "weight", errors)
    port = _parse_optional_int(raw_data.get("port"), "port", errors)

    # Динамический сброс неприменимых дополнительных полей
    if rtype not in (RecordType.MX, RecordType.SRV):
        priority = None
    if rtype != RecordType.SRV:
        weight = None
        port = None

    if rtype == RecordType.MX and priority is None and "priority" not in errors:
        errors.setdefault("priority", []).append("Для MX-записи необходимо указать приоритет (0..65535)")
    if rtype == RecordType.SRV:
        if priority is None and "priority" not in errors:
            errors.setdefault("priority", []).append("Для SRV-записи обязателен приоритет (0..65535)")
        if weight is None and "weight" not in errors:
            errors.setdefault("weight", []).append("Для SRV-записи обязателен вес (0..65535)")
        if port is None and "port" not in errors:
            errors.setdefault("port", []).append("Для SRV-записи обязателен порт (1..65535)")

    if errors:
        return None, errors

    record = DnsRecord(
        fqdn=build_fqdn(subdomain, z_clean),
        subdomain=subdomain,
        rtype=rtype,
        value=value,
        ttl=ttl if ttl is not None else 300,
        priority=priority,
        weight=weight,
        port=port,
        remote_id=raw_data.get("remote_id"),
        local_id=ignore_local_id,
    )

    try:
        DnsValidatorRegistry().validate(record)
        ZoneConflictChecker().check(
            record,
            existing_records,
            ignore_local_id=ignore_local_id,
            ignore_remote_id=ignore_remote_id,
        )
    except DnsValidationError as verr:
        target_field = verr.field if verr.field in (
            "subdomain",
            "value",
            "ttl",
            "priority",
            "weight",
            "port",
            "record_type",
        ) else "value"
        errors.setdefault(target_field, []).append(verr.message)
        return None, errors
    except DnsConflictError as cerr:
        errors.setdefault("subdomain", []).append(str(cerr))
        return None, errors

    return record, errors


class _StandaloneBaseForm:
    """Базовый объектный интерфейс формы (совместим с контрактом Django Form/ModelForm)."""

    def __init__(self, data: Optional[Dict[str, Any]] = None) -> None:
        self.data: Dict[str, Any] = dict(data or {})
        self.cleaned_data: Dict[str, Any] = {}
        self._errors: Dict[str, List[str]] = {}
        self._validated = False

    def add_error(self, field: Optional[str], message: str) -> None:
        key = field or "__all__"
        self._errors.setdefault(key, []).append(message)

    @property
    def errors(self) -> Dict[str, List[str]]:
        if not self._validated:
            self.is_valid()
        return self._errors

    def clean(self) -> Dict[str, Any]:
        return self.cleaned_data

    def is_valid(self) -> bool:
        self._errors = {}
        self.cleaned_data = dict(self.data)
        self.clean()
        self._validated = True
        return not bool(self._errors)


if DJANGO_ORM_AVAILABLE and dj_forms is not None:

    class TimewebConnectionForm(dj_forms.ModelForm):
        """Форма настройки подключения к API провайдера Timeweb."""

        token = dj_forms.CharField(
            label="API-токен провайдера",
            required=False,
            widget=dj_forms.PasswordInput(render_value=False, attrs={"placeholder": "Оставьте пустым, чтобы сохранить текущий"}),
        )

        class Meta:
            model = TimewebConnection
            fields = ["name", "provider_type", "timeout_sec", "max_retries", "is_active"]

        def clean_provider_type(self) -> str:
            val = (self.cleaned_data.get("provider_type") or "timeweb").strip().lower()
            if val not in DnsProviderFactory.available_provider_names():
                raise dj_forms.ValidationError(f"Неизвестный провайдер: {val}")
            return val

        def clean_timeout_sec(self) -> float:
            val = float(self.cleaned_data.get("timeout_sec") or 10.0)
            if val < 1.0 or val > 120.0:
                raise dj_forms.ValidationError("Таймаут должен лежать в пределах 1..120 секунд")
            return val

        def clean_max_retries(self) -> int:
            val = int(self.cleaned_data.get("max_retries") or 3)
            if val < 0 or val > 10:
                raise dj_forms.ValidationError("Лимит повторов должен лежать в пределах 0..10")
            return val

        def validate_unique(self) -> None:
            try:
                super().validate_unique()
            except Exception:
                pass


    class DnsZoneForm(dj_forms.ModelForm):
        """Форма регистрации доменной зоны и расписания автосинхронизации."""

        class Meta:
            model = DnsZone
            fields = ["name", "connection", "auto_sync", "sync_interval_min", "is_active"]

        def clean_name(self) -> str:
            name = normalize_fqdn(self.cleaned_data.get("name", ""))
            if "." not in name or len(name) < 3:
                raise dj_forms.ValidationError("Укажите корректное доменное имя зоны (например, example.ru)")
            return name

        def clean_sync_interval_min(self) -> int:
            val = int(self.cleaned_data.get("sync_interval_min") or 15)
            if val < 1 or val > 1440:
                raise dj_forms.ValidationError("Интервал синхронизации должен быть от 1 до 1440 минут")
            return val

        def validate_unique(self) -> None:
            try:
                super().validate_unique()
            except Exception:
                pass


    class DnsRecordForm(dj_forms.ModelForm):
        """Форма создания и редактирования DNS-записи с объектной валидацией ядра."""

        class Meta:
            model = DnsRecordModel
            fields = ["record_type", "subdomain", "value", "ttl", "priority", "weight", "port"]

        def __init__(
            self,
            *args: Any,
            zone_name: str = "",
            existing_records: Sequence[DnsRecord] = (),
            ignore_local_id: Optional[int] = None,
            ignore_remote_id: Optional[str] = None,
            **kwargs: Any,
        ) -> None:
            super().__init__(*args, **kwargs)
            self.zone_name = zone_name
            self.existing_records = list(existing_records)
            self.ignore_local_id = ignore_local_id
            self.ignore_remote_id = ignore_remote_id
            self.domain_record: Optional[DnsRecord] = None
            for optional_f in ("subdomain", "priority", "weight", "port"):
                self.fields[optional_f].required = False

        def clean(self) -> Dict[str, Any]:
            cleaned = super().clean()
            rec, field_errors = validate_record_payload(
                cleaned,
                zone_name=self.zone_name,
                existing_records=self.existing_records,
                ignore_local_id=self.ignore_local_id,
                ignore_remote_id=self.ignore_remote_id,
            )
            for fname, messages in field_errors.items():
                for m in messages:
                    self.add_error(fname if fname in self.fields else None, m)
            self.domain_record = rec
            if rec is not None:
                cleaned["subdomain"] = rec.subdomain
                cleaned["value"] = rec.value
                cleaned["ttl"] = rec.ttl
                cleaned["priority"] = rec.priority
                cleaned["weight"] = rec.weight
                cleaned["port"] = rec.port
            return cleaned


    class SyncTriggerForm(dj_forms.Form):
        """Форма ручного или планового запуска синхронизации зоны."""

        trigger_type = dj_forms.ChoiceField(
            choices=[(t.value, t.value) for t in TriggerType],
            initial=TriggerType.MANUAL.value,
            required=False,
        )

else:

    class TimewebConnectionForm(_StandaloneBaseForm):  # type: ignore[no-redef]
        """Форма настройки подключения к API провайдера Timeweb."""

        def clean(self) -> Dict[str, Any]:
            name = str(self.data.get("name") or "").strip()
            if not name:
                self.add_error("name", "Укажите название подключения")
            ptype = str(self.data.get("provider_type") or "timeweb").strip().lower()
            if ptype not in DnsProviderFactory.available_provider_names():
                self.add_error("provider_type", f"Неизвестный провайдер: {ptype}")
            try:
                timeout = float(self.data.get("timeout_sec", 10.0))
                if timeout < 1.0 or timeout > 120.0:
                    self.add_error("timeout_sec", "Таймаут должен лежать в пределах 1..120 секунд")
            except (TypeError, ValueError):
                timeout = 10.0
                self.add_error("timeout_sec", "Некорректное число")
            try:
                retries = int(self.data.get("max_retries", 3))
                if retries < 0 or retries > 10:
                    self.add_error("max_retries", "Лимит повторов должен лежать в пределах 0..10")
            except (TypeError, ValueError):
                retries = 3
                self.add_error("max_retries", "Некорректное целое число")

            self.cleaned_data = {
                "name": name,
                "provider_type": ptype,
                "token": str(self.data.get("token") or "").strip(),
                "timeout_sec": timeout,
                "max_retries": retries,
                "is_active": bool(self.data.get("is_active", True)),
            }
            return self.cleaned_data


    class DnsZoneForm(_StandaloneBaseForm):  # type: ignore[no-redef]
        """Форма регистрации доменной зоны и расписания автосинхронизации."""

        def clean(self) -> Dict[str, Any]:
            name = normalize_fqdn(str(self.data.get("name") or ""))
            if "." not in name or len(name) < 3:
                self.add_error("name", "Укажите корректное доменное имя зоны (например, example.ru)")
            try:
                interval = int(self.data.get("sync_interval_min", 15))
                if interval < 1 or interval > 1440:
                    self.add_error("sync_interval_min", "Интервал синхронизации должен быть от 1 до 1440 минут")
            except (TypeError, ValueError):
                interval = 15
                self.add_error("sync_interval_min", "Введите целое число минут")

            self.cleaned_data = {
                "name": name,
                "connection_id": self.data.get("connection_id"),
                "auto_sync": bool(self.data.get("auto_sync", False)),
                "sync_interval_min": interval,
                "is_active": bool(self.data.get("is_active", True)),
            }
            return self.cleaned_data


    class DnsRecordForm(_StandaloneBaseForm):  # type: ignore[no-redef]
        """Форма создания и редактирования DNS-записи с делегированием в валидаторы ядра."""

        def __init__(
            self,
            data: Optional[Dict[str, Any]] = None,
            *,
            zone_name: str = "",
            existing_records: Sequence[DnsRecord] = (),
            ignore_local_id: Optional[int] = None,
            ignore_remote_id: Optional[str] = None,
        ) -> None:
            super().__init__(data)
            self.zone_name = zone_name
            self.existing_records = list(existing_records)
            self.ignore_local_id = ignore_local_id
            self.ignore_remote_id = ignore_remote_id
            self.domain_record: Optional[DnsRecord] = None

        def clean(self) -> Dict[str, Any]:
            rec, field_errors = validate_record_payload(
                self.data,
                zone_name=self.zone_name,
                existing_records=self.existing_records,
                ignore_local_id=self.ignore_local_id,
                ignore_remote_id=self.ignore_remote_id,
            )
            for fname, messages in field_errors.items():
                for m in messages:
                    self.add_error(fname, m)
            self.domain_record = rec
            if rec is not None:
                self.cleaned_data = rec.to_dict()
                self.cleaned_data["record_type"] = rec.rtype_str
            return self.cleaned_data


    class SyncTriggerForm(_StandaloneBaseForm):  # type: ignore[no-redef]
        """Форма запуска синхронизации зоны."""

        def clean(self) -> Dict[str, Any]:
            trig = str(self.data.get("trigger_type") or TriggerType.MANUAL.value).strip()
            valid_values = {t.value for t in TriggerType}
            if trig not in valid_values:
                self.add_error("trigger_type", f"Недопустимый источник запуска: {trig}")
            self.cleaned_data = {"trigger_type": trig}
            return self.cleaned_data
