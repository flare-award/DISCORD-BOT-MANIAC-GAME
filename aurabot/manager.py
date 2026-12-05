"""Guild-scoped Aura music/session orchestration."""

from __future__ import annotations

import asyncio
import logging
import secrets
import shutil
from dataclasses import dataclass
from enum import Enum
from pathlib import Path
from typing import Any

import discord
from discord.ext import voice_recv

from aurabot.audio_mixer import AuraMixerSource, Track
from aurabot.files import list_audio_files
from aurabot.presentation import notice_embed, player_embed
from aurabot.recognition import SpeechModels, VoskSpeechSink

logger = logging.getLogger(__name__)
SPECIAL_JOIN_USER_ID = 587932709247254549
STOP_DISCONNECT_SECONDS = 60.0


class SessionPhase(str, Enum):
    RUNNING = "running"
    IDLE = "idle"
    STOPPING = "stopping"


@dataclass(slots=True)
class MusicSession:
    guild_id: int
    phase: SessionPhase = SessionPhase.IDLE
    voice_client: voice_recv.VoiceRecvClient | None = None
    voice_channel_id: int | None = None
    text_channel: Any | None = None
    player_message: Any | None = None
    source: AuraMixerSource | None = None
    speech_sink: VoskSpeechSink | None = None
    current_track: Track | None = None
    music_active: bool = False
    bass_enabled: bool = False
    generation: int = 0
    disconnect_task: asyncio.Task[None] | None = None
    secret_task: asyncio.Task[None] | None = None
    message_lock: asyncio.Lock | None = None


