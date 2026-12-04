import { randomInt } from 'node:crypto';

/** Криптостойкий случайный индекс [0, maxExclusive). */
export type RandomIntFn = (maxExclusive: number) => number;

export const cryptoRandomInt: RandomIntFn = (maxExclusive) => randomInt(maxExclusive);

/** Случайный элемент массива (криптостойкий). null для пустого массива. */
export function pickRandom<T>(items: readonly T[], rng: RandomIntFn = cryptoRandomInt): T | null {
  if (items.length === 0) return null;
  const index = rng(items.length);
  return items[index] ?? null;
}
