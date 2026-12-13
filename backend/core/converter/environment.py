"""本机 FFmpeg/FFprobe 环境探测：版本、路径、可用硬件编码器、磁盘空间。

仅在应用启动时调用一次（版本与编码器列表），输出目录与磁盘空间按请求实时计算。
所有 subprocess 调用均使用参数数组（shell=False）。
"""
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

# 编码器列表行：前导空白 + 6 位标志位（字母或点）+ 空白 + 编码器名
_ENCODER_LINE = re.compile(r"^\s*([A-Za-z.]{6})\s+(\S+)")
_HW_MARKERS = ("videotoolbox", "audiotoolbox")


def _first_version_line(binary: str) -> str | None:
    if not shutil.which(binary):
        return None
    try:
        result = subprocess.run(
            [binary, "-version"],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
    except (FileNotFoundError, subprocess.TimeoutExpired, OSError):
        return None
    if result.returncode != 0:
        return None
    lines = result.stdout.splitlines()
    return lines[0].strip() if lines else None


def probe_versions() -> dict[str, Any]:
    """返回 ffmpeg/ffprobe 的路径与 `-version` 首行版本串。"""
    return {
        "ffmpeg_path": shutil.which("ffmpeg"),
        "ffmpeg_version": _first_version_line("ffmpeg"),
        "ffprobe_path": shutil.which("ffprobe"),
        "ffprobe_version": _first_version_line("ffprobe"),
    }


def probe_hardware_encoders() -> list[str]:
    """解析 `ffmpeg -encoders`，返回含 videotoolbox/audiotoolbox 的编码器名（去重排序）。"""
    if not shutil.which("ffmpeg"):
        return []
    try:
        result = subprocess.run(
            ["ffmpeg", "-hide_banner", "-encoders"],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
    except (FileNotFoundError, subprocess.TimeoutExpired, OSError):
        return []
    if result.returncode != 0:
        return []
    names: set[str] = set()
    for line in result.stdout.splitlines():
        match = _ENCODER_LINE.match(line)
        if not match:
            continue
        name = match.group(2)
        if any(marker in name for marker in _HW_MARKERS):
            names.add(name)
    return sorted(names)


def probe_disk(output_dir: Path) -> dict[str, Any]:
    """返回输出目录所在卷的剩余/总字节数；目录不存在时回退到父目录。"""
    target = output_dir if output_dir.exists() else output_dir.parent
    try:
        usage = shutil.disk_usage(target)
        return {"disk_free_bytes": usage.free, "disk_total_bytes": usage.total}
    except OSError:
        return {"disk_free_bytes": None, "disk_total_bytes": None}


def probe_image_environment() -> dict[str, Any]:
    """返回 Pillow 版本与图片格式编解码能力。"""
    from PIL import Image
    from .image_runner import probe_image_capabilities

    return {
        "pillow_version": Image.__version__,
        "image_capabilities": probe_image_capabilities(),
    }
