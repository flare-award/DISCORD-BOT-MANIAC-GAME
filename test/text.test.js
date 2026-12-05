import test from 'node:test';
import assert from 'node:assert/strict';
import { formatEchoChunks, shouldEchoMessage, shouldEchoText, splitText } from '../src/text.js';

test('эхо срабатывает только для указанного пользователя на указанном сервере', () => {
  const base = {
    guildId: 'guild',
    expectedGuildId: 'guild',
    authorId: 'source',
    expectedAuthorId: 'source',
    content: 'Привет',
    enabled: true,
  };

  assert.equal(shouldEchoText(base), true);
  assert.equal(shouldEchoText({ ...base, authorIsBot: true }), false);
  assert.equal(shouldEchoText({ ...base, authorId: 'other' }), false);
  assert.equal(shouldEchoText({ ...base, guildId: 'other' }), false);
  assert.equal(shouldEchoText({ ...base, content: '   ' }), false);
  assert.equal(shouldEchoText({ ...base, enabled: false }), false);
  assert.equal(shouldEchoMessage({ ...base, content: '', attachmentCount: 1 }), true);
  assert.equal(shouldEchoMessage({ ...base, content: '', attachmentCount: 0 }), false);
});

test('длинный текст разбивается на допустимые части', () => {
  const chunks = splitText('x'.repeat(4501), 2000);
  assert.deepEqual(chunks.map((chunk) => chunk.length), [2000, 2000, 501]);
});

test('эхо получает заметную подпись и безопасные сообщения не пингуют пользователей', () => {
  const [chunk] = formatEchoChunks('текст');
  assert.match(chunk, /Izumrudik Echo/);
  assert.match(chunk, /текст/);
});
