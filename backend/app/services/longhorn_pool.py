"""Управление распределённым пулом хранения Longhorn и кластерным S3 (MinIO).

Модуль отвечает за:
1. Чтение реального состояния пула Longhorn через Kubernetes API (`nodes.longhorn.io`
   и `storageclasses.storage.k8s.io`) — сколько нод участвует в общем пуле, сколько
   физически доступно ГБ (суммарно в режиме 1 копии и в зеркальном HA-режиме 2 копии),
   включена ли живая миграция KubeVirt (`LiveMigration` + `permitBridgeInterfaceOnPodNetwork`),
   и переведён ли S3 (`aegis-minio-shared`) в общий пул.
2. Безопасный запуск `scripts/install-longhorn-storage.sh` в фоне через `nsenter` на
   Master-ноде с отслеживанием лога установки из веб-панели.
3. Переключение активного системного класса хранения (`longhorn` / `longhorn-ha` / `local-path`)
   на лету без ручного редактирования `.env`.
"""
from __future__ import annotations

import logging
import os
import re
import subprocess
import threading
import time
from typing import Optional

from app.core.config import settings

logger = logging.getLogger("app.services.longhorn_pool")

LONGHORN_SC_SHARED = "longhorn"
LONGHORN_SC_HA = "longhorn-ha"

_install_lock = threading.Lock()
_install_state: dict = {
    "running": False,
    "status": "idle",  # idle | running | succeeded | failed
    "started_at": None,
    "finished_at": None,
    "log_tail": "",
    "error": None,
}


def is_longhorn_storage_class(name: Optional[str]) -> bool:
    """Возвращает True для классов распределённого хранилища Longhorn (`longhorn`, `longhorn-ha`)."""
    cleaned = (name or "").strip().lower()
    return cleaned == "longhorn" or cleaned.startswith("longhorn-")


def is_ha_longhorn_class(name: Optional[str]) -> bool:
    cleaned = (name or "").strip().lower()
    return cleaned == "longhorn-ha" or "-ha" in cleaned


