import { STATUS_META, formatResourceSummary } from '../domain/metadata.ts';
import type {
  FieldValidationError,
  HostingResourceRef,
  ResourceKind,
  SupportTicket,
  TicketCategory,
  TicketStatus,
} from '../types/helpdesk.ts';
import { renderCustomSelectHtml, type SelectOptionItem } from './customSelect.ts';
import {
  escapeHtml,
  formatDateTimeRu,
  resourceKindIcon,
  statusBadgeClass,
} from './dom.ts';
import { iconSvg } from './icons.ts';

/** Автоматически подбирает категорию по выбранному ресурсу, чтобы не грузить клиента лишними полями */
export function inferCategoryFromResource(kind: ResourceKind): TicketCategory {
  switch (kind) {
    case 'vm':
      return 'vm_compute';
    case 'database':
    case 's3':
      return 'database_storage';
    case 'domain':
      return 'network_dns_tls';
    case 'quota':
      return 'quota_billing';
    case 'general':
      return 'deployment_ci';
  }
}

/** Понятное человеку описание статуса без внутреннего SLA-жаргона */
export function friendlyClientStatusText(status: TicketStatus): string {
  switch (status) {
    case 'new':
      return 'Ожидает подключения инженера';
    case 'in_progress':
      return 'Инженер работает над вопросом';
    case 'waiting_customer':
      return 'Инженер ждёт вашего ответа';
    case 'resolved':
      return 'Решение предложено — подтвердите результат';
    case 'closed':
      return 'Обращение решено и закрыто';
    case 'cancelled':
      return 'Отменено вами';
  }
}

export interface ClientChatFeedOptions {
  readonly ticket: SupportTicket;
  readonly replyDraft: string;
  readonly replyError: string | null;
  readonly reopenMode: boolean;
  readonly reopenReasonDraft: string;
  readonly ratingDraft: number;
  readonly isBusy: boolean;
  readonly compact?: boolean;
}

/**
 * Рендерит чистую переписку в виде современного мессенджера:
 * сообщения клиента — справа в акцентных баблах, ответы инженера — слева с аватаром BB.
 */
