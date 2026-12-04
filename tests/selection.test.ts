import { describe, expect, it } from 'vitest';
import { eligibleManiacs, pickManiac, pickSheriff } from '../src/game/selection.js';
import { participant } from './helpers/harness.js';

const a = participant('a');
const b = participant('b');
const c = participant('c');
const d = participant('d');

describe('Выбор маньяка', () => {
  it('исключает всех, кто уже был маньяком', () => {
    expect(eligibleManiacs([a, b, c], ['a', 'c'])).toEqual([b]);
  });

  it('выбирает первого доступного при детерминированном RNG', () => {
    expect(pickManiac([a, b, c], ['a'], () => 0)).toEqual(b);
    expect(pickManiac([a, b, c], ['a', 'b'], () => 0)).toEqual(c);
  });

  it('возвращает null, когда все участники уже были маньяками', () => {
    expect(pickManiac([a, b], ['a', 'b'])).toBeNull();
    expect(pickManiac([], [])).toBeNull();
  });

  it('никогда не выбирает бывшего маньяка (200 случайных прогонов)', () => {
    const history = ['a', 'b'];
    for (let i = 0; i < 200; i += 1) {
      const maniac = pickManiac([a, b, c, d], history);
      expect(maniac).not.toBeNull();
      expect(history).not.toContain(maniac!.id);
    }
  });

  it('учитывает только присутствующих: ушедший бывший маньяк не блокирует выбор', () => {
    // В канале только c и d; a и b в истории, но их нет среди участников.
    expect(pickManiac([c, d], ['a', 'b'], () => 0)).toEqual(c);
  });
});

describe('Выбор шерифа', () => {
  it('никогда не совпадает с маньяком', () => {
    for (let i = 0; i < 200; i += 1) {
      const sheriff = pickSheriff([a, b, c], 'b');
      expect(sheriff).not.toBeNull();
      expect(sheriff!.id).not.toBe('b');
    }
  });

  it('возвращает null, если кроме маньяка никого нет', () => {
    expect(pickSheriff([a], 'a')).toBeNull();
    expect(pickSheriff([], 'a')).toBeNull();
  });

  it('допускает повторное назначение шерифа в разных раундах', () => {
    const round1 = pickSheriff([a, b, c], 'b', () => 0);
    const round2 = pickSheriff([a, b, c], 'c', () => 0);
    expect(round1).toEqual(a);
    expect(round2).toEqual(a); // тот же шериф — допустимо
  });

  it('выбирает среди присутствующих, исключая маньяка', () => {
    expect(pickSheriff([a, b, c], 'a', () => 0)).toEqual(b);
    expect(pickSheriff([a, b, c], 'a', () => 1)).toEqual(c);
  });
});
