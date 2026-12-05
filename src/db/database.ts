import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { GuildSettings, Participant, RoundEndReason, RoundOutcome } from '../types.js';
import type { PersistedGameState } from '../game/state.js';

export interface UserStatsRow {
  guildId: string;
  userId: string;
  displayName: string;
  roundsPlayed: number;
  maniacCount: number;
  sheriffCount: number;
  maniacWins: number;
  survivorWins: number;
}

/** Виды временных объявлений: подготовка и старт раунда. */
export type RoundMessageKind = 'preparing' | 'round_active';

export interface RoundMessageRef {
  channelId: string;
  messageId: string;
}

export interface GuildTotals {
  roundsFinished: number;
  maniacWins: number;
  survivorsWins: number;
  uniquePlayers: number;
}

export interface RoundRow {
  id: number;
  sessionId: number;
  roundNumber: number;
  maniacId: string;
  sheriffId: string | null;
  participants: Participant[];
  startedAt: number;
  durationMinutes: number;
  endedAt: number | null;
  durationSeconds: number | null;
  outcome: RoundOutcome | 'cancelled' | null;
  reason: RoundEndReason | null;
}

/**
 * Слой хранения на встроенном SQLite (node:sqlite, Node.js >= 22.13).
 * Никаких нативных сборок: модуль входит в состав Node.js.
 *
 * Таблицы:
 *  - settings   — настройки сервера (канал объявлений, длительность, шериф);
 *  - game_state — JSON-снимок игрового автомата (для восстановления после перезапуска);
 *  - sessions   — игровые сессии (между /game и /restart_game);
 *  - rounds     — история всех раундов;
 *  - users      — пожизненная статистика игроков на сервере.
 */
