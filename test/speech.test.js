import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCommand, normalizeTranscript, tokenizeCommand } from '../src/speech.js';

test('командный шаблон разбирается без shell', () => {
  assert.deepEqual(tokenizeCommand('whisper-cli -f "{input}" --no-timestamps'), [
    'whisper-cli',
    '-f',
    '{input}',
    '--no-timestamps',
  ]);
  assert.deepEqual(buildCommand('piper --output_file {output}', { output: '/tmp/out.wav' }), [
    'piper',
    '--output_file',
    '/tmp/out.wav',
  ]);
});

test('распознанный текст очищается от нулевых байтов и таймкодов', () => {
  assert.equal(normalizeTranscript('[00:01.20] \u0000 Привет мир'), 'Привет мир');
});
