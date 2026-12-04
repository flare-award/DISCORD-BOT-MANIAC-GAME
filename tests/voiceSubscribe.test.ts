import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import type { VoiceConnection } from '@discordjs/voice';
import type { Guild } from 'discord.js';
import { Logger } from '../src/logger.js';
import { DiscordSoundPlayer } from '../src/voice/soundPlayer.js';
import { DiscordVoiceService } from '../src/voice/voiceService.js';

const silent = new Logger({ level: 'silent', dir: null });

/**
 * Фейковое голосовое соединение с семантикой @discordjs/voice:
 * сеттер state испускает 'stateChange' ДАЖЕ когда статус не изменился
 * (именно так работает VoiceConnection.subscribe()).
 */
class FakeVoiceConnection extends EventEmitter {
  subscribeCalls = 0;
  private currentState: { status: string; subscription?: unknown };

  constructor(status: string) {
    super();
    this.currentState = { status };
  }

  get state(): { status: string } {
    return this.currentState;
  }

  private setState(next: { status: string; subscription?: unknown }): void {
    const old = this.currentState;
    this.currentState = next;
    this.emit('stateChange', old, next);
  }

  transition(status: string): void {
    this.setState({ ...this.currentState, status });
  }

  subscribe(_player: unknown): { unsubscribe: () => void } {
    this.subscribeCalls += 1;
    if (this.subscribeCalls > 50) {
      throw new Error('Рекурсия подписки: subscribe вызван более 50 раз');
    }
    const subscription = {
      unsubscribe: () => this.setState({ ...this.currentState, subscription: undefined }),
    };
    // Как в библиотеке: присваивание state → синхронный stateChange с тем же статусом.
    this.setState({ ...this.currentState, subscription });
    return subscription;
  }

  destroy(): void {
    this.transition('destroyed');
  }
}

const guildStub = { id: 'g1', channels: { fetch: async () => null } } as unknown as Guild;

interface Wiring {
  connection: FakeVoiceConnection;
  service: DiscordVoiceService;
  sounds: DiscordSoundPlayer;
  readyCalls: () => number;
}

/** Связка как в hub.ts: onConnectionReady → sounds.attach(connection). */
function wire(initialStatus = 'connecting'): Wiring {
  const connection = new FakeVoiceConnection(initialStatus);
  const sounds = new DiscordSoundPlayer({
    soundsDir: 'assets/sounds',
    ffmpegPath: 'ffmpeg',
    logger: silent,
    getConnection: () => connection as unknown as VoiceConnection,
  });
  let readyCalls = 0;
  const service = new DiscordVoiceService(guildStub, silent, {
    onConnectionReady: (conn) => {
      readyCalls += 1;
      sounds.attach(conn);
    },
    onConnectionLost: () => undefined,
  });
  // Белый ящик: имитируем установленное подключение и подписку на события.
  const internals = service as unknown as {
    currentConnection: unknown;
    attachListeners: (c: unknown) => void;
  };
  internals.currentConnection = connection;
  internals.attachListeners(connection);
  return { connection, service, sounds, readyCalls: () => readyCalls };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

describe('Подписка звука на голосовое соединение (регрессия рекурсии)', () => {
  it('переход в Ready подписывает плеер ровно один раз — без бесконечной рекурсии', () => {
    const { connection, service } = wire();
    cleanups.push(() => service.dispose());

    expect(() => connection.transition('ready')).not.toThrow();
    expect(connection.subscribeCalls).toBe(1);
  });

  it('stateChange без смены статуса (subscribe/unsubscribe) не считается новым Ready', () => {
    const { connection, service, readyCalls } = wire('ready');
    cleanups.push(() => service.dispose());

    // Три «псевдо-события» с тем же статусом — как их порождает subscribe().
    connection.transition('ready');
    connection.transition('ready');
    connection.transition('ready');
    expect(readyCalls()).toBe(0);
    expect(connection.subscribeCalls).toBe(0);
  });

  it('повторный attach к тому же соединению не создаёт вторую подписку', () => {
    const { connection, service, sounds } = wire();
    cleanups.push(() => service.dispose());

    connection.transition('ready');
    sounds.attach(connection as unknown as VoiceConnection);
    sounds.attach(connection as unknown as VoiceConnection);
    expect(connection.subscribeCalls).toBe(1);
  });

  it('ошибка в обработчике Ready не роняет процесс', () => {
    const connection = new FakeVoiceConnection('connecting');
    const service = new DiscordVoiceService(guildStub, silent, {
      onConnectionReady: () => {
        throw new Error('сбой подписки звука');
      },
      onConnectionLost: () => undefined,
    });
    cleanups.push(() => service.dispose());
    const internals = service as unknown as {
      currentConnection: unknown;
      attachListeners: (c: unknown) => void;
    };
    internals.currentConnection = connection;
    internals.attachListeners(connection);

    expect(() => connection.transition('ready')).not.toThrow();
  });
});
