"""Живая миграция (LiveMigration) и безопасный перенос дисков ВМ / баз данных между нодами кластера K3s.

Поддерживает три сценария перемещения ВМ между `node-1`, `node-2` и далее:
1. **Живая миграция без выключения (0 сек простоя)**:
   Если системный диск ВМ находится в общем пуле (`longhorn` / `longhorn-ha` / `nfs` с `ReadWriteMany`)
   и ВМ запущена (`Running`), обновляется предпочтительная нода (`nodeAffinity`) и создаётся объект
   KubeVirt `VirtualMachineInstanceMigration`. Память и открытые TCP-соединения переезжают на лету,
   а статический IP `172.20.0.X` на сквозном VXLAN-мосту `br-vms` сохраняется без обрыва.
2. **Мгновенная перепривязка выключенной ВМ в общем пуле**:
   Если диск уже в `longhorn` / `longhorn-ha`, а ВМ остановлена (`Stopped`), обновляется привязка к
   целевой ноде без копирования данных — следующий запуск поднимет ВМ сразу на новой ноде.
3. **Безопасный перенос вместе с диском (для старых `local-path` RWO ВМ)**:
   Если ВМ была создана на локальном диске одной ноды (`local-path`), фоновый процесс корректно
   останавливает ВМ, клонирует системный PVC через CDI `DataVolume` (`source.pvc`) в общий пул
   Longhorn (если он установлен — чтобы все будущие миграции были живыми!) либо в `local-path`
   целевой ноды (`volume.kubernetes.io/selected-node`), переключает том ВМ, поднимает ВМ обратно
   с тем же IP/MAC/портами/доменами и удаляет старый PVC только после успешного завершения клона.
"""
from __future__ import annotations

import json
import logging
import threading
import time
from typing import Optional

from kubernetes.client.rest import ApiException

from app.core.capacity import is_longhorn_storage_class, system_storage_class
from app.core.config import settings
from app.services.longhorn_pool import LONGHORN_SC_HA, LONGHORN_SC_SHARED, read_longhorn_pool_status

logger = logging.getLogger("app.services.vm_relocate")

RELOCATE_STATE_ANNOTATION = "hosting.antigravity.io/relocate-state"
PREFERRED_NODE_ANNOTATION = "hosting.antigravity.io/preferred-node"
REQUESTED_STORAGE_MODE_ANNOTATION = "hosting.antigravity.io/storage-mode"


def resolve_vm_storage_spec(
    storage_mode: Optional[str] = None,
    default_sc: Optional[str] = None,
) -> tuple[str, str, str]:
    """Возвращает `(storage_class, access_mode, volume_mode)` для дисков ВМ KubeVirt.

    Важнейшая деталь совместимости KubeVirt + Longhorn:
    - Для `longhorn` / `longhorn-ha` с `migratable: "true"` обязательны
      `accessModes: ["ReadWriteMany"]` + `volumeMode: "Block"`, чтобы во время
      живой миграции QEMU мог безопасно передать блочное устройство между нодами.
    - Для `local-path` строго сохраняются `ReadWriteOnce` + `Filesystem`, чтобы
      одноузловые инсталляции работали без единого изменения.
    """
    mode = (storage_mode or "auto").strip().lower()
    if mode == "ha":
        sc = LONGHORN_SC_HA
    elif mode == "shared":
        sc = LONGHORN_SC_SHARED
    elif mode == "local":
        sc = "local-path"
    else:
        sc = system_storage_class(default_sc if default_sc is not None else settings.STORAGE_CLASS)

    if is_longhorn_storage_class(sc):
        return sc, "ReadWriteMany", "Block"
    if "nfs" in sc.lower():
        return sc, "ReadWriteMany", "Filesystem"
    return sc, "ReadWriteOnce", "Filesystem"


def build_preferred_node_affinity(target_node: str) -> dict:
    """Мягкая привязка к ноде: направляет планировщик на `target_node`, но НЕ блокирует
    живую миграцию и аварийный HA-переезд при падении ноды (в отличие от жёсткого nodeSelector)."""
    return {
        "nodeAffinity": {
            "preferredDuringSchedulingIgnoredDuringExecution": [
                {
                    "weight": 100,
                    "preference": {
                        "matchExpressions": [
                            {
                                "key": "kubernetes.io/hostname",
                                "operator": "In",
                                "values": [target_node],
                            }
                        ]
                    },
                }
            ]
        }
    }


