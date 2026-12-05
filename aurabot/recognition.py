"""Offline bilingual Vosk recognition over Discord voice-receive PCM."""

from __future__ import annotations

import asyncio
import json
import logging
import math
import queue
import struct
import threading
import time
from collections import OrderedDict, deque
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import discord
from discord.ext import voice_recv

from aurabot.phrase_detection import detect_phrases

logger = logging.getLogger(__name__)

_VOSK_RATE = 16_000
_INPUT_RATE = 48_000
_MAX_USERS = 32
_AUDIO_QUEUE_SIZE = 400
_COOLDOWN_SECONDS = 3.0


@dataclass(slots=True)
class SpeechModels:
    english: Any | None = None
    russian: Any | None = None

    @property
    def available(self) -> bool:
        return self.english is not None or self.russian is not None

    @property
    def languages(self) -> tuple[str, ...]:
        values = []
        if self.english is not None:
            values.append("EN")
        if self.russian is not None:
            values.append("RU")
        return tuple(values)


def load_vosk_models(english_path: Path, russian_path: Path) -> SpeechModels:
    """Load local models in a worker thread; missing language stays optional."""
    try:
        import vosk  # type: ignore[import-untyped]
    except Exception:
        logger.exception("Vosk is not installed; local speech recognition is unavailable")
        return SpeechModels()

    try:
        vosk.SetLogLevel(-1)
    except (AttributeError, RuntimeError) as exc:
        logger.debug("Could not suppress Vosk's native log output: %s", exc)

    models = SpeechModels()
    for language, path in (("English", english_path), ("Russian", russian_path)):
        if not path.is_dir():
            logger.warning("%s Vosk model directory not found: %s", language, path)
            continue
        try:
            model = vosk.Model(str(path))
        except Exception:
            logger.exception("Could not load the %s Vosk model from %s", language, path)
            continue
        if language == "English":
            models.english = model
        else:
            models.russian = model
        logger.info("Loaded local %s speech model from %s", language, path)

    if not models.available:
        logger.warning("No Vosk models loaded; phrase recognition will remain disabled")
    elif models.english is None or models.russian is None:
        logger.warning("Only one Vosk language model is available; recognition is partial")
    return models


def _make_decimator_coefficients(taps: int = 15, cutoff_cycles: float = 0.145) -> tuple[float, ...]:
    """Hamming-windowed low-pass coefficients for 48 kHz -> 16 kHz decimation."""
    if taps % 2 == 0:
        raise ValueError("The FIR tap count must be odd")
    middle = (taps - 1) / 2.0
    values: list[float] = []
    for index in range(taps):
        offset = index - middle
        if offset == 0.0:
            ideal = 2.0 * cutoff_cycles
        else:
            ideal = math.sin(2.0 * math.pi * cutoff_cycles * offset) / (math.pi * offset)
        window = 0.54 - 0.46 * math.cos(2.0 * math.pi * index / (taps - 1))
        values.append(ideal * window)
    total = sum(values)
    return tuple(value / total for value in values)


def _safe_opus_decode(decoder: Any, packet: bytes) -> bytes | None:
    """Decode one received frame; a malformed Opus packet is recoverable loss."""
    try:
        return decoder.decode(packet, fec=False)
    except discord.opus.OpusError:
        return None


class _MonoDecimator:
    """Streaming stereo-48-kHz to mono-16-kHz FIR resampler."""

    _coefficients = _make_decimator_coefficients()

    def __init__(self) -> None:
        self._history: deque[float] = deque([0.0] * len(self._coefficients), maxlen=len(self._coefficients))
        self._phase = 0

    def convert(self, pcm: bytes) -> bytes:
        usable = len(pcm) - (len(pcm) % 4)
        if usable == 0:
            return b""
        output = bytearray()
        for left, right in struct.iter_unpack("<hh", pcm[:usable]):
            self._history.append((left + right) * 0.5)
            self._phase += 1
            if self._phase == 3:
                self._phase = 0
                filtered = sum(coefficient * sample for coefficient, sample in zip(self._coefficients, self._history))
                output.extend(struct.pack("<h", max(-32768, min(32767, round(filtered)))))
        return bytes(output)


@dataclass(slots=True)
class _UserState:
    opus_decoder: discord.opus.Decoder
    resampler: _MonoDecimator
    recognizers: tuple[tuple[str, Any], ...]
    last_seen: float


