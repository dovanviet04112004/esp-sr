"""The check of a picture just taken (KEHOACH 3.19): each rule fires on its own fault and no other, the dark rule holds
the blur rule back, a big box at an edge is fine, detect's rules wait for detect, and the golden set's negative control
gives other numbers than the check."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import numpy as np

from srpipe.core.config import load_yaml
from srpipe.golden.gold import read_gold
from srpipe.tasks.detect.postproc import quality

LIMITS = quality.Limits(
    dark_mean_max=50,
    bright_level=250,
    bright_share_max_permille=300,
    sharp_min=12,
    small_area_min_permille=15,
    edge_px=2,
    cut_area_max_permille=100,
)
NONE = np.zeros((0, 4), dtype=np.int64)


def textured(level: float, h: int = 64, w: int = 48, seed: int = 0) -> np.ndarray:
    return quality.picture(np.random.default_rng(seed), h, w, level)


def reasons(rgb: np.ndarray, boxes=NONE, detected: bool = True) -> list[str]:
    return quality.reasons_of(quality.check(rgb, np.asarray(boxes).reshape(-1, 4), detected, LIMITS).reasons)


def test_a_sound_picture_with_a_big_box_in_the_middle_passes() -> None:
    assert reasons(textured(128.0), [[8, 10, 40, 54]]) == []


def test_each_picture_rule_fires_on_its_own_fault() -> None:
    assert reasons(textured(15.0), [[8, 10, 40, 54]]) == ["DARK"], "dark and noisy: never called soft as well"
    assert reasons(np.full((64, 48, 3), 255, np.uint8), [[8, 10, 40, 54]]) == ["BRIGHT", "BLURRY"]
    flat = np.full((64, 48, 3), 120, np.uint8)
    assert reasons(flat, [[8, 10, 40, 54]]) == ["BLURRY"], "no detail at all"


def test_detects_rules_need_detect_and_judge_its_biggest_box() -> None:
    sound = textured(128.0)
    assert reasons(sound) == ["NOTHING"]
    assert reasons(sound, detected=False) == [], "detect did not run: nothing to say about objects"
    assert reasons(sound, [[20, 20, 25, 25], [8, 10, 40, 54]]) == [], "the biggest box rules, not the first"
    assert reasons(sound, [[20, 20, 26, 26]]) == ["SMALL"]
    assert reasons(sound, [[0, 20, 12, 40]]) == ["CUT"], "a small object stuck at the left edge"
    assert reasons(sound, [[30, 30, 48, 64]]) == [], "touching the right and bottom edges but big: in part is fine"


def test_numbers_are_the_integers_both_sides_compute() -> None:
    grey = np.full((5, 4, 3), 100, np.uint8)
    scores = quality.check(grey, NONE, False, LIMITS)
    assert (scores.brightness, scores.bright_permille, scores.sharpness, scores.main_permille) == (100, 0, 0, -1)
    assert int(quality.luma(np.array([[[255, 255, 255]]], np.uint8))[0, 0]) == 255
    assert int(quality.luma(np.array([[[1, 0, 0]]], np.uint8))[0, 0]) == 0, "(77 + 128) >> 8"
    dot = np.zeros((3, 3, 3), np.uint8)
    dot[1, 1] = 255
    assert quality.check(dot, NONE, False, LIMITS).sharpness == 0, "one inside pixel: no variance"
    assert quality.check(textured(128.0), np.array([[0, 0, 48, 32]]), True, LIMITS).main_permille == 500


def test_the_limits_come_from_vision_yaml_and_the_golden_controls_differ(tmp_path: Path) -> None:
    held = quality.limits_of(load_yaml(quality.VISION))
    assert held == replace(LIMITS), "the tests read the thresholds the board runs on"
    quality.emit(tmp_path)
    case = read_gold(tmp_path / quality.BLOCK / "case_neg_000.gold")
    rgb, boxes, config = case["rgb"], case["boxes"], case["config"]
    right = quality.check(rgb, boxes, bool(config[0]), held)
    assert tuple(case["scores"]) != (
        right.brightness,
        right.bright_permille,
        right.sharpness,
        right.main_permille,
        right.reasons,
    ), "the negative control must fail against the true check"
    names = sorted(p.stem for p in (tmp_path / quality.BLOCK).glob("*.gold"))
    assert names == ["case_000", "case_001", "case_002", "case_003", "case_004", "case_neg_000"]
    reasons_seen = set()
    for name in names[:-1]:
        reasons_seen |= set(quality.reasons_of(int(read_gold(tmp_path / quality.BLOCK / f"{name}.gold")["scores"][4])))
    assert reasons_seen == set(quality.REASONS), "the cases between them exercise every rule"
