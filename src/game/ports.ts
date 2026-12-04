import type {
  InitialRosterAnnouncement,
  NoticeAnnouncement,
  Participant,
  PreparingAnnouncement,
  ResultAnnouncement,
  RoleDmInfo,
  RosterUpdateAnnouncement,
  RoundActiveAnnouncement,
  SoundName,
  SoundResult,
} from '../types.js';

/**
 * Порты игрового ядра. Discord-адаптеры реализуют эти интерфейсы,
 * а в тестах используются фейки — ядро полностью изолировано от discord.js.
 */

/** Голосовое подключение и состав канала. */
export interface VoicePort {
  /** ID канала, к которому подключён (или должен быть подключён) бот. */
  readonly connectedChannelId: string | null;
  /** Подключено ли голосовое соединение прямо сейчас. */
  isConnected(): boolean;
  /** Подключиться к каналу. Бросает ошибку с понятным текстом при неудаче. */
  joinChannel(channelId: string): Promise<void>;
  /** Актуальный список РЕАЛЬНЫХ пользователей в канале (боты исключены). */
  humansInChannel(): Promise<Participant[]>;
}

/** Воспроизведение звуков в голосовом канале. */
export interface SoundPort {
  /**
   * Запускает звук. Резолвится, когда воспроизведение началось (или не удалось).
   * Ошибка звука никогда не ломает игровое состояние — ядро лишь уведомляет админов.
   */
  play(sound: SoundName): Promise<SoundResult>;
}

/** Публичные объявления и личные сообщения с ролями. */
export interface MessagingPort {
  announceInitialRoster(data: InitialRosterAnnouncement): Promise<void>;
  announceRosterUpdate(data: RosterUpdateAnnouncement): Promise<void>;
  announcePreparing(data: PreparingAnnouncement): Promise<void>;
  announceRoundActive(data: RoundActiveAnnouncement): Promise<void>;
  announceResult(data: ResultAnnouncement): Promise<void>;
  announceSessionReset(): Promise<void>;
  announceNotice(data: NoticeAnnouncement): Promise<void>;
  /** ЛС с ролью. false = доставить не удалось (закрытые ЛС и т.п.). */
  sendRoleDM(userId: string, info: RoleDmInfo): Promise<boolean>;
  /** ЛС об отмене раунда тем, кто уже успел получить роль. */
  sendRoundCancelledDM(userId: string, info: RoleDmInfo): Promise<void>;
}
