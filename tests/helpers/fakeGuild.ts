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
  sent: FakeMessage[];
  deleted: boolean;
  securedCalls: number;
}

export interface FakeMessage {
  id: string;
  channelId: string;
  content?: string;
  embeds?: unknown[];
  deleted: boolean;
}

export interface FakeGuild {
  guild: Guild;
  /** Живые каналы «сервера» (удалённые исчезают). */
  readonly createdChannels: CreatedChannel[];
  createCalls: () => number;
  /** Заставить API отклонить создание канала с таким именем. */
  rejectName: (name: string) => void;
  /** API всегда отклоняет создание каналов этого типа (например, нет прав). */
  failCreate: (type: number) => void;
  /** API отклоняет первые n попыток создать текстовый канал (проверка повторов). */
  failNextTextCreates: (count: number) => void;
  /** Причины (reason), переданные в API при создании каналов — для проверки анонимности. */
  readonly createReasons: string[];
  /** Темы созданных каналов. */
  readonly topics: string[];
  /** «Удалить канал вручную». */
  removeChannel: (id: string) => void;
  /** Запретить боту менять права канала (Missing Permissions). */
  failSecure: (id: string) => void;
  /** Запретить отправку сообщений в канал. */
  failSend: (id: string) => void;
  /** Запретить удаление конкретного сообщения (Missing Permissions). */
  failDeleteMessage: (messageId: string) => void;
  /** Добавить обычный канал объявлений и сделать его целью по умолчанию. */
  addAnnouncementChannel: (id?: string) => string;
  /** Все сообщения канала, включая удалённые (с флагом deleted). */
  messagesOf: (channelId: string) => FakeMessage[];
}

/** Минимальный фейк Guild с каналами, правами и отправкой сообщений. */
export function fakeGuild(): FakeGuild {
  const channels = new Map<string, CreatedChannel>();
  const rejected = new Set<string>();
  const secureFails = new Set<string>();
  const sendFails = new Set<string>();
  const deleteFails = new Set<string>();
  const createFails = new Set<number>();
  const createReasons: string[] = [];
  const topics: string[] = [];
  let textCreateFails = 0;
  let counter = 0;
  let createCalls = 0;
  let messageCounter = 0;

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
    isTextBased: () => true,
    isSendable: () => true,
    permissionsFor: () => ({ has: () => true }),
    messages: {
      fetch: async (messageId: string) => {
        const message = found.sent.find((m) => m.id === messageId && !m.deleted);
        if (!message) throw Object.assign(new Error('Unknown Message'), { code: 10008 });
        return {
          id: message.id,
          delete: async () => {
            if (deleteFails.has(message.id)) {
              throw Object.assign(new Error('Missing Permissions'), { code: 50013 });
            }
            message.deleted = true;
            return { id: message.id };
          },
        };
      },
    },
    send: async (message: { content?: string; embeds?: unknown[] }) => {
      if (sendFails.has(found.id)) throw new Error('Missing Access');
      messageCounter += 1;
      const stored: FakeMessage = {
        id: `msg-${messageCounter}`,
        channelId: found.id,
        content: message.content,
        embeds: message.embeds,
        deleted: false,
      };
      found.sent.push(stored);
      return { id: stored.id, channelId: found.id };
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
    members: { me: { id: FAKE_BOT_ID } },
    systemChannel: null,
    channels: {
      // discord.js отдаёт кэш каналов — адаптеры читают имена каналов отсюда.
      cache: {
        get: (id: string) => {
          const found = channels.get(id);
          return found ? { id: found.id, name: found.name } : undefined;
        },
        some: (predicate: (channel: { id: string; name: string; type: number }) => boolean) =>
          [...channels.values()].some((c) => predicate({ id: c.id, name: c.name, type: c.type })),
      },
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
        topic?: string;
        reason?: string;
      }) => {
        createCalls += 1;
        if (options.reason) createReasons.push(options.reason);
        if (options.topic) topics.push(options.topic);
        if (createFails.has(options.type)) {
          throw Object.assign(new Error('Missing Permissions'), { code: 50013 });
        }
        if (options.type === 0 && textCreateFails > 0) {
          textCreateFails -= 1;
          throw Object.assign(new Error('Invalid Form Body: channel name'), { code: 50035 });
        }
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
    failCreate: (type: number) => createFails.add(type),
    failNextTextCreates: (count: number) => {
      textCreateFails = count;
    },
    createReasons,
    topics,
    removeChannel: (id: string) => channels.delete(id),
    failSecure: (id: string) => secureFails.add(id),
    failSend: (id: string) => sendFails.add(id),
    failDeleteMessage: (messageId: string) => deleteFails.add(messageId),
    addAnnouncementChannel: (id = 'announce') => {
      channels.set(id, {
        id,
        name: 'maniac-game',
        type: 0,
        overwrites: [],
        parent: null,
        sent: [],
        deleted: false,
        securedCalls: 0,
      });
      return id;
    },
    messagesOf: (channelId: string) => channels.get(channelId)?.sent ?? [],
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
