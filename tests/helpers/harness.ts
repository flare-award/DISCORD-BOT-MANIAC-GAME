import { GameDatabase } from '../../src/db/database.js';
import { GameManager } from '../../src/game/gameManager.js';
import type { MessagingPort, SoundPort, VoicePort } from '../../src/game/ports.js';
import { Logger } from '../../src/logger.js';
import type {
  InitialRosterAnnouncement,
  NoticeAnnouncement,
  Participant,
  PreparingAnnouncement,
  ResultAnnouncement,
  RoleAssignmentInfo,
  RoleDeliveryMethod,
  RoleDeliveryResult,
  RosterUpdateAnnouncement,
  RoundActiveAnnouncement,
  SoundName,
  SoundResult,
} from '../../src/types.js';
import type { RandomIntFn } from '../../src/utils/random.js';

export const GUILD_ID = 'guild-1';
export const VOICE_CHANNEL_ID = 'voice-1';

export function participant(id: string, name?: string): Participant {
  return { id, displayName: name ?? `Player${id}` };
}

/** Фейковый голос: список людей задаётся тестом; боты фильтруются как в реальном адаптере. */
export class FakeVoice implements VoicePort {
  humans: Participant[] = [];
  connected = false;
  channelId: string | null = null;
  joinCalls: string[] = [];
  failJoin = false;
  failList = false;

  get connectedChannelId(): string | null {
    return this.channelId;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async joinChannel(channelId: string): Promise<void> {
    this.joinCalls.push(channelId);
    if (this.failJoin) throw new Error('фейковая ошибка подключения');
    this.connected = true;
    this.channelId = channelId;
  }

  async humansInChannel(): Promise<Participant[]> {
    if (this.failList) throw new Error('фейковая ошибка получения состава');
    if (!this.channelId) throw new Error('Бот не подключён к голосовому каналу.');
    return this.humans.map((p) => ({ ...p }));
  }

  disconnect(): void {
    this.connected = false;
  }
}

export class FakeSounds implements SoundPort {
  plays: SoundName[] = [];
  failFor = new Set<SoundName>();

  async play(sound: SoundName): Promise<SoundResult> {
    this.plays.push(sound);
    if (this.failFor.has(sound)) return { ok: false, error: 'фейковая ошибка звука' };
    return { ok: true };
  }
}

export class FakeMessaging implements MessagingPort {
  initialRosters: InitialRosterAnnouncement[] = [];
  rosterUpdates: RosterUpdateAnnouncement[] = [];
  preparings: PreparingAnnouncement[] = [];
  roundActives: RoundActiveAnnouncement[] = [];
  results: ResultAnnouncement[] = [];
  resets = 0;
  notices: NoticeAnnouncement[] = [];
  /** Все выданные роли (канал или резервное ЛС). */
  roleDeliveries: Array<{ userId: string; playerName: string; info: RoleAssignmentInfo; via: RoleDeliveryMethod }> = [];
  cancellations: Array<{ userId: string; info: RoleAssignmentInfo }> = [];
  /** Не срабатывают оба способа — роль не доставлена. */
  failDeliveryFor = new Set<string>();
  /** Приватный канал не создаётся, но резервное ЛС работает. */
  failChannelFor = new Set<string>();
  cleanupCalls = 0;
  failAnnouncements = false;
  /** «Живые» объявления этапов: подготовка и старт раунда. */
  livePreparing: PreparingAnnouncement | null = null;
  liveRoundActive: RoundActiveAnnouncement | null = null;
  deletedPreparings = 0;
  deletedRoundActives = 0;
  /** Уборка бросает ошибку — игра не должна из-за этого ломаться. */
  failCleanup = false;

  private maybeFail(): void {
    if (this.failAnnouncements) throw new Error('фейковая ошибка канала объявлений');
  }

  async announceInitialRoster(data: InitialRosterAnnouncement): Promise<void> {
    this.maybeFail();
    this.initialRosters.push(data);
  }
  async announceRosterUpdate(data: RosterUpdateAnnouncement): Promise<void> {
    this.maybeFail();
    this.rosterUpdates.push(data);
  }
  async announcePreparing(data: PreparingAnnouncement): Promise<void> {
    this.maybeFail();
    this.preparings.push(data);
    this.livePreparing = data;
  }
  async announceRoundActive(data: RoundActiveAnnouncement): Promise<void> {
    this.maybeFail();
    this.roundActives.push(data);
    this.liveRoundActive = data;
  }
  async announceResult(data: ResultAnnouncement): Promise<void> {
    this.maybeFail();
    this.results.push(data);
  }
  async announceSessionReset(): Promise<void> {
    this.maybeFail();
    this.resets += 1;
  }
  async announceNotice(data: NoticeAnnouncement): Promise<void> {
    this.maybeFail();
    this.notices.push(data);
  }
  async deliverRole(userId: string, playerName: string, info: RoleAssignmentInfo): Promise<RoleDeliveryResult> {
    if (this.failDeliveryFor.has(userId)) {
      return { ok: false, via: null, error: 'фейковая ошибка: канал и ЛС недоступны' };
    }
    const via: RoleDeliveryMethod = this.failChannelFor.has(userId) ? 'dm' : 'private_channel';
    this.roleDeliveries.push({ userId, playerName, info, via });
    return {
      ok: true,
      via,
      channelId: via === 'private_channel' ? `role-channel-${userId}` : null,
    };
  }

