from fastapi import APIRouter

from app.api.v1 import edits, internal, presets, sounds, videos, workspaces

router = APIRouter(prefix="/api/v1")

router.include_router(workspaces.router)
router.include_router(videos.router)
router.include_router(presets.router)
router.include_router(sounds.router)
router.include_router(edits.router)
router.include_router(internal.router)
