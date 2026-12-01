"""
Censor detection on a transcript. Runs in the analysis Lambda (Phase 2d), standard library only.

Usage:
    words = parse_transcribe_output(transcript_json)
    segments = get_detector(job["language_code"]).detect(words, job["censor_words"])

To add a language: implement the Detector protocol (see vietnamese.py for the planned one)
and register it in _DETECTORS. The backend only sends "en-US" for now.
"""

from detection.base import Detector, Segment, UnsupportedLanguageError, Word
from detection.english import EnglishWordListDetector
from detection.transcript import parse_transcribe_output

_DETECTORS: dict[str, type] = {
    "en-US": EnglishWordListDetector,
    # "vi-VN": VietnameseDetector,  # placeholder in vietnamese.py, not implemented yet
}

SUPPORTED_LANGUAGES = tuple(_DETECTORS)


def get_detector(language_code: str) -> Detector:
    detector_class = _DETECTORS.get(language_code)
    if detector_class is None:
        raise UnsupportedLanguageError(
            f"No detector for language '{language_code}'. Supported: {', '.join(SUPPORTED_LANGUAGES)}."
        )
    return detector_class()


__all__ = [
    "Detector",
    "Segment",
    "SUPPORTED_LANGUAGES",
    "UnsupportedLanguageError",
    "Word",
    "get_detector",
    "parse_transcribe_output",
]
