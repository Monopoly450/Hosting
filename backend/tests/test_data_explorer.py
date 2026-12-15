from __future__ import annotations

import base64
import json
import os
import re
import sys
from types import SimpleNamespace as NS

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from starlette.requests import Request

os.environ.setdefault("ADMIN_TOKEN", "test-admin-token")
os.environ.setdefault("AEGIS_SECRET_KEY", "test-secret-key")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://postgres:postgres@localhost:5432/aegis")
os.environ.setdefault("IMAGES_DIR", "/tmp/aegis-test-images")

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.api import data_explorer as data_explorer_api
from app.core.crypto import decrypt_secret, encrypt_secret
from app.core.database import Base
from app.models.models import (
    AppDeployment,
    Cluster,
    Domain,
    ExternalAgentNode,
    ExternalAgentToken,
    ExternalServer,
    NodeArchitectureSnapshot,
    User,
    UserDatabase,
    UserVolume,
    VMInspectionCredential,
    VMTask,
)
from app.services.data_explorer import (
    collect_via_ssh,
    collect_via_winrm,
    encode_powershell_command,
    extract_kubevirt_hardware_details,
    parse_linux_collector_output,
)
from app.services.ssh_inspector import SSHInspector


SAMPLE_UBUNTU_OUTPUT = """===SECTION:OS===
NAME="Ubuntu"
PRETTY_NAME="Ubuntu 24.04.1 LTS"
ID=ubuntu
VERSION_ID="24.04"
---UNAME---
Linux 6.8.0-49-generic x86_64 GNU/Linux
---HOST---
ubuntu-app-01
---UPTIME---
172900.45 680000.10
---LOAD---
0.42 0.31 0.25 1/312 4821
---VIRT---
kvm
---NESTED---
vmx
---INIT---
systemd
---PKGS---
deb:842
===SECTION:CPU_MEM===
AMD EPYC 7763 64-Core Processor
---CORES---
4
---FREE---
Mem:            8192        3120        2048         120        3024        4750
Swap:           2048         128        1920
---VMSTAT---
 1  0      0 2097152 122880 3096576    0    0     2    14   45   88  18  6 76  0  0
===SECTION:LSBLK===
NAME="vda" KNAME="vda" PKNAME="" TYPE="disk" SIZE="42949672960" FSTYPE="" MOUNTPOINT="" MODEL="VirtIO Block"
NAME="vda1" KNAME="vda1" PKNAME="vda" TYPE="part" SIZE="1073741824" FSTYPE="vfat" MOUNTPOINT="/boot/efi" MODEL=""
NAME="vda2" KNAME="vda2" PKNAME="vda" TYPE="part" SIZE="41875931136" FSTYPE="LVM2_member" MOUNTPOINT="" MODEL=""
NAME="ubuntu--vg-ubuntu--lv" KNAME="dm-0" PKNAME="vda2" TYPE="lvm" SIZE="41875931136" FSTYPE="ext4" MOUNTPOINT="/" MODEL=""
===SECTION:DF===
/dev/mapper/ubuntu--vg-lv   ext4          39900 14200     23900      38% /
/dev/vda1                   vfat           1022    12      1010       2% /boot/efi
===SECTION:STORAGE_POOLS===
LVM|  ubuntu-vg 39.00 0.00 1
===SECTION:NET===
2: eth0    inet 172.20.0.14/16 brd 172.20.255.255 scope global eth0
3: net1    inet 192.168.100.10/24 brd 192.168.100.255 scope global net1
---MACS---
eth0|up|52:54:00:ab:cd:01
net1|up|52:54:00:ab:cd:02
===SECTION:PORTS===
tcp   LISTEN 0      511          0.0.0.0:80         0.0.0.0:*    users:(("nginx",pid=1240,fd=6))
tcp   LISTEN 0      244    192.168.100.10:5432      0.0.0.0:*    users:(("postgres",pid=980,fd=5))
tcp   LISTEN 0      128          0.0.0.0:22         0.0.0.0:*    users:(("sshd",pid=710,fd=3))
===SECTION:SERVICES===
  nginx.service loaded active running A high performance web server and a reverse proxy server
  postgresql.service loaded active running PostgreSQL RDBMS
  docker.service loaded active running Docker Application Container Engine
===SECTION:CONTAINERS===
docker|a1b2c3d4e5f6|redis-cache|redis:7-alpine|running|Up 2 days|0.0.0.0:6379->6379/tcp
===SECTION:PROXMOX_KVM===
===SECTION:K8S===
kube-system coredns-7db6d8ff4d-x92kp 1/1 Running
===SECTION:PROCS===
USER         PID %CPU %MEM    VSZ   RSS TTY      STAT START   TIME COMMAND
postgres     980  4.2  8.5 218400 71200 ?        Ss   Dec02   6:11 /usr/lib/postgresql/16/bin/postgres
===SECTION:TECH===
docker
nginx
postgres
python3
"""


SAMPLE_PROXMOX_ALPINE_OUTPUT = """===SECTION:OS===
PRETTY_NAME="Proxmox Virtual Environment 8.4"
ID=debian
VERSION_ID="12"
---UNAME---
Linux 6.8.12-4-pve x86_64 GNU/Linux
---HOST---
pve-nested-01
---UPTIME---
86400.00 120000.00
---VIRT---
kvm
---NESTED---
svm
---INIT---
openrc
---PKGS---
apk:185
===SECTION:CPU_MEM===
AMD EPYC
---CORES---
8
---FREE---
Mem:           16384        6144        8000         100        2240       10000
---VMSTAT---
 0  0      0 8000000 100000 2240000    0    0     0     0   20   40  10  2 88  0  0
===SECTION:LSBLK===
===SECTION:DF===
===SECTION:STORAGE_POOLS===
ZFS|rpool\t100G\t24G\t76G\tONLINE
===SECTION:NET===
---MACS---
===SECTION:PORTS===
===SECTION:SERVICES===
 sshd                                              [  started  ]
===SECTION:CONTAINERS===
===SECTION:PROXMOX_KVM===
PVE_VER|pve-manager/8.4.1/2a5fa54a (running kernel: 6.8.12-4-pve)
QM|       100 win11-guest          running    8192              64.00 1821
PCT|101        running                 alpine-ct
PVESM|local-lvm        lvmthin   active        62914560       12582912       50331648 20.00%
===SECTION:K8S===
===SECTION:PROCS===
===SECTION:TECH===
pveproxy
qemu-system-x86_64
zfs
"""


