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

describe('Уборка объявления подготовки', () => {
  it('подготовка закончилась — объявление удалено, объявление раунда осталось', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    const start = await h.manager.startRound();
    expect(start?.ok).toBe(true);
    expect(h.messaging.livePreparing).not.toBeNull();
    expect(h.messaging.deletedPreparings).toBe(0);

    await h.advance(60_000);

    expect(h.messaging.livePreparing).toBeNull();
    expect(h.messaging.deletedPreparings).toBe(1);
    expect(h.messaging.liveRoundActive).not.toBeNull(); // раунд ещё идёт
    expect(h.messaging.deletedRoundActives).toBe(0);
    // История объявлений сохраняется — удаляется только сообщение в канале.
    expect(h.messaging.preparings).toHaveLength(1);
  });

  it('подготовка отменена (мало игроков) — объявление убрано, каналы ролей удалены', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.manager.startRound();
    h.voice.humans = [participant('1')]; // все ушли во время подготовки
    await h.advance(60_000);

    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.LOBBY);
    expect(h.messaging.livePreparing).toBeNull();
    expect(h.messaging.deletedPreparings).toBe(1);
    expect(h.messaging.cleanupCalls).toBe(1);
    expect(h.messaging.liveRoundActive).toBeNull();
  });

  it('роль не доставлена — объявление подготовки убрано, каналы удалены', async () => {
    const h = createHarness({ deterministic: true });
    h.messaging.failDeliveryFor.add('1');
    await h.join();
    await h.startAndPrepare();

    expect(h.messaging.livePreparing).toBeNull();
    expect(h.messaging.deletedPreparings).toBe(1);
    expect(h.messaging.cleanupCalls).toBe(1);
    expect(h.messaging.roundActives).toHaveLength(0);
  });

  it('отмена раунда доходит до маньяка ДО удаления его канала', async () => {
    const h = createHarness({ deterministic: true, participants: [participant('1'), participant('2'), participant('3')] });
    await h.join();
    await h.manager.setSheriffEnabled(true);
    h.messaging.failDeliveryFor.add('2'); // шериф не получил роль
    await h.startAndPrepare();

    expect(h.messaging.cancellations).toHaveLength(1);
    expect(h.messaging.cancellations[0]!.userId).toBe('1');
    expect(h.messaging.cleanupCalls).toBe(1); // уборка после отмены
  });

  it('следующая подготовка не оставляет два объявления', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    await h.manager.declareWin('maniac');
    await h.startAndPrepare();

    expect(h.messaging.preparings).toHaveLength(2);
    expect(h.messaging.deletedPreparings).toBe(2);
    expect(h.messaging.livePreparing).toBeNull();
  });
});

