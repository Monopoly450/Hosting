"""Полиморфный провайдер в оперативной памяти InMemoryDnsProvider (LSP Test Double)."""

from typing import Dict, Iterable, List, Optional

from ..domain.exceptions import DnsZoneNotFoundError
from ..domain.models import DnsRecord, build_fqdn, normalize_fqdn
from .base import DnsProvider


class InMemoryDnsProvider(DnsProvider):
    """Тестовый и демонстрационный DNS-провайдер в оперативной памяти (соблюдает LSP)."""

    name = "memory"
    label = "In-Memory DNS (локальный провайдер)"

    def __init__(
        self,
        initial_zones: Optional[Iterable[str]] = None,
        *,
        zones: Optional[Iterable[str]] = None,
        token: str = "",
    ) -> None:
        super().__init__()
        self._token = token
        self._storage: Dict[str, List[DnsRecord]] = {}
        self._seq: int = 1000
        self.call_log: List[tuple] = []
        for z in (zones if zones is not None else initial_zones) or ():
            self.seed_zone(z)

    def seed_zone(self, zone: str, records: Optional[Iterable[DnsRecord]] = None) -> None:
        z = normalize_fqdn(zone)
        self._storage.setdefault(z, [])
        if records:
            for rec in records:
                rid = rec.remote_id
                if not rid:
                    self._seq += 1
                    rid = f"mem-{self._seq}"
                self._storage[z].append(
                    DnsRecord(
                        fqdn=build_fqdn(rec.subdomain, z),
                        subdomain=rec.subdomain,
                        rtype=rec.rtype,
                        value=rec.value,
                        ttl=rec.ttl,
                        priority=rec.priority,
                        weight=rec.weight,
                        port=rec.port,
                        remote_id=rid,
                        local_id=rec.local_id,
                    )
                )

    def _ensure_zone(self, zone: str) -> str:
        z = normalize_fqdn(zone)
        if z not in self._storage:
            raise DnsZoneNotFoundError(
                f"Доменная зона '{z}' отсутствует в InMemoryDnsProvider",
                status_code=404,
                attempts=1,
                provider=self.name,
            )
        return z

    def zones(self) -> List[str]:
        self.last_attempts = 1
        self.call_log.append(("zones",))
        return sorted(self._storage.keys())

    def list_records(self, zone: str) -> List[DnsRecord]:
        self.last_attempts = 1
        z = self._ensure_zone(zone)
        self.call_log.append(("list_records", z))
        return list(self._storage[z])

    def create_record(self, zone: str, record: DnsRecord) -> DnsRecord:
        self.last_attempts = 1
        z = self._ensure_zone(zone)
        self._seq += 1
        rid = record.remote_id or f"mem-{self._seq}"
        stored = DnsRecord(
            fqdn=build_fqdn(record.subdomain, z),
            subdomain=record.subdomain,
            rtype=record.rtype,
            value=record.value,
            ttl=record.ttl,
            priority=record.priority,
            weight=record.weight,
            port=record.port,
            remote_id=rid,
            local_id=record.local_id,
        )
        self._storage[z].append(stored)
        self.call_log.append(("create_record", z, stored))
        return stored

    def update_record(self, zone: str, record: DnsRecord) -> DnsRecord:
        self.last_attempts = 1
        z = self._ensure_zone(zone)
        updated_rec = DnsRecord(
            fqdn=build_fqdn(record.subdomain, z),
            subdomain=record.subdomain,
            rtype=record.rtype,
            value=record.value,
            ttl=record.ttl,
            priority=record.priority,
            weight=record.weight,
            port=record.port,
            remote_id=record.remote_id,
            local_id=record.local_id,
        )
        items = self._storage[z]
        for idx, existing in enumerate(items):
            if record.remote_id and existing.remote_id == record.remote_id:
                items[idx] = updated_rec
                self.call_log.append(("update_record", z, updated_rec))
                return updated_rec
        return self.create_record(z, updated_rec)

    def delete_record(self, zone: str, remote_id: str) -> bool:
        self.last_attempts = 1
        z = self._ensure_zone(zone)
        before = len(self._storage[z])
        self._storage[z] = [r for r in self._storage[z] if r.remote_id != str(remote_id)]
        self.call_log.append(("delete_record", z, str(remote_id)))
        return len(self._storage[z]) < before
