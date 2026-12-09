import type { ResourceKind, SlaHealthState, TicketStatus } from '../types/helpdesk.ts';
import type { IconName } from './icons.ts';

/** Безопасное экранирование пользовательских строк при формировании HTML */
export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Форматирование ISO-даты в компактный формат панели (ДД.ММ.ГГ, ЧЧ:ММ) */
export function formatDateTimeRu(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return '—';
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(parsed));
}

/** Короткое время сообщения (ЧЧ:ММ) для отображения внутри бабла чата */
export function formatTimeShortRu(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return '';
  return new Intl.DateTimeFormat('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(parsed));
}

/** Дата дня для разделителя в ленте чата (например, «9 декабря») */
export function formatDayLabelRu(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return '';
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
  }).format(new Date(parsed));
}

/** Нативный класс бейджа ByteBurners (`badge-success` / `badge-warning` / `badge-danger` / `badge-info` / `badge`) */
export function slaBadgeClass(state: SlaHealthState): string {
  switch (state) {
    case 'breached':
    case 'met_late':
      return 'badge badge-danger';
    case 'at_risk':
      return 'badge badge-warning';
    case 'within_sla':
    case 'met':
      return 'badge badge-success';
    case 'paused':
      return 'badge badge-info';
    case 'exempt':
      return 'badge';
  }
}

export function slaProgressClass(state: SlaHealthState): string {
  switch (state) {
    case 'breached':
    case 'met_late':
      return 'progress-fill danger';
    case 'at_risk':
      return 'progress-fill warning';
    case 'within_sla':
    case 'met':
      return 'progress-fill success';
    case 'paused':
    case 'exempt':
      return 'progress-fill';
  }
}

export function statusBadgeClass(status: TicketStatus): string {
  switch (status) {
    case 'new':
      return 'badge badge-info';
    case 'in_progress':
      return 'badge badge-warning';
    case 'resolved':
      return 'badge badge-success';
    case 'waiting_customer':
    case 'closed':
    case 'cancelled':
      return 'badge';
  }
}

export function resourceKindIcon(kind: ResourceKind): IconName {
  switch (kind) {
    case 'vm':
    case 'external_server':
      return 'server';
    case 'deployment':
      return 'rocket';
    case 'database':
      return 'database';
    case 's3':
    case 'volume':
      return 'hardDrive';
    case 'cluster':
      return 'layers';
    case 'domain':
      return 'globe';
    case 'mail':
      return 'mail';
    case 'quota':
      return 'sliders';
    case 'general':
      return 'messageSquare';
  }
}

/** Цветовой тон аккуратной 6px-точки статуса внутри нейтральной плашки .hd-meta-pill */
export function statusDotTone(
  status: TicketStatus
): 'accent' | 'success' | 'warning' | 'muted' {
  switch (status) {
    case 'new':
      return 'accent';
    case 'in_progress':
      return 'warning';
    case 'resolved':
      return 'success';
    case 'waiting_customer':
    case 'closed':
    case 'cancelled':
      return 'muted';
  }
}

/** Цветовой тон 6px-точки SLA внутри нейтральной плашки .hd-meta-pill */
export function slaDotTone(
  state: SlaHealthState
): 'success' | 'warning' | 'danger' | 'muted' {
  switch (state) {
    case 'within_sla':
    case 'met':
      return 'success';
    case 'at_risk':
      return 'warning';
    case 'breached':
    case 'met_late':
      return 'danger';
    case 'paused':
    case 'exempt':
      return 'muted';
  }
}

/** Двухбуквенная монограмма логина пользователя для аватаров чата */
export function initialsFromUsername(username: string): string {
  const clean = username.trim();
  if (!clean) return 'U';
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2 && parts[0] && parts[1]) {
    return `${parts[0].slice(0, 1)}${parts[1].slice(0, 1)}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

/**
 * Компактный счётчик в стиле верхнего индикатора уведомлений (.notif-badge-pill).
 * Никогда не рендерит «0»: бейдж появляется только когда count > 0.
 */
export function renderCountBadgeHtml(
  count: number,
  tone: 'accent' | 'alert' | 'muted' = 'accent'
): string {
  if (count <= 0) return '';
  const text = count > 99 ? '99+' : String(count);
  return `<span class="hd-notif-num hd-notif-num--${tone}">${text}</span>`;
}

/** Подпись текущей загрузки специалиста без вывода нулей */
export function formatSpecialistLoadSublabel(activeCount: number): string {
  return activeCount > 0
    ? `В работе обращений: ${activeCount}`
    : 'Свободен для новых обращений';
}
