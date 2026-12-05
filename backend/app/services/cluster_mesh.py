"""Автоматическая сшивка сети ВМ (br-vms VXLAN L2) между Master и Worker нодами
и генерация готового скрипта подключения 2-й (и последующих) нод кластера."""
from __future__ import annotations

import hashlib
import hmac
import logging
import os
from pathlib import Path
import shlex
import subprocess
import time
from typing import Any, Optional

from kubernetes import client as k8s_sdk

from app.core.config import settings

logger = logging.getLogger("app.services.cluster_mesh")

_LAST_MESH_SYNC_TS: float = 0.0
_LAST_WORKER_IPS: tuple[str, ...] = ()


def _find_node2_script_path() -> Path:
    candidates = (
        Path("/app/repo/scripts/bootstrap-cluster-node2.sh"),
        Path(__file__).resolve().parents[3] / "scripts" / "bootstrap-cluster-node2.sh",
    )
    for p in candidates:
        if p.is_file():
            return p
    raise FileNotFoundError("Файл scripts/bootstrap-cluster-node2.sh не найден.")


def compute_cluster_join_key(k3s_token: str) -> str:
    secret = (os.getenv("AEGIS_SECRET_KEY") or settings.ADMIN_TOKEN or "aegis-cluster").encode("utf-8")
    digest = hmac.new(secret, f"node2-join:{k3s_token.strip()}".encode("utf-8"), hashlib.sha256).hexdigest()
    return f"cjk_{digest[:32]}"


def verify_cluster_join_key(provided_key: str, k3s_token: str) -> bool:
    if not provided_key or not k3s_token:
        return False
    expected = compute_cluster_join_key(k3s_token)
    return hmac.compare_digest(provided_key.strip(), expected)


