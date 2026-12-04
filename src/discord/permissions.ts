import type { APIInteractionGuildMember } from 'discord.js';
import type { Guild, GuildMember } from 'discord.js';
import type { Logger } from '../logger.js';

/** Проверка главного администратора — строго по Discord User ID, не по никнейму. */
export function isMainAdmin(userId: string, mainAdminId: string): boolean {
  return userId === mainAdminId;
}

/** Есть ли среди имён ролей нужная (точное совпадение). */
export function roleNamesInclude(roleNames: Iterable<string>, roleName: string): boolean {
  for (const name of roleNames) {
    if (name === roleName) return true;
  }
  return false;
}

/** Извлекает ID ролей из interaction.member (GuildMember или API-структура). */
function memberRoleIds(member: GuildMember | APIInteractionGuildMember | null): string[] | null {
  if (!member) return null;
  const roles = (member as APIInteractionGuildMember).roles;
  if (Array.isArray(roles)) return roles;
  const manager = (member as GuildMember).roles;
  if (manager && 'cache' in manager) {
    return [...manager.cache.keys()];
  }
  return null;
}

export interface AccessConfig {
  mainAdminId: string;
  maniacRoleName: string;
}

/**
 * Проверка права управления на стороне бота (не только через интерфейс Discord):
 *  1) главный администратор по User ID — всегда;
 *  2) участник с ролью MANIAC_ROLE_NAME на этом сервере.
 * Роли берутся из interaction payload, при необходимости — дозапрашиваются у API.
 */
export async function checkInteractionAccess(
  userId: string,
  guild: Guild | null,
  member: GuildMember | APIInteractionGuildMember | null,
  config: AccessConfig,
  logger?: Logger,
): Promise<boolean> {
  if (isMainAdmin(userId, config.mainAdminId)) return true;
  if (!guild) return false;

  const hasNamedRole = (roleIds: string[] | null): boolean => {
    if (!roleIds) return false;
    const names = roleIds
      .map((id) => guild.roles.cache.get(id)?.name)
      .filter((name): name is string => typeof name === 'string');
    return roleNamesInclude(names, config.maniacRoleName);
  };

  if (hasNamedRole(memberRoleIds(member))) return true;

  // Кэш ролей/участников мог быть неполным — дозапрашиваем.
  try {
    await guild.roles.fetch();
    const freshMember = await guild.members.fetch(userId);
    return hasNamedRole([...freshMember.roles.cache.keys()]);
  } catch (error) {
    logger?.warn('Не удалось дозапросить роли для проверки доступа', error);
    return false;
  }
}