def apply_vm_placement_and_migration_spec(
    manifest: dict,
    *,
    storage_class: str,
    access_mode: str,
    target_node: Optional[str] = None,
) -> dict:
    """Обогащает манифест VirtualMachine настройками LiveMigration и целевой ноды."""
    tmpl_spec = manifest.setdefault("spec", {}).setdefault("template", {}).setdefault("spec", {})
    annotations = manifest.setdefault("metadata", {}).setdefault("annotations", {})

    if access_mode == "ReadWriteMany":
        tmpl_spec["evictionStrategy"] = "LiveMigrate"
        # KubeVirt/Libvirt запрещает LiveMigration для CPU model 'host-passthrough'
        # и для дисков с cache='writeback' (dirty-страницы page cache хоста).
        # Для RWX Block (Longhorn) ставим 'host-model' и cache='none' (O_DIRECT).
        cpu_spec = tmpl_spec.get("domain", {}).get("cpu")
        if isinstance(cpu_spec, dict) and cpu_spec.get("model") == "host-passthrough":
            cpu_spec["model"] = "host-model"
        for d in (tmpl_spec.get("domain", {}).get("devices", {}).get("disks") or []):
            if isinstance(d, dict) and d.get("cache") == "writeback":
                d["cache"] = "none"

        if target_node:
            tmpl_spec["affinity"] = build_preferred_node_affinity(target_node)
            annotations[PREFERRED_NODE_ANNOTATION] = target_node
    else:
        if target_node:
            tmpl_spec["nodeSelector"] = {"kubernetes.io/hostname": target_node}
            annotations[PREFERRED_NODE_ANNOTATION] = target_node

    return manifest


def _extract_vm_root_disk_info(k8s, vm_obj: dict, namespace: str = "default") -> dict:
    """Определяет имя корневого PVC ВМ, его StorageClass, размер и режим доступа (RWX/RWO)."""
    spec = vm_obj.get("spec") or {}
    tmpl_spec = (spec.get("template") or {}).get("spec") or {}
    volumes = tmpl_spec.get("volumes") or []
    dvt_list = spec.get("dataVolumeTemplates") or []

    vol_entry_name = None
    claim_name = None
    for vol in volumes:
        vname = vol.get("name")
        if vname in ("datavolume", "winhd", "rootdisk") or (
            claim_name is None and ("dataVolume" in vol or "persistentVolumeClaim" in vol)
        ):
            if "dataVolume" in vol:
                vol_entry_name = vname
                claim_name = (vol.get("dataVolume") or {}).get("name")
                break
            if "persistentVolumeClaim" in vol:
                vol_entry_name = vname
                claim_name = (vol.get("persistentVolumeClaim") or {}).get("claimName")
                break

    sc_name = None
    size_str = "20Gi"
    access_modes: list[str] = []
    volume_mode = "Filesystem"

    for dvt in dvt_list:
        if (dvt.get("metadata") or {}).get("name") == claim_name:
            st = (dvt.get("spec") or {}).get("storage") or (dvt.get("spec") or {}).get("pvc") or {}
            sc_name = st.get("storageClassName") or sc_name
            size_str = ((st.get("resources") or {}).get("requests") or {}).get("storage") or size_str
            access_modes = list(st.get("accessModes") or access_modes)
            volume_mode = st.get("volumeMode") or volume_mode
            break

    if claim_name and k8s is not None and getattr(k8s, "core_api", None) is not None:
        try:
            pvc = k8s.core_api.read_namespaced_persistent_volume_claim(claim_name, namespace)
            p_spec = getattr(pvc, "spec", None)
            if p_spec is not None:
                sc_name = getattr(p_spec, "storage_class_name", None) or sc_name
                access_modes = list(getattr(p_spec, "access_modes", None) or access_modes)
                volume_mode = getattr(p_spec, "volume_mode", None) or volume_mode
                reqs = getattr(getattr(p_spec, "resources", None), "requests", None) or {}
                if reqs.get("storage"):
                    size_str = str(reqs["storage"])
        except Exception:
            pass

    sc_final = sc_name or system_storage_class(settings.STORAGE_CLASS)
    rwx = (
        "ReadWriteMany" in access_modes
        or is_longhorn_storage_class(sc_final)
        or "nfs" in sc_final.lower()
    )
    # Получаем чистый логический размер диска из БД VMTask (чтобы не накапливать +5.5% CDI overhead
    # при повторных переносах между нодами).
    logical_gb = None
    vm_name_meta = (vm_obj.get("metadata") or {}).get("name")
    if vm_name_meta:
        try:
            from app.db import SessionLocal
            from app.models.models import VMTask
            db = SessionLocal()
            try:
                row = db.query(VMTask).filter(VMTask.name == vm_name_meta).first()
                if row and row.disk_gb:
                    logical_gb = int(row.disk_gb)
            finally:
                db.close()
        except Exception:
            pass

    return {
        "volume_entry_name": vol_entry_name or "datavolume",
        "claim_name": claim_name,
        "storage_class": sc_final,
        "size": f"{logical_gb}Gi" if logical_gb else size_str,
        "raw_pvc_size": size_str,
        "access_modes": access_modes or (["ReadWriteMany"] if rwx else ["ReadWriteOnce"]),
        "volume_mode": volume_mode,
        "is_shared_rwx": rwx,
    }


