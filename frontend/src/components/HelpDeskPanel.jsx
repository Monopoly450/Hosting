import { useEffect, useRef } from 'react';
import { mountHelpDesk } from '../../helpdesk-ts/src/mount.ts';

/**
 * Монтирует TypeScript-модуль `helpdesk-ts` непосредственно
 * во вкладку «Поддержка (HelpDesk)» панели ByteBurners Hosting.
 */
export default function HelpDeskPanel({ username, userRole, onNavigateToResource }) {
  const containerRef = useRef(null);
  const instanceRef = useRef(null);
  const navCallbackRef = useRef(onNavigateToResource);

  useEffect(() => {
    navCallbackRef.current = onNavigateToResource;
  }, [onNavigateToResource]);

  useEffect(() => {
    if (!containerRef.current) return undefined;

    const effectiveUsername = username || localStorage.getItem('aegis_username') || 'student';
    const effectiveRole = userRole === 'admin' ? 'admin' : 'student';

    const app = mountHelpDesk(containerRef.current, {
      layout: 'embedded',
      initialActor: {
        username: effectiveUsername,
        displayName: effectiveUsername,
        role: effectiveRole,
      },
      getHostingAuthToken: () =>
        localStorage.getItem('aegis_admin_token') ||
        localStorage.getItem('aegis_token'),
      onNavigateToResource: (target) => {
        if (navCallbackRef.current) {
          navCallbackRef.current(target);
        }
      },
    });

    instanceRef.current = app;

    return () => {
      app.destroy();
      instanceRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!instanceRef.current) return;
    const effectiveUsername = username || localStorage.getItem('aegis_username') || 'student';
    const effectiveRole = userRole === 'admin' ? 'admin' : 'student';
    instanceRef.current.setActor({
      username: effectiveUsername,
      displayName: effectiveUsername,
      role: effectiveRole,
    });
  }, [username, userRole]);

  return <div ref={containerRef} />;
}
