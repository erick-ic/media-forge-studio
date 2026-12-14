"""智能视频命名模式的 HTTP 路由。

提供：Ollama 状态探测、命名设置、原生本地视频选择器（零拷贝）、
批量分析任务队列、SSE 实时进度、缩略图预览、编辑建议名、批量应用重命名与一键撤销。
"""
from __future__ import annotations

import asyncio
from io import BytesIO
import json
import os
import queue
import shutil
import subprocess
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse, Response, StreamingResponse
from PIL import Image, ImageOps
from pydantic import BaseModel

from backend.api.routes_sources import _native_picker_script
from backend.config import MediaKind
from backend.core.extractors.metadata import probe_video
from backend.core.naming.ollama_client import probe_ollama
from backend.core.naming.queue import event_channel
from backend.core.naming.renamer import apply_rename, undo_rename
from backend.core.naming.sanitizer import sanitize_filename
from backend.core.sources import discover_videos
from backend.db.database import utc_now
from backend.services.naming_settings import load_naming_settings, save_naming_settings

router = APIRouter(prefix="/api/naming", tags=["naming"])
PICKER_TIMEOUT = 600
TERMINAL_ANALYSIS_STATES = {"ready", "applied", "undone", "failed", "cancelled", "interrupted"}


class UpdateNamingSettingsRequest(BaseModel):
    ollama_base_url: str | None = None
    model: str | None = None
    language: str | None = None
    style: str | None = None
    auto_frame_count: bool | None = None
    frame_count: int | None = None
    max_length: int | None = None
    template: str | None = None
    custom_prompt: str | None = None
    max_concurrent_video: int | None = None
    max_concurrent_image: int | None = None
    timeout_seconds: int | None = None


class CreateNamingJobsRequest(BaseModel):
    paths: list[str]
    kind: MediaKind = "video"
    model: str | None = None
    language: str | None = None
    style: str | None = None
    auto_frame_count: bool | None = None
    frame_count: int | None = None
    max_length: int | None = None
    template: str | None = None
    custom_prompt: str | None = None


class UpdateJobFilenameRequest(BaseModel):
    suggested_filename: str


class ApplyRenamesRequest(BaseModel):
    job_ids: list[str]
    overrides: dict[str, str] = {}


class UndoRenamesRequest(BaseModel):
    job_ids: list[str]


class InspectPathsRequest(BaseModel):
    paths: list[str]
    kind: MediaKind = "video"


def _sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _job_or_404(request: Request, job_id: str) -> dict[str, Any]:
    job = request.app.state.naming_repository.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="命名任务不存在")
    return job


def _enrich_job(job: dict[str, Any]) -> dict[str, Any]:
    job_id = job["id"]
    thumb_urls = [
        f"/api/naming/jobs/{job_id}/thumbs/{name}"
        for name in (job.get("thumbnails") or [])
    ]
    active_path = job.get("applied_path") if job.get("status") == "applied" else job.get("source_path")
    file_exists = bool(active_path and os.path.isfile(active_path))
    return {
        **job,
        "thumbnail_urls": thumb_urls,
        "preview_url": f"/api/naming/jobs/{job_id}/preview" if job.get("media_kind") == "image" else None,
        "file_exists": file_exists,
    }


def _collect_video_paths(raw_paths: list[str], extensions: set[str]) -> list[Path]:
    collected: list[Path] = []
    seen: set[str] = set()
    for raw in raw_paths:
        text = str(raw or "").strip()
        if not text:
            continue
        candidate = Path(text).expanduser()
        try:
            resolved = candidate.resolve(strict=True)
        except OSError:
            continue
        if resolved.is_dir():
            for file in discover_videos(resolved, extensions):
                key = str(file)
                if key not in seen:
                    seen.add(key)
                    collected.append(file)
        elif resolved.is_file() and resolved.suffix.lower() in extensions:
            key = str(resolved)
            if key not in seen:
                seen.add(key)
                collected.append(resolved)
    return collected


def _media_label(kind: MediaKind) -> str:
    return "图片" if kind == "image" else "视频"


