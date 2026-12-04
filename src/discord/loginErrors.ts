/**
 * Понятная диагностика ошибок входа в Discord.
 * Превращает сухие тексты библиотеки («Used disallowed intents») в конкретные шаги.
 */

export interface LoginDiagnostic {
  title: string;
  steps: string[];
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as Error & { code?: string | number }).code;
    return `${error.message} ${code ?? ''}`.toLowerCase();
  }
  return String(error).toLowerCase();
}

/** null — причина не распознана, показываем общую подсказку. */
export function diagnoseLoginError(error: unknown): LoginDiagnostic | null {
  const text = errorText(error);

  // 4014 Disallowed intents — привилегированный intent не включён в Developer Portal.
  if (text.includes('disallowed intents') || text.includes('4014')) {
    return {
      title: 'Discord отклонил привилегированные intents (код 4014). Токен верный — не хватает настройки приложения.',
      steps: [
        '1. Откройте https://discord.com/developers/applications и выберите приложение бота.',
        '2. Вкладка «Bot» → раздел «Privileged Gateway Intents».',
        '3. Включите «SERVER MEMBERS INTENT» (Presence и Message Content этому боту не нужны).',
        '4. Нажмите «Save Changes» и перезапустите бота: npm start.',
        'Если переключатель заблокирован: бот находится на 100+ серверах и требует верификации приложения.',
      ],
    };
  }

  // 4004 Authentication failed — неверный токен.
  if (text.includes('authentication failed') || text.includes('invalid token') || text.includes('tokeninvalid') || text.includes('4004')) {
    return {
      title: 'Discord не принял токен (код 4004).',
      steps: [
        '1. В .env нужен именно Bot Token (вкладка «Bot»), а не Client Secret и не Application ID.',
        '2. Developer Portal → Bot → Reset Token, скопируйте новый токен в .env.',
        '3. Проверьте, что токен записан без кавычек и пробелов, а .env лежит в корне проекта.',
      ],
    };
  }

  // 4013 Invalid intents — некорректный набор intents.
  if (text.includes('invalid intents') || text.includes('4013')) {
    return {
      title: 'Discord отклонил набор intents (код 4013).',
      steps: [
        '1. Обновите зависимости: npm install.',
        '2. Если ошибка осталась — сообщите о проблеме с полным логом запуска.',
      ],
    };
  }

  // Сетевые проблемы.
  if (
    text.includes('enotfound') ||
    text.includes('eai_again') ||
    text.includes('getaddrinfo') ||
    text.includes('etimedout') ||
    text.includes('econnreset') ||
    text.includes('econnrefused') ||
    text.includes('socket hang up') ||
    text.includes('fetch failed')
  ) {
    return {
      title: 'Не удалось связаться с Discord (сетевая ошибка).',
      steps: [
        '1. Проверьте интернет-соединение, VPN, прокси, файрвол и антивирус.',
        '2. Discord должен быть доступен по HTTPS (discord.com) и WSS (gateway.discord.gg).',
        '3. Если сеть ограничена — попробуйте другую сеть или отключите VPN/прокси.',
      ],
    };
  }

  return null;
}
