import { InteractionContextType, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { executeManagerOp, type AppContext } from './common.js';

export const data = new SlashCommandBuilder()
  .setName('game-maniac-win')
  .setDescription('Объявить победу маньяка в текущем раунде')
  .setContexts(InteractionContextType.Guild);

export async function execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  await executeManagerOp(interaction, ctx, (manager) => manager.declareWin('maniac'));
}