def _probe_media_summary(path: Path, kind: MediaKind = "video") -> dict[str, Any]:
    size = None
    try:
        size = path.stat().st_size
    except OSError:
        pass
    if kind == "image":
        width = None
        height = None
        fmt = None
        try:
            with Image.open(path) as img:
                transposed = ImageOps.exif_transpose(img)
                width, height = transposed.size
                fmt = img.format
        except Exception:
            pass
        return {
            "path": str(path),
            "name": path.name,
            "size": size,
            "duration": None,
            "width": width,
            "height": height,
            "codec": fmt,
        }
    try:
        meta = probe_video(path)
    except RuntimeError:
        meta = {}
    return {
        "path": str(path),
        "name": path.name,
        "size": size,
        "duration": meta.get("duration"),
        "width": meta.get("width"),
        "height": meta.get("height"),
        "codec": meta.get("codec"),
    }


@router.get("/status")
def naming_status(request: Request):
    """实时探测 Ollama 连接、已安装模型与当前命名设置。"""
    settings = load_naming_settings(request.app.state.settings)
    ollama = probe_ollama(settings["ollama_base_url"])
    return {
        "ollama": ollama,
        "ollama_binary": shutil.which("ollama") is not None,
        "settings": settings,
    }


@router.get("/settings")
def get_naming_settings(request: Request):
    return load_naming_settings(request.app.state.settings)


@router.put("/settings")
def update_naming_settings(payload: UpdateNamingSettingsRequest, request: Request):
    updated = save_naming_settings(
        request.app.state.settings,
        payload.model_dump(exclude_none=True),
    )
    request.app.state.naming_queue.kick()
    return updated


@router.post("/pick")
def pick_local_media(request: Request, kind: MediaKind = Query(default="video")):
    """唤起 macOS 原生选择器选择本地视频/图片或文件夹（零拷贝直连原路径）。"""
    extensions = request.app.state.settings.supported_extensions_for(kind)
    label = _media_label(kind)
    script = _native_picker_script(extensions, f"选择要智能命名的本地{label}文件或文件夹")
    try:
        result = subprocess.run(
            ["osascript", "-e", script],
            capture_output=True,
            text=True,
            timeout=PICKER_TIMEOUT,
            check=False,
        )
    except FileNotFoundError as error:
        raise HTTPException(status_code=501, detail="当前系统不支持原生文件选择器") from error
    except subprocess.TimeoutExpired as error:
        raise HTTPException(status_code=408, detail="文件选择超时") from error

    if result.returncode != 0:
        stderr = (result.stderr or "").strip()
        if "-128" in stderr or "User canceled" in stderr:
            return {"cancelled": True, "files": []}
        raise HTTPException(status_code=500, detail=f"打开选择器失败: {stderr[:200]}")

    raw_paths = [line.strip() for line in result.stdout.splitlines() if line.strip()]
    media_files = _collect_video_paths(raw_paths, extensions)
    return {
        "cancelled": False,
        "files": [_probe_media_summary(path, kind=kind) for path in media_files],
    }


@router.post("/inspect")
def inspect_local_paths(payload: InspectPathsRequest, request: Request):
    """手动输入本地路径（文件或文件夹）时解析其中的视频或图片列表。"""
    kind = payload.kind
    extensions = request.app.state.settings.supported_extensions_for(kind)
    media_files = _collect_video_paths(payload.paths, extensions)
    if not media_files:
        raise HTTPException(
            status_code=400,
            detail=f"未在指定路径下找到支持的{_media_label(kind)}文件",
        )
    return {"files": [_probe_media_summary(path, kind=kind) for path in media_files]}


