/**
 * Константы игры «Маньяк».
 * Значения по умолчанию можно переопределить через .env (см. config.ts).
 */

/** Discord User ID главного администратора по умолчанию (maronnix). */
export const DEFAULT_MAIN_ADMIN_ID = '828128444512206909';

/** Название роли, дающей право управления ботом. */
export const DEFAULT_MANIAC_ROLE_NAME = 'Maniac-game';

/** Продолжительность раунда по умолчанию, минуты. */
export const DEFAULT_ROUND_MINUTES = 12;

/** Границы команды /game-time. */
export const MIN_ROUND_MINUTES = 1;
export const MAX_ROUND_MINUTES = 180;

/** Длительность подготовки перед распределением ролей, секунды. */
export const DEFAULT_PREPARATION_SECONDS = 60;

/** Минимальное число участников. */
export const MIN_PLAYERS_WITHOUT_SHERIFF = 2;
export const MIN_PLAYERS_WITH_SHERIFF = 3;

/** Задержка debounce для обновления состава (мс), чтобы не спамить при массовых перемещениях. */
export const ROSTER_UPDATE_DEBOUNCE_MS = 1_500;

/** Максимум участников, перечисляемых в Embed со составом (остальные — свёрнуто). */
export const ROSTER_DISPLAY_LIMIT = 60;

/** Цветовая палитра Embeds. */
export const COLORS = {
  /** Публичное объявление старта игры. */
  gameStart: 0x5865f2,
  /** Обновление состава. */
  rosterUpdate: 0x1abc9c,
  /** Подготовка к раунду. */
  preparing: 0xfee75c,
  /** Раунд начался. */
  roundActive: 0xeb459e,
  /** Победа маньяка (публично). */
  maniacWin: 0xc0392b,
  /** Победа выживших (публично). */
  survivorsWin: 0x2ecc71,
  /** ЛС маньяку — тёмный бордовый. */
  maniacRole: 0x5c0a14,
  /** ЛС шерифу — тёмный стальной с золотым акцентом. */
  sheriffRole: 0x1f3a5f,
  /** Нейтральные уведомления. */
  info: 0x5865f2,
  /** Предупреждения. */
  warn: 0xf1c40f,
  /** Ошибки. */
  error: 0xe74c3c,
  /** Успешный ответ команды. */
  success: 0x57f287,
  /** Сброс сессии. */
  reset: 0x95a5a6,
  /** Статус. */
  status: 0x2b2d31,
} as const;

/** Имена звуковых файлов (без расширения) в assets/sounds/. */
export const SOUND_FILES = {
  game_start: 'game_start',
  maniac_win: 'maniac_win',
  survivors_win: 'survivors_win',
} as const;

/** Поддерживаемые расширения аудио (в порядке приоритета). */
export const SOUND_EXTENSIONS = ['.mp3', '.ogg', '.wav', '.opus', '.m4a', '.flac', '.aac'] as const;
