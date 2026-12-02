"""Дополнительный адаптер Cloudflare REST API v4 (демонстрация принципа OCP)."""

from typing import Any, Callable, Dict, List, Optional
import httpx

from ..domain.exceptions import DnsProviderApiError, DnsZoneNotFoundError
from ..domain.models import DnsRecord, RecordType, build_fqdn, normalize_fqdn
from .base import DnsProvider, RetryPolicy


class CloudflareDnsAdapter(DnsProvider):
    """Адаптер Cloudflare API v4, подключаемый через DnsProviderFactory без правки ядра."""

    name = "cloudflare"
    label = "Cloudflare DNS"
    API_BASE = "https://api.cloudflare.com/client/v4"
    PER_PAGE = 50

    def __init__(
        self,
        token: str,
        *,
        timeout_sec: float = 10.0,
        max_retries: int = 3,
        backoff_base: float = 0.5,
        sleep_fn: Optional[Callable[[float], None]] = None,
        http_transport: Optional[httpx.BaseTransport] = None,
    ) -> None:
        super().__init__()
        self._token = (token or "").strip()
        self._timeout_sec = float(timeout_sec)
        self._transport = http_transport
        self._zone_ids: Optional[Dict[str, str]] = None
        self._retry = RetryPolicy(
            max_retries=max_retries,
            backoff_base=backoff_base,
            sleep_fn=sleep_fn,
            provider_name=self.name,
        )

    def _headers(self) -> Dict[str, str]:
        return {"Authorization": f"Bearer {self._token}", "Content-Type": "application/json"}

    def _request(
        self,
        method: str,
        path: str,
        *,
        operation: str,
        zone: str = "",
        params: Optional[Dict[str, Any]] = None,
        json_body: Optional[Dict[str, Any]] = None,
        allow_404: bool = False,
    ) -> Any:
        url = f"{self.API_BASE}{path}"

        def _do_call() -> httpx.Response:
            with httpx.Client(
                timeout=self._timeout_sec,
                headers=self._headers(),
                transport=self._transport,
            ) as client:
                return client.request(method, url, params=params, json=json_body)

        resp, attempts = self._retry.execute_with_retry(
            _do_call,
            operation=operation,
            method=method,
            path=path,
            zone=zone,
            token=self._token,
        )
        self.last_attempts = attempts
        if resp.status_code == 404 and allow_404:
            return None
        if resp.status_code == 404:
            raise DnsZoneNotFoundError(
                f"Ресурс не найден в Cloudflare ({path})",
                status_code=404,
                attempts=attempts,
                provider=self.name,
            )
        data = resp.json()
        if not data.get("success", False):
            errs = "; ".join(e.get("message", "") for e in (data.get("errors") or [])) or resp.text[:200]
            raise DnsProviderApiError(
                f"Cloudflare API: {errs}",
                status_code=resp.status_code,
                attempts=attempts,
                provider=self.name,
            )
        return data.get("result")

    def _ensure_zones(self) -> Dict[str, str]:
        if self._zone_ids is None:
            mapping: Dict[str, str] = {}
            for page in range(1, 11):
                items = self._request(
                    "GET",
                    "/zones",
                    operation="list_zones",
                    params={"per_page": self.PER_PAGE, "page": page},
                ) or []
                for z in items:
                    zname = normalize_fqdn(z.get("name", ""))
                    if zname and z.get("id"):
                        mapping[zname] = str(z["id"])
                if len(items) < self.PER_PAGE:
                    break
            self._zone_ids = mapping
        return self._zone_ids

    def zones(self) -> List[str]:
        return list(self._ensure_zones().keys())

    def _zone_id(self, zone: str) -> str:
        z = normalize_fqdn(zone)
        zid = self._ensure_zones().get(z)
        if not zid:
            raise DnsZoneNotFoundError(
                f"Зона {z} не найдена в аккаунте Cloudflare",
                status_code=404,
                attempts=self.last_attempts,
                provider=self.name,
            )
        return zid

    def list_records(self, zone: str) -> List[DnsRecord]:
        z = normalize_fqdn(zone)
        zid = self._zone_id(z)
        items = self._request("GET", f"/zones/{zid}/dns_records", operation="list_records", zone=z) or []
        out: List[DnsRecord] = []
        for raw in items:
            try:
                rtype = RecordType(str(raw.get("type", "")).upper())
            except ValueError:
                continue
            fqdn = normalize_fqdn(raw.get("name") or z)
            sub = self.subdomain_of(fqdn, z)
            ttl_val = int(raw.get("ttl") or 300)
            if ttl_val == 1:
                ttl_val = 300
            out.append(
                DnsRecord(
                    fqdn=build_fqdn(sub, z),
                    subdomain=sub,
                    rtype=rtype,
                    value=str(raw.get("content") or ""),
                    ttl=ttl_val,
                    priority=raw.get("priority"),
                    remote_id=str(raw.get("id")) if raw.get("id") else None,
                )
            )
        return out

    def create_record(self, zone: str, record: DnsRecord) -> DnsRecord:
        z = normalize_fqdn(zone)
        zid = self._zone_id(z)
        body: Dict[str, Any] = {
            "type": record.rtype.value,
            "name": build_fqdn(record.subdomain, z),
            "content": record.value,
            "ttl": record.ttl,
            "proxied": False,
        }
        if record.priority is not None:
            body["priority"] = record.priority
        res = self._request("POST", f"/zones/{zid}/dns_records", operation="create_record", zone=z, json_body=body) or {}
        return record.with_remote_id(str(res.get("id")) if res.get("id") else record.remote_id)

    def update_record(self, zone: str, record: DnsRecord) -> DnsRecord:
        z = normalize_fqdn(zone)
        if not record.remote_id:
            return self.create_record(z, record)
        zid = self._zone_id(z)
        body: Dict[str, Any] = {
            "type": record.rtype.value,
            "name": build_fqdn(record.subdomain, z),
            "content": record.value,
            "ttl": record.ttl,
            "proxied": False,
        }
        if record.priority is not None:
            body["priority"] = record.priority
        res = self._request(
            "PUT",
            f"/zones/{zid}/dns_records/{record.remote_id}",
            operation="update_record",
            zone=z,
            json_body=body,
        ) or {}
        return record.with_remote_id(str(res.get("id") or record.remote_id))

    def delete_record(self, zone: str, remote_id: str) -> bool:
        z = normalize_fqdn(zone)
        zid = self._zone_id(z)
        res = self._request(
            "DELETE",
            f"/zones/{zid}/dns_records/{remote_id}",
            operation="delete_record",
            zone=z,
            allow_404=True,
        )
        return res is not None
