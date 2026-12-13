import json
import uuid
from typing import Any

from .database import Database, utc_now


# 允许通过 update() 更新的字段白名单，防止意外写列
UPDATABLE_FIELDS = {
    "output_path",
    "status",
    "stage",
    "progress",
    "speed",
    "eta_seconds",
    "output_size",
    "error",
    "log_tail_json",
    "started_at",
    "completed_at",
}

# 日志尾部最多保留条数，避免数据库无限增长
LOG_TAIL_LIMIT = 200


class ConversionRepository:
    """转换任务的持久化访问层，与查重 Repository 完全隔离。"""

    def __init__(self, database: Database) -> None:
        self.db = database

    @staticmethod
    def _row_to_dict(row) -> dict[str, Any]:
        result = dict(row)
        result["options"] = json.loads(result.pop("options_json") or "{}")
        result["log_tail"] = json.loads(result.pop("log_tail_json") or "[]")
        return result

    def create(
        self,
        source_path: str,
        preset_id: str,
        options: dict[str, Any],
        *,
        media_kind: str = "video",
        output_path: str | None = None,
        source_size: int | None = None,
        duration_sec: float | None = None,
    ) -> str:
        job_id = uuid.uuid4().hex
        self.db.execute(
            """INSERT INTO conversion_jobs
            (id, media_kind, source_path, output_path, preset_id, options_json,
             status, stage, progress, source_size, duration_sec,
             log_tail_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 'queued', 'queued', 0, ?, ?, '[]', ?)""",
            (
                job_id,
                media_kind,
                source_path,
                output_path,
                preset_id,
                json.dumps(options),
                source_size,
                duration_sec,
                utc_now(),
            ),
        )
        return job_id

    def get(self, job_id: str) -> dict[str, Any] | None:
        row = self.db.fetchone("SELECT * FROM conversion_jobs WHERE id = ?", (job_id,))
        return self._row_to_dict(row) if row else None

    def list(self, media_kind: str | None = None) -> list[dict[str, Any]]:
        if media_kind:
            rows = self.db.fetchall(
                "SELECT * FROM conversion_jobs WHERE media_kind = ? ORDER BY created_at DESC",
                (media_kind,),
            )
        else:
            rows = self.db.fetchall(
                "SELECT * FROM conversion_jobs ORDER BY created_at DESC"
            )
        return [self._row_to_dict(row) for row in rows]

    def update(self, job_id: str, **fields: Any) -> None:
        unknown = set(fields) - UPDATABLE_FIELDS
        if unknown:
            raise ValueError(f"不支持的转换任务字段: {unknown}")
        if not fields:
            return
        assignments = ", ".join(f"{key} = ?" for key in fields)
        self.db.execute(
            f"UPDATE conversion_jobs SET {assignments} WHERE id = ?",
            (*fields.values(), job_id),
        )

    def append_log(self, job_id: str, message: str, level: str = "info") -> None:
        """追加一条日志到尾部，超过上限自动丢弃最旧条目。"""
        entry = {"time": utc_now(), "level": level, "message": message}
        with self.db.transaction() as connection:
            row = connection.execute(
                "SELECT log_tail_json FROM conversion_jobs WHERE id = ?",
                (job_id,),
            ).fetchone()
            if row is None:
                return
            tail = json.loads(row[0] or "[]")
            tail.append(entry)
            if len(tail) > LOG_TAIL_LIMIT:
                tail = tail[-LOG_TAIL_LIMIT:]
            connection.execute(
                "UPDATE conversion_jobs SET log_tail_json = ? WHERE id = ?",
                (json.dumps(tail), job_id),
            )

    def delete(self, job_id: str) -> None:
        self.db.execute("DELETE FROM conversion_jobs WHERE id = ?", (job_id,))
