import { escapeHtml } from './dom.ts';
import { iconSvg } from './icons.ts';

export interface SelectOptionItem {
  readonly value: string;
  readonly label: string;
  readonly sublabel?: string;
}

/**
 * Кастомный выпадающий список на чистом TypeScript, полностью повторяющий
 * React-компонент `CustomSelect.jsx` из дизайн-системы ByteBurners Hosting
 * (`.custom-select-container`, `.custom-select-trigger`, `.custom-select-options`).
 */
export function renderCustomSelectHtml(options: {
  readonly id: string;
  readonly value: string;
  readonly items: readonly SelectOptionItem[];
  readonly openSelectId: string | null;
  readonly placeholder?: string;
  readonly invalid?: boolean;
  readonly compact?: boolean;
  readonly style?: string;
  readonly disabled?: boolean;
}): string {
  const {
    id,
    value,
    items,
    openSelectId,
    placeholder = 'Выберите значение',
    invalid = false,
    compact = false,
    style = '',
    disabled = false,
  } = options;

  const isOpen = openSelectId === id && !disabled;
  const selected = items.find((opt) => opt.value === value);
  const displayLabel = selected ? selected.label : placeholder;
  const padStyle = compact
    ? 'padding: 8px 12px; height: 38px; font-size: 0.85rem;'
    : '';

  return `
    <div
      class="custom-select-container"
      data-hd-select-root="${escapeHtml(id)}"
      style="position: relative; ${style}"
    >
      <button
        type="button"
        class="custom-select-trigger form-control ${isOpen ? 'is-open' : ''} ${invalid ? 'hd-form-control-invalid' : ''}"
        data-hd-select-toggle="${escapeHtml(id)}"
        ${disabled ? 'disabled' : ''}
        style="display: flex; justify-content: space-between; align-items: center; gap: 8px; width: 100%; text-align: left; ${padStyle}"
      >
        <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
          ${escapeHtml(displayLabel)}
        </span>
        ${iconSvg(
          'chevronDown',
          15,
          `opacity:0.75;transform:${isOpen ? 'rotate(180deg)' : 'rotate(0deg)'};transition:transform 0.2s cubic-bezier(0.22,1,0.36,1);`
        )}
      </button>

      ${
        isOpen
          ? `
            <ul class="custom-select-options" role="listbox">
              ${items
                .map((item) => {
                  const isSelected = item.value === value;
                  return `
                    <li
                      role="option"
                      aria-selected="${isSelected ? 'true' : 'false'}"
                      class="custom-select-option ${isSelected ? 'selected' : ''}"
                      data-hd-select-pick="${escapeHtml(id)}"
                      data-hd-select-val="${escapeHtml(item.value)}"
                      style="cursor: pointer;"
                    >
                      <div style="display: flex; flex-direction: column; gap: 2px; min-width: 0;">
                        <span style="font-weight: ${item.sublabel ? '600' : '500'}; line-height: 1.3;">
                          ${escapeHtml(item.label)}
                        </span>
                        ${
                          item.sublabel
                            ? `<span style="font-size: 0.75rem; opacity: ${isSelected ? '0.92' : '0.72'}; line-height: 1.3;">
                                ${escapeHtml(item.sublabel)}
                               </span>`
                            : ''
                        }
                      </div>
                      ${isSelected ? iconSvg('check', 14) : ''}
                    </li>
                  `;
                })
                .join('')}
            </ul>
          `
          : ''
      }
    </div>
  `;
}
