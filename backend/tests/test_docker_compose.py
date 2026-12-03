"""Проверки docker-compose.yml, которые легко сломать незаметно.

Живой инцидент: `${CLOUDFLARE_TUNNEL_TOKEN:?...}` (обязательная переменная)
на сервисе `cloudflared` ломала КАЖДЫЙ `docker compose` (up, ps, даже
--help) на КАЖДОЙ установке — не только у тех, кто подключает Cloudflare
Tunnel. Причина: Docker Compose интерполирует переменные всех сервисов при
разборе файла и только потом фильтрует их по активным профилям — `profiles:`
не защищает `:?required` от срабатывания раньше времени.
"""
import os
import re

import pytest
import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def _compose_text() -> str:
    with open(os.path.join(ROOT, "docker-compose.yml"), encoding="utf-8") as f:
        return f.read()


def _compose() -> dict:
    return yaml.safe_load(_compose_text())


def test_compose_file_is_valid_yaml():
    d = _compose()
    assert "cloudflared" in d["services"]


def test_minio_builds_locally_when_upstream_images_are_unavailable():
    svc = _compose()["services"]["minio"]
    assert svc["build"] == "./minio"
    assert svc["image"] == "aegis-minio:RELEASE.2025-09-07T16-13-09Z"
    assert svc["pull_policy"] == "build"
    assert "minio_data:/data" in svc["volumes"]
    assert svc["command"] == 'server /data --console-address ":9001"'


@pytest.mark.parametrize("arch,digest", [
    ("amd64", "01f866e9c5f9b87c2b09116fa5d7c06695b106242d829a8bb32990c00312e891"),
    ("arm64", "14c8c9616cfce4636add161304353244e8de383b2e2752c0e9dad01d4c27c12c"),
])
def test_backend_mc_download_is_pinned_and_verified_for_target_architecture(arch, digest):
    with open(os.path.join(ROOT, "backend", "Dockerfile"), encoding="utf-8") as stream:
        dockerfile = stream.read()
    block = re.search(r"RUN mc_arch=.*?(?=\n\n)", dockerfile, re.S)
    assert block, "mc needs its own fail-fast install and executable check"
    install = block.group()
    assert 'dpkg --print-architecture' in install
    assert 'uname -m' not in install
    assert 'mc_release="RELEASE.2025-08-13T08-35-41Z"' in install
    assert f'{arch}) mc_sha="{digest}"' in install
    assert 'curl -fSL --retry 3' in install
    assert 'https://github.com/minio/mc/releases/download/' in install
    assert 'mc.linux-${mc_arch}.${mc_release}' in install
    assert install.index('sha256sum --check') < install.index('chmod 755') < install.index('mc --version')
    assert 'curl -sSL "https://dl.min.io' not in dockerfile


def test_backend_and_worker_share_the_verified_mc_image_build():
    services = _compose()["services"]
    assert services["backend"]["build"] == services["worker"]["build"]
    assert services["backend"]["image"] == services["worker"]["image"] == "aegis-backend:local"
    assert services["backend"]["pull_policy"] == services["worker"]["pull_policy"] == "build"


@pytest.mark.parametrize("service", ["backend", "worker"])
@pytest.mark.parametrize("key", ["MINIO_ROOT_USER", "MINIO_ROOT_PASSWORD"])
def test_s3_clients_receive_the_same_credentials_as_minio(service, key):
    services = _compose()["services"]
    def environment(name):
        return dict(entry.split("=", 1) for entry in services[name]["environment"])
    expected = environment("minio")[key]
    assert environment(service).get(key) == expected, (
        f"{service} must receive {key} from .env, not use the Python fallback"
    )
    if key == "MINIO_ROOT_PASSWORD":
        assert "${MINIO_ROOT_PASSWORD:?" in expected


