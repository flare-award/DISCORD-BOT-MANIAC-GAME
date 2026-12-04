import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectBuild } from '../src/buildCheck.js';

const temps: string[] = [];

function makeProject(): string {
  const root = mkdtempSync(join(tmpdir(), 'maniac-build-'));
  temps.push(root);
  mkdirSync(join(root, 'dist'), { recursive: true });
  mkdirSync(join(root, 'src', 'voice'), { recursive: true });
  return root;
}

function writeAt(path: string, seconds: number): void {
  writeFileSync(path, '// test', 'utf8');
  utimesSync(path, seconds, seconds);
}

afterEach(() => {
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('Проверка свежести сборки', () => {
  it('сборка новее исходников — не устарела', () => {
    const root = makeProject();
    writeAt(join(root, 'src', 'index.ts'), 1000);
    writeAt(join(root, 'src', 'voice', 'voiceService.ts'), 1500);
    writeAt(join(root, 'dist', 'index.js'), 2000);
    const status = inspectBuild(root);
    expect(status.stale).toBe(false);
    expect(status.builtAt).toBe(2000 * 1000);
  });

  it('исходники новее сборки (после git pull) — устарела', () => {
    const root = makeProject();
    writeAt(join(root, 'dist', 'index.js'), 1000);
    writeAt(join(root, 'src', 'index.ts'), 1000);
    // Один изменённый файл во вложенной папке — как после pull с фиксом голоса.
    writeAt(join(root, 'src', 'voice', 'voiceService.ts'), 5000);
    const status = inspectBuild(root);
    expect(status.stale).toBe(true);
    expect(status.newestSourceAt).toBe(5000 * 1000);
  });

  it('учитывает вложенные папки src/', () => {
    const root = makeProject();
    mkdirSync(join(root, 'src', 'a', 'b', 'c'), { recursive: true });
    writeAt(join(root, 'dist', 'index.js'), 1000);
    writeAt(join(root, 'src', 'a', 'b', 'c', 'deep.ts'), 9000);
    expect(inspectBuild(root).stale).toBe(true);
  });

  it('продакшен без исходников — проверка пропускается', () => {
    const root = makeProject();
    rmSync(join(root, 'src'), { recursive: true, force: true });
    writeAt(join(root, 'dist', 'index.js'), 1000);
    const status = inspectBuild(root);
    expect(status.stale).toBe(false);
    expect(status.newestSourceAt).toBeNull();
  });

  it('нет сборки — builtAt null (пересборку сделает prestart)', () => {
    const root = makeProject();
    writeAt(join(root, 'src', 'index.ts'), 1000);
    const status = inspectBuild(root);
    expect(status.builtAt).toBeNull();
    expect(status.stale).toBe(false);
  });

  it('мелкая разница во времени не даёт ложного срабатывания', () => {
    const root = makeProject();
    writeAt(join(root, 'dist', 'index.js'), 1000);
    writeAt(join(root, 'src', 'index.ts'), 1000.5);
    expect(inspectBuild(root).stale).toBe(false);
  });
});
