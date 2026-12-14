"""视频转换模式的 HTTP 路由。

复用项目已有的：osascript 原生选择器、SSE StreamingResponse、`open -R` reveal、
流式分块上传。转换任务通过 ConversionQueue 调度，进度经 EventBus 推送。
"""
from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor, as_completed
import io
import json
import os
import queue
import subprocess
import uuid
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, Response, StreamingResponse
from PIL import Image, ImageOps
from pydantic import BaseModel

from backend.api.routes_sources import _native_picker_script
from backend.config import MediaKind
from backend.core.converter import image_runner, outputs, presets, probe, remux
from backend.core.sources import discover_videos
from backend.services.conversion_settings import (
    load_conversion_settings,
    save_conversion_settings,
)

router = APIRouter(prefix="/api/conversions", tags=["conversions"])
CHUNK_SIZE = 1024 * 1024
PICKER_TIMEOUT = 600
TERMINAL_STATES = {"completed", "failed", "cancelled", "interrupted"}


class CreateConversionsRequest(BaseModel):
    paths: list[str]
    preset_id: str
    options: dict[str, Any] = {}


class UpdateSettingsRequest(BaseModel):
    output_dir: str | None = None
    image_output_dir: str | None = None
    compress_output_dir: str | None = None
    compress_image_output_dir: str | None = None
    max_concurrent_hw: int | None = None
    max_concurrent_sw: int | None = None
    max_concurrent_image: int | None = None


def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _extensions_for(request: Request, kind: MediaKind) -> set[str]:
    return request.app.state.settings.supported_extensions_for(kind)


def _media_label(kind: MediaKind) -> str:
    return "图片" if kind == "image" else "视频"


def _folder_picker_script(message: str) -> str:
    """仅允许选择单个文件夹的原生选择器脚本。"""
    return f"""
use framework "AppKit"
use scripting additions

set theApp to current application's NSApplication's sharedApplication()
theApp's setActivationPolicy:1
theApp's activateIgnoringOtherApps:true

set panel to current application's NSOpenPanel's openPanel()
panel's setCanChooseFiles:false
panel's setCanChooseDirectories:true
panel's setAllowsMultipleSelection:false
panel's setCanCreateDirectories:true
panel's setResolvesAliases:true
panel's setMessage:"{message}"
panel's setPrompt:"选择"
panel's setLevel:8
-- 同时加入所有桌面空间（含全屏），确保浏览器全屏时对话框依然可见
panel's setCollectionBehavior:257
if (panel's runModal()) is not 1 then error number -128
set urlList to panel's URLs()
set fileURL to (urlList's objectAtIndex:0)
return (fileURL's |path|() as text)
"""


def _probe_entry(path: Path, kind: MediaKind = "video") -> dict[str, Any] | None:
    """探测单个文件并构造前端卡片所需的摘要；探测失败返回 None。"""
    if kind == "image":
        try:
            return image_runner.probe_image_for_conversion(path)
        except (RuntimeError, OSError):
            return None
    try:
        metadata = probe.probe_media(str(path))
    except (RuntimeError, OSError):
        return None
    return {
        "path": str(path),
        "name": path.name,
        "size": metadata.get("size") or (path.stat().st_size if path.is_file() else None),
        "duration": metadata.get("duration"),
        "container": metadata.get("container"),
        "video": metadata.get("video"),
        "audio": metadata.get("audio"),
        "remux_eligible": remux.can_remux(metadata, "remux", {}),
    }


def _preset_available(preset: presets.Preset, ffmpeg_info: dict[str, Any]) -> bool:
    if preset.media_kind == "image":
        if preset.image_format == "KEEP":
            return True
        caps = ffmpeg_info.get("image_capabilities") or {}
        fmt = (preset.image_format or "").lower()
        key = "heic" if fmt == "heif" else fmt
        return bool(caps.get(key, True))
    hw_encoders = set(ffmpeg_info.get("hardware_encoders") or [])
    has_ffmpeg = bool(ffmpeg_info.get("ffmpeg_version"))
    if preset.encoder_kind == "hw":
        return has_ffmpeg and bool(preset.video_encoder in hw_encoders)
    return has_ffmpeg


