import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Server,
  Layers,
  HardDrive,
  Globe,
  Terminal,
  Activity,
  RefreshCw,
  Download,
  Search,
  Key,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Check,
  X,
  Monitor,
  ExternalLink,
  Clock,
} from 'lucide-react';
import Portal from './Portal';
import CustomSelect from './CustomSelect';
import OperationProgressBar from './OperationProgressBar';
import ArchitectureSchemaDiagram, {
  SingleNodeSchematicCard,
  NodeServicesHealthSection,
} from './ArchitectureSchemaDiagram';

const OS_BADGE_META = {
  windows: { label: 'Windows / Hyper-V', color: '#0284c7', bg: 'rgba(2, 132, 199, 0.12)' },
  debian: { label: 'Ubuntu / Debian', color: '#ea580c', bg: 'rgba(234, 88, 12, 0.12)' },
  ubuntu: { label: 'Ubuntu Linux', color: '#ea580c', bg: 'rgba(234, 88, 12, 0.12)' },
  rhel: { label: 'RHEL / Alma / Rocky', color: '#dc2626', bg: 'rgba(220, 38, 38, 0.12)' },
  suse: { label: 'openSUSE', color: '#16a34a', bg: 'rgba(22, 163, 74, 0.12)' },
  arch: { label: 'Arch Linux', color: '#0ea5e9', bg: 'rgba(14, 165, 233, 0.12)' },
  alpine: { label: 'Alpine Linux', color: '#2563eb', bg: 'rgba(37, 99, 235, 0.12)' },
  proxmox: { label: 'Proxmox VE', color: '#ea580c', bg: 'rgba(234, 88, 12, 0.14)' },
  truenas: { label: 'TrueNAS / ZFS', color: '#0891b2', bg: 'rgba(8, 145, 178, 0.12)' },
  macos: { label: 'macOS', color: '#6366f1', bg: 'rgba(99, 102, 241, 0.12)' },
  darwin: { label: 'macOS', color: '#6366f1', bg: 'rgba(99, 102, 241, 0.12)' },
  linux: { label: 'Linux', color: '#10b981', bg: 'rgba(16, 185, 129, 0.12)' },
};

const COLLECTOR_LABELS = {
  'ssh-windows': 'SSH · PowerShell',
  'winrm-ntlm': 'WinRM · Windows',
  'winrm-windows': 'WinRM · PowerShell',
  'ssh-linux': 'SSH · Linux',
  'push-agent': 'Живой агент-скрипт',
  'kubevirt-spec': 'Параметры ВМ (без опроса внутри)',
  unprobed: 'Ожидает опроса',
  error: 'Ошибка подключения',
};

function formatDateTime(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch (_) {
    return iso;
  }
}

function getOsBadge(node) {
  const fam = (node?.os_family || node?.os_type || 'linux').toLowerCase();
  const osType = (node?.os_type || '').toLowerCase();
  const snapOs = node?.guest_snapshot?.os_info?.os_name;
  const base = OS_BADGE_META[osType] || OS_BADGE_META[fam] || OS_BADGE_META.linux;
  return {
    ...base,
    title: snapOs || base.label,
  };
}

function StatusBadge({ status }) {
  const s = String(status || '').toLowerCase();
  const isUp = s === 'running' || s === 'online' || s === 'up' || s === 'ok';
  const isWarn = s === 'starting' || s === 'provisioning' || s === 'importing' || s === 'partial' || s === 'saved';
  if (isUp) return <span className="badge badge-success">Работает</span>;
  if (isWarn) return <span className="badge badge-warning">{status}</span>;
  return <span className="badge">{status || 'Остановлен'}</span>;
}

