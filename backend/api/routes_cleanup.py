from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from send2trash import send2trash

from backend.api.schemas import CleanupRequest


router = APIRouter(prefix="/api/cleanup", tags=["cleanup"])


@router.post("")
def cleanup_files(payload: CleanupRequest, request: Request):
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

    results = []
    for file_id in payload.file_ids:
        _, member = members[file_id]
        source = Path(member["canonical_path"])
        try:
            if member["status"] != "active" or not source.is_file():
                raise RuntimeError("文件不存在或已被清理")
            send2trash(str(source))
            destination = "系统回收站"
            repository.record_cleanup(
                payload.job_id, file_id, payload.action, str(source), destination,
                "completed", None,
            )
            results.append({
                "file_id": file_id, "status": "completed",
                "destination": destination, "error": None,
            })
        except Exception as error:
            repository.record_cleanup(
                payload.job_id, file_id, payload.action, str(source),
                None, "failed", str(error),
            )
            results.append({
                "file_id": file_id, "status": "failed",
                "destination": None, "error": str(error),
            })
    return {"results": results}
