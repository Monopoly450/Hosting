"""Тесты распределённого пула Longhorn, живой миграции KubeVirt (LiveMigration),
безопасного переноса RWO-дисков между нодами, релокации БД и Drain нод."""
from __future__ import annotations

import os
import subprocess
from types import SimpleNamespace

import pytest
from kubernetes.client.rest import ApiException

from app.api.vms import VMCreationRequest, generate_linux_manifest, generate_windows_manifest
from app.core.capacity import is_longhorn_storage_class, storage_backend_totals
from app.core.k8s_client import K8sClient as RealK8sCls
from app.services.longhorn_pool import read_longhorn_pool_status
from app.services.vm_relocate import (
    drain_cluster_node,
    read_vm_migration_info,
    relocate_private_db_to_node,
    relocate_vm_to_node,
)


REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
LONGHORN_SCRIPT = os.path.join(REPO_ROOT, "scripts", "install-longhorn-storage.sh")


def _make_node(name: str, ip: str, *, ready: bool = True, unschedulable: bool = False):
    return SimpleNamespace(
        metadata=SimpleNamespace(name=name, labels={}),
        spec=SimpleNamespace(unschedulable=unschedulable),
        status=SimpleNamespace(
            conditions=[SimpleNamespace(type="Ready", status="True" if ready else "False")],
            addresses=[SimpleNamespace(type="InternalIP", address=ip)],
            capacity={"cpu": "8", "memory": "16Gi", "ephemeral-storage": "200Gi"},
            allocatable={"cpu": "8", "memory": "16Gi", "ephemeral-storage": "180Gi"},
        ),
    )