SAMPLE_WINDOWS_HYPERV_JSON = {
    "platform": "windows",
    "os_info": {
        "os_name": "Microsoft Windows Server 2022 Datacenter",
        "edition": "ServerDatacenter",
        "version": "10.0.20348",
        "build": "20348",
        "kernel": "NT 10.0.20348",
        "arch": "64-bit",
        "hostname": "WIN-HV-HOST01",
        "domain": "CORP.LOCAL",
        "domain_role": "PrimaryDC",
        "virt_env": "Microsoft Corporation Virtual Machine",
        "nested_virt_supported": True,
        "boot_mode": "UEFI",
        "init_system": "Service Control Manager (SCM)",
        "uptime_sec": 259200,
        "cpu_model": "Intel(R) Xeon(R) Gold 6338 CPU",
        "cpu_cores": 8,
        "cpu_logical": 8,
        "cpu_usage_pct": 18.5,
        "ram_total_mb": 16384,
        "ram_used_mb": 9216,
        "ram_usage_pct": 56.3,
    },
    "roles": [
        {"name": "Hyper-V", "display_name": "Hyper-V"},
        {"name": "AD-Domain-Services", "display_name": "Active Directory Domain Services"},
        {"name": "DNS", "display_name": "DNS Server"},
    ],
    "hyperv": {
        "enabled": True,
        "vmms_status": "Running",
        "host": {
            "vhd_path": "C:\\Users\\Public\\Documents\\Hyper-V\\Virtual Hard Disks",
            "vm_path": "C:\\ProgramData\\Microsoft\\Windows\\Hyper-V",
            "numa_spanning": True,
            "live_migration": True,
            "max_storage_migrations": 2,
        },
        "switches": [
            {"name": "Default Switch", "type": "Internal", "adapter": "", "allow_mgmt_os": True},
            {"name": "Cluster-External-vSwitch", "type": "External", "adapter": "Red Hat VirtIO Ethernet Adapter", "allow_mgmt_os": True},
        ],
        "vms": [
            {
                "name": "AD-Replica-VM01",
                "id": "8e19f02a-1111-2222-3333-444455556666",
                "state": "Running",
                "status": "Operating normally",
                "generation": 2,
                "version": "10.0",
                "cpu_count": 4,
                "cpu_usage_pct": 12,
                "memory_assigned_mb": 4096,
                "memory_startup_mb": 4096,
                "dynamic_memory": True,
                "memory_min_mb": 1024,
                "memory_max_mb": 8192,
                "uptime_sec": 84200,
                "auto_start": "AlwaysStart",
                "checkpoint_type": "Production",
                "notes": "Nested Hyper-V Domain Controller",
                "disks": [
                    {
                        "controller": "SCSI 0:0",
                        "path": "C:\\Hyper-V\\VHDs\\AD-Replica-VM01.vhdx",
                        "vhd_format": "VHDX",
                        "vhd_type": "Dynamic",
                        "file_size_gb": 14.8,
                        "max_size_gb": 60.0,
                        "parent_path": "",
                    }
                ],
                "nics": [
                    {
                        "name": "Network Adapter",
                        "switch_name": "Cluster-External-vSwitch",
                        "mac": "00155D0A1401",
                        "status": "Ok",
                        "ips": ["192.168.100.51"],
                        "vlan_id": 20,
                    }
                ],
                "checkpoints": [
                    {"name": "Before-DC-Promo", "created_at": "2026-12-01 10:15", "type": "Production"}
                ],
                "integration_services": ["Guest Service Interface", "Heartbeat", "Time Synchronization", "VSS"],
            },
            {
                "name": "Win-App-Worker02",
                "id": "8e19f02a-1111-2222-3333-999999999999",
                "state": "Off",
                "status": "Operating normally",
                "generation": 2,
                "version": "10.0",
                "cpu_count": 2,
                "cpu_usage_pct": 0,
                "memory_assigned_mb": 0,
                "memory_startup_mb": 2048,
                "dynamic_memory": False,
                "memory_min_mb": 2048,
                "memory_max_mb": 2048,
                "uptime_sec": 0,
                "disks": [],
                "nics": [],
                "checkpoints": [],
                "integration_services": [],
            },
        ],
    },
    "wsl_distros": [{"name": "Ubuntu-24.04", "state": "Running", "version": "2"}],
    "docker_containers": [],
    "block_devices": [
        {
            "name": "PhysicalDisk0",
            "model": "Red Hat VirtIO SCSI Disk",
            "type": "SSD",
            "bus": "SCSI",
            "health": "Healthy",
            "size_gb": 120.0,
            "partition_style": "GPT",
            "children": [],
        }
    ],
    "filesystems": [
        {"device": "C:", "mount": "C:\\", "label": "System", "fstype": "NTFS", "total_gb": 119.4, "used_gb": 54.2, "free_gb": 65.2, "used_pct": 45.4}
    ],
    "smb_shares": [{"name": "HyperV_ISO", "path": "C:\\ISO", "description": "Shared ISO Library"}],
    "guest_interfaces": [
        {"name": "vEthernet (Cluster-External-vSwitch)", "description": "Hyper-V Virtual Ethernet Adapter", "mac": "52-54-00-AA-BB-CC", "speed_mbps": 10000, "ips": ["192.168.100.11/24"], "gateway": "192.168.100.1"}
    ],
    "listening_ports": [
        {"proto": "tcp", "address": "0.0.0.0", "port": 3389, "pid": 1104, "process": "svchost"},
        {"proto": "tcp", "address": "0.0.0.0", "port": 22, "pid": 2410, "process": "sshd"},
        {"proto": "tcp", "address": "0.0.0.0", "port": 5985, "pid": 4, "process": "System"},
    ],
    "services": [
        {"name": "vmms", "display_name": "Hyper-V Virtual Machine Management", "status": "Running", "start_type": "Automatic"},
        {"name": "sshd", "display_name": "OpenSSH SSH Server", "status": "Running", "start_type": "Automatic"},
    ],
    "processes": [
        {"pid": 1840, "name": "vmwp", "cpu_sec": 340.5, "mem_mb": 4112.0},
        {"pid": 920, "name": "vmms", "cpu_sec": 28.1, "mem_mb": 96.4},
    ],
}


@pytest.fixture()
def explorer_db():
    eng = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(
        bind=eng,
        tables=[
            User.__table__,
            Cluster.__table__,
            VMTask.__table__,
            UserVolume.__table__,
            UserDatabase.__table__,
            AppDeployment.__table__,
            Domain.__table__,
            ExternalServer.__table__,
            VMInspectionCredential.__table__,
            NodeArchitectureSnapshot.__table__,
            ExternalAgentToken.__table__,
            ExternalAgentNode.__table__,
        ],
    )
    Session = sessionmaker(bind=eng)
    sess = Session()
    try:
        yield sess
    finally:
        sess.close()


def test_parse_linux_collector_ubuntu_full_hierarchy():
    snap = parse_linux_collector_output(SAMPLE_UBUNTU_OUTPUT)
    assert snap["platform"] == "linux"
    assert snap["os_info"]["os_name"] == "Ubuntu 24.04.1 LTS"
    assert snap["os_info"]["distro_id"] == "ubuntu"
    assert snap["os_info"]["kernel"] == "6.8.0-49-generic"
    assert snap["os_info"]["init_system"] == "systemd"
    assert snap["os_info"]["nested_virt_supported"] is True
    assert snap["os_info"]["package_manager"] == "deb"
    assert snap["os_info"]["packages_count"] == 842
    assert snap["os_info"]["cpu_usage_pct"] == 24.0

    # Проверяем дерево блочных устройств vda -> vda2 -> lvm
    assert len(snap["block_devices"]) == 1
    vda = snap["block_devices"][0]
    assert vda["name"] == "vda"
    assert len(vda["children"]) == 2
    vda2 = next(c for c in vda["children"] if c["name"] == "vda2")
    assert len(vda2["children"]) == 1
    assert vda2["children"][0]["mountpoint"] == "/"

    # Интерфейсы, порты, контейнеры и роли
    ifaces = {i["name"]: i for i in snap["guest_interfaces"]}
    assert "192.168.100.10/24" in ifaces["net1"]["ips"]
    ports = {p["port"]: p["process"] for p in snap["listening_ports"]}
    assert ports[80] == "nginx"
    assert ports[5432] == "postgres"
    assert len(snap["docker_containers"]) == 1
    assert snap["docker_containers"][0]["name"] == "redis-cache"
    assert len(snap["k8s_pods"]) == 1
    role_names = {r["display_name"] for r in snap["roles"]}
    assert {"Docker Engine", "Nginx Web/Proxy", "PostgreSQL"} <= role_names


def test_parse_linux_collector_alpine_and_proxmox_nested():
    snap = parse_linux_collector_output(SAMPLE_PROXMOX_ALPINE_OUTPUT)
    assert snap["platform"] == "proxmox"
    assert snap["os_info"]["init_system"] == "openrc"
    assert snap["os_info"]["package_manager"] == "apk"
    assert snap["proxmox"]["enabled"] is True
    assert len(snap["proxmox"]["vms"]) == 1
    assert snap["proxmox"]["vms"][0]["name"] == "win11-guest"
    assert len(snap["proxmox"]["lxc"]) == 1
    assert snap["proxmox"]["lxc"][0]["name"] == "alpine-ct"
    assert len(snap["storage_pools"]) == 1
    assert snap["storage_pools"][0]["kind"] == "ZFS Pool"
    assert snap["services"][0]["name"] == "sshd"


