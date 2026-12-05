import type {
  InitialRosterAnnouncement,
  NoticeAnnouncement,
  Participant,
  PreparingAnnouncement,
  ResultAnnouncement,
  RoleAssignmentInfo,
  RoleDeliveryResult,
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

/** Публичные объявления и приватная выдача ролей (канал → резервное ЛС). */
export interface MessagingPort {
  announceInitialRoster(data: InitialRosterAnnouncement): Promise<void>;
  announceRosterUpdate(data: RosterUpdateAnnouncement): Promise<void>;
  announcePreparing(data: PreparingAnnouncement): Promise<void>;
  announceRoundActive(data: RoundActiveAnnouncement): Promise<void>;
  announceResult(data: ResultAnnouncement): Promise<void>;
  announceSessionReset(): Promise<void>;
  announceNotice(data: NoticeAnnouncement): Promise<void>;
  /**
   * Выдаёт роль игроку: приватный канал на сервере (виден только ему и боту),
   * при неудаче — резервное ЛС. ok=false только если не сработали оба способа.
   */
  deliverRole(userId: string, playerName: string, info: RoleAssignmentInfo): Promise<RoleDeliveryResult>;
  /** Сообщает об отмене раунда тем, кто уже успел получить роль (канал или ЛС). */
  deliverRoundCancellation(userId: string, playerName: string, info: RoleAssignmentInfo): Promise<void>;
  /** Удаляет приватные каналы ролей и их категорию. */
  cleanupRoleChannels(): Promise<void>;
  /** Удаляет объявление подготовки — этап подготовки закончился. */
  deletePreparingAnnouncement(): Promise<void>;
  /** Удаляет объявление «РАУНД №N НАЧАЛСЯ» — раунд закончился. */
  deleteRoundStartAnnouncement(): Promise<void>;
  /** Полная уборка: объявления подготовки и старта + приватные каналы ролей с категорией. */
  cleanupRoundArtifacts(): Promise<void>;
}
