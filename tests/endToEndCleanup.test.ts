import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameDatabase } from '../src/db/database.js';
import { DiscordMessaging } from '../src/discord/messaging.js';
import { RoleChannelManager } from '../src/discord/roleChannels.js';
import { GameManager } from '../src/game/gameManager.js';
import { Logger } from '../src/logger.js';
import { GameState } from '../src/types.js';
import { FAKE_EVERYONE_ID, fakeClient, fakeGuild } from './helpers/fakeGuild.js';
import { FakeSounds, FakeVoice, participant, VOICE_CHANNEL_ID } from './helpers/harness.js';

const silent = new Logger({ level: 'silent', dir: null });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/**
 * Сквозной тест с НАСТОЯЩИМИ Discord-адаптерами (DiscordMessaging + RoleChannelManager)
 * и настоящей SQLite: фейковые только голос, звуки и сам «сервер Discord».
 */
function setup() {
  const db = new GameDatabase(':memory:');
  const fg = fakeGuild();
  const fc = fakeClient();
  const announceId = fg.addAnnouncementChannel();
  const roleChannels = new RoleChannelManager(fg.guild, fc.client, db, silent);
  const voice = new FakeVoice();
  voice.humans = [participant('100000000000000001', 'Ivan'), participant('200000000000000002', 'Petr')];
  const sounds = new FakeSounds();
  let voiceChannelId: string | null = null;

  const manager = new GameManager({
    guildId: fg.guild.id,
    guildName: 'нодбин жоски',
    db,
    voice,
    sounds,
    messaging: null as never, // подставим ниже: нужен manager для getAnnouncementTarget
    logger: silent,
    preparationSeconds: 60,
    defaultRoundMinutes: 12,
    rng: () => 0,
  });

  const messaging = new DiscordMessaging(
    fg.guild,
    fc.client,
    silent,
    () => manager.getAnnouncementTarget() ?? announceId,
    () => voiceChannelId,
    roleChannels,
    db,
  );
  // Подменяем порт сообщений настоящим адаптером.
  (manager as unknown as { deps: { messaging: DiscordMessaging } }).deps.messaging = messaging;

  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    await manager.whenIdle();
  };

  const roleChannelList = () =>
    fg.createdChannels.filter((c) => c.type === ChannelType.GuildText && c.id !== announceId);
  const categories = () => fg.createdChannels.filter((c) => c.type === ChannelType.GuildCategory);
  const announceMessages = () => fg.messagesOf(announceId);

  return { db, fg, fc, manager, voice, sounds, announceId, advance, roleChannelList, categories, announceMessages, setVoice: (id: string | null) => { voiceChannelId = id; } };
}

