import {
  CATEGORY_META,
  PRIORITY_META,
  STATUS_META,
  formatResourceLiveSublabel,
  formatResourceSummary,
  getCategoryTabLabel,
  getServiceNavigationLabel,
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
  HostingResourceRef,
  SupportSpecialist,
  SupportTicket,
  TicketPriority,
  TicketStatus,
} from '../types/helpdesk.ts';
import { renderCustomSelectHtml, type SelectOptionItem } from './customSelect.ts';
import {
  escapeHtml,
  formatDateTimeRu,
  formatSpecialistLoadSublabel,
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
  readonly triagePriorityDraft: TicketPriority | null;
  readonly triageAssigneeDraft: string | null;
  readonly replyBodyDraft: string;
  readonly replyIsInternal: boolean;
  readonly confirmDelete: boolean;
  readonly fieldErrors: readonly FieldValidationError[];
}

function findFieldError(
  errors: readonly FieldValidationError[],
  field: FieldValidationError['field']
): string | null {
  return errors.find((e) => e.field === field)?.message ?? null;
}

function initialsOf(username: string): string {
  const clean = username.trim().replace(/[^a-zа-яё0-9_-]/gi, '');
  if (!clean) return 'BB';
  const parts = clean.split(/[_-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

/** Визуальный 4-шаговый пайплайн жизненного цикла тикета */
function renderLifecyclePipelineHtml(status: TicketStatus): string {
  if (status === 'cancelled') {
    return `
      <div class="alert alert-warning" style="display: flex; align-items: center; gap: 8px; margin: 0;">
        ${iconSvg('alertTriangle', 15)}
        <span>Обращение отменено заявителем и выведено из очереди SLA.</span>
      </div>
    `;
  }

  const stageIndex =
    status === 'new'
      ? 0
      : status === 'in_progress' || status === 'waiting_customer'
        ? 1
        : status === 'resolved'
          ? 2
          : 3;

  const stages: readonly { readonly num: number; readonly label: string }[] = [
    { num: 1, label: 'Регистрация' },
    {
      num: 2,
      label: status === 'waiting_customer' ? 'Ожидание ответа (пауза)' : 'Диагностика и работы',
    },
    { num: 3, label: 'Решение предложено' },
    { num: 4, label: 'Закрыто' },
  ];

  return `
    <div class="hd-pipeline">
      ${stages
        .map((st, idx) => {
          const isDone = idx < stageIndex || status === 'closed';
          const isCurrent = idx === stageIndex && status !== 'closed';
          const isPaused = isCurrent && status === 'waiting_customer';
          const cls = isPaused
            ? 'is-paused'
            : isCurrent
              ? 'is-current'
              : isDone
                ? 'is-done'
                : '';

          return `
            <div class="hd-pipe-step ${cls}">
              <span class="hd-pipe-dot">
                ${isDone ? iconSvg('check', 12) : isPaused ? iconSvg('clock', 11) : st.num}
              </span>
              <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                ${escapeHtml(st.label)}
              </span>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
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
    <form
      id="hd-transition-form"
      style="padding: 16px; border: 1px solid var(--accent-primary); border-radius: var(--radius-md); background: var(--bg-surface-hover);"
    >
      <div style="display: flex; align-items: center; gap: 8px; font-size: 0.9rem; font-weight: 700; color: var(--text-heading); margin-bottom: 12px;">
        <span>${escapeHtml(STATUS_META[rule.from].label)}</span>
        ${iconSvg('arrowRight', 14, 'color:var(--accent-primary);')}
        <span style="color: var(--accent-primary);">${escapeHtml(STATUS_META[rule.to].label)}</span>
      </div>

      ${
        rule.requiresResolution
          ? `
            <div class="input-group" style="margin-bottom: 12px;">
              <label class="input-label" for="hd-resolution-input">
                Итоговое решение инженера (не менее ${MIN_RESOLUTION_LENGTH} символов)
              </label>
              <textarea
                id="hd-resolution-input"
                rows="3"
                class="form-control ${resolutionErr ? 'hd-form-control-invalid' : ''}"
                placeholder="Опишите причину инцидента и выполненные изменения в инфраструктуре"
              >${escapeHtml(draft.resolutionDraft)}</textarea>
              ${resolutionErr ? `<div class="hd-field-error">${escapeHtml(resolutionErr)}</div>` : ''}
            </div>
          `
          : ''
      }

      ${
        isClosing
          ? `
            <div class="input-group" style="margin-bottom: 12px;">
              <label class="input-label">Оценка качества решения</label>
              <div style="display: flex; gap: 6px; flex-wrap: wrap;">
                ${[5, 4, 3, 2, 1]
                  .map(
                    (n) => `
                      <button
                        type="button"
                        class="btn ${draft.ratingDraft === n ? 'btn-primary' : 'btn-secondary'} btn-sm"
                        data-hd-set-rating="${n}"
                      >
                        ${iconSvg('star', 13)} ${n} / 5
                      </button>
                    `
                  )
                  .join('')}
              </div>
            </div>
          `
          : ''
      }

      <div class="input-group" style="margin-bottom: 12px;">
        <label class="input-label" for="hd-transition-comment">
          ${rule.requiresCommentOnReopen ? 'Причина возврата обращения в работу (минимум 8 символов)' : 'Комментарий к смене статуса (необязательно)'}
        </label>
        <input
          type="text"
          id="hd-transition-comment"
          class="form-control ${commentErr ? 'hd-form-control-invalid' : ''}"
          placeholder="${rule.requiresCommentOnReopen ? 'Уточните, какие симптомы сохранились после предложенного решения' : 'Краткая пометка для журнала переходов'}"
          value="${escapeHtml(draft.transitionCommentDraft)}"
        />
        ${commentErr ? `<div class="hd-field-error">${escapeHtml(commentErr)}</div>` : ''}
        ${statusErr ? `<div class="hd-field-error">${escapeHtml(statusErr)}</div>` : ''}
      </div>

      <div style="display: flex; gap: 8px; align-items: center;">
        <button type="submit" class="btn btn-primary btn-sm" ${isBusy ? 'disabled' : ''}>
          ${isBusy ? '<span class="spinner"></span> Выполнение...' : escapeHtml(rule.actionLabel)}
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
  readonly openSelectId: string | null;
  readonly canNavigateToResource: boolean;
  readonly resources?: readonly HostingResourceRef[];
  readonly specialists?: readonly SupportSpecialist[];
  readonly isEditingResource?: boolean;
  readonly isBusy: boolean;
  readonly nowMs: number;
}): string {
  const {
    ticket,
    actor,
    draft,
    openSelectId,
    canNavigateToResource,
    resources = [],
    specialists = [],
    isEditingResource = false,
    isBusy,
    nowMs,
  } = options;

  if (!ticket) {
    return `
      <section class="explorer-node-card">
        <div class="hd-queue-head">
          <span class="stat-box-title">Инспектор обращения</span>
          <span class="badge">Ожидание</span>
        </div>
        <div class="hd-empty-pane">
          <div style="color: var(--text-muted); margin-bottom: 10px; display: flex; justify-content: center;">
            ${iconSvg('messageSquare', 34)}
          </div>
          <div style="font-size: 0.96rem; font-weight: 700; color: var(--text-heading); margin-bottom: 5px;">
            ${actor.role === 'admin' ? 'Входящих обращений пока нет' : 'Выберите обращение для просмотра'}
          </div>
          <div class="text-muted" style="font-size: 0.82rem; max-width: 420px;">
            ${
              actor.role === 'admin'
                ? 'Когда пользователь хостинга отправит вопрос через чат поддержки, он сразу отобразится в очереди выбранного или наименее загруженного специалиста.'
                : 'В карточке отображаются параметры связанного сервиса и переписка со специалистом поддержки.'
            }
          </div>
        </div>
      </section>
    `;
  }

  const statusMeta = STATUS_META[ticket.status];
  const effectivePriority = draft.triagePriorityDraft ?? ticket.priority;
  const prioMeta = PRIORITY_META[ticket.priority];
  const catMeta = CATEGORY_META[ticket.category];
  const sla = evaluateTicketSla(ticket, nowMs);
  const fillWidth =
    sla.state === 'exempt' ? 0 : Math.min(100, Math.max(0, sla.usedPercent));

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

  const prioritySelectItems: readonly SelectOptionItem[] = (
    Object.keys(PRIORITY_META) as TicketPriority[]
  ).map((pr) => ({
    value: pr,
    label: `Приоритет: ${PRIORITY_META[pr].label}`,
  }));

  return `
    <section class="explorer-node-card ${sla.state === 'breached' ? 'has-issues' : ''}">
      <!-- Верхняя шапка инспектора -->
      <div class="explorer-node-header">
        <div style="display: flex; flex-direction: column; gap: 6px; flex: 1; min-width: 240px;">
          <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px;">
            <span style="font-family: var(--font-mono); font-size: 0.86rem; font-weight: 800; color: var(--accent-primary);">
              ${escapeHtml(ticket.code)}
            </span>
            <span class="${statusBadgeClass(ticket.status)}">${escapeHtml(statusMeta.label)}</span>
            <span class="${prioBadgeCls}">${escapeHtml(prioMeta.label)}</span>
            ${
              canNavigateToResource
                ? `
                  <button
                    type="button"
                    class="badge hd-clickable-badge"
                    data-hd-jump-category-ticket="${escapeHtml(ticket.id)}"
                    title="Открыть вкладку «${escapeHtml(getCategoryTabLabel(ticket.category, actor.role))}»"
                  >
                    ${escapeHtml(catMeta.label)} ${iconSvg('externalLink', 11)}
                  </button>
                `
                : `<span class="badge">${escapeHtml(catMeta.label)}</span>`
            }
            ${ticket.tags
              .map(
                (t) =>
                  `<span class="badge" style="font-family: var(--font-mono);">#${escapeHtml(t)}</span>`
              )
              .join('')}
          </div>
          <h3 style="margin: 0; font-size: 1.18rem; font-weight: 800; color: var(--text-heading); letter-spacing: -0.25px; line-height: 1.35;">
            ${escapeHtml(ticket.title)}
          </h3>
        </div>

        <div style="display: flex; flex-wrap: wrap; gap: 8px; align-items: center;">
          ${
            draft.confirmDelete
              ? `
                <span style="font-size: 0.8rem; font-weight: 700; color: var(--status-danger);">Удалить заявку?</span>
                <button type="button" class="btn btn-danger btn-sm" data-hd-action="confirm-delete-ticket" ${isBusy ? 'disabled' : ''}>
                  ${iconSvg('trash', 13)} Да, удалить
                </button>
                <button type="button" class="btn btn-secondary btn-sm" data-hd-action="cancel-delete-ticket" ${isBusy ? 'disabled' : ''}>
                  Отмена
                </button>
              `
              : `
                ${availableTransitions
                  .map((tr) => {
                    const btnCls =
                      tr.to === 'in_progress' ||
                      tr.to === 'resolved' ||
                      tr.to === 'closed'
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
                <button
                  type="button"
                  class="btn btn-danger btn-sm"
                  data-hd-action="ask-delete-ticket"
                  title="Удалить обращение безвозвратно"
                  ${isBusy ? 'disabled' : ''}
                >
                  ${iconSvg('trash', 14)} Удалить
                </button>
              `
          }
        </div>
      </div>

      <div class="explorer-node-body">
        <!-- Пайплайн статусов -->
        ${renderLifecyclePipelineHtml(ticket.status)}

        <!-- Раскрываемая форма перехода (если требуется резолюция / оценка / причина возврата) -->
        ${activeRule ? renderPendingTransitionForm(activeRule, draft, isBusy) : ''}

        <!-- 3 информационные плитки (.explorer-gauges-grid) -->
        <div class="explorer-gauges-grid">
          <div class="explorer-gauge-box">
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;">
              <span class="stat-box-title">Контроль SLA</span>
              <span class="${slaBadgeClass(sla.state)}">${escapeHtml(sla.label)}</span>
            </div>
            <div style="display: flex; justify-content: space-between; align-items: baseline; gap: 8px;">
              <div style="font-size: 0.92rem; font-weight: 700; color: var(--text-heading);">
                ${escapeHtml(sla.detailText)}
              </div>
              ${
                sla.state !== 'exempt'
                  ? `<span style="font-family: var(--font-mono); font-size: 0.8rem; font-weight: 700; color: ${sla.remainingMs < 0 ? 'var(--status-danger)' : sla.state === 'at_risk' ? 'var(--status-warning)' : 'var(--text-secondary)'}; flex-shrink: 0;" title="Доля израсходованного целевого окна SLA">
                      ${sla.usedPercent}%
                     </span>`
                  : ''
              }
            </div>
            <div class="progress-track">
              <div class="${slaProgressClass(sla.state)}" style="width: ${fillWidth}%;"></div>
            </div>
            <div class="text-muted" style="font-size: 0.76rem; font-family: var(--font-mono);">
              ${
                sla.state === 'exempt'
                  ? 'Снято с контроля SLA'
                  : `До ${escapeHtml(formatDateTimeRu(sla.effectiveDeadlineIso))} · расход ${sla.usedPercent}%${
                      sla.pausedDurationMs > 0
                        ? ` · пауза ${escapeHtml(formatDurationRu(sla.pausedDurationMs))}`
                        : ''
                    }`
              }
            </div>
          </div>

          <div class="explorer-gauge-box">
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;">
              <span class="stat-box-title">Связанный сервис</span>
              <span style="color: var(--accent-primary); display: inline-flex;">
                ${iconSvg(resourceKindIcon(ticket.resource.kind), 16)}
              </span>
            </div>
            <div>
              ${
                canNavigateToResource
                  ? `
                    <button
                      type="button"
                      class="hd-service-title-link"
                      data-hd-jump-ticket="${escapeHtml(ticket.id)}"
                      title="${escapeHtml(getServiceNavigationLabel(ticket.resource, ticket.category, ticket.authorUsername, actor.role))}"
                    >
                      <span>${escapeHtml(formatResourceSummary(ticket.resource))}</span>
                      ${iconSvg('externalLink', 14, 'color:var(--accent-primary);flex-shrink:0;')}
                    </button>
                  `
                  : `
                    <div style="font-size: 0.94rem; font-weight: 700; color: var(--text-heading); word-break: break-word;">
                      ${escapeHtml(formatResourceSummary(ticket.resource))}
                    </div>
                  `
              }
            </div>
            <div class="text-muted" style="font-size: 0.77rem;">
              ${escapeHtml(formatResourceLiveSublabel(ticket.resource))}
            </div>
            <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px;">
              ${
                canNavigateToResource
                  ? `
                    <button
                      type="button"
                      class="btn btn-primary btn-sm"
                      style="padding: 5px 10px; font-size: 0.77rem;"
                      data-hd-jump-ticket="${escapeHtml(ticket.id)}"
                    >
                      ${iconSvg('externalLink', 13)} ${escapeHtml(getServiceNavigationLabel(ticket.resource, ticket.category, ticket.authorUsername, actor.role))}
                    </button>
                    ${
                      (ticket.resource.kind === 'deployment' && ticket.resource.vmName) ||
                      (ticket.resource.kind === 'database' && ticket.resource.boundVmName) ||
                      (ticket.resource.kind === 'volume' && ticket.resource.attachedVmName)
                        ? `
                          <button
                            type="button"
                            class="btn btn-secondary btn-sm"
                            style="padding: 5px 10px; font-size: 0.76rem;"
                            data-hd-jump-vm="${escapeHtml(
                              ticket.resource.kind === 'deployment'
                                ? ticket.resource.vmName ?? ''
                                : ticket.resource.kind === 'database'
                                  ? ticket.resource.boundVmName ?? ''
                                  : ticket.resource.kind === 'volume'
                                    ? ticket.resource.attachedVmName ?? ''
                                    : ''
                            )}"
                          >
                            ${iconSvg('server', 12)} ВМ сервиса
                          </button>
                        `
                        : ''
                    }
                  `
                  : ''
              }
              ${
                resources.filter((r) => r.kind !== 'quota').length > 1
                  ? `
                    <button
                      type="button"
                      class="btn btn-secondary btn-sm"
                      style="padding: 5px 9px; font-size: 0.75rem;"
                      data-hd-action="toggle-edit-resource"
                      ${isBusy ? 'disabled' : ''}
                    >
                      ${iconSvg('link', 12)} ${isEditingResource ? 'Скрыть выбор' : ticket.resource.kind === 'general' ? 'Привязать сервис' : 'Сменить сервис'}
                    </button>
                  `
                  : ''
              }
            </div>
            ${
              isEditingResource && resources.filter((r) => r.kind !== 'quota').length > 1
                ? `
                  <div style="margin-top: 6px;">
                    ${renderCustomSelectHtml({
                      id: 'attach-live-resource',
                      value: String(
                        Math.max(
                          0,
                          resources
                            .filter((r) => r.kind !== 'quota')
                            .findIndex(
                              (r) =>
                                r.kind === ticket.resource.kind &&
                                r.name === ticket.resource.name
                            )
                        )
                      ),
                      items: resources
                        .filter((r) => r.kind !== 'quota')
                        .map((r, idx) => ({
                          value: String(idx),
                          label: formatResourceSummary(r),
                          sublabel: formatResourceLiveSublabel(r),
                        })),
                      openSelectId,
                      compact: true,
                      placeholder: 'Выберите работающий сервис...',
                    })}
                  </div>
                `
                : ''
            }
          </div>

          <div class="explorer-gauge-box">
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;">
              <span class="stat-box-title">Участники</span>
              <span style="color: var(--text-muted); display: inline-flex;">${iconSvg('shield', 15)}</span>
            </div>
            <div style="font-size: 0.86rem; color: var(--text-primary); display: flex; flex-direction: column; gap: 4px;">
              <span>Заявитель: ${
                canNavigateToResource && actor.role === 'admin'
                  ? `<button type="button" class="hd-inline-link" data-hd-jump-user="${escapeHtml(ticket.authorUsername)}" title="Открыть пользователя в разделе «Пользователи»">${escapeHtml(ticket.authorUsername)} ${iconSvg('externalLink', 11, 'color:var(--accent-primary);')}</button>`
                  : `<strong style="color: var(--text-heading);">${escapeHtml(ticket.authorUsername)}</strong>`
              }</span>
              <span>Специалист: <strong style="color: var(--text-heading);">${escapeHtml(ticket.assigneeUsername ?? 'ожидает назначения')}</strong></span>
            </div>
          </div>
        </div>

        <!-- Строка инженерного триажа (только для admin на открытых тикетах) -->
        ${
          actor.role === 'admin' && !statusMeta.isTerminal
            ? `
              <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 14px; background: var(--bg-surface-hover); border: 1px solid var(--border-subtle); border-radius: var(--radius-md);">
                <span style="font-size: 0.83rem; font-weight: 600; color: var(--text-secondary);">
                  Назначение специалиста (преподавателя / админа) и приоритета SLA
                </span>
                <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px;">
                  ${renderCustomSelectHtml({
                    id: 'triage-priority',
                    value: effectivePriority,
                    items: prioritySelectItems,
                    openSelectId,
                    compact: true,
                    style: 'width: 205px;',
                  })}
                  ${
                    specialists.length > 0
                      ? renderCustomSelectHtml({
                          id: 'triage-assignee',
                          value: draft.triageAssigneeDraft ?? ticket.assigneeUsername ?? actor.username,
                          items: specialists.map((sp) => ({
                            value: sp.username,
                            label: `${sp.username} (${sp.roleLabel})`,
                            sublabel: formatSpecialistLoadSublabel(sp.activeTicketsCount),
                          })),
                          openSelectId,
                          compact: true,
                          style: 'width: 245px;',
                        })
                      : `
                        <input
                          type="text"
                          id="hd-triage-assignee"
                          class="form-control"
                          style="width: 165px; height: 38px; padding: 6px 10px; font-size: 0.85rem;"
                          placeholder="Логин специалиста"
                          value="${escapeHtml(ticket.assigneeUsername ?? actor.username)}"
                        />
                      `
                  }
                  <button type="button" class="btn btn-secondary btn-sm" style="height: 38px;" data-hd-action="save-triage" ${isBusy ? 'disabled' : ''}>
                    Применить
                  </button>
                </div>
              </div>
            `
            : ''
        }

        <!-- Итоговая резолюция (если вынесена) -->
        ${
          ticket.resolutionSummary
            ? `
              <div class="alert alert-success" style="margin: 0;">
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 6px;">
                  <strong style="display: inline-flex; align-items: center; gap: 6px;">
                    ${iconSvg('checkCircle', 16)} Зафиксированное решение инженера
                  </strong>
                  ${
                    ticket.satisfactionRating !== null
                      ? `<span class="badge badge-success">${iconSvg('star', 12)} Оценка клиента: ${ticket.satisfactionRating} / 5</span>`
                      : ''
                  }
                </div>
                <div style="color: var(--text-primary); white-space: pre-wrap; line-height: 1.55;">${escapeHtml(ticket.resolutionSummary)}</div>
              </div>
            `
            : ''
        }

        <!-- Таймлайн диалога -->
        <div>
          <div class="stat-box-title" style="margin-bottom: 12px;">
            Хронология и сообщения (${ticket.messages.length + 1})
          </div>

          <div class="hd-timeline">
            <!-- Первое сообщение — описание тикета -->
            <div class="hd-chat-row">
              <div class="hd-avatar">${escapeHtml(initialsOf(ticket.authorUsername))}</div>
              <div class="hd-chat-bubble">
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 0.78rem; color: var(--text-secondary);">
                  <span style="display: inline-flex; align-items: center; gap: 6px;">
                    <strong style="color: var(--text-heading);">${escapeHtml(ticket.authorUsername)}</strong>
                    <span class="badge">Исходное обращение</span>
                  </span>
                  <span style="font-family: var(--font-mono);">${escapeHtml(formatDateTimeRu(ticket.createdAt))}</span>
                </div>
                <div class="hd-chat-text">${escapeHtml(ticket.description)}</div>
              </div>
            </div>

            ${ticket.messages
              .map((msg) => {
                const avatarCls = msg.isInternal
                  ? 'hd-avatar hd-avatar--internal'
                  : msg.authorRole === 'admin'
                    ? 'hd-avatar hd-avatar--support'
                    : 'hd-avatar';
                const bubbleCls = msg.isInternal
                  ? 'hd-chat-bubble hd-chat-bubble--internal'
                  : msg.authorRole === 'admin'
                    ? 'hd-chat-bubble hd-chat-bubble--support'
                    : 'hd-chat-bubble';

                return `
                  <div class="hd-chat-row">
                    <div class="${avatarCls}">
                      ${msg.isInternal ? iconSvg('lock', 14) : escapeHtml(initialsOf(msg.authorUsername))}
                    </div>
                    <div class="${bubbleCls}">
                      <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 0.78rem; color: var(--text-secondary);">
                        <span style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                          <strong style="color: var(--text-heading);">${escapeHtml(msg.authorUsername)}</strong>
                          <span class="${msg.authorRole === 'admin' ? 'badge badge-info' : 'badge'}">
                            ${msg.authorRole === 'admin' ? 'Инженер поддержки' : 'Клиент'}
                          </span>
                          ${
                            msg.isInternal
                              ? `<span class="badge badge-warning">Скрытая заметка инженера</span>`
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
                      <div class="hd-chat-text">${escapeHtml(msg.body)}</div>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>

        <!-- Форма ответа с сегментированным переключателем для инженера -->
        ${
          !statusMeta.isTerminal
            ? `
              <form id="hd-reply-form" style="padding-top: 14px; border-top: 1px solid var(--border-subtle); display: flex; flex-direction: column; gap: 10px;">
                ${
                  actor.role === 'student' && ticket.status === 'waiting_customer'
                    ? `<div class="alert alert-warning" style="margin: 0;">
                        Инженер ожидает вашего ответа. После отправки сообщения обращение автоматически вернётся в работу, а таймер SLA возобновит отсчёт.
                       </div>`
                    : ''
                }

                ${
                  actor.role === 'admin'
                    ? `
                      <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;">
                        <div class="explorer-seg-tabs">
                          <button
                            type="button"
                            class="explorer-seg-tab ${!draft.replyIsInternal ? 'active' : ''}"
                            data-hd-reply-mode="public"
                            style="padding: 5px 12px; font-size: 0.8rem;"
                          >
                            Ответ клиенту
                          </button>
                          <button
                            type="button"
                            class="explorer-seg-tab ${draft.replyIsInternal ? 'active' : ''}"
                            data-hd-reply-mode="internal"
                            style="padding: 5px 12px; font-size: 0.8rem;"
                          >
                            ${iconSvg('lock', 13)} Внутренняя заметка
                          </button>
                        </div>
                        <span class="text-muted" style="font-size: 0.78rem;">
                          ${draft.replyIsInternal ? 'Видна только администраторам хостинга' : 'Будет отправлена заявителю в карточку обращения'}
                        </span>
                      </div>
                    `
                    : ''
                }

                <div class="hd-composer-inner ${draft.replyIsInternal ? 'is-internal' : ''}">
                  <textarea
                    id="hd-reply-textarea"
                    rows="2"
                    class="hd-composer-input"
                    placeholder="${
                      draft.replyIsInternal
                        ? 'Зафиксируйте внутреннюю заметку для дежурной смены (Enter — сохранить)...'
                        : 'Напишите ответ пользователю... (Enter — отправить, Shift+Enter — новая строка)'
                    }"
                  >${escapeHtml(draft.replyBodyDraft)}</textarea>
                  <button
                    type="submit"
                    class="hd-composer-send ${draft.replyIsInternal ? 'is-internal' : ''}"
                    title="${draft.replyIsInternal ? 'Сохранить заметку' : 'Отправить ответ'}"
                    ${isBusy ? 'disabled' : ''}
                  >
                    ${isBusy ? '<span class="spinner" style="border-top-color:#fff;"></span>' : iconSvg('send', 16)}
                  </button>
                </div>
                ${replyBodyErr ? `<div class="hd-field-error">${escapeHtml(replyBodyErr)}</div>` : ''}
              </form>
            `
            : ''
        }

        <!-- Журнал переходов статуса -->
        ${
          ticket.history.length > 0
            ? `
              <div style="padding-top: 10px; border-top: 1px solid var(--border-subtle);">
                <div class="stat-box-title" style="margin-bottom: 8px;">Аудит переходов статуса (${ticket.history.length})</div>
                <div class="table-responsive" style="margin-top: 0;">
                  <table class="table">
                    <thead>
                      <tr>
                        <th>Дата и время</th>
                        <th>Участник</th>
                        <th>Переход</th>
                        <th>Комментарий</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${ticket.history
                        .map(
                          (h) => `
                            <tr>
                              <td style="font-family: var(--font-mono); font-size: 0.77rem; color: var(--text-secondary); white-space: nowrap;">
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
              </div>
            `
            : ''
        }
      </div>
    </section>
  `;
}
