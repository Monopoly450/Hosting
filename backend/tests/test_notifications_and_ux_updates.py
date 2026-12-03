from __future__ import annotations

import datetime
import os
import sys
from types import SimpleNamespace as NS
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException
from kubernetes.client.rest import ApiException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

os.environ.setdefault("ADMIN_TOKEN", "test-admin-token")
os.environ.setdefault("AEGIS_SECRET_KEY", "test-secret-key")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://postgres:postgres@localhost:5432/aegis")
os.environ.setdefault("IMAGES_DIR", "/tmp/aegis-test-images")

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.core.database import Base
from app.core.diagnostics import emit_notification, extract_error_diagnostics, log_detailed_error
from app.core.k8s_client import K8sClient
from app.models.models import AppDeployment, SystemNotification, User, VMTask


@pytest.fixture()
def sqlite_db():
    eng = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(
        bind=eng,
        tables=[
            User.__table__,
            VMTask.__table__,
            AppDeployment.__table__,
            SystemNotification.__table__,
        ],
    )
    Session = sessionmaker(bind=eng)
    sess = Session()
    try:
        yield sess
    finally:
        sess.close()


def test_diagnostics_extracts_root_and_caller_locations(caplog):
    """При обёртке `except Exception as e: raise HTTPException(500, detail=str(e))`
    диагностика должна показывать И первопричину, И место вызова, и писать полный блок в лог."""
    def inner_broken_helper():
        raise ValueError("Сбой монтирования тома /dev/sdb")

    def outer_route_handler():
        try:
            inner_broken_helper()
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

    caught = None
    try:
        outer_route_handler()
    except HTTPException as exc:
        caught = exc

    assert caught is not None
    info = extract_error_diagnostics(exc=caught, detail=caught.detail)
    assert "inner_broken_helper()" in info["location"]
    assert "outer_route_handler()" in info["location"]
    assert "ValueError" in info["how"]
    assert "Сбой монтирования тома /dev/sdb" in info["how"]
    assert "inner_broken_helper" in info["traceback"]

    import logging
    test_log = logging.getLogger("app.test_diag")
    with caplog.at_level("ERROR", logger="app.test_diag"):
        log_detailed_error(
            test_log,
            operation="Подключение сетевого диска к ВМ",
            exc=caught,
            detail=caught.detail,
            error_id="deadbeef1234",
            status_code=500,
            method="POST",
            path="/api/volumes/1/attach",
            username="admin",
        )
    assert "ВО ВРЕМЯ ЧЕГО : Подключение сетевого диска к ВМ" in caplog.text
    assert "ГДЕ ИМЕННО    :" in caplog.text
    assert "КАК ПРОИЗОШЛО :" in caplog.text
    assert "СТЕКТРЕЙС     :" in caplog.text


def test_notifications_emit_and_deduplicate(sqlite_db):
    emit_notification(
        title="Запуск ВМ «vm-alpha»",
        message="Выполнено пользователем admin",
        level="success",
        category="vm",
        username="admin",
        db=sqlite_db,
    )
    emit_notification(
        title="Ошибка ОЗУ",
        message="Недостаточно памяти",
        level="error",
        category="vm",
        dedup_key="vm-oom:vm-alpha",
        db=sqlite_db,
    )
    # Повтор с тем же dedup_key должен быть подавлен
    emit_notification(
        title="Ошибка ОЗУ (дубль)",
        message="Недостаточно памяти",
        level="error",
        category="vm",
        dedup_key="vm-oom:vm-alpha",
        db=sqlite_db,
    )
    rows = sqlite_db.query(SystemNotification).all()
    assert len(rows) == 2


def test_docker_stop_and_restart_are_disabled():
    from app.api.docker_admin import manage_container

    fake_docker = MagicMock()
    for forbidden in ("stop", "restart"):
        with pytest.raises(HTTPException) as ei:
            manage_container("cid123", forbidden, client=fake_docker)
        assert ei.value.status_code == 403
    fake_docker.manage_container.assert_not_called()

    manage_container("cid123", "start", client=fake_docker)
    fake_docker.manage_container.assert_called_once_with("cid123", "start")


def test_github_sync_removed_from_infra():
    from app.api import infra

    paths = [getattr(r, "path", "") for r in infra.router.routes]
    assert "/git-info" not in paths
    assert "/git-pull" not in paths

    repo_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    with open(os.path.join(repo_root, "frontend/src/components/InfraPanel.jsx"), encoding="utf-8") as f:
        jsx = f.read()
    assert "Синхронизация с GitHub" not in jsx
    assert "/api/infra/git-pull" not in jsx
    assert "/api/infra/git-info" not in jsx

    with open(os.path.join(repo_root, "frontend/src/components/DockerPanel.jsx"), encoding="utf-8") as f:
        docker_jsx = f.read()
    assert "'stop'" not in docker_jsx
    assert "'restart'" not in docker_jsx


