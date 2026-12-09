import React, { useState, useEffect, useRef } from 'react';
import { ChevronDown, Check } from 'lucide-react';

export default function CustomSelect({ value, onChange, options, placeholder = 'Выберите значение', className = '', style = {}, disabled = false }) {
    const [isOpen, setIsOpen] = useState(false);
    const [openUpward, setOpenUpward] = useState(false);
    const containerRef = useRef(null);
    const listRef = useRef(null);

    const selectedOption = options.find(opt => String(opt.value) === String(value));
    const displayLabel = selectedOption ? selectedOption.label : placeholder;

    useEffect(() => {
        const handleClickOutside = (event) => {
            if (containerRef.current && !containerRef.current.contains(event.target)) {
                setIsOpen(false);
            }
        };
        document.addEventListener('pointerdown', handleClickOutside);
        return () => document.removeEventListener('pointerdown', handleClickOutside);
    }, []);

    useEffect(() => {
        if (!isOpen || !containerRef.current) return;
        const rect = containerRef.current.getBoundingClientRect();
        const scrollParent = containerRef.current.closest('.slide-over-body, .notif-drawer-body, .modal-content');
        const bottomBound = scrollParent
            ? scrollParent.getBoundingClientRect().bottom
            : (window.visualViewport?.height || window.innerHeight);
        const topBound = scrollParent
            ? scrollParent.getBoundingClientRect().top
            : 0;
        const spaceBelow = bottomBound - rect.bottom;
        const spaceAbove = rect.top - topBound;
        const shouldFlipUp = spaceBelow < 230 && spaceAbove > spaceBelow && spaceAbove > 150;
        setOpenUpward(shouldFlipUp);
        if (!shouldFlipUp && spaceBelow < 230 && listRef.current) {
            requestAnimationFrame(() => {
                listRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            });
        }
    }, [isOpen]);

    const handleSelect = (val) => {
        if (disabled) return;
        onChange({ target: { value: val } });
        setIsOpen(false);
    };

    return (
        <div
            className={`custom-select-container ${isOpen ? 'is-dropdown-open' : ''} ${className}`}
            ref={containerRef}
            style={{ position: 'relative', width: '100%', ...style }}
        >
            <button
                type="button"
                className={`custom-select-trigger form-control ${isOpen ? 'is-open' : ''} ${isOpen && openUpward ? 'is-open-upward' : ''}`}
                onClick={() => !disabled && setIsOpen(!isOpen)}
                disabled={disabled}
                style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    cursor: disabled ? 'not-allowed' : 'pointer',
                    textAlign: 'left',
                    width: '100%',
                    opacity: disabled ? 0.6 : 1,
                }}
            >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{displayLabel}</span>
                <ChevronDown
                    size={16}
                    style={{
                        opacity: 0.75,
                        flexShrink: 0,
                        transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                        transition: 'transform 0.2s cubic-bezier(0.22, 1, 0.36, 1)',
                    }}
                />
            </button>

            {isOpen && (
                <ul ref={listRef} className={`custom-select-options ${openUpward ? 'open-upward' : ''}`}>
                    {options.map((opt) => {
                        const isSelected = String(opt.value) === String(value);
                        return (
                            <li
                                key={opt.value}
                                className={`custom-select-option ${isSelected ? 'selected' : ''} ${opt.disabled ? 'disabled' : ''}`}
                                onClick={() => !opt.disabled && handleSelect(opt.value)}
                                style={{
                                    cursor: opt.disabled ? 'not-allowed' : 'pointer',
                                    opacity: opt.disabled ? 0.5 : 1,
                                }}
                            >
                                <div className="custom-select-opt-text">
                                    <span className="custom-select-opt-label">{opt.label}</span>
                                    {opt.sublabel && (
                                        <span className="custom-select-opt-sub">
                                            {opt.sublabel}
                                        </span>
                                    )}
                                </div>
                                {isSelected && (
                                    <span className="custom-select-opt-check">
                                        <Check size={15} style={{ flexShrink: 0 }} />
                                    </span>
                                )}
                            </li>
                        );
                    })}
                    {options.length === 0 && (
                        <li className="custom-select-option text-muted" style={{ pointerEvents: 'none' }}>
                            Нет доступных вариантов
                        </li>
                    )}
                </ul>
            )}
        </div>
    );
}
