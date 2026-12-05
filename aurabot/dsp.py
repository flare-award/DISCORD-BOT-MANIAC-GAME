"""Small real-time DSP helpers used by the PCM mixer.

The bass control is a +3.5 dB RBJ low-shelf centered at 125 Hz. It is
cross-faded over 100 ms and applied only to the music stream, never to FX.
"""

from __future__ import annotations

import array
import math
import sys
from collections.abc import Sequence

SAMPLE_RATE = 48_000
CHANNELS = 2


def pcm16le_to_floats(pcm: bytes) -> list[float]:
    """Convert signed 16-bit little-endian PCM into normalized floats."""
    usable = len(pcm) - (len(pcm) % 2)
    if not usable:
        return []
    samples = array.array("h")
    samples.frombytes(pcm[:usable])
    if sys.byteorder != "little":
        samples.byteswap()
    return [sample / 32768.0 for sample in samples]


def _shelf_coefficients(
    sample_rate: float,
    frequency: float,
    gain_db: float,
    slope: float = 0.8,
) -> tuple[float, float, float, float, float]:
    """Return normalized RBJ low-shelf coefficients (b0, b1, b2, a1, a2)."""
    amplitude = 10.0 ** (gain_db / 40.0)
    omega = 2.0 * math.pi * frequency / sample_rate
    cosine = math.cos(omega)
    sine = math.sin(omega)
    alpha = (sine / 2.0) * math.sqrt(
        (amplitude + 1.0 / amplitude) * (1.0 / slope - 1.0) + 2.0
    )
    beta = 2.0 * math.sqrt(amplitude) * alpha

    b0 = amplitude * ((amplitude + 1.0) - (amplitude - 1.0) * cosine + beta)
    b1 = 2.0 * amplitude * ((amplitude - 1.0) - (amplitude + 1.0) * cosine)
    b2 = amplitude * ((amplitude + 1.0) - (amplitude - 1.0) * cosine - beta)
    a0 = (amplitude + 1.0) + (amplitude - 1.0) * cosine + beta
    a1 = -2.0 * ((amplitude - 1.0) + (amplitude + 1.0) * cosine)
    a2 = (amplitude + 1.0) + (amplitude - 1.0) * cosine - beta
    return b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0


class BassEnhancer:
    """Stateful two-channel low-shelf with a click-free on/off transition."""

    def __init__(
        self,
        *,
        sample_rate: int = SAMPLE_RATE,
        frequency: float = 125.0,
        gain_db: float = 3.5,
        transition_ms: float = 100.0,
    ) -> None:
        if sample_rate <= 0 or not 0.0 < frequency < sample_rate / 2.0:
            raise ValueError("Invalid sample rate or shelf frequency")
        self._b0, self._b1, self._b2, self._a1, self._a2 = _shelf_coefficients(
            sample_rate, frequency, gain_db
        )
        self._z1 = [0.0, 0.0]
        self._z2 = [0.0, 0.0]
        self._amount = 0.0
        self._target = 0.0
        self._remaining = 0
        self._transition_samples = max(1, int(sample_rate * transition_ms / 1000.0))
        self._step = 0.0

    @property
    def needs_processing(self) -> bool:
        return self._amount > 0.0 or self._target > 0.0 or self._remaining > 0

    def set_enabled(self, enabled: bool) -> None:
        target = 1.0 if enabled else 0.0
        if target == self._target:
            return
        self._target = target
        self._remaining = self._transition_samples
        self._step = (self._target - self._amount) / self._remaining
        if target and self._amount == 0.0:
            # Avoid carrying stale filter state across a long dry/bypassed period.
            self._z1[:] = [0.0, 0.0]
            self._z2[:] = [0.0, 0.0]

    def process(self, samples: Sequence[float]) -> list[float]:
        """Filter interleaved stereo samples and return normalized floats."""
        if len(samples) % CHANNELS:
            raise ValueError("Expected interleaved stereo samples")
        output = [0.0] * len(samples)
        for frame in range(0, len(samples), CHANNELS):
            if self._remaining:
                self._amount += self._step
                self._remaining -= 1
                if self._remaining == 0:
                    self._amount = self._target

            for channel in range(CHANNELS):
                index = frame + channel
                value = samples[index]
                if self._amount <= 0.0 and not self._remaining:
                    output[index] = value
                    continue

                filtered = self._b0 * value + self._z1[channel]
                self._z1[channel] = (
                    self._b1 * value - self._a1 * filtered + self._z2[channel]
                )
                self._z2[channel] = self._b2 * value - self._a2 * filtered
                output[index] = value + (filtered - value) * self._amount
        return output


def soft_limit(sample: float, knee: float = 0.88) -> float:
    """Transparent below the knee; smoothly compress peaks toward full scale."""
    magnitude = abs(sample)
    if magnitude <= knee:
        return sample
    compressed = 1.0 - (1.0 - knee) * math.exp(-(magnitude - knee) / (1.0 - knee))
    return math.copysign(min(compressed, 0.99997), sample)


def floats_to_pcm16le(samples: Sequence[float]) -> bytes:
    """Clamp normalized samples and encode signed 16-bit little-endian PCM."""
    output = array.array(
        "h",
        (
            max(-32768, min(32767, round(soft_limit(value) * 32767.0)))
            for value in samples
        ),
    )
    if sys.byteorder != "little":
        output.byteswap()
    return output.tobytes()
