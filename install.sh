#!/usr/bin/env bash
#
# Единый установщик ByteBurners Hosting (Aegis).
# Запускать на чистой Ubuntu 22.04/24.04 от имени root:
#
#   sudo ./install.sh
#
# Пароли и настройки спрашивает через текстовый мастер в рамках (whiptail) —
# на каждый вопрос можно нажать OK не вводя ничего, тогда подставится надёжный
# случайно сгенерированный пароль. Мастер запускается в самом начале, сразу
# после установки пакетов — дальше 10-15 минут установки K3s/KubeVirt идут
# без вопросов, можно уходить. Если whiptail недоступен (нет терминала,
# например при запуске из cron), скрипт сам переключается на обычные текстовые
# вопросы, а с флагом --yes (или -y) не спрашивает вообще ничего — все пароли
# генерируются автоматически, подходит для автоматизированного разворачивания.
#
# Скрипт делает всё за один прогон: навсегда фиксирует статический IP хоста,
# ставит K3s, Multus, KubeVirt, CDI, сетевой мост br-vms, Prometheus,
# LVM-хранилище, создаёт .env, регистрирует автозапуск и поднимает панель.
# Для быстрой фиксации IP на уже установленном сервере: sudo ./install.sh --lock-ip
# Безопасно запускать повторно — уже выполненные шаги пропускаются.

set -e

# ============================== Вывод и утилиты ==============================

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
CYAN='\033[0;36m'
NC='\033[0m'

log() {
    echo -e "${GREEN}[INFO]$(date +'%Y-%m-%d %H:%M:%S')${NC} $1"
}
warn() {
    echo -e "${YELLOW}[WARN]$(date +'%Y-%m-%d %H:%M:%S')${NC} $1"
}
error() {
    echo -e "${RED}[ERROR]$(date +'%Y-%m-%d %H:%M:%S')${NC} $1"
    exit 1
}
step() {
    echo -e "\n${CYAN}=== $1 ===${NC}"
}

AUTO_YES=false
LOCK_IP_ONLY=false
for arg in "$@"; do
    case "$arg" in
        -y|--yes) AUTO_YES=true ;;
        --lock-ip|--fix-ip) LOCK_IP_ONLY=true ;;
    esac
done

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$PROJECT_DIR"

if [ "$EUID" -ne 0 ]; then
    error "Этот скрипт должен быть запущен с правами root: sudo ./install.sh"
fi

echo -e "${CYAN}"
echo "=========================================================="
echo "  ByteBurners Hosting — установка"
echo "=========================================================="
echo -e "${NC}"

# ============================== 1. Виртуализация ==============================

if [ "$LOCK_IP_ONLY" != true ]; then
step "Проверка аппаратной виртуализации (KVM)"
KVM_SUPPORTED=true
if [ ! -e /dev/kvm ]; then
    warn "Устройство /dev/kvm не найдено! Аппаратная виртуализация выключена."
    warn "Если это виртуальная машина (VMware/Hyper-V/VirtualBox), включите в её"
    warn "настройках 'Virtualize Intel VT-x/EPT or AMD-V/RVI' и перезапустите скрипт."
    warn "Сейчас продолжаем в режиме программной эмуляции (будет заметно медленнее)."
    KVM_SUPPORTED=false
else
    log "Аппаратная виртуализация KVM поддерживается и доступна."
    chmod 666 /dev/kvm
    echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666"' > /etc/udev/rules.d/99-kvm.rules
    udevadm control --reload-rules && udevadm trigger || true
fi

# Вложенная виртуализация — нужна, чтобы внутри гостевых ВМ панели работал
# /dev/kvm (например, для Proxmox VE, который сам запускает виртуалки).
if [ "$KVM_SUPPORTED" = true ]; then
    log "Настройка вложенной виртуализации (nested)..."
    if grep -q vmx /proc/cpuinfo; then
        NESTED_MOD="kvm_intel"
        echo "options kvm_intel nested=1" > /etc/modprobe.d/kvm-nested.conf
    elif grep -q svm /proc/cpuinfo; then
        NESTED_MOD="kvm_amd"
        echo "options kvm_amd nested=1" > /etc/modprobe.d/kvm-nested.conf
    else
        NESTED_MOD=""
        warn "CPU не сообщает о поддержке vmx/svm — вложенная виртуализация недоступна."
    fi
    if [ -n "$NESTED_MOD" ]; then
        NESTED_STATE=$(cat "/sys/module/${NESTED_MOD}/parameters/nested" 2>/dev/null || echo "?")
        if [ "$NESTED_STATE" != "Y" ] && [ "$NESTED_STATE" != "1" ]; then
            if ! { echo Y > "/sys/module/${NESTED_MOD}/parameters/nested"; } 2>/dev/null; then
                if modprobe -r "$NESTED_MOD" 2>/dev/null; then
                    modprobe "$NESTED_MOD" nested=1 2>/dev/null || true
                fi
            fi
        fi
        NESTED_STATE=$(cat "/sys/module/${NESTED_MOD}/parameters/nested" 2>/dev/null || echo "?")
        if [ "$NESTED_STATE" = "Y" ] || [ "$NESTED_STATE" = "1" ]; then
            log "Вложенная виртуализация включена (${NESTED_MOD})."
        else
            warn "Модуль ${NESTED_MOD} занят, вложенность применится только после: sudo reboot"
        fi
    fi
fi
fi

step "Определение активного сетевого интерфейса"
ACTIVE_IFACE=$(ip route | grep default | awk '{print $5}' | head -n1)
if [ -z "$ACTIVE_IFACE" ]; then
    error "Не удалось определить активный сетевой интерфейс (нет маршрута по умолчанию)."
fi
log "Активный сетевой интерфейс хоста: $ACTIVE_IFACE"

# ============================== 2. Пакеты и Docker ==============================