class FakeK8sForRelocation:
    def __init__(self, *, longhorn_installed: bool = True, nodes=None):
        self.nodes = nodes if nodes is not None else [
            _make_node("node-1", "192.168.1.10"),
            _make_node("node-2", "192.168.1.11"),
        ]
        self.longhorn_installed = longhorn_installed
        self.vms: dict[str, dict] = {}
        self.vmis: dict[str, dict] = {}
        self.dvs: dict[str, dict] = {}
        self.pvcs: dict[str, object] = {}
        self.migrations: list[dict] = []
        self.node_patches: list[tuple[str, dict]] = []
        self.deploy_patches: list[tuple[str, dict]] = []
        self.started_vms: list[str] = []
        self.stopped_vms: list[str] = []

        parent = self

        class StorageApi:
            def list_storage_class(self):
                if not parent.longhorn_installed:
                    return SimpleNamespace(items=[])
                return SimpleNamespace(items=[
                    SimpleNamespace(
                        metadata=SimpleNamespace(name="longhorn"),
                        provisioner="driver.longhorn.io",
                        parameters={"numberOfReplicas": "1", "migratable": "true"},
                    ),
                    SimpleNamespace(
                        metadata=SimpleNamespace(name="longhorn-ha"),
                        provisioner="driver.longhorn.io",
                        parameters={"numberOfReplicas": "2", "migratable": "true"},
                    ),
                ])

        class CoreApi:
            def list_node(self):
                return SimpleNamespace(items=parent.nodes)

            def patch_node(self, name, body):
                parent.node_patches.append((name, body))
                for n in parent.nodes:
                    if n.metadata.name == name and "spec" in body:
                        n.spec.unschedulable = bool(body["spec"].get("unschedulable"))

            def read_namespaced_persistent_volume_claim(self, name, namespace):
                if name not in parent.pvcs:
                    raise ApiException(status=404, reason="Not Found")
                return parent.pvcs[name]

            def delete_namespaced_persistent_volume_claim(self, name, namespace):
                parent.pvcs.pop(name, None)

            def list_namespaced_pod(self, namespace, label_selector=None):
                return SimpleNamespace(items=getattr(parent, "pods", []))

        class AppsApi:
            def patch_namespaced_deployment(self, name, namespace, body):
                parent.deploy_patches.append((name, body))

        class CustomApi:
            def list_namespaced_custom_object(self, group, version, namespace, plural):
                if plural == "nodes" and group == "longhorn.io":
                    if not parent.longhorn_installed:
                        raise ApiException(status=404, reason="Not Found")
                    gib = 1024 ** 3
                    return {
                        "items": [
                            {
                                "metadata": {"name": "node-1"},
                                "spec": {"allowScheduling": True},
                                "status": {
                                    "conditions": [{"type": "Ready", "status": "True"}],
                                    "diskStatus": {
                                        "default": {
                                            "storageMaximum": 200 * gib,
                                            "storageAvailable": 150 * gib,
                                            "storageScheduled": 50 * gib,
                                        }
                                    },
                                },
                            },
                            {
                                "metadata": {"name": "node-2"},
                                "spec": {"allowScheduling": True},
                                "status": {
                                    "conditions": [{"type": "Ready", "status": "True"}],
                                    "diskStatus": {
                                        "default": {
                                            "storageMaximum": 300 * gib,
                                            "storageAvailable": 250 * gib,
                                            "storageScheduled": 50 * gib,
                                        }
                                    },
                                },
                            },
                        ]
                    }
                raise ApiException(status=404, reason="Not Found")

            def get_cluster_custom_object(self, group, version, plural, name):
                if plural == "kubevirt":
                    return {
                        "spec": {
                            "configuration": {
                                "developerConfiguration": {"featureGates": ["LiveMigration", "HotplugVolumes"]},
                                "network": {"permitBridgeInterfaceOnPodNetwork": True},
                            }
                        }
                    }
                raise ApiException(status=404, reason="Not Found")

            def patch_cluster_custom_object(self, group, version, plural, name, body):
                return body

            def get_namespaced_custom_object(self, group, version, namespace, plural, name):
                if plural == "virtualmachines":
                    if name not in parent.vms:
                        raise ApiException(status=404, reason="Not Found")
                    return parent.vms[name]
                if plural == "virtualmachineinstances":
                    if name not in parent.vmis:
                        raise ApiException(status=404, reason="Not Found")
                    return parent.vmis[name]
                if plural == "datavolumes":
                    if name not in parent.dvs:
                        raise ApiException(status=404, reason="Not Found")
                    return parent.dvs[name]
                raise ApiException(status=404, reason="Not Found")

            def patch_namespaced_custom_object(self, group, version, namespace, plural, name, body):
                if plural == "virtualmachines":
                    vm = parent.vms[name]
                    if "metadata" in body and "annotations" in body["metadata"]:
                        ann = vm.setdefault("metadata", {}).setdefault("annotations", {})
                        for k, v in body["metadata"]["annotations"].items():
                            if v is None:
                                ann.pop(k, None)
                            else:
                                ann[k] = v
                    if "spec" in body:
                        if "dataVolumeTemplates" in body["spec"]:
                            vm["spec"]["dataVolumeTemplates"] = body["spec"]["dataVolumeTemplates"]
                        if "template" in body["spec"]:
                            ts = vm["spec"].setdefault("template", {}).setdefault("spec", {})
                            for k, v in body["spec"]["template"].get("spec", {}).items():
                                if v is None:
                                    ts.pop(k, None)
                                else:
                                    ts[k] = v
                    return vm
                return body

            def create_namespaced_custom_object(self, group, version, namespace, plural, body):
                if plural == "virtualmachineinstancemigrations":
                    parent.migrations.append(body)
                    return body
                if plural == "datavolumes":
                    dv_name = body["metadata"]["name"]
                    # Сразу помечаем Succeeded для синхронного теста переноса диска
                    body["status"] = {"phase": "Succeeded", "progress": "100.0%"}
                    parent.dvs[dv_name] = body
                    return body
                return body

            def delete_namespaced_custom_object(self, group, version, namespace, plural, name):
                if plural == "datavolumes":
                    parent.dvs.pop(name, None)
                elif plural == "virtualmachineinstances":
                    parent.vmis.pop(name, None)

        self.storage_api = StorageApi()
        self.core_api = CoreApi()
        self.apps_api = AppsApi()
        self.custom_api = CustomApi()
        self.pods = []

    def stop_vm(self, name, namespace="default"):
        self.stopped_vms.append(name)
        self.vmis.pop(name, None)

    def start_vm(self, name, namespace="default"):
        self.started_vms.append(name)

    def list_vms(self, namespace="default"):
        out = []
        for name, vm in self.vms.items():
            vmi = self.vmis.get(name)
            node = ((vmi or {}).get("status") or {}).get("nodeName", "")
            out.append({"name": name, "node": node, "status": "Running" if vmi else "Stopped"})
        return out


def test_longhorn_installer_bash_syntax_and_invariants():
    res = subprocess.run(["bash", "-n", LONGHORN_SCRIPT], capture_output=True, text=True)
    assert res.returncode == 0, res.stderr

    with open(LONGHORN_SCRIPT, "r", encoding="utf-8") as f:
        text = f.read()

    assert 'migratable: "true"' in text
    assert 'name: longhorn-ha' in text
    assert 'numberOfReplicas: "1"' in text
    assert 'numberOfReplicas: "2"' in text
    assert "permitBridgeInterfaceOnPodNetwork" in text
    assert "aegis-s3-shared-pvc" in text
    assert "aegis-minio-shared" in text


