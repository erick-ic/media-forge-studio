"""文件名清洗、模板渲染与防覆盖路径解析。"""
from __future__ import annotations

import re
import unicodedata
from datetime import datetime
from pathlib import Path
from typing import Any

# macOS / Windows 通用非法或危险字符
_ILLEGAL_CHARS_RE = re.compile(r'[/\\:*?"<>|\x00-\x1f\x7f]')
_WHITESPACE_RE = re.compile(r"\s+")
_REPEAT_SEP_RE = re.compile(r"[-_]{2,}")

# 常见无意义后缀或引号包裹
_SURROUNDING_QUOTES = "\"'“”‘’《》【】[]()（）"


def sanitize_title(raw_title: str, max_length: int = 36) -> str:
    """将模型生成的原始标题清洗为跨平台安全、简洁的文件名主体。"""
    text = unicodedata.normalize("NFC", str(raw_title or "")).strip()
    text = text.strip(_SURROUNDING_QUOTES).strip()
    # 去掉模型偶尔附带的常见媒体扩展名
    text = re.sub(
        r"\.(mp4|mov|mkv|avi|webm|m4v|flv|ts|wmv|jpg|jpeg|png|webp|gif|bmp|tif|tiff|heic|heif|avif)$",
        "",
        text,
        flags=re.IGNORECASE,
    )
    text = _ILLEGAL_CHARS_RE.sub(" ", text)
    text = _WHITESPACE_RE.sub(" ", text).strip()
    text = _REPEAT_SEP_RE.sub("_", text)
    text = text.strip(" ._-")
    if max_length > 0 and len(text) > max_length:
        text = text[:max_length].rstrip(" ._-")
    return text


def sanitize_filename(raw_filename: str, fallback_extension: str, max_stem_length: int = 100) -> str:
    """清洗用户编辑后的完整文件名，强制保留原扩展名并防止路径穿越。"""
    raw = Path(str(raw_filename or "")).name
    ext = fallback_extension if fallback_extension.startswith(".") else f".{fallback_extension}"
    if raw.lower().endswith(ext.lower()):
        stem = raw[: len(raw) - len(ext)]
    else:
        stem = Path(raw).stem if Path(raw).suffix.lower() == ext.lower() else raw
    clean_stem = sanitize_title(stem, max_length=max_stem_length)
    if not clean_stem:
        raise ValueError("文件名不能为空或仅包含非法字符")
    return f"{clean_stem}{ext}"


def _format_resolution(width: int | None, height: int | None) -> str:
    if not width or not height:
        return ""
    short_side = min(width, height)
    if short_side >= 2160:
        return "4K"
    if short_side >= 1440:
        return "1440p"
    if short_side >= 1080:
        return "1080p"
    if short_side >= 720:
        return "720p"
    return f"{short_side}p"


def _format_duration_token(duration: float | None) -> str:
    if not duration or duration <= 0:
        return ""
    total = int(round(duration))
    minutes, seconds = divmod(total, 60)
    hours, minutes = divmod(minutes, 60)
    if hours:
        return f"{hours}h{minutes:02d}m"
    if minutes:
        return f"{minutes}m{seconds:02d}s"
    return f"{seconds}s"


def render_filename(
    title: str,
    original_path: Path,
    template: str = "{title}",
    metadata: dict[str, Any] | None = None,
    max_length: int = 36,
) -> str:
    """按模板渲染最终文件名（保留原扩展名）。"""
    clean_title = sanitize_title(title, max_length=max_length)
    if not clean_title:
        clean_title = sanitize_title(original_path.stem, max_length=max_length) or "未命名视频"

    date_token = ""
    try:
        mtime = original_path.stat().st_mtime
        date_token = datetime.fromtimestamp(mtime).strftime("%Y%m%d")
    except OSError:
        date_token = datetime.now().strftime("%Y%m%d")

    meta = metadata or {}
    res_token = _format_resolution(meta.get("width"), meta.get("height"))
    dur_token = _format_duration_token(meta.get("duration"))

    tpl = template if template and "{title}" in template else "{title}"
    rendered = (
        tpl.replace("{title}", clean_title)
        .replace("{date}", date_token)
        .replace("{resolution}", res_token)
        .replace("{duration}", dur_token)
    )
    rendered = sanitize_title(rendered, max_length=max(max_length + 32, 80))
    if not rendered:
        rendered = clean_title
    return f"{rendered}{original_path.suffix}"


def resolve_unique_target(
    directory: Path,
    filename: str,
    current_path: Path | None = None,
) -> Path:
    """在同一目录内生成不覆盖已有文件的目标路径；若与当前路径相同则直接返回。"""
    candidate = directory / filename
    if current_path is not None:
        try:
            if candidate.resolve() == current_path.resolve():
                return candidate
        except OSError:
            if candidate == current_path:
                return candidate
    if not candidate.exists():
        return candidate

    stem = candidate.stem
    suffix = candidate.suffix
    index = 1
    while True:
        alt = directory / f"{stem}_{index}{suffix}"
        if current_path is not None:
            try:
                if alt.resolve() == current_path.resolve():
                    return alt
            except OSError:
                pass
        if not alt.exists():
            return alt
        index += 1
