import { EmbedBuilder } from 'discord.js';
import { COLORS, ROSTER_DISPLAY_LIMIT } from '../constants.js';
import {
  GameState,
  type CommandResult,
  type InitialRosterAnnouncement,
  type NoticeAnnouncement,
  type Participant,
  type PreparingAnnouncement,
  type ResultAnnouncement,
  type RoleAssignmentInfo,
  type RosterUpdateAnnouncement,
  type RoundActiveAnnouncement,
  type StatusSnapshot,
} from '../types.js';
import { discordTimestamp, formatDuration, minutesWord, playersWord, secondsWord } from '../utils/time.js';

const FOOTER = 'Maniac Game • Garry\u2019s Mod';
const DIVIDER = '──────────────────────────';

function mention(p: Participant): string {
  return `<@${p.id}>`;
}

/** Добавляет список участников полями (лимит Discord — 1024 символа на поле). */
function addParticipantsFields(embed: EmbedBuilder, participants: Participant[], title: string): void {
  const shown = participants.slice(0, ROSTER_DISPLAY_LIMIT);
  const hiddenCount = participants.length - shown.length;
  const lines = shown.map((p) => mention(p));
  if (hiddenCount > 0) lines.push(`… и ещё ${hiddenCount} ${playersWord(hiddenCount)}`);
  if (lines.length === 0) lines.push('*В канале нет реальных участников*');

  let chunk: string[] = [];
  let chunkLength = 0;
  let first = true;
  const flush = () => {
    if (chunk.length === 0) return;
    embed.addFields({ name: first ? title : '\u200b', value: chunk.join('\n'), inline: false });
    first = false;
    chunk = [];
    chunkLength = 0;
  };
  for (const line of lines) {
    if (chunkLength + line.length + 1 > 1000 && chunk.length > 0) flush();
    chunk.push(line);
    chunkLength += line.length + 1;
  }
  flush();
}

// ------------------------------------------------------------------
// Публичные объявления
// ------------------------------------------------------------------

export function initialRosterEmbed(data: InitialRosterAnnouncement): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLORS.gameStart)
    .setTitle('🎮 ИГРА НАЧАЛАСЬ')
    .setDescription(
      `Сессия игры **«Маньяк»** в Garry's Mod успешно запущена!\n${DIVIDER}`,
    )
    .setFooter({ text: FOOTER })
    .setTimestamp(data.startedAt);

  addParticipantsFields(embed, data.participants, '👥 Участники');

  embed.addFields(
    { name: '🔢 Количество участников', value: `**${data.participants.length}** ${playersWord(data.participants.length)}`, inline: true },
    { name: '🕐 Время начала', value: `${discordTimestamp(data.startedAt, 't')} (${discordTimestamp(data.startedAt, 'd')})`, inline: true },
    { name: '\u200b', value: '\u200b', inline: true },
    { name: '⏱️ Длительность раунда', value: `${data.roundMinutes} ${minutesWord(data.roundMinutes)}`, inline: true },
    { name: '⭐ Режим шерифа', value: data.sheriffEnabled ? 'Включён' : 'Выключен', inline: true },
  );
  if (data.voiceChannelName) {
    embed.addFields({ name: '🔊 Голосовой канал', value: data.voiceChannelName, inline: true });
  }
  return embed;
}

export function rosterUpdateEmbed(data: RosterUpdateAnnouncement): EmbedBuilder {
  const changes: string[] = [];
  if (data.joined.length > 0) changes.push(`➕ **Присоединились:** ${data.joined.map(mention).join(', ')}`);
  if (data.left.length > 0) changes.push(`➖ **Покинули канал:** ${data.left.map(mention).join(', ')}`);

  const embed = new EmbedBuilder()
    .setColor(COLORS.rosterUpdate)
    .setTitle('👥 СОСТАВ ОБНОВЛЁН')
    .setDescription(`${changes.join('\n') || 'Состав голосового канала изменился.'}\n${DIVIDER}`)
    .setFooter({ text: FOOTER })
    .setTimestamp();

  addParticipantsFields(embed, data.participants, '👥 Актуальный состав');
  embed.addFields({
    name: '🔢 Количество участников',
    value: `**${data.participants.length}** ${playersWord(data.participants.length)}`,
    inline: true,
  });
  return embed;
}

