import 'dotenv/config';
import { generateDependencyReport } from '@discordjs/voice';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { logBuildStatus } from './buildCheck.js';
import { loadConfig, ConfigError } from './config.js';
import { GameDatabase } from './db/database.js';
import { syncGuildCommands } from './discord/commandSync.js';
import type { AppContext } from './discord/commands/common.js';
import { GameHub } from './discord/hub.js';
import { handleInteraction } from './discord/interactions.js';
import { diagnoseLoginError } from './discord/loginErrors.js';
import { Logger } from './logger.js';
import { GameState } from './types.js';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`❌ Ошибка конфигурации: ${error.message}`);
      process.exit(1);
    }
    throw error;
  }

  const logger = new Logger({ level: config.logLevel, dir: config.logDir });
  logger.info('Запуск Discord-бота «Маньяк» для Garry\'s Mod…');
  // Отметка сборки: сразу видно, не запущен ли устаревший dist/ после git pull.
  logBuildStatus(logger);
  logger.debug(generateDependencyReport());

  const db = new GameDatabase(config.databasePath);
  logger.info(`База данных: ${config.databasePath}`);

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildVoiceStates,
      // Привилегированный intent: нужен для участников/ролей и состава голосовых каналов.
      // Включите SERVER MEMBERS INTENT в Discord Developer Portal → Bot.
      GatewayIntentBits.GuildMembers,
    ],
  });

  const hub = new GameHub(client, config, db, logger);
  const ctx: AppContext = { client, config, db, logger, hub };
  const recoveredGuilds = new Set<string>();

  client.once(Events.ClientReady, async (readyClient) => {
    logger.info(`✅ Бот запущен как ${readyClient.user.tag} (ID: ${readyClient.user.id})`);
    logger.info(`Главный администратор: ${config.mainAdminId} • роль управления: «${config.maniacRoleName}»`);

    for (const guild of readyClient.guilds.cache.values()) {
      await syncGuildCommands(guild, logger);
    }

    // Восстановление игровых сессий после перезапуска процесса.
    for (const { guildId } of db.allGameStates()) {
      const guild = await client.guilds.fetch(guildId).catch(() => null);
      if (!guild) {
        logger.warn(`Сервер ${guildId} из сохранённого состояния недоступен — пропуск восстановления.`);
        continue;
      }
      recoveredGuilds.add(guildId);
      const manager = hub.forGuild(guild);
      try {
        await manager.recover();
      } catch (error) {
        logger.error(`Ошибка восстановления сессии сервера ${guildId}`, error);
      }
    }

    logger.info('Бот готов. Команды: /game → /start_game → /game-maniac-win | /game-survivors-win.');
  });

  client.on(Events.GuildCreate, async (guild) => {
    await syncGuildCommands(guild, logger);
    if (recoveredGuilds.has(guild.id)) return;
    const persisted = db.loadGameState(guild.id);
    if (persisted && persisted.state !== GameState.IDLE) {
      recoveredGuilds.add(guild.id);
      const manager = hub.forGuild(guild);
      await manager.recover().catch((error) => logger.error('Ошибка восстановления сессии', error));
    }
  });

  client.on(Events.InteractionCreate, (interaction) => {
    void handleInteraction(interaction, ctx);
  });

  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    // Мут/глухота/стрим не меняют канал — игнорируем.
    if (oldState.channelId === newState.channelId) return;
    const manager = hub.peek(newState.guild.id);
    if (!manager) return;
    const member = newState.member ?? oldState.member;
    manager.handleVoiceStateChange({
      userId: newState.id,
      oldChannelId: oldState.channelId,
      newChannelId: newState.channelId,
      isBotUser: member?.user.bot ?? false,
    });
  });

  /** Печатает конкретные шаги для известных ошибок входа (intents, токен, сеть). */
  const logLoginDiagnostic = (error: unknown): void => {
    const diagnostic = diagnoseLoginError(error);
    if (!diagnostic) return;
    logger.error(`ПОДСКАЗКА: ${diagnostic.title}`);
    for (const step of diagnostic.steps) logger.error(`  ${step}`);
  };

  client.on(Events.Error, (error) => logger.error('Ошибка Discord-клиента', error));
  client.on(Events.Warn, (message) => logger.warn(`Предупреждение Discord-клиента: ${message}`));
  client.on(Events.ShardError, (error) => {
    logger.error('Ошибка шарда', error);
    logLoginDiagnostic(error);
  });

  let shuttingDown = false;
  const shutdown = (reason: string, exitCode: number): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Остановка бота (${reason})… Состояние игры сохранено в БД.`);
    hub.disposeAll();
    client.destroy();
    db.close();
    process.exit(exitCode);
  };

  process.on('SIGINT', () => shutdown('SIGINT', 0));
  process.on('SIGTERM', () => shutdown('SIGTERM', 0));
  process.on('unhandledRejection', (reason) => {
    logger.error('Необработанный отказ промиса', reason);
  });
  process.on('uncaughtException', (error) => {
    logger.error('Необработанное исключение — аварийная остановка', error);
    shutdown('uncaughtException', 1);
  });

  try {
    await client.login(config.token);
  } catch (error) {
    logger.error('Не удалось войти в Discord.', error);
    if (diagnoseLoginError(error)) {
      logLoginDiagnostic(error);
    } else {
      logger.error('Проверьте DISCORD_TOKEN в .env и доступность discord.com.');
    }
    db.close();
    process.exit(1);
  }
}

void main();
