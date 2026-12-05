from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest.mock import patch

import discord

from aurabot.recognition import _safe_opus_decode


class _GoodDecoder:
    def decode(self, packet: bytes, *, fec: bool) -> bytes:
        return b"pcm:" + packet


class _CorruptDecoder:
    def decode(self, packet: bytes, *, fec: bool) -> bytes:
        raise discord.opus.OpusError(-4)


class OpusReceiveTests(unittest.TestCase):
    def test_valid_packet_is_decoded(self) -> None:
        self.assertEqual(_safe_opus_decode(_GoodDecoder(), b"encoded"), b"pcm:encoded")

    def test_corrupt_packet_is_dropped_without_raising(self) -> None:
        fake_opus = SimpleNamespace(opus_strerror=lambda code: b"corrupted stream")
        with patch.object(discord.opus, "_lib", fake_opus):
            self.assertIsNone(_safe_opus_decode(_CorruptDecoder(), b"bad"))


if __name__ == "__main__":
    unittest.main()
