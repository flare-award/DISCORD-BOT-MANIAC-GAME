import 'dotenv/config';
import os from 'node:os';
import path from 'node:path';

export const DEFAULTS = Object.freeze({
  guildId: '1149661134023036968',
  sourceUserId: '832155131452850176',
  controllerUserId: '828128444512206909',
  botNickname: 'Izumrudik Echo · бот',
  textEchoEnabled: true,
  voiceEchoEnabled: false,
  voiceMode: 'relay',
});

const SNOWFLAKE_PATTERN = /^\d{16,20}$/;

export function isSnowflake(value) {
  return typeof value === 'string' && SNOWFLAKE_PATTERN.test(value);
}

function readSnowflake(env, key, fallback) {
  const value = String(env[key] ?? fallback).trim();
  if (!isSnowflake(value)) {
    throw new Error(`${key} должен быть Discord snowflake, получено: ${value || '(пусто)'}`);
  }
  return value;
}

function readBoolean(env, key, fallback) {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;

  const value = String(raw).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'off'].includes(value)) return false;

  throw new Error(`${key} должен быть true/false, получено: ${raw}`);
}

function readVoiceMode(env) {
  const value = String(env.VOICE_MODE ?? DEFAULTS.voiceMode).trim().toLowerCase();
  if (value === 'relay' || value === 'tts') return value;
  throw new Error(`VOICE_MODE должен быть relay или tts, получено: ${value || '(пусто)'}`);
}

function readTransparentNickname(env) {
  const requested = String(env.BOT_NICKNAME ?? DEFAULTS.botNickname)
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const nickname = requested || DEFAULTS.botNickname;
  const labeled = /бот/i.test(nickname) ? nickname : `${nickname} · бот`;
  return labeled.slice(0, 32);
}

/**
 * Читает конфигурацию отдельно от запуска Discord-клиента, чтобы её можно
 * было проверять тестами и не тянуть токен в другие модули.
 */
export function readConfig(env = process.env) {
  const token = String(env.DISCORD_TOKEN ?? '').trim();
  if (!token || token === 'вставьте_токен_бота_сюда') {
    throw new Error('Не задан DISCORD_TOKEN. Скопируйте .env.example в .env и вставьте токен бота.');
  }

  return Object.freeze({
    token,
    guildId: readSnowflake(env, 'GUILD_ID', DEFAULTS.guildId),
    sourceUserId: readSnowflake(env, 'SOURCE_USER_ID', DEFAULTS.sourceUserId),
    controllerUserId: readSnowflake(env, 'CONTROLLER_USER_ID', DEFAULTS.controllerUserId),
    botNickname: readTransparentNickname(env),
    textEchoEnabled: readBoolean(env, 'TEXT_ECHO_ENABLED', DEFAULTS.textEchoEnabled),
    voiceEchoEnabled: readBoolean(env, 'VOICE_ECHO_ENABLED', DEFAULTS.voiceEchoEnabled),
    voiceMode: readVoiceMode(env),
    voiceSttCommand: String(env.VOICE_STT_COMMAND ?? '').trim(),
    voiceTtsCommand: String(env.VOICE_TTS_COMMAND ?? '').trim(),
    tempDir: String(env.TEMP_DIR ?? path.join(os.tmpdir(), 'izumrudik-echo')).trim(),
  });
}
