#!/usr/bin/env python3
"""Утилита командной строки Django для автономного запуска модуля dns_manager."""

import os
import sys


def main() -> None:
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "dns_portal.settings")
    try:
        from django.core.management import execute_from_command_line
    except ImportError as exc:
        raise ImportError(
            "Пакет Django не установлен в текущем окружении. "
            "Установите зависимости: pip install -r requirements.txt"
        ) from exc
    execute_from_command_line(sys.argv)


if __name__ == "__main__":
    main()
