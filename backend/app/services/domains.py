"""Свои домены с автоматическим TLS.

Приложения живут в ВМ за пробросом портов, поэтому вместо k8s-Ingress
используем Caddy как реверс-прокси на хосте: он сам получает и продлевает
сертификаты Let's Encrypt (ACME) для каждого домена.

Caddy запускается с сетью хоста, поэтому доступен на 80/443 и одновременно
видит IP виртуалок на мосту. Конфиг кладём внутрь контейнера через docker API
(put_archive) — не завязываемся на путях хоста.
"""
import hashlib
import io
import json
import logging
import os
import re
import socket
import ssl
import tarfile
from typing import Optional

logger = logging.getLogger("app.services.domains")

CADDY_CONTAINER = "aegis-caddy"
CADDY_VOLUME = "aegis-caddy-data"      # тут Caddy хранит сертификаты
# Не голый caddy:2: DNS-провайдеры (см. panel_entry) — Go-плагины, которые
# линкуются в бинарник статически, поэтому образ собирается локально через
# xcaddy (aegis-caddy/Dockerfile), а не тянется из реестра.
CADDY_IMAGE = "aegis-caddy:local"
CADDY_BUILD_CONTEXT = "/app/repo/aegis-caddy"
REPO_ENV_PATH = "/app/repo/.env"
CADDYFILE_PATH = "/etc/caddy/Caddyfile"

# Боевой каталог Let's Encrypt. Задаётся явно, чтобы Caddy не уходил на
# staging после неудачных попыток — см. пояснение в build_caddyfile.
LETSENCRYPT_PROD_CA = "https://acme-v02.api.letsencrypt.org/directory"

# Сколько ждать перед тем, как просить Let's Encrypt проверить TXT-запись, и
# сколько всего ждать её распространения. Значения подобраны под NS Timeweb —
# см. подробный разбор в build_caddyfile.
ACME_PROPAGATION_DELAY = "2m"
ACME_PROPAGATION_TIMEOUT = "10m"

# Метка домена: буквы/цифры/дефис, до 63 символов; минимум два уровня.
DOMAIN_RE = re.compile(
    r"^(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))+$"
)


def host_ip() -> str:
    from app.core.netutils import detect_host_ip
    env_ip = (
        os.getenv("AEGIS_HOST_IP")
        or os.getenv("HOST_IP")
        or get_live_env_var("AEGIS_HOST_IP")
        or get_live_env_var("HOST_IP")
    )
    if env_ip and env_ip.strip():
        return env_ip.strip()
    return detect_host_ip()


def _resolve_ipv4_or_host_ip(candidate: Optional[str] = None) -> str:
    """Возвращает корректный IPv4-адрес сервера для A-записи (никогда не имя хоста)."""
    import ipaddress

    cand = (candidate or "").strip()
    if cand:
        try:
            c_addr = ipaddress.IPv4Address(cand)
            if not c_addr.is_loopback:
                return str(c_addr)
        except ValueError:
            pass
    hip = host_ip()
    try:
        return str(ipaddress.IPv4Address(hip))
    except ValueError:
        try:
            return socket.gethostbyname(hip)
        except OSError:
            return "172.20.0.1"


def get_live_env_var(key: str, env_path: Optional[str] = None) -> str:
    """Читает актуальное значение переменной из смонтированного .env (если есть),
    чтобы правки токена/доменов через веб-интерфейс сразу применялись и в
    backend, и в worker без пересоздания контейнеров."""
    target_path = REPO_ENV_PATH if env_path is None else env_path
    if target_path and os.path.isfile(target_path):
        try:
            found_commented = False
            found_val: Optional[str] = None
            with open(target_path, encoding="utf-8") as fh:
                for raw_line in fh:
                    line = raw_line.rstrip("\r\n")
                    if line.startswith(f"{key}="):
                        found_val = line.split("=", 1)[1].strip()
                    elif re.match(rf"^#\s*{re.escape(key)}=", line):
                        found_commented = True
            if found_val is not None:
                return found_val
            if found_commented:
                return ""
        except Exception as err:
            logger.debug(f"Не удалось прочитать {target_path} для {key}: {err}")
    return os.getenv(key, "")


def update_repo_env_vars(updates: dict, env_path: Optional[str] = None) -> bool:
    """Точечно обновляет заданные ключи в os.environ и в /app/repo/.env,
    не затрагивая пароли БД, ADMIN_TOKEN, AEGIS_SECRET_KEY и комментарии."""
    target_path = REPO_ENV_PATH if env_path is None else env_path
    clean_updates = {}
    for k, v in (updates or {}).items():
        if v is None:
            continue
        sval = str(v).strip().replace("\r", "").replace("\n", "")
        clean_updates[k] = sval
        if sval:
            os.environ[k] = sval
        else:
            os.environ.pop(k, None)

    if not clean_updates or not target_path or not os.path.isfile(target_path):
        return False

    try:
        with open(target_path, encoding="utf-8") as fh:
            lines = fh.read().splitlines()

        handled = set()
        new_lines = []
        for line in lines:
            matched_key = None
            for k in clean_updates:
                if line.startswith(f"{k}=") or re.match(rf"^#\s*{re.escape(k)}=", line):
                    matched_key = k
                    break
            if matched_key is not None:
                if matched_key not in handled:
                    val = clean_updates[matched_key]
                    if val:
                        new_lines.append(f"{matched_key}={val}")
                    else:
                        new_lines.append(f"# {matched_key}=  — не задан")
                    handled.add(matched_key)
            else:
                new_lines.append(line)

        for k, val in clean_updates.items():
            if k not in handled and val:
                new_lines.append(f"{k}={val}")

        with open(target_path, "w", encoding="utf-8") as fh:
            fh.write("\n".join(new_lines) + "\n")
        try:
            os.chmod(target_path, 0o600)
        except OSError:
            pass
        return True
    except Exception as err:
        logger.warning(f"Не удалось обновить {target_path}: {err}")
        return False


def acme_email() -> str:
    return get_live_env_var("ACME_EMAIL")


# Порт из frontend/nginx.conf: plain HTTP, только на loopback — сюда
# проксирует локальный Caddy, когда обслуживает домен самой панели.
PANEL_UPSTREAM = "127.0.0.1:8081"

# Оба сервиса из docker-compose.yml уже отдают себя обычным HTTP на loopback
# (webmail: контейнер roundcube слушает 80, наружу — 127.0.0.1:8082; minio:
# консоль на ":9001" без своего TLS) — отдельный plain-листенер, как для
# панели, им не нужен.
MAIL_UPSTREAM = "127.0.0.1:8082"
STORAGE_UPSTREAM = "127.0.0.1:9001"
# Веб-консоль RabbitMQ. Как и остальные служебные порты, слушает только
# 127.0.0.1 (см. docker-compose.yml) — до неё либо SSH-туннель, либо этот
# домен через Caddy. Учётные данные у неё свои: RABBITMQ_USER/RABBITMQ_PASS.
RABBITMQ_UPSTREAM = "127.0.0.1:15672"

# Служебные сервисы хоста, которым можно дать свой домен.
#
# Таблица, а не набор веток: раньше каждый новый сервис требовал править и
# system_domain_entries, и /api/domains/status, и add-domain.sh — и они
# разъезжались. Теперь достаточно строки здесь.
#
# Сюда попадает только то, что отдаёт HTTP: Caddy — реверс-прокси для HTTP, и
# СУБД через него не проксируются. PostgreSQL и MariaDB общаются по своему
# бинарному протоколу поверх TCP, поэтому домена у них быть не может — к ним
# подключаются по адресу и порту (см. «хаб подключения» у баз в панели).
SYSTEM_SERVICES = (
    # (env-переменная, upstream, человеческое имя)
    ("PANEL_DOMAIN", PANEL_UPSTREAM, "панель управления"),
    ("MAIL_DOMAIN", MAIL_UPSTREAM, "вебмейл (Roundcube)"),
    ("STORAGE_DOMAIN", STORAGE_UPSTREAM, "консоль хранилища (MinIO)"),
    ("RABBITMQ_DOMAIN", RABBITMQ_UPSTREAM, "консоль очереди (RabbitMQ)"),
)


def panel_domain() -> str:
    return get_live_env_var("PANEL_DOMAIN")


def mail_domain() -> str:
    return get_live_env_var("MAIL_DOMAIN")


def storage_domain() -> str:
    return get_live_env_var("STORAGE_DOMAIN")


def rabbitmq_domain() -> str:
    return get_live_env_var("RABBITMQ_DOMAIN")


def system_domains() -> dict:
    """{env-переменная в нижнем регистре: домен} — для /api/domains/status."""
    return {env.lower(): get_live_env_var(env) for env, _, _ in SYSTEM_SERVICES}


def timeweb_dns_token() -> str:
    return get_live_env_var("TIMEWEB_DNS_API_TOKEN")


def cloudflare_dns_token() -> str:
    return get_live_env_var("CLOUDFLARE_DNS_API_TOKEN")


# Имя провайдера здесь — это имя плагина Caddy (caddy-dns/<name>), поэтому
# оно же попадает в директиву `dns <name> <token>` Caddyfile. Плагины должны
# быть собраны в образ: см. aegis-caddy/Dockerfile.
DNS_PROVIDERS = (
    ("cloudflare", cloudflare_dns_token),
    ("timeweb", timeweb_dns_token),
)

DEFAULT_DNS_PROVIDER = "timeweb"


def dns_provider() -> tuple:
    """(имя провайдера, токен) из .env или ("", "").

    Провайдер не один намеренно: сервер за NAT — обычное дело не только у
    Timeweb, а DNS-01 работает у любого провайдера с API. Порядок фиксирован,
    чтобы при двух заданных токенах поведение не зависело от порядка словаря.
    """
    for name, getter in DNS_PROVIDERS:
        token = getter()
        if token:
            return name, token
    return "", ""


def dns_provider_with_db(db=None) -> tuple:
    """Возвращает (provider, token) из .env, а если в .env не задан — из активного
    подключения модуля «DNS-зоны» (SATimewebConnection).

    Критично для локального IP: если администратор ввёл токен Timeweb только во
    вкладке «DNS-зоны», записи TXT и A создавались успешно, но Caddy оставался
    без блока `dns timeweb <token>` и падал на HTTP-01 с ERR_SSL_PROTOCOL_ERROR.
    """
    name, token = dns_provider()
    if token:
        return name, token
    if db is not None:
        try:
            from sqlalchemy.orm import Session
            if isinstance(db, Session):
                from dns_manager.infrastructure.sa_repositories import ProviderConfigRepository
                active_cfg = ProviderConfigRepository(db).get_active()
                if active_cfg and active_cfg.token:
                    ptype = (active_cfg.provider_type or DEFAULT_DNS_PROVIDER).strip().lower()
                    if ptype in ("timeweb", "cloudflare"):
                        return ptype, active_cfg.token
        except Exception as err:
            logger.debug(f"dns_provider_with_db fallback skipped: {err}")
    return "", ""


def dns_token() -> str:
    """Токен активного провайдера — без разницы, какого именно."""
    return dns_provider()[1]


def _system_entry(domain: str, upstream: str, token: str, provider: str = "") -> Optional[dict]:
    if not domain or not token:
        return None
    entry = {"domain": domain, "upstream": upstream, "dns_token": token}
    if provider and provider != DEFAULT_DNS_PROVIDER:
        entry["dns_provider"] = provider
    return entry


def panel_entry(db=None) -> Optional[dict]:
    """Синтетическая запись для домена самой панели (не клиентской ВМ).

    Обычный ACME (HTTP-01) для неё не пройдёт: A-запись такого домена
    нарочно указывает на приватный IP (см. is_private_host_ip), а Let's
    Encrypt при HTTP-01 стучится на порт 80 ИЗВНЕ. Вместо этого просим Caddy
    подтвердить владение через DNS-01 у Timeweb — тогда он сам создаёт
    временную TXT-запись через API, и подключение к серверу снаружи для
    выпуска сертификата не требуется вовсе.

    None, если панель не настроена как отдельный домен (нет PANEL_DOMAIN
    или токена DNS-провайдера) — тогда всё ведёт себя как раньше.
    """
    provider, token = dns_provider_with_db(db)
    return _system_entry(panel_domain(), PANEL_UPSTREAM, token, provider)


