#!/usr/bin/env bash
# ==============================================================================
# Aegis / ByteBurners Hosting — Подключение 2-й (Worker) ноды кластера KubeVirt
# ==============================================================================
# Выполняет полный цикл подготовки вычислительного узла в строго выверенном порядке:
#   1. Проверка root/ОС, отключение Swap, настройка /dev/kvm, vhost_net и sysctl
#   2. Установка системных пакетов (python3-yaml, lvm2, thin-provisioning-tools, CNI, iSCSI/NFS)
#   3. Постоянная фиксация статического IP-адреса ноды (Netplan / NM / ifupdown / networkd + cloud-init off)
#   4. Проверка связи с Master-нодой (:6443) и открытие кластерных портов в UFW
#   5. Подготовка пула блочного хранилища OpenEBS LVM (vg-aegis) ДО старта k3s-agent
#   6. Подъём единой L2-сети ВМ (br-vms + VXLAN-туннель vxlan-vms к Master) и aegis-node-network.service
#   7. Установка CNI-плагинов Multus, доверие встроенному Registry Master-ноды и установка K3s Agent
#   8. Финальная самопроверка всех служб, сети и готовности узла
#
# Примеры запуска:
#   Интерактивно:
#     sudo ./scripts/bootstrap-cluster-node2.sh
#   В одну команду (неинтерактивно):
#     sudo ./scripts/bootstrap-cluster-node2.sh --master-ip 10.104.10.20 --token K10... --lvm-gb 40 --yes
#   Только навсегда закрепить статический IP на уже подключённой 2-й ноде:
#     sudo ./scripts/bootstrap-cluster-node2.sh --lock-ip --yes
# ==============================================================================

set -Eeuo pipefail

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
CYAN='\033[0;36m'
NC='\033[0m'

STEP_NUM=0
TOTAL_STEPS=8

log()   { echo -e "${GREEN}[INFO] $(date +'%H:%M:%S')${NC} $1"; }
warn()  { echo -e "${YELLOW}[WARN] $(date +'%H:%M:%S')${NC} $1"; }
error() { echo -e "${RED}[ERROR] $(date +'%H:%M:%S')${NC} $1" >&2; exit 1; }
step()  { STEP_NUM=$((STEP_NUM + 1)); echo -e "\n${CYAN}=== [${STEP_NUM}/${TOTAL_STEPS}] $1 ===${NC}"; }

MASTER_IP="${AEGIS_MASTER_IP:-}"
JOIN_TOKEN="${AEGIS_JOIN_TOKEN:-}"
K3S_VERSION="${INSTALL_K3S_VERSION:-v1.36.5+k3s1}"
LVM_POOL_GB="${AEGIS_LVM_POOL_GB:-40}"
LVM_DISK_DEV="${AEGIS_LVM_DISK:-}"
CUSTOM_STATIC_CIDR="${AEGIS_STATIC_IP:-}"
CUSTOM_STATIC_GW="${AEGIS_STATIC_GW:-}"
SKIP_STATIC_IP="${AEGIS_SKIP_STATIC_IP:-false}"
LOCK_IP_ONLY=false
AUTO_YES=false
NODE_LABEL_NAME="${AEGIS_NODE_NAME:-}"

while [ $# -gt 0 ]; do
    case "$1" in
        --master-ip)      MASTER_IP="${2:-}"; shift 2 ;;
        --master-ip=*)    MASTER_IP="${1#*=}"; shift ;;
        --token)          JOIN_TOKEN="${2:-}"; shift 2 ;;
        --token=*)        JOIN_TOKEN="${1#*=}"; shift ;;
        --k3s-version)    K3S_VERSION="${2:-}"; shift 2 ;;
        --k3s-version=*)  K3S_VERSION="${1#*=}"; shift ;;
        --lvm-gb)         LVM_POOL_GB="${2:-}"; shift 2 ;;
        --lvm-gb=*)       LVM_POOL_GB="${1#*=}"; shift ;;
        --disk)           LVM_DISK_DEV="${2:-}"; shift 2 ;;
        --disk=*)         LVM_DISK_DEV="${1#*=}"; shift ;;
        --ip)             CUSTOM_STATIC_CIDR="${2:-}"; shift 2 ;;
        --ip=*)           CUSTOM_STATIC_CIDR="${1#*=}"; shift ;;
        --gw)             CUSTOM_STATIC_GW="${2:-}"; shift 2 ;;
        --gw=*)           CUSTOM_STATIC_GW="${1#*=}"; shift ;;
        --node-name)      NODE_LABEL_NAME="${2:-}"; shift 2 ;;
        --node-name=*)    NODE_LABEL_NAME="${1#*=}"; shift ;;
        --skip-static-ip) SKIP_STATIC_IP="true"; shift ;;
        --lock-ip)        LOCK_IP_ONLY=true; shift ;;
        -y|--yes)         AUTO_YES=true; shift ;;
        -h|--help)
            sed -n '2,23p' "$0" | sed 's/^# \{0,1\}//'
            exit 0
            ;;
        *)
            error "Неизвестный аргумент: $1 (используйте --help для справки)"
            ;;
    esac
done

