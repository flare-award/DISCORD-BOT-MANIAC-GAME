import {
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  Partials,
  PermissionsBitField,
  ChannelType,
} from 'discord.js';
import { readConfig } from './config.js';
import { commandData } from './commands.js';
import { DEFAULT_ECHO_LABEL, shouldEchoMessage } from './text.js';
import { buildMirrorEditPayloads, buildMirrorPayloads, hasEchoableMessage } from './mirror.js';
import { validateVoiceDependencies, VoiceEchoSession } from './voice.js';
import { VoiceRelaySession } from './voice-relay.js';

let config;
try {
  config = readConfig();
} catch (error) {
  console.error(`Конфигурация не готова: ${error.message}`);
  process.exitCode = 1;
}

if (!config) {
  // Не создаём Discord-клиент с пустым токеном. Это также делает ошибку .env
  // понятной при запуске через systemd/Docker.
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
  ],
  partials: [Partials.Message, Partials.Channel],
});

// Discord.js обычно переподключается сам, но без этих обработчиков PowerShell
// может показать только последнюю строку и скрыть причину остановки процесса.
client.on(Events.Error, (error) => {
  console.error('[discord] ошибка клиента:', error);
});
client.on(Events.Warn, (warning) => {
  console.warn('[discord] предупреждение:', warning);
});
client.on(Events.ShardError, (error, shardId) => {
  console.error(`[discord] ошибка shard ${shardId}:`, error);
});
client.on(Events.ShardDisconnect, (closeEvent, shardId) => {
  console.error(`[discord] shard ${shardId} отключён:`, {
    code: closeEvent?.code,
    reason: closeEvent?.reason,
  });
});
client.on(Events.ShardReconnecting, (shardId) => {
  console.warn(`[discord] переподключение shard ${shardId}...`);
});
client.on(Events.Invalidated, () => {
  console.error('[discord] сессия инвалидирована; проверьте токен и состояние приложения в Developer Portal.');
});

let textEchoEnabled = config.textEchoEnabled;
let voiceEchoEnabled = config.voiceEchoEnabled;
let voiceConsentGiven = false;
let voiceSession = null;
let contentIntentWarningShown = false;
const mirroredMessages = new Map();
const mirrorUpdateLocks = new Map();

function isController(interaction) {
  return Boolean(
    interaction.user.id === config.controllerUserId ||
      interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild),
  );
}

function getTargetGuild() {
  return client.guilds.cache.get(config.guildId);
}

function statusText() {
  const connectionStatus = voiceSession
    ? voiceSession.connection?.state?.status ?? 'starting'
    : 'нет';
  return [
    `текст: ${textEchoEnabled ? 'включено' : 'выключено'}`,
    `голос: ${voiceEchoEnabled ? 'разрешён' : 'выключен'} (${config.voiceMode})`,
    `согласие источника: ${voiceConsentGiven ? 'дано' : 'нет'}`,
    `подключение: ${connectionStatus}`,
    `источник: <@${config.sourceUserId}>`,
  ].join(' · ');
}

async function setBotNickname(guild) {
  const me = guild.members.me;
  if (!me?.manageable || me.nickname === config.botNickname) return;

  try {
    await me.setNickname(config.botNickname, 'Прозрачная подпись echo-бота');
  } catch (error) {
    console.warn(`Не удалось установить ник бота: ${error.message}`);
  }
}

async function registerCommands() {
  const guild = getTargetGuild();
  if (!guild) throw new Error(`Бот не видит сервер ${config.guildId}`);
  await guild.commands.set(commandData);
  await setBotNickname(guild);
}

async function leaveVoice() {
  if (!voiceSession) return false;
  const session = voiceSession;
  voiceSession = null;
  await session.destroy();
  return true;
}

