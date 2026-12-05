from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import discord
from discord.ext import voice_recv

from aurabot.manager import AuraManager, SessionPhase
from aurabot.recognition import SpeechModels


class FakeResponse:
    def __init__(self) -> None:
        self.done = False
        self.deferred = False
        self.embed: discord.Embed | None = None

    def is_done(self) -> bool:
        return self.done

    async def send_message(self, *, embed: discord.Embed, ephemeral: bool) -> None:
        self.done = True
        self.embed = embed

    async def defer(self, *, ephemeral: bool, thinking: bool) -> None:
        self.done = True
        self.deferred = True


class FakeMessage:
    def __init__(self, channel: Any) -> None:
        self.channel = channel
        self.edits: list[discord.Embed] = []

    async def edit(self, *, embed: discord.Embed) -> None:
        self.edits.append(embed)


class FakeTextChannel:
    def __init__(self, channel_id: int) -> None:
        self.id = channel_id
        self.messages: list[FakeMessage] = []

    async def send(self, *, embed: discord.Embed, allowed_mentions: discord.AllowedMentions) -> FakeMessage:
        message = FakeMessage(self)
        message.edits.append(embed)
        self.messages.append(message)
        return message


class FakeVoiceClient(voice_recv.VoiceRecvClient):
    def __init__(self, guild: Any, channel: Any) -> None:
        self.channel = channel
        self.connected = True
        self.play_calls = 0
        self.stop_calls = 0
        self._fake_source: Any | None = None

    def is_connected(self) -> bool:
        return self.connected

    def is_playing(self) -> bool:
        return self._fake_source is not None

    def stop(self) -> None:
        self.stop_calls += 1
        if self._fake_source is not None:
            self._fake_source.cleanup()
            self._fake_source = None

    def play(self, source: Any, *, after: Any = None) -> None:
        self._fake_source = source
        self.play_calls += 1

    def listen(self, sink: Any, *, after: Any = None) -> None:
        raise AssertionError("Speech sink must not start when no Vosk models are loaded")

    async def move_to(self, channel: Any) -> None:
        self.channel = channel

    async def disconnect(self, *, force: bool = False) -> None:
        self.stop()
        self.connected = False
        self.guild.voice_client = None


class FakeVoiceChannel:
    def __init__(self, guild: Any, channel_id: int) -> None:
        self.guild = guild
        self.id = channel_id
        self.connect_calls = 0

    async def connect(self, *, cls: Any, timeout: float, reconnect: bool) -> FakeVoiceClient:
        self.connect_calls += 1
        client = FakeVoiceClient(self.guild, self)
        self.guild.voice_client = client
        return client


class FakeInteraction:
    def __init__(self, guild: Any, voice_channel: Any, text_channel: Any) -> None:
        self.guild = guild
        self.guild_id = guild.id
        self.user = SimpleNamespace(id=99, voice=SimpleNamespace(channel=voice_channel))
        self.channel = text_channel
        self.app_permissions = None
        self.response = FakeResponse()
        self.followup = SimpleNamespace()

    async def edit_original_response(self, *, embed: discord.Embed) -> None:
        self.response.embed = embed


class AuraManagerTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        root = Path(self.temporary.name)
        music = root / "music"
        music.mkdir()
        (music / "one.mp3").write_bytes(b"test placeholder")
        self.guild = SimpleNamespace(id=123, voice_client=None)
        self.voice = FakeVoiceChannel(self.guild, 456)
        self.text = FakeTextChannel(789)
        self.bot = SimpleNamespace(user=SimpleNamespace(id=500))
        settings = SimpleNamespace(
            ffmpeg_path=sys.executable,
            music_dir=music,
            sound_67_dir=root / "sound-67",
            sound_makos_dir=root / "sound-makos",
            sound_makos2_dir=root / "sound-makos2",
            sound_secret_dir=root / "sound-secret",
            effect_volume=0.72,
        )
        self.manager = AuraManager(self.bot, settings, SpeechModels())

    async def asyncTearDown(self) -> None:
        await self.manager.close()
        self.temporary.cleanup()

    async def test_aura_does_not_start_a_duplicate_queue_and_stop_timer_is_cancelled_by_restart(self) -> None:
        first = FakeInteraction(self.guild, self.voice, self.text)
        await self.manager.start_music(first)
        session = self.manager._sessions[self.guild.id]
        voice_client = session.voice_client
        self.assertIsNotNone(voice_client)
        self.assertEqual(voice_client.play_calls, 1)
        self.assertEqual(self.voice.connect_calls, 1)
        self.assertEqual(len(self.text.messages), 1)

        repeat = FakeInteraction(self.guild, self.voice, self.text)
        await self.manager.start_music(repeat)
        self.assertEqual(voice_client.play_calls, 1)
        self.assertEqual(len(self.text.messages), 1)
        self.assertIn("уже воспроизводится", repeat.response.embed.description.casefold())

        stop = FakeInteraction(self.guild, self.voice, self.text)
        await self.manager.stop(stop)
        self.assertEqual(session.phase, SessionPhase.STOPPING)
        disconnect_task = session.disconnect_task
        self.assertIsNotNone(disconnect_task)
        self.assertEqual(len(self.text.messages), 1)

        restart = FakeInteraction(self.guild, self.voice, self.text)
        await self.manager.start_music(restart)
        self.assertEqual(session.phase, SessionPhase.RUNNING)
        self.assertEqual(voice_client.play_calls, 2)
        self.assertTrue(disconnect_task.cancelled() or disconnect_task.done())
        self.assertEqual(len(self.text.messages), 1)

    async def test_empty_music_folder_does_not_connect(self) -> None:
        empty_music = Path(self.temporary.name) / "empty"
        empty_music.mkdir()
        self.manager.settings.music_dir = empty_music
        interaction = FakeInteraction(self.guild, self.voice, self.text)
        await self.manager.start_music(interaction)
        self.assertEqual(self.voice.connect_calls, 0)
        self.assertIn("нет поддерживаемых", interaction.response.embed.description.casefold())


if __name__ == "__main__":
    unittest.main()