def test_vm_unschedulable_insufficient_memory_becomes_error_not_scheduling(sqlite_db, monkeypatch):
    """Если в KubeVirt ВМ застряла в Scheduling с PodScheduled=False (Insufficient memory),
    статус обязан стать Error (а не Scheduling / «Планирование...») и создать уведомление."""
    vm_row = VMTask(
        name="heavy-vm",
        os_type="ubuntu",
        cpu_cores=4,
        memory_gb=16,
        disk_gb=20,
        status="Starting",
    )
    sqlite_db.add(vm_row)
    sqlite_db.commit()

    # Не закрываем in-memory сессию при выходе из _parse_vm_object
    monkeypatch.setattr(sqlite_db, "close", lambda: None)
    monkeypatch.setattr("app.db.SessionLocal", lambda: sqlite_db)

    client = K8sClient.__new__(K8sClient)

    def no_secret(*_a, **_kw):
        raise ApiException(status=404)

    unsched_pod = NS(
        status=NS(
            pod_ip=None,
            conditions=[
                NS(
                    type="PodScheduled",
                    status="False",
                    reason="Unschedulable",
                    message="0/1 nodes are available: 1 Insufficient memory.",
                )
            ],
            container_statuses=[],
        )
    )
    client.core_api = NS(
        read_namespaced_secret=no_secret,
        list_namespaced_pod=lambda **_kw: NS(items=[unsched_pod]),
    )

    vm_obj = {"metadata": {"name": "heavy-vm", "namespace": "default"}, "spec": {"running": True}}
    vmi_obj = {"metadata": {}, "status": {"phase": "Scheduling"}}

    parsed = client._parse_vm_object(vm_obj, vmi_obj)
    assert parsed["status"] == "Error"
    assert "Недостаточно оперативной памяти" in (parsed["error_message"] or "")

    sqlite_db.refresh(vm_row)
    assert vm_row.status == "Error"
    notifs = sqlite_db.query(SystemNotification).filter_by(level="error").all()
    assert len(notifs) == 1
    assert "heavy-vm" in notifs[0].title


def test_preflight_ram_check_sets_error_and_notifies(sqlite_db, monkeypatch):
    from app.api.vms import _verify_host_ram_for_vm_start

    user = User(username="admin", password_hash="x", role="admin")
    sqlite_db.add(user)
    sqlite_db.commit()

    vm_row = VMTask(
        name="big-ram-vm",
        os_type="ubuntu",
        cpu_cores=2,
        memory_gb=12,
        disk_gb=20,
        owner_id=user.id,
        status="Stopped",
    )
    sqlite_db.add(vm_row)
    sqlite_db.commit()

    monkeypatch.setattr(
        "app.core.capacity.host_totals",
        lambda: {"cpu": 8, "ram_gb": 16.0, "ram_used_gb": 13.5, "disk_gb": 100.0, "disk_free_gb": 60.0},
    )

    with pytest.raises(HTTPException) as ei:
        _verify_host_ram_for_vm_start(sqlite_db, vm_row, "big-ram-vm", user, None, "Запуск ВМ")

    assert ei.value.status_code == 400
    assert "Недостаточно оперативной памяти" in ei.value.detail
    assert vm_row.status == "Error"
    assert "требуется 12 ГБ" in (vm_row.error_message or "")

    notifs = sqlite_db.query(SystemNotification).all()
    assert len(notifs) == 1
    assert notifs[0].level == "error"
    assert "нехватка ОЗУ" in notifs[0].title


def test_deployment_status_mirrors_vm_and_building_states(sqlite_db, monkeypatch):
    from app.api import deployments
    from app.models.models import Domain

    Base.metadata.create_all(bind=sqlite_db.get_bind(), tables=[Domain.__table__])
    monkeypatch.setattr(sqlite_db, "close", lambda: None)
    monkeypatch.setattr(deployments, "SessionLocal", lambda: sqlite_db)

    vm_row = VMTask(
        name="app-vm",
        os_type="ubuntu",
        cpu_cores=2,
        memory_gb=4,
        disk_gb=20,
        status="Running",
    )
    sqlite_db.add(vm_row)
    sqlite_db.commit()

    dep = AppDeployment(
        name="app-vm",
        repo_url="https://github.com/example/app",
        branch="main",
        stack="compose",
        app_port=3000,
        vm_id=vm_row.id,
        vm_name="app-vm",
        status="Deploying",
        created_at=datetime.datetime.utcnow(),
    )
    sqlite_db.add(dep)
    sqlite_db.commit()

    fake_state = {"status": "Running", "port_open": False}

    class FakeK8s:
        def get_vm(self, name):
            return {
                "name": name,
                "status": fake_state["status"],
                "ips": ["172.20.0.55"],
                "ssh_port": 22001,
                "error_message": fake_state.get("error_message"),
            }

        def get_vm_metrics(self, name):
            return {"status": "Running", "cpu_milli": 500.0, "memory_mb": 1024.0}

    monkeypatch.setattr("app.core.k8s_client.K8sClient", FakeK8s)
    monkeypatch.setattr("app.core.netutils.port_is_open", lambda ip, port, timeout=0.4: fake_state["port_open"])

    # 1. Пока идёт первичная сборка и порт ещё не слушает -> статус "Building"
    res1 = deployments._enrich(dep, "admin")
    assert res1.status == "Building"
    assert res1.cpu_usage_percent == 25.0
    assert res1.memory_usage_percent == 25.0

    # 2. Порт приложения поднялся -> статус переходит в "Running" (как у ВМ)
    fake_state["port_open"] = True
    res2 = deployments._enrich(dep, "admin")
    assert res2.status == "Running"

    # 3. ВМ остановили -> статус деплоя тоже "Stopped"
    fake_state["status"] = "Stopped"
    res3 = deployments._enrich(dep, "admin")
    assert res3.status == "Stopped"

    # 4. ВМ упала в ошибку (например, нехватка ОЗУ) -> статус деплоя "Error"
    fake_state["status"] = "Error"
    fake_state["error_message"] = "Недостаточно ОЗУ"
    res4 = deployments._enrich(dep, "admin")
    assert res4.status == "Error"
    assert res4.status_reason == "Недостаточно ОЗУ"


