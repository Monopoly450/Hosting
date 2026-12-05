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
  ChevronDown,
  ChevronUp,
  Plus,
} from 'lucide-react';
import { SingleNodeSchematicCard, NodeServicesHealthSection } from './ArchitectureSchemaDiagram';

function formatAgo(sec) {
  if (sec === null || sec === undefined) return 'только что';
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  if (s < 5) return 'только что';
  if (s < 60) return `${s} сек назад`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} мин ${s % 60} сек назад`;
  const h = Math.floor(m / 60);
  return `${h} ч ${m % 60} мин назад`;
}

const SCRIPT_MODES = [
  { id: 'loop30', label: 'Авто каждые 30 сек (рекомендуется)', loop: 30, service: 0 },
  { id: 'loop15', label: 'Быстро (15 сек)', loop: 15, service: 0 },
  { id: 'loop60', label: 'Каждые 60 сек', loop: 60, service: 0 },
  { id: 'service', label: 'Фоновая автослужба (работает после перезагрузки)', loop: 30, service: 1 },
  { id: 'once', label: 'Один раз (без таймера)', loop: 0, service: 0 },
];

const ExternalServersAgentPanel = ({ onOpenConnectSSH, onNavigateToDataExplorer }) => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUiSyncAt, setLastUiSyncAt] = useState(null);

  // Живой таймер автообновления интерфейса
  const [pollIntervalSec, setPollIntervalSec] = useState(15); // 10 | 15 | 30 | 60 | 0 (пауза)
  const [countdownSec, setCountdownSec] = useState(15);
  const [tickCounter, setTickCounter] = useState(0);

  // Настройки генератора скрипта (по умолчанию — живое автообновление 30 сек!)
  const [scriptOs, setScriptOs] = useState('windows'); // 'windows' | 'linux'
  const [loopMode, setLoopMode] = useState('loop30');
  const [customLabel, setCustomLabel] = useState('');
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [rotatingToken, setRotatingToken] = useState(false);
  const [showGenerator, setShowGenerator] = useState(true);
  const autoCollapsedRef = useRef(false);

  // Выбранный внешний сервер и активная вкладка его обзора
  const [selectedNodeKey, setSelectedNodeKey] = useState(null);
  const [activeDetailTab, setActiveDetailTab] = useState('schema'); // 'schema' | 'services' | 'network' | 'storage' | 'errors'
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
        setLastUiSyncAt(new Date());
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

  // Ежесекундный тик живого таймера обновления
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

  // Автоматически сворачиваем громоздкий генератор скрипта, когда серверы уже подключены,
  // чтобы сразу было видно сам сервер, его сервисы и ошибки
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
    if (!window.confirm('Перевыпустить ключ агента? Старые скопированные команды перестанут принимать отчёты.')) return;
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
    if (!window.confirm(`Удалить внешний узел «${node.name}» из панели?`)) return;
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

  // Запрашивает немедленный свежий слепок (пробуждает запущенный агент на другом ПК или опрашивает по SSH)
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
          setLastUiSyncAt(new Date());
        }
      } else {
        await fetchAgentOverview(false);
      }
      setCountdownSec(pollIntervalSec || 15);
      // Подхватываем свежий отчёт от удалённого агента через 2.5 и 5 секунд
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

  const totalExternalIssues = externalNodes.reduce((acc, n) => acc + (n.issues_count || 0), 0);
  const totalFailedServices = externalNodes.reduce((acc, n) => acc + (n.services_summary?.failed || 0), 0);

  // Живой пересчёт возраста отчёта и оставшихся секунд у выбранного сервера
  const liveNodeTiming = useMemo(() => {
    if (!activeNode) return { ageSec: 0, nextSec: null };
    const collectedMs = activeNode.collected_at ? new Date(activeNode.collected_at).getTime() : 0;
    const ageSec = collectedMs > 0 ? Math.max(0, Math.floor((Date.now() - collectedMs) / 1000)) : (activeNode.age_seconds || 0);
    const loopSec = Number(activeNode.agent_loop_seconds || 0);
    const nextSec = loopSec > 0 ? Math.max(0, loopSec - (ageSec % loopSec)) : null;
    return { ageSec, nextSec, loopSec };
  }, [activeNode, tickCounter]);

  if (loading && !data) {
    return (
      <div className="panel-container">
        <div style={{ display: 'flex', justifyContent: 'center', padding: '90px 0' }}>
          <div className="spinner" />
        </div>
      </div>
    );
  }

  const snap = activeNode?.guest_snapshot || {};
  const activeServices = Array.isArray(snap.services) ? snap.services : [];
  const activeFailedSvcs = activeServices.filter((s) => s.is_healthy === false);
  const activeIssues = Array.isArray(activeNode?.issues) ? activeNode.issues : [];

  return (
    <div className="panel-container" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Шапка раздела */}
      <div className="panel-header" style={{ flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <p className="panel-subtitle">
            Мониторинг внешних серверов и ПК в реальном времени: как устроена система, какие сервисы запущены внутри и есть ли сбои
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          <button
            type="button"
            className={showGenerator ? 'btn btn-secondary btn-sm' : 'btn btn-primary btn-sm'}
            onClick={() => setShowGenerator((v) => !v)}
          >
            <Plus size={14} /> {showGenerator ? 'Скрыть скрипт подключения' : 'Подключить сервер / Скрипт'}
          </button>
          {onOpenConnectSSH && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onOpenConnectSSH}>
              <Link2 size={14} /> Подключить по SSH
            </button>
          )}
          {onNavigateToDataExplorer && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onNavigateToDataExplorer}>
              <Layers size={14} /> Общая схема хостинга
            </button>
          )}
        </div>
      </div>

      {/* ПАНЕЛЬ ЖИВОГО ТАЙМЕРА ОБНОВЛЕНИЯ */}
      <div
        className="glass-card"
        style={{
          padding: '10px 16px',
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
          fontSize: '0.8rem',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '12px' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 700, color: 'var(--text-heading)' }}>
            <Clock size={16} style={{ color: 'var(--accent-primary)' }} />
            {pollIntervalSec > 0 ? (
              <>
                Таймер обновления: <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-primary)' }}>{countdownSec} сек</span>
              </>
            ) : (
              <span className="text-muted">Автообновление на паузе</span>
            )}
          </span>
          {pollIntervalSec > 0 && (
            <div style={{ width: '90px', height: '5px', background: 'var(--bg-surface-active)', borderRadius: '999px', overflow: 'hidden' }}>
              <div
                style={{
                  height: '100%',
                  width: `${Math.max(5, Math.round(((pollIntervalSec - countdownSec) / pollIntervalSec) * 100))}%`,
                  background: 'var(--accent-primary)',
                  transition: 'width 0.9s linear',
                }}
              />
            </div>
          )}
          {lastUiSyncAt && (
            <span className="text-muted" style={{ fontSize: '0.75rem' }}>
              Синхронизировано в {lastUiSyncAt.toLocaleTimeString('ru-RU')}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
          <span className="text-muted" style={{ fontSize: '0.75rem' }}>Интервал:</span>
          {[
            { v: 10, l: '10с' },
            { v: 15, l: '15с' },
            { v: 30, l: '30с' },
            { v: 60, l: '60с' },
            { v: 0, l: 'Пауза' },
          ].map((opt) => (
            <button
              key={opt.v}
              type="button"
              className={pollIntervalSec === opt.v ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
              style={{ padding: '3px 9px', fontSize: '0.74rem' }}
              onClick={() => setPollIntervalSec(opt.v)}
            >
              {opt.l}
            </button>
          ))}
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => handleTriggerFreshCollect(null)}
            disabled={refreshing}
            title="Немедленно запросить свежий слепок со всех подключённых компьютеров и обновить панель"
          >
            <RefreshCw size={14} className={refreshing || requestingFreshKey ? 'spin' : ''} />
            Обновить сейчас
          </button>
        </div>
      </div>

      {/* БЛОК 1: СКРИПТ ПОДКЛЮЧЕНИЯ С АВТООБНОВЛЕНИЕМ ИЛИ ФОНОВОЙ СЛУЖБОЙ */}
      {showGenerator && (
        <div
          className="glass-card"
          style={{
            padding: '18px 20px',
            borderTop: '3px solid var(--accent-primary)',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <Terminal size={20} style={{ color: 'var(--accent-primary)' }} />
              <div>
                <div style={{ fontWeight: 800, fontSize: '0.98rem', color: 'var(--text-heading)' }}>
                  Подключение внешнего компьютера или сервера (3 простых шага)
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                  1) Выберите ОС и интервал таймера → 2) Скопируйте команду или скачайте файл → 3) Запустите на нужном сервере. Данные начнут обновляться сами!
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              <button
                type="button"
                className={scriptOs === 'windows' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
                onClick={() => setScriptOs('windows')}
              >
                Windows / Server / Hyper-V (PowerShell)
              </button>
              <button
                type="button"
                className={scriptOs === 'linux' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
                onClick={() => setScriptOs('linux')}
              >
                Ubuntu / Linux / Proxmox (Bash)
              </button>
              {externalNodes.length > 0 && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowGenerator(false)}>
                  <ChevronUp size={14} /> Свернуть
                </button>
              )}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px' }}>
            <div className="input-group" style={{ marginBottom: 0 }}>
              <label className="input-label">Режим обновления данных со стороны скрипта</label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {SCRIPT_MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={loopMode === m.id ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
                    style={{ fontSize: '0.74rem' }}
                    onClick={() => setLoopMode(m.id)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="input-group" style={{ marginBottom: 0 }}>
              <label className="input-label">Понятное имя сервера в панели (необязательно)</label>
              <input
                type="text"
                className="form-control"
                placeholder="Например: Контроллер домена AD / Hyper-V офис"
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
              padding: '12px 14px',
              background: 'var(--terminal-bg)',
              color: 'var(--terminal-fg)',
              border: '1px solid var(--terminal-border)',
              borderRadius: 'var(--radius-sm)',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '0.76rem', fontWeight: 700, color: '#38bdf8' }}>
                {scriptOs === 'windows'
                  ? 'Выполните в PowerShell от имени Администратора на другом компьютере:'
                  : 'Выполните в терминале на другом Linux / Ubuntu / Proxmox сервере:'}
              </span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                <button type="button" className="btn btn-primary btn-sm" onClick={handleCopyCommand}>
                  {copiedCmd ? <><Check size={14} /> Скопировано!</> : <><Copy size={14} /> Скопировать команду</>}
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={handleDownloadScript}>
                  <Download size={14} /> Скачать {scriptOs === 'windows' ? 'install.ps1' : 'install.sh'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleRotateToken}
                  disabled={rotatingToken}
                  title="Перевыпустить секретный токен агента"
                >
                  <Key size={14} /> Сменить ключ
                </button>
              </div>
            </div>
            <pre
              style={{
                margin: 0,
                fontFamily: 'var(--font-mono)',
                fontSize: '0.78rem',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
                lineHeight: 1.45,
              }}
            >
              {oneLineCommand}
            </pre>
            {scriptOs === 'windows' && (
              <div style={{ fontSize: '0.73rem', color: '#94a3b8', borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '6px' }}>
                Если скачали файл <code>install.ps1</code> вручную, запустите его в PowerShell от Администратора:{' '}
                <code style={{ color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>powershell -ExecutionPolicy Bypass -File .\install.ps1</code>
              </div>
            )}
          </div>
        </div>
      )}

      {/* БЛОК 2: ПОДКЛЮЧЁННЫЕ ВНЕШНИЕ СЕРВЕРЫ, СЛУЖБЫ, СХЕМА И ДИАГНОСТИКА */}
      {externalNodes.length === 0 ? (
        <div className="glass-card" style={{ padding: '48px 20px', textAlign: 'center' }}>
          <Server size={44} style={{ color: 'var(--text-muted)', marginBottom: '12px' }} />
          <h3 className="section-title" style={{ justifyContent: 'center' }}>
            Пока не подключён ни один внешний сервер
          </h3>
          <p className="text-muted" style={{ maxWidth: '580px', margin: '0 auto', fontSize: '0.86rem' }}>
            Скопируйте команду выше и запустите её на другом компьютере или сервере. Здесь сразу появятся все его внутренние сервисы, порты, диски, схема работы и таймер живого автообновления.
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {/* Карточки переключения между внешними серверами */}
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              {externalNodes.map((node) => {
                const isSel = activeNode?.node_key === node.node_key;
                const hasErr = (node.issues_count || 0) > 0 || (node.services_summary?.failed || 0) > 0;
                return (
                  <button
                    key={node.node_key}
                    type="button"
                    onClick={() => setSelectedNodeKey(node.node_key)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '8px 14px',
                      borderRadius: 'var(--radius-sm)',
                      border: `2px solid ${isSel ? 'var(--accent-primary)' : hasErr ? 'var(--status-danger)' : 'var(--border-default)'}`,
                      background: isSel ? 'var(--accent-primary-light)' : 'var(--bg-surface)',
                      color: 'var(--text-heading)',
                      cursor: 'pointer',
                      fontWeight: 700,
                      fontSize: '0.84rem',
                    }}
                  >
                    <Monitor size={16} style={{ color: hasErr ? 'var(--status-danger)' : 'var(--accent-primary)' }} />
                    <span>{node.name}</span>
                    {node.primary_ip && (
                      <span style={{ fontSize: '0.73rem', fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)', fontWeight: 500 }}>
                        ({node.primary_ip})
                      </span>
                    )}
                    {hasErr ? (
                      <span
                        style={{
                          padding: '1px 6px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--status-danger)',
                          color: '#fff',
                          fontSize: '0.7rem',
                        }}
                      >
                        ⚠ {node.issues_count || node.services_summary?.failed || 1}
                      </span>
                    ) : (
                      <span style={{ color: 'var(--status-success)', fontSize: '0.75rem' }}>● ОК</span>
                    )}
                  </button>
                );
              })}
            </div>

            <div style={{ fontSize: '0.79rem', color: 'var(--text-secondary)' }}>
              Серверов: <strong>{externalNodes.length}</strong> · Сбоев служб:{' '}
              <strong style={{ color: totalFailedServices > 0 ? 'var(--status-danger)' : 'var(--status-success)' }}>
                {totalFailedServices}
              </strong>{' '}
              · Всего проблем:{' '}
              <strong style={{ color: totalExternalIssues > 0 ? 'var(--status-danger)' : 'var(--status-success)' }}>
                {totalExternalIssues}
              </strong>
            </div>
          </div>

          {/* Выбранный внешний сервер */}
          {activeNode && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {/* Паспорт состояния выбранного сервера + его персональный таймер агента */}
              <div
                className="glass-card"
                style={{
                  padding: '14px 18px',
                  borderLeft: `4px solid ${(activeNode.issues_count || 0) > 0 || activeFailedSvcs.length > 0 ? 'var(--status-danger)' : 'var(--status-success)'}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    {(activeNode.issues_count || 0) > 0 || activeFailedSvcs.length > 0 ? (
                      <AlertTriangle size={20} style={{ color: 'var(--status-danger)', flexShrink: 0 }} />
                    ) : (
                      <CheckCircle2 size={20} style={{ color: 'var(--status-success)', flexShrink: 0 }} />
                    )}
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '0.96rem', color: 'var(--text-heading)' }}>
                        {activeNode.name}{' '}
                        <span style={{ fontWeight: 500, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                          ({snap.os_info?.os_name || activeNode.os_type} · IP {activeNode.primary_ip || '—'})
                        </span>
                      </div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '2px', display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
                        <span>
                          Обновлено: <strong>{formatAgo(liveNodeTiming.ageSec)}</strong>
                        </span>
                        <span>·</span>
                        {activeNode.source === 'agent' ? (
                          liveNodeTiming.loopSec > 0 ? (
                            <span style={{ color: 'var(--status-success)', fontWeight: 600 }}>
                              {activeNode.agent_mode === 'service' ? 'Фоновая автослужба' : 'Живой цикл агента'} ({liveNodeTiming.loopSec}с) · следующий отчёт ~{liveNodeTiming.nextSec} сек
                            </span>
                          ) : (
                            <span style={{ color: 'var(--status-warning)', fontWeight: 600 }}>
                              Был запущен разово (таймер на самом ПК выключен)
                            </span>
                          )
                        ) : (
                          <span>Опрос по SSH</span>
                        )}
                        <span>·</span>
                        <span>
                          Служб работает: <strong style={{ color: 'var(--status-success)' }}>{activeServices.length - activeFailedSvcs.length}</strong>
                          {activeFailedSvcs.length > 0 ? (
                            <strong style={{ color: 'var(--status-danger)' }}> (сбой служб: {activeFailedSvcs.length})</strong>
                          ) : (
                            <span> (ошибок служб: 0)</span>
                          )}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => handleTriggerFreshCollect(activeNode.node_key)}
                      disabled={refreshing || requestingFreshKey === activeNode.node_key}
                    >
                      <RefreshCw size={14} className={requestingFreshKey === activeNode.node_key ? 'spin' : ''} />
                      {requestingFreshKey === activeNode.node_key ? 'Запрос свежего отчёта...' : 'Собрать заново сейчас'}
                    </button>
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

                {/* Подсказка, если старый скрипт на ПК был запущен разово без цикла */}
                {activeNode.source === 'agent' && !liveNodeTiming.loopSec && (
                  <div
                    style={{
                      padding: '8px 12px',
                      background: 'var(--status-warning-bg)',
                      border: '1px solid rgba(245, 158, 11, 0.35)',
                      borderRadius: 'var(--radius-sm)',
                      fontSize: '0.77rem',
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '8px',
                    }}
                  >
                    <span>
                      На компьютере «{activeNode.name}» ранее был выполнен разовый скрипт. Чтобы он сам обновлял данные по таймеру и мгновенно откликался на кнопку «Собрать заново сейчас», запустите обновлённый скрипт в режиме «Авто 30 сек» или «Фоновая автослужба».
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setLoopMode('service');
                        setShowGenerator(true);
                      }}
                    >
                      <ChevronDown size={14} /> Показать команду автослужбы
                    </button>
                  </div>
                )}
              </div>

              {/* Понятные вкладки разделов выбранного сервера прямо на странице */}
              <div
                className="glass-card"
                style={{
                  padding: '8px 12px',
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '6px',
                }}
              >
                {[
                  { id: 'schema', label: 'Как всё работает (Наглядная схема)', icon: Layers },
                  {
                    id: 'services',
                    label: `Сервисы внутри и ошибки служб (${activeServices.length}${activeFailedSvcs.length > 0 ? ` · ⚠ ${activeFailedSvcs.length}` : ''})`,
                    icon: Activity,
                  },
                  { id: 'network', label: `Сеть и открытые порты (${(snap.listening_ports || []).length})`, icon: Globe },
                  { id: 'storage', label: `Диски и сетевые папки (${(snap.filesystems || []).length})`, icon: HardDrive },
                  { id: 'errors', label: `Все ошибки и диагностика (${activeIssues.length})`, icon: AlertTriangle },
                ].map((tb) => {
                  const IconComp = tb.icon;
                  return (
                    <button
                      key={tb.id}
                      type="button"
                      className={activeDetailTab === tb.id ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
                      onClick={() => setActiveDetailTab(tb.id)}
                    >
                      <IconComp size={14} /> {tb.label}
                    </button>
                  );
                })}
              </div>

              {/* Содержимое выбранной вкладки */}
              {activeDetailTab === 'schema' && (
                <SingleNodeSchematicCard
                  node={activeNode}
                  onSelectNode={() => setActiveDetailTab('services')}
                  onProbeNode={handleTriggerFreshCollect}
                  probing={refreshing || requestingFreshKey === activeNode.node_key}
                  expanded
                />
              )}

              {activeDetailTab === 'services' && (
                <div className="glass-card" style={{ padding: '16px' }}>
                  <NodeServicesHealthSection node={activeNode} onRequestProbe={handleTriggerFreshCollect} />
                </div>
              )}

              {activeDetailTab === 'network' && (
                <div className="glass-card" style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  <div style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--text-heading)' }}>
                    Сетевые адаптеры, маршрутизация и какие программы слушают порты
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }}>
                    {(snap.guest_interfaces || []).map((ifc, ii) => (
                      <div
                        key={ii}
                        style={{
                          padding: '10px 12px',
                          background: 'var(--bg-surface-hover)',
                          border: '1px solid var(--border-default)',
                          borderRadius: 'var(--radius-sm)',
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: '10px',
                          alignItems: 'center',
                        }}
                      >
                        <strong>🔌 {ifc.name}</strong>
                        {ifc.description && <span className="text-muted">({ifc.description})</span>}
                        {(ifc.ips || []).map((ip, ipi) => (
                          <span key={ipi} style={{ padding: '1px 7px', background: 'var(--accent-primary-light)', color: 'var(--accent-primary)', borderRadius: 'var(--radius-sm)', fontWeight: 700 }}>
                            {ip}
                          </span>
                        ))}
                        {(ifc.gateways || []).length > 0 && <span>Шлюз: <strong>{ifc.gateways.join(', ')}</strong></span>}
                        {(ifc.dns_servers || []).length > 0 && <span>DNS: <strong>{ifc.dns_servers.join(', ')}</strong></span>}
                        {ifc.mac && <span style={{ marginLeft: 'auto', color: 'var(--text-muted)' }}>MAC {ifc.mac}</span>}
                      </div>
                    ))}
                  </div>

                  <div style={{ fontWeight: 700, fontSize: '0.84rem', color: 'var(--text-heading)', marginTop: '4px' }}>
                    Открытые сетевые порты ({(snap.listening_ports || []).length})
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '6px', fontFamily: 'var(--font-mono)', fontSize: '0.76rem' }}>
                    {(snap.listening_ports || []).map((p, pi) => (
                      <div
                        key={pi}
                        style={{
                          padding: '7px 10px',
                          background: 'var(--bg-surface-hover)',
                          border: '1px solid var(--border-subtle)',
                          borderRadius: 'var(--radius-sm)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          gap: '8px',
                        }}
                      >
                        <span>{String(p.proto || 'tcp').toUpperCase()} {p.address}:<strong>{p.port}</strong></span>
                        <span style={{ color: 'var(--accent-primary)', fontWeight: 600 }}>{p.process || `PID ${p.pid}`}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {activeDetailTab === 'storage' && (
                <div className="glass-card" style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px', fontSize: '0.8rem' }}>
                  <div style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--text-heading)' }}>
                    Физические диски, разделы и общие сетевые папки
                  </div>
                  {(snap.block_devices || []).map((bd, bi) => (
                    <div key={bi} style={{ padding: '9px 12px', background: 'var(--bg-surface-hover)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', fontFamily: 'var(--font-mono)' }}>
                      <strong>💽 {bd.name}</strong> · {bd.model || 'Диск'} · {bd.size_gb} ГБ {bd.bus ? `· ${bd.bus}` : ''}{' '}
                      {bd.health && (
                        <span style={{ color: /healthy|ok/i.test(bd.health) ? 'var(--status-success)' : 'var(--status-danger)', fontWeight: 700 }}>
                          [{bd.health}]
                        </span>
                      )}
                    </div>
                  ))}
                  {(snap.filesystems || []).map((fs, fi) => (
                    <div key={fi} style={{ padding: '10px 12px', background: 'var(--bg-surface-hover)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', fontFamily: 'var(--font-mono)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '5px' }}>
                        <strong>{fs.mount || fs.device} ({fs.fstype}{fs.label ? ` · ${fs.label}` : ''})</strong>
                        <span>{fs.used_gb} / {fs.total_gb} ГБ ({fs.used_pct}%)</span>
                      </div>
                      <div className="progress-track" style={{ height: '6px' }}>
                        <div className="progress-fill primary" style={{ width: `${Math.min(100, Math.max(2, fs.used_pct || 0))}%` }} />
                      </div>
                    </div>
                  ))}
                  {(snap.smb_shares || []).length > 0 && (
                    <div>
                      <div style={{ fontWeight: 700, marginBottom: '6px' }}>Сетевые папки SMB:</div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', fontFamily: 'var(--font-mono)', fontSize: '0.76rem' }}>
                        {snap.smb_shares.map((sh, si) => (
                          <span key={si} style={{ padding: '4px 9px', background: 'var(--bg-surface-hover)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                            📂 \\{activeNode.name}\{sh.name} → {sh.path}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {activeDetailTab === 'errors' && (
                <div className="glass-card" style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {activeIssues.length === 0 ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', color: 'var(--status-success)', fontWeight: 700 }}>
                      <CheckCircle2 size={20} /> Ошибок служб, дисков, сети и журналов событий на «{activeNode.name}» не обнаружено!
                    </div>
                  ) : (
                    activeIssues.map((iss, ii) => (
                      <div
                        key={ii}
                        style={{
                          padding: '10px 12px',
                          background: 'var(--bg-surface-hover)',
                          border: '1px solid var(--border-default)',
                          borderLeft: `4px solid ${iss.severity === 'critical' ? 'var(--status-danger)' : 'var(--status-warning)'}`,
                          borderRadius: 'var(--radius-sm)',
                          fontSize: '0.8rem',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                          <strong style={{ color: 'var(--text-heading)' }}>
                            {iss.component}: {iss.title}
                          </strong>
                          {iss.timestamp && (
                            <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.73rem', color: 'var(--text-muted)' }}>
                              {iss.timestamp}
                            </span>
                          )}
                        </div>
                        {iss.message && <div style={{ color: 'var(--text-secondary)', marginTop: '4px' }}>{iss.message}</div>}
                        {iss.fix_hint && (
                          <div style={{ marginTop: '5px', fontSize: '0.76rem', color: 'var(--accent-primary)', fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                            Как исправить: {iss.fix_hint}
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
