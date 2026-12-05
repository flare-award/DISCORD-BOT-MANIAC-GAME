import {
  MIN_PLAYERS_WITH_SHERIFF,
  MIN_PLAYERS_WITHOUT_SHERIFF,
  MAX_ROUND_MINUTES,
  MIN_ROUND_MINUTES,
  ROSTER_UPDATE_DEBOUNCE_MS,
} from '../constants.js';
import type { GameDatabase } from '../db/database.js';
import type { Logger } from '../logger.js';
import {
  GameState,
  type CommandResult,
  type GuildSettings,
  type NoticeKind,
  type Participant,
  type Role,
  type RoleDeliveryResult,
  type RoundEndReason,
  type RoundOutcome,
  type SoundName,
  type StatusSnapshot,
} from '../types.js';
import { formatDuration, minutesWord, playersWord, secondsWord } from '../utils/time.js';
import type { RandomIntFn } from '../utils/random.js';
import type { MessagingPort, SoundPort, VoicePort } from './ports.js';
import { SafeTimer } from './safeTimer.js';
import { eligibleManiacs, pickManiac, pickSheriff } from './selection.js';
import { freshGameState, resetSessionState, type PersistedGameState } from './state.js';

export interface GameManagerDeps {
  guildId: string;
  guildName: string;
  db: GameDatabase;
  voice: VoicePort;
  sounds: SoundPort;
  messaging: MessagingPort;
  logger: Logger;
  preparationSeconds: number;
  defaultRoundMinutes: number;
  /** Инжектируемые часы (по умолчанию Date.now) — удобно для тестов. */
  now?: () => number;
  /** Инжектируемый RNG (по умолчанию криптостойкий) — удобно для тестов. */
  rng?: RandomIntFn;
}

/** Событие изменения голосового состояния пользователя (или самого бота). */
export interface VoiceChangeEvent {
  userId: string;
  oldChannelId: string | null;
  newChannelId: string | null;
  isBotUser: boolean;
}

const ok = (message: string): CommandResult => ({ ok: true, message });
const fail = (message: string): CommandResult => ({ ok: false, message });

/**
 * Игровой автомат одного сервера.
 *
 * Надёжность:
 *  - ВСЕ операции (команды, таймеры, голосовые события) выполняются строго
 *    последовательно через внутреннюю очередь — гонок состояний нет;
 *  - команды пользователя используют tryEnqueue: если операция уже идёт,
 *    команда отклоняется с понятным сообщением (защита от двойных кликов);
 *  - каждый таймер однозарядный и отменяемый; перед действием callback
 *    заново проверяет состояние (идемпотентность);
 *  - состояние персистентно в SQLite после каждой мутации: перезапуск
 *    процесса восстанавливает сессию, историю маньяков и дедлайны таймеров.
 */
export class GameManager {
  private readonly deps: GameManagerDeps;
  private readonly logger: Logger;
  private state: PersistedGameState;

  private readonly prepTimer = new SafeTimer();
  private readonly roundTimer = new SafeTimer();
  private readonly rosterTimer = new SafeTimer();

  private tail: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private disposed = false;

  constructor(deps: GameManagerDeps) {
    this.deps = deps;
    this.logger = deps.logger;
    this.state = deps.db.loadGameState(deps.guildId) ?? freshGameState();
  }

