import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


class Database:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.RLock()
        self._connection = sqlite3.connect(path, check_same_thread=False)
        self._connection.row_factory = sqlite3.Row
        self._connection.execute("PRAGMA journal_mode = WAL")
        self._connection.execute("PRAGMA foreign_keys = ON")
        self._connection.execute("PRAGMA busy_timeout = 5000")
        schema = Path(__file__).with_name("schema.sql").read_text(encoding="utf-8")
        with self._lock:
            self._connection.executescript(schema)
            self._migrate()
            self._connection.execute(
                """UPDATE scan_jobs
                SET status = 'interrupted', error = '服务重启，扫描任务中断'
                WHERE status IN ('queued', 'running')"""
            )
            self._connection.execute(
                """UPDATE conversion_jobs
                SET status = 'interrupted', error = '服务重启，转换任务中断'
                WHERE status IN ('queued', 'running')"""
            )
            self._connection.execute(
                """UPDATE naming_jobs
                SET status = 'interrupted', error = '服务重启，命名分析中断'
                WHERE status IN ('queued', 'running')"""
            )
            self._connection.commit()

    def _migrate(self) -> None:
        # 旧库通过 CREATE TABLE IF NOT EXISTS 不会补列，这里按列是否存在逐步补齐，保证幂等
        def has_column(table: str, column: str) -> bool:
            rows = self._connection.execute(f"PRAGMA table_info({table})").fetchall()
            return any(row[1] == column for row in rows)

        if not has_column("media_files", "kind"):
            self._connection.execute(
                "ALTER TABLE media_files ADD COLUMN kind TEXT NOT NULL DEFAULT 'video'"
            )
        if not has_column("scan_jobs", "kind"):
            self._connection.execute(
                "ALTER TABLE scan_jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'video'"
            )
        if not has_column("conversion_jobs", "media_kind"):
            self._connection.execute(
                "ALTER TABLE conversion_jobs ADD COLUMN media_kind TEXT NOT NULL DEFAULT 'video'"
            )
        self._connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_conversion_jobs_kind ON conversion_jobs(media_kind)"
        )
        if not has_column("naming_jobs", "media_kind"):
            self._connection.execute(
                "ALTER TABLE naming_jobs ADD COLUMN media_kind TEXT NOT NULL DEFAULT 'video'"
            )
        if not has_column("naming_jobs", "progress"):
            self._connection.execute(
                "ALTER TABLE naming_jobs ADD COLUMN progress REAL NOT NULL DEFAULT 0"
            )
        self._connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_naming_jobs_kind ON naming_jobs(media_kind)"
        )

    @contextmanager
    def transaction(self):
        with self._lock:
            try:
                yield self._connection
                self._connection.commit()
            except Exception:
                self._connection.rollback()
                raise

    def execute(self, sql: str, params: Iterable[Any] = ()) -> sqlite3.Cursor:
        with self._lock:
            cursor = self._connection.execute(sql, tuple(params))
            self._connection.commit()
            return cursor

    def executemany(self, sql: str, params: Iterable[Iterable[Any]]) -> None:
        with self._lock:
            self._connection.executemany(sql, params)
            self._connection.commit()

    def fetchone(self, sql: str, params: Iterable[Any] = ()) -> sqlite3.Row | None:
        with self._lock:
            return self._connection.execute(sql, tuple(params)).fetchone()

    def fetchall(self, sql: str, params: Iterable[Any] = ()) -> list[sqlite3.Row]:
        with self._lock:
            return self._connection.execute(sql, tuple(params)).fetchall()

    def close(self) -> None:
        with self._lock:
            self._connection.close()