strip_outer_quotes() {
    local v="${1:-}"
    v="${v#\'}"
    v="${v%\'}"
    v="${v#\"}"
    v="${v%\"}"
    printf '%s' "$v"
}

MASTER_IP=$(strip_outer_quotes "$MASTER_IP")
JOIN_TOKEN=$(strip_outer_quotes "$JOIN_TOKEN")
K3S_VERSION=$(strip_outer_quotes "$K3S_VERSION")
LVM_DISK_DEV=$(strip_outer_quotes "$LVM_DISK_DEV")
NODE_LABEL_NAME=$(strip_outer_quotes "$NODE_LABEL_NAME")

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
    error "Этот скрипт должен запускаться от имени root (через sudo)."
fi

# ------------------------------------------------------------------------------
# Вспомогательные функции определения интерфейса и постоянной фиксации IP
# ------------------------------------------------------------------------------

ACTIVE_IFACE=""
PINNED_HOST_IP=""
PINNED_HOST_CIDR=""
PINNED_HOST_GW=""
PINNED_ONLINK="false"

detect_active_iface() {
    local iface
    iface=$(ip -4 route show default 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="dev") {print $(i+1); exit}}')
    if [ -z "$iface" ]; then
        iface=$(ip -4 -o addr show scope global 2>/dev/null | awk '$2 !~ /^(lo|br-vms|vxlan|docker|cni|flannel|veth|virbr|cali)/ {print $2; exit}')
    fi
    [ -n "$iface" ] || error "Не удалось определить основной сетевой интерфейс сервера."
    printf '%s' "$iface"
}

detect_iface_ipv4_cidr() {
    local iface="$1"
    ip -4 -o addr show dev "$iface" scope global 2>/dev/null | awk '{print $4; exit}'
}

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

ensure_k3s_agent_config() {
    local cfg_path="$1"
    local pinned_ip="$2"
    local node_name="${3:-}"
    [ -n "$pinned_ip" ] || return 0
    python3 - "$cfg_path" "$pinned_ip" "$node_name" <<'PYEOF'
import os
import sys
import yaml

cfg_path, pinned_ip, node_name = sys.argv[1:4]
data = {}
if os.path.isfile(cfg_path):
    with open(cfg_path, "r", encoding="utf-8") as f:
        loaded = yaml.safe_load(f)
        if isinstance(loaded, dict):
            data = loaded

data["node-ip"] = pinned_ip
if node_name.strip():
    data["node-name"] = node_name.strip()

kargs = data.get("kubelet-arg")
if isinstance(kargs, str):
    kargs = [kargs]
elif not isinstance(kargs, list):
    kargs = []
if not any(str(x).startswith("max-pods=") for x in kargs):
    kargs.append("max-pods=250")
data["kubelet-arg"] = kargs

os.makedirs(os.path.dirname(cfg_path), exist_ok=True)
with open(cfg_path, "w", encoding="utf-8") as wf:
    yaml.safe_dump(data, wf, default_flow_style=False, sort_keys=False, allow_unicode=True)
os.chmod(cfg_path, 0o600)
PYEOF
}

write_node2_network_service_script() {
    local script_path="${1:-/usr/local/bin/aegis-node-network.sh}"
    local static_conf="${2:-/etc/aegis/static-ip.conf}"
    local cluster_conf="${3:-/etc/aegis/cluster-node2.conf}"
    mkdir -p "$(dirname "$script_path")"
    cat <<EOF > "$script_path"
#!/usr/bin/env bash
set -e

# 1. Ранняя страховка постоянного статического IP второй ноды до старта K3s Agent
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

# 2. Единый L2-мост виртуальных машин br-vms + VXLAN-туннель (VNI 4200, UDP 4788) к Master-ноде
# Важно: 172.20.0.1/24 принадлежит ТОЛЬКО Master-ноде (единый шлюз и Caddy прокси),
# поэтому на Worker-ноде br-vms работает как прозрачный L2-коммутатор без конфликта ARP.
/sbin/ip link show br-vms &>/dev/null || /sbin/ip link add br-vms type bridge
/sbin/ip link set br-vms up

/sbin/sysctl -w net.ipv4.ip_forward=1 >/dev/null 2>&1 || true

if [ -f "${cluster_conf}" ]; then
    . "${cluster_conf}"
    if [ -n "\${MASTER_IP:-}" ] && [ -n "\${NODE_IP:-}" ] && [ -n "\${NODE_IFACE:-}" ]; then
        if ! /sbin/ip link show vxlan-vms &>/dev/null; then
            /sbin/ip link add vxlan-vms type vxlan id 4200 local "\$NODE_IP" dev "\$NODE_IFACE" dstport 4788 || true
        fi
        /sbin/ip link set vxlan-vms master br-vms 2>/dev/null || true
        /sbin/ip link set vxlan-vms up 2>/dev/null || true
        if ! /sbin/bridge fdb show dev vxlan-vms 2>/dev/null | grep -qF "dst \${MASTER_IP}"; then
            /sbin/bridge fdb append 00:00:00:00:00:00 dev vxlan-vms dst "\$MASTER_IP" 2>/dev/null || true
        fi
    fi
fi

/sbin/iptables -C FORWARD -i br-vms -j ACCEPT &>/dev/null || /sbin/iptables -A FORWARD -i br-vms -j ACCEPT
/sbin/iptables -C FORWARD -o br-vms -j ACCEPT &>/dev/null || /sbin/iptables -A FORWARD -o br-vms -j ACCEPT
/sbin/iptables -t mangle -C FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu &>/dev/null || \
    /sbin/iptables -t mangle -A FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu
EOF
    chmod 0755 "$script_path"
}

