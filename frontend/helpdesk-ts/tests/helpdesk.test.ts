import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_FILTER_STATE,
  computeDashboardMetrics,
  queryTickets,
  scopeTicketsForActor,
} from '../src/domain/collections.ts';
import {
  formatResourceLiveSublabel,
  formatResourceSummary,
  getAdminJumpLabel,
  getCategoryTabLabel,
  getServiceNavigationLabel,
} from '../src/domain/metadata.ts';
import {
  computeLiveChatsSignature,
  computeTicketsSignature,
} from '../src/domain/realtime.ts';
import {
  pickLeastLoadedSpecialist,
  resolveTicketAssignee,
} from '../src/domain/routing.ts';
import {
  computeTargetSlaDurationMs,
  evaluateTicketSla,
} from '../src/domain/sla.ts';
import {
  computeNextSlaPauseFields,
  validateStatusTransition,
} from '../src/domain/stateMachine.ts';
import {
  validateAddMessageInput,
  validateCreateTicketInput,
} from '../src/domain/validation.ts';
import { HelpDeskServiceError } from '../src/services/errors.ts';
import { LocalStorageHelpDeskGateway } from '../src/services/localStorageGateway.ts';
import { buildInitialSeedTickets } from '../src/services/seedData.ts';
import type { HelpDeskActor, SupportTicket } from '../src/types/helpdesk.ts';
import { filterLiveChatThreads } from '../src/ui/adminLiveChatView.ts';
import { renderSimpleClientCreateDrawerInnerHtml } from '../src/ui/clientSupportView.ts';
import {
  formatSpecialistLoadSublabel,
  renderCountBadgeHtml,
} from '../src/ui/dom.ts';

const CLIENT_IVAN: HelpDeskActor = {
  username: 'student_ivan',
  displayName: 'Иван Петров',
  role: 'student',
};

const CLIENT_ANNA: HelpDeskActor = {
  username: 'student_anna',
  displayName: 'Анна Соколова',
  role: 'student',
};

const ADMIN_ACTOR: HelpDeskActor = {
  username: 'admin',
  displayName: 'Инженер',
  role: 'admin',
};

/** Простая реализация window.localStorage в памяти для запуска в Node.js */
function installMockWindowStorage(): Map<string, string> {
  const map = new Map<string, string>();
  const storage: Storage = {
    get length(): number {
      return map.size;
    },
    clear(): void {
      map.clear();
    },
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number): string | null {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      map.delete(key);
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
  };
  Object.defineProperty(globalThis, 'window', {
    value: { localStorage: storage },
    configurable: true,
    writable: true,
  });
  return map;
}

test('Конечный автомат статусов соблюдает права ролей и обязательность резолюции', () => {
  const nowMs = Date.UTC(2026, 11, 9, 12, 0, 0);
  const seed = buildInitialSeedTickets(nowMs);
  const newTicket = seed.find((t) => t.status === 'new');
  if (!newTicket) {
    throw new Error('Ожидался стартовый тикет в статусе new');
  }

  // Клиент не может взять обращение в работу
  const clientTake = validateStatusTransition(newTicket, CLIENT_IVAN, {
    ticketId: newTicket.id,
    nextStatus: 'in_progress',
  });
  assert.equal(clientTake.ok, false);

  // Админ может взять в работу
  const adminTake = validateStatusTransition(newTicket, ADMIN_ACTOR, {
    ticketId: newTicket.id,
    nextStatus: 'in_progress',
  });
  assert.equal(adminTake.ok, true);

  // Нельзя перевести `in_progress` -> `resolved` без подробного описания решения
  const inProgressTicket: SupportTicket = { ...newTicket, status: 'in_progress' };
  const missingResolution = validateStatusTransition(
    inProgressTicket,
    ADMIN_ACTOR,
    {
      ticketId: inProgressTicket.id,
      nextStatus: 'resolved',
      resolutionSummary: 'Готово',
    }
  );
  assert.equal(missingResolution.ok, false);

  const validResolution = validateStatusTransition(
    inProgressTicket,
    ADMIN_ACTOR,
    {
      ticketId: inProgressTicket.id,
      nextStatus: 'resolved',
      resolutionSummary:
        'Перезапущен LVM-том на узле worker-02, проверена скорость записи fio.',
    }
  );
  assert.equal(validResolution.ok, true);
});

