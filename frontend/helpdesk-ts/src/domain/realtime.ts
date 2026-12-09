import type { LiveChatThread, SupportTicket } from '../types/helpdesk.ts';

/**
 * Вычисляет компактную сигнатуру коллекции обращений.
 * Позволяет при частом фоновом опросе (каждые 2 с) пропускать перерисовку DOM,
 * если ни статус, ни приоритет, ни число сообщений, ни резолюция не изменились.
 */
export function computeTicketsSignature(
  tickets: readonly SupportTicket[]
): string {
  return tickets
    .map((t) => {
      const lastMsgId = t.messages[t.messages.length - 1]?.id ?? '';
      return [
        t.id,
        t.status,
        t.priority,
        t.assigneeUsername ?? '',
        t.updatedAt,
        t.messages.length,
        lastMsgId,
        t.resolutionSummary ?? '',
        t.satisfactionRating ?? '',
      ].join(':');
    })
    .join('|');
}

/**
 * Компактная сигнатура живых чатов для опроса в реальном времени без лишних перерисовок DOM.
 */
export function computeLiveChatsSignature(
  threads: readonly LiveChatThread[]
): string {
  return threads
    .map((th) => {
      const lastMsgId = th.messages[th.messages.length - 1]?.id ?? '';
      return [
        th.id,
        th.studentUsername,
        th.assigneeUsername ?? '',
        th.awaitingSupport ? '1' : '0',
        th.updatedAt,
        th.messages.length,
        lastMsgId,
      ].join(':');
    })
    .join('|');
}
