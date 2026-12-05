"""Проверка того, что запрошенные ресурсы действительно есть на хосте.

Отличается от квот (app.core.quotas): квота ограничивает конкретного
пользователя, а здесь речь о физической вместимости сервера, общей для всех.

Две проблемы, найденные на живом сервере при одновременном создании 10 ВМ:

1. Диск считался «свободным» по shutil.disk_usage, без учёта того, сколько
   места уже обещано существующим ВМ. Диски KubeVirt/CDI создаются тонкими и
   растут по мере записи, поэтому сразу после создания ВМ свободное место
   почти не уменьшается. Десять ВМ по 50 ГБ на сервере со 100 ГБ свободного
   места проходили проверку все до одной — а потом навсегда зависали в
   планировании, потому что выделить обещанное было уже неоткуда. CPU и ОЗУ
   резервирование учитывали, диск — нет.

2. Проверка «сколько осталось» и вставка новой ВМ — две отдельные операции.
   Без блокировки десять параллельных запросов читают одно и то же состояние
   и проходят проверку все одновременно. У обычного пользователя это ловилось
   квотой (она берёт блокировку строки пользователя), но для админа
   enforce_quota выходит сразу же, ничего не блокируя, — а именно админ и
   разворачивает пачку ВМ.
"""
import logging

from sqlalchemy import text

logger = logging.getLogger("app.core.capacity")

# Произвольный, но постоянный ключ advisory-блокировки Postgres: "Aegi".
# Блокировка транзакционная — снимается сама вместе с commit/rollback/close.
HOST_CAPACITY_LOCK_KEY = 0x41656769


def lock_host_capacity(db):
    """Сериализует проверку ресурсов хоста между параллельными запросами.

    Блокировка общая для всех пользователей (в отличие от квотной, которая
    берётся на строку пользователя): вместимость сервера — общий ресурс.
    Вызывать ДО подсчёта занятого и в той же транзакции, что и вставка ВМ.
    """
    try:
        db.execute(text("SELECT pg_advisory_xact_lock(:k)"),
                   {"k": HOST_CAPACITY_LOCK_KEY})
    except Exception as e:
        # SQLite в тестах advisory-блокировок не умеет — проверка ресурсов
        # не должна из-за этого падать.
        logger.warning(f"Не удалось взять блокировку вместимости хоста: {e}")
        db.rollback()


def reserved_disk_gb(db) -> float:
    """Сколько дискового пространства уже обещано существующим ВМ."""
    from app.models.models import VMTask
    return float(sum(vm.disk_gb or 0 for vm in db.query(VMTask).all()))


def host_totals() -> dict:
    """Физические ресурсы хоста: ядра, ОЗУ, диск (всего и свободно)."""
    import os
    import shutil

    totals = {"cpu": os.cpu_count() or 1, "ram_gb": 0.0,
              "disk_gb": 0.0, "disk_free_gb": 0.0, "ram_used_gb": 0.0}
    try:
        with open("/proc/meminfo") as f:
            mem = {}
            for line in f:
                parts = line.split()
                if len(parts) >= 2:
                    mem[parts[0].rstrip(":")] = int(parts[1])
        total = mem.get("MemTotal", 0) * 1024
        free = mem.get("MemFree", 0) * 1024
        buffers = mem.get("Buffers", 0) * 1024
        cached = mem.get("Cached", 0) * 1024
        totals["ram_gb"] = round(total / (1024 ** 3), 2)
        totals["ram_used_gb"] = round((total - (free + buffers + cached)) / (1024 ** 3), 2)
    except Exception as e:
        logger.warning(f"Не удалось прочитать /proc/meminfo: {e}")
    try:
        total, _used, free = shutil.disk_usage("/")
        totals["disk_gb"] = round(total / (1024 ** 3), 2)
        totals["disk_free_gb"] = round(free / (1024 ** 3), 1)
    except Exception as e:
        logger.warning(f"Не удалось определить размер диска: {e}")
    return totals


