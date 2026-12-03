"""Настройки Django 4.2 LTS для модуля автоматического управления DNS (dns_manager)."""

import os
from pathlib import Path
from typing import Any, Dict
from urllib.parse import unquote, urlparse

BASE_DIR = Path(__file__).resolve().parent.parent

SECRET_KEY = (
    os.getenv("DJANGO_SECRET_KEY")
    or os.getenv("AEGIS_SECRET_KEY")
    or os.getenv("ADMIN_TOKEN")
    or "django-insecure-dns-manager-coursework-dev-key"
)

DEBUG = os.getenv("DJANGO_DEBUG", "0") == "1"

ALLOWED_HOSTS = ["*"]

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "dns_manager.apps.DnsManagerConfig",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "dns_portal.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.debug",
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
                "dns_manager.views.dns_header_context",
            ],
        },
    },
]

WSGI_APPLICATION = "dns_portal.wsgi.application"


def _parse_database_url() -> Dict[str, Any]:
    raw_url = os.getenv("DATABASE_URL", "").strip()
    if not raw_url or raw_url.startswith("sqlite"):
        return {
            "ENGINE": "django.db.backends.sqlite3",
            "NAME": str(BASE_DIR / "dns_manager.sqlite3"),
        }
    clean_url = raw_url.replace("postgresql+asyncpg://", "postgresql://")
    parsed = urlparse(clean_url)
    return {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": (parsed.path or "/aegis").lstrip("/"),
        "USER": unquote(parsed.username or "postgres"),
        "PASSWORD": unquote(parsed.password or ""),
        "HOST": parsed.hostname or "localhost",
        "PORT": str(parsed.port or 5432),
    }


DATABASES = {"default": _parse_database_url()}

LANGUAGE_CODE = "ru-ru"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True

STATIC_URL = "/dns-manager/static/"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
LOGIN_URL = "dns_login"
LOGIN_REDIRECT_URL = "dns_zone_list"

_csrf_origins = [x.strip() for x in os.getenv("DJANGO_CSRF_TRUSTED_ORIGINS", "").split(",") if x.strip()]
if _csrf_origins:
    CSRF_TRUSTED_ORIGINS = _csrf_origins
