"""转换预设定义与 FFmpeg 参数数组构造。

所有输出均为参数数组（list[str]），调用方直接传给 subprocess，禁止字符串拼接。
"""
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class Preset:
    id: str
    label: str
    description: str
    extension: str
    # remux=无损换壳 / hw=硬件编码 / sw=软件编码 / audio=仅提取音频 / image=图片转换
    encoder_kind: str
    video_encoder: str | None
    # video | image
    media_kind: str = "video"
    # Pillow 目标格式名（仅图片预设使用）
    image_format: str | None = None
    # MP4 / MOV 写入完成后移动 moov  atom，便于流式播放
    faststart: bool = False
    # HEVC 硬编必须打 hvc1 标签，否则 QuickTime 等不认
    hvc1_tag: bool = False
    # 默认音频策略：copy 直接复制 / aac 转码 / None 表示该预设无音频
    default_audio: str | None = "copy"
    # 图片预设能力标记，供前端按需展示参数控件
    supports_quality: bool = True
    supports_lossless: bool = False
    supports_alpha: bool = True


PRESETS: dict[str, Preset] = {
    "remux": Preset(
        id="remux",
        label="无损换壳（MP4）",
        description="不重新编码，直接复制音视频流到 MP4，速度极快、画质无损",
        extension=".mp4",
        encoder_kind="remux",
        video_encoder=None,
        faststart=True,
        default_audio="copy",
    ),
    "mp4_h264_hw": Preset(
        id="mp4_h264_hw",
        label="MP4 · H.264（硬件加速）",
        description="使用 VideoToolbox 硬件编码 H.264，速度快、体积适中",
        extension=".mp4",
        encoder_kind="hw",
        video_encoder="h264_videotoolbox",
        faststart=True,
        default_audio="aac",
    ),
    "mp4_hevc_hw": Preset(
        id="mp4_hevc_hw",
        label="MP4 · HEVC/H.265（硬件加速）",
        description="VideoToolbox 硬件编码 HEVC，同等画质体积更小，带 hvc1 标签",
        extension=".mp4",
        encoder_kind="hw",
        video_encoder="hevc_videotoolbox",
        faststart=True,
        hvc1_tag=True,
        default_audio="aac",
    ),
    "mp4_h264_sw": Preset(
        id="mp4_h264_sw",
        label="MP4 · H.264（软件 x264）",
        description="libx264 软件编码，兼容性与画质最佳，速度较慢",
        extension=".mp4",
        encoder_kind="sw",
        video_encoder="libx264",
        faststart=True,
        default_audio="aac",
    ),
    "mkv_av1_sw": Preset(
        id="mkv_av1_sw",
        label="MKV · AV1（软件 SVT-AV1）",
        description="libsvtav1 软件编码 AV1，高压缩率，编码较慢",
        extension=".mkv",
        encoder_kind="sw",
        video_encoder="libsvtav1",
        default_audio="copy",
    ),
    "webm_vp9": Preset(
        id="webm_vp9",
        label="WebM · VP9（软件）",
        description="libvpx-vp9 编码 WebM，适合网页分享",
        extension=".webm",
        encoder_kind="sw",
        video_encoder="libvpx-vp9",
        default_audio="copy",
    ),
    "mov_prores_hw": Preset(
        id="mov_prores_hw",
        label="MOV · ProRes（硬件加速）",
        description="VideoToolbox 硬件编码 Apple ProRes，适合后期剪辑",
        extension=".mov",
        encoder_kind="hw",
        video_encoder="prores_videotoolbox",
        default_audio="copy",
    ),
    "audio_extract": Preset(
        id="audio_extract",
        label="提取音频（MP3）",
        description="去除视频流，仅提取音频并转为 MP3",
        extension=".mp3",
        encoder_kind="audio",
        video_encoder=None,
        default_audio=None,
    ),
    # ---- 图片格式转换预设 ----
    "img_jpeg": Preset(
        id="img_jpeg",
        label="JPEG（通用压缩）",
        description="兼容性最好的照片格式，体积小，透明区域自动铺底色",
        extension=".jpg",
        encoder_kind="image",
        video_encoder=None,
        media_kind="image",
        image_format="JPEG",
        default_audio=None,
        supports_quality=True,
        supports_lossless=False,
        supports_alpha=False,
    ),
    "img_png": Preset(
        id="img_png",
        label="PNG（无损透明）",
        description="无损压缩并完整保留透明通道，适合截图、图标与设计稿",
        extension=".png",
        encoder_kind="image",
        video_encoder=None,
        media_kind="image",
        image_format="PNG",
        default_audio=None,
        supports_quality=False,
        supports_lossless=False,
        supports_alpha=True,
    ),
    "img_webp": Preset(
        id="img_webp",
        label="WebP（现代网页）",
        description="体积明显小于 JPEG/PNG，支持透明通道与无损模式",
        extension=".webp",
        encoder_kind="image",
        video_encoder=None,
        media_kind="image",
        image_format="WEBP",
        default_audio=None,
        supports_quality=True,
        supports_lossless=True,
        supports_alpha=True,
    ),
    "img_avif": Preset(
        id="img_avif",
        label="AVIF（极致压缩）",
        description="新一代高压缩率格式，同等画质体积最小，支持透明与无损",
        extension=".avif",
        encoder_kind="image",
        video_encoder=None,
        media_kind="image",
        image_format="AVIF",
        default_audio=None,
        supports_quality=True,
        supports_lossless=True,
        supports_alpha=True,
    ),
    "img_heic": Preset(
        id="img_heic",
        label="HEIC（Apple 高效）",
        description="macOS / iOS 原生高效图像格式，画质细腻且体积小",
        extension=".heic",
        encoder_kind="image",
        video_encoder=None,
        media_kind="image",
        image_format="HEIF",
        default_audio=None,
        supports_quality=True,
        supports_lossless=True,
        supports_alpha=True,
    ),
    "img_tiff": Preset(
        id="img_tiff",
        label="TIFF（无损归档）",
        description="Deflate 无损压缩，保留细节与透明通道，适合后期与归档",
        extension=".tiff",
        encoder_kind="image",
        video_encoder=None,
        media_kind="image",
        image_format="TIFF",
        default_audio=None,
        supports_quality=False,
        supports_lossless=False,
        supports_alpha=True,
    ),
    "img_bmp": Preset(
        id="img_bmp",
        label="BMP（无压缩位图）",
        description="未压缩 RGB 位图，适合老旧软件或嵌入式工具读取",
        extension=".bmp",
        encoder_kind="image",
        video_encoder=None,
        media_kind="image",
        image_format="BMP",
        default_audio=None,
        supports_quality=False,
        supports_lossless=False,
        supports_alpha=False,
    ),
    "img_ico": Preset(
        id="img_ico",
        label="ICO（多尺寸图标）",
        description="自动生成多档尺寸（最高 256×256），适合应用与网站图标",
        extension=".ico",
        encoder_kind="image",
        video_encoder=None,
        media_kind="image",
        image_format="ICO",
        default_audio=None,
        supports_quality=False,
        supports_lossless=False,
        supports_alpha=True,
    ),
}


