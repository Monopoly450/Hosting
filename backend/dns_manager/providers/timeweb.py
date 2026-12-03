"""Адаптер REST API провайдера Timeweb Cloud v1 (паттерн Adapter)."""

from typing import Any, Callable, Dict, List, Optional
import httpx

from ..domain.exceptions import DnsProviderApiError, DnsZoneNotFoundError
from ..domain.models import DnsRecord, RecordType, build_fqdn, normalize_fqdn
from .base import DnsProvider, RetryPolicy


class TimewebDnsAdapter(DnsProvider):
    """Адаптер согласования объектной модели DnsRecord с REST API Timeweb Cloud v1."""

    name = "timeweb"
    label = "Timeweb Cloud"
    API_BASE = "https://api.timeweb.cloud/api/v1"
    PER_PAGE = 100
    MAX_PAGES = 20

    def __init__(
        self,
        token: str,
        *,
        timeout_sec: float = 10.0,
        max_retries: int = 3,
        backoff_base: float = 0.5,
        sleep_fn: Optional[Callable[[float], None]] = None,
        retry_policy: Optional[RetryPolicy] = None,
        http_transport: Optional[httpx.BaseTransport] = None,
        api_base: Optional[str] = None,
    ) -> None:
        super().__init__()
        self._token = (token or "").strip()
        self._timeout_sec = float(timeout_sec)
        self._zones_cache: Optional[List[str]] = None
        self._transport = http_transport
        self._api_base = (api_base or self.API_BASE).rstrip("/")
        # Композиция: адаптер владеет жизненным циклом RetryPolicy
        self._retry = retry_policy or RetryPolicy(
            max_retries=max_retries,
            backoff_base=backoff_base,
            sleep_fn=sleep_fn,
            provider_name=self.name,
        )
        self._retry.provider_name = self.name

    def clear_cache(self) -> None:
        self._zones_cache = None

    def _headers(self) -> Dict[str, str]:
        return {
            "Authorization": f"Bearer {self._token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }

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
    ) -> Optional[Dict[str, Any]]:
        url = f"{self._api_base}{path}"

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

        if resp.status_code == 404:
            if allow_404:
                return None
            raise DnsZoneNotFoundError(
                f"Зона или запись не найдена в Timeweb Cloud ({path})",
                status_code=404,
                attempts=attempts,
                provider=self.name,
            )

        if resp.status_code >= 400:
            snippet = (resp.text or "")[:240]
            raise DnsProviderApiError(
                f"Timeweb API вернул ошибку HTTP {resp.status_code}: {snippet}",
                status_code=resp.status_code,
                attempts=attempts,
                provider=self.name,
            )

        if resp.status_code == 204 or not resp.content:
            return {}

        try:
            return resp.json()
        except Exception as exc:
            raise DnsProviderApiError(
                f"Timeweb API вернул некорректный JSON (HTTP {resp.status_code})",
                status_code=resp.status_code,
                attempts=attempts,
                provider=self.name,
            ) from exc

    def zones(self) -> List[str]:
        if self._zones_cache is None:
            collected: List[str] = []
            total_attempts = 0
            for page in range(self.MAX_PAGES):
                payload = self._request(
                    "GET",
                    "/domains",
                    operation="list_zones",
                    params={"limit": self.PER_PAGE, "offset": page * self.PER_PAGE},
                ) or {}
                total_attempts += self.last_attempts
                items = payload.get("domains") or []
                for item in items:
                    fqdn = normalize_fqdn(item.get("fqdn") or item.get("name") or "")
                    if fqdn and fqdn not in collected:
                        collected.append(fqdn)
                if len(items) < self.PER_PAGE:
                    break
            self._zones_cache = collected
            self.last_attempts = max(1, total_attempts)
        return list(self._zones_cache)

    @staticmethod
    def _parse_record(zone_clean: str, raw: Dict[str, Any]) -> Optional[DnsRecord]:
        rtype_raw = str(raw.get("type") or "").strip().upper()
        try:
            rtype = RecordType(rtype_raw)
        except ValueError:
            return None

        nested = raw.get("data") if isinstance(raw.get("data"), dict) else {}
        sub_raw = nested.get("subdomain")
        if sub_raw is None:
            sub_raw = raw.get("subdomain")
        subdomain = (str(sub_raw).strip().strip(".").lower() if sub_raw else "") or "@"
        if subdomain == zone_clean:
            subdomain = "@"
        elif subdomain.endswith("." + zone_clean):
            subdomain = subdomain[: -(len(zone_clean) + 1)] or "@"

        value = nested.get("value")
        if value is None:
            value = raw.get("value") or ""

        priority = nested.get("priority") if nested.get("priority") is not None else raw.get("priority")
        weight = nested.get("weight") if nested.get("weight") is not None else raw.get("weight")
        port = nested.get("port") if nested.get("port") is not None else raw.get("port")
        ttl_raw = raw.get("ttl")
        ttl = int(ttl_raw) if ttl_raw is not None else 300
        rid = raw.get("id")

        return DnsRecord(
            fqdn=build_fqdn(subdomain, zone_clean),
            subdomain=subdomain,
            rtype=rtype,
            value=str(value),
            ttl=ttl,
            priority=int(priority) if priority is not None else None,
            weight=int(weight) if weight is not None else None,
            port=int(port) if port is not None else None,
            remote_id=str(rid) if rid is not None else None,
        )

    @staticmethod
    def _build_payload(record: DnsRecord) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "type": record.rtype.value,
            "value": record.value,
            "ttl": record.ttl,
        }
        # В API Timeweb для корня зоны (@) поле subdomain не передаётся
        if record.subdomain and record.subdomain != "@":
            payload["subdomain"] = record.subdomain
        if record.priority is not None:
            payload["priority"] = record.priority
        if record.weight is not None:
            payload["weight"] = record.weight
        if record.port is not None:
            payload["port"] = record.port
        if record.rtype == RecordType.SRV:
            payload.setdefault("protocol", "_tcp" if "._tcp" in record.subdomain else "_udp")
        return payload

    def list_records(self, zone: str) -> List[DnsRecord]:
        zone_clean = normalize_fqdn(zone)
        parsed: List[DnsRecord] = []
        total_attempts = 0
        for page in range(self.MAX_PAGES):
            payload = self._request(
                "GET",
                f"/domains/{zone_clean}/dns-records",
                operation="list_records",
                zone=zone_clean,
                params={"limit": self.PER_PAGE, "offset": page * self.PER_PAGE},
            ) or {}
            total_attempts += self.last_attempts
            items = payload.get("dns_records") or []
            for item in items:
                rec = self._parse_record(zone_clean, item)
                if rec is not None:
                    parsed.append(rec)
            if len(items) < self.PER_PAGE:
                break
        self.last_attempts = max(1, total_attempts)
        return parsed

    def create_record(self, zone: str, record: DnsRecord) -> DnsRecord:
        zone_clean = normalize_fqdn(zone)
        body = self._build_payload(record)
        try:
            resp = self._request(
                "POST",
                f"/domains/{zone_clean}/dns-records",
                operation="create_record",
                zone=zone_clean,
                json_body=body,
            ) or {}
        except (DnsZoneNotFoundError, DnsProviderApiError) as err:
            if record.subdomain and record.subdomain != "@" and getattr(err, "status_code", None) in (400, 404, 422):
                try:
                    self._request(
                        "POST",
                        f"/domains/{zone_clean}/subdomains/{record.subdomain}",
                        operation="create_subdomain",
                        zone=zone_clean,
                    )
                except Exception:
                    pass
                resp = self._request(
                    "POST",
                    f"/domains/{zone_clean}/dns-records",
                    operation="create_record",
                    zone=zone_clean,
                    json_body=body,
                ) or {}
            else:
                raise
        dns_rec = resp.get("dns_record") if isinstance(resp.get("dns_record"), dict) else resp
        new_id = dns_rec.get("id") if isinstance(dns_rec, dict) else None
        return record.with_remote_id(str(new_id) if new_id is not None else record.remote_id)

    def update_record(self, zone: str, record: DnsRecord) -> DnsRecord:
        zone_clean = normalize_fqdn(zone)
        if not record.remote_id:
            return self.create_record(zone_clean, record)

        # Проверяем, не изменился ли тип или поддомен: при смене типа безопаснее DELETE + POST
        body = self._build_payload(record)
        try:
            resp = self._request(
                "PUT",
                f"/domains/{zone_clean}/dns-records/{record.remote_id}",
                operation="update_record",
                zone=zone_clean,
                json_body=body,
            ) or {}
            dns_rec = resp.get("dns_record") if isinstance(resp.get("dns_record"), dict) else resp
            rid = dns_rec.get("id") if isinstance(dns_rec, dict) and dns_rec.get("id") is not None else record.remote_id
            return record.with_remote_id(str(rid))
        except DnsZoneNotFoundError:
            # Если запись на стороне Timeweb уже отсутствовала — пересоздаём идемпотентно
            return self.create_record(zone_clean, record)
        except DnsProviderApiError as api_err:
            if api_err.status_code in (400, 405, 422):
                put_attempts = self.last_attempts
                self.delete_record(zone_clean, record.remote_id)
                del_attempts = self.last_attempts
                recreated = self.create_record(zone_clean, record.with_remote_id(None))
                self.last_attempts = put_attempts + del_attempts + self.last_attempts
                return recreated
            raise

    def delete_record(self, zone: str, remote_id: str) -> bool:
        zone_clean = normalize_fqdn(zone)
        resp = self._request(
            "DELETE",
            f"/domains/{zone_clean}/dns-records/{remote_id}",
            operation="delete_record",
            zone=zone_clean,
            allow_404=True,
        )
        # Код 404 обрабатывается идемпотентно без возбуждения исключения
        return resp is not None
