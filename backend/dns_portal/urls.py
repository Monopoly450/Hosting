"""Корневая маршрутизация Django-портала управления DNS."""

from django.contrib import admin
from django.contrib.auth import views as auth_views
from django.urls import include, path

urlpatterns = [
    path("admin/", admin.site.urls),
    path(
        "login/",
        auth_views.LoginView.as_view(template_name="dns_manager/login.html"),
        name="dns_login",
    ),
    path("logout/", auth_views.LogoutView.as_view(next_page="dns_login"), name="dns_logout"),
    path("", include("dns_manager.urls")),
]