def read_vm_migration_info(
    k8s,
    vm_name: str,
    vm_obj: dict,
    vmi_obj: Optional[dict] = None,
    namespace: str = "default",
) -> dict:
    """Извлекает сведения о пуле хранения ВМ, готовности к LiveMigration и активной миграции."""
    annotations = ((vm_obj.get("metadata") or {}).get("annotations") or {})
    preferred_node = annotations.get(PREFERRED_NODE_ANNOTATION) or ""
    disk_info = _extract_vm_root_disk_info(k8s, vm_obj, namespace)

    migration_state = None
    # 1. Проверяем фоновый перенос диска (relocate-state)
    raw_reloc = annotations.get(RELOCATE_STATE_ANNOTATION)
    if raw_reloc:
        try:
            parsed = json.loads(raw_reloc)
            if isinstance(parsed, dict):
                migration_state = {
                    "active": parsed.get("phase") not in ("Succeeded", "Failed"),
                    "mode": "storage",
                    "phase": parsed.get("phase", "Relocating"),
                    "progress": parsed.get("progress"),
                    "source_node": parsed.get("source_node"),
                    "target_node": parsed.get("target_node"),
                    "dest_storage_class": parsed.get("dest_storage_class"),
                    "error": parsed.get("error"),
                }
        except Exception:
            pass

    # 2. Проверяем живую миграцию VMI (vmi.status.migrationState)
    if migration_state is None and isinstance(vmi_obj, dict):
        ms = (vmi_obj.get("status") or {}).get("migrationState")
        if isinstance(ms, dict) and (ms.get("startTimestamp") or ms.get("targetNode")):
            completed = bool(ms.get("completed"))
            failed = bool(ms.get("failed"))
            if not completed:
                migration_state = {
                    "active": not failed,
                    "mode": "live",
                    "phase": "Failed" if failed else "LiveMigrating",
                    "source_node": ms.get("sourceNode"),
                    "target_node": ms.get("targetNode"),
                    "error": ms.get("failureReason") if failed else None,
                }

    return {
        "storage_class": disk_info["storage_class"],
        "live_migratable": bool(disk_info["is_shared_rwx"]),
        "preferred_node": preferred_node,
        "migration_state": migration_state,
    }


def _validate_target_node(k8s, target_node: str) -> dict:
    """Проверяет, что `target_node` существует в кластере K3s, находится в статусе Ready и не на паузе."""
    nodes = k8s.core_api.list_node().items or []
    target_obj = next((n for n in nodes if n.metadata.name == target_node), None)
    if target_obj is None:
        available = [n.metadata.name for n in nodes]
        raise ValueError(
            f"Нода «{target_node}» не найдена в кластере (доступные ноды: {', '.join(available) or 'нет'})."
        )
    if getattr(getattr(target_obj, "spec", None), "unschedulable", False):
        raise ValueError(
            f"Нода «{target_node}» поставлена на паузу (Cordon). Разрешите размещение ВМ на ней перед переносом."
        )
    conds = getattr(getattr(target_obj, "status", None), "conditions", None) or []
    ready = any(c.type == "Ready" and c.status == "True" for c in conds)
    if not ready:
        raise ValueError(f"Нода «{target_node}» сейчас недоступна (NotReady).")
    return {"name": target_node, "total_nodes": len(nodes)}


