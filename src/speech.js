import { spawn } from 'node:child_process';

/**
 * Небольшой разбор командной строки без shell. В шаблонах из .env можно
 * использовать одинарные/двойные кавычки и плейсхолдеры {input}/{output}.
 */
export function tokenizeCommand(template) {
  const tokens = [];
  const tokenPattern = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|([^\s]+)/g;
  let match;

  while ((match = tokenPattern.exec(template)) !== null) {
    const token = match[1] ?? match[2] ?? match[3];
    tokens.push(token.replace(/\\([\\"'])/g, '$1'));
  }

  return tokens;
}

export function buildCommand(template, replacements = {}) {
  const tokens = tokenizeCommand(String(template ?? '').trim());
  if (tokens.length === 0) throw new Error('Пустая команда STT/TTS');

  return tokens.map((token) =>
    token
      .replaceAll('{input}', replacements.input ?? '{input}')
      .replaceAll('{output}', replacements.output ?? '{output}'),
  );
}

function runCommand(template, { input, output, stdin = '' } = {}) {
  const [executable, ...args] = buildCommand(template, { input, output });

  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', (error) => {
      reject(new Error(`Не удалось запустить ${executable}: ${error.message}`));
    });
    child.once('close', (code, signal) => {
      if (code !== 0) {
        reject(new Error(`${executable} завершился с кодом ${code ?? 'unknown'}${signal ? ` (${signal})` : ''}: ${stderr.trim()}`));
        return;
      }
      resolve({ stdout, stderr });
    });

    if (stdin) child.stdin.write(stdin);
    child.stdin.end();
  });
}

export function normalizeTranscript(value) {
  return String(value ?? '')
    .replaceAll('\u0000', '')
    .replace(/\[[0-9:. -]+\]\s*/g, '')
    .trim()
    .slice(0, 1900);
}

export async function transcribeWav(filePath, command) {
  if (!command) return '';
  const { stdout } = await runCommand(command, { input: filePath });
  return normalizeTranscript(stdout);
}

export async function synthesizeSpeech(text, outputPath, command) {
  if (!command) return false;
  await runCommand(command, { output: outputPath, stdin: String(text) });
  return true;
}
