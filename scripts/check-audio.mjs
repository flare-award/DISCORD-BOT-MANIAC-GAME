/**
 * Диагностика аудиотракта без Discord: npm run check:audio
 *
 * 1. Проверяет ffmpeg (встроенный или FFMPEG_PATH).
 * 2. Генерирует тестовый тон, декодирует его тем же конвейером, что и бот
 *    (PCM s16le 48 кГц stereo), и кодирует кадр Opus-энкодером opusscript.
 * 3. Если в assets/sounds/ лежат реальные файлы — декодирует и их.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';
import OpusScript from 'opusscript';

const ffmpegPath = process.env.FFMPEG_PATH?.trim() || ffmpegInstaller.path;
const soundsDir = join(process.cwd(), 'assets', 'sounds');
const extensions = ['.mp3', '.ogg', '.wav', '.opus', '.m4a', '.flac', '.aac'];
const sounds = ['game_start', 'maniac_win', 'survivors_win'];

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let stderr = '';
    proc.stdout.on('data', (c) => chunks.push(c));
    proc.stderr.on('data', (c) => { stderr += c.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`ffmpeg exit ${code}: ${stderr.trim().slice(0, 300)}`));
    });
  });
}

/** Нормализует имя: убирает расширения, регистр, пробелы, дефисы и подчёркивания. */
function normalizeName(fileName) {
  return fileName
    .replace(/(\.[a-z0-9]+)+$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Ищет похожие файлы для недостающего звука.
 * Частая ошибка Windows: скрытые расширения → «game_start.mp3.mp3».
 */
function findSimilar(sound, expectedExt) {
  if (!existsSync(soundsDir)) return [];
  const target = normalizeName(sound);
  return readdirSync(soundsDir)
    .filter((name) => normalizeName(name) === target && name !== `${sound}${expectedExt}`)
    .map((name) => {
      const doubleExt = /\.mp3\.mp3$/i.test(name);
      return doubleExt
        ? `«${name}» — двойное расширение (Windows скрывает расширения). Переименуйте в ${sound}${expectedExt}`
        : `«${name}» — переименуйте в ${sound}${expectedExt}`;
    });
}

async function main() {
  console.log(`ffmpeg: ${ffmpegPath}`);
  if (!existsSync(ffmpegPath) && ffmpegPath !== 'ffmpeg') {
    throw new Error('ffmpeg не найден. Установите зависимости (npm install) или задайте FFMPEG_PATH.');
  }

  const tmp = mkdtempSync(join(tmpdir(), 'maniac-audio-'));
  try {
    // 1. Тестовый тон → PCM тем же конвейером, что использует бот.
    const tone = join(tmp, 'tone.wav');
    await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', tone]);
    const pcm = await runFfmpeg([
      '-hide_banner', '-loglevel', 'error', '-i', tone, '-vn', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1',
    ]);
    const expectedBytes = 48000 * 2 * 2; // 1 секунда, 16 бит, stereo
    if (pcm.length < expectedBytes * 0.9) {
      throw new Error(`PCM слишком короткий: ${pcm.length} байт (ожидалось ~${expectedBytes})`);
    }
    console.log(`✅ Декодирование ffmpeg → PCM: ${pcm.length} байт (~${(pcm.length / expectedBytes).toFixed(2)} с)`);

    // 2. Opus-энкодер (тот же, что использует @discordjs/voice).
    const encoder = new OpusScript(48000, 2);
    const frame = pcm.subarray(0, 960 * 2 * 2); // 20 мс
    const encoded = encoder.encode(frame, 960);
    if (!encoded || encoded.length === 0) throw new Error('Opus-энкодер вернул пустой кадр');
    console.log(`✅ Opus (opusscript): кадр 20 мс → ${encoded.length} байт`);
    encoder.delete();

    // 3. Реальные файлы звуков.
    let found = 0;
    for (const sound of sounds) {
      const file = extensions.map((ext) => join(soundsDir, `${sound}${ext}`)).find((p) => existsSync(p));
      if (!file) {
        console.log(`⚠️  ${sound}: файл не найден в assets/sounds/ (бот сообщит об этом админам, игра не сломается)`);
        for (const hint of findSimilar(sound, '.mp3')) {
          console.log(`    ↳ Похожий файл: ${hint}`);
        }
        continue;
      }
      const decoded = await runFfmpeg([
        '-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1',
      ]);
      const seconds = decoded.length / expectedBytes;
      console.log(`✅ ${sound}: ${file.split(/[\\/]/).pop()} декодируется, ~${seconds.toFixed(1)} с`);
      found += 1;
    }
    console.log(found === sounds.length
      ? '\n🎉 Аудиотракт полностью готов: все три звука на месте и декодируются.'
      : `\nГотово: ${found}/${sounds.length} звуков найдено. Добавьте недостающие файлы в assets/sounds/.`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`❌ Проверка аудио не прошла: ${error.message}`);
  process.exit(1);
});
