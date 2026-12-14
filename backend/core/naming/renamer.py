"""安全文件重命名与撤销执行器。

原则：
1. 仅在原目录内重命名，禁止跨目录移动与路径穿越；
2. 永不覆盖已有文件，同名自动追加 `_1 / _2` 后缀；
3. 撤销时检测原路径是否已被其他文件占用，避免静默覆盖。
"""
from __future__ import annotations

from pathlib import Path

from backend.core.naming.sanitizer import resolve_unique_target, sanitize_filename


def apply_rename(source_path: Path, desired_filename: str) -> Path:
    """将 source_path 重命名为同目录下的 desired_filename（自动清洗与去重）。"""
    if not source_path.exists() or not source_path.is_file():
        raise FileNotFoundError(f"原视频文件不存在: {source_path}")

    safe_name = sanitize_filename(desired_filename, fallback_extension=source_path.suffix)
    target = resolve_unique_target(source_path.parent, safe_name, current_path=source_path)

    try:
        if target.resolve() == source_path.resolve():
            return source_path
    except OSError:
        if target == source_path:
            return source_path

    source_path.rename(target)
    return target


def undo_rename(original_path: Path, applied_path: Path) -> Path:
    """将已重命名的文件恢复为原路径。"""
    if not applied_path.exists() or not applied_path.is_file():
        raise FileNotFoundError(f"当前文件不存在，无法撤销: {applied_path}")

    try:
        if original_path.resolve() == applied_path.resolve():
            return original_path
    except OSError:
        if original_path == applied_path:
            return original_path

    if original_path.exists():
        raise FileExistsError(f"原文件名已被其他文件占用，无法覆盖恢复: {original_path.name}")

    applied_path.rename(original_path)
    return original_path
