import React, { useState } from 'react';
import {
  Server,
  Layers,
  Cpu,
  HardDrive,
  Network,
  Database,
  Globe,
  Boxes,
  Monitor,
  AlertTriangle,
  CheckCircle2,
  Activity,
  RefreshCw,
  Search,
  Copy,
  Check,
  Clock,
} from 'lucide-react';

const LAYER_LABELS = {
  hardware: 'Железо / Гипервизор',
  os: 'ОС и ядро',
  ad: 'Active Directory / DNS',
  hyperv: 'Hyper-V',
  containers: 'Контейнеры / Среды',
  storage: 'Диски и ФС',
  network: 'Сеть и порты',
  services: 'Службы',
};

const asArr = (v) => (Array.isArray(v) ? v : v !== null && v !== undefined && v !== '' ? [v] : []);

function formatUptimeShort(sec) {
  const s = Number(sec || 0);
  if (!s || s <= 0) return '';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}д ${h}ч`;
  if (h > 0) return `${h}ч ${m}м`;
  return `${Math.max(1, m)}м`;
}

function SchemaPortDot({ color = 'var(--accent-primary)' }) {
  return (
    <span
      style={{
        display: 'inline-block',
        width: '8px',
        height: '8px',
        borderRadius: '50%',
        background: color,
        border: '2px solid var(--bg-surface)',
        flexShrink: 0,
      }}
    />
  );
}

function SchemaConnectorArrow({ color = 'var(--border-hover)', width = 22 }) {
  return (
    <svg width={width} height="14" viewBox={`0 0 ${width} 14`} style={{ flexShrink: 0, overflow: 'visible' }}>
      <line x1="0" y1="7" x2={width - 5} y2="7" stroke={color} strokeWidth="1.6" />
      <polygon points={`${width - 6},3 ${width},7 ${width - 6},11`} fill={color} />
    </svg>
  );
}

function SchemaVerticalDrop({ height = 22, color = 'var(--accent-primary)', dashed = false }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'center', width: '100%', lineHeight: 0 }}>
      <svg width="16" height={height} viewBox={`0 0 16 ${height}`} style={{ overflow: 'visible' }}>
        <circle cx="8" cy="2" r="3" fill={color} />
        <line
          x1="8"
          y1="3"
          x2="8"
          y2={height - 5}
          stroke={color}
          strokeWidth="2"
          strokeDasharray={dashed ? '4 3' : undefined}
        />
        <polygon points={`4,${height - 6} 12,${height - 6} 8,${height}`} fill={color} />
      </svg>
    </div>
  );
}

/**
 * Отрисовывает наглядный инженерный блок-чертёж ОДНОГО узла (ВМ или внешнего ПК/сервера):
 * Железо -> ОС -> Внутренняя схема Hyper-V (vSwitch -> Вложенные ВМ -> VHDX/IP) / Docker / Proxmox -> Диски -> Сеть -> Блок ошибок.
 */
export function NodeServicesHealthSection({ node, onRequestProbe }) {
  const [filter, setFilter] = useState('all'); // 'all' | 'failed' | 'key' | 'procs'
  const [query, setQuery] = useState('');
  const [copiedFix, setCopiedFix] = useState('');

  const snap = node?.guest_snapshot || {};
  const services = asArr(snap.services);
  const processes = asArr(snap.processes);
  const containers = asArr(snap.docker_containers);
  const ports = asArr(snap.listening_ports);

  const failedServices = services.filter((s) => s.is_healthy === false || ['failed', 'stopped', 'dead', 'crashed', 'error'].includes(String(s.status || '').toLowerCase()));
  const keyServices = services.filter((s) => s.is_key_service || asArr(s.ports).length > 0 || s.is_healthy === false);
  const failedContainers = containers.filter((c) => /exited \([1-9]|dead|restarting/i.test(`${c.state} ${c.status}`));

  const q = query.trim().toLowerCase();
  const visibleServices = services.filter((sv) => {
    const isBad = sv.is_healthy === false || ['failed', 'stopped', 'dead', 'crashed', 'error'].includes(String(sv.status || '').toLowerCase());
    if (filter === 'failed' && !isBad) return false;
    if (filter === 'key' && !(isBad || sv.is_key_service || asArr(sv.ports).length > 0)) return false;
    if (!q) return true;
    const hay = `${sv.name || ''} ${sv.display_name || ''} ${sv.description || ''} ${sv.category || ''} ${asArr(sv.ports).join(' ')}`.toLowerCase();
    return hay.includes(q);
  });

  const copyFix = (cmd, key) => {
    if (!cmd) return;
    navigator.clipboard?.writeText(cmd);
    setCopiedFix(key);
    setTimeout(() => setCopiedFix(''), 1800);
  };

  if (!node?.guest_snapshot) {
    return (
      <div
        className="glass-card"
        style={{
          padding: '24px 20px',
          textAlign: 'center',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '10px',
        }}
      >
        <Activity size={32} style={{ color: 'var(--text-muted)' }} />
        <div style={{ fontWeight: 700, fontSize: '0.95rem', color: 'var(--text-heading)' }}>
          Внутренние службы и процессы для «{node?.name}» ещё не собраны
        </div>
        <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', maxWidth: '520px' }}>
          Сейчас известны только внешние параметры ВМ. Нажмите кнопку опроса ниже или запустите агент-скрипт внутри гостевой ОС, чтобы увидеть все работающие сервисы, порты и сбои.
        </div>
        {onRequestProbe && (
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onRequestProbe(node.node_key)}>
            <RefreshCw size={14} /> Собрать сервисы и диагностику сейчас
          </button>
        )}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {/* Верхняя сводка здоровья сервисов и контейнеров */}
      <div
        style={{
          padding: '12px 16px',
          borderRadius: 'var(--radius-sm)',
          background: failedServices.length > 0 || failedContainers.length > 0 ? 'var(--status-danger-bg)' : 'var(--status-success-bg)',
          border: `1.5px solid ${failedServices.length > 0 || failedContainers.length > 0 ? 'var(--status-danger)' : 'var(--status-success)'}`,
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '10px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          {failedServices.length > 0 || failedContainers.length > 0 ? (
            <AlertTriangle size={20} style={{ color: 'var(--status-danger)', flexShrink: 0 }} />
          ) : (
            <CheckCircle2 size={20} style={{ color: 'var(--status-success)', flexShrink: 0 }} />
          )}
          <div>
            <div style={{ fontWeight: 800, fontSize: '0.9rem', color: 'var(--text-heading)' }}>
              {failedServices.length > 0 || failedContainers.length > 0
                ? `Обнаружены сбои сервисов: служб с ошибкой — ${failedServices.length}${failedContainers.length > 0 ? `, упавших контейнеров — ${failedContainers.length}` : ''}`
                : `Все проверенные службы работают штатно — сбоев сервисов не обнаружено`}
            </div>
            <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
              Работает служб: <strong>{services.length - failedServices.length}</strong> · Ключевых и сетевых: <strong>{keyServices.length}</strong> · Слушающих портов: <strong>{ports.length}</strong>
              {containers.length > 0 ? ` · Контейнеров: ${containers.length}` : ''}
            </div>
          </div>
        </div>
      </div>

      {/* Фильтры и поиск по службам */}
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
          {[
            { id: 'all', label: `Все службы (${services.length})` },
            { id: 'failed', label: `Ошибки / остановлены (${failedServices.length})` },
            { id: 'key', label: `Ключевые и с портами (${keyServices.length})` },
            { id: 'procs', label: `Процессы в ОЗУ (${processes.length})` },
          ].map((f) => (
            <button
              key={f.id}
              type="button"
              className={filter === f.id ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>

        {filter !== 'procs' && (
          <div style={{ position: 'relative', minWidth: '220px', flex: '1 1 240px', maxWidth: '340px' }}>
            <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input
              type="text"
              className="form-control"
              style={{ paddingLeft: '32px', height: '32px', fontSize: '0.79rem' }}
              placeholder="Поиск службы, роли или порта (80, 5432)..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}
      </div>

      {filter === 'procs' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontFamily: 'var(--font-mono)', fontSize: '0.77rem' }}>
          {processes.length === 0 ? (
            <div className="text-muted">Список процессов пуст.</div>
          ) : (
            processes.map((pr, idx) => (
              <div
                key={idx}
                style={{
                  padding: '8px 12px',
                  background: 'var(--bg-surface-hover)',
                  border: '1px solid var(--border-default)',
                  borderRadius: 'var(--radius-sm)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '8px',
                }}
              >
                <div>
                  <span className="text-muted">PID {pr.pid} · </span>
                  <strong style={{ color: 'var(--text-heading)' }}>{pr.name || pr.command}</strong>
                  {pr.user && <span className="text-muted"> ({pr.user})</span>}
                </div>
                <div style={{ display: 'flex', gap: '10px', color: 'var(--text-secondary)' }}>
                  {pr.cpu && <span>CPU: <strong>{pr.cpu}</strong></span>}
                  <span>RAM: <strong style={{ color: 'var(--accent-primary)' }}>{pr.mem_mb != null ? `${pr.mem_mb} МБ` : `${pr.mem_pct || 0}%`}</strong></span>
                </div>
              </div>
            ))
          )}
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '8px' }}>
          {visibleServices.length === 0 ? (
            <div className="text-muted" style={{ fontSize: '0.82rem', padding: '12px 4px' }}>
              {filter === 'failed'
                ? 'Ни одной упавшей или аварийно остановленной службы не обнаружено.'
                : 'Службы по заданному фильтру не найдены.'}
            </div>
          ) : (
            visibleServices.map((sv, idx) => {
              const isBad = sv.is_healthy === false || ['failed', 'stopped', 'dead', 'crashed', 'error'].includes(String(sv.status || '').toLowerCase());
              const svPorts = asArr(sv.ports);
              return (
                <div
                  key={`${sv.name}-${idx}`}
                  style={{
                    padding: '10px 12px',
                    background: isBad ? 'rgba(239, 68, 68, 0.06)' : 'var(--bg-surface-hover)',
                    border: `1px solid ${isBad ? 'var(--status-danger)' : 'var(--border-default)'}`,
                    borderLeft: `3px solid ${isBad ? 'var(--status-danger)' : sv.is_key_service ? 'var(--status-success)' : 'var(--border-hover)'}`,
                    borderRadius: 'var(--radius-sm)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '5px',
                    fontSize: '0.77rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, color: 'var(--text-heading)', wordBreak: 'break-word' }}>
                        {sv.display_name || sv.name}
                      </div>
                      <div style={{ fontSize: '0.71rem', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
                        Служба: {sv.name}{sv.pid ? ` · PID ${sv.pid}` : ''}{sv.start_type ? ` · ${sv.start_type}` : ''}
                      </div>
                    </div>
                    <span
                      style={{
                        padding: '2px 7px',
                        borderRadius: 'var(--radius-sm)',
                        fontSize: '0.69rem',
                        fontWeight: 700,
                        whiteSpace: 'nowrap',
                        background: isBad ? 'var(--status-danger)' : 'var(--status-success-bg)',
                        color: isBad ? '#fff' : 'var(--status-success)',
                      }}
                    >
                      {isBad ? '✕ Сбой / Стоп' : '● Работает'}
                    </span>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', alignItems: 'center' }}>
                    {sv.category && (
                      <span
                        style={{
                          fontSize: '0.68rem',
                          padding: '1px 6px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--bg-surface)',
                          border: '1px solid var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {sv.category}
                      </span>
                    )}
                    {svPorts.map((pt) => (
                      <span
                        key={pt}
                        style={{
                          fontSize: '0.69rem',
                          fontFamily: 'var(--font-mono)',
                          fontWeight: 700,
                          padding: '1px 6px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--accent-primary-light)',
                          color: 'var(--accent-primary)',
                        }}
                      >
                        порт :{pt}
                      </span>
                    ))}
                    {sv.mem_mb != null && sv.mem_mb > 0 && (
                      <span style={{ fontSize: '0.69rem', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', marginLeft: 'auto' }}>
                        {sv.mem_mb} МБ RAM
                      </span>
                    )}
                  </div>

                  {isBad && (
                    <div
                      style={{
                        marginTop: '3px',
                        padding: '6px 8px',
                        background: 'var(--bg-surface)',
                        borderRadius: 'var(--radius-sm)',
                        fontSize: '0.72rem',
                        color: 'var(--status-danger)',
                      }}
                    >
                      <div>{sv.error || 'Служба остановлена или завершилась с ошибкой'}</div>
                      {sv.fix_hint && (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', marginTop: '4px', color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            Запуск: {sv.fix_hint}
                          </span>
                          <button
                            type="button"
                            className="btn-icon"
                            title="Скопировать команду запуска"
                            onClick={() => copyFix(sv.fix_hint, sv.name)}
                          >
                            {copiedFix === sv.name ? <Check size={12} color="var(--status-success)" /> : <Copy size={12} />}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

export function SingleNodeSchematicCard({
  node,
  onSelectNode,
  onProbeNode,
  probing = false,
  expanded = false,
}) {
  const [showAllServices, setShowAllServices] = useState(false);
  const snap = node.guest_snapshot || {};
  const osInfo = snap.os_info || {};
  const hv = snap.hyperv || {};
  const domSvcs = snap.domain_services || {};
  const pve = snap.proxmox || {};
  const containers = asArr(snap.docker_containers);
  const k8sPods = asArr(snap.k8s_pods);
  const wslList = asArr(snap.wsl_distros);
  const kvmDomains = asArr(snap.kvm_domains);
  const lxcContainers = asArr(snap.lxc_containers);
  const blockDevs = asArr(snap.block_devices);
  const fsList = asArr(snap.filesystems);
  const storagePools = asArr(snap.storage_pools);
  const smbShares = asArr(snap.smb_shares || snap.shares);
  const netIfaces = asArr(snap.guest_interfaces);
  const ports = asArr(snap.listening_ports);
  const roles = asArr(snap.roles);
  const services = asArr(snap.services);
  const processes = asArr(snap.processes);
  const issues = asArr(node.issues);

  const hasAdBlock = Boolean(
    domSvcs.enabled &&
      (domSvcs.is_domain_controller ||
        asArr(domSvcs.dns_zones).length > 0 ||
        asArr(domSvcs.dhcp_scopes).length > 0 ||
        asArr(domSvcs.iis_sites).length > 0)
  );

  const issueLayers = new Set(issues.map((i) => i.layer));
  const hasCritical = issues.some((i) => i.severity === 'critical');
  const hasErrors = issues.length > 0;

  const isWin = (node.os_family || node.os_type) === 'windows' || snap.platform === 'windows';
  const accentColor = hasCritical
    ? 'var(--status-danger)'
    : hasErrors
    ? 'var(--status-warning)'
    : isWin
    ? '#0284c7'
    : 'var(--accent-primary)';

  const layerBorder = (layerName) =>
    issueLayers.has(layerName)
      ? '1.5px solid var(--status-danger)'
      : '1px solid var(--border-default)';

  const layerBg = (layerName) =>
    issueLayers.has(layerName)
      ? 'rgba(239, 68, 68, 0.07)'
      : 'var(--bg-surface)';

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--bg-surface)',
        border: hasErrors ? `2px solid ${accentColor}` : '1.5px solid var(--border-hover)',
        borderRadius: 'var(--radius-sm)',
        minWidth: expanded ? '100%' : '360px',
        maxWidth: expanded ? '100%' : '540px',
        flex: expanded ? '1 1 100%' : '1 1 400px',
        overflow: 'hidden',
      }}
    >
      {/* Шапка узла схемы */}
      <div
        style={{
          padding: '10px 12px',
          background: hasErrors
            ? 'rgba(239, 68, 68, 0.09)'
            : isWin
            ? 'rgba(2, 132, 199, 0.10)'
            : 'var(--bg-surface-hover)',
          borderBottom: `2px solid ${accentColor}`,
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <Monitor size={16} style={{ color: accentColor, flexShrink: 0 }} />
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
              <strong
                style={{
                  fontSize: '0.92rem',
                  color: 'var(--text-heading)',
                  cursor: onSelectNode ? 'pointer' : 'default',
                }}
                onClick={() => onSelectNode && onSelectNode(node)}
              >
                {node.name}
              </strong>
              <span
                style={{
                  fontSize: '0.68rem',
                  padding: '1px 6px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-default)',
                  fontFamily: 'var(--font-mono)',
                  fontWeight: 600,
                }}
              >
                {node.source === 'agent'
                  ? 'Агент ПК/Сервера'
                  : node.source === 'external'
                  ? 'SSH Сервер'
                  : 'KubeVirt ВМ'}
              </span>
            </div>
            <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
              {node.cluster_ip ? `L2 ${node.cluster_ip}` : ''}
              {node.cluster_ip && node.primary_ip && node.primary_ip !== node.cluster_ip ? ' · ' : ''}
              {node.primary_ip && node.primary_ip !== node.cluster_ip ? `IP ${node.primary_ip}` : (!node.cluster_ip ? (node.primary_ip || 'без IP') : '')}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          {hasErrors ? (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                padding: '2px 8px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--status-danger)',
                color: '#fff',
                fontSize: '0.72rem',
                fontWeight: 700,
              }}
            >
              <AlertTriangle size={12} /> Ошибок: {issues.length}
            </span>
          ) : node.guest_snapshot ? (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                padding: '2px 7px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--status-success-bg)',
                color: 'var(--status-success)',
                fontSize: '0.71rem',
                fontWeight: 700,
              }}
            >
              <CheckCircle2 size={12} /> ОК
            </span>
          ) : null}

          {node.source === 'agent' && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                padding: '2px 7px',
                borderRadius: 'var(--radius-sm)',
                background: node.agent_loop_seconds > 0 ? 'var(--accent-primary-light)' : 'var(--bg-surface)',
                border: '1px solid var(--border-default)',
                color: node.agent_loop_seconds > 0 ? 'var(--accent-primary)' : 'var(--text-secondary)',
                fontSize: '0.69rem',
                fontFamily: 'var(--font-mono)',
                fontWeight: 600,
              }}
              title={
                node.agent_loop_seconds > 0
                  ? `Скрипт на удалённом ПК присылает обновления каждые ${node.agent_loop_seconds} сек`
                  : 'Скрипт был запущен разово (без фонового цикла обновления)'
              }
            >
              <Clock size={12} />
              {node.refresh_pending
                ? 'ждём свежий отчёт...'
                : node.agent_mode === 'service'
                ? `служба ${node.agent_loop_seconds || 30}с`
                : node.agent_loop_seconds > 0
                ? `авто ${node.agent_loop_seconds}с`
                : 'разовый'}
            </span>
          )}

          {onProbeNode && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '3px 8px', fontSize: '0.72rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
              onClick={() => onProbeNode(node.node_key)}
              disabled={probing}
              title={node.source === 'agent' ? 'Запросить внеочередной сбор данных с этого ПК' : 'Опросить узел сейчас'}
            >
              <RefreshCw size={12} className={probing || node.refresh_pending ? 'spin' : ''} />
              {expanded ? 'Обновить' : ''}
            </button>
          )}
          {onSelectNode && (
            <button
              type="button"
              className="btn btn-primary"
              style={{ padding: '3px 9px', fontSize: '0.72rem' }}
              onClick={() => onSelectNode(node)}
            >
              Подробнее →
            </button>
          )}
        </div>
      </div>

      {/* Краткая понятная полоска «Что это за машина и как работают её сервисы» */}
      <div
        style={{
          padding: '7px 12px',
          background: 'var(--bg-surface-hover)',
          borderBottom: '1px solid var(--border-subtle)',
          fontSize: '0.73rem',
          color: 'var(--text-secondary)',
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '8px',
        }}
      >
        <span>
          <strong style={{ color: 'var(--text-heading)' }}>Назначение: </strong>
          {domSvcs.is_domain_controller
            ? `Контроллер домена AD (${domSvcs.domain_name || osInfo.domain || 'DC'})`
            : hv.enabled
            ? `Сервер виртуализации Hyper-V (ВМ: ${asArr(hv.vms).length})`
            : pve.enabled
            ? `Гипервизор Proxmox VE`
            : roles.length > 0
            ? roles.slice(0, 3).map((r) => r.display_name || r.name).join(', ')
            : osInfo.domain_role || osInfo.os_name || `Узел ${(node.os_type || 'OS').toUpperCase()}`}
        </span>
        {node.guest_snapshot ? (
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.71rem' }}>
            Служб: <strong style={{ color: 'var(--status-success)' }}>{services.filter((s) => s.is_healthy !== false).length} ок</strong>
            {services.some((s) => s.is_healthy === false) ? (
              <strong style={{ color: 'var(--status-danger)' }}> · {services.filter((s) => s.is_healthy === false).length} сбой</strong>
            ) : (
              <span> · сбоев служб: 0</span>
            )}
            {' · '}Портов: <strong>{ports.length}</strong>
          </span>
        ) : (
          <span style={{ color: 'var(--status-warning)', fontWeight: 600 }}>
            Внутренние службы ещё не опрошены — нажмите «Обновить»
          </span>
        )}
      </div>

      {/* Тело блок-схемы с вертикальной шиной архитектуры */}
      <div style={{ padding: '12px', display: 'flex', flexDirection: 'column', gap: '0' }}>
        {/* УРОВЕНЬ 1 + 2: ЖЕЛЕЗО И ОС */}
        <div
          style={{
            display: 'flex',
            alignItems: 'stretch',
            gap: '8px',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '16px', flexShrink: 0 }}>
            <SchemaPortDot color={issueLayers.has('hardware') || issueLayers.has('os') ? 'var(--status-danger)' : accentColor} />
            <div style={{ width: '2px', flex: 1, background: 'var(--border-hover)', minHeight: '14px' }} />
          </div>
          <div
            style={{
              flex: 1,
              marginBottom: '8px',
              padding: '8px 10px',
              background: layerBg(issueLayers.has('hardware') ? 'hardware' : 'os'),
              border: layerBorder(issueLayers.has('hardware') ? 'hardware' : 'os'),
              borderRadius: 'var(--radius-sm)',
              fontSize: '0.76rem',
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
              <Cpu size={14} style={{ color: accentColor }} />
              <strong style={{ color: 'var(--text-heading)' }}>
                {osInfo.os_name || node.kubevirt_hardware?.guest_agent?.os_name || `ОС: ${(node.os_type || 'linux').toUpperCase()}`}
              </strong>
              {osInfo.build && (
                <span className="badge" style={{ fontSize: '0.67rem', padding: '1px 5px', fontFamily: 'var(--font-mono)' }}>
                  Build {osInfo.build}
                </span>
              )}
              {osInfo.kernel && (
                <code style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                  [{osInfo.kernel}]
                </code>
              )}
              {osInfo.boot_mode && (
                <span style={{ fontSize: '0.69rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                  · {osInfo.boot_mode}
                </span>
              )}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', marginTop: '4px', color: 'var(--text-secondary)' }}>
              {osInfo.cpu_model && (
                <>
                  <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{osInfo.cpu_model}</span>
                  <SchemaConnectorArrow width={14} />
                </>
              )}
              <span>
                {node.cpu_cores || osInfo.cpu_logical || 1} vCPU
                {(node.live_cpu_pct ?? osInfo.cpu_usage_pct) != null ? ` (${node.live_cpu_pct ?? osInfo.cpu_usage_pct}%)` : ''}
              </span>
              <SchemaConnectorArrow width={16} />
              <span>
                {osInfo.ram_total_mb
                  ? `${Math.round((osInfo.ram_used_mb || 0) / 1024 * 10) / 10} / ${Math.round(osInfo.ram_total_mb / 1024 * 10) / 10} ГБ RAM${osInfo.ram_usage_pct ? ` (${osInfo.ram_usage_pct}%)` : ''}`
                  : `${node.memory_gb || '—'} ГБ RAM`}
              </span>
              {(osInfo.domain || osInfo.domain_role) && (
                <>
                  <SchemaConnectorArrow width={16} />
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.71rem', color: domSvcs.is_domain_controller ? '#4f46e5' : 'var(--text-secondary)', fontWeight: domSvcs.is_domain_controller ? 700 : 500 }}>
                    {osInfo.domain_role ? `${osInfo.domain_role}: ` : ''}{osInfo.domain || ''}
                  </span>
                </>
              )}
              {osInfo.uptime_sec > 0 && (
                <span style={{ marginLeft: 'auto', fontSize: '0.7rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                  ⏱ {formatUptimeShort(osInfo.uptime_sec)}
                </span>
              )}
              {node.kubevirt_hardware && (
                <>
                  <SchemaConnectorArrow width={16} />
                  <span>{node.kubevirt_hardware.firmware} · {node.kubevirt_hardware.machine_type}</span>
                </>
              )}
            </div>
            {roles.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '6px' }}>
                {roles.slice(0, expanded ? 24 : 8).map((r, ri) => (
                  <span
                    key={ri}
                    style={{
                      fontSize: '0.68rem',
                      padding: '1px 6px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-surface-active)',
                      border: '1px solid var(--border-default)',
                      fontWeight: 600,
                    }}
                  >
                    {r.display_name || r.name}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* УРОВЕНЬ 3А-AD: ВНУТРЕННЯЯ СХЕМА ДОМЕНА ACTIVE DIRECTORY, DNS, DHCP И IIS */}
        {hasAdBlock && (
          <div style={{ display: 'flex', alignItems: 'stretch', gap: '8px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '16px', flexShrink: 0 }}>
              <SchemaPortDot color={issueLayers.has('ad') ? 'var(--status-danger)' : '#4f46e5'} />
              <div style={{ width: '2px', flex: 1, background: 'var(--border-hover)', minHeight: '14px' }} />
            </div>
            <div
              style={{
                flex: 1,
                marginBottom: '8px',
                padding: '10px',
                background: issueLayers.has('ad') ? 'rgba(239, 68, 68, 0.06)' : 'rgba(79, 70, 229, 0.06)',
                border: issueLayers.has('ad') ? '1.5px solid var(--status-danger)' : '1.5px solid rgba(79, 70, 229, 0.38)',
                borderRadius: 'var(--radius-sm)',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
                fontSize: '0.73rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.78rem', fontWeight: 800, color: '#4f46e5' }}>
                  <Database size={14} />
                  {domSvcs.is_domain_controller
                    ? `КОНТРОЛЛЕР ДОМЕНА ACTIVE DIRECTORY · ${domSvcs.domain_name || osInfo.domain || node.name}`
                    : `ИНФРАСТРУКТУРНЫЕ СЛУЖБЫ WINDOWS (DNS / DHCP / IIS)`}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', fontFamily: 'var(--font-mono)', fontSize: '0.67rem' }}>
                  {[
                    ['NTDS', domSvcs.ntds_status],
                    ['DNS', domSvcs.dns_status],
                    ['KDC', domSvcs.kdc_status],
                    ['DFSR', domSvcs.dfsr_status],
                    ['Netlogon', domSvcs.netlogon_status],
                  ]
                    .filter(([, st]) => st)
                    .map(([svcLabel, st]) => {
                      const ok = String(st).toLowerCase() === 'running';
                      return (
                        <span
                          key={svcLabel}
                          style={{
                            padding: '1px 6px',
                            borderRadius: 'var(--radius-sm)',
                            background: ok ? 'var(--status-success-bg)' : 'var(--status-danger-bg)',
                            color: ok ? 'var(--status-success)' : 'var(--status-danger)',
                            fontWeight: 700,
                          }}
                        >
                          {svcLabel}: {st}
                        </span>
                      );
                    })}
                </div>
              </div>

              {domSvcs.is_domain_controller && (
                <div
                  style={{
                    padding: '6px 8px',
                    background: 'var(--bg-surface)',
                    border: '1px dashed rgba(79, 70, 229, 0.45)',
                    borderRadius: 'var(--radius-sm)',
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: '10px',
                    fontFamily: 'var(--font-mono)',
                    fontSize: '0.71rem',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {domSvcs.forest_name && <span>Лес: <strong>{domSvcs.forest_name}</strong></span>}
                  {domSvcs.domain_mode && <span>Режим: <strong>{domSvcs.domain_mode}</strong></span>}
                  {domSvcs.pdc_owner && <span>PDC: <strong>{domSvcs.pdc_owner}</strong></span>}
                  <span>Пользователей AD: <strong style={{ color: 'var(--text-heading)' }}>{domSvcs.users_count || 0}</strong></span>
                  <span>Компьютеров: <strong style={{ color: 'var(--text-heading)' }}>{domSvcs.computers_count || asArr(domSvcs.computers).length}</strong></span>
                  <span>Групп: <strong style={{ color: 'var(--text-heading)' }}>{domSvcs.groups_count || 0}</strong></span>
                  <span>Подразделений (OU): <strong style={{ color: 'var(--text-heading)' }}>{domSvcs.ous_count || asArr(domSvcs.ous).length}</strong></span>
                </div>
              )}

              {/* Контроллеры домена и компьютеры домена на схеме */}
              {(asArr(domSvcs.domain_controllers).length > 0 || asArr(domSvcs.computers).length > 0) && (
                <>
                  <SchemaVerticalDrop height={16} color="#4f46e5" />
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: expanded ? 'repeat(auto-fit, minmax(210px, 1fr))' : '1fr',
                      gap: '6px',
                    }}
                  >
                    {asArr(domSvcs.domain_controllers).slice(0, expanded ? 12 : 4).map((dc, dci) => (
                      <div
                        key={`dc-${dci}`}
                        style={{
                          padding: '6px 8px',
                          background: 'var(--bg-surface)',
                          border: '1px solid var(--border-default)',
                          borderLeft: '3px solid #4f46e5',
                          borderRadius: 'var(--radius-sm)',
                          fontFamily: 'var(--font-mono)',
                          fontSize: '0.7rem',
                        }}
                      >
                        <div style={{ fontWeight: 700, color: 'var(--text-heading)' }}>🏛 DC: {dc.name}</div>
                        <div style={{ color: 'var(--text-secondary)', fontSize: '0.68rem' }}>
                          {dc.ip ? `IP ${dc.ip}` : ''}{dc.site ? ` · Site ${dc.site}` : ''}{dc.os ? ` · ${dc.os}` : ''}
                        </div>
                      </div>
                    ))}
                    {asArr(domSvcs.computers).slice(0, expanded ? 18 : 6).map((comp, ci) => (
                      <div
                        key={`adcomp-${ci}`}
                        style={{
                          padding: '6px 8px',
                          background: 'var(--bg-surface)',
                          border: '1px solid var(--border-subtle)',
                          borderLeft: '3px solid var(--accent-primary)',
                          borderRadius: 'var(--radius-sm)',
                          fontFamily: 'var(--font-mono)',
                          fontSize: '0.7rem',
                        }}
                      >
                        <div style={{ fontWeight: 700, color: 'var(--text-heading)' }}>💻 {comp.name}</div>
                        {(comp.os || comp.dns_name) && (
                          <div style={{ color: 'var(--text-secondary)', fontSize: '0.67rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {comp.os || comp.dns_name}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}

              {/* Подразделения OU, Зоны DNS, Области DHCP, Сайты IIS */}
              {(asArr(domSvcs.ous).length > 0 || asArr(domSvcs.dns_zones).length > 0 || asArr(domSvcs.dhcp_scopes).length > 0 || asArr(domSvcs.iis_sites).length > 0) && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', marginTop: '2px', fontFamily: 'var(--font-mono)', fontSize: '0.69rem' }}>
                  {asArr(domSvcs.ous).slice(0, expanded ? 16 : 6).map((ou, oi) => (
                    <span key={`ou-${oi}`} style={{ padding: '1px 6px', background: 'var(--bg-surface)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                      📁 OU: {ou}
                    </span>
                  ))}
                  {asArr(domSvcs.dns_zones).slice(0, expanded ? 16 : 6).map((z, zi) => (
                    <span key={`zn-${zi}`} style={{ padding: '1px 6px', background: 'rgba(79,70,229,0.10)', color: '#4f46e5', borderRadius: 'var(--radius-sm)', fontWeight: 600 }}>
                      🌐 DNS: {z.name} [{z.type}]
                    </span>
                  ))}
                  {asArr(domSvcs.dhcp_scopes).map((sc, sci) => (
                    <span key={`dhcp-${sci}`} style={{ padding: '1px 6px', background: 'var(--status-success-bg)', color: 'var(--status-success)', borderRadius: 'var(--radius-sm)' }}>
                      📡 DHCP: {sc.subnet} {sc.name ? `(${sc.name})` : ''}
                    </span>
                  ))}
                  {asArr(domSvcs.iis_sites).map((st, sti) => (
                    <span key={`iis-${sti}`} style={{ padding: '1px 6px', background: 'var(--bg-surface-active)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                      🕸 IIS: {st.name} ({st.bindings})
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* УРОВЕНЬ 3А: ВЛОЖЕННАЯ СХЕМА MICROSOFT HYPER-V (если включен Hyper-V) */}
        {hv.enabled && (
          <div style={{ display: 'flex', alignItems: 'stretch', gap: '8px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '16px', flexShrink: 0 }}>
              <SchemaPortDot color={issueLayers.has('hyperv') ? 'var(--status-danger)' : '#0284c7'} />
              <div style={{ width: '2px', flex: 1, background: 'var(--border-hover)', minHeight: '14px' }} />
            </div>
            <div
              style={{
                flex: 1,
                marginBottom: '8px',
                padding: '10px',
                background: issueLayers.has('hyperv') ? 'rgba(239,68,68,0.06)' : 'rgba(2, 132, 199, 0.06)',
                border: issueLayers.has('hyperv') ? '1.5px solid var(--status-danger)' : '1.5px solid rgba(2, 132, 199, 0.38)',
                borderRadius: 'var(--radius-sm)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.78rem', fontWeight: 800, color: '#0284c7' }}>
                  <Layers size={14} /> ГИПЕРВИЗОР HYPER-V (VMMS: {hv.vmms_status || 'Running'})
                </div>
                <span style={{ fontSize: '0.7rem', fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>
                  vSwitch: {asArr(hv.switches).length} · ВМ: {asArr(hv.vms).length}
                </span>
              </div>

              {/* Шины виртуальных коммутаторов Hyper-V */}
              {asArr(hv.switches).length > 0 && (
                <>
                  <SchemaVerticalDrop height={16} color="#0284c7" />
                  <div
                    style={{
                      padding: '5px 8px',
                      background: 'var(--bg-surface)',
                      border: '1px dashed #0284c7',
                      borderRadius: 'var(--radius-sm)',
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: '8px',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '0.72rem',
                      fontFamily: 'var(--font-mono)',
                    }}
                  >
                    {asArr(hv.switches).map((sw, si) => (
                      <span key={si} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <Network size={12} style={{ color: '#0284c7' }} />
                        <strong>{sw.name}</strong>
                        <span className="text-muted">[{sw.type || sw.switch_type}]</span>
                      </span>
                    ))}
                  </div>
                </>
              )}

              {/* Вложенные ВМ внутри Hyper-V как дочерние узлы схемы */}
              {asArr(hv.vms).length > 0 && (
                <>
                  <SchemaVerticalDrop height={18} color="#0284c7" />
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: expanded ? 'repeat(auto-fit, minmax(240px, 1fr))' : '1fr',
                      gap: '8px',
                    }}
                  >
                    {asArr(hv.vms).map((hvm, hi) => {
                      const vmUp = String(hvm.state || '').toLowerCase() === 'running';
                      const vmBad = hvm.status && !/operating normally|работает нормально/i.test(hvm.status);
                      return (
                        <div
                          key={hvm.id || hi}
                          style={{
                            padding: '8px 10px',
                            background: 'var(--bg-surface)',
                            border: vmBad ? '1.5px solid var(--status-danger)' : '1px solid var(--border-default)',
                            borderLeft: `3px solid ${vmBad ? 'var(--status-danger)' : vmUp ? 'var(--status-success)' : 'var(--text-muted)'}`,
                            borderRadius: 'var(--radius-sm)',
                            fontSize: '0.73rem',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '4px',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                            <strong style={{ color: 'var(--text-heading)' }}>
                              🖥 {hvm.name} <span className="text-muted">(Gen {hvm.generation || 2})</span>
                            </strong>
                            <span
                              style={{
                                fontSize: '0.67rem',
                                fontWeight: 700,
                                color: vmUp ? 'var(--status-success)' : 'var(--text-muted)',
                                fontFamily: 'var(--font-mono)',
                              }}
                            >
                              ● {hvm.state}
                            </span>
                          </div>
                          <div style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', fontSize: '0.7rem' }}>
                            {hvm.cpu_count} vCPU · {hvm.memory_assigned_mb || hvm.memory_startup_mb || 0} МБ RAM
                            {hvm.dynamic_memory ? ' (Dyn)' : ''}
                          </div>
                          {asArr(hvm.disks).map((vd, vdi) => (
                            <div
                              key={vdi}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '5px',
                                fontSize: '0.69rem',
                                fontFamily: 'var(--font-mono)',
                                color: vd.exists === false ? 'var(--status-danger)' : 'var(--text-secondary)',
                              }}
                            >
                              <span>└─ 💽</span>
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {(vd.path || '').split('\\').pop() || vd.path}
                              </span>
                              {vd.max_size_gb > 0 && (
                                <strong style={{ marginLeft: 'auto', color: 'var(--accent-primary)', flexShrink: 0 }}>
                                  {vd.file_size_gb}/{vd.max_size_gb}ГБ
                                </strong>
                              )}
                            </div>
                          ))}
                          {asArr(hvm.nics).map((nic, nci) => (
                            <div
                              key={nci}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '5px',
                                fontSize: '0.69rem',
                                fontFamily: 'var(--font-mono)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              <span>└─ 🔌 {nic.switch_name || 'NIC'}</span>
                              {nic.vlan_id ? <span>VLAN {nic.vlan_id}</span> : null}
                              {asArr(nic.ips).length > 0 && (
                                <span style={{ color: 'var(--status-success)', fontWeight: 600 }}>
                                  → {asArr(nic.ips).join(', ')}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* УРОВЕНЬ 3Б: PROXMOX / KVM / DOCKER / WSL2 / K8S ВНУТРИ УЗЛА */}
        {(pve.enabled || kvmDomains.length > 0 || lxcContainers.length > 0 || containers.length > 0 || wslList.length > 0 || k8sPods.length > 0) && (
          <div style={{ display: 'flex', alignItems: 'stretch', gap: '8px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '16px', flexShrink: 0 }}>
              <SchemaPortDot color={issueLayers.has('containers') ? 'var(--status-danger)' : 'var(--accent-secondary)'} />
              <div style={{ width: '2px', flex: 1, background: 'var(--border-hover)', minHeight: '14px' }} />
            </div>
            <div
              style={{
                flex: 1,
                marginBottom: '8px',
                padding: '8px 10px',
                background: layerBg('containers'),
                border: layerBorder('containers'),
                borderRadius: 'var(--radius-sm)',
                fontSize: '0.73rem',
              }}
            >
              <div style={{ fontWeight: 700, color: 'var(--text-heading)', marginBottom: '5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Boxes size={14} style={{ color: 'var(--accent-secondary)' }} />
                Вложенные контейнеры и среды виртуализации
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', fontFamily: 'var(--font-mono)', fontSize: '0.7rem' }}>
                {asArr(pve.vms).map((q) => (
                  <span key={`qm-${q.vmid}`} style={{ padding: '2px 7px', background: 'rgba(234,88,12,0.12)', color: '#ea580c', borderRadius: 'var(--radius-sm)', fontWeight: 600 }}>
                    QEMU #{q.vmid} {q.name} ({q.status})
                  </span>
                ))}
                {asArr(pve.lxc).map((c) => (
                  <span key={`pct-${c.vmid}`} style={{ padding: '2px 7px', background: 'rgba(234,88,12,0.08)', color: '#ea580c', borderRadius: 'var(--radius-sm)' }}>
                    LXC #{c.vmid} {c.name} ({c.status})
                  </span>
                ))}
                {kvmDomains.map((kd, kdi) => (
                  <span key={`kvm-${kdi}`} style={{ padding: '2px 7px', background: 'var(--bg-surface-hover)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                    KVM: {kd.name} ({kd.state})
                  </span>
                ))}
                {lxcContainers.map((lc, lci) => (
                  <span key={`lxc-${lci}`} style={{ padding: '2px 7px', background: 'var(--bg-surface-hover)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                    LXC: {lc.name} ({lc.state})
                  </span>
                ))}
                {containers.slice(0, expanded ? 20 : 6).map((c, ci) => {
                  const badC = /exited \([1-9]|dead|restarting/i.test(`${c.state} ${c.status}`);
                  return (
                    <span
                      key={ci}
                      style={{
                        padding: '2px 7px',
                        background: badC ? 'var(--status-danger-bg)' : 'var(--bg-surface-hover)',
                        color: badC ? 'var(--status-danger)' : 'var(--text-primary)',
                        border: `1px solid ${badC ? 'var(--status-danger)' : 'var(--border-default)'}`,
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      🐳 {c.name}
                    </span>
                  );
                })}
                {wslList.map((w, wi) => (
                  <span key={`wsl-${wi}`} style={{ padding: '2px 7px', background: 'var(--status-success-bg)', color: 'var(--status-success)', borderRadius: 'var(--radius-sm)' }}>
                    WSL: {w.name}
                  </span>
                ))}
                {k8sPods.length > 0 && (
                  <span className="badge" style={{ fontSize: '0.69rem', padding: '2px 6px' }}>
                    K8s Pods: {k8sPods.length}
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {/* УРОВЕНЬ 4: СХЕМА ДИСКОВ, ТОМОВ И ОБЩИХ ПАПОК SMB */}
        <div style={{ display: 'flex', alignItems: 'stretch', gap: '8px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '16px', flexShrink: 0 }}>
            <SchemaPortDot color={issueLayers.has('storage') ? 'var(--status-danger)' : 'var(--accent-primary)'} />
            <div style={{ width: '2px', flex: 1, background: 'var(--border-hover)', minHeight: '14px' }} />
          </div>
          <div
            style={{
              flex: 1,
              marginBottom: '8px',
              padding: '8px 10px',
              background: layerBg('storage'),
              border: layerBorder('storage'),
              borderRadius: 'var(--radius-sm)',
              fontSize: '0.73rem',
            }}
          >
            <div style={{ fontWeight: 700, color: 'var(--text-heading)', marginBottom: '4px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <HardDrive size={14} style={{ color: 'var(--accent-primary)' }} />
              Дисковая схема, файловые системы и шары
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', fontFamily: 'var(--font-mono)', fontSize: '0.7rem' }}>
              {blockDevs.slice(0, expanded ? 12 : 4).map((bd, bdi) => (
                <div key={bdi} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '5px', color: 'var(--text-secondary)' }}>
                  <strong style={{ color: 'var(--text-heading)' }}>💽 {bd.name}</strong>
                  {bd.model && <span>{bd.model}</span>}
                  {bd.size_gb > 0 && <span>({bd.size_gb} ГБ{bd.bus ? ` · ${bd.bus}` : ''})</span>}
                  {bd.health && (
                    <span
                      style={{
                        padding: '0px 5px',
                        borderRadius: 'var(--radius-sm)',
                        background: /healthy|ok/i.test(bd.health) ? 'var(--status-success-bg)' : 'var(--status-danger-bg)',
                        color: /healthy|ok/i.test(bd.health) ? 'var(--status-success)' : 'var(--status-danger)',
                        fontSize: '0.66rem',
                        fontWeight: 700,
                      }}
                    >
                      {bd.health}
                    </span>
                  )}
                  {asArr(bd.children).length > 0 && (
                    <>
                      <SchemaConnectorArrow width={16} />
                      {asArr(bd.children).map((ch, chi) => (
                        <span
                          key={chi}
                          style={{
                            padding: '1px 5px',
                            background: 'var(--bg-surface-hover)',
                            border: '1px solid var(--border-subtle)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          {ch.name}{ch.mountpoint ? `:${ch.mountpoint}` : ''}
                          {asArr(ch.children).length > 0 ? ` → ${asArr(ch.children).map((x) => `${x.name}(${x.mountpoint || x.fstype})`).join(',')}` : ''}
                        </span>
                      ))}
                    </>
                  )}
                </div>
              ))}
              {fsList.slice(0, expanded ? 12 : 4).map((fs, fsi) => {
                const pct = Number(fs.used_pct ?? fs.usage_pct ?? 0);
                return (
                  <div key={`fs-${fsi}`} style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                      <span>
                        <strong>{fs.mount || fs.mountpoint || fs.device}</strong> [{fs.fstype || 'FS'}{fs.label ? ` · ${fs.label}` : ''}]
                      </span>
                      <strong style={{ color: pct >= 85 ? 'var(--status-danger)' : 'var(--text-primary)' }}>
                        {fs.used_gb}/{fs.total_gb} ГБ ({pct}%)
                      </strong>
                    </div>
                    {expanded && (
                      <div className="progress-track" style={{ height: '4px' }}>
                        <div
                          className="progress-fill primary"
                          style={{
                            width: `${Math.min(100, Math.max(2, pct))}%`,
                            background: pct >= 85 ? 'var(--status-danger)' : undefined,
                          }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
              {storagePools.map((sp, spi) => (
                <div key={`sp-${spi}`} style={{ color: 'var(--text-secondary)' }}>
                  Пул {sp.kind}: <strong>{sp.name}</strong> ({sp.size}, свободно {sp.free}) {sp.details}
                </div>
              ))}
              {smbShares.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '2px' }}>
                  {smbShares.slice(0, expanded ? 16 : 5).map((sh, shi) => (
                    <span
                      key={`smb-${shi}`}
                      style={{
                        padding: '1px 6px',
                        background: 'var(--bg-surface-hover)',
                        border: '1px solid var(--border-default)',
                        borderRadius: 'var(--radius-sm)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      📂 \\{node.name}\{sh.name}{sh.path ? ` → ${sh.path}` : ''}
                    </span>
                  ))}
                </div>
              )}
              {asArr(node.attached_volumes).map((v) => (
                <div key={`lvm-${v.id}`} style={{ color: 'var(--accent-primary)', fontWeight: 600 }}>
                  + Сетевой LVM диск: {v.name} ({v.size_gb} ГБ)
                </div>
              ))}
              {blockDevs.length === 0 && fsList.length === 0 && smbShares.length === 0 && asArr(node.attached_volumes).length === 0 && (
                <span className="text-muted">Выделено хранилище: {node.disk_gb || '—'} ГБ</span>
              )}
            </div>
          </div>
        </div>

        {/* УРОВЕНЬ 5: СЕТЕВЫЕ АДАПТЕРЫ, ШЛЮЗЫ, DNS, ПОРТЫ И ДОМЕНЫ */}
        <div style={{ display: 'flex', alignItems: 'stretch', gap: '8px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '16px', flexShrink: 0 }}>
            <SchemaPortDot color={issueLayers.has('network') ? 'var(--status-danger)' : 'var(--status-success)'} />
            {(services.length > 0 || processes.length > 0 || hasErrors) && (
              <div style={{ width: '2px', flex: 1, background: 'var(--border-hover)', minHeight: '12px' }} />
            )}
          </div>
          <div
            style={{
              flex: 1,
              marginBottom: services.length > 0 || processes.length > 0 || hasErrors ? '8px' : 0,
              padding: '8px 10px',
              background: layerBg('network'),
              border: layerBorder('network'),
              borderRadius: 'var(--radius-sm)',
              fontSize: '0.73rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '5px',
            }}
          >
            <div style={{ fontWeight: 700, color: 'var(--text-heading)', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Globe size={14} style={{ color: 'var(--status-success)' }} />
              Сетевые интерфейсы, маршрутизация и открытые порты
            </div>

            {netIfaces.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontFamily: 'var(--font-mono)', fontSize: '0.69rem' }}>
                {netIfaces.slice(0, expanded ? 10 : 3).map((ifc, ii) => (
                  <div
                    key={`nic-${ii}`}
                    style={{
                      padding: '4px 7px',
                      background: 'var(--bg-surface-hover)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-sm)',
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: '6px',
                    }}
                  >
                    <strong style={{ color: 'var(--text-heading)' }}>🔌 {ifc.name}</strong>
                    {ifc.speed && <span className="text-muted">[{ifc.speed}]</span>}
                    {asArr(ifc.ips).map((ip, ipi) => (
                      <span key={ipi} style={{ color: 'var(--accent-primary)', fontWeight: 700 }}>
                        {ip}
                      </span>
                    ))}
                    {asArr(ifc.gateways).length > 0 && (
                      <span style={{ color: 'var(--text-secondary)' }}>GW: {asArr(ifc.gateways).join(', ')}</span>
                    )}
                    {asArr(ifc.dns_servers).length > 0 && (
                      <span style={{ color: 'var(--text-secondary)' }}>DNS: {asArr(ifc.dns_servers).join(', ')}</span>
                    )}
                    {ifc.mac && <span style={{ color: 'var(--text-muted)', marginLeft: 'auto' }}>{ifc.mac}</span>}
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', fontFamily: 'var(--font-mono)', fontSize: '0.7rem' }}>
              {asArr(node.bound_domains).map((d, di) => (
                <span
                  key={`d-${di}`}
                  style={{
                    padding: '2px 6px',
                    background: d.ssl_ok ? 'var(--status-success-bg)' : 'var(--status-warning-bg)',
                    color: d.ssl_ok ? 'var(--status-success)' : 'var(--status-warning)',
                    borderRadius: 'var(--radius-sm)',
                    fontWeight: 600,
                  }}
                >
                  🌐 {d.domain} → :{d.port}
                </span>
              ))}
              {asArr(node.bound_databases).map((dbi) => (
                <span
                  key={`db-${dbi.id}`}
                  style={{
                    padding: '2px 6px',
                    background: 'var(--bg-surface-active)',
                    border: '1px solid var(--border-default)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  🗄 {dbi.name} ({dbi.engine}:{dbi.port})
                </span>
              ))}
              {ports.slice(0, expanded ? 28 : 8).map((p, pi) => (
                <span
                  key={`p-${pi}`}
                  style={{
                    padding: '1px 6px',
                    background: 'var(--bg-surface-hover)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 'var(--radius-sm)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  :{p.port}{p.process ? ` ${p.process}` : ''}
                </span>
              ))}
              {ports.length === 0 && asArr(node.port_forwards).map((pf, pfi) => (
                <span key={`pf-${pfi}`} className="badge" style={{ fontSize: '0.68rem', padding: '1px 6px' }}>
                  {pf.name || 'PORT'} :{pf.ext_port ?? pf.external}→:{pf.int_port ?? pf.internal}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* УРОВЕНЬ 6: ВНУТРЕННИЕ СЕРВИСЫ, СЛУЖБЫ, ИХ СОСТОЯНИЕ И ОШИБКИ */}
        {(services.length > 0 || processes.length > 0 || !node.guest_snapshot) && (
          <div style={{ display: 'flex', alignItems: 'stretch', gap: '8px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '16px', flexShrink: 0 }}>
              <SchemaPortDot
                color={
                  issueLayers.has('services') || services.some((s) => s.is_healthy === false)
                    ? 'var(--status-danger)'
                    : 'var(--accent-secondary)'
                }
              />
              {hasErrors && <div style={{ width: '2px', flex: 1, background: 'var(--status-danger)', minHeight: '10px' }} />}
            </div>
            <div
              style={{
                flex: 1,
                marginBottom: hasErrors ? '8px' : 0,
                padding: '9px 10px',
                background:
                  issueLayers.has('services') || services.some((s) => s.is_healthy === false)
                    ? 'rgba(239, 68, 68, 0.06)'
                    : 'var(--bg-surface)',
                border:
                  issueLayers.has('services') || services.some((s) => s.is_healthy === false)
                    ? '1.5px solid var(--status-danger)'
                    : '1px solid var(--border-default)',
                borderRadius: 'var(--radius-sm)',
                fontSize: '0.73rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
              }}
            >
              <div style={{ fontWeight: 700, color: 'var(--text-heading)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <Activity size={14} style={{ color: 'var(--accent-secondary)' }} />
                  Внутренние сервисы и службы ({services.length})
                </span>
                {node.guest_snapshot && (
                  services.some((s) => s.is_healthy === false) ? (
                    <span
                      style={{
                        padding: '1px 7px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--status-danger)',
                        color: '#fff',
                        fontSize: '0.68rem',
                        fontWeight: 700,
                      }}
                    >
                      ⚠ Сбой служб: {services.filter((s) => s.is_healthy === false).length}
                    </span>
                  ) : (
                    <span
                      style={{
                        padding: '1px 7px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--status-success-bg)',
                        color: 'var(--status-success)',
                        fontSize: '0.68rem',
                        fontWeight: 700,
                      }}
                    >
                      ✔ Все службы работают (ошибок нет)
                    </span>
                  )
                )}
              </div>

              {!node.guest_snapshot && (
                <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                  Чтобы увидеть, какие сервисы (веб, БД, AD, Docker, системные службы) запущены внутри этой машины и есть ли у них ошибки, нажмите «Обновить» или укажите пароль гостевой ОС в «Подробнее →».
                </div>
              )}

              {/* Упавшие или остановленные службы — сразу наглядно красным списком */}
              {services.filter((s) => s.is_healthy === false).map((badSv, bsi) => (
                <div
                  key={`bad-sv-${bsi}`}
                  style={{
                    padding: '6px 8px',
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--status-danger)',
                    borderLeft: '3px solid var(--status-danger)',
                    borderRadius: 'var(--radius-sm)',
                    fontSize: '0.71rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap' }}>
                    <strong style={{ color: 'var(--status-danger)' }}>
                      ✕ {badSv.display_name || badSv.name} <span className="text-muted">({badSv.name})</span>
                    </strong>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.67rem', color: 'var(--status-danger)', fontWeight: 700 }}>
                      НЕ РАБОТАЕТ
                    </span>
                  </div>
                  {badSv.error && <div style={{ color: 'var(--text-secondary)', marginTop: '2px' }}>{badSv.error}</div>}
                  {badSv.fix_hint && (
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.68rem', color: 'var(--accent-primary)', marginTop: '2px' }}>
                      Команда запуска: {badSv.fix_hint}
                    </div>
                  )}
                </div>
              ))}

              {/* Работающие службы с человеческими названиями и портами */}
              {services.filter((s) => s.is_healthy !== false).length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', fontSize: '0.69rem' }}>
                  {services
                    .filter((s) => s.is_healthy !== false)
                    .slice(0, showAllServices ? 80 : (expanded ? 18 : 8))
                    .map((sv, svi) => {
                      const svPorts = asArr(sv.ports);
                      const isKey = sv.is_key_service || svPorts.length > 0;
                      return (
                        <span
                          key={`sv-${svi}`}
                          title={`${sv.display_name || sv.name} (${sv.name})${sv.category ? ` · ${sv.category}` : ''}`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            padding: '2px 7px',
                            background: isKey ? 'var(--bg-surface-hover)' : 'var(--bg-surface)',
                            border: `1px solid ${isKey ? 'var(--border-default)' : 'var(--border-subtle)'}`,
                            borderRadius: 'var(--radius-sm)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          <span style={{ color: 'var(--status-success)', fontSize: '0.66rem' }}>●</span>
                          <strong style={{ fontWeight: isKey ? 700 : 500 }}>
                            {sv.display_name && sv.display_name.length <= 28 ? sv.display_name : sv.name}
                          </strong>
                          {svPorts.length > 0 && (
                            <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-primary)', fontWeight: 700 }}>
                              :{svPorts.join(',:')}
                            </span>
                          )}
                        </span>
                      );
                    })}
                  {services.filter((s) => s.is_healthy !== false).length > (expanded ? 18 : 8) && (
                    <button
                      type="button"
                      onClick={() => setShowAllServices((v) => !v)}
                      style={{
                        padding: '2px 8px',
                        fontSize: '0.69rem',
                        fontWeight: 700,
                        color: 'var(--accent-primary)',
                        background: 'var(--accent-primary-light)',
                        border: '1px solid var(--accent-primary)',
                        borderRadius: 'var(--radius-sm)',
                        cursor: 'pointer',
                      }}
                    >
                      {showAllServices
                        ? 'Свернуть ▲'
                        : `Показать все ${services.filter((s) => s.is_healthy !== false).length} служб ▼`}
                    </button>
                  )}
                </div>
              )}

              {processes.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', fontFamily: 'var(--font-mono)', fontSize: '0.68rem', color: 'var(--text-secondary)', paddingTop: '2px', borderTop: '1px dashed var(--border-subtle)' }}>
                  <span className="text-muted">Активные процессы в памяти:</span>
                  {processes.slice(0, expanded ? 10 : 4).map((pr, pri) => (
                    <span
                      key={`pr-${pri}`}
                      style={{
                        padding: '1px 6px',
                        background: 'var(--bg-surface)',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      {pr.name || pr.command}
                      {pr.mem_mb != null ? ` (${pr.mem_mb} МБ)` : pr.mem_pct ? ` (${pr.mem_pct}% RAM)` : ''}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* БЛОК ДИАГНОСТИКИ «ГДЕ ОШИБКА» НА САМОЙ СХЕМЕ */}
        {hasErrors && (
          <div style={{ display: 'flex', alignItems: 'stretch', gap: '8px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '16px', flexShrink: 0 }}>
              <SchemaPortDot color="var(--status-danger)" />
            </div>
            <div
              style={{
                flex: 1,
                padding: '9px 11px',
                background: 'var(--status-danger-bg)',
                border: '1.5px solid var(--status-danger)',
                borderRadius: 'var(--radius-sm)',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.76rem', fontWeight: 800, color: 'var(--status-danger)' }}>
                <AlertTriangle size={14} /> ОБНАРУЖЕНЫ ПРОБЛЕМЫ — ГДЕ ОШИБКА ({issues.length})
              </div>
              {issues.slice(0, expanded ? 15 : 4).map((iss, ii) => (
                <div
                  key={ii}
                  style={{
                    padding: '6px 8px',
                    background: 'var(--bg-surface)',
                    borderLeft: `3px solid ${iss.severity === 'critical' ? 'var(--status-danger)' : 'var(--status-warning)'}`,
                    borderRadius: 'var(--radius-sm)',
                    fontSize: '0.73rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap' }}>
                    <strong style={{ color: 'var(--text-heading)' }}>
                      [{LAYER_LABELS[iss.layer] || iss.layer}] {iss.component}: {iss.title}
                    </strong>
                    {iss.timestamp && (
                      <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                        {iss.timestamp}
                      </span>
                    )}
                  </div>
                  {iss.message && (
                    <div style={{ color: 'var(--text-secondary)', marginTop: '2px', wordBreak: 'break-word' }}>
                      {iss.message}
                    </div>
                  )}
                  {iss.fix_hint && (
                    <div style={{ color: 'var(--accent-primary)', marginTop: '3px', fontSize: '0.71rem', fontWeight: 600 }}>
                      Как исправить: {iss.fix_hint}
                    </div>
                  )}
                </div>
              ))}
              {!expanded && issues.length > 4 && (
                <div style={{ fontSize: '0.72rem', color: 'var(--status-danger)', fontWeight: 600 }}>
                  + ещё {issues.length - 4} ошибок (откройте инспектор узла для полного списка)
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Полная визуальная схема всей инфраструктуры (Хост -> Шины L2 кластеров + Шина одиночных и внешних серверов -> Внутренние схемы ВМ и Hyper-V).
 */
export default function ArchitectureSchemaDiagram({
  host = {},
  clusters = [],
  nodes = [],
  onSelectNode,
  onProbeNode,
  collectingNodeKey = null,
}) {
  const [zoom, setZoom] = useState(100);
  const [onlyIssues, setOnlyIssues] = useState(false);

  const nodeByKey = {};
  nodes.forEach((n) => {
    nodeByKey[n.node_key] = n;
  });

  const visibleNodes = onlyIssues ? nodes.filter((n) => (n.issues_count || 0) > 0) : nodes;
  const visibleKeys = new Set(visibleNodes.map((n) => n.node_key));
  const standaloneNodes = visibleNodes.filter((n) => !n.cluster_id);
  const visibleClusters = clusters.filter((c) =>
    !onlyIssues ? true : (c.nodes || []).some((cn) => visibleKeys.has(cn.node_key))
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {/* Панель управления холстом схемы */}
      <div
        className="glass-card"
        style={{
          padding: '10px 14px',
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '10px',
          fontSize: '0.78rem',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '14px' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ width: '10px', height: '10px', background: 'var(--accent-primary)', borderRadius: '2px' }} />
            Хост и L2-шины кластеров
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ width: '10px', height: '10px', background: '#0284c7', borderRadius: '2px' }} />
            Windows / Hyper-V и вложенные ВМ
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ width: '10px', height: '10px', background: 'var(--status-danger)', borderRadius: '2px' }} />
            Узел или слой с ошибкой
          </span>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            className={onlyIssues ? 'btn btn-primary' : 'btn btn-secondary'}
            style={{ padding: '4px 10px', fontSize: '0.75rem' }}
            onClick={() => setOnlyIssues(!onlyIssues)}
          >
            <AlertTriangle size={14} /> Только с ошибками
          </button>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: 'var(--bg-surface-hover)', padding: '2px 6px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)' }}>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(65, z - 10))}
              style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: '2px 6px', fontWeight: 700, color: 'var(--text-primary)' }}
            >
              −
            </button>
            <span style={{ fontFamily: 'var(--font-mono)', minWidth: '42px', textAlign: 'center', fontSize: '0.75rem' }}>
              {zoom}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(130, z + 10))}
              style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: '2px 6px', fontWeight: 700, color: 'var(--text-primary)' }}
            >
              +
            </button>
            {zoom !== 100 && (
              <button
                type="button"
                onClick={() => setZoom(100)}
                style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: '2px 6px', fontSize: '0.72rem', color: 'var(--accent-primary)' }}
              >
                100%
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Холст интерактивной схемы с сеткой чертежа */}
      <div
        className="glass-card"
        style={{
          padding: '22px',
          overflowX: 'auto',
          backgroundImage: 'radial-gradient(var(--border-default) 1px, transparent 1px)',
          backgroundSize: '18px 18px',
        }}
      >
        <div
          style={{
            zoom: `${zoom}%`,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            minWidth: '320px',
          }}
        >
          {/* 1. КОРНЕВОЙ БЛОК СХЕМЫ — ХОСТ-ГИПЕРВИЗОР */}
          <div
            style={{
              width: '100%',
              maxWidth: '780px',
              padding: '14px 18px',
              background: 'var(--bg-surface)',
              border: '2px solid var(--accent-primary)',
              borderRadius: 'var(--radius-sm)',
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <Server size={20} style={{ color: 'var(--accent-primary)' }} />
              <div>
                <div style={{ fontWeight: 800, fontSize: '0.96rem', color: 'var(--text-heading)' }}>
                  ХОСТ-ГИПЕРВИЗОР: {host.hostname || 'aegis-host'}
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                  {host.outer_platform || 'Bare Metal'} · {host.hypervisor_stack || 'K3s + KubeVirt + Multus + LVM'}
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', fontFamily: 'var(--font-mono)', fontSize: '0.74rem' }}>
              <span className="badge" style={{ padding: '3px 8px' }}>{host.cpu_cores || 1} CPU</span>
              <span className="badge" style={{ padding: '3px 8px' }}>{host.ram_used_gb || 0}/{host.ram_total_gb || 0} ГБ RAM</span>
              <span className="badge" style={{ padding: '3px 8px' }}>{host.disk_used_gb || 0}/{host.disk_total_gb || 0} ГБ Диск</span>
            </div>
          </div>

          {/* 2. ШИНЫ КЛАСТЕРОВ L2 MULTUS */}
          {visibleClusters.map((cluster) => {
            const cNodes = (cluster.nodes || [])
              .map((cn) => nodeByKey[cn.node_key])
              .filter((x) => x && visibleKeys.has(x.node_key));
            return (
              <div key={`schema-cluster-${cluster.id}`} style={{ width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                <SchemaVerticalDrop height={28} color="var(--accent-primary)" />
                <div
                  style={{
                    width: '100%',
                    padding: '10px 16px',
                    background: 'var(--accent-primary-light)',
                    border: '2px solid var(--accent-primary)',
                    borderRadius: 'var(--radius-sm)',
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontFamily: 'var(--font-mono)', fontSize: '0.82rem', fontWeight: 800, color: 'var(--accent-primary)' }}>
                    <Network size={16} />
                    ШИНА КЛАСТЕРА L2 MULTUS: «{cluster.name}» · {cluster.network_name} ({cluster.subnet})
                  </div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                    Узлов: <strong>{cluster.running_nodes}/{cluster.nodes_count}</strong> · Стек: {(cluster.detected_roles || []).join(', ') || 'Изолированная L2 сеть'}
                  </div>
                </div>

                {/* Ответвления от шины кластера к каждому узлу кластера */}
                <div
                  style={{
                    width: '100%',
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'center',
                    alignItems: 'flex-start',
                    gap: '16px',
                    paddingTop: '0',
                  }}
                >
                  {cNodes.map((cnode) => (
                    <div
                      key={`c-branch-${cnode.node_key}`}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        flex: '1 1 400px',
                        maxWidth: '560px',
                      }}
                    >
                      <SchemaVerticalDrop height={24} color="var(--accent-primary)" />
                      <SingleNodeSchematicCard
                        node={cnode}
                        onSelectNode={onSelectNode}
                        onProbeNode={onProbeNode}
                        probing={collectingNodeKey === cnode.node_key}
                      />
                    </div>
                  ))}
                </div>
              </div>
            );
          })}

          {/* 3. ШИНА ОДИНОЧНЫХ ВМ И ВНЕШНИХ ПОДКЛЮЧЁННЫХ КОМПЬЮТЕРОВ/СЕРВЕРОВ */}
          {standaloneNodes.length > 0 && (
            <div style={{ width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              <SchemaVerticalDrop height={28} color="var(--accent-secondary)" dashed />
              <div
                style={{
                  width: '100%',
                  padding: '9px 16px',
                  background: 'var(--bg-surface)',
                  border: '2px dashed var(--accent-secondary)',
                  borderRadius: 'var(--radius-sm)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '8px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontFamily: 'var(--font-mono)', fontSize: '0.8rem', fontWeight: 800, color: 'var(--accent-secondary)' }}>
                  <Activity size={16} />
                  СЕГМЕНТ САМОСТОЯТЕЛЬНЫХ ВМ И ВНЕШНИХ СЕРВЕРОВ ({standaloneNodes.length})
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                  Локальные ВМ KubeVirt, SSH-хосты и внешние компьютеры с агент-скриптом
                </div>
              </div>

              <div
                style={{
                  width: '100%',
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'center',
                  alignItems: 'flex-start',
                  gap: '16px',
                }}
              >
                {standaloneNodes.map((snode) => (
                  <div
                    key={`s-branch-${snode.node_key}`}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      flex: '1 1 400px',
                      maxWidth: '560px',
                    }}
                  >
                    <SchemaVerticalDrop height={22} color="var(--accent-secondary)" dashed />
                    <SingleNodeSchematicCard
                      node={snode}
                      onSelectNode={onSelectNode}
                      onProbeNode={onProbeNode}
                      probing={collectingNodeKey === snode.node_key}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {visibleClusters.length === 0 && standaloneNodes.length === 0 && (
            <div style={{ padding: '40px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
              {onlyIssues
                ? 'Отлично! Узлов с ошибками сейчас не обнаружено.'
                : 'Нет узлов для построения схемы.'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
