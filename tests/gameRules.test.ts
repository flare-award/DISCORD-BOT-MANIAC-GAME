import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameState } from '../src/types.js';
import { createHarness, GUILD_ID, participant, VOICE_CHANNEL_ID } from './helpers/harness.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Исключение повторных маньяков', () => {
  it('каждый участник становится маньяком ровно один раз за сессию', async () => {
    const h = createHarness({ deterministic: true, participants: [participant('1'), participant('2'), participant('3')] });
    await h.join();
    const maniacs: string[] = [];
    for (let round = 1; round <= 3; round += 1) {
      await h.startAndPrepare();
      maniacs.push(h.messaging.roleDeliveries[h.messaging.roleDeliveries.length - 1]!.userId);
      await h.manager.declareWin('maniac');
    }
    expect(new Set(maniacs).size).toBe(3);
    expect(maniacs).toEqual(['1', '2', '3']);
  });

  it('когда кандидаты закончились — отказ с подсказкой /restart_game, номер раунда не растёт', async () => {
    const h = createHarness({ deterministic: true, participants: [participant('1'), participant('2')] });
    await h.join();
    await h.startAndPrepare();
    await h.manager.declareWin('maniac');
    await h.startAndPrepare();
    await h.manager.declareWin('survivors');

    const start = await h.manager.startRound();
    expect(start?.ok).toBe(false);
    expect(start?.message).toContain('/restart_game');
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_FINISHED);
    expect(status?.roundNumber).toBe(2);
    expect(status?.maniacHistoryCount).toBe(2);
  });

  it('/restart_game обнуляет историю — следующий /start_game начинает с чистого листа', async () => {
    const h = createHarness({ deterministic: true, participants: [participant('1'), participant('2')] });
    await h.join();
    await h.startAndPrepare();
    await h.manager.declareWin('maniac');
    await h.startAndPrepare();
    await h.manager.declareWin('survivors');

    const restart = await h.manager.restartSession();
    expect(restart?.ok).toBe(true);
    let status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.LOBBY);
    expect(status?.roundNumber).toBe(0);
    expect(status?.maniacHistoryCount).toBe(0);
    expect(status?.sessionManiacWins).toBe(0);
    expect(status?.sessionSurvivorWins).toBe(0);
    expect(h.voice.isConnected()).toBe(true); // бот остаётся в канале

    // Новый старт: состав публикуется заново, маньяк '1' снова допустим.
    await h.startAndPrepare();
    expect(h.messaging.initialRosters).toHaveLength(2);
    expect(h.messaging.resets).toBe(1);
    status = await h.manager.getStatus();
    expect(status?.roundNumber).toBe(1);
    const lastDm = h.messaging.roleDeliveries[h.messaging.roleDeliveries.length - 1]!;
    expect(lastDm.userId).toBe('1');
    // Пожизненная статистика игроков при этом сохраняется.
    expect(h.db.getUserStats(GUILD_ID, '1')?.maniacWins).toBe(1);
    expect(h.db.getGuildTotals(GUILD_ID).roundsFinished).toBe(2);
  });

  it('если единственный кандидат ушёл во время подготовки — раунд отменён с подсказкой', async () => {
    const h = createHarness({ deterministic: true, participants: [participant('1'), participant('2'), participant('3')] });
    await h.join();
    await h.startAndPrepare();
    await h.manager.declareWin('maniac');
    await h.startAndPrepare();
    await h.manager.declareWin('maniac');
    // Остался только '3' — он единственный кандидат.
    const start = await h.manager.startRound();
    expect(start?.ok).toBe(true);
    h.voice.humans = h.voice.humans.filter((p) => p.id !== '3');
    await h.advance(60_000);
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_FINISHED);
    expect(status?.roundNumber).toBe(2); // номер откатился
    expect(h.messaging.notices.some((n) => n.description.includes('/restart_game'))).toBe(true);
    expect(h.messaging.roundActives).toHaveLength(2); // третий раунд не начинался
  });
});

