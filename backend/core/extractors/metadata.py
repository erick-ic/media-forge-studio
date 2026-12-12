import json
import subprocess
from fractions import Fraction
from pathlib import Path
from typing import Any

from backend.core.cancellation import check_cancelled


def _number(value: Any) -> float | None:
    try:
        return float(value) if value not in (None, "", "N/A") else None
    except (TypeError, ValueError):
        return None


def _frame_rate(value: str | None) -> float | None:
    if not value or value == "0/0":
        return None
    try:
        return float(Fraction(value))
    except (ValueError, ZeroDivisionError):
        return None


def probe_video(path: Path, cancel_event=None) -> dict[str, Any]:
    check_cancelled(cancel_event)
    command = [
        "ffprobe", "-v", "error", "-show_entries",
        "format=duration,size,bit_rate,format_name:stream=codec_type,codec_name,width,height,bit_rate,duration,r_frame_rate,avg_frame_rate",
        "-of", "json", str(path),
    ]
    try:
        result = subprocess.run(command, capture_output=True, timeout=30, check=False)
    except FileNotFoundError as error:
        raise RuntimeError("未找到 ffprobe，请先安装 FFmpeg") from error
    except subprocess.TimeoutExpired as error:
        raise RuntimeError("ffprobe 读取元信息超时") from error
    check_cancelled(cancel_event)
    if result.returncode != 0:
        message = result.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"无法读取视频元信息: {message[-500:]}")

    payload = json.loads(result.stdout)
    video = next(
        (stream for stream in payload.get("streams", []) if stream.get("codec_type") == "video"),
        None,
    )
    if not video:
        raise RuntimeError("文件中没有视频流")
    format_info = payload.get("format", {})
    duration = _number(format_info.get("duration")) or _number(video.get("duration"))
    width = int(video.get("width") or 0)
    height = int(video.get("height") or 0)
    if not duration or duration <= 0 or width <= 0 or height <= 0:
        raise RuntimeError("视频时长或分辨率无效")
    bitrate = _number(video.get("bit_rate")) or _number(format_info.get("bit_rate"))
    return {
        "duration": duration,
        "width": width,
        "height": height,
        "bitrate": int(bitrate) if bitrate else None,
        "codec": video.get("codec_name"),
        "fps": _frame_rate(video.get("avg_frame_rate") or video.get("r_frame_rate")),
        "format_name": format_info.get("format_name"),
    }
