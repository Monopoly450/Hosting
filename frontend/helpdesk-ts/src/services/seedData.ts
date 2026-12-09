import type { BaseSpecialistIdentity } from '../domain/routing.ts';
import type {
  HelpDeskActor,
  HostingResourceRef,
  SupportTicket,
} from '../types/helpdesk.ts';

/** Демо-профили для переключения ролей в автономном режиме (`npm run dev` / Moodle) */
export const DEMO_ACTORS: readonly HelpDeskActor[] = [
  {
    username: 'student_ivan',
    displayName: 'Иван Петров (Клиент)',
    role: 'student',
  },
  {
    username: 'student_anna',
    displayName: 'Анна Соколова (Клиент)',
    role: 'student',
  },
  {
    username: 'admin',
    displayName: 'Основной администратор (admin)',
    role: 'admin',
  },
  {
    username: 'teacher_smirnov',
    displayName: 'А. Смирнов (Преподаватель)',
    role: 'admin',
  },
];

/** Демо-список специалистов поддержки (основной администратор и преподаватель) */
export const DEMO_SPECIALISTS: readonly BaseSpecialistIdentity[] = [
  {
    username: 'admin',
    displayName: 'admin (Основной администратор)',
    roleLabel: 'Основной администратор',
  },
  {
    username: 'teacher_smirnov',
    displayName: 'teacher_smirnov (Преподаватель)',
    roleLabel: 'Преподаватель',
  },
];

/** Демо-ресурсы пользователей хостинга для привязки при создании тикета в автономном режиме */
export function getDemoResourcesForActor(
  actor: HelpDeskActor
): readonly HostingResourceRef[] {
  const ivanResources: readonly HostingResourceRef[] = [
    {
      kind: 'vm',
      id: 'vm-ubuntu-k3s-02',
      name: 'ubuntu-k3s-worker-02',
      osName: 'Ubuntu 24.04 LTS',
      vcpus: 4,
      ramMb: 8192,
      vmStatus: 'Running',
    },
    {
      kind: 'vm',
      id: 'vm-debian-app-01',
      name: 'debian-backend-01',
      osName: 'Debian 12',
      vcpus: 2,
      ramMb: 4096,
      vmStatus: 'Stopped',
    },
    {
      kind: 'database',
      id: 'db-pg-analytics',
      name: 'pg-analytics',
      engine: 'postgresql',
    },
    {
      kind: 's3',
      id: 's3-ivan-artifacts',
      name: 'ivan-build-artifacts',
      endpoint: 's3.byteburners.local',
    },
    {
      kind: 'domain',
      id: 'dom-ivan-app',
      name: 'app.ivan-dev.ru',
      tlsStatus: 'active',
    },
    {
      kind: 'quota',
      id: 'quota-compute',
      name: 'Лимит вычислительных ресурсов',
      requestedDelta: '+4 vCPU, +8 ГБ RAM',
    },
  ];

  const annaResources: readonly HostingResourceRef[] = [
    {
      kind: 'vm',
      id: 'vm-rocky-shop',
      name: 'rocky-storefront-01',
      osName: 'Rocky Linux 9',
      vcpus: 4,
      ramMb: 8192,
      vmStatus: 'Running',
    },
    {
      kind: 'domain',
      id: 'dom-anna-shop',
      name: 'api.anna-shop.ru',
      tlsStatus: 'error',
    },
    {
      kind: 'database',
      id: 'db-mysql-orders',
      name: 'mysql-orders-prod',
      engine: 'mysql',
    },
    {
      kind: 's3',
      id: 's3-anna-backups',
      name: 'anna-backups',
      endpoint: 's3.byteburners.local',
    },
    {
      kind: 'quota',
      id: 'quota-lvm',
      name: 'Квота сетевых LVM-дисков',
      requestedDelta: '+100 ГБ openebs-lvm',
    },
  ];

  const generalRef: HostingResourceRef = {
    kind: 'general',
    id: 'general',
    name: 'Общий вопрос по панели ByteBurners',
  };

  if (actor.role === 'admin') {
    return [...ivanResources, ...annaResources, generalRef];
  }
  if (actor.username === 'student_anna') {
    return [...annaResources, generalRef];
  }
  return [...ivanResources, generalRef];
}

