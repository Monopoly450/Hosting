import React, { useState, useEffect, useRef } from 'react';
import {
  Bell, CheckCheck, Trash2, AlertTriangle, CheckCircle2, Info, XCircle,
  ChevronDown, ChevronUp, X, Code2, Activity
} from 'lucide-react';
import Portal from './Portal';
import OperationProgressBar from './OperationProgressBar';

const CATEGORY_LABELS = {
  vm: 'Виртуальные машины',
  disk: 'Сетевые диски',
  domain: 'Домены и SSL',
  deploy: 'Деплой приложений',
  database: 'Базы данных',
  s3: 'Объектное S3',
  backup: 'Резервные копии',
  auth: 'Безопасность',
  system: 'Система',
};

export default function NotificationsBell() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [activeTasks, setActiveTasks] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [tab, setTab] = useState('all'); // 'all' | 'active' | 'errors'
  const [expandedId, setExpandedId] = useState(null);
  const [toasts, setToasts] = useState([]);

  const lastSeenIdRef = useRef(null);
  const initializedRef = useRef(false);

  const fetchNotifications = async (currentTab = tab) => {
    if (!localStorage.getItem('aegis_admin_token')) return;
    try {
      const qs = currentTab === 'errors' ? '?limit=80&only_errors=true' : '?limit=80';
      const res = await fetch(`/api/notifications${qs}`, { _skipNotifTrigger: true });
      if (!res.ok) return;
      const data = await res.json();
      const fetched = Array.isArray(data.items) ? data.items : [];
      const tasks = Array.isArray(data.active_tasks) ? data.active_tasks : [];
      setItems(fetched);
      setActiveTasks(tasks);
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
            const toShow = fresh.slice(0, 3).map(t => ({
              ...t,
              _durationMs: t.level === 'error' ? 7500 : 4500,
            }));
            setToasts(prev => [...toShow, ...prev].slice(0, 3));
            toShow.forEach(t => {
              setTimeout(() => {
                setToasts(prev => prev.filter(x => x.id !== t.id));
              }, t._durationMs);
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
    fetchNotifications(tab);
    const pollMs = open || activeTasks.length > 0 ? 3000 : 7000;
    const interval = setInterval(() => fetchNotifications(tab), pollMs);
    const onRefresh = () => fetchNotifications(tab);
    window.addEventListener('aegis-notifications-refresh', onRefresh);
    return () => {
      clearInterval(interval);
      window.removeEventListener('aegis-notifications-refresh', onRefresh);
    };
  }, [tab, open, activeTasks.length]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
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
    const now = new Date();
    const sameDay =
      d.getDate() === now.getDate() &&
      d.getMonth() === now.getMonth() &&
      d.getFullYear() === now.getFullYear();
    if (sameDay) {
      return `сегодня, ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
    }
    return d.toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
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
    return { Icon: Info, color: 'var(--accent-primary)', bg: 'var(--accent-primary-light)' };
  };

  const errorsCount = items.filter(i => i.level === 'error' || i.level === 'warning').length;

  return (
    <>
      <div className="header-icon-wrap">
        <button
          type="button"
          className={`header-icon-btn ${open ? 'active' : ''}`}
          onClick={() => {
            const next = !open;
            setOpen(next);
            if (next) fetchNotifications(tab);
          }}
          title="Центр уведомлений и активных задач"
        >
          <Bell size={18} />
        </button>
        {unreadCount > 0 ? (
          <span className="notif-badge-pill">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        ) : activeTasks.length > 0 ? (
          <span className="notif-active-dot" />
        ) : null}
      </div>

      {open && (
        <Portal>
          <div className="notif-drawer-backdrop" onClick={() => setOpen(false)}>
            <div className="notif-drawer-sheet" onClick={(e) => e.stopPropagation()}>
              {/* Drawer Header */}
              <div
                style={{
                  padding: '18px 20px 14px',
                  borderBottom: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '14px',
                  background: 'var(--bg-surface)',
                  flexShrink: 0,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    <div
                      style={{
                        width: '36px',
                        height: '36px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--accent-primary-light)',
                        color: 'var(--accent-primary)',
                        border: '1px solid var(--sidebar-active-border)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      <Bell size={18} />
                    </div>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '1.02rem', color: 'var(--text-heading)', lineHeight: 1.2 }}>
                        Центр уведомлений
                      </div>
                      <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                        События хостинга, прогресс задач и диагностика
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn-close"
                    onClick={() => setOpen(false)}
                    title="Закрыть шторку (Esc)"
                  >
                    <X size={18} />
                  </button>
                </div>

                {/* Segmented Control */}
                <div className="notif-segmented">
                  <button
                    type="button"
                    className={`notif-seg-btn ${tab === 'all' ? 'active' : ''}`}
                    onClick={() => setTab('all')}
                  >
                    <span>Все</span>
                    {unreadCount > 0 && (
                      <span style={{ padding: '1px 5px', borderRadius: '2px', background: 'var(--accent-primary)', color: '#fff', fontSize: '0.68rem' }}>
                        {unreadCount}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    className={`notif-seg-btn ${tab === 'active' ? 'active' : ''}`}
                    onClick={() => setTab('active')}
                  >
                    <Activity size={12} />
                    <span>Процессы</span>
                    {activeTasks.length > 0 && (
                      <span style={{ padding: '1px 5px', borderRadius: '2px', background: 'var(--accent-primary)', color: '#fff', fontSize: '0.68rem' }}>
                        {activeTasks.length}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    className={`notif-seg-btn ${tab === 'errors' ? 'active' : ''}`}
                    onClick={() => setTab('errors')}
                  >
                    <AlertTriangle size={12} />
                    <span>Ошибки</span>
                    {errorsCount > 0 && (
                      <span style={{ padding: '1px 5px', borderRadius: '2px', background: 'var(--status-danger)', color: '#fff', fontSize: '0.68rem' }}>
                        {errorsCount}
                      </span>
                    )}
                  </button>
                </div>

                {/* Action Links */}
                {(unreadCount > 0 || items.length > 0) && tab !== 'active' && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.76rem' }}>
                    <span style={{ color: 'var(--text-muted)' }}>
                      {unreadCount > 0 ? `Непрочитанных: ${unreadCount}` : 'Все события прочитаны'}
                    </span>
                    <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                      {unreadCount > 0 && (
                        <button
                          type="button"
                          onClick={markAllRead}
                          style={{ background: 'none', border: 'none', color: 'var(--accent-primary)', fontWeight: 600, fontSize: '0.76rem', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                        >
                          <CheckCheck size={14} /> Прочитать все
                        </button>
                      )}
                      {items.length > 0 && (
                        <button
                          type="button"
                          onClick={clearAll}
                          style={{ background: 'none', border: 'none', color: 'var(--text-muted)', fontWeight: 600, fontSize: '0.76rem', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                        >
                          <Trash2 size={14} /> Очистить
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Drawer Body */}
              <div key={tab} className="tab-view-enter" style={{ flex: 1, overflowY: 'auto', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
                {/* Live Active Tasks Section (shown in 'all' when non-empty, or always in 'active') */}
                {(tab === 'active' || (tab === 'all' && activeTasks.length > 0)) && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: '0.74rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <Activity size={14} color="var(--accent-primary)" /> Активные операции ({activeTasks.length})
                      </span>
                    </div>
                    {activeTasks.length === 0 ? (
                      <div style={{ padding: '36px 16px', textAlign: 'center', color: 'var(--text-muted)', borderRadius: 'var(--radius-sm)', border: '1px dashed var(--border-default)' }}>
                        <CheckCircle2 size={32} style={{ opacity: 0.45, marginBottom: '8px', color: 'var(--status-success)' }} />
                        <div style={{ fontSize: '0.86rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Нет фоновых задач в процессе</div>
                        <div style={{ fontSize: '0.76rem', marginTop: '3px' }}>Все виртуальные машины, диски и деплои в стабильном состоянии.</div>
                      </div>
                    ) : (
                      activeTasks.map((t) => (
                        <div
                          key={t.id}
                          style={{
                            padding: '12px 14px',
                            borderRadius: 'var(--radius-sm)',
                            border: '1px solid rgba(255, 92, 0, 0.28)',
                            background: 'var(--gradient-accent-soft)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '8px',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                            <span style={{ fontWeight: 700, fontSize: '0.84rem', color: 'var(--text-heading)' }}>
                              {t.title}
                            </span>
                            <span style={{ fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', padding: '2px 6px', borderRadius: '2px', background: 'var(--bg-surface)', color: 'var(--accent-primary)', border: '1px solid var(--border-subtle)' }}>
                              {CATEGORY_LABELS[t.category] || 'Процесс'}
                            </span>
                          </div>
                          <OperationProgressBar
                            active={true}
                            progress={t.indeterminate ? null : t.progress}
                            indeterminate={Boolean(t.indeterminate)}
                            label={t.stage}
                            compact={true}
                            height={6}
                          />
                        </div>
                      ))
                    )}
                  </div>
                )}

                {/* Event Feed */}
                {tab !== 'active' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {tab === 'all' && activeTasks.length > 0 && items.length > 0 && (
                      <div style={{ fontSize: '0.74rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)', marginTop: '4px' }}>
                        Журнал событий
                      </div>
                    )}
                    {items.length === 0 ? (
                      <div style={{ padding: '48px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
                        <Bell size={32} style={{ opacity: 0.35, marginBottom: '10px' }} />
                        <div style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                          {tab === 'errors' ? 'Ошибок и сбоев не зафиксировано' : 'Событий пока нет'}
                        </div>
                        <div style={{ fontSize: '0.78rem', marginTop: '4px' }}>
                          {tab === 'errors'
                            ? 'Все операции хостинга завершились штатно.'
                            : 'Здесь будут появляться все действия и уведомления системы.'}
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
                            className={`notif-card-item ${item.is_read ? '' : 'unread'} level-${item.level}`}
                            onClick={() => {
                              markOneRead(item);
                              if (hasDiag) setExpandedId(isExpanded ? null : item.id);
                            }}
                            style={{ cursor: hasDiag || !item.is_read ? 'pointer' : 'default' }}
                          >
                            <div style={{ display: 'flex', gap: '12px', alignItems: 'flex-start' }}>
                              <div
                                style={{
                                  width: '32px',
                                  height: '32px',
                                  borderRadius: 'var(--radius-sm)',
                                  background: bg,
                                  color,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  flexShrink: 0,
                                }}
                              >
                                <Icon size={16} />
                              </div>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                                  <span style={{ fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)' }}>
                                    {CATEGORY_LABELS[item.category] || 'Система'}
                                  </span>
                                  <span style={{ fontSize: '0.71rem', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', flexShrink: 0 }}>
                                    {formatTime(item.created_at)}
                                  </span>
                                </div>
                                <div style={{ fontWeight: 700, fontSize: '0.86rem', color: 'var(--text-heading)', lineHeight: 1.35 }}>
                                  {item.title}
                                </div>
                                {item.message && (
                                  <div style={{ fontSize: '0.79rem', color: 'var(--text-secondary)', marginTop: '4px', wordBreak: 'break-word', lineHeight: 1.45 }}>
                                    {item.message}
                                  </div>
                                )}
                                {hasDiag && (
                                  <div style={{ marginTop: '8px', fontSize: '0.74rem', color: item.level === 'error' ? 'var(--status-danger)' : 'var(--accent-primary)', display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: 600 }}>
                                    <Code2 size={12} />
                                    {isExpanded ? 'Скрыть диагностику' : 'Где именно и как произошла ошибка'}
                                    {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                                  </div>
                                )}
                                {isExpanded && hasDiag && (
                                  <div
                                    onClick={(e) => e.stopPropagation()}
                                    style={{
                                      marginTop: '10px',
                                      padding: '12px',
                                      borderRadius: 'var(--radius-sm)',
                                      background: 'var(--terminal-bg)',
                                      border: '1px solid var(--terminal-border)',
                                      fontSize: '0.75rem',
                                      display: 'flex',
                                      flexDirection: 'column',
                                      gap: '7px',
                                    }}
                                  >
                                    {item.operation && (
                                      <div>
                                        <span style={{ color: 'var(--terminal-muted)' }}>Во время чего: </span>
                                        <span style={{ color: 'var(--terminal-fg)', fontWeight: 600 }}>{item.operation}</span>
                                      </div>
                                    )}
                                    {item.location && (
                                      <div>
                                        <span style={{ color: 'var(--terminal-muted)' }}>Где именно: </span>
                                        <code style={{ color: '#fbbf24', fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>
                                          {item.location}
                                        </code>
                                      </div>
                                    )}
                                    {item.details && (
                                      <pre
                                        style={{
                                          margin: '4px 0 0',
                                          padding: '8px 10px',
                                          maxHeight: '170px',
                                          overflow: 'auto',
                                          background: 'rgba(255,255,255,0.04)',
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
                )}
              </div>
            </div>
          </div>
        </Portal>
      )}

      {/* Всплывающие уведомления с прогресс-баром автозакрытия */}
      {toasts.length > 0 && (
        <Portal>
          <div
            style={{
              position: 'fixed',
              top: '76px',
              right: '20px',
              zIndex: 1350,
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
              width: 'min(370px, calc(100vw - 32px))',
              pointerEvents: 'none',
            }}
          >
            {toasts.map((t) => {
              const { Icon, color, bg } = levelMeta(t.level);
              return (
                <div
                  key={t.id}
                  style={{
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border-default)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '12px 14px 15px',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '10px',
                    pointerEvents: 'auto',
                    boxShadow: '0 10px 28px rgba(15, 23, 42, 0.18)',
                    position: 'relative',
                    overflow: 'hidden',
                    animation: 'fadeInUp 0.2s ease-out',
                  }}
                >
                  <div
                    style={{
                      width: '30px',
                      height: '30px',
                      borderRadius: 'var(--radius-sm)',
                      background: bg,
                      color,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <Icon size={16} />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: '0.83rem', color: 'var(--text-heading)', lineHeight: 1.3 }}>
                      {t.title}
                    </div>
                    {t.message && (
                      <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: '3px', wordBreak: 'break-word', lineHeight: 1.4 }}>
                        {t.message}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={() => setToasts(prev => prev.filter(x => x.id !== t.id))}
                    style={{ padding: '3px', flexShrink: 0 }}
                  >
                    <X size={14} />
                  </button>
                  <div
                    style={{
                      position: 'absolute',
                      left: 0,
                      right: 0,
                      bottom: 0,
                      height: '3px',
                      background: 'var(--bg-surface-active)',
                    }}
                  >
                    <div
                      style={{
                        height: '100%',
                        background: color,
                        animation: `toastShrink ${t._durationMs || 4500}ms linear forwards`,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </Portal>
      )}
    </>
  );
}