const DataExplorerPanel = ({ onOpenVMDetail, onOpenExternalAgents }) => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [collecting, setCollecting] = useState(false);
  const [collectingNodeKey, setCollectingNodeKey] = useState(null);
  const [error, setError] = useState('');

  // Простые и понятные вкладки без нагромождения
  const [viewMode, setViewMode] = useState('schema'); // 'schema' | 'services' | 'table'
  const [scopeFilter, setScopeFilter] = useState('all'); // 'all' | 'vms' | 'external' | 'issues'
  const [searchQuery, setSearchQuery] = useState('');

  // Живой таймер автообновления
  const [pollIntervalSec, setPollIntervalSec] = useState(30); // 15 | 30 | 60 | 0
  const [countdownSec, setCountdownSec] = useState(30);
  const [lastSyncAt, setLastSyncAt] = useState(null);

  // Боковое окно детального просмотра одного узла
  const [selectedNodeKey, setSelectedNodeKey] = useState(null);
  const [inspectorTab, setInspectorTab] = useState('overview'); // 'overview' | 'services' | 'storage_net' | 'access'
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  // Форма доступа к гостевой ОС (SSH / WinRM)
  const [credProtocol, setCredProtocol] = useState('auto');
  const [credUsername, setCredUsername] = useState('Administrator');
  const [credPassword, setCredPassword] = useState('');
  const [credPort, setCredPort] = useState('');
  const [credHostOverride, setCredHostOverride] = useState('');
  const [credSaving, setCredSaving] = useState(false);
  const [credMessage, setCredMessage] = useState(null);

  const autoScannedRef = useRef(false);

  const authHeaders = () => ({
    Authorization: `Bearer ${localStorage.getItem('aegis_admin_token') || ''}`,
    'Content-Type': 'application/json',
  });

  const fetchOverview = async () => {
    try {
      const resp = await fetch('/api/data-explorer', { headers: authHeaders() });
      if (!resp.ok) {
        const errObj = await resp.json().catch(() => ({}));
        throw new Error(errObj.detail || 'Не удалось загрузить данные');
      }
      const json = await resp.json();
      setData(json);
      if (typeof json.agent_default_interval === 'number') {
        setPollIntervalSec(json.agent_default_interval);
      }
      setLastSyncAt(new Date());
      setError('');
      return json;
    } catch (err) {
      setError(err.message || 'Ошибка загрузки раздела «Данные»');
      return null;
    } finally {
      setLoading(false);
    }
  };

  const runLiveCollect = async (nodeKey = null, silent = false) => {
    if (nodeKey) {
      setCollectingNodeKey(nodeKey);
    } else {
      setCollecting(true);
    }
    try {
      const resp = await fetch('/api/data-explorer/collect', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ node_key: nodeKey, silent }),
      });
      if (!resp.ok) {
        const errObj = await resp.json().catch(() => ({}));
        throw new Error(errObj.detail || 'Ошибка опроса узла');
      }
      const json = await resp.json();
      setData(json);
      if (typeof json.agent_default_interval === 'number') {
        setPollIntervalSec(json.agent_default_interval);
      }
      setLastSyncAt(new Date());
      setCountdownSec(pollIntervalSec || 30);
      setError('');
      // Подхватываем свежий ответ от внешних агент-скриптов через 3 секунды
      setTimeout(() => fetchOverview(), 3000);
    } catch (err) {
      if (!silent) {
        setError(err.message || 'Не удалось выполнить опрос');
      }
    } finally {
      setCollecting(false);
      setCollectingNodeKey(null);
    }
  };

  useEffect(() => {
    let cancelled = false;
    fetchOverview().then((initial) => {
      if (cancelled || !initial || autoScannedRef.current) return;
      const hasUnprobedOnline = (initial.nodes || []).some(
        (n) => (n.status === 'Running' || n.status === 'Online') && n.collect_status === 'unprobed'
      );
      if (hasUnprobedOnline) {
        autoScannedRef.current = true;
        runLiveCollect(null, true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setCountdownSec(pollIntervalSec || 0);
  }, [pollIntervalSec]);

  useEffect(() => {
    if (pollIntervalSec <= 0) return undefined;
    const t = setInterval(() => {
      setCountdownSec((prev) => {
        if (prev <= 1) {
          fetchOverview();
          return pollIntervalSec;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [pollIntervalSec]);

  const selectedNode = useMemo(() => {
    if (!data || !selectedNodeKey) return null;
    return (data.nodes || []).find((n) => n.node_key === selectedNodeKey) || null;
  }, [data, selectedNodeKey]);

  const openInspector = (node, initialTab = 'overview') => {
    setSelectedNodeKey(node.node_key);
    setInspectorTab(initialTab);
    setCredMessage(null);
    const isWin = (node.os_family || node.os_type) === 'windows';
    setCredProtocol('auto');
    setCredUsername(isWin ? 'Administrator' : node.ssh_username || 'root');
    setCredPassword('');
    setCredPort('');
    setCredHostOverride('');
  };

  const handleSaveCredentials = async (e) => {
    e.preventDefault();
    if (!selectedNode) return;
    setCredSaving(true);
    setCredMessage(null);
    try {
      const payload = {
        node_key: selectedNode.node_key,
        protocol: credProtocol,
        username: credUsername.trim() || 'Administrator',
        password: credPassword,
        port: credPort ? parseInt(credPort, 10) : null,
        host_override: credHostOverride.trim() || null,
        collect_now: true,
      };
      const resp = await fetch('/api/data-explorer/credentials', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(payload),
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(json.detail || 'Не удалось сохранить доступ');
      }
      if (json.overview) {
        setData(json.overview);
      }
      setCredPassword('');
      const updatedNode = json.node;
      if (updatedNode?.collect_status === 'ok') {
        setCredMessage({
          type: 'success',
          text: `Подключение выполнено (${COLLECTOR_LABELS[updatedNode.collector_method] || updatedNode.collector_method}). Данные обновлены.`,
        });
      } else {
        setCredMessage({
          type: 'warning',
          text: updatedNode?.collect_error || 'Реквизиты сохранены, но опрос вернул предупреждение.',
        });
      }
    } catch (err) {
      setCredMessage({ type: 'error', text: err.message });
    } finally {
      setCredSaving(false);
    }
  };

  const handleResetCredentials = async () => {
    if (!selectedNode) return;
    setCredSaving(true);
    setCredMessage(null);
    try {
      const resp = await fetch(`/api/data-explorer/credentials/${encodeURIComponent(selectedNode.node_key)}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      if (!resp.ok) {
        const errObj = await resp.json().catch(() => ({}));
        throw new Error(errObj.detail || 'Не удалось сбросить реквизиты');
      }
      await fetchOverview();
      setCredMessage({ type: 'success', text: 'Индивидуальные реквизиты удалены, возвращён стандартный профиль ВМ.' });
    } catch (err) {
      setCredMessage({ type: 'error', text: err.message });
    } finally {
      setCredSaving(false);
    }
  };

  const handleExportJson = () => {
    if (!data) return;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `infrastructure-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const copySnippet = () => {
    if (!data?.windows_openssh_snippet) return;
    navigator.clipboard?.writeText(data.windows_openssh_snippet);
    setCopiedSnippet(true);
    setTimeout(() => setCopiedSnippet(false), 2200);
  };

  const filteredNodes = useMemo(() => {
    const list = data?.nodes || [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter((node) => {
      if (scopeFilter === 'vms' && node.source !== 'kubevirt') return false;
      if (scopeFilter === 'external' && node.source !== 'external' && node.source !== 'agent') return false;
      if (scopeFilter === 'issues' && !((node.issues_count || 0) > 0 || (node.services_summary?.failed || 0) > 0)) {
        return false;
      }

      if (!q) return true;
      const snap = node.guest_snapshot || {};
      const hay = [
        node.name,
        node.primary_ip,
        node.cluster_name,
        node.cluster_ip,
        node.os_type,
        snap.os_info?.os_name,
        ...((snap.roles || []).map((r) => `${r.name} ${r.display_name}`)),
        ...((snap.services || []).map((s) => `${s.name} ${s.display_name || ''}`)),
        ...((snap.docker_containers || []).map((c) => `${c.name} ${c.image}`)),
        ...((snap.listening_ports || []).map((p) => `${p.port} ${p.process}`)),
        ...((node.bound_domains || []).map((d) => d.domain)),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      return hay.includes(q);
    });
  }, [data, scopeFilter, searchQuery]);

  const filteredClusters = useMemo(() => {
    const clusters = data?.clusters || [];
    if (!searchQuery.trim() && scopeFilter === 'all') return clusters;
    const visibleKeys = new Set(filteredNodes.map((n) => n.node_key));
    return clusters.filter((c) => (c.nodes || []).some((cn) => visibleKeys.has(cn.node_key)));
  }, [data, filteredNodes, scopeFilter, searchQuery]);

  if (loading && !data) {
    return (
      <div className="panel-container">
        <div className="panel-loading">
          <div className="spinner spinner-lg" />
        </div>
      </div>
    );
  }

  const summary = data?.summary || {};
  const host = data?.host || {};
  const totalIssues = Number(summary.total_issues || 0);
  const failedSvcs = Number(summary.failed_services || 0);

  return (
    <div className="panel-container" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* ШАПКА С КОМПАКТНЫМ ТАЙМЕРОМ И КНОПКОЙ ОПРОСА */}
      <div className="panel-header" style={{ flexWrap: 'wrap', gap: '14px' }}>
        <div>
          <p className="panel-subtitle" style={{ fontSize: '0.92rem' }}>
            Наглядная карта ваших серверов, виртуальных машин, запущенных внутри сервисов и диагностики ошибок
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
          {/* Компактный таймер обновления */}
          <div className="explorer-timer-pill">
            <Clock size={16} style={{ color: 'var(--accent-primary)' }} />
            <span style={{ fontWeight: 600, color: 'var(--text-heading)' }}>
              {pollIntervalSec > 0 ? `${countdownSec}с` : 'Пауза'}
            </span>
            <div style={{ display: 'inline-flex', gap: '4px', marginLeft: '2px' }}>
              {[
                { v: 15, l: '15с' },
                { v: 30, l: '30с' },
                { v: 60, l: '60с' },
                { v: 0, l: 'Выкл' },
              ].map((opt) => (
                <button
                  key={opt.v}
                  type="button"
                  onClick={() => {
                    setPollIntervalSec(opt.v);
                    fetch('/api/data-explorer/agent/interval', {
                      method: 'POST',
                      headers: authHeaders(),
                      body: JSON.stringify({ node_key: null, interval_seconds: opt.v }),
                    })
                      .then((r) => (r.ok ? r.json() : null))
                      .then((res) => {
                        if (res?.overview) setData(res.overview);
                      })
                      .catch(() => {});
                  }}
                  style={{
                    padding: '3px 8px',
                    borderRadius: 'var(--radius-sm)',
                    border: 'none',
                    cursor: 'pointer',
                    fontSize: '0.78rem',
                    fontWeight: 600,
                    background: pollIntervalSec === opt.v ? 'var(--accent-primary)' : 'var(--bg-surface-hover)',
                    color: pollIntervalSec === opt.v ? '#fff' : 'var(--text-secondary)',
                  }}
                >
                  {opt.l}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            className="btn btn-primary"
            onClick={() => runLiveCollect(null, false)}
            disabled={collecting}
          >
            <RefreshCw size={16} className={collecting ? 'spin' : ''} />
            {collecting ? 'Опрос...' : 'Обновить все данные'}
          </button>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleExportJson}
            disabled={!data}
            title="Скачать полный отчёт в формате JSON"
          >
            <Download size={16} /> JSON
          </button>
        </div>
      </div>

      {collecting && (
        <OperationProgressBar
          active
          label="Опрашиваем виртуальные машины и подключённые серверы..."
          sublabel="Собираем состояние служб, контейнеров, дисков, сети и проверяем ошибки"
        />
      )}

      {error && <div className="alert alert-danger">{error}</div>}

      {/* 4 КРУПНЫЕ И ПОНЯТНЫЕ КАРТОЧКИ СВОДКИ */}
      <div className="explorer-kpi-grid">
        <div className="explorer-kpi-card">
          <div className="explorer-kpi-label">
            <span>{host.is_cluster ? `Кластер (${(host.k8s_nodes || []).length} ноды)` : 'Главный сервер'}</span>
            <Server size={18} style={{ color: 'var(--accent-primary)' }} />
          </div>
          <div className="explorer-kpi-value" style={{ fontSize: '1.28rem' }}>
            {host.is_cluster
              ? (host.k8s_nodes || []).map((n) => n.name).join(' + ')
              : (host.hostname || 'hosting')}
          </div>
          <div className="explorer-kpi-sub">
            {host.cpu_cores || 1} ядер CPU · {host.ram_used_gb || 0}/{host.ram_total_gb || 0} ГБ ОЗУ · {host.disk_total_gb || 0} ГБ SSD
          </div>
        </div>

        <div className="explorer-kpi-card">
          <div className="explorer-kpi-label">
            <span>Виртуалки и серверы</span>
            <Monitor size={18} style={{ color: '#0284c7' }} />
          </div>
          <div className="explorer-kpi-value">{summary.total_nodes ?? 0}</div>
          <div className="explorer-kpi-sub">
            Включено: <strong>{summary.running_nodes ?? 0}</strong> · Кластеров: <strong>{summary.total_clusters ?? 0}</strong>
          </div>
        </div>

        <div className="explorer-kpi-card">
          <div className="explorer-kpi-label">
            <span>Внутренние сервисы</span>
            <Activity size={18} style={{ color: 'var(--status-success)' }} />
          </div>
          <div className="explorer-kpi-value">{summary.total_services ?? 0}</div>
          <div className="explorer-kpi-sub">
            Контейнеров и вложенных ВМ: <strong>{(summary.nested_containers ?? 0) + (summary.nested_hyperv_vms ?? 0)}</strong>
          </div>
        </div>

        <div className="explorer-kpi-card">
          <div className="explorer-kpi-label">
            <span>Состояние систем</span>
            {totalIssues > 0 || failedSvcs > 0 ? (
              <AlertTriangle size={18} style={{ color: 'var(--status-danger)' }} />
            ) : (
              <CheckCircle2 size={18} style={{ color: 'var(--status-success)' }} />
            )}
          </div>
          <div
            className="explorer-kpi-value"
            style={{ color: totalIssues > 0 || failedSvcs > 0 ? 'var(--status-danger)' : 'var(--status-success)' }}
          >
            {totalIssues > 0
              ? `${totalIssues} ${
                  totalIssues % 10 === 1 && totalIssues % 100 !== 11
                    ? 'проблема'
                    : totalIssues % 10 >= 2 && totalIssues % 10 <= 4 && (totalIssues % 100 < 10 || totalIssues % 100 >= 20)
                    ? 'проблемы'
                    : 'проблем'
                }`
              : 'Всё в норме'}
          </div>
          <div className="explorer-kpi-sub">
            {failedSvcs > 0 ? `Сбоев служб: ${failedSvcs}` : 'Сбоев служб не обнаружено'}
            {lastSyncAt ? ` · ${lastSyncAt.toLocaleTimeString('ru-RU')}` : ''}
          </div>
        </div>
      </div>

      {/* ЕДИНАЯ ЧИСТАЯ ПАНЕЛЬ ВКЛАДОК + ФИЛЬТР + ПОИСК */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
          <div className="explorer-seg-tabs">
            <button
              type="button"
              className={`explorer-seg-tab ${viewMode === 'schema' ? 'active' : ''}`}
              onClick={() => setViewMode('schema')}
            >
              <Layers size={16} /> Обзор и схема
            </button>
            <button
              type="button"
              className={`explorer-seg-tab ${viewMode === 'services' ? 'active' : ''}`}
              onClick={() => setViewMode('services')}
            >
              <Activity size={16} /> Сервисы внутри
              {failedSvcs > 0 && <span className="explorer-seg-count danger">{failedSvcs}</span>}
            </button>
            <button
              type="button"
              className={`explorer-seg-tab ${viewMode === 'table' ? 'active' : ''}`}
              onClick={() => setViewMode('table')}
            >
              Список <span className="explorer-seg-count">{filteredNodes.length}</span>
            </button>
          </div>

          {/* Простой фильтр источника */}
          <div className="explorer-seg-tabs">
            {[
              { id: 'all', label: 'Все' },
              { id: 'vms', label: 'Виртуалки' },
              { id: 'external', label: 'Внешние серверы' },
              { id: 'issues', label: 'С проблемами' },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                className={`explorer-seg-tab ${scopeFilter === f.id ? 'active' : ''}`}
                style={{ padding: '7px 12px', fontSize: '0.84rem' }}
                onClick={() => setScopeFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px', flex: '1 1 280px', justifyContent: 'flex-end' }}>
          <div style={{ position: 'relative', minWidth: '240px', maxWidth: '360px', flex: '1 1 240px' }}>
            <Search
              size={16}
              style={{
                position: 'absolute',
                left: '12px',
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--text-muted)',
                pointerEvents: 'none',
              }}
            />
            <input
              type="text"
              className="form-control"
              style={{ paddingLeft: '38px', height: '40px', fontSize: '0.9rem' }}
              placeholder="Поиск сервера, сервиса, IP или порта..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          {onOpenExternalAgents && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onOpenExternalAgents}
            >
              <Terminal size={16} /> Внешний сервер
            </button>
          )}
        </div>
      </div>

      {/* РЕЖИМ 1: НАГЛЯДНАЯ СХЕМА И КАРТОЧКИ ВСЕХ МАШИН */}
      {viewMode === 'schema' && (
        <ArchitectureSchemaDiagram
          host={host}
          clusters={filteredClusters}
          nodes={filteredNodes}
          onSelectNode={(n) => openInspector(n, 'overview')}
          onProbeNode={(nk) => runLiveCollect(nk, false)}
          collectingNodeKey={collectingNodeKey}
        />
      )}

      {/* РЕЖИМ 2: ВСЕ СЕРВИСЫ ВНУТРИ КАЖДОЙ МАШИНЫ И ИХ ОШИБКИ */}
      {viewMode === 'services' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          {filteredNodes.length === 0 ? (
            <div className="glass-card" style={{ padding: '44px 20px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.95rem' }}>
              По выбранному фильтру серверов не найдено.
            </div>
          ) : (
            filteredNodes.map((node) => {
              const badge = getOsBadge(node);
              return (
                <div key={`svc-${node.node_key}`} className="explorer-node-card">
                  <div className="explorer-node-header">
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
                      <strong style={{ fontSize: '1.08rem', color: 'var(--text-heading)' }}>{node.name}</strong>
                      <span
                        style={{
                          fontSize: '0.8rem',
                          fontWeight: 700,
                          padding: '3px 10px',
                          borderRadius: 'var(--radius-sm)',
                          background: badge.bg,
                          color: badge.color,
                        }}
                      >
                        {badge.title}
                      </span>
                      <StatusBadge status={node.status} />
                      {node.primary_ip && (
                        <code style={{ fontSize: '0.84rem', fontFamily: 'var(--font-mono)' }}>{node.primary_ip}</code>
                      )}
                    </div>

                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={collectingNodeKey === node.node_key || collecting}
                        onClick={() => runLiveCollect(node.node_key)}
                      >
                        <RefreshCw size={14} className={collectingNodeKey === node.node_key ? 'spin' : ''} />
                        Обновить
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => openInspector(node, 'overview')}
                      >
                        Открыть подробно
                      </button>
                    </div>
                  </div>

                  <div className="explorer-node-body">
                    <NodeServicesHealthSection
                      node={node}
                      onRequestProbe={(nk) => runLiveCollect(nk, false)}
                    />
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* РЕЖИМ 3: ЧИСТАЯ И ЧИТАЕМАЯ ТАБЛИЦА */}
      {viewMode === 'table' && (
        <div className="glass-card" style={{ padding: 0, overflowX: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>Имя сервера / ВМ</th>
                <th>Система</th>
                <th>IP-адрес</th>
                <th>Ресурсы</th>
                <th>Сервисы и ошибки</th>
                <th style={{ textAlign: 'right' }}>Действия</th>
              </tr>
            </thead>
            <tbody>
              {filteredNodes.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ padding: '36px', textAlign: 'center', color: 'var(--text-muted)' }}>
                    Узлы не найдены.
                  </td>
                </tr>
              ) : (
                filteredNodes.map((node) => {
                  const badge = getOsBadge(node);
                  const svcSum = node.services_summary || {};
                  const issuesCnt = node.issues_count || 0;
                  return (
                    <tr key={node.node_key}>
                      <td>
                        <div style={{ fontWeight: 700, fontSize: '0.94rem', color: 'var(--text-heading)' }}>{node.name}</div>
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                          {node.cluster_name ? `Кластер: ${node.cluster_name}` : (node.source === 'kubevirt' ? 'Виртуальная машина' : 'Внешний сервер')}
                        </div>
                      </td>
                      <td>
                        <span
                          style={{
                            fontSize: '0.8rem',
                            fontWeight: 600,
                            padding: '3px 9px',
                            borderRadius: 'var(--radius-sm)',
                            background: badge.bg,
                            color: badge.color,
                          }}
                        >
                          {badge.title}
                        </span>
                      </td>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.88rem' }}>
                        {node.primary_ip || node.cluster_ip || '—'}
                      </td>
                      <td style={{ fontSize: '0.86rem' }}>
                        {node.cpu_cores || '—'} CPU · {node.memory_gb || '—'} ГБ ОЗУ
                      </td>
                      <td>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                          {issuesCnt > 0 ? (
                            <span className="badge badge-danger">Проблем: {issuesCnt}</span>
                          ) : node.guest_snapshot ? (
                            <span className="badge badge-success">Исправен</span>
                          ) : (
                            <span className="badge">Не опрошен</span>
                          )}
                          {svcSum.total > 0 && (
                            <span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                              Служб: {svcSum.running}/{svcSum.total}
                            </span>
                          )}
                        </div>
                      </td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', gap: '8px' }}>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => runLiveCollect(node.node_key)}
                            disabled={collectingNodeKey === node.node_key}
                          >
                            <RefreshCw size={14} className={collectingNodeKey === node.node_key ? 'spin' : ''} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => openInspector(node, 'overview')}
                          >
                            Открыть
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ==================== БОКОВОЕ ОКНО ДЕТАЛЬНОГО ПРОСМОТРА УЗЛА ==================== */}
      {selectedNode && (
        <Portal>
          <div className="slide-over-overlay" onClick={() => setSelectedNodeKey(null)}>
            <div
              className="slide-over-content"
              style={{ maxWidth: '840px', width: '100%' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="slide-over-header">
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
                    <h2 style={{ margin: 0, fontSize: '1.2rem' }}>{selectedNode.name}</h2>
                    <StatusBadge status={selectedNode.status} />
                  </div>
                  <div style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
                    {getOsBadge(selectedNode).title} · {COLLECTOR_LABELS[selectedNode.collector_method] || selectedNode.collector_method}
                    {selectedNode.collected_at ? ` · Обновлено ${formatDateTime(selectedNode.collected_at)}` : ''}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                  {selectedNode.source === 'kubevirt' && onOpenVMDetail && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        const vmNm = selectedNode.name;
                        setSelectedNodeKey(null);
                        onOpenVMDetail(vmNm);
                      }}
                    >
                      <ExternalLink size={14} /> Управление ВМ
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-close"
                    onClick={() => setSelectedNodeKey(null)}
                    aria-label="Закрыть"
                  >
                    <X size={20} />
                  </button>
                </div>
              </div>

              <div className="slide-over-body" style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
                {/* Всего 4 чистые и крупные вкладки вместо 7 мелких кнопок */}
                <div className="explorer-seg-tabs" style={{ width: 'fit-content' }}>
                  <button
                    type="button"
                    className={`explorer-seg-tab ${inspectorTab === 'overview' ? 'active' : ''}`}
                    onClick={() => setInspectorTab('overview')}
                  >
                    Обзор и ошибки
                    {(selectedNode.issues_count || 0) > 0 && (
                      <span className="explorer-seg-count danger">{selectedNode.issues_count}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    className={`explorer-seg-tab ${inspectorTab === 'services' ? 'active' : ''}`}
                    onClick={() => setInspectorTab('services')}
                  >
                    Сервисы и процессы
                  </button>
                  <button
                    type="button"
                    className={`explorer-seg-tab ${inspectorTab === 'storage_net' ? 'active' : ''}`}
                    onClick={() => setInspectorTab('storage_net')}
                  >
                    Диски и сеть
                  </button>
                  {selectedNode.source !== 'agent' && (
                    <button
                      type="button"
                      className={`explorer-seg-tab ${inspectorTab === 'access' ? 'active' : ''}`}
                      onClick={() => setInspectorTab('access')}
                    >
                      Доступ для опроса
                    </button>
                  )}
                </div>

                {/* ВКЛАДКА 1: ОБЗОР И ОШИБКИ */}
                {inspectorTab === 'overview' && (
                  <SingleNodeSchematicCard
                    node={selectedNode}
                    onProbeNode={(nk) => runLiveCollect(nk, false)}
                    probing={collectingNodeKey === selectedNode.node_key}
                    expanded
                  />
                )}

                {/* ВКЛАДКА 2: СЕРВИСЫ И ПРОЦЕССЫ */}
                {inspectorTab === 'services' && (
                  <NodeServicesHealthSection
                    node={selectedNode}
                    onRequestProbe={(nk) => runLiveCollect(nk, false)}
                  />
                )}

                {/* ВКЛАДКА 3: ДИСКИ И СЕТЬ */}
                {inspectorTab === 'storage_net' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
                    <div className="explorer-section-box">
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, fontSize: '0.96rem', color: 'var(--text-heading)' }}>
                        <HardDrive size={18} style={{ color: 'var(--accent-primary)' }} /> Диски и разделы файловой системы
                      </div>
                      {(selectedNode.guest_snapshot?.filesystems || []).length === 0 ? (
                        <div style={{ fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                          Разделы файловой системы ещё не опрошены. Выделенный объём диска: <strong>{selectedNode.disk_gb || '—'} ГБ</strong>.
                        </div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                          {selectedNode.guest_snapshot.filesystems.map((fs, fi) => (
                            <div
                              key={fi}
                              style={{
                                padding: '12px 14px',
                                background: 'var(--bg-surface)',
                                border: '1px solid var(--border-subtle)',
                                borderRadius: 'var(--radius-sm)',
                              }}
                            >
                              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px', fontSize: '0.88rem' }}>
                                <span>
                                  <strong>{fs.mount || fs.device}</strong>{' '}
                                  <span className="text-muted">({fs.fstype}{fs.label ? ` · ${fs.label}` : ''})</span>
                                </span>
                                <strong style={{ fontFamily: 'var(--font-mono)' }}>
                                  {fs.used_gb} / {fs.total_gb} ГБ ({fs.used_pct}%)
                                </strong>
                              </div>
                              <div className="progress-track" style={{ height: '7px' }}>
                                <div
                                  className="progress-fill primary"
                                  style={{
                                    width: `${Math.min(100, Math.max(2, fs.used_pct || 0))}%`,
                                    background: (fs.used_pct || 0) >= 85 ? 'var(--status-danger)' : undefined,
                                  }}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      {(selectedNode.attached_volumes || []).map((v) => (
                        <div key={v.id} style={{ fontSize: '0.88rem', color: 'var(--accent-primary)', fontWeight: 600 }}>
                          + Подключённый сетевой LVM-диск: {v.name} ({v.size_gb} ГБ)
                        </div>
                      ))}
                    </div>

                    <div className="explorer-section-box">
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, fontSize: '0.96rem', color: 'var(--text-heading)' }}>
                        <Globe size={18} style={{ color: 'var(--status-success)' }} /> Сетевые интерфейсы и открытые порты
                      </div>
                      {(selectedNode.guest_snapshot?.guest_interfaces || []).map((ifc, ii) => (
                        <div
                          key={ii}
                          style={{
                            padding: '10px 14px',
                            background: 'var(--bg-surface)',
                            border: '1px solid var(--border-subtle)',
                            borderRadius: 'var(--radius-sm)',
                            display: 'flex',
                            flexWrap: 'wrap',
                            gap: '10px',
                            alignItems: 'center',
                            fontSize: '0.86rem',
                          }}
                        >
                          <strong>{ifc.name}</strong>
                          {(ifc.ips || []).map((ip, ipi) => (
                            <code key={ipi} style={{ padding: '2px 8px', background: 'var(--accent-primary-light)', color: 'var(--accent-primary)', borderRadius: 'var(--radius-sm)', fontWeight: 700 }}>
                              {ip}
                            </code>
                          ))}
                          {(ifc.gateways || []).length > 0 && <span>Шлюз: <strong>{ifc.gateways.join(', ')}</strong></span>}
                          {(ifc.dns_servers || []).length > 0 && <span>DNS: <strong>{ifc.dns_servers.join(', ')}</strong></span>}
                          {ifc.mac && <span style={{ marginLeft: 'auto', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: '0.8rem' }}>{ifc.mac}</span>}
                        </div>
                      ))}

                      {(selectedNode.guest_snapshot?.listening_ports || []).length > 0 && (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '8px', marginTop: '4px' }}>
                          {selectedNode.guest_snapshot.listening_ports.map((p, pi) => (
                            <div
                              key={pi}
                              style={{
                                padding: '8px 12px',
                                background: 'var(--bg-surface)',
                                border: '1px solid var(--border-subtle)',
                                borderRadius: 'var(--radius-sm)',
                                display: 'flex',
                                justifyContent: 'space-between',
                                fontSize: '0.84rem',
                                fontFamily: 'var(--font-mono)',
                              }}
                            >
                              <span>{String(p.proto || 'tcp').toUpperCase()} :{p.port}</span>
                              <strong style={{ color: 'var(--accent-primary)' }}>{p.process || `PID ${p.pid}`}</strong>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* ВКЛАДКА 4: НАСТРОЙКА ДОСТУПА К ГОСТЕВОЙ ОС */}
                {inspectorTab === 'access' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    <div className="explorer-section-box" style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div style={{ maxWidth: '520px' }}>
                        <div style={{ fontWeight: 700, fontSize: '0.92rem', color: 'var(--text-heading)' }}>
                          Способ опроса: {COLLECTOR_LABELS[selectedNode.collector_method] || selectedNode.collector_method}
                        </div>
                        <div style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', marginTop: '3px' }}>
                          Для облачных Linux-образов доступ настраивается автоматически. Для Windows Server, Hyper-V и Proxmox укажите логин и пароль ниже.
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={collectingNodeKey === selectedNode.node_key}
                        onClick={() => runLiveCollect(selectedNode.node_key)}
                      >
                        <RefreshCw size={16} className={collectingNodeKey === selectedNode.node_key ? 'spin' : ''} />
                        Опросить сейчас
                      </button>
                    </div>

                    {credMessage && (
                      <div className={`alert ${credMessage.type === 'success' ? 'alert-success' : 'alert-danger'}`}>
                        {credMessage.text}
                      </div>
                    )}

                    <form onSubmit={handleSaveCredentials} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px' }}>
                        <div className="input-group" style={{ marginBottom: 0 }}>
                          <label className="input-label">Протокол подключения</label>
                          <CustomSelect
                            value={credProtocol}
                            onChange={(val) => setCredProtocol(val)}
                            options={[
                              { value: 'auto', label: 'Автоматически (SSH → WinRM)' },
                              { value: 'ssh', label: 'OpenSSH (:22)' },
                              { value: 'winrm', label: 'Windows WinRM (:5985 / :5986)' },
                            ]}
                          />
                        </div>

                        <div className="input-group" style={{ marginBottom: 0 }}>
                          <label className="input-label">Логин в гостевой ОС</label>
                          <input
                            type="text"
                            className="form-control"
                            value={credUsername}
                            onChange={(e) => setCredUsername(e.target.value)}
                            placeholder="Administrator или root"
                            required
                          />
                        </div>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px' }}>
                        <div className="input-group" style={{ marginBottom: 0 }}>
                          <label className="input-label">Пароль гостевой ОС</label>
                          <input
                            type="password"
                            className="form-control"
                            value={credPassword}
                            onChange={(e) => setCredPassword(e.target.value)}
                            placeholder={selectedNode.has_custom_credentials ? 'Оставьте пустым, чтобы не менять' : 'Введите пароль...'}
                          />
                        </div>

                        <div className="input-group" style={{ marginBottom: 0 }}>
                          <label className="input-label">Порт (необязательно)</label>
                          <input
                            type="number"
                            className="form-control"
                            value={credPort}
                            onChange={(e) => setCredPort(e.target.value)}
                            placeholder="Авто: 22 или 5985"
                          />
                        </div>
                      </div>

                      <div className="input-group" style={{ marginBottom: 0 }}>
                        <label className="input-label">Переопределить IP / хост (необязательно)</label>
                        <input
                          type="text"
                          className="form-control"
                          value={credHostOverride}
                          onChange={(e) => setCredHostOverride(e.target.value)}
                          placeholder={selectedNode.primary_ip || '172.20.0.10'}
                        />
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
                        <button type="submit" className="btn btn-primary" disabled={credSaving}>
                          <Key size={16} /> {credSaving ? 'Проверка и сбор...' : 'Сохранить и опросить'}
                        </button>
                        {selectedNode.has_custom_credentials && (
                          <button type="button" className="btn btn-secondary" onClick={handleResetCredentials} disabled={credSaving}>
                            Сбросить реквизиты
                          </button>
                        )}
                      </div>
                    </form>

                    {(selectedNode.os_family === 'windows' || selectedNode.os_type === 'windows') && data?.windows_openssh_snippet && (
                      <div
                        style={{
                          padding: '14px 16px',
                          background: 'var(--terminal-bg)',
                          color: 'var(--terminal-fg)',
                          borderRadius: 'var(--radius-md)',
                          fontSize: '0.82rem',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                          <strong style={{ color: '#38bdf8' }}>Быстрое включение OpenSSH внутри Windows (PowerShell):</strong>
                          <button type="button" className="btn btn-secondary btn-sm" onClick={copySnippet}>
                            {copiedSnippet ? <><Check size={14} /> Скопировано</> : <><Copy size={14} /> Копировать</>}
                          </button>
                        </div>
                        <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontFamily: 'var(--font-mono)', lineHeight: 1.45 }}>
                          {data.windows_openssh_snippet}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </Portal>
      )}
    </div>
  );
};

export default DataExplorerPanel;