def test_collect_via_ssh_windows_openssh_and_hyperv_nested_architecture(monkeypatch):
    executed_cmds: list[str] = []

    class FakeChannel:
        def recv_exit_status(self):
            return 0

    class FakeStream:
        def __init__(self, payload: bytes):
            self._payload = payload
            self.channel = FakeChannel()

        def read(self):
            return self._payload

    class FakeSSHClient:
        def get_transport(self):
            return NS(remote_version="SSH-2.0-OpenSSH_for_Windows_8.6")

        def exec_command(self, cmd, timeout=18):
            executed_cmds.append(cmd)
            return None, FakeStream(json.dumps(SAMPLE_WINDOWS_HYPERV_JSON).encode("utf-8")), FakeStream(b"")

        def close(self):
            pass

    monkeypatch.setattr(SSHInspector, "open", lambda self, timeout=8: (FakeSSHClient(), None))

    method, parsed = collect_via_ssh("192.168.100.11", "Administrator", "WinPass!123")
    assert method == "ssh-windows"
    assert len(executed_cmds) == 1
    assert "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass " in executed_cmds[0]
    assert len(executed_cmds[0]) < 8191

    assert parsed["platform"] == "windows"
    assert parsed["hyperv"]["enabled"] is True
    assert len(parsed["hyperv"]["switches"]) == 2
    assert len(parsed["hyperv"]["vms"]) == 2
    nested_dc = parsed["hyperv"]["vms"][0]
    assert nested_dc["name"] == "AD-Replica-VM01"
    assert nested_dc["generation"] == 2
    assert nested_dc["disks"][0]["vhd_format"] == "VHDX"
    assert nested_dc["nics"][0]["ips"] == ["192.168.100.51"]
    assert nested_dc["checkpoints"][0]["name"] == "Before-DC-Promo"

    # Проверим также, что SSHInspector.inspect() корректно отдаёт метрики для внешних Windows/Hyper-V хостов
    ext_metrics = SSHInspector("192.168.100.11", "Administrator", "WinPass!123").inspect()
    assert ext_metrics["status"] == "Online"
    assert "Windows Server 2022" in ext_metrics["os_name"]
    assert ext_metrics["cpu"]["cores"] == 8
    assert ext_metrics["memory"]["total_mb"] == 16384
    assert ext_metrics["disk"]["total_gb"] == 119.4
    assert ext_metrics["hyperv"]["enabled"] is True


def test_run_winrm_powershell_soap_flow(monkeypatch):
    import httpx

    encoded_json = base64.b64encode(json.dumps(SAMPLE_WINDOWS_HYPERV_JSON).encode("utf-8")).decode("ascii")
    calls = []

    class FakeResponse:
        def __init__(self, status_code: int, text: str):
            self.status_code = status_code
            self.text = text

    class FakeHttpxClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, content, headers):
            xml_str = content.decode("utf-8")
            calls.append(xml_str)
            if "transfer/Create" in xml_str:
                return FakeResponse(
                    200,
                    '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:rsp="http://schemas.microsoft.com/wbem/wsman/1/windows/shell"><s:Body><rsp:Shell><rsp:ShellId>SH-101</rsp:ShellId></rsp:Shell></s:Body></s:Envelope>',
                )
            if "shell/Command" in xml_str:
                return FakeResponse(
                    200,
                    '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:rsp="http://schemas.microsoft.com/wbem/wsman/1/windows/shell"><s:Body><rsp:CommandResponse><rsp:CommandId>CMD-202</rsp:CommandId></rsp:CommandResponse></s:Body></s:Envelope>',
                )
            if "shell/Receive" in xml_str:
                return FakeResponse(
                    200,
                    f'<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:rsp="http://schemas.microsoft.com/wbem/wsman/1/windows/shell"><s:Body><rsp:ReceiveResponse><rsp:Stream Name="stdout">{encoded_json}</rsp:Stream><rsp:CommandState State="http://schemas.microsoft.com/wbem/wsman/1/windows/shell/CommandState/Done"/></rsp:ReceiveResponse></s:Body></s:Envelope>',
                )
            return FakeResponse(
                200,
                '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body/></s:Envelope>',
            )

    # В тесте SOAP Basic заставляем pywinrm бросить транспортную ошибку, чтобы проверить SOAP fallback
    import winrm
    monkeypatch.setattr(winrm, "Session", lambda *a, **kw: (_ for _ in ()).throw(ConnectionError("no ntlm mock")))
    monkeypatch.setattr(httpx, "Client", FakeHttpxClient)

    method, snap = collect_via_winrm("10.10.0.50", "Administrator", "SecretPass", port=5985)
    assert method == "winrm-windows"
    assert snap["platform"] == "windows"
    assert snap["hyperv"]["enabled"] is True
    assert len(calls) == 4  # Create -> Command -> Receive -> Delete


def test_extract_kubevirt_hardware_details():
    raw_vm = {
        "spec": {
            "template": {
                "spec": {
                    "domain": {
                        "machine": {"type": "pc-q35-8.2"},
                        "firmware": {"bootloader": {"efi": {"secureBoot": False}}},
                        "cpu": {"cores": 4, "model": "host-passthrough"},
                        "features": {"hyperv": {"relaxed": {}, "vapic": {}, "spinlocks": {"spinlocks": 8191}}},
                        "devices": {
                            "disks": [{"name": "rootdisk", "bootOrder": 1, "disk": {"bus": "sata"}}],
                            "interfaces": [
                                {"name": "default", "masquerade": {}},
                                {"name": "cluster-net", "bridge": {}},
                            ],
                        },
                    },
                    "networks": [
                        {"name": "default", "pod": {}},
                        {"name": "cluster-net", "multus": {"networkName": "cnet-prod"}},
                    ],
                    "volumes": [{"name": "rootdisk", "dataVolume": {"name": "win-hv-dv"}}],
                }
            }
        }
    }
    raw_vmi = {
        "status": {
            "phase": "Running",
            "nodeName": "host-node-1",
            "interfaces": [
                {"name": "default", "ipAddress": "10.42.0.99", "mac": "52:54:00:11:22:33"},
                {"name": "cluster-net", "ipAddress": "192.168.100.11", "mac": "52:54:00:11:22:44"},
            ],
            "volumeStatus": [
                {"name": "vol-shared-1", "hotplugVolume": {}, "target": "sda", "persistentVolumeClaimInfo": {"claimName": "pvc-shared-1"}}
            ],
            "guestOSInfo": {"prettyName": "Windows Server 2022", "kernelRelease": "20348"},
        }
    }
    hw = extract_kubevirt_hardware_details(raw_vm, raw_vmi)
    assert hw["firmware"] == "UEFI (OVMF)"
    assert hw["machine_type"] == "pc-q35-8.2"
    assert set(hw["hyperv_enlightenments"]) == {"relaxed", "vapic", "spinlocks"}
    assert len(hw["disks"]) == 2
    assert any(d["hotplug"] and d["claim"] == "pvc-shared-1" for d in hw["disks"])
    assert any(n["network"] == "multus:cnet-prod" and n["ip"] == "192.168.100.11" for n in hw["nics"])
    assert hw["guest_agent"]["connected"] is True


