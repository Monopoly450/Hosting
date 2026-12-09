import type {
  ChangeStatusInput,
  DomainResult,
  FieldValidationError,
  HelpDeskActor,
  SupportTicket,
  TicketStatus,
  UserRole,
} from '../types/helpdesk.ts';
import { STATUS_META } from './metadata.ts';

export interface TransitionRule {
  readonly from: TicketStatus;
  readonly to: TicketStatus;
  readonly allowedRoles: readonly UserRole[];
  readonly actionLabel: string;
  readonly requiresResolution?: boolean;
  readonly requiresCommentOnReopen?: boolean;
}

/**
 * Полная таблица допустимых переходов конечного автомата статусов (State Machine).
 * Любой переход, отсутствующий в таблице или не подходящий по роли актора, блокируется.
 */
export const TRANSITION_RULES: readonly TransitionRule[] = [
  // Из "Новое"
  {
    from: 'new',
    to: 'in_progress',
    allowedRoles: ['admin'],
    actionLabel: 'Взять в работу',
  },
  {
    from: 'new',
    to: 'waiting_customer',
    allowedRoles: ['admin'],
    actionLabel: 'Запросить детали',
  },
  {
    from: 'new',
    to: 'cancelled',
    allowedRoles: ['student', 'admin'],
    actionLabel: 'Отменить обращение',
  },

  // Из "В работе"
  {
    from: 'in_progress',
    to: 'waiting_customer',
    allowedRoles: ['admin'],
    actionLabel: 'Ожидать ответа клиента (пауза SLA)',
  },
  {
    from: 'in_progress',
    to: 'resolved',
    allowedRoles: ['admin'],
    actionLabel: 'Предложить решение',
    requiresResolution: true,
  },
  {
    from: 'in_progress',
    to: 'cancelled',
    allowedRoles: ['student', 'admin'],
    actionLabel: 'Отменить обращение',
  },

  // Из "Ожидает клиента"
  {
    from: 'waiting_customer',
    to: 'in_progress',
    allowedRoles: ['student', 'admin'],
    actionLabel: 'Вернуть в работу',
  },
  {
    from: 'waiting_customer',
    to: 'resolved',
    allowedRoles: ['admin'],
    actionLabel: 'Предложить решение',
    requiresResolution: true,
  },
  {
    from: 'waiting_customer',
    to: 'cancelled',
    allowedRoles: ['student', 'admin'],
    actionLabel: 'Отменить обращение',
  },

  // Из "Решено"
  {
    from: 'resolved',
    to: 'closed',
    allowedRoles: ['student', 'admin'],
    actionLabel: 'Подтвердить и закрыть',
  },
  {
    from: 'resolved',
    to: 'in_progress',
    allowedRoles: ['student', 'admin'],
    actionLabel: 'Переоткрыть обращение',
    requiresCommentOnReopen: true,
  },
];

/** Возвращает все переходы, доступные данному актору из текущего состояния тикета */
export function getAvailableTransitions(
  ticket: SupportTicket,
  actor: HelpDeskActor
): readonly TransitionRule[] {
  // Клиент может менять статус только у собственных обращений
  if (actor.role === 'student' && ticket.authorUsername !== actor.username) {
    return [];
  }
  return TRANSITION_RULES.filter(
    (rule) =>
      rule.from === ticket.status && rule.allowedRoles.includes(actor.role)
  );
}

export const MIN_RESOLUTION_LENGTH = 15;

/**
 * Проверяет корректность перехода статуса и всех сопутствующих условий закрытия/решения.
 */
