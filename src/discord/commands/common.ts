import { MessageFlags, type ChatInputCommandInteraction, type Client } from 'discord.js';
import type { AppConfig } from '../../config.js';
import type { GameDatabase } from '../../db/database.js';
import type { GameManager } from '../../game/gameManager.js';
import type { Logger } from '../../logger.js';
import type { CommandResult } from '../../types.js';
import { busyEmbed, commandAckEmbed, internalErrorEmbed } from '../embeds.js';
import type { GameHub } from '../hub.js';

export interface AppContext {
  client: Client;
  config: AppConfig;
  db: GameDatabase;
  logger: Logger;
  hub: GameHub;
}

/**
 * Общий исполнитель команд управления.
 * Предполагается, что interaction уже отложен (deferReply, ephemeral).
 * Защита от повторного выполнения: если менеджер занят — понятный отказ.
 */
export async function executeManagerOp(
  interaction: ChatInputCommandInteraction,
  ctx: AppContext,
  op: (manager: GameManager) => Promise<CommandResult> | null,
): Promise<void> {
  const guild = interaction.guild;
  if (!guild) {
    await interaction.editReply({ embeds: [internalErrorEmbed()] });
    return;
  }
  const manager = ctx.hub.forGuild(guild);
  manager.noteCommandChannel(interaction.channelId);

  const promise = op(manager);
  if (promise === null) {
    await interaction.editReply({ embeds: [busyEmbed()] });
    return;
  }
  try {
    const result = await promise;
    await interaction.editReply({ embeds: [commandAckEmbed(result)] });
  } catch (error) {
    ctx.logger.error(`Ошибка выполнения команды /${interaction.commandName}`, error);
    await interaction.editReply({ embeds: [internalErrorEmbed()] });
  }
}

export const EPHEMERAL = { flags: MessageFlags.Ephemeral } as const;