test('Движок SLA ставит таймер на паузу в статусе waiting_customer и корректно фиксирует накопленную паузу', () => {
  const baseMs = Date.UTC(2026, 11, 9, 10, 0, 0);
  const targetMs = computeTargetSlaDurationMs('critical', 'network_dns_tls'); // 60 мин
  assert.equal(targetMs, 60 * 60 * 1000);

  const ticket: SupportTicket = {
    ...buildInitialSeedTickets(baseMs)[0]!,
    category: 'network_dns_tls',
    priority: 'critical',
    status: 'waiting_customer',
    createdAt: new Date(baseMs).toISOString(),
    updatedAt: new Date(baseMs + 20 * 60_000).toISOString(),
    slaPausedTotalMs: 0,
    // Поставлен на паузу через 20 минут после создания
    slaPausedAt: new Date(baseMs + 20 * 60_000).toISOString(),
  };

  // Прошло 3 часа с момента создания (2 ч 40 мин на паузе) — SLA НЕ должен быть нарушен!
  const snapDuringPause = evaluateTicketSla(ticket, baseMs + 180 * 60_000);
  assert.equal(snapDuringPause.state, 'paused');
  assert.equal(snapDuringPause.activeElapsedMs, 20 * 60_000);
  assert.equal(snapDuringPause.remainingMs, 40 * 60_000);

  // Выход из паузы обратно в `in_progress` фиксирует 160 минут паузы
  const resumed = computeNextSlaPauseFields(
    ticket,
    'in_progress',
    new Date(baseMs + 180 * 60_000).toISOString()
  );
  assert.equal(resumed.slaPausedAt, null);
  assert.equal(resumed.slaPausedTotalMs, 160 * 60_000);

  // На 59 мин 50 сек из 60 мин (99.7% окна, дедлайн ещё НЕ наступил) процент не округляется ложно до 100%
  const nearDeadlineTicket: SupportTicket = {
    ...ticket,
    status: 'in_progress',
    slaPausedAt: null,
    slaPausedTotalMs: 0,
  };
  const nearSnap = evaluateTicketSla(nearDeadlineTicket, baseMs + 59 * 60_000 + 50_000);
  assert.equal(nearSnap.state, 'at_risk');
  assert.equal(nearSnap.usedPercent, 99);

  // Переоткрытие тикета из `resolved` -> `in_progress` спустя 2 дня засчитывает ожидание клиента в паузу SLA
  const resolvedTicket: SupportTicket = {
    ...nearDeadlineTicket,
    status: 'resolved',
    resolvedAt: new Date(baseMs + 15 * 60_000).toISOString(),
  };
  const reopenTimeMs = baseMs + 48 * 60 * 60_000;
  const afterReopenPause = computeNextSlaPauseFields(
    resolvedTicket,
    'in_progress',
    new Date(reopenTimeMs).toISOString()
  );
  const reopenedTicket: SupportTicket = {
    ...resolvedTicket,
    status: 'in_progress',
    resolvedAt: null,
    slaPausedTotalMs: afterReopenPause.slaPausedTotalMs,
    slaPausedAt: afterReopenPause.slaPausedAt,
  };
  const reopenedSnap = evaluateTicketSla(reopenedTicket, reopenTimeMs);
  assert.equal(reopenedSnap.state, 'within_sla');
  assert.equal(reopenedSnap.activeElapsedMs, 15 * 60_000);
  assert.equal(reopenedSnap.usedPercent, 25);

  // Пустая очередь не возвращает фиктивные 100% соблюдения SLA
  const emptyMetrics = computeDashboardMetrics([], baseMs);
  assert.equal(emptyMetrics.slaCompliancePercent, null);
  assert.equal(emptyMetrics.slaEligibleCount, 0);
});

test('RBAC-фильтрация скрывает чужие тикеты и внутренние заметки инженеров от клиентов', () => {
  const seed = buildInitialSeedTickets(Date.now());
  const ivanView = scopeTicketsForActor(seed, CLIENT_IVAN);

  assert.ok(ivanView.length > 0);
  assert.ok(ivanView.every((t) => t.authorUsername === 'student_ivan'));
  assert.ok(
    ivanView.every((t) => t.messages.every((m) => m.isInternal === false))
  );

  const adminView = scopeTicketsForActor(seed, ADMIN_ACTOR);
  assert.equal(adminView.length, seed.length);
  assert.ok(adminView.some((t) => t.messages.some((m) => m.isInternal)));

  const sorted = queryTickets(adminView, DEFAULT_FILTER_STATE);
  assert.equal(sorted[0]?.code, 'HD-1043'); // Просроченный SLA идёт первым в очереди

  const metrics = computeDashboardMetrics(adminView);
  assert.equal(metrics.totalVisible, 5);
  assert.equal(metrics.breachedCount, 1);
  assert.equal(metrics.atRiskCount, 1);
  assert.equal(metrics.waitingCustomerCount, 1);
});