export function validateStatusTransition(
  ticket: SupportTicket,
  actor: HelpDeskActor,
  input: ChangeStatusInput
): DomainResult<TransitionRule> {
  const errors: FieldValidationError[] = [];

  if (actor.role === 'student' && ticket.authorUsername !== actor.username) {
    return {
      ok: false,
      errors: [
        {
          field: 'status',
          message: 'Клиент может управлять только собственными обращениями.',
        },
      ],
    };
  }

  if (ticket.status === input.nextStatus) {
    return {
      ok: false,
      errors: [
        {
          field: 'status',
          message: `Обращение уже находится в статусе «${STATUS_META[ticket.status].label}».`,
        },
      ],
    };
  }

  const matchingByStates = TRANSITION_RULES.find(
    (r) => r.from === ticket.status && r.to === input.nextStatus
  );

  if (!matchingByStates) {
    return {
      ok: false,
      errors: [
        {
          field: 'status',
          message: `Переход «${STATUS_META[ticket.status].label}» → «${STATUS_META[input.nextStatus].label}» запрещён правилами жизненного цикла.`,
        },
      ],
    };
  }

  if (!matchingByStates.allowedRoles.includes(actor.role)) {
    return {
      ok: false,
      errors: [
        {
          field: 'status',
          message: `Роль «${actor.role === 'admin' ? 'Администратор' : 'Клиент'}» не имеет прав на переход в статус «${STATUS_META[input.nextStatus].label}».`,
        },
      ],
    };
  }

  // Бизнес-правило 1: нельзя перевести тикет в `resolved` без содержательной резолюции инженера
  if (matchingByStates.requiresResolution) {
    const effectiveResolution = (
      input.resolutionSummary ??
      ticket.resolutionSummary ??
      ''
    ).trim();
    if (effectiveResolution.length < MIN_RESOLUTION_LENGTH) {
      errors.push({
        field: 'resolutionSummary',
        message: `Для перевода в «Решено» необходимо описать принятое решение (минимум ${MIN_RESOLUTION_LENGTH} символов).`,
      });
    }
  }

  // Бизнес-правило 2: нельзя закрыть тикет без зафиксированного решения
  if (
    input.nextStatus === 'closed' &&
    (!ticket.resolutionSummary ||
      ticket.resolutionSummary.trim().length < MIN_RESOLUTION_LENGTH)
  ) {
    errors.push({
      field: 'status',
      message:
        'Невозможно закрыть обращение без зафиксированного решения инженера.',
    });
  }

  // Бизнес-правило 3: при переоткрытии тикета обязательно указать причину возврата в работу
  if (matchingByStates.requiresCommentOnReopen) {
    const reopenReason = (input.comment ?? '').trim();
    if (reopenReason.length < 8) {
      errors.push({
        field: 'messageBody',
        message:
          'При переоткрытии обращения укажите причину возврата в работу (не менее 8 символов).',
      });
    }
  }

  if (
    input.satisfactionRating !== undefined &&
    (!Number.isInteger(input.satisfactionRating) ||
      input.satisfactionRating < 1 ||
      input.satisfactionRating > 5)
  ) {
    errors.push({
      field: 'general',
      message: 'Оценка качества решения должна быть целым числом от 1 до 5.',
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, value: matchingByStates };
}

/**
 * Пересчитывает аккумуляторы паузы SLA при смене статуса `prevStatus` -> `nextStatus`.
 */
export function computeNextSlaPauseFields(
  ticket: SupportTicket,
  nextStatus: TicketStatus,
  nowIso: string
): { readonly slaPausedTotalMs: number; readonly slaPausedAt: string | null } {
  const nowMs = Date.parse(nowIso);
  let totalPausedMs = ticket.slaPausedTotalMs;

  // Выходим из состояния ожидания клиента -> фиксируем накопленную паузу
  if (
    ticket.status === 'waiting_customer' &&
    nextStatus !== 'waiting_customer' &&
    ticket.slaPausedAt
  ) {
    const pausedSinceMs = Date.parse(ticket.slaPausedAt);
    if (Number.isFinite(pausedSinceMs) && nowMs > pausedSinceMs) {
      totalPausedMs += nowMs - pausedSinceMs;
    }
  }

  // Если клиент переоткрывает обращение из «Решено» (`resolved` -> `in_progress`),
  // время ожидания проверки решения клиентом также засчитывается как пауза SLA
  if (
    ticket.status === 'resolved' &&
    nextStatus === 'in_progress' &&
    ticket.resolvedAt
  ) {
    const resolvedSinceMs = Date.parse(ticket.resolvedAt);
    if (Number.isFinite(resolvedSinceMs) && nowMs > resolvedSinceMs) {
      totalPausedMs += nowMs - resolvedSinceMs;
    }
  }

  // Входим в состояние ожидания клиента -> запускаем паузу таймера SLA
  if (
    ticket.status !== 'waiting_customer' &&
    nextStatus === 'waiting_customer'
  ) {
    return {
      slaPausedTotalMs: totalPausedMs,
      slaPausedAt: nowIso,
    };
  }

  if (nextStatus === 'waiting_customer') {
    return {
      slaPausedTotalMs: totalPausedMs,
      slaPausedAt: ticket.slaPausedAt ?? nowIso,
    };
  }

  return {
    slaPausedTotalMs: totalPausedMs,
    slaPausedAt: null,
  };
}