class AuraManager:
    def __init__(self, bot: Any, settings: Any, models: SpeechModels) -> None:
        self.bot = bot
        self.settings = settings
        self.models = models
        self.secret_enabled = True
        self._secret_toggle_lock = asyncio.Lock()
        self._sessions: dict[int, MusicSession] = {}
        self._guild_locks: dict[int, asyncio.Lock] = {}
        self._background_tasks: set[asyncio.Task[Any]] = set()
        self._rng = secrets.SystemRandom()
        self._closed = False

    def _guild_lock(self, guild_id: int) -> asyncio.Lock:
        lock = self._guild_locks.get(guild_id)
        if lock is None:
            lock = self._guild_locks[guild_id] = asyncio.Lock()
        return lock

    def _spawn(self, coroutine: Any, *, name: str) -> asyncio.Task[Any]:
        task = asyncio.create_task(coroutine, name=name)
        self._background_tasks.add(task)
        task.add_done_callback(self._background_task_done)
        return task

    def _background_task_done(self, task: asyncio.Task[Any]) -> None:
        self._background_tasks.discard(task)
        if task.cancelled():
            return
        try:
            task.result()
        except Exception:
            logger.exception("Aura background task %s failed", task.get_name())

    @staticmethod
    async def _reply(
        interaction: discord.Interaction,
        title: str,
        description: str,
        *,
        ephemeral: bool = True,
    ) -> None:
        embed = notice_embed(title, description)
        if interaction.response.is_done():
            await interaction.followup.send(embed=embed, ephemeral=ephemeral)
        else:
            await interaction.response.send_message(embed=embed, ephemeral=ephemeral)

    @staticmethod
    async def _edit_deferred(interaction: discord.Interaction, title: str, description: str) -> None:
        embed = notice_embed(title, description)
        try:
            await interaction.edit_original_response(embed=embed)
        except discord.HTTPException:
            logger.exception("Could not edit deferred interaction response")

    @staticmethod
    def _ffmpeg_available(executable: str) -> bool:
        path = Path(executable).expanduser()
        if path.is_file():
            return True
        return shutil.which(executable) is not None

    @staticmethod
    def _member_voice_channel(interaction: discord.Interaction) -> Any | None:
        member = interaction.user
        state = getattr(member, "voice", None)
        return getattr(state, "channel", None)

    async def start_music(self, interaction: discord.Interaction) -> None:
        guild = interaction.guild
        if guild is None or interaction.guild_id is None:
            await self._reply(interaction, "AURA MODE", "Команда доступна только на сервере.")
            return

        voice_channel = self._member_voice_channel(interaction)
        if voice_channel is None:
            await self._reply(interaction, "AURA MODE", "Сначала подключитесь к голосовому каналу.")
            return

        await interaction.response.defer(ephemeral=True, thinking=True)
        paths = await asyncio.to_thread(list_audio_files, self.settings.music_dir)
        if not paths:
            await self._edit_deferred(
                interaction,
                "AURA MODE",
                f"В папке `{self.settings.music_dir.name}` нет поддерживаемых аудиофайлов.",
            )
            return
        if not self._ffmpeg_available(self.settings.ffmpeg_path):
            await self._edit_deferred(
                interaction,
                "AURA MODE",
                "FFmpeg не найден. Установите его и проверьте `FFMPEG_PATH`.",
            )
            return

        app_permissions = getattr(interaction, "app_permissions", None)
        if app_permissions is not None and (
            not app_permissions.send_messages or not app_permissions.embed_links
        ):
            await self._edit_deferred(
                interaction,
                "AURA MODE",
                "В этом текстовом канале нужны права «Отправлять сообщения» и «Встраивать ссылки».",
            )
            return

        lock = self._guild_lock(guild.id)
        async with lock:
            session = self._sessions.get(guild.id)
            if (
                session is not None
                and session.phase is SessionPhase.RUNNING
                and session.music_active
                and session.voice_client is not None
                and session.voice_client.is_connected()
            ):
                if session.voice_channel_id == voice_channel.id:
                    await self._edit_deferred(interaction, "AURA MODE", "Музыка уже воспроизводится в этом канале.")
                else:
                    await self._edit_deferred(
                        interaction,
                        "AURA MODE",
                        "Плеер уже работает в другом голосовом канале.",
                    )
                return

            created_session = session is None
            if session is None:
                session = MusicSession(guild_id=guild.id, message_lock=asyncio.Lock())
                self._sessions[guild.id] = session
            elif session.message_lock is None:
                session.message_lock = asyncio.Lock()

            try:
                voice_client = await self._prepare_voice(session, guild, voice_channel)
            except Exception:
                logger.exception("Could not connect Aura Bot to guild %s voice channel", guild.id)
                if created_session:
                    self._sessions.pop(guild.id, None)
                await self._edit_deferred(
                    interaction,
                    "AURA MODE",
                    "Не удалось подключиться к голосовому каналу. Проверьте разрешения и попробуйте ещё раз.",
                )
                return

            # Do not cancel a 60-second disconnect timer until the replacement
            # connection has been prepared successfully. The guild lock keeps
            # the timer from racing this start operation.
            await self._cancel_task(session.disconnect_task)
            session.disconnect_task = None
            await self._cancel_task(session.secret_task)
            session.secret_task = None

            self._stop_transport(session, voice_client)
            await asyncio.sleep(0.06)  # let the prior AudioPlayer thread finish cleanup

            self._rng.shuffle(paths)
            tracks = Track.playlist(paths)
            session.generation += 1
            generation = session.generation
            session.voice_client = voice_client
            session.voice_channel_id = voice_channel.id
            session.text_channel = interaction.channel
            session.current_track = tracks[0]
            session.music_active = True
            session.phase = SessionPhase.RUNNING

            source_ref: dict[str, AuraMixerSource | None] = {"source": None}

            async def on_track(track: Track) -> None:
                source = source_ref["source"]
                if (
                    source is None
                    or session.source is not source
                    or session.generation != generation
                    or session.phase is not SessionPhase.RUNNING
                ):
                    return
                session.current_track = track
                await self._update_player_embed(session, "Воспроизведение", generation=generation)

            async def on_music_finished(last_track: Track | None) -> None:
                source = source_ref["source"]
                if (
                    source is None
                    or session.source is not source
                    or session.generation != generation
                    or session.phase is not SessionPhase.RUNNING
                ):
                    return
                session.current_track = last_track or session.current_track
                session.music_active = False
                session.phase = SessionPhase.IDLE
                await self._cancel_task(session.secret_task)
                session.secret_task = None
                await self._update_player_embed(session, "Плейлист завершён", generation=generation)

            async def on_track_error(track: Track, error: str) -> None:
                logger.warning("Track %s was skipped in guild %s: %s", track.path, guild.id, error)

            source = AuraMixerSource(
                tracks,
                ffmpeg_path=self.settings.ffmpeg_path,
                effect_gain=self.settings.effect_volume,
                loop=asyncio.get_running_loop(),
                on_track=on_track,
                on_music_finished=on_music_finished,
                on_track_error=on_track_error,
                bass_enabled=session.bass_enabled,
            )
            source_ref["source"] = source
            session.source = source

            loop = asyncio.get_running_loop()

            def player_after(error: Exception | None) -> None:
                if error is None or loop.is_closed():
                    return
                logger.error("Discord audio player failed in guild %s: %s", guild.id, error)
                try:
                    loop.call_soon_threadsafe(
                        self._spawn_factory,
                        self._handle_player_error,
                        session,
                        source,
                        generation,
                        error,
                    )
                except RuntimeError:
                    pass

            try:
                voice_client.play(source, after=player_after)
            except Exception:
                logger.exception("Could not start Discord audio player for guild %s", guild.id)
                source.cleanup()
                session.source = None
                session.music_active = False
                session.phase = SessionPhase.IDLE
                await self._stop_and_disconnect_failed_start(session, voice_client)
                await self._edit_deferred(
                    interaction,
                    "AURA MODE",
                    "Не удалось запустить аудиопоток. Проверьте установку FFmpeg и повторите команду.",
                )
                return

            await self._start_speech_listener(session, voice_client)
            session.secret_task = self._spawn(
                self._secret_loop(session, generation),
                name=f"aura-secret-{guild.id}",
            )

            try:
                await self._publish_player_message(session, interaction.channel)
            except Exception:
                logger.exception("Could not publish player embed in guild %s", guild.id)
                await self._edit_deferred(
                    interaction,
                    "AURA MODE",
                    "Музыка запущена, но не удалось отправить Embed о плеере. Проверьте права канала.",
                )
                return

            # A very short/broken first track can transition before the message
            # exists; reconcile once after publishing the initial Embed.
            await self._update_player_embed(session, "Воспроизведение", generation=generation)
            await self._edit_deferred(interaction, "AURA MODE", "Музыкальная система запущена.")

    async def _prepare_voice(self, session: MusicSession, guild: discord.Guild, channel: Any) -> voice_recv.VoiceRecvClient:
        candidate = session.voice_client or guild.voice_client
        if candidate is not None and not isinstance(candidate, voice_recv.VoiceRecvClient):
            try:
                await candidate.disconnect(force=True)
            except Exception:
                logger.debug("Could not replace an existing non-receive voice client", exc_info=True)
            candidate = None

        if candidate is not None and not candidate.is_connected():
            try:
                await candidate.disconnect(force=True)
            except Exception:
                logger.debug("Stale voice client cleanup failed", exc_info=True)
            candidate = None

        if candidate is None:
            candidate = await channel.connect(
                cls=voice_recv.VoiceRecvClient,
                timeout=25.0,
                reconnect=True,
            )
        else:
            self._stop_transport(session, candidate)
            if candidate.channel is None or candidate.channel.id != channel.id:
                await candidate.move_to(channel)

        session.voice_client = candidate
        session.voice_channel_id = channel.id
        return candidate

    def _stop_transport(
        self,
        session: MusicSession,
        voice_client: voice_recv.VoiceRecvClient | None = None,
    ) -> None:
        source = session.source
        sink = session.speech_sink
        vc = voice_client or session.voice_client
        if source is not None:
            source.clear_effects()
            source.request_stop()
        if vc is not None:
            try:
                vc.stop()  # VoiceRecvClient.stop stops both send and receive paths.
            except Exception:
                logger.debug("Voice transport stop failed", exc_info=True)
        if sink is not None:
            sink.stop_worker()
        session.source = None
        session.speech_sink = None

    async def _start_speech_listener(
        self,
        session: MusicSession,
        voice_client: voice_recv.VoiceRecvClient,
    ) -> None:
        if not self.models.available:
            session.speech_sink = None
            logger.warning(
                "Voice recognition is inactive in guild %s because no Vosk models are loaded",
                session.guild_id,
            )
            return
        sink = VoskSpeechSink(
            self.models,
            asyncio.get_running_loop(),
            lambda user_id, phrase: self._on_recognized_phrase(session.guild_id, user_id, phrase),
            bot_user_id=getattr(self.bot.user, "id", None),
        )

        def receiver_after(error: Exception | None) -> None:
            if error is not None:
                logger.warning("Voice receive stopped in guild %s: %s", session.guild_id, error)

        try:
            voice_client.listen(sink, after=receiver_after)
        except Exception:
            sink.stop_worker()
            logger.exception("Could not start local speech recognition in guild %s", session.guild_id)
            session.speech_sink = None
            return
        session.speech_sink = sink

    async def _publish_player_message(self, session: MusicSession, channel: Any) -> None:
        if channel is None or not hasattr(channel, "send"):
            raise RuntimeError("The interaction channel is not messageable")
        session.text_channel = channel
        embed = self._build_player_embed(session, "Воспроизведение")
        existing = session.player_message
        if existing is not None and getattr(getattr(existing, "channel", None), "id", None) == getattr(channel, "id", None):
            try:
                await existing.edit(embed=embed)
                return
            except (discord.Forbidden, discord.NotFound, discord.HTTPException):
                logger.info("Player message could not be edited; sending a replacement")

        message = await channel.send(embed=embed, allowed_mentions=discord.AllowedMentions.none())
        session.player_message = message
        if existing is not None:
            await self._delete_replaced_message(existing)

    async def _delete_replaced_message(self, message: Any) -> None:
        try:
            await message.delete()
        except discord.NotFound:
            pass
        except (discord.Forbidden, discord.HTTPException):
            logger.warning("Could not delete the replaced Aura player message", exc_info=True)

    def _build_player_embed(self, session: MusicSession, status: str) -> discord.Embed:
        return player_embed(
            session.current_track,
            status=status,
            bass_enabled=session.bass_enabled,
            recognition_languages=self.models.languages,
        )

    async def _update_player_embed(
        self,
        session: MusicSession,
        status: str,
        *,
        generation: int | None = None,
    ) -> None:
        lock = session.message_lock
        if lock is None:
            return
        async with lock:
            if generation is not None and session.generation != generation:
                return
            message = session.player_message
            if message is None:
                return
            embed = self._build_player_embed(session, status)
            try:
                await message.edit(embed=embed)
                return
            except (discord.NotFound, discord.Forbidden, discord.HTTPException):
                logger.warning("Could not edit Aura player message in guild %s", session.guild_id, exc_info=True)

            channel = session.text_channel
            if channel is None or not hasattr(channel, "send"):
                return
            try:
                replacement = await channel.send(
                    embed=embed,
                    allowed_mentions=discord.AllowedMentions.none(),
                )
                session.player_message = replacement
                if status not in {"Остановлено", "Соединение прервано", "Отключено"}:
                    await self._delete_replaced_message(message)
            except (discord.Forbidden, discord.HTTPException):
                logger.warning("Could not replace Aura player message in guild %s", session.guild_id, exc_info=True)

    async def skip(self, interaction: discord.Interaction) -> None:
        guild = interaction.guild
        if guild is None:
            await self._reply(interaction, "AURA MODE", "Команда доступна только на сервере.")
            return
        await interaction.response.defer(ephemeral=True, thinking=True)
        async with self._guild_lock(guild.id):
            session = self._sessions.get(guild.id)
            if session is None or not session.music_active or session.source is None:
                await self._edit_deferred(interaction, "AURA MODE", "Сейчас нечего пропускать.")
                return
            if not self._user_in_session_channel(interaction, session):
                await self._edit_deferred(interaction, "AURA MODE", "Вы должны быть в голосовом канале бота.")
                return
            current = session.current_track
            if current is None:
                await self._edit_deferred(interaction, "AURA MODE", "Трек уже завершился.")
                return

            future = session.source.skip_current(current.track_id)
            try:
                skipped = await asyncio.wait_for(asyncio.wrap_future(future), timeout=1.5)
            except TimeoutError:
                await self._edit_deferred(interaction, "AURA MODE", "Команда передана плееру.")
                return
            if skipped:
                await self._edit_deferred(interaction, "AURA MODE", "Трек пропущен.")
            elif session.music_active:
                await self._edit_deferred(
                    interaction,
                    "AURA MODE",
                    "Трек уже сменился; следующий трек не пропущен.",
                )
            else:
                await self._edit_deferred(interaction, "AURA MODE", "Очередь уже завершена.")

    async def stop(self, interaction: discord.Interaction) -> None:
        guild = interaction.guild
        if guild is None:
            await self._reply(interaction, "AURA MODE", "Команда доступна только на сервере.")
            return
        await interaction.response.defer(ephemeral=True, thinking=True)
        async with self._guild_lock(guild.id):
            session = self._sessions.get(guild.id)
            if session is None or session.phase is SessionPhase.STOPPING:
                await self._edit_deferred(interaction, "AURA MODE", "Плеер уже остановлен.")
                return
            if session.voice_client is not None and not self._user_in_session_channel(interaction, session):
                await self._edit_deferred(interaction, "AURA MODE", "Вы должны быть в голосовом канале бота.")
                return

            session.phase = SessionPhase.STOPPING
            session.music_active = False
            session.generation += 1
            generation = session.generation
            await self._cancel_task(session.secret_task)
            session.secret_task = None

            source = session.source
            if source is not None:
                source.clear_effects()
                source.request_stop()
            voice_client = session.voice_client
            if voice_client is not None:
                try:
                    voice_client.stop()
                except Exception:
                    logger.exception("Could not stop voice client in guild %s", guild.id)
            if session.speech_sink is not None:
                session.speech_sink.stop_worker()
            session.source = None
            session.speech_sink = None

            deadline = asyncio.get_running_loop().time() + STOP_DISCONNECT_SECONDS
            session.disconnect_task = self._spawn(
                self._disconnect_after(session, generation, deadline),
                name=f"aura-disconnect-{guild.id}",
            )

        # Do HTTP edits outside the guild lock so an unavailable Discord API
        # cannot hold up the 60-second disconnect deadline.
        await self._update_player_embed(session, "Остановлено", generation=generation)
        await self._edit_deferred(
            interaction,
            "AURA MODE",
            "Воспроизведение остановлено. Отключение от голосового канала — через 60 секунд.",
        )

    async def _disconnect_after(self, session: MusicSession, generation: int, deadline: float) -> None:
        try:
            remaining = max(0.0, deadline - asyncio.get_running_loop().time())
            await asyncio.sleep(remaining)
            async with self._guild_lock(session.guild_id):
                if (
                    self._sessions.get(session.guild_id) is not session
                    or session.phase is not SessionPhase.STOPPING
                    or session.generation != generation
                ):
                    return
                voice_client = session.voice_client
                if voice_client is not None and voice_client.is_connected():
                    try:
                        await voice_client.disconnect(force=True)
                    except Exception:
                        logger.exception("Delayed voice disconnect failed for guild %s", session.guild_id)
                self._stop_transport(session, voice_client)
                self._sessions.pop(session.guild_id, None)
                session.disconnect_task = None
        except asyncio.CancelledError:
            return

    async def toggle_bass(self, interaction: discord.Interaction) -> None:
        guild = interaction.guild
        if guild is None:
            await self._reply(interaction, "AURA MODE", "Команда доступна только на сервере.")
            return
        async with self._guild_lock(guild.id):
            session = self._sessions.get(guild.id)
            if session is None or session.phase is SessionPhase.STOPPING:
                await self._reply(interaction, "AURA MODE", "Сначала запустите музыкальную систему через /aura.")
                return
            if not self._user_in_session_channel(interaction, session):
                await self._reply(interaction, "AURA MODE", "Вы должны быть в голосовом канале бота.")
                return

            session.bass_enabled = not session.bass_enabled
            if session.source is not None and not session.source.set_bass_enabled(session.bass_enabled):
                logger.warning("Bass control could not be queued for guild %s", guild.id)
            state = "включён" if session.bass_enabled else "выключен"
            await self._reply(interaction, "AURA MODE", f"Бас-буст {state}.")
            await self._update_player_embed(
                session,
                "Воспроизведение" if session.music_active else "Плейлист завершён",
                generation=session.generation,
            )

    async def toggle_secret(self, interaction: discord.Interaction) -> None:
        async with self._secret_toggle_lock:
            self.secret_enabled = not self.secret_enabled
        await self._reply(interaction, "AURA BOT", "Настройки обновлены.")

    def _user_in_session_channel(self, interaction: discord.Interaction, session: MusicSession) -> bool:
        channel = self._member_voice_channel(interaction)
        return channel is not None and session.voice_channel_id is not None and channel.id == session.voice_channel_id

    async def _on_recognized_phrase(self, guild_id: int, user_id: int, phrase: str) -> None:
        session = self._sessions.get(guild_id)
        if (
            session is None
            or session.phase is SessionPhase.STOPPING
            or session.source is None
            or session.voice_client is None
            or not session.voice_client.is_connected()
        ):
            return
        directory = self.settings.sound_67_dir if phrase == "six-seven" else self.settings.sound_makos_dir
        logger.info("Queueing %s effect for user %s in guild %s", phrase, user_id, guild_id)
        generation = session.generation
        await self._queue_random_effect(
            session,
            directory,
            require_music=False,
            expected_generation=generation,
        )

    async def handle_member_voice_state(
        self,
        member: discord.Member,
        before: discord.VoiceState,
        after: discord.VoiceState,
    ) -> None:
        if member.id != SPECIAL_JOIN_USER_ID or member.bot:
            return
        before_channel = before.channel
        after_channel = after.channel
        if after_channel is None or (before_channel is not None and before_channel.id == after_channel.id):
            return
        session = self._sessions.get(member.guild.id)
        if (
            session is None
            or session.phase is SessionPhase.STOPPING
            or session.voice_client is None
            or not session.voice_client.is_connected()
            or session.voice_channel_id != after_channel.id
            or session.source is None
        ):
            return
        await self._queue_random_effect(
            session,
            self.settings.sound_makos2_dir,
            require_music=False,
            expected_generation=session.generation,
        )

    async def _queue_random_effect(
        self,
        session: MusicSession,
        directory: Path,
        *,
        require_music: bool,
        expected_generation: int,
    ) -> bool:
        if (
            session.generation != expected_generation
            or session.source is None
            or session.phase is SessionPhase.STOPPING
        ):
            return False
        if require_music and (session.phase is not SessionPhase.RUNNING or not session.music_active):
            return False
        files = await asyncio.to_thread(list_audio_files, directory)
        if not files:
            return False
        if (
            session.generation != expected_generation
            or session.source is None
            or session.phase is SessionPhase.STOPPING
        ):
            return False
        if require_music and not session.music_active:
            return False
        selected = self._rng.choice(files)
        return session.source.enqueue_effect(selected)

    async def _secret_loop(self, session: MusicSession, generation: int) -> None:
        try:
            while not self._closed:
                await asyncio.sleep(self._rng.uniform(8.0, 27.0))
                if (
                    session.generation != generation
                    or session.phase is not SessionPhase.RUNNING
                    or not session.music_active
                    or session.voice_client is None
                    or not session.voice_client.is_connected()
                ):
                    return
                if self.secret_enabled and secrets.randbelow(100) == 0:
                    # Deliberately silent in chat; an empty folder is a no-op.
                    await self._queue_random_effect(
                        session,
                        self.settings.sound_secret_dir,
                        require_music=True,
                        expected_generation=generation,
                    )
        except asyncio.CancelledError:
            return

    async def _handle_player_error(
        self,
        session: MusicSession,
        source: AuraMixerSource,
        generation: int,
        error: Exception,
    ) -> None:
        if (
            self._sessions.get(session.guild_id) is not session
            or session.source is not source
            or session.generation != generation
        ):
            return
        session.music_active = False
        session.phase = SessionPhase.IDLE
        session.source = None
        await self._cancel_task(session.secret_task)
        session.secret_task = None
        await self._update_player_embed(session, "Ошибка аудиопотока", generation=generation)
        logger.error("Audio session ended unexpectedly in guild %s: %s", session.guild_id, error)

    def _spawn_factory(self, factory: Any, *args: Any) -> None:
        if self._closed:
            return
        try:
            self._spawn(factory(*args), name=f"aura-{factory.__name__}")
        except Exception:
            logger.exception("Could not schedule Aura background callback")

    async def handle_bot_voice_state(
        self,
        member: discord.Member,
        before: discord.VoiceState,
        after: discord.VoiceState,
    ) -> None:
        if self.bot.user is None or member.id != self.bot.user.id:
            return
        session = self._sessions.get(member.guild.id)
        if session is None:
            return
        if after.channel is not None:
            session.voice_channel_id = after.channel.id
            return

        async with self._guild_lock(member.guild.id):
            if self._sessions.get(member.guild.id) is not session:
                return
            await self._cancel_task(session.secret_task)
            session.secret_task = None
            await self._cancel_task(session.disconnect_task)
            session.disconnect_task = None
            session.music_active = False
            session.phase = SessionPhase.IDLE
            session.generation += 1
            self._stop_transport(session, session.voice_client)
            await self._update_player_embed(session, "Соединение прервано", generation=session.generation)
            self._sessions.pop(member.guild.id, None)
            logger.info("Aura Bot was disconnected from voice in guild %s", member.guild.id)

    async def _stop_and_disconnect_failed_start(
        self,
        session: MusicSession,
        voice_client: voice_recv.VoiceRecvClient,
    ) -> None:
        self._stop_transport(session, voice_client)
        try:
            if voice_client.is_connected():
                await voice_client.disconnect(force=True)
        except Exception:
            logger.exception("Could not disconnect after failed player startup")
        self._sessions.pop(session.guild_id, None)

    async def _cancel_task(self, task: asyncio.Task[Any] | None) -> None:
        if task is None or task.done() or task is asyncio.current_task():
            return
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        except Exception:
            logger.exception("Background Aura task failed during cancellation")

    async def close(self) -> None:
        self._closed = True
        sessions = list(self._sessions.values())
        for session in sessions:
            await self._cancel_task(session.secret_task)
            await self._cancel_task(session.disconnect_task)
            session.generation += 1
            session.music_active = False
            session.phase = SessionPhase.STOPPING
            self._stop_transport(session, session.voice_client)
            if session.voice_client is not None and session.voice_client.is_connected():
                try:
                    await session.voice_client.disconnect(force=True)
                except Exception:
                    logger.exception("Could not disconnect guild %s during shutdown", session.guild_id)
        self._sessions.clear()
        pending = [task for task in self._background_tasks if not task.done()]
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
        self._background_tasks.clear()
