"""Стратегии валидации типов DNS-записей и контроль межзаписных конфликтов."""

from abc import ABC, abstractmethod
import ipaddress
import re
from typing import Dict, Optional, Sequence

from .exceptions import DnsConflictError, DnsValidationError
from .models import DnsRecord, RecordType

TTL_MIN = 60
TTL_MAX = 86400

_LABEL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$", re.IGNORECASE)
_SUBDOMAIN_LABEL_RE = re.compile(r"^_?[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?$", re.IGNORECASE)
_SRV_PREFIX_RE = re.compile(
    r"^_[a-z0-9][a-z0-9-]{0,61}\._(?:tcp|udp|tls|sctp)(?:\.[a-z0-9_.-]+)?$",
    re.IGNORECASE,
)
_CAA_TAGS = {"issue", "issuewild", "iodef"}


def is_ip_literal(value: str) -> bool:
    try:
        ipaddress.ip_address((value or "").strip())
        return True
    except ValueError:
        return False


def is_valid_hostname(value: str, *, allow_single_label: bool = False) -> bool:
    host = (value or "").strip().rstrip(".")
    if not host or len(host) > 253 or is_ip_literal(host):
        return False
    labels = host.split(".")
    if not allow_single_label and len(labels) < 2:
        return False
    if labels[-1].isdigit():
        return False
    return all(_LABEL_RE.match(lbl) is not None for lbl in labels)


def is_valid_subdomain(subdomain: str) -> bool:
    if subdomain == "@":
        return True
    if not subdomain or len(subdomain) > 253 or ".." in subdomain:
        return False
    if subdomain.startswith("*") and subdomain != "*":
        if not subdomain.startswith("*."):
            return False
        subdomain = subdomain[2:]
    if subdomain == "*":
        return True
    labels = subdomain.split(".")
    return all(_SUBDOMAIN_LABEL_RE.match(lbl) is not None for lbl in labels)


class BaseRecordValidator(ABC):
    """Базовый абстрактный класс стратегии проверки ресурсной DNS-записи."""

    def validate_common(self, record: DnsRecord) -> None:
        if not isinstance(record.rtype, RecordType):
            raise DnsValidationError(
                f"Неподдерживаемый тип DNS-записи: {record.rtype!r}",
                field="record_type",
            )
        if not record.fqdn or not is_valid_hostname(
            record.fqdn.lstrip("*."), allow_single_label=False
        ):
            # Для сервисных имён вида _sip._tcp.example.com или _acme-challenge.example.com
            labels = (record.fqdn or "").strip(".").split(".")
            if len(labels) < 2 or not all(
                _SUBDOMAIN_LABEL_RE.match(lbl) is not None or lbl == "*" for lbl in labels
            ):
                raise DnsValidationError(
                    f"Некорректное полное доменное имя (FQDN): {record.fqdn!r}",
                    field="fqdn",
                )
        if not is_valid_subdomain(record.subdomain):
            raise DnsValidationError(
                f"Некорректное имя поддомена: {record.subdomain!r}",
                field="subdomain",
            )
        if not isinstance(record.ttl, int) or isinstance(record.ttl, bool):
            raise DnsValidationError("TTL должен быть целым числом секунд", field="ttl")
        if record.ttl < TTL_MIN or record.ttl > TTL_MAX:
            raise DnsValidationError(
                f"Допустимый диапазон TTL составляет от {TTL_MIN} до {TTL_MAX} секунд",
                field="ttl",
            )

    @abstractmethod
    def validate(self, record: DnsRecord) -> None:
        """Проверяет поля конкретной записи и возбуждает DnsValidationError при ошибке."""


class ARecordValidator(BaseRecordValidator):
    """Проверка записи A: четырёхоктетный адрес IPv4."""

    def validate(self, record: DnsRecord) -> None:
        self.validate_common(record)
        try:
            addr = ipaddress.IPv4Address(record.value)
        except ValueError:
            raise DnsValidationError(
                f"Некорректный адрес IPv4 для записи A: {record.value!r}",
                field="value",
            )
        if str(addr) != record.value:
            raise DnsValidationError(
                f"Адрес IPv4 должен быть записан в каноническом виде из четырёх октетов: {record.value!r}",
                field="value",
            )


