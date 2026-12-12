import queue
import threading
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any


@dataclass
class Event:
    name: str
    data: dict[str, Any]


class EventBus:
    def __init__(self) -> None:
        self._subscribers: dict[str, set[queue.Queue]] = {}
        self._lock = threading.Lock()

    def subscribe(self, job_id: str) -> queue.Queue:
        subscriber: queue.Queue = queue.Queue(maxsize=500)
        with self._lock:
            self._subscribers.setdefault(job_id, set()).add(subscriber)
        return subscriber

    def unsubscribe(self, job_id: str, subscriber: queue.Queue) -> None:
        with self._lock:
            subscribers = self._subscribers.get(job_id)
            if subscribers:
                subscribers.discard(subscriber)
                if not subscribers:
                    self._subscribers.pop(job_id, None)

    def publish(self, job_id: str, name: str, data: dict[str, Any]) -> None:
        event = Event(name, data)
        with self._lock:
            subscribers = list(self._subscribers.get(job_id, set()))
        for subscriber in subscribers:
            try:
                subscriber.put_nowait(event)
            except queue.Full:
                try:
                    subscriber.get_nowait()
                    subscriber.put_nowait(event)
                except (queue.Empty, queue.Full):
                    pass

    def log(self, job_id: str, message: str, level: str = "info") -> None:
        timestamp = datetime.now(timezone.utc).isoformat()
        self.publish(job_id, "log", {"message": message, "level": level, "time": timestamp})
