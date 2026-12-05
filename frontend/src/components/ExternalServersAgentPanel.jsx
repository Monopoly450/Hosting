import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Server,
  Terminal,
  Copy,
  Check,
  Download,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Trash2,
  Link2,
  Monitor,
  Key,
  Layers,
  Clock,
  Activity,
  HardDrive,
  Globe,
  Plus,
} from 'lucide-react';
import { SingleNodeSchematicCard, NodeServicesHealthSection } from './ArchitectureSchemaDiagram';

function formatAgo(sec) {
  if (sec === null || sec === undefined) return 'только что';
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  if (s < 5) return 'только что';
  if (s < 60) return `${s} сек назад`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} мин назад`;
  const h = Math.floor(m / 60);
  return `${h} ч ${m % 60} мин назад`;
}

const SCRIPT_MODES = [
  { id: 'loop30', label: 'Каждые 30 сек (рекомендуется)', loop: 30, service: 0 },
  { id: 'loop15', label: 'Каждые 15 сек', loop: 15, service: 0 },
  { id: 'loop60', label: 'Каждые 60 сек', loop: 60, service: 0 },
  { id: 'service', label: 'Фоновая автослужба (постоянно)', loop: 30, service: 1 },
  { id: 'once', label: 'Один раз', loop: 0, service: 0 },
];

const ExternalServersAgentPanel = ({ onOpenConnectSSH, onNavigateToDataExplorer }) => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Живой таймер автообновления экрана
  const [pollIntervalSec, setPollIntervalSec] = useState(15); // 15 | 30 | 60 | 0
  const [countdownSec, setCountdownSec] = useState(15);
  const [tickCounter, setTickCounter] = useState(0);

  // Настройки скрипта подключения
  const [scriptOs, setScriptOs] = useState('windows'); // 'windows' | 'linux'
  const [loopMode, setLoopMode] = useState('loop30');
  const [customLabel, setCustomLabel] = useState('');
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [rotatingToken, setRotatingToken] = useState(false);
  const [showGenerator, setShowGenerator] = useState(true);
  const autoCollapsedRef = useRef(false);

  // Выбранный сервер и вкладка просмотра
  const [selectedNodeKey, setSelectedNodeKey] = useState(null);
  const [activeTab, setActiveTab] = useState('overview'); // 'overview' | 'services' | 'storage_net' | 'errors'
  const [requestingFreshKey, setRequestingFreshKey] = useState('');

  const authHeaders = () => ({
    Authorization: `Bearer ${localStorage.getItem('aegis_admin_token') || ''}`,
    'Content-Type': 'application/json',
  });

  const fetchAgentOverview = async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const resp = await fetch('/api/data-explorer', { headers: authHeaders() });
      if (resp.ok) {
        const json = await resp.json();
        setData(json);
        if (!customBaseUrl) {
          setCustomBaseUrl(window.location.origin || json.panel_url || '');
        }
      }
    } catch (_) {
      // ignore transient poll errors
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchAgentOverview(false);
  }, []);

  useEffect(() => {
    setCountdownSec(pollIntervalSec || 0);
  }, [pollIntervalSec]);

  useEffect(() => {
    const t = setInterval(() => {
      setTickCounter((x) => x + 1);
      if (pollIntervalSec > 0) {
        setCountdownSec((prev) => {
          if (prev <= 1) {
            fetchAgentOverview(true);
            return pollIntervalSec;
          }
          return prev - 1;
        });
      }
    }, 1000);
    return () => clearInterval(t);
  }, [pollIntervalSec]);

  const externalNodes = useMemo(() => {
    return (data?.nodes || []).filter((n) => n.source === 'agent' || n.source === 'external');
  }, [data]);

  useEffect(() => {
    if (externalNodes.length > 0 && !autoCollapsedRef.current) {
      autoCollapsedRef.current = true;
      setShowGenerator(false);
    } else if (externalNodes.length === 0) {
      setShowGenerator(true);
    }
  }, [externalNodes.length]);

  useEffect(() => {
    if (externalNodes.length > 0 && (!selectedNodeKey || !externalNodes.some((n) => n.node_key === selectedNodeKey))) {
      setSelectedNodeKey(externalNodes[0].node_key);
    }
  }, [externalNodes, selectedNodeKey]);

  const activeNode = useMemo(
    () => externalNodes.find((n) => n.node_key === selectedNodeKey) || externalNodes[0] || null,
    [externalNodes, selectedNodeKey]
  );

  const token = data?.agent_token || '';
  const effectiveBaseUrl = (customBaseUrl || window.location.origin || '').replace(/\/+$/, '');
  const selectedModeObj = SCRIPT_MODES.find((m) => m.id === loopMode) || SCRIPT_MODES[0];

  const scriptUrl = useMemo(() => {
    if (!token || !effectiveBaseUrl) return '';
    const ext = scriptOs === 'windows' ? 'install.ps1' : 'install.sh';
    const params = new URLSearchParams();
    params.set('token', token);
    if (selectedModeObj.loop > 0) params.set('loop', String(selectedModeObj.loop));
    if (selectedModeObj.service) params.set('service', '1');
    if (customLabel.trim()) params.set('label', customLabel.trim());
    params.set('base_url', effectiveBaseUrl);
    return `${effectiveBaseUrl}/api/data-explorer/agent/${ext}?${params.toString()}`;
  }, [token, effectiveBaseUrl, scriptOs, selectedModeObj, customLabel]);

  const oneLineCommand = useMemo(() => {
    if (!scriptUrl) return '';
    if (scriptOs === 'windows') {
      return `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force; [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; [System.Net.ServicePointManager]::ServerCertificateValidationCallback = {$true}; irm "${scriptUrl}" | iex`;
    }
    return selectedModeObj.service
      ? `curl -fsSLk "${scriptUrl}" | sudo sh`
      : `curl -fsSLk "${scriptUrl}" | sh`;
  }, [scriptUrl, scriptOs, selectedModeObj]);

  const handleCopyCommand = () => {
    if (!oneLineCommand) return;
    navigator.clipboard?.writeText(oneLineCommand);
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 2200);
  };

  const handleDownloadScript = () => {
    if (!scriptUrl) return;
    window.open(`${scriptUrl}&download=1`, '_blank', 'noopener,noreferrer');
  };

  const handleRotateToken = async () => {
    if (!window.confirm('Перевыпустить ключ агента? Ранее скопированные скрипты перестанут отправлять отчёты.')) return;
    setRotatingToken(true);
    try {
      const resp = await fetch('/api/data-explorer/agent/token/rotate', { method: 'POST', headers: authHeaders() });
      if (resp.ok) {
        await fetchAgentOverview(false);
      }
    } finally {
      setRotatingToken(false);
    }
  };

  const handleDeleteNode = async (node) => {
    if (!window.confirm(`Удалить сервер «${node.name}» из списка?`)) return;
    if (node.source === 'agent') {
      await fetch(`/api/data-explorer/agent/nodes/${encodeURIComponent(node.node_key)}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
    } else if (node.source === 'external' && node.id) {
      await fetch(`/api/external-servers/${encodeURIComponent(node.id)}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
    }
    fetchAgentOverview(false);
  };

  const handleTriggerFreshCollect = async (nodeKey = null) => {
    setRequestingFreshKey(nodeKey || '__all__');
    setRefreshing(true);
    try {
      const targetNode = nodeKey ? externalNodes.find((n) => n.node_key === nodeKey) : null;
      if (!targetNode || targetNode.source === 'agent') {
        await fetch('/api/data-explorer/agent/refresh', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ node_key: nodeKey || null }),
        });
      }
      if (!targetNode || targetNode.source === 'external') {
        const resp = await fetch('/api/data-explorer/collect', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ node_key: nodeKey || null, silent: true }),
        });
        if (resp.ok) {
          setData(await resp.json());
        }
      } else {
        await fetchAgentOverview(false);
      }
      setCountdownSec(pollIntervalSec || 15);
      setTimeout(() => fetchAgentOverview(true), 2500);
      setTimeout(() => {
        fetchAgentOverview(true);
        setRequestingFreshKey('');
      }, 5200);
    } catch (_) {
      setRequestingFreshKey('');
    } finally {
      setRefreshing(false);
    }
  };

  const liveNodeTiming = useMemo(() => {
    if (!activeNode) return { ageSec: 0, nextSec: null, loopSec: 0 };
    const collectedMs = activeNode.collected_at ? new Date(activeNode.collected_at).getTime() : 0;
    const ageSec = collectedMs > 0 ? Math.max(0, Math.floor((Date.now() - collectedMs) / 1000)) : (activeNode.age_seconds || 0);
    const loopSec = Number(activeNode.agent_loop_seconds || 0);
    const nextSec = loopSec > 0 ? Math.max(0, loopSec - (ageSec % loopSec)) : null;
    return { ageSec, nextSec, loopSec };
  }, [activeNode, tickCounter]);

  if (loading && !data) {
    return (
      <div className="panel-container">
        <div className="panel-loading">
          <div className="spinner spinner-lg" />
        </div>
      </div>
    );
  }

  const snap = activeNode?.guest_snapshot || {};
  const activeServices = Array.isArray(snap.services) ? snap.services : [];
  const activeFailedSvcs = activeServices.filter((s) => s.is_healthy === false);
  const activeIssues = Array.isArray(activeNode?.issues) ? activeNode.issues : [];

  return (
    <div className="panel-container" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* ШАПКА РАЗДЕЛА С ЖИВЫМ ТАЙМЕРОМ */}
      <div className="panel-header" style={{ flexWrap: 'wrap', gap: '14px' }}>
        <div>
          <p className="panel-subtitle" style={{ fontSize: '0.92rem' }}>
            Подключите любой компьютер или сервер за 1 минуту — смотрите его ресурсы, запущенные сервисы и ошибки в реальном времени
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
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
                  onClick={() => setPollIntervalSec(opt.v)}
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
            onClick={() => handleTriggerFreshCollect(null)}
            disabled={refreshing}
          >
            <RefreshCw size={16} className={refreshing || requestingFreshKey ? 'spin' : ''} />
            Обновить сейчас
          </button>

          <button
            type="button"
            className={showGenerator ? 'btn btn-secondary' : 'btn btn-secondary'}
            onClick={() => setShowGenerator((v) => !v)}
          >
            <Plus size={16} /> {showGenerator ? 'Скрыть подключение' : 'Подключить сервер'}
          </button>

          {onOpenConnectSSH && (
            <button type="button" className="btn btn-secondary" onClick={onOpenConnectSSH}>
              <Link2 size={16} /> По SSH
            </button>
          )}
        </div>
      </div>

      {/* КАРТОЧКА ПОДКЛЮЧЕНИЯ НОВОГО СЕРВЕРА (ЧИСТАЯ И ПОНЯТНАЯ) */}
      {showGenerator && (
        <div
          className="glass-card"
          style={{
            borderTop: '4px solid var(--accent-primary)',
            display: 'flex',
            flexDirection: 'column',
            gap: '18px',
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <div
                style={{
                  width: '40px',
                  height: '40px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--accent-primary-light)',
                  color: 'var(--accent-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Terminal size={20} />
              </div>
              <div>
                <div style={{ fontWeight: 800, fontSize: '1.05rem', color: 'var(--text-heading)' }}>
                  Подключить другой компьютер или сервер скриптом
                </div>
                <div style={{ fontSize: '0.86rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                  Скрипт собирает данные о системе, всех службах и ошибках и автоматически присылает обновления по таймеру
                </div>
              </div>
            </div>

            <div className="explorer-seg-tabs">
              <button
                type="button"
                className={`explorer-seg-tab ${scriptOs === 'windows' ? 'active' : ''}`}
                onClick={() => setScriptOs('windows')}
              >
                Windows / Hyper-V (PowerShell)
              </button>
              <button
                type="button"
                className={`explorer-seg-tab ${scriptOs === 'linux' ? 'active' : ''}`}
                onClick={() => setScriptOs('linux')}
              >
                Ubuntu / Linux / Proxmox (Bash)
              </button>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '14px' }}>
            <div className="input-group" style={{ marginBottom: 0 }}>
              <label className="input-label">Как часто сервер должен обновлять данные</label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {SCRIPT_MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={loopMode === m.id ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
                    onClick={() => setLoopMode(m.id)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="input-group" style={{ marginBottom: 0 }}>
              <label className="input-label">Имя компьютера в панели (необязательно)</label>
              <input
                type="text"
                className="form-control"
                placeholder="Например: Сервер 1С / Офисный контроллер домена"
                value={customLabel}
                onChange={(e) => setCustomLabel(e.target.value)}
              />
            </div>

            <div className="input-group" style={{ marginBottom: 0 }}>
              <label className="input-label">Адрес этой панели хостинга</label>
              <input
                type="text"
                className="form-control"
                value={customBaseUrl}
                onChange={(e) => setCustomBaseUrl(e.target.value)}
                placeholder="https://home.merch-tu.ru"
              />
            </div>
          </div>

          <div
            style={{
              padding: '16px 18px',
              background: 'var(--terminal-bg)',
              color: 'var(--terminal-fg)',
              border: '1px solid var(--terminal-border)',
              borderRadius: 'var(--radius-md)',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
              <span style={{ fontSize: '0.86rem', fontWeight: 700, color: '#38bdf8' }}>
                {scriptOs === 'windows'
                  ? 'Откройте PowerShell от имени Администратора на другом ПК и вставьте эту команду:'
                  : 'Откройте терминал на другом Linux-сервере и выполните эту команду:'}
              </span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                <button type="button" className="btn btn-primary btn-sm" onClick={handleCopyCommand}>
                  {copiedCmd ? <><Check size={14} /> Скопировано!</> : <><Copy size={14} /> Скопировать команду</>}
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={handleDownloadScript}>
                  <Download size={14} /> Скачать файл {scriptOs === 'windows' ? 'install.ps1' : 'install.sh'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleRotateToken}
                  disabled={rotatingToken}
                  title="Сменить ключ агента"
                >
                  <Key size={14} /> Сменить ключ
                </button>
              </div>
            </div>

            <pre
              style={{
                margin: 0,
                fontFamily: 'var(--font-mono)',
                fontSize: '0.85rem',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
                lineHeight: 1.5,
              }}
            >
              {oneLineCommand}
            </pre>

            {scriptOs === 'windows' && (
              <div style={{ fontSize: '0.8rem', color: '#94a3b8', borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: '8px' }}>
                Или если вы скачали файл <code>install.ps1</code>, запустите его в PowerShell от Администратора:{' '}
                <code style={{ color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>powershell -ExecutionPolicy Bypass -File .\install.ps1</code>
              </div>
            )}
          </div>
        </div>
      )}

      {/* СПИСОК ПОДКЛЮЧЁННЫХ ВНЕШНИХ СЕРВЕРОВ */}
      {externalNodes.length === 0 ? (
        <div className="glass-card" style={{ padding: '52px 24px', textAlign: 'center' }}>
          <Server size={44} style={{ color: 'var(--text-muted)', marginBottom: '14px' }} />
          <h3 className="section-title" style={{ justifyContent: 'center', fontSize: '1.15rem' }}>
            Внешние серверы ещё не подключены
          </h3>
          <p className="text-muted" style={{ maxWidth: '560px', margin: '0 auto', fontSize: '0.92rem', lineHeight: 1.5 }}>
            Скопируйте команду выше и запустите её на нужном компьютере или сервере. Сразу после запуска здесь появятся его ресурсы, все запущенные сервисы и автоматический таймер обновления.
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          {/* Крупные понятные карточки выбора подключённого сервера */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px' }}>
            {externalNodes.map((node) => {
              const isSel = activeNode?.node_key === node.node_key;
              const hasErr = (node.issues_count || 0) > 0 || (node.services_summary?.failed || 0) > 0;
              return (
                <div
                  key={node.node_key}
                  onClick={() => setSelectedNodeKey(node.node_key)}
                  style={{
                    padding: '14px 18px',
                    borderRadius: 'var(--radius-md)',
                    background: isSel ? 'var(--accent-primary-light)' : 'var(--bg-surface)',
                    border: `2px solid ${isSel ? 'var(--accent-primary)' : hasErr ? 'var(--status-danger)' : 'var(--border-default)'}`,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    boxShadow: 'var(--shadow-sm)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
                    <Monitor size={20} style={{ color: hasErr ? 'var(--status-danger)' : 'var(--accent-primary)', flexShrink: 0 }} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: '0.96rem', color: 'var(--text-heading)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {node.name}
                      </div>
                      <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
                        {node.primary_ip || 'без IP'}
                      </div>
                    </div>
                  </div>
                  {hasErr ? (
                    <span className="badge badge-danger">Проблем: {node.issues_count || node.services_summary?.failed || 1}</span>
                  ) : (
                    <span className="badge badge-success">Исправен</span>
                  )}
                </div>
              );
            })}
          </div>

          {/* ДЕТАЛЬНЫЙ ОБЗОР ВЫБРАННОГО ВНЕШНЕГО СЕРВЕРА */}
          {activeNode && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {/* Информационная полоса статуса обновления и быстрых кнопок */}
              <div
                className="glass-card"
                style={{
                  padding: '14px 20px',
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '12px',
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '14px', fontSize: '0.88rem' }}>
                  <span>
                    Последний отчёт: <strong>{formatAgo(liveNodeTiming.ageSec)}</strong>
                  </span>
                  {activeNode.source === 'agent' && (
                    liveNodeTiming.loopSec > 0 ? (
                      <span className="badge badge-success" style={{ fontSize: '0.8rem' }}>
                        <Clock size={14} /> Автообновление каждые {liveNodeTiming.loopSec}с (следующее ~{liveNodeTiming.nextSec}с)
                      </span>
                    ) : (
                      <span className="badge badge-warning" style={{ fontSize: '0.8rem' }}>
                        Разовый слепок · запустите скрипт с таймером для автообновления
                      </span>
                    )
                  )}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => handleTriggerFreshCollect(activeNode.node_key)}
                    disabled={refreshing || requestingFreshKey === activeNode.node_key}
                  >
                    <RefreshCw size={14} className={requestingFreshKey === activeNode.node_key ? 'spin' : ''} />
                    {requestingFreshKey === activeNode.node_key ? 'Ждём свежий отчёт...' : 'Собрать заново сейчас'}
                  </button>
                  {onNavigateToDataExplorer && (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={onNavigateToDataExplorer}>
                      <Layers size={14} /> На общей схеме
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ color: 'var(--status-danger)' }}
                    onClick={() => handleDeleteNode(activeNode)}
                  >
                    <Trash2 size={14} /> Удалить
                  </button>
                </div>
              </div>

              {/* 4 ЧИСТЫЕ И КРУПНЫЕ ВКЛАДКИ ВЫБРАННОГО СЕРВЕРА */}
              <div className="explorer-seg-tabs" style={{ width: 'fit-content' }}>
                <button
                  type="button"
                  className={`explorer-seg-tab ${activeTab === 'overview' ? 'active' : ''}`}
                  onClick={() => setActiveTab('overview')}
                >
                  <Layers size={16} /> Обзор и как работает
                </button>
                <button
                  type="button"
                  className={`explorer-seg-tab ${activeTab === 'services' ? 'active' : ''}`}
                  onClick={() => setActiveTab('services')}
                >
                  <Activity size={16} /> Сервисы и порты
                  <span className={`explorer-seg-count ${activeFailedSvcs.length > 0 ? 'danger' : ''}`}>
                    {activeFailedSvcs.length > 0 ? `⚠ ${activeFailedSvcs.length}` : activeServices.length}
                  </span>
                </button>
                <button
                  type="button"
                  className={`explorer-seg-tab ${activeTab === 'storage_net' ? 'active' : ''}`}
                  onClick={() => setActiveTab('storage_net')}
                >
                  <HardDrive size={16} /> Диски и сеть
                </button>
                <button
                  type="button"
                  className={`explorer-seg-tab ${activeTab === 'errors' ? 'active' : ''}`}
                  onClick={() => setActiveTab('errors')}
                >
                  <AlertTriangle size={16} /> Ошибки
                  <span className={`explorer-seg-count ${activeIssues.length > 0 ? 'danger' : ''}`}>
                    {activeIssues.length}
                  </span>
                </button>
              </div>

              {activeTab === 'overview' && (
                <SingleNodeSchematicCard
                  node={activeNode}
                  onSelectNode={() => setActiveTab('services')}
                  onProbeNode={handleTriggerFreshCollect}
                  probing={refreshing || requestingFreshKey === activeNode.node_key}
                  expanded
                />
              )}

              {activeTab === 'services' && (
                <div className="glass-card">
                  <NodeServicesHealthSection
                    node={activeNode}
                    onRequestProbe={handleTriggerFreshCollect}
                  />
                </div>
              )}

              {activeTab === 'storage_net' && (
                <div className="glass-card" style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
                  <div className="explorer-section-box">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, fontSize: '0.96rem', color: 'var(--text-heading)' }}>
                      <HardDrive size={18} style={{ color: 'var(--accent-primary)' }} /> Диски, разделы и сетевые папки
                    </div>
                    {(snap.filesystems || []).map((fs, fi) => (
                      <div
                        key={fi}
                        style={{
                          padding: '12px 14px',
                          background: 'var(--bg-surface)',
                          border: '1px solid var(--border-subtle)',
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px', fontSize: '0.9rem' }}>
                          <strong>{fs.mount || fs.device} ({fs.fstype}{fs.label ? ` · ${fs.label}` : ''})</strong>
                          <strong style={{ fontFamily: 'var(--font-mono)' }}>{fs.used_gb} / {fs.total_gb} ГБ ({fs.used_pct}%)</strong>
                        </div>
                        <div className="progress-track" style={{ height: '7px' }}>
                          <div className="progress-fill primary" style={{ width: `${Math.min(100, Math.max(2, fs.used_pct || 0))}%` }} />
                        </div>
                      </div>
                    ))}
                    {(snap.smb_shares || []).length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '4px' }}>
                        {snap.smb_shares.map((sh, si) => (
                          <span key={si} className="badge" style={{ fontSize: '0.82rem', padding: '5px 10px', fontFamily: 'var(--font-mono)' }}>
                            \\{activeNode.name}\{sh.name} → {sh.path}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="explorer-section-box">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, fontSize: '0.96rem', color: 'var(--text-heading)' }}>
                      <Globe size={18} style={{ color: 'var(--status-success)' }} /> Сетевые адаптеры и открытые порты
                    </div>
                    {(snap.guest_interfaces || []).map((ifc, ii) => (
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
                          fontSize: '0.88rem',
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
                      </div>
                    ))}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '8px' }}>
                      {(snap.listening_ports || []).map((p, pi) => (
                        <div
                          key={pi}
                          style={{
                            padding: '8px 12px',
                            background: 'var(--bg-surface)',
                            border: '1px solid var(--border-subtle)',
                            borderRadius: 'var(--radius-sm)',
                            display: 'flex',
                            justifyContent: 'space-between',
                            fontSize: '0.85rem',
                            fontFamily: 'var(--font-mono)',
                          }}
                        >
                          <span>{String(p.proto || 'tcp').toUpperCase()} :{p.port}</span>
                          <strong style={{ color: 'var(--accent-primary)' }}>{p.process || `PID ${p.pid}`}</strong>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'errors' && (
                <div className="glass-card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  {activeIssues.length === 0 ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', color: 'var(--status-success)', fontWeight: 700, fontSize: '0.96rem' }}>
                      <CheckCircle2 size={24} /> На сервере «{activeNode.name}» ошибок служб, дисков и журналов ОС не обнаружено.
                    </div>
                  ) : (
                    activeIssues.map((iss, ii) => (
                      <div
                        key={ii}
                        style={{
                          padding: '14px 16px',
                          background: 'var(--bg-surface-hover)',
                          border: '1px solid var(--border-default)',
                          borderLeft: `4px solid ${iss.severity === 'critical' ? 'var(--status-danger)' : 'var(--status-warning)'}`,
                          borderRadius: 'var(--radius-md)',
                          fontSize: '0.88rem',
                          lineHeight: 1.45,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
                          <strong style={{ color: 'var(--text-heading)', fontSize: '0.94rem' }}>
                            {iss.component}: {iss.title}
                          </strong>
                          {iss.timestamp && (
                            <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                              {iss.timestamp}
                            </span>
                          )}
                        </div>
                        {iss.message && <div style={{ color: 'var(--text-secondary)', marginTop: '4px' }}>{iss.message}</div>}
                        {iss.fix_hint && (
                          <div style={{ marginTop: '6px', color: 'var(--accent-primary)', fontWeight: 600 }}>
                            Решение: {iss.fix_hint}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ExternalServersAgentPanel;
