import { formatDurationRu } from '../domain/sla.ts';
import type {
  HelpDeskDashboardMetrics,
  TicketFilterState,
  UserRole,
} from '../types/helpdesk.ts';
import { iconSvg } from './icons.ts';

/**
 * Четыре сводные плитки в точном стиле AuditPanel / HostStats хостинга ByteBurners:
 * `.grid-cols-4` -> `.glass-card` + `.connect-tile-icon` (44x44) + крупное число + `.text-muted`.
 */
export function renderKpiCardsHtml(
  metrics: HelpDeskDashboardMetrics,
  filters: TicketFilterState,
  role: UserRole
): string {
  const complianceText =
    metrics.slaCompliancePercent !== null
      ? `${metrics.slaCompliancePercent}%`
      : '—';

  const mttrText =
    metrics.avgResolutionMinutes !== null
      ? formatDurationRu(metrics.avgResolutionMinutes * 60_000)
      : 'нет данных';

  const activeOutline =
    filters.status === 'active_only'
      ? 'border-color: var(--accent-primary);'
      : '';
  const breachedOutline =
    filters.slaFilter === 'breached'
      ? 'border-color: var(--status-danger);'
      : '';
  const pausedOutline =
    filters.slaFilter === 'paused'
      ? 'border-color: var(--accent-primary);'
      : '';

  return `
    <div class="grid-cols-4" style="margin-bottom: 20px;">
      <div
        class="glass-card interactive"
        role="button"
        tabindex="0"
        data-hd-quick-filter="active"
        style="padding: 18px 20px; display: flex; align-items: center; gap: 14px; cursor: pointer; ${activeOutline}"
      >
        <div class="connect-tile-icon" style="width: 44px; height: 44px; margin: 0;">
          ${iconSvg('messageSquare', 20)}
        </div>
        <div>
          <div style="font-size: 1.5rem; font-weight: 800; color: var(--text-heading); line-height: 1.1;">
            ${metrics.openCount}
          </div>
          <div class="text-muted" style="font-size: 0.8rem;">
            ${role === 'admin' ? 'Открыто в очереди' : 'Мои открытые'} · всего ${metrics.totalVisible}
          </div>
        </div>
      </div>

      <div
        class="glass-card interactive"
        role="button"
        tabindex="0"
        data-hd-quick-filter="breached"
        style="padding: 18px 20px; display: flex; align-items: center; gap: 14px; cursor: pointer; ${breachedOutline}"
      >
        <div
          class="connect-tile-icon"
          style="width: 44px; height: 44px; margin: 0; ${
            metrics.breachedCount > 0
              ? 'background: var(--status-danger-bg); color: var(--status-danger);'
              : 'background: var(--bg-surface-hover); color: var(--text-secondary);'
          }"
        >
          ${iconSvg('alertTriangle', 20)}
        </div>
        <div>
          <div style="font-size: 1.5rem; font-weight: 800; color: ${
            metrics.breachedCount > 0 ? 'var(--status-danger)' : 'var(--text-heading)'
          }; line-height: 1.1;">
            ${metrics.breachedCount}
          </div>
          <div class="text-muted" style="font-size: 0.8rem;">
            Нарушен SLA · риск срыва: ${metrics.atRiskCount}
          </div>
        </div>
      </div>

      <div
        class="glass-card interactive"
        role="button"
        tabindex="0"
        data-hd-quick-filter="paused"
        style="padding: 18px 20px; display: flex; align-items: center; gap: 14px; cursor: pointer; ${pausedOutline}"
      >
        <div
          class="connect-tile-icon"
          style="width: 44px; height: 44px; margin: 0; background: var(--bg-surface-hover); color: var(--text-primary);"
        >
          ${iconSvg('pauseCircle', 20)}
        </div>
        <div>
          <div style="font-size: 1.5rem; font-weight: 800; color: var(--text-heading); line-height: 1.1;">
            ${metrics.waitingCustomerCount}
          </div>
          <div class="text-muted" style="font-size: 0.8rem;">
            Ожидают клиента (пауза SLA)
          </div>
        </div>
      </div>

      <div
        class="glass-card"
        style="padding: 18px 20px; display: flex; align-items: center; gap: 14px;"
      >
        <div
          class="connect-tile-icon"
          style="width: 44px; height: 44px; margin: 0; background: var(--status-success-bg); color: var(--status-success);"
        >
          ${iconSvg('checkCircle', 20)}
        </div>
        <div>
          <div style="font-size: 1.5rem; font-weight: 800; color: var(--text-heading); line-height: 1.1;">
            ${complianceText}
          </div>
          <div class="text-muted" style="font-size: 0.8rem;">
            В рамках SLA · среднее ${mttrText}
          </div>
        </div>
      </div>
    </div>
  `;
}
