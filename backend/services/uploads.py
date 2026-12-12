import queue
import threading
from typing import Any


TERMINAL_STATES = {"completed", "failed"}


class UploadTracker:
    """跟踪当前上传批次的复制进度，供前端通过 SSE 实时展示。"""

    def __init__(self) -> None:
        self._state: dict[str, Any] | None = None
        self._subscribers: set[queue.Queue] = set()
        self._lock = threading.Lock()

    def begin(self, upload_id: str) -> None:
        with self._lock:
            self._state = {
                "upload_id": upload_id,
                "status": "picking",
                "total_files": 0,
                "copied_files": 0,
                "total_bytes": 0,
                "copied_bytes": 0,
                "current_file": None,
                "error": None,
            }
            snapshot = dict(self._state)
        self._publish("progress", snapshot)

    def update(self, **fields: Any) -> None:
        with self._lock:
            if self._state is None:
                return
            self._state.update(fields)
            snapshot = dict(self._state)
        self._publish("progress", snapshot)

    def finish(self, status: str, error: str | None = None) -> None:
        with self._lock:
            if self._state is not None:
                self._state.update(status=status, error=error, current_file=None)
                snapshot = dict(self._state)
            else:
                snapshot = None
        if snapshot is not None:
            self._publish("progress", snapshot)
        self._publish("complete", {"status": status, "error": error})

    def snapshot(self) -> dict[str, Any] | None:
        with self._lock:
            return dict(self._state) if self._state else None

    def subscribe(self) -> queue.Queue:
        subscriber: queue.Queue = queue.Queue(maxsize=100)
        with self._lock:
            self._subscribers.add(subscriber)
        return subscriber

    def unsubscribe(self, subscriber: queue.Queue) -> None:
        with self._lock:
            self._subscribers.discard(subscriber)

    def _publish(self, name: str, data: dict[str, Any]) -> None:
        with self._lock:
            subscribers = list(self._subscribers)
        for subscriber in subscribers:
            try:
                subscriber.put_nowait((name, data))
            except queue.Full:
                try:
                    subscriber.get_nowait()
                    subscriber.put_nowait((name, data))
                except (queue.Empty, queue.Full):
                    pass
