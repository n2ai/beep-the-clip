"""
Daily cleanup, run by the `cleanup` service in docker-compose.

    python -m app.jobs.cleanup                    # scheduler: every day at CLEANUP_TIME in CLEANUP_TIMEZONE
    python -m app.jobs.cleanup --once             # one pass now
    python -m app.jobs.cleanup --once --dry-run   # report what would change, change nothing

One pass:
  1. Jobs 'running' longer than CLEANUP_RUNNING_HOURS -> failed, failure_reason='stuck_running'
  2. Jobs 'queued' longer than CLEANUP_QUEUED_HOURS   -> failed, failure_reason='stuck_queued'
  3. Videos 'pending' older than CLEANUP_PENDING_HOURS -> S3 object deleted, then the row
  4. Sounds 'pending' older than CLEANUP_PENDING_HOURS -> S3 object deleted, then the row
     (a pending sound is never used by an edit: saving an edit requires a 'ready' sound)
  5. Workspaces 'hidden' with no videos, older than CLEANUP_HIDDEN_WORKSPACE_HOURS -> deleted
     (their presets and sounds go with them, ON DELETE CASCADE)

Failed jobs are kept, so the reason stays visible.
"""

import argparse
import logging
import time
from datetime import datetime, timedelta, timezone
from datetime import time as dtime
from zoneinfo import ZoneInfo

from sqlalchemy import exists, func
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.session import SessionLocal
from app.integrations import storage
from app.models import AnalysisJob, AudioClip, Video, Workspace

logger = logging.getLogger("cleanup")

# A stuck job also fails its video, but only while the video is still in the pipeline.
_VIDEO_IN_PIPELINE = ("uploaded", "processing")


def _fail_stuck_jobs(
    db: Session, job_status: str, hours: float, reason: str, now: datetime, dry_run: bool
) -> int:
    cutoff = now - timedelta(hours=hours)
    jobs = (
        db.query(AnalysisJob)
        .filter(
            AnalysisJob.status == job_status,
            func.coalesce(AnalysisJob.started_at, AnalysisJob.created_at) < cutoff,
        )
        # Skip rows the internal status endpoint is updating right now.
        .with_for_update(skip_locked=True)
        .all()
    )
    if not dry_run:
        for job in jobs:
            job.status = "failed"
            job.failure_reason = reason
            job.error_message = f"Marked failed by cleanup: still '{job_status}' after {hours:g} hours."
            job.completed_at = now
            if job.video.status in _VIDEO_IN_PIPELINE:
                job.video.status = "failed"
    return len(jobs)


def _delete_stale_pending_videos(db: Session, now: datetime, dry_run: bool) -> int:
    cutoff = now - timedelta(hours=settings.CLEANUP_PENDING_HOURS)
    videos = (
        db.query(Video)
        .filter(Video.status == "pending", Video.created_at < cutoff)
        .with_for_update(skip_locked=True)
        .all()
    )
    if dry_run or not videos:
        return len(videos)

    deleted = 0
    for video in videos:
        # The PUT may have succeeded even though confirm never ran, so remove the object too.
        try:
            storage.delete_object(video.s3_key)
        except storage.StorageError:
            logger.exception("Could not delete S3 object for video %s; keeping its row.", video.id)
            continue
        db.delete(video)
        deleted += 1
    return deleted


def _delete_stale_pending_sounds(db: Session, now: datetime, dry_run: bool) -> int:
    cutoff = now - timedelta(hours=settings.CLEANUP_PENDING_HOURS)
    sounds = (
        db.query(AudioClip)
        .filter(AudioClip.status == "pending", AudioClip.created_at < cutoff)
        .with_for_update(skip_locked=True)
        .all()
    )
    if dry_run or not sounds:
        return len(sounds)

    deleted = 0
    for sound in sounds:
        # The PUT may have succeeded even though confirm never ran, so remove the object too.
        try:
            storage.delete_object(sound.s3_key)
        except storage.StorageError:
            logger.exception("Could not delete S3 object for sound %s; keeping its row.", sound.id)
            continue
        db.delete(sound)
        deleted += 1
    return deleted


def _delete_empty_hidden_workspaces(db: Session, now: datetime, dry_run: bool) -> int:
    cutoff = now - timedelta(hours=settings.CLEANUP_HIDDEN_WORKSPACE_HOURS)
    has_video = exists().where(Video.workspace_id == Workspace.id)
    workspaces = (
        db.query(Workspace)
        .filter(Workspace.status == "hidden", Workspace.created_at < cutoff, ~has_video)
        .with_for_update(skip_locked=True)
        .all()
    )
    if not dry_run:
        for workspace in workspaces:
            db.delete(workspace)
    return len(workspaces)


def run_cleanup(dry_run: bool = False) -> dict[str, int]:
    now = datetime.now(timezone.utc)
    db = SessionLocal()
    try:
        result = {
            "stuck_running": _fail_stuck_jobs(
                db, "running", settings.CLEANUP_RUNNING_HOURS, "stuck_running", now, dry_run
            ),
            "stuck_queued": _fail_stuck_jobs(
                db, "queued", settings.CLEANUP_QUEUED_HOURS, "stuck_queued", now, dry_run
            ),
            "pending_videos_deleted": _delete_stale_pending_videos(db, now, dry_run),
            "pending_sounds_deleted": _delete_stale_pending_sounds(db, now, dry_run),
        }
        # Flush video deletions so workspaces they emptied count as empty below.
        db.flush()
        result["hidden_workspaces_deleted"] = _delete_empty_hidden_workspaces(db, now, dry_run)

        if dry_run:
            db.rollback()
        else:
            db.commit()
        logger.info("Cleanup %s: %s", "dry run (nothing changed)" if dry_run else "done", result)
        return result
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def next_run_after(now: datetime, at: dtime, tz: ZoneInfo) -> datetime:
    """Next wall-clock `at` in `tz` strictly after `now`. Handles daylight saving changes."""
    local_now = now.astimezone(tz)
    candidate = datetime.combine(local_now.date(), at, tzinfo=tz)
    if candidate <= local_now:
        candidate = datetime.combine(local_now.date() + timedelta(days=1), at, tzinfo=tz)
    return candidate


def run_forever() -> None:
    tz = ZoneInfo(settings.CLEANUP_TIMEZONE)
    hour, minute = (int(part) for part in settings.CLEANUP_TIME.split(":"))
    at = dtime(hour=hour, minute=minute)

    while True:
        target = next_run_after(datetime.now(timezone.utc), at, tz)
        logger.info("Next cleanup at %s", target.isoformat())
        # Sleep in short steps so a changed system clock cannot push the run far off.
        while (remaining := (target - datetime.now(timezone.utc)).total_seconds()) > 0:
            time.sleep(min(remaining, 300))
        try:
            run_cleanup()
        except Exception:
            logger.exception("Cleanup failed; will try again at the next scheduled time.")


def main() -> None:
    parser = argparse.ArgumentParser(description="Beep the Clip daily cleanup")
    parser.add_argument("--once", action="store_true", help="run one pass now and exit")
    parser.add_argument("--dry-run", action="store_true", help="with --once: report only, change nothing")
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

    if args.once:
        run_cleanup(dry_run=args.dry_run)
    else:
        run_forever()


if __name__ == "__main__":
    main()
