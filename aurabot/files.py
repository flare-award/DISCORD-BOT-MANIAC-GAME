"""Filesystem helpers for audio asset discovery."""

from __future__ import annotations

import logging
import os
from pathlib import Path

logger = logging.getLogger(__name__)

SUPPORTED_AUDIO_EXTENSIONS = frozenset(
    {
        ".mp3",
        ".wav",
        ".ogg",
        ".opus",
        ".flac",
        ".m4a",
        ".aac",
        ".wma",
        ".aiff",
        ".aif",
        ".mp4",
        ".webm",
        ".mpga",
        ".mp2",
        ".ac3",
        ".ape",
        ".tta",
        ".amr",
        ".3gp",
    }
)


def list_audio_files(directory: Path) -> list[Path]:
    """Recursively return supported regular audio files in stable order."""
    if not directory.is_dir():
        return []

    result: list[Path] = []

    def on_error(error: OSError) -> None:
        logger.warning("Cannot scan audio directory %s: %s", directory, error)

    for root, child_dirs, filenames in os.walk(directory, onerror=on_error, followlinks=False):
        child_dirs[:] = sorted(name for name in child_dirs if not name.startswith("."))
        for filename in filenames:
            path = Path(root) / filename
            if path.suffix.casefold() not in SUPPORTED_AUDIO_EXTENSIONS:
                continue
            try:
                if path.is_file():
                    result.append(path)
            except OSError as exc:
                logger.warning("Ignoring inaccessible audio file %s: %s", path, exc)

    return sorted(result, key=lambda path: str(path.relative_to(directory)).casefold())
