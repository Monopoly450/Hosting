import {
  STATUS_META,
  formatResourceLiveSublabel,
  formatResourceSummary,
  getServiceNavigationLabel,
} from '../domain/metadata.ts';
import { pickLeastLoadedSpecialist } from '../domain/routing.ts';
import type {
  FieldValidationError,
  HostingResourceRef,
  ResourceKind,
  SupportSpecialist,
  SupportTicket,
  TicketCategory,
  TicketMessage,
  TicketStatus,
} from '../types/helpdesk.ts';
import { renderCustomSelectHtml, type SelectOptionItem } from './customSelect.ts';
import {
  escapeHtml,
  formatDateTimeRu,
  formatDayLabelRu,
  formatTimeShortRu,
  resourceKindIcon,
  statusBadgeClass,
} from './dom.ts';
import { iconSvg } from './icons.ts';

export function inferCategoryFromResource(kind: ResourceKind): TicketCategory {
  switch (kind) {
    case 'vm':
    case 'cluster':
    case 'external_server':
      return 'vm_compute';
    case 'deployment':
      return 'deployment_ci';
    case 'database':
    case 's3':
    case 'volume':
      return 'database_storage';
    case 'domain':
    case 'mail':
      return 'network_dns_tls';
    case 'quota':
      return 'quota_billing';
    case 'general':
      return 'deployment_ci';
  }
}

export function friendlyClientStatusText(status: TicketStatus): string {
  switch (status) {
    case 'new':
      return 'Передано в поддержку';
    case 'in_progress':
      return 'В работе у инженера';
    case 'waiting_customer':
      return 'Ждёт вашего ответа';
    case 'resolved':
      return 'Решение предложено';
    case 'closed':
      return 'Решено и закрыто';
    case 'cancelled':
      return 'Отменено';
  }
}

export interface ClientChatFeedOptions {
  readonly ticket: SupportTicket;
  readonly replyDraft: string;
  readonly replyError: string | null;
  readonly reopenMode: boolean;
  readonly reopenReasonDraft: string;
  readonly ratingDraft: number;
  readonly canNavigateToResource?: boolean;
  readonly isBusy: boolean;
  readonly compact?: boolean;
}

/**
 * Формирует только внутреннюю прокручиваемую ленту сообщений (без формы ввода),
 * чтобы при фоновом real-time обновлении можно было обновлять ленту, не сбрасывая фокус textarea!
 */
