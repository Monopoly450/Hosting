import { scopeTicketsForActor } from '../domain/collections.ts';
import { STATUS_META } from '../domain/metadata.ts';
import {
  computeSpecialistsWithLoad,
  resolveTicketAssignee,
} from '../domain/routing.ts';
import {
  computeNextSlaPauseFields,
  validateStatusTransition,
} from '../domain/stateMachine.ts';
import {
  validateAddMessageInput,
  validateCreateTicketInput,
} from '../domain/validation.ts';
import type {
  AddMessageInput,
  AvailableHostingResources,
  ChangeStatusInput,
  CreateTicketInput,
  HelpDeskActor,
  HelpDeskGateway,
  HostingResourceRef,
  LiveChatMessage,
  LiveChatThread,
  SendLiveChatMessageInput,
  StatusTransitionEntry,
  SupportTicket,
  TicketMessage,
  UpdateTriageInput,
} from '../types/helpdesk.ts';
import { HelpDeskServiceError } from './errors.ts';
import {
  DEMO_SPECIALISTS,
  buildInitialSeedTickets,
  getDemoResourcesForActor,
} from './seedData.ts';

export const HELPDESK_STORAGE_KEY = 'byteburners_helpdesk_store_v1';

interface PersistedHelpDeskStore {
  readonly version: 1;
  readonly nextSequence: number;
  readonly tickets: readonly SupportTicket[];
  readonly chats?: readonly LiveChatThread[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPersistedStore(value: unknown): value is PersistedHelpDeskStore {
  if (!isPlainObject(value)) return false;
  return (
    value['version'] === 1 &&
    typeof value['nextSequence'] === 'number' &&
    Array.isArray(value['tickets']) &&
    value['tickets'].every(
      (item) =>
        isPlainObject(item) &&
        typeof item['id'] === 'string' &&
        typeof item['code'] === 'string' &&
        typeof item['title'] === 'string' &&
        typeof item['status'] === 'string' &&
        Array.isArray(item['messages'])
    )
  );
}

/** Маркер в тексте формы, принудительно вызывающий сценарий отказа асинхронной операции */
export const FAILURE_TRIGGER_TOKEN = '[FAIL]';

export interface LocalStorageGatewayOptions {
  readonly storageKey?: string;
  readonly latencyMs?: number;
  readonly initialSimulateFailure?: boolean;
}

/**
 * Автономная реализация `HelpDeskGateway` поверх `localStorage`.
 * Имитирует сетевую задержку асинхронного источника данных, сохраняет изменения между
 * перезагрузками страницы и поддерживает воспроизводимый сценарий отказа (тумблером или маркером `[FAIL]`).
 */
export class LocalStorageHelpDeskGateway implements HelpDeskGateway {
  public readonly kind = 'local' as const;
  private readonly storageKey: string;
  private readonly latencyMs: number;
  private simulateFailure: boolean;

  public constructor(options: LocalStorageGatewayOptions = {}) {
    this.storageKey = options.storageKey ?? HELPDESK_STORAGE_KEY;
    this.latencyMs = options.latencyMs ?? 260;
    this.simulateFailure = options.initialSimulateFailure ?? false;
  }

  public isFailureSimulationEnabled(): boolean {
    return this.simulateFailure;
  }

  public setFailureSimulation(enabled: boolean): void {
    this.simulateFailure = enabled;
  }

  private async simulateNetworkStep(triggerText?: string): Promise<void> {
    if (this.latencyMs > 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, this.latencyMs);
      });
    }

    const hasMagicFailToken =
      typeof triggerText === 'string' &&
      triggerText.toUpperCase().includes(FAILURE_TRIGGER_TOKEN);

