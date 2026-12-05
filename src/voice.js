import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import prism from 'prism-media';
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
import { formatEchoChunks } from './text.js';
import { synthesizeSpeech, transcribeWav } from './speech.js';

const SAMPLE_RATE = 48_000;
const CHANNELS = 2;
const BYTES_PER_SAMPLE = 2;

export function validateVoiceDependencies({ sttCommand = '', ttsCommand = '' } = {}) {
  const missing = [];
  if (!String(sttCommand).trim()) missing.push('VOICE_STT_COMMAND');
  if (!String(ttsCommand).trim()) missing.push('VOICE_TTS_COMMAND');

  if (String(ttsCommand).trim()) {
    try {
      prism.FFmpeg.getInfo();
    } catch {
      missing.push('ffmpeg в PATH');
    }
  }

  return missing;
}

function createWavHeader(dataLength) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataLength, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM fmt chunk length
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(CHANNELS, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE, 28);
  header.writeUInt16LE(CHANNELS * BYTES_PER_SAMPLE, 32);
  header.writeUInt16LE(BYTES_PER_SAMPLE * 8, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataLength, 40);
  return header;
}

export function pcmToWav(chunks) {
  const pcm = Buffer.concat(chunks);
  return Buffer.concat([createWavHeader(pcm.length), pcm]);
}

/**
 * Сессия принимает только аудио указанного SOURCE_USER_ID, переводит его
 * через локальную STT-команду и озвучивает нейтральным TTS-голосом. Здесь
 * намеренно нет voice cloning: результат всегда обозначается как бот.
 */
export class VoiceEchoSession {
  constructor({
    guild,
    voiceChannel,
    sourceUserId,
    announceChannel,
    label,
    sttCommand,
    ttsCommand,
    tempDir,
    logger = console,
  }) {
    this.guild = guild;
    this.voiceChannel = voiceChannel;
    this.sourceUserId = sourceUserId;
    this.announceChannel = announceChannel;
    this.label = label;
    this.sttCommand = sttCommand;
    this.ttsCommand = ttsCommand;
    this.tempDir = tempDir;
    this.logger = logger;

    this.connection = null;
    this.player = null;
    this.stopping = false;
    this.capturing = false;
    this.speechQueue = [];
    this.drainPromise = null;
    this.onSpeakingStart = (userId) => {
      this.logger.log(`[voice] speaking start: ${userId}`);
      if (userId === this.sourceUserId) void this.captureSourceSpeech();
    };
  }

  async start() {
    await fs.mkdir(this.tempDir, { recursive: true });

    this.connection = joinVoiceChannel({
      channelId: this.voiceChannel.id,
      guildId: this.guild.id,
      adapterCreator: this.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });

    this.connection.on('error', (error) => {
      this.logger.error('[voice] connection error:', error);
    });

    try {
      await entersState(this.connection, VoiceConnectionStatus.Ready, 15_000);
    } catch (error) {
      this.connection.destroy();
      this.connection = null;
      throw new Error(`Не удалось подключиться к голосовому каналу: ${error.message}`);
    }

    this.player = createAudioPlayer();
    this.player.on('error', (error) => {
      this.logger.error('[voice] audio player error:', error);
    });
    this.connection.subscribe(this.player);
    this.connection.receiver.speaking.on('start', this.onSpeakingStart);
    this.logger.log(`[voice] подключён к каналу ${this.voiceChannel.name ?? this.voiceChannel.id}; ожидаю речь пользователя ${this.sourceUserId}`);

    return this;
  }

  async captureSourceSpeech() {
    if (this.stopping || this.capturing || !this.connection) return;
    if (!this.sttCommand) {
      this.logger.warn('[voice] VOICE_STT_COMMAND не задан; голосовой режим не распознаёт речь.');
      return;
    }

    this.capturing = true;
    let wavPath;

    try {
      const opusStream = this.connection.receiver.subscribe(this.sourceUserId, {
        end: {
          behavior: EndBehaviorType.AfterSilence,
          duration: 900,
        },
      });
      const decoder = new prism.opus.Decoder({
        frameSize: 960,
        channels: CHANNELS,
        rate: SAMPLE_RATE,
      });
      const pcmStream = opusStream.pipe(decoder);
      const chunks = [];

      for await (const chunk of pcmStream) {
        chunks.push(Buffer.from(chunk));
      }

      const dataLength = chunks.reduce((total, chunk) => total + chunk.length, 0);
      this.logger.log(`[voice] получено PCM-аудио: ${dataLength} байт`);
      if (dataLength < SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE * 0.08) {
        this.logger.warn('[voice] аудиофрагмент слишком короткий, пропускаю.');
        return;
      }

      wavPath = path.join(this.tempDir, `input-${randomUUID()}.wav`);
      await fs.writeFile(wavPath, pcmToWav(chunks));
      const transcript = await transcribeWav(wavPath, this.sttCommand);
      if (transcript) {
        this.logger.log(`[voice] STT распознал текст длиной ${transcript.length}`);
        this.enqueue(transcript);
      } else {
        this.logger.warn('[voice] STT не вернул текст. Проверьте модель и язык распознавания.');
      }
    } catch (error) {
      if (!this.stopping) this.logger.error('[voice] ошибка распознавания:', error);
    } finally {
      this.capturing = false;
      if (wavPath) await fs.unlink(wavPath).catch(() => {});
    }
  }

  enqueue(text) {
    if (this.stopping || !text) return;
    this.speechQueue.push(text);
    this.ensureDrain();
  }

  ensureDrain() {
    if (this.drainPromise || this.stopping) return;

    this.drainPromise = this.drainSpeechQueue()
      .catch((error) => {
        if (!this.stopping) this.logger.error('[voice] ошибка очереди TTS:', error);
      })
      .finally(() => {
        this.drainPromise = null;
        if (this.speechQueue.length && !this.stopping) this.ensureDrain();
      });
  }

  async drainSpeechQueue() {
    while (this.speechQueue.length && !this.stopping) {
      const text = this.speechQueue.shift();
      if (!text) continue;

      await this.announce(text);
      if (!this.ttsCommand || !this.player) {
        this.logger.warn('[voice] TTS не настроен или аудиоплеер недоступен; текст опубликован, но звук не воспроизведён.');
        continue;
      }

      const outputPath = path.join(this.tempDir, `output-${randomUUID()}.wav`);
      try {
        this.logger.log('[voice] запускаю TTS...');
        await synthesizeSpeech(text, outputPath, this.ttsCommand);
        const resource = createAudioResource(outputPath, { inputType: StreamType.Arbitrary });
        this.player.play(resource);
        await entersState(this.player, AudioPlayerStatus.Idle, 120_000);
        this.logger.log('[voice] TTS-аудио воспроизведено.');
      } catch (error) {
        if (!this.stopping) this.logger.error('[voice] ошибка TTS:', error);
      } finally {
        await fs.unlink(outputPath).catch(() => {});
      }
    }
  }

  async announce(text) {
    if (!this.announceChannel?.send) return;
    for (const content of formatEchoChunks(text, this.label)) {
      await this.announceChannel.send({
        content: `🗣️ ${content}`,
        allowedMentions: { parse: [] },
      });
    }
  }

  async destroy() {
    this.stopping = true;
    this.speechQueue.length = 0;
    this.connection?.receiver?.speaking?.removeListener('start', this.onSpeakingStart);
    this.player?.stop(true);
    this.connection?.destroy();
    this.connection = null;
    this.player = null;
  }
}