export function renderClientConversationBodyHtml(
  options: ClientChatFeedOptions
): string {
  const {
    ticket,
    replyDraft,
    replyError,
    reopenMode,
    reopenReasonDraft,
    ratingDraft,
    isBusy,
    compact = false,
  } = options;

  const isTerminal = STATUS_META[ticket.status].isTerminal;

  // Объединяем исходное описание и последующие сообщения в единый поток чата
  const allChatItems: readonly {
    readonly authorUsername: string;
    readonly isSupport: boolean;
    readonly body: string;
    readonly createdAt: string;
    readonly systemEvent?: string;
  }[] = [
    {
      authorUsername: ticket.authorUsername,
      isSupport: false,
      body: ticket.description,
      createdAt: ticket.createdAt,
    },
    ...ticket.messages
      .filter((m) => !m.isInternal)
      .map((m) => ({
        authorUsername: m.authorUsername,
        isSupport: m.authorRole === 'admin',
        body: m.body,
        createdAt: m.createdAt,
        systemEvent: m.systemEvent,
      })),
  ];

  const resolutionCardHtml =
    ticket.resolutionSummary && ticket.status === 'resolved'
      ? `
        <div class="hd-client-resolution-box">
          <div style="display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 0.88rem; color: var(--status-success); margin-bottom: 6px;">
            ${iconSvg('checkCircle', 16)}
            <span>Инженер предложил решение</span>
          </div>
          <div style="font-size: 0.88rem; line-height: 1.5; color: var(--text-primary); white-space: pre-wrap; margin-bottom: 12px;">${escapeHtml(ticket.resolutionSummary)}</div>

          ${
            reopenMode
              ? `
                <form id="hd-client-reopen-form" style="display: flex; flex-direction: column; gap: 8px;">
                  <input
                    type="text"
                    id="hd-transition-comment"
                    class="form-control"
                    style="font-size: 0.85rem; padding: 8px 11px;"
                    placeholder="Уточните, что ещё не работает (минимум 8 символов)..."
                    value="${escapeHtml(reopenReasonDraft)}"
                  />
                  ${replyError ? `<div class="hd-field-error">${escapeHtml(replyError)}</div>` : ''}
                  <div style="display: flex; gap: 8px;">
                    <button type="submit" class="btn btn-primary btn-sm" ${isBusy ? 'disabled' : ''}>Вернуть инженеру</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-hd-action="cancel-client-reopen" ${isBusy ? 'disabled' : ''}>Отмена</button>
                  </div>
                </form>
              `
              : `
                <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; padding-top: 10px; border-top: 1px solid var(--border-subtle);">
                  <div style="display: inline-flex; align-items: center; gap: 4px;">
                    <span style="font-size: 0.78rem; color: var(--text-secondary); margin-right: 4px;">Оценка:</span>
                    ${[1, 2, 3, 4, 5]
                      .map(
                        (star) => `
                          <button
                            type="button"
                            class="hd-star-btn ${star <= ratingDraft ? 'is-lit' : ''}"
                            data-hd-set-rating="${star}"
                            title="Оценить на ${star} из 5"
                          >
                            ${iconSvg('star', 15)}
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
                      ${iconSvg('check', 14)} Вопрос решён
                    </button>
                  </div>
                </div>
              `
          }
        </div>
      `
      : ticket.resolutionSummary && ticket.status === 'closed'
        ? `
          <div class="hd-client-resolution-box" style="opacity: 0.92;">
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 0.82rem; font-weight: 700; color: var(--status-success); margin-bottom: 4px;">
              <span style="display: inline-flex; align-items: center; gap: 6px;">${iconSvg('checkCircle', 15)} Решение подтверждено</span>
              ${ticket.satisfactionRating ? `<span>Оценка: ${ticket.satisfactionRating}/5</span>` : ''}
            </div>
            <div style="font-size: 0.85rem; color: var(--text-primary); white-space: pre-wrap;">${escapeHtml(ticket.resolutionSummary)}</div>
          </div>
        `
        : '';

  return `
    <div class="hd-messenger-feed ${compact ? 'hd-messenger-feed--compact' : ''}" id="hd-messenger-scroll">
      ${allChatItems
        .map((item) =>
          item.isSupport
            ? `
              <div class="hd-bubble-row hd-bubble-row--incoming">
                <div class="hd-support-badge-avatar">BB</div>
                <div class="hd-bubble-col">
                  <div class="hd-bubble hd-bubble--incoming">
                    <div class="hd-bubble-author">Поддержка ByteBurners</div>
                    <div class="hd-bubble-text">${escapeHtml(item.body)}</div>
                  </div>
                  <span class="hd-bubble-time">${escapeHtml(formatDateTimeRu(item.createdAt))}</span>
                </div>
              </div>
            `
            : `
              <div class="hd-bubble-row hd-bubble-row--outgoing">
                <div class="hd-bubble-col hd-bubble-col--outgoing">
                  <div class="hd-bubble hd-bubble--outgoing">
                    <div class="hd-bubble-text">${escapeHtml(item.body)}</div>
                  </div>
                  <span class="hd-bubble-time">${escapeHtml(formatDateTimeRu(item.createdAt))}</span>
                </div>
              </div>
            `
        )
        .join('')}

      ${resolutionCardHtml}
    </div>

    ${
      !isTerminal
        ? `
          <form class="hd-composer-bar" id="hd-reply-form">
            ${replyError && !reopenMode ? `<div class="hd-field-error" style="padding: 0 4px 4px;">${escapeHtml(replyError)}</div>` : ''}
            <div class="hd-composer-inner">
              <textarea
                id="hd-reply-textarea"
                rows="1"
                class="hd-composer-input"
                placeholder="${
                  ticket.status === 'waiting_customer'
                    ? 'Инженер ждёт вашего ответа — напишите сообщение...'
                    : 'Напишите сообщение в поддержку... (Enter — отправить)'
                }"
              >${escapeHtml(replyDraft)}</textarea>
              <button
                type="submit"
                class="hd-composer-send"
                title="Отправить сообщение"
                ${isBusy ? 'disabled' : ''}
              >
                ${isBusy ? '<span class="spinner" style="border-top-color:#fff;"></span>' : iconSvg('send', 16)}
              </button>
            </div>
          </form>
        `
        : `
          <div class="hd-composer-closed">
            Диалог завершён (${escapeHtml(STATUS_META[ticket.status].label.toLowerCase())}). Если возник новый вопрос — создайте новое обращение.
          </div>
        `
    }
  `;
}

/**
 * Лаконичный двухколоночный интерфейс вкладки «Поддержка» специально для обычного пользователя (`student`):
 * без админских SLA-метрик, таблиц, сортировок и технических блоков.
 */
export function renderClientSupportTabHtml(options: {
  readonly tickets: readonly SupportTicket[];
  readonly selectedTicket: SupportTicket | null;
  readonly scope: 'active' | 'done';
  readonly replyDraft: string;
  readonly replyError: string | null;
  readonly reopenMode: boolean;
  readonly reopenReasonDraft: string;
  readonly ratingDraft: number;
  readonly isLoading: boolean;
  readonly isBusy: boolean;
}): string {
  const {
    tickets,
    selectedTicket,
    scope,
    replyDraft,
    replyError,
    reopenMode,
    reopenReasonDraft,
    ratingDraft,
    isLoading,
    isBusy,
  } = options;

  const activeTickets = tickets.filter((t) => !STATUS_META[t.status].isTerminal);
  const doneTickets = tickets.filter((t) => STATUS_META[t.status].isTerminal);
  const displayed = scope === 'active' ? activeTickets : doneTickets;

  return `
    <div class="hd-client-layout">
      <!-- Левая колонка: простые диалоги пользователя -->
      <aside class="hd-client-sidebar">
        <div class="hd-client-sidebar-top">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px;">
            <strong style="font-size: 1rem; color: var(--text-heading);">Мои обращения</strong>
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
              Открытые <span class="explorer-seg-count">${activeTickets.length}</span>
            </button>
            <button
              type="button"
              class="explorer-seg-tab ${scope === 'done' ? 'active' : ''}"
              data-hd-client-scope="done"
              style="justify-content: center; padding: 6px 10px; font-size: 0.82rem;"
            >
              Архив <span class="explorer-seg-count">${doneTickets.length}</span>
            </button>
          </div>
        </div>

        <div class="hd-client-conv-list">
          ${
            isLoading && tickets.length === 0
              ? `<div style="display:flex;justify-content:center;padding:42px;"><div class="spinner spinner-lg"></div></div>`
              : displayed.length === 0
                ? `
                  <div style="padding: 36px 18px; text-align: center;">
                    <div style="color: var(--text-muted); margin-bottom: 8px; display: flex; justify-content: center;">
                      ${iconSvg('messageSquare', 30)}
                    </div>
                    <div style="font-weight: 600; font-size: 0.88rem; color: var(--text-heading); margin-bottom: 4px;">
                      ${scope === 'active' ? 'Нет открытых вопросов' : 'Архив пока пуст'}
                    </div>
                    <div class="text-muted" style="font-size: 0.8rem;">
                      ${scope === 'active' ? 'Нажмите «Новый вопрос», чтобы написать инженеру поддержки.' : 'Здесь будут храниться решённые обращения.'}
                    </div>
                  </div>
                `
                : displayed
                    .map((t) => {
                      const isSelected = selectedTicket?.id === t.id;
                      const publicMsgs = t.messages.filter((m) => !m.isInternal);
                      const lastText =
                        publicMsgs[publicMsgs.length - 1]?.body ?? t.description;
                      const needsAttention =
                        t.status === 'waiting_customer' || t.status === 'resolved';

                      return `
                        <button
                          type="button"
                          class="hd-client-conv-item ${isSelected ? 'is-active' : ''}"
                          data-hd-select-ticket="${escapeHtml(t.id)}"
                        >
                          <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; width: 100%;">
                            <span style="font-weight: 700; font-size: 0.9rem; color: var(--text-heading); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                              ${escapeHtml(t.title)}
                            </span>
                            ${
                              needsAttention
                                ? `<span class="hd-attention-dot" title="Требует вашего внимания"></span>`
                                : ''
                            }
                          </div>
                          <div style="font-size: 0.8rem; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; width: 100%;">
                            ${escapeHtml(lastText)}
                          </div>
                          <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px; width: 100%; margin-top: 2px;">
                            <span class="${statusBadgeClass(t.status)}" style="font-size: 0.7rem; padding: 2px 8px;">
                              ${escapeHtml(STATUS_META[t.status].label)}
                            </span>
                            <span style="font-size: 0.73rem; color: var(--text-muted);">
                              ${escapeHtml(formatResourceSummary(t.resource))}
                            </span>
                          </div>
                        </button>
                      `;
                    })
                    .join('')
          }
        </div>
      </aside>

      <!-- Правая колонка: чистый чат по выбранному обращению -->
      <section class="hd-client-chat-card">
        ${
          !selectedTicket
            ? `
              <div style="margin: auto; padding: 48px 24px; text-align: center; max-width: 420px;">
                <div class="hd-welcome-icon">${iconSvg('messageSquare', 26)}</div>
                <h3 style="margin: 14px 0 6px; font-size: 1.12rem; font-weight: 700; color: var(--text-heading);">
                  Поддержка ByteBurners
                </h3>
                <p class="text-muted" style="margin: 0 0 18px; line-height: 1.5;">
                  Поможем с настройкой виртуальных машин, баз данных, доменов, хранилища S3 и увеличением лимитов ресурсов.
                </p>
                <button type="button" class="btn btn-primary" data-hd-action="open-create">
                  ${iconSvg('plus', 16)} Написать в поддержку
                </button>
              </div>
            `
            : `
              <header class="hd-client-chat-header">
                <div style="min-width: 0;">
                  <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                    <h3 style="margin: 0; font-size: 1.06rem; font-weight: 700; color: var(--text-heading);">
                      ${escapeHtml(selectedTicket.title)}
                    </h3>
                    <span class="${statusBadgeClass(selectedTicket.status)}">
                      ${escapeHtml(friendlyClientStatusText(selectedTicket.status))}
                    </span>
                  </div>
                  <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 4px; font-size: 0.8rem; color: var(--text-secondary);">
                    <span style="font-family: var(--font-mono); color: var(--text-muted);">${escapeHtml(selectedTicket.code)}</span>
                    <span style="display: inline-flex; align-items: center; gap: 5px;">
                      ${iconSvg(resourceKindIcon(selectedTicket.resource.kind), 13)}
                      ${escapeHtml(formatResourceSummary(selectedTicket.resource))}
                    </span>
                  </div>
                </div>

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
                        Отменить вопрос
                      </button>
                    `
                    : ''
                }
              </header>

              ${renderClientConversationBodyHtml({
                ticket: selectedTicket,
                replyDraft,
                replyError,
                reopenMode,
                reopenReasonDraft,
                ratingDraft,
                isBusy,
              })}
            `
        }
      </section>
    </div>
  `;
}

/**
 * Упрощённая клиентская шторка создания вопроса (только 3 понятных поля без лишней инженерии).
 */
export function renderSimpleClientCreateDrawerHtml(options: {
  readonly isOpen: boolean;
  readonly resources: readonly HostingResourceRef[];
  readonly selectedResourceIndex: number;
  readonly customQuotaDelta: string;
  readonly isUrgent: boolean;
  readonly title: string;
  readonly description: string;
  readonly fieldErrors: readonly FieldValidationError[];
  readonly openSelectId: string | null;
  readonly isSubmitting: boolean;
}): string {
  if (!options.isOpen) return '';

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
    })
  );

  const findErr = (f: FieldValidationError['field']): string | null =>
    options.fieldErrors.find((e) => e.field === f)?.message ?? null;

  const titleErr = findErr('title');
  const descErr = findErr('description');
  const resErr = findErr('resource');

  return `
    <div class="slide-over-overlay" id="hd-create-backdrop" role="dialog" aria-modal="true">
      <div class="slide-over-content" style="max-width: 480px;">
        <div class="slide-over-header">
          <div>
            <h2>Написать в поддержку</h2>
            <div class="text-muted" style="font-size: 0.8rem; margin-top: 2px;">
              Ответ инженера придёт прямо в чат панели
            </div>
          </div>
          <button type="button" class="btn-close" data-hd-action="close-create" ${options.isSubmitting ? 'disabled' : ''}>
            ${iconSvg('x', 18)}
          </button>
        </div>

        <form id="hd-create-form" novalidate style="display: flex; flex-direction: column; flex: 1 1 0%; min-height: 0; overflow: hidden;">
          <div class="slide-over-body">
            <div class="input-group">
              <label class="input-label">С чем связан вопрос</label>
              ${renderCustomSelectHtml({
                id: 'create-resource',
                value: String(options.selectedResourceIndex),
                items: resourceItems,
                openSelectId: options.openSelectId,
                invalid: Boolean(resErr),
              })}
              ${resErr ? `<div class="hd-field-error">${escapeHtml(resErr)}</div>` : ''}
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
      </div>
    </div>
  `;
}
