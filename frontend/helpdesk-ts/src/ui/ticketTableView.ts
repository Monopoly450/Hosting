import {
  CATEGORY_META,
  PRIORITY_META,
  STATUS_META,
  formatResourceSummary,
  getAdminJumpLabel,
} from '../domain/metadata.ts';
import { evaluateTicketSla } from '../domain/sla.ts';
import type { SupportTicket, UserRole } from '../types/helpdesk.ts';
import {
  escapeHtml,
  formatDateTimeRu,
  resourceKindIcon,
  slaBadgeClass,
  statusBadgeClass,
} from './dom.ts';
import { iconSvg } from './icons.ts';

/**
 * Полноширинный табличный режим очереди (в точном стиле таблиц `DataExplorerPanel.jsx`).
 */
export function renderTicketTableViewHtml(options: {
  readonly tickets: readonly SupportTicket[];
  readonly actorRole: UserRole;
  readonly canNavigateToResource: boolean;
  readonly hasActiveFilters: boolean;
  readonly nowMs: number;
}): string {
  const {
    tickets,
    actorRole,
    canNavigateToResource,
    hasActiveFilters,
    nowMs,
  } = options;

  return `
    <div class="glass-card" style="padding: 0; overflow-x: auto;">
      <table class="table">
        <thead>
          <tr>
            <th>Код</th>
            <th>Обращение и категория</th>
            <th>Ресурс инфраструктуры</th>
            ${actorRole === 'admin' ? '<th>Заявитель</th>' : ''}
            <th>Приоритет</th>
            <th>Статус</th>
            <th>Контроль SLA</th>
            <th style="text-align: right;">Действие</th>
          </tr>
        </thead>
        <tbody>
          ${
            tickets.length === 0
              ? `
                <tr>
                  <td colspan="${actorRole === 'admin' ? 8 : 7}" style="padding: 42px 20px; text-align: center; color: var(--text-muted);">
                    ${hasActiveFilters ? 'По выбранным фильтрам обращений не найдено.' : 'Обращений пока нет.'}
                  </td>
                </tr>
              `
              : tickets
                  .map((ticket) => {
                    const statusMeta = STATUS_META[ticket.status];
                    const prioMeta = PRIORITY_META[ticket.priority];
                    const catMeta = CATEGORY_META[ticket.category];
                    const sla = evaluateTicketSla(ticket, nowMs);

                    const prioCls =
                      prioMeta.tone === 'danger'
                        ? 'badge badge-danger'
                        : prioMeta.tone === 'warning'
                          ? 'badge badge-warning'
                          : prioMeta.tone === 'info'
                            ? 'badge badge-info'
                            : 'badge';

                    return `
                      <tr data-hd-open-in-split="${escapeHtml(ticket.id)}" style="cursor: pointer;">
                        <td style="font-family: var(--font-mono); font-weight: 700; color: var(--accent-primary); white-space: nowrap;">
                          ${escapeHtml(ticket.code)}
                        </td>
                        <td>
                          <div style="font-weight: 700; color: var(--text-heading); font-size: 0.92rem;">
                            ${escapeHtml(ticket.title)}
                          </div>
                          <div style="font-size: 0.78rem; color: var(--text-secondary);">
                            ${escapeHtml(catMeta.label)} · обновлено ${escapeHtml(formatDateTimeRu(ticket.updatedAt))}
                          </div>
                        </td>
                        <td>
                          <div style="display: flex; flex-direction: column; gap: 5px;">
                            <span style="display: inline-flex; align-items: center; gap: 6px; font-size: 0.84rem; font-weight: 600;">
                              ${iconSvg(resourceKindIcon(ticket.resource.kind), 14, 'color:var(--text-muted);')}
                              ${escapeHtml(formatResourceSummary(ticket.resource))}
                            </span>
                            ${
                              canNavigateToResource &&
                              getAdminJumpLabel(ticket.resource, ticket.authorUsername)
                                ? `
                                  <button
                                    type="button"
                                    class="btn btn-secondary btn-sm"
                                    style="width: fit-content; padding: 3px 8px; font-size: 0.73rem;"
                                    data-hd-jump-ticket="${escapeHtml(ticket.id)}"
                                  >
                                    ${iconSvg('externalLink', 12)} Перейти к сервису
                                  </button>
                                `
                                : ''
                            }
                          </div>
                        </td>
                        ${
                          actorRole === 'admin'
                            ? `<td style="font-weight: 600;">${escapeHtml(ticket.authorUsername)}</td>`
                            : ''
                        }
                        <td><span class="${prioCls}">${escapeHtml(prioMeta.label)}</span></td>
                        <td><span class="${statusBadgeClass(ticket.status)}">${escapeHtml(statusMeta.label)}</span></td>
                        <td>
                          <div style="display: flex; flex-direction: column; gap: 3px;">
                            <span class="${slaBadgeClass(sla.state)}" style="width: fit-content;">${escapeHtml(sla.label)}</span>
                            <span style="font-size: 0.74rem; color: var(--text-muted);">${escapeHtml(sla.detailText)}</span>
                          </div>
                        </td>
                        <td style="text-align: right; white-space: nowrap;">
                          <div style="display: inline-flex; gap: 6px;">
                            <button type="button" class="btn btn-secondary btn-sm" data-hd-open-in-split="${escapeHtml(ticket.id)}">
                              Открыть
                            </button>
                            <button
                              type="button"
                              class="btn btn-danger btn-sm"
                              title="Удалить обращение"
                              data-hd-table-delete="${escapeHtml(ticket.id)}"
                            >
                              ${iconSvg('trash', 13)}
                            </button>
                          </div>
                        </td>
                      </tr>
                    `;
                  })
                  .join('')
          }
        </tbody>
      </table>
    </div>
  `;
}