  async deliverRoundCancellation(userId: string, _playerName: string, info: RoleAssignmentInfo): Promise<void> {
    this.cancellations.push({ userId, info });
  }

  async cleanupRoleChannels(): Promise<void> {
    if (this.failCleanup) throw new Error('фейковая ошибка уборки каналов');
    this.cleanupCalls += 1;
  }

  async deletePreparingAnnouncement(): Promise<void> {
    if (this.failCleanup) throw new Error('фейковая ошибка удаления сообщения');
    if (this.livePreparing) {
      this.livePreparing = null;
      this.deletedPreparings += 1;
    }
  }

  async deleteRoundStartAnnouncement(): Promise<void> {
    if (this.failCleanup) throw new Error('фейковая ошибка удаления сообщения');
    if (this.liveRoundActive) {
      this.liveRoundActive = null;
      this.deletedRoundActives += 1;
    }
  }

  async cleanupRoundArtifacts(): Promise<void> {
    await this.deletePreparingAnnouncement();
    await this.deleteRoundStartAnnouncement();
    await this.cleanupRoleChannels();
  }
}

export interface HarnessOptions {
  participants?: Participant[];
  preparationSeconds?: number;
  defaultRoundMinutes?: number;
  /** Детерминированный RNG: всегда первый доступный кандидат. */
  deterministic?: boolean;
  db?: GameDatabase;
}

export interface Harness {
  db: GameDatabase;
  manager: GameManager;
  voice: FakeVoice;
  sounds: FakeSounds;
  messaging: FakeMessaging;
  preparationSeconds: number;
  /** Подключиться и открыть лобби. */
  join(): Promise<void>;
  /** Запустить раунд и дождаться конца подготовки (роли розданы). */
  startAndPrepare(): Promise<void>;
  /** Прокрутить фейковые часы и дождаться всех операций. */
  advance(ms: number): Promise<void>;
  /** Сымитировать уход/приход пользователя в голосовом канале. */
  voiceEvent(userId: string, oldChannelId: string | null, newChannelId: string | null, isBotUser?: boolean): Promise<void>;
}

export function createHarness(options: HarnessOptions = {}): Harness {
  const db = options.db ?? new GameDatabase(':memory:');
  const voice = new FakeVoice();
  const sounds = new FakeSounds();
  const messaging = new FakeMessaging();
  const logger = new Logger({ level: 'silent', dir: null });
  const preparationSeconds = options.preparationSeconds ?? 60;
  const rng: RandomIntFn | undefined = options.deterministic ? () => 0 : undefined;

  voice.humans = options.participants ?? [participant('1'), participant('2'), participant('3'), participant('4')];

  const manager = new GameManager({
    guildId: GUILD_ID,
    guildName: 'Test Guild',
    db,
    voice,
    sounds,
    messaging,
    logger,
    preparationSeconds,
    defaultRoundMinutes: options.defaultRoundMinutes ?? 12,
    rng,
  });

  const advance = async (ms: number) => {
    const { vi } = await import('vitest');
    await vi.advanceTimersByTimeAsync(ms);
    await manager.whenIdle();
  };

  return {
    db,
    manager,
    voice,
    sounds,
    messaging,
    preparationSeconds,
    async join() {
      const result = await manager.joinSession(VOICE_CHANNEL_ID, 'Игровой канал');
      if (!result?.ok) throw new Error(`join не удался: ${result?.message}`);
    },
    async startAndPrepare() {
      const result = await manager.startRound();
      if (!result?.ok) throw new Error(`start не удался: ${result?.message}`);
      await advance(preparationSeconds * 1000);
    },
    advance,
    async voiceEvent(userId, oldChannelId, newChannelId, isBotUser = false) {
      manager.handleVoiceStateChange({ userId, oldChannelId, newChannelId, isBotUser });
      await manager.whenIdle();
    },
  };
}
