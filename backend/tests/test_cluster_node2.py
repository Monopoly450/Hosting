"""Тесты скрипта 2-й ноды кластера (bootstrap-cluster-node2.sh), фиксации статического IP,
межнодовой VXLAN-сети br-vms, однокомандной генерации скрипта и мультинодовой ёмкости."""
from __future__ import annotations

import os
from pathlib import Path
import shlex
import stat
import subprocess
from types import SimpleNamespace as NS

from fastapi import HTTPException
import pytest
import yaml

from app.api import kubernetes as k8s_api
from app.core.capacity import ensure_host_capacity
from app.services.cluster_mesh import (
    build_node2_join_script,
    compute_cluster_join_key,
    extract_cluster_mesh_ips,
    verify_cluster_join_key,
)

ROOT = Path(__file__).resolve().parents[2]
NODE2_SH = ROOT / "scripts" / "bootstrap-cluster-node2.sh"
PYTHON_BIN = os.path.abspath(os.sys.executable)


def _node2_src() -> str:
    return NODE2_SH.read_text(encoding="utf-8")


def _extract_fn(name: str) -> str:
    src = _node2_src()
    marker = f"{name}() {{"
    start = src.index(marker)
    end = src.index("\n}\n", start) + 3
    return src[start:end].replace("python3 ", f"{shlex.quote(PYTHON_BIN)} ")


def test_node2_script_syntax_and_strict_step_order():
    res = subprocess.run(["bash", "-n", str(NODE2_SH)], capture_output=True, text=True)
    assert res.returncode == 0, res.stderr

    src = _node2_src()
    main_flow = src[src.index("# ШАГ 1.") :]
    # Критический порядок команд в основном потоке выполнения:
    # 1. Отключение swap и настройка KVM
    # 2. Установка python3-yaml / lvm2 / thin-provisioning-tools / CNI ДО работы с Netplan YAML и LVM
    # 3. Постоянная фиксация статического IP ДО проверки связи и установки K3s
    # 4. Настройка пула vg-aegis и моста br-vms + VXLAN ДО запуска k3s-agent
    idx_swap = main_flow.index("swapoff -a")
    idx_apt = main_flow.index("python3 python3-yaml")
    idx_lock_ip = main_flow.index("\nlock_node2_static_ip\n")
    idx_master_check = main_flow.index("https://${MASTER_IP}:6443/cacerts")
    idx_lvm = main_flow.index("\nsetup_node2_lvm_pool\n")
    idx_net_svc = main_flow.index("systemctl enable --now aegis-node-network.service")
    idx_k3s_join = main_flow.index("\ninstall_k3s_worker_agent\n")

    assert idx_swap < idx_apt < idx_lock_ip < idx_master_check < idx_lvm < idx_net_svc < idx_k3s_join


