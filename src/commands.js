import { SlashCommandBuilder } from 'discord.js';

export const commandDefinitions = [
  new SlashCommandBuilder()
    .setName('echo')
    .setDescription('Включить или выключить прозрачное текстовое эхо')
    .addStringOption((option) =>
      option
        .setName('mode')
        .setDescription('Режим текстового эха')
        .setRequired(true)
        .addChoices(
          { name: 'on — включить', value: 'on' },
          { name: 'off — выключить', value: 'off' },
          { name: 'status — показать статус', value: 'status' },
        ),
    ),
  new SlashCommandBuilder()
    .setName('voice')
    .setDescription('Управление голосовым эхо с явным уведомлением')
    .addStringOption((option) =>
      option
        .setName('mode')
        .setDescription('Режим голосового эха')
        .setRequired(true)
        .addChoices(
          { name: 'on — разрешить голосовой режим', value: 'on' },
          { name: 'off — выключить голосовой режим', value: 'off' },
          { name: 'status — показать статус', value: 'status' },
        ),
    ),
  new SlashCommandBuilder()
    .setName('voice-consent')
    .setDescription('Согласие Izumrudik на повторение его речи')
    .addStringOption((option) =>
      option
        .setName('mode')
        .setDescription('Выдать или отозвать согласие')
        .setRequired(true)
        .addChoices(
          { name: 'on — дать согласие', value: 'on' },
          { name: 'off — отозвать согласие', value: 'off' },
          { name: 'status — показать статус', value: 'status' },
        ),
    ),
  new SlashCommandBuilder().setName('join').setDescription('Подключить бота к голосовому каналу Izumrudik'),
  new SlashCommandBuilder().setName('leave').setDescription('Отключить бота от голосового канала'),
  new SlashCommandBuilder().setName('status').setDescription('Показать состояние Izumrudik Echo'),
];

export const commandData = commandDefinitions.map((command) => command.toJSON());
