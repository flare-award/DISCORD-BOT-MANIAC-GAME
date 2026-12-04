import { PermissionFlagsBits, type Client, type Guild, type SendableChannels } from 'discord.js';
import type { Logger } from '../logger.js';
import type { MessagingPort } from '../game/ports.js';
import type {
  InitialRosterAnnouncement,
  NoticeAnnouncement,
  PreparingAnnouncement,
  ResultAnnouncement,
  RoleDmInfo,
  RosterUpdateAnnouncement,
  RoundActiveAnnouncement,
} from '../types.js';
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

  async sendRoleDM(userId: string, info: RoleDmInfo): Promise<boolean> {
    try {
      const user = await this.client.users.fetch(userId);
      await user.send({ embeds: [roleEmbed(info)] });
      return true;
    } catch (error) {
      // Чаще всего это DiscordAPIError 50007: Cannot send messages to this user.
      this.logger.warn(`Не удалось отправить ЛС с ролью пользователю ${userId}`, error);
      return false;
    }
  }

  async sendRoundCancelledDM(userId: string, info: RoleDmInfo): Promise<void> {
    try {
      const user = await this.client.users.fetch(userId);
      await user.send({ embeds: [roundCancelledEmbed(info)] });
    } catch (error) {
      this.logger.warn(`Не удалось отправить ЛС об отмене раунда пользователю ${userId}`, error);
    }
  }
}
