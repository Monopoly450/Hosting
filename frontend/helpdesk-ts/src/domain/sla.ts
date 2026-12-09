import type {
  SlaSnapshot,
  SupportTicket,
  TicketCategory,
  TicketPriority,
} from '../types/helpdesk.ts';
import { CATEGORY_META, PRIORITY_META, SLA_STATE_LABELS } from './metadata.ts';

/**
 * Рассчитывает целевое окно SLA (в миллисекундах) по приоритету и категории проблемы.
 * Округляется до ближайших 5 минут для предсказуемости дедлайна.
 */
export function computeTargetSlaDurationMs(
  priority: TicketPriority,
  category: TicketCategory
): number {
  const baseMinutes = PRIORITY_META[priority].slaTargetMinutes;
  const multiplier = CATEGORY_META[category].slaMultiplier;
  const roundedMinutes = Math.max(15, Math.round((baseMinutes * multiplier) / 5) * 5);
  return roundedMinutes * 60 * 1000;
}

/** Человекочитаемое форматирование интервала в русском языке (например: «1 ч 25 мин») */
export function formatDurationRu(durationMs: number): string {
  const absSeconds = Math.max(0, Math.floor(Math.abs(durationMs) / 1000));
  const totalMinutes = Math.floor(absSeconds / 60);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) {
    return hours > 0 ? `${days} д ${hours} ч` : `${days} д`;
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours} ч ${minutes} мин` : `${hours} ч`;
  }
  if (totalMinutes > 0) {
    return `${totalMinutes} мин`;
  }
  return '< 1 мин';
}

/**
 * Вычисляет состояние SLA обращения на момент `nowMs`.
 *
 * Ключевое бизнес-правило предметной области облачного HelpDesk:
 * пока обращение находится в статусе `waiting_customer` (инженер запросил логи
 * или подтверждение у клиента), таймер SLA ставится на паузу — время ожидания
 * клиента добавляется к дедлайну и не штрафует службу поддержки.
 */
export function evaluateTicketSla(
  ticket: SupportTicket,
  nowMs: number = Date.now()
): SlaSnapshot {
  const targetDurationMs = computeTargetSlaDurationMs(
    ticket.priority,
    ticket.category
  );
  const createdMs = Date.parse(ticket.createdAt);
  const safeCreatedMs = Number.isFinite(createdMs) ? createdMs : nowMs;

  // Отменённые автором тикеты выводятся из-под контроля SLA
  if (ticket.status === 'cancelled') {
    return {
      targetDurationMs,
      activeElapsedMs: 0,
      pausedDurationMs: ticket.slaPausedTotalMs,
      remainingMs: targetDurationMs,
      effectiveDeadlineIso: new Date(safeCreatedMs + targetDurationMs).toISOString(),
      usedPercent: 0,
      state: 'exempt',
      label: SLA_STATE_LABELS.exempt,
      detailText: 'Обращение отозвано автором',
    };
  }

  // Если сейчас статус `waiting_customer`, учитываем текущую незавершённую паузу
  const ongoingPauseMs =
    ticket.status === 'waiting_customer' && ticket.slaPausedAt
      ? Math.max(0, nowMs - Date.parse(ticket.slaPausedAt))
      : 0;
  const pausedDurationMs = Math.max(0, ticket.slaPausedTotalMs + ongoingPauseMs);

  // Для уже решённых или закрытых тикетов фиксируем время на момент решения/закрытия
  const isCompleted = ticket.status === 'resolved' || ticket.status === 'closed';
  const endReferenceIso = ticket.resolvedAt ?? ticket.closedAt ?? ticket.updatedAt;
  const endMs = isCompleted
    ? Math.max(safeCreatedMs, Date.parse(endReferenceIso) || nowMs)
    : Math.max(safeCreatedMs, nowMs);

  const activeElapsedMs = Math.max(0, endMs - safeCreatedMs - pausedDurationMs);
  const remainingMs = targetDurationMs - activeElapsedMs;
  const effectiveDeadlineMs = safeCreatedMs + targetDurationMs + pausedDurationMs;
  const rawPct = (activeElapsedMs / targetDurationMs) * 100;
  // Пока дедлайн не наступил (remainingMs > 0), процент не должен преждевременно округляться до 100%;
  // после просрочки (remainingMs < 0) процент всегда >= 100%.
  const usedPercent =
    remainingMs > 0
      ? Math.min(99, Math.max(0, Math.round(rawPct)))
      : remainingMs === 0
        ? 100
        : Math.min(999, Math.max(100, Math.round(rawPct)));

  if (isCompleted) {
    const metInTime = activeElapsedMs <= targetDurationMs;
    const state = metInTime ? 'met' : 'met_late';
    return {
      targetDurationMs,
      activeElapsedMs,
      pausedDurationMs,
      remainingMs,
      effectiveDeadlineIso: new Date(effectiveDeadlineMs).toISOString(),
      usedPercent,
      state,
      label: SLA_STATE_LABELS[state],
      detailText: metInTime
        ? `Решено за ${formatDurationRu(activeElapsedMs)} (норма ${formatDurationRu(targetDurationMs)})`
        : `Решено за ${formatDurationRu(activeElapsedMs)} (+${formatDurationRu(-remainingMs)} сверх SLA)`,
    };
  }

  if (ticket.status === 'waiting_customer') {
    return {
      targetDurationMs,
      activeElapsedMs,
      pausedDurationMs,
      remainingMs,
      effectiveDeadlineIso: new Date(effectiveDeadlineMs).toISOString(),
      usedPercent,
      state: 'paused',
      label: SLA_STATE_LABELS.paused,
      detailText:
        remainingMs >= 0
          ? `Пауза ${formatDurationRu(pausedDurationMs)} · остаток окна ${formatDurationRu(remainingMs)}`
          : `Пауза · просрочено на ${formatDurationRu(-remainingMs)}`,
    };
  }

  if (remainingMs < 0) {
    return {
      targetDurationMs,
      activeElapsedMs,
      pausedDurationMs,
      remainingMs,
      effectiveDeadlineIso: new Date(effectiveDeadlineMs).toISOString(),
      usedPercent,
      state: 'breached',
      label: SLA_STATE_LABELS.breached,
      detailText: `Просрочено на ${formatDurationRu(-remainingMs)} (норма ${formatDurationRu(targetDurationMs)})`,
    };
  }

  const isAtRisk = remainingMs <= targetDurationMs * 0.25;
  const state = isAtRisk ? 'at_risk' : 'within_sla';

  return {
    targetDurationMs,
    activeElapsedMs,
    pausedDurationMs,
    remainingMs,
    effectiveDeadlineIso: new Date(effectiveDeadlineMs).toISOString(),
    usedPercent,
    state,
    label: SLA_STATE_LABELS[state],
    detailText: `Осталось ${formatDurationRu(remainingMs)} из ${formatDurationRu(targetDurationMs)}`,
  };
}

/**
 * Числовой индекс срочности тикета для сортировки `sla_urgency`:
 * меньше значение => выше в очереди инженера.
 */
export function computeSlaUrgencyRank(
  ticket: SupportTicket,
  nowMs: number = Date.now()
): number {
  const snap = evaluateTicketSla(ticket, nowMs);
  switch (snap.state) {
    case 'breached':
      // Самые давно просроченные идут первыми (remainingMs отрицательный)
      return -1_000_000_000 + snap.remainingMs;
    case 'at_risk':
      return snap.remainingMs;
    case 'within_sla':
      return 100_000_000 + snap.remainingMs;
    case 'paused':
      return 500_000_000 + snap.remainingMs;
    case 'met_late':
    case 'met':
    case 'exempt':
      return 1_000_000_000;
  }
}