/**
 * Генерирует стартовый набор реалистичных обращений хостинга относительно текущего времени,
 * чтобы сразу после запуска были наглядно видны все состояния SLA:
 * - просроченный (`breached`),
 * - горящий (`at_risk`),
 * - поставленный на паузу (`paused` в `waiting_customer`) со скрытой заметкой инженера,
 * - ожидающий подтверждения (`resolved`),
 * - успешно закрытый (`closed`).
 */
export function buildInitialSeedTickets(nowMs: number = Date.now()): SupportTicket[] {
  const min = 60 * 1000;
  const hour = 60 * min;
  const isoAt = (offsetMs: number): string => new Date(nowMs + offsetMs).toISOString();

  return [
    {
      id: 'seed-hd-1044',
      code: 'HD-1044',
      title: 'Высокий iowait и зависание SSH на ВМ ubuntu-k3s-worker-02',
      description:
        'После подключения дополнительного сетевого диска openebs-lvm на 60 ГБ нагрузка iowait выросла до 85%, SSH-сессия периодически обрывается по таймауту, консоль VNC отвечает с задержкой.',
      category: 'vm_compute',
      priority: 'critical',
      status: 'new',
      authorUsername: 'student_ivan',
      assigneeUsername: null,
      resource: {
        kind: 'vm',
        id: 'vm-ubuntu-k3s-02',
        name: 'ubuntu-k3s-worker-02',
        osName: 'Ubuntu 24.04 LTS',
        vcpus: 4,
        ramMb: 8192,
      },
      tags: ['kubevirt', 'lvm', 'ssh'],
      resolutionSummary: null,
      satisfactionRating: null,
      // Для critical + vm_compute целевое окно = 50 мин; прошло 41 мин -> осталось 9 мин (at_risk!)
      createdAt: isoAt(-41 * min),
      updatedAt: isoAt(-41 * min),
      firstRespondedAt: null,
      resolvedAt: null,
      closedAt: null,
      slaPausedTotalMs: 0,
      slaPausedAt: null,
      messages: [
        {
          id: 'msg-1044-1',
          authorUsername: 'student_ivan',
          authorRole: 'student',
          body: 'Проверил через веб-терминал: `dmesg` пишет о задержках записи на `/dev/vdb`. Помогите проверить состояние LVM-тома на узле.',
          isInternal: false,
          createdAt: isoAt(-39 * min),
        },
      ],
      history: [],
    },
    {
      id: 'seed-hd-1043',
      code: 'HD-1043',
      title: 'Не выпускается TLS-сертификат Let’s Encrypt для api.anna-shop.ru',
      description:
        'Привязала домен api.anna-shop.ru к деплою магазина. A-запись в Timeweb указывает на IP хостинга уже больше 3 часов, но Caddy возвращает ошибку TLS handshake.',
      category: 'network_dns_tls',
      priority: 'high',
      status: 'in_progress',
      authorUsername: 'student_anna',
      assigneeUsername: 'admin',
      resource: {
        kind: 'domain',
        id: 'dom-anna-shop',
        name: 'api.anna-shop.ru',
        tlsStatus: 'error',
      },
      tags: ['caddy', 'acme', 'tls'],
      resolutionSummary: null,
      satisfactionRating: null,
      // Для high + network_dns_tls окно 4 ч; прошло 5 ч 20 мин -> SLA нарушен (breached)
      createdAt: isoAt(-5 * hour - 20 * min),
      updatedAt: isoAt(-45 * min),
      firstRespondedAt: isoAt(-4 * hour - 50 * min),
      resolvedAt: null,
      closedAt: null,
      slaPausedTotalMs: 0,
      slaPausedAt: null,
      messages: [
        {
          id: 'msg-1043-1',
          authorUsername: 'admin',
          authorRole: 'admin',
          body: 'Взял в диагностику. Вижу в логах aegis-caddy задержку распространения CAA-записи у внешнего DNS-провайдера.',
          isInternal: false,
          createdAt: isoAt(-4 * hour - 50 * min),
        },
        {
          id: 'msg-1043-2',
          authorUsername: 'admin',
          authorRole: 'admin',
          body: 'Внутренняя заметка: нужно проверить `caddy_watchdog_tick` в worker и убедиться, что не висит старый TXT `_acme-challenge`.',
          isInternal: true,
          createdAt: isoAt(-45 * min),
        },
      ],
      history: [
        {
          fromStatus: 'new',
          toStatus: 'in_progress',
          changedBy: 'admin',
          actorRole: 'admin',
          changedAt: isoAt(-4 * hour - 50 * min),
        },
      ],
    },
    {
      id: 'seed-hd-1042',
      code: 'HD-1042',
      title: 'Превышен лимит подключений max_connections в БД pg-analytics',
      description:
        'Приложение падает с `FATAL: remaining connection slots are reserved for non-replication superuser connections`. Можно ли поднять лимит или перезапустить пул?',
      category: 'database_storage',
      priority: 'normal',
      status: 'waiting_customer',
      authorUsername: 'student_ivan',
      assigneeUsername: 'admin',
      resource: {
        kind: 'database',
        id: 'db-pg-analytics',
        name: 'pg-analytics',
        engine: 'postgresql',
      },
      tags: ['postgresql', 'connections'],
      resolutionSummary: null,
      satisfactionRating: null,
      createdAt: isoAt(-6 * hour),
      updatedAt: isoAt(-3 * hour),
      firstRespondedAt: isoAt(-5 * hour - 30 * min),
      resolvedAt: null,
      closedAt: null,
      slaPausedTotalMs: 25 * min,
      // На паузе последние 3 часа — таймер SLA заморожен!
      slaPausedAt: isoAt(-3 * hour),
      messages: [
        {
          id: 'msg-1042-1',
          authorUsername: 'admin',
          authorRole: 'admin',
          body: 'Сейчас в поде БД открыто 97 idle-транзакций от вашего воркера аналитики. Подтвердите, можно ли принудительно завершить зависшие сессии и перезапустить инстанс PostgreSQL?',
          isInternal: false,
          createdAt: isoAt(-3 * hour),
        },
        {
          id: 'msg-1042-2',
          authorUsername: 'admin',
          authorRole: 'admin',
          body: 'Внутренняя заметка: перед рестартом пода сделать внеплановый S3-дамп в служебный бакет владельца.',
          isInternal: true,
          createdAt: isoAt(-2 * hour - 55 * min),
        },
      ],
      history: [
        {
          fromStatus: 'new',
          toStatus: 'in_progress',
          changedBy: 'admin',
          actorRole: 'admin',
          changedAt: isoAt(-5 * hour - 30 * min),
        },
        {
          fromStatus: 'in_progress',
          toStatus: 'waiting_customer',
          changedBy: 'admin',
          actorRole: 'admin',
          changedAt: isoAt(-3 * hour),
          note: 'Ожидаем подтверждения окна рестарта от клиента',
        },
      ],
    },
    {
      id: 'seed-hd-1041',
      code: 'HD-1041',
      title: 'Расширение квоты проекта для стенда дипломной работы',
      description:
        'Для развёртывания кластера из 3 ВМ требуется увеличить лимит аккаунта на +4 vCPU и +8 ГБ оперативной памяти до конца семестра.',
      category: 'quota_billing',
      priority: 'normal',
      status: 'resolved',
      authorUsername: 'student_ivan',
      assigneeUsername: 'admin',
      resource: {
        kind: 'quota',
        id: 'quota-compute',
        name: 'Лимит вычислительных ресурсов',
        requestedDelta: '+4 vCPU, +8 ГБ RAM',
      },
      tags: ['quota', 'cluster'],
      resolutionSummary:
        'Квота пользователя student_ivan увеличена в разделе «Пользователи и квоты»: лимит vCPU поднят до 12 ядер, RAM — до 24 ГБ. Изменения уже активны, перелогин не требуется.',
      satisfactionRating: null,
      createdAt: isoAt(-14 * hour),
      updatedAt: isoAt(-11 * hour),
      firstRespondedAt: isoAt(-13 * hour),
      resolvedAt: isoAt(-11 * hour),
      closedAt: null,
      slaPausedTotalMs: 0,
      slaPausedAt: null,
      messages: [
        {
          id: 'msg-1041-1',
          authorUsername: 'admin',
          authorRole: 'admin',
          body: 'Проверил свободный резерв гипервизора — ресурсы есть. Обновил квоты для вашего аккаунта, проверьте создание кластера и подтвердите закрытие обращения.',
          isInternal: false,
          createdAt: isoAt(-11 * hour),
        },
      ],
      history: [
        {
          fromStatus: 'new',
          toStatus: 'in_progress',
          changedBy: 'admin',
          actorRole: 'admin',
          changedAt: isoAt(-13 * hour),
        },
        {
          fromStatus: 'in_progress',
          toStatus: 'resolved',
          changedBy: 'admin',
          actorRole: 'admin',
          changedAt: isoAt(-11 * hour),
          note: 'Квоты обновлены',
        },
      ],
    },
    {
      id: 'seed-hd-1040',
      code: 'HD-1040',
      title: 'Настройка сервисного ключа доступа к S3-бакету anna-backups',
      description:
        'Подскажите, какой endpoint указывать в AWS CLI для загрузки архивов во внутренний MinIO хостинга?',
      category: 'database_storage',
      priority: 'low',
      status: 'closed',
      authorUsername: 'student_anna',
      assigneeUsername: 'admin',
      resource: {
        kind: 's3',
        id: 's3-anna-backups',
        name: 'anna-backups',
        endpoint: 's3.byteburners.local',
      },
      tags: ['s3', 'minio', 'cli'],
      resolutionSummary:
        'Сгенерирована пара ключей во вкладке «S3 Хранилище», отправлен рабочий пример команды `aws --endpoint-url https://<STORAGE_DOMAIN> s3 cp` с включённым path-style.',
      satisfactionRating: 5,
      createdAt: isoAt(-28 * hour),
      updatedAt: isoAt(-25 * hour),
      firstRespondedAt: isoAt(-27 * hour),
      resolvedAt: isoAt(-26 * hour),
      closedAt: isoAt(-25 * hour),
      slaPausedTotalMs: 0,
      slaPausedAt: null,
      messages: [
        {
          id: 'msg-1040-1',
          authorUsername: 'admin',
          authorRole: 'admin',
          body: 'Используйте `--endpoint-url` из карточки бакета во вкладке S3 Хранилище и флаг `addressing_style = path`.',
          isInternal: false,
          createdAt: isoAt(-26 * hour),
        },
        {
          id: 'msg-1040-2',
          authorUsername: 'student_anna',
          authorRole: 'student',
          body: 'Спасибо, синхронизация заработала!',
          isInternal: false,
          createdAt: isoAt(-25 * hour),
        },
      ],
      history: [
        {
          fromStatus: 'new',
          toStatus: 'in_progress',
          changedBy: 'admin',
          actorRole: 'admin',
          changedAt: isoAt(-27 * hour),
        },
        {
          fromStatus: 'in_progress',
          toStatus: 'resolved',
          changedBy: 'admin',
          actorRole: 'admin',
          changedAt: isoAt(-26 * hour),
        },
        {
          fromStatus: 'resolved',
          toStatus: 'closed',
          changedBy: 'student_anna',
          actorRole: 'student',
          changedAt: isoAt(-25 * hour),
          note: 'Подтверждено клиентом (оценка 5/5)',
        },
      ],
    },
  ];
}
