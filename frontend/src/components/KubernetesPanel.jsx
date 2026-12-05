import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Boxes,
  Check,
  CheckCircle2,
  CircleDot,
  Copy,
  Cpu,
  Download,
  HardDrive,
  Layers,
  Network,
  Package,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import CustomSelect from './CustomSelect';

const LVM_PRESETS = [
  { value: 40, label: '40 ГБ' },
  { value: 80, label: '80 ГБ' },
  { value: 150, label: '150 ГБ' },
];

export default function KubernetesPanel() {
  const [data, setData] = useState(null);
  const [join, setJoin] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('overview'); // overview | nodes | pods | install
  const [nsFilter, setNsFilter] = useState('all');
  const [copied, setCopied] = useState(null);
  const [togglingNode, setTogglingNode] = useState('');
  const [drainingNode, setDrainingNode] = useState('');
  const [drainSummary, setDrainSummary] = useState('');

  // Управление общим пулом Longhorn + S3
  const [lhDefaultClass, setLhDefaultClass] = useState('longhorn');
  const [lhEnableS3, setLhEnableS3] = useState(true);
  const [lhS3SizeGb, setLhS3SizeGb] = useState(60);
  const [lhBusy, setLhBusy] = useState(false);
  const [lhNotice, setLhNotice] = useState('');

  // Параметры мастера подключения 2-й ноды
  const [lvmGb, setLvmGb] = useState(40);
  const [customDisk, setCustomDisk] = useState('');
  const [customNodeName, setCustomNodeName] = useState('');
  const [customMasterIp, setCustomMasterIp] = useState('');
  const [lockStaticIp, setLockStaticIp] = useState(true);

  const headers = () => ({
    Authorization: `Bearer ${localStorage.getItem('aegis_admin_token') || ''}`,
    'Content-Type': 'application/json',
  });

  const fetchAll = async () => {
    try {
      const res = await fetch('/api/kubernetes/overview', { headers: headers() });
      if (!res.ok) throw new Error((await res.json()).detail || 'Ошибка загрузки данных кластера');
      setData(await res.json());
      setError('');
      fetch('/api/kubernetes/join-token', { headers: headers() })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (j) {
            setJoin(j);
            if (!customMasterIp && j.master_ip) {
              setCustomMasterIp(j.master_ip);
            }
          }
        })
        .catch(() => {});
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAll();
    const t = setInterval(fetchAll, 10000);
    return () => clearInterval(t);
  }, []);

  const copy = (text, key) => {
    if (!text) return;
    navigator.clipboard?.writeText(text);
    setCopied(key);
    setTimeout(() => setCopied((c) => (c === key ? null : c)), 1800);
  };

  const handleToggleNodeSchedule = async (node) => {
    const nextSched = !node.schedulable;
    setTogglingNode(node.name);
    setError('');
    try {
      const resp = await fetch(`/api/kubernetes/nodes/${encodeURIComponent(node.name)}/schedule`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ schedulable: nextSched }),
      });
      const resData = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(resData.detail || 'Не удалось изменить статус ноды');
      }
      await fetchAll();
    } catch (e) {
      setError(e.message);
    } finally {
      setTogglingNode('');
    }
  };

  const handleDrainNode = async (node) => {
    if (!window.confirm(`Освободить ноду «${node.name}»? Нода встанет на паузу (Cordon), а все запущенные на ней ВМ и общие БД автоматически переедут на соседние ноды.`)) {
      return;
    }
    setDrainingNode(node.name);
    setError('');
    setDrainSummary('');
    try {
      const resp = await fetch(`/api/kubernetes/nodes/${encodeURIComponent(node.name)}/drain`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({}),
      });
      const resData = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(resData.detail || 'Не удалось освободить ноду');
      }
      const vmsMoved = (resData.relocated_vms || []).length;
      const dbsMoved = (resData.relocated_dbs || []).length;
      setDrainSummary(`Нода «${node.name}» поставлена на паузу: запущен перенос ${vmsMoved} ВМ и ${dbsMoved} БД на ${(resData.target_nodes || []).join(', ')}.`);
      await fetchAll();
    } catch (e) {
      setError(e.message);
    } finally {
      setDrainingNode('');
    }
  };

  const handleInstallLonghorn = async () => {
    setLhBusy(true);
    setError('');
    setLhNotice('');
    try {
      const resp = await fetch('/api/kubernetes/longhorn/install', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          default_class: lhDefaultClass,
          enable_shared_s3: lhEnableS3,
          s3_size_gb: Number(lhS3SizeGb) || 60,
        }),
      });
      const resData = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(resData.detail || 'Не удалось запустить установку общего пула Longhorn');
      }
      setLhNotice('Запущена установка пула Longhorn и настройка KubeVirt LiveMigration на Master-ноде.');
      await fetchAll();
    } catch (e) {
      setError(e.message);
    } finally {
      setLhBusy(false);
    }
  };

  const handleSwitchStorageClass = async (scName) => {
    setLhBusy(true);
    setError('');
    setLhNotice('');
    try {
      const resp = await fetch('/api/kubernetes/longhorn/storage-class', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ storage_class: scName }),
      });
      const resData = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(resData.detail || 'Не удалось переключить класс хранения');
      }
      setLhNotice(`Активный класс хранения для новых ВМ и БД переключён на «${scName}».`);
      await fetchAll();
    } catch (e) {
      setError(e.message);
    } finally {
      setLhBusy(false);
    }
  };

  const node2ScriptUrl = useMemo(() => {
    if (!join?.join_key) return '';
    const base = (window.location.origin || join.panel_url || '').replace(/\/+$/, '');
    const params = new URLSearchParams();
    params.set('key', join.join_key);
    if (lvmGb !== 40) params.set('lvm_gb', String(lvmGb));
    if (customDisk.trim()) params.set('disk', customDisk.trim());
    if (customNodeName.trim()) params.set('node_name', customNodeName.trim());
    if (customMasterIp.trim() && customMasterIp.trim() !== join.master_ip) {
      params.set('master_ip', customMasterIp.trim());
    }
    if (!lockStaticIp) params.set('skip_static_ip', '1');
    return `${base}/api/cluster-join/node2.sh?${params.toString()}`;
  }, [join, lvmGb, customDisk, customNodeName, customMasterIp, lockStaticIp]);

  const node2OneLiner = useMemo(() => {
    if (node2ScriptUrl) {
      return `curl -fsSLk "${node2ScriptUrl}" | sudo bash`;
    }
    const mip = customMasterIp.trim() || join?.master_ip || '<MASTER_IP>';
    const tok = join?.token || '<JOIN_TOKEN>';
    const extra = [
      lvmGb !== 40 ? `--lvm-gb ${lvmGb}` : '',
      customDisk.trim() ? `--disk ${customDisk.trim()}` : '',
      customNodeName.trim() ? `--node-name ${customNodeName.trim()}` : '',
      !lockStaticIp ? '--skip-static-ip' : '',
    ]
      .filter(Boolean)
      .join(' ');
    return `sudo ./scripts/bootstrap-cluster-node2.sh --master-ip ${mip} --token ${tok} ${extra} --yes`.replace(/\s+/g, ' ');
  }, [node2ScriptUrl, customMasterIp, join, lvmGb, customDisk, customNodeName, lockStaticIp]);

  const handleDownloadNode2Script = () => {
    if (!node2ScriptUrl) return;
    window.open(`${node2ScriptUrl}&download=1`, '_blank', 'noopener,noreferrer');
  };

  const header = (
    <div className="panel-header" style={{ flexWrap: 'wrap', gap: '12px' }}>
      <div>
        <p className="panel-subtitle">
          {data?.k8s_version} · KubeVirt {data?.kubevirt_version} · CDI {data?.cdi_version}
        </p>
      </div>
      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
        <button className="btn btn-primary btn-sm" onClick={() => setTab('install')}>
          <Plus size={14} /> Добавить 2-ю ноду
        </button>
        <button className="btn btn-secondary btn-sm" onClick={fetchAll} disabled={loading}>
          <RefreshCw size={14} /> Обновить
        </button>
      </div>
    </div>
  );

  if (loading) {
    return (
      <div className="panel-container">
        {header}
        <div className="panel-loading">
          <div className="spinner spinner-lg" />
        </div>
      </div>
    );
  }

  const c = data?.counts || {};
  const tabs = [
    { id: 'overview', label: 'Обзор кластера', icon: Boxes },
    { id: 'nodes', label: `Ноды (${c.nodes || 0})`, icon: Server },
    { id: 'pods', label: `Поды (${c.pods_running || 0}/${c.pods_total || 0})`, icon: Package },
    { id: 'install', label: 'Подключить 2-ю ноду', icon: Plus },
  ];

  const namespaces = data?.namespaces || [];
  const pods = (data?.pods || []).filter((p) => nsFilter === 'all' || p.namespace === nsFilter);

  const StatCard = ({ icon: Icon, label, value, sub }) => (
    <div className="glass-card" style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
      <div className="connect-tile-icon" style={{ width: '46px', height: '46px', flexShrink: 0 }}>
        <Icon size={20} />
      </div>
      <div>
        <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--text-heading)', lineHeight: 1.1 }}>{value}</div>
        <div className="text-muted" style={{ fontSize: '0.82rem' }}>{label}</div>
        {sub && <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '2px' }}>{sub}</div>}
      </div>
    </div>
  );

  const podBadge = (phase) => {
    const map = {
      Running: 'badge-success',
      Succeeded: 'badge-info',
      Pending: 'badge-warning',
      Failed: 'badge-danger',
      Unknown: 'badge-warning',
    };
    return (
      <span className={`badge ${map[phase] || 'badge-warning'}`}>
        <span className="status-dot" /> {phase}
      </span>
    );
  };

  return (
    <div className="panel-container" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {header}

      {error && <div className="alert alert-danger">{error}</div>}

      <div className="explorer-seg-tabs" style={{ width: 'fit-content' }}>
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`explorer-seg-tab ${tab === t.id ? 'active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            <t.icon size={16} /> {t.label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <div className="grid-cols-4 stagger">
            <StatCard
              icon={Server}
              label="Ноды кластера"
              value={c.nodes}
              sub={`${(data.nodes || []).filter((n) => n.ready === 'Ready').length} активны (Ready)`}
            />
            <StatCard icon={Package} label="Поды" value={`${c.pods_running}/${c.pods_total}`} sub="запущено / всего" />
            <StatCard icon={Layers} label="Пространства имён" value={c.namespaces} />
            <StatCard icon={Boxes} label="Виртуальные машины" value={c.vms} sub="KubeVirt VMI" />
          </div>

          {data?.vxlan_mesh?.active && (
            <div
              className="glass-card"
              style={{
                padding: '14px 18px',
                borderLeft: '4px solid var(--status-success)',
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
                fontSize: '0.9rem',
              }}
            >
              <CheckCircle2 size={20} style={{ color: 'var(--status-success)', flexShrink: 0 }} />
              <div>
                <strong style={{ color: 'var(--text-heading)' }}>
                  Единая межнодовая L2-сеть ВМ (br-vms VXLAN 172.20.0.0/24) активна
                </strong>
                <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                  Master ({data.vxlan_mesh.master_ip}) прозрачно связан с Worker-узлами ({(data.vxlan_mesh.worker_ips || []).join(', ')}) — домены Caddy, проброс портов и живая миграция работают на любой ноде.
                </div>
              </div>
            </div>
          )}

          <div className="glass-card accent-top">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px', marginBottom: '14px' }}>
              <div>
                <div className="section-title" style={{ marginBottom: '4px' }}>
                  <HardDrive size={18} /> Единый пул дисков, БД и S3 (Longhorn + LiveMigration)
                </div>
                <div style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                  Объединяет диски всех нод кластера, позволяет перемещать работающие ВМ за 0 сек без выключения и хранит БД и S3 в общем пуле.
                </div>
              </div>
              <span className={`badge ${data?.longhorn?.ready ? 'badge-success' : data?.longhorn?.installer?.running ? 'badge-warning' : 'badge-info'}`}>
                {data?.longhorn?.ready
                  ? `Активен (${data.storage_class})`
                  : data?.longhorn?.installer?.running
                  ? 'Установка пула...'
                  : 'Локальный режим (local-path)'}
              </span>
            </div>

            {lhNotice && (
              <div className="alert alert-success" style={{ marginBottom: '12px', fontSize: '0.85rem' }}>
                {lhNotice}
              </div>
            )}

            {data?.longhorn?.installed ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div className="grid-cols-4">
                  <div className="connect-tile">
                    <div className="text-muted" style={{ fontSize: '0.74rem', textTransform: 'uppercase', fontWeight: 700 }}>
                      Общий пул (1 копия · сумма нод)
                    </div>
                    <div style={{ fontWeight: 800, fontSize: '1.08rem', color: 'var(--text-heading)', marginTop: '4px' }}>
                      свободно {data.longhorn.effective_shared_free_gb} из {data.longhorn.effective_shared_total_gb} ГБ
                    </div>
                  </div>
                  <div className="connect-tile">
                    <div className="text-muted" style={{ fontSize: '0.74rem', textTransform: 'uppercase', fontWeight: 700 }}>
                      Зеркало HA (2 копии на 2 ноды)
                    </div>
                    <div style={{ fontWeight: 800, fontSize: '1.08rem', color: 'var(--text-heading)', marginTop: '4px' }}>
                      свободно {data.longhorn.effective_ha_free_gb} из {data.longhorn.effective_ha_total_gb} ГБ
                    </div>
                  </div>
                  <div className="connect-tile">
                    <div className="text-muted" style={{ fontSize: '0.74rem', textTransform: 'uppercase', fontWeight: 700 }}>
                      Живая миграция ВМ (br-vms)
                    </div>
                    <div style={{ fontWeight: 700, color: data.longhorn.bridge_migration_permitted ? 'var(--status-success)' : 'var(--status-warning)', marginTop: '4px' }}>
                      {data.longhorn.bridge_migration_permitted ? 'Готова (0 сек простоя)' : 'Требуется настройка KubeVirt'}
                    </div>
                  </div>
                  <div className="connect-tile">
                    <div className="text-muted" style={{ fontSize: '0.74rem', textTransform: 'uppercase', fontWeight: 700 }}>
                      Кластерный S3 (MinIO)
                    </div>
                    <div style={{ fontWeight: 700, color: data.longhorn.shared_s3?.enabled ? 'var(--status-success)' : 'var(--text-secondary)', marginTop: '4px' }}>
                      {data.longhorn.shared_s3?.enabled
                        ? `В общем пуле (${data.longhorn.shared_s3.size_gb} ГБ · ${data.longhorn.shared_s3.node || 'готовится'})`
                        : 'Локальный Docker-том'}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600 }}>Режим по умолчанию для новых ВМ и БД:</span>
                  {[
                    { id: 'longhorn', label: 'Общий пул (суммарный объём 1x)' },
                    { id: 'longhorn-ha', label: 'Зеркало HA (2 копии на 2 ноды)' },
                    { id: 'local-path', label: 'Локальный диск ноды' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`btn btn-sm ${data.storage_class === opt.id ? 'btn-primary' : 'btn-secondary'}`}
                      disabled={lhBusy}
                      onClick={() => handleSwitchStorageClass(opt.id)}
                    >
                      {data.storage_class === opt.id && <Check size={14} />} {opt.label}
                    </button>
                  ))}
                  {!data.longhorn.shared_s3?.enabled && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={lhBusy || data.longhorn.installer?.running}
                      onClick={handleInstallLonghorn}
                    >
                      Перевести S3 в общий пул
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <CustomSelect
                    style={{ maxWidth: '380px', flex: '1 1 280px' }}
                    value={lhDefaultClass}
                    onChange={(e) => setLhDefaultClass(e.target.value)}
                    options={[
                      {
                        value: 'longhorn',
                        label: 'Общий пул — сложить диски всех нод (1 копия)',
                        sublabel: 'Максимальный суммарный объём + живая миграция (0 сек)',
                      },
                      {
                        value: 'longhorn-ha',
                        label: 'Отказоустойчивый HA — зеркало на 2 ноды (2 копии)',
                        sublabel: 'Автофейловер при отключении питания сервера + живая миграция',
                      },
                    ]}
                  />

                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.85rem', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={lhEnableS3}
                      onChange={(e) => setLhEnableS3(e.target.checked)}
                    />
                    Включить общий кластерный S3 ({lhS3SizeGb} ГБ)
                  </label>

                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={lhBusy || data?.longhorn?.installer?.running}
                    onClick={handleInstallLonghorn}
                  >
                    {data?.longhorn?.installer?.running ? <span className="spinner" /> : <Plus size={14} />} Включить общий пул Longhorn
                  </button>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', padding: '10px 14px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }}>
                  <span style={{ overflowX: 'auto' }}>
                    {`sudo ./scripts/install-longhorn-storage.sh --set-default --default-class ${lhDefaultClass}${lhEnableS3 ? ` --enable-shared-s3 --s3-size-gb ${lhS3SizeGb}` : ''}`}
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => copy(`sudo ./scripts/install-longhorn-storage.sh --set-default --default-class ${lhDefaultClass}${lhEnableS3 ? ` --enable-shared-s3 --s3-size-gb ${lhS3SizeGb}` : ''}`, 'lh-cmd')}
                  >
                    {copied === 'lh-cmd' ? <Check size={14} /> : <Copy size={14} />}
                  </button>
                </div>
              </div>
            )}

            {data?.longhorn?.installer?.log_tail && (data?.longhorn?.installer?.running || data?.longhorn?.installer?.status === 'failed') && (
              <pre style={{ marginTop: '12px', padding: '12px', borderRadius: 'var(--radius-md)', background: '#0f172a', color: '#e2e8f0', fontSize: '0.76rem', maxHeight: '180px', overflowY: 'auto' }}>
                {data.longhorn.installer.log_tail}
              </pre>
            )}
          </div>

          <div className="glass-card accent-top">
            <div className="section-title">
              <ShieldCheck size={18} /> Версии компонентов
            </div>
            <div className="grid-cols-4">
              {[
                ['Kubernetes', data.k8s_version],
                ['KubeVirt', data.kubevirt_version],
                ['CDI (импорт дисков)', data.cdi_version],
                ['Хранилище ВМ / дисков', `${data.storage_class} + ${data.network_storage_class || 'openebs-lvm'}`],
              ].map(([k, v]) => (
                <div key={k} className="connect-tile">
                  <div className="text-muted" style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 600 }}>
                    {k}
                  </div>
                  <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--text-heading)', marginTop: '4px', wordBreak: 'break-all' }}>
                    {v}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="glass-card">
            <div className="section-title">
              <CircleDot size={18} /> Возможности KubeVirt ({(data.feature_gates || []).length})
            </div>
            {(data.feature_gates || []).length ? (
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {data.feature_gates.map((fg) => (
                  <span key={fg} className="badge badge-info" style={{ fontFamily: 'var(--font-mono)' }}>
                    {fg}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-muted">Активна стандартная конфигурация KubeVirt.</p>
            )}
          </div>
        </div>
      )}

      {tab === 'nodes' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {drainSummary && <div className="alert alert-success">{drainSummary}</div>}
          <div className="grid-cols-3 stagger">
            {(data.nodes || []).map((n) => (
              <div key={n.name} className="glass-card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <div className="connect-tile-icon" style={{ width: '40px', height: '40px' }}>
                      <Server size={18} />
                    </div>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '1rem', color: 'var(--text-heading)' }}>{n.name}</div>
                      <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', marginTop: '3px' }}>
                        {n.roles.map((r) => (
                          <span key={r} className="badge badge-info" style={{ fontSize: '0.7rem' }}>
                            {r}
                          </span>
                        ))}
                        {n.kvm_available && (
                          <span className="badge badge-success" style={{ fontSize: '0.7rem' }}>
                            KVM
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <span className={`badge ${n.ready === 'Ready' ? 'badge-success' : 'badge-danger'}`}>
                    <span className="status-dot" /> {n.ready}
                  </span>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '7px', fontSize: '0.85rem' }}>
                  <Row icon={Network} k="Статический IP" v={n.internal_ip} mono />
                  <Row icon={Cpu} k="Ресурсы" v={`${n.cpu} ядер · ${n.memory_gb} ГБ ОЗУ`} />
                  <Row icon={Boxes} k="Запущено ВМ / Подов" v={`${n.vms_running || 0} ВМ · ${n.pods} подов`} />
                  {n.lvm_pool && (
                    <Row
                      icon={HardDrive}
                      k="Пул LVM (vg-aegis)"
                      v={`свободно ${n.lvm_pool.free_gb} из ${n.lvm_pool.total_gb} ГБ`}
                    />
                  )}
                  <Row icon={HardDrive} k="ОС" v={n.os_image} />
                  <Row icon={Terminal} k="Kubelet" v={n.version} mono />
                </div>

                <div
                  style={{
                    marginTop: 'auto',
                    paddingTop: '10px',
                    borderTop: '1px solid var(--border-subtle)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <span className={`badge ${n.schedulable ? 'badge-success' : 'badge-warning'}`}>
                    {n.schedulable ? 'Принимает ВМ' : 'На паузе (Cordon)'}
                  </span>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    {(data.nodes || []).length > 1 && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={drainingNode === n.name || togglingNode === n.name}
                        onClick={() => handleDrainNode(n)}
                        title="Поставить ноду на паузу и автоматически перенести все ВМ и БД на соседние ноды"
                      >
                        {drainingNode === n.name ? 'Эвакуация...' : 'Освободить ноду'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={togglingNode === n.name || drainingNode === n.name}
                      onClick={() => handleToggleNodeSchedule(n)}
                    >
                      {n.schedulable ? 'Пауза ВМ' : 'Разрешить ВМ'}
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'pods' && (
        <div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '14px' }}>
            <button
              className={`btn ${nsFilter === 'all' ? 'btn-primary' : 'btn-secondary'} btn-sm`}
              onClick={() => setNsFilter('all')}
            >
              Все namespaces
            </button>
            {namespaces.map((ns) => (
              <button
                key={ns}
                className={`btn ${nsFilter === ns ? 'btn-primary' : 'btn-secondary'} btn-sm`}
                onClick={() => setNsFilter(ns)}
              >
                {ns}
              </button>
            ))}
          </div>
          <div className="table-responsive">
            <table className="table">
              <thead>
                <tr>
                  <th>Namespace</th>
                  <th>Под</th>
                  <th>Статус</th>
                  <th>Нода</th>
                  <th>Рестарты</th>
                </tr>
              </thead>
              <tbody>
                {pods.map((p, i) => (
                  <tr key={i}>
                    <td>
                      <span className="badge badge-info" style={{ fontSize: '0.72rem' }}>
                        {p.namespace}
                      </span>
                    </td>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem' }}>{p.name}</td>
                    <td>{podBadge(p.phase)}</td>
                    <td style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>{p.node}</td>
                    <td style={{ color: p.restarts > 0 ? 'var(--status-warning)' : 'var(--text-muted)' }}>{p.restarts}</td>
                  </tr>
                ))}
                {pods.length === 0 && (
                  <tr>
                    <td colSpan="5" style={{ textAlign: 'center', padding: '30px', color: 'var(--text-muted)' }}>
                      Подов нет
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'install' && (
        <div className="ext-wizard-card">
          <div className="ext-wizard-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
              <div
                style={{
                  width: '42px',
                  height: '42px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--accent-primary)',
                  color: '#fff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <Server size={20} />
              </div>
              <div>
                <div style={{ fontWeight: 800, fontSize: '1.08rem', color: 'var(--text-heading)' }}>
                  Подключение 2-й вычислительной ноды (Ubuntu 22.04 / 24.04)
                </div>
                <div style={{ fontSize: '0.88rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                  Автоматически фиксирует постоянный IP 2-й ноды, настраивает KVM, пул LVM и единую сеть ВМ с первой нодой
                </div>
              </div>
            </div>
          </div>

          <div className="ext-wizard-body">
            {/* ШАГ 1: ПАРАМЕТРЫ ВТОРОЙ НОДЫ */}
            <div className="ext-step-box">
              <div className="ext-step-header">
                <span className="ext-step-num">1</span>
                <span>Параметры подготовки 2-й ноды</span>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '16px' }}>
                <div>
                  <div style={{ fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '8px' }}>
                    Размер пула подключаемых дисков LVM (vg-aegis):
                  </div>
                  <div className="ext-interval-group" style={{ background: 'var(--bg-surface)' }}>
                    {LVM_PRESETS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`ext-interval-btn ${lvmGb === opt.value && !customDisk.trim() ? 'active' : ''}`}
                        onClick={() => {
                          setLvmGb(opt.value);
                          setCustomDisk('');
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div style={{ marginTop: '8px' }}>
                    <input
                      type="text"
                      className="form-control"
                      style={{ background: 'var(--bg-surface)', fontSize: '0.84rem' }}
                      placeholder="Или отдельный диск (например /dev/sdb)"
                      value={customDisk}
                      onChange={(e) => setCustomDisk(e.target.value)}
                    />
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '8px' }}>
                    IP главной Master-ноды (определён автоматически):
                  </div>
                  <input
                    type="text"
                    className="form-control"
                    style={{ background: 'var(--bg-surface)', fontFamily: 'var(--font-mono)' }}
                    placeholder={join?.master_ip || '10.104.10.20'}
                    value={customMasterIp}
                    onChange={(e) => setCustomMasterIp(e.target.value)}
                  />
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      marginTop: '10px',
                      fontSize: '0.84rem',
                      color: 'var(--text-heading)',
                      cursor: 'pointer',
                      fontWeight: 600,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={lockStaticIp}
                      onChange={(e) => setLockStaticIp(e.target.checked)}
                    />
                    Навсегда закрепить статический IP 2-й ноды (отключить DHCP)
                  </label>
                </div>

                <div>
                  <div style={{ fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '8px' }}>
                    Имя новой ноды в кластере (необязательно):
                  </div>
                  <input
                    type="text"
                    className="form-control"
                    style={{ background: 'var(--bg-surface)' }}
                    placeholder="По умолчанию hostname (например: node-2)"
                    value={customNodeName}
                    onChange={(e) => setCustomNodeName(e.target.value)}
                  />
                </div>
              </div>
            </div>

            {/* ШАГ 2: ГОТОВАЯ КОМАНДА ДЛЯ ЗАПУСКА НА 2-Й НОДЕ */}
            <div className="ext-step-box">
              <div className="ext-step-header">
                <span className="ext-step-num">2</span>
                <span>Выполните эту команду на чистом сервере Ubuntu 22.04 / 24.04 (node-2)</span>
              </div>

              <div className="ext-cmd-row">
                <div className="ext-cmd-code" title={node2OneLiner}>
                  {node2OneLiner}
                </div>

                <button type="button" className="btn btn-primary" onClick={() => copy(node2OneLiner, 'one')}>
                  {copied === 'one' ? (
                    <>
                      <Check size={16} /> Скопировано!
                    </>
                  ) : (
                    <>
                      <Copy size={16} /> Скопировать команду
                    </>
                  )}
                </button>

                {node2ScriptUrl && (
                  <button type="button" className="btn btn-secondary" onClick={handleDownloadNode2Script}>
                    <Download size={16} /> Скачать скрипт
                  </button>
                )}
              </div>

              {!join?.available && (
                <div style={{ fontSize: '0.82rem', color: 'var(--status-warning)' }}>
                  Примечание: токен K3s не удалось прочитать автоматически — при ручном запуске возьмите токен из <code>/var/lib/rancher/k3s/server/node-token</code> на Master-сервере.
                </div>
              )}
            </div>

            {/* ЧТО СКРИПТ ДЕЛАЕТ В ИДЕАЛЬНОМ ПОРЯДКЕ */}
            <div className="ext-benefits-grid">
              <div className="ext-benefit-item">
                <ShieldCheck size={18} style={{ color: 'var(--status-success)', flexShrink: 0, marginTop: '1px' }} />
                <div>
                  <strong style={{ color: 'var(--text-heading)', display: 'block', marginBottom: '2px' }}>
                    1. Постоянный статический IP
                  </strong>
                  Отключает перезапись сети cloud-init, закрепляет IP в Netplan/NetworkManager, сохраняет паспорт адреса и привязывает <code>node-ip</code> K3s.
                </div>
              </div>

              <div className="ext-benefit-item">
                <HardDrive size={18} style={{ color: 'var(--accent-primary)', flexShrink: 0, marginTop: '1px' }} />
                <div>
                  <strong style={{ color: 'var(--text-heading)', display: 'block', marginBottom: '2px' }}>
                    2. KVM, Swap off и пул vg-aegis
                  </strong>
                  Отключает Swap, настраивает <code>/dev/kvm</code> и поднимает thin-пул OpenEBS LVM до старта K3s, чтобы сетевые диски и снимки заработали сразу.
                </div>
              </div>

              <div className="ext-benefit-item">
                <Network size={18} style={{ color: 'var(--status-success)', flexShrink: 0, marginTop: '1px' }} />
                <div>
                  <strong style={{ color: 'var(--text-heading)', display: 'block', marginBottom: '2px' }}>
                    3. Единая L2-сеть ВМ (VXLAN)
                  </strong>
                  Связывает мост <code>br-vms</code> со шлюзом <code>172.20.0.1</code> на Master-ноде — домены Caddy, SSH и проброс портов работают прозрачно на обеих нодах.
                </div>
              </div>

              <div className="ext-benefit-item">
                <Activity size={18} style={{ color: 'var(--accent-primary)', flexShrink: 0, marginTop: '1px' }} />
                <div>
                  <strong style={{ color: 'var(--text-heading)', display: 'block', marginBottom: '2px' }}>
                    4. Общий пул CPU, ОЗУ и дисков
                  </strong>
                  Панель автоматически добавляет ядра, память и диски 2-й ноды в доступную ёмкость при создании ВМ, баз данных и деплое приложений.
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ icon: Icon, k, v, mono }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
      <span className="text-muted" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
        <Icon size={14} /> {k}
      </span>
      <span
        style={{
          fontFamily: mono ? 'var(--font-mono)' : 'inherit',
          color: 'var(--text-primary)',
          fontWeight: 500,
          textAlign: 'right',
          wordBreak: 'break-all',
        }}
      >
        {v}
      </span>
    </div>
  );
}
