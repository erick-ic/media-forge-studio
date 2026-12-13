"""图片格式转换执行器与探测工具（基于 Pillow + pillow-heif）。

特性：
- 自动应用 EXIF 方向旋转，并重置 Orientation 标签为 1，避免二次旋转
- RGBA/LA/带透明通道调色板图转 JPEG/BMP 时自动按指定背景色铺底
- 可选保留或剥离 EXIF 与 ICC 色彩配置
- 支持最大边长等比缩放（仅缩小不放大，LANCZOS 重采样）
- 支持 JPEG / PNG / WebP / AVIF / HEIC / TIFF / BMP / ICO
"""
from __future__ import annotations

import os
import threading
import time
from pathlib import Path
from typing import Any

from PIL import Image, ImageColor, ImageOps, features

from backend.db.conversion_repository import ConversionRepository
from backend.db.database import utc_now
from backend.services.events import EventBus

from .presets import get_preset

# 尝试注册 pillow-heif，使 Pillow 原生支持 HEIC/HEIF 读写
_HEIF_AVAILABLE = False
try:
    import pillow_heif

    pillow_heif.register_heif_opener()
    _HEIF_AVAILABLE = True
except ImportError:
    _HEIF_AVAILABLE = False

# EXIF Orientation 标签 ID
_EXIF_ORIENTATION_TAG = 0x0112

# 不支持透明通道的目标格式
_OPAQUE_FORMATS = {"JPEG", "BMP"}


def heif_available() -> bool:
    return _HEIF_AVAILABLE


def probe_image_capabilities() -> dict[str, bool]:
    """返回本机 Pillow 对各现代图片格式的编解码支持状态。"""
    exts = Image.registered_extensions()
    return {
        "jpeg": True,
        "png": True,
        "bmp": True,
        "ico": True,
        "tiff": bool(features.check("libtiff")),
        "webp": bool(features.check("webp")),
        "avif": bool(features.check("avif") or ".avif" in exts),
        "heic": _HEIF_AVAILABLE,
    }


def probe_image_for_conversion(path: Path) -> dict[str, Any]:
    """探测图片元信息，返回与视频探测兼容的摘要结构，供转换界面展示。"""
    try:
        with Image.open(path) as img:
            fmt = img.format or path.suffix.lstrip(".").upper()
            mode = img.mode
            exif = img.getexif()
            orientation = exif.get(_EXIF_ORIENTATION_TAG) if exif else None
            width, height = img.size
            # Orientation 5..8 表示宽高互换
            if orientation in (5, 6, 7, 8):
                width, height = height, width
            if width <= 0 or height <= 0:
                raise RuntimeError("图片分辨率无效")
            has_alpha = mode in ("RGBA", "LA", "PA") or (
                mode == "P" and "transparency" in img.info
            )
            n_frames = getattr(img, "n_frames", 1)
    except Exception as error:
        raise RuntimeError(f"无法读取图片元信息: {error}") from error

    return {
        "path": str(path),
        "name": path.name,
        "size": path.stat().st_size if path.is_file() else None,
        "duration": None,
        "container": fmt,
        "video": None,
        "audio": [],
        "remux_eligible": False,
        "image": {
            "format": fmt,
            "width": width,
            "height": height,
            "mode": mode,
            "has_alpha": has_alpha,
            "frames": n_frames,
        },
    }


def _parse_background_rgb(value: Any) -> tuple[int, int, int]:
    if isinstance(value, str) and value.strip():
        try:
            rgb = ImageColor.getrgb(value.strip())
            return (rgb[0], rgb[1], rgb[2])
        except ValueError:
            pass
    return (255, 255, 255)


def _clamp_int(value: Any, low: int, high: int, default: int) -> int:
    try:
        num = int(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, num))


def _flatten_alpha(image: Image.Image, background: tuple[int, int, int]) -> Image.Image:
    """将含透明通道或调色板的图片合成到指定纯色背景上，输出 RGB。"""
    has_alpha = image.mode in ("RGBA", "LA", "PA") or (
        image.mode == "P" and "transparency" in image.info
    )
    if has_alpha:
        rgba = image.convert("RGBA")
        canvas = Image.new("RGB", rgba.size, background)
        canvas.paste(rgba, mask=rgba.getchannel("A"))
        return canvas
    if image.mode != "RGB":
        return image.convert("RGB")
    return image


