import { ChannelType } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { GameDatabase } from '../src/db/database.js';
import { DiscordMessaging } from '../src/discord/messaging.js';
import { RoleChannelManager } from '../src/discord/roleChannels.js';
import { Logger } from '../src/logger.js';
import type { RoleAssignmentInfo } from '../src/types.js';
import { FAKE_GUILD_ID, fakeClient, fakeGuild } from './helpers/fakeGuild.js';

const silent = new Logger({ level: 'silent', dir: null });

const maniacInfo: RoleAssignmentInfo = {
  role: 'maniac',
  roundNumber: 3,
  durationMinutes: 12,
  guildName: 'нодбин жоски',
};

function setup() {
  const db = new GameDatabase(':memory:');
  const fg = fakeGuild();
  const fc = fakeClient();
  const roleChannels = new RoleChannelManager(fg.guild, fc.client, db, silent);
  const messaging = new DiscordMessaging(
    fg.guild,
    fc.client,
    silent,
    () => null,
    () => null,
    roleChannels,
  );
  return { db, fg, fc, messaging, roleChannels };
}

describe('DiscordMessaging.deliverRole: канал → резервное ЛС', () => {
  it('основной путь — приватный канал, ЛС не отправляется', async () => {
    const { fg, fc, messaging, db } = setup();
    const result = await messaging.deliverRole('u1', 'Ivan', maniacInfo);

    expect(result.ok).toBe(true);
    expect(result.via).toBe('private_channel');
    expect(result.channelId).toBeTruthy();
    expect(fc.dmFor('u1')).toHaveLength(0); // в ЛС ничего не ушло

    const channel = fg.createdChannels.find((c) => c.id === result.channelId)!;
    expect(channel.type).toBe(ChannelType.GuildText);
    expect(channel.sent).toHaveLength(1);
    expect(channel.sent[0]!.content).toBe('<@u1>');
    const embed = channel.sent[0]!.embeds![0] as {
      data: { title?: string; fields?: Array<{ name: string; value: string }> };
    };
    expect(embed.data.title).toContain('МАНЬЯК');
    const duration = embed.data.fields!.find((f) => f.name.includes('Время на игру'))!;
    expect(duration.value).toContain('12');
    expect(db.getRoleChannel(FAKE_GUILD_ID, 'u1')).toBe(result.channelId);
    db.close();
  });

  it('нет прав на создание канала — роль уходит в ЛС', async () => {
    const { fg, fc, messaging, db } = setup();
    fg.rejectName('роль-ivan-2222');
    fg.rejectName('role-u12222');

    const result = await messaging.deliverRole('u12222', 'Ivan', maniacInfo);

    expect(result.ok).toBe(true);
    expect(result.via).toBe('dm');
    expect(fc.dmFor('u12222')).toHaveLength(1);
    expect(fg.createdChannels.filter((c) => c.type === ChannelType.GuildText)).toHaveLength(0);
    expect(db.getRoleChannel(FAKE_GUILD_ID, 'u12222')).toBeNull();
    db.close();
  });

  it('канал создан, но сообщение не отправляется — резервное ЛС', async () => {
    const { fg, fc, messaging, db } = setup();
    // Первый вызов создаёт канал, отправка в него падает.
    const originalCreate = fg.guild.channels.create.bind(fg.guild.channels);
    let createdId = '';
    (fg.guild.channels as unknown as { create: unknown }).create = async (options: unknown) => {
      const channel = (await originalCreate(options as never)) as { id: string };
      createdId = channel.id;
      fg.failSend(createdId);
      return channel;
    };

    const result = await messaging.deliverRole('u1', 'Ivan', maniacInfo);
    expect(result.ok).toBe(true);
    expect(result.via).toBe('dm');
    expect(fc.dmFor('u1')).toHaveLength(1);
    db.close();
  });

  it('канал и ЛС недоступны — ok=false с обеими причинами', async () => {
    const { fg, fc, messaging, db } = setup();
    fg.rejectName('роль-ivan-2222');
    fg.rejectName('role-u12222');
    fc.closeDm('u12222');

    const result = await messaging.deliverRole('u12222', 'Ivan', maniacInfo);

    expect(result.ok).toBe(false);
    expect(result.via).toBeNull();
    expect(result.error).toContain('канал');
    expect(result.error).toContain('ЛС');
    db.close();
  });

  it('отмена раунда публикуется в существующий канал игрока, без ЛС', async () => {
    const { fg, fc, messaging, db } = setup();
    const delivery = await messaging.deliverRole('u1', 'Ivan', maniacInfo);
    await messaging.deliverRoundCancellation('u1', 'Ivan', maniacInfo);

    const channel = fg.createdChannels.find((c) => c.id === delivery.channelId)!;
    expect(channel.sent).toHaveLength(2);
    const embed = channel.sent[1]!.embeds![0] as { data: { title?: string } };
    expect(embed.data.title).toContain('Раунд отменён');
    expect(fc.dmFor('u1')).toHaveLength(0);
    db.close();
  });

  it('отмена раунда без канала — уходит в ЛС', async () => {
    const { fc, messaging, db } = setup();
    await messaging.deliverRoundCancellation('u9', 'Petr', maniacInfo);
    expect(fc.dmFor('u9')).toHaveLength(1);
    db.close();
  });

  it('cleanupRoleChannels удаляет каналы игрока', async () => {
    const { fg, messaging, db } = setup();
    await messaging.deliverRole('u1', 'Ivan', maniacInfo);
    expect(fg.createdChannels.filter((c) => c.type === ChannelType.GuildText)).toHaveLength(1);

    await messaging.cleanupRoleChannels();

    expect(fg.createdChannels).toHaveLength(0);
    expect(db.listRoleChannels(FAKE_GUILD_ID)).toHaveLength(0);
    db.close();
  });
});