def cluster_compute_totals(host: dict, k8s=None) -> dict:
    """Агрегирует вычислительные и дисковые ресурсы при наличии нескольких Ready-нод в K3s.

    В одноузловом режиме (или без k8s) возвращает локальный `host` один в один,
    не меняя существующую семантику. Когда к кластеру присоединена 2-я (и далее)
    schedulable Ready-нода, добавляет ресурсы дополнительных Worker-узлов и
    фиксирует потолок одной самой крупной ноды (`max_single_cpu`, `max_single_ram_gb`),
    чтобы одна ВМ не могла запросить больше ядер/ОЗУ, чем помещается на один физический сервер.
    """
    out = dict(host)
    out.setdefault("nodes_count", 1)
    out.setdefault("max_single_cpu", host["cpu"])
    out.setdefault("max_single_ram_gb", host["ram_gb"])

    if k8s is None or getattr(k8s, "core_api", None) is None:
        return out

    try:
        from kubernetes.utils.quantity import parse_quantity

        raw_nodes = k8s.core_api.list_node().items or []
        sched_ready = []
        for n in raw_nodes:
            if getattr(getattr(n, "spec", None), "unschedulable", False):
                continue
            conds = getattr(getattr(n, "status", None), "conditions", None) or []
            is_ready = any(c.type == "Ready" and c.status == "True" for c in conds)
            if is_ready:
                sched_ready.append(n)

        if len(sched_ready) <= 1:
            return out

        master_node = next(
            (
                n for n in sched_ready
                if any("control-plane" in k or "master" in k for k in (n.metadata.labels or {}))
            ),
            sched_ready[0],
        )
        worker_nodes = [n for n in sched_ready if n is not master_node]
        if not worker_nodes:
            return out

        extra_cpu = 0
        extra_ram_gb = 0.0
        extra_ram_used_gb = 0.0
        extra_disk_gb = 0.0
        extra_disk_free_gb = 0.0
        max_cpu = int(host["cpu"])
        max_ram = float(host["ram_gb"])

        for wn in worker_nodes:
            alloc = getattr(wn.status, "allocatable", None) or getattr(wn.status, "capacity", None) or {}
            cap = getattr(wn.status, "capacity", None) or alloc
            w_cpu = int(float(parse_quantity(str(alloc.get("cpu", "0")))))
            w_ram = round(float(parse_quantity(str(alloc.get("memory", "0")))) / (1024 ** 3), 2)
            w_disk_tot = round(float(parse_quantity(str(cap.get("ephemeral-storage", "0")))) / (1024 ** 3), 1)
            w_disk_free = round(float(parse_quantity(str(alloc.get("ephemeral-storage", "0")))) / (1024 ** 3), 1)

            extra_cpu += w_cpu
            extra_ram_gb += w_ram
            extra_ram_used_gb += min(0.8, round(w_ram * 0.05, 2))
            extra_disk_gb += w_disk_tot
            extra_disk_free_gb += w_disk_free
            max_cpu = max(max_cpu, w_cpu)
            max_ram = max(max_ram, w_ram)

        out["nodes_count"] = 1 + len(worker_nodes)
        out["cpu"] = int(host["cpu"]) + extra_cpu
        out["ram_gb"] = round(float(host["ram_gb"]) + extra_ram_gb, 2)
        out["ram_used_gb"] = round(float(host["ram_used_gb"]) + extra_ram_used_gb, 2)
        out["disk_gb"] = round(float(host["disk_gb"]) + extra_disk_gb, 2)
        out["disk_free_gb"] = round(float(host["disk_free_gb"]) + extra_disk_free_gb, 1)
        out["max_single_cpu"] = max_cpu
        out["max_single_ram_gb"] = max_ram
    except Exception as exc:
        logger.debug(f"cluster_compute_totals fallback to single host: {exc}")

    return out