def test_local_path_manifest_remains_unchanged_while_longhorn_enables_live_migration():
    # 1. По умолчанию (local-path) сохраняется ReadWriteOnce + Filesystem + host-passthrough + writeback
    req_local = VMCreationRequest(name="vm-local", os_type="ubuntu", cpu_cores=2, memory_gb=2, disk_gb=20)
    m_local = generate_linux_manifest(req_local, "Secret123456")
    dvt_local = m_local["spec"]["dataVolumeTemplates"][0]["spec"]["storage"]
    assert dvt_local["storageClassName"] == "local-path"
    assert dvt_local["accessModes"] == ["ReadWriteOnce"]
    assert dvt_local["volumeMode"] == "Filesystem"
    assert m_local["spec"]["template"]["spec"]["domain"]["cpu"]["model"] == "host-passthrough"
    assert m_local["spec"]["template"]["spec"]["domain"]["devices"]["disks"][0]["cache"] == "writeback"
    assert "evictionStrategy" not in m_local["spec"]["template"]["spec"]

    # 2. Режим пула Longhorn (shared / ha) включает Block + ReadWriteMany + LiveMigrate + host-model + cache=none
    req_lh = VMCreationRequest(
        name="vm-lh",
        os_type="ubuntu",
        cpu_cores=4,
        memory_gb=8,
        disk_gb=40,
        target_node="node-2",
        storage_mode="ha",
    )
    m_lh = generate_linux_manifest(req_lh, "Secret123456")
    dvt_lh = m_lh["spec"]["dataVolumeTemplates"][0]["spec"]["storage"]
    tmpl_spec = m_lh["spec"]["template"]["spec"]
    assert dvt_lh["storageClassName"] == "longhorn-ha"
    assert dvt_lh["accessModes"] == ["ReadWriteMany"]
    assert dvt_lh["volumeMode"] == "Block"
    assert tmpl_spec["evictionStrategy"] == "LiveMigrate"
    assert tmpl_spec["domain"]["cpu"]["model"] == "host-model"
    assert tmpl_spec["domain"]["devices"]["disks"][0]["cache"] == "none"
    # Используется мягкая nodeAffinity вместо жёсткого nodeSelector, чтобы не блокировать LiveMigration
    assert "nodeSelector" not in tmpl_spec
    pref = tmpl_spec["affinity"]["nodeAffinity"]["preferredDuringSchedulingIgnoredDuringExecution"][0]
    assert pref["preference"]["matchExpressions"][0]["values"] == ["node-2"]

    # Windows ISO-манифест тоже переключается на Block + ReadWriteMany в Longhorn
    req_win = VMCreationRequest(name="win-lh", os_type="windows", cpu_cores=4, memory_gb=8, disk_gb=60, storage_mode="shared")
    m_win = generate_windows_manifest(req_win)
    assert m_win["spec"]["dataVolumeTemplates"][0]["spec"]["storage"]["storageClassName"] == "longhorn"
    assert m_win["spec"]["dataVolumeTemplates"][0]["spec"]["storage"]["volumeMode"] == "Block"
    assert m_win["spec"]["template"]["spec"]["evictionStrategy"] == "LiveMigrate"


def test_longhorn_multi_node_pool_capacity_sum_vs_ha_mirror():
    k8s = FakeK8sForRelocation(longhorn_installed=True)
    assert is_longhorn_storage_class("longhorn")
    assert is_longhorn_storage_class("longhorn-ha")
    assert not is_longhorn_storage_class("local-path")

    st = read_longhorn_pool_status(k8s)
    assert st["installed"] is True
    assert st["ready"] is True
    # node-1 (200 total / 150 free) + node-2 (300 total / 250 free) = 500 total / 400 free в режиме 1 копии
    assert st["effective_shared_total_gb"] == 500.0
    assert st["effective_shared_free_gb"] == 400.0
    # В режиме HA (2 копии) полезный объём равен половине суммарного пула: 250 total / 200 free
    assert st["effective_ha_total_gb"] == 250.0
    assert st["effective_ha_free_gb"] == 200.0

    b_shared = storage_backend_totals("longhorn", k8s=k8s)
    assert b_shared == {"backend": "longhorn", "total_gb": 500.0, "free_gb": 400.0}

    b_ha = storage_backend_totals("longhorn-ha", k8s=k8s)
    assert b_ha == {"backend": "longhorn-ha", "total_gb": 250.0, "free_gb": 200.0}


