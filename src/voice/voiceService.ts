import {
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
  VoiceConnection,
  VoiceConnectionStatus,
} from '@discordjs/voice';
import { ChannelType, type Guild } from 'discord.js';
import type { Logger } from '../logger.js';
import type { VoicePort } from '../game/ports.js';
import type { Participant } from '../types.js';

export interface VoiceServiceCallbacks {
  /** Соединение готово — можно подписывать аудиоплеер. */
  onConnectionReady(connection: VoiceConnection): void;
  /** Потеря соединения: final=false — начинается восстановление, final=true — попытки исчерпаны. */
  onConnectionLost(final: boolean): void;
}

const JOIN_TIMEOUT_MS = 15_000;
const MAX_RECONNECT_ATTEMPTS = 6;
const BASE_RECONNECT_DELAY_MS = 2_000;
const MAX_RECONNECT_DELAY_MS = 30_000;

/**
 * Голосовое подключение сервера: join, отслеживание состояния, авто-переподключение.
 * Бот остаётся в канале между раундами и сам возвращается после обрывов.
 */
export class DiscordVoiceService implements VoicePort {
  private readonly guild: Guild;
  private readonly logger: Logger;
  private readonly callbacks: VoiceServiceCallbacks;

  private currentConnection: VoiceConnection | null = null;
  private currentChannel: string | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private lostNotified = false;
  private intentionalLeave = false;
  private joinChain: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(guild: Guild, logger: Logger, callbacks: VoiceServiceCallbacks) {
    this.guild = guild;
    this.logger = logger;
    this.callbacks = callbacks;
  }

  get connection(): VoiceConnection | null {
    return this.currentConnection;
  }

  get connectedChannelId(): string | null {
    return this.currentChannel;
  }

  isConnected(): boolean {
    return this.currentConnection?.state.status === VoiceConnectionStatus.Ready;
  }

  /** Подключение (или переподключение) к каналу. Все join'ы сериализованы. */
  joinChannel(channelId: string): Promise<void> {
    const task = this.joinChain.then(() => this.doJoin(channelId));
    this.joinChain = task.catch(() => undefined);
    return task;
  }

  private async doJoin(channelId: string): Promise<void> {
    if (this.disposed) throw new Error('Голосовой сервис остановлен.');
    this.intentionalLeave = false;
    this.cancelReconnect();

    // Уже подключены к этому каналу и соединение живо.
    if (
      this.currentConnection &&
      this.currentChannel === channelId &&
      this.currentConnection.state.status !== VoiceConnectionStatus.Destroyed
    ) {
      if (this.currentConnection.state.status === VoiceConnectionStatus.Ready) {
        this.reconnectAttempts = 0;
        this.lostNotified = false;
        return;
      }
      try {
        await entersState(this.currentConnection, VoiceConnectionStatus.Ready, JOIN_TIMEOUT_MS);
        this.reconnectAttempts = 0;
        this.lostNotified = false;
        return;
      } catch {
        this.destroyConnection();
      }
    }

    const channel = await this.guild.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isVoiceBased()) {
      throw new Error('канал не найден или не является голосовым.');
    }
    if (channel.type !== ChannelType.GuildVoice) {
      throw new Error('нужен обычный голосовой канал (Stage-каналы не поддерживаются).');
    }
    if (!channel.joinable) {
      throw new Error('у бота нет права подключаться к этому каналу (Connect / View Channel).');
    }
    if (!channel.speakable) {
      throw new Error('у бота нет права говорить в этом канале (Speak).');
    }

    // Старое соединение в другой канал — аккуратно закрываем.
    this.destroyConnection();
    // На случай «осиротевшего» соединения от прошлого запуска процесса.
    const stale = getVoiceConnection(this.guild.id);
    if (stale && stale !== this.currentConnection) {
      try {
        stale.destroy();
      } catch {
        /* уже уничтожено */
      }
    }