class AAAARecordValidator(BaseRecordValidator):
    """Проверка записи AAAA: полный или сокращённый 128-битный адрес IPv6."""

    def validate(self, record: DnsRecord) -> None:
        self.validate_common(record)
        if "%" in (record.value or ""):
            raise DnsValidationError(
                "Адрес IPv6 не должен содержать идентификатор зоны интерфейса (%)",
                field="value",
            )
        try:
            ipaddress.IPv6Address(record.value)
        except ValueError:
            raise DnsValidationError(
                f"Некорректный адрес IPv6 для записи AAAA: {record.value!r}",
                field="value",
            )


class CnameRecordValidator(BaseRecordValidator):
    """Проверка записи CNAME: синтаксис целевого доменного имени."""

    def validate(self, record: DnsRecord) -> None:
        self.validate_common(record)
        if not is_valid_hostname(record.value):
            raise DnsValidationError(
                f"Целевым значением CNAME должно быть корректное доменное имя, а не {record.value!r}",
                field="value",
            )


class MxRecordValidator(BaseRecordValidator):
    """Проверка записи MX: целый приоритет 0–65535 и целевое доменное имя (не IP)."""

    def validate(self, record: DnsRecord) -> None:
        self.validate_common(record)
        if record.priority is None:
            raise DnsValidationError(
                "Для записи MX обязателен числовой приоритет (0–65535)",
                field="priority",
            )
        if record.priority < 0 or record.priority > 65535:
            raise DnsValidationError(
                "Приоритет записи MX должен находиться в диапазоне 0–65535",
                field="priority",
            )
        if is_ip_literal(record.value) or not is_valid_hostname(record.value):
            raise DnsValidationError(
                "Значением записи MX должно выступать корректное доменное имя почтового сервера, а не IP-адрес",
                field="value",
            )


class TxtRecordValidator(BaseRecordValidator):
    """Проверка записи TXT: непустая строка длиной до 4096 символов."""

    def validate(self, record: DnsRecord) -> None:
        self.validate_common(record)
        if not record.value or not record.value.strip():
            raise DnsValidationError(
                "Значение записи TXT не может быть пустым",
                field="value",
            )
        if len(record.value) > 4096:
            raise DnsValidationError(
                "Длина записи TXT не должна превышать 4096 символов",
                field="value",
            )
        if "\x00" in record.value:
            raise DnsValidationError(
                "Значение записи TXT содержит недопустимый нулевой байт",
                field="value",
            )


class SrvRecordValidator(BaseRecordValidator):
    """Проверка записи SRV (RFC 2782): _service._proto, приоритет, вес, порт и хост."""

    def validate(self, record: DnsRecord) -> None:
        self.validate_common(record)
        if record.subdomain == "@" or not _SRV_PREFIX_RE.match(record.subdomain):
            raise DnsValidationError(
                "Имя поддомена SRV должно иметь формат _service._proto (например, _sip._tcp)",
                field="subdomain",
            )
        if record.priority is None or not (0 <= record.priority <= 65535):
            raise DnsValidationError(
                "Для записи SRV обязателен приоритет в диапазоне 0–65535",
                field="priority",
            )
        if record.weight is None or not (0 <= record.weight <= 65535):
            raise DnsValidationError(
                "Для записи SRV обязателен вес (weight) в диапазоне 0–65535",
                field="weight",
            )
        if record.port is None or not (1 <= record.port <= 65535):
            raise DnsValidationError(
                "Для записи SRV обязателен сетевой порт в диапазоне 1–65535",
                field="port",
            )
        if record.value != "." and not is_valid_hostname(record.value):
            raise DnsValidationError(
                f"Целевой хост записи SRV должен быть корректным доменным именем: {record.value!r}",
                field="value",
            )


class NsRecordValidator(BaseRecordValidator):
    """Проверка записи NS: корректное доменное имя сервера имён."""

    def validate(self, record: DnsRecord) -> None:
        self.validate_common(record)
        if not is_valid_hostname(record.value):
            raise DnsValidationError(
                f"Значением записи NS должно быть корректное доменное имя сервера имён: {record.value!r}",
                field="value",
            )


