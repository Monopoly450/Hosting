"""Базовый абстрактный класс DnsProvider (Strategy + Template Method) и RetryPolicy."""

from abc import ABC, abstractmethod
import json
import logging
import random
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from ..domain.exceptions import (
    DnsAuthError,
    DnsProviderApiError,
    DnsRateLimitError,
    DnsTransientError,
    DnsZoneNotFoundError,
)
from ..domain.models import DnsRecord, UpsertResult, build_fqdn, normalize_fqdn

structured_logger = logging.getLogger("dns_manager.providers")


def mask_secret(token: Optional[str]) -> str:
    """Маскирует секретный API-токен перед выводом в структурированный лог."""
    if not token:
        return "***"
    if len(token) <= 8:
        return "***"
    return f"{token[:4]}...{token[-4:]}"


def log_provider_call(
    *,
    provider: str,
    operation: str,
    method: str,
    path: str,
    zone: str = "",
    attempt: int = 1,
    status_code: Optional[int] = None,
    duration_ms: int = 0,
    token: Optional[str] = None,
    error: str = "",
) -> Dict[str, Any]:
    event = {
        "provider": provider,
        "zone": zone,
        "operation": operation,
        "method": method,
        "path": path,
        "attempt": attempt,
        "http_status": status_code,
        "duration_ms": duration_ms,
        "token_masked": mask_secret(token),
    }
    if error:
        event["error"] = error
        structured_logger.warning(json.dumps(event, ensure_ascii=False))
    else:
        structured_logger.info(json.dumps(event, ensure_ascii=False))
    return event


