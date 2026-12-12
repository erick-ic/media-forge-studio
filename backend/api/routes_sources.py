import asyncio
import json
import os
import queue
import re
import shutil
import subprocess
import uuid
from pathlib import Path

from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from fastapi.responses import StreamingResponse

from backend.api.schemas import InspectRequest
from backend.core.sources import (
    discover_videos,
    resolve_folder,
    write_upload_source_paths,
)
from backend.services.batches import clear_cached_batches
from backend.services.uploads import TERMINAL_STATES


router = APIRouter(prefix="/api", tags=["sources"])
CHUNK_SIZE = 4 * 1024 * 1024
PROGRESS_STEP = 16 * 1024 * 1024


@router.post("/sources/inspect")
def inspect_source(payload: InspectRequest, request: Request):
    try:
        root = resolve_folder(payload.path)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    settings = request.app.state.settings
    videos = discover_videos(root, settings.supported_extensions)
    total_size = 0
    for video in videos:
        try:
            total_size += video.stat().st_size
        except OSError:
            pass
    return {"path": str(root), "file_count": len(videos), "total_size": total_size}


@router.post("/uploads")
async def upload_files(request: Request, files: list[UploadFile] = File(...)):
    if not files:
        raise HTTPException(status_code=400, detail="请选择要上传的视频")
    settings = request.app.state.settings
    upload_id = uuid.uuid4().hex
    destination = settings.uploads_dir / upload_id
    destination.mkdir(parents=True, exist_ok=False)
    uploaded = []
    total_size = 0
    for file in files:
        name = Path(file.filename or "video.mp4").name
        suffix = Path(name).suffix.lower()
        if suffix not in settings.supported_extensions:
            raise HTTPException(status_code=400, detail=f"不支持的视频格式: {name}")
        target = destination / name
        if target.exists():
            target = destination / f"{Path(name).stem}-{uuid.uuid4().hex[:8]}{suffix}"
        size = 0
        with target.open("wb") as output:
            while chunk := await file.read(1024 * 1024):
                output.write(chunk)
                size += len(chunk)
        await file.close()
        if size == 0:
            target.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail=f"文件为空: {name}")
        uploaded.append({"name": name, "size": size, "source_path": None})
        total_size += size
    clear_cached_batches(settings, request.app.state.repository, upload_id)
    return {
        "upload_id": upload_id,
        "file_count": len(uploaded),
        "total_size": total_size,
        "files": uploaded,
    }


def _native_picker_script(extensions: set[str]) -> str:
    # 文件类型限定为影片与全部受支持的扩展名，使选择器里只能挑选视频
    file_types = ["public.movie"] + sorted(extension.lstrip(".") for extension in extensions)
    type_list = ", ".join(f'"{value}"' for value in file_types)
    return f"""
set selectedFiles to choose file with prompt "选择要查重的视频" multiple selections allowed true of type {{{type_list}}}
set output to ""
repeat with selectedFile in selectedFiles
    set output to output & (POSIX path of selectedFile) & linefeed
end repeat
return output
"""


def _copy_with_progress(source: Path, target: Path, on_chunk) -> None:
    with source.open("rb") as reader, target.open("wb") as writer:
        while chunk := reader.read(CHUNK_SIZE):
            writer.write(chunk)
            on_chunk(len(chunk))
    # 只同步时间戳：copystat 会连带复制 uchg 等不可变标记，导致检验副本无法删除
    info = source.stat()
    os.utime(target, ns=(info.st_atime_ns, info.st_mtime_ns))


