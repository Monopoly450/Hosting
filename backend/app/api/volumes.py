import re
import logging
from fastapi import APIRouter, HTTPException, Depends, status
from pydantic import BaseModel, Field
from typing import List, Optional
from app.db import SessionLocal
from app.models.models import User, UserVolume, VMTask
from app.core.auth import get_current_user
from app.core.k8s_client import K8sClient
from app.core.config import settings
from kubernetes.client.rest import ApiException
from app.services.vm_network_disks import network_disk_connections

router = APIRouter()
logger = logging.getLogger("app.api.volumes")

def get_k8s_client():
    return K8sClient()

class VolumeCreateRequest(BaseModel):
    name: str = Field(..., description="Имя сетевого диска (a-z, 0-9, -)")
    size_gb: int = Field(..., description="Размер диска в ГБ", ge=1, le=500)

class VolumeResponse(BaseModel):
    id: int
    name: str
    size_gb: int
    attached_vm_name: Optional[str] = None
    mount_path: Optional[str] = None
    attachment_type: Optional[str] = None
    can_detach: bool = True
    can_delete: bool = True
    status: str
    owner_username: str
    created_at: str


def _invalidate_lvm_metrics_cache() -> None:
    try:
        from app.api.host import _lvm_cache
        _lvm_cache["last_updated"] = 0.0
    except Exception:
        pass


def _guest_ssh_target(vm: VMTask, client: K8sClient):
    """Возвращает (vm_ip, username, password) для парольной Linux-ВМ или None.
    Строго соблюдает ssh_access_policy — никогда не трогает key-only и Windows/ISO ВМ."""
    from app.services.vm_ssh_access import ssh_access_policy
    if not ssh_access_policy(vm).get("web_terminal_enabled"):
        return None

    vm_ip = getattr(vm, "static_ip", None)
    cred_user = None
    cred_pass = None

    if getattr(vm, "vm_password", None):
        try:
            from app.core.crypto import decrypt_secret
            cred_pass = decrypt_secret(vm.vm_password)
        except Exception:
            cred_pass = None

    try:
        k8s_vm = client.get_vm(vm.name) or {}
        if not vm_ip:
            from app.core.netutils import pick_external_ip
            ips = k8s_vm.get("ips") or []
            vm_ip = pick_external_ip(ips) if ips else None
        creds = k8s_vm.get("credentials") or {}
        cred_user = creds.get("username")
        if not cred_pass:
            cred_pass = creds.get("password")
    except Exception:
        pass

    if not vm_ip or not cred_pass:
        return None
    return vm_ip, (cred_user or "ubuntu"), cred_pass