class CaaRecordValidator(BaseRecordValidator):
    """Проверка записи CAA: целый флаг 0–255, тег (issue/issuewild/iodef) и центр сертификации."""

    def validate(self, record: DnsRecord) -> None:
        self.validate_common(record)
        parts = (record.value or "").strip().split(None, 2)
        if len(parts) != 3:
            raise DnsValidationError(
                'Значение CAA должно иметь формат: <флаг 0-255> <issue|issuewild|iodef> "<центр сертификации>"',
                field="value",
            )
        flag_str, tag, ca_raw = parts
        if not flag_str.isdigit() or not (0 <= int(flag_str) <= 255):
            raise DnsValidationError(
                "Флаг записи CAA должен быть целым числом от 0 до 255",
                field="value",
            )
        if tag.lower() not in _CAA_TAGS:
            raise DnsValidationError(
                f"Недопустимый тег CAA {tag!r}: поддерживаются issue, issuewild, iodef",
                field="value",
            )
        ca_val = ca_raw.strip().strip('"').strip()
        if not ca_val:
            raise DnsValidationError(
                "Наименование центра сертификации в записи CAA не может быть пустым",
                field="value",
            )


class DnsValidatorRegistry:
    """Реестр стратегий валидации записей по типу RecordType (OCP + Strategy)."""

    def __init__(self) -> None:
        self._validators: Dict[RecordType, BaseRecordValidator] = {
            RecordType.A: ARecordValidator(),
            RecordType.AAAA: AAAARecordValidator(),
            RecordType.CNAME: CnameRecordValidator(),
            RecordType.MX: MxRecordValidator(),
            RecordType.TXT: TxtRecordValidator(),
            RecordType.SRV: SrvRecordValidator(),
            RecordType.NS: NsRecordValidator(),
            RecordType.CAA: CaaRecordValidator(),
        }

    def register(self, rtype: RecordType, validator: BaseRecordValidator) -> None:
        self._validators[rtype] = validator

    def validate(self, record: DnsRecord) -> None:
        if not isinstance(record.rtype, RecordType) or record.rtype not in self._validators:
            raise DnsValidationError(
                f"Неподдерживаемый тип DNS-записи: {record.rtype!r}",
                field="record_type",
            )
        self._validators[record.rtype].validate(record)


class ZoneConflictChecker:
    """Анализатор межзаписных конфликтов внутри одной доменной зоны (RFC 1035)."""

    def check(
        self,
        candidate: DnsRecord,
        existing: Sequence[DnsRecord],
        *,
        ignore_local_id: Optional[int] = None,
        ignore_remote_id: Optional[str] = None,
        allow_same_canonical: bool = False,
    ) -> None:
        if candidate.rtype == RecordType.CNAME and candidate.subdomain == "@":
            raise DnsConflictError(
                "Размещение записи CNAME в корне доменной зоны (@) запрещено стандартом RFC 1035",
                field="subdomain",
            )

        for rec in existing:
            if ignore_local_id is not None and rec.local_id is not None and rec.local_id == ignore_local_id:
                continue
            if ignore_remote_id is not None and rec.remote_id is not None and rec.remote_id == ignore_remote_id:
                continue
            if rec.subdomain != candidate.subdomain:
                continue

            if candidate.rtype == RecordType.CNAME:
                raise DnsConflictError(
                    f"Запись CNAME на поддомене '{candidate.subdomain}' конфликтует с существующей записью {rec.rtype_str}",
                    field="subdomain",
                )
            if rec.rtype == RecordType.CNAME:
                raise DnsConflictError(
                    f"На поддомене '{candidate.subdomain}' уже размещена запись CNAME; совмещение с {candidate.rtype_str} запрещено",
                    field="subdomain",
                )
            if not allow_same_canonical and rec.canonical_key() == candidate.canonical_key():
                raise DnsConflictError(
                    f"Идентичная запись {candidate.rtype_str} для '{candidate.subdomain}' со значением '{candidate.value}' уже существует в зоне",
                    field="value",
                )
