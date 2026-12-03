#!/usr/bin/env bash
#
# Привязывает домены служебных сервисов (панель, почта, хранилище, очередь) к уже
# УСТАНОВЛЕННОМУ серверу — не трогая остальные пароли и настройки в .env.
# Использование:
#
#   sudo bash scripts/add-domain.sh
#
# В .env правит только строки PANEL_DOMAIN, MAIL_DOMAIN, STORAGE_DOMAIN,
# RABBITMQ_DOMAIN, TIMEWEB_DNS_API_TOKEN, CLOUDFLARE_DNS_API_TOKEN,
# CLOUDFLARE_TUNNEL_TOKEN и COMPOSE_PROFILES — заменяет их (даже если сейчас
# закомментированы) или дописывает в конец, если их ещё не было вовсе.
# Остальной .env (пароли БД, ADMIN_TOKEN, AEGIS_SECRET_KEY и т.д.) не
# трогается ни при каких условиях — в отличие от install.sh, который на
# уже существующем .env либо спросит все пароли заново, либо вообще
# пропустит вопрос про домен.
#
# В конце сам перезапускает backend/worker (чтобы подхватить новые
# переменные) и просит панель применить конфиг Caddy без пересоздания
# контейнера (POST /api/domains/reapply) — сертификаты выпустятся сами
# через DNS-01 в течение одной-двух минут.

set -e

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
CYAN='\033[0;36m'
NC='\033[0m'

log() { echo -e "${GREEN}[INFO]$(date +'%Y-%m-%d %H:%M:%S')${NC} $1"; }
warn() { echo -e "${YELLOW}[WARN]$(date +'%Y-%m-%d %H:%M:%S')${NC} $1"; }
error() { echo -e "${RED}[ERROR]$(date +'%Y-%m-%d %H:%M:%S')${NC} $1"; exit 1; }

if [ "$EUID" -ne 0 ]; then
    error "Этот скрипт должен быть запущен с правами root: sudo bash scripts/add-domain.sh"
fi

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_DIR"
ENV_FILE="${PROJECT_DIR}/.env"

[ -f "$ENV_FILE" ] || error "Файл .env не найден в ${PROJECT_DIR} — сначала запустите install.sh."

# get_env_var KEY — значение переменной, только если строка не закомментирована.
get_env_var() {
    grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -n1 | cut -d= -f2-
}

# set_env_var KEY VALUE — заменяет существующую строку KEY=... (даже
# закомментированную — install.sh пишет такие как "# KEY=  — комментарий",
# с пробелом после решётки) на новую, либо дописывает в конец файла, если
# такой переменной ещё не было. Больше ничего в файле не трогает.
set_env_var() {
    local key="$1" value="$2"
    if grep -qE "^#?[[:space:]]*${key}=" "$ENV_FILE"; then
        sed -i -E "s|^#?[[:space:]]*${key}=.*|${key}=${value}|" "$ENV_FILE"
    else
        echo "${key}=${value}" >> "$ENV_FILE"
    fi
}

echo -e "${CYAN}"
echo "=========================================================="
echo "  ByteBurners Hosting — домены служебных сервисов"
echo "=========================================================="
echo -e "${NC}"
echo "Любой пункт можно пропустить (Enter) — сервис останется доступен"
echo "как сейчас, по IP и порту. Меняются только эти строки в .env,"
echo "остальные пароли и настройки не трогаются."
echo

current_panel=$(get_env_var PANEL_DOMAIN)
current_mail=$(get_env_var MAIL_DOMAIN)
current_storage=$(get_env_var STORAGE_DOMAIN)
current_rabbit=$(get_env_var RABBITMQ_DOMAIN)
current_token=$(get_env_var TIMEWEB_DNS_API_TOKEN)
current_cf_token=$(get_env_var CLOUDFLARE_DNS_API_TOKEN)
current_tunnel=$(get_env_var CLOUDFLARE_TUNNEL_TOKEN)

read -rp "Домен для панели управления [${current_panel:-нет}]: " panel_domain
panel_domain="${panel_domain:-$current_panel}"

read -rp "Домен для почты/вебмейла (Roundcube) [${current_mail:-нет}]: " mail_domain
mail_domain="${mail_domain:-$current_mail}"

read -rp "Домен для консоли хранилища (MinIO) [${current_storage:-нет}]: " storage_domain
storage_domain="${storage_domain:-$current_storage}"

read -rp "Домен для консоли очереди (RabbitMQ) [${current_rabbit:-нет}]: " rabbit_domain
rabbit_domain="${rabbit_domain:-$current_rabbit}"

