import shutil
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request

from backend.config import MediaKind, ROOT_DIR
from backend.core.converter.environment import probe_disk
from backend.core.hashing import HashCalculator
from backend.services.batches import clear_application_caches
from backend.services.conversion_settings import load_conversion_settings


router = APIRouter(prefix="/api/system", tags=["system"])


@router.get("/health")
def health():
    return {
        "status": "ok",
        "version": "0.1.0",
        "ffmpeg": shutil.which("ffmpeg") is not None,
        "ffprobe": shutil.which("ffprobe") is not None,
        "hash_algorithm": HashCalculator().algorithm,
        "features": {"fast": True, "deep": False, "ollama": shutil.which("ollama") is not None},
    }


@router.get("/info")
def system_info(
    request: Request,
    kind: MediaKind = Query(default="video"),
    mode: Literal["convert", "compress"] = Query(default="convert"),
):
    """转换/压缩模式的环境自检：FFmpeg/Pillow 版本、编码能力、输出目录与磁盘空间。"""
    settings = request.app.state.settings
    conv = load_conversion_settings(settings)
    output_dir = Path(conv["output_dir"]).expanduser()
    image_output_dir = Path(conv["image_output_dir"]).expanduser()
    compress_output_dir = Path(conv["compress_output_dir"]).expanduser()
    compress_image_output_dir = Path(conv["compress_image_output_dir"]).expanduser()
    if mode == "compress":
        active_dir = compress_image_output_dir if kind == "image" else compress_output_dir
    else:
        active_dir = image_output_dir if kind == "image" else output_dir
    disk = probe_disk(active_dir)
    return {
        **request.app.state.ffmpeg_info,
        "output_dir": str(output_dir),
        "image_output_dir": str(image_output_dir),
        "compress_output_dir": str(compress_output_dir),
        "compress_image_output_dir": str(compress_image_output_dir),
        "max_concurrent_hw": conv["max_concurrent_hw"],
        "max_concurrent_sw": conv["max_concurrent_sw"],
        "max_concurrent_image": conv["max_concurrent_image"],
        "disk_free_bytes": disk["disk_free_bytes"],
        "disk_total_bytes": disk["disk_total_bytes"],
    }


@router.post("/cache/cleanup")
def cleanup_application_caches(request: Request):
    if request.url.hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise HTTPException(status_code=403, detail="仅允许从本机页面清理缓存")
    # 主确认头为 X-Media-Forge-Cache-Cleanup；旧头保留为兼容兜底（平滑升级）。
    confirmation = (
        request.headers.get("x-media-forge-cache-cleanup")
        or request.headers.get("x-media-dedup-cache-cleanup")
        or request.headers.get("x-vid-dedup-cache-cleanup")
    )
    if confirmation != "confirm":
        raise HTTPException(status_code=400, detail="缺少缓存清理确认")
    running = request.app.state.database.fetchone(
        "SELECT COUNT(*) AS count FROM scan_jobs WHERE status IN ('queued', 'running')"
    )
    if running and running["count"]:
        raise HTTPException(status_code=409, detail="请先停止扫描，再清理缓存")
    settings = request.app.state.settings
    # 运行中/排队中的转换任务源文件受保护，避免删除正在读取的临时文件；
    # 已结束任务的转换临时副本可安全清理（输出文件在独立的输出目录，不受影响）。
    protected_rows = request.app.state.database.fetchall(
        "SELECT source_path FROM conversion_jobs WHERE status IN ('queued', 'running')"
    )
    protected_paths = {
        str(Path(row["source_path"]).resolve())
        for row in protected_rows if row["source_path"]
    }
    try:
        freed_bytes = clear_application_caches(
            settings, request.app.state.repository, ROOT_DIR, protected_paths
        )
    except OSError as error:
        raise HTTPException(status_code=500, detail=f"缓存清理失败: {error}") from error
    return {"status": "cleared", "freed_bytes": freed_bytes}
