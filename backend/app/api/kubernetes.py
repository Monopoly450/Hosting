import logging
import os
from typing import Optional
from urllib.parse import urlencode

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from kubernetes import client as k8s_sdk
from kubernetes.utils.quantity import parse_quantity
from pydantic import BaseModel

from app.core.capacity import LVM_VG_NAME, system_storage_class
from app.core.config import settings
from app.core.k8s_client import K8sClient
from app.services.cluster_mesh import (
    build_node2_join_script,
    read_k3s_join_info,
    reconcile_master_vxlan_mesh,
    verify_cluster_join_key,
)
from app.services.longhorn_pool import (
    read_longhorn_pool_status,
    start_longhorn_install_background,
    switch_default_storage_class,
)
from app.services.vm_relocate import drain_cluster_node

router = APIRouter()
public_router = APIRouter()
logger = logging.getLogger("app.api.kubernetes")


class NodeScheduleRequest(BaseModel):
    schedulable: bool


class NodeDrainRequest(BaseModel):
    target_node: Optional[str] = None


class LonghornInstallRequest(BaseModel):
    default_class: str = "longhorn"  # longhorn | longhorn-ha
    enable_shared_s3: bool = True
    s3_size_gb: int = 60


class StorageClassSwitchRequest(BaseModel):
    storage_class: str


def _mem_to_gb(mem: str) -> float:
    """Переводит capacity памяти ноды (например '16305672Ki') в ГБ."""
    if not mem:
        return 0.0
    try:
        return round(float(parse_quantity(str(mem))) / (1024 ** 3), 1)
    except Exception:
        return 0.0


def _resolve_public_panel_url(request: Request) -> str:
    fwd_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip()
    fwd_host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(",")[0].strip()
    scheme = fwd_proto or request.url.scheme or "http"
    host = fwd_host or request.url.netloc or "localhost:8000"
    return f"{scheme}://{host}"


