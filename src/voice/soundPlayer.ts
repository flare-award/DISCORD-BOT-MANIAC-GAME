import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  type AudioPlayer,
  type PlayerSubscription,
  type VoiceConnection,
} from '@discordjs/voice';
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';
import { SOUND_EXTENSIONS } from '../constants.js';
import type { Logger } from '../logger.js';
import type { SoundPort } from '../game/ports.js';
import type { SoundName, SoundResult } from '../types.js';

const PLAY_START_TIMEOUT_MS = 7_000;

/** Путь к ffmpeg: FFMPEG_PATH → бинарник из @ffmpeg-installer → системный ffmpeg. */
export function resolveFfmpegPath(logger?: Logger): string {
  const fromEnv = process.env.FFMPEG_PATH?.trim();
  if (fromEnv) {
    if (existsSync(fromEnv)) return fromEnv;
    logger?.warn(`FFMPEG_PATH «${fromEnv}» не найден, использую встроенный ffmpeg.`);
  }
  try {
    if (ffmpegInstaller.path && existsSync(ffmpegInstaller.path)) return ffmpegInstaller.path;
  } catch {
    /* пакет не установлен для этой платформы */
  }
  return 'ffmpeg';
}

export interface SoundPlayerOptions {
  soundsDir: string;
  ffmpegPath: string;
  logger: Logger;
  getConnection: () => VoiceConnection | null;
}

/**
 * Воспроизведение звуков в голосовом канале.
 *
 * Аудио декодируется ffmpeg (MP3, OGG, WAV, OPUS, M4A, FLAC, AAC) в PCM 48 кГц
 * stereo и подаётся в AudioPlayer. Ошибки звука возвращаются как SoundResult
 * и никогда не ломают игровое состояние.
 */
export class DiscordSoundPlayer implements SoundPort {
  private readonly options: SoundPlayerOptions;
  private readonly player: AudioPlayer;
  private subscription: PlayerSubscription | null = null;
  private subscribedConnection: VoiceConnection | null = null;
  private currentProcess: ChildProcess | null = null;
  private activeCleanup: (() => void) | null = null;
  private attaching = false;

  constructor(options: SoundPlayerOptions) {
    this.options = options;
    this.player = createAudioPlayer({
      behaviors: { noSubscriber: NoSubscriberBehavior.Stop },
    });
    this.player.on('error', (error) => {
      this.options.logger.error('Ошибка аудиоплеера', error);
    });
    this.player.on('stateChange', (oldState, newState) => {
      this.options.logger.debug(`Аудиоплеер: ${oldState.status} → ${newState.status}`);
    });
  }

  /** Подписка плеера на текущее голосовое соединение. */
  attach(connection: VoiceConnection): void {
    // Защита от ре-ентерабельности: connection.subscribe() присваивает state
    // голосового соединения, что синхронно испускает stateChange. Обработчик
    // может снова вызвать attach() ДО того, как subscription присвоен.
    if (this.attaching) return;
    if (this.subscribedConnection === connection && this.subscription) return;

    this.attaching = true;
    try {
      this.subscription?.unsubscribe();
      this.subscribedConnection = connection;
      this.subscription = connection.subscribe(this.player) ?? null;
      if (!this.subscription) {
        this.options.logger.warn('Не удалось подписать аудиоплеер на голосовое соединение.');
      }
    } finally {
      this.attaching = false;
    }
  }

  private resolveFile(sound: SoundName): string | null {
    for (const ext of SOUND_EXTENSIONS) {
      const path = join(this.options.soundsDir, `${sound}${ext}`);
      if (existsSync(path)) return path;
    }
    return null;
  }

  private stopCurrent(): void {
    this.activeCleanup?.();
    this.activeCleanup = null;
    try {
      this.player.stop(true);
    } catch {
      /* плеер уже остановлен */
    }
  }

  async play(sound: SoundName): Promise<SoundResult> {
    const file = this.resolveFile(sound);
    if (!file) {
      return {
        ok: false,
        error: `файл не найден. Положите \`${sound}.mp3\` (или .ogg/.wav/.opus/.m4a/.flac/.aac) в папку assets/sounds/.`,
      };
    }

    const connection = this.options.getConnection();
    if (!connection || connection.state.status !== VoiceConnectionStatus.Ready) {
      return { ok: false, error: 'голосовое соединение не активно.' };
    }
    this.attach(connection);
    if (!this.subscription) {
      return { ok: false, error: 'не удалось подписаться на голосовое соединение.' };
    }

    this.stopCurrent();

    let proc: ChildProcess;
    try {
      proc = spawn(
        this.options.ffmpegPath,
        ['-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1'],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch (error) {
      return { ok: false, error: `не удалось запустить ffmpeg: ${error instanceof Error ? error.message : String(error)}` };
    }

    this.currentProcess = proc;
    let stderr = '';
    proc.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 2000) stderr += chunk.toString('utf8');
    });
    proc.on('error', (error) => {
      this.options.logger.warn(`ffmpeg: ${error.message}`);
    });
    // EPIPE при принудительной остановке — нормальная ситуация.
    proc.stdout?.on('error', () => undefined);

    const cleanup = () => {
      if (this.currentProcess === proc) this.currentProcess = null;
      if (this.activeCleanup === cleanup) this.activeCleanup = null;
      this.player.off('stateChange', onStateChange);
      try {
        proc.kill('SIGKILL');
      } catch {
        /* процесс уже завершился */
      }
    };
    const onStateChange = (_old: unknown, newState: { status: AudioPlayerStatus }) => {
      if (newState.status === AudioPlayerStatus.Idle) cleanup();
    };
    this.activeCleanup = cleanup;
    this.player.on('stateChange', onStateChange);

    const resource = createAudioResource(proc.stdout!, { inputType: StreamType.Raw });
    this.player.play(resource);

    try {
      await entersState(this.player, AudioPlayerStatus.Playing, PLAY_START_TIMEOUT_MS);
      return { ok: true };
    } catch {
      cleanup();
      const detail = stderr.trim();
      return {
        ok: false,
        error: detail ? `ffmpeg: ${detail.slice(0, 300)}` : 'плеер не начал воспроизведение (таймаут или повреждённый файл).',
      };
    }
  }

  dispose(): void {
    this.stopCurrent();
    this.subscription?.unsubscribe();
    this.subscription = null;
    this.subscribedConnection = null;
  }
}
