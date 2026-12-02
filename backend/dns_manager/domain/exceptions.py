"""Иерархия специализированных исключений модуля управления DNS-записями."""

from typing import Optional


class DnsError(Exception):
    """Базовое исключение предметной области DNS."""


class DnsValidationError(DnsError):
    """Ошибка формата или допустимого диапазона полей DNS-записи."""

    def __init__(self, message: str, field: str = "__all__"):
        super().__init__(message)
        self.field = field
        self.message = message


class DnsConflictError(DnsError):
    """Межзаписной конфликт внутри доменной зоны (CNAME в @, дубликат и др.)."""

    def __init__(self, message: str, field: str = "subdomain"):
        super().__init__(message)
        self.field = field
        self.message = message


class DnsPermissionError(DnsError):
    """Отказ ролевого доступа пользователя к операции управления DNS (HTTP 403)."""

    def __init__(self, message: str = "Недостаточно прав для выполнения операции"):
        super().__init__(message)
        self.message = message


class DnsProviderApiError(DnsError):
    """Базовая ошибка взаимодействия с внешним REST API DNS-провайдера."""

    def __init__(
        self,
        message: str,
        *,
        status_code: Optional[int] = None,
        attempts: int = 1,
        provider: str = "timeweb",
    ):
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.attempts = attempts
        self.provider = provider


class DnsAuthError(DnsProviderApiError):
    """Ошибка аутентификации или отозванный API-токен (HTTP 401/403)."""


class DnsZoneNotFoundError(DnsProviderApiError):
    """Доменная зона или запись не найдена в аккаунте провайдера (HTTP 404)."""


class DnsRateLimitError(DnsProviderApiError):
    """Превышение лимита частоты запросов к API провайдера (HTTP 429)."""

    def __init__(
        self,
        message: str,
        *,
        retry_after: Optional[float] = None,
        status_code: int = 429,
        attempts: int = 1,
        provider: str = "timeweb",
    ):
        super().__init__(message, status_code=status_code, attempts=attempts, provider=provider)
        self.retry_after = retry_after


class DnsTransientError(DnsProviderApiError):
    """Временная недоступность внешнего API (HTTP 500–504) или сбой сети/таймаут."""
