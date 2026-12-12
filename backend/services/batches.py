import shutil
from pathlib import Path


def _path_size(path: Path) -> int:
    if path.is_file() or path.is_symlink():
        return path.stat().st_size
    if not path.is_dir():
        return 0
    return sum(item.stat().st_size for item in path.rglob("*") if item.is_file())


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
        if target.is_dir() and not target.is_symlink():
            shutil.rmtree(target)
        else:
            target.unlink(missing_ok=True)
    return freed_bytes


def clear_cached_batches(settings, repository, keep_upload_id: str | None = None) -> None:
    for directory in (settings.uploads_dir, settings.thumbnails_dir):
        for path in directory.iterdir():
            if directory == settings.uploads_dir and path.name == keep_upload_id:
                continue
            if path.is_dir():
                shutil.rmtree(path)
            else:
                path.unlink(missing_ok=True)
    repository.clear()


def clear_application_caches(settings, repository, project_root: Path) -> int:
    freed_bytes = clear_project_caches(project_root, settings.data_dir)
    for directory in (settings.uploads_dir, settings.thumbnails_dir):
        freed_bytes += _path_size(directory)
    database_before = settings.database_path.stat().st_size if settings.database_path.is_file() else 0
    clear_cached_batches(settings, repository)
    repository.db.execute("VACUUM")
    database_after = settings.database_path.stat().st_size if settings.database_path.is_file() else 0
    return freed_bytes + max(0, database_before - database_after)
