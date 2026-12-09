/**
 * Предметная модель модуля HelpDesk & SLA Center облачного хостинга ByteBurners.
 *
 * Все сущности, состояния, ресурсы хостинга и контракты хранилищ строго типизированы
 * без использования `any`. Для ресурсов хостинга и асинхронных состояний применяются
 * размеченные объединения (Discriminated Unions).
 */

/** Роль пользователя в панели хостинга ByteBurners */
export type UserRole = 'student' | 'admin';

/** Текущий пользователь (актор), выполняющий действие в HelpDesk */
export interface HelpDeskActor {
  readonly username: string;
  readonly displayName: string;
  readonly role: UserRole;
}

/**
 * Статусы обращения (конечный автомат жизненного цикла тикета):
 * - `new` — создано клиентом, ожидает реакции инженера
 * - `in_progress` — в работе у инженера техподдержки
 * - `waiting_customer` — запрошено уточнение у клиента (таймер SLA стоит на паузе!)
 * - `resolved` — инженер предложил решение и заполнил резолюцию
 * - `closed` — решение подтверждено, обращение окончательно закрыто
 * - `cancelled` — отменено автором до завершения работ
 */
export type TicketStatus =
  | 'new'
  | 'in_progress'
  | 'waiting_customer'
  | 'resolved'
  | 'closed'
  | 'cancelled';

/** Приоритет обращения (влияет на целевое окно SLA) */
export type TicketPriority = 'low' | 'normal' | 'high' | 'critical';

/** Категория проблемы в инфраструктуре хостинга */
export type TicketCategory =
  | 'vm_compute'
  | 'network_dns_tls'
  | 'database_storage'
  | 'quota_billing'
  | 'deployment_ci'
  | 'security_access';

/**
 * Размеченное объединение (Discriminated Union) привязанного сервиса хостинга.
 * Охватывает все реальные работающие ресурсы пользователя в ByteBurners Hosting.
 */
export type HostingResourceRef =
  | {
      readonly kind: 'vm';
      readonly id: string;
      readonly rawId?: number;
      readonly name: string;
      readonly osName?: string;
      readonly vcpus?: number;
      readonly ramMb?: number;
      readonly vmStatus?: string;
      readonly ipAddress?: string;
    }
  | {
      readonly kind: 'deployment';
      readonly id: string;
      readonly rawId?: number;
      readonly name: string;
      readonly stack: string;
      readonly appPort?: number;
      readonly deployStatus?: string;
      readonly vmName?: string;
    }
  | {
      readonly kind: 'database';
      readonly id: string;
      readonly rawId?: number;
      readonly name: string;
      readonly engine: 'postgresql' | 'mysql' | 'mariadb';
      readonly dbStatus?: string;
      readonly boundVmName?: string;
    }
  | {
      readonly kind: 's3';
      readonly id: string;
      readonly rawId?: number;
      readonly name: string;
      readonly endpoint?: string;
    }
  | {
      readonly kind: 'volume';
      readonly id: string;
      readonly rawId?: number;
      readonly name: string;
      readonly sizeGb: number;
      readonly volumeStatus?: string;
      readonly attachedVmName?: string;
    }
  | {
      readonly kind: 'cluster';
      readonly id: string;
      readonly rawId?: number;
      readonly name: string;
      readonly clusterStatus?: string;
    }
  | {
      readonly kind: 'domain';
      readonly id: string;
      readonly rawId?: number;
      readonly name: string;
      readonly tlsStatus?: 'active' | 'pending' | 'error';
      readonly targetPort?: number;
    }
  | {
      readonly kind: 'mail';
      readonly id: string;
      readonly rawId?: number;
      readonly name: string;
      readonly quotaMb?: number;
    }
  | {
      readonly kind: 'external_server';
      readonly id: string;
      readonly rawId?: number;
      readonly name: string;
      readonly ipAddress?: string;
      readonly nodeStatus?: string;
    }
  | {
      readonly kind: 'quota';
      readonly id: string;
      readonly name: string;
      readonly requestedDelta: string;
    }
  | {
      readonly kind: 'general';
      readonly id: 'general';
      readonly name: string;
    };

export type ResourceKind = HostingResourceRef['kind'];

/** Сообщение или внутренняя инженерная заметка внутри обращения */
export interface TicketMessage {
  readonly id: string;
  readonly authorUsername: string;
  readonly authorRole: UserRole;
  readonly body: string;
  /** Внутренняя заметка видна только администраторам (`admin`) и скрыта от клиентов (`student`) */
  readonly isInternal: boolean;
  readonly createdAt: string; // ISO-8601
  /** Системная запись о смене статуса или приоритета */
  readonly systemEvent?: string;
}

/** Запись аудита переходов статуса внутри карточки обращения */
export interface StatusTransitionEntry {
  readonly fromStatus: TicketStatus;
  readonly toStatus: TicketStatus;
  readonly changedBy: string;
  readonly actorRole: UserRole;
  readonly changedAt: string; // ISO-8601
  readonly note?: string;
}