def _ensure_kubevirt_bridge_migration_enabled(k8s) -> None:
    """Гарантирует, что KubeVirt разрешает миграцию ВМ с bridge-интерфейсом (br-vms)."""
    try:
        k8s.custom_api.patch_cluster_custom_object(
            "kubevirt.io",
            "v1",
            "kubevirt",
            "kubevirt",
            {
                "spec": {
                    "configuration": {
                        "network": {"permitBridgeInterfaceOnPodNetwork": True},
                        "migrations": {"allowAutoConverge": True},
                    }
                }
            },
        )
    except Exception as exc:
        logger.debug(f"_ensure_kubevirt_bridge_migration_enabled: {exc}")


def _set_relocate_annotation(k8s, vm_name: str, state: Optional[dict], namespace: str = "default") -> None:
    val = json.dumps(state, ensure_ascii=False) if state is not None else None
    try:
        k8s.custom_api.patch_namespaced_custom_object(
            "kubevirt.io",
            "v1",
            namespace,
            "virtualmachines",
            vm_name,
            {"metadata": {"annotations": {RELOCATE_STATE_ANNOTATION: val}}},
        )
    except Exception as exc:
        logger.warning(f"Не удалось обновить аннотацию переноса {vm_name}: {exc}")


def _execute_storage_relocation(
    vm_name: str,
    source_node: str,
    target_node: str,
    disk_info: dict,
    dest_sc: str,
    dest_access: str,
    dest_vol_mode: str,
    was_running: bool,
    namespace: str = "default",
) -> None:
    """Фоновый безопасный перенос системного диска ВМ в общий пул Longhorn или на другую ноду."""
    from app.core.k8s_client import K8sClient

    k8s = K8sClient()
    old_claim = disk_info["claim_name"]
    vol_entry = disk_info["volume_entry_name"]
    disk_size = disk_info["size"]
    ts = int(time.time())
    new_dv_name = f"{vm_name}-disk-r{ts}"[:63].rstrip("-")

    def update_state(phase: str, progress: Optional[str] = None, error: Optional[str] = None):
        _set_relocate_annotation(
            k8s,
            vm_name,
            {
                "phase": phase,
                "progress": progress,
                "source_node": source_node,
                "target_node": target_node,
                "dest_storage_class": dest_sc,
                "error": error,
            },
            namespace,
        )

    try:
        if not old_claim:
            raise RuntimeError(f"У ВМ «{vm_name}» не найден корневой PVC для переноса.")

        # Шаг 1. Останавливаем ВМ для консистентного сброса файловой системы перед клонированием RWO-диска
        if was_running:
            update_state("StoppingVM", "10%")
            try:
                k8s.stop_vm(vm_name, namespace)
            except Exception as stop_err:
                logger.warning(f"stop_vm before storage relocate ({vm_name}): {stop_err}")
            for _ in range(60):
                try:
                    k8s.custom_api.get_namespaced_custom_object(
                        "kubevirt.io", "v1", namespace, "virtualmachineinstances", vm_name
                    )
                    time.sleep(2)
                except ApiException as ae:
                    if ae.status == 404:
                        break
                    time.sleep(2)

        # Шаг 2. Создаём целевой DataVolume через CDI clone из исходного PVC
        update_state("CloningDisk", "20%")
        dv_annotations = {
            "cdi.kubevirt.io/storage.bind.immediate.requested": "true",
        }
        if not is_longhorn_storage_class(dest_sc):
            dv_annotations["volume.kubernetes.io/selected-node"] = target_node

        dv_body = {
            "apiVersion": "cdi.kubevirt.io/v1beta1",
            "kind": "DataVolume",
            "metadata": {
                "name": new_dv_name,
                "namespace": namespace,
                "annotations": dv_annotations,
                "labels": {
                    "hosting.antigravity.io/relocate-vm": vm_name,
                    "hosting.antigravity.io/target-node": target_node,
                },
            },
            "spec": {
                "source": {
                    "pvc": {
                        "namespace": namespace,
                        "name": old_claim,
                    }
                },
                "storage": {
                    "storageClassName": dest_sc,
                    "accessModes": [dest_access],
                    "volumeMode": dest_vol_mode,
                    "resources": {
                        "requests": {
                            "storage": disk_size,
                        }
                    },
                },
            },
        }

        k8s.custom_api.create_namespaced_custom_object(
            "cdi.kubevirt.io", "v1beta1", namespace, "datavolumes", dv_body
        )

        # Шаг 3. Ожидаем завершения клонирования диска CDI (до 30 минут для больших дисков)
        clone_ok = False
        for _ in range(600):
            dv_cur = k8s.custom_api.get_namespaced_custom_object(
                "cdi.kubevirt.io", "v1beta1", namespace, "datavolumes", new_dv_name
            )
            st = dv_cur.get("status") or {}
            phase = st.get("phase") or "Pending"
            prog = st.get("progress") or ""
            if phase == "Succeeded":
                clone_ok = True
                break
            if phase == "Failed":
                raise RuntimeError(f"CDI клонирование диска завершилось с ошибкой (DataVolume {new_dv_name}).")
            update_state("CloningDisk", prog if prog and prog != "N/A" else "45%")
            time.sleep(3)

        if not clone_ok:
            raise RuntimeError(f"Превышено время ожидания копирования диска ВМ «{vm_name}».")

        # Шаг 4. Переключаем VirtualMachine на новый том и целевую ноду
        update_state("SwitchingNode", "90%")
        vm_cur = k8s.custom_api.get_namespaced_custom_object(
            "kubevirt.io", "v1", namespace, "virtualmachines", vm_name
        )
        spec = vm_cur.get("spec") or {}
        tmpl_spec = (spec.get("template") or {}).get("spec") or {}
        volumes = list(tmpl_spec.get("volumes") or [])
        new_volumes = []
        replaced = False
        for vol in volumes:
            if vol.get("name") == vol_entry:
                new_volumes.append({
                    "name": vol_entry,
                    "persistentVolumeClaim": {"claimName": new_dv_name},
                })
                replaced = True
            else:
                new_volumes.append(vol)
        if not replaced:
            new_volumes.insert(0, {
                "name": vol_entry,
                "persistentVolumeClaim": {"claimName": new_dv_name},
            })

        # Убираем старый шаблон DataVolume, чтобы контроллер не пересоздавал старый диск
        old_dvts = list(spec.get("dataVolumeTemplates") or [])
        kept_dvts = [d for d in old_dvts if (d.get("metadata") or {}).get("name") != old_claim]

        tmpl_patch: dict = {"volumes": new_volumes}
        if dest_access == "ReadWriteMany":
            cur_disks = list(((tmpl_spec.get("domain") or {}).get("devices") or {}).get("disks") or [])
            for d in cur_disks:
                if isinstance(d, dict) and d.get("cache") == "writeback":
                    d["cache"] = "none"
            tmpl_patch["evictionStrategy"] = "LiveMigrate"
            tmpl_patch["nodeSelector"] = None
            tmpl_patch["affinity"] = build_preferred_node_affinity(target_node)
            tmpl_patch["domain"] = {
                "cpu": {"model": "host-model"},
                "devices": {"disks": cur_disks},
            }
        else:
            tmpl_patch["nodeSelector"] = {"kubernetes.io/hostname": target_node}

        vm_patch = {
            "metadata": {
                "annotations": {
                    PREFERRED_NODE_ANNOTATION: target_node,
                    RELOCATE_STATE_ANNOTATION: None,
                }
            },
            "spec": {
                "dataVolumeTemplates": kept_dvts,
                "template": {"spec": tmpl_patch},
            },
        }
        k8s.custom_api.patch_namespaced_custom_object(
            "kubevirt.io", "v1", namespace, "virtualmachines", vm_name, vm_patch
        )

        # Шаг 5. Включаем ВМ обратно на новой ноде
        if was_running:
            k8s.start_vm(vm_name, namespace)

        # Шаг 6. Удаляем старый DataVolume / PVC только после успешного переключения
        try:
            k8s.custom_api.delete_namespaced_custom_object(
                "cdi.kubevirt.io", "v1beta1", namespace, "datavolumes", old_claim
            )
        except Exception:
            pass
        try:
            k8s.core_api.delete_namespaced_persistent_volume_claim(old_claim, namespace)
        except Exception:
            pass

        logger.info(f"ВМ {vm_name} успешно перенесена на ноду {target_node} (класс хранения: {dest_sc})")
    except Exception as exc:
        logger.error(f"Ошибка переноса диска ВМ {vm_name} на {target_node}: {exc}")
        # Удаляем недосозданный клон, НЕ трогая исходный диск ВМ
        try:
            k8s.custom_api.delete_namespaced_custom_object(
                "cdi.kubevirt.io", "v1beta1", namespace, "datavolumes", new_dv_name
            )
        except Exception:
            pass
        update_state("Failed", error=str(exc))
        if was_running:
            try:
                k8s.start_vm(vm_name, namespace)
            except Exception:
                pass


