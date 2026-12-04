import { MessageFlags, type Interaction } from 'discord.js';
import { accessDeniedEmbed, commandAckEmbed, internalErrorEmbed } from './embeds.js';
import { commandMap } from './commands/index.js';
import type { AppContext } from './commands/common.js';
import { checkInteractionAccess } from './permissions.js';

/**
 * Единая точка обработки взаимодействий:
 *  1) только guild slash-команды;
 *  2) проверка прав НА СТОРОНЕ БОТА (ID главного админа или роль Maniac-game);
 *  3) отложенный ephemeral-ответ (все подтверждения видны только вызвавшему);
 *  4) единый обработчик ошибок с логом.
 */
export async function handleInteraction(interaction: Interaction, ctx: AppContext): Promise<void> {
  if (!interaction.isChatInputCommand()) return;

  const command = commandMap.get(interaction.commandName);
  if (!command) return;

  const logger = ctx.logger.child(`cmd:${interaction.commandName}`);

  try {
    if (!interaction.inGuild() || !interaction.guild) {
      await interaction.reply({
        embeds: [commandAckEmbed({ ok: false, message: 'Команды игры работают только на сервере.' })],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // Сначала подтверждаем взаимодействие (лимит Discord — 3 секунды),
    // затем проверяем права: дозапрос ролей через API может занять время.
    if (!interaction.deferred && !interaction.replied) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    }

    const allowed = await checkInteractionAccess(
      interaction.user.id,
      interaction.guild,
      interaction.member,
      ctx.config,
      logger,
    );
    if (!allowed) {
      await interaction.editReply({
        embeds: [accessDeniedEmbed(ctx.config.maniacRoleName)],
      });
      return;
    }

    await command.execute(interaction, ctx);
  } catch (error) {
    logger.error('Ошибка обработки взаимодействия', error);
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ embeds: [internalErrorEmbed()] });
      } else {
        await interaction.reply({ embeds: [internalErrorEmbed()], flags: MessageFlags.Ephemeral });
      }
    } catch (replyError) {
      logger.error('Не удалось отправить ответ об ошибке', replyError);
    }
  }
}