test('Валидация блокирует некорректный ввод, дубликаты тикетов и критический приоритет для квот', () => {
  const seed = buildInitialSeedTickets(Date.now());

  const badQuotaPriority = validateCreateTicketInput(
    {
      title: 'Прошу увеличить квоту CPU для учебного проекта',
      description: 'Не хватает ядер процессора для запуска третьей виртуальной машины.',
      category: 'quota_billing',
      priority: 'critical',
      resource: {
        kind: 'quota',
        id: 'q1',
        name: 'Лимит CPU',
        requestedDelta: '+4 vCPU',
      },
      tagsRaw: 'quota, cpu',
    },
    CLIENT_IVAN,
    seed
  );
  assert.equal(badQuotaPriority.ok, false);

  // Попытка клиента оставить внутреннюю инженерную заметку отклоняется
  const internalFromClient = validateAddMessageInput(seed[0]!, CLIENT_IVAN, {
    ticketId: seed[0]!.id,
    body: 'Пытаюсь написать внутреннюю заметку',
    isInternal: true,
  });
  assert.equal(internalFromClient.ok, false);

  // Нет доступа к чужому тикету
  const foreignReply = validateAddMessageInput(seed[0]!, CLIENT_ANNA, {
    ticketId: seed[0]!.id,
    body: 'Чужое обращение',
    isInternal: false,
  });
  assert.equal(foreignReply.ok, false);

  // Администратор обрабатывает обращения, но не создаёт клиентские тикеты
  const adminCreate = validateCreateTicketInput(
    {
      title: 'Проверка запрета создания для администратора',
      description: 'Администратор не должен иметь возможности создавать новые клиентские обращения.',
      category: 'vm_compute',
      priority: 'normal',
      resource: { kind: 'general', id: 'general', name: 'Общий вопрос' },
      tagsRaw: '',
    },
    ADMIN_ACTOR,
    seed
  );
  assert.equal(adminCreate.ok, false);
});

test('LocalStorageHelpDeskGateway сохраняет данные, автоматически снимает паузу SLA при ответе клиента и воспроизводит сбой API', async () => {
  installMockWindowStorage();

  const gw = new LocalStorageHelpDeskGateway({
    storageKey: 'test_hd_store',
    latencyMs: 0,
  });

  const created = await gw.createTicket(CLIENT_IVAN, {
    title: 'Не монтируется сетевой LVM-диск после перезагрузки ВМ',
    description:
      'Внутри гостевой Ubuntu 24.04 устройство /dev/vdb отсутствует в выводе lsblk.',
    category: 'database_storage',
    priority: 'high',
    resource: {
      kind: 'vm',
      id: 'vm-1',
      name: 'ubuntu-k3s-worker-02',
    },
    tagsRaw: 'lvm, storage',
  });
  assert.equal(created.status, 'new');

  // Переводим от лица админа в `waiting_customer`
  const paused = await gw.changeStatus(ADMIN_ACTOR, {
    ticketId: created.id,
    nextStatus: 'waiting_customer',
    comment: 'Пришлите вывод journalctl -b',
  });
  assert.equal(paused.status, 'waiting_customer');
  assert.ok(paused.slaPausedAt !== null);

  // Клиент отвечает -> статус автоматически становится `in_progress`, пауза SLA закрыта!
  const afterReply = await gw.addMessage(CLIENT_IVAN, {
    ticketId: created.id,
    body: 'Прикладываю логи загрузки ядра, ошибка virtio_blk.',
    isInternal: false,
  });
  const sigBefore = computeTicketsSignature([paused]);
  const sigAfter = computeTicketsSignature([afterReply]);
  assert.notEqual(sigBefore, sigAfter);

  // Проверка восстановления из localStorage новым экземпляром шлюза
  const gwReloaded = new LocalStorageHelpDeskGateway({
    storageKey: 'test_hd_store',
    latencyMs: 0,
  });
  const reloadedList = await gwReloaded.listTickets(CLIENT_IVAN);
  assert.ok(reloadedList.some((t) => t.id === created.id && t.status === 'in_progress'));

  // Воспроизводимый сценарий отказа асинхронной операции (тумблер и маркер [FAIL])
  gwReloaded.setFailureSimulation(true);
  await assert.rejects(
    () => gwReloaded.listTickets(CLIENT_IVAN),
    (err: unknown) =>
      err instanceof HelpDeskServiceError && err.code === 'SIMULATED_FAILURE'
  );

  gwReloaded.setFailureSimulation(false);
  await assert.rejects(
    () =>
      gwReloaded.addMessage(CLIENT_IVAN, {
        ticketId: created.id,
        body: 'Проверка маркера [FAIL] в сообщении',
        isInternal: false,
      }),
    (err: unknown) =>
      err instanceof HelpDeskServiceError && err.code === 'SIMULATED_FAILURE'
  );
});