def system_domain_entries(db=None) -> list:
    """Домены служебных сервисов хоста — не только панели.

    Почта, консоль MinIO и консоль RabbitMQ живут на том же самом хосте с тем
    же приватным IP, что и панель — упираются в ровно то же ограничение
    HTTP-01/TLS-ALPN-01 (см. panel_entry). Каждый сервис — своя отдельная,
    необязательная переменная окружения; ничего не настроено — ничего не
    добавляется, поведение не меняется.

    Список сервисов — в SYSTEM_SERVICES, добавление нового не требует правок
    здесь.
    """
    provider, token = dns_provider_with_db(db)
    entries = []
    for env, upstream, _label in SYSTEM_SERVICES:
        entry = _system_entry(get_live_env_var(env), upstream, token, provider)
        if entry:
            entries.append(entry)
    return entries


def default_target_port(vm) -> int:
    """Порт внутри ВМ, на который логично направить домен.

    Шаблон уже знает, где слушает его сервис: Grafana — 3000, Portainer —
    9000, всё остальное — обычный веб-сервер на 80. Спрашивать это у
    пользователя было лишним: он должен был помнить порт наизусть, а ошибка
    всплывала только через несколько минут — доменом, который никуда не ведёт.
    """
    from app.services.os_profiles import template_port

    return template_port(getattr(vm, "cloud_init_template", None)) or 80


def is_valid_domain(domain: str) -> bool:
    if not domain or len(domain) > 253:
        return False
    return bool(DOMAIN_RE.match(domain))


# ----------------------------- Конфиг Caddy ---------------------------------

def build_caddyfile(entries: list, email: str = "") -> str:
    """Собирает Caddyfile из списка {domain, upstream}.

    Caddy сам выпускает и продлевает сертификат для каждого блока сайта.
    """
    lines = []
    if email:
        lines += ["{", f"\temail {email}", "}", ""]

    for e in sorted(entries, key=lambda x: x["domain"]):
        lines.append(f"{e['domain']} {{")
        if e.get("dns_token"):
            # DNS-01 вместо обычного HTTP-01 — см. panel_entry().
            #
            # По умолчанию Caddy проверяет распространение записи, спрашивая
            # НАПРЯМУЮ авторитетные NS домена (в обход резолверов), а
            # propagation_delay=0 — идёт проверять сразу после создания
            # записи. На живом сервере это подводило несколько раз подряд:
            # прямой запрос к NS Timeweb по TCP:53 подвисал на ~40с и падал
            # по таймауту (похоже, исходящий TCP:53 наружу режет файрвол
            # хостера); без задержки Let's Encrypt иногда успевал спросить
            # раньше, чем новое значение TXT (токен каждой ACME-попытки
            # новый) реально разошлось; а когда одновременно заводили сразу
            # несколько доменов (панель + почта + хранилище), NS Timeweb не
            # укладывался и в дефолтный propagation_timeout=2m — Cloudflare
            # уже видел свежую запись, Google ещё нет. Резолверы ниже —
            # обычные публичные, они точно доступны с любого сервера;
            # задержка даёт записи время долистать TTL=600 до края; таймаут
            # увеличен с запасом под медленный NS.
            #
            # issuer задан ЯВНО и ровно один: по умолчанию Caddy держит список
            # УЦ (боевой Let's Encrypt, ZeroSSL) и метался бы между ними.
            #
            # test_dir указывает на ТОТ ЖЕ боевой каталог намеренно. Одного
            # явного issuer оказалось мало — это видно в логе живого сервера:
            #
            #   challenge failed ... ca=acme-v02        (боевой, попытка 1)
            #   using ACME account ... acme-staging-v02 (попытки 2 и 3)
            #
            # certmagic держит ОТДЕЛЬНЫЙ тестовый CA и после неудачи уходит
            # проверять настройку на него, чтобы не жечь лимиты боевого. Идея
            # разумная, а на практике вредит: staging и боевой выпуск идут по
            # одному и тому же имени _acme-challenge.<домен>, каждый пишет
            # туда свой токен и затирает чужой — отсюда «Incorrect TXT record
            # found». Плюс пока идёт этот крюк, у домена вообще нет годного
            # сертификата, и браузер отвечает «не удалось установить
            # защищённое соединение». Когда test_dir равен боевому каталогу,
            # переключаться некуда: все попытки идут по одному адресу.
            lines.append("\ttls {")
            lines.append(f"\t\tissuer acme {LETSENCRYPT_PROD_CA} {{")
            lines.append(f"\t\t\ttest_dir {LETSENCRYPT_PROD_CA}")
            if email:
                # Глобальный `email` относится к УЦ по умолчанию; у явного
                # issuer свой, иначе аккаунт ACME будет без контакта.
                lines.append(f"\t\t\temail {email}")
            lines.append(f"\t\t\tdns {e.get('dns_provider') or DEFAULT_DNS_PROVIDER} {e['dns_token']}")
            lines.append("\t\t\tresolvers 1.1.1.1 8.8.8.8")
            # 2 минуты, а не 30 секунд. NS Timeweb отдают свежую TXT-запись
            # медленнее: на живом сервере домен, поднятый с задержкой 30s,
            # получал NXDOMAIN на _acme-challenge три попытки подряд, а
            # соседний уложился за 36 секунд — то есть впритык, и повезло не
            # всем. Задержка стоит дешевле: она отодвигает только первую
            # проверку, а не весь выпуск.
            lines.append(f"\t\t\tpropagation_delay {ACME_PROPAGATION_DELAY}")
            lines.append(f"\t\t\tpropagation_timeout {ACME_PROPAGATION_TIMEOUT}")
            lines.append("\t\t}")
            lines.append("\t}")
        lines.append(f"\treverse_proxy {e['upstream']} {{")
        lines.append("\t\theader_up X-Forwarded-Host {host}")
        lines.append("\t\theader_up X-Forwarded-Port 443")
        # Приложения в ВМ (Nextcloud, WordPress, Grafana и др.) изначально знают
        # только свой локальный адрес:порт из cloud-init (например,
        # http://192.168.31.26:28004 или http://home.example.com:28004) и при
        # заходе по домену могут ответить 301/302 Location на него.
        # ВАЖНО: в первом аргументе header_down (Go RE2 regexp) нельзя писать
        # плейсхолдеры {host} — Caddy подставляет их только во втором аргументе.
        lines.append('\t\theader_down Location "^https?://[^/]+:[0-9]+(/.*)?$" "https://{host}$1"')
        lines.append('\t\theader_down Location "^https?://([0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+|localhost)(/.*)?$" "https://{host}$2"')
        lines.append("\t}")
        lines.append("}")
        lines.append("")

    if not entries:
        # Пустой конфиг невалиден — оставляем заглушку, чтобы Caddy стартовал.
        #
        # Порт НЕ 8080: Caddy работает в network_mode host (нужен доступ к
        # 80/443 хоста и к IP виртуалок напрямую), а на 8080 уже слушает сама
        # панель (frontend/nginx.conf). Пока не настроен ни один домен, кто из
        # них запустится раньше — тот и займёт порт; второй не забиндится и
        # тихо упадёт. Реальный симптом на живом сервере: вместо панели
        # браузер показывал "Aegis: домены не настроены" — заглушку Caddy,
        # выигравшего гонку за порт панели. Держим порт этой заглушки заведомо
        # не пересекающимся ни с чем из docker-compose.yml.
        lines.append("# нет активных доменов")
        lines.append(":18080 {")
        lines.append("\trespond \"Aegis: домены не настроены\" 200")
        lines.append("}")
        lines.append("")

    return "\n".join(lines)


CHALLENGE_PREFIX = "_aegis-challenge"
_STDLIB_GETHOSTBYNAME = socket.gethostbyname


def generate_verification_token() -> str:
    import secrets
    return "aegis-verify-" + secrets.token_hex(16)


def challenge_record_name(domain: str) -> str:
    return f"{CHALLENGE_PREFIX}.{domain}"


def _doh_query_records(name: str, rtype: str) -> list:
    """Резервный DNS-over-HTTPS запрос (Google / Cloudflare) по HTTPS:443.

    Нужен на домашних/корпоративных роутерах (192.168.x.x), где:
    1) dnsmasq с rebind-protection блокирует ответы A -> 192.168.x.x по UDP:53;
    2) провайдер перехватывает или режет внешние запросы UDP:53 к 1.1.1.1/8.8.8.8.
    """
    import httpx

    clean_name = (name or "").strip().rstrip(".")
    want_type = 1 if rtype.upper() == "A" else 16
    endpoints = (
        ("https://dns.google/resolve", {"name": clean_name, "type": rtype.upper()}, {}),
        (
            "https://cloudflare-dns.com/dns-query",
            {"name": clean_name, "type": rtype.upper()},
            {"Accept": "application/dns-json"},
        ),
    )
    out = []
    for url, params, headers in endpoints:
        try:
            with httpx.Client(timeout=3.0, headers=headers) as client:
                resp = client.get(url, params=params)
            if resp.status_code != 200:
                continue
            payload = resp.json() or {}
            for ans in payload.get("Answer") or []:
                if int(ans.get("type") or 0) != want_type:
                    continue
                raw_data = str(ans.get("data") or "").strip()
                if not raw_data:
                    continue
                if want_type == 16:
                    # TXT в DNS-JSON возвращается в кавычках: "\"aegis-verify-...\""
                    if len(raw_data) >= 2 and raw_data.startswith('"') and raw_data.endswith('"'):
                        raw_data = raw_data[1:-1].replace('" "', "")
                out.append(raw_data)
            if out:
                return out
        except Exception:
            continue
    return out


def _public_dns_resolve_txt(name: str) -> list:
    """Дополнительная проверка TXT через альтернативные публичные резолверы, системный DNS и DoH."""
    values = []
    try:
        import dns.resolver

        for ns_list in (["77.88.8.8", "9.9.9.9"], None):
            try:
                res = dns.resolver.Resolver(configure=(ns_list is None))
                if ns_list is not None:
                    res.nameservers = ns_list
                res.timeout = 3
                res.lifetime = 5
                answers = res.resolve(name, "TXT")
                for rdata in answers:
                    for chunk in getattr(rdata, "strings", []):
                        val = chunk.decode(errors="ignore") if isinstance(chunk, bytes) else str(chunk)
                        if val.strip():
                            values.append(val.strip())
                if values:
                    return values
            except Exception:
                continue
    except Exception:
        pass

    for val in _doh_query_records(name, "TXT"):
        if val.strip():
            values.append(val.strip())
    return values


def _public_dns_resolve_a(domain: str) -> Optional[str]:
    """Дополнительный резолв A-записи в обход DNS-rebind фильтра локального роутера."""
    import ipaddress

    try:
        import dns.resolver

        for ns_list in (["1.1.1.1", "8.8.8.8"], ["77.88.8.8", "9.9.9.9"]):
            try:
                res = dns.resolver.Resolver(configure=False)
                res.nameservers = ns_list
                res.timeout = 3
                res.lifetime = 5
                answers = res.resolve(domain, "A")
                for rdata in answers:
                    cand = str(getattr(rdata, "address", "") or rdata).strip()
                    try:
                        ipaddress.IPv4Address(cand)
                        return cand
                    except ValueError:
                        continue
            except Exception:
                continue
    except Exception:
        pass

    for cand in _doh_query_records(domain, "A"):
        try:
            ipaddress.IPv4Address(cand)
            return cand
        except ValueError:
            continue
    return None