describe('Выдача ролей: раунд не начинается без доставки', () => {
  it('роль не доставлена ни в канал, ни в ЛС — таймер не запускается, история не пополняется', async () => {
    const h = createHarness({ deterministic: true });
    h.messaging.failDeliveryFor = new Set(['1', '2', '3', '4']);
    await h.join();
    const start = await h.manager.startRound();
    expect(start?.ok).toBe(true);
    await h.advance(60_000);

    let status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.LOBBY);
    expect(status?.roundNumber).toBe(0);
    expect(status?.maniacHistoryCount).toBe(0);
    expect(h.messaging.roundActives).toHaveLength(0);
    expect(h.messaging.results).toHaveLength(0);
    expect(h.db.listRounds(GUILD_ID)).toHaveLength(0);
    const failureNotice = h.messaging.notices.find((n) => n.description.includes('Не удалось выдать роли'));
    expect(failureNotice).toBeDefined();
    // Подсказка упоминает оба способа и нужные права.
    expect(failureNotice!.description).toContain('приватный канал');
    expect(failureNotice!.description).toContain('Manage Channels');
    expect(failureNotice!.description).toContain('Manage Roles');
    // Публично роль НЕ раскрывается: в уведомлениях нет ID участников.
    for (const notice of h.messaging.notices) {
      expect(notice.description).not.toMatch(/<@1>|Player1/);
    }

    // Сколько ни жди — раунд сам не стартует.
    await h.advance(30 * 60_000);
    expect(h.messaging.results).toHaveLength(0);

    // Игроки открыли ЛС — повтор успешен.
    h.messaging.failDeliveryFor.clear();
    await h.startAndPrepare();
    status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
    expect(status?.roundNumber).toBe(1);
  });

  it('роль шерифа не доставлена — раунд отменён, маньяку уходит отмена', async () => {
    const h = createHarness({ deterministic: true, participants: [participant('1'), participant('2'), participant('3')] });
    await h.join();
    await h.manager.setSheriffEnabled(true);
    h.messaging.failDeliveryFor.add('2'); // шериф = второй участник

    const start = await h.manager.startRound();
    expect(start?.ok).toBe(true);
    await h.advance(60_000);

    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.LOBBY);
    expect(h.messaging.roleDeliveries).toHaveLength(1); // маньяк получил
    expect(h.messaging.cancellations).toHaveLength(1); // …и получил отмену
    expect(h.messaging.cancellations[0]!.userId).toBe('1');
    expect(h.messaging.roundActives).toHaveLength(0);
    expect(status?.maniacHistoryCount).toBe(0);
  });

  it('участники ушли во время подготовки и минимум не набран — раунд отменён', async () => {
    const h = createHarness({ deterministic: true, participants: [participant('1'), participant('2')] });
    await h.join();
    const start = await h.manager.startRound();
    expect(start?.ok).toBe(true);
    h.voice.humans = [participant('1')];
    await h.advance(60_000);
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.LOBBY);
    expect(h.messaging.notices.some((n) => n.description.includes('минимум'))).toBe(true);
  });
});

describe('Защита от повторных и несвоевременных команд', () => {
  it('два одновременных /start_game — второй отклоняется как «занято»', async () => {
    const h = createHarness();
    await h.join();
    const first = h.manager.startRound();
    const second = h.manager.startRound();
    expect(second).toBeNull();
    expect((await first)?.ok).toBe(true);
  });

  it('повторный /start_game во время подготовки и активного раунда отклоняется', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.manager.startRound();
    const duringPrep = await h.manager.startRound();
    expect(duringPrep?.ok).toBe(false);
    expect(duringPrep?.message).toContain('Подготовка');

    await h.advance(60_000);
    const duringRound = await h.manager.startRound();
    expect(duringRound?.ok).toBe(false);
    expect(duringRound?.message).toContain('уже активен');
    expect(h.messaging.preparings).toHaveLength(1); // ничего не перезапустилось
  });

  it('двойное объявление победы не начисляет результат дважды', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();

    const first = h.manager.declareWin('maniac');
    const concurrent = h.manager.declareWin('survivors');
    expect(concurrent).toBeNull(); // busy-защита
    expect((await first)?.ok).toBe(true);

    const repeat = await h.manager.declareWin('maniac');
    expect(repeat?.ok).toBe(false);
    expect(h.messaging.results).toHaveLength(1);
    expect(h.sounds.plays.filter((s) => s === 'maniac_win')).toHaveLength(1);
    expect(h.db.getGuildTotals(GUILD_ID)).toMatchObject({ roundsFinished: 1, maniacWins: 1, survivorsWins: 0 });
    expect(h.db.getUserStats(GUILD_ID, '1')?.maniacWins).toBe(1);
  });

  it('победа до начала раунда и во время подготовки невозможна', async () => {
    const h = createHarness();
    await h.join();
    const inLobby = await h.manager.declareWin('maniac');
    expect(inLobby?.ok).toBe(false);
    await h.manager.startRound();
    const inPrep = await h.manager.declareWin('survivors');
    expect(inPrep?.ok).toBe(false);
    expect(inPrep?.message).toContain('подготовки');
    expect(h.messaging.results).toHaveLength(0);
  });

  it('повторный /game при активной сессии не сбрасывает состояние', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    const again = await h.manager.joinSession('voice-2', 'Другой канал');
    expect(again?.ok).toBe(false);
    expect(again?.message).toContain('не сбрасывает');
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
    expect(h.voice.channelId).toBe(VOICE_CHANNEL_ID);
  });

  it('/game при потере голоса во время раунда чинит подключение, не трогая игру', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    h.voice.disconnect();
    const rejoin = await h.manager.joinSession(VOICE_CHANNEL_ID, 'Игровой канал');
    expect(rejoin?.ok).toBe(true);
    expect(h.voice.isConnected()).toBe(true);
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
  });
});