def test_node2_static_ip_netplan_k3s_pin_and_vxlan_bridge_no_arp_conflict(tmp_path):
    np_dir = tmp_path / "netplan"
    np_dir.mkdir()
    np_cfg = np_dir / "00-installer-config.yaml"
    np_cfg.write_text(
        yaml.safe_dump({"network": {"version": 2, "ethernets": {"ens3": {"dhcp4": True}}}}),
        encoding="utf-8",
    )

    fn_np = _extract_fn("write_netplan_static_ip")
    r_np = subprocess.run(
        [
            "bash",
            "-c",
            f"set -eo pipefail\n{fn_np}\nwrite_netplan_static_ip {shlex.quote(str(np_dir))} ens3 00:15:5d:01:02:03 10.104.10.21/24 10.104.10.1 10.104.10.1 ens3 false",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    assert r_np.stdout.strip().startswith("UPDATED:")
    assert stat.S_IMODE(np_cfg.stat().st_mode) == 0o600
    parsed_np = yaml.safe_load(np_cfg.read_text(encoding="utf-8"))
    ens3 = parsed_np["network"]["ethernets"]["ens3"]
    assert ens3["dhcp4"] is False
    assert ens3["addresses"] == ["10.104.10.21/24"]

    # Проверяем закрепление node-ip и max-pods в /etc/rancher/k3s/config.yaml
    k3s_cfg = tmp_path / "k3s-config.yaml"
    fn_k3s = _extract_fn("ensure_k3s_agent_config")
    subprocess.run(
        [
            "bash",
            "-c",
            f"set -eo pipefail\n{fn_k3s}\nensure_k3s_agent_config {shlex.quote(str(k3s_cfg))} 10.104.10.21 worker-node-2",
        ],
        check=True,
    )
    parsed_k3s = yaml.safe_load(k3s_cfg.read_text(encoding="utf-8"))
    assert parsed_k3s["node-ip"] == "10.104.10.21"
    assert parsed_k3s["node-name"] == "worker-node-2"
    assert "max-pods=250" in parsed_k3s["kubelet-arg"]

    # Проверяем скрипт aegis-node-network.sh: на 2-й ноде НЕ должен назначаться 172.20.0.1/24 (он на Master!),
    # но обязан подниматься vxlan-vms (VNI 4200, dstport 4788) внутри br-vms + TCPMSS clamp
    net_sh = tmp_path / "aegis-node-network.sh"
    fn_net = _extract_fn("write_node2_network_service_script")
    subprocess.run(
        [
            "bash",
            "-c",
            f"set -eo pipefail\n{fn_net}\nwrite_node2_network_service_script {shlex.quote(str(net_sh))} /etc/aegis/static-ip.conf /etc/aegis/cluster-node2.conf",
        ],
        check=True,
    )
    net_txt = net_sh.read_text(encoding="utf-8")
    assert "172.20.0.1/24" not in net_txt or "# Важно: 172.20.0.1/24" in net_txt
    assert "ip addr add 172.20.0.1" not in net_txt
    assert "vxlan id 4200" in net_txt
    assert "dstport 4788" in net_txt
    assert "--clamp-mss-to-pmtu" in net_txt
    assert subprocess.run(["bash", "-n", str(net_sh)]).returncode == 0


def test_one_click_join_script_endpoint_and_node_cordon_guard(monkeypatch):
    fake_tok = "K10abcdef1234567890::server:secret"
    key = compute_cluster_join_key(fake_tok)
    assert verify_cluster_join_key(key, fake_tok) is True
    assert verify_cluster_join_key("cjk_wrong", fake_tok) is False

    generated = build_node2_join_script(
        master_ip="10.104.10.20",
        join_token=fake_tok,
        k3s_version="v1.36.5+k3s1",
        lvm_gb=80,
        disk="",
        node_name="",
    )
    assert "10.104.10.20" in generated
    assert fake_tok in generated
    assert "AEGIS_LVM_POOL_GB=80" in generated
    chk = subprocess.run(["bash", "-n"], input=generated, text=True, capture_output=True)
    assert chk.returncode == 0, chk.stderr

    # Выполняем блок переменных в реальном bash: пустой disk='' НЕ должен превращаться в литерал "''",
    # а токен и версия K3s НЕ должны получать лишние одинарные кавычки.
    header_only = generated.split("# --------------------------------------------------------------------")[0]
    eval_probe = (
        header_only
        + '\nprintf "%s|%s|%s|%s|%s" "$AEGIS_MASTER_IP" "$AEGIS_JOIN_TOKEN" "$INSTALL_K3S_VERSION" "$AEGIS_LVM_DISK" "$AEGIS_NODE_NAME"\n'
    )
    ev = subprocess.run(["bash"], input=eval_probe, text=True, capture_output=True, check=True)
    assert ev.stdout == f"10.104.10.20|{fake_tok}|v1.36.5+k3s1||"

    monkeypatch.setattr(
        k8s_api,
        "read_k3s_join_info",
        lambda k8s=None: {
            "available": True,
            "token": fake_tok,
            "master_ip": "10.104.10.20",
            "k3s_version": "v1.36.5+k3s1",
            "join_key": key,
        },
    )

    with pytest.raises(HTTPException) as bad_exc:
        k8s_api.download_node2_join_script(key="cjk_invalid")
    assert bad_exc.value.status_code == 401

    resp = k8s_api.download_node2_join_script(key=key, lvm_gb=80, download=1)
    assert resp.status_code == 200
    assert resp.headers.get("content-disposition") == 'attachment; filename="bootstrap-cluster-node2.sh"'

    # Проверяем extract_cluster_mesh_ips и защиту Cordon на единственной Ready-ноде
    n1 = NS(
        metadata=NS(name="node-1", labels={"node-role.kubernetes.io/control-plane": "true"}),
        spec=NS(unschedulable=False),
        status=NS(
            conditions=[NS(type="Ready", status="True")],
            addresses=[NS(type="InternalIP", address="10.104.10.20")],
        ),
    )
    n2 = NS(
        metadata=NS(name="node-2", labels={}),
        spec=NS(unschedulable=False),
        status=NS(
            conditions=[NS(type="Ready", status="True")],
            addresses=[NS(type="InternalIP", address="10.104.10.21")],
        ),
    )
    m_ip, w_ips = extract_cluster_mesh_ips([n1, n2])
    assert m_ip == "10.104.10.20"
    assert w_ips == ["10.104.10.21"]

    patched = []

    class FakeK8sSingle:
        core_api = NS(
            list_node=lambda: NS(items=[n1]),
            patch_node=lambda name, body: patched.append((name, body)),
        )

    monkeypatch.setattr(k8s_api, "K8sClient", FakeK8sSingle)
    with pytest.raises(HTTPException) as cordon_exc:
        k8s_api.toggle_node_scheduling("node-1", k8s_api.NodeScheduleRequest(schedulable=False))
    assert cordon_exc.value.status_code == 400

    class FakeK8sMulti:
        core_api = NS(
            list_node=lambda: NS(items=[n1, n2]),
            patch_node=lambda name, body: patched.append((name, body)),
        )

    monkeypatch.setattr(k8s_api, "K8sClient", FakeK8sMulti)
    res_cordon = k8s_api.toggle_node_scheduling("node-2", k8s_api.NodeScheduleRequest(schedulable=False))
    assert res_cordon["schedulable"] is False
    assert patched == [("node-2", {"spec": {"unschedulable": True}})]


def test_multinode_capacity_expands_cluster_pool_and_guards_single_node_max(monkeypatch):
    monkeypatch.setattr(
        "app.core.capacity.host_totals",
        lambda: {"cpu": 10, "ram_gb": 16.0, "ram_used_gb": 2.0, "disk_gb": 200.0, "disk_free_gb": 180.0},
    )

    class _FakeVM:
        def __init__(self, cpu, ram, disk):
            self.cpu_cores, self.memory_gb, self.disk_gb, self.status = cpu, ram, disk, "Running"

    class _FakeQ:
        def __init__(self, rows):
            self._r = rows

        def all(self):
            return self._r

        def count(self):
            return len(self._r)

    class _FakeDb:
        def __init__(self, vms):
            self._vms = vms

        def query(self, model):
            return _FakeQ(self._vms if getattr(model, "__name__", "") == "VMTask" else [])

    db = _FakeDb([_FakeVM(8, 8, 100)])

    # Без 2-й ноды: занято 8 ядер из 10 -> запрос ещё 6 ядер отклонён
    with pytest.raises(HTTPException):
        ensure_host_capacity(db, cpu_cores=6, memory_gb=4, disk_gb=40, k8s=None)

    # Присоединяем Ready 2-ю ноду (8 ядер, 16 GiB RAM, 200 GiB диска)
    n1 = NS(
        metadata=NS(name="node-1", labels={"node-role.kubernetes.io/control-plane": "true"}),
        spec=NS(unschedulable=False),
        status=NS(
            conditions=[NS(type="Ready", status="True")],
            allocatable={"cpu": "10", "memory": "16Gi", "ephemeral-storage": "180Gi"},
            capacity={"cpu": "10", "memory": "16Gi", "ephemeral-storage": "200Gi"},
        ),
    )
    n2 = NS(
        metadata=NS(name="node-2", labels={}),
        spec=NS(unschedulable=False),
        status=NS(
            conditions=[NS(type="Ready", status="True")],
            allocatable={"cpu": "8", "memory": "16Gi", "ephemeral-storage": "180Gi"},
            capacity={"cpu": "8", "memory": "16Gi", "ephemeral-storage": "200Gi"},
        ),
    )
    fake_k8s = NS(
        core_api=NS(list_node=lambda: NS(items=[n1, n2])),
        custom_api=NS(list_cluster_custom_object=lambda **kw: {"items": []}),
    )

    # Суммарно в кластере стало 18 ядер (свободно 10) -> ВМ на 6 ядер проходит!
    ensure_host_capacity(db, cpu_cores=6, memory_gb=4, disk_gb=40, k8s=fake_k8s)

    # Но одна ВМ на 12 ядер больше самой крупной одиночной ноды (10 ядер) -> честный отказ
    with pytest.raises(HTTPException) as big_vm_exc:
        ensure_host_capacity(_FakeDb([]), cpu_cores=12, memory_gb=4, disk_gb=20, k8s=fake_k8s)
    assert "одной ноды" in big_vm_exc.value.detail
