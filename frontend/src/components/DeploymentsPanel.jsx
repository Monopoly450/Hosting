import React, { useState, useEffect } from 'react';
import {
    Rocket, Plus, Trash2, X, Github, GitBranch, ExternalLink, Copy, Check,
    Server, Cpu, Terminal, Package, RefreshCw, Activity, Settings, Globe,
    Layers, Network, HardDrive, Play, Square, AlertTriangle
} from 'lucide-react';
import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip as RechartsTooltip } from 'recharts';
import CustomSelect from './CustomSelect';
import Portal from './Portal';
import OperationProgressBar from './OperationProgressBar';

const STACKS = [
    { value: 'compose', label: 'Docker Compose (docker-compose.yml)' },
    { value: 'dockerfile', label: 'Dockerfile' },
    { value: 'node', label: 'Node.js (npm)' },
    { value: 'python', label: 'Python (requirements.txt)' },
    { value: 'static', label: 'Статический сайт (nginx)' },
    { value: 'custom', label: 'Своя команда запуска' },
];

const DEFAULT_PORTS = { compose: 3000, dockerfile: 8080, node: 3000, python: 8000, static: 80, custom: 3000 };

const isMarketplace = (d) => d.stack === 'marketplace';
const marketplaceAppId = (d) => (d.repo_url || '').replace('marketplace://', '');

export function getDeploymentStatusMeta(status, isBuildingOverride = false) {
    if (isBuildingOverride) {
        return { label: 'Сборка...', badgeClass: 'badge-warning animate-pulse' };
    }
    const norm = (status || '').toLowerCase();
    if (norm === 'building' || norm === 'deploying') {
        return { label: 'Сборка...', badgeClass: 'badge-warning animate-pulse' };
    }
    if (norm === 'running') {
        return { label: 'Запущена', badgeClass: 'badge-success' };
    }
    if (norm === 'stopped') {
        return { label: 'Остановлена', badgeClass: 'badge-danger' };
    }
    if (norm === 'starting') {
        return { label: 'Запуск...', badgeClass: 'badge-info animate-pulse' };
    }
    if (norm === 'stopping') {
        return { label: 'Выключение...', badgeClass: 'badge-warning' };
    }
    if (norm === 'provisioning') {
        return { label: 'Создание...', badgeClass: 'badge-info animate-pulse' };
    }
    if (norm === 'importing') {
        return { label: 'Импорт...', badgeClass: 'badge-info animate-pulse' };
    }
    if (norm === 'scheduled' || norm === 'scheduling') {
        return { label: 'Планирование...', badgeClass: 'badge-info animate-pulse' };
    }
    if (norm === 'pending') {
        return { label: 'В очереди...', badgeClass: 'badge-info animate-pulse' };
    }
    if (norm === 'error') {
        return { label: 'Ошибка', badgeClass: 'badge-danger' };
    }
    return { label: status || 'Неизвестно', badgeClass: 'badge-info' };
}

function getDeploymentPipelineProgress(d, isRedeploying = false, powerLoading = null) {
    if (!d) return null;
    if (powerLoading === `${d.id}-start`) {
        return { progress: null, label: 'Запуск выделенной ВМ...', variant: 'primary' };
    }
    if (powerLoading === `${d.id}-stop`) {
        return { progress: null, label: 'Выключение выделенной ВМ...', variant: 'warning' };
    }
    if (isRedeploying) {
        return { progress: null, label: 'Скачивание кода из GitHub и пересборка контейнеров...', variant: 'primary' };
    }
    const st = (d.status || '').toLowerCase();
    const vmSt = (d.vm_status || '').toLowerCase();
    if (st === 'error' || vmSt === 'error' || st === 'stopped') return null;

    if (vmSt === 'importing' || st === 'importing') {
        const raw = parseFloat(String(d.import_progress || '0').replace('%', '')) || 8;
        return {
            progress: Math.round((30 + raw * 0.35) * 10) / 10,
            label: `Импорт системного образа (${d.import_progress || `${raw}%`})`,
            variant: 'primary',
        };
    }
    if (st === 'pending' || vmSt === 'pending') {
        return { progress: 15, label: 'В очереди на выделение виртуальной машины...', variant: 'primary' };
    }
    if (st === 'provisioning' || vmSt === 'provisioning') {
        return { progress: 28, label: 'Создание виртуальной машины и дисков...', variant: 'primary' };
    }
    if (st === 'scheduled' || st === 'scheduling' || vmSt === 'scheduled' || vmSt === 'scheduling') {
        return { progress: 55, label: 'Планирование ресурсов на узле кластера...', variant: 'primary' };
    }
    if (st === 'starting' || vmSt === 'starting') {
        return { progress: 68, label: 'Загрузка гостевой ОС виртуальной машины...', variant: 'primary' };
    }
    if (st === 'building' || st === 'deploying') {
        return { progress: 86, label: 'Установка окружения и сборка приложения...', variant: 'primary' };
    }
    if (st === 'stopping' || vmSt === 'stopping') {
        return { progress: null, label: 'Выключение виртуальной машины...', variant: 'warning' };
    }
    return null;
}

