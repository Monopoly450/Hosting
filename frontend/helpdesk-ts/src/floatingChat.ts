import {
  STATUS_META,
  formatResourceLiveSublabel,
  formatResourceSummary,
} from './domain/metadata.ts';
import { computeTicketsSignature } from './domain/realtime.ts';
import { pickLeastLoadedSpecialist } from './domain/routing.ts';
import { normalizeUnknownError } from './services/errors.ts';
import { HostingApiHelpDeskGateway } from './services/hostingApiGateway.ts';
import type {
  FieldValidationError,
  HelpDeskActor,
  HelpDeskGateway,
  HostingResourceRef,
  ResourceNavigationTarget,
  SupportSpecialist,
  SupportTicket,
} from './types/helpdesk.ts';
import {
  friendlyClientStatusText,
  inferCategoryFromResource,
  renderClientConversationBodyHtml,
  renderClientMessagesStreamOnlyHtml,
} from './ui/clientSupportView.ts';
import { renderCustomSelectHtml } from './ui/customSelect.ts';
import {
  escapeHtml,
  resourceKindIcon,
  statusBadgeClass,
} from './ui/dom.ts';
import { iconSvg } from './ui/icons.ts';
import './ui/styles.css';

export const HELPDESK_SYNC_EVENT = 'byteburners:helpdesk-updated';

export interface FloatingSupportChatOptions {
  readonly username: string;
  readonly getHostingAuthToken: () => string | null;
  readonly gateway?: HelpDeskGateway;
  readonly onNavigateToResource?: (target: ResourceNavigationTarget) => void;
}

export interface FloatingSupportChatInstance {
  destroy(): void;
  setUsername(username: string): void;
}

type WidgetScreen = 'list' | 'chat' | 'create';

/**
 * Всплывающий виджет чата техподдержки на чистом TypeScript для пользователей хостинга (`student`).
 * Отображается в правом нижнем углу на всех вкладках панели ByteBurners Hosting.
 */