class VoskSpeechSink(voice_recv.AudioSink):
    """Non-blocking voice sink with guarded Opus decode in its worker thread.

    The receive extension's built-in decoder terminates its packet-router thread
    on one malformed Opus frame. Keeping Opus packets encoded until they reach
    this sink lets Aura drop corrupt frames locally without losing the listener.
    """

    def __init__(
        self,
        models: SpeechModels,
        loop: asyncio.AbstractEventLoop,
        on_phrase: Callable[[int, str], Any],
        *,
        bot_user_id: int | None = None,
    ) -> None:
        super().__init__()
        if not models.available:
            raise ValueError("At least one local Vosk model is required")
        self._models = models
        self._loop = loop
        self._on_phrase = on_phrase
        self._bot_user_id = bot_user_id
        self._queue: queue.Queue[tuple[int, bytes] | None] = queue.Queue(maxsize=_AUDIO_QUEUE_SIZE)
        self._stop = threading.Event()
        self._states: OrderedDict[int, _UserState] = OrderedDict()
        self._last_trigger: dict[tuple[int, str], float] = {}
        self._dropped_packets = 0
        self._worker = threading.Thread(target=self._run, name="aura-vosk-worker", daemon=True)
        self._worker.start()

    def wants_opus(self) -> bool:
        return True

    def write(self, user: Any, data: Any) -> None:
        if self._stop.is_set() or user is None:
            return
        user_id = getattr(user, "id", None)
        if user_id is None or user_id == self._bot_user_id or getattr(user, "bot", False):
            return
        opus_packet = getattr(data, "opus", None)
        if opus_packet is None:
            return
        try:
            self._queue.put_nowait((int(user_id), bytes(opus_packet)))
        except queue.Full:
            self._dropped_packets += 1
            if self._dropped_packets % 100 == 1:
                logger.warning("Vosk input queue is full; dropped %s voice frames", self._dropped_packets)

    def cleanup(self) -> None:
        self.stop_worker()

    def stop_worker(self, *, wait: float = 0.0) -> None:
        if not self._stop.is_set():
            self._stop.set()
            try:
                self._queue.put_nowait(None)
            except queue.Full:
                try:
                    self._queue.get_nowait()
                except queue.Empty:
                    pass
                try:
                    self._queue.put_nowait(None)
                except queue.Full:
                    pass
        if wait > 0 and threading.current_thread() is not self._worker:
            self._worker.join(timeout=wait)

    def _run(self) -> None:
        try:
            from vosk import KaldiRecognizer
        except Exception:
            logger.exception("Vosk recognizer could not be imported")
            return

        while not self._stop.is_set():
            try:
                item = self._queue.get(timeout=0.25)
            except queue.Empty:
                self._expire_users()
                continue
            if item is None:
                break
            user_id, opus_packet = item
            try:
                self._process_packet(user_id, opus_packet, KaldiRecognizer)
            except Exception:
                logger.exception("Speech recognition failed for Discord user %s", user_id)
                self._states.pop(user_id, None)

        self._states.clear()
        self._last_trigger.clear()

    def _get_state(self, user_id: int, recognizer_type: Any) -> _UserState:
        now = time.monotonic()
        state = self._states.get(user_id)
        if state is not None:
            state.last_seen = now
            self._states.move_to_end(user_id)
            return state

        while len(self._states) >= _MAX_USERS:
            removed_id, _ = self._states.popitem(last=False)
            logger.debug("Evicted inactive Vosk state for user %s", removed_id)

        recognizers: list[tuple[str, Any]] = []
        if self._models.english is not None:
            recognizers.append(("EN", recognizer_type(self._models.english, _VOSK_RATE)))
        if self._models.russian is not None:
            recognizers.append(("RU", recognizer_type(self._models.russian, _VOSK_RATE)))
        state = _UserState(discord.opus.Decoder(), _MonoDecimator(), tuple(recognizers), now)
        self._states[user_id] = state
        return state

    def _process_packet(self, user_id: int, opus_packet: bytes, recognizer_type: Any) -> None:
        state = self._get_state(user_id, recognizer_type)
        pcm = _safe_opus_decode(state.opus_decoder, opus_packet)
        if pcm is None:
            # Invalid/missing Opus payloads are packet loss, not a fatal voice
            # receive error. Discard this frame and keep decoding later packets.
            logger.debug("Dropping corrupted Opus packet from user %s", user_id)
            return
        mono_pcm = state.resampler.convert(pcm)
        if not mono_pcm:
            return
        for language, recognizer in state.recognizers:
            if recognizer.AcceptWaveform(mono_pcm):
                result = json.loads(recognizer.Result())
                self._handle_text(user_id, str(result.get("text", "")), language)

    def _handle_text(self, user_id: int, text: str, language: str) -> None:
        if not text:
            return
        now = time.monotonic()
        for phrase in detect_phrases(text):
            key = (user_id, phrase)
            last = self._last_trigger.get(key, 0.0)
            if now - last < _COOLDOWN_SECONDS:
                continue
            self._last_trigger[key] = now
            logger.info("Recognized %s phrase from user %s (%s)", phrase, user_id, language)
            if len(self._last_trigger) > 2_000:
                cutoff = now - 60.0
                self._last_trigger = {entry: stamp for entry, stamp in self._last_trigger.items() if stamp >= cutoff}
            self._dispatch_phrase(user_id, phrase)

    def _dispatch_phrase(self, user_id: int, phrase: str) -> None:
        if self._loop.is_closed():
            return
        try:
            self._loop.call_soon_threadsafe(self._spawn_callback, user_id, phrase)
        except RuntimeError:
            pass

    def _spawn_callback(self, user_id: int, phrase: str) -> None:
        if self._loop.is_closed():
            return
        try:
            result = self._on_phrase(user_id, phrase)
            if asyncio.iscoroutine(result):
                task = self._loop.create_task(result)
                task.add_done_callback(self._callback_done)
        except Exception:
            logger.exception("Could not schedule sound for recognized phrase %s", phrase)

    @staticmethod
    def _callback_done(task: asyncio.Task[Any]) -> None:
        if task.cancelled():
            return
        try:
            task.result()
        except Exception:
            logger.exception("Recognized phrase callback failed")

    def _expire_users(self) -> None:
        cutoff = time.monotonic() - 900.0
        while self._states:
            user_id, state = next(iter(self._states.items()))
            if state.last_seen >= cutoff:
                break
            self._states.pop(user_id, None)
