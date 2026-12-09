import { formatDurationRu } from '../domain/sla';
import type {
  HelpDeskDashboardMetrics,
  TicketFilterState,
  UserRole,
} from '../types/helpdesk';

export function renderKpiCardsHtml(
  metrics: HelpDeskDashboardMetrics,
  filters: TicketFilterState,
  role: UserRole
): string {
  const complianceText =
    metrics.slaCompliancePercent !== null
      ? `${metrics.slaCompliancePercent}%`
      : '—';
  const complianceClass =
    metrics.slaCompliancePercent === null
      ? ''
      : metrics.slaCompliancePercent >= 85
        ? 'hd-kpi-value--success'
        : metrics.slaCompliancePercent >= 65
          ? 'hd-kpi-value--warning'
          : 'hd-kpi-value--danger';

  const mttrText =
    metrics.avgResolutionMinutes !== null
      ? formatDurationRu(metrics.avgResolutionMinutes * 60_000)
      : '—';

  const isActiveOnly = filters.status === 'active_only';
  const isBreachedFilter = filters.slaFilter === 'breached';
  const isAtRiskFilter = filters.slaFilter === 'at_risk';
  const isPausedFilter = filters.slaFilter === 'paused';

  return `
    <section class="hd-kpi-grid" aria-label="Сводные показатели HelpDesk и SLA">
      <button
        type="button"
        class="hd-kpi-card hd-kpi-card--interactive ${isActiveOnly ? 'hd-kpi-card--active' : ''}"
        data-hd-quick-filter="active"
      >
        <span class="hd-kpi-label">${role === 'admin' ? 'Активная очередь' : 'Мои открытые тикеты'}</span>
        <span class="hd-kpi-value">${metrics.openCount}</span>
        <span class="hd-kpi-foot">Всего доступно: ${metrics.totalVisible} · Решено: ${metrics.resolvedOrClosedCount}</span>
      </button>

      <button
        type="button"
        class="hd-kpi-card hd-kpi-card--interactive ${isBreachedFilter ? 'hd-kpi-card--active' : ''}"
        data-hd-quick-filter="breached"
      >
        <span class="hd-kpi-label">Нарушение SLA</span>
        <span class="hd-kpi-value ${metrics.breachedCount > 0 ? 'hd-kpi-value--danger' : ''}">${metrics.breachedCount}</span>
        <span class="hd-kpi-foot">Клик для фильтра просроченных</span>
      </button>

      <button
        type="button"
        class="hd-kpi-card hd-kpi-card--interactive ${isAtRiskFilter ? 'hd-kpi-card--active' : ''}"
        data-hd-quick-filter="at_risk"
      >
        <span class="hd-kpi-label">Риск срыва (&lt; 25% окна)</span>
        <span class="hd-kpi-value ${metrics.atRiskCount > 0 ? 'hd-kpi-value--warning' : ''}">${metrics.atRiskCount}</span>
        <span class="hd-kpi-foot">Требуют приоритетной реакции</span>
      </button>

      <button
        type="button"
        class="hd-kpi-card hd-kpi-card--interactive ${isPausedFilter ? 'hd-kpi-card--active' : ''}"
        data-hd-quick-filter="paused"
      >
        <span class="hd-kpi-label">Ожидают клиента (Пауза SLA)</span>
        <span class="hd-kpi-value">${metrics.waitingCustomerCount}</span>
        <span class="hd-kpi-foot">Таймер SLA заморожен до ответа</span>
      </button>

      <div class="hd-kpi-card">
        <span class="hd-kpi-label">Соблюдение SLA / MTTR</span>
        <span class="hd-kpi-value ${complianceClass}">${complianceText}</span>
        <span class="hd-kpi-foot">Среднее активное решение: ${mttrText}</span>
      </div>
    </section>
  `;
}