def mount_hotplug_disk_in_guest(vm_ip: str, username: str, password: str,
                                mount_name: str, serial_id: str) -> bool:
    """Ждёт появления hotplug SCSI-диска внутри Linux-ВМ, форматирует в ext4
    ТОЛЬКО полностью пустой том (blkid -p код 2) и монтирует его в /mnt/<mount_name>."""
    import shlex
    from app.services.ssh_inspector import SSHInspector

    safe_mnt = re.sub(r"[^a-zA-Z0-9_-]", "", mount_name) or "disk"
    safe_ser = re.sub(r"[^a-zA-Z0-9_-]", "", serial_id)[:20] or "aegisdisk"
    q_mnt = shlex.quote(f"/mnt/{safe_mnt}")
    q_ser = shlex.quote(safe_ser)

    script = (
        "set -e; "
        "modprobe virtio_scsi 2>/dev/null || true; "
        f"SER={q_ser}; MNT={q_mnt}; DEV=''; "
        "for _ in $(seq 1 45); do "
        "  for h in /sys/class/scsi_host/host*; do "
        "    [ -w \"$h/scan\" ] && echo '- - -' > \"$h/scan\" 2>/dev/null || true; "
        "  done; "
        "  for cand in \"/dev/disk/by-id/scsi-0QEMU_QEMU_HARDDISK_${SER}\" /dev/disk/by-id/*\"${SER}\"*; do "
        "    if [ -b \"$cand\" ]; then DEV=$(readlink -f \"$cand\"); break 2; fi; "
        "  done; "
        "  LS_DEV=$(lsblk -rnpo NAME,SERIAL,TYPE 2>/dev/null | awk -v s=\"$SER\" '$3==\"disk\" && $2==s {print $1; exit}'); "
        "  if [ -n \"$LS_DEV\" ] && [ -b \"$LS_DEV\" ]; then DEV=\"$LS_DEV\"; break; fi; "
        "  for sysb in /sys/block/sd*; do "
        "    [ -e \"$sysb\" ] || continue; "
        "    bname=$(basename \"$sysb\"); "
        "    vpd=$(tr -d '\\000\\r\\n ' < \"$sysb/device/vpd_pg80\" 2>/dev/null || cat \"$sysb/serial\" 2>/dev/null || true); "
        "    case \"$vpd\" in *\"$SER\"*) if [ -b \"/dev/$bname\" ]; then DEV=\"/dev/$bname\"; break 2; fi ;; esac; "
        "  done; "
        "  UNM=''; CNT=0; "
        "  for sysb in /sys/block/sd*; do "
        "    [ -e \"$sysb\" ] || continue; "
        "    bname=$(basename \"$sysb\"); "
        "    vend=$(cat \"$sysb/device/vendor\" 2>/dev/null || true); "
        "    case \"$vend\" in *QEMU*) ;; *) continue ;; esac; "
        "    ls \"$sysb\"/\"$bname\"[0-9]* >/dev/null 2>&1 && continue; "
        "    findmnt -rn -S \"/dev/$bname\" >/dev/null 2>&1 && continue; "
        "    UNM=\"/dev/$bname\"; CNT=$((CNT+1)); "
        "  done; "
        "  if [ \"$CNT\" -eq 1 ] && [ -b \"$UNM\" ]; then DEV=\"$UNM\"; break; fi; "
        "  sleep 1; "
        "done; "
        "[ -n \"$DEV\" ] && [ -b \"$DEV\" ] || exit 1; "
        "if findmnt -rn -S \"$DEV\" >/dev/null 2>&1; then exit 0; fi; "
        "set +e; blkid -p \"$DEV\" >/dev/null 2>&1; RC=$?; set -e; "
        "FRESH=0; "
        "if [ \"$RC\" -eq 2 ]; then mkfs.ext4 -F -L \"$SER\" \"$DEV\" >/dev/null 2>&1; FRESH=1; fi; "
        "mkdir -p \"$MNT\"; "
        "mount \"$DEV\" \"$MNT\"; "
        "[ \"$FRESH\" -eq 1 ] && chmod 0777 \"$MNT\" || true; "
        "UUID=$(blkid -s UUID -o value \"$DEV\" 2>/dev/null || true); "
        "if [ -n \"$UUID\" ] && ! grep -q \"$UUID\" /etc/fstab 2>/dev/null; then "
        "  sed -i \"\\#[[:space:]]${MNT}[[:space:]]#d\" /etc/fstab 2>/dev/null || true; "
        "  printf 'UUID=%s %s ext4 defaults,nofail,x-systemd.device-timeout=5s 0 0\\n' \"$UUID\" \"$MNT\" >> /etc/fstab; "
        "fi"
    )

    users_to_try = list(dict.fromkeys(["root", username, "ubuntu"]))
    for ssh_user in users_to_try:
        if not ssh_user:
            continue
        insp = SSHInspector(vm_ip, ssh_user, password)
        target = jump = None
        try:
            target, jump = insp.open(timeout=6)
            inner = script if ssh_user == "root" else (
                f"sudo -n bash -c {shlex.quote(script)} || "
                f"printf '%s\\n' {shlex.quote(password)} | sudo -S bash -c {shlex.quote(script)}"
            )
            _stdin, stdout, _stderr = target.exec_command(f"bash -c {shlex.quote(inner)}", timeout=60)
            if stdout.channel.recv_exit_status() == 0:
                logger.info(f"Сетевой диск {safe_ser} смонтирован в {vm_ip}:/mnt/{safe_mnt}")
                return True
        except Exception as err:
            logger.debug(f"Автомонтирование диска {safe_ser} ({ssh_user}@{vm_ip}): {err}")
        finally:
            insp.close_clients(target, jump)
    return False


