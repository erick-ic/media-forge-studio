"""转换输出路径解析：默认目录、防覆盖递增命名、禁止覆盖源文件。"""
from pathlib import Path


def resolve_output_path(
    source_path: str | Path,
    output_dir: str | Path,
    extension: str,
    *,
    suffix: str = "_converted",
) -> Path:
    """为输出文件生成一个不与现有文件冲突、且不等于源文件的路径。

    命名规则：`<源文件名><suffix><ext>`，冲突时追加 `_1`、`_2`……
    """
    source = Path(source_path)
    out_dir = Path(output_dir).expanduser()
    out_dir.mkdir(parents=True, exist_ok=True)
    ext = extension if extension.startswith(".") else f".{extension}"
    stem = source.stem
    candidate = out_dir / f"{stem}{suffix}{ext}"
    index = 1
    while candidate.exists():
        # 源文件本身不会等于带后缀的候选名，但若源恰好同名则继续递增
        candidate = out_dir / f"{stem}{suffix}_{index}{ext}"
        index += 1
    # 最终兜底：确保输出路径解析后不等于源文件解析路径
    if candidate.resolve() == source.resolve():
        candidate = out_dir / f"{stem}{suffix}_{index}{ext}"
    return candidate
