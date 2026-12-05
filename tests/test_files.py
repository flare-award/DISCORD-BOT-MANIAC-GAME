from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from aurabot.files import list_audio_files


class AudioFileDiscoveryTests(unittest.TestCase):
    def test_supported_files_are_found_recursively_and_sorted(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "track B.MP3").write_bytes(b"")
            (root / "sub").mkdir()
            (root / "sub" / "track A.wav").write_bytes(b"")
            (root / "cover.jpg").write_bytes(b"")
            found = list_audio_files(root)
            self.assertEqual([path.name for path in found], ["track A.wav", "track B.MP3"])

    def test_missing_directory_is_empty(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            self.assertEqual(list_audio_files(Path(temporary) / "missing"), [])


if __name__ == "__main__":
    unittest.main()
