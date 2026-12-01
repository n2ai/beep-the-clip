from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class Word:
    """One spoken word from the transcript, as the speech-to-text service wrote it."""

    text: str
    start_time: float  # seconds from the start of the video
    end_time: float
    confidence: float  # 0.0 - 1.0


@dataclass(frozen=True)
class Segment:
    """A span to censor. Maps to one row of flagged_segments in the backend."""

    start_time: float
    end_time: float
    matched_text: str  # the transcript words that matched
    violation_type: str  # censored_word | masked_by_transcribe
    confidence: float  # 0 - 100, same scale as flagged_segments.confidence
    source: str = "transcribe"


class UnsupportedLanguageError(ValueError):
    """No detector is registered for the job's language."""


class Detector(Protocol):
    """Finds the spans to censor in a transcript. One implementation per language."""

    language_code: str

    def detect(self, words: Sequence[Word], censor_words: Sequence[str]) -> list[Segment]:
        """`censor_words` is the job's snapshot: lowercase, NFC, entries may be phrases."""
        ...
