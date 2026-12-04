import type { Participant } from '../types.js';
import { pickRandom, type RandomIntFn } from '../utils/random.js';

/**
 * Чистая логика выбора ролей. Никаких обращений к Discord или БД.
 * Главное правило: один пользователь не может стать маньяком дважды за сессию.
 */

/** Участники, которые ещё НЕ были маньяками в этой сессии. */
export function eligibleManiacs(participants: readonly Participant[], maniacHistory: readonly string[]): Participant[] {
  const used = new Set(maniacHistory);
  return participants.filter((p) => !used.has(p.id));
}

/**
 * Случайный маньяк среди присутствующих, исключая уже бывших маньяков.
 * null — кандидатов не осталось (нужен /restart_game).
 */
export function pickManiac(
  participants: readonly Participant[],
  maniacHistory: readonly string[],
  rng?: RandomIntFn,
): Participant | null {
  return pickRandom(eligibleManiacs(participants, maniacHistory), rng);
}

/**
 * Случайный шериф среди присутствующих, КРОМЕ маньяка текущего раунда.
 * Повторные назначения шерифа в разных раундах допускаются.
 * null — кроме маньяка никого нет.
 */
export function pickSheriff(participants: readonly Participant[], maniacId: string, rng?: RandomIntFn): Participant | null {
  return pickRandom(
    participants.filter((p) => p.id !== maniacId),
    rng,
  );
}