def relocate_vm_to_node(
    k8s,
    vm_name: str,
    target_node: str,
    *,
    convert_to_shared: bool = True,
    ha_mode: bool = False,
    run_storage_async: bool = True,
    namespace: str = "default",
) -> dict:
    """Перемещает ВМ на выбранную ноду кластера (живой миграцией или с переносом диска)."""
    _validate_target_node(k8s, target_node)

    vm_obj = k8s.custom_api.get_namespaced_custom_object(
        "kubevirt.io", "v1", namespace, "virtualmachines", vm_name
    )
    vmi_obj = None
    try:
        vmi_obj = k8s.custom_api.get_namespaced_custom_object(
            "kubevirt.io", "v1", namespace, "virtualmachineinstances", vm_name
        )
    except ApiException as ae:
        if ae.status != 404:
            raise

    cur_node = ((vmi_obj or {}).get("status") or {}).get("nodeName") or (
        ((vm_obj.get("metadata") or {}).get("annotations") or {}).get(PREFERRED_NODE_ANNOTATION) or ""
    )
    vmi_phase = ((vmi_obj or {}).get("status") or {}).get("phase") or "Stopped"
    is_running = vmi_obj is not None and vmi_phase == "Running"

    disk_info = _extract_vm_root_disk_info(k8s, vm_obj, namespace)
    lh_status = read_longhorn_pool_status(k8s)

    # Если ВМ уже на нужной ноде и не требует конвертации локального диска в общий пул Longhorn
    wants_pool_upgrade = (
        not disk_info["is_shared_rwx"]
        and convert_to_shared
        and lh_status.get("installed")
    )
    if cur_node == target_node and not wants_pool_upgrade:
        return {
            "status": "already_on_node",
            "mode": "none",
            "vm": vm_name,
            "source_node": cur_node,
            "target_node": target_node,
            "storage_class": disk_info["storage_class"],
            "message": f"ВМ «{vm_name}» уже размещена на ноде «{target_node}».",
        }

    # Сценарий 1: Диск уже общий (RWX: Longhorn / NFS) и ВМ запущена -> ЖИВАЯ МИГРАЦИЯ (0 сек простоя)
    if disk_info["is_shared_rwx"] and is_running:
        _ensure_kubevirt_bridge_migration_enabled(k8s)

        vm_patch = {
            "metadata": {"annotations": {PREFERRED_NODE_ANNOTATION: target_node}},
            "spec": {
                "template": {
                    "spec": {
                        "evictionStrategy": "LiveMigrate",
                        "nodeSelector": None,
                        "affinity": build_preferred_node_affinity(target_node),
                        "domain": {"cpu": {"model": "host-model"}},
                    }
                }
            },
        }
        k8s.custom_api.patch_namespaced_custom_object(
            "kubevirt.io", "v1", namespace, "virtualmachines", vm_name, vm_patch
        )

        mig_name = f"mig-{vm_name}-{int(time.time())}"[:63].rstrip("-")
        mig_body = {
            "apiVersion": "kubevirt.io/v1",
            "kind": "VirtualMachineInstanceMigration",
            "metadata": {
                "name": mig_name,
                "namespace": namespace,
                "labels": {
                    "hosting.antigravity.io/vm": vm_name,
                    "hosting.antigravity.io/target-node": target_node,
                },
            },
            "spec": {"vmiName": vm_name},
        }

        try:
            k8s.custom_api.create_namespaced_custom_object(
                "kubevirt.io", "v1", namespace, "virtualmachineinstancemigrations", mig_body
            )
            return {
                "status": "migrating",
                "mode": "live",
                "vm": vm_name,
                "source_node": cur_node,
                "target_node": target_node,
                "migration_name": mig_name,
                "storage_class": disk_info["storage_class"],
                "downtime": "0s",
                "message": (
                    f"Запущена живая миграция ВМ «{vm_name}» с «{cur_node or 'текущей ноды'}» "
                    f"на «{target_node}» без выключения и без потери IP."
                ),
            }
        except ApiException as mig_err:
            # Если текущий VMI был запущен ещё со старым CPU host-passthrough до включения пула,
            # диск уже общий (Longhorn) — делаем быстрый рестарт инстанса сразу на новой ноде без копирования ГБ!
            if mig_err.status in (400, 403, 422):
                logger.info(
                    f"LiveMigration отклонена вебхуком KubeVirt для {vm_name} ({mig_err.reason}), "
                    f"выполняю быстрый перезапуск общего диска на {target_node}"
                )
                try:
                    k8s.custom_api.delete_namespaced_custom_object(
                        "kubevirt.io", "v1", namespace, "virtualmachineinstances", vm_name
                    )
                except Exception:
                    k8s.restart_vm(vm_name, namespace)
                return {
                    "status": "restarting_on_target",
                    "mode": "shared-restart",
                    "vm": vm_name,
                    "source_node": cur_node,
                    "target_node": target_node,
                    "storage_class": disk_info["storage_class"],
                    "message": (
                        f"Общий диск уже готов: ВМ «{vm_name}» перезапускается напрямую на ноде «{target_node}» "
                        f"(со следующей загрузки доступна бесшовная LiveMigration)."
                    ),
                }
            raise

    # Сценарий 2: Диск уже общий (RWX), а ВМ выключена -> мгновенная смена ноды без копирования
    if disk_info["is_shared_rwx"] and not is_running:
        vm_patch = {
            "metadata": {"annotations": {PREFERRED_NODE_ANNOTATION: target_node}},
            "spec": {
                "template": {
                    "spec": {
                        "evictionStrategy": "LiveMigrate",
                        "nodeSelector": None,
                        "affinity": build_preferred_node_affinity(target_node),
                        "domain": {"cpu": {"model": "host-model"}},
                    }
                }
            },
        }
        k8s.custom_api.patch_namespaced_custom_object(
            "kubevirt.io", "v1", namespace, "virtualmachines", vm_name, vm_patch
        )
        return {
            "status": "relocated",
            "mode": "shared-instant",
            "vm": vm_name,
            "source_node": cur_node,
            "target_node": target_node,
            "storage_class": disk_info["storage_class"],
            "message": f"Нода запуска ВМ «{vm_name}» мгновенно переключена на «{target_node}» (общий пул дисков).",
        }

    # Сценарий 3: Локальный диск (local-path RWO) -> Безопасный перенос диска через CDI (в Longhorn или на target_node)
    if convert_to_shared and lh_status.get("installed"):
        dest_sc = LONGHORN_SC_HA if ha_mode else LONGHORN_SC_SHARED
        dest_access = "ReadWriteMany"
        dest_vol_mode = "Block"
    else:
        dest_sc = "local-path"
        dest_access = "ReadWriteOnce"
        dest_vol_mode = "Filesystem"

    _set_relocate_annotation(
        k8s,
        vm_name,
        {
            "phase": "Queued",
            "progress": "5%",
            "source_node": cur_node,
            "target_node": target_node,
            "dest_storage_class": dest_sc,
            "error": None,
        },
        namespace,
    )

    runner_args = (
        vm_name,
        cur_node,
        target_node,
        disk_info,
        dest_sc,
        dest_access,
        dest_vol_mode,
        is_running,
        namespace,
    )
    if run_storage_async:
        threading.Thread(
            target=_execute_storage_relocation,
            args=runner_args,
            daemon=True,
            name=f"vm-relocate-{vm_name}",
        ).start()
    else:
        _execute_storage_relocation(*runner_args)

    return {
        "status": "relocating_storage",
        "mode": "storage",
        "vm": vm_name,
        "source_node": cur_node,
        "target_node": target_node,
        "storage_class": dest_sc,
        "converted_to_longhorn": is_longhorn_storage_class(dest_sc),
        "message": (
            f"Запущен перенос ВМ «{vm_name}» вместе с диском на ноду «{target_node}» "
            f"(целевое хранилище: {dest_sc}). IP-адрес и домены сохранятся."
        ),
    }


