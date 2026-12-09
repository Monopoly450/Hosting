import {
  DEFAULT_FILTER_STATE,
  computeDashboardMetrics,
  queryTickets,
} from './domain/collections.ts';
import { normalizeUnknownError } from './services/errors.ts';
import { HostingApiHelpDeskGateway } from './services/hostingApiGateway.ts';
import { LocalStorageHelpDeskGateway } from './services/localStorageGateway.ts';
import { DEMO_ACTORS } from './services/seedData.ts';
import type {
  AsyncState,
  HelpDeskActor,
  HelpDeskGateway,
  HostingResourceRef,
  SupportTicket,
  TicketCategory,
  TicketFilterState,
  TicketPriority,
  TicketSortBy,
  TicketStatus,
} from './types/helpdesk.ts';
import {
  createInitialModalDraft,
  renderCreateTicketSlideOverHtml,
  type CreateModalDraftState,
} from './ui/createTicketModal.ts';
import { renderCustomSelectHtml } from './ui/customSelect.ts';
import { escapeHtml } from './ui/dom.ts';
import {
  hasNonDefaultFilters,
  renderFilterBarHtml,
  type HelpDeskViewMode,
} from './ui/filterBar.ts';
import { iconSvg } from './ui/icons.ts';
import { renderKpiCardsHtml } from './ui/kpiCards.ts';
import './ui/styles.css';
import {
  renderTicketDetailPaneHtml,
  type DetailUiDraftState,
} from './ui/ticketDetailView.ts';
import { renderTicketListPaneHtml } from './ui/ticketListView.ts';
import { renderTicketTableViewHtml } from './ui/ticketTableView.ts';

export interface HelpDeskMountOptions {
  readonly layout: 'standalone' | 'embedded';
  readonly initialGateway?: HelpDeskGateway;
  readonly initialActor?: HelpDeskActor;
  readonly getHostingAuthToken?: () => string | null;
  readonly initialSimulateFailure?: boolean;
}

export interface HelpDeskMountedApp {
  destroy(): void;
  setActor(actor: HelpDeskActor): void;
}

function createEmptyDetailDraft(): DetailUiDraftState {
  return {
    pendingTransitionTo: null,
    resolutionDraft: '',
    transitionCommentDraft: '',
    ratingDraft: 5,
    triagePriorityDraft: null,
    replyBodyDraft: '',
    replyIsInternal: false,
    fieldErrors: [],
  };
}