async function joinVoice(interaction) {
  if (!voiceEchoEnabled) {
    await interaction.editReply('Сначала включите голосовой режим командой `/voice mode:on`. Он специально выключен по умолчанию.');
    return;
  }
  if (!voiceConsentGiven) {
    await interaction.editReply('Сначала сам Izumrudik должен выполнить `/voice-consent mode:on`. Без его согласия голосовой режим не подключается.');
    return;
  }

  if (config.voiceMode === 'tts') {
    const missingVoiceDependencies = validateVoiceDependencies(config);
    if (missingVoiceDependencies.length > 0) {
      await interaction.editReply(
        `Голосовой режим не запущен: не настроены ${missingVoiceDependencies.join(', ')}. Заполните VOICE_STT_COMMAND и VOICE_TTS_COMMAND в .env, установите ffmpeg и перезапустите бота.`,
      );
      return;
    }
  }

  const guild = getTargetGuild();
  const sourceState = guild?.voiceStates.cache.get(config.sourceUserId);
  if (!guild || !sourceState?.channelId) {
    await interaction.editReply('Izumrudik сейчас не находится в голосовом канале. Для безопасного режима бот подключается только к его текущему каналу.');
    return;
  }

  const voiceChannel = guild.channels.cache.get(sourceState.channelId);
  if (!voiceChannel || ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(voiceChannel.type)) {
    await interaction.editReply('Не удалось определить голосовой канал источника.');
    return;
  }

  await leaveVoice();
  const session =
    config.voiceMode === 'relay'
      ? new VoiceRelaySession({
          guild,
          voiceChannel,
          sourceUserId: config.sourceUserId,
        })
      : new VoiceEchoSession({
          guild,
          voiceChannel,
          sourceUserId: config.sourceUserId,
          announceChannel: interaction.channel,
          label: DEFAULT_ECHO_LABEL,
          sttCommand: config.voiceSttCommand,
          ttsCommand: config.voiceTtsCommand,
          tempDir: config.tempDir,
        });

  voiceSession = session;
  try {
    await session.start();
    const description =
      config.voiceMode === 'relay'
        ? 'включён прозрачный live relay исходного аудио без STT/TTS'
        : 'публикую распознанный текст с пометкой «бот» и озвучиваю его нейтральным TTS-голосом';
    await interaction.editReply(`Подключился к **${voiceChannel.name}**: ${description}.`);
    if (interaction.channel?.send) {
      try {
        await interaction.channel.send({
          content:
            config.voiceMode === 'relay'
              ? '🔊 **Izumrudik Echo · бот:** включён прозрачный live relay. Передаётся только аудио пользователя с его согласием; это не настоящий аккаунт Izumrudik.'
              : '🔊 **Izumrudik Echo · бот:** включён голосовой режим с синтетическим TTS.',
          allowedMentions: { parse: [] },
        });
      } catch (error) {
        console.warn(`[voice] не удалось опубликовать объявление: ${error.message}`);
      }
    }
  } catch (error) {
    if (voiceSession === session) voiceSession = null;
    console.error('[voice] команда /join завершилась ошибкой:', error);
    await session.destroy();
    await interaction.editReply(`Не удалось подключиться: ${error.message}`);
  }
}

client.once(Events.ClientReady, async (readyClient) => {
  try {
    await registerCommands();
    console.log(`Izumrudik Echo вошёл как ${readyClient.user.tag}. ${statusText()}`);
    if (voiceEchoEnabled && config.voiceMode === 'tts' && (!config.voiceSttCommand || !config.voiceTtsCommand)) {
      console.warn('TTS-режим включён, но VOICE_STT_COMMAND/VOICE_TTS_COMMAND не настроены.');
    }
  } catch (error) {
    console.error(`Не удалось подготовить сервер: ${error.message}`);
    await readyClient.destroy();
    process.exitCode = 1;
  }
});

function isSourceMessage(message) {
  return Boolean(
    message.guildId === config.guildId &&
      message.author?.id === config.sourceUserId &&
      !message.author?.bot,
  );
}

function logSourceMessage(message) {
  const content = message.content ?? '';
  const attachmentCount = message.attachments?.size ?? 0;
  console.log(
    `[message] сообщение источника (длина текста: ${content.length}, файлов: ${attachmentCount})`,
  );

  if (!content.trim() && attachmentCount === 0 && !contentIntentWarningShown) {
    contentIntentWarningShown = true;
    console.error(
      '[message] текст сообщения пуст. Включите Message Content Intent в Discord Developer Portal → Bot → Privileged Gateway Intents, затем перезапустите бота.',
    );
  }
}

async function createMirror(message) {
  const payloads = buildMirrorPayloads(message, DEFAULT_ECHO_LABEL);
  const sentMessages = [];

  for (const payload of payloads) {
    sentMessages.push(await message.channel.send(payload));
  }

  mirroredMessages.set(message.id, {
    channelId: message.channelId,
    messages: sentMessages,
  });
}

async function deleteMirror(messageId) {
  const mirror = mirroredMessages.get(messageId);
  if (!mirror) return;

  await Promise.all(mirror.messages.map((message) => message.delete().catch(() => {})));
  mirroredMessages.delete(messageId);
}

async function updateMirror(message) {
  const mirror = mirroredMessages.get(message.id);
  if (!mirror) return;

  if (!hasEchoableMessage(message)) {
    await deleteMirror(message.id);
    return;
  }

  const payloads = buildMirrorEditPayloads(message, DEFAULT_ECHO_LABEL);
  const updatedMessages = [];

  for (let index = 0; index < payloads.length; index += 1) {
    const existingMessage = mirror.messages[index];
    const updatedMessage = existingMessage
      ? await existingMessage.edit(payloads[index])
      : await message.channel.send(payloads[index]);
    updatedMessages.push(updatedMessage);
  }

  for (const extraMessage of mirror.messages.slice(payloads.length)) {
    await extraMessage.delete().catch(() => {});
  }

  mirroredMessages.set(message.id, {
    channelId: message.channelId,
    messages: updatedMessages,
  });
  console.log(`[message] зеркало обновлено для сообщения ${message.id}`);
}

