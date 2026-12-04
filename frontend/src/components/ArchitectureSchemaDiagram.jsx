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
} from 'lucide-react';

const LAYER_LABELS = {
  hardware: 'Железо / Гипервизор',
  os: 'ОС и ядро',
  hyperv: 'Hyper-V',
  containers: 'Контейнеры / Среды',
  storage: 'Диски и ФС',
  network: 'Сеть и порты',
  services: 'Службы',
};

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
export function SingleNodeSchematicCard({
  node,
  onSelectNode,
  onProbeNode,
  probing = false,
  expanded = false,
}) {
  const snap = node.guest_snapshot || {};
  const osInfo = snap.os_info || {};
  const hv = snap.hyperv || {};
  const pve = snap.proxmox || {};
  const containers = snap.docker_containers || [];
  const k8sPods = snap.k8s_pods || [];
  const wslList = snap.wsl_distros || [];
  const blockDevs = snap.block_devices || [];
  const fsList = snap.filesystems || [];
  const ports = snap.listening_ports || [];
  const roles = snap.roles || [];
  const issues = node.issues || [];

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

          {onProbeNode && node.source !== 'agent' && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '3px 7px', fontSize: '0.72rem' }}
              onClick={() => onProbeNode(node.node_key)}
              disabled={probing}
              title="Опросить узел"
            >
              <RefreshCw size={12} className={probing ? 'spin' : ''} />
            </button>
          )}
          {onSelectNode && (
            <button
              type="button"
              className="btn btn-primary"
              style={{ padding: '3px 9px', fontSize: '0.72rem' }}
              onClick={() => onSelectNode(node)}
            >
              Инспектор →
            </button>
          )}
        </div>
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
              {osInfo.kernel && (
                <code style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                  [{osInfo.kernel}]
                </code>
              )}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', marginTop: '4px', color: 'var(--text-secondary)' }}>
              <span>{node.cpu_cores || osInfo.cpu_logical || 1} vCPU{node.live_cpu_pct != null ? ` (${node.live_cpu_pct}%)` : ''}</span>
              <SchemaConnectorArrow width={16} />
              <span>{node.memory_gb || (osInfo.ram_total_mb ? Math.round(osInfo.ram_total_mb / 1024) : '—')} ГБ RAM</span>
              {node.kubevirt_hardware && (
                <>
                  <SchemaConnectorArrow width={16} />
                  <span>{node.kubevirt_hardware.firmware} · {node.kubevirt_hardware.machine_type}</span>
                </>
              )}
            </div>
            {roles.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '6px' }}>
                {roles.slice(0, expanded ? 18 : 6).map((r, ri) => (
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
                  vSwitch: {(hv.switches || []).length} · ВМ: {(hv.vms || []).length}
                </span>
              </div>

              {/* Шины виртуальных коммутаторов Hyper-V */}
              {(hv.switches || []).length > 0 && (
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
                    {(hv.switches || []).map((sw, si) => (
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
              {(hv.vms || []).length > 0 && (
                <>
                  <SchemaVerticalDrop height={18} color="#0284c7" />
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: expanded ? 'repeat(auto-fit, minmax(240px, 1fr))' : '1fr',
                      gap: '8px',
                    }}
                  >
                    {(hv.vms || []).map((hvm, hi) => {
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
                          {(hvm.disks || []).map((vd, vdi) => (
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
                          {(hvm.nics || []).map((nic, nci) => (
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
                              {(nic.ips || []).length > 0 && (
                                <span style={{ color: 'var(--status-success)', fontWeight: 600 }}>
                                  → {nic.ips.join(', ')}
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

        {/* УРОВЕНЬ 3Б: PROXMOX / DOCKER / WSL2 / K8S ВНУТРИ УЗЛА */}
        {(pve.enabled || containers.length > 0 || wslList.length > 0 || k8sPods.length > 0) && (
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
                {(pve.vms || []).map((q) => (
                  <span key={`qm-${q.vmid}`} style={{ padding: '2px 7px', background: 'rgba(234,88,12,0.12)', color: '#ea580c', borderRadius: 'var(--radius-sm)', fontWeight: 600 }}>
                    QEMU #{q.vmid} {q.name} ({q.status})
                  </span>
                ))}
                {(pve.lxc || []).map((c) => (
                  <span key={`pct-${c.vmid}`} style={{ padding: '2px 7px', background: 'rgba(234,88,12,0.08)', color: '#ea580c', borderRadius: 'var(--radius-sm)' }}>
                    LXC #{c.vmid} {c.name} ({c.status})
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

        {/* УРОВЕНЬ 4: СХЕМА ДИСКОВ И ТОМОВ */}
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
              Дисковая схема и файловые системы
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontFamily: 'var(--font-mono)', fontSize: '0.7rem' }}>
              {blockDevs.slice(0, expanded ? 10 : 3).map((bd, bdi) => (
                <div key={bdi} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px', color: 'var(--text-secondary)' }}>
                  <strong style={{ color: 'var(--text-heading)' }}>{bd.name}</strong>
                  <span>({bd.size_gb}ГБ)</span>
                  {(bd.children || []).length > 0 && (
                    <>
                      <SchemaConnectorArrow width={16} />
                      {(bd.children || []).map((ch, chi) => (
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
                          {(ch.children || []).length > 0 ? ` → ${ch.children.map((x) => `${x.name}(${x.mountpoint || x.fstype})`).join(',')}` : ''}
                        </span>
                      ))}
                    </>
                  )}
                </div>
              ))}
              {fsList.slice(0, expanded ? 8 : 3).map((fs, fsi) => {
                const pct = Number(fs.used_pct ?? fs.usage_pct ?? 0);
                return (
                  <div key={`fs-${fsi}`} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                    <span>{fs.mount || fs.mountpoint} [{fs.fstype}]</span>
                    <strong style={{ color: pct >= 85 ? 'var(--status-danger)' : 'var(--text-primary)' }}>
                      {fs.used_gb}/{fs.total_gb} ГБ ({pct}%)
                    </strong>
                  </div>
                );
              })}
              {(node.attached_volumes || []).map((v) => (
                <div key={`lvm-${v.id}`} style={{ color: 'var(--accent-primary)', fontWeight: 600 }}>
                  + Сетевой LVM диск: {v.name} ({v.size_gb} ГБ)
                </div>
              ))}
              {blockDevs.length === 0 && fsList.length === 0 && (node.attached_volumes || []).length === 0 && (
                <span className="text-muted">Выделено хранилище: {node.disk_gb || '—'} ГБ</span>
              )}
            </div>
          </div>
        </div>

        {/* УРОВЕНЬ 5: СЕТЬ, ПОРТЫ, БД И ДОМЕНЫ */}
        <div style={{ display: 'flex', alignItems: 'stretch', gap: '8px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '16px', flexShrink: 0 }}>
            <SchemaPortDot color={issueLayers.has('network') ? 'var(--status-danger)' : 'var(--status-success)'} />
            {hasErrors && <div style={{ width: '2px', flex: 1, background: 'var(--status-danger)', minHeight: '10px' }} />}
          </div>
          <div
            style={{
              flex: 1,
              marginBottom: hasErrors ? '8px' : 0,
              padding: '8px 10px',
              background: layerBg('network'),
              border: layerBorder('network'),
              borderRadius: 'var(--radius-sm)',
              fontSize: '0.73rem',
            }}
          >
            <div style={{ fontWeight: 700, color: 'var(--text-heading)', marginBottom: '4px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Globe size={14} style={{ color: 'var(--status-success)' }} />
              Сеть, открытые порты и связанные сервисы
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', fontFamily: 'var(--font-mono)', fontSize: '0.7rem' }}>
              {(node.bound_domains || []).map((d, di) => (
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
              {(node.bound_databases || []).map((dbi) => (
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
              {ports.slice(0, expanded ? 18 : 7).map((p, pi) => (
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
              {ports.length === 0 && (node.port_forwards || []).map((pf, pfi) => (
                <span key={`pf-${pfi}`} className="badge" style={{ fontSize: '0.68rem', padding: '1px 6px' }}>
                  {pf.name || 'PORT'} :{pf.ext_port ?? pf.external}→:{pf.int_port ?? pf.internal}
                </span>
              ))}
            </div>
          </div>
        </div>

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
