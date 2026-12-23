"""Адаптер REST API провайдера Timeweb Cloud v1 (паттерн Adapter)."""

from typing import Any, Callable, Dict, List, Optional, Tuple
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
        sub_part = str(sub_raw).strip().strip(".").lower() if sub_raw else ""

        # В Timeweb API v1/v2 запись может нести базовое имя в raw["fqdn"]
        # (например, "home.byteburners.ru" при пустом data.subdomain).
        rec_fqdn = normalize_fqdn(str(raw.get("fqdn") or ""))
        if rec_fqdn and rec_fqdn != zone_clean and rec_fqdn.endswith("." + zone_clean):
            base_sub = rec_fqdn[: -(len(zone_clean) + 1)]
            if sub_part and sub_part != "@":
                if not sub_part.endswith("." + base_sub) and sub_part != base_sub:
                    sub_part = f"{sub_part}.{base_sub}"
            else:
                sub_part = base_sub

        subdomain = sub_part or "@"
        if subdomain == zone_clean:
            subdomain = "@"
        elif subdomain.endswith("." + zone_clean):
            subdomain = subdomain[: -(len(zone_clean) + 1)] or "@"

        value = nested.get("value")
        if value is None:
            value = nested.get("host")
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

    def _collect_endpoint_records(self, zone_clean: str, path: str, *, allow_errors: bool = False) -> Tuple[List[DnsRecord], int]:
        out: List[DnsRecord] = []
        attempts = 0
        for page in range(self.MAX_PAGES):
            try:
                payload = self._request(
                    "GET",
                    path,
                    operation="list_records",
                    zone=zone_clean,
                    params={"limit": self.PER_PAGE, "offset": page * self.PER_PAGE},
                    allow_404=allow_errors,
                ) or {}
            except Exception:
                if allow_errors:
                    break
                raise
            attempts += self.last_attempts
            items = payload.get("dns_records")
            if items is None:
                items = payload.get("user_records") or []
            for item in items:
                rec = self._parse_record(zone_clean, item)
                if rec is not None:
                    out.append(rec)
            if len(items) < self.PER_PAGE:
                break
        return out, attempts

    def list_records(self, zone: str) -> List[DnsRecord]:
        zone_clean = normalize_fqdn(zone)
        parsed, total_attempts = self._collect_endpoint_records(
            zone_clean,
            f"/domains/{zone_clean}/dns-records",
            allow_errors=False,
        )

        # В боевом API Timeweb Cloud (/dns-records) отдаёт записи корня домена,
        # тогда как записи всех поддоменов («Домен — Все») возвращаются в
        # /user-records (как в libdns/timeweb) и/или у объектов поддоменов.
        if self._transport is None:
            seen_ids = {r.remote_id for r in parsed if r.remote_id}
            seen_keys = {r.canonical_key() for r in parsed}

            extra_user, _ = self._collect_endpoint_records(
                zone_clean,
                f"/domains/{zone_clean}/user-records",
                allow_errors=True,
            )
            for rec in extra_user:
                if (rec.remote_id and rec.remote_id in seen_ids) or rec.canonical_key() in seen_keys:
                    continue
                parsed.append(rec)
                if rec.remote_id:
                    seen_ids.add(rec.remote_id)
                seen_keys.add(rec.canonical_key())

            try:
                dom_info = self._request(
                    "GET",
                    f"/domains/{zone_clean}",
                    operation="get_domain",
                    zone=zone_clean,
                    allow_404=True,
                ) or {}
                dom_obj = dom_info.get("domain") if isinstance(dom_info.get("domain"), dict) else dom_info
                subs = dom_obj.get("subdomains") if isinstance(dom_obj, dict) else []
                for sub_item in subs or []:
                    sub_fqdn = normalize_fqdn((sub_item or {}).get("fqdn") or "")
                    if not sub_fqdn or sub_fqdn == zone_clean:
                        continue
                    sub_recs, _ = self._collect_endpoint_records(
                        zone_clean,
                        f"/domains/{sub_fqdn}/dns-records",
                        allow_errors=True,
                    )
                    for srec in sub_recs:
                        # Если у записи поддомена subdomain пришёл как "@" или относительное
                        # дочернее имя (например, _aegis-challenge), привязываем к имени поддомена
                        if sub_fqdn.endswith("." + zone_clean):
                            rel_sub = sub_fqdn[: -(len(zone_clean) + 1)]
                            if srec.subdomain == "@":
                                srec = DnsRecord(
                                    fqdn=sub_fqdn,
                                    subdomain=rel_sub,
                                    rtype=srec.rtype,
                                    value=srec.value,
                                    ttl=srec.ttl,
                                    priority=srec.priority,
                                    weight=srec.weight,
                                    port=srec.port,
                                    remote_id=srec.remote_id,
                                )
                            elif srec.subdomain != rel_sub and not srec.subdomain.endswith("." + rel_sub):
                                combined_sub = f"{srec.subdomain}.{rel_sub}"
                                srec = DnsRecord(
                                    fqdn=build_fqdn(combined_sub, zone_clean),
                                    subdomain=combined_sub,
                                    rtype=srec.rtype,
                                    value=srec.value,
                                    ttl=srec.ttl,
                                    priority=srec.priority,
                                    weight=srec.weight,
                                    port=srec.port,
                                    remote_id=srec.remote_id,
                                )
                        if (srec.remote_id and srec.remote_id in seen_ids) or srec.canonical_key() in seen_keys:
                            continue
                        parsed.append(srec)
                        if srec.remote_id:
                            seen_ids.add(srec.remote_id)
                        seen_keys.add(srec.canonical_key())
            except Exception:
                pass

        self.last_attempts = max(1, total_attempts)
        return parsed

    def _ensure_subdomain_slot(self, zone_clean: str, subdomain: str) -> None:
        if not subdomain or subdomain == "@":
            return
        top_label = subdomain.split(".")[-1].strip()
        if not top_label or top_label.startswith("_"):
            return
        try:
            self._request(
                "POST",
                f"/domains/{zone_clean}/subdomains/{top_label}",
                operation="create_subdomain",
                zone=zone_clean,
                allow_404=True,
            )
        except Exception:
            pass

    def create_record(self, zone: str, record: DnsRecord) -> DnsRecord:
        zone_clean = normalize_fqdn(zone)
        if self._transport is None and record.subdomain and record.subdomain != "@":
            self._ensure_subdomain_slot(zone_clean, record.subdomain)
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
                self._ensure_subdomain_slot(zone_clean, record.subdomain)
                retry_body = dict(body)
                if self._transport is None and int(retry_body.get("ttl") or 0) < 300:
                    retry_body["ttl"] = 300
                try:
                    resp = self._request(
                        "POST",
                        f"/domains/{zone_clean}/dns-records",
                        operation="create_record",
                        zone=zone_clean,
                        json_body=retry_body,
                    ) or {}
                except (DnsZoneNotFoundError, DnsProviderApiError) as retry_err:
                    if self._transport is not None or getattr(retry_err, "status_code", None) not in (400, 404, 422):
                        raise
                    if "." in record.subdomain:
                        leaf_sub, parent_sub = record.subdomain.split(".", 1)
                        if parent_sub and not parent_sub.startswith("_"):
                            sub_body = {**retry_body, "subdomain": leaf_sub}
                            resp = self._request(
                                "POST",
                                f"/domains/{parent_sub}.{zone_clean}/dns-records",
                                operation="create_record",
                                zone=zone_clean,
                                json_body=sub_body,
                            ) or {}
                        else:
                            raise
                    elif not record.subdomain.startswith("_"):
                        sub_body = {k: v for k, v in retry_body.items() if k != "subdomain"}
                        resp = self._request(
                            "POST",
                            f"/domains/{record.subdomain}.{zone_clean}/dns-records",
                            operation="create_record",
                            zone=zone_clean,
                            json_body=sub_body,
                        ) or {}
                    else:
                        raise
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
