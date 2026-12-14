"""图片格式转换执行器与探测工具（基于 Pillow + pillow-heif）。

特性：
- 自动应用 EXIF 方向旋转，并重置 Orientation 标签为 1，避免二次旋转
- RGBA/LA/带透明通道调色板图转 JPEG/BMP 时自动按指定背景色铺底
- 可选保留或剥离 EXIF 与 ICC 色彩配置
- 支持最大边长等比缩放（仅缩小不放大，LANCZOS 重采样）
- 支持 JPEG / PNG / WebP / AVIF / HEIC / TIFF / BMP / ICO
"""
from __future__ import annotations

import io
import math
import os
import shutil
import threading
import time
from pathlib import Path
from typing import Any

from PIL import Image, ImageColor, ImageOps, features

from backend.db.conversion_repository import ConversionRepository
from backend.db.database import utc_now
from backend.services.events import EventBus

from .outputs import resolve_output_path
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

# 扩展名 → Pillow 格式映射（用于保持原格式压缩）
_EXT_TO_PIL_FORMAT: dict[str, str] = {
    ".jpg": "JPEG",
    ".jpeg": "JPEG",
    ".jpe": "JPEG",
    ".jfif": "JPEG",
    ".png": "PNG",
    ".webp": "WEBP",
    ".avif": "AVIF",
    ".heic": "HEIF",
    ".heif": "HEIF",
    ".tif": "TIFF",
    ".tiff": "TIFF",
}

# 图片压缩档位画质甜蜜点（对齐 Squoosh / Sharp / ImageOptim 行业标准，默认 balanced）
_IMG_COMPRESS_QUALITY: dict[str, dict[str, int]] = {
    "JPEG": {"visually_lossless": 88, "balanced": 80, "compact": 70},
    "WEBP": {"visually_lossless": 86, "balanced": 80, "compact": 68},
    "AVIF": {"visually_lossless": 74, "balanced": 65, "compact": 52},
    "HEIF": {"visually_lossless": 88, "balanced": 80, "compact": 70},
}


def _strip_opaque_alpha(img: Image.Image) -> Image.Image:
    """检测并剔除无用的全不透明 Alpha 通道（零像素损失，可为 AI 图/截图额外省 15%–25% 体积）。"""
    if img.mode == "RGBA":
        min_alpha, _ = img.getchannel("A").getextrema()
        if min_alpha == 255:
            return img.convert("RGB")
    elif img.mode == "LA":
        min_alpha, _ = img.getchannel("A").getextrema()
        if min_alpha == 255:
            return img.convert("L")
    return img


# 真彩 PNG 按档位自动限边上限（仅缩小不放大，彻底避免 256 色量化带来的色带/摩尔纹）
_PNG_COMPRESS_MAX_SIDE: dict[str, int | None] = {
    "visually_lossless": None,
    "balanced": 1440,
    "compact": 1024,
}


def resolve_keep_image_extension(source_path: str | Path) -> str:
    """为「保持原格式压缩」规范化输出扩展名。"""
    ext = Path(source_path).suffix.lower()
    if ext in (".jpeg", ".jpe", ".jfif"):
        return ".jpg"
    if ext == ".tif":
        return ".tiff"
    if ext in _EXT_TO_PIL_FORMAT:
        return ext
    # BMP / 未知静图格式统一以无损 PNG 压缩导出
    return ".png"


def _resolve_target_format(preset_format: str, source_path: str, raw_format: str | None) -> str:
    if preset_format != "KEEP":
        return preset_format
    ext = Path(source_path).suffix.lower()
    if ext in _EXT_TO_PIL_FORMAT:
        return _EXT_TO_PIL_FORMAT[ext]
    fmt = (raw_format or "").upper()
    if fmt in ("JPEG", "PNG", "WEBP", "AVIF", "HEIF", "TIFF"):
        return fmt
    return "PNG"


def _encode_image_bytes(img: Image.Image, target_format: str, save_kwargs: dict[str, Any]) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format=target_format, **save_kwargs)
    return buf.getvalue()


