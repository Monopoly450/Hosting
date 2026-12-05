import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Server,
  Layers,
  Cpu,
  HardDrive,
  Network,
  Database,
  Globe,
  Boxes,
  Terminal,
  Activity,
  RefreshCw,
  Download,
  Search,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  Key,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Check,
  X,
  Monitor,
  FolderOpen,
  Trash2,
  ExternalLink,
  Clock,
} from 'lucide-react';
import Portal from './Portal';
import CustomSelect from './CustomSelect';
import OperationProgressBar from './OperationProgressBar';
import ArchitectureSchemaDiagram, { SingleNodeSchematicCard, NodeServicesHealthSection } from './ArchitectureSchemaDiagram';

const OS_BADGE_META = {
  windows: { label: 'Windows / Hyper-V', color: '#0284c7', bg: 'rgba(2, 132, 199, 0.12)' },
  debian: { label: 'Ubuntu / Debian', color: '#ea580c', bg: 'rgba(234, 88, 12, 0.12)' },
  ubuntu: { label: 'Ubuntu Linux', color: '#ea580c', bg: 'rgba(234, 88, 12, 0.12)' },
  rhel: { label: 'RHEL / Alma / Rocky', color: '#dc2626', bg: 'rgba(220, 38, 38, 0.12)' },
  suse: { label: 'openSUSE', color: '#16a34a', bg: 'rgba(22, 163, 74, 0.12)' },
  arch: { label: 'Arch Linux', color: '#0ea5e9', bg: 'rgba(14, 165, 233, 0.12)' },
  alpine: { label: 'Alpine (OpenRC)', color: '#2563eb', bg: 'rgba(37, 99, 235, 0.12)' },
  proxmox: { label: 'Proxmox VE', color: '#ea580c', bg: 'rgba(234, 88, 12, 0.14)' },
  truenas: { label: 'TrueNAS / ZFS', color: '#0891b2', bg: 'rgba(8, 145, 178, 0.12)' },
  linux: { label: 'Linux / POSIX', color: '#10b981', bg: 'rgba(16, 185, 129, 0.12)' },
};

const COLLECTOR_LABELS = {
  'ssh-windows': 'SSH · PowerShell (глубокий слепок)',
  'winrm-ntlm': 'WinRM · NTLMv2 шифрование (глубокий слепок)',
  'winrm-windows': 'WinRM · SOAP PowerShell (глубокий слепок)',
  'ssh-linux': 'SSH · POSIX агент (глубокий слепок)',
  'push-agent': 'Агент-скрипт ПК / Сервера (живой отчёт)',
  'kubevirt-spec': 'Спецификация KubeVirt / QEMU',
  unprobed: 'Ожидает опроса',
  error: 'Ошибка опроса',
};

function formatUptime(sec) {
  const n = Number(sec || 0);
  if (!n || n <= 0) return '—';
  const days = Math.floor(n / 86400);
  const hours = Math.floor((n % 86400) / 3600);
  const mins = Math.floor((n % 3600) / 60);
  if (days > 0) return `${days}д ${hours}ч ${mins}м`;
  if (hours > 0) return `${hours}ч ${mins}м`;
  return `${mins}м`;
}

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

function StatusPill({ status }) {
  const s = String(status || '').toLowerCase();
  const isUp = s === 'running' || s === 'online' || s === 'up' || s === 'ok';
  const isWarn = s === 'starting' || s === 'provisioning' || s === 'importing' || s === 'partial' || s === 'saved';
  const color = isUp ? 'var(--status-success)' : isWarn ? 'var(--status-warning)' : 'var(--text-muted)';
  const bg = isUp ? 'var(--status-success-bg)' : isWarn ? 'var(--status-warning-bg)' : 'var(--bg-surface-active)';
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        padding: '2px 8px',
        borderRadius: 'var(--radius-sm)',
        fontSize: '0.73rem',
        fontWeight: 600,
        color,
        background: bg,
        border: `1px solid ${isUp ? 'rgba(16,185,129,0.28)' : isWarn ? 'rgba(245,158,11,0.28)' : 'var(--border-default)'}`,
      }}
    >
      <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: color }} />
      {status || 'Unknown'}
    </span>
  );
}

function BlockDeviceBranch({ dev, depth = 0 }) {
  const children = dev.children || [];
  return (
    <div style={{ marginLeft: depth > 0 ? '18px' : 0, marginTop: depth > 0 ? '6px' : 0 }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: '8px',
          padding: '8px 10px',
          background: depth === 0 ? 'var(--bg-surface-hover)' : 'var(--bg-surface)',
          border: '1px solid var(--border-default)',
          borderLeft: depth > 0 ? '3px solid var(--accent-primary)' : '1px solid var(--border-default)',
          borderRadius: 'var(--radius-sm)',
          fontSize: '0.8rem',
        }}
      >
        <HardDrive size={14} style={{ color: depth === 0 ? 'var(--accent-primary)' : 'var(--text-muted)' }} />
        <span style={{ fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--text-heading)' }}>
          {dev.name}
        </span>
        <span className="badge" style={{ fontSize: '0.68rem', padding: '1px 6px' }}>
          {dev.type || 'disk'}
        </span>
        <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--text-primary)' }}>
          {dev.size_gb ?? 0} ГБ
        </span>
        {dev.fstype && (
          <span style={{ fontSize: '0.74rem', color: 'var(--accent-secondary)', fontFamily: 'var(--font-mono)' }}>
            FS: {dev.fstype}
          </span>
        )}
        {dev.mountpoint && (
          <span
            style={{
              fontSize: '0.74rem',
              padding: '1px 6px',
              background: 'var(--accent-primary-light)',
              color: 'var(--accent-primary)',
              borderRadius: 'var(--radius-sm)',
              fontFamily: 'var(--font-mono)',
            }}
          >
            {dev.mountpoint}
          </span>
        )}
        {dev.bus && (
          <span style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>Шина: {dev.bus}</span>
        )}
        {dev.partition_style && (
          <span style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>{dev.partition_style}</span>
        )}
        {dev.model && (
          <span style={{ fontSize: '0.73rem', color: 'var(--text-secondary)', marginLeft: 'auto' }}>
            {dev.model}
          </span>
        )}
      </div>
      {children.map((ch, idx) => (
        <BlockDeviceBranch key={`${ch.name}-${idx}`} dev={ch} depth={depth + 1} />
      ))}
    </div>
  );
}