def _enrich_job(job: dict[str, Any]) -> dict[str, Any]:
    """实时检测任务源文件与输出文件是否仍在磁盘上，供前端展示状态与前后对比。"""
    source = job.get("source_path")
    output = job.get("output_path")
    source_exists = os.path.isfile(source) if source else False
    if job.get("status") == "completed" and output:
        return {**job, "source_exists": source_exists, "output_exists": os.path.isfile(output)}
    return {**job, "source_exists": source_exists, "output_exists": None}


def _job_or_404(request: Request, job_id: str) -> dict[str, Any]:
    job = request.app.state.conversion_repository.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="转换任务不存在")
    return job


@router.get("/presets")
def list_presets(
    request: Request,
    kind: MediaKind | None = Query(default=None),
    mode: Literal["convert", "compress"] = Query(default="convert"),
):
    """返回预设清单，并标记预设在本机是否可用。可按 kind=video|image 与 mode=convert|compress 过滤。"""
    ffmpeg_info = request.app.state.ffmpeg_info
    result = []
    for preset in presets.PRESETS.values():
        if preset.task_mode != mode:
            continue
        if kind is not None and preset.media_kind != kind:
            continue
        result.append({
            "id": preset.id,
            "label": preset.label,
            "description": preset.description,
            "extension": preset.extension,
            "encoder_kind": preset.encoder_kind,
            "media_kind": preset.media_kind,
            "task_mode": preset.task_mode,
            "default_audio": preset.default_audio,
            "supports_quality": preset.supports_quality,
            "supports_lossless": preset.supports_lossless,
            "supports_alpha": preset.supports_alpha,
            "available": _preset_available(preset, ffmpeg_info),
        })
    return {"presets": result}


@router.get("/settings")
def get_settings(request: Request):
    return load_conversion_settings(request.app.state.settings)


@router.put("/settings")
def update_settings(payload: UpdateSettingsRequest, request: Request):
    updated = save_conversion_settings(
        request.app.state.settings, payload.model_dump(exclude_none=True)
    )
    return updated


@router.get("/imports/{import_id}/events")
async def import_events(import_id: str, request: Request):
    """推送转换模式导入（原生选择解析 / 上传解析）的实时进度。"""
    channel = f"conv-import:{import_id}"
    bus = request.app.state.events
    subscriber = bus.subscribe(channel)

    async def stream():
        try:
            yield "retry: 2000\n\n"
            idle_seconds = 0.0
            while True:
                if await request.is_disconnected():
                    break
                try:
                    event = subscriber.get_nowait()
                    idle_seconds = 0.0
                except queue.Empty:
                    await asyncio.sleep(0.15)
                    idle_seconds += 0.15
                    if idle_seconds >= 15:
                        yield ": heartbeat\n\n"
                        idle_seconds = 0.0
                    continue
                yield _sse(event.name, event.data)
                if event.name == "complete":
                    break
        finally:
            bus.unsubscribe(channel, subscriber)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/import-native")
