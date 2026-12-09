import type {
  HelpDeskActor,
  LiveChatThread,
  SupportSpecialist,
} from '../types/helpdesk.ts';
import { renderCustomSelectHtml, type SelectOptionItem } from './customSelect.ts';
import {
  escapeHtml,
  formatDayLabelRu,
  formatSpecialistLoadSublabel,
  formatTimeShortRu,
  initialsFromUsername,
  renderCountBadgeHtml,
} from './dom.ts';
import { iconSvg } from './icons.ts';

export type AdminChatScope = 'all' | 'awaiting' | 'mine';

export function filterLiveChatThreads(
  threads: readonly LiveChatThread[],
  scope: AdminChatScope,
  searchQuery: string,
  actorUsername: string
): readonly LiveChatThread[] {
  const q = searchQuery.trim().toLowerCase();
  return threads.filter((th) => {
    if (scope === 'awaiting' && !th.awaitingSupport) return false;
    if (scope === 'mine' && th.assigneeUsername !== actorUsername) return false;
    if (!q) return true;
    if (th.studentUsername.toLowerCase().includes(q)) return true;
    if ((th.assigneeUsername ?? '').toLowerCase().includes(q)) return true;
    return th.messages.some((m) => m.body.toLowerCase().includes(q));
  });
}

export function renderAdminLiveChatThreadListHtml(options: {
  readonly threads: readonly LiveChatThread[];
  readonly selectedThreadId: string | null;
  readonly actorUsername: string;
  readonly isLoading: boolean;
  readonly totalCount: number;
}): string {
  const { threads, selectedThreadId, actorUsername, isLoading, totalCount } =
    options;

  if (isLoading && totalCount === 0) {
    return `<div style="display:flex;justify-content:center;padding:42px;"><div class="spinner spinner-lg"></div></div>`;
  }

  if (threads.length === 0) {
    return `
      <div style="padding: 40px 20px; text-align: center;">
        <div style="color: var(--text-muted); margin-bottom: 10px; display: flex; justify-content: center;">
          ${iconSvg('messageSquare', 30)}
        </div>
        <div style="font-weight: 700; font-size: 0.9rem; color: var(--text-heading); margin-bottom: 4px;">
          ${totalCount === 0 ? 'Диалогов пока нет' : 'Ничего не найдено'}
        </div>
        <div class="text-muted" style="font-size: 0.8rem; line-height: 1.45;">
          ${
            totalCount === 0
              ? 'Сообщения из всплывающего чата пользователей появятся здесь автоматически.'
              : 'Попробуйте переключить фильтр или очистить строку поиска.'
          }
        </div>
      </div>
    `;
  }

  return threads
    .map((th) => {
      const isSelected = th.id === selectedThreadId;
      const lastMsg = th.messages[th.messages.length - 1];
      const prefix = lastMsg
        ? lastMsg.authorRole === 'admin'
          ? lastMsg.authorUsername === actorUsername
            ? 'Вы: '
            : `${lastMsg.authorUsername}: `
          : 'Клиент: '
        : '';
      const preview = lastMsg ? `${prefix}${lastMsg.body}` : 'Новый диалог';
      const timeLabel = formatTimeShortRu(
        lastMsg ? lastMsg.createdAt : th.updatedAt
      );
      const monogram = initialsFromUsername(th.studentUsername);

      return `
        <button
          type="button"
          class="hd-admin-chat-item ${isSelected ? 'is-active' : ''} ${th.awaitingSupport ? 'is-awaiting' : ''}"
          data-hd-select-chat="${escapeHtml(th.id)}"
        >
          <div class="hd-admin-chat-avatar ${th.awaitingSupport ? 'is-awaiting' : ''}">
            <span>${escapeHtml(monogram)}</span>
            ${th.awaitingSupport ? '<span class="hd-admin-chat-avatar__dot"></span>' : ''}
          </div>

          <div class="hd-admin-chat-item__body">
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
              <span style="font-weight: 700; font-size: 0.91rem; color: var(--text-heading); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                ${escapeHtml(th.studentUsername)}
              </span>
              <span style="font-family: var(--font-mono); font-size: 0.72rem; color: var(--text-muted); flex-shrink: 0;">
                ${escapeHtml(timeLabel)}
              </span>
            </div>

            <div style="font-size: 0.81rem; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 2px;">
              ${escapeHtml(preview)}
            </div>

            <div style="display: flex; align-items: center; gap: 6px; margin-top: 6px; flex-wrap: wrap;">
              ${
                th.awaitingSupport
                  ? `<span class="hd-meta-pill is-compact"><span class="hd-dot hd-dot--accent"></span><span>Ждёт ответа</span></span>`
                  : `<span class="hd-meta-pill is-compact"><span class="hd-dot hd-dot--success"></span><span>Отвечено</span></span>`
              }
              <span style="font-size: 0.72rem; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                ${
                  th.assigneeUsername
                    ? `Спец: ${escapeHtml(th.assigneeUsername)}`
                    : 'Свободный диалог'
                }
              </span>
            </div>
          </div>
        </button>
      `;
    })
    .join('');
}

