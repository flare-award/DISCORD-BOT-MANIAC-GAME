/**
 * Ручная регистрация slash-команд: npm run register
 *
 * Обычно не нужна — бот сам регистрирует команды на своих серверах при старте.
 * Полезно, если вы хотите зарегистрировать команды заранее или глобально.
 *
 * Требует в .env: DISCORD_TOKEN, CLIENT_ID; GUILD_ID — для регистрации на одном сервере
 * (без GUILD_ID команды регистрируются глобально, обновление может занимать до часа).
 */
import 'dotenv/config';
import { REST, Routes } from 'discord.js';
import { loadConfig } from './config.js';
import { commands } from './discord/commands/index.js';

async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.clientId) {
    console.error('❌ Для ручной регистрации задайте CLIENT_ID в .env (Application ID из Developer Portal).');
    process.exit(1);
  }

  const rest = new REST({ version: '10' }).setToken(config.token);
  const body = commands.map((command) => command.data.toJSON());

  if (config.guildId) {
    await rest.put(Routes.applicationGuildCommands(config.clientId, config.guildId), { body });
    console.log(`✅ Зарегистрировано ${body.length} команд на сервере ${config.guildId}.`);
  } else {
    await rest.put(Routes.applicationCommands(config.clientId), { body });
    console.log(`✅ Зарегистрировано ${body.length} глобальных команд (обновление может занять до часа).`);
  }
}

main().catch((error) => {
  console.error('❌ Ошибка регистрации команд:', error);
  process.exit(1);
});