@router.get("/overview")
def kubernetes_overview():
    """Подробная сводка по кластеру Kubernetes: версии, ноды (с признаками KVM, пула LVM vg-aegis
    и числа запущенных ВМ на каждой ноде), поды, namespaces, KubeVirt и статус межнодового VXLAN."""
    k8s = K8sClient()
    core = k8s.core_api

    result = {
        "k8s_version": "неизвестно",
        "kubevirt_version": "неизвестно",
        "cdi_version": "неизвестно",
        "feature_gates": [],
        "storage_class": None,
        "vxlan_mesh": {"active": False, "worker_ips": []},
        "counts": {"nodes": 0, "pods_running": 0, "pods_total": 0, "namespaces": 0, "vms": 0},
        "nodes": [],
        "pods": [],
        "namespaces": [],
    }

    try:
        ver = k8s_sdk.VersionApi(k8s.api_client).get_code()
        result["k8s_version"] = ver.git_version
    except Exception as e:
        logger.warning(f"k8s version: {e}")

    pods_by_node: dict[str, int] = {}
    vms_by_node: dict[str, int] = {}
    try:
        all_pods = core.list_pod_for_all_namespaces(watch=False)
        pods = all_pods.items
        result["counts"]["pods_total"] = len(pods)
        for p in pods:
            phase = p.status.phase or "Unknown"
            node = p.spec.node_name or "—"
            pods_by_node[node] = pods_by_node.get(node, 0) + 1
            if phase == "Running":
                result["counts"]["pods_running"] += 1
                pname = getattr(getattr(p, "metadata", None), "name", "") or ""
                if pname.startswith("virt-launcher-"):
                    vms_by_node[node] = vms_by_node.get(node, 0) + 1
            restarts = 0
            try:
                restarts = sum((cs.restart_count or 0) for cs in (p.status.container_statuses or []))
            except Exception:
                pass
            result["pods"].append({
                "namespace": p.metadata.namespace,
                "name": p.metadata.name,
                "phase": phase,
                "node": node,
                "restarts": restarts,
            })
    except Exception as e:
        logger.warning(f"list pods: {e}")

    # Читаем состояние OpenEBS LVM пула vg-aegis по каждой ноде (namespace openebs-lvm / cluster-wide)
    lvm_by_node: dict[str, dict[str, float]] = {}
    try:
        lvm_items = []
        try:
            lvm_crs = k8s.custom_api.list_cluster_custom_object(
                "local.openebs.io", "v1alpha1", "lvmnodes"
            )
            lvm_items = (lvm_crs or {}).get("items", []) or []
        except Exception:
            for ns_cand in ("openebs-lvm", "openebs", "kube-system"):
                try:
                    lvm_crs = k8s.custom_api.list_namespaced_custom_object(
                        "local.openebs.io", "v1alpha1", ns_cand, "lvmnodes"
                    )
                    lvm_items = (lvm_crs or {}).get("items", []) or []
                    if lvm_items:
                        break
                except Exception:
                    pass
        for item in lvm_items:
            nname = (item.get("metadata") or {}).get("name")
            if not nname:
                continue
            for vg in item.get("volumeGroups") or []:
                if vg.get("name") == LVM_VG_NAME:
                    tot_g = round(float(parse_quantity(str(vg.get("size", "0")))) / (1024 ** 3), 1)
                    free_g = round(float(parse_quantity(str(vg.get("free", "0")))) / (1024 ** 3), 1)
                    lvm_by_node[nname] = {"total_gb": tot_g, "free_gb": free_g}
    except Exception:
        pass

    try:
        nodes = core.list_node().items
        result["counts"]["nodes"] = len(nodes)
        if len(nodes) > 1:
            result["vxlan_mesh"] = reconcile_master_vxlan_mesh(k8s)
        for n in nodes:
            labels = n.metadata.labels or {}
            roles = [k.split("/")[-1] for k in labels if k.startswith("node-role.kubernetes.io/")]
            if not roles:
                roles = ["master"] if labels.get("node-role.kubernetes.io/master") is not None else ["worker"]
            ready = "NotReady"
            for cond in (n.status.conditions or []):
                if cond.type == "Ready":
                    ready = "Ready" if cond.status == "True" else "NotReady"
            internal_ip = next((a.address for a in (n.status.addresses or []) if a.type == "InternalIP"), "—")
            cap = n.status.capacity or {}
            alloc = n.status.allocatable or cap
            info = n.status.node_info
            kvm_devs = 0
            try:
                kvm_devs = int(float(parse_quantity(str(alloc.get("devices.kubevirt.io/kvm", "0")))))
            except Exception:
                kvm_devs = 0
            kvm_ok = kvm_devs > 0 or labels.get("kubevirt.io/schedulable") == "true"

            result["nodes"].append({
                "name": n.metadata.name,
                "ready": ready,
                "roles": roles or ["worker"],
                "version": info.kubelet_version if info else "—",
                "os_image": info.os_image if info else "—",
                "kernel": info.kernel_version if info else "—",
                "container_runtime": info.container_runtime_version if info else "—",
                "internal_ip": internal_ip,
                "cpu": cap.get("cpu", "—"),
                "memory_gb": _mem_to_gb(cap.get("memory", "")),
                "pods": pods_by_node.get(n.metadata.name, 0),
                "vms_running": vms_by_node.get(n.metadata.name, 0),
                "kvm_available": kvm_ok,
                "lvm_pool": lvm_by_node.get(n.metadata.name),
                "schedulable": not (n.spec.unschedulable or False),
            })
    except Exception as e:
        logger.warning(f"list nodes: {e}")

    try:
        ns = core.list_namespace().items
        result["namespaces"] = [x.metadata.name for x in ns]
        result["counts"]["namespaces"] = len(ns)
    except Exception as e:
        logger.warning(f"list namespaces: {e}")

    try:
        kv = k8s.custom_api.get_cluster_custom_object("kubevirt.io", "v1", "kubevirt", "kubevirt")
        result["kubevirt_version"] = (kv.get("status", {}) or {}).get("observedKubeVirtVersion", "неизвестно")
        dev = (((kv.get("spec", {}) or {}).get("configuration", {}) or {}).get("developerConfiguration", {}) or {})
        result["feature_gates"] = dev.get("featureGates", []) or []
    except Exception as e:
        logger.warning(f"kubevirt info: {e}")

    try:
        cdi = k8s.custom_api.get_cluster_custom_object("cdi.kubevirt.io", "v1beta1", "cdis", "cdi")
        result["cdi_version"] = (cdi.get("status", {}) or {}).get("observedVersion", "неизвестно")
    except Exception:
        pass

    try:
        result["counts"]["vms"] = len(k8s.list_vms())
    except Exception:
        pass

    result["storage_class"] = system_storage_class(settings.STORAGE_CLASS)
    result["network_storage_class"] = settings.NETWORK_STORAGE_CLASS
    result["longhorn"] = read_longhorn_pool_status(k8s)
    return result


