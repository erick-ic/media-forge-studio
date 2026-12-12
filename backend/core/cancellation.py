import threading


class ScanCancelled(Exception):
    pass


def check_cancelled(event: threading.Event | None) -> None:
    if event is not None and event.is_set():
        raise ScanCancelled("扫描已停止")