test('Привязка живых сервисов хостинга, быстрые переходы админа и удаление обращений клиентом и администратором', async () => {
  installMockWindowStorage();

  const gw = new LocalStorageHelpDeskGateway({
    storageKey: 'test_hd_delete_and_link',
    latencyMs: 0,
  });

  // 1. Клиент создаёт обращение без конкретного сервиса, а затем привязывает работающий деплой
  const ticket = await gw.createTicket(CLIENT_IVAN, {
    title: 'Приложение возвращает 502 Bad Gateway после деплоя',
    description:
      'Контейнер успешно собрался из ветки main, но внешний домен отвечает 502.',
    category: 'deployment_ci',
    priority: 'high',
    resource: {
      kind: 'general',
      id: 'general',
      name: 'Общий вопрос по панели ByteBurners',
    },
    tagsRaw: 'deploy, 502',
  });

  const liveDeployResource = {
    kind: 'deployment' as const,
    id: 'dep-17',
    rawId: 17,
    name: 'ivan-fastapi-prod',
    stack: 'compose',
    appPort: 8000,
    deployStatus: 'Running',
    vmName: 'ivan-fastapi-prod-vm',
  };

  // Чужой студент не может менять привязанный сервис
  await assert.rejects(
    () => gw.updateResource(CLIENT_ANNA, ticket.id, liveDeployResource),
    (err: unknown) =>
      err instanceof HelpDeskServiceError && err.code === 'FORBIDDEN'
  );

  // Автор обращения привязывает свой живой сервис
  const updatedWithService = await gw.updateResource(
    CLIENT_IVAN,
    ticket.id,
    liveDeployResource
  );
  assert.equal(updatedWithService.resource.kind, 'deployment');
  assert.equal(updatedWithService.resource.name, 'ivan-fastapi-prod');
  assert.ok(
    formatResourceSummary(updatedWithService.resource).includes('ivan-fastapi-prod')
  );
  assert.ok(
    formatResourceLiveSublabel(updatedWithService.resource).includes('Running')
  );
  assert.equal(
    getAdminJumpLabel(updatedWithService.resource, ticket.authorUsername),
    'Открыть деплой «ivan-fastapi-prod»'
  );

  // 2. Чужой студент не может удалить обращение Ивана
  await assert.rejects(
    () => gw.deleteTicket(CLIENT_ANNA, ticket.id),
    (err: unknown) =>
      err instanceof HelpDeskServiceError && err.code === 'FORBIDDEN'
  );

  // 3. Автор обращения может удалить своё обращение
  const deletedByClient = await gw.deleteTicket(CLIENT_IVAN, ticket.id);
  assert.equal(deletedByClient.deletedId, ticket.id);
  const afterClientDelete = await gw.listTickets(CLIENT_IVAN);
  assert.equal(
    afterClientDelete.some((t) => t.id === ticket.id),
    false
  );

  // 4. Администратор может удалить любое обращение в очереди
  const annaTicket = await gw.createTicket(CLIENT_ANNA, {
    title: 'Тестовое обращение для проверки удаления администратором',
    description:
      'Создано ошибочно при проверке почтового домена и больше не актуально.',
    category: 'network_dns_tls',
    priority: 'low',
    resource: {
      kind: 'mail',
      id: 'mail-3',
      rawId: 3,
      name: 'dev@anna.ru',
      quotaMb: 500,
    },
    tagsRaw: '',
  });
  assert.equal(
    getAdminJumpLabel(annaTicket.resource, annaTicket.authorUsername),
    'К почте «dev@anna.ru»'
  );

  const deletedByAdmin = await gw.deleteTicket(ADMIN_ACTOR, annaTicket.id);
  assert.equal(deletedByAdmin.deletedId, annaTicket.id);

  const gwReloaded = new LocalStorageHelpDeskGateway({
    storageKey: 'test_hd_delete_and_link',
    latencyMs: 0,
  });
  const adminAll = await gwReloaded.listTickets(ADMIN_ACTOR);
  assert.equal(
    adminAll.some((t) => t.id === annaTicket.id || t.id === ticket.id),
    false
  );

  // 5. Для тикетов без конкретного инстанса (`general`) формируется переход во вкладку раздела
  assert.equal(getCategoryTabLabel('deployment_ci', 'admin'), 'Деплой приложений');
  assert.equal(
    getServiceNavigationLabel(
      { kind: 'general', id: 'general', name: 'Общий вопрос' },
      'database_storage',
      'student_ivan',
      'admin'
    ),
    'Открыть вкладку «Базы данных»'
  );
  assert.equal(
    getServiceNavigationLabel(
      { kind: 'quota', id: 'q1', name: 'Квота', requestedDelta: '+4 vCPU' },
      'quota_billing',
      'student_ivan',
      'student'
    ),
    'Открыть вкладку «Виртуальные машины»'
  );
});

