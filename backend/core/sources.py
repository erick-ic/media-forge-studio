import json
import os
import re
from pathlib import Path

from backend.config import Settings


UPLOAD_SOURCES_FILE = ".upload-sources.json"


def resolve_folder(raw_path: str) -> Path:
    path = Path(raw_path).expanduser()
    try:
        path = path.resolve(strict=True)
    except FileNotFoundError as error:
        raise ValueError("文件夹不存在") from error
    if not path.is_dir():
        raise ValueError("输入路径不是文件夹")
    return path


def resolve_upload(settings: Settings, upload_id: str) -> Path:
    if not re.fullmatch(r"[a-f0-9]{32}", upload_id):
        raise ValueError("upload_id 格式无效")
    path = (settings.uploads_dir / upload_id).resolve()
    if path.parent != settings.uploads_dir.resolve() or not path.is_dir():
        raise ValueError("上传目录不存在")
    return path


def write_upload_source_paths(root: Path, source_paths: dict[str, str]) -> None:
    (root / UPLOAD_SOURCES_FILE).write_text(
        json.dumps(source_paths, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def get_upload_source_paths(settings: Settings, upload_id: str) -> dict[str, str]:
    manifest = resolve_upload(settings, upload_id) / UPLOAD_SOURCES_FILE
    if not manifest.is_file():
        return {}
    payload = json.loads(manifest.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("上传路径清单格式无效")
    return {
        name: source_path
        for name, source_path in payload.items()
        if isinstance(name, str) and isinstance(source_path, str)
    }


def _discover_media(root: Path, extensions: set[str]) -> list[Path]:
    found = []
    for directory, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = sorted(
            name for name in dirnames
            if not (Path(directory) / name).is_symlink()
        )
        for filename in sorted(filenames):
            path = Path(directory) / filename
            if path.is_symlink() or path.suffix.lower() not in extensions:
                continue
            try:
                if path.is_file() and path.stat().st_size > 0:
                    found.append(path)
            except OSError:
                continue
    return sorted(found, key=lambda path: str(path))


def discover_videos(root: Path, extensions: set[str]) -> list[Path]:
    return _discover_media(root, extensions)


def discover_images(root: Path, extensions: set[str]) -> list[Path]:
    # 与视频共用同一套递归发现逻辑，仅扩展名集合不同
    return _discover_media(root, extensions)
