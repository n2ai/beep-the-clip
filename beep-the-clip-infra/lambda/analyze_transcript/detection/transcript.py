from detection.base import Word


def parse_transcribe_output(transcript: dict) -> list[Word]:
    """
    Spoken words from an Amazon Transcribe batch result, in order.

    Each item in results.items is either a "pronunciation" (a word, with start_time and end_time
    as strings) or a "punctuation" mark (no times). Punctuation is skipped.
    See https://docs.aws.amazon.com/transcribe/latest/dg/how-input.html#how-it-works-output
    """
    words: list[Word] = []
    for item in transcript.get("results", {}).get("items", []):
        if item.get("type") != "pronunciation":
            continue
        alternatives = item.get("alternatives") or [{}]
        best = alternatives[0]
        try:
            start = float(item["start_time"])
            end = float(item["end_time"])
        except (KeyError, TypeError, ValueError):
            continue  # a word without times cannot be beeped
        words.append(
            Word(
                text=str(best.get("content", "")),
                start_time=start,
                end_time=end,
                confidence=float(best.get("confidence") or 0.0),
            )
        )
    return words