test('Выбор специалиста клиентом и автораспределение заявки наименее загруженному преподавателю/админу', async () => {
  installMockWindowStorage();

  const gw = new LocalStorageHelpDeskGateway({
    storageKey: 'test_hd_specialist_routing',
    latencyMs: 0,
  });

  // В стартовых демо-данных у `admin` уже есть активные заявки, а у `teacher_smirnov` — 0
  const avail = await gw.listAvailableResources(CLIENT_IVAN);
  const specs = avail.specialists ?? [];
  assert.equal(specs.length, 2);
  const least = pickLeastLoadedSpecialist(specs);
  assert.equal(least?.username, 'teacher_smirnov');
  assert.equal(least?.activeTicketsCount, 0);

  // 1. Клиент НЕ указывает специалиста -> заявка автоматически уходит наименее загруженному (`teacher_smirnov`)
  const autoRouted = await gw.createTicket(CLIENT_IVAN, {
    title: 'Автораспределение вопроса наименее загруженному специалисту',
    description:
      'Клиент не выбрал конкретного преподавателя — система должна выбрать наименее занятого.',
    category: 'vm_compute',
    priority: 'normal',
    resource: { kind: 'general', id: 'general', name: 'Общий вопрос' },
    tagsRaw: '',
    preferredAssignee: null,
  });
  assert.equal(autoRouted.assigneeUsername, 'teacher_smirnov');

  // 2. Клиент явно выбирает основного администратора (`admin`) -> заявка уходит именно `admin`
  const explicitAdmin = await gw.createTicket(CLIENT_ANNA, {
    title: 'Прямое обращение к основному администратору хостинга',
    description:
      'Клиент явно указал основного администратора в выпадающем списке специалистов.',
    category: 'security_access',
    priority: 'high',
    resource: { kind: 'general', id: 'general', name: 'Общий вопрос' },
    tagsRaw: '',
    preferredAssignee: 'admin',
  });
  assert.equal(explicitAdmin.assigneeUsername, 'admin');

  // 3. Проверка чистой функции resolveTicketAssignee при перекосе нагрузки в обратную сторону
  const balanced = resolveTicketAssignee(
    [
      {
        username: 'admin',
        displayName: 'admin (Основной администратор)',
        roleLabel: 'Основной администратор',
        activeTicketsCount: 1,
        totalTicketsCount: 3,
      },
      {
        username: 'teacher_smirnov',
        displayName: 'teacher_smirnov (Преподаватель)',
        roleLabel: 'Преподаватель',
        activeTicketsCount: 4,
        totalTicketsCount: 4,
      },
    ],
    ''
  );
  assert.equal(balanced?.username, 'admin');
});

