import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, readConfig } from '../src/config.js';

test('конфигурация использует ID из запроса по умолчанию', () => {
  const config = readConfig({ DISCORD_TOKEN: 'test-token' });
  assert.equal(config.guildId, DEFAULTS.guildId);
  assert.equal(config.sourceUserId, DEFAULTS.sourceUserId);
  assert.equal(config.controllerUserId, DEFAULTS.controllerUserId);
  assert.equal(config.textEchoEnabled, true);
  assert.equal(config.voiceEchoEnabled, false);
  assert.equal(config.voiceMode, 'relay');
  assert.match(config.botNickname, /бот/);
});

test('конфигурация отклоняет некорректный Discord ID', () => {
  assert.throws(
    () => readConfig({ DISCORD_TOKEN: 'test-token', GUILD_ID: 'not-an-id' }),
    /GUILD_ID должен быть Discord snowflake/,
  );
});

test('конфигурация принимает только прозрачный relay или TTS режим', () => {
  assert.equal(readConfig({ DISCORD_TOKEN: 'test-token', VOICE_MODE: 'tts' }).voiceMode, 'tts');
  assert.throws(
    () => readConfig({ DISCORD_TOKEN: 'test-token', VOICE_MODE: 'clone' }),
    /VOICE_MODE должен быть relay или tts/,
  );
});
