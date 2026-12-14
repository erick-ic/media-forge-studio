"""智能命名任务与重命名审计日志的数据访问层。"""
from __future__ import annotations

import json
import uuid
from typing import Any

from backend.db.database import Database, utc_now

_JOB_UPDATABLE = frozenset({
    "duration_sec",
    "width",
    "height",
    "model",
    "options_json",
    "status",
    "stage",
    "progress",
    "suggested_title",
    "suggested_filename",
    "summary",
    "tags_json",
    "confidence",
    "thumbnails_json",
    "applied_path",
    "error",
    "started_at",
    "completed_at",
    "applied_at",
})


class NamingRepository:
    def __init__(self, database: Database) -> None:
        self.db = database

    def create(
        self,
        source_path: str,
        original_name: str,
        model: str,
        options: dict[str, Any],
        media_kind: str = "video",
        duration_sec: float | None = None,
        width: int | None = None,
        height: int | None = None,
    ) -> str:
        job_id = uuid.uuid4().hex
        self.db.execute(
            """INSERT INTO naming_jobs (
                id, media_kind, source_path, original_name, duration_sec, width, height,
                model, options_json, status, stage, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', '排队中', ?)""",
            (
                job_id,
                media_kind,
                source_path,
                original_name,
                duration_sec,
                width,
                height,
                model,
                json.dumps(options, ensure_ascii=False),
                utc_now(),
            ),
        )
        return job_id

    def update(self, job_id: str, **fields: Any) -> None:
        updates = {}
        for key, value in fields.items():
            if key == "tags":
                updates["tags_json"] = json.dumps(value, ensure_ascii=False)
            elif key == "thumbnails":
                updates["thumbnails_json"] = json.dumps(value, ensure_ascii=False)
            elif key == "options":
                updates["options_json"] = json.dumps(value, ensure_ascii=False)
            elif key in _JOB_UPDATABLE:
                updates[key] = value
        if not updates:
            return
        columns = ", ".join(f"{col} = ?" for col in updates)
        self.db.execute(
            f"UPDATE naming_jobs SET {columns} WHERE id = ?",
            (*updates.values(), job_id),
        )

    def get(self, job_id: str) -> dict[str, Any] | None:
        row = self.db.fetchone("SELECT * FROM naming_jobs WHERE id = ?", (job_id,))
        return self._row_to_dict(row) if row else None

    def list_jobs(self, limit: int = 200, media_kind: str | None = None) -> list[dict[str, Any]]:
        if media_kind in ("video", "image"):
            rows = self.db.fetchall(
                "SELECT * FROM naming_jobs WHERE media_kind = ? ORDER BY created_at DESC LIMIT ?",
                (media_kind, limit),
            )
        else:
            rows = self.db.fetchall(
                "SELECT * FROM naming_jobs ORDER BY created_at DESC LIMIT ?",
                (limit,),
            )
        return [self._row_to_dict(row) for row in rows]

    def delete(self, job_id: str) -> bool:
        cursor = self.db.execute("DELETE FROM naming_jobs WHERE id = ?", (job_id,))
        return cursor.rowcount > 0

    def delete_finished(self, media_kind: str | None = None) -> list[str]:
        if media_kind in ("video", "image"):
            rows = self.db.fetchall(
                """SELECT id FROM naming_jobs
                WHERE media_kind = ? AND status NOT IN ('queued', 'running')""",
                (media_kind,),
            )
            ids = [row["id"] for row in rows]
            if ids:
                self.db.execute(
                    """DELETE FROM naming_jobs
                    WHERE media_kind = ? AND status NOT IN ('queued', 'running')""",
                    (media_kind,),
                )
            return ids
        rows = self.db.fetchall(
            """SELECT id FROM naming_jobs
            WHERE status NOT IN ('queued', 'running')"""
        )
        ids = [row["id"] for row in rows]
        if ids:
            self.db.execute(
                """DELETE FROM naming_jobs
                WHERE status NOT IN ('queued', 'running')"""
            )
        return ids

    def record_operation(
        self,
        job_id: str,
        source_path: str,
        target_path: str,
        status: str,
        error: str | None = None,
    ) -> str:
        op_id = uuid.uuid4().hex
        self.db.execute(
            """INSERT INTO rename_operations (
                id, job_id, source_path, target_path, status, error, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (op_id, job_id, source_path, target_path, status, error, utc_now()),
        )
        return op_id

    def mark_latest_operation_undone(self, job_id: str) -> None:
        row = self.db.fetchone(
            """SELECT id FROM rename_operations
            WHERE job_id = ? AND status = 'applied'
            ORDER BY created_at DESC LIMIT 1""",
            (job_id,),
        )
        if row:
            self.db.execute(
                "UPDATE rename_operations SET status = 'undone', undone_at = ? WHERE id = ?",
                (utc_now(), row["id"]),
            )

    def list_operations(self, limit: int = 100) -> list[dict[str, Any]]:
        rows = self.db.fetchall(
            "SELECT * FROM rename_operations ORDER BY created_at DESC LIMIT ?",
            (limit,),
        )
        return [dict(row) for row in rows]

    @staticmethod
    def _row_to_dict(row: Any) -> dict[str, Any]:
        item = dict(row)
        for json_col, target_col, fallback in (
            ("options_json", "options", {}),
            ("tags_json", "tags", []),
            ("thumbnails_json", "thumbnails", []),
        ):
            raw = item.pop(json_col, None)
            try:
                item[target_col] = json.loads(raw) if raw else fallback
            except json.JSONDecodeError:
                item[target_col] = fallback
        return item
