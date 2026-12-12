from pathlib import Path

try:
    import blake3
except ImportError:
    blake3 = None

try:
    import xxhash
except ImportError:
    xxhash = None

import hashlib

from backend.core.cancellation import check_cancelled


class FileChangedError(RuntimeError):
    pass


class HashCalculator:
    def __init__(self) -> None:
        if blake3 is not None:
            self.algorithm = "blake3"
        elif xxhash is not None:
            self.algorithm = "xxh128"
        else:
            self.algorithm = "sha256"
        self.version = f"{self.algorithm}-sample-v1"

    def _new_hash(self):
        if self.algorithm == "blake3":
            return blake3.blake3()
        if self.algorithm == "xxh128":
            return xxhash.xxh128()
        return hashlib.sha256()

    @staticmethod
    def _check_stat(path: Path, size: int, mtime_ns: int) -> None:
        stat = path.stat()
        if stat.st_size != size or stat.st_mtime_ns != mtime_ns:
            raise FileChangedError(f"文件在哈希过程中发生变化: {path}")

    def sample_hash(self, path: Path, cancel_event=None) -> str:
        check_cancelled(cancel_event)
        before = path.stat()
        size = before.st_size
        digest = self._new_hash()
        digest.update(size.to_bytes(8, "little"))
        block_size = 1024 * 1024
        offsets = sorted({
            0,
            max(0, size // 2 - block_size // 2),
            max(0, size - block_size),
        })
        with path.open("rb") as source:
            for offset in offsets:
                check_cancelled(cancel_event)
                source.seek(offset)
                digest.update(source.read(block_size))
        check_cancelled(cancel_event)
        self._check_stat(path, size, before.st_mtime_ns)
        return digest.hexdigest()

    def full_hash(self, path: Path, cancel_event=None) -> str:
        check_cancelled(cancel_event)
        before = path.stat()
        digest = self._new_hash()
        with path.open("rb") as source:
            while True:
                check_cancelled(cancel_event)
                chunk = source.read(8 * 1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
        check_cancelled(cancel_event)
        self._check_stat(path, before.st_size, before.st_mtime_ns)
        return digest.hexdigest()
