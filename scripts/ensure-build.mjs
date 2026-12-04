/**
 * Авто-пересборка перед `npm start` (npm-хук prestart).
 *
 * Проблема: `git pull` обновляет src/, но `npm start` запускает старый dist/.
 * Этот скрипт пересобирает проект, только если сборка устарела, и молча
 * пропускает сборку, если всё актуально (быстрый старт, работает в продакшене).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const distEntry = join(root, 'dist', 'index.js');
const srcDir = join(root, 'src');
const TOLERANCE_MS = 1000;

function newestMtime(dir) {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, newestMtime(full));
    } else if (entry.name.endsWith('.ts')) {
      newest = Math.max(newest, statSync(full).mtimeMs);
    }
  }
  return newest;
}

const distExists = existsSync(distEntry);
const distTime = distExists ? statSync(distEntry).mtimeMs : 0;
const srcTime = existsSync(srcDir) ? newestMtime(srcDir) : 0;
const stale = !distExists || srcTime > distTime + TOLERANCE_MS;

if (!stale) process.exit(0);

const tscBin = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
if (!existsSync(tscBin)) {
  console.warn(
    '⚠️  Сборка dist/ устарела, но TypeScript не установлен (продакшен без dev-зависимостей).\n' +
      '    Запустите с актуальной сборкой: npm install && npm run build',
  );
  process.exit(0);
}

console.log(distExists
  ? '🔨 Исходники новее сборки — пересобираю проект перед запуском…'
  : '🔨 Сборка не найдена — собираю проект перед запуском…');

const result = spawnSync(process.execPath, [tscBin, '-p', join(root, 'tsconfig.json')], {
  stdio: 'inherit',
  cwd: root,
});
process.exit(result.status ?? 1);
