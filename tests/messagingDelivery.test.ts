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
  const announceId = fg.addAnnouncementChannel();
  const roleChannels = new RoleChannelManager(fg.guild, fc.client, db, silent);
  const messaging = new DiscordMessaging(
    fg.guild,
    fc.client,
    silent,
    () => announceId,
    () => null,
    roleChannels,
    db,
  );
  return { db, fg, fc, messaging, roleChannels, announceId };
}

const preparingData = {
  roundNumber: 1,
  durationMinutes: 12,
  preparationSeconds: 60,
  sheriffEnabled: false,
  participantsCount: 4,
  deadline: Date.now() + 60_000,
};

const roundActiveData = {
  roundNumber: 1,
  durationMinutes: 12,
  deadline: Date.now() + 12 * 60_000,
  sheriffAssigned: false,
  participantsCount: 4,
};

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
    // Без упоминания: оно показывало бы никнейм игрока в канале.
    expect(channel.sent[0]!.content).toBeUndefined();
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
    const { fg, fc, messaging, db, announceId } = setup();
    fg.failCreate(ChannelType.GuildText);

    const result = await messaging.deliverRole('u12222', 'Ivan', maniacInfo);

    expect(result.ok).toBe(true);
    expect(result.via).toBe('dm');
    expect(fc.dmFor('u12222')).toHaveLength(1);
    // Ни одного канала роли не создано (пустая категория убирается уборкой этапа).
    expect(
      fg.createdChannels.filter((c) => c.id !== announceId && c.type === ChannelType.GuildText),
    ).toHaveLength(0);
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
    fg.failCreate(ChannelType.GuildText);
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
    const { fg, messaging, db, announceId } = setup();
    await messaging.deliverRole('u1', 'Ivan', maniacInfo);
    expect(fg.createdChannels.filter((c) => c.id !== announceId)).toHaveLength(2); // канал + категория

    await messaging.cleanupRoleChannels();

    expect(fg.createdChannels.map((c) => c.id)).toEqual([announceId]);
    expect(db.listRoleChannels(FAKE_GUILD_ID)).toHaveLength(0);
    db.close();
  });
});

describe('DiscordMessaging: удаление объявлений этапов', () => {
  it('объявление подготовки удаляется из канала, когда этап закончился', async () => {
    const { fg, messaging, announceId, db } = setup();
    await messaging.announcePreparing(preparingData);

    const messages = fg.messagesOf(announceId);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.deleted).toBe(false);
    expect(db.getRoundMessage(FAKE_GUILD_ID, 'preparing')?.messageId).toBe(messages[0]!.id);

    await messaging.deletePreparingAnnouncement();

    expect(fg.messagesOf(announceId)[0]!.deleted).toBe(true);
    expect(db.getRoundMessage(FAKE_GUILD_ID, 'preparing')).toBeNull();
    db.close();
  });

  it('объявление старта раунда удаляется после раунда, результат остаётся', async () => {
    const { fg, messaging, announceId, db } = setup();
    await messaging.announceRoundActive(roundActiveData);
    await messaging.announceResult({
      outcome: 'maniac',
      reason: 'admin',
      maniacId: 'u1',
      maniacName: 'Ivan',
      sheriffId: null,
      sheriffName: null,
      roundNumber: 1,
      durationMs: 5 * 60_000,
      endedAt: Date.now(),
    });

    await messaging.deleteRoundStartAnnouncement();

    const messages = fg.messagesOf(announceId);
    expect(messages).toHaveLength(2);
    expect(messages[0]!.deleted).toBe(true); // старт раунда удалён
    expect(messages[1]!.deleted).toBe(false); // результат остался
    db.close();
  });

  it('повторное удаление безопасно (сообщение уже удалено вручную)', async () => {
    const { fg, messaging, announceId, db } = setup();
    await messaging.announcePreparing(preparingData);
    await messaging.deletePreparingAnnouncement();
    await messaging.deletePreparingAnnouncement();
    expect(fg.messagesOf(announceId)[0]!.deleted).toBe(true);
    db.close();
  });

  it('нет прав на удаление — ошибка не всплывает, запись в БД снята', async () => {
    const { fg, messaging, announceId, db } = setup();
    await messaging.announcePreparing(preparingData);
    const messageId = fg.messagesOf(announceId)[0]!.id;
    fg.failDeleteMessage(messageId);

    await expect(messaging.deletePreparingAnnouncement()).resolves.toBeUndefined();
    expect(db.getRoundMessage(FAKE_GUILD_ID, 'preparing')).toBeNull();
    db.close();
  });

  it('новая подготовка заменяет прошлое объявление, а не оставляет два', async () => {
    const { fg, messaging, announceId, db } = setup();
    await messaging.announcePreparing(preparingData);
    await messaging.announcePreparing({ ...preparingData, roundNumber: 2 });

    const messages = fg.messagesOf(announceId);
    expect(messages).toHaveLength(2);
    expect(messages[0]!.deleted).toBe(true);
    expect(messages[1]!.deleted).toBe(false);
    expect(db.getRoundMessage(FAKE_GUILD_ID, 'preparing')?.messageId).toBe(messages[1]!.id);
    db.close();
  });

  it('cleanupRoundArtifacts убирает объявления и каналы ролей с категорией', async () => {
    const { fg, messaging, announceId, db } = setup();
    await messaging.announcePreparing(preparingData);
    await messaging.announceRoundActive(roundActiveData);
    await messaging.deliverRole('u1', 'Ivan', maniacInfo);
    expect(fg.createdChannels.length).toBeGreaterThan(0);

    await messaging.cleanupRoundArtifacts();

    expect(fg.messagesOf(announceId).every((m) => m.deleted)).toBe(true);
    // Каналы ролей и категория удалены; остался только канал объявлений.
    expect(fg.createdChannels.map((c) => c.id)).toEqual([announceId]);
    expect(db.listRoleChannels(FAKE_GUILD_ID)).toHaveLength(0);
    expect(db.getRoleCategoryId(FAKE_GUILD_ID)).toBeNull();
    db.close();
  });

  it('после уборки следующий раунд создаёт канал роли заново', async () => {
    const { messaging, db } = setup();
    const first = await messaging.deliverRole('u1', 'Ivan', maniacInfo);
    await messaging.cleanupRoundArtifacts();
    const second = await messaging.deliverRole('u1', 'Ivan', { ...maniacInfo, roundNumber: 2 });

    expect(second.ok).toBe(true);
    expect(second.via).toBe('private_channel');
    expect(second.channelId).not.toBe(first.channelId);
    db.close();
  });
});

