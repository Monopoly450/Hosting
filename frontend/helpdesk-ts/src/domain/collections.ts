import type {
  HelpDeskActor,
  HelpDeskDashboardMetrics,
  SupportTicket,
  TicketCategory,
  TicketFilterState,
  TicketPriority,
} from '../types/helpdesk.ts';
import { PRIORITY_META, STATUS_META, formatResourceSummary } from './metadata.ts';
import { computeSlaUrgencyRank, evaluateTicketSla } from './sla.ts';

export const DEFAULT_FILTER_STATE: TicketFilterState = {
  searchQuery: '',
  status: 'all',
  priority: 'all',
  category: 'all',
  resourceKind: 'all',
  slaFilter: 'all',
  assigneeScope: 'all',
  sortBy: 'sla_urgency',
};

/**
 * Применяет правила ролевой видимости (RBAC) к коллекции тикетов:
 * - `admin` видит все тикеты со всеми внутренними заметками;
 * - `student` видит ТОЛЬКО свои тикеты, а скрытые заметки инженеров (`isInternal: true`) вырезаются.
 */
export function scopeTicketsForActor(
  tickets: readonly SupportTicket[],
  actor: HelpDeskActor
): readonly SupportTicket[] {
  if (actor.role === 'admin') {
    return tickets;
  }

  return tickets
    .filter((ticket) => ticket.authorUsername === actor.username)
    .map((ticket) => ({
      ...ticket,
      messages: ticket.messages.filter((msg) => !msg.isInternal),
    }));
}

/**
 * Поиск, многокритериальная фильтрация и сортировка коллекции обращений.
 */
export function queryTickets(
  scopedTickets: readonly SupportTicket[],
  filters: TicketFilterState,
  nowMs: number = Date.now(),
  viewerUsername?: string
): readonly SupportTicket[] {
  const normalizedQuery = filters.searchQuery.trim().toLowerCase();

  const filtered = scopedTickets.filter((ticket) => {
    // 0. Фильтр «Назначены мне» для преподавателя / администратора
    if (
      filters.assigneeScope === 'mine' &&
      viewerUsername &&
      ticket.assigneeUsername !== viewerUsername
    ) {
      return false;
    }

    // 1. Статус
    if (filters.status === 'active_only') {
      if (STATUS_META[ticket.status].isTerminal) {
        return false;
      }
    } else if (filters.status !== 'all' && ticket.status !== filters.status) {
      return false;
    }

    // 2. Приоритет
    if (filters.priority !== 'all' && ticket.priority !== filters.priority) {
      return false;
    }

    // 3. Категория
    if (filters.category !== 'all' && ticket.category !== filters.category) {
      return false;
    }

    // 4. Тип ресурса хостинга
    if (
      filters.resourceKind !== 'all' &&
      ticket.resource.kind !== filters.resourceKind
    ) {
      return false;
    }

    // 5. Состояние SLA
    if (filters.slaFilter !== 'all') {
      const sla = evaluateTicketSla(ticket, nowMs);
      if (sla.state !== filters.slaFilter) {
        return false;
      }
    }

    // 6. Полнотекстовый поиск по коду, теме, описанию, ресурсу, автору и тегам
    if (normalizedQuery.length > 0) {
      const haystack = [
        ticket.code,
        ticket.title,
        ticket.description,
        ticket.authorUsername,
        ticket.assigneeUsername ?? '',
        ticket.resource.name,
        formatResourceSummary(ticket.resource),
        ...ticket.tags,
      ]
        .join(' ')
        .toLowerCase();

      if (!haystack.includes(normalizedQuery)) {
        return false;
      }
    }

    return true;
  });

  // Сортировка новой копии массива без мутации исходной коллекции
  return [...filtered].sort((a, b) => {
    switch (filters.sortBy) {
      case 'sla_urgency': {
        const diff =
          computeSlaUrgencyRank(a, nowMs) - computeSlaUrgencyRank(b, nowMs);
        if (diff !== 0) return diff;
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      }
      case 'priority_desc': {
        const weightDiff =
          PRIORITY_META[b.priority].weight - PRIORITY_META[a.priority].weight;
        if (weightDiff !== 0) return weightDiff;
        return computeSlaUrgencyRank(a, nowMs) - computeSlaUrgencyRank(b, nowMs);
      }
      case 'created_desc':
        return Date.parse(b.createdAt) - Date.parse(a.createdAt);
      case 'updated_desc':
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    }
  });
}

/**
 * Агрегирует аналитические показатели очереди обращений (KPI дашборда и SLA).
 */
export function computeDashboardMetrics(
  scopedTickets: readonly SupportTicket[],
  nowMs: number = Date.now()
): HelpDeskDashboardMetrics {
  const byCategory: Record<TicketCategory, number> = {
    vm_compute: 0,
    network_dns_tls: 0,
    database_storage: 0,
    quota_billing: 0,
    deployment_ci: 0,
    security_access: 0,
  };

  const byPriority: Record<TicketPriority, number> = {
    low: 0,
    normal: 0,
    high: 0,
    critical: 0,
  };

  let openCount = 0;
  let waitingCustomerCount = 0;
  let resolvedOrClosedCount = 0;
  let breachedCount = 0;
  let atRiskCount = 0;

  let slaEligibleCount = 0;
  let slaCompliantCount = 0;

  let completedCountForMttr = 0;
  let totalResolutionActiveMs = 0;

  for (const ticket of scopedTickets) {
    byCategory[ticket.category] += 1;
    byPriority[ticket.priority] += 1;

    if (ticket.status === 'waiting_customer') {
      waitingCustomerCount += 1;
    }

    if (ticket.status === 'resolved' || ticket.status === 'closed') {
      resolvedOrClosedCount += 1;
    } else if (ticket.status !== 'cancelled') {
      openCount += 1;
    }

    const sla = evaluateTicketSla(ticket, nowMs);

    if (sla.state === 'breached') {
      breachedCount += 1;
    } else if (sla.state === 'at_risk') {
      atRiskCount += 1;
    }

    if (sla.state !== 'exempt') {
      slaEligibleCount += 1;
      // Тикет соблюдает SLA только если не превысил целевое окно (включая тикеты на паузе)
      if (sla.remainingMs >= 0) {
        slaCompliantCount += 1;
      }
    }

    if (ticket.status === 'resolved' || ticket.status === 'closed') {
      completedCountForMttr += 1;
      totalResolutionActiveMs += sla.activeElapsedMs;
    }
  }

  const slaCompliancePercent =
    slaEligibleCount > 0
      ? Math.round((slaCompliantCount / slaEligibleCount) * 100)
      : null;

  const avgResolutionMinutes =
    completedCountForMttr > 0
      ? Math.max(
          1,
          Math.round(totalResolutionActiveMs / completedCountForMttr / 60_000)
        )
      : null;

  return {
    totalVisible: scopedTickets.length,
    openCount,
    waitingCustomerCount,
    resolvedOrClosedCount,
    breachedCount,
    atRiskCount,
    slaEligibleCount,
    slaCompliantCount,
    slaCompliancePercent,
    avgResolutionMinutes,
    byCategory,
    byPriority,
  };
}
