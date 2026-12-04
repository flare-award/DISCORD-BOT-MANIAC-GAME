import { describe, expect, it } from 'vitest';
import { diagnoseLoginError } from '../src/discord/loginErrors.js';

describe('Диагностика ошибок входа в Discord', () => {
  it('4014 Used disallowed intents — подсказка про SERVER MEMBERS INTENT', () => {
    const diagnostic = diagnoseLoginError(new Error('Used disallowed intents'));
    expect(diagnostic).not.toBeNull();
    expect(diagnostic!.title).toContain('4014');
    expect(diagnostic!.steps.join('\n')).toContain('SERVER MEMBERS INTENT');
    expect(diagnostic!.steps.join('\n')).toContain('Privileged Gateway Intents');
    expect(diagnostic!.steps.join('\n')).toContain('Save Changes');
  });

  it('распознаёт код 4014 в поле code', () => {
    const error = Object.assign(new Error('что-то пошло не так'), { code: 4014 });
    expect(diagnoseLoginError(error)?.title).toContain('4014');
  });

  it('4004 Authentication failed — подсказка про Bot Token', () => {
    const diagnostic = diagnoseLoginError(new Error('Authentication failed'));
    expect(diagnostic!.title).toContain('4004');
    expect(diagnostic!.steps.join('\n')).toContain('Bot Token');
    expect(diagnostic!.steps.join('\n')).toContain('Reset Token');
  });

  it('сетевые ошибки — подсказка про соединение', () => {
    for (const message of ['getaddrinfo ENOTFOUND discord.com', 'fetch failed', 'connect ETIMEDOUT']) {
      const diagnostic = diagnoseLoginError(new Error(message));
      expect(diagnostic!.title).toContain('сетевая');
    }
  });

  it('4013 invalid intents — отдельная подсказка', () => {
    expect(diagnoseLoginError(new Error('Invalid intents'))?.title).toContain('4013');
  });

  it('неизвестная ошибка — null (покажем общую подсказку)', () => {
    expect(diagnoseLoginError(new Error('что-то неизвестное'))).toBeNull();
    expect(diagnoseLoginError('просто строка')).toBeNull();
  });
});
