"""Тесты постоянной фиксации статического IP-адреса хоста в install.sh."""

from __future__ import annotations

import os
from pathlib import Path
import shlex
import stat
import subprocess

import yaml


ROOT = Path(__file__).resolve().parents[2]
INSTALL_SH = ROOT / "install.sh"
PYTHON_BIN = os.path.abspath(os.sys.executable)


def _source() -> str:
    return INSTALL_SH.read_text(encoding="utf-8")


def _extract_bash_fn(name: str) -> str:
    src = _source()
    marker = f"{name}() {{"
    start = src.index(marker)
    end = src.index("\n}\n", start) + 3
    # Подменяем системный python3 на интерпретатор виртуального окружения с PyYAML
    return src[start:end].replace("python3 ", f"{shlex.quote(PYTHON_BIN)} ")


def _run_write_netplan(
    np_dir: Path,
    iface: str = "eth0",
    mac: str = "00:15:5d:0a:14:02",
    cidr: str = "10.104.10.20/24",
    gw: str = "10.104.10.1",
    dns_csv: str = "10.104.10.5",
    all_if_csv: str = "eth0",
    onlink: str = "false",
) -> subprocess.CompletedProcess[str]:
    fn = _extract_bash_fn("write_netplan_static_ip")
    cmd = (
        f"set -eo pipefail\n{fn}\n"
        f"write_netplan_static_ip {shlex.quote(str(np_dir))} {shlex.quote(iface)} "
        f"{shlex.quote(mac)} {shlex.quote(cidr)} {shlex.quote(gw)} "
        f"{shlex.quote(dns_csv)} {shlex.quote(all_if_csv)} {shlex.quote(onlink)}"
    )
    return subprocess.run(["bash", "-c", cmd], capture_output=True, text=True, check=True)


def test_install_sh_bash_syntax_and_static_ip_wiring():
    res = subprocess.run(["bash", "-n", str(INSTALL_SH)], capture_output=True, text=True)
    assert res.returncode == 0, res.stderr

    src = _source()
    assert "--lock-ip" in src
    assert "99-aegis-disable-network-config.cfg" in src
    assert "network: {config: disabled}" in src
    assert "/etc/aegis/static-ip.conf" in src
    # Фиксация IP обязана выполняться ДО генерации .env и ДО установки K3s
    assert src.index("\nlock_host_static_ip\n") < src.index("\ngenerate_env_file\n")
    assert src.index("\ngenerate_env_file\n") < src.index("\n    install_k3s\n")


def test_netplan_standard_ubuntu_installer_dhcp_converted_to_static_and_idempotent(tmp_path):
    np_dir = tmp_path / "netplan"
    np_dir.mkdir()
    cfg_file = np_dir / "00-installer-config.yaml"
    cfg_file.write_text(
        yaml.safe_dump({"network": {"version": 2, "ethernets": {"eth0": {"dhcp4": True}}}}),
        encoding="utf-8",
    )
    cfg_file.chmod(0o644)

    r1 = _run_write_netplan(np_dir)
    assert r1.stdout.strip().startswith("UPDATED:")
    assert stat.S_IMODE(cfg_file.stat().st_mode) == 0o600

    parsed = yaml.safe_load(cfg_file.read_text(encoding="utf-8"))
    eth0 = parsed["network"]["ethernets"]["eth0"]
    assert eth0["dhcp4"] is False
    assert eth0["addresses"] == ["10.104.10.20/24"]
    assert eth0["routes"] == [{"to": "default", "via": "10.104.10.1"}]
    assert eth0["nameservers"]["addresses"] == ["10.104.10.5", "8.8.8.8", "1.1.1.1"]

    # Повторный запуск ничего не переписывает
    r2 = _run_write_netplan(np_dir)
    assert r2.stdout.strip() == "UNCHANGED"


