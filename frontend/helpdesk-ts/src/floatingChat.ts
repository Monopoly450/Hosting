import { computeLiveChatsSignature } from './domain/realtime.ts';
import { pickLeastLoadedSpecialist } from './domain/routing.ts';
import { normalizeUnknownError } from './services/errors.ts';
import { HostingApiHelpDeskGateway } from './services/hostingApiGateway.ts';
import type {
  HelpDeskActor,
  HelpDeskGateway,
  LiveChatMessage,
  LiveChatThread,
  ResourceNavigationTarget,
  SupportSpecialist,
} from './types/helpdesk.ts';
import {
  escapeHtml,
  formatDayLabelRu,
  formatTimeShortRu,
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

function readLastSeenMsgId(username: string): string {
  try {
    return window.localStorage.getItem(`bb_hd_live_seen_${username}`) ?? '';
  } catch {
    return '';
  }
}

function writeLastSeenMsgId(username: string, msgId: string): void {
  try {
    window.localStorage.setItem(`bb_hd_live_seen_${username}`, msgId);
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Формирует HTML ленты сообщений прямого онлайн-чата.
 * Анимация `.hd-bubble-enter` навешивается только на новые сообщения, которых ещё нет в `seenMsgIds`.
 */
function renderLiveChatStreamHtml(options: {
  readonly thread: LiveChatThread | null;
  readonly seenMsgIds: Set<string>;
  readonly preferredAssignee: string;
  readonly specialists: readonly SupportSpecialist[];
}): string {
  const { thread, seenMsgIds, preferredAssignee, specialists } = options;
  const messages: readonly LiveChatMessage[] = thread?.messages ?? [];

  const targetSpecName =
    thread?.assigneeUsername ||
    preferredAssignee ||
    pickLeastLoadedSpecialist(specialists)?.username ||
    null;

  if (messages.length === 0) {
    return `
      <div class="hd-chat-column hd-chat-column--compact">
        <div class="hd-bubble-row hd-bubble-row--incoming hd-bubble-enter">
          <div class="hd-avatar-slot">
            <div class="hd-support-badge-avatar">BB</div>
          </div>
          <div class="hd-bubble hd-bubble--incoming">
            <div class="hd-bubble-author">Поддержка ByteBurners</div>
            <div class="hd-bubble-content">
              <span class="hd-bubble-text">Здравствуйте! Напишите ваш вопрос — ${
                targetSpecName
                  ? `специалист ${escapeHtml(targetSpecName)}`
                  : 'свободный специалист'
              } ответит вам прямо в этом чате.</span>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  let lastDay = '';
  const chunks: string[] = [];

  messages.forEach((msg, idx) => {
    const dayLabel = formatDayLabelRu(msg.createdAt);
    if (dayLabel && dayLabel !== lastDay) {
      lastDay = dayLabel;
      chunks.push(
        `<div class="hd-day-divider"><span>${escapeHtml(dayLabel)}</span></div>`
      );
    }

    const isSupport = msg.authorRole === 'admin';
    const prev = idx > 0 ? messages[idx - 1] : undefined;
    const next = idx < messages.length - 1 ? messages[idx + 1] : undefined;

    const samePrevSender =
      prev !== undefined &&
      (prev.authorRole === 'admin') === isSupport &&
      prev.authorUsername === msg.authorUsername &&
      formatDayLabelRu(prev.createdAt) === dayLabel;
    const sameNextSender =
      next !== undefined &&
      (next.authorRole === 'admin') === isSupport &&
      next.authorUsername === msg.authorUsername &&
      formatDayLabelRu(next.createdAt) === dayLabel;

    const isNewBubble = !seenMsgIds.has(msg.id);
    seenMsgIds.add(msg.id);
    const enterCls = isNewBubble ? 'hd-bubble-enter' : '';
    const timeShort = formatTimeShortRu(msg.createdAt);

    if (isSupport) {
      chunks.push(`
        <div class="hd-bubble-row hd-bubble-row--incoming ${samePrevSender ? 'is-grouped' : ''} ${enterCls}">
          <div class="hd-avatar-slot">
            ${!sameNextSender ? '<div class="hd-support-badge-avatar">BB</div>' : ''}
          </div>
          <div class="hd-bubble hd-bubble--incoming">
            ${
              !samePrevSender
                ? `<div class="hd-bubble-author">${escapeHtml(msg.authorUsername)} · Поддержка</div>`
                : ''
            }
            <div class="hd-bubble-content">
              <span class="hd-bubble-text">${escapeHtml(msg.body)}</span>
              <span class="hd-inline-time">${escapeHtml(timeShort)}</span>
            </div>
          </div>
        </div>
      `);
    } else {
      chunks.push(`
        <div class="hd-bubble-row hd-bubble-row--outgoing ${samePrevSender ? 'is-grouped' : ''} ${enterCls}">
          <div class="hd-bubble hd-bubble--outgoing">
            <div class="hd-bubble-content">
              <span class="hd-bubble-text">${escapeHtml(msg.body)}</span>
              <span class="hd-inline-time hd-inline-time--outgoing">${escapeHtml(timeShort)}</span>
            </div>
          </div>
        </div>
      `);
    }
  });

  const presenceHtml = thread?.awaitingSupport
    ? `
      <div class="hd-presence-note">
        <span class="hd-live-pulse"></span>
        <span>${
          thread.assigneeUsername
            ? `Сообщение у специалиста <strong>${escapeHtml(thread.assigneeUsername)}</strong> — ответит в реальном времени`
            : 'Сообщение передано свободному специалисту поддержки'
        }</span>
      </div>
    `
    : '';

  return `
    <div class="hd-chat-column hd-chat-column--compact">
      ${chunks.join('')}
      ${presenceHtml}
    </div>
  `;
}

/**
 * Всплывающий виджет прямого онлайн-чата техподдержки на чистом TypeScript
 * для пользователей хостинга (`student`) — без списка заявок и лишних форм.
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
  let isClosing = false;
  let thread: LiveChatThread | null = null;
  let specialists: readonly SupportSpecialist[] = [];
  let preferredAssignee = '';
  let messageDraft = '';
  let sendError: string | null = null;
  let errorBanner: string | null = null;
  let confirmClear = false;
  let isLoading = false;
  let hasHydrated = false;
  let isSending = false;
  let lastSignature = '';
  let lastSeenMsgId = readLastSeenMsgId(actor.username);
  const seenMsgIds = new Set<string>();

  const markThreadAsReadIfOpen = (current: LiveChatThread | null): void => {
    if (!isOpen || !current || current.messages.length === 0) return;
    const latest = current.messages[current.messages.length - 1];
    if (latest && latest.id !== lastSeenMsgId) {
      lastSeenMsgId = latest.id;
      writeLastSeenMsgId(actor.username, latest.id);
    }
  };

  const countUnreadSupportMessages = (
    current: LiveChatThread | null
  ): number => {
    if (!current || current.messages.length === 0) return 0;
    if (!lastSeenMsgId) {
      return current.messages.filter((m) => m.authorRole === 'admin').length;
    }
    const seenIndex = current.messages.findIndex((m) => m.id === lastSeenMsgId);
    if (seenIndex === -1) {
      return current.messages.filter((m) => m.authorRole === 'admin').length;
    }
    let unread = 0;
    for (let i = seenIndex + 1; i < current.messages.length; i += 1) {
      if (current.messages[i]?.authorRole === 'admin') {
        unread += 1;
      }
    }
    return unread;
  };

  const scrollFeedToBottom = (): void => {
    requestAnimationFrame(() => {
      const feed = root.querySelector<HTMLElement>('#hd-float-chat-scroll');
      if (feed) {
        feed.scrollTop = feed.scrollHeight;
      }
    });
  };

  const focusChatInput = (): void => {
    requestAnimationFrame(() => {
      const input =
        root.querySelector<HTMLTextAreaElement>('#hd-float-chat-input');
      input?.focus({ preventScroll: true });
    });
  };

  const emitSync = (): void => {
    window.dispatchEvent(new CustomEvent(HELPDESK_SYNC_EVENT));
  };

  const renderHeaderInnerHtml = (): string => {
    const activeAssignee =
      thread?.assigneeUsername || preferredAssignee || null;
    const subtitle = activeAssignee
      ? `Специалист: ${activeAssignee}`
      : 'Специалисты онлайн';

    return `
      <div style="display: flex; align-items: center; gap: 10px; min-width: 0;">
        <span class="hd-float-brand-icon">${iconSvg('messageSquare', 16)}</span>
        <div style="min-width: 0;">
          <div style="font-weight: 700; font-size: 0.93rem; color: #fff; line-height: 1.2;">
            Онлайн-чат поддержки
          </div>
          <div style="font-size: 0.74rem; color: rgba(255,255,255,0.82); display: flex; align-items: center; gap: 6px; margin-top: 2px;">
            <span class="hd-header-online-dot"></span>
            <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(subtitle)}</span>
          </div>
        </div>
      </div>

      <div style="display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0;">
        ${
          thread && thread.messages.length > 0
            ? confirmClear
              ? `
                <button
                  type="button"
                  class="btn btn-danger btn-sm"
                  style="padding: 3px 8px; font-size: 0.72rem;"
                  data-hd-float-action="confirm-clear"
                  ${isSending ? 'disabled' : ''}
                >
                  Очистить
                </button>
                <button
                  type="button"
                  class="hd-float-icon-btn"
                  style="width: 26px; height: 26px; font-size: 0.72rem;"
                  data-hd-float-action="cancel-clear"
                  title="Отмена"
                >
                  ${iconSvg('x', 13)}
                </button>
              `
              : `
                <button
                  type="button"
                  class="hd-float-icon-btn"
                  data-hd-float-action="ask-clear"
                  title="Очистить историю чата"
                  ${isSending ? 'disabled' : ''}
                >
                  ${iconSvg('trash', 14)}
                </button>
              `
            : ''
        }
        <button
          type="button"
          class="hd-float-icon-btn"
          data-hd-float-action="toggle-open"
          title="Свернуть чат"
        >
          ${iconSvg('x', 17)}
        </button>
      </div>
    `;
  };

  const renderSpecialistStripHtml = (): string => {
    if (specialists.length === 0) return '';
    const activePick = preferredAssignee || thread?.assigneeUsername || '';
    const isAuto = preferredAssignee === '' && !thread?.assigneeUsername;

    return `
      <div class="hd-float-spec-strip" role="group" aria-label="Выбор специалиста чата">
        <span class="hd-float-spec-strip__label">Кому:</span>
        <div class="hd-float-spec-strip__pills">
          <button
            type="button"
            class="hd-float-spec-pill ${isAuto ? 'is-active' : ''}"
            data-hd-float-spec=""
            title="Автоматически направить наименее загруженному специалисту"
          >
            Авто
          </button>
          ${specialists
            .map((sp) => {
              const selected = !isAuto && activePick === sp.username;
              return `
                <button
                  type="button"
                  class="hd-float-spec-pill ${selected ? 'is-active' : ''}"
                  data-hd-float-spec="${escapeHtml(sp.username)}"
                  title="${escapeHtml(`${sp.username} — ${sp.roleLabel}`)}"
                >
                  ${escapeHtml(sp.username)}
                </button>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  };

  const renderWindowBodyHtml = (): string => {
    if (isLoading && !hasHydrated) {
      return `
        <div style="display: flex; align-items: center; justify-content: center; flex: 1;">
          <div class="spinner"></div>
        </div>
      `;
    }

    return `
      ${renderSpecialistStripHtml()}

      <div class="hd-messenger-feed hd-messenger-feed--compact" id="hd-float-chat-scroll">
        ${renderLiveChatStreamHtml({
          thread,
          seenMsgIds,
          preferredAssignee,
          specialists,
        })}
      </div>

      <form class="hd-composer-bar hd-composer-bar--compact" id="hd-float-chat-form">
        <div class="hd-composer-wrap hd-composer-wrap--compact">
          ${
            sendError
              ? `<div class="hd-field-error" style="padding: 0 4px 5px;">${escapeHtml(sendError)}</div>`
              : ''
          }
          <div class="hd-composer-inner">
            <textarea
              id="hd-float-chat-input"
              rows="1"
              class="hd-composer-input"
              placeholder="Напишите сообщение... (Enter — отправить)"
            >${escapeHtml(messageDraft)}</textarea>
            <button
              type="submit"
              class="hd-composer-send"
              title="Отправить (Enter)"
              ${isSending ? 'disabled' : ''}
            >
              ${
                isSending
                  ? '<span class="spinner" style="border-top-color:#fff;"></span>'
                  : iconSvg('send', 15)
              }
            </button>
          </div>
        </div>
      </form>
    `;
  };

  const render = (): void => {
    markThreadAsReadIfOpen(thread);
    const unreadCount = isOpen ? 0 : countUnreadSupportMessages(thread);

    const headerInnerHtml = renderHeaderInnerHtml();
    const errorHtml = errorBanner
      ? `<div class="alert alert-danger" style="margin: 8px 12px 0; padding: 8px 12px; font-size: 0.8rem;">${escapeHtml(errorBanner)}</div>`
      : '';

    const launcherInnerHtml = `
      ${isOpen ? iconSvg('x', 20) : iconSvg('messageSquare', 19)}
      <span>${isOpen ? 'Свернуть' : 'Онлайн-чат'}</span>
      ${
        !isOpen && unreadCount > 0
          ? `<span class="hd-float-pill is-urgent">${unreadCount}</span>`
          : ''
      }
    `;

    // Если окно уже открыто и не сворачивается — обновляем слоты без пересоздания .hd-float-window
    const existingWindow = root.querySelector<HTMLElement>('.hd-float-window');
    if (isOpen && !isClosing && existingWindow) {
      const headerEl =
        existingWindow.querySelector<HTMLElement>('.hd-float-header');
      const errSlotEl =
        existingWindow.querySelector<HTMLElement>('#hd-float-err-slot');
      const contentEl =
        existingWindow.querySelector<HTMLElement>('.hd-float-content');
      const launcherBtn = root.querySelector<HTMLElement>('.hd-float-launcher');

      if (headerEl) headerEl.innerHTML = headerInnerHtml;
      if (errSlotEl) errSlotEl.innerHTML = errorHtml;
      if (contentEl) contentEl.innerHTML = renderWindowBodyHtml();
      if (launcherBtn) {
        launcherBtn.className = 'hd-float-launcher is-open';
        launcherBtn.setAttribute('aria-expanded', 'true');
        launcherBtn.innerHTML = launcherInnerHtml;
      }
      return;
    }

    root.innerHTML = `
      ${
        isOpen
          ? `
            <section class="hd-float-window ${isClosing ? 'is-closing' : ''}" aria-label="Онлайн-чат поддержки ByteBurners">
              <header class="hd-float-header">
                ${headerInnerHtml}
              </header>
              <div id="hd-float-err-slot">${errorHtml}</div>
              <div class="hd-float-content">
                ${renderWindowBodyHtml()}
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

  const refreshChat = async (silent = false): Promise<void> => {
    if (!silent && !hasHydrated) {
      isLoading = true;
      render();
    }
    try {
      const threads = await gateway.listLiveChats(actor);
      if (!silent || specialists.length === 0) {
        const resInfo = await gateway.listAvailableResources(actor);
        if (resInfo.specialists) {
          specialists = resInfo.specialists;
        }
      }

      const nextThread = threads[0] ?? null;
      if (!hasHydrated && nextThread) {
        for (const m of nextThread.messages) {
          seenMsgIds.add(m.id);
        }
      }

      const nextSig = computeLiveChatsSignature(threads);
      const changed = nextSig !== lastSignature || !hasHydrated;
      thread = nextThread;
      lastSignature = nextSig;
      hasHydrated = true;
      errorBanner = null;

      if (silent && !changed) {
        return;
      }

      markThreadAsReadIfOpen(thread);

      // Если пользователь печатает сообщение, обновляем только ленту и шапку без сброса фокуса!
      const activeEl = document.activeElement;
      const isTyping =
        isOpen &&
        activeEl instanceof HTMLTextAreaElement &&
        activeEl.id === 'hd-float-chat-input' &&
        root.contains(activeEl);

      if (isTyping) {
        const feedEl = root.querySelector<HTMLElement>('#hd-float-chat-scroll');
        const headerEl = root.querySelector<HTMLElement>('.hd-float-header');
        if (headerEl && !confirmClear) {
          headerEl.innerHTML = renderHeaderInnerHtml();
        }
        if (feedEl) {
          feedEl.innerHTML = renderLiveChatStreamHtml({
            thread,
            seenMsgIds,
            preferredAssignee,
            specialists,
          });
          scrollFeedToBottom();
          return;
        }
      }

      render();
      if (isOpen && changed) {
        scrollFeedToBottom();
      }
    } catch (err: unknown) {
      if (!silent) {
        errorBanner = normalizeUnknownError(err).message;
        render();
      }
    } finally {
      if (!silent && isLoading) {
        isLoading = false;
        render();
      }
    }
  };

  const toggleOpen = (): void => {
    if (isOpen) {
      // Плавная анимация закрытия всплывающего окна
      const winEl = root.querySelector<HTMLElement>('.hd-float-window');
      if (winEl && !isClosing) {
        isClosing = true;
        winEl.classList.add('is-closing');
        window.setTimeout(() => {
          isOpen = false;
          isClosing = false;
          confirmClear = false;
          render();
        }, 150);
        return;
      }
      isOpen = false;
      isClosing = false;
      confirmClear = false;
      render();
      return;
    }

    isOpen = true;
    isClosing = false;
    errorBanner = null;
    sendError = null;
    confirmClear = false;
    render();
    scrollFeedToBottom();
    focusChatInput();
    void refreshChat(true);
  };

  const onClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const specBtn = target.closest<HTMLElement>('[data-hd-float-spec]');
    if (specBtn) {
      const picked = specBtn.getAttribute('data-hd-float-spec') ?? '';
      preferredAssignee = picked;
      const savedDraft = messageDraft;
      render();
      const input =
        root.querySelector<HTMLTextAreaElement>('#hd-float-chat-input');
      if (input) {
        input.value = savedDraft;
        input.focus({ preventScroll: true });
      }
      scrollFeedToBottom();
      return;
    }

    const actBtn = target.closest<HTMLElement>('[data-hd-float-action]');
    if (!actBtn) return;
    const act = actBtn.getAttribute('data-hd-float-action');

    if (act === 'toggle-open') {
      toggleOpen();
    } else if (act === 'ask-clear') {
      confirmClear = true;
      const headerEl = root.querySelector<HTMLElement>('.hd-float-header');
      if (headerEl) {
        headerEl.innerHTML = renderHeaderInnerHtml();
      } else {
        render();
      }
    } else if (act === 'cancel-clear') {
      confirmClear = false;
      const headerEl = root.querySelector<HTMLElement>('.hd-float-header');
      if (headerEl) {
        headerEl.innerHTML = renderHeaderInnerHtml();
      } else {
        render();
      }
    } else if (act === 'confirm-clear' && thread) {
      const deletingId = thread.id;
      void (async (): Promise<void> => {
        isSending = true;
        render();
        try {
          await gateway.deleteLiveChat(actor, deletingId);
          thread = null;
          lastSignature = '';
          seenMsgIds.clear();
          confirmClear = false;
          emitSync();
        } catch (err: unknown) {
          errorBanner = normalizeUnknownError(err).message;
        } finally {
          isSending = false;
          render();
          focusChatInput();
        }
      })();
    }
  };

  const onInput = (event: Event): void => {
    const target = event.target;
    if (
      target instanceof HTMLTextAreaElement &&
      target.id === 'hd-float-chat-input'
    ) {
      messageDraft = target.value;
      if (sendError) {
        sendError = null;
      }
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && isOpen) {
      if (confirmClear) {
        confirmClear = false;
        render();
      } else {
        toggleOpen();
      }
      return;
    }

    const target = event.target;
    if (
      target instanceof HTMLTextAreaElement &&
      target.id === 'hd-float-chat-input' &&
      event.key === 'Enter' &&
      !event.shiftKey
    ) {
      event.preventDefault();
      const form = root.querySelector<HTMLFormElement>('#hd-float-chat-form');
      form?.requestSubmit();
    }
  };

  const onSubmit = (event: SubmitEvent): void => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || form.id !== 'hd-float-chat-form') {
      return;
    }
    event.preventDefault();

    const trimmed = messageDraft.trim();
    if (!trimmed) {
      sendError = 'Введите текст сообщения.';
      render();
      focusChatInput();
      return;
    }

    void (async (): Promise<void> => {
      isSending = true;
      sendError = null;
      errorBanner = null;
      render();
      try {
        const updated = await gateway.sendLiveChatMessage(actor, {
          body: trimmed,
          preferredAssignee: preferredAssignee || null,
        });
        thread = updated;
        lastSignature = computeLiveChatsSignature([updated]);
        messageDraft = '';
        markThreadAsReadIfOpen(updated);
        emitSync();
      } catch (err: unknown) {
        sendError = normalizeUnknownError(err).message;
      } finally {
        isSending = false;
        render();
        scrollFeedToBottom();
        focusChatInput();
      }
    })();
  };

  const onExternalSync = (): void => {
    if (!isSending) {
      void refreshChat(true);
    }
  };

  const onVisibilityOrFocus = (): void => {
    if (document.visibilityState === 'visible' && !isSending) {
      void refreshChat(true);
    }
  };

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('keydown', onKeyDown);
  root.addEventListener('submit', onSubmit);
  window.addEventListener(HELPDESK_SYNC_EVENT, onExternalSync);
  window.addEventListener('focus', onVisibilityOrFocus);
  document.addEventListener('visibilitychange', onVisibilityOrFocus);

  const pollId = window.setInterval(() => {
    if (document.visibilityState === 'visible' && !isSending && !confirmClear) {
      void refreshChat(true);
    }
  }, 2_000);

  void refreshChat(false);

  return {
    destroy(): void {
      window.clearInterval(pollId);
      window.removeEventListener(HELPDESK_SYNC_EVENT, onExternalSync);
      window.removeEventListener('focus', onVisibilityOrFocus);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      root.removeEventListener('click', onClick);
      root.removeEventListener('input', onInput);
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
        thread = null;
        lastSignature = '';
        hasHydrated = false;
        seenMsgIds.clear();
        lastSeenMsgId = readLastSeenMsgId(actor.username);
        void refreshChat(false);
      }
    },
  };
}
