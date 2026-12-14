"""FFmpeg 转换执行器：运行子进程、解析 -progress、取消清理半成品。

- 使用 `-progress pipe:1 -nostats -loglevel warning`，stdout 仅含进度键值对。
- stderr 由后台线程收集，避免管道缓冲区填满导致死锁。
- 取消：先 SIGTERM，3 秒未退再 SIGKILL，并删除半成品输出。
"""
import os
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

from backend.db.conversion_repository import ConversionRepository
from backend.db.database import utc_now
from backend.services.events import EventBus

from .outputs import resolve_output_path

# 进度事件节流间隔（秒），对应 SSE ≤ 5 次/秒
_PROGRESS_THROTTLE = 0.2


def _terminate_process(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    process.terminate()  # SIGTERM
    try:
        process.wait(timeout=3)
    except subprocess.TimeoutExpired:
        process.kill()  # SIGKILL
        try:
            process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            pass


def _remove_output(output_path: str) -> None:
    try:
        if os.path.isfile(output_path):
            os.remove(output_path)
    except OSError:
        pass


def _parse_speed(value: str | None) -> float | None:
    if not value:
        return None
    text = value.strip().rstrip("x")
    try:
        return float(text)
    except ValueError:
        return None


def _emit_progress(
    job_id: str,
    fields: dict[str, str],
    duration_sec: float | None,
    repo: ConversionRepository,
    events: EventBus,
    last_emit_monotonic: list[float],
) -> None:
    """根据当前进度块计算百分比/速度/ETA，节流后持久化并发布事件。"""
    now = time.monotonic()
    if now - last_emit_monotonic[0] < _PROGRESS_THROTTLE:
        return
    last_emit_monotonic[0] = now

    out_time_us = fields.get("out_time_us")
    percent: float | None = None
    if out_time_us and duration_sec:
        try:
            percent = max(0.0, min(100.0, float(out_time_us) / (duration_sec * 1_000_000) * 100))
        except (TypeError, ValueError):
            percent = None
    speed = _parse_speed(fields.get("speed"))
    eta: float | None = None
    if speed and speed > 0 and percent is not None and duration_sec:
        eta = max(0.0, duration_sec * (1 - percent / 100) / speed)

    total_size = fields.get("total_size")
    output_size: int | None = None
    if total_size and total_size.isdigit():
        output_size = int(total_size)

    # 仅在解析到有效值时更新，避免用 None 覆盖已有进度导致前端进度条回退
    updates: dict[str, Any] = {}
    if percent is not None:
        updates["progress"] = round(percent, 2)
    if speed is not None:
        updates["speed"] = round(speed, 3)
    if eta is not None:
        updates["eta_seconds"] = round(eta, 1)
    if output_size is not None:
        updates["output_size"] = output_size
    if updates:
        repo.update(job_id, **updates)
    events.publish(job_id, "progress", {
        "progress": round(percent, 2) if percent is not None else None,
        "speed": speed,
        "eta_seconds": eta,
        "output_size": output_size,
    })


def run_conversion(
    job_id: str,
    ffmpeg_args: list[str],
    output_path: str,
    duration_sec: float | None,
    repo: ConversionRepository,
    events: EventBus,
    cancel_event: threading.Event,
    *,
    source_path: str | None = None,
    source_size: int | None = None,
    prevent_bloat: bool = False,
) -> None:
    """执行一次转换，结束时把任务状态写入仓库并发布对应事件。"""
    process = subprocess.Popen(
        ffmpeg_args + ["-progress", "pipe:1", "-nostats", "-loglevel", "warning"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
    )

    # 后台收集 stderr，防止管道写满阻塞子进程
    stderr_lines: list[str] = []

    def _drain_stderr() -> None:
        assert process.stderr is not None
        for line in process.stderr:
            stderr_lines.append(line)

    drain_thread = threading.Thread(target=_drain_stderr, daemon=True)
    drain_thread.start()

    repo.update(job_id, status="running", stage="转码中", started_at=utc_now())
    events.publish(job_id, "status", {"status": "running", "stage": "转码中"})
    events.log(job_id, "开始转换")

    fields: dict[str, str] = {}
    last_emit = [0.0]
    cancelled = False
    ended = False

    try:
        assert process.stdout is not None
        for line in process.stdout:
            if cancel_event.is_set():
                cancelled = True
                break
            stripped = line.strip()
            if not stripped or "=" not in stripped:
                continue
            key, _, value = stripped.partition("=")
            fields[key] = value
            if key == "progress":
                _emit_progress(job_id, fields, duration_sec, repo, events, last_emit)
                if value == "end":
                    ended = True
                    break
    finally:
        if cancelled:
            _terminate_process(process)
        else:
            try:
                process.wait(timeout=30)
            except subprocess.TimeoutExpired:
                _terminate_process(process)
        drain_thread.join(timeout=2)

    if cancelled or cancel_event.is_set():
        _remove_output(output_path)
        repo.update(job_id, status="cancelled", stage="已取消", completed_at=utc_now())
        events.publish(job_id, "status", {"status": "cancelled", "stage": "已取消"})
        events.log(job_id, "任务已取消，已清理半成品输出", "warning")
        return

    return_code = process.returncode
    if return_code == 0 and ended:
        final_output = output_path
        output_size = os.path.getsize(output_path) if os.path.isfile(output_path) else None
        stage = "已完成"
        completion_log = "转换完成"

        # 压缩防膨胀保护：若重编码后体积未减小，直接保留原始画质文件，避免“越压越大且损画质”
        if (
            prevent_bloat
            and source_path
            and os.path.isfile(source_path)
            and output_size is not None
        ):
            actual_source_size = source_size or os.path.getsize(source_path)
            if output_size >= actual_source_size:
                src = Path(source_path)
                dst = Path(output_path)
                _remove_output(output_path)
                if src.suffix.lower() != dst.suffix.lower():
                    dst = resolve_output_path(src, dst.parent, src.suffix.lower(), suffix="_compressed")
                shutil.copy2(src, dst)
                final_output = str(dst)
                output_size = os.path.getsize(final_output)
                stage = "已保留原画质"
                completion_log = "压缩后体积未减小，已直接保留原始画质文件"

        repo.update(
            job_id,
            output_path=final_output,
            status="completed",
            stage=stage,
            progress=100.0,
            output_size=output_size,
            completed_at=utc_now(),
        )
        events.publish(job_id, "status", {"status": "completed", "stage": stage})
        events.publish(job_id, "complete", {"output_path": final_output, "output_size": output_size})
        events.log(job_id, completion_log)
    else:
        _remove_output(output_path)
        tail = "".join(stderr_lines[-12:]).strip()[-800:] or f"ffmpeg 退出码 {return_code}"
        repo.update(
            job_id,
            status="failed",
            stage="失败",
            error=tail,
            completed_at=utc_now(),
        )
        events.publish(job_id, "status", {"status": "failed", "stage": "失败", "error": tail})
        events.log(job_id, f"转换失败：{tail}", "error")
