from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import threading

from backend.config import Settings
from backend.core.cancellation import ScanCancelled, check_cancelled
from backend.core.clustering.groups import build_duplicate_groups
from backend.core.detectors.exact import detect_exact
from backend.core.detectors.perceptual import (
    EXTRACTOR_VERSION,
    pack_hashes,
    score_candidates,
    signature_from_row,
    signature_from_samples,
)
from backend.core.extractors.frames import FrameExtractor
from backend.core.extractors.metadata import probe_video
from backend.core.sources import discover_videos, resolve_folder, resolve_upload
from backend.db.database import utc_now
from backend.db.repositories import Repository
from backend.services.events import EventBus


class BaseScanPipeline:
    """视频与图片共用的调度骨架：取消控制、任务状态发布、SSE 事件与统一异常收口。"""

    def __init__(self, repository: Repository, settings: Settings, events: EventBus) -> None:
        self.repository = repository
        self.settings = settings
        self.events = events
        self._cancel_events: dict[str, threading.Event] = {}
        self._finished_events: dict[str, threading.Event] = {}
        self._state_lock = threading.Lock()

    def _job_events(self, job_id: str) -> tuple[threading.Event, threading.Event]:
        with self._state_lock:
            cancel = self._cancel_events.setdefault(job_id, threading.Event())
            finished = self._finished_events.setdefault(job_id, threading.Event())
        return cancel, finished

    def request_stop(self, job_id: str) -> threading.Event:
        cancel, finished = self._job_events(job_id)
        cancel.set()
        return finished

    def _publish_job(self, job_id: str) -> None:
        job = self.repository.get_job(job_id)
        if job:
            self.events.publish(job_id, "job", job)

    def _update(self, job_id: str, **fields) -> None:
        self.repository.update_job(job_id, **fields)
        self._publish_job(job_id)

    def _source_root(self, source: dict) -> Path:
        if source["type"] == "folder":
            return resolve_folder(source["path"])
        return resolve_upload(self.settings, source["upload_id"])

    def run(self, job_id: str) -> None:
        cancel_event, finished_event = self._job_events(job_id)
        try:
            self._run(job_id, cancel_event)
        except ScanCancelled:
            self._update(
                job_id,
                status="cancelled",
                stage="扫描已停止",
                error=None,
                current_file=None,
                completed_at=utc_now(),
            )
            self.events.log(job_id, "扫描已停止，正在清理本次缓存")
            self.events.publish(
                job_id, "complete", {"job_id": job_id, "status": "cancelled"}
            )
        except Exception as error:
            self._update(
                job_id,
                status="failed",
                stage="扫描失败",
                error=str(error),
                completed_at=utc_now(),
            )
            self.events.log(job_id, str(error), "error")
            self.events.publish(job_id, "complete", {"job_id": job_id})
        finally:
            finished_event.set()
            with self._state_lock:
                self._cancel_events.pop(job_id, None)
                self._finished_events.pop(job_id, None)

    def _run(self, job_id: str, cancel_event: threading.Event) -> None:
        raise NotImplementedError


