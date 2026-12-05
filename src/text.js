export const DISCORD_MESSAGE_LIMIT = 2000;
export const DEFAULT_ECHO_LABEL = 'Izumrudik Echo · бот';

export function shouldEchoText({
  guildId,
  expectedGuildId,
  authorId,
  expectedAuthorId,
  authorIsBot = false,
  content = '',
  enabled = true,
}) {
  return Boolean(
    enabled &&
      !authorIsBot &&
      guildId === expectedGuildId &&
      authorId === expectedAuthorId &&
      typeof content === 'string' &&
      content.trim(),
  );
}

export function splitText(content, maxLength = DISCORD_MESSAGE_LIMIT) {
  const text = String(content ?? '');
  if (text.length <= maxLength) return [text];

  const chunks = [];
  for (let offset = 0; offset < text.length; offset += maxLength) {
    chunks.push(text.slice(offset, offset + maxLength));
  }
  return chunks;
}

export function formatEcho(content, label = DEFAULT_ECHO_LABEL) {
  return `**${label}:**\n${content}`;
}

export function formatEchoChunks(content, label = DEFAULT_ECHO_LABEL) {
  const prefix = `**${label}:**\n`;
  const available = Math.max(1, DISCORD_MESSAGE_LIMIT - prefix.length);
  return splitText(content, available).map((chunk) => `${prefix}${chunk}`);
}