def unmount_hotplug_disk_in_guest(vm_ip: str, username: str, password: str, mount_name: str) -> bool:
    """Безопасно размонтирует /mnt/<mount_name> в госте перед отсоединением SCSI-диска."""
    import shlex
    from app.services.ssh_inspector import SSHInspector

    safe_mnt = re.sub(r"[^a-zA-Z0-9_-]", "", mount_name) or "disk"
    q_mnt = shlex.quote(f"/mnt/{safe_mnt}")
    script = (
        f"MNT={q_mnt}; sync || true; "
        "if mountpoint -q \"$MNT\" 2>/dev/null; then "
        "  umount \"$MNT\" 2>/dev/null || umount -l \"$MNT\" 2>/dev/null || true; "
        "fi; "
        "sed -i \"\\#[[:space:]]${MNT}[[:space:]]#d\" /etc/fstab 2>/dev/null || true"
    )
    for ssh_user in list(dict.fromkeys(["root", username, "ubuntu"])):
        if not ssh_user:
            continue
        insp = SSHInspector(vm_ip, ssh_user, password)
        target = jump = None
        try:
            target, jump = insp.open(timeout=5)
            inner = script if ssh_user == "root" else (
                f"sudo -n bash -c {shlex.quote(script)} || "
                f"printf '%s\\n' {shlex.quote(password)} | sudo -S bash -c {shlex.quote(script)}"
            )
            _stdin, stdout, _stderr = target.exec_command(f"bash -c {shlex.quote(inner)}", timeout=10)
            if stdout.channel.recv_exit_status() == 0:
                return True
        except Exception:
            pass
        finally:
            insp.close_clients(target, jump)
    return False