def test_no_required_variable_on_a_profiled_service():
    """Общий случай, а не только cloudflared: `:?` на переменной сервиса,
    у которого есть `profiles:`, ломает compose для всех, кто этот профиль
    не использует — с этим уже наступили один раз."""
    d = _compose()
    for name, svc in d["services"].items():
        if "profiles" not in svc:
            continue
        blob = yaml.dump(svc)
        assert ":?" not in blob, (
            f"сервис {name} под профилем использует обязательную переменную "
            f"(:?) — это ломает docker compose даже без активного профиля"
        )


def test_cloudflare_tunnel_token_has_a_safe_default():
    compose = _compose_text()
    m = re.search(r"cloudflared:.*?(?=\n  \w+:|\Z)", compose, re.S)
    assert m, "сервис cloudflared не найден в docker-compose.yml"
    block = m.group(0)
    assert "CLOUDFLARE_TUNNEL_TOKEN:-" in block
    assert "CLOUDFLARE_TUNNEL_TOKEN:?" not in block


def test_cloudflared_only_starts_under_its_own_profile():
    d = _compose()
    assert d["services"]["cloudflared"]["profiles"] == ["cloudflare"]


def test_mandatory_secrets_still_fail_fast():
    """Обратная сторона того же теста: пароли, нужные ВСЕГДА (не под
    профилем), обязаны остаться обязательными — иначе бэкенд молча
    стартует с пустым паролем к БД."""
    compose = _compose_text()
    for var in ("POSTGRES_PASSWORD", "ADMIN_TOKEN", "RABBITMQ_USER"):
        assert f"{{{var}:?" in compose, f"{var} должен быть обязательным"


def test_python311_annotations_and_systemd_working_dir():
    import ast
    import glob

    install_src = open(os.path.join(ROOT, "install.sh"), encoding="utf-8").read()
    assert 'WorkingDirectory="' not in install_src
    assert "WorkingDirectory=${PROJECT_DIR}" in install_src
    assert 'source "${PROJECT_DIR}/.env"' not in install_src
    assert "CONFIG_DIR=/etc/dnsmasq.d,.dpkg-dist,.dpkg-old,.dpkg-new" in install_src
    assert "port=0" in install_src
    assert "#bind-interfaces" in install_src
    assert "systemctl reset-failed dnsmasq" in install_src
    assert "/etc/systemd/resolved.conf.d/aegis-dns.conf" in install_src
    assert 'docker compose pull "$pull_svc"' in install_src
    assert 'wait_crd_ready "kubevirts.kubevirt.io"' in install_src
    assert 'wait_crd_ready "cdis.cdi.kubevirt.io"' in install_src

    builtins_set = set(dir(__import__("builtins")))
    errors = []
    py_paths = sorted(
        glob.glob(os.path.join(ROOT, "backend", "app", "**", "*.py"), recursive=True)
        + glob.glob(os.path.join(ROOT, "backend", "dns_manager", "**", "*.py"), recursive=True)
        + glob.glob(os.path.join(ROOT, "backend", "dns_portal", "**", "*.py"), recursive=True)
    )
    for path in py_paths:
        src = open(path, encoding="utf-8").read()
        tree = ast.parse(src, filename=path)
        if any(
            isinstance(n, ast.ImportFrom) and n.module == "__future__" and any(a.name == "annotations" for a in n.names)
            for n in tree.body
        ):
            continue
        defined = set(builtins_set) | {"__name__", "__file__", "__doc__", "__package__"}

        def check_expr(expr, scope_names, lineno):
            if expr is None:
                return
            for sub in ast.walk(expr):
                if isinstance(sub, ast.Name) and isinstance(sub.ctx, ast.Load):
                    if sub.id not in scope_names and "*" not in scope_names:
                        errors.append(f"{path}:{getattr(sub, 'lineno', lineno)}: undefined {sub.id!r}")

        def walk_body(stmts, outer_names):
            local = set(outer_names)
            for stmt in stmts:
                if isinstance(stmt, (ast.Import, ast.ImportFrom)):
                    for alias in stmt.names:
                        local.add("*" if alias.name == "*" else (alias.asname or alias.name).split(".")[0])
                elif isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    for dec in stmt.decorator_list:
                        check_expr(dec, local, stmt.lineno)
                    for a in stmt.args.posonlyargs + stmt.args.args + stmt.args.kwonlyargs:
                        check_expr(a.annotation, local, stmt.lineno)
                    for d in stmt.args.defaults + [x for x in stmt.args.kw_defaults if x is not None]:
                        check_expr(d, local, stmt.lineno)
                    check_expr(stmt.returns, local, stmt.lineno)
                    local.add(stmt.name)
                elif isinstance(stmt, ast.ClassDef):
                    for dec in stmt.decorator_list:
                        check_expr(dec, local, stmt.lineno)
                    for b in stmt.bases:
                        check_expr(b, local, stmt.lineno)
                    local.add(stmt.name)
                    walk_body(stmt.body, local)
                elif isinstance(stmt, ast.Assign):
                    for t in stmt.targets:
                        if isinstance(t, ast.Name):
                            local.add(t.id)
                elif isinstance(stmt, ast.AnnAssign):
                    check_expr(stmt.annotation, local, stmt.lineno)
                    if isinstance(stmt.target, ast.Name):
                        local.add(stmt.target.id)
                elif isinstance(stmt, (ast.Try, ast.If, ast.For, ast.With)):
                    for attr in ("body", "orelse", "finalbody"):
                        sub_body = getattr(stmt, attr, None)
                        if sub_body:
                            local |= walk_body(sub_body, local)
                    if isinstance(stmt, ast.Try):
                        for h in stmt.handlers:
                            h_names = set(local) | ({h.name} if h.name else set())
                            local |= walk_body(h.body, h_names)
            return local

        walk_body(tree.body, defined)

    assert not errors, f"Undefined names for Python 3.11: {errors}"


