import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  Globe,
  HardDrive,
  Key,
  Layers,
  Link2,
  Monitor,
  Plus,
  RefreshCw,
  Server,
  SlidersHorizontal,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  NodeServicesHealthSection,
  SingleNodeSchematicCard,
} from './ArchitectureSchemaDiagram';

function formatAgo(sec) {
  if (sec === null || sec === undefined) return 'только что';
  if (sec < 5) return 'только что';
  if (sec < 60) return `${sec} сек назад`;
  if (sec < 3600) return `${Math.floor(sec / 60)} мин назад`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} ч назад`;
  return `${Math.floor(sec / 86400)} дн назад`;
}

const INTERVAL_OPTIONS = [
  { value: 15, label: '15 сек' },
  { value: 30, label: '30 сек' },
  { value: 60, label: '60 сек' },
  { value: 0, label: 'Пауза' },
];

const WIZARD_INTERVAL_OPTIONS = [
  { value: 15, label: 'Каждые 15 сек' },
  { value: 30, label: 'Каждые 30 сек' },
  { value: 60, label: 'Каждые 60 сек' },
];

const ExternalServersAgentPanel = ({ onOpenConnectSSH, onNavigateToDataExplorer, focusTarget, onFocusConsumed }) => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Живой интервал отправки данных с подключённых компьютеров (и синхронного обновления экрана)
  const [globalIntervalSec, setGlobalIntervalSec] = useState(30);
  const [countdownSec, setCountdownSec] = useState(15);
  const [tickCounter, setTickCounter] = useState(0);
  const [savingIntervalKey, setSavingIntervalKey] = useState('');
  const [intervalSavedNotice, setIntervalSavedNotice] = useState('');

  // Настройки мастера подключения нового ПК
  const [scriptOs, setScriptOs] = useState('windows'); // 'windows' | 'linux'
  const [wizardIntervalSec, setWizardIntervalSec] = useState(30);
  const [customLabel, setCustomLabel] = useState('');
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [showUrlOverride, setShowUrlOverride] = useState(false);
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

  const applyOverviewPayload = (json) => {
    if (!json) return;
    setData(json);
    if (typeof json.agent_default_interval === 'number') {
      setGlobalIntervalSec(json.agent_default_interval);
      if (json.agent_default_interval > 0) {
        setWizardIntervalSec(json.agent_default_interval);
      }
    }
    if (!customBaseUrl) {
      setCustomBaseUrl(window.location.origin || json.panel_url || '');
    }
  };

  const fetchAgentOverview = async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const resp = await fetch('/api/data-explorer', { headers: authHeaders() });
      if (resp.ok) {
        const json = await resp.json();
        applyOverviewPayload(json);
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

  // Экран опрашивает свежие данные чуть чаще или синхронно с самым быстрым агентом
  const uiPollSec = useMemo(() => {
    if (globalIntervalSec === 0) return 15;
    return Math.min(15, Math.max(5, globalIntervalSec));
  }, [globalIntervalSec]);

  useEffect(() => {
    setCountdownSec(uiPollSec);
  }, [uiPollSec]);

  useEffect(() => {
    const t = setInterval(() => {
      setTickCounter((x) => x + 1);
      setCountdownSec((prev) => {
        if (prev <= 1) {
          fetchAgentOverview(true);
          return uiPollSec;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [uiPollSec]);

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

  useEffect(() => {
    if (loading || !focusTarget || focusTarget.kind !== 'external_server') return;
    const found = externalNodes.find((n) =>
      (focusTarget.rawId && Number(n.id) === Number(focusTarget.rawId)) ||
      n.display_name === focusTarget.name ||
      n.hostname === focusTarget.name ||
      n.label === focusTarget.name
    );
    if (found && found.node_key) {
      setSelectedNodeKey(found.node_key);
    }
    if (onFocusConsumed) onFocusConsumed();
  }, [loading, externalNodes, focusTarget?.ts]);

  const activeNode = useMemo(
    () => externalNodes.find((n) => n.node_key === selectedNodeKey) || externalNodes[0] || null,
    [externalNodes, selectedNodeKey]
  );

  const token = data?.agent_token || '';
  const effectiveBaseUrl = (customBaseUrl || window.location.origin || '').replace(/\/+$/, '');
  const originBase = (window.location.origin || '').replace(/\/+$/, '');

  // Список адресов скрипта (основной домен + прямые резервы по IP :8000 / :8443 / мосту 172.20.0.1)
  const candidateScriptUrls = useMemo(() => {
    if (!token || !effectiveBaseUrl) return [];
    const osSlug = scriptOs === 'windows' ? 'win' : 'linux';
    const basePool = [
      effectiveBaseUrl,
      ...(Array.isArray(data?.panel_candidate_urls) ? data.panel_candidate_urls : []),
    ];
    const seen = new Set();
    const urls = [];
    for (const rawBase of basePool) {
      const cleanBase = String(rawBase || '').trim().replace(/\/+$/, '');
      if (!cleanBase || seen.has(cleanBase)) continue;
      seen.add(cleanBase);
      const params = new URLSearchParams();
      if (wizardIntervalSec !== 30) params.set('loop', String(wizardIntervalSec));
      if (customLabel.trim()) params.set('label', customLabel.trim());
      if (cleanBase === effectiveBaseUrl && effectiveBaseUrl !== originBase) {
        params.set('base_url', effectiveBaseUrl);
      }
      const qs = params.toString();
      urls.push(`${cleanBase}/api/data-explorer/agent/${osSlug}/${encodeURIComponent(token)}${qs ? `?${qs}` : ''}`);
    }
    return urls;
  }, [token, effectiveBaseUrl, originBase, data?.panel_candidate_urls, scriptOs, wizardIntervalSec, customLabel]);

  const scriptUrl = candidateScriptUrls[0] || '';

  const oneLineCommand = useMemo(() => {
    if (!scriptUrl || candidateScriptUrls.length === 0) return '';
    if (scriptOs === 'windows') {
      const psUrls = candidateScriptUrls.map((u) => `'${u.replace(/'/g, '%27')}'`).join(',');
      return (
        `$u=@(${psUrls});$s=$null;$e=@();` +
        `foreach($x in $u){` +
        `if(Get-Command curl.exe -EA 0){$s=(& curl.exe -fsSLk --ssl-no-revoke --noproxy "*" --connect-timeout 6 --max-time 20 $x 2>$null)|Out-String;if($s -notmatch 'bbChunks'){$s=(& curl.exe -fsSLk --ssl-no-revoke --connect-timeout 6 --max-time 20 $x 2>$null)|Out-String}};` +
        `if($s -match 'bbChunks'){break};` +
        `[Net.ServicePointManager]::ServerCertificateValidationCallback={$true};[Net.ServicePointManager]::CheckCertificateRevocationList=$false;[Net.ServicePointManager]::Expect100Continue=$false;` +
        `foreach($p in @(0,3072)){foreach($np in @($true,$false)){try{if($PSVersionTable.PSVersion.Major -ge 6){$a=@{Uri=$x;TimeoutSec=15;SkipCertificateCheck=$true};if($np){$a.NoProxy=$true};$s=[string](irm @a)}else{try{[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]$p}catch{};if($np){[Net.WebRequest]::DefaultWebProxy=New-Object Net.WebProxy}else{[Net.WebRequest]::DefaultWebProxy=[Net.WebRequest]::GetSystemWebProxy()};$s=[string](irm $x -TimeoutSec 15)};if($s -match 'bbChunks'){break}}catch{$e+="$x -> $($_.Exception.Message)"}};if($s -match 'bbChunks' -or $PSVersionTable.PSVersion.Major -ge 6){break}};` +
        `if($s -match 'bbChunks'){break}` +
        `};` +
        `if($s -match 'bbChunks'){iex $s}else{Write-Host ("ByteBurners Agent connection failed:\`n"+(($e|Select-Object -Unique) -join "\`n")) -ForegroundColor Red}`
      );
    }
    if (candidateScriptUrls.length === 1) {
      return `curl -fsSLk --connect-timeout 8 --max-time 25 "${scriptUrl}" | sudo sh`;
    }
    const curlChain = candidateScriptUrls
      .map((u) => `curl -fsSLk --connect-timeout 6 --max-time 20 "${u}"`)
      .join(' || ');
    return `(${curlChain}) | sudo sh`;
  }, [scriptUrl, candidateScriptUrls, scriptOs]);

  const handleCopyCommand = () => {
    if (!oneLineCommand) return;
    navigator.clipboard?.writeText(oneLineCommand);
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 2400);
  };

  const handleDownloadScript = () => {
    if (!scriptUrl) return;
    const sep = scriptUrl.includes('?') ? '&' : '?';
    window.open(`${scriptUrl}${sep}download=1`, '_blank', 'noopener,noreferrer');
  };

  const handleRotateToken = async () => {
    if (!window.confirm('Перевыпустить ключ агента? Ранее подключённые компьютеры со старым ключом перестанут присылать отчёты.')) return;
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

  const handleChangeInterval = async (intervalSeconds, targetNodeKey = null) => {
    const busyKey = targetNodeKey || '__global__';
    setSavingIntervalKey(busyKey);
    if (!targetNodeKey) {
      setGlobalIntervalSec(intervalSeconds);
      if (intervalSeconds > 0) setWizardIntervalSec(intervalSeconds);
    }
    try {
      const resp = await fetch('/api/data-explorer/agent/interval', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          node_key: targetNodeKey,
          interval_seconds: intervalSeconds,
        }),
      });
      if (resp.ok) {
        const resJson = await resp.json();
        if (resJson.overview) {
          applyOverviewPayload(resJson.overview);
        } else {
          await fetchAgentOverview(true);
        }
        const humanTxt = intervalSeconds > 0 ? `каждые ${intervalSeconds} сек` : 'на паузе';
        setIntervalSavedNotice(`Применено: ${humanTxt}`);
        setTimeout(() => setIntervalSavedNotice(''), 2800);
        if (intervalSeconds > 0) {
          setTimeout(() => fetchAgentOverview(true), 2800);
        }
      }
    } catch (_) {
      // ignore
    } finally {
      setSavingIntervalKey('');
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
          applyOverviewPayload(await resp.json());
        }
      } else {
        await fetchAgentOverview(false);
      }
      setTimeout(() => fetchAgentOverview(true), 2500);
      setTimeout(() => {
        fetchAgentOverview(true);
        setRequestingFreshKey('');
      }, 5000);
    } catch (_) {
      setRequestingFreshKey('');
    } finally {
      setRefreshing(false);
    }
  };

  const liveNodeTiming = useMemo(() => {
    if (!activeNode) return { ageSec: 0, nextSec: null, loopSec: 30 };
    const collectedMs = activeNode.collected_at ? new Date(activeNode.collected_at).getTime() : 0;
    const ageSec = collectedMs > 0 ? Math.max(0, Math.floor((Date.now() - collectedMs) / 1000)) : (activeNode.age_seconds || 0);
    const loopSec = Number(
      activeNode.desired_interval_seconds !== undefined && activeNode.desired_interval_seconds !== null
        ? activeNode.desired_interval_seconds
        : (activeNode.agent_loop_seconds ?? 30)
    );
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

  const onlineNodesCount = externalNodes.filter((n) => String(n.status || '').toLowerCase() === 'online').length;
  const problemNodesCount = externalNodes.filter(
    (n) => (n.issues_count || 0) > 0 || (n.services_summary?.failed || 0) > 0
  ).length;

  const snap = activeNode?.guest_snapshot || {};
  const activeServices = Array.isArray(snap.services) ? snap.services : [];
  const activeFailedSvcs = activeServices.filter((s) => s.is_healthy === false);
  const activeIssues = Array.isArray(activeNode?.issues) ? activeNode.issues : [];

  return (
    <div className="panel-container" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* ВЕРХНЯЯ ПАНЕЛЬ УПРАВЛЕНИЯ И ЧАСТОТЫ ОТПРАВКИ */}
      <div className="ext-top-bar">
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
          {externalNodes.length > 0 ? (
            <>
              <span className="badge" style={{ fontSize: '0.86rem', padding: '6px 12px' }}>
                <Server size={14} /> Подключено: <strong>{externalNodes.length}</strong>
              </span>
              <span className="badge badge-success" style={{ fontSize: '0.86rem', padding: '6px 12px' }}>
                В сети: <strong>{onlineNodesCount}</strong>
              </span>
              {problemNodesCount > 0 ? (
                <span className="badge badge-danger" style={{ fontSize: '0.86rem', padding: '6px 12px' }}>
                  <AlertTriangle size={14} /> С ошибками: <strong>{problemNodesCount}</strong>
                </span>
              ) : (
                <span className="badge badge-success" style={{ fontSize: '0.86rem', padding: '6px 12px' }}>
                  <CheckCircle2 size={14} /> Все службы в норме
                </span>
              )}
            </>
          ) : (
            <div style={{ fontSize: '0.94rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
              Подключите любой компьютер на Windows или Linux одной командой — данные начнут поступать автоматически
            </div>
          )}

          {intervalSavedNotice && (
            <span className="badge badge-success" style={{ fontSize: '0.82rem', padding: '5px 10px' }}>
              <Check size={12} /> {intervalSavedNotice}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
          {/* Пульт управления интервалом автоотправки со всех ПК */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
              <Clock size={16} style={{ color: 'var(--accent-primary)' }} />
              Автоотправка:
            </span>
            <div className="ext-interval-group">
              {INTERVAL_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`ext-interval-btn ${globalIntervalSec === opt.value ? 'active' : ''}`}
                  disabled={savingIntervalKey === '__global__'}
                  onClick={() => handleChangeInterval(opt.value, null)}
                >
                  {opt.label}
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
            className={showGenerator && externalNodes.length > 0 ? 'btn btn-secondary' : 'btn btn-secondary'}
            onClick={() => setShowGenerator((v) => !v)}
          >
            <Plus size={16} />
            {showGenerator ? 'Скрыть подключение' : 'Подключить компьютер'}
          </button>

          {onOpenConnectSSH && (
            <button type="button" className="btn btn-secondary" onClick={onOpenConnectSSH}>
              <Link2 size={16} /> По SSH
            </button>
          )}
        </div>
      </div>

      {/* КРАСИВЫЙ 3-ШАГОВЫЙ МАСТЕР ПОДКЛЮЧЕНИЯ НОВОГО КОМПЬЮТЕРА */}
      {showGenerator && (
        <div className="ext-wizard-card">
          <div className="ext-wizard-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
              <div
                style={{
                  width: '42px',
                  height: '42px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--accent-primary)',
                  color: '#ffffff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                  boxShadow: 'var(--shadow-sm)',
                }}
              >
                <Terminal size={20} />
              </div>
              <div>
                <div style={{ fontWeight: 800, fontSize: '1.08rem', color: 'var(--text-heading)' }}>
                  Подключение внешнего компьютера или сервера
                </div>
                <div style={{ fontSize: '0.88rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                  Вставьте одну команду — компьютер сам запустит фоновый агент и будет присылать данные по таймеру
                </div>
              </div>
            </div>

            <div className="explorer-seg-tabs">
              <button
                type="button"
                className={`explorer-seg-tab ${scriptOs === 'windows' ? 'active' : ''}`}
                onClick={() => setScriptOs('windows')}
              >
                <Monitor size={16} /> Windows / Hyper-V
              </button>
              <button
                type="button"
                className={`explorer-seg-tab ${scriptOs === 'linux' ? 'active' : ''}`}
                onClick={() => setScriptOs('linux')}
              >
                <Server size={16} /> Linux / macOS / Proxmox
              </button>
            </div>
          </div>

          <div className="ext-wizard-body">
            {/* ШАГ 1: ИНТЕРВАЛ И ИМЯ */}
            <div className="ext-step-box">
              <div className="ext-step-header">
                <span className="ext-step-num">1</span>
                <span>Выберите начальный интервал отправки и подпись компьютера</span>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '16px', alignItems: 'start' }}>
                <div>
                  <div style={{ fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '8px' }}>
                    Как часто компьютер должен присылать свежие данные:
                  </div>
                  <div className="ext-interval-group" style={{ background: 'var(--bg-surface)' }}>
                    {WIZARD_INTERVAL_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`ext-interval-btn ${wizardIntervalSec === opt.value ? 'active' : ''}`}
                        onClick={() => {
                          setWizardIntervalSec(opt.value);
                          handleChangeInterval(opt.value, null);
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '6px' }}>
                    Частоту можно менять прямо в панели в любой момент — перезапускать скрипт на ПК не нужно.
                  </div>
                </div>

                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <span style={{ fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                      Название компьютера в панели (необязательно):
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowUrlOverride((v) => !v)}
                      style={{
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        fontSize: '0.78rem',
                        color: 'var(--accent-primary)',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        fontWeight: 600,
                      }}
                    >
                      <SlidersHorizontal size={12} />
                      {showUrlOverride ? 'Скрыть адрес панели' : 'Адрес панели'}
                    </button>
                  </div>

                  <input
                    type="text"
                    className="form-control"
                    style={{ background: 'var(--bg-surface)' }}
                    placeholder="Например: Офисный ПК, Сервер 1С, Контроллер домена"
                    value={customLabel}
                    onChange={(e) => setCustomLabel(e.target.value)}
                  />

                  {showUrlOverride && (
                    <div style={{ marginTop: '10px' }}>
                      <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                        Адрес этой панели (меняйте только если внешний ПК подключается по локальному IP):
                      </div>
                      <input
                        type="text"
                        className="form-control"
                        style={{ background: 'var(--bg-surface)' }}
                        value={customBaseUrl}
                        onChange={(e) => setCustomBaseUrl(e.target.value)}
                        placeholder="https://home.merch-tu.ru"
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* ШАГ 2: КОМАНДА И СКАЧИВАНИЕ СКРИПТА */}
            <div className="ext-step-box">
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                <div className="ext-step-header">
                  <span className="ext-step-num">2</span>
                  <span>
                    {scriptOs === 'windows'
                      ? 'Откройте PowerShell от имени Администратора на другом ПК и вставьте команду'
                      : 'Откройте Терминал на Mac или Linux-сервере и выполните команду'}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={handleRotateToken}
                  disabled={rotatingToken}
                  title="Перевыпустить секретный ключ подключения"
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--text-muted)',
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                  }}
                >
                  <Key size={14} /> Сменить ключ агента
                </button>
              </div>

              <div className="ext-cmd-row">
                <div className="ext-cmd-code" title={oneLineCommand}>
                  {oneLineCommand}
                </div>

                <button type="button" className="btn btn-primary" onClick={handleCopyCommand}>
                  {copiedCmd ? (
                    <>
                      <Check size={16} /> Скопировано!
                    </>
                  ) : (
                    <>
                      <Copy size={16} /> Скопировать команду
                    </>
                  )}
                </button>

                <button type="button" className="btn btn-secondary" onClick={handleDownloadScript}>
                  <Download size={16} /> Скачать {scriptOs === 'windows' ? 'install.ps1' : 'install.sh'}
                </button>
              </div>

              <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                {scriptOs === 'windows' ? (
                  <>
                    Если удобнее файлом: нажмите <strong>«Скачать install.ps1»</strong> и запустите его в PowerShell от Администратора:{' '}
                    <code style={{ padding: '2px 7px', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-sm)', fontFamily: 'var(--font-mono)' }}>
                      powershell -ExecutionPolicy Bypass -File .\install.ps1
                    </code>
                  </>
                ) : (
                  <>
                    Если скачали файл <strong>install.sh</strong>, запустите его командой:{' '}
                    <code style={{ padding: '2px 7px', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-sm)', fontFamily: 'var(--font-mono)' }}>
                      sudo sh ./install.sh
                    </code>
                  </>
                )}
              </div>
            </div>

            {/* ШАГ 3: НАГЛЯДНО ЧТО ДЕЛАЕТ СКРИПТ */}
            <div className="ext-benefits-grid">
              <div className="ext-benefit-item">
                <CheckCircle2 size={18} style={{ color: 'var(--status-success)', flexShrink: 0, marginTop: '1px' }} />
                <div>
                  <strong style={{ color: 'var(--text-heading)', display: 'block', marginBottom: '2px' }}>
                    Сам работает в фоне
                  </strong>
                  Прописывается в системный автозапуск — после ввода команды окно можно закрыть, связь сохранится даже после перезагрузки.
                </div>
              </div>

              <div className="ext-benefit-item">
                <Clock size={18} style={{ color: 'var(--accent-primary)', flexShrink: 0, marginTop: '1px' }} />
                <div>
                  <strong style={{ color: 'var(--text-heading)', display: 'block', marginBottom: '2px' }}>
                    Настройка 15 / 30 / 60 сек в панели
                  </strong>
                  Переключайте частоту отправки или ставьте на паузу прямо на этом экране — компьютер сам подхватит настройку за пару секунд.
                </div>
              </div>

              <div className="ext-benefit-item">
                <Activity size={18} style={{ color: 'var(--status-success)', flexShrink: 0, marginTop: '1px' }} />
                <div>
                  <strong style={{ color: 'var(--text-heading)', display: 'block', marginBottom: '2px' }}>
                    Ресурсы, службы и ошибки
                  </strong>
                  Показывает нагрузку CPU/ОЗУ/дисков, контейнеры Docker, виртуалки Hyper-V, все внутренние службы с портами и причины сбоев.
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* СПИСОК ПОДКЛЮЧЁННЫХ СЕРВЕРОВ И КАРТОЧКА ДЕТАЛЕЙ */}
      {externalNodes.length === 0 ? (
        <div className="glass-card" style={{ padding: '44px 24px', textAlign: 'center' }}>
          <Monitor size={44} style={{ color: 'var(--text-muted)', marginBottom: '12px' }} />
          <h3 className="section-title" style={{ justifyContent: 'center', fontSize: '1.12rem', marginBottom: '6px' }}>
            Ожидание первого внешнего компьютера
          </h3>
          <p className="text-muted" style={{ maxWidth: '540px', margin: '0 auto', fontSize: '0.92rem', lineHeight: 1.5 }}>
            Как только вы выполните команду из шага 2 на другом компьютере или сервере, он автоматически появится здесь со всеми службами, дисками и живым таймером.
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          {/* СЕТКА КАРТОЧЕК ПОДКЛЮЧЁННЫХ КОМПЬЮТЕРОВ */}
          <div className="ext-server-grid">
            {externalNodes.map((node) => {
              const isSel = activeNode?.node_key === node.node_key;
              const errCount = (node.issues_count || 0) + (node.services_summary?.failed || 0);
              const hasErr = errCount > 0;
              const nodeSnap = node.guest_snapshot || {};
              const osName = nodeSnap.os_info?.os_name || (node.os_family === 'windows' ? 'Windows Server' : 'Linux');
              const cpuPct = Math.round(Number(node.live_cpu_pct ?? nodeSnap.os_info?.cpu_usage_pct ?? 0));
              const ramTotalMb = Number(nodeSnap.os_info?.ram_total_mb || (node.memory_gb ? node.memory_gb * 1024 : 0));
              const ramUsedMb = Number(node.live_ram_mb ?? nodeSnap.os_info?.ram_used_mb ?? 0);
              const ramPct = ramTotalMb > 0 ? Math.min(100, Math.round((ramUsedMb / ramTotalMb) * 100)) : 0;
              const nodeLoop = Number(
                node.desired_interval_seconds !== undefined && node.desired_interval_seconds !== null
                  ? node.desired_interval_seconds
                  : (node.agent_loop_seconds ?? 30)
              );
              const colMs = node.collected_at ? new Date(node.collected_at).getTime() : 0;
              const ageS = colMs > 0 ? Math.max(0, Math.floor((Date.now() - colMs) / 1000)) : (node.age_seconds || 0);

              return (
                <div
                  key={node.node_key}
                  onClick={() => setSelectedNodeKey(node.node_key)}
                  className={`ext-server-card ${isSel ? 'selected' : ''} ${hasErr ? 'has-error' : ''}`}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
                      <div
                        style={{
                          width: '38px',
                          height: '38px',
                          borderRadius: 'var(--radius-md)',
                          background: hasErr ? 'var(--status-danger-bg)' : 'var(--accent-primary-light)',
                          color: hasErr ? 'var(--status-danger)' : 'var(--accent-primary)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                        }}
                      >
                        <Monitor size={20} />
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 800, fontSize: '1rem', color: 'var(--text-heading)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {node.name}
                        </div>
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {osName}
                        </div>
                      </div>
                    </div>

                    {hasErr ? (
                      <span className="badge badge-danger">Ошибок: {node.issues_count || errCount}</span>
                    ) : (
                      <span className="badge badge-success">Исправен</span>
                    )}
                  </div>

                  {/* Компактные индикаторы CPU и Памяти */}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                    <div style={{ padding: '8px 10px', background: 'var(--bg-surface-hover)', borderRadius: 'var(--radius-sm)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', marginBottom: '4px' }}>
                        <span style={{ color: 'var(--text-secondary)' }}>Процессор</span>
                        <strong style={{ color: 'var(--text-heading)' }}>{cpuPct}%</strong>
                      </div>
                      <div className="progress-track" style={{ height: '5px' }}>
                        <div className="progress-fill primary" style={{ width: `${Math.max(3, cpuPct)}%` }} />
                      </div>
                    </div>

                    <div style={{ padding: '8px 10px', background: 'var(--bg-surface-hover)', borderRadius: 'var(--radius-sm)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', marginBottom: '4px' }}>
                        <span style={{ color: 'var(--text-secondary)' }}>Память</span>
                        <strong style={{ color: 'var(--text-heading)' }}>{ramPct}%</strong>
                      </div>
                      <div className="progress-track" style={{ height: '5px' }}>
                        <div className="progress-fill primary" style={{ width: `${Math.max(3, ramPct)}%` }} />
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.8rem', color: 'var(--text-secondary)', paddingTop: '2px' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '7px' }}>
                      <span className={`ext-live-dot ${node.source === 'agent' && nodeLoop <= 0 ? 'paused' : ''}`} />
                      {formatAgo(ageS)}
                    </span>
                    <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                      {node.primary_ip || 'без IP'}
                      {node.source === 'agent' && (
                        <span style={{ color: 'var(--accent-primary)', marginLeft: '8px' }}>
                          · {nodeLoop > 0 ? `каждые ${nodeLoop}с` : 'пауза'}
                        </span>
                      )}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* ПУЛЬТ УПРАВЛЕНИЯ И ДЕТАЛИ ВЫБРАННОГО СЕРВЕРА */}
          {activeNode && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div
                className="glass-card"
                style={{
                  padding: '16px 20px',
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '14px',
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '14px' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800, fontSize: '1.04rem', color: 'var(--text-heading)' }}>
                      <span>{activeNode.name}</span>
                      {activeNode.primary_ip && (
                        <code style={{ fontSize: '0.82rem', fontWeight: 600, padding: '2px 8px', background: 'var(--bg-surface-hover)', borderRadius: 'var(--radius-sm)' }}>
                          {activeNode.primary_ip}
                        </code>
                      )}
                    </div>
                    <div style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', marginTop: '3px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
                      <span>Последний отчёт: <strong>{formatAgo(liveNodeTiming.ageSec)}</strong></span>
                      {activeNode.source === 'agent' && (
                        liveNodeTiming.loopSec > 0 ? (
                          <span style={{ color: 'var(--status-success)', fontWeight: 600 }}>
                            · Следующая автоотправка ~через {liveNodeTiming.nextSec} сек
                          </span>
                        ) : (
                          <span style={{ color: 'var(--status-warning)', fontWeight: 600 }}>
                            · Автоотправка сейчас на паузе
                          </span>
                        )
                      )}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
                  {/* Персональный переключатель 15 / 30 / 60 сек / Пауза для этого сервера */}
                  {activeNode.source === 'agent' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                        Интервал ПК:
                      </span>
                      <div className="ext-interval-group">
                        {INTERVAL_OPTIONS.map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            className={`ext-interval-btn ${liveNodeTiming.loopSec === opt.value ? 'active' : ''}`}
                            disabled={savingIntervalKey === activeNode.node_key}
                            onClick={() => handleChangeInterval(opt.value, activeNode.node_key)}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => handleTriggerFreshCollect(activeNode.node_key)}
                    disabled={refreshing || requestingFreshKey === activeNode.node_key}
                  >
                    <RefreshCw size={14} className={requestingFreshKey === activeNode.node_key ? 'spin' : ''} />
                    {requestingFreshKey === activeNode.node_key ? 'Запрашиваем...' : 'Запросить сейчас'}
                  </button>

                  {onNavigateToDataExplorer && (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={onNavigateToDataExplorer}>
                      <Layers size={14} /> В общей схеме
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

              {/* 4 СЕГМЕНТИРОВАННЫЕ ВКЛАДКИ ВЫБРАННОГО СЕРВЕРА */}
              <div className="explorer-seg-tabs" style={{ width: 'fit-content' }}>
                <button
                  type="button"
                  className={`explorer-seg-tab ${activeTab === 'overview' ? 'active' : ''}`}
                  onClick={() => setActiveTab('overview')}
                >
                  <Layers size={16} /> Обзор системы
                </button>
                <button
                  type="button"
                  className={`explorer-seg-tab ${activeTab === 'services' ? 'active' : ''}`}
                  onClick={() => setActiveTab('services')}
                >
                  <Activity size={16} /> Службы и порты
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
                  <AlertTriangle size={16} /> Журнал ошибок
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
                      <HardDrive size={18} style={{ color: 'var(--accent-primary)' }} /> Диски, разделы и общие папки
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
                      <Globe size={18} style={{ color: 'var(--status-success)' }} /> Сетевые адаптеры и прослушиваемые порты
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