@router.post("", response_model=VolumeResponse, status_code=status.HTTP_201_CREATED)
def create_volume(req: VolumeCreateRequest, client: K8sClient = Depends(get_k8s_client), current_user: User = Depends(get_current_user)):
    if not re.match(r"^[a-z0-9-]{3,32}$", req.name):
        raise HTTPException(
            status_code=400,
            detail="Имя диска должно содержать только строчные латинские буквы, цифры и дефис."
        )

    db = SessionLocal()
    try:
        # Проверяем квоту накопителя (max_storage_gb)
        if current_user.role != "admin":
            owned_vms = db.query(VMTask).filter(VMTask.owner_id == current_user.id).all()
            owned_vols = db.query(UserVolume).filter(UserVolume.owner_id == current_user.id).all()
            total_storage = sum(vm.disk_gb for vm in owned_vms) + sum(vol.size_gb for vol in owned_vols)
            
            if total_storage + req.size_gb > current_user.max_storage_gb:
                raise HTTPException(
                    status_code=400,
                    detail=f"Недостаточно квоты диска. Свободно: {current_user.max_storage_gb - total_storage} ГБ, запрашивается: {req.size_gb} ГБ."
                )

        full_pvc_name = f"vol-{current_user.id}-{req.name}"

        # Только сетевые диски направляем в отдельный LVM-класс.
        # Существующие диски не переносим и local-path как fallback не используем.
        from app.core.capacity import lock_host_capacity, ensure_storage_capacity, is_lvm_storage_class, LVM_VG_NAME
        storage_class = settings.NETWORK_STORAGE_CLASS
        if not is_lvm_storage_class(storage_class):
            raise HTTPException(status_code=400, detail="NETWORK_STORAGE_CLASS должен указывать на LVM-класс хранения.")
        try:
            sc = client.storage_api.read_storage_class(storage_class)
        except ApiException as error:
            if error.status == 404:
                raise HTTPException(status_code=503, detail=f"Класс сетевых дисков {storage_class} не установлен. Установите OpenEBS LVM: bash scripts/install-openebs-lvm.sh") from None
            raise HTTPException(status_code=503, detail="Не удалось проверить класс хранения сетевых дисков.") from None
        if sc.provisioner != "local.csi.openebs.io" or (sc.parameters or {}).get("volgroup") != LVM_VG_NAME:
            raise HTTPException(status_code=400, detail=f"Класс сетевых дисков должен использовать OpenEBS LVM и группу {LVM_VG_NAME}.")
        lock_host_capacity(db)
        ensure_storage_capacity(db, extra_gb=req.size_gb, k8s=client, storage_class=storage_class)

        # Проверяем уникальность имени диска в БД
        existing = db.query(UserVolume).filter(UserVolume.name == full_pvc_name).first()
        if existing:
            raise HTTPException(status_code=400, detail="Сетевой диск с таким именем уже существует.")

        # Создаем PVC в Kubernetes
        try:
            client.create_pvc(full_pvc_name, req.size_gb, storage_class=storage_class)
        except Exception as e:
            logger.error(f"Failed to create PVC in Kubernetes: {e}")
            raise HTTPException(status_code=500, detail=f"Ошибка создания PVC в кластере: {e}")

        # Сохраняем в БД
        new_vol = UserVolume(
            name=full_pvc_name,
            size_gb=req.size_gb,
            owner_id=current_user.id,
            status="Available"
        )
        db.add(new_vol)
        db.commit()
        db.refresh(new_vol)
        _invalidate_lvm_metrics_cache()

        return VolumeResponse(
            id=new_vol.id,
            name=req.name,
            size_gb=new_vol.size_gb,
            status=new_vol.status,
            owner_username=current_user.username,
            created_at=new_vol.created_at.strftime("%Y-%m-%d %H:%M:%S")
        )
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        db.close()

@router.get("", response_model=List[VolumeResponse])
def list_volumes(current_user: User = Depends(get_current_user), client: K8sClient = Depends(get_k8s_client)):
    db = SessionLocal()
    try:
        if current_user.role == "admin":
            volumes = db.query(UserVolume).all()
        else:
            volumes = db.query(UserVolume).filter(UserVolume.owner_id == current_user.id).all()

        connections = network_disk_connections(db, client, volumes)
        res = []
        for v in volumes:
            owner = db.query(User).filter(User.id == v.owner_id).first()
            owner_name = owner.username if owner else "Unknown"
            
            connection = connections.get(v.name)

            # Убираем префикс vol-ID- из отображаемого имени
            display_name = re.sub(r"^vol-\d+-", "", v.name)
            clean_mnt = re.sub(r"[^a-zA-Z0-9_-]", "", display_name)

            res.append(VolumeResponse(
                id=v.id,
                name=display_name,
                size_gb=v.size_gb,
                attached_vm_name=", ".join(connection.vm_names) if connection else None,
                mount_path=f"/mnt/{clean_mnt}" if connection and clean_mnt else None,
                status=connection.status if connection else "Available",
                attachment_type=connection.attachment_type if connection else None,
                can_detach=connection.can_detach if connection else False,
                can_delete=connection.can_detach if connection else True,
                owner_username=owner_name,
                created_at=v.created_at.strftime("%Y-%m-%d %H:%M:%S")
            ))
        return res
    finally:
        db.close()

