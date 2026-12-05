import type { Client, Guild } from 'discord.js';

export const FAKE_GUILD_ID = 'g1';
export const FAKE_BOT_ID = 'bot-1';
export const FAKE_EVERYONE_ID = 'everyone-1';

export interface CreatedChannel {
  id: string;
  name: string;
  type: number;
  overwrites: Array<{ id: string; allow?: bigint[]; deny?: bigint[] }>;
  parent: string | null;
  sent: Array<{ content?: string; embeds?: unknown[] }>;
  deleted: boolean;
  securedCalls: number;
}

export interface FakeGuild {
  guild: Guild;
  /** Живые каналы «сервера» (удалённые исчезают). */
  readonly createdChannels: CreatedChannel[];
  createCalls: () => number;
  /** Заставить API отклонить создание канала с таким именем. */
  rejectName: (name: string) => void;
  /** «Удалить канал вручную». */
  removeChannel: (id: string) => void;
  /** Запретить боту менять права канала (Missing Permissions). */
  failSecure: (id: string) => void;
  /** Запретить отправку сообщений в канал. */
  failSend: (id: string) => void;
}

/** Минимальный фейк Guild с каналами, правами и отправкой сообщений. */
export function fakeGuild(): FakeGuild {
  const channels = new Map<string, CreatedChannel>();
  const rejected = new Set<string>();
  const secureFails = new Set<string>();
  const sendFails = new Set<string>();
  let counter = 0;
  let createCalls = 0;

  const view = (found: CreatedChannel) => ({
    id: found.id,
    type: found.type,
    name: found.name,
    permissionOverwrites: {
      set: async (overwrites: CreatedChannel['overwrites']) => {
        found.securedCalls += 1;
        if (secureFails.has(found.id)) throw new Error('Missing Permissions');
        found.overwrites = overwrites;
        return view(found);
      },
    },
    send: async (message: { content?: string; embeds?: unknown[] }) => {
      if (sendFails.has(found.id)) throw new Error('Missing Access');
      found.sent.push(message);
      return { id: 'msg' };
    },
    delete: async () => {
      found.deleted = true;
      channels.delete(found.id);
      return found;
    },
  });

  const guild = {
    id: FAKE_GUILD_ID,
    roles: { everyone: { id: FAKE_EVERYONE_ID } },
    channels: {
      fetch: async (id: string) => {
        const found = channels.get(id);
        if (!found) throw Object.assign(new Error('Unknown Channel'), { code: 10003 });
        return view(found);
      },
      create: async (options: {
        name: string;
        type: number;
        parent?: string | null;
        permissionOverwrites: unknown[];
      }) => {
        createCalls += 1;
        if (rejected.has(options.name)) {
          throw Object.assign(new Error('Invalid Form Body: channel name'), { code: 50035 });
        }
        counter += 1;
        const created: CreatedChannel = {
          id: `ch-${counter}`,
          name: options.name,
          type: options.type,
          overwrites: options.permissionOverwrites as CreatedChannel['overwrites'],
          parent: options.parent ?? null,
          sent: [],
          deleted: false,
          securedCalls: 0,
        };
        channels.set(created.id, created);
        return view(created);
      },
    },
  } as unknown as Guild;

  return {
    guild,
    get createdChannels() {
      return [...channels.values()];
    },
    createCalls: () => createCalls,
    rejectName: (name: string) => rejected.add(name),
    removeChannel: (id: string) => channels.delete(id),
    failSecure: (id: string) => secureFails.add(id),
    failSend: (id: string) => sendFails.add(id),
  };
}

export interface FakeUser {
  id: string;
  sent: Array<{ content?: string; embeds?: unknown[] }>;
}

/** Фейк Client: users.fetch + ЛС, которые можно «закрыть». */
export function fakeClient() {
  const users = new Map<string, FakeUser>();
  const closedDms = new Set<string>();
  const client = {
    user: { id: FAKE_BOT_ID },
    users: {
      fetch: async (id: string) => {
        let user = users.get(id);
        if (!user) {
          user = { id, sent: [] };
          users.set(id, user);
        }
        const stored = user;
        return {
          id: stored.id,
          send: async (message: { content?: string; embeds?: unknown[] }) => {
            if (closedDms.has(id)) {
              throw Object.assign(new Error('Cannot send messages to this user'), { code: 50007 });
            }
            stored.sent.push(message);
            return { id: 'dm' };
          },
        };
      },
    },
  } as unknown as Client;

  return {
    client,
    closeDm: (id: string) => closedDms.add(id),
    dmFor: (id: string) => users.get(id)?.sent ?? [],
  };
}
