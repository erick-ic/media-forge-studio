from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import threading

from backend.config import Settings
from backend.core.cancellation import ScanCancelled, check_cancelled
from backend.core.clustering.groups import build_duplicate_groups
from backend.core.detectors.exact import detect_exact
from backend.core.detectors.image import (
    IMAGE_EXTRACTOR_VERSION,
    IMAGE_FRAME_COUNT,
    score_image_candidates,
    signature_from_gray,
    signature_from_row,
)
from backend.core.detectors.perceptual import pack_hashes
from backend.core.extractors.image import ImageFeatureExtractor, probe_image
from backend.core.pipeline import BaseScanPipeline
from backend.core.sources import discover_images
from backend.db.database import utc_now
from backend.db.repositories import Repository
from backend.services.events import EventBus


class ImageScanPipeline(BaseScanPipeline):
    def __init__(self, repository: Repository, settings: Settings, events: EventBus) -> None:
        super().__init__(repository, settings, events)
        self.extractor = ImageFeatureExtractor(settings.thumbnails_dir)

    @staticmethod
    def _preview_exists(feature) -> bool:
        return (Path(feature["thumbnail_dir"]) / "00.jpg").is_file()

    def _run(self, job_id: str, cancel_event: threading.Event) -> None:
        check_cancelled(cancel_event)
        job = self.repository.get_job(job_id)
        if not job:
            return
        source, config = job["source"], job["config"]
        workers = config["max_workers"]
        extensions = self.settings.supported_image_extensions
        self._update(job_id, status="running", stage="发现图片", error=None)
        root = self._source_root(source)
        paths = discover_images(root, extensions)
        if not paths:
            raise RuntimeError("所选目录中没有支持的图片文件")

        files = {}
        cache_valid = {}
        for path in paths:
            check_cancelled(cancel_event)
            file, valid = self.repository.register_file(path, source["type"], kind="image")
            self.repository.add_job_file(job_id, file["id"])
            files[file["id"]] = file
            cache_valid[file["id"]] = valid
        self._update(job_id, total_files=len(files), stage="读取元信息")
        self.events.log(job_id, f"发现 {len(files)} 个图片文件")

        valid_files = []
        with ThreadPoolExecutor(max_workers=workers) as executor:
            future_files = {}
            for file_id, file in files.items():
                if cache_valid[file_id]:
                    valid_files.append(file)
                else:
                    future_files[executor.submit(
                        probe_image, Path(file["canonical_path"]), cancel_event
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
        self._update(job_id, stage="L2 抽取视觉指纹", current_file=None)
        signatures = {}
        pending = {}
        processed = len(files) - len(valid_files)
        for representative_id, file in representatives.items():
            check_cancelled(cancel_event)
            feature = self.repository.get_features(
                representative_id, IMAGE_FRAME_COUNT, IMAGE_EXTRACTOR_VERSION
            )
            if feature and self._preview_exists(feature):
                signature = signature_from_row(feature)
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
                Path(file["canonical_path"]), file["id"], cancel_event
            )
            signature = signature_from_gray(file["id"], samples[0].gray)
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
                        file_id, IMAGE_FRAME_COUNT, [0.0],
                        pack_hashes([signature.phash]), pack_hashes([signature.dhash]),
                        [signature.valid], IMAGE_EXTRACTOR_VERSION, decoder,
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
        scored_matches = score_image_candidates(list(signatures.values()))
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
            job_id, f"扫描完成：{len(groups)} 个重复组，可清理 {duplicate_count} 个重复图片"
        )
        self.events.publish(job_id, "complete", {"job_id": job_id})
