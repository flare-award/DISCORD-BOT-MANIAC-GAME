import { resolve } from 'node:path';
import {
  DEFAULT_MAIN_ADMIN_ID,
  DEFAULT_MANIAC_ROLE_NAME,
  DEFAULT_PREPARATION_SECONDS,
  DEFAULT_ROUND_MINUTES,
  MAX_ROUND_MINUTES,
  MIN_ROUND_MINUTES,
} from './constants.js';
import type { LogLevel } from './logger.js';

export interface AppConfig {
  token: string;
  clientId: string | null;
  guildId: string | null;
  mainAdminId: string;
  maniacRoleName: string;
  databasePath: string;
  soundsDir: string;
  logLevel: LogLevel;
  logDir: string | null;
  preparationSeconds: number;
  defaultRoundMinutes: number;
}

export class ConfigError extends Error {}

const SNOWFLAKE_RE = /^\d{17,20}$/;
const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error', 'silent'];

function parseIntInRange(raw: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} должно быть целым числом от ${min} до ${max}, получено: «${raw}».`);
  }
  return value;
}

function parseOptionalSnowflake(raw: string | undefined, name: string): string | null {
  if (raw === undefined || raw.trim() === '') return null;
  const value = raw.trim();
  if (!SNOWFLAKE_RE.test(value)) {
    throw new ConfigError(`${name} должно быть Discord ID (17–20 цифр), получено: «${raw}».`);
  }
  return value;
}

/**
 * Загрузка и валидация конфигурации из переменных окружения.
 * Токен никогда не хранится в коде — только в .env.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, projectRoot: string = process.cwd()): AppConfig {
  const token = (env.DISCORD_TOKEN ?? '').trim();
  if (!token || token === 'your-bot-token-here') {
    throw new ConfigError(
      'Не задан DISCORD_TOKEN. Скопируйте .env.example в .env и вставьте токен бота ' +
        '(Discord Developer Portal → ваше приложение → Bot → Reset Token).',
    );
  }

  const mainAdminId = (env.MAIN_ADMIN_ID ?? DEFAULT_MAIN_ADMIN_ID).trim();
  if (!SNOWFLAKE_RE.test(mainAdminId)) {
    throw new ConfigError(`MAIN_ADMIN_ID должно быть Discord User ID (17–20 цифр), получено: «${mainAdminId}».`);
  }

  const maniacRoleName = (env.MANIAC_ROLE_NAME ?? DEFAULT_MANIAC_ROLE_NAME).trim();
  if (!maniacRoleName) {
    throw new ConfigError('MANIAC_ROLE_NAME не может быть пустым.');
  }

  const logLevelRaw = (env.LOG_LEVEL ?? 'info').trim().toLowerCase() as LogLevel;
  if (!LOG_LEVELS.includes(logLevelRaw)) {
    throw new ConfigError(`LOG_LEVEL должен быть одним из: ${LOG_LEVELS.join(', ')}.`);
  }

  const logDirRaw = env.LOG_DIR === undefined ? './logs' : env.LOG_DIR.trim();
  const databasePathRaw = (env.DATABASE_PATH ?? './data/maniac.sqlite').trim();
  if (!databasePathRaw) throw new ConfigError('DATABASE_PATH не может быть пустым.');

  return {
    token,
    clientId: parseOptionalSnowflake(env.CLIENT_ID, 'CLIENT_ID'),
    guildId: parseOptionalSnowflake(env.GUILD_ID, 'GUILD_ID'),
    mainAdminId,
    maniacRoleName,
    databasePath: resolve(projectRoot, databasePathRaw),
    soundsDir: resolve(projectRoot, 'assets/sounds'),
    logLevel: logLevelRaw,
    logDir: logDirRaw ? resolve(projectRoot, logDirRaw) : null,
    preparationSeconds: parseIntInRange(env.PREPARATION_SECONDS, DEFAULT_PREPARATION_SECONDS, 1, 3600, 'PREPARATION_SECONDS'),
    defaultRoundMinutes: parseIntInRange(
      env.DEFAULT_ROUND_MINUTES,
      DEFAULT_ROUND_MINUTES,
      MIN_ROUND_MINUTES,
      MAX_ROUND_MINUTES,
      'DEFAULT_ROUND_MINUTES',
    ),
  };
}
