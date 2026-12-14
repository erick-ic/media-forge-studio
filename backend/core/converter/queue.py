"""转换任务队列：按预设类型分池并发调度、状态机流转、取消与服务退出清理。

并发规则：
- 硬件编码 / 无损换壳 → hw 池（默认 2，1–4）
- 软件编码 / 音频提取 → sw 池（默认 1，1–4）
- 图片格式转换 → image 池（默认 8，1–16）
上限可在设置中调整，每次调度时实时读取。
"""
import threading
from typing import Any

from backend.db.conversion_repository import ConversionRepository
from backend.db.database import utc_now
from backend.services.conversion_settings import load_conversion_settings
from backend.services.events import EventBus

from .image_runner import run_image_conversion
from .presets import build_args, get_preset
from .runner import run_conversion


class ConversionQueue:
    def __init__(self, repo: ConversionRepository, events: EventBus, settings: Any) -> None:
        self.repo = repo
        self.events = events
        self.settings = settings
        self._lock = threading.Lock()
        self._pending: list[str] = []
        self._running_hw: set[str] = set()
        self._running_sw: set[str] = set()
        self._running_image: set[str] = set()
        self._cancel: dict[str, threading.Event] = {}
        self._threads: dict[str, threading.Thread] = {}

    def _pool_limits(self) -> tuple[int, int, int]:
        conv = load_conversion_settings(self.settings)
        return (
            conv["max_concurrent_hw"],
            conv["max_concurrent_sw"],
            conv["max_concurrent_image"],
        )

    @staticmethod
    def _pool_for(preset_id: str) -> str:
        preset = get_preset(preset_id)
        if preset.media_kind == "image":
            return "image"
        return "hw" if preset.encoder_kind in ("hw", "remux") else "sw"

    def enqueue(self, job_id: str) -> None:
        with self._lock:
            if (
                job_id in self._pending
                or job_id in self._running_hw
                or job_id in self._running_sw
                or job_id in self._running_image
            ):
                return
            self._pending.append(job_id)
        self._schedule()

    def cancel(self, job_id: str) -> bool:
        """取消任务。排队中立即标记取消；运行中通知执行器终止子进程或中断转换。返回是否找到。"""
        with self._lock:
            if job_id in self._pending:
                self._pending.remove(job_id)
                was_pending = True
            else:
                was_pending = False
            running = (
                job_id in self._running_hw
                or job_id in self._running_sw
                or job_id in self._running_image
            )
            event = self._cancel.get(job_id)

        if was_pending:
            self._finalize_cancel(job_id)
            return True
        if running:
            if event is not None:
                event.set()
            return True
        return False

    def _finalize_cancel(self, job_id: str) -> None:
        self.repo.update(
            job_id, status="cancelled", stage="已取消", completed_at=utc_now()
        )
        self.events.publish(job_id, "status", {"status": "cancelled", "stage": "已取消"})

    def _schedule(self) -> None:
        with self._lock:
            max_hw, max_sw, max_image = self._pool_limits()
            pools = {
                "hw": (self._running_hw, max_hw),
                "sw": (self._running_sw, max_sw),
                "image": (self._running_image, max_image),
            }
            index = 0
            while index < len(self._pending):
                job_id = self._pending[index]
                job = self.repo.get(job_id)
                if not job:
                    self._pending.pop(index)
                    continue
                pool = self._pool_for(job["preset_id"])
                running, limit = pools[pool]
                if len(running) >= limit:
                    index += 1
                    continue
                self._pending.pop(index)
                running.add(job_id)
                event = threading.Event()
                self._cancel[job_id] = event
                thread = threading.Thread(
                    target=self._worker, args=(job_id, event), daemon=True
                )
                self._threads[job_id] = thread
                thread.start()

    def _worker(self, job_id: str, cancel_event: threading.Event) -> None:
        try:
            if cancel_event.is_set():
                self._finalize_cancel(job_id)
                return
            job = self.repo.get(job_id)
            if not job or not job.get("output_path"):
                self.repo.update(
                    job_id, status="failed", stage="失败",
                    error="任务缺少输出路径", completed_at=utc_now(),
                )
                self.events.publish(job_id, "status", {"status": "failed", "stage": "失败"})
                return
            preset = get_preset(job["preset_id"])
            if preset.media_kind == "image":
                run_image_conversion(
                    job_id,
                    job["preset_id"],
                    job["options"],
                    job["source_path"],
                    job["output_path"],
                    self.repo,
                    self.events,
                    cancel_event,
                )
            else:
                args = build_args(
                    job["preset_id"], job["options"],
                    job["source_path"], job["output_path"],
                )
                prevent_bloat = bool(
                    job["options"].get("prevent_bloat", preset.task_mode == "compress")
                )
                if prevent_bloat:
                    run_conversion(
                        job_id,
                        args,
                        job["output_path"],
                        job.get("duration_sec"),
                        self.repo,
                        self.events,
                        cancel_event,
                        source_path=job["source_path"],
                        source_size=job.get("source_size"),
                        prevent_bloat=True,
                    )
                else:
                    run_conversion(
                        job_id,
                        args,
                        job["output_path"],
                        job.get("duration_sec"),
                        self.repo,
                        self.events,
                        cancel_event,
                    )
        except Exception as exc:  # noqa: BLE001 - 兜底，避免调度线程崩溃导致队列卡死
            message = str(exc)[-500:]
            self.repo.update(
                job_id, status="failed", stage="失败",
                error=message, completed_at=utc_now(),
            )
            self.events.publish(
                job_id, "status", {"status": "failed", "stage": "失败", "error": message[:200]}
            )
            self.events.log(job_id, f"调度异常：{message}", "error")
        finally:
            with self._lock:
                self._running_hw.discard(job_id)
                self._running_sw.discard(job_id)
                self._running_image.discard(job_id)
                self._cancel.pop(job_id, None)
                self._threads.pop(job_id, None)
            self._schedule()

    def shutdown(self) -> None:
        """服务退出时调用：取消排队任务、终止所有运行中的转换线程/子进程。"""
        with self._lock:
            pending_ids = list(self._pending)
            self._pending.clear()
            cancel_events = list(self._cancel.values())
            threads = list(self._threads.values())
            running = list(self._running_hw | self._running_sw | self._running_image)
        for jid in pending_ids:
            self._finalize_cancel(jid)
        for jid in running:
            self.repo.update(jid, status="interrupted", error="服务退出，任务中断")
            self.events.publish(jid, "status", {"status": "interrupted"})
        for event in cancel_events:
            event.set()
        for thread in threads:
            thread.join(timeout=8)