def test_live_migration_for_running_shared_vm():
    k8s = FakeK8sForRelocation(longhorn_installed=True)
    req = VMCreationRequest(name="app-live", os_type="ubuntu", storage_mode="shared", target_node="node-1")
    k8s.vms["app-live"] = generate_linux_manifest(req, "Pass123456")
    k8s.vmis["app-live"] = {"status": {"phase": "Running", "nodeName": "node-1"}}

    res = relocate_vm_to_node(k8s, "app-live", "node-2")
    assert res["status"] == "migrating"
    assert res["mode"] == "live"
    assert res["downtime"] == "0s"
    assert res["target_node"] == "node-2"
    assert len(k8s.migrations) == 1
    assert k8s.migrations[0]["kind"] == "VirtualMachineInstanceMigration"
    assert k8s.migrations[0]["spec"]["vmiName"] == "app-live"

    # Проверим отображение активной живой миграции VMI
    k8s.vmis["app-live"]["status"]["migrationState"] = {
        "startTimestamp": "2026-12-05T18:00:00Z",
        "sourceNode": "node-1",
        "targetNode": "node-2",
        "completed": False,
    }
    info = read_vm_migration_info(k8s, "app-live", k8s.vms["app-live"], k8s.vmis["app-live"])
    assert info["live_migratable"] is True
    assert info["migration_state"]["active"] is True
    assert info["migration_state"]["mode"] == "live"
    assert info["migration_state"]["target_node"] == "node-2"


def test_storage_relocation_converts_local_path_vm_into_shared_longhorn_pool(monkeypatch):
    k8s = FakeK8sForRelocation(longhorn_installed=True)
    monkeypatch.setattr("app.core.k8s_client.K8sClient", lambda: k8s)

    req = VMCreationRequest(name="legacy-vm", os_type="ubuntu", disk_gb=25)
    k8s.vms["legacy-vm"] = generate_linux_manifest(req, "Pass123456")
    k8s.vmis["legacy-vm"] = {"status": {"phase": "Running", "nodeName": "node-1"}}
    k8s.pvcs["legacy-vm-disk"] = SimpleNamespace(
        spec=SimpleNamespace(
            storage_class_name="local-path",
            access_modes=["ReadWriteOnce"],
            volume_mode="Filesystem",
            resources=SimpleNamespace(requests={"storage": "25Gi"}),
        )
    )

    res = relocate_vm_to_node(
        k8s,
        "legacy-vm",
        "node-2",
        convert_to_shared=True,
        ha_mode=True,
        run_storage_async=False,
    )
    assert res["status"] == "relocating_storage"
    assert res["converted_to_longhorn"] is True
    assert res["storage_class"] == "longhorn-ha"

    # ВМ была корректно остановлена, диск склонирован в longhorn-ha Block RWX, старый PVC удалён, ВМ снова запущена!
    assert "legacy-vm" in k8s.stopped_vms
    assert "legacy-vm" in k8s.started_vms
    assert "legacy-vm-disk" not in k8s.pvcs
    assert len(k8s.dvs) == 1
    created_dv = next(iter(k8s.dvs.values()))
    assert created_dv["spec"]["source"]["pvc"]["name"] == "legacy-vm-disk"
    assert created_dv["spec"]["storage"]["storageClassName"] == "longhorn-ha"
    assert created_dv["spec"]["storage"]["accessModes"] == ["ReadWriteMany"]
    assert created_dv["spec"]["storage"]["volumeMode"] == "Block"

    # Манифест ВМ теперь готов к будущим живым миграциям без выключения
    updated_spec = k8s.vms["legacy-vm"]["spec"]["template"]["spec"]
    assert updated_spec["evictionStrategy"] == "LiveMigrate"
    assert updated_spec["domain"]["cpu"]["model"] == "host-model"
    assert updated_spec["domain"]["devices"]["disks"][0]["cache"] == "none"

    # Регрессия: после удаления dataVolumeTemplates и перехода на persistentVolumeClaim
    # _parse_vm_object обязан возвращать реальный размер диска (25Gi) и класс longhorn-ha, а не 0 ГБ!
    new_claim_name = created_dv["metadata"]["name"]
    k8s.pvcs[new_claim_name] = SimpleNamespace(
        spec=SimpleNamespace(
            storage_class_name="longhorn-ha",
            access_modes=["ReadWriteMany"],
            volume_mode="Block",
            resources=SimpleNamespace(requests={"storage": "25Gi"}),
        )
    )
    dummy_client = RealK8sCls.__new__(RealK8sCls)
    dummy_client.core_api = k8s.core_api
    dummy_client.custom_api = k8s.custom_api
    parsed_vm = dummy_client._parse_vm_object(k8s.vms["legacy-vm"], k8s.vmis.get("legacy-vm"))
    assert len(parsed_vm["disks"]) >= 1
    assert parsed_vm["disks"][0]["size"] == "25Gi"
    assert parsed_vm["disks"][0]["storage_class"] == "longhorn-ha"
    assert parsed_vm["storage_class"] == "longhorn-ha"
    assert parsed_vm["live_migratable"] is True


