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
    ? 'padding: 0 12px; height: 38px; font-size: 0.85rem;'
    : 'padding: 11px 14px;';

  return `
    <div
      class="custom-select-container ${compact ? 'is-compact' : ''} ${isOpen ? 'is-dropdown-open' : ''}"
      data-hd-select-root="${escapeHtml(id)}"
      style="position: relative; width: 100%; ${style}"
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
          `opacity:0.75;transform:${isOpen ? 'rotate(180deg)' : 'rotate(0deg)'};transition:transform 0.18s cubic-bezier(0.22,1,0.36,1);`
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
                      <div class="hd-select-opt-text">
                        <span class="hd-select-opt-label">
                          ${escapeHtml(item.label)}
                        </span>
                        ${
                          item.sublabel
                            ? `<span class="hd-select-opt-sub">
                                ${escapeHtml(item.sublabel)}
                               </span>`
                            : ''
                        }
                      </div>
                      ${isSelected ? `<span class="hd-select-opt-check">${iconSvg('check', 15)}</span>` : ''}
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