export function mountFloatingSupportChat(
  options: FloatingSupportChatOptions
): FloatingSupportChatInstance {
  const root = document.createElement('div');
  root.className = 'hd-float-root';
  document.body.appendChild(root);

  const gateway: HelpDeskGateway =
    options.gateway ??
    new HostingApiHelpDeskGateway({
      getAuthToken: options.getHostingAuthToken,
    });

  let actor: HelpDeskActor = {
    username: options.username || 'student',
    displayName: options.username || 'student',
    role: 'student',
  };

  let isOpen = false;
  let screen: WidgetScreen = 'list';
  let tickets: readonly SupportTicket[] = [];
  let resources: readonly HostingResourceRef[] = [
    {
      kind: 'general',
      id: 'general',
      name: 'Общий вопрос по панели ByteBurners',
    },
  ];
  let activeTicketId: string | null = null;
  let openSelectId: string | null = null;
  let isLoading = false;
  let isBusy = false;
  let errorBanner: string | null = null;
  let lastSignature = '';

  // Черновики диалога
  let replyDraft = '';
  let replyError: string | null = null;
  let reopenMode = false;
  let reopenReasonDraft = '';
  let ratingDraft = 5;
  let confirmDelete = false;

  // Черновики создания вопроса внутри виджета
  let specialists: readonly SupportSpecialist[] = [];
  let createResourceIdx = 0;
  let createPreferredAssignee = '';
  let createQuotaDelta = '+4 vCPU, +8 ГБ RAM';
  let createTitle = '';
  let createDesc = '';
  let createUrgent = false;
  let createErrors: readonly FieldValidationError[] = [];

  const scrollFeedToBottom = (): void => {
    requestAnimationFrame(() => {
      const feed = root.querySelector<HTMLElement>('#hd-messenger-scroll');
      if (feed) {
        feed.scrollTop = feed.scrollHeight;
      }
    });
  };

  const emitSync = (): void => {
    window.dispatchEvent(new CustomEvent(HELPDESK_SYNC_EVENT));
  };

  const render = (): void => {
    const attentionCount = tickets.filter(
      (t) => t.status === 'waiting_customer' || t.status === 'resolved'
    ).length;
    const openCount = tickets.filter(
      (t) => !STATUS_META[t.status].isTerminal
    ).length;

    const currentTicket =
      tickets.find((t) => t.id === activeTicketId) ?? null;

    let windowBodyHtml = '';

    if (isOpen) {
      if (screen === 'create') {
        const selectedRes =
          resources[createResourceIdx] ??
          resources[0] ?? {
            kind: 'general' as const,
            id: 'general' as const,
            name: 'Общий вопрос по панели ByteBurners',
          };
        const findErr = (f: FieldValidationError['field']): string | null =>
          createErrors.find((e) => e.field === f)?.message ?? null;
        const titleErr = findErr('title');
        const descErr = findErr('description');
        const resErr = findErr('resource');
        const liveQuickServices = resources
          .map((res, idx) => ({ res, idx }))
          .filter(({ res }) => res.kind !== 'general' && res.kind !== 'quota')
          .slice(0, 4);

        windowBodyHtml = `
          <form id="hd-float-create-form" class="hd-float-create-body" novalidate>
            <div class="input-group" style="margin-bottom: 11px;">
              <label class="input-label" style="font-size: 0.8rem;">Привязать работающий сервис</label>
              ${
                liveQuickServices.length > 0
                  ? `
                    <div style="display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 6px;">
                      ${liveQuickServices
                        .map(
                          ({ res, idx }) => `
                            <button
                              type="button"
                              class="filter-chip ${createResourceIdx === idx ? 'active' : ''}"
                              style="padding: 4px 8px; font-size: 0.73rem;"
                              data-hd-float-pick-res="${idx}"
                            >
                              ${iconSvg(resourceKindIcon(res.kind), 12)}
                              ${escapeHtml(res.name)}
                            </button>
                          `
                        )
                        .join('')}
                    </div>
                  `
                  : ''
              }
              ${renderCustomSelectHtml({
                id: 'float-resource',
                value: String(createResourceIdx),
                items: resources.map((r, i) => ({
                  value: String(i),
                  label: formatResourceSummary(r),
                  sublabel: formatResourceLiveSublabel(r),
                })),
                openSelectId,
                compact: true,
                invalid: Boolean(resErr),
              })}
              ${resErr ? `<div class="hd-field-error">${escapeHtml(resErr)}</div>` : ''}
            </div>

            <div class="input-group" style="margin-bottom: 11px;">
              <label class="input-label" style="font-size: 0.8rem;">Специалист (преподаватель / админ)</label>
              ${(() => {
                const least = pickLeastLoadedSpecialist(specialists);
                return renderCustomSelectHtml({
                  id: 'float-specialist',
                  value: createPreferredAssignee,
                  items: [
                    {
                      value: '',
                      label: 'Автоматически (наименее загруженный)',
                      sublabel: least
                        ? `Сейчас: ${least.username} (${least.roleLabel} · заявок: ${least.activeTicketsCount})`
                        : 'Распределение по наименьшей очереди',
                    },
                    ...specialists.map((sp) => ({
                      value: sp.username,
                      label: `${sp.username} — ${sp.roleLabel}`,
                      sublabel: `Активных заявок: ${sp.activeTicketsCount}`,
                    })),
                  ],
                  openSelectId,
                  compact: true,
                });
              })()}
            </div>

            ${
              selectedRes.kind === 'quota'
                ? `
                  <div class="input-group" style="margin-bottom: 11px;">
                    <label class="input-label" style="font-size: 0.8rem;">Желаемое увеличение</label>
                    <input
                      type="text"
                      id="hd-float-quota"
                      class="form-control"
                      style="padding: 8px 10px; font-size: 0.85rem;"
                      placeholder="+4 vCPU, +8 ГБ RAM"
                      value="${escapeHtml(createQuotaDelta)}"
                    />
                  </div>
                `
                : ''
            }

            <div class="input-group" style="margin-bottom: 11px;">
              <label class="input-label" style="font-size: 0.8rem;">Тема вопроса</label>
              <input
                type="text"
                id="hd-float-title"
                class="form-control ${titleErr ? 'hd-form-control-invalid' : ''}"
                style="padding: 8px 10px; font-size: 0.85rem;"
                placeholder="Кратко опишите суть вопроса"
                value="${escapeHtml(createTitle)}"
              />
              ${titleErr ? `<div class="hd-field-error">${escapeHtml(titleErr)}</div>` : ''}
            </div>

            <div class="input-group" style="margin-bottom: 11px;">
              <label class="input-label" style="font-size: 0.8rem;">Сообщение инженеру</label>
              <textarea
                id="hd-float-desc"
                rows="4"
                class="form-control ${descErr ? 'hd-form-control-invalid' : ''}"
                style="padding: 8px 10px; font-size: 0.85rem;"
                placeholder="Подробности проблемы или вопроса..."
              >${escapeHtml(createDesc)}</textarea>
              ${descErr ? `<div class="hd-field-error">${escapeHtml(descErr)}</div>` : ''}
            </div>

            ${
              selectedRes.kind !== 'quota'
                ? `
                  <label style="display: inline-flex; align-items: center; gap: 7px; font-size: 0.8rem; color: var(--text-secondary); cursor: pointer; margin-bottom: 14px;">
                    <input type="checkbox" id="hd-float-urgent" style="accent-color: var(--accent-primary);" ${createUrgent ? 'checked' : ''} />
                    <span>Срочно (сервис недоступен)</span>
                  </label>
                `
                : ''
            }

            <button type="submit" class="btn btn-primary" style="width: 100%;" ${isBusy ? 'disabled' : ''}>
              ${isBusy ? '<span class="spinner"></span> Отправка...' : `${iconSvg('send', 15)} Начать диалог`}
            </button>
          </form>
        `;
      } else if (screen === 'chat' && currentTicket) {
        windowBodyHtml = `
          <div class="hd-float-context-strip">
            <span style="font-weight: 600; color: var(--text-heading); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1;">
              ${escapeHtml(currentTicket.title)}
            </span>
            <div style="display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0;">
              ${
                confirmDelete
                  ? `
                    <button type="button" class="btn btn-danger btn-sm" style="padding: 3px 8px; font-size: 0.72rem;" data-hd-float-action="confirm-delete" ${isBusy ? 'disabled' : ''}>Удалить</button>
                    <button type="button" class="btn btn-secondary btn-sm" style="padding: 3px 7px; font-size: 0.72rem;" data-hd-float-action="cancel-delete">Отмена</button>
                  `
                  : `
                    <span class="${statusBadgeClass(currentTicket.status)}" style="font-size: 0.69rem; padding: 2px 7px;">
                      ${escapeHtml(friendlyClientStatusText(currentTicket.status))}
                    </span>
                    <button type="button" class="btn btn-danger btn-sm" style="padding: 3px 7px;" data-hd-float-action="ask-delete" title="Удалить обращение" ${isBusy ? 'disabled' : ''}>
                      ${iconSvg('trash', 13)}
                    </button>
                  `
              }
            </div>
          </div>
          ${renderClientConversationBodyHtml({
            ticket: currentTicket,
            replyDraft,
            replyError,
            reopenMode,
            reopenReasonDraft,
            ratingDraft,
            canNavigateToResource: Boolean(options.onNavigateToResource),
            isBusy,
            compact: true,
          })}
        `;
      } else {
        windowBodyHtml = `
          <div class="hd-float-list-wrap">
            <div style="padding: 12px 14px; border-bottom: 1px solid var(--border-subtle);">
              <button type="button" class="btn btn-primary" style="width: 100%;" data-hd-float-action="go-create">
                ${iconSvg('plus', 15)} Задать новый вопрос
              </button>
            </div>

            <div class="hd-float-list-scroll">
              ${
                isLoading && tickets.length === 0
                  ? `<div style="display:flex;justify-content:center;padding:36px;"><div class="spinner"></div></div>`
                  : tickets.length === 0
                    ? `
                      <div style="padding: 36px 20px; text-align: center;">
                        <div style="color: var(--text-muted); margin-bottom: 8px; display: flex; justify-content: center;">
                          ${iconSvg('messageSquare', 28)}
                        </div>
                        <div style="font-weight: 700; font-size: 0.9rem; color: var(--text-heading); margin-bottom: 4px;">
                          Диалогов пока нет
                        </div>
                        <div class="text-muted" style="font-size: 0.8rem;">
                          Напишите нам, если возник вопрос по серверам, БД, доменам или квотам.
                        </div>
                      </div>
                    `
                    : tickets
                        .map((t) => {
                          const publicMsgs = t.messages.filter((m) => !m.isInternal);
                          const lastMsg =
                            publicMsgs[publicMsgs.length - 1]?.body ?? t.description;
                          const needsAttention =
                            t.status === 'waiting_customer' || t.status === 'resolved';

                          return `
                            <button
                              type="button"
                              class="hd-client-conv-item"
                              data-hd-float-open-ticket="${escapeHtml(t.id)}"
                            >
                              <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; width: 100%;">
                                <span style="font-weight: 700; font-size: 0.87rem; color: var(--text-heading); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                                  ${escapeHtml(t.title)}
                                </span>
                                ${needsAttention ? '<span class="hd-attention-dot"></span>' : ''}
                              </div>
                              <div style="font-size: 0.79rem; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; width: 100%;">
                                ${escapeHtml(lastMsg)}
                              </div>
                              <div style="display: flex; justify-content: space-between; align-items: center; width: 100%; margin-top: 2px;">
                                <span class="${statusBadgeClass(t.status)}" style="font-size: 0.68rem; padding: 2px 7px;">
                                  ${escapeHtml(STATUS_META[t.status].label)}
                                </span>
                                <span style="font-size: 0.72rem; color: var(--text-muted);">
                                  ${escapeHtml(formatResourceSummary(t.resource))}
                                </span>
                              </div>
                            </button>
                          `;
                        })
                        .join('')
              }
            </div>
          </div>
        `;
      }
    }

    const badgeCount = attentionCount > 0 ? attentionCount : openCount;

    const headerInnerHtml = `
      <div style="display: flex; align-items: center; gap: 10px; min-width: 0;">
        ${
          screen !== 'list'
            ? `
              <button type="button" class="hd-float-icon-btn" data-hd-float-action="go-list" title="Назад к списку">
                ←
              </button>
            `
            : `<span class="hd-float-brand-icon">${iconSvg('messageSquare', 16)}</span>`
        }
        <div style="min-width: 0;">
          <div style="font-weight: 700; font-size: 0.92rem; color: #fff; line-height: 1.2;">
            Поддержка ByteBurners
          </div>
          <div style="font-size: 0.74rem; color: rgba(255,255,255,0.78); display: flex; align-items: center; gap: 5px;">
            <span style="width: 6px; height: 6px; border-radius: 50%; background: #34d399; display: inline-block;"></span>
            Инженеры онлайн
          </div>
        </div>
      </div>

      <button type="button" class="hd-float-icon-btn" data-hd-float-action="toggle-open" title="Свернуть чат">
        ${iconSvg('x', 17)}
      </button>
    `;

    const errorHtml = errorBanner
      ? `<div class="alert alert-danger" style="margin: 8px 12px 0; padding: 8px 12px; font-size: 0.8rem;">${escapeHtml(errorBanner)}</div>`
      : '';

    const launcherInnerHtml = `
      ${isOpen ? iconSvg('x', 20) : iconSvg('messageSquare', 19)}
      <span>${isOpen ? 'Свернуть' : 'Поддержка'}</span>
      ${
        !isOpen && badgeCount > 0
          ? `<span class="hd-float-pill ${attentionCount > 0 ? 'is-urgent' : ''}">${badgeCount}</span>`
          : ''
      }
    `;

    // Если окно виджета уже открыто в DOM — обновляем слоты на месте без пересоздания .hd-float-window
    // (чтобы анимация hd-float-pop не мигала при выборе сервиса или специалиста!)
    const existingWindow = root.querySelector<HTMLElement>('.hd-float-window');
    if (isOpen && existingWindow) {
      const headerEl = existingWindow.querySelector<HTMLElement>('.hd-float-header');
      const errSlotEl = existingWindow.querySelector<HTMLElement>('#hd-float-err-slot');
      const contentEl = existingWindow.querySelector<HTMLElement>('.hd-float-content');
      const launcherBtn = root.querySelector<HTMLElement>('.hd-float-launcher');
      const prevCreateScroll =
        contentEl?.querySelector<HTMLElement>('.hd-float-create-body')?.scrollTop ?? 0;

      if (headerEl) headerEl.innerHTML = headerInnerHtml;
      if (errSlotEl) errSlotEl.innerHTML = errorHtml;
      if (contentEl) {
        contentEl.innerHTML = windowBodyHtml;
        const nextCreateBody =
          contentEl.querySelector<HTMLElement>('.hd-float-create-body');
        if (nextCreateBody) {
          nextCreateBody.scrollTop = prevCreateScroll;
        }
      }
      if (launcherBtn) {
        launcherBtn.className = `hd-float-launcher ${isOpen ? 'is-open' : ''}`;
        launcherBtn.setAttribute('aria-expanded', 'true');
        launcherBtn.innerHTML = launcherInnerHtml;
      }
      return;
    }

    root.innerHTML = `
      ${
        isOpen
          ? `
            <section class="hd-float-window" aria-label="Чат поддержки ByteBurners">
              <header class="hd-float-header">
                ${headerInnerHtml}
              </header>
              <div id="hd-float-err-slot">${errorHtml}</div>
              <div class="hd-float-content">
                ${windowBodyHtml}
              </div>
            </section>
          `
          : ''
      }

      <button
        type="button"
        class="hd-float-launcher ${isOpen ? 'is-open' : ''}"
        data-hd-float-action="toggle-open"
        aria-expanded="${isOpen ? 'true' : 'false'}"
      >
        ${launcherInnerHtml}
      </button>
    `;
  };

  const refreshTickets = async (silent = false): Promise<void> => {
    if (!silent) {
      isLoading = true;
      render();
    }
    try {
      const loadedTickets = await gateway.listTickets(actor);
      if (!silent || resources.length <= 1 || specialists.length === 0) {
        const loadedRes = await gateway.listAvailableResources(actor);
        if (loadedRes.resources.length > 0) {
          resources = loadedRes.resources;
        }
        if (loadedRes.specialists) {
          specialists = loadedRes.specialists;
        }
      }
      const nextSig = computeTicketsSignature(loadedTickets);
      const changed = nextSig !== lastSignature;
      tickets = loadedTickets;
      lastSignature = nextSig;
      errorBanner = null;

      if (silent && !changed) {
        return;
      }

      // Точечное обновление открытого чата без потери фокуса поля ввода
      const activeInput = document.activeElement;
      const isTypingReply =
        isOpen &&
        screen === 'chat' &&
        activeInput instanceof HTMLTextAreaElement &&
        activeInput.id === 'hd-reply-textarea' &&
        root.contains(activeInput);

      if (isTypingReply) {
        const currentTicket =
          tickets.find((t) => t.id === activeTicketId) ?? null;
        const feedEl = root.querySelector<HTMLElement>('#hd-messenger-scroll');
        if (
          currentTicket &&
          feedEl &&
          !STATUS_META[currentTicket.status].isTerminal
        ) {
          feedEl.innerHTML = renderClientMessagesStreamOnlyHtml({
            ticket: currentTicket,
            replyError,
            reopenMode,
            reopenReasonDraft,
            ratingDraft,
            canNavigateToResource: Boolean(options.onNavigateToResource),
            isBusy,
            compact: true,
          });
          scrollFeedToBottom();
          return;
        }
      }

      render();
      if (isOpen && screen === 'chat' && changed) {
        scrollFeedToBottom();
      }
    } catch (err: unknown) {
      if (!silent) {
        errorBanner = normalizeUnknownError(err).message;
        render();
      }
    } finally {
      if (!silent) {
        isLoading = false;
        render();
      }
    }
  };

  const replaceTicket = (updated: SupportTicket): void => {
    const exists = tickets.some((t) => t.id === updated.id);
    tickets = exists
      ? tickets.map((t) => (t.id === updated.id ? updated : t))
      : [updated, ...tickets];
    activeTicketId = updated.id;
  };

  const onClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const jumpBtn = target.closest<HTMLElement>('[data-hd-jump-ticket]');
    if (jumpBtn) {
      const tid = jumpBtn.getAttribute('data-hd-jump-ticket');
      const jumpTicket = tickets.find((t) => t.id === tid) ?? null;
      if (jumpTicket && options.onNavigateToResource) {
        options.onNavigateToResource({
          resource: jumpTicket.resource,
          category: jumpTicket.category,
          authorUsername: jumpTicket.authorUsername,
        });
      }
      return;
    }

    const quickPickBtn = target.closest<HTMLElement>('[data-hd-float-pick-res]');
    if (quickPickBtn) {
      createResourceIdx =
        Number(quickPickBtn.getAttribute('data-hd-float-pick-res')) || 0;
      openSelectId = null;
      render();
      return;
    }

    const selectToggle = target.closest<HTMLElement>('[data-hd-select-toggle]');
    if (selectToggle) {
      const id = selectToggle.getAttribute('data-hd-select-toggle');
      openSelectId = openSelectId === id ? null : id;
      render();
      return;
    }

    const selectPick = target.closest<HTMLElement>('[data-hd-select-pick]');
    if (selectPick) {
      const pickId = selectPick.getAttribute('data-hd-select-pick');
      const val = selectPick.getAttribute('data-hd-select-val');
      openSelectId = null;
      if (val !== null) {
        if (pickId === 'float-specialist') {
          createPreferredAssignee = val;
        } else {
          createResourceIdx = Number(val) || 0;
        }
      }
      render();
      return;
    }

    const openTicketBtn = target.closest<HTMLElement>(
      '[data-hd-float-open-ticket]'
    );
    if (openTicketBtn) {
      activeTicketId = openTicketBtn.getAttribute('data-hd-float-open-ticket');
      screen = 'chat';
      replyError = null;
      reopenMode = false;
      confirmDelete = false;
      render();
      scrollFeedToBottom();
      return;
    }

    const ratingBtn = target.closest<HTMLElement>('[data-hd-set-rating]');
    if (ratingBtn) {
      ratingDraft = Number(ratingBtn.getAttribute('data-hd-set-rating')) || 5;
      render();
      return;
    }

    const clientAction = target.closest<HTMLElement>('[data-hd-action]');
    if (clientAction) {
      const act = clientAction.getAttribute('data-hd-action');
      const currentTicket =
        tickets.find((t) => t.id === activeTicketId) ?? null;

      if (act === 'start-client-reopen') {
        reopenMode = true;
        replyError = null;
        render();
        scrollFeedToBottom();
        return;
      }
      if (act === 'cancel-client-reopen') {
        reopenMode = false;
        replyError = null;
        render();
        return;
      }
      if (act === 'client-confirm-close' && currentTicket) {
        void (async (): Promise<void> => {
          isBusy = true;
          render();
          try {
            const updated = await gateway.changeStatus(actor, {
              ticketId: currentTicket.id,
              nextStatus: 'closed',
              satisfactionRating: ratingDraft,
            });
            replaceTicket(updated);
            emitSync();
          } catch (err: unknown) {
            errorBanner = normalizeUnknownError(err).message;
          } finally {
            isBusy = false;
            render();
          }
        })();
        return;
      }
    }

    const floatActEl = target.closest<HTMLElement>('[data-hd-float-action]');
    if (!floatActEl) return;
    const floatAct = floatActEl.getAttribute('data-hd-float-action');

    if (floatAct === 'toggle-open') {
      isOpen = !isOpen;
      errorBanner = null;
      if (isOpen) {
        // Если у пользователя ровно одно активное обращение — сразу открываем его диалог
        const activeOnly = tickets.filter(
          (t) => !STATUS_META[t.status].isTerminal
        );
        if (activeOnly.length === 1 && activeOnly[0]) {
          activeTicketId = activeOnly[0].id;
          screen = 'chat';
        } else {
          screen = 'list';
        }
        void refreshTickets(true);
      }
      render();
      if (isOpen && screen === 'chat') {
        scrollFeedToBottom();
      }
    } else if (floatAct === 'go-list') {
      screen = 'list';
      confirmDelete = false;
      errorBanner = null;
      render();
    } else if (floatAct === 'ask-delete') {
      confirmDelete = true;
      render();
    } else if (floatAct === 'cancel-delete') {
      confirmDelete = false;
      render();
    } else if (floatAct === 'confirm-delete') {
      const currentTicket =
        tickets.find((t) => t.id === activeTicketId) ?? null;
      if (!currentTicket) return;
      void (async (): Promise<void> => {
        isBusy = true;
        render();
        try {
          await gateway.deleteTicket(actor, currentTicket.id);
          tickets = tickets.filter((t) => t.id !== currentTicket.id);
          activeTicketId = null;
          confirmDelete = false;
          screen = 'list';
          emitSync();
        } catch (err: unknown) {
          errorBanner = normalizeUnknownError(err).message;
        } finally {
          isBusy = false;
          render();
        }
      })();
    } else if (floatAct === 'go-create') {
      screen = 'create';
      createTitle = '';
      createDesc = '';
      createPreferredAssignee = '';
      createUrgent = false;
      createErrors = [];
      errorBanner = null;
      render();
      void gateway
        .listAvailableResources(actor)
        .then((resList) => {
          if (resList.resources.length > 0) {
            resources = resList.resources;
          }
          if (resList.specialists) {
            specialists = resList.specialists;
          }
          render();
        })
        .catch(() => {
          // ignore silent resource refresh errors
        });
    }
  };

  const onInput = (event: Event): void => {
    const target = event.target;
    if (
      target instanceof HTMLTextAreaElement &&
      target.id === 'hd-reply-textarea'
    ) {
      replyDraft = target.value;
    } else if (
      target instanceof HTMLInputElement &&
      target.id === 'hd-transition-comment'
    ) {
      reopenReasonDraft = target.value;
    } else if (
      target instanceof HTMLInputElement &&
      target.id === 'hd-float-title'
    ) {
      createTitle = target.value;
    } else if (
      target instanceof HTMLTextAreaElement &&
      target.id === 'hd-float-desc'
    ) {
      createDesc = target.value;
    } else if (
      target instanceof HTMLInputElement &&
      target.id === 'hd-float-quota'
    ) {
      createQuotaDelta = target.value;
    } else if (
      target instanceof HTMLInputElement &&
      target.id === 'hd-float-urgent'
    ) {
      createUrgent = target.checked;
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    const target = event.target;
    // Отправка сообщения в чате по Enter (без Shift)
    if (
      target instanceof HTMLTextAreaElement &&
      target.id === 'hd-reply-textarea' &&
      event.key === 'Enter' &&
      !event.shiftKey
    ) {
      event.preventDefault();
      const form = root.querySelector<HTMLFormElement>('#hd-reply-form');
      form?.requestSubmit();
    }
  };

  const onSubmit = (event: SubmitEvent): void => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    event.preventDefault();

    if (form.id === 'hd-float-create-form') {
      const baseRes =
        resources[createResourceIdx] ??
        resources[0] ?? {
          kind: 'general' as const,
          id: 'general' as const,
          name: 'Общий вопрос по панели ByteBurners',
        };
      const effectiveRes: HostingResourceRef =
        baseRes.kind === 'quota'
          ? { ...baseRes, requestedDelta: createQuotaDelta.trim() }
          : baseRes;
      const category = inferCategoryFromResource(effectiveRes.kind);
      const priority =
        effectiveRes.kind !== 'quota' && createUrgent ? 'high' : 'normal';

      void (async (): Promise<void> => {
        isBusy = true;
        createErrors = [];
        errorBanner = null;
        render();
        try {
          const created = await gateway.createTicket(actor, {
            title: createTitle,
            description: createDesc,
            category,
            priority,
            resource: effectiveRes,
            tagsRaw: '',
            preferredAssignee: createPreferredAssignee || null,
          });
          tickets = [created, ...tickets];
          activeTicketId = created.id;
          screen = 'chat';
          emitSync();
        } catch (err: unknown) {
          const norm = normalizeUnknownError(err);
          if (norm.fieldErrors.length > 0) {
            createErrors = norm.fieldErrors;
          } else {
            errorBanner = norm.message;
          }
        } finally {
          isBusy = false;
          render();
          scrollFeedToBottom();
        }
      })();
      return;
    }

    const currentTicket =
      tickets.find((t) => t.id === activeTicketId) ?? null;
    if (!currentTicket) return;

    if (form.id === 'hd-reply-form') {
      void (async (): Promise<void> => {
        isBusy = true;
        replyError = null;
        render();
        try {
          const updated = await gateway.addMessage(actor, {
            ticketId: currentTicket.id,
            body: replyDraft,
            isInternal: false,
          });
          replaceTicket(updated);
          replyDraft = '';
          emitSync();
        } catch (err: unknown) {
          replyError = normalizeUnknownError(err).message;
        } finally {
          isBusy = false;
          render();
          scrollFeedToBottom();
        }
      })();
      return;
    }

    if (form.id === 'hd-client-reopen-form') {
      void (async (): Promise<void> => {
        isBusy = true;
        replyError = null;
        render();
        try {
          const updated = await gateway.changeStatus(actor, {
            ticketId: currentTicket.id,
            nextStatus: 'in_progress',
            comment: reopenReasonDraft,
          });
          replaceTicket(updated);
          reopenMode = false;
          reopenReasonDraft = '';
          emitSync();
        } catch (err: unknown) {
          replyError = normalizeUnknownError(err).message;
        } finally {
          isBusy = false;
          render();
          scrollFeedToBottom();
        }
      })();
    }
  };

  const onExternalSync = (): void => {
    void refreshTickets(true);
  };

  const onVisibilityOrFocus = (): void => {
    if (document.visibilityState === 'visible' && !isBusy) {
      void refreshTickets(true);
    }
  };

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onInput);
  root.addEventListener('keydown', onKeyDown);
  root.addEventListener('submit', onSubmit);
  window.addEventListener(HELPDESK_SYNC_EVENT, onExternalSync);
  window.addEventListener('focus', onVisibilityOrFocus);
  document.addEventListener('visibilitychange', onVisibilityOrFocus);

  // Живая синхронизация сообщений и статусов каждые 2 секунды (даже во время набора текста!)
  const pollId = window.setInterval(() => {
    if (
      document.visibilityState === 'visible' &&
      !isBusy &&
      screen !== 'create' &&
      !confirmDelete &&
      openSelectId === null
    ) {
      void refreshTickets(true);
    }
  }, 2_000);

  void refreshTickets(false);

  return {
    destroy(): void {
      window.clearInterval(pollId);
      window.removeEventListener(HELPDESK_SYNC_EVENT, onExternalSync);
      window.removeEventListener('focus', onVisibilityOrFocus);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      root.removeEventListener('click', onClick);
      root.removeEventListener('input', onInput);
      root.removeEventListener('change', onInput);
      root.removeEventListener('keydown', onKeyDown);
      root.removeEventListener('submit', onSubmit);
      root.remove();
    },
    setUsername(nextUsername: string): void {
      if (nextUsername && nextUsername !== actor.username) {
        actor = {
          username: nextUsername,
          displayName: nextUsername,
          role: 'student',
        };
        void refreshTickets(false);
      }
    },
  };
}
