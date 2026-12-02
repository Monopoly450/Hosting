"""Фабрика провайдеров DnsProviderFactory (паттерн Factory + принцип OCP)."""

import inspect
from typing import Any, Dict, List, Type

from ..domain.exceptions import DnsValidationError
from ..domain.models import ProviderConfigEntity
from .base import DnsProvider
from .cloudflare import CloudflareDnsAdapter
from .memory import InMemoryDnsProvider
from .timeweb import TimewebDnsAdapter


class DnsProviderFactory:
    """Реестр-фабрика создания экземпляров DnsProvider по параметрам подключения."""

    _REGISTRY: Dict[str, Type[DnsProvider]] = {}

    @classmethod
    def register(cls, name: str, provider_cls: Type[DnsProvider]) -> None:
        key = (name or "").strip().lower()
        if not key or not inspect.isclass(provider_cls) or not issubclass(provider_cls, DnsProvider):
            raise DnsValidationError(
                f"Класс {provider_cls!r} должен наследовать DnsProvider",
                field="provider_type",
            )
        cls._REGISTRY[key] = provider_cls

    @classmethod
    def available_providers(cls) -> List[Dict[str, str]]:
        return [
            {"name": key, "label": getattr(pcls, "label", key) or key}
            for key, pcls in sorted(cls._REGISTRY.items())
        ]

    @classmethod
    def available_provider_names(cls) -> List[str]:
        return sorted(cls._REGISTRY.keys())

    @classmethod
    def create(cls, config: ProviderConfigEntity, **extra_kwargs: Any) -> DnsProvider:
        key = (config.provider_type or "timeweb").strip().lower()
        provider_cls = cls._REGISTRY.get(key)
        if provider_cls is None:
            raise DnsValidationError(
                f"DNS-провайдер '{key}' не зарегистрирован в DnsProviderFactory",
                field="provider_type",
            )
        sig = inspect.signature(provider_cls.__init__)
        params = sig.parameters
        accepts_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())

        candidate_kwargs: Dict[str, Any] = {
            "token": config.token,
            "timeout_sec": config.timeout_sec,
            "max_retries": config.max_retries,
            **extra_kwargs,
        }
        filtered: Dict[str, Any] = {}
        for k, v in candidate_kwargs.items():
            if accepts_var_kw or k in params:
                filtered[k] = v
        return provider_cls(**filtered)


# Регистрация штатных адаптеров провайдеров
DnsProviderFactory.register("timeweb", TimewebDnsAdapter)
DnsProviderFactory.register("cloudflare", CloudflareDnsAdapter)
DnsProviderFactory.register("memory", InMemoryDnsProvider)
