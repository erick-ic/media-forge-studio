import json
import uuid
from pathlib import Path
from typing import Any

from .database import Database, utc_now


JOB_FIELDS = {
    "status", "stage", "total_files", "processed_files", "current_file",
    "error", "group_count", "duplicate_file_count", "completed_at",
}


class Repository:
    def __init__(self, database: Database) -> None:
        self.db = database

    def clear(self) -> None:
        with self.db.transaction() as connection:
            connection.execute("DELETE FROM scan_jobs")
            connection.execute("DELETE FROM media_files")

    def create_job(self, source: dict[str, Any], config: dict[str, Any],
                   kind: str = "video") -> str:
        job_id = uuid.uuid4().hex
        self.db.execute(
            """INSERT INTO scan_jobs
            (id, source_json, config_json, mode, kind, status, stage, created_at)
            VALUES (?, ?, ?, ?, ?, 'queued', '等待扫描', ?)""",
            (job_id, json.dumps(source), json.dumps(config), config["mode"], kind, utc_now()),
        )
        return job_id

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        row = self.db.fetchone("SELECT * FROM scan_jobs WHERE id = ?", (job_id,))
        return self.job_dict(row) if row else None

    @staticmethod
    def job_dict(row) -> dict[str, Any]:
        result = dict(row)
        result["source"] = json.loads(result.pop("source_json"))
        result["config"] = json.loads(result.pop("config_json"))
        return result

    def update_job(self, job_id: str, **fields: Any) -> None:
        unknown = set(fields) - JOB_FIELDS
        if unknown:
            raise ValueError(f"不支持的任务字段: {unknown}")
        if not fields:
            return
        assignments = ", ".join(f"{key} = ?" for key in fields)
        self.db.execute(
            f"UPDATE scan_jobs SET {assignments} WHERE id = ?",
            (*fields.values(), job_id),
        )

    def register_file(self, path: Path, source_type: str,
                      kind: str = "video") -> tuple[Any, bool]:
        canonical = str(path.resolve())
        stat = path.stat()
        now = utc_now()
        existing = self.db.fetchone(
            "SELECT * FROM media_files WHERE canonical_path = ?", (canonical,)
        )
        # 不同媒体类型缓存命中的判据不同：视频看时长，图片看分辨率
        if existing is None:
            metadata_filled = False
        elif kind == "video":
            metadata_filled = existing["duration"] is not None
        else:
            metadata_filled = existing["width"] is not None and existing["height"] is not None
        cache_valid = bool(
            existing
            and existing["kind"] == kind
            and existing["size_bytes"] == stat.st_size
            and existing["mtime_ns"] == stat.st_mtime_ns
            and metadata_filled
        )
        if existing:
            file_id = existing["id"]
            with self.db.transaction() as connection:
                if not cache_valid:
                    connection.execute("DELETE FROM file_hashes WHERE file_id = ?", (file_id,))
                    connection.execute("DELETE FROM visual_features WHERE file_id = ?", (file_id,))
                connection.execute(
                    """UPDATE media_files SET kind = ?, source_type = ?, name = ?, size_bytes = ?,
                    mtime_ns = ?, status = 'active', last_error = NULL, updated_at = ?,
                    duration = CASE WHEN ? THEN duration ELSE NULL END,
                    width = CASE WHEN ? THEN width ELSE NULL END,
                    height = CASE WHEN ? THEN height ELSE NULL END,
                    bitrate = CASE WHEN ? THEN bitrate ELSE NULL END,
                    codec = CASE WHEN ? THEN codec ELSE NULL END,
                    fps = CASE WHEN ? THEN fps ELSE NULL END,
                    format_name = CASE WHEN ? THEN format_name ELSE NULL END
                    WHERE id = ?""",
                    (
                        kind, source_type, path.name, stat.st_size, stat.st_mtime_ns, now,
                        cache_valid, cache_valid, cache_valid, cache_valid,
                        cache_valid, cache_valid, cache_valid, file_id,
                    ),
                )
        else:
            file_id = uuid.uuid4().hex
            self.db.execute(
                """INSERT INTO media_files
                (id, canonical_path, kind, source_type, name, size_bytes, mtime_ns, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (file_id, canonical, kind, source_type, path.name, stat.st_size, stat.st_mtime_ns, now, now),
            )
        return self.get_file(file_id), cache_valid

    def get_file(self, file_id: str):
        return self.db.fetchone("SELECT * FROM media_files WHERE id = ?", (file_id,))

    def get_job_files(self, job_id: str):
        return self.db.fetchall(
            """SELECT m.*, j.status AS scan_status, j.error AS scan_error,
            j.feature_file_id FROM scan_job_files j
            JOIN media_files m ON m.id = j.file_id
            WHERE j.job_id = ? ORDER BY m.canonical_path""",
            (job_id,),
        )

    def add_job_file(self, job_id: str, file_id: str) -> None:
        self.db.execute(
            "INSERT INTO scan_job_files (job_id, file_id) VALUES (?, ?)",
            (job_id, file_id),
        )

    def save_metadata(self, file_id: str, metadata: dict[str, Any]) -> None:
        self.db.execute(
            """UPDATE media_files SET duration = ?, width = ?, height = ?, bitrate = ?,
            codec = ?, fps = ?, format_name = ?, last_error = NULL, updated_at = ? WHERE id = ?""",
            (
                metadata["duration"], metadata["width"], metadata["height"],
                metadata["bitrate"], metadata["codec"], metadata["fps"],
                metadata["format_name"], utc_now(), file_id,
            ),
        )

    def mark_file_error(self, job_id: str, file_id: str, error: str) -> None:
        with self.db.transaction() as connection:
            connection.execute(
                "UPDATE media_files SET last_error = ?, updated_at = ? WHERE id = ?",
                (error, utc_now(), file_id),
            )
            connection.execute(
                "UPDATE scan_job_files SET status = 'error', error = ? WHERE job_id = ? AND file_id = ?",
                (error, job_id, file_id),
            )

    def set_feature_owner(self, job_id: str, file_ids: list[str], owner_id: str) -> None:
        self.db.executemany(
            """UPDATE scan_job_files SET feature_file_id = ?, status = 'completed'
            WHERE job_id = ? AND file_id = ?""",
            ((owner_id, job_id, file_id) for file_id in file_ids),
        )

    def get_hash(self, file_id: str, version: str):
        return self.db.fetchone(
            "SELECT * FROM file_hashes WHERE file_id = ? AND hash_version = ?",
            (file_id, version),
        )

    def save_hash(self, file_id: str, algorithm: str, version: str,
                  sample_hash: str | None, full_hash: str | None) -> None:
        self.db.execute(
            """INSERT INTO file_hashes
            (file_id, algorithm, sample_hash, full_hash, hash_version, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(file_id, hash_version) DO UPDATE SET
            sample_hash = excluded.sample_hash, full_hash = excluded.full_hash,
            algorithm = excluded.algorithm, updated_at = excluded.updated_at""",
            (file_id, algorithm, sample_hash, full_hash, version, utc_now()),
        )

    def get_features(self, file_id: str, frame_count: int, version: str):
        return self.db.fetchone(
            """SELECT * FROM visual_features
            WHERE file_id = ? AND frame_count = ? AND extractor_version = ?""",
            (file_id, frame_count, version),
        )

    def save_features(self, file_id: str, frame_count: int, positions: list[float],
                      phashes: bytes, dhashes: bytes, valid_mask: list[bool],
                      version: str, decoder: str, thumbnail_dir: str) -> None:
        self.db.execute(
            """INSERT INTO visual_features
            (file_id, frame_count, sample_positions_json, phash_blob, dhash_blob,
            valid_mask_json, extractor_version, decoder, thumbnail_dir, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(file_id, frame_count, extractor_version) DO UPDATE SET
            sample_positions_json = excluded.sample_positions_json,
            phash_blob = excluded.phash_blob, dhash_blob = excluded.dhash_blob,
            valid_mask_json = excluded.valid_mask_json, decoder = excluded.decoder,
            thumbnail_dir = excluded.thumbnail_dir, updated_at = excluded.updated_at""",
            (
                file_id, frame_count, json.dumps(positions), phashes, dhashes,
                json.dumps(valid_mask), version, decoder, thumbnail_dir, utc_now(),
            ),
        )

    def save_match(self, job_id: str, left_id: str, right_id: str,
                   layer: str, score: float, details: dict[str, Any]) -> None:
        self.db.execute(
            """INSERT OR REPLACE INTO match_pairs
            (job_id, left_file_id, right_file_id, layer, score, details_json)
            VALUES (?, ?, ?, ?, ?, ?)""",
            (job_id, left_id, right_id, layer, score, json.dumps(details)),
        )

    def save_group(self, job_id: str, representative_id: str, keep_id: str,
                   layer: str, members: list[dict[str, Any]]) -> str:
        group_id = uuid.uuid4().hex
        with self.db.transaction() as connection:
            connection.execute(
                """INSERT INTO duplicate_groups
                (id, job_id, representative_file_id, recommended_keep_id, primary_layer)
                VALUES (?, ?, ?, ?, ?)""",
                (group_id, job_id, representative_id, keep_id, layer),
            )
            connection.executemany(
                """INSERT INTO duplicate_group_members
                (group_id, file_id, matched_layers_json, similarity, is_recommended_keep)
                VALUES (?, ?, ?, ?, ?)""",
                [
                    (
                        group_id, member["file_id"], json.dumps(member["matched_layers"]),
                        member["similarity"], member["file_id"] == keep_id,
                    )
                    for member in members
                ],
            )
        return group_id

    def get_groups(self, job_id: str) -> list[dict[str, Any]]:
        groups = [dict(row) for row in self.db.fetchall(
            "SELECT * FROM duplicate_groups WHERE job_id = ? ORDER BY primary_layer, id",
            (job_id,),
        )]
        for group in groups:
            members = self.db.fetchall(
                """SELECT m.*, g.matched_layers_json, g.similarity,
                g.is_recommended_keep, j.feature_file_id
                FROM duplicate_group_members g
                JOIN media_files m ON m.id = g.file_id
                JOIN scan_job_files j ON j.file_id = g.file_id AND j.job_id = ?
                WHERE g.group_id = ? ORDER BY g.is_recommended_keep DESC, m.name""",
                (job_id, group["id"]),
            )
            group["members"] = []
            for member in members:
                item = dict(member)
                item["file_id"] = item["id"]
                item["path"] = item["canonical_path"]
                item["size"] = item["size_bytes"]
                item["matched_layers"] = json.loads(item.pop("matched_layers_json"))
                item["is_recommended_keep"] = bool(item["is_recommended_keep"])
                group["members"].append(item)
        return groups

    def record_cleanup(self, job_id: str, file_id: str, action: str,
                       source: str, destination: str | None,
                       status: str, error: str | None) -> None:
        with self.db.transaction() as connection:
            connection.execute(
                """INSERT INTO cleanup_operations
                (id, job_id, file_id, action, source_path, destination_path, status, error, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    uuid.uuid4().hex, job_id, file_id, action, source,
                    destination, status, error, utc_now(),
                ),
            )
            if status == "completed":
                connection.execute(
                    "UPDATE media_files SET status = 'trashed', updated_at = ? WHERE id = ?",
                    (utc_now(), file_id),
                )