class ScanPipeline(BaseScanPipeline):
    def __init__(self, repository: Repository, settings: Settings, events: EventBus) -> None:
        super().__init__(repository, settings, events)
        self.extractor = FrameExtractor(settings.thumbnails_dir)

    def _run(self, job_id: str, cancel_event: threading.Event) -> None:
        check_cancelled(cancel_event)
        job = self.repository.get_job(job_id)
        if not job:
            return
        source, config = job["source"], job["config"]
        workers = config["max_workers"]
        self._update(job_id, status="running", stage="发现视频", error=None)
        root = self._source_root(source)
        paths = discover_videos(root, self.settings.supported_extensions)
        if not paths:
            raise RuntimeError("所选目录中没有支持的视频文件")

        files = {}
        cache_valid = {}
        for path in paths:
            check_cancelled(cancel_event)
            file, valid = self.repository.register_file(path, source["type"])
            self.repository.add_job_file(job_id, file["id"])
            files[file["id"]] = file
            cache_valid[file["id"]] = valid
        self._update(job_id, total_files=len(files), stage="读取元信息")
        self.events.log(job_id, f"发现 {len(files)} 个视频文件")

        valid_files = []
        with ThreadPoolExecutor(max_workers=workers) as executor:
            future_files = {}
            for file_id, file in files.items():
                if cache_valid[file_id]:
                    valid_files.append(file)
                else:
                    future_files[executor.submit(
                        probe_video, Path(file["canonical_path"]), cancel_event
                    )] = file
            for future in as_completed(future_files):
                file = future_files[future]
                try:
                    check_cancelled(cancel_event)
                    metadata = future.result()
                    self.repository.save_metadata(file["id"], metadata)
                    updated = self.repository.get_file(file["id"])
                    files[file["id"]] = updated
                    valid_files.append(updated)
                except ScanCancelled:
                    for pending_future in future_files:
                        pending_future.cancel()
                    raise
                except Exception as error:
                    self.repository.mark_file_error(job_id, file["id"], str(error))
                    self.events.log(job_id, f"{file['name']}: {error}", "warning")

        check_cancelled(cancel_event)
        self._update(
            job_id,
            stage="L1 字节级查重",
            processed_files=len(files) - len(valid_files),
        )
        exact = detect_exact(valid_files, self.repository, min(4, workers), cancel_event)
        check_cancelled(cancel_event)
        exact_errors = set(exact.errors)
        for file_id, error in exact.errors.items():
            self.repository.mark_file_error(job_id, file_id, error)
            self.events.log(job_id, f"{files[file_id]['name']}: {error}", "warning")
        valid_files = [file for file in valid_files if file["id"] not in exact_errors]

        exact_members: dict[str, list[str]] = {}
        for group in exact.groups:
            representative = exact.representative_for[group[0]]
            exact_members[representative] = group
            for file_id in group:
                if file_id != representative:
                    self.repository.save_match(
                        job_id, representative, file_id, "L1", 1.0,
                        {"algorithm": "full-file-hash"},
                    )
        self.events.log(job_id, f"L1 发现 {len(exact.groups)} 个完全重复组")

        representatives = {
            file["id"]: file for file in valid_files
            if exact.representative_for.get(file["id"], file["id"]) == file["id"]
        }
        self._update(job_id, stage="L2 抽取关键帧", current_file=None)
        signatures = {}
        pending = {}
        processed = len(files) - len(valid_files)
        for representative_id, file in representatives.items():
            check_cancelled(cancel_event)
            feature = self.repository.get_features(
                representative_id, config["frame_count"], EXTRACTOR_VERSION
            )
            if feature and self._thumbnails_exist(feature, config["frame_count"]):
                signature = signature_from_row(feature)
                signature.duration = file["duration"]
                signatures[representative_id] = signature
                members = exact_members.get(representative_id, [representative_id])
                self.repository.set_feature_owner(job_id, members, representative_id)
                processed += len(members)
                self._update(
                    job_id, processed_files=processed, current_file=file["name"]
                )
            else:
                pending[representative_id] = file

        def extract(file):
            samples, decoder, warnings = self.extractor.extract(
                Path(file["canonical_path"]), file["id"], file["duration"],
                config["frame_count"], cancel_event,
            )
            signature = signature_from_samples(file["id"], file["duration"], samples)
            return signature, decoder, warnings

        with ThreadPoolExecutor(max_workers=workers) as executor:
            future_files = {
                executor.submit(extract, file): file for file in pending.values()
            }
            for future in as_completed(future_files):
                file = future_files[future]
                file_id = file["id"]
                members = exact_members.get(file_id, [file_id])
                try:
                    check_cancelled(cancel_event)
                    signature, decoder, warnings = future.result()
                    signatures[file_id] = signature
                    self.repository.save_features(
                        file_id, config["frame_count"], signature.positions,
                        pack_hashes(signature.phashes), pack_hashes(signature.dhashes),
                        signature.valid_mask, EXTRACTOR_VERSION, decoder,
                        str(self.settings.thumbnails_dir / file_id),
                    )
                    for warning in warnings:
                        self.events.log(job_id, f"{file['name']}: {warning}", "warning")
                except ScanCancelled:
                    for pending_future in future_files:
                        pending_future.cancel()
                    raise
                except Exception as error:
                    self.repository.mark_file_error(job_id, file_id, str(error))
                    self.events.log(job_id, f"{file['name']}: {error}", "warning")
                finally:
                    self.repository.set_feature_owner(job_id, members, file_id)
                    processed += len(members)
                    self._update(
                        job_id, processed_files=processed, current_file=file["name"]
                    )

        check_cancelled(cancel_event)
        self._update(job_id, stage="L2 相似度聚类", current_file=None)
        scored_matches = score_candidates(list(signatures.values()))
        check_cancelled(cancel_event)
        threshold = config["similarity_threshold"]
        matches = [match for match in scored_matches if match.score >= threshold]
        for match in matches:
            self.repository.save_match(
                job_id, match.left_id, match.right_id, "L2", match.score, match.details
            )
        groups = build_duplicate_groups(
            exact.groups, signatures, scored_matches, files, threshold
        )
        duplicate_count = 0
        for group in groups:
            check_cancelled(cancel_event)
            self.repository.save_group(
                job_id, group["representative_id"], group["keep_id"],
                group["layer"], group["members"],
            )
            duplicate_count += len(group["members"]) - 1
        check_cancelled(cancel_event)
        self._update(
            job_id,
            status="completed",
            stage="扫描完成",
            processed_files=len(files),
            current_file=None,
            group_count=len(groups),
            duplicate_file_count=duplicate_count,
            completed_at=utc_now(),
        )
        self.events.log(
            job_id, f"扫描完成：{len(groups)} 个重复组，可清理 {duplicate_count} 个重复文件"
        )
        self.events.publish(job_id, "complete", {"job_id": job_id})

    @staticmethod
    def _thumbnails_exist(feature, frame_count: int) -> bool:
        directory = Path(feature["thumbnail_dir"])
        return all((directory / f"{index:02d}.jpg").is_file() for index in range(frame_count))