class RetryPolicy:
    """Политика повторных попыток при ограничениях частоты (429) и сбоях 5xx/сети."""

    RETRYABLE_STATUS_CODES = {429, 500, 502, 503, 504}

    def __init__(
        self,
        max_retries: int = 3,
        backoff_base: float = 0.5,
        max_backoff: float = 15.0,
        sleep_fn: Optional[Callable[[float], None]] = None,
        provider_name: str = "timeweb",
    ) -> None:
        self.max_retries = max(0, int(max_retries))
        self.backoff_base = max(0.0, float(backoff_base))
        self.max_backoff = max(0.1, float(max_backoff))
        self._sleep = sleep_fn or time.sleep
        self.provider_name = provider_name
        self.last_attempts = 0

    def _compute_delay(self, attempt: int, retry_after_header: Optional[str] = None) -> float:
        if retry_after_header:
            try:
                parsed = float(str(retry_after_header).strip())
                if parsed >= 0:
                    return min(parsed, self.max_backoff)
            except ValueError:
                pass
        if self.backoff_base <= 0:
            return 0.0
        jitter = random.uniform(0.0, self.backoff_base * 0.2)
        delay = self.backoff_base * (2 ** max(0, attempt - 1)) + jitter
        return min(delay, self.max_backoff)

    def execute_with_retry(
        self,
        request_fn: Callable[[], Any],
        *,
        operation: str = "request",
        method: str = "GET",
        path: str = "",
        zone: str = "",
        token: Optional[str] = None,
    ) -> Tuple[Any, int]:
        """Выполняет HTTP-вызов с повторами и возвращает (response, attempts)."""
        total_allowed = self.max_retries + 1
        last_exc: Optional[Exception] = None

        for attempt in range(1, total_allowed + 1):
            self.last_attempts = attempt
            started = time.perf_counter()
            try:
                response = request_fn()
            except (TimeoutError, OSError) as net_err:
                duration_ms = int((time.perf_counter() - started) * 1000)
                log_provider_call(
                    provider=self.provider_name,
                    operation=operation,
                    method=method,
                    path=path,
                    zone=zone,
                    attempt=attempt,
                    status_code=None,
                    duration_ms=duration_ms,
                    token=token,
                    error=f"{type(net_err).__name__}: {net_err}",
                )
                last_exc = net_err
                if attempt < total_allowed:
                    self._sleep(self._compute_delay(attempt))
                    continue
                raise DnsTransientError(
                    f"Сетевой сбой обращения к API {self.provider_name} после {attempt} попыток: {net_err}",
                    status_code=None,
                    attempts=attempt,
                    provider=self.provider_name,
                ) from net_err
            except Exception as exc:
                # Поддержка httpx.TransportError / httpx.TimeoutException без жёсткой привязки к классу
                exc_name = type(exc).__name__.lower()
                if "timeout" in exc_name or "transport" in exc_name or "connect" in exc_name or "network" in exc_name:
                    duration_ms = int((time.perf_counter() - started) * 1000)
                    log_provider_call(
                        provider=self.provider_name,
                        operation=operation,
                        method=method,
                        path=path,
                        zone=zone,
                        attempt=attempt,
                        status_code=None,
                        duration_ms=duration_ms,
                        token=token,
                        error=f"{type(exc).__name__}: {exc}",
                    )
                    last_exc = exc
                    if attempt < total_allowed:
                        self._sleep(self._compute_delay(attempt))
                        continue
                    raise DnsTransientError(
                        f"Временная сетевая ошибка API {self.provider_name} после {attempt} попыток: {exc}",
                        status_code=None,
                        attempts=attempt,
                        provider=self.provider_name,
                    ) from exc
                raise

            duration_ms = int((time.perf_counter() - started) * 1000)
            status_code = int(getattr(response, "status_code", 200))
            headers = getattr(response, "headers", {}) or {}

            if status_code in (401, 403):
                log_provider_call(
                    provider=self.provider_name,
                    operation=operation,
                    method=method,
                    path=path,
                    zone=zone,
                    attempt=attempt,
                    status_code=status_code,
                    duration_ms=duration_ms,
                    token=token,
                    error=f"HTTP {status_code} auth rejected",
                )
                raise DnsAuthError(
                    f"API {self.provider_name} отклонил токен доступа (HTTP {status_code})",
                    status_code=status_code,
                    attempts=attempt,
                    provider=self.provider_name,
                )

            if status_code in self.RETRYABLE_STATUS_CODES:
                retry_after_raw = headers.get("Retry-After") or headers.get("retry-after")
                log_provider_call(
                    provider=self.provider_name,
                    operation=operation,
                    method=method,
                    path=path,
                    zone=zone,
                    attempt=attempt,
                    status_code=status_code,
                    duration_ms=duration_ms,
                    token=token,
                    error=f"HTTP {status_code} retryable",
                )
                if attempt < total_allowed:
                    delay = self._compute_delay(attempt, retry_after_raw)
                    self._sleep(delay)
                    continue
                if status_code == 429:
                    retry_val = None
                    try:
                        retry_val = float(retry_after_raw) if retry_after_raw is not None else None
                    except ValueError:
                        retry_val = None
                    raise DnsRateLimitError(
                        f"Превышен лимит частоты запросов API {self.provider_name} (HTTP 429, попыток: {attempt})",
                        retry_after=retry_val,
                        status_code=429,
                        attempts=attempt,
                        provider=self.provider_name,
                    )
                raise DnsTransientError(
                    f"Сервер API {self.provider_name} временно недоступен (HTTP {status_code}, попыток: {attempt})",
                    status_code=status_code,
                    attempts=attempt,
                    provider=self.provider_name,
                )

            log_provider_call(
                provider=self.provider_name,
                operation=operation,
                method=method,
                path=path,
                zone=zone,
                attempt=attempt,
                status_code=status_code,
                duration_ms=duration_ms,
                token=token,
            )
            return response, attempt

        raise DnsTransientError(
            f"Не удалось выполнить запрос к {self.provider_name}: {last_exc}",
            attempts=total_allowed,
            provider=self.provider_name,
        )


