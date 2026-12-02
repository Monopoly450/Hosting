"""WSGI-точка входа Django-приложения dns_manager."""

import os

from django.core.wsgi import get_wsgi_application

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "dns_portal.settings")

application = get_wsgi_application()
