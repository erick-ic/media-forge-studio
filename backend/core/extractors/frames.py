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
    # 部分视频的容器时长晚于真实末帧，靠近结尾的时间点可能取不到画面，按绝对与相对偏移回退重试
    RETRY_OFFSETS = (0.0, 1.5, 4.0, 8.0)
    RETRY_FRACTIONS = (0.9, 0.8)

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

    @classmethod
    def _retry_positions(cls, timestamp: float):
        tried: set[float] = set()
        for offset in cls.RETRY_OFFSETS:
            position = max(0.0, round(timestamp - offset, 3))
            if position not in tried:
                tried.add(position)
                yield position
        for fraction in cls.RETRY_FRACTIONS:
            position = round(timestamp * fraction, 3)
            if position > 0 and position not in tried:
                tried.add(position)
                yield position

    def _sample(self, path: Path, timestamp: float, hardware: bool) -> Image.Image:
        last_error: RuntimeError | None = None
        for position in self._retry_positions(timestamp):
            try:
                return self._image(self._decode(path, position, hardware))
            except RuntimeError as error:
                last_error = error
        raise last_error or RuntimeError("FFmpeg 未返回有效视频帧")

    def extract(self, path: Path, file_id: str, duration: float,
                frame_count: int, cancel_event=None) -> tuple[list[FrameSample], str, list[str]]:
        check_cancelled(cancel_event)
        destination = self.thumbnails_root / file_id
        destination.mkdir(parents=True, exist_ok=True)
        hardware = True
        warnings: list[str] = []
        samples: list[FrameSample] = []
        last_image: Image.Image | None = None
        for index in range(frame_count):
            check_cancelled(cancel_event)
            position = (index + 0.5) / frame_count
            timestamp = min(max(0.0, duration * position), max(0.0, duration - 0.05))
            image: Image.Image | None = None
            last_error: RuntimeError | None = None
            try:
                image = self._sample(path, timestamp, hardware)
            except RuntimeError as error:
                check_cancelled(cancel_event)
                last_error = error
                if hardware:
                    try:
                        image = self._sample(path, timestamp, False)
                    except RuntimeError:
                        image = None
                    else:
                        hardware = False
                        warnings.append("硬件解码失败，已自动切换为软件解码")

            if image is None:
                # 文件被截断或片段损坏时，后面的时间点可能没有画面，沿用上一帧保证帧数一致
                if last_image is None:
                    raise last_error or RuntimeError("FFmpeg 未返回有效视频帧")
                warnings.append(f"第 {index + 1} 帧无法读取，已沿用上一帧")
                image = last_image

            check_cancelled(cancel_event)
            thumbnail = ImageOps.contain(image, (320, 180), Image.Resampling.LANCZOS)
            thumbnail.save(destination / f"{index:02d}.jpg", "JPEG", quality=82, optimize=True)
            gray = image.convert("L").resize((32, 32), Image.Resampling.LANCZOS)
            samples.append(FrameSample(index, position, timestamp, gray))
            last_image = image
        return samples, "videotoolbox" if hardware else "software", warnings
