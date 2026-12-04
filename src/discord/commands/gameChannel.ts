import {
  ChannelType,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildChannel,
} from 'discord.js';
import { commandAckEmbed } from '../embeds.js';
import { executeManagerOp, type AppContext } from './common.js';

export const data = new SlashCommandBuilder()
  .setName('game-channel')
  .setDescription('Выбрать текстовый канал для игровых объявлений (составы, старты, результаты)')
  .addChannelOption((option) =>
    option
      .setName('channel')
      .setDescription('Текстовый канал сервера для объявлений')
      .setRequired(true)
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
  )
  .setContexts(InteractionContextType.Guild);

export async function execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const channel = interaction.options.getChannel('channel', true) as GuildChannel;
  const guild = interaction.guild!;
  const me = guild.members.me;
  const permissions = me ? channel.permissionsFor(me) : null;

  if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
    await interaction.editReply({
      embeds: [
        commandAckEmbed({
          ok: false,
          message:
            `У бота нет прав писать в ${channel}. Выдайте ему **View Channel**, **Send Messages** и **Embed Links** ` +
            'в этом канале и повторите команду.',
        }),
      ],
    });
    return;
  }

  await executeManagerOp(interaction, ctx, (manager) => manager.setAnnouncementChannel(channel.id, `${channel}`));
}
