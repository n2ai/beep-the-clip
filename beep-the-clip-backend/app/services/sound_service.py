import logging
import uuid
from dataclasses import dataclass

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.integrations import storage
from app.models.audio_clip import AudioClip
from app.models.edit_template import EditTemplate, EditTemplateItem
from app.models.user import User
from app.models.workspace import Workspace
from app.services import workspace_service
from app.services.errors import ConflictError, InvalidInputError, NotFoundError, UpstreamError

logger = logging.getLogger(__name__)

MAX_SOUND_SECONDS = 30.0
# Browsers report duration with small rounding; allow a little slack.
DURATION_TOLERANCE_SECONDS = 0.5
MAX_SOUND_BYTES = 10 * 1024 * 1024  # 10 MB
UPLOAD_URL_EXPIRY = 900
PLAYBACK_URL_EXPIRY = 900

# Uploaded files must be mp3. Browsers cannot record mp3 (MediaRecorder writes webm in Chrome
# and mp4/aac in Safari), so recordings accept those formats instead.
ALLOWED_TYPES: dict[str, dict[str, str]] = {
    "upload": {"audio/mpeg": "mp3"},
    "recording": {"audio/webm": "webm", "audio/mp4": "m4a", "audio/ogg": "ogg"},
}


@dataclass(frozen=True)
class SoundUploadTicket:
    sound: AudioClip
    upload_url: str


def _normalize_type(content_type: str) -> str:
    """'audio/webm;codecs=opus' -> 'audio/webm'."""
    return content_type.split(";", 1)[0].strip().lower()


def usage_counts(db: Session, clip_ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    if not clip_ids:
        return {}
    rows = (
        db.query(EditTemplateItem.audio_clip_id, func.count(EditTemplateItem.id))
        .filter(EditTemplateItem.audio_clip_id.in_(clip_ids))
        .group_by(EditTemplateItem.audio_clip_id)
        .all()
    )
    return {clip_id: count for clip_id, count in rows}


def get_sound(db: Session, user: User, sound_id: uuid.UUID) -> AudioClip:
    """A sound in a workspace owned by `user`."""
    sound = (
        db.query(AudioClip)
        .join(Workspace, AudioClip.workspace_id == Workspace.id)
        .filter(AudioClip.id == sound_id, Workspace.owner_id == user.id)
        .first()
    )
    if sound is None:
        raise NotFoundError("Sound not found.")
    return sound


def list_sounds(db: Session, user: User, workspace_id: uuid.UUID) -> list[tuple[AudioClip, int]]:
    """Ready sounds of the workspace, newest first, each with its usage count."""
    workspace_service.get_workspace(db, user, workspace_id, include_archived=False)
    sounds = (
        db.query(AudioClip)
        .filter(AudioClip.workspace_id == workspace_id, AudioClip.status == "ready")
        .order_by(AudioClip.created_at.desc())
        .all()
    )
    counts = usage_counts(db, [sound.id for sound in sounds])
    return [(sound, counts.get(sound.id, 0)) for sound in sounds]


def request_upload(
    db: Session,
    user: User,
    workspace_id: uuid.UUID,
    name: str,
    source: str,
    content_type: str,
    size_bytes: int,
) -> SoundUploadTicket:
    """Create a 'pending' sound and a presigned PUT URL. The browser uploads straight to S3."""
    allowed = ALLOWED_TYPES.get(source, {})
    normalized = _normalize_type(content_type)
    if normalized not in allowed:
        kinds = ", ".join(sorted(allowed.values())) or "none"
        raise InvalidInputError(f"Unsupported file type for {source}. Allowed: {kinds}.")
    if size_bytes > MAX_SOUND_BYTES:
        raise InvalidInputError("Sound files can be at most 10 MB.")

    workspace_service.get_workspace(db, user, workspace_id, include_archived=False)

    sound_id = uuid.uuid4()
    sound = AudioClip(
        id=sound_id,
        workspace_id=workspace_id,
        name=name,
        source=source,
        s3_key=f"sounds/{workspace_id}/{sound_id}.{allowed[normalized]}",
        content_type=normalized,
        size_bytes=size_bytes,
        status="pending",
    )
    db.add(sound)
    db.commit()
    db.refresh(sound)

    try:
        upload_url = storage.presign_upload(sound.s3_key, normalized, size_bytes, UPLOAD_URL_EXPIRY)
    except storage.StorageError:
        logger.exception("Could not sign upload URL for sound %s", sound.id)
        db.delete(sound)
        db.commit()
        raise UpstreamError("Could not generate an upload URL. Try again.")

    return SoundUploadTicket(sound=sound, upload_url=upload_url)


def confirm_upload(db: Session, user: User, sound_id: uuid.UUID, duration_seconds: float) -> AudioClip:
    """Called after the browser's PUT returns 200. Checks the object, stores the duration."""
    sound = get_sound(db, user, sound_id)
    if sound.status != "pending":
        raise ConflictError(f"Sound is already in status '{sound.status}'.")
    if duration_seconds > MAX_SOUND_SECONDS + DURATION_TOLERANCE_SECONDS:
        raise InvalidInputError(f"Sounds can be at most {MAX_SOUND_SECONDS:g} seconds long.")

    try:
        size = storage.object_size(sound.s3_key)
    except storage.StorageError:
        logger.exception("Could not check the upload of sound %s", sound.id)
        raise UpstreamError("Could not verify the upload in storage.")
    if size is None:
        raise ConflictError("File not found in storage. The upload may not have finished.")
    if size != sound.size_bytes:
        raise ConflictError("Uploaded file size does not match the declared size.")

    sound.duration_seconds = min(duration_seconds, MAX_SOUND_SECONDS)
    sound.status = "ready"
    db.commit()
    db.refresh(sound)
    return sound


def playback_url(db: Session, user: User, sound_id: uuid.UUID) -> str:
    sound = get_sound(db, user, sound_id)
    if sound.status != "ready":
        raise ConflictError("The upload has not finished.")
    try:
        return storage.presign_download(sound.s3_key, PLAYBACK_URL_EXPIRY)
    except storage.StorageError:
        logger.exception("Could not sign playback URL for sound %s", sound.id)
        raise UpstreamError("Could not create a playback URL.")


def delete_sound(db: Session, user: User, sound_id: uuid.UUID) -> None:
    """
    Refused while any template item uses the sound: deleting it would leave those spans
    without a replacement, so a censored word could end up audible.
    Already rendered Edited files are not affected; the sound is mixed into them.
    """
    sound = get_sound(db, user, sound_id)

    item_count, video_count = (
        db.query(func.count(EditTemplateItem.id), func.count(func.distinct(EditTemplate.video_id)))
        .join(EditTemplate, EditTemplateItem.template_id == EditTemplate.id)
        .filter(EditTemplateItem.audio_clip_id == sound.id)
        .one()
    )
    if item_count:
        raise ConflictError(
            f"This sound is used by {item_count} edit(s) in {video_count} video(s). "
            "Change those edits to another sound first."
        )

    try:
        storage.delete_object(sound.s3_key)
    except storage.StorageError:
        logger.exception("Could not delete S3 object of sound %s", sound.id)
        raise UpstreamError("Could not delete the sound file. Try again.")
    db.delete(sound)
    db.commit()