def check_ownership(domain: str, token: str) -> tuple:
    """Проверяет TXT-запись _aegis-challenge.<домен> с нашим токеном.

    Без этого любой пользователь панели мог бы добавить чужой домен, который
    и так указывает на этот сервер (например, домен самой панели), и увести
    его трафик на свою ВМ. Поэтому владение подтверждается отдельно от A-записи.
    """
    if not token:
        return False, "нет токена подтверждения"
    name = challenge_record_name(domain)
    try:
        import dns.resolver
    except ImportError:
        return False, "на сервере не установлен dnspython"

    # Системный резолвер (обычно локальный стаб systemd-resolved) сдаётся по
    # своему таймауту раньше, чем успевает дождаться ответа от медленных
    # авторитетных NS — на живом сервере тот же NS Timeweb (139.45.249.139)
    # отвечал на некоторые запросы 3+ секунды (см. build_caddyfile/
    # propagation_delay). Публичные резолверы обычно терпеливее и не путают
    # "сервер не ответил вовремя" с NXDOMAIN.
    is_real_dnspython = True
    if hasattr(dns.resolver, "Resolver"):
        is_real_dnspython = getattr(dns.resolver.Resolver, "__module__", "").startswith("dns.")
        resolver = dns.resolver.Resolver(configure=False)
        resolver.nameservers = ["1.1.1.1", "8.8.8.8"]
        resolver.timeout = 5
        resolver.lifetime = 10
        resolve_fn = resolver.resolve
    else:
        resolve_fn = dns.resolver.resolve

    primary_err = None
    answers = None
    try:
        answers = resolve_fn(name, "TXT")
    except Exception as e:
        primary_err = e

    if answers is not None:
        for rdata in answers:
            for chunk in getattr(rdata, "strings", []):
                value = chunk.decode(errors="ignore") if isinstance(chunk, bytes) else str(chunk)
                if value.strip() == token:
                    return True, "владение подтверждено"

    if is_real_dnspython and not os.environ.get("PYTEST_CURRENT_TEST"):
        for fallback_val in _public_dns_resolve_txt(name):
            if fallback_val == token:
                return True, "владение подтверждено"

    if primary_err is not None:
        return False, f"TXT-запись {name} не найдена: {primary_err}"
    return False, f"в TXT-записи {name} нет нужного значения"


def check_dns(domain: str, expected_ip: str = None) -> tuple:
    """Проверяет, что A-запись домена указывает на наш хост.
    Возвращает (ok, resolved_ip_or_error)."""
    expected = expected_ip or host_ip()
    allow_public_fallback = (
        socket.gethostbyname is _STDLIB_GETHOSTBYNAME
        and not os.environ.get("PYTEST_CURRENT_TEST")
    )

    # host_for_links() (см. netutils, вызывающая сторона в api/domains.py)
    # отдаёт не всегда IP — если панель открыта по доменному имени (например,
    # по PANEL_DOMAIN, который сам указывает на приватный IP), expected_ip
    # приходит сюда как это самое имя. Сравнение строки-домена со строкой-IP
    # другого домена не совпадёт никогда, даже если оба домена ведут на один
    # и тот же сервер — резолвим такое имя в IP перед сравнением.
    import ipaddress
    expected_was_hostname = False
    try:
        ipaddress.ip_address(expected)
    except ValueError:
        expected_was_hostname = True
        try:
            expected = socket.gethostbyname(expected)
        except OSError as e:
            alt_exp = _public_dns_resolve_a(expected) if allow_public_fallback else None
            if alt_exp:
                expected = alt_exp
            else:
                return False, f"не удалось определить IP для {expected_ip}: {e}"

    try:
        resolved = socket.gethostbyname(domain)
    except Exception as e:
        alt_res = _public_dns_resolve_a(domain) if allow_public_fallback else None
        if alt_res:
            resolved = alt_res
        else:
            return False, f"DNS не резолвится: {e}"
    if resolved != expected:
        if expected_was_hostname and resolved == host_ip():
            return True, resolved
        return False, f"A-запись указывает на {resolved}, ожидается {expected}"
    return True, resolved


# --------------------------- Разрешение целей -------------------------------

def resolve_upstream(db, k8s, dom):
    """Возвращает ('ip:port', None) для домена или (None, причина)."""
    from app.models.models import AppDeployment, VMTask

    if dom.target_type == "deployment":
        dep = db.query(AppDeployment).filter(AppDeployment.id == dom.target_id).first()
        if not dep:
            return None, "деплой не найден"
        vm = db.query(VMTask).filter(VMTask.id == dep.vm_id).first() if dep.vm_id else None
    else:
        vm = db.query(VMTask).filter(VMTask.id == dom.target_id).first()

    if not vm:
        return None, "ВМ не найдена"

    ip = None
    try:
        from app.core.netutils import pick_external_ip
        ips = (k8s.get_vm(vm.name) or {}).get("ips") or []
        ip = pick_external_ip(ips) if ips else None
    except Exception as e:
        logger.warning(f"resolve_upstream {dom.domain}: {e}")
    ip = ip or vm.static_ip  # статический IP как надёжный запасной вариант
    if not ip:
        return None, "у ВМ ещё нет IP"
    return f"{ip}:{dom.target_port}", None


def build_entries(db, k8s) -> list:
    """Список {domain, upstream} для доменов, готовых к проксированию.

    Требуется И подтверждённое владение (TXT), И корректная A-запись — иначе
    домен вообще не попадёт в конфиг прокси.
    """
    from app.models.models import Domain

    entries = list(system_domain_entries(db=db))

    # Тот же приватный IP, что мешает панели (см. panel_entry), мешает и
    # клиентским доменам: HTTP-01/TLS-ALPN-01 требуют, чтобы Let's Encrypt
    # мог достучаться до хоста извне, а с приватным IP это невозможно в
    # принципе — живой пример: "no valid A records found for <домен>"
    # (Let's Encrypt просто не считает приватный адрес валидным). Caddy
    # сидит на одном-единственном хосте (network_mode host), так что для
    # всех доменов это одно и то же да/нет — проверяем раз, а не на каждый
    # домен отдельно.
    provider, token = dns_provider_with_db(db) if is_private_host_ip() else ("", "")

    ready = db.query(Domain).filter(
        Domain.dns_ok == True, Domain.ownership_ok == True  # noqa: E712
    ).all()
    for dom in ready:
        upstream, err = resolve_upstream(db, k8s, dom)
        if upstream:
            entry = {"domain": dom.domain, "upstream": upstream}
            if token:
                entry["dns_token"] = token
                if provider != DEFAULT_DNS_PROVIDER:
                    entry["dns_provider"] = provider
            entries.append(entry)
    return entries


# --------------------------- Управление Caddy -------------------------------

def is_private_host_ip(ip: str = None) -> bool:
    """True, если адрес хоста не виден из интернета.

    Let's Encrypt проверяет домен, обращаясь к порту 80 ИЗВНЕ. Если A-запись
    указывает на адрес из приватного диапазона (192.168.x, 10.x, 172.16–31.x),
    проверка не пройдёт никогда, а неудачные попытки расходуют лимиты ACME.
    Поэтому предупреждаем до того, как пользователь начнёт править DNS.
    """
    import ipaddress
    try:
        addr = ipaddress.ip_address(ip or host_ip())
    except ValueError:
        return False
    return addr.is_private or addr.is_loopback or addr.is_link_local


def caddy_status(docker_client, host: str = "") -> dict:
    """host — адрес, по которому открыта панель (см. netutils.host_for_links).

    Раньше здесь всегда стоял detect_host_ip(), а он в первую очередь читает
    AEGIS_HOST_IP. Если переменную однажды задали, подсказка «A @ → ...»
    показывала её вместо фактического адреса сервера, даже когда панель
    открыта по совсем другому адресу.
    """
    current_ip = host or host_ip()
    info = {
        "docker": False,
        "running": False,
        "host_ip": current_ip,
        "host_ip_is_private": is_private_host_ip(current_ip),
    }
    if not docker_client or not docker_client.is_available():
        return info
    info["docker"] = True
    try:
        c = docker_client.client.containers.get(CADDY_CONTAINER)
        info["running"] = (c.status == "running")
    except Exception:
        info["running"] = False
    return info


def _caddy_failure_reason(c) -> str:
    """Последние строки лога контейнера — чтобы причина падения была видна.

    Вотчдог умеет пересоздать зацикленный Caddy, но раньше писал в лог только
    сам факт: «зациклен на перезапуске». Настоящая причина (обычно «address
    already in use» — порт 80 или 443 занят чем-то на хосте) оставалась
    только внутри контейнера, и добраться до неё можно было лишь вручную
    через docker logs. Теперь она попадает в лог воркера сразу.
    """
    try:
        raw = c.logs(tail=15, stdout=True, stderr=True)
        text = raw.decode("utf-8", errors="ignore").strip() if isinstance(raw, bytes) else str(raw).strip()
        return text or "(лог контейнера пуст)"
    except Exception as e:
        return f"(не удалось прочитать лог контейнера: {e})"


def _caddyfile_tar(content: str) -> io.BytesIO:
    """Упаковывает Caddyfile в tar для put_archive."""
    data = content.encode()
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tar:
        info = tarfile.TarInfo(name="Caddyfile")
        info.size = len(data)
        info.mode = 0o644
        tar.addfile(info, io.BytesIO(data))
    buf.seek(0)
    return buf


# Сколько раз Docker должен успеть перезапустить контейнер, прежде чем мы
# считаем его зациклившимся, а не просто «стартует чуть дольше обычного».
CADDY_CRASH_LOOP_THRESHOLD = 3


def _ensure_caddy_image(cli):
    """Гарантирует наличие образа с плагином caddy-dns/timeweb.

    В отличие от остальных образов (см. docker_client.ensure_image) этот
    нельзя просто скачать: DNS-провайдеры Caddy — Go-модули, линкуемые в
    бинарник статически на этапе сборки (aegis-caddy/Dockerfile), готового
    образа с нужным плагином в публичных реестрах нет.
    """
    from docker.errors import ImageNotFound
    try:
        cli.images.get(CADDY_IMAGE)
        return False
    except ImageNotFound:
        logger.info(f"Собираю образ {CADDY_IMAGE} с плагином caddy-dns/timeweb (первый раз — пара минут)...")
        cli.images.build(path=CADDY_BUILD_CONTEXT, tag=CADDY_IMAGE, rm=True)
        logger.info(f"Образ {CADDY_IMAGE} собран.")
        return True


def _create_caddy(cli, caddyfile: str):
    """Создаёт и запускает Caddy с нуля — общий путь и для первого запуска,
    и для восстановления после зацикленного рестарта (см. ensure_caddy)."""
    _ensure_caddy_image(cli)

    c = cli.containers.create(
        CADDY_IMAGE,
        name=CADDY_CONTAINER,
        detach=True,
        network_mode="host",           # 80/443 хоста + доступ к IP виртуалок
        restart_policy={"Name": "always"},
        volumes={CADDY_VOLUME: {"bind": "/data", "mode": "rw"}},
        command=f"caddy run --config {CADDYFILE_PATH} --adapter caddyfile",
    )
    c.put_archive(os.path.dirname(CADDYFILE_PATH), _caddyfile_tar(caddyfile))
    c.start()
    return c


def _caddy_crash_looping(c) -> bool:
    """Дешёвая проверка состояния уже полученного контейнера (без docker exec) —
    годится для частого опроса вотчдогом, в отличие от полной ensure_caddy."""
    c.reload()
    restart_count = c.attrs.get("RestartCount", 0)
    return c.status == "restarting" or restart_count >= CADDY_CRASH_LOOP_THRESHOLD


# Состояния, из которых контейнер сам уже не выйдет: restart_policy=always
# не действует на контейнер, остановленный явно (docker stop) — он так и
# останется exited, сколько ни жди.
CADDY_STOPPED_STATES = ("exited", "created", "dead", "paused")


def _caddy_state(c) -> Optional[str]:
    """Что не так с контейнером: "crash-loop", "stopped" или None (всё в порядке).

    Различать важно, потому что лечится это по-разному: зацикленный надо
    сносить и создавать заново, а просто остановленный — всего лишь
    запустить. Раньше вотчдог знал только про зацикленный, и Caddy,
    оказавшийся в exited (например, после docker stop или перезапуска демона
    Docker), не поднимался уже никогда: доменов нет — значит, ensure_caddy
    никто не вызовет, а вотчдог такое состояние не считал проблемой.
    """
    if _caddy_crash_looping(c):
        return "crash-loop"
    if c.status in CADDY_STOPPED_STATES:
        return "stopped"
    return None


def ensure_caddy(docker_client, caddyfile: str):
    """Создаёт (если нужно) и запускает Caddy с актуальным конфигом.

    Обнаруженный на живом сервере случай: контейнер не мог занять порт (тот
    же :8080, что и у панели — см. build_caddyfile) и с restart_policy=always
    Docker перезапускал его непрерывно. put_archive/start/reload из старой
    версии этой функции контейнеру в таком состоянии не помогали — файл
    конфига переписывался, но падающий процесс продолжал падать со старым
    закешированным состоянием, и панель оставалась недоступна, пока кто-то не
    удалял контейнер вручную. Теперь зацикленный рестарт распознаётся сам
    (см. _caddy_crash_looping) и лечится единственным надёжным способом —
    снести контейнер и создать заново, а не пытаться его оживить.
    """
    import docker.errors
    cli = docker_client.client
    try:
        c = cli.containers.get(CADDY_CONTAINER)
    except docker.errors.NotFound:
        _create_caddy(cli, caddyfile)
        return {"status": "created"}

    if _caddy_crash_looping(c):
        logger.warning(
            f"{CADDY_CONTAINER} зациклен на перезапуске (status={c.status}, "
            f"RestartCount={c.attrs.get('RestartCount', 0)}) — пересоздаю вместо попытки оживить.\n"
            f"Последние строки его лога:\n{_caddy_failure_reason(c)}"
        )
        c.remove(force=True)
        _create_caddy(cli, caddyfile)
        return {"status": "recreated_after_crash_loop"}

    c.put_archive(os.path.dirname(CADDYFILE_PATH), _caddyfile_tar(caddyfile))
    if c.status != "running":
        c.start()
        return {"status": "started"}
    return reload_caddy(docker_client)