export function renderAdminLiveChatHeaderHtml(options: {
  readonly thread: LiveChatThread;
  readonly actor: HelpDeskActor;
  readonly specialists: readonly SupportSpecialist[];
  readonly openSelectId: string | null;
  readonly canNavigateToUser: boolean;
  readonly isConfirmingDelete: boolean;
  readonly isBusy: boolean;
}): string {
  const {
    thread,
    actor,
    specialists,
    openSelectId,
    canNavigateToUser,
    isConfirmingDelete,
    isBusy,
  } = options;

  const monogram = initialsFromUsername(thread.studentUsername);
  const specialistOptions: readonly SelectOptionItem[] = [
    {
      value: '',
      label: 'Общая очередь (без закрепления)',
    },
    ...specialists.map((sp) => ({
      value: sp.username,
      label: `${sp.username} (${sp.roleLabel})`,
      sublabel: formatSpecialistLoadSublabel(sp.activeTicketsCount),
    })),
  ];

  return `
    <div style="display: flex; align-items: center; gap: 12px; min-width: 0; flex: 1;">
      <div class="hd-admin-chat-avatar is-lg ${thread.awaitingSupport ? 'is-awaiting' : ''}">
        <span>${escapeHtml(monogram)}</span>
      </div>
      <div style="min-width: 0;">
        <div style="display: flex; align-items: center; gap: 9px; flex-wrap: wrap;">
          <h3 style="margin: 0; font-size: 1.04rem; font-weight: 800; color: var(--text-heading);">
            ${escapeHtml(thread.studentUsername)}
          </h3>
          ${
            thread.awaitingSupport
              ? `<span class="hd-meta-pill"><span class="hd-dot hd-dot--accent"></span><span>Ждёт вашего ответа</span></span>`
              : `<span class="hd-meta-pill"><span class="hd-dot hd-dot--success"></span><span>Ответ отправлен</span></span>`
          }
          ${
            canNavigateToUser
              ? `
                <button
                  type="button"
                  class="hd-meta-pill is-interactive"
                  data-hd-jump-user="${escapeHtml(thread.studentUsername)}"
                  title="Открыть пользователя ${escapeHtml(thread.studentUsername)} во вкладке «Пользователи»"
                >
                  ${iconSvg('user', 15)}
                  <span>Профиль и квоты</span>
                  ${iconSvg('externalLink', 14, 'opacity:0.85;')}
                </button>
              `
              : ''
          }
        </div>
        <div style="font-size: 0.78rem; color: var(--text-muted); margin-top: 3px;">
          ${
            thread.messages.length > 0
              ? `Сообщений в диалоге: <strong style="color: var(--text-secondary);">${thread.messages.length}</strong> · `
              : ''
          }Прямая синхронизация каждые 2 с
        </div>
      </div>
    </div>

    <div class="hd-header-actions">
      ${
        thread.assigneeUsername !== actor.username
          ? `
            <button
              type="button"
              class="hd-action-btn"
              style="height: 38px;"
              data-hd-chat-action="take-chat"
              ${isBusy ? 'disabled' : ''}
            >
              ${iconSvg('user', 15)}
              <span>Взять себе</span>
            </button>
          `
          : ''
      }

      <div style="width: 240px; max-width: 100%;">
        ${renderCustomSelectHtml({
          id: 'chat-assign-specialist',
          value: thread.assigneeUsername ?? '',
          items: specialistOptions,
          openSelectId,
          compact: true,
          placeholder: 'Назначить специалиста...',
        })}
      </div>

      ${
        isConfirmingDelete
          ? `
            <button
              type="button"
              class="hd-action-btn is-danger-confirm"
              style="height: 38px;"
              data-hd-chat-action="confirm-delete-chat"
              ${isBusy ? 'disabled' : ''}
            >
              ${iconSvg('trash', 15)}
              <span>Да, удалить</span>
            </button>
            <button
              type="button"
              class="hd-action-btn"
              style="height: 38px;"
              data-hd-chat-action="cancel-delete-chat"
              ${isBusy ? 'disabled' : ''}
            >
              ${iconSvg('x', 15)}
              <span>Отмена</span>
            </button>
          `
          : `
            <button
              type="button"
              class="hd-action-btn is-danger-hover"
              style="height: 38px; width: 38px; padding: 0;"
              data-hd-chat-action="ask-delete-chat"
              title="Удалить историю этого чата"
              ${isBusy ? 'disabled' : ''}
            >
              ${iconSvg('trash', 16)}
            </button>
          `
      }
    </div>
  `;
}