def _prepare_exif_bytes(image: Image.Image) -> bytes | None:
    try:
        exif = image.getexif()
        if not exif:
            return None
        # 已经通过 exif_transpose 物理摆正像素，必须将 Orientation 归 1
        if _EXIF_ORIENTATION_TAG in exif:
            exif[_EXIF_ORIENTATION_TAG] = 1
        return exif.tobytes()
    except Exception:
        return None


def _remove_output(output_path: str) -> None:
    try:
        if os.path.isfile(output_path):
            os.remove(output_path)
    except OSError:
        pass


def _emit(
    job_id: str,
    repo: ConversionRepository,
    events: EventBus,
    *,
    progress: float,
    stage: str,
) -> None:
    repo.update(job_id, progress=progress, stage=stage)
    events.publish(job_id, "progress", {"progress": progress})
    events.publish(job_id, "status", {"status": "running", "stage": stage})


def run_image_conversion(
    job_id: str,
    preset_id: str,
    options: dict[str, Any],
    source_path: str,
    output_path: str,
    repo: ConversionRepository,
    events: EventBus,
    cancel_event: threading.Event,
) -> None:
    """执行单张图片格式转换，并在仓库和 EventBus 上同步状态。"""
    preset = get_preset(preset_id)
    target_format = preset.image_format
    if not target_format:
        raise ValueError(f"预设 {preset_id} 不是有效的图片预设")

    started = time.perf_counter()
    repo.update(job_id, status="running", stage="读取图片", progress=10.0, started_at=utc_now())
    events.publish(job_id, "status", {"status": "running", "stage": "读取图片"})
    events.publish(job_id, "progress", {"progress": 10.0})

    try:
        if cancel_event.is_set():
            _finalize_cancelled(job_id, output_path, repo, events)
            return

        with Image.open(source_path) as raw_img:
            raw_img.load()
            icc_profile = raw_img.info.get("icc_profile")
            exif_bytes = _prepare_exif_bytes(raw_img)

            # 按 EXIF 自动旋转摆正
            img = ImageOps.exif_transpose(raw_img)

        if cancel_event.is_set():
            _finalize_cancelled(job_id, output_path, repo, events)
            return

        _emit(job_id, repo, events, progress=40.0, stage="处理尺寸与色彩")

        # 最大边长等比缩放（仅缩小不放大）
        max_side_raw = options.get("max_side")
        if max_side_raw is not None:
            try:
                max_side = int(max_side_raw)
            except (TypeError, ValueError):
                max_side = 0
            if max_side > 0 and max(img.size) > max_side:
                img = img.copy()
                img.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)

        # 色彩模式与透明通道适配
        bg_rgb = _parse_background_rgb(options.get("background"))
        if target_format in _OPAQUE_FORMATS:
            img = _flatten_alpha(img, bg_rgb)
        elif target_format == "ICO":
            if img.mode not in ("RGBA", "RGB"):
                img = img.convert("RGBA")
        elif target_format in ("WEBP", "AVIF", "HEIF"):
            if img.mode not in ("RGB", "RGBA"):
                has_alpha = img.mode in ("LA", "PA") or (
                    img.mode == "P" and "transparency" in img.info
                )
                img = img.convert("RGBA" if has_alpha else "RGB")
        elif target_format in ("PNG", "TIFF"):
            if img.mode == "CMYK":
                img = img.convert("RGB")

        if cancel_event.is_set():
            _finalize_cancelled(job_id, output_path, repo, events)
            return

        _emit(job_id, repo, events, progress=70.0, stage=f"编码 {target_format}")

        keep_metadata = options.get("keep_metadata", True) is not False
        lossless = bool(options.get("lossless", False))
        default_q = 65 if target_format == "AVIF" else 85
        quality = _clamp_int(options.get("quality"), 1, 100, default_q)

        save_kwargs: dict[str, Any] = {}
        if target_format == "JPEG":
            save_kwargs = {"quality": quality, "optimize": True, "progressive": True}
            if keep_metadata:
                if exif_bytes:
                    save_kwargs["exif"] = exif_bytes
                if icc_profile:
                    save_kwargs["icc_profile"] = icc_profile
        elif target_format == "PNG":
            save_kwargs = {"optimize": True, "compress_level": 6}
            if keep_metadata:
                if exif_bytes:
                    save_kwargs["exif"] = exif_bytes
                if icc_profile:
                    save_kwargs["icc_profile"] = icc_profile
        elif target_format == "WEBP":
            save_kwargs = {"quality": quality, "lossless": lossless, "method": 4}
            if keep_metadata:
                if exif_bytes:
                    save_kwargs["exif"] = exif_bytes
                if icc_profile:
                    save_kwargs["icc_profile"] = icc_profile
        elif target_format == "AVIF":
            save_kwargs = {"quality": 100 if lossless else quality, "speed": 6}
            if keep_metadata:
                if exif_bytes:
                    save_kwargs["exif"] = exif_bytes
                if icc_profile:
                    save_kwargs["icc_profile"] = icc_profile
        elif target_format == "HEIF":
            if not _HEIF_AVAILABLE:
                raise RuntimeError("当前环境未安装 pillow-heif，无法导出 HEIC")
            save_kwargs = {"quality": -1 if lossless else quality}
            if keep_metadata:
                if exif_bytes:
                    save_kwargs["exif"] = exif_bytes
                if icc_profile:
                    save_kwargs["icc_profile"] = icc_profile
        elif target_format == "TIFF":
            save_kwargs = {"compression": "tiff_deflate"}
            if keep_metadata:
                if exif_bytes:
                    save_kwargs["exif"] = exif_bytes
                if icc_profile:
                    save_kwargs["icc_profile"] = icc_profile
        elif target_format == "BMP":
            save_kwargs = {}
        elif target_format == "ICO":
            # 自动生成不超过原图尺寸的多档 ICO 尺寸（最大 256）
            max_dim = min(256, max(img.size))
            sizes = [(s, s) for s in (256, 128, 64, 48, 32, 16) if s <= max_dim]
            if not sizes:
                sizes = [(max(16, max_dim), max(16, max_dim))]
            save_kwargs = {"sizes": sizes}

        Path(output_path).parent.mkdir(parents=True, exist_ok=True)
        img.save(output_path, format=target_format, **save_kwargs)

        if cancel_event.is_set():
            _finalize_cancelled(job_id, output_path, repo, events)
            return

        output_size = os.path.getsize(output_path) if os.path.isfile(output_path) else None
        elapsed_ms = round((time.perf_counter() - started) * 1000)
        repo.append_log(job_id, f"图片转换完成：{target_format}，耗时 {elapsed_ms} ms")
        repo.update(
            job_id,
            status="completed",
            stage="已完成",
            progress=100.0,
            output_size=output_size,
            completed_at=utc_now(),
        )
        events.publish(
            job_id,
            "progress",
            {"progress": 100.0, "output_size": output_size},
        )
        events.publish(job_id, "status", {"status": "completed", "stage": "已完成"})
        events.publish(job_id, "complete", {"job_id": job_id, "status": "completed"})
    except Exception as exc:  # noqa: BLE001
        _remove_output(output_path)
        message = str(exc)[-500:] or "图片转换失败"
        repo.append_log(job_id, f"转换失败：{message}", "error")
        repo.update(
            job_id,
            status="failed",
            stage="失败",
            error=message,
            completed_at=utc_now(),
        )
        events.publish(job_id, "status", {"status": "failed", "stage": "失败", "error": message[:200]})
        events.publish(job_id, "complete", {"job_id": job_id, "status": "failed"})


def _finalize_cancelled(
    job_id: str,
    output_path: str,
    repo: ConversionRepository,
    events: EventBus,
) -> None:
    _remove_output(output_path)
    repo.update(job_id, status="cancelled", stage="已取消", completed_at=utc_now())
    events.publish(job_id, "status", {"status": "cancelled", "stage": "已取消"})
    events.publish(job_id, "complete", {"job_id": job_id, "status": "cancelled"})