def relocate_private_db_to_node(
    k8s,
    db_name: str,
    target_node: str,
    namespace: str = "default",
) -> dict:
    """Перемещает под пользовательской СУБД (PostgreSQL / MariaDB) на `target_node` при общем пуле Longhorn."""
    _validate_target_node(k8s, target_node)

    pvc_name = f"db-pvc-{db_name}"
    deploy_name = f"db-deploy-{db_name}"
    pvc = k8s.core_api.read_namespaced_persistent_volume_claim(pvc_name, namespace)
    sc_name = getattr(getattr(pvc, "spec", None), "storage_class_name", None) or "local-path"

    if not is_longhorn_storage_class(sc_name) and "nfs" not in sc_name.lower():
        raise ValueError(
            f"Диск базы «{db_name}» создан на локальном хранилище ноды ({sc_name}). "
            f"Включите общий пул Longhorn для перемещения баз между нодами."
        )

    patch_body = {
        "spec": {
            "strategy": {"type": "Recreate"},
            "template": {
                "spec": {
                    "nodeSelector": {"kubernetes.io/hostname": target_node},
                }
            },
        }
    }
    k8s.apps_api.patch_namespaced_deployment(deploy_name, namespace, patch_body)
    return {
        "status": "relocated",
        "db_name": db_name,
        "target_node": target_node,
        "storage_class": sc_name,
        "message": f"База данных «{db_name}» переключается на ноду «{target_node}» (ClusterIP сервис сохраняется).",
    }