export default function DeploymentsPanel({ focusTarget, onFocusConsumed }) {
    const [deps, setDeps] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [showCreate, setShowCreate] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [copied, setCopied] = useState(null);
    const [vmPowerLoading, setVmPowerLoading] = useState(null);

    // Подробная консоль деплоя
    const [selectedDep, setSelectedDep] = useState(null);
    const [consoleTab, setConsoleTab] = useState('overview'); // 'overview' | 'logs' | 'metrics' | 'settings'
    const [logsContent, setLogsContent] = useState('');
    const [loadingLogs, setLoadingLogs] = useState(false);
    const [metricsHistory, setMetricsHistory] = useState([]);
    const [liveVmMetrics, setLiveVmMetrics] = useState(null);
    const [loadingMetrics, setLoadingMetrics] = useState(false);
    const [redeployingId, setRedeployingId] = useState(null);
    const [retryingSslDomain, setRetryingSslDomain] = useState('');

    // Форма создания
    const [name, setName] = useState('');
    const [repoUrl, setRepoUrl] = useState('');
    const [branch, setBranch] = useState('main');
    const [stack, setStack] = useState('compose');
    const [appPort, setAppPort] = useState(3000);
    const [runCommand, setRunCommand] = useState('');
    const [cpu, setCpu] = useState(2);
    const [ram, setRam] = useState(2);
    const [disk, setDisk] = useState(20);

    const headers = () => ({
        'Authorization': `Bearer ${localStorage.getItem('aegis_admin_token') || ''}`,
        'Content-Type': 'application/json',
    });

    const fetchDeps = async () => {
        try {
            const res = await fetch('/api/deployments', { headers: headers() });
            if (!res.ok) throw new Error((await res.json()).detail || 'Ошибка загрузки деплоев');
            const data = await res.json();
            setDeps(data);
            setSelectedDep(prev => (prev ? data.find(d => d.id === prev.id) || prev : null));
            setError('');
        } catch (e) {
            setError(e.message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchDeps();
        const t = setInterval(fetchDeps, 5000);
        return () => clearInterval(t);
    }, []);

    const onStackChange = (v) => {
        setStack(v);
        if (DEFAULT_PORTS[v]) setAppPort(DEFAULT_PORTS[v]);
    };

    const handleCreate = async (e) => {
        e.preventDefault();
        setSubmitting(true);
        try {
            const res = await fetch('/api/deployments', {
                method: 'POST',
                headers: headers(),
                body: JSON.stringify({
                    name: name.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-'),
                    repo_url: repoUrl.trim(),
                    branch: branch.trim() || 'main',
                    stack,
                    app_port: parseInt(appPort),
                    run_command: runCommand.trim() || null,
                    cpu_cores: parseInt(cpu),
                    memory_gb: parseInt(ram),
                    disk_gb: parseInt(disk),
                }),
            });
            if (!res.ok) throw new Error((await res.json()).detail || 'Ошибка создания деплоя');
            setShowCreate(false);
            setName(''); setRepoUrl(''); setBranch('main'); setRunCommand('');
            fetchDeps();
        } catch (e) {
            alert(`Ошибка: ${e.message}`);
        } finally {
            setSubmitting(false);
        }
    };

    const handleDelete = async (id) => {
        if (!confirm('Удалить деплой вместе с его выделенной виртуальной машиной? Все данные приложения будут безвозвратно стерты.')) return;
        try {
            const res = await fetch(`/api/deployments/${id}`, { method: 'DELETE', headers: headers() });
            if (!res.ok) throw new Error((await res.json()).detail || 'Ошибка удаления');
            setSelectedDep(null);
            fetchDeps();
        } catch (e) {
            alert(`Ошибка: ${e.message}`);
        }
    };

    const handleVmPower = async (dep, action) => {
        if (!dep.vm_name) return;
        setVmPowerLoading(`${dep.id}-${action}`);
        try {
            const res = await fetch(`/api/vms/${dep.vm_name}/${action}`, { method: 'POST', headers: headers() });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.detail || `Ошибка ${action}`);
            }
            await fetchDeps();
        } catch (e) {
            alert(`Ошибка: ${e.message}`);
            await fetchDeps();
        } finally {
            setVmPowerLoading(null);
        }
    };

    const handleRedeploy = async (id) => {
        if (!confirm('Пересобрать и перезапустить приложение? Система скачает свежий код из выбранной ветки GitHub.')) return;
        setRedeployingId(id);
        try {
            const res = await fetch(`/api/deployments/${id}/redeploy`, { method: 'POST', headers: headers() });
            if (!res.ok) throw new Error((await res.json()).detail || 'Ошибка запуска передеплоя');
            await fetchDeps();
            setConsoleTab('logs');
            fetchLogs(id);
        } catch (e) {
            alert(`Ошибка: ${e.message}`);
        } finally {
            setRedeployingId(null);
        }
    };

    const fetchLogs = async (id) => {
        setLoadingLogs(true);
        setLogsContent('Подключение к виртуальной машине по SSH для получения логов...');
        try {
            const res = await fetch(`/api/deployments/${id}/logs`, { headers: headers() });
            if (!res.ok) throw new Error((await res.json()).detail || 'Ошибка получения логов');
            const data = await res.json();
            setLogsContent(data.logs || 'Логи пусты.');
        } catch (e) {
            setLogsContent(`Ошибка: ${e.message}`);
        } finally {
            setLoadingLogs(false);
        }
    };

    const fetchMetrics = async (depObj, silent = false) => {
        const vmName = depObj?.vm_name;
        if (!vmName) return;
        if (!silent) setLoadingMetrics(true);
        const ramTotalMb = Math.max(1, (depObj.memory_gb || 2) * 1024);
        const cpuCores = Math.max(1, depObj.cpu_cores || 2);
        try {
            const [histRes, liveRes] = await Promise.all([
                fetch(`/api/vms/${vmName}/metrics/history?range_hours=1`, { headers: headers() }),
                fetch(`/api/vms/${vmName}/metrics`, { headers: headers() }),
            ]);

            let liveCpuPct = depObj.cpu_usage_percent ?? null;
            let liveMemMb = depObj.memory_usage_mb ?? null;
            let liveMemPct = depObj.memory_usage_percent ?? null;

            if (liveRes.ok) {
                const liveJson = await liveRes.json();
                if (liveJson && liveJson.cpu_milli !== undefined) {
                    liveCpuPct = Math.min(100, Math.round(((liveJson.cpu_milli || 0) / (cpuCores * 1000)) * 1000) / 10);
                    liveMemMb = Math.round((liveJson.memory_mb || 0) * 10) / 10;
                    liveMemPct = Math.min(100, Math.round(((liveJson.memory_mb || 0) / ramTotalMb) * 1000) / 10);
                    setLiveVmMetrics({
                        cpuPct: liveCpuPct,
                        memMb: liveMemMb,
                        memPct: liveMemPct,
                        cpuMilli: liveJson.cpu_milli || 0,
                        status: liveJson.status || depObj.vm_status,
                    });
                }
            }

            if (histRes.ok) {
                const data = await histRes.json();
                const formatted = (Array.isArray(data) ? data : []).map((pt) => {
                    const tsSec = Number(pt.timestamp || 0);
                    const timeMs = tsSec > 1e12 ? tsSec : tsSec * 1000;
                    const rawCpu = pt.cpu !== undefined ? Number(pt.cpu) : Number(pt.cpu_usage_percent || 0);
                    const cpuNorm = Math.min(100, Math.max(0, Math.round((rawCpu / cpuCores) * 10) / 10));
                    const memMbVal = pt.memory_mb !== undefined ? Number(pt.memory_mb) : 0;
                    const memPctVal = pt.memory_usage_percent !== undefined
                        ? Number(pt.memory_usage_percent)
                        : Math.min(100, Math.round((memMbVal / ramTotalMb) * 1000) / 10);
                    return {
                        time: new Date(timeMs).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
                        cpu: cpuNorm,
                        memory: memPctVal,
                        memoryMb: Math.round(memMbVal * 10) / 10,
                    };
                });

                if (formatted.length > 0) {
                    setMetricsHistory(formatted);
                } else if (liveCpuPct !== null && (depObj.vm_status === 'Running' || depObj.status === 'Running' || depObj.status === 'Building')) {
                    const nowLabel = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
                    setMetricsHistory(prev => {
                        const pt = { time: nowLabel, cpu: liveCpuPct || 0, memory: liveMemPct || 0, memoryMb: liveMemMb || 0 };
                        const next = [...prev, pt].slice(-30);
                        return next.length === 1 ? [pt, pt] : next;
                    });
                }
            }
        } catch (err) {
            console.error('Error loading deployment metrics:', err);
        } finally {
            if (!silent) setLoadingMetrics(false);
        }
    };

    useEffect(() => {
        if (!selectedDep || consoleTab !== 'metrics') return;
        fetchMetrics(selectedDep, false);
        const timer = setInterval(() => fetchMetrics(selectedDep, true), 5000);
        return () => clearInterval(timer);
    }, [selectedDep?.id, selectedDep?.vm_name, consoleTab]);

    useEffect(() => {
        if (loading || !focusTarget || focusTarget.kind !== 'deployment') return;
        const found = deps.find(d =>
            (focusTarget.rawId && Number(d.id) === Number(focusTarget.rawId)) ||
            d.name === focusTarget.name
        );
        if (found) {
            openConsole(found, 'overview');
        }
        if (onFocusConsumed) onFocusConsumed();
    }, [loading, deps, focusTarget?.ts]);

    const openConsole = (dep, initialTab = 'overview') => {
        setSelectedDep(dep);
        setConsoleTab(initialTab);
        setLogsContent('');
        setMetricsHistory([]);
        setLiveVmMetrics(null);
        if (initialTab === 'logs') {
            fetchLogs(dep.id);
        } else if (initialTab === 'metrics') {
            fetchMetrics(dep, false);
        }
    };

    const onTabChange = (tab) => {
        setConsoleTab(tab);
        if (tab === 'logs' && selectedDep) {
            fetchLogs(selectedDep.id);
        } else if (tab === 'metrics' && selectedDep) {
            fetchMetrics(selectedDep, false);
        }
    };

    const copy = (text, key) => {
        navigator.clipboard.writeText(text);
        setCopied(key);
        setTimeout(() => setCopied(c => (c === key ? null : c)), 1400);
    };

    const statusBadge = (d) => {
        const meta = getDeploymentStatusMeta(d.status, redeployingId === d.id);
        return (
            <span className={`badge ${meta.badgeClass}`}>
                <span className="status-dot" /> {meta.label}
            </span>
        );
    };

    const effectiveCpuPct = liveVmMetrics?.cpuPct ?? selectedDep?.cpu_usage_percent ?? 0;
    const effectiveMemPct = liveVmMetrics?.memPct ?? selectedDep?.memory_usage_percent ?? 0;
    const effectiveMemMb = liveVmMetrics?.memMb ?? selectedDep?.memory_usage_mb ?? 0;
    const selectedIsRunning = selectedDep && (selectedDep.vm_status === 'Running' || selectedDep.status === 'Running' || selectedDep.status === 'Building');

    return (
        <div className="panel-container">
            <div className="panel-header">
                <div>
                    <p className="panel-subtitle">Каждое приложение разворачивается на собственной изолированной виртуальной машине</p>
                </div>
                <button className="btn btn-primary" onClick={() => setShowCreate(true)}>
                    <Plus size={16} /> Новый деплой
                </button>
            </div>

            {error && <div className="alert alert-danger">{error}</div>}

            {loading ? (
                <div style={{ display: 'flex', justifyContent: 'center', padding: '40px' }}><div className="spinner spinner-lg" /></div>
            ) : deps.length === 0 ? (
                <div className="glass-card" style={{ textAlign: 'center', padding: '56px 20px' }}>
                    <Rocket size={44} style={{ color: 'var(--text-muted)', marginBottom: '12px' }} />
                    <h3 className="section-title" style={{ justifyContent: 'center' }}>Пока нет ни одного деплоя</h3>
                    <p className="text-muted">Укажите репозиторий GitHub — система поднимет отдельную ВМ, склонирует код и запустит приложение.</p>
                </div>
            ) : (
                <div
                    className="stagger"
                    style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 460px), 1fr))',
                        gap: '20px',
                    }}
                >
                    {deps.map(d => {
                        const vmRunning = d.vm_status === 'Running';
                        const cpuPct = d.cpu_usage_percent ?? 0;
                        const memPct = d.memory_usage_percent ?? 0;
                        const memMb = d.memory_usage_mb ?? 0;
                        const pipelineProg = getDeploymentPipelineProgress(d, redeployingId === d.id, vmPowerLoading);
                        return (
                            <div
                                key={d.id}
                                className="glass-card accent-top"
                                style={{
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: '16px',
                                    padding: '22px',
                                }}
                            >
                                {/* Top Header */}
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: 0 }}>
                                        <div
                                            className="connect-tile-icon"
                                            style={{
                                                width: '44px',
                                                height: '44px',
                                                borderRadius: 'var(--radius-sm)',
                                                flexShrink: 0,
                                                background: isMarketplace(d)
                                                    ? 'rgba(16, 185, 129, 0.14)'
                                                    : 'rgba(249, 115, 22, 0.14)',
                                                color: isMarketplace(d)
                                                    ? 'var(--status-success)'
                                                    : 'var(--accent-primary)',
                                            }}
                                        >
                                            {isMarketplace(d) ? <Package size={20} /> : <Rocket size={20} />}
                                        </div>
                                        <div style={{ minWidth: 0 }}>
                                            <div style={{ fontWeight: 700, color: 'var(--text-heading)', fontSize: '1.12rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                {d.name}
                                            </div>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '3px', fontSize: '0.76rem' }}>
                                                <span style={{ padding: '2px 8px', borderRadius: 'var(--radius-sm)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', color: 'var(--text-secondary)', fontWeight: 600 }}>
                                                    {d.stack_label}
                                                </span>
                                                <span className="text-muted">порт {d.app_port}</span>
                                                {d.owner_username && (
                                                    <span style={{ color: 'var(--accent-primary)', fontWeight: 500 }}>· 👤 {d.owner_username}</span>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                    <div style={{ flexShrink: 0 }}>
                                        {statusBadge(d)}
                                    </div>
                                </div>

                                {/* Error banner if VM failed (e.g. OOM) */}
                                {d.status === 'Error' && d.status_reason && (
                                    <div
                                        style={{
                                            padding: '10px 12px',
                                            borderRadius: 'var(--radius-md)',
                                            background: 'var(--status-danger-bg)',
                                            color: 'var(--status-danger)',
                                            fontSize: '0.78rem',
                                            display: 'flex',
                                            alignItems: 'flex-start',
                                            gap: '8px',
                                        }}
                                    >
                                        <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
                                        <span>{d.status_reason}</span>
                                    </div>
                                )}

                                {/* Source & URL Strip */}
                                <div
                                    style={{
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: '10px',
                                        padding: '12px 14px',
                                        borderRadius: 'var(--radius-md)',
                                        background: 'var(--bg-surface)',
                                        border: '1px solid var(--border-subtle)',
                                        fontSize: '0.82rem',
                                    }}
                                >
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-secondary)', minWidth: 0 }}>
                                            {isMarketplace(d) ? (
                                                <>
                                                    <Package size={14} color="var(--status-success)" />
                                                    <span>Образ: <strong style={{ color: 'var(--text-heading)' }}>{marketplaceAppId(d)}</strong></span>
                                                </>
                                            ) : (
                                                <>
                                                    <Github size={14} style={{ flexShrink: 0 }} />
                                                    <a
                                                        href={d.repo_url}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        style={{ color: 'var(--accent-primary)', textDecoration: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 }}
                                                    >
                                                        {d.repo_url.replace('https://', '')}
                                                    </a>
                                                </>
                                            )}
                                        </div>
                                        {!isMarketplace(d) && (
                                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontFamily: 'var(--font-mono)', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                                                <GitBranch size={12} /> {d.branch}
                                            </span>
                                        )}
                                    </div>

                                    {d.app_url && (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', paddingTop: '8px', borderTop: '1px solid var(--border-subtle)' }}>
                                            <Globe size={14} color="var(--accent-primary)" style={{ flexShrink: 0 }} />
                                            <a
                                                href={d.app_url}
                                                target="_blank"
                                                rel="noreferrer"
                                                style={{
                                                    flex: 1,
                                                    minWidth: 0,
                                                    overflow: 'hidden',
                                                    textOverflow: 'ellipsis',
                                                    whiteSpace: 'nowrap',
                                                    fontFamily: 'var(--font-mono)',
                                                    fontSize: '0.8rem',
                                                    color: 'var(--text-heading)',
                                                    textDecoration: 'none',
                                                    fontWeight: 600,
                                                }}
                                            >
                                                {d.app_url}
                                            </a>
                                            <button
                                                type="button"
                                                className="btn-icon"
                                                onClick={() => copy(d.app_url, `url-${d.id}`)}
                                                title="Скопировать ссылку"
                                            >
                                                {copied === `url-${d.id}` ? <Check size={14} color="var(--status-success)" /> : <Copy size={14} />}
                                            </button>
                                            <a
                                                href={d.app_url}
                                                target="_blank"
                                                rel="noreferrer"
                                                className="btn btn-secondary btn-sm"
                                                style={{ padding: '4px 10px', fontSize: '0.76rem', display: 'inline-flex', alignItems: 'center', gap: '5px', flexShrink: 0 }}
                                            >
                                                <ExternalLink size={12} /> Открыть
                                            </a>
                                        </div>
                                    )}
                                    {d.pending_domain && (
                                        <div
                                            style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: '6px',
                                                paddingTop: '6px',
                                                fontSize: '0.75rem',
                                                color: d.domain_ssl_status === 'error' ? 'var(--status-danger)' : '#60a5fa',
                                            }}
                                            title={d.domain_ssl_error || ''}
                                        >
                                            {d.domain_ssl_status === 'error' ? (
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', width: '100%', justifyContent: 'space-between' }}>
                                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                                                        <AlertTriangle size={12} style={{ flexShrink: 0 }} />
                                                        <span>Ошибка выпуска SSL для <b>{d.pending_domain}</b>{d.domain_ssl_error ? `: ${d.domain_ssl_error}` : ''}</span>
                                                    </span>
                                                    <button
                                                        type="button"
                                                        className="btn btn-secondary btn-sm"
                                                        style={{ padding: '2px 8px', fontSize: '0.72rem' }}
                                                        disabled={retryingSslDomain === d.pending_domain}
                                                        onClick={async (ev) => {
                                                            ev.stopPropagation();
                                                            setRetryingSslDomain(d.pending_domain);
                                                            try {
                                                                const r = await fetch('/api/domains/retry-ssl', {
                                                                    method: 'POST',
                                                                    headers: headers(),
                                                                    body: JSON.stringify({ domain: d.pending_domain }),
                                                                });
                                                                const rj = await r.json();
                                                                if (!r.ok) throw new Error(rj.detail || 'Ошибка перезапуска SSL');
                                                                if (rj.ssl_status === 'error') alert(rj.ssl_detail);
                                                                await fetchDeps();
                                                            } catch (err) {
                                                                alert(`Ошибка: ${err.message}`);
                                                            } finally {
                                                                setRetryingSslDomain('');
                                                            }
                                                        }}
                                                    >
                                                        <RefreshCw size={12} /> {retryingSslDomain === d.pending_domain ? 'Перезапуск...' : 'Перезапустить'}
                                                    </button>
                                                </div>
                                            ) : d.domain_ssl_status === 'issuing' ? (
                                                <><span className="spinner" style={{ width: 11, height: 11, flexShrink: 0 }} /> <span>Домен <b>{d.pending_domain}</b>: DNS подтверждён · выпускается SSL-сертификат...</span></>
                                            ) : (
                                                <><span className="spinner" style={{ width: 11, height: 11, flexShrink: 0 }} /> <span>Домен <b>{d.pending_domain}</b>: ожидание подтверждения DNS...</span></>
                                            )}
                                        </div>
                                    )}
                                </div>

                                {/* VM Resources & Live Load */}
                                <div
                                    style={{
                                        display: 'grid',
                                        gridTemplateColumns: 'repeat(4, 1fr)',
                                        gap: '8px',
                                        padding: '10px 12px',
                                        borderRadius: 'var(--radius-md)',
                                        background: 'var(--bg-surface)',
                                        border: '1px solid var(--border-subtle)',
                                        textAlign: 'center',
                                    }}
                                >
                                    <div>
                                        <div className="text-muted" style={{ fontSize: '0.68rem' }}>ВМ</div>
                                        <div style={{ fontWeight: 600, fontSize: '0.8rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={d.vm_name || ''}>
                                            {d.vm_name || '—'}
                                        </div>
                                    </div>
                                    <div style={{ borderLeft: '1px solid var(--border-subtle)' }}>
                                        <div className="text-muted" style={{ fontSize: '0.68rem' }}>IP</div>
                                        <div style={{ fontWeight: 600, fontSize: '0.8rem', fontFamily: 'var(--font-mono)' }}>
                                            {d.ip || '—'}
                                        </div>
                                    </div>
                                    <div style={{ borderLeft: '1px solid var(--border-subtle)' }}>
                                        <div className="text-muted" style={{ fontSize: '0.68rem' }}>CPU / ОЗУ</div>
                                        <div style={{ fontWeight: 600, fontSize: '0.8rem' }}>
                                            {d.cpu_cores} яд. · {d.memory_gb} ГБ
                                        </div>
                                    </div>
                                    <div style={{ borderLeft: '1px solid var(--border-subtle)' }}>
                                        <div className="text-muted" style={{ fontSize: '0.68rem' }}>Диск</div>
                                        <div style={{ fontWeight: 600, fontSize: '0.8rem' }}>
                                            {d.disk_gb} ГБ
                                        </div>
                                    </div>
                                </div>

                                {pipelineProg && (
                                    <OperationProgressBar
                                        active={true}
                                        progress={pipelineProg.progress}
                                        variant={pipelineProg.variant}
                                        label={pipelineProg.label}
                                        compact={true}
                                    />
                                )}

                                {vmRunning && (
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                                        <div>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.74rem', marginBottom: '4px' }}>
                                                <span className="text-muted" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                                    <Cpu size={12} /> CPU
                                                </span>
                                                <span style={{ fontWeight: 600 }}>{cpuPct}%</span>
                                            </div>
                                            <div className="progress-track" style={{ height: '5px' }}>
                                                <div className="progress-fill primary" style={{ width: `${Math.min(100, cpuPct)}%` }} />
                                            </div>
                                        </div>
                                        <div>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.74rem', marginBottom: '4px' }}>
                                                <span className="text-muted" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                                    <HardDrive size={12} /> ОЗУ
                                                </span>
                                                <span style={{ fontWeight: 600 }}>
                                                    {memMb > 0 ? `${Math.round(memMb)} МБ (${memPct}%)` : `${memPct}%`}
                                                </span>
                                            </div>
                                            <div className="progress-track" style={{ height: '5px' }}>
                                                <div className="progress-fill success" style={{ width: `${Math.min(100, memPct)}%` }} />
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {/* Footer Actions */}
                                <div style={{ display: 'flex', gap: '8px', marginTop: 'auto', paddingTop: '8px', borderTop: '1px solid var(--border-subtle)', alignItems: 'center', flexWrap: 'wrap' }}>
                                    <button
                                        className="btn btn-primary btn-sm"
                                        onClick={() => openConsole(d, 'overview')}
                                        style={{ padding: '7px 13px', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                                    >
                                        <Terminal size={14} /> Управление
                                    </button>
                                    <button
                                        className="btn btn-secondary btn-sm"
                                        onClick={() => openConsole(d, 'metrics')}
                                        style={{ padding: '7px 12px', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                                    >
                                        <Activity size={14} /> Нагрузка
                                    </button>
                                    {d.vm_name && (
                                        vmRunning ? (
                                            <button
                                                className="btn btn-secondary btn-sm"
                                                onClick={() => handleVmPower(d, 'stop')}
                                                disabled={vmPowerLoading !== null}
                                                title="Остановить виртуальную машину деплоя"
                                                style={{ padding: '7px 10px', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
                                            >
                                                {vmPowerLoading === `${d.id}-stop` ? <span className="spinner" /> : <><Square size={12} /> Стоп</>}
                                            </button>
                                        ) : (
                                            <button
                                                className="btn btn-secondary btn-sm"
                                                onClick={() => handleVmPower(d, 'start')}
                                                disabled={vmPowerLoading !== null}
                                                title="Запустить виртуальную машину деплоя"
                                                style={{ padding: '7px 10px', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
                                            >
                                                {vmPowerLoading === `${d.id}-start` ? <span className="spinner" /> : <><Play size={12} /> Старт</>}
                                            </button>
                                        )
                                    )}
                                    <button
                                        className="btn btn-danger btn-sm"
                                        onClick={() => handleDelete(d.id)}
                                        style={{ marginLeft: 'auto', padding: '7px 10px' }}
                                        title="Удалить деплой и выделенную ВМ"
                                    >
                                        <Trash2 size={14} />
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {/* ПОДРОБНАЯ ПАНЕЛЬ КОНСОЛИ ДЕПЛОЯ (Drawer/Slide-over) */}
            {selectedDep && (
                <Portal>
                <div className="slide-over-overlay" onClick={() => setSelectedDep(null)}>
                    <div className="slide-over-content" style={{ maxWidth: '800px', width: '100%' }} onClick={e => e.stopPropagation()}>

                        {/* Header */}
                        <div className="slide-over-header">
                            <div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                                    <h2 style={{ margin: 0 }}>{selectedDep.name}</h2>
                                    {statusBadge(selectedDep)}
                                </div>
                                <p className="text-muted" style={{ fontSize: '0.8rem', margin: '4px 0 0 0', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                    {isMarketplace(selectedDep) ? (
                                        <><Package size={14} /> Приложение из маркетплейса: <strong>{marketplaceAppId(selectedDep)}</strong></>
                                    ) : (
                                        <>
                                            <Github size={14} /> <a href={selectedDep.repo_url} target="_blank" rel="noreferrer" style={{ color: 'var(--accent-primary)' }}>{selectedDep.repo_url}</a>
                                            · <GitBranch size={14} /> <strong>{selectedDep.branch}</strong>
                                        </>
                                    )}
                                </p>
                            </div>
                            <button className="btn-close" onClick={() => setSelectedDep(null)} type="button"><X size={18} /></button>
                        </div>

                        {/* Tabs Navigation */}
                        <div style={{ display: 'flex', gap: '6px', borderBottom: '1px solid var(--border-subtle)', padding: '0 24px', background: 'var(--bg-surface-hover)', overflowX: 'auto' }}>
                            <button className={`tab-btn ${consoleTab === 'overview' ? 'active' : ''}`} onClick={() => onTabChange('overview')} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '12px 16px', background: 'none', border: 'none', borderBottom: consoleTab === 'overview' ? '2px solid var(--accent-primary)' : '2px solid transparent', color: consoleTab === 'overview' ? 'var(--text-heading)' : 'var(--text-muted)', fontWeight: 600, cursor: 'pointer', fontSize: '0.85rem', whiteSpace: 'nowrap' }}>
                                <Server size={14} /> Обзор
                            </button>
                            <button className={`tab-btn ${consoleTab === 'logs' ? 'active' : ''}`} onClick={() => onTabChange('logs')} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '12px 16px', background: 'none', border: 'none', borderBottom: consoleTab === 'logs' ? '2px solid var(--accent-primary)' : '2px solid transparent', color: consoleTab === 'logs' ? 'var(--text-heading)' : 'var(--text-muted)', fontWeight: 600, cursor: 'pointer', fontSize: '0.85rem', whiteSpace: 'nowrap' }}>
                                <Terminal size={14} /> Логи сборки & работы
                            </button>
                            <button className={`tab-btn ${consoleTab === 'metrics' ? 'active' : ''}`} onClick={() => onTabChange('metrics')} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '12px 16px', background: 'none', border: 'none', borderBottom: consoleTab === 'metrics' ? '2px solid var(--accent-primary)' : '2px solid transparent', color: consoleTab === 'metrics' ? 'var(--text-heading)' : 'var(--text-muted)', fontWeight: 600, cursor: 'pointer', fontSize: '0.85rem', whiteSpace: 'nowrap' }}>
                                <Activity size={14} /> Нагрузка
                            </button>
                            <button className={`tab-btn ${consoleTab === 'settings' ? 'active' : ''}`} onClick={() => onTabChange('settings')} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '12px 16px', background: 'none', border: 'none', borderBottom: consoleTab === 'settings' ? '2px solid var(--accent-primary)' : '2px solid transparent', color: consoleTab === 'settings' ? 'var(--text-heading)' : 'var(--text-muted)', fontWeight: 600, cursor: 'pointer', fontSize: '0.85rem', whiteSpace: 'nowrap' }}>
                                <Settings size={14} /> Управление
                            </button>
                        </div>

                        <div key={consoleTab} className="slide-over-body tab-view-enter" style={{ flex: 1, padding: '24px', overflowY: 'auto', display: 'flex', flexDirection: 'column', minHeight: 0 }}>

                            {/* OVERVIEW TAB */}
                            {consoleTab === 'overview' && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                                    {(() => {
                                        const dp = getDeploymentPipelineProgress(selectedDep, redeployingId === selectedDep.id, vmPowerLoading);
                                        return dp ? (
                                            <OperationProgressBar
                                                active={true}
                                                progress={dp.progress}
                                                variant={dp.variant}
                                                label={dp.label}
                                            />
                                        ) : null;
                                    })()}
                                    {selectedDep.status === 'Error' && selectedDep.status_reason && (
                                        <div className="alert alert-danger" style={{ margin: 0 }}>
                                            {selectedDep.status_reason}
                                        </div>
                                    )}
                                    <div className="glass-card" style={{ padding: '16px' }}>
                                        <h3 className="section-title" style={{ fontSize: '0.95rem', margin: '0 0 12px 0' }}><Globe size={16}/> Ссылка приложения</h3>
                                        {selectedDep.app_url ? (
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'flex-start' }}>
                                                <a href={selectedDep.app_url} target="_blank" rel="noreferrer" className="btn btn-secondary" style={{ maxWidth: '100%', padding: '10px 14px', gap: '10px' }}>
                                                    <span style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--accent-primary)', fontWeight: 600, flexShrink: 0 }}><ExternalLink size={16} /> Открыть сайт</span>
                                                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{selectedDep.app_url}</span>
                                                </a>
                                                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Внешнее подключение проброшено автоматически на выделенный порт приложения.</span>
                                            </div>
                                        ) : (
                                            <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>Генерируется... Приложение еще не готово или выключено.</span>
                                        )}
                                    </div>

                                    <div className="glass-card" style={{ padding: '16px' }}>
                                        <h3 className="section-title" style={{ fontSize: '0.95rem', margin: '0 0 12px 0' }}><Terminal size={16}/> SSH-подключение к ВМ</h3>
                                        {selectedDep.ssh_command ? (
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                                <div className="copy-field" style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)' }}>
                                                    <code style={{ fontSize: '0.8rem' }}>{selectedDep.ssh_command}</code>
                                                    <button className="btn-icon" onClick={() => copy(selectedDep.ssh_command, 'ssh-console')} title="Копировать">
                                                        {copied === 'ssh-console' ? <Check size={14} color="var(--status-success)" /> : <Copy size={14} />}
                                                    </button>
                                                </div>
                                                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Подключение по SSH к ВМ деплоя через jump-сервер хостинга.</span>
                                            </div>
                                        ) : (
                                            <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>Генерируется... Виртуальная машина еще не создана.</span>
                                        )}
                                    </div>

                                    <div className="glass-card" style={{ padding: '16px', background: 'var(--card-bg-subtle)' }}>
                                        <h3 className="section-title" style={{ fontSize: '0.95rem', margin: '0 0 14px 0' }}><Layers size={16}/> Спецификация ВМ</h3>
                                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '14px', fontSize: '0.85rem' }}>
                                            {[
                                                { label: 'Имя ВМ', value: selectedDep.vm_name || '—' },
                                                { label: 'Статус ВМ', value: getDeploymentStatusMeta(selectedDep.vm_status || selectedDep.status).label, color: selectedDep.vm_status === 'Running' ? 'var(--status-success)' : (selectedDep.vm_status === 'Error' ? 'var(--status-danger)' : 'var(--text-muted)') },
                                                { label: 'IP ВМ', value: selectedDep.ip || '—', mono: true },
                                                { label: 'Ресурсы', value: `${selectedDep.cpu_cores || 2} vCPU · ${selectedDep.memory_gb || 2} ГБ ОЗУ · ${selectedDep.disk_gb || 20} ГБ` },
                                                { label: 'Стек', value: selectedDep.stack_label },
                                                { label: 'Внутренний порт', value: selectedDep.app_port, mono: true },
                                                { label: 'Владелец', value: selectedDep.owner_username || '—' },
                                            ].map(f => (
                                                <div key={f.label} style={{ display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 }}>
                                                    <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>{f.label}</span>
                                                    <span style={{ fontWeight: 600, color: f.color || 'var(--text-primary)', fontFamily: f.mono ? 'var(--font-mono)' : 'inherit', overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.value}</span>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* LOGS TAB */}
                            {consoleTab === 'logs' && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', flex: 1, minHeight: '320px' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
                                        <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Включает логи клонирования Git, установки пакетов и работы запущенного контейнера/службы.</span>
                                        <button className="btn btn-secondary btn-sm" onClick={() => fetchLogs(selectedDep.id)} disabled={loadingLogs} style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                                            <RefreshCw size={14} className={loadingLogs ? 'spinner' : ''} /> Обновить
                                        </button>
                                    </div>
                                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--terminal-bg)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)' }}>
                                        <pre style={{
                                            flex: 1,
                                            overflow: 'auto',
                                            margin: 0,
                                            padding: '16px',
                                            fontFamily: 'var(--font-mono)',
                                            fontSize: '0.8rem',
                                            color: 'var(--terminal-fg)',
                                            lineHeight: '1.5',
                                            whiteSpace: 'pre-wrap',
                                            wordBreak: 'break-all',
                                            textAlign: 'left'
                                        }}>
                                            {logsContent}
                                        </pre>
                                    </div>
                                </div>
                            )}

                            {/* METRICS TAB */}
                            {consoleTab === 'metrics' && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', flex: 1, minHeight: '360px' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
                                        <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                                            Текущее потребление ресурсов выделенной ВМ «{selectedDep.vm_name}» и динамика за последний час.
                                        </span>
                                        <button className="btn btn-secondary btn-sm" onClick={() => fetchMetrics(selectedDep, false)} disabled={loadingMetrics} style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                                            <RefreshCw size={14} className={loadingMetrics ? 'spinner' : ''} /> Обновить
                                        </button>
                                    </div>

                                    {/* Live Gauges */}
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px' }}>
                                        <div className="glass-card" style={{ padding: '14px 16px' }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                                                <span className="text-muted" style={{ fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                                                    <Cpu size={14} color="var(--accent-primary)" /> Нагрузка CPU
                                                </span>
                                                <span style={{ fontSize: '1.15rem', fontWeight: 800, color: 'var(--text-heading)' }}>
                                                    {selectedIsRunning ? `${effectiveCpuPct}%` : 'Выкл.'}
                                                </span>
                                            </div>
                                            <div className="progress-track" style={{ height: '6px', marginBottom: '6px' }}>
                                                <div className="progress-fill primary" style={{ width: `${selectedIsRunning ? Math.min(100, effectiveCpuPct) : 0}%` }} />
                                            </div>
                                            <div className="text-muted" style={{ fontSize: '0.73rem' }}>
                                                Выделено: {selectedDep.cpu_cores || 2} vCPU
                                            </div>
                                        </div>

                                        <div className="glass-card" style={{ padding: '14px 16px' }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                                                <span className="text-muted" style={{ fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                                                    <HardDrive size={14} color="var(--status-success)" /> Память (ОЗУ)
                                                </span>
                                                <span style={{ fontSize: '1.15rem', fontWeight: 800, color: 'var(--text-heading)' }}>
                                                    {selectedIsRunning ? `${effectiveMemPct}%` : 'Выкл.'}
                                                </span>
                                            </div>
                                            <div className="progress-track" style={{ height: '6px', marginBottom: '6px' }}>
                                                <div className="progress-fill success" style={{ width: `${selectedIsRunning ? Math.min(100, effectiveMemPct) : 0}%` }} />
                                            </div>
                                            <div className="text-muted" style={{ fontSize: '0.73rem' }}>
                                                {selectedIsRunning
                                                    ? `${Math.round(effectiveMemMb)} МБ из ${(selectedDep.memory_gb || 2) * 1024} МБ (${selectedDep.memory_gb || 2} ГБ)`
                                                    : `Выделено: ${selectedDep.memory_gb || 2} ГБ`}
                                            </div>
                                        </div>
                                    </div>

                                    {/* Prometheus / Live History Chart */}
                                    <div className="glass-card" style={{ padding: '20px', flex: 1, display: 'flex', flexDirection: 'column', minHeight: '240px' }}>
                                        {loadingMetrics && metricsHistory.length === 0 ? (
                                            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', flex: 1 }}><div className="spinner spinner-lg" /></div>
                                        ) : !selectedIsRunning && metricsHistory.length === 0 ? (
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1, textAlign: 'center', color: 'var(--text-muted)' }}>
                                                Виртуальная машина сейчас не запущена ({getDeploymentStatusMeta(selectedDep.vm_status || selectedDep.status).label}). Запустите её, чтобы видеть график нагрузки.
                                            </div>
                                        ) : metricsHistory.length === 0 ? (
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1, textAlign: 'center', color: 'var(--text-muted)' }}>
                                                Сбор первых точек метрик виртуальной машины...
                                            </div>
                                        ) : (
                                            <div style={{ flex: 1, minHeight: '200px', width: '100%' }}>
                                                <ResponsiveContainer width="100%" height="100%">
                                                    <AreaChart data={metricsHistory} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                                                        <defs>
                                                            <linearGradient id="colorCpu" x1="0" y1="0" x2="0" y2="1">
                                                                <stop offset="5%" stopColor="var(--accent-primary)" stopOpacity={0.32}/>
                                                                <stop offset="95%" stopColor="var(--accent-primary)" stopOpacity={0}/>
                                                            </linearGradient>
                                                            <linearGradient id="colorMem" x1="0" y1="0" x2="0" y2="1">
                                                                <stop offset="5%" stopColor="var(--status-success)" stopOpacity={0.32}/>
                                                                <stop offset="95%" stopColor="var(--status-success)" stopOpacity={0}/>
                                                            </linearGradient>
                                                        </defs>
                                                        <XAxis dataKey="time" style={{ fontSize: '10px', fill: 'var(--text-muted)' }} />
                                                        <YAxis domain={[0, 100]} tickLine={false} axisLine={false} style={{ fontSize: '10px', fill: 'var(--text-muted)' }} />
                                                        <RechartsTooltip
                                                            contentStyle={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)' }}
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
                            )}

                            {/* SETTINGS / MANAGE TAB */}
                            {consoleTab === 'settings' && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                                    {isMarketplace(selectedDep) ? (
                                        <div className="glass-card" style={{ padding: '20px', borderLeft: '4px solid var(--status-info)' }}>
                                            <h3 className="section-title" style={{ fontSize: '1rem', margin: '0 0 8px 0' }}><Package size={16}/> Обновление приложения</h3>
                                            <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', margin: 0, lineHeight: '1.5' }}>
                                                Приложение установлено из маркетплейса, а не из репозитория, поэтому передеплой через <code>git pull</code> к нему не применяется. Обновлять его нужно средствами самого приложения — либо подключиться к ВМ по SSH с вкладки «Обзор».
                                            </p>
                                        </div>
                                    ) : (
                                        <div className="glass-card" style={{ padding: '20px', borderLeft: '4px solid var(--accent-primary)' }}>
                                            <h3 className="section-title" style={{ fontSize: '1rem', margin: '0 0 8px 0' }}><RefreshCw size={16}/> Переразвернуть приложение</h3>
                                            <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', margin: '0 0 16px 0', lineHeight: '1.5' }}>
                                                Система подключится к ВМ деплоя по SSH, выполнит команду <code>git pull</code> из вашей ветки, скачает свежие коммиты и перезапустит контейнеры или системную службу приложения. Во время пересборки статус переключится на «Сборка...».
                                            </p>
                                            <button className="btn btn-primary" onClick={() => handleRedeploy(selectedDep.id)} disabled={redeployingId !== null} style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                <RefreshCw size={14} className={redeployingId === selectedDep.id ? 'spinner' : ''} />
                                                {redeployingId === selectedDep.id ? 'Сборка...' : 'Переразвернуть из GitHub'}
                                            </button>
                                        </div>
                                    )}

                                    <div className="glass-card" style={{ padding: '20px', borderLeft: '4px solid var(--status-danger)' }}>
                                        <h3 className="section-title" style={{ fontSize: '1rem', margin: '0 0 8px 0', color: 'var(--status-danger)' }}><Trash2 size={16}/> Опасная зона</h3>
                                        <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', margin: '0 0 16px 0', lineHeight: '1.5' }}>
                                            Удаление деплоя полностью сотрет эту виртуальную машину со всеми локальными данными, базами данных и файлами вашего бота/приложения. Отменить это действие невозможно.
                                        </p>
                                        <button className="btn btn-danger" onClick={() => handleDelete(selectedDep.id)} style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                            <Trash2 size={14} />
                                            Удалить деплой и ВМ
                                        </button>
                                    </div>
                                </div>
                            )}

                        </div>
                    </div>
                </div>
                </Portal>
            )}

            {/* СОЗДАНИЕ НОВОГО ДЕПЛОЯ */}
            {showCreate && (
                <Portal>
                <div className="slide-over-overlay" onClick={() => setShowCreate(false)}>
                    <div className="slide-over-content" onClick={e => e.stopPropagation()}>
                        <div className="slide-over-header">
                            <h2>Новый деплой из GitHub</h2>
                            <button className="btn-close" onClick={() => setShowCreate(false)} type="button"><X size={18} /></button>
                        </div>
                        <form onSubmit={handleCreate}>
                            <div className="slide-over-body" style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
                                <div className="alert alert-info" style={{ marginBottom: 0, display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
                                    <Rocket size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                                    <span>Будет создана отдельная Ubuntu-ВМ: система склонирует репозиторий, установит окружение и запустит приложение. Публичные репозитории — без токена.</span>
                                </div>

                                <div className="input-group" style={{ marginBottom: 0 }}>
                                    <label className="input-label">Имя деплоя (a-z, 0-9, -)</label>
                                    <input className="form-control" placeholder="например: my-web-app" value={name} onChange={e => setName(e.target.value)} required />
                                </div>

                                <div className="input-group" style={{ marginBottom: 0 }}>
                                    <label className="input-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><Github size={14} /> URL репозитория</label>
                                    <input className="form-control" placeholder="https://github.com/user/repo" value={repoUrl} onChange={e => setRepoUrl(e.target.value)} required />
                                </div>

                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
                                    <div className="input-group" style={{ marginBottom: 0 }}>
                                        <label className="input-label">Ветка</label>
                                        <input className="form-control" value={branch} onChange={e => setBranch(e.target.value)} />
                                    </div>
                                    <div className="input-group" style={{ marginBottom: 0 }}>
                                        <label className="input-label">Порт приложения</label>
                                        <input type="number" className="form-control" value={appPort} onChange={e => setAppPort(e.target.value)} required />
                                    </div>
                                </div>

                                <div className="input-group" style={{ marginBottom: 0 }}>
                                    <label className="input-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><Package size={14} /> Тип стека</label>
                                    <CustomSelect value={stack} onChange={e => onStackChange(e.target.value)} options={STACKS} />
                                </div>

                                {(stack === 'custom' || stack === 'node' || stack === 'python') && (
                                    <div className="input-group" style={{ marginBottom: 0 }}>
                                        <label className="input-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                            <Terminal size={14} /> Команда запуска {stack === 'custom' ? '(обязательно)' : '(необязательно)'}
                                        </label>
                                        <input className="form-control" placeholder={stack === 'node' ? 'npm start' : stack === 'python' ? 'python3 app.py' : 'ваша команда'} value={runCommand} onChange={e => setRunCommand(e.target.value)} />
                                    </div>
                                )}

                                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', marginTop: '4px' }}>
                                    <div style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '6px' }}><Cpu size={14} /> Ресурсы выделенной ВМ</div>
                                    <Slider label="CPU" value={cpu} min={1} max={16} onChange={setCpu} suffix=" ядер" />
                                    <Slider label="RAM" value={ram} min={1} max={32} onChange={setRam} suffix=" ГБ" />
                                    <Slider label="Диск" value={disk} min={10} max={200} step={10} onChange={setDisk} suffix=" ГБ" />
                                </div>
                                {submitting && (
                                    <OperationProgressBar
                                        active={true}
                                        label="Резервирование ресурсов и создание выделенной ВМ..."
                                    />
                                )}
                            </div>
                            <div className="slide-over-actions">
                                <button type="button" className="btn btn-secondary" onClick={() => setShowCreate(false)} disabled={submitting}>Отмена</button>
                                <button type="submit" className="btn btn-primary" disabled={submitting}>
                                    {submitting ? <span className="spinner" /> : <><Rocket size={14} /> Развернуть</>}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
                </Portal>
            )}
        </div>
    );
}

function Slider({ label, value, min, max, step = 1, onChange, suffix }) {
    return (
        <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
                <span className="input-label">{label}</span>
                <span style={{ fontWeight: 600, color: 'var(--accent-primary)' }}>{value}{suffix}</span>
            </div>
            <input type="range" min={min} max={max} step={step} value={value} onChange={e => onChange(parseInt(e.target.value))} style={{ width: '100%' }} />
        </div>
    );
}
