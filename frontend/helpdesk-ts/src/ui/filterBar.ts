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
    filters.slaFilter !== 'all'
  );
}

/**
 * Единая панель сегментированных вкладок `.explorer-seg-tabs` + поиск + `CustomSelect`
 * в точном стиле `DataExplorerPanel.jsx`.
 */
export function renderFilterBarHtml(options: {
  readonly filters: TicketFilterState;
  readonly metrics: HelpDeskDashboardMetrics;
  readonly viewMode: HelpDeskViewMode;
  readonly openSelectId: string | null;
}): string {
  const { filters, metrics, viewMode, openSelectId } = options;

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

  const isAll = filters.status === 'all' && filters.slaFilter === 'all';
  const isActive = filters.status === 'active_only' && filters.slaFilter === 'all';
  const isWaiting = filters.status === 'waiting_customer';
  const isResolved = filters.status === 'resolved';
  const isBreached = filters.slaFilter === 'breached';

  return `
    <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px;">
      <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 10px;">
        <!-- Переключатель представления (Инспектор / Таблица) -->
        <div class="explorer-seg-tabs">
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

        <!-- Сегментированные фильтры статусов со счётчиками -->
        <div class="explorer-seg-tabs">
          <button
            type="button"
            class="explorer-seg-tab ${isAll ? 'active' : ''}"
            data-hd-chip="all"
            style="padding: 7px 12px; font-size: 0.84rem;"
          >
            Все <span class="explorer-seg-count">${metrics.totalVisible}</span>
          </button>
          <button
            type="button"
            class="explorer-seg-tab ${isActive ? 'active' : ''}"
            data-hd-chip="active_only"
            style="padding: 7px 12px; font-size: 0.84rem;"
          >
            Открытые <span class="explorer-seg-count">${metrics.openCount}</span>
          </button>
          <button
            type="button"
            class="explorer-seg-tab ${isWaiting ? 'active' : ''}"
            data-hd-chip="waiting_customer"
            style="padding: 7px 12px; font-size: 0.84rem;"
          >
            Ожидают ответа
            ${metrics.waitingCustomerCount > 0 ? `<span class="explorer-seg-count">${metrics.waitingCustomerCount}</span>` : ''}
          </button>
          <button
            type="button"
            class="explorer-seg-tab ${isResolved ? 'active' : ''}"
            data-hd-chip="resolved"
            style="padding: 7px 12px; font-size: 0.84rem;"
          >
            Решено
          </button>
          <button
            type="button"
            class="explorer-seg-tab ${isBreached ? 'active' : ''}"
            data-hd-chip="sla_breached"
            style="padding: 7px 12px; font-size: 0.84rem;"
          >
            Просрочен SLA
            ${metrics.breachedCount > 0 ? `<span class="explorer-seg-count danger">${metrics.breachedCount}</span>` : ''}
          </button>
        </div>
      </div>

      <!-- Поиск + CustomSelect категории и сортировки -->
      <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 10px; flex: 1 1 360px; justify-content: flex-end;">
        <div style="position: relative; min-width: 220px; max-width: 340px; flex: 1 1 220px;">
          <span style="position: absolute; left: 12px; top: 50%; transform: translateY(-50%); color: var(--text-muted); pointer-events: none; display: inline-flex;">
            ${iconSvg('search', 15)}
          </span>
          <input
            type="search"
            id="hd-search-input"
            class="form-control"
            style="padding-left: 36px; height: 38px; font-size: 0.86rem;"
            placeholder="Поиск по HD-коду, теме, ресурсу, автору..."
            value="${escapeHtml(filters.searchQuery)}"
          />
        </div>

        ${renderCustomSelectHtml({
          id: 'filter-category',
          value: filters.category,
          items: categoryItems,
          openSelectId,
          compact: true,
          style: 'width: 215px;',
        })}

        ${renderCustomSelectHtml({
          id: 'filter-sort',
          value: filters.sortBy as TicketSortBy,
          items: sortItems,
          openSelectId,
          compact: true,
          style: 'width: 185px;',
        })}

        ${
          hasNonDefaultFilters(filters)
            ? `<button type="button" class="btn btn-secondary btn-sm" style="height: 38px;" data-hd-action="reset-filters">Сбросить</button>`
            : ''
        }
      </div>
    </div>
  `;
}
