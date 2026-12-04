import { ChannelType, InteractionContextType, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { commandAckEmbed } from '../embeds.js';
import { executeManagerOp, type AppContext } from './common.js';

export const data = new SlashCommandBuilder()
  .setName('game')
  .setDescription('Подключить бота к вашему голосовому каналу и открыть игровую сессию')
  .setContexts(InteractionContextType.Guild);

export async function execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const guild = interaction.guild!;
  const member = await guild.members.fetch(interaction.user.id).catch(() => null);
  const voiceChannel = member?.voice.channel;

  if (!voiceChannel) {
    await interaction.editReply({
      embeds: [
        commandAckEmbed({
          ok: false,
          message: 'Вы не находитесь в голосовом канале. Зайдите в голосовой канал сервера и повторите `/game`.',
        }),
      ],
    });
    return;
  }
  if (voiceChannel.type !== ChannelType.GuildVoice) {
    await interaction.editReply({
      embeds: [
        commandAckEmbed({
          ok: false,
          message: 'Нужен обычный голосовой канал. Stage-каналы не поддерживаются.',
        }),
      ],
    });
    return;
  }

  await executeManagerOp(interaction, ctx, (manager) => manager.joinSession(voiceChannel.id, voiceChannel.name));
}
