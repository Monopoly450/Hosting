import {
  CATEGORY_META,
  PRIORITY_META,
  formatResourceSummary,
} from '../domain/metadata';
import {
  computeTargetSlaDurationMs,
  formatDurationRu,
} from '../domain/sla';
import type {
  FieldValidationError,
  HelpDeskActor,
  HostingResourceRef,
  TicketCategory,
  TicketPriority,
} from '../types/helpdesk';
import { escapeHtml } from './dom';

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
    <div class="hd-modal-backdrop" id="hd-create-backdrop" role="dialog" aria-modal="true" aria-labelledby="hd-create-modal-title">
      <form class="hd-modal" id="hd-create-form" novalidate>
        <div class="hd-row-top">
          <h3 id="hd-create-modal-title" style="margin:0;font-size:1.1rem;color:var(--hd-text-heading);">
            Новое обращение в техподдержку ByteBurners
          </h3>
          <button type="button" class="hd-btn hd-btn--sm" data-hd-action="close-create" ${isSubmitting ? 'disabled' : ''}>✕</button>
        </div>

        <div class="hd-banner" style="background:var(--hd-bg-body);">
          <span>
            Автор: <strong>${escapeHtml(actor.username)}</strong> ·
            Расчётное окно SLA по выбранным параметрам:
            <strong style="color:var(--hd-accent);font-family:var(--hd-font-mono);">${escapeHtml(formatDurationRu(targetSlaMs))}</strong>
          </span>
        </div>

        <div class="hd-form-grid">
          <div class="hd-form-field">
            <label class="hd-label" for="hd-create-category">Категория инфраструктуры *</label>
            <select id="hd-create-category" class="hd-select">
              ${(Object.keys(CATEGORY_META) as TicketCategory[])
                .map(
                  (cat) =>
                    `<option value="${cat}" ${draft.category === cat ? 'selected' : ''}>${escapeHtml(CATEGORY_META[cat].label)}</option>`
                )
                .join('')}
            </select>
          </div>

          <div class="hd-form-field">
            <label class="hd-label" for="hd-create-priority">Приоритет обращения *</label>
            <select id="hd-create-priority" class="hd-select ${prioErr ? 'hd-select--invalid' : ''}">
              ${(Object.keys(PRIORITY_META) as TicketPriority[])
                .map(
                  (pr) =>
                    `<option value="${pr}" ${draft.priority === pr ? 'selected' : ''}>${escapeHtml(PRIORITY_META[pr].label)}</option>`
                )
                .join('')}
            </select>
            ${prioErr ? `<span class="hd-field-error">${escapeHtml(prioErr)}</span>` : ''}
          </div>
        </div>

        <div class="hd-form-field">
          <label class="hd-label" for="hd-create-resource">Затронутый ресурс аккаунта *</label>
          <select id="hd-create-resource" class="hd-select ${resErr ? 'hd-select--invalid' : ''}">
            ${resources
              .map(
                (res, idx) =>
                  `<option value="${idx}" ${draft.selectedResourceIndex === idx ? 'selected' : ''}>${escapeHtml(formatResourceSummary(res))}</option>`
              )
              .join('')}
          </select>
          ${resErr ? `<span class="hd-field-error">${escapeHtml(resErr)}</span>` : ''}
        </div>

        ${
          selectedResource.kind === 'quota'
            ? `
              <div class="hd-form-field">
                <label class="hd-label" for="hd-create-quota-delta">Запрашиваемое увеличение квоты *</label>
                <input
                  type="text"
                  id="hd-create-quota-delta"
                  class="hd-input ${resErr ? 'hd-input--invalid' : ''}"
                  placeholder="Например: +4 vCPU, +8 ГБ RAM, +50 ГБ LVM"
                  value="${escapeHtml(draft.customQuotaDelta)}"
                />
              </div>
            `
            : ''
        }

        <div class="hd-form-field">
          <label class="hd-label" for="hd-create-title">Тема обращения (6–120 символов) *</label>
          <input
            type="text"
            id="hd-create-title"
            class="hd-input ${titleErr ? 'hd-input--invalid' : ''}"
            placeholder="Кратко укажите проблему или запрос (добавьте [FAIL] для проверки ошибки сети)"
            value="${escapeHtml(draft.title)}"
          />
          ${titleErr ? `<span class="hd-field-error">${escapeHtml(titleErr)}</span>` : ''}
        </div>

        <div class="hd-form-field">
          <label class="hd-label" for="hd-create-desc">Подробное описание (от 15 символов) *</label>
          <textarea
            id="hd-create-desc"
            class="hd-textarea ${descErr ? 'hd-textarea--invalid' : ''}"
            rows="4"
            placeholder="Опишите шаги воспроизведения, вывод логов, время возникновения или обоснование квоты..."
          >${escapeHtml(draft.description)}</textarea>
          ${descErr ? `<span class="hd-field-error">${escapeHtml(descErr)}</span>` : ''}
        </div>

        <div class="hd-form-field">
          <label class="hd-label" for="hd-create-tags">Теги через запятую (до 6 шт., необязательно)</label>
          <input
            type="text"
            id="hd-create-tags"
            class="hd-input ${tagsErr ? 'hd-input--invalid' : ''}"
            placeholder="kubevirt, tls, postgresql, lvm"
            value="${escapeHtml(draft.tagsRaw)}"
          />
          ${tagsErr ? `<span class="hd-field-error">${escapeHtml(tagsErr)}</span>` : ''}
        </div>

        <div class="hd-row-top" style="padding-top:6px;">
          <button type="button" class="hd-btn" data-hd-action="close-create" ${isSubmitting ? 'disabled' : ''}>
            Отмена
          </button>
          <button type="submit" class="hd-btn hd-btn--primary" ${isSubmitting ? 'disabled' : ''}>
            ${isSubmitting ? '<span class="hd-spinner"></span> Отправка обращения...' : 'Зарегистрировать обращение'}
          </button>
        </div>
      </form>
    </div>
  `;
}
