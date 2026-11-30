import unicodedata
from collections.abc import Iterable

MAX_WORD_CHARS = 100
MAX_WORDS = 500


def normalize_words(items: Iterable[str]) -> list[str]:
    """
    Clean a censor word list: Unicode NFC, collapse spaces, lowercase, drop blanks and duplicates.
    Entries may be phrases ("đồ ngốc"); matching against the transcript happens in the Lambda.
    Raises ValueError when an entry or the whole list is too long.
    """
    seen: set[str] = set()
    words: list[str] = []
    for raw in items:
        word = " ".join(unicodedata.normalize("NFC", str(raw)).split()).lower()
        if not word or word in seen:
            continue
        if len(word) > MAX_WORD_CHARS:
            raise ValueError(f"Each word or phrase must be at most {MAX_WORD_CHARS} characters.")
        seen.add(word)
        words.append(word)
    if len(words) > MAX_WORDS:
        raise ValueError(f"A word list can hold at most {MAX_WORDS} entries.")
    return words
