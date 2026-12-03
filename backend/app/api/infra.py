from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel
import docker
import subprocess
import re

router = APIRouter()


def get_docker_client():
    try:
        client = docker.DockerClient(base_url="unix://var/run/docker.sock", timeout=30)
        client.ping()
        return client
    except Exception:
        return None


class CommandRequest(BaseModel):
    command: str


def is_command_whitelisted(cmd: str) -> bool:
    allowed_exact = {
        "df -h",
        "free -m",
        "docker ps",
        'docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"',
        "docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'",
        "ip -br addr",
        "ip a",
        "ip addr",
        "ip r",
        "ip route",
        "uptime",
        "iptables -t nat -vnL --line-numbers",
        "iptables -t nat -vnL",
        "iptables -vnL",
        "iptables -t nat -L -v -n",
        "iptables -L -v -n",
        "kubectl get nodes",
        "kubectl get pods -A",
        "kubectl get services -A",
    }
    cleaned = cmd.strip()
    if cleaned in allowed_exact:
        return True

    ip_pattern = r"(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)"

    prerouting_regex = re.compile(
        rf"^iptables\s+-t\s+nat\s+-A\s+PREROUTING\s+-p\s+tcp\s+--dport\s+2222\s+-j\s+DNAT\s+--to-destination\s+({ip_pattern}):22$"
    )
    forward_regex = re.compile(
        rf"^iptables\s+-A\s+FORWARD\s+-p\s+tcp\s+-d\s+({ip_pattern})\s+--dport\s+22\s+-j\s+ACCEPT$"
    )

    if prerouting_regex.match(cleaned):
        return True
    if forward_regex.match(cleaned):
        return True

    return False


@router.get("/logs")
def get_service_logs(service: str = Query(..., description="Имя сервиса"), tail: int = Query(250, ge=10, le=2000)):
    """Возвращает последние строки логов указанного системного контейнера."""
    client = get_docker_client()
    if not client:
        raise HTTPException(status_code=503, detail="Docker Daemon недоступен.")

    service_map = {
        "backend": "hosting-backend",
        "worker": "hosting-worker",
        "caddy": "aegis-caddy",
        "frontend": "hosting-frontend",
        "orchestrator": "aegis-orchestrator",
        "vds-frontend": "vds-frontend",
        "db": "aegis-db",
    }

    container_name = service_map.get(service, service)
    try:
        container = client.containers.get(container_name)
        logs = container.logs(tail=tail, stdout=True, stderr=True)
        return {"service": service, "container": container_name, "logs": logs.decode("utf-8", errors="replace")}
    except Exception as e:
        raise HTTPException(status_code=404, detail=f"Не удалось получить логи для {container_name}: {str(e)}")


@router.post("/execute-command")
def execute_command(req: CommandRequest):
    """Выполняет разрешенную диагностическую команду на хост-сервере через nsenter."""
    cmd = req.command

    if not is_command_whitelisted(cmd):
        raise HTTPException(
            status_code=403,
            detail="Выполнение этой команды запрещено политикой безопасности (Command is not whitelisted).",
        )

    try:
        nsenter_cmd = ["nsenter", "--target", "1", "--mount", "--uts", "--ipc", "--net", "--pid", "sh", "-c", cmd]
        res = subprocess.run(nsenter_cmd, capture_output=True, text=True, timeout=30)
        return {"status": "success", "output": res.stdout + res.stderr}
    except Exception as e:
        try:
            res = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=10)
            return {"status": "local_success", "output": f"Stdout:\n{res.stdout}\n\nStderr:\n{res.stderr}"}
        except Exception as local_err:
            raise HTTPException(status_code=500, detail=f"Ошибка выполнения на хосте: {str(e)} (Локально: {str(local_err)})")
