import { ApplicationCommand, type Guild } from 'discord.js';
import type { Logger } from '../logger.js';
import { commands } from './commands/index.js';

function sameContexts(a: readonly number[] | null | undefined, b: readonly number[] | null | undefined): boolean {
  const left = [...(a ?? [])].sort();
  const right = [...(b ?? [])].sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/**
 * Регистрирует slash-команды на сервере (мгновенное появление, без задержки глобальных команд).
 * Bulk-overwrite выполняется только если набор команд реально изменился —
 * это бережёт дневные лимиты Discord на регистрацию команд.
 */
export async function syncGuildCommands(guild: Guild, logger: Logger): Promise<void> {
  const desired = commands.map((command) => command.data.toJSON());
  try {
    const existing = await guild.commands.fetch();
    let upToDate = existing.size === desired.length;
    if (upToDate) {
      for (const json of desired) {
        const match = existing.find((cmd) => cmd.name === json.name);
        if (
          !match ||
          match.description !== json.description ||
          !sameContexts(match.contexts, json.contexts) ||
          !ApplicationCommand.optionsEqual(match.options ?? [], json.options ?? [])
        ) {
          upToDate = false;
          break;
        }
      }
    }
    if (upToDate) {
      logger.debug(`Команды на сервере «${guild.name}» уже актуальны (${desired.length}).`);
      return;
    }
    await guild.commands.set(desired);
    logger.info(`Зарегистрировано ${desired.length} slash-команд на сервере «${guild.name}».`);
  } catch (error) {
    logger.error(
      `Не удалось зарегистрировать команды на сервере «${guild.name}». ` +
        'Проверьте, что бот приглашён со scope applications.commands.',
      error,
    );
  }
}
