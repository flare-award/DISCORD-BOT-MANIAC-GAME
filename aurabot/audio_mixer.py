"""FFmpeg-backed, single-output PCM mixer for music plus queued sound effects.

Discord provides one outgoing audio source per voice connection. This source
keeps one continuous 48 kHz stereo timeline and mixes effect frames into the
music frames; it never replaces or restarts the main decoder for an effect.
"""

from __future__ import annotations

import asyncio
import concurrent.futures
import inspect
import logging
import queue
import subprocess
import threading
import uuid
from collections import deque
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import discord

from aurabot.dsp import BassEnhancer, floats_to_pcm16le, pcm16le_to_floats

logger = logging.getLogger(__name__)

SAMPLE_RATE = 48_000
CHANNELS = 2
SAMPLE_WIDTH = 2
FRAME_MS = 20
FRAME_SAMPLES = SAMPLE_RATE * FRAME_MS // 1000
FRAME_BYTES = FRAME_SAMPLES * CHANNELS * SAMPLE_WIDTH
_SILENCE = bytes(FRAME_BYTES)


class _FramePending:
    """Type-safe marker returned while a decoder is still filling its queue."""


_FRAME_PENDING = _FramePending()


@dataclass(frozen=True, slots=True)
class Track:
    path: Path
    index: int
    total: int
    track_id: str

    @classmethod
    def playlist(cls, paths: Sequence[Path]) -> list[Track]:
        total = len(paths)
        return [cls(path=path, index=index, total=total, track_id=uuid.uuid4().hex) for index, path in enumerate(paths, 1)]

    @property
    def title(self) -> str:
        return self.path.stem.replace("_", " ").strip() or self.path.name


class FFmpegPCMDecoder:
    """Read bounded 20 ms PCM frames from one FFmpeg child process.

    FFmpeg stdout is drained by a dedicated reader thread into a small bounded
    queue. The Discord audio thread never waits on codec startup or a stalled
    pipe; an occasional underrun produces one silent 20 ms frame instead.
    """

    FRAME_QUEUE_SIZE = 8

    def __init__(self, path: Path, ffmpeg_path: str) -> None:
        self.path = path
        self._closed = False
        self._stopping = threading.Event()
        self._reader_done = threading.Event()
        self._frames: queue.Queue[bytes] = queue.Queue(maxsize=self.FRAME_QUEUE_SIZE)
        self._return_code: int | None = None
        self._reader_error: Exception | None = None
        command = [
            ffmpeg_path,
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-i",
            str(path),
            "-map",
            "0:a:0?",
            "-vn",
            "-sn",
            "-dn",
            "-ac",
            str(CHANNELS),
            "-ar",
            str(SAMPLE_RATE),
            "-f",
            "s16le",
            "-acodec",
            "pcm_s16le",
            "pipe:1",
        ]
        self._process = subprocess.Popen(
            command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            bufsize=0,
        )
        if self._process.stdout is None:
            self.close(terminate=True)
            raise RuntimeError("FFmpeg did not provide a PCM output stream")
        self._reader = threading.Thread(
            target=self._pump_frames,
            name=f"aura-ffmpeg-{self._process.pid}",
            daemon=True,
        )
        self._reader.start()

    def _read_raw_frame(self) -> bytes | None:
        stdout = self._process.stdout
        if self._closed or stdout is None:
            return None
        chunks: list[bytes] = []
        remaining = FRAME_BYTES
        while remaining and not self._stopping.is_set():
            block = stdout.read(remaining)
            if not block:
                break
            chunks.append(block)
            remaining -= len(block)
        if remaining == FRAME_BYTES:
            return None
        frame = b"".join(chunks)
        if remaining:
            frame += bytes(remaining)
        return frame

    def _pump_frames(self) -> None:
        try:
            while not self._stopping.is_set():
                frame = self._read_raw_frame()
                if frame is None:
                    break
                while not self._stopping.is_set():
                    try:
                        self._frames.put(frame, timeout=0.1)
                        break
                    except queue.Full:
                        continue
            if self._process.poll() is None and not self._stopping.is_set():
                try:
                    self._return_code = self._process.wait(timeout=1.0)
                except subprocess.TimeoutExpired:
                    self._process.terminate()
                    self._return_code = self._process.wait(timeout=1.0)
            else:
                self._return_code = self._process.poll()
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
            if not self._stopping.is_set():
                self._reader_error = exc
        finally:
            self._reader_done.set()

    def read_frame(self) -> bytes | None | _FramePending:
        """Return a frame, None at EOF, or a private marker while buffering."""
        if self._closed:
            return None
        try:
            return self._frames.get(timeout=0.01)
        except queue.Empty:
            if self._reader_done.is_set():
                return None
            return _FRAME_PENDING

    def close(self, *, terminate: bool = False) -> int | None:
        if self._closed:
            return self._process.poll()
        self._closed = True
        self._stopping.set()
        process = self._process
        if (terminate or not self._reader_done.is_set()) and process.poll() is None:
            try:
                process.terminate()
            except OSError:
                pass

        reader = getattr(self, "_reader", None)
        if reader is not None and threading.current_thread() is not reader:
            reader.join(timeout=0.5)

        try:
            return_code = process.wait(timeout=0.5)
        except subprocess.TimeoutExpired:
            try:
                process.kill()
            except OSError:
                pass
            try:
                return_code = process.wait(timeout=1.0)
            except subprocess.TimeoutExpired:
                return_code = None

        if process.stdout is not None:
            try:
                process.stdout.close()
            except OSError:
                pass
        if reader is not None and threading.current_thread() is not reader and reader.is_alive():
            reader.join(timeout=0.5)
        return self._return_code if self._return_code is not None else return_code


