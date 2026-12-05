import logging
import docker
from docker.errors import DockerException

logger = logging.getLogger("app.docker_client")


def ensure_image(cli, image: str, timeout_note: str = ""):
    """Гарантирует наличие образа локально, скачивая его при необходимости.

    `containers.run()` подтягивает образ сам, а `containers.create()` — нет:
    он падает с «No such image». Мы используем create (нужно положить файл
    конфигурации до старта контейнера), поэтому pull выполняем явно.
    """
    from docker.errors import ImageNotFound
    try:
        cli.images.get(image)
        return False
    except ImageNotFound:
        logger.info(f"Образ {image} не найден локально, скачиваю... {timeout_note}")
        cli.images.pull(image)
        logger.info(f"Образ {image} скачан.")
        return True


class HostDockerClient:
    def __init__(self):
        self.client = None
        self.connect()

    def connect(self):
        """Пытается подключиться к Docker Daemon через локальный сокет"""
        try:
            # unix://var/run/docker.sock - дефолтный путь в Linux
            self.client = docker.DockerClient(base_url="unix://var/run/docker.sock", timeout=5)
            # Проверяем соединение с помощью простого вызова ping
            self.client.ping()
            logger.info("Успешное подключение к Docker Daemon на хосте.")
        except DockerException as e:
            logger.error(f"Не удалось подключиться к Docker Daemon: {e}")
            self.client = None

    def is_available(self) -> bool:
        if not self.client:
            self.connect()
        return self.client is not None

    def list_containers(self) -> list:
        """Получить список всех контейнеров на хосте (активных и остановленных)"""
        if not self.is_available():
            raise Exception("Docker Daemon недоступен на хосте (проверьте монтирование /var/run/docker.sock)")
        
        try:
            containers = self.client.containers.list(all=True)
            result = []
            for c in containers:
                # Парсим порты в удобный формат (защита от PortBindings=None)
                ports_dict = (c.attrs.get("HostConfig") or {}).get("PortBindings") or {}
                ports = []
                for container_port, host_bindings in ports_dict.items():
                    if host_bindings:
                        host_port = host_bindings[0].get("HostPort")
                        ports.append(f"{host_port}->{container_port}")

                # Безопасное определение имени образа: у удаляемого или старого остановленного
                # контейнера старый слой sha256 может быть уже удалён (docker.errors.ImageNotFound),
                # поэтому не даём c.image ронять весь список контейнеров.
                cfg_image = (c.attrs.get("Config") or {}).get("Image") or ""
                raw_img_id = (c.attrs.get("Image") or "").replace("sha256:", "")[:12]
                try:
                    img_obj = c.image
                    image_label = img_obj.tags[0] if getattr(img_obj, "tags", None) else (cfg_image or img_obj.id.replace("sha256:", "")[:12])
                except Exception:
                    image_label = cfg_image or (f"<удалён:{raw_img_id}>" if raw_img_id else "unknown")

                result.append({
                    "id": c.id[:12],
                    "full_id": c.id,
                    "name": c.name,
                    "image": image_label,
                    "status": c.status, # running, exited, paused, etc.
                    "created": c.attrs.get("Created", ""),
                    "ports": ports,
                    "command": " ".join((c.attrs.get("Config") or {}).get("Cmd") or [])
                })
            return result
        except Exception as e:
            logger.error(f"Ошибка получения списка контейнеров: {e}")
            raise e

    def manage_container(self, container_id: str, action: str) -> dict:
        """Управление жизненным циклом контейнера (start, stop, restart)"""
        if not self.is_available():
            raise Exception("Docker Daemon недоступен.")
            
        try:
            container = self.client.containers.get(container_id)
            if action == "start":
                container.start()
            elif action == "stop":
                container.stop(timeout=10)
            elif action == "restart":
                container.restart(timeout=10)
            else:
                raise ValueError(f"Неподдерживаемое действие: {action}")
                
            logger.info(f"Выполнено действие {action} для контейнера {container.name} ({container_id})")
            return {"status": "success", "id": container_id, "action": action}
        except Exception as e:
            logger.error(f"Ошибка управления контейнером {container_id} (действие {action}): {e}")
            raise e
