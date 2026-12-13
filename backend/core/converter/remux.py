"""无损换壳（-c copy）兼容性判定。

当目标容器支持源音视频编码、且用户未开启缩放/裁剪等变换时，推荐直接换壳，
避免不必要的重编码，速度极快且画质无损。
"""
from pathlib import Path
from typing import Any

from .presets import get_preset

# MP4 / MOV 容器可直接复制、且 macOS 原生可解码的视频编码
# 注意：mpeg4（MPEG-4 Part 2，常见于 AVI）虽然能装进 MP4，但 QuickTime 无法播放
_COPYABLE_VIDEO = {"h264", "hevc", "avc1", "hvc1"}
# MP4 / MOV 容器可直接复制、且 macOS 原生可解码的音频编码
# 注意：mp3 / ac3 / eac3 虽可封装进 MP4，但 QuickTime 播放会失败
_COPYABLE_AUDIO = {"aac", "alac"}


def can_remux(metadata: dict[str, Any], target_preset_id: str, options: dict[str, Any]) -> bool:
    """判断给定源与目标预设能否走无损换壳。"""
    preset = get_preset(target_preset_id)
    # 仅对 MP4 / MOV 家族给出换壳推荐（WebM/MKV 的复制兼容差异较大，保守不推荐）
    if preset.extension not in {".mp4", ".mov", ".m4v"}:
        return False
    # 一旦开启缩放或裁剪，就必须重编码
    if options.get("resolution") or options.get("start") is not None or options.get("end") is not None:
        return False
    video = metadata.get("video")
    if not video or not video.get("codec"):
        return False
    if video["codec"] not in _COPYABLE_VIDEO:
        return False
    # 有音频时音频编码也必须兼容；无音频则可直接换壳
    audio = metadata.get("audio") or []
    for stream in audio:
        if stream.get("codec") and stream["codec"] not in _COPYABLE_AUDIO:
            return False
    return True