@router.post("/uploads/native")
def upload_native_files(request: Request, upload_id: str | None = None):
    settings = request.app.state.settings
    tracker = request.app.state.upload_tracker
    upload_id = upload_id or uuid.uuid4().hex
    if not re.fullmatch(r"[a-f0-9]{32}", upload_id):
        raise HTTPException(status_code=400, detail="upload_id 格式无效")
    if (settings.uploads_dir / upload_id).exists():
        raise HTTPException(status_code=400, detail="上传批次已存在，请重新选择")
    tracker.begin(upload_id)

    def fail(detail: str, status: int = 400):
        tracker.finish("failed", detail)
        raise HTTPException(status_code=status, detail=detail)

    try:
        completed = subprocess.run(
            ["osascript", "-e", _native_picker_script(settings.supported_extensions)],
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError:
        fail("无法打开系统文件选择器", 500)
    if completed.returncode != 0:
        message = completed.stderr.strip()
        if "-128" in message or "User canceled" in message or "用户已取消" in message:
            fail("已取消选择")
        fail(message or "系统文件选择器执行失败", 500)

    raw_paths = [line for line in completed.stdout.splitlines() if line.strip()]
    if not raw_paths:
        fail("请选择要上传的视频")
    selected = []
    for raw_path in dict.fromkeys(raw_paths):
        try:
            source = Path(raw_path).expanduser().resolve(strict=True)
        except FileNotFoundError:
            fail(f"文件不存在: {raw_path}")
        if not source.is_file():
            fail(f"选择对象不是文件: {source.name}")
        if source.suffix.lower() not in settings.supported_extensions:
            fail(f"不支持的视频格式: {source.name}")
        size = source.stat().st_size
        if size == 0:
            fail(f"文件为空: {source.name}")
        selected.append((source, size))

    destination = settings.uploads_dir / upload_id
    destination.mkdir(parents=True, exist_ok=False)
    tracker.update(
        status="copying",
        total_files=len(selected),
        total_bytes=sum(size for _, size in selected),
    )
    uploaded = []
    source_paths = {}
    total_size = 0
    copied_bytes = 0
    reported_bytes = 0

    def on_chunk(size: int) -> None:
        nonlocal copied_bytes, reported_bytes
        copied_bytes += size
        if copied_bytes - reported_bytes >= PROGRESS_STEP:
            reported_bytes = copied_bytes
            tracker.update(copied_bytes=copied_bytes)

    try:
        for source, size in selected:
            target = destination / source.name
            if target.exists():
                target = destination / f"{source.stem}-{uuid.uuid4().hex[:8]}{source.suffix.lower()}"
            tracker.update(current_file=source.name)
            _copy_with_progress(source, target, on_chunk)
            source_paths[target.name] = str(source)
            uploaded.append({"name": source.name, "size": size, "source_path": str(source)})
            total_size += size
            tracker.update(copied_files=len(uploaded), copied_bytes=copied_bytes)
        write_upload_source_paths(destination, source_paths)
    except OSError as error:
        shutil.rmtree(destination, ignore_errors=True)
        fail(f"复制视频失败: {error}", 500)

    clear_cached_batches(settings, request.app.state.repository, upload_id)
    tracker.finish("completed")
    return {
        "upload_id": upload_id,
        "file_count": len(uploaded),
        "total_size": total_size,
        "files": uploaded,
    }


def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.get("/uploads/{upload_id}/events")
async def upload_events(upload_id: str, request: Request):
    if not re.fullmatch(r"[a-f0-9]{32}", upload_id):
        raise HTTPException(status_code=400, detail="upload_id 格式无效")
    tracker = request.app.state.upload_tracker
    subscriber = tracker.subscribe()

    async def stream():
        try:
            yield "retry: 2000\n\n"
            snapshot = tracker.snapshot()
            if snapshot and snapshot["upload_id"] == upload_id:
                yield _sse("progress", snapshot)
                if snapshot["status"] in TERMINAL_STATES:
                    yield _sse("complete", {
                        "status": snapshot["status"], "error": snapshot["error"],
                    })
                    return
            idle_seconds = 0.0
            while True:
                if await request.is_disconnected():
                    break
                try:
                    name, data = subscriber.get_nowait()
                    idle_seconds = 0.0
                except queue.Empty:
                    await asyncio.sleep(0.1)
                    idle_seconds += 0.1
                    if idle_seconds >= 15:
                        yield ": heartbeat\n\n"
                        idle_seconds = 0.0
                    continue
                yield _sse(name, data)
                if name == "complete":
                    break
        finally:
            tracker.unsubscribe(subscriber)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