/** Основная сущность обращения (тикета) техподдержки */
export interface SupportTicket {
  readonly id: string;
  readonly code: string; // Например, "HD-1042"
  readonly title: string;
  readonly description: string;
  readonly category: TicketCategory;
  readonly priority: TicketPriority;
  readonly status: TicketStatus;
  readonly authorUsername: string;
  readonly assigneeUsername: string | null;
  readonly resource: HostingResourceRef;
  readonly tags: readonly string[];
  /** Итоговое описание решения инженера (обязательно для перехода в `resolved`) */
  readonly resolutionSummary: string | null;
  /** Оценка решения клиентом (1..5) при подтверждении закрытия */
  readonly satisfactionRating: number | null;
  readonly createdAt: string; // ISO-8601
  readonly updatedAt: string; // ISO-8601
  readonly firstRespondedAt: string | null;
  readonly resolvedAt: string | null;
  readonly closedAt: string | null;
  /** Накопленное время паузы SLA (мс), пока тикет находился в `waiting_customer` */
  readonly slaPausedTotalMs: number;
  /** Момент начала текущей паузы SLA (ISO-8601), если сейчас статус `waiting_customer` */
  readonly slaPausedAt: string | null;
  readonly messages: readonly TicketMessage[];
  readonly history: readonly StatusTransitionEntry[];
}

/** Состояние соблюдения SLA для конкретного обращения */
export type SlaHealthState =
  | 'within_sla' // В запасе >= 25% целевого окна
  | 'at_risk' // Осталось < 25% времени до дедлайна («горит»)
  | 'paused' // Таймер приостановлен (ожидается ответ клиента)
  | 'breached' // Дедлайн просрочен на открытом тикете
  | 'met' // Тикет решён/закрыт вовремя
  | 'met_late' // Тикет решён, но с превышением окна SLA
  | 'exempt'; // Тикет отменён автором (`cancelled`)

/** Результат вычисления SLA-метрик тикета на заданный момент времени */
export interface SlaSnapshot {
  readonly targetDurationMs: number;
  readonly activeElapsedMs: number;
  readonly pausedDurationMs: number;
  readonly remainingMs: number;
  readonly effectiveDeadlineIso: string;
  readonly usedPercent: number;
  readonly state: SlaHealthState;
  readonly label: string;
  readonly detailText: string;
}

/** Критерии фильтрации и сортировки коллекции обращений */
export type TicketSortBy =
  | 'sla_urgency'
  | 'updated_desc'
  | 'created_desc'
  | 'priority_desc';

export interface TicketFilterState {
  readonly searchQuery: string;
  readonly status: TicketStatus | 'all' | 'active_only';
  readonly priority: TicketPriority | 'all';
  readonly category: TicketCategory | 'all';
  readonly resourceKind: ResourceKind | 'all';
  readonly slaFilter: 'all' | 'breached' | 'at_risk' | 'paused';
  readonly assigneeScope?: 'all' | 'mine';
  readonly sortBy: TicketSortBy;
}

/** Агрегированная сводка по очереди обращений */
export interface HelpDeskDashboardMetrics {
  readonly totalVisible: number;
  readonly openCount: number;
  readonly waitingCustomerCount: number;
  readonly resolvedOrClosedCount: number;
  readonly breachedCount: number;
  readonly atRiskCount: number;
  /** Число тикетов, участвующих в оценке SLA (все кроме отменённых `cancelled`) */
  readonly slaEligibleCount: number;
  /** Число тикетов, уложившихся в целевое окно SLA (`remainingMs >= 0`) */
  readonly slaCompliantCount: number;
  /** Доля обращений без нарушения SLA (0..100), null если нет оцениваемых тикетов */
  readonly slaCompliancePercent: number | null;
  /** Среднее активное время решения в минутах (MTTR), null если ещё нет решённых */
  readonly avgResolutionMinutes: number | null;
  readonly byCategory: Readonly<Record<TicketCategory, number>>;
  readonly byPriority: Readonly<Record<TicketPriority, number>>;
}

/** Ошибка валидации конкретного поля формы или бизнес-правила */
export interface FieldValidationError {
  readonly field:
    | 'title'
    | 'description'
    | 'category'
    | 'priority'
    | 'resource'
    | 'tags'
    | 'messageBody'
    | 'resolutionSummary'
    | 'status'
    | 'general';
  readonly message: string;
}

/** Обобщённый результат доменной проверки */
export type DomainResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly FieldValidationError[] };

/** Входные данные для создания нового обращения */
export interface CreateTicketInput {
  readonly title: string;
  readonly description: string;
  readonly category: TicketCategory;
  readonly priority: TicketPriority;
  readonly resource: HostingResourceRef;
  readonly tagsRaw: string;
  /** Логин выбранного специалиста (преподавателя или основного админа); пусто/null — автоназначение наименее загруженному */
  readonly preferredAssignee?: string | null;
}

/** Входные данные для добавления сообщения/заметки */
export interface AddMessageInput {
  readonly ticketId: string;
  readonly body: string;
  readonly isInternal: boolean;
}

