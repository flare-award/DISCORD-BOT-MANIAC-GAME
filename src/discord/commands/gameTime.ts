import { InteractionContextType, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { MAX_ROUND_MINUTES, MIN_ROUND_MINUTES } from '../../constants.js';
import { executeManagerOp, type AppContext } from './common.js';

export const data = new SlashCommandBuilder()
  .setName('game-time')
  .setDescription('Изменить длительность следующих раундов (по умолчанию 12 минут)')
  .addIntegerOption((option) =>
    option
      .setName('minutes')
      .setDescription(`Длительность раунда в минутах (${MIN_ROUND_MINUTES}–${MAX_ROUND_MINUTES})`)
      .setRequired(true)
      .setMinValue(MIN_ROUND_MINUTES)
      .setMaxValue(MAX_ROUND_MINUTES),
  )
  .setContexts(InteractionContextType.Guild);

export async function execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const minutes = interaction.options.getInteger('minutes', true);
  await executeManagerOp(interaction, ctx, (manager) => manager.setRoundMinutes(minutes));
}
