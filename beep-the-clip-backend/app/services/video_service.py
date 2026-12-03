import logging
import re
import uuid
from dataclasses import dataclass

from sqlalchemy.orm import Session

from app.integrations import queue, storage
from app.models.analysis_job import AnalysisJob
from app.models.flagged_segment import FlaggedSegment
from app.models.user import User
from app.models.video import Video
from app.models.workspace import Workspace
from app.services import preset_service, workspace_service
from app.services.errors import ConflictError, InvalidInputError, NotFoundError, UpstreamError

logger = logging.getLogger(__name__)

# Rekognition was dropped, but Transcribe still needs a supported container,
# and MP4 is the format every part of the pipeline and the browser player handle.
ALLOWED_CONTENT_TYPES = {"video/mp4"}
MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024 * 1024  # 2 GB, also the Transcribe limit
UPLOAD_URL_EXPIRY = 900  # 15 minutes
PLAYBACK_URL_EXPIRY = 900

# Speech analysis runs in English only for now. Transcribe cannot auto-detect Vietnamese
# (or Swedish). Vietnamese support plugs in at
# beep-the-clip-infra/lambda/analyze_transcript/detection/vietnamese.py.
ANALYSIS_LANGUAGE = "en-US"


_UNSAFE_KEY_CHARS = re.compile(r"[^A-Za-z0-9._-]+")


def safe_object_name(filename: str) -> str:
    """
    File name for the S3 key. Only letters, digits, '.', '_' and '-' are kept, so the key is
    valid in a Transcribe MediaFileUri and in URLs. The original name stays in videos.filename.
    """
    name = _UNSAFE_KEY_CHARS.sub("_", filename).strip("._") or "video"
    return name[-120:]


@dataclass(frozen=True)
class UploadTicket:
    video: Video
    upload_url: str


def get_video(db: Session, user: User, video_id: uuid.UUID) -> Video:
    """A video in a workspace owned by `user`."""
    video = (
        db.query(Video)
        .join(Workspace, Video.workspace_id == Workspace.id)
        .filter(Video.id == video_id, Workspace.owner_id == user.id)
        .first()
    )
    if video is None:
        raise NotFoundError("Video not found.")
    return video


def list_workspace_videos(db: Session, user: User, workspace_id: uuid.UUID) -> list[Video]:
    """Newest first. The frontend polls this while analysis runs."""
    workspace_service.get_workspace(db, user, workspace_id)
    return (
        db.query(Video)
        .filter(Video.workspace_id == workspace_id)
        .order_by(Video.created_at.desc())
        .all()
    )


def request_upload(
    db: Session,
    user: User,
    workspace_id: uuid.UUID,
    filename: str,
    content_type: str,
    size_bytes: int,
) -> UploadTicket:
    """Create a 'pending' video and a presigned PUT URL. The browser uploads straight to S3."""
    if content_type not in ALLOWED_CONTENT_TYPES:
        raise InvalidInputError("Unsupported file type. Only MP4 videos are supported.")
    if size_bytes > MAX_FILE_SIZE_BYTES:
        raise InvalidInputError("File exceeds the 2 GB limit.")

    workspace_service.get_workspace(db, user, workspace_id, include_archived=False)

    # The S3 key is decided before the row is written, so the row always knows where its file is.
    video_id = uuid.uuid4()
    video = Video(
        id=video_id,
        workspace_id=workspace_id,
        filename=filename,
        s3_key=f"videos/{workspace_id}/{video_id}/{safe_object_name(filename)}",
        status="pending",
        file_size_bytes=size_bytes,
        content_type=content_type,
    )
    db.add(video)
    db.commit()
    db.refresh(video)

    try:
        upload_url = storage.presign_upload(video.s3_key, content_type, size_bytes, UPLOAD_URL_EXPIRY)
    except storage.StorageError:
        logger.exception("Could not sign upload URL for video %s", video.id)
        db.delete(video)
        db.commit()
        raise UpstreamError("Could not generate an upload URL. Try again.")

    return UploadTicket(video=video, upload_url=upload_url)