def ensure_host_capacity(db, *, cpu_cores: int, memory_gb: int, disk_gb: int,
                         k8s=None):
    """Проверяет, что ВМ с такими ресурсами физически влезет на хост / кластер.

    Вызывать под lock_host_capacity и в одной транзакции с созданием ВМ.
    """
    from fastapi import HTTPException
    from app.models.models import VMTask

    host = cluster_compute_totals(host_totals(), k8s=k8s)
    vms = db.query(VMTask).all()
    reserved_cpu = sum(vm.cpu_cores or 0 for vm in vms)
    reserved_stopped_ram = sum(vm.memory_gb or 0 for vm in vms if vm.status != "Running")

    free_cpu = max(0, host["cpu"] - reserved_cpu)
    free_ram = max(0.0, round(host["ram_gb"] - host["ram_used_gb"] - reserved_stopped_ram, 2))

    if host.get("nodes_count", 1) > 1 and cpu_cores > host.get("max_single_cpu", host["cpu"]):
        raise HTTPException(
            status_code=400,
            detail=f"Запрошено {cpu_cores} ядер CPU для одной ВМ, но максимальный размер одной ноды кластера — "
                   f"{host['max_single_cpu']} ядер (суммарно по кластеру: {host['cpu']}).")
    if host.get("nodes_count", 1) > 1 and memory_gb > host.get("max_single_ram_gb", host["ram_gb"]):
        raise HTTPException(
            status_code=400,
            detail=f"Запрошено {memory_gb} ГБ ОЗУ для одной ВМ, но максимальный объём одной ноды кластера — "
                   f"{host['max_single_ram_gb']} ГБ.")

    if cpu_cores > free_cpu:
        raise HTTPException(
            status_code=400,
            detail=f"Недостаточно свободных ядер CPU на хосте. Запрошено: {cpu_cores}, "
                   f"доступно: {free_cpu} (всего {host['cpu']}, "
                   f"уже зарезервировано другими ВМ: {reserved_cpu}).")
    if memory_gb > free_ram:
        raise HTTPException(
            status_code=400,
            detail=f"Недостаточно свободной оперативной памяти на хосте. Запрошено: "
                   f"{memory_gb} ГБ, доступно: {free_ram} ГБ (всего {host['ram_gb']} ГБ).")

    ensure_storage_capacity(db, extra_gb=disk_gb, k8s=k8s)


def available_disk_gb(host_disk_total_gb: float, host_disk_free_gb: float,
                      reserved_gb: float) -> float:
    """Сколько диска можно обещать новому PVC на конкретном бэкенде хранения.

    Берём меньшее из двух оценок, потому что каждая ловит свой случай:

    * host_disk_free_gb — реально свободное место. Ловит ситуацию, когда диск
      занят не виртуалками (образы, бэкапы, логи).
    * total - reserved  — сколько осталось необещанного. Ловит ровно тот
      случай, ради которого этот модуль и появился: диски тонкие, места пока
      формально много, но всё оно уже кому-то обещано.

    Когда данные заполнят обещанное полностью, обе оценки сходятся. Работает
    одинаково для корневого диска хоста и для LVM-пула — им обоим передают
    свои total/free/reserved.
    """
    unpromised = host_disk_total_gb - reserved_gb
    return max(0.0, round(min(host_disk_free_gb, unpromised), 1))


# --------------------------------------------------------------------------
# Место хранения — не только диски ВМ.
#
# STORAGE_CLASS (одна настройка на весь сервер) используется буквально
# ВЕЗДЕ, где создаётся PVC: диск ВМ при создании (app.api.vms), бэкап диска
# (app.core.k8s_client.create_vm_backup), приватная база данных пользователя
# (create_private_db, фиксированно 5 ГБ) и сетевой диск (create_pvc). Все
# четыре конкурируют за одно и то же место — за LVM-пул, если STORAGE_CLASS
# указывает на него, иначе за корневой диск хоста (local-path).
#
# S3 (MinIO) и собственная БД панели (Postgres/MariaDB из docker-compose)
# сюда не входят — это обычные тома Docker на корневом диске хоста, не PVC
# Kubernetes, поэтому они уже покрыты общей проверкой места на диске хоста
# и отдельного учёта не требуют.
# --------------------------------------------------------------------------