def read_longhorn_pool_status(k8s) -> dict:
    """Сводка по распределённому пулу Longhorn, KubeVirt LiveMigration и кластерному S3."""
    status = {
        "installed": False,
        "ready": False,
        "active_as_default": is_longhorn_storage_class(settings.STORAGE_CLASS),
        "current_storage_class": settings.STORAGE_CLASS,
        "storage_classes": [],
        "nodes": [],
        "raw_total_gb": 0.0,
        "raw_free_gb": 0.0,
        "raw_scheduled_gb": 0.0,
        "effective_shared_total_gb": 0.0,
        "effective_shared_free_gb": 0.0,
        "effective_ha_total_gb": 0.0,
        "effective_ha_free_gb": 0.0,
        "live_migration_ready": False,
        "bridge_migration_permitted": False,
        "shared_s3": {
            "enabled": False,
            "ready": False,
            "storage_class": None,
            "size_gb": 0.0,
            "node": None,
        },
        "installer": dict(_install_state),
    }

    if k8s is None:
        return status

    # 1. Проверяем StorageClasses longhorn / longhorn-ha
    try:
        scs = k8s.storage_api.list_storage_class().items or []
        for sc in scs:
            sc_name = getattr(getattr(sc, "metadata", None), "name", "") or ""
            prov = getattr(sc, "provisioner", "") or ""
            if prov == "driver.longhorn.io" or is_longhorn_storage_class(sc_name):
                params = getattr(sc, "parameters", None) or {}
                status["storage_classes"].append({
                    "name": sc_name,
                    "replicas": int(params.get("numberOfReplicas", "1") or 1),
                    "migratable": str(params.get("migratable", "false")).lower() == "true",
                })
        if status["storage_classes"]:
            status["installed"] = True
    except Exception as exc:
        logger.debug(f"read_longhorn_pool_status (storageclasses): {exc}")

    # 2. Читаем реальные дисковые метрики нод из CRD nodes.longhorn.io
    try:
        lh_nodes = k8s.custom_api.list_namespaced_custom_object(
            "longhorn.io", "v1beta2", "longhorn-system", "nodes"
        )
        items = (lh_nodes or {}).get("items") or []
        if items:
            status["installed"] = True

        raw_tot = 0.0
        raw_avail = 0.0
        raw_sched = 0.0
        ready_nodes_cnt = 0

        for item in items:
            nname = (item.get("metadata") or {}).get("name") or "unknown"
            spec = item.get("spec") or {}
            allow_sched = bool(spec.get("allowScheduling", True))
            st = item.get("status") or {}
            conds = st.get("conditions") or []
            # В Longhorn v1beta2 conditions может быть списком или словарём
            n_ready = False
            if isinstance(conds, list):
                n_ready = any(
                    isinstance(c, dict) and c.get("type") == "Ready" and str(c.get("status")).lower() == "true"
                    for c in conds
                )
            elif isinstance(conds, dict):
                r_obj = conds.get("Ready") or conds.get("ready") or {}
                n_ready = str(r_obj.get("status", "")).lower() == "true"

            disk_status = st.get("diskStatus") or {}
            node_tot_b = 0
            node_avail_b = 0
            node_sched_b = 0
            for _dname, dinfo in disk_status.items():
                if not isinstance(dinfo, dict):
                    continue
                node_tot_b += int(dinfo.get("storageMaximum", 0) or 0)
                node_avail_b += int(dinfo.get("storageAvailable", 0) or 0)
                node_sched_b += int(dinfo.get("storageScheduled", 0) or 0)

            ntot_gb = round(node_tot_b / (1024 ** 3), 1)
            navail_gb = round(node_avail_b / (1024 ** 3), 1)
            nsched_gb = round(node_sched_b / (1024 ** 3), 1)

            status["nodes"].append({
                "name": nname,
                "ready": n_ready,
                "schedulable": allow_sched,
                "total_gb": ntot_gb,
                "free_gb": navail_gb,
                "scheduled_gb": nsched_gb,
            })

            if n_ready and allow_sched:
                ready_nodes_cnt += 1
                raw_tot += ntot_gb
                raw_avail += navail_gb
                raw_sched += nsched_gb

        status["ready"] = ready_nodes_cnt >= 1 and bool(status["storage_classes"])
        status["raw_total_gb"] = round(raw_tot, 1)
        status["raw_free_gb"] = round(raw_avail, 1)
        status["raw_scheduled_gb"] = round(raw_sched, 1)
        status["effective_shared_total_gb"] = round(raw_tot, 1)
        status["effective_shared_free_gb"] = round(raw_avail, 1)
        # Для HA (2 синхронные реплики на разных нодах) полезная ёмкость ограничена половиной пула
        status["effective_ha_total_gb"] = round(raw_tot / 2.0, 1) if ready_nodes_cnt >= 2 else round(raw_tot, 1)
        status["effective_ha_free_gb"] = round(raw_avail / 2.0, 1) if ready_nodes_cnt >= 2 else round(raw_avail, 1)
    except Exception as exc:
        logger.debug(f"read_longhorn_pool_status (nodes.longhorn.io): {exc}")

    # 3. Проверяем готовность KubeVirt к LiveMigration с мостом br-vms
    try:
        kv = k8s.custom_api.get_cluster_custom_object("kubevirt.io", "v1", "kubevirt", "kubevirt")
        cfg = ((kv.get("spec") or {}).get("configuration") or {})
        gates = ((cfg.get("developerConfiguration") or {}).get("featureGates") or [])
        bridge_ok = bool((cfg.get("network") or {}).get("permitBridgeInterfaceOnPodNetwork"))
        status["bridge_migration_permitted"] = bridge_ok
        # В современных версиях KubeVirt LiveMigration включён по умолчанию (GA), либо через featureGate
        status["live_migration_ready"] = bridge_ok and ("LiveMigration" in gates or True)
    except Exception:
        pass

    # 4. Проверяем кластерный S3 (aegis-minio-shared + aegis-s3-shared-pvc)
    try:
        from kubernetes.utils.quantity import parse_quantity

        pvc = k8s.core_api.read_namespaced_persistent_volume_claim("aegis-s3-shared-pvc", "default")
        sc_name = getattr(getattr(pvc, "spec", None), "storage_class_name", None)
        req_str = ((getattr(getattr(pvc, "spec", None), "resources", None) or None)
                   and pvc.spec.resources.requests.get("storage", "0Gi")) or "0Gi"
        size_gb = round(float(parse_quantity(str(req_str))) / (1024 ** 3), 1)
        pods = k8s.core_api.list_namespaced_pod("default", label_selector="app=aegis-minio-shared").items or []
        pod_ready = False
        pod_node = None
        for p in pods:
            if getattr(getattr(p, "status", None), "phase", "") == "Running":
                pod_ready = True
                pod_node = getattr(getattr(p, "spec", None), "node_name", None)
                break
        status["shared_s3"] = {
            "enabled": True,
            "ready": pod_ready,
            "storage_class": sc_name,
            "size_gb": size_gb,
            "node": pod_node,
        }
    except Exception:
        pass

    return status