function HyperVArchitectureSection({ hyperv, compact = false }) {
  if (!hyperv || !hyperv.enabled) return null;
  const switches = hyperv.switches || [];
  const vms = hyperv.vms || [];
  const hostCfg = hyperv.host || {};

  return (
    <div
      style={{
        marginTop: compact ? '10px' : 0,
        padding: compact ? '12px' : '16px',
        background: 'rgba(2, 132, 199, 0.05)',
        border: '1px solid rgba(2, 132, 199, 0.28)',
        borderRadius: 'var(--radius-sm)',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Layers size={16} style={{ color: '#0284c7' }} />
          <span style={{ fontWeight: 700, fontSize: compact ? '0.84rem' : '0.92rem', color: 'var(--text-heading)' }}>
            Внутренняя архитектура Microsoft Hyper-V
          </span>
          <span
            style={{
              fontSize: '0.7rem',
              fontWeight: 700,
              padding: '2px 7px',
              borderRadius: 'var(--radius-sm)',
              background: 'rgba(2, 132, 199, 0.14)',
              color: '#0284c7',
              fontFamily: 'var(--font-mono)',
            }}
          >
            VMMS: {hyperv.vmms_status || 'Running'}
          </span>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
          <span>Коммутаторов vSwitch: <strong>{switches.length}</strong></span>
          <span>·</span>
          <span>Вложенных ВМ: <strong>{vms.length}</strong></span>
          {hostCfg.live_migration !== undefined && !compact && (
            <>
              <span>·</span>
              <span>Live Migration: <strong>{hostCfg.live_migration ? 'Вкл' : 'Выкл'}</strong></span>
            </>
          )}
        </div>
      </div>

      {!compact && (hostCfg.vhd_path || hostCfg.vm_path) && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: '8px',
            padding: '8px 10px',
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-default)',
            borderRadius: 'var(--radius-sm)',
            fontSize: '0.76rem',
          }}
        >
          <div>
            <span className="text-muted">Каталог VHDX: </span>
            <code style={{ fontFamily: 'var(--font-mono)' }}>{hostCfg.vhd_path || '—'}</code>
          </div>
          <div>
            <span className="text-muted">Конфигурации ВМ: </span>
            <code style={{ fontFamily: 'var(--font-mono)' }}>{hostCfg.vm_path || '—'}</code>
          </div>
          <div>
            <span className="text-muted">NUMA Spanning: </span>
            <strong>{hostCfg.numa_spanning ? 'Да' : 'Нет'}</strong>
          </div>
        </div>
      )}

      {/* Виртуальные коммутаторы Hyper-V */}
      {switches.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <div style={{ fontSize: '0.73rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', letterSpacing: '0.04em' }}>
            Виртуальные коммутаторы Hyper-V (vSwitch)
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            {switches.map((sw, i) => (
              <div
                key={`${sw.name}-${i}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '6px 10px',
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-default)',
                  borderRadius: 'var(--radius-sm)',
                  fontSize: '0.78rem',
                }}
              >
                <Network size={14} style={{ color: '#0284c7' }} />
                <strong style={{ color: 'var(--text-heading)' }}>{sw.name}</strong>
                <span className="badge" style={{ fontSize: '0.68rem', padding: '1px 6px' }}>
                  {sw.type}
                </span>
                {sw.adapter && (
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                    → {sw.adapter}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Вложенные виртуальные машины внутри Hyper-V */}
      {vms.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ fontSize: '0.73rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', letterSpacing: '0.04em' }}>
            Вложенные виртуальные машины внутри Hyper-V ({vms.length})
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: compact ? 'repeat(auto-fit, minmax(260px, 1fr))' : '1fr',
              gap: '10px',
            }}
          >
            {vms.map((hvm, idx) => (
              <div
                key={hvm.id || `${hvm.name}-${idx}`}
                style={{
                  padding: '12px',
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-default)',
                  borderLeft: '3px solid #0284c7',
                  borderRadius: 'var(--radius-sm)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Monitor size={16} style={{ color: '#0284c7' }} />
                    <strong style={{ fontSize: '0.88rem', color: 'var(--text-heading)' }}>{hvm.name}</strong>
                    <span className="badge" style={{ fontSize: '0.68rem', padding: '1px 6px', fontFamily: 'var(--font-mono)' }}>
                      Gen {hvm.generation || 2}
                    </span>
                    {hvm.version && !compact && (
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                        v{hvm.version}
                      </span>
                    )}
                  </div>
                  <StatusPill status={hvm.state || 'Off'} />
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', fontSize: '0.77rem', color: 'var(--text-secondary)' }}>
                  <span>vCPU: <strong>{hvm.cpu_count}</strong> ({hvm.cpu_usage_pct ?? 0}%)</span>
                  <span>
                    RAM:{' '}
                    <strong>
                      {hvm.memory_assigned_mb || hvm.memory_startup_mb || 0} МБ
                    </strong>
                    {hvm.dynamic_memory && (
                      <span style={{ color: 'var(--text-muted)' }}>
                        {' '}(Dynamic {hvm.memory_min_mb}–{hvm.memory_max_mb} МБ)
                      </span>
                    )}
                  </span>
                  {hvm.uptime_sec > 0 && (
                    <span>Аптайм: <strong>{formatUptime(hvm.uptime_sec)}</strong></span>
                  )}
                </div>

                {/* Виртуальные диски VHDX вложенной ВМ */}
                {(hvm.disks || []).length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    {(hvm.disks || []).map((vd, di) => (
                      <div
                        key={di}
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '5px 8px',
                          background: 'var(--bg-surface-hover)',
                          borderRadius: 'var(--radius-sm)',
                          fontSize: '0.74rem',
                          fontFamily: 'var(--font-mono)',
                        }}
                      >
                        <HardDrive size={12} style={{ color: 'var(--text-muted)' }} />
                        <span style={{ color: 'var(--text-secondary)' }}>{vd.controller || 'SCSI'}</span>
                        <span style={{ color: 'var(--text-heading)', wordBreak: 'break-all' }}>{vd.path}</span>
                        {(vd.vhd_format || vd.vhd_type) && (
                          <span className="badge" style={{ fontSize: '0.66rem', padding: '0 5px' }}>
                            {[vd.vhd_format, vd.vhd_type].filter(Boolean).join(' · ')}
                          </span>
                        )}
                        {vd.max_size_gb > 0 && (
                          <span style={{ marginLeft: 'auto', color: 'var(--accent-primary)', fontWeight: 600 }}>
                            {vd.file_size_gb ?? 0} / {vd.max_size_gb} ГБ
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Сетевые адаптеры вложенной ВМ */}
                {(hvm.nics || []).length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {(hvm.nics || []).map((nic, ni) => (
                      <div
                        key={ni}
                        style={{
                          display: 'inline-flex',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '4px 8px',
                          background: 'var(--bg-surface-hover)',
                          border: '1px solid var(--border-subtle)',
                          borderRadius: 'var(--radius-sm)',
                          fontSize: '0.73rem',
                        }}
                      >
                        <Network size={12} style={{ color: '#0284c7' }} />
                        <strong>{nic.switch_name || nic.name || 'NIC'}</strong>
                        {nic.vlan_id && <span>VLAN {nic.vlan_id}</span>}
                        {(nic.ips || []).length > 0 && (
                          <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--status-success)', fontWeight: 600 }}>
                            {nic.ips.join(', ')}
                          </span>
                        )}
                        {!compact && nic.mac && (
                          <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
                            {nic.mac}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Контрольные точки (Checkpoints) и службы интеграции */}
                {!compact && ((hvm.checkpoints || []).length > 0 || (hvm.integration_services || []).length > 0) && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', paddingTop: '4px', borderTop: '1px solid var(--border-subtle)', fontSize: '0.73rem' }}>
                    {(hvm.checkpoints || []).map((cp, ci) => (
                      <span
                        key={ci}
                        style={{
                          padding: '2px 7px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--status-warning-bg)',
                          color: 'var(--status-warning)',
                          fontWeight: 600,
                        }}
                      >
                        Снимок: {cp.name} ({cp.created_at || cp.type})
                      </span>
                    ))}
                    {(hvm.integration_services || []).length > 0 && (
                      <span style={{ color: 'var(--text-muted)' }}>
                        Integration Services: {hvm.integration_services.join(', ')}
                      </span>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
          Роль Hyper-V активна, вложенных виртуальных машин сейчас не создано.
        </div>
      )}
    </div>
  );
}

const DataExplorerPanel = ({ onOpenVMDetail, onOpenExternalAgents }) => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [collecting, setCollecting] = useState(false);
  const [collectingNodeKey, setCollectingNodeKey] = useState(null);
  const [error, setError] = useState('');

  const [viewMode, setViewMode] = useState('schema'); // 'schema' | 'services_overview' | 'topology' | 'clusters' | 'nodes'
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showHostContainers, setShowHostContainers] = useState(false);

  // Живой таймер автообновления раздела «Данные»
  const [pollIntervalSec, setPollIntervalSec] = useState(30); // 15 | 30 | 60 | 0
  const [countdownSec, setCountdownSec] = useState(30);
  const [lastSyncAt, setLastSyncAt] = useState(null);

  // Slide-over детального инспектора узла
  const [selectedNodeKey, setSelectedNodeKey] = useState(null);
  const [inspectorTab, setInspectorTab] = useState('schema'); // 'schema' | 'layers' | 'virtualization' | 'storage' | 'network' | 'services' | 'agent'
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [copiedVmPushCmd, setCopiedVmPushCmd] = useState(false);

  // Форма настройки учётных данных агента для узла (Windows / Proxmox / кастомный SSH/WinRM)
  const [credProtocol, setCredProtocol] = useState('auto');
  const [credUsername, setCredUsername] = useState('Administrator');
  const [credPassword, setCredPassword] = useState('');
  const [credPort, setCredPort] = useState('');
  const [credHostOverride, setCredHostOverride] = useState('');
  const [credSaving, setCredSaving] = useState(false);
  const [credMessage, setCredMessage] = useState(null);

  const autoScannedRef = useRef(false);

  const fetchOverview = async () => {
    try {
      const resp = await fetch('/api/data-explorer');
      if (!resp.ok) {
        const errObj = await resp.json().catch(() => ({}));
        throw new Error(errObj.detail || 'Не удалось загрузить структуру данных');
      }
      const json = await resp.json();
      setData(json);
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node_key: nodeKey, silent }),
      });
      if (!resp.ok) {
        const errObj = await resp.json().catch(() => ({}));
        throw new Error(errObj.detail || 'Ошибка глубокого опроса');
      }
      const json = await resp.json();
      setData(json);
      setLastSyncAt(new Date());
      setCountdownSec(pollIntervalSec || 30);
      setError('');
      // Если среди узлов есть внешние агенты — подтягиваем их свежий отчёт через 3 сек
      setTimeout(() => fetchOverview(), 3000);
    } catch (err) {
      if (!silent) {
        setError(err.message || 'Не удалось выполнить глубокий опрос');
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

  const openInspector = (node, initialTab = 'schema') => {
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(json.detail || 'Не удалось сохранить реквизиты агента');
      }
      if (json.overview) {
        setData(json.overview);
      }
      setCredPassword('');
      const updatedNode = json.node;
      if (updatedNode?.collect_status === 'ok') {
        setCredMessage({
          type: 'success',
          text: `Подключение выполнено (${COLLECTOR_LABELS[updatedNode.collector_method] || updatedNode.collector_method}). Архитектура узла обновлена.`,
        });
      } else {
        setCredMessage({
          type: 'warning',
          text: updatedNode?.collect_error || 'Реквизиты сохранены, но глубокий опрос вернул предупреждение.',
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
      });
      if (!resp.ok) {
        const errObj = await resp.json().catch(() => ({}));
        throw new Error(errObj.detail || 'Не удалось удалить реквизиты');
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
    a.download = `infrastructure-architecture-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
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
      const fam = (node.os_family || '').toLowerCase();
      const osType = (node.os_type || '').toLowerCase();
      const hvEnabled = Boolean(node.guest_snapshot?.hyperv?.enabled);
      const pveEnabled = Boolean(node.guest_snapshot?.proxmox?.enabled) || osType === 'proxmox';

      if (categoryFilter === 'clusters' && !node.cluster_id) return false;
      if (categoryFilter === 'windows' && fam !== 'windows' && osType !== 'windows' && !hvEnabled) return false;
      if (categoryFilter === 'ubuntu_debian' && fam !== 'debian' && osType !== 'ubuntu' && osType !== 'debian') return false;
      if (categoryFilter === 'rhel' && fam !== 'rhel') return false;
      if (categoryFilter === 'other_os' && !['alpine', 'arch', 'suse', 'truenas'].includes(fam) && !['alpine', 'arch', 'opensuse', 'truenas'].includes(osType)) return false;
      if (categoryFilter === 'hypervisors' && !hvEnabled && !pveEnabled && !(node.guest_snapshot?.kvm_domains?.length > 0)) return false;
      if (categoryFilter === 'external' && node.source !== 'external' && node.source !== 'agent') return false;

      if (!q) return true;
      const snap = node.guest_snapshot || {};
      const nestedNames = [
        ...((snap.hyperv?.vms || []).map((v) => v.name)),
        ...((snap.hyperv?.switches || []).map((s) => s.name)),
        ...((snap.docker_containers || []).map((c) => `${c.name} ${c.image}`)),
        ...((snap.proxmox?.vms || []).map((v) => v.name)),
        ...((snap.roles || []).map((r) => `${r.name} ${r.display_name}`)),
        ...((snap.services || []).map((s) => `${s.name} ${s.display_name || ''} ${s.category || ''}`)),
        ...((snap.listening_ports || []).map((p) => `${p.port} ${p.process}`)),
        ...((node.bound_domains || []).map((d) => d.domain)),
      ].join(' ').toLowerCase();

      const hay = [
        node.name,
        node.primary_ip,
        node.cluster_name,
        node.cluster_ip,
        node.os_type,
        node.owner,
        snap.os_info?.os_name,
        snap.os_info?.kernel,
        nestedNames,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      return hay.includes(q);
    });
  }, [data, categoryFilter, searchQuery]);

  const filteredClusters = useMemo(() => {
    const clusters = data?.clusters || [];
    const q = searchQuery.trim().toLowerCase();
    if (!q && categoryFilter === 'all') return clusters;
    const visibleNodeKeys = new Set(filteredNodes.map((n) => n.node_key));
    return clusters.filter((c) => {
      if (q && c.name.toLowerCase().includes(q)) return true;
      return (c.nodes || []).some((cn) => visibleNodeKeys.has(cn.node_key));
    });
  }, [data, filteredNodes, categoryFilter, searchQuery]);

  const standaloneFilteredNodes = useMemo(
    () => filteredNodes.filter((n) => !n.cluster_id),
    [filteredNodes]
  );

  const nodeMapByKey = useMemo(() => {
    const map = {};
    (data?.nodes || []).forEach((n) => {
      map[n.node_key] = n;
    });
    return map;
  }, [data]);

  const renderNodeArchitectureCard = (node, insideCluster = false) => {
    const badge = getOsBadge(node);
    const snap = node.guest_snapshot || {};
    const osInfo = snap.os_info || {};
    const hv = snap.hyperv || {};
    const pve = snap.proxmox || {};
    const containers = snap.docker_containers || [];
    const k8sPods = snap.k8s_pods || [];
    const wslList = snap.wsl_distros || [];
    const roles = snap.roles || [];
    const ports = snap.listening_ports || [];
    const fsList = snap.filesystems || [];
    const isScanningThis = collectingNodeKey === node.node_key;
    const needsCredsHint =
      node.collect_status !== 'ok' &&
      ['windows', 'proxmox', 'truenas'].includes((node.os_type || '').toLowerCase());

    return (
      <div
        key={node.node_key}
        className="glass-card"
        style={{
          padding: '16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          borderLeft: `3px solid ${badge.color}`,
          background: insideCluster ? 'var(--bg-surface)' : undefined,
        }}
      >
        {/* Верхняя шапка карточки узла */}
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
              <span
                style={{
                  fontWeight: 700,
                  fontSize: '1rem',
                  color: 'var(--text-heading)',
                  cursor: 'pointer',
                }}
                onClick={() => openInspector(node)}
              >
                {node.name}
              </span>
              <span
                style={{
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  padding: '2px 8px',
                  borderRadius: 'var(--radius-sm)',
                  background: badge.bg,
                  color: badge.color,
                }}
              >
                {badge.title}
              </span>
              {node.source === 'external' && (
                <span className="badge" style={{ fontSize: '0.68rem', padding: '2px 6px' }}>
                  Внешний сервер
                </span>
              )}
              {node.cluster_ip && (
                <span
                  style={{
                    fontSize: '0.72rem',
                    fontFamily: 'var(--font-mono)',
                    fontWeight: 600,
                    padding: '2px 7px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--accent-primary-light)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  L2: {node.cluster_ip}
                </span>
              )}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', fontSize: '0.77rem', color: 'var(--text-secondary)' }}>
              {node.primary_ip && (
                <span>
                  IP: <code style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{node.primary_ip}</code>
                </span>
              )}
              {osInfo.kernel && (
                <span>
                  Ядро: <code style={{ fontFamily: 'var(--font-mono)' }}>{osInfo.kernel}</code>
                </span>
              )}
              {osInfo.init_system && <span>Init: <strong>{osInfo.init_system}</strong></span>}
              <span>
                Источник: <strong>{COLLECTOR_LABELS[node.collector_method] || node.collector_method}</strong>
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <StatusPill status={node.status} />
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '5px 10px', fontSize: '0.76rem' }}
              disabled={isScanningThis || collecting}
              onClick={() => runLiveCollect(node.node_key)}
              title="Опросить внутреннюю структуру узла сейчас"
            >
              <RefreshCw size={14} className={isScanningThis ? 'spin' : ''} />
              {isScanningThis ? 'Опрос...' : 'Опросить'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              style={{ padding: '5px 12px', fontSize: '0.76rem' }}
              onClick={() => openInspector(node)}
            >
              Устройство →
            </button>
          </div>
        </div>

        {/* Ресурсы и аппаратный слой */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: '8px',
            padding: '8px 10px',
            background: 'var(--bg-surface-hover)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-sm)',
            fontSize: '0.77rem',
          }}
        >
          <div>
            <span className="text-muted">Процессор: </span>
            <strong>{node.cpu_cores || osInfo.cpu_logical || '—'} vCPU</strong>
            {node.live_cpu_pct !== null && node.live_cpu_pct !== undefined && (
              <span style={{ color: 'var(--accent-primary)', fontFamily: 'var(--font-mono)', marginLeft: '4px' }}>
                ({node.live_cpu_pct}%)
              </span>
            )}
          </div>
          <div>
            <span className="text-muted">Память: </span>
            <strong>{node.memory_gb ?? '—'} ГБ</strong>
            {node.live_ram_mb !== null && node.live_ram_mb !== undefined && (
              <span style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', marginLeft: '4px' }}>
                (исп. {Math.round(node.live_ram_mb)} МБ)
              </span>
            )}
          </div>
          <div>
            <span className="text-muted">Дисковый пул: </span>
            <strong>{node.disk_gb ? `${node.disk_gb} ГБ` : (fsList[0] ? `${fsList[0].total_gb} ГБ` : '—')}</strong>
          </div>
          <div>
            <span className="text-muted">Платформа: </span>
            <strong>
              {node.kubevirt_hardware
                ? `${node.kubevirt_hardware.firmware} · ${node.kubevirt_hardware.machine_type}`
                : osInfo.virt_env || 'External Host'}
            </strong>
          </div>
        </div>

        {/* Роли ОС / обнаруженный стек */}
        {roles.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
            <span style={{ fontSize: '0.73rem', color: 'var(--text-muted)', fontWeight: 600 }}>Роли и стек:</span>
            {roles.slice(0, 10).map((r, ri) => (
              <span
                key={`${r.name}-${ri}`}
                style={{
                  fontSize: '0.72rem',
                  padding: '2px 7px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-surface-active)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                  fontWeight: 500,
                }}
              >
                {r.display_name || r.name}
              </span>
            ))}
            {roles.length > 10 && (
              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>+{roles.length - 10}</span>
            )}
          </div>
        )}

        {/* Встроенный блок внутренней архитектуры Hyper-V (если это Windows с Hyper-V) */}
        {hv.enabled && <HyperVArchitectureSection hyperv={hv} compact />}

        {/* Вложенный Proxmox / KVM / Docker / WSL2 / K8s */}
        {(pve.enabled || containers.length > 0 || k8sPods.length > 0 || wslList.length > 0 || (snap.kvm_domains || []).length > 0) && (
          <div
            style={{
              padding: '10px 12px',
              background: 'var(--bg-surface-hover)',
              border: '1px solid var(--border-default)',
              borderRadius: 'var(--radius-sm)',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
            }}
          >
            <div style={{ fontSize: '0.74rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)' }}>
              Внутренние контейнеры и вложенные среды
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              {(pve.vms || []).map((qvm) => (
                <span
                  key={`qm-${qvm.vmid}`}
                  style={{
                    fontSize: '0.74rem',
                    padding: '3px 8px',
                    background: 'rgba(234, 88, 12, 0.12)',
                    color: '#ea580c',
                    borderRadius: 'var(--radius-sm)',
                    fontFamily: 'var(--font-mono)',
                    fontWeight: 600,
                  }}
                >
                  QEMU #{qvm.vmid} {qvm.name} ({qvm.status})
                </span>
              ))}
              {(pve.lxc || []).map((ct) => (
                <span
                  key={`pct-${ct.vmid}`}
                  style={{
                    fontSize: '0.74rem',
                    padding: '3px 8px',
                    background: 'rgba(234, 88, 12, 0.08)',
                    color: '#ea580c',
                    borderRadius: 'var(--radius-sm)',
                    fontFamily: 'var(--font-mono)',
                  }}
                >
                  LXC #{ct.vmid} {ct.name} ({ct.status})
                </span>
              ))}
              {containers.slice(0, 8).map((c, ci) => (
                <span
                  key={`${c.id}-${ci}`}
                  style={{
                    fontSize: '0.74rem',
                    padding: '3px 8px',
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border-default)',
                    borderRadius: 'var(--radius-sm)',
                    fontFamily: 'var(--font-mono)',
                  }}
                >
                  🐳 {c.name} <span className="text-muted">({c.image})</span>
                </span>
              ))}
              {wslList.map((w, wi) => (
                <span
                  key={`wsl-${wi}`}
                  style={{
                    fontSize: '0.74rem',
                    padding: '3px 8px',
                    background: 'rgba(16, 185, 129, 0.12)',
                    color: 'var(--status-success)',
                    borderRadius: 'var(--radius-sm)',
                    fontFamily: 'var(--font-mono)',
                  }}
                >
                  WSL{w.version}: {w.name} ({w.state})
                </span>
              ))}
              {k8sPods.length > 0 && (
                <span className="badge" style={{ fontSize: '0.73rem', padding: '3px 8px' }}>
                  K8s Pods внутри ВМ: {k8sPods.length}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Сетевые диски, порты, привязанные БД и домены */}
        {(ports.length > 0 || (node.attached_volumes || []).length > 0 || (node.bound_databases || []).length > 0 || (node.bound_domains || []).length > 0) && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', fontSize: '0.74rem' }}>
            {(node.attached_volumes || []).map((v) => (
              <span
                key={`vol-${v.id}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '2px 8px',
                  background: 'var(--bg-surface-active)',
                  border: '1px solid var(--border-default)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <HardDrive size={12} style={{ color: 'var(--accent-primary)' }} />
                LVM: <strong>{v.name}</strong> ({v.size_gb} ГБ)
              </span>
            ))}
            {(node.bound_databases || []).map((dbItem) => (
              <span
                key={`db-${dbItem.id}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '2px 8px',
                  background: 'var(--bg-surface-active)',
                  border: '1px solid var(--border-default)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <Database size={12} style={{ color: 'var(--accent-secondary)' }} />
                БД: <strong>{dbItem.name}</strong> ({dbItem.engine}:{dbItem.port})
              </span>
            ))}
            {(node.bound_domains || []).map((d) => (
              <span
                key={`dom-${d.domain}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '2px 8px',
                  background: d.ssl_ok ? 'var(--status-success-bg)' : 'var(--bg-surface-active)',
                  color: d.ssl_ok ? 'var(--status-success)' : 'var(--text-primary)',
                  border: '1px solid var(--border-default)',
                  borderRadius: 'var(--radius-sm)',
                  fontFamily: 'var(--font-mono)',
                }}
              >
                <Globe size={12} />
                {d.domain} → :{d.port}
              </span>
            ))}
            {ports.slice(0, 6).map((p, pi) => (
              <span
                key={`port-${pi}`}
                style={{
                  padding: '2px 7px',
                  background: 'var(--bg-surface-hover)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-sm)',
                  fontFamily: 'var(--font-mono)',
                  color: 'var(--text-secondary)',
                }}
              >
                {p.proto.toUpperCase()} :{p.port}{p.process ? ` (${p.process})` : ''}
              </span>
            ))}
            {ports.length > 6 && (
              <span style={{ color: 'var(--text-muted)', alignSelf: 'center' }}>
                ещё {ports.length - 6} портов
              </span>
            )}
          </div>
        )}

        {/* Краткое состояние внутренних служб на карточке узла */}
        {snap.services && snap.services.length > 0 && (
          <div
            style={{
              padding: '7px 10px',
              background: (node.services_summary?.failed || 0) > 0 ? 'var(--status-danger-bg)' : 'var(--bg-surface-hover)',
              border: `1px solid ${(node.services_summary?.failed || 0) > 0 ? 'var(--status-danger)' : 'var(--border-subtle)'}`,
              borderRadius: 'var(--radius-sm)',
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '8px',
              fontSize: '0.75rem',
            }}
          >
            <span>
              {(node.services_summary?.failed || 0) > 0 ? (
                <strong style={{ color: 'var(--status-danger)' }}>
                  ⚠ Сбоев служб: {node.services_summary.failed} (работает: {node.services_summary.running || 0})
                </strong>
              ) : (
                <strong style={{ color: 'var(--status-success)' }}>
                  ✔ Все внутренние службы работают ({snap.services.length})
                </strong>
              )}
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ padding: '2px 8px', fontSize: '0.72rem' }}
              onClick={() => openInspector(node, 'services')}
            >
              Службы и порты →
            </button>
          </div>
        )}

        {/* Подсказка, если гостевой агент для Windows/ISO ещё не настроен */}
        {node.collect_error && (
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '8px',
              padding: '8px 10px',
              background: needsCredsHint ? 'var(--status-warning-bg)' : 'var(--bg-surface-hover)',
              border: `1px solid ${needsCredsHint ? 'rgba(245,158,11,0.35)' : 'var(--border-default)'}`,
              borderRadius: 'var(--radius-sm)',
              fontSize: '0.76rem',
              color: 'var(--text-primary)',
            }}
          >
            <span style={{ flex: 1, minWidth: '200px' }}>{node.collect_error}</span>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '4px 10px', fontSize: '0.74rem' }}
              onClick={() => openInspector(node, 'agent')}
            >
              <Key size={12} /> Настроить доступ агента
            </button>
          </div>
        )}
      </div>
    );
  };

  if (loading && !data) {
    return (
      <div className="panel-container">
        <div style={{ display: 'flex', justifyContent: 'center', padding: '90px 0' }}>
          <div className="spinner" />
        </div>
      </div>
    );
  }

  const summary = data?.summary || {};
  const host = data?.host || {};
  const osBreakdown = summary.os_breakdown || {};

  return (
    <div className="panel-container" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* Заголовок и кнопки действий */}
      <div className="panel-header" style={{ flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <p className="panel-subtitle">
            Понятная схема хостинга, кластеров, виртуальных машин и внешних серверов: как всё устроено, какие сервисы работают внутри и есть ли сбои
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleExportJson}
            disabled={!data}
          >
            <Download size={14} /> Экспорт JSON
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => runLiveCollect(null, false)}
            disabled={collecting}
          >
            <RefreshCw size={14} className={collecting ? 'spin' : ''} />
            {collecting ? 'Опрос всех узлов...' : 'Опросить все ВМ и серверы'}
          </button>
        </div>
      </div>

      {/* ПАНЕЛЬ ЖИВОГО ТАЙМЕРА АВТООБНОВЛЕНИЯ РАЗДЕЛА «ДАННЫЕ» */}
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
                Автообновление через: <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-primary)' }}>{countdownSec} сек</span>
              </>
            ) : (
              <span className="text-muted">Автообновление выключено</span>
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
          {lastSyncAt && (
            <span className="text-muted" style={{ fontSize: '0.75rem' }}>
              Обновлено в {lastSyncAt.toLocaleTimeString('ru-RU')}
            </span>
          )}
          <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
            Служб проверено: <strong>{summary.total_services ?? 0}</strong> · Сбоев служб:{' '}
            <strong style={{ color: (summary.failed_services ?? 0) > 0 ? 'var(--status-danger)' : 'var(--status-success)' }}>
              {summary.failed_services ?? 0}
            </strong>
          </span>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
          <span className="text-muted" style={{ fontSize: '0.75rem' }}>Таймер:</span>
          {[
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
            className="btn btn-secondary btn-sm"
            onClick={() => {
              fetchOverview();
              setCountdownSec(pollIntervalSec || 30);
            }}
            disabled={collecting}
          >
            <RefreshCw size={14} /> Обновить экран
          </button>
        </div>
      </div>

      {collecting && (
        <OperationProgressBar
          active
          label="Глубокий опрос виртуальных машин, кластеров и вложенных гипервизоров (SSH / PowerShell / WinRM / KubeVirt)..."
          sublabel="Собираем роли ОС, коммутаторы и вложенные ВМ Hyper-V, блочные диски lsblk/VHDX, контейнеры и открытые порты"
        />
      )}

      {error && (
        <div
          className="glass-card"
          style={{
            padding: '12px 16px',
            borderLeft: '3px solid var(--status-danger)',
            color: 'var(--status-danger)',
            fontSize: '0.85rem',
          }}
        >
          {error}
        </div>
      )}

      {/* Сводные карточки KPI */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: '12px',
        }}
      >
        <div className="glass-card" style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase' }}>
              Хост-платформа
            </span>
            <Server size={16} style={{ color: 'var(--accent-primary)' }} />
          </div>
          <div style={{ fontSize: '1.02rem', fontWeight: 700, color: 'var(--text-heading)', marginBottom: '4px' }}>
            {host.hostname || 'aegis-host'}
          </div>
          <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
            {host.outer_platform || 'Bare Metal'} · {host.cpu_cores || 1} ядер · {host.ram_total_gb || 0} ГБ RAM
          </div>
        </div>

        <div className="glass-card" style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase' }}>
              Виртуалок и серверов
            </span>
            <Activity size={16} style={{ color: 'var(--status-success)' }} />
          </div>
          <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--text-heading)', fontFamily: 'var(--font-mono)' }}>
            {summary.total_nodes ?? 0}
          </div>
          <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
            Активно: <strong>{summary.running_nodes ?? 0}</strong> · Глубокий слепок: <strong>{summary.deep_inspected_nodes ?? 0}</strong>
          </div>
        </div>

        <div className="glass-card" style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase' }}>
              Кластеры L2 Multus
            </span>
            <Network size={16} style={{ color: 'var(--accent-primary)' }} />
          </div>
          <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--text-heading)', fontFamily: 'var(--font-mono)' }}>
            {summary.total_clusters ?? 0}
          </div>
          <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
            В кластерах: <strong>{summary.clustered_nodes ?? 0}</strong> ВМ · Отдельных: <strong>{summary.standalone_nodes ?? 0}</strong>
          </div>
        </div>

        <div className="glass-card" style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase' }}>
              Вложенные Hyper-V ВМ
            </span>
            <Layers size={16} style={{ color: '#0284c7' }} />
          </div>
          <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--text-heading)', fontFamily: 'var(--font-mono)' }}>
            {summary.nested_hyperv_vms ?? 0}
          </div>
          <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
            Внутри гостевых Windows Server / Hyper-V
          </div>
        </div>

        <div className="glass-card" style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase' }}>
              Контейнеры и среды
            </span>
            <Boxes size={16} style={{ color: 'var(--accent-secondary)' }} />
          </div>
          <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--text-heading)', fontFamily: 'var(--font-mono)' }}>
            {(summary.nested_containers ?? 0) + (summary.nested_other_workloads ?? 0)}
          </div>
          <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
            Docker/Podman: <strong>{summary.nested_containers ?? 0}</strong> · Proxmox/K8s: <strong>{summary.nested_other_workloads ?? 0}</strong>
          </div>
        </div>

        <div className="glass-card" style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase' }}>
              Семейства ОС и порты
            </span>
            <Globe size={16} style={{ color: 'var(--status-success)' }} />
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginBottom: '4px' }}>
            {Object.keys(osBreakdown).length === 0 ? (
              <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>Нет узлов</span>
            ) : (
              Object.entries(osBreakdown).map(([fam, cnt]) => (
                <span
                  key={fam}
                  className="badge"
                  style={{ fontSize: '0.68rem', padding: '1px 6px', fontFamily: 'var(--font-mono)' }}
                >
                  {fam}: {cnt}
                </span>
              ))
            )}
          </div>
          <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
            Открытых портов: <strong>{summary.total_listening_ports ?? 0}</strong> · Ошибок: <strong style={{ color: (summary.total_issues ?? 0) > 0 ? 'var(--status-danger)' : 'var(--status-success)' }}>{summary.total_issues ?? 0}</strong>
          </div>
        </div>
      </div>

      {/* Переключатель режимов отображения + Поиск + Фильтры ОС */}
      <div
        className="glass-card"
        style={{
          padding: '14px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            {[
              { id: 'schema', label: 'Общая схема хостинга' },
              {
                id: 'services_overview',
                label: `Сервисы внутри и ошибки${(summary.failed_services ?? 0) > 0 ? ` (⚠ ${summary.failed_services})` : ''}`,
              },
              { id: 'topology', label: 'Карточки узлов' },
              { id: 'clusters', label: `Кластеры L2 (${summary.total_clusters ?? 0})` },
              { id: 'nodes', label: `Таблица (${summary.total_nodes ?? 0})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={viewMode === tab.id ? 'btn btn-primary' : 'btn btn-secondary'}
                style={{ padding: '7px 14px', fontSize: '0.82rem' }}
                onClick={() => setViewMode(tab.id)}
              >
                {tab.label}
              </button>
            ))}
            {onOpenExternalAgents && (
              <button
                type="button"
                className="btn btn-secondary"
                style={{ padding: '7px 14px', fontSize: '0.82rem', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
                onClick={onOpenExternalAgents}
              >
                <Terminal size={14} /> Подключить внешний ПК скриптом
              </button>
            )}
          </div>

          <div style={{ position: 'relative', minWidth: '260px', flex: '1 1 280px', maxWidth: '420px' }}>
            <Search
              size={16}
              style={{
                position: 'absolute',
                left: '11px',
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--text-muted)',
                pointerEvents: 'none',
              }}
            />
            <input
              type="text"
              className="form-control"
              style={{ paddingLeft: '36px', height: '36px', fontSize: '0.84rem' }}
              placeholder="Поиск по ВМ, Hyper-V ВМ, IP, кластеру, порту, роли, контейнеру..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
          {[
            { id: 'all', label: 'Все системы' },
            { id: 'clusters', label: 'Узлы кластеров L2' },
            { id: 'windows', label: 'Windows и Hyper-V' },
            { id: 'ubuntu_debian', label: 'Ubuntu / Debian' },
            { id: 'rhel', label: 'RHEL / Alma / Rocky / CentOS' },
            { id: 'other_os', label: 'Alpine / Arch / openSUSE / TrueNAS' },
            { id: 'hypervisors', label: 'С вложенной виртуализацией' },
            { id: 'external', label: 'Внешние серверы' },
          ].map((chip) => {
            const active = categoryFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => setCategoryFilter(chip.id)}
                style={{
                  padding: '4px 10px',
                  fontSize: '0.76rem',
                  fontWeight: active ? 700 : 500,
                  borderRadius: 'var(--radius-sm)',
                  border: `1px solid ${active ? 'var(--accent-primary)' : 'var(--border-default)'}`,
                  background: active ? 'var(--accent-primary-light)' : 'var(--bg-surface)',
                  color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                  cursor: 'pointer',
                }}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* ==================== РЕЖИМ 0: ИНТЕРАКТИВНАЯ ВИЗУАЛЬНАЯ СХЕМА ==================== */}
      {viewMode === 'schema' && (
        <ArchitectureSchemaDiagram
          host={host}
          clusters={filteredClusters}
          nodes={filteredNodes}
          onSelectNode={(n) => openInspector(n, 'services')}
          onProbeNode={(nk) => runLiveCollect(nk, false)}
          collectingNodeKey={collectingNodeKey}
        />
      )}

      {/* ==================== РЕЖИМ 0B: СЕРВИСЫ ВНУТРИ УЗЛОВ И ОШИБКИ СЛУЖБ ==================== */}
      {viewMode === 'services_overview' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {filteredNodes.length === 0 ? (
            <div className="glass-card" style={{ padding: '40px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
              Нет узлов по выбранному фильтру.
            </div>
          ) : (
            filteredNodes.map((node) => {
              const badge = getOsBadge(node);
              const snap = node.guest_snapshot || {};
              const hasIssues = (node.issues_count || 0) > 0 || (node.services_summary?.failed || 0) > 0;
              return (
                <div
                  key={`svc-ov-${node.node_key}`}
                  className="glass-card"
                  style={{
                    padding: '18px',
                    borderLeft: `4px solid ${hasIssues ? 'var(--status-danger)' : badge.color}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '14px',
                  }}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                    <div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                        <strong style={{ fontSize: '1.02rem', color: 'var(--text-heading)' }}>{node.name}</strong>
                        <span style={{ fontSize: '0.72rem', fontWeight: 700, padding: '2px 8px', borderRadius: 'var(--radius-sm)', background: badge.bg, color: badge.color }}>
                          {badge.title}
                        </span>
                        <StatusPill status={node.status} />
                        {node.primary_ip && (
                          <code style={{ fontSize: '0.76rem', fontFamily: 'var(--font-mono)' }}>IP {node.primary_ip}</code>
                        )}
                      </div>
                      <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: '3px' }}>
                        Метод сбора: <strong>{COLLECTOR_LABELS[node.collector_method] || node.collector_method}</strong>
                        {node.collected_at ? ` · Обновлено: ${formatDateTime(node.collected_at)}` : ''}
                      </div>
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={collectingNodeKey === node.node_key || collecting}
                        onClick={() => runLiveCollect(node.node_key)}
                      >
                        <RefreshCw size={14} className={collectingNodeKey === node.node_key ? 'spin' : ''} />
                        Опросить сейчас
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => openInspector(node, 'schema')}
                      >
                        Полная схема узла →
                      </button>
                    </div>
                  </div>

                  <NodeServicesHealthSection
                    node={node}
                    onRequestProbe={(nk) => runLiveCollect(nk, false)}
                  />

                  {(snap.docker_containers || []).length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', fontSize: '0.75rem' }}>
                      <span className="text-muted" style={{ fontWeight: 700 }}>Контейнеры внутри:</span>
                      {snap.docker_containers.map((c, ci) => {
                        const badC = /exited \([1-9]|dead|restarting/i.test(`${c.state} ${c.status}`);
                        return (
                          <span
                            key={ci}
                            style={{
                              padding: '2px 8px',
                              borderRadius: 'var(--radius-sm)',
                              fontFamily: 'var(--font-mono)',
                              background: badC ? 'var(--status-danger-bg)' : 'var(--bg-surface-hover)',
                              color: badC ? 'var(--status-danger)' : 'var(--text-primary)',
                              border: `1px solid ${badC ? 'var(--status-danger)' : 'var(--border-default)'}`,
                            }}
                          >
                            🐳 {c.name} ({c.status || c.state})
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* ==================== РЕЖИМ 1: КАРТА СТРУКТУРЫ ==================== */}
      {viewMode === 'topology' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* Корневой блок: Физический / внешний хост-гипервизор */}
          <div
            className="glass-card"
            style={{
              padding: '18px',
              borderTop: '3px solid var(--accent-primary)',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <Server size={20} style={{ color: 'var(--accent-primary)' }} />
                <div>
                  <div style={{ fontWeight: 800, fontSize: '1.02rem', color: 'var(--text-heading)' }}>
                    Корневой узел инфраструктуры: {host.hostname || 'aegis-host'}
                  </div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                    Внешняя среда: <strong>{host.outer_platform || 'Bare Metal'}</strong> · Стек: <strong>{host.hypervisor_stack}</strong>
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                <span className="badge" style={{ fontSize: '0.73rem', padding: '3px 8px', fontFamily: 'var(--font-mono)' }}>
                  Kernel {host.kernel || 'Linux'}
                </span>
                <span
                  style={{
                    fontSize: '0.73rem',
                    padding: '3px 8px',
                    borderRadius: 'var(--radius-sm)',
                    fontWeight: 600,
                    background: host.nested_kvm_available ? 'var(--status-success-bg)' : 'var(--bg-surface-active)',
                    color: host.nested_kvm_available ? 'var(--status-success)' : 'var(--text-secondary)',
                  }}
                >
                  Аппаратная виртуализация VT-x/AMD-V: {host.nested_kvm_available ? 'Активна' : 'Не обнаружена'}
                </span>
              </div>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: '10px',
                padding: '10px 12px',
                background: 'var(--bg-surface-hover)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                fontSize: '0.8rem',
              }}
            >
              <div>
                <span className="text-muted">CPU модель: </span>
                <strong>{host.cpu_model}</strong> ({host.cpu_cores} ядер)
              </div>
              <div>
                <span className="text-muted">ОЗУ хоста: </span>
                <strong>{host.ram_used_gb} / {host.ram_total_gb} ГБ</strong>
              </div>
              <div>
                <span className="text-muted">Корневой раздел хоста: </span>
                <strong>{host.disk_used_gb} / {host.disk_total_gb} ГБ</strong>
              </div>
              {(host.control_containers || []).length > 0 && (
                <div>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ padding: '3px 9px', fontSize: '0.74rem' }}
                    onClick={() => setShowHostContainers(!showHostContainers)}
                  >
                    Системные контейнеры хоста ({host.control_containers.length})
                    {showHostContainers ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </button>
                </div>
              )}
            </div>

            {showHostContainers && (host.control_containers || []).length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {host.control_containers.map((cc, idx) => (
                  <span
                    key={`${cc.name}-${idx}`}
                    style={{
                      fontSize: '0.73rem',
                      padding: '3px 8px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--border-default)',
                      fontFamily: 'var(--font-mono)',
                    }}
                  >
                    <span
                      style={{
                        display: 'inline-block',
                        width: '6px',
                        height: '6px',
                        borderRadius: '50%',
                        marginRight: '6px',
                        background: cc.status === 'running' ? 'var(--status-success)' : 'var(--text-muted)',
                      }}
                    />
                    {cc.name}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Ветка 1: Изолированные кластеры L2 */}
          {filteredClusters.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Network size={18} style={{ color: 'var(--accent-primary)' }} />
                <h3 className="section-title" style={{ margin: 0 }}>
                  Изолированные кластеры L2 ({filteredClusters.length})
                </h3>
              </div>

              {filteredClusters.map((cluster) => {
                const fullClusterNodes = (cluster.nodes || [])
                  .map((cn) => nodeMapByKey[cn.node_key])
                  .filter(Boolean);
                return (
                  <div
                    key={`cluster-topo-${cluster.id}`}
                    className="glass-card"
                    style={{
                      padding: '18px',
                      borderLeft: '4px solid var(--accent-primary)',
                      background: 'var(--bg-surface-hover)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '14px',
                    }}
                  >
                    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                      <div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                          <span style={{ fontWeight: 800, fontSize: '1.05rem', color: 'var(--text-heading)' }}>
                            Кластер «{cluster.name}»
                          </span>
                          <span
                            style={{
                              fontSize: '0.73rem',
                              fontFamily: 'var(--font-mono)',
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: 'var(--radius-sm)',
                              background: 'var(--accent-primary-light)',
                              color: 'var(--accent-primary)',
                            }}
                          >
                            Multus L2: {cluster.network_name} ({cluster.subnet})
                          </span>
                        </div>
                        <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
                          {cluster.isolation} · Владелец: <strong>{cluster.owner}</strong>
                        </div>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', fontSize: '0.8rem' }}>
                        <span>Узлов: <strong>{cluster.running_nodes}/{cluster.nodes_count}</strong></span>
                        <span>Суммарно: <strong>{cluster.total_cpu} vCPU · {cluster.total_ram_gb} ГБ RAM · {cluster.total_disk_gb} ГБ Диск</strong></span>
                      </div>
                    </div>

                    {(cluster.detected_roles || []).length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                        <span style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-muted)' }}>
                          Распределённый стек кластера:
                        </span>
                        {cluster.detected_roles.map((role, ri) => (
                          <span key={ri} className="badge" style={{ fontSize: '0.72rem', padding: '2px 8px' }}>
                            {role}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Карточки ВМ внутри этого кластера */}
                    {fullClusterNodes.length === 0 ? (
                      <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                        В кластере пока нет подключённых виртуальных машин.
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', paddingLeft: '10px', borderLeft: '2px dashed var(--border-hover)' }}>
                        {fullClusterNodes.map((cnode) => renderNodeArchitectureCard(cnode, true))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Ветка 2: Самостоятельные виртуальные машины и внешние серверы */}
          {categoryFilter !== 'clusters' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Monitor size={18} style={{ color: 'var(--accent-secondary)' }} />
                <h3 className="section-title" style={{ margin: 0 }}>
                  Самостоятельные ВМ и подключённые серверы ({standaloneFilteredNodes.length})
                </h3>
              </div>

              {standaloneFilteredNodes.length === 0 ? (
                <div className="glass-card" style={{ padding: '36px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
                  Нет самостоятельных узлов, подходящих под выбранный фильтр.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  {standaloneFilteredNodes.map((node) => renderNodeArchitectureCard(node, false))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ==================== РЕЖИМ 2: КЛАСТЕРЫ L2 (ГЛУБОКАЯ СХЕМА) ==================== */}
      {viewMode === 'clusters' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          {filteredClusters.length === 0 ? (
            <div className="glass-card" style={{ padding: '48px 20px', textAlign: 'center' }}>
              <Layers size={32} style={{ color: 'var(--text-muted)', marginBottom: '10px' }} />
              <h3 className="section-title" style={{ justifyContent: 'center' }}>Кластеры не найдены</h3>
              <p className="text-muted">Создайте кластер во вкладке «Кластеры», чтобы увидеть его L2-топологию и распределение сервисов.</p>
            </div>
          ) : (
            filteredClusters.map((cluster) => (
              <div
                key={`cluster-view-${cluster.id}`}
                className="glass-card"
                style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '16px' }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
                  <div>
                    <h3 className="section-title" style={{ margin: 0 }}>
                      Кластер «{cluster.name}»
                    </h3>
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
                      Изолированный L2-мост Multus <code style={{ fontFamily: 'var(--font-mono)' }}>{cluster.network_name}</code> · Подсеть <code style={{ fontFamily: 'var(--font-mono)' }}>{cluster.subnet}</code>
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                    <span className="badge" style={{ padding: '4px 10px', fontSize: '0.76rem' }}>
                      Узлов: {cluster.running_nodes}/{cluster.nodes_count}
                    </span>
                    <span className="badge" style={{ padding: '4px 10px', fontSize: '0.76rem' }}>
                      {cluster.total_cpu} vCPU · {cluster.total_ram_gb} ГБ RAM · {cluster.total_disk_gb} ГБ
                    </span>
                  </div>
                </div>

                {/* Наглядная шина L2 коммутации */}
                <div
                  style={{
                    padding: '12px 14px',
                    background: 'var(--accent-primary-light)',
                    border: '1px solid var(--sidebar-active-border)',
                    borderRadius: 'var(--radius-sm)',
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '8px',
                    fontFamily: 'var(--font-mono)',
                    fontSize: '0.79rem',
                  }}
                >
                  <span style={{ fontWeight: 700, color: 'var(--accent-primary)' }}>
                    ═══ L2 SWITCH BUS: {cluster.network_name} ({cluster.subnet}) ═══
                  </span>
                  <span style={{ color: 'var(--text-secondary)' }}>
                    Прямая L2-связность между узлами без внешнего NAT
                  </span>
                </div>

                {/* Узлы на шине кластера */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
                    gap: '12px',
                  }}
                >
                  {(cluster.nodes || []).map((cn) => {
                    const fullNode = nodeMapByKey[cn.node_key];
                    const badge = getOsBadge(fullNode || cn);
                    return (
                      <div
                        key={cn.node_key}
                        style={{
                          padding: '14px',
                          background: 'var(--bg-surface-hover)',
                          border: '1px solid var(--border-default)',
                          borderTop: `3px solid ${badge.color}`,
                          borderRadius: 'var(--radius-sm)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '8px',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                          <strong style={{ fontSize: '0.92rem', color: 'var(--text-heading)' }}>{cn.name}</strong>
                          <StatusPill status={cn.status} />
                        </div>

                        <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                          ОС: <strong>{cn.os_name}</strong>
                        </div>

                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', fontSize: '0.75rem', fontFamily: 'var(--font-mono)' }}>
                          <span
                            style={{
                              padding: '2px 7px',
                              background: 'var(--accent-primary-light)',
                              color: 'var(--accent-primary)',
                              borderRadius: 'var(--radius-sm)',
                              fontWeight: 700,
                            }}
                          >
                            L2 IP: {cn.cluster_ip || 'DHCP'}
                          </span>
                          {cn.primary_ip && cn.primary_ip !== cn.cluster_ip && (
                            <span style={{ padding: '2px 7px', background: 'var(--bg-surface)', borderRadius: 'var(--radius-sm)' }}>
                              Pod/Ext: {cn.primary_ip}
                            </span>
                          )}
                        </div>

                        <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                          Ресурсы: <strong>{cn.cpu_cores} vCPU</strong> · <strong>{cn.memory_gb} ГБ RAM</strong> · <strong>{cn.disk_gb} ГБ</strong>
                        </div>

                        {(cn.roles || []).length > 0 && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                            {cn.roles.map((r, ri) => (
                              <span key={ri} className="badge" style={{ fontSize: '0.68rem', padding: '1px 6px' }}>
                                {r.display_name || r.name}
                              </span>
                            ))}
                          </div>
                        )}

                        {(cn.listening_ports || []).length > 0 && (
                          <div style={{ fontSize: '0.73rem', fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>
                            Порты: {cn.listening_ports.map((p) => `:${p.port}${p.process ? `(${p.process})` : ''}`).join(', ')}
                          </div>
                        )}

                        {fullNode?.guest_snapshot?.hyperv?.enabled && (
                          <div style={{ fontSize: '0.74rem', color: '#0284c7', fontWeight: 600 }}>
                            Hyper-V внутри узла: {(fullNode.guest_snapshot.hyperv.vms || []).length} вложенных ВМ
                          </div>
                        )}

                        <div style={{ marginTop: 'auto', paddingTop: '6px', display: 'flex', gap: '8px' }}>
                          {fullNode && (
                            <button
                              type="button"
                              className="btn btn-primary"
                              style={{ flex: 1, padding: '6px 10px', fontSize: '0.76rem' }}
                              onClick={() => openInspector(fullNode)}
                            >
                              Внутреннее устройство →
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* ==================== РЕЖИМ 3: ТАБЛИЧНЫЙ РЕЕСТР ВСЕХ УЗЛОВ ==================== */}
      {viewMode === 'nodes' && (
        <div className="glass-card" style={{ padding: 0, overflowX: 'auto' }}>
          <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-default)', textAlign: 'left' }}>
                <th style={{ padding: '12px 14px' }}>Узел / ВМ</th>
                <th style={{ padding: '12px 14px' }}>ОС и ядро</th>
                <th style={{ padding: '12px 14px' }}>Кластер / IP</th>
                <th style={{ padding: '12px 14px' }}>Ресурсы</th>
                <th style={{ padding: '12px 14px' }}>Внутри (Hyper-V / Docker / Порты)</th>
                <th style={{ padding: '12px 14px' }}>Статус опроса</th>
                <th style={{ padding: '12px 14px', textAlign: 'right' }}>Действия</th>
              </tr>
            </thead>
            <tbody>
              {filteredNodes.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: '36px', textAlign: 'center', color: 'var(--text-muted)' }}>
                    Узлы не найдены.
                  </td>
                </tr>
              ) : (
                filteredNodes.map((node) => {
                  const badge = getOsBadge(node);
                  const snap = node.guest_snapshot || {};
                  const hvCount = (snap.hyperv?.vms || []).length;
                  const contCount = (snap.docker_containers || []).length;
                  const portCount = (snap.listening_ports || []).length;
                  return (
                    <tr
                      key={`row-${node.node_key}`}
                      style={{ borderBottom: '1px solid var(--border-subtle)' }}
                    >
                      <td style={{ padding: '11px 14px' }}>
                        <div style={{ fontWeight: 700, color: 'var(--text-heading)' }}>{node.name}</div>
                        <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>
                          {node.source === 'kubevirt' ? `KubeVirt · ${node.owner}` : 'Внешний сервер'}
                        </div>
                      </td>
                      <td style={{ padding: '11px 14px' }}>
                        <span
                          style={{
                            display: 'inline-block',
                            fontSize: '0.72rem',
                            fontWeight: 600,
                            padding: '2px 7px',
                            borderRadius: 'var(--radius-sm)',
                            background: badge.bg,
                            color: badge.color,
                          }}
                        >
                          {badge.title}
                        </span>
                        {snap.os_info?.kernel && (
                          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', marginTop: '2px' }}>
                            {snap.os_info.kernel}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '11px 14px', fontFamily: 'var(--font-mono)', fontSize: '0.77rem' }}>
                        {node.cluster_name && (
                          <div style={{ color: 'var(--accent-primary)', fontWeight: 600 }}>
                            {node.cluster_name} ({node.cluster_ip})
                          </div>
                        )}
                        <div>{node.primary_ip || '—'}</div>
                      </td>
                      <td style={{ padding: '11px 14px', fontSize: '0.78rem' }}>
                        <strong>{node.cpu_cores || '—'}</strong> vCPU · <strong>{node.memory_gb || '—'}</strong> ГБ RAM
                      </td>
                      <td style={{ padding: '11px 14px', fontSize: '0.76rem' }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                          {snap.hyperv?.enabled && (
                            <span style={{ color: '#0284c7', fontWeight: 700 }}>
                              Hyper-V: {hvCount} ВМ
                            </span>
                          )}
                          {contCount > 0 && <span>Docker: {contCount}</span>}
                          {portCount > 0 && <span>Портов: {portCount}</span>}
                          {!snap.hyperv?.enabled && contCount === 0 && portCount === 0 && (
                            <span className="text-muted">Аппаратный профиль</span>
                          )}
                        </div>
                      </td>
                      <td style={{ padding: '11px 14px' }}>
                        <StatusPill status={node.status} />
                        <div style={{ fontSize: '0.71rem', color: 'var(--text-muted)', marginTop: '3px' }}>
                          {COLLECTOR_LABELS[node.collector_method] || node.collector_method}
                        </div>
                      </td>
                      <td style={{ padding: '11px 14px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          style={{ padding: '5px 9px', fontSize: '0.75rem', marginRight: '6px' }}
                          onClick={() => runLiveCollect(node.node_key)}
                          disabled={collectingNodeKey === node.node_key}
                        >
                          <RefreshCw size={14} className={collectingNodeKey === node.node_key ? 'spin' : ''} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary"
                          style={{ padding: '5px 10px', fontSize: '0.75rem' }}
                          onClick={() => openInspector(node)}
                        >
                          Устройство
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ==================== БОКОВОЙ ГЛУБОКИЙ ИНСПЕКТОР УЗЛА ==================== */}
      {selectedNode && (
        <Portal>
          <div className="slide-over-overlay" onClick={() => setSelectedNodeKey(null)}>
            <div
              className="slide-over-content"
              style={{ maxWidth: '860px', width: '100%' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="slide-over-header">
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                    <h3 style={{ margin: 0, fontSize: '1.08rem', color: 'var(--text-heading)' }}>
                      Архитектура узла: {selectedNode.name}
                    </h3>
                    <StatusPill status={selectedNode.status} />
                  </div>
                  <div style={{ fontSize: '0.77rem', color: 'var(--text-secondary)', marginTop: '3px' }}>
                    {getOsBadge(selectedNode).title} · {COLLECTOR_LABELS[selectedNode.collector_method] || selectedNode.collector_method}
                    {selectedNode.collected_at ? ` · обновлено ${formatDateTime(selectedNode.collected_at)}` : ''}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  {selectedNode.source === 'kubevirt' && onOpenVMDetail && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ padding: '6px 10px', fontSize: '0.76rem' }}
                      onClick={() => {
                        const targetVm = selectedNode.name;
                        setSelectedNodeKey(null);
                        onOpenVMDetail(targetVm);
                      }}
                    >
                      <ExternalLink size={14} /> Карточка ВМ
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

              <div className="slide-over-body" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                {/* Навигация по вкладкам инспектора */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', borderBottom: '1px solid var(--border-default)', paddingBottom: '10px' }}>
                  {[
                    { id: 'schema', label: `Схема и ошибки${(selectedNode.issues_count || 0) > 0 ? ` (${selectedNode.issues_count})` : ''}` },
                    { id: 'layers', label: 'Слои и ОС' },
                    { id: 'virtualization', label: 'Hyper-V / AD и среды' },
                    { id: 'storage', label: 'Диски и ФС' },
                    { id: 'network', label: 'Сеть и порты' },
                    { id: 'services', label: 'Службы и процессы' },
                    { id: 'agent', label: 'Доступ агента' },
                  ].map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={inspectorTab === t.id ? 'btn btn-primary' : 'btn btn-secondary'}
                      style={{ padding: '6px 12px', fontSize: '0.78rem' }}
                      onClick={() => setInspectorTab(t.id)}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                {/* 0. ВКЛАДКА: НАГЛЯДНАЯ СХЕМА УЗЛА И ДИАГНОСТИКА ОШИБОК */}
                {inspectorTab === 'schema' && (
                  <SingleNodeSchematicCard
                    node={selectedNode}
                    onProbeNode={selectedNode.source !== 'agent' ? (nk) => runLiveCollect(nk, false) : null}
                    probing={collectingNodeKey === selectedNode.node_key}
                    expanded
                  />
                )}

                {/* 1. ВКЛАДКА: СЛОИ АРХИТЕКТУРЫ И ОС */}
                {inspectorTab === 'layers' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div style={{ fontSize: '0.76rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)' }}>
                        Вертикальный срез архитектуры узла
                      </div>
                      {(selectedNode.architecture_layers || []).map((l, idx) => (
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
                          <div style={{ fontWeight: 700, fontSize: '0.82rem', color: 'var(--text-heading)' }}>
                            {l.layer}
                          </div>
                          <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                            {l.summary}
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Детальный паспорт ОС */}
                    {selectedNode.guest_snapshot?.os_info && (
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
                        <div><span className="text-muted">ОС: </span><strong>{selectedNode.guest_snapshot.os_info.os_name}</strong></div>
                        {selectedNode.guest_snapshot.os_info.kernel && (
                          <div><span className="text-muted">Ядро / Build: </span><code style={{ fontFamily: 'var(--font-mono)' }}>{selectedNode.guest_snapshot.os_info.kernel}</code></div>
                        )}
                        {selectedNode.guest_snapshot.os_info.arch && (
                          <div><span className="text-muted">Архитектура: </span><strong>{selectedNode.guest_snapshot.os_info.arch}</strong></div>
                        )}
                        {selectedNode.guest_snapshot.os_info.hostname && (
                          <div><span className="text-muted">Hostname внутри ОС: </span><code style={{ fontFamily: 'var(--font-mono)' }}>{selectedNode.guest_snapshot.os_info.hostname}</code></div>
                        )}
                        {selectedNode.guest_snapshot.os_info.init_system && (
                          <div><span className="text-muted">Система инициализации: </span><strong>{selectedNode.guest_snapshot.os_info.init_system}</strong></div>
                        )}
                        {selectedNode.guest_snapshot.os_info.boot_mode && (
                          <div><span className="text-muted">Загрузчик ОС: </span><strong>{selectedNode.guest_snapshot.os_info.boot_mode}</strong></div>
                        )}
                        {selectedNode.guest_snapshot.os_info.domain_role && (
                          <div><span className="text-muted">Роль домена AD: </span><strong>{selectedNode.guest_snapshot.os_info.domain_role}</strong> ({selectedNode.guest_snapshot.os_info.domain || 'WORKGROUP'})</div>
                        )}
                        {selectedNode.guest_snapshot.os_info.package_manager && (
                          <div><span className="text-muted">Пакеты ({selectedNode.guest_snapshot.os_info.package_manager}): </span><strong>{selectedNode.guest_snapshot.os_info.packages_count}</strong></div>
                        )}
                        <div>
                          <span className="text-muted">Вложенная виртуализация в госте: </span>
                          <strong>{selectedNode.guest_snapshot.os_info.nested_virt_supported ? 'Доступна' : 'Нет / скрыта'}</strong>
                        </div>
                        <div>
                          <span className="text-muted">Аптайм ОС: </span>
                          <strong>{formatUptime(selectedNode.guest_snapshot.os_info.uptime_sec)}</strong>
                        </div>
                      </div>
                    )}

                    {/* Роли Windows Server или обнаруженный стек Linux */}
                    {(selectedNode.guest_snapshot?.roles || []).length > 0 && (
                      <div>
                        <div style={{ fontSize: '0.76rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: '8px' }}>
                          Установленные серверные роли и компоненты ({selectedNode.guest_snapshot.roles.length})
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                          {selectedNode.guest_snapshot.roles.map((r, idx) => (
                            <span
                              key={idx}
                              style={{
                                padding: '4px 9px',
                                background: 'var(--bg-surface-hover)',
                                border: '1px solid var(--border-default)',
                                borderRadius: 'var(--radius-sm)',
                                fontSize: '0.77rem',
                              }}
                            >
                              <strong>{r.display_name || r.name}</strong>
                              {r.display_name && r.name && r.display_name !== r.name && (
                                <span style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', marginLeft: '5px' }}>
                                  ({r.name})
                                </span>
                              )}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Виртуальное железо KubeVirt */}
                    {selectedNode.kubevirt_hardware && (
                      <div
                        style={{
                          padding: '12px 14px',
                          background: 'var(--bg-surface-hover)',
                          border: '1px solid var(--border-default)',
                          borderRadius: 'var(--radius-sm)',
                          fontSize: '0.79rem',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '6px',
                        }}
                      >
                        <div style={{ fontWeight: 700, color: 'var(--text-heading)' }}>
                          Конфигурация домена KubeVirt / QEMU
                        </div>
                        <div>
                          Чипсет: <strong>{selectedNode.kubevirt_hardware.machine_type}</strong> · Firmware: <strong>{selectedNode.kubevirt_hardware.firmware}</strong> · CPU: <strong>{selectedNode.kubevirt_hardware.cpu_model}</strong>
                        </div>
                        {(selectedNode.kubevirt_hardware.hyperv_enlightenments || []).length > 0 && (
                          <div>
                            Hyper-V Enlightenments (KVM): <code style={{ fontFamily: 'var(--font-mono)' }}>{selectedNode.kubevirt_hardware.hyperv_enlightenments.join(', ')}</code>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* 2. ВКЛАДКА: HYPER-V, ACTIVE DIRECTORY И ВЛОЖЕННАЯ ВИРТУАЛИЗАЦИЯ */}
                {inspectorTab === 'virtualization' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    {selectedNode.guest_snapshot?.domain_services?.enabled && (
                      <div
                        style={{
                          padding: '14px',
                          background: 'rgba(79, 70, 229, 0.06)',
                          border: '1px solid rgba(79, 70, 229, 0.35)',
                          borderRadius: 'var(--radius-sm)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '10px',
                          fontSize: '0.8rem',
                        }}
                      >
                        <div style={{ fontWeight: 800, color: '#4f46e5', fontSize: '0.88rem' }}>
                          Доменная инфраструктура Active Directory, DNS, DHCP и IIS · {selectedNode.guest_snapshot.domain_services.domain_name || selectedNode.name}
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', fontSize: '0.76rem' }}>
                          {selectedNode.guest_snapshot.domain_services.forest_name && <span>Лес: <strong>{selectedNode.guest_snapshot.domain_services.forest_name}</strong></span>}
                          {selectedNode.guest_snapshot.domain_services.pdc_owner && <span>PDC: <strong>{selectedNode.guest_snapshot.domain_services.pdc_owner}</strong></span>}
                          <span>Пользователей: <strong>{selectedNode.guest_snapshot.domain_services.users_count || 0}</strong></span>
                          <span>Компьютеров домена: <strong>{selectedNode.guest_snapshot.domain_services.computers_count || 0}</strong></span>
                          <span>Групп: <strong>{selectedNode.guest_snapshot.domain_services.groups_count || 0}</strong></span>
                          <span>OU: <strong>{selectedNode.guest_snapshot.domain_services.ous_count || 0}</strong></span>
                        </div>
                        {(selectedNode.guest_snapshot.domain_services.computers || []).length > 0 && (
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '6px' }}>
                            {selectedNode.guest_snapshot.domain_services.computers.map((cp, cpi) => (
                              <div key={cpi} style={{ padding: '6px 9px', background: 'var(--bg-surface)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', fontFamily: 'var(--font-mono)', fontSize: '0.74rem' }}>
                                <strong>💻 {cp.name}</strong>
                                {(cp.os || cp.dns_name) && <div className="text-muted" style={{ fontSize: '0.7rem' }}>{cp.os || cp.dns_name}</div>}
                              </div>
                            ))}
                          </div>
                        )}
                        {(selectedNode.guest_snapshot.domain_services.dns_zones || []).length > 0 && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', fontFamily: 'var(--font-mono)', fontSize: '0.74rem' }}>
                            {selectedNode.guest_snapshot.domain_services.dns_zones.map((zn, zni) => (
                              <span key={zni} style={{ padding: '2px 7px', background: 'var(--bg-surface)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                                🌐 DNS: <strong>{zn.name}</strong> ({zn.type})
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    {selectedNode.guest_snapshot?.hyperv?.enabled ? (
                      <HyperVArchitectureSection hyperv={selectedNode.guest_snapshot.hyperv} compact={false} />
                    ) : (selectedNode.os_family === 'windows' || selectedNode.os_type === 'windows') ? (
                      <div
                        style={{
                          padding: '16px',
                          background: 'var(--bg-surface-hover)',
                          border: '1px solid var(--border-default)',
                          borderRadius: 'var(--radius-sm)',
                          fontSize: '0.83rem',
                        }}
                      >
                        {selectedNode.guest_snapshot ? (
                          <span>
                            Роль Microsoft Hyper-V внутри этой Windows ВМ сейчас не активирована (статус VMMS: <strong>{selectedNode.guest_snapshot.hyperv?.vmms_status || 'NotInstalled'}</strong>). Как только внутри Windows будет включён Hyper-V и созданы коммутаторы или ВМ, они автоматически появятся здесь при опросе.
                          </span>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                            <span>
                              Чтобы прочитать внутреннюю архитектуру Windows, настройки Hyper-V, виртуальные коммутаторы vSwitch, диски VHDX и вложенные ВМ, укажите гостевой логин/пароль Администратора во вкладке «Доступ агента».
                            </span>
                            <div>
                              <button
                                type="button"
                                className="btn btn-primary"
                                style={{ padding: '6px 12px', fontSize: '0.78rem' }}
                                onClick={() => setInspectorTab('agent')}
                              >
                                <Key size={14} /> Перейти к настройке доступа Windows
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    ) : null}

                    {/* Подсистемы WSL2 внутри Windows */}
                    {(selectedNode.guest_snapshot?.wsl_distros || []).length > 0 && (
                      <div>
                        <div style={{ fontSize: '0.76rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: '8px' }}>
                          Окружения WSL / WSL2 внутри Windows
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                          {selectedNode.guest_snapshot.wsl_distros.map((w, i) => (
                            <div
                              key={i}
                              style={{
                                padding: '8px 12px',
                                background: 'var(--bg-surface-hover)',
                                border: '1px solid var(--border-default)',
                                borderRadius: 'var(--radius-sm)',
                                fontSize: '0.8rem',
                              }}
                            >
                              <strong>{w.name}</strong> · WSL {w.version} · <StatusPill status={w.state} />
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Proxmox VE внутри ВМ */}
                    {selectedNode.guest_snapshot?.proxmox?.enabled && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-heading)' }}>
                          Внутренний гипервизор Proxmox VE ({selectedNode.guest_snapshot.proxmox.version})
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '8px' }}>
                          {(selectedNode.guest_snapshot.proxmox.vms || []).map((q) => (
                            <div key={`qm-${q.vmid}`} style={{ padding: '10px', background: 'var(--bg-surface-hover)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', fontSize: '0.79rem' }}>
                              <strong>QEMU #{q.vmid} · {q.name}</strong>
                              <div className="text-muted">Статус: {q.status} · RAM: {q.memory_mb} МБ</div>
                            </div>
                          ))}
                          {(selectedNode.guest_snapshot.proxmox.lxc || []).map((ct) => (
                            <div key={`lxc-${ct.vmid}`} style={{ padding: '10px', background: 'var(--bg-surface-hover)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', fontSize: '0.79rem' }}>
                              <strong>LXC #{ct.vmid} · {ct.name}</strong>
                              <div className="text-muted">Статус: {ct.status}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Контейнеры Docker / Podman внутри узла */}
                    <div>
                      <div style={{ fontSize: '0.76rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: '8px' }}>
                        Контейнеры Docker / Podman внутри узла ({(selectedNode.guest_snapshot?.docker_containers || []).length})
                      </div>
                      {(selectedNode.guest_snapshot?.docker_containers || []).length === 0 ? (
                        <div className="text-muted" style={{ fontSize: '0.8rem' }}>Контейнеры внутри гостевой ОС не обнаружены.</div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                          {selectedNode.guest_snapshot.docker_containers.map((c, idx) => (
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
                                gap: '8px',
                                fontSize: '0.79rem',
                              }}
                            >
                              <div>
                                <strong style={{ fontFamily: 'var(--font-mono)' }}>{c.name}</strong>{' '}
                                <span className="text-muted">({c.image})</span>
                              </div>
                              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                                {c.status} {c.ports ? `· ${c.ports}` : ''}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Kubernetes поды внутри гостевой ОС */}
                    {(selectedNode.guest_snapshot?.k8s_pods || []).length > 0 && (
                      <div>
                        <div style={{ fontSize: '0.76rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: '8px' }}>
                          Поды Kubernetes / K3s внутри узла ({selectedNode.guest_snapshot.k8s_pods.length})
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '0.77rem', fontFamily: 'var(--font-mono)' }}>
                          {selectedNode.guest_snapshot.k8s_pods.map((pod, pi) => (
                            <div key={pi} style={{ padding: '6px 10px', background: 'var(--bg-surface-hover)', borderRadius: 'var(--radius-sm)' }}>
                              [{pod.namespace}] <strong>{pod.name}</strong> — {pod.ready} ({pod.status})
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 3. ВКЛАДКА: ДИСКИ, РАЗДЕЛЫ И ФАЙЛОВЫЕ СИСТЕМЫ */}
                {inspectorTab === 'storage' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    {/* Аппаратные тома KubeVirt и подключенные сетевые LVM */}
                    {(selectedNode.kubevirt_hardware?.disks?.length > 0 || (selectedNode.attached_volumes || []).length > 0) && (
                      <div>
                        <div style={{ fontSize: '0.76rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: '8px' }}>
                          Подключённые виртуальные и сетевые диски KubeVirt / LVM
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                          {(selectedNode.kubevirt_hardware?.disks || []).map((d, di) => (
                            <div
                              key={di}
                              style={{
                                padding: '8px 12px',
                                background: 'var(--bg-surface-hover)',
                                border: '1px solid var(--border-default)',
                                borderRadius: 'var(--radius-sm)',
                                fontSize: '0.79rem',
                                display: 'flex',
                                flexWrap: 'wrap',
                                gap: '10px',
                              }}
                            >
                              <strong>{d.name}</strong>
                              <span className="badge" style={{ fontSize: '0.68rem', padding: '1px 6px' }}>{d.bus}</span>
                              <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>PVC: {d.claim}</span>
                              {d.hotplug && <span style={{ color: 'var(--accent-primary)', fontWeight: 600 }}>Hotplug SCSI</span>}
                            </div>
                          ))}
                          {(selectedNode.attached_volumes || []).map((v) => (
                            <div
                              key={`att-${v.id}`}
                              style={{
                                padding: '8px 12px',
                                background: 'var(--accent-primary-light)',
                                border: '1px solid var(--sidebar-active-border)',
                                borderRadius: 'var(--radius-sm)',
                                fontSize: '0.79rem',
                              }}
                            >
                              Сетевой диск OpenEBS LVM: <strong>{v.name}</strong> ({v.size_gb} ГБ) · точка монтирования <code style={{ fontFamily: 'var(--font-mono)' }}>{v.mount_hint}</code>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Дерево блочных устройств lsblk / физических дисков Windows */}
                    <div>
                      <div style={{ fontSize: '0.76rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: '8px' }}>
                        Иерархия блочных устройств внутри ОС
                      </div>
                      {(selectedNode.guest_snapshot?.block_devices || []).length === 0 ? (
                        <div className="text-muted" style={{ fontSize: '0.8rem' }}>Нет данных о блочных устройствах внутри гостевой ОС.</div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          {selectedNode.guest_snapshot.block_devices.map((b, bi) => (
                            <BlockDeviceBranch key={`${b.name}-${bi}`} dev={b} />
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Смонтированные файловые системы и логические тома C:\ / / */}
                    {(selectedNode.guest_snapshot?.filesystems || []).length > 0 && (
                      <div>
                        <div style={{ fontSize: '0.76rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: '8px' }}>
                          Тома и файловые системы ({selectedNode.guest_snapshot.filesystems.length})
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          {selectedNode.guest_snapshot.filesystems.map((fs, fi) => (
                            <div
                              key={fi}
                              style={{
                                padding: '10px 12px',
                                background: 'var(--bg-surface-hover)',
                                border: '1px solid var(--border-default)',
                                borderRadius: 'var(--radius-sm)',
                                fontSize: '0.79rem',
                              }}
                            >
                              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '5px' }}>
                                <span>
                                  <strong style={{ fontFamily: 'var(--font-mono)' }}>{fs.mount}</strong>{' '}
                                  <span className="text-muted">({fs.fstype}{fs.label ? ` · ${fs.label}` : ''})</span>
                                </span>
                                <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                                  {fs.used_gb} / {fs.total_gb} ГБ ({fs.used_pct}%)
                                </span>
                              </div>
                              <div className="progress-track" style={{ height: '5px' }}>
                                <div
                                  className="progress-fill primary"
                                  style={{ width: `${Math.min(100, Math.max(2, fs.used_pct || 0))}%` }}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* SMB шары Windows или пулы LVM / ZFS */}
                    {(selectedNode.guest_snapshot?.smb_shares || []).length > 0 && (
                      <div>
                        <div style={{ fontSize: '0.76rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: '6px' }}>
                          Общие сетевые папки SMB (Windows Shares)
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', fontSize: '0.77rem', fontFamily: 'var(--font-mono)' }}>
                          {selectedNode.guest_snapshot.smb_shares.map((sh, si) => (
                            <span key={si} style={{ padding: '4px 8px', background: 'var(--bg-surface-hover)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                              \\{selectedNode.name}\{sh.name} → {sh.path}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 4. ВКЛАДКА: СЕТЬ, ИНТЕРФЕЙСЫ И ОТКРЫТЫЕ ПОРТЫ */}
                {inspectorTab === 'network' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    {/* Интерфейсы внутри ОС */}
                    <div>
                      <div style={{ fontSize: '0.76rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: '8px' }}>
                        Сетевые адаптеры гостевой ОС
                      </div>
                      {(selectedNode.guest_snapshot?.guest_interfaces || []).length === 0 ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                          {(selectedNode.kubevirt_hardware?.nics || []).map((nic, ni) => (
                            <div key={ni} style={{ padding: '8px 12px', background: 'var(--bg-surface-hover)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', fontSize: '0.79rem' }}>
                              <strong>{nic.name}</strong> ({nic.binding} · {nic.network}) · IP: <code style={{ fontFamily: 'var(--font-mono)' }}>{nic.ip || '—'}</code> · MAC: <code style={{ fontFamily: 'var(--font-mono)' }}>{nic.mac || '—'}</code>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                          {selectedNode.guest_snapshot.guest_interfaces.map((ifc, ii) => (
                            <div
                              key={ii}
                              style={{
                                padding: '9px 12px',
                                background: 'var(--bg-surface-hover)',
                                border: '1px solid var(--border-default)',
                                borderRadius: 'var(--radius-sm)',
                                fontSize: '0.79rem',
                                display: 'flex',
                                flexWrap: 'wrap',
                                gap: '10px',
                                alignItems: 'center',
                              }}
                            >
                              <strong>{ifc.name}</strong>
                              {ifc.description && <span className="text-muted">({ifc.description})</span>}
                              {(ifc.ips || []).map((ip, ipi) => (
                                <span
                                  key={ipi}
                                  style={{
                                    padding: '1px 7px',
                                    background: 'var(--accent-primary-light)',
                                    color: 'var(--accent-primary)',
                                    borderRadius: 'var(--radius-sm)',
                                    fontFamily: 'var(--font-mono)',
                                    fontWeight: 600,
                                  }}
                                >
                                  {ip}
                                </span>
                              ))}
                              {ifc.mac && (
                                <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', marginLeft: 'auto' }}>
                                  {ifc.mac}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Пробросы портов хоста и домены */}
                    {((selectedNode.port_forwards || []).length > 0 || (selectedNode.bound_domains || []).length > 0) && (
                      <div>
                        <div style={{ fontSize: '0.76rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: '8px' }}>
                          Внешние пробросы портов (DNAT) и HTTPS-домены
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', fontSize: '0.78rem', fontFamily: 'var(--font-mono)' }}>
                          {(selectedNode.port_forwards || []).map((pf, pfi) => (
                            <span key={pfi} style={{ padding: '4px 9px', background: 'var(--bg-surface-hover)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                              {(pf.proto || 'tcp').toUpperCase()} Хост :{pf.ext_port ?? pf.external} → ВМ :{pf.int_port ?? pf.internal}
                            </span>
                          ))}
                          {(selectedNode.bound_domains || []).map((dm, dmi) => (
                            <span key={dmi} style={{ padding: '4px 9px', background: 'var(--status-success-bg)', color: 'var(--status-success)', borderRadius: 'var(--radius-sm)' }}>
                              https://{dm.domain} → :{dm.port}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Слушающие сокеты внутри ОС */}
                    <div>
                      <div style={{ fontSize: '0.76rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: '8px' }}>
                        Слушающие порты внутри гостевой ОС ({(selectedNode.guest_snapshot?.listening_ports || []).length})
                      </div>
                      {(selectedNode.guest_snapshot?.listening_ports || []).length === 0 ? (
                        <div className="text-muted" style={{ fontSize: '0.8rem' }}>Список слушающих сокетов пока не собран.</div>
                      ) : (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '6px' }}>
                          {selectedNode.guest_snapshot.listening_ports.map((p, pi) => (
                            <div
                              key={pi}
                              style={{
                                padding: '7px 10px',
                                background: 'var(--bg-surface-hover)',
                                border: '1px solid var(--border-subtle)',
                                borderRadius: 'var(--radius-sm)',
                                fontFamily: 'var(--font-mono)',
                                fontSize: '0.76rem',
                                display: 'flex',
                                justifyContent: 'space-between',
                                gap: '8px',
                              }}
                            >
                              <span>
                                <strong>{p.proto.toUpperCase()}</strong> {p.address}:<strong>{p.port}</strong>
                              </span>
                              <span style={{ color: 'var(--accent-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {p.process || (p.pid ? `PID ${p.pid}` : '')}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* 5. ВКЛАДКА: СЛУЖБЫ И ПРОЦЕССЫ */}
                {inspectorTab === 'services' && (
                  <NodeServicesHealthSection
                    node={selectedNode}
                    onRequestProbe={(nk) => runLiveCollect(nk, false)}
                  />
                )}

                {/* 6. ВКЛАДКА: ДОСТУП АГЕНТА СБОРА ДАННЫХ */}
                {inspectorTab === 'agent' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    <div
                      style={{
                        padding: '12px 14px',
                        background: 'var(--bg-surface-hover)',
                        border: '1px solid var(--border-default)',
                        borderRadius: 'var(--radius-sm)',
                        display: 'flex',
                        flexWrap: 'wrap',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '10px',
                        fontSize: '0.8rem',
                      }}
                    >
                      <div>
                        <div>Текущий метод сбора: <strong>{COLLECTOR_LABELS[selectedNode.collector_method] || selectedNode.collector_method}</strong></div>
                        <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                          Для Linux облачных образов пароль подставляется автоматически. Для ISO-систем (Windows Server / Hyper-V, Proxmox VE, TrueNAS) укажите гостевой логин и пароль ниже.
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ padding: '7px 14px', fontSize: '0.79rem' }}
                        disabled={collectingNodeKey === selectedNode.node_key}
                        onClick={() => runLiveCollect(selectedNode.node_key)}
                      >
                        <RefreshCw size={14} className={collectingNodeKey === selectedNode.node_key ? 'spin' : ''} />
                        Опросить сейчас
                      </button>
                    </div>

                    {credMessage && (
                      <div
                        style={{
                          padding: '10px 12px',
                          borderRadius: 'var(--radius-sm)',
                          fontSize: '0.8rem',
                          background:
                            credMessage.type === 'success'
                              ? 'var(--status-success-bg)'
                              : credMessage.type === 'warning'
                              ? 'var(--status-warning-bg)'
                              : 'var(--status-danger-bg)',
                          color:
                            credMessage.type === 'success'
                              ? 'var(--status-success)'
                              : credMessage.type === 'warning'
                              ? 'var(--status-warning)'
                              : 'var(--status-danger)',
                        }}
                      >
                        {credMessage.text}
                      </div>
                    )}

                    <form onSubmit={handleSaveCredentials} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
                        <div className="input-group" style={{ marginBottom: 0 }}>
                          <label className="input-label">Протокол опроса гостевой ОС</label>
                          <CustomSelect
                            value={credProtocol}
                            onChange={(val) => setCredProtocol(val)}
                            options={[
                              { value: 'auto', label: 'Автоматически (SSH → WinRM)' },
                              { value: 'ssh', label: 'OpenSSH (Linux / Windows :22)' },
                              { value: 'winrm', label: 'Windows WinRM SOAP (:5985 / :5986)' },
                            ]}
                          />
                        </div>

                        <div className="input-group" style={{ marginBottom: 0 }}>
                          <label className="input-label">Имя пользователя в гостевой ОС</label>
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

                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
                        <div className="input-group" style={{ marginBottom: 0 }}>
                          <label className="input-label">Пароль гостевой ОС</label>
                          <input
                            type="password"
                            className="form-control"
                            value={credPassword}
                            onChange={(e) => setCredPassword(e.target.value)}
                            placeholder={selectedNode.has_custom_credentials ? 'Оставьте пустым, чтобы не менять' : 'Введите пароль от ВМ...'}
                          />
                        </div>

                        <div className="input-group" style={{ marginBottom: 0 }}>
                          <label className="input-label">Порт WinRM/SSH (оставьте пустым для авто)</label>
                          <input
                            type="number"
                            className="form-control"
                            value={credPort}
                            onChange={(e) => setCredPort(e.target.value)}
                            placeholder="Авто: WinRM 5985 / SSH 22 (НЕ порт RDP 33000+)"
                          />
                        </div>
                      </div>

                      <div className="input-group" style={{ marginBottom: 0 }}>
                        <label className="input-label">Переопределить IP / хост для опроса (необязательно)</label>
                        <input
                          type="text"
                          className="form-control"
                          value={credHostOverride}
                          onChange={(e) => setCredHostOverride(e.target.value)}
                          placeholder={selectedNode.primary_ip || '172.20.x.x / 10.x.x.x'}
                        />
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', paddingTop: '4px' }}>
                        <button type="submit" className="btn btn-primary" disabled={credSaving}>
                          {credSaving ? 'Сохранение и опрос...' : 'Сохранить и собрать архитектуру'}
                        </button>
                        {selectedNode.has_custom_credentials && (
                          <button
                            type="button"
                            className="btn btn-secondary"
                            disabled={credSaving}
                            onClick={handleResetCredentials}
                          >
                            <Trash2 size={14} /> Сбросить реквизиты
                          </button>
                        )}
                      </div>
                    </form>

                    {/* Запасной безотказный способ: 1 команда внутри самой ВМ для прямой отправки схемы и ошибок */}
                    {data?.agent_token && selectedNode.source === 'kubevirt' && (() => {
                      const base = (window.location.origin || data.panel_url || '').replace(/\/+$/, '');
                      const isWinNode = (selectedNode.os_family || selectedNode.os_type) === 'windows';
                      const vmPushCmd = isWinNode
                        ? `[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; [System.Net.ServicePointManager]::ServerCertificateValidationCallback = {$true}; irm "${base}/api/data-explorer/agent/install.ps1?token=${encodeURIComponent(data.agent_token)}&vm_name=${encodeURIComponent(selectedNode.name)}" | iex`
                        : `curl -fsSLk "${base}/api/data-explorer/agent/install.sh?token=${encodeURIComponent(data.agent_token)}&vm_name=${encodeURIComponent(selectedNode.name)}" | sh`;
                      return (
                        <div
                          style={{
                            padding: '12px 14px',
                            background: 'var(--terminal-bg)',
                            color: 'var(--terminal-fg)',
                            border: '1px solid rgba(255, 92, 0, 0.45)',
                            borderRadius: 'var(--radius-sm)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '8px',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <span style={{ fontSize: '0.76rem', fontWeight: 700, color: '#fb923c' }}>
                              Мгновенный сбор изнутри ВМ «{selectedNode.name}» (если закрыты порты или используется локальный аккаунт)
                            </span>
                            <button
                              type="button"
                              className="btn btn-primary"
                              style={{ padding: '3px 10px', fontSize: '0.72rem' }}
                              onClick={() => {
                                navigator.clipboard?.writeText(vmPushCmd);
                                setCopiedVmPushCmd(true);
                                setTimeout(() => setCopiedVmPushCmd(false), 2200);
                              }}
                            >
                              {copiedVmPushCmd ? <><Check size={12} /> Скопировано</> : <><Copy size={12} /> Скопировать команду</>}
                            </button>
                          </div>
                          <pre
                            style={{
                              margin: 0,
                              fontSize: '0.74rem',
                              fontFamily: 'var(--font-mono)',
                              whiteSpace: 'pre-wrap',
                              wordBreak: 'break-all',
                              lineHeight: 1.45,
                            }}
                          >
                            {vmPushCmd}
                          </pre>
                        </div>
                      );
                    })()}

                    {/* Быстрая команда включения OpenSSH в Windows Server / Hyper-V */}
                    {data?.windows_openssh_snippet && (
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
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                          <span style={{ fontSize: '0.76rem', fontWeight: 700, color: '#38bdf8' }}>
                            Быстрое включение OpenSSH внутри Windows / Hyper-V (1 команда PowerShell)
                          </span>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ padding: '3px 9px', fontSize: '0.72rem' }}
                            onClick={copySnippet}
                          >
                            {copiedSnippet ? <><Check size={12} /> Скопировано</> : <><Copy size={12} /> Копировать</>}
                          </button>
                        </div>
                        <pre
                          style={{
                            margin: 0,
                            fontSize: '0.74rem',
                            fontFamily: 'var(--font-mono)',
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                            lineHeight: 1.45,
                          }}
                        >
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