@router.post("/{vol_id}/attach/{vm_name}")
def attach_volume(vol_id: int, vm_name: str, client: K8sClient = Depends(get_k8s_client), current_user: User = Depends(get_current_user)):
    db = SessionLocal()
    try:
        vol = db.query(UserVolume).filter(UserVolume.id == vol_id).first()
        if not vol:
            raise HTTPException(status_code=404, detail="Сетевой диск не найден")

        if current_user.role != "admin" and vol.owner_id != current_user.id:
            raise HTTPException(status_code=403, detail="Доступ запрещен: Вы не являетесь владельцем этого диска.")

        if network_disk_connections(db, client, [vol]).get(vol.name):
            raise HTTPException(status_code=400, detail="Диск уже подключен к виртуальной машине.")

        # Находим виртуальную машину
        vm = db.query(VMTask).filter(VMTask.name == vm_name).first()
        if not vm:
            raise HTTPException(status_code=404, detail="Виртуальная машина не найдена")

        if current_user.role != "admin" and vm.owner_id != current_user.id:
            raise HTTPException(status_code=403, detail="Доступ запрещен: Вы не являетесь владельцем этой виртуальной машины.")

        # Горячее подключение в KubeVirt (с предварительной проверкой/ремонтом PVC)
        clean_vol_name = re.sub(r"[^a-zA-Z0-9-]", "", re.sub(r"^vol-\d+-", "", vol.name))
        try:
            if hasattr(client, "ensure_hotplug_pvc_ready"):
                client.ensure_hotplug_pvc_ready(
                    vol.name,
                    vol.size_gb,
                    vm_name=vm.name,
                    storage_class=settings.NETWORK_STORAGE_CLASS,
                )
                _invalidate_lvm_metrics_cache()
            client.add_vm_volume(vm.name, vol.name, volume_name=clean_vol_name)
        except Exception as e:
            logger.error(f"Failed to hotplug volume {vol.name} to VM {vm.name}: {e}")
            raise HTTPException(status_code=500, detail=f"Ошибка горячего подключения в Kubernetes: {e}")

        # Обновляем БД
        vol.attached_vm_id = vm.id
        vol.status = "Attached"
        db.commit()

        # В фоне форматируем (если диск новый и пустой) и монтируем его в /mnt/<имя> внутри ВМ
        import os as _os
        if not _os.environ.get("PYTEST_CURRENT_TEST"):
            ssh_target = _guest_ssh_target(vm, client)
            if ssh_target:
                import threading
                vm_ip, ssh_user, ssh_pass = ssh_target
                serial_id = re.sub(r"[^a-zA-Z0-9_-]", "", clean_vol_name)[:20] or "aegisdisk"
                threading.Thread(
                    target=mount_hotplug_disk_in_guest,
                    args=(vm_ip, ssh_user, ssh_pass, clean_vol_name, serial_id),
                    daemon=True,
                    name=f"aegis-mount-{clean_vol_name}",
                ).start()

        return {
            "status": "Volume attached successfully",
            "vm": vm_name,
            "mount_path": f"/mnt/{clean_vol_name}",
        }
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        db.close()