@router.post("/jobs")
def create_naming_jobs(payload: CreateNamingJobsRequest, request: Request):
    """批量创建智能命名分析任务并入队。"""
    kind = payload.kind
    label = _media_label(kind)
    if not payload.paths:
        raise HTTPException(status_code=400, detail=f"请至少选择一个本地{label}文件")

    cfg = load_naming_settings(request.app.state.settings)
    model = (payload.model or cfg["model"] or "").strip()
    if not model:
        # 自动挑选第一个可用的本地视觉模型
        probe = probe_ollama(cfg["ollama_base_url"])
        vision_models = probe.get("vision_models") or []
        if vision_models:
            model = vision_models[0]["name"]
        elif probe.get("models"):
            model = probe["models"][0]["name"]
        else:
            raise HTTPException(
                status_code=400,
                detail="未检测到可用的 Ollama 视觉模型，请先启动 Ollama 并拉取模型（如 ollama pull qwen2.5vl:7b）",
            )

    extensions = request.app.state.settings.supported_extensions_for(kind)
    media_files = _collect_video_paths(payload.paths, extensions)
    if not media_files:
        raise HTTPException(status_code=400, detail=f"未找到有效的本地{label}文件")

    options = {
        "language": payload.language or cfg["language"],
        "style": payload.style or cfg["style"],
        "auto_frame_count": (
            payload.auto_frame_count
            if payload.auto_frame_count is not None
            else cfg["auto_frame_count"]
        ),
        "frame_count": payload.frame_count or cfg["frame_count"],
        "max_length": payload.max_length or cfg["max_length"],
        "template": payload.template or cfg["template"],
        "custom_prompt": (
            payload.custom_prompt
            if payload.custom_prompt is not None
            else cfg["custom_prompt"]
        ),
        "ollama_base_url": cfg["ollama_base_url"],
        "timeout_seconds": cfg["timeout_seconds"],
    }

    repo = request.app.state.naming_repository
    naming_queue = request.app.state.naming_queue
    created: list[dict[str, Any]] = []
    for path in media_files:
        job_id = repo.create(
            source_path=str(path),
            original_name=path.name,
            model=model,
            options=options,
            media_kind=kind,
        )
        naming_queue.enqueue(job_id)
        job = repo.get(job_id)
        if job:
            created.append(_enrich_job(job))

    return {"jobs": created}


@router.get("/jobs")
def list_naming_jobs(request: Request, kind: MediaKind | None = Query(default=None)):
    jobs = request.app.state.naming_repository.list_jobs(media_kind=kind)
    return {"jobs": [_enrich_job(job) for job in jobs]}


@router.get("/jobs/{job_id}/events")
async def naming_job_events(job_id: str, request: Request):
    job = _job_or_404(request, job_id)
    events = request.app.state.events
    channel = event_channel(job_id)
    subscriber = events.subscribe(channel)

    async def stream():
        try:
            yield _sse("job", _enrich_job(job))
            if job["status"] in TERMINAL_ANALYSIS_STATES:
                return
            while True:
                if await request.is_disconnected():
                    break
                try:
                    event = await asyncio.to_thread(subscriber.get, True, 1.0)
                except queue.Empty:
                    current = request.app.state.naming_repository.get(job_id)
                    if not current or current["status"] in TERMINAL_ANALYSIS_STATES:
                        if current:
                            yield _sse("job", _enrich_job(current))
                        break
                    yield ": keepalive\n\n"
                    continue
                payload = _enrich_job(event.data) if event.name == "job" else event.data
                yield _sse(event.name, payload)
                if event.name == "job" and payload.get("status") in TERMINAL_ANALYSIS_STATES:
                    break
        finally:
            events.unsubscribe(channel, subscriber)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/jobs/{job_id}/thumbs/{filename}")
def get_naming_thumbnail(job_id: str, filename: str, request: Request):
    safe_name = Path(filename).name
    if safe_name != filename or not safe_name.endswith(".jpg"):
        raise HTTPException(status_code=400, detail="无效缩略图文件名")
    root = request.app.state.settings.naming_thumbs_dir.resolve()
    candidate = (root / job_id / safe_name).resolve()
    if not candidate.is_relative_to(root) or not candidate.is_file():
        raise HTTPException(status_code=404, detail="缩略图不存在")
    return FileResponse(candidate, media_type="image/jpeg")


_BROWSER_NATIVE_IMAGE_EXTS = {".jpg", ".jpeg", ".jpe", ".png", ".webp", ".gif", ".avif"}