prepare_dnsmasq_dhcp_config() {
    mkdir -p /etc/dnsmasq.d
    rm -f /etc/dnsmasq.d/*.save /etc/dnsmasq.d/*.bak 2>/dev/null || true
    cat <<'EOF' > /etc/dnsmasq.d/aegis-dhcp.conf
port=0
interface=br-vms
except-interface=lo
bind-dynamic
dhcp-range=172.20.0.231,172.20.0.250,12h
dhcp-option=option:router,172.20.0.1
dhcp-option=option:dns-server,8.8.8.8,1.1.1.1
EOF
    # В Ubuntu/Debian systemd-helper передаёт каталог /etc/dnsmasq.d в dnsmasq
    # ТОЛЬКО если в /etc/default/dnsmasq задана переменная CONFIG_DIR.
    # Без CONFIG_DIR файл aegis-dhcp.conf (с port=0) игнорируется и dnsmasq
    # падает на занятом systemd-resolved порту 53.
    cat <<'EOF' > /etc/default/dnsmasq
ENABLED=1
CONFIG_DIR=/etc/dnsmasq.d,.dpkg-dist,.dpkg-old,.dpkg-new
DNSMASQ_EXCEPT="lo"
EOF
    # В Ubuntu Server предустановленные пакеты (например lxd-installer в
    # /etc/dnsmasq.d/lxd или libvirt) прописывают bind-interfaces, который
    # конфликтует с bind-dynamic ("cannot set --bind-interfaces and --bind-dynamic").
    # Очищаем конфликтующие и дублирующиеся глобальные директивы во всех сторонних файлах.
    local f
    for f in /etc/dnsmasq.conf /etc/dnsmasq.d/* /etc/dnsmasq.d-available/*; do
        [ -f "$f" ] || continue
        [ "$f" = "/etc/dnsmasq.d/aegis-dhcp.conf" ] && continue
        case "$f" in
            *.dpkg-dist|*.dpkg-old|*.dpkg-new) continue ;;
        esac
        sed -i \
            -e 's|^[[:space:]]*conf-dir=/etc/dnsmasq.d|#conf-dir=/etc/dnsmasq.d|' \
            -e 's|^[[:space:]]*bind-interfaces|#bind-interfaces|' \
            -e 's|^[[:space:]]*bind-dynamic|#bind-dynamic|' \
            -e 's|^[[:space:]]*port=|#port=|' \
            "$f" 2>/dev/null || true
    done
    systemctl reset-failed dnsmasq 2>/dev/null || true
}

prepare_host_dns_resilience() {
    # В виртуальных средах за NAT (особенно Hyper-V Default Switch и домашние
    # роутеры) встроенный DNS-прокси шлюза теряет UDP-пакеты при одновременной
    # загрузке десятков слоёв Docker/K3s ("lookup ... on 127.0.0.53:53: i/o timeout").
    # Добавляем публичные резолверы в systemd-resolved, чтобы стаб 127.0.0.53
    # и контейнеры сборки не зависели от одного нестабильного NAT-шлюза.
    if systemctl is-active --quiet systemd-resolved 2>/dev/null; then
        mkdir -p /etc/systemd/resolved.conf.d
        cat <<'EOF' > /etc/systemd/resolved.conf.d/aegis-dns.conf
[Resolve]
DNS=8.8.8.8 1.1.1.1
FallbackDNS=9.9.9.9 8.8.4.4
EOF
        systemctl restart systemd-resolved 2>/dev/null || true
    fi
}

step "Установка системных пакетов"
prepare_host_dns_resilience
if [ "$LOCK_IP_ONLY" = true ]; then
    if ! command -v python3 &>/dev/null || ! python3 -c "import yaml" &>/dev/null; then
        apt-get update
        apt-get install -y python3 python3-yaml iproute2
    fi
else
    # Если предыдущий запуск прервался на полунастроенном пакете dnsmasq — лечим его
    # конфиг ДО первого вызова apt-get, иначе dpkg повторит старт со старым конфигом.
    if [ -f /etc/default/dnsmasq ] || dpkg -s dnsmasq &>/dev/null; then
        prepare_dnsmasq_dhcp_config
        dpkg --configure -a || true
    fi
    apt-get update
    apt-get install -y curl iptables bridge-utils jq net-tools openssl nginx fail2ban whiptail lvm2 thin-provisioning-tools python3 python3-yaml

    # Nginx нужен только как балансировщик (aegis_balancer_*.conf). Его дефолтный
    # сайт занимает порт 80, а он нужен Caddy для HTTP-01 проверки доменов.
    if [ -e /etc/nginx/sites-enabled/default ]; then
        log "Отключение дефолтного сайта nginx (порт 80 нужен Caddy для TLS)..."
        rm -f /etc/nginx/sites-enabled/default
        nginx -t &>/dev/null && systemctl reload nginx || true
    fi

    log "Проверка и установка Docker & Docker Compose..."
    if ! command -v docker &> /dev/null; then
        apt-get install -y docker.io docker-compose-v2
        systemctl enable --now docker
        log "Docker установлен."
    else
        log "Docker уже установлен."
    fi

    # mc используется только backend и worker. Их Dockerfile устанавливает
    # проверенный клиент; отдельная загрузка на хосте не нужна.
    log "MinIO Client (mc) будет установлен при сборке контейнеров backend и worker."
fi

# ============================== Пароли (.env) ==============================
#
# Спрашиваем пароли ЗДЕСЬ, сразу после установки whiptail, а не в конце
# скрипта — дальше идёт 10-15 минут неинтерактивной установки K3s/KubeVirt,
# и раньше пользователю приходилось всё это время сидеть и ждать вопросов,
# вместо того чтобы сразу всё ответить и уйти.
#
# whiptail рисует диалог поверх терминала (как в raspi-config/Debian
# installer): результат читаем через классический трюк с обменом
# дескрипторов `3>&1 1>&2 2>&3` — whiptail пишет введённое значение в
# stderr, а рисует поверх текущего stderr, так что после обмена $(...)
# (который перехватывает только stdout) получает ровно введённый текст.
# USE_WHIPTAIL вычисляется ОДИН раз здесь, на верхнем уровне скрипта, где
# stdout/stdin ещё точно указывают на настоящий терминал — если проверять
# то же самое внутри функций, вызываемых как `x=$(ask_secret ...)`, stdout
# внутри такого вызова уже будет перенаправлен в канал захвата, а не в tty.

WT_TITLE="ByteBurners Hosting — установка"
USE_WHIPTAIL=false
if [ "$AUTO_YES" != true ] && [ -t 0 ] && [ -t 1 ] && command -v whiptail &>/dev/null; then
    USE_WHIPTAIL=true
fi

if [ "$USE_WHIPTAIL" = true ] && [ "$LOCK_IP_ONLY" != true ]; then
    whiptail --title "$WT_TITLE" --msgbox \
"Сейчас потребуется задать несколько паролей и подтвердить постоянный IP сервера.\n\nДля любого поля можно просто нажать OK не вводя ничего — тогда текущий IP сервера зафиксируется навсегда, а для паролей подставятся надёжные случайные значения. Дальше установка пойдёт без вопросов." \
        14 72
fi

ask_secret() {
    local prompt="$1"
    local generated
    generated=$(openssl rand -hex 24)
    if [ "$AUTO_YES" = true ]; then
        echo "$generated"
        return
    fi
    local input
    if [ "$USE_WHIPTAIL" = true ]; then
        input=$(whiptail --title "$WT_TITLE" --passwordbox \
            "${prompt}\n\nПусто + OK — использовать случайный сгенерированный пароль." \
            12 70 3>&1 1>&2 2>&3) || input=""
    else
        read -rp "${prompt} [Enter — сгенерировать случайный]: " input
    fi
    echo "${input:-$generated}"
}

# 60% свободного места на разделе с /var/lib. Не увеличиваем значение выше
# реально доступного: sparse image создастся, но позже заполнит backing FS и
# уронит записи работающих ВМ с ENOSPC.
default_lvm_pool_gb() {
    local avail
    avail=$(df -BG --output=avail /var/lib 2>/dev/null | tail -n1 | tr -dc '0-9')
    if [ -z "$avail" ] || [ "$avail" -lt 1 ]; then
        echo 0
        return
    fi
    local pool=$(( avail * 60 / 100 ))
    local max_pool=$(( avail * 80 / 100 ))
    if [ "$pool" -lt 10 ] && [ "$max_pool" -ge 10 ]; then
        pool=10
    fi
    echo "$pool"
}

ask_value() {
    local prompt="$1" default="$2"
    if [ "$AUTO_YES" = true ]; then
        echo "$default"
        return
    fi
    local input
    if [ "$USE_WHIPTAIL" = true ]; then
        input=$(whiptail --title "$WT_TITLE" --inputbox "$prompt" 11 70 "$default" 3>&1 1>&2 2>&3) || input="$default"
    else
        read -rp "${prompt} [$default]: " input
    fi
    echo "${input:-$default}"
}

detect_host_ip() {
    ip route get 8.8.8.8 2>/dev/null | awk '{for(i=1;i<=NF;i++) if ($i=="src") print $(i+1)}' | head -n1
}

# ============================== Постоянная фиксация статического IP ==============================
#
# По умолчанию свежая Ubuntu Server получает адрес по DHCP. При истечении аренды
# или перезагрузке роутера/сервера адрес может смениться, что ломает сертификат и
# ноду K3s (--node-ip), проброс портов роутера и подключение внешних агентов.
# Функции ниже переводят активный сетевой интерфейс на постоянный статический IP
# (Netplan / NetworkManager / ifupdown / systemd-networkd), отключают перезапись
# сети со стороны cloud-init, страхуют адрес при загрузке в aegis-network.service
# и закрепляют IP в /etc/rancher/k3s/config.yaml.

PINNED_HOST_IP=""
PINNED_HOST_CIDR=""
PINNED_HOST_GW=""

write_netplan_static_ip() {
    local np_dir="$1" iface="$2" mac="$3" cidr="$4" gw="$5" dns_csv="$6" all_if_csv="$7" onlink_flag="${8:-false}"
    python3 - "$np_dir" "$iface" "$mac" "$cidr" "$gw" "$dns_csv" "$all_if_csv" "$onlink_flag" <<'PYEOF'
import fnmatch
import glob
import ipaddress
import os
import sys
import yaml

np_dir, iface, mac, cidr_s, gw_s, dns_csv, all_if_csv, onlink_s = sys.argv[1:9]
mac = (mac or "").strip().lower()
iface_ip = ipaddress.ip_interface(cidr_s.strip())
if iface_ip.version != 4:
    raise ValueError("Поддерживается только IPv4 CIDR")
cidr_norm = str(iface_ip)

gw_norm = ""
need_onlink = (onlink_s == "true")
if gw_s.strip():
    gw_obj = ipaddress.ip_address(gw_s.strip())
    gw_norm = str(gw_obj)
    if gw_obj not in iface_ip.network:
        need_onlink = True

dns_list = []
for raw_d in (dns_csv or "").replace(" ", ",").split(","):
    raw_d = raw_d.strip()
    if not raw_d:
        continue
    try:
        ip_d = ipaddress.ip_address(raw_d)
        if ip_d.version == 4 and not ip_d.is_loopback and str(ip_d) not in dns_list:
            dns_list.append(str(ip_d))
    except ValueError:
        pass
for pub_dns in ("8.8.8.8", "1.1.1.1"):
    if pub_dns not in dns_list:
        dns_list.append(pub_dns)

all_ifaces = [x.strip() for x in (all_if_csv or "").split(",") if x.strip()]
files = sorted(set(glob.glob(os.path.join(np_dir, "*.yaml")) + glob.glob(os.path.join(np_dir, "*.yml"))))

docs = []
renderer = None
exact_matches = []
glob_matches = []

for idx, fp in enumerate(files):
    with open(fp, "r", encoding="utf-8") as f:
        data = yaml.safe_load(f) or {}
    if not isinstance(data, dict):
        data = {}
    net = data.get("network")
    if isinstance(net, dict):
        if net.get("renderer") and not renderer:
            renderer = net["renderer"]
        for sec in ("ethernets", "bridges", "bonds", "vlans"):
            sec_map = net.get(sec)
            if not isinstance(sec_map, dict):
                continue
            for skey, sval in list(sec_map.items()):
                if not isinstance(sval, dict):
                    sval = {}
                    sec_map[skey] = sval
                m_obj = sval.get("match") if isinstance(sval.get("match"), dict) else {}
                m_mac = str(m_obj.get("macaddress") or "").strip().lower()
                m_name = str(m_obj.get("name") or "").strip()
                set_name = str(sval.get("set-name") or "").strip()
                if skey == iface or set_name == iface or (mac and m_mac == mac):
                    exact_matches.append((idx, sec, skey))
                elif m_name and any(ch in m_name for ch in "*?[") and fnmatch.fnmatch(iface, m_name):
                    glob_matches.append((idx, sec, skey, m_name))
    docs.append([fp, data])


def configure_stanza(stanza: dict) -> dict:
    st = dict(stanza)
    old_addrs = st.get("addresses") if isinstance(st.get("addresses"), list) else []
    v6_addrs = [str(a) for a in old_addrs if ":" in str(a)]
    st["dhcp4"] = False
    st.pop("gateway4", None)
    st.pop("dhcp4-overrides", None)
    st["addresses"] = [cidr_norm] + v6_addrs
    old_routes = st.get("routes") if isinstance(st.get("routes"), list) else []
    kept_routes = [
        r for r in old_routes
        if isinstance(r, dict) and str(r.get("to") or "") not in ("default", "0.0.0.0/0")
    ]
    if gw_norm:
        def_route = {"to": "default", "via": gw_norm}
        if need_onlink:
            def_route["on-link"] = True
        st["routes"] = [def_route] + kept_routes
    elif kept_routes:
        st["routes"] = kept_routes
    ns = dict(st.get("nameservers")) if isinstance(st.get("nameservers"), dict) else {}
    ns["addresses"] = dns_list
    st["nameservers"] = ns
    return st


def write_yaml(path: str, payload: dict) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as wf:
        yaml.safe_dump(payload, wf, default_flow_style=False, sort_keys=False, allow_unicode=True)
    os.chmod(path, 0o600)


if exact_matches:
    p_idx, p_sec, p_key = exact_matches[0]
    old_stanza = docs[p_idx][1]["network"][p_sec][p_key]
    new_stanza = configure_stanza(old_stanza)
    removed_dups = False
    for d_idx, d_sec, d_key in exact_matches[1:]:
        if (d_idx, d_sec, d_key) != (p_idx, p_sec, p_key):
            docs[d_idx][1]["network"][d_sec].pop(d_key, None)
            removed_dups = True
            net_d = docs[d_idx][1]["network"]
            if not net_d.get(d_sec):
                net_d.pop(d_sec, None)
            has_any = any(net_d.get(k) for k in ("ethernets", "bridges", "bonds", "vlans", "wifis"))
            if has_any:
                write_yaml(docs[d_idx][0], docs[d_idx][1])
            elif os.path.exists(docs[d_idx][0]):
                os.remove(docs[d_idx][0])
    for fp, _ in docs:
        if os.path.exists(fp):
            os.chmod(fp, 0o600)
    if old_stanza == new_stanza and not removed_dups:
        print("UNCHANGED")
        sys.exit(0)
    docs[p_idx][1]["network"].setdefault("version", 2)
    docs[p_idx][1]["network"][p_sec][p_key] = new_stanza
    write_yaml(docs[p_idx][0], docs[p_idx][1])
    print("UPDATED:" + docs[p_idx][0])
elif glob_matches:
    g_idx, g_sec, g_key, g_pat = glob_matches[0]
    other_nics = [n for n in all_ifaces if n != iface and fnmatch.fnmatch(n, g_pat)]
    for fp, _ in docs:
        if os.path.exists(fp):
            os.chmod(fp, 0o600)
    if not other_nics:
        st = dict(docs[g_idx][1]["network"][g_sec][g_key])
        if isinstance(st.get("match"), dict):
            st["match"] = dict(st["match"])
            st["match"]["name"] = iface
        docs[g_idx][1]["network"].setdefault("version", 2)
        docs[g_idx][1]["network"][g_sec][g_key] = configure_stanza(st)
        write_yaml(docs[g_idx][0], docs[g_idx][1])
        print("UPDATED:" + docs[g_idx][0])
    else:
        net_dict = {"version": 2}
        if renderer:
            net_dict["renderer"] = renderer
        st_multi = configure_stanza({"match": {"name": iface}})
        net_dict["ethernets"] = {f"00-aegis-{iface}": st_multi}
        target_p = os.path.join(np_dir, "01-aegis-static-ip.yaml")
        write_yaml(target_p, {"network": net_dict})
        print("CREATED:" + target_p)
else:
    for fp, _ in docs:
        if os.path.exists(fp):
            os.chmod(fp, 0o600)
    net_dict = {"version": 2}
    if renderer:
        net_dict["renderer"] = renderer
    net_dict["ethernets"] = {iface: configure_stanza({})}
    target_p = os.path.join(np_dir, "90-aegis-static-ip.yaml")
    write_yaml(target_p, {"network": net_dict})
    print("CREATED:" + target_p)
PYEOF
}

ensure_k3s_ip_pin() {
    local cfg_path="${1:-/etc/rancher/k3s/config.yaml}"
    local pinned_ip="$2"
    local fresh_k3s="${3:-false}"
    [ -n "$pinned_ip" ] || return 0
    python3 - "$cfg_path" "$pinned_ip" "$fresh_k3s" <<'PYEOF'
import os
import sys
import yaml

cfg_path, pinned_ip, fresh_k3s = sys.argv[1:4]
data = {}
if os.path.isfile(cfg_path):
    with open(cfg_path, "r", encoding="utf-8") as f:
        loaded = yaml.safe_load(f)
        if isinstance(loaded, dict):
            data = loaded

tls_san = data.get("tls-san")
if isinstance(tls_san, str):
    tls_san = [tls_san]
elif not isinstance(tls_san, list):
    tls_san = []
if pinned_ip not in tls_san:
    tls_san.append(pinned_ip)
data["tls-san"] = tls_san

if fresh_k3s == "true" and not data.get("node-ip"):
    data["node-ip"] = pinned_ip

os.makedirs(os.path.dirname(cfg_path), exist_ok=True)
with open(cfg_path, "w", encoding="utf-8") as wf:
    yaml.safe_dump(data, wf, default_flow_style=False, sort_keys=False, allow_unicode=True)
os.chmod(cfg_path, 0o600)
PYEOF
}

write_aegis_network_setup_script() {
    local script_path="${1:-/usr/local/bin/aegis-network-setup.sh}"
    local static_conf="${2:-/etc/aegis/static-ip.conf}"
    mkdir -p "$(dirname "$script_path")"
    cat <<EOF > "$script_path"
#!/usr/bin/env bash
set -e

# Страховка постоянного статического IP хоста до старта K3s и Docker
if [ -f "${static_conf}" ]; then
    . "${static_conf}"
    if [ -n "\${STATIC_IFACE:-}" ] && [ -n "\${STATIC_CIDR:-}" ] && /sbin/ip link show "\$STATIC_IFACE" &>/dev/null; then
        /sbin/ip link set "\$STATIC_IFACE" up || true
        if ! /sbin/ip -4 -o addr show dev "\$STATIC_IFACE" | grep -qF "\${STATIC_IP}/"; then
            /sbin/ip addr add "\$STATIC_CIDR" dev "\$STATIC_IFACE" || true
        fi
        if [ -n "\${STATIC_GW:-}" ] && ! /sbin/ip -4 route show default | grep -q .; then
            if [ "\${STATIC_ONLINK:-false}" = "true" ]; then
                /sbin/ip route replace default via "\$STATIC_GW" dev "\$STATIC_IFACE" onlink || true
            else
                /sbin/ip route replace default via "\$STATIC_GW" dev "\$STATIC_IFACE" || true
            fi
        fi
    fi
fi

/sbin/ip link show br-vms &>/dev/null || /sbin/ip link add br-vms type bridge
/sbin/ip addr show dev br-vms | grep -q "172.20.0.1/24" || /sbin/ip addr add 172.20.0.1/24 dev br-vms
/sbin/ip link set br-vms up

/sbin/sysctl -w net.ipv4.ip_forward=1

ACTIVE_IFACE=\$(/sbin/ip route | grep default | awk '{print \$5}' | head -n1)
if [ -n "\$ACTIVE_IFACE" ]; then
    /sbin/iptables -t nat -C POSTROUTING -s 172.20.0.0/24 -o "\$ACTIVE_IFACE" -j MASQUERADE &>/dev/null || \\
        /sbin/iptables -t nat -A POSTROUTING -s 172.20.0.0/24 -o "\$ACTIVE_IFACE" -j MASQUERADE
    /sbin/iptables -C FORWARD -i br-vms -j ACCEPT &>/dev/null || \\
        /sbin/iptables -A FORWARD -i br-vms -j ACCEPT
    /sbin/iptables -C FORWARD -o br-vms -m state --state RELATED,ESTABLISHED -j ACCEPT &>/dev/null || \\
        /sbin/iptables -A FORWARD -o br-vms -m state --state RELATED,ESTABLISHED -j ACCEPT
fi
EOF
    chmod +x "$script_path"
}

lock_host_static_ip() {
    if [ "${AEGIS_SKIP_STATIC_IP:-false}" = "true" ] || [ "${AEGIS_SKIP_STATIC_IP:-0}" = "1" ]; then
        warn "AEGIS_SKIP_STATIC_IP задан — постоянная фиксация статического IP пропущена."
        return 0
    fi

    local cur_ip cur_cidr cur_prefix def_route cur_gw onlink_flag active_mac
    local dns_servers all_ifaces chosen_cidr chosen_gw valid_cidr backup_dir np_res conn_uuid

    cur_ip=$(detect_host_ip)
    if [ -n "$cur_ip" ]; then
        cur_cidr=$(ip -4 -o addr show dev "$ACTIVE_IFACE" scope global 2>/dev/null | awk -v t="$cur_ip" '$4 ~ "^"t"/" {print $4; exit}')
    fi
    if [ -z "$cur_cidr" ]; then
        cur_cidr=$(ip -4 -o addr show dev "$ACTIVE_IFACE" scope global 2>/dev/null | awk '{print $4; exit}')
    fi
    if [ -z "$cur_cidr" ]; then
        warn "Не удалось определить IPv4/маску на интерфейсе ${ACTIVE_IFACE} — фиксация статического IP пропущена."
        return 0
    fi
    cur_ip="${cur_cidr%/*}"
    cur_prefix="${cur_cidr#*/}"

    def_route=$(ip -4 route show default dev "$ACTIVE_IFACE" 2>/dev/null | head -n1)
    [ -z "$def_route" ] && def_route=$(ip -4 route show default 2>/dev/null | head -n1)
    cur_gw=$(echo "$def_route" | awk '{for(i=1;i<=NF;i++) if($i=="via") {print $(i+1); exit}}')
    onlink_flag="false"
    if echo "$def_route" | grep -qw "onlink"; then
        onlink_flag="true"
    fi
    active_mac=$(cat "/sys/class/net/${ACTIVE_IFACE}/address" 2>/dev/null || echo "")

    # Собираем текущие не-loopback DNS-серверы (сохраняя локальный DNS домена/роутера)
    dns_servers=$(
        {
            resolvectl dns "$ACTIVE_IFACE" 2>/dev/null | sed 's/^[^:]*://'
            awk '/^nameserver[[:space:]]+/ {print $2}' /run/systemd/resolve/resolv.conf /etc/resolv.conf 2>/dev/null
        } | tr ' ' '\n' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | grep -vE '^127\.' | awk '!seen[$0]++' | paste -sd, - || true
    )
    [ -z "$dns_servers" ] && dns_servers="8.8.8.8,1.1.1.1"

    all_ifaces=$(ls /sys/class/net 2>/dev/null | grep -vE '^(lo|br-vms|docker0|cni0|flannel\.|veth|virbr|cali|tunl)' | paste -sd, - || true)

    # Если адрес уже был зафиксирован ранее или передан через AEGIS_STATIC_IP — используем его без лишних вопросов
    if [ -n "${AEGIS_STATIC_IP:-}" ]; then
        chosen_cidr="$AEGIS_STATIC_IP"
        chosen_gw="${AEGIS_STATIC_GW:-$cur_gw}"
    elif [ -f /etc/aegis/static-ip.conf ] && [ "$LOCK_IP_ONLY" != true ]; then
        chosen_cidr=$(grep -E '^STATIC_CIDR=' /etc/aegis/static-ip.conf 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d '"'\''')
        chosen_gw=$(grep -E '^STATIC_GW=' /etc/aegis/static-ip.conf 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d '"'\''')
        [ -z "$chosen_cidr" ] && chosen_cidr="$cur_cidr"
        [ -z "$chosen_gw" ] && chosen_gw="$cur_gw"
    else
        while true; do
            chosen_cidr=$(ask_value "Постоянный статический IP сервера на ${ACTIVE_IFACE} (шлюз ${cur_gw:-авто}). Нажмите OK/Enter, чтобы навсегда закрепить текущий IP и отключить смену по DHCP" "$cur_cidr")
            chosen_cidr=$(printf '%s' "$chosen_cidr" | tr -d '[:space:]')
            [[ "$chosen_cidr" != */* ]] && chosen_cidr="${chosen_cidr}/${cur_prefix}"
            valid_cidr=$(python3 -c 'import ipaddress,sys; ip=ipaddress.ip_interface(sys.argv[1]); assert ip.version==4 and not ip.ip.is_loopback and 8<=ip.network.prefixlen<=32; print(ip)' "$chosen_cidr" 2>/dev/null || true)
            if [ -n "$valid_cidr" ]; then
                chosen_cidr="$valid_cidr"
                break
            fi
            warn "Некорректный формат IPv4/маски: ${chosen_cidr} (пример: ${cur_cidr})."
            if [ "$AUTO_YES" = true ]; then
                chosen_cidr="$cur_cidr"
                break
            fi
        done
        chosen_gw="${AEGIS_STATIC_GW:-$cur_gw}"
    fi

    PINNED_HOST_CIDR="$chosen_cidr"
    PINNED_HOST_IP="${chosen_cidr%/*}"
    PINNED_HOST_GW="$chosen_gw"

    # Проверяем необходимость флага onlink (для облачных VPS с маской /32 или внешним шлюзом)
    if [ -n "$PINNED_HOST_GW" ] && [ "$onlink_flag" != "true" ]; then
        onlink_flag=$(python3 -c 'import ipaddress,sys; ifc=ipaddress.ip_interface(sys.argv[1]); gw=ipaddress.ip_address(sys.argv[2]); print("true" if gw not in ifc.network else "false")' "$PINNED_HOST_CIDR" "$PINNED_HOST_GW" 2>/dev/null || echo "false")
    fi

    # 1. Запрещаем cloud-init перетирать сетевые настройки обратно на DHCP после перезагрузки
    if [ -d /etc/cloud ]; then
        mkdir -p /etc/cloud/cloud.cfg.d
        echo "network: {config: disabled}" > /etc/cloud/cloud.cfg.d/99-aegis-disable-network-config.cfg
        log "Отключена перезапись сети со стороны cloud-init (99-aegis-disable-network-config.cfg)."
    fi

    # 2. Сохраняем паспорт фиксированного IP для ранней загрузочной страховки aegis-network.service
    mkdir -p /etc/aegis
    cat <<EOF > /etc/aegis/static-ip.conf
STATIC_IFACE="${ACTIVE_IFACE}"
STATIC_IP="${PINNED_HOST_IP}"
STATIC_CIDR="${PINNED_HOST_CIDR}"
STATIC_GW="${PINNED_HOST_GW}"
STATIC_ONLINK="${onlink_flag}"
EOF
    chmod 600 /etc/aegis/static-ip.conf

    # 3. Прописываем постоянную статику в активный сетевой менеджер ОС
    if command -v netplan &>/dev/null && [ -d /etc/netplan ]; then
        backup_dir="/var/backups/aegis-netplan/$(date +'%Y%m%d-%H%M%S')"
        mkdir -p "$backup_dir"
        cp -a /etc/netplan/*.yaml /etc/netplan/*.yml "$backup_dir/" 2>/dev/null || true

        if np_res=$(write_netplan_static_ip "/etc/netplan" "$ACTIVE_IFACE" "$active_mac" "$PINNED_HOST_CIDR" "$PINNED_HOST_GW" "$dns_servers" "$all_ifaces" "$onlink_flag"); then
            if [ "$np_res" = "UNCHANGED" ]; then
                log "Статический IP ${PINNED_HOST_CIDR} (шлюз ${PINNED_HOST_GW:-нет}) уже закреплён в Netplan."
            elif netplan generate; then
                netplan apply || warn "netplan apply вернул предупреждение — адрес дополнительно удерживается службой aegis-network."
                log "Статический IP ${PINNED_HOST_CIDR} навсегда закреплён в Netplan (${np_res#*:}, DHCP отключён)."
            else
                warn "Проверка netplan generate не прошла — откатываю бэкап из ${backup_dir}."
                rm -f /etc/netplan/01-aegis-static-ip.yaml /etc/netplan/90-aegis-static-ip.yaml
                cp -a "$backup_dir"/. /etc/netplan/ 2>/dev/null || true
            fi
        else
            warn "Не удалось обновить YAML Netplan — откатываю бэкап из ${backup_dir}."
            cp -a "$backup_dir"/. /etc/netplan/ 2>/dev/null || true
        fi
    elif systemctl is-active --quiet NetworkManager 2>/dev/null && command -v nmcli &>/dev/null; then
        conn_uuid=$(nmcli -g UUID,DEVICE connection show --active 2>/dev/null | awk -F: -v d="$ACTIVE_IFACE" '$2==d {print $1; exit}')
        if [ -n "$conn_uuid" ]; then
            nmcli connection modify "$conn_uuid" \
                ipv4.method manual \
                ipv4.addresses "$PINNED_HOST_CIDR" \
                ipv4.gateway "$PINNED_HOST_GW" \
                ipv4.dns "${dns_servers//,/ }" \
                ipv4.ignore-auto-dns yes \
                connection.autoconnect yes
            nmcli connection up "$conn_uuid" || true
            log "Статический IP ${PINNED_HOST_CIDR} навсегда закреплён в NetworkManager (${conn_uuid})."
        fi
    elif [ -f /etc/network/interfaces ] && grep -qE "^[[:space:]]*iface[[:space:]]+${ACTIVE_IFACE}[[:space:]]+inet[[:space:]]+dhcp" /etc/network/interfaces; then
        cp -a /etc/network/interfaces "/var/backups/interfaces.aegis.$(date +'%Y%m%d-%H%M%S').bak" 2>/dev/null || true
        python3 - "/etc/network/interfaces" "$ACTIVE_IFACE" "$PINNED_HOST_CIDR" "$PINNED_HOST_GW" "${dns_servers//,/ }" <<'PYEOF'
import re, sys
path, iface, cidr, gw, dns_s = sys.argv[1:6]
txt = open(path, "r", encoding="utf-8").read()
block = f"iface {iface} inet static\n    address {cidr}\n"
if gw:
    block += f"    gateway {gw}\n"
if dns_s:
    block += f"    dns-nameservers {dns_s}\n"
new_txt = re.sub(rf"(?m)^[ \t]*iface[ \t]+{re.escape(iface)}[ \t]+inet[ \t]+dhcp\b.*$", block.rstrip(), txt, count=1)
open(path, "w", encoding="utf-8").write(new_txt)
PYEOF
        log "Статический IP ${PINNED_HOST_CIDR} закреплён в /etc/network/interfaces."
    elif systemctl is-active --quiet systemd-networkd 2>/dev/null; then
        mkdir -p /etc/systemd/network
        {
            echo "[Match]"
            echo "Name=${ACTIVE_IFACE}"
            echo
            echo "[Network]"
            echo "DHCP=no"
            echo "Address=${PINNED_HOST_CIDR}"
            [ -n "$PINNED_HOST_GW" ] && echo "Gateway=${PINNED_HOST_GW}"
            for d_ip in ${dns_servers//,/ }; do
                echo "DNS=${d_ip}"
            done
        } > "/etc/systemd/network/10-aegis-static-${ACTIVE_IFACE}.network"
        networkctl reload 2>/dev/null || systemctl restart systemd-networkd || true
        log "Статический IP ${PINNED_HOST_CIDR} закреплён в systemd-networkd."
    fi

    # Гарантируем, что адрес и маршрут по умолчанию активны прямо сейчас в ядре
    if ! ip -4 -o addr show dev "$ACTIVE_IFACE" | grep -qF "${PINNED_HOST_IP}/"; then
        ip addr add "$PINNED_HOST_CIDR" dev "$ACTIVE_IFACE" 2>/dev/null || true
    fi
    if [ -n "$PINNED_HOST_GW" ] && ! ip -4 route show default | grep -q .; then
        if [ "$onlink_flag" = "true" ]; then
            ip route replace default via "$PINNED_HOST_GW" dev "$ACTIVE_IFACE" onlink 2>/dev/null || true
        else
            ip route replace default via "$PINNED_HOST_GW" dev "$ACTIVE_IFACE" 2>/dev/null || true
        fi
    fi
}

# Задаётся в generate_env_file, читается шагом 8. Значение по умолчанию нужно
# для случая, когда .env уже есть и вопросы не задавались вовсе.
LVM_POOL_GB=""

normalize_env_storage_classes() {
    local env_file="${PROJECT_DIR}/.env"
    [ -f "$env_file" ] || return 0
    if grep -qiE '^STORAGE_CLASS=(openebs-lvm|.*lvm.*|.*vg-.*)$' "$env_file" 2>/dev/null; then
        log "В .env обнаружен LVM в STORAGE_CLASS — перевожу системные диски ВМ и БД на local-path (LVM используется только для подключаемых сетевых дисков)."
        sed -i 's/^STORAGE_CLASS=.*/STORAGE_CLASS=local-path/' "$env_file"
    elif ! grep -qE '^STORAGE_CLASS=' "$env_file" 2>/dev/null; then
        echo "STORAGE_CLASS=local-path" >> "$env_file"
    fi
    if ! grep -qE '^NETWORK_STORAGE_CLASS=' "$env_file" 2>/dev/null; then
        echo "NETWORK_STORAGE_CLASS=openebs-lvm" >> "$env_file"
    fi
}

validate_timeweb_token() {
    local tok="$1"
    curl -sS -o /dev/null -w "%{http_code}" \
        --connect-timeout 8 --max-time 15 \
        -H "Authorization: Bearer ${tok}" \
        -H "Content-Type: application/json" \
        "https://api.timeweb.cloud/api/v1/domains?limit=1" 2>/dev/null || echo "000"
}

prompt_validated_timeweb_token() {
    local current_tok="$1"
    local tok code retry_choice
    tok=$(printf '%s' "$current_tok" | tr -d '[:space:]')
    while true; do
        if [ -z "$tok" ]; then
            echo ""
            return
        fi
        code=$(validate_timeweb_token "$tok")
        if [ "$code" = "200" ]; then
            log "API-токен Timeweb Cloud успешно проверен (HTTP 200)." >&2
            echo "$tok"
            return
        elif [ "$code" = "401" ] || [ "$code" = "403" ]; then
            warn "API Timeweb Cloud отклонил токен (HTTP ${code})!" >&2
            if [ "$AUTO_YES" = true ]; then
                warn "Пропускаю невалидный токен Timeweb в неинтерактивном режиме." >&2
                echo ""
                return
            fi
            if [ "$USE_WHIPTAIL" = true ]; then
                if whiptail --title "$WT_TITLE" --yesno \
                    "API Timeweb Cloud отклонил введённый токен (HTTP ${code}).\n\nВозможные причины: строка обрезалась при вставке в консоль Hyper-V, токен истёк или имеет ограничение по IP.\n\nВвести другой токен сейчас?\n(Нет — пропустить и задать позже через браузер в веб-панели)" \
                    15 74 3>&1 1>&2 2>&3; then
                    tok=$(ask_value "Введите новый API-токен Timeweb Cloud (пусто — пропустить)" "")
                    tok=$(printf '%s' "$tok" | tr -d '[:space:]')
                    continue
                else
                    echo ""
                    return
                fi
            else
                read -rp "Ввести другой токен Timeweb сейчас? [Y/n — пропустить и задать в веб-панели]: " retry_choice
                case "$retry_choice" in
                    [nN]*) echo ""; return ;;
                    *)
                        read -rp "Новый API-токен Timeweb Cloud (Enter — пропустить): " tok
                        tok=$(printf '%s' "$tok" | tr -d '[:space:]')
                        continue
                        ;;
                esac
            fi
        else
            warn "Не удалось проверить токен Timeweb онлайн (код ответа: ${code}) — сохраняю как есть." >&2
            echo "$tok"
            return
        fi
    done
}

verify_existing_env_dns_token() {
    local env_file="${PROJECT_DIR}/.env"
    [ -f "$env_file" ] || return 0
    local existing_tw new_tw code
    existing_tw=$(grep -E '^TIMEWEB_DNS_API_TOKEN=' "$env_file" 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d '[:space:]')
    [ -n "$existing_tw" ] || return 0
    log "Проверка TIMEWEB_DNS_API_TOKEN из существующего .env..."
    code=$(validate_timeweb_token "$existing_tw")
    if [ "$code" = "200" ]; then
        log "Токен Timeweb Cloud в .env валиден (HTTP 200)."
    elif [ "$code" = "401" ] || [ "$code" = "403" ]; then
        warn "Токен Timeweb Cloud в .env отклонён API (HTTP ${code})."
        new_tw=$(prompt_validated_timeweb_token "$existing_tw")
        if [ -n "$new_tw" ]; then
            sed -i -E "s|^#?[[:space:]]*TIMEWEB_DNS_API_TOKEN=.*|TIMEWEB_DNS_API_TOKEN=${new_tw}|" "$env_file"
            log "TIMEWEB_DNS_API_TOKEN в .env обновлён."
        else
            sed -i -E "s|^TIMEWEB_DNS_API_TOKEN=.*|# TIMEWEB_DNS_API_TOKEN=  — очищен (отклонён API), задайте в веб-панели|" "$env_file"
            warn "Невалидный TIMEWEB_DNS_API_TOKEN закомментирован в .env — задайте новый в веб-панели."
        fi
    fi
}

generate_env_file() {
    local env_file="${PROJECT_DIR}/.env"

    if [ -f "$env_file" ]; then
        log "Файл .env уже существует."
        if [ "$AUTO_YES" = true ]; then
            log "Режим --yes: использую существующий .env без изменений."
            normalize_env_storage_classes
            return
        fi
        if [ "$USE_WHIPTAIL" = true ]; then
            if whiptail --title "$WT_TITLE" --yesno \
                "Найден существующий .env.\n\nОставить его без изменений и не спрашивать пароли заново?" \
                10 70; then
                log "Использую существующий .env."
                normalize_env_storage_classes
                verify_existing_env_dns_token
                return
            fi
        else
            local keep
            read -rp "Оставить его как есть, не спрашивая пароли заново? [Y/n]: " keep
            case "$keep" in
                [nN]*) ;;
                *) log "Использую существующий .env."; normalize_env_storage_classes; verify_existing_env_dns_token; return ;;
            esac
        fi
    fi

    if [ "$USE_WHIPTAIL" != true ]; then
        echo
        echo -e "${CYAN}=========================================================="
        echo " Настройка паролей (.env)"
        echo " Для каждого пункта можно просто нажать Enter — тогда будет"
        echo " использовано надёжное случайно сгенерированное значение."
        echo -e "==========================================================${NC}"
        echo
    fi

    local postgres_password admin_token aegis_secret_key rabbitmq_user rabbitmq_pass \
          minio_user minio_password mariadb_password storage_class detected_ip host_ip \
          acme_email registry_port panel_domain mail_domain storage_domain rabbitmq_domain \
          timeweb_token

    postgres_password=$(ask_secret "Пароль системной базы данных PostgreSQL")
    admin_token=$(ask_secret "Токен администратора API (это же будет пароль входа в панель под admin)")
    aegis_secret_key=$(ask_secret "Ключ шифрования секретов (AEGIS_SECRET_KEY). ВАЖНО: менять после первого запуска НЕЛЬЗЯ — старые секреты перестанут расшифровываться.")
    rabbitmq_user=$(ask_value "Логин очереди RabbitMQ" "aegis")
    rabbitmq_pass=$(ask_secret "Пароль очереди RabbitMQ")
    minio_user=$(ask_value "Логин объектного хранилища MinIO" "minioadmin")
    minio_password=$(ask_secret "Пароль объектного хранилища MinIO")
    mariadb_password=$(ask_secret "Пароль root служебной MariaDB")
    # Системные диски ВМ и приватные БД размещаются на local-path (или nfs-storage
    # в кластере), а пул OpenEBS LVM используется только для подключаемых сетевых
    # дисков (NETWORK_STORAGE_CLASS=openebs-lvm).
    storage_class=$(ask_value "Класс хранения системных дисков ВМ и БД (local-path — локальный диск хоста; nfs-storage — только для отказоустойчивого кластера)" "local-path")
    case "${storage_class,,}" in
        ""|*lvm*|*vg-*) storage_class="local-path" ;;
    esac
    # Пул LVM — файл-образ, из которого нарезаются подключаемые сетевые диски.
    LVM_POOL_GB=$(ask_value "Размер пула LVM под подключаемые сетевые диски, ГБ (файл-образ разреженный: место занимается по мере записи)" "$(default_lvm_pool_gb)")
    registry_port=$(ask_value "Порт приватного реестра образов" "5000")

    detected_ip=$(detect_host_ip)
    host_ip=$(ask_value "Определён адрес сервера: ${detected_ip:-не удалось определить}. Если сервер за NAT и внешний ('белый') IP отличается — введите его, иначе оставьте пустым" "")

    acme_email=$(ask_value "E-mail для уведомлений Let's Encrypt о своих доменах (можно оставить пустым и задать позже)" "")

    if [ "$USE_WHIPTAIL" = true ]; then
        whiptail --title "$WT_TITLE" --msgbox \
"Можно сразу привязать домены к панели, почте (Roundcube) и консоли хранилища (MinIO) — открывать их как https://ваш-домен, без порта и IP.\n\nЕсли этот сервер стоит за приватным/локальным IP (частый случай для домашнего сервера) — обычный сертификат Let's Encrypt не выпустится, вместо него используется DNS-подтверждение через API Timeweb Cloud (Настройки -> API-ключи).\n\nЛюбой пункт можно пропустить (Enter) — соответствующий сервис останется доступен по IP и порту, всё это можно добавить и позже: sudo bash scripts/add-domain.sh." \
            19 76
    else
        echo
        echo -e "${CYAN}Можно сразу привязать домены к панели, почте (Roundcube) и консоли${NC}"
        echo -e "${CYAN}хранилища (MinIO) — открывать их как https://ваш-домен, без порта.${NC}"
        echo -e "${CYAN}Если сервер за приватным/локальным IP — обычный сертификат Let's Encrypt${NC}"
        echo -e "${CYAN}не выпустится, нужен API-токен Timeweb Cloud (Настройки -> API-ключи) для${NC}"
        echo -e "${CYAN}подтверждения через DNS.${NC}"
        echo -e "${CYAN}Любой пункт можно пропустить (Enter) — сервис останется доступен по IP,${NC}"
        echo -e "${CYAN}всё это можно добавить и позже: sudo bash scripts/add-domain.sh.${NC}"
    fi
    panel_domain=$(ask_value "Домен для панели управления" "")
    mail_domain=$(ask_value "Домен для почты/вебмейла (Roundcube)" "")
    storage_domain=$(ask_value "Домен для консоли хранилища (MinIO)" "")
    rabbitmq_domain=$(ask_value "Домен для консоли очереди (RabbitMQ)" "")

    # Токен DNS спрашиваем, только если домен вообще задан: без домена он ни
    # на что не влияет.
    timeweb_token=""
    if [ -n "$panel_domain$mail_domain$storage_domain$rabbitmq_domain" ]; then
        timeweb_token=$(ask_value "API-токен Timeweb Cloud (Настройки -> API-ключи; можно оставить пустым и задать в веб-панели позже)" "")
        if [ -n "$timeweb_token" ]; then
            timeweb_token=$(prompt_validated_timeweb_token "$timeweb_token")
        fi
    fi


    {
        echo "# Сгенерировано install.sh $(date +'%Y-%m-%d %H:%M:%S')"
        echo
        echo "POSTGRES_DB=aegis"
        echo "POSTGRES_USER=postgres"
        echo "POSTGRES_PASSWORD=${postgres_password}"
        echo
        echo "ADMIN_TOKEN=${admin_token}"
        echo "AEGIS_SECRET_KEY=${aegis_secret_key}"
        echo
        echo "DATABASE_URL=postgresql+asyncpg://postgres:${postgres_password}@127.0.0.1:5432/aegis"
        echo "DB_CONN_STR=postgresql://postgres:${postgres_password}@127.0.0.1:5432/aegis?sslmode=disable"
        echo
        echo "RABBITMQ_USER=${rabbitmq_user}"
        echo "RABBITMQ_PASS=${rabbitmq_pass}"
        echo "RABBITMQ_URL=amqp://${rabbitmq_user}:${rabbitmq_pass}@localhost:5672/"
        echo
        echo "MINIO_ROOT_USER=${minio_user}"
        echo "MINIO_ROOT_PASSWORD=${minio_password}"
        echo
        echo "MARIADB_ROOT_PASSWORD=${mariadb_password}"
        echo
        echo "STORAGE_CLASS=${storage_class}"
        echo "NETWORK_STORAGE_CLASS=openebs-lvm"
        echo "REGISTRY_PORT=${registry_port}"
        if [ -n "$host_ip" ]; then
            echo "AEGIS_HOST_IP=${host_ip}"
        else
            echo "# AEGIS_HOST_IP=  — не задан, определяется автоматически"
        fi
        if [ -n "$acme_email" ]; then
            echo "ACME_EMAIL=${acme_email}"
        else
            echo "# ACME_EMAIL=  — не задан, уведомления Let's Encrypt отключены"
        fi
        echo
        if [ -n "$panel_domain" ]; then
            echo "PANEL_DOMAIN=${panel_domain}"
        else
            echo "# PANEL_DOMAIN=  — не задан, панель доступна только по IP:8443"
        fi
        if [ -n "$mail_domain" ]; then
            echo "MAIL_DOMAIN=${mail_domain}"
        else
            echo "# MAIL_DOMAIN=  — не задан, почта (Roundcube) доступна только по IP:8082"
        fi
        if [ -n "$storage_domain" ]; then
            echo "STORAGE_DOMAIN=${storage_domain}"
        else
            echo "# STORAGE_DOMAIN=  — не задан, консоль MinIO доступна только по IP:9001"
        fi
        if [ -n "$rabbitmq_domain" ]; then
            echo "RABBITMQ_DOMAIN=${rabbitmq_domain}"
        else
            echo "# RABBITMQ_DOMAIN=  — не задан, консоль RabbitMQ только через SSH-туннель"
        fi
        if [ -n "$timeweb_token" ]; then
            echo "TIMEWEB_DNS_API_TOKEN=${timeweb_token}"
        else
            echo "# TIMEWEB_DNS_API_TOKEN=  — нужен, только если DNS доменов выше у Timeweb"
        fi
        if [ -n "$panel_domain$mail_domain$storage_domain$rabbitmq_domain" ] && [ -z "$timeweb_token" ]; then
            echo "# ВАЖНО: домен указан, но токен DNS-провайдера не введён — впишите его в"
            echo "# строку выше, иначе сертификаты не выпустятся и панель не заведёт DNS-записи сама."
        fi
    } > "$env_file"

    chmod 600 "$env_file"
    log ".env создан (права 600)."

    if [ -n "$panel_domain$mail_domain$storage_domain$rabbitmq_domain" ] && [ -z "$timeweb_token" ]; then
        warn "Домен(ы) указаны, но токен DNS не введён — сертификаты НЕ выпустятся, пока вы"
        warn "не допишете в .env строку TIMEWEB_DNS_API_TOKEN=<токен>"
        warn "и не перезапустите: docker compose up -d --build backend worker"
        warn "До этого сервисы как обычно доступны по IP и портам."
    fi
}

step "Постоянная фиксация статического IP-адреса сервера"
lock_host_static_ip
if [ "$LOCK_IP_ONLY" = true ]; then
    write_aegis_network_setup_script "/usr/local/bin/aegis-network-setup.sh" "/etc/aegis/static-ip.conf"
    if [ -s /etc/systemd/system/k3s.service ]; then
        ensure_k3s_ip_pin "/etc/rancher/k3s/config.yaml" "$PINNED_HOST_IP" "false"
    fi
    if [ -f /etc/systemd/system/aegis-network.service ]; then
        systemctl daemon-reload
        systemctl enable aegis-network.service || true
        systemctl restart aegis-network.service || true
    fi
    echo
    echo -e "${GREEN}=========================================================="
    echo " Статический IP сервера навсегда зафиксирован!"
    echo -e "==========================================================${NC}"
    echo " Интерфейс:  ${ACTIVE_IFACE}"
    echo " Адрес:      ${PINNED_HOST_CIDR}"
    echo " Шлюз:       ${PINNED_HOST_GW:-не задан}"
    echo -e "${GREEN}==========================================================${NC}"
    exit 0
fi

step "Настройка паролей и переменных окружения"
generate_env_file
if [ "$USE_WHIPTAIL" = true ]; then
    whiptail --title "$WT_TITLE" --msgbox \
"Готово! Дальше установка пойдёт без вопросов — K3s, KubeVirt, сеть и панель управления. Это займёт 10-15 минут, прогресс будет виден в терминале." \
        11 70
fi

# ============================== 3. K3s ==============================

step "Установка K3s (Kubernetes)"
# Фиксированная версия обходит недоступный update.k3s.io. Все сетевые
# операции выполняем сами, чтобы внутренний curl установщика не зависал.
install_k3s() (
    set -e
    local version="${INSTALL_K3S_VERSION:-v1.36.5+k3s1}"
    local arch binary release_url temp_dir expected_sha mirror_url binary_valid
    local rancher_url sourceforge_url
    local -a download_urls
    [[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+\+k3s[0-9]+$ ]] || error "Некорректная версия K3s: $version"
    arch=$(uname -m)
    case "$arch" in
        x86_64|amd64) arch=amd64; binary=k3s ;;
        aarch64|arm64) arch=arm64; binary=k3s-arm64 ;;
        *) error "Архитектура K3s не поддерживается: $arch" ;;
    esac
    temp_dir=$(mktemp -d)
    trap 'rm -rf "$temp_dir"' EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    release_url="https://github.com/k3s-io/k3s/releases/download/${version/+/%2B}"
    rancher_url="https://rancher-mirror.rancher.cn/k3s/${version/+/-}"
    sourceforge_url="https://downloads.sourceforge.net/project/k3s.mirror/${version/+/%2B}"
    case "${AEGIS_K3S_MIRROR:-auto}" in
        auto|github) download_urls=("$release_url" "$rancher_url" "$sourceforge_url") ;;
        rancher) download_urls=("$rancher_url" "$sourceforge_url" "$release_url") ;;
        sourceforge) download_urls=("$sourceforge_url" "$rancher_url" "$release_url") ;;
        *) error "AEGIS_K3S_MIRROR: допустимы auto, github, rancher, sourceforge." ;;
    esac

    # SHA-256 взяты из официального релиза. Зеркало не определяет, какому
    # бинарному файлу доверять; для стандартной версии GitHub не нужен.
    case "$version:$arch" in
        v1.36.5+k3s1:amd64) expected_sha="d73847bcd3c5fccef0115b372e2f9a91f3032dc84bbf71518a4617565294d313" ;;
        v1.36.5+k3s1:arm64) expected_sha="135e34cb9e8a1cfae3cb55577789e93501efe7edc080a8b2630458a85b07721e" ;;
        *) expected_sha="${INSTALL_K3S_SHA256:-}" ;;
    esac

    k3s_download() {
        local request_timeout="${4:-300}"
        local total_timeout=$((request_timeout * 2))
        # Большой файл на медленном зеркале может скачиваться 10–20 минут.
        # Общий лимит включает повторы и остаётся не больше 30 минут.
        if [ "$total_timeout" -gt 1800 ]; then
            total_timeout=1800
        fi
        log "Загрузка $1 (ограничение ${total_timeout} секунд, прогресс ниже)..."
        timeout --kill-after=10s "${total_timeout}s" curl -fL \
            --connect-timeout 15 --max-time "$request_timeout" \
            --speed-limit 1024 --speed-time 30 \
            --retry 2 --retry-delay 2 --retry-max-time "$request_timeout" \
            "${@:5}" "$2" -o "$3"
    }

    log "Установка K3s $version (источник: ${AEGIS_K3S_MIRROR:-auto})..."
    if ! k3s_download "установщика K3s" "https://get.k3s.io" "$temp_dir/install.sh" 60; then
        warn "get.k3s.io недоступен, пробую официальный GitHub API..."
        k3s_download "установщика K3s через GitHub API" \
            "https://api.github.com/repos/k3s-io/k3s/contents/install.sh?ref=${version/+/%2B}" \
            "$temp_dir/install.sh" 60 -H 'Accept: application/vnd.github.raw+json' || \
            error "Не удалось загрузить установщик K3s. Проверьте доступ к get.k3s.io и api.github.com."
    fi
    sh -n "$temp_dir/install.sh" || error "Полученный установщик K3s содержит некорректный shell-код."
    if [ -z "$expected_sha" ]; then
        k3s_download "контрольной суммы K3s" "$release_url/sha256sum-${arch}.txt" "$temp_dir/sha256sum.txt" 60 || \
            error "Не удалось скачать контрольную сумму нестандартной версии K3s. Задайте INSTALL_K3S_SHA256 из официального релиза."
        expected_sha=$(awk -v binary="$binary" '$2 == binary || $2 == "*" binary {print $1; exit}' "$temp_dir/sha256sum.txt")
    fi
    [[ "$expected_sha" =~ ^[[:xdigit:]]{64}$ ]] || error "В релизе K3s отсутствует корректная контрольная сумма $binary."
    binary_valid=false
    for mirror_url in "${download_urls[@]}"; do
        log "Источник бинарного файла K3s: $mirror_url"
        if ! k3s_download "бинарного файла K3s" "$mirror_url/$binary" "$temp_dir/$binary" 1800; then
            warn "Источник недоступен, пробую следующий..."
            continue
        fi
        if printf '%s  %s\n' "$expected_sha" "$temp_dir/$binary" | sha256sum --check; then
            binary_valid=true
            break
        fi
        warn "SHA-256 файла из $mirror_url не совпал с официальным; пробую следующий источник."
    done
    [ "$binary_valid" = true ] || error "Не удалось скачать проверенный K3s ни с GitHub, ни с зеркал Rancher/SourceForge."
    chmod 755 "$temp_dir/$binary"
    timeout --kill-after=5s 15s "$temp_dir/$binary" --version || error "Загруженный K3s не запускается."
    install -m 755 "$temp_dir/$binary" /usr/local/bin/k3s
    INSTALL_K3S_VERSION="$version" INSTALL_K3S_SKIP_DOWNLOAD=true \
        INSTALL_K3S_EXEC="--disable traefik --disable servicelb" \
        timeout --kill-after=10s 180s sh "$temp_dir/install.sh" || error "Не удалось настроить или запустить K3s. Проверьте: journalctl -u k3s -n 100 --no-pager"
)

if ! command -v k3s &> /dev/null || [ ! -s /etc/systemd/system/k3s.service ] || [ ! -s /etc/rancher/k3s/k3s.yaml ]; then
    ensure_k3s_ip_pin "/etc/rancher/k3s/config.yaml" "$PINNED_HOST_IP" "true"
    install_k3s
    log "K3s установлен."
else
    ensure_k3s_ip_pin "/etc/rancher/k3s/config.yaml" "$PINNED_HOST_IP" "false"
    log "K3s уже установлен."
    timeout --kill-after=10s 180s systemctl enable --now k3s || error "Не удалось запустить K3s. Проверьте: journalctl -u k3s -n 100 --no-pager"
fi

log "Настройка доступа к Kubernetes API (kubeconfig)..."
mkdir -p /root/.kube
cp /etc/rancher/k3s/k3s.yaml /root/.kube/config
chmod 600 /root/.kube/config
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml

if [ -n "$SUDO_USER" ] && [ "$SUDO_USER" != "root" ]; then
    SUDO_HOME=$(getent passwd "$SUDO_USER" | cut -d: -f6)
    if [ -d "$SUDO_HOME" ]; then
        mkdir -p "$SUDO_HOME/.kube"
        cp /etc/rancher/k3s/k3s.yaml "$SUDO_HOME/.kube/config"
        chown -R "$SUDO_USER:$SUDO_USER" "$SUDO_HOME/.kube"
        chmod 600 "$SUDO_HOME/.kube/config"
    fi
fi

log "Ожидание регистрации ноды Kubernetes (до 3 минут)..."
NODE_DEADLINE=$((SECONDS + 180))
until kubectl get nodes --request-timeout=10s -o name 2>/dev/null | grep -q '^node/'; do
    if [ "$SECONDS" -ge "$NODE_DEADLINE" ]; then
        error "K3s не зарегистрировал ноду за 3 минуты. Проверьте: journalctl -u k3s -n 100 --no-pager"
    fi
    sleep 3
done
log "Ожидание состояния Ready ноды Kubernetes (до 3 минут)..."
timeout --kill-after=10s 190s kubectl wait --for=condition=Ready node --all \
    --timeout=180s --request-timeout=10s || error "Нода K3s не перешла в Ready. Проверьте: kubectl get nodes; journalctl -u k3s -n 100 --no-pager"
log "Kubernetes нода готова."

# ============================== 4. Multus CNI ==============================

step "Установка Multus CNI"
CNI_CONF_DIR="/var/lib/rancher/k3s/agent/etc/cni/net.d"
CNI_BIN_DIR="/var/lib/rancher/k3s/data/cni"
[ -d "$CNI_BIN_DIR" ] || CNI_BIN_DIR="/var/lib/rancher/k3s/data/current/bin"

ensure_cni_plugins() {
    local cni_dir="$1" bundled_dir="$2" plugin source_dir
    local -a package_dirs=("${@:3}")
    [ "${#package_dirs[@]}" -gt 0 ] || package_dirs=(/usr/lib/cni /usr/libexec/cni /opt/cni/bin)
    local need_package=false
    mkdir -p "$cni_dir"
    for plugin in bridge host-local loopback portmap; do
        [ -x "$cni_dir/$plugin" ] && continue
        if [ -x "$bundled_dir/$plugin" ]; then
            ln -sf "$bundled_dir/$plugin" "$cni_dir/$plugin"
        else
            need_package=true
        fi
    done
    if [ "$need_package" = true ]; then
        log "Часть CNI-плагинов отсутствует в K3s; устанавливаю пакет Ubuntu..."
        apt-get install -y containernetworking-plugins || error "Не удалось установить CNI-плагины из Ubuntu."
        for plugin in bridge host-local loopback portmap; do
            [ -x "$cni_dir/$plugin" ] && continue
            for source_dir in "${package_dirs[@]}"; do
                if [ -x "$source_dir/$plugin" ]; then
                    install -m 755 "$source_dir/$plugin" "$cni_dir/$plugin"
                    break
                fi
            done
        done
    fi
    for plugin in bridge host-local loopback portmap; do
        [ -x "$cni_dir/$plugin" ] || error "CNI-плагин $plugin не найден в $cni_dir."
    done
}
log "Проверка CNI-плагинов из установленного K3s..."
ensure_cni_plugins "$CNI_BIN_DIR" /var/lib/rancher/k3s/data/current/bin
log "CNI-плагины готовы."

MANIFEST_DIR="${PROJECT_DIR}/manifests/installer"
log "Проверка локальных манифестов Kubernetes..."
(cd "$MANIFEST_DIR" && sha256sum --check --quiet SHA256SUMS) || error "Манифесты отсутствуют или повреждены. Обновите репозиторий через git pull."
KUBEVIRT_VERSION=$(jq -er '.kubevirt_version' "$MANIFEST_DIR/sources.json")
CDI_VERSION=$(jq -er '.cdi_version' "$MANIFEST_DIR/sources.json")
MULTUS_IMAGE=$(jq -er '.multus_image' "$MANIFEST_DIR/sources.json")

log "Настройка локального манифеста Multus CNI..."
cat "$MANIFEST_DIR/multus-daemonset-thick.yml" | \
sed "s|/etc/cni/net.d|${CNI_CONF_DIR}|g" | \
sed "s|/opt/cni/bin|${CNI_BIN_DIR}|g" | \
sed "s|mountPath: ${CNI_CONF_DIR}/multus.d|mountPath: /etc/cni/net.d/multus.d|g" | \
sed "s|\"socketDir\": \"/host/run/multus/\"|\"socketDir\": \"/host/run/multus/\", \"binDir\": \"${CNI_BIN_DIR}\"|g" | \
sed "s|path: ${CNI_BIN_DIR}|path: /var/lib/rancher/k3s/data|g" | \
sed "s|mountPath: ${CNI_BIN_DIR}|mountPath: /var/lib/rancher/k3s/data|g" | \
sed "s|mountPath: /host${CNI_BIN_DIR}|mountPath: /host/var/lib/rancher/k3s/data|g" | \
sed "s|ghcr.io/k8snetworkplumbingwg/multus-cni:snapshot-thick|${MULTUS_IMAGE}|g" > /tmp/multus-k3s.yml

[ -s /tmp/multus-k3s.yml ] || error "Созданный манифест Multus CNI пуст. Сбой патчинга."
kubectl apply -f /tmp/multus-k3s.yml
rm -f /tmp/multus-k3s.yml

kubectl patch daemonset kube-multus-ds -n kube-system --type='strategic' \
    -p='{"spec":{"template":{"spec":{"containers":[{"name":"kube-multus","resources":{"limits":{"memory":"500Mi"},"requests":{"memory":"100Mi"}}}]}}}}' || true

log "Ожидание запуска Multus CNI..."
kubectl rollout status daemonset/kube-multus-ds -n kube-system --timeout=120s

# ============================== 5. Мост br-vms ==============================

step "Настройка сети ВМ (мост br-vms, 172.20.0.0/24)"
log "Ожидание готовности CRD NetworkAttachmentDefinition..."
for i in {1..30}; do
    kubectl get crd network-attachment-definitions.k8s.cni.cncf.io &>/dev/null && break
    sleep 5
done

# Три отдельные проверки, а не один общий "если моста нет — создать всё":
# Multus сам создаёт линк с этим именем при первом ADD для NetworkAttachmentDefinition
# типа bridge (IPAM у неё пустой, CNI адрес не назначает). Если это происходит
# раньше — единая проверка "линк уже есть" находила бы мост БЕЗ адреса и
# пропускала бы и адрес, и up. Каждый повторный запуск install.sh чинит это
# независимо от того, кто и когда создал мост.
/sbin/ip link show br-vms &>/dev/null || /sbin/ip link add br-vms type bridge
/sbin/ip addr show dev br-vms | grep -q "172.20.0.1/24" || /sbin/ip addr add 172.20.0.1/24 dev br-vms
/sbin/ip link set br-vms up

sysctl -w net.ipv4.ip_forward=1
echo "net.ipv4.ip_forward=1" > /etc/sysctl.d/99-ip-forward.conf

log "Настройка sysctl для стабильности HDD (защита от зависаний I/O)..."
sysctl -w vm.dirty_background_ratio=5
sysctl -w vm.dirty_ratio=10
cat <<EOF > /etc/sysctl.d/99-aegis-hdd-tuning.conf
vm.dirty_background_ratio=5
vm.dirty_ratio=10
EOF

iptables -t nat -C POSTROUTING -s 172.20.0.0/24 -o "${ACTIVE_IFACE}" -j MASQUERADE &>/dev/null || \
    iptables -t nat -A POSTROUTING -s 172.20.0.0/24 -o "${ACTIVE_IFACE}" -j MASQUERADE
iptables -C FORWARD -i br-vms -j ACCEPT &>/dev/null || \
    iptables -A FORWARD -i br-vms -j ACCEPT
iptables -C FORWARD -o br-vms -m state --state RELATED,ESTABLISHED -j ACCEPT &>/dev/null || \
    iptables -A FORWARD -o br-vms -m state --state RELATED,ESTABLISHED -j ACCEPT

if dpkg -l | grep -q iptables-persistent; then
    netfilter-persistent save
else
    log "Установка iptables-persistent..."
    echo iptables-persistent iptables-persistent/italy select false | debconf-set-selections
    echo iptables-persistent iptables-persistent/sec select false | debconf-set-selections
    DEBIAN_FRONTEND=noninteractive apt-get install -y iptables-persistent
    netfilter-persistent save
fi

log "Установка и настройка DHCP (dnsmasq) на br-vms..."
# Диапазон DHCP намеренно НЕ пересекается со статическим пулом ВМ
# (172.20.0.30-229, см. compute_static_ip в backend/app/api/vms.py) — иначе
# устройство, попросившее адрес по DHCP, могло бы получить тот же IP, что уже
# статически прописан в cloud-init другой ВМ.
# Прописываем port=0 и CONFIG_DIR ДО установки пакета, чтобы dnsmasq не занимал
# 53 порт и не конфликтовал с systemd-resolved на Ubuntu 22.04/24.04.
prepare_dnsmasq_dhcp_config
DEBIAN_FRONTEND=noninteractive apt-get install -y \
    -o Dpkg::Options::="--force-confdef" \
    -o Dpkg::Options::="--force-confold" \
    dnsmasq
prepare_dnsmasq_dhcp_config
systemctl enable dnsmasq
systemctl restart dnsmasq

kubectl wait --for=condition=Established crd/network-attachment-definitions.k8s.cni.cncf.io --timeout=60s || true
cat <<EOF | kubectl apply -f -
apiVersion: "k8s.cni.cncf.io/v1"
kind: NetworkAttachmentDefinition
metadata:
  name: bridge-network
  namespace: default
spec:
  config: '{
      "cniVersion": "0.3.1",
      "name": "bridge-network",
      "type": "bridge",
      "bridge": "br-vms",
      "isGateway": false,
      "ipam": {}
  }'
EOF
log "Сеть ВМ настроена (статические IP через cloud-init на мосту br-vms)."

# ============================== 6. Снапшоты, KubeVirt, CDI ==============================

wait_crd_ready() {
    local crd_name="$1"
    for _ in {1..30}; do
        kubectl get "crd/${crd_name}" &>/dev/null && break
        sleep 2
    done
    kubectl wait --for=condition=Established "crd/${crd_name}" --timeout=90s
}

apply_cr_with_retry() {
    local manifest_file="$1"
    local attempt
    for attempt in 1 2 3 4 5 6; do
        if kubectl apply -f "$manifest_file"; then
            return 0
        fi
        warn "Ожидание регистрации схемы CRD в API-сервере (попытка ${attempt}/6)..."
        rm -rf /root/.kube/cache/discovery /root/.kube/http-cache 2>/dev/null || true
        sleep 3
    done
    kubectl apply -f "$manifest_file"
}

step "Установка KubeVirt, CDI и снапшотов"
log "Установка VolumeSnapshot CRDs..."
kubectl apply -f "$MANIFEST_DIR/snapshot.storage.k8s.io_volumesnapshotclasses.yaml" || true
kubectl apply -f "$MANIFEST_DIR/snapshot.storage.k8s.io_volumesnapshotcontents.yaml" || true
kubectl apply -f "$MANIFEST_DIR/snapshot.storage.k8s.io_volumesnapshots.yaml" || true
wait_crd_ready "volumesnapshotclasses.snapshot.storage.k8s.io" || true
wait_crd_ready "volumesnapshotcontents.snapshot.storage.k8s.io" || true
wait_crd_ready "volumesnapshots.snapshot.storage.k8s.io" || true
kubectl apply -f "$MANIFEST_DIR/rbac-snapshot-controller.yaml" || true
kubectl apply -f "$MANIFEST_DIR/setup-snapshot-controller.yaml" || true

log "Установка KubeVirt ${KUBEVIRT_VERSION}..."
kubectl apply -f "$MANIFEST_DIR/kubevirt-operator.yaml"
log "Ожидание готовности CRD kubevirts.kubevirt.io..."
wait_crd_ready "kubevirts.kubevirt.io"
apply_cr_with_retry "$MANIFEST_DIR/kubevirt-cr.yaml"

if [ "$KVM_SUPPORTED" = false ]; then
    kubectl patch kubevirt kubevirt -n kubevirt --type merge -p '{"spec":{"configuration":{"developerConfiguration":{"useEmulation":true,"featureGates":["HotplugVolumes","DeclarativeHotplugVolumes","WorkloadSnapshots","Snapshot","VMExport"]}}}}'
else
    kubectl patch kubevirt kubevirt -n kubevirt --type=merge -p '{"spec":{"configuration":{"developerConfiguration":{"featureGates":["HotplugVolumes","DeclarativeHotplugVolumes","WorkloadSnapshots","Snapshot","VMExport"]}}}}'
fi

log "Ожидание запуска KubeVirt (может занять пару минут)..."
kubectl rollout status deployment/virt-operator -n kubevirt --timeout=180s
for i in {1..30}; do
    STATUS=$(kubectl get kubevirt kubevirt -n kubevirt -o jsonpath='{.status.phase}' 2>/dev/null || echo "Waiting")
    if [ "$STATUS" = "Deployed" ]; then
        log "KubeVirt развёрнут."
        if [ "$KVM_SUPPORTED" = false ]; then
            kubectl patch kubevirt kubevirt -n kubevirt --type merge -p '{"spec":{"configuration":{"developerConfiguration":{"useEmulation":true}}}}' || true
        fi
        break
    fi
    log "Статус KubeVirt: $STATUS..."
    sleep 10
done

log "Установка CDI ${CDI_VERSION}..."
kubectl apply -f "$MANIFEST_DIR/cdi-operator.yaml"
log "Ожидание готовности CRD cdis.cdi.kubevirt.io..."
wait_crd_ready "cdis.cdi.kubevirt.io"
apply_cr_with_retry "$MANIFEST_DIR/cdi-cr.yaml"

log "Ожидание готовности CDI..."
kubectl rollout status deployment/cdi-operator -n cdi --timeout=120s
for i in {1..30}; do
    STATUS=$(kubectl get cdi cdi -n cdi -o jsonpath='{.status.phase}' 2>/dev/null || echo "Waiting")
    if [ "$STATUS" = "Deployed" ]; then
        log "CDI развёрнут."
        break
    fi
    log "Статус CDI: $STATUS..."
    sleep 10
done
for _ in {1..15}; do
    kubectl get storageprofile local-path &>/dev/null && break
    sleep 2
done
kubectl patch cdi cdi --type=merge --patch '{"spec": {"config": {"scratchSpaceStorageClass": "local-path"}}}' || true
kubectl patch storageprofile local-path --type=merge -p '{"spec": {"claimPropertySets": [{"accessModes": ["ReadWriteOnce"], "volumeMode": "Filesystem"}]}}' || true
kubectl patch storageclass local-path -p '{"allowVolumeExpansion": true}' || true

# Панель управляет KubeVirt через Kubernetes API. virtctl для работы панели
# не нужен и при необходимости устанавливается администратором отдельно.

# ============================== 7. Helm + Prometheus ==============================

step "Установка Helm и Prometheus (сбор метрик ВМ)"
if ! command -v helm &> /dev/null; then
    install_helm() (
        set -e
        local arch digest temp_dir
        arch=$(uname -m)
        case "$arch" in
            x86_64|amd64) arch=amd64; digest="dbb4c8fc8e19d159d1a63dda8db655f9ffa4aac1b9a6b188b34a40957119b286" ;;
            aarch64|arm64) arch=arm64; digest="bfb14953295d5324d47ab55f3dfba6da28d46c848978c8fbf412d4271bdc29f1" ;;
            *) error "Архитектура Helm не поддерживается: $arch" ;;
        esac
        temp_dir=$(mktemp -d)
        trap 'rm -rf "$temp_dir"' EXIT
        trap 'exit 130' INT
        trap 'exit 143' TERM
        log "Загрузка Helm v3.20.0 с get.helm.sh (до 30 минут)..."
        timeout --kill-after=10s 1800s curl -fL --connect-timeout 15 --max-time 1800 \
            --speed-limit 1024 --speed-time 30 --retry 2 --retry-delay 2 --retry-max-time 1800 \
            "https://get.helm.sh/helm-v3.20.0-linux-${arch}.tar.gz" -o "$temp_dir/helm.tar.gz" || error "Не удалось скачать Helm с get.helm.sh."
        printf '%s  %s\n' "$digest" "$temp_dir/helm.tar.gz" | sha256sum --check || error "Проверка SHA-256 Helm не пройдена."
        tar -xzf "$temp_dir/helm.tar.gz" -C "$temp_dir" "linux-${arch}/helm"
        install -m 755 "$temp_dir/linux-${arch}/helm" /usr/local/bin/helm
    )
    install_helm
    log "Helm установлен."
else
    log "Helm уже установлен."
fi

timeout --kill-after=10s 180s helm repo add prometheus-community https://prometheus-community.github.io/helm-charts || true
timeout --kill-after=10s 180s helm repo update || error "Не удалось обновить Helm-репозитории. Проверьте доступ сервера к адресам репозиториев."
kubectl create namespace prometheus || true
if ! helm status prometheus -n prometheus &>/dev/null; then
    timeout --kill-after=10s 600s helm install prometheus prometheus-community/kube-prometheus-stack -n prometheus \
      --set grafana.enabled=false \
      --set prometheus.prometheusSpec.serviceMonitorSelectorNilUsesHelmValues=false || true
fi
log "Prometheus развёрнут в namespace prometheus."

# ============================== 8. LVM-хранилище ==============================

step "Настройка блочного хранилища LVM (подключаемые сетевые диски)"
normalize_env_storage_classes
STORAGE_CLASS=$(grep -E '^STORAGE_CLASS=' "${PROJECT_DIR}/.env" 2>/dev/null | tail -n1 | cut -d= -f2-)
NETWORK_STORAGE_CLASS=$(grep -E '^NETWORK_STORAGE_CLASS=' "${PROJECT_DIR}/.env" 2>/dev/null | tail -n1 | cut -d= -f2-)
[ -z "$NETWORK_STORAGE_CLASS" ] && NETWORK_STORAGE_CLASS="openebs-lvm"
[ -z "$LVM_POOL_GB" ] && LVM_POOL_GB=$(default_lvm_pool_gb)
if [ ! -e /var/lib/aegis/lvm-storage.img ] && [[ "$LVM_POOL_GB" =~ ^[0-9]+$ ]]; then
    CURRENT_FREE_GB=$(df -BG --output=avail /var/lib 2>/dev/null | tail -n1 | tr -dc '0-9')
    if [ -n "$CURRENT_FREE_GB" ]; then
        CURRENT_MAX_LVM_GB=$(( CURRENT_FREE_GB * 80 / 100 ))
        if [ "$LVM_POOL_GB" -gt "$CURRENT_MAX_LVM_GB" ] && [ "$CURRENT_MAX_LVM_GB" -ge 10 ]; then
            warn "После загрузки образов K3s/KubeVirt свободное место в /var/lib уменьшилось — корректирую размер LVM-пула с ${LVM_POOL_GB} до ${CURRENT_MAX_LVM_GB} ГБ."
            LVM_POOL_GB="$CURRENT_MAX_LVM_GB"
        fi
    fi
fi
log "Пул LVM для сетевых дисков: ${LVM_POOL_GB} ГБ (${NETWORK_STORAGE_CLASS}), системные диски ВМ и БД: ${STORAGE_CLASS:-local-path}"
EXPECTED_LVM_CHART_VERSION="${OPEN_EBS_LVM_CHART_VERSION:-1.9.0}"
LVM_SETUP_OK=false
if [ -f "${PROJECT_DIR}/scripts/install-openebs-lvm.sh" ]; then
    if AEGIS_LVM_POOL_GB="${LVM_POOL_GB}" \
       OPEN_EBS_LVM_CHART_VERSION="${EXPECTED_LVM_CHART_VERSION}" \
       bash "${PROJECT_DIR}/scripts/install-openebs-lvm.sh"; then
        LVM_SETUP_OK=true
    else
        warn "Настройка LVM завершилась с ошибкой."
    fi
else
    warn "scripts/install-openebs-lvm.sh не найден."
fi

# Проверяем весь результат, а не только наличие объектов. При upgrade старые
# StorageClass/VolumeSnapshotClass остаются в кластере даже после неудачного
# Helm upgrade и раньше маскировали ошибку.
if [ "$NETWORK_STORAGE_CLASS" = "openebs-lvm" ]; then
    if ! kubectl get storageclass openebs-lvm >/dev/null 2>&1; then
        warn "Класс хранения openebs-lvm в кластере не появился — подключаемые сетевые диски будут недоступны до исправления."
        warn "Системные диски ВМ и БД работают через STORAGE_CLASS=local-path."
        warn "Починить сетевые диски: sudo bash scripts/install-openebs-lvm.sh"
        sed -i 's/^STORAGE_CLASS=.*/STORAGE_CLASS=local-path/' "${PROJECT_DIR}/.env"
        STORAGE_CLASS="local-path"
    elif [ "$(kubectl get storageclass openebs-lvm -o jsonpath='{.parameters.thinProvision}' 2>/dev/null)" != "yes" ]; then
        error "StorageClass openebs-lvm остался thick: требуется thinProvision. Удалите старое хранилище по docs/LVM_RESET.md и повторите установку."
    else
        LVM_VERIFY_OK=true
        CURRENT_SC=$(kubectl get storageclass openebs-lvm \
            -o jsonpath='{.provisioner}|{.volumeBindingMode}|{.parameters.storage}|{.parameters.volgroup}|{.parameters.thinProvision}' \
            2>/dev/null || true)
        [ "$CURRENT_SC" = 'local.csi.openebs.io|WaitForFirstConsumer|lvm|vg-aegis|yes' ] \
            || LVM_VERIFY_OK=false

        CURRENT_VSC=$(kubectl get volumesnapshotclass openebs-lvm-snapshot \
            -o jsonpath='{.driver}|{.deletionPolicy}' 2>/dev/null || true)
        [ "$CURRENT_VSC" = 'local.csi.openebs.io|Delete' ] || LVM_VERIFY_OK=false

        HELM_RELEASE=$(helm list -n openebs-lvm --all --filter '^openebs-lvm$' \
            -o json 2>/dev/null | jq -r '.[0] | (.status + "|" + .chart)' 2>/dev/null || true)
        [ "$HELM_RELEASE" = "deployed|lvm-localpv-${EXPECTED_LVM_CHART_VERSION}" ] \
            || LVM_VERIFY_OK=false

        kubectl rollout status deployment -l release=openebs-lvm -n openebs-lvm --timeout=30s >/dev/null 2>&1 \
            || LVM_VERIFY_OK=false
        kubectl rollout status daemonset -l release=openebs-lvm -n openebs-lvm --timeout=30s >/dev/null 2>&1 \
            || LVM_VERIFY_OK=false
        kubectl wait --for=condition=Ready pod --all -n openebs-lvm --timeout=30s >/dev/null 2>&1 \
            || LVM_VERIFY_OK=false
        systemctl is-active --quiet aegis-lvm-loop.service || LVM_VERIFY_OK=false
        systemctl is-active --quiet aegis-lvm-thin-monitor.timer || LVM_VERIFY_OK=false
        [ -f /etc/lvm/profile/aegis-thinpool.profile ] || LVM_VERIFY_OK=false

        if [ "$LVM_SETUP_OK" != true ] || [ "$LVM_VERIFY_OK" != true ]; then
            error "OpenEBS LVM не прошёл полную проверку после установки/обновления. Исправьте ошибку выше и повторите: sudo bash scripts/install-openebs-lvm.sh"
        fi
        log "OpenEBS LVM ${EXPECTED_LVM_CHART_VERSION}, thin StorageClass и точный класс снимков готовы."
    fi
fi

# ============================== 9. Fail2Ban ==============================

step "Настройка Fail2Ban"
touch /var/log/auth.log 2>/dev/null || true
JAIL_LOCAL="/etc/fail2ban/jail.local"
cat <<EOT > "$JAIL_LOCAL"
[DEFAULT]
bantime = 1h
findtime = 10m
maxretry = 5
destemail = root@localhost
sender = root@localhost
action = %(action_mwl)s

[sshd]
enabled = true
port = ssh
filter = sshd
logpath = /var/log/auth.log
maxretry = 5
bantime = 1d
EOT
systemctl restart fail2ban || true
systemctl enable fail2ban || true
log "Fail2Ban настроен и запущен."

# ============================== 11. Автозапуск ==============================

step "Регистрация автозапуска (systemd)"

write_aegis_network_setup_script "/usr/local/bin/aegis-network-setup.sh" "/etc/aegis/static-ip.conf"

cat <<EOF > /etc/systemd/system/aegis-network.service
[Unit]
Description=Aegis VM Network Bridge Setup
Before=k3s.service docker.service dnsmasq.service
After=network.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/bin/aegis-network-setup.sh

[Install]
WantedBy=multi-user.target
EOF

# Requires только на docker: без него docker compose действительно не выполнить.
# k3s и мост — Wants: панель обязана подниматься, даже если кластер сломан, —
# именно через неё смотрят логи и разбираются, почему он сломан. С Requires=
# любой сбой k3s тихо оставлял сервер вообще без веб-интерфейса.
#
# ExecStop намеренно нет. Раньше здесь был `docker compose down`: systemd
# выполнял его при каждом выключении, УДАЛЯЯ контейнеры. У всех сервисов в
# docker-compose.yml стоит restart: unless-stopped — Docker сам поднимает при
# старте демона те контейнеры, что работали на момент остановки, но удалённые
# восстанавливать нечему. То есть ExecStop своими руками убирал независимый
# путь восстановления, и запуск после перезагрузки держался ровно на одном
# этом юните: не сработал он — панели нет. Без ExecStop путей два.
# Остановить панель вручную: docker compose down в каталоге проекта.
cat <<EOF > /etc/systemd/system/aegis-hosting.service
[Unit]
Description=Aegis Cloud Engine hosting control panel
Requires=docker.service
Wants=k3s.service aegis-network.service
After=docker.service k3s.service aegis-network.service

[Service]
Type=oneshot
RemainAfterExit=yes
WorkingDirectory=${PROJECT_DIR}
ExecStart=/usr/bin/docker compose up -d
ExecReload=/usr/bin/docker compose restart

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable aegis-network.service
systemctl enable aegis-hosting.service
systemctl restart aegis-network.service
log "Автозапуск настроен: мост поднимется и панель запустится сама после перезагрузки."

# ============================== 12. Запуск панели ==============================

step "Сборка и запуск панели управления"
chmod 600 "${PROJECT_DIR}/.env" 2>/dev/null || true

# Тянем внешние образы и собираем локальные по очереди с повторами, а не все 10
# сервисов разом: параллельная загрузка 100+ слоёв одновременно со сборкой 4
# Dockerfile перегружает DNS/NAT виртуальных коммутаторов (Hyper-V Default Switch)
# и срывает установку на одиночном "lookup ... i/o timeout".
for pull_svc in db rabbitmq mariadb mailserver webmail; do
    log "Загрузка образа сервиса ${pull_svc}..."
    pull_ok=false
    for attempt in 1 2 3 4; do
        if docker compose pull "$pull_svc"; then
            pull_ok=true
            break
        fi
        warn "Сбой загрузки ${pull_svc} (попытка ${attempt}/4), повтор через $((attempt * 4)) с..."
        sleep $((attempt * 4))
    done
    [ "$pull_ok" = true ] || error "Не удалось скачать образ ${pull_svc} после 4 попыток. Проверьте доступ к Docker Hub и перезапустите скрипт."
done

for build_svc in backend frontend aegis-orchestrator minio; do
    log "Сборка локального образа ${build_svc}..."
    build_ok=false
    for attempt in 1 2 3; do
        if docker compose build "$build_svc"; then
            build_ok=true
            break
        fi
        warn "Сбой сборки ${build_svc} (попытка ${attempt}/3), повтор через $((attempt * 5)) с..."
        sleep $((attempt * 5))
    done
    [ "$build_ok" = true ] || error "Не удалось собрать образ ${build_svc} после 3 попыток."
done

docker compose up -d
log "Панель запущена."

# Ждём, пока бэкенд реально поднимется, а не просто «контейнер создан».
#
# Таблицы в PostgreSQL создаёт именно бэкенд, на своём старте (backend/app/
# main.py, startup_event: create_all + миграции). Пока он этого не сделал,
# воркер видит пустую базу: на живой установке это выглядело как
# `relation "domains" does not exist` и `relation "vm_tasks" does not exist`
# в логах воркера, а домены не поднимались вовсе. Сам воркер теперь ждёт
# схему (backend/app/core/schema_wait.py), но установка тоже не должна
# рапортовать «готово» раньше времени — иначе следующий шаг (проверка
# доменов) идёт по ещё не готовой системе.
log "Ожидание готовности бэкенда (создаёт таблицы в базе)..."
BACKEND_READY=false
for _ in $(seq 1 60); do
    if curl -sf --connect-timeout 2 --max-time 5 -o /dev/null "http://127.0.0.1:8000/"; then
        BACKEND_READY=true
        break
    fi
    sleep 5
done
if [ "$BACKEND_READY" = true ]; then
    log "Бэкенд отвечает, схема базы данных создана."
else
    warn "Бэкенд не ответил за 5 минут. Установка продолжится, но проверьте:"
    warn "  docker compose logs backend --tail=80"
fi

# Образ Caddy собираем ЗДЕСЬ, а не оставляем на первый тик вотчдога.
#
# Контейнер aegis-caddy создаёт вотчдог в воркере, и при первом создании он
# же собирает этот образ через xcaddy — это одна-три минуты. То есть установка
# рапортовала «готово», а домены не поднимались ещё несколько минут, причём
# молча: сборка шла в логах воркера, и снаружи это выглядело как «домены не
# работают». Здесь пользователь и так ждёт, а ошибка сборки видна сразу.
#
# Собираем всегда, даже если домен не задан: он может появиться позже через
# scripts/add-domain.sh, и тогда всё уже готово.
if [ -d "${PROJECT_DIR}/aegis-caddy" ]; then
    log "Сборка образа прокси доменов (xcaddy, первый раз — пара минут)..."
    caddy_ok=false
    for attempt in 1 2; do
        if docker build -t aegis-caddy:local "${PROJECT_DIR}/aegis-caddy" >/dev/null 2>&1; then
            caddy_ok=true
            break
        fi
        sleep 5
    done
    if [ "$caddy_ok" = true ]; then
        log "Образ aegis-caddy:local собран."
    else
        warn "Не удалось собрать образ aegis-caddy:local. Домены заработают позже —"
        warn "воркер попробует собрать его сам. Посмотреть причину:"
        warn "  docker build -t aegis-caddy:local aegis-caddy/"
    fi
fi

# aegis-hosting.service выше был только enable'нут, а не запущен — контейнеры
# подняла прямая команда выше (с --build, чего oneshot-юнит не делает). Без
# этого systemctl status показал бы "inactive", хотя панель на самом деле
# работает: Type=oneshot с RemainAfterExit=yes требует явного `start`, чтобы
# systemd отметил юнит активным. Повторный `docker compose up -d` (уже без
# --build) идемпотентен и ничего не меняет — просто синхронизирует состояние.
systemctl start aegis-hosting.service || warn "Не удалось синхронизировать состояние aegis-hosting.service — панель работает, но 'systemctl status' может показывать неактивной до следующего docker compose up."

# ============================== Готово ==============================

get_env_var() {
    grep -E "^$1=" "${PROJECT_DIR}/.env" 2>/dev/null | tail -n1 | cut -d= -f2-
}
ADMIN_TOKEN=$(get_env_var ADMIN_TOKEN)
PANEL_DOMAIN=$(get_env_var PANEL_DOMAIN)
MAIL_DOMAIN=$(get_env_var MAIL_DOMAIN)
STORAGE_DOMAIN=$(get_env_var STORAGE_DOMAIN)
RABBITMQ_DOMAIN=$(get_env_var RABBITMQ_DOMAIN)
TIMEWEB_DNS_API_TOKEN=$(get_env_var TIMEWEB_DNS_API_TOKEN)
FINAL_IP=$(detect_host_ip)

if [ "$BACKEND_READY" = true ] && [ -n "$ADMIN_TOKEN" ] && [ -n "$TIMEWEB_DNS_API_TOKEN" ]; then
    log "Автосинхронизация DNS-зон Timeweb и A-записей служебных доменов..."
    sync_ok=false
    sync_out=""
    for _sync_try in 1 2 3; do
        if sync_out=$(curl -sf --connect-timeout 5 --max-time 90 -X POST "http://127.0.0.1:8000/api/domains/sync-system" \
            -H "X-Admin-Token: ${ADMIN_TOKEN}" 2>&1); then
            sync_ok=true
            break
        fi
        sleep 3
    done
    if [ "$sync_ok" = true ]; then
        log "Служебные домены и DNS-зоны синхронизированы с Timeweb Cloud."
    else
        warn "Не удалось автоматически синхронизировать домены (${sync_out:-нет ответа}) — проверьте их во вкладке «Домены» или «DNS-зоны»."
    fi
fi

# Проверяем автозапуск фактически, а не считаем настроенным по факту вызова
# `systemctl enable` — если что-то из этого не прошло (например, юнит с
# ошибкой в синтаксисе), лучше сказать об этом сразу, а не после перезагрузки.
AUTOSTART_OK=true
for svc in aegis-network.service aegis-hosting.service; do
    if ! systemctl is-enabled --quiet "$svc" 2>/dev/null; then
        warn "$svc не в автозапуске (systemctl is-enabled провалился)."
        AUTOSTART_OK=false
    fi
    if ! systemctl is-active --quiet "$svc" 2>/dev/null; then
        warn "$svc сейчас не активен (systemctl is-active провалился)."
        AUTOSTART_OK=false
    fi
done
if ! systemctl is-enabled --quiet docker 2>/dev/null; then
    warn "docker.service не в автозапуске — панель не поднимется после перезагрузки."
    AUTOSTART_OK=false
fi
if ! systemctl is-enabled --quiet k3s 2>/dev/null; then
    warn "k3s.service не в автозапуске — панель не поднимется после перезагрузки."
    AUTOSTART_OK=false
fi

echo
echo -e "${GREEN}=========================================================="
echo " Установка завершена!"
echo -e "==========================================================${NC}"
echo " Панель управления:  http://${FINAL_IP:-<IP_сервера>}:8080"
if [ -n "$PINNED_HOST_CIDR" ]; then
    echo " Статический IP:     ${PINNED_HOST_CIDR} (шлюз ${PINNED_HOST_GW:-авто}, ${ACTIVE_IFACE} — закреплён навсегда)"
fi
echo " Логин:               admin"
echo " Пароль:               ${ADMIN_TOKEN:-<см. .env, поле ADMIN_TOKEN>}"
echo
if [ "$AUTOSTART_OK" = true ]; then
    echo -e " ${GREEN}Автозапуск проверен: br-vms, k3s, docker и панель поднимутся сами после reboot.${NC}"
else
    echo -e " ${YELLOW}Автозапуск настроен не полностью — см. предупреждения выше. Панель сейчас работает,"
    echo -e " но после перезагрузки может не подняться сама. Проверьте: systemctl status aegis-network aegis-hosting${NC}"
fi
echo
echo " Проверить поды кластера:      kubectl get pods -A"
echo " Проверить контейнеры панели:  docker compose ps"
echo " Логи бэкенда:                 docker compose logs -f backend"
echo " Статус автозапуска:           systemctl status aegis-network.service aegis-hosting.service"
echo
echo -e "${YELLOW} Важно: AEGIS_SECRET_KEY в .env менять после первого запуска нельзя —"
echo -e " старые секреты (пароли внешних серверов, БД, ключи S3) перестанут расшифровываться.${NC}"
if [ -n "$PANEL_DOMAIN$MAIL_DOMAIN$STORAGE_DOMAIN$RABBITMQ_DOMAIN" ]; then
    if [ -n "${TIMEWEB_DNS_API_TOKEN}" ]; then
        echo
        echo -e " ${GREEN}Домены заданы — сертификаты выпустятся автоматически (обычно 1-2 минуты):${NC}"
        [ -n "$PANEL_DOMAIN" ] && echo -e "   ${GREEN}https://${PANEL_DOMAIN}${NC}"
        [ -n "$MAIL_DOMAIN" ] && echo -e "   ${GREEN}https://${MAIL_DOMAIN}${NC}"
        [ -n "$STORAGE_DOMAIN" ] && echo -e "   ${GREEN}https://${STORAGE_DOMAIN}${NC}"
        [ -n "$RABBITMQ_DOMAIN" ] && echo -e "   ${GREEN}https://${RABBITMQ_DOMAIN}${NC}"
    else
        echo
        echo -e " ${YELLOW}Домен(ы) указаны, но токен DNS в .env ещё не задан —"
        echo -e " сертификаты не выпустятся, пока не допишете токен и не перезапустите:"
        echo -e "   nano .env   # TIMEWEB_DNS_API_TOKEN=<токен>"
        echo -e "   docker compose up -d --build backend worker"
        echo -e " До этого сервисы как обычно доступны по IP и портам.${NC}"
    fi
fi
echo -e "${GREEN}==========================================================${NC}"