@router.post("/{vol_id}/detach")
def detach_volume(vol_id: int, client: K8sClient = Depends(get_k8s_client), current_user: User = Depends(get_current_user)):
    db = SessionLocal()
    try:
        vol = db.query(UserVolume).filter(UserVolume.id == vol_id).first()
        if not vol:
            raise HTTPException(status_code=404, detail="Сетевой диск не найден")

        if current_user.role != "admin" and vol.owner_id != current_user.id:
            raise HTTPException(status_code=403, detail="Доступ запрещен: Вы не являетесь владельцем этого диска.")

        connection = network_disk_connections(db, client, [vol]).get(vol.name)
        if not connection:
            raise HTTPException(status_code=400, detail="Диск не подключен к виртуальной машине.")
        if not connection.can_detach:
            raise HTTPException(status_code=400, detail="Диск подключён при создании ВМ или занят операцией; горячее отключение недоступно.")

        # Находим виртуальную машину
        vm = db.query(VMTask).filter(VMTask.name == connection.vm_names[0]).first()
        if not vm:
            raise HTTPException(status_code=404, detail="Связанная ВМ не найдена в системе.")

        # Получаем реальный статус ВМ из Kubernetes
        try:
            k8s_vm = client.get_vm(vm.name)
            vm_status = k8s_vm.get("status")
        except Exception:
            vm_status = vm.status

        if vm_status == "Stopped" or vm_status == "Stopping":
            raise HTTPException(
                status_code=400, 
                detail="Нельзя отключать сетевой диск у выключенной или выключающейся виртуальной машины. Запустите её перед отключением."
            )

        # Размонтируем том внутри гостевой ОС перед горячим извлечением
        import os as _os
        if not _os.environ.get("PYTEST_CURRENT_TEST"):
            ssh_target = _guest_ssh_target(vm, client)
            if ssh_target:
                clean_vol_name = re.sub(r"[^a-zA-Z0-9-]", "", re.sub(r"^vol-\d+-", "", vol.name))
                unmount_hotplug_disk_in_guest(*ssh_target, clean_vol_name)

        # Горячее отключение в KubeVirt
        try:
            client.remove_vm_volume(vm.name, volume_name=connection.volume_name)
        except Exception as e:
            logger.error(f"Failed to hot-unplug volume {vol.name} from VM {vm.name}: {e}")
            raise HTTPException(status_code=500, detail=f"Ошибка горячего отключения в Kubernetes: {e}")

        # Обновляем БД
        vol.attached_vm_id = None
        vol.status = "Available"
        db.commit()

        return {"status": "Volume detached successfully"}
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        db.close()

@router.delete("/{vol_id}", status_code=status.HTTP_200_OK)
def delete_volume(vol_id: int, client: K8sClient = Depends(get_k8s_client), current_user: User = Depends(get_current_user)):
    db = SessionLocal()
    try:
        vol = db.query(UserVolume).filter(UserVolume.id == vol_id).first()
        if not vol:
            raise HTTPException(status_code=404, detail="Сетевой диск не найден")

        if current_user.role != "admin" and vol.owner_id != current_user.id:
            raise HTTPException(status_code=403, detail="Доступ запрещен: Вы не являетесь владельцем этого диска.")

        connection = network_disk_connections(db, client, [vol]).get(vol.name)
        if connection and not connection.can_detach:
            raise HTTPException(status_code=400, detail="Нельзя удалить диск, подключённый при создании ВМ или занятый операцией.")

        # Если диск подключен к ВМ, сначала делаем горячее отключение
        if connection:
            vm = db.query(VMTask).filter(VMTask.name == connection.vm_names[0]).first()
            if not vm:
                raise HTTPException(status_code=400, detail="Диск используется ВМ вне панели. Сначала отключите его от этой ВМ.")
            # Получаем реальный статус ВМ из Kubernetes
            try:
                k8s_vm = client.get_vm(vm.name)
                vm_status = k8s_vm.get("status")
            except Exception:
                vm_status = vm.status

            if vm_status == "Stopped" or vm_status == "Stopping":
                raise HTTPException(
                    status_code=400,
                    detail="Нельзя удалить сетевой диск, подключенный к выключенной или выключающейся виртуальной машине. Включите виртуалку и отключите диск сначала."
                )
            try:
                client.remove_vm_volume(vm.name, volume_name=connection.volume_name)
            except Exception as detach_err:
                logger.warning(f"Auto-detaching volume failed: {detach_err}")
                raise HTTPException(status_code=500, detail="Не удалось отключить диск от ВМ; удаление отменено.") from detach_err

        # Удаляем PVC из Kubernetes
        try:
            client.delete_pvc(vol.name)
        except Exception as e:
            logger.error(f"Failed to delete PVC in Kubernetes: {e}")

        # Удаляем из БД
        db.delete(vol)
        db.commit()
        _invalidate_lvm_metrics_cache()
        return {"status": "Volume deleted successfully"}
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        db.close()
