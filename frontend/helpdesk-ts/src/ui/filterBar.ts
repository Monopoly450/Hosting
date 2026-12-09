import {
  CATEGORY_META,
  PRIORITY_META,
  RESOURCE_KIND_LABELS,
  STATUS_META,
} from '../domain/metadata';
import type {
  ResourceKind,
  TicketCategory,
  TicketFilterState,
  TicketPriority,
  TicketSortBy,
  TicketStatus,
} from '../types/helpdesk';
import { escapeHtml } from './dom';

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

export function renderFilterBarHtml(filters: TicketFilterState): string {
  const statusOptions: readonly { value: TicketStatus | 'all' | 'active_only'; label: string }[] = [
    { value: 'all', label: 'Все статусы' },
    { value: 'active_only', label: 'Только активные' },
    ...(Object.keys(STATUS_META) as TicketStatus[]).map((st) => ({
      value: st,
      label: STATUS_META[st].label,
    })),
  ];

  const priorityOptions: readonly { value: TicketPriority | 'all'; label: string }[] = [
    { value: 'all', label: 'Любой приоритет' },
    ...(Object.keys(PRIORITY_META) as TicketPriority[]).map((pr) => ({
      value: pr,
      label: PRIORITY_META[pr].label,
    })),
  ];

  const categoryOptions: readonly { value: TicketCategory | 'all'; label: string }[] = [
    { value: 'all', label: 'Все категории' },
    ...(Object.keys(CATEGORY_META) as TicketCategory[]).map((cat) => ({
      value: cat,
      label: CATEGORY_META[cat].label,
    })),
  ];

  const resourceOptions: readonly { value: ResourceKind | 'all'; label: string }[] = [
    { value: 'all', label: 'Все ресурсы' },
    ...(Object.keys(RESOURCE_KIND_LABELS) as ResourceKind[]).map((rk) => ({
      value: rk,
      label: RESOURCE_KIND_LABELS[rk],
    })),
  ];

  const slaOptions: readonly {
    value: TicketFilterState['slaFilter'];
    label: string;
  }[] = [
    { value: 'all', label: 'Любой статус SLA' },
    { value: 'breached', label: 'SLA нарушен' },
    { value: 'at_risk', label: 'Риск срыва SLA' },
    { value: 'paused', label: 'SLA на паузе' },
  ];

  const sortOptions: readonly { value: TicketSortBy; label: string }[] = [
    { value: 'sla_urgency', label: 'Сортировка: срочность SLA' },
    { value: 'priority_desc', label: 'Сортировка: приоритет' },
    { value: 'updated_desc', label: 'Сортировка: обновлённые' },
    { value: 'created_desc', label: 'Сортировка: новые' },
  ];

  return `
    <section class="hd-filter-panel" aria-label="Поиск и фильтрация обращений">
      <input
        type="search"
        class="hd-input"
        id="hd-search-input"
        placeholder="Поиск по #HD-коду, теме, ресурсу, автору или тегу..."
        value="${escapeHtml(filters.searchQuery)}"
      />

      <select class="hd-select" data-hd-filter="status" aria-label="Фильтр по статусу">
        ${statusOptions
          .map(
            (opt) =>
              `<option value="${opt.value}" ${filters.status === opt.value ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`
          )
          .join('')}
      </select>

      <select class="hd-select" data-hd-filter="priority" aria-label="Фильтр по приоритету">
        ${priorityOptions
          .map(
            (opt) =>
              `<option value="${opt.value}" ${filters.priority === opt.value ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`
          )
          .join('')}
      </select>

      <select class="hd-select" data-hd-filter="category" aria-label="Фильтр по категории">
        ${categoryOptions
          .map(
            (opt) =>
              `<option value="${opt.value}" ${filters.category === opt.value ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`
          )
          .join('')}
      </select>

      <select class="hd-select" data-hd-filter="resourceKind" aria-label="Фильтр по типу ресурса">
        ${resourceOptions
          .map(
            (opt) =>
              `<option value="${opt.value}" ${filters.resourceKind === opt.value ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`
          )
          .join('')}
      </select>

      <select class="hd-select" data-hd-filter="slaFilter" aria-label="Фильтр по SLA">
        ${slaOptions
          .map(
            (opt) =>
              `<option value="${opt.value}" ${filters.slaFilter === opt.value ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`
          )
          .join('')}
      </select>

      <select class="hd-select" data-hd-filter="sortBy" aria-label="Порядок сортировки">
        ${sortOptions
          .map(
            (opt) =>
              `<option value="${opt.value}" ${filters.sortBy === opt.value ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`
          )
          .join('')}
      </select>
    </section>
  `;
}