def test_collect_active_tasks_tracks_vm_import_and_deployments(sqlite_db, monkeypatch):
    from app.api.notifications import _collect_active_tasks
    from app.models.models import Domain, VMArchive

    Base.metadata.create_all(bind=sqlite_db.get_bind(), tables=[Domain.__table__, VMArchive.__table__])
    admin = User(username="admin", password_hash="x", role="admin")
    sqlite_db.add(admin)
    sqlite_db.commit()

    vm1 = VMTask(name="nnnn", os_type="ubuntu", cpu_cores=2, memory_gb=2, disk_gb=20, owner_id=admin.id, status="Running")
    sqlite_db.add(vm1)
    sqlite_db.commit()

    class FakeK8s:
        def list_vms(self):
            return [
                {"name": "nnnn", "status": "Importing", "import_progress": "12.06%", "ips": [], "backup_operation": None}
            ]

    monkeypatch.setattr("app.core.k8s_client.K8sClient", FakeK8s)
    active = _collect_active_tasks(sqlite_db, admin)
    assert len(active) == 1
    assert active[0]["title"] == "Импорт образа ВМ «nnnn»"
    assert active[0]["progress"] == 12.1


def test_all_slide_overs_and_modals_are_wrapped_in_portal():
    """Все боковые панели (.slide-over-overlay) и модалки (.modal-overlay, .console-modal-backdrop)
    обязаны рендериться через <Portal>, иначе любой transform у родителя ломает position: fixed."""
    import glob
    import re

    repo_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    jsx_files = glob.glob(os.path.join(repo_root, "frontend/src/**/*.jsx"), recursive=True)
    assert jsx_files

    overlay_re = re.compile(r'className="(?:slide-over-overlay|modal-overlay|console-modal-backdrop)"')
    for path in jsx_files:
        with open(path, encoding="utf-8") as f:
            lines = f.readlines()
        for idx, line in enumerate(lines):
            if overlay_re.search(line):
                prev_window = "".join(lines[max(0, idx - 3): idx + 1])
                assert "<Portal>" in prev_window, (
                    f"{os.path.relpath(path, repo_root)}:{idx + 1} использует fixed-оверлей без <Portal>"
                )


def test_tablet_side_drawers_use_dynamic_viewport_and_touch_scroll():
    """На планшетах (iPadOS Safari / Android Chrome) 100vh превышает видимую область
    из-за адресной строки и экранной клавиатуры. Боковые окна обязаны опираться на
    --app-height / 100dvh, иметь touch-прокрутку и не сжимать дочерние блоки во flex."""
    import glob
    import re

    repo_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    with open(os.path.join(repo_root, "frontend/src/index.css"), encoding="utf-8") as fh:
        css = re.sub(r"/\*.*?\*/", "", fh.read(), flags=re.S)
    with open(os.path.join(repo_root, "frontend/src/main.jsx"), encoding="utf-8") as fh:
        main_src = fh.read()

    assert "visualViewport" in main_src and "--app-height" in main_src

    overlay_block = css[css.index(".slide-over-overlay {"):]
    overlay_block = overlay_block[:overlay_block.index("}")]
    assert "var(--app-height, 100dvh)" in overlay_block
    assert "100vh" not in overlay_block

    content_block = css[css.index(".slide-over-content {"):]
    content_block = content_block[:content_block.index("}")]
    assert "100vh" not in content_block

    body_block = css[css.index(".slide-over-body {"):]
    body_block = body_block[:body_block.index("}")]
    assert "-webkit-overflow-scrolling: touch" in body_block
    assert "overscroll-behavior-y: contain" in body_block
    assert ".slide-over-body::after" in css
    assert "flex-shrink: 0 !important" in css

    for path in glob.glob(os.path.join(repo_root, "frontend/src/**/*.jsx"), recursive=True):
        with open(path, encoding="utf-8") as fh:
            src = fh.read()
        assert "height: '100%'" not in src or "<form" not in src or not re.search(
            r"<form[^>]*height:\s*['\"]100%['\"]", src
        ), f"{os.path.relpath(path, repo_root)} задаёт height: '100%' на <form> внутри шторки"
