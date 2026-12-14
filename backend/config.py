from pathlib import Path
from typing import Literal


ROOT_DIR = Path(__file__).resolve().parent.parent

MediaKind = Literal["video", "image"]


def default_conversion_output_dir() -> Path:
    """视频转换产物的默认输出目录（用户可在设置中覆盖）。"""
    return Path.home() / "Downloads" / "ConvertedVideos"


def default_image_conversion_output_dir() -> Path:
    """图片转换产物的默认输出目录（用户可在设置中覆盖）。"""
    return Path.home() / "Downloads" / "ConvertedImages"


def default_video_compression_output_dir() -> Path:
    """视频压缩产物的默认输出目录（用户可在设置中覆盖）。"""
    return Path.home() / "Downloads" / "CompressedVideos"


def default_image_compression_output_dir() -> Path:
    """图片压缩产物的默认输出目录（用户可在设置中覆盖）。"""
    return Path.home() / "Downloads" / "CompressedImages"


class Settings:
    def __init__(self, data_dir: Path | None = None) -> None:
        import os

        self.data_dir = data_dir or Path(
            os.environ.get(
                "MEDIA_FORGE_DATA_DIR",
                os.environ.get(
                    "MEDIA_DEDUP_DATA_DIR",
                    os.environ.get(
                        "VID_DEDUP_DATA_DIR",
                        str(Path.home() / "Library" / "Caches" / "media-forge-studio"),
                    ),
                ),
            )
        ).expanduser().resolve()
        self.database_path = self.data_dir / "app.db"
        self.uploads_dir = self.data_dir / "uploads"
        self.thumbnails_dir = self.data_dir / "thumbnails"
        self.conversion_tmp_dir = self.data_dir / "conversion_tmp"
        self.naming_thumbs_dir = self.data_dir / "naming_thumbs"
        self.frontend_dist = ROOT_DIR / "frontend" / "dist"
        self.supported_extensions = {
            ".mp4", ".m4v", ".mov", ".qt", ".mkv", ".webm", ".avi", ".divx",
            ".wmv", ".asf", ".flv", ".f4v", ".3gp", ".3g2", ".ogv",
            ".mpg", ".mpeg", ".mpe", ".m1v", ".m2v", ".vob", ".ts", ".mts",
            ".m2ts", ".m2t", ".trp", ".tod", ".mxf", ".dv", ".rmvb", ".rm",
        }
        self.supported_image_extensions = {
            ".jpg", ".jpeg", ".jpe", ".jfif", ".png", ".webp", ".gif", ".bmp",
            ".tif", ".tiff", ".heic", ".heif", ".avif",
        }
        for directory in (
            self.data_dir,
            self.uploads_dir,
            self.thumbnails_dir,
            self.conversion_tmp_dir,
            self.naming_thumbs_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)

    def supported_extensions_for(self, kind: MediaKind) -> set[str]:
        # 图片与视频共用同一套上传/发现/缓存流程，仅按类型过滤扩展名
        if kind == "image":
            return self.supported_image_extensions
        return self.supported_extensions


settings = Settings()
