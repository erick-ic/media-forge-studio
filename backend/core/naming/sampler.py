"""面向视觉模型（VLM）的视频关键帧采样器。

与查重用 FrameExtractor 共用 VideoToolbox 硬件优先 + 软解降级策略，但：
1. 采样区间避开片头片尾（默认 8%–92%），降低黑屏/片尾字幕占比；
2. 同时产出高清晰度推理帧（长边 640px base64 JPEG）与前端预览缩略图（320×180）。
"""
from __future__ import annotations

import base64
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageOps

try:
    import pillow_heif

    pillow_heif.register_heif_opener()
except Exception:
    pass

from backend.core.cancellation import check_cancelled
from backend.core.extractors.frames import FrameExtractor


def _encode_vlm_frame(image: Image.Image, max_side: int = 640, quality: int = 82) -> str:
    resized = ImageOps.contain(image, (max_side, max_side), Image.Resampling.LANCZOS)
    buffer = BytesIO()
    resized.save(buffer, format="JPEG", quality=quality, optimize=True)
    return base64.b64encode(buffer.getvalue()).decode("ascii")


def recommended_frame_count(duration: float) -> int:
    """按视频时长动态推荐关键帧数量（4–16 帧），兼顾短视频速度与长视频覆盖率。"""
    if duration <= 15:
        return 4
    if duration <= 60:
        return 6
    if duration <= 180:
        return 8
    if duration <= 600:
        return 12
    return 16


def sample_video_keyframes(
    path: Path,
    duration: float,
    frame_count: int,
    thumbs_dir: Path,
    cancel_event=None,
    on_frame=None,
) -> tuple[list[str], list[str], str]:
    """抽取视频关键帧，返回 (base64_frames, thumbnail_filenames, decoder_name)。"""
    check_cancelled(cancel_event)
    count = max(1, min(16, int(frame_count)))
    # 帧数较多时略微降低单帧推理边长，避免超出本地视觉模型上下文或明显拖慢速度
    vlm_max_side = 512 if count > 8 else 640
    thumbs_dir.mkdir(parents=True, exist_ok=True)

    extractor = FrameExtractor(thumbs_dir.parent)
    hardware = True
    images_b64: list[str] = []
    thumb_names: list[str] = []

    # 避开首尾黑屏：单帧取中点，多帧在 [8%, 92%] 均匀分布
    if count == 1:
        positions = [0.5]
    else:
        start_ratio, end_ratio = 0.08, 0.92
        step = (end_ratio - start_ratio) / (count - 1)
        positions = [start_ratio + i * step for i in range(count)]

    last_error: RuntimeError | None = None
    for index, pos in enumerate(positions):
        check_cancelled(cancel_event)
        timestamp = min(max(0.0, duration * pos), max(0.0, duration - 0.05))
        image: Image.Image | None = None
        try:
            image = extractor._sample(path, timestamp, hardware)
        except RuntimeError as error:
            check_cancelled(cancel_event)
            last_error = error
            if hardware:
                try:
                    image = extractor._sample(path, timestamp, False)
                except RuntimeError as sw_error:
                    last_error = sw_error
                    image = None
                else:
                    hardware = False

        if image is None:
            continue

        check_cancelled(cancel_event)
        images_b64.append(_encode_vlm_frame(image, max_side=vlm_max_side))
        thumb_name = f"{index:02d}.jpg"
        thumb = ImageOps.contain(image, (320, 180), Image.Resampling.LANCZOS)
        thumb.save(thumbs_dir / thumb_name, "JPEG", quality=82, optimize=True)
        thumb_names.append(thumb_name)
        if on_frame is not None:
            on_frame(index + 1, count, list(thumb_names))

    if not images_b64:
        raise last_error or RuntimeError("无法从该视频中抽取有效关键帧")

    return images_b64, thumb_names, "videotoolbox" if hardware else "software"


def _flatten_to_rgb(image: Image.Image) -> Image.Image:
    """将含透明通道或调色板的图片平滑合成为 RGB（白底），便于 JPEG 编码给视觉模型。"""
    if image.mode in ("RGBA", "LA") or (image.mode == "P" and "transparency" in image.info):
        rgba = image.convert("RGBA")
        bg = Image.new("RGB", rgba.size, (255, 255, 255))
        bg.paste(rgba, mask=rgba.split()[-1])
        return bg
    if image.mode != "RGB":
        return image.convert("RGB")
    return image


def sample_image_for_vlm(
    path: Path,
    thumbs_dir: Path,
    cancel_event=None,
) -> tuple[list[str], list[str], dict[str, int]]:
    """读取单张本地图片并生成 VLM 推理帧与预览缩略图，返回 (base64_list, thumb_names, metadata)。"""
    check_cancelled(cancel_event)
    thumbs_dir.mkdir(parents=True, exist_ok=True)
    try:
        with Image.open(path) as raw:
            transposed = ImageOps.exif_transpose(raw)
            width, height = transposed.size
            rgb = _flatten_to_rgb(transposed)
    except Exception as error:
        raise RuntimeError(f"无法读取图片文件: {error}") from error

    check_cancelled(cancel_event)
    # 非思考模型推理极快（~1s），单图保留 768px 高清晰度以确保姿势、服饰纹理与细节识别准确
    img_b64 = _encode_vlm_frame(rgb, max_side=768, quality=86)
    thumb_name = "00.jpg"
    thumb = ImageOps.contain(rgb, (360, 240), Image.Resampling.LANCZOS)
    thumb.save(thumbs_dir / thumb_name, "JPEG", quality=84, optimize=True)
    return [img_b64], [thumb_name], {"width": width, "height": height}
