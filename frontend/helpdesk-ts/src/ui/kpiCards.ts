import { formatDurationRu } from '../domain/sla.ts';
import type {
  HelpDeskDashboardMetrics,
  TicketFilterState,
  UserRole,
} from '../types/helpdesk.ts';
import { iconSvg } from './icons.ts';

/**
 * 4 крупные карточки сводки на базе `.explorer-kpi-grid` / `.explorer-kpi-card`
 * (точный паттерн `DataExplorerPanel.jsx`).
 */
export function renderKpiCardsHtml(
  metrics: HelpDeskDashboardMetrics,
  filters: TicketFilterState,
  role: UserRole
): string {
  const hasEvaluatedTickets =
    metrics.slaCompliancePercent !== null && metrics.slaEligibleCount > 0;

  const complianceText = hasEvaluatedTickets
    ? `${metrics.slaCompliancePercent}%`
    : '—';

  const complianceColor = !hasEvaluatedTickets
    ? 'var(--text-heading)'
    : (metrics.slaCompliancePercent ?? 100) >= 90
      ? 'var(--status-success)'
      : (metrics.slaCompliancePercent ?? 100) >= 70
        ? 'var(--status-warning)'
        : 'var(--status-danger)';

  const mttrText =
    metrics.avgResolutionMinutes !== null
      ? formatDurationRu(metrics.avgResolutionMinutes * 60_000)
      : '—';

  const isActiveSelected =
    filters.status === 'active_only' && filters.slaFilter === 'all';
  const isBreachedSelected = filters.slaFilter === 'breached';
  const isPausedSelected = filters.status === 'waiting_customer';

  return `
    <div class="explorer-kpi-grid">
      <button
        type="button"
        class="explorer-kpi-card hd-kpi-clickable ${isActiveSelected ? 'is-selected' : ''}"
        data-hd-quick-filter="active"
      >
        <div class="explorer-kpi-label">
          <span>${role === 'admin' ? 'Активная очередь' : 'Мои открытые обращения'}</span>
          <span style="color: var(--accent-primary); display: inline-flex;">${iconSvg('messageSquare', 18)}</span>
        </div>
        <div class="explorer-kpi-value" style="${metrics.openCount === 0 ? 'font-size: 1.35rem; color: var(--text-secondary);' : ''}">
          ${metrics.openCount > 0 ? metrics.openCount : 'Свободно'}
        </div>
        <div class="explorer-kpi-sub">
          ${
            metrics.totalVisible === 0
              ? 'Активных обращений пока нет'
              : `Всего обращений: <strong>${metrics.totalVisible}</strong>${
                  metrics.resolvedOrClosedCount > 0
                    ? ` · Решено: <strong>${metrics.resolvedOrClosedCount}</strong>`
                    : ''
                }`
          }
        </div>
      </button>

      <button
        type="button"
        class="explorer-kpi-card hd-kpi-clickable ${isBreachedSelected ? 'is-selected-danger' : ''}"
        data-hd-quick-filter="breached"
      >
        <div class="explorer-kpi-label">
          <span>Контроль сроков SLA</span>
          <span style="color: ${metrics.breachedCount > 0 ? 'var(--status-danger)' : 'var(--status-success)'}; display: inline-flex;">
            ${metrics.breachedCount > 0 ? iconSvg('alertTriangle', 18) : iconSvg('checkCircle', 18)}
          </span>
        </div>
        <div
          class="explorer-kpi-value"
          style="color: ${metrics.breachedCount > 0 ? 'var(--status-danger)' : 'var(--status-success)'};"
        >
          ${metrics.breachedCount > 0 ? `${metrics.breachedCount} просрочено` : 'В норме'}
        </div>
        <div class="explorer-kpi-sub">
          ${
            metrics.atRiskCount > 0
              ? `Риск срыва (&lt; 25% окна): <strong>${metrics.atRiskCount}</strong>`
              : 'Критических отклонений нет'
          }
        </div>
      </button>

      <button
        type="button"
        class="explorer-kpi-card hd-kpi-clickable ${isPausedSelected ? 'is-selected' : ''}"
        data-hd-quick-filter="waiting"
      >
        <div class="explorer-kpi-label">
          <span>Ожидание клиента</span>
          <span style="color: #0284c7; display: inline-flex;">${iconSvg('pauseCircle', 18)}</span>
        </div>
        <div class="explorer-kpi-value" style="${metrics.waitingCustomerCount === 0 ? 'font-size: 1.35rem; color: var(--text-secondary);' : ''}">
          ${metrics.waitingCustomerCount > 0 ? metrics.waitingCustomerCount : 'Нет пауз'}
        </div>
        <div class="explorer-kpi-sub">
          ${metrics.waitingCustomerCount > 0 ? 'Таймер SLA поставлен на паузу' : 'Все открытые заявки в работе'}
        </div>
      </button>

      <div class="explorer-kpi-card">
        <div class="explorer-kpi-label">
          <span>Соблюдение SLA</span>
          <span style="color: ${hasEvaluatedTickets ? complianceColor : 'var(--text-muted)'}; display: inline-flex;">${iconSvg('shieldCheck', 18)}</span>
        </div>
        <div class="explorer-kpi-value" style="color: ${complianceColor};">${complianceText}</div>
        <div class="explorer-kpi-sub">
          ${
            hasEvaluatedTickets
              ? `В норме: <strong>${metrics.slaCompliantCount} из ${metrics.slaEligibleCount}</strong> · Ср. решение: <strong>${mttrText}</strong>`
              : 'Нет оценённых обращений'
          }
        </div>
      </div>
    </div>
  `;
}
