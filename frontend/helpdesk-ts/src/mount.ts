import {
  DEFAULT_FILTER_STATE,
  computeDashboardMetrics,
  queryTickets,
} from './domain/collections';
import { normalizeUnknownError } from './services/errors';
import { HostingApiHelpDeskGateway } from './services/hostingApiGateway';
import { LocalStorageHelpDeskGateway } from './services/localStorageGateway';
import { DEMO_ACTORS } from './services/seedData';
import type {
  AsyncState,
  HelpDeskActor,
  HelpDeskGateway,
  HostingResourceRef,
  ResourceKind,
  SupportTicket,
  TicketCategory,
  TicketFilterState,
  TicketPriority,
  TicketSortBy,
  TicketStatus,
} from './types/helpdesk';
import {
  createInitialModalDraft,
  renderCreateTicketModalHtml,
  type CreateModalDraftState,
} from './ui/createTicketModal';
import { escapeHtml } from './ui/dom';
import { hasNonDefaultFilters, renderFilterBarHtml } from './ui/filterBar';
import { renderKpiCardsHtml } from './ui/kpiCards';
import './ui/styles.css';
import {
  renderTicketDetailPaneHtml,
  type DetailUiDraftState,
} from './ui/ticketDetailView';
import { renderTicketListPaneHtml } from './ui/ticketListView';

export interface HelpDeskMountOptions {
  /**
   * `standalone` — отдельная страница (Moodle / `npm run dev` / маршрут `/helpdesk/`) с переключателем ролей.
   * `embedded` — вкладка внутри React-панели ByteBurners Hosting.
   */
  readonly layout: 'standalone' | 'embedded';
  readonly initialGateway?: HelpDeskGateway;
  readonly initialActor?: HelpDeskActor;
  readonly getHostingAuthToken?: () => string | null;
  readonly standaloneUrl?: string;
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
    replyBodyDraft: '',
    replyIsInternal: false,
    fieldErrors: [],
  };
}

/**
 * Монтирует приложение ByteBurners HelpDesk & SLA Center в переданный DOM-контейнер.
 * Не использует внешние UI-фреймворки: вся логика состояния, событий и рендеринга реализована на строгом TypeScript.
 */
