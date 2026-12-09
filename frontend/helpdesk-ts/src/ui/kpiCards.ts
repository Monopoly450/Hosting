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
  const complianceText =
    metrics.slaCompliancePercent !== null
      ? `${metrics.slaCompliancePercent}%`
      : '100%';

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
        <div class="explorer-kpi-value">${metrics.openCount}</div>
        <div class="explorer-kpi-sub">
          Всего обращений: <strong>${metrics.totalVisible}</strong> · Решено: <strong>${metrics.resolvedOrClosedCount}</strong>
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
        <div class="explorer-kpi-value">${metrics.waitingCustomerCount}</div>
        <div class="explorer-kpi-sub">
          Таймер SLA поставлен на паузу
        </div>
      </button>

      <div class="explorer-kpi-card">
        <div class="explorer-kpi-label">
          <span>Соблюдение SLA</span>
          <span style="color: var(--status-success); display: inline-flex;">${iconSvg('shieldCheck', 18)}</span>
        </div>
        <div class="explorer-kpi-value">${complianceText}</div>
        <div class="explorer-kpi-sub">
          Среднее время решения: <strong>${mttrText}</strong>
        </div>
      </div>
    </div>
  `;
}
