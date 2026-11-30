from fastapi import APIRouter

from app.api.v1 import internal, presets, workspaces, videos

router = APIRouter(prefix="/api/v1")

router.include_router(workspaces.router)
router.include_router(videos.router)
router.include_router(presets.router)
router.include_router(internal.router)