@router.get("/jobs/{job_id}/preview")
def get_naming_image_preview(job_id: str, request: Request):
    """返回图片命名任务的高清原图预览（非浏览器原生格式如 HEIC/TIFF 自动转 JPEG）。"""
    job = _job_or_404(request, job_id)
    if job.get("media_kind") != "image":
        raise HTTPException(status_code=400, detail="仅图片任务支持原图预览")
    target_str = job.get("applied_path") if job["status"] == "applied" else job.get("source_path")
    if not target_str or not os.path.isfile(target_str):
        raise HTTPException(status_code=404, detail="图片文件在磁盘上不存在")
    target = Path(target_str)
    if target.suffix.lower() in _BROWSER_NATIVE_IMAGE_EXTS:
        return FileResponse(target)
    try:
        with Image.open(target) as raw:
            transposed = ImageOps.exif_transpose(raw)
            rgb = transposed.convert("RGB")
            buf = BytesIO()
            rgb.save(buf, format="JPEG", quality=90, optimize=True)
            return Response(content=buf.getvalue(), media_type="image/jpeg")
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"无法生成图片预览: {error}") from error


@router.patch("/jobs/{job_id}")
def update_job_filename(job_id: str, payload: UpdateJobFilenameRequest, request: Request):
    """允许用户在执行重命名前手动微调建议文件名。"""
    job = _job_or_404(request, job_id)
    if job["status"] == "applied":
        raise HTTPException(status_code=409, detail="该文件已应用重命名，如需修改请先撤销")
    suffix = Path(job["original_name"]).suffix or Path(job["source_path"]).suffix
    try:
        clean_name = sanitize_filename(payload.suggested_filename, fallback_extension=suffix)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    request.app.state.naming_repository.update(job_id, suggested_filename=clean_name)
    updated = request.app.state.naming_repository.get(job_id)
    return {"job": _enrich_job(updated)}


@router.post("/jobs/{job_id}/cancel")
def cancel_naming_job(job_id: str, request: Request):
    _job_or_404(request, job_id)
    request.app.state.naming_queue.cancel(job_id)
    updated = request.app.state.naming_repository.get(job_id)
    return {"job": _enrich_job(updated)}


@router.post("/stop")
def stop_all_naming_jobs(request: Request, kind: MediaKind | None = Query(default=None)):
    """停止所有排队中与分析中的智能命名任务。"""
    stopped_count = request.app.state.naming_queue.cancel_all(media_kind=kind)
    jobs = request.app.state.naming_repository.list_jobs(media_kind=kind)
    return {
        "stopped_count": stopped_count,
        "jobs": [_enrich_job(job) for job in jobs],
    }


@router.post("/jobs/{job_id}/retry")
def retry_naming_job(job_id: str, request: Request):
    job = _job_or_404(request, job_id)
    if job["status"] in ("queued", "running"):
        raise HTTPException(status_code=409, detail="任务正在运行中")
    if job["status"] == "applied":
        raise HTTPException(status_code=409, detail="已应用重命名的任务请先撤销后再重新分析")
    cfg = load_naming_settings(request.app.state.settings)
    model = job.get("model") or cfg["model"]
    request.app.state.naming_repository.update(
        job_id,
        status="queued",
        stage="排队中",
        progress=0.0,
        model=model,
        error=None,
        completed_at=None,
    )
    request.app.state.naming_queue.enqueue(job_id)
    updated = request.app.state.naming_repository.get(job_id)
    return {"job": _enrich_job(updated)}