export function preparingEmbed(data: PreparingAnnouncement): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLORS.preparing)
    .setTitle(`⏳ РАУНД №${data.roundNumber} — ПОДГОТОВКА`)
    .setDescription(
      'Готовьтесь к игре! После подготовки каждый получит роль в **своём приватном канале**.\n' +
        'Этот канал виден только вам и боту — никто другой вашу роль не узнает.\n' +
        'Когда подготовка закончится, это сообщение будет удалено.\n' +
        DIVIDER,
    )
    .addFields(
      {
        name: '⏳ Подготовка',
        value: `${data.preparationSeconds} ${secondsWord(data.preparationSeconds)} — роли ${discordTimestamp(data.deadline, 'R')}`,
        inline: false,
      },
      { name: '⏱️ Длительность раунда', value: `${data.durationMinutes} ${minutesWord(data.durationMinutes)}`, inline: true },
      { name: '⭐ Шериф', value: data.sheriffEnabled ? 'Будет назначен' : 'Без шерифа', inline: true },
      { name: '👥 Участников', value: String(data.participantsCount), inline: true },
    )
    .setFooter({ text: FOOTER })
    .setTimestamp();
}

export function roundActiveEmbed(data: RoundActiveAnnouncement): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLORS.roundActive)
    .setTitle(`🎲 РАУНД №${data.roundNumber} НАЧАЛСЯ`)
    .setDescription(
      'Роли назначены и выданы в **приватные каналы**. Основной таймер запущен!\n' +
        'Если вам досталась особая роль — в списке каналов появился новый непрочитанный\n' +
        'канал **`роль-…`**: откройте его и прочитайте свою роль. Имя канала ничего не выдаёт.\n' +
        'После окончания раунда каналы ролей и это сообщение будут удалены.\n' +
        DIVIDER,
    )
    .addFields(
      { name: '⏱️ Время раунда', value: `${data.durationMinutes} ${minutesWord(data.durationMinutes)}`, inline: true },
      {
        name: '⏰ Завершение',
        value: `${discordTimestamp(data.deadline, 't')} (${discordTimestamp(data.deadline, 'R')})`,
        inline: true,
      },
      { name: '⭐ Шериф', value: data.sheriffAssigned ? 'Назначен' : 'Без шерифа', inline: true },
      { name: '👥 Участников', value: String(data.participantsCount), inline: true },
    )
    .setFooter({ text: 'Результат объявляет администратор • по истечении таймера побеждают выжившие' })
    .setTimestamp();
}

export function resultEmbed(data: ResultAnnouncement): EmbedBuilder {
  const isManiacWin = data.outcome === 'maniac';
  const embed = new EmbedBuilder()
    .setColor(isManiacWin ? COLORS.maniacWin : COLORS.survivorsWin)
    .setTitle(isManiacWin ? '🔪 ПОБЕДА МАНЬЯКА' : '🛡️ ПОБЕДА ВЫЖИВШИХ')
    .setFooter({ text: FOOTER })
    .setTimestamp(data.endedAt);

  if (isManiacWin) {
    embed.setDescription(`Маньяк одержал победу! Все выжившие были устранены.\n${DIVIDER}`);
  } else {
    const reasonText =
      data.reason === 'timeout'
        ? 'Время раунда истекло — маньяк не успел устранить всех выживших.'
        : data.reason === 'maniac_left'
          ? 'Маньяк покинул голосовой канал — победа присуждена выжившим.'
          : 'Маньяк не смог выполнить свою задачу за отведённое время.';
    embed.setDescription(`Выжившие смогли пережить этот раунд!\n${reasonText}\n${DIVIDER}`);
  }

  embed.addFields(
    { name: '🔪 Маньяк', value: mention({ id: data.maniacId, displayName: data.maniacName }), inline: true },
    { name: '🔢 Раунд', value: `№ ${data.roundNumber}`, inline: true },
    { name: '⏱️ Продолжительность', value: `**${formatDuration(data.durationMs)}**`, inline: true },
  );
  if (data.sheriffId) {
    embed.addFields({
      name: '⭐ Шериф',
      value: mention({ id: data.sheriffId, displayName: data.sheriffName ?? '' }),
      inline: true,
    });
  }
  embed.addFields({
    name: '\u200b',
    value: isManiacWin
      ? '🩸 Поздравляем маньяка с победой! Следующий раунд — `/start_game`.'
      : '🎉 Победа остаётся за выжившими! Следующий раунд — `/start_game`.',
    inline: false,
  });
  return embed;
}

