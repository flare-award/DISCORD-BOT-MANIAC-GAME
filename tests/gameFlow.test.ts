import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameState } from '../src/types.js';
import { createHarness, GUILD_ID, participant, VOICE_CHANNEL_ID } from './helpers/harness.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Полный игровой цикл (требование №15)', () => {
  it('/game → /start_game → звук → 1 мин подготовки → маньяк → ЛС → 12-мин таймер → победа → звук → следующий раунд', async () => {
    const h = createHarness({ deterministic: true });

    // До /game запуск невозможен.
    const early = await h.manager.startRound();
    expect(early?.ok).toBe(false);
    expect(early?.message).toContain('/game');

    // /game — лобби, без звуков и таймеров.
    await h.join();
    let status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.LOBBY);
    expect(h.sounds.plays).toHaveLength(0);
    expect(h.messaging.initialRosters).toHaveLength(0);

    // /start_game — подготовка, звук начала, первоначальный состав.
    const start = await h.manager.startRound();
    expect(start?.ok).toBe(true);
    status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.PREPARING);
    expect(h.sounds.plays).toEqual(['game_start']);
    expect(h.messaging.initialRosters).toHaveLength(1);
    expect(h.messaging.initialRosters[0]!.participants).toHaveLength(4);
    expect(h.messaging.initialRosters[0]!.startedAt).toBeTypeOf('number');
    expect(h.messaging.preparings).toHaveLength(1);
    expect(h.messaging.preparings[0]!.durationMinutes).toBe(12);
    expect(h.messaging.roleDeliveries).toHaveLength(0); // роли ещё не розданы

    // 30 секунд — всё ещё подготовка, основной таймер не идёт.
    await h.advance(30_000);
    status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.PREPARING);
    expect(h.messaging.roleDeliveries).toHaveLength(0);

    // Ещё 30 секунд — маньяк выбран, ЛС доставлено, основной таймер запущен.
    await h.advance(30_000);
    status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
    expect(status?.roundDurationMinutes).toBe(12);
    expect(h.messaging.roleDeliveries).toHaveLength(1);
    expect(h.messaging.roleDeliveries[0]!.userId).toBe('1');
    expect(h.messaging.roleDeliveries[0]!.info.role).toBe('maniac');
    expect(h.messaging.roleDeliveries[0]!.info.durationMinutes).toBe(12);
    expect(h.messaging.roundActives).toHaveLength(1);
    expect(h.messaging.roundActives[0]!.sheriffAssigned).toBe(false);

    // Статистика участия зафиксирована.
    expect(h.db.getUserStats(GUILD_ID, '1')).toMatchObject({ roundsPlayed: 1, maniacCount: 1 });
    expect(h.db.getUserStats(GUILD_ID, '2')).toMatchObject({ roundsPlayed: 1, maniacCount: 0 });

    // 5 минут игры → победа маньяка.
    await h.advance(5 * 60_000);
    const win = await h.manager.declareWin('maniac');
    expect(win?.ok).toBe(true);
    expect(h.messaging.results).toHaveLength(1);
    const result = h.messaging.results[0]!;
    expect(result.outcome).toBe('maniac');
    expect(result.maniacId).toBe('1');
    expect(result.roundNumber).toBe(1);
    expect(result.durationMs).toBe(5 * 60_000); // фактическая длительность
    expect(h.sounds.plays).toEqual(['game_start', 'maniac_win']);
    status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_FINISHED);
    expect(status?.sessionManiacWins).toBe(1);
    expect(h.db.getUserStats(GUILD_ID, '1')?.maniacWins).toBe(1);
    expect(h.db.getGuildTotals(GUILD_ID)).toMatchObject({ roundsFinished: 1, maniacWins: 1, survivorsWins: 0 });

    // Повторный /start_game — раунд №2, состав заново НЕ публикуется, маньяк другой.
    const start2 = await h.manager.startRound();
    expect(start2?.ok).toBe(true);
    await h.advance(60_000);
    expect(h.messaging.initialRosters).toHaveLength(1); // не дублируется
    expect(h.messaging.preparings).toHaveLength(2);
    expect(h.messaging.roleDeliveries).toHaveLength(2);
    expect(h.messaging.roleDeliveries[1]!.userId).toBe('2'); // '1' уже был маньяком
    status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);

    const win2 = await h.manager.declareWin('survivors');
    expect(win2?.ok).toBe(true);
    expect(h.messaging.results[1]!.outcome).toBe('survivors');
    expect(h.sounds.plays).toEqual(['game_start', 'maniac_win', 'game_start', 'survivors_win']);
    // Победы выживших начислены всем, кроме маньяка раунда.
    expect(h.db.getUserStats(GUILD_ID, '1')?.survivorWins).toBe(1);
    expect(h.db.getUserStats(GUILD_ID, '2')?.survivorWins).toBe(0);
    expect(h.db.getUserStats(GUILD_ID, '3')?.survivorWins).toBe(1);
    expect(h.db.getUserStats(GUILD_ID, '4')?.survivorWins).toBe(1);
    status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_FINISHED);
    expect(status?.sessionSurvivorWins).toBe(1);
  });

  it('минимум 2 игрока без шерифа: с одним игроком раунд не стартует', async () => {
    const h = createHarness({ participants: [participant('1')] });
    await h.join();
    const start = await h.manager.startRound();
    expect(start?.ok).toBe(false);
    expect(start?.message).toContain('2');
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.LOBBY);
    expect(h.sounds.plays).toHaveLength(0);
  });

  it('автоматическая победа выживших по истечении основного таймера', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    await h.advance(12 * 60_000);
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_FINISHED);
    expect(h.messaging.results).toHaveLength(1);
    expect(h.messaging.results[0]!.outcome).toBe('survivors');
    expect(h.messaging.results[0]!.reason).toBe('timeout');
    expect(h.messaging.results[0]!.durationMs).toBe(12 * 60_000);
    expect(h.sounds.plays).toEqual(['game_start', 'survivors_win']);
    expect(h.db.getGuildTotals(GUILD_ID).survivorsWins).toBe(1);
  });
});

