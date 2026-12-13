"""扩展的媒体探测：返回容器、时长、大小、视频流（含像素格式）与音频流。

供转换模式判断「能否无损换壳」及展示文件卡片。ffprobe 调用使用参数数组。
"""
import json
import subprocess
from fractions import Fraction
from pathlib import Path
from typing import Any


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


def probe_media(path: str | Path) -> dict[str, Any]:
    """探测媒体文件，失败时抛出 RuntimeError（与扫描侧保持一致的错误语义）。"""
    command = [
        "ffprobe", "-v", "error", "-show_entries",
        "format=duration,size,bit_rate,format_name:"
        "stream=codec_type,codec_name,width,height,pix_fmt,bit_rate,"
        "r_frame_rate,avg_frame_rate,channels,sample_rate",
        "-of", "json", str(path),
    ]
    try:
        result = subprocess.run(command, capture_output=True, timeout=30, check=False)
    except FileNotFoundError as error:
        raise RuntimeError("未找到 ffprobe，请先安装 FFmpeg") from error
    except subprocess.TimeoutExpired as error:
        raise RuntimeError("ffprobe 读取元信息超时") from error
    if result.returncode != 0:
        message = result.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"无法读取媒体元信息: {message[-500:]}")

    payload = json.loads(result.stdout or "{}")
    streams = payload.get("streams", [])
    format_info = payload.get("format", {}) or {}

    video_stream = next(
        (s for s in streams if s.get("codec_type") == "video"),
        None,
    )
    audio_streams = [s for s in streams if s.get("codec_type") == "audio"]

    duration = _number(format_info.get("duration"))
    if video_stream:
        duration = duration or _number(video_stream.get("duration"))
    size = int(format_info.get("size") or 0) or None
    bitrate = _number(format_info.get("bit_rate"))

    video = None
    if video_stream:
        video = {
            "codec": video_stream.get("codec_name"),
            "width": int(video_stream.get("width") or 0) or None,
            "height": int(video_stream.get("height") or 0) or None,
            "pix_fmt": video_stream.get("pix_fmt"),
            "fps": _frame_rate(video_stream.get("avg_frame_rate") or video_stream.get("r_frame_rate")),
            "bitrate": int(_number(video_stream.get("bit_rate"))) if _number(video_stream.get("bit_rate")) else None,
        }

    audio = []
    for stream in audio_streams:
        audio.append({
            "codec": stream.get("codec_name"),
            "channels": int(stream.get("channels") or 0) or None,
            "sample_rate": int(stream.get("sample_rate") or 0) or None,
            "bitrate": int(_number(stream.get("bit_rate"))) if _number(stream.get("bit_rate")) else None,
        })

    return {
        "path": str(path),
        "container": format_info.get("format_name"),
        "duration": duration,
        "size": size,
        "bitrate": int(bitrate) if bitrate else None,
        "video": video,
        "audio": audio,
        "has_audio": bool(audio),
    }
