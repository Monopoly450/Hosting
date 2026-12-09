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
  slaDotTone,
  slaProgressClass,
  statusDotTone,
} from './dom.ts';
import { iconSvg, type IconName } from './icons.ts';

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

function transitionButtonSpec(rule: TransitionRule): {
  readonly icon: IconName;
  readonly label: string;
} {
  if (rule.to === 'in_progress') {
    if (rule.from === 'new') {
      return { icon: 'play', label: 'Взять в работу' };
    }
    if (rule.from === 'resolved') {
      return { icon: 'rotateCcw', label: 'Переоткрыть' };
    }
    return { icon: 'rotateCcw', label: 'Вернуть в работу' };
  }
  if (rule.to === 'waiting_customer') {
    return {
      icon: rule.from === 'new' ? 'messageSquare' : 'pauseCircle',
      label: rule.from === 'new' ? 'Запросить детали' : 'Ожидать ответа',
    };
  }
  if (rule.to === 'resolved') {
    return { icon: 'checkCircle', label: 'Предложить решение' };
  }
  if (rule.to === 'closed') {
    return { icon: 'check', label: 'Подтвердить и закрыть' };
  }
  if (rule.to === 'cancelled') {
    return { icon: 'ban', label: 'Отменить заявку' };
  }
  return { icon: 'arrowRight', label: rule.actionLabel };
}

