"""Слой интеграции с внешними провайдерами DNS (Provider & Adapter Layer)."""

from .base import DnsProvider, RetryPolicy, log_provider_call, mask_secret
from .cloudflare import CloudflareDnsAdapter
from .factory import DnsProviderFactory
from .memory import InMemoryDnsProvider
from .timeweb import TimewebDnsAdapter

__all__ = [
    "DnsProvider",
    "RetryPolicy",
    "TimewebDnsAdapter",
    "InMemoryDnsProvider",
    "CloudflareDnsAdapter",
    "DnsProviderFactory",
    "log_provider_call",
    "mask_secret",
]
