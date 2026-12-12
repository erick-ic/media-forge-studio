from typing import Literal

from pydantic import BaseModel, Field, model_validator


class SourceModel(BaseModel):
    type: Literal["folder", "upload"]
    path: str | None = None
    upload_id: str | None = None

    @model_validator(mode="after")
    def validate_source(self):
        if self.type == "folder" and not self.path:
            raise ValueError("本地文件夹模式需要提供 path")
        if self.type == "upload" and not self.upload_id:
            raise ValueError("上传模式需要提供 upload_id")
        return self


class ScanConfig(BaseModel):
    mode: Literal["fast"] = "fast"
    kind: Literal["video", "image"] = "video"
    frame_count: int = Field(default=12, ge=1, le=16)
    similarity_threshold: float = Field(default=0.85, ge=0.5, le=1.0)
    max_workers: int = Field(default=6, ge=1, le=12)


class ScanRequest(BaseModel):
    source: SourceModel
    config: ScanConfig = ScanConfig()


class InspectRequest(BaseModel):
    path: str


class CleanupRequest(BaseModel):
    job_id: str
    file_ids: list[str] = Field(min_length=1)
    action: Literal["trash"] = "trash"
