import { CATEGORY_META } from '../domain/metadata.ts';
import type {
  TicketCategory,
  TicketFilterState,
  TicketSortBy,
} from '../types/helpdesk.ts';
import { escapeHtml } from './dom.ts';
import { iconSvg } from './icons.ts';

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
 * Компактная строка поиска и `.filter-chip` в точном стиле DnsManagerPanel / AuditPanel.
 * Без нагромождения шести выпадающих списков в ряд.
 */
export function renderFilterBarHtml(filters: TicketFilterState): string {
  const statusChips: readonly {
    readonly key: string;
    readonly label: string;
    readonly isActive: boolean;
  }[] = [
    {
      key: 'all',
      label: 'Все',
      isActive: filters.status === 'all' && filters.slaFilter === 'all',
    },
    {
      key: 'active_only',
      label: 'Активные',
      isActive: filters.status === 'active_only' && filters.slaFilter === 'all',
    },
    {
      key: 'new',
      label: 'Новые',
      isActive: filters.status === 'new',
    },
    {
      key: 'in_progress',
      label: 'В работе',
      isActive: filters.status === 'in_progress',
    },
    {
      key: 'waiting_customer',
      label: 'Ожидают ответа',
      isActive: filters.status === 'waiting_customer',
    },
    {
      key: 'resolved',
      label: 'Решено',
      isActive: filters.status === 'resolved',
    },
    {
      key: 'sla_breached',
      label: 'Просрочен SLA',
      isActive: filters.slaFilter === 'breached',
    },
    {
      key: 'sla_at_risk',
      label: 'Риск срыва',
      isActive: filters.slaFilter === 'at_risk',
    },
  ];

  const sortOptions: readonly { value: TicketSortBy; label: string }[] = [
    { value: 'sla_urgency', label: 'По срочности SLA' },
    { value: 'priority_desc', label: 'По приоритету' },
    { value: 'updated_desc', label: 'По обновлению' },
    { value: 'created_desc', label: 'Сначала новые' },
  ];

  return `
    <div class="hd-toolbar-row">
      <div class="hd-search-wrap">
        <span class="hd-search-icon">${iconSvg('search', 15)}</span>
        <input
          type="search"
          id="hd-search-input"
          class="form-control"
          style="padding-left: 36px; padding-top: 8px; padding-bottom: 8px; font-size: 0.85rem;"
          placeholder="Поиск по коду HD-..., теме, имени ВМ/БД, автору или тегу"
          value="${escapeHtml(filters.searchQuery)}"
        />
      </div>

      <select
        class="form-control"
        data-hd-filter="category"
        aria-label="Категория"
        style="width: auto; min-width: 210px; padding-top: 8px; padding-bottom: 8px; font-size: 0.84rem;"
      >
        <option value="all" ${filters.category === 'all' ? 'selected' : ''}>Все категории</option>
        ${(Object.keys(CATEGORY_META) as TicketCategory[])
          .map(
            (cat) =>
              `<option value="${cat}" ${filters.category === cat ? 'selected' : ''}>${escapeHtml(CATEGORY_META[cat].label)}</option>`
          )
          .join('')}
      </select>

      <select
        class="form-control"
        data-hd-filter="sortBy"
        aria-label="Сортировка"
        style="width: auto; min-width: 175px; padding-top: 8px; padding-bottom: 8px; font-size: 0.84rem;"
      >
        ${sortOptions
          .map(
            (opt) =>
              `<option value="${opt.value}" ${filters.sortBy === opt.value ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`
          )
          .join('')}
      </select>
    </div>

    <div style="display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-bottom: 18px;">
      ${statusChips
        .map(
          (chip) => `
            <button
              type="button"
              class="filter-chip ${chip.isActive ? 'active' : ''}"
              data-hd-chip="${chip.key}"
            >
              ${escapeHtml(chip.label)}
            </button>
          `
        )
        .join('')}
      ${
        hasNonDefaultFilters(filters)
          ? `<button type="button" class="btn btn-secondary btn-sm" data-hd-action="reset-filters">Сбросить</button>`
          : ''
      }
    </div>
  `;
}
