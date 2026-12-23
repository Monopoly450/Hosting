import React, { useEffect, useRef, useState } from 'react';
import {
  Globe, Plus, RefreshCw, Trash2, Edit3, Shield, Bell, CheckCircle2,
  AlertTriangle, XCircle, Key, Clock, ScrollText, Users, X, ExternalLink, Search
} from 'lucide-react';
import Portal from './Portal';

const STATUS_META = {
  synced: { label: 'Синхронизировано', cls: 'badge-success' },
  pending: { label: 'Ожидает отправки', cls: 'badge-warning' },
  sync_error: { label: 'Ошибка связи с Timeweb', cls: 'badge-danger' },
  auth_error: { label: 'Ошибка токена', cls: 'badge-danger' },
};

const TRIGGER_LABELS = {
  manual: 'Вручную',
  schedule: 'Расписание',
  event: 'Событие',
};

export default function DnsManagerPanel() {
  const [subTab, setSubTab] = useState('zones'); // 'zones' | 'schedule' | 'providers' | 'logs' | 'roles'
  const [meta, setMeta] = useState(null);
  const [zones, setZones] = useState([]);
  const [selectedZoneId, setSelectedZoneId] = useState(null);
  const [records, setRecords] = useState([]);
  const [providers, setProviders] = useState([]);
  const [logsData, setLogsData] = useState({ change_logs: [], sync_results: [], audit_logs: [] });
  const [notifications, setNotifications] = useState([]);
  const [roleBindings, setRoleBindings] = useState([]);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(null); // { type: 'success'|'warning'|'error', text, actionTab? }

  // Фильтры таблицы записей
  const [typeFilter, setTypeFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Модальные окна
  const [showZoneModal, setShowZoneModal] = useState(false);
  const [zoneForm, setZoneForm] = useState({ name: '', auto_sync: true, sync_interval_min: 15 });

  const [showRecordModal, setShowRecordModal] = useState(false);
  const [editingRecordId, setEditingRecordId] = useState(null);
  const [recordForm, setRecordForm] = useState({
    record_type: 'A',
    subdomain: '@',
    value: '',
    ttl: 300,
    priority: 10,
    weight: 0,
    port: 443,
  });
  const [fieldErrors, setFieldErrors] = useState({});

  const tokenInputRef = useRef(null);
  const [providerForm, setProviderForm] = useState({
    id: null,
    name: 'Timeweb Cloud Основной',
    provider_type: 'timeweb',
    token: '',
    timeout_sec: 10,
    max_retries: 3,
    is_active: true,
  });

  const [showBellDrawer, setShowBellDrawer] = useState(false);
  const [inspectedSyncResult, setInspectedSyncResult] = useState(null);

  const authHeaders = () => ({
    Authorization: `Bearer ${localStorage.getItem('aegis_admin_token') || ''}`,
    'Content-Type': 'application/json',
  });

  const hasPerm = (perm) => (meta?.permissions || []).includes(perm);

  const loadCore = async () => {
    try {
      const [mRes, zRes, nRes] = await Promise.all([
        fetch('/api/dns-zones/meta', { headers: authHeaders() }),
        fetch('/api/dns-zones', { headers: authHeaders() }),
        fetch('/api/dns-zones/notifications', { headers: authHeaders() }),
      ]);
      const mData = mRes.ok ? await mRes.json() : null;
      const zData = zRes.ok ? await zRes.json() : [];
      const nData = nRes.ok ? await nRes.json() : [];
      setMeta(mData);
      setZones(zData);
      setNotifications(nData);
      if (zData.length > 0 && (!selectedZoneId || !zData.some(z => z.id === selectedZoneId))) {
        setSelectedZoneId(zData[0].id);
      } else if (zData.length === 0) {
        setSelectedZoneId(null);
        setRecords([]);
      }
    } catch (e) {
      setFlash({ type: 'error', text: `Ошибка загрузки модуля DNS: ${e.message}` });
    } finally {
      setLoading(false);
    }
  };

  const loadRecords = async (zid = selectedZoneId) => {
    if (!zid) {
      setRecords([]);
      return;
    }
    const params = new URLSearchParams();
    if (typeFilter) params.set('rtype', typeFilter);
    if (searchQuery.trim()) params.set('q', searchQuery.trim());
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await fetch(`/api/dns-zones/${zid}/records${qs}`, { headers: authHeaders() });
    if (res.ok) setRecords(await res.json());
  };

  const loadLogs = async () => {
    const res = await fetch('/api/dns-zones/logs?limit=100', { headers: authHeaders() });
    if (res.ok) setLogsData(await res.json());
  };

  const loadProviders = async () => {
    if (!hasPerm('manage_providers')) return;
    const res = await fetch('/api/dns-zones/providers', { headers: authHeaders() });
    if (res.ok) {
      const list = await res.json();
      setProviders(list);
      const currentStillExists = providerForm.id !== null && list.some(item => item.id === providerForm.id);
      if (list.length > 0 && (providerForm.id === null || !currentStillExists)) {
        const active = list.find(item => item.is_active) || list[0];
        setProviderForm(prev => ({
          ...prev,
          id: active.id,
          name: active.name,
          provider_type: active.provider_type,
          token: '',
          timeout_sec: active.timeout_sec,
          max_retries: active.max_retries,
          is_active: active.is_active,
        }));
      } else if (list.length === 0 && providerForm.id !== null) {
        resetProviderFormToNew();
      }
    }
  };

  const selectProviderForEdit = (p) => {
    setProviderForm({
      id: p.id,
      name: p.name,
      provider_type: p.provider_type,
      token: '',
      timeout_sec: p.timeout_sec,
      max_retries: p.max_retries,
      is_active: p.is_active,
    });
    setTimeout(() => tokenInputRef.current?.focus(), 50);
  };

  const resetProviderFormToNew = () => {
    setProviderForm({
      id: null,
      name: 'Timeweb Cloud Основной',
      provider_type: 'timeweb',
      token: '',
      timeout_sec: 10,
      max_retries: 3,
      is_active: true,
    });
    setTimeout(() => tokenInputRef.current?.focus(), 50);
  };

  const loadRoles = async () => {
    if (!hasPerm('manage_roles')) return;
    const res = await fetch('/api/dns-zones/roles', { headers: authHeaders() });
    if (res.ok) setRoleBindings(await res.json());
  };

  useEffect(() => {
    loadCore();
  }, []);

  useEffect(() => {
    if (selectedZoneId) loadRecords(selectedZoneId);
  }, [selectedZoneId, typeFilter, searchQuery]);

  useEffect(() => {
    if (!meta) return;
    if (subTab === 'roles' && !hasPerm('manage_roles')) {
      setSubTab('zones');
      return;
    }
    if (subTab === 'providers' && !hasPerm('manage_providers')) {
      setSubTab('zones');
      return;
    }
    if (subTab === 'logs' || subTab === 'schedule') loadLogs();
    if (subTab === 'providers') loadProviders();
    if (subTab === 'roles') loadRoles();
  }, [subTab, meta]);

  const selectedZone = zones.find(z => z.id === selectedZoneId) || null;

  const handleCreateZone = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch('/api/dns-zones', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          name: zoneForm.name.trim(),
          auto_sync: zoneForm.auto_sync,
          sync_interval_min: Number(zoneForm.sync_interval_min) || 15,
          is_active: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Не удалось создать зону');
      setShowZoneModal(false);
      setZoneForm({ name: '', auto_sync: true, sync_interval_min: 15 });
      setFlash({ type: 'success', text: `Доменная зона ${data.name} зарегистрирована.` });
      await loadCore();
      setSelectedZoneId(data.id);
    } catch (err) {
      setFlash({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleImportFromProvider = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/dns-zones/import-from-provider', {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Не удалось загрузить зоны из Timeweb');
      setFlash({
        type: 'success',
        text: `Из аккаунта провайдера загружено зон: ${data.zones_total} (новых: ${data.zones_new}), синхронизировано записей: ${data.records_imported}.`,
      });
      await loadCore();
    } catch (err) {
      setFlash({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteZone = async (zone) => {
    if (!confirm(`Удалить доменную зону ${zone.name} из локальной базы данных?`)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/dns-zones/${zone.id}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Ошибка удаления зоны');
      setFlash({ type: 'success', text: `Зона ${zone.name} удалена из локального реестра.` });
      await loadCore();
    } catch (err) {
      setFlash({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleSyncZone = async (zoneId) => {
    if (!zoneId) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/dns-zones/${zoneId}/sync`, {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Ошибка синхронизации');
      if (data.status === 'success') {
        setFlash({
          type: 'success',
          text: `Синхронизация ${data.zone_name} завершена (попыток API: ${data.attempts}): создано ${data.created_cnt}, обновлено ${data.updated_cnt}, удалено ${data.deleted_cnt}, без изменений ${data.unchanged_cnt}.`,
        });
      } else if (data.http_status === 401 || data.http_status === 403) {
        setFlash({
          type: 'error',
          text: `Ошибка авторизации Timeweb (HTTP ${data.http_status}): ${data.error_text}. Локальные данные в PostgreSQL сохранены.`,
          actionTab: hasPerm('manage_providers') ? 'providers' : null,
        });
      } else {
        setFlash({
          type: 'warning',
          text: `Сбой связи с Timeweb после ${data.attempts} попыток: ${data.error_text}. Локальные записи в PostgreSQL полностью сохранены${data.next_sync_at ? ` (следующая автосверка: ${new Date(data.next_sync_at).toLocaleString('ru-RU')})` : ''}.`,
        });
      }
      await loadCore();
      await loadRecords(zoneId);
      if (subTab === 'schedule' || subTab === 'logs') await loadLogs();
    } catch (err) {
      setFlash({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const openNewRecordModal = () => {
    setEditingRecordId(null);
    setFieldErrors({});
    setRecordForm({
      record_type: 'A',
      subdomain: '@',
      value: '',
      ttl: 300,
      priority: 10,
      weight: 0,
      port: 443,
    });
    setShowRecordModal(true);
  };

  const openEditRecordModal = (rec) => {
    setEditingRecordId(rec.id);
    setFieldErrors({});
    setRecordForm({
      record_type: rec.type,
      subdomain: rec.subdomain || '@',
      value: rec.value || '',
      ttl: rec.ttl || 300,
      priority: rec.priority ?? 10,
      weight: rec.weight ?? 0,
      port: rec.port ?? 443,
    });
    setShowRecordModal(true);
  };

  const handleSaveRecord = async (e) => {
    e.preventDefault();
    if (!selectedZoneId) return;
    setBusy(true);
    setFieldErrors({});
    const rtype = recordForm.record_type;
    const payload = {
      record_type: rtype,
      subdomain: recordForm.subdomain,
      value: recordForm.value,
      ttl: Number(recordForm.ttl),
      priority: (rtype === 'MX' || rtype === 'SRV') ? Number(recordForm.priority) : null,
      weight: rtype === 'SRV' ? Number(recordForm.weight) : null,
      port: rtype === 'SRV' ? Number(recordForm.port) : null,
    };
    try {
      const url = editingRecordId
        ? `/api/dns-zones/${selectedZoneId}/records/${editingRecordId}`
        : `/api/dns-zones/${selectedZoneId}/records`;
      const method = editingRecordId ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: authHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (res.status === 422) {
        setFieldErrors(data.field_errors || { [data.field || 'value']: [data.detail] });
        return;
      }
      if (!res.ok) throw new Error(data.detail || 'Ошибка сохранения записи');

      setShowRecordModal(false);
      if (data.warning) {
        setFlash({
          type: data.status === 'auth_error' ? 'error' : 'warning',
          text: data.message,
          actionTab: data.status === 'auth_error' && hasPerm('manage_providers') ? 'providers' : null,
        });
      } else {
        setFlash({ type: 'success', text: data.message });
      }
      await loadCore();
      await loadRecords(selectedZoneId);
    } catch (err) {
      setFlash({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteRecord = async (rec) => {
    if (!selectedZoneId) return;
    if (!confirm(`Удалить запись ${rec.type} ${rec.fqdn} → ${rec.value}?`)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/dns-zones/${selectedZoneId}/records/${rec.id}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Ошибка удаления записи');
      setFlash({ type: 'success', text: data.message });
      await loadCore();
      await loadRecords(selectedZoneId);
    } catch (err) {
      setFlash({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleZoneSchedule = async (zone, nextAutoSync, nextInterval) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/dns-zones/${zone.id}`, {
        method: 'PUT',
        headers: authHeaders(),
        body: JSON.stringify({
          connection_id: zone.connection_id,
          auto_sync: nextAutoSync,
          sync_interval_min: Number(nextInterval) || zone.sync_interval_min,
          is_active: zone.is_active,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Ошибка обновления расписания');
      setFlash({
        type: 'success',
        text: `Расписание зоны ${data.name} обновлено: ${data.auto_sync ? `каждые ${data.sync_interval_min} мин` : 'отключено'}.`,
      });
      await loadCore();
    } catch (err) {
      setFlash({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveProvider = async (e) => {
    e.preventDefault();
    setBusy(true);
    const enteredNewToken = Boolean(providerForm.token && providerForm.token.trim());
    try {
      const res = await fetch('/api/dns-zones/providers', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          id: providerForm.id ?? null,
          name: providerForm.name,
          provider_type: providerForm.provider_type,
          token: providerForm.token,
          timeout_sec: Number(providerForm.timeout_sec),
          max_retries: Number(providerForm.max_retries),
          is_active: providerForm.is_active,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Ошибка сохранения провайдера');
      setProviderForm(prev => ({ ...prev, id: data.id, token: '' }));

      let extraInfo = '';
      if (data.env_synced) extraInfo += ' Файл .env обновлён.';
      if (data.sync_summary?.steps?.length) {
        extraInfo += ` Созданы A-записи служебных доменов (${data.sync_summary.steps.length}).`;
      }
      if (data.sync_summary?.zones_imported) {
        extraInfo += ` Импортировано зон из аккаунта: ${data.sync_summary.zones_imported}.`;
      }

      if (enteredNewToken) {
        const testRes = await fetch('/api/dns-zones/providers/test', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ connection_id: data.id }),
        });
        const testData = await testRes.json();
        if (!testRes.ok) {
          setFlash({
            type: 'warning',
            text: `Токен сохранён, но проверка API вернула ошибку: ${testData.detail || 'неизвестная ошибка'}`,
          });
        } else {
          setFlash({
            type: 'success',
            text: `Токен «${data.name}» обновлён (Fernet) и проверен: доступно зон в аккаунте — ${testData.zones_count}.${extraInfo}`,
          });
        }
      } else {
        setFlash({
          type: 'success',
          text: `Подключение «${data.name}» сохранено. API-токен зашифрован алгоритмом Fernet.${extraInfo}`,
        });
      }
      await loadCore();
      await loadProviders();
    } catch (err) {
      setFlash({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleTestProvider = async (connectionId = null) => {
    setBusy(true);
    try {
      const res = await fetch('/api/dns-zones/providers/test', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ connection_id: connectionId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Ошибка проверки связи');
      setFlash({
        type: 'success',
        text: `Связь с ${data.provider_label} успешно проверена (попыток: ${data.attempts}). Доступно зон в аккаунте: ${data.zones_count}${data.zones?.length ? ` (${data.zones.slice(0, 5).join(', ')})` : ''}.`,
      });
    } catch (err) {
      setFlash({ type: 'error', text: `Проверка связи не пройдена: ${err.message}` });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteProvider = async (providerItem) => {
    if (!providerItem || providerItem.is_env_primary) return;
    if (!window.confirm(`Удалить сохранённое подключение «${providerItem.name}»?`)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/dns-zones/providers/${providerItem.id}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'Не удалось удалить подключение');
      setFlash({
        type: 'success',
        text: `Сохранённое подключение «${providerItem.name}» удалено.`,
      });
      await loadCore();
      await loadProviders();
    } catch (err) {
      setFlash({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleInspectSyncFailure = async (notif) => {
    if (notif.id && !notif.is_read) {
      await fetch(`/api/dns-zones/notifications/${notif.id}/read`, {
        method: 'POST',
        headers: authHeaders(),
      });
    }
    if (notif.sync_result_id) {
      const res = await fetch(`/api/dns-zones/sync-results/${notif.sync_result_id}`, {
        headers: authHeaders(),
      });
      if (res.ok) {
        setInspectedSyncResult(await res.json());
        setShowBellDrawer(false);
        await loadCore();
        return;
      }
    }
    setInspectedSyncResult({
      zone_name: notif.zone_name,
      status: 'error',
      http_status: notif.http_status,
      attempts: notif.attempts,
      error_text: notif.message,
      trigger_type: 'schedule',
    });
    setShowBellDrawer(false);
    await loadCore();
  };

  const handleToggleUserGroup = async (binding, groupName) => {
    if (!binding || binding.panel_role === 'admin' || binding.is_locked) {
      setFlash({ type: 'warning', text: 'Ролевые группы администратора панели защищены от изменения.' });
      return;
    }
    const exists = binding.groups.includes(groupName);
    const nextGroups = exists
      ? binding.groups.filter(g => g !== groupName)
      : [...binding.groups, groupName];
    const res = await fetch(`/api/dns-zones/roles/${binding.user_id}`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify({ groups: nextGroups }),
    });
    const data = await res.json();
    if (!res.ok) {
      setFlash({ type: 'error', text: data.detail || 'Не удалось изменить роль' });
      return;
    }
    setFlash({ type: 'success', text: `Ролевые группы пользователя ${binding.username} обновлены.` });
    await loadRoles();
    await loadCore();
  };

  const renderStatusBadge = (statusKey) => {
    const st = STATUS_META[statusKey] || STATUS_META.pending;
    return (
      <span className={`badge ${st.cls}`}>
        <span className="status-dot" />
        {st.label}
      </span>
    );
  };

  const header = (
    <div className="panel-header">
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <p className="panel-subtitle">Управление DNS-зонами, ресурсными записями и синхронизацией с Timeweb Cloud</p>
        {meta?.primary_role && (
          <span className="badge badge-info">{meta.primary_role}</span>
        )}
      </div>

      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
        <button
          className="btn btn-secondary btn-sm"
          onClick={() => setShowBellDrawer(true)}
          disabled={loading}
          title="Внутрисистемная лента оповещений NotificationService"
        >
          <Bell size={14} />
          Оповещения
          {meta?.unread_notifications_count > 0 && (
            <span className="badge badge-danger" style={{ padding: '1px 6px', marginLeft: '2px' }}>
              {meta.unread_notifications_count}
            </span>
          )}
        </button>

        <a
          href="/dns-manager/"
          target="_blank"
          rel="noreferrer"
          className="btn btn-secondary btn-sm"
          title="Открыть автономный веб-интерфейс Django 4.2"
        >
          <ExternalLink size={14} /> Django UI
        </a>

        {hasPerm('manage_records') && (
          <>
            <button
              className="btn btn-secondary btn-sm"
              disabled={busy || loading}
              onClick={handleImportFromProvider}
              title="Подтянуть все домены и записи из аккаунта Timeweb Cloud"
            >
              <RefreshCw size={14} /> Загрузить из Timeweb
            </button>
            <button
              className="btn btn-primary btn-sm"
              disabled={loading}
              onClick={() => setShowZoneModal(true)}
            >
              <Plus size={14} /> Добавить зону
            </button>
          </>
        )}
      </div>
    </div>
  );

  if (loading) {
    return (
      <div className="panel-container">
        {header}
        <div className="panel-loading">
          <div className="spinner spinner-lg" />
        </div>
      </div>
    );
  }

  return (
    <div className="panel-container">
      {header}

      {/* Закреплённый предупреждающий баннер проблемных зон */}
      {meta?.problem_zones_count > 0 && (
        <div className="alert alert-warning" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <AlertTriangle size={16} style={{ flexShrink: 0 }} />
            <span>
              <b>Проблемных зон: {meta.problem_zones_count}</b> ({meta.problem_zones.map(z => z.name).join(', ')}).
              Сбой фоновой сверки или ошибка токена Timeweb — все локальные записи в PostgreSQL сохранены.
            </span>
          </div>
          <button className="btn btn-secondary btn-sm" onClick={() => setShowBellDrawer(true)}>
            Разобрать сбой
          </button>
        </div>
      )}

      {/* Контекстное оповещение текущей операции */}
      {flash && (
        <div
          className={`alert ${flash.type === 'success' ? 'alert-success' : flash.type === 'warning' ? 'alert-warning' : 'alert-danger'}`}
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            {flash.type === 'success' ? <CheckCircle2 size={16} style={{ flexShrink: 0 }} /> :
              flash.type === 'warning' ? <AlertTriangle size={16} style={{ flexShrink: 0 }} /> :
                <XCircle size={16} style={{ flexShrink: 0 }} />}
            <span>{flash.text}</span>
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexShrink: 0 }}>
            {flash.actionTab && (
              <button className="btn btn-secondary btn-sm" onClick={() => setSubTab(flash.actionTab)}>
                Настроить токен
              </button>
            )}
            <button className="btn-icon" onClick={() => setFlash(null)} title="Закрыть"><X size={16} /></button>
          </div>
        </div>
      )}

      {/* Карточка детального разбора сбоя SyncResult */}
      {inspectedSyncResult && (
        <div className="glass-card" style={{ marginBottom: '20px', borderColor: 'var(--status-danger)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
            <div>
              <div className="section-title" style={{ marginBottom: '8px', color: 'var(--status-danger)' }}>
                <AlertTriangle size={16} />
                Разбор сбоя синхронизации: {inspectedSyncResult.zone_name}
              </div>
              <p className="text-muted" style={{ marginBottom: '8px' }}>
                HTTP-код провайдера: <b>{inspectedSyncResult.http_status || 'сетевой таймаут'}</b> ·
                Попыток RetryPolicy: <b>{inspectedSyncResult.attempts}</b> ·
                Источник: <b>{TRIGGER_LABELS[inspectedSyncResult.trigger_type] || inspectedSyncResult.trigger_type}</b>
              </p>
              <div style={{ fontSize: '0.88rem', marginBottom: '12px', fontFamily: 'var(--font-mono)' }}>
                {inspectedSyncResult.error_text}
              </div>
            </div>
            <button className="btn-close" onClick={() => setInspectedSyncResult(null)}><X size={16} /></button>
          </div>
          {hasPerm('sync_manual') && (
            <button
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={() => {
                const z = zones.find(item => item.name === inspectedSyncResult.zone_name);
                if (z) handleSyncZone(z.id);
              }}
            >
              <RefreshCw size={14} /> Повторить синхронизацию
            </button>
          )}
        </div>
      )}

      {/* Навигация по 5 рабочим разделам в едином стиле .filter-chip */}
      <div style={{ display: 'flex', gap: '8px', marginBottom: '20px', flexWrap: 'wrap' }}>
        <button
          className={`filter-chip ${subTab === 'zones' ? 'active' : ''}`}
          onClick={() => setSubTab('zones')}
        >
          <Globe size={14} /> Зоны и записи ({zones.length})
        </button>
        <button
          className={`filter-chip ${subTab === 'schedule' ? 'active' : ''}`}
          onClick={() => setSubTab('schedule')}
        >
          <Clock size={14} /> Автозадачи и SyncResult
        </button>
        {hasPerm('manage_providers') && (
          <button
            className={`filter-chip ${subTab === 'providers' ? 'active' : ''}`}
            onClick={() => setSubTab('providers')}
          >
            <Key size={14} /> Подключение к Timeweb
          </button>
        )}
        <button
          className={`filter-chip ${subTab === 'logs' ? 'active' : ''}`}
          onClick={() => setSubTab('logs')}
        >
          <ScrollText size={14} /> История и аудит
        </button>
        {hasPerm('manage_roles') && (
          <button
            className={`filter-chip ${subTab === 'roles' ? 'active' : ''}`}
            onClick={() => setSubTab('roles')}
          >
            <Users size={14} /> Ролевые группы
          </button>
        )}
      </div>

      {/* РАЗДЕЛ 1: Реестр доменных зон и таблица ресурсных записей */}
      {subTab === 'zones' && (
        zones.length === 0 ? (
          <div className="glass-card" style={{ textAlign: 'center', padding: '48px 20px' }}>
            <Globe size={44} style={{ color: 'var(--text-muted)', marginBottom: '12px' }} />
            <h3 className="section-title" style={{ justifyContent: 'center' }}>Доменных зон пока нет</h3>
            <p className="text-muted">Добавьте зону вручную или нажмите «Загрузить из Timeweb», чтобы подтянуть домены и записи аккаунта.</p>
          </div>
        ) : (
          <div className="grid-2" style={{ display: 'grid', gridTemplateColumns: '290px minmax(0, 1fr)', gap: '20px', alignItems: 'start' }}>
            <div className="glass-card" style={{ padding: '16px' }}>
              <div className="stat-box-title" style={{ marginBottom: '12px' }}>
                Реестр зон ({zones.length})
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {zones.map(z => (
                  <div
                    key={z.id}
                    className={`os-card ${selectedZoneId === z.id ? 'selected' : ''}`}
                    style={{ padding: '12px 14px', gap: '8px' }}
                    onClick={() => setSelectedZoneId(z.id)}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '8px' }}>
                      <span style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--text-heading)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {z.name}
                      </span>
                      <span className="text-muted" style={{ fontSize: '0.75rem', flexShrink: 0 }}>{z.records_count} зап.</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                      {renderStatusBadge(z.last_sync_status)}
                      {hasPerm('manage_records') && (
                        <button
                          className="btn-icon"
                          title="Удалить зону из локальной БД"
                          onClick={(e) => { e.stopPropagation(); handleDeleteZone(z); }}
                        >
                          <Trash2 size={14} style={{ color: 'var(--status-danger)' }} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {selectedZone && (
              <div className="glass-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '16px' }}>
                  <div>
                    <div className="section-title" style={{ marginBottom: '4px' }}>
                      <Globe size={18} />
                      <span>{selectedZone.name}</span>
                      {renderStatusBadge(selectedZone.last_sync_status)}
                    </div>
                    <p className="text-muted" style={{ fontSize: '0.82rem' }}>
                      Автоматическая сверка по расписанию: <b>{selectedZone.auto_sync ? `каждые ${selectedZone.sync_interval_min} мин` : 'выключена'}</b>
                    </p>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {hasPerm('sync_manual') && (
                      <button
                        className="btn btn-secondary btn-sm"
                        disabled={busy}
                        onClick={() => handleSyncZone(selectedZone.id)}
                      >
                        <RefreshCw size={14} /> Синхронизировать с Timeweb
                      </button>
                    )}
                    {hasPerm('manage_records') && (
                      <button className="btn btn-primary btn-sm" onClick={openNewRecordModal}>
                        <Plus size={14} /> Добавить запись
                      </button>
                    )}
                  </div>
                </div>

                {/* Строка поиска и фильтр-чипы по всем 8 типам записей */}
                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '12px' }}>
                  <div style={{ position: 'relative', flex: '1 1 240px' }}>
                    <Search size={14} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none' }} />
                    <input
                      type="text"
                      className="form-control"
                      style={{ paddingLeft: '36px', paddingTop: '8px', paddingBottom: '8px', fontSize: '0.85rem' }}
                      placeholder="Поиск по поддомену, FQDN или значению..."
                      value={searchQuery}
                      onChange={e => setSearchQuery(e.target.value)}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    {['', 'A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'NS', 'CAA'].map(rt => (
                      <button
                        key={rt || 'ALL'}
                        className={`filter-chip ${typeFilter === rt ? 'active' : ''}`}
                        style={{ padding: '6px 10px', fontSize: '0.76rem' }}
                        onClick={() => setTypeFilter(rt)}
                      >
                        {rt || 'Все'}
                      </button>
                    ))}
                  </div>
                </div>

                {records.length === 0 ? (
                  <p className="text-muted" style={{ padding: '24px 0', textAlign: 'center' }}>
                    В выбранной зоне нет записей по текущему фильтру.
                  </p>
                ) : (
                  <div className="table-responsive">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Тип</th>
                          <th>Поддомен / FQDN</th>
                          <th>Значение</th>
                          <th>TTL</th>
                          <th>Параметры</th>
                          <th>Статус</th>
                          {hasPerm('manage_records') && <th></th>}
                        </tr>
                      </thead>
                      <tbody>
                        {records.map(rec => (
                          <tr key={rec.id}>
                            <td>
                              <span className="badge badge-info" style={{ fontFamily: 'var(--font-mono)' }}>{rec.type}</span>
                            </td>
                            <td>
                              <div style={{ fontWeight: 600 }}>{rec.subdomain}</div>
                              <div className="text-muted" style={{ fontSize: '0.76rem', fontFamily: 'var(--font-mono)' }}>{rec.fqdn}</div>
                            </td>
                            <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.84rem', wordBreak: 'break-all' }}>
                              {rec.value}
                            </td>
                            <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem', whiteSpace: 'nowrap' }}>{rec.ttl} с</td>
                            <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                              {rec.priority !== null && rec.priority !== undefined ? `prio=${rec.priority} ` : ''}
                              {rec.weight !== null && rec.weight !== undefined ? `w=${rec.weight} ` : ''}
                              {rec.port !== null && rec.port !== undefined ? `port=${rec.port}` : ''}
                              {(rec.priority === null || rec.priority === undefined) && '—'}
                            </td>
                            <td>{renderStatusBadge(rec.sync_status)}</td>
                            {hasPerm('manage_records') && (
                              <td>
                                <div style={{ display: 'flex', gap: '4px', justifyContent: 'flex-end' }}>
                                  <button className="btn-icon" onClick={() => openEditRecordModal(rec)} title="Редактировать запись">
                                    <Edit3 size={14} />
                                  </button>
                                  <button className="btn-icon" onClick={() => handleDeleteRecord(rec)} title="Удалить запись">
                                    <Trash2 size={14} style={{ color: 'var(--status-danger)' }} />
                                  </button>
                                </div>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        )
      )}

      {/* РАЗДЕЛ 2: Панель статуса автоматических задач и отчётов SyncResult */}
      {subTab === 'schedule' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <div className="glass-card">
            <div className="section-title"><Clock size={16} /> Расписание автоматической сверки зон</div>
            {zones.length === 0 ? (
              <p className="text-muted">Доменные зоны ещё не добавлены.</p>
            ) : (
              <div className="table-responsive">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Доменная зона</th>
                      <th>Автосинхронизация</th>
                      <th>Интервал</th>
                      <th>Следующая сверка</th>
                      <th>Статус</th>
                    </tr>
                  </thead>
                  <tbody>
                    {zones.map(z => (
                      <tr key={z.id}>
                        <td style={{ fontWeight: 600 }}>{z.name}</td>
                        <td>
                          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: hasPerm('manage_schedule') ? 'pointer' : 'default' }}>
                            <input
                              type="checkbox"
                              checked={z.auto_sync}
                              disabled={!hasPerm('manage_schedule') || busy}
                              onChange={e => handleToggleZoneSchedule(z, e.target.checked, z.sync_interval_min)}
                              style={{ width: 15, height: 15, accentColor: 'var(--accent-primary)' }}
                            />
                            <span>{z.auto_sync ? 'Включена' : 'Отключена'}</span>
                          </label>
                        </td>
                        <td>
                          {hasPerm('manage_schedule') ? (
                            <select
                              className="form-control"
                              style={{ width: '130px', padding: '6px 32px 6px 10px', fontSize: '0.84rem' }}
                              value={z.sync_interval_min}
                              onChange={e => handleToggleZoneSchedule(z, z.auto_sync, Number(e.target.value))}
                            >
                              {[5, 10, 15, 30, 60, 180].map(m => <option key={m} value={m}>{m} мин</option>)}
                            </select>
                          ) : `${z.sync_interval_min} мин`}
                        </td>
                        <td style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                          {z.next_sync_at ? new Date(z.next_sync_at).toLocaleString('ru-RU') : '—'}
                        </td>
                        <td>{renderStatusBadge(z.last_sync_status)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="glass-card">
            <div className="section-title"><RefreshCw size={16} /> Результаты синхронизации зон (SyncResult)</div>
            {logsData.sync_results.length === 0 ? (
              <p className="text-muted">Запусков синхронизации пока нет.</p>
            ) : (
              <div className="table-responsive">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Время</th>
                      <th>Зона</th>
                      <th>Источник</th>
                      <th>Операции (+созд / ~обн / -уд / =без изм)</th>
                      <th>Попыток</th>
                      <th>Длит.</th>
                      <th>Итог</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logsData.sync_results.map(sr => (
                      <tr key={sr.id}>
                        <td style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                          {sr.finished_at ? new Date(sr.finished_at).toLocaleString('ru-RU') : '—'}
                        </td>
                        <td style={{ fontWeight: 600 }}>{sr.zone_name}</td>
                        <td><span className="badge badge-info">{TRIGGER_LABELS[sr.trigger_type] || sr.trigger_type}</span></td>
                        <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem' }}>
                          +{sr.created_cnt} / ~{sr.updated_cnt} / -{sr.deleted_cnt} / ={sr.unchanged_cnt}
                        </td>
                        <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem' }}>{sr.attempts}</td>
                        <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem' }}>{sr.duration_ms} мс</td>
                        <td>
                          {sr.status === 'success' ? (
                            <span className="badge badge-success"><span className="status-dot" />Успешно</span>
                          ) : (
                            <button
                              className="btn btn-danger btn-sm"
                              onClick={() => setInspectedSyncResult(sr)}
                            >
                              Сбой (HTTP {sr.http_status || '—'})
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* РАЗДЕЛ 3: Настройки подключения и зашифрованного токена Timeweb */}
      {subTab === 'providers' && hasPerm('manage_providers') && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '20px', alignItems: 'start' }}>
          <div className="glass-card">
            <div className="section-title"><Shield size={16} /> Сохранённые подключения (Fernet)</div>
            {providers.length === 0 ? (
              <p className="text-muted">Активное подключение ещё не задано.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {providers.map(p => (
                  <div
                    key={p.id}
                    className="stat-box"
                    style={{
                      gap: '10px',
                      borderColor: providerForm.id === p.id ? 'var(--accent-primary)' : undefined,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 700, color: 'var(--text-heading)' }}>{p.name} ({p.provider_type})</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        {p.is_env_primary && (
                          <span
                            className="badge"
                            style={{ background: 'rgba(59,130,246,0.16)', color: '#60a5fa' }}
                            title="Основное подключение из .env — защищено от удаления"
                          >
                            Основное (.env)
                          </span>
                        )}
                        {p.is_active && <span className="badge badge-success"><span className="status-dot" />Активно</span>}
                      </div>
                    </div>
                    <div className="copy-field">
                      <code>{p.masked_token}</code>
                      <span className="text-muted" style={{ fontSize: '0.75rem', flexShrink: 0 }}>
                        {p.timeout_sec} с · повторов: {p.max_retries}
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busy}
                        onClick={() => selectProviderForEdit(p)}
                      >
                        <Edit3 size={14} /> Изменить токен
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={busy}
                        onClick={() => handleTestProvider(p.id)}
                      >
                        <Shield size={14} /> Проверить связь
                      </button>
                      {!p.is_env_primary && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          style={{ color: 'var(--status-danger)', borderColor: 'rgba(229, 72, 77, 0.35)' }}
                          disabled={busy}
                          onClick={() => handleDeleteProvider(p)}
                          title="Удалить это сохранённое подключение"
                        >
                          <Trash2 size={14} /> Удалить
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="glass-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '12px', flexWrap: 'wrap' }}>
              <div className="section-title" style={{ marginBottom: 0 }}>
                <Key size={16} /> {providerForm.id ? `Редактирование токена: ${providerForm.name}` : 'Новое подключение провайдера'}
              </div>
              {providerForm.id && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={resetProviderFormToNew}>
                  <Plus size={14} /> Создать отдельное
                </button>
              )}
            </div>
            <p className="text-muted" style={{ fontSize: '0.82rem', marginBottom: '14px' }}>
              При сохранении нового токена для активного подключения автоматически обновляются и зашифрованное хранилище PostgreSQL (Fernet), и переменная <code>TIMEWEB_DNS_API_TOKEN</code> в <code>.env</code>, а также подтягиваются ваши зоны и служебные домены установки.
            </p>
            <form onSubmit={handleSaveProvider}>
              <div className="input-group">
                <label className="input-label">Название подключения</label>
                <input
                  type="text"
                  className="form-control"
                  value={providerForm.name}
                  onChange={e => setProviderForm({ ...providerForm, name: e.target.value })}
                  required
                />
              </div>
              <div className="input-group">
                <label className="input-label">Провайдер (DnsProviderFactory)</label>
                <select
                  className="form-control"
                  value={providerForm.provider_type}
                  onChange={e => setProviderForm({ ...providerForm, provider_type: e.target.value })}
                >
                  {(meta?.available_providers || [{ name: 'timeweb', label: 'Timeweb Cloud' }, { name: 'cloudflare', label: 'Cloudflare DNS' }]).map(pt => {
                    const key = typeof pt === 'string' ? pt : pt.name;
                    const label = typeof pt === 'string' ? pt : `${pt.label} (${pt.name})`;
                    return <option key={key} value={key}>{label}</option>;
                  })}
                </select>
              </div>
              <div className="input-group">
                <label className="input-label">API-токен Timeweb Cloud (шифруется Fernet в PostgreSQL + обновляет .env)</label>
                <input
                  ref={tokenInputRef}
                  type="password"
                  className="form-control"
                  placeholder={providerForm.id ? 'Вставьте новый API-токен (пусто — оставить прежний)...' : 'Вставьте API-токен провайдера...'}
                  value={providerForm.token}
                  onChange={e => setProviderForm({ ...providerForm, token: e.target.value })}
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div className="input-group">
                  <label className="input-label">Таймаут HTTP (сек)</label>
                  <input
                    type="number"
                    min="1"
                    max="120"
                    className="form-control"
                    value={providerForm.timeout_sec}
                    onChange={e => setProviderForm({ ...providerForm, timeout_sec: e.target.value })}
                  />
                </div>
                <div className="input-group">
                  <label className="input-label">Макс. повторов RetryPolicy</label>
                  <input
                    type="number"
                    min="0"
                    max="10"
                    className="form-control"
                    value={providerForm.max_retries}
                    onChange={e => setProviderForm({ ...providerForm, max_retries: e.target.value })}
                  />
                </div>
              </div>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {providerForm.id ? 'Обновить токен и синхронизировать' : 'Сохранить подключение'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* РАЗДЕЛ 4: История изменений DNS-записей (DnsChangeLog) и аудит безопасности (UserAuditLog) */}
      {subTab === 'logs' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <div className="glass-card">
            <div className="section-title"><ScrollText size={16} /> Журнал изменений DNS-записей (DnsChangeLog)</div>
            {logsData.change_logs.length === 0 ? (
              <p className="text-muted">Записей в журнале изменений пока нет.</p>
            ) : (
              <div className="table-responsive">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Время</th>
                      <th>Операция</th>
                      <th>Запись</th>
                      <th>Прежнее состояние → Новое состояние</th>
                      <th>Попыток</th>
                      <th>Статус</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logsData.change_logs.map(ch => (
                      <tr key={ch.id}>
                        <td style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                          {ch.created_at ? new Date(ch.created_at).toLocaleString('ru-RU') : '—'}
                        </td>
                        <td style={{ fontWeight: 600 }}>{ch.operation}</td>
                        <td>
                          <span className="badge badge-info" style={{ fontFamily: 'var(--font-mono)', marginRight: '6px' }}>{ch.record_type}</span>
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.84rem' }}>{ch.fqdn}</span>
                        </td>
                        <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem', wordBreak: 'break-all' }}>
                          {ch.old_state ? `${ch.old_state.value ?? JSON.stringify(ch.old_state)} (ttl=${ch.old_state.ttl ?? '—'})` : '—'}
                          {' → '}
                          {ch.new_state ? `${ch.new_state.value ?? JSON.stringify(ch.new_state)} (ttl=${ch.new_state.ttl ?? '—'})` : 'удалена'}
                        </td>
                        <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem' }}>{ch.attempts}</td>
                        <td>
                          <span className={`badge ${ch.status === 'success' ? 'badge-success' : 'badge-danger'}`}>
                            <span className="status-dot" />
                            {ch.status}
                          </span>
                          {ch.error_text && <div className="text-muted" style={{ fontSize: '0.75rem', marginTop: '4px' }}>{ch.error_text}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {hasPerm('manage_roles') && (
            <div className="glass-card">
              <div className="section-title"><Shield size={16} /> Журнал аудита действий пользователей (UserAuditLog)</div>
              {logsData.audit_logs.length === 0 ? (
                <p className="text-muted">Событий аудита пока нет.</p>
              ) : (
                <div className="table-responsive">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Время</th>
                        <th>Пользователь (IP)</th>
                        <th>Действие</th>
                        <th>Целевой объект</th>
                        <th>Доступ</th>
                        <th>Подробности</th>
                      </tr>
                    </thead>
                    <tbody>
                      {logsData.audit_logs.map(au => (
                        <tr key={au.id}>
                          <td style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                            {au.created_at ? new Date(au.created_at).toLocaleString('ru-RU') : '—'}
                          </td>
                          <td>
                            <b>{au.username}</b>{' '}
                            <span className="text-muted" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }}>({au.ip_address})</span>
                          </td>
                          <td style={{ fontWeight: 600 }}>{au.action_type}</td>
                          <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem' }}>{au.target_object}</td>
                          <td>
                            <span className={`badge ${au.is_allowed ? 'badge-success' : 'badge-danger'}`}>
                              <span className="status-dot" />
                              {au.is_allowed ? 'Разрешено' : '403 Отказ'}
                            </span>
                          </td>
                          <td style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>{au.details}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* РАЗДЕЛ 5: Управление ролевыми группами */}
      {subTab === 'roles' && hasPerm('manage_roles') && (
        <div className="glass-card">
          <div className="section-title"><Users size={16} /> Матрица ролевых групп пользователей DNS</div>
          <p className="text-muted" style={{ marginBottom: '14px' }}>
            «Наблюдатели DNS» — только просмотр зон и истории; «Редакторы DNS» — управление записями и ручная синхронизация; «Операторы автоматизации» — расписание автоопераций; «Администраторы DNS» — настройка токенов Timeweb и аудит безопасности.
          </p>
          <div className="table-responsive">
            <table className="table">
              <thead>
                <tr>
                  <th>Пользователь</th>
                  {(meta?.all_groups || []).map(grp => (
                    <th key={grp}>{grp}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {roleBindings.map(rb => {
                  const isAdminLocked = rb.panel_role === 'admin' || Boolean(rb.is_locked);
                  return (
                    <tr key={rb.user_id}>
                      <td style={{ fontWeight: 600 }}>
                        {rb.username} <span className="text-muted">({rb.panel_role})</span>
                        {isAdminLocked && (
                          <span
                            className="badge"
                            style={{ marginLeft: '8px', background: 'rgba(59,130,246,0.16)', color: '#60a5fa' }}
                            title="Роли системного администратора закреплены и не подлежат изменению"
                          >
                            Неизменяемо
                          </span>
                        )}
                      </td>
                      {(meta?.all_groups || []).map(grp => (
                        <td key={grp}>
                          <input
                            type="checkbox"
                            checked={rb.groups.includes(grp)}
                            disabled={isAdminLocked || busy}
                            onChange={() => handleToggleUserGroup(rb, grp)}
                            title={isAdminLocked ? 'Ролевые группы администратора панели нельзя изменять' : undefined}
                            style={{
                              width: 16,
                              height: 16,
                              accentColor: 'var(--accent-primary)',
                              cursor: isAdminLocked ? 'not-allowed' : 'pointer',
                              opacity: isAdminLocked ? 0.55 : 1,
                            }}
                          />
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Модальное окно создания/редактирования DNS-записи */}
      {showRecordModal && selectedZone && (
        <Portal>
          <div className="modal-overlay" onClick={() => setShowRecordModal(false)}>
            <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '540px' }}>
              <div className="modal-header">
                <h2>{editingRecordId ? 'Редактировать DNS-запись' : 'Новая DNS-запись'} · {selectedZone.name}</h2>
                <button className="btn-close" onClick={() => setShowRecordModal(false)}><X size={18} /></button>
              </div>

              <form onSubmit={handleSaveRecord}>
                <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '150px 1fr', gap: '12px' }}>
                    <div className="input-group" style={{ marginBottom: 0 }}>
                      <label className="input-label">Тип записи</label>
                      <select
                        className="form-control"
                        value={recordForm.record_type}
                        onChange={e => {
                          setRecordForm({ ...recordForm, record_type: e.target.value });
                          setFieldErrors({});
                        }}
                      >
                        {['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'NS', 'CAA'].map(t => (
                          <option key={t} value={t}>{t}</option>
                        ))}
                      </select>
                    </div>

                    <div className="input-group" style={{ marginBottom: 0 }}>
                      <label className="input-label">Поддомен (@ — корень зоны)</label>
                      <input
                        type="text"
                        className="form-control"
                        style={{ fontFamily: 'var(--font-mono)' }}
                        value={recordForm.subdomain}
                        onChange={e => setRecordForm({ ...recordForm, subdomain: e.target.value })}
                        placeholder="@ или app или _sip._tcp"
                      />
                      {fieldErrors.subdomain && (
                        <div style={{ color: 'var(--status-danger)', fontSize: '0.78rem' }}>
                          {fieldErrors.subdomain.join('; ')}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="input-group" style={{ marginBottom: 0 }}>
                    <label className="input-label">Значение записи</label>
                    <input
                      type="text"
                      className="form-control"
                      style={{ fontFamily: 'var(--font-mono)' }}
                      value={recordForm.value}
                      onChange={e => setRecordForm({ ...recordForm, value: e.target.value })}
                      placeholder={
                        recordForm.record_type === 'A' ? '203.0.113.10' :
                        recordForm.record_type === 'AAAA' ? '2001:db8::1' :
                        recordForm.record_type === 'CAA' ? '0 issue "letsencrypt.org"' :
                        recordForm.record_type === 'TXT' ? 'v=spf1 include:_spf.timeweb.ru ~all' :
                        'target.example.com'
                      }
                      required
                    />
                    {fieldErrors.value && (
                      <div style={{ color: 'var(--status-danger)', fontSize: '0.78rem' }}>
                        {fieldErrors.value.join('; ')}
                      </div>
                    )}
                  </div>

                  <div className="input-group" style={{ marginBottom: 0 }}>
                    <label className="input-label">TTL (60..86400 сек)</label>
                    <input
                      type="number"
                      className="form-control"
                      style={{ fontFamily: 'var(--font-mono)' }}
                      value={recordForm.ttl}
                      onChange={e => setRecordForm({ ...recordForm, ttl: e.target.value })}
                    />
                    {fieldErrors.ttl && (
                      <div style={{ color: 'var(--status-danger)', fontSize: '0.78rem' }}>
                        {fieldErrors.ttl.join('; ')}
                      </div>
                    )}
                  </div>

                  {(recordForm.record_type === 'MX' || recordForm.record_type === 'SRV') && (
                    <div style={{
                      display: 'grid',
                      gridTemplateColumns: recordForm.record_type === 'SRV' ? '1fr 1fr 1fr' : '1fr',
                      gap: '12px',
                    }}>
                      <div className="input-group" style={{ marginBottom: 0 }}>
                        <label className="input-label">Приоритет (0..65535)</label>
                        <input
                          type="number"
                          className="form-control"
                          style={{ fontFamily: 'var(--font-mono)' }}
                          value={recordForm.priority}
                          onChange={e => setRecordForm({ ...recordForm, priority: e.target.value })}
                        />
                        {fieldErrors.priority && (
                          <div style={{ color: 'var(--status-danger)', fontSize: '0.78rem' }}>
                            {fieldErrors.priority.join('; ')}
                          </div>
                        )}
                      </div>

                      {recordForm.record_type === 'SRV' && (
                        <>
                          <div className="input-group" style={{ marginBottom: 0 }}>
                            <label className="input-label">Вес (0..65535)</label>
                            <input
                              type="number"
                              className="form-control"
                              style={{ fontFamily: 'var(--font-mono)' }}
                              value={recordForm.weight}
                              onChange={e => setRecordForm({ ...recordForm, weight: e.target.value })}
                            />
                            {fieldErrors.weight && (
                              <div style={{ color: 'var(--status-danger)', fontSize: '0.78rem' }}>
                                {fieldErrors.weight.join('; ')}
                              </div>
                            )}
                          </div>
                          <div className="input-group" style={{ marginBottom: 0 }}>
                            <label className="input-label">Порт (1..65535)</label>
                            <input
                              type="number"
                              className="form-control"
                              style={{ fontFamily: 'var(--font-mono)' }}
                              value={recordForm.port}
                              onChange={e => setRecordForm({ ...recordForm, port: e.target.value })}
                            />
                            {fieldErrors.port && (
                              <div style={{ color: 'var(--status-danger)', fontSize: '0.78rem' }}>
                                {fieldErrors.port.join('; ')}
                              </div>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>

                <div className="modal-actions">
                  <button type="button" className="btn btn-secondary" onClick={() => setShowRecordModal(false)}>
                    Отмена
                  </button>
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    {editingRecordId ? 'Сохранить изменения' : 'Проверить и применить'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </Portal>
      )}

      {/* Модальное окно добавления новой доменной зоны */}
      {showZoneModal && (
        <Portal>
          <div className="modal-overlay" onClick={() => setShowZoneModal(false)}>
            <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '460px' }}>
              <div className="modal-header">
                <h2>Добавить DNS-зону</h2>
                <button className="btn-close" onClick={() => setShowZoneModal(false)}><X size={18} /></button>
              </div>
              <form onSubmit={handleCreateZone}>
                <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  <div className="input-group" style={{ marginBottom: 0 }}>
                    <label className="input-label">Имя доменной зоны</label>
                    <input
                      type="text"
                      className="form-control"
                      style={{ fontFamily: 'var(--font-mono)' }}
                      placeholder="example.ru"
                      value={zoneForm.name}
                      onChange={e => setZoneForm({ ...zoneForm, name: e.target.value })}
                      required
                    />
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.88rem', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={zoneForm.auto_sync}
                      onChange={e => setZoneForm({ ...zoneForm, auto_sync: e.target.checked })}
                      style={{ width: 15, height: 15, accentColor: 'var(--accent-primary)' }}
                    />
                    Включить автоматическую сверку по расписанию
                  </label>
                  <div className="input-group" style={{ marginBottom: 0 }}>
                    <label className="input-label">Интервал автосинхронизации (мин)</label>
                    <input
                      type="number"
                      min="1"
                      max="1440"
                      className="form-control"
                      value={zoneForm.sync_interval_min}
                      onChange={e => setZoneForm({ ...zoneForm, sync_interval_min: e.target.value })}
                    />
                  </div>
                </div>
                <div className="modal-actions">
                  <button type="button" className="btn btn-secondary" onClick={() => setShowZoneModal(false)}>Отмена</button>
                  <button type="submit" className="btn btn-primary" disabled={busy}>Создать зону</button>
                </div>
              </form>
            </div>
          </div>
        </Portal>
      )}

      {/* Боковая лента внутрисистемных оповещений InAppNotifier */}
      {showBellDrawer && (
        <Portal>
          <div className="slide-over-overlay" onClick={() => setShowBellDrawer(false)}>
            <div className="slide-over-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '480px' }}>
              <div className="slide-over-header">
                <h2>Лента оповещений DNS</h2>
                <button className="btn-close" onClick={() => setShowBellDrawer(false)}><X size={18} /></button>
              </div>
              <div className="slide-over-body" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {notifications.length === 0 ? (
                  <p className="text-muted">Новых уведомлений о сбоях синхронизации нет.</p>
                ) : notifications.map(n => (
                  <div
                    key={n.id}
                    className="stat-box"
                    style={{
                      borderLeft: `3px solid ${n.severity === 'critical' ? 'var(--status-danger)' : 'var(--status-warning)'}`,
                      opacity: n.is_read ? 0.72 : 1,
                    }}
                  >
                    <div style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--text-heading)' }}>{n.title}</div>
                    <div className="text-muted" style={{ fontSize: '0.82rem' }}>{n.message}</div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }}>
                      <span className="text-muted" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.75rem' }}>
                        Попыток: {n.attempts} · HTTP: {n.http_status || '—'}
                      </span>
                      <button className="btn btn-secondary btn-sm" onClick={() => handleInspectSyncFailure(n)}>
                        Открыть отчёт
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {notifications.length > 0 && (
                <div className="slide-over-actions">
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={async () => {
                      await fetch('/api/dns-zones/notifications/read-all', { method: 'POST', headers: authHeaders() });
                      await loadCore();
                    }}
                  >
                    Отметить все как прочитанные
                  </button>
                </div>
              )}
            </div>
          </div>
        </Portal>
      )}
    </div>
  );
}
