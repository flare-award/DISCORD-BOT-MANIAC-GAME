import { randomBytes } from 'node:crypto';
import {
  ChannelType,
  PermissionFlagsBits,
  type CategoryChannel,
  type Client,
  type Guild,
  type MessageCreateOptions,
  type OverwriteResolvable,
  type TextChannel,
} from 'discord.js';
import type { GameDatabase } from '../db/database.js';
import type { Logger } from '../logger.js';

/** Название категории, в которой живут приватные каналы ролей. */
export const ROLE_CATEGORY_NAME = '🎮 Maniac Game — роли';

/** Тема канала: без имён и ID — её видно в настройках канала. */
export const ROLE_CHANNEL_TOPIC =
  'Приватный канал вашей роли в игре «Маньяк». Виден только вам и боту. Удаляется после раунда.';

/** Причины в аудит-логе Discord: без имён и ID игроков. */
const AUDIT_CREATE = 'Maniac Game: приватный канал роли';
const AUDIT_SECURE = 'Maniac Game: права приватного канала роли';

/** DiscordAPIError 10003 Unknown Channel — канал удалён вручную. */
function isUnknownChannel(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: number }).code === 10003;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Анонимное имя канала: `роль-<случайный код>`.
 * Ни никнейма, ни ID игрока — по имени канала нельзя понять, чья это роль.
 */
export function anonymousChannelName(): string {
  return `роль-${randomBytes(3).toString('hex')}`;
}

/**
 * Приватные каналы выдачи ролей: по одному на игрока.
 *
 * Канал виден ТОЛЬКО этому игроку и боту (@everyone — View Channel запрещён).
 * Имя канала анонимное (`роль-a3f9c1`), в теме и причинах аудит-лога тоже нет имён.
 * Канал живёт до конца раунда, затем удаляется вместе с категорией.
 *
 * Важное ограничение Discord: участники с правом Administrator видят любые каналы —
 * скрыть от них невозможно. Обычные игроки канал не видят и не знают о его существовании.
 */
export class RoleChannelManager {
  constructor(
    private readonly guild: Guild,
    private readonly client: Client,
    private readonly db: GameDatabase,
    private readonly logger: Logger,
  ) {}

  private get botId(): string {
    const id = this.client.user?.id;
    if (!id) throw new Error('Клиент Discord ещё не готов.');
    return id;
  }