def test_data_explorer_api_overview_clusters_credentials_and_rbac(explorer_db, monkeypatch):
    monkeypatch.setattr(explorer_db, "close", lambda: None)
    monkeypatch.setattr(data_explorer_api, "SessionLocal", lambda: explorer_db)

    admin = User(username="admin", password_hash="h", role="admin")
    student = User(username="student1", password_hash="h", role="student")
    explorer_db.add_all([admin, student])
    explorer_db.commit()

    cluster = Cluster(name="corp-cluster", network_name="cnet-corp", owner_id=admin.id)
    student_cluster = Cluster(name="lab-cluster", network_name="cnet-lab", owner_id=student.id)
    explorer_db.add_all([cluster, student_cluster])
    explorer_db.commit()

    vm_ubuntu = VMTask(
        name="ubuntu-node",
        os_type="ubuntu",
        cpu_cores=4,
        memory_gb=8,
        disk_gb=40,
        status="Running",
        owner_id=admin.id,
        cluster_id=cluster.id,
        static_ip="192.168.100.10",
        vm_password=encrypt_secret("ubuntu-pass"),
    )
    vm_win = VMTask(
        name="win-hyperv-node",
        os_type="windows",
        cpu_cores=8,
        memory_gb=16,
        disk_gb=120,
        status="Running",
        owner_id=admin.id,
        cluster_id=cluster.id,
        static_ip="192.168.100.11",
    )
    vm_student = VMTask(
        name="student-alpine",
        os_type="alpine",
        cpu_cores=2,
        memory_gb=2,
        disk_gb=20,
        status="Running",
        owner_id=student.id,
        cluster_id=student_cluster.id,
        static_ip="192.168.100.10",
        vm_password=encrypt_secret("alpine-pass"),
    )
    explorer_db.add_all([vm_ubuntu, vm_win, vm_student])
    explorer_db.commit()

    vol = UserVolume(owner_id=admin.id, name="shared-data", size_gb=50, attached_vm_id=vm_ubuntu.id, status="Attached")
    udb = UserDatabase(owner_id=admin.id, db_name="corp_pg", db_type="postgres", db_user="u", db_password=encrypt_secret("p"), associated_vm_id=vm_ubuntu.id)
    dom = Domain(owner_id=admin.id, domain="app.byteburners.ru", target_type="vm", target_id=vm_ubuntu.id, target_port=80, verification_token="tok", ownership_ok=True, dns_ok=True, ssl_ok=True, ssl_status="active")
    ext_srv = ExternalServer(id="ext-uuid-1", name="Ext-HV-Server", host="10.99.0.5", port=22, username="Administrator", password=encrypt_secret("ext-pass"))
    explorer_db.add_all([vol, udb, dom, ext_srv])
    explorer_db.commit()

    # Мокаем collect_via_ssh для мгновенного возврата слепков Ubuntu и Windows+Hyper-V
    def fake_collect_ssh(host, username, password, **kwargs):
        if host in ("192.168.100.11", "10.99.0.5") or kwargs.get("os_hint") == "windows":
            return "ssh-windows", SAMPLE_WINDOWS_HYPERV_JSON
        return "ssh-linux", parse_linux_collector_output(SAMPLE_UBUNTU_OUTPUT)

    monkeypatch.setattr("app.services.data_explorer.collect_via_ssh", fake_collect_ssh)

    fake_req = Request({"type": "http", "method": "POST", "path": "/api/data-explorer/collect", "headers": [(b"host", b"unic.byteburners.ru")]})

    # 1. Проверяем изоляцию RBAC: студент видит только свой кластер и свою ВМ
    student_overview = data_explorer_api.get_data_explorer_overview(fake_req, live=False, current_user=student)
    assert [n["name"] for n in student_overview["nodes"]] == ["student-alpine"]
    assert [c["name"] for c in student_overview["clusters"]] == ["lab-cluster"]

    # Студенту запрещён доступ к чужой ВМ и к внешним серверам
    with pytest.raises(HTTPException) as exc_vm:
        data_explorer_api.trigger_data_collection(
            fake_req,
            data_explorer_api.CollectRequest(node_key="vm:win-hyperv-node"),
            current_user=student,
        )
    assert exc_vm.value.status_code == 403

    with pytest.raises(HTTPException) as exc_ext:
        data_explorer_api.upsert_node_credentials(
            fake_req,
            data_explorer_api.CredentialUpdateRequest(node_key=f"ext:{ext_srv.id}", username="root", password="x"),
            current_user=student,
        )
    assert exc_ext.value.status_code == 403

    # 2. Сохраняем гостевые учётные данные для Windows Hyper-V ВМ под админом (с шифрованием и живым опросом)
    cred_res = data_explorer_api.upsert_node_credentials(
        fake_req,
        data_explorer_api.CredentialUpdateRequest(
            node_key="vm:win-hyperv-node",
            protocol="ssh",
            username="Administrator",
            password="WinHyperVPassword!2026",
            port=22,
            collect_now=True,
        ),
        current_user=admin,
    )
    cred_row = explorer_db.query(VMInspectionCredential).filter_by(node_key="vm:win-hyperv-node").first()
    assert cred_row is not None
    assert cred_row.password != "WinHyperVPassword!2026"
    assert decrypt_secret(cred_row.password) == "WinHyperVPassword!2026"
    assert cred_res["node"]["collect_status"] == "ok"
    assert cred_res["node"]["collector_method"] == "ssh-windows"
    assert cred_res["node"]["guest_snapshot"]["hyperv"]["enabled"] is True

    # 3. Запускаем полный живой сбор по всей инфраструктуре под админом
    full_overview = data_explorer_api.trigger_data_collection(
        fake_req,
        data_explorer_api.CollectRequest(silent=True),
        current_user=admin,
    )
    assert fake_req.state.skip_auto_notification is True
    summary = full_overview["summary"]
    assert summary["total_nodes"] == 4  # ubuntu-node, win-hyperv-node, student-alpine, ext:1
    assert summary["deep_inspected_nodes"] == 4
    assert summary["nested_hyperv_vms"] == 4  # 2 на win-hyperv-node + 2 на Ext-HV-Server
    assert summary["nested_containers"] >= 2

    corp_cluster = next(c for c in full_overview["clusters"] if c["name"] == "corp-cluster")
    assert corp_cluster["nodes_count"] == 2
    assert "Hyper-V" in corp_cluster["detected_roles"]
    assert "PostgreSQL" in corp_cluster["detected_roles"]

    ubuntu_out = next(n for n in full_overview["nodes"] if n["name"] == "ubuntu-node")
    assert ubuntu_out["attached_volumes"][0]["name"] == "shared-data"
    assert ubuntu_out["bound_databases"][0]["name"] == "corp_pg"
    assert ubuntu_out["bound_domains"][0]["domain"] == "app.byteburners.ru"
    assert any("Вложенные гипервизоры" in l["layer"] for l in cred_res["node"]["architecture_layers"])

    # 4. Удаление кастомных учётных данных
    del_res = data_explorer_api.delete_node_credentials("vm:win-hyperv-node", current_user=admin)
    assert del_res["status"] == "deleted"
    assert explorer_db.query(VMInspectionCredential).filter_by(node_key="vm:win-hyperv-node").first() is None