def import_native(
    request: Request,
    kind: MediaKind = Query(default="video"),
    import_id: str | None = Query(default=None),
):
    """唤起原生选择器，返回所选媒体文件的真实路径与探测结果（不拷贝到缓存）。"""
    extensions = _extensions_for(request, kind)
    label = _media_label(kind)
    bus = request.app.state.events
    channel = f"conv-import:{import_id}" if import_id else None

    def emit(stage: str, processed: int, total: int, current_file: str | None = None) -> None:
        if not channel:
            return
        percent = round((processed / total) * 100) if total > 0 else 0
        bus.publish(channel, "progress", {
            "stage": stage,
            "processed": processed,
            "total": total,
            "percent": min(100, max(0, percent)),
            "current_file": current_file,
        })

    try:
        emit("selecting", 0, 0)
        try:
            completed = subprocess.run(
                ["osascript", "-e", _native_picker_script(extensions, f"选择{label}，或选择包含{label}的文件夹")],
                capture_output=True,
                text=True,
                check=False,
                timeout=PICKER_TIMEOUT,
            )
        except subprocess.TimeoutExpired:
            raise HTTPException(status_code=400, detail="选择超时，请重新选择")
        except OSError as error:
            raise HTTPException(status_code=500, detail="无法打开系统文件选择器") from error
        if completed.returncode != 0:
            message = completed.stderr.strip()
            if "-128" in message or "User canceled" in message or "用户已取消" in message:
                raise HTTPException(status_code=400, detail="已取消选择")
            raise HTTPException(status_code=500, detail=message or "系统文件选择器执行失败")

        raw_paths = [line for line in completed.stdout.splitlines() if line.strip()]
        if not raw_paths:
            raise HTTPException(status_code=400, detail=f"请选择{label}或包含{label}的文件夹")

        selected: list[Path] = []
        for raw_path in dict.fromkeys(raw_paths):
            try:
                candidate = Path(raw_path).expanduser().resolve(strict=True)
            except FileNotFoundError:
                raise HTTPException(status_code=400, detail=f"路径不存在: {raw_path}")
            if candidate.is_dir():
                selected.extend(discover_videos(candidate, extensions))
            elif candidate.suffix.lower() in extensions and candidate.stat().st_size > 0:
                selected.append(candidate)
        if not selected:
            raise HTTPException(status_code=400, detail=f"没有找到受支持的{label}")

        total = len(selected)
        emit("probing", 0, total, selected[0].name)
        entries_by_index: dict[int, dict[str, Any]] = {}
        processed = 0
        workers = min(8 if kind == "image" else 6, total)
        if workers <= 1:
            for index, path in enumerate(selected):
                entry = _probe_entry(path, kind)
                if entry is not None:
                    entries_by_index[index] = entry
                processed += 1
                emit("probing", processed, total, path.name)
        else:
            with ThreadPoolExecutor(max_workers=workers) as executor:
                future_map = {
                    executor.submit(_probe_entry, path, kind): (index, path)
                    for index, path in enumerate(selected)
                }
                for future in as_completed(future_map):
                    index, path = future_map[future]
                    try:
                        entry = future.result()
                    except Exception:
                        entry = None
                    if entry is not None:
                        entries_by_index[index] = entry
                    processed += 1
                    emit("probing", processed, total, path.name)
        entries = [entries_by_index[idx] for idx in sorted(entries_by_index)]
        if not entries:
            raise HTTPException(status_code=400, detail=f"无法读取所选{label}的元信息")
        return {"files": entries}
    finally:
        if channel:
            bus.publish(channel, "complete", {"import_id": import_id})


@router.post("/select-output-dir")
def select_output_dir():
    """唤起原生文件夹选择器，返回用户选定的输出目录（仅选择，不保存）。"""
    try:
        completed = subprocess.run(
            ["osascript", "-e", _folder_picker_script("选择转换结果的输出目录")],
            capture_output=True,
            text=True,
            check=False,
            timeout=PICKER_TIMEOUT,
        )
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=400, detail="选择超时，请重新选择")
    except OSError as error:
        raise HTTPException(status_code=500, detail="无法打开系统文件夹选择器") from error
    if completed.returncode != 0:
        message = completed.stderr.strip()
        if "-128" in message or "User canceled" in message or "用户已取消" in message:
            raise HTTPException(status_code=400, detail="已取消选择")
        raise HTTPException(status_code=500, detail=message or "系统文件夹选择器执行失败")

    raw_path = (completed.stdout or "").strip()
    if not raw_path:
        raise HTTPException(status_code=400, detail="未选择目录")
    directory = Path(raw_path).expanduser()
    if not directory.is_dir():
        raise HTTPException(status_code=400, detail=f"目录不存在: {raw_path}")
    return {"path": str(directory)}


