import {
  CATEGORY_META,
  PRIORITY_META,
  STATUS_META,
  formatResourceSummary,
} from '../domain/metadata.ts';
import { evaluateTicketSla, formatDurationRu } from '../domain/sla.ts';
import {
  MIN_RESOLUTION_LENGTH,
  getAvailableTransitions,
  type TransitionRule,
} from '../domain/stateMachine.ts';
import type {
  FieldValidationError,
  HelpDeskActor,
  SupportTicket,
  TicketPriority,
  TicketStatus,
} from '../types/helpdesk.ts';
import {
  escapeHtml,
  formatDateTimeRu,
  resourceKindIcon,
  slaBadgeClass,
  slaProgressClass,
  statusBadgeClass,
} from './dom.ts';
import { iconSvg } from './icons.ts';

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
    <form id="hd-transition-form" style="margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--border-subtle);">
      <div style="font-size: 0.84rem; font-weight: 700; color: var(--text-heading); margin-bottom: 10px;">
        Перевод статуса: ${escapeHtml(STATUS_META[rule.from].label)} → ${escapeHtml(STATUS_META[rule.to].label)}
      </div>

      ${
        rule.requiresResolution
          ? `
            <div class="input-group" style="margin-bottom: 12px;">
              <label class="input-label" for="hd-resolution-input">
                Описание решения инженера (не менее ${MIN_RESOLUTION_LENGTH} символов)
              </label>
              <textarea
                id="hd-resolution-input"
                rows="3"
                class="form-control ${resolutionErr ? 'hd-form-control-invalid' : ''}"
                placeholder="Укажите причину неисправности и выполненные действия"
              >${escapeHtml(draft.resolutionDraft)}</textarea>
              ${resolutionErr ? `<div class="hd-field-error">${escapeHtml(resolutionErr)}</div>` : ''}
            </div>
          `
          : ''
      }

      ${
        isClosing
          ? `
            <div class="input-group" style="margin-bottom: 12px; max-width: 240px;">
              <label class="input-label" for="hd-rating-select">Оценка решения</label>
              <select id="hd-rating-select" class="form-control">
                ${[5, 4, 3, 2, 1]
                  .map(
                    (n) =>
                      `<option value="${n}" ${draft.ratingDraft === n ? 'selected' : ''}>${n} из 5</option>`
                  )
                  .join('')}
              </select>
            </div>
          `
          : ''
      }

      <div class="input-group" style="margin-bottom: 12px;">
        <label class="input-label" for="hd-transition-comment">
          ${rule.requiresCommentOnReopen ? 'Причина возврата обращения в работу (минимум 8 символов)' : 'Комментарий к переходу (необязательно)'}
        </label>
        <input
          type="text"
          id="hd-transition-comment"
          class="form-control ${commentErr ? 'hd-form-control-invalid' : ''}"
          placeholder="${rule.requiresCommentOnReopen ? 'Уточните, что именно продолжает работать некорректно' : 'Примечание для журнала переходов'}"
          value="${escapeHtml(draft.transitionCommentDraft)}"
        />
        ${commentErr ? `<div class="hd-field-error">${escapeHtml(commentErr)}</div>` : ''}
        ${statusErr ? `<div class="hd-field-error">${escapeHtml(statusErr)}</div>` : ''}
      </div>

      <div style="display: flex; gap: 8px; align-items: center;">
        <button type="submit" class="btn btn-primary btn-sm" ${isBusy ? 'disabled' : ''}>
          ${isBusy ? '<span class="spinner"></span> Сохранение...' : escapeHtml(rule.actionLabel)}
        </button>
        <button type="button" class="btn btn-secondary btn-sm" data-hd-action="cancel-transition" ${isBusy ? 'disabled' : ''}>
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
      <div class="glass-card" style="text-align: center; padding: 54px 20px;">
        <div style="color: var(--text-muted); margin-bottom: 12px; display: flex; justify-content: center;">
          ${iconSvg('messageSquare', 42)}
        </div>
        <h3 class="section-title" style="justify-content: center;">Обращение не выбрано</h3>
        <p class="text-muted">Выберите обращение в списке слева или создайте новое.</p>
      </div>
    `;
  }

  const statusMeta = STATUS_META[ticket.status];
  const prioMeta = PRIORITY_META[ticket.priority];
  const catMeta = CATEGORY_META[ticket.category];
  const sla = evaluateTicketSla(ticket, nowMs);
  const fillWidth = Math.min(100, Math.max(3, sla.usedPercent));

  const availableTransitions = getAvailableTransitions(ticket, actor);
  const activeRule = draft.pendingTransitionTo
    ? availableTransitions.find((r) => r.to === draft.pendingTransitionTo) ?? null
    : null;

  const replyBodyErr = !activeRule
    ? findFieldError(draft.fieldErrors, 'messageBody')
    : null;

  const prioBadgeCls =
    prioMeta.tone === 'danger'
      ? 'badge badge-danger'
      : prioMeta.tone === 'warning'
        ? 'badge badge-warning'
        : prioMeta.tone === 'info'
          ? 'badge badge-info'
          : 'badge';

  return `
    <div class="glass-card">
      <!-- Шапка карточки обращения -->
      <div style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 12px; margin-bottom: 14px;">
        <div style="flex: 1; min-width: 260px;">
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 6px;">
            <span style="font-family: var(--font-mono); font-size: 0.82rem; font-weight: 700; color: var(--accent-primary);">
              ${escapeHtml(ticket.code)}
            </span>
            <span class="${statusBadgeClass(ticket.status)}">${escapeHtml(statusMeta.label)}</span>
            <span class="${prioBadgeCls}">Приоритет: ${escapeHtml(prioMeta.label)}</span>
            <span class="badge">${escapeHtml(catMeta.label)}</span>
          </div>
          <h3 style="margin: 0; font-size: 1.15rem; font-weight: 700; color: var(--text-heading); letter-spacing: -0.2px;">
            ${escapeHtml(ticket.title)}
          </h3>
        </div>

        <div style="display: flex; gap: 6px; flex-wrap: wrap;">
          ${availableTransitions
            .map((tr) => {
              const btnCls =
                tr.to === 'in_progress' || tr.to === 'resolved' || tr.to === 'closed'
                  ? 'btn btn-primary btn-sm'
                  : tr.to === 'cancelled'
                    ? 'btn btn-danger btn-sm'
                    : 'btn btn-secondary btn-sm';
              return `
                <button
                  type="button"
                  class="${btnCls}"
                  data-hd-transition-to="${tr.to}"
                  ${isBusy ? 'disabled' : ''}
                >
                  ${escapeHtml(tr.actionLabel)}
                </button>
              `;
            })
            .join('')}
        </div>
      </div>

      ${activeRule ? renderPendingTransitionForm(activeRule, draft, isBusy) : ''}

      <!-- Индикатор SLA на базе нативного .progress-track -->
      <div style="padding: 12px 14px; border: 1px solid var(--border-subtle); border-radius: var(--radius-md); background: var(--bg-body); margin: 14px 0;">
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 8px;">
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <span class="${slaBadgeClass(sla.state)}">${iconSvg('clock', 12)} ${escapeHtml(sla.label)}</span>
            <span style="font-size: 0.84rem; font-weight: 600; color: var(--text-primary);">
              ${escapeHtml(sla.detailText)}
            </span>
          </div>
          <span class="text-muted" style="font-family: var(--font-mono); font-size: 0.76rem;">
            Дедлайн: ${escapeHtml(formatDateTimeRu(sla.effectiveDeadlineIso))}${
              sla.pausedDurationMs > 0
                ? ` · пауза ${escapeHtml(formatDurationRu(sla.pausedDurationMs))}`
                : ''
            }
          </span>
        </div>
        <div class="progress-track">
          <div class="${slaProgressClass(sla.state)}" style="width: ${fillWidth}%;"></div>
        </div>
      </div>

      <!-- Сводка ресурса и параметров -->
      <div class="hd-meta-strip">
        <div>
          <span class="hd-meta-label">Ресурс инфраструктуры</span>
          <span class="hd-meta-value">
            ${iconSvg(resourceKindIcon(ticket.resource.kind), 14)}
            ${escapeHtml(formatResourceSummary(ticket.resource))}
          </span>
        </div>
        <div>
          <span class="hd-meta-label">Автор</span>
          <span class="hd-meta-value">${iconSvg('user', 14)} ${escapeHtml(ticket.authorUsername)}</span>
        </div>
        <div>
          <span class="hd-meta-label">Ответственный</span>
          <span class="hd-meta-value">${iconSvg('shield', 14)} ${escapeHtml(ticket.assigneeUsername ?? 'Не назначен')}</span>
        </div>
        <div>
          <span class="hd-meta-label">Создано / обновлено</span>
          <span class="hd-meta-value" style="font-family: var(--font-mono); font-size: 0.78rem; font-weight: 500;">
            ${escapeHtml(formatDateTimeRu(ticket.createdAt))}
          </span>
        </div>
      </div>

      ${
        ticket.tags.length > 0
          ? `<div style="display: flex; gap: 6px; flex-wrap: wrap; margin-top: 10px;">
              ${ticket.tags.map((t) => `<span class="badge" style="font-family: var(--font-mono);">${escapeHtml(t)}</span>`).join('')}
             </div>`
          : ''
      }

      <!-- Компактная строка триажа (только для администратора) -->
      ${
        actor.role === 'admin' && !statusMeta.isTerminal
          ? `
            <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--border-subtle);">
              <span class="text-muted" style="font-size: 0.82rem; font-weight: 600;">Параметры обработки (SLA и исполнитель)</span>
              <div style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center;">
                <select id="hd-triage-priority" class="form-control" style="width: auto; padding: 6px 32px 6px 10px; font-size: 0.82rem;">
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
                  class="form-control"
                  style="width: 155px; padding: 6px 10px; font-size: 0.82rem;"
                  placeholder="Логин инженера"
                  value="${escapeHtml(ticket.assigneeUsername ?? actor.username)}"
                />
                <button type="button" class="btn btn-secondary btn-sm" data-hd-action="save-triage" ${isBusy ? 'disabled' : ''}>
                  Сохранить
                </button>
              </div>
            </div>
          `
          : ''
      }

      <hr class="hd-section-divider" />

      <!-- Резолюция инженера (если вынесена) -->
      ${
        ticket.resolutionSummary
          ? `
            <div class="alert alert-success" style="margin-bottom: 16px;">
              <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 4px;">
                <strong style="display: inline-flex; align-items: center; gap: 6px;">
                  ${iconSvg('checkCircle', 15)} Решение инженера поддержки
                </strong>
                ${
                  ticket.satisfactionRating !== null
                    ? `<span class="badge badge-success">${iconSvg('star', 12)} Оценка: ${ticket.satisfactionRating}/5</span>`
                    : ''
                }
              </div>
              <div style="color: var(--text-primary); white-space: pre-wrap;">${escapeHtml(ticket.resolutionSummary)}</div>
            </div>
          `
          : ''
      }

      <!-- Исходное описание и лента сообщений -->
      <div class="section-title" style="font-size: 0.95rem; margin-bottom: 12px;">
        ${iconSvg('messageSquare', 16)} Переписка по обращению (${ticket.messages.length + 1})
      </div>

      <div class="hd-message-list">
        <div class="hd-message-card">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 0.78rem; color: var(--text-secondary);">
            <span style="display: inline-flex; align-items: center; gap: 6px;">
              <strong>${escapeHtml(ticket.authorUsername)}</strong>
              <span class="badge">Описание проблемы</span>
            </span>
            <span style="font-family: var(--font-mono);">${escapeHtml(formatDateTimeRu(ticket.createdAt))}</span>
          </div>
          <div class="hd-message-body">${escapeHtml(ticket.description)}</div>
        </div>

        ${ticket.messages
          .map(
            (msg) => `
              <div class="hd-message-card ${
                msg.isInternal
                  ? 'hd-message-card--internal'
                  : msg.authorRole === 'admin'
                    ? 'hd-message-card--engineer'
                    : ''
              }">
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 0.78rem; color: var(--text-secondary);">
                  <span style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                    <strong>${escapeHtml(msg.authorUsername)}</strong>
                    <span class="${msg.authorRole === 'admin' ? 'badge badge-info' : 'badge'}">
                      ${msg.authorRole === 'admin' ? 'Поддержка' : 'Клиент'}
                    </span>
                    ${
                      msg.isInternal
                        ? `<span class="badge badge-warning">${iconSvg('lock', 11)} Внутренняя заметка</span>`
                        : ''
                    }
                    ${
                      msg.systemEvent
                        ? `<span class="badge">${escapeHtml(msg.systemEvent)}</span>`
                        : ''
                    }
                  </span>
                  <span style="font-family: var(--font-mono);">${escapeHtml(formatDateTimeRu(msg.createdAt))}</span>
                </div>
                <div class="hd-message-body">${escapeHtml(msg.body)}</div>
              </div>
            `
          )
          .join('')}
      </div>

      <!-- Форма нового сообщения -->
      ${
        !statusMeta.isTerminal
          ? `
            <form id="hd-reply-form" style="margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--border-subtle);">
              ${
                actor.role === 'student' && ticket.status === 'waiting_customer'
                  ? `<div class="alert alert-warning" style="margin-bottom: 12px;">
                      Инженер ожидает вашего уточнения. После отправки ответа обращение автоматически вернётся в статус «В работе».
                     </div>`
                  : ''
              }
              <div class="input-group" style="margin-bottom: 10px;">
                <textarea
                  id="hd-reply-textarea"
                  rows="3"
                  class="form-control ${replyBodyErr ? 'hd-form-control-invalid' : ''}"
                  placeholder="${
                    draft.replyIsInternal
                      ? 'Текст внутренней инженерной заметки (скрыта от клиента)...'
                      : 'Напишите сообщение по обращению...'
                  }"
                >${escapeHtml(draft.replyBodyDraft)}</textarea>
                ${replyBodyErr ? `<div class="hd-field-error">${escapeHtml(replyBodyErr)}</div>` : ''}
              </div>

              <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
                ${
                  actor.role === 'admin'
                    ? `<label style="display: inline-flex; align-items: center; gap: 7px; font-size: 0.82rem; color: var(--text-secondary); cursor: pointer;">
                        <input type="checkbox" id="hd-reply-internal" style="accent-color: var(--accent-primary);" ${draft.replyIsInternal ? 'checked' : ''} />
                        Внутренняя заметка (видна только администраторам)
                       </label>`
                    : `<span></span>`
                }
                <button type="submit" class="btn btn-primary btn-sm" ${isBusy ? 'disabled' : ''}>
                  ${isBusy ? '<span class="spinner"></span> Отправка...' : `${iconSvg('send', 14)} ${draft.replyIsInternal ? 'Сохранить заметку' : 'Отправить'}`}
                </button>
              </div>
            </form>
          `
          : ''
      }

      <!-- Таблица аудита переходов статусов -->
      ${
        ticket.history.length > 0
          ? `
            <hr class="hd-section-divider" />
            <div class="stat-box-title" style="margin-bottom: 8px;">История переходов статуса (${ticket.history.length})</div>
            <div class="table-responsive">
              <table class="table">
                <thead>
                  <tr>
                    <th>Время</th>
                    <th>Пользователь</th>
                    <th>Переход</th>
                    <th>Примечание</th>
                  </tr>
                </thead>
                <tbody>
                  ${ticket.history
                    .map(
                      (h) => `
                        <tr>
                          <td style="font-family: var(--font-mono); font-size: 0.76rem; color: var(--text-secondary); white-space: nowrap;">
                            ${escapeHtml(formatDateTimeRu(h.changedAt))}
                          </td>
                          <td style="font-weight: 600;">${escapeHtml(h.changedBy)}</td>
                          <td>${escapeHtml(STATUS_META[h.fromStatus].label)} → ${escapeHtml(STATUS_META[h.toStatus].label)}</td>
                          <td class="text-muted">${escapeHtml(h.note ?? '—')}</td>
                        </tr>
                      `
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          `
          : ''
      }
    </div>
  `;
}