def reconcile_caddy(db, k8s, docker_client) -> bool:
    """Вотчдог для периодического опроса: чинит зацикленный Caddy сам, без
    участия пользователя. Без настроенных доменов ничего в панели не вызывает
    ensure_caddy() автоматически — единственным способом восстановления был
    ручной `docker rm` на самом сервере. Возвращает True, если пересоздавали.

    Дешёвая проверка _caddy_crash_looping() выполняется на каждый тик;
    дорогая пересборка конфига (запрос к БД и K8s под build_entries) — только
    когда контейнер реально найден зацикленным.
    """
    import docker.errors
    try:
        c = docker_client.client.containers.get(CADDY_CONTAINER)
    except docker.errors.NotFound:
        # Раньше «нечего лечить» было верно всегда: без доменов в БД никто
        # не вызывал ensure_caddy(), а значит, и создавать нечего. Теперь
        # panel_entry() может дать непустой список entries ещё до того, как
        # в БД появится хоть один клиентский домен — тогда именно вотчдог
        # (единственное, что тикает само по себе, без участия пользователя)
        # должен поднять Caddy впервые.
        entries = build_entries(db, k8s)
        if not entries:
            return False  # ещё не создавался и разворачивать нечего
        _create_caddy(docker_client.client, build_caddyfile(entries, acme_email()))
        return True
    except Exception as e:
        logger.error(f"reconcile_caddy: не удалось получить контейнер {CADDY_CONTAINER}: {e}")
        return False

    state = _caddy_state(c)
    if state is None:
        return False

    # Причина — в лог сразу, до пересоздания: после него контейнер будет уже
    # новый, и прежние строки о падении пропадут вместе со старым.
    logger.warning(
        f"{CADDY_CONTAINER}: состояние «{state}». Последние строки его лога:\n"
        f"{_caddy_failure_reason(c)}"
    )

    if state == "stopped":
        # Останавливать Caddy незачем ни одному сценарию панели, поэтому
        # exited — это всегда сбой. Пробуем просто запустить: конфиг в
        # контейнере уже лежит, пересобирать его (запрос в БД и K8s) ради
        # этого не нужно.
        try:
            c.start()
            logger.warning(f"{CADDY_CONTAINER} был остановлен ({c.status}) — запущен вотчдогом.")
            return True
        except Exception as e:
            # Не запускается — значит, дело не в том, что его просто
            # остановили (так бывает при занятом порте). Лечим тем же
            # надёжным способом, что и зацикленный: сносим и создаём заново.
            # Через ensure_caddy идти нельзя — она попыталась бы стартовать
            # ровно этот же контейнер и упала бы снова.
            logger.error(f"Не удалось запустить {CADDY_CONTAINER}, пересоздаю: {e}")
            try:
                c.remove(force=True)
            except Exception as rm_err:
                logger.error(f"Не удалось удалить {CADDY_CONTAINER}: {rm_err}")
                return False
            entries = build_entries(db, k8s)
            _create_caddy(docker_client.client, build_caddyfile(entries, acme_email()))
            return True

    entries = build_entries(db, k8s)
    caddyfile = build_caddyfile(entries, acme_email())
    ensure_caddy(docker_client, caddyfile)
    return True


_synced_vm_domains: set = set()


def sync_domain_to_vm_app(domain: str, vm_ip: str, password: str) -> bool:
    """Обновляет PUBLIC_HOST/PUBLIC_URL и прокси-настройки приложения маркетплейса
    внутри уже запущенной ВМ (например, Nextcloud, Ghost, Grafana, n8n), чтобы
    при переходе по HTTPS-домену оно не редиректило на локальный IP:порт."""
    import base64
    import shlex
    from app.services.marketplace import NEXTCLOUD_PROXY_PHP
    from app.services.ssh_inspector import SSHInspector

    if not is_valid_domain(domain) or not vm_ip or not password:
        return False

    q_dom = shlex.quote(domain)
    q_url = shlex.quote(f"https://{domain}")
    php_b64 = base64.b64encode(NEXTCLOUD_PROXY_PHP.encode("utf-8")).decode("ascii")

    remote_script = (
        "set -e; "
        "if [ ! -f /opt/app/docker-compose.yml ]; then exit 0; fi; "
        "changed=0; "
        "if [ -f /opt/app/.env ]; then "
        f"  if ! grep -qxF 'PUBLIC_URL=https://{domain}' /opt/app/.env 2>/dev/null; then "
        "    sed -i '/^PUBLIC_HOST=/d;/^PUBLIC_URL=/d' /opt/app/.env; "
        f"    printf 'PUBLIC_HOST=%s\\nPUBLIC_URL=%s\\n' {q_dom} {q_url} >> /opt/app/.env; "
        "    changed=1; "
        "  fi; "
        "fi; "
        "if grep -qi 'nextcloud:' /opt/app/docker-compose.yml 2>/dev/null; then "
        "  if grep -qE 'OVERWRITEHOST:|OVERWRITEPROTOCOL:[[:space:]]*http' /opt/app/docker-compose.yml 2>/dev/null; then "
        "    sed -i '/OVERWRITEHOST:/d;/OVERWRITEPROTOCOL:/d' /opt/app/docker-compose.yml; "
        "    if ! grep -q 'TRUSTED_PROXIES:' /opt/app/docker-compose.yml; then "
        "      sed -i 's/NEXTCLOUD_TRUSTED_DOMAINS:.*/NEXTCLOUD_TRUSTED_DOMAINS: \"${PUBLIC_HOST} localhost\"\\n      TRUSTED_PROXIES: \"10.0.0.0\\/8 172.16.0.0\\/12 192.168.0.0\\/16 127.0.0.1\\/32\"/' /opt/app/docker-compose.yml; "
        "    fi; "
        "    cd /opt/app && (docker compose up -d >/dev/null 2>&1 || docker-compose up -d >/dev/null 2>&1 || true); "
        "  fi; "
        f"  printf '%s' '{php_b64}' | base64 -d > /opt/app/z-aegis-proxy.config.php; "
        "  cid=$(cd /opt/app && (docker compose ps -q app 2>/dev/null || docker-compose ps -q app 2>/dev/null) | head -n1); "
        "  if [ -n \"$cid\" ]; then "
        "    docker exec \"$cid\" rm -f /var/www/html/config/reverse-proxy.config.php >/dev/null 2>&1 || true; "
        "    docker cp /opt/app/z-aegis-proxy.config.php \"$cid:/var/www/html/config/z-aegis-proxy.config.php\" && "
        "    docker exec \"$cid\" chown www-data:www-data /var/www/html/config/z-aegis-proxy.config.php || true; "
        f"    docker exec -u www-data \"$cid\" php occ config:system:set overwritehost --value={q_dom} >/dev/null 2>&1 || true; "
        "    docker exec -u www-data \"$cid\" php occ config:system:set overwriteprotocol --value=https >/dev/null 2>&1 || true; "
        f"    docker exec -u www-data \"$cid\" php occ config:system:set overwrite.cli.url --value={q_url} >/dev/null 2>&1 || true; "
        f"    docker exec -u www-data \"$cid\" php occ config:system:set trusted_domains 2 --value={q_dom} >/dev/null 2>&1 || true; "
        "  fi; "
        "elif [ \"$changed\" -eq 1 ]; then "
        "  cd /opt/app && (docker compose up -d >/dev/null 2>&1 || docker-compose up -d >/dev/null 2>&1 || true); "
        "fi"
    )

    for ssh_user in ("root", "ubuntu"):
        insp = SSHInspector(vm_ip, ssh_user, password)
        target = jump = None
        try:
            target, jump = insp.open(timeout=6)
            cmd = remote_script if ssh_user == "root" else (
                f"sudo -n bash -c {shlex.quote(remote_script)} || "
                f"printf '%s\\n' {shlex.quote(password)} | sudo -S bash -c {shlex.quote(remote_script)}"
            )
            _stdin, stdout, _stderr = target.exec_command(f"bash -c {shlex.quote(cmd)}", timeout=40)
            code = stdout.channel.recv_exit_status()
            if code == 0:
                logger.info(f"Настройки домена {domain} синхронизированы с приложением в ВМ {vm_ip}.")
                return True
        except Exception as err:
            logger.debug(f"SSH-синхронизация домена {domain} ({ssh_user}@{vm_ip}): {err}")
        finally:
            insp.close_clients(target, jump)
    return False


def schedule_domain_vm_sync(db, k8s, *, force: bool = False) -> None:
    """В фоне обновляет PUBLIC_URL/Nextcloud-конфиг у готовых доменов маркетплейса."""
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return
    try:
        import threading
        from app.core.crypto import decrypt_secret
        from app.models.models import AppDeployment, Domain, VMTask
        from app.services.vm_ssh_access import ssh_access_policy

        ready = db.query(Domain).filter(
            Domain.dns_ok == True, Domain.ownership_ok == True  # noqa: E712
        ).all()
        jobs = []
        for dom in ready:
            if dom.target_type == "deployment":
                dep = db.query(AppDeployment).filter(AppDeployment.id == dom.target_id).first()
                vm = db.query(VMTask).filter(VMTask.id == dep.vm_id).first() if dep and dep.vm_id else None
            else:
                vm = db.query(VMTask).filter(VMTask.id == dom.target_id).first()
            if not vm or not getattr(vm, "vm_password", None):
                continue
            if not ssh_access_policy(vm).get("web_terminal_enabled"):
                continue
            upstream, _err = resolve_upstream(db, k8s, dom)
            vm_ip = upstream.rsplit(":", 1)[0] if upstream and ":" in upstream else vm.static_ip
            if not vm_ip:
                continue
            key = (vm_ip, dom.domain)
            if not force and key in _synced_vm_domains:
                continue
            try:
                pw = decrypt_secret(vm.vm_password)
            except Exception:
                continue
            jobs.append((key, dom.domain, vm_ip, pw))

        if not jobs:
            return

        def _worker():
            for key, dname, vip, vpw in jobs:
                if sync_domain_to_vm_app(dname, vip, vpw):
                    _synced_vm_domains.add(key)

        threading.Thread(target=_worker, daemon=True, name="aegis-domain-vm-sync").start()
    except Exception as err:
        logger.debug(f"Пропуск фоновой синхронизации домена с ВМ: {err}")


_last_applied_caddyfile_hash: Optional[str] = None


def apply_config(db, k8s=None, *, force_vm_sync: bool = False) -> dict:
    """Пересобирает Caddyfile из активных доменов и применяет его.

    Никогда не бросает исключение: применение конфига — побочный эффект
    добавления/удаления домена, и его сбой не должен ронять сам запрос.
    Живёт здесь, а не в api/domains.py, потому что то же самое нужно фоновой
    доперепроверке доменов в воркере (autoverify_tick).
    """
    global _last_applied_caddyfile_hash
    from app.core.docker_client import HostDockerClient

    try:
        docker_client = HostDockerClient()   # __init__ уже подключается
        if not docker_client.is_available():
            return {"applied": False, "reason": "Docker недоступен"}
        if k8s is None:
            from app.core.k8s_client import K8sClient
            k8s = K8sClient()
        entries = build_entries(db, k8s)
        caddyfile = build_caddyfile(entries, acme_email())
    except Exception as e:
        logger.error(f"Не удалось собрать конфиг Caddy: {e}")
        return {"applied": False, "reason": str(e)}
    try:
        schedule_domain_vm_sync(db, k8s, force=force_vm_sync)
        ensure_caddy(docker_client, caddyfile)
        _last_applied_caddyfile_hash = hashlib.sha256(caddyfile.encode("utf-8")).hexdigest()
        return {"applied": True, "sites": len(entries)}
    except Exception as e:
        logger.error(f"Не удалось применить конфиг Caddy: {e}")
        return {"applied": False, "reason": str(e)}