def test_env_token_validation_and_safe_env_updater(tmp_path, monkeypatch):
    install_src = open(os.path.join(ROOT, "install.sh"), encoding="utf-8").read()
    add_dom_src = open(os.path.join(ROOT, "scripts", "add-domain.sh"), encoding="utf-8").read()
    assert "validate_timeweb_token()" in install_src
    assert "/api/domains/sync-system" in install_src
    assert "validate_timeweb_token()" in add_dom_src
    assert "/api/domains/sync-system" in add_dom_src

    from app.services import domains as dsvc

    env_file = tmp_path / ".env"
    env_file.write_text(
        "# test env\n"
        "POSTGRES_PASSWORD=supersecret_pg\n"
        "ADMIN_TOKEN=supersecret_admin\n"
        "AEGIS_SECRET_KEY=supersecret_fernet\n"
        "# PANEL_DOMAIN=  — не задан\n"
        "TIMEWEB_DNS_API_TOKEN=old_broken_token\n",
        encoding="utf-8",
    )

    monkeypatch.setenv("TIMEWEB_DNS_API_TOKEN", "old_broken_token")
    ok = dsvc.update_repo_env_vars(
        {
            "PANEL_DOMAIN": "panel.example.ru",
            "TIMEWEB_DNS_API_TOKEN": "new_valid_token_123",
        },
        env_path=str(env_file),
    )
    assert ok is True
    assert dsvc.get_live_env_var("PANEL_DOMAIN", env_path=str(env_file)) == "panel.example.ru"
    assert dsvc.get_live_env_var("TIMEWEB_DNS_API_TOKEN", env_path=str(env_file)) == "new_valid_token_123"

    updated_raw = env_file.read_text(encoding="utf-8")
    assert "POSTGRES_PASSWORD=supersecret_pg" in updated_raw
    assert "ADMIN_TOKEN=supersecret_admin" in updated_raw
    assert "AEGIS_SECRET_KEY=supersecret_fernet" in updated_raw
    assert "PANEL_DOMAIN=panel.example.ru" in updated_raw
    assert "TIMEWEB_DNS_API_TOKEN=new_valid_token_123" in updated_raw
    assert "old_broken_token" not in updated_raw