describe('Режим шерифа', () => {
  it('минимум 3 игрока; маньяк и шериф — разные люди; оба получают ЛС', async () => {
    const h = createHarness({ deterministic: true, participants: [participant('1'), participant('2')] });
    await h.join();
    await h.manager.setSheriffEnabled(true);

    const start = await h.manager.startRound();
    expect(start?.ok).toBe(false);
    expect(start?.message).toContain('3');

    h.voice.humans.push(participant('3'));
    await h.startAndPrepare();

    expect(h.messaging.roleDeliveries).toHaveLength(2);
    const maniacDm = h.messaging.roleDeliveries.find((dm) => dm.info.role === 'maniac')!;
    const sheriffDm = h.messaging.roleDeliveries.find((dm) => dm.info.role === 'sheriff')!;
    expect(maniacDm.userId).toBe('1');
    expect(sheriffDm.userId).toBe('2');
    expect(maniacDm.userId).not.toBe(sheriffDm.userId);
    expect(h.messaging.roundActives[0]!.sheriffAssigned).toBe(true);
    expect(h.db.getUserStats(GUILD_ID, '2')?.sheriffCount).toBe(1);
  });

  it('шериф покидает канал — раунд продолжается без шерифа', async () => {
    const h = createHarness({ deterministic: true, participants: [participant('1'), participant('2'), participant('3')] });
    await h.join();
    await h.manager.setSheriffEnabled(true);
    await h.startAndPrepare();

    h.voice.humans = h.voice.humans.filter((p) => p.id !== '2');
    await h.voiceEvent('2', VOICE_CHANNEL_ID, null);

    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE); // игра продолжается
    const sheriffNotice = h.messaging.notices.find((n) => n.title.includes('Шериф выбыл'));
    expect(sheriffNotice).toBeDefined();
    // Приватность: публичное уведомление НЕ раскрывает, кто именно был шерифом.
    expect(sheriffNotice!.description).not.toContain('Player2');
    expect(sheriffNotice!.description).not.toContain('<@2>');

    const win = await h.manager.declareWin('survivors');
    expect(win?.ok).toBe(true);
    expect(h.messaging.results[0]!.sheriffId).toBeNull();
    // Бывший шериф всё равно считается выжившим (участвовал в раунде).
    expect(h.db.getUserStats(GUILD_ID, '2')?.survivorWins).toBe(1);
  });

  it('повторное назначение шерифа в разных раундах допускается', async () => {
    const h = createHarness({ deterministic: true, participants: [participant('1'), participant('2'), participant('3')] });
    await h.join();
    await h.manager.setSheriffEnabled(true);

    for (let round = 1; round <= 3; round += 1) {
      await h.startAndPrepare();
      await h.manager.declareWin('maniac');
    }
    const sheriffIds = h.messaging.roleDeliveries.filter((dm) => dm.info.role === 'sheriff').map((dm) => dm.userId);
    expect(sheriffIds).toEqual(['2', '1', '1']); // '1' был шерифом дважды — это разрешено
    const maniacIds = h.messaging.roleDeliveries.filter((dm) => dm.info.role === 'maniac').map((dm) => dm.userId);
    expect(maniacIds).toEqual(['1', '2', '3']); // маньяки не повторяются
  });

  it('выключенный режим шерифа: только один маньяк, настройка переживает /restart_game', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.manager.setSheriffEnabled(true);
    await h.manager.setSheriffEnabled(false);
    await h.startAndPrepare();
    expect(h.messaging.roleDeliveries).toHaveLength(1);
    expect(h.messaging.roleDeliveries[0]!.info.role).toBe('maniac');
    await h.manager.declareWin('maniac');
    await h.manager.setSheriffEnabled(true);
    await h.manager.restartSession();
    const status = await h.manager.getStatus();
    expect(status?.settings.sheriffEnabled).toBe(true); // настройка сохранена
  });
});

describe('Звуки: ошибки не ломают игру', () => {
  it('отсутствующий game_start — раунд всё равно начинается, админы уведомлены', async () => {
    const h = createHarness({ deterministic: true });
    h.sounds.failFor.add('game_start');
    await h.join();
    const start = await h.manager.startRound();
    expect(start?.ok).toBe(true);
    await h.advance(60_000);
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
    expect(h.messaging.notices.some((n) => n.description.includes('game_start'))).toBe(true);
  });

  it('ошибка звука победы — результат всё равно засчитан', async () => {
    const h = createHarness({ deterministic: true });
    h.sounds.failFor.add('maniac_win');
    await h.join();
    await h.startAndPrepare();
    const win = await h.manager.declareWin('maniac');
    expect(win?.ok).toBe(true);
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_FINISHED);
    expect(h.db.getGuildTotals(GUILD_ID).maniacWins).toBe(1);
    expect(h.messaging.notices.some((n) => n.description.includes('maniac_win'))).toBe(true);
  });

  it('сбой канала объявлений не ломает игровой цикл', async () => {
    const h = createHarness({ deterministic: true });
    h.messaging.failAnnouncements = true;
    await h.join();
    const start = await h.manager.startRound();
    expect(start?.ok).toBe(true);
    expect(start?.message).toContain('/game-channel');
    await h.advance(60_000);
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
    expect(h.messaging.roleDeliveries).toHaveLength(1);
  });
});
