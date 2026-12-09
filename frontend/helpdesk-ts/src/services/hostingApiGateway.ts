import type {
  AddMessageInput,
  AvailableHostingResources,
  ChangeStatusInput,
  CreateTicketInput,
  FieldValidationError,
  HelpDeskActor,
  HelpDeskGateway,
  HostingResourceRef,
  LiveChatThread,
  SendLiveChatMessageInput,
  SupportTicket,
  UpdateTriageInput,
} from '../types/helpdesk.ts';
import { HelpDeskServiceError } from './errors.ts';
import { FAILURE_TRIGGER_TOKEN } from './localStorageGateway.ts';

export interface HostingApiGatewayOptions {
  readonly baseUrl?: string;
  readonly getAuthToken: () => string | null;
  readonly initialSimulateFailure?: boolean;
}

interface ApiErrorPayload {
  readonly detail?: unknown;
  readonly field_errors?: readonly {
    readonly field?: string;
    readonly message?: string;
  }[];
}

function isObjectRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null;
}

/**
 * Боевой REST-адаптер `HelpDeskGateway` для работы внутри панели ByteBurners Hosting.
 * Общается с FastAPI-роутером `/api/helpdesk`, передаёт JWT-токен сессии пользователя
 * и сохраняет обращения в системную БД PostgreSQL хостинга.
 */
export class HostingApiHelpDeskGateway implements HelpDeskGateway {
  public readonly kind = 'hosting-api' as const;
  private readonly baseUrl: string;
  private readonly getAuthToken: () => string | null;
  private simulateFailure: boolean;

  public constructor(options: HostingApiGatewayOptions) {
    this.baseUrl = options.baseUrl ?? '/api/helpdesk';
    this.getAuthToken = options.getAuthToken;
    this.simulateFailure = options.initialSimulateFailure ?? false;
  }

  public isFailureSimulationEnabled(): boolean {
    return this.simulateFailure;
  }

  public setFailureSimulation(enabled: boolean): void {
    this.simulateFailure = enabled;
  }