@router.post("/nodes/{node_name}/schedule")
def toggle_node_scheduling(node_name: str, req: NodeScheduleRequest):
    """Включает (Uncordon) или ставит на паузу (Cordon) размещение новых ВМ на выбранной ноде."""
    k8s = K8sClient()
    core = k8s.core_api
    try:
        nodes = core.list_node().items
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Не удалось получить список нод: {exc}")

    target = next((n for n in nodes if n.metadata.name == node_name), None)
    if target is None:
        raise HTTPException(status_code=404, detail=f"Нода «{node_name}» не найдена в кластере.")

    if not req.schedulable:
        other_ready_sched = [
            n for n in nodes
            if n.metadata.name != node_name
            and not (n.spec.unschedulable or False)
            and any(c.type == "Ready" and c.status == "True" for c in (n.status.conditions or []))
        ]
        if not other_ready_sched:
            raise HTTPException(
                status_code=400,
                detail="Нельзя отключить планирование на единственной доступной Ready-ноде кластера (новым ВМ будет негде запускаться).",
            )

    try:
        core.patch_node(node_name, {"spec": {"unschedulable": not req.schedulable}})
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Не удалось изменить статус планирования ноды: {exc}")

    return {"status": "ok", "node": node_name, "schedulable": req.schedulable}


@router.post("/nodes/{node_name}/drain")
def drain_node_endpoint(node_name: str, req: Optional[NodeDrainRequest] = None):
    """Ставит ноду на паузу (Cordon) и автоматически переносит все ВМ и общие БД с неё на соседние ноды."""
    k8s = K8sClient()
    try:
        return drain_cluster_node(
            k8s,
            node_name,
            target_node=req.target_node if req else None,
        )
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Не удалось освободить ноду «{node_name}»: {exc}")


@router.get("/longhorn/status")
def get_longhorn_status():
    """Детальный статус распределённого хранилища Longhorn, KubeVirt LiveMigration и общего S3."""
    k8s = K8sClient()
    return read_longhorn_pool_status(k8s)


@router.post("/longhorn/install")
def install_longhorn_pool(req: LonghornInstallRequest):
    """Запускает установку и настройку общего пула Longhorn (+ S3 и LiveMigration) в фоне на Master-ноде."""
    try:
        return start_longhorn_install_background(
            default_class=req.default_class,
            enable_shared_s3=req.enable_shared_s3,
            s3_size_gb=req.s3_size_gb,
        )
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Ошибка запуска установки Longhorn: {exc}")


@router.post("/longhorn/storage-class")
def set_cluster_storage_class(req: StorageClassSwitchRequest):
    """Переключает активный системный класс хранения (`longhorn` / `longhorn-ha` / `local-path`)."""
    k8s = K8sClient()
    try:
        return switch_default_storage_class(k8s, req.storage_class)
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Не удалось переключить класс хранения: {exc}")


