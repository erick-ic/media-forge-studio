import math
from dataclasses import dataclass
from functools import lru_cache
from itertools import combinations
from typing import Iterable

import numpy as np
from PIL import Image


EXTRACTOR_VERSION = "phash-dct1-dhash1-v1"


@dataclass
class VideoSignature:
    file_id: str
    duration: float
    positions: list[float]
    phashes: list[int]
    dhashes: list[int]
    valid_mask: list[bool]

    @property
    def frame_count(self) -> int:
        return len(self.phashes)


@dataclass
class Match:
    left_id: str
    right_id: str
    score: float
    details: dict


@lru_cache(maxsize=1)
def _dct_matrix() -> np.ndarray:
    size = 32
    matrix = np.zeros((size, size), dtype=np.float32)
    factor = math.pi / (2 * size)
    for frequency in range(size):
        scale = math.sqrt(1 / size) if frequency == 0 else math.sqrt(2 / size)
        for position in range(size):
            matrix[frequency, position] = scale * math.cos(
                (2 * position + 1) * frequency * factor
            )
    return matrix


def _bits_to_int(bits: Iterable[bool]) -> int:
    value = 0
    for bit in bits:
        value = (value << 1) | int(bit)
    return value


def perceptual_hashes(gray: Image.Image) -> tuple[int, int, bool]:
    pixels = np.asarray(gray.resize((32, 32), Image.Resampling.LANCZOS), dtype=np.float32)
    transformed = _dct_matrix() @ pixels @ _dct_matrix().T
    low_frequency = transformed[:8, :8].flatten()
    median = float(np.median(low_frequency[1:]))
    phash_bits = low_frequency > median
    phash_bits[0] = False
    phash = _bits_to_int(phash_bits)

    small = np.asarray(gray.resize((9, 8), Image.Resampling.LANCZOS), dtype=np.int16)
    dhash = _bits_to_int((small[:, 1:] > small[:, :-1]).flatten())
    valid = float(pixels.std()) >= 4.0 and 2.0 < float(pixels.mean()) < 253.0
    return int(phash), int(dhash), valid


def signature_from_samples(file_id: str, duration: float, samples) -> VideoSignature:
    positions, phashes, dhashes, valid_mask = [], [], [], []
    for sample in samples:
        phash, dhash, valid = perceptual_hashes(sample.gray)
        positions.append(sample.position)
        phashes.append(phash)
        dhashes.append(dhash)
        valid_mask.append(valid)
    return VideoSignature(file_id, duration, positions, phashes, dhashes, valid_mask)


def pack_hashes(values: list[int]) -> bytes:
    return b"".join(value.to_bytes(8, "big") for value in values)


def signature_from_row(row) -> VideoSignature:
    phash_blob = bytes(row["phash_blob"])
    dhash_blob = bytes(row["dhash_blob"])
    import json

    return VideoSignature(
        file_id=row["file_id"],
        duration=0.0,
        positions=json.loads(row["sample_positions_json"]),
        phashes=[int.from_bytes(phash_blob[i:i + 8], "big") for i in range(0, len(phash_blob), 8)],
        dhashes=[int.from_bytes(dhash_blob[i:i + 8], "big") for i in range(0, len(dhash_blob), 8)],
        valid_mask=json.loads(row["valid_mask_json"]),
    )


def duration_within_tolerance(left: float, right: float) -> bool:
    return abs(left - right) <= max(2.0, max(left, right) * 0.02)


def score_pair(left: VideoSignature, right: VideoSignature) -> Match | None:
    if left.frame_count != right.frame_count or not duration_within_tolerance(
        left.duration, right.duration
    ):
        return None
    frame_scores, phash_scores, dhash_scores = [], [], []
    for index in range(left.frame_count):
        if not (left.valid_mask[index] and right.valid_mask[index]):
            continue
        phash_score = 1.0 - (left.phashes[index] ^ right.phashes[index]).bit_count() / 64
        dhash_score = 1.0 - (left.dhashes[index] ^ right.dhashes[index]).bit_count() / 64
        phash_scores.append(phash_score)
        dhash_scores.append(dhash_score)
        frame_scores.append(0.5 * phash_score + 0.5 * dhash_score)

    minimum_frames = max(4, math.ceil(left.frame_count * 0.6))
    if len(frame_scores) < minimum_frames:
        return None
    ordered = sorted(frame_scores)
    trim = int(len(ordered) * 0.1)
    if trim:
        ordered = ordered[trim:-trim]
    score = sum(ordered) / len(ordered)
    return Match(
        left_id=min(left.file_id, right.file_id),
        right_id=max(left.file_id, right.file_id),
        score=score,
        details={
            "mean_phash_similarity": sum(phash_scores) / len(phash_scores),
            "mean_dhash_similarity": sum(dhash_scores) / len(dhash_scores),
            "valid_frames": len(frame_scores),
            "duration_delta": abs(left.duration - right.duration),
        },
    )


def _candidate_pairs(signatures: list[VideoSignature]) -> set[tuple[str, str]]:
    eligible = set()
    for left, right in combinations(signatures, 2):
        if duration_within_tolerance(left.duration, right.duration):
            eligible.add(tuple(sorted((left.file_id, right.file_id))))
    if len(signatures) <= 64:
        return eligible

    bands: dict[tuple[int, int, int], list[str]] = {}
    for signature in signatures:
        for frame_index, phash in enumerate(signature.phashes):
            if not signature.valid_mask[frame_index]:
                continue
            for band_index in range(4):
                value = (phash >> (band_index * 16)) & 0xFFFF
                key = (frame_index, band_index, value)
                bands.setdefault(key, []).append(signature.file_id)
    votes: dict[tuple[str, str], int] = {}
    for file_ids in bands.values():
        for left, right in combinations(sorted(set(file_ids)), 2):
            pair = (left, right)
            if pair in eligible:
                votes[pair] = votes.get(pair, 0) + 1
    return {pair for pair, count in votes.items() if count >= 2}


def score_candidates(signatures: list[VideoSignature]) -> list[Match]:
    by_id = {signature.file_id: signature for signature in signatures}
    scored = []
    for left_id, right_id in sorted(_candidate_pairs(signatures)):
        match = score_pair(by_id[left_id], by_id[right_id])
        if match:
            scored.append(match)
    return sorted(scored, key=lambda item: item.score, reverse=True)


def find_matches(signatures: list[VideoSignature], threshold: float) -> list[Match]:
    return [match for match in score_candidates(signatures) if match.score >= threshold]
