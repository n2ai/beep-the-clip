"""
Edit templates: how each video's audio is replaced.

A template is a list of non-overlapping spans on the original video. Inside every span the
original audio is fully silenced and replaced by a beep, a sound from the workspace library,
or nothing (mute). A sound shorter than its span leaves silence after it; a longer one is cut.

Until the user saves, a video has no template row. Reading it returns the default built from
the latest completed analysis: one beep per flagged segment, from its start to its end.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.analysis_job import AnalysisJob
from app.models.audio_clip import AudioClip
from app.models.edit_template import EditTemplate, EditTemplateItem
from app.models.flagged_segment import FlaggedSegment
from app.models.user import User
from app.models.video import Video
from app.schemas.template import TemplateItemIn
from app.services import video_service
from app.services.errors import ConflictError, InvalidInputError

DEFAULT_BEEP_HZ = 1000
# Spans closer than this are treated as touching, not overlapping (float rounding).
EPSILON = 1e-6


@dataclass(frozen=True)
class TemplateView:
    video_id: uuid.UUID
    revision: int
    persisted: bool
    items: Sequence[object]  # EditTemplateItem rows, or default-item dicts when not persisted


def _editable_video(db: Session, user: User, video_id: uuid.UUID) -> Video:
    video = video_service.get_video(db, user, video_id)
    if video.status == "pending":
        raise ConflictError("The upload has not finished.")
    return video


def default_items(db: Session, video: Video) -> list[dict]:
    """One beep per flagged segment of the latest completed analysis, overlaps merged."""
    latest_job = (
        db.query(AnalysisJob)
        .filter(AnalysisJob.video_id == video.id, AnalysisJob.status == "completed")
        .order_by(AnalysisJob.completed_at.desc())
        .first()
    )
    if latest_job is None:
        return []
    segments = (
        db.query(FlaggedSegment)
        .filter(FlaggedSegment.job_id == latest_job.id)
        .order_by(FlaggedSegment.start_time, FlaggedSegment.end_time)
        .all()
    )

    items: list[dict] = []
    for segment in segments:
        if segment.end_time <= segment.start_time:
            continue
        if items and segment.start_time < items[-1]["end_time"] - EPSILON:
            # Overlaps the previous span: extend it instead of adding an overlapping item.
            items[-1]["end_time"] = max(items[-1]["end_time"], segment.end_time)
            continue
        items.append(
            {
                "id": None,
                "start_time": segment.start_time,
                "end_time": segment.end_time,
                "sound_type": "beep",
                "audio_clip_id": None,
                "clip_offset": 0.0,
                "volume": 1.0,
                "beep_frequency_hz": DEFAULT_BEEP_HZ,
                "segment_id": segment.id,
            }
        )
    return items


def get_template(db: Session, user: User, video_id: uuid.UUID) -> TemplateView:
    video = _editable_video(db, user, video_id)
    template = db.query(EditTemplate).filter(EditTemplate.video_id == video.id).first()
    if template is not None:
        return TemplateView(video.id, template.revision, True, list(template.items))
    return TemplateView(video.id, 0, False, default_items(db, video))


def _validate_items(db: Session, video: Video, items: Sequence[TemplateItemIn]) -> list[TemplateItemIn]:
    ordered = sorted(items, key=lambda item: (item.start_time, item.end_time))

    for previous, current in zip(ordered, ordered[1:]):
        if current.start_time < previous.end_time - EPSILON:
            raise InvalidInputError(
                f"Edits overlap: {previous.start_time:.2f}-{previous.end_time:.2f}s and "
                f"{current.start_time:.2f}-{current.end_time:.2f}s."
            )

    # Not known for every video yet; the render step clamps to the real length.
    if video.duration_seconds and ordered and ordered[-1].end_time > video.duration_seconds + EPSILON:
        raise InvalidInputError(f"An edit ends after the end of the video ({video.duration_seconds:.2f}s).")

    clip_ids = {item.audio_clip_id for item in ordered if item.audio_clip_id is not None}
    if clip_ids:
        sounds = (
            db.query(AudioClip)
            .filter(
                AudioClip.id.in_(clip_ids),
                AudioClip.workspace_id == video.workspace_id,
                AudioClip.status == "ready",
            )
            .all()
        )
        found = {sound.id: sound for sound in sounds}
        if len(found) != len(clip_ids):
            raise InvalidInputError("One or more sounds were not found in this workspace.")
        for item in ordered:
            sound = found.get(item.audio_clip_id) if item.audio_clip_id else None
            if sound and sound.duration_seconds and item.clip_offset >= sound.duration_seconds:
                raise InvalidInputError(f"The sound '{sound.name}' is shorter than its start offset.")
    return ordered


def save_template(
    db: Session, user: User, video_id: uuid.UUID, base_revision: int, items: Sequence[TemplateItemIn]
) -> TemplateView:
    """
    Replace the whole template. `base_revision` must equal the current revision
    (0 when nothing was saved yet); otherwise another tab or user saved first (409).
    """
    video = _editable_video(db, user, video_id)
    ordered = _validate_items(db, video, items)

    stale = ConflictError("These edits were changed somewhere else. Reload to get the latest version.")
    template = (
        db.query(EditTemplate).filter(EditTemplate.video_id == video.id).with_for_update().first()
    )
    if (template.revision if template else 0) != base_revision:
        db.rollback()
        raise stale

    try:
        if template is None:
            template = EditTemplate(video_id=video.id, revision=0)
            db.add(template)
            db.flush()  # a concurrent first save fails here on the unique video_id
        else:
            db.query(EditTemplateItem).filter(EditTemplateItem.template_id == template.id).delete(
                synchronize_session=False
            )
        db.add_all(
            EditTemplateItem(
                template_id=template.id,
                start_time=item.start_time,
                end_time=item.end_time,
                sound_type=item.sound_type,
                audio_clip_id=item.audio_clip_id,
                clip_offset=item.clip_offset,
                volume=item.volume,
                beep_frequency_hz=item.beep_frequency_hz,
                segment_id=item.segment_id,
            )
            for item in ordered
        )
        template.revision += 1
        db.commit()
    except IntegrityError:
        db.rollback()
        raise stale

    db.refresh(template)
    return TemplateView(video.id, template.revision, True, list(template.items))