/** Визуальный 4-шаговый пайплайн жизненного цикла тикета */
function renderLifecyclePipelineHtml(status: TicketStatus): string {
  if (status === 'cancelled') {
    return `
      <div class="hd-detail-card" style="flex-direction: row; align-items: center; justify-content: flex-start; gap: 10px; padding: 12px 16px;">
        <span class="hd-icon-box">${iconSvg('ban', 16, 'color:var(--text-secondary);')}</span>
        <span style="font-size: 0.86rem; color: var(--text-secondary);">Обращение отменено заявителем и выведено из очереди SLA.</span>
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
      label: status === 'waiting_customer' ? 'Ожидание ответа' : 'В работе',
    },
    { num: 3, label: 'Решение' },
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
                ${isDone ? iconSvg('check', 14) : isPaused ? iconSvg('clock', 14) : st.num}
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
      style="padding: 16px; border: 1px solid var(--border-hover); border-radius: var(--radius-md); background: var(--bg-surface-hover);"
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
                        class="hd-action-btn ${draft.ratingDraft === n ? 'is-primary' : ''}"
                        data-hd-set-rating="${n}"
                      >
                        ${iconSvg('star', 15)} ${n} / 5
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
        <button type="submit" class="hd-action-btn is-primary" ${isBusy ? 'disabled' : ''}>
          ${isBusy ? '<span class="spinner"></span> Выполнение...' : `${iconSvg('check', 15)} <span>${escapeHtml(rule.actionLabel)}</span>`}
        </button>
        <button type="button" class="hd-action-btn" data-hd-action="cancel-transition" ${isBusy ? 'disabled' : ''}>
          ${iconSvg('x', 15)} <span>Отмена</span>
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
                ? 'Когда пользователь хостинга отправит вопрос через поддержку, он сразу отобразится в очереди выбранного или наименее загруженного специалиста.'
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
    ? availableTransitions.find((r) => r.to === draft.pendingTransitionTo) ??
      null
    : null;

  const replyBodyErr = !activeRule
    ? findFieldError(draft.fieldErrors, 'messageBody')
    : null;

  const prioritySelectItems: readonly SelectOptionItem[] = (
    Object.keys(PRIORITY_META) as TicketPriority[]
  ).map((pr) => ({
    value: pr,
    label: PRIORITY_META[pr].label,
  }));

  const attachableResources = resources.filter((r) => r.kind !== 'quota');
  const linkedVmName =
    ticket.resource.kind === 'deployment'
      ? ticket.resource.vmName ?? ''
      : ticket.resource.kind === 'database'
        ? ticket.resource.boundVmName ?? ''
        : ticket.resource.kind === 'volume'
          ? ticket.resource.attachedVmName ?? ''
          : '';

  return `
    <section class="explorer-node-card ${sla.state === 'breached' ? 'has-issues' : ''}">
      <!-- Верхняя шапка инспектора: иконка + заголовок + симметричные мета-плашки + ровная сетка кнопок -->
      <div class="hd-inspector-header">
        <div class="hd-inspector-header__top">
          <div class="hd-inspector-header__identity">
            <span class="hd-icon-box is-lg is-accent">
              ${iconSvg(resourceKindIcon(ticket.resource.kind), 20)}
            </span>
            <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap; min-width: 0;">
              <h3 class="hd-inspector-title">
                ${escapeHtml(ticket.title)}
              </h3>
              <span class="hd-meta-pill">
                <span class="hd-dot hd-dot--${statusDotTone(ticket.status)}"></span>
                <span>${escapeHtml(statusMeta.label)}</span>
              </span>
            </div>
          </div>

          <div class="hd-header-meta-row">
            <span class="hd-meta-pill is-mono">${escapeHtml(ticket.code)}</span>
            <span class="hd-meta-pill">
              ${iconSvg('activity', 14)}
              <span>${escapeHtml(prioMeta.label)}</span>
            </span>
            ${
              canNavigateToResource
                ? `
                  <button
                    type="button"
                    class="hd-meta-pill is-interactive"
                    data-hd-jump-category-ticket="${escapeHtml(ticket.id)}"
                    title="Открыть вкладку «${escapeHtml(getCategoryTabLabel(ticket.category, actor.role))}»"
                  >
                    <span>${escapeHtml(catMeta.label)}</span>
                    ${iconSvg('externalLink', 14, 'opacity:0.85;')}
                  </button>
                `
                : `<span class="hd-meta-pill">${escapeHtml(catMeta.label)}</span>`
            }
            ${ticket.tags
              .map(
                (t) =>
                  `<span class="hd-meta-pill is-mono">#${escapeHtml(t)}</span>`
              )
              .join('')}
          </div>
        </div>

        ${
          draft.confirmDelete
            ? `
              <div class="hd-confirm-bar">
                <span style="display: inline-flex; align-items: center; gap: 8px; font-size: 0.83rem; font-weight: 600; color: var(--status-danger);">
                  ${iconSvg('alertTriangle', 16)}
                  <span>Удалить обращение ${escapeHtml(ticket.code)} безвозвратно?</span>
                </span>
                <div style="display: inline-flex; align-items: center; gap: 8px;">
                  <button type="button" class="hd-action-btn is-danger-confirm" data-hd-action="confirm-delete-ticket" ${isBusy ? 'disabled' : ''}>
                    ${iconSvg('trash', 15)} <span>Да, удалить</span>
                  </button>
                  <button type="button" class="hd-action-btn" data-hd-action="cancel-delete-ticket" ${isBusy ? 'disabled' : ''}>
                    ${iconSvg('x', 15)} <span>Отмена</span>
                  </button>
                </div>
              </div>
            `
            : `
              <div class="hd-inspector-actions-grid">
                ${availableTransitions
                  .map((tr) => {
                    const spec = transitionButtonSpec(tr);
                    const isPrimary =
                      tr.to === 'in_progress' ||
                      tr.to === 'resolved' ||
                      tr.to === 'closed';
                    const cls = isPrimary
                      ? 'hd-action-btn is-primary'
                      : tr.to === 'cancelled'
                        ? 'hd-action-btn is-danger-hover'
                        : 'hd-action-btn';
                    return `
                      <button
                        type="button"
                        class="${cls}"
                        data-hd-transition-to="${tr.to}"
                        ${isBusy ? 'disabled' : ''}
                      >
                        ${iconSvg(spec.icon, 15)}
                        <span>${escapeHtml(spec.label)}</span>
                      </button>
                    `;
                  })
                  .join('')}
                <button
                  type="button"
                  class="hd-action-btn is-danger-hover"
                  data-hd-action="ask-delete-ticket"
                  title="Удалить обращение безвозвратно"
                  ${isBusy ? 'disabled' : ''}
                >
                  ${iconSvg('trash', 15)}
                  <span>Удалить</span>
                </button>
              </div>
            `
        }
      </div>

      <div class="explorer-node-body">
        <!-- Пайплайн статусов -->
        ${renderLifecyclePipelineHtml(ticket.status)}

        <!-- Раскрываемая форма перехода (если требуется резолюция / оценка / причина возврата) -->
        ${activeRule ? renderPendingTransitionForm(activeRule, draft, isBusy) : ''}

        <!-- 3 симметричные информационные карточки одинаковой высоты и структуры -->
        <div class="hd-detail-cards-grid">
          <!-- Карточка 1: Контроль SLA -->
          <div class="hd-detail-card">
            <div class="hd-detail-card__head">
              <span class="hd-detail-card__heading">
                <span class="hd-icon-box">${iconSvg('clock', 16)}</span>
                <span class="stat-box-title">Контроль SLA</span>
              </span>
              <span class="hd-meta-pill is-compact ${sla.state === 'breached' ? 'is-danger' : ''}">
                <span class="hd-dot hd-dot--${slaDotTone(sla.state)}"></span>
                <span>${escapeHtml(sla.label)}</span>
              </span>
            </div>

            <div class="hd-detail-card__body">
              <div class="hd-detail-card__title">
                ${escapeHtml(sla.detailText)}
              </div>
              <div class="hd-detail-card__sub">
                ${
                  sla.state === 'exempt'
                    ? 'Снято с контроля SLA'
                    : `Дедлайн: ${escapeHtml(formatDateTimeRu(sla.effectiveDeadlineIso))}${
                        sla.usedPercent > 0
                          ? ` · расход ${sla.usedPercent}%`
                          : ''
                      }${
                        sla.pausedDurationMs > 0
                          ? ` · пауза ${escapeHtml(formatDurationRu(sla.pausedDurationMs))}`
                          : ''
                      }`
                }
              </div>
            </div>

            <div class="hd-detail-card__foot">
              <div class="progress-track" style="width: 100%; height: 8px;">
                <div class="${slaProgressClass(sla.state)}" style="width: ${fillWidth}%;"></div>
              </div>
            </div>
          </div>

          <!-- Карточка 2: Связанный сервис -->
          <div class="hd-detail-card">
            <div class="hd-detail-card__head">
              <span class="hd-detail-card__heading">
                <span class="hd-icon-box">${iconSvg(resourceKindIcon(ticket.resource.kind), 16)}</span>
                <span class="stat-box-title">Связанный сервис</span>
              </span>
            </div>

            <div class="hd-detail-card__body">
              <div class="hd-detail-card__title">
                ${escapeHtml(formatResourceSummary(ticket.resource))}
              </div>
              <div class="hd-detail-card__sub">
                ${escapeHtml(formatResourceLiveSublabel(ticket.resource))}
              </div>
            </div>

            <div class="hd-detail-card__foot">
              <div class="hd-detail-card__btn-row">
                ${
                  canNavigateToResource
                    ? `
                      <button
                        type="button"
                        class="hd-action-btn is-sm"
                        data-hd-jump-ticket="${escapeHtml(ticket.id)}"
                        title="${escapeHtml(getServiceNavigationLabel(ticket.resource, ticket.category, ticket.authorUsername, actor.role))}"
                      >
                        ${iconSvg('externalLink', 15)}
                        <span>Открыть</span>
                      </button>
                    `
                    : ''
                }
                ${
                  canNavigateToResource && linkedVmName
                    ? `
                      <button
                        type="button"
                        class="hd-action-btn is-sm"
                        data-hd-jump-vm="${escapeHtml(linkedVmName)}"
                        title="Открыть ВМ ${escapeHtml(linkedVmName)}"
                      >
                        ${iconSvg('server', 15)}
                        <span>ВМ</span>
                      </button>
                    `
                    : ''
                }
                ${
                  attachableResources.length > 1
                    ? `
                      <button
                        type="button"
                        class="hd-action-btn is-sm"
                        data-hd-action="toggle-edit-resource"
                        ${isBusy ? 'disabled' : ''}
                      >
                        ${iconSvg('link', 15)}
                        <span>${isEditingResource ? 'Скрыть' : 'Сменить'}</span>
                      </button>
                    `
                    : ''
                }
              </div>

              ${
                isEditingResource && attachableResources.length > 1
                  ? `
                    <div style="margin-top: 8px; width: 100%;">
                      ${renderCustomSelectHtml({
                        id: 'attach-live-resource',
                        value: String(
                          Math.max(
                            0,
                            attachableResources.findIndex(
                              (r) =>
                                r.kind === ticket.resource.kind &&
                                r.name === ticket.resource.name
                            )
                          )
                        ),
                        items: attachableResources.map((r, idx) => ({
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
          </div>

          <!-- Карточка 3: Участники -->
          <div class="hd-detail-card">
            <div class="hd-detail-card__head">
              <span class="hd-detail-card__heading">
                <span class="hd-icon-box">${iconSvg('user', 16)}</span>
                <span class="stat-box-title">Участники</span>
              </span>
            </div>

            <div class="hd-detail-card__body">
              <div class="hd-detail-card__title">
                Клиент: ${escapeHtml(ticket.authorUsername)}
              </div>
              <div class="hd-detail-card__sub">
                Специалист: <strong style="color: var(--text-primary); font-weight: 600;">${escapeHtml(ticket.assigneeUsername ?? 'не назначен')}</strong>
                · ${escapeHtml(formatDateTimeRu(ticket.createdAt))}
              </div>
            </div>

            <div class="hd-detail-card__foot">
              ${
                canNavigateToResource && actor.role === 'admin'
                  ? `
                    <button
                      type="button"
                      class="hd-action-btn is-sm"
                      style="width: 100%;"
                      data-hd-jump-user="${escapeHtml(ticket.authorUsername)}"
                      title="Открыть пользователя ${escapeHtml(ticket.authorUsername)} в разделе «Пользователи»"
                    >
                      ${iconSvg('externalLink', 15)}
                      <span>Профиль клиента</span>
                    </button>
                  `
                  : `<span class="text-muted" style="font-size: 0.76rem;">Участники обращения</span>`
              }
            </div>
          </div>
        </div>

        <!-- Симметричная сетка инженерного триажа во всю ширину карточки -->
        ${
          actor.role === 'admin' && !statusMeta.isTerminal
            ? `
              <div class="hd-triage-bar">
                <div class="hd-triage-field">
                  <span class="hd-triage-label">Приоритет SLA</span>
                  ${renderCustomSelectHtml({
                    id: 'triage-priority',
                    value: effectivePriority,
                    items: prioritySelectItems,
                    openSelectId,
                    compact: true,
                  })}
                </div>

                <div class="hd-triage-field">
                  <span class="hd-triage-label">Ответственный специалист</span>
                  ${
                    specialists.length > 0
                      ? renderCustomSelectHtml({
                          id: 'triage-assignee',
                          value:
                            draft.triageAssigneeDraft ??
                            ticket.assigneeUsername ??
                            actor.username,
                          items: specialists.map((sp) => ({
                            value: sp.username,
                            label: `${sp.username} (${sp.roleLabel})`,
                            sublabel: formatSpecialistLoadSublabel(
                              sp.activeTicketsCount
                            ),
                          })),
                          openSelectId,
                          compact: true,
                        })
                      : `
                        <input
                          type="text"
                          id="hd-triage-assignee"
                          class="form-control"
                          style="width: 100%; height: 38px; padding: 6px 12px; font-size: 0.85rem;"
                          placeholder="Логин специалиста"
                          value="${escapeHtml(ticket.assigneeUsername ?? actor.username)}"
                        />
                      `
                  }
                </div>

                <button
                  type="button"
                  class="hd-action-btn"
                  style="height: 38px; padding: 0 18px;"
                  data-hd-action="save-triage"
                  ${isBusy ? 'disabled' : ''}
                >
                  ${iconSvg('check', 15)}
                  <span>Применить</span>
                </button>
              </div>
            `
            : ''
        }

        <!-- Итоговая резолюция (если вынесена) -->
        ${
          ticket.resolutionSummary
            ? `
              <div class="hd-detail-card" style="border-left: 3px solid var(--status-success);">
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap;">
                  <strong style="display: inline-flex; align-items: center; gap: 7px; font-size: 0.89rem; color: var(--text-heading);">
                    ${iconSvg('checkCircle', 16, 'color:var(--status-success);')} Зафиксированное решение инженера
                  </strong>
                  ${
                    ticket.satisfactionRating !== null
                      ? `<span class="hd-meta-pill is-compact">${iconSvg('star', 14)} Оценка клиента: ${ticket.satisfactionRating} / 5</span>`
                      : ''
                  }
                </div>
                <div style="color: var(--text-primary); white-space: pre-wrap; line-height: 1.55; font-size: 0.88rem;">${escapeHtml(ticket.resolutionSummary)}</div>
              </div>
            `
            : ''
        }

        <!-- Таймлайн диалога -->
        <div>
          <div class="stat-box-title" style="margin-bottom: 10px;">
            Хронология и сообщения (${ticket.messages.length + 1})
          </div>

          <div class="hd-timeline">
            <!-- Первое сообщение — описание тикета (выровнено по левому и правому краю остальных блоков) -->
            <div class="hd-chat-bubble">
              <div class="hd-chat-bubble__head">
                <span style="display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                  <span class="hd-avatar is-inline">${escapeHtml(initialsOf(ticket.authorUsername))}</span>
                  <strong style="color: var(--text-heading);">${escapeHtml(ticket.authorUsername)}</strong>
                  <span class="hd-meta-pill is-compact">Исходное обращение</span>
                </span>
                <span style="font-family: var(--font-mono); font-size: 0.75rem; color: var(--text-muted);">${escapeHtml(formatDateTimeRu(ticket.createdAt))}</span>
              </div>
              <div class="hd-chat-text">${escapeHtml(ticket.description)}</div>
            </div>

            ${ticket.messages
              .map((msg) => {
                const avatarCls = msg.isInternal
                  ? 'hd-avatar is-inline hd-avatar--internal'
                  : msg.authorRole === 'admin'
                    ? 'hd-avatar is-inline hd-avatar--support'
                    : 'hd-avatar is-inline';
                const bubbleCls = msg.isInternal
                  ? 'hd-chat-bubble hd-chat-bubble--internal'
                  : msg.authorRole === 'admin'
                    ? 'hd-chat-bubble hd-chat-bubble--support'
                    : 'hd-chat-bubble';

                return `
                  <div class="${bubbleCls}">
                    <div class="hd-chat-bubble__head">
                      <span style="display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                        <span class="${avatarCls}">
                          ${msg.isInternal ? iconSvg('lock', 15) : escapeHtml(initialsOf(msg.authorUsername))}
                        </span>
                        <strong style="color: var(--text-heading);">${escapeHtml(msg.authorUsername)}</strong>
                        <span class="hd-meta-pill is-compact">
                          ${msg.authorRole === 'admin' ? 'Специалист поддержки' : 'Клиент'}
                        </span>
                        ${
                          msg.isInternal
                            ? `<span class="hd-meta-pill is-compact">${iconSvg('lock', 14)} Внутренняя заметка</span>`
                            : ''
                        }
                        ${
                          msg.systemEvent
                            ? `<span class="hd-meta-pill is-compact">${escapeHtml(msg.systemEvent)}</span>`
                            : ''
                        }
                      </span>
                      <span style="font-family: var(--font-mono); font-size: 0.75rem; color: var(--text-muted);">${escapeHtml(formatDateTimeRu(msg.createdAt))}</span>
                    </div>
                    <div class="hd-chat-text">${escapeHtml(msg.body)}</div>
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
                  actor.role === 'student' &&
                  ticket.status === 'waiting_customer'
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
                            style="padding: 6px 14px; font-size: 0.82rem;"
                          >
                            ${iconSvg('messageSquare', 15)}
                            <span>Ответ клиенту</span>
                          </button>
                          <button
                            type="button"
                            class="explorer-seg-tab ${draft.replyIsInternal ? 'active' : ''}"
                            data-hd-reply-mode="internal"
                            style="padding: 6px 14px; font-size: 0.82rem;"
                          >
                            ${iconSvg('lock', 15)}
                            <span>Внутренняя заметка</span>
                          </button>
                        </div>
                        <span class="text-muted" style="font-size: 0.78rem;">
                          ${draft.replyIsInternal ? 'Видна только специалистам поддержки' : 'Будет отправлена заявителю в карточку обращения'}
                        </span>
                      </div>
                    `
                    : ''
                }

                <div class="hd-composer-inner ${draft.replyIsInternal ? 'is-internal' : ''}" style="max-width: 100%;">
                  <textarea
                    id="hd-reply-textarea"
                    rows="2"
                    class="hd-composer-input"
                    placeholder="${
                      draft.replyIsInternal
                        ? 'Зафиксируйте внутреннюю заметку для специалистов (Enter — сохранить)...'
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
