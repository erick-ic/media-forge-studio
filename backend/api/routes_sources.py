import shutil
import subprocess
import uuid
from pathlib import Path

from fastapi import APIRouter, File, HTTPException, Request, UploadFile

from backend.api.schemas import InspectRequest
from backend.core.sources import (
    discover_videos,
    resolve_folder,
    write_upload_source_paths,
)
from backend.services.batches import clear_cached_batches


router = APIRouter(prefix="/api", tags=["sources"])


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


NATIVE_PICKER_SCRIPT = """
set selectedFiles to choose file with prompt "选择要查重的视频" multiple selections allowed true
set output to ""
repeat with selectedFile in selectedFiles
    set output to output & (POSIX path of selectedFile) & linefeed
end repeat
return output
"""


@router.post("/uploads/native")
def upload_native_files(request: Request):
    settings = request.app.state.settings
    try:
        completed = subprocess.run(
            ["osascript", "-e", NATIVE_PICKER_SCRIPT],
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError as error:
        raise HTTPException(status_code=500, detail="无法打开系统文件选择器") from error
    if completed.returncode != 0:
        message = completed.stderr.strip()
        if "-128" in message or "User canceled" in message or "用户已取消" in message:
            raise HTTPException(status_code=400, detail="已取消选择")
        raise HTTPException(status_code=500, detail=message or "系统文件选择器执行失败")

    raw_paths = [line for line in completed.stdout.splitlines() if line.strip()]
    if not raw_paths:
        raise HTTPException(status_code=400, detail="请选择要上传的视频")
    selected = []
    for raw_path in dict.fromkeys(raw_paths):
        try:
            source = Path(raw_path).expanduser().resolve(strict=True)
        except FileNotFoundError as error:
            raise HTTPException(status_code=400, detail=f"文件不存在: {raw_path}") from error
        if not source.is_file():
            raise HTTPException(status_code=400, detail=f"选择对象不是文件: {source.name}")
        if source.suffix.lower() not in settings.supported_extensions:
            raise HTTPException(status_code=400, detail=f"不支持的视频格式: {source.name}")
        size = source.stat().st_size
        if size == 0:
            raise HTTPException(status_code=400, detail=f"文件为空: {source.name}")
        selected.append((source, size))

    upload_id = uuid.uuid4().hex
    destination = settings.uploads_dir / upload_id
    destination.mkdir(parents=True, exist_ok=False)
    uploaded = []
    source_paths = {}
    total_size = 0
    try:
        for source, size in selected:
            target = destination / source.name
            if target.exists():
                target = destination / f"{source.stem}-{uuid.uuid4().hex[:8]}{source.suffix.lower()}"
            shutil.copy2(source, target)
            source_paths[target.name] = str(source)
            uploaded.append({"name": source.name, "size": size, "source_path": str(source)})
            total_size += size
        write_upload_source_paths(destination, source_paths)
    except OSError as error:
        shutil.rmtree(destination, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"复制视频失败: {error}") from error

    clear_cached_batches(settings, request.app.state.repository, upload_id)
    return {
        "upload_id": upload_id,
        "file_count": len(uploaded),
        "total_size": total_size,
        "files": uploaded,
    }
