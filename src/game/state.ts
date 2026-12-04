import { GameState, type Participant } from '../types.js';

/** Данные идущей подготовки (таймер до распределения ролей). */
export interface PrepData {
  roundNumber: number;
  /** Момент времени (мс), когда подготовка заканчивается. */
  deadline: number;
  /** Снимок настроек на момент старта раунда. */
  durationMinutes: number;
  sheriffEnabled: boolean;
}

/** Данные активного раунда (основной таймер уже идёт). */
export interface ActiveRoundData {
  /** ID строки в таблице rounds. */
  roundId: number;
  roundNumber: number;
  maniacId: string;
  maniacName: string;
  sheriffId: string | null;
  sheriffName: string | null;
  /** Состав на момент назначения ролей (для статистики победы выживших). */
  participants: Participant[];
  /** Старт основного таймера (после назначения ролей), мс. */
  startedAt: number;
  durationMinutes: number;
  deadline: number;
}

/**
 * Полное персистентное состояние игрового автомата сервера.
 * Сохраняется в SQLite после каждой мутации, чтобы перезапуск процесса
 * не терял историю маньяков, статистику и активные таймеры (дедлайны).
 */
export interface PersistedGameState {
  version: 1;
  state: GameState;
  voiceChannelId: string | null;
  sessionId: number | null;
  sessionStartedAt: number | null;
  roundNumber: number;
  /** Опубликовано ли первоначальное сообщение со составом. */
  rosterPublished: boolean;
  /** Последний опубликованный состав. */
  roster: Participant[];
  /** Discord ID всех, кто уже был маньяком в этой сессии. */
  maniacHistory: string[];
  sessionManiacWins: number;
  sessionSurvivorWins: number;
  /** Канал последней команды — запасной адрес для объявлений, если /game-channel не задан. */
  lastInteractionChannelId: string | null;
  prep: PrepData | null;
  active: ActiveRoundData | null;
}

export function freshGameState(): PersistedGameState {
  return {
    version: 1,
    state: GameState.IDLE,
    voiceChannelId: null,
    sessionId: null,
    sessionStartedAt: null,
    roundNumber: 0,
    rosterPublished: false,
    roster: [],
    maniacHistory: [],
    sessionManiacWins: 0,
    sessionSurvivorWins: 0,
    lastInteractionChannelId: null,
    prep: null,
    active: null,
  };
}

/** Сброс сессии с сохранением подключения и служебных полей (для /restart_game). */
export function resetSessionState(current: PersistedGameState, voiceConnected: boolean): PersistedGameState {
  return {
    ...freshGameState(),
    state: voiceConnected ? GameState.LOBBY : GameState.IDLE,
    voiceChannelId: current.voiceChannelId,
    lastInteractionChannelId: current.lastInteractionChannelId,
  };
}
