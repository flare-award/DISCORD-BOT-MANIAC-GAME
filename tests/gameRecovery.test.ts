import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameDatabase } from '../src/db/database.js';
import { GameState } from '../src/types.js';
import { createHarness, GUILD_ID, participant, VOICE_CHANNEL_ID } from './helpers/harness.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Восстановление после перезапуска процесса', () => {
  it('активный раунд: голос восстановлен, таймер дорабатывает остаток', async () => {
    const db = new GameDatabase(':memory:');
    const h1 = createHarness({ db, deterministic: true });
    await h1.join();
    await h1.startAndPrepare();
    await h1.advance(4 * 60_000);
    h1.manager.dispose(); // «краш» процесса: таймеры умерли, состояние в БД

    const h2 = createHarness({ db, deterministic: true });
    await h2.manager.recover();

    expect(h2.voice.joinCalls).toContain(VOICE_CHANNEL_ID);
    let status = await h2.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
    expect(status?.maniacHistoryCount).toBe(1); // история маньяков пережила перезапуск

    await h2.advance(8 * 60_000); // оставшиеся 8 минут
    status = await h2.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_FINISHED);
    expect(h2.messaging.results).toHaveLength(1);
    expect(h2.messaging.results[0]!.reason).toBe('timeout');
    expect(h2.messaging.results[0]!.maniacId).toBe('1');
    expect(h2.messaging.results[0]!.durationMs).toBe(12 * 60_000);
    expect(db.getUserStats(GUILD_ID, '1')?.roundsPlayed).toBe(1); // статистика не задвоилась
  });

  it('дедлайн уже прошёл во время простоя — сразу победа выживших', async () => {
    const db = new GameDatabase(':memory:');
    const h1 = createHarness({ db, deterministic: true });
    await h1.join();
    await h1.startAndPrepare();
    h1.manager.dispose();
    await vi.advanceTimersByTimeAsync(13 * 60_000); // бот «лежал» 13 минут

    const h2 = createHarness({ db, deterministic: true });
    await h2.manager.recover();
    const status = await h2.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_FINISHED);
    expect(h2.messaging.results[0]!.reason).toBe('timeout');
    expect(h2.messaging.results[0]!.durationMs).toBe(13 * 60_000); // фактическая длительность
    expect(db.getGuildTotals(GUILD_ID).survivorsWins).toBe(1);
  });

  it('подготовка не завершилась до краша — роли раздаются после восстановления', async () => {
    const db = new GameDatabase(':memory:');
    const h1 = createHarness({ db, deterministic: true });
    await h1.join();
    await h1.manager.startRound();
    h1.manager.dispose();
    await vi.advanceTimersByTimeAsync(61_000);

    const h2 = createHarness({ db, deterministic: true });
    await h2.manager.recover();
    const status = await h2.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
    expect(h2.messaging.roleDeliveries).toHaveLength(1);
    expect(h2.messaging.roleDeliveries[0]!.userId).toBe('1');
    // Состав не публикуется заново — сессия та же.
    expect(h2.messaging.initialRosters).toHaveLength(0);
  });

  it('маньяк ушёл пока бот был офлайн — победа выживших с причиной', async () => {
    const db = new GameDatabase(':memory:');
    const h1 = createHarness({ db, deterministic: true });
    await h1.join();
    await h1.startAndPrepare();
    h1.manager.dispose();

    const h2 = createHarness({ db, deterministic: true, participants: [participant('2'), participant('3'), participant('4')] });
    await h2.manager.recover();
    const status = await h2.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_FINISHED);
    expect(h2.messaging.results[0]!.reason).toBe('maniac_left');
  });

  it('лобби после сброса восстанавливается без лишних действий', async () => {
    const db = new GameDatabase(':memory:');
    const h1 = createHarness({ db, deterministic: true });
    await h1.join();
    await h1.startAndPrepare();
    await h1.manager.declareWin('maniac');
    await h1.manager.restartSession();
    h1.manager.dispose();

    const h2 = createHarness({ db, deterministic: true });
    await h2.manager.recover();
    const status = await h2.manager.getStatus();
    expect(status?.state).toBe(GameState.LOBBY);
    expect(status?.roundNumber).toBe(0);
    expect(status?.maniacHistoryCount).toBe(0);
    expect(h2.messaging.results).toHaveLength(0);
    expect(h2.voice.joinCalls).toContain(VOICE_CHANNEL_ID);
  });

  it('IDLE-состояние не пытается подключаться к голосу', async () => {
    const db = new GameDatabase(':memory:');
    const h = createHarness({ db });
    await h.manager.recover();
    expect(h.voice.joinCalls).toHaveLength(0);
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.IDLE);
  });

  it('неудачное восстановление голоса не теряет сессию и уведомляет админов', async () => {
    const db = new GameDatabase(':memory:');
    const h1 = createHarness({ db, deterministic: true });
    await h1.join();
    await h1.startAndPrepare();
    h1.manager.dispose();

    const h2 = createHarness({ db, deterministic: true });
    h2.voice.failJoin = true;
    await h2.manager.recover();
    const status = await h2.manager.getStatus();
    // Раунд продолжается (игра идёт в GMod), таймер восстановлен.
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
    expect(h2.messaging.notices.some((n) => n.description.includes('/game'))).toBe(true);
    await h2.advance(12 * 60_000);
    expect(h2.messaging.results[0]!.reason).toBe('timeout');
  });
});