describe('Сквозной цикл с реальными адаптерами: выдача роли и автоочистка', () => {
  it('/game → подготовка → роль в приватный канал → победа → всё убрано', async () => {
    const h = setup();
    h.setVoice(VOICE_CHANNEL_ID);

    // 1. /game
    const join = await h.manager.joinSession(VOICE_CHANNEL_ID, 'Игровой канал');
    expect(join?.ok).toBe(true);

    // 2. /start_game — объявление подготовки живёт
    const start = await h.manager.startRound();
    expect(start?.ok).toBe(true);
    expect(h.sounds.plays).toContain('game_start');
    // Последнее живое объявление — подготовка (перед ним опубликован состав).
    const preparingMessage = h.announceMessages().filter((m) => !m.deleted).at(-1);
    expect(preparingMessage).toBeDefined();
    expect(h.db.getRoundMessage(h.fg.guild.id, 'preparing')?.messageId).toBe(preparingMessage!.id);

    // 3. Подготовка прошла — роль в приватном канале, объявление подготовки удалено
    await h.advance(60_000);
    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_ACTIVE);
    expect(preparingMessage!.deleted).toBe(true);

    const roleChannels = h.roleChannelList();
    expect(roleChannels).toHaveLength(1);
    const roleChannel = roleChannels[0]!;
    // Имя канала анонимное: ни никнейма, ни ID игрока.
    expect(roleChannel.name).toMatch(/^роль-[0-9a-f]{6}$/);
    expect(roleChannel.name.toLowerCase()).not.toContain('ivan');
    expect(roleChannel.name).not.toContain('100000000000000001');
    expect(roleChannel.sent[0]!.content).toBeUndefined(); // без упоминания игрока
    expect(roleChannel.sent).toHaveLength(1);
    const roleEmbed = roleChannel.sent[0]!.embeds![0] as { data: { title?: string } };
    expect(roleEmbed.data.title).toContain('МАНЬЯК');
    // Приватность: @everyone не видит, игрок видит, писать нельзя.
    expect(roleChannel.overwrites.find((o) => o.id === FAKE_EVERYONE_ID)!.deny).toContain(
      PermissionFlagsBits.ViewChannel,
    );
    expect(roleChannel.overwrites.find((o) => o.id === '100000000000000001')!.allow).toContain(
      PermissionFlagsBits.ViewChannel,
    );
    expect(h.categories()).toHaveLength(1);
    // В ЛС ничего не ушло.
    expect(h.fc.dmFor('100000000000000001')).toHaveLength(0);

    const roundMessage = h.announceMessages().filter((m) => !m.deleted).at(-1);
    expect(roundMessage).toBeDefined();
    expect(h.db.getRoundMessage(h.fg.guild.id, 'round_active')?.messageId).toBe(roundMessage!.id);

    // 4. Победа маньяка — результат остаётся, старт раунда и каналы ролей удалены
    const win = await h.manager.declareWin('maniac');
    expect(win?.ok).toBe(true);
    expect(h.sounds.plays).toContain('maniac_win');

    expect(roundMessage!.deleted).toBe(true);
    expect(h.roleChannelList()).toHaveLength(0);
    expect(h.categories()).toHaveLength(0);
    expect(h.db.listRoleChannels(h.fg.guild.id)).toHaveLength(0);
    expect(h.db.getRoleCategoryId(h.fg.guild.id)).toBeNull();
    expect(h.db.getRoundMessage(h.fg.guild.id, 'preparing')).toBeNull();
    expect(h.db.getRoundMessage(h.fg.guild.id, 'round_active')).toBeNull();

    // Результат и состав остались в канале объявлений.
    const live = h.announceMessages().filter((m) => !m.deleted);
    expect(live.length).toBeGreaterThanOrEqual(2); // состав + результат
    const resultEmbed = live[live.length - 1]!.embeds![0] as { data: { title?: string } };
    expect(resultEmbed.data.title).toContain('МАНЬЯК');

    // 5. Следующий раунд создаёт канал заново
    await h.manager.startRound();
    await h.advance(60_000);
    expect(h.roleChannelList()).toHaveLength(1);
    // Маньяк не повторяется, а имя канала снова анонимное и другое.
    const secondChannel = h.roleChannelList()[0]!;
    expect(secondChannel.name).toMatch(/^роль-[0-9a-f]{6}$/);
    expect(secondChannel.name).not.toBe(roleChannel.name);
    const secondEmbed = secondChannel.sent[0]!.embeds![0] as { data: { title?: string } };
    expect(secondEmbed.data.title).toContain('МАНЬЯК');
    expect(h.db.getUserStats(h.fg.guild.id, '200000000000000002')?.maniacCount).toBe(1);
    const after = await h.manager.getStatus();
    expect(after?.state).toBe(GameState.ROUND_ACTIVE);
    expect(after?.roundNumber).toBe(2);
    h.db.close();
  });

  it('таймер истёк — автопобеда выживших и полная уборка', async () => {
    const h = setup();
    await h.manager.joinSession(VOICE_CHANNEL_ID, 'Игровой канал');
    await h.manager.startRound();
    await h.advance(60_000);
    expect(h.roleChannelList()).toHaveLength(1);

    await h.advance(12 * 60_000);

    const status = await h.manager.getStatus();
    expect(status?.state).toBe(GameState.ROUND_FINISHED);
    expect(h.sounds.plays).toContain('survivors_win');
    expect(h.roleChannelList()).toHaveLength(0);
    expect(h.categories()).toHaveLength(0);
    expect(h.announceMessages().filter((m) => !m.deleted).length).toBeGreaterThanOrEqual(2);
    h.db.close();
  });

  it('/restart_game во время раунда убирает канал роли, категорию и сообщение старта', async () => {
    const h = setup();
    await h.manager.joinSession(VOICE_CHANNEL_ID, 'Игровой канал');
    await h.manager.startRound();
    await h.advance(60_000);
    expect(h.roleChannelList()).toHaveLength(1);

    await h.manager.restartSession();

    expect(h.roleChannelList()).toHaveLength(0);
    expect(h.categories()).toHaveLength(0);
    expect(h.db.getRoundMessage(h.fg.guild.id, 'round_active')).toBeNull();
    const status = await h.manager.getStatus();
    expect(status?.roundNumber).toBe(0);
    expect(status?.maniacHistoryCount).toBe(0);
    h.db.close();
  });
});
