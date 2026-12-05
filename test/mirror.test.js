import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMirrorEditPayloads,
  buildMirrorPayloads,
  getAttachmentFiles,
  hasEchoableMessage,
} from '../src/mirror.js';

function makeMessage({ content = '', attachments = [] } = {}) {
  return {
    content,
    attachments: new Map(
      attachments.map((attachment, index) => [attachment.id ?? String(index), attachment]),
    ),
  };
}

test('вложения источника превращаются в файлы зеркального сообщения', () => {
  const message = makeMessage({
    attachments: [{ id: '1', url: 'https://cdn.example/photo.png', name: 'photo.png' }],
  });
  const files = getAttachmentFiles(message);
  assert.deepEqual(files, [{ attachment: 'https://cdn.example/photo.png', name: 'photo.png' }]);
  assert.equal(hasEchoableMessage(message), true);
  assert.deepEqual(buildMirrorPayloads(message, 'Echo · бот')[0].files, files);
});

test('при редактировании отсутствие вложений удаляет прежние файлы', () => {
  const message = makeMessage({ content: 'обновлено' });
  const [payload] = buildMirrorEditPayloads(message, 'Echo · бот');
  assert.deepEqual(payload.files, []);
  assert.match(payload.content, /обновлено/);
});
