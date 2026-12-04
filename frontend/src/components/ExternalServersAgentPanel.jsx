import React, { useState, useEffect, useMemo } from 'react';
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
  X,
} from 'lucide-react';
import Portal from './Portal';
import { SingleNodeSchematicCard } from './ArchitectureSchemaDiagram';

const ExternalServersAgentPanel = ({ onOpenConnectSSH, onNavigateToDataExplorer }) => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Настройки генератора скрипта
  const [scriptOs, setScriptOs] = useState('windows'); // 'windows' | 'linux'
  const [loopMode, setLoopMode] = useState('once'); // 'once' | 'loop30'
  const [customLabel, setCustomLabel] = useState('');
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [rotatingToken, setRotatingToken] = useState(false);

  const [selectedNodeKey, setSelectedNodeKey] = useState(null);
  const [inspectorNode, setInspectorNode] = useState(null);
  const [inspectorTab, setInspectorTab] = useState('schema');

  const fetchAgentOverview = async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const resp = await fetch('/api/data-explorer');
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
    const timer = setInterval(() => fetchAgentOverview(true), 6000);
    return () => clearInterval(timer);
  }, []);

  const externalNodes = useMemo(() => {
    return (data?.nodes || []).filter((n) => n.source === 'agent' || n.source === 'external');
  }, [data]);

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

  const scriptUrl = useMemo(() => {
    if (!token || !effectiveBaseUrl) return '';
    const ext = scriptOs === 'windows' ? 'install.ps1' : 'install.sh';
    const params = new URLSearchParams();
    params.set('token', token);
    if (loopMode === 'loop30') params.set('loop', '30');
    if (customLabel.trim()) params.set('label', customLabel.trim());
    params.set('base_url', effectiveBaseUrl);
    return `${effectiveBaseUrl}/api/data-explorer/agent/${ext}?${params.toString()}`;
  }, [token, effectiveBaseUrl, scriptOs, loopMode, customLabel]);

  const oneLineCommand = useMemo(() => {
    if (!scriptUrl) return '';
    if (scriptOs === 'windows') {
      return `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force; [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; [System.Net.ServicePointManager]::ServerCertificateValidationCallback = {$true}; irm "${scriptUrl}" | iex`;
    }
    return `curl -fsSLk "${scriptUrl}" | sh`;
  }, [scriptUrl, scriptOs]);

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
      const resp = await fetch('/api/data-explorer/agent/token/rotate', { method: 'POST' });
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
      await fetch(`/api/data-explorer/agent/nodes/${encodeURIComponent(node.node_key)}`, { method: 'DELETE' });
    } else if (node.source === 'external' && node.id) {
      await fetch(`/api/external-servers/${encodeURIComponent(node.id)}`, { method: 'DELETE' });
    }
    fetchAgentOverview(false);
  };

  const handleProbeSSH = async (nodeKey) => {
    setRefreshing(true);
    try {
      const resp = await fetch('/api/data-explorer/collect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_key: nodeKey }),
      });
      if (resp.ok) {
        setData(await resp.json());
      }
    } finally {
      setRefreshing(false);
    }
  };

  const totalExternalIssues = externalNodes.reduce((acc, n) => acc + (n.issues_count || 0), 0);

  if (loading && !data) {
    return (
      <div className="panel-container">
        <div style={{ display: 'flex', justifyContent: 'center', padding: '90px 0' }}>
          <div className="spinner" />
        </div>
      </div>
    );
  }

  return (
    <div className="panel-container" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      <div className="panel-header" style={{ flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <p className="panel-subtitle">
            Запустите одну команду на любом другом компьютере или сервере (Windows + Hyper-V, Ubuntu, Linux, Proxmox) — он сам соберёт всю внутреннюю схему и покажет, где именно ошибка
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
          {onOpenConnectSSH && (
            <button type="button" className="btn btn-secondary" onClick={onOpenConnectSSH}>
              <Link2 size={16} /> Подключить по SSH
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => fetchAgentOverview(false)}
            disabled={refreshing}
          >
            <RefreshCw size={16} className={refreshing ? 'spin' : ''} />
            Обновить данные
          </button>
        </div>
      </div>

      {/* БЛОК 1: ГЕНЕРАТОР СКРИПТА ДЛЯ ЗАПУСКА НА ДРУГОМ КОМПЬЮТЕРЕ */}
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
              <div style={{ fontWeight: 800, fontSize: '1rem', color: 'var(--text-heading)' }}>
                Скрипт сбора схемы и поиска ошибок для другого компьютера
              </div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                Работает даже за NAT / роутером без белого IP: компьютер сам отправляет схему и журнал сбоев на ваш хостинг
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            <button
              type="button"
              className={scriptOs === 'windows' ? 'btn btn-primary' : 'btn btn-secondary'}
              style={{ padding: '6px 12px', fontSize: '0.8rem' }}
              onClick={() => setScriptOs('windows')}
            >
              Windows 10/11 / Server / Hyper-V (PowerShell)
            </button>
            <button
              type="button"
              className={scriptOs === 'linux' ? 'btn btn-primary' : 'btn btn-secondary'}
              style={{ padding: '6px 12px', fontSize: '0.8rem' }}
              onClick={() => setScriptOs('linux')}
            >
              Ubuntu / Linux / Proxmox / macOS (Bash)
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(270px, 1fr))', gap: '12px' }}>
          <div className="input-group" style={{ marginBottom: 0 }}>
            <label className="input-label">Режим работы скрипта</label>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button
                type="button"
                className={loopMode === 'once' ? 'btn btn-primary' : 'btn btn-secondary'}
                style={{ flex: 1, padding: '7px 8px', fontSize: '0.78rem', whiteSpace: 'nowrap' }}
                onClick={() => setLoopMode('once')}
              >
                Разовый слепок
              </button>
              <button
                type="button"
                className={loopMode === 'loop30' ? 'btn btn-primary' : 'btn btn-secondary'}
                style={{ flex: 1, padding: '7px 8px', fontSize: '0.78rem', whiteSpace: 'nowrap' }}
                onClick={() => setLoopMode('loop30')}
              >
                Мониторинг 30 сек
              </button>
            </div>
          </div>

          <div className="input-group" style={{ marginBottom: 0 }}>
            <label className="input-label">Название компьютера в панели (необязательно)</label>
            <input
              type="text"
              className="form-control"
              placeholder="Например: Мой Hyper-V сервер / Рабочий ПК"
              value={customLabel}
              onChange={(e) => setCustomLabel(e.target.value)}
            />
          </div>

          <div className="input-group" style={{ marginBottom: 0 }}>
            <label className="input-label">Адрес этой панели хостинга (куда слать отчёт)</label>
            <input
              type="text"
              className="form-control"
              value={customBaseUrl}
              onChange={(e) => setCustomBaseUrl(e.target.value)}
              placeholder="https://unic.byteburners.ru"
            />
          </div>
        </div>

        {/* Готовая однострочная команда для вставки в терминал другого ПК */}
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
                ? 'Откройте PowerShell от имени Администратора на другом ПК/сервере и вставьте команду:'
                : 'Откройте терминал на другом Linux/Ubuntu/Proxmox сервере и выполните команду:'}
            </span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <button
                type="button"
                className="btn btn-primary"
                style={{ padding: '4px 12px', fontSize: '0.76rem' }}
                onClick={handleCopyCommand}
              >
                {copiedCmd ? <><Check size={14} /> Скопировано!</> : <><Copy size={14} /> Скопировать команду</>}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ padding: '4px 10px', fontSize: '0.76rem' }}
                onClick={handleDownloadScript}
              >
                <Download size={14} /> Скачать {scriptOs === 'windows' ? '.ps1' : '.sh'}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ padding: '4px 10px', fontSize: '0.76rem' }}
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
              fontSize: '0.79rem',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
              lineHeight: 1.45,
            }}
          >
            {oneLineCommand}
          </pre>
          {scriptOs === 'windows' && (
            <div style={{ fontSize: '0.73rem', color: '#94a3b8', borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '6px' }}>
              Если ПК без прямого интернета и вы скачали файл <code>install.ps1</code>, запустите его в PowerShell от Администратора командой:{' '}
              <code style={{ color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>powershell -ExecutionPolicy Bypass -File .\install.ps1</code>
            </div>
          )}
        </div>
      </div>

      {/* БЛОК 2: СПИСОК ПОДКЛЮЧЁННЫХ ВНЕШНИХ КОМПЬЮТЕРОВ, ИХ ВИЗУАЛЬНАЯ СХЕМА И ГДЕ ОШИБКА */}
      {externalNodes.length === 0 ? (
        <div className="glass-card" style={{ padding: '48px 20px', textAlign: 'center' }}>
          <Server size={44} style={{ color: 'var(--text-muted)', marginBottom: '12px' }} />
          <h3 className="section-title" style={{ justifyContent: 'center' }}>
            Ожидание первого подключения внешнего компьютера или сервера
          </h3>
          <p className="text-muted" style={{ maxWidth: '580px', margin: '0 auto', fontSize: '0.86rem' }}>
            Скопируйте команду выше и выполните её в PowerShell или терминале на другом компьютере. Сразу после выполнения здесь автоматически появится полная схема его устройства (включая Hyper-V и диски) и точная диагностика ошибок.
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* Переключатель между подключёнными внешними машинами */}
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              {externalNodes.map((node) => {
                const isSel = activeNode?.node_key === node.node_key;
                const hasErr = (node.issues_count || 0) > 0;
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
                        ⚠ {node.issues_count}
                      </span>
                    ) : (
                      <span style={{ color: 'var(--status-success)', fontSize: '0.75rem' }}>● ОК</span>
                    )}
                  </button>
                );
              })}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.8rem' }}>
              <span>
                Всего внешних машин: <strong>{externalNodes.length}</strong> · Ошибок: <strong style={{ color: totalExternalIssues > 0 ? 'var(--status-danger)' : 'var(--status-success)' }}>{totalExternalIssues}</strong>
              </span>
              {onNavigateToDataExplorer && (
                <button type="button" className="btn btn-secondary" style={{ padding: '5px 10px', fontSize: '0.76rem' }} onClick={onNavigateToDataExplorer}>
                  <Layers size={14} /> На общей схеме хостинга
                </button>
              )}
            </div>
          </div>

          {/* Выбранный внешний сервер: сводка ошибок + полная визуальная блок-схема */}
          {activeNode && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div
                className="glass-card"
                style={{
                  padding: '14px 18px',
                  borderLeft: `4px solid ${(activeNode.issues_count || 0) > 0 ? 'var(--status-danger)' : 'var(--status-success)'}`,
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '12px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  {(activeNode.issues_count || 0) > 0 ? (
                    <AlertTriangle size={20} style={{ color: 'var(--status-danger)' }} />
                  ) : (
                    <CheckCircle2 size={20} style={{ color: 'var(--status-success)' }} />
                  )}
                  <div>
                    <div style={{ fontWeight: 800, fontSize: '0.95rem', color: 'var(--text-heading)' }}>
                      {(activeNode.issues_count || 0) > 0
                        ? `На компьютере «${activeNode.name}» обнаружено проблем: ${activeNode.issues_count} (выделены красным на схеме ниже)`
                        : `Компьютер «${activeNode.name}» исправен — сбоев служб, дисков и гипервизора не обнаружено`}
                    </div>
                    <div style={{ fontSize: '0.77rem', color: 'var(--text-secondary)' }}>
                      ОС: <strong>{activeNode.guest_snapshot?.os_info?.os_name || activeNode.os_type}</strong>
                      {activeNode.collected_at ? ` · Последний отчёт: ${new Date(activeNode.collected_at).toLocaleString('ru-RU')}` : ''}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ padding: '6px 12px', fontSize: '0.78rem', color: 'var(--status-danger)' }}
                  onClick={() => handleDeleteNode(activeNode)}
                >
                  <Trash2 size={14} /> Удалить из списка
                </button>
              </div>

              {/* Полная развёрнутая визуальная схема внешнего компьютера/сервера */}
              <SingleNodeSchematicCard
                node={activeNode}
                onSelectNode={(n) => {
                  setInspectorNode(n);
                  setInspectorTab('layers');
                }}
                onProbeNode={activeNode.source === 'external' ? handleProbeSSH : null}
                probing={refreshing}
                expanded
              />
            </div>
          )}
        </div>
      )}

      {/* Выдвижной детальный инспектор узла прямо во вкладке «Внешние серверы» */}
      {inspectorNode && (
        <Portal>
          <div className="slide-over-overlay" onClick={() => setInspectorNode(null)}>
            <div
              className="slide-over-content"
              style={{ maxWidth: '860px', width: '100%' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="slide-over-header">
                <div style={{ minWidth: 0 }}>
                  <h3 style={{ margin: 0, fontSize: '1.06rem', color: 'var(--text-heading)' }}>
                    Детальный инспектор узла: {inspectorNode.name}
                  </h3>
                  <div style={{ fontSize: '0.77rem', color: 'var(--text-secondary)', marginTop: '3px' }}>
                    {inspectorNode.guest_snapshot?.os_info?.os_name || inspectorNode.os_type} · IP: {inspectorNode.primary_ip || '—'}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-close"
                  onClick={() => setInspectorNode(null)}
                  aria-label="Закрыть"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="slide-over-body" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', borderBottom: '1px solid var(--border-default)', paddingBottom: '10px' }}>
                  {[
                    { id: 'layers', label: 'Слои, ОС и роли' },
                    { id: 'storage', label: `Диски и шары (${(inspectorNode.guest_snapshot?.filesystems || []).length})` },
                    { id: 'network', label: `Сеть и порты (${(inspectorNode.guest_snapshot?.listening_ports || []).length})` },
                    { id: 'services', label: `Службы и процессы (${(inspectorNode.guest_snapshot?.services || []).length})` },
                    { id: 'schema', label: `Полная схема (${inspectorNode.issues_count || 0} ошибок)` },
                  ].map((tb) => (
                    <button
                      key={tb.id}
                      type="button"
                      className={inspectorTab === tb.id ? 'btn btn-primary' : 'btn btn-secondary'}
                      style={{ padding: '6px 12px', fontSize: '0.78rem' }}
                      onClick={() => setInspectorTab(tb.id)}
                    >
                      {tb.label}
                    </button>
                  ))}
                </div>

                {inspectorTab === 'schema' && <SingleNodeSchematicCard node={inspectorNode} expanded />}

                {inspectorTab === 'layers' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    {(inspectorNode.architecture_layers || []).map((l, idx) => (
                      <div
                        key={idx}
                        style={{
                          padding: '10px 12px',
                          background: 'var(--bg-surface-hover)',
                          border: '1px solid var(--border-default)',
                          borderLeft: '3px solid var(--accent-primary)',
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        <div style={{ fontWeight: 700, fontSize: '0.82rem', color: 'var(--text-heading)' }}>{l.layer}</div>
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '2px' }}>{l.summary}</div>
                      </div>
                    ))}
                    {inspectorNode.guest_snapshot?.os_info && (
                      <div
                        style={{
                          padding: '14px',
                          background: 'var(--bg-surface)',
                          border: '1px solid var(--border-default)',
                          borderRadius: 'var(--radius-sm)',
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                          gap: '10px',
                          fontSize: '0.8rem',
                        }}
                      >
                        <div><span className="text-muted">ОС: </span><strong>{inspectorNode.guest_snapshot.os_info.os_name}</strong></div>
                        <div><span className="text-muted">Процессор: </span><strong>{inspectorNode.guest_snapshot.os_info.cpu_model}</strong> ({inspectorNode.guest_snapshot.os_info.cpu_logical} потоков)</div>
                        <div><span className="text-muted">Память: </span><strong>{inspectorNode.guest_snapshot.os_info.ram_used_mb} / {inspectorNode.guest_snapshot.os_info.ram_total_mb} МБ ({inspectorNode.guest_snapshot.os_info.ram_usage_pct}%)</strong></div>
                        <div><span className="text-muted">Домен / Роль: </span><strong>{inspectorNode.guest_snapshot.os_info.domain_role || '—'} ({inspectorNode.guest_snapshot.os_info.domain || 'WORKGROUP'})</strong></div>
                        <div><span className="text-muted">Загрузчик: </span><strong>{inspectorNode.guest_snapshot.os_info.boot_mode || '—'}</strong></div>
                        <div><span className="text-muted">Ядро / Build: </span><code>{inspectorNode.guest_snapshot.os_info.kernel}</code></div>
                      </div>
                    )}
                    {(inspectorNode.guest_snapshot?.roles || []).length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                        {inspectorNode.guest_snapshot.roles.map((r, ri) => (
                          <span key={ri} className="badge" style={{ padding: '4px 9px', fontSize: '0.76rem' }}>
                            {r.display_name || r.name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {inspectorTab === 'storage' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '0.8rem' }}>
                    {(inspectorNode.guest_snapshot?.block_devices || []).map((bd, bi) => (
                      <div key={bi} style={{ padding: '9px 12px', background: 'var(--bg-surface-hover)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', fontFamily: 'var(--font-mono)' }}>
                        <strong>💽 {bd.name}</strong> · {bd.model} · {bd.size_gb} ГБ · {bd.bus} · <strong>{bd.health}</strong>
                      </div>
                    ))}
                    {(inspectorNode.guest_snapshot?.filesystems || []).map((fs, fi) => (
                      <div key={fi} style={{ padding: '10px 12px', background: 'var(--bg-surface)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', fontFamily: 'var(--font-mono)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                          <strong>{fs.mount || fs.device} ({fs.fstype}{fs.label ? ` · ${fs.label}` : ''})</strong>
                          <span>{fs.used_gb} / {fs.total_gb} ГБ ({fs.used_pct}%)</span>
                        </div>
                        <div className="progress-track" style={{ height: '5px' }}>
                          <div className="progress-fill primary" style={{ width: `${Math.min(100, Math.max(2, fs.used_pct || 0))}%` }} />
                        </div>
                      </div>
                    ))}
                    {(inspectorNode.guest_snapshot?.smb_shares || []).length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', fontFamily: 'var(--font-mono)', fontSize: '0.76rem' }}>
                        {inspectorNode.guest_snapshot.smb_shares.map((sh, si) => (
                          <span key={si} style={{ padding: '4px 8px', background: 'var(--bg-surface-hover)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                            📂 \\{inspectorNode.name}\{sh.name} → {sh.path}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {inspectorTab === 'network' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', fontFamily: 'var(--font-mono)', fontSize: '0.77rem' }}>
                    {(inspectorNode.guest_snapshot?.guest_interfaces || []).map((ifc, ii) => (
                      <div key={ii} style={{ padding: '9px 12px', background: 'var(--bg-surface-hover)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                        <strong>🔌 {ifc.name}</strong>
                        <span className="text-muted">({ifc.description})</span>
                        {(ifc.ips || []).map((ip, ipi) => <strong key={ipi} style={{ color: 'var(--accent-primary)' }}>{ip}</strong>)}
                        {(ifc.gateways || []).length > 0 && <span>GW: {ifc.gateways.join(', ')}</span>}
                        {(ifc.dns_servers || []).length > 0 && <span>DNS: {ifc.dns_servers.join(', ')}</span>}
                        {ifc.mac && <span style={{ marginLeft: 'auto', color: 'var(--text-muted)' }}>{ifc.mac}</span>}
                      </div>
                    ))}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '6px' }}>
                      {(inspectorNode.guest_snapshot?.listening_ports || []).map((p, pi) => (
                        <div key={pi} style={{ padding: '6px 10px', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-sm)', display: 'flex', justifyContent: 'space-between' }}>
                          <span>{String(p.proto || 'tcp').toUpperCase()} {p.address}:<strong>{p.port}</strong></span>
                          <span style={{ color: 'var(--accent-primary)' }}>{p.process}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {inspectorTab === 'services' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '6px', fontSize: '0.76rem' }}>
                      {(inspectorNode.guest_snapshot?.services || []).map((sv, si) => (
                        <div key={si} style={{ padding: '7px 10px', background: 'var(--bg-surface-hover)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-sm)' }}>
                          <div style={{ fontWeight: 700, fontFamily: 'var(--font-mono)' }}>{sv.name}</div>
                          <div className="text-muted" style={{ fontSize: '0.72rem' }}>{sv.display_name || sv.description}</div>
                        </div>
                      ))}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', fontFamily: 'var(--font-mono)', fontSize: '0.76rem' }}>
                      {(inspectorNode.guest_snapshot?.processes || []).map((pr, pri) => (
                        <div key={pri} style={{ padding: '6px 10px', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-sm)', display: 'flex', justifyContent: 'space-between' }}>
                          <span>[{pr.pid}] <strong>{pr.name || pr.command}</strong></span>
                          <span>{pr.mem_mb != null ? `${pr.mem_mb} МБ` : `${pr.mem_pct}% RAM`}</span>
                        </div>
                      ))}
                    </div>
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

export default ExternalServersAgentPanel;
