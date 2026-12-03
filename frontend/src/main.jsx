import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'

// Глобальный перехватчик fetch для авторизации в API
const originalFetch = window.fetch;
window.fetch = async (url, options = {}) => {
  const token = localStorage.getItem('aegis_admin_token') || '';
  if (token) {
    options.headers = {
      ...options.headers
    };
    if (token.includes('.')) {
      // Это JWT-подобный токен сессии
      options.headers['Authorization'] = `Bearer ${token}`;
    } else {
      // Это обратная совместимость со старым X-Admin-Token
      options.headers['X-Admin-Token'] = token;
    }
  }
  const method = (options.method || 'GET').toUpperCase();
  const urlStr = typeof url === 'string' ? url : String(url || '');
  const trackProgress = !options._skipNotifTrigger && method !== 'GET' && !urlStr.includes('/api/notifications');
  if (trackProgress) {
    window.dispatchEvent(new CustomEvent('aegis-op-start'));
  }
  try {
    const response = await originalFetch(url, options);
    if (response.status === 401 && !options._skipAuthRedirect && localStorage.getItem('aegis_admin_token')) {
      localStorage.removeItem('aegis_admin_token');
      localStorage.removeItem('aegis_role');
      localStorage.removeItem('aegis_username');
      window.location.reload();
    }
    if (!options._skipNotifTrigger && !urlStr.includes('/api/notifications')) {
      if (method !== 'GET' || response.status >= 500) {
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('aegis-notifications-refresh'));
        }, 350);
      }
    }
    return response;
  } finally {
    if (trackProgress) {
      window.dispatchEvent(new CustomEvent('aegis-op-end'));
    }
  }
};

// Синхронизация реальной видимой высоты экрана (visualViewport) для планшетов и iPadOS/Android:
// на планшетах 100vh превышает реальную область просмотра из-за адресной строки, панели вкладок
// и экранной клавиатуры, из-за чего нижняя часть боковых окон уходила за край экрана.
if (typeof window !== 'undefined' && !window.__aegisViewportBound) {
  window.__aegisViewportBound = true;
  const syncViewportVars = () => {
    const vv = window.visualViewport;
    const h = Math.round(vv && vv.height ? vv.height : window.innerHeight);
    const top = Math.round(vv && vv.offsetTop ? vv.offsetTop : 0);
    if (h > 0) {
      document.documentElement.style.setProperty('--app-height', `${h}px`);
    }
    document.documentElement.style.setProperty('--vv-offset-top', `${top}px`);
  };
  syncViewportVars();
  window.addEventListener('resize', syncViewportVars, { passive: true });
  window.addEventListener('orientationchange', () => setTimeout(syncViewportVars, 60), { passive: true });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncViewportVars, { passive: true });
    window.visualViewport.addEventListener('scroll', syncViewportVars, { passive: true });
  }
}

// Глобальный тактильный отклик (ripple-волна) на любые нажатия и выборы в интерфейсе
if (typeof window !== 'undefined' && !window.__aegisRippleBound) {
  window.__aegisRippleBound = true;
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button && e.button !== 0) return;
      const target = e.target?.closest?.(
        '.btn:not(:disabled), .header-icon-btn:not(:disabled), .nav-item, .tab-btn, .filter-chip, .notif-seg-btn, .os-card, .custom-select-trigger:not(:disabled), .custom-select-option:not(.disabled)'
      );
      if (!target) return;
      const rect = target.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const ripple = document.createElement('span');
      ripple.className = 'aegis-click-ripple';
      const size = Math.min(140, Math.max(rect.width, rect.height) * 1.15);
      ripple.style.width = `${size}px`;
      ripple.style.height = `${size}px`;
      ripple.style.left = `${e.clientX - rect.left}px`;
      ripple.style.top = `${e.clientY - rect.top}px`;
      target.appendChild(ripple);
      ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
      setTimeout(() => ripple.remove(), 550);
    },
    { passive: true }
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