test('Прямой онлайн-чат (всплывающее окно клиента и вкладка «Чат» у админа/преподавателя)', async () => {
  installMockWindowStorage();

  const gw = new LocalStorageHelpDeskGateway({
    storageKey: 'test_hd_live_chat',
    latencyMs: 0,
  });

  const teacherActor: HelpDeskActor = {
    username: 'teacher_smirnov',
    displayName: 'Смирнов А.В. (Преподаватель)',
    role: 'admin',
  };

  // Изначально живых чатов нет
  assert.deepEqual(await gw.listLiveChats(CLIENT_IVAN), []);
  const sig0 = computeLiveChatsSignature([]);
  assert.equal(sig0, '');

  // Студент пишет напрямую в чат без создания заявки — диалог уходит наименее загруженному (`teacher_smirnov`)
  const createdThread = await gw.sendLiveChatMessage(CLIENT_IVAN, {
    body: 'Здравствуйте! Подскажите, какой порт у внутреннего PostgreSQL?',
  });
  assert.equal(createdThread.studentUsername, 'student_ivan');
  assert.equal(createdThread.assigneeUsername, 'teacher_smirnov');
  assert.equal(createdThread.awaitingSupport, true);
  assert.equal(createdThread.messages.length, 1);

  const sig1 = computeLiveChatsSignature([createdThread]);
  assert.notEqual(sig1, sig0);

  // Другой студент не видит чужой онлайн-чат
  assert.deepEqual(await gw.listLiveChats(CLIENT_ANNA), []);

  // Администратор и преподаватель видят все диалоги во вкладке «Чат» и могут фильтровать их
  const allForAdmin = await gw.listLiveChats(ADMIN_ACTOR);
  assert.equal(allForAdmin.length, 1);
  assert.equal(
    filterLiveChatThreads(allForAdmin, 'awaiting', '', 'admin').length,
    1
  );
  assert.equal(
    filterLiveChatThreads(allForAdmin, 'mine', '', 'teacher_smirnov').length,
    1
  );
  assert.equal(
    filterLiveChatThreads(allForAdmin, 'mine', '', 'admin').length,
    0
  );

  // Преподаватель сразу отвечает во вкладке «Чат» -> awaitingSupport переключается в false
  const answered = await gw.sendLiveChatMessage(teacherActor, {
    threadId: createdThread.id,
    body: 'Внутри кластера PostgreSQL слушает стандартный порт 5432.',
  });
  assert.equal(answered.awaitingSupport, false);
  assert.equal(answered.messages.length, 2);
  assert.equal(answered.messages[1]?.authorRole, 'admin');

  // Переназначение диалога на основного администратора и удаление чата
  const reassigned = await gw.assignLiveChat(
    teacherActor,
    createdThread.id,
    'admin'
  );
  assert.equal(reassigned.assigneeUsername, 'admin');

  await gw.deleteLiveChat(ADMIN_ACTOR, createdThread.id);
  assert.deepEqual(await gw.listLiveChats(ADMIN_ACTOR), []);
});

test('Шторка создания обращения рендерит 2 вкладки: «Выбор сервиса» и «Общие вопросы»', () => {
  const resources = [
    {
      kind: 'database' as const,
      id: 'db-1',
      name: 'rtgrgr',
      engine: 'postgresql' as const,
    },
    {
      kind: 'general' as const,
      id: 'general',
      name: 'Общий вопрос по панели ByteBurners',
    },
    {
      kind: 'quota' as const,
      id: 'quota-u1',
      name: 'Квота аккаунта',
    },
  ];

  const serviceHtml = renderSimpleClientCreateDrawerInnerHtml({
    isOpen: true,
    createTab: 'service',
    generalTopic: 'general',
    animateTabPanel: true,
    resources,
    selectedResourceIndex: 0,
    customQuotaDelta: '+4 vCPU',
    isUrgent: false,
    title: '',
    description: '',
    fieldErrors: [],
    openSelectId: null,
    isSubmitting: false,
  });
  assert.ok(serviceHtml.includes('Выбор сервиса'));
  assert.ok(serviceHtml.includes('Общие вопросы'));
  assert.ok(serviceHtml.includes('rtgrgr'));
  assert.ok(serviceHtml.includes('is-animating'));

  const quotaHtml = renderSimpleClientCreateDrawerInnerHtml({
    isOpen: true,
    createTab: 'general',
    generalTopic: 'quota',
    animateTabPanel: false,
    resources,
    selectedResourceIndex: 0,
    customQuotaDelta: '+8 vCPU, +16 ГБ RAM',
    isUrgent: false,
    title: '',
    description: '',
    fieldErrors: [],
    openSelectId: null,
    isSubmitting: false,
  });
  assert.ok(quotaHtml.includes('Увеличение квот и лимитов'));
  assert.ok(quotaHtml.includes('hd-create-quota-delta'));

  // Проверка отсутствия нулей на счётчиках и в подписях специалистов
  assert.equal(renderCountBadgeHtml(0), '');
  assert.ok(renderCountBadgeHtml(4, 'alert').includes('4'));
  assert.equal(
    formatSpecialistLoadSublabel(0),
    'Свободен для новых обращений'
  );
  assert.equal(formatSpecialistLoadSublabel(2), 'В работе обращений: 2');
});