    if (this.simulateFailure || hasMagicFailToken) {
      throw new HelpDeskServiceError({
        code: 'SIMULATED_FAILURE',
        message: hasMagicFailToken
          ? 'Сработал проверочный маркер [FAIL]: асинхронный запрос отклонён шлюзом (HTTP 503 Service Unavailable).'
          : 'Имитация сбоя сети активна: сервер техподдержки временно недоступен (HTTP 503). Отключите режим сбоя и повторите запрос.',
        retryable: true,
      });
    }
  }

  private readStore(): PersistedHelpDeskStore {
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(this.storageKey);
    } catch {
      // Если браузер блокирует localStorage, отдаём стартовый набор в памяти
      const seeded = buildInitialSeedTickets();
      return { version: 1, nextSequence: 1045, tickets: seeded };
    }

    if (raw === null) {
      const seeded = buildInitialSeedTickets();
      const initialStore: PersistedHelpDeskStore = {
        version: 1,
        nextSequence: 1045,
        tickets: seeded,
      };
      this.writeStore(initialStore);
      return initialStore;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new HelpDeskServiceError({
        code: 'STORAGE_CORRUPTED',
        message:
          'Данные в localStorage повреждены (некорректный JSON). Нажмите «Сбросить демо-данные» для восстановления хранилища.',
        retryable: false,
      });
    }

    if (!isPersistedStore(parsed)) {
      throw new HelpDeskServiceError({
        code: 'STORAGE_CORRUPTED',
        message:
          'Структура хранилища localStorage не соответствует схеме HelpDesk v1. Выполните сброс демо-данных.',
        retryable: false,
      });
    }

    return parsed;
  }

  private writeStore(store: PersistedHelpDeskStore): void {
    try {
      window.localStorage.setItem(this.storageKey, JSON.stringify(store));
    } catch {
      throw new HelpDeskServiceError({
        code: 'STORAGE_CORRUPTED',
        message: 'Не удалось сохранить данные в localStorage (превышена квота браузера).',
        retryable: false,
      });
    }
  }

  public async listTickets(actor: HelpDeskActor): Promise<readonly SupportTicket[]> {
    await this.simulateNetworkStep();
    const store = this.readStore();
    return scopeTicketsForActor(store.tickets, actor);
  }

  public async listAvailableResources(
    actor: HelpDeskActor
  ): Promise<AvailableHostingResources> {
    await this.simulateNetworkStep();
    const store = this.readStore();
    return {
      resources: getDemoResourcesForActor(actor),
      specialists: computeSpecialistsWithLoad(DEMO_SPECIALISTS, store.tickets),
    };
  }

  public async createTicket(
    actor: HelpDeskActor,
    input: CreateTicketInput
  ): Promise<SupportTicket> {
    await this.simulateNetworkStep(`${input.title} ${input.description}`);
    if (actor.role === 'admin') {
      throw new HelpDeskServiceError({
        code: 'FORBIDDEN',
        message:
          'Администратор обрабатывает обращения пользователей и не создаёт новые тикеты.',
      });
    }
    const store = this.readStore();

    const validation = validateCreateTicketInput(input, actor, store.tickets);
    if (!validation.ok) {
      throw new HelpDeskServiceError({
        code: 'VALIDATION_ERROR',
        message:
          validation.errors[0]?.message ?? 'Проверьте корректность полей формы.',
        fieldErrors: validation.errors,
      });
    }

    const specialists = computeSpecialistsWithLoad(
      DEMO_SPECIALISTS,
      store.tickets
    );
    const chosenSpecialist = resolveTicketAssignee(
      specialists,
      input.preferredAssignee
    );

    const nowIso = new Date().toISOString();
    const seq = store.nextSequence;
    const newTicket: SupportTicket = {
      id: `hd-${seq}-${Date.now()}`,
      code: `HD-${seq}`,
      title: validation.value.title,
      description: validation.value.description,
      category: validation.value.category,
      priority: validation.value.priority,
      status: 'new',
      authorUsername: actor.username,
      assigneeUsername: chosenSpecialist?.username ?? null,
      resource: validation.value.resource,
      tags: validation.value.tags,
      resolutionSummary: null,
      satisfactionRating: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      firstRespondedAt: null,
      resolvedAt: null,
      closedAt: null,
      slaPausedTotalMs: 0,
      slaPausedAt: null,
      messages: [],
      history: [],
    };

    this.writeStore({
      version: 1,
      nextSequence: seq + 1,
      tickets: [newTicket, ...store.tickets],
    });

    return scopeTicketsForActor([newTicket], actor)[0] ?? newTicket;
  }

  public async addMessage(
    actor: HelpDeskActor,
    input: AddMessageInput
  ): Promise<SupportTicket> {
    await this.simulateNetworkStep(input.body);
    const store = this.readStore();
    const target = store.tickets.find((t) => t.id === input.ticketId);
    if (!target) {
      throw new HelpDeskServiceError({
        code: 'NOT_FOUND',
        message: 'Обращение не найдено в хранилище.',
      });
    }

    const validation = validateAddMessageInput(target, actor, input);
    if (!validation.ok) {
      throw new HelpDeskServiceError({
        code: 'VALIDATION_ERROR',
        message:
          validation.errors[0]?.message ?? 'Некорректный текст сообщения.',
        fieldErrors: validation.errors,
      });
    }

    const nowIso = new Date().toISOString();
    const newMsg: TicketMessage = {
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      authorUsername: actor.username,
      authorRole: actor.role,
      body: validation.value.body,
      isInternal: validation.value.isInternal,
      createdAt: nowIso,
    };

    // Бизнес-правило: когда клиент отвечает в тикете со статусом `waiting_customer`,
    // обращение автоматически возвращается `in_progress`, а таймер SLA снимается с паузы!
    let nextStatus = target.status;
    let nextHistory = target.history;
    let pauseFields = {
      slaPausedTotalMs: target.slaPausedTotalMs,
      slaPausedAt: target.slaPausedAt,
    };

    if (
      actor.role === 'student' &&
      target.status === 'waiting_customer' &&
      !validation.value.isInternal
    ) {
      nextStatus = 'in_progress';
      pauseFields = computeNextSlaPauseFields(target, 'in_progress', nowIso);
      const autoEntry: StatusTransitionEntry = {
        fromStatus: 'waiting_customer',
        toStatus: 'in_progress',
        changedBy: actor.username,
        actorRole: actor.role,
        changedAt: nowIso,
        note: 'Клиент предоставил ответ — таймер SLA возобновлён автоматически',
      };
      nextHistory = [...target.history, autoEntry];
    }

    const isFirstEngineerReply =
      actor.role === 'admin' &&
      !validation.value.isInternal &&
      target.firstRespondedAt === null;

    const updatedTicket: SupportTicket = {
      ...target,
      status: nextStatus,
      assigneeUsername:
        actor.role === 'admin' && target.assigneeUsername === null
          ? actor.username
          : target.assigneeUsername,
      firstRespondedAt: isFirstEngineerReply ? nowIso : target.firstRespondedAt,
      updatedAt: nowIso,
      slaPausedTotalMs: pauseFields.slaPausedTotalMs,
      slaPausedAt: pauseFields.slaPausedAt,
      messages: [...target.messages, newMsg],
      history: nextHistory,
    };

    this.writeStore({
      ...store,
      tickets: store.tickets.map((t) =>
        t.id === updatedTicket.id ? updatedTicket : t
      ),
    });

    return scopeTicketsForActor([updatedTicket], actor)[0] ?? updatedTicket;
  }

  public async changeStatus(
    actor: HelpDeskActor,
    input: ChangeStatusInput
  ): Promise<SupportTicket> {
    await this.simulateNetworkStep(
      `${input.resolutionSummary ?? ''} ${input.comment ?? ''}`
    );
    const store = this.readStore();
    const target = store.tickets.find((t) => t.id === input.ticketId);
    if (!target) {
      throw new HelpDeskServiceError({
        code: 'NOT_FOUND',
        message: 'Обращение не найдено.',
      });
    }

    const check = validateStatusTransition(target, actor, input);
    if (!check.ok) {
      throw new HelpDeskServiceError({
        code: 'VALIDATION_ERROR',
        message:
          check.errors[0]?.message ?? 'Недопустимый переход между статусами.',
        fieldErrors: check.errors,
      });
    }

    const nowIso = new Date().toISOString();
    const pauseFields = computeNextSlaPauseFields(
      target,
      input.nextStatus,
      nowIso
    );

    const trimmedResolution = input.resolutionSummary?.trim();
    const nextResolution =
      trimmedResolution && trimmedResolution.length > 0
        ? trimmedResolution
        : target.resolutionSummary;

    const transitionEntry: StatusTransitionEntry = {
      fromStatus: target.status,
      toStatus: input.nextStatus,
      changedBy: actor.username,
      actorRole: actor.role,
      changedAt: nowIso,
      note:
        input.comment?.trim() ||
        (input.satisfactionRating
          ? `Оценка клиента: ${input.satisfactionRating}/5`
          : undefined),
    };

    const nextMessages: TicketMessage[] = [...target.messages];
    if (input.comment && input.comment.trim().length > 0) {
      nextMessages.push({
        id: `msg-${Date.now()}`,
        authorUsername: actor.username,
        authorRole: actor.role,
        body: input.comment.trim(),
        isInternal: false,
        createdAt: nowIso,
        systemEvent: `${STATUS_META[target.status].label} → ${STATUS_META[input.nextStatus].label}`,
      });
    }

    const updatedTicket: SupportTicket = {
      ...target,
      status: input.nextStatus,
      assigneeUsername:
        actor.role === 'admin' && target.assigneeUsername === null
          ? actor.username
          : target.assigneeUsername,
      resolutionSummary: nextResolution,
      satisfactionRating:
        input.satisfactionRating ?? target.satisfactionRating,
      updatedAt: nowIso,
      firstRespondedAt:
        actor.role === 'admin' && target.firstRespondedAt === null
          ? nowIso
          : target.firstRespondedAt,
      resolvedAt:
        input.nextStatus === 'resolved'
          ? nowIso
          : input.nextStatus === 'in_progress'
            ? null
            : target.resolvedAt,
      closedAt:
        input.nextStatus === 'closed' || input.nextStatus === 'cancelled'
          ? nowIso
          : target.closedAt,
      slaPausedTotalMs: pauseFields.slaPausedTotalMs,
      slaPausedAt: pauseFields.slaPausedAt,
      messages: nextMessages,
      history: [...target.history, transitionEntry],
    };

    this.writeStore({
      ...store,
      tickets: store.tickets.map((t) =>
        t.id === updatedTicket.id ? updatedTicket : t
      ),
    });

    return scopeTicketsForActor([updatedTicket], actor)[0] ?? updatedTicket;
  }

  public async updateTriage(
    actor: HelpDeskActor,
    input: UpdateTriageInput
  ): Promise<SupportTicket> {
    await this.simulateNetworkStep();
    if (actor.role !== 'admin') {
      throw new HelpDeskServiceError({
        code: 'FORBIDDEN',
        message: 'Изменять приоритет SLA и назначать инженера может только администратор.',
      });
    }

    const store = this.readStore();
    const target = store.tickets.find((t) => t.id === input.ticketId);
    if (!target) {
      throw new HelpDeskServiceError({
        code: 'NOT_FOUND',
        message: 'Обращение не найдено.',
      });
    }

    const nowIso = new Date().toISOString();
    const updatedTicket: SupportTicket = {
      ...target,
      priority: input.priority,
      assigneeUsername:
        input.assigneeUsername && input.assigneeUsername.trim().length > 0
          ? input.assigneeUsername.trim()
          : null,
      updatedAt: nowIso,
    };

    this.writeStore({
      ...store,
      tickets: store.tickets.map((t) =>
        t.id === updatedTicket.id ? updatedTicket : t
      ),
    });

    return updatedTicket;
  }

  public async updateResource(
    actor: HelpDeskActor,
    ticketId: string,
    resource: HostingResourceRef
  ): Promise<SupportTicket> {
    await this.simulateNetworkStep();
    const store = this.readStore();
    const target = store.tickets.find((t) => t.id === ticketId);
    if (!target) {
      throw new HelpDeskServiceError({
        code: 'NOT_FOUND',
        message: 'Обращение не найдено.',
      });
    }
    if (actor.role !== 'admin' && target.authorUsername !== actor.username) {
      throw new HelpDeskServiceError({
        code: 'FORBIDDEN',
        message: 'Нет прав на изменение чужого обращения.',
      });
    }
    const updatedTicket: SupportTicket = {
      ...target,
      resource,
      updatedAt: new Date().toISOString(),
    };
    this.writeStore({
      ...store,
      tickets: store.tickets.map((t) =>
        t.id === updatedTicket.id ? updatedTicket : t
      ),
    });
    return scopeTicketsForActor([updatedTicket], actor)[0] ?? updatedTicket;
  }

  public async deleteTicket(
    actor: HelpDeskActor,
    ticketId: string
  ): Promise<{ readonly deletedId: string }> {
    await this.simulateNetworkStep();
    const store = this.readStore();
    const target = store.tickets.find((t) => t.id === ticketId);
    if (!target) {
      throw new HelpDeskServiceError({
        code: 'NOT_FOUND',
        message: 'Обращение не найдено.',
      });
    }
    if (actor.role !== 'admin' && target.authorUsername !== actor.username) {
      throw new HelpDeskServiceError({
        code: 'FORBIDDEN',
        message: 'Удалить можно только собственное обращение.',
      });
    }
    this.writeStore({
      ...store,
      tickets: store.tickets.filter((t) => t.id !== ticketId),
    });
    return { deletedId: ticketId };
  }

  public async listLiveChats(
    actor: HelpDeskActor
  ): Promise<readonly LiveChatThread[]> {
    await this.simulateNetworkStep();
    const store = this.readStore();
    const chats = store.chats ?? [];
    const visible =
      actor.role === 'admin'
        ? chats
        : chats.filter((c) => c.studentUsername === actor.username);
    return [...visible].sort(
      (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
    );
  }

  public async sendLiveChatMessage(
    actor: HelpDeskActor,
    input: SendLiveChatMessageInput
  ): Promise<LiveChatThread> {
    await this.simulateNetworkStep(input.body);
    const trimmed = input.body.trim();
    if (trimmed.length < 1) {
      throw new HelpDeskServiceError({
        code: 'VALIDATION_ERROR',
        message: 'Введите текст сообщения.',
        fieldErrors: [{ field: 'messageBody', message: 'Введите текст сообщения.' }],
      });
    }

    const store = this.readStore();
    const chats = [...(store.chats ?? [])];
    const nowIso = new Date().toISOString();
    const newMsg: LiveChatMessage = {
      id: `cmsg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      authorUsername: actor.username,
      authorRole: actor.role,
      body: trimmed,
      createdAt: nowIso,
    };

    if (actor.role === 'student') {
      const specialists = computeSpecialistsWithLoad(
        DEMO_SPECIALISTS,
        store.tickets
      );
      const existingIdx = chats.findIndex(
        (c) => c.studentUsername === actor.username
      );
      if (existingIdx >= 0) {
        const prev = chats[existingIdx]!;
        const explicitSpec =
          input.preferredAssignee && input.preferredAssignee.trim()
            ? resolveTicketAssignee(specialists, input.preferredAssignee)?.username ??
              prev.assigneeUsername
            : prev.assigneeUsername;
        const updated: LiveChatThread = {
          ...prev,
          assigneeUsername: explicitSpec,
          awaitingSupport: true,
          updatedAt: nowIso,
          messages: [...prev.messages, newMsg],
        };
        chats[existingIdx] = updated;
        this.writeStore({ ...store, chats });
        return updated;
      }

      const chosen = resolveTicketAssignee(
        specialists,
        input.preferredAssignee
      );
      const created: LiveChatThread = {
        id: `chat-${Date.now()}`,
        studentUsername: actor.username,
        assigneeUsername: chosen?.username ?? null,
        awaitingSupport: true,
        createdAt: nowIso,
        updatedAt: nowIso,
        messages: [newMsg],
      };
      this.writeStore({ ...store, chats: [created, ...chats] });
      return created;
    }

    const targetIdx = chats.findIndex((c) => c.id === input.threadId);
    if (targetIdx < 0) {
      throw new HelpDeskServiceError({
        code: 'NOT_FOUND',
        message: 'Диалог чата не найден.',
      });
    }
    const prev = chats[targetIdx]!;
    const updated: LiveChatThread = {
      ...prev,
      assigneeUsername: prev.assigneeUsername ?? actor.username,
      awaitingSupport: false,
      updatedAt: nowIso,
      messages: [...prev.messages, newMsg],
    };
    chats[targetIdx] = updated;
    this.writeStore({ ...store, chats });
    return updated;
  }

  public async assignLiveChat(
    actor: HelpDeskActor,
    threadId: string,
    assigneeUsername: string | null
  ): Promise<LiveChatThread> {
    await this.simulateNetworkStep();
    if (actor.role !== 'admin') {
      throw new HelpDeskServiceError({
        code: 'FORBIDDEN',
        message: 'Переназначать диалоги может только специалист поддержки.',
      });
    }
    const store = this.readStore();
    const chats = [...(store.chats ?? [])];
    const idx = chats.findIndex((c) => c.id === threadId);
    if (idx < 0) {
      throw new HelpDeskServiceError({
        code: 'NOT_FOUND',
        message: 'Диалог не найден.',
      });
    }
    const updated: LiveChatThread = {
      ...chats[idx]!,
      assigneeUsername: assigneeUsername?.trim() || null,
      updatedAt: new Date().toISOString(),
    };
    chats[idx] = updated;
    this.writeStore({ ...store, chats });
    return updated;
  }

  public async deleteLiveChat(
    actor: HelpDeskActor,
    threadId: string
  ): Promise<{ readonly deletedId: string }> {
    await this.simulateNetworkStep();
    const store = this.readStore();
    const chats = store.chats ?? [];
    const target = chats.find((c) => c.id === threadId);
    if (!target) {
      throw new HelpDeskServiceError({
        code: 'NOT_FOUND',
        message: 'Диалог не найден.',
      });
    }
    if (actor.role !== 'admin' && target.studentUsername !== actor.username) {
      throw new HelpDeskServiceError({
        code: 'FORBIDDEN',
        message: 'Нет доступа к чужому диалогу.',
      });
    }
    this.writeStore({
      ...store,
      chats: chats.filter((c) => c.id !== threadId),
    });
    return { deletedId: threadId };
  }

  public async resetDemoData(
    actor: HelpDeskActor
  ): Promise<readonly SupportTicket[]> {
    await this.simulateNetworkStep();
    const seeded = buildInitialSeedTickets();
    this.writeStore({
      version: 1,
      nextSequence: 1045,
      tickets: seeded,
    });
    return scopeTicketsForActor(seeded, actor);
  }
}
