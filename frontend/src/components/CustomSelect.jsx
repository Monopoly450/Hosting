import React, { useState, useEffect, useRef } from 'react';
import { ChevronDown, Check } from 'lucide-react';

export default function CustomSelect({ value, onChange, options, placeholder = 'Выберите значение', className = '', style = {}, disabled = false }) {
    const [isOpen, setIsOpen] = useState(false);
    const containerRef = useRef(null);

    const selectedOption = options.find(opt => String(opt.value) === String(value));
    const displayLabel = selectedOption ? selectedOption.label : placeholder;

    useEffect(() => {
        const handleClickOutside = (event) => {
            if (containerRef.current && !containerRef.current.contains(event.target)) {
                setIsOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const handleSelect = (val) => {
        if (disabled) return;
        onChange({ target: { value: val } });
        setIsOpen(false);
    };

    return (
        <div
            className={`custom-select-container ${className}`}
            ref={containerRef}
            style={{ position: 'relative', width: '100%', ...style }}
        >
            <button
                type="button"
                className={`custom-select-trigger form-control ${isOpen ? 'is-open' : ''}`}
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
                <ul className="custom-select-options">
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
                                <span>{opt.label}</span>
                                {isSelected && <Check size={14} style={{ flexShrink: 0 }} />}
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