class AuraMixerSource(discord.AudioSource):
    """A bounded-memory, thread-safe Discord audio source.

    The Discord audio player calls ``read`` in its own worker thread. Commands
    from asyncio are delivered through thread-safe queues and applied only at
    20 ms frame boundaries. Music and effects each have independent FFmpeg
    decoders, but are summed into this single outgoing PCM stream.
    """

    MAX_QUEUED_EFFECTS = 64
    MAX_CONTROL_COMMANDS = 256

    def __init__(
        self,
        tracks: Sequence[Track],
        *,
        ffmpeg_path: str,
        effect_gain: float,
        loop: asyncio.AbstractEventLoop,
        on_track: Callable[[Track], Any],
        on_music_finished: Callable[[Track | None], Any],
        on_track_error: Callable[[Track, str], Any],
        bass_enabled: bool = False,
    ) -> None:
        self._ffmpeg_path = ffmpeg_path
        self._effect_gain = max(0.0, min(effect_gain, 1.5))
        self._loop = loop
        self._on_track = on_track
        self._on_music_finished = on_music_finished
        self._on_track_error = on_track_error

        playlist = list(tracks)
        self._current_track: Track | None = playlist[0] if playlist else None
        self._music_queue: deque[Track] = deque(playlist[1:])
        self._music_decoder: FFmpegPCMDecoder | None = None
        self._current_effect: FFmpegPCMDecoder | None = None
        self._pending_effects: deque[Path] = deque()
        self._effect_inbox: queue.Queue[Path] = queue.Queue(maxsize=self.MAX_QUEUED_EFFECTS)
        self._commands: queue.Queue[tuple[str, Any]] = queue.Queue(maxsize=self.MAX_CONTROL_COMMANDS)
        self._bass = BassEnhancer()
        if bass_enabled:
            self._bass.set_enabled(True)
        self._music_finished_sent = False
        self._last_track: Track | None = None
        self._stop_requested = False
        self._closed = False

    def is_opus(self) -> bool:
        return False

    def read(self) -> bytes:
        if self._closed:
            return b""
        try:
            self._apply_commands()
            if self._stop_requested:
                return b""
            music_frame = self._read_music_frame()
            effect_frame = self._read_effect_frame()
            return self._mix(music_frame, effect_frame)
        except Exception:
            # A malformed file or transient decoder fault must not kill the
            # discord.py audio thread (and therefore the whole queue).
            logger.exception("Unexpected error in the Aura PCM mixer")
            return _SILENCE

    def enqueue_effect(self, path: Path) -> bool:
        if self._closed:
            return False
        try:
            self._effect_inbox.put_nowait(path)
            return True
        except queue.Full:
            logger.warning("Effect queue is full; dropping %s", path)
            return False

    def set_bass_enabled(self, enabled: bool) -> bool:
        return self._queue_command("bass", bool(enabled))

    def skip_current(self, expected_track_id: str) -> concurrent.futures.Future[bool]:
        result: concurrent.futures.Future[bool] = concurrent.futures.Future()
        if not self._queue_command("skip", (expected_track_id, result)):
            result.set_result(False)
        return result

    def clear_effects(self) -> bool:
        return self._queue_command("clear_effects", None)

    def request_stop(self) -> bool:
        return self._queue_command("stop", None)

    def _queue_command(self, command: str, value: Any) -> bool:
        if self._closed:
            return False
        try:
            self._commands.put_nowait((command, value))
            return True
        except queue.Full:
            logger.warning("Mixer control queue is full; could not apply %s", command)
            return False

    def _apply_commands(self) -> None:
        while True:
            try:
                command, value = self._commands.get_nowait()
            except queue.Empty:
                return

            if command == "bass":
                self._bass.set_enabled(value)
            elif command == "skip":
                expected_track_id, result = value
                matches = self._current_track is not None and self._current_track.track_id == expected_track_id
                if matches:
                    self._close_music_decoder(terminate=True)
                    self._last_track = self._current_track
                    self._current_track = None
                self._resolve_skip_future(result, matches)
            elif command == "clear_effects":
                self._clear_effects_now()
            elif command == "stop":
                self._stop_requested = True

    def _read_music_frame(self) -> bytes | None:
        while not self._stop_requested:
            if self._current_track is None:
                if self._music_queue:
                    self._current_track = self._music_queue.popleft()
                else:
                    self._signal_music_finished()
                    return None

            track = self._current_track
            if self._music_decoder is None:
                try:
                    self._music_decoder = FFmpegPCMDecoder(track.path, self._ffmpeg_path)
                except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
                    self._report_track_error(track, exc)
                    self._last_track = track
                    self._current_track = None
                    continue
                self._dispatch(self._on_track, track)

            decoder = self._music_decoder
            try:
                frame = decoder.read_frame()
            except Exception as exc:
                logger.exception("Decoder failed while reading %s", track.path)
                self._report_track_error(track, exc)
                self._close_music_decoder(terminate=True)
                self._last_track = track
                self._current_track = None
                continue

            if isinstance(frame, _FramePending):
                return None
            if frame is not None:
                return frame

            return_code = decoder.close()
            self._music_decoder = None
            self._last_track = track
            self._current_track = None
            if return_code not in (None, 0):
                self._report_track_error(track, RuntimeError(f"FFmpeg exited with code {return_code}"))
        return None

    def _read_effect_frame(self) -> bytes | None:
        while True:
            if self._current_effect is None:
                self._collect_effects()
                if not self._pending_effects:
                    return None
                path = self._pending_effects.popleft()
                try:
                    self._current_effect = FFmpegPCMDecoder(path, self._ffmpeg_path)
                except Exception:
                    logger.exception("Could not start effect decoder for %s", path)
                    continue

            decoder = self._current_effect
            try:
                frame = decoder.read_frame()
            except Exception:
                logger.exception("Effect decoder failed for %s", decoder.path)
                decoder.close(terminate=True)
                self._current_effect = None
                continue

            if isinstance(frame, _FramePending):
                return None
            if frame is not None:
                return frame
            return_code = decoder.close()
            self._current_effect = None
            if return_code not in (None, 0):
                logger.warning("Effect %s ended with FFmpeg code %s", decoder.path, return_code)

    def _collect_effects(self) -> None:
        while True:
            try:
                self._pending_effects.append(self._effect_inbox.get_nowait())
            except queue.Empty:
                return

    def _mix(self, music_frame: bytes | None, effect_frame: bytes | None) -> bytes:
        if music_frame is None:
            music_frame = _SILENCE
        if effect_frame is None and not self._bass.needs_processing:
            return music_frame

        music = pcm16le_to_floats(music_frame)
        if self._bass.needs_processing:
            music = self._bass.process(music)

        if effect_frame is not None and self._effect_gain > 0.0:
            effect = pcm16le_to_floats(effect_frame)
            if len(effect) < len(music):
                effect.extend([0.0] * (len(music) - len(effect)))
            for index in range(len(music)):
                music[index] += effect[index] * self._effect_gain
        return floats_to_pcm16le(music)

    def _signal_music_finished(self) -> None:
        if self._music_finished_sent:
            return
        self._music_finished_sent = True
        self._dispatch(self._on_music_finished, self._last_track)

    def _report_track_error(self, track: Track, error: Exception) -> None:
        logger.warning("Skipping unreadable track %s: %s", track.path, error)
        self._dispatch(self._on_track_error, track, str(error))

    def _dispatch(self, callback: Callable[..., Any], *args: Any) -> None:
        if self._loop.is_closed():
            return
        try:
            self._loop.call_soon_threadsafe(self._invoke_callback, callback, args)
        except RuntimeError:
            # The event loop may be shutting down at the same time as audio.
            pass

    def _invoke_callback(self, callback: Callable[..., Any], args: tuple[Any, ...]) -> None:
        try:
            result = callback(*args)
            if inspect.isawaitable(result):
                task = asyncio.ensure_future(result, loop=self._loop)
                task.add_done_callback(self._callback_done)
        except Exception:
            logger.exception("Audio event callback failed")

    @staticmethod
    def _callback_done(task: asyncio.Future[Any]) -> None:
        if task.cancelled():
            return
        try:
            task.result()
        except Exception:
            logger.exception("Asynchronous audio event callback failed")

    @staticmethod
    def _resolve_skip_future(future: concurrent.futures.Future[bool], result: bool) -> None:
        try:
            future.set_result(result)
        except concurrent.futures.InvalidStateError:
            # The interaction may have timed out at the same instant that the
            # audio thread reached its next frame boundary.
            pass

    def _close_music_decoder(self, *, terminate: bool) -> None:
        if self._music_decoder is not None:
            self._music_decoder.close(terminate=terminate)
            self._music_decoder = None

    def _clear_effects_now(self) -> None:
        if self._current_effect is not None:
            self._current_effect.close(terminate=True)
            self._current_effect = None
        self._pending_effects.clear()
        while True:
            try:
                self._effect_inbox.get_nowait()
            except queue.Empty:
                break

    def cleanup(self) -> None:
        """Terminate FFmpeg children and resolve queued control acknowledgements."""
        if self._closed:
            return
        self._closed = True
        self._close_music_decoder(terminate=True)
        self._music_queue.clear()
        self._current_track = None
        self._last_track = None
        if self._current_effect is not None:
            self._current_effect.close(terminate=True)
            self._current_effect = None
        self._pending_effects.clear()
        while True:
            try:
                self._effect_inbox.get_nowait()
            except queue.Empty:
                break
        while True:
            try:
                command, value = self._commands.get_nowait()
            except queue.Empty:
                break
            if command == "skip":
                _, result = value
                self._resolve_skip_future(result, False)