def is_lvm_storage_class(name: str) -> bool:
    """Тот же признак, что и в дашборде (app.api.host) — единый источник
    истины, чтобы проверка вместимости и то, что показывает панель, не
    расходились в том, что считать LVM-классом."""
    name = (name or "").lower()
    return "lvm" in name or "vg-" in name


def is_longhorn_storage_class(name: str | None) -> bool:
    """True для распределённого пула Longhorn (`longhorn`, `longhorn-ha`)."""
    cleaned = (name or "").strip().lower()
    return cleaned == "longhorn" or cleaned.startswith("longhorn-")


def system_storage_class(storage_class: str | None = None) -> str:
    """Класс хранения для системных дисков ВМ, приватных БД и архивов.
    LVM используется только для подключаемых сетевых дисков, поэтому
    любое LVM-значение STORAGE_CLASS (например, из старого .env) для
    системных ресурсов приводится к local-path."""
    from app.core.config import settings

    raw = settings.STORAGE_CLASS if storage_class is None else storage_class
    cleaned = (raw or "").strip()
    if not cleaned or is_lvm_storage_class(cleaned):
        return "local-path"
    return cleaned


# Имя тома LVM жёстко задано инсталлятором (см. scripts/install-openebs-lvm.sh)
LVM_VG_NAME = "vg-aegis"
LVM_LOOP_IMAGE = "/var/lib/aegis/lvm-storage.img"
LVM_BACKING_MIN_FREE_GB = 5.0


def _clean_lvm_num(raw: str) -> float:
    """Парсит число из vgs/lvs, снимая префиксы округления LVM2 ('<4.00', '>0.00')."""
    return float((raw or "0").strip().lstrip("<>~").replace(",", "."))


def _parse_lvm_capacity(vgs_output: str, lvs_output: str = "") -> dict | None:
    """Физическая ёмкость VG с учётом свободного места внутри thin-pool."""
    parts = vgs_output.strip().split()
    if len(parts) < 2:
        return None
    try:
        total = _clean_lvm_num(parts[0])
        vg_free = _clean_lvm_num(parts[1])
    except ValueError:
        return None
    free_inside_thin_pools = 0.0
    for line in lvs_output.splitlines():
        fields = [field.strip() for field in line.split("|")]
        if len(fields) < 3 or fields[2] != "thin-pool":
            continue
        try:
            pool_size = _clean_lvm_num(fields[0])
            used_percent = _clean_lvm_num(fields[1] or "0")
        except ValueError:
            continue
        free_inside_thin_pools += pool_size * max(
            0.0, 100.0 - used_percent
        ) / 100.0
    return {
        "active": True,
        "total_gb": round(total, 1),
        "free_gb": round(min(total, vg_free + free_inside_thin_pools), 1),
    }


def _lvm_backing_free_gb() -> float:
    """Сколько backing FS sparse-образа можно безопасно отдать новым данным.

    Сам VG видит полный логический размер loop-файла и не знает, осталось ли
    место на файловой системе под его ещё не записанные блоки. Оставляем 5 ГБ
    хосту для журналов/контейнеров; при ошибке чтения fail-closed возвращаем 0.
    """
    import os
    import shutil

    path = LVM_LOOP_IMAGE if os.path.exists(LVM_LOOP_IMAGE) else os.path.dirname(LVM_LOOP_IMAGE)
    try:
        _total, _used, free = shutil.disk_usage(path)
        return max(0.0, free / (1024 ** 3) - LVM_BACKING_MIN_FREE_GB)
    except Exception as e:
        logger.warning(f"read_lvm_pool_gb: backing filesystem недоступна: {e}")
        return 0.0


