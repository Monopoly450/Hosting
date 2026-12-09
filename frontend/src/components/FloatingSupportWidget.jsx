import { useEffect, useRef } from 'react';
import { mountFloatingSupportChat } from '../../helpdesk-ts/src/floatingChat.ts';

/**
 * Глобальный всплывающий виджет чата поддержки для пользователей хостинга (`student`).
 * Скрывается только когда пользователь уже находится внутри полноэкранной вкладки «Поддержка».
 */
export default function FloatingSupportWidget({
  username,
  userRole,
  hidden = false,
  onNavigateToResource,
}) {
  const instanceRef = useRef(null);
  const navCallbackRef = useRef(onNavigateToResource);

  useEffect(() => {
    navCallbackRef.current = onNavigateToResource;
  }, [onNavigateToResource]);

  useEffect(() => {
    if (userRole === 'admin' || hidden) {
      if (instanceRef.current) {
        instanceRef.current.destroy();
        instanceRef.current = null;
      }
      return undefined;
    }

    const effectiveUsername = username || localStorage.getItem('aegis_username') || 'student';
    const chat = mountFloatingSupportChat({
      username: effectiveUsername,
      getHostingAuthToken: () =>
        localStorage.getItem('aegis_admin_token') ||
        localStorage.getItem('aegis_token'),
      onNavigateToResource: (target) => {
        if (navCallbackRef.current) {
          navCallbackRef.current(target);
        }
      },
    });
    instanceRef.current = chat;

    return () => {
      chat.destroy();
      instanceRef.current = null;
    };
  }, [userRole, hidden]);

  useEffect(() => {
    if (!instanceRef.current) return;
    const effectiveUsername = username || localStorage.getItem('aegis_username') || 'student';
    instanceRef.current.setUsername(effectiveUsername);
  }, [username]);

  return null;
}
