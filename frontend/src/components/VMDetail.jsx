import React, { useEffect, useState, useRef } from 'react';
import { X, RefreshCw, Cpu, HardDrive, ShieldAlert, Terminal, Activity, Layers, ListFilter, Play, Square, RotateCw, Monitor, Settings, Trash2, Copy, Check, Eye, EyeOff, AlertTriangle, Key, Shield, Network, Send } from 'lucide-react';
import Portal from './Portal';
import { AreaChart, Area, XAxis, YAxis, ResponsiveContainer, Tooltip as RechartsTooltip } from 'recharts';
import VncConsole from './VncConsole';
import SshTerminal from './SshTerminal';
import SshConnectionGuide from './SshConnectionGuide';
import ProxmoxAccessGuide from './ProxmoxAccessGuide';
import BackupList from './BackupList';
import CustomSelect from './CustomSelect';
import DiskStorageNotice from './DiskStorageNotice';
import OperationProgressBar from './OperationProgressBar';
import { initializeVmSettings, quantityGi, settingsError } from '../utils/vmSettings';
import { keyOnlyAccess, sshIp as pickSshIp, sshTerminalSupported, webTerminalEnabled } from '../utils/sshAccess';

const VMDetail = ({ vmName, onClose, onActionSuccess }) => {
  const [vm, setVm] = useState(null);
  const [sshData, setSshData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sshLoading, setSshLoading] = useState(false);
  const [error, setError] = useState(null);
  const [sshError, setSshError] = useState(null);
  const [startProgress, setStartProgress] = useState(0);
  
  const [cpuCores, setCpuCores] = useState(2);
  const [memoryGb, setMemoryGb] = useState(2);
  const initializedSettingsVm = useRef(null);
  const activeVmName = useRef(vmName);
  const [portsConfig, setPortsConfig] = useState([]);
  const [firewallRules, setFirewallRules] = useState([]);
  const [savingSettings, setSavingSettings] = useState(false);
  const [metricsHistory, setMetricsHistory] = useState([]);
  const [historyRange, setHistoryRange] = useState(1); // Hours
  const [historyLoading, setHistoryLoading] = useState(true);

  const [actionLoading, setActionLoading] = useState(null);
  const [showPassword, setShowPassword] = useState(false);
  const [copiedField, setCopiedField] = useState(null);
  const [sshKeyPath, setSshKeyPath] = useState('~/.ssh/id_ed25519');
  const [sshServerHost, setSshServerHost] = useState(window.location.hostname);

  // Terminal state
  const [command, setCommand] = useState('');
  const [executing, setExecuting] = useState(false);
  const [cwd, setCwd] = useState('~');
  const [terminalHistory, setTerminalHistory] = useState([]);
  const [applyingNat, setApplyingNat] = useState(false);
  const [activeTab, setActiveTab] = useState('overview'); // 'overview', 'vnc', 'backups', 'settings'

  // Migration & Cluster Relocation state
  const [showMigrateModal, setShowMigrateModal] = useState(false);
  const [migrateTab, setMigrateTab] = useState('cluster'); // 'cluster' | 'external'
  const [placementInfo, setPlacementInfo] = useState({ nodes: [], multi_node: false, longhorn: { installed: false } });
  const [selectedClusterNode, setSelectedClusterNode] = useState('');
  const [convertToSharedPool, setConvertToSharedPool] = useState(true);
  const [convertHaMode, setConvertHaMode] = useState(false);
  const [relocateResultMsg, setRelocateResultMsg] = useState('');
  const [externalServers, setExternalServers] = useState([]);
  const [selectedTargetServer, setSelectedTargetServer] = useState('');
  const [migrating, setMigrating] = useState(false);
  const [boundDomains, setBoundDomains] = useState([]);
  const [retryingSslDomain, setRetryingSslDomain] = useState('');

  const fetchPlacementAndMigrationTargets = async () => {
    setRelocateResultMsg('');
    try {
      const pRes = await fetch('/api/vms/placement-options');
      if (pRes.ok) {
        const pData = await pRes.json();
        setPlacementInfo(pData);
        const curNode = vm?.node || '';
        const peer = (pData.nodes || []).find(n => n.ready && n.schedulable && n.name !== curNode)
          || (pData.nodes || []).find(n => n.ready && n.schedulable);
        if (peer) setSelectedClusterNode(peer.name);
        if ((pData.nodes || []).length > 1 || pData.longhorn?.installed) {
          setMigrateTab('cluster');
        }
      }
    } catch (e) {
      console.error(e);
    }
    try {
      const response = await fetch('/api/external-servers');
      if (response.ok) {
        const data = await response.json();
        setExternalServers(data);
        if (data.length > 0) setSelectedTargetServer(data[0].id);
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleRelocateClusterNode = async () => {
    if (!selectedClusterNode) {
      alert('Выберите целевую ноду кластера');
      return;
    }
    setMigrating(true);
    setRelocateResultMsg('');
    try {
      const response = await fetch(`/api/vms/${encodeURIComponent(vmName)}/relocate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_node: selectedClusterNode,
          convert_to_shared: convertToSharedPool,
          ha_mode: convertHaMode,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.detail || 'Не удалось запустить перемещение ВМ');
      }
      setRelocateResultMsg(data.message || 'Перемещение запущено.');
      if (onActionSuccess) onActionSuccess();
      setTimeout(() => {
        setShowMigrateModal(false);
        setRelocateResultMsg('');
      }, 1400);
    } catch (err) {
      alert(`Ошибка: ${err.message}`);
    } finally {
      setMigrating(false);
    }
  };

  const handleMigrate = async () => {
    if (!selectedTargetServer) {
      alert("Выберите сервер назначения");
      return;
    }
    if (!window.confirm("Вы уверены? Виртуальная машина будет перенесена на внешний сервер и удалена из локального кластера. Процесс может занять несколько минут.")) {
      return;
    }
    setMigrating(true);
    try {
      const response = await fetch(`/api/vms/${vmName}/migrate?target_server_id=${selectedTargetServer}`, {
        method: 'POST'
      });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.detail || "Ошибка миграции");
      }
      alert("Миграция успешно завершена! Машина теперь доступна в списке как внешний сервер.");
      setShowMigrateModal(false);
      onClose();
      if (onActionSuccess) onActionSuccess();
    } catch (err) {
      alert(`Ошибка: ${err.message}`);
    } finally {
      setMigrating(false);
    }
  };


  const terminalEndRef = useRef(null);

  const isPrivateIp = (ip) => {
    if (!ip) return false;
    return ip.startsWith('172.') || ip.startsWith('10.') || ip.startsWith('192.168.');
  };

  const handleApplyNat = async () => {
    const ip = getSshIp();
    if (!ip) return;
    setApplyingNat(true);
    const port = vm.ssh_port || 2222;
    const cmd1 = `iptables -t nat -A PREROUTING -p tcp --dport ${port} -j DNAT --to-destination ${ip}:22`;
    const cmd2 = `iptables -A FORWARD -p tcp -d ${ip} --dport 22 -j ACCEPT`;
    try {
      let response = await fetch('/api/infra/execute-command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: cmd1 }) });
      if (!response.ok) throw new Error('Ошибка при пробросе PREROUTING');
      response = await fetch('/api/infra/execute-command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: cmd2 }) });
      if (!response.ok) throw new Error('Ошибка при пробросе FORWARD');
      alert(`Проброс портов на хосте успешно настроен!`);
    } catch (err) {
      alert(`Ошибка настройки проброса портов: ${err.message}`);
    } finally {
      setApplyingNat(false);
    }
  };
  
  const fetchVmDetails = async () => {
    try {
      const response = await fetch(`/api/vms/${vmName}`);
      if (!response.ok) throw new Error('Не удалось получить статус виртуальной машины.');
      const data = await response.json();
      if (activeVmName.current !== vmName) return;
      setVm(data);
      setError(null);

      if (data) initializeVmSettings(initializedSettingsVm, vmName, data, (data) => {
        setCpuCores(data.cpu_cores || 2);
        const currentRam = data.memory_gb || quantityGi(data.memory, 2);
        setMemoryGb(currentRam);
        setPortsConfig(data.ports_config || []);
        setFirewallRules(data.firewall_rules || []);
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const fetchSshDetails = async () => {
    if (!webTerminalEnabled(vm) || vm.status !== 'Running') {
      setSshData(null);
      setSshLoading(false);
      setSshError(null);
      return;
    }
    setSshLoading(true);
    try {
      const response = await fetch(`/api/vms/${vmName}/ssh-details`);
      if (!response.ok) throw new Error('SSH недоступен');
      const data = await response.json();
      setSshData(data);
      setSshError(null);
    } catch (err) {
      setSshError(err.message);
    } finally {
      setSshLoading(false);
    }
  };

  useEffect(() => {
    activeVmName.current = vmName;
    initializedSettingsVm.current = null;
    setSshKeyPath('~/.ssh/id_ed25519');
    setSshServerHost(window.location.hostname);
    fetchVmDetails();
    const interval = setInterval(fetchVmDetails, 4000);
    return () => {
      clearInterval(interval);
      activeVmName.current = null;
    };
  }, [vmName]);

  useEffect(() => {
    if (vm?.status === 'Running') {
      fetchMetricsHistory();
      const interval = setInterval(fetchMetricsHistory, 15000);
      return () => clearInterval(interval);
    }
  }, [vmName, historyRange, vm?.status, vm?.memory_gb]);

  useEffect(() => {
    fetchSshDetails();
    const interval = setInterval(fetchSshDetails, 6000);
    return () => clearInterval(interval);
  }, [vmName, vm?.status, vm?.ssh_access?.web_terminal_enabled]);

  useEffect(() => {
    if (!vm?.id) { setBoundDomains([]); return; }
    const fetchDomains = async () => {
      try {
        const token = localStorage.getItem('aegis_admin_token') || '';
        const res = await fetch('/api/domains', { headers: { 'Authorization': `Bearer ${token}` } });
        if (!res.ok) return;
        const data = await res.json();
        // По vm_id, а не по target_type: приложение маркетплейса — это
        // СРАЗУ ДВЕ записи с одним именем (VMTask и AppDeployment), и в
        // списке целей имя появляется дважды. Выбрав «Приложение»,
        // пользователь получал домен с target_type == 'deployment', и
        // карточка ВМ его не находила, хотя ведёт он именно сюда.
        // vm_id бэкенд считает сам, разворачивая деплой до его ВМ.
        setBoundDomains(data.filter(d => d.vm_id === vm.id));
      } catch (e) { /* не критично — просто не покажем блок */ }
    };
    fetchDomains();
  }, [vm?.id]);

  useEffect(() => {
    let timer;
    if (vm?.status === 'Starting') {
      timer = setInterval(() => {
        setStartProgress(prev => {
          if (prev >= 99) return 99;
          return prev + Math.floor(Math.random() * 8) + 2; // + 2..9% each second
        });
      }, 1000);
    } else {
      setStartProgress(0);
    }
    return () => clearInterval(timer);
  }, [vm?.status]);

  useEffect(() => {
    if (sshData && terminalHistory.length === 0) {
      setTerminalHistory([
        { type: 'info', text: `Welcome to ${sshData.name} SSH session.` },
        { type: 'info', text: `OS: ${sshData.os_name} | Kernel: ${sshData.kernel}` },
        { type: 'info', text: `Type your bash commands below.` },
        { type: 'info', text: '' }
      ]);
    }
  }, [sshData]);

  useEffect(() => {
    if (terminalEndRef.current) {
      terminalEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [terminalHistory]);

  const handleCopy = (text, field) => {
    navigator.clipboard.writeText(text);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 2000);
  };

  const handlePowerAction = async (action) => {
    setActionLoading(action);
    try {
      const response = await fetch(`/api/vms/${vmName}/${action}`, { method: 'POST' });
      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.detail || `Действие ${action} завершилось ошибкой.`);
      }
      await fetchVmDetails();
      if (onActionSuccess) onActionSuccess();
    } catch (err) {
      await fetchVmDetails();
      if (onActionSuccess) onActionSuccess();
      alert(`Ошибка: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  const fetchMetricsHistory = async () => {
    try {
      const response = await fetch(`/api/vms/${vmName}/metrics/history?range_hours=${historyRange}`);
      if (response.ok) {
        const data = await response.json();
        const ramTotalMb = (vm?.memory_gb || 2) * 1024;
        const formatted = data.map(pt => {
          const timeStr = new Date(pt.timestamp * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          const memUsagePct = ramTotalMb > 0 ? Math.round((pt.memory_mb / ramTotalMb) * 100 * 10) / 10 : 0;
          return {
            time: timeStr,
            cpu: pt.cpu,
            memory: memUsagePct,
            rawMemoryMb: pt.memory_mb
          };
        });
        setMetricsHistory(formatted);
      }
    } catch (e) {
      console.error("Error fetching metrics history:", e);
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleSaveSettings = async (e) => {
    if (e) e.preventDefault();
    setSavingSettings(true);
    try {
      const response = await fetch(`/api/vms/${vmName}/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cpu_cores: parseInt(cpuCores),
          memory_gb: parseInt(memoryGb),
          disk_gb: currentDiskGb,
          ports_config: portsConfig,
          firewall_rules: firewallRules
        })
      });
      if (!response.ok) throw new Error(await settingsError(response, 'Не удалось сохранить настройки.'));
      alert('Настройки сохранены. Для применения CPU/RAM полностью остановите ВМ и запустите её снова.');
      fetchVmDetails();
      if (onActionSuccess) onActionSuccess();
    } catch (err) {
      alert(`Ошибка: ${err.message}`);
    } finally {
      setSavingSettings(false);
    }
  };

  const handleAddPortForwardRule = () => {
    const nameInput = document.getElementById('new_port_name');
    const extInput = document.getElementById('new_ext_port');
    const intInput = document.getElementById('new_int_port');
    
    const name = nameInput?.value?.trim() || 'PortForward';
    const ext_port = parseInt(extInput?.value);
    const int_port = parseInt(intInput?.value);
    
    if (!ext_port || !int_port) {
      alert('Пожалуйста, введите корректные порты.');
      return;
    }
    
    // Проверяем дубли
    if (portsConfig.some(p => p.int_port === int_port || p.ext_port === ext_port)) {
      alert('Порт уже используется в других правилах.');
      return;
    }
    
    const newPort = { ext_port, int_port, name };
    setPortsConfig(prev => [...prev, newPort]);
    setFirewallRules(prev => [...prev, { port: int_port, allowed_ips: ["0.0.0.0/0"] }]);
    
    if (nameInput) nameInput.value = '';
    if (extInput) extInput.value = '';
    if (intInput) intInput.value = '';
  };

  const handleDeletePortRule = (int_port) => {
    setPortsConfig(prev => prev.filter(p => p.int_port !== int_port));
    setFirewallRules(prev => prev.filter(r => r.port !== int_port));
  };

  const handleUpdatePortWhitelist = (int_port, value) => {
    const ips = value.split(',').map(ip => ip.trim());
    setFirewallRules(prev => {
      const idx = prev.findIndex(r => r.port === int_port);
      if (idx !== -1) {
        const next = [...prev];
        next[idx] = { port: int_port, allowed_ips: ips };
        return next;
      }
      return [...prev, { port: int_port, allowed_ips: ips }];
    });
  };

  const handleExecuteCommand = async (e) => {
    e.preventDefault();
    const cmdText = command.trim();
    if (!cmdText || executing) return;
    setExecuting(true);
    setCommand('');
    const promptText = `${sshData?.username || 'root'}@${sshData?.host || 'vm'}:${cwd}$ ${cmdText}`;
    setTerminalHistory(prev => [...prev, { type: 'prompt', text: promptText }]);
    try {
      const response = await fetch(`/api/vms/${vmName}/execute`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: cmdText, cwd: cwd })
      });
      if (!response.ok) throw new Error('Ошибка связи с API');
      const resData = await response.json();
      if (resData.cwd) setCwd(resData.cwd);
      setTerminalHistory(prev => {
        const next = [...prev];
        if (resData.stdout) next.push({ type: 'stdout', text: resData.stdout });
        if (resData.stderr) next.push({ type: 'stderr', text: resData.stderr });
        if (!resData.stdout && !resData.stderr && resData.exit_status !== 0) {
          next.push({ type: 'stderr', text: `Exited with status ${resData.exit_status}` });
        }
        return next;
      });
    } catch (err) {
      setTerminalHistory(prev => [...prev, { type: 'stderr', text: `Error: ${err.message}` }]);
    } finally {
      setExecuting(false);
    }
  };

  const getSshIp = () => {
    return pickSshIp(vm);
  };

  const getBridgeIp = () => {
    if (!vm || !vm.ips || vm.ips.length === 0) return null;
    return vm.ips.find(ip => !ip.startsWith('10.244.') && !ip.startsWith('10.42.') && !ip.startsWith('10.0.2.') && !ip.startsWith('127.0.') && !ip.includes(':')) || null;
  };

  if (loading && !vm) {
    return <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '400px' }}><div className="spinner" /></div>;
  }

  if (error && !vm) {
    return (
      <div className="glass-card" style={{ textAlign: 'center', padding: '40px' }}>
        <ShieldAlert size={44} color="var(--status-danger)" />
        <h3 className="section-title" style={{ justifyContent: 'center', marginTop: '16px' }}>Ошибка загрузки ВМ</h3>
        <p className="text-muted">{error}</p>
      </div>
    );
  }

  const sshIp = getSshIp();
  const bridgeIp = getBridgeIp();
  const currentDiskGb = vm.disk_gb || quantityGi(vm.disks?.[0]?.size, 20);
  const backupLocked = Boolean(vm.backup_operation);
  const restoreLocked = vm.backup_operation?.startsWith('restore:');
  const snapshotRestoreLocked = vm.backup_operation?.startsWith('snapshot-restore:');
  const sshGuideProps = {
    vm, serverHost: sshServerHost, onServerHostChange: setSshServerHost,
    keyPath: sshKeyPath, onKeyPathChange: setSshKeyPath,
    onOpenVnc: () => setActiveTab('vnc'), onOpenSettings: () => setActiveTab('settings'),
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      
      {/* HEADER SECTION */}
      <div className="glass-card" style={{ padding: '24px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '20px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '8px' }}>
              <h2 style={{ margin: 0, fontSize: '1.6rem', color: 'var(--text-heading)' }}>{vm.name}</h2>
              <span className={`badge badge-${vm.status === 'Running' ? 'success' : (['starting', 'importing', 'stopping', 'scheduled', 'scheduling', 'pending', 'provisioning'].includes(vm.status?.toLowerCase()) ? 'warning' : 'danger')}`} style={{ padding: '6px 12px', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span className="status-dot"></span>
                {(() => {
                  const norm = vm.status?.toLowerCase();
                  if (norm === 'running') return 'Запущена';
                  if (norm === 'stopped') return 'Остановлена';
                  if (norm === 'starting') return 'Запуск...';
                  if (norm === 'stopping') return 'Выключение...';
                  if (norm === 'scheduled' || norm === 'scheduling') return 'Планирование...';
                  if (norm === 'pending') return 'В очереди...';
                  if (norm === 'provisioning') return 'Создание...';
                  if (norm === 'importing') return 'Импорт...';
                  if (norm === 'error') return 'Ошибка';
                  return vm.status;
                })()}
                {(vm.status === 'Starting' || vm.status === 'Importing') && (
                  <span style={{ marginLeft: '4px', fontWeight: 'bold' }}>
                    {vm.status === 'Importing' ? (vm.import_progress || '0%') : `${startProgress}%`}
                  </span>
                )}
              </span>
            </div>
            <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'center', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><HardDrive size={16}/> {vm.os_type || 'Unknown OS'}</span>
              <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><Network size={16}/> Нода: <strong>{vm.node || 'node-1'}</strong></span>
              {vm.storage_class && (
                <span className={`badge ${vm.live_migratable ? 'badge-success' : 'badge-info'}`} style={{ fontSize: '0.75rem' }}>
                  {vm.storage_class === 'longhorn-ha'
                    ? 'Пул Longhorn HA (2 копии · Live)'
                    : vm.storage_class === 'longhorn'
                    ? 'Общий пул Longhorn (Live)'
                    : `Диск: ${vm.storage_class}`}
                </span>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {vm.status !== 'Running' ? (
              <>
                <button className="btn btn-primary" onClick={() => handlePowerAction('start')}
                        disabled={actionLoading !== null || backupLocked}
                        title={backupLocked ? 'Дождитесь завершения текущей операции с диском' : undefined}>
                  {actionLoading === 'start' ? <span className="spinner"/> : <><Play size={14} /> Start</>}
                </button>
                {vm.status === 'Error' && vm.desired_state === 'Running' && (
                  <button className="btn btn-secondary" onClick={() => handlePowerAction('stop')}
                          disabled={actionLoading !== null || backupLocked}>
                    {actionLoading === 'stop' ? <span className="spinner"/> : <><Square size={14} /> Stop</>}
                  </button>
                )}
              </>
            ) : (
              <>
                <button className="btn btn-secondary" onClick={() => handlePowerAction('stop')}
                        disabled={actionLoading !== null || backupLocked}
                        title={backupLocked ? 'Дождитесь завершения текущей операции с диском' : undefined}>
                  {actionLoading === 'stop' ? <span className="spinner"/> : <><Square size={14} /> Stop</>}
                </button>
                <button className="btn btn-secondary" onClick={() => handlePowerAction('restart')}
                        disabled={actionLoading !== null || backupLocked}
                        title={backupLocked ? 'Дождитесь завершения текущей операции с диском' : undefined}>
                  {actionLoading === 'restart' ? <span className="spinner"/> : <><RotateCw size={14} /> Reboot</>}
                </button>
              </>
            )}
            
            <div style={{ width: '1px', background: 'var(--border-subtle)', margin: '0 8px' }}></div>
            
            <button className={`btn ${activeTab === 'overview' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setActiveTab('overview')}>
              <Activity size={14} /> Обзор
            </button>
            <button className={`btn ${activeTab === 'vnc' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setActiveTab('vnc')} disabled={vm.status !== 'Running'}>
              <Monitor size={14} /> VNC
            </button>
            {sshTerminalSupported(vm) && (
              <button className={`btn ${activeTab === 'terminal' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setActiveTab('terminal')}>
                {keyOnlyAccess(vm) ? <Key size={14} /> : <Terminal size={14} />} Терминал / SSH
              </button>
            )}
            {vm.os_type !== 'windows' && <button className={`btn ${activeTab === 'backups' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setActiveTab('backups')}>
              💾 Бэкапы
            </button>}
            {vm.os_type !== 'windows' && <button className={`btn ${activeTab === 'snapshots' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setActiveTab('snapshots')}>
              📸 Снимки
            </button>}
            <button className={`btn ${activeTab === 'settings' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setActiveTab('settings')}>
              <Settings size={14} /> Настройки
            </button>
            <div style={{ width: '1px', background: 'var(--border-subtle)', margin: '0 8px' }}></div>
            <button className="btn btn-secondary" onClick={() => { setShowMigrateModal(true); fetchPlacementAndMigrationTargets(); }}
                    disabled={backupLocked}
                    title={backupLocked ? 'Миграция недоступна во время операции с диском' : 'Переместить ВМ на другую ноду кластера или внешний сервер'}>
              <Send size={14} /> Перенести
            </button>
          </div>
        </div>
      </div>

      {vm.migration_state?.active && (
        <OperationProgressBar
          active={true}
          progress={vm.migration_state.progress ? parseFloat(String(vm.migration_state.progress).replace('%', '')) || null : null}
          variant="primary"
          label={
            vm.migration_state.mode === 'live'
              ? `Живая миграция ВМ на ноду «${vm.migration_state.target_node || '...'}» без выключения (0 сек простоя)...`
              : `Перенос системного диска ВМ на ноду «${vm.migration_state.target_node || '...'}» (${vm.migration_state.phase || 'копирование'})...`
          }
        />
      )}

      {(actionLoading || savingSettings || ['Importing', 'Starting', 'Stopping', 'Pending', 'Provisioning', 'Scheduled', 'Scheduling'].includes(vm.status)) && (
        <OperationProgressBar
          active={true}
          progress={
            actionLoading || savingSettings
              ? null
              : vm.status === 'Importing'
              ? parseFloat(String(vm.import_progress || '0').replace('%', '')) || 5
              : vm.status === 'Starting'
              ? Math.max(20, startProgress)
              : vm.status === 'Pending'
              ? 18
              : vm.status === 'Provisioning'
              ? 36
              : vm.status === 'Scheduled' || vm.status === 'Scheduling'
              ? 52
              : null
          }
          variant={vm.status === 'Stopping' || actionLoading === 'stop' ? 'warning' : 'primary'}
          label={
            savingSettings
              ? 'Применение новых настроек и ресурсов ВМ...'
              : actionLoading === 'start'
              ? 'Запуск виртуальной машины...'
              : actionLoading === 'stop'
              ? 'Остановка виртуальной машины...'
              : actionLoading === 'restart'
              ? 'Перезагрузка виртуальной машины...'
              : vm.status === 'Importing'
              ? 'Импорт системного образа в хранилище кластера'
              : vm.status === 'Starting'
              ? 'Загрузка гипервизора и старт гостевой ОС'
              : vm.status === 'Stopping'
              ? 'Корректное завершение работы виртуальной машины'
              : 'Подготовка виртуальной машины...'
          }
        />
      )}

      {vm.status === 'Error' && vm.error_message && (
        <div className="alert alert-danger" style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
          <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: '2px' }} />
          <div>
            <strong>Ошибка запуска виртуальной машины:</strong> {vm.error_message}
          </div>
        </div>
      )}

      {backupLocked && (
        <div className="alert alert-info">
          {vm.backup_operation.startsWith('s3-') || vm.backup_operation.startsWith('restore-')
            ? 'Выполняется S3-копирование или восстановление дисков. Дождитесь завершения: исходное состояние питания будет восстановлено автоматически.'
            : snapshotRestoreLocked
            ? `Идёт откат на снимок ${vm.backup_operation.slice('snapshot-restore:'.length)}. Операции с диском заблокированы до завершения; исходное состояние питания будет восстановлено автоматически.`
            : restoreLocked
            ? `Идёт восстановление диска из ${vm.backup_operation.slice('restore:'.length)}. Операции с диском заблокированы до завершения; исходное состояние питания будет восстановлено автоматически.`
            : `Идёт offline-бэкап ${vm.backup_operation}. До его завершения ВМ нельзя запускать; если она была запущена, панель включит её автоматически. Отменить копирование можно на вкладке «Бэкапы».`}
        </div>
      )}

      {activeTab === 'vnc' && (
        <div className="glass-card" style={{ padding: 0, overflow: 'hidden', background: '#000', borderRadius: 'var(--radius-lg)' }}>
          <VncConsole name={vmName} username={vm.credentials?.username} password={vm.credentials?.password} isInline={true} />
        </div>
      )}

      {activeTab === 'terminal' && sshTerminalSupported(vm) && (
        <>
          {webTerminalEnabled(vm) && vm.status === 'Running' && (
            <div className="glass-card" style={{ padding: 0, overflow: 'hidden', background: 'var(--terminal-bg)', borderRadius: 'var(--radius-lg)' }}>
              <SshTerminal name={vmName} />
            </div>
          )}
          <div className="glass-card"><SshConnectionGuide {...sshGuideProps} /></div>
        </>
      )}


      {activeTab === 'backups' && vm.os_type !== 'windows' && (
        <div className="glass-card">
          <BackupList vmName={vmName} vmStatus={vm.status}
                      operationLocked={backupLocked}
                      deletionLocked={restoreLocked || snapshotRestoreLocked}
                      onRestoreStarted={fetchVmDetails} />
        </div>
      )}

      {activeTab === 'snapshots' && vm.os_type !== 'windows' && (
        <div className="glass-card">
          {/* onVmChanged: откат гасит ВМ, и карточка выше должна
              перестать показывать её запущенной. */}
          <VMSnapshotsList vmName={vmName} vmStatus={vm.status}
                           operationLocked={backupLocked}
                           onVmChanged={fetchVmDetails} />
        </div>
      )}


      {showMigrateModal && (
        <Portal>
            <div className="modal-overlay" onClick={() => setShowMigrateModal(false)}>
              <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '560px' }}>
                <div className="modal-header">
                  <h2>Перемещение ВМ «{vm.name}»</h2>
                  <button className="btn-icon" onClick={() => setShowMigrateModal(false)}><X size={20} /></button>
                </div>
                <div style={{ padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  <div className="explorer-seg-tabs" style={{ width: '100%' }}>
                    <button
                      type="button"
                      className={`explorer-seg-tab ${migrateTab === 'cluster' ? 'active' : ''}`}
                      style={{ flex: 1, justifyContent: 'center' }}
                      onClick={() => setMigrateTab('cluster')}
                    >
                      <Layers size={16} /> Между нодами кластера
                    </button>
                    <button
                      type="button"
                      className={`explorer-seg-tab ${migrateTab === 'external' ? 'active' : ''}`}
                      style={{ flex: 1, justifyContent: 'center' }}
                      onClick={() => setMigrateTab('external')}
                    >
                      <Send size={16} /> Внешний SSH-сервер
                    </button>
                  </div>

                  {migrateTab === 'cluster' ? (
                    <>
                      <div
                        style={{
                          padding: '14px 16px',
                          borderRadius: 'var(--radius-md)',
                          background: vm.live_migratable ? 'rgba(16, 185, 129, 0.1)' : 'var(--bg-surface)',
                          border: `1px solid ${vm.live_migratable ? 'rgba(16, 185, 129, 0.35)' : 'var(--border-subtle)'}`,
                          fontSize: '0.86rem',
                          lineHeight: 1.5,
                        }}
                      >
                        {vm.live_migratable && vm.status === 'Running' ? (
                          <div>
                            <strong style={{ color: 'var(--status-success)' }}>⚡ Доступна живая миграция (0 сек простоя)</strong>
                            <div style={{ color: 'var(--text-secondary)', marginTop: '4px' }}>
                              Диск ВМ находится в общем пуле ({vm.storage_class}). Оперативная память и активные соединения переедут на выбранную ноду на лету, IP-адрес и домены сохранятся.
                            </div>
                          </div>
                        ) : vm.live_migratable ? (
                          <div>
                            <strong style={{ color: 'var(--status-success)' }}>✓ Мгновенное переключение ноды в общем пуле</strong>
                            <div style={{ color: 'var(--text-secondary)', marginTop: '4px' }}>
                              ВМ выключена, а её диск уже в общем пуле ({vm.storage_class}). Смена ноды произойдёт мгновенно без копирования данных.
                            </div>
                          </div>
                        ) : (
                          <div>
                            <strong style={{ color: 'var(--text-heading)' }}>Безопасный перенос вместе с системным диском</strong>
                            <div style={{ color: 'var(--text-secondary)', marginTop: '4px' }}>
                              Сейчас диск размещён локально ({vm.storage_class || 'local-path'} на {vm.node || 'текущей ноде'}). Панель аккуратно скопирует том через CDI, сохранит тот же IP, порты и домены и запустит ВМ на целевой ноде.
                            </div>
                          </div>
                        )}
                      </div>

                      {(placementInfo.nodes || []).length === 0 ? (
                        <div className="text-muted" style={{ fontSize: '0.86rem' }}>Загрузка списка нод кластера...</div>
                      ) : (
                        <div className="input-group" style={{ marginBottom: 0 }}>
                          <label className="input-label">Целевая нода кластера K3s (сейчас: {vm.node || 'не указана'})</label>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                            {(placementInfo.nodes || []).map((n) => {
                              const isCurrent = n.name === vm.node;
                              const canConvertInPlace = isCurrent && !vm.live_migratable && placementInfo.longhorn?.installed && convertToSharedPool;
                              const disabled = !n.ready || !n.schedulable || (isCurrent && !canConvertInPlace);
                              const active = selectedClusterNode === n.name;
                              return (
                                <button
                                  key={n.name}
                                  type="button"
                                  disabled={disabled || migrating}
                                  onClick={() => setSelectedClusterNode(n.name)}
                                  style={{
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    padding: '12px 14px',
                                    borderRadius: 'var(--radius-md)',
                                    border: active ? '1.5px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                                    background: active ? 'var(--accent-light)' : 'var(--bg-surface)',
                                    cursor: disabled ? 'not-allowed' : 'pointer',
                                    opacity: disabled ? 0.55 : 1,
                                    textAlign: 'left',
                                  }}
                                >
                                  <div>
                                    <div style={{ fontWeight: 700, color: 'var(--text-heading)', fontSize: '0.92rem' }}>
                                      {n.name} {isCurrent ? '(текущая нода)' : ''}
                                    </div>
                                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
                                      IP {n.internal_ip} · {n.cpu} CPU
                                    </div>
                                  </div>
                                  <span className={`badge ${n.ready && n.schedulable ? 'badge-success' : 'badge-warning'}`}>
                                    {!n.ready ? 'NotReady' : !n.schedulable ? 'На паузе' : isCurrent && canConvertInPlace ? 'Конвертация в пул' : 'Готова'}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                          {(placementInfo.nodes || []).length <= 1 && !placementInfo.longhorn?.installed && (
                            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '8px' }}>
                              В кластере сейчас одна нода. Подключите вторую ноду или включите пул Longhorn во вкладке «Kubernetes».
                            </div>
                          )}
                        </div>
                      )}

                      {!vm.live_migratable && placementInfo.longhorn?.installed && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '12px 14px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}>
                          <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontSize: '0.86rem', fontWeight: 600 }}>
                            <input
                              type="checkbox"
                              checked={convertToSharedPool}
                              onChange={(e) => setConvertToSharedPool(e.target.checked)}
                            />
                            Перевести диск в общий пул Longhorn (дальнейшие миграции — за 0 сек без выключения)
                          </label>
                          {convertToSharedPool && (
                            <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontSize: '0.82rem', color: 'var(--text-secondary)', marginLeft: '24px' }}>
                              <input
                                type="checkbox"
                                checked={convertHaMode}
                                onChange={(e) => setConvertHaMode(e.target.checked)}
                              />
                              Включить отказоустойчивое зеркало HA (2 копии диска на обеих нодах)
                            </label>
                          )}
                        </div>
                      )}

                      {relocateResultMsg && (
                        <div className="alert alert-success" style={{ margin: 0, fontSize: '0.85rem' }}>
                          {relocateResultMsg}
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div style={{ background: 'var(--status-warning-bg)', color: 'var(--status-warning)', padding: '16px', borderRadius: 'var(--radius-md)', fontSize: '0.9rem' }}>
                        <AlertTriangle size={18} style={{ marginBottom: '8px' }} />
                        <p style={{ margin: 0 }}>ВМ будет выключена, а её диск отправлен по SSH на выбранный внешний сервер. После миграции она продолжит работу там, а локальная копия будет удалена.</p>
                      </div>

                      <div className="input-group">
                        <label className="input-label">Выберите внешний сервер (Target)</label>
                        <CustomSelect
                          value={selectedTargetServer}
                          onChange={e => setSelectedTargetServer(e.target.value)}
                          disabled={migrating}
                          placeholder="Выберите внешний сервер"
                          options={externalServers.map(s => ({
                            value: s.id,
                            label: `${s.name} (${s.ip})`
                          }))}
                        />
                      </div>
                    </>
                  )}
                </div>
                <div className="modal-actions">
                  <button className="btn btn-secondary" onClick={() => setShowMigrateModal(false)} disabled={migrating}>Отмена</button>
                  {migrateTab === 'cluster' ? (
                    <button
                      className="btn btn-primary"
                      onClick={handleRelocateClusterNode}
                      disabled={migrating || backupLocked || !selectedClusterNode || (selectedClusterNode === vm.node && (vm.live_migratable || !placementInfo.longhorn?.installed || !convertToSharedPool))}
                    >
                      {migrating ? <span className="spinner" /> : <><Send size={16} /> {vm.live_migratable && vm.status === 'Running' ? 'Мигрировать на лету' : 'Переместить ВМ'}</>}
                    </button>
                  ) : (
                    <button className="btn btn-primary" onClick={handleMigrate} disabled={migrating || backupLocked || externalServers.length === 0}>
                      {migrating ? <span className="spinner" /> : <><Send size={16} /> Начать миграцию</>}
                    </button>
                  )}
                </div>
              </div>
            </div>
        </Portal>
      )}

      {activeTab === 'overview' && (
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '24px' }}>
        
        {/* LEFT COLUMN */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          
          {/* Details & Connectivity */}
          <div className="glass-card" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <h3 className="section-title" style={{ margin: 0 }}><Key size={18}/> Реквизиты подключения</h3>
            
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
              <tbody>
                <tr style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                  <td style={{ padding: '12px 0', color: 'var(--text-secondary)' }}>Локальный IP (Bridge)</td>
                  <td style={{ padding: '12px 0', textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                    {(() => {
                      if (bridgeIp) return bridgeIp;
                      const hasAgent = vm.ips && vm.ips.some(ip => ip.startsWith('10.0.2.'));
                      if (['windows', 'proxmox', 'custom'].includes(vm.os_type)) {
                        return hasAgent ? 'N/A' : <span style={{fontSize:'0.75rem', color:'var(--text-muted)'}}>Ожидание QEMU Guest Agent</span>;
                      }
                      return 'N/A';
                    })()}
                  </td>
                </tr>
                {!['windows', 'proxmox', 'custom'].includes(vm.os_type) && (
                  <tr style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                    <td style={{ padding: '12px 0', color: 'var(--text-secondary)' }}>Pod IP (Internal)</td>
                    <td style={{ padding: '12px 0', textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{sshIp || 'N/A'}</td>
                  </tr>
                )}
                {!['windows', 'proxmox', 'custom'].includes(vm.os_type) && (
                  <>
                    <tr style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                      <td style={{ padding: '12px 0', color: 'var(--text-secondary)' }}>Пользователь</td>
                      <td style={{ padding: '12px 0', textAlign: 'right', fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                        {vm.credentials?.username || 'root'}
                      </td>
                    </tr>
                    <tr style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                      <td style={{ padding: '12px 0', color: 'var(--text-secondary)' }}>{keyOnlyAccess(vm) ? 'Пароль консоли VNC (не SSH)' : 'Пароль'}</td>
                      <td style={{ padding: '12px 0', textAlign: 'right', display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '8px' }}>
                        <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{showPassword ? (vm.credentials?.password || 'N/A') : '••••••••'}</span>
                        <button className="btn-icon-only" onClick={() => setShowPassword(!showPassword)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0 }} title={showPassword ? 'Скрыть пароль' : 'Показать пароль'}>
                          {showPassword ? <EyeOff size={14} color="var(--text-muted)" /> : <Eye size={14} color="var(--text-muted)" />}
                        </button>
                        {showPassword && vm.credentials?.password && (
                          <button className="btn-icon-only" onClick={() => handleCopy(vm.credentials.password, 'tablePass')} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0 }} title="Копировать пароль">
                            {copiedField === 'tablePass' ? <Check size={14} color="var(--status-success)" /> : <Copy size={14} color="var(--text-muted)" />}
                          </button>
                        )}
                      </td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>

            {/* Команды */}
            {/* RDP Commands */}
            {(vm.os_type === 'windows' || (vm.os_type === 'custom' && portsConfig.some(p => p.int_port === 3389))) && (
              <>
                <div style={{ marginTop: '8px' }}>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '8px' }}>Адрес локального RDP (внутри сети):</div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input type="text" readOnly className="form-control" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem' }} value={sshIp ? `${sshIp}:3389` : 'Ожидание сети...'} />
                    <button className="btn btn-secondary btn-icon" onClick={() => handleCopy(sshIp ? `${sshIp}:3389` : '', 'localRdp')} disabled={!sshIp}>
                      {copiedField === 'localRdp' ? <Check size={14} color="var(--status-success)" /> : <Copy size={14} />}
                    </button>
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '8px' }}>Адрес внешнего RDP (для подключения извне):</div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input type="text" readOnly className="form-control" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem' }} value={vm.rdp_port ? `${window.location.hostname}:${vm.rdp_port}` : 'Ожидание порта...'} />
                    <button className="btn btn-secondary btn-icon" onClick={() => handleCopy(vm.rdp_port ? `${window.location.hostname}:${vm.rdp_port}` : '', 'extRdp')} disabled={!vm.rdp_port}>
                      {copiedField === 'extRdp' ? <Check size={14} color="var(--status-success)" /> : <Copy size={14} />}
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* SSH Commands */}
            {sshTerminalSupported(vm) && !portsConfig.some(p => p.int_port === 3389) && (
              <SshConnectionGuide {...sshGuideProps} compact />
            )}

            {/* Proxmox Web UI Link */}
            <ProxmoxAccessGuide vm={vm} serverHost={window.location.hostname} onCopy={handleCopy} copiedField={copiedField} />

            {/* Ссылки на сайт по HTTP и HTTPS.
                Показываем ВСЕГДА: приложение может подниматься долго
                (Nextcloud тянет образы 5–10 минут), и прятать на это время
                адрес нельзя — его не увидеть и не скопировать. Пробник с
                бэкенда идёт подписью «отвечает / пока не отвечает», а не
                условием показа. */}
            {vm.http_port && vm.os_type !== 'proxmox' && (
              <div style={{ marginTop: '8px' }}>
                {/* Сервис шаблона на своём порту — ПЕРВЫМ и отдельным блоком.
                    У Grafana (3000) и Portainer (9000) на 80 и 443 не слушает
                    никто, поэтому обе ссылки ниже честно писали «пока не
                    отвечает», а единственный рабочий адрес не показывался
                    вообще нигде — выглядело это как «шаблон не работает». */}
                {vm.app_port && (
                  <div style={{ marginBottom: '14px' }}>
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '8px' }}>
                      Веб-интерфейс приложения (порт {vm.app_int_port} внутри ВМ):
                    </div>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <input type="text" readOnly className="form-control" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem' }} value={`http://${window.location.hostname}:${vm.app_port}`} />
                      <button className="btn btn-secondary btn-icon" onClick={() => handleCopy(`http://${window.location.hostname}:${vm.app_port}`, 'extApp')}>
                        {copiedField === 'extApp' ? <Check size={14} color="var(--status-success)" /> : <Copy size={14} />}
                      </button>
                    </div>
                    {vm.app_available !== undefined && (
                      <div style={{ fontSize: '0.72rem', marginTop: '4px', color: vm.app_available ? 'var(--status-success)' : 'var(--text-secondary)' }}>
                        {vm.app_available ? '● отвечает' : '○ пока не отвечает — приложение ещё разворачивается'}
                      </div>
                    )}
                  </div>
                )}
                <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '8px' }}>Доступ к веб-серверу (HTTP/HTTPS):</div>
                {[
                  { proto: 'http', port: vm.http_port, up: vm.http_available, field: 'extHttp' },
                  { proto: 'https', port: vm.https_port, up: vm.https_available, field: 'extHttps' },
                ].map(({ proto, port, up, field }) => {
                  const url = `${proto}://${window.location.hostname}:${port}`;
                  return (
                    <div key={proto} style={{ marginBottom: '8px' }}>
                      <div style={{ display: 'flex', gap: '8px' }}>
                        <input type="text" readOnly className="form-control" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem' }} value={url} />
                        <button className="btn btn-secondary btn-icon" onClick={() => handleCopy(url, field)}>
                          {copiedField === field ? <Check size={14} color="var(--status-success)" /> : <Copy size={14} />}
                        </button>
                      </div>
                      {up !== undefined && (
                        <div style={{ fontSize: '0.72rem', marginTop: '4px', color: up ? 'var(--status-success)' : 'var(--text-secondary)' }}>
                          {up ? '● отвечает' : '○ пока не отвечает — сайт ещё поднимается или не настроен'}
                        </div>
                      )}
                    </div>
                  );
                })}
                {vm.http_available && !vm.https_available && (
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '6px' }}>
                    HTTPS внутри ВМ обычно не настроен. Чтобы сайт открывался по https с настоящим
                    сертификатом, привяжите домен в разделе «Домены» — сертификат выпустится сам.
                  </div>
                )}
              </div>
            )}
            {/* Привязанный домен — ОТДЕЛЬНЫМ блоком, а не внутри секции
                «Доступ к веб-серверу». Раньше он был вложен в условие
                {vm.http_port && ...}: у ВМ без проброса на порт 80 домен не
                показывался вовсе, хотя к этому пробросу он отношения не
                имеет. */}
              <div style={{ marginTop: '10px' }}>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '8px' }}>Домен:</div>
                {boundDomains.length > 0 ? boundDomains.map(d => {
                  const dnsReady = d.dns_ok && d.ownership_ok;
                  const sslReady = dnsReady && d.ssl_ok;
                  const sslErr = dnsReady && d.ssl_status === 'error';
                  const field = `domain${d.id}`;
                  return (
                    <div key={d.id} style={{ marginBottom: '8px' }}>
                      <div style={{ display: 'flex', gap: '8px' }}>
                        <input type="text" readOnly className="form-control" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem' }} value={d.url} />
                        <button className="btn btn-secondary btn-icon" onClick={() => handleCopy(d.url, field)}>
                          {copiedField === field ? <Check size={14} color="var(--status-success)" /> : <Copy size={14} />}
                        </button>
                      </div>
                      <div
                        style={{
                          fontSize: '0.72rem',
                          marginTop: '4px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '8px',
                          flexWrap: 'wrap',
                          color: sslReady ? 'var(--status-success)' : (sslErr ? 'var(--status-danger)' : (dnsReady ? '#60a5fa' : 'var(--text-secondary)')),
                        }}
                        title={d.ssl_error || d.last_error || ''}
                      >
                        <span>
                          {sslReady
                            ? '● SSL активен · сайт доступен по HTTPS'
                            : sslErr
                              ? `✕ ${d.ssl_error || 'Ошибка выпуска SSL-сертификата'}`
                              : dnsReady
                                ? '◐ DNS подтверждён · выпускается SSL-сертификат Let\'s Encrypt (2–3 мин)...'
                                : '○ ожидает подтверждения DNS'}
                        </span>
                        {sslErr && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ padding: '2px 8px', fontSize: '0.7rem' }}
                            disabled={retryingSslDomain === d.domain}
                            onClick={async () => {
                              setRetryingSslDomain(d.domain);
                              try {
                                const tok = localStorage.getItem('aegis_admin_token') || '';
                                const r = await fetch('/api/domains/retry-ssl', {
                                  method: 'POST',
                                  headers: { 'Authorization': `Bearer ${tok}`, 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ domain: d.domain, domain_id: d.id }),
                                });
                                const rj = await r.json();
                                if (!r.ok) throw new Error(rj.detail || 'Ошибка перезапуска SSL');
                                if (rj.ssl_status === 'error') alert(rj.ssl_detail);
                                const dres = await fetch('/api/domains', { headers: { 'Authorization': `Bearer ${tok}` } });
                                if (dres.ok) {
                                  const allDoms = await dres.json();
                                  setBoundDomains(allDoms.filter(x => x.vm_id === vm.id));
                                }
                              } catch (err) {
                                alert(`Ошибка: ${err.message}`);
                              } finally {
                                setRetryingSslDomain('');
                              }
                            }}
                          >
                            <RefreshCw size={12} /> {retryingSslDomain === d.domain ? 'Перезапуск...' : 'Перезапустить'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                }) : (
                  <div>
                    <input type="text" readOnly disabled className="form-control" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem' }} value="Домен не привязан" />
                    <div style={{ fontSize: '0.72rem', marginTop: '4px', color: 'var(--text-secondary)' }}>
                      ○ ожидание — привяжите домен в разделе «Домены»
                    </div>
                  </div>
                )}
              </div>
          </div>
        </div>

        {/* RIGHT COLUMN */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          
          {/* Detailed Storage Stats & Limits */}
          <div className="glass-card" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <h3 className="section-title" style={{ margin: 0 }}><HardDrive size={18}/> Производительность диска и Лимиты</h3>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
              <tbody>
                <tr style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                  <td style={{ padding: '12px 0', color: 'var(--text-secondary)' }}>Скорость чтения (текущая)</td>
                  <td style={{ padding: '12px 0', textAlign: 'right', fontWeight: 600 }}>
                    {vm.disk_read_speed_kbps > 1024 ? `${(vm.disk_read_speed_kbps / 1024).toFixed(2)} МБ/с` : `${vm.disk_read_speed_kbps || 0} КБ/с`}
                  </td>
                </tr>
                <tr style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                  <td style={{ padding: '12px 0', color: 'var(--text-secondary)' }}>Скорость записи (текущая)</td>
                  <td style={{ padding: '12px 0', textAlign: 'right', fontWeight: 600 }}>
                    {vm.disk_write_speed_kbps > 1024 ? `${(vm.disk_write_speed_kbps / 1024).toFixed(2)} МБ/с` : `${vm.disk_write_speed_kbps || 0} КБ/с`}
                  </td>
                </tr>
                <tr style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                  <td style={{ padding: '12px 0', color: 'var(--text-secondary)' }}>IOPS чтения / записи (текущий)</td>
                  <td style={{ padding: '12px 0', textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                    {vm.disk_read_iops_realtime || 0} / {vm.disk_write_iops_realtime || 0}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Real-time and Historical Metrics */}
          <div className="glass-card" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 className="section-title" style={{ margin: 0 }}><Activity size={18}/> График истории нагрузки (Prometheus)</h3>
              <div style={{ display: 'flex', gap: '6px' }}>
                {[1, 3, 6, 12, 24].map(h => (
                  <button 
                    key={h} 
                    className={`btn ${historyRange === h ? 'btn-primary' : 'btn-secondary'}`} 
                    style={{ padding: '2px 8px', fontSize: '0.75rem', minWidth: '32px' }} 
                    onClick={() => setHistoryRange(h)}
                  >
                    {h}ч
                  </button>
                ))}
              </div>
            </div>
            
            {vm.status !== 'Running' ? (
              <div style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)' }}>ВМ выключена</div>
            ) : historyLoading ? (
              <div style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)' }}>
                <span className="spinner" style={{ marginBottom: '12px' }}/> <br/> 
                Загрузка истории метрик из Prometheus...
              </div>
            ) : metricsHistory.length === 0 ? (
              <div style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)' }}>
                Нет исторических данных за выбранный период (ВМ была запущена недавно)
              </div>
            ) : (
              <div style={{ height: '220px', width: '100%' }}>
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={metricsHistory} margin={{ top: 5, right: 0, left: -20, bottom: 0 }}>
                    <defs>
                      <linearGradient id="colorCpu" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="var(--accent-primary)" stopOpacity={0.3}/>
                        <stop offset="95%" stopColor="var(--accent-primary)" stopOpacity={0}/>
                      </linearGradient>
                      <linearGradient id="colorMem" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="var(--status-success)" stopOpacity={0.3}/>
                        <stop offset="95%" stopColor="var(--status-success)" stopOpacity={0}/>
                      </linearGradient>
                    </defs>
                    <XAxis dataKey="time" style={{ fontSize: '9px', fill: 'var(--text-muted)' }} />
                    <YAxis domain={[0, 100]} tickLine={false} axisLine={false} style={{ fontSize: '10px', fill: 'var(--text-muted)' }} />
                    <RechartsTooltip 
                      contentStyle={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)', boxShadow: 'var(--shadow-lg)' }}
                      labelStyle={{ color: 'var(--text-secondary)', marginBottom: '4px', fontSize: '0.8rem' }}
                      itemStyle={{ fontSize: '0.85rem', fontWeight: 500 }}
                    />
                    <Area type="monotone" dataKey="cpu" name="CPU Нагрузка %" stroke="var(--accent-primary)" fillOpacity={1} fill="url(#colorCpu)" strokeWidth={2} />
                    <Area type="monotone" dataKey="memory" name="ОЗУ Загрузка %" stroke="var(--status-success)" fillOpacity={1} fill="url(#colorMem)" strokeWidth={2} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

        </div>
      </div>
      )}

      {activeTab === 'settings' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '24px' }}>
          {/* Left Panel: CPU/RAM and system disk information */}
          <div className="glass-card" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            <h3 className="section-title" style={{ margin: 0 }}><Settings size={18}/> Выделение ресурсов</h3>
            
            <form onSubmit={handleSaveSettings} style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px', fontSize: '0.85rem' }}>
                  <span className="text-muted">CPU Cores</span>
                  <span style={{ fontWeight: 600 }}>{cpuCores} vCPUs</span>
                </div>
                <input type="range" min="1" max="16" value={cpuCores} onChange={(e) => setCpuCores(parseInt(e.target.value))} style={{ width: '100%' }} disabled={savingSettings} />
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px', fontSize: '0.85rem' }}>
                  <span className="text-muted">Memory (RAM)</span>
                  <span style={{ fontWeight: 600 }}>{memoryGb} GB</span>
                </div>
                <input type="range" min="1" max="64" value={memoryGb} onChange={(e) => setMemoryGb(parseInt(e.target.value))} style={{ width: '100%' }} disabled={savingSettings} />
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px', fontSize: '0.85rem' }}>
                  <span className="text-muted">Системный диск</span>
                  <span style={{ fontWeight: 600 }}>{currentDiskGb} GB</span>
                </div>
                <DiskStorageNotice />
              </div>

              <button type="submit" className="btn btn-primary" disabled={savingSettings || backupLocked}>
                {savingSettings ? <span className="spinner" /> : 'Сохранить настройки ресурсов'}
              </button>
            </form>
          </div>

          {/* Right Panel: Port forwarding and Firewall */}
          <div className="glass-card" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            <h3 className="section-title" style={{ margin: 0 }}><Shield size={18}/> Проброс портов и Белый список IP</h3>
            
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-end', background: 'var(--card-bg-subtle)', padding: '12px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)' }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>Название</label>
                  <input type="text" id="new_port_name" className="form-control" placeholder="Например, Web API" style={{ fontSize: '0.8rem' }} />
                </div>
                <div style={{ width: '90px' }}>
                  <label style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>Внешний</label>
                  <input type="number" id="new_ext_port" className="form-control" placeholder="30000" style={{ fontSize: '0.8rem' }} />
                </div>
                <div style={{ width: '90px' }}>
                  <label style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>Внутренний</label>
                  <input type="number" id="new_int_port" className="form-control" placeholder="80" style={{ fontSize: '0.8rem' }} />
                </div>
                <div>
                  <button className="btn btn-primary" onClick={handleAddPortForwardRule} style={{ fontSize: '0.8rem', padding: '10px 14px' }}>Добавить</button>
                </div>
              </div>

              <div style={{ overflowY: 'auto', maxHeight: '300px' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                      <th style={{ padding: '8px 0', color: 'var(--text-secondary)', fontWeight: 500 }}>Название</th>
                      <th style={{ padding: '8px 0', color: 'var(--text-secondary)', fontWeight: 500 }}>Внешний &rarr; Внутр.</th>
                      <th style={{ padding: '8px 0', color: 'var(--text-secondary)', fontWeight: 500 }}>Разрешенные IP (Белый список)</th>
                      <th style={{ padding: '8px 0', textAlign: 'right' }}>Действие</th>
                    </tr>
                  </thead>
                  <tbody>
                    {portsConfig.length === 0 ? (
                      <tr>
                        <td colSpan="4" style={{ padding: '24px 0', textAlign: 'center', color: 'var(--text-muted)' }}>
                          Кастомные порты не настроены. Используются стандартные порты (SSH, HTTP, HTTPS).
                        </td>
                      </tr>
                    ) : (
                      portsConfig.map((p, idx) => {
                        const rule = firewallRules.find(r => r.port === p.int_port) || { allowed_ips: [] };
                        return (
                          <tr key={idx} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                            <td style={{ padding: '12px 0', fontWeight: 500 }}>{p.name}</td>
                            <td style={{ padding: '12px 0', fontFamily: 'var(--font-mono)' }}>{p.ext_port} → {p.int_port}</td>
                            <td style={{ padding: '12px 0' }}>
                              <input 
                                type="text" 
                                className="form-control" 
                                style={{ fontSize: '0.8rem', padding: '4px 8px', width: '90%' }} 
                                value={rule.allowed_ips.join(', ')} 
                                placeholder="0.0.0.0/0 (доступно всем)"
                                onChange={(e) => handleUpdatePortWhitelist(p.int_port, e.target.value)} 
                              />
                            </td>
                            <td style={{ padding: '12px 0', textAlign: 'right' }}>
                              <button className="btn btn-secondary" style={{ padding: '4px 8px', color: 'var(--status-danger)' }} onClick={() => handleDeletePortRule(p.int_port)}>Удалить</button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              <button className="btn btn-primary" onClick={handleSaveSettings} disabled={savingSettings || backupLocked} style={{ marginTop: '10px' }}>
                {savingSettings ? <span className="spinner" /> : 'Применить правила проброса и фаервола'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

function VMSnapshotsList({ vmName, vmStatus, onVmChanged, operationLocked = false }) {
    const [snapshots, setSnapshots] = useState([]);
    const [restoring, setRestoring] = useState(null);
    /* null = ещё не спросили. Пока не знаем — не мешаем: запрет должен
       появляться по факту, а не по умолчанию. */
    const [support, setSupport] = useState(null);
    const [loading, setLoading] = useState(true);
    const [listError, setListError] = useState('');
    const [snapName, setSnapName] = useState('');
    const [creating, setCreating] = useState(false);
    const terminalPollDeadlines = useRef(new Map());

    // phase=Succeeded означает, что операция снимка завершилась,
    // но не что из него всё ещё можно восстановить. KubeVirt специально
    // отдаёт readyToUse: он становится false, например, если базовый
    // VolumeSnapshot исчез. Кнопка и бэкенд должны смотреть на одно условие.
    const snapshotReady = (snapshot) => (
        snapshot.phase === 'Succeeded'
        && snapshot.ready_to_use === true
        && snapshot.has_disk !== false
    );

    const getHeaders = () => {
        const token = localStorage.getItem('aegis_admin_token') || '';
        return {
            headers: { 'Authorization': `Bearer ${token}` }
        };
    };

    const fetchSnapshots = async ({ silent = false } = {}) => {
        if (!silent) setLoading(true);
        try {
            const res = await fetch(`/api/snapshots/${vmName}`, {
                ...getHeaders(),
                cache: 'no-store'
            });
            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                throw new Error(body.detail || `API вернул ${res.status}`);
            }
            const data = await res.json();
            const finalizingNames = new Set(data.filter(s => (
                s.phase === 'Succeeded'
                && s.ready_to_use !== true
                && s.has_disk !== false
            )).map(s => s.name));
            const now = Date.now();
            finalizingNames.forEach(name => {
                if (!terminalPollDeadlines.current.has(name)) {
                    // KubeVirt иногда выставляет Succeeded раньше readyToUse.
                    // Даём контроллерам две минуты, но не опрашиваем заведомо
                    // повреждённый terminal snapshot бесконечно.
                    terminalPollDeadlines.current.set(name, now + 120000);
                }
            });
            [...terminalPollDeadlines.current.keys()].forEach(name => {
                if (!finalizingNames.has(name)) terminalPollDeadlines.current.delete(name);
            });
            setSnapshots(data);
            setListError('');
        } catch (err) {
            console.error(err);
            setListError(err.message || 'Не удалось обновить снимки');
        } finally {
            if (!silent) setLoading(false);
        }
    };

    useEffect(() => {
        terminalPollDeadlines.current.clear();
        fetchSnapshots();
    }, [vmName]);

    // После создания первый ответ обычно Pending/InProgress. Раньше
    // строка больше не обновлялась до перезагрузки страницы. Опрашиваем
    // только незавершённые операции и не мигаем всей таблицей.
    const snapshotWithinFinalizingGrace = (snapshot) => (
        (terminalPollDeadlines.current.get(snapshot.name) || 0) > Date.now()
    );
    const hasPendingSnapshot = snapshots.some(
        s => s.phase !== 'Succeeded' && s.phase !== 'Failed'
    ) || snapshots.some(s => (
            s.phase === 'Succeeded'
            && s.ready_to_use !== true
            && s.has_disk !== false
            && snapshotWithinFinalizingGrace(s)
        ));
    const hasTerminalUnreadySnapshot = snapshots.some(s => (
        s.phase === 'Succeeded'
        && s.ready_to_use !== true
        && s.has_disk !== false
    ));
    useEffect(() => {
        if (!hasPendingSnapshot && !hasTerminalUnreadySnapshot) return undefined;
        // Первые две минуты контроллеры догоняем быстро. Если terminal-снимок
        // всё ещё не readyToUse, продолжаем редкий refresh: статус не должен
        // обновляться только после переключения вкладки.
        const intervalMs = hasPendingSnapshot ? 3000 : 30000;
        const timer = setInterval(() => fetchSnapshots({ silent: true }), intervalMs);
        return () => clearInterval(timer);
    }, [vmName, hasPendingSnapshot, hasTerminalUnreadySnapshot]);

    /* Спрашиваем ДО того, как пользователь нажмёт «Создать снимок». Иначе он
       видел ноль процентов, которому нечем двигаться — тома в снимке нет, —
       а через минуту вместо результата получал «Без диска». */
    useEffect(() => {
        let alive = true;
        fetch(`/api/snapshots/${vmName}/support`, getHeaders())
            .then(r => (r.ok ? r.json() : null))
            .then(d => { if (alive && d) setSupport(d); })
            .catch(() => {});
        return () => { alive = false; };
    }, [vmName]);

    const handleCreateSnapshot = async (e) => {
        e.preventDefault();
        if (!snapName.trim()) return;
        if (vmStatus === 'Running' && !confirm('Для полной точки восстановления в S3 ВМ будет выключена на время выгрузки дисков и затем включена автоматически. Продолжить?')) return;
        setCreating(true);
        try {
            const res = await fetch(`/api/snapshots/${vmName}`, {
                method: 'POST',
                headers: {
                    ...getHeaders().headers,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ name: snapName })
            });
            if (res.ok) {
                setSnapName('');
                fetchSnapshots();
            } else {
                const errData = await res.json();
                alert(errData.detail || 'Ошибка создания снимка');
            }
        } catch (err) {
            alert(`Ошибка: ${err.message}`);
        } finally {
            setCreating(false);
        }
    };

    const handleDeleteSnapshot = async (snapshotName) => {
        if (!confirm(`Удалить снимок ${snapshotName}?`)) return;
        try {
            const res = await fetch(`/api/snapshots/${vmName}/${snapshotName}`, {
                method: 'DELETE',
                headers: getHeaders().headers
            });
            if (res.ok) {
                fetchSnapshots();
            } else {
                const errData = await res.json();
                alert(errData.detail || 'Ошибка удаления снимка');
            }
        } catch (err) {
            alert(`Ошибка: ${err.message}`);
        }
    };

    const handleRestoreSnapshot = async (snapshotName) => {
        /* Раньше кнопка была просто недоступна у запущенной ВМ с подсказкой
           «остановите ВМ». Гасить машину панель умеет и делает это сама при
           восстановлении из бэкапа — перекладывать тот же шаг на пользователя
           смысла не было. */
        let msg = `Откатить виртуальную машину на снимок ${snapshotName}? Все изменения, сделанные после снимка, будут потеряны.`;
        if (vmStatus === 'Running') {
            msg += `\n\nВМ будет выключена на время отката и включена обратно, когда он завершится.`;
        }
        if (!confirm(msg)) return;
        setRestoring(snapshotName);
        try {
            const res = await fetch(`/api/snapshots/${vmName}/${snapshotName}/restore`, {
                method: 'POST',
                headers: getHeaders().headers
            });
            if (res.ok) {
                const data = await res.json().catch(() => ({}));
                alert(data.will_restart
                    ? 'Откат запущен. ВМ выключена и включится сама, когда откат завершится.'
                    : 'Откат запущен.');
                fetchSnapshots();
                if (onVmChanged) await onVmChanged();
            } else {
                const errData = await res.json();
                alert(errData.detail || 'Ошибка восстановления снимка');
            }
        } catch (err) {
            alert(`Ошибка: ${err.message}`);
        } finally {
            setRestoring(null);
        }
    };

    return (
        <div style={{ padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                <div>
                    <h3 style={{ margin: 0, fontSize: '1.2rem', color: 'var(--text-heading)' }}>Снимки виртуалки (Snapshots)</h3>
                    <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Полные точки восстановления дисков в личном S3-бакете. ВМ выключается на время выгрузки.</p>
                </div>
            </div>

            {support && support.supported === false && (
                <div className="alert alert-warning" style={{ marginBottom: '16px', display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
                    <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: '2px' }} />
                    <div>
                        <div style={{ fontWeight: 600, marginBottom: '4px' }}>Снимки этой ВМ работать не будут</div>
                        <div style={{ fontSize: '0.85rem', lineHeight: 1.5 }}>{support.reason}</div>
                    </div>
                </div>
            )}

            {listError && (
                <div className="alert alert-danger" style={{ marginBottom: '16px' }}>
                    Не удалось обновить снимки: {listError}
                </div>
            )}

            <form onSubmit={handleCreateSnapshot} style={{ display: 'flex', gap: '10px', marginBottom: '20px' }}>
                <input
                    type="text"
                    className="form-control"
                    placeholder="Название снимка (например, pre-install)"
                    value={snapName}
                    onChange={e => setSnapName(e.target.value)}
                    required
                    disabled={restoring !== null || operationLocked || (support ? support.supported === false : false)}
                    style={{ flex: 1 }}
                />
                <button type="submit" className="btn btn-primary"
                        disabled={creating || restoring !== null || operationLocked || (support ? support.supported === false : false)}
                        title={operationLocked
                            ? 'Дождитесь завершения текущей операции с диском'
                            : support && support.supported === false ? support.reason : undefined}>
                    {creating ? 'Создание...' : 'Создать снимок'}
                </button>
            </form>

            {loading ? (
                <div style={{ display: 'flex', justifyContent: 'center', padding: '20px' }}><span className="spinner"></span></div>
            ) : (
                <div className="table-responsive">
                    <table className="table">
                        <thead>
                            <tr>
                                <th>Имя снимка</th>
                                <th>Дата создания</th>
                                <th>Статус</th>
                                <th>Действия</th>
                            </tr>
                        </thead>
                        <tbody>
                            {snapshots.map((s, idx) => (
                                <tr key={idx}>
                                    <td style={{ fontWeight: 'bold' }}>{s.label || s.name}{s.storage === 's3' && <small style={{ display: 'block', color: 'var(--text-secondary)' }}>S3 · {s.bucket}</small>}</td>
                                    <td>{s.creation_time}</td>
                                    <td>
                                        {/* «Готов» только если в снимке ЕСТЬ диск. KubeVirt ставит
                                            Succeeded и тогда, когда снял одно описание ВМ, а том
                                            положил в excludedVolumes: откат таким снимком проходит
                                            без ошибок и ничего не меняет — приложение, поставленное
                                            после снимка, остаётся на месте. */}
                                        {s.phase === 'Succeeded' && s.has_disk === false ? (
                                            <span className="status-badge status-danger" title={`Хранилище диска не умеет делать снимки, поэтому в снимок попал только конфиг ВМ${(s.missing_volumes || []).length ? ` (не снято: ${s.missing_volumes.join(', ')})` : ''}. Откатить им нельзя.`}>
                                                Без диска
                                            </span>
                                        ) : s.phase === 'Succeeded' && s.ready_to_use !== true ? (
                                            <span
                                                className={`status-badge ${snapshotWithinFinalizingGrace(s) ? 'status-pending' : 'status-danger'}`}
                                                title={s.error || 'KubeVirt ещё не подтвердил готовность дискового снимка.'}
                                            >
                                                {snapshotWithinFinalizingGrace(s) ? 'Завершается' : 'Недоступен'}
                                            </span>
                                        ) : (
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                                <span className={`status-badge ${s.phase === 'Succeeded' ? 'status-active' : s.phase === 'Failed' ? 'status-danger' : 'status-pending'}`}
                                                      title={s.error || undefined}>
                                                    {({Succeeded: 'Готов', Failed: 'Не удался', InProgress: 'Создаётся', Pending: 'В очереди', Exporting: 'Подготовка дисков', Uploading: 'Выгрузка в S3', Importing: 'Импорт дисков', Finalizing: 'Завершение'})[s.phase] || s.phase}
                                                </span>
                                                {/* Пока снимок делается — сколько дисков уже снято.
                                                    Тонкого процента у снимка ВМ нет: KubeVirt его не
                                                    считает, а снимок тома делается копированием при
                                                    записи, то есть почти мгновенно, и промежуточным
                                                    значениям взяться неоткуда. Настоящая мера здесь
                                                    одна — число готовых томов. */}
                                                {s.phase !== 'Succeeded' && s.phase !== 'Failed' && s.progress_percent !== null && s.progress_percent !== undefined && (
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                                        <div className="progress-track" style={{ height: '4px', width: '90px' }}>
                                                            <div
                                                                className={`progress-fill primary ${Number(s.progress_percent) > 0 ? '' : 'indeterminate'}`}
                                                                style={Number(s.progress_percent) > 0 ? { width: `${s.progress_percent}%` } : undefined}
                                                            />
                                                        </div>
                                                        <span style={{ fontSize: '0.78rem', color: 'var(--accent-primary)', fontWeight: 600 }}>
                                                            {Number(s.progress_percent) > 0 ? `${s.progress_percent}%` : 'идёт…'}
                                                        </span>
                                                        {s.volumes_total > 1 && (
                                                            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                                                                {s.volumes_ready} из {s.volumes_total} дисков
                                                            </span>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                    </td>
                                    <td>
                                        <div style={{ display: 'flex', gap: '8px' }}>
                                            <button
                                                className="btn btn-secondary btn-sm"
                                                onClick={() => handleRestoreSnapshot(s.name)}
                                                disabled={restoring !== null || operationLocked || !snapshotReady(s)}
                                                title={operationLocked
                                                    ? 'Дождитесь завершения текущей операции с диском'
                                                    : s.has_disk === false
                                                    ? 'В снимке нет диска — откатывать нечего'
                                                    : s.phase === 'Succeeded' && s.ready_to_use !== true
                                                        ? 'Снимок завершён, но хранилище не подтверждает готовность к откату'
                                                    : s.phase !== 'Succeeded'
                                                        ? 'Снимок ещё не готов'
                                                        : vmStatus === 'Running'
                                                            ? 'ВМ будет выключена на время отката и включена обратно'
                                                            : 'Откатить состояние ВМ'}
                                            >
                                                {restoring === s.name ? 'Откат...' : 'Откатить'}
                                            </button>
                                            <button 
                                                className="btn btn-danger btn-sm" 
                                                onClick={() => handleDeleteSnapshot(s.name)}
                                                disabled={restoring !== null || operationLocked}
                                                title={operationLocked ? 'Дождитесь завершения текущей операции с диском' : undefined}
                                            >
                                                Удалить
                                            </button>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                            {snapshots.length === 0 && (
                                <tr>
                                    <td colSpan="4" style={{ textAlign: 'center', padding: '20px', color: 'var(--text-muted)' }}>
                                        Снимков пока нет
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}

export default VMDetail;