def test_hotplugged_lvm_volume_does_not_inflate_vm_system_disk_size():
    """Подключаемый hotplug-диск (например vol-1-test на 10 ГБ) не должен плюсоваться
    к системному диску 20 ГБ в карточке ВМ и таблице распределения дисков."""
    k8s = FakeK8sForRelocation(longhorn_installed=False)
    req = VMCreationRequest(name="uptime-kuma-csof", os_type="ubuntu", disk_gb=20)
    vm_manifest = generate_linux_manifest(req, "Pass123456")
    # Эмулируем hotplug-том KubeVirt (10Gi LVM)
    vm_manifest["spec"]["template"]["spec"]["domain"]["devices"]["disks"].append({
        "name": "vol-1-test",
        "hotpluggable": True,
        "disk": {"bus": "scsi"},
    })
    vm_manifest["spec"]["template"]["spec"]["volumes"].append({
        "name": "vol-1-test",
        "hotpluggable": True,
        "persistentVolumeClaim": {"claimName": "vol-1-test", "hotpluggable": True},
    })
    k8s.pvcs["vol-1-test"] = SimpleNamespace(
        spec=SimpleNamespace(
            storage_class_name="openebs-lvm",
            access_modes=["ReadWriteOnce"],
            volume_mode="Block",
            resources=SimpleNamespace(requests={"storage": "10Gi"}),
        )
    )
    dummy_client = RealK8sCls.__new__(RealK8sCls)
    dummy_client.core_api = k8s.core_api
    dummy_client.custom_api = k8s.custom_api
    parsed = dummy_client._parse_vm_object(vm_manifest, {"status": {"phase": "Running", "nodeName": "hosting"}})
    non_ephem = [d for d in parsed["disks"] if d.get("size") != "Ephemeral"]
    assert len(non_ephem) == 1
    assert non_ephem[0]["size"] == "20Gi"
    assert non_ephem[0]["storage_class"] == "local-path"


def test_drain_node_cordons_and_evacuates_vms_and_shared_databases():
    k8s = FakeK8sForRelocation(longhorn_installed=True)
    req = VMCreationRequest(name="vm-on-n1", os_type="ubuntu", storage_mode="shared", target_node="node-1")
    k8s.vms["vm-on-n1"] = generate_linux_manifest(req, "Pass123456")
    k8s.vmis["vm-on-n1"] = {"status": {"phase": "Running", "nodeName": "node-1"}}

    # Под БД на node-1 с томом на longhorn
    k8s.pvcs["db-pvc-shopdb"] = SimpleNamespace(
        spec=SimpleNamespace(storage_class_name="longhorn", access_modes=["ReadWriteOnce"])
    )
    k8s.pods = [
        SimpleNamespace(
            metadata=SimpleNamespace(name="db-deploy-shopdb-abc", labels={"app": "db-shopdb"}),
            spec=SimpleNamespace(node_name="node-1"),
        )
    ]

    summary = drain_cluster_node(k8s, "node-1")
    assert summary["cordoned_node"] == "node-1"
    assert summary["target_nodes"] == ["node-2"]
    assert len(summary["relocated_vms"]) == 1
    assert summary["relocated_vms"][0] == {
        "name": "vm-on-n1",
        "target_node": "node-2",
        "mode": "live",
        "status": "migrating",
    }
    assert summary["relocated_dbs"] == [{"db_name": "shopdb", "target_node": "node-2"}]
    assert k8s.nodes[0].spec.unschedulable is True

    # Попытка освободить единственную оставшуюся активную ноду (node-2) отклоняется с понятной ошибкой
    with pytest.raises(ValueError, match="Нет других активных Ready-нод"):
        drain_cluster_node(k8s, "node-2")


def test_relocate_private_db_rejects_local_path_pvc():
    k8s = FakeK8sForRelocation(longhorn_installed=True)
    k8s.pvcs["db-pvc-localdb"] = SimpleNamespace(
        spec=SimpleNamespace(storage_class_name="local-path", access_modes=["ReadWriteOnce"])
    )
    with pytest.raises(ValueError, match="локальном хранилище"):
        relocate_private_db_to_node(k8s, "localdb", "node-2")
