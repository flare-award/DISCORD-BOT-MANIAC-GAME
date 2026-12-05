"""Language-tolerant matching for the two spoken trigger phrases."""

from __future__ import annotations

import itertools
import re

_TOKEN_RE = re.compile(r"[a-zа-яё0-9]+", flags=re.IGNORECASE)


def detect_phrases(text: str) -> tuple[str, ...]:
    """Return detected trigger keys in stable order, without duplicate keys.

    Values are ``"six-seven"`` and ``"makos"``. Matching is deliberately
    token-based so unrelated words such as ``sixth`` do not activate a sound.
    """
    tokens = [token.casefold() for token in _TOKEN_RE.findall(text)]
    token_pairs = set(itertools.pairwise(tokens))
    found: list[str] = []

    six_seven_pairs = {
        ("six", "seven"),
        ("сикс", "севен"),
        ("сикс", "севэн"),
        ("сикс", "семь"),
        ("шесть", "семь"),
    }
    if any(token in {"sixseven", "сикссевен", "сикссевэн"} for token in tokens) or token_pairs.intersection(
        six_seven_pairs
    ):
        found.append("six-seven")

    makos_words = {"макос", "макас", "macos", "makos", "makas"}
    if any(token in makos_words for token in tokens) or token_pairs.intersection({("ма", "кос"), ("ма", "кас")}):
        found.append("makos")

    return tuple(found)
