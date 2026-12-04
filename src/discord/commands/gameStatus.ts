import { InteractionContextType, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { busyEmbed, internalErrorEmbed, statusEmbed } from '../embeds.js';
import type { AppContext } from './common.js';

export const data = new SlashCommandBuilder()
  .setName('game-status')
  .setDescription('Показать текущее состояние игры, настройки и статистику (видно только вам)')
  .setContexts(InteractionContextType.Guild);

export async function execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const guild = interaction.guild!;
  const manager = ctx.hub.forGuild(guild);
  manager.noteCommandChannel(interaction.channelId);

  const promise = manager.getStatus();
  if (promise === null) {
    await interaction.editReply({ embeds: [busyEmbed()] });
    return;
  }
  try {
    const snapshot = await promise;
    const totals = ctx.db.getGuildTotals(guild.id);
    await interaction.editReply({ embeds: [statusEmbed(snapshot, totals)] });
  } catch (error) {
    ctx.logger.error('Ошибка команды /game-status', error);
    await interaction.editReply({ embeds: [internalErrorEmbed()] });
  }
}
