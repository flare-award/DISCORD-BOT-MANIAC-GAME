import { describe, expect, it } from 'vitest';
import type { Guild } from 'discord.js';
import { checkInteractionAccess, isMainAdmin, roleNamesInclude } from '../src/discord/permissions.js';

const config = { mainAdminId: '828128444512206909', maniacRoleName: 'Maniac-game' };

interface StubGuildOptions {
  roles?: Array<[string, string]>; // [roleId, roleName]
  fetchRoles?: Array<[string, string]>;
  memberRoleIds?: string[];
  fetchFails?: boolean;
}

function stubGuild(options: StubGuildOptions = {}): Guild {
  const cache = new Map((options.roles ?? []).map(([id, name]) => [id, { id, name }]));
  return {
    roles: {
      cache,
      fetch: async () => {
        if (options.fetchFails) throw new Error('нет доступа');
        for (const [id, name] of options.fetchRoles ?? []) cache.set(id, { id, name });
        return cache;
      },
    },
    members: {
      fetch: async () => {
        if (options.fetchFails) throw new Error('нет доступа');
        return {
          roles: { cache: new Map((options.memberRoleIds ?? []).map((id) => [id, {}])) },
        };
      },
    },
  } as unknown as Guild;
}

describe('Проверка прав управления', () => {
  it('главный администратор определяется строго по User ID', () => {
    expect(isMainAdmin('828128444512206909', config.mainAdminId)).toBe(true);
    expect(isMainAdmin('828128444512206900', config.mainAdminId)).toBe(false);
    expect(isMainAdmin('maronnix', config.mainAdminId)).toBe(false); // никнейм не работает
  });

  it('главный админ проходит даже без сервера и ролей', async () => {
    expect(await checkInteractionAccess(config.mainAdminId, null, null, config)).toBe(true);
  });

  it('пользователь с ролью Maniac-game проходит (API-структура interaction.member)', async () => {
    const guild = stubGuild({ roles: [['r1', 'Maniac-game'], ['r2', 'Другая']] });
    const member = { roles: ['r1'] } as never;
    expect(await checkInteractionAccess('123', guild, member, config)).toBe(true);
  });

  it('пользователь с ролью Maniac-game проходит (GuildMember с кэшем ролей)', async () => {
    const guild = stubGuild({ roles: [['r1', 'Maniac-game']] });
    const member = { roles: { cache: new Map([['r1', {}]]) } } as never;
    expect(await checkInteractionAccess('123', guild, member, config)).toBe(true);
  });

  it('пользователь без нужной роли отклоняется', async () => {
    const guild = stubGuild({ roles: [['r2', 'Admin']] });
    const member = { roles: ['r2'] } as never;
    expect(await checkInteractionAccess('123', guild, member, config)).toBe(false);
  });

  it('похожее, но другое имя роли не даёт доступа', () => {
    expect(roleNamesInclude(['maniac-game', 'Maniac-Games', 'MANIAC-GAME'], 'Maniac-game')).toBe(false);
    expect(roleNamesInclude(['Maniac-game'], 'Maniac-game')).toBe(true);
  });

  it('при пустом кэше роли дозапрашиваются у API', async () => {
    const guild = stubGuild({
      roles: [],
      fetchRoles: [['r1', 'Maniac-game']],
      memberRoleIds: ['r1'],
    });
    const member = { roles: [] } as never;
    expect(await checkInteractionAccess('123', guild, member, config)).toBe(true);
  });

  it('ошибка API при дозапросе — безопасный отказ', async () => {
    const guild = stubGuild({ fetchFails: true });
    const member = { roles: [] } as never;
    expect(await checkInteractionAccess('123', guild, member, config)).toBe(false);
  });

  it('без сервера (ЛС) доступа нет', async () => {
    expect(await checkInteractionAccess('123', null, null, config)).toBe(false);
  });
});
