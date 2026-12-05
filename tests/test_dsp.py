from __future__ import annotations

import math
import unittest

from aurabot.dsp import BassEnhancer


class BassEnhancerTests(unittest.TestCase):
    @staticmethod
    def _run_filter(frequency: float, enabled: bool) -> tuple[float, float]:
        rate = 48_000
        duration = 1.0
        samples: list[float] = []
        for index in range(int(rate * duration)):
            value = 0.2 * math.sin(2.0 * math.pi * frequency * index / rate)
            samples.extend((value, value))

        enhancer = BassEnhancer()
        if enabled:
            enhancer.set_enabled(True)
        output: list[float] = []
        frame_samples = 960 * 2
        for start in range(0, len(samples), frame_samples):
            output.extend(enhancer.process(samples[start : start + frame_samples]))

        # Ignore filter startup and the 100 ms activation fade.
        start_sample = int(rate * 0.35) * 2
        input_tail = samples[start_sample:]
        output_tail = output[start_sample:]
        input_rms = math.sqrt(sum(value * value for value in input_tail) / len(input_tail))
        output_rms = math.sqrt(sum(value * value for value in output_tail) / len(output_tail))
        return input_rms, output_rms

    def test_default_bypass_is_transparent(self) -> None:
        enhancer = BassEnhancer()
        values = [0.1, -0.2, 0.3, -0.4] * 32
        self.assertEqual(enhancer.process(values), values)

    def test_bass_shelf_boosts_low_frequency(self) -> None:
        input_rms, output_rms = self._run_filter(60.0, enabled=True)
        gain_db = 20.0 * math.log10(output_rms / input_rms)
        self.assertGreater(gain_db, 2.5)
        self.assertLess(gain_db, 4.5)

    def test_mid_high_frequency_is_not_significantly_boosted(self) -> None:
        input_rms, output_rms = self._run_filter(2_000.0, enabled=True)
        gain_db = 20.0 * math.log10(output_rms / input_rms)
        self.assertLess(abs(gain_db), 0.5)


if __name__ == "__main__":
    unittest.main()
