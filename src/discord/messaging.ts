import { PermissionFlagsBits, type Client, type Guild, type Message, type SendableChannels } from 'discord.js';
import type { GameDatabase, RoundMessageKind } from '../db/database.js';
import type { Logger } from '../logger.js';
import type { MessagingPort } from '../game/ports.js';
import type {
  InitialRosterAnnouncement,
  NoticeAnnouncement,
  PreparingAnnouncement,
  ResultAnnouncement,
  RoleAssignmentInfo,
  RoleDeliveryResult,
  RosterUpdateAnnouncement,
  RoundActiveAnnouncement,
} from '../types.js';
import type { RoleChannelManager } from './roleChannels.js';
import {
  initialRosterEmbed,
  noticeEmbed,
  preparingEmbed,
  resultEmbed,
  roleEmbed,
  rosterUpdateEmbed,
  roundActiveEmbed,
  roundCancelledEmbed,
  sessionResetEmbed,
} from './embeds.js';

/**
 * Отправка публичных объявлений в выбранный канал и ЛС с ролями.
 * Цель объявлений: /game-channel → канал последней команды → системный канал сервера.
 */
export class DiscordMessaging implements MessagingPort {
  constructor(
    private readonly guild: Guild,
    private readonly client: Client,
    private readonly logger: Logger,
    private readonly getTarget: () => string | null,
    private readonly getVoiceChannelId: () => string | null,
    private readonly roleChannels: RoleChannelManager,
    private readonly db: GameDatabase,
  ) {}

