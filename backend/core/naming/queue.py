"""智能命名任务队列：按媒体类型分池并发调度本地 VLM 推理，支持实时取消与 SSE 推送。

并发规则（可在设置中调整，每次调度时实时读取）：
- 视频命名：1–2（默认 1，多帧视觉 Token 较重）
- 图片命名：1–4（默认 2，单图较轻，可充分利用 M5 Max GPU 并发）
"""
from __future__ import annotations

import threading
from pathlib import Path
from typing import Any

from backend.core.cancellation import ScanCancelled, check_cancelled
from backend.core.extractors.metadata import probe_video
from backend.core.naming.ollama_client import generate_video_name
from backend.core.naming.sampler import (
    recommended_frame_count,
    sample_image_for_vlm,
    sample_video_keyframes,
)
from backend.core.naming.sanitizer import render_filename, sanitize_title
from backend.db.database import utc_now
from backend.db.naming_repository import NamingRepository
from backend.services.events import EventBus
from backend.services.naming_settings import load_naming_settings


def event_channel(job_id: str) -> str:
    return f"naming:{job_id}"


class NamingQueue:
    def __init__(self, repo: NamingRepository, events: EventBus, settings: Any) -> None:
        self.repo = repo
        self.events = events
        self.settings = settings
        self._lock = threading.Lock()
        self._pending: list[str] = []
        self._running: dict[str, str] = {}  # job_id -> media_kind
        self._cancel: dict[str, threading.Event] = {}
        self._threads: dict[str, threading.Thread] = {}

    def kick(self) -> None:
        """设置变更后立即触发一次调度，让提高的并发数即时生效。"""
        self._schedule()

    def enqueue(self, job_id: str) -> None:
        with self._lock:
            if job_id in self._pending or job_id in self._running:
                return
            self._pending.append(job_id)
        self._schedule()

    def cancel(self, job_id: str) -> bool:
        with self._lock:
            if job_id in self._pending:
                self._pending.remove(job_id)
                was_pending = True
            else:
                was_pending = False
            is_running = job_id in self._running
            event = self._cancel.get(job_id)

        if was_pending:
            self._finalize_cancel(job_id)
            return True
        if is_running:
            if event is not None:
                event.set()
            return True
        return False

    def cancel_all(self, media_kind: str | None = None) -> int:
        """停止所有排队中与运行中的任务（可按 media_kind 过滤）。返回被停止的数量。"""
        with self._lock:
            pending_ids = list(self._pending)
            running_ids = list(self._running)

        target_ids: list[str] = []
        for job_id in pending_ids + running_ids:
            if media_kind in ("video", "image"):
                job = self.repo.get(job_id)
                if not job or job.get("media_kind") != media_kind:
                    continue
            target_ids.append(job_id)

        stopped = 0
        for job_id in target_ids:
            if self.cancel(job_id):
                stopped += 1
        return stopped

    def is_active(self, job_id: str) -> bool:
        with self._lock:
            return job_id in self._pending or job_id in self._running

    def shutdown(self) -> None:
        with self._lock:
            pending = list(self._pending)
            self._pending.clear()
            events = list(self._cancel.values())
            threads = list(self._threads.values())
        for job_id in pending:
            self._finalize_cancel(job_id)
        for ev in events:
            ev.set()
        for thread in threads:
            thread.join(timeout=2)

    def _finalize_cancel(self, job_id: str) -> None:
        self.repo.update(
            job_id, status="cancelled", stage="已停止", completed_at=utc_now()
        )
        self._publish_snapshot(job_id)

    def _publish_snapshot(self, job_id: str) -> None:
        job = self.repo.get(job_id)
        if job:
            self.events.publish(event_channel(job_id), "job", job)

    def _schedule(self) -> None:
        cfg = load_naming_settings(self.settings)
        limits = {
            "video": int(cfg.get("max_concurrent_video", 1)),
            "image": int(cfg.get("max_concurrent_image", 2)),
        }
        with self._lock:
            index = 0
            while index < len(self._pending):
                job_id = self._pending[index]
                job = self.repo.get(job_id)
                kind = str((job or {}).get("media_kind") or "video")
                if kind not in limits:
                    kind = "video"
                running_for_kind = sum(1 for k in self._running.values() if k == kind)
                if running_for_kind >= limits[kind]:
                    index += 1
                    continue
                self._pending.pop(index)
                self._running[job_id] = kind
                cancel_event = threading.Event()
                self._cancel[job_id] = cancel_event
                thread = threading.Thread(
                    target=self._run_job,
                    args=(job_id, cancel_event),
                    name=f"naming-{job_id[:8]}",
                    daemon=True,
                )
                self._threads[job_id] = thread
                thread.start()

    def _run_job(self, job_id: str, cancel_event: threading.Event) -> None:
        try:
            job = self.repo.get(job_id)
            if not job:
                return
            check_cancelled(cancel_event)

            source_path = Path(job["source_path"])
            media_kind = str(job.get("media_kind") or "video")
            if not source_path.is_file():
                raise RuntimeError("源文件不存在或已被移动")

            naming_cfg = load_naming_settings(self.settings)
            options = job.get("options") or {}
            auto_frame_count = (
                bool(options["auto_frame_count"])
                if "auto_frame_count" in options and options["auto_frame_count"] is not None
                else bool(naming_cfg["auto_frame_count"])
            )
            configured_frames = int(options.get("frame_count") or naming_cfg["frame_count"])
            language = str(options.get("language") or naming_cfg["language"])
            style = str(options.get("style") or naming_cfg["style"])
            max_length = int(options.get("max_length") or naming_cfg["max_length"])
            template = str(options.get("template") or naming_cfg["template"])
            custom_prompt = str(
                options["custom_prompt"]
                if "custom_prompt" in options and options["custom_prompt"] is not None
                else naming_cfg["custom_prompt"]
            )
            base_url = str(options.get("ollama_base_url") or naming_cfg["ollama_base_url"])
            timeout_seconds = int(options.get("timeout_seconds") or naming_cfg["timeout_seconds"])
            model = str(job.get("model") or naming_cfg["model"]).strip()

            thumbs_dir = self.settings.naming_thumbs_dir / job_id

            if media_kind == "image":
                self.repo.update(
                    job_id,
                    status="running",
                    stage="读取图片并生成预览",
                    progress=20.0,
                    error=None,
                    started_at=utc_now(),
                )
                self._publish_snapshot(job_id)

                images_b64, thumb_names, metadata = sample_image_for_vlm(
                    source_path,
                    thumbs_dir=thumbs_dir,
                    cancel_event=cancel_event,
                )
                self.repo.update(
                    job_id,
                    width=metadata.get("width"),
                    height=metadata.get("height"),
                    thumbnails=thumb_names,
                    progress=45.0,
                    stage=f"模型理解图片中（{model}）",
                )
                self._publish_snapshot(job_id)
            else:
                self.repo.update(
                    job_id,
                    status="running",
                    stage="读取视频元信息",
                    progress=8.0,
                    error=None,
                    started_at=utc_now(),
                )
                self._publish_snapshot(job_id)

                metadata = probe_video(source_path, cancel_event=cancel_event)
                duration = float(metadata["duration"])
                frame_count = (
                    recommended_frame_count(duration)
                    if auto_frame_count
                    else configured_frames
                )
                self.repo.update(
                    job_id,
                    duration_sec=metadata.get("duration"),
                    width=metadata.get("width"),
                    height=metadata.get("height"),
                    progress=15.0,
                    stage=f"抽取关键帧（0/{frame_count}）",
                )
                self._publish_snapshot(job_id)

                def _on_frame(done: int, total: int, current_thumbs: list[str]) -> None:
                    pct = round(15.0 + (done / max(1, total)) * 40.0, 1)
                    self.repo.update(
                        job_id,
                        thumbnails=current_thumbs,
                        progress=pct,
                        stage=f"抽取关键帧（{done}/{total}）",
                    )
                    self._publish_snapshot(job_id)

                images_b64, thumb_names, _decoder = sample_video_keyframes(
                    source_path,
                    duration=duration,
                    frame_count=frame_count,
                    thumbs_dir=thumbs_dir,
                    cancel_event=cancel_event,
                    on_frame=_on_frame,
                )
                self.repo.update(
                    job_id,
                    thumbnails=thumb_names,
                    progress=60.0,
                    stage=f"模型理解画面中（{model}）",
                )
                self._publish_snapshot(job_id)

            check_cancelled(cancel_event)
            last_reported_chars = [0]

            def _on_chunk(chars: int) -> None:
                # 节流推送：每生成约 12 字更新一次进度（60% -> 95%）
                if chars - last_reported_chars[0] < 12:
                    return
                last_reported_chars[0] = chars
                base_pct = 45.0 if media_kind == "image" else 60.0
                pct = min(95.0, round(base_pct + min(1.0, chars / 140.0) * (95.0 - base_pct), 1))
                self.repo.update(
                    job_id,
                    progress=pct,
                    stage=f"模型生成命名中（已输出 {chars} 字）",
                )
                self._publish_snapshot(job_id)

            result = generate_video_name(
                base_url=base_url,
                model=model,
                images_b64=images_b64,
                metadata=metadata,
                original_name=source_path.name,
                language=language,
                max_length=max_length,
                timeout=timeout_seconds,
                media_kind=media_kind,
                custom_prompt=custom_prompt,
                style=style,
                cancel_event=cancel_event,
                on_chunk=_on_chunk,
            )
            check_cancelled(cancel_event)

            clean_title = sanitize_title(result["title"], max_length=max_length)
            suggested_filename = render_filename(
                title=clean_title or result["title"],
                original_path=source_path,
                template=template,
                metadata=metadata,
                max_length=max_length,
            )

            self.repo.update(
                job_id,
                status="ready",
                stage="待确认",
                progress=100.0,
                suggested_title=clean_title or result["title"],
                suggested_filename=suggested_filename,
                summary=result.get("summary") or "",
                tags=result.get("tags") or [],
                confidence=result.get("confidence"),
                error=None,
                completed_at=utc_now(),
            )
            self._publish_snapshot(job_id)
        except ScanCancelled:
            self._finalize_cancel(job_id)
        except Exception as error:
            self.repo.update(
                job_id,
                status="failed",
                stage="分析失败",
                error=str(error),
                completed_at=utc_now(),
            )
            self._publish_snapshot(job_id)
        finally:
            with self._lock:
                self._running.pop(job_id, None)
                self._cancel.pop(job_id, None)
                self._threads.pop(job_id, None)
            self._schedule()