def test_netplan_cloud_init_mac_match_preserves_ipv6_and_removes_conflicting_dhcp_file(tmp_path):
    np_dir = tmp_path / "netplan"
    np_dir.mkdir()
    cloud_cfg = np_dir / "50-cloud-init.yaml"
    cloud_cfg.write_text(
        yaml.safe_dump(
            {
                "network": {
                    "version": 2,
                    "ethernets": {
                        "id0": {
                            "match": {"macaddress": "00:15:5D:0A:14:02"},
                            "set-name": "eth0",
                            "dhcp4": True,
                            "addresses": ["2001:db8::42/64"],
                        }
                    },
                }
            }
        ),
        encoding="utf-8",
    )
    dup_cfg = np_dir / "99-leftover-dhcp.yaml"
    dup_cfg.write_text(
        yaml.safe_dump({"network": {"version": 2, "ethernets": {"eth0": {"dhcp4": True}}}}),
        encoding="utf-8",
    )

    _run_write_netplan(np_dir, iface="eth0", mac="00:15:5d:0a:14:02")
    assert not dup_cfg.exists(), "Конфликтующий второй файл с dhcp4: true должен быть удалён"

    parsed = yaml.safe_load(cloud_cfg.read_text(encoding="utf-8"))
    id0 = parsed["network"]["ethernets"]["id0"]
    assert id0["dhcp4"] is False
    assert id0["set-name"] == "eth0"
    assert id0["addresses"] == ["10.104.10.20/24", "2001:db8::42/64"]


def test_netplan_wildcard_glob_single_nic_vs_multi_nic(tmp_path):
    # 1) Одиночный NIC enp0s3 при правиле match.name: "en*"
    np_single = tmp_path / "np_single"
    np_single.mkdir()
    f1 = np_single / "50-cloud-init.yaml"
    f1.write_text(
        yaml.safe_dump({"network": {"version": 2, "ethernets": {"all-en": {"match": {"name": "en*"}, "dhcp4": True}}}}),
        encoding="utf-8",
    )
    _run_write_netplan(np_single, iface="enp0s3", mac="", all_if_csv="enp0s3")
    d1 = yaml.safe_load(f1.read_text(encoding="utf-8"))["network"]["ethernets"]["all-en"]
    assert d1["match"]["name"] == "enp0s3"
    assert d1["dhcp4"] is False
    assert d1["addresses"] == ["10.104.10.20/24"]

    # 2) Сервер с двумя NIC (enp0s3 + enp0s8): all-en остаётся для enp0s8, а для enp0s3 создаётся приоритетный 00-aegis-enp0s3
    np_multi = tmp_path / "np_multi"
    np_multi.mkdir()
    f2 = np_multi / "50-cloud-init.yaml"
    f2.write_text(
        yaml.safe_dump({"network": {"version": 2, "ethernets": {"all-en": {"match": {"name": "en*"}, "dhcp4": True}}}}),
        encoding="utf-8",
    )
    _run_write_netplan(np_multi, iface="enp0s3", mac="", all_if_csv="enp0s3,enp0s8")
    override = np_multi / "01-aegis-static-ip.yaml"
    assert override.exists()
    d_multi = yaml.safe_load(override.read_text(encoding="utf-8"))["network"]["ethernets"]["00-aegis-enp0s3"]
    assert d_multi["match"] == {"name": "enp0s3"}
    assert d_multi["dhcp4"] is False
    # all-en остался нетронутым для второго интерфейса
    assert yaml.safe_load(f2.read_text(encoding="utf-8"))["network"]["ethernets"]["all-en"]["dhcp4"] is True


def test_netplan_cloud_vps_slash32_sets_on_link_route_and_bridge_preserved(tmp_path):
    np_vps = tmp_path / "np_vps"
    np_vps.mkdir()
    _run_write_netplan(np_vps, iface="eth0", cidr="185.177.219.140/32", gw="172.31.1.1")
    created = yaml.safe_load((np_vps / "90-aegis-static-ip.yaml").read_text(encoding="utf-8"))
    route = created["network"]["ethernets"]["eth0"]["routes"][0]
    assert route == {"to": "default", "via": "172.31.1.1", "on-link": True}

    # Проверка сохранения моста br0, если хост выходит наружу через bridge
    np_br = tmp_path / "np_br"
    np_br.mkdir()
    br_file = np_br / "01-bridge.yaml"
    br_file.write_text(
        yaml.safe_dump(
            {
                "network": {
                    "version": 2,
                    "ethernets": {"eno1": {"dhcp4": False}},
                    "bridges": {"br0": {"interfaces": ["eno1"], "dhcp4": True}},
                }
            }
        ),
        encoding="utf-8",
    )
    _run_write_netplan(np_br, iface="br0", cidr="10.104.10.20/24", gw="10.104.10.1")
    br0 = yaml.safe_load(br_file.read_text(encoding="utf-8"))["network"]["bridges"]["br0"]
    assert br0["interfaces"] == ["eno1"]
    assert br0["dhcp4"] is False
    assert br0["addresses"] == ["10.104.10.20/24"]


