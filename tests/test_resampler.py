from __future__ import annotations

import array
import math
import unittest

from aurabot.recognition import _MonoDecimator


class ResamplerTests(unittest.TestCase):
    def test_twenty_ms_stereo_packet_becomes_twenty_ms_mono_at_16khz(self) -> None:
        samples = array.array("h")
        for _ in range(960):
            samples.extend((1_000, -1_000))
        pcm = samples.tobytes()
        result = _MonoDecimator().convert(pcm)
        self.assertEqual(len(result), 320 * 2)

    def test_resampler_preserves_audible_speech_band(self) -> None:
        samples = array.array("h")
        for index in range(960):
            value = round(8_000 * math.sin(2.0 * math.pi * 1_000 * index / 48_000))
            samples.extend((value, value))
        output = _MonoDecimator().convert(samples.tobytes())
        decoded = array.array("h")
        decoded.frombytes(output)
        self.assertGreater(max(decoded) - min(decoded), 10_000)


if __name__ == "__main__":
    unittest.main()
