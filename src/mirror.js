import { formatEchoChunks } from './text.js';

function attachmentCount(message) {
  return message.attachments?.size ?? 0;
}

export function hasEchoableMessage(message) {
  return Boolean(message.content?.trim() || attachmentCount(message) > 0);
}

export function getAttachmentFiles(message) {
  return [...(message.attachments?.values?.() ?? [])]
    .filter((attachment) => typeof attachment.url === 'string' && attachment.url.length > 0)
    .map((attachment, index) => ({
      attachment: attachment.url,
      name: attachment.name || `attachment-${attachment.id || index + 1}`,
    }));
}

function createPayload(content, files, { edit = false, isFirst = false } = {}) {
  const payload = {
    content,
    allowedMentions: { parse: [] },
  };

  // При редактировании пустой массив удаляет старые вложения с первого
  // зеркального сообщения. При обычной отправке пустой files не нужен.
  if (isFirst && (edit || files.length > 0)) payload.files = files;
  return payload;
}

export function buildMirrorPayloads(message, label) {
  const files = getAttachmentFiles(message);
  const chunks = formatEchoChunks(message.content ?? '', label);
  return chunks.map((content, index) =>
    createPayload(content, files, { isFirst: index === 0 }),
  );
}

export function buildMirrorEditPayloads(message, label) {
  const files = getAttachmentFiles(message);
  const chunks = formatEchoChunks(message.content ?? '', label);
  return chunks.map((content, index) =>
    createPayload(content, files, { edit: true, isFirst: index === 0 }),
  );
}
