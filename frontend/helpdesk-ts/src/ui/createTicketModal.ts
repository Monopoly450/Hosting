import {
  CATEGORY_META,
  PRIORITY_META,
  RESOURCE_KIND_LABELS,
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
import { renderCustomSelectHtml, type SelectOptionItem } from './customSelect.ts';
import { escapeHtml } from './dom.ts';
import { iconSvg } from './icons.ts';

export interface CreateModalDraftState {
  readonly isOpen: boolean;
  readonly createTab: 'service' | 'general';
  readonly generalTopic: 'general' | 'quota';
  readonly title: string;
  readonly description: string;
  readonly category: TicketCategory;
  readonly priority: TicketPriority;
  readonly selectedResourceIndex: number;
  readonly preferredAssignee: string;
  readonly customQuotaDelta: string;
  readonly tagsRaw: string;
  readonly fieldErrors: readonly FieldValidationError[];
}

export function createInitialModalDraft(): CreateModalDraftState {
  return {
    isOpen: false,
    createTab: 'service',
    generalTopic: 'general',
    title: '',
    description: '',
    category: 'vm_compute',
    priority: 'normal',
    selectedResourceIndex: 0,
    preferredAssignee: '',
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
 * Боковая шторка создания обращения (`.slide-over-overlay` -> `.slide-over-content`),
 * рендерящаяся через портал в `document.body` поверх всей панели ByteBurners Hosting.
 */
export function renderCreateTicketSlideOverHtml(options: {
  readonly draft: CreateModalDraftState;
  readonly resources: readonly HostingResourceRef[];
  readonly actor: HelpDeskActor;
  readonly openSelectId: string | null;
  readonly isSubmitting: boolean;
}): string {
  const { draft, resources, actor, openSelectId, isSubmitting } = options;
  if (!draft.isOpen) return '';

  const selectedResource =
    resources[draft.selectedResourceIndex] ??
    resources[0] ?? {
      kind: 'general' as const,
      id: 'general' as const,
      name: 'Общий вопрос по панели ByteBurners',
    };

  const categoryItems: readonly SelectOptionItem[] = (
    Object.keys(CATEGORY_META) as TicketCategory[]
  ).map((cat) => ({
    value: cat,
    label: CATEGORY_META[cat].label,
  }));

  const resourceItems: readonly SelectOptionItem[] = resources.map(
    (res, idx) => ({
      value: String(idx),
      label: formatResourceSummary(res),
      sublabel: RESOURCE_KIND_LABELS[res.kind],
    })
  );

  const titleErr = getErr(draft.fieldErrors, 'title');
  const descErr = getErr(draft.fieldErrors, 'description');
  const prioErr = getErr(draft.fieldErrors, 'priority');
  const resErr = getErr(draft.fieldErrors, 'resource');
  const tagsErr = getErr(draft.fieldErrors, 'tags');

  return `
    <div class="slide-over-overlay" id="hd-create-backdrop" role="dialog" aria-modal="true" aria-labelledby="hd-create-drawer-title">
      <div class="slide-over-content" style="max-width: 540px;">
        <div class="slide-over-header">
          <div>
            <h2 id="hd-create-drawer-title">Новое обращение</h2>
            <div class="text-muted" style="font-size: 0.8rem; margin-top: 2px;">
              Заявитель: <strong style="color: var(--text-heading);">${escapeHtml(actor.username)}</strong>
            </div>
          </div>
          <button type="button" class="btn-close" data-hd-action="close-create" ${isSubmitting ? 'disabled' : ''}>
            ${iconSvg('x', 18)}
          </button>
        </div>

        <form id="hd-create-form" novalidate style="display: flex; flex-direction: column; flex: 1 1 0%; min-height: 0; overflow: hidden;">
          <div class="slide-over-body">
            <div class="input-group">
              <label class="input-label">Категория инфраструктуры</label>
              ${renderCustomSelectHtml({
                id: 'create-category',
                value: draft.category,
                items: categoryItems,
                openSelectId,
              })}
            </div>

            <div class="input-group">
              <label class="input-label">Связанный ресурс аккаунта</label>
              ${renderCustomSelectHtml({
                id: 'create-resource',
                value: String(draft.selectedResourceIndex),
                items: resourceItems,
                openSelectId,
                invalid: Boolean(resErr),
              })}
              ${resErr ? `<div class="hd-field-error">${escapeHtml(resErr)}</div>` : ''}
            </div>

            ${
              selectedResource.kind === 'quota'
                ? `
                  <div class="input-group">
                    <label class="input-label" for="hd-create-quota-delta">Запрашиваемое увеличение квот</label>
                    <input
                      type="text"
                      id="hd-create-quota-delta"
                      class="form-control ${resErr ? 'hd-form-control-invalid' : ''}"
                      placeholder="+4 vCPU, +8 ГБ RAM, +50 ГБ LVM"
                      value="${escapeHtml(draft.customQuotaDelta)}"
                    />
                  </div>
                `
                : ''
            }

            <div class="input-group">
              <label class="input-label">Приоритет и расчётное окно реакции SLA</label>
              <div class="hd-priority-grid">
                ${(Object.keys(PRIORITY_META) as TicketPriority[])
                  .map((pr) => {
                    const meta = PRIORITY_META[pr];
                    const targetMs = computeTargetSlaDurationMs(pr, draft.category);
                    const isSelected = draft.priority === pr;
                    const dotColor =
                      pr === 'critical'
                        ? 'var(--status-danger)'
                        : pr === 'high'
                          ? 'var(--status-warning)'
                          : pr === 'normal'
                            ? 'var(--accent-primary)'
                            : 'var(--text-muted)';

                    return `
                      <button
                        type="button"
                        class="hd-priority-tile ${isSelected ? 'is-selected' : ''}"
                        data-hd-pick-priority="${pr}"
                      >
                        <div style="display: flex; align-items: center; justify-content: space-between; width: 100%;">
                          <span style="display: inline-flex; align-items: center; gap: 6px; font-weight: 700; font-size: 0.86rem; color: var(--text-heading);">
                            <span style="width: 7px; height: 7px; border-radius: 50%; background: ${dotColor};"></span>
                            ${escapeHtml(meta.label)}
                          </span>
                          ${isSelected ? `<span style="color: var(--accent-primary); display: inline-flex;">${iconSvg('check', 14)}</span>` : ''}
                        </div>
                        <span style="font-size: 0.76rem; color: var(--text-secondary); font-family: var(--font-mono);">
                          SLA: ${escapeHtml(formatDurationRu(targetMs))}
                        </span>
                      </button>
                    `;
                  })
                  .join('')}
              </div>
              ${prioErr ? `<div class="hd-field-error">${escapeHtml(prioErr)}</div>` : ''}
            </div>

            <div class="input-group">
              <label class="input-label" for="hd-create-title">Тема обращения</label>
              <input
                type="text"
                id="hd-create-title"
                class="form-control ${titleErr ? 'hd-form-control-invalid' : ''}"
                placeholder="Краткая суть проблемы или запроса (6–120 символов)"
                value="${escapeHtml(draft.title)}"
              />
              ${titleErr ? `<div class="hd-field-error">${escapeHtml(titleErr)}</div>` : ''}
            </div>

            <div class="input-group">
              <label class="input-label" for="hd-create-desc">Подробное описание</label>
              <textarea
                id="hd-create-desc"
                rows="5"
                class="form-control ${descErr ? 'hd-form-control-invalid' : ''}"
                placeholder="Опишите симптомы, вывод ошибок, шаги воспроизведения или обоснование лимитов"
              >${escapeHtml(draft.description)}</textarea>
              ${descErr ? `<div class="hd-field-error">${escapeHtml(descErr)}</div>` : ''}
            </div>

            <div class="input-group" style="margin-bottom: 0;">
              <label class="input-label" for="hd-create-tags">Теги через запятую (необязательно)</label>
              <input
                type="text"
                id="hd-create-tags"
                class="form-control ${tagsErr ? 'hd-form-control-invalid' : ''}"
                placeholder="kubevirt, postgresql, lvm, tls"
                value="${escapeHtml(draft.tagsRaw)}"
              />
              ${tagsErr ? `<div class="hd-field-error">${escapeHtml(tagsErr)}</div>` : ''}
            </div>
          </div>

          <div class="slide-over-actions">
            <button type="button" class="btn btn-secondary" data-hd-action="close-create" ${isSubmitting ? 'disabled' : ''}>
              Отмена
            </button>
            <button type="submit" class="btn btn-primary" ${isSubmitting ? 'disabled' : ''}>
              ${isSubmitting ? '<span class="spinner"></span> Отправка...' : `${iconSvg('plus', 16)} Создать обращение`}
            </button>
          </div>
        </form>
      </div>
    </div>
  `;
}