function queueMirrorUpdate(message) {
  const previous = mirrorUpdateLocks.get(message.id) ?? Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(() => updateMirror(message))
    .catch((error) => {
      console.error(`Не удалось обновить зеркало ${message.id}: ${error.message}`);
    })
    .finally(() => {
      if (mirrorUpdateLocks.get(message.id) === next) mirrorUpdateLocks.delete(message.id);
    });
  mirrorUpdateLocks.set(message.id, next);
}

client.on(Events.MessageCreate, async (message) => {
  if (!isSourceMessage(message)) return;
  logSourceMessage(message);

  if (
    !shouldEchoMessage({
      guildId: message.guildId,
      expectedGuildId: config.guildId,
      authorId: message.author.id,
      expectedAuthorId: config.sourceUserId,
      authorIsBot: message.author.bot,
      content: message.content,
      attachmentCount: message.attachments?.size ?? 0,
      enabled: textEchoEnabled,
    })
  ) {
    return;
  }

  try {
    await createMirror(message);
  } catch (error) {
    console.error(`Не удалось повторить сообщение ${message.id}: ${error.message}`);
  }
});

client.on(Events.MessageUpdate, async (_oldMessage, updatedMessage) => {
  let message = updatedMessage;
  if (message.partial) {
    try {
      message = await message.fetch();
    } catch (error) {
      console.error(`[message] не удалось получить обновлённое сообщение: ${error.message}`);
      return;
    }
  }

  if (!isSourceMessage(message)) return;
  logSourceMessage(message);
  queueMirrorUpdate(message);
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand() || interaction.guildId !== config.guildId) return;

  if (interaction.commandName === 'voice-consent') {
    if (interaction.user.id !== config.sourceUserId) {
      await interaction.reply({
        content: 'Только пользователь, чью речь повторяют, может выдать или отозвать это согласие.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const mode = interaction.options.getString('mode', true);
    if (mode === 'on') {
      voiceConsentGiven = true;
      await interaction.reply({ content: 'Согласие на голосовое эхо выдано. Теперь глава сервера может включить режим и выполнить `/join`.', flags: MessageFlags.Ephemeral });
    } else if (mode === 'off') {
      voiceConsentGiven = false;
      await leaveVoice();
      await interaction.reply({ content: 'Согласие отозвано; голосовое эхо выключено и бот отключён.', flags: MessageFlags.Ephemeral });
    } else {
      await interaction.reply({ content: `Согласие на голосовое эхо: ${voiceConsentGiven ? 'дано' : 'не дано'}.`, flags: MessageFlags.Ephemeral });
    }
    return;
  }

  if (!isController(interaction)) {
    await interaction.reply({
      content: 'Эта команда доступна только главе сервера или участнику с правом Manage Server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.commandName === 'status') {
    await interaction.reply({ content: `**Izumrudik Echo · бот** — ${statusText()}`, flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.commandName === 'echo') {
    const mode = interaction.options.getString('mode', true);
    if (mode === 'on') textEchoEnabled = true;
    if (mode === 'off') textEchoEnabled = false;
    await interaction.reply({ content: `Текстовое эхо: ${textEchoEnabled ? 'включено' : 'выключено'}.`, flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.commandName === 'voice') {
    const mode = interaction.options.getString('mode', true);
    if (mode === 'on') {
      voiceEchoEnabled = true;
      await interaction.reply({
        content: 'Голосовой режим разрешён. Izumrudik должен сам выполнить `/voice-consent mode:on`, затем можно использовать `/join`.',
        flags: MessageFlags.Ephemeral,
      });
    } else if (mode === 'off') {
      voiceEchoEnabled = false;
      await leaveVoice();
      await interaction.reply({ content: 'Голосовое эхо выключено, бот отключён от голосового канала.', flags: MessageFlags.Ephemeral });
    } else {
      await interaction.reply({ content: `Голосовое эхо: ${voiceEchoEnabled ? 'разрешено' : 'выключено'}. Подключение: ${voiceSession ? 'есть' : 'нет'}.`, flags: MessageFlags.Ephemeral });
    }
    return;
  }

  if (interaction.commandName === 'join') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await joinVoice(interaction);
    return;
  }

  if (interaction.commandName === 'leave') {
    const left = await leaveVoice();
    await interaction.reply({ content: left ? 'Бот отключён от голосового канала.' : 'Бот не был подключён к голосовому каналу.', flags: MessageFlags.Ephemeral });
  }
});

async function shutdown(signal) {
  console.log(`Получен ${signal}, завершаю работу...`);
  await leaveVoice();
  client.destroy();
}

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  console.error('[process] необработанное отклонение Promise:', reason);
});
process.on('uncaughtException', (error) => {
  console.error('[process] необработанное исключение:', error);
  process.exitCode = 1;
});
process.on('exit', (code) => {
  console.error(`[process] завершение с кодом ${code}`);
});

client.login(config.token).catch((error) => {
  console.error(`Не удалось войти в Discord: ${error.message}`);
  process.exitCode = 1;
});
