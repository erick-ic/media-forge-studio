import json
from dataclasses import dataclass
from itertools import combinations

from backend.core.detectors.perceptual import perceptual_hashes

# 图片只有单帧，视觉特征按 frame_count=1 存储，与视频共用 visual_features 表
IMAGE_EXTRACTOR_VERSION = "img-phash-dhash-v1"
IMAGE_FRAME_COUNT = 1
# 全量两两比对的候选上限，超过后改用 pHash 分桶投票缩小范围
PAIRWISE_LIMIT = 200


@dataclass
class ImageSignature:
    file_id: str
    phash: int
    dhash: int
    valid: bool


@dataclass
class ImageMatch:
    left_id: str
    right_id: str
    score: float
    details: dict


def signature_from_gray(file_id: str, gray) -> ImageSignature:
    phash, dhash, valid = perceptual_hashes(gray)
    return ImageSignature(file_id, phash, dhash, valid)


def signature_from_row(row) -> ImageSignature:
    phash_blob = bytes(row["phash_blob"])
    dhash_blob = bytes(row["dhash_blob"])
    valid_mask = json.loads(row["valid_mask_json"])
    return ImageSignature(
        file_id=row["file_id"],
        phash=int.from_bytes(phash_blob[0:8], "big") if len(phash_blob) >= 8 else 0,
        dhash=int.from_bytes(dhash_blob[0:8], "big") if len(dhash_blob) >= 8 else 0,
        valid=bool(valid_mask[0]) if valid_mask else False,
    )


def score_image_pair(left: ImageSignature, right: ImageSignature) -> ImageMatch | None:
    if not (left.valid and right.valid):
        return None
    phash_score = 1.0 - (left.phash ^ right.phash).bit_count() / 64
    dhash_score = 1.0 - (left.dhash ^ right.dhash).bit_count() / 64
    score = 0.5 * phash_score + 0.5 * dhash_score
    return ImageMatch(
        left_id=min(left.file_id, right.file_id),
        right_id=max(left.file_id, right.file_id),
        score=score,
        details={
            "phash_similarity": phash_score,
            "dhash_similarity": dhash_score,
        },
    )


def _candidate_pairs(signatures: list[ImageSignature]) -> set[tuple[str, str]]:
    eligible = [signature for signature in signatures if signature.valid]
    if len(eligible) <= PAIRWISE_LIMIT:
        return {
            tuple(sorted((left.file_id, right.file_id)))
            for left, right in combinations(eligible, 2)
        }
    # 图片库较大时，用 pHash 的 16 位分段分桶投票，过滤掉几乎不可能相似的组合
    bands: dict[tuple[int, int], list[str]] = {}
    for signature in eligible:
        for band_index in range(4):
            value = (signature.phash >> (band_index * 16)) & 0xFFFF
            bands.setdefault((band_index, value), []).append(signature.file_id)
    votes: dict[tuple[str, str], int] = {}
    for file_ids in bands.values():
        for left, right in combinations(sorted(set(file_ids)), 2):
            pair = (left, right)
            votes[pair] = votes.get(pair, 0) + 1
    return {pair for pair, count in votes.items() if count >= 2}


def score_image_candidates(signatures: list[ImageSignature]) -> list[ImageMatch]:
    by_id = {signature.file_id: signature for signature in signatures}
    scored: list[ImageMatch] = []
    for left_id, right_id in sorted(_candidate_pairs(signatures)):
        match = score_image_pair(by_id[left_id], by_id[right_id])
        if match:
            scored.append(match)
    return sorted(scored, key=lambda item: item.score, reverse=True)