describe('Уборка после окончания раунда', () => {
  it('победа маньяка: объявление старта удалено, каналы ролей и категория удалены', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    expect(h.messaging.liveRoundActive).not.toBeNull();
    expect(h.messaging.cleanupCalls).toBe(0);

    const win = await h.manager.declareWin('maniac');
    expect(win?.ok).toBe(true);

    expect(h.messaging.liveRoundActive).toBeNull();
    expect(h.messaging.deletedRoundActives).toBe(1);
    expect(h.messaging.cleanupCalls).toBe(1);
    // Результат остаётся в канале как история игры.
    expect(h.messaging.results).toHaveLength(1);
  });

  it('победа выживших по команде — такая же уборка', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    await h.manager.declareWin('survivors');

    expect(h.messaging.deletedRoundActives).toBe(1);
    expect(h.messaging.cleanupCalls).toBe(1);
    expect(h.messaging.results).toHaveLength(1);
  });

  it('автопобеда по таймеру — такая же уборка', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    await h.advance(12 * 60_000);

    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_FINISHED);
    expect(h.messaging.results[0]!.reason).toBe('timeout');
    expect(h.messaging.deletedRoundActives).toBe(1);
    expect(h.messaging.cleanupCalls).toBe(1);
  });

  it('маньяк вышел из канала — раунд завершён и убран', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    await h.voiceEvent('1', VOICE_CHANNEL_ID, null);

    expect(h.messaging.results[0]!.reason).toBe('maniac_left');
    expect(h.messaging.deletedRoundActives).toBe(1);
    expect(h.messaging.cleanupCalls).toBe(1);
  });

  it('повторная команда победы не удаляет сообщения дважды', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    await h.manager.declareWin('maniac');
    const second = await h.manager.declareWin('maniac');

    expect(second?.ok).toBe(false);
    expect(h.messaging.deletedRoundActives).toBe(1);
    expect(h.messaging.results).toHaveLength(1);
  });

  it('ошибка уборки не ломает игру: результат засчитан, следующий раунд стартует', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    h.messaging.failCleanup = true;

    const win = await h.manager.declareWin('maniac');
    expect(win?.ok).toBe(true);
    expect(h.messaging.results).toHaveLength(1);
    expect(h.db.getGuildTotals(GUILD_ID).maniacWins).toBe(1);
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_FINISHED);

    h.messaging.failCleanup = false;
    await h.startAndPrepare();
    const after = await h.manager.getStatus();
    expect(after?.state).toBe(GameState.ROUND_ACTIVE);
    expect(after?.roundNumber).toBe(2);
  });
});

describe('Уборка при /restart_game', () => {
  it('сброс во время подготовки убирает объявление и каналы', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.manager.startRound();
    expect(h.messaging.livePreparing).not.toBeNull();

    await h.manager.restartSession();

    expect(h.messaging.livePreparing).toBeNull();
    expect(h.messaging.deletedPreparings).toBe(1);
    expect(h.messaging.cleanupCalls).toBe(1);
  });

  it('сброс во время раунда убирает объявление старта и каналы', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();

    await h.manager.restartSession();

    expect(h.messaging.liveRoundActive).toBeNull();
    expect(h.messaging.deletedRoundActives).toBe(1);
    expect(h.messaging.cleanupCalls).toBe(1);
    // Победа не начисляется, результат не публикуется.
    expect(h.messaging.results).toHaveLength(0);
  });
});

describe('Уборка после перезапуска бота', () => {
  it('активный раунд восстановлен — объявление старта и каналы ролей сохранены', async () => {
    const db = new GameDatabase(':memory:');
    const h1 = createHarness({ db, deterministic: true });
    await h1.join();
    await h1.startAndPrepare();
    h1.manager.dispose();

    const h2 = createHarness({ db, deterministic: true });
    await h2.manager.recover();

    const status = await h2.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
    expect(h2.messaging.cleanupCalls).toBe(0); // каналы нужны игрокам до конца раунда
    expect(h2.messaging.deletedRoundActives).toBe(0);
    db.close();
  });

  it('бот упал до уборки — следы завершённого раунда дочистаются при старте', async () => {
    const db = new GameDatabase(':memory:');
    const h1 = createHarness({ db, deterministic: true });
    await h1.join();
    await h1.startAndPrepare();
    // Имитируем «краш» ровно до уборки: результат записан, сообщения остались.
    h1.messaging.failCleanup = true;
    await h1.manager.declareWin('maniac');
    expect(h1.messaging.liveRoundActive).not.toBeNull();
    h1.manager.dispose();

    const h2 = createHarness({ db, deterministic: true });
    // В новом процессе «Discord» помнит объявления прошлой сессии.
    h2.messaging.liveRoundActive = h1.messaging.liveRoundActive;
    h2.messaging.livePreparing = h1.messaging.livePreparing;
    await h2.manager.recover();

    expect(h2.messaging.liveRoundActive).toBeNull();
    expect(h2.messaging.deletedRoundActives).toBe(1);
    expect(h2.messaging.cleanupCalls).toBe(1);
    db.close();
  });
});