# ---------------------- Проверка выпуска SSL-сертификата ---------------------

def _humanize_acme_error(raw: str) -> str:
    """Превращает сырое сообщение ошибки CertMagic / Let's Encrypt из логов Caddy
    в понятную русскоязычную диагностику."""
    low = (raw or "").lower()
    if "no valid a records found" in low or "private ip" in low:
        return (
            "Домен указывает на локальный IP-адрес без токена DNS-01. "
            "Добавьте API-токен Timeweb или Cloudflare в разделе «Домены» или «DNS-зоны»."
        )
    if "401" in low or "unauthorized" in low or "invalid token" in low or "authentication" in low:
        return (
            "DNS-провайдер отклонил API-токен (401 Unauthorized). "
            "Проверьте актуальность токена Timeweb / Cloudflare."
        )
    if "403" in low or "forbidden" in low:
        return "Недостаточно прав у API-токена DNS-провайдера (403 Forbidden)."
    if "ratelimited" in low or "too many certificates" in low or "too many failed authorizations" in low:
        return "Превышен лимит запросов Let's Encrypt (Rate Limit). Повторите попытку позже."
    if "time limit exceeded" in low or "propagation" in low or "nxdomain" in low or "incorrect txt record" in low:
        return (
            "Запись _acme-challenge ещё не разошлась по публичным DNS вовремя. "
            "Прокси Caddy автоматически повторит выпуск."
        )
    if ("zone" in low and "not found" in low) or "could not determine zone" in low:
        return "Зона домена не найдена в аккаунте подключённого DNS-провайдера."
    if "connection refused" in low or "i/o timeout" in low or "http-01" in low or "tls-alpn-01" in low:
        return (
            "Let's Encrypt не смог подключиться к серверу снаружи (порты 80/443). "
            "Откройте порты 80/443 или укажите API-токен DNS-01."
        )
    cleaned = " ".join((raw or "").split())
    if len(cleaned) > 240:
        cleaned = cleaned[:237] + "..."
    return cleaned or "Сбой получения сертификата в прокси Caddy"


_ACME_RETRY_STATE_FILE = "/tmp/aegis-acme-retry.json"
_acme_retry_since: dict = {}


def _record_acme_retry(domain: str, ts: Optional[float] = None) -> float:
    """Фиксирует момент ручного перезапуска выпуска SSL для домена, чтобы старые
    строки ошибок в логе контейнера Caddy не перекрывали новый цикл ACME."""
    import time

    needle = (domain or "").strip().lower().rstrip(".")
    now_ts = float(ts if ts is not None else time.time())
    if not needle:
        return now_ts
    _acme_retry_since[needle] = now_ts
    try:
        data = {}
        if os.path.isfile(_ACME_RETRY_STATE_FILE):
            with open(_ACME_RETRY_STATE_FILE, "r", encoding="utf-8") as fh:
                loaded = json.load(fh)
                if isinstance(loaded, dict):
                    data = loaded
        data[needle] = now_ts
        with open(_ACME_RETRY_STATE_FILE, "w", encoding="utf-8") as wf:
            json.dump(data, wf)
    except Exception as err:
        logger.debug(f"_record_acme_retry({needle}): {err}")
    return now_ts


def _get_acme_retry_since(domain: str) -> float:
    needle = (domain or "").strip().lower().rstrip(".")
    if not needle:
        return 0.0
    mem_ts = float(_acme_retry_since.get(needle) or 0.0)
    file_ts = 0.0
    try:
        if os.path.isfile(_ACME_RETRY_STATE_FILE):
            with open(_ACME_RETRY_STATE_FILE, "r", encoding="utf-8") as fh:
                loaded = json.load(fh)
                if isinstance(loaded, dict) and needle in loaded:
                    file_ts = float(loaded[needle] or 0.0)
    except Exception:
        file_ts = 0.0
    return max(mem_ts, file_ts)


def inspect_caddy_acme_status(domain: str, docker_client=None) -> tuple:
    """Читает последние логи контейнера aegis-caddy для конкретного домена и
    определяет состояние ACME: ('obtained' | 'issuing' | 'error', описание)."""
    needle = (domain or "").strip().lower()
    if not needle:
        return "error", "Некорректное доменное имя"

    since_ts = _get_acme_retry_since(needle)

    try:
        if docker_client is None:
            from app.core.docker_client import HostDockerClient
            docker_client = HostDockerClient()
        cli = getattr(docker_client, "client", None)
        if not cli:
            return "issuing", "Ожидание подключения к Docker для проверки статуса Caddy..."
        try:
            c = cli.containers.get(CADDY_CONTAINER)
        except Exception:
            return "error", "Ошибка выпуска SSL: прокси-контейнер aegis-caddy ещё не создан."

        c.reload()
        if c.status != "running":
            return "error", f"Ошибка выпуска SSL: прокси-контейнер aegis-caddy остановлен ({c.status})."

        log_kwargs = {"tail": 250, "stdout": True, "stderr": True}
        if since_ts > 0:
            log_kwargs["since"] = int(since_ts)
        try:
            raw = c.logs(**log_kwargs)
        except TypeError:
            raw = c.logs(tail=250, stdout=True, stderr=True)
        text = raw.decode("utf-8", errors="ignore") if isinstance(raw, bytes) else str(raw)
    except Exception as err:
        logger.debug(f"inspect_caddy_acme_status({domain}): {err}")
        return "issuing", "DNS подтверждён · Выпускается SSL-сертификат Let's Encrypt (обычно 2–3 минуты)..."

    latest_state = "issuing"
    latest_detail = "DNS подтверждён · Выпускается SSL-сертификат Let's Encrypt (ожидание проверки DNS-01 обычно занимает 2–3 минуты)..."

    for raw_line in text.splitlines():
        if needle not in raw_line.lower():
            continue
        msg = ""
        err_text = ""
        lvl = ""
        line_ts = None
        stripped = raw_line.strip()
        if stripped.startswith("{"):
            try:
                obj = json.loads(stripped)
                msg = str(obj.get("msg") or "")
                err_text = str(obj.get("error") or obj.get("problem") or "")
                lvl = str(obj.get("level") or "").lower()
                if obj.get("ts") is not None:
                    line_ts = float(obj.get("ts"))
            except Exception:
                msg = stripped
        else:
            msg = stripped

        if since_ts > 0 and line_ts is not None and line_ts < since_ts:
            continue

        combined = f"{msg} {err_text}".lower()
        if "certificate obtained successfully" in combined or "successfully obtained certificate" in combined:
            latest_state = "obtained"
            latest_detail = "SSL-сертификат получен прокси Caddy"
        elif (
            "could not get certificate" in combined
            or "will retry" in combined
            or "challenge failed" in combined
            or "cleaning up solver" in combined and err_text
            or lvl == "error"
        ):
            reason = _humanize_acme_error(err_text or msg)
            latest_state = "error"
            latest_detail = f"Ошибка выпуска SSL: {reason}"
        elif "obtaining certificate" in combined or "acquiring lock" in combined:
            # Новый цикл выпуска сертификата перекрывает ошибки предыдущей попытки
            latest_state = "issuing"
            latest_detail = "Выпускается SSL-сертификат Let's Encrypt (ожидание распространения _acme-challenge 2–3 минуты)..."
        elif "waiting" in combined:
            if latest_state != "error":
                latest_state = "issuing"
                latest_detail = "Выпускается SSL-сертификат Let's Encrypt (ожидание распространения _acme-challenge 2–3 минуты)..."

    return latest_state, latest_detail


def check_ssl(
    domain: str,
    *,
    connect_host: str = "127.0.0.1",
    port: int = 443,
    timeout: float = 2.5,
    db=None,
    docker_client=None,
) -> dict:
    """Выполняет реальное TLS-рукопожатие с SNI = domain к локальному порту 443
    (где слушает aegis-caddy в network_mode: host) и проверяет доверие цепочки
    сертификата, совпадение доменного имени и срок действия.

    Если Caddy прерывает рукопожатие (ERR_SSL_PROTOCOL_ERROR / TLSV1_ALERT_INTERNAL_ERROR),
    заглядывает в лог ACME, чтобы отличить штатное ожидание выпуска (2–3 мин) от ошибки.
    """
    from datetime import datetime, timezone

    if not is_valid_domain(domain):
        return {
            "ssl_ok": False,
            "ssl_status": "error",
            "ssl_detail": "Некорректное доменное имя",
            "ssl_expires_at": None,
        }

    targets = [connect_host]
    if connect_host == "127.0.0.1":
        try:
            hip = host_ip()
            if hip and hip not in targets:
                targets.append(hip)
        except Exception:
            pass

    raw_sock = None
    last_conn_err = None
    for host_candidate in targets:
        try:
            raw_sock = socket.create_connection((host_candidate, port), timeout=timeout)
            break
        except OSError as conn_err:
            last_conn_err = conn_err
            raw_sock = None

    if raw_sock is None:
        acme_state, acme_detail = inspect_caddy_acme_status(domain, docker_client=docker_client)
        if acme_state == "error":
            return {
                "ssl_ok": False,
                "ssl_status": "error",
                "ssl_detail": acme_detail,
                "ssl_expires_at": None,
            }
        return {
            "ssl_ok": False,
            "ssl_status": "issuing",
            "ssl_detail": f"Ожидание готовности HTTPS-порта 443 прокси Caddy ({last_conn_err})...",
            "ssl_expires_at": None,
        }

    ctx = ssl.create_default_context()
    try:
        with raw_sock:
            with ctx.wrap_socket(raw_sock, server_hostname=domain) as ssock:
                cert = ssock.getpeercert()
        exp_date = None
        not_after = (cert or {}).get("notAfter")
        if not_after:
            try:
                ts = ssl.cert_time_to_seconds(not_after)
                exp_date = datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d")
            except Exception:
                exp_date = None
        detail = (
            f"SSL-сертификат выпущен и активен (действует до {exp_date})"
            if exp_date
            else "SSL-сертификат выпущен и активен"
        )
        return {
            "ssl_ok": True,
            "ssl_status": "active",
            "ssl_detail": detail,
            "ssl_expires_at": exp_date,
        }
    except ssl.SSLCertVerificationError as verify_err:
        msg = getattr(verify_err, "verify_message", None) or str(verify_err)
        return {
            "ssl_ok": False,
            "ssl_status": "error",
            "ssl_detail": f"Ошибка SSL-сертификата: сертификат не прошёл проверку доверия ({msg})",
            "ssl_expires_at": None,
        }
    except ssl.SSLError:
        # Именно этот случай видит браузер как ERR_SSL_PROTOCOL_ERROR:
        # у Caddy ещё нет готового сертификата для данного SNI.
        if is_private_host_ip() and not dns_provider_with_db(db)[1]:
            return {
                "ssl_ok": False,
                "ssl_status": "error",
                "ssl_detail": (
                    f"Ошибка выпуска SSL: сервер имеет локальный IP ({host_ip()}), "
                    "поэтому Let's Encrypt не может проверить его по HTTP-01. "
                    "Добавьте API-токен Timeweb или Cloudflare для выпуска через DNS-01."
                ),
                "ssl_expires_at": None,
            }
        acme_state, acme_detail = inspect_caddy_acme_status(domain, docker_client=docker_client)
        if acme_state == "error":
            return {
                "ssl_ok": False,
                "ssl_status": "error",
                "ssl_detail": acme_detail,
                "ssl_expires_at": None,
            }
        return {
            "ssl_ok": False,
            "ssl_status": "issuing",
            "ssl_detail": acme_detail,
            "ssl_expires_at": None,
        }
    except OSError as io_err:
        return {
            "ssl_ok": False,
            "ssl_status": "issuing",
            "ssl_detail": f"Проверка TLS-соединения прервана ({io_err}), повтор...",
            "ssl_expires_at": None,
        }


