import type {
  AddMessageInput,
  CreateTicketInput,
  DomainResult,
  FieldValidationError,
  HelpDeskActor,
  SupportTicket,
} from '../types/helpdesk.ts';
import { STATUS_META } from './metadata.ts';

export interface ValidatedCreateTicketPayload {
  readonly title: string;
  readonly description: string;
  readonly category: CreateTicketInput['category'];
  readonly priority: CreateTicketInput['priority'];
  readonly resource: CreateTicketInput['resource'];
  readonly tags: readonly string[];
}

/** Разбирает и нормализует строку тегов через запятую или пробел */
export function parseAndNormalizeTags(raw: string): DomainResult<readonly string[]> {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: [] };
  }

  const parts = trimmed
    .split(/[,;]+/)
    .map((part) => part.trim().toLowerCase().replace(/^#+/, ''))
    .filter((part) => part.length > 0);

  const unique = Array.from(new Set(parts));

  if (unique.length > 6) {
    return {
      ok: false,
      errors: [
        {
          field: 'tags',
          message: 'Можно указать не более 6 тегов для одного обращения.',
        },
      ],
    };
  }

  const invalidTag = unique.find(
    (tag) => tag.length < 2 || tag.length > 24 || !/^[a-zа-яё0-9._-]+$/i.test(tag)
  );
  if (invalidTag) {
    return {
      ok: false,
      errors: [
        {
          field: 'tags',
          message: `Некорректный тег «${invalidTag}»: допустимы буквы, цифры, дефис и точка (2–24 символа).`,
        },
      ],
    };
  }

  return { ok: true, value: unique };
}

/**
 * Полная валидация создания нового обращения:
 * - границы длины темы и описания;
 * - обязательность параметров при запросе увеличения квоты;
 * - ограничение: обычный клиент (`student`) не может сразу выставить `critical` для некритичной категории `quota_billing`;
 * - защита от дублирования активных тикетов по одному и тому же конкретному ресурсу и категории.
 */
export function validateCreateTicketInput(
  input: CreateTicketInput,
  actor: HelpDeskActor,
  existingTickets: readonly SupportTicket[]
): DomainResult<ValidatedCreateTicketPayload> {
  if (actor.role === 'admin') {
    return {
      ok: false,
      errors: [
        {
          field: 'general',
          message:
            'Администратор обрабатывает входящие обращения пользователей и не создаёт клиентские тикеты.',
        },
      ],
    };
  }

  const errors: FieldValidationError[] = [];
  const title = input.title.trim().replace(/\s+/g, ' ');
  const description = input.description.trim();

  if (title.length < 6) {
    errors.push({
      field: 'title',
      message: 'Тема обращения слишком короткая (минимум 6 символов).',
    });
  } else if (title.length > 120) {
    errors.push({
      field: 'title',
      message: 'Тема обращения не должна превышать 120 символов.',
    });
  }

  if (description.length < 15) {
    errors.push({
      field: 'description',
      message:
        'Опишите симптомы или запрос подробнее (минимум 15 символов: шаги, код ошибки, имя сервиса).',
    });
  } else if (description.length > 4000) {
    errors.push({
      field: 'description',
      message: 'Описание не должно превышать 4000 символов.',
    });
  }

  if (
    input.resource.kind === 'quota' &&
    input.resource.requestedDelta.trim().length < 3
  ) {
    errors.push({
      field: 'resource',
      message:
        'Для запроса на расширение квоты укажите желаемый объём (например: «+4 vCPU, +8 ГБ RAM»).',
    });
  }

  // Бизнес-правило: запрос на увеличение квот не является аварией уровня Critical для клиента
  if (
    actor.role === 'student' &&
    input.category === 'quota_billing' &&
    input.priority === 'critical'
  ) {
    errors.push({
      field: 'priority',
      message:
        'Запросы по квотам и тарифам не могут создаваться с аварийным приоритетом «Критический» (выберите до «Высокого»).',
    });
  }

  // Бизнес-правило: защита от создания дублирующего активного тикета по тому же ресурсу и категории
  if (input.resource.kind !== 'general') {
    const duplicate = existingTickets.find(
      (t) =>
        t.authorUsername === actor.username &&
        !STATUS_META[t.status].isTerminal &&
        t.status !== 'resolved' &&
        t.category === input.category &&
        t.resource.kind === input.resource.kind &&
        t.resource.name.toLowerCase() === input.resource.name.toLowerCase() &&
        t.title.toLowerCase() === title.toLowerCase()
    );
    if (duplicate) {
      errors.push({
        field: 'title',
        message: `У вас уже открыто идентичное обращение ${duplicate.code} по ресурсу «${input.resource.name}». Дополните существующий диалог.`,
      });
    }
  }

  const tagsResult = parseAndNormalizeTags(input.tagsRaw);
  if (!tagsResult.ok) {
    errors.push(...tagsResult.errors);
  }

  if (errors.length > 0 || !tagsResult.ok) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      title,
      description,
      category: input.category,
      priority: input.priority,
      resource: input.resource,
      tags: tagsResult.value,
    },
  };
}

/**
 * Валидация нового сообщения или внутренней инженерной заметки в диалоге тикета.
 */
export function validateAddMessageInput(
  ticket: SupportTicket,
  actor: HelpDeskActor,
  input: AddMessageInput
): DomainResult<{ readonly body: string; readonly isInternal: boolean }> {
  const errors: FieldValidationError[] = [];
  const body = input.body.trim();

  if (actor.role === 'student' && ticket.authorUsername !== actor.username) {
    return {
      ok: false,
      errors: [
        {
          field: 'general',
          message: 'Нет доступа к чужому обращению.',
        },
      ],
    };
  }

  if (STATUS_META[ticket.status].isTerminal) {
    errors.push({
      field: 'messageBody',
      message: `Обращение находится в финальном статусе «${STATUS_META[ticket.status].label}» — переписка закрыта.`,
    });
  }

  if (input.isInternal && actor.role !== 'admin') {
    errors.push({
      field: 'messageBody',
      message:
        'Внутренние инженерные заметки доступны только администраторам поддержки.',
    });
  }

  if (body.length < 2) {
    errors.push({
      field: 'messageBody',
      message: 'Текст сообщения не может быть пустым (минимум 2 символа).',
    });
  } else if (body.length > 3000) {
    errors.push({
      field: 'messageBody',
      message: 'Сообщение слишком длинное (максимум 3000 символов).',
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      body,
      isInternal: actor.role === 'admin' ? input.isInternal : false,
    },
  };
}