validate_timeweb_token() {
    local tok="$1"
    curl -sS -o /dev/null -w "%{http_code}" \
        --connect-timeout 8 --max-time 15 \
        -H "Authorization: Bearer ${tok}" \
        -H "Content-Type: application/json" \
        "https://api.timeweb.cloud/api/v1/domains?limit=1" 2>/dev/null || echo "000"
}

validate_cloudflare_token() {
    local tok="$1"
    curl -sS -o /dev/null -w "%{http_code}" \
        --connect-timeout 8 --max-time 15 \
        -H "Authorization: Bearer ${tok}" \
        -H "Content-Type: application/json" \
        "https://api.cloudflare.com/client/v4/user/tokens/verify" 2>/dev/null || echo "000"
}

token="$current_token"
cf_token="$current_cf_token"
if [ -n "$panel_domain$mail_domain$storage_domain$rabbit_domain" ]; then
    echo
    echo -e "${CYAN}Указан хотя бы один домен. Если сервер стоит на приватном IP, обычный"
    echo -e "сертификат Let's Encrypt не выпустится — нужен API-токен DNS-провайдера"
    echo -e "для подтверждения через DNS. Этим же токеном панель заводит записи"
    echo -e "доменов сама, когда вы добавляете домен во вкладке «Домены и TLS».${NC}"
    read -rp "Провайдер DNS — timeweb или cloudflare [timeweb]: " provider
    case "${provider:-timeweb}" in
        [cC]*)
            while true; do
                if [ -n "$current_cf_token" ]; then
                    read -rp "API-токен Cloudflare [уже задан, Enter — оставить как есть]: " input_token
                else
                    read -rp "API-токен Cloudflare (My Profile -> API Tokens, права Zone:DNS:Edit): " input_token
                fi
                cf_token=$(printf '%s' "${input_token:-$current_cf_token}" | tr -d '[:space:]')
                [ -z "$cf_token" ] && break
                cf_code=$(validate_cloudflare_token "$cf_token")
                if [ "$cf_code" = "200" ]; then
                    log "Токен Cloudflare проверен (HTTP 200)."
                    break
                elif [ "$cf_code" = "400" ] || [ "$cf_code" = "401" ] || [ "$cf_code" = "403" ]; then
                    warn "Cloudflare отклонил токен (HTTP ${cf_code})."
                    current_cf_token=""
                    read -rp "Попробовать ввести другой токен? [Y/n — пропустить]: " again
                    case "$again" in [nN]*) cf_token=""; break ;; esac
                else
                    warn "Не удалось проверить токен Cloudflare онлайн (код ${cf_code}) — оставляю как есть."
                    break
                fi
            done
            ;;
        *)
            while true; do
                if [ -n "$current_token" ]; then
                    read -rp "API-токен Timeweb [уже задан, Enter — оставить как есть]: " input_token
                else
                    read -rp "API-токен Timeweb (Настройки -> API-ключи): " input_token
                fi
                token=$(printf '%s' "${input_token:-$current_token}" | tr -d '[:space:]')
                [ -z "$token" ] && break
                tw_code=$(validate_timeweb_token "$token")
                if [ "$tw_code" = "200" ]; then
                    log "Токен Timeweb Cloud проверен (HTTP 200)."
                    break
                elif [ "$tw_code" = "401" ] || [ "$tw_code" = "403" ]; then
                    warn "Timeweb Cloud отклонил токен (HTTP ${tw_code}). Проверьте, не обрезалась ли строка при вставке и нет ли ограничения по IP."
                    current_token=""
                    read -rp "Попробовать ввести другой токен? [Y/n — пропустить]: " again
                    case "$again" in [nN]*) token=""; break ;; esac
                else
                    warn "Не удалось проверить токен Timeweb онлайн (код ${tw_code}) — оставляю как есть."
                    break
                fi
            done
            ;;
    esac
    if [ -z "$token$cf_token" ]; then
        warn "Токен не указан — домены запишутся в .env, но сертификаты не выпустятся,"
        warn "пока не зададите токен во вкладке «Домены» / «DNS-зоны» или в .env."
    fi
fi

# Cloudflare Tunnel — отдельная задача: не сертификат, а доступность сервера
# из интернета, когда белого IP нет вовсе.
echo
echo -e "${CYAN}Cloudflare Tunnel открывает этот сервер в интернет без белого IP и без"
echo -e "проброса портов на роутере. Токен: Cloudflare Zero Trust -> Networks ->"
echo -e "Tunnels -> ваш туннель -> Docker (длинная строка после --token).${NC}"
if [ -n "$current_tunnel" ]; then
    read -rp "Токен Cloudflare Tunnel [уже задан, Enter — оставить как есть]: " input_tunnel