def read_k3s_join_info(k8s=None) -> dict[str, Any]:
    """Читает токен присоединения K3s на Master-хосте, IP Master-ноды и точную версию K3s."""
    nsenter = ["nsenter", "--target", "1", "--mount", "--uts", "--ipc", "--net", "--pid", "sh", "-c"]
    token: Optional[str] = None
    try:
        res = subprocess.run(
            nsenter + ["cat /var/lib/rancher/k3s/server/node-token"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if res.returncode == 0 and res.stdout.strip():
            token = res.stdout.strip()
    except Exception as exc:
        logger.debug(f"read_k3s_join_info token: {exc}")

    master_ip: Optional[str] = (os.getenv("AEGIS_HOST_IP") or "").strip() or None
    k3s_version = "v1.36.5+k3s1"
    if k8s is not None:
        try:
            ver = k8s_sdk.VersionApi(k8s.api_client).get_code()
            if ver and ver.git_version and ver.git_version.startswith("v"):
                k3s_version = ver.git_version
        except Exception:
            pass
        try:
            nodes = k8s.core_api.list_node().items
            master_node = next(
                (
                    n for n in nodes
                    if any("control-plane" in k or "master" in k for k in (n.metadata.labels or {}))
                ),
                nodes[0] if nodes else None,
            )
            if master_node:
                k8s_ip = next(
                    (a.address for a in (master_node.status.addresses or []) if a.type == "InternalIP"),
                    None,
                )
                if k8s_ip:
                    master_ip = k8s_ip
        except Exception:
            pass

    return {
        "available": token is not None,
        "token": token,
        "master_ip": master_ip,
        "k3s_version": k3s_version,
        "join_key": compute_cluster_join_key(token) if token else None,
    }


def _bash_set_default(var: str, value: str) -> str:
    """Генерирует безопасное присвоение значения по умолчанию в bash БЕЗ вложения
    одинарных кавычек shlex.quote внутрь двойных кавычек (иначе пустая строка ''
    превращалась бы в литерал из двух символов кавычек)."""
    return f'[ -z "${{{var}:-}}" ] && {var}={shlex.quote(value)} || true'


def build_node2_join_script(
    *,
    master_ip: str,
    join_token: str,
    k3s_version: str = "v1.36.5+k3s1",
    lvm_gb: int = 40,
    disk: str = "",
    node_name: str = "",
    skip_static_ip: bool = False,
) -> str:
    """Формирует готовый автономный bash-скрипт подключения 2-й ноды с уже вшитыми
    параметрами кластера и автоматической фиксацией статического IP."""
    raw_script = _find_node2_script_path().read_text(encoding="utf-8")
    env_inject = "\n".join([
        "# --- Автоматически подставленные параметры кластера с Master-ноды ---",
        _bash_set_default("AEGIS_MASTER_IP", master_ip.strip()),
        _bash_set_default("AEGIS_JOIN_TOKEN", join_token.strip()),
        _bash_set_default("INSTALL_K3S_VERSION", k3s_version.strip()),
        _bash_set_default("AEGIS_LVM_POOL_GB", str(int(max(10, min(4000, lvm_gb))))),
        _bash_set_default("AEGIS_LVM_DISK", disk.strip()),
        _bash_set_default("AEGIS_NODE_NAME", node_name.strip()),
        _bash_set_default("AEGIS_SKIP_STATIC_IP", "true" if skip_static_ip else "false"),
        'set -- --yes "$@"',
        "# --------------------------------------------------------------------",
    ])
    marker = "set -Eeuo pipefail\n"
    if marker in raw_script:
        return raw_script.replace(marker, marker + "\n" + env_inject + "\n", 1)
    return env_inject + "\n" + raw_script


def extract_cluster_mesh_ips(nodes: list[Any]) -> tuple[Optional[str], list[str]]:
    """Возвращает (master_internal_ip, [worker_internal_ips]) по списку Kubernetes Node."""
    master_ip: Optional[str] = None
    all_ips: list[tuple[str, bool]] = []
    for n in nodes or []:
        labels = (getattr(getattr(n, "metadata", None), "labels", None) or {})
        is_master = any("control-plane" in k or "master" in k for k in labels)
        addrs = getattr(getattr(n, "status", None), "addresses", None) or []
        ip_val = next((a.address for a in addrs if a.type == "InternalIP" and a.address), None)
        if not ip_val:
            continue
        if is_master and master_ip is None:
            master_ip = ip_val
        all_ips.append((ip_val, is_master))

    if master_ip is None and all_ips:
        master_ip = all_ips[0][0]

    worker_ips = sorted({ip for ip, _ in all_ips if ip and ip != master_ip})
    return master_ip, worker_ips


def reconcile_master_vxlan_mesh(k8s, *, force: bool = False) -> dict[str, Any]:
    """Гарантирует, что на Master-ноде поднят VXLAN-интерфейс `vxlan-vms` (VNI 4200, UDP 4788)
    внутри моста `br-vms` с FDB-записями до всех Worker-нод кластера.

    Благодаря этому единая подсеть 172.20.0.0/24 прозрачно растягивается между нодами:
    Caddy-домены, проброс портов, SSH-консоль и живая миграция работают для ВМ на 2-й ноде
    без ручной настройки маршрутизации.
    """
    global _LAST_MESH_SYNC_TS, _LAST_WORKER_IPS

    if os.environ.get("PYTEST_CURRENT_TEST") and not force:
        return {"active": False, "worker_ips": []}

    try:
        nodes = k8s.core_api.list_node().items
    except Exception as exc:
        logger.debug(f"reconcile_master_vxlan_mesh list_node: {exc}")
        return {"active": False, "worker_ips": []}

    master_ip, worker_ips = extract_cluster_mesh_ips(nodes)
    if not master_ip or not worker_ips:
        return {"active": False, "master_ip": master_ip, "worker_ips": []}

    now = time.monotonic()
    worker_tuple = tuple(worker_ips)
    if not force and worker_tuple == _LAST_WORKER_IPS and (now - _LAST_MESH_SYNC_TS) < 30.0:
        return {"active": True, "master_ip": master_ip, "worker_ips": worker_ips, "cached": True}

    peers_space = " ".join(shlex.quote(ip) for ip in worker_ips)
    m_ip_q = shlex.quote(master_ip)
    shell_script = f"""
set -e
M_IP={m_ip_q}
IFACE=$(/sbin/ip -4 -o addr show | awk -v ip="$M_IP" '$4 ~ "^"ip"/" {{print $2; exit}}')
[ -z "$IFACE" ] && IFACE=$(/sbin/ip -4 route show default | awk '{{for(i=1;i<=NF;i++) if($i=="dev") {{print $(i+1); exit}}}}')
[ -n "$IFACE" ] || exit 0

/sbin/ip link show br-vms >/dev/null 2>&1 || /sbin/ip link add br-vms type bridge
/sbin/ip link set br-vms up

if ! /sbin/ip link show vxlan-vms >/dev/null 2>&1; then
    /sbin/ip link add vxlan-vms type vxlan id 4200 local "$M_IP" dev "$IFACE" dstport 4788 2>/dev/null || true
fi
/sbin/ip link set vxlan-vms master br-vms 2>/dev/null || true
/sbin/ip link set vxlan-vms up 2>/dev/null || true

EXISTING_FDB=$(/sbin/bridge fdb show dev vxlan-vms 2>/dev/null || true)
for PEER in {peers_space}; do
    if ! printf '%s\\n' "$EXISTING_FDB" | grep -qF "dst $PEER"; then
        /sbin/bridge fdb append 00:00:00:00:00:00 dev vxlan-vms dst "$PEER" 2>/dev/null || true
    fi
done

/sbin/iptables -t mangle -C FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu >/dev/null 2>&1 || \
    /sbin/iptables -t mangle -A FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || true

if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    ufw allow 4788/udp >/dev/null 2>&1 || true
    ufw allow 8472/udp >/dev/null 2>&1 || true
    ufw allow 6443/tcp >/dev/null 2>&1 || true
fi
"""
    try:
        nsenter = ["nsenter", "--target", "1", "--mount", "--uts", "--ipc", "--net", "--pid", "sh", "-c", shell_script]
        res = subprocess.run(nsenter, capture_output=True, text=True, timeout=8)
        if res.returncode == 0:
            _LAST_MESH_SYNC_TS = now
            _LAST_WORKER_IPS = worker_tuple
            return {"active": True, "master_ip": master_ip, "worker_ips": worker_ips}
    except Exception as exc:
        logger.warning(f"Не удалось синхронизировать VXLAN-мост на Master-ноде: {exc}")

    return {"active": False, "master_ip": master_ip, "worker_ips": worker_ips}