def read_lvm_pool_gb() -> dict:
    """{'active', 'total_gb', 'free_gb'} для группы томов LVM.

    Читает через nsenter в пространство монтирования хоста — у контейнера
    нет доступа к /dev/mapper и loop-устройствам напрямую (см. host_run в
    app.api.host, та же причина). Без nsenter vgs либо ничего не находит,
    либо падает с ошибкой доступа, и вызывающий код решил бы, что LVM
    неактивен, хотя он просто не смог до него достучаться.
    """
    import os
    import subprocess

    lvm_env = {**os.environ, "LC_ALL": "C"}

    def host_lvm(command):
        res = subprocess.run(
            ["nsenter", "--mount=/proc/1/ns/mnt", *command],
            capture_output=True, text=True, timeout=5.0, env=lvm_env,
        )
        if res.returncode != 0:
            res = subprocess.run(
                command, capture_output=True, text=True, timeout=5.0, env=lvm_env,
            )
        return res

    try:
        res = host_lvm([
            "vgs", "--units", "g", "--nosuffix", "--noheadings",
            "-o", "vg_size,vg_free", LVM_VG_NAME,
        ])
        if res.returncode == 0:
            # После появления thin-pool vgs считает занятым весь размер
            # самого pool LV, хотя его незаписанная часть всё ещё доступна
            # новым данным и снимкам. Учитываем её через data_percent;
            # иначе после первого PVC панель внезапно показывала почти
            # ноль свободного места и запрещала следующий диск.
            pools = host_lvm([
                "lvs", "--units", "g", "--nosuffix", "--noheadings",
                "--separator", "|", "-o", "lv_size,data_percent,segtype",
                LVM_VG_NAME,
            ])
            parsed = _parse_lvm_capacity(
                res.stdout, pools.stdout if pools.returncode == 0 else ""
            )
            if parsed:
                # PV — sparse loop-файл. LVM может показывать свободные
                # экстенты, которым на backing filesystem уже некуда расти.
                parsed["free_gb"] = round(min(
                    parsed["free_gb"], _lvm_backing_free_gb()
                ), 1)
                return parsed
    except Exception as e:
        logger.warning(f"read_lvm_pool_gb: vgs недоступен: {e}")

    # Файл есть, но VG прочитать нельзя. Его логический размер ничего не говорит
    # ни о занятых блоках, ни о работоспособности пула, поэтому не объявляем весь
    # образ свободным: сохраняем backend=lvm, но fail-closed запрещаем новые PVC.
    try:
        import os
        if os.path.exists(LVM_LOOP_IMAGE):
            total = round(os.path.getsize(LVM_LOOP_IMAGE) / (1024 ** 3), 1)
            return {"active": True, "total_gb": total, "free_gb": 0.0}
    except Exception as e:
        logger.warning(f"read_lvm_pool_gb: не удалось прочитать {LVM_LOOP_IMAGE}: {e}")

    return {"active": False, "total_gb": 0.0, "free_gb": 0.0}


def _read_worker_lvm_nodes_gb(k8s) -> tuple[float, float]:
    """Возвращает дополнительную ёмкость (total_gb, free_gb) пулов vg-aegis на Worker-нодах OpenEBS."""
    if k8s is None or getattr(k8s, "custom_api", None) is None or getattr(k8s, "core_api", None) is None:
        return 0.0, 0.0
    try:
        from kubernetes.utils.quantity import parse_quantity

        nodes = k8s.core_api.list_node().items or []
        if len(nodes) <= 1:
            return 0.0, 0.0
        master_names = {
            n.metadata.name
            for n in nodes
            if any("control-plane" in k or "master" in k for k in (n.metadata.labels or {}))
        }
        if not master_names and nodes:
            master_names = {nodes[0].metadata.name}
        ready_workers = {
            n.metadata.name
            for n in nodes
            if n.metadata.name not in master_names
            and not getattr(getattr(n, "spec", None), "unschedulable", False)
            and any(c.type == "Ready" and c.status == "True" for c in (n.status.conditions or []))
        }
        if not ready_workers:
            return 0.0, 0.0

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
        add_tot = 0.0
        add_free = 0.0
        for item in lvm_items:
            nname = (item.get("metadata") or {}).get("name")
            if nname not in ready_workers:
                continue
            for vg in item.get("volumeGroups") or []:
                if vg.get("name") == LVM_VG_NAME:
                    add_tot += float(parse_quantity(str(vg.get("size", "0")))) / (1024 ** 3)
                    add_free += float(parse_quantity(str(vg.get("free", "0")))) / (1024 ** 3)
        return round(add_tot, 1), round(add_free, 1)
    except Exception:
        return 0.0, 0.0


