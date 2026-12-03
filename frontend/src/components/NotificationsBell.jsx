import React, { useState, useEffect, useRef } from 'react';
import {
  Bell, CheckCheck, Trash2, AlertTriangle, CheckCircle2, Info, XCircle,
  ChevronDown, ChevronUp, X, Code2
} from 'lucide-react';

const CATEGORY_LABELS = {
  vm: 'ВМ',
  disk: 'Диски',
  domain: 'Домены',
  deploy: 'Деплой',
  database: 'БД',
  s3: 'S3',
  backup: 'Бэкапы',
  auth: 'Доступ',
  system: 'Система',
};

export default function NotificationsBell() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [expandedId, setExpandedId] = useState(null);
  const [toasts, setToasts] = useState([]);

  const containerRef = useRef(null);
  const lastSeenIdRef = useRef(null);
  const initializedRef = useRef(false);

  const fetchNotifications = async (errFilter = onlyErrors) => {
    if (!localStorage.getItem('aegis_admin_token')) return;
    try {
      const qs = errFilter ? '?limit=60&only_errors=true' : '?limit=60';
      const res = await fetch(`/api/notifications${qs}`, { _skipNotifTrigger: true });
      if (!res.ok) return;
      const data = await res.json();
      const fetched = Array.isArray(data.items) ? data.items : [];
      setItems(fetched);
      setUnreadCount(data.unread_count || 0);

      if (fetched.length > 0) {
        const newestId = fetched[0].id;
        if (!initializedRef.current) {
          lastSeenIdRef.current = newestId;
          initializedRef.current = true;
        } else if (lastSeenIdRef.current !== null && newestId > lastSeenIdRef.current) {
          const fresh = fetched.filter(n => n.id > lastSeenIdRef.current);
          lastSeenIdRef.current = newestId;
          if (fresh.length > 0) {
            const toShow = fresh.slice(0, 3);
            setToasts(prev => [...toShow, ...prev].slice(0, 4));
            toShow.forEach(t => {
              setTimeout(() => {
                setToasts(prev => prev.filter(x => x.id !== t.id));
              }, t.level === 'error' ? 8000 : 4500);
            });
          }
        }
      } else if (!initializedRef.current) {
        lastSeenIdRef.current = 0;
        initializedRef.current = true;
      }
    } catch {
      // ignore transient network errors
    }
  };

  useEffect(() => {
    fetchNotifications(onlyErrors);
    const interval = setInterval(() => fetchNotifications(onlyErrors), 7000);
    const onRefresh = () => fetchNotifications(onlyErrors);
    window.addEventListener('aegis-notifications-refresh', onRefresh);
    return () => {
      clearInterval(interval);
      window.removeEventListener('aegis-notifications-refresh', onRefresh);
    };
  }, [onlyErrors]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    if (open) document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  const markAllRead = async () => {
    try {
      await fetch('/api/notifications/read-all', { method: 'POST', _skipNotifTrigger: true });
      setUnreadCount(0);
      setItems(prev => prev.map(i => ({ ...i, is_read: true })));
    } catch {
      // ignore
    }
  };

  const markOneRead = async (item) => {
    if (item.is_read) return;
    try {
      await fetch(`/api/notifications/${item.id}/read`, { method: 'POST', _skipNotifTrigger: true });
      setUnreadCount(prev => Math.max(0, prev - 1));
      setItems(prev => prev.map(i => (i.id === item.id ? { ...i, is_read: true } : i)));
    } catch {
      // ignore
    }
  };

  const clearAll = async () => {
    try {
      await fetch('/api/notifications', { method: 'DELETE', _skipNotifTrigger: true });
      setItems([]);
      setUnreadCount(0);
      setExpandedId(null);
    } catch {
      // ignore
    }
  };

  const formatTime = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    return d.toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  const levelMeta = (level) => {
    if (level === 'error') {
      return { Icon: XCircle, color: 'var(--status-danger)', bg: 'var(--status-danger-bg)' };
    }
    if (level === 'warning') {
      return { Icon: AlertTriangle, color: 'var(--status-warning)', bg: 'var(--status-warning-bg)' };
    }
    if (level === 'success') {
      return { Icon: CheckCircle2, color: 'var(--status-success)', bg: 'var(--status-success-bg)' };
    }
    return { Icon: Info, color: 'var(--accent-primary)', bg: 'rgba(249, 115, 22, 0.12)' };
  };

  return (
    <>
      <div ref={containerRef} style={{ position: 'relative' }}>
        <button
          className="btn btn-secondary btn-icon"
          onClick={() => {
            const next = !open;
            setOpen(next);
            if (next) fetchNotifications(onlyErrors);
          }}
          style={{
            borderRadius: 'var(--radius-pill)',
            width: '36px',
            height: '36px',
            padding: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            position: 'relative',
          }}
          title="Уведомления хостинга"
        >
          <Bell size={18} />
          {unreadCount > 0 && (
            <span
              style={{
                position: 'absolute',
                top: '-4px',
                right: '-4px',
                minWidth: '18px',
                height: '18px',
                padding: '0 5px',
                borderRadius: '999px',
                background: 'var(--status-danger)',
                color: '#fff',
                fontSize: '0.68rem',
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 2px 6px rgba(239, 68, 68, 0.45)',
              }}
            >
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </button>

        {open && (
          <div
            className="glass-card"
            style={{
              position: 'absolute',
              top: 'calc(100% + 10px)',
              right: 0,
              width: 'min(440px, calc(100vw - 24px))',
              maxHeight: '74vh',
              padding: 0,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              zIndex: 1200,
              boxShadow: '0 18px 48px rgba(0, 0, 0, 0.38)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            {/* Header */}
            <div
              style={{
                padding: '14px 16px',
                borderBottom: '1px solid var(--border-subtle)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px',
                background: 'var(--bg-surface)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Bell size={16} color="var(--accent-primary)" />
                <span style={{ fontWeight: 700, fontSize: '0.92rem', color: 'var(--text-heading)' }}>
                  События хостинга
                </span>
                {unreadCount > 0 && (
                  <span className="badge badge-danger" style={{ fontSize: '0.7rem', padding: '2px 7px' }}>
                    {unreadCount} новых
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                {unreadCount > 0 && (
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={markAllRead}
                    title="Пометить все прочитанными"
                    style={{ padding: '4px 8px', fontSize: '0.75rem' }}
                  >
                    <CheckCheck size={14} />
                  </button>
                )}
                {items.length > 0 && (
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={clearAll}
                    title="Очистить журнал уведомлений"
                    style={{ padding: '4px 8px', fontSize: '0.75rem' }}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>

            {/* Filter bar */}
            <div
              style={{
                display: 'flex',
                gap: '6px',
                padding: '8px 16px',
                borderBottom: '1px solid var(--border-subtle)',
                background: 'var(--bg-surface)',
              }}
            >
              <button
                type="button"
                className={`btn btn-sm ${!onlyErrors ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setOnlyErrors(false)}
                style={{ padding: '4px 10px', fontSize: '0.75rem' }}
              >
                Все события
              </button>
              <button
                type="button"
                className={`btn btn-sm ${onlyErrors ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setOnlyErrors(true)}
                style={{ padding: '4px 10px', fontSize: '0.75rem' }}
              >
                <AlertTriangle size={12} /> Только ошибки
              </button>
            </div>

            {/* List */}
            <div style={{ overflowY: 'auto', flex: 1, maxHeight: '56vh' }}>
              {items.length === 0 ? (
                <div style={{ padding: '40px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
                  <Bell size={32} style={{ opacity: 0.35, marginBottom: '8px' }} />
                  <div style={{ fontSize: '0.85rem' }}>
                    {onlyErrors ? 'Ошибок и сбоев не зафиксировано' : 'Уведомлений пока нет'}
                  </div>
                </div>
              ) : (
                items.map((item) => {
                  const { Icon, color, bg } = levelMeta(item.level);
                  const hasDiag = Boolean(item.location || item.details || (item.level === 'error' && item.operation));
                  const isExpanded = expandedId === item.id;
                  return (
                    <div
                      key={item.id}
                      onClick={() => {
                        markOneRead(item);
                        if (hasDiag) setExpandedId(isExpanded ? null : item.id);
                      }}
                      style={{
                        padding: '12px 16px',
                        borderBottom: '1px solid var(--border-subtle)',
                        background: item.is_read ? 'transparent' : 'rgba(249, 115, 22, 0.05)',
                        cursor: hasDiag || !item.is_read ? 'pointer' : 'default',
                        transition: 'background 0.15s ease',
                      }}
                    >
                      <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
                        <div
                          style={{
                            width: '28px',
                            height: '28px',
                            borderRadius: '8px',
                            background: bg,
                            color,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                            marginTop: '1px',
                          }}
                        >
                          <Icon size={16} />
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', marginBottom: '2px' }}>
                            <span style={{ fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)' }}>
                              {CATEGORY_LABELS[item.category] || 'Система'}
                            </span>
                            <span style={{ fontSize: '0.7rem', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '5px' }}>
                              {!item.is_read && (
                                <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: 'var(--accent-primary)' }} />
                              )}
                              {formatTime(item.created_at)}
                            </span>
                          </div>
                          <div style={{ fontWeight: 600, fontSize: '0.84rem', color: 'var(--text-heading)', lineHeight: 1.35 }}>
                            {item.title}
                          </div>
                          {item.message && (
                            <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '3px', wordBreak: 'break-word', lineHeight: 1.4 }}>
                              {item.message}
                            </div>
                          )}
                          {hasDiag && (
                            <div style={{ marginTop: '6px', fontSize: '0.73rem', color: 'var(--accent-primary)', display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: 600 }}>
                              <Code2 size={12} />
                              {isExpanded ? 'Скрыть диагностику' : 'Где и как произошла ошибка'}
                              {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                            </div>
                          )}
                          {isExpanded && hasDiag && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              style={{
                                marginTop: '8px',
                                padding: '10px',
                                borderRadius: '8px',
                                background: 'var(--terminal-bg)',
                                border: '1px solid var(--border-subtle)',
                                fontSize: '0.74rem',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '6px',
                              }}
                            >
                              {item.operation && (
                                <div>
                                  <span style={{ color: 'var(--text-muted)' }}>Во время чего: </span>
                                  <span style={{ color: 'var(--terminal-fg)', fontWeight: 600 }}>{item.operation}</span>
                                </div>
                              )}
                              {item.location && (
                                <div>
                                  <span style={{ color: 'var(--text-muted)' }}>Где именно: </span>
                                  <code style={{ color: '#fbbf24', fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>
                                    {item.location}
                                  </code>
                                </div>
                              )}
                              {item.details && (
                                <pre
                                  style={{
                                    margin: '4px 0 0',
                                    padding: '8px',
                                    maxHeight: '160px',
                                    overflow: 'auto',
                                    background: 'rgba(0,0,0,0.28)',
                                    borderRadius: '6px',
                                    color: 'var(--terminal-fg)',
                                    fontFamily: 'var(--font-mono)',
                                    fontSize: '0.7rem',
                                    whiteSpace: 'pre-wrap',
                                    wordBreak: 'break-word',
                                  }}
                                >
                                  {item.details}
                                </pre>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {/* Всплывающие уведомления в правом верхнем углу */}
      {toasts.length > 0 && (
        <div
          style={{
            position: 'fixed',
            top: '68px',
            right: '20px',
            zIndex: 1300,
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            width: 'min(360px, calc(100vw - 32px))',
            pointerEvents: 'none',
          }}
        >
          {toasts.map((t) => {
            const { Icon, color, bg } = levelMeta(t.level);
            return (
              <div
                key={t.id}
                className="glass-card"
                style={{
                  padding: '12px 14px',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '10px',
                  pointerEvents: 'auto',
                  borderLeft: `4px solid ${color}`,
                  boxShadow: '0 10px 28px rgba(0, 0, 0, 0.35)',
                }}
              >
                <div
                  style={{
                    width: '26px',
                    height: '26px',
                    borderRadius: '7px',
                    background: bg,
                    color,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <Icon size={14} />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: '0.82rem', color: 'var(--text-heading)' }}>{t.title}</div>
                  {t.message && (
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '2px', wordBreak: 'break-word' }}>
                      {t.message}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => setToasts(prev => prev.filter(x => x.id !== t.id))}
                  style={{ padding: '2px', flexShrink: 0 }}
                >
                  <X size={14} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
