import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20_000,
    hookTimeout: 20_000,
    // Игровая логика тестируется с фейковыми таймерами и фейковыми Discord-портами.
    // Последовательный прогон в одном воркере — детерминированно и без лишних предупреждений.
    fileParallelism: false,
    isolate: false,
  },
});