describe('/restart_game отменяет все таймеры', () => {
  it('сброс во время подготовки: ничего не срабатывает позже', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.manager.startRound();
    const restart = await h.manager.restartSession();
    expect(restart?.ok).toBe(true);
    await h.advance(60 * 60_000);
    expect(h.messaging.roleDeliveries).toHaveLength(0);
    expect(h.messaging.roundActives).toHaveLength(0);
    expect(h.messaging.results).toHaveLength(0);
    expect(h.sounds.plays).toEqual(['game_start']);
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.LOBBY);
  });

  it('сброс во время раунда: таймер остановлен, раунд отменён без начисления побед', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.manager.setRoundMinutes(15);
    await h.manager.setSheriffEnabled(true);
    await h.startAndPrepare();
    await h.advance(3 * 60_000);
    await h.manager.restartSession();

    expect(h.db.listRounds(GUILD_ID)[0]!.outcome).toBe('cancelled');
    expect(h.db.getGuildTotals(GUILD_ID)).toMatchObject({ roundsFinished: 0, maniacWins: 0, survivorsWins: 0 });
    await h.advance(60 * 60_000);
    expect(h.messaging.results).toHaveLength(0);

    // Настройки сохранены.
    const status = await h.manager.getStatus();
    expect(status?.settings.roundMinutes).toBe(15);
    expect(status?.settings.sheriffEnabled).toBe(true);
    expect(status?.state).toBe(GameState.LOBBY);
  });
});

describe('Маньяк покидает канал во время раунда', () => {
  it('автоматическая победа выживших с причиной', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    await h.advance(2 * 60_000);

    h.voice.humans = h.voice.humans.filter((p) => p.id !== '1');
    await h.voiceEvent('1', VOICE_CHANNEL_ID, null);

    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_FINISHED);
    expect(h.messaging.results).toHaveLength(1);
    expect(h.messaging.results[0]!.outcome).toBe('survivors');
    expect(h.messaging.results[0]!.reason).toBe('maniac_left');
    expect(h.messaging.results[0]!.durationMs).toBe(2 * 60_000);
    expect(h.sounds.plays).toEqual(['game_start', 'survivors_win']);

    // Повторное объявление победы уже невозможно.
    const repeat = await h.manager.declareWin('maniac');
    expect(repeat?.ok).toBe(false);
  });

  it('уход обычного игрока не завершает раунд', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    h.voice.humans = h.voice.humans.filter((p) => p.id !== '3');
    await h.voiceEvent('3', VOICE_CHANNEL_ID, null);
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
    expect(h.messaging.results).toHaveLength(0);
  });
});

describe('Состав участников', () => {
  it('до первого старта состав не публикуется', async () => {
    const h = createHarness();
    await h.join();
    h.voice.humans.push(participant('5'));
    await h.voiceEvent('5', null, VOICE_CHANNEL_ID);
    await h.advance(5_000);
    expect(h.messaging.initialRosters).toHaveLength(0);
    expect(h.messaging.rosterUpdates).toHaveLength(0);
    await h.manager.startRound();
    expect(h.messaging.initialRosters[0]!.participants).toHaveLength(5);
  });

  it('обновление публикуется при реальном изменении и не дублируется', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    expect(h.messaging.initialRosters).toHaveLength(1);

    // Присоединился новый игрок.
    h.voice.humans.push(participant('5'));
    await h.voiceEvent('5', null, VOICE_CHANNEL_ID);
    await h.advance(1_500);
    expect(h.messaging.rosterUpdates).toHaveLength(1);
    expect(h.messaging.rosterUpdates[0]!.joined.map((p) => p.id)).toEqual(['5']);
    expect(h.messaging.rosterUpdates[0]!.participants).toHaveLength(5);

    // Событие без изменения состава — нового сообщения нет.
    await h.voiceEvent('5', null, VOICE_CHANNEL_ID);
    await h.advance(5_000);
    expect(h.messaging.rosterUpdates).toHaveLength(1);

    // Игрок ушёл.
    h.voice.humans = h.voice.humans.filter((p) => p.id !== '3');
    await h.voiceEvent('3', VOICE_CHANNEL_ID, null);
    await h.advance(1_500);
    expect(h.messaging.rosterUpdates).toHaveLength(2);
    expect(h.messaging.rosterUpdates[1]!.left.map((p) => p.id)).toEqual(['3']);

    // Роли текущего раунда не изменились.
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
    const win = await h.manager.declareWin('maniac');
    expect(win?.ok).toBe(true);
    expect(h.messaging.results[0]!.maniacId).toBe('1');
  });

  it('массовые изменения собираются в одно обновление (debounce)', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    h.voice.humans.push(participant('5'), participant('6'));
    h.manager.handleVoiceStateChange({ userId: '5', oldChannelId: null, newChannelId: VOICE_CHANNEL_ID, isBotUser: false });
    h.manager.handleVoiceStateChange({ userId: '6', oldChannelId: null, newChannelId: VOICE_CHANNEL_ID, isBotUser: false });
    await h.advance(2_000);
    expect(h.messaging.rosterUpdates).toHaveLength(1);
    expect(h.messaging.rosterUpdates[0]!.participants).toHaveLength(6);
  });
});

