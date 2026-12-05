"""Discord client, slash-command registration and gateway events."""

from __future__ import annotations

import asyncio
import logging
from typing import Any

import discord
from discord import app_commands
from discord.ext import commands

from aurabot.manager import AuraManager
from aurabot.recognition import SpeechModels, load_vosk_models

logger = logging.getLogger(__name__)


class AuraBot(commands.Bot):
    def __init__(self, settings: Any) -> None:
        intents = discord.Intents.default()
        intents.guilds = True
        intents.members = True
        intents.voice_states = True
        super().__init__(
            command_prefix=commands.when_mentioned,
            intents=intents,
            allowed_mentions=discord.AllowedMentions.none(),
            help_command=None,
        )
        self.settings = settings
        self.models = SpeechModels()
        self.manager = AuraManager(self, settings, self.models)

    async def setup_hook(self) -> None:
        # Vosk performs model initialization and filesystem I/O in a worker
        # thread so Discord's asyncio loop is not blocked.
        self.models = await asyncio.to_thread(
            load_vosk_models,
            self.settings.english_model_path,
            self.settings.russian_model_path,
        )
        self.manager.models = self.models
        self._register_slash_commands()
        self.tree.error(self._on_app_command_error)

        if self.settings.guild_id is not None:
            guild = discord.Object(id=self.settings.guild_id)
            self.tree.copy_global_to(guild=guild)
            synced = await self.tree.sync(guild=guild)
            logger.info("Synced %s Aura slash commands to guild %s", len(synced), self.settings.guild_id)
        else:
            synced = await self.tree.sync()
            logger.info("Synced %s global Aura slash commands", len(synced))

    def _register_slash_commands(self) -> None:
        @app_commands.command(name="aura", description="Запустить музыкальный режим Aura")
        @app_commands.guild_only()
        async def aura(interaction: discord.Interaction) -> None:
            await self.manager.start_music(interaction)

        @app_commands.command(name="skip", description="Пропустить текущий трек")
        @app_commands.guild_only()
        async def skip(interaction: discord.Interaction) -> None:
            await self.manager.skip(interaction)

        @app_commands.command(name="stop", description="Остановить музыкальную систему")
        @app_commands.guild_only()
        async def stop(interaction: discord.Interaction) -> None:
            await self.manager.stop(interaction)

        @app_commands.command(name="music-bass", description="Переключить бас-буст музыки")
        @app_commands.guild_only()
        async def music_bass(interaction: discord.Interaction) -> None:
            await self.manager.toggle_bass(interaction)

        @app_commands.command(name="hoho", description="Обновить настройки Aura Bot")
        @app_commands.guild_only()
        async def hoho(interaction: discord.Interaction) -> None:
            await self.manager.toggle_secret(interaction)

        self.tree.add_command(aura)
        self.tree.add_command(skip)
        self.tree.add_command(stop)
        self.tree.add_command(music_bass)
        self.tree.add_command(hoho)

    async def _on_app_command_error(
        self,
        interaction: discord.Interaction,
        error: app_commands.AppCommandError,
    ) -> None:
        cause = error.original if isinstance(error, app_commands.CommandInvokeError) else error
        logger.error(
            "Slash command failed (%s): %s",
            getattr(interaction.command, "name", "unknown"),
            cause,
            exc_info=(type(cause), cause, cause.__traceback__),
        )
        description = "Команду не удалось выполнить. Попробуйте ещё раз."
        try:
            await AuraManager._reply(interaction, "AURA BOT", description)
        except discord.HTTPException:
            logger.exception("Could not send slash-command error response")

    async def on_ready(self) -> None:
        if self.user is not None:
            logger.info("Logged in as %s (id=%s)", self.user, self.user.id)

    async def on_voice_state_update(
        self,
        member: discord.Member,
        before: discord.VoiceState,
        after: discord.VoiceState,
    ) -> None:
        try:
            if self.user is not None and member.id == self.user.id:
                await self.manager.handle_bot_voice_state(member, before, after)
            else:
                await self.manager.handle_member_voice_state(member, before, after)
        except Exception:
            logger.exception("Voice state update handling failed in guild %s", member.guild.id)

    async def close(self) -> None:
        try:
            await self.manager.close()
        finally:
            await super().close()
