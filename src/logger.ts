import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

export interface LoggerOptions {
  level: LogLevel;
  /** Папка для файлов логов (по файлу на день). null — только консоль. */
  dir: string | null;
}

function serializeMeta(value: unknown): string {
  if (value instanceof Error) {
    return value.stack ?? `${value.name}: ${value.message}`;
  }
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Простой уровневый логгер: консоль + необязательный файл logs/YYYY-MM-DD.log.
 * Ошибки всегда пишутся с полным стеком.
 */
export class Logger {
  private readonly options: LoggerOptions;
  private readonly scope: string;

  constructor(options: LoggerOptions, scope = 'bot') {
    this.options = options;
    this.scope = scope;
    if (options.dir) {
      try {
        mkdirSync(options.dir, { recursive: true });
      } catch {
        // Если папку создать нельзя — продолжаем с консолью.
      }
    }
  }

  child(scope: string): Logger {
    return new Logger(this.options, `${this.scope}:${scope}`);
  }

  debug(message: string, ...meta: unknown[]): void {
    this.write('debug', message, meta);
  }

  info(message: string, ...meta: unknown[]): void {
    this.write('info', message, meta);
  }

  warn(message: string, ...meta: unknown[]): void {
    this.write('warn', message, meta);
  }

  error(message: string, ...meta: unknown[]): void {
    this.write('error', message, meta);
  }

  private write(level: Exclude<LogLevel, 'silent'>, message: string, meta: unknown[]): void {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[this.options.level]) return;
    const timestamp = new Date().toISOString();
    const extra = meta.length > 0 ? ` | ${meta.map(serializeMeta).join(' | ')}` : '';
    const line = `${timestamp} [${level.toUpperCase().padEnd(5)}] [${this.scope}] ${message}${extra}`;

    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);

    if (this.options.dir) {
      try {
        const day = timestamp.slice(0, 10);
        appendFileSync(join(this.options.dir, `${day}.log`), line + '\n', 'utf8');
      } catch {
        // Файловый лог не должен ронять бота.
      }
    }
  }
}

/** Логгер по умолчанию для раннего старта; перенастраивается в index.ts. */
export const rootLogger = new Logger({ level: 'info', dir: null });