def verify_domain_ssl(db, dom, *, docker_client=None, emit_notifications: bool = True) -> dict:
    """Проверяет фактический выпуск SSL-сертификата для подтверждённого по DNS домена,
    обновляет поля ssl_ok / ssl_status / ssl_error и при смене статуса отправляет уведомление."""
    from datetime import datetime

    if not (getattr(dom, "ownership_ok", False) and getattr(dom, "dns_ok", False)):
        dom.ssl_ok = False
        dom.ssl_status = "pending"
        dom.ssl_error = None
        db.commit()
        return {
            "ssl_ok": False,
            "ssl_status": "pending",
            "ssl_detail": "Ожидается подтверждение владения и A-записи DNS",
            "ssl_expires_at": None,
        }

    prev_ok = bool(getattr(dom, "ssl_ok", False))
    prev_status = getattr(dom, "ssl_status", "pending") or "pending"

    res = check_ssl(dom.domain, db=db, docker_client=docker_client)
    dom.ssl_ok = bool(res["ssl_ok"])
    dom.ssl_status = res["ssl_status"]
    dom.ssl_error = None if res["ssl_ok"] else res["ssl_detail"]
    dom.last_checked = datetime.utcnow()
    db.commit()

    if emit_notifications:
        try:
            from sqlalchemy.orm import Session
            if isinstance(db, Session):
                from app.core.diagnostics import push_notification
                owner_id = getattr(dom, "owner_id", None)
                if not prev_ok and dom.ssl_ok:
                    push_notification(
                        level="success",
                        category="domain",
                        title=f"SSL-сертификат для {dom.domain} выпущен",
                        message=f"{res['ssl_detail']}. Сайт доступен по адресу https://{dom.domain}.",
                        owner_id=owner_id,
                        operation="Выпуск SSL-сертификата Let's Encrypt",
                        dedup_key=f"domain-ssl-ok:{dom.domain}",
                    )
                elif dom.ssl_status == "error" and prev_status != "error":
                    push_notification(
                        level="error",
                        category="domain",
                        title=f"Ошибка выпуска SSL для {dom.domain}",
                        message=dom.ssl_error or "Не удалось выпустить SSL-сертификат в прокси Caddy.",
                        owner_id=owner_id,
                        operation="Выпуск SSL-сертификата (ACME / Caddy)",
                        location="backend/app/services/domains.py -> verify_domain_ssl",
                        details=dom.ssl_error,
                        dedup_key=f"domain-ssl-err:{dom.domain}:{(dom.ssl_error or '')[:48]}",
                    )
        except Exception as n_err:
            logger.debug(f"push_notification in verify_domain_ssl skipped: {n_err}")

    return res


def verify_domain_row(db, dom, expected_ip: str) -> dict:
    """Одна проверка домена: владение (TXT) и маршрутизация (A).

    Порядок важен: пока владение не доказано, домен в конфиг не попадает,
    даже если A-запись уже указывает на этот сервер.
    """
    from datetime import datetime

    own_ok, own_detail = check_ownership(dom.domain, dom.verification_token)
    dns_ok, dns_detail = check_dns(dom.domain, expected_ip=expected_ip)

    dom.ownership_ok = own_ok
    dom.dns_ok = dns_ok
    dom.last_checked = datetime.utcnow()
    ready = own_ok and dns_ok
    dom.status = "active" if ready else "pending"
    dom.last_error = None if ready else (own_detail if not own_ok else dns_detail)
    if not ready:
        dom.ssl_ok = False
        dom.ssl_status = "pending"
        dom.ssl_error = None
    db.commit()
    return {
        "ready": ready,
        "ownership_ok": own_ok, "ownership_detail": own_detail,
        "dns_ok": dns_ok, "detail": dns_detail,
    }


_ZONES_CACHE: dict = {"key": None, "ts": 0.0, "zones": []}
_ZONES_CACHE_TTL_SEC = 60.0
_last_dns_ensure_ts: dict = {}
AUTO_DNS_ERR_PREFIX = "Автосоздание DNS: "


def invalidate_zones_cache() -> None:
    _ZONES_CACHE["key"] = None
    _ZONES_CACHE["ts"] = 0.0
    _ZONES_CACHE["zones"] = []


def zone_matching_domain(domain: str, zones) -> Optional[str]:
    """Возвращает наиболее специфичную зону из списка `zones`, которой принадлежит `domain`."""
    clean = (domain or "").strip().lower().rstrip(".")
    if not clean:
        return None
    best = None
    for z in zones or ():
        zc = (z or "").strip().lower().rstrip(".")
        if not zc:
            continue
        if clean == zc or clean.endswith("." + zc):
            if best is None or len(zc) > len(best):
                best = zc
    return best


def available_dns_zones(db=None, *, allow_live_lookup: Optional[bool] = None) -> list:
    """Возвращает список доменных зон установки (из БД «DNS-зоны» и подключённого DNS-провайдера)."""
    import time
    from app.services import dns_api

    zones_set: set = set()
    db_prov, db_tok = "", ""

    if db is not None:
        try:
            from sqlalchemy.orm import Session
            if isinstance(db, Session):
                from dns_manager.infrastructure.sa_repositories import (
                    ProviderConfigRepository,
                    ZoneRepository,
                )

                for z in ZoneRepository(db).list_all():
                    if z.is_active and z.name:
                        zones_set.add(z.name.strip().lower().rstrip("."))
                active_cfg = ProviderConfigRepository(db).get_active()
                if active_cfg and active_cfg.token:
                    cand_p = (active_cfg.provider_type or DEFAULT_DNS_PROVIDER).strip().lower()
                    if cand_p in ("timeweb", "cloudflare"):
                        db_prov, db_tok = cand_p, active_cfg.token
        except Exception as err:
            logger.debug(f"available_dns_zones db read skipped: {err}")

    eff_prov, eff_tok = dns_provider_with_db(db)
    do_live = allow_live_lookup if allow_live_lookup is not None else (not bool(os.environ.get("PYTEST_CURRENT_TEST")))
    if eff_tok and do_live:
        now = time.time()
        cache_key = (eff_prov, eff_tok)
        if _ZONES_CACHE["key"] == cache_key and (now - float(_ZONES_CACHE["ts"] or 0.0)) < _ZONES_CACHE_TTL_SEC:
            zones_set.update(_ZONES_CACHE["zones"])
        else:
            live_zones = None
            prov_inst = _make_dns_provider_instance(eff_prov, eff_tok)
            if prov_inst is not None:
                try:
                    live_zones = [
                        z.strip().lower().rstrip(".")
                        for z in (prov_inst.zones() or [])
                        if z and z.strip()
                    ]
                except dns_api.DnsError as derr:
                    low_s = str(derr).lower()
                    if (
                        ("401" in low_s or "403" in low_s or "unauthorized" in low_s or "forbidden" in low_s)
                        and db_tok
                        and db_tok != eff_tok
                    ):
                        alt_inst = _make_dns_provider_instance(db_prov, db_tok)
                        try:
                            live_zones = [
                                z.strip().lower().rstrip(".")
                                for z in (alt_inst.zones() or [])
                                if z and z.strip()
                            ]
                            env_key = (
                                "CLOUDFLARE_DNS_API_TOKEN"
                                if db_prov == "cloudflare"
                                else "TIMEWEB_DNS_API_TOKEN"
                            )
                            update_repo_env_vars({env_key: db_tok})
                            cache_key = (db_prov, db_tok)
                        except Exception:
                            live_zones = None
                except Exception as err:
                    logger.debug(f"available_dns_zones provider lookup failed: {err}")

            if live_zones is not None:
                _ZONES_CACHE["key"] = cache_key
                _ZONES_CACHE["ts"] = now
                _ZONES_CACHE["zones"] = list(live_zones)
                zones_set.update(live_zones)

    # Резерв: если БД пуста и API провайдера временно недоступен, выводим базовую
    # зону из настроенных служебных доменов установки (например, home.merch-tu.ru -> merch-tu.ru).
    if not zones_set:
        for sys_dom in system_domains().values():
            clean_sys = (sys_dom or "").strip().lower().rstrip(".")
            parts = clean_sys.split(".")
            if len(parts) >= 3:
                parent_zone = ".".join(parts[1:])
                if is_valid_domain(parent_zone):
                    zones_set.add(parent_zone)

    return sorted(zones_set)


def occupied_domains_map(db=None) -> dict:
    """Словарь {домен_в_нижнем_регистре: причина_занятости} для всех служебных и клиентских доменов."""
    occupied = {}
    for env, _upstream, label in SYSTEM_SERVICES:
        val = (get_live_env_var(env) or "").strip().lower().rstrip(".")
        if val:
            occupied[val] = f"служебный сервис ({label})"

    if db is not None:
        try:
            from app.models.models import Domain

            rows = db.query(Domain).all()
            for r in rows or []:
                dname = (getattr(r, "domain", "") or "").strip().lower().rstrip(".")
                if dname and dname not in occupied:
                    occupied[dname] = "уже привязан"
        except Exception as err:
            logger.debug(f"occupied_domains_map db query skipped: {err}")

    return occupied


def _mirror_domain_records_to_dns_manager(
    db,
    *,
    fqdn: str,
    verification_token: str,
    target_ip: str,
    zone_name: Optional[str] = None,
    provider_name: str = "",
    provider_token: str = "",
    created_cnt: int = 2,
) -> None:
    """Немедленно записывает созданные A и TXT записи домена в локальный реестр «DNS-зоны»."""
    if db is None:
        return
    try:
        from sqlalchemy.orm import Session
        if not isinstance(db, Session):
            return
        from dns_manager.domain.models import (
            DnsRecord,
            DnsZoneEntity,
            RecordType,
            SyncReport,
            SyncStatus,
            TriggerType,
            build_fqdn,
        )
        from dns_manager.infrastructure.sa_repositories import (
            ProviderConfigRepository,
            RecordRepository,
            SyncResultRepository,
            ZoneRepository,
        )
        from dns_manager.providers.factory import DnsProviderFactory

        p_repo = ProviderConfigRepository(db)
        active_cfg = p_repo.get_active()
        if (active_cfg is None or not active_cfg.token) and provider_token and provider_name in ("timeweb", "cloudflare"):
            from dns_manager.domain.models import ProviderConfigEntity

            active_cfg = p_repo.save(
                ProviderConfigEntity(
                    name="Timeweb Cloud (из .env)" if provider_name == "timeweb" else "Cloudflare DNS (из .env)",
                    provider_type=provider_name,
                    token=provider_token,
                    timeout_sec=10.0,
                    max_retries=3,
                    is_active=True,
                )
            )

        z_repo = ZoneRepository(db)
        r_repo = RecordRepository(db)
        in_pytest = bool(os.environ.get("PYTEST_CURRENT_TEST"))

        zname = (zone_name or "").strip().lower().rstrip(".") or None
        prov = None
        if not zname:
            known_zones = [z.name for z in z_repo.list_all() if z.name]
            zname = zone_matching_domain(fqdn, known_zones)
        if not zname and active_cfg and active_cfg.token and not in_pytest:
            try:
                prov = DnsProviderFactory.create(active_cfg)
                zname = prov.zone_for(fqdn)
            except Exception:
                zname = None

        if not zname:
            return

        zone_ent = z_repo.get_by_name(zname)
        is_new_zone = zone_ent is None
        if zone_ent is None:
            zone_ent = z_repo.save(
                DnsZoneEntity(
                    name=zname,
                    connection_id=active_cfg.id if active_cfg else None,
                    auto_sync=True,
                    sync_interval_min=15,
                    last_sync_status=SyncStatus.SYNCED.value,
                )
            )

        if is_new_zone and active_cfg and active_cfg.token and not in_pytest:
            try:
                if prov is None:
                    prov = DnsProviderFactory.create(active_cfg)
                for rem_rec in prov.list_records(zname):
                    r_repo.save_synced_record(zone_ent.id, rem_rec, SyncStatus.SYNCED.value)
            except Exception:
                pass

        clean_fqdn = fqdn.strip().lower().rstrip(".")
        a_sub = "@" if clean_fqdn == zname else clean_fqdn[: -(len(zname) + 1)]
        chal_fqdn = challenge_record_name(clean_fqdn)
        txt_sub = chal_fqdn[: -(len(zname) + 1)]

        r_repo.save_synced_record(
            zone_ent.id,
            DnsRecord(
                fqdn=build_fqdn(a_sub, zname),
                subdomain=a_sub,
                rtype=RecordType.A,
                value=target_ip,
                ttl=300,
            ),
            SyncStatus.SYNCED.value,
        )
        if verification_token:
            r_repo.save_synced_record(
                zone_ent.id,
                DnsRecord(
                    fqdn=build_fqdn(txt_sub, zname),
                    subdomain=txt_sub,
                    rtype=RecordType.TXT,
                    value=verification_token,
                    ttl=300,
                ),
                SyncStatus.SYNCED.value,
            )
        z_repo.mark_synced(zone_ent.id, SyncStatus.SYNCED.value)
        SyncResultRepository(db).save_report(
            zone_ent.id,
            SyncReport(
                zone_name=zname,
                trigger_type=TriggerType.EVENT.value,
                status="success",
                created_cnt=created_cnt,
                http_status=200,
                summary={"trigger": "domain_attached", "fqdn": clean_fqdn},
            ),
        )
    except Exception as mirror_err:
        logger.debug(f"Пропуск синхронизации зоны в dns_manager для {fqdn}: {mirror_err}")


