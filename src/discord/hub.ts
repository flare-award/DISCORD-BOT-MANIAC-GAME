import type { VoiceConnection } from '@discordjs/voice';
import type { Client, Guild } from 'discord.js';
import type { AppConfig } from '../config.js';
import type { GameDatabase } from '../db/database.js';
import { GameManager } from '../game/gameManager.js';
import type { Logger } from '../logger.js';
import { DiscordSoundPlayer, resolveFfmpegPath } from '../voice/soundPlayer.js';
import { DiscordVoiceService } from '../voice/voiceService.js';
import { DiscordMessaging } from './messaging.js';
import { RoleChannelManager } from './roleChannels.js';

interface GuildEntry {
  manager: GameManager;
  voice: DiscordVoiceService;
  sounds: DiscordSoundPlayer;
}

/**
 * Реестр игровых менеджеров: по одному на сервер.
 * Каждый менеджер получает свои адаптеры голоса, звука и сообщений.
 */
export class GameHub {
  private readonly entries = new Map<string, GuildEntry>();
  private readonly ffmpegPath: string;

  constructor(
    private readonly client: Client,
    private readonly config: AppConfig,
    private readonly db: GameDatabase,
    private readonly logger: Logger,
  ) {
    this.ffmpegPath = resolveFfmpegPath(logger);
    this.logger.info(`ffmpeg: ${this.ffmpegPath}`);
  }

  /** Существующий менеджер без создания (для маршрутизации событий). */
  peek(guildId: string): GameManager | null {
    return this.entries.get(guildId)?.manager ?? null;
  }

  forGuild(guild: Guild): GameManager {
    const existing = this.entries.get(guild.id);
    if (existing) return existing.manager;

    const logger = this.logger.child(`guild:${guild.id}`);
    let manager!: GameManager;

    const voice = new DiscordVoiceService(guild, logger.child('voice'), {
      onConnectionReady: (connection: VoiceConnection) => sounds.attach(connection),
      onConnectionLost: (final: boolean) => manager.handleVoiceConnectionLost(final),
    });
    const sounds = new DiscordSoundPlayer({
      soundsDir: this.config.soundsDir,
      ffmpegPath: this.ffmpegPath,
      logger: logger.child('sounds'),
      getConnection: () => voice.connection,
    });
    const roleChannels = new RoleChannelManager(guild, this.client, this.db, logger.child('role-channels'));
    const messaging = new DiscordMessaging(
      guild,
      this.client,
      logger.child('messaging'),
      () => manager.getAnnouncementTarget(),
      () => manager.voiceChannelId,
      roleChannels,
      this.db,
    );

    manager = new GameManager({
      guildId: guild.id,
      guildName: guild.name,
      db: this.db,
      voice,
      sounds,
      messaging,
      logger: logger.child('game'),
      preparationSeconds: this.config.preparationSeconds,
      defaultRoundMinutes: this.config.defaultRoundMinutes,
    });

    this.entries.set(guild.id, { manager, voice, sounds });
    return manager;
  }

  disposeAll(): void {
    for (const entry of this.entries.values()) {
      entry.manager.dispose();
      entry.sounds.dispose();
      entry.voice.dispose();
    }
    this.entries.clear();
  }
}
