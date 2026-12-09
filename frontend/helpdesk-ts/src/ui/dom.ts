import type { SlaHealthState } from '../types/helpdesk';

/** Безопасное экранирование пользовательских строк при формировании HTML */
export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Форматирование ISO-даты в локальный формат ДД.ММ.ГГГГ, ЧЧ:ММ */
export function formatDateTimeRu(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return '—';
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(parsed));
}

/** CSS-модификатор цветового тона для состояния SLA */
export function slaToneClass(
  state: SlaHealthState
): 'danger' | 'warning' | 'success' | 'info' | 'neutral' {
  switch (state) {
    case 'breached':
    case 'met_late':
      return 'danger';
    case 'at_risk':
      return 'warning';
    case 'within_sla':
    case 'met':
      return 'success';
    case 'paused':
      return 'info';
    case 'exempt':
      return 'neutral';
  }
}