describe('Настройки длительности', () => {
  it('новая длительность применяется со следующего раунда, активный не меняется', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.manager.setRoundMinutes(15);
    await h.startAndPrepare();
    let status = await h.manager.getStatus();
    expect(status?.roundDurationMinutes).toBe(15);

    const change = await h.manager.setRoundMinutes(20);
    expect(change?.ok).toBe(true);
    expect(change?.message).toContain('следующего');
    status = await h.manager.getStatus();
    expect(status?.roundDurationMinutes).toBe(15); // активный раунд не изменён
    expect(status?.settings.roundMinutes).toBe(20);

    await h.advance(15 * 60_000); // таймер именно 15 минут
    expect(h.messaging.results[0]!.reason).toBe('timeout');
    expect(h.messaging.results[0]!.durationMs).toBe(15 * 60_000);

    await h.startAndPrepare();
    status = await h.manager.getStatus();
    expect(status?.roundDurationMinutes).toBe(20);
  });

  it('границы 1–180 и целочисленность', async () => {
    const h = createHarness();
    await h.join();
    expect((await h.manager.setRoundMinutes(0))?.ok).toBe(false);
    expect((await h.manager.setRoundMinutes(181))?.ok).toBe(false);
    expect((await h.manager.setRoundMinutes(1.5))?.ok).toBe(false);
    expect((await h.manager.setRoundMinutes(1))?.ok).toBe(true);
    expect((await h.manager.setRoundMinutes(180))?.ok).toBe(true);
  });

  it('переключение шерифа во время раунда применяется со следующего', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    await h.manager.setSheriffEnabled(true);
    expect(h.messaging.roundActives[0]!.sheriffAssigned).toBe(false);
    await h.manager.declareWin('maniac');
    await h.startAndPrepare();
    expect(h.messaging.roundActives[1]!.sheriffAssigned).toBe(true);
  });

  it('канал объявлений сохраняется и используется', async () => {
    const h = createHarness();
    await h.join();
    const result = await h.manager.setAnnouncementChannel('ann-1', '<#ann-1>');
    expect(result?.ok).toBe(true);
    expect(h.manager.getAnnouncementTarget()).toBe('ann-1');
    await h.manager.restartSession();
    expect(h.manager.getAnnouncementTarget()).toBe('ann-1'); // переживает сброс
  });
});

describe('Перемещение бота в другой канал', () => {
  it('сессия следует за ботом, голосовой адаптер синхронизируется', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    await h.voiceEvent('bot-self', VOICE_CHANNEL_ID, 'voice-2', true);
    const status = await h.manager.getStatus();
    expect(status?.voiceChannelId).toBe('voice-2');
    expect(h.voice.joinCalls).toContain('voice-2');
    expect(status?.state).toBe(GameState.ROUND_ACTIVE); // раунд не сброшен
  });
});

describe('Потеря голосового соединения', () => {
  it('уведомления админам, игра продолжается', async () => {
    const h = createHarness({ deterministic: true });
    await h.join();
    await h.startAndPrepare();
    h.manager.handleVoiceConnectionLost(false);
    await h.manager.whenIdle();
    h.manager.handleVoiceConnectionLost(true);
    await h.manager.whenIdle();
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE); // таймеры продолжают работать
    expect(h.messaging.notices.some((n) => n.title.includes('прервано') || n.description.includes('прервано'))).toBe(true);
    expect(h.messaging.notices.some((n) => n.description.includes('/game'))).toBe(true);
  });
});