@router.get("/join-token")
def get_join_token(request: Request):
    """Возвращает данные и однокомандный скрипт для присоединения 2-й вычислительной ноды к кластеру."""
    k8s = None
    try:
        k8s = K8sClient()
    except Exception:
        k8s = None

    info = read_k3s_join_info(k8s)
    panel_url = _resolve_public_panel_url(request)
    token = info["token"]
    master_ip = info["master_ip"]
    join_key = info["join_key"]

    script_url = ""
    one_liner = ""
    if join_key:
        qs = urlencode({"key": join_key})
        script_url = f"{panel_url}/api/cluster-join/node2.sh?{qs}"
        one_liner = f'curl -fsSLk "{script_url}" | sudo bash'

    return {
        "available": info["available"],
        "token": token,
        "master_ip": master_ip,
        "k3s_version": info["k3s_version"],
        "join_key": join_key,
        "panel_url": panel_url,
        "script_url": script_url,
        "one_liner": one_liner,
        "join_command": one_liner or (
            f"sudo ./scripts/bootstrap-cluster-node2.sh --master-ip {master_ip or '<MASTER_IP>'} "
            f"--token {token or '<TOKEN>'} --yes"
        ),
    }


@public_router.get("/node2.sh", response_class=PlainTextResponse)
def download_node2_join_script(
    key: str = Query(..., description="Подписанный ключ присоединения cjk_..."),
    master_ip: str = Query("", description="Переопределение IP Master-ноды"),
    lvm_gb: int = Query(40, ge=10, le=4000, description="Размер пула OpenEBS LVM vg-aegis в ГБ"),
    disk: str = Query("", description="Путь к выделенному физическому диску (например /dev/sdb)"),
    node_name: str = Query("", description="Имя ноды в кластере (опционально)"),
    skip_static_ip: int = Query(0, description="1 — не менять сетевые настройки ОС"),
    download: int = Query(0, description="1 — скачать файлом bootstrap-cluster-node2.sh"),
):
    """Отдаёт полностью сконфигурированный скрипт настройки 2-й ноды для запуска в 1 команду."""
    k8s = None
    try:
        k8s = K8sClient()
    except Exception:
        k8s = None

    info = read_k3s_join_info(k8s)
    if not info["available"] or not info["token"]:
        raise HTTPException(status_code=503, detail="Токен кластера K3s недоступен на Master-ноде.")

    if not verify_cluster_join_key(key, info["token"]):
        raise HTTPException(status_code=401, detail="Недействительный или устаревший ключ подключения ноды.")

    eff_master = (master_ip.strip() if isinstance(master_ip, str) else "") or (info["master_ip"] or "")
    if not eff_master:
        raise HTTPException(status_code=400, detail="Не удалось определить IP Master-ноды; укажите его в параметрах.")

    eff_lvm = int(lvm_gb) if isinstance(lvm_gb, int) else 40
    eff_disk = disk.strip() if isinstance(disk, str) else ""
    eff_node_name = node_name.strip() if isinstance(node_name, str) else ""
    skip_ip = bool(skip_static_ip) if isinstance(skip_static_ip, (int, bool)) else False
    is_dl = bool(download) if isinstance(download, (int, bool)) else False

    script_text = build_node2_join_script(
        master_ip=eff_master,
        join_token=info["token"],
        k3s_version=info["k3s_version"],
        lvm_gb=eff_lvm,
        disk=eff_disk,
        node_name=eff_node_name,
        skip_static_ip=skip_ip,
    )
    headers = {"Content-Disposition": 'attachment; filename="bootstrap-cluster-node2.sh"'} if is_dl else {}
    return PlainTextResponse(content=script_text, media_type="text/plain; charset=utf-8", headers=headers)