describe('Уборка при полностью неудачной выдаче роли', () => {
  it('пустая категория не остаётся на сервере, если роль ушла в ЛС', async () => {
    const { fg, fc, messaging, announceId, db } = setup();
    fg.failCreate(ChannelType.GuildText);
    fc.closeDm('u12222');

    const result = await messaging.deliverRole('u12222', 'Ivan', maniacInfo);
    expect(result.ok).toBe(false);
    // Категория могла создаться до попытки создать канал.
    expect(fg.createdChannels.some((c) => c.type === ChannelType.GuildCategory)).toBe(true);

    await messaging.cleanupRoundArtifacts();

    expect(fg.createdChannels.map((c) => c.id)).toEqual([announceId]);
    expect(db.getRoleCategoryId(FAKE_GUILD_ID)).toBeNull();
    db.close();
  });
});

describe('Анонимность канала роли', () => {
  it('ни имя канала, ни тема, ни сообщение не содержат никнейм или ID игрока', async () => {
    const { fg, messaging, db } = setup();
    const userId = '828128444512206909';
    const result = await messaging.deliverRole(userId, 'maronnix', maniacInfo);
    expect(result.ok).toBe(true);

    const channel = fg.createdChannels.find((c) => c.id === result.channelId)!;
    expect(channel.name).toMatch(/^роль-[0-9a-f]{6}$/);

    const serialized = JSON.stringify({
      name: channel.name,
      topics: fg.topics,
      reasons: fg.createReasons,
      messages: channel.sent.map((m) => ({ content: m.content, embeds: m.embeds })),
    });
    expect(serialized).not.toContain('maronnix');
    expect(serialized).not.toContain(userId);
    expect(serialized).not.toContain('6909');
    expect(serialized).not.toContain('<@');
    db.close();
  });

  it('сообщение об отмене раунда тоже без упоминания игрока', async () => {
    const { fg, messaging, db } = setup();
    const userId = '828128444512206909';
    const delivery = await messaging.deliverRole(userId, 'maronnix', maniacInfo);
    await messaging.deliverRoundCancellation(userId, 'maronnix', maniacInfo);

    const channel = fg.createdChannels.find((c) => c.id === delivery.channelId)!;
    expect(channel.sent).toHaveLength(2);
    for (const message of channel.sent) {
      expect(message.content).toBeUndefined();
      expect(JSON.stringify(message.embeds)).not.toContain('maronnix');
    }
    db.close();
  });

  it('имена каналов разных игроков не связаны с их порядком или ID', async () => {
    const { fg, messaging, db } = setup();
    await messaging.deliverRole('111111111111111111', 'Ivan', maniacInfo);
    await messaging.deliverRole('222222222222222222', 'Ivan', { ...maniacInfo, role: 'sheriff' });

    const names = fg.createdChannels
      .filter((c) => c.type === ChannelType.GuildText && c.id !== 'announce')
      .map((c) => c.name);
    expect(names).toHaveLength(2);
    expect(names[0]).not.toBe(names[1]);
    // В имени нет ни роли, ни намёка на игрока.
    for (const name of names) {
      expect(name).toMatch(/^роль-[0-9a-f]{6}$/);
      expect(name).not.toContain('maniac');
      expect(name).not.toContain('sheriff');
    }
    db.close();
  });
});