  // ------------------------------------------------------------------
  // Очередь операций
  // ------------------------------------------------------------------

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    this.pending += 1;
    const task = this.tail.then(async () => {
      try {
        return await fn();
      } finally {
        this.pending -= 1;
      }
    });
    // Ошибка одной операции не должна ломать очередь.
    this.tail = task.catch(() => undefined);
    return task;
  }

  private tryEnqueue<T>(fn: () => Promise<T>): Promise<T> | null {
    if (this.pending > 0) return null;
    return this.enqueue(fn);
  }

  get isBusy(): boolean {
    return this.pending > 0;
  }

  /** Ожидание завершения всех поставленных операций (для тестов и shutdown). */
  whenIdle(): Promise<void> {
    return this.tail.then(() => undefined);
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private persist(): void {
    this.deps.db.saveGameState(this.deps.guildId, this.state);
  }

  private get settings(): GuildSettings {
    const stored = this.deps.db.getSettings(this.deps.guildId);
    return (
      stored ?? {
        announcementChannelId: null,
        roundMinutes: this.deps.defaultRoundMinutes,
        sheriffEnabled: false,
      }
    );
  }

  /** Куда слать объявления: выбранный канал → канал последней команды. */
  getAnnouncementTarget(): string | null {
    return this.settings.announcementChannelId ?? this.state.lastInteractionChannelId;
  }

  /** Голосовой канал текущей сессии (для адаптеров). */
  get voiceChannelId(): string | null {
    return this.state.voiceChannelId;
  }

  /** Запоминает канал команды (запасной адрес объявлений). Синхронно, без очереди. */
  noteCommandChannel(channelId: string | null): void {
    if (channelId && this.state.lastInteractionChannelId !== channelId) {
      this.state.lastInteractionChannelId = channelId;
      this.persist();
    }
  }

  // ------------------------------------------------------------------
  // Вспомогательные уведомления (ошибка Discord не ломает игру)
  // ------------------------------------------------------------------

  private async notify(kind: NoticeKind, title: string, description: string): Promise<boolean> {
    try {
      await this.deps.messaging.announceNotice({ kind, title, description });
      return true;
    } catch (error) {
      this.logger.error(`Не удалось отправить уведомление «${title}»`, error);
      return false;
    }
  }

  private async safeSend(label: string, fn: () => Promise<void>): Promise<boolean> {
    try {
      await fn();
      return true;
    } catch (error) {
      this.logger.error(`Не удалось отправить: ${label}`, error);
      return false;
    }
  }

  private async reportSoundProblem(sound: SoundName, error: string): Promise<void> {
    this.logger.error(`Ошибка воспроизведения звука «${sound}»: ${error}`);
    await this.notify(
      'warn',
      '🔇 Проблема со звуком',
      `Не удалось воспроизвести \`${sound}.mp3\`: ${error}\n\n` +
        'Проверьте папку `assets/sounds/` (см. README в ней). Игра продолжается без этого звука.',
    );
  }

  private async playSound(sound: SoundName): Promise<void> {
    try {
      const result = await this.deps.sounds.play(sound);
      if (!result.ok) await this.reportSoundProblem(sound, result.error);
    } catch (error) {
      await this.reportSoundProblem(sound, error instanceof Error ? error.message : String(error));
    }
  }

  // ------------------------------------------------------------------
  // /game — подключение и ожидание старта
  // ------------------------------------------------------------------

  joinSession(channelId: string, channelName: string | null): Promise<CommandResult> | null {
    return this.tryEnqueue(async () => {
      const s = this.state;
      const roundRunning = s.state === GameState.PREPARING || s.state === GameState.ROUND_ACTIVE;

      if (roundRunning) {
        if (this.deps.voice.isConnected()) {
          return fail(
            `Игровая сессия уже активна (${this.describeState()}). Повторный \`/game\` не сбрасывает состояние.\n` +
              'Дождитесь завершения раунда или используйте `/restart_game` для полного сброса.',
          );
        }
        // Бот потерял голос во время раунда — /game чинит подключение, не трогая игру.
        const target = s.voiceChannelId ?? channelId;
        try {
          await this.deps.voice.joinChannel(target);
          this.persist();
          return ok(`Голосовое соединение восстановлено. ${this.describeState()} — игра продолжается.`);
        } catch (error) {
          return fail(this.voiceErrorMessage(error));
        }
      }

      // IDLE / LOBBY / ROUND_FINISHED — подключаемся (или переподключаемся) к каналу вызвавшего.
      try {
        await this.deps.voice.joinChannel(channelId);
      } catch (error) {
        return fail(this.voiceErrorMessage(error));
      }
      s.voiceChannelId = channelId;
      if (s.state === GameState.IDLE) s.state = GameState.LOBBY;
      this.persist();

      if (s.rosterPublished) this.scheduleRosterCheck();

      const settings = this.settings;
      const hint =
        s.state === GameState.ROUND_FINISHED
          ? 'Предыдущие раунды сохранены. `/start_game` запустит следующий раунд.'
          : 'Бот в голосовом канале и ждёт. Запустите раунд командой `/start_game`.';
      return ok(
        `Подключён к каналу **${channelName ?? channelId}**.\n${hint}\n` +
          `Текущие настройки: раунд ${settings.roundMinutes} ${minutesWord(settings.roundMinutes)}, ` +
          `шериф ${settings.sheriffEnabled ? 'включён ⭐' : 'выключен'}.`,
      );
    });
  }

  private voiceErrorMessage(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error);
    this.logger.error('Ошибка голосового подключения', error);
    return `Не удалось подключиться к голосовому каналу: ${text}`;
  }

  // ------------------------------------------------------------------
  // /start_game — первый и каждый следующий раунд
  // ------------------------------------------------------------------

  startRound(): Promise<CommandResult> | null {
    return this.tryEnqueue(async () => {
      const s = this.state;

      if (s.state === GameState.IDLE || !this.deps.voice.isConnected()) {
        return fail('Бот не подключён к голосовому каналу. Сначала используйте `/game`, находясь в голосовом канале.');
      }
      if (s.state === GameState.PREPARING) {
        return fail(`Подготовка к раунду №${s.prep?.roundNumber ?? s.roundNumber} уже идёт. Дождитесь распределения ролей.`);
      }
      if (s.state === GameState.ROUND_ACTIVE) {
        return fail(
          `Раунд №${s.active?.roundNumber ?? s.roundNumber} уже активен. ` +
            'Завершите его командой `/game-maniac-win` или `/game-survivors-win` (либо дождитесь таймера).',
        );
      }

      // LOBBY / ROUND_FINISHED — проверяем состав ДО начала подготовки.
      let humans: Participant[];
      try {
        humans = await this.deps.voice.humansInChannel();
      } catch (error) {
        return fail(`Не удалось получить состав голосового канала: ${error instanceof Error ? error.message : String(error)}`);
      }

      const settings = this.settings;
      const minPlayers = settings.sheriffEnabled ? MIN_PLAYERS_WITH_SHERIFF : MIN_PLAYERS_WITHOUT_SHERIFF;
      if (humans.length < minPlayers) {
        return fail(
          `Недостаточно участников: сейчас ${humans.length} ${playersWord(humans.length)}, ` +
            `нужно минимум **${minPlayers}** ${playersWord(minPlayers)}` +
            (settings.sheriffEnabled ? ' (режим шерифа включён)' : '') +
            '. Боты не учитываются. Пригласите игроков в голосовой канал и повторите `/start_game`.',
        );
      }

      const candidates = eligibleManiacs(humans, s.maniacHistory);
      if (candidates.length === 0) {
        return fail(
          'Все текущие участники уже были маньяками в этой сессии — новых кандидатов нет.\n' +
            'Используйте `/restart_game`, чтобы начать сессию заново (история маньяков обнулится).',
        );
      }

      // ---- Переход в PREPARING ----
      const now = this.now();
      const preparationMs = this.deps.preparationSeconds * 1000;
      const roundNumber = s.roundNumber + 1;
      s.roundNumber = roundNumber;
      s.prep = {
        roundNumber,
        deadline: now + preparationMs,
        durationMinutes: settings.roundMinutes,
        sheriffEnabled: settings.sheriffEnabled,
      };
      s.state = GameState.PREPARING;
      this.persist();

      // ---- Первая игра сессии: публикуем состав и время начала ----
      let announcementWarning = '';
      if (!s.rosterPublished) {
        s.sessionStartedAt = now;
        s.sessionId = this.deps.db.createSession(this.deps.guildId, now);
        s.roster = humans;
        s.rosterPublished = true;
        this.persist();
        const published = await this.safeSend('первоначальный состав', () =>
          this.deps.messaging.announceInitialRoster({
            guildName: this.deps.guildName,
            voiceChannelName: null,
            participants: humans,
            startedAt: now,
            roundMinutes: settings.roundMinutes,
            sheriffEnabled: settings.sheriffEnabled,
          }),
        );
        if (!published) {
          announcementWarning =
            '\n⚠️ Не удалось отправить объявление в текстовый канал — проверьте `/game-channel` и права бота.';
        }
      }

      // ---- Звук начала игры (ошибка не ломает игру) ----
      await this.playSound('game_start');

      await this.safeSend('объявление подготовки', () =>
        this.deps.messaging.announcePreparing({
          roundNumber,
          durationMinutes: settings.roundMinutes,
          preparationSeconds: this.deps.preparationSeconds,
          sheriffEnabled: settings.sheriffEnabled,
          participantsCount: humans.length,
          deadline: s.prep!.deadline,
        }),
      );

      // ---- Таймер подготовки ----
      this.prepTimer.schedule(preparationMs, () => {
        void this.enqueue(() => this.assignRoles()).catch((error) =>
          this.logger.error('Ошибка распределения ролей по таймеру', error),
        );
      });

      return ok(
        `Раунд №${roundNumber}: подготовка ${this.deps.preparationSeconds} ${secondsWord(this.deps.preparationSeconds)} пошла. ` +
          `Затем роли будут выданы в приватные каналы (резерв — ЛС), и начнётся основной таймер на ${settings.roundMinutes} ${minutesWord(settings.roundMinutes)}.` +
          announcementWarning,
      );
    });
  }

  /** Конец подготовки: свежий состав → выбор ролей → приватные каналы → основной таймер. */
  private async assignRoles(): Promise<void> {
    const s = this.state;
    if (s.state !== GameState.PREPARING || !s.prep) return; // устаревшее срабатывание
    const prep = s.prep;

    // Подготовка закончилась — её объявление больше не нужно в канале.
    await this.safeSend('удаление объявления подготовки', () =>
      this.deps.messaging.deletePreparingAnnouncement(),
    );

    let humans: Participant[];
    try {
      humans = await this.deps.voice.humansInChannel();
    } catch (error) {
      await this.abortPreparation(
        `Не удалось получить актуальный состав голосового канала: ${error instanceof Error ? error.message : String(error)}. ` +
          'Проверьте подключение `/game` и повторите `/start_game`.',
      );
      return;
    }

    const minPlayers = prep.sheriffEnabled ? MIN_PLAYERS_WITH_SHERIFF : MIN_PLAYERS_WITHOUT_SHERIFF;
    if (humans.length < minPlayers) {
      await this.abortPreparation(
        `После подготовки в канале осталось ${humans.length} ${playersWord(humans.length)}, ` +
          `а нужно минимум ${minPlayers}. Раунд отменён — соберите игроков и повторите \`/start_game\`.`,
      );
      return;
    }

    const maniac = pickManiac(humans, s.maniacHistory, this.deps.rng);
    if (!maniac) {
      await this.abortPreparation(
        'Все доступные участники уже были маньяками в этой сессии — выбирать больше некого.\n' +
          'Используйте `/restart_game`, чтобы сбросить историю маньяков и начать заново.',
      );
      return;
    }

    let sheriff: Participant | null = null;
    if (prep.sheriffEnabled) {
      sheriff = pickSheriff(humans, maniac.id, this.deps.rng);
      if (!sheriff) {
        await this.abortPreparation(
          'Недостаточно участников для режима шерифа: кроме маньяка в канале никого не осталось. Раунд отменён.',
        );
        return;
      }
    }

    // ---- Выдача ролей: приватный канал на сервере → резервное ЛС.
    //      Основной таймер НЕ стартует, пока роли не доставлены всем. ----
    const roleInfo = {
      roundNumber: prep.roundNumber,
      durationMinutes: prep.durationMinutes,
      guildName: this.deps.guildName,
    };

    const maniacDelivery = await this.deliverRole(maniac, 'maniac', roleInfo);
    if (!maniacDelivery.ok) {
      await this.abortPreparation(this.deliveryFailureText());
      return;
    }

    if (sheriff) {
      const sheriffDelivery = await this.deliverRole(sheriff, 'sheriff', roleInfo);
      if (!sheriffDelivery.ok) {
        // Маньяк уже получил роль — сообщаем ему об отмене, чтобы не было путаницы.
        await this.safeSend('сообщение об отмене раунда', () =>
          this.deps.messaging.deliverRoundCancellation(maniac.id, maniac.displayName, { ...roleInfo, role: 'maniac' }),
        );
        await this.abortPreparation(this.deliveryFailureText());
        return;
      }
    }

    // ---- Роли назначены: фиксируем раунд и запускаем ОСНОВНОЙ таймер ----
    const startedAt = this.now();
    const deadline = startedAt + prep.durationMinutes * 60_000;

    // Страховка: сессия должна существовать (могла быть потеряна в повреждённом снимке).
    if (s.sessionId === null) {
      s.sessionId = this.deps.db.createSession(this.deps.guildId, s.sessionStartedAt ?? startedAt);
      s.sessionStartedAt = s.sessionStartedAt ?? startedAt;
    }

    s.maniacHistory.push(maniac.id);
    const roundId = this.deps.db.createRound({
      guildId: this.deps.guildId,
      sessionId: s.sessionId!,
      roundNumber: prep.roundNumber,
      maniacId: maniac.id,
      sheriffId: sheriff?.id ?? null,
      participants: humans,
      startedAt,
      durationMinutes: prep.durationMinutes,
    });
    this.deps.db.recordRoundStart(this.deps.guildId, humans, maniac.id, sheriff?.id ?? null, startedAt);

    s.active = {
      roundId,
      roundNumber: prep.roundNumber,
      maniacId: maniac.id,
      maniacName: maniac.displayName,
      sheriffId: sheriff?.id ?? null,
      sheriffName: sheriff?.displayName ?? null,
      participants: humans,
      startedAt,
      durationMinutes: prep.durationMinutes,
      deadline,
    };
    s.prep = null;
    s.state = GameState.ROUND_ACTIVE;
    this.persist();

    this.roundTimer.schedule(prep.durationMinutes * 60_000, () => {
      void this.enqueue(() => this.finishRoundInternal('survivors', 'timeout').then(() => undefined)).catch((error) =>
        this.logger.error('Ошибка автозавершения раунда по таймеру', error),
      );
    });

    await this.safeSend('объявление начала раунда', () =>
      this.deps.messaging.announceRoundActive({
        roundNumber: prep.roundNumber,
        durationMinutes: prep.durationMinutes,
        deadline,
        sheriffAssigned: sheriff !== null,
        participantsCount: humans.length,
      }),
    );

    this.logger.info(
      `Раунд №${prep.roundNumber} начался: маньяк=${maniac.id}` +
        (sheriff ? `, шериф=${sheriff.id}` : '') +
        `, таймер до ${new Date(deadline).toISOString()}`,
    );
  }

  private async deliverRole(
    participant: Participant,
    role: Role,
    info: { roundNumber: number; durationMinutes: number; guildName: string },
  ): Promise<RoleDeliveryResult> {
    try {
      const result = await this.deps.messaging.deliverRole(participant.id, participant.displayName, { ...info, role });
      if (result.ok) {
        this.logger.info(
          `Роль «${role}» выдана игроку ${participant.id} ` +
            `(${result.via === 'private_channel' ? `приватный канал ${result.channelId}` : 'резервное ЛС'})`,
        );
      } else {
        this.logger.warn(`Роль «${role}» не доставлена игроку ${participant.id}: ${result.error ?? 'причина неизвестна'}`);
      }
      return result;
    } catch (error) {
      this.logger.error(`Ошибка выдачи роли «${role}» игроку ${participant.id}`, error);
      return { ok: false, via: null, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private deliveryFailureText(): string {
    return (
      '📵 Не удалось выдать роли — раунд отменён, основной таймер не запускался.\n' +
      'Бот пытался создать **приватный канал роли** и отправить **резервное ЛС**, но оба способа не сработали.\n\n' +
      'Что проверить:\n' +
      '• права бота **Manage Channels** и **Manage Roles** — нужны для приватных каналов;\n' +
      '• либо участникам разрешить ЛС от участников сервера (Настройки → Конфиденциальность).\n\n' +
      'После исправления повторите `/start_game`. ' +
      'Кому именно не доставлена роль — смотрите в логах бота (публично роли не раскрываются).'
    );
  }

  /** Отмена подготовки: номер раунда возвращается назад, история маньяков не пополняется. */
  private async abortPreparation(reason: string): Promise<void> {
    const s = this.state;
    this.prepTimer.cancel();
    s.prep = null;
    s.roundNumber = Math.max(0, s.roundNumber - 1);
    s.state = s.roundNumber > 0 ? GameState.ROUND_FINISHED : GameState.LOBBY;
    this.persist();
    this.logger.warn(`Подготовка отменена: ${reason}`);
    await this.notify('error', '⛔ Раунд не начался', reason);
    // Убираем следы несостоявшегося раунда: объявление подготовки и каналы ролей.
    await this.cleanupRoundArtifacts('отмена подготовки');
  }

  /**
   * Уборка следов этапа: объявления подготовки/старта и приватные каналы ролей.
   * Ошибки уборки никогда не ломают игру — только пишутся в лог.
   */
  private async cleanupRoundArtifacts(label: string): Promise<void> {
    try {
      await this.deps.messaging.cleanupRoundArtifacts();
    } catch (error) {
      this.logger.error(`Не удалось выполнить уборку после этапа (${label})`, error);
    }
  }

  // ------------------------------------------------------------------
  // Завершение раунда (ручное и автоматическое)
  // ------------------------------------------------------------------

  declareWin(outcome: RoundOutcome): Promise<CommandResult> | null {
    return this.tryEnqueue(async () => {
      const s = this.state;
      if (s.state === GameState.PREPARING) {
        return fail('Раунд ещё в стадии подготовки — роли не назначены. Дождитесь начала раунда или используйте `/restart_game`.');
      }
      if (s.state !== GameState.ROUND_ACTIVE || !s.active) {
        return fail(
          'Сейчас нет активного раунда — объявлять победу не нужно. ' +
            (s.state === GameState.ROUND_FINISHED
              ? 'Предыдущий раунд уже завершён и засчитан. Запустите следующий командой `/start_game`.'
              : 'Запустите раунд командой `/start_game`.'),
        );
      }
      return this.finishRoundInternal(outcome, 'admin');
    });
  }

  /**
   * Единая точка завершения раунда. Таймер гарантированно останавливается первым делом;
   * повторный вызов невозможен: состояние сразу уходит из ROUND_ACTIVE.
   */
  private async finishRoundInternal(outcome: RoundOutcome, reason: RoundEndReason): Promise<CommandResult> {
    const s = this.state;
    if (s.state !== GameState.ROUND_ACTIVE || !s.active) {
      return fail('Активный раунд не найден — возможно, он уже завершён.');
    }
    const active = s.active;

    // 1. Таймер стоп — гарантированно, до любых других действий.
    this.roundTimer.cancel();

    // 2. Фактическая длительность и запись в БД.
    const endedAt = this.now();
    const durationMs = Math.max(0, endedAt - active.startedAt);
    this.deps.db.finishRound(active.roundId, outcome, reason, endedAt, Math.round(durationMs / 1000));

    // 3. Статистика.
    if (outcome === 'maniac') {
      this.deps.db.recordManiacWin(this.deps.guildId, active.maniacId, endedAt);
      s.sessionManiacWins += 1;
    } else {
      const survivors = active.participants.filter((p) => p.id !== active.maniacId).map((p) => p.id);
      this.deps.db.recordSurvivorWins(this.deps.guildId, survivors, endedAt);
      s.sessionSurvivorWins += 1;
    }
    if (s.sessionId !== null) {
      this.deps.db.updateSessionCounters(s.sessionId, s.roundNumber, s.sessionManiacWins, s.sessionSurvivorWins);
    }

    // 4. Состояние завершено ДО публичного объявления — повторная команда победы уже не пройдёт.
    s.active = null;
    s.state = GameState.ROUND_FINISHED;
    this.persist();

    // 5. Публичное объявление результата.
    await this.safeSend('результат раунда', () =>
      this.deps.messaging.announceResult({
        outcome,
        reason,
        maniacId: active.maniacId,
        maniacName: active.maniacName,
        sheriffId: active.sheriffId,
        sheriffName: active.sheriffName,
        roundNumber: active.roundNumber,
        durationMs,
        endedAt,
      }),
    );

    // 6. Звук победы (ошибка не ломает состояние).
    await this.playSound(outcome === 'maniac' ? 'maniac_win' : 'survivors_win');

    // 7. Раунд закончился — убираем объявление старта, приватные каналы ролей и категорию.
    //    Объявление результата остаётся в канале как история игры.
    await this.cleanupRoundArtifacts(`раунд №${active.roundNumber} завершён`);

    this.logger.info(
      `Раунд №${active.roundNumber} завершён: ${outcome === 'maniac' ? 'победа маньяка' : 'победа выживших'} ` +
        `(${reason}), длительность ${formatDuration(durationMs)}`,
    );

    if (this.state.rosterPublished) this.scheduleRosterCheck();

    return ok(
      `Раунд №${active.roundNumber} завершён — ${outcome === 'maniac' ? '🔪 победа маньяка' : '🛡️ победа выживших'} ` +
        `(${formatDuration(durationMs)}). Результат опубликован. Бот готов к следующему \`/start_game\`.`,
    );
  }

  // ------------------------------------------------------------------
  // /restart_game — полный сброс сессии
  // ------------------------------------------------------------------

  restartSession(): Promise<CommandResult> | null {
    return this.tryEnqueue(async () => {
      const s = this.state;

      // 1. Отменяем ВСЕ таймеры и отложенные обновления состава.
      this.prepTimer.cancel();
      this.roundTimer.cancel();
      this.rosterTimer.cancel();

      const now = this.now();

      // 2. Незавершённый раунд помечаем отменённым (без начисления побед).
      if (s.active) {
        this.deps.db.finishRound(
          s.active.roundId,
          'cancelled',
          'restart',
          now,
          Math.round(Math.max(0, now - s.active.startedAt) / 1000),
        );
      }
      // 3. Закрываем сессию в БД (история раундов и статистика игроков сохраняются).
      if (s.sessionId !== null) {
        this.deps.db.updateSessionCounters(s.sessionId, s.roundNumber, s.sessionManiacWins, s.sessionSurvivorWins);
        this.deps.db.closeSession(s.sessionId, now);
      }

      // 4. Чистый лист: номер раунда, история маньяков, счёт сессии, состав.
      const hadAnything = s.rosterPublished || s.state !== GameState.IDLE;
      this.state = resetSessionState(s, this.deps.voice.isConnected());
      this.persist();

      // 5. Убираем объявления этапов и приватные каналы ролей прошлой сессии.
      await this.cleanupRoundArtifacts('полный сброс сессии');

      await this.safeSend('объявление сброса', () => this.deps.messaging.announceSessionReset());

      this.logger.info('Игровая сессия полностью сброшена (/restart_game).');
      return ok(
        hadAnything
          ? '🔄 Сессия сброшена: таймеры остановлены, номер раунда, история маньяков, счёт и состав обнулены, ' +
              'приватные каналы ролей удалены.\n' +
              'Настройки (канал, длительность, шериф) сохранены. Бот остаётся в голосовом канале.\n' +
              'Следующий `/start_game` начнёт игру с чистого листа и заново опубликует состав.'
          : 'Сессия и так пуста — сбрасывать нечего. Настройки сохранены. Используйте `/game`, чтобы подключиться.',
      );
    });
  }

  // ------------------------------------------------------------------
  // Настройки
  // ------------------------------------------------------------------

  setRoundMinutes(minutes: number): Promise<CommandResult> | null {
    return this.tryEnqueue(async () => {
      if (!Number.isInteger(minutes) || minutes < MIN_ROUND_MINUTES || minutes > MAX_ROUND_MINUTES) {
        return fail(`Некорректная длительность: нужно целое число от ${MIN_ROUND_MINUTES} до ${MAX_ROUND_MINUTES} минут.`);
      }
      const settings = this.settings;
      settings.roundMinutes = minutes;
      this.deps.db.saveSettings(this.deps.guildId, settings);
      const activeNote =
        this.state.state === GameState.ROUND_ACTIVE || this.state.state === GameState.PREPARING
          ? '\nТекущий раунд не изменён — новая длительность применится со следующего раунда.'
          : '';
      return ok(`⏱️ Длительность следующих раундов: **${minutes} ${minutesWord(minutes)}**.${activeNote}`);
    });
  }

  setSheriffEnabled(enabled: boolean): Promise<CommandResult> | null {
    return this.tryEnqueue(async () => {
      const settings = this.settings;
      settings.sheriffEnabled = enabled;
      this.deps.db.saveSettings(this.deps.guildId, settings);
      const min = enabled ? MIN_PLAYERS_WITH_SHERIFF : MIN_PLAYERS_WITHOUT_SHERIFF;
      const activeNote =
        this.state.state === GameState.ROUND_ACTIVE || this.state.state === GameState.PREPARING
          ? '\nТекущий раунд не изменён — режим применится со следующего раунда.'
          : '';
      return ok(
        (enabled
          ? `⭐ Режим шерифа **включён**: в каждом раунде дополнительно назначается шериф (минимум ${min} игрока).`
          : `Режим шерифа **выключен**: в раунде только маньяк (минимум ${min} игрока).`) + activeNote,
      );
    });
  }

  setAnnouncementChannel(channelId: string, channelMention: string): Promise<CommandResult> | null {
    return this.tryEnqueue(async () => {
      const settings = this.settings;
      settings.announcementChannelId = channelId;
      this.deps.db.saveSettings(this.deps.guildId, settings);
      return ok(`📢 Канал игровых объявлений: ${channelMention}. Все составы, старты и результаты будут публиковаться там.`);
    });
  }

  // ------------------------------------------------------------------
  // /game-status
  // ------------------------------------------------------------------

  getStatus(): Promise<StatusSnapshot> | null {
    return this.tryEnqueue(async () => {
      const s = this.state;
      return {
        state: s.state,
        voiceChannelId: s.voiceChannelId,
        voiceConnected: this.deps.voice.isConnected(),
        roundNumber: s.roundNumber,
        participantsCount: s.rosterPublished ? s.roster.length : null,
        settings: this.settings,
        sessionManiacWins: s.sessionManiacWins,
        sessionSurvivorWins: s.sessionSurvivorWins,
        maniacHistoryCount: s.maniacHistory.length,
        sessionStartedAt: s.sessionStartedAt,
        prepDeadline: s.prep?.deadline ?? null,
        roundDeadline: s.active?.deadline ?? null,
        roundDurationMinutes: s.active?.durationMinutes ?? null,
      };
    });
  }

  private describeState(): string {
    const s = this.state;
    switch (s.state) {
      case GameState.IDLE:
        return 'игра не запущена';
      case GameState.LOBBY:
        return 'ожидание старта раунда';
      case GameState.PREPARING:
        return `идёт подготовка к раунду №${s.prep?.roundNumber ?? s.roundNumber}`;
      case GameState.ROUND_ACTIVE:
        return `активен раунд №${s.active?.roundNumber ?? s.roundNumber}`;
      case GameState.ROUND_FINISHED:
        return `раунд №${s.roundNumber} завершён, ожидание следующего`;
    }
  }

  // ------------------------------------------------------------------
  // Голосовые события
  // ------------------------------------------------------------------

  /** Изменение голосового канала пользователя или бота. Всегда через очередь. */
  handleVoiceStateChange(event: VoiceChangeEvent): void {
    if (this.disposed) return;
    void this.enqueue(async () => {
      const s = this.state;
      const sessionChannel = s.voiceChannelId;
      if (!sessionChannel) return;
      const relevant = event.oldChannelId === sessionChannel || event.newChannelId === sessionChannel;
      if (!relevant) return;

      if (event.isBotUser) {
        // Бота переместили в другой канал — следуем за ним и обновляем состав.
        if (event.newChannelId && event.newChannelId !== sessionChannel) {
          s.voiceChannelId = event.newChannelId;
          this.persist();
          try {
            // Синхронизируем голосовой адаптер с новым каналом (Discord уже перемёстил бота).
            await this.deps.voice.joinChannel(event.newChannelId);
          } catch (error) {
            this.logger.error('Не удалось синхронизировать канал после перемещения бота', error);
          }
          if (s.rosterPublished) this.scheduleRosterCheck();
        }
        return;
      }

      if (s.state === GameState.ROUND_ACTIVE && s.active) {
        const leftSessionChannel = event.newChannelId !== sessionChannel;
        if (leftSessionChannel && event.userId === s.active.maniacId) {
          this.logger.info(`Маньяк ${event.userId} покинул канал — автоматическая победа выживших.`);
          await this.finishRoundInternal('survivors', 'maniac_left');
          return;
        }
        if (leftSessionChannel && s.active.sheriffId !== null && event.userId === s.active.sheriffId) {
          s.active.sheriffId = null;
          s.active.sheriffName = null;
          this.persist();
          // Имя шерифа НЕ раскрывается публично: роли видны только их владельцам.
          this.logger.info(`Шериф ${event.userId} покинул канал — раунд продолжается без шерифа.`);
          await this.notify(
            'info',
            '⭐ Шериф выбыл',
            'Шериф покинул голосовой канал. Раунд продолжается без шерифа — выжившие справляются сами.',
          );
        }
      }

      if (s.rosterPublished) this.scheduleRosterCheck();
    }).catch((error) => this.logger.error('Ошибка обработки голосового события', error));
  }

  /** Потеря голосового соединения: final=false — идёт восстановление, final=true — попытки исчерпаны. */
  handleVoiceConnectionLost(final: boolean): void {
    if (this.disposed) return;
    void this.enqueue(async () => {
      if (final) {
        await this.notify(
          'error',
          '🔌 Голосовое соединение потеряно',
          'Не удалось восстановить подключение к голосовому каналу после нескольких попыток.\n' +
            'Игровые таймеры продолжают работать, но звуки воспроизводиться не будут. ' +
            'Администратору: зайдите в голосовой канал и выполните `/game`, чтобы переподключить бота.',
        );
      } else {
        await this.notify(
          'warn',
          '🔌 Проблемы с голосовым соединением',
          'Соединение с голосовым каналом прервано. Бот автоматически пытается переподключиться. Игра продолжается.',
        );
      }
    }).catch((error) => this.logger.error('Ошибка уведомления о потере голоса', error));
  }

  private scheduleRosterCheck(): void {
    this.rosterTimer.schedule(ROSTER_UPDATE_DEBOUNCE_MS, () => {
      void this.enqueue(() => this.checkRoster()).catch((error) =>
        this.logger.error('Ошибка обновления состава', error),
      );
    });
  }

  /** Публикует обновлённый состав, только если он реально изменился. */
  private async checkRoster(): Promise<void> {
    const s = this.state;
    if (!s.rosterPublished || !s.voiceChannelId) return;

    let humans: Participant[];
    try {
      humans = await this.deps.voice.humansInChannel();
    } catch (error) {
      this.logger.warn('Не удалось получить состав для обновления', error);
      return;
    }

    const prevIds = new Set(s.roster.map((p) => p.id));
    const newIds = new Set(humans.map((p) => p.id));
    const unchanged = prevIds.size === newIds.size && [...prevIds].every((id) => newIds.has(id));
    if (unchanged) return;

    const joined = humans.filter((p) => !prevIds.has(p.id));
    const left = s.roster.filter((p) => !newIds.has(p.id));
    s.roster = humans;
    this.persist();

    await this.safeSend('обновление состава', () =>
      this.deps.messaging.announceRosterUpdate({
        participants: humans,
        joined,
        left,
        roundNumber: s.roundNumber,
      }),
    );
  }

  // ------------------------------------------------------------------
  // Восстановление после перезапуска процесса
  // ------------------------------------------------------------------

  /** Вызывается один раз при старте бота. Восстанавливает голос и таймеры из персистентного состояния. */
  recover(): Promise<void> {
    return this.enqueue(async () => {
      const s = this.state;

      // Санитизация повреждённых снимков.
      if (s.state === GameState.PREPARING && !s.prep) {
        s.state = s.roundNumber > 0 ? GameState.ROUND_FINISHED : GameState.LOBBY;
        this.persist();
      }
      if (s.state === GameState.ROUND_ACTIVE && !s.active) {
        s.state = GameState.ROUND_FINISHED;
        this.persist();
      }

      // Если бот упал до уборки — дочистим следы завершённых этапов.
      await this.cleanupStaleArtifacts();

      if (s.state === GameState.IDLE) return;

      this.logger.info(`Восстановление игрового состояния: ${s.state}, раунд №${s.roundNumber}`);

      if (s.voiceChannelId) {
        try {
          await this.deps.voice.joinChannel(s.voiceChannelId);
        } catch (error) {
          this.logger.error('Не удалось восстановить голосовое подключение', error);
          await this.notify(
            'warn',
            '🔌 Бот перезапущен',
            'Бот был перезапущен и не смог вернуться в голосовой канал автоматически. ' +
              'Администратору: зайдите в канал и выполните `/game`. История маньяков и статистика сохранены.',
          );
        }
      }

      if (s.state === GameState.PREPARING && s.prep) {
        const remaining = s.prep.deadline - this.now();
        if (remaining <= 0) {
          await this.assignRoles();
        } else {
          this.prepTimer.schedule(remaining, () => {
            void this.enqueue(() => this.assignRoles()).catch((error) =>
              this.logger.error('Ошибка распределения ролей после восстановления', error),
            );
          });
          this.logger.info(`Подготовка восстановлена: осталось ${Math.ceil(remaining / 1000)} с`);
        }
      } else if (s.state === GameState.ROUND_ACTIVE && s.active) {
        // Пока бот был офлайн, маньяк мог уйти.
        let humans: Participant[] | null = null;
        try {
          humans = await this.deps.voice.humansInChannel();
        } catch {
          humans = null;
        }
        if (humans && !humans.some((p) => p.id === s.active!.maniacId)) {
          await this.finishRoundInternal('survivors', 'maniac_left');
        } else {
          const remaining = s.active.deadline - this.now();
          if (remaining <= 0) {
            await this.finishRoundInternal('survivors', 'timeout');
          } else {
            this.roundTimer.schedule(remaining, () => {
              void this.enqueue(() => this.finishRoundInternal('survivors', 'timeout').then(() => undefined)).catch(
                (error) => this.logger.error('Ошибка автозавершения раунда после восстановления', error),
              );
            });
            this.logger.info(`Раунд восстановлен: осталось ${Math.ceil(remaining / 1000)} с`);
          }
        }
      }

      if (s.sessionId !== null) {
        this.deps.db.updateSessionCounters(s.sessionId, s.roundNumber, s.sessionManiacWins, s.sessionSurvivorWins);
      }
      if (s.rosterPublished) this.scheduleRosterCheck();
    });
  }

  /**
   * Уборка «осиротевших» следов после перезапуска: объявление подготовки нужно
   * только в PREPARING, объявление старта и каналы ролей — только в ROUND_ACTIVE.
   */
  private async cleanupStaleArtifacts(): Promise<void> {
    const s = this.state;
    try {
      if (s.state !== GameState.PREPARING) {
        await this.deps.messaging.deletePreparingAnnouncement();
      }
      if (s.state !== GameState.ROUND_ACTIVE) {
        await this.deps.messaging.deleteRoundStartAnnouncement();
        await this.deps.messaging.cleanupRoleChannels();
      }
    } catch (error) {
      this.logger.error('Не удалось дочистить объявления/каналы прошлых этапов', error);
    }
  }

  /** Остановка при выключении бота: таймеры отменяются, состояние уже персистентно. */
  dispose(): void {
    this.disposed = true;
    this.prepTimer.cancel();
    this.roundTimer.cancel();
    this.rosterTimer.cancel();
  }
}