def test_windows_winrm_ntlm_russian_admin_and_rdp_port_guard(explorer_db, monkeypatch):
    """Проверяет реальный кейс windows22: указан порт RDP 33002 + русская Windows Server с учёткой Администратор."""
    import winrm

    monkeypatch.setattr(explorer_db, "close", lambda: None)
    monkeypatch.setattr(data_explorer_api, "SessionLocal", lambda: explorer_db)

    admin = User(username="admin", password_hash="h", role="admin")
    explorer_db.add(admin)
    explorer_db.commit()

    vm_win22 = VMTask(
        name="windows22",
        os_type="windows",
        cpu_cores=4,
        memory_gb=8,
        disk_gb=60,
        status="Running",
        owner_id=admin.id,
        static_ip="10.42.0.74",
        ports_config=json.dumps([{"ext_port": 33002, "int_port": 3389, "name": "RDP"}]),
    )
    explorer_db.add(vm_win22)
    explorer_db.commit()

    attempted_endpoints: list[tuple[str, str]] = []

    class FakeWinRMSession:
        def __init__(self, endpoint, auth, **kwargs):
            self.endpoint = endpoint
            self.user, self.pw = auth
            assert kwargs.get("transport") == "ntlm"

        def run_cmd(self, cmd_line):
            attempted_endpoints.append((self.endpoint, self.user))
            assert len(cmd_line) < 8191
            if "Администратор" not in self.user:
                raise RuntimeError("401 Unauthorized: the specified credentials were rejected by the server")
            return NS(
                status_code=0,
                std_out=json.dumps(SAMPLE_WINDOWS_HYPERV_JSON).encode("utf-8"),
                std_err=b"",
            )

    monkeypatch.setattr(winrm, "Session", FakeWinRMSession)

    fake_req = Request({"type": "http", "method": "POST", "path": "/api/data-explorer/credentials", "headers": [(b"host", b"unic.byteburners.ru")]})
    res = data_explorer_api.upsert_node_credentials(
        fake_req,
        data_explorer_api.CredentialUpdateRequest(
            node_key="vm:windows22",
            protocol="auto",
            username="Administrator",
            password="ValidPassword123!",
            port=33002,  # пользователь случайно указал внешний RDP-порт
            host_override="10.42.0.74",
            collect_now=True,
        ),
        current_user=admin,
    )

    assert res["node"]["collect_status"] == "ok"
    assert res["node"]["collector_method"] == "winrm-ntlm"
    # Убеждаемся, что порт RDP 33002 был отфильтрован и использован стандартный WinRM 5985
    assert any(ep == "http://10.42.0.74:5985/wsman" and "Администратор" in usr for ep, usr in attempted_endpoints)


def test_external_agent_scripts_push_report_and_error_diagnostics(explorer_db, monkeypatch):
    """Проверяет генерацию скриптов .ps1 / .sh, приём отчёта с другого ПК и выявление ошибок («где ошибка»)."""
    from app.services.data_explorer import ensure_agent_token, ingest_agent_report, parse_linux_collector_output

    monkeypatch.setattr(explorer_db, "close", lambda: None)
    monkeypatch.setattr(data_explorer_api, "SessionLocal", lambda: explorer_db)

    admin = User(username="admin", password_hash="h", role="admin")
    explorer_db.add(admin)
    explorer_db.commit()

    tok = ensure_agent_token(explorer_db, admin.id)
    assert tok.startswith("agk_")

    fake_req = Request({"type": "http", "method": "GET", "path": "/api/data-explorer/agent/install.ps1", "headers": [(b"host", b"unic.byteburners.ru")]})
    ps1_resp = data_explorer_api.download_windows_agent_script(
        fake_req, token=tok, loop=0, vm_name="", label="Домашний Hyper-V", base_url="", download=1
    )
    ps1_text = ps1_resp.body.decode("utf-8")
    # Критично для Windows PowerShell 5.1: файл .ps1 обязан быть строго 7-bit ASCII,
    # чтобы отсутствие BOM в Windows-1251 никогда не ломало парсер кавычек!
    assert all(ord(ch) < 128 for ch in ps1_text)
    assert ps1_resp.headers.get("content-disposition") == 'attachment; filename="install.ps1"'
    # Проверяем, что внутри Base64 лежит полный UTF-8 коллектор с токеном и Get-VMSwitch
    b64_joined = "".join(re.findall(r"'([A-Za-z0-9+/=]+)'", ps1_text))
    decoded_inner = base64.b64decode(b64_joined).decode("utf-8")
    assert tok in decoded_inner
    assert "Get-VMSwitch" in decoded_inner

    sh_resp = data_explorer_api.download_linux_agent_script(
        fake_req, token=tok, loop=30, vm_name="", label="Офисный Ubuntu", base_url="", download=1
    )
    assert tok in sh_resp.body.decode("utf-8")
    assert "systemctl --failed" in sh_resp.body.decode("utf-8")

    # Имитируем отправку отчёта с внешнего Windows Hyper-V ПК с реальными ошибками (диск заполнен + ошибка Hyper-V + упавшая служба)
    broken_win_payload = json.loads(json.dumps(SAMPLE_WINDOWS_HYPERV_JSON))
    broken_win_payload["machine_id"] = "UUID-HOME-HV-99"
    broken_win_payload["filesystems"][0]["used_pct"] = 95.2
    broken_win_payload["diagnostics"] = [
        {
            "severity": "critical",
            "layer": "hyperv",
            "component": "Диск VHDX (AD-Replica-VM01)",
            "title": "Не найден файл виртуального диска VHDX",
            "message": "Отсутствует C:\\Hyper-V\\VHDs\\missing.vhdx",
            "fix_hint": "Проверьте хранилище Hyper-V",
        },
        {
            "severity": "error",
            "layer": "services",
            "component": "Служба Spooler",
            "title": "Остановлена автозапускаемая служба Print Spooler",
            "message": "Статус Stopped",
            "fix_hint": "Start-Service Spooler",
        },
    ]

    ing = ingest_agent_report(
        explorer_db,
        token_str=tok,
        snapshot=broken_win_payload,
        client_ip="95.165.10.20",
        label="Домашний Hyper-V Сервер",
    )
    assert ing["status"] == "ok"
    assert ing["issues_count"] >= 3  # VHDX + Spooler + 95.2% заполнение диска C:\

    # Имитируем Linux отчёт с упавшим systemd юнитом и аварийным Docker контейнером
    broken_linux_raw = SAMPLE_UBUNTU_OUTPUT + "\n===SECTION:DIAG===\nMACHINE_ID|ubuntu-office-77\nFAILED_UNIT|nginx.service loaded failed failed A high performance web server\n"
    linux_snap = parse_linux_collector_output(broken_linux_raw)
    linux_snap["docker_containers"].append({
        "engine": "docker",
        "id": "dead11",
        "name": "broken-worker",
        "image": "app:latest",
        "state": "exited",
        "status": "Exited (137) 3 minutes ago",
        "ports": "",
    })
    ing_lin = ingest_agent_report(
        explorer_db,
        token_str=tok,
        snapshot=linux_snap,
        client_ip="95.165.10.21",
        label="Офисный Ubuntu Сервер",
    )
    assert ing_lin["issues_count"] >= 2

    overview = data_explorer_api.get_data_explorer_overview(fake_req, live=False, current_user=admin)
    assert overview["summary"]["agent_nodes"] == 2
    assert overview["summary"]["total_issues"] >= 5
    hv_ext = next(n for n in overview["nodes"] if n["name"] == "Домашний Hyper-V Сервер")
    assert hv_ext["source"] == "agent"
    assert any(i["layer"] == "hyperv" for i in hv_ext["issues"])
    assert any(i["layer"] == "storage" for i in hv_ext["issues"])


