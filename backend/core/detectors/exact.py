from dataclasses import dataclass
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from backend.core.cancellation import ScanCancelled, check_cancelled
from backend.core.hashing import HashCalculator


@dataclass
class ExactResult:
    groups: list[list[str]]
    representative_for: dict[str, str]
    errors: dict[str, str]


def detect_exact(files, repository, max_workers: int = 4, cancel_event=None) -> ExactResult:
    calculator = HashCalculator()
    by_size: dict[int, list] = {}
    for file in files:
        by_size.setdefault(file["size_bytes"], []).append(file)
    candidates = [file for group in by_size.values() if len(group) > 1 for file in group]
    errors: dict[str, str] = {}
    sample_groups: dict[tuple[int, str], list] = {}

    def sample(file):
        check_cancelled(cancel_event)
        cached = repository.get_hash(file["id"], calculator.version)
        if cached and cached["sample_hash"]:
            return file, cached["sample_hash"], cached
        return file, calculator.sample_hash(Path(file["canonical_path"]), cancel_event), cached

    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        future_file_map = {executor.submit(sample, file): file for file in candidates}
        for future in as_completed(future_file_map):
            file = future_file_map[future]
            try:
                check_cancelled(cancel_event)
                file, digest, cached = future.result()
            except ScanCancelled:
                for pending in future_file_map:
                    pending.cancel()
                raise
            except Exception as error:
                errors[file["id"]] = str(error)
                continue
            if not cached:
                repository.save_hash(
                    file["id"], calculator.algorithm, calculator.version, digest, None
                )
            sample_groups.setdefault((file["size_bytes"], digest), []).append(file)

    exact_groups: list[list[str]] = []
    representative_for: dict[str, str] = {}

    def full(file):
        check_cancelled(cancel_event)
        cached = repository.get_hash(file["id"], calculator.version)
        if cached and cached["full_hash"]:
            return file, cached["full_hash"]
        return file, calculator.full_hash(Path(file["canonical_path"]), cancel_event)

    full_candidates = [file for group in sample_groups.values() if len(group) > 1 for file in group]
    full_groups: dict[tuple[int, str], list] = {}
    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        future_file_map = {executor.submit(full, file): file for file in full_candidates}
        for future in as_completed(future_file_map):
            file = future_file_map[future]
            try:
                check_cancelled(cancel_event)
                file, digest = future.result()
            except ScanCancelled:
                for pending in future_file_map:
                    pending.cancel()
                raise
            except Exception as error:
                errors[file["id"]] = str(error)
                continue
            repository.save_hash(
                file["id"], calculator.algorithm, calculator.version,
                repository.get_hash(file["id"], calculator.version)["sample_hash"], digest,
            )
            full_groups.setdefault((file["size_bytes"], digest), []).append(file)

    for group in full_groups.values():
        check_cancelled(cancel_event)
        if len(group) < 2:
            continue
        ordered = sorted(group, key=lambda item: item["canonical_path"])
        representative = ordered[0]["id"]
        member_ids = [file["id"] for file in ordered]
        exact_groups.append(member_ids)
        for file_id in member_ids:
            representative_for[file_id] = representative
    return ExactResult(exact_groups, representative_for, errors)
