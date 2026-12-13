import os
import shutil
import stat
from pathlib import Path

# macOS 的不可变标记，带这些标记的文件无法被删除
_IMMUTABLE_FLAGS = (
    getattr(stat, "UF_IMMUTABLE", 0)
    | getattr(stat, "UF_APPEND", 0)
    | getattr(stat, "SF_IMMUTABLE", 0)
    | getattr(stat, "SF_APPEND", 0)
)


def clear_immutable_flags(path: Path) -> None:
    if not hasattr(os, "chflags"):
        return
    try:
        flags = path.lstat().st_flags
    except OSError:
        return
    if flags & _IMMUTABLE_FLAGS:
        try:
            os.chflags(path, flags & ~_IMMUTABLE_FLAGS)
        except OSError:
            pass


def remove_path(path: Path) -> None:
    # 删除前先清除不可变标记，避免 PermissionError: Operation not permitted
    if path.is_dir() and not path.is_symlink():
        for item in [path, *path.rglob("*")]:
            clear_immutable_flags(item)
        shutil.rmtree(path)
    else:
        clear_immutable_flags(path)
        path.unlink(missing_ok=True)


def _path_size(path: Path) -> int:
    if path.is_file() or path.is_symlink():
        return path.stat().st_size
    if not path.is_dir():
        return 0
    return sum(item.stat().st_size for item in path.rglob("*") if item.is_file())


def _clear_dir_contents(directory: Path, protected_resolved: set[str]) -> int:
    """清空目录内容，跳过受保护的已解析路径，返回实际释放的字节数。"""
    if not directory.is_dir():
        return 0
    freed = 0
    for path in list(directory.iterdir()):
        try:
            resolved = str(path.resolve())
        except OSError:
            resolved = str(path)
        if resolved in protected_resolved:
            continue
        freed += _path_size(path)
        remove_path(path)
    return freed


def clear_project_caches(project_root: Path, data_dir: Path) -> int:
    targets = [
        project_root / ".pytest_cache",
        project_root / ".mypy_cache",
        project_root / ".ruff_cache",
        project_root / ".screenshots",
        project_root / "test-output",
        project_root / "data",
        project_root / "frontend" / ".vite",
        project_root / "frontend" / "node_modules" / ".vite",
        project_root / "frontend" / "node_modules" / ".cache",
    ]
    targets.extend(project_root.glob("*.egg-info"))
    for base in (project_root / "backend", project_root / "tests"):
        if base.is_dir():
            targets.extend(base.rglob("__pycache__"))

    resolved_data_dir = data_dir.resolve()
    freed_bytes = 0
    removed = set()
    for target in targets:
        if target in removed or not target.exists():
            continue
        resolved = target.resolve()
        if resolved == resolved_data_dir or resolved in resolved_data_dir.parents:
            continue
        removed.add(target)
        freed_bytes += _path_size(target)
        remove_path(target)
    return freed_bytes


def clear_cached_batches(settings, repository, keep_upload_id: str | None = None) -> None:
    for directory in (settings.uploads_dir, settings.thumbnails_dir):
        for path in directory.iterdir():
            if directory == settings.uploads_dir and path.name == keep_upload_id:
                continue
            remove_path(path)
    repository.clear()


def clear_application_caches(
    settings, repository, project_root: Path, protected_paths: set[str] | None = None
) -> int:
    protected = protected_paths or set()
    freed_bytes = clear_project_caches(project_root, settings.data_dir)
    for directory in (settings.uploads_dir, settings.thumbnails_dir):
        freed_bytes += _path_size(directory)
    database_before = settings.database_path.stat().st_size if settings.database_path.is_file() else 0
    clear_cached_batches(settings, repository)
    # 清理转换拖拽上传的临时源文件副本：仅删除未被运行中任务引用的文件。
    # 该目录（conversion_tmp）与转换输出目录完全独立，不会误删已完成的转换产物。
    freed_bytes += _clear_dir_contents(settings.conversion_tmp_dir, protected)
    repository.db.execute("VACUUM")
    database_after = settings.database_path.stat().st_size if settings.database_path.is_file() else 0
    return freed_bytes + max(0, database_before - database_after)