lock_node2_static_ip() {
    ACTIVE_IFACE=$(detect_active_iface)
    local cur_cidr cur_ip cur_prefix def_route cur_gw onlink_flag active_mac dns_servers all_ifaces
    local chosen_cidr chosen_gw valid_cidr backup_dir np_res conn_uuid input_val

    cur_cidr=$(detect_iface_ipv4_cidr "$ACTIVE_IFACE")
    [ -n "$cur_cidr" ] || error "Не удалось определить текущий IPv4/маску на интерфейсе ${ACTIVE_IFACE}."
    cur_ip="${cur_cidr%/*}"
    cur_prefix="${cur_cidr#*/}"

    def_route=$(ip -4 route show default dev "$ACTIVE_IFACE" 2>/dev/null | head -n1)
    [ -z "$def_route" ] && def_route=$(ip -4 route show default 2>/dev/null | head -n1)
    cur_gw=$(echo "$def_route" | awk '{for(i=1;i<=NF;i++) if($i=="via") {print $(i+1); exit}}')
    onlink_flag="false"
    if echo "$def_route" | grep -qw "onlink"; then
        onlink_flag="true"
    fi

    if [ "$SKIP_STATIC_IP" = "true" ] || [ "$SKIP_STATIC_IP" = "1" ]; then
        warn "Флаг --skip-static-ip активен — закрепление статического IP в ОС пропущено (используем текущий ${cur_ip})."
        PINNED_HOST_CIDR="$cur_cidr"
        PINNED_HOST_IP="$cur_ip"
        PINNED_HOST_GW="$cur_gw"
        PINNED_ONLINK="$onlink_flag"
        return 0
    fi

    active_mac=$(cat "/sys/class/net/${ACTIVE_IFACE}/address" 2>/dev/null || echo "")
    dns_servers=$(
        {
            resolvectl dns "$ACTIVE_IFACE" 2>/dev/null | sed 's/^[^:]*://'
            awk '/^nameserver[[:space:]]+/ {print $2}' /run/systemd/resolve/resolv.conf /etc/resolv.conf 2>/dev/null
        } | tr ' ' '\n' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | grep -vE '^127\.' | awk '!seen[$0]++' | paste -sd, - || true
    )
    [ -z "$dns_servers" ] && dns_servers="8.8.8.8,1.1.1.1"
    all_ifaces=$(ls /sys/class/net 2>/dev/null | grep -vE '^(lo|br-vms|vxlan|docker0|cni0|flannel\.|veth|virbr|cali|tunl)' | paste -sd, - || true)

    if [ -n "$CUSTOM_STATIC_CIDR" ]; then
        chosen_cidr="$CUSTOM_STATIC_CIDR"
        [[ "$chosen_cidr" != */* ]] && chosen_cidr="${chosen_cidr}/${cur_prefix}"
        chosen_gw="${CUSTOM_STATIC_GW:-$cur_gw}"
    elif [ -f /etc/aegis/static-ip.conf ] && [ "$LOCK_IP_ONLY" != true ]; then
        chosen_cidr=$(grep -E '^STATIC_CIDR=' /etc/aegis/static-ip.conf 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d '"'\''')
        chosen_gw=$(grep -E '^STATIC_GW=' /etc/aegis/static-ip.conf 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d '"'\''')
        [ -z "$chosen_cidr" ] && chosen_cidr="$cur_cidr"
        [ -z "$chosen_gw" ] && chosen_gw="$cur_gw"
    elif [ "$AUTO_YES" = true ]; then
        chosen_cidr="$cur_cidr"
        chosen_gw="${CUSTOM_STATIC_GW:-$cur_gw}"
    else
        while true; do
            read -r -p "Постоянный статический IP 2-й ноды на ${ACTIVE_IFACE} [${cur_cidr}]: " input_val
            chosen_cidr="${input_val:-$cur_cidr}"
            chosen_cidr=$(printf '%s' "$chosen_cidr" | tr -d '[:space:]')
            [[ "$chosen_cidr" != */* ]] && chosen_cidr="${chosen_cidr}/${cur_prefix}"
            valid_cidr=$(python3 -c 'import ipaddress,sys; ip=ipaddress.ip_interface(sys.argv[1]); assert ip.version==4 and not ip.ip.is_loopback and 8<=ip.network.prefixlen<=32; print(ip)' "$chosen_cidr" 2>/dev/null || true)
            if [ -n "$valid_cidr" ]; then
                chosen_cidr="$valid_cidr"
                break
            fi
            warn "Некорректный IPv4/маска: ${chosen_cidr} (пример: ${cur_cidr})."
        done
        chosen_gw="${CUSTOM_STATIC_GW:-$cur_gw}"
    fi

    PINNED_HOST_CIDR="$chosen_cidr"
    PINNED_HOST_IP="${chosen_cidr%/*}"
    PINNED_HOST_GW="$chosen_gw"

    if [ -n "$PINNED_HOST_GW" ] && [ "$onlink_flag" != "true" ]; then
        onlink_flag=$(python3 -c 'import ipaddress,sys; ifc=ipaddress.ip_interface(sys.argv[1]); gw=ipaddress.ip_address(sys.argv[2]); print("true" if gw not in ifc.network else "false")' "$PINNED_HOST_CIDR" "$PINNED_HOST_GW" 2>/dev/null || echo "false")
    fi
    PINNED_ONLINK="$onlink_flag"

    # 1. Блокируем перезапись сети со стороны cloud-init при перезагрузках
    if [ -d /etc/cloud ]; then
        mkdir -p /etc/cloud/cloud.cfg.d
        echo "network: {config: disabled}" > /etc/cloud/cloud.cfg.d/99-aegis-disable-network-config.cfg
        log "Отключено автоматическое перетирание сети cloud-init (99-aegis-disable-network-config.cfg)."
    fi

    # 2. Сохраняем паспорт фиксированного IP
    mkdir -p /etc/aegis
    cat <<EOF > /etc/aegis/static-ip.conf
STATIC_IFACE="${ACTIVE_IFACE}"
STATIC_IP="${PINNED_HOST_IP}"
STATIC_CIDR="${PINNED_HOST_CIDR}"
STATIC_GW="${PINNED_HOST_GW}"
STATIC_ONLINK="${PINNED_ONLINK}"
EOF
    chmod 600 /etc/aegis/static-ip.conf

    # 3. Записываем статический IP в активный сетевой стек ОС
    if command -v netplan &>/dev/null && [ -d /etc/netplan ]; then
        backup_dir="/var/backups/aegis-netplan/$(date +'%Y%m%d-%H%M%S')"
        mkdir -p "$backup_dir"
        cp -a /etc/netplan/*.yaml /etc/netplan/*.yml "$backup_dir/" 2>/dev/null || true

        if np_res=$(write_netplan_static_ip "/etc/netplan" "$ACTIVE_IFACE" "$active_mac" "$PINNED_HOST_CIDR" "$PINNED_HOST_GW" "$dns_servers" "$all_ifaces" "$PINNED_ONLINK"); then
            if [ "$np_res" = "UNCHANGED" ]; then
                log "Статический IP ${PINNED_HOST_CIDR} (шлюз ${PINNED_HOST_GW:-нет}) уже закреплён в Netplan."
            elif netplan generate; then
                netplan apply || warn "netplan apply вернул предупреждение — адрес дополнительно удерживается службой aegis-node-network."
                log "Статический IP ${PINNED_HOST_CIDR} навсегда закреплён в Netplan (${np_res#*:}, DHCP отключён)."
            else
                warn "Проверка netplan generate не прошла — восстанавливаю бэкап из ${backup_dir}."
                rm -f /etc/netplan/01-aegis-static-ip.yaml /etc/netplan/90-aegis-static-ip.yaml
                cp -a "$backup_dir"/. /etc/netplan/ 2>/dev/null || true
            fi
        else
            warn "Не удалось обновить YAML Netplan — восстанавливаю бэкап из ${backup_dir}."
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

    if ! ip -4 -o addr show dev "$ACTIVE_IFACE" | grep -qF "${PINNED_HOST_IP}/"; then
        ip addr add "$PINNED_HOST_CIDR" dev "$ACTIVE_IFACE" 2>/dev/null || true
    fi
    if [ -n "$PINNED_HOST_GW" ] && ! ip -4 route show default | grep -q .; then
        if [ "$PINNED_ONLINK" = "true" ]; then
            ip route replace default via "$PINNED_HOST_GW" dev "$ACTIVE_IFACE" onlink 2>/dev/null || true
        else
            ip route replace default via "$PINNED_HOST_GW" dev "$ACTIVE_IFACE" 2>/dev/null || true
        fi
    fi
}

# ------------------------------------------------------------------------------
# Быстрый режим --lock-ip (закрепить IP на уже существующей 2-й ноде и выйти)
# ------------------------------------------------------------------------------
if [ "$LOCK_IP_ONLY" = true ]; then
    TOTAL_STEPS=1
    step "Постоянная фиксация статического IP-адреса 2-й ноды"
    if ! python3 -c "import yaml" &>/dev/null; then
        DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq python3 python3-yaml
    fi
    lock_node2_static_ip
    ensure_k3s_agent_config "/etc/rancher/k3s/config.yaml" "$PINNED_HOST_IP" "$NODE_LABEL_NAME"
    write_node2_network_service_script "/usr/local/bin/aegis-node-network.sh" "/etc/aegis/static-ip.conf" "/etc/aegis/cluster-node2.conf"
    if [ -f /etc/systemd/system/aegis-node-network.service ]; then
        systemctl daemon-reload
        systemctl enable --now aegis-node-network.service || true
    fi
    log "Готово! IP-адрес ${PINNED_HOST_CIDR} навсегда закреплён за интерфейсом ${ACTIVE_IFACE}."
    exit 0
fi

# ==============================================================================
# ШАГ 1. Проверка окружения, отключение Swap, настройка KVM и параметров ядра
# ==============================================================================
step "Подготовка ядра, отключение Swap и проверка аппаратной виртуализации KVM"

if swapon --show | grep -q .; then
    log "Отключение Swap (требование Kubelet и KubeVirt для предсказуемой работы ОЗУ ВМ)..."
    swapoff -a || true
fi
if [ -f /etc/fstab ] && grep -qE '^[^#].*\bswap\b' /etc/fstab; then
    cp -a /etc/fstab "/etc/fstab.aegis.$(date +'%Y%m%d-%H%M%S').bak"
    sed -i -E '/^[^#].*\bswap\b/s/^/# /' /etc/fstab
    log "Записи swap закомментированы в /etc/fstab."
fi

modprobe br_netfilter 2>/dev/null || true
modprobe overlay 2>/dev/null || true
modprobe vhost_net 2>/dev/null || true
cat <<EOF > /etc/modules-load.d/aegis-node2.conf
overlay
br_netfilter
vhost_net
dm_snapshot
dm_thin_pool
EOF

if [ ! -e /dev/kvm ]; then
    modprobe kvm_intel 2>/dev/null || modprobe kvm_amd 2>/dev/null || true
fi
if [ ! -e /dev/kvm ]; then
    warn "Устройство /dev/kvm не найдено! Включите Nested Virtualization для этой ноды в BIOS / гипервизоре."
    warn "Без /dev/kvm виртуальные машины на 2-й ноде будут работать в медленной программной эмуляции."
else
    chmod 666 /dev/kvm
    echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666"' > /etc/udev/rules.d/99-kvm.rules
    udevadm control --reload-rules && udevadm trigger || true
    log "Аппаратная виртуализация /dev/kvm активна и настроена."
fi

cat <<EOF > /etc/sysctl.d/99-aegis-node2.conf
net.ipv4.ip_forward = 1
net.bridge.bridge-nf-call-iptables = 1
net.bridge.bridge-nf-call-ip6tables = 1
vm.dirty_background_ratio = 5
vm.dirty_ratio = 10
fs.inotify.max_user_instances = 8192
fs.inotify.max_user_watches = 524288
EOF
sysctl --system >/dev/null 2>&1 || true

# ==============================================================================
# ШАГ 2. Установка системных пакетов ДО настройки YAML Netplan, LVM и CNI
# ==============================================================================
step "Установка системных пакетов (сеть, Python YAML, LVM Thin, CNI, iSCSI, NFS)"

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y \
    curl jq ca-certificates gnupg openssl \
    python3 python3-yaml \
    iproute2 iptables bridge-utils net-tools \
    lvm2 thin-provisioning-tools open-iscsi nfs-common \
    containernetworking-plugins prometheus-node-exporter

systemctl enable --now iscsid >/dev/null 2>&1 || true
systemctl enable --now prometheus-node-exporter >/dev/null 2>&1 || true
timedatectl set-ntp true >/dev/null 2>&1 || true

# ==============================================================================
# ШАГ 3. Постоянная фиксация статического IP-адреса 2-й ноды
# ==============================================================================
step "Постоянная фиксация статического IP-адреса 2-й ноды"

lock_node2_static_ip
log "Закреплён постоянный адрес 2-й ноды: ${PINNED_HOST_CIDR} (интерфейс ${ACTIVE_IFACE}, шлюз ${PINNED_HOST_GW:-авто})."

# ==============================================================================
# ШАГ 4. Запрос / проверка связи с Master-нодой и настройка фаервола
# ==============================================================================
step "Проверка связи с Master-нодой (node-1) и открытие кластерных портов"

if [ -z "$MASTER_IP" ]; then
    read -r -p "Введите IP-адрес Master-ноды (node-1): " MASTER_IP
fi
MASTER_IP=$(printf '%s' "$MASTER_IP" | tr -d '[:space:]')
[ -n "$MASTER_IP" ] || error "IP-адрес Master-ноды не может быть пустым."
if [ "$MASTER_IP" = "$PINNED_HOST_IP" ]; then
    error "IP Master-ноды (${MASTER_IP}) совпадает с IP этой машины (${PINNED_HOST_IP}). Запускайте этот скрипт на 2-м сервере!"
fi

if [ -z "$JOIN_TOKEN" ]; then
    read -r -p "Введите K3S Join Token с Master-ноды: " JOIN_TOKEN
fi
JOIN_TOKEN=$(printf '%s' "$JOIN_TOKEN" | tr -d '[:space:]')
[ -n "$JOIN_TOKEN" ] || error "Токен подключения K3s (JOIN_TOKEN) не может быть пустым."

log "Проверка сетевой доступности Kubernetes API на https://${MASTER_IP}:6443..."
if ! curl -fsSLk --connect-timeout 8 --max-time 15 "https://${MASTER_IP}:6443/cacerts" >/dev/null 2>&1; then
    error "Не удалось подключиться к https://${MASTER_IP}:6443! Убедитесь, что Master-нода включена и порт 6443/tcp открыт между серверами."
fi
log "Связь с Master-нодой (${MASTER_IP}:6443) успешно проверена."

if command -v ufw &>/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
    log "Обнаружен активный UFW — открываем кластерные порты для Master-ноды и сети ВМ..."
    ufw allow 10250/tcp >/dev/null 2>&1 || true          # Kubelet API
    ufw allow 8472/udp >/dev/null 2>&1 || true           # K3s Flannel VXLAN
    ufw allow 4788/udp >/dev/null 2>&1 || true           # Aegis br-vms L2 VXLAN
    ufw allow 9100/tcp >/dev/null 2>&1 || true           # Prometheus Node Exporter
    ufw allow 49152:49215/tcp >/dev/null 2>&1 || true    # KubeVirt Live Migration
fi

# ==============================================================================
# ШАГ 5. Настройка блочного хранилища OpenEBS LVM (vg-aegis) ДО старта K3s Agent
# ==============================================================================
step "Подготовка блочного пула OpenEBS LVM (vg-aegis) для подключаемых дисков и снимков"

setup_node2_lvm_pool() {
    modprobe dm_snapshot || warn "Не удалось загрузить dm_snapshot"
    modprobe dm_thin_pool || warn "Не удалось загрузить dm_thin_pool"

    install -d -o root -g root -m 0755 /etc/lvm/profile
    cat <<'EOF' > /etc/lvm/profile/aegis-thinpool.profile
activation {
    thin_pool_autoextend_threshold = 75
    thin_pool_autoextend_percent = 20
}
EOF
    chmod 0644 /etc/lvm/profile/aegis-thinpool.profile

    cat <<'EOF' > /usr/local/sbin/aegis-monitor-thin-pools
#!/usr/bin/env bash
set -eu
lvs --noheadings -o lv_path,segtype vg-aegis 2>/dev/null \
  | while read -r lv_path segtype; do
      if [ "$segtype" = "thin-pool" ] && [ -n "$lv_path" ]; then
          lvchange --metadataprofile aegis-thinpool --monitor y "$lv_path" >/dev/null
      fi
    done
EOF
    chmod 0755 /usr/local/sbin/aegis-monitor-thin-pools

    cat <<'EOF' > /etc/systemd/system/aegis-lvm-thin-monitor.service
[Unit]
Description=Enable monitoring for Aegis LVM thin pools

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/aegis-monitor-thin-pools
EOF
    cat <<'EOF' > /etc/systemd/system/aegis-lvm-thin-monitor.timer
[Unit]
Description=Periodically monitor Aegis LVM thin pools

[Timer]
OnBootSec=30s
OnUnitActiveSec=60s
Persistent=true
Unit=aegis-lvm-thin-monitor.service

[Install]
WantedBy=timers.target
EOF

    if vgs vg-aegis >/dev/null 2>&1; then
        log "Группа томов LVM vg-aegis уже существует и активна."
    elif [ -n "$LVM_DISK_DEV" ]; then
        [ -b "$LVM_DISK_DEV" ] || error "Указанное блочное устройство --disk ${LVM_DISK_DEV} не найдено."
        log "Инициализация группы томов vg-aegis на физическом диске ${LVM_DISK_DEV}..."
        pvcreate -ff -y "$LVM_DISK_DEV"
        vgcreate vg-aegis "$LVM_DISK_DEV"
    else
        install -d -o root -g root -m 0700 /var/lib/aegis
        local img="/var/lib/aegis/lvm-storage.img"
        local free_gb max_gb target_gb
        free_gb=$(df -BG --output=avail /var/lib | tail -n1 | tr -dc '0-9')
        max_gb=$(( ${free_gb:-20} * 75 / 100 ))
        [ "$max_gb" -lt 10 ] && max_gb=10
        target_gb="${LVM_POOL_GB:-40}"
        if [ "$target_gb" -gt "$max_gb" ]; then
            warn "Запрошенный пул LVM (${target_gb} ГБ) больше 75% свободного места (${free_gb} ГБ) — уменьшаю до ${max_gb} ГБ."
            target_gb="$max_gb"
        fi
        if [ ! -f "$img" ]; then
            log "Создание разреженного образа LVM ${img} (${target_gb} ГБ, buffered I/O)..."
            truncate -s "${target_gb}G" "$img"
            chmod 0600 "$img"
        fi
        cat <<'EOF' > /etc/systemd/system/aegis-lvm-loop.service
[Unit]
Description=Setup loop device for Aegis LVM Storage on Worker Node
Before=lvm2-monitor.service k3s-agent.service
After=local-fs.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/bash -c 'if ! losetup -j /var/lib/aegis/lvm-storage.img | grep -q .; then losetup -fP --direct-io=off /var/lib/aegis/lvm-storage.img; fi; LOOP_DEV=$$(losetup -j /var/lib/aegis/lvm-storage.img | cut -d: -f1 | head -n1); if [ -n "$$LOOP_DEV" ]; then losetup --direct-io=off "$$LOOP_DEV" || true; fi; udevadm settle && (vgchange -ay vg-aegis || true)'
ExecStop=/bin/bash -c 'if vgs vg-aegis >/dev/null 2>&1; then vgchange -an vg-aegis || exit 1; fi; LOOP_DEV=$$(losetup -j /var/lib/aegis/lvm-storage.img | cut -d: -f1 | head -n1); if [ -n "$$LOOP_DEV" ]; then losetup -d "$$LOOP_DEV"; fi'

[Install]
WantedBy=multi-user.target
EOF
        systemctl daemon-reload
        systemctl enable --now aegis-lvm-loop.service
        local loop_dev
        loop_dev=$(losetup -j "$img" | cut -d: -f1 | head -n1)
        [ -n "$loop_dev" ] || error "Не удалось подключить loop-устройство для ${img}."
        if ! vgs vg-aegis >/dev/null 2>&1; then
            pvcreate -y "$loop_dev"
            vgcreate vg-aegis "$loop_dev"
        fi
    fi

    systemctl daemon-reload
    systemctl enable --now lvm2-monitor.service >/dev/null 2>&1 || true
    systemctl enable --now aegis-lvm-thin-monitor.timer >/dev/null 2>&1 || true
    log "Хранилище LVM vg-aegis готово ($(vgs --noheadings -o vg_size,vg_free vg-aegis 2>/dev/null | xargs))."
}

setup_node2_lvm_pool

# ==============================================================================
# ШАГ 6. Единая сеть ВМ (br-vms + VXLAN к Master) и служба автозапуска сети
# ==============================================================================
step "Настройка моста ВМ (br-vms) и L2 VXLAN-туннеля к Master-ноде (${MASTER_IP})"

mkdir -p /etc/aegis
cat <<EOF > /etc/aegis/cluster-node2.conf
MASTER_IP="${MASTER_IP}"
NODE_IP="${PINNED_HOST_IP}"
NODE_IFACE="${ACTIVE_IFACE}"
EOF
chmod 0600 /etc/aegis/cluster-node2.conf

write_node2_network_service_script "/usr/local/bin/aegis-node-network.sh" "/etc/aegis/static-ip.conf" "/etc/aegis/cluster-node2.conf"

cat <<'EOF' > /etc/systemd/system/aegis-node-network.service
[Unit]
Description=Aegis Worker Node Static IP & Stretched VM Bridge (br-vms VXLAN)
After=network-online.target
Wants=network-online.target
Before=k3s-agent.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/bin/aegis-node-network.sh

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now aegis-node-network.service
log "Мост br-vms и VXLAN-туннель vxlan-vms (${PINNED_HOST_IP} <-> ${MASTER_IP}:4788) подняты и закреплены в автозапуске."

# ==============================================================================
# ШАГ 7. Подготовка CNI, Registry Mirror и установка проверенного K3s Agent
# ==============================================================================
step "Настройка CNI-плагинов, Registry Mirror и присоединение K3s Worker к кластеру"

ensure_worker_cni_plugins() {
    local target_dir
    for target_dir in /var/lib/rancher/k3s/data/cni /opt/cni/bin; do
        mkdir -p "$target_dir"
        for plugin in bridge host-local loopback portmap tuning bandwidth; do
            [ -x "$target_dir/$plugin" ] && continue
            for src_dir in /var/lib/rancher/k3s/data/current/bin /usr/lib/cni /usr/libexec/cni /opt/cni/bin; do
                if [ -x "$src_dir/$plugin" ]; then
                    install -m 755 "$src_dir/$plugin" "$target_dir/$plugin"
                    break
                fi
            done
        done
    done
}

ensure_worker_cni_plugins
ensure_k3s_agent_config "/etc/rancher/k3s/config.yaml" "$PINNED_HOST_IP" "$NODE_LABEL_NAME"

# Доверяем встроенному реестру образов хостинга на Master-ноде (:5000)
mkdir -p /etc/rancher/k3s
cat <<EOF > /etc/rancher/k3s/registries.yaml
mirrors:
  "${MASTER_IP}:5000":
    endpoint:
      - "http://${MASTER_IP}:5000"
configs:
  "${MASTER_IP}:5000":
    tls:
      insecure_skip_verify: true
EOF
chmod 0600 /etc/rancher/k3s/registries.yaml

install_k3s_worker_agent() (
    set -e
    local version="$K3S_VERSION"
    local arch binary release_url rancher_url sourceforge_url expected_sha mirror_url binary_valid temp_dir
    local -a download_urls

    arch=$(uname -m)
    case "$arch" in
        x86_64|amd64) arch=amd64; binary=k3s ;;
        aarch64|arm64) arch=arm64; binary=k3s-arm64 ;;
        *) error "Архитектура не поддерживается K3s: $arch" ;;
    esac

    temp_dir=$(mktemp -d)
    trap 'rm -rf "$temp_dir"' EXIT

    release_url="https://github.com/k3s-io/k3s/releases/download/${version/+/%2B}"
    rancher_url="https://rancher-mirror.rancher.cn/k3s/${version/+/-}"
    sourceforge_url="https://downloads.sourceforge.net/project/k3s.mirror/${version/+/%2B}"
    download_urls=("$release_url" "$rancher_url" "$sourceforge_url")

    case "$version:$arch" in
        v1.36.5+k3s1:amd64) expected_sha="d73847bcd3c5fccef0115b372e2f9a91f3032dc84bbf71518a4617565294d313" ;;
        v1.36.5+k3s1:arm64) expected_sha="135e34cb9e8a1cfae3cb55577789e93501efe7edc080a8b2630458a85b07721e" ;;
        *) expected_sha="${INSTALL_K3S_SHA256:-}" ;;
    esac

    k3s_dl() {
        local timeout_s="${3:-300}"
        curl -fL --connect-timeout 15 --max-time "$timeout_s" --retry 2 --retry-delay 2 "${@:4}" "$1" -o "$2"
    }

    if ! k3s_dl "https://get.k3s.io" "$temp_dir/install.sh" 60; then
        warn "get.k3s.io недоступен, загружаю установщик K3s напрямую через GitHub API..."
        k3s_dl "https://api.github.com/repos/k3s-io/k3s/contents/install.sh?ref=${version/+/%2B}" \
            "$temp_dir/install.sh" 60 -H 'Accept: application/vnd.github.raw+json' || \
            error "Не удалось скачать скрипт установщика K3s."
    fi
    sh -n "$temp_dir/install.sh" || error "Скачанный установщик K3s повреждён (некорректный shell-синтаксис)."

    if [ -z "$expected_sha" ]; then
        if k3s_dl "$release_url/sha256sum-${arch}.txt" "$temp_dir/sha256sum.txt" 60; then
            expected_sha=$(awk -v b="$binary" '$2 == b || $2 == "*" b {print $1; exit}' "$temp_dir/sha256sum.txt")
        fi
    fi

    binary_valid=false
    for mirror_url in "${download_urls[@]}"; do
        log "Скачивание бинарного файла K3s (${version}) из ${mirror_url}..."
        if ! k3s_dl "$mirror_url/$binary" "$temp_dir/$binary" 900; then
            warn "Зеркало недоступно, пробую следующее..."
            continue
        fi
        if [ -n "$expected_sha" ]; then
            if printf '%s  %s\n' "$expected_sha" "$temp_dir/$binary" | sha256sum --check --quiet; then
                binary_valid=true
                break
            fi
            warn "Контрольная сумма SHA-256 не совпала, пробую следующее зеркало..."
        else
            binary_valid=true
            break
        fi
    done
    [ "$binary_valid" = true ] || error "Не удалось скачать проверенный бинарный файл K3s."

    install -m 755 "$temp_dir/$binary" /usr/local/bin/k3s
    INSTALL_K3S_VERSION="$version" \
    INSTALL_K3S_SKIP_DOWNLOAD=true \
    K3S_URL="https://${MASTER_IP}:6443" \
    K3S_TOKEN="${JOIN_TOKEN}" \
    sh "$temp_dir/install.sh" agent
)

if systemctl is-active --quiet k3s 2>/dev/null; then
    error "На этом сервере уже запущен k3s-server (Master)! Скрипт 2-й ноды должен запускаться только на новом Worker-сервере."
fi

install_k3s_worker_agent
ensure_worker_cni_plugins
systemctl enable --now k3s-agent

# ==============================================================================
# ШАГ 8. Финальная самопроверка готовности 2-й ноды
# ==============================================================================
step "Проверка служб и итоговая сводка"

for _ in {1..15}; do
    systemctl is-active --quiet k3s-agent && break
    sleep 2
done

systemctl is-active --quiet k3s-agent || error "Служба k3s-agent не вышла в состояние active. Проверьте: journalctl -u k3s-agent -n 80 --no-pager"
systemctl is-active --quiet aegis-node-network.service || warn "Служба aegis-node-network не активна — проверьте systemctl status aegis-node-network"

echo ""
echo -e "${GREEN}======================================================================${NC}"
echo -e "${GREEN}  2-я нода кластера успешно настроена и подключена к Master (${MASTER_IP})!${NC}"
echo -e "${GREEN}======================================================================${NC}"
echo -e "  • Постоянный статический IP:  ${CYAN}${PINNED_HOST_CIDR}${NC} (${ACTIVE_IFACE}, DHCP отключён)"
echo -e "  • Аппаратная виртуализация:   $( [ -e /dev/kvm ] && echo -e "${GREEN}KVM активен (/dev/kvm)${NC}" || echo -e "${YELLOW}Эмуляция QEMU (нет /dev/kvm)${NC}" )"
echo -e "  • Хранилище дисков OpenEBS:   ${CYAN}vg-aegis${NC} ($(vgs --noheadings -o vg_size,vg_free vg-aegis 2>/dev/null | xargs || echo 'готово'))"
echo -e "  • Сквозная сеть ВМ (br-vms):  ${GREEN}VXLAN vxlan-vms -> ${MASTER_IP}:4788 активен${NC}"
echo -e "  • Агент Kubernetes:           ${GREEN}k3s-agent запущен (node-ip=${PINNED_HOST_IP})${NC}"
echo ""
echo -e "  Откройте веб-панель хостинга -> раздел ${CYAN}Kubernetes -> Ноды${NC}: новая нода"
echo -e "  перейдёт в статус ${GREEN}Ready${NC} в течение 20–40 секунд, а Master автоматически"
echo -e "  подключит обратный VXLAN-туннель для прозрачной работы доменов и ВМ."
echo -e "${GREEN}======================================================================${NC}"