def confirm_upload(
    db: Session,
    user: User,
    video_id: uuid.UUID,
    preset_ids: list[uuid.UUID],
    extra_words: list[str],
) -> Video:
    """
    Called after the browser's PUT to S3 returns 200.

    1. Resolve the censor words (chosen presets + one-off words) and snapshot them on the job.
    2. Verify the object exists in S3 with the declared size.
    3. Mark the video 'uploaded', activate the workspace, create a queued analysis job.
    4. Send the job to SQS.

    Safe to call again if step 4 failed: the video is 'uploaded' with a 'queued' job,
    so the same job (and its word snapshot) is re-sent instead of creating a second one.
    """
    video = get_video(db, user, video_id)

    queued_job = (
        db.query(AnalysisJob)
        .filter(AnalysisJob.video_id == video.id, AnalysisJob.status == "queued")
        .first()
    )
    is_retry = video.status == "uploaded" and queued_job is not None

    if video.status != "pending" and not is_retry:
        raise ConflictError(f"Video is already in status '{video.status}'.")

    if not is_retry:
        censor_words = preset_service.resolve_censor_words(db, video.workspace_id, preset_ids, extra_words)

        # Do not trust the client: check the file really reached S3.
        try:
            size = storage.object_size(video.s3_key)
        except storage.StorageError:
            logger.exception("Could not check the upload of video %s", video.id)
            raise UpstreamError("Could not verify the upload in storage.")
        if size is None:
            raise ConflictError("File not found in storage. The upload may not have finished.")
        if video.file_size_bytes is not None and size != video.file_size_bytes:
            raise ConflictError("Uploaded file size does not match the declared size.")

        video.status = "uploaded"
        queued_job = AnalysisJob(
            video_id=video.id,
            status="queued",
            censor_words=censor_words,
            language_code=ANALYSIS_LANGUAGE,
        )
        db.add(queued_job)

        # Promote the workspace from hidden to active on its first upload.
        workspace = db.query(Workspace).filter(Workspace.id == video.workspace_id).first()
        if workspace and workspace.status == "hidden":
            workspace.status = "active"

        db.commit()
        db.refresh(video)
        db.refresh(queued_job)

    # Send after commit so a consumer never sees a message without its job row.
    try:
        queue.send_analysis_message(
            queued_job.id,
            video.id,
            video.s3_key,
            list(queued_job.censor_words),
            queued_job.language_code,
        )
    except queue.QueueError:
        logger.exception("Failed to send analysis message for job %s", queued_job.id)
        raise UpstreamError("Upload saved, but it could not be queued for analysis. Try again.")

    return video


def list_segments(db: Session, user: User, video_id: uuid.UUID) -> list[FlaggedSegment]:
    """Flagged segments of the video's latest completed analysis, in time order."""
    video = get_video(db, user, video_id)
    latest_job = (
        db.query(AnalysisJob)
        .filter(AnalysisJob.video_id == video.id, AnalysisJob.status == "completed")
        .order_by(AnalysisJob.completed_at.desc())
        .first()
    )
    if latest_job is None:
        return []
    return (
        db.query(FlaggedSegment)
        .filter(FlaggedSegment.job_id == latest_job.id)
        .order_by(FlaggedSegment.start_time, FlaggedSegment.end_time)
        .all()
    )


def playback_url(db: Session, user: User, video_id: uuid.UUID) -> str:
    """Short-lived presigned GET for the browser player. Ownership is checked first."""
    video = get_video(db, user, video_id)
    if video.status == "pending":
        raise ConflictError("The upload has not finished.")
    try:
        return storage.presign_download(video.s3_key, PLAYBACK_URL_EXPIRY)
    except storage.StorageError:
        logger.exception("Could not sign playback URL for video %s", video.id)
        raise UpstreamError("Could not create a playback URL.")
