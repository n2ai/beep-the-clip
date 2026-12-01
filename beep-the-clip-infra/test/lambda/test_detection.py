"""
Unit tests for the censor detection package (standard library only).

Run from beep-the-clip-infra:
    python -m unittest discover -s test/lambda -v
"""

import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "lambda" / "analyze_transcript"))

from detection import (  # noqa: E402
    SUPPORTED_LANGUAGES,
    UnsupportedLanguageError,
    Word,
    get_detector,
    parse_transcribe_output,
)
from detection.vietnamese import VietnameseDetector  # noqa: E402


def words(*specs):
    """specs: (text, start, end, confidence)"""
    return [Word(text=t, start_time=s, end_time=e, confidence=c) for t, s, e, c in specs]


class ParseTranscribeOutputTest(unittest.TestCase):
    def test_keeps_words_with_times_and_skips_punctuation(self):
        transcript = {
            "results": {
                "items": [
                    {"type": "pronunciation", "start_time": "0.64", "end_time": "1.09",
                     "alternatives": [{"confidence": "0.98", "content": "Welcome"}]},
                    {"type": "pronunciation", "start_time": "1.09", "end_time": "1.21",
                     "alternatives": [{"confidence": "1.0", "content": "to"}]},
                    {"type": "punctuation", "alternatives": [{"confidence": "0.0", "content": "."}]},
                ]
            }
        }
        parsed = parse_transcribe_output(transcript)
        self.assertEqual([w.text for w in parsed], ["Welcome", "to"])
        self.assertEqual(parsed[0].start_time, 0.64)
        self.assertEqual(parsed[0].end_time, 1.09)
        self.assertEqual(parsed[0].confidence, 0.98)

    def test_empty_or_missing_results(self):
        self.assertEqual(parse_transcribe_output({}), [])
        self.assertEqual(parse_transcribe_output({"results": {"items": []}}), [])


class EnglishDetectorTest(unittest.TestCase):
    def setUp(self):
        self.detector = get_detector("en-US")

    def test_case_and_edge_punctuation_are_ignored(self):
        found = self.detector.detect(words(("Oh", 0.0, 0.2, 1.0), ("DAMN,", 0.3, 0.6, 0.9)), ["damn"])
        self.assertEqual(len(found), 1)
        self.assertEqual((found[0].start_time, found[0].end_time), (0.3, 0.6))
        self.assertEqual(found[0].matched_text, "DAMN,")
        self.assertEqual(found[0].violation_type, "censored_word")
        self.assertEqual(found[0].confidence, 90.0)
        self.assertEqual(found[0].source, "transcribe")

    def test_whole_words_only(self):
        self.assertEqual(self.detector.detect(words(("assess", 0.0, 0.5, 1.0)), ["ass"]), [])

    def test_phrase_spans_consecutive_words(self):
        spoken = words(("you", 0.0, 0.1, 1.0), ("son", 0.2, 0.3, 0.8), ("of", 0.3, 0.4, 1.0),
                       ("a", 0.4, 0.5, 1.0), ("gun", 0.5, 0.9, 0.95))
        found = self.detector.detect(spoken, ["son of a gun"])
        self.assertEqual(len(found), 1)
        self.assertEqual((found[0].start_time, found[0].end_time), (0.2, 0.9))
        self.assertEqual(found[0].matched_text, "son of a gun")
        self.assertEqual(found[0].confidence, 80.0)  # weakest word

    def test_broken_phrase_does_not_match(self):
        spoken = words(("son", 0.0, 0.1, 1.0), ("of", 0.1, 0.2, 1.0), ("mine", 0.2, 0.3, 1.0))
        self.assertEqual(self.detector.detect(spoken, ["son of a gun"]), [])

    def test_longest_entry_wins_and_spans_do_not_overlap(self):
        spoken = words(("damn", 0.0, 0.3, 1.0), ("it", 0.3, 0.5, 1.0), ("damn", 1.0, 1.3, 1.0))
        found = self.detector.detect(spoken, ["damn", "damn it"])
        self.assertEqual([s.matched_text for s in found], ["damn it", "damn"])

    def test_no_stemming(self):
        self.assertEqual(self.detector.detect(words(("swearing", 0.0, 0.5, 1.0)), ["swear"]), [])

    def test_masked_word_is_flagged_without_a_word_list(self):
        found = self.detector.detect(words(("***", 2.0, 2.4, 0.7)), [])
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0].violation_type, "masked_by_transcribe")

    def test_empty_inputs(self):
        self.assertEqual(self.detector.detect([], ["damn"]), [])
        self.assertEqual(self.detector.detect(words(("hello", 0.0, 0.2, 1.0)), []), [])
        self.assertEqual(self.detector.detect(words(("hello", 0.0, 0.2, 1.0)), ["   "]), [])


class LanguageRegistryTest(unittest.TestCase):
    def test_only_english_is_supported(self):
        self.assertEqual(SUPPORTED_LANGUAGES, ("en-US",))

    def test_vietnamese_is_rejected_until_implemented(self):
        with self.assertRaises(UnsupportedLanguageError):
            get_detector("vi-VN")

    def test_vietnamese_placeholder_raises(self):
        with self.assertRaises(NotImplementedError):
            VietnameseDetector().detect([], ["đồ ngốc"])


if __name__ == "__main__":
    unittest.main()
