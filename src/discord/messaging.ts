import { PermissionFlagsBits, type Client, type Guild, type SendableChannels } from 'discord.js';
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

  private async send(embed: ReturnType<typeof noticeEmbed>): Promise<void> {
    const channel = await this.resolveChannel();
    await channel.send({ embeds: [embed] });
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
    await this.send(preparingEmbed(data));
  }

  async announceRoundActive(data: RoundActiveAnnouncement): Promise<void> {
    await this.send(roundActiveEmbed(data));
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
}
