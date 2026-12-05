from docker.errors import ImageNotFound

from app.core.docker_client import HostDockerClient


class _FakeImage:
    def __init__(self, tags, img_id="sha256:abcdef1234567890"):
        self.tags = tags
        self.id = img_id


class _FakeContainer:
    def __init__(self, cid, name, status="running", attrs=None, raise_image_not_found=False):
        self.id = cid
        self.name = name
        self.status = status
        self.attrs = attrs or {}
        self._raise = raise_image_not_found

    @property
    def image(self):
        if self._raise:
            raise ImageNotFound("404 Client Error: No such image")
        return _FakeImage(["nginx:alpine"])


def test_list_containers_survives_missing_image_and_null_port_bindings():
    """Регрессионный тест: если у одного из контейнеров старый образ уже удалён (ImageNotFound
    во время docker compose up --build), list_containers() не должен падать с 500."""
    hc = HostDockerClient.__new__(HostDockerClient)
    c_ok = _FakeContainer(
        "1111111111112222",
        "hosting-frontend-1",
        status="running",
        attrs={"HostConfig": {"PortBindings": {"80/tcp": [{"HostPort": "8080"}]}}, "Config": {"Image": "hosting-frontend"}},
    )
    c_orphan = _FakeContainer(
        "bec6ba74e2dd9999",
        "old-recreated-container",
        status="exited",
        attrs={"HostConfig": {"PortBindings": None}, "Config": {"Image": "hosting-backend:old"}, "Image": "sha256:bec6ba74e2dd7b73"},
        raise_image_not_found=True,
    )
    hc.client = type("FakeDocker", (), {"containers": type("C", (), {"list": staticmethod(lambda all=True: [c_ok, c_orphan])})()})()

    items = hc.list_containers()
    assert len(items) == 2
    assert items[0]["image"] == "nginx:alpine"
    assert items[0]["ports"] == ["8080->80/tcp"]
    assert items[1]["image"] == "hosting-backend:old"
    assert items[1]["ports"] == []
