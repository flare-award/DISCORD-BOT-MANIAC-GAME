import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { GameDatabase } from '../src/db/database.js';
import {
  anonymousChannelName,
  ROLE_CATEGORY_NAME,
  ROLE_CHANNEL_TOPIC,
  RoleChannelManager,
} from '../src/discord/roleChannels.js';
import { Logger } from '../src/logger.js';
import { FAKE_BOT_ID, FAKE_EVERYONE_ID, FAKE_GUILD_ID, fakeClient, fakeGuild } from './helpers/fakeGuild.js';

const silent = new Logger({ level: 'silent', dir: null });
const GUILD = FAKE_GUILD_ID;
const BOT_ID = FAKE_BOT_ID;
const EVERYONE = FAKE_EVERYONE_ID;

const { client } = fakeClient();

function setup() {
  const db = new GameDatabase(':memory:');
  const fg = fakeGuild();
  const manager = new RoleChannelManager(fg.guild, client, db, silent);
  return { db, fg, manager };
}

describe('anonymousChannelName', () => {
  it('имя канала не содержит ни никнейма, ни ID — только случайный код', () => {
    const name = anonymousChannelName();
    expect(name).toMatch(/^роль-[0-9a-f]{6}$/);
    expect(name).not.toContain('ivan');
    expect(name).not.toContain('6909');
  });

  it('имена не повторяются', () => {
    const names = new Set(Array.from({ length: 200 }, () => anonymousChannelName()));
    expect(names.size).toBeGreaterThan(190);
  });
});