@router.post("/upload")
async def upload_for_conversion(
    request: Request,
    files: list[UploadFile] = File(...),
    kind: MediaKind = Query(default="video"),
):
    """浏览器拖拽上传：流式写入 conversion_tmp（不进入查重上传批次），返回探测结果。"""
    label = _media_label(kind)
    if not files:
        raise HTTPException(status_code=400, detail=f"请选择要转换的{label}")
    extensions = _extensions_for(request, kind)
    tmp_dir = request.app.state.settings.conversion_tmp_dir
    tmp_dir.mkdir(parents=True, exist_ok=True)
    entries = []
    for file in files:
        name = Path(file.filename or "file.bin").name
        suffix = Path(name).suffix.lower()
        if suffix not in extensions:
            await file.close()
            raise HTTPException(status_code=400, detail=f"不支持的{label}格式: {name}")
        target = tmp_dir / f"{uuid.uuid4().hex}{suffix}"
        size = 0
        with target.open("wb") as output:
            while chunk := await file.read(CHUNK_SIZE):
                output.write(chunk)
                size += len(chunk)
        await file.close()
        if size == 0:
            target.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail=f"文件为空: {name}")
        entry = _probe_entry(target, kind)
        if entry is None:
            target.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail=f"无法读取{label}元信息: {name}")
        entry["name"] = name  # 保留用户看到的原始文件名
        entries.append(entry)
    return {"files": entries}


@router.post("/probe")
def probe_path(payload: dict[str, Any], request: Request):
    """按需探测单个路径（用于粘贴路径或重新探测）。"""
    raw = payload.get("path")
    kind: MediaKind = "image" if payload.get("kind") == "image" else "video"
    label = _media_label(kind)
    if not raw:
        raise HTTPException(status_code=400, detail="缺少 path")
    try:
        path = Path(raw).expanduser().resolve(strict=True)
    except FileNotFoundError:
        raise HTTPException(status_code=400, detail="路径不存在")
    if path.suffix.lower() not in _extensions_for(request, kind):
        raise HTTPException(status_code=400, detail=f"不支持的{label}格式")
    entry = _probe_entry(path, kind)
    if entry is None:
        raise HTTPException(status_code=400, detail=f"无法读取{label}元信息")
    return entry


