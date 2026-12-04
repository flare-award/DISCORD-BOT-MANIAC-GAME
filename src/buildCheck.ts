import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from './logger.js';

export interface BuildStatus {
  /** Время сборки dist/index.js (мс) или null, если сборки нет. */
  builtAt: number | null;
  /** Время самого свежего исходника в src/ (файлы .ts, мс) или null, если исходников нет. */
  newestSourceAt: number | null;
  /** Исходники новее сборки — запущен устаревший код. */
  stale: boolean;
}

const TOLERANCE_MS = 1000;

function newestSourceMtime(dir: string): number {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, newestSourceMtime(full));
    } else if (entry.name.endsWith('.ts')) {
      newest = Math.max(newest, statSync(full).mtimeMs);
    }
  }
  return newest;
}

/** Сравнивает свежесть сборки и исходников (в продакшене без src/ проверка пропускается). */
export function inspectBuild(projectRoot: string): BuildStatus {
  const distEntry = join(projectRoot, 'dist', 'index.js');
  if (!existsSync(distEntry)) {
    return { builtAt: null, newestSourceAt: null, stale: false };
  }
  const builtAt = statSync(distEntry).mtimeMs;
  const srcDir = join(projectRoot, 'src');
  if (!existsSync(srcDir)) {
    return { builtAt, newestSourceAt: null, stale: false };
  }
  const newestSourceAt = newestSourceMtime(srcDir);
  return { builtAt, newestSourceAt, stale: newestSourceAt > builtAt + TOLERANCE_MS };
}

/** Пишет в лог отметку сборки и предупреждает, если запущен устаревший код. */
export function logBuildStatus(logger: Logger, projectRoot: string = process.cwd()): BuildStatus {
  const status = inspectBuild(projectRoot);
  if (status.builtAt !== null) {
    logger.info(`Сборка dist/: ${new Date(status.builtAt).toISOString()}`);
  }
  if (status.stale) {
    logger.warn('⚠️ ВНИМАНИЕ: исходники (src/) новее сборки (dist/) — запущен УСТАРЕВШИЙ код!');
    logger.warn('   Выполните: npm run build   (или npm run serve — сборка + запуск)');
    logger.warn('   После git pull всегда пересобирайте проект, иначе исправления не применятся.');
  }
  return status;
}
