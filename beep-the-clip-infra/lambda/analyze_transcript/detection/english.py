import re
import unicodedata
from collections.abc import Sequence

from detection.base import Segment, Word

# Punctuation at either end of a word ("Damn," "(heck)"). Apostrophes inside a word stay ("don't").
_EDGE_PUNCTUATION = re.compile(r"^\W+|\W+$")
# Transcribe automatically masks racially sensitive terms.
# ASSUMPTION, not verified: the masked word appears as asterisks. Check with a real transcript.
_MASKED = re.compile(r"^\*+$")


def _normalize(token: str) -> str:
    return _EDGE_PUNCTUATION.sub("", unicodedata.normalize("NFC", token).lower())


class EnglishWordListDetector:
    """
    Exact matching of the job's word list against English transcript words.

    - Case-insensitive; punctuation at the edges of a word is ignored.
    - Whole words only: "ass" does not match "assess".
    - Phrases match consecutive words: "son of a gun" spans four words.
    - Where entries overlap at the same position, the longest one wins.
    - No stemming: "swear" does not match "swearing". Users list each form they want.
    """

    language_code = "en-US"

    def detect(self, words: Sequence[Word], censor_words: Sequence[str]) -> list[Segment]:
        # first token -> phrases (as token tuples), longest first
        phrases: dict[str, list[tuple[str, ...]]] = {}
        for entry in censor_words:
            tokens = tuple(t for t in (_normalize(part) for part in entry.split()) if t)
            if tokens:
                phrases.setdefault(tokens[0], []).append(tokens)
        for candidates in phrases.values():
            candidates.sort(key=len, reverse=True)

        normalized = [_normalize(word.text) for word in words]
        segments: list[Segment] = []
        i = 0
        while i < len(words):
            if _MASKED.match(words[i].text):
                segments.append(self._segment(words[i : i + 1], "masked_by_transcribe"))
                i += 1
                continue

            match_length = 0
            for tokens in phrases.get(normalized[i], []):
                if tuple(normalized[i : i + len(tokens)]) == tokens:
                    match_length = len(tokens)
                    break
            if match_length:
                segments.append(self._segment(words[i : i + match_length], "censored_word"))
                i += match_length
            else:
                i += 1
        return segments

    @staticmethod
    def _segment(span: Sequence[Word], violation_type: str) -> Segment:
        return Segment(
            start_time=span[0].start_time,
            end_time=span[-1].end_time,
            matched_text=" ".join(word.text for word in span),
            violation_type=violation_type,
            # The weakest word decides how sure we are about the whole span.
            confidence=round(min(word.confidence for word in span) * 100, 2),
        )
