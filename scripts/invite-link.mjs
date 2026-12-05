/**
 * Генератор ссылки приглашения бота: npm run invite
 *
 * Берёт Application ID из CLIENT_ID в .env, а если он не задан — из первой
 * части DISCORD_TOKEN (там закодирован ID бота, это публичная информация).
 * Сам токен НИКОГДА не печатается и никуда не отправляется.
 */
import 'dotenv/config';

/** Права, необходимые боту (сумма битов Discord permissions). */
const PERMISSIONS = [
  ['View Channels', 1 << 10],
  ['Send Messages', 1 << 11],
  ['Embed Links', 1 << 14],
  ['Read Message History', 1 << 16],
  ['Connect', 1 << 20],
  ['Speak', 1 << 21],
  ['Use Voice Activity', 1 << 25],
  // Приватные каналы выдачи ролей: создание каналов и настройка их прав.
  ['Manage Channels', 1 << 4],
  ['Manage Roles', 1 << 28],
];
const permissionsValue = PERMISSIONS.reduce((sum, [, bit]) => sum + bit, 0);
const SCOPES = 'bot applications.commands';

function resolveClientId() {
  const fromEnv = process.env.CLIENT_ID?.trim();
  if (fromEnv && /^\d{17,20}$/.test(fromEnv)) return { id: fromEnv, source: 'CLIENT_ID из .env' };

  const token = process.env.DISCORD_TOKEN?.trim();
  if (token && token.includes('.')) {
    try {
      const decoded = Buffer.from(token.split('.')[0], 'base64').toString('utf8').trim();
      if (/^\d{17,20}$/.test(decoded)) {
        return { id: decoded, source: 'ID бота из DISCORD_TOKEN' };
      }
    } catch {
      /* некорректный токен */
    }
  }
  return null;
}

const resolved = resolveClientId();
if (!resolved) {
  console.error('❌ Не удалось определить Application ID.');
  console.error('');
  console.error('Заполните в .env одно из:');
  console.error('  CLIENT_ID=123456789012345678   (Developer Portal → General Information → Application ID)');
  console.error('  DISCORD_TOKEN=ваш-токен-бота   (Developer Portal → Bot → Reset Token)');
  console.error('');
  console.error('Либо соберите ссылку вручную: Developer Portal → OAuth2 → URL Generator,');
  console.error('scopes: bot + applications.commands.');
  process.exit(1);
}

const url =
  `https://discord.com/authorize?client_id=${resolved.id}` +
  `&scope=${encodeURIComponent(SCOPES)}&permissions=${permissionsValue}`;

console.log(`Application ID: ${resolved.id} (${resolved.source})`);
console.log('');
console.log('Ссылка для приглашения бота (откройте в браузере и выберите сервер):');
console.log('');
console.log(url);
console.log('');
console.log(`Scopes: ${SCOPES}`);
console.log(`Права (${permissionsValue}): ${PERMISSIONS.map(([name]) => name).join(', ')}`);
console.log('');
console.log('Требуются права «Управление сервером» на целевом сервере.');
console.log('Если бот уже запущен, slash-команды зарегистрируются автоматически после приглашения.');
