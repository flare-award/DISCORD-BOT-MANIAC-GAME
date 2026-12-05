import test from 'node:test';
import assert from 'node:assert/strict';
import { validateVoiceDependencies } from '../src/voice.js';

test('голосовой режим явно сообщает о незаполненных STT/TTS настройках', () => {
  assert.deepEqual(validateVoiceDependencies({}), ['VOICE_STT_COMMAND', 'VOICE_TTS_COMMAND']);
  assert.deepEqual(validateVoiceDependencies({ sttCommand: 'whisper-cli' }), ['VOICE_TTS_COMMAND']);
});
