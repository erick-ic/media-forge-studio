PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS media_files (
    id TEXT PRIMARY KEY,
    canonical_path TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL DEFAULT 'video',
    source_type TEXT NOT NULL,
    name TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    mtime_ns INTEGER NOT NULL,
    duration REAL,
    width INTEGER,
    height INTEGER,
    bitrate INTEGER,
    codec TEXT,
    fps REAL,
    format_name TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS file_hashes (
    file_id TEXT NOT NULL REFERENCES media_files(id) ON DELETE CASCADE,
    algorithm TEXT NOT NULL,
    sample_hash TEXT,
    full_hash TEXT,
    hash_version TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (file_id, hash_version)
);

CREATE TABLE IF NOT EXISTS visual_features (
    file_id TEXT NOT NULL REFERENCES media_files(id) ON DELETE CASCADE,
    frame_count INTEGER NOT NULL,
    sample_positions_json TEXT NOT NULL,
    phash_blob BLOB NOT NULL,
    dhash_blob BLOB NOT NULL,
    valid_mask_json TEXT NOT NULL,
    extractor_version TEXT NOT NULL,
    decoder TEXT NOT NULL,
    thumbnail_dir TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (file_id, frame_count, extractor_version)
);

CREATE TABLE IF NOT EXISTS scan_jobs (
    id TEXT PRIMARY KEY,
    source_json TEXT NOT NULL,
    config_json TEXT NOT NULL,
    mode TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'video',
    status TEXT NOT NULL,
    stage TEXT NOT NULL,
    total_files INTEGER NOT NULL DEFAULT 0,
    processed_files INTEGER NOT NULL DEFAULT 0,
    current_file TEXT,
    error TEXT,
    group_count INTEGER NOT NULL DEFAULT 0,
    duplicate_file_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    completed_at TEXT
);

CREATE TABLE IF NOT EXISTS scan_job_files (
    job_id TEXT NOT NULL REFERENCES scan_jobs(id) ON DELETE CASCADE,
    file_id TEXT NOT NULL REFERENCES media_files(id) ON DELETE CASCADE,
    feature_file_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    PRIMARY KEY (job_id, file_id)
);

CREATE TABLE IF NOT EXISTS match_pairs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT NOT NULL REFERENCES scan_jobs(id) ON DELETE CASCADE,
    left_file_id TEXT NOT NULL REFERENCES media_files(id) ON DELETE CASCADE,
    right_file_id TEXT NOT NULL REFERENCES media_files(id) ON DELETE CASCADE,
    layer TEXT NOT NULL,
    score REAL NOT NULL,
    details_json TEXT NOT NULL,
    UNIQUE (job_id, left_file_id, right_file_id, layer)
);

CREATE TABLE IF NOT EXISTS duplicate_groups (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES scan_jobs(id) ON DELETE CASCADE,
    representative_file_id TEXT NOT NULL REFERENCES media_files(id),
    recommended_keep_id TEXT NOT NULL REFERENCES media_files(id),
    primary_layer TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS duplicate_group_members (
    group_id TEXT NOT NULL REFERENCES duplicate_groups(id) ON DELETE CASCADE,
    file_id TEXT NOT NULL REFERENCES media_files(id) ON DELETE CASCADE,
    matched_layers_json TEXT NOT NULL,
    similarity REAL NOT NULL,
    is_recommended_keep INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (group_id, file_id)
);

CREATE TABLE IF NOT EXISTS cleanup_operations (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES scan_jobs(id) ON DELETE CASCADE,
    file_id TEXT NOT NULL REFERENCES media_files(id) ON DELETE CASCADE,
    action TEXT NOT NULL,
    source_path TEXT NOT NULL,
    destination_path TEXT,
    status TEXT NOT NULL,
    error TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scan_job_files_job ON scan_job_files(job_id);
CREATE INDEX IF NOT EXISTS idx_match_pairs_job ON match_pairs(job_id);
CREATE INDEX IF NOT EXISTS idx_groups_job ON duplicate_groups(job_id);
CREATE INDEX IF NOT EXISTS idx_group_members_group ON duplicate_group_members(group_id);

-- 媒体转换任务（视频 / 图片）：与查重任务完全隔离，缓存清理不触碰此表与转换输出
CREATE TABLE IF NOT EXISTS conversion_jobs (
    id TEXT PRIMARY KEY,
    media_kind TEXT NOT NULL DEFAULT 'video',
    source_path TEXT NOT NULL,
    output_path TEXT,
    preset_id TEXT NOT NULL,
    options_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'queued',
    stage TEXT NOT NULL DEFAULT 'queued',
    progress REAL NOT NULL DEFAULT 0,
    speed REAL,
    eta_seconds REAL,
    source_size INTEGER,
    output_size INTEGER,
    duration_sec REAL,
    error TEXT,
    log_tail_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    started_at TEXT,
    completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_conversion_jobs_status ON conversion_jobs(status);
CREATE INDEX IF NOT EXISTS idx_conversion_jobs_created ON conversion_jobs(created_at);

-- 智能命名任务（视频 / 图片）与重命名审计日志：与查重/转换隔离，支持预览微调与一键撤销
CREATE TABLE IF NOT EXISTS naming_jobs (
    id TEXT PRIMARY KEY,
    media_kind TEXT NOT NULL DEFAULT 'video',
    source_path TEXT NOT NULL,
    original_name TEXT NOT NULL,
    duration_sec REAL,
    width INTEGER,
    height INTEGER,
    model TEXT NOT NULL,
    options_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'queued',
    stage TEXT NOT NULL DEFAULT 'queued',
    progress REAL NOT NULL DEFAULT 0,
    suggested_title TEXT,
    suggested_filename TEXT,
    summary TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]',
    confidence REAL,
    thumbnails_json TEXT NOT NULL DEFAULT '[]',
    applied_path TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    completed_at TEXT,
    applied_at TEXT
);

CREATE TABLE IF NOT EXISTS rename_operations (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES naming_jobs(id) ON DELETE CASCADE,
    source_path TEXT NOT NULL,
    target_path TEXT NOT NULL,
    status TEXT NOT NULL,
    error TEXT,
    created_at TEXT NOT NULL,
    undone_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_naming_jobs_status ON naming_jobs(status);
CREATE INDEX IF NOT EXISTS idx_naming_jobs_created ON naming_jobs(created_at);
CREATE INDEX IF NOT EXISTS idx_rename_ops_job ON rename_operations(job_id);

PRAGMA user_version = 5;