class DnsProvider(ABC):
    """Абстрактный базовый класс DNS-провайдера (Strategy + Template Method)."""

    name: str = ""
    label: str = ""

    def __init__(self) -> None:
        self.last_attempts: int = 1

    # ---- Шаблонные методы (Template Method) ----

    def zone_for(self, fqdn: str) -> Optional[str]:
        """Определяет зону аккаунта по наиболее длинному суффиксному совпадению."""
        target = normalize_fqdn(fqdn)
        best: Optional[str] = None
        for zone in self.zones():
            z = normalize_fqdn(zone)
            if target == z or target.endswith("." + z):
                if best is None or len(z) > len(best):
                    best = z
        return best

    def subdomain_of(self, fqdn: str, zone: str) -> str:
        """Возвращает относительное имя поддомена внутри зоны или '@' для корня."""
        target = normalize_fqdn(fqdn)
        z = normalize_fqdn(zone)
        if not target or target == z:
            return "@"
        if target.endswith("." + z):
            return target[: -(len(z) + 1)] or "@"
        return target

    def upsert(self, record: DnsRecord, *, zone: Optional[str] = None) -> UpsertResult:
        """Идемпотентно создаёт или обновляет DNS-запись без создания дубликатов."""
        resolved_zone = normalize_fqdn(zone) if zone else self.zone_for(record.fqdn)
        if not resolved_zone:
            raise DnsZoneNotFoundError(
                f"Доменная зона для имени '{record.fqdn}' не найдена в аккаунте {self.label or self.name}",
                status_code=404,
                attempts=1,
                provider=self.name or "unknown",
            )
        sub = record.subdomain if record.subdomain != "@" or record.fqdn == resolved_zone else self.subdomain_of(record.fqdn, resolved_zone)
        normalized = DnsRecord(
            fqdn=build_fqdn(sub, resolved_zone),
            subdomain=sub,
            rtype=record.rtype,
            value=record.value,
            ttl=record.ttl,
            priority=record.priority,
            weight=record.weight,
            port=record.port,
            remote_id=record.remote_id,
            local_id=record.local_id,
        )

        existing_records = self.list_records(resolved_zone)
        read_attempts = max(1, self.last_attempts)

        # 1. Полное совпадение канонического ключа и TTL — вызов API модификации не требуется
        for remote in existing_records:
            if remote.canonical_key() == normalized.canonical_key():
                if remote.ttl == normalized.ttl:
                    return UpsertResult(
                        record=normalized.with_remote_id(remote.remote_id),
                        changed=False,
                        action="unchanged",
                        attempts=read_attempts,
                    )
                updated = self.update_record(
                    resolved_zone,
                    normalized.with_remote_id(remote.remote_id),
                )
                return UpsertResult(
                    record=updated,
                    changed=True,
                    action="updated",
                    attempts=read_attempts + max(1, self.last_attempts) - 1,
                )

        # 2. Обновление по явному remote_id или одиночному слоту (например, CNAME или единственный A на имени)
        if normalized.remote_id:
            match_by_id = next((r for r in existing_records if r.remote_id == normalized.remote_id), None)
            if match_by_id is not None:
                updated = self.update_record(resolved_zone, normalized)
                return UpsertResult(
                    record=updated,
                    changed=True,
                    action="updated",
                    attempts=read_attempts + max(1, self.last_attempts) - 1,
                )

        same_name_type = [
            r for r in existing_records
            if r.subdomain == normalized.subdomain and r.rtype == normalized.rtype
        ]
        if len(same_name_type) == 1 and normalized.rtype.value in ("A", "AAAA", "CNAME"):
            updated = self.update_record(
                resolved_zone,
                normalized.with_remote_id(same_name_type[0].remote_id),
            )
            return UpsertResult(
                record=updated,
                changed=True,
                action="updated",
                attempts=read_attempts + max(1, self.last_attempts) - 1,
            )

        created = self.create_record(resolved_zone, normalized)
        return UpsertResult(
            record=created,
            changed=True,
            action="created",
            attempts=read_attempts + max(1, self.last_attempts) - 1,
        )

    # ---- Абстрактный контракт стратегии провайдера ----

    @abstractmethod
    def zones(self) -> List[str]:
        """Возвращает список всех доступных доменных зон аккаунта."""

    @abstractmethod
    def list_records(self, zone: str) -> List[DnsRecord]:
        """Возвращает список всех ресурсных записей выбранной доменной зоны."""

    @abstractmethod
    def create_record(self, zone: str, record: DnsRecord) -> DnsRecord:
        """Создаёт новую запись в зоне и возвращает объект с заполненным remote_id."""

    @abstractmethod
    def update_record(self, zone: str, record: DnsRecord) -> DnsRecord:
        """Обновляет существующую запись по её remote_id."""

    @abstractmethod
    def delete_record(self, zone: str, remote_id: str) -> bool:
        """Удаляет запись по remote_id (идемпотентно при отсутствии записи)."""
