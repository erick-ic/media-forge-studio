from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from send2trash import send2trash

from backend.api.schemas import CleanupRequest
from backend.core.sources import get_upload_source_paths
from backend.services.batches import clear_immutable_flags, remove_path


router = APIRouter(prefix="/api/cleanup", tags=["cleanup"])


@router.post("")
def cleanup_files(payload: CleanupRequest, request: Request):
    settings = request.app.state.settings
    repository = request.app.state.repository
    job = repository.get_job(payload.job_id)
    if not job:
        raise HTTPException(status_code=404, detail="扫描任务不存在")
    groups = repository.get_groups(payload.job_id)
    members = {
        member["file_id"]: (group, member)
        for group in groups for member in group["members"]
    }
    selected = set(payload.file_ids)
    unknown = selected - set(members)
    if unknown:
        raise HTTPException(status_code=400, detail="所选文件不属于当前扫描结果")

    for group in groups:
        active = {
            member["file_id"] for member in group["members"]
            if member["status"] == "active"
        }
        if active and active.issubset(selected):
            raise HTTPException(status_code=400, detail="每个重复组必须至少保留一个文件")

    source_paths = {}
    if job["source"]["type"] == "upload":
        try:
            source_paths = get_upload_source_paths(settings, job["source"]["upload_id"])
        except ValueError:
            source_paths = {}

    results = []
    for file_id in payload.file_ids:
        _, member = members[file_id]
        copy_path = Path(member["canonical_path"])
        original = source_paths.get(member["name"])
        try:
            if member["status"] != "active":
                raise RuntimeError("文件已被清理")
            if original:
                target = Path(original)
                if not target.is_file():
                    raise RuntimeError("原始文件已不存在或已移动")
                # 带 uchg 等不可变标记的文件无法移入回收站，先清除标记
                clear_immutable_flags(target)
                send2trash(str(target))
                destination = "系统回收站"
                # 检验副本只是校验过程文件，从这里直接删除，不进入回收站
                try:
                    remove_path(copy_path)
                except OSError:
                    pass
            else:
                target = copy_path
                if not target.is_file():
                    raise RuntimeError("文件不存在或已被清理")
                remove_path(target)
                destination = "检验副本已删除"
            repository.record_cleanup(
                payload.job_id, file_id, payload.action, str(target), destination,
                "completed", None,
            )
            results.append({
                "file_id": file_id, "name": member["name"], "source_path": original,
                "status": "completed", "destination": destination, "error": None,
            })
        except Exception as error:
            repository.record_cleanup(
                payload.job_id, file_id, payload.action, str(copy_path),
                None, "failed", str(error),
            )
            results.append({
                "file_id": file_id, "name": member["name"], "source_path": original,
                "status": "failed", "destination": None, "error": str(error),
            })
    return {"results": results}