def drain_cluster_node(
    k8s,
    node_name: str,
    *,
    target_node: Optional[str] = None,
    namespace: str = "default",
) -> dict:
    """Ставит ноду `node_name` на паузу (Cordon) и автоматически эвакуирует с неё все запущенные ВМ и общие БД."""
    nodes = k8s.core_api.list_node().items or []
    src = next((n for n in nodes if n.metadata.name == node_name), None)
    if src is None:
        raise ValueError(f"Нода «{node_name}» не найдена в кластере.")

    peers = [
        n.metadata.name
        for n in nodes
        if n.metadata.name != node_name
        and not getattr(getattr(n, "spec", None), "unschedulable", False)
        and any(c.type == "Ready" and c.status == "True" for c in (n.status.conditions or []))
    ]
    if not peers:
        raise ValueError(
            f"Нет других активных Ready-нод для эвакуации ВМ с «{node_name}». "
            f"Сначала подключите или разблокируйте вторую ноду."
        )

    if target_node:
        if target_node not in peers:
            raise ValueError(f"Целевая нода «{target_node}» недоступна для приёма ВМ.")
        chosen_peers = [target_node]
    else:
        chosen_peers = peers

    # 1. Cordon исходной ноды, чтобы новые поды/ВМ не планировались обратно на неё
    k8s.core_api.patch_node(node_name, {"spec": {"unschedulable": True}})

    # 2. Эвакуируем все ВМ, находящиеся на node_name
    relocated_vms = []
    errors = []
    all_vms = k8s.list_vms(namespace=namespace)
    idx = 0
    for vm in all_vms:
        if vm.get("node") != node_name:
            continue
        dest = chosen_peers[idx % len(chosen_peers)]
        idx += 1
        try:
            res = relocate_vm_to_node(k8s, vm["name"], dest, convert_to_shared=True, namespace=namespace)
            relocated_vms.append({
                "name": vm["name"],
                "target_node": dest,
                "mode": res.get("mode"),
                "status": res.get("status"),
            })
        except Exception as exc:
            errors.append(f"ВМ {vm['name']}: {exc}")

    # 3. Переносим пользовательские БД на Longhorn, запущенные на этой ноде
    relocated_dbs = []
    try:
        pods = k8s.core_api.list_namespaced_pod(namespace).items or []
        for p in pods:
            if getattr(getattr(p, "spec", None), "node_name", None) != node_name:
                continue
            labels = getattr(getattr(p, "metadata", None), "labels", None) or {}
            app_lbl = labels.get("app", "")
            if app_lbl.startswith("db-"):
                db_name = app_lbl[3:]
                dest = chosen_peers[idx % len(chosen_peers)]
                idx += 1
                try:
                    relocate_private_db_to_node(k8s, db_name, dest, namespace=namespace)
                    relocated_dbs.append({"db_name": db_name, "target_node": dest})
                except Exception:
                    # Локальные БД на local-path пропускаем без падения всего Drain
                    pass
    except Exception as exc:
        logger.debug(f"drain_cluster_node db scan: {exc}")

    return {
        "status": "draining",
        "cordoned_node": node_name,
        "target_nodes": chosen_peers,
        "relocated_vms": relocated_vms,
        "relocated_dbs": relocated_dbs,
        "errors": errors,
    }
