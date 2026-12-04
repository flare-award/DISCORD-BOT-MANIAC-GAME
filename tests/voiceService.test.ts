import { describe, expect, it } from 'vitest';
import type { Guild } from 'discord.js';
import { Logger } from '../src/logger.js';
import { DiscordVoiceService } from '../src/voice/voiceService.js';

const silent = new Logger({ level: 'silent', dir: null });

describe('DiscordVoiceService.humansInChannel', () => {
  it('возвращает только реальных пользователей, боты исключены', async () => {
    const members = [
      { id: 'u1', displayName: 'Alice', user: { bot: false } },
      { id: 'bot1', displayName: 'MusicBot', user: { bot: true } },
      { id: 'u2', displayName: 'Bob', user: { bot: false } },
      { id: 'bot2', displayName: 'OtherBot', user: { bot: true } },
    ];
    const channel = {
      isVoiceBased: () => true,
      members: { values: () => members[Symbol.iterator]() },
    };
    const guild = {
      id: 'g1',
      channels: { fetch: async () => channel },
    } as unknown as Guild;

    const service = new DiscordVoiceService(guild, silent, {
      onConnectionReady: () => undefined,
      onConnectionLost: () => undefined,
    });
    // Белый ящик: имитируем уже установленное подключение.
    (service as unknown as { currentChannel: string }).currentChannel = 'vc1';

    const humans = await service.humansInChannel();
    expect(humans).toEqual([
      { id: 'u1', displayName: 'Alice' },
      { id: 'u2', displayName: 'Bob' },
    ]);
  });

  it('без подключения бросает понятную ошибку', async () => {
    const guild = { id: 'g1', channels: { fetch: async () => null } } as unknown as Guild;
    const service = new DiscordVoiceService(guild, silent, {
      onConnectionReady: () => undefined,
      onConnectionLost: () => undefined,
    });
    await expect(service.humansInChannel()).rejects.toThrow('не подключён');
  });
});
