import { InteractionContextType, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { executeManagerOp, type AppContext } from './common.js';

export const data = new SlashCommandBuilder()
  .setName('game-sheriff')
  .setDescription('Включить или выключить режим шерифа (по умолчанию выключен)')
  .addStringOption((option) =>
    option
      .setName('mode')
      .setDescription('Режим шерифа')
      .setRequired(true)
      .addChoices({ name: 'on — включить шерифа', value: 'on' }, { name: 'off — выключить шерифа', value: 'off' }),
  )
  .setContexts(InteractionContextType.Guild);

export async function execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const mode = interaction.options.getString('mode', true);
  await executeManagerOp(interaction, ctx, (manager) => manager.setSheriffEnabled(mode === 'on'));
}
