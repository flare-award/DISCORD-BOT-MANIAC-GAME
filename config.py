"""Environment-backed configuration for Aura Bot."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parent


def _project_path(value: str | None, default: str) -> Path:
    raw = Path(value.strip()).expanduser() if value and value.strip() else Path(default)
    if not raw.is_absolute():
        raw = PROJECT_ROOT / raw
    return raw.resolve()


def _float_env(name: str, default: float, minimum: float, maximum: float) -> float:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = float(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be a number") from exc
    if not minimum <= value <= maximum:
        raise ValueError(f"{name} must be between {minimum} and {maximum}")
    return value


@dataclass(frozen=True, slots=True)
class Settings:
    token: str
    guild_id: int | None
    ffmpeg_path: str
    music_dir: Path
    sound_67_dir: Path
    sound_makos_dir: Path
    sound_makos2_dir: Path
    sound_secret_dir: Path
    english_model_path: Path
    russian_model_path: Path
    effect_volume: float
    log_dir: Path


def load_settings() -> Settings:
    """Load ``.env`` from the repository root and validate user-facing values."""
    load_dotenv(PROJECT_ROOT / ".env", override=False)

    token = os.getenv("DISCORD_TOKEN", "").strip()
    if not token or token == "replace_me":
        raise RuntimeError(
            "DISCORD_TOKEN is missing. Copy .env.example to .env and add the bot token there."
        )

    raw_guild_id = os.getenv("DISCORD_GUILD_ID", "").strip()
    try:
        guild_id = int(raw_guild_id) if raw_guild_id else None
    except ValueError as exc:
        raise ValueError("DISCORD_GUILD_ID must be a numeric Discord server ID") from exc

    ffmpeg_path = os.getenv("FFMPEG_PATH", "ffmpeg").strip() or "ffmpeg"
    return Settings(
        token=token,
        guild_id=guild_id,
        ffmpeg_path=ffmpeg_path,
        music_dir=_project_path(os.getenv("MUSIC_DIR"), "music"),
        sound_67_dir=_project_path(os.getenv("SOUND_67_DIR"), "sound-67"),
        sound_makos_dir=_project_path(os.getenv("SOUND_MAKOS_DIR"), "sound-makos"),
        sound_makos2_dir=_project_path(os.getenv("SOUND_MAKOS2_DIR"), "sound-makos2"),
        sound_secret_dir=_project_path(os.getenv("SOUND_SECRET_DIR"), "sound-secret"),
        english_model_path=_project_path(
            os.getenv("VOSK_EN_MODEL_PATH"), "models/vosk-model-small-en-us-0.15"
        ),
        russian_model_path=_project_path(
            os.getenv("VOSK_RU_MODEL_PATH"), "models/vosk-model-small-ru-0.22"
        ),
        effect_volume=_float_env("EFFECT_VOLUME", 0.72, 0.0, 1.5),
        log_dir=_project_path(os.getenv("LOG_DIR"), "logs"),
    )
