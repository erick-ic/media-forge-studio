import shutil

from fastapi import APIRouter, HTTPException, Request

from backend.config import ROOT_DIR
from backend.core.hashing import HashCalculator
from backend.services.batches import clear_application_caches


router = APIRouter(prefix="/api/system", tags=["system"])


@router.get("/health")
def health():
    return {
        "status": "ok",
        "version": "0.1.0",
        "ffmpeg": shutil.which("ffmpeg") is not None,
        "ffprobe": shutil.which("ffprobe") is not None,
        "hash_algorithm": HashCalculator().algorithm,
        "features": {"fast": True, "deep": False, "ollama": False},
    }


@router.post("/cache/cleanup")
def cleanup_application_caches(request: Request):
    if request.url.hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise HTTPException(status_code=403, detail="仅允许从本机页面清理缓存")
    confirmation = request.headers.get("x-media-dedup-cache-cleanup") or request.headers.get(
        "x-vid-dedup-cache-cleanup"
    )
    if confirmation != "confirm":
        raise HTTPException(status_code=400, detail="缺少缓存清理确认")
    running = request.app.state.database.fetchone(
        "SELECT COUNT(*) AS count FROM scan_jobs WHERE status IN ('queued', 'running')"
    )
    if running and running["count"]:
        raise HTTPException(status_code=409, detail="请先停止扫描，再清理缓存")
    settings = request.app.state.settings
    try:
        freed_bytes = clear_application_caches(
            settings, request.app.state.repository, ROOT_DIR
        )
    except OSError as error:
        raise HTTPException(status_code=500, detail=f"缓存清理失败: {error}") from error
    return {"status": "cleared", "freed_bytes": freed_bytes}
