from __future__ import annotations

import datetime
import inspect
import logging
import os
import sys
import traceback
from typing import Any

diag_logger = logging.getLogger("app.diagnostics")

_SKIP_FILENAMES = {
    "diagnostics.py",
    "audit.py",
}


def _normalize_filepath(filepath: str) -> str:
    if not filepath:
        return "unknown"
    norm = filepath.replace("\\", "/")
    for marker in ("/backend/app/", "/app/app/", "/app/"):
        idx = norm.find(marker)
        if idx != -1:
            if marker == "/backend/app/":
                return "app/" + norm[idx + len(marker):]
            if marker == "/app/app/":
                return "app/" + norm[idx + len(marker):]
            return norm[idx + 1:]
    return os.path.basename(norm)


def _is_app_frame(filepath: str) -> bool:
    norm = filepath.replace("\\", "/")
    if "site-packages" in norm or "/python3" in norm or "<frozen" in norm:
        return False
    base = os.path.basename(norm)
    if base in _SKIP_FILENAMES:
        return False
    return ("/app/" in norm) or ("/backend/" in norm)


def extract_error_diagnostics(exc: BaseException | None = None, detail: Any = None) -> dict[str, Any]:
    """Извлекает точную локацию ошибки (файл, строка, функция, строка кода) и стектрейс.

    Если передан HTTPException, который был поднят внутри `except Exception as e:`,
    дополнительно анализирует `exc.__cause__` / `exc.__context__`, чтобы показать
    первопричину сбоя (и точное место в глубине кода, и место в роутере).
    """
    if exc is None:
        _, current_exc, _ = sys.exc_info()
        exc = current_exc

    root_exc: BaseException | None = None
    if exc is not None:
        root_exc = exc.__cause__ or exc.__context__

    def _frames_from(target: BaseException | None) -> list[traceback.FrameSummary]:
        if target is None or target.__traceback__ is None:
            return []
        return list(traceback.extract_tb(target.__traceback__))

    outer_frames = _frames_from(exc)
    root_frames = _frames_from(root_exc)

    def _pick_best_frame(frames: list[traceback.FrameSummary]) -> traceback.FrameSummary | None:
        app_frames = [
            f for f in frames
            if _is_app_frame(f.filename)
            and not (os.path.basename(f.filename) == "main.py" and f.name in (
                "masked_http_exception_handler",
                "unhandled_exception_handler",
                "_log_and_mask",
                "audit_middleware",
            ))
        ]
        if app_frames:
            return app_frames[-1]
        return frames[-1] if frames else None

    best_root = _pick_best_frame(root_frames)
    best_outer = _pick_best_frame(outer_frames)
    primary = best_root or best_outer

    # Fallback на текущий стек вызовов, если исключение создано без traceback
    if primary is None:
        for frame_info in inspect.stack()[1:]:
            if _is_app_frame(frame_info.filename):
                primary = traceback.FrameSummary(
                    frame_info.filename,
                    frame_info.lineno,
                    frame_info.function,
                    line=(frame_info.code_context[0].strip() if frame_info.code_context else ""),
                )
                break

    if primary is not None:
        rel_file = _normalize_filepath(primary.filename)
        location_str = f"{rel_file}:{primary.lineno} → {primary.name}()"
        code_line = (primary.line or "").strip()
    else:
        location_str = "неизвестно"
        code_line = ""

    caller_str = ""
    if best_root is not None and best_outer is not None:
        outer_rel = _normalize_filepath(best_outer.filename)
        root_rel = _normalize_filepath(best_root.filename)
        if (outer_rel, best_outer.lineno) != (root_rel, best_root.lineno):
            caller_str = f"{outer_rel}:{best_outer.lineno} → {best_outer.name}()"

    full_location = f"{location_str} (вызвано из {caller_str})" if caller_str else location_str

    # Формируем описание «как произошла ошибка»
    target_for_msg = root_exc or exc
    detail_str = str(detail).strip() if detail is not None else ""
    if target_for_msg is not None:
        exc_type = type(target_for_msg).__name__
        raw_msg = str(getattr(target_for_msg, "detail", None) or target_for_msg).strip()
        if detail_str and detail_str not in raw_msg:
            how_str = f"{exc_type}: {raw_msg} | Детали: {detail_str}"
        else:
            how_str = f"{exc_type}: {raw_msg or detail_str}"
    else:
        how_str = detail_str or "Неизвестная ошибка"

    tb_target = root_exc or exc
    tb_text = ""
    if tb_target is not None and tb_target.__traceback__ is not None:
        tb_text = "".join(traceback.format_exception(type(tb_target), tb_target, tb_target.__traceback__)).strip()
    elif exc is not None and exc.__traceback__ is not None:
        tb_text = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__)).strip()

    return {
        "location": full_location,
        "code_line": code_line,
        "how": how_str,
        "traceback": tb_text,
    }