describe('RoleChannelManager: приватные каналы ролей', () => {
  it('создаёт канал, скрытый от @everyone и видимый игроку и боту', async () => {
    const { fg, manager, db } = setup();
    const channelId = await manager.postRole('111122226909', { embeds: [] });

    const channel = fg.createdChannels.find((c) => c.type === ChannelType.GuildText)!;
    expect(channel.id).toBe(channelId);
    // Анонимное имя: ни никнейма, ни ID игрока.
    expect(channel.name).toMatch(/^роль-[0-9a-f]{6}$/);
    expect(channel.name).not.toContain('111122226909');
    expect(channel.name).not.toContain('6909');

    const everyone = channel.overwrites.find((o) => o.id === EVERYONE)!;
    expect(everyone.deny).toContain(PermissionFlagsBits.ViewChannel);

    const player = channel.overwrites.find((o) => o.id === '111122226909')!;
    expect(player.allow).toContain(PermissionFlagsBits.ViewChannel);
    expect(player.deny).toContain(PermissionFlagsBits.SendMessages);

    const bot = channel.overwrites.find((o) => o.id === BOT_ID)!;
    expect(bot.allow).toContain(PermissionFlagsBits.SendMessages);
    expect(bot.allow).toContain(PermissionFlagsBits.EmbedLinks);

    // Другие игроки не получают никаких разрешений.
    expect(channel.overwrites).toHaveLength(3);
    expect(channel.sent).toHaveLength(1);
    expect(db.getRoleChannel(GUILD, '111122226909')).toBe(channelId);
    db.close();
  });

  it('переиспользует канал между выдачами (новый не создаётся)', async () => {
    const { fg, manager, db } = setup();
    const first = await manager.postRole('u1', { content: 'раз' });
    const second = await manager.postRole('u1', { content: 'два' });
    expect(second).toBe(first);
    const textChannels = fg.createdChannels.filter((c) => c.type === ChannelType.GuildText);
    expect(textChannels).toHaveLength(1);
    expect(textChannels[0]!.sent).toHaveLength(2);
    db.close();
  });

  it('категория создаётся один раз и используется для всех каналов', async () => {
    const { fg, manager, db } = setup();
    await manager.postRole('u1', { content: 'a' });
    await manager.postRole('u2', { content: 'b' });
    const categories = fg.createdChannels.filter((c) => c.type === ChannelType.GuildCategory);
    expect(categories).toHaveLength(1);
    expect(categories[0]!.name).toBe(ROLE_CATEGORY_NAME);
    const texts = fg.createdChannels.filter((c) => c.type === ChannelType.GuildText);
    expect(texts.every((c) => c.parent === categories[0]!.id)).toBe(true);
    db.close();
  });

  it('канал удалён вручную — создаётся заново', async () => {
    const { fg, manager, db } = setup();
    const first = await manager.postRole('u1', { content: 'a' });
    fg.removeChannel(first);
    const second = await manager.postRole('u1', { content: 'b' });
    expect(second).not.toBe(first);
    expect(db.getRoleChannel(GUILD, 'u1')).toBe(second);
    db.close();
  });

  it('API отклонил имя — бот пробует другое анонимное имя', async () => {
    const { fg, manager, db } = setup();
    fg.failNextTextCreates(2);
    const channelId = await manager.postRole('u1', { embeds: [] });
    const channel = fg.createdChannels.find((c) => c.id === channelId)!;
    expect(channel.name).toMatch(/^роль-[0-9a-f]{6}$/);
    expect(channel.name).not.toContain('u1');
    db.close();
  });

  it('нет прав на канал — ошибка с понятным текстом (для перехода на ЛС)', async () => {
    const { fg, manager, db } = setup();
    fg.failCreate(ChannelType.GuildText);
    await expect(manager.postRole('u1', { embeds: [] })).rejects.toThrow('не удалось создать приватный канал');
    db.close();
  });

  it('тема канала и причины в аудит-логе не раскрывают игрока', async () => {
    const { fg, manager, db } = setup();
    await manager.postRole('111122226909', { embeds: [] });
    await manager.postRole('111122226909', { embeds: [] }); // повторное применение прав

    expect(fg.topics.length).toBeGreaterThan(0);
    for (const topic of fg.topics) {
      expect(topic).toBe(ROLE_CHANNEL_TOPIC);
      expect(topic).not.toContain('111122226909');
      expect(topic.toLowerCase()).not.toContain('ivan');
    }
    expect(fg.createReasons.length).toBeGreaterThan(0);
    for (const reason of fg.createReasons) {
      expect(reason).not.toContain('111122226909');
      expect(reason.toLowerCase()).not.toContain('ivan');
    }
    db.close();
  });

  it('postToExisting не создаёт канал, если его нет', async () => {
    const { manager, db } = setup();
    const posted = await manager.postToExisting('u1', { content: 'отмена' });
    expect(posted).toBeNull();
    db.close();
  });

  it('cleanup удаляет каналы и категорию и чистит БД', async () => {
    const { fg, manager, db } = setup();
    const a = await manager.postRole('u1', { content: 'a' });
    const b = await manager.postRole('u2', { content: 'b' });
    expect(db.listRoleChannels(GUILD)).toHaveLength(2);
    expect(db.getRoleCategoryId(GUILD)).not.toBeNull();

    await manager.cleanup();

    expect(db.listRoleChannels(GUILD)).toHaveLength(0);
    expect(db.getRoleCategoryId(GUILD)).toBeNull();
    // Каналы удалены из «сервера».
    expect(fg.createdChannels.find((c) => c.id === a)).toBeUndefined();
    expect(fg.createdChannels.find((c) => c.id === b)).toBeUndefined();
    expect(fg.createdChannels.filter((c) => c.type === ChannelType.GuildCategory)).toHaveLength(0);
    db.close();
  });

  it('канал сделали публичным вручную — права восстанавливаются перед выдачей роли', async () => {
    const { fg, manager, db } = setup();
    const id = await manager.postRole('u1', { content: 'a' });
    const channel = fg.createdChannels.find((c) => c.id === id)!;
    // Админ «сломал» приватность: убрал запрет для @everyone.
    channel.overwrites = [{ id: EVERYONE, allow: [PermissionFlagsBits.ViewChannel] }];

    await manager.postRole('u1', { content: 'b' });

    expect(channel.securedCalls).toBe(1);
    const everyone = channel.overwrites.find((o) => o.id === EVERYONE)!;
    expect(everyone.deny).toContain(PermissionFlagsBits.ViewChannel);
    expect(channel.overwrites.find((o) => o.id === 'u1')).toBeDefined();
    expect(channel.sent).toHaveLength(2); // роль ушла в защищённый канал
    db.close();
  });

  it('права канала восстановить нельзя — роль в него НЕ пишется (уйдёт в ЛС)', async () => {
    const { fg, manager, db } = setup();
    const id = await manager.postRole('u1', { content: 'a' });
    fg.failSecure(id);

    await expect(manager.postRole('u1', { content: 'b' })).rejects.toThrow('Missing Permissions');
    const channel = fg.createdChannels.find((c) => c.id === id)!;
    expect(channel.sent).toHaveLength(1); // второе сообщение не отправлено
    db.close();
  });

  it('однофамильцы получают разные каналы, и по именам их не различить', async () => {
    const { fg, manager, db } = setup();
    const a = await manager.postRole('111111111111111111', { embeds: [] });
    const b = await manager.postRole('222222222222222222', { embeds: [] });
    expect(a).not.toBe(b);
    const names = fg.createdChannels.filter((c) => c.type === ChannelType.GuildText).map((c) => c.name);
    expect(names).toHaveLength(2);
    expect(names[0]).not.toBe(names[1]);
    for (const name of names) {
      expect(name).toMatch(/^роль-[0-9a-f]{6}$/);
      expect(name.toLowerCase()).not.toContain('ivan');
      expect(name).not.toContain('1111');
      expect(name).not.toContain('2222');
    }
    db.close();
  });

  it('cleanup идемпотентен и переживает уже удалённые каналы', async () => {
    const { fg, manager, db } = setup();
    const a = await manager.postRole('u1', { content: 'a' });
    fg.removeChannel(a);
    await manager.cleanup();
    await manager.cleanup();
    expect(db.listRoleChannels(GUILD)).toHaveLength(0);
    db.close();
  });
});
