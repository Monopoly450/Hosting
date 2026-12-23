import React, { useState, useEffect } from 'react';
import { Globe, Plus, Trash2, X, ShieldCheck, RefreshCw, Copy, Check, AlertTriangle, ExternalLink, Wand2, Edit3, Key } from 'lucide-react';
import Portal from './Portal';
import CustomSelect from './CustomSelect';
import OperationProgressBar from './OperationProgressBar';
import {
    collectAvailableZones,
    buildOccupiedDomainsMap,
    splitPastedInputForZones,
    validateDomainDraft,
} from '../utils/domainForm';

export default function DomainsPanel({ focusTarget }) {
    const isAdmin = localStorage.getItem('aegis_role') === 'admin';
    const [status, setStatus] = useState(null);
    const [dnsZones, setDnsZones] = useState([]);
    const [domains, setDomains] = useState([]);
    const [deployments, setDeployments] = useState([]);
    const [vms, setVms] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [showAdd, setShowAdd] = useState(false);
    const [busy, setBusy] = useState(false);
    const [verifying, setVerifying] = useState(null);
    const [retryingSsl, setRetryingSsl] = useState('');
    const [copied, setCopied] = useState('');

    // Форма. Цель — ОДНО поле вида "vm:12" / "deployment:3": раньше их было
    // два (сначала тип, потом объект), плюс обязательный порт для ВМ —
    // четыре поля там, где по смыслу нужен один домен. Порт теперь
    // определяет бэкенд по шаблону ВМ (см. domains.default_target_port).
    const [subPrefix, setSubPrefix] = useState('');
    const [selectedZone, setSelectedZone] = useState('');
    const [target, setTarget] = useState('');
    const [port, setPort] = useState('');
    const [showPort, setShowPort] = useState(false);

    const [showSystemModal, setShowSystemModal] = useState(false);
    const [sysForm, setSysForm] = useState({
        panel_domain: '',
        mail_domain: '',
        storage_domain: '',
        rabbitmq_domain: '',
        acme_email: '',
        dns_provider: 'timeweb',
        dns_token: '',
    });
    const [sysNotice, setSysNotice] = useState('');

    const headers = () => ({
        'Authorization': `Bearer ${localStorage.getItem('aegis_admin_token') || ''}`,
        'Content-Type': 'application/json',
    });

    const fetchAll = async () => {
        try {
            const [sRes, dRes, depRes, vRes, zRes] = await Promise.all([
                fetch('/api/domains/status', { headers: headers() }),
                fetch('/api/domains', { headers: headers() }),
                fetch('/api/deployments', { headers: headers() }),
                fetch('/api/vms', { headers: headers() }),
                fetch('/api/dns-zones', { headers: headers() }).catch(() => null),
            ]);
            setStatus(sRes.ok ? await sRes.json() : null);
            if (zRes && zRes.ok) {
                setDnsZones(await zRes.json());
            }
            if (!dRes.ok) throw new Error((await dRes.json()).detail || 'Ошибка загрузки доменов');
            setDomains(await dRes.json());
            setDeployments(depRes.ok ? await depRes.json() : []);
            setVms(vRes.ok ? await vRes.json() : []);
            setError('');
        } catch (e) { setError(e.message); } finally { setLoading(false); }
    };

    useEffect(() => { fetchAll(); }, []);

    useEffect(() => {
        if (loading || !focusTarget || focusTarget.kind !== 'domain') return;
        const found = domains.find(d =>
            (focusTarget.rawId && Number(d.id) === Number(focusTarget.rawId)) ||
            d.domain === focusTarget.name
        );
        if (found) {
            const el = document.getElementById(`hd-focus-dom-${found.id}`);
            if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    }, [loading, domains, focusTarget?.ts]);

    // Пока хоть один клиентский или служебный домен ещё не получил подтверждённый
    // DNS и готовый SSL-сертификат Let's Encrypt, обновляемся автоматически.
    const pendingClient = domains.some(d => !(d.dns_ok && d.ownership_ok && d.ssl_ok) && d.ssl_status !== 'error');
    const pendingSystem = Boolean(status?.has_dns_token) && (status?.system_services || []).some(
        s => s.domain && !s.ssl_ok && s.ssl_status !== 'error'
    );
    const pending = pendingClient || pendingSystem;
    useEffect(() => {
        if (!pending) return;
        const t = setInterval(fetchAll, 8000);
        return () => clearInterval(t);
    }, [pending]);

    const auto = !!status?.dns_automation;
    const availableZones = collectAvailableZones(status, dnsZones);
    const occupiedMap = buildOccupiedDomainsMap(domains, status);

    useEffect(() => {
        if (availableZones.length > 0 && (!selectedZone || !availableZones.includes(selectedZone))) {
            setSelectedZone(availableZones[0]);
        }
    }, [availableZones.join('|'), selectedZone]);

    const draftValidation = validateDomainDraft(subPrefix, selectedZone, availableZones, occupiedMap);

    const handleSubPrefixChange = (rawVal) => {
        const parsed = splitPastedInputForZones(rawVal, selectedZone, availableZones);
        setSubPrefix(parsed.prefix);
        if (parsed.zone && parsed.zone !== selectedZone) {
            setSelectedZone(parsed.zone);
        }
    };

    const openAddModal = () => {
        setSubPrefix('');
        if (availableZones.length > 0 && (!selectedZone || !availableZones.includes(selectedZone))) {
            setSelectedZone(availableZones[0]);
        }
        setShowAdd(true);
    };

    const addDomain = async (e) => {
        e.preventDefault();
        if (!draftValidation.valid || !draftValidation.fullDomain) {
            if (draftValidation.error) alert(`Ошибка: ${draftValidation.error}`);
            return;
        }
        setBusy(true);
        try {
            const [targetType, targetId] = target.split(':');
            const body = { domain: draftValidation.fullDomain, target_type: targetType, target_id: parseInt(targetId) };
            if (port) body.target_port = parseInt(port);
            const res = await fetch('/api/domains', { method: 'POST', headers: headers(), body: JSON.stringify(body) });
            const data = await res.json();
            if (!res.ok) throw new Error(data.detail || 'Ошибка');
            setShowAdd(false); setSubPrefix(''); setTarget(''); setPort(''); setShowPort(false);
            if (data.auto) {
                alert(`Готово, дальше всё само.\n\n${data.auto_detail}\n\n`
                    + `DNS-записи разойдутся за минуту-другую, после чего домен подтвердится и `
                    + `Caddy выпустит сертификат. Страница обновляется сама.`);
            } else if (data.auto_detail) {
                alert(`Домен добавлен, но записи в DNS создать не удалось:\n${data.auto_detail}\n\n`
                    + `Создайте их вручную — они показаны в таблице.`);
            }
            fetchAll();
        } catch (e) { alert(`Ошибка: ${e.message}`); } finally { setBusy(false); }
    };

    const verify = async (id) => {
        setVerifying(id);
        try {
            const res = await fetch(`/api/domains/${id}/verify`, { method: 'POST', headers: headers() });
            const data = await res.json();
            if (!res.ok) throw new Error(data.detail || 'Ошибка');
            // С автонастройкой записи уже созданы панелью — предлагать
            // создать их руками было бы враньём: делать пользователю нечего,
            // кроме как подождать, пока их увидят публичные резолверы. Ровно
            // на этом обжигались: жмёшь «Проверить» через несколько секунд
            // после добавления и получаешь инструкцию сделать то, что уже
            // сделано.
            if (!data.ownership_ok || !data.dns_ok) {
                const what = !data.ownership_ok ? 'TXT-запись подтверждения' : 'A-запись';
                if (data.auto_error) {
                    alert(`Не удалось автоматически создать DNS-записи у провайдера:\n${data.auto_error}\n\n`
                        + `Проверьте права и актуальность токена DNS или создайте записи вручную.`);
                } else if (auto) {
                    alert(`${what} ещё не разошлась по DNS.\n\n`
                        + `Панель уже создала её в вашей зоне — делать ничего не нужно. `
                        + `Обычно это занимает до минуты; проверка повторится сама, `
                        + `страница обновится.`);
                } else if (!data.ownership_ok) {
                    alert(`Владение доменом не подтверждено: ${data.ownership_detail}\n\n`
                        + `Создайте TXT-запись:\n${data.challenge_record}\nсо значением:\n${data.verification_token}\n\n`
                        + `Затем повторите проверку (изменения DNS могут идти до нескольких часов).`);
                } else {
                    alert(`DNS ещё не готов: ${data.detail}\n\nСоздайте A-запись на ${data.expected_ip} и повторите.`);
                }
            } else if (data.ssl_ok) {
                setSysNotice(`SSL-сертификат подтверждён: ${data.ssl_detail || 'сайт готов к работе по HTTPS'}.`);
            } else if (data.ssl_status === 'error') {
                alert(`DNS подтверждён, но при выпуске SSL-сертификата возникла ошибка:\n\n${data.ssl_detail}`);
            } else {
                setSysNotice(data.ssl_detail || 'DNS подтверждён. Прокси Caddy выпускает SSL-сертификат Let\'s Encrypt (обычно 2–3 минуты)...');
            }
            fetchAll();
        } catch (e) { alert(`Ошибка: ${e.message}`); } finally { setVerifying(null); }
    };

    const remove = async (id) => {
        if (!confirm('Удалить домен? Сертификат перестанет обновляться, маршрут будет убран.')) return;
        try {
            const res = await fetch(`/api/domains/${id}`, { method: 'DELETE', headers: headers() });
            if (!res.ok) throw new Error((await res.json()).detail || 'Ошибка');
            fetchAll();
        } catch (e) { alert(`Ошибка: ${e.message}`); }
    };

    const reapply = async () => {
        setBusy(true);
        try {
            const res = await fetch('/api/domains/reapply', { method: 'POST', headers: headers() });
            const data = await res.json();
            if (!res.ok) throw new Error(data.detail || 'Ошибка');
            alert(data.applied ? `Конфиг применён, сайтов: ${data.sites}` : `Не применён: ${data.reason}`);
            fetchAll();
        } catch (e) { alert(`Ошибка: ${e.message}`); } finally { setBusy(false); }
    };

    const retrySsl = async (domainName, domainId = null) => {
        if (!domainName) return;
        setRetryingSsl(domainName);
        setSysNotice('');
        try {
            const res = await fetch('/api/domains/retry-ssl', {
                method: 'POST',
                headers: headers(),
                body: JSON.stringify({
                    domain: domainName,
                    ...(domainId != null ? { domain_id: domainId } : {}),
                }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.detail || 'Не удалось перезапустить выпуск SSL');
            if (data.ssl_status === 'error') {
                alert(data.ssl_detail || 'Ошибка выпуска SSL');
            } else if (data.ssl_ok) {
                setSysNotice(`SSL-сертификат для ${domainName} активен (${data.ssl_detail || 'HTTPS готов'}).`);
            } else {
                setSysNotice(data.ssl_detail || `Выпуск SSL для ${domainName} перезапущен. Ожидание Let's Encrypt занимает 2–3 минуты.`);
            }
            await fetchAll();
        } catch (e) {
            alert(`Ошибка: ${e.message}`);
        } finally {
            setRetryingSsl('');
        }
    };

    const openSystemModal = () => {
        setSysForm({
            panel_domain: status?.panel_domain || '',
            mail_domain: status?.mail_domain || '',
            storage_domain: status?.storage_domain || '',
            rabbitmq_domain: status?.rabbitmq_domain || '',
            acme_email: status?.acme_email || '',
            dns_provider: status?.dns_provider || 'timeweb',
            dns_token: '',
        });
        setShowSystemModal(true);
    };

    const saveSystemDomains = async (e) => {
        if (e) e.preventDefault();
        setBusy(true);
        setSysNotice('');
        try {
            const payload = e
                ? {
                    panel_domain: sysForm.panel_domain,
                    mail_domain: sysForm.mail_domain,
                    storage_domain: sysForm.storage_domain,
                    rabbitmq_domain: sysForm.rabbitmq_domain,
                    acme_email: sysForm.acme_email,
                    dns_provider: sysForm.dns_provider,
                    ...(sysForm.dns_token.trim() ? { dns_token: sysForm.dns_token.trim() } : {}),
                }
                : {};
            const res = await fetch('/api/domains/sync-system', {
                method: 'POST',
                headers: headers(),
                body: JSON.stringify(payload),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.detail || 'Ошибка синхронизации служебных доменов');
            setShowSystemModal(false);
            const parts = [];
            if (data.steps?.length) parts.push(data.steps.join('; '));
            if (data.zones_imported) parts.push(`импортировано зон в «DNS-зоны»: ${data.zones_imported}`);
            if (data.caddy?.applied) parts.push(`прокси Caddy обновлён (сайтов: ${data.caddy.sites})`);
            if (data.errors?.length) parts.push(`предупреждения: ${data.errors.join('; ')}`);
            setSysNotice(parts.join(' · ') || 'Настройки .env и DNS успешно синхронизированы.');
            await fetchAll();
        } catch (err) {
            alert(`Ошибка: ${err.message}`);
        } finally {
            setBusy(false);
        }
    };

    const copy = (v, k) => { navigator.clipboard.writeText(v); setCopied(k); setTimeout(() => setCopied(''), 1500); };

    const badge = (d) => {
        if (d.dns_ok && d.ownership_ok) {
            if (d.ssl_ok) {
                return (
                    <span
                        className="badge"
                        style={{ background: 'rgba(48,164,108,0.15)', color: 'var(--status-success)', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                        title="DNS подтверждён, доверенный SSL-сертификат Let's Encrypt выпущен и проверен на порту 443"
                    >
                        <ShieldCheck size={12} /> SSL активен · HTTPS готов
                    </span>
                );
            }
            if (d.ssl_status === 'error') {
                return (
                    <span
                        className="badge"
                        style={{ background: 'var(--status-danger-bg)', color: 'var(--status-danger)', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                        title={d.ssl_error || 'Ошибка получения SSL-сертификата в прокси Caddy'}
                    >
                        <AlertTriangle size={12} /> Ошибка выпуска SSL
                    </span>
                );
            }
            return (
                <span
                    className="badge"
                    style={{ background: 'rgba(59,130,246,0.15)', color: '#60a5fa', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
                    title={d.ssl_error || 'DNS подтверждён. Caddy выпускает сертификат Let\'s Encrypt (ожидание DNS-01 обычно занимает 2–3 минуты)'}
                >
                    <span className="spinner" style={{ width: 11, height: 11 }} /> DNS ок · Выпуск SSL...
                </span>
            );
        }
        // С автонастройкой записи уже созданы — остаётся дождаться, пока их
        // увидят публичные резолверы (если только API провайдера не вернул ошибку).
        const hasAutoErr = Boolean(d.auto_error);
        const text = hasAutoErr
            ? 'ошибка создания DNS-записей'
            : (auto
                ? 'ждём распространения DNS'
                : (!d.ownership_ok ? 'нужна TXT-запись' : 'ожидает A-запись'));
        const hint = hasAutoErr
            ? d.auto_error
            : (auto
                ? 'Записи уже созданы панелью. Ждём, пока их увидят публичные резолверы — обычно до минуты.'
                : (d.last_error || 'Проверка DNS ещё не прошла'));
        const badgeStyle = hasAutoErr
            ? { background: 'var(--status-danger-bg)', color: 'var(--status-danger)', display: 'inline-flex', alignItems: 'center', gap: '4px' }
            : { background: 'rgba(245,166,35,0.15)', color: '#f5a623', display: 'inline-flex', alignItems: 'center', gap: '4px' };
        return <span className="badge" title={hint} style={badgeStyle}>{(auto && !hasAutoErr) ? <span className="spinner" style={{ width: 11, height: 11 }} /> : <AlertTriangle size={12} />} {text}</span>;
    };

    // Шапка рисуется и во время загрузки. Раньше здесь был ранний return
    // с одним спиннером: пока данные ехали, шапки не было вовсе, а потом
    // она появлялась и весь контент прыгал вниз. Со стороны это выглядело
    // как «панель разного размера на разных вкладках».
    const header = (
        <div className="panel-header">
            <div>
                <p className="panel-subtitle">Привяжите свой домен — сертификат Let's Encrypt выпустится автоматически</p>
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
                {isAdmin && <button className="btn btn-secondary btn-sm" onClick={reapply} disabled={busy || loading}><RefreshCw size={14} /> Переприменить</button>}
                <button className="btn btn-primary btn-sm" onClick={openAddModal} disabled={loading}><Plus size={14} /> Добавить домен</button>
            </div>
        </div>
    );

    if (loading) return <div className="panel-container">{header}<div className="panel-loading"><div className="spinner spinner-lg" /></div></div>;

    return (
        <div className="panel-container">
            {header}

            {busy && (
                <OperationProgressBar
                    active={true}
                    label="Синхронизация DNS-записей и перегенерация маршрутов прокси Caddy..."
                    style={{ marginBottom: '16px' }}
                />
            )}

            {error && <div className="alert alert-danger">{error}</div>}

            {/* Инструкция по DNS */}
            <div className="glass-card" style={{ marginBottom: '20px' }}>
                <div className="section-title">{auto ? <Wand2 size={16} /> : <Globe size={16} />} Как подключить домен</div>
                {auto ? (
                    <>
                        <p className="text-muted" style={{ fontSize: '0.85rem' }}>
                            Просто введите домен — остальное панель сделает сама. У неё есть API-токен
                            <b> {status.dns_provider_label}</b>, поэтому обе нужные записи (TXT для подтверждения
                            владения и A на этот сервер) она создаст в вашей зоне без вашего участия, дождётся
                            их распространения и включит домен в прокси. Сертификат Let's Encrypt выпустится следом.
                        </p>
                        <p className="text-muted" style={{ fontSize: '0.78rem', marginTop: '8px' }}>
                            Домен должен быть в том же аккаунте {status.dns_provider_label}, что и токен —
                            иначе записи создать не выйдет, и панель покажет их для ручного добавления.
                        </p>
                    </>
                ) : (
                    <>
                        <p className="text-muted" style={{ fontSize: '0.85rem' }}>
                            Нужны <b>две записи</b>. TXT подтверждает, что домен принадлежит вам (без неё чужой домен
                            можно было бы увести на свою ВМ), A — направляет трафик на этот сервер.
                            После успешной проверки сертификат выпустится автоматически (порты 80 и 443 должны быть открыты снаружи).
                        </p>
                        <div className="copy-field">
                            <code style={{ fontFamily: 'var(--font-mono)' }}>A  @  →  {status?.host_ip || '—'}</code>
                            <button className="btn-icon" onClick={() => copy(status?.host_ip || '', 'ip')}>{copied === 'ip' ? <Check size={16} color="var(--status-success)" /> : <Copy size={16} />}</button>
                        </div>
                        <p className="text-muted" style={{ fontSize: '0.78rem', marginTop: '8px' }}>
                            TXT-запись для подтверждения владения индивидуальна для каждого домена — она показана в таблице ниже.
                        </p>
                        <p className="text-muted" style={{ fontSize: '0.78rem', marginTop: '8px' }}>
                            Всё это может делаться само: добавьте в <code>.env</code> API-токен вашего DNS-провайдера
                            (<code>TIMEWEB_DNS_API_TOKEN</code> или <code>CLOUDFLARE_DNS_API_TOKEN</code>) — или запустите
                            <code style={{ margin: '0 4px' }}>sudo bash scripts/add-domain.sh</code> на сервере.
                        </p>
                    </>
                )}

                {status?.host_ip_is_private && (
                    <div className="alert alert-danger" style={{ marginTop: '12px', display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
                        <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                        <div style={{ fontSize: '0.84rem' }}>
                            <b>Адрес {status.host_ip} — локальный, из интернета он недоступен.</b>
                            <p style={{ margin: '6px 0 0' }}>
                                {auto
                                    ? <>Сертификат это не ломает: подтверждение идёт через DNS ({status.dns_provider_label}),
                                        а не через обращение к порту 80 снаружи. Но сам сайт по такому адресу
                                        откроется только из вашей сети.</>
                                    : <>Let's Encrypt проверяет домен, обращаясь к порту 80 извне, поэтому сертификат
                                        на такой адрес выпустить не получится, а неудачные попытки расходуют лимиты.</>}
                            </p>
                            <p style={{ margin: '6px 0 0' }}>
                                <b>Чтобы сайт открывался из интернета</b>, есть два пути:
                            </p>
                            <p style={{ margin: '6px 0 0' }}>
                                1. <b>Cloudflare Tunnel</b> — сервер сам подключается к Cloudflare, порты на роутере
                                открывать не нужно. Запустите на сервере
                                <code style={{ margin: '0 4px' }}>sudo bash scripts/add-domain.sh</code>
                                и введите токен туннеля.
                            </p>
                            <p style={{ margin: '6px 0 0' }}>
                                2. <b>«Белый» IP за NAT</b> — пропишите его в переменной
                                <code style={{ margin: '0 4px' }}>AEGIS_HOST_IP</code> и настройте на роутере
                                проброс портов 80 и 443 на этот сервер. Тогда A-запись должна указывать
                                на публичный адрес.
                            </p>
                        </div>
                    </div>
                )}
                {status && !status.running && (
                    <div className="alert alert-danger" style={{ marginTop: '10px', display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
                        <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                        <span>{status.docker ? 'Прокси Caddy ещё не запущен — он поднимется при первой успешной проверке домена.' : 'Docker на хосте недоступен, прокси запустить нельзя.'}</span>
                    </div>
                )}
                {status && !status.acme_email && (
                    <p className="text-muted" style={{ fontSize: '0.76rem', marginTop: '8px' }}>
                        Совет: задайте переменную окружения <code>ACME_EMAIL</code> — Let's Encrypt будет присылать уведомления об истечении сертификатов.
                    </p>
                )}
            </div>

            {sysNotice && (
                <div className="alert alert-success" style={{ marginBottom: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
                    <span>{sysNotice}</span>
                    <button type="button" className="btn-close" onClick={() => setSysNotice('')}><X size={16} /></button>
                </div>
            )}

            {/* Домены служебных сервисов хоста (из .env / мастера install.sh) */}
            {(isAdmin || (status?.system_services || []).some(s => s.domain)) && (
                <div className="glass-card" style={{ marginBottom: '20px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginBottom: '12px' }}>
                        <div className="section-title" style={{ marginBottom: 0 }}>
                            <Key size={16} /> Служебные домены установки и токен DNS (.env)
                        </div>
                        {isAdmin && (
                            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                <button type="button" className="btn btn-secondary btn-sm" onClick={() => saveSystemDomains(null)} disabled={busy}>
                                    <RefreshCw size={14} /> Синхронизировать с Timeweb
                                </button>
                                <button type="button" className="btn btn-primary btn-sm" onClick={openSystemModal} disabled={busy}>
                                    <Edit3 size={14} /> Изменить домены и токен (.env)
                                </button>
                            </div>
                        )}
                    </div>

                    {isAdmin && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '12px', fontSize: '0.82rem' }}>
                            <span className="text-muted">Токен DNS для ACME DNS-01:</span>
                            {status?.has_dns_token ? (
                                <span className="badge badge-success">
                                    <span className="status-dot" />
                                    {status.dns_provider_label || 'Timeweb Cloud'} ({status.masked_dns_token}{status.dns_token_source === 'db' ? ' · из «DNS-зоны»' : ' · .env'})
                                </span>
                            ) : (
                                <span className="badge badge-warning">
                                    <span className="status-dot" />
                                    Токен не задан — нажмите «Изменить домены и токен (.env)»
                                </span>
                            )}
                        </div>
                    )}

                    {(status?.system_services || []).some(s => s.domain) ? (
                        <div className="table-responsive">
                            <table className="table">
                                <thead>
                                    <tr>
                                        <th>Сервис хоста</th>
                                        <th>Привязанный домен</th>
                                        <th>Статус SSL / TLS</th>
                                        {isAdmin && <th style={{ textAlign: 'right' }}></th>}
                                    </tr>
                                </thead>
                                <tbody>
                                    {(status?.system_services || []).filter(s => s.domain).map(s => (
                                        <tr key={s.key}>
                                            <td style={{ textTransform: 'capitalize', fontWeight: 600 }}>{s.label}</td>
                                            <td>
                                                {s.ssl_ok ? (
                                                    <a
                                                        href={`https://${s.domain}`}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontFamily: 'var(--font-mono)' }}
                                                    >
                                                        https://{s.domain} <ExternalLink size={12} />
                                                    </a>
                                                ) : (
                                                    <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }} title="Ссылка станет кликабельной после выпуска SSL-сертификата">
                                                        https://{s.domain}
                                                    </span>
                                                )}
                                            </td>
                                            <td>
                                                {s.ssl_ok ? (
                                                    <span className="badge badge-success" title={s.ssl_detail || ''}><ShieldCheck size={12} /> SSL активен (HTTPS)</span>
                                                ) : !status?.has_dns_token ? (
                                                    <span className="badge badge-warning"><span className="status-dot" />Ожидает токен DNS</span>
                                                ) : s.ssl_status === 'error' ? (
                                                    <div>
                                                        <span className="badge badge-danger" title={s.ssl_detail || ''}><AlertTriangle size={12} /> Ошибка выпуска SSL</span>
                                                        {s.ssl_detail && <div style={{ fontSize: '0.72rem', color: 'var(--status-danger)', marginTop: '4px' }}>{s.ssl_detail}</div>}
                                                    </div>
                                                ) : (
                                                    <span className="badge" style={{ background: 'rgba(59,130,246,0.15)', color: '#60a5fa', display: 'inline-flex', alignItems: 'center', gap: '5px' }} title={s.ssl_detail || ''}>
                                                        <span className="spinner" style={{ width: 11, height: 11 }} /> Выпуск SSL ({status.dns_provider_label || 'Timeweb'})...
                                                    </span>
                                                )}
                                            </td>
                                            {isAdmin && (
                                                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                                                    <button
                                                        type="button"
                                                        className={s.ssl_status === 'error' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
                                                        onClick={() => retrySsl(s.domain)}
                                                        disabled={busy || retryingSsl === s.domain || !status?.has_dns_token}
                                                        title="Сбросить ожидание ACME в прокси Caddy и заново запустить выпуск SSL-сертификата"
                                                    >
                                                        {retryingSsl === s.domain ? (
                                                            <><span className="spinner" style={{ width: 12, height: 12 }} /> Перезапуск...</>
                                                        ) : (
                                                            <><RefreshCw size={14} /> Перезапустить</>
                                                        )}
                                                    </button>
                                                </td>
                                            )}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <p className="text-muted" style={{ fontSize: '0.84rem', margin: 0 }}>
                            Служебные домены для самой панели, почты (Roundcube), хранилища (MinIO) и очереди (RabbitMQ) пока не заданы.
                        </p>
                    )}
                </div>
            )}

            {domains.length === 0 ? (
                <div className="glass-card" style={{ textAlign: 'center', padding: '48px 20px' }}>
                    <Globe size={44} style={{ color: 'var(--text-muted)', marginBottom: '12px' }} />
                    <h3 className="section-title" style={{ justifyContent: 'center' }}>Доменов ВМ и приложений пока нет</h3>
                    <p className="text-muted">Добавьте свой домен и направьте его на развёрнутое приложение или виртуальную машину.</p>
                </div>
            ) : (
                <div className="table-responsive">
                    <table className="table">
                        <thead><tr><th>Домен</th><th>Куда ведёт</th><th>Порт</th><th>Статус</th><th></th></tr></thead>
                        <tbody>
                            {domains.map(d => {
                                const isFocused =
                                    focusTarget?.kind === 'domain' &&
                                    ((focusTarget.rawId && Number(d.id) === Number(focusTarget.rawId)) ||
                                        d.domain === focusTarget.name);
                                return (
                                <tr
                                    key={d.id}
                                    id={`hd-focus-dom-${d.id}`}
                                    style={isFocused ? { outline: '2px solid var(--accent-primary)', background: 'var(--accent-primary-light)' } : undefined}
                                >
                                    <td style={{ fontWeight: 600 }}>
                                        {d.dns_ok && d.ownership_ok && d.ssl_ok
                                            ? <a href={d.url} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>{d.domain} <ExternalLink size={12} /></a>
                                            : (
                                                <span
                                                    title={d.dns_ok && d.ownership_ok
                                                        ? 'DNS подтверждён. Ссылка станет активной сразу после выпуска SSL-сертификата (иначе браузер выдаст SSL_PROTOCOL_ERROR)'
                                                        : 'Ожидается подтверждение DNS и выпуск SSL-сертификата'}
                                                    style={{ color: 'var(--text-primary)' }}
                                                >
                                                    {d.domain}
                                                </span>
                                            )}
                                    </td>
                                    <td style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                                        {d.target_type === 'deployment'
                                            ? (deployments.find(x => x.id === d.target_id)?.name || `деплой #${d.target_id}`)
                                            : (vms.find(x => x.id === d.target_id)?.name || `ВМ #${d.target_id}`)}
                                    </td>
                                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem' }}>{d.target_port}</td>
                                    <td>
                                        {badge(d)}
                                        {!(d.ownership_ok && d.dns_ok && d.ssl_ok) && d.ssl_status !== 'error' && !d.auto_error && (
                                            <div style={{ marginTop: '8px', maxWidth: '280px' }}>
                                                <OperationProgressBar
                                                    active={true}
                                                    progress={
                                                        verifying === d.id
                                                            ? null
                                                            : (d.ownership_ok && d.dns_ok ? 82 : (d.ownership_ok ? 55 : 28))
                                                    }
                                                    label={
                                                        verifying === d.id
                                                            ? 'Проверка DNS и TLS-сертификата...'
                                                            : (d.ownership_ok && d.dns_ok
                                                                ? 'Выпуск SSL Let\'s Encrypt (2–3 мин)...'
                                                                : (d.ownership_ok ? 'Ожидание A-записи DNS' : 'Ожидание TXT и A-записи'))
                                                    }
                                                    compact={true}
                                                    height={5}
                                                />
                                            </div>
                                        )}
                                        {!(d.ownership_ok && d.dns_ok) && d.auto_error && (
                                            <div style={{ marginTop: '6px', maxWidth: '380px', fontSize: '0.75rem', color: 'var(--status-danger)', lineHeight: 1.35 }}>
                                                {d.auto_error}
                                            </div>
                                        )}
                                        {d.ownership_ok && d.dns_ok && d.ssl_status === 'error' && d.ssl_error && (
                                            <div style={{ marginTop: '6px', maxWidth: '380px', fontSize: '0.75rem', color: 'var(--status-danger)', lineHeight: 1.35 }}>
                                                {d.ssl_error}
                                            </div>
                                        )}
                                        {(!auto || d.auto_error) && !d.ownership_ok && d.verification_token && (
                                            <div style={{ marginTop: '6px' }}>
                                                <div className="text-muted" style={{ fontSize: '0.7rem' }}>TXT {d.challenge_record}</div>
                                                <div className="copy-field" style={{ marginTop: '2px' }}>
                                                    <code style={{ fontFamily: 'var(--font-mono)', fontSize: '0.7rem' }}>{d.verification_token}</code>
                                                    <button className="btn-icon" onClick={() => copy(d.verification_token, `t${d.id}`)}>{copied === `t${d.id}` ? <Check size={14} color="var(--status-success)" /> : <Copy size={14} />}</button>
                                                </div>
                                            </div>
                                        )}
                                        {/* Сырой текст ошибки резолвера под
                                            бейджем не показываем: «The DNS
                                            query name does not exist» — это
                                            не ошибка пользователя и не его
                                            задача, а нормальное промежуточное
                                            состояние, пока запись расходится.
                                            Действий она не подсказывает, а
                                            выглядит как поломка. Текст
                                            остался в подсказке самого бейджа
                                            (title) — для диагностики. */}
                                    </td>
                                    <td>
                                        <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                                            {!d.ssl_ok && (d.ssl_status === 'error' || (d.dns_ok && d.ownership_ok)) && (
                                                <button
                                                    type="button"
                                                    className={d.ssl_status === 'error' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
                                                    onClick={() => retrySsl(d.domain, d.id)}
                                                    disabled={retryingSsl === d.domain || verifying === d.id}
                                                    title="Сбросить ожидание ACME и перезапустить выпуск SSL-сертификата"
                                                >
                                                    {retryingSsl === d.domain ? <span className="spinner" style={{ width: 12, height: 12 }} /> : <><RefreshCw size={14} /> Перезапустить</>}
                                                </button>
                                            )}
                                            <button className="btn btn-secondary btn-sm" onClick={() => verify(d.id)} disabled={verifying === d.id}>
                                                {verifying === d.id ? <span className="spinner" /> : <><ShieldCheck size={14} /> Проверить</>}
                                            </button>
                                            <button className="btn-icon" title="Удалить" onClick={() => remove(d.id)}><Trash2 size={14} style={{ color: '#e5484d' }} /></button>
                                        </div>
                                    </td>
                                </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}

            {showAdd && (
                <Portal>
                    <div className="modal-overlay" onClick={() => setShowAdd(false)}>
                        <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '500px' }}>
                            <div className="modal-header"><h2>Добавить домен</h2><button className="btn-close" onClick={() => setShowAdd(false)} type="button"><X size={18} /></button></div>
                            <form onSubmit={addDomain}>
                                <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                                    <div className="input-group" style={{ marginBottom: 0 }}>
                                        <label className="input-label">Домен</label>
                                        {availableZones.length > 0 ? (
                                            <>
                                                <div style={{ display: 'grid', gridTemplateColumns: '1fr auto minmax(180px, 48%)', gap: '8px', alignItems: 'center' }}>
                                                    <input
                                                        className="form-control"
                                                        value={subPrefix}
                                                        onChange={e => handleSubPrefixChange(e.target.value)}
                                                        placeholder="app (или @)"
                                                        style={draftValidation.error ? { borderColor: 'var(--status-danger)' } : undefined}
                                                        required
                                                        autoFocus
                                                    />
                                                    <span style={{ color: 'var(--text-muted)', fontWeight: 700, fontFamily: 'var(--font-mono)', userSelect: 'none' }}>
                                                        {subPrefix.trim() === '@' ? '' : '.'}
                                                    </span>
                                                    <CustomSelect
                                                        value={selectedZone}
                                                        onChange={e => setSelectedZone(e.target.value)}
                                                        placeholder="— выберите домен —"
                                                        options={availableZones.map(z => ({ value: z, label: z }))}
                                                    />
                                                </div>
                                                {draftValidation.error ? (
                                                    <div style={{ marginTop: '6px', fontSize: '0.76rem', color: 'var(--status-danger)', display: 'flex', alignItems: 'flex-start', gap: '6px', lineHeight: 1.35 }}>
                                                        <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: '2px' }} />
                                                        <span>{draftValidation.error}</span>
                                                    </div>
                                                ) : draftValidation.valid && draftValidation.fullDomain ? (
                                                    <div style={{ marginTop: '6px', fontSize: '0.76rem', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                        <Check size={13} color="var(--status-success)" style={{ flexShrink: 0 }} />
                                                        <span>Будет привязан: <code style={{ fontFamily: 'var(--font-mono)' }}>https://{draftValidation.fullDomain}</code></span>
                                                    </div>
                                                ) : (
                                                    <div className="text-muted" style={{ marginTop: '6px', fontSize: '0.74rem' }}>
                                                        Введите имя поддомена (например, <code>app</code>) и выберите подключённый базовый домен из списка.
                                                    </div>
                                                )}
                                            </>
                                        ) : (
                                            <div className="alert alert-danger" style={{ margin: 0, fontSize: '0.8rem', display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
                                                <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
                                                <span>
                                                    Нет подключённых доменных зон. Сначала добавьте доменную зону во вкладке «DNS-зоны» или укажите API-токен DNS-провайдера в блоке «Служебные домены установки».
                                                </span>
                                            </div>
                                        )}
                                    </div>
                                    {/* Один список вместо «тип» + «объект»: тип
                                        однозначно следует из выбранной цели. */}
                                    <div className="input-group" style={{ marginBottom: 0 }}>
                                        <label className="input-label">Куда направить</label>
                                        <CustomSelect
                                            value={target}
                                            onChange={e => setTarget(e.target.value)}
                                            placeholder="— выберите —"
                                            options={[
                                                ...deployments.map(x => ({
                                                    value: `deployment:${x.id}`,
                                                    label: `Приложение: ${x.name} (порт ${x.app_port})`,
                                                })),
                                                ...vms.filter(v => v.id).map(x => ({
                                                    value: `vm:${x.id}`,
                                                    label: `ВМ: ${x.name}${x.app_int_port ? ` (порт ${x.app_int_port})` : ''}`,
                                                })),
                                            ]}
                                        />
                                    </div>
                                    {/* Порт убран из основной формы: бэкенд берёт
                                        его у шаблона ВМ (Grafana 3000, Portainer
                                        9000) или у деплоя. Раньше для ВМ он был
                                        обязателен, и надо было помнить его
                                        наизусть. */}
                                    {showPort ? (
                                        <div className="input-group" style={{ marginBottom: 0 }}>
                                            <label className="input-label">Внутренний порт</label>
                                            <input type="number" className="form-control" value={port}
                                                   onChange={e => setPort(e.target.value)}
                                                   placeholder="например 8080" min="1" max="65535" autoFocus />
                                        </div>
                                    ) : (
                                        <button type="button" className="btn-link" onClick={() => setShowPort(true)}
                                                style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer',
                                                         color: 'var(--accent-primary)', fontSize: '0.78rem', textAlign: 'left' }}>
                                            Указать порт вручную
                                        </button>
                                    )}
                                </div>
                                <div className="modal-actions">
                                    <button type="button" className="btn btn-secondary" onClick={() => setShowAdd(false)} disabled={busy}>Отмена</button>
                                    <button type="submit" className="btn btn-primary" disabled={busy || !draftValidation.valid || !target}>{busy ? <span className="spinner" /> : 'Добавить'}</button>
                                </div>
                            </form>
                        </div>
                    </div>
                </Portal>
            )}

            {showSystemModal && isAdmin && (
                <Portal>
                    <div className="modal-overlay" onClick={() => setShowSystemModal(false)}>
                        <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '520px' }}>
                            <div className="modal-header">
                                <h2>Служебные домены и токен DNS (.env)</h2>
                                <button className="btn-close" onClick={() => setShowSystemModal(false)} type="button"><X size={18} /></button>
                            </div>
                            <form onSubmit={saveSystemDomains}>
                                <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
                                    <p className="text-muted" style={{ fontSize: '0.82rem', margin: 0 }}>
                                        Настройки записываются в <code>.env</code> и базу данных без сброса паролей. Новый API-токен сразу проверяется онлайн в Timeweb/Cloudflare, создаёт A-записи для указанных доменов и импортирует зоны во вкладку «DNS-зоны».
                                    </p>
                                    <div className="input-group" style={{ marginBottom: 0 }}>
                                        <label className="input-label">Домен панели управления (PANEL_DOMAIN)</label>
                                        <input className="form-control" value={sysForm.panel_domain} onChange={e => setSysForm({ ...sysForm, panel_domain: e.target.value })} placeholder="panel.example.ru" />
                                    </div>
                                    <div className="input-group" style={{ marginBottom: 0 }}>
                                        <label className="input-label">Домен веб-почты Roundcube (MAIL_DOMAIN)</label>
                                        <input className="form-control" value={sysForm.mail_domain} onChange={e => setSysForm({ ...sysForm, mail_domain: e.target.value })} placeholder="mail.example.ru" />
                                    </div>
                                    <div className="input-group" style={{ marginBottom: 0 }}>
                                        <label className="input-label">Домен консоли S3 MinIO (STORAGE_DOMAIN)</label>
                                        <input className="form-control" value={sysForm.storage_domain} onChange={e => setSysForm({ ...sysForm, storage_domain: e.target.value })} placeholder="s3.example.ru" />
                                    </div>
                                    <div className="input-group" style={{ marginBottom: 0 }}>
                                        <label className="input-label">Домен очереди RabbitMQ (RABBITMQ_DOMAIN)</label>
                                        <input className="form-control" value={sysForm.rabbitmq_domain} onChange={e => setSysForm({ ...sysForm, rabbitmq_domain: e.target.value })} placeholder="mq.example.ru" />
                                    </div>
                                    <div style={{ display: 'grid', gridTemplateColumns: '160px 1fr', gap: '12px' }}>
                                        <div className="input-group" style={{ marginBottom: 0 }}>
                                            <label className="input-label">Провайдер DNS</label>
                                            <select className="form-control" value={sysForm.dns_provider} onChange={e => setSysForm({ ...sysForm, dns_provider: e.target.value })}>
                                                <option value="timeweb">Timeweb Cloud</option>
                                                <option value="cloudflare">Cloudflare</option>
                                            </select>
                                        </div>
                                        <div className="input-group" style={{ marginBottom: 0 }}>
                                            <label className="input-label">E-mail Let's Encrypt (ACME_EMAIL)</label>
                                            <input type="email" className="form-control" value={sysForm.acme_email} onChange={e => setSysForm({ ...sysForm, acme_email: e.target.value })} placeholder="admin@example.ru" />
                                        </div>
                                    </div>
                                    <div className="input-group" style={{ marginBottom: 0 }}>
                                        <label className="input-label">
                                            Новый API-токен DNS {status?.masked_dns_token ? `(сейчас: ${status.masked_dns_token})` : ''}
                                        </label>
                                        <input
                                            type="password"
                                            className="form-control"
                                            value={sysForm.dns_token}
                                            onChange={e => setSysForm({ ...sysForm, dns_token: e.target.value })}
                                            placeholder={status?.has_dns_token ? 'Оставьте пустым, чтобы не менять текущий токен...' : 'Вставьте API-токен Timeweb Cloud...'}
                                        />
                                    </div>
                                </div>
                                <div className="modal-actions">
                                    <button type="button" className="btn btn-secondary" onClick={() => setShowSystemModal(false)} disabled={busy}>Отмена</button>
                                    <button type="submit" className="btn btn-primary" disabled={busy}>
                                        {busy ? <span className="spinner" /> : 'Проверить, сохранить и синхронизировать'}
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