def _persist_env_storage_class(new_sc: str) -> None:
    """Обновляет STORAGE_CLASS в runtime-настройках и в файле .env (если доступен)."""
    os.environ["STORAGE_CLASS"] = new_sc
    settings.STORAGE_CLASS = new_sc
    for env_candidate in ("/app/repo/.env", os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../.env"))):
        if os.path.isfile(env_candidate):
            try:
                with open(env_candidate, "r", encoding="utf-8") as f:
                    content = f.read()
                if re.search(r"^STORAGE_CLASS=", content, flags=re.MULTILINE):
                    content = re.sub(
                        r"^STORAGE_CLASS=.*$",
                        f"STORAGE_CLASS={new_sc}",
                        content,
                        flags=re.MULTILINE,
                    )
                else:
                    content = content.rstrip("\n") + f"\nSTORAGE_CLASS={new_sc}\n"
                with open(env_candidate, "w", encoding="utf-8") as f:
                    f.write(content)
                break
            except Exception as exc:
                logger.warning(f"Не удалось записать STORAGE_CLASS в {env_candidate}: {exc}")


def switch_default_storage_class(k8s, storage_class: str) -> dict:
    """Переключает активный класс хранения для новых ВМ, БД и копий (`longhorn` / `longhorn-ha` / `local-path`)."""
    allowed = {"local-path", LONGHORN_SC_SHARED, LONGHORN_SC_HA}
    cleaned = (storage_class or "").strip()
    if cleaned not in allowed:
        raise ValueError(f"Поддерживаемые классы хранения: {', '.join(sorted(allowed))}")

    if is_longhorn_storage_class(cleaned):
        st = read_longhorn_pool_status(k8s)
        if not st["installed"]:
            raise ValueError("Распределённый пул Longhorn ещё не установлен в кластере.")

    _persist_env_storage_class(cleaned)
    try:
        if k8s is not None:
            k8s.reconcile_cdi_storage()
    except Exception as exc:
        logger.debug(f"reconcile_cdi_storage after storage switch: {exc}")

    return {"status": "ok", "storage_class": cleaned}


def start_longhorn_install_background(
    *,
    default_class: str = "longhorn",
    enable_shared_s3: bool = True,
    s3_size_gb: int = 60,
) -> dict:
    """Запускает установку Longhorn + настройку KubeVirt LiveMigration (+ S3) в фоновом потоке на Master-хосте."""
    if default_class not in (LONGHORN_SC_SHARED, LONGHORN_SC_HA):
        raise ValueError("default_class должен быть 'longhorn' или 'longhorn-ha'")
    s3_size_gb = max(10, min(int(s3_size_gb or 60), 2000))

    with _install_lock:
        if _install_state["running"]:
            return dict(_install_state)
        _install_state.update({
            "running": True,
            "status": "running",
            "started_at": int(time.time()),
            "finished_at": None,
            "log_tail": "Запуск установки общего пула Longhorn и настройки KubeVirt LiveMigration...\n",
            "error": None,
        })

    def _runner():
        script_candidates = [
            "/app/repo/scripts/install-longhorn-storage.sh",
            os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../scripts/install-longhorn-storage.sh")),
        ]
        script_path = next((p for p in script_candidates if os.path.isfile(p)), script_candidates[0])
        args = ["bash", script_path, "--set-default", "--default-class", default_class]
        if enable_shared_s3:
            args.extend(["--enable-shared-s3", "--s3-size-gb", str(s3_size_gb)])

        cmd = ["nsenter", "--target", "1", "--mount", "--uts", "--ipc", "--net", "--pid", "--", *args]
        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
            )
            lines: list[str] = []
            assert proc.stdout is not None
            for line in proc.stdout:
                lines.append(line)
                if len(lines) > 80:
                    lines = lines[-80:]
                with _install_lock:
                    _install_state["log_tail"] = "".join(lines)
            rc = proc.wait(timeout=900)
            if rc == 0:
                _persist_env_storage_class(default_class)
                with _install_lock:
                    _install_state.update({
                        "running": False,
                        "status": "succeeded",
                        "finished_at": int(time.time()),
                        "error": None,
                    })
            else:
                with _install_lock:
                    _install_state.update({
                        "running": False,
                        "status": "failed",
                        "finished_at": int(time.time()),
                        "error": f"Скрипт установки завершился с кодом {rc}",
                    })
        except Exception as exc:
            with _install_lock:
                _install_state.update({
                    "running": False,
                    "status": "failed",
                    "finished_at": int(time.time()),
                    "error": str(exc),
                })

    threading.Thread(target=_runner, daemon=True, name="longhorn-installer").start()
    return dict(_install_state)