export function mountHelpDesk(
  container: HTMLElement,
  options: HelpDeskMountOptions
): HelpDeskMountedApp {
  const getToken =
    options.getHostingAuthToken ??
    ((): string | null => {
      try {
        return window.localStorage.getItem('aegis_token');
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

  let listState: AsyncState<readonly SupportTicket[]> = { status: 'idle' };
  let ticketsCache: readonly SupportTicket[] = [];
  let resourcesCache: readonly HostingResourceRef[] = [
    {
      kind: 'general',
      id: 'general',
      name: 'Общий вопрос по панели ByteBurners',
    },
  ];

  let selectedTicketId: string | null = null;
  let filters: TicketFilterState = { ...DEFAULT_FILTER_STATE };
  let detailDraft: DetailUiDraftState = createEmptyDetailDraft();
  let modalDraft: CreateModalDraftState = createInitialModalDraft();
  let isMutating = false;
  let toastBanner: {
    readonly tone: 'success' | 'error' | 'warning';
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
    // Сохраняем фокус и курсор поисковой строки при перерисовке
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

    const standaloneToolbarHtml =
      options.layout === 'standalone'
        ? `
          <div class="hd-standalone-bar">
            <div class="hd-brand">
              <span class="hd-brand-mark">BB</span>
              <div>
                <div class="hd-brand-title">ByteBurners HelpDesk &amp; SLA Center</div>
                <div class="hd-brand-sub">
                  TypeScript Strict · Источник: ${gateway.kind === 'local' ? 'localStorage (автономный)' : 'REST API хостинга (/api/helpdesk)'}
                </div>
              </div>
            </div>

            <div class="hd-lab-controls">
              ${
                gateway.kind === 'local'
                  ? `
                    <select id="hd-actor-switcher" class="hd-select" style="width:auto;" aria-label="Переключение роли и пользователя">
                      ${DEMO_ACTORS.map(
                        (a) =>
                          `<option value="${escapeHtml(a.username)}" ${a.username === actor.username ? 'selected' : ''}>
                            ${a.role === 'admin' ? '🛡️ ' : '👤 '}${escapeHtml(a.displayName)}
                           </option>`
                      ).join('')}
                    </select>
                  `
                  : `<span class="hd-badge hd-badge--info">${actor.role === 'admin' ? '🛡️ Администратор' : '👤 Клиент'}: ${escapeHtml(actor.username)}</span>`
              }

              ${
                getToken()
                  ? `
                    <button type="button" class="hd-btn hd-btn--sm" data-hd-action="toggle-gateway">
                      ${gateway.kind === 'local' ? 'Подключить Live API хостинга' : 'Переключить на localStorage'}
                    </button>
                  `
                  : ''
              }

              <button
                type="button"
                class="hd-btn hd-btn--sm ${failActive ? 'hd-btn--danger-active' : 'hd-btn--danger'}"
                data-hd-action="toggle-failure"
                title="Воспроизводимый сценарий отказа асинхронного источника данных"
              >
                ⚡ Имитация сбоя API: ${failActive ? 'ВКЛ' : 'ВЫКЛ'}
              </button>

              ${
                gateway.kind === 'local'
                  ? `<button type="button" class="hd-btn hd-btn--sm" data-hd-action="reset-demo" ${isMutating ? 'disabled' : ''}>
                      Сбросить демо-данные
                     </button>`
                  : ''
              }

              <button type="button" class="hd-btn hd-btn--sm" data-hd-action="toggle-theme" title="Переключить тему">
                ${currentTheme === 'dark' ? '☀️ Светлая' : '🌙 Тёмная'}
              </button>
            </div>
          </div>
        `
        : '';

    const asyncErrorBannerHtml =
      listState.status === 'error'
        ? `
          <div class="hd-banner hd-banner--error" role="alert">
            <div>
              <strong>Ошибка асинхронной операции (${escapeHtml(listState.code)}):</strong>
              ${escapeHtml(listState.message)}
            </div>
            <div style="display:flex;gap:8px;align-items:center;">
              ${
                failActive
                  ? `<button type="button" class="hd-btn hd-btn--sm" data-hd-action="disable-failure-and-retry">Отключить сбой и повторить</button>`
                  : ''
              }
              ${
                listState.retryable
                  ? `<button type="button" class="hd-btn hd-btn--sm" data-hd-action="refresh">Повторить запрос</button>`
                  : ''
              }
            </div>
          </div>
        `
        : '';

    const toastHtml = toastBanner
      ? `
        <div class="hd-banner hd-banner--${toastBanner.tone}" role="status">
          <span>${escapeHtml(toastBanner.text)}</span>
          <button type="button" class="hd-btn hd-btn--sm" data-hd-action="dismiss-toast">Скрыть</button>
        </div>
      `
      : '';

    const standaloneHref =
      options.standaloneUrl ?? '/helpdesk/?source=hosting';

    container.innerHTML = `
      <div class="hd-shell ${options.layout === 'standalone' ? 'hd-shell--standalone' : ''}">
        ${standaloneToolbarHtml}

        <div class="hd-header">
          <div>
            <h2 class="hd-title">
              Центр техподдержки и SLA (HelpDesk)
              <span class="hd-badge hd-badge--${actor.role === 'admin' ? 'warning' : 'info'}">
                ${actor.role === 'admin' ? 'Режим инженера (все обращения)' : `Мои обращения (${escapeHtml(actor.username)})`}
              </span>
            </h2>
            <p class="hd-subtitle">
              Регистрация обращений по ресурсам хостинга, контроль переходов статусов и автоматический расчёт SLA с паузой на ожидании клиента.
            </p>
          </div>

          <div class="hd-header-actions">
            ${
              options.layout === 'embedded'
                ? `
                  <button
                    type="button"
                    class="hd-btn hd-btn--sm ${failActive ? 'hd-btn--danger-active' : ''}"
                    data-hd-action="toggle-failure"
                    title="Проверочный переключатель отказа асинхронного запроса"
                  >
                    ⚡ Тест сбоя API: ${failActive ? 'ВКЛ' : 'ВЫКЛ'}
                  </button>
                  <a href="${escapeHtml(standaloneHref)}" target="_blank" rel="noopener noreferrer" class="hd-btn hd-btn--sm">
                    Автономная TS-панель ↗
                  </a>
                `
                : ''
            }
            <button type="button" class="hd-btn" data-hd-action="refresh" ${listState.status === 'loading' ? 'disabled' : ''}>
              ${listState.status === 'loading' ? '<span class="hd-spinner"></span> Обновление...' : '↻ Обновить'}
            </button>
            <button type="button" class="hd-btn hd-btn--primary" data-hd-action="open-create">
              + Новое обращение
            </button>
          </div>
        </div>

        ${asyncErrorBannerHtml}
        ${toastHtml}

        ${renderKpiCardsHtml(metrics, filters, actor.role)}
        ${renderFilterBarHtml(filters)}

        <div class="hd-workspace">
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
            isBusy: isMutating,
            nowMs,
          })}
        </div>

        ${renderCreateTicketModalHtml({
          draft: modalDraft,
          resources: resourcesCache,
          actor,
          isSubmitting: isMutating,
        })}
      </div>
    `;

    if (preserveSearchFocus) {
      const nextSearch = container.querySelector<HTMLInputElement>('#hd-search-input');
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

  // Единое делегирование кликов
  const onClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    // Клик по фону модального окна закрывает его
    if (target.id === 'hd-create-backdrop' && !isMutating) {
      modalDraft = { ...modalDraft, isOpen: false };
      render();
      return;
    }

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

    const quickFilterBtn = target.closest<HTMLElement>('[data-hd-quick-filter]');
    if (quickFilterBtn) {
      const qf = quickFilterBtn.getAttribute('data-hd-quick-filter');
      if (qf === 'active') {
        filters = {
          ...filters,
          status: filters.status === 'active_only' ? 'all' : 'active_only',
        };
      } else if (qf === 'breached' || qf === 'at_risk' || qf === 'paused') {
        filters = {
          ...filters,
          slaFilter: filters.slaFilter === qf ? 'all' : qf,
        };
      }
      render();
      return;
    }

    const transitionBtn = target.closest<HTMLElement>('[data-hd-transition-to]');
    if (transitionBtn) {
      const nextStatus = transitionBtn.getAttribute(
        'data-hd-transition-to'
      ) as TicketStatus | null;
      const currentTicket =
        ticketsCache.find((t) => t.id === selectedTicketId) ?? null;
      if (!nextStatus || !currentTicket) return;

      // Переходы, требующие ввода резолюции, причины возврата или оценки, раскрывают встроенную форму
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

      // Прямой переход (взять в работу, ожидание клиента, отмена)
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
            text: `Статус обращения #${updated.code} обновлён.`,
          };
        } catch (err: unknown) {
          const norm = normalizeUnknownError(err);
          toastBanner = { tone: 'error', text: norm.message };
        } finally {
          isMutating = false;
          render();
        }
      })();
      return;
    }

    const actionEl = target.closest<HTMLElement>('[data-hd-action]');
    if (!actionEl) return;
    const action = actionEl.getAttribute('data-hd-action');

    switch (action) {
      case 'open-create':
        modalDraft = {
          ...createInitialModalDraft(),
          isOpen: true,
        };
        render();
        break;
      case 'close-create':
        modalDraft = { ...modalDraft, isOpen: false };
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
              text: 'Режим имитации сетевого отказа ВКЛЮЧЁН: следующая асинхронная операция завершится ошибкой HTTP 503.',
            }
          : {
              tone: 'success',
              text: 'Режим имитации сетевого отказа отключён.',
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
        render();
        break;
      }
      case 'toggle-gateway': {
        if (gateway.kind === 'local') {
          gateway = apiGateway;
          const savedUser = window.localStorage.getItem('aegis_username') || 'admin';
          const savedRole =
            window.localStorage.getItem('aegis_role') === 'admin'
              ? 'admin'
              : 'student';
          actor = {
            username: savedUser,
            displayName: savedUser,
            role: savedRole,
          };
        } else {
          gateway = localGateway;
          actor = DEMO_ACTORS[0] ?? actor;
        }
        toastBanner = null;
        void loadData();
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
              text: 'Демо-данные в localStorage восстановлены к исходному состоянию.',
            };
          } catch (err: unknown) {
            toastBanner = {
              tone: 'error',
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
        const prioEl =
          container.querySelector<HTMLSelectElement>('#hd-triage-priority');
        const assigneeEl =
          container.querySelector<HTMLInputElement>('#hd-triage-assignee');
        const nextPriority = (prioEl?.value ??
          currentTicket.priority) as TicketPriority;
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
            toastBanner = {
              tone: 'success',
              text: `Триаж обращения #${updated.code} сохранён (целевое окно SLA пересчитано).`,
            };
          } catch (err: unknown) {
            toastBanner = {
              tone: 'error',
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

  // Обработка ввода и переключения селектов
  const onInputOrChange = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    if (target instanceof HTMLInputElement && target.id === 'hd-search-input') {
      filters = { ...filters, searchQuery: target.value };
      render();
      return;
    }

    if (target instanceof HTMLSelectElement && target.id === 'hd-actor-switcher') {
      const nextActor = DEMO_ACTORS.find((a) => a.username === target.value);
      if (nextActor) {
        actor = nextActor;
        detailDraft = createEmptyDetailDraft();
        toastBanner = null;
        void loadData();
      }
      return;
    }

    const filterAttr = target.getAttribute('data-hd-filter');
    if (filterAttr && target instanceof HTMLSelectElement) {
      const val = target.value;
      switch (filterAttr) {
        case 'status':
          filters = {
            ...filters,
            status: val as TicketStatus | 'all' | 'active_only',
          };
          break;
        case 'priority':
          filters = { ...filters, priority: val as TicketPriority | 'all' };
          break;
        case 'category':
          filters = { ...filters, category: val as TicketCategory | 'all' };
          break;
        case 'resourceKind':
          filters = { ...filters, resourceKind: val as ResourceKind | 'all' };
          break;
        case 'slaFilter':
          filters = {
            ...filters,
            slaFilter: val as TicketFilterState['slaFilter'],
          };
          break;
        case 'sortBy':
          filters = { ...filters, sortBy: val as TicketSortBy };
          break;
      }
      render();
      return;
    }

    // Поля деталей обращения (без полного ререндера на каждый символ в textarea)
    if (
      target instanceof HTMLTextAreaElement &&
      target.id === 'hd-reply-textarea'
    ) {
      detailDraft = { ...detailDraft, replyBodyDraft: target.value };
      return;
    }
    if (
      target instanceof HTMLInputElement &&
      target.id === 'hd-reply-internal'
    ) {
      detailDraft = { ...detailDraft, replyIsInternal: target.checked };
      render();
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
      target instanceof HTMLSelectElement &&
      target.id === 'hd-rating-select'
    ) {
      detailDraft = { ...detailDraft, ratingDraft: Number(target.value) || 5 };
      return;
    }

    // Поля модального окна создания тикета
    if (target instanceof HTMLSelectElement && target.id === 'hd-create-category') {
      modalDraft = {
        ...modalDraft,
        category: target.value as TicketCategory,
      };
      render();
      return;
    }
    if (target instanceof HTMLSelectElement && target.id === 'hd-create-priority') {
      modalDraft = {
        ...modalDraft,
        priority: target.value as TicketPriority,
      };
      render();
      return;
    }
    if (target instanceof HTMLSelectElement && target.id === 'hd-create-resource') {
      modalDraft = {
        ...modalDraft,
        selectedResourceIndex: Number(target.value) || 0,
      };
      render();
      return;
    }
    if (target instanceof HTMLInputElement && target.id === 'hd-create-quota-delta') {
      modalDraft = { ...modalDraft, customQuotaDelta: target.value };
      return;
    }
    if (target instanceof HTMLInputElement && target.id === 'hd-create-title') {
      modalDraft = { ...modalDraft, title: target.value };
      return;
    }
    if (target instanceof HTMLTextAreaElement && target.id === 'hd-create-desc') {
      modalDraft = { ...modalDraft, description: target.value };
      return;
    }
    if (target instanceof HTMLInputElement && target.id === 'hd-create-tags') {
      modalDraft = { ...modalDraft, tagsRaw: target.value };
      return;
    }
  };

  // Отправка форм (создание обращения, ответ в диалоге, подтверждение перехода FSM)
  const onSubmit = (event: SubmitEvent): void => {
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
          ? {
              ...baseRes,
              requestedDelta: modalDraft.customQuotaDelta.trim(),
            }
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
          listState = { status: 'success', data: ticketsCache };
          modalDraft = createInitialModalDraft();
          detailDraft = createEmptyDetailDraft();
          toastBanner = {
            tone: 'success',
            text: `Обращение #${created.code} успешно зарегистрировано и поставлено на контроль SLA.`,
          };
        } catch (err: unknown) {
          const norm = normalizeUnknownError(err);
          if (norm.fieldErrors.length > 0) {
            modalDraft = { ...modalDraft, fieldErrors: norm.fieldErrors };
          } else {
            toastBanner = { tone: 'error', text: norm.message };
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
              ? `Ответ отправлен — обращение #${updated.code} автоматически возвращено в работу, таймер SLA возобновлён.`
              : `Сообщение добавлено в обращение #${updated.code}.`,
          };
        } catch (err: unknown) {
          const norm = normalizeUnknownError(err);
          if (norm.fieldErrors.length > 0) {
            detailDraft = { ...detailDraft, fieldErrors: norm.fieldErrors };
          } else {
            toastBanner = { tone: 'error', text: norm.message };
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
            text: `Обращение #${updated.code} переведено в статус «${updated.status}».`,
          };
        } catch (err: unknown) {
          const norm = normalizeUnknownError(err);
          if (norm.fieldErrors.length > 0) {
            detailDraft = { ...detailDraft, fieldErrors: norm.fieldErrors };
          } else {
            toastBanner = { tone: 'error', text: norm.message };
          }
        } finally {
          isMutating = false;
          render();
        }
      })();
    }
  };

  container.addEventListener('click', onClick);
  container.addEventListener('input', onInputOrChange);
  container.addEventListener('change', onInputOrChange);
  container.addEventListener('submit', onSubmit);

  // Живое обновление таймеров SLA каждые 30 секунд (если пользователь не печатает в форме)
  const slaTickerId = window.setInterval(() => {
    const active = document.activeElement;
    const isTyping =
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement ||
      active instanceof HTMLSelectElement;
    if (!isTyping && !modalDraft.isOpen && !isMutating) {
      render();
    }
  }, 30_000);

  void loadData();

  return {
    destroy(): void {
      window.clearInterval(slaTickerId);
      container.removeEventListener('click', onClick);
      container.removeEventListener('input', onInputOrChange);
      container.removeEventListener('change', onInputOrChange);
      container.removeEventListener('submit', onSubmit);
      container.innerHTML = '';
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
