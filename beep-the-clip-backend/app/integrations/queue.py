import json
import logging
import uuid

import boto3
from botocore.exceptions import ClientError

from app.core.config import settings

logger = logging.getLogger(__name__)


class QueueError(Exception):
    """Sending the analysis message to SQS failed."""


def send_analysis_message(
    job_id: uuid.UUID,
    video_id: uuid.UUID,
    s3_key: str,
    censor_words: list[str],
    language_code: str,
) -> bool:
    """
    Enqueue a video for analysis.

    Returns False when SQS_QUEUE_URL is not configured (nothing was sent).
    The message carries identifiers, the job's censor word snapshot and its language,
    never video data. The analysis Lambda reads the words from here, so it never
    has to call the backend for them.
    """
    if not settings.SQS_QUEUE_URL:
        logger.warning("SQS_QUEUE_URL is not set; job %s was not enqueued.", job_id)
        return False

    try:
        boto3.client("sqs", region_name=settings.AWS_REGION).send_message(
            QueueUrl=settings.SQS_QUEUE_URL,
            MessageBody=json.dumps(
                {
                    "job_id": str(job_id),
                    "video_id": str(video_id),
                    "bucket": settings.S3_BUCKET_NAME,
                    "s3_key": s3_key,
                    "language_code": language_code,
                    "censor_words": censor_words,
                },
                ensure_ascii=False,
            ),
        )
    except ClientError as exc:
        raise QueueError(str(exc)) from exc
    return True
