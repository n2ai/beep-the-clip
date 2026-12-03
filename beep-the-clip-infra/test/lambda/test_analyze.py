"""
Unit tests for the analyze_transcript handler logic (standard library only).

Run from beep-the-clip-infra:
    python -m unittest discover -s test/lambda -v
"""

import json
import pathlib
import sys
import unittest
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "lambda" / "analyze_transcript"))

import handler  # noqa: E402
from detection import UnsupportedLanguageError  # noqa: E402

# Shape from https://docs.aws.amazon.com/transcribe/latest/dg/how-input.html
TRANSCRIPT = {
    "jobName": "beep-test",
    "results": {
        "transcripts": [{"transcript": "Oh damn, that hurts."}],
        "items": [
            {"id": 0, "type": "pronunciation", "start_time": "0.64", "end_time": "0.81",
             "alternatives": [{"confidence": "0.99", "content": "Oh"}]},
            {"id": 1, "type": "pronunciation", "start_time": "0.81", "end_time": "1.20",
             "alternatives": [{"confidence": "0.93", "content": "damn"}]},
            {"id": 2, "type": "punctuation", "alternatives": [{"confidence": "0.0", "content": ","}]},
            {"id": 3, "type": "pronunciation", "start_time": "1.30", "end_time": "1.50",
             "alternatives": [{"confidence": "0.98", "content": "that"}]},
        ],
    },
    "status": "COMPLETED",
}

JOB_ID = "5f0c7e1e-1111-4a4a-9b9b-222233334444"


class AnalyzeTest(unittest.TestCase):
    def test_segments_match_backend_shape(self):
        segments = handler.analyze(TRANSCRIPT, "en-US", ["damn"])
        self.assertEqual(
            segments,
            [
                {
                    "start_time": 0.81,
                    "end_time": 1.2,
                    "matched_text": "damn",
                    "violation_type": "censored_word",
                    "confidence": 93.0,
                    "source": "transcribe",
                }
            ],
        )
        json.dumps(segments)  # must be JSON serializable

    def test_no_words_means_no_segments(self):
        self.assertEqual(handler.analyze(TRANSCRIPT, "en-US", []), [])

    def test_unsupported_language_raises(self):
        with self.assertRaises(UnsupportedLanguageError):
            handler.analyze(TRANSCRIPT, "vi-VN", ["damn"])


class HandlerTest(unittest.TestCase):
    def _event(self, **overrides):
        event = {
            "job_id": JOB_ID,
            "language_code": "en-US",
            "censor_words": ["damn"],
            "transcript_bucket": "bucket",
            "transcript_key": f"transcripts/{JOB_ID}.json",
            "execution_arn": "arn:aws:states:us-east-2:111122223333:execution:sm:run",
        }
        event.update(overrides)
        return event

    def test_posts_segments_and_returns_a_small_summary(self):
        with mock.patch.object(handler, "_read_transcript", return_value=TRANSCRIPT) as read, \
                mock.patch.object(handler, "post_json", return_value={"segment_count": 1, "video_status": "flagged"}) as post:
            result = handler.handler(self._event(), None)

        read.assert_called_once_with("bucket", f"transcripts/{JOB_ID}.json")
        path, payload = post.call_args.args
        self.assertEqual(path, f"/api/v1/internal/jobs/{JOB_ID}/results")
        self.assertEqual(len(payload["segments"]), 1)
        self.assertEqual(payload["execution_arn"], "arn:aws:states:us-east-2:111122223333:execution:sm:run")
        self.assertEqual(result, {"segment_count": 1, "video_status": "flagged"})

    def test_rejects_a_job_id_that_is_not_a_uuid(self):
        with mock.patch.object(handler, "post_json") as post:
            with self.assertRaises(ValueError):
                handler.handler(self._event(job_id="../../admin"), None)
            post.assert_not_called()

    def test_missing_censor_words_is_treated_as_empty(self):
        with mock.patch.object(handler, "_read_transcript", return_value=TRANSCRIPT), \
                mock.patch.object(handler, "post_json", return_value={"segment_count": 0, "video_status": "ready"}) as post:
            handler.handler(self._event(censor_words=None), None)
        self.assertEqual(post.call_args.args[1]["segments"], [])


if __name__ == "__main__":
    unittest.main()
