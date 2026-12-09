import {
  CATEGORY_META,
  PRIORITY_META,
  formatResourceSummary,
} from '../domain/metadata.ts';
import {
  computeTargetSlaDurationMs,
  formatDurationRu,
} from '../domain/sla.ts';
import type {
  FieldValidationError,
  HelpDeskActor,
  HostingResourceRef,
  TicketCategory,
  TicketPriority,
} from '../types/helpdesk.ts';
import { escapeHtml } from './dom.ts';
import { iconSvg } from './icons.ts';

export interface CreateModalDraftState {
  readonly isOpen: boolean;
  readonly title: string;
  readonly description: string;
  readonly category: TicketCategory;
  readonly priority: TicketPriority;
  readonly selectedResourceIndex: number;
  readonly customQuotaDelta: string;
  readonly tagsRaw: string;
  readonly fieldErrors: readonly FieldValidationError[];
}

export function createInitialModalDraft(): CreateModalDraftState {
  return {
    isOpen: false,
    title: '',
    description: '',
    category: 'vm_compute',
    priority: 'normal',
    selectedResourceIndex: 0,
    customQuotaDelta: '+4 vCPU, +8 ГБ RAM',
    tagsRaw: '',
    fieldErrors: [],
  };
}

function getErr(
  errors: readonly FieldValidationError[],
  field: FieldValidationError['field']
): string | null {
  return errors.find((e) => e.field === field)?.message ?? null;
}

/**
 * Модальное окно создания обращения на базе нативных классов ByteBurners:
 * `.modal-overlay` -> `.modal-content` -> `.modal-header` + `.input-group` + `.modal-actions`.
 */
