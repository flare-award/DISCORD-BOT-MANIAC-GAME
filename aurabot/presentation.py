"""Consistent minimal embeds for commands and player state."""

from __future__ import annotations

import discord

from aurabot.audio_mixer import Track

AURA_COLOR = 0x8174F7
FOOTER = "AURA BOT"


def notice_embed(title: str, description: str) -> discord.Embed:
    embed = discord.Embed(title=title, description=description, color=AURA_COLOR)
    embed.set_footer(text=FOOTER)
    return embed


def player_embed(
    track: Track | None,
    *,
    status: str,
    bass_enabled: bool,
    recognition_languages: tuple[str, ...],
) -> discord.Embed:
    if track is None:
        description = "Музыкальная очередь не воспроизводится."
        queue_position = "—"
    else:
        safe_title = track.title.replace("`", "ˋ")
        description = f"♫ Сейчас играет\n**{safe_title}**\n\n`Трек {track.index} из {track.total}`"
        queue_position = f"{track.index} / {track.total}"

    embed = discord.Embed(title="AURA MODE", description=description, color=AURA_COLOR)
    embed.add_field(name="Статус", value=status, inline=True)
    embed.add_field(name="Бас", value="Включён" if bass_enabled else "Выключен", inline=True)
    recognition = ", ".join(recognition_languages) if recognition_languages else "Модель не найдена"
    embed.add_field(name="Речь", value=recognition, inline=True)
    embed.set_footer(text=f"{FOOTER}  ·  {queue_position}")
    return embed
