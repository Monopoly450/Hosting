import {
  PRIORITY_META,
  STATUS_META,
  formatResourceSummary,
} from '../domain/metadata';
import { evaluateTicketSla } from '../domain/sla';
import type { SupportTicket, UserRole } from '../types/helpdesk';
import { escapeHtml, slaToneClass } from './dom';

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

  let bodyHtml: string;

  if (isLoading && tickets.length === 0) {
    bodyHtml = `
      <div class="hd-empty">
        <span class="hd-spinner" aria-hidden="true"></span>
        <span>Загрузка очереди обращений...</span>
      </div>
    `;
  } else if (tickets.length === 0) {
    bodyHtml = `
      <div class="hd-empty">
        <strong>${hasActiveFilters ? 'По заданным фильтрам ничего не найдено' : 'Очередь обращений пуста'}</strong>
        <span>${
          hasActiveFilters
            ? 'Попробуйте сбросить поисковый запрос или ослабить условия фильтрации.'
            : 'Создайте первое обращение в техподдержку по ресурсу хостинга.'
        }</span>
        ${
          hasActiveFilters
            ? `<button type="button" class="hd-btn hd-btn--sm" data-hd-action="reset-filters">Сбросить фильтры</button>`
            : `<button type="button" class="hd-btn hd-btn--primary hd-btn--sm" data-hd-action="open-create">+ Новое обращение</button>`
        }
      </div>
    `;
  } else {
    bodyHtml = `
      <div class="hd-ticket-list" role="listbox" aria-label="Список обращений">
        ${tickets
          .map((ticket) => {
            const statusMeta = STATUS_META[ticket.status];
            const prioMeta = PRIORITY_META[ticket.priority];
            const sla = evaluateTicketSla(ticket, nowMs);
            const slaTone = slaToneClass(sla.state);
            const isSelected = ticket.id === selectedTicketId;

            return `
              <button
                type="button"
                role="option"
                aria-selected="${isSelected ? 'true' : 'false'}"
                class="hd-ticket-row ${isSelected ? 'hd-ticket-row--selected' : ''} ${sla.state === 'breached' ? 'hd-ticket-row--breached' : ''}"
                data-hd-select-ticket="${escapeHtml(ticket.id)}"
              >
                <div class="hd-row-top">
                  <span class="hd-code">#${escapeHtml(ticket.code)}</span>
                  <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
                    <span class="hd-badge hd-badge--${prioMeta.tone}">${escapeHtml(prioMeta.label)}</span>
                    <span class="hd-badge hd-badge--${statusMeta.tone}">${escapeHtml(statusMeta.label)}</span>
                  </div>
                </div>

                <div class="hd-row-title">${escapeHtml(ticket.title)}</div>

                <div class="hd-row-meta">
                  <span class="hd-badge hd-badge--neutral">${escapeHtml(formatResourceSummary(ticket.resource))}</span>
                  <span class="hd-badge hd-badge--${slaTone} hd-badge--mono">${escapeHtml(sla.label)}</span>
                  ${
                    actorRole === 'admin'
                      ? `<span>Автор: <strong>${escapeHtml(ticket.authorUsername)}</strong></span>`
                      : ''
                  }
                </div>
              </button>
            `;
          })
          .join('')}
      </div>
    `;
  }

  return `
    <aside class="hd-list-pane">
      <div class="hd-pane-head">
        <span>Показано: ${tickets.length} из ${totalScopedCount}</span>
        ${
          hasActiveFilters
            ? `<button type="button" class="hd-btn hd-btn--sm" data-hd-action="reset-filters">Сбросить фильтры</button>`
            : ''
        }
      </div>
      ${bodyHtml}
    </aside>
  `;
}
