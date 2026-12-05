from __future__ import annotations

import array
import asyncio
import tempfile
import unittest
from pathlib import Path
from typing import ClassVar
from unittest.mock import patch

from aurabot.audio_mixer import FRAME_BYTES, AuraMixerSource, Track


def frame_with_value(value: int) -> bytes:
    samples = array.array("h", [value] * (FRAME_BYTES // 2))
    return samples.tobytes()


def first_sample(pcm: bytes) -> int:
    return int.from_bytes(pcm[:2], byteorder="little", signed=True)


class FakeDecoder:
    frames: ClassVar[dict[str, list[bytes]]] = {}

    def __init__(self, path: Path, ffmpeg_path: str) -> None:
        self.path = path
        self._frames = list(self.frames.get(path.name, []))
        self._index = 0
        self.closed = False

    def read_frame(self) -> bytes | None:
        if self._index >= len(self._frames):
            return None
        frame = self._frames[self._index]
        self._index += 1
        return frame

    def close(self, *, terminate: bool = False) -> int:
        self.closed = True
        return 0


class MixerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.loop = asyncio.new_event_loop()
        FakeDecoder.frames = {
            "music-a.wav": [frame_with_value(1000)] * 3,
            "music-b.wav": [frame_with_value(4000)] * 2,
            "effect.wav": [frame_with_value(2000)],
        }

    def tearDown(self) -> None:
        self.loop.close()

    def _source(self, paths: list[Path]) -> AuraMixerSource:
        tracks = Track.playlist(paths)
        return AuraMixerSource(
            tracks,
            ffmpeg_path="not-used-in-test",
            effect_gain=0.72,
            loop=self.loop,
            on_track=lambda track: None,
            on_music_finished=lambda track: None,
            on_track_error=lambda track, error: None,
        )

    def test_effect_is_mixed_without_advancing_music_decoder(self) -> None:
        with tempfile.TemporaryDirectory() as temporary, patch(
            "aurabot.audio_mixer.FFmpegPCMDecoder", FakeDecoder
        ):
            root = Path(temporary)
            source = self._source([root / "music-a.wav", root / "music-b.wav"])
            try:
                self.assertEqual(first_sample(source.read()), 1000)
                self.assertTrue(source.enqueue_effect(root / "effect.wav"))
                mixed = source.read()
                self.assertGreater(first_sample(mixed), 2300)
                self.assertLess(first_sample(mixed), 2600)
                self.assertEqual(first_sample(source.read()), 1000)
                # The next music decoder starts only after all three frames of A.
                self.assertEqual(first_sample(source.read()), 4000)
            finally:
                source.cleanup()

    def test_skip_is_bound_to_current_track_id(self) -> None:
        with tempfile.TemporaryDirectory() as temporary, patch(
            "aurabot.audio_mixer.FFmpegPCMDecoder", FakeDecoder
        ):
            root = Path(temporary)
            source = self._source([root / "music-a.wav", root / "music-b.wav"])
            try:
                self.assertEqual(first_sample(source.read()), 1000)
                first_id = source._current_track.track_id
                request = source.skip_current(first_id)
                self.assertEqual(first_sample(source.read()), 4000)
                self.assertTrue(request.result(timeout=0.1))

                stale_request = source.skip_current(first_id)
                self.assertEqual(first_sample(source.read()), 4000)
                self.assertFalse(stale_request.result(timeout=0.1))
            finally:
                source.cleanup()


if __name__ == "__main__":
    unittest.main()
