"""S3 access for video files. The bucket is private; browsers only use presigned URLs."""

import boto3
from botocore.exceptions import ClientError

from app.core.config import settings

_MISSING_CODES = ("404", "NoSuchKey", "NotFound")


class StorageError(Exception):
    """S3 call failed for a reason other than a missing object."""


def _client():
    return boto3.client("s3", region_name=settings.AWS_REGION)


def presign_upload(key: str, content_type: str, size_bytes: int, expires_in: int) -> str:
    """Presigned PUT. Content-Type and size are signed in, so the browser must send the same values."""
    try:
        return _client().generate_presigned_url(
            "put_object",
            Params={
                "Bucket": settings.S3_BUCKET_NAME,
                "Key": key,
                "ContentType": content_type,
                "ContentLength": size_bytes,
            },
            ExpiresIn=expires_in,
        )
    except ClientError as exc:
        raise StorageError(str(exc)) from exc


def presign_download(key: str, expires_in: int) -> str:
    """Presigned GET, used by the browser's <video> element (supports range requests)."""
    try:
        return _client().generate_presigned_url(
            "get_object",
            Params={"Bucket": settings.S3_BUCKET_NAME, "Key": key},
            ExpiresIn=expires_in,
        )
    except ClientError as exc:
        raise StorageError(str(exc)) from exc


def object_size(key: str) -> int | None:
    """Size in bytes, or None when the object does not exist. Needs s3:ListBucket to tell 404 from 403."""
    try:
        head = _client().head_object(Bucket=settings.S3_BUCKET_NAME, Key=key)
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code", "") in _MISSING_CODES:
            return None
        raise StorageError(str(exc)) from exc
    return head["ContentLength"]


def delete_object(key: str) -> None:
    """Delete one object. Deleting a key that does not exist is not an error in S3."""
    try:
        _client().delete_object(Bucket=settings.S3_BUCKET_NAME, Key=key)
    except ClientError as exc:
        raise StorageError(str(exc)) from exc
