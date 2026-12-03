import React, { useState, useEffect } from 'react';

/**
 * Тонкая глобальная полоса прогресса в самом верху экрана для мутирующих запросов и операций.
 */
export default function TopRequestProgressBar() {
  const [activeCount, setActiveCount] = useState(0);
  const [visible, setVisible] = useState(false);
  const [pct, setPct] = useState(0);

  useEffect(() => {
    const onStart = () => setActiveCount((c) => c + 1);
    const onEnd = () => setActiveCount((c) => Math.max(0, c - 1));
    window.addEventListener('aegis-op-start', onStart);
    window.addEventListener('aegis-op-end', onEnd);
    return () => {
      window.removeEventListener('aegis-op-start', onStart);
      window.removeEventListener('aegis-op-end', onEnd);
    };
  }, []);

  useEffect(() => {
    let trickleTimer;
    let hideTimer;
    if (activeCount > 0) {
      setVisible(true);
      setPct((p) => (p > 15 && p < 90 ? p : 18));
      trickleTimer = setInterval(() => {
        setPct((p) => (p >= 90 ? p : Math.min(90, p + (p < 55 ? 12 : 4))));
      }, 280);
    } else if (visible) {
      setPct(100);
      hideTimer = setTimeout(() => {
        setVisible(false);
        setPct(0);
      }, 320);
    }
    return () => {
      clearInterval(trickleTimer);
      clearTimeout(hideTimer);
    };
  }, [activeCount]);

  if (!visible) return null;

  return (
    <div className="top-request-bar">
      <div
        className="top-request-bar-fill"
        style={{
          width: `${pct}%`,
          opacity: pct >= 100 ? 0 : 1,
        }}
      />
    </div>
  );
}