else
    read -rp "Токен Cloudflare Tunnel (Enter — пропустить): " input_tunnel
fi
tunnel_token="${input_tunnel:-$current_tunnel}"

if [ -z "$panel_domain$mail_domain$storage_domain$rabbit_domain$tunnel_token" ]; then
    log "Ни доменов, ни токена туннеля — .env не менялся, всё осталось как есть."
    exit 0
fi

[ -n "$panel_domain" ] && set_env_var PANEL_DOMAIN "$panel_domain"
[ -n "$mail_domain" ] && set_env_var MAIL_DOMAIN "$mail_domain"
[ -n "$storage_domain" ] && set_env_var STORAGE_DOMAIN "$storage_domain"
[ -n "$rabbit_domain" ] && set_env_var RABBITMQ_DOMAIN "$rabbit_domain"
[ -n "$token" ] && set_env_var TIMEWEB_DNS_API_TOKEN "$token"
[ -n "$cf_token" ] && set_env_var CLOUDFLARE_DNS_API_TOKEN "$cf_token"
if [ -n "$tunnel_token" ]; then
    set_env_var CLOUDFLARE_TUNNEL_TOKEN "$tunnel_token"
    # Профиль включает сервис cloudflared в docker-compose.yml — без него
    # контейнер туннеля не запустится, сколько бы токенов ни лежало в .env.
    set_env_var COMPOSE_PROFILES "cloudflare"
fi
chmod 600 "$ENV_FILE"
log ".env обновлён."

echo
read -rp "Перезапустить backend/worker и применить изменения сейчас? [Y/n]: " apply
case "$apply" in
    [nN]*)
        log "Хорошо. Примените вручную: docker compose up -d backend worker"
        exit 0
        ;;
esac

log "Перезапуск backend и worker (подхватят новые переменные из .env)..."
docker compose up -d backend worker
if [ -n "$tunnel_token" ]; then
    log "Запуск Cloudflare Tunnel..."
    docker compose up -d cloudflared || warn "Не удалось запустить cloudflared: docker compose logs cloudflared"
fi

log "Ожидание готовности API..."
ready=false
for i in $(seq 1 30); do
    if curl -sf -o /dev/null "http://127.0.0.1:8000/"; then
        ready=true
        break
    fi
    sleep 2
done

if [ "$ready" != true ]; then
    warn "Backend не ответил за отведённое время. Проверьте: docker compose logs backend --tail=50"
    warn "Конфиг Caddy можно применить вручную позже: панель -> «Домены» -> «Переприменить»."
    exit 0
fi

admin_token=$(get_env_var ADMIN_TOKEN)
if [ -z "$admin_token" ]; then
    warn "Не нашёл ADMIN_TOKEN в .env — не могу сам применить конфиг Caddy."
    warn "Зайдите в панель -> «Домены» -> «Переприменить»."
    exit 0
fi

log "Синхронизация A-записей служебных доменов и DNS-зон..."
curl -sf --connect-timeout 5 --max-time 30 -X POST "http://127.0.0.1:8000/api/domains/sync-system" \
    -H "X-Admin-Token: ${admin_token}" >/dev/null 2>&1 || true

log "Применяю конфиг Caddy (POST /api/domains/reapply)..."
# X-Admin-Token, не Authorization: Bearer — тот зарезервирован под JWT
# сессии после логина через веб (см. backend/app/core/auth.py,
# get_current_user: сырой ADMIN_TOKEN распознаётся только в X-Admin-Token).
REAPPLY=$(curl -s -X POST "http://127.0.0.1:8000/api/domains/reapply" \
    -H "X-Admin-Token: ${admin_token}")

if echo "$REAPPLY" | grep -q '"applied":true'; then
    log "Конфиг применён. Caddy подхватит домены в течение минуты и выпустит сертификаты через DNS-01."
else
    warn "Не удалось автоматически применить конфиг (ответ сервера: ${REAPPLY})."
    warn "Откройте панель -> «Домены» -> «Переприменить» вручную."
fi

echo
echo -e "${GREEN}=========================================================="
echo " Готово. Через 1-2 минуты проверьте:"
echo -e "==========================================================${NC}"
[ -n "$panel_domain" ] && echo "   https://${panel_domain}"
[ -n "$mail_domain" ] && echo "   https://${mail_domain}"
[ -n "$storage_domain" ] && echo "   https://${storage_domain}"
[ -n "$rabbit_domain" ] && echo "   https://${rabbit_domain}"
echo
echo " Логи Caddy, если сертификат не выпустился:"
echo "   docker logs aegis-caddy --tail 50"