export function mountHelpDesk(
  container: HTMLElement,
  options: HelpDeskMountOptions
): HelpDeskMountedApp {
  const getToken =
    options.getHostingAuthToken ??
    ((): string | null => {
      try {
        return (
          window.localStorage.getItem('aegis_admin_token') ||
          window.localStorage.getItem('aegis_token')
        );
      } catch {
        return null;
      }
    });

  const localGateway = new LocalStorageHelpDeskGateway({
    initialSimulateFailure: options.initialSimulateFailure ?? false,
  });
  const apiGateway = new HostingApiHelpDeskGateway({
    getAuthToken: getToken,
    initialSimulateFailure: options.initialSimulateFailure ?? false,
  });

  let gateway: HelpDeskGateway =
    options.initialGateway ??
    (options.layout === 'embedded' ? apiGateway : localGateway);

  let actor: HelpDeskActor =
    options.initialActor ??
    DEMO_ACTORS[0] ?? {
      username: 'student_ivan',
      displayName: 'Иван Петров (Клиент)',
      role: 'student',
    };

  // Портал в document.body для боковой шторки создания тикета (аналог <Portal> в React),
  // чтобы оверлей перекрывал сайдбар и верхнюю панель хостинга без проблем с z-index.
  const portalRoot = document.createElement('div');
  portalRoot.setAttribute('data-hd-portal', 'true');
  document.body.appendChild(portalRoot);

  let listState: AsyncState<readonly SupportTicket[]> = { status: 'idle' };
  let ticketsCache: readonly SupportTicket[] = [];
  let resourcesCache: readonly HostingResourceRef[] = [
    {
      kind: 'general',
      id: 'general',
      name: 'Общий вопрос по панели ByteBurners',
    },
  ];

  let viewMode: HelpDeskViewMode = 'split';
  let openSelectId: string | null = null;
  let selectedTicketId: string | null = null;
  let filters: TicketFilterState = { ...DEFAULT_FILTER_STATE };
  let detailDraft: DetailUiDraftState = createEmptyDetailDraft();
  let modalDraft: CreateModalDraftState = createInitialModalDraft();
  let isMutating = false;
  let toastBanner: {
    readonly tone: 'success' | 'danger' | 'warning';
    readonly text: string;
  } | null = null;

  const syncSelection = (list: readonly SupportTicket[]): void => {
    if (list.length === 0) {
      selectedTicketId = null;
      return;
    }
    const stillExists = list.some((t) => t.id === selectedTicketId);
    if (!stillExists) {
      selectedTicketId = list[0]?.id ?? null;
      detailDraft = createEmptyDetailDraft();
    }
  };

  const render = (): void => {
    const activeEl = document.activeElement;
    const preserveSearchFocus =
      activeEl instanceof HTMLInputElement && activeEl.id === 'hd-search-input';
    const searchSelStart = preserveSearchFocus ? activeEl.selectionStart : null;
    const searchSelEnd = preserveSearchFocus ? activeEl.selectionEnd : null;

    const nowMs = Date.now();
    const visibleTickets = queryTickets(ticketsCache, filters, nowMs);
    const metrics = computeDashboardMetrics(ticketsCache, nowMs);
    const selectedTicket =
      ticketsCache.find((t) => t.id === selectedTicketId) ??
      visibleTickets[0] ??
      null;

    const currentTheme =
      document.documentElement.getAttribute('data-theme') ?? 'dark';
    const failActive = gateway.isFailureSimulationEnabled();

    const standaloneTopHeaderHtml =
      options.layout === 'standalone'
        ? `
          <header class="top-header">
            <div class="top-header-inner">
              <div style="display: flex; align-items: center; gap: 12px;">
                <span class="logo-icon">${iconSvg('layers', 18)}</span>
                <div style="display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap;">
                  <span style="font-size: 1.12rem; font-weight: 700; color: var(--text-heading); letter-spacing: -0.3px;">ByteBurners</span>
                  <span style="font-size: 0.9rem; color: var(--text-secondary); font-weight: 500;">Поддержка и SLA</span>
                  <span class="badge" style="font-family: var(--font-mono);">
                    ${gateway.kind === 'local' ? 'localStorage' : '/api/helpdesk'}
                  </span>
                </div>
              </div>

              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                ${
                  gateway.kind === 'local'
                    ? renderCustomSelectHtml({
                        id: 'standalone-actor',
                        value: actor.username,
                        items: DEMO_ACTORS.map((a) => ({
                          value: a.username,
                          label: a.displayName,
                        })),
                        openSelectId,
                        compact: true,
                        style: 'width: 230px;',
                      })
                    : `<span class="badge badge-info">${iconSvg('user', 12)} ${escapeHtml(actor.username)}</span>`
                }

                <button
                  type="button"
                  class="btn ${failActive ? 'btn-danger' : 'btn-secondary'} btn-sm"
                  style="height: 38px;"
                  data-hd-action="toggle-failure"
                  title="Проверка обработки отказа асинхронного запроса"
                >
                  ${iconSvg('wifiOff', 14)} ${failActive ? 'Сбой API: вкл' : 'Тест отказа API'}
                </button>

                ${
                  gateway.kind === 'local'
                    ? `
                      <button type="button" class="btn btn-secondary btn-sm" style="height: 38px;" data-hd-action="reset-demo" ${isMutating ? 'disabled' : ''}>
                        ${iconSvg('rotateCcw', 14)} Сброс
                      </button>
                    `
                    : ''
                }

                <button type="button" class="header-icon-btn" style="width: 38px; height: 38px;" data-hd-action="toggle-theme" title="Сменить тему">
                  ${currentTheme === 'dark' ? iconSvg('sun', 16) : iconSvg('moon', 16)}
                </button>
              </div>
            </div>
          </header>
        `
        : '';

    const errorAlertHtml =
      listState.status === 'error'
        ? `
          <div class="alert alert-danger" role="alert" style="margin: 0; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;">
            <span style="display: inline-flex; align-items: center; gap: 8px;">
              ${iconSvg('alertTriangle', 16)}
              <span>${escapeHtml(listState.message)}</span>
            </span>
            <div style="display: flex; gap: 8px;">
              ${
                failActive
                  ? `<button type="button" class="btn btn-secondary btn-sm" data-hd-action="disable-failure-and-retry">Отключить сбой и повторить</button>`
                  : ''
              }
              ${
                listState.retryable
                  ? `<button type="button" class="btn btn-secondary btn-sm" data-hd-action="refresh">${iconSvg('refresh', 13)} Повторить</button>`
                  : ''
              }
            </div>
          </div>
        `
        : '';

    const toastAlertHtml = toastBanner
      ? `
        <div class="alert alert-${toastBanner.tone}" role="status" style="margin: 0; display: flex; justify-content: space-between; align-items: center; gap: 12px;">
          <span>${escapeHtml(toastBanner.text)}</span>
          <button type="button" class="btn-close" style="width: 26px; height: 26px;" data-hd-action="dismiss-toast">
            ${iconSvg('x', 14)}
          </button>
        </div>
      `
      : '';

    // Верхняя карточка действий в стиле .ext-top-bar (DataExplorerPanel / ExternalServersAgentPanel)
    const topBarHtml = `
      <div class="ext-top-bar">
        <div style="display: flex; flex-direction: column; gap: 4px;">
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
            <span class="ext-live-dot"></span>
            <strong style="font-size: 1.02rem; color: var(--text-heading);">
              ${actor.role === 'admin' ? 'Инженерная очередь техподдержки и контроль SLA' : 'Служба технической поддержки пользователей'}
            </strong>
            <span class="badge ${actor.role === 'admin' ? 'badge-warning' : 'badge-info'}">
              ${actor.role === 'admin' ? 'Администратор' : `Клиент: ${escapeHtml(actor.username)}`}
            </span>
          </div>
          <span style="font-size: 0.85rem; color: var(--text-secondary);">
            Привязка обращений к ВМ, базам данных, S3-бакетам и доменам · автоматическая пауза SLA при ожидании ответа клиента
          </span>
        </div>

        <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
          <button
            type="button"
            class="btn btn-secondary"
            data-hd-action="refresh"
            ${listState.status === 'loading' ? 'disabled' : ''}
          >
            ${iconSvg('refresh', 15)} Обновить
          </button>
          <button
            type="button"
            class="btn btn-primary"
            data-hd-action="open-create"
          >
            ${iconSvg('plus', 16)} Новое обращение
          </button>
        </div>
      </div>
    `;

    const mainWorkspaceHtml =
      viewMode === 'table'
        ? renderTicketTableViewHtml({
            tickets: visibleTickets,
            actorRole: actor.role,
            hasActiveFilters: hasNonDefaultFilters(filters),
            nowMs,
          })
        : `
          <div class="hd-split-layout">
            ${renderTicketListPaneHtml({
              tickets: visibleTickets,
              totalScopedCount: ticketsCache.length,
              selectedTicketId: selectedTicket?.id ?? null,
              isLoading: listState.status === 'loading',
              hasActiveFilters: hasNonDefaultFilters(filters),
              actorRole: actor.role,
              nowMs,
            })}

            ${renderTicketDetailPaneHtml({
              ticket: selectedTicket,
              actor,
              draft: detailDraft,
              openSelectId,
              isBusy: isMutating,
              nowMs,
            })}
          </div>
        `;

    const stackHtml = `
      <div class="hd-stack">
        ${topBarHtml}
        ${errorAlertHtml}
        ${toastAlertHtml}
        ${renderKpiCardsHtml(metrics, filters, actor.role)}
        ${renderFilterBarHtml({
          filters,
          metrics,
          viewMode,
          openSelectId,
        })}
        ${mainWorkspaceHtml}
      </div>
    `;

    container.innerHTML =
      options.layout === 'standalone'
        ? `${standaloneTopHeaderHtml}<main class="content-container">${stackHtml}</main>`
        : stackHtml;

    portalRoot.innerHTML = renderCreateTicketSlideOverHtml({
      draft: modalDraft,
      resources: resourcesCache,
      actor,
      openSelectId,
      isSubmitting: isMutating,
    });

    if (preserveSearchFocus) {
      const nextSearch =
        container.querySelector<HTMLInputElement>('#hd-search-input');
      if (nextSearch) {
        nextSearch.focus();
        if (searchSelStart !== null && searchSelEnd !== null) {
          nextSearch.setSelectionRange(searchSelStart, searchSelEnd);
        }
      }
    }
  };

  const loadData = async (): Promise<void> => {
    listState = { status: 'loading' };
    render();
    try {
      const [loadedTickets, loadedResources] = await Promise.all([
        gateway.listTickets(actor),
        gateway.listAvailableResources(actor),
      ]);
      ticketsCache = loadedTickets;
      if (loadedResources.resources.length > 0) {
        resourcesCache = loadedResources.resources;
      }
      syncSelection(ticketsCache);
      listState = { status: 'success', data: ticketsCache };
    } catch (err: unknown) {
      const normalized = normalizeUnknownError(err);
      listState = {
        status: 'error',
        code: normalized.code,
        message: normalized.message,
        retryable: normalized.retryable,
      };
    }
    render();
  };

  const replaceUpdatedTicket = (updated: SupportTicket): void => {
    const exists = ticketsCache.some((t) => t.id === updated.id);
    ticketsCache = exists
      ? ticketsCache.map((t) => (t.id === updated.id ? updated : t))
      : [updated, ...ticketsCache];
    selectedTicketId = updated.id;
    listState = { status: 'success', data: ticketsCache };
  };

  const applyCustomSelectChoice = (selectId: string, val: string): void => {
    openSelectId = null;
    switch (selectId) {
      case 'filter-category':
        filters = { ...filters, category: val as TicketCategory | 'all' };
        render();
        break;
      case 'filter-sort':
        filters = { ...filters, sortBy: val as TicketSortBy };
        render();
        break;
      case 'triage-priority':
        detailDraft = {
          ...detailDraft,
          triagePriorityDraft: val as TicketPriority,
        };
        render();
        break;
      case 'create-category':
        modalDraft = { ...modalDraft, category: val as TicketCategory };
        render();
        break;
      case 'create-resource':
        modalDraft = {
          ...modalDraft,
          selectedResourceIndex: Number(val) || 0,
        };
        render();
        break;
      case 'standalone-actor': {
        const nextActor = DEMO_ACTORS.find((a) => a.username === val);
        if (nextActor) {
          actor = nextActor;
          detailDraft = createEmptyDetailDraft();
          toastBanner = null;
          void loadData();
        }
        break;
      }
    }
  };

  const handleDomClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    // 1. CustomSelect toggle & option pick
    const selectToggle = target.closest<HTMLElement>('[data-hd-select-toggle]');
    if (selectToggle) {
      const id = selectToggle.getAttribute('data-hd-select-toggle');
      openSelectId = openSelectId === id ? null : id;
      render();
      return;
    }

    const selectPick = target.closest<HTMLElement>('[data-hd-select-pick]');
    if (selectPick) {
      const id = selectPick.getAttribute('data-hd-select-pick');
      const val = selectPick.getAttribute('data-hd-select-val');
      if (id && val !== null) {
        applyCustomSelectChoice(id, val);
      }
      return;
    }

    if (openSelectId !== null && !target.closest('[data-hd-select-root]')) {
      openSelectId = null;
      render();
    }

    // 2. Закрытие шторки по клику на затемнённый фон
    if (target.id === 'hd-create-backdrop' && !isMutating) {
      modalDraft = { ...modalDraft, isOpen: false };
      openSelectId = null;
      render();
      return;
    }

    // 3. Выбор приоритета плитками в Slide-Over шторке
    const prioTile = target.closest<HTMLElement>('[data-hd-pick-priority]');
    if (prioTile) {
      const pr = prioTile.getAttribute(
        'data-hd-pick-priority'
      ) as TicketPriority | null;
      if (pr) {
        modalDraft = { ...modalDraft, priority: pr };
        render();
      }
      return;
    }

    // 4. Переключение режима представления (Инспектор / Таблица)
    const viewBtn = target.closest<HTMLElement>('[data-hd-view-mode]');
    if (viewBtn) {
      const nextMode = viewBtn.getAttribute(
        'data-hd-view-mode'
      ) as HelpDeskViewMode | null;
      if (nextMode && nextMode !== viewMode) {
        viewMode = nextMode;
        render();
      }
      return;
    }

    // 5. Открытие тикета из таблицы в сплит-инспекторе
    const openFromTable = target.closest<HTMLElement>('[data-hd-open-in-split]');
    if (openFromTable) {
      const id = openFromTable.getAttribute('data-hd-open-in-split');
      if (id) {
        selectedTicketId = id;
        viewMode = 'split';
        detailDraft = createEmptyDetailDraft();
        render();
      }
      return;
    }

    // 6. Выбор тикета в левой очереди
    const selectBtn = target.closest<HTMLElement>('[data-hd-select-ticket]');
    if (selectBtn) {
      const nextId = selectBtn.getAttribute('data-hd-select-ticket');
      if (nextId && nextId !== selectedTicketId) {
        selectedTicketId = nextId;
        detailDraft = createEmptyDetailDraft();
        render();
      }
      return;
    }

    // 7. Переключатель публичного ответа / внутренней заметки
    const replyModeBtn = target.closest<HTMLElement>('[data-hd-reply-mode]');
    if (replyModeBtn) {
      const mode = replyModeBtn.getAttribute('data-hd-reply-mode');
      detailDraft = {
        ...detailDraft,
        replyIsInternal: mode === 'internal',
      };
      render();
      return;
    }

    // 8. Оценка звёздами при закрытии тикета
    const ratingBtn = target.closest<HTMLElement>('[data-hd-set-rating]');
    if (ratingBtn) {
      const r = Number(ratingBtn.getAttribute('data-hd-set-rating')) || 5;
      detailDraft = { ...detailDraft, ratingDraft: r };
      render();
      return;
    }

    // 9. Вкладки фильтрации статусов и KPI-карточки
    const chipBtn = target.closest<HTMLElement>('[data-hd-chip]');
    if (chipBtn) {
      const key = chipBtn.getAttribute('data-hd-chip');
      if (key === 'all') {
        filters = { ...filters, status: 'all', slaFilter: 'all' };
      } else if (key === 'sla_breached') {
        filters = {
          ...filters,
          status: 'all',
          slaFilter: filters.slaFilter === 'breached' ? 'all' : 'breached',
        };
      } else if (key) {
        filters = {
          ...filters,
          slaFilter: 'all',
          status: key as TicketStatus | 'active_only',
        };
      }
      render();
      return;
    }

    const quickFilterBtn = target.closest<HTMLElement>('[data-hd-quick-filter]');
    if (quickFilterBtn) {
      const qf = quickFilterBtn.getAttribute('data-hd-quick-filter');
      if (qf === 'active') {
        filters = {
          ...filters,
          slaFilter: 'all',
          status: filters.status === 'active_only' ? 'all' : 'active_only',
        };
      } else if (qf === 'breached') {
        filters = {
          ...filters,
          status: 'all',
          slaFilter: filters.slaFilter === 'breached' ? 'all' : 'breached',
        };
      } else if (qf === 'waiting') {
        filters = {
          ...filters,
          slaFilter: 'all',
          status:
            filters.status === 'waiting_customer' ? 'all' : 'waiting_customer',
        };
      }
      render();
      return;
    }

    // 10. Переходы статусов (State Machine)
    const transitionBtn = target.closest<HTMLElement>('[data-hd-transition-to]');
    if (transitionBtn) {
      const nextStatus = transitionBtn.getAttribute(
        'data-hd-transition-to'
      ) as TicketStatus | null;
      const currentTicket =
        ticketsCache.find((t) => t.id === selectedTicketId) ?? null;
      if (!nextStatus || !currentTicket) return;

      if (
        nextStatus === 'resolved' ||
        nextStatus === 'closed' ||
        (currentTicket.status === 'resolved' && nextStatus === 'in_progress')
      ) {
        detailDraft = {
          ...detailDraft,
          pendingTransitionTo: nextStatus,
          resolutionDraft: currentTicket.resolutionSummary ?? '',
          transitionCommentDraft: '',
          fieldErrors: [],
        };
        render();
        return;
      }

      void (async (): Promise<void> => {
        isMutating = true;
        toastBanner = null;
        render();
        try {
          const updated = await gateway.changeStatus(actor, {
            ticketId: currentTicket.id,
            nextStatus,
          });
          replaceUpdatedTicket(updated);
          detailDraft = createEmptyDetailDraft();
          toastBanner = {
            tone: 'success',
            text: `Статус обращения ${updated.code} обновлён.`,
          };
        } catch (err: unknown) {
          toastBanner = {
            tone: 'danger',
            text: normalizeUnknownError(err).message,
          };
        } finally {
          isMutating = false;
          render();
        }
      })();
      return;
    }

    // 11. Общие действия кнопок
    const actionEl = target.closest<HTMLElement>('[data-hd-action]');
    if (!actionEl) return;
    const action = actionEl.getAttribute('data-hd-action');

    switch (action) {
      case 'open-create':
        modalDraft = { ...createInitialModalDraft(), isOpen: true };
        openSelectId = null;
        render();
        break;
      case 'close-create':
        modalDraft = { ...modalDraft, isOpen: false };
        openSelectId = null;
        render();
        break;
      case 'cancel-transition':
        detailDraft = {
          ...detailDraft,
          pendingTransitionTo: null,
          fieldErrors: [],
        };
        render();
        break;
      case 'reset-filters':
        filters = { ...DEFAULT_FILTER_STATE };
        render();
        break;
      case 'dismiss-toast':
        toastBanner = null;
        render();
        break;
      case 'refresh':
        void loadData();
        break;
      case 'toggle-failure': {
        const nextVal = !gateway.isFailureSimulationEnabled();
        gateway.setFailureSimulation(nextVal);
        toastBanner = nextVal
          ? {
              tone: 'warning',
              text: 'Включена имитация сетевого отказа: следующий запрос вернёт ошибку HTTP 503.',
            }
          : {
              tone: 'success',
              text: 'Имитация сетевого отказа отключена.',
            };
        render();
        break;
      }
      case 'disable-failure-and-retry':
        gateway.setFailureSimulation(false);
        toastBanner = null;
        void loadData();
        break;
      case 'toggle-theme': {
        const cur =
          document.documentElement.getAttribute('data-theme') ?? 'dark';
        const next = cur === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', next);
        try {
          window.localStorage.setItem('aegis_theme', next);
        } catch {
          // ignore
        }
        render();
        break;
      }
      case 'reset-demo': {
        if (!gateway.resetDemoData) break;
        const resetFn = gateway.resetDemoData.bind(gateway);
        void (async (): Promise<void> => {
          isMutating = true;
          render();
          try {
            ticketsCache = await resetFn(actor);
            syncSelection(ticketsCache);
            listState = { status: 'success', data: ticketsCache };
            toastBanner = {
              tone: 'success',
              text: 'Демо-данные в localStorage восстановлены.',
            };
          } catch (err: unknown) {
            toastBanner = {
              tone: 'danger',
              text: normalizeUnknownError(err).message,
            };
          } finally {
            isMutating = false;
            render();
          }
        })();
        break;
      }
      case 'save-triage': {
        const currentTicket =
          ticketsCache.find((t) => t.id === selectedTicketId) ?? null;
        if (!currentTicket) break;
        const assigneeEl =
          container.querySelector<HTMLInputElement>('#hd-triage-assignee');
        const nextPriority =
          detailDraft.triagePriorityDraft ?? currentTicket.priority;
        const nextAssignee = assigneeEl?.value.trim() || null;

        void (async (): Promise<void> => {
          isMutating = true;
          render();
          try {
            const updated = await gateway.updateTriage(actor, {
              ticketId: currentTicket.id,
              priority: nextPriority,
              assigneeUsername: nextAssignee,
            });
            replaceUpdatedTicket(updated);
            detailDraft = { ...detailDraft, triagePriorityDraft: null };
            toastBanner = {
              tone: 'success',
              text: `Назначение и приоритет обращения ${updated.code} сохранены.`,
            };
          } catch (err: unknown) {
            toastBanner = {
              tone: 'danger',
              text: normalizeUnknownError(err).message,
            };
          } finally {
            isMutating = false;
            render();
          }
        })();
        break;
      }
    }
  };

  const handleOutsidePointerDown = (event: PointerEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (openSelectId !== null && !target.closest('[data-hd-select-root]')) {
      openSelectId = null;
      render();
    }
  };

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      if (openSelectId !== null) {
        openSelectId = null;
        render();
      } else if (modalDraft.isOpen && !isMutating) {
        modalDraft = { ...modalDraft, isOpen: false };
        render();
      }
    }
  };

  const handleInput = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    if (target instanceof HTMLInputElement && target.id === 'hd-search-input') {
      filters = { ...filters, searchQuery: target.value };
      render();
      return;
    }
    if (
      target instanceof HTMLTextAreaElement &&
      target.id === 'hd-reply-textarea'
    ) {
      detailDraft = { ...detailDraft, replyBodyDraft: target.value };
      return;
    }
    if (
      target instanceof HTMLTextAreaElement &&
      target.id === 'hd-resolution-input'
    ) {
      detailDraft = { ...detailDraft, resolutionDraft: target.value };
      return;
    }
    if (
      target instanceof HTMLInputElement &&
      target.id === 'hd-transition-comment'
    ) {
      detailDraft = { ...detailDraft, transitionCommentDraft: target.value };
      return;
    }
    if (
      target instanceof HTMLInputElement &&
      target.id === 'hd-create-quota-delta'
    ) {
      modalDraft = { ...modalDraft, customQuotaDelta: target.value };
      return;
    }
    if (target instanceof HTMLInputElement && target.id === 'hd-create-title') {
      modalDraft = { ...modalDraft, title: target.value };
      return;
    }
    if (
      target instanceof HTMLTextAreaElement &&
      target.id === 'hd-create-desc'
    ) {
      modalDraft = { ...modalDraft, description: target.value };
      return;
    }
    if (target instanceof HTMLInputElement && target.id === 'hd-create-tags') {
      modalDraft = { ...modalDraft, tagsRaw: target.value };
      return;
    }
  };

  const handleSubmit = (event: SubmitEvent): void => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    event.preventDefault();

    if (form.id === 'hd-create-form') {
      const baseRes =
        resourcesCache[modalDraft.selectedResourceIndex] ??
        resourcesCache[0] ?? {
          kind: 'general' as const,
          id: 'general' as const,
          name: 'Общий вопрос по панели ByteBurners',
        };

      const effectiveResource: HostingResourceRef =
        baseRes.kind === 'quota'
          ? { ...baseRes, requestedDelta: modalDraft.customQuotaDelta.trim() }
          : baseRes;

      void (async (): Promise<void> => {
        isMutating = true;
        modalDraft = { ...modalDraft, fieldErrors: [] };
        render();
        try {
          const created = await gateway.createTicket(actor, {
            title: modalDraft.title,
            description: modalDraft.description,
            category: modalDraft.category,
            priority: modalDraft.priority,
            resource: effectiveResource,
            tagsRaw: modalDraft.tagsRaw,
          });
          ticketsCache = [created, ...ticketsCache];
          selectedTicketId = created.id;
          viewMode = 'split';
          listState = { status: 'success', data: ticketsCache };
          modalDraft = createInitialModalDraft();
          detailDraft = createEmptyDetailDraft();
          toastBanner = {
            tone: 'success',
            text: `Обращение ${created.code} зарегистрировано.`,
          };
        } catch (err: unknown) {
          const norm = normalizeUnknownError(err);
          if (norm.fieldErrors.length > 0) {
            modalDraft = { ...modalDraft, fieldErrors: norm.fieldErrors };
          } else {
            toastBanner = { tone: 'danger', text: norm.message };
          }
        } finally {
          isMutating = false;
          render();
        }
      })();
      return;
    }

    if (form.id === 'hd-reply-form') {
      const currentTicket =
        ticketsCache.find((t) => t.id === selectedTicketId) ?? null;
      if (!currentTicket) return;

      void (async (): Promise<void> => {
        isMutating = true;
        detailDraft = { ...detailDraft, fieldErrors: [] };
        render();
        try {
          const wasWaiting =
            actor.role === 'student' &&
            currentTicket.status === 'waiting_customer';
          const updated = await gateway.addMessage(actor, {
            ticketId: currentTicket.id,
            body: detailDraft.replyBodyDraft,
            isInternal: detailDraft.replyIsInternal,
          });
          replaceUpdatedTicket(updated);
          detailDraft = {
            ...detailDraft,
            replyBodyDraft: '',
            fieldErrors: [],
          };
          toastBanner = {
            tone: 'success',
            text: wasWaiting
              ? `Ответ отправлен — обращение ${updated.code} возвращено в работу.`
              : `Сообщение добавлено в ${updated.code}.`,
          };
        } catch (err: unknown) {
          const norm = normalizeUnknownError(err);
          if (norm.fieldErrors.length > 0) {
            detailDraft = { ...detailDraft, fieldErrors: norm.fieldErrors };
          } else {
            toastBanner = { tone: 'danger', text: norm.message };
          }
        } finally {
          isMutating = false;
          render();
        }
      })();
      return;
    }

    if (form.id === 'hd-transition-form') {
      const currentTicket =
        ticketsCache.find((t) => t.id === selectedTicketId) ?? null;
      const nextStatus = detailDraft.pendingTransitionTo;
      if (!currentTicket || !nextStatus) return;

      void (async (): Promise<void> => {
        isMutating = true;
        detailDraft = { ...detailDraft, fieldErrors: [] };
        render();
        try {
          const updated = await gateway.changeStatus(actor, {
            ticketId: currentTicket.id,
            nextStatus,
            resolutionSummary:
              nextStatus === 'resolved'
                ? detailDraft.resolutionDraft
                : undefined,
            satisfactionRating:
              nextStatus === 'closed' ? detailDraft.ratingDraft : undefined,
            comment: detailDraft.transitionCommentDraft,
          });
          replaceUpdatedTicket(updated);
          detailDraft = createEmptyDetailDraft();
          toastBanner = {
            tone: 'success',
            text: `Статус обращения ${updated.code} изменён.`,
          };
        } catch (err: unknown) {
          const norm = normalizeUnknownError(err);
          if (norm.fieldErrors.length > 0) {
            detailDraft = { ...detailDraft, fieldErrors: norm.fieldErrors };
          } else {
            toastBanner = { tone: 'danger', text: norm.message };
          }
        } finally {
          isMutating = false;
          render();
        }
      })();
    }
  };

  container.addEventListener('click', handleDomClick);
  portalRoot.addEventListener('click', handleDomClick);
  container.addEventListener('input', handleInput);
  portalRoot.addEventListener('input', handleInput);
  container.addEventListener('submit', handleSubmit);
  portalRoot.addEventListener('submit', handleSubmit);
  document.addEventListener('pointerdown', handleOutsidePointerDown);
  document.addEventListener('keydown', handleKeyDown);

  const slaTickerId = window.setInterval(() => {
    const active = document.activeElement;
    const isTyping =
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement;
    if (!isTyping && !modalDraft.isOpen && openSelectId === null && !isMutating) {
      render();
    }
  }, 30_000);

  void loadData();

  return {
    destroy(): void {
      window.clearInterval(slaTickerId);
      container.removeEventListener('click', handleDomClick);
      portalRoot.removeEventListener('click', handleDomClick);
      container.removeEventListener('input', handleInput);
      portalRoot.removeEventListener('input', handleInput);
      container.removeEventListener('submit', handleSubmit);
      portalRoot.removeEventListener('submit', handleSubmit);
      document.removeEventListener('pointerdown', handleOutsidePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      container.innerHTML = '';
      portalRoot.remove();
    },
    setActor(nextActor: HelpDeskActor): void {
      if (
        nextActor.username !== actor.username ||
        nextActor.role !== actor.role
      ) {
        actor = nextActor;
        detailDraft = createEmptyDetailDraft();
        void loadData();
      }
    },
  };
}
