from __future__ import annotations

import unittest

from aurabot.phrase_detection import detect_phrases


class PhraseDetectionTests(unittest.TestCase):
    def test_english_six_seven_with_punctuation(self) -> None:
        self.assertEqual(detect_phrases("I said SIX-SEVEN!"), ("six-seven",))

    def test_russian_six_seven_variants(self) -> None:
        self.assertEqual(detect_phrases("сикс-севен"), ("six-seven",))
        self.assertEqual(detect_phrases("шесть семь"), ("six-seven",))

    def test_makos_pronunciation_variants(self) -> None:
        self.assertEqual(detect_phrases("макос"), ("makos",))
        self.assertEqual(detect_phrases("макас!"), ("makos",))
        self.assertEqual(detect_phrases("macOS"), ("makos",))

    def test_multiple_phrases_are_returned_once_in_stable_order(self) -> None:
        self.assertEqual(
            detect_phrases("six seven, then макос"),
            ("six-seven", "makos"),
        )

    def test_similar_unrelated_words_do_not_match(self) -> None:
        self.assertEqual(detect_phrases("sixth and sevenfold"), ())
        self.assertEqual(detect_phrases("macaroni"), ())


if __name__ == "__main__":
    unittest.main()
