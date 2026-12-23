"""Маршруты веб-представлений модуля dns_manager (urls.py)."""

try:
    from django.urls import path

    from . import views

    urlpatterns = [
        path("", views.ZoneListView.as_view(), name="dns_zone_list"),
        path("zones/<int:zone_id>/", views.ZoneDetailView.as_view(), name="dns_zone_detail"),
        path("zones/<int:zone_id>/sync/", views.SyncZoneView.as_view(), name="dns_zone_sync"),
        path("zones/<int:zone_id>/records/new/", views.RecordCreateView.as_view(), name="dns_record_create"),
        path(
            "zones/<int:zone_id>/records/<int:record_id>/edit/",
            views.RecordUpdateView.as_view(),
            name="dns_record_edit",
        ),
        path(
            "zones/<int:zone_id>/records/<int:record_id>/delete/",
            views.RecordDeleteView.as_view(),
            name="dns_record_delete",
        ),
        path("providers/", views.ProviderConfigView.as_view(), name="dns_provider_config"),
        path("providers/test/", views.ProviderTestView.as_view(), name="dns_provider_test"),
        path("providers/<int:config_id>/delete/", views.ProviderDeleteView.as_view(), name="dns_provider_delete"),
        path("logs/", views.LogListView.as_view(), name="dns_logs"),
        path(
            "api/internal/hosting-event/",
            views.InternalHostingUpsertView.as_view(),
            name="dns_internal_hosting_event",
        ),
    ]
except ImportError:  # pragma: no cover
    urlpatterns = []
