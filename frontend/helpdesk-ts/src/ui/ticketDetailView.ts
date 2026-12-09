import {
  CATEGORY_META,
  PRIORITY_META,
  STATUS_META,
  formatResourceSummary,
} from '../domain/metadata';
import { evaluateTicketSla, formatDurationRu } from '../domain/sla';
import {
  MIN_RESOLUTION_LENGTH,
  getAvailableTransitions,
  type TransitionRule,
} from '../domain/stateMachine';
import type {
  FieldValidationError,
  HelpDeskActor,
  SupportTicket,
  TicketPriority,
  TicketStatus,
} from '../types/helpdesk';
import { escapeHtml, formatDateTimeRu, slaToneClass } from './dom';

export interface DetailUiDraftState {
  readonly pendingTransitionTo: TicketStatus | null;
  readonly resolutionDraft: string;
  readonly transitionCommentDraft: string;
  readonly ratingDraft: number;
  readonly replyBodyDraft: string;
  readonly replyIsInternal: boolean;
  readonly fieldErrors: readonly FieldValidationError[];
}

function findFieldError(
  errors: readonly FieldValidationError[],
  field: FieldValidationError['field']
): string | null {
  return errors.find((e) => e.field === field)?.message ?? null;
}

function renderPendingTransitionForm(
  rule: TransitionRule,
  draft: DetailUiDraftState,
  isBusy: boolean
): string {
  const resolutionErr = findFieldError(draft.fieldErrors, 'resolutionSummary');
  const commentErr = findFieldError(draft.fieldErrors, 'messageBody');
  const statusErr = findFieldError(draft.fieldErrors, 'status');

  const isClosing = rule.to === 'closed';

  return `
    <form class="hd-transition-form" id="hd-transition-form">
      <div style="font-size:0.82rem;font-weight:700;color:var(--hd-text-heading);">
        Подтверждение перехода: «${escapeHtml(STATUS_META[rule.from].label)}» → «${escapeHtml(STATUS_META[rule.to].label)}»
      </div>

      ${
        rule.requiresResolution
          ? `
            <div class="hd-form-field">
              <label class="hd-label" for="hd-resolution-input">
                Итоговое решение инженера (обязательно, не менее ${MIN_RESOLUTION_LENGTH} символов) *
              </label>
              <textarea
                id="hd-resolution-input"
                class="hd-textarea ${resolutionErr ? 'hd-textarea--invalid' : ''}"
                placeholder="Опишите выполненные действия и результат проверки..."
              >${escapeHtml(draft.resolutionDraft)}</textarea>
              ${resolutionErr ? `<span class="hd-field-error">${escapeHtml(resolutionErr)}</span>` : ''}
            </div>
          `
          : ''
      }

      ${
        isClosing
          ? `
            <div class="hd-form-field">
              <label class="hd-label" for="hd-rating-select">Оценка работы техподдержки (1–5)</label>
              <select id="hd-rating-select" class="hd-select" style="max-width:220px;">
                ${[5, 4, 3, 2, 1]
                  .map(
                    (n) =>
                      `<option value="${n}" ${draft.ratingDraft === n ? 'selected' : ''}>${'★'.repeat(n)} (${n}/5)</option>`
                  )
                  .join('')}
              </select>
            </div>
          `
          : ''
      }

      <div class="hd-form-field">
        <label class="hd-label" for="hd-transition-comment">
          ${rule.requiresCommentOnReopen ? 'Причина возврата обращения в работу (минимум 8 символов) *' : 'Комментарий к смене статуса (необязательно)'}
        </label>
        <input
          type="text"
          id="hd-transition-comment"
          class="hd-input ${commentErr ? 'hd-input--invalid' : ''}"
          placeholder="${rule.requiresCommentOnReopen ? 'Уточните, что именно продолжает работать некорректно...' : 'Краткое примечание в историю...'}"
          value="${escapeHtml(draft.transitionCommentDraft)}"
        />
        ${commentErr ? `<span class="hd-field-error">${escapeHtml(commentErr)}</span>` : ''}
        ${statusErr ? `<span class="hd-field-error">${escapeHtml(statusErr)}</span>` : ''}
      </div>

      <div class="hd-actions-row">
        <button type="submit" class="hd-btn hd-btn--primary hd-btn--sm" ${isBusy ? 'disabled' : ''}>
          ${isBusy ? '<span class="hd-spinner"></span> Сохранение...' : escapeHtml(rule.actionLabel)}
        </button>
        <button type="button" class="hd-btn hd-btn--sm" data-hd-action="cancel-transition" ${isBusy ? 'disabled' : ''}>
          Отмена
        </button>
      </div>
    </form>
  `;
}

