import { describe, expect, it } from 'vitest';
import { GameDatabase } from '../src/db/database.js';
import { freshGameState } from '../src/game/state.js';
import { GameState } from '../src/types.js';
import { participant } from './helpers/harness.js';

const GUILD = 'g1';

describe('GameDatabase (SQLite)', () => {
  it('сохраняет и читает настройки сервера', () => {
    const db = new GameDatabase(':memory:');
    expect(db.getSettings(GUILD)).toBeNull();
    db.saveSettings(GUILD, { announcementChannelId: 'c1', roundMinutes: 15, sheriffEnabled: true });
    expect(db.getSettings(GUILD)).toEqual({ announcementChannelId: 'c1', roundMinutes: 15, sheriffEnabled: true });
    db.saveSettings(GUILD, { announcementChannelId: null, roundMinutes: 12, sheriffEnabled: false });
    expect(db.getSettings(GUILD)).toEqual({ announcementChannelId: null, roundMinutes: 12, sheriffEnabled: false });
    db.close();
  });

  it('сохраняет и восстанавливает снимок игрового состояния', () => {
    const db = new GameDatabase(':memory:');
    const state = freshGameState();
    state.state = GameState.ROUND_ACTIVE;
    state.roundNumber = 3;
    state.maniacHistory = ['u1', 'u2'];
    db.saveGameState(GUILD, state);
    const loaded = db.loadGameState(GUILD);
    expect(loaded?.state).toBe(GameState.ROUND_ACTIVE);
    expect(loaded?.maniacHistory).toEqual(['u1', 'u2']);
    expect(db.allGameStates()).toHaveLength(1);
    db.close();
  });

  it('ведёт жизненный цикл сессии и раунда', () => {
    const db = new GameDatabase(':memory:');
    const sessionId = db.createSession(GUILD, 1000);
    const roundId = db.createRound({
      guildId: GUILD,
      sessionId,
      roundNumber: 1,
      maniacId: 'u1',
      sheriffId: 'u2',
      participants: [participant('u1'), participant('u2'), participant('u3')],
      startedAt: 2000,
      durationMinutes: 12,
    });
    db.finishRound(roundId, 'maniac', 'admin', 62_000, 60);
    const rounds = db.listRounds(GUILD);
    expect(rounds).toHaveLength(1);
    expect(rounds[0]).toMatchObject({
      roundNumber: 1,
      maniacId: 'u1',
      sheriffId: 'u2',
      outcome: 'maniac',
      reason: 'admin',
      durationSeconds: 60,
    });
    expect(rounds[0]!.participants).toHaveLength(3);

    // Повторное завершение не перезаписывает результат (защита от двойного начисления).
    db.finishRound(roundId, 'survivors', 'timeout', 999_999, 999);
    expect(db.listRounds(GUILD)[0]!.outcome).toBe('maniac');

    db.updateSessionCounters(sessionId, 1, 1, 0);
    db.closeSession(sessionId, 100_000);
    db.close();
  });

  it('считает статистику игроков и итоги сервера', () => {
    const db = new GameDatabase(':memory:');
    const sessionId = db.createSession(GUILD, 0);
    const players = [participant('u1'), participant('u2'), participant('u3')];
    db.recordRoundStart(GUILD, players, 'u1', 'u2', 1000);
    db.recordManiacWin(GUILD, 'u1', 2000);

    expect(db.getUserStats(GUILD, 'u1')).toMatchObject({ roundsPlayed: 1, maniacCount: 1, maniacWins: 1 });
    expect(db.getUserStats(GUILD, 'u2')).toMatchObject({ roundsPlayed: 1, sheriffCount: 1, survivorWins: 0 });

    const roundId = db.createRound({
      guildId: GUILD,
      sessionId,
      roundNumber: 1,
      maniacId: 'u1',
      sheriffId: 'u2',
      participants: players,
      startedAt: 1000,
      durationMinutes: 12,
    });
    db.finishRound(roundId, 'maniac', 'admin', 2000, 1);

    // Второй раунд — победа выживших.
    db.recordRoundStart(GUILD, players, 'u2', null, 3000);
    db.recordSurvivorWins(GUILD, ['u1', 'u3'], 4000);
    const round2 = db.createRound({
      guildId: GUILD,
      sessionId,
      roundNumber: 2,
      maniacId: 'u2',
      sheriffId: null,
      participants: players,
      startedAt: 3000,
      durationMinutes: 12,
    });
    db.finishRound(round2, 'survivors', 'timeout', 4000, 1);

    expect(db.getUserStats(GUILD, 'u1')).toMatchObject({ roundsPlayed: 2, maniacCount: 1, maniacWins: 1, survivorWins: 1 });
    expect(db.getUserStats(GUILD, 'u3')).toMatchObject({ roundsPlayed: 2, survivorWins: 1 });
    expect(db.getGuildTotals(GUILD)).toEqual({ roundsFinished: 2, maniacWins: 1, survivorsWins: 1, uniquePlayers: 3 });

    // Отменённый раунд не входит в итоги.
    const round3 = db.createRound({
      guildId: GUILD,
      sessionId,
      roundNumber: 3,
      maniacId: 'u3',
      sheriffId: null,
      participants: players,
      startedAt: 5000,
      durationMinutes: 12,
    });
    db.finishRound(round3, 'cancelled', 'restart', 5500, 0);
    expect(db.getGuildTotals(GUILD).roundsFinished).toBe(2);
    db.close();
  });

  it('изоляция статистики между серверами', () => {
    const db = new GameDatabase(':memory:');
    db.recordRoundStart('g1', [participant('u1')], 'u1', null, 0);
    db.recordRoundStart('g2', [participant('u1')], 'u1', null, 0);
    db.recordManiacWin('g1', 'u1', 0);
    expect(db.getUserStats('g1', 'u1')?.maniacWins).toBe(1);
    expect(db.getUserStats('g2', 'u1')?.maniacWins).toBe(0);
    db.close();
  });
});