def _compress_to_target_kb(
    img: Image.Image,
    target_format: str,
    base_kwargs: dict[str, Any],
    target_kb: float,
    max_quality: int,
) -> tuple[bytes, int]:
    """通过二分查找在合理画质区间内尽量贴合目标体积上限。"""
    target_bytes = int(target_kb * 1024)
    min_q = 35 if target_format == "AVIF" else 45
    high = max(min_q, min(95, max_quality))
    low = min_q

    best_bytes = _encode_image_bytes(img, target_format, {**base_kwargs, "quality": high})
    best_q = high
    if len(best_bytes) <= target_bytes:
        return best_bytes, best_q

    # 最多 7 轮二分查找
    lo, hi = low, high
    fitting_bytes: bytes | None = None
    fitting_q = low
    for _ in range(7):
        if lo > hi:
            break
        mid = (lo + hi) // 2
        candidate = _encode_image_bytes(img, target_format, {**base_kwargs, "quality": mid})
        if len(candidate) <= target_bytes:
            fitting_bytes = candidate
            fitting_q = mid
            lo = mid + 1
        else:
            hi = mid - 1
            best_bytes = candidate
            best_q = mid

    if fitting_bytes is not None:
        return fitting_bytes, fitting_q
    return best_bytes, best_q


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
    preset_format = preset.image_format
    if not preset_format:
        raise ValueError(f"预设 {preset_id} 不是有效的图片预设")
    is_compress = preset.task_mode == "compress"

    started = time.perf_counter()
    repo.update(job_id, status="running", stage="读取图片", progress=10.0, started_at=utc_now())
    events.publish(job_id, "status", {"status": "running", "stage": "读取图片"})
    events.publish(job_id, "progress", {"progress": 10.0})

    try:
        if cancel_event.is_set():
            _finalize_cancelled(job_id, output_path, repo, events)
            return

        source_size = os.path.getsize(source_path) if os.path.isfile(source_path) else None

        with Image.open(source_path) as raw_img:
            raw_format = raw_img.format
            n_frames = getattr(raw_img, "n_frames", 1)

            # 压缩模式保护多帧动图，避免被静图流程压成单帧导致动画丢失
            if is_compress and n_frames > 1:
                src = Path(source_path)
                dst = Path(output_path)
                if src.suffix.lower() != dst.suffix.lower():
                    dst = resolve_output_path(src, dst.parent, src.suffix.lower(), suffix="_compressed")
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)
                final_output = str(dst)
                output_size = os.path.getsize(final_output)
                repo.append_log(job_id, "检测到多帧动图，为避免丢失动画帧已保留原文件")
                repo.update(
                    job_id,
                    output_path=final_output,
                    status="completed",
                    stage="动图保持原样",
                    progress=100.0,
                    output_size=output_size,
                    completed_at=utc_now(),
                )
                events.publish(job_id, "progress", {"progress": 100.0, "output_size": output_size})
                events.publish(job_id, "status", {"status": "completed", "stage": "动图保持原样"})
                events.publish(job_id, "complete", {"job_id": job_id, "status": "completed"})
                return

            raw_img.load()
            icc_profile = raw_img.info.get("icc_profile")
            exif_bytes = _prepare_exif_bytes(raw_img)

            # 按 EXIF 自动旋转摆正
            img = ImageOps.exif_transpose(raw_img)

        target_format = _resolve_target_format(preset_format, source_path, raw_format)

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

        _emit(job_id, repo, events, progress=70.0, stage=f"{'压缩' if is_compress else '编码'} {target_format}")

        level = str(options.get("compression_level") or "balanced")
        if level not in ("visually_lossless", "balanced", "compact"):
            level = "balanced"

        compression_ratio: int | None = None
        if is_compress and options.get("compression_ratio") is not None:
            try:
                compression_ratio = max(10, min(80, int(options["compression_ratio"])))
            except (TypeError, ValueError):
                compression_ratio = None

        # 压缩模式默认剥离冗余 EXIF，但始终默认保留 ICC 色彩配置以防广色域照片偏色
        keep_metadata = (
            bool(options.get("keep_metadata", False))
            if is_compress
            else (options.get("keep_metadata", True) is not False)
        )
        keep_icc = options.get("keep_icc", True) is not False if is_compress else keep_metadata
        lossless = bool(options.get("lossless", False))

        if is_compress and target_format in _IMG_COMPRESS_QUALITY:
            default_q = _IMG_COMPRESS_QUALITY[target_format][level]
        else:
            default_q = 65 if target_format == "AVIF" else 85
        quality = _clamp_int(options.get("quality"), 1, 100, default_q)

        # 压缩模式自动剔除无用的全不透明 Alpha 通道（零损瘦身）
        if is_compress and target_format in ("PNG", "WEBP", "AVIF", "HEIF", "TIFF"):
            img = _strip_opaque_alpha(img)

        # 真彩 PNG 瘦身策略：始终保持 24-bit/32-bit 真彩色（绝不做 256 色调色板量化，杜绝人像与渐变色带/摩尔纹）
        # 当未手动指定 max_side 且非纯无损锁定时，按档位或手动压缩比例做高质量 LANCZOS 等比缩边
        if is_compress and target_format == "PNG" and not lossless and max_side_raw is None:
            cur_max = max(img.size)
            auto_max_side: int | None = None
            if compression_ratio is not None:
                scale = math.sqrt(max(0.15, 1.0 - compression_ratio / 100.0))
                if scale < 0.99:
                    auto_max_side = max(320, round(cur_max * scale))
            else:
                auto_max_side = _PNG_COMPRESS_MAX_SIDE.get(level)
            if auto_max_side and cur_max > auto_max_side:
                img = img.copy()
                img.thumbnail((auto_max_side, auto_max_side), Image.Resampling.LANCZOS)

        save_kwargs: dict[str, Any] = {}
        if target_format == "JPEG":
            # 标准 4:2:0 采样配合 optimize + progressive，在肉眼几乎无差异的前提下比 4:4:4 省 30%–45% 体积
            save_kwargs = {"quality": quality, "optimize": True, "progressive": True}
        elif target_format == "PNG":
            save_kwargs = {"optimize": True, "compress_level": 9 if is_compress else 6}
        elif target_format == "WEBP":
            save_kwargs = {
                "quality": quality,
                "lossless": lossless,
                "method": 6 if is_compress else 4,
            }
        elif target_format == "AVIF":
            save_kwargs = {
                "quality": 100 if lossless else quality,
                "speed": 5 if (is_compress and level == "visually_lossless") else 6,
            }
        elif target_format == "HEIF":
            if not _HEIF_AVAILABLE:
                raise RuntimeError("当前环境未安装 pillow-heif，无法导出 HEIC")
            save_kwargs = {"quality": -1 if lossless else quality}
        elif target_format == "TIFF":
            save_kwargs = {"compression": "tiff_deflate"}
        elif target_format == "BMP":
            save_kwargs = {}
        elif target_format == "ICO":
            max_dim = min(256, max(img.size))
            sizes = [(s, s) for s in (256, 128, 64, 48, 32, 16) if s <= max_dim]
            if not sizes:
                sizes = [(max(16, max_dim), max(16, max_dim))]
            save_kwargs = {"sizes": sizes}

        if target_format in ("JPEG", "PNG", "WEBP", "AVIF", "HEIF", "TIFF"):
            if keep_metadata and exif_bytes:
                save_kwargs["exif"] = exif_bytes
            if keep_icc and icc_profile:
                save_kwargs["icc_profile"] = icc_profile

        Path(output_path).parent.mkdir(parents=True, exist_ok=True)

        # 压缩模式支持按目标体积（KB）或手动压缩比例在质量底线内二分逼近
        target_size_kb_raw = options.get("target_size_kb") if is_compress else None
        target_size_kb: float | None = None
        if target_size_kb_raw is not None:
            try:
                parsed_kb = float(target_size_kb_raw)
                if parsed_kb > 0:
                    target_size_kb = parsed_kb
            except (TypeError, ValueError):
                target_size_kb = None
        if target_size_kb is None and compression_ratio is not None and source_size:
            target_size_kb = max(10.0, (source_size * (1.0 - compression_ratio / 100.0)) / 1024.0)

        used_quality = quality
        if (
            target_size_kb is not None
            and not lossless
            and target_format in ("JPEG", "WEBP", "AVIF", "HEIF")
        ):
            max_search_q = 95 if compression_ratio is not None else quality
            encoded_bytes, used_quality = _compress_to_target_kb(
                img, target_format, save_kwargs, target_size_kb, max_search_q
            )
            Path(output_path).write_bytes(encoded_bytes)
        else:
            img.save(output_path, format=target_format, **save_kwargs)

        if cancel_event.is_set():
            _finalize_cancelled(job_id, output_path, repo, events)
            return

        final_output = output_path
        output_size = os.path.getsize(output_path) if os.path.isfile(output_path) else None
        stage = "已完成"
        elapsed_ms = round((time.perf_counter() - started) * 1000)

        # 防体积反向膨胀：压缩后若体积未减小，直接保留原文件副本（100% 原始画质）
        prevent_bloat = bool(options.get("prevent_bloat", is_compress))
        if (
            prevent_bloat
            and source_size is not None
            and output_size is not None
            and output_size >= source_size
        ):
            src = Path(source_path)
            dst = Path(output_path)
            _remove_output(output_path)
            if src.suffix.lower() != dst.suffix.lower():
                dst = resolve_output_path(src, dst.parent, src.suffix.lower(), suffix="_compressed")
            shutil.copy2(src, dst)
            final_output = str(dst)
            output_size = os.path.getsize(final_output)
            stage = "已保留原画质"
            repo.append_log(job_id, f"压缩后体积未减小，已直接保留原文件（耗时 {elapsed_ms} ms）")
        else:
            action = "图片压缩完成" if is_compress else "图片转换完成"
            detail = f"{target_format}（Q{used_quality}）" if target_size_kb else target_format
            repo.append_log(job_id, f"{action}：{detail}，耗时 {elapsed_ms} ms")

        repo.update(
            job_id,
            output_path=final_output,
            status="completed",
            stage=stage,
            progress=100.0,
            output_size=output_size,
            completed_at=utc_now(),
        )
        events.publish(
            job_id,
            "progress",
            {"progress": 100.0, "output_size": output_size},
        )
        events.publish(job_id, "status", {"status": "completed", "stage": stage})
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
