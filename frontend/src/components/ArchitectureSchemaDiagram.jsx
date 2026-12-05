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
  ChevronDown,
  ChevronUp,
} from 'lucide-react';

const LAYER_LABELS = {
  hardware: 'Ресурсы сервера',
  os: 'Операционная система',
  ad: 'Active Directory и DNS',
  hyperv: 'Гипервизор Hyper-V',
  containers: 'Контейнеры и приложения',
  storage: 'Диски и хранилище',
  network: 'Сеть и домены',
  services: 'Системные службы',
};

const asArr = (v) => (Array.isArray(v) ? v : v !== null && v !== undefined && v !== '' ? [v] : []);

function formatUptimeHuman(sec) {
  const s = Number(sec || 0);
  if (!s || s <= 0) return '';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} дн ${h} ч`;
  if (h > 0) return `${h} ч ${m} мин`;
  return `${Math.max(1, m)} мин`;
}

function isInternalVirtualNic(name = '') {
  const low = String(name).toLowerCase();
  return (
    low === 'lo' ||
    low.startsWith('docker') ||
    low.startsWith('br-') ||
    low.startsWith('veth') ||
    low.startsWith('cni') ||
    low.startsWith('flannel') ||
    low.startsWith('virbr') ||
    low.startsWith('cali')
  );
}

function isSystemBootPartition(mount = '') {
  const m = String(mount).toLowerCase();
  return m === '/boot' || m === '/boot/efi' || m.startsWith('/snap/');
}

function ConnectorArrowDown({ label = '' }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px', padding: '4px 0' }}>
      <div style={{ width: '2px', height: '18px', background: 'var(--border-hover)' }} />
      {label && (
        <span
          style={{
            fontSize: '0.78rem',
            fontWeight: 600,
            color: 'var(--text-secondary)',
            padding: '2px 10px',
            borderRadius: '999px',
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-default)',
          }}
        >
          {label}
        </span>
      )}
      <div style={{ width: '2px', height: '14px', background: 'var(--border-hover)' }} />
    </div>
  );
}

/**
 * Наглядный, крупный и понятный список всех сервисов, открытых портов и сбоев служб узла.
 */
export function NodeServicesHealthSection({ node, onRequestProbe }) {
  const [filter, setFilter] = useState('key'); // 'key' | 'all' | 'failed' | 'procs'
  const [query, setQuery] = useState('');
  const [copiedFix, setCopiedFix] = useState('');

  const snap = node?.guest_snapshot || {};
  const services = asArr(snap.services);
  const processes = asArr(snap.processes);
  const containers = asArr(snap.docker_containers);
  const ports = asArr(snap.listening_ports);

  const isFailedSvc = (s) =>
    s.is_healthy === false ||
    ['failed', 'stopped', 'dead', 'crashed', 'error'].includes(String(s.status || '').toLowerCase());

  const failedServices = services.filter(isFailedSvc);
  const keyServices = services.filter((s) => isFailedSvc(s) || s.is_key_service || asArr(s.ports).length > 0);
  const effectiveDefault = keyServices.length > 0 ? filter : (filter === 'key' ? 'all' : filter);

  const q = query.trim().toLowerCase();
  const visibleServices = services.filter((sv) => {
    const bad = isFailedSvc(sv);
    if (effectiveDefault === 'failed' && !bad) return false;
    if (effectiveDefault === 'key' && !(bad || sv.is_key_service || asArr(sv.ports).length > 0)) return false;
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
        className="explorer-section-box"
        style={{
          padding: '28px 20px',
          textAlign: 'center',
          alignItems: 'center',
          gap: '12px',
        }}
      >
        <Activity size={32} style={{ color: 'var(--text-muted)' }} />
        <div style={{ fontWeight: 700, fontSize: '1rem', color: 'var(--text-heading)' }}>
          Внутренние службы для «{node?.name}» ещё не опрошены
        </div>
        <div style={{ fontSize: '0.88rem', color: 'var(--text-secondary)', maxWidth: '520px', lineHeight: 1.5 }}>
          Нажмите кнопку ниже, чтобы подключиться к системе и посмотреть все запущенные внутри программы, открытые порты и состояние служб.
        </div>
        {onRequestProbe && (
          <button type="button" className="btn btn-primary" onClick={() => onRequestProbe(node.node_key)}>
            <RefreshCw size={16} /> Опросить сервисы сейчас
          </button>
        )}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Крупный статус: есть ли ошибки служб */}
      <div
        style={{
          padding: '14px 18px',
          borderRadius: 'var(--radius-md)',
          background: failedServices.length > 0 ? 'var(--status-danger-bg)' : 'var(--status-success-bg)',
          border: `1px solid ${failedServices.length > 0 ? 'var(--status-danger)' : 'rgba(16, 185, 129, 0.35)'}`,
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          {failedServices.length > 0 ? (
            <AlertTriangle size={24} style={{ color: 'var(--status-danger)', flexShrink: 0 }} />
          ) : (
            <CheckCircle2 size={24} style={{ color: 'var(--status-success)', flexShrink: 0 }} />
          )}
          <div>
            <div style={{ fontWeight: 700, fontSize: '0.96rem', color: 'var(--text-heading)' }}>
              {failedServices.length > 0
                ? `Найдены неработающие службы: ${failedServices.length}`
                : 'Все автозапускаемые службы работают исправно'}
            </div>
            <div style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
              Активных служб: <strong>{services.length - failedServices.length}</strong> · Основных сервисов: <strong>{keyServices.length}</strong> · Открытых портов: <strong>{ports.length}</strong>
              {containers.length > 0 ? ` · Docker-контейнеров: ${containers.length}` : ''}
            </div>
          </div>
        </div>
      </div>

      {/* Вкладки фильтрации служб + поиск */}
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
        <div className="explorer-seg-tabs">
          <button
            type="button"
            className={`explorer-seg-tab ${effectiveDefault === 'key' ? 'active' : ''}`}
            onClick={() => setFilter('key')}
          >
            Основные сервисы <span className="explorer-seg-count">{keyServices.length}</span>
          </button>
          <button
            type="button"
            className={`explorer-seg-tab ${effectiveDefault === 'all' ? 'active' : ''}`}
            onClick={() => setFilter('all')}
          >
            Все службы <span className="explorer-seg-count">{services.length}</span>
          </button>
          {failedServices.length > 0 && (
            <button
              type="button"
              className={`explorer-seg-tab ${effectiveDefault === 'failed' ? 'active' : ''}`}
              onClick={() => setFilter('failed')}
            >
              Сбои <span className="explorer-seg-count danger">{failedServices.length}</span>
            </button>
          )}
          <button
            type="button"
            className={`explorer-seg-tab ${effectiveDefault === 'procs' ? 'active' : ''}`}
            onClick={() => setFilter('procs')}
          >
            Процессы <span className="explorer-seg-count">{processes.length}</span>
          </button>
        </div>

        {effectiveDefault !== 'procs' && (
          <div style={{ position: 'relative', minWidth: '240px', flex: '1 1 240px', maxWidth: '340px' }}>
            <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input
              type="text"
              className="form-control"
              style={{ paddingLeft: '36px', height: '38px', fontSize: '0.88rem' }}
              placeholder="Поиск сервиса или порта..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}
      </div>

      {/* Список процессов или карточек служб */}
      {effectiveDefault === 'procs' ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '10px' }}>
          {processes.length === 0 ? (
            <div className="text-muted" style={{ fontSize: '0.9rem' }}>Список процессов пуст.</div>
          ) : (
            processes.map((pr, idx) => (
              <div
                key={idx}
                className="explorer-service-item"
                style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--text-heading)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {pr.name || pr.command}
                  </div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                    PID {pr.pid}{pr.user ? ` · ${pr.user}` : ''}
                  </div>
                </div>
                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: '0.88rem', color: 'var(--accent-primary)', fontFamily: 'var(--font-mono)' }}>
                    {pr.mem_mb != null ? `${pr.mem_mb} МБ` : `${pr.mem_pct || 0}% RAM`}
                  </div>
                  {pr.cpu && <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>CPU {pr.cpu}%</div>}
                </div>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="explorer-service-grid">
          {visibleServices.length === 0 ? (
            <div className="text-muted" style={{ fontSize: '0.9rem', padding: '12px 4px' }}>
              По выбранному фильтру служб не найдено.
            </div>
          ) : (
            visibleServices.map((sv, idx) => {
              const bad = isFailedSvc(sv);
              const svPorts = asArr(sv.ports);
              return (
                <div key={`${sv.name}-${idx}`} className={`explorer-service-item ${bad ? 'failed' : ''}`}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: '0.92rem', color: 'var(--text-heading)', lineHeight: 1.3 }}>
                        {sv.display_name || sv.name}
                      </div>
                      <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', marginTop: '2px' }}>
                        {sv.name}{sv.pid ? ` · PID ${sv.pid}` : ''}
                      </div>
                    </div>
                    <span
                      className={bad ? 'badge badge-danger' : 'badge badge-success'}
                      style={{ flexShrink: 0, fontSize: '0.76rem' }}
                    >
                      {bad ? 'Остановлена' : 'Работает'}
                    </span>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', marginTop: '2px' }}>
                    {sv.category && (
                      <span
                        style={{
                          fontSize: '0.76rem',
                          padding: '2px 8px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--bg-surface-hover)',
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
                          fontSize: '0.78rem',
                          fontFamily: 'var(--font-mono)',
                          fontWeight: 700,
                          padding: '2px 8px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--accent-primary-light)',
                          color: 'var(--accent-primary)',
                        }}
                      >
                        Порт :{pt}
                      </span>
                    ))}
                    {sv.mem_mb != null && sv.mem_mb > 0 && (
                      <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginLeft: 'auto', fontFamily: 'var(--font-mono)' }}>
                        {sv.mem_mb} МБ
                      </span>
                    )}
                  </div>

                  {bad && (
                    <div
                      style={{
                        marginTop: '4px',
                        padding: '8px 10px',
                        background: 'var(--bg-surface)',
                        borderRadius: 'var(--radius-sm)',
                        border: '1px solid rgba(239, 68, 68, 0.3)',
                        fontSize: '0.82rem',
                      }}
                    >
                      <div style={{ color: 'var(--status-danger)', fontWeight: 600 }}>
                        {sv.error || 'Служба остановлена или завершилась с ошибкой'}
                      </div>
                      {sv.fix_hint && (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginTop: '6px', fontFamily: 'var(--font-mono)', fontSize: '0.78rem', color: 'var(--text-primary)' }}>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {sv.fix_hint}
                          </span>
                          <button
                            type="button"
                            className="btn-icon"
                            title="Скопировать команду запуска"
                            onClick={() => copyFix(sv.fix_hint, sv.name)}
                          >
                            {copiedFix === sv.name ? <Check size={14} color="var(--status-success)" /> : <Copy size={14} />}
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

/**
 * Понятная, просторная и читаемая карточка устройства одного сервера или виртуальной машины.
 * Без обрезки высоты и без мелкого нечитаемого текста.
 */
export function SingleNodeSchematicCard({
  node,
  onSelectNode,
  onProbeNode,
  probing = false,
  expanded = false,
}) {
  const [showAllSvcs, setShowAllSvcs] = useState(false);
  const [showTechDetails, setShowTechDetails] = useState(false);

  const snap = node.guest_snapshot || {};
  const osInfo = snap.os_info || {};
  const hv = snap.hyperv || {};
  const domSvcs = snap.domain_services || {};
  const pve = snap.proxmox || {};
  const containers = asArr(snap.docker_containers);
  const k8sPods = asArr(snap.k8s_pods);
  const wslList = asArr(snap.wsl_distros);
  const kvmDomains = asArr(snap.kvm_domains);
  const fsList = asArr(snap.filesystems);
  const smbShares = asArr(snap.smb_shares || snap.shares);
  const netIfaces = asArr(snap.guest_interfaces);
  const ports = asArr(snap.listening_ports);
  const roles = asArr(snap.roles);
  const services = asArr(snap.services);
  const issues = asArr(node.issues);

  const failedServices = services.filter(
    (s) => s.is_healthy === false || ['failed', 'stopped', 'dead', 'crashed', 'error'].includes(String(s.status || '').toLowerCase())
  );
  const healthyServices = services.filter((s) => !failedServices.includes(s));
  const keyRunningServices = healthyServices.filter((s) => s.is_key_service || asArr(s.ports).length > 0);
  const displayServices = keyRunningServices.length > 0 ? keyRunningServices : healthyServices;

  // Фильтруем основные диски от мелких загрузочных разделов (/boot/efi)
  const mainFilesystems = fsList.filter((fs) => !isSystemBootPartition(fs.mount || fs.mountpoint));
  const primaryFs = mainFilesystems[0] || fsList[0] || null;

  // Фильтруем реальные сетевые адаптеры от внутренних мостов docker0 / br-*
  const primaryIfaces = netIfaces.filter((ifc) => !isInternalVirtualNic(ifc.name));
  const shownIfaces = primaryIfaces.length > 0 ? primaryIfaces : netIfaces.slice(0, 2);

  const cpuPct = Number(node.live_cpu_pct ?? osInfo.cpu_usage_pct ?? 0);
  const ramTotalGb = osInfo.ram_total_mb
    ? Math.round((osInfo.ram_total_mb / 1024) * 10) / 10
    : Number(node.memory_gb || 0);
  const ramUsedGb = osInfo.ram_used_mb != null
    ? Math.round((osInfo.ram_used_mb / 1024) * 10) / 10
    : (node.live_ram_mb != null ? Math.round((node.live_ram_mb / 1024) * 10) / 10 : 0);
  const ramPct = Number(osInfo.ram_usage_pct || (ramTotalGb > 0 ? Math.round((ramUsedGb / ramTotalGb) * 100) : 0));
  const diskPct = primaryFs ? Number(primaryFs.used_pct ?? primaryFs.usage_pct ?? 0) : 0;

  const hasErrors = issues.length > 0 || failedServices.length > 0;
  const sourceLabel =
    node.source === 'agent'
      ? 'Внешний сервер (Агент)'
      : node.source === 'external'
      ? 'Внешний сервер (SSH)'
      : 'Виртуальная машина';

  const roleSummary = domSvcs.is_domain_controller
    ? `Контроллер домена Active Directory (${domSvcs.domain_name || osInfo.domain || 'DC'})`
    : hv.enabled
    ? `Сервер Microsoft Hyper-V (виртуалок внутри: ${asArr(hv.vms).length})`
    : pve.enabled
    ? `Сервер виртуализации Proxmox VE`
    : containers.length > 0
    ? `Приложения в Docker (${containers.map((c) => c.name).slice(0, 3).join(', ')})`
    : roles.length > 0
    ? roles.slice(0, 4).map((r) => r.display_name || r.name).join(' · ')
    : osInfo.os_name || `Сервер ${(node.os_type || 'Linux').toUpperCase()}`;

  return (
    <div className={`explorer-node-card ${hasErrors ? 'has-issues' : ''}`}>
      {/* 1. ШАПКА КАРТОЧКИ СЕРВЕРА / ВМ */}
      <div className="explorer-node-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
          <div
            style={{
              width: '40px',
              height: '40px',
              borderRadius: 'var(--radius-md)',
              background: hasErrors ? 'var(--status-danger-bg)' : 'var(--accent-primary-light)',
              color: hasErrors ? 'var(--status-danger)' : 'var(--accent-primary)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <Monitor size={20} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
              <span
                style={{
                  fontSize: '1.08rem',
                  fontWeight: 800,
                  color: 'var(--text-heading)',
                  cursor: onSelectNode ? 'pointer' : 'default',
                }}
                onClick={() => onSelectNode && onSelectNode(node)}
              >
                {node.name}
              </span>
              <span className="badge" style={{ fontSize: '0.76rem', padding: '3px 9px' }}>
                {sourceLabel}
              </span>
              {node.k8s_node && (
                <span className="badge badge-info" style={{ fontSize: '0.75rem', padding: '3px 9px', fontFamily: 'var(--font-mono)' }}>
                  Нода: {node.k8s_node}
                </span>
              )}
              {node.primary_ip && (
                <code
                  style={{
                    fontSize: '0.82rem',
                    fontFamily: 'var(--font-mono)',
                    padding: '2px 8px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-surface-hover)',
                    color: 'var(--text-primary)',
                    fontWeight: 600,
                  }}
                >
                  {node.primary_ip}
                </code>
              )}
              {node.cluster_ip && node.cluster_ip !== node.primary_ip && (
                <code
                  style={{
                    fontSize: '0.8rem',
                    fontFamily: 'var(--font-mono)',
                    padding: '2px 8px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--accent-primary-light)',
                    color: 'var(--accent-primary)',
                    fontWeight: 600,
                  }}
                >
                  Кластер: {node.cluster_ip}
                </code>
              )}
            </div>
            <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginTop: '3px' }}>
              {osInfo.os_name || `ОС ${(node.os_type || 'Linux').toUpperCase()}`}
              {osInfo.uptime_sec > 0 ? ` · Работает без перезагрузки: ${formatUptimeHuman(osInfo.uptime_sec)}` : ''}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
          {hasErrors ? (
            <span className="badge badge-danger" style={{ fontSize: '0.8rem', padding: '5px 10px' }}>
              <AlertTriangle size={14} /> Проблем: {issues.length || failedServices.length}
            </span>
          ) : node.guest_snapshot ? (
            <span className="badge badge-success" style={{ fontSize: '0.8rem', padding: '5px 10px' }}>
              <CheckCircle2 size={14} /> Всё исправно
            </span>
          ) : (
            <span className="badge badge-warning" style={{ fontSize: '0.8rem', padding: '5px 10px' }}>
              Ожидает опроса
            </span>
          )}

          {node.source === 'agent' && (
            <span
              className="badge"
              style={{
                fontSize: '0.78rem',
                padding: '5px 10px',
                background: node.agent_loop_seconds > 0 ? 'var(--accent-primary-light)' : 'var(--bg-surface-hover)',
                color: node.agent_loop_seconds > 0 ? 'var(--accent-primary)' : 'var(--text-secondary)',
              }}
            >
              <Clock size={14} />
              {node.agent_loop_seconds > 0 ? `Таймер ${node.agent_loop_seconds}с` : 'Разовый отчёт'}
            </span>
          )}

          {onProbeNode && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => onProbeNode(node.node_key)}
              disabled={probing}
            >
              <RefreshCw size={14} className={probing || node.refresh_pending ? 'spin' : ''} />
              Обновить
            </button>
          )}

          {onSelectNode && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onSelectNode(node)}
            >
              Открыть подробно
            </button>
          )}
        </div>
      </div>

      {/* 2. ТЕЛО КАРТОЧКИ */}
      <div className="explorer-node-body">
        {/* Понятная строка: чем занимается этот сервер */}
        <div style={{ fontSize: '0.9rem', color: 'var(--text-primary)', lineHeight: 1.45 }}>
          <span className="text-muted">Что работает на сервере: </span>
          <strong>{roleSummary}</strong>
        </div>

        {/* ЕСЛИ ЕСТЬ ОШИБКИ — ПОКАЗЫВАЕМ СРАЗУ СВЕРХУ КАРТОЧКИ ПОНЯТНЫМ ЯЗЫКОМ! */}
        {issues.length > 0 && (
          <div
            style={{
              padding: '14px 16px',
              background: 'var(--status-danger-bg)',
              border: '1px solid rgba(239, 68, 68, 0.45)',
              borderRadius: 'var(--radius-md)',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, fontSize: '0.9rem', color: 'var(--status-danger)' }}>
              <AlertTriangle size={16} /> Что требует внимания ({issues.length})
            </div>
            {issues.slice(0, expanded ? 12 : 3).map((iss, ii) => (
              <div
                key={ii}
                style={{
                  padding: '10px 12px',
                  background: 'var(--bg-surface)',
                  borderRadius: 'var(--radius-sm)',
                  borderLeft: `3px solid ${iss.severity === 'critical' ? 'var(--status-danger)' : 'var(--status-warning)'}`,
                  fontSize: '0.86rem',
                  lineHeight: 1.45,
                }}
              >
                <div style={{ fontWeight: 700, color: 'var(--text-heading)' }}>
                  {LAYER_LABELS[iss.layer] ? `${LAYER_LABELS[iss.layer]} · ` : ''}{iss.title}
                </div>
                {iss.message && (
                  <div style={{ color: 'var(--text-secondary)', marginTop: '3px', wordBreak: 'break-word' }}>
                    {iss.message}
                  </div>
                )}
                {iss.fix_hint && (
                  <div style={{ color: 'var(--accent-primary)', marginTop: '5px', fontSize: '0.82rem', fontWeight: 600 }}>
                    Решение: {iss.fix_hint}
                  </div>
                )}
              </div>
            ))}
            {!expanded && issues.length > 3 && onSelectNode && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => onSelectNode(node)}
              >
                Показать ещё {issues.length - 3} уведомлений →
              </button>
            )}
          </div>
        )}

        {/* 3 НАГЛЯДНЫХ ИНДИКАТОРА РЕСУРСОВ (CPU / ПАМЯТЬ / ДИСК) */}
        <div className="explorer-gauges-grid">
          <div className="explorer-gauge-box">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.84rem' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: 'var(--text-secondary)', fontWeight: 600 }}>
                <Cpu size={16} style={{ color: 'var(--accent-primary)' }} /> Процессор
              </span>
              <strong style={{ color: 'var(--text-heading)' }}>
                {node.cpu_cores || osInfo.cpu_logical || 1} ядер · {cpuPct}%
              </strong>
            </div>
            <div className="progress-track" style={{ height: '6px' }}>
              <div className="progress-fill primary" style={{ width: `${Math.min(100, Math.max(3, cpuPct))}%` }} />
            </div>
            {osInfo.cpu_model && (
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {osInfo.cpu_model}
              </div>
            )}
          </div>

          <div className="explorer-gauge-box">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.84rem' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: 'var(--text-secondary)', fontWeight: 600 }}>
                <Layers size={16} style={{ color: '#0284c7' }} /> Память (ОЗУ)
              </span>
              <strong style={{ color: ramPct >= 90 ? 'var(--status-danger)' : 'var(--text-heading)' }}>
                {ramTotalGb > 0 ? `${ramUsedGb} / ${ramTotalGb} ГБ (${ramPct}%)` : '—'}
              </strong>
            </div>
            <div className="progress-track" style={{ height: '6px' }}>
              <div
                className="progress-fill primary"
                style={{
                  width: `${Math.min(100, Math.max(3, ramPct))}%`,
                  background: ramPct >= 90 ? 'var(--status-danger)' : undefined,
                }}
              />
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              {ramPct >= 90 ? 'Высокая нагрузка на память' : 'Достаточно свободной памяти'}
            </div>
          </div>

          <div className="explorer-gauge-box">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.84rem' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: 'var(--text-secondary)', fontWeight: 600 }}>
                <HardDrive size={16} style={{ color: 'var(--status-success)' }} /> Основной диск
              </span>
              <strong style={{ color: diskPct >= 85 ? 'var(--status-danger)' : 'var(--text-heading)' }}>
                {primaryFs
                  ? `${primaryFs.used_gb} / ${primaryFs.total_gb} ГБ (${diskPct}%)`
                  : node.disk_gb
                  ? `${node.disk_gb} ГБ`
                  : '—'}
              </strong>
            </div>
            <div className="progress-track" style={{ height: '6px' }}>
              <div
                className="progress-fill primary"
                style={{
                  width: `${Math.min(100, Math.max(3, diskPct || 5))}%`,
                  background: diskPct >= 85 ? 'var(--status-danger)' : undefined,
                }}
              />
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              {primaryFs ? <span>Раздел {primaryFs.mount || primaryFs.device} ({primaryFs.fstype})</span> : <span>Системный том</span>}
              {asArr(node.attached_volumes).length > 0 && (
                <span style={{ color: 'var(--accent-primary)', fontWeight: 600 }}>
                  + Доп. дисков: {asArr(node.attached_volumes).length}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* ACTIVE DIRECTORY / ДОМЕННЫЕ СЛУЖБЫ (если есть) */}
        {domSvcs.enabled && (domSvcs.is_domain_controller || asArr(domSvcs.dns_zones).length > 0) && (
          <div className="explorer-section-box" style={{ borderLeft: '3px solid #4f46e5' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, fontSize: '0.92rem', color: 'var(--text-heading)' }}>
                <Database size={16} style={{ color: '#4f46e5' }} />
                {domSvcs.is_domain_controller
                  ? `Контроллер домена Active Directory: ${domSvcs.domain_name || osInfo.domain}`
                  : 'Инфраструктурные службы DNS / DHCP / IIS'}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {[
                  ['AD (NTDS)', domSvcs.ntds_status],
                  ['DNS', domSvcs.dns_status],
                  ['Kerberos', domSvcs.kdc_status],
                  ['Netlogon', domSvcs.netlogon_status],
                ]
                  .filter(([, st]) => st)
                  .map(([lbl, st]) => {
                    const ok = String(st).toLowerCase() === 'running';
                    return (
                      <span key={lbl} className={ok ? 'badge badge-success' : 'badge badge-danger'} style={{ fontSize: '0.75rem' }}>
                        {lbl}: {ok ? 'Работает' : st}
                      </span>
                    );
                  })}
              </div>
            </div>
            {domSvcs.is_domain_controller && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '16px', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                <span>Пользователей: <strong style={{ color: 'var(--text-heading)' }}>{domSvcs.users_count || 0}</strong></span>
                <span>Компьютеров в домене: <strong style={{ color: 'var(--text-heading)' }}>{domSvcs.computers_count || asArr(domSvcs.computers).length}</strong></span>
                <span>Групп: <strong style={{ color: 'var(--text-heading)' }}>{domSvcs.groups_count || 0}</strong></span>
                <span>Зон DNS: <strong style={{ color: 'var(--text-heading)' }}>{asArr(domSvcs.dns_zones).length}</strong></span>
              </div>
            )}
          </div>
        )}

        {/* ВЛОЖЕННЫЕ ВИРТУАЛКИ HYPER-V / PROXMOX / DOCKER КОНТЕЙНЕРЫ */}
        {(hv.enabled || pve.enabled || containers.length > 0 || k8sPods.length > 0 || kvmDomains.length > 0) && (
          <div className="explorer-section-box">
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, fontSize: '0.92rem', color: 'var(--text-heading)' }}>
              <Boxes size={16} style={{ color: 'var(--accent-primary)' }} />
              Запущенные внутри приложения, контейнеры и виртуалки
            </div>

            {hv.enabled && asArr(hv.vms).length > 0 && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '10px' }}>
                {asArr(hv.vms).map((hvm, hi) => {
                  const vmUp = String(hvm.state || '').toLowerCase() === 'running';
                  return (
                    <div
                      key={hvm.id || hi}
                      style={{
                        padding: '10px 12px',
                        background: 'var(--bg-surface)',
                        border: '1px solid var(--border-default)',
                        borderLeft: `3px solid ${vmUp ? 'var(--status-success)' : 'var(--text-muted)'}`,
                        borderRadius: 'var(--radius-sm)',
                        fontSize: '0.84rem',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                        <strong style={{ color: 'var(--text-heading)' }}>{hvm.name}</strong>
                        <span className={vmUp ? 'badge badge-success' : 'badge'} style={{ fontSize: '0.74rem' }}>
                          {vmUp ? 'Включена' : hvm.state}
                        </span>
                      </div>
                      <div style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', marginTop: '4px' }}>
                        {hvm.cpu_count} CPU · {hvm.memory_assigned_mb || hvm.memory_startup_mb || 0} МБ ОЗУ
                        {asArr(hvm.nics)[0]?.ips?.[0] ? ` · IP ${asArr(hvm.nics)[0].ips[0]}` : ''}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {(containers.length > 0 || asArr(pve.vms).length > 0 || asArr(pve.lxc).length > 0 || wslList.length > 0) && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {containers.map((c, ci) => {
                  const badC = /exited \([1-9]|dead|restarting/i.test(`${c.state} ${c.status}`);
                  return (
                    <div
                      key={ci}
                      style={{
                        padding: '7px 12px',
                        background: 'var(--bg-surface)',
                        border: `1px solid ${badC ? 'var(--status-danger)' : 'var(--border-default)'}`,
                        borderRadius: 'var(--radius-sm)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '8px',
                        fontSize: '0.85rem',
                      }}
                    >
                      <span
                        style={{
                          width: '8px',
                          height: '8px',
                          borderRadius: '50%',
                          background: badC ? 'var(--status-danger)' : 'var(--status-success)',
                        }}
                      />
                      <strong style={{ color: 'var(--text-heading)' }}>{c.name}</strong>
                      <span style={{ color: badC ? 'var(--status-danger)' : 'var(--text-secondary)', fontSize: '0.8rem' }}>
                        {badC ? `Сбой (${c.status || c.state})` : 'Docker · работает'}
                      </span>
                    </div>
                  );
                })}
                {asArr(pve.vms).map((q) => (
                  <span key={`qm-${q.vmid}`} className="badge" style={{ fontSize: '0.8rem', padding: '5px 10px' }}>
                    Proxmox ВМ #{q.vmid}: {q.name} ({q.status})
                  </span>
                ))}
                {asArr(pve.lxc).map((l) => (
                  <span key={`lxc-${l.vmid}`} className="badge" style={{ fontSize: '0.8rem', padding: '5px 10px' }}>
                    LXC #{l.vmid}: {l.name} ({l.status})
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ВНУТРЕННИЕ СЛУЖБЫ И ОТКРЫТЫЕ ПОРТЫ — ЧИСТО, КРУПНО И ПОНЯТНО */}
        <div className="explorer-section-box">
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, fontSize: '0.92rem', color: 'var(--text-heading)' }}>
              <Activity size={16} style={{ color: 'var(--status-success)' }} />
              Внутренние службы и сервисы ОС
            </div>
            {node.guest_snapshot ? (
              failedServices.length > 0 ? (
                <span className="badge badge-danger" style={{ fontSize: '0.78rem' }}>
                  Сбоев служб: {failedServices.length}
                </span>
              ) : (
                <span className="badge badge-success" style={{ fontSize: '0.78rem' }}>
                  Работают все ({healthyServices.length}) · Ошибок служб нет
                </span>
              )
            ) : null}
          </div>

          {!node.guest_snapshot ? (
            <div style={{ fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
              Внутренние службы ещё не собраны. Нажмите «Обновить» в правом верхнем углу карточки, чтобы проверить все сервисы внутри машины.
            </div>
          ) : (
            <>
              {/* Упавшие службы — сразу заметно */}
              {failedServices.map((badSv, bsi) => (
                <div
                  key={`f-${bsi}`}
                  style={{
                    padding: '10px 12px',
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--status-danger)',
                    borderLeft: '4px solid var(--status-danger)',
                    borderRadius: 'var(--radius-sm)',
                    fontSize: '0.85rem',
                  }}
                >
                  <div style={{ fontWeight: 700, color: 'var(--status-danger)' }}>
                    Не работает служба: {badSv.display_name || badSv.name} ({badSv.name})
                  </div>
                  {badSv.error && <div style={{ color: 'var(--text-secondary)', marginTop: '2px' }}>{badSv.error}</div>}
                  {badSv.fix_hint && (
                    <div style={{ color: 'var(--accent-primary)', fontFamily: 'var(--font-mono)', fontSize: '0.8rem', marginTop: '4px' }}>
                      Команда запуска: {badSv.fix_hint}
                    </div>
                  )}
                </div>
              ))}

              {/* Основные работающие сервисы */}
              {displayServices.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  {(showAllSvcs ? healthyServices : displayServices.slice(0, expanded ? 14 : 8)).map((sv, svi) => {
                    const svPorts = asArr(sv.ports);
                    return (
                      <div
                        key={`ok-sv-${svi}`}
                        style={{
                          padding: '6px 11px',
                          background: 'var(--bg-surface)',
                          border: '1px solid var(--border-default)',
                          borderRadius: 'var(--radius-sm)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '7px',
                          fontSize: '0.84rem',
                        }}
                      >
                        <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: 'var(--status-success)', flexShrink: 0 }} />
                        <span style={{ fontWeight: 600, color: 'var(--text-heading)' }}>
                          {sv.display_name && sv.display_name.length <= 34 ? sv.display_name : sv.name}
                        </span>
                        {svPorts.length > 0 && (
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.78rem', fontWeight: 700, color: 'var(--accent-primary)' }}>
                            :{svPorts.join(', :')}
                          </span>
                        )}
                      </div>
                    );
                  })}
                  {healthyServices.length > (showAllSvcs ? 9999 : (expanded ? 14 : 8)) && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setShowAllSvcs(true)}
                    >
                      Все службы ({healthyServices.length}) <ChevronDown size={14} />
                    </button>
                  )}
                  {showAllSvcs && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setShowAllSvcs(false)}
                    >
                      Свернуть <ChevronUp size={14} />
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* СЕТЬ, ДОМЕНЫ И ДОПОЛНИТЕЛЬНЫЕ ДИСКИ / ШАРЫ (компактно и понятно) */}
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
            <Globe size={16} style={{ color: 'var(--accent-primary)' }} />
            {shownIfaces.map((ifc, ii) => (
              <span key={ii}>
                Сеть <strong>{ifc.name}</strong>: {asArr(ifc.ips).join(', ') || 'без IP'}
                {asArr(ifc.gateways)[0] ? ` (шлюз ${asArr(ifc.gateways)[0]})` : ''}
              </span>
            ))}
            {asArr(node.bound_domains).map((d, di) => (
              <span key={di} className="badge badge-success" style={{ fontSize: '0.78rem' }}>
                https://{d.domain}
              </span>
            ))}
            {smbShares.length > 0 && (
              <span>· Сетевых папок SMB: <strong>{smbShares.length}</strong></span>
            )}
          </div>

          {(mainFilesystems.length > 1 || asArr(node.attached_volumes).length > 0 || ports.length > 0) && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setShowTechDetails((v) => !v)}
            >
              {showTechDetails ? 'Скрыть порты и разделы' : `Порты (${ports.length}) и все разделы (${fsList.length})`}
            </button>
          )}
        </div>

        {showTechDetails && (
          <div className="explorer-section-box" style={{ fontSize: '0.83rem' }}>
            {mainFilesystems.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <strong style={{ color: 'var(--text-heading)' }}>Разделы дисков:</strong>
                {fsList.map((fs, fsi) => (
                  <div key={fsi} style={{ display: 'flex', justifyContent: 'space-between', fontFamily: 'var(--font-mono)' }}>
                    <span>{fs.mount || fs.device} ({fs.fstype})</span>
                    <span>{fs.used_gb} / {fs.total_gb} ГБ ({fs.used_pct}%)</span>
                  </div>
                ))}
                {asArr(node.attached_volumes).map((v) => (
                  <div key={v.id} style={{ color: 'var(--accent-primary)', fontWeight: 600 }}>
                    + Подключённый сетевой LVM-диск: {v.name} ({v.size_gb} ГБ)
                  </div>
                ))}
              </div>
            )}
            {ports.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '6px' }}>
                <strong style={{ width: '100%', color: 'var(--text-heading)' }}>Открытые сетевые порты:</strong>
                {ports.map((p, pi) => (
                  <span
                    key={pi}
                    style={{
                      padding: '3px 8px',
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--border-default)',
                      borderRadius: 'var(--radius-sm)',
                      fontFamily: 'var(--font-mono)',
                      fontSize: '0.78rem',
                    }}
                  >
                    :{p.port} {p.process ? `(${p.process})` : ''}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Понятная и чистая общая схема всей инфраструктуры:
 * Главный хост-сервер -> Кластеры (если есть) -> Все виртуальные машины и внешние серверы.
 */
export default function ArchitectureSchemaDiagram({
  host = {},
  clusters = [],
  nodes = [],
  onSelectNode,
  onProbeNode,
  collectingNodeKey = null,
}) {
  const [onlyIssues, setOnlyIssues] = useState(false);

  const nodeByKey = {};
  nodes.forEach((n) => {
    nodeByKey[n.node_key] = n;
  });

  const visibleNodes = onlyIssues
    ? nodes.filter((n) => (n.issues_count || 0) > 0 || (n.services_summary?.failed || 0) > 0)
    : nodes;
  const visibleKeys = new Set(visibleNodes.map((n) => n.node_key));
  const standaloneNodes = visibleNodes.filter((n) => !n.cluster_id);
  const visibleClusters = clusters.filter((c) =>
    !onlyIssues ? true : (c.nodes || []).some((cn) => visibleKeys.has(cn.node_key))
  );

  const hostRamPct = host.ram_total_gb > 0 ? Math.round(((host.ram_used_gb || 0) / host.ram_total_gb) * 100) : 0;
  const hostDiskPct = host.disk_total_gb > 0 ? Math.round(((host.disk_used_gb || 0) / host.disk_total_gb) * 100) : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%' }}>
      {/* 1. ГЛАВНЫЙ ХОСТ-СЕРВЕР ПЛАТФОРМЫ */}
      <div
        className="explorer-node-card"
        style={{
          borderTop: '4px solid var(--accent-primary)',
        }}
      >
        <div className="explorer-node-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                width: '42px',
                height: '42px',
                borderRadius: 'var(--radius-md)',
                background: 'var(--accent-primary-light)',
                color: 'var(--accent-primary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Server size={20} />
            </div>
            <div>
              <div style={{ fontSize: '1.1rem', fontWeight: 800, color: 'var(--text-heading)' }}>
                {host.is_cluster
                  ? `Кластер хостинга: ${(host.k8s_nodes || []).map((n) => n.name).join(' + ')}`
                  : `Главный сервер хостинга: ${host.hostname || 'hosting'}`}
              </div>
              <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                {host.outer_platform || 'Физический / виртуальный сервер'} · {host.hypervisor_stack || 'K3s + KubeVirt + Multus + LVM'}
              </div>
            </div>
          </div>

          <button
            type="button"
            className={onlyIssues ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
            onClick={() => setOnlyIssues((v) => !v)}
          >
            <AlertTriangle size={14} /> {onlyIssues ? 'Показаны только с проблемами' : 'Фильтр: только с проблемами'}
          </button>
        </div>

        <div className="explorer-node-body" style={{ paddingTop: '14px', paddingBottom: '16px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div className="explorer-gauges-grid">
            <div className="explorer-gauge-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem' }}>
                <span className="text-muted">{host.is_cluster ? 'Процессоры кластера' : 'Процессор хоста'}</span>
                <strong>{host.cpu_cores || 1} ядер</strong>
              </div>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {host.cpu_model || 'Host CPU'}
              </div>
            </div>

            <div className="explorer-gauge-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem' }}>
                <span className="text-muted">{host.is_cluster ? 'ОЗУ кластера (суммарно)' : 'Оперативная память хоста'}</span>
                <strong>{host.ram_used_gb || 0} / {host.ram_total_gb || 0} ГБ ({hostRamPct}%)</strong>
              </div>
              <div className="progress-track" style={{ height: '6px' }}>
                <div className="progress-fill primary" style={{ width: `${Math.min(100, Math.max(3, hostRamPct))}%` }} />
              </div>
            </div>

            <div className="explorer-gauge-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem' }}>
                <span className="text-muted">{host.is_cluster ? 'Диски узлов кластера (SSD)' : 'Диск хоста'}</span>
                <strong>{host.disk_used_gb || 0} / {host.disk_total_gb || 0} ГБ ({hostDiskPct}%)</strong>
              </div>
              <div className="progress-track" style={{ height: '6px' }}>
                <div className="progress-fill primary" style={{ width: `${Math.min(100, Math.max(3, hostDiskPct))}%` }} />
              </div>
            </div>
          </div>

          {host.is_cluster && asArr(host.k8s_nodes).length > 1 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '10px' }}>
              {asArr(host.k8s_nodes).map((kn) => (
                <div
                  key={kn.name}
                  style={{
                    padding: '10px 14px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-surface-hover)',
                    border: '1px solid var(--border-subtle)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '10px',
                    fontSize: '0.82rem',
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 700, color: 'var(--text-heading)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Server size={14} style={{ color: 'var(--accent-primary)' }} />
                      {kn.name}
                      <span className="badge badge-info" style={{ fontSize: '0.68rem', padding: '1px 6px' }}>{kn.role}</span>
                    </div>
                    <div style={{ color: 'var(--text-secondary)', marginTop: '3px', fontFamily: 'var(--font-mono)', fontSize: '0.76rem' }}>
                      {kn.ip} · {kn.cpu_cores} CPU · {kn.ram_used_gb}/{kn.ram_total_gb} ГБ ОЗУ · {kn.disk_used_gb}/{kn.disk_total_gb} ГБ SSD
                    </div>
                  </div>
                  <span className={`badge ${kn.status === 'Ready' ? 'badge-success' : 'badge-danger'}`} style={{ fontSize: '0.72rem' }}>
                    {kn.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 2. ИЗОЛИРОВАННЫЕ L2-КЛАСТЕРЫ (если созданы) */}
      {visibleClusters.map((cluster) => {
        const cNodes = (cluster.nodes || [])
          .map((cn) => nodeByKey[cn.node_key])
          .filter((x) => x && visibleKeys.has(x.node_key));
        return (
          <div key={`cl-${cluster.id}`} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <ConnectorArrowDown label={`Изолированный L2-кластер «${cluster.name}» (${cluster.subnet})`} />
            <div
              style={{
                padding: '18px',
                borderRadius: 'var(--radius-lg)',
                border: '1.5px solid var(--accent-primary)',
                background: 'var(--bg-surface)',
                display: 'flex',
                flexDirection: 'column',
                gap: '16px',
              }}
            >
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', fontWeight: 800, fontSize: '1rem', color: 'var(--text-heading)' }}>
                  <Network size={18} style={{ color: 'var(--accent-primary)' }} />
                  Кластер «{cluster.name}» · сеть {cluster.subnet}
                </div>
                <div style={{ fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
                  Машин работает: <strong>{cluster.running_nodes} из {cluster.nodes_count}</strong>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 460px), 1fr))', gap: '16px' }}>
                {cNodes.map((cnode) => (
                  <SingleNodeSchematicCard
                    key={cnode.node_key}
                    node={cnode}
                    onSelectNode={onSelectNode}
                    onProbeNode={onProbeNode}
                    probing={collectingNodeKey === cnode.node_key}
                  />
                ))}
              </div>
            </div>
          </div>
        );
      })}

      {/* 3. ВИРТУАЛЬНЫЕ МАШИНЫ И ВНЕШНИЕ СЕРВЕРЫ */}
      {standaloneNodes.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <ConnectorArrowDown label={`Виртуальные машины и внешние серверы (${standaloneNodes.length})`} />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 480px), 1fr))', gap: '18px' }}>
            {standaloneNodes.map((snode) => (
              <SingleNodeSchematicCard
                key={snode.node_key}
                node={snode}
                onSelectNode={onSelectNode}
                onProbeNode={onProbeNode}
                probing={collectingNodeKey === snode.node_key}
              />
            ))}
          </div>
        </div>
      )}

      {visibleClusters.length === 0 && standaloneNodes.length === 0 && (
        <div className="glass-card" style={{ padding: '44px 20px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.95rem', marginTop: '12px' }}>
          {onlyIssues
            ? 'Отлично! Серверов и виртуальных машин с ошибками сейчас нет.'
            : 'Виртуальных машин и внешних серверов пока нет.'}
        </div>
      )}
    </div>
  );
}