def storage_backend_totals(storage_class=None, *, k8s=None) -> dict:
    """{'backend', 'total_gb', 'free_gb'} — куда РЕАЛЬНО уйдёт новый PVC.
    LVM используется только для подключаемых сетевых дисков (когда явно
    передан LVM storage_class). Если активен распределённый пул Longhorn,
    берём суммарную ёмкость Ready-нод Longhorn (или половину для HA 2x).
    Иначе — локальный диск хоста / сумму Ready-нод кластера.
    """
    if storage_class is not None and is_lvm_storage_class(storage_class):
        lvm = read_lvm_pool_gb()
        w_tot, w_free = _read_worker_lvm_nodes_gb(k8s)
        if lvm["active"] or w_tot > 0:
            return {
                "backend": "lvm",
                "total_gb": round(lvm["total_gb"] + w_tot, 1),
                "free_gb": round(lvm["free_gb"] + w_free, 1),
            }
        logger.warning(
            f"STORAGE_CLASS={storage_class!r} указывает на LVM, но "
            f"группа томов {LVM_VG_NAME} не отвечает — запрещаю новые PVC")
        return {"backend": "lvm", "total_gb": 0.0, "free_gb": 0.0}

    eff_sc = system_storage_class(storage_class)
    if is_longhorn_storage_class(eff_sc) and k8s is not None:
        try:
            from app.services.longhorn_pool import is_ha_longhorn_class, read_longhorn_pool_status

            lh = read_longhorn_pool_status(k8s)
            if lh.get("ready") and lh.get("raw_total_gb", 0) > 0:
                if is_ha_longhorn_class(eff_sc):
                    return {
                        "backend": "longhorn-ha",
                        "total_gb": lh["effective_ha_total_gb"],
                        "free_gb": lh["effective_ha_free_gb"],
                    }
                return {
                    "backend": "longhorn",
                    "total_gb": lh["effective_shared_total_gb"],
                    "free_gb": lh["effective_shared_free_gb"],
                }
        except Exception as exc:
            logger.debug(f"storage_backend_totals longhorn fallback: {exc}")

    host = cluster_compute_totals(host_totals(), k8s=k8s)
    return {"backend": "local", "total_gb": host["disk_gb"], "free_gb": host["disk_free_gb"]}


def lvm_storage_allocations_gb(k8s) -> dict:
    """Все реальные LVM-PVC и ожидающие PVC DataVolume, без двойного счёта."""
    from kubernetes.utils.quantity import parse_quantity

    allocations = {}
    claims = k8s.core_api.list_namespaced_persistent_volume_claim(namespace="default").items
    for pvc in claims:
        if is_lvm_storage_class(pvc.spec.storage_class_name):
            meta = getattr(pvc, "metadata", None)
            annotations = (getattr(meta, "annotations", None) or {}) if meta else {}
            # Временные prime-<uid> и *-scratch PVC от CDI относятся к тому же
            # целевому тому и не должны удваивать занятое место в пуле.
            raw_name = meta.name
            if raw_name.endswith("-scratch"):
                raw_name = raw_name[:-8]
            name = annotations.get("cdi.kubevirt.io/storage.populatedFor") or raw_name
            size = float(parse_quantity(
                pvc.spec.resources.requests["storage"])) / 1024 ** 3
            allocations[name] = max(size, allocations.get(name, 0.0))
    dvs = k8s.custom_api.list_namespaced_custom_object(
        "cdi.kubevirt.io", "v1beta1", "default", "datavolumes")
    for dv in dvs.get("items", []):
        storage = dv.get("spec", {}).get("storage", dv.get("spec", {}).get("pvc", {}))
        if is_lvm_storage_class(storage.get("storageClassName")):
            name = dv["metadata"]["name"]
            size = float(parse_quantity(storage["resources"]["requests"]["storage"])) / 1024 ** 3
            allocations[name] = max(size, allocations.get(name, 0.0))
    return allocations


