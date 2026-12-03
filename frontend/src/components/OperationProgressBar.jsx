import React, { useState, useEffect } from 'react';

/**
 * Универсальный прогресс-бар операций хостинга.
 * - Если передан `progress` (число 0..100), показывает точный процент.
 * - Если передан `active={true}` без `progress`, плавно ведёт полосу 12% -> 92% до завершения операции.
 * - Если `indeterminate={true}`, рисует бегущий индикатор.
 */
export default function OperationProgressBar({
  active = true,
  progress = null,
  indeterminate = false,
  label = 'Выполнение операции...',
  sublabel = '',
  variant = 'primary',
  height = 6,
  showPercent = true,
  compact = false,
  style = {},
}) {
  const [simPct, setSimPct] = useState(14);

  useEffect(() => {
    if (!active || progress !== null || indeterminate) {
      setSimPct(14);
      return;
    }
    setSimPct(16);
    const interval = setInterval(() => {
      setSimPct((prev) => {
        if (prev >= 92) return prev;
        const step = prev < 50 ? 9 : prev < 75 ? 4.5 : 1.5;
        return Math.min(92, Math.round((prev + step) * 10) / 10);
      });
    }, 420);
    return () => clearInterval(interval);
  }, [active, progress, indeterminate]);

  if (!active && progress === null) return null;

  const numericPct = progress !== null
    ? Math.min(100, Math.max(0, Math.round(Number(progress) * 10) / 10))
    : simPct;

  const isRunning = active && (indeterminate || numericPct < 100);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: compact ? '5px' : '7px',
        padding: compact ? 0 : '10px 12px',
        borderRadius: compact ? 0 : 'var(--radius-sm)',
        background: compact ? 'transparent' : 'var(--bg-surface-hover)',
        border: compact ? 'none' : '1px solid var(--border-subtle)',
        ...style,
      }}
    >
      {(label || (showPercent && !indeterminate)) && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', fontSize: compact ? '0.74rem' : '0.78rem' }}>
          <span style={{ color: 'var(--text-secondary)', fontWeight: 500, display: 'inline-flex', alignItems: 'center', gap: '6px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {isRunning && (
              <span
                style={{
                  width: '6px',
                  height: '6px',
                  borderRadius: '50%',
                  background: variant === 'warning' ? 'var(--status-warning)' : variant === 'success' ? 'var(--status-success)' : 'var(--accent-primary)',
                  flexShrink: 0,
                  animation: 'badgePulse 1.4s ease-in-out infinite',
                }}
              />
            )}
            <span>{label}</span>
          </span>
          {showPercent && !indeterminate && (
            <span style={{ fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--text-heading)', flexShrink: 0 }}>
              {numericPct}%
            </span>
          )}
        </div>
      )}
      <div className="progress-track" style={{ height: `${height}px` }}>
        {indeterminate ? (
          <div className={`progress-fill ${variant} indeterminate`} />
        ) : (
          <div
            className={`progress-fill ${variant} ${isRunning ? 'animated' : ''}`}
            style={{ width: `${Math.max(4, numericPct)}%` }}
          />
        )}
      </div>
      {sublabel && (
        <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', lineHeight: 1.35 }}>
          {sublabel}
        </div>
      )}
    </div>
  );
}
