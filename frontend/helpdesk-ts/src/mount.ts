import {
  DEFAULT_FILTER_STATE,
  computeDashboardMetrics,
  queryTickets,
} from './domain/collections.ts';
import { STATUS_META } from './domain/metadata.ts';
import {
  computeLiveChatsSignature,
  computeTicketsSignature,
} from './domain/realtime.ts';
import { computeSpecialistsWithLoad } from './domain/routing.ts';
import { HELPDESK_SYNC_EVENT } from './floatingChat.ts';
import { normalizeUnknownError } from './services/errors.ts';
import { HostingApiHelpDeskGateway } from './services/hostingApiGateway.ts';
import { LocalStorageHelpDeskGateway } from './services/localStorageGateway.ts';
import { DEMO_ACTORS } from './services/seedData.ts';
import type {
  AsyncState,
  HelpDeskActor,
  HelpDeskGateway,
  HostingResourceRef,
  LiveChatThread,
  ResourceNavigationTarget,
  SupportSpecialist,
  SupportTicket,
  TicketCategory,
  TicketFilterState,
  TicketPriority,
  TicketSortBy,
  TicketStatus,
} from './types/helpdesk.ts';
import {
  filterLiveChatThreads,
  renderAdminLiveChatHeaderHtml,
  renderAdminLiveChatStreamHtml,
  renderAdminLiveChatThreadListHtml,
  renderAdminLiveChatWorkspaceHtml,
  type AdminChatScope,
} from './ui/adminLiveChatView.ts';
import {
  inferCategoryFromResource,
  renderClientChatHeaderHtml,
  renderClientConversationListItemsHtml,
  renderClientMessagesStreamOnlyHtml,
  renderClientSupportTabHtml,
  renderSimpleClientCreateDrawerHtml,
  renderSimpleClientCreateDrawerInnerHtml,
} from './ui/clientSupportView.ts';
import {
  createInitialModalDraft,
  type CreateModalDraftState,
} from './ui/createTicketModal.ts';
import { renderCustomSelectHtml } from './ui/customSelect.ts';
import { escapeHtml, renderCountBadgeHtml } from './ui/dom.ts';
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
  readonly onNavigateToResource?: (target: ResourceNavigationTarget) => void;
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
    triageAssigneeDraft: null,
    replyBodyDraft: '',
    replyIsInternal: false,
    confirmDelete: false,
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

  const portalRoot = document.createElement('div');
  portalRoot.setAttribute('data-hd-portal', 'true');
  document.body.appendChild(portalRoot);

  let listState: AsyncState<readonly SupportTicket[]> = { status: 'idle' };
  let ticketsCache: readonly SupportTicket[] = [];
  let specialistsCache: readonly SupportSpecialist[] = [];
  let resourcesCache: readonly HostingResourceRef[] = [
    {
      kind: 'general',
      id: 'general',
      name: 'Общий вопрос по панели ByteBurners',
    },
  ];

  let viewMode: HelpDeskViewMode = 'split';
  let adminSection: 'tickets' | 'chat' = 'tickets';
  let animateAdminSection = false;
  let animateCreateTab = false;
  let userPickedCreateTab = false;

  let liveChatsCache: readonly LiveChatThread[] = [];
  let lastLiveChatsSig = '';
  let hasHydratedLiveChats = false;
  const seenAdminChatMsgIds = new Set<string>();
  let selectedChatId: string | null = null;
  let adminChatScope: AdminChatScope = 'all';
  let adminChatSearch = '';
  let adminChatReplyDraft = '';
  let adminChatReplyError: string | null = null;
  let adminChatConfirmDelete = false;

  let clientScope: 'active' | 'done' = 'active';
  let clientReopenMode = false;
  let clientEditingResource = false;
  let clientConfirmDelete = false;
  let createUrgent = false;

  let openSelectId: string | null = null;
  let selectedTicketId: string | null = null;
  let filters: TicketFilterState = { ...DEFAULT_FILTER_STATE };
  let detailDraft: DetailUiDraftState = createEmptyDetailDraft();
  let modalDraft: CreateModalDraftState = createInitialModalDraft();
  let isMutating = false;
  let lastTicketsSig = '';
  let toastBanner: {
    readonly tone: 'success' | 'danger' | 'warning';
    readonly text: string;
  } | null = null;

  const notifySync = (): void => {
    window.dispatchEvent(new CustomEvent(HELPDESK_SYNC_EVENT));
  };

  const scrollClientFeedBottom = (): void => {
    if (actor.role !== 'student') return;
    requestAnimationFrame(() => {
      const el = container.querySelector<HTMLElement>('#hd-messenger-scroll');
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    });
  };

  const scrollAdminChatBottom = (): void => {
    if (actor.role !== 'admin' || adminSection !== 'chat') return;
    requestAnimationFrame(() => {
      const el = container.querySelector<HTMLElement>('#hd-admin-chat-scroll');
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    });
  };

  const syncLiveChatSelection = (threads: readonly LiveChatThread[]): void => {
    if (threads.length === 0) {
      selectedChatId = null;
      adminChatConfirmDelete = false;
      return;
    }
    const filtered = filterLiveChatThreads(
      threads,
      adminChatScope,
      adminChatSearch,
      actor.username
    );
    const pool = filtered.length > 0 ? filtered : threads;
    if (!pool.some((th) => th.id === selectedChatId)) {
      selectedChatId = pool[0]?.id ?? null;
      adminChatConfirmDelete = false;
      adminChatReplyError = null;
    }
  };

  const syncSelection = (list: readonly SupportTicket[]): void => {
    if (list.length === 0) {
      selectedTicketId = null;
      return;
    }
    if (actor.role === 'student') {
      const scoped = list.filter((t) =>
        clientScope === 'active'
          ? !STATUS_META[t.status].isTerminal
          : STATUS_META[t.status].isTerminal
      );
      if (scoped.length === 0 && clientScope === 'active' && list.length > 0) {
        clientScope = 'done';
      }
      const targetPool = list.filter((t) =>
        clientScope === 'active'
          ? !STATUS_META[t.status].isTerminal
          : STATUS_META[t.status].isTerminal
      );
      if (!targetPool.some((t) => t.id === selectedTicketId)) {
        selectedTicketId = targetPool[0]?.id ?? null;
        detailDraft = createEmptyDetailDraft();
        clientReopenMode = false;
        clientEditingResource = false;
        clientConfirmDelete = false;
      }
      return;
    }

    const stillExists = list.some((t) => t.id === selectedTicketId);
    if (!stillExists) {
      selectedTicketId = list[0]?.id ?? null;
      detailDraft = createEmptyDetailDraft();
    }
  };

  /**
   * Выравнивает открытый выпадающий список по свободному месту во viewport / шторке:
   * если снизу мало места, раскрывает меню строго вверх (.open-upward) или плавно докручивает.
   */
  const adjustOpenSelectPlacement = (): void => {
    if (!openSelectId) return;
    requestAnimationFrame(() => {
      const rootScope = portalRoot.querySelector(
        `[data-hd-select-root="${openSelectId}"]`
      )
        ? portalRoot
        : container;
      const selectRoot = rootScope.querySelector<HTMLElement>(
        `[data-hd-select-root="${openSelectId}"]`
      );
      const triggerEl = selectRoot?.querySelector<HTMLElement>(
        '.custom-select-trigger'
      );
      const optionsEl = selectRoot?.querySelector<HTMLElement>(
        '.custom-select-options'
      );
      if (!selectRoot || !optionsEl) return;

      const rect = selectRoot.getBoundingClientRect();
      const scrollParent = selectRoot.closest<HTMLElement>('.slide-over-body');
      const bottomBound = scrollParent
        ? scrollParent.getBoundingClientRect().bottom
        : window.visualViewport?.height || window.innerHeight;
      const topBound = scrollParent
        ? scrollParent.getBoundingClientRect().top
        : 0;
      const spaceBelow = bottomBound - rect.bottom;
      const spaceAbove = rect.top - topBound;

      if (spaceBelow < 220 && spaceAbove > spaceBelow && spaceAbove > 150) {
        optionsEl.classList.add('open-upward');
        triggerEl?.classList.add('is-open-upward');
      } else {
        optionsEl.classList.remove('open-upward');
        triggerEl?.classList.remove('is-open-upward');
        if (scrollParent && spaceBelow < 220) {
          optionsEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      }
    });
  };

  /**
   * Обновляет только внутренний слот шторки создания заявки (`#hd-create-drawer-slot`),
   * не трогая основную вкладку и не перезапуская CSS-анимации `.slide-over-overlay` / `.slide-over-content`.
   */
  const renderCreateDrawerOnly = (): void => {
    if (actor.role !== 'student' || !modalDraft.isOpen) {
      portalRoot.innerHTML = '';
      return;
    }
    const drawerOptions = {
      isOpen: modalDraft.isOpen,
      createTab: modalDraft.createTab,
      generalTopic: modalDraft.generalTopic,
      animateTabPanel: animateCreateTab,
      resources: resourcesCache,
      specialists: specialistsCache,
      selectedResourceIndex: modalDraft.selectedResourceIndex,
      preferredAssignee: modalDraft.preferredAssignee,
      customQuotaDelta: modalDraft.customQuotaDelta,
      isUrgent: createUrgent,
      title: modalDraft.title,
      description: modalDraft.description,
      fieldErrors: modalDraft.fieldErrors,
      openSelectId,
      isSubmitting: isMutating,
    };
    animateCreateTab = false;
    const existingSlot = portalRoot.querySelector<HTMLElement>(
      '#hd-create-drawer-slot'
    );
    if (existingSlot) {
      const prevScroll =
        existingSlot.querySelector<HTMLElement>('.slide-over-body')
          ?.scrollTop ?? 0;
      existingSlot.innerHTML =
        renderSimpleClientCreateDrawerInnerHtml(drawerOptions);
      const nextBody =
        existingSlot.querySelector<HTMLElement>('.slide-over-body');
      if (nextBody) {
        nextBody.scrollTop = prevScroll;
      }
    } else {
      portalRoot.innerHTML = renderSimpleClientCreateDrawerHtml(drawerOptions);
    }
    adjustOpenSelectPlacement();
  };

  const render = (): void => {
    const activeEl = document.activeElement;
    const focusedInputId =
      activeEl instanceof HTMLInputElement ||
      activeEl instanceof HTMLTextAreaElement
        ? activeEl.id
        : '';
    const preserveFocusIds = new Set([
      'hd-search-input',
      'hd-reply-textarea',
      'hd-triage-assignee',
      'hd-resolution-input',
      'hd-transition-comment',
      'hd-chat-search-input',
      'hd-admin-chat-input',
    ]);
    const shouldRestoreFocus = preserveFocusIds.has(focusedInputId);
    const savedSelStart =
      shouldRestoreFocus &&
      (activeEl instanceof HTMLInputElement ||
        activeEl instanceof HTMLTextAreaElement)
        ? activeEl.selectionStart
        : null;
    const savedSelEnd =
      shouldRestoreFocus &&
      (activeEl instanceof HTMLInputElement ||
        activeEl instanceof HTMLTextAreaElement)
        ? activeEl.selectionEnd
        : null;
    const prevQueueScrollTop =
      container.querySelector<HTMLElement>('.hd-queue-list')?.scrollTop ?? null;

    const nowMs = Date.now();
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
                  <span style="font-size: 0.9rem; color: var(--text-secondary); font-weight: 500;">
                    ${actor.role === 'admin' ? 'Поддержка и SLA (Инженер)' : 'Поддержка клиентов'}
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
                        style: 'width: 235px;',
                      })
                    : `<span class="badge badge-info">${iconSvg('user', 12)} ${escapeHtml(actor.username)}</span>`
                }

                <button
                  type="button"
                  class="btn ${failActive ? 'btn-danger' : 'btn-secondary'} btn-sm"
                  style="height: 38px;"
                  data-hd-action="toggle-failure"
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

    const canNavigateToResource = Boolean(options.onNavigateToResource);
    let bodyContentHtml: string;

    if (actor.role === 'student') {
      // ==================== ЧИСТЫЙ КЛИЕНТСКИЙ ИНТЕРФЕЙС ====================
      const scopedForClientTab = ticketsCache.filter((t) =>
        clientScope === 'active'
          ? !STATUS_META[t.status].isTerminal
          : STATUS_META[t.status].isTerminal
      );
      const selectedClientTicket =
        scopedForClientTab.find((t) => t.id === selectedTicketId) ??
        scopedForClientTab[0] ??
        null;

      const replyErr =
        detailDraft.fieldErrors.find((e) => e.field === 'messageBody')
          ?.message ?? null;

      bodyContentHtml = `
        <div class="hd-stack">
          ${errorAlertHtml}
          ${toastAlertHtml}
          ${renderClientSupportTabHtml({
            tickets: ticketsCache,
            selectedTicket: selectedClientTicket,
            resources: resourcesCache,
            scope: clientScope,
            replyDraft: detailDraft.replyBodyDraft,
            replyError: replyErr,
            reopenMode: clientReopenMode,
            reopenReasonDraft: detailDraft.transitionCommentDraft,
            ratingDraft: detailDraft.ratingDraft,
            isEditingResource: clientEditingResource,
            openSelectId,
            isConfirmingDelete: clientConfirmDelete,
            canNavigateToResource,
            isLoading: listState.status === 'loading',
            isBusy: isMutating,
          })}
        </div>
      `;

      renderCreateDrawerOnly();
    } else {
      // ==================== ИНЖЕНЕРНАЯ КОНСОЛЬ АДМИНИСТРАТОРА / ПРЕПОДАВАТЕЛЯ (БЕЗ СОЗДАНИЯ ТИКЕТОВ) ====================
      const visibleTickets = queryTickets(
        ticketsCache,
        filters,
        nowMs,
        actor.username
      );
      const metrics = computeDashboardMetrics(ticketsCache, nowMs);
      const myAssignedCount = ticketsCache.filter(
        (t) =>
          t.assigneeUsername === actor.username &&
          !STATUS_META[t.status].isTerminal
      ).length;
      const selectedTicket =
        visibleTickets.find((t) => t.id === selectedTicketId) ??
        visibleTickets[0] ??
        null;

      const awaitingChatsCount = liveChatsCache.filter(
        (th) => th.awaitingSupport
      ).length;

      const adminTopBarHtml = `
        <div class="ext-top-bar">
          <div style="display: flex; flex-direction: column; gap: 4px;">
            <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
              <span class="ext-live-dot"></span>
              <strong style="font-size: 1.02rem; color: var(--text-heading);">
                ${
                  adminSection === 'chat'
                    ? 'Живой онлайн-чат с пользователями хостинга'
                    : 'Очередь обращений пользователей и контроль SLA'
                }
              </strong>
              <span class="hd-meta-pill">${iconSvg('user', 12)} <span>Специалист: ${escapeHtml(actor.username)}</span></span>
              <span class="hd-meta-pill is-mono">
                <span class="hd-dot hd-dot--success"></span>
                <span>${gateway.kind === 'hosting-api' ? 'PostgreSQL · Live' : 'localStorage · Live'}</span>
              </span>
            </div>
            <span style="font-size: 0.84rem; color: var(--text-secondary);">
              ${
                adminSection === 'chat'
                  ? 'Мгновенные ответы студентам и клиентам в реальном времени без создания тикетов'
                  : 'Обработка сервисных обращений, триаж приоритетов, внутренние заметки и контроль дедлайнов SLA'
              }
            </span>
          </div>

          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
            <div class="hd-admin-section-tabs" role="tablist" aria-label="Раздел поддержки">
              <button
                type="button"
                role="tab"
                aria-selected="${adminSection === 'tickets' ? 'true' : 'false'}"
                class="hd-admin-section-tab ${adminSection === 'tickets' ? 'is-active' : ''}"
                data-hd-admin-section="tickets"
              >
                ${iconSvg('layers', 15)}
                <span>Обращения и SLA</span>
                ${renderCountBadgeHtml(metrics.openCount, metrics.breachedCount > 0 ? 'alert' : 'accent')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected="${adminSection === 'chat' ? 'true' : 'false'}"
                class="hd-admin-section-tab ${adminSection === 'chat' ? 'is-active' : ''}"
                data-hd-admin-section="chat"
              >
                ${iconSvg('messageSquare', 15)}
                <span>Чат</span>
                <span id="hd-admin-top-chat-badge" style="display:inline-flex;">${renderCountBadgeHtml(
                  awaitingChatsCount,
                  'alert'
                )}</span>
              </button>
            </div>

            <button
              type="button"
              class="btn btn-secondary"
              data-hd-action="refresh"
              ${listState.status === 'loading' ? 'disabled' : ''}
            >
              ${iconSvg('refresh', 15)} Обновить
            </button>
          </div>
        </div>
      `;

      const filteredChats = filterLiveChatThreads(
        liveChatsCache,
        adminChatScope,
        adminChatSearch,
        actor.username
      );
      const selectedChat =
        filteredChats.find((th) => th.id === selectedChatId) ??
        filteredChats[0] ??
        null;

      const shouldAnimateSection = animateAdminSection;
      animateAdminSection = false;

      if (adminSection === 'chat') {
        bodyContentHtml = `
          <div class="hd-stack">
            ${adminTopBarHtml}
            ${errorAlertHtml}
            ${toastAlertHtml}
            ${renderAdminLiveChatWorkspaceHtml({
              allThreads: liveChatsCache,
              filteredThreads: filteredChats,
              selectedThread: selectedChat,
              actor,
              specialists: specialistsCache,
              scope: adminChatScope,
              searchQuery: adminChatSearch,
              replyDraft: adminChatReplyDraft,
              replyError: adminChatReplyError,
              openSelectId,
              canNavigateToUser: canNavigateToResource,
              isConfirmingDelete: adminChatConfirmDelete,
              isLoading: listState.status === 'loading',
              isBusy: isMutating,
              seenMsgIds: seenAdminChatMsgIds,
              animateEntrance: shouldAnimateSection,
            })}
          </div>
        `;
      } else {
        const adminWorkspaceHtml =
          viewMode === 'table'
            ? renderTicketTableViewHtml({
                tickets: visibleTickets,
                actorRole: actor.role,
                canNavigateToResource,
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
                  canNavigateToResource,
                  actorRole: actor.role,
                  nowMs,
                })}

                ${renderTicketDetailPaneHtml({
                  ticket: selectedTicket,
                  actor,
                  draft: detailDraft,
                  openSelectId,
                  canNavigateToResource,
                  resources: resourcesCache,
                  specialists: specialistsCache,
                  isEditingResource: clientEditingResource,
                  isBusy: isMutating,
                  nowMs,
                })}
              </div>
            `;

        bodyContentHtml = `
          <div class="hd-stack">
            ${adminTopBarHtml}
            ${errorAlertHtml}
            ${toastAlertHtml}
            <div class="hd-stack ${shouldAnimateSection ? 'hd-section-panel-enter' : ''}">
              ${renderKpiCardsHtml(metrics, filters, actor.role)}
              ${renderFilterBarHtml({
                filters,
                metrics,
                myAssignedCount,
                viewMode,
                openSelectId,
              })}
              ${adminWorkspaceHtml}
            </div>
          </div>
        `;
      }

      portalRoot.innerHTML = '';
    }

    container.innerHTML =
      options.layout === 'standalone'
        ? `${standaloneTopHeaderHtml}<main class="content-container">${bodyContentHtml}</main>`
        : bodyContentHtml;

    if (prevQueueScrollTop !== null) {
      const nextQueue = container.querySelector<HTMLElement>('.hd-queue-list');
      if (nextQueue) {
        nextQueue.scrollTop = prevQueueScrollTop;
      }
    }

    if (shouldRestoreFocus && focusedInputId) {
      const restored = container.querySelector<
        HTMLInputElement | HTMLTextAreaElement
      >(`#${focusedInputId}`);
      if (restored) {
        restored.focus({ preventScroll: true });
        if (savedSelStart !== null && savedSelEnd !== null) {
          try {
            restored.setSelectionRange(savedSelStart, savedSelEnd);
          } catch {
            // ignore unsupported input types
          }
        }
      }
    }
    adjustOpenSelectPlacement();
  };

  /**
   * Точечный патч открытого клиентского чата при фоновом приходе новых сообщений/смене статуса,
   * чтобы поле ввода #hd-reply-textarea вообще не пересоздавалось во время набора текста.
   */
  const trySurgicalClientPatch = (): boolean => {
    if (actor.role !== 'student') return false;
    const activeEl = document.activeElement;
    const typingInReply =
      activeEl instanceof HTMLTextAreaElement &&
      activeEl.id === 'hd-reply-textarea' &&
      container.contains(activeEl);
    if (!typingInReply) return false;

    const listEl = container.querySelector<HTMLElement>('#hd-client-conv-list');
    const headerEl = container.querySelector<HTMLElement>(
      '#hd-client-chat-header'
    );
    const streamEl = container.querySelector<HTMLElement>(
      '#hd-messenger-scroll'
    );
    const cardEl = container.querySelector<HTMLElement>('.hd-client-chat-card');
    if (!listEl || !headerEl || !streamEl || !cardEl) return false;

    const activeTickets = ticketsCache.filter(
      (t) => !STATUS_META[t.status].isTerminal
    );
    const doneTickets = ticketsCache.filter(
      (t) => STATUS_META[t.status].isTerminal
    );
    const displayed = clientScope === 'active' ? activeTickets : doneTickets;
    const currentTicket =
      displayed.find((t) => t.id === selectedTicketId) ?? null;

    if (
      !currentTicket ||
      STATUS_META[currentTicket.status].isTerminal ||
      cardEl.getAttribute('data-hd-active-ticket') !== currentTicket.id
    ) {
      return false;
    }

    const openCntEl = container.querySelector<HTMLElement>(
      '#hd-client-open-count'
    );
    const doneCntEl = container.querySelector<HTMLElement>(
      '#hd-client-done-count'
    );
    if (openCntEl) {
      openCntEl.innerHTML = renderCountBadgeHtml(activeTickets.length, 'accent');
    }
    if (doneCntEl) {
      doneCntEl.innerHTML = renderCountBadgeHtml(doneTickets.length, 'muted');
    }

    listEl.innerHTML = renderClientConversationListItemsHtml({
      displayed,
      selectedTicketId: currentTicket.id,
      scope: clientScope,
      isLoading: false,
      totalCount: ticketsCache.length,
    });
    const canNavigate = Boolean(options.onNavigateToResource);
    if (!clientEditingResource && !clientConfirmDelete && openSelectId === null) {
      headerEl.innerHTML = renderClientChatHeaderHtml({
        selectedTicket: currentTicket,
        resources: resourcesCache,
        isEditingResource: clientEditingResource,
        openSelectId,
        isConfirmingDelete: clientConfirmDelete,
        canNavigateToResource: canNavigate,
        isBusy: isMutating,
      });
    }
    streamEl.innerHTML = renderClientMessagesStreamOnlyHtml({
      ticket: currentTicket,
      replyError:
        detailDraft.fieldErrors.find((e) => e.field === 'messageBody')
          ?.message ?? null,
      reopenMode: clientReopenMode,
      reopenReasonDraft: detailDraft.transitionCommentDraft,
      ratingDraft: detailDraft.ratingDraft,
      canNavigateToResource: canNavigate,
      isBusy: isMutating,
    });
    scrollClientFeedBottom();
    return true;
  };

  /**
   * Точечное обновление вкладки «Чат» у администратора/преподавателя во время набора ответа,
   * чтобы входящие сообщения студента появлялись мгновенно без сброса курсора в #hd-admin-chat-input.
   */
  const trySurgicalAdminChatPatch = (): boolean => {
    if (actor.role !== 'admin' || adminSection !== 'chat') return false;
    const activeEl = document.activeElement;
    const typingInChat =
      activeEl instanceof HTMLTextAreaElement &&
      activeEl.id === 'hd-admin-chat-input' &&
      container.contains(activeEl);
    if (!typingInChat) return false;

    const listEl = container.querySelector<HTMLElement>(
      '#hd-admin-chat-thread-list'
    );
    const headerEl = container.querySelector<HTMLElement>(
      '#hd-admin-chat-header'
    );
    const streamEl = container.querySelector<HTMLElement>(
      '#hd-admin-chat-scroll'
    );
    const cardEl = container.querySelector<HTMLElement>(
      '.hd-client-chat-card'
    );
    if (!listEl || !headerEl || !streamEl || !cardEl) return false;

    const filtered = filterLiveChatThreads(
      liveChatsCache,
      adminChatScope,
      adminChatSearch,
      actor.username
    );
    const currentChat =
      filtered.find((th) => th.id === selectedChatId) ?? null;
    if (
      !currentChat ||
      cardEl.getAttribute('data-hd-active-chat') !== currentChat.id
    ) {
      return false;
    }

    const awaitingCount = liveChatsCache.filter((t) => t.awaitingSupport).length;
    const mineCount = liveChatsCache.filter(
      (t) => t.assigneeUsername === actor.username
    ).length;

    const topBadge = container.querySelector<HTMLElement>(
      '#hd-admin-top-chat-badge'
    );
    if (topBadge) {
      topBadge.innerHTML = renderCountBadgeHtml(awaitingCount, 'alert');
    }
    const cntAll = container.querySelector<HTMLElement>('#hd-chat-cnt-all');
    const cntWait = container.querySelector<HTMLElement>('#hd-chat-cnt-wait');
    const cntMine = container.querySelector<HTMLElement>('#hd-chat-cnt-mine');
    if (cntAll) {
      cntAll.innerHTML = renderCountBadgeHtml(liveChatsCache.length, 'muted');
    }
    if (cntWait) {
      cntWait.innerHTML = renderCountBadgeHtml(awaitingCount, 'alert');
    }
    if (cntMine) {
      cntMine.innerHTML = renderCountBadgeHtml(mineCount, 'accent');
    }

    listEl.innerHTML = renderAdminLiveChatThreadListHtml({
      threads: filtered,
      selectedThreadId: currentChat.id,
      actorUsername: actor.username,
      isLoading: false,
      totalCount: liveChatsCache.length,
    });

    if (!adminChatConfirmDelete && openSelectId === null) {
      headerEl.innerHTML = renderAdminLiveChatHeaderHtml({
        thread: currentChat,
        actor,
        specialists: specialistsCache,
        openSelectId,
        canNavigateToUser: Boolean(options.onNavigateToResource),
        isConfirmingDelete: adminChatConfirmDelete,
        isBusy: isMutating,
      });
    }

    streamEl.innerHTML = renderAdminLiveChatStreamHtml({
      thread: currentChat,
      actorUsername: actor.username,
      seenMsgIds: seenAdminChatMsgIds,
    });
    scrollAdminChatBottom();
    return true;
  };

  const loadData = async (silent = false): Promise<void> => {
    if (!silent) {
      listState = { status: 'loading' };
      render();
    }
    try {
      const [loadedTickets, loadedChats] =
        actor.role === 'admin'
          ? await Promise.all([
              gateway.listTickets(actor),
              gateway.listLiveChats(actor),
            ])
          : [await gateway.listTickets(actor), liveChatsCache];

      if (!silent || resourcesCache.length <= 1 || specialistsCache.length === 0) {
        const loadedResources = await gateway.listAvailableResources(actor);
        if (loadedResources.resources.length > 0) {
          resourcesCache = loadedResources.resources;
        }
        if (loadedResources.specialists) {
          specialistsCache = loadedResources.specialists;
        }
      } else if (actor.role === 'admin' && specialistsCache.length > 0) {
        specialistsCache = computeSpecialistsWithLoad(
          specialistsCache.map((s) => ({
            username: s.username,
            displayName: s.displayName,
            roleLabel: s.roleLabel,
          })),
          loadedTickets
        );
      }

      if (actor.role === 'admin' && !hasHydratedLiveChats) {
        for (const th of loadedChats) {
          for (const m of th.messages) {
            seenAdminChatMsgIds.add(m.id);
          }
        }
        hasHydratedLiveChats = true;
      }

      const nextSig = computeTicketsSignature(loadedTickets);
      const nextChatsSig =
        actor.role === 'admin'
          ? computeLiveChatsSignature(loadedChats)
          : lastLiveChatsSig;
      const ticketsChanged = nextSig !== lastTicketsSig;
      const chatsChanged = nextChatsSig !== lastLiveChatsSig;
      const changed = ticketsChanged || chatsChanged;

      ticketsCache = loadedTickets;
      lastTicketsSig = nextSig;
      syncSelection(ticketsCache);

      if (actor.role === 'admin') {
        liveChatsCache = loadedChats;
        lastLiveChatsSig = nextChatsSig;
        syncLiveChatSelection(liveChatsCache);
      }

      listState = { status: 'success', data: ticketsCache };

      if (silent && !changed) {
        return;
      }

      if (silent && (trySurgicalClientPatch() || trySurgicalAdminChatPatch())) {
        return;
      }

      render();
      if (!silent || ticketsChanged) {
        scrollClientFeedBottom();
      }
      if (!silent || chatsChanged) {
        scrollAdminChatBottom();
      }
    } catch (err: unknown) {
      if (!silent) {
        const normalized = normalizeUnknownError(err);
        listState = {
          status: 'error',
          code: normalized.code,
          message: normalized.message,
          retryable: normalized.retryable,
        };
        render();
      }
    }
  };

  const refreshAvailableResources = async (): Promise<void> => {
    try {
      const loadedResources = await gateway.listAvailableResources(actor);
      if (loadedResources.resources.length > 0) {
        resourcesCache = loadedResources.resources;
      }
      if (loadedResources.specialists) {
        specialistsCache = loadedResources.specialists;
      }
      if (modalDraft.isOpen && actor.role === 'student') {
        if (!userPickedCreateTab) {
          const firstLiveIdx = resourcesCache.findIndex(
            (r) => r.kind !== 'general' && r.kind !== 'quota'
          );
          modalDraft = {
            ...modalDraft,
            createTab: firstLiveIdx >= 0 ? 'service' : 'general',
            selectedResourceIndex: firstLiveIdx >= 0 ? firstLiveIdx : 0,
          };
        }
        renderCreateDrawerOnly();
      } else {
        render();
      }
    } catch {
      // non-fatal background refresh
    }
  };

  const replaceUpdatedTicket = (updated: SupportTicket): void => {
    const exists = ticketsCache.some((t) => t.id === updated.id);
    ticketsCache = exists
      ? ticketsCache.map((t) => (t.id === updated.id ? updated : t))
      : [updated, ...ticketsCache];
    lastTicketsSig = computeTicketsSignature(ticketsCache);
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
      case 'triage-assignee':
        detailDraft = {
          ...detailDraft,
          triageAssigneeDraft: val,
        };
        render();
        break;
      case 'create-resource':
        modalDraft = {
          ...modalDraft,
          selectedResourceIndex: Number(val) || 0,
        };
        renderCreateDrawerOnly();
        break;
      case 'create-specialist':
        modalDraft = {
          ...modalDraft,
          preferredAssignee: val,
        };
        renderCreateDrawerOnly();
        break;
      case 'chat-assign-specialist': {
        const currentChat =
          liveChatsCache.find((th) => th.id === selectedChatId) ?? null;
        if (!currentChat) {
          render();
          break;
        }
        void (async (): Promise<void> => {
          isMutating = true;
          toastBanner = null;
          render();
          try {
            const updated = await gateway.assignLiveChat(
              actor,
              currentChat.id,
              val || null
            );
            liveChatsCache = liveChatsCache.map((th) =>
              th.id === updated.id ? updated : th
            );
            lastLiveChatsSig = computeLiveChatsSignature(liveChatsCache);
            notifySync();
            toastBanner = {
              tone: 'success',
              text: updated.assigneeUsername
                ? `Диалог закреплён за специалистом ${updated.assigneeUsername}.`
                : 'Диалог переведён в общую очередь специалистов.',
            };
          } catch (err: unknown) {
            toastBanner = {
              tone: 'danger',
              text: normalizeUnknownError(err).message,
            };
          } finally {
            isMutating = false;
            render();
            scrollAdminChatBottom();
          }
        })();
        break;
      }
      case 'attach-live-resource': {
        const currentTicket =
          ticketsCache.find((t) => t.id === selectedTicketId) ?? null;
        const attachable = resourcesCache.filter((r) => r.kind !== 'quota');
        const pickedRes = attachable[Number(val) || 0];
        if (!currentTicket || !pickedRes) {
          clientEditingResource = false;
          render();
          break;
        }
        void (async (): Promise<void> => {
          isMutating = true;
          toastBanner = null;
          render();
          try {
            const updated = await gateway.updateResource(
              actor,
              currentTicket.id,
              pickedRes
            );
            replaceUpdatedTicket(updated);
            clientEditingResource = false;
            notifySync();
            toastBanner = {
              tone: 'success',
              text: 'Сервис привязан к обращению — администратор сможет сразу перейти к нему.',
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
      case 'standalone-actor': {
        const nextActor = DEMO_ACTORS.find((a) => a.username === val);
        if (nextActor) {
          actor = nextActor;
          modalDraft = createInitialModalDraft();
          detailDraft = createEmptyDetailDraft();
          liveChatsCache = [];
          lastLiveChatsSig = '';
          hasHydratedLiveChats = false;
          seenAdminChatMsgIds.clear();
          selectedChatId = null;
          adminChatReplyDraft = '';
          adminChatReplyError = null;
          adminChatConfirmDelete = false;
          clientReopenMode = false;
          clientEditingResource = false;
          clientConfirmDelete = false;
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

    const selectToggle = target.closest<HTMLElement>('[data-hd-select-toggle]');
    if (selectToggle) {
      const id = selectToggle.getAttribute('data-hd-select-toggle');
      openSelectId = openSelectId === id ? null : id;
      if (portalRoot.contains(selectToggle) && modalDraft.isOpen) {
        renderCreateDrawerOnly();
      } else {
        render();
      }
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
      const wasDrawerSelect =
        openSelectId === 'create-resource' ||
        openSelectId === 'create-specialist';
      openSelectId = null;
      if (wasDrawerSelect && modalDraft.isOpen) {
        renderCreateDrawerOnly();
      } else {
        render();
      }
    }

    if (target.id === 'hd-create-backdrop' && !isMutating) {
      modalDraft = { ...modalDraft, isOpen: false };
      openSelectId = null;
      renderCreateDrawerOnly();
      return;
    }

    const createTabBtn = target.closest<HTMLElement>('[data-hd-create-tab]');
    if (createTabBtn) {
      const nextTab = createTabBtn.getAttribute('data-hd-create-tab');
      if (
        (nextTab === 'service' || nextTab === 'general') &&
        nextTab !== modalDraft.createTab
      ) {
        userPickedCreateTab = true;
        animateCreateTab = true;
        const firstLiveIdx = resourcesCache.findIndex(
          (r) => r.kind !== 'general' && r.kind !== 'quota'
        );
        modalDraft = {
          ...modalDraft,
          createTab: nextTab,
          selectedResourceIndex:
            nextTab === 'service' && firstLiveIdx >= 0
              ? firstLiveIdx
              : modalDraft.selectedResourceIndex,
          fieldErrors: modalDraft.fieldErrors.filter(
            (e) => e.field !== 'resource'
          ),
        };
        openSelectId = null;
        renderCreateDrawerOnly();
      }
      return;
    }

    const generalTopicBtn = target.closest<HTMLElement>(
      '[data-hd-general-topic]'
    );
    if (generalTopicBtn) {
      const topic = generalTopicBtn.getAttribute('data-hd-general-topic');
      if (topic === 'general' || topic === 'quota') {
        userPickedCreateTab = true;
        modalDraft = {
          ...modalDraft,
          createTab: 'general',
          generalTopic: topic,
          fieldErrors: modalDraft.fieldErrors.filter(
            (e) => e.field !== 'resource'
          ),
        };
        openSelectId = null;
        renderCreateDrawerOnly();
      }
      return;
    }

    const quickPickResBtn = target.closest<HTMLElement>('[data-hd-quick-pick-res]');
    if (quickPickResBtn) {
      const idx = Number(quickPickResBtn.getAttribute('data-hd-quick-pick-res')) || 0;
      userPickedCreateTab = true;
      modalDraft = {
        ...modalDraft,
        createTab: 'service',
        selectedResourceIndex: idx,
        fieldErrors: modalDraft.fieldErrors.filter(
          (e) => e.field !== 'resource'
        ),
      };
      openSelectId = null;
      renderCreateDrawerOnly();
      return;
    }

    const adminSecBtn = target.closest<HTMLElement>('[data-hd-admin-section]');
    if (adminSecBtn) {
      const sec = adminSecBtn.getAttribute('data-hd-admin-section');
      if (
        (sec === 'tickets' || sec === 'chat') &&
        sec !== adminSection
      ) {
        adminSection = sec;
        animateAdminSection = true;
        adminChatConfirmDelete = false;
        openSelectId = null;
        if (sec === 'chat') {
          syncLiveChatSelection(liveChatsCache);
        }
        render();
        if (sec === 'chat') {
          scrollAdminChatBottom();
        }
      }
      return;
    }

    const chatScopeBtn = target.closest<HTMLElement>('[data-hd-chat-scope]');
    if (chatScopeBtn) {
      const sc = chatScopeBtn.getAttribute(
        'data-hd-chat-scope'
      ) as AdminChatScope | null;
      if (sc && sc !== adminChatScope) {
        adminChatScope = sc;
        adminChatConfirmDelete = false;
        syncLiveChatSelection(liveChatsCache);
        render();
        scrollAdminChatBottom();
      }
      return;
    }

    const selectChatBtn = target.closest<HTMLElement>('[data-hd-select-chat]');
    if (selectChatBtn) {
      const nextChatId = selectChatBtn.getAttribute('data-hd-select-chat');
      if (nextChatId && nextChatId !== selectedChatId) {
        selectedChatId = nextChatId;
        adminChatConfirmDelete = false;
        adminChatReplyError = null;
        openSelectId = null;
        render();
        scrollAdminChatBottom();
      }
      return;
    }

    const chatActBtn = target.closest<HTMLElement>('[data-hd-chat-action]');
    if (chatActBtn) {
      const chatAct = chatActBtn.getAttribute('data-hd-chat-action');
      const currentChat =
        liveChatsCache.find((th) => th.id === selectedChatId) ?? null;
      if (chatAct === 'ask-delete-chat') {
        adminChatConfirmDelete = true;
        openSelectId = null;
        render();
      } else if (chatAct === 'cancel-delete-chat') {
        adminChatConfirmDelete = false;
        render();
      } else if (chatAct === 'confirm-delete-chat' && currentChat) {
        const delStudent = currentChat.studentUsername;
        void (async (): Promise<void> => {
          isMutating = true;
          toastBanner = null;
          render();
          try {
            await gateway.deleteLiveChat(actor, currentChat.id);
            liveChatsCache = liveChatsCache.filter(
              (th) => th.id !== currentChat.id
            );
            lastLiveChatsSig = computeLiveChatsSignature(liveChatsCache);
            adminChatConfirmDelete = false;
            syncLiveChatSelection(liveChatsCache);
            notifySync();
            toastBanner = {
              tone: 'success',
              text: `Диалог чата с пользователем ${delStudent} удалён.`,
            };
          } catch (err: unknown) {
            toastBanner = {
              tone: 'danger',
              text: normalizeUnknownError(err).message,
            };
          } finally {
            isMutating = false;
            render();
            scrollAdminChatBottom();
          }
        })();
      } else if (chatAct === 'take-chat' && currentChat) {
        void (async (): Promise<void> => {
          isMutating = true;
          toastBanner = null;
          render();
          try {
            const updated = await gateway.assignLiveChat(
              actor,
              currentChat.id,
              actor.username
            );
            liveChatsCache = liveChatsCache.map((th) =>
              th.id === updated.id ? updated : th
            );
            lastLiveChatsSig = computeLiveChatsSignature(liveChatsCache);
            notifySync();
          } catch (err: unknown) {
            toastBanner = {
              tone: 'danger',
              text: normalizeUnknownError(err).message,
            };
          } finally {
            isMutating = false;
            render();
            scrollAdminChatBottom();
          }
        })();
      }
      return;
    }

    const jumpTicketBtn = target.closest<HTMLElement>('[data-hd-jump-ticket]');
    if (jumpTicketBtn) {
      const jumpId = jumpTicketBtn.getAttribute('data-hd-jump-ticket');
      const jumpTicket = ticketsCache.find((t) => t.id === jumpId) ?? null;
      if (jumpTicket && options.onNavigateToResource) {
        options.onNavigateToResource({
          resource: jumpTicket.resource,
          category: jumpTicket.category,
          authorUsername: jumpTicket.authorUsername,
        });
      }
      return;
    }

    const jumpCategoryBtn = target.closest<HTMLElement>('[data-hd-jump-category-ticket]');
    if (jumpCategoryBtn) {
      const jumpId = jumpCategoryBtn.getAttribute('data-hd-jump-category-ticket');
      const jumpTicket = ticketsCache.find((t) => t.id === jumpId) ?? null;
      if (jumpTicket && options.onNavigateToResource) {
        options.onNavigateToResource({
          resource: jumpTicket.resource,
          category: jumpTicket.category,
          authorUsername: jumpTicket.authorUsername,
          categoryTabOnly: true,
        });
      }
      return;
    }

    const jumpUserBtn = target.closest<HTMLElement>('[data-hd-jump-user]');
    if (jumpUserBtn) {
      const uname = jumpUserBtn.getAttribute('data-hd-jump-user')?.trim() ?? '';
      if (uname && options.onNavigateToResource) {
        options.onNavigateToResource({
          resource: {
            kind: 'quota',
            id: `quota-${uname}`,
            name: uname,
            requestedDelta: '',
          },
          category: 'quota_billing',
          authorUsername: uname,
        });
      }
      return;
    }

    const jumpVmBtn = target.closest<HTMLElement>('[data-hd-jump-vm]');
    if (jumpVmBtn) {
      const vmName = jumpVmBtn.getAttribute('data-hd-jump-vm')?.trim() ?? '';
      const currentTicket =
        ticketsCache.find((t) => t.id === selectedTicketId) ?? null;
      if (vmName && options.onNavigateToResource) {
        options.onNavigateToResource({
          resource: {
            kind: 'vm',
            id: `vm-${vmName}`,
            name: vmName,
          },
          authorUsername: currentTicket?.authorUsername ?? '',
        });
      }
      return;
    }

    const tableDeleteBtn = target.closest<HTMLElement>('[data-hd-table-delete]');
    if (tableDeleteBtn) {
      const delId = tableDeleteBtn.getAttribute('data-hd-table-delete');
      if (delId) {
        selectedTicketId = delId;
        viewMode = 'split';
        detailDraft = {
          ...createEmptyDetailDraft(),
          confirmDelete: true,
        };
        render();
      }
      return;
    }

    const clientScopeBtn = target.closest<HTMLElement>('[data-hd-client-scope]');
    if (clientScopeBtn) {
      const sc = clientScopeBtn.getAttribute('data-hd-client-scope');
      if (sc === 'active' || sc === 'done') {
        clientScope = sc;
        clientEditingResource = false;
        clientConfirmDelete = false;
        syncSelection(ticketsCache);
        render();
        scrollClientFeedBottom();
      }
      return;
    }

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

    const selectBtn = target.closest<HTMLElement>('[data-hd-select-ticket]');
    if (selectBtn) {
      const nextId = selectBtn.getAttribute('data-hd-select-ticket');
      if (nextId && nextId !== selectedTicketId) {
        selectedTicketId = nextId;
        detailDraft = createEmptyDetailDraft();
        clientReopenMode = false;
        clientEditingResource = false;
        clientConfirmDelete = false;
        render();
        scrollClientFeedBottom();
      }
      return;
    }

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

    const ratingBtn = target.closest<HTMLElement>('[data-hd-set-rating]');
    if (ratingBtn) {
      const r = Number(ratingBtn.getAttribute('data-hd-set-rating')) || 5;
      detailDraft = { ...detailDraft, ratingDraft: r };
      render();
      return;
    }

    const chipBtn = target.closest<HTMLElement>('[data-hd-chip]');
    if (chipBtn) {
      const key = chipBtn.getAttribute('data-hd-chip');
      if (key === 'all') {
        filters = {
          ...filters,
          status: 'all',
          slaFilter: 'all',
          assigneeScope: 'all',
        };
      } else if (key === 'assigned_mine') {
        filters = {
          ...filters,
          assigneeScope:
            (filters.assigneeScope ?? 'all') === 'mine' ? 'all' : 'mine',
        };
      } else if (key === 'sla_breached') {
        filters = {
          ...filters,
          status: 'all',
          assigneeScope: 'all',
          slaFilter: filters.slaFilter === 'breached' ? 'all' : 'breached',
        };
      } else if (key) {
        filters = {
          ...filters,
          slaFilter: 'all',
          assigneeScope: 'all',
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

    const transitionBtn = target.closest<HTMLElement>('[data-hd-transition-to]');
    if (transitionBtn) {
      const nextStatus = transitionBtn.getAttribute(
        'data-hd-transition-to'
      ) as TicketStatus | null;
      const currentTicket =
        ticketsCache.find((t) => t.id === selectedTicketId) ?? null;
      if (!nextStatus || !currentTicket) return;

      if (
        actor.role === 'admin' &&
        (nextStatus === 'resolved' ||
          nextStatus === 'closed' ||
          (currentTicket.status === 'resolved' && nextStatus === 'in_progress'))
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
          syncSelection(ticketsCache);
          detailDraft = createEmptyDetailDraft();
          notifySync();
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

    const actionEl = target.closest<HTMLElement>('[data-hd-action]');
    if (!actionEl) return;
    const action = actionEl.getAttribute('data-hd-action');

    switch (action) {
      case 'open-create': {
        if (actor.role === 'admin') break;
        const firstLiveIdx = resourcesCache.findIndex(
          (r) => r.kind !== 'general' && r.kind !== 'quota'
        );
        userPickedCreateTab = false;
        animateCreateTab = false;
        modalDraft = {
          ...createInitialModalDraft(),
          isOpen: true,
          createTab: firstLiveIdx >= 0 ? 'service' : 'general',
          selectedResourceIndex: firstLiveIdx >= 0 ? firstLiveIdx : 0,
        };
        createUrgent = false;
        openSelectId = null;
        renderCreateDrawerOnly();
        void refreshAvailableResources();
        break;
      }
      case 'close-create':
        modalDraft = { ...modalDraft, isOpen: false };
        openSelectId = null;
        renderCreateDrawerOnly();
        break;
      case 'toggle-edit-resource':
        clientEditingResource = !clientEditingResource;
        clientConfirmDelete = false;
        openSelectId = clientEditingResource ? 'attach-live-resource' : null;
        render();
        if (clientEditingResource) {
          void refreshAvailableResources();
        }
        break;
      case 'ask-delete-ticket':
        if (actor.role === 'student') {
          clientConfirmDelete = true;
          clientEditingResource = false;
        } else {
          detailDraft = {
            ...detailDraft,
            confirmDelete: true,
            pendingTransitionTo: null,
          };
        }
        openSelectId = null;
        render();
        break;
      case 'cancel-delete-ticket':
        clientConfirmDelete = false;
        detailDraft = { ...detailDraft, confirmDelete: false };
        render();
        break;
      case 'confirm-delete-ticket': {
        const currentTicket =
          ticketsCache.find((t) => t.id === selectedTicketId) ?? null;
        if (!currentTicket) break;
        const deletedCode = currentTicket.code;
        void (async (): Promise<void> => {
          isMutating = true;
          toastBanner = null;
          render();
          try {
            await gateway.deleteTicket(actor, currentTicket.id);
            ticketsCache = ticketsCache.filter((t) => t.id !== currentTicket.id);
            lastTicketsSig = computeTicketsSignature(ticketsCache);
            clientConfirmDelete = false;
            clientEditingResource = false;
            detailDraft = createEmptyDetailDraft();
            syncSelection(ticketsCache);
            listState = { status: 'success', data: ticketsCache };
            notifySync();
            toastBanner = {
              tone: 'success',
              text: `Обращение ${deletedCode} удалено.`,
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
      case 'start-client-reopen':
        clientReopenMode = true;
        detailDraft = { ...detailDraft, fieldErrors: [] };
        render();
        scrollClientFeedBottom();
        break;
      case 'cancel-client-reopen':
        clientReopenMode = false;
        detailDraft = { ...detailDraft, fieldErrors: [] };
        render();
        break;
      case 'client-confirm-close': {
        const currentTicket =
          ticketsCache.find((t) => t.id === selectedTicketId) ?? null;
        if (!currentTicket) break;
        void (async (): Promise<void> => {
          isMutating = true;
          render();
          try {
            const updated = await gateway.changeStatus(actor, {
              ticketId: currentTicket.id,
              nextStatus: 'closed',
              satisfactionRating: detailDraft.ratingDraft,
            });
            replaceUpdatedTicket(updated);
            clientScope = 'done';
            notifySync();
            toastBanner = {
              tone: 'success',
              text: 'Спасибо! Обращение закрыто и перенесено в архив.',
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
        const nextAssignee =
          detailDraft.triageAssigneeDraft !== null
            ? detailDraft.triageAssigneeDraft.trim() || null
            : assigneeEl
              ? assigneeEl.value.trim() || null
              : currentTicket.assigneeUsername ?? actor.username;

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
            if (specialistsCache.length > 0) {
              specialistsCache = computeSpecialistsWithLoad(
                specialistsCache.map((s) => ({
                  username: s.username,
                  displayName: s.displayName,
                  roleLabel: s.roleLabel,
                })),
                ticketsCache
              );
            }
            detailDraft = {
              ...detailDraft,
              triagePriorityDraft: null,
              triageAssigneeDraft: null,
            };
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

  const handleOutsidePointerDown = (event: PointerEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (openSelectId !== null && !target.closest('[data-hd-select-root]')) {
      const wasDrawerSelect =
        openSelectId === 'create-resource' ||
        openSelectId === 'create-specialist';
      openSelectId = null;
      if (wasDrawerSelect && modalDraft.isOpen) {
        renderCreateDrawerOnly();
      } else {
        render();
      }
    }
  };

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      if (openSelectId !== null) {
        const wasDrawerSelect =
          openSelectId === 'create-resource' ||
          openSelectId === 'create-specialist';
        openSelectId = null;
        if (wasDrawerSelect && modalDraft.isOpen) {
          renderCreateDrawerOnly();
        } else {
          render();
        }
      } else if (
        clientConfirmDelete ||
        detailDraft.confirmDelete ||
        clientEditingResource ||
        adminChatConfirmDelete
      ) {
        clientConfirmDelete = false;
        clientEditingResource = false;
        adminChatConfirmDelete = false;
        detailDraft = { ...detailDraft, confirmDelete: false };
        render();
      } else if (modalDraft.isOpen && !isMutating) {
        modalDraft = { ...modalDraft, isOpen: false };
        renderCreateDrawerOnly();
      }
      return;
    }

    // Отправка сообщения по Enter (без Shift) в композере чата
    const target = event.target;
    if (
      target instanceof HTMLTextAreaElement &&
      target.id === 'hd-reply-textarea' &&
      event.key === 'Enter' &&
      !event.shiftKey
    ) {
      event.preventDefault();
      const form = container.querySelector<HTMLFormElement>('#hd-reply-form');
      form?.requestSubmit();
      return;
    }
    if (
      target instanceof HTMLTextAreaElement &&
      target.id === 'hd-admin-chat-input' &&
      event.key === 'Enter' &&
      !event.shiftKey
    ) {
      event.preventDefault();
      const form =
        container.querySelector<HTMLFormElement>('#hd-admin-chat-form');
      form?.requestSubmit();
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
      target instanceof HTMLInputElement &&
      target.id === 'hd-chat-search-input'
    ) {
      adminChatSearch = target.value;
      syncLiveChatSelection(liveChatsCache);
      render();
      return;
    }
    if (
      target instanceof HTMLTextAreaElement &&
      target.id === 'hd-admin-chat-input'
    ) {
      adminChatReplyDraft = target.value;
      if (adminChatReplyError) {
        adminChatReplyError = null;
      }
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
    if (
      target instanceof HTMLInputElement &&
      target.id === 'hd-create-urgent'
    ) {
      createUrgent = target.checked;
      return;
    }
  };

  const handleSubmit = (event: SubmitEvent): void => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    event.preventDefault();

    if (form.id === 'hd-admin-chat-form') {
      if (actor.role !== 'admin') return;
      const currentChat =
        liveChatsCache.find((th) => th.id === selectedChatId) ?? null;
      if (!currentChat) return;

      const trimmed = adminChatReplyDraft.trim();
      if (!trimmed) {
        adminChatReplyError = 'Введите текст ответа.';
        render();
        return;
      }

      void (async (): Promise<void> => {
        isMutating = true;
        adminChatReplyError = null;
        render();
        try {
          const updated = await gateway.sendLiveChatMessage(actor, {
            threadId: currentChat.id,
            body: trimmed,
          });
          const exists = liveChatsCache.some((th) => th.id === updated.id);
          liveChatsCache = exists
            ? [
                updated,
                ...liveChatsCache.filter((th) => th.id !== updated.id),
              ]
            : [updated, ...liveChatsCache];
          lastLiveChatsSig = computeLiveChatsSignature(liveChatsCache);
          selectedChatId = updated.id;
          adminChatReplyDraft = '';
          notifySync();
        } catch (err: unknown) {
          adminChatReplyError = normalizeUnknownError(err).message;
        } finally {
          isMutating = false;
          render();
          scrollAdminChatBottom();
          requestAnimationFrame(() => {
            container
              .querySelector<HTMLTextAreaElement>('#hd-admin-chat-input')
              ?.focus({ preventScroll: true });
          });
        }
      })();
      return;
    }

    if (form.id === 'hd-create-form') {
      if (actor.role === 'admin') return;

      let effectiveResource: HostingResourceRef;
      if (modalDraft.createTab === 'service') {
        const liveServices = resourcesCache
          .map((res, idx) => ({ res, idx }))
          .filter(({ res }) => res.kind !== 'general' && res.kind !== 'quota');
        const chosenLive =
          liveServices.find(
            ({ idx }) => idx === modalDraft.selectedResourceIndex
          )?.res ?? liveServices[0]?.res;

        if (!chosenLive) {
          modalDraft = {
            ...modalDraft,
            fieldErrors: [
              {
                field: 'resource',
                message:
                  'В аккаунте нет запущенных сервисов — переключитесь на вкладку «Общие вопросы».',
              },
            ],
          };
          renderCreateDrawerOnly();
          return;
        }
        effectiveResource = chosenLive;
      } else if (modalDraft.generalTopic === 'quota') {
        const quotaBase = resourcesCache.find((r) => r.kind === 'quota') ?? {
          kind: 'quota' as const,
          id: `quota-${actor.username}`,
          name: `Квота аккаунта (${actor.username})`,
        };
        effectiveResource = {
          ...quotaBase,
          requestedDelta: modalDraft.customQuotaDelta.trim(),
        };
      } else {
        effectiveResource = resourcesCache.find(
          (r) => r.kind === 'general'
        ) ?? {
          kind: 'general' as const,
          id: 'general',
          name: 'Общий вопрос по панели ByteBurners',
        };
      }

      const inferredCat = inferCategoryFromResource(effectiveResource.kind);
      const priority: TicketPriority =
        effectiveResource.kind !== 'quota' && createUrgent ? 'high' : 'normal';

      void (async (): Promise<void> => {
        isMutating = true;
        modalDraft = { ...modalDraft, fieldErrors: [] };
        renderCreateDrawerOnly();
        try {
          const created = await gateway.createTicket(actor, {
            title: modalDraft.title,
            description: modalDraft.description,
            category: inferredCat,
            priority,
            resource: effectiveResource,
            tagsRaw: '',
            preferredAssignee: modalDraft.preferredAssignee || null,
          });
          ticketsCache = [created, ...ticketsCache];
          clientScope = 'active';
          selectedTicketId = created.id;
          listState = { status: 'success', data: ticketsCache };
          modalDraft = createInitialModalDraft();
          detailDraft = createEmptyDetailDraft();
          isMutating = false;
          render();
          scrollClientFeedBottom();
          notifySync();
        } catch (err: unknown) {
          isMutating = false;
          const norm = normalizeUnknownError(err);
          if (norm.fieldErrors.length > 0) {
            modalDraft = { ...modalDraft, fieldErrors: norm.fieldErrors };
            renderCreateDrawerOnly();
          } else {
            toastBanner = { tone: 'danger', text: norm.message };
            render();
          }
        }
      })();
      return;
    }

    if (form.id === 'hd-client-reopen-form') {
      const currentTicket =
        ticketsCache.find((t) => t.id === selectedTicketId) ?? null;
      if (!currentTicket) return;
      void (async (): Promise<void> => {
        isMutating = true;
        detailDraft = { ...detailDraft, fieldErrors: [] };
        render();
        try {
          const updated = await gateway.changeStatus(actor, {
            ticketId: currentTicket.id,
            nextStatus: 'in_progress',
            comment: detailDraft.transitionCommentDraft,
          });
          replaceUpdatedTicket(updated);
          clientReopenMode = false;
          detailDraft = createEmptyDetailDraft();
          notifySync();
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
          scrollClientFeedBottom();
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
          notifySync();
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
          scrollClientFeedBottom();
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
          notifySync();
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

  const onExternalSync = (): void => {
    if (!isMutating) {
      void loadData(true);
    }
  };

  const onVisibilityOrFocus = (): void => {
    if (document.visibilityState === 'visible' && !isMutating && !modalDraft.isOpen) {
      void loadData(true);
    }
  };

  container.addEventListener('click', handleDomClick);
  portalRoot.addEventListener('click', handleDomClick);
  container.addEventListener('input', handleInput);
  portalRoot.addEventListener('input', handleInput);
  container.addEventListener('change', handleInput);
  portalRoot.addEventListener('change', handleInput);
  container.addEventListener('submit', handleSubmit);
  portalRoot.addEventListener('submit', handleSubmit);
  document.addEventListener('pointerdown', handleOutsidePointerDown);
  document.addEventListener('keydown', handleKeyDown);
  window.addEventListener(HELPDESK_SYNC_EVENT, onExternalSync);
  window.addEventListener('focus', onVisibilityOrFocus);
  document.addEventListener('visibilitychange', onVisibilityOrFocus);

  // Живое обновление заявок и сообщений каждые 2 секунды (работает даже когда курсор стоит в поле ввода!)
  const slaTickerId = window.setInterval(() => {
    if (
      document.visibilityState === 'visible' &&
      !modalDraft.isOpen &&
      openSelectId === null &&
      !isMutating &&
      !clientEditingResource &&
      !clientConfirmDelete &&
      !adminChatConfirmDelete &&
      !detailDraft.confirmDelete &&
      detailDraft.pendingTransitionTo === null
    ) {
      void loadData(true);
    }
  }, 2_000);

  // Раз в 30 секунд перерисовываем счётчик минут SLA у админа, если он не печатает
  const slaClockId = window.setInterval(() => {
    const active = document.activeElement;
    const isTyping =
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement;
    if (
      actor.role === 'admin' &&
      !isTyping &&
      !modalDraft.isOpen &&
      openSelectId === null &&
      !isMutating
    ) {
      render();
    }
  }, 30_000);

  void loadData();

  return {
    destroy(): void {
      window.clearInterval(slaTickerId);
      window.clearInterval(slaClockId);
      window.removeEventListener(HELPDESK_SYNC_EVENT, onExternalSync);
      window.removeEventListener('focus', onVisibilityOrFocus);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      container.removeEventListener('click', handleDomClick);
      portalRoot.removeEventListener('click', handleDomClick);
      container.removeEventListener('input', handleInput);
      portalRoot.removeEventListener('input', handleInput);
      container.removeEventListener('change', handleInput);
      portalRoot.removeEventListener('change', handleInput);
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
        modalDraft = createInitialModalDraft();
        liveChatsCache = [];
        lastLiveChatsSig = '';
        hasHydratedLiveChats = false;
        seenAdminChatMsgIds.clear();
        selectedChatId = null;
        adminChatReplyDraft = '';
        adminChatReplyError = null;
        adminChatConfirmDelete = false;
        clientReopenMode = false;
        clientEditingResource = false;
        clientConfirmDelete = false;
        void loadData();
      }
    },
  };
}