export function renderClientMessagesStreamOnlyHtml(options: {
  readonly ticket: SupportTicket;
  readonly replyError: string | null;
  readonly reopenMode: boolean;
  readonly reopenReasonDraft: string;
  readonly ratingDraft: number;
  readonly canNavigateToResource?: boolean;
  readonly isBusy: boolean;
  readonly compact?: boolean;
}): string {
  const {
    ticket,
    replyError,
    reopenMode,
    reopenReasonDraft,
    ratingDraft,
    canNavigateToResource = false,
    isBusy,
    compact = false,
  } = options;

  const publicMessages: readonly TicketMessage[] = ticket.messages.filter(
    (m) => !m.isInternal
  );

  // Группируем сообщения по дням и подряд идущему автору
  let lastDay = '';
  const streamChunks: string[] = [];

  publicMessages.forEach((msg, idx) => {
    const dayLabel = formatDayLabelRu(msg.createdAt);
    if (dayLabel && dayLabel !== lastDay) {
      lastDay = dayLabel;
      streamChunks.push(
        `<div class="hd-day-divider"><span>${escapeHtml(dayLabel)}</span></div>`
      );
    }

    const isSupport = msg.authorRole === 'admin';
    const prev = idx > 0 ? publicMessages[idx - 1] : undefined;
    const next =
      idx < publicMessages.length - 1 ? publicMessages[idx + 1] : undefined;

    const samePrevSender =
      prev !== undefined &&
      (prev.authorRole === 'admin') === isSupport &&
      formatDayLabelRu(prev.createdAt) === dayLabel;
    const sameNextSender =
      next !== undefined &&
      (next.authorRole === 'admin') === isSupport &&
      formatDayLabelRu(next.createdAt) === dayLabel;

    const timeShort = formatTimeShortRu(msg.createdAt);

    if (isSupport) {
      streamChunks.push(`
        <div class="hd-bubble-row hd-bubble-row--incoming ${samePrevSender ? 'is-grouped' : ''}">
          <div class="hd-avatar-slot">
            ${!sameNextSender ? '<div class="hd-support-badge-avatar">BB</div>' : ''}
          </div>
          <div class="hd-bubble hd-bubble--incoming">
            ${!samePrevSender ? '<div class="hd-bubble-author">Инженер поддержки</div>' : ''}
            <div class="hd-bubble-content">
              <span class="hd-bubble-text">${escapeHtml(msg.body)}</span>
              <span class="hd-inline-time">${escapeHtml(timeShort)}</span>
            </div>
          </div>
        </div>
      `);
    } else {
      streamChunks.push(`
        <div class="hd-bubble-row hd-bubble-row--outgoing ${samePrevSender ? 'is-grouped' : ''}">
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

  const engineerPresenceHtml =
    ticket.status === 'new' && ticket.assigneeUsername
      ? `
        <div class="hd-presence-note">
          <span class="hd-live-pulse"></span>
          <span>Назначено специалисту <strong>${escapeHtml(ticket.assigneeUsername)}</strong> — ответы приходят в чат в реальном времени</span>
        </div>
      `
      : ticket.status === 'new'
        ? `
          <div class="hd-presence-note">
            <span class="hd-live-pulse"></span>
            <span>Заявка передана специалисту поддержки — ответы приходят в этот чат автоматически</span>
          </div>
        `
        : ticket.assigneeUsername && publicMessages.every((m) => m.authorRole !== 'admin')
          ? `
            <div class="hd-presence-note">
              <span class="hd-live-pulse is-green"></span>
              <span>Специалист <strong>${escapeHtml(ticket.assigneeUsername)}</strong> подключился и разбирает обращение</span>
            </div>
          `
          : '';

  const resolutionCardHtml =
    ticket.resolutionSummary && ticket.status === 'resolved'
      ? `
        <div class="hd-client-resolution-box">
          <div style="display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 0.9rem; color: var(--status-success); margin-bottom: 6px;">
            ${iconSvg('checkCircle', 17)}
            <span>Решение инженера поддержки</span>
          </div>
          <div style="font-size: 0.89rem; line-height: 1.55; color: var(--text-primary); white-space: pre-wrap; margin-bottom: 12px;">${escapeHtml(ticket.resolutionSummary)}</div>

          ${
            reopenMode
              ? `
                <form id="hd-client-reopen-form" style="display: flex; flex-direction: column; gap: 8px;">
                  <input
                    type="text"
                    id="hd-transition-comment"
                    class="form-control"
                    style="font-size: 0.85rem; padding: 8px 11px;"
                    placeholder="Опишите, что ещё работает некорректно (от 8 символов)..."
                    value="${escapeHtml(reopenReasonDraft)}"
                  />
                  ${replyError ? `<div class="hd-field-error">${escapeHtml(replyError)}</div>` : ''}
                  <div style="display: flex; gap: 8px;">
                    <button type="submit" class="btn btn-primary btn-sm" ${isBusy ? 'disabled' : ''}>Вернуть в работу</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-hd-action="cancel-client-reopen" ${isBusy ? 'disabled' : ''}>Отмена</button>
                  </div>
                </form>
              `
              : `
                <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; padding-top: 10px; border-top: 1px solid var(--border-subtle);">
                  <div style="display: inline-flex; align-items: center; gap: 3px;">
                    <span style="font-size: 0.79rem; color: var(--text-secondary); margin-right: 4px;">Оцените помощь:</span>
                    ${[1, 2, 3, 4, 5]
                      .map(
                        (star) => `
                          <button
                            type="button"
                            class="hd-star-btn ${star <= ratingDraft ? 'is-lit' : ''}"
                            data-hd-set-rating="${star}"
                            title="${star} из 5"
                          >
                            ${iconSvg('star', 16)}
                          </button>
                        `
                      )
                      .join('')}
                  </div>
                  <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                    <button
                      type="button"
                      class="btn btn-secondary btn-sm"
                      data-hd-action="start-client-reopen"
                      ${isBusy ? 'disabled' : ''}
                    >
                      Проблема осталась
                    </button>
                    <button
                      type="button"
                      class="btn btn-primary btn-sm"
                      data-hd-action="client-confirm-close"
                      ${isBusy ? 'disabled' : ''}
                    >
                      ${iconSvg('check', 14)} Подтвердить и закрыть
                    </button>
                  </div>
                </div>
              `
          }
        </div>
      `
      : ticket.resolutionSummary && ticket.status === 'closed'
        ? `
          <div class="hd-client-resolution-box">
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 0.83rem; font-weight: 700; color: var(--status-success); margin-bottom: 4px;">
              <span style="display: inline-flex; align-items: center; gap: 6px;">${iconSvg('checkCircle', 15)} Обращение решено</span>
              ${ticket.satisfactionRating ? `<span>Оценка: ${ticket.satisfactionRating} / 5</span>` : ''}
            </div>
            <div style="font-size: 0.86rem; color: var(--text-primary); white-space: pre-wrap;">${escapeHtml(ticket.resolutionSummary)}</div>
          </div>
        `
        : '';

  return `
    <div class="hd-chat-column ${compact ? 'hd-chat-column--compact' : ''}">
      <!-- Структурированная карточка исходного обращения -->
      <article class="hd-brief-card">
        <div class="hd-brief-top">
          <span class="hd-brief-code">${escapeHtml(ticket.code)}</span>
          ${
            canNavigateToResource
              ? `
                <button
                  type="button"
                  class="hd-brief-res is-clickable"
                  data-hd-jump-ticket="${escapeHtml(ticket.id)}"
                  title="${escapeHtml(getServiceNavigationLabel(ticket.resource, ticket.category, ticket.authorUsername, 'student'))}"
                >
                  ${iconSvg(resourceKindIcon(ticket.resource.kind), 13)}
                  <span>${escapeHtml(formatResourceSummary(ticket.resource))}</span>
                  ${iconSvg('externalLink', 11)}
                </button>
              `
              : `
                <span class="hd-brief-res">
                  ${iconSvg(resourceKindIcon(ticket.resource.kind), 13)}
                  ${escapeHtml(formatResourceSummary(ticket.resource))}
                </span>
              `
          }
          <span class="hd-brief-date">${escapeHtml(formatDateTimeRu(ticket.createdAt))}</span>
        </div>
        <div class="hd-brief-title">${escapeHtml(ticket.title)}</div>
        <div class="hd-brief-desc">${escapeHtml(ticket.description)}</div>
      </article>

      ${engineerPresenceHtml}
      ${streamChunks.join('')}
      ${resolutionCardHtml}
    </div>
  `;
}

export function renderClientConversationBodyHtml(
  options: ClientChatFeedOptions
): string {
  const { ticket, replyDraft, replyError, reopenMode, isBusy, compact = false } =
    options;
  const isTerminal = STATUS_META[ticket.status].isTerminal;

  return `
    <div class="hd-messenger-feed ${compact ? 'hd-messenger-feed--compact' : ''}" id="hd-messenger-scroll">
      ${renderClientMessagesStreamOnlyHtml(options)}
    </div>

    ${
      !isTerminal
        ? `
          <form class="hd-composer-bar ${compact ? 'hd-composer-bar--compact' : ''}" id="hd-reply-form">
            <div class="hd-composer-wrap ${compact ? 'hd-composer-wrap--compact' : ''}">
              ${replyError && !reopenMode ? `<div class="hd-field-error" style="padding: 0 4px 6px;">${escapeHtml(replyError)}</div>` : ''}
              <div class="hd-composer-inner">
                <textarea
                  id="hd-reply-textarea"
                  rows="1"
                  class="hd-composer-input"
                  placeholder="${
                    ticket.status === 'waiting_customer'
                      ? 'Инженер ждёт вашего ответа — введите сообщение...'
                      : 'Напишите сообщение... (Enter — отправить)'
                  }"
                >${escapeHtml(replyDraft)}</textarea>
                <button
                  type="submit"
                  class="hd-composer-send"
                  title="Отправить (Enter)"
                  ${isBusy ? 'disabled' : ''}
                >
                  ${isBusy ? '<span class="spinner" style="border-top-color:#fff;"></span>' : iconSvg('send', 16)}
                </button>
              </div>
            </div>
          </form>
        `
        : `
          <div class="hd-composer-closed">
            Обращение закрыто. Если потребуется помощь по новому вопросу — нажмите «Новый вопрос».
          </div>
        `
    }
  `;
}

export function renderClientConversationListItemsHtml(options: {
  readonly displayed: readonly SupportTicket[];
  readonly selectedTicketId: string | null;
  readonly scope: 'active' | 'done';
  readonly isLoading: boolean;
  readonly totalCount: number;
}): string {
  const { displayed, selectedTicketId, scope, isLoading, totalCount } = options;

  if (isLoading && totalCount === 0) {
    return `<div style="display:flex;justify-content:center;padding:42px;"><div class="spinner spinner-lg"></div></div>`;
  }

  if (displayed.length === 0) {
    return `
      <div style="padding: 40px 20px; text-align: center;">
        <div style="color: var(--text-muted); margin-bottom: 10px; display: flex; justify-content: center;">
          ${iconSvg('messageSquare', 30)}
        </div>
        <div style="font-weight: 700; font-size: 0.9rem; color: var(--text-heading); margin-bottom: 4px;">
          ${scope === 'active' ? 'Активных обращений нет' : 'Архив пока пуст'}
        </div>
        <div class="text-muted" style="font-size: 0.81rem;">
          ${scope === 'active' ? 'Нажмите «Новый вопрос», чтобы связаться с поддержкой.' : 'Завершённые диалоги сохраняются здесь.'}
        </div>
      </div>
    `;
  }

  return displayed
    .map((t) => {
      const isSelected = selectedTicketId === t.id;
      const publicMsgs = t.messages.filter((m) => !m.isInternal);
      const lastMsg = publicMsgs[publicMsgs.length - 1];
      const previewPrefix = lastMsg
        ? lastMsg.authorRole === 'admin'
          ? 'Инженер: '
          : 'Вы: '
        : '';
      const previewText = `${previewPrefix}${lastMsg ? lastMsg.body : t.description}`;
      const lastTime = formatTimeShortRu(lastMsg ? lastMsg.createdAt : t.updatedAt);
      const needsAttention =
        t.status === 'waiting_customer' || t.status === 'resolved';

      return `
        <button
          type="button"
          class="hd-client-conv-item ${isSelected ? 'is-active' : ''}"
          data-hd-select-ticket="${escapeHtml(t.id)}"
        >
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; width: 100%;">
            <span style="font-family: var(--font-mono); font-size: 0.74rem; font-weight: 700; color: var(--text-muted);">
              ${escapeHtml(t.code)}
            </span>
            <span style="display: inline-flex; align-items: center; gap: 6px; font-family: var(--font-mono); font-size: 0.73rem; color: var(--text-muted);">
              ${needsAttention ? '<span class="hd-attention-dot"></span>' : ''}
              ${escapeHtml(lastTime)}
            </span>
          </div>

          <div style="font-weight: 700; font-size: 0.92rem; color: var(--text-heading); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; width: 100%;">
            ${escapeHtml(t.title)}
          </div>

          <div style="font-size: 0.81rem; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; width: 100%;">
            ${escapeHtml(previewText)}
          </div>

          <div style="display: flex; align-items: center; gap: 8px; width: 100%; margin-top: 3px; min-width: 0;">
            <span class="${statusBadgeClass(t.status)}" style="font-size: 0.7rem; padding: 2px 8px; white-space: nowrap; flex-shrink: 0;">
              ${escapeHtml(STATUS_META[t.status].label)}
            </span>
            <span style="font-size: 0.75rem; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;">
              ${escapeHtml(formatResourceSummary(t.resource))}
            </span>
          </div>
        </button>
      `;
    })
    .join('');
}

export function renderClientChatHeaderHtml(options: {
  readonly selectedTicket: SupportTicket;
  readonly resources: readonly HostingResourceRef[];
  readonly isEditingResource: boolean;
  readonly openSelectId: string | null;
  readonly isConfirmingDelete: boolean;
  readonly canNavigateToResource?: boolean;
  readonly isBusy: boolean;
}): string {
  const {
    selectedTicket,
    resources,
    isEditingResource,
    openSelectId,
    isConfirmingDelete,
    canNavigateToResource = false,
    isBusy,
  } = options;

  const canAttachService = !STATUS_META[selectedTicket.status].isTerminal;
  const attachableItems: readonly SelectOptionItem[] = resources
    .filter((r) => r.kind !== 'quota')
    .map((r, idx) => ({
      value: String(idx),
      label: formatResourceSummary(r),
      sublabel: formatResourceLiveSublabel(r),
    }));

  const currentIdx = resources
    .filter((r) => r.kind !== 'quota')
    .findIndex(
      (r) =>
        r.kind === selectedTicket.resource.kind &&
        r.name === selectedTicket.resource.name
    );

  return `
    <div style="min-width: 0; flex: 1;">
      <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
        <h3 style="margin: 0; font-size: 1.08rem; font-weight: 800; color: var(--text-heading); letter-spacing: -0.2px;">
          ${escapeHtml(selectedTicket.title)}
        </h3>
        <span class="${statusBadgeClass(selectedTicket.status)}" style="white-space: nowrap;">
          ${escapeHtml(friendlyClientStatusText(selectedTicket.status))}
        </span>
      </div>
      <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 6px; font-size: 0.81rem; color: var(--text-secondary);">
        <span style="font-family: var(--font-mono); font-weight: 600; color: var(--accent-primary);">
          ${escapeHtml(selectedTicket.code)}
        </span>
        ${
          canNavigateToResource
            ? `
              <button
                type="button"
                class="hd-service-chip-link"
                data-hd-jump-ticket="${escapeHtml(selectedTicket.id)}"
                title="${escapeHtml(getServiceNavigationLabel(selectedTicket.resource, selectedTicket.category, selectedTicket.authorUsername, 'student'))}"
              >
                ${iconSvg(resourceKindIcon(selectedTicket.resource.kind), 13, 'flex-shrink:0;')}
                <span class="hd-service-chip-link__label">${escapeHtml(formatResourceSummary(selectedTicket.resource))}</span>
                ${iconSvg('externalLink', 12, 'flex-shrink:0;')}
              </button>
            `
            : `
              <span style="display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 4px; background: var(--bg-surface-hover); border: 1px solid var(--border-subtle);">
                ${iconSvg(resourceKindIcon(selectedTicket.resource.kind), 13)}
                ${escapeHtml(formatResourceSummary(selectedTicket.resource))}
              </span>
            `
        }
        ${
          canAttachService && attachableItems.length > 1
            ? `
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                style="padding: 3px 8px; font-size: 0.74rem;"
                data-hd-action="toggle-edit-resource"
                ${isBusy ? 'disabled' : ''}
              >
                ${iconSvg('link', 12)} ${isEditingResource ? 'Скрыть' : selectedTicket.resource.kind === 'general' ? 'Привязать сервис' : 'Сменить сервис'}
              </button>
            `
            : ''
        }
        ${
          selectedTicket.assigneeUsername
            ? `<span style="display: inline-flex; align-items: center; gap: 5px; color: var(--text-muted);">
                · Специалист: <strong style="color: var(--text-primary);">${escapeHtml(selectedTicket.assigneeUsername)}</strong>
               </span>`
            : ''
        }
      </div>

      ${
        isEditingResource && canAttachService
          ? `
            <div style="margin-top: 10px; max-width: 440px;">
              ${renderCustomSelectHtml({
                id: 'attach-live-resource',
                value: currentIdx >= 0 ? String(currentIdx) : '0',
                items: attachableItems,
                openSelectId,
                compact: true,
                placeholder: 'Выберите работающий сервис аккаунта...',
              })}
            </div>
          `
          : ''
      }
    </div>

    <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
      ${
        isConfirmingDelete
          ? `
            <span style="font-size: 0.79rem; font-weight: 600; color: var(--status-danger);">Удалить обращение?</span>
            <button
              type="button"
              class="btn btn-danger btn-sm"
              data-hd-action="confirm-delete-ticket"
              ${isBusy ? 'disabled' : ''}
            >
              ${iconSvg('trash', 13)} Да, удалить
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              data-hd-action="cancel-delete-ticket"
              ${isBusy ? 'disabled' : ''}
            >
              Отмена
            </button>
          `
          : `
            ${
              selectedTicket.status === 'new' ||
              selectedTicket.status === 'in_progress' ||
              selectedTicket.status === 'waiting_customer'
                ? `
                  <button
                    type="button"
                    class="btn btn-secondary btn-sm"
                    data-hd-transition-to="cancelled"
                    ${isBusy ? 'disabled' : ''}
                  >
                    Отменить заявку
                  </button>
                `
                : ''
            }
            <button
              type="button"
              class="btn btn-danger btn-sm"
              data-hd-action="ask-delete-ticket"
              title="Удалить обращение"
              ${isBusy ? 'disabled' : ''}
            >
              ${iconSvg('trash', 14)} Удалить
            </button>
          `
      }
    </div>
  `;
}

export function renderClientSupportTabHtml(options: {
  readonly tickets: readonly SupportTicket[];
  readonly selectedTicket: SupportTicket | null;
  readonly resources: readonly HostingResourceRef[];
  readonly scope: 'active' | 'done';
  readonly replyDraft: string;
  readonly replyError: string | null;
  readonly reopenMode: boolean;
  readonly reopenReasonDraft: string;
  readonly ratingDraft: number;
  readonly isEditingResource: boolean;
  readonly openSelectId: string | null;
  readonly isConfirmingDelete: boolean;
  readonly canNavigateToResource?: boolean;
  readonly isLoading: boolean;
  readonly isBusy: boolean;
}): string {
  const {
    tickets,
    selectedTicket,
    resources,
    scope,
    replyDraft,
    replyError,
    reopenMode,
    reopenReasonDraft,
    ratingDraft,
    isEditingResource,
    openSelectId,
    isConfirmingDelete,
    canNavigateToResource = false,
    isLoading,
    isBusy,
  } = options;

  const activeTickets = tickets.filter((t) => !STATUS_META[t.status].isTerminal);
  const doneTickets = tickets.filter((t) => STATUS_META[t.status].isTerminal);
  const displayed = scope === 'active' ? activeTickets : doneTickets;

  return `
    <div class="hd-client-layout">
      <aside class="hd-client-sidebar">
        <div class="hd-client-sidebar-top">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px;">
            <div style="display: flex; align-items: center; gap: 8px;">
              <strong style="font-size: 1rem; color: var(--text-heading);">Мои обращения</strong>
              <span class="hd-live-dot-tiny" title="Обновление в реальном времени активно"></span>
            </div>
            <button type="button" class="btn btn-primary btn-sm" data-hd-action="open-create">
              ${iconSvg('plus', 14)} Новый вопрос
            </button>
          </div>

          <div class="explorer-seg-tabs" style="width: 100%; display: grid; grid-template-columns: 1fr 1fr;">
            <button
              type="button"
              class="explorer-seg-tab ${scope === 'active' ? 'active' : ''}"
              data-hd-client-scope="active"
              style="justify-content: center; padding: 6px 10px; font-size: 0.82rem;"
            >
              Открытые <span class="explorer-seg-count" id="hd-client-open-count">${activeTickets.length}</span>
            </button>
            <button
              type="button"
              class="explorer-seg-tab ${scope === 'done' ? 'active' : ''}"
              data-hd-client-scope="done"
              style="justify-content: center; padding: 6px 10px; font-size: 0.82rem;"
            >
              Архив <span class="explorer-seg-count" id="hd-client-done-count">${doneTickets.length}</span>
            </button>
          </div>
        </div>

        <div class="hd-client-conv-list" id="hd-client-conv-list">
          ${renderClientConversationListItemsHtml({
            displayed,
            selectedTicketId: selectedTicket?.id ?? null,
            scope,
            isLoading,
            totalCount: tickets.length,
          })}
        </div>
      </aside>

      <section class="hd-client-chat-card" data-hd-active-ticket="${escapeHtml(selectedTicket?.id ?? '')}">
        ${
          !selectedTicket
            ? `
              <div style="margin: auto; padding: 48px 24px; text-align: center; max-width: 420px;">
                <div class="hd-welcome-icon">${iconSvg('messageSquare', 26)}</div>
                <h3 style="margin: 14px 0 6px; font-size: 1.12rem; font-weight: 700; color: var(--text-heading);">
                  Чат с поддержкой ByteBurners
                </h3>
                <p class="text-muted" style="margin: 0 0 18px; line-height: 1.55;">
                  Поможем с настройкой виртуальных машин, баз данных, доменов, хранилища S3 и увеличением лимитов ресурсов.
                </p>
                <button type="button" class="btn btn-primary" data-hd-action="open-create">
                  ${iconSvg('plus', 16)} Написать в поддержку
                </button>
              </div>
            `
            : `
              <header class="hd-client-chat-header" id="hd-client-chat-header">
                ${renderClientChatHeaderHtml({
                  selectedTicket,
                  resources,
                  isEditingResource,
                  openSelectId,
                  isConfirmingDelete,
                  canNavigateToResource,
                  isBusy,
                })}
              </header>

              ${renderClientConversationBodyHtml({
                ticket: selectedTicket,
                replyDraft,
                replyError,
                reopenMode,
                reopenReasonDraft,
                ratingDraft,
                canNavigateToResource,
                isBusy,
              })}
            `
        }
      </section>
    </div>
  `;
}

export interface SimpleClientCreateDrawerOptions {
  readonly isOpen: boolean;
  readonly resources: readonly HostingResourceRef[];
  readonly specialists?: readonly SupportSpecialist[];
  readonly selectedResourceIndex: number;
  readonly preferredAssignee?: string;
  readonly customQuotaDelta: string;
  readonly isUrgent: boolean;
  readonly title: string;
  readonly description: string;
  readonly fieldErrors: readonly FieldValidationError[];
  readonly openSelectId: string | null;
  readonly isSubmitting: boolean;
}

/**
 * Рендерит только внутреннюю форму шторки создания обращения (`#hd-create-drawer-slot`),
 * чтобы выбор сервиса или специалиста обновлял только поля формы без пересоздания
 * `.slide-over-overlay` / `.slide-over-content` и повторного запуска CSS-анимации выезда.
 */
export function renderSimpleClientCreateDrawerInnerHtml(
  options: SimpleClientCreateDrawerOptions
): string {
  const specialists = options.specialists ?? [];
  const leastLoaded = pickLeastLoadedSpecialist(specialists);
  const specialistItems: readonly SelectOptionItem[] = [
    {
      value: '',
      label: 'Автоматически — наименее загруженному специалисту',
      sublabel: leastLoaded
        ? `Сейчас получит: ${leastLoaded.username} (${leastLoaded.roleLabel} · активных заявок: ${leastLoaded.activeTicketsCount})`
        : 'Заявка уйдёт свободному преподавателю или администратору',
    },
    ...specialists.map((spec) => ({
      value: spec.username,
      label: `${spec.username} — ${spec.roleLabel}`,
      sublabel: `Активных заявок в очереди: ${spec.activeTicketsCount}`,
    })),
  ];

  const selectedResource =
    options.resources[options.selectedResourceIndex] ??
    options.resources[0] ?? {
      kind: 'general' as const,
      id: 'general' as const,
      name: 'Общий вопрос по панели ByteBurners',
    };

  const resourceItems: readonly SelectOptionItem[] = options.resources.map(
    (res, idx) => ({
      value: String(idx),
      label: formatResourceSummary(res),
      sublabel: formatResourceLiveSublabel(res),
    })
  );

  // Живые запущенные сервисы пользователя для быстрого выбора в 1 клик
  const liveQuickServices = options.resources
    .map((res, idx) => ({ res, idx }))
    .filter(
      ({ res }) => res.kind !== 'general' && res.kind !== 'quota'
    )
    .slice(0, 6);

  const findErr = (f: FieldValidationError['field']): string | null =>
    options.fieldErrors.find((e) => e.field === f)?.message ?? null;

  const titleErr = findErr('title');
  const descErr = findErr('description');
  const resErr = findErr('resource');

  return `
    <form id="hd-create-form" novalidate style="display: flex; flex-direction: column; flex: 1 1 0%; min-height: 0; overflow: hidden;">
      <div class="slide-over-body">
        <div class="input-group">
          <label class="input-label">Привязать работающий сервис аккаунта</label>
          ${
            liveQuickServices.length > 0
              ? `
                <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px;">
                  ${liveQuickServices
                    .map(
                      ({ res, idx }) => `
                        <button
                          type="button"
                          class="filter-chip ${options.selectedResourceIndex === idx ? 'active' : ''}"
                          style="padding: 5px 10px; font-size: 0.77rem;"
                          data-hd-quick-pick-res="${idx}"
                        >
                          ${iconSvg(resourceKindIcon(res.kind), 13)}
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
            id: 'create-resource',
            value: String(options.selectedResourceIndex),
            items: resourceItems,
            openSelectId: options.openSelectId,
            invalid: Boolean(resErr),
          })}
          <span class="text-muted" style="font-size: 0.76rem;">
            Администратор увидит привязанный сервис и сможет перейти прямо в него из обращения
          </span>
          ${resErr ? `<div class="hd-field-error">${escapeHtml(resErr)}</div>` : ''}
        </div>

        <div class="input-group">
          <label class="input-label">Кому направить обращение (специалист)</label>
          ${renderCustomSelectHtml({
            id: 'create-specialist',
            value: options.preferredAssignee ?? '',
            items: specialistItems,
            openSelectId: options.openSelectId,
          })}
          <span class="text-muted" style="font-size: 0.76rem;">
            Можно выбрать преподавателя или основного админа — иначе заявка автоматически уйдёт тому, у кого меньше всего заявок
          </span>
        </div>

        ${
          selectedResource.kind === 'quota'
            ? `
              <div class="input-group">
                <label class="input-label" for="hd-create-quota-delta">Сколько ресурсов нужно добавить</label>
                <input
                  type="text"
                  id="hd-create-quota-delta"
                  class="form-control ${resErr ? 'hd-form-control-invalid' : ''}"
                  placeholder="Например: +4 vCPU, +8 ГБ RAM"
                  value="${escapeHtml(options.customQuotaDelta)}"
                />
              </div>
            `
            : ''
        }

        <div class="input-group">
          <label class="input-label" for="hd-create-title">Тема</label>
          <input
            type="text"
            id="hd-create-title"
            class="form-control ${titleErr ? 'hd-form-control-invalid' : ''}"
            placeholder="Например: Не подключается ВМ по SSH"
            value="${escapeHtml(options.title)}"
          />
          ${titleErr ? `<div class="hd-field-error">${escapeHtml(titleErr)}</div>` : ''}
        </div>

        <div class="input-group">
          <label class="input-label" for="hd-create-desc">Сообщение</label>
          <textarea
            id="hd-create-desc"
            rows="5"
            class="form-control ${descErr ? 'hd-form-control-invalid' : ''}"
            placeholder="Опишите своими словами, что произошло или с чем нужна помощь..."
          >${escapeHtml(options.description)}</textarea>
          ${descErr ? `<div class="hd-field-error">${escapeHtml(descErr)}</div>` : ''}
        </div>

        ${
          selectedResource.kind !== 'quota'
            ? `
              <label style="display: inline-flex; align-items: center; gap: 8px; font-size: 0.85rem; color: var(--text-secondary); cursor: pointer;">
                <input
                  type="checkbox"
                  id="hd-create-urgent"
                  style="width: 16px; height: 16px; accent-color: var(--accent-primary);"
                  ${options.isUrgent ? 'checked' : ''}
                />
                <span>Срочно — сервис или сервер полностью недоступен</span>
              </label>
            `
            : ''
        }
      </div>

      <div class="slide-over-actions">
        <button type="button" class="btn btn-secondary" data-hd-action="close-create" ${options.isSubmitting ? 'disabled' : ''}>
          Отмена
        </button>
        <button type="submit" class="btn btn-primary" ${options.isSubmitting ? 'disabled' : ''}>
          ${options.isSubmitting ? '<span class="spinner"></span> Отправка...' : `${iconSvg('send', 15)} Отправить`}
        </button>
      </div>
    </form>
  `;
}

export function renderSimpleClientCreateDrawerHtml(
  options: SimpleClientCreateDrawerOptions
): string {
  if (!options.isOpen) return '';

  return `
    <div class="slide-over-overlay" id="hd-create-backdrop" role="dialog" aria-modal="true">
      <div class="slide-over-content" style="max-width: 480px;">
        <div class="slide-over-header">
          <div>
            <h2>Написать в поддержку</h2>
            <div class="text-muted" style="font-size: 0.8rem; margin-top: 2px;">
              Ответ инженера появится в чате в реальном времени
            </div>
          </div>
          <button type="button" class="btn-close" data-hd-action="close-create" ${options.isSubmitting ? 'disabled' : ''}>
            ${iconSvg('x', 18)}
          </button>
        </div>

        <div id="hd-create-drawer-slot" style="display: flex; flex-direction: column; flex: 1 1 0%; min-height: 0; overflow: hidden;">
          ${renderSimpleClientCreateDrawerInnerHtml(options)}
        </div>
      </div>
    </div>
  `;
}