@router.post("/apply")
def apply_renames(payload: ApplyRenamesRequest, request: Request):
    """批量执行重命名，并写入 rename_operations 审计日志。"""
    if not payload.job_ids:
        raise HTTPException(status_code=400, detail="请选择要应用重命名的任务")
    repo = request.app.state.naming_repository
    results: list[dict[str, Any]] = []
    for job_id in payload.job_ids:
        job = repo.get(job_id)
        if not job:
            results.append({"job_id": job_id, "status": "failed", "error": "任务不存在"})
            continue
        if job["status"] not in ("ready", "undone"):
            results.append({
                "job_id": job_id,
                "status": "skipped",
                "error": f"当前状态（{job['status']}）不可应用重命名",
            })
            continue

        desired = (payload.overrides.get(job_id) or job.get("suggested_filename") or "").strip()
        if not desired:
            results.append({"job_id": job_id, "status": "failed", "error": "缺少建议文件名"})
            continue

        source = Path(job["source_path"])
        try:
            target = apply_rename(source, desired)
        except Exception as error:
            repo.record_operation(job_id, str(source), desired, "failed", str(error))
            results.append({"job_id": job_id, "status": "failed", "error": str(error)})
            continue

        repo.record_operation(job_id, str(source), str(target), "applied")
        repo.update(
            job_id,
            status="applied",
            stage="已重命名",
            suggested_filename=target.name,
            applied_path=str(target),
            applied_at=utc_now(),
            error=None,
        )
        updated = repo.get(job_id)
        results.append({
            "job_id": job_id,
            "status": "applied",
            "source_path": str(source),
            "applied_path": str(target),
            "job": _enrich_job(updated) if updated else None,
        })
    return {"results": results}


@router.post("/undo")
def undo_renames(payload: UndoRenamesRequest, request: Request):
    """批量撤销已应用的重命名，恢复原文件名。"""
    if not payload.job_ids:
        raise HTTPException(status_code=400, detail="请选择要撤销的任务")
    repo = request.app.state.naming_repository
    results: list[dict[str, Any]] = []
    for job_id in payload.job_ids:
        job = repo.get(job_id)
        if not job:
            results.append({"job_id": job_id, "status": "failed", "error": "任务不存在"})
            continue
        if job["status"] != "applied" or not job.get("applied_path"):
            results.append({
                "job_id": job_id,
                "status": "skipped",
                "error": "该任务尚未应用重命名，无需撤销",
            })
            continue

        original = Path(job["source_path"])
        applied = Path(job["applied_path"])
        try:
            restored = undo_rename(original, applied)
        except Exception as error:
            results.append({"job_id": job_id, "status": "failed", "error": str(error)})
            continue

        repo.mark_latest_operation_undone(job_id)
        repo.update(
            job_id,
            status="undone",
            stage="已撤销",
            applied_path=None,
            error=None,
        )
        updated = repo.get(job_id)
        results.append({
            "job_id": job_id,
            "status": "undone",
            "restored_path": str(restored),
            "job": _enrich_job(updated) if updated else None,
        })
    return {"results": results}


@router.post("/jobs/{job_id}/reveal")
def reveal_job_file(job_id: str, request: Request):
    """在 macOS Finder 中定位该视频当前所在路径。"""
    job = _job_or_404(request, job_id)
    target = job.get("applied_path") if job["status"] == "applied" else job.get("source_path")
    if not target or not os.path.isfile(target):
        raise HTTPException(status_code=404, detail="视频文件在磁盘上不存在")
    try:
        subprocess.run(["open", "-R", target], check=False, timeout=10)
    except OSError as error:
        raise HTTPException(status_code=500, detail=f"无法打开 Finder: {error}") from error
    return {"status": "ok", "path": target}


@router.delete("/jobs/{job_id}")
def delete_naming_job(job_id: str, request: Request):
    job = _job_or_404(request, job_id)
    if job["status"] in ("queued", "running"):
        raise HTTPException(status_code=409, detail="请先取消运行中的任务再删除")
    request.app.state.naming_repository.delete(job_id)
    thumb_dir = request.app.state.settings.naming_thumbs_dir / job_id
    shutil.rmtree(thumb_dir, ignore_errors=True)
    return {"status": "deleted", "job_id": job_id}


@router.delete("/jobs")
def clear_finished_naming_jobs(request: Request, kind: MediaKind | None = Query(default=None)):
    deleted_ids = request.app.state.naming_repository.delete_finished(media_kind=kind)
    thumbs_root = request.app.state.settings.naming_thumbs_dir
    for job_id in deleted_ids:
        shutil.rmtree(thumbs_root / job_id, ignore_errors=True)
    return {"status": "cleared", "deleted_count": len(deleted_ids)}
