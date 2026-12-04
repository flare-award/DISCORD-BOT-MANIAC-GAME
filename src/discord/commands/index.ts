import type { ChatInputCommandInteraction, SlashCommandBuilder, SlashCommandOptionsOnlyBuilder, SlashCommandSubcommandsOnlyBuilder } from 'discord.js';
import type { AppContext } from './common.js';
import * as game from './game.js';
import * as gameChannel from './gameChannel.js';
import * as gameManiacWin from './gameManiacWin.js';
import * as gameSheriff from './gameSheriff.js';
import * as gameStatus from './gameStatus.js';
import * as gameSurvivorsWin from './gameSurvivorsWin.js';
import * as gameTime from './gameTime.js';
import * as restartGame from './restartGame.js';
import * as startGame from './startGame.js';

export type CommandData = SlashCommandBuilder | SlashCommandOptionsOnlyBuilder | SlashCommandSubcommandsOnlyBuilder;

export interface Command {
  data: CommandData;
  execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void>;
}

export const commands: Command[] = [
  game,
  startGame,
  restartGame,
  gameTime,
  gameSheriff,
  gameManiacWin,
  gameSurvivorsWin,
  gameChannel,
  gameStatus,
];

export const commandMap = new Map<string, Command>(commands.map((command) => [command.data.name, command]));