def log_detailed_error(
    target_logger: logging.Logger | None = None,
    *,
    operation: str,
    exc: BaseException | None = None,
    detail: Any = None,
    error_id: str = "",
    status_code: int | None = None,
    method: str = "",
    path: str = "",
    username: str = "",
    ip: str = "",
) -> dict[str, Any]:
    """Пишет в лог подробный диагностический блок (во время чего, где именно, как и стектрейс)."""
    log = target_logger or diag_logger
    info = extract_error_diagnostics(exc=exc, detail=detail)

    header_parts = ["[ОШИБКА ХОСТИНГА]"]
    if error_id:
        header_parts.append(f"Код: {error_id}")
    if status_code:
        header_parts.append(f"HTTP {status_code}")
    if username:
        header_parts.append(f"Пользователь: {username}" + (f" ({ip})" if ip else ""))

    req_suffix = f" ({method} {path})" if method and path else ""
    lines = [
        "=" * 84,
        " | ".join(header_parts),
        f"  ВО ВРЕМЯ ЧЕГО : {operation}{req_suffix}",
        f"  ГДЕ ИМЕННО    : {info['location']}" + (f"  [код: {info['code_line']}]" if info["code_line"] else ""),
        f"  КАК ПРОИЗОШЛО : {info['how']}",
    ]
    if info["traceback"]:
        indented_tb = "\n".join("    " + ln for ln in info["traceback"].splitlines())
        lines.append(f"  СТЕКТРЕЙС     :\n{indented_tb}")
    lines.append("=" * 84)

    block = "\n".join(lines)
    if status_code is not None and status_code < 500:
        log.warning("\n%s", block)
    else:
        log.error("\n%s", block)

    info["operation"] = f"{operation}{req_suffix}"
    info["error_id"] = error_id
    info["log_block"] = block
    return info


def category_for_path(path: str) -> str:
    if path.startswith("/api/vms") or path.startswith("/api/clusters"):
        return "vm"
    if path.startswith("/api/volumes"):
        return "disk"
    if path.startswith("/api/domains") or path.startswith("/api/dns-zones"):
        return "domain"
    if path.startswith("/api/deployments") or path.startswith("/api/marketplace") or path.startswith("/api/registry"):
        return "deploy"
    if path.startswith("/api/databases"):
        return "database"
    if path.startswith("/api/s3"):
        return "s3"
    if path.startswith("/api/backup-schedules") or path.startswith("/api/snapshots") or "/backup" in path or "/restore" in path:
        return "backup"
    if path.startswith("/api/auth"):
        return "auth"
    return "system"


_NOTIFICATION_MAX_ROWS = 500
_prune_notif_counter = [0]


def emit_notification(
    *,
    title: str,
    message: str = "",
    level: str = "info",
    category: str = "system",
    owner_id: int | None = None,
    username: str | None = None,
    operation: str | None = None,
    location: str | None = None,
    details: str | None = None,
    dedup_key: str | None = None,
    dedup_minutes: int = 15,
    db=None,
) -> None:
    """Сохраняет уведомление о событии хостинга в БД (best-effort, никогда не роняет вызывающий код)."""
    own_session = False
    try:
        from app.db import SessionLocal
        from app.models.models import SystemNotification, User

        if db is None:
            db = SessionLocal()
            own_session = True

        if owner_id is None and username and username not in ("anonymous", "system", "admin"):
            u = db.query(User).filter(User.username == username).first()
            if u:
                owner_id = u.id

        if dedup_key:
            cutoff = datetime.datetime.utcnow() - datetime.timedelta(minutes=dedup_minutes)
            existing = (
                db.query(SystemNotification)
                .filter(
                    SystemNotification.dedup_key == dedup_key,
                    SystemNotification.created_at >= cutoff,
                )
                .first()
            )
            if existing:
                return

        row = SystemNotification(
            owner_id=owner_id,
            username=username or "system",
            level=level,
            category=category,
            title=title[:255],
            message=(message or "")[:2000] or None,
            operation=(operation or "")[:500] or None,
            location=(location or "")[:500] or None,
            details=(details or "")[:8000] or None,
            dedup_key=dedup_key[:255] if dedup_key else None,
            is_read=False,
        )
        db.add(row)
        db.commit()

        _prune_notif_counter[0] += 1
        if _prune_notif_counter[0] % 50 == 0:
            old_ids = [
                r[0]
                for r in db.query(SystemNotification.id)
                .order_by(SystemNotification.id.desc())
                .offset(_NOTIFICATION_MAX_ROWS)
                .all()
            ]
            if old_ids:
                db.query(SystemNotification).filter(SystemNotification.id.in_(old_ids)).delete(synchronize_session=False)
                db.commit()
    except Exception as err:
        diag_logger.debug("emit_notification skipped: %s", err)
        if own_session and db is not None:
            try:
                db.rollback()
            except Exception:
                pass
    finally:
        if own_session and db is not None:
            try:
                db.close()
            except Exception:
                pass