def get_preset(preset_id: str) -> Preset:
    if preset_id not in PRESETS:
        raise ValueError(f"未知的转换预设: {preset_id}")
    return PRESETS[preset_id]


def _clamp(value: Any, low: int, high: int) -> int | None:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return max(low, min(high, number))


def _positive_number(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def build_args(
    preset_id: str,
    options: dict[str, Any],
    source_path: str,
    output_path: str,
) -> list[str]:
    """根据预设与高级选项构造完整的 ffmpeg 参数数组（含 ffmpeg 可执行文件名）。"""
    preset = get_preset(preset_id)
    args: list[str] = ["ffmpeg", "-y"]

    # 时间裁剪：作为输出选项，-to 为相对文件起始的绝对时间戳
    start = options.get("start")
    end = options.get("end")
    has_trim = start is not None or end is not None

    args += ["-i", str(source_path)]

    if has_trim and preset.encoder_kind != "remux":
        if start is not None:
            args += ["-ss", f"{float(start):.3f}"]
        if end is not None:
            args += ["-to", f"{float(end):.3f}"]

    resolution = options.get("resolution")
    quality = _clamp(options.get("quality"), 1, 100)
    audio_choice = options.get("audio")

    if preset.encoder_kind == "audio":
        # 提取音频：丢弃视频流，转 MP3
        args += ["-vn", "-c:a", "libmp3lame", "-b:a", "192k"]
    elif preset.encoder_kind == "remux":
        # 无损换壳：直接复制，忽略缩放/质量等转码参数
        args += ["-c", "copy"]
    else:
        # 转码：视频滤镜（缩放）
        if resolution:
            height = int(resolution)
            args += ["-vf", f"scale=-2:{height}"]
        # 视频编码器
        args += ["-c:v", preset.video_encoder]
        if preset.hvc1_tag:
            args += ["-tag:v", "hvc1"]
        # 目标码率对齐源文件（约 105%），避免低码率源重编码后体积反向膨胀
        source_bitrate = _positive_number(options.get("source_video_bitrate"))
        target_bitrate = int(source_bitrate * 1.05) if source_bitrate else None
        if target_bitrate:
            args += [
                "-b:v", str(target_bitrate),
                "-maxrate", str(int(target_bitrate * 1.25)),
                "-bufsize", str(target_bitrate * 2),
            ]
        elif quality is not None:
            # 未拿到源码率时按质量取值：硬编用 -q:v，软编映射到常用 CRF 区间
            if preset.encoder_kind == "hw":
                args += ["-q:v", str(quality)]
            else:
                args += ["-crf", str(round(51 - quality * 0.38))]
        # 音频
        audio = audio_choice or preset.default_audio
        if audio == "mute":
            args += ["-an"]
        elif audio == "aac":
            args += ["-c:a", "aac", "-b:a", "192k"]
        else:
            # 默认 copy：若容器不兼容会由 ffmpeg 报错并标记任务失败
            args += ["-c:a", "copy"]

    if preset.faststart:
        args += ["-movflags", "+faststart"]

    args.append(str(output_path))
    return args