export class GameDatabase {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true });
    }
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA foreign_keys = ON;');
    if (path !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA synchronous = FULL;');
    }
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        guild_id                TEXT PRIMARY KEY,
        announcement_channel_id TEXT,
        round_minutes           INTEGER NOT NULL,
        sheriff_enabled         INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS game_state (
        guild_id   TEXT PRIMARY KEY,
        json       TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id       TEXT NOT NULL,
        started_at     INTEGER NOT NULL,
        ended_at       INTEGER,
        rounds_count   INTEGER NOT NULL DEFAULT 0,
        maniac_wins    INTEGER NOT NULL DEFAULT 0,
        survivors_wins INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS rounds (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id         TEXT NOT NULL,
        session_id       INTEGER NOT NULL REFERENCES sessions(id),
        round_number     INTEGER NOT NULL,
        maniac_id        TEXT NOT NULL,
        sheriff_id       TEXT,
        participants     TEXT NOT NULL,
        started_at       INTEGER NOT NULL,
        duration_minutes INTEGER NOT NULL,
        ended_at         INTEGER,
        duration_seconds INTEGER,
        outcome          TEXT,
        reason           TEXT
      );

      CREATE TABLE IF NOT EXISTS users (
        guild_id      TEXT NOT NULL,
        user_id       TEXT NOT NULL,
        display_name  TEXT NOT NULL,
        rounds_played INTEGER NOT NULL DEFAULT 0,
        maniac_count  INTEGER NOT NULL DEFAULT 0,
        sheriff_count INTEGER NOT NULL DEFAULT 0,
        maniac_wins   INTEGER NOT NULL DEFAULT 0,
        survivor_wins INTEGER NOT NULL DEFAULT 0,
        updated_at    INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS role_channels (
        guild_id   TEXT NOT NULL,
        user_id    TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS role_delivery_meta (
        guild_id    TEXT PRIMARY KEY,
        category_id TEXT
      );

      CREATE TABLE IF NOT EXISTS round_messages (
        guild_id   TEXT NOT NULL,
        kind       TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, kind)
      );

      CREATE INDEX IF NOT EXISTS idx_rounds_guild ON rounds(guild_id, session_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_guild ON sessions(guild_id);
    `);
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK;');
      throw error;
    }
  }

  // ---- Настройки сервера ----

  getSettings(guildId: string): GuildSettings | null {
    const row = this.db
      .prepare('SELECT announcement_channel_id, round_minutes, sheriff_enabled FROM settings WHERE guild_id = ?')
      .get(guildId) as
      | { announcement_channel_id: string | null; round_minutes: number; sheriff_enabled: number }
      | undefined;
    if (!row) return null;
    return {
      announcementChannelId: row.announcement_channel_id,
      roundMinutes: row.round_minutes,
      sheriffEnabled: row.sheriff_enabled === 1,
    };
  }

  saveSettings(guildId: string, settings: GuildSettings): void {
    this.db
      .prepare(
        `INSERT INTO settings (guild_id, announcement_channel_id, round_minutes, sheriff_enabled)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(guild_id) DO UPDATE SET
           announcement_channel_id = excluded.announcement_channel_id,
           round_minutes = excluded.round_minutes,
           sheriff_enabled = excluded.sheriff_enabled`,
      )
      .run(guildId, settings.announcementChannelId, settings.roundMinutes, settings.sheriffEnabled ? 1 : 0);
  }

  // ---- Снимок игрового автомата ----

  loadGameState(guildId: string): PersistedGameState | null {
    const row = this.db.prepare('SELECT json FROM game_state WHERE guild_id = ?').get(guildId) as
      | { json: string }
      | undefined;
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.json) as PersistedGameState;
      if (parsed.version !== 1) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  saveGameState(guildId: string, state: PersistedGameState): void {
    this.db
      .prepare(
        `INSERT INTO game_state (guild_id, json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(guild_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
      )
      .run(guildId, JSON.stringify(state), Date.now());
  }

  allGameStates(): Array<{ guildId: string; state: PersistedGameState }> {
    const rows = this.db.prepare('SELECT guild_id, json FROM game_state').all() as Array<{
      guild_id: string;
      json: string;
    }>;
    const result: Array<{ guildId: string; state: PersistedGameState }> = [];
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.json) as PersistedGameState;
        if (parsed.version === 1) result.push({ guildId: row.guild_id, state: parsed });
      } catch {
        // Повреждённая строка пропускается, бот стартует с чистого состояния для этого сервера.
      }
    }
    return result;
  }

  // ---- Сессии ----

  createSession(guildId: string, startedAt: number): number {
    const result = this.db
      .prepare('INSERT INTO sessions (guild_id, started_at) VALUES (?, ?)')
      .run(guildId, startedAt);
    return Number(result.lastInsertRowid);
  }

  updateSessionCounters(sessionId: number, roundsCount: number, maniacWins: number, survivorsWins: number): void {
    this.db
      .prepare('UPDATE sessions SET rounds_count = ?, maniac_wins = ?, survivors_wins = ? WHERE id = ?')
      .run(roundsCount, maniacWins, survivorsWins, sessionId);
  }

  closeSession(sessionId: number, endedAt: number): void {
    this.db.prepare('UPDATE sessions SET ended_at = ? WHERE id = ? AND ended_at IS NULL').run(endedAt, sessionId);
  }

  // ---- Раунды ----

  createRound(params: {
    guildId: string;
    sessionId: number;
    roundNumber: number;
    maniacId: string;
    sheriffId: string | null;
    participants: Participant[];
    startedAt: number;
    durationMinutes: number;
  }): number {
    const result = this.db
      .prepare(
        `INSERT INTO rounds
           (guild_id, session_id, round_number, maniac_id, sheriff_id, participants, started_at, duration_minutes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.guildId,
        params.sessionId,
        params.roundNumber,
        params.maniacId,
        params.sheriffId,
        JSON.stringify(params.participants),
        params.startedAt,
        params.durationMinutes,
      );
    return Number(result.lastInsertRowid);
  }

  finishRound(
    roundId: number,
    outcome: RoundOutcome | 'cancelled',
    reason: RoundEndReason,
    endedAt: number,
    durationSeconds: number,
  ): void {
    this.db
      .prepare(
        `UPDATE rounds SET outcome = ?, reason = ?, ended_at = ?, duration_seconds = ?
         WHERE id = ? AND outcome IS NULL`,
      )
      .run(outcome, reason, endedAt, durationSeconds, roundId);
  }

  // ---- Статистика игроков ----

  private upsertUser(guildId: string, participant: Participant, at: number): void {
    this.db
      .prepare(
        `INSERT INTO users (guild_id, user_id, display_name, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(guild_id, user_id) DO UPDATE SET display_name = excluded.display_name, updated_at = excluded.updated_at`,
      )
      .run(guildId, participant.id, participant.displayName, at);
  }

  /** Учитывает участие в раунде и назначенные роли (в момент старта основного таймера). */
  recordRoundStart(guildId: string, participants: Participant[], maniacId: string, sheriffId: string | null, at: number): void {
    this.transaction(() => {
      for (const participant of participants) {
        this.upsertUser(guildId, participant, at);
        this.db
          .prepare('UPDATE users SET rounds_played = rounds_played + 1 WHERE guild_id = ? AND user_id = ?')
          .run(guildId, participant.id);
      }
      this.db
        .prepare('UPDATE users SET maniac_count = maniac_count + 1 WHERE guild_id = ? AND user_id = ?')
        .run(guildId, maniacId);
      if (sheriffId) {
        this.db
          .prepare('UPDATE users SET sheriff_count = sheriff_count + 1 WHERE guild_id = ? AND user_id = ?')
          .run(guildId, sheriffId);
      }
    });
  }

  recordManiacWin(guildId: string, userId: string, at: number): void {
    this.db
      .prepare('UPDATE users SET maniac_wins = maniac_wins + 1, updated_at = ? WHERE guild_id = ? AND user_id = ?')
      .run(at, guildId, userId);
  }

  recordSurvivorWins(guildId: string, userIds: string[], at: number): void {
    this.transaction(() => {
      for (const userId of userIds) {
        this.db
          .prepare('UPDATE users SET survivor_wins = survivor_wins + 1, updated_at = ? WHERE guild_id = ? AND user_id = ?')
          .run(at, guildId, userId);
      }
    });
  }

  getUserStats(guildId: string, userId: string): UserStatsRow | null {
    const row = this.db
      .prepare(
        `SELECT guild_id, user_id, display_name, rounds_played, maniac_count, sheriff_count, maniac_wins, survivor_wins
         FROM users WHERE guild_id = ? AND user_id = ?`,
      )
      .get(guildId, userId) as
      | {
          guild_id: string;
          user_id: string;
          display_name: string;
          rounds_played: number;
          maniac_count: number;
          sheriff_count: number;
          maniac_wins: number;
          survivor_wins: number;
        }
      | undefined;
    if (!row) return null;
    return {
      guildId: row.guild_id,
      userId: row.user_id,
      displayName: row.display_name,
      roundsPlayed: row.rounds_played,
      maniacCount: row.maniac_count,
      sheriffCount: row.sheriff_count,
      maniacWins: row.maniac_wins,
      survivorWins: row.survivor_wins,
    };
  }

  // ---- Приватные каналы выдачи ролей ----

  getRoleChannel(guildId: string, userId: string): string | null {
    const row = this.db
      .prepare('SELECT channel_id FROM role_channels WHERE guild_id = ? AND user_id = ?')
      .get(guildId, userId) as { channel_id: string } | undefined;
    return row?.channel_id ?? null;
  }

  saveRoleChannel(guildId: string, userId: string, channelId: string): void {
    this.db
      .prepare(
        `INSERT INTO role_channels (guild_id, user_id, channel_id, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(guild_id, user_id) DO UPDATE SET channel_id = excluded.channel_id, created_at = excluded.created_at`,
      )
      .run(guildId, userId, channelId, Date.now());
  }

  listRoleChannels(guildId: string): Array<{ userId: string; channelId: string }> {
    const rows = this.db
      .prepare('SELECT user_id, channel_id FROM role_channels WHERE guild_id = ?')
      .all(guildId) as Array<{ user_id: string; channel_id: string }>;
    return rows.map((row) => ({ userId: row.user_id, channelId: row.channel_id }));
  }

  deleteRoleChannel(guildId: string, userId: string): void {
    this.db.prepare('DELETE FROM role_channels WHERE guild_id = ? AND user_id = ?').run(guildId, userId);
  }

  clearRoleChannels(guildId: string): void {
    this.db.prepare('DELETE FROM role_channels WHERE guild_id = ?').run(guildId);
  }

  getRoleCategoryId(guildId: string): string | null {
    const row = this.db
      .prepare('SELECT category_id FROM role_delivery_meta WHERE guild_id = ?')
      .get(guildId) as { category_id: string | null } | undefined;
    return row?.category_id ?? null;
  }

  saveRoleCategoryId(guildId: string, categoryId: string): void {
    this.db
      .prepare(
        `INSERT INTO role_delivery_meta (guild_id, category_id) VALUES (?, ?)
         ON CONFLICT(guild_id) DO UPDATE SET category_id = excluded.category_id`,
      )
      .run(guildId, categoryId);
  }

  clearRoleCategoryId(guildId: string): void {
    this.db.prepare('DELETE FROM role_delivery_meta WHERE guild_id = ?').run(guildId);
  }

  // ------------------------------------------------------------------
  // Временные объявления (подготовка, старт раунда) — удаляются после этапа
  // ------------------------------------------------------------------

  /** Запоминает сообщение этапа, чтобы удалить его, когда этап закончится. */
  saveRoundMessage(guildId: string, kind: RoundMessageKind, channelId: string, messageId: string): void {
    this.db
      .prepare(
        `INSERT INTO round_messages (guild_id, kind, channel_id, message_id, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(guild_id, kind) DO UPDATE SET
           channel_id = excluded.channel_id,
           message_id = excluded.message_id,
           created_at = excluded.created_at`,
      )
      .run(guildId, kind, channelId, messageId, Date.now());
  }

  getRoundMessage(guildId: string, kind: RoundMessageKind): RoundMessageRef | null {
    const row = this.db
      .prepare('SELECT channel_id, message_id FROM round_messages WHERE guild_id = ? AND kind = ?')
      .get(guildId, kind) as { channel_id: string; message_id: string } | undefined;
    return row ? { channelId: row.channel_id, messageId: row.message_id } : null;
  }

  deleteRoundMessage(guildId: string, kind: RoundMessageKind): void {
    this.db.prepare('DELETE FROM round_messages WHERE guild_id = ? AND kind = ?').run(guildId, kind);
  }

  clearRoundMessages(guildId: string): void {
    this.db.prepare('DELETE FROM round_messages WHERE guild_id = ?').run(guildId);
  }

  /** История раундов сервера (новые первыми). */
  listRounds(guildId: string, limit = 50): RoundRow[] {
    const rows = this.db
      .prepare(
        `SELECT id, session_id, round_number, maniac_id, sheriff_id, participants, started_at, duration_minutes,
                ended_at, duration_seconds, outcome, reason
         FROM rounds WHERE guild_id = ? ORDER BY id DESC LIMIT ?`,
      )
      .all(guildId, limit) as Array<{
      id: number;
      session_id: number;
      round_number: number;
      maniac_id: string;
      sheriff_id: string | null;
      participants: string;
      started_at: number;
      duration_minutes: number;
      ended_at: number | null;
      duration_seconds: number | null;
      outcome: string | null;
      reason: string | null;
    }>;
    return rows.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      roundNumber: row.round_number,
      maniacId: row.maniac_id,
      sheriffId: row.sheriff_id,
      participants: JSON.parse(row.participants) as Participant[],
      startedAt: row.started_at,
      durationMinutes: row.duration_minutes,
      endedAt: row.ended_at,
      durationSeconds: row.duration_seconds,
      outcome: row.outcome as RoundRow['outcome'],
      reason: row.reason as RoundRow['reason'],
    }));
  }

  getGuildTotals(guildId: string): GuildTotals {
    const rounds = this.db
      .prepare(
        `SELECT COUNT(*) AS c,
                SUM(CASE WHEN outcome = 'maniac' THEN 1 ELSE 0 END) AS m,
                SUM(CASE WHEN outcome = 'survivors' THEN 1 ELSE 0 END) AS s
         FROM rounds WHERE guild_id = ? AND outcome IN ('maniac', 'survivors')`,
      )
      .get(guildId) as { c: number; m: number | null; s: number | null };
    const players = this.db
      .prepare('SELECT COUNT(*) AS c FROM users WHERE guild_id = ?')
      .get(guildId) as { c: number };
    return {
      roundsFinished: rounds.c,
      maniacWins: rounds.m ?? 0,
      survivorsWins: rounds.s ?? 0,
      uniquePlayers: players.c,
    };
  }

  close(): void {
    this.db.close();
  }
}
