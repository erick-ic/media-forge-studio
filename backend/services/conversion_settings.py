"""转换模式的用户设置持久化：输出目录与并发数。

保存到 `<data_dir>/conversion_settings.json`，与运行数据库同级。
读取时始终合并默认值并做范围校验，避免旧/损坏配置导致崩溃。
"""
import json
from pathlib import Path
from typing import Any

from backend.config import (
    Settings,
    default_conversion_output_dir,
    default_image_compression_output_dir,
    default_image_conversion_output_dir,
    default_video_compression_output_dir,
)

_SETTINGS_FILENAME = "conversion_settings.json"

DEFAULT_CONVERSION_SETTINGS: dict[str, Any] = {
    "output_dir": str(default_conversion_output_dir()),
    "image_output_dir": str(default_image_conversion_output_dir()),
    "compress_output_dir": str(default_video_compression_output_dir()),
    "compress_image_output_dir": str(default_image_compression_output_dir()),
    # 硬件编码 / 无损换壳的最大并发数（1–4）
    "max_concurrent_hw": 2,
    # 软件编码的最大并发数（1–4），软编吃满 CPU，默认保守为 1
    "max_concurrent_sw": 1,
    # 图片转换并发数（1–16），Pillow 底层 C 扩展释放 GIL，默认 8
    "max_concurrent_image": 8,
}


def _settings_path(settings: Settings) -> Path:
    return settings.data_dir / _SETTINGS_FILENAME


def _clamp(value: Any, low: int, high: int, default: int) -> int:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, number))


def load_conversion_settings(settings: Settings) -> dict[str, Any]:
    path = _settings_path(settings)
    data = dict(DEFAULT_CONVERSION_SETTINGS)
    if path.is_file():
        try:
            stored = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(stored, dict):
                data.update(stored)
        except (OSError, json.JSONDecodeError):
            # 配置损坏时回退默认，不影响服务启动
            pass
    data["output_dir"] = str(Path(str(data["output_dir"])).expanduser())
    data["image_output_dir"] = str(Path(str(data["image_output_dir"])).expanduser())
    data["compress_output_dir"] = str(Path(str(data["compress_output_dir"])).expanduser())
    data["compress_image_output_dir"] = str(Path(str(data["compress_image_output_dir"])).expanduser())
    data["max_concurrent_hw"] = _clamp(
        data.get("max_concurrent_hw"), 1, 4, DEFAULT_CONVERSION_SETTINGS["max_concurrent_hw"]
    )
    data["max_concurrent_sw"] = _clamp(
        data.get("max_concurrent_sw"), 1, 4, DEFAULT_CONVERSION_SETTINGS["max_concurrent_sw"]
    )
    data["max_concurrent_image"] = _clamp(
        data.get("max_concurrent_image"),
        1,
        16,
        DEFAULT_CONVERSION_SETTINGS["max_concurrent_image"],
    )
    return data


def save_conversion_settings(settings: Settings, payload: dict[str, Any]) -> dict[str, Any]:
    """合并并校验后写回磁盘，返回生效后的完整设置。"""
    current = load_conversion_settings(settings)
    if "output_dir" in payload and payload["output_dir"]:
        current["output_dir"] = str(Path(str(payload["output_dir"])).expanduser())
    if "image_output_dir" in payload and payload["image_output_dir"]:
        current["image_output_dir"] = str(Path(str(payload["image_output_dir"])).expanduser())
    if "compress_output_dir" in payload and payload["compress_output_dir"]:
        current["compress_output_dir"] = str(Path(str(payload["compress_output_dir"])).expanduser())
    if "compress_image_output_dir" in payload and payload["compress_image_output_dir"]:
        current["compress_image_output_dir"] = str(
            Path(str(payload["compress_image_output_dir"])).expanduser()
        )
    if "max_concurrent_hw" in payload:
        current["max_concurrent_hw"] = _clamp(
            payload["max_concurrent_hw"], 1, 4, current["max_concurrent_hw"]
        )
    if "max_concurrent_sw" in payload:
        current["max_concurrent_sw"] = _clamp(
            payload["max_concurrent_sw"], 1, 4, current["max_concurrent_sw"]
        )
    if "max_concurrent_image" in payload:
        current["max_concurrent_image"] = _clamp(
            payload["max_concurrent_image"], 1, 16, current["max_concurrent_image"]
        )
    path = _settings_path(settings)
    path.write_text(json.dumps(current, ensure_ascii=False, indent=2), encoding="utf-8")
    return current
