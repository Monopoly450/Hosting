import React, { useEffect, useState } from 'react';
import {
  Globe, Plus, RefreshCw, Trash2, Edit3, Shield, Bell, CheckCircle2,
  AlertTriangle, XCircle, Key, Clock, ScrollText, Users, X, ExternalLink, Search
} from 'lucide-react';
import Portal from './Portal';

const STATUS_META = {
  synced: { label: 'Синхронизировано', color: '#22c55e', bg: 'rgba(34,197,94,0.14)' },
  pending: { label: 'Ожидает повторной отправки', color: '#f59e0b', bg: 'rgba(245,158,11,0.15)' },
  sync_error: { label: 'Ошибка связи с Timeweb', color: '#ef4444', bg: 'rgba(239,68,68,0.16)' },
  auth_error: { label: 'Ошибка токена', color: '#ef4444', bg: 'rgba(239,68,68,0.2)' },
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

  const [providerForm, setProviderForm] = useState({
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
    if (res.ok) setProviders(await res.json());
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
    try {
      const res = await fetch('/api/dns-zones/providers', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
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
      setProviderForm(prev => ({ ...prev, token: '' }));
      setFlash({
        type: 'success',
        text: `Подключение «${data.name}» сохранено. API-токен зашифрован алгоритмом Fernet.`,
      });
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
      <span style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
        padding: '3px 9px',
        borderRadius: '999px',
        fontSize: '0.75rem',
        fontWeight: 600,
        background: st.bg,
        color: st.color,
      }}>
        <span style={{ width: 6, height: 6, borderRadius: '50%', background: st.color }} />
        {st.label}
      </span>
    );
  };

  if (loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: '80px 0' }}>
        <div className="spinner" />
      </div>
    );
  }

  return (
    <div className="panel-container">
      {/* Шапка раздела с ролью пользователя и колокольчиком InAppNotifier */}
      <div className="panel-header" style={{ flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <p className="panel-subtitle" style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <span>Объектно-ориентированное управление DNS-зонами и синхронизация с Timeweb Cloud</span>
            {meta?.primary_role && (
              <span className="badge" style={{
                background: 'var(--bg-surface-hover)',
                color: 'var(--text-secondary)',
                padding: '3px 10px',
                borderRadius: '999px',
                fontSize: '0.75rem',
              }}>
                Роль: {meta.primary_role}
              </span>
            )}
          </p>
        </div>

        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            className="btn btn-secondary"
            onClick={() => setShowBellDrawer(true)}
            title="Внутрисистемная лента оповещений NotificationService"
          >
            <Bell size={16} />
            Оповещения
            {meta?.unread_notifications_count > 0 && (
              <span style={{
                background: '#ef4444',
                color: '#fff',
                borderRadius: '999px',
                padding: '1px 7px',
                fontSize: '0.72rem',
                fontWeight: 700,
                marginLeft: '4px',
              }}>
                {meta.unread_notifications_count}
              </span>
            )}
          </button>

          <a
            href="/dns-manager/"
            target="_blank"
            rel="noreferrer"
            className="btn btn-secondary"
            title="Открыть автономный веб-интерфейс Django 4.2"
          >
            <ExternalLink size={16} /> Django UI
          </a>

          {hasPerm('manage_records') && (
            <>
              <button
                className="btn btn-secondary"
                disabled={busy}
                onClick={handleImportFromProvider}
                title="Подтянуть все домены и записи из аккаунта Timeweb Cloud"
              >
                <RefreshCw size={16} /> Загрузить из Timeweb
              </button>
              <button className="btn btn-primary" onClick={() => setShowZoneModal(true)}>
                <Plus size={16} /> Добавить зону
              </button>
            </>
          )}
        </div>
      </div>

      {/* Закреплённый предупреждающий баннер проблемных зон (Уровень 2 уведомлений из раздела 3.4) */}
      {meta?.problem_zones_count > 0 && (
        <div className="glass-card" style={{
          marginBottom: '16px',
          padding: '12px 16px',
          borderLeft: '4px solid #f59e0b',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
          flexWrap: 'wrap',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.88rem' }}>
            <AlertTriangle size={18} color="#f59e0b" />
            <span>
              <strong>Проблемных зон: {meta.problem_zones_count}</strong> ({meta.problem_zones.map(z => z.name).join(', ')}).
              Сбой фоновой сверки или ошибка токена Timeweb — все локальные записи в PostgreSQL сохранены.
            </span>
          </div>
          <button className="btn btn-secondary" onClick={() => setShowBellDrawer(true)}>
            Разобрать сбой
          </button>
        </div>
      )}

      {/* Контекстное оповещение текущей операции (Уровень 1 уведомлений из раздела 3.4) */}
      {flash && (
        <div className="glass-card" style={{
          marginBottom: '16px',
          padding: '12px 16px',
          borderLeft: `4px solid ${flash.type === 'success' ? '#22c55e' : flash.type === 'warning' ? '#f59e0b' : '#ef4444'}`,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.88rem' }}>
            {flash.type === 'success' ? <CheckCircle2 size={18} color="#22c55e" /> :
              flash.type === 'warning' ? <AlertTriangle size={18} color="#f59e0b" /> :
                <XCircle size={18} color="#ef4444" />}
            <span>{flash.text}</span>
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            {flash.actionTab && (
              <button className="btn btn-secondary" onClick={() => setSubTab(flash.actionTab)}>
                Настроить токен
              </button>
            )}
            <button className="btn-icon" onClick={() => setFlash(null)}><X size={16} /></button>
          </div>
        </div>
      )}

      {/* Карточка детального разбора сбоя SyncResult (Уровень 3 уведомлений из раздела 3.4) */}
      {inspectedSyncResult && (
        <div className="glass-card" style={{
          marginBottom: '18px',
          padding: '16px 20px',
          border: '1px solid rgba(239,68,68,0.45)',
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
            <div>
              <h4 style={{ margin: '0 0 6px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <AlertTriangle size={18} color="#ef4444" />
                Карточка разбора сбоя синхронизации: {inspectedSyncResult.zone_name}
              </h4>
              <p className="text-muted" style={{ margin: '0 0 8px', fontSize: '0.85rem' }}>
                HTTP-код провайдера: <strong>{inspectedSyncResult.http_status || 'сетевой таймаут'}</strong> ·
                Выполнено попыток RetryPolicy: <strong>{inspectedSyncResult.attempts}</strong> ·
                Источник: <strong>{TRIGGER_LABELS[inspectedSyncResult.trigger_type] || inspectedSyncResult.trigger_type}</strong>
              </p>
              <div style={{ fontSize: '0.88rem', marginBottom: '10px' }}>{inspectedSyncResult.error_text}</div>
            </div>
            <button className="btn-icon" onClick={() => setInspectedSyncResult(null)}><X size={18} /></button>
          </div>
          {hasPerm('sync_manual') && (
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={() => {
                const z = zones.find(item => item.name === inspectedSyncResult.zone_name);
                if (z) handleSyncZone(z.id);
              }}
            >
              <RefreshCw size={16} /> Повторить синхронизацию
            </button>
          )}
        </div>
      )}

      {/* Пять основных рабочих разделов интерфейса (раздел 3.4 курсовой работы) */}
      <div style={{ display: 'flex', gap: '8px', marginBottom: '18px', flexWrap: 'wrap' }}>
        <button
          className={`btn ${subTab === 'zones' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setSubTab('zones')}
        >
          <Globe size={16} /> Зоны и записи ({zones.length})
        </button>
        <button
          className={`btn ${subTab === 'schedule' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setSubTab('schedule')}
        >
          <Clock size={16} /> Автозадачи и SyncResult
        </button>
        {hasPerm('manage_providers') && (
          <button
            className={`btn ${subTab === 'providers' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setSubTab('providers')}
          >
            <Key size={16} /> Подключение к Timeweb
          </button>
        )}
        <button
          className={`btn ${subTab === 'logs' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setSubTab('logs')}
        >
          <ScrollText size={16} /> История и аудит
        </button>
        {hasPerm('manage_roles') && (
          <button
            className={`btn ${subTab === 'roles' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setSubTab('roles')}
          >
            <Users size={16} /> Ролевые группы
          </button>
        )}
      </div>

      {/* РАЗДЕЛ 1: Реестр доменных зон и таблица ресурсных записей */}
      {subTab === 'zones' && (
        <div style={{ display: 'grid', gridTemplateColumns: zones.length > 0 ? '290px 1fr' : '1fr', gap: '18px' }}>
          {zones.length === 0 ? (
            <div className="glass-card" style={{ textAlign: 'center', padding: '56px 20px' }}>
              <Globe size={44} color="var(--text-muted)" style={{ marginBottom: '12px' }} />
              <h3 className="section-title" style={{ justifyContent: 'center' }}>Нет доменных зон</h3>
              <p className="text-muted">Добавьте доменную зону для управления записями A, AAAA, CNAME, MX, TXT, SRV, NS и CAA и синхронизации с Timeweb Cloud.</p>
            </div>
          ) : (
            <>
              <div className="glass-card" style={{ padding: '14px', alignSelf: 'start' }}>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '10px' }}>
                  Доменные зоны
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {zones.map(z => (
                    <div
                      key={z.id}
                      onClick={() => setSelectedZoneId(z.id)}
                      style={{
                        padding: '10px 12px',
                        borderRadius: '10px',
                        cursor: 'pointer',
                        border: selectedZoneId === z.id ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                        background: selectedZoneId === z.id ? 'var(--bg-surface-hover)' : 'transparent',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                        <strong style={{ fontSize: '0.92rem' }}>{z.name}</strong>
                        <span className="text-muted" style={{ fontSize: '0.76rem' }}>{z.records_count} зап.</span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        {renderStatusBadge(z.last_sync_status)}
                        {hasPerm('manage_records') && (
                          <button
                            className="btn-icon"
                            title="Удалить зону"
                            onClick={(e) => { e.stopPropagation(); handleDeleteZone(z); }}
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {selectedZone && (
                <div className="glass-card" style={{ padding: '18px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '16px' }}>
                    <div>
                      <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <span>{selectedZone.name}</span>
                        {renderStatusBadge(selectedZone.last_sync_status)}
                      </h3>
                      <p className="text-muted" style={{ margin: '4px 0 0', fontSize: '0.82rem' }}>
                        Автосверка: {selectedZone.auto_sync ? `каждые ${selectedZone.sync_interval_min} мин` : 'выключена'}
                      </p>
                    </div>
                    <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                      {hasPerm('sync_manual') && (
                        <button
                          className="btn btn-secondary"
                          disabled={busy}
                          onClick={() => handleSyncZone(selectedZone.id)}
                        >
                          <RefreshCw size={16} /> Синхронизировать с Timeweb
                        </button>
                      )}
                      {hasPerm('manage_records') && (
                        <button className="btn btn-primary" onClick={openNewRecordModal}>
                          <Plus size={16} /> Добавить запись
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Поиск и фильтр по всем 8 типам ресурсных записей */}
                  <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginBottom: '14px' }}>
                    <div style={{ position: 'relative', flex: '1 1 220px' }}>
                      <Search size={16} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                      <input
                        type="text"
                        className="form-control"
                        style={{ paddingLeft: '34px' }}
                        placeholder="Поиск по поддомену, FQDN или значению..."
                        value={searchQuery}
                        onChange={e => setSearchQuery(e.target.value)}
                      />
                    </div>
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      {['', 'A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'NS', 'CAA'].map(rt => (
                        <button
                          key={rt || 'ALL'}
                          className={`btn ${typeFilter === rt ? 'btn-primary' : 'btn-secondary'}`}
                          style={{ padding: '6px 10px', fontSize: '0.78rem' }}
                          onClick={() => setTypeFilter(rt)}
                        >
                          {rt || 'Все'}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div style={{ overflowX: 'auto' }}>
                    <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid var(--border-subtle)', textAlign: 'left', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                          <th style={{ padding: '10px 8px' }}>Тип</th>
                          <th style={{ padding: '10px 8px' }}>Поддомен / FQDN</th>
                          <th style={{ padding: '10px 8px' }}>Значение</th>
                          <th style={{ padding: '10px 8px' }}>TTL</th>
                          <th style={{ padding: '10px 8px' }}>Доп. поля</th>
                          <th style={{ padding: '10px 8px' }}>Статус</th>
                          {hasPerm('manage_records') && <th style={{ padding: '10px 8px' }}>Действия</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {records.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="text-muted" style={{ padding: '28px 8px', textAlign: 'center' }}>
                              В выбранной зоне нет записей по текущему фильтру.
                            </td>
                          </tr>
                        ) : records.map(rec => (
                          <tr key={rec.id} style={{ borderBottom: '1px solid var(--border-subtle)', fontSize: '0.87rem' }}>
                            <td style={{ padding: '10px 8px', fontWeight: 700 }}>{rec.type}</td>
                            <td style={{ padding: '10px 8px' }}>
                              <div><strong>{rec.subdomain}</strong></div>
                              <div className="text-muted" style={{ fontSize: '0.76rem' }}>{rec.fqdn}</div>
                            </td>
                            <td style={{ padding: '10px 8px', wordBreak: 'break-all' }}>
                              <code>{rec.value}</code>
                            </td>
                            <td style={{ padding: '10px 8px' }}>{rec.ttl} с</td>
                            <td style={{ padding: '10px 8px', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                              {rec.priority !== null && rec.priority !== undefined ? `prio=${rec.priority} ` : ''}
                              {rec.weight !== null && rec.weight !== undefined ? `w=${rec.weight} ` : ''}
                              {rec.port !== null && rec.port !== undefined ? `port=${rec.port}` : ''}
                              {(rec.priority === null || rec.priority === undefined) && '—'}
                            </td>
                            <td style={{ padding: '10px 8px' }}>{renderStatusBadge(rec.sync_status)}</td>
                            {hasPerm('manage_records') && (
                              <td style={{ padding: '10px 8px' }}>
                                <div style={{ display: 'flex', gap: '6px' }}>
                                  <button className="btn btn-secondary" style={{ padding: '5px 9px' }} onClick={() => openEditRecordModal(rec)} title="Редактировать">
                                    <Edit3 size={14} />
                                  </button>
                                  <button className="btn btn-secondary" style={{ padding: '5px 9px', color: '#ef4444' }} onClick={() => handleDeleteRecord(rec)} title="Удалить">
                                    <Trash2 size={14} />
                                  </button>
                                </div>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* РАЗДЕЛ 2: Панель статуса автоматических задач и отчётов SyncResult */}
      {subTab === 'schedule' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          <div className="glass-card" style={{ padding: '18px' }}>
            <h3 style={{ marginTop: 0 }}>Расписание автоматической сверки зон</h3>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-subtle)', textAlign: 'left', color: 'var(--text-muted)' }}>
                  <th style={{ padding: '8px' }}>Доменная зона</th>
                  <th style={{ padding: '8px' }}>Режим auto_sync</th>
                  <th style={{ padding: '8px' }}>Интервал (мин)</th>
                  <th style={{ padding: '8px' }}>Следующая сверка</th>
                  <th style={{ padding: '8px' }}>Текущий статус</th>
                </tr>
              </thead>
              <tbody>
                {zones.map(z => (
                  <tr key={z.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                    <td style={{ padding: '10px 8px', fontWeight: 600 }}>{z.name}</td>
                    <td style={{ padding: '10px 8px' }}>
                      <input
                        type="checkbox"
                        checked={z.auto_sync}
                        disabled={!hasPerm('manage_schedule') || busy}
                        onChange={e => handleToggleZoneSchedule(z, e.target.checked, z.sync_interval_min)}
                      />{' '}
                      {z.auto_sync ? 'Включена' : 'Отключена'}
                    </td>
                    <td style={{ padding: '10px 8px' }}>
                      {hasPerm('manage_schedule') ? (
                        <select
                          className="form-control"
                          style={{ width: '120px', padding: '5px 8px' }}
                          value={z.sync_interval_min}
                          onChange={e => handleToggleZoneSchedule(z, z.auto_sync, Number(e.target.value))}
                        >
                          {[5, 10, 15, 30, 60, 180].map(m => <option key={m} value={m}>{m} мин</option>)}
                        </select>
                      ) : `${z.sync_interval_min} мин`}
                    </td>
                    <td style={{ padding: '10px 8px' }}>
                      {z.next_sync_at ? new Date(z.next_sync_at).toLocaleString('ru-RU') : '—'}
                    </td>
                    <td style={{ padding: '10px 8px' }}>{renderStatusBadge(z.last_sync_status)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="glass-card" style={{ padding: '18px' }}>
            <h3 style={{ marginTop: 0 }}>Результаты синхронизации зон (SyncResult)</h3>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.86rem' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-subtle)', textAlign: 'left', color: 'var(--text-muted)' }}>
                  <th style={{ padding: '8px' }}>Время</th>
                  <th style={{ padding: '8px' }}>Зона</th>
                  <th style={{ padding: '8px' }}>Источник запуска</th>
                  <th style={{ padding: '8px' }}>Создано / Обновлено / Удалено / Без изм.</th>
                  <th style={{ padding: '8px' }}>Попыток</th>
                  <th style={{ padding: '8px' }}>Длит.</th>
                  <th style={{ padding: '8px' }}>Итог</th>
                </tr>
              </thead>
              <tbody>
                {logsData.sync_results.length === 0 ? (
                  <tr><td colSpan={7} className="text-muted" style={{ padding: '20px', textAlign: 'center' }}>Запусков синхронизации пока нет.</td></tr>
                ) : logsData.sync_results.map(sr => (
                  <tr key={sr.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                    <td style={{ padding: '8px' }}>{sr.finished_at ? new Date(sr.finished_at).toLocaleString('ru-RU') : '—'}</td>
                    <td style={{ padding: '8px', fontWeight: 600 }}>{sr.zone_name}</td>
                    <td style={{ padding: '8px' }}>{TRIGGER_LABELS[sr.trigger_type] || sr.trigger_type}</td>
                    <td style={{ padding: '8px' }}>+{sr.created_cnt} / ~{sr.updated_cnt} / -{sr.deleted_cnt} / ={sr.unchanged_cnt}</td>
                    <td style={{ padding: '8px' }}>{sr.attempts}</td>
                    <td style={{ padding: '8px' }}>{sr.duration_ms} мс</td>
                    <td style={{ padding: '8px' }}>
                      {sr.status === 'success' ? (
                        <span style={{ color: '#22c55e', fontWeight: 600 }}>Успешно</span>
                      ) : (
                        <button
                          className="btn btn-secondary"
                          style={{ padding: '3px 9px', fontSize: '0.76rem', color: '#ef4444' }}
                          onClick={() => setInspectedSyncResult(sr)}
                        >
                          Сбой (HTTP {sr.http_status || '—'}) · Детали
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* РАЗДЕЛ 3: Настройки подключения и зашифрованного токена Timeweb */}
      {subTab === 'providers' && hasPerm('manage_providers') && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '18px' }}>
          <div className="glass-card" style={{ padding: '18px' }}>
            <h3 style={{ marginTop: 0 }}>Сохранённые подключения (Fernet)</h3>
            {providers.length === 0 ? (
              <p className="text-muted">Активное подключение ещё не задано.</p>
            ) : providers.map(p => (
              <div key={p.id} style={{
                padding: '12px',
                borderRadius: '10px',
                border: '1px solid var(--border-subtle)',
                marginBottom: '10px',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
                  <strong>{p.name} ({p.provider_type})</strong>
                  {p.is_active && <span style={{ color: '#22c55e', fontSize: '0.8rem', fontWeight: 600 }}>Активно</span>}
                </div>
                <div className="text-muted" style={{ fontSize: '0.84rem', marginBottom: '10px' }}>
                  Зашифрованный токен: <code>{p.masked_token}</code> · Таймаут: {p.timeout_sec} с · Повторов: {p.max_retries}
                </div>
                <button
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => handleTestProvider(p.id)}
                >
                  <Shield size={16} /> Проверить связь с Timeweb
                </button>
              </div>
            ))}
          </div>

          <div className="glass-card" style={{ padding: '18px' }}>
            <h3 style={{ marginTop: 0 }}>Настроить токен доступа провайдера</h3>
            <form onSubmit={handleSaveProvider} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div className="input-group" style={{ marginBottom: 0 }}>
                <label className="input-label">Название подключения</label>
                <input
                  type="text"
                  className="form-control"
                  value={providerForm.name}
                  onChange={e => setProviderForm({ ...providerForm, name: e.target.value })}
                  required
                />
              </div>
              <div className="input-group" style={{ marginBottom: 0 }}>
                <label className="input-label">Тип провайдера (DnsProviderFactory)</label>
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
              <div className="input-group" style={{ marginBottom: 0 }}>
                <label className="input-label">API-токен Timeweb Cloud (шифруется Fernet в БД)</label>
                <input
                  type="password"
                  className="form-control"
                  placeholder="Введите новый Bearer-токен..."
                  value={providerForm.token}
                  onChange={e => setProviderForm({ ...providerForm, token: e.target.value })}
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div className="input-group" style={{ marginBottom: 0 }}>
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
                <div className="input-group" style={{ marginBottom: 0 }}>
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
                Сохранить подключение
              </button>
            </form>
          </div>
        </div>
      )}

      {/* РАЗДЕЛ 4: История изменений DNS-записей (DnsChangeLog) и аудит безопасности (UserAuditLog) */}
      {subTab === 'logs' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          <div className="glass-card" style={{ padding: '18px' }}>
            <h3 style={{ marginTop: 0 }}>Журнал изменений DNS-записей (DnsChangeLog)</h3>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border-subtle)', textAlign: 'left', color: 'var(--text-muted)' }}>
                    <th style={{ padding: '8px' }}>Время</th>
                    <th style={{ padding: '8px' }}>Операция</th>
                    <th style={{ padding: '8px' }}>Запись</th>
                    <th style={{ padding: '8px' }}>Прежнее значение → Новое значение</th>
                    <th style={{ padding: '8px' }}>Попыток</th>
                    <th style={{ padding: '8px' }}>Статус</th>
                  </tr>
                </thead>
                <tbody>
                  {logsData.change_logs.length === 0 ? (
                    <tr><td colSpan={6} className="text-muted" style={{ padding: '20px', textAlign: 'center' }}>Записей в журнале изменений пока нет.</td></tr>
                  ) : logsData.change_logs.map(ch => (
                    <tr key={ch.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                      <td style={{ padding: '8px' }}>{ch.created_at ? new Date(ch.created_at).toLocaleString('ru-RU') : '—'}</td>
                      <td style={{ padding: '8px', fontWeight: 600 }}>{ch.operation}</td>
                      <td style={{ padding: '8px' }}><strong>{ch.record_type}</strong> {ch.fqdn}</td>
                      <td style={{ padding: '8px', wordBreak: 'break-all' }}>
                        <code>{ch.old_state ? `${ch.old_state.value ?? JSON.stringify(ch.old_state)} (ttl=${ch.old_state.ttl ?? '—'})` : '—'}</code>
                        {' → '}
                        <code>{ch.new_state ? `${ch.new_state.value ?? JSON.stringify(ch.new_state)} (ttl=${ch.new_state.ttl ?? '—'})` : 'удалена'}</code>
                      </td>
                      <td style={{ padding: '8px' }}>{ch.attempts}</td>
                      <td style={{ padding: '8px', color: ch.status === 'success' ? '#22c55e' : '#ef4444' }}>
                        {ch.status}{ch.error_text ? `: ${ch.error_text}` : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {hasPerm('manage_roles') && (
            <div className="glass-card" style={{ padding: '18px' }}>
              <h3 style={{ marginTop: 0 }}>Журнал аудита действий пользователей (UserAuditLog)</h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--border-subtle)', textAlign: 'left', color: 'var(--text-muted)' }}>
                      <th style={{ padding: '8px' }}>Время</th>
                      <th style={{ padding: '8px' }}>Пользователь (IP)</th>
                      <th style={{ padding: '8px' }}>Действие</th>
                      <th style={{ padding: '8px' }}>Целевой объект</th>
                      <th style={{ padding: '8px' }}>Доступ</th>
                      <th style={{ padding: '8px' }}>Подробности</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logsData.audit_logs.length === 0 ? (
                      <tr><td colSpan={6} className="text-muted" style={{ padding: '20px', textAlign: 'center' }}>Событий аудита пока нет.</td></tr>
                    ) : logsData.audit_logs.map(au => (
                      <tr key={au.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                        <td style={{ padding: '8px' }}>{au.created_at ? new Date(au.created_at).toLocaleString('ru-RU') : '—'}</td>
                        <td style={{ padding: '8px' }}>{au.username} <span className="text-muted">({au.ip_address})</span></td>
                        <td style={{ padding: '8px' }}>{au.action_type}</td>
                        <td style={{ padding: '8px' }}><code>{au.target_object}</code></td>
                        <td style={{ padding: '8px', fontWeight: 600, color: au.is_allowed ? '#22c55e' : '#ef4444' }}>
                          {au.is_allowed ? 'Разрешено' : '403 Отказ'}
                        </td>
                        <td style={{ padding: '8px' }}>{au.details}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* РАЗДЕЛ 5: Управление ролевыми группами (Таблица 8 курсовой работы) */}
      {subTab === 'roles' && hasPerm('manage_roles') && (
        <div className="glass-card" style={{ padding: '18px' }}>
          <h3 style={{ marginTop: 0 }}>Назначение ролевых групп DNS пользователям</h3>
          <p className="text-muted" style={{ fontSize: '0.85rem', marginBottom: '14px' }}>
            Четыре ролевые группы матрицы доступа: «Наблюдатели DNS» (просмотр), «Редакторы DNS» (записи и ручная сверка), «Операторы автоматизации» (расписание) и «Администраторы DNS» (токены провайдеров и аудит безопасности).
          </p>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.86rem' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-subtle)', textAlign: 'left', color: 'var(--text-muted)' }}>
                <th style={{ padding: '8px' }}>Пользователь</th>
                {(meta?.all_groups || []).map(grp => (
                  <th key={grp} style={{ padding: '8px' }}>{grp}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {roleBindings.map(rb => (
                <tr key={rb.user_id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                  <td style={{ padding: '10px 8px', fontWeight: 600 }}>
                    {rb.username} <span className="text-muted">({rb.panel_role})</span>
                  </td>
                  {(meta?.all_groups || []).map(grp => (
                    <td key={grp} style={{ padding: '10px 8px' }}>
                      <input
                        type="checkbox"
                        checked={rb.groups.includes(grp)}
                        onChange={() => handleToggleUserGroup(rb, grp)}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Модальное окно создания/редактирования DNS-записи с динамическим переключением полей MX/SRV */}
      {showRecordModal && selectedZone && (
        <Portal>
          <div className="modal-overlay" onClick={() => setShowRecordModal(false)}>
            <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '520px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                <h3 style={{ margin: 0 }}>
                  {editingRecordId ? 'Редактировать DNS-запись' : 'Новая DNS-запись'} ({selectedZone.name})
                </h3>
                <button className="btn-icon" onClick={() => setShowRecordModal(false)}><X size={18} /></button>
              </div>

              <form onSubmit={handleSaveRecord} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr', gap: '10px' }}>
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
                      value={recordForm.subdomain}
                      onChange={e => setRecordForm({ ...recordForm, subdomain: e.target.value })}
                      placeholder="@ или app или _sip._tcp"
                    />
                    {fieldErrors.subdomain && (
                      <div style={{ color: '#ef4444', fontSize: '0.78rem', marginTop: '4px' }}>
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
                    <div style={{ color: '#ef4444', fontSize: '0.78rem', marginTop: '4px' }}>
                      {fieldErrors.value.join('; ')}
                    </div>
                  )}
                </div>

                <div className="input-group" style={{ marginBottom: 0 }}>
                  <label className="input-label">TTL (60..86400 сек)</label>
                  <input
                    type="number"
                    className="form-control"
                    value={recordForm.ttl}
                    onChange={e => setRecordForm({ ...recordForm, ttl: e.target.value })}
                  />
                  {fieldErrors.ttl && (
                    <div style={{ color: '#ef4444', fontSize: '0.78rem', marginTop: '4px' }}>
                      {fieldErrors.ttl.join('; ')}
                    </div>
                  )}
                </div>

                {/* Интерактивное переключение дополнительных полей для MX и SRV */}
                {(recordForm.record_type === 'MX' || recordForm.record_type === 'SRV') && (
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: recordForm.record_type === 'SRV' ? '1fr 1fr 1fr' : '1fr',
                    gap: '10px',
                  }}>
                    <div className="input-group" style={{ marginBottom: 0 }}>
                      <label className="input-label">Приоритет (0..65535)</label>
                      <input
                        type="number"
                        className="form-control"
                        value={recordForm.priority}
                        onChange={e => setRecordForm({ ...recordForm, priority: e.target.value })}
                      />
                      {fieldErrors.priority && (
                        <div style={{ color: '#ef4444', fontSize: '0.78rem', marginTop: '4px' }}>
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
                            value={recordForm.weight}
                            onChange={e => setRecordForm({ ...recordForm, weight: e.target.value })}
                          />
                          {fieldErrors.weight && (
                            <div style={{ color: '#ef4444', fontSize: '0.78rem', marginTop: '4px' }}>
                              {fieldErrors.weight.join('; ')}
                            </div>
                          )}
                        </div>
                        <div className="input-group" style={{ marginBottom: 0 }}>
                          <label className="input-label">Порт (1..65535)</label>
                          <input
                            type="number"
                            className="form-control"
                            value={recordForm.port}
                            onChange={e => setRecordForm({ ...recordForm, port: e.target.value })}
                          />
                          {fieldErrors.port && (
                            <div style={{ color: '#ef4444', fontSize: '0.78rem', marginTop: '4px' }}>
                              {fieldErrors.port.join('; ')}
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '8px' }}>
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
            <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '440px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                <h3 style={{ margin: 0 }}>Добавить DNS-зону</h3>
                <button className="btn-icon" onClick={() => setShowZoneModal(false)}><X size={18} /></button>
              </div>
              <form onSubmit={handleCreateZone} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div className="input-group" style={{ marginBottom: 0 }}>
                  <label className="input-label">Имя доменной зоны</label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="example.ru"
                    value={zoneForm.name}
                    onChange={e => setZoneForm({ ...zoneForm, name: e.target.value })}
                    required
                  />
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.88rem' }}>
                  <input
                    type="checkbox"
                    checked={zoneForm.auto_sync}
                    onChange={e => setZoneForm({ ...zoneForm, auto_sync: e.target.checked })}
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
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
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
            <div className="slide-over-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '460px' }}>
              <div className="slide-over-header">
                <h2>Лента оповещений DNS</h2>
                <button className="btn-icon" onClick={() => setShowBellDrawer(false)}><X size={20} /></button>
              </div>
              <div className="slide-over-body" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {notifications.length > 0 && (
                  <button
                    className="btn btn-secondary"
                    onClick={async () => {
                      await fetch('/api/dns-zones/notifications/read-all', { method: 'POST', headers: authHeaders() });
                      await loadCore();
                    }}
                  >
                    Отметить все как прочитанные
                  </button>
                )}
                {notifications.length === 0 ? (
                  <p className="text-muted">Новых уведомлений о сбоях синхронизации нет.</p>
                ) : notifications.map(n => (
                  <div
                    key={n.id}
                    className="glass-card"
                    style={{
                      padding: '12px',
                      borderLeft: `3px solid ${n.severity === 'critical' ? '#ef4444' : '#f59e0b'}`,
                      opacity: n.is_read ? 0.72 : 1,
                    }}
                  >
                    <div style={{ fontWeight: 700, fontSize: '0.88rem', marginBottom: '4px' }}>{n.title}</div>
                    <div className="text-muted" style={{ fontSize: '0.8rem', marginBottom: '8px' }}>{n.message}</div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.76rem' }}>
                      <span>Попыток: {n.attempts} · HTTP: {n.http_status || '—'}</span>
                      <button className="btn btn-secondary" style={{ padding: '4px 9px', fontSize: '0.75rem' }} onClick={() => handleInspectSyncFailure(n)}>
                        Открыть отчёт
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </Portal>
      )}
    </div>
  );
}