def test_ad_domain_controller_agent_report_and_ps51_scalar_normalization(explorer_db, monkeypatch):
    """Проверяет кейс контроллера домена AD (KARIMOV) без Hyper-V и развёртывание одиночных объектов PowerShell 5.1 в списки."""
    from app.services.data_explorer import (
        WINDOWS_POWERSHELL_COLLECTOR_SCRIPT,
        encode_powershell_command,
        ensure_agent_token,
        ingest_agent_report,
    )

    monkeypatch.setattr(explorer_db, "close", lambda: None)
    monkeypatch.setattr(data_explorer_api, "SessionLocal", lambda: explorer_db)

    # Сжатая команда коллектора для WinRM/SSH обязана укладываться в лимит cmd.exe (< 8191)
    assert len(encode_powershell_command(WINDOWS_POWERSHELL_COLLECTOR_SCRIPT)) < 8191

    admin = User(username="admin", password_hash="h", role="admin")
    explorer_db.add(admin)
    explorer_db.commit()

    tok = ensure_agent_token(explorer_db, admin.id)
    fake_req = Request({"type": "http", "method": "GET", "path": "/api/data-explorer/agent/install.ps1", "headers": [(b"host", b"panel.unic.byteburners.ru")]})
    ps1_resp = data_explorer_api.download_windows_agent_script(
        fake_req, token=tok, loop=0, vm_name="", label="", base_url="", download=1
    )
    ps1_text = ps1_resp.body.decode("utf-8")
    assert all(ord(ch) < 128 for ch in ps1_text)
    decoded_inner = base64.b64decode("".join(re.findall(r"'([A-Za-z0-9+/=]+)'", ps1_text))).decode("utf-8")
    # В install.ps1 обязаны присутствовать чистые .NET и ADSI резервы, работающие даже при Restricted GPO
    assert "[IO.DriveInfo]::GetDrives()" in decoded_inner
    assert "[Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()" in decoded_inner
    assert "netstat.exe -ano -p tcp" in decoded_inner
    assert "DirectoryServices.DirectorySearcher" in decoded_inner

    # Имитируем слепок PowerShell 5.1 с одиночными словарями вместо списков (без обёртки массив)
    karimov_ad_payload = {
        "platform": "windows",
        "machine_id": "KARIMOV-DC-GUID-01",
        "os_info": {
            "os_name": "Microsoft Windows Server 2022 Standard",
            "version": "10.0.20348",
            "build": "20348",
            "kernel": "NT 10.0.20348",
            "arch": "64-bit",
            "hostname": "KARIMOV",
            "domain": "KARIMOV.LOCAL",
            "domain_role": "Active Directory DC",
            "boot_mode": "UEFI",
            "uptime_sec": 432000,
            "cpu_model": "Intel(R) Xeon(R) E-2336 CPU @ 2.90GHz",
            "cpu_cores": 6,
            "cpu_logical": 12,
            "cpu_usage_pct": 9.4,
            "ram_total_mb": 32768,
            "ram_used_mb": 11200,
            "ram_usage_pct": 34.2,
        },
        # Намеренно передаём одиночные словари (как делает PowerShell 5.1 ConvertTo-Json для 1 элемента)
        "roles": {"name": "AD-Domain-Services", "display_name": "Active Directory (AD DS)"},
        "domain_services": {
            "enabled": True,
            "is_domain_controller": True,
            "domain_name": "karimov.local",
            "forest_name": "karimov.local",
            "pdc_owner": "dc01.karimov.local",
            "ntds_status": "Running",
            "dns_status": "Running",
            "kdc_status": "Running",
            "dfsr_status": "Running",
            "users_count": 48,
            "computers_count": 19,
            "groups_count": 26,
            "ous_count": 5,
            "domain_controllers": {"name": "KARIMOV.karimov.local", "ip": "10.104.10.5", "site": "Default-First-Site-Name"},
            "ous": "Workstations",
            "computers": {"name": "BUH-PC01", "dns_name": "buh-pc01.karimov.local", "os": "Windows 10 Pro"},
            "dns_zones": {"name": "karimov.local", "type": "AD-Primary"},
        },
        "hyperv": {"enabled": False, "vmms_status": "NotInstalled", "switches": [], "vms": []},
        "block_devices": {"name": "Disk 0", "model": "Samsung SSD 980 PRO 1TB", "bus": "NVMe", "size_gb": 931.5, "health": "Healthy"},
        "filesystems": {"device": "C:", "mount": "C:\\", "fstype": "NTFS", "total_gb": 930.8, "used_gb": 214.5, "used_pct": 23.0},
        "shares": {"name": "SYSVOL", "path": "C:\\Windows\\SYSVOL\\sysvol", "description": "Logon server share"},
        "guest_interfaces": {
            "name": "Ethernet0",
            "description": "Intel I210 Gigabit",
            "state": "Up",
            "mac": "00-1B-21-AA-BB-CC",
            "ips": "10.104.10.5/24",
            "gateways": "10.104.10.1",
            "dns_servers": "127.0.0.1",
        },
        "listening_ports": {"proto": "tcp", "address": "0.0.0.0", "port": 389, "pid": 712, "process": "lsass"},
        "services": {"name": "NTDS", "display_name": "Active Directory Domain Services", "status": "running"},
        "processes": {"pid": "712", "name": "lsass", "mem_mb": 642.5},
        "diagnostics": {
            "severity": "error",
            "layer": "ad",
            "component": "DNS-Server-Service (4013)",
            "title": "DNS Server · EventID 4013",
            "message": "Ожидание начальной синхронизации каталога AD DS",
            "fix_hint": "Event Viewer -> DNS Server",
        },
    }

    ing = ingest_agent_report(explorer_db, token_str=tok, snapshot=karimov_ad_payload, client_ip="10.104.10.5")
    assert ing["status"] == "ok"
    assert ing["hostname"] == "KARIMOV"
    assert ing["issues_count"] == 1

    overview = data_explorer_api.get_data_explorer_overview(fake_req, live=False, current_user=admin)
    node = next(n for n in overview["nodes"] if n["name"] == "KARIMOV")
    snap = node["guest_snapshot"]
    assert isinstance(snap["roles"], list) and len(snap["roles"]) == 1
    assert isinstance(snap["filesystems"], list) and snap["filesystems"][0]["mount"] == "C:\\"
    assert isinstance(snap["smb_shares"], list) and snap["smb_shares"][0]["name"] == "SYSVOL"
    assert snap["guest_interfaces"][0]["ips"] == ["10.104.10.5/24"]
    assert snap["guest_interfaces"][0]["gateways"] == ["10.104.10.1"]
    assert snap["domain_services"]["is_domain_controller"] is True
    assert snap["domain_services"]["dns_zones"][0]["name"] == "karimov.local"
    assert snap["domain_services"]["computers"][0]["name"] == "BUH-PC01"
    assert any(l["kind"] == "ad" for l in node["architecture_layers"])
    # Проверяем привязку порта 389 к службе NTDS
    assert snap["services"][0]["name"] == "NTDS"
    assert 389 in snap["services"][0]["ports"]


