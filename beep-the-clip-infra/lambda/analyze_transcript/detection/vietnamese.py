"""
PLACEHOLDER for Vietnamese censor detection. Not registered in detection/__init__.py,
so a job with language_code "vi-VN" fails with UnsupportedLanguageError instead of
silently producing wrong results.

Notes for the enhancement (see docs/DESIGN.md):

1. Language selection. Transcribe cannot auto-detect Vietnamese, and a job runs in one
   language. Mixed Vietnamese/English audio needs a second job (vi-VN + en-US, then merge)
   or another speech model (Whisper, PhoWhisper).
2. Keep diacritics when comparing. "ma", "má", "mà", "mả", "mã", "mạ" are different words;
   stripping accents would flag many innocent words. Compare after NFC normalization only.
3. Syllables. Vietnamese words are written as space-separated syllables. Transcribe most
   likely returns one item per syllable (not verified), so "đồ ngốc" spans two items.
   The phrase matching in english.py already works this way and can be reused.
4. Abbreviations and teencode ("dm", "vcl") never appear in a transcript, because the
   transcript spells words out. Either expand them when the preset is saved, or tell users.
5. Accuracy is unknown. Test with real clips (accents, fast speech, background music)
   before relying on it. Transcribe custom vocabulary works for vi-VN and may help with slang.
"""

from collections.abc import Sequence

from detection.base import Segment, Word


class VietnameseDetector:
    language_code = "vi-VN"

    def detect(self, words: Sequence[Word], censor_words: Sequence[str]) -> list[Segment]:
        raise NotImplementedError("Vietnamese censor detection is not implemented yet.")
