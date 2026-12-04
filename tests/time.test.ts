import { describe, expect, it } from 'vitest';
import { discordTimestamp, formatDuration, minutesWord, playersWord, secondsWord } from '../src/utils/time.js';

describe('formatDuration', () => {
  it('форматирует MM:SS', () => {
    expect(formatDuration(0)).toBe('00:00');
    expect(formatDuration(59_000)).toBe('00:59');
    expect(formatDuration(8 * 60_000 + 42_000)).toBe('08:42');
    expect(formatDuration(12 * 60_000)).toBe('12:00');
    expect(formatDuration(180 * 60_000)).toBe('3:00:00');
  });

  it('форматирует H:MM:SS после часа', () => {
    expect(formatDuration(3_600_000 + 2 * 60_000 + 3_000)).toBe('1:02:03');
  });

  it('не уходит в минус', () => {
    expect(formatDuration(-5000)).toBe('00:00');
  });
});

describe('склонения', () => {
  it('минуты', () => {
    expect(minutesWord(1)).toBe('минута');
    expect(minutesWord(2)).toBe('минуты');
    expect(minutesWord(5)).toBe('минут');
    expect(minutesWord(12)).toBe('минут');
    expect(minutesWord(21)).toBe('минута');
    expect(minutesWord(112)).toBe('минут');
  });

  it('участники', () => {
    expect(playersWord(1)).toBe('участник');
    expect(playersWord(2)).toBe('участника');
    expect(playersWord(5)).toBe('участников');
    expect(playersWord(11)).toBe('участников');
  });

  it('секунды', () => {
    expect(secondsWord(1)).toBe('секунда');
    expect(secondsWord(22)).toBe('секунды');
    expect(secondsWord(60)).toBe('секунд');
  });
});

describe('discordTimestamp', () => {
  it('строит тег Discord из миллисекунд', () => {
    expect(discordTimestamp(1_700_000_000_000, 't')).toBe('<t:1700000000:t>');
    expect(discordTimestamp(1_700_000_000_999, 'R')).toBe('<t:1700000000:R>');
  });
});