def network_disks_lvm_reserved_gb(db, k8s, *, allocations=None) -> float:
    """Резерв только сетевых дисков, чьи реальные PVC находятся на LVM.

    STORAGE_CLASS задаёт новые PVC, но не переносит существующие: проверяем
    класс самого тома, а не текущую глобальную настройку сервера.
    """
    from app.models.models import UserVolume

    volumes = db.query(UserVolume).all()
    if not volumes:
        return 0.0
    if allocations is None:
        allocations = lvm_storage_allocations_gb(k8s)
    return round(sum(volume.size_gb or 0 for volume in volumes if volume.name in allocations), 1)


def known_storage_reservations_gb(db, k8s=None, *, require_backups: bool = False) -> float:
    """Сколько ГБ уже обещано на системном бэкенде хранения (local-path /
    STORAGE_CLASS): системные диски ВМ + базы данных, и — если передан
    k8s-клиент — бэкапы. Подключаемые сетевые диски (UserVolume) создаются
    в отдельном LVM-пуле (NETWORK_STORAGE_CLASS) и учитываются отдельно."""
    from app.models.models import VMTask, UserDatabase, VMArchive
    from app.core.k8s_client import DB_PVC_SIZE_GB

    total = sum(vm.disk_gb or 0 for vm in db.query(VMTask).all())
    total += db.query(UserDatabase).count() * DB_PVC_SIZE_GB
    # Резерв существует ещё до создания CDI DataVolume воркером. Во время
    # импорта учитываем консервативно и резерв, и уже появившиеся DV.
    total += sum((r.restore_data or {}).get("reserved_gb", 0)
                 for r in db.query(VMArchive).all() if r.operation and r.restore_state)

    if k8s is not None:
        total += backups_total_gb(k8s, strict=require_backups)

    return float(total)


def backups_total_gb(k8s, *, strict: bool = False) -> float:
    """Суммарный размер дополнительных полных клонов дисков ВМ.

    Это постоянные backup DataVolume и временные staged-restore DataVolume.
    Последние живут рядом со старым рабочим диском до безопасного switch и
    потому тоже должны занимать часть логического promise ceiling.
    """
    try:
        dvs = k8s.custom_api.list_cluster_custom_object(
            group="cdi.kubevirt.io", version="v1beta1", plural="datavolumes")
    except Exception as e:
        logger.warning(f"backups_total_gb: не удалось получить список DataVolume: {e}")
        if strict:
            raise
        return 0.0

    total = 0.0
    for dv in dvs.get("items", []):
        labels = dv.get("metadata", {}).get("labels") or {}
        if not (
            "hosting.antigravity.io/backup-source" in labels
            or "hosting.antigravity.io/restore-operation" in labels
            or "hosting.antigravity.io/s3-restore" in labels
        ):
            continue
        size_str = (dv.get("spec", {}).get("storage", dv.get("spec", {}).get("pvc", {}))
                    .get("resources", {}).get("requests", {}).get("storage", "0Gi"))
        try:
            from kubernetes.utils.quantity import parse_quantity
            total += float(parse_quantity(size_str)) / 1024 ** 3
        except (TypeError, ValueError):
            pass
    return total


def _call_storage_backend_totals(storage_class=None, *, k8s=None) -> dict:
    try:
        if storage_class is None:
            return storage_backend_totals() if k8s is None else storage_backend_totals(k8s=k8s)
        return storage_backend_totals(storage_class) if k8s is None else storage_backend_totals(storage_class, k8s=k8s)
    except TypeError:
        # Совместимость с тестами, подменяющими storage_backend_totals на lambda без k8s=
        return storage_backend_totals() if storage_class is None else storage_backend_totals(storage_class)


