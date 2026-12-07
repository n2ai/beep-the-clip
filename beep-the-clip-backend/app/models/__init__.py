# Import all models here so Alembic autogenerate can detect them
from app.models.user import User
from app.models.workspace import Workspace
from app.models.video import Video
from app.models.analysis_job import AnalysisJob
from app.models.flagged_segment import FlaggedSegment
from app.models.censor_preset import CensorPreset
from app.models.audio_clip import AudioClip
from app.models.edit_template import EditTemplate, EditTemplateItem
from app.models.render import Render

__all__ = [
    "User",
    "Workspace",
    "Video",
    "AnalysisJob",
    "FlaggedSegment",
    "CensorPreset",
    "AudioClip",
    "EditTemplate",
    "EditTemplateItem",
    "Render",
]