  private async resolveChannel(): Promise<SendableChannels> {
    const targetId = this.getTarget();
    let channel = targetId ? await this.guild.channels.fetch(targetId).catch(() => null) : null;
    if (!channel) {
      channel = this.guild.systemChannel;
    }
    if (!channel || !channel.isSendable()) {
      throw new Error('Канал объявлений недоступен. Задайте текстовый канал командой /game-channel.');
    }
    const me = this.guild.members.me;
    const permissions = me ? channel.permissionsFor(me) : null;
    if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
      throw new Error('У бота нет прав View Channel / Send Messages / Embed Links в канале объявлений.');
    }
    return channel;
  }

  private async send(embed: ReturnType<typeof noticeEmbed>): Promise<Message> {
    const channel = await this.resolveChannel();
    return await channel.send({ embeds: [embed] });
  }

  /** Отправляет объявление этапа и запоминает его для последующего удаления. */
  private async sendTracked(kind: RoundMessageKind, embed: ReturnType<typeof noticeEmbed>): Promise<void> {
    const message = await this.send(embed);
    this.db.saveRoundMessage(this.guild.id, kind, message.channelId, message.id);
  }

  /**
   * Удаляет своё сообщение этапа. Никогда не бросает: уборка не должна ломать игру.
   * Запись в БД снимается в любом случае — чтобы не пытаться удалить вечно.
   */
  private async deleteTracked(kind: RoundMessageKind): Promise<void> {
    const ref = this.db.getRoundMessage(this.guild.id, kind);
    if (!ref) return;
    this.db.deleteRoundMessage(this.guild.id, kind);
    try {
      const channel = await this.guild.channels.fetch(ref.channelId).catch(() => null);
      if (!channel || !channel.isTextBased()) return;
      const message = await channel.messages.fetch(ref.messageId);
      await message.delete();
      this.logger.info(`Удалено объявление этапа «${kind}» (${ref.messageId})`);
    } catch (error) {
      const code = (error as { code?: number } | null)?.code;
      // 10008 Unknown Message / 10003 Unknown Channel — уже удалено вручную, это норма.
      if (code === 10008 || code === 10003) {
        this.logger.info(`Объявление этапа «${kind}» уже удалено — пропускаю.`);
        return;
      }
      this.logger.warn(
        `Не удалось удалить объявление этапа «${kind}» (${ref.messageId}): ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async announceInitialRoster(data: InitialRosterAnnouncement): Promise<void> {
    const voiceChannelId = this.getVoiceChannelId();
    const voiceChannelName = voiceChannelId
      ? (this.guild.channels.cache.get(voiceChannelId)?.name ?? null)
      : null;
    await this.send(initialRosterEmbed({ ...data, voiceChannelName }));
  }

  async announceRosterUpdate(data: RosterUpdateAnnouncement): Promise<void> {
    await this.send(rosterUpdateEmbed(data));
  }

  async announcePreparing(data: PreparingAnnouncement): Promise<void> {
    // На случай повторного старта: старое объявление подготовки не должно остаться висеть.
    await this.deleteTracked('preparing');
    await this.sendTracked('preparing', preparingEmbed(data));
  }

  async announceRoundActive(data: RoundActiveAnnouncement): Promise<void> {
    await this.deleteTracked('round_active');
    await this.sendTracked('round_active', roundActiveEmbed(data));
  }

  async deletePreparingAnnouncement(): Promise<void> {
    await this.deleteTracked('preparing');
  }

  async deleteRoundStartAnnouncement(): Promise<void> {
    await this.deleteTracked('round_active');
  }

  async announceResult(data: ResultAnnouncement): Promise<void> {
    await this.send(resultEmbed(data));
  }

  async announceSessionReset(): Promise<void> {
    await this.send(sessionResetEmbed());
  }

  async announceNotice(data: NoticeAnnouncement): Promise<void> {
    await this.send(noticeEmbed(data));
  }

  /**
   * Выдача роли: приватный канал на сервере → при неудаче резервное ЛС.
   * Приватность: канал виден только игроку и боту, публично роль не раскрывается.
   */
  async deliverRole(userId: string, playerName: string, info: RoleAssignmentInfo): Promise<RoleDeliveryResult> {
    const embed = roleEmbed(info);

    try {
      const channelId = await this.roleChannels.postRole(userId, playerName, {
        // Упоминание даёт игроку уведомление о новой роли.
        content: `<@${userId}>`,
        embeds: [embed],
      });
      return { ok: true, via: 'private_channel', channelId };
    } catch (error) {
      const channelError = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Приватный канал роли для ${userId} недоступен (${channelError}). Пробую резервное ЛС.`,
      );
      try {
        const user = await this.client.users.fetch(userId);
        await user.send({ embeds: [embed] });
        this.logger.info(`Роль выдана через резервное ЛС игроку ${userId}`);
        return { ok: true, via: 'dm', channelId: null };
      } catch (dmError) {
        // Чаще всего DiscordAPIError 50007: Cannot send messages to this user.
        const dmText = dmError instanceof Error ? dmError.message : String(dmError);
        this.logger.warn(`Резервное ЛС игроку ${userId} тоже не доставлено: ${dmText}`);
        return { ok: false, via: null, error: `канал: ${channelError}; ЛС: ${dmText}` };
      }
    }
  }

  async deliverRoundCancellation(userId: string, playerName: string, info: RoleAssignmentInfo): Promise<void> {
    const embed = roundCancelledEmbed(info);
    try {
      const posted = await this.roleChannels.postToExisting(userId, {
        content: `<@${userId}>`,
        embeds: [embed],
      });
      if (posted) return;
    } catch (error) {
      this.logger.warn(`Не удалось сообщить об отмене в канал игрока ${playerName}`, error);
    }
    try {
      const user = await this.client.users.fetch(userId);
      await user.send({ embeds: [embed] });
    } catch (error) {
      this.logger.warn(`Не удалось отправить ЛС об отмене раунда пользователю ${userId}`, error);
    }
  }

  async cleanupRoleChannels(): Promise<void> {
    await this.roleChannels.cleanup();
  }

  /** Полная уборка следов раунда: объявления этапов + приватные каналы ролей. */
  async cleanupRoundArtifacts(): Promise<void> {
    await this.deleteTracked('preparing');
    await this.deleteTracked('round_active');
    await this.roleChannels.cleanup();
  }
}
