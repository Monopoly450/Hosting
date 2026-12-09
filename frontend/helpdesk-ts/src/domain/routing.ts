import type { SupportSpecialist, SupportTicket } from '../types/helpdesk.ts';
import { STATUS_META } from './metadata.ts';

export interface BaseSpecialistIdentity {
  readonly username: string;
  readonly displayName: string;
  readonly roleLabel: string;
}

/**
 * Подсчитывает текущую нагрузку каждого специалиста (число активных и всех обращений).
 */
export function computeSpecialistsWithLoad(
  baseSpecialists: readonly BaseSpecialistIdentity[],
  tickets: readonly SupportTicket[]
): readonly SupportSpecialist[] {
  const activeMap = new Map<string, number>();
  const totalMap = new Map<string, number>();

  for (const ticket of tickets) {
    const assignee = ticket.assigneeUsername;
    if (!assignee) continue;
    totalMap.set(assignee, (totalMap.get(assignee) ?? 0) + 1);
    if (!STATUS_META[ticket.status].isTerminal) {
      activeMap.set(assignee, (activeMap.get(assignee) ?? 0) + 1);
    }
  }

  return baseSpecialists.map((spec) => ({
    username: spec.username,
    displayName: spec.displayName,
    roleLabel: spec.roleLabel,
    activeTicketsCount: activeMap.get(spec.username) ?? 0,
    totalTicketsCount: totalMap.get(spec.username) ?? 0,
  }));
}

/**
 * Возвращает специалиста с наименьшим количеством активных заявок
 * (при равенстве — с наименьшим общим числом заявок за всё время).
 */
export function pickLeastLoadedSpecialist(
  specialists: readonly SupportSpecialist[]
): SupportSpecialist | null {
  if (specialists.length === 0) {
    return null;
  }

  const sorted = [...specialists].sort((a, b) => {
    if (a.activeTicketsCount !== b.activeTicketsCount) {
      return a.activeTicketsCount - b.activeTicketsCount;
    }
    if (a.totalTicketsCount !== b.totalTicketsCount) {
      return a.totalTicketsCount - b.totalTicketsCount;
    }
    const aMain = a.username === 'admin' ? 0 : 1;
    const bMain = b.username === 'admin' ? 0 : 1;
    if (aMain !== bMain) {
      return aMain - bMain;
    }
    return a.username.localeCompare(b.username);
  });

  return sorted[0] ?? null;
}

/**
 * Определяет итогового исполнителя заявки:
 * - если клиент явно выбрал преподавателя или основного администратора — назначает ему;
 * - если поле оставлено в режиме «Автоматически» (`null` / `''`) — выбирает специалиста с наименьшим числом заявок.
 */
export function resolveTicketAssignee(
  specialists: readonly SupportSpecialist[],
  preferredUsername?: string | null
): SupportSpecialist | null {
  const pref = (preferredUsername ?? '').trim();
  if (pref.length > 0) {
    const explicit = specialists.find((s) => s.username === pref);
    if (explicit) {
      return explicit;
    }
  }
  return pickLeastLoadedSpecialist(specialists);
}
