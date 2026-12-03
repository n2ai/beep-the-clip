"""
Analyze a finished transcript and report the flagged segments to the backend.

Called by the Step Functions workflow after Transcribe reports COMPLETED.

Event:
    job_id            analysis job UUID
    language_code     e.g. "en-US"; picks the detector
    censor_words      the job's word snapshot (lowercase, may contain phrases)
    transcript_bucket S3 bucket Transcribe wrote to
    transcript_key    e.g. "transcripts/<job_id>.json"
    execution_arn     Step Functions execution, stored on the job

The transcript is read from S3 here, not passed through the state machine,
because transcripts of long videos exceed the 256 KB Step Functions payload limit.
Errors raised as-is (UnsupportedLanguageError, S3 errors) are caught by the
state machine and mark the job failed.
"""

import json
import uuid
from dataclasses import asdict

from backend import post_json
from detection import get_detector, parse_transcribe_output


def analyze(transcript: dict, language_code: str, censor_words: list[str]) -> list[dict]:
    """Segments to censor, as JSON-ready dicts in the backend's SegmentIn shape."""
    detector = get_detector(language_code)
    words = parse_transcribe_output(transcript)
    return [asdict(segment) for segment in detector.detect(words, censor_words)]


def _read_transcript(bucket: str, key: str) -> dict:
    import boto3  # imported here so the pure functions above can be tested without boto3

    body = boto3.client("s3").get_object(Bucket=bucket, Key=key)["Body"].read()
    return json.loads(body)


def handler(event, context):
    # Round-trip through UUID so the value cannot alter the URL path.
    job_id = str(uuid.UUID(event["job_id"]))

    transcript = _read_transcript(event["transcript_bucket"], event["transcript_key"])
    segments = analyze(transcript, event["language_code"], list(event.get("censor_words") or []))

    result = post_json(
        f"/api/v1/internal/jobs/{job_id}/results",
        {"segments": segments, "execution_arn": event.get("execution_arn")},
    )
    # Keep the return value small: it becomes part of the execution history.
    return {
        "segment_count": result.get("segment_count", len(segments)),
        "video_status": result.get("video_status"),
    }