def ensure_domain_dns_records(db, dom, target_ip: Optional[str] = None) -> dict:
    """Идемпотентно создаёт/обновляет A и проверочную TXT-запись для клиентского домена.

    1) Использует провайдер из .env, а при отсутствии или ошибке авторизации (401/403)
       автоматически переключается на активный токен из модуля «DNS-зоны» (БД).
    2) Сначала создаёт A-запись (регистрируя поддомен в Timeweb), затем TXT-запись
       _aegis-challenge.<домен>, чтобы не спотыкаться об отсутствие слота поддомена.
    3) Немедленно сохраняет обе записи в локальной БД «DNS-зоны».
    """
    from app.services import dns_api

    ip = _resolve_ipv4_or_host_ip(target_ip)
    fqdn = (dom.domain or "").strip().lower().rstrip(".")
    vtok = dom.verification_token or ""

    def _run_with_provider(provider_obj) -> dict:
        steps, errors = [], []
        matched_zone = None
        try:
            matched_zone = provider_obj.zone_for(fqdn)
        except Exception:
            matched_zone = None
        # Порядок важен для Timeweb: сначала A-запись (создаёт слот поддомена), затем TXT.
        for rtype, rname, rval in (
            ("A", fqdn, ip),
            ("TXT", challenge_record_name(fqdn), vtok),
        ):
            if not rval:
                continue
            try:
                ok, detail = provider_obj.upsert(rname, rtype, rval)
            except dns_api.DnsError as derr:
                ok, detail = False, str(derr)
            except Exception as exc:
                logger.warning(f"ensure_domain_dns_records {rtype} {rname}: {exc}")
                ok, detail = False, f"{type(exc).__name__}: {exc}"
            (steps if ok else errors).append(detail)
        if matched_zone is None and steps and not errors:
            try:
                matched_zone = provider_obj.zone_for(fqdn)
            except Exception:
                matched_zone = None
        return {
            "auto": bool(steps) and not errors,
            "provider": getattr(provider_obj, "name", ""),
            "zone": matched_zone,
            "steps": steps,
            "errors": errors,
            "reason": "; ".join(errors) if errors else "",
        }

    db_prov, db_tok = "", ""
    if db is not None:
        try:
            from sqlalchemy.orm import Session
            if isinstance(db, Session):
                from dns_manager.infrastructure.sa_repositories import ProviderConfigRepository

                active_cfg = ProviderConfigRepository(db).get_active()
                if active_cfg and active_cfg.token:
                    cand_p = (active_cfg.provider_type or DEFAULT_DNS_PROVIDER).strip().lower()
                    if cand_p in ("timeweb", "cloudflare"):
                        db_prov, db_tok = cand_p, active_cfg.token
        except Exception:
            pass

    env_provider = dns_api.configured_provider()
    used_tok = getattr(env_provider, "token", "") if env_provider is not None else ""
    used_prov = getattr(env_provider, "name", "") if env_provider is not None else ""

    if env_provider is not None:
        auto = _run_with_provider(env_provider)
        # Если токен в .env устарел/не подходит (401/403 или зона в другом аккаунте),
        # а в модуле «DNS-зоны» (БД) лежит актуальный рабочий токен — пробуем его.
        if not auto.get("auto") and db_tok and db_tok != used_tok:
            db_inst = _make_dns_provider_instance(db_prov, db_tok)
            if db_inst is not None:
                alt_auto = _run_with_provider(db_inst)
                if alt_auto.get("auto"):
                    low_reason = (auto.get("reason") or "").lower()
                    if "401" in low_reason or "403" in low_reason or "unauthorized" in low_reason or "forbidden" in low_reason:
                        env_key = "CLOUDFLARE_DNS_API_TOKEN" if db_prov == "cloudflare" else "TIMEWEB_DNS_API_TOKEN"
                        update_repo_env_vars({env_key: db_tok})
                        invalidate_zones_cache()
                    auto = alt_auto
                    used_prov, used_tok = db_prov, db_tok
    elif db_tok:
        db_inst = _make_dns_provider_instance(db_prov, db_tok)
        if db_inst is not None:
            auto = _run_with_provider(db_inst)
            used_prov, used_tok = db_prov, db_tok
        else:
            auto = {"auto": False, "steps": [], "errors": [], "reason": "не задан API-токен DNS-провайдера"}
    else:
        auto = {"auto": False, "steps": [], "errors": [], "reason": "не задан API-токен DNS-провайдера"}

    if auto.get("auto"):
        logger.info(f"DNS-записи для {fqdn} обеспечены автоматически: {'; '.join(auto['steps'])}")
        _mirror_domain_records_to_dns_manager(
            db,
            fqdn=fqdn,
            verification_token=vtok,
            target_ip=ip,
            zone_name=auto.get("zone"),
            provider_name=used_prov,
            provider_token=used_tok,
            created_cnt=len(auto.get("steps") or []),
        )
        if db is not None and (getattr(dom, "last_error", "") or "").startswith(AUTO_DNS_ERR_PREFIX):
            try:
                dom.last_error = None
                db.commit()
            except Exception:
                pass
    elif auto.get("errors"):
        logger.warning(f"Автонастройка DNS для {fqdn} не удалась: {auto['reason']}")
        if db is not None:
            try:
                dom.last_error = f"{AUTO_DNS_ERR_PREFIX}{auto['reason']}"
                db.commit()
            except Exception:
                pass

    return auto


def autoverify_tick(k8s):
    """Доводит до готовности домены, которые ещё не прошли проверку DNS или выпуск SSL.

    Сначала проверяет TXT и A-записи, включает подтверждённый домен в конфиг
    Caddy, а на следующих тиках проверяет реальное TLS-рукопожатие на порту 443
    и логи ACME до тех пор, пока сертификат Let's Encrypt не будет выпущен.

    Тик дешёвый: пока нет ни одного домена без активного DNS + SSL, не делается
    вообще ничего.
    """
    import time
    from sqlalchemy import or_
    from app.db import SessionLocal
    from app.models.models import Domain

    db = SessionLocal()
    try:
        pending = db.query(Domain).filter(
            or_(Domain.status != "active", Domain.ssl_ok == False, Domain.ssl_ok.is_(None))  # noqa: E712
        ).all()
        if not pending:
            return
        in_pytest = bool(os.environ.get("PYTEST_CURRENT_TEST"))
        has_auto_token = False if in_pytest else bool(dns_provider_with_db(db)[1])
        became_ready = False
        ssl_candidates = []
        for dom in pending:
            try:
                was_dns_ready = bool(
                    getattr(dom, "ownership_ok", False)
                    and getattr(dom, "dns_ok", False)
                    and dom.status == "active"
                )
                if not was_dns_ready:
                    if has_auto_token:
                        now_ts = time.time()
                        if now_ts - float(_last_dns_ensure_ts.get(dom.domain, 0.0)) >= 60.0:
                            _last_dns_ensure_ts[dom.domain] = now_ts
                            ensure_domain_dns_records(db, dom, target_ip=host_ip())
                    prev_err = getattr(dom, "last_error", None)
                    res_row = verify_domain_row(db, dom, host_ip())
                    if not res_row["ready"] and prev_err and str(prev_err).startswith(AUTO_DNS_ERR_PREFIX):
                        dom.last_error = prev_err
                        db.commit()
                    if res_row["ready"]:
                        _last_dns_ensure_ts.pop(dom.domain, None)
                        logger.info(f"Домен {dom.domain} подтверждён — включаю в конфиг прокси.")
                        dom.ssl_ok = False
                        dom.ssl_status = "issuing"
                        dom.ssl_error = "DNS подтверждён · Выпускается SSL-сертификат Let's Encrypt (2–3 мин)..."
                        db.commit()
                        became_ready = True
                else:
                    ssl_candidates.append(dom)
            except Exception as e:
                logger.warning(f"autoverify {dom.domain}: {e}")

        if became_ready or (ssl_candidates and _last_applied_caddyfile_hash is None):
            apply_config(db, k8s)

        for dom in ssl_candidates:
            try:
                verify_domain_ssl(db, dom)
            except Exception as e:
                logger.warning(f"autoverify ssl {dom.domain}: {e}")
    finally:
        db.close()


def caddy_watchdog_tick(k8s):
    """Один тик вотчдога — вызывается периодически из воркера (см. worker.py).
    Сама владеет своими БД- и Docker-соединениями, чтобы вызывающая сторона
    оставалась однострочником, как и остальные демоны воркера."""
    from app.db import SessionLocal
    from app.core.docker_client import HostDockerClient

    docker_client = HostDockerClient()
    if not docker_client.client:
        return  # Docker недоступен — это отдельная проблема, не наша забота здесь
    db = SessionLocal()
    try:
        if reconcile_caddy(db, k8s, docker_client):
            logger.info(f"{CADDY_CONTAINER} восстановлен после зацикленного перезапуска.")
    finally:
        db.close()


def remove_certificate(domain: str) -> dict:
    """Убирает сертификат домена из хранилища Caddy.

    Caddy держит сертификаты в томе (CADDY_VOLUME) и сам их оттуда не
    вычищает: убрали домен из конфига — сайт перестал обслуживаться, а файлы
    сертификата остались лежать. На живом сервере так и накопились
    сертификаты доменов, удалённых из панели неделю назад.

    Возвращает словарь, а не бросает: чистка — уборка за собой, и её сбой не
    повод завалить удаление домена, которое уже произошло.
    """
    from app.core.docker_client import HostDockerClient

    if not is_valid_domain(domain):
        # В команду ниже имя попадает как есть — пускать туда что попало
        # нельзя. Заодно отсекает пустую строку.
        return {"removed": False, "reason": "некорректное имя домена"}

    # Домены служебных сервисов живут в .env, а не в БД, поэтому под удаление
    # клиентского домена попасть не должны. Но если кто-то заведёт такой же
    # домен ещё и через панель, а потом удалит — сертификат самой панели
    # снесётся вместе с ним, и она станет недоступна по HTTPS.
    if domain in {v for v in system_domains().values() if v}:
        return {"removed": False, "reason": "домен служебного сервиса, сертификат нужен"}

    try:
        cli = HostDockerClient().client
        if not cli:
            return {"removed": False, "reason": "Docker недоступен"}
        c = cli.containers.get(CADDY_CONTAINER)
        # Каталогов у каждого УЦ свой (боевой, staging от прежних версий) —
        # проходим по всем через glob, а не по одному известному пути.
        res = c.exec_run(["sh", "-c", f"rm -rf /data/caddy/certificates/*/{domain}"])
        if res.exit_code != 0:
            out = res.output.decode(errors="ignore")[:200] if res.output else ""
            return {"removed": False, "reason": out or f"exit code {res.exit_code}"}
        logger.info(f"Сертификат домена {domain} удалён из хранилища Caddy.")
        return {"removed": True}
    except Exception as e:
        logger.warning(f"Не удалось удалить сертификат {domain}: {e}")
        return {"removed": False, "reason": str(e)}


def reload_caddy(docker_client):
    """Перечитывает конфиг без простоя."""
    c = docker_client.client.containers.get(CADDY_CONTAINER)
    res = c.exec_run(f"caddy reload --config {CADDYFILE_PATH} --adapter caddyfile")
    if res.exit_code != 0:
        raise RuntimeError(f"caddy reload: {res.output.decode(errors='ignore')[:300]}")
    return {"status": "reloaded"}


def stop_caddy(docker_client):
    import docker.errors
    try:
        c = docker_client.client.containers.get(CADDY_CONTAINER)
        c.stop()
        c.remove()
        return {"status": "stopped"}
    except docker.errors.NotFound:
        return {"status": "absent"}


