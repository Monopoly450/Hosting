import {
  PRIORITY_META,
  STATUS_META,
  formatResourceSummary,
  getServiceNavigationLabel,
} from '../domain/metadata.ts';
import { evaluateTicketSla } from '../domain/sla.ts';
import type { SupportTicket, UserRole } from '../types/helpdesk.ts';
import {
  escapeHtml,
  renderCountBadgeHtml,
  resourceKindIcon,
  slaDotTone,
  statusDotTone,
} from './dom.ts';
import { iconSvg } from './icons.ts';

export function renderTicketListPaneHtml(options: {
  readonly tickets: readonly SupportTicket[];
  readonly totalScopedCount: number;
  readonly selectedTicketId: string | null;
  readonly isLoading: boolean;
  readonly hasActiveFilters: boolean;
  readonly canNavigateToResource?: boolean;
  readonly actorRole: UserRole;
  readonly nowMs: number;
}): string {
  const {
    tickets,
    totalScopedCount,
    selectedTicketId,
    isLoading,
    hasActiveFilters,
    canNavigateToResource = false,
    actorRole,
    nowMs,
  } = options;

  let bodyHtml: string;

  if (isLoading && tickets.length === 0) {
    bodyHtml = `
      <div class="hd-empty-pane">
        <div class="spinner spinner-lg"></div>
      </div>
    `;
  } else if (tickets.length === 0) {
    bodyHtml = `
      <div class="hd-empty-pane">
        <div style="color: var(--text-muted); margin-bottom: 10px; display: flex; justify-content: center;">
          ${iconSvg('inbox', 34)}
        </div>
        <div style="font-weight: 700; font-size: 0.96rem; color: var(--text-heading); margin-bottom: 5px;">
          ${hasActiveFilters ? 'По фильтру обращений нет' : 'Очередь обращений пуста'}
        </div>
        <div class="text-muted" style="font-size: 0.82rem; max-width: 280px; margin-bottom: ${hasActiveFilters || actorRole !== 'admin' ? '14px' : '0'};">
          ${
            hasActiveFilters
              ? 'Сбросьте условия фильтрации, чтобы увидеть все записи.'
              : actorRole === 'admin'
                ? 'Новые обращения от пользователей появятся здесь автоматически.'
                : 'Создайте обращение, если требуется помощь с ВМ, БД, дисками или доменами.'
          }
        </div>
        ${
          hasActiveFilters
            ? `<button type="button" class="btn btn-secondary btn-sm" data-hd-action="reset-filters">Сбросить фильтры</button>`
            : actorRole !== 'admin'
              ? `<button type="button" class="btn btn-primary btn-sm" data-hd-action="open-create">${iconSvg('plus', 14)} Создать обращение</button>`
              : ''
        }
      </div>
    `;
  } else {
    bodyHtml = `
      <div class="hd-queue-list" role="listbox" aria-label="Очередь обращений">
        ${tickets
          .map((ticket) => {
            const statusMeta = STATUS_META[ticket.status];
            const prioMeta = PRIORITY_META[ticket.priority];
            const sla = evaluateTicketSla(ticket, nowMs);
            const isSelected = ticket.id === selectedTicketId;
            const jumpTitle = getServiceNavigationLabel(
              ticket.resource,
              ticket.category,
              ticket.authorUsername,
              actorRole
            );

            const prioDotColor =
              ticket.priority === 'critical'
                ? 'var(--status-danger)'
                : ticket.priority === 'high'
                  ? 'var(--status-warning)'
                  : ticket.priority === 'normal'
                    ? 'var(--accent-primary)'
                    : 'var(--text-muted)';

            const resourceSummaryHtml = canNavigateToResource
              ? `
                <button
                  type="button"
                  class="hd-meta-pill is-compact is-interactive"
                  style="max-width: 195px;"
                  data-hd-jump-ticket="${escapeHtml(ticket.id)}"
                  title="${escapeHtml(jumpTitle)}"
                >
                  ${iconSvg(resourceKindIcon(ticket.resource.kind), 12, 'flex-shrink:0;')}
                  <span class="hd-meta-pill__truncate">${escapeHtml(formatResourceSummary(ticket.resource))}</span>
                  ${iconSvg('externalLink', 10, 'flex-shrink:0;opacity:0.75;')}
                </button>
              `
              : `
                <span class="hd-meta-pill is-compact" style="max-width: 195px;">
                  ${iconSvg(resourceKindIcon(ticket.resource.kind), 12)}
                  <span class="hd-meta-pill__truncate">${escapeHtml(formatResourceSummary(ticket.resource))}</span>
                </span>
              `;

            return `
              <div
                role="option"
                tabindex="0"
                aria-selected="${isSelected ? 'true' : 'false'}"
                class="hd-queue-item ${isSelected ? 'is-active' : ''} ${sla.state === 'breached' ? 'is-breached' : ''}"
                data-hd-select-ticket="${escapeHtml(ticket.id)}"
              >
                <div style="display: flex; justify-content: space-between; align-items: center; width: 100%; gap: 8px;">
                  <span style="display: inline-flex; align-items: center; gap: 6px; font-family: var(--font-mono); font-size: 0.76rem; font-weight: 700; color: var(--text-heading);">
                    <span style="width: 6px; height: 6px; border-radius: 50%; background: ${prioDotColor}; display: inline-block;"></span>
                    ${escapeHtml(ticket.code)}
                    <span style="font-family: var(--font-sans); font-weight: 500; color: var(--text-muted);">· ${escapeHtml(prioMeta.label)}</span>
                  </span>
                  <span class="hd-meta-pill is-compact">
                    <span class="hd-dot hd-dot--${statusDotTone(ticket.status)}"></span>
                    <span>${escapeHtml(statusMeta.label)}</span>
                  </span>
                </div>

                <div style="font-weight: 700; font-size: 0.9rem; color: var(--text-heading); line-height: 1.38; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; width: 100%;">
                  ${escapeHtml(ticket.title)}
                </div>

                <div style="display: flex; justify-content: space-between; align-items: center; width: 100%; gap: 6px;">
                  ${resourceSummaryHtml}
                  <span class="hd-meta-pill is-compact ${sla.state === 'breached' ? 'is-danger' : ''}">
                    <span class="hd-dot hd-dot--${slaDotTone(sla.state)}"></span>
                    <span>${escapeHtml(sla.label)}</span>
                  </span>
                </div>

                ${
                  actorRole === 'admin'
                    ? `<div style="display: flex; justify-content: space-between; align-items: center; width: 100%; font-size: 0.75rem; color: var(--text-muted); gap: 8px;">
                        <span style="display: inline-flex; align-items: center; gap: 4px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                          ${iconSvg('user', 12)} ${escapeHtml(ticket.authorUsername)}
                          ${ticket.assigneeUsername ? `→ <strong style="color: var(--text-secondary);">${escapeHtml(ticket.assigneeUsername)}</strong>` : ''}
                        </span>
                        ${ticket.messages.length > 0 ? `<span style="flex-shrink: 0;">Ответов: ${ticket.messages.length}</span>` : ''}
                       </div>`
                    : ''
                }
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  const queueBadgeHtml =
    totalScopedCount <= 0
      ? ''
      : tickets.length === totalScopedCount
        ? renderCountBadgeHtml(totalScopedCount, 'muted')
        : `<span class="hd-notif-num hd-notif-num--muted">${tickets.length} из ${totalScopedCount}</span>`;

  return `
    <aside class="hd-queue-card">
      <div class="hd-queue-head">
        <span class="stat-box-title">Очередь обращений</span>
        ${queueBadgeHtml}
      </div>
      ${bodyHtml}
    </aside>
  `;
}