def test_services_port_enrichment_failed_units_and_agent_live_refresh(explorer_db, monkeypatch, tmp_path):
    """Проверяет:
    1) Связку служб с портами/памятью и подъём упавших служб наверх со сводкой services_summary;
    2) Генерацию скриптов в режиме автообновления (loop=30) и фоновой службы (service=1);
    3) Механизм «Обновить сейчас» (/agent/refresh -> /agent/poll -> сброс флага после отчёта).
    """
    from app.services import data_explorer as de_svc
    from app.services.data_explorer import ensure_agent_token, ingest_agent_report, parse_linux_collector_output

    monkeypatch.setattr(explorer_db, "close", lambda: None)
    monkeypatch.setattr(data_explorer_api, "SessionLocal", lambda: explorer_db)
    monkeypatch.setattr(de_svc, "_AGENT_REFRESH_STATE_FILE", str(tmp_path / "agent-refresh.json"))
    de_svc._agent_refresh_mem.clear()

    admin = User(username="admin", password_hash="h", role="admin")
    explorer_db.add(admin)
    explorer_db.commit()

    tok = ensure_agent_token(explorer_db, admin.id)
    fake_req = Request({"type": "http", "method": "GET", "path": "/api/data-explorer", "headers": [(b"host", b"home.merch-tu.ru")]})

    # 1. Проверяем скрипт фоновой службы для Windows (чистый ASCII + ByteBurners-Hosting-Agent) и Linux (systemd)
    ps1_svc = data_explorer_api.download_windows_agent_script(
        fake_req, token=tok, loop=30, service=1, vm_name="", label="Office-DC", base_url="", download=0
    ).body.decode("utf-8")
    assert all(ord(ch) < 128 for ch in ps1_svc)
    decoded_ps1 = base64.b64decode("".join(re.findall(r"'([A-Za-z0-9+/=]+)'", ps1_svc))).decode("utf-8")
    assert "ByteBurners-Hosting-Agent" in decoded_ps1
    assert "/api/data-explorer/agent/poll" in decoded_ps1

    sh_svc = data_explorer_api.download_linux_agent_script(
        fake_req, token=tok, loop=30, service=1, vm_name="", label="Prod-Web", base_url="", download=0
    ).body.decode("utf-8")
    assert "byteburners-agent.service" in sh_svc
    assert "/api/data-explorer/agent/poll" in sh_svc

    # 2. Проверяем разбор Linux слепка с упавшим сервисом, портами и шлюзом
    raw_linux = (
        SAMPLE_UBUNTU_OUTPUT.replace(
            "net1|up|52:54:00:ab:cd:02",
            "net1|up|52:54:00:ab:cd:02\n---ROUTES---\nDEFROUTE|default via 172.20.0.1 dev eth0 proto static\nDNS|8.8.8.8",
        )
        + "\n===SECTION:DIAG===\nMACHINE_ID|prod-web-42\nAGENT_META|30|service\n"
        + "FAILED_UNIT|redis-server.service loaded failed failed Advanced key-value store\n"
    )
    snap = de_svc.normalize_guest_snapshot(parse_linux_collector_output(raw_linux))
    assert snap["services_summary"]["failed"] == 1
    assert snap["services_summary"]["with_ports"] >= 2
    assert snap["services"][0]["name"] == "redis-server"
    assert snap["services"][0]["is_healthy"] is False
    nginx_sv = next(s for s in snap["services"] if s["name"] == "nginx")
    pg_sv = next(s for s in snap["services"] if s["name"] == "postgresql")
    assert 80 in nginx_sv["ports"]
    assert 5432 in pg_sv["ports"]
    eth0_ifc = next(i for i in snap["guest_interfaces"] if i["name"] == "eth0")
    assert eth0_ifc["gateways"] == ["172.20.0.1"]
    assert "8.8.8.8" in eth0_ifc["dns_servers"]

    # 3. Отправляем отчёт, затем нажимаем «Обновить сейчас» и проверяем /agent/poll
    ing = ingest_agent_report(explorer_db, token_str=tok, snapshot=snap, client_ip="10.10.0.42", label="Prod-Web")
    node_key = ing["node_key"]

    poll0 = data_explorer_api.poll_agent_refresh_endpoint(fake_req, token=tok, machine_id="prod-web-42")
    assert poll0["refresh_now"] is False

    ref_res = data_explorer_api.request_remote_agent_refresh_endpoint(
        fake_req, data_explorer_api.CollectRequest(node_key=node_key), current_user=admin
    )
    assert node_key in ref_res["flagged_nodes"]

    poll1 = data_explorer_api.poll_agent_refresh_endpoint(fake_req, token=tok, machine_id="prod-web-42")
    assert poll1["refresh_now"] is True

    # Как только агент прислал свежий слепок — флаг внеочередного опроса сбрасывается
    ingest_agent_report(explorer_db, token_str=tok, snapshot=snap, client_ip="10.10.0.42", label="Prod-Web")
    poll2 = data_explorer_api.poll_agent_refresh_endpoint(fake_req, token=tok, machine_id="prod-web-42")
    assert poll2["refresh_now"] is False

    overview = data_explorer_api.get_data_explorer_overview(fake_req, live=False, current_user=admin)
    assert overview["summary"]["failed_services"] == 1
    pw_node = next(n for n in overview["nodes"] if n["node_key"] == node_key)
    assert pw_node["agent_loop_seconds"] == 30
    assert pw_node["agent_mode"] == "service"


def test_panel_dynamic_agent_interval_control_and_short_script_urls(explorer_db, monkeypatch, tmp_path):
    """Проверяет короткие ссылки /agent/win/{token}, /agent/linux/{token} и смену частоты 15/30/60 сек прямо из панели."""
    from app.services import data_explorer as de_svc
    from app.services.data_explorer import ensure_agent_token, ingest_agent_report

    monkeypatch.setattr(explorer_db, "close", lambda: None)
    monkeypatch.setattr(data_explorer_api, "SessionLocal", lambda: explorer_db)
    monkeypatch.setattr(de_svc, "_AGENT_REFRESH_STATE_FILE", str(tmp_path / "agent-refresh-dyn.json"))
    de_svc._agent_refresh_mem.clear()

    admin = User(username="admin", password_hash="h", role="admin")
    explorer_db.add(admin)
    explorer_db.commit()

    tok = ensure_agent_token(explorer_db, admin.id)
    fake_req = Request({"type": "http", "method": "GET", "path": "/api/data-explorer", "headers": [(b"host", b"home.merch-tu.ru")]})

    # 1. Короткие ссылки возвращают чистый ASCII .ps1 и .sh с динамическим чтением interval_seconds
    win_short = data_explorer_api.download_windows_smart_agent_short(fake_req, token=tok).body.decode("utf-8")
    assert all(ord(ch) < 128 for ch in win_short)
    decoded_win = base64.b64decode("".join(re.findall(r"'([A-Za-z0-9+/=]+)'", win_short))).decode("utf-8")
    assert "interval_seconds" in decoded_win
    assert "ByteBurners-Hosting-Agent" in decoded_win
    assert "$IsAdmin" in decoded_win

    lin_short = data_explorer_api.download_linux_smart_agent_short(fake_req, token=tok).body.decode("utf-8")
    assert "interval_seconds" in lin_short
    assert "byteburners-agent.service" in lin_short

    # 2. Подключаем внешний ПК (по умолчанию 30 сек)
    snap = json.loads(json.dumps(SAMPLE_WINDOWS_HYPERV_JSON))
    snap["machine_id"] = "OFFICE-PC-01"
    snap["agent_meta"] = {"loop_seconds": 30, "mode": "service"}
    ing = ingest_agent_report(explorer_db, token_str=tok, snapshot=snap, client_ip="10.10.1.50", label="Офисный ПК")
    node_key = ing["node_key"]
    assert ing["interval_seconds"] == 30

    # 3. Меняем частоту отправки прямо в панели на 15 сек для этого ПК
    upd15 = data_explorer_api.update_agent_interval_endpoint(
        fake_req,
        data_explorer_api.AgentIntervalRequest(node_key=node_key, interval_seconds=15),
        current_user=admin,
    )
    assert upd15["interval_seconds"] == 15
    assert node_key in upd15["flagged_nodes"]

    # Агент на следующем тике /agent/poll сразу видит refresh_now=True и interval_seconds=15
    poll15 = data_explorer_api.poll_agent_refresh_endpoint(fake_req, token=tok, machine_id="OFFICE-PC-01")
    assert poll15["refresh_now"] is True
    assert poll15["interval_seconds"] == 15

    # И в обзоре панели сразу отображается 15 сек
    node_in_ov = next(n for n in upd15["overview"]["nodes"] if n["node_key"] == node_key)
    assert node_in_ov["agent_loop_seconds"] == 15

    # 4. Переключаем глобально на 60 сек для всех подключённых компьютеров
    upd60 = data_explorer_api.update_agent_interval_endpoint(
        fake_req,
        data_explorer_api.AgentIntervalRequest(node_key=None, interval_seconds=60),
        current_user=admin,
    )
    assert upd60["overview"]["agent_default_interval"] == 60
    poll60 = data_explorer_api.poll_agent_refresh_endpoint(fake_req, token=tok, machine_id="OFFICE-PC-01")
    assert poll60["interval_seconds"] == 60

    # 5. Ставим на паузу (0 сек)
    upd0 = data_explorer_api.update_agent_interval_endpoint(
        fake_req,
        data_explorer_api.AgentIntervalRequest(node_key=node_key, interval_seconds=0),
        current_user=admin,
    )
    assert upd0["interval_seconds"] == 0
    poll0 = data_explorer_api.poll_agent_refresh_endpoint(fake_req, token=tok, machine_id="OFFICE-PC-01")
    assert poll0["interval_seconds"] == 0


