/** Общие типы проекта. Игровое ядро (game/) не зависит от discord.js. */

/** Состояния игрового автомата. */
export enum GameState {
  /** Игра не запущена, бот не подключён. */
  IDLE = 'IDLE',
  /** Бот в голосовом канале, ожидает /start_game. */
  LOBBY = 'LOBBY',
  /** Идёт минутная подготовка перед распределением ролей. */
  PREPARING = 'PREPARING',
  /** Роли назначены, идёт основной таймер раунда. */
  ROUND_ACTIVE = 'ROUND_ACTIVE',
  /** Раунд завершён, ожидание следующего /start_game. */
  ROUND_FINISHED = 'ROUND_FINISHED',
}

/** Игровые роли. */
export type Role = 'maniac' | 'sheriff';

/** Исход раунда. */
export type RoundOutcome = 'maniac' | 'survivors';

/** Причина завершения раунда. */
export type RoundEndReason = 'admin' | 'timeout' | 'maniac_left' | 'restart';

/** Звуковые события. */
export type SoundName = 'game_start' | 'maniac_win' | 'survivors_win';

/** Реальный участник голосового канала (боты отфильтрованы заранее). */
export interface Participant {
  id: string;
  displayName: string;
}

/** Настройки сервера, сохраняемые в БД. */
export interface GuildSettings {
  announcementChannelId: string | null;
  roundMinutes: number;
  sheriffEnabled: boolean;
}

/** Результат воспроизведения звука. */
export type SoundResult = { ok: true } | { ok: false; error: string };

/** Результат управляющей команды. null из публичных методов = менеджер занят другой операцией. */
export interface CommandResult {
  ok: boolean;
  message: string;
}

/** Данные раунда для сообщения с ролью. */
export interface RoleAssignmentInfo {
  roundNumber: number;
  durationMinutes: number;
  guildName: string;
  role: Role;
}

/** Способ доставки роли. */
export type RoleDeliveryMethod = 'private_channel' | 'dm';

/**
 * Результат выдачи роли: сначала приватный канал на сервере,
 * при неудаче — резервное ЛС. ok=false только если не сработали оба способа.
 */
export interface RoleDeliveryResult {
  ok: boolean;
  via: RoleDeliveryMethod | null;
  /** ID приватного канала, если роль выдана в канал. */
  channelId?: string | null;
  /** Причина неудачи (для логов, публично не раскрывается). */
  error?: string;
}

/** ---- Полезные нагрузки публичных объявлений (строятся ядром, рендерятся в Embeds). ---- */

export interface InitialRosterAnnouncement {
  guildName: string;
  voiceChannelName: string | null;
  participants: Participant[];
  startedAt: number;
  roundMinutes: number;
  sheriffEnabled: boolean;
}

export interface RosterUpdateAnnouncement {
  participants: Participant[];
  joined: Participant[];
  left: Participant[];
  roundNumber: number;
}

export interface PreparingAnnouncement {
  roundNumber: number;
  durationMinutes: number;
  preparationSeconds: number;
  sheriffEnabled: boolean;
  participantsCount: number;
  deadline: number;
}

export interface RoundActiveAnnouncement {
  roundNumber: number;
  durationMinutes: number;
  deadline: number;
  sheriffAssigned: boolean;
  participantsCount: number;
}

export interface ResultAnnouncement {
  outcome: RoundOutcome;
  reason: RoundEndReason;
  maniacId: string;
  maniacName: string;
  sheriffId: string | null;
  sheriffName: string | null;
  roundNumber: number;
  durationMs: number;
  endedAt: number;
}

export type NoticeKind = 'info' | 'warn' | 'error';

export interface NoticeAnnouncement {
  kind: NoticeKind;
  title: string;
  description: string;
}

/** Снимок состояния для /game-status (роли намеренно не раскрываются). */
export interface StatusSnapshot {
  state: GameState;
  voiceChannelId: string | null;
  voiceConnected: boolean;
  roundNumber: number;
  participantsCount: number | null;
  settings: GuildSettings;
  sessionManiacWins: number;
  sessionSurvivorWins: number;
  maniacHistoryCount: number;
  sessionStartedAt: number | null;
  prepDeadline: number | null;
  roundDeadline: number | null;
  roundDurationMinutes: number | null;
}
