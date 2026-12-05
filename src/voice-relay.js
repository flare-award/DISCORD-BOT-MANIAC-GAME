import {
  AudioPlayerStatus,
  EndBehaviorType,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
} from '@discordjs/voice';

/**
 * Прозрачный live relay: передаёт исходные Opus-пакеты указанного участника
 * без распознавания и повторной синтезации. Режим используется только с
 * явным согласием источника и публичной подписью «Echo · бот».
 */
export class VoiceRelaySession {
  constructor({
    guild,
    voiceChannel,
    sourceUserId,
    logger = console,
  }) {
    this.guild = guild;
    this.voiceChannel = voiceChannel;
    this.sourceUserId = sourceUserId;
    this.logger = logger;

    this.connection = null;
    this.player = null;
    this.relaying = false;
    this.stopping = false;
    this.onSpeakingStart = (userId) => {
      this.logger.log(`[voice-relay] speaking start: ${userId}`);
      if (userId === this.sourceUserId) void this.relaySourceAudio();
    };
  }

  async start() {
    this.connection = joinVoiceChannel({
      channelId: this.voiceChannel.id,
      guildId: this.guild.id,
      adapterCreator: this.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });

    this.connection.on('error', (error) => {
      this.logger.error('[voice-relay] connection error:', error);
    });
    this.connection.on('stateChange', (oldState, newState) => {
      const detail = newState.closeCode ? ` (closeCode: ${newState.closeCode})` : '';
      this.logger.log(`[voice-relay] connection state: ${oldState.status} -> ${newState.status}${detail}`);
    });

    try {
      await entersState(this.connection, VoiceConnectionStatus.Ready, 30_000);
    } catch (error) {
      this.logger.error('[voice-relay] voice connection did not become ready:', {
        message: error.message,
        state: this.connection?.state?.status,
        closeCode: this.connection?.state?.closeCode,
      });
      this.connection.destroy();
      this.connection = null;
      throw new Error(`Не удалось подключиться к голосовому каналу: ${error.message}`);
    }

    this.player = createAudioPlayer();
    this.player.on('error', (error) => {
      this.logger.error('[voice-relay] audio player error:', error);
    });
    this.player.on('stateChange', (oldState, newState) => {
      this.logger.log(`[voice-relay] player state: ${oldState.status} -> ${newState.status}`);
    });
    this.connection.subscribe(this.player);
    this.connection.receiver.speaking.on('start', this.onSpeakingStart);
    this.logger.log(
      `[voice-relay] подключён к каналу ${this.voiceChannel.name ?? this.voiceChannel.id}; передаю только аудио ${this.sourceUserId}`,
    );

    return this;
  }

  async relaySourceAudio() {
    if (this.stopping || this.relaying || !this.connection || !this.player) return;

    this.relaying = true;
    try {
      this.logger.log(`[voice-relay] подписываюсь на аудио ${this.sourceUserId}`);
      const sourceStream = this.connection.receiver.subscribe(this.sourceUserId, {
        end: {
          behavior: EndBehaviorType.AfterSilence,
          duration: 300,
        },
      });
      sourceStream.once('end', () => {
        this.logger.log('[voice-relay] входящий аудиофрагмент завершён.');
      });
      const resource = createAudioResource(sourceStream, {
        inputType: StreamType.Opus,
      });

      this.player.play(resource);
      await entersState(this.player, AudioPlayerStatus.Idle, 120_000);
      this.logger.log('[voice-relay] фрагмент передан.');
    } catch (error) {
      if (!this.stopping) this.logger.error('[voice-relay] ошибка передачи аудио:', error);
    } finally {
      this.relaying = false;
    }
  }

  async destroy() {
    this.stopping = true;
    this.connection?.receiver?.speaking?.removeListener('start', this.onSpeakingStart);
    this.player?.stop(true);
    this.connection?.destroy();
    this.connection = null;
    this.player = null;
  }
}