def sync_system_domains_dns(db) -> dict:
    """Создаёт/обновляет A-записи для служебных доменов установки (PANEL_DOMAIN,
    MAIL_DOMAIN, STORAGE_DOMAIN, RABBITMQ_DOMAIN), импортирует зоны и записи в
    локальный реестр dns_manager и переприменяет конфиг Caddy."""
    from app.services import dns_api

    invalidate_zones_cache()
    steps = []
    errors = []
    zones_imported = 0
    records_imported = 0
    target_ip = host_ip()
    sys_doms = [
        (env, label, get_live_env_var(env).strip().lower().rstrip("."))
        for env, _upstream, label in SYSTEM_SERVICES
    ]
    configured_sys = [(env, label, dom) for env, label, dom in sys_doms if dom]

    provider_client = dns_api.configured_provider()
    if provider_client and target_ip:
        for _env, label, dom in configured_sys:
            try:
                ok, msg = provider_client.upsert(dom, "A", target_ip)
                if ok:
                    steps.append(f"{msg} ({label} → {target_ip})")
                else:
                    errors.append(msg)
            except Exception as err:
                errors.append(f"{dom}: {err}")

    # Импортируем все доступные зоны и записи в dns_manager, чтобы домены
    # установки сразу отображались во вкладке «DNS-зоны (Timeweb)».
    try:
        from dns_manager.domain.models import DnsZoneEntity, SyncReport, SyncStatus, TriggerType
        from dns_manager.infrastructure.sa_repositories import (
            ProviderConfigRepository,
            RecordRepository,
            SyncResultRepository,
            ZoneRepository,
        )
        from dns_manager.providers.factory import DnsProviderFactory

        p_repo = ProviderConfigRepository(db)
        active_cfg = p_repo.get_active()
        if active_cfg and active_cfg.token:
            dm_prov = DnsProviderFactory.create(active_cfg)
            remote_zones = dm_prov.zones()
            z_repo = ZoneRepository(db)
            r_repo = RecordRepository(db)
            sr_repo = SyncResultRepository(db)
            for zname in remote_zones:
                z_ent = z_repo.get_by_name(zname)
                if z_ent is None:
                    z_ent = z_repo.save(
                        DnsZoneEntity(
                            name=zname,
                            connection_id=active_cfg.id,
                            auto_sync=True,
                            sync_interval_min=15,
                            last_sync_status=SyncStatus.SYNCED.value,
                        )
                    )
                    zones_imported += 1
                for rem_rec in dm_prov.list_records(zname):
                    r_repo.save_synced_record(z_ent.id, rem_rec, SyncStatus.SYNCED.value)
                    records_imported += 1
                z_repo.mark_synced(z_ent.id, SyncStatus.SYNCED.value)
                sr_repo.save_report(
                    z_ent.id,
                    SyncReport(
                        zone_name=zname,
                        trigger_type=TriggerType.EVENT.value,
                        status="success",
                        http_status=200,
                        summary={"trigger": "system_domains_sync"},
                    ),
                )
    except Exception as mirror_err:
        logger.warning(f"Синхронизация зон dns_manager: {mirror_err}")
        if not provider_client:
            errors.append(str(mirror_err))

    caddy_res = apply_config(db)
    return {
        "ok": len(errors) == 0,
        "steps": steps,
        "errors": errors,
        "zones_imported": zones_imported,
        "records_imported": records_imported,
        "caddy": caddy_res,
    }


def _make_dns_provider_instance(prov_name: str, token: str):
    from app.services import dns_api

    if not token:
        return None
    if prov_name == "cloudflare":
        return dns_api.CloudflareDns(token)
    return dns_api.TimewebDns(token)


def retry_ssl_issuance(
    db,
    domain: str,
    *,
    k8s=None,
    docker_client=None,
    expected_ip: Optional[str] = None,
    async_recreate: bool = False,
) -> dict:
    """Принудительно перезапускает выпуск SSL-сертификата для служебного или
    пользовательского домена:
    1. Проверяет актуальность токена DNS-провайдера (при расхождении с БД подтягивает
       рабочий токен из «DNS-зоны») и обновляет A-запись домена;
    2. Очищает зависшие lock-файлы CertMagic и старый backoff через пересоздание
       контейнера aegis-caddy (сохраняя том aegis-caddy-data с уже выпущенными
       сертификатами соседних доменов);
    3. Сбрасывает фильтр логов ACME для домена, чтобы статус сразу переключился
       в режим выпуска.
    """
    import docker.errors
    import shlex
    import threading
    from app.core.docker_client import HostDockerClient
    from app.models.models import Domain
    from app.services import dns_api

    clean_domain = (domain or "").strip().lower().rstrip(".")
    if not is_valid_domain(clean_domain):
        return {
            "ok": False,
            "domain": clean_domain,
            "ssl_ok": False,
            "ssl_status": "error",
            "ssl_detail": "Некорректное доменное имя",
        }

    sys_dom_set = {v.strip().lower().rstrip(".") for v in system_domains().values() if v}
    is_system = clean_domain in sys_dom_set
    dom_row = None
    if db is not None:
        try:
            dom_row = db.query(Domain).filter(Domain.domain == clean_domain).first()
        except Exception:
            dom_row = None

    target_ip = _resolve_ipv4_or_host_ip(expected_ip)
    dns_steps = []
    token_auth_error = None

    # 1. Проверяем токен DNS (.env + резерв из БД dns_manager) и актуализируем A-запись
    env_prov, env_tok = dns_provider()
    eff_prov, eff_tok = dns_provider_with_db(db)
    db_prov, db_tok = "", ""
    if db is not None:
        try:
            from sqlalchemy.orm import Session
            if isinstance(db, Session):
                from dns_manager.infrastructure.sa_repositories import ProviderConfigRepository
                active_cfg = ProviderConfigRepository(db).get_active()
                if active_cfg and active_cfg.token:
                    cand_p = (active_cfg.provider_type or DEFAULT_DNS_PROVIDER).strip().lower()
                    if cand_p in ("timeweb", "cloudflare"):
                        db_prov, db_tok = cand_p, active_cfg.token
        except Exception:
            pass

    prov_inst = _make_dns_provider_instance(eff_prov, eff_tok)
    if prov_inst and target_ip:
        try:
            if is_system:
                ok_up, msg_up = prov_inst.upsert(clean_domain, "A", target_ip)
                if ok_up:
                    dns_steps.append(msg_up)
            elif dom_row is not None and dom_row.verification_token:
                for rtype, rname, rval in (
                    ("A", clean_domain, target_ip),
                    ("TXT", challenge_record_name(clean_domain), dom_row.verification_token),
                ):
                    ok_up, msg_up = prov_inst.upsert(rname, rtype, rval)
                    if ok_up:
                        dns_steps.append(msg_up)
        except dns_api.DnsError as derr:
            err_s = str(derr)
            low_s = err_s.lower()
            if "401" in low_s or "403" in low_s or "unauthorized" in low_s or "forbidden" in low_s:
                # Если в .env лежал устаревший токен, а в модуле «DNS-зоны» (БД) сохранён новый рабочий — синхронизируем
                if db_tok and db_tok != eff_tok:
                    alt_inst = _make_dns_provider_instance(db_prov, db_tok)
                    try:
                        alt_inst.zones()
                        env_key = "CLOUDFLARE_DNS_API_TOKEN" if db_prov == "cloudflare" else "TIMEWEB_DNS_API_TOKEN"
                        update_repo_env_vars({env_key: db_tok})
                        eff_prov, eff_tok = db_prov, db_tok
                        invalidate_zones_cache()
                        if not is_system and dom_row is not None and dom_row.verification_token:
                            for rtype, rname, rval in (
                                ("A", clean_domain, target_ip),
                                ("TXT", challenge_record_name(clean_domain), dom_row.verification_token),
                            ):
                                ok_up, msg_up = alt_inst.upsert(rname, rtype, rval)
                                if ok_up:
                                    dns_steps.append(msg_up)
                        else:
                            ok_up, msg_up = alt_inst.upsert(clean_domain, "A", target_ip)
                            if ok_up:
                                dns_steps.append(msg_up)
                    except Exception:
                        token_auth_error = _humanize_acme_error(err_s)
                else:
                    token_auth_error = _humanize_acme_error(err_s)
            else:
                logger.warning(f"retry_ssl_issuance DNS upsert {clean_domain}: {derr}")
        except Exception as net_err:
            logger.debug(f"retry_ssl_issuance DNS check skipped for {clean_domain}: {net_err}")

    # Для клиентского домена перепроверяем TXT/A и переводим статус в issuing
    if dom_row is not None and db is not None:
        if not (dom_row.ownership_ok and dom_row.dns_ok):
            verify_domain_row(db, dom_row, target_ip)
        if dom_row.ownership_ok and dom_row.dns_ok and not token_auth_error:
            dom_row.ssl_ok = False
            dom_row.ssl_status = "issuing"
            dom_row.ssl_error = "Перезапущен выпуск SSL-сертификата Let's Encrypt (ожидание DNS-01 2–3 мин)..."
            db.commit()

    # 2. Фиксируем метку перезапуска и пересоздаём контейнер aegis-caddy для сброса backoff CertMagic
    _record_acme_retry(clean_domain)

    if docker_client is None:
        docker_client = HostDockerClient()
    if not docker_client or not getattr(docker_client, "client", None):
        return {
            "ok": False,
            "domain": clean_domain,
            "ssl_ok": False,
            "ssl_status": "error",
            "ssl_detail": "Docker на хосте недоступен — не удалось перезапустить прокси Caddy",
        }

    if k8s is None:
        try:
            from app.core.k8s_client import K8sClient
            k8s = K8sClient()
        except Exception:
            k8s = None

    entries = build_entries(db, k8s)
    caddyfile = build_caddyfile(entries, acme_email())

    def _recreate_caddy_clean():
        global _last_applied_caddyfile_hash
        cli = docker_client.client
        try:
            existing = cli.containers.get(CADDY_CONTAINER)
            try:
                q_dom = shlex.quote(clean_domain)
                existing.exec_run(["sh", "-c", f"rm -rf /data/caddy/locks/*{q_dom}* /data/caddy/locks/*.lock"])
            except Exception:
                pass
            existing.remove(force=True)
        except docker.errors.NotFound:
            pass
        except Exception as rm_exc:
            logger.warning(f"retry_ssl_issuance remove {CADDY_CONTAINER}: {rm_exc}")
        _create_caddy(cli, caddyfile)
        _last_applied_caddyfile_hash = hashlib.sha256(caddyfile.encode("utf-8")).hexdigest()
        _record_acme_retry(clean_domain)

    if async_recreate and not os.environ.get("PYTEST_CURRENT_TEST"):
        t = threading.Timer(0.35, _recreate_caddy_clean)
        t.daemon = True
        t.start()
        caddy_action = "scheduled_recreate"
    else:
        _recreate_caddy_clean()
        caddy_action = "recreated"

    if token_auth_error:
        detail = f"Ошибка выпуска SSL: {token_auth_error}"
        if dom_row is not None and db is not None:
            dom_row.ssl_ok = False
            dom_row.ssl_status = "error"
            dom_row.ssl_error = detail
            db.commit()
        return {
            "ok": False,
            "domain": clean_domain,
            "ssl_ok": False,
            "ssl_status": "error",
            "ssl_detail": detail,
            "caddy_action": caddy_action,
            "dns_steps": dns_steps,
        }

    # Если сертификат уже лежал на томе и поднялся сразу — вернём active, иначе issuing
    if not async_recreate and not os.environ.get("PYTEST_CURRENT_TEST"):
        ssl_info = check_ssl(clean_domain, timeout=1.2, db=db, docker_client=docker_client)
        if ssl_info.get("ssl_ok"):
            if dom_row is not None and db is not None:
                dom_row.ssl_ok = True
                dom_row.ssl_status = "active"
                dom_row.ssl_error = None
                db.commit()
            return {
                "ok": True,
                "domain": clean_domain,
                "ssl_ok": True,
                "ssl_status": "active",
                "ssl_detail": ssl_info["ssl_detail"],
                "caddy_action": caddy_action,
                "dns_steps": dns_steps,
            }

    return {
        "ok": True,
        "domain": clean_domain,
        "ssl_ok": False,
        "ssl_status": "issuing",
        "ssl_detail": "Выпуск SSL перезапущен: очередь ACME в Caddy сброшена, запрашивается новый сертификат Let's Encrypt (2–3 минуты)...",
        "caddy_action": caddy_action,
        "dns_steps": dns_steps,
    }
