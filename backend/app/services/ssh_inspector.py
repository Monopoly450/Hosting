import logging
import paramiko
import re

logger = logging.getLogger("app.ssh_inspector")

class SSHInspector:
    def __init__(self, host: str, username: str, password: str = None, port: int = 22,
                 bastion_host: str = None, bastion_port: int = 22,
                 bastion_username: str = None, bastion_password: str = None):
        self.host = host
        self.username = username
        self.password = password
        self.port = port
        # Опциональный jump host (бастион)
        self.bastion_host = bastion_host
        self.bastion_port = bastion_port or 22
        self.bastion_username = bastion_username
        self.bastion_password = bastion_password

    @property
    def uses_bastion(self) -> bool:
        return bool(self.bastion_host and self.bastion_username)

    def open(self, timeout: int = 8):
        """Открывает SSH-соединение к целевому серверу, при необходимости — через бастион.

        Возвращает кортеж (target_client, jump_client|None). Оба клиента нужно закрыть
        через close_clients(), чтобы туннель бастиона не оставался висеть."""
        jump = None
        sock = None
        if self.uses_bastion:
            jump = paramiko.SSHClient()
            jump.set_missing_host_key_policy(paramiko.AutoAddPolicy())
            jump.connect(
                hostname=self.bastion_host,
                port=self.bastion_port,
                username=self.bastion_username,
                password=self.bastion_password,
                timeout=timeout,
                banner_timeout=timeout,
            )
            transport = jump.get_transport()
            # Прокладываем канал direct-tcpip с бастиона до целевого хоста
            sock = transport.open_channel(
                "direct-tcpip", (self.host, self.port), ("127.0.0.1", 0)
            )

        target = paramiko.SSHClient()
        target.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        try:
            target.connect(
                hostname=self.host,
                port=self.port,
                username=self.username,
                password=self.password,
                timeout=timeout,
                banner_timeout=timeout,
                sock=sock,
            )
        except Exception:
            if jump is not None:
                jump.close()
            raise
        return target, jump

    @staticmethod
    def close_clients(target, jump):
        for client in (target, jump):
            if client is not None:
                try:
                    client.close()
                except Exception:
                    pass

    def test_connection(self) -> bool:
        """Проверяет возможность подключения к серверу по SSH (через бастион, если задан)"""
        try:
            target, jump = self.open(timeout=6)
            self.close_clients(target, jump)
            return True
        except Exception as e:
            via = f" через бастион {self.bastion_host}" if self.uses_bastion else ""
            logger.warning(f"Тест подключения SSH к {self.host}{via} не удался: {e}")
            return False

    def execute_command(self, client: paramiko.SSHClient, command: str) -> str:
        """Выполняет команду на удаленном сервере и возвращает вывод"""
        try:
            stdin, stdout, stderr = client.exec_command(command, timeout=5)
            # Ждем завершения
            exit_status = stdout.channel.recv_exit_status()
            if exit_status != 0:
                err = stderr.read().decode('utf-8', errors='ignore')
                logger.debug(f"Команда '{command}' завершилась с кодом {exit_status}. Ошибка: {err}")
            return stdout.read().decode('utf-8', errors='ignore').strip()
        except Exception as e:
            logger.error(f"Ошибка выполнения команды '{command}' на {self.host}: {e}")
            return ""

    def _inspect_windows(self, ssh: paramiko.SSHClient) -> dict:
        """Сбор метрик с внешнего Windows / Hyper-V хоста по OpenSSH (PowerShell)."""
        import json
        from app.services.data_explorer import (
            WINDOWS_POWERSHELL_COLLECTOR_SCRIPT,
            encode_powershell_command,
        )

        ps_cmd = encode_powershell_command(WINDOWS_POWERSHELL_COLLECTOR_SCRIPT)
        stdin, stdout, stderr = ssh.exec_command(ps_cmd, timeout=22)
        out = stdout.read().decode("utf-8", errors="ignore").strip()
        err = stderr.read().decode("utf-8", errors="ignore").strip()
        code = stdout.channel.recv_exit_status()
        if not out:
            return {"status": "Online", "error": f"PowerShell не вернул данные (код {code}): {err[:180]}"}
        idx = out.find("{")
        parsed = json.loads(out[idx:] if idx >= 0 else out)
        os_i = parsed.get("os_info") or {}
        fs_list = parsed.get("filesystems") or []
        c_vol = next((f for f in fs_list if str(f.get("mount", "")).upper().startswith("C:")), fs_list[0] if fs_list else {})
        up_sec = int(os_i.get("uptime_sec") or 0)
        up_str = f"up {up_sec // 3600}h {(up_sec % 3600) // 60}m"
        d_conts = parsed.get("docker_containers") or []
        return {
            "status": "Online",
            "os_name": os_i.get("os_name") or "Windows Server",
            "kernel": os_i.get("kernel") or os_i.get("build") or "",
            "uptime": up_str,
            "cpu": {
                "cores": int(os_i.get("cpu_logical") or os_i.get("cpu_cores") or 1),
                "usage_percent": float(os_i.get("cpu_usage_pct") or 0.0),
            },
            "memory": {
                "total_mb": int(os_i.get("ram_total_mb") or 0),
                "used_mb": int(os_i.get("ram_used_mb") or 0),
                "usage_percent": float(os_i.get("ram_usage_pct") or 0.0),
            },
            "disk": {
                "total_gb": float(c_vol.get("total_gb") or 0.0),
                "used_gb": float(c_vol.get("used_gb") or 0.0),
                "usage_percent": float(c_vol.get("used_pct") or 0.0),
            },
            "processes": [
                {
                    "user": "SYSTEM",
                    "pid": str(p.get("pid", "")),
                    "cpu": str(p.get("cpu_sec", 0)),
                    "mem": f"{p.get('mem_mb', 0)} MB",
                    "command": p.get("name") or p.get("command") or "",
                }
                for p in (parsed.get("processes") or [])[:10]
            ],
            "services": [
                {
                    "unit": s.get("name", ""),
                    "status": s.get("status", "Running"),
                    "description": s.get("display_name") or "",
                }
                for s in (parsed.get("services") or [])[:15]
            ],
            "docker": {
                "installed": bool(d_conts),
                "containers": [
                    {
                        "id": c.get("id", ""),
                        "name": c.get("name", ""),
                        "status": c.get("status", ""),
                        "image": c.get("image", ""),
                    }
                    for c in d_conts
                ],
            },
            "hyperv": parsed.get("hyperv"),
        }

    def inspect(self) -> dict:
        """Подключается к удаленному хосту (через бастион, если задан) и собирает системную информацию"""
        try:
            ssh, jump = self.open(timeout=8)
        except Exception as e:
            logger.error(f"Не удалось подключиться к {self.host}: {e}")
            return {"status": "Offline", "error": str(e)}

        try:
            remote_ver = ""
            try:
                tr = ssh.get_transport()
                remote_ver = (getattr(tr, "remote_version", "") or "").lower()
            except Exception:
                remote_ver = ""
            if "windows" in remote_ver:
                return self._inspect_windows(ssh)

            # 1. Системная информация
            os_release = self.execute_command(ssh, "cat /etc/os-release")
            if not os_release:
                uname_s = self.execute_command(ssh, "uname -s")
                if not uname_s or "windows" in uname_s.lower():
                    return self._inspect_windows(ssh)
            os_name = "Linux"
            os_match = re.search(r'PRETTY_NAME="([^"]+)"', os_release)
            if os_match:
                os_name = os_match.group(1)
            else:
                os_match = re.search(r'NAME="([^"]+)"', os_release)
                if os_match:
                    os_name = os_match.group(1)
            
            kernel_version = self.execute_command(ssh, "uname -r")
            uptime = self.execute_command(ssh, "uptime -p")
            cpu_cores_str = self.execute_command(ssh, "nproc")
            cpu_cores = int(cpu_cores_str) if cpu_cores_str.isdigit() else 1

            # 2. Нагрузка CPU
            # vmstat 1 2 собирает данные за 1 секунду, берем последнюю строчку
            vmstat_out = self.execute_command(ssh, "vmstat 1 2 | tail -n 1")
            cpu_usage_pct = 0.0
            if vmstat_out:
                cols = vmstat_out.split()
                # В стандартном выводе vmstat: 15-я колонка (индекс 14) - это 'id' (idle cpu)
                if len(cols) >= 15:
                    try:
                        idle = int(cols[14])
                        cpu_usage_pct = float(100 - idle)
                    except ValueError:
                        pass

            # 3. RAM (в мегабайтах)
            free_out = self.execute_command(ssh, "free -m")
            mem_total = 0
            mem_used = 0
            mem_pct = 0.0
            if free_out:
                # Ищем строку Mem:
                for line in free_out.split('\n'):
                    if line.startswith("Mem:"):
                        cols = line.split()
                        if len(cols) >= 3:
                            mem_total = int(cols[1])
                            mem_used = int(cols[2])
                            mem_pct = round((mem_used / mem_total) * 100, 1) if mem_total else 0.0
                            break

            # 4. Диск (DF в мегабайтах)
            df_out = self.execute_command(ssh, "df -m / | tail -n 1")
            disk_total_gb = 0.0
            disk_used_gb = 0.0
            disk_pct = 0.0
            if df_out:
                cols = df_out.split()
                # Вывод: Filesystem 1M-blocks Used Available Use% MountedOn
                if len(cols) >= 5:
                    try:
                        total_mb = int(cols[1])
                        used_mb = int(cols[2])
                        disk_total_gb = round(total_mb / 1024, 1)
                        disk_used_gb = round(used_mb / 1024, 1)
                        # Парсим Use% (например, "45%")
                        pct_str = cols[4].replace('%', '')
                        disk_pct = float(pct_str)
                    except ValueError:
                        pass

            # 5. Активные процессы (Топ-10 по CPU)
            ps_out = self.execute_command(ssh, "ps aux --sort=-%cpu | head -n 11")
            processes = []
            if ps_out:
                lines = ps_out.split('\n')
                headers = lines[0].split()
                for line in lines[1:]:
                    cols = line.split(None, 10)
                    if len(cols) >= 11:
                        processes.append({
                            "user": cols[0],
                            "pid": cols[1],
                            "cpu": cols[2],
                            "mem": cols[3],
                            "command": cols[10]
                        })

            # 6. Systemd Службы (Только активные)
            systemctl_out = self.execute_command(ssh, "systemctl list-units --type=service --state=running --no-legend | head -n 15")
            services = []
            if systemctl_out:
                for line in systemctl_out.split('\n'):
                    cols = line.split(None, 4)
                    if len(cols) >= 5:
                        services.append({
                            "unit": cols[0],
                            "status": cols[3],
                            "description": cols[4]
                        })

            # 7. Контейнеры Docker
            docker_installed = True
            docker_containers = []
            docker_check = self.execute_command(ssh, "which docker")
            if not docker_check:
                docker_installed = False
            else:
                # docker ps с разделителем-табуляцией
                docker_out = self.execute_command(ssh, 'docker ps --format "{{.ID}}\t{{.Names}}\t{{.Status}}\t{{.Image}}"')
                if docker_out:
                    for line in docker_out.split('\n'):
                        cols = line.split('\t')
                        if len(cols) >= 4:
                            docker_containers.append({
                                "id": cols[0],
                                "name": cols[1],
                                "status": cols[2],
                                "image": cols[3]
                            })

            return {
                "status": "Online",
                "os_name": os_name,
                "kernel": kernel_version,
                "uptime": uptime,
                "cpu": {
                    "cores": cpu_cores,
                    "usage_percent": cpu_usage_pct
                },
                "memory": {
                    "total_mb": mem_total,
                    "used_mb": mem_used,
                    "usage_percent": mem_pct
                },
                "disk": {
                    "total_gb": disk_total_gb,
                    "used_gb": disk_used_gb,
                    "usage_percent": disk_pct
                },
                "processes": processes,
                "services": services,
                "docker": {
                    "installed": docker_installed,
                    "containers": docker_containers
                }
            }
        except Exception as e:
            logger.error(f"Ошибка парсинга метрик с {self.host}: {e}")
            return {"status": "Online", "error": f"Ошибка сбора метрик: {str(e)}"}
        finally:
            self.close_clients(ssh, jump)