@router.post("")
def create_conversions(payload: CreateConversionsRequest, request: Request):
    """批量创建转换任务（多路径套用同一预设与选项）并入队。"""
    try:
        preset = presets.get_preset(payload.preset_id)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    media_kind: MediaKind = "image" if preset.media_kind == "image" else "video"
    label = _media_label(media_kind)
    if not payload.paths:
        raise HTTPException(status_code=400, detail=f"请至少选择一个{label}")
    if not _preset_available(preset, request.app.state.ffmpeg_info):
        raise HTTPException(status_code=400, detail=f"当前环境不支持预设「{preset.label}」")
    settings = request.app.state.settings
    conv_settings = load_conversion_settings(settings)
    is_compress = preset.task_mode == "compress"
    if is_compress:
        output_dir_key = "compress_image_output_dir" if media_kind == "image" else "compress_output_dir"
    else:
        output_dir_key = "image_output_dir" if media_kind == "image" else "output_dir"
    output_dir = Path(conv_settings[output_dir_key]).expanduser()
    output_suffix = "_compressed" if is_compress else "_converted"
    repo = request.app.state.conversion_repository
    queue = request.app.state.conversion_queue
    extensions = _extensions_for(request, media_kind)

    created = []
    errors = []
    for raw_path in payload.paths:
        try:
            source = Path(raw_path).expanduser().resolve(strict=True)
        except FileNotFoundError:
            errors.append({"path": raw_path, "error": "路径不存在"})
            continue
        if source.suffix.lower() not in extensions:
            errors.append({"path": raw_path, "error": f"不支持的{label}格式"})
            continue

        options = dict(payload.options)
        source_size: int | None = None
        duration_sec: float | None = None

        if media_kind == "image":
            try:
                img_meta = image_runner.probe_image_for_conversion(source)
            except RuntimeError as error:
                errors.append({"path": raw_path, "error": str(error)})
                continue
            source_size = img_meta.get("size")
        else:
            try:
                metadata = probe.probe_media(str(source))
            except RuntimeError as error:
                errors.append({"path": raw_path, "error": str(error)})
                continue
            # 无损换壳只复制编码流，源编码若不在 macOS 可解码范围内会得到打不开的文件
            if preset.encoder_kind == "remux" and not remux.can_remux(metadata, preset.id, payload.options):
                errors.append({"path": raw_path, "error": "该文件编码无法无损换壳为 MP4，请改用 H.264 预设"})
                continue
            # MP4/MOV 只有 AAC/ALAC 音轨能被系统播放器可靠解码；
            # 直接复制 MP3/AC3 等会得到「有画面没声音」的文件，这里兜底改为转 AAC
            if preset.extension in {".mp4", ".mov"} and options.get("audio") == "copy":
                has_incompatible_audio = any(
                    (stream.get("codec") or "aac") not in {"aac", "alac"}
                    for stream in (metadata.get("audio") or [])
                )
                if has_incompatible_audio:
                    options["audio"] = "aac"
            # 记录源视频码率，供编码器对齐目标码率，避免低码率源转换后体积膨胀
            source_bitrate = (metadata.get("video") or {}).get("bitrate")
            if source_bitrate:
                options["source_video_bitrate"] = int(source_bitrate)
            source_size = metadata.get("size")
            duration_sec = metadata.get("duration")
            if is_compress and duration_sec:
                options["duration_sec"] = float(duration_sec)

        target_ext = (
            image_runner.resolve_keep_image_extension(source)
            if media_kind == "image" and preset.image_format == "KEEP"
            else preset.extension
        )
        output = outputs.resolve_output_path(source, output_dir, target_ext, suffix=output_suffix)
        job_id = repo.create(
            str(source),
            preset.id,
            options,
            media_kind=media_kind,
            output_path=str(output),
            source_size=source_size,
            duration_sec=duration_sec,
        )
        queue.enqueue(job_id)
        created.append(repo.get(job_id))
    return {"jobs": created, "errors": errors}


def _job_task_mode(job: dict[str, Any]) -> str:
    preset = presets.PRESETS.get(job.get("preset_id") or "")
    return preset.task_mode if preset else "convert"


@router.get("")
def list_conversions(
    request: Request,
    kind: MediaKind | None = Query(default=None),
    mode: Literal["convert", "compress"] | None = Query(default=None),
):
    jobs = request.app.state.conversion_repository.list(media_kind=kind)
    if mode is not None:
        jobs = [job for job in jobs if _job_task_mode(job) == mode]
    return {"jobs": [_enrich_job(job) for job in jobs]}


@router.get("/{job_id}")
def get_conversion(job_id: str, request: Request):
    return _enrich_job(_job_or_404(request, job_id))


@router.post("/{job_id}/cancel")
def cancel_conversion(job_id: str, request: Request):
    found = request.app.state.conversion_queue.cancel(job_id)
    if not found:
        _job_or_404(request, job_id)  # 若任务存在但不在队列（已结束），返回 404 语义
        raise HTTPException(status_code=409, detail="任务已结束，无法取消")
    return {"status": "cancelled", "job_id": job_id}