  private checkSimulatedFailure(triggerText?: string): void {
    const hasFailMarker =
      typeof triggerText === 'string' &&
      triggerText.toUpperCase().includes(FAILURE_TRIGGER_TOKEN);

    if (this.simulateFailure || hasFailMarker) {
      throw new HelpDeskServiceError({
        code: 'SIMULATED_FAILURE',
        message: hasFailMarker
          ? 'Сработал проверочный маркер [FAIL]: запрос прерван на клиенте для проверки обработки ошибок.'
          : 'Имитация сбоя API активна (HTTP 503 Service Unavailable). Отключите переключатель сбоя и нажмите «Повторить».',
        retryable: true,
      });
    }
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit = {},
    triggerText?: string
  ): Promise<T> {
    this.checkSimulatedFailure(triggerText);

    const token = this.getAuthToken();
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        cache: 'no-store',
        ...init,
        headers: {
          'Cache-Control': 'no-cache',
          ...headers,
          ...(init.headers as Record<string, string> | undefined),
        },
      });
    } catch {
      throw new HelpDeskServiceError({
        code: 'NETWORK_FAILURE',
        message:
          'Не удалось связаться с API хостинга (/api/helpdesk). Проверьте подключение к серверу.',
        retryable: true,
      });
    }

    if (!response.ok) {
      let payload: ApiErrorPayload = {};
      try {
        const parsed: unknown = await response.json();
        if (isObjectRecord(parsed)) {
          payload = parsed as ApiErrorPayload;
        }
      } catch {
        // Игнорируем не-JSON тело ошибки
      }

      const detailText =
        typeof payload.detail === 'string'
          ? payload.detail
          : `Ошибка сервера HelpDesk (HTTP ${response.status})`;

      const fieldErrors: FieldValidationError[] = Array.isArray(
        payload.field_errors
      )
        ? payload.field_errors
            .filter(
              (item): item is { field: string; message: string } =>
                typeof item.field === 'string' &&
                typeof item.message === 'string'
            )
            .map((item) => ({
              field: item.field as FieldValidationError['field'],
              message: item.message,
            }))
        : [];

      if (response.status === 403 || response.status === 401) {
        throw new HelpDeskServiceError({
          code: 'FORBIDDEN',
          message: detailText,
          retryable: false,
        });
      }
      if (response.status === 404) {
        throw new HelpDeskServiceError({
          code: 'NOT_FOUND',
          message: detailText,
          retryable: false,
        });
      }
      if (response.status === 400 || response.status === 409 || response.status === 422) {
        throw new HelpDeskServiceError({
          code: 'VALIDATION_ERROR',
          message: detailText,
          retryable: false,
          fieldErrors,
        });
      }

      throw new HelpDeskServiceError({
        code: 'NETWORK_FAILURE',
        message: detailText,
        retryable: true,
      });
    }

    return (await response.json()) as T;
  }

  public async listTickets(_actor: HelpDeskActor): Promise<readonly SupportTicket[]> {
    const data = await this.requestJson<{ readonly tickets: readonly SupportTicket[] }>(
      '/tickets'
    );
    return data.tickets;
  }

  public async listAvailableResources(
    _actor: HelpDeskActor
  ): Promise<AvailableHostingResources> {
    return this.requestJson<AvailableHostingResources>('/resources');
  }

  public async createTicket(
    _actor: HelpDeskActor,
    input: CreateTicketInput
  ): Promise<SupportTicket> {
    return this.requestJson<SupportTicket>(
      '/tickets',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      `${input.title} ${input.description}`
    );
  }

  public async addMessage(
    _actor: HelpDeskActor,
    input: AddMessageInput
  ): Promise<SupportTicket> {
    return this.requestJson<SupportTicket>(
      `/tickets/${encodeURIComponent(input.ticketId)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({
          body: input.body,
          isInternal: input.isInternal,
        }),
      },
      input.body
    );
  }

  public async changeStatus(
    _actor: HelpDeskActor,
    input: ChangeStatusInput
  ): Promise<SupportTicket> {
    return this.requestJson<SupportTicket>(
      `/tickets/${encodeURIComponent(input.ticketId)}/status`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          nextStatus: input.nextStatus,
          resolutionSummary: input.resolutionSummary,
          satisfactionRating: input.satisfactionRating,
          comment: input.comment,
        }),
      },
      `${input.resolutionSummary ?? ''} ${input.comment ?? ''}`
    );
  }

  public async updateTriage(
    _actor: HelpDeskActor,
    input: UpdateTriageInput
  ): Promise<SupportTicket> {
    return this.requestJson<SupportTicket>(
      `/tickets/${encodeURIComponent(input.ticketId)}/triage`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          priority: input.priority,
          assigneeUsername: input.assigneeUsername,
        }),
      }
    );
  }

  public async updateResource(
    _actor: HelpDeskActor,
    ticketId: string,
    resource: HostingResourceRef
  ): Promise<SupportTicket> {
    return this.requestJson<SupportTicket>(
      `/tickets/${encodeURIComponent(ticketId)}/resource`,
      {
        method: 'PATCH',
        body: JSON.stringify({ resource }),
      }
    );
  }

  public async deleteTicket(
    _actor: HelpDeskActor,
    ticketId: string
  ): Promise<{ readonly deletedId: string }> {
    return this.requestJson<{ readonly deletedId: string }>(
      `/tickets/${encodeURIComponent(ticketId)}`,
      {
        method: 'DELETE',
      }
    );
  }

  public async listLiveChats(
    _actor: HelpDeskActor
  ): Promise<readonly LiveChatThread[]> {
    const data = await this.requestJson<{
      readonly threads: readonly LiveChatThread[];
    }>('/chats');
    return data.threads;
  }

  public async sendLiveChatMessage(
    _actor: HelpDeskActor,
    input: SendLiveChatMessageInput
  ): Promise<LiveChatThread> {
    return this.requestJson<LiveChatThread>(
      '/chats/messages',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      input.body
    );
  }

  public async assignLiveChat(
    _actor: HelpDeskActor,
    threadId: string,
    assigneeUsername: string | null
  ): Promise<LiveChatThread> {
    return this.requestJson<LiveChatThread>(
      `/chats/${encodeURIComponent(threadId)}/assign`,
      {
        method: 'PATCH',
        body: JSON.stringify({ assigneeUsername }),
      }
    );
  }

  public async deleteLiveChat(
    _actor: HelpDeskActor,
    threadId: string
  ): Promise<{ readonly deletedId: string }> {
    return this.requestJson<{ readonly deletedId: string }>(
      `/chats/${encodeURIComponent(threadId)}`,
      {
        method: 'DELETE',
      }
    );
  }
}
