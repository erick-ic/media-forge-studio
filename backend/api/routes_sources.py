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
PICKER_TIMEOUT = 600


def _media_label(kind: str) -> str:
    return "图片" if kind == "image" else "视频"


@router.post("/sources/inspect")
def inspect_source(payload: InspectRequest, request: Request, kind: str = "video"):
    try:
        root = resolve_folder(payload.path)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    settings = request.app.state.settings
    extensions = settings.supported_extensions_for(kind)
    files = discover_videos(root, extensions)
    total_size = 0
    for file in files:
        try:
            total_size += file.stat().st_size
        except OSError:
            pass
    return {"path": str(root), "file_count": len(files), "total_size": total_size}


@router.post("/uploads")
async def upload_files(request: Request, files: list[UploadFile] = File(...), kind: str = "video"):
    if not files:
        raise HTTPException(status_code=400, detail=f"请选择要上传的{_media_label(kind)}")
    settings = request.app.state.settings
    extensions = settings.supported_extensions_for(kind)
    upload_id = uuid.uuid4().hex
    destination = settings.uploads_dir / upload_id
    destination.mkdir(parents=True, exist_ok=False)
    uploaded = []
    total_size = 0
    for file in files:
        name = Path(file.filename or "file.bin").name
        suffix = Path(name).suffix.lower()
        if suffix not in extensions:
            raise HTTPException(status_code=400, detail=f"不支持的{_media_label(kind)}格式: {name}")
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


def _native_picker_script(extensions: set[str], message: str) -> str:
    # 同一个对话框同时允许选择媒体文件和文件夹；按扩展名过滤文件，并把文件夹类型一并放行
    file_types = ", ".join(f'"{extension.lstrip(".")}"' for extension in sorted(extensions))
    return f"""
use framework "AppKit"
use framework "UniformTypeIdentifiers"
use scripting additions

set theApp to current application's NSApplication's sharedApplication()
theApp's setActivationPolicy:1
theApp's activateIgnoringOtherApps:true

set allowedTypes to current application's NSMutableArray's array()
repeat with extensionName in {{{file_types}}}
    set itemType to (current application's UTType's typeWithFilenameExtension:extensionName)
    if itemType is not missing value then (allowedTypes's addObject:itemType)
end repeat
allowedTypes's addObject:(current application's UTTypeFolder)

set panel to current application's NSOpenPanel's openPanel()
panel's setCanChooseFiles:true
panel's setCanChooseDirectories:true
panel's setAllowsMultipleSelection:true
panel's setCanCreateDirectories:false
panel's setResolvesAliases:true
panel's setMessage:"{message}"
panel's setPrompt:"选择"
panel's setAllowedContentTypes:allowedTypes
panel's setLevel:8
-- 同时加入所有桌面空间（含全屏），确保浏览器全屏时对话框依然可见
panel's setCollectionBehavior:257
if (panel's runModal()) is not 1 then error number -128
set urlList to panel's URLs()
set itemCount to (urlList's |count|()) as integer
set output to ""
repeat with index from 0 to itemCount - 1
    -- 直接按下标取 NSURL，避免转成 AppleScript 文件引用后丢失 path 方法
    set fileURL to (urlList's objectAtIndex:index)
    set output to output & (fileURL's |path|() as text) & linefeed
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


def _folder_videos(folder: Path, extensions: set[str]) -> list[tuple[Path, int]]:
    return [(video, video.stat().st_size) for video in discover_videos(folder, extensions)]


@router.post("/uploads/native")
def upload_native_files(request: Request, upload_id: str | None = None, kind: str = "video"):
    settings = request.app.state.settings
    tracker = request.app.state.upload_tracker
    upload_id = upload_id or uuid.uuid4().hex
    if not re.fullmatch(r"[a-f0-9]{32}", upload_id):
        raise HTTPException(status_code=400, detail="upload_id 格式无效")
    if (settings.uploads_dir / upload_id).exists():
        raise HTTPException(status_code=400, detail="上传批次已存在，请重新选择")
    extensions = settings.supported_extensions_for(kind)
    label = _media_label(kind)
    tracker.begin(upload_id)

    def fail(detail: str, status: int = 400):
        tracker.finish("failed", detail)
        raise HTTPException(status_code=status, detail=detail)

    try:
        completed = subprocess.run(
            ["osascript", "-e", _native_picker_script(extensions, f"选择{label}，或选择包含{label}的文件夹")],
            capture_output=True,
            text=True,
            check=False,
            timeout=PICKER_TIMEOUT,
        )
    except subprocess.TimeoutExpired:
        fail("选择超时，请重新选择")
    except OSError:
        fail("无法打开系统文件选择器", 500)
    if completed.returncode != 0:
        message = completed.stderr.strip()

        if "-128" in message or "User canceled" in message or "用户已取消" in message:
            fail("已取消选择")
        fail(message or "系统文件选择器执行失败", 500)

    raw_paths = [line for line in completed.stdout.splitlines() if line.strip()]
    if not raw_paths:
        fail(f"请选择{label}或包含{label}的文件夹")
    selected = []
    for raw_path in dict.fromkeys(raw_paths):
        try:
            candidate = Path(raw_path).expanduser().resolve(strict=True)
        except FileNotFoundError:
            fail(f"路径不存在: {raw_path}")
        if candidate.is_dir():
            selected.extend(_folder_videos(candidate, extensions))
            continue
        if candidate.suffix.lower() not in extensions:
            fail(f"不支持的{label}格式: {candidate.name}")
        size = candidate.stat().st_size
        if size == 0:
            fail(f"文件为空: {candidate.name}")
        selected.append((candidate, size))
    if not selected:
        fail(f"没有找到受支持的{label}")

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
            uploaded.append({"name": target.name, "size": size, "source_path": str(source)})
            total_size += size
            tracker.update(copied_files=len(uploaded), copied_bytes=copied_bytes)
        write_upload_source_paths(destination, source_paths)
    except OSError as error:
        shutil.rmtree(destination, ignore_errors=True)
        fail(f"复制{label}失败: {error}", 500)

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