/** Входные данные для смены статуса обращения */
export interface ChangeStatusInput {
  readonly ticketId: string;
  readonly nextStatus: TicketStatus;
  readonly resolutionSummary?: string;
  readonly satisfactionRating?: number;
  readonly comment?: string;
}

/** Входные данные для смены приоритета и ответственного инженера (только admin) */
export interface UpdateTriageInput {
  readonly ticketId: string;
  readonly priority: TicketPriority;
  readonly assigneeUsername: string | null;
}

/** Коды ошибок асинхронного слоя данных */
export type HelpDeskErrorCode =
  | 'NETWORK_FAILURE'
  | 'SIMULATED_FAILURE'
  | 'VALIDATION_ERROR'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'STORAGE_CORRUPTED';

/** Типизированное состояние асинхронной операции (ожидание / успех / ошибка) */
export type AsyncState<T> =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'success'; readonly data: T }
  | {
      readonly status: 'error';
      readonly code: HelpDeskErrorCode;
      readonly message: string;
      readonly retryable: boolean;
    };

/** Специалист поддержки (преподаватель или основной администратор хостинга) */
export interface SupportSpecialist {
  readonly username: string;
  readonly displayName: string;
  readonly roleLabel: string;
  /** Текущее количество активных (незавершённых) заявок у специалиста */
  readonly activeTicketsCount: number;
  /** Общее число всех заявок специалиста (используется при равенстве активных) */
  readonly totalTicketsCount: number;
}

/** Набор доступных пользователю ресурсов хостинга и специалистов поддержки */
export interface AvailableHostingResources {
  readonly resources: readonly HostingResourceRef[];
  readonly specialists?: readonly SupportSpecialist[];
}

/** Цель быстрого перехода из тикета прямо к работающему сервису или его вкладке в панели */
export interface ResourceNavigationTarget {
  readonly resource: HostingResourceRef;
  readonly category?: TicketCategory;
  readonly authorUsername: string;
  readonly categoryTabOnly?: boolean;
}

/** Сообщение в живом онлайн-чате поддержки */
export interface LiveChatMessage {
  readonly id: string;
  readonly authorUsername: string;
  readonly authorRole: UserRole;
  readonly body: string;
  readonly createdAt: string; // ISO-8601
}

/** Диалог живого онлайн-чата студента со специалистами поддержки */
export interface LiveChatThread {
  readonly id: string;
  readonly studentUsername: string;
  readonly assigneeUsername: string | null;
  readonly awaitingSupport: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly messages: readonly LiveChatMessage[];
}

/** Входные данные отправки сообщения в живой чат */
export interface SendLiveChatMessageInput {
  readonly body: string;
  readonly threadId?: string;
  readonly preferredAssignee?: string | null;
}

/**
 * Единый асинхронный интерфейс источника данных HelpDesk (паттерн Repository / Gateway).
 * Реализуется двумя взаимозаменяемыми адаптерами:
 * 1) `LocalStorageHelpDeskGateway` — автономный режим (Moodle / `npm run dev`)
 * 2) `HostingApiHelpDeskGateway` — боевой REST API `/api/helpdesk` внутри ByteBurners Hosting
 */
export interface HelpDeskGateway {
  readonly kind: 'local' | 'hosting-api';
  isFailureSimulationEnabled(): boolean;
  setFailureSimulation(enabled: boolean): void;
  listTickets(actor: HelpDeskActor): Promise<readonly SupportTicket[]>;
  listAvailableResources(actor: HelpDeskActor): Promise<AvailableHostingResources>;
  createTicket(
    actor: HelpDeskActor,
    input: CreateTicketInput
  ): Promise<SupportTicket>;
  addMessage(
    actor: HelpDeskActor,
    input: AddMessageInput
  ): Promise<SupportTicket>;
  changeStatus(
    actor: HelpDeskActor,
    input: ChangeStatusInput
  ): Promise<SupportTicket>;
  updateTriage(
    actor: HelpDeskActor,
    input: UpdateTriageInput
  ): Promise<SupportTicket>;
  updateResource(
    actor: HelpDeskActor,
    ticketId: string,
    resource: HostingResourceRef
  ): Promise<SupportTicket>;
  deleteTicket(
    actor: HelpDeskActor,
    ticketId: string
  ): Promise<{ readonly deletedId: string }>;
  listLiveChats(actor: HelpDeskActor): Promise<readonly LiveChatThread[]>;
  sendLiveChatMessage(
    actor: HelpDeskActor,
    input: SendLiveChatMessageInput
  ): Promise<LiveChatThread>;
  assignLiveChat(
    actor: HelpDeskActor,
    threadId: string,
    assigneeUsername: string | null
  ): Promise<LiveChatThread>;
  deleteLiveChat(
    actor: HelpDeskActor,
    threadId: string
  ): Promise<{ readonly deletedId: string }>;
  resetDemoData?(actor: HelpDeskActor): Promise<readonly SupportTicket[]>;
}
