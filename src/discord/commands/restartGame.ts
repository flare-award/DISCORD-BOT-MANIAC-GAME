import { InteractionContextType, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { executeManagerOp, type AppContext } from './common.js';

export const data = new SlashCommandBuilder()
  .setName('restart_game')
  .setDescription('Сброс сессии: таймеры, номер раунда, история маньяков, счёт, состав, каналы ролей')
  .setContexts(InteractionContextType.Guild);

export async function execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  await executeManagerOp(interaction, ctx, (manager) => manager.restartSession());
}
