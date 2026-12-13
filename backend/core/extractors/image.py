from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageOps

try:
    import pillow_heif

    pillow_heif.register_heif_opener()
except ImportError:
    pass

from backend.core.cancellation import check_cancelled


# 预览图长边上限，与视频抽帧预览同级，保证界面展示风格一致
PREVIEW_MAX_SIDE = 320


def probe_image(path: Path, cancel_event=None) -> dict:
    check_cancelled(cancel_event)
    try:
        with Image.open(path) as image:
            image.load()
            oriented = ImageOps.exif_transpose(image)
            width, height = oriented.size
            if width <= 0 or height <= 0:
                raise RuntimeError("图片分辨率无效")
            return {
                "duration": None,
                "width": width,
                "height": height,
                "bitrate": None,
                "codec": None,
                "fps": None,
                "format_name": oriented.format or image.format or path.suffix.lstrip(".").upper(),
            }
    except Exception as error:
        # 统一包装为运行时错误，避免 PIL 内部异常类型泄漏到上层
        raise RuntimeError(f"无法读取图片: {error}") from error


@dataclass
class ImageSample:
    position: float
    gray: Image.Image


class ImageFeatureExtractor:
    def __init__(self, thumbnails_root: Path) -> None:
        self.thumbnails_root = thumbnails_root

    def extract(self, path: Path, file_id: str, cancel_event=None) -> tuple[list[ImageSample], str, list[str]]:
        check_cancelled(cancel_event)
        destination = self.thumbnails_root / file_id
        destination.mkdir(parents=True, exist_ok=True)
        warnings: list[str] = []
        try:
            with Image.open(path) as image:
                image.load()
                oriented = ImageOps.exif_transpose(image)
                if oriented.mode not in ("RGB", "L"):
                    oriented = oriented.convert("RGB")
                # 生成与视频抽帧预览一致的轻量缩略图，写入 00.jpg，供前端展示
                preview = ImageOps.contain(
                    oriented, (PREVIEW_MAX_SIDE, PREVIEW_MAX_SIDE), Image.Resampling.LANCZOS
                )
                preview.save(destination / "00.jpg", "JPEG", quality=82, optimize=True)
                gray = oriented.convert("L").resize((32, 32), Image.Resampling.LANCZOS)
        except Exception as error:
            raise RuntimeError(f"无法提取图片特征: {error}") from error
        return [ImageSample(0.0, gray)], "pil", warnings