  private overwrites(userId?: string): OverwriteResolvable[] {
    const overwrites: OverwriteResolvable[] = [
      {
        id: this.guild.roles.everyone.id,
        deny: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages],
      },
      {
        id: this.botId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageChannels,
        ],
      },
    ];
    if (userId) {
      overwrites.push({
        id: userId,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
        deny: [PermissionFlagsBits.SendMessages],
      });
    }
    return overwrites;
  }

  /** Категория для каналов ролей (создаётся один раз, ID хранится в БД). */
  private async ensureCategory(): Promise<CategoryChannel | null> {
    const storedId = this.db.getRoleCategoryId(this.guild.id);
    if (storedId) {
      const existing = await this.guild.channels.fetch(storedId).catch(() => null);
      if (existing && existing.type === ChannelType.GuildCategory) return existing as CategoryChannel;
      this.db.clearRoleCategoryId(this.guild.id);
    }
    try {
      const category = await this.guild.channels.create({
        name: ROLE_CATEGORY_NAME,
        type: ChannelType.GuildCategory,
        permissionOverwrites: this.overwrites(),
        reason: 'Maniac Game: категория приватных каналов ролей',
      });
      this.db.saveRoleCategoryId(this.guild.id, category.id);
      return category;
    } catch (error) {
      // Категория не обязательна — каналы можно создать и в корне сервера.
      this.logger.warn(`Не удалось создать категорию каналов ролей: ${errorText(error)}`);
      return null;
    }
  }

  /**
   * Заново применяет права канала перед каждой выдачей роли.
   * Если кто-то вручную сделал канал публичным — роль в него не попадёт:
   * права восстанавливаются, а при ошибке выдача уходит в резервное ЛС.
   */
  private async secure(channel: TextChannel, userId: string): Promise<void> {
    await channel.permissionOverwrites.set(this.overwrites(userId), AUDIT_SECURE);
  }

  /** Свободное анонимное имя: случайный код, не занятый другим каналом сервера. */
  private pickChannelName(): string {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const name = anonymousChannelName();
      const taken = this.guild.channels.cache.some((channel) => channel?.name === name);
      if (!taken) return name;
    }
    // Крайне маловероятно: 8 совпадений подряд. Добавляем энтропии.
    return `роль-${randomBytes(6).toString('hex')}`;
  }

  /** Существующий канал игрока или новый. Бросает ошибку, если создать нельзя. */
  private async ensureChannel(userId: string): Promise<TextChannel> {
    const storedId = this.db.getRoleChannel(this.guild.id, userId);
    if (storedId) {
      const existing = await this.guild.channels.fetch(storedId).catch((error) => {
        if (isUnknownChannel(error)) return null;
        throw error;
      });
      if (existing && existing.type === ChannelType.GuildText) {
        await this.secure(existing as TextChannel, userId);
        return existing as TextChannel;
      }
      this.db.deleteRoleChannel(this.guild.id, userId);
    }

    const category = await this.ensureCategory();

    const create = async (name: string): Promise<TextChannel> =>
      (await this.guild.channels.create({
        name,
        type: ChannelType.GuildText,
        parent: category?.id ?? null,
        topic: ROLE_CHANNEL_TOPIC,
        permissionOverwrites: this.overwrites(userId),
        reason: AUDIT_CREATE,
      })) as TextChannel;

    let channel: TextChannel | null = null;
    let lastError: unknown = null;
    // Имя анонимное и случайное; если API его не принял — пробуем другое.
    for (let attempt = 0; attempt < 3 && !channel; attempt += 1) {
      const name = this.pickChannelName();
      try {
        channel = await create(name);
      } catch (error) {
        lastError = error;
        this.logger.warn(`Не удалось создать канал роли: ${errorText(error)}. Пробую другое имя.`);
      }
    }
    if (!channel) {
      throw new Error(`не удалось создать приватный канал: ${errorText(lastError)}`);
    }

    this.db.saveRoleChannel(this.guild.id, userId, channel.id);
    this.logger.info(`Создан приватный канал роли ${channel.id} для игрока ${userId}`);
    return channel;
  }

  /** Публикует роль в приватном канале игрока. Возвращает ID канала. */
  async postRole(userId: string, message: MessageCreateOptions): Promise<string> {
    const channel = await this.ensureChannel(userId);
    await channel.send(message);
    return channel.id;
  }

  /** Публикует сообщение в уже существующем канале игрока (без создания нового). */
  async postToExisting(userId: string, message: MessageCreateOptions): Promise<string | null> {
    const storedId = this.db.getRoleChannel(this.guild.id, userId);
    if (!storedId) return null;
    const channel = await this.guild.channels.fetch(storedId).catch(() => null);
    if (!channel || channel.type !== ChannelType.GuildText) return null;
    await this.secure(channel as TextChannel, userId);
    await (channel as TextChannel).send(message);
    return channel.id;
  }

  /** Удаляет все приватные каналы ролей и категорию (при /restart_game). */
  async cleanup(): Promise<void> {
    const channels = this.db.listRoleChannels(this.guild.id);
    for (const { channelId } of channels) {
      try {
        const channel = await this.guild.channels.fetch(channelId).catch(() => null);
        if (channel) await channel.delete('Maniac Game: сброс игровой сессии');
      } catch (error) {
        this.logger.warn(`Не удалось удалить канал роли ${channelId}: ${errorText(error)}`);
      }
    }
    this.db.clearRoleChannels(this.guild.id);

    const categoryId = this.db.getRoleCategoryId(this.guild.id);
    if (categoryId) {
      try {
        const category = await this.guild.channels.fetch(categoryId).catch(() => null);
        if (category) await category.delete('Maniac Game: сброс игровой сессии');
      } catch (error) {
        this.logger.warn(`Не удалось удалить категорию каналов ролей: ${errorText(error)}`);
      }
      this.db.clearRoleCategoryId(this.guild.id);
    }
    if (channels.length > 0) {
      this.logger.info(`Удалено приватных каналов ролей: ${channels.length}`);
    }
  }
}