export function sessionResetEmbed(): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLORS.reset)
    .setTitle('🔄 СЕССИЯ ПЕРЕЗАПУЩЕНА')
    .setDescription(
      'Игровая сессия сброшена: номер раунда, история маньяков, счёт и состав обнулены.\n' +
        'Настройки (канал объявлений, длительность, режим шерифа) сохранены.\n' +
        DIVIDER +
        '\nСледующий `/start_game` начнёт игру с чистого листа.',
    )
    .setFooter({ text: FOOTER })
    .setTimestamp();
}

export function noticeEmbed(data: NoticeAnnouncement): EmbedBuilder {
  const color = data.kind === 'error' ? COLORS.error : data.kind === 'warn' ? COLORS.warn : COLORS.info;
  return new EmbedBuilder()
    .setColor(color)
    .setTitle(data.title)
    .setDescription(data.description)
    .setFooter({ text: FOOTER })
    .setTimestamp();
}

// ------------------------------------------------------------------
// Личные сообщения с ролями
// ------------------------------------------------------------------

export function maniacRoleEmbed(info: RoleAssignmentInfo): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLORS.maniacRole)
    .setTitle('🔪 ВЫ — МАНЬЯК')
    .setDescription(
      `Поздравляем. В этом раунде именно вам предстоит сыграть роль **маньяка**.\n\n` +
        `Ваша задача — **устранить всех выживших** до окончания отведённого времени.\n${DIVIDER}`,
    )
    .addFields(
      {
        name: '🎯 Подготовка к раунду',
        value:
          '• Возьмите **нож** из своего инвентаря.\n' +
          '• По желанию переоденьтесь в костюм любого из доступных маньяков.\n' +
          '• Не хотите менять внешний вид — оставайтесь со своим текущим скином.\n' +
          '• ⛔ Использовать другие скины **запрещено**: только ваш текущий скин или скин одного из маньяков.',
        inline: false,
      },
      { name: '⏱️ Время на игру', value: `**${info.durationMinutes} ${minutesWord(info.durationMinutes)}**`, inline: true },
      { name: '🔢 Раунд', value: `№ ${info.roundNumber}`, inline: true },
      { name: '🖥️ Сервер', value: info.guildName, inline: true },
      { name: '\u200b', value: '🩸 **Удачной охоты.** Никому не раскрывайте свою роль.', inline: false },
    )
    .setFooter({ text: 'Видно только вам и боту • канал удалится после раунда • Maniac Game' })
    .setTimestamp();
}

export function sheriffRoleEmbed(info: RoleAssignmentInfo): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLORS.sheriffRole)
    .setTitle('⭐ ВЫ — ШЕРИФ')
    .setDescription(
      `В этом раунде именно вам предстоит помочь выжившим и **остановить маньяка**.\n\n` +
        `Ваша задача — защитить остальных игроков и устранить маньяка до окончания раунда.\n${DIVIDER}`,
    )
    .addFields(
      {
        name: '🎯 Подготовка к раунду',
        value:
          '• Возьмите **пистолет или револьвер** из своего инвентаря.\n' +
          '• ⛔ Использование любого другого оружия **запрещено**.',
        inline: false,
      },
      { name: '⏱️ Время на игру', value: `**${info.durationMinutes} ${minutesWord(info.durationMinutes)}**`, inline: true },
      { name: '🔢 Раунд', value: `№ ${info.roundNumber}`, inline: true },
      { name: '🖥️ Сервер', value: info.guildName, inline: true },
      { name: '\u200b', value: '🛡️ **Удачи в выполнении задачи.**', inline: false },
    )
    .setFooter({ text: 'Видно только вам и боту • канал удалится после раунда • Maniac Game' })
    .setTimestamp();
}

export function roleEmbed(info: RoleAssignmentInfo): EmbedBuilder {
  return info.role === 'maniac' ? maniacRoleEmbed(info) : sheriffRoleEmbed(info);
}

export function roundCancelledEmbed(info: RoleAssignmentInfo): EmbedBuilder {
  const roleName = info.role === 'maniac' ? 'маньяка' : 'шерифа';
  return new EmbedBuilder()
    .setColor(COLORS.warn)
    .setTitle('⚠️ Раунд отменён')
    .setDescription(
      `Раунд №${info.roundNumber} был отменён **до начала** (не удалось доставить роли всем участникам).\n` +
        `Ваша роль ${roleName} в этом раунде **не действует** — игра ещё не началась.\n` +
        'Дождитесь нового запуска раунда и нового сообщения с ролью.',
    )
    .setFooter({ text: FOOTER })
    .setTimestamp();
}

// ------------------------------------------------------------------
// Ответы команд и статус
// ------------------------------------------------------------------