def ensure_storage_capacity(db, *, extra_gb: float, k8s=None, storage_class=None):
    """Не даёт занять на активном бэкенде хранения больше, чем там есть.

    Общая проверка для ЛЮБОГО нового PVC: диска ВМ, бэкапа, сетевого диска,
    базы данных. Раньше каждый из этих путей либо не проверял место вообще
    (бэкапы, базы данных), либо проверял его сам и неправильно: сетевые
    диски сверялись с LVM через vgs БЕЗ nsenter (внутри контейнера это либо
    падает, либо не находит группу томов — проверка молча не срабатывала),
    а диск ВМ проверялся только по свободному месту на корневом диске хоста,
    даже если PVC на самом деле уходит в отдельный, куда более маленький
    LVM-пул.
    """
    from fastapi import HTTPException

    backend = _call_storage_backend_totals(storage_class, k8s=k8s)
    try:
        if storage_class is not None and is_lvm_storage_class(storage_class):
            # Сетевые диски на отдельном классе не конкурируют с local-path
            # за логическую ёмкость VG. Pending DataVolume тоже резервируют
            # место, даже если PVC ещё не создан (WaitForFirstConsumer).
            if k8s is None:
                raise ValueError("Для проверки LVM нужны реальные PVC и DataVolume")
            reserved = sum(lvm_storage_allocations_gb(k8s).values())
        else:
            reserved = known_storage_reservations_gb(
                db, k8s=k8s, require_backups=k8s is not None
            )
    except Exception as e:
        logger.warning(f"ensure_storage_capacity: storage reservations недоступны: {e}")
        raise HTTPException(
            status_code=503,
            detail="Не удалось проверить занятое место томами в Kubernetes; создание PVC временно остановлено.",
        )
    free = available_disk_gb(backend["total_gb"], backend["free_gb"], reserved)

    if extra_gb > free:
        where = (
            "LVM-пуле"
            if backend["backend"] == "lvm"
            else "распределённом пуле Longhorn"
            if str(backend["backend"]).startswith("longhorn")
            else "локальном диске хоста"
        )
        raise HTTPException(
            status_code=400,
            detail=f"Недостаточно места на {where}. Запрошено: {extra_gb} ГБ, "
                   f"доступно: {free} ГБ (всего: {backend['total_gb']} ГБ, "
                   f"уже зарезервировано: {round(reserved, 1)} ГБ).")


def ensure_any_storage_headroom(db, k8s=None):
    """Для операций без заранее известного размера — снимков ВМ.

    В отличие от бэкапа (полный клон PVC, размер известен заранее),
    VirtualMachineSnapshot — дифференциальный объект: он растёт по мере
    изменений на диске уже ПОСЛЕ создания снимка, и сколько места ему
    понадобится, нельзя знать в момент создания. Резервировать здесь нечего,
    но пул, где уже физически не осталось места, — самостоятельная причина
    отказать: снимку будет некуда расти, и он либо не создастся, либо
    испортит данные вместо честного отказа.

    Не выражается через ensure_storage_capacity(extra_gb=0): запрос «0
    дополнительных ГБ» математически влезает в любое неотрицательное
    свободное место, включая ровно ноль, — это не тот вопрос, который здесь
    нужен.
    """
    from fastapi import HTTPException

    backend = _call_storage_backend_totals(None, k8s=k8s)
    try:
        reserved = known_storage_reservations_gb(
            db, k8s=k8s, require_backups=k8s is not None
        )
    except Exception as e:
        logger.warning(f"ensure_any_storage_headroom: backup reservations недоступны: {e}")
        raise HTTPException(
            status_code=503,
            detail="Не удалось проверить занятое место бэкапами в Kubernetes; создание снимка временно остановлено.",
        )
    free = available_disk_gb(backend["total_gb"], backend["free_gb"], reserved)
    if free <= 0:
        where = "LVM-пуле" if backend["backend"] == "lvm" else "локальном диске хоста"
        raise HTTPException(
            status_code=400,
            detail=f"На {where} не осталось свободного места (всего: {backend['total_gb']} ГБ, "
                   f"уже зарезервировано: {round(reserved, 1)} ГБ). Снимку будет некуда расти.")