@router.delete("/{job_id}")
def delete_conversion(job_id: str, request: Request, delete_output: bool = False):
    job = _job_or_404(request, job_id)
    repo = request.app.state.conversion_repository
    if job["status"] in {"queued", "running"}:
        request.app.state.conversion_queue.cancel(job_id)
    if delete_output:
        output = job.get("output_path")
        if output:
            try:
                if os.path.isfile(output):
                    os.remove(output)
            except OSError:
                pass
        # 拖拽上传的临时源文件随任务一并清理
        source = job.get("source_path")
        tmp_dir = request.app.state.settings.conversion_tmp_dir
        if source and Path(source).resolve().is_relative_to(tmp_dir.resolve()):
            try:
                if os.path.isfile(source):
                    os.remove(source)
            except OSError:
                pass
    repo.delete(job_id)
    return {"deleted": job_id}


@router.post("/{job_id}/reveal")
def reveal_conversion(job_id: str, request: Request):
    job = _job_or_404(request, job_id)
    output = job.get("output_path")
    if not output or not Path(output).is_file():
        raise HTTPException(status_code=404, detail="输出文件不存在或已被移除")
    try:
        subprocess.Popen(["open", "-R", str(output)])
    except OSError as error:
        raise HTTPException(status_code=500, detail=f"无法打开 Finder: {error}") from error
    return {"status": "revealed", "path": output}


_BROWSER_NATIVE_IMAGE_EXTS = {".jpg", ".jpeg", ".jpe", ".jfif", ".png", ".webp", ".avif", ".gif"}


@router.get("/{job_id}/preview")
def preview_conversion(
    job_id: str,
    request: Request,
    side: Literal["source", "output"] = Query(default="output"),
    frame: bool = Query(default=False),
):
    """返回任务源文件或输出文件的预览流，用于前后对比（不接受任意路径）。"""
    job = _job_or_404(request, job_id)
    raw_path = job.get("source_path") if side == "source" else job.get("output_path")
    if not raw_path or not Path(raw_path).is_file():
        raise HTTPException(status_code=404, detail="预览文件不存在或已被移除")
    path = Path(raw_path)
    media_kind = job.get("media_kind") or "video"

    if media_kind == "image":
        if path.suffix.lower() in _BROWSER_NATIVE_IMAGE_EXTS:
            return FileResponse(path)
        # HEIC / TIFF / BMP 等浏览器不一定原生支持的格式，实时转为无损 PNG 预览
        try:
            with Image.open(path) as img:
                transposed = ImageOps.exif_transpose(img)
                if transposed.mode not in ("RGB", "RGBA"):
                    transposed = transposed.convert("RGBA" if "A" in transposed.mode else "RGB")
                buf = io.BytesIO()
                transposed.save(buf, format="PNG")
            return Response(content=buf.getvalue(), media_type="image/png")
        except Exception as error:
            raise HTTPException(status_code=500, detail=f"无法生成图片预览: {error}") from error

    # 视频：默认直接流式返回（支持 Range 拖动）；frame=true 时抽取中间关键帧做无损 PNG 静态对比
    if not frame:
        return FileResponse(path)

    duration = job.get("duration_sec") or 0
    seek_sec = max(0.0, float(duration) * 0.5) if duration and duration > 0.5 else 0.0
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error"]
    if seek_sec > 0:
        cmd += ["-ss", f"{seek_sec:.3f}"]
    cmd += ["-i", str(path), "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1"]
    try:
        completed = subprocess.run(cmd, capture_output=True, timeout=15, check=False)
    except (FileNotFoundError, subprocess.TimeoutExpired, OSError) as error:
        raise HTTPException(status_code=500, detail="无法抽取视频对比帧") from error
    if completed.returncode != 0 or not completed.stdout:
        raise HTTPException(status_code=500, detail="视频帧抽取失败")
    return Response(content=completed.stdout, media_type="image/png")


@router.get("/{job_id}/download")
def download_conversion(job_id: str, request: Request):
    job = _job_or_404(request, job_id)
    output = job.get("output_path")
    if not output or not Path(output).is_file():
        raise HTTPException(status_code=404, detail="输出文件不存在或已被移除")
    return FileResponse(output, filename=Path(output).name)


@router.get("/{job_id}/events")
async def conversion_events(job_id: str, request: Request):
    job = _job_or_404(request, job_id)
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