    const connection = joinVoiceChannel({
      channelId,
      guildId: this.guild.id,
      adapterCreator: this.guild.voiceAdapterCreator,
      selfDeaf: true,
      selfMute: false,
    });
    this.currentConnection = connection;
    this.currentChannel = channelId;
    this.attachListeners(connection);

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, JOIN_TIMEOUT_MS);
    } catch (error) {
      this.destroyConnection();
      throw new Error(
        `голосовое соединение не установилось за ${JOIN_TIMEOUT_MS / 1000} с ` +
          `(${error instanceof Error ? error.message : 'неизвестная ошибка'}).`,
      );
    }

    this.reconnectAttempts = 0;
    this.lostNotified = false;
    this.logger.info(`Подключён к голосовому каналу ${channelId}`);
    this.invokeCallback('onConnectionReady', () => this.callbacks.onConnectionReady(connection));
  }

  private attachListeners(connection: VoiceConnection): void {
    connection.on('stateChange', (oldState, newState) => {
      if (this.currentConnection !== connection) return;
      // ВАЖНО: реагируем только на СМЕНУ статуса.
      // VoiceConnection.subscribe()/unsubscribe() присваивают state, и сеттер
      // испускает stateChange с тем же статусом. Без этой проверки возникает
      // рекурсия: Ready → attach → subscribe → stateChange(Ready) → attach → …
      if (oldState.status === newState.status) return;

      this.logger.debug(`Голосовое состояние: ${oldState.status} → ${newState.status}`);
      if (newState.status === VoiceConnectionStatus.Ready) {
        if (this.reconnectAttempts > 0 || this.lostNotified) {
          this.logger.info('Голосовое соединение восстановлено.');
        }
        this.reconnectAttempts = 0;
        this.lostNotified = false;
        this.cancelReconnect();
        this.invokeCallback('onConnectionReady', () => this.callbacks.onConnectionReady(connection));
        return;
      }
      if (
        newState.status === VoiceConnectionStatus.Disconnected ||
        newState.status === VoiceConnectionStatus.Destroyed
      ) {
        if (this.intentionalLeave || this.disposed) return;
        this.handleConnectionLoss(connection);
      }
    });
    connection.on('error', (error) => {
      this.logger.error('Ошибка голосового соединения', error);
    });
  }

  /** Ошибка в обработчике (например, подписке звука) не должна ронять процесс. */
  private invokeCallback(name: string, fn: () => void): void {
    try {
      fn();
    } catch (error) {
      this.logger.error(`Ошибка в обработчике голосового события (${name})`, error);
    }
  }

  private handleConnectionLoss(connection: VoiceConnection): void {
    if (this.currentConnection !== connection) return;
    this.scheduleReconnectAttempt();
  }

  private scheduleReconnectAttempt(): void {
    if (this.disposed || this.intentionalLeave) return;
    if (!this.lostNotified) {
      this.lostNotified = true;
      this.invokeCallback('onConnectionLost', () => this.callbacks.onConnectionLost(false));
    }
    if (this.reconnectTimer !== null) return; // восстановление уже запланировано

    this.reconnectAttempts += 1;
    if (this.reconnectAttempts > MAX_RECONNECT_ATTEMPTS) {
      this.logger.error(`Не удалось восстановить голос после ${MAX_RECONNECT_ATTEMPTS} попыток.`);
      this.invokeCallback('onConnectionLost', () => this.callbacks.onConnectionLost(true));
      this.destroyConnection();
      return;
    }

    const delay = Math.min(BASE_RECONNECT_DELAY_MS * 2 ** (this.reconnectAttempts - 1), MAX_RECONNECT_DELAY_MS);
    this.logger.warn(`Голосовое соединение потеряно. Попытка ${this.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS} через ${delay / 1000} с`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      const target = this.currentChannel;
      if (!target || this.disposed) return;
      this.joinChannel(target).catch((error) => {
        this.logger.error('Ошибка автоматического переподключения', error);
        this.scheduleReconnectAttempt();
      });
    }, delay);
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private destroyConnection(): void {
    this.cancelReconnect();
    if (this.currentConnection) {
      const connection = this.currentConnection;
      this.currentConnection = null;
      try {
        if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
          connection.destroy();
        }
      } catch {
        /* уже уничтожено */
      }
    }
  }

  /** Актуальный список реальных пользователей в канале сессии (боты исключены). */
  async humansInChannel(): Promise<Participant[]> {
    const channelId = this.currentChannel;
    if (!channelId) throw new Error('Бот не подключён к голосовому каналу.');
    const channel = await this.guild.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isVoiceBased()) {
      throw new Error('Голосовой канал сессии недоступен (удалён?).');
    }
    const participants: Participant[] = [];
    for (const member of channel.members.values()) {
      if (member.user.bot) continue;
      participants.push({ id: member.id, displayName: member.displayName });
    }
    return participants;
  }

  dispose(): void {
    this.disposed = true;
    this.intentionalLeave = true;
    this.destroyConnection();
  }
}
