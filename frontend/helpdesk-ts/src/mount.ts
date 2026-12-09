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
  renderCreateTicketModalHtml,
  type CreateModalDraftState,
} from './ui/createTicketModal.ts';
import { escapeHtml } from './ui/dom.ts';
import { hasNonDefaultFilters, renderFilterBarHtml } from './ui/filterBar.ts';
import { iconSvg } from './ui/icons.ts';
import { renderKpiCardsHtml } from './ui/kpiCards.ts';
import './ui/styles.css';
import {
  renderTicketDetailPaneHtml,
  type DetailUiDraftState,
} from './ui/ticketDetailView.ts';
import { renderTicketListPaneHtml } from './ui/ticketListView.ts';

export interface HelpDeskMountOptions {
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
    const standaloneHref = options.standaloneUrl ?? '/helpdesk/?source=hosting';

    // Верхняя шапка только для автономного режима (/helpdesk/ или npm run dev) —
    // повторяет .top-header основной панели ByteBurners
    const standaloneTopHeaderHtml =
      options.layout === 'standalone'
        ? `
          <header class="top-header">
            <div class="top-header-inner">
              <div style="display: flex; align-items: center; gap: 12px;">
                <span class="logo-icon">${iconSvg('layers', 18)}</span>
                <div style="display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap;">
                  <span style="font-size: 1.1rem; font-weight: 700; color: var(--text-heading); letter-spacing: -0.3px;">ByteBurners</span>
                  <span style="font-size: 0.9rem; color: var(--text-secondary); font-weight: 500;">Поддержка и SLA</span>
                  <span class="badge" style="font-family: var(--font-mono);">
                    ${gateway.kind === 'local' ? 'localStorage' : '/api/helpdesk'}
                  </span>
                </div>
              </div>

              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                ${
                  gateway.kind === 'local'
                    ? `
                      <select id="hd-actor-switcher" class="form-control" style="width: auto; padding: 6px 32px 6px 10px; font-size: 0.82rem;" aria-label="Активный профиль">
                        ${DEMO_ACTORS.map(
                          (a) =>
                            `<option value="${escapeHtml(a.username)}" ${a.username === actor.username ? 'selected' : ''}>
                              ${escapeHtml(a.displayName)}
                             </option>`
                        ).join('')}
                      </select>
                    `
                    : `<span class="badge badge-info">${iconSvg('user', 12)} ${escapeHtml(actor.username)} (${actor.role === 'admin' ? 'админ' : 'клиент'})</span>`
                }

                ${
                  getToken()
                    ? `
                      <button type="button" class="btn btn-secondary btn-sm" data-hd-action="toggle-gateway">
                        ${gateway.kind === 'local' ? 'Подключить API хостинга' : 'Демо localStorage'}
                      </button>
                    `
                    : ''
                }

                <button
                  type="button"
                  class="btn ${failActive ? 'btn-danger' : 'btn-secondary'} btn-sm"
                  data-hd-action="toggle-failure"
                  title="Проверка обработки отказа асинхронного запроса"
                >
                  ${iconSvg('wifiOff', 13)} ${failActive ? 'Сбой API: вкл' : 'Тест отказа API'}
                </button>

                ${
                  gateway.kind === 'local'
                    ? `
                      <button type="button" class="btn btn-secondary btn-sm" data-hd-action="reset-demo" ${isMutating ? 'disabled' : ''} title="Восстановить начальный набор данных">
                        ${iconSvg('rotateCcw', 13)} Сброс
                      </button>
                    `
                    : ''
                }

                <button type="button" class="header-icon-btn" data-hd-action="toggle-theme" title="Сменить тему оформления">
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
          <div class="alert alert-danger" role="alert" style="display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;">
            <span style="display: inline-flex; align-items: center; gap: 8px;">
              ${iconSvg('alertTriangle', 16)}
              <span>${escapeHtml(listState.message)}</span>
            </span>
            <div style="display: flex; gap: 8px;">
              ${
                failActive
                  ? `<button type="button" class="btn btn-secondary btn-sm" data-hd-action="disable-failure-and-retry">Отключить тест сбоя и повторить</button>`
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
        <div class="alert alert-${toastBanner.tone}" role="status" style="display: flex; justify-content: space-between; align-items: center; gap: 12px;">
          <span>${escapeHtml(toastBanner.text)}</span>
          <button type="button" class="btn-close" style="width: 26px; height: 26px;" data-hd-action="dismiss-toast">
            ${iconSvg('x', 14)}
          </button>
        </div>
      `
      : '';