export function renderTicketDetailPaneHtml(options: {
  readonly ticket: SupportTicket | null;
  readonly actor: HelpDeskActor;
  readonly draft: DetailUiDraftState;
  readonly isBusy: boolean;
  readonly nowMs: number;
}): string {
  const { ticket, actor, draft, isBusy, nowMs } = options;

  if (!ticket) {
    return `
      <section class="hd-detail-pane">
        <div class="hd-empty">
          <strong>Выберите обращение из списка слева</strong>
          <span>Здесь отобразятся параметры ресурса хостинга, таймер SLA, допустимые переходы статусов и история диалога.</span>
        </div>
      </section>
    `;
  }

  const statusMeta = STATUS_META[ticket.status];
  const prioMeta = PRIORITY_META[ticket.priority];
  const catMeta = CATEGORY_META[ticket.category];
  const sla = evaluateTicketSla(ticket, nowMs);
  const slaTone = slaToneClass(sla.state);
  const fillWidth = Math.min(100, Math.max(4, sla.usedPercent));

  const availableTransitions = getAvailableTransitions(ticket, actor);
  const activeRule = draft.pendingTransitionTo
    ? availableTransitions.find((r) => r.to === draft.pendingTransitionTo) ?? null
    : null;

  const replyBodyErr = !activeRule
    ? findFieldError(draft.fieldErrors, 'messageBody')
    : null;

  return `
    <section class="hd-detail-pane" aria-label="Карточка обращения #${escapeHtml(ticket.code)}">
      <header class="hd-detail-head">
        <div class="hd-row-top">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="hd-code" style="font-size:0.9rem;">#${escapeHtml(ticket.code)}</span>
            <span class="hd-badge hd-badge--${statusMeta.tone}">${escapeHtml(statusMeta.label)}</span>
            <span class="hd-badge hd-badge--${prioMeta.tone}">Приоритет: ${escapeHtml(prioMeta.label)}</span>
            <span class="hd-badge hd-badge--neutral">${escapeHtml(catMeta.label)}</span>
          </div>
          <span style="font-size:0.76rem;color:var(--hd-text-muted);font-family:var(--hd-font-mono);">
            Создано: ${escapeHtml(formatDateTimeRu(ticket.createdAt))}
          </span>
        </div>

        <h3 class="hd-detail-title">${escapeHtml(ticket.title)}</h3>

        ${
          ticket.tags.length > 0
            ? `<div style="display:flex;gap:6px;flex-wrap:wrap;">
                ${ticket.tags.map((t) => `<span class="hd-badge hd-badge--neutral hd-badge--mono">#${escapeHtml(t)}</span>`).join('')}
               </div>`
            : ''
        }
      </header>

      <!-- SLA-индикатор -->
      <div class="hd-sla-box">
        <div class="hd-row-top">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="hd-badge hd-badge--${slaTone}">${escapeHtml(sla.label)}</span>
            <span style="font-size:0.82rem;font-weight:600;color:var(--hd-text-primary);">${escapeHtml(sla.detailText)}</span>
          </div>
          <span style="font-size:0.75rem;color:var(--hd-text-muted);font-family:var(--hd-font-mono);">
            Дедлайн: ${escapeHtml(formatDateTimeRu(sla.effectiveDeadlineIso))}
            ${sla.pausedDurationMs > 0 ? ` · Накопленная пауза: ${escapeHtml(formatDurationRu(sla.pausedDurationMs))}` : ''}
          </span>
        </div>
        <div class="hd-sla-track" role="progressbar" aria-valuenow="${Math.min(100, sla.usedPercent)}" aria-valuemin="0" aria-valuemax="100">
          <div class="hd-sla-fill hd-sla-fill--${slaTone}" style="width:${fillWidth}%"></div>
        </div>
      </div>

      <!-- Сведения о привязанном ресурсе и участниках -->
      <div class="hd-meta-grid">
        <div class="hd-meta-item">
          <span class="hd-meta-key">Затронутый ресурс хостинга</span>
          <span class="hd-meta-val">${escapeHtml(formatResourceSummary(ticket.resource))}</span>
        </div>
        <div class="hd-meta-item">
          <span class="hd-meta-key">Автор обращения</span>
          <span class="hd-meta-val">${escapeHtml(ticket.authorUsername)}</span>
        </div>
        <div class="hd-meta-item">
          <span class="hd-meta-key">Ответственный инженер</span>
          <span class="hd-meta-val">${escapeHtml(ticket.assigneeUsername ?? 'Не назначен')}</span>
        </div>
        <div class="hd-meta-item">
          <span class="hd-meta-key">Последнее обновление</span>
          <span class="hd-meta-val">${escapeHtml(formatDateTimeRu(ticket.updatedAt))}</span>
        </div>
      </div>

      <!-- Панель триажа приоритета и назначения (доступна только администратору) -->
      ${
        actor.role === 'admin' && !statusMeta.isTerminal
          ? `
            <div class="hd-actions-box">
              <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">
                <span style="font-size:0.78rem;font-weight:700;text-transform:uppercase;color:var(--hd-text-secondary);">
                  Инженерный триаж и SLA-приоритет
                </span>
                <div class="hd-actions-row">
                  <select id="hd-triage-priority" class="hd-select" style="width:auto;" aria-label="Приоритет SLA">
                    ${(Object.keys(PRIORITY_META) as TicketPriority[])
                      .map(
                        (pr) =>
                          `<option value="${pr}" ${ticket.priority === pr ? 'selected' : ''}>Приоритет: ${escapeHtml(PRIORITY_META[pr].label)}</option>`
                      )
                      .join('')}
                  </select>
                  <input
                    type="text"
                    id="hd-triage-assignee"
                    class="hd-input"
                    style="width:170px;"
                    placeholder="Инженер (login)"
                    value="${escapeHtml(ticket.assigneeUsername ?? actor.username)}"
                  />
                  <button type="button" class="hd-btn hd-btn--sm" data-hd-action="save-triage" ${isBusy ? 'disabled' : ''}>
                    Применить триаж
                  </button>
                </div>
              </div>
            </div>
          `
          : ''
      }

      <!-- Исходное описание проблемы -->
      <div class="hd-msg">
        <div class="hd-msg-head">
          <span><strong>Исходное описание</strong> · ${escapeHtml(ticket.authorUsername)}</span>
          <span>${escapeHtml(formatDateTimeRu(ticket.createdAt))}</span>
        </div>
        <div class="hd-msg-body">${escapeHtml(ticket.description)}</div>
      </div>

      <!-- Зафиксированное решение инженера -->
      ${
        ticket.resolutionSummary
          ? `
            <div class="hd-resolution-card">
              <div class="hd-row-top">
                <span class="hd-resolution-title">Зафиксированное решение инженера</span>
                ${
                  ticket.satisfactionRating !== null
                    ? `<span class="hd-badge hd-badge--success">Оценка клиента: ${'★'.repeat(ticket.satisfactionRating)} (${ticket.satisfactionRating}/5)</span>`
                    : ''
                }
              </div>
              <div class="hd-msg-body">${escapeHtml(ticket.resolutionSummary)}</div>
            </div>
          `
          : ''
      }

      <!-- Управление жизненным циклом статусов (State Machine) -->
      <div class="hd-actions-box">
        <div class="hd-row-top">
          <span style="font-size:0.78rem;font-weight:700;text-transform:uppercase;color:var(--hd-text-secondary);">
            Доступные переходы статуса (${actor.role === 'admin' ? 'Роль: Администратор' : 'Роль: Клиент'})
          </span>
          <span style="font-size:0.75rem;color:var(--hd-text-muted);">${escapeHtml(statusMeta.shortHint)}</span>
        </div>

        ${
          availableTransitions.length > 0
            ? `
              <div class="hd-actions-row">
                ${availableTransitions
                  .map((tr) => {
                    const btnVariant =
                      tr.to === 'resolved' || tr.to === 'closed'
                        ? 'hd-btn--success'
                        : tr.to === 'cancelled'
                          ? 'hd-btn--danger'
                          : tr.to === 'in_progress'
                            ? 'hd-btn--primary'
                            : '';
                    return `
                      <button
                        type="button"
                        class="hd-btn hd-btn--sm ${btnVariant}"
                        data-hd-transition-to="${tr.to}"
                        ${isBusy ? 'disabled' : ''}
                      >
                        ${escapeHtml(tr.actionLabel)}
                      </button>
                    `;
                  })
                  .join('')}
              </div>
            `
            : `<span style="font-size:0.8rem;color:var(--hd-text-muted);">Для вашей роли в текущем статусе «${escapeHtml(statusMeta.label)}» прямых переходов нет.</span>`
        }

        ${activeRule ? renderPendingTransitionForm(activeRule, draft, isBusy) : ''}
      </div>

      <!-- Диалог сообщений и внутренних заметок -->
      <div class="hd-thread">
        <div style="font-size:0.8rem;font-weight:700;text-transform:uppercase;color:var(--hd-text-secondary);">
          Диалог по обращению (${ticket.messages.length})
        </div>

        ${
          ticket.messages.length === 0
            ? `<div style="font-size:0.82rem;color:var(--hd-text-muted);">Сообщений в переписке пока нет.</div>`
            : ticket.messages
                .map(
                  (msg) => `
                    <article class="hd-msg ${msg.isInternal ? 'hd-msg--internal' : msg.authorRole === 'admin' ? 'hd-msg--admin' : ''}">
                      <div class="hd-msg-head">
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                          <strong>${escapeHtml(msg.authorUsername)}</strong>
                          <span class="hd-badge hd-badge--${msg.authorRole === 'admin' ? 'info' : 'neutral'}">
                            ${msg.authorRole === 'admin' ? 'Инженер поддержки' : 'Клиент'}
                          </span>
                          ${
                            msg.isInternal
                              ? `<span class="hd-badge hd-badge--warning">Внутренняя заметка (скрыта от клиента)</span>`
                              : ''
                          }
                          ${
                            msg.systemEvent
                              ? `<span class="hd-badge hd-badge--neutral">${escapeHtml(msg.systemEvent)}</span>`
                              : ''
                          }
                        </div>
                        <span>${escapeHtml(formatDateTimeRu(msg.createdAt))}</span>
                      </div>
                      <div class="hd-msg-body">${escapeHtml(msg.body)}</div>
                    </article>
                  `
                )
                .join('')
        }
      </div>

      <!-- Форма отправки сообщения -->
      ${
        !statusMeta.isTerminal
          ? `
            <form class="hd-reply-box" id="hd-reply-form">
              ${
                actor.role === 'student' && ticket.status === 'waiting_customer'
                  ? `<div class="hd-banner hd-banner--warning">
                      <span>Инженер ожидает вашего ответа. После отправки сообщения обращение автоматически вернётся в статус <strong>«В работе»</strong>, а таймер SLA возобновится.</span>
                     </div>`
                  : ''
              }
              <textarea
                id="hd-reply-textarea"
                class="hd-textarea ${replyBodyErr ? 'hd-textarea--invalid' : ''}"
                placeholder="${draft.replyIsInternal ? 'Внутренняя инженерная заметка (видна только администраторам)...' : 'Введите ответ по обращению (для проверки отказа сети можно добавить [FAIL])...'}"
              >${escapeHtml(draft.replyBodyDraft)}</textarea>
              ${replyBodyErr ? `<span class="hd-field-error">${escapeHtml(replyBodyErr)}</span>` : ''}

              <div class="hd-row-top" style="flex-wrap:wrap;">
                ${
                  actor.role === 'admin'
                    ? `<label style="display:inline-flex;align-items:center;gap:7px;font-size:0.8rem;cursor:pointer;color:var(--hd-text-secondary);">
                        <input type="checkbox" id="hd-reply-internal" ${draft.replyIsInternal ? 'checked' : ''} />
                        Скрытая инженерная заметка (не видна клиенту)
                       </label>`
                    : `<span></span>`
                }
                <button type="submit" class="hd-btn hd-btn--primary" ${isBusy ? 'disabled' : ''}>
                  ${isBusy ? '<span class="hd-spinner"></span> Отправка...' : draft.replyIsInternal ? 'Сохранить заметку' : 'Отправить сообщение'}
                </button>
              </div>
            </form>
          `
          : ''
      }

      <!-- Журнал переходов статуса -->
      ${
        ticket.history.length > 0
          ? `
            <div class="hd-history-list">
              <strong style="color:var(--hd-text-primary);">Журнал переходов статуса (${ticket.history.length}):</strong>
              ${ticket.history
                .map(
                  (h) => `
                    <div>
                      <span style="font-family:var(--hd-font-mono);">${escapeHtml(formatDateTimeRu(h.changedAt))}</span>
                      · <strong>${escapeHtml(h.changedBy)}</strong>:
                      «${escapeHtml(STATUS_META[h.fromStatus].label)}» → «${escapeHtml(STATUS_META[h.toStatus].label)}»
                      ${h.note ? `(${escapeHtml(h.note)})` : ''}
                    </div>
                  `
                )
                .join('')}
            </div>
          `
          : ''
      }
    </section>
  `;
}
