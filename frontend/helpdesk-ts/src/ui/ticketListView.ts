import {
  PRIORITY_META,
  STATUS_META,
  formatResourceSummary,
} from '../domain/metadata.ts';
import { evaluateTicketSla } from '../domain/sla.ts';
import type { SupportTicket, UserRole } from '../types/helpdesk.ts';
import {
  escapeHtml,
  resourceKindIcon,
  slaBadgeClass,
  statusBadgeClass,
} from './dom.ts';
import { iconSvg } from './icons.ts';

/**
 * Левая колонка очереди обращений в точном стиле списка зон `DnsManagerPanel.jsx`
 * (`.glass-card` + `.stat-box-title` + элементы `.os-card` / `.os-card.selected`).
 */
export function renderTicketListPaneHtml(options: {
  readonly tickets: readonly SupportTicket[];
  readonly totalScopedCount: number;
  readonly selectedTicketId: string | null;
  readonly isLoading: boolean;
  readonly hasActiveFilters: boolean;
  readonly actorRole: UserRole;
  readonly nowMs: number;
}): string {
  const {
    tickets,
    totalScopedCount,
    selectedTicketId,
    isLoading,
    hasActiveFilters,
    actorRole,
    nowMs,
  } = options;

  let contentHtml: string;

  if (isLoading && tickets.length === 0) {
    contentHtml = `
      <div class="panel-loading" style="min-height: 180px;">
        <div class="spinner spinner-lg"></div>
      </div>
    `;
  } else if (tickets.length === 0) {
    contentHtml = `
      <div style="text-align: center; padding: 32px 12px;">
        <div style="color: var(--text-muted); margin-bottom: 10px; display: flex; justify-content: center;">
          ${iconSvg('inbox', 34)}
        </div>
        <div style="font-weight: 700; font-size: 0.92rem; color: var(--text-heading); margin-bottom: 4px;">
          ${hasActiveFilters ? 'Обращения не найдены' : 'Обращений пока нет'}
        </div>
        <p class="text-muted" style="font-size: 0.8rem; margin: 0 0 14px 0;">
          ${
            hasActiveFilters
              ? 'Измените параметры поиска или сбросьте активные фильтры.'
              : 'Зарегистрируйте обращение, если нужна помощь с ресурсами хостинга.'
          }
        </p>
        ${
          hasActiveFilters
            ? `<button type="button" class="btn btn-secondary btn-sm" data-hd-action="reset-filters">Сбросить фильтры</button>`
            : `<button type="button" class="btn btn-primary btn-sm" data-hd-action="open-create">${iconSvg('plus', 14)} Новое обращение</button>`
        }
      </div>
    `;
  } else {
    contentHtml = `
      <div class="hd-queue-scroll" role="listbox" aria-label="Очередь обращений">
        ${tickets
          .map((ticket) => {
            const statusMeta = STATUS_META[ticket.status];
            const prioMeta = PRIORITY_META[ticket.priority];
            const sla = evaluateTicketSla(ticket, nowMs);
            const isSelected = ticket.id === selectedTicketId;

            return `
              <button
                type="button"
                role="option"
                aria-selected="${isSelected ? 'true' : 'false'}"
                class="os-card hd-ticket-item ${isSelected ? 'selected' : ''} ${sla.state === 'breached' ? 'breached' : ''}"
                data-hd-select-ticket="${escapeHtml(ticket.id)}"
              >
                <div style="display: flex; justify-content: space-between; align-items: center; width: 100%; gap: 8px;">
                  <span style="font-family: var(--font-mono); font-size: 0.76rem; font-weight: 700; color: var(--text-secondary);">
                    ${escapeHtml(ticket.code)} · ${escapeHtml(prioMeta.label)}
                  </span>
                  <span class="${statusBadgeClass(ticket.status)}">
                    ${escapeHtml(statusMeta.label)}
                  </span>
                </div>

                <div style="font-weight: 700; font-size: 0.88rem; color: var(--text-heading); line-height: 1.35;">
                  ${escapeHtml(ticket.title)}
                </div>

                <div style="display: flex; justify-content: space-between; align-items: center; width: 100%; gap: 8px; flex-wrap: wrap;">
                  <span class="text-muted" style="font-size: 0.76rem; display: inline-flex; align-items: center; gap: 5px; max-width: 195px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                    ${iconSvg(resourceKindIcon(ticket.resource.kind), 13)}
                    ${escapeHtml(formatResourceSummary(ticket.resource))}
                  </span>
                  <span class="${slaBadgeClass(sla.state)}" style="font-size: 0.7rem; padding: 2px 7px;">
                    ${escapeHtml(sla.label)}
                  </span>
                </div>

                ${
                  actorRole === 'admin'
                    ? `<div class="text-muted" style="font-size: 0.74rem; display: inline-flex; align-items: center; gap: 5px;">
                        ${iconSvg('user', 12)} ${escapeHtml(ticket.authorUsername)}
                       </div>`
                    : ''
                }
              </button>
            `;
          })
          .join('')}
      </div>
    `;
  }

  return `
    <div class="glass-card" style="padding: 16px;">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
        <span class="stat-box-title">Очередь (${tickets.length} из ${totalScopedCount})</span>
      </div>
      ${contentHtml}
    </div>
  `;
}