def test_windows_ps51_parser_safety_and_macos_darwin_full_telemetry():
    """Регрессионный тест:
    1) В сгенерированном install.ps1 отсутствуют конструкции (switch ...), (if ...), = switch, = try,
       которые вызывают ParseException в Windows PowerShell 5.1;
    2) Вывод macOS (Darwin: sw_vers, sysctl, vm_stat, df -kP apfs, ifconfig, lsof, launchctl)
       разбирается в полный слепок с CPU, ОЗУ, диском, IP, портами, службами и процессами.
    """
    from app.services.data_explorer import (
        build_linux_agent_script,
        build_windows_agent_script,
        normalize_guest_snapshot,
        parse_linux_collector_output,
    )

    ps1 = build_windows_agent_script("https://home.merch-tu.ru", "agk_ps51", loop_seconds=30, install_service=True)
    assert all(ord(c) < 128 for c in ps1)
    inner_ps = base64.b64decode("".join(re.findall(r"'([A-Za-z0-9+/=]+)'", ps1))).decode("utf-8")
    for idx, line in enumerate(inner_ps.splitlines(), 1):
        assert not re.search(r"(?<!\$)\(\s*(if|switch|foreach|for|while|try)\b", line), f"PS 5.1 paren statement at line {idx}: {line}"
        assert not re.search(r"=\s*(switch|try|foreach|for|while)\b", line), f"PS 5.1 assign statement at line {idx}: {line}"

    sh_mac = build_linux_agent_script("https://home.merch-tu.ru", "agk_mac", loop_seconds=30, install_service=True)
    assert "ru.byteburners.agent.plist" in sh_mac

    sample_macos_raw = """===SECTION:OS===
NAME="macOS"
VERSION_ID="15.3.1"
PRETTY_NAME="macOS 15.3.1 (24D70)"
ID="macos"
---UNAME---
Darwin 24.3.0 arm64
---HOST---
MacBook-Pro.local
---UPTIME---
86400
---LOAD---
1.85 1.62 1.40
---VIRT---
none
---NESTED---
hv
---INIT---
launchd
---PKGS---
brew:42
===SECTION:CPU_MEM===
Apple M3 Pro
---CORES---
12
---FREE---
Mem: 16384 9820
---VMSTAT---
MAC_CPU|18.4
===SECTION:LSBLK===
NAME="disk3" KNAME="disk3" PKNAME="" SIZE="500107862016" TYPE="disk" FSTYPE="apfs" MOUNTPOINT="/" MODEL="APPLE SSD AP0512Z"
===SECTION:DF===
/dev/disk3s1s1 apfs 476940 198400 278540 41% /
===SECTION:NET===
lo0: flags=8049<UP,LOOPBACK,RUNNING,MULTICAST> mtu 16384
	inet 127.0.0.1 netmask 0xff000000
en0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
	ether aa:bb:cc:11:22:33
	inet 192.168.1.45 netmask 0xffffff00 broadcast 192.168.1.255
	status: active
---MACS---
---ROUTES---
DEFROUTE|default via 192.168.1.1 dev en0
DNS|1.1.1.1
===SECTION:PORTS===
LSOF|node|4310|*:3000
LSOF|postgres|1920|127.0.0.1:5432
===SECTION:SERVICES===
LAUNCHD|homebrew.mxcl.postgresql|running|1920|0
LAUNCHD|com.company.broken-agent|failed|0|78
===SECTION:PROCS===
USER               PID  %CPU %MEM      VSZ    RSS   TT  STAT STARTED      TIME COMMAND
admin             4310  12.4  3.1 41002000 512000   ??  S    10:00AM   1:12.00 /opt/homebrew/bin/node server.js
===SECTION:TECH===
node
postgres
python3
===SECTION:DIAG===
MACHINE_ID|MAC-IOPLATFORM-UUID-001
AGENT_META|30|service
"""
    snap = normalize_guest_snapshot(parse_linux_collector_output(sample_macos_raw))
    assert snap["os_info"]["os_name"] == "macOS 15.3.1 (24D70)"
    assert snap["os_info"]["cpu_model"] == "Apple M3 Pro"
    assert snap["os_info"]["cpu_cores"] == 12
    assert snap["os_info"]["cpu_usage_pct"] == 18.4
    assert snap["os_info"]["ram_total_mb"] == 16384
    assert snap["os_info"]["ram_used_mb"] == 9820
    assert len(snap["block_devices"]) == 1 and snap["block_devices"][0]["model"] == "APPLE SSD AP0512Z"
    assert len(snap["filesystems"]) == 1 and snap["filesystems"][0]["total_gb"] > 450
    assert snap["guest_interfaces"][0]["name"] == "en0"
    assert "192.168.1.45/24" in snap["guest_interfaces"][0]["ips"]
    assert snap["guest_interfaces"][0]["gateways"] == ["192.168.1.1"]
    assert {p["port"] for p in snap["listening_ports"]} == {3000, 5432}
    assert snap["services_summary"]["failed"] == 1
    assert snap["processes"][0]["mem_mb"] == 500.0


def test_windows_agent_tls13_curl_fallback_and_candidate_urls(explorer_db, monkeypatch):
    """Проверяет защиту Windows-агента от ошибки Schannel/прокси ('Базовое соединение закрыто'):
    1) Наличие curl.exe --ssl-no-revoke с обходом и учётом системного прокси + сохранение SystemDefault (TLS 1.3);
    2) Передачу panel_candidate_urls (домен + прямой IP :8000 / :8443) в /api/data-explorer и /agent/config.
    """
    from app.services.data_explorer import build_windows_agent_script, ensure_agent_token

    monkeypatch.setattr(explorer_db, "close", lambda: None)
    monkeypatch.setattr(data_explorer_api, "SessionLocal", lambda: explorer_db)
    monkeypatch.setenv("AEGIS_HOST_IP", "192.168.31.10")

    admin = User(username="admin", password_hash="h", role="admin")
    explorer_db.add(admin)
    explorer_db.commit()
    ensure_agent_token(explorer_db, admin.id)

    fake_req = Request({
        "type": "http",
        "method": "GET",
        "path": "/api/data-explorer",
        "scheme": "https",
        "headers": [(b"host", b"panel.unic.byteburners.ru")],
    })
    overview = data_explorer_api.get_data_explorer_overview(fake_req, live=False, current_user=admin)
    assert overview["panel_url"] == "https://panel.unic.byteburners.ru"
    assert "https://panel.unic.byteburners.ru" in overview["panel_candidate_urls"]
    assert "http://192.168.31.10:8000" in overview["panel_candidate_urls"]
    assert "https://192.168.31.10:8443" in overview["panel_candidate_urls"]

    cfg = data_explorer_api.get_agent_config(fake_req, current_user=admin)
    assert cfg["panel_candidate_urls"] == overview["panel_candidate_urls"]

    ps1 = build_windows_agent_script("https://panel.unic.byteburners.ru", cfg["token"], loop_seconds=30, install_service=True)
    assert all(ord(c) < 128 for c in ps1)
    inner_ps = base64.b64decode("".join(re.findall(r"'([A-Za-z0-9+/=]+)'", ps1))).decode("utf-8")
    assert "--ssl-no-revoke" in inner_ps
    assert "CheckCertificateRevocationList = $false" in inner_ps
    assert "GetSystemWebProxy()" in inner_ps
    assert "New-Object System.Net.WebProxy" in inner_ps
    assert "http://192.168.31.10:8000/api/data-explorer/agent/report" in inner_ps
    assert "https://192.168.31.10:8443/api/data-explorer/agent/report" in inner_ps