export function commandAckEmbed(result: CommandResult): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(result.ok ? COLORS.success : COLORS.error)
    .setTitle(result.ok ? '✅ Готово' : '⛔ Действие недоступно')
    .setDescription(result.message)
    .setTimestamp();
}

export function accessDeniedEmbed(roleName: string): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLORS.error)
    .setTitle('⛔ Недостаточно прав')
    .setDescription(
      'Управлять игрой может только **главный администратор** или пользователь с ролью ' +
        `**${roleName}** на этом сервере.`,
    )
    .setTimestamp();
}

export function busyEmbed(): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLORS.warn)
    .setTitle('⏳ Операция уже выполняется')
    .setDescription('Другая игровая операция ещё выполняется. Подождите пару секунд и повторите команду.')
    .setTimestamp();
}

export function internalErrorEmbed(): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLORS.error)
    .setTitle('💥 Внутренняя ошибка')
    .setDescription('Что-то пошло не так. Ошибка записана в лог бота. Попробуйте ещё раз или проверьте `/game-status`.')
    .setTimestamp();
}

const STATE_LABELS: Record<GameState, string> = {
  [GameState.IDLE]: '🔴 Игра не запущена',
  [GameState.LOBBY]: '🟡 Ожидание старта раунда',
  [GameState.PREPARING]: '🟠 Подготовка к раунду',
  [GameState.ROUND_ACTIVE]: '🟢 Раунд активен',
  [GameState.ROUND_FINISHED]: '🔵 Раунд завершён, ожидание следующего',
};

export function statusEmbed(
  snapshot: StatusSnapshot,
  totals: { roundsFinished: number; maniacWins: number; survivorsWins: number; uniquePlayers: number },
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(COLORS.status)
    .setTitle('📊 Статус игры «Маньяк»')
    .addFields(
      { name: 'Состояние', value: STATE_LABELS[snapshot.state], inline: false },
      {
        name: '🔊 Голос',
        value: snapshot.voiceChannelId
          ? `${snapshot.voiceConnected ? '🟢 подключён' : '🔴 не подключён'}: <#${snapshot.voiceChannelId}>`
          : '—',
        inline: true,
      },
      { name: '🔢 Раунд', value: snapshot.roundNumber > 0 ? `№ ${snapshot.roundNumber}` : '—', inline: true },
      {
        name: '👥 Участников',
        value: snapshot.participantsCount !== null ? String(snapshot.participantsCount) : '—',
        inline: true,
      },
      {
        name: '⚙️ Настройки',
        value:
          `Раунд: **${snapshot.settings.roundMinutes} ${minutesWord(snapshot.settings.roundMinutes)}**\n` +
          `Шериф: **${snapshot.settings.sheriffEnabled ? 'вкл ⭐' : 'выкл'}**\n` +
          `Канал: ${snapshot.settings.announcementChannelId ? `<#${snapshot.settings.announcementChannelId}>` : 'не задан (канал команды)'}`,
        inline: false,
      },
      {
        name: '🏆 Счёт сессии',
        value: `🔪 Маньяк: **${snapshot.sessionManiacWins}** • 🛡️ Выжившие: **${snapshot.sessionSurvivorWins}**`,
        inline: false,
      },
      {
        name: '📜 История маньяков',
        value: `${snapshot.maniacHistoryCount} ${playersWord(snapshot.maniacHistoryCount)} уже побывали маньяками (сброс — /restart_game)`,
        inline: false,
      },
      {
        name: '📈 Всего на сервере',
        value:
          `Раундов: **${totals.roundsFinished}** • 🔪 **${totals.maniacWins}** / 🛡️ **${totals.survivorsWins}**\n` +
          `Уникальных игроков: **${totals.uniquePlayers}**`,
        inline: false,
      },
    )
    .setFooter({ text: FOOTER })
    .setTimestamp();

  if (snapshot.sessionStartedAt) {
    embed.addFields({ name: '🕐 Начало сессии', value: discordTimestamp(snapshot.sessionStartedAt, 'F'), inline: true });
  }
  if (snapshot.prepDeadline) {
    embed.addFields({ name: '⏳ Роли будут розданы', value: discordTimestamp(snapshot.prepDeadline, 'R'), inline: true });
  }
  if (snapshot.roundDeadline) {
    embed.addFields({
      name: '⏰ Таймер раунда',
      value: `${discordTimestamp(snapshot.roundDeadline, 'R')} (${snapshot.roundDurationMinutes} ${minutesWord(snapshot.roundDurationMinutes ?? 0)})`,
      inline: true,
    });
  }
  return embed;
}
