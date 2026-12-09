import { HostingApiHelpDeskGateway } from './services/hostingApiGateway';
import { LocalStorageHelpDeskGateway } from './services/localStorageGateway';
import { DEMO_ACTORS } from './services/seedData';
import type { HelpDeskActor, HelpDeskGateway } from './types/helpdesk';
import { mountHelpDesk } from './mount';

const root = document.getElementById('helpdesk-app');

if (!root) {
  throw new Error('Не найден корневой контейнер #helpdesk-app в index.html.');
}

// Синхронизируем тему с основной панелью ByteBurners, если она сохранена в браузере
try {
  const savedTheme = window.localStorage.getItem('aegis_theme');
  if (savedTheme === 'light' || savedTheme === 'dark') {
    document.documentElement.setAttribute('data-theme', savedTheme);
  }
} catch {
  // Игнорируем ограничения доступа к localStorage
}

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

// Если автономная панель открыта по ссылке из боевого хостинга (/helpdesk/?source=hosting)
// и у пользователя есть активный JWT-токен, сразу подключаемся к реальному /api/helpdesk
try {
  const token = window.localStorage.getItem('aegis_token');
  if (sourceFromUrl === 'hosting' && token) {
    initialGateway = new HostingApiHelpDeskGateway({
      getAuthToken: () => window.localStorage.getItem('aegis_token'),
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
  // Остаёмся на автономном localStorage
}

mountHelpDesk(root, {
  layout: 'standalone',
  initialGateway,
  initialActor,
  initialSimulateFailure: simulateErrorFromUrl,
});