export function renderAdminLiveChatStreamHtml(options: {
  readonly thread: LiveChatThread;
  readonly actorUsername: string;
  readonly seenMsgIds: Set<string>;
}): string {
  const { thread, actorUsername, seenMsgIds } = options;
  const messages = thread.messages;

  if (messages.length === 0) {
    return `
      <div class="hd-chat-column">
        <div class="text-muted" style="text-align: center; padding: 36px 16px; font-size: 0.86rem;">
          Сообщений в этом диалоге пока нет.
        </div>
      </div>
    `;
  }

  let lastDay = '';
  const chunks: string[] = [];
  const studentInitials = initialsFromUsername(thread.studentUsername);

  messages.forEach((msg, idx) => {
    const dayLabel = formatDayLabelRu(msg.createdAt);
    if (dayLabel && dayLabel !== lastDay) {
      lastDay = dayLabel;
      chunks.push(
        `<div class="hd-day-divider"><span>${escapeHtml(dayLabel)}</span></div>`
      );
    }

    // Для администратора/преподавателя: сообщения поддержки — исходящие (справа), клиента — входящие (слева)
    const isFromSupport = msg.authorRole === 'admin';
    const prev = idx > 0 ? messages[idx - 1] : undefined;
    const next = idx < messages.length - 1 ? messages[idx + 1] : undefined;

    const samePrevSender =
      prev !== undefined &&
      (prev.authorRole === 'admin') === isFromSupport &&
      prev.authorUsername === msg.authorUsername &&
      formatDayLabelRu(prev.createdAt) === dayLabel;
    const sameNextSender =
      next !== undefined &&
      (next.authorRole === 'admin') === isFromSupport &&
      next.authorUsername === msg.authorUsername &&
      formatDayLabelRu(next.createdAt) === dayLabel;

    const isNewBubble = !seenMsgIds.has(msg.id);
    seenMsgIds.add(msg.id);
    const enterCls = isNewBubble ? 'hd-bubble-enter' : '';
    const timeShort = formatTimeShortRu(msg.createdAt);

    if (!isFromSupport) {
      chunks.push(`
        <div class="hd-bubble-row hd-bubble-row--incoming ${samePrevSender ? 'is-grouped' : ''} ${enterCls}">
          <div class="hd-avatar-slot">
            ${
              !sameNextSender
                ? `<div class="hd-student-badge-avatar">${escapeHtml(studentInitials)}</div>`
                : ''
            }
          </div>
          <div class="hd-bubble hd-bubble--incoming">
            ${
              !samePrevSender
                ? `<div class="hd-bubble-author">${escapeHtml(msg.authorUsername)} · Пользователь</div>`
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
      const supportLabel =
        msg.authorUsername === actorUsername
          ? null
          : `${msg.authorUsername} · Специалист`;
      chunks.push(`
        <div class="hd-bubble-row hd-bubble-row--outgoing ${samePrevSender ? 'is-grouped' : ''} ${enterCls}">
          <div class="hd-bubble hd-bubble--outgoing">
            ${
              supportLabel && !samePrevSender
                ? `<div style="font-size: 0.72rem; font-weight: 700; opacity: 0.9; margin-bottom: 3px;">${escapeHtml(supportLabel)}</div>`
                : ''
            }
            <div class="hd-bubble-content">
              <span class="hd-bubble-text">${escapeHtml(msg.body)}</span>
              <span class="hd-inline-time hd-inline-time--outgoing">${escapeHtml(timeShort)}</span>
            </div>
          </div>
        </div>
      `);
    }
  });

  return `
    <div class="hd-chat-column">
      ${chunks.join('')}
    </div>
  `;
}

export function renderAdminLiveChatWorkspaceHtml(options: {
  readonly allThreads: readonly LiveChatThread[];
  readonly filteredThreads: readonly LiveChatThread[];
  readonly selectedThread: LiveChatThread | null;
  readonly actor: HelpDeskActor;
  readonly specialists: readonly SupportSpecialist[];
  readonly scope: AdminChatScope;
  readonly searchQuery: string;
  readonly replyDraft: string;
  readonly replyError: string | null;
  readonly openSelectId: string | null;
  readonly canNavigateToUser: boolean;
  readonly isConfirmingDelete: boolean;
  readonly isLoading: boolean;
  readonly isBusy: boolean;
  readonly seenMsgIds: Set<string>;
  readonly animateEntrance?: boolean;
}): string {
  const {
    allThreads,
    filteredThreads,
    selectedThread,
    actor,
    specialists,
    scope,
    searchQuery,
    replyDraft,
    replyError,
    openSelectId,
    canNavigateToUser,
    isConfirmingDelete,
    isLoading,
    isBusy,
    seenMsgIds,
    animateEntrance = false,
  } = options;

  const awaitingCount = allThreads.filter((t) => t.awaitingSupport).length;
  const mineCount = allThreads.filter(
    (t) => t.assigneeUsername === actor.username
  ).length;

  return `
    <div class="hd-client-layout hd-admin-livechat-layout ${animateEntrance ? 'hd-section-panel-enter' : ''}">
      <aside class="hd-client-sidebar">
        <div class="hd-client-sidebar-top">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
            <div style="display: flex; align-items: center; gap: 8px;">
              <strong style="font-size: 0.98rem; color: var(--text-heading);">Онлайн-диалоги</strong>
              <span class="hd-live-dot-tiny" title="Синхронизация каждые 2 с"></span>
            </div>
            ${renderCountBadgeHtml(allThreads.length, 'muted')}
          </div>

          <div class="explorer-seg-tabs" style="width: 100%; display: grid; grid-template-columns: 1fr 1.25fr 0.9fr;">
            <button
              type="button"
              class="explorer-seg-tab ${scope === 'all' ? 'active' : ''}"
              data-hd-chat-scope="all"
              style="justify-content: center; padding: 6px 6px; font-size: 0.78rem;"
            >
              <span>Все</span><span id="hd-chat-cnt-all" style="display:inline-flex;">${renderCountBadgeHtml(allThreads.length, 'muted')}</span>
            </button>
            <button
              type="button"
              class="explorer-seg-tab ${scope === 'awaiting' ? 'active' : ''}"
              data-hd-chat-scope="awaiting"
              style="justify-content: center; padding: 6px 6px; font-size: 0.78rem;"
            >
              <span>Ждут</span><span id="hd-chat-cnt-wait" style="display:inline-flex;">${renderCountBadgeHtml(awaitingCount, 'alert')}</span>
            </button>
            <button
              type="button"
              class="explorer-seg-tab ${scope === 'mine' ? 'active' : ''}"
              data-hd-chat-scope="mine"
              style="justify-content: center; padding: 6px 6px; font-size: 0.78rem;"
            >
              <span>Мои</span><span id="hd-chat-cnt-mine" style="display:inline-flex;">${renderCountBadgeHtml(mineCount, 'accent')}</span>
            </button>
          </div>

          <div class="hd-chat-search-box">
            <span class="hd-chat-search-box__icon">${iconSvg('search', 15)}</span>
            <input
              type="text"
              id="hd-chat-search-input"
              class="form-control"
              style="padding: 7px 10px 7px 31px; font-size: 0.82rem;"
              placeholder="Логин студента или текст..."
              value="${escapeHtml(searchQuery)}"
            />
          </div>
        </div>

        <div class="hd-client-conv-list" id="hd-admin-chat-thread-list">
          ${renderAdminLiveChatThreadListHtml({
            threads: filteredThreads,
            selectedThreadId: selectedThread?.id ?? null,
            actorUsername: actor.username,
            isLoading,
            totalCount: allThreads.length,
          })}
        </div>
      </aside>

      <section class="hd-client-chat-card" data-hd-active-chat="${escapeHtml(selectedThread?.id ?? '')}">
        ${
          !selectedThread
            ? `
              <div style="margin: auto; padding: 48px 24px; text-align: center; max-width: 440px;">
                <div class="hd-welcome-icon">${iconSvg('messageSquare', 26)}</div>
                <h3 style="margin: 14px 0 6px; font-size: 1.12rem; font-weight: 700; color: var(--text-heading);">
                  Прямой чат со студентами и клиентами
                </h3>
                <p class="text-muted" style="margin: 0; line-height: 1.55; font-size: 0.88rem;">
                  Когда пользователь напишет во всплывающее окно «Онлайн-чат» в правом нижнем углу хостинга, диалог сразу откроется здесь — вы сможете ответить в 1 клик.
                </p>
              </div>
            `
            : `
              <header class="hd-client-chat-header" id="hd-admin-chat-header">
                ${renderAdminLiveChatHeaderHtml({
                  thread: selectedThread,
                  actor,
                  specialists,
                  openSelectId,
                  canNavigateToUser,
                  isConfirmingDelete,
                  isBusy,
                })}
              </header>

              <div class="hd-messenger-feed" id="hd-admin-chat-scroll">
                ${renderAdminLiveChatStreamHtml({
                  thread: selectedThread,
                  actorUsername: actor.username,
                  seenMsgIds,
                })}
              </div>

              <form class="hd-composer-bar" id="hd-admin-chat-form">
                <div class="hd-composer-wrap">
                  ${
                    replyError
                      ? `<div class="hd-field-error" style="padding: 0 4px 6px;">${escapeHtml(replyError)}</div>`
                      : ''
                  }
                  <div class="hd-composer-inner">
                    <textarea
                      id="hd-admin-chat-input"
                      rows="1"
                      class="hd-composer-input"
                      placeholder="Быстрый ответ для ${escapeHtml(selectedThread.studentUsername)}... (Enter — отправить)"
                    >${escapeHtml(replyDraft)}</textarea>
                    <button
                      type="submit"
                      class="hd-composer-send"
                      title="Отправить ответ (Enter)"
                      ${isBusy ? 'disabled' : ''}
                    >
                      ${
                        isBusy
                          ? '<span class="spinner" style="border-top-color:#fff;"></span>'
                          : iconSvg('send', 16)
                      }
                    </button>
                  </div>
                </div>
              </form>
            `
        }
      </section>
    </div>
  `;
}
