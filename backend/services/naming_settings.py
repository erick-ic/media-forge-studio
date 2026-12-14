"""智能视频命名模式的用户设置持久化。

保存到 `<data_dir>/naming_settings.json`，读取时自动合并默认值与范围校验。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from backend.config import Settings

_SETTINGS_FILENAME = "naming_settings.json"
_VALID_LANGUAGES = {"zh", "en", "auto"}
_VALID_STYLES = {"standard", "detailed"}

DEFAULT_NAMING_SETTINGS: dict[str, Any] = {
    "ollama_base_url": "http://127.0.0.1:11434",
    "model": "",
    "language": "zh",
    "style": "detailed",
    "auto_frame_count": True,
    "frame_count": 6,
    "max_length": 24,
    "template": "{title}",
    "custom_prompt": "",
    "max_concurrent_video": 1,
    "max_concurrent_image": 2,
    "timeout_seconds": 120,
}


def _settings_path(settings: Settings) -> Path:
    return settings.data_dir / _SETTINGS_FILENAME


def _clamp(value: Any, low: int, high: int, default: int) -> int:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, number))


def _normalize_url(value: Any, default: str) -> str:
    text = str(value or "").strip().rstrip("/")
    if not text or not (text.startswith("http://") or text.startswith("https://")):
        return default
    return text


def load_naming_settings(settings: Settings) -> dict[str, Any]:
    path = _settings_path(settings)
    data = dict(DEFAULT_NAMING_SETTINGS)
    if path.is_file():
        try:
            stored = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(stored, dict):
                data.update(stored)
        except (OSError, json.JSONDecodeError):
            pass
    data["ollama_base_url"] = _normalize_url(
        data.get("ollama_base_url"), DEFAULT_NAMING_SETTINGS["ollama_base_url"]
    )
    data["model"] = str(data.get("model") or "").strip()
    lang = str(data.get("language") or "zh").strip().lower()
    data["language"] = lang if lang in _VALID_LANGUAGES else "zh"
    style = str(data.get("style") or "detailed").strip().lower()
    data["style"] = style if style in _VALID_STYLES else "detailed"
    data["auto_frame_count"] = bool(
        data.get("auto_frame_count", DEFAULT_NAMING_SETTINGS["auto_frame_count"])
    )
    data["frame_count"] = _clamp(
        data.get("frame_count"), 3, 16, DEFAULT_NAMING_SETTINGS["frame_count"]
    )
    data["max_length"] = _clamp(
        data.get("max_length"), 10, 80, DEFAULT_NAMING_SETTINGS["max_length"]
    )
    template = str(data.get("template") or "{title}").strip()
    data["template"] = template if "{title}" in template else "{title}"
    data["custom_prompt"] = str(data.get("custom_prompt") or "").strip()[:500]
    data["max_concurrent_video"] = _clamp(
        data.get("max_concurrent_video"), 1, 2, DEFAULT_NAMING_SETTINGS["max_concurrent_video"]
    )
    data["max_concurrent_image"] = _clamp(
        data.get("max_concurrent_image"), 1, 4, DEFAULT_NAMING_SETTINGS["max_concurrent_image"]
    )
    data["timeout_seconds"] = _clamp(
        data.get("timeout_seconds"), 30, 300, DEFAULT_NAMING_SETTINGS["timeout_seconds"]
    )
    return data


def save_naming_settings(settings: Settings, payload: dict[str, Any]) -> dict[str, Any]:
    current = load_naming_settings(settings)
    if "ollama_base_url" in payload and payload["ollama_base_url"] is not None:
        current["ollama_base_url"] = _normalize_url(
            payload["ollama_base_url"], current["ollama_base_url"]
        )
    if "model" in payload and payload["model"] is not None:
        current["model"] = str(payload["model"]).strip()
    if "language" in payload and payload["language"] is not None:
        lang = str(payload["language"]).strip().lower()
        if lang in _VALID_LANGUAGES:
            current["language"] = lang
    if "style" in payload and payload["style"] is not None:
        style = str(payload["style"]).strip().lower()
        if style in _VALID_STYLES:
            current["style"] = style
    if "auto_frame_count" in payload and payload["auto_frame_count"] is not None:
        current["auto_frame_count"] = bool(payload["auto_frame_count"])
    if "frame_count" in payload and payload["frame_count"] is not None:
        current["frame_count"] = _clamp(payload["frame_count"], 3, 16, current["frame_count"])
    if "max_length" in payload and payload["max_length"] is not None:
        current["max_length"] = _clamp(payload["max_length"], 10, 80, current["max_length"])
    if "template" in payload and payload["template"] is not None:
        template = str(payload["template"]).strip()
        if "{title}" in template:
            current["template"] = template
    if "custom_prompt" in payload and payload["custom_prompt"] is not None:
        current["custom_prompt"] = str(payload["custom_prompt"]).strip()[:500]
    if "max_concurrent_video" in payload and payload["max_concurrent_video"] is not None:
        current["max_concurrent_video"] = _clamp(
            payload["max_concurrent_video"], 1, 2, current["max_concurrent_video"]
        )
    if "max_concurrent_image" in payload and payload["max_concurrent_image"] is not None:
        current["max_concurrent_image"] = _clamp(
            payload["max_concurrent_image"], 1, 4, current["max_concurrent_image"]
        )
    if "timeout_seconds" in payload and payload["timeout_seconds"] is not None:
        current["timeout_seconds"] = _clamp(
            payload["timeout_seconds"], 30, 300, current["timeout_seconds"]
        )
    path = _settings_path(settings)
    path.write_text(json.dumps(current, ensure_ascii=False, indent=2), encoding="utf-8")
    return current
