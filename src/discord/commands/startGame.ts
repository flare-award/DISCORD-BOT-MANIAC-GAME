import { InteractionContextType, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { executeManagerOp, type AppContext } from './common.js';

export const data = new SlashCommandBuilder()
  .setName('start_game')
  .setDescription('Запустить первый или следующий раунд игры «Маньяк»')
  .setContexts(InteractionContextType.Guild);

export async function execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  await executeManagerOp(interaction, ctx, (manager) => manager.startRound());
}