def test_k3s_ip_pin_fresh_vs_existing_cluster(tmp_path):
    fn = _extract_bash_fn("ensure_k3s_ip_pin")

    fresh_cfg = tmp_path / "fresh" / "config.yaml"
    subprocess.run(
        ["bash", "-c", f"set -e\n{fn}\nensure_k3s_ip_pin {shlex.quote(str(fresh_cfg))} 10.104.10.20 true"],
        check=True,
    )
    d_fresh = yaml.safe_load(fresh_cfg.read_text(encoding="utf-8"))
    assert d_fresh["node-ip"] == "10.104.10.20"
    assert d_fresh["tls-san"] == ["10.104.10.20"]
    assert stat.S_IMODE(fresh_cfg.stat().st_mode) == 0o600

    exist_cfg = tmp_path / "existing" / "config.yaml"
    exist_cfg.parent.mkdir()
    exist_cfg.write_text(yaml.safe_dump({"write-kubeconfig-mode": "0600", "tls-san": ["panel.example.ru"]}), encoding="utf-8")
    subprocess.run(
        ["bash", "-c", f"set -e\n{fn}\nensure_k3s_ip_pin {shlex.quote(str(exist_cfg))} 10.104.10.20 false"],
        check=True,
    )
    d_exist = yaml.safe_load(exist_cfg.read_text(encoding="utf-8"))
    assert "node-ip" not in d_exist
    assert d_exist["write-kubeconfig-mode"] == "0600"
    assert d_exist["tls-san"] == ["panel.example.ru", "10.104.10.20"]


def test_aegis_network_setup_boot_guard_restores_pinned_ip_and_route(tmp_path):
    fn = _extract_bash_fn("write_aegis_network_setup_script")
    net_script = tmp_path / "aegis-network-setup.sh"
    static_conf = tmp_path / "static-ip.conf"
    static_conf.write_text(
        'STATIC_IFACE="eth0"\n'
        'STATIC_IP="10.104.10.20"\n'
        'STATIC_CIDR="10.104.10.20/24"\n'
        'STATIC_GW="10.104.10.1"\n'
        'STATIC_ONLINK="false"\n',
        encoding="utf-8",
    )

    subprocess.run(
        ["bash", "-c", f"set -e\n{fn}\nwrite_aegis_network_setup_script {shlex.quote(str(net_script))} {shlex.quote(str(static_conf))}"],
        check=True,
    )
    assert os.access(net_script, os.X_OK)

    # Подменяем вызовы /sbin/ip, /sbin/sysctl и /sbin/iptables стабами в песочнице для проверки порядка команд
    fake_sbin = tmp_path / "sbin"
    fake_sbin.mkdir()
    log_file = tmp_path / "calls.log"
    fake_ip = fake_sbin / "ip"
    fake_ip.write_text(
        f"""#!/usr/bin/env bash
echo "ip $*" >> {shlex.quote(str(log_file))}
if [ "$1" = "link" ] && [ "$2" = "show" ] && [ "$3" = "eth0" ]; then exit 0; fi
if [ "$1" = "link" ] && [ "$2" = "show" ] && [ "$3" = "br-vms" ]; then exit 1; fi
if [ "$1" = "-4" ] && [ "$2" = "-o" ] && [ "$3" = "addr" ]; then exit 0; fi
if [ "$1" = "-4" ] && [ "$2" = "route" ] && [ "$3" = "show" ]; then exit 0; fi
if [ "$1" = "route" ]; then echo "default via 10.104.10.1 dev eth0"; exit 0; fi
exit 0
""",
        encoding="utf-8",
    )
    fake_ip.chmod(0o755)
    for tool in ("sysctl", "iptables"):
        p = fake_sbin / tool
        p.write_text(f'#!/usr/bin/env bash\necho "{tool} $*" >> {shlex.quote(str(log_file))}\nexit 0\n', encoding="utf-8")
        p.chmod(0o755)

    patched_body = (
        net_script.read_text(encoding="utf-8")
        .replace("/sbin/", f"{fake_sbin}/")
    )
    patched_script = tmp_path / "run-boot-guard.sh"
    patched_script.write_text(patched_body, encoding="utf-8")
    patched_script.chmod(0o755)

    subprocess.run(
        [str(patched_script)],
        check=True,
        env={**os.environ, "PATH": f"{fake_sbin}:{os.environ.get('PATH', '')}"},
    )
    calls = log_file.read_text(encoding="utf-8")
    assert "ip addr add 10.104.10.20/24 dev eth0" in calls
    assert "ip route replace default via 10.104.10.1 dev eth0" in calls
    assert "ip link add br-vms type bridge" in calls
