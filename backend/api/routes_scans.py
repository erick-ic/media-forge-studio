import asyncio
import json
import queue
import subprocess
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, StreamingResponse

from backend.api.schemas import ScanRequest
from backend.core.detectors.image import (
    IMAGE_EXTRACTOR_VERSION,
    IMAGE_FRAME_COUNT,
)
from backend.core.detectors.perceptual import EXTRACTOR_VERSION
from backend.core.sources import get_upload_source_paths, resolve_folder, resolve_upload
from backend.services.batches import clear_cached_batches


router = APIRouter(prefix="/api/scans", tags=["scans"])
TERMINAL_STATES = {"completed", "failed", "interrupted", "cancelled", "canceled"}


def _feature_spec(job: dict) -> tuple[int, str]:
    # 图片按单帧视觉特征存取，视频按配置的抽帧数量存取
    if job.get("kind") == "image":
        return IMAGE_FRAME_COUNT, IMAGE_EXTRACTOR_VERSION
    return job["config"]["frame_count"], EXTRACTOR_VERSION


def _job(request: Request, job_id: str) -> dict:
    job = request.app.state.repository.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="扫描任务不存在")
    return job


def _pipeline_for(request: Request, kind: str):
    if kind == "image":
        return request.app.state.image_pipeline
    return request.app.state.pipeline


@router.post("")
def create_scan(payload: ScanRequest, request: Request):
    source = payload.source.model_dump(exclude_none=True)
    kind = payload.config.kind
    try:
        if source["type"] == "folder":
            resolve_folder(source["path"])
        else:
            resolve_upload(request.app.state.settings, source["upload_id"])
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    repository = request.app.state.repository
    job_id = repository.create_job(source, payload.config.model_dump(), kind)
    request.app.state.scan_executor.submit(_pipeline_for(request, kind).run, job_id)
    return {"job_id": job_id}


@router.post("/{job_id}/stop")
def stop_scan(job_id: str, request: Request):
    job = _job(request, job_id)
    if job["status"] in TERMINAL_STATES:
        raise HTTPException(status_code=409, detail="扫描任务已结束，无法停止")
    finished = _pipeline_for(request, job.get("kind", "video")).request_stop(job_id)
    finished.wait()
    clear_cached_batches(request.app.state.settings, request.app.state.repository)
    return {"status": "stopped", "cache_cleared": True}


@router.get("/{job_id}")
def get_scan(job_id: str, request: Request):
    return {"job": _job(request, job_id)}


def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.get("/{job_id}/events")
async def scan_events(job_id: str, request: Request):
    job = _job(request, job_id)
    bus = request.app.state.events
    subscriber = bus.subscribe(job_id)

    async def stream():
        try:
            yield "retry: 2000\n\n"
            yield _sse("job", job)
            if job["status"] in TERMINAL_STATES:
                yield _sse("complete", {"job_id": job_id})
                return
            idle_seconds = 0.0
            while True:
                if await request.is_disconnected():
                    break
                try:
                    event = subscriber.get_nowait()
                    idle_seconds = 0.0
                except queue.Empty:
                    await asyncio.sleep(0.2)
                    idle_seconds += 0.2
                    if idle_seconds >= 15:
                        yield ": heartbeat\n\n"
                        idle_seconds = 0.0
                    continue
                yield _sse(event.name, event.data)
                if event.name == "complete":
                    break
        finally:
            bus.unsubscribe(job_id, subscriber)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/{job_id}/groups")
def scan_groups(job_id: str, request: Request):
    job = _job(request, job_id)
    repository = request.app.state.repository
    frame_count, extractor_version = _feature_spec(job)
    source_paths = {}
    if job["source"]["type"] == "upload":
        source_paths = get_upload_source_paths(
            request.app.state.settings, job["source"]["upload_id"]
        )
    groups = repository.get_groups(job_id)
    for group in groups:
        group["member_count"] = len(group["members"])
        for member in group["members"]:
            member["source_path"] = (
                source_paths.get(member["name"])
                if job["source"]["type"] == "upload"
                else member["canonical_path"]
            )
            feature = repository.get_features(
                member["feature_file_id"], frame_count, extractor_version
            ) if member["feature_file_id"] else None
            available_frames = len(json.loads(feature["sample_positions_json"])) if feature else 0
            member["thumbnails"] = [
                f"/api/scans/{job_id}/files/{member['file_id']}/frames/{index}"
                for index in range(available_frames)
            ]
    return {"groups": groups}


@router.get("/{job_id}/files/{file_id}/frames/{index}")
def scan_frame(job_id: str, file_id: str, index: int, request: Request):
    job = _job(request, job_id)
    repository = request.app.state.repository
    job_file = repository.db.fetchone(
        "SELECT feature_file_id FROM scan_job_files WHERE job_id = ? AND file_id = ?",
        (job_id, file_id),
    )
    if not job_file or not job_file["feature_file_id"] or index < 0:
        raise HTTPException(status_code=404, detail="缩略图不存在")
    frame_count, extractor_version = _feature_spec(job)
    feature = repository.get_features(
        job_file["feature_file_id"], frame_count, extractor_version
    )
    if not feature:
        raise HTTPException(status_code=404, detail="缩略图不存在")
    path = (Path(feature["thumbnail_dir"]) / f"{index:02d}.jpg").resolve()
    root = request.app.state.settings.thumbnails_dir.resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise HTTPException(status_code=404, detail="缩略图不存在")
    return FileResponse(path, media_type="image/jpeg")


@router.post("/{job_id}/files/{file_id}/open")
def open_scanned_file(job_id: str, file_id: str, request: Request, action: str = "open"):
    if action not in {"open", "source"}:
        raise HTTPException(status_code=400, detail="仅支持 open 或 source 操作")
    job = _job(request, job_id)
    row = request.app.state.repository.db.fetchone(
        """SELECT m.canonical_path FROM scan_job_files j
        JOIN media_files m ON m.id = j.file_id
        WHERE j.job_id = ? AND j.file_id = ?""",
        (job_id, file_id),
    )
    if not row:
        raise HTTPException(status_code=404, detail="文件不属于当前扫描结果")
    path = Path(row["canonical_path"])
    if action == "source" and job["source"]["type"] == "upload":
        source_paths = get_upload_source_paths(
            request.app.state.settings, job["source"]["upload_id"]
        )
        original = source_paths.get(path.name)
        if not original:
            raise HTTPException(status_code=404, detail="未记录原始文件路径")
        path = Path(original)
    if not path.is_file():
        detail = "原始文件已不存在或已移动" if action == "source" else "文件已不存在，可能已被清理"
        raise HTTPException(status_code=404, detail=detail)
    command = ["open", "-R", str(path)] if action == "source" else ["open", str(path)]
    try:
        subprocess.Popen(command)
    except OSError as error:
        raise HTTPException(status_code=500, detail=f"无法打开文件: {error}") from error
    return {"status": "opened", "action": action, "path": str(path)}