export function renderCreateTicketModalHtml(options: {
  readonly draft: CreateModalDraftState;
  readonly resources: readonly HostingResourceRef[];
  readonly actor: HelpDeskActor;
  readonly isSubmitting: boolean;
}): string {
  const { draft, resources, actor, isSubmitting } = options;
  if (!draft.isOpen) return '';

  const selectedResource =
    resources[draft.selectedResourceIndex] ??
    resources[0] ?? {
      kind: 'general' as const,
      id: 'general' as const,
      name: 'Общий вопрос по панели ByteBurners',
    };

  const targetSlaMs = computeTargetSlaDurationMs(draft.priority, draft.category);

  const titleErr = getErr(draft.fieldErrors, 'title');
  const descErr = getErr(draft.fieldErrors, 'description');
  const prioErr = getErr(draft.fieldErrors, 'priority');
  const resErr = getErr(draft.fieldErrors, 'resource');
  const tagsErr = getErr(draft.fieldErrors, 'tags');

  return `
    <div class="modal-overlay" id="hd-create-backdrop" role="dialog" aria-modal="true" aria-labelledby="hd-create-modal-title">
      <div class="modal-content" style="max-width: 580px;">
        <div class="modal-header">
          <h2 id="hd-create-modal-title">Новое обращение в поддержку</h2>
          <button type="button" class="btn-close" data-hd-action="close-create" ${isSubmitting ? 'disabled' : ''}>
            ${iconSvg('x', 18)}
          </button>
        </div>

        <form id="hd-create-form" novalidate>
          <div style="padding: 20px 24px;">
            <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 12px; margin-bottom: 16px; border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); background: var(--bg-body); font-size: 0.82rem;">
              <span class="text-muted">Заявитель: <strong style="color: var(--text-heading);">${escapeHtml(actor.username)}</strong></span>
              <span class="text-muted">Норматив SLA: <strong style="color: var(--accent-primary); font-family: var(--font-mono);">${escapeHtml(formatDurationRu(targetSlaMs))}</strong></span>
            </div>

            <div class="hd-two-cols">
              <div class="input-group">
                <label class="input-label" for="hd-create-category">Категория</label>
                <select id="hd-create-category" class="form-control">
                  ${(Object.keys(CATEGORY_META) as TicketCategory[])
                    .map(
                      (cat) =>
                        `<option value="${cat}" ${draft.category === cat ? 'selected' : ''}>${escapeHtml(CATEGORY_META[cat].label)}</option>`
                    )
                    .join('')}
                </select>
              </div>

              <div class="input-group">
                <label class="input-label" for="hd-create-priority">Приоритет</label>
                <select id="hd-create-priority" class="form-control ${prioErr ? 'hd-form-control-invalid' : ''}">
                  ${(Object.keys(PRIORITY_META) as TicketPriority[])
                    .map(
                      (pr) =>
                        `<option value="${pr}" ${draft.priority === pr ? 'selected' : ''}>${escapeHtml(PRIORITY_META[pr].label)}</option>`
                    )
                    .join('')}
                </select>
                ${prioErr ? `<div class="hd-field-error">${escapeHtml(prioErr)}</div>` : ''}
              </div>
            </div>

            <div class="input-group">
              <label class="input-label" for="hd-create-resource">Связанный ресурс</label>
              <select id="hd-create-resource" class="form-control ${resErr ? 'hd-form-control-invalid' : ''}">
                ${resources
                  .map(
                    (res, idx) =>
                      `<option value="${idx}" ${draft.selectedResourceIndex === idx ? 'selected' : ''}>${escapeHtml(formatResourceSummary(res))}</option>`
                  )
                  .join('')}
              </select>
              ${resErr ? `<div class="hd-field-error">${escapeHtml(resErr)}</div>` : ''}
            </div>

            ${
              selectedResource.kind === 'quota'
                ? `
                  <div class="input-group">
                    <label class="input-label" for="hd-create-quota-delta">Запрашиваемое изменение лимитов</label>
                    <input
                      type="text"
                      id="hd-create-quota-delta"
                      class="form-control ${resErr ? 'hd-form-control-invalid' : ''}"
                      placeholder="+4 vCPU, +8 ГБ RAM"
                      value="${escapeHtml(draft.customQuotaDelta)}"
                    />
                  </div>
                `
                : ''
            }

            <div class="input-group">
              <label class="input-label" for="hd-create-title">Тема обращения</label>
              <input
                type="text"
                id="hd-create-title"
                class="form-control ${titleErr ? 'hd-form-control-invalid' : ''}"
                placeholder="Краткая суть проблемы (6–120 символов)"
                value="${escapeHtml(draft.title)}"
              />
              ${titleErr ? `<div class="hd-field-error">${escapeHtml(titleErr)}</div>` : ''}
            </div>

            <div class="input-group">
              <label class="input-label" for="hd-create-desc">Описание</label>
              <textarea
                id="hd-create-desc"
                rows="4"
                class="form-control ${descErr ? 'hd-form-control-invalid' : ''}"
                placeholder="Симптомы, вывод логов, время возникновения или обоснование запроса"
              >${escapeHtml(draft.description)}</textarea>
              ${descErr ? `<div class="hd-field-error">${escapeHtml(descErr)}</div>` : ''}
            </div>

            <div class="input-group" style="margin-bottom: 0;">
              <label class="input-label" for="hd-create-tags">Теги через запятую (необязательно)</label>
              <input
                type="text"
                id="hd-create-tags"
                class="form-control ${tagsErr ? 'hd-form-control-invalid' : ''}"
                placeholder="kubevirt, lvm, tls"
                value="${escapeHtml(draft.tagsRaw)}"
              />
              ${tagsErr ? `<div class="hd-field-error">${escapeHtml(tagsErr)}</div>` : ''}
            </div>
          </div>

          <div class="modal-actions">
            <button type="button" class="btn btn-secondary" data-hd-action="close-create" ${isSubmitting ? 'disabled' : ''}>
              Отмена
            </button>
            <button type="submit" class="btn btn-primary" ${isSubmitting ? 'disabled' : ''}>
              ${isSubmitting ? '<span class="spinner"></span> Создание...' : `${iconSvg('plus', 15)} Создать обращение`}
            </button>
          </div>
        </form>
      </div>
    </div>
  `;
}
