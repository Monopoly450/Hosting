import { CATEGORY_META } from '../domain/metadata.ts';
import type {
  HelpDeskDashboardMetrics,
  TicketCategory,
  TicketFilterState,
  TicketSortBy,
} from '../types/helpdesk.ts';
import { renderCustomSelectHtml, type SelectOptionItem } from './customSelect.ts';
import { escapeHtml } from './dom.ts';
import { iconSvg } from './icons.ts';

export type HelpDeskViewMode = 'split' | 'table';

export function hasNonDefaultFilters(filters: TicketFilterState): boolean {
  return (
    filters.searchQuery.trim() !== '' ||
    filters.status !== 'all' ||
    filters.priority !== 'all' ||
    filters.category !== 'all' ||
    filters.resourceKind !== 'all' ||
    filters.slaFilter !== 'all' ||
    (filters.assigneeScope ?? 'all') !== 'all'
  );
}

/**
 * Выровненная двухрядная панель управления очередью обращений:
 * Верхний ряд — сегментированные фильтры статусов слева и переключатель «Инспектор / Таблица» справа.
 * Нижний ряд — полноширинный поиск на всю свободную ширину + фильтры категории и сортировки.
 */
export function renderFilterBarHtml(options: {
  readonly filters: TicketFilterState;
  readonly metrics: HelpDeskDashboardMetrics;
  readonly myAssignedCount?: number;
  readonly viewMode: HelpDeskViewMode;
  readonly openSelectId: string | null;
}): string {
  const {
    filters,
    metrics,
    myAssignedCount = 0,
    viewMode,
    openSelectId,
  } = options;

  const categoryItems: readonly SelectOptionItem[] = [
    { value: 'all', label: 'Все категории' },
    ...(Object.keys(CATEGORY_META) as TicketCategory[]).map((cat) => ({
      value: cat,
      label: CATEGORY_META[cat].label,
    })),
  ];

  const sortItems: readonly SelectOptionItem[] = [
    { value: 'sla_urgency', label: 'По срочности SLA' },
    { value: 'priority_desc', label: 'По приоритету' },
    { value: 'updated_desc', label: 'По обновлению' },
    { value: 'created_desc', label: 'Сначала новые' },
  ];

  const isMine = (filters.assigneeScope ?? 'all') === 'mine';
  const isAll =
    !isMine && filters.status === 'all' && filters.slaFilter === 'all';
  const isActive =
    !isMine && filters.status === 'active_only' && filters.slaFilter === 'all';
  const isWaiting = !isMine && filters.status === 'waiting_customer';
  const isResolved = !isMine && filters.status === 'resolved';
  const isBreached = !isMine && filters.slaFilter === 'breached';
  const showReset = hasNonDefaultFilters(filters);

  return `
    <div class="hd-toolbar-card">
      <div class="hd-toolbar-top">
        <!-- Сегментированные фильтры статусов со счётчиками -->
        <div class="explorer-seg-tabs hd-seg-tabs-uniform">
          <button
            type="button"
            class="explorer-seg-tab ${isAll ? 'active' : ''}"
            data-hd-chip="all"
          >
            Все <span class="explorer-seg-count">${metrics.totalVisible}</span>
          </button>
          <button
            type="button"
            class="explorer-seg-tab ${isMine ? 'active' : ''}"
            data-hd-chip="assigned_mine"
            title="Обращения, назначенные лично вам"
          >
            Назначены мне <span class="explorer-seg-count">${myAssignedCount}</span>
          </button>
          <button
            type="button"
            class="explorer-seg-tab ${isActive ? 'active' : ''}"
            data-hd-chip="active_only"
          >
            Открытые <span class="explorer-seg-count">${metrics.openCount}</span>
          </button>
          <button
            type="button"
            class="explorer-seg-tab ${isWaiting ? 'active' : ''}"
            data-hd-chip="waiting_customer"
          >
            Ожидают ответа
            ${metrics.waitingCustomerCount > 0 ? `<span class="explorer-seg-count">${metrics.waitingCustomerCount}</span>` : ''}
          </button>
          <button
            type="button"
            class="explorer-seg-tab ${isResolved ? 'active' : ''}"
            data-hd-chip="resolved"
          >
            Решено
          </button>
          <button
            type="button"
            class="explorer-seg-tab ${isBreached ? 'active' : ''}"
            data-hd-chip="sla_breached"
          >
            Просрочен SLA
            ${metrics.breachedCount > 0 ? `<span class="explorer-seg-count danger">${metrics.breachedCount}</span>` : ''}
          </button>
        </div>

        <!-- Переключатель представления (Инспектор / Таблица) по правому краю -->
        <div class="explorer-seg-tabs hd-seg-tabs-uniform">
          <button
            type="button"
            class="explorer-seg-tab ${viewMode === 'split' ? 'active' : ''}"
            data-hd-view-mode="split"
          >
            ${iconSvg('columns', 15)} Инспектор
          </button>
          <button
            type="button"
            class="explorer-seg-tab ${viewMode === 'table' ? 'active' : ''}"
            data-hd-view-mode="table"
          >
            ${iconSvg('table', 15)} Таблица
          </button>
        </div>
      </div>

      <!-- Поиск на всю ширину + выбор категории и сортировки по одной линии -->
      <div class="hd-toolbar-controls ${showReset ? 'has-reset' : ''}">
        <div class="hd-search-box">
          <span class="hd-search-icon">
            ${iconSvg('search', 15)}
          </span>
          <input
            type="text"
            id="hd-search-input"
            class="form-control hd-toolbar-input"
            placeholder="Поиск по коду HD, теме обращения, привязанному сервису или автору..."
            value="${escapeHtml(filters.searchQuery)}"
          />
        </div>

        ${renderCustomSelectHtml({
          id: 'filter-category',
          value: filters.category,
          items: categoryItems,
          openSelectId,
          compact: true,
          style: 'width: 100%;',
        })}

        ${renderCustomSelectHtml({
          id: 'filter-sort',
          value: filters.sortBy as TicketSortBy,
          items: sortItems,
          openSelectId,
          compact: true,
          style: 'width: 100%;',
        })}

        ${
          showReset
            ? `<button type="button" class="btn btn-secondary btn-sm hd-toolbar-reset" data-hd-action="reset-filters">${iconSvg('x', 13)} Сбросить</button>`
            : ''
        }
      </div>
    </div>
  `;
}