    const panelBodyHtml = `
      <div class="panel-container">
        <div class="panel-header">
          <div>
            <p class="panel-subtitle">
              Обращения по виртуальным машинам, базам данных, хранилищам и доменам с контролем сроков SLA
            </p>
          </div>

          <div style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center;">
            <button type="button" class="btn btn-secondary" data-hd-action="refresh" ${listState.status === 'loading' ? 'disabled' : ''}>
              ${iconSvg('refresh', 15)} Обновить
            </button>
            ${
              options.layout === 'embedded'
                ? `
                  <a href="${escapeHtml(standaloneHref)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary">
                    ${iconSvg('externalLink', 15)} Отдельная панель
                  </a>
                `
                : ''
            }
            <button type="button" class="btn btn-primary" data-hd-action="open-create">
              ${iconSvg('plus', 16)} Новое обращение
            </button>
          </div>
        </div>

        ${errorAlertHtml}
        ${toastAlertHtml}

        ${renderKpiCardsHtml(metrics, filters, actor.role)}
        ${renderFilterBarHtml(filters)}

        <div class="hd-grid">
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

    container.innerHTML =
      options.layout === 'standalone'
        ? `${standaloneTopHeaderHtml}<main class="content-container">${panelBodyHtml}</main>`
        : panelBodyHtml;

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

  const onClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;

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
      } else if (key === 'sla_at_risk') {
        filters = {
          ...filters,
          status: 'all',
          slaFilter: filters.slaFilter === 'at_risk' ? 'all' : 'at_risk',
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
      } else if (qf === 'breached' || qf === 'paused') {
        filters = {
          ...filters,
          status: 'all',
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
            text: `Статус обращения ${updated.code} изменён.`,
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

    const actionEl = target.closest<HTMLElement>('[data-hd-action]');
    if (!actionEl) return;
    const action = actionEl.getAttribute('data-hd-action');

    switch (action) {
      case 'open-create':
        modalDraft = { ...createInitialModalDraft(), isOpen: true };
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
      case 'toggle-gateway': {
        if (gateway.kind === 'local') {
          gateway = apiGateway;
          const savedUser =
            window.localStorage.getItem('aegis_username') || 'admin';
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
              text: 'Начальный набор данных в localStorage восстановлен.',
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
              text: `Параметры обращения ${updated.code} сохранены.`,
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
      if (filterAttr === 'category') {
        filters = { ...filters, category: val as TicketCategory | 'all' };
      } else if (filterAttr === 'sortBy') {
        filters = { ...filters, sortBy: val as TicketSortBy };
      }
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

    if (target instanceof HTMLSelectElement && target.id === 'hd-create-category') {
      modalDraft = { ...modalDraft, category: target.value as TicketCategory };
      render();
      return;
    }
    if (target instanceof HTMLSelectElement && target.id === 'hd-create-priority') {
      modalDraft = { ...modalDraft, priority: target.value as TicketPriority };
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
          listState = { status: 'success', data: ticketsCache };
          modalDraft = createInitialModalDraft();
          detailDraft = createEmptyDetailDraft();
          toastBanner = {
            tone: 'success',
            text: `Обращение ${created.code} создано.`,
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
            text: `Статус обращения ${updated.code} обновлён.`,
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

  container.addEventListener('click', onClick);
  container.addEventListener('input', onInputOrChange);
  container.addEventListener('change', onInputOrChange);
  container.addEventListener('submit', onSubmit);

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
