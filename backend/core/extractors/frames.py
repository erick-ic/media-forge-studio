import subprocess
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageOps

from backend.core.cancellation import check_cancelled


@dataclass
class FrameSample:
    index: int
    position: float
    timestamp: float
    gray: Image.Image


class FrameExtractor:
    def __init__(self, thumbnails_root: Path) -> None:
        self.thumbnails_root = thumbnails_root

    @staticmethod
    def _decode(path: Path, timestamp: float, hardware: bool) -> bytes:
        command = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin"]
        command.extend(["-ss", f"{timestamp:.3f}"])
        if hardware:
            command.extend(["-hwaccel", "videotoolbox"])
        else:
            command.extend(["-threads", "2"])
        command.extend([
            "-i", str(path), "-map", "0:v:0", "-frames:v", "1",
            "-an", "-sn", "-dn", "-f", "image2pipe", "-vcodec", "mjpeg", "-q:v", "3", "pipe:1",
        ])
        try:
            result = subprocess.run(command, capture_output=True, timeout=45, check=False)
        except FileNotFoundError as error:
            raise RuntimeError("未找到 ffmpeg，请先安装 FFmpeg") from error
        except subprocess.TimeoutExpired as error:
            raise RuntimeError(f"抽取 {timestamp:.2f}s 处的视频帧超时") from error
        if result.returncode != 0 or not result.stdout:
            message = result.stderr.decode("utf-8", errors="replace").strip()
            raise RuntimeError(message[-500:] or "FFmpeg 未返回有效视频帧")
        return result.stdout

    @staticmethod
    def _image(data: bytes) -> Image.Image:
        try:
            with Image.open(BytesIO(data)) as image:
                image.load()
                return image.convert("RGB")
        except Exception as error:
            raise RuntimeError("FFmpeg 返回了无法解析的图像") from error

    def extract(self, path: Path, file_id: str, duration: float,
                frame_count: int, cancel_event=None) -> tuple[list[FrameSample], str, list[str]]:
        check_cancelled(cancel_event)
        destination = self.thumbnails_root / file_id
        destination.mkdir(parents=True, exist_ok=True)
        hardware = True
        warnings: list[str] = []
        samples: list[FrameSample] = []
        for index in range(frame_count):
            check_cancelled(cancel_event)
            position = (index + 0.5) / frame_count
            timestamp = min(max(0.0, duration * position), max(0.0, duration - 0.05))
            try:
                data = self._decode(path, timestamp, hardware)
                image = self._image(data)
            except RuntimeError:
                check_cancelled(cancel_event)
                if not hardware:
                    raise
                hardware = False
                warnings.append("硬件解码失败，已自动切换为软件解码")
                data = self._decode(path, timestamp, False)
                image = self._image(data)

            check_cancelled(cancel_event)
            thumbnail = ImageOps.contain(image, (320, 180), Image.Resampling.LANCZOS)
            thumbnail.save(destination / f"{index:02d}.jpg", "JPEG", quality=82, optimize=True)
            gray = image.convert("L").resize((32, 32), Image.Resampling.LANCZOS)
            samples.append(FrameSample(index, position, timestamp, gray))
        return samples, "videotoolbox" if hardware else "software", warnings
