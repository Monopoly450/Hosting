import { mountHelpDesk } from './mount.ts';
import { HostingApiHelpDeskGateway } from './services/hostingApiGateway.ts';
import { LocalStorageHelpDeskGateway } from './services/localStorageGateway.ts';
import { DEMO_ACTORS } from './services/seedData.ts';
import type { HelpDeskActor, HelpDeskGateway } from './types/helpdesk.ts';

const root = document.getElementById('helpdesk-app');

if (!root) {
  throw new Error('Не найден корневой контейнер #helpdesk-app в index.html.');
}

try {
  const savedTheme = window.localStorage.getItem('aegis_theme');
  if (savedTheme === 'light' || savedTheme === 'dark') {
    document.documentElement.setAttribute('data-theme', savedTheme);
  }
} catch {
  // ignore
}

const getSavedHostingToken = (): string | null => {
  try {
    return (
      window.localStorage.getItem('aegis_admin_token') ||
      window.localStorage.getItem('aegis_token')
    );
  } catch {
    return null;
  }
};

const params = new URLSearchParams(window.location.search);
const simulateErrorFromUrl = params.get('simulateError') === '1';
const sourceFromUrl = params.get('source');

let initialGateway: HelpDeskGateway = new LocalStorageHelpDeskGateway({
  initialSimulateFailure: simulateErrorFromUrl,
});
let initialActor: HelpDeskActor =
  DEMO_ACTORS[0] ?? {
    username: 'student_ivan',
    displayName: 'Иван Петров (Клиент)',
    role: 'student',
  };

try {
  const token = getSavedHostingToken();
  if (sourceFromUrl === 'hosting' && token) {
    initialGateway = new HostingApiHelpDeskGateway({
      getAuthToken: getSavedHostingToken,
      initialSimulateFailure: simulateErrorFromUrl,
    });
    const username = window.localStorage.getItem('aegis_username') || 'admin';
    const role =
      window.localStorage.getItem('aegis_role') === 'admin'
        ? 'admin'
        : 'student';
    initialActor = {
      username,
      displayName: username,
      role,
    };
  }
} catch {
  // remain on localStorage
}

mountHelpDesk(root, {
  layout: 'standalone',
  initialGateway,
  initialActor,
  getHostingAuthToken: getSavedHostingToken,
  initialSimulateFailure: simulateErrorFromUrl,
});
