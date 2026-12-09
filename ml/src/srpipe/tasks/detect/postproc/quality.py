"""The check of a picture just taken, as svc_vision/src/quality.c runs it right after detect (KEHOACH 3.19): mean luma
and the share of blown pixels, the variance of the Laplacian as the sharpness, and three rules on detect's boxes, every
step in integers so that both sides give the same numbers.
Run: python -m srpipe.tasks.detect.postproc.quality [--out contracts/golden] writes contracts/golden/photo_quality/;
python -m srpipe.tasks.detect.postproc.quality measure <folder> prints the numbers of each JPEG in it."""

from __future__ import annotations

import argparse
import sys
from dataclasses import astuple, dataclass
from pathlib import Path

import numpy as np

from srpipe.core.config import ML_ROOT, load_yaml
from srpipe.golden.gold import write_gold

GOLDEN_ROOT = ML_ROOT.parent / "contracts" / "golden"
VISION = ML_ROOT.parent / "contracts" / "vision.yaml"
BLOCK = "photo_quality"
SEED = 20261209
REASONS = ("DARK", "BRIGHT", "BLURRY", "NOTHING", "SMALL", "CUT")  # bit k of the mask is REASONS[k]
LUMA = (77, 150, 29)  # BT.601 in 1/256, summing to 256
LUMA_SHIFT = 8
PERMILLE = 1000
NO_BOX = -1
SIDE_MIN = 3  # the Laplacian needs an inside pixel
PIXELS_MAX = 1 << 20  # m * sum(L^2) stays inside int64 up to here
WIDTH_MAX = 4096  # a row's sum of L^2 stays inside 32 bits on the board
DECODE_STEP = 5  # 2560 x 1920 decoded to 512 x 384, as on the board


@dataclass(frozen=True)
class Limits:
    """The rules' thresholds, as the quality section of contracts/vision.yaml holds them."""

    dark_mean_max: int
    bright_level: int
    bright_share_max_permille: int
    sharp_min: int
    small_area_min_permille: int
    edge_px: int
    cut_area_max_permille: int


@dataclass(frozen=True)
class Scores:
    """What the check gives: the numbers the record carries and the mask of the reasons it falls short."""

    brightness: int
    bright_permille: int
    sharpness: int
    main_permille: int
    reasons: int


def limits_of(vision: dict) -> Limits:
    """The thresholds of the quality section of a loaded vision.yaml."""
    return Limits(**{name: int(vision["quality"][name]) for name in Limits.__dataclass_fields__})


def luma(rgb: np.ndarray) -> np.ndarray:
    """Y of every pixel of an (h, w, 3) uint8 picture, rounded: (77 R + 150 G + 29 B + 128) >> 8."""
    r, g, b = (rgb[..., k].astype(np.int64) for k in range(3))
    return (LUMA[0] * r + LUMA[1] * g + LUMA[2] * b + (1 << (LUMA_SHIFT - 1))) >> LUMA_SHIFT


def rounded_permille(part: int, whole: int) -> int:
    """part / whole in thousandths, rounded half up."""
    return (2 * PERMILLE * part + whole) // (2 * whole)


def sharpness_of(y: np.ndarray) -> int:
    """The variance of the 4-neighbour Laplacian over the inside pixels, floor((m sum L^2 - (sum L)^2) / m^2)."""
    lap = 4 * y[1:-1, 1:-1] - y[:-2, 1:-1] - y[2:, 1:-1] - y[1:-1, :-2] - y[1:-1, 2:]
    m = lap.size
    s1, s2 = int(lap.sum()), int((lap * lap).sum())
    return (m * s2 - s1 * s1) // (m * m)


def check(rgb: np.ndarray, boxes: np.ndarray, detected: bool, limits: Limits, y: np.ndarray | None = None) -> Scores:
    """Score an (h, w, 3) picture and detect's (n, 4) boxes x1 y1 x2 y2 in its pixels; detected says detect ran. y in
    place of luma(rgb) is for a negative control alone."""
    h, w = rgb.shape[:2]
    if h < SIDE_MIN or w < SIDE_MIN or w > WIDTH_MAX or h * w > PIXELS_MAX:
        raise ValueError(
            f"{w} x {h}: sides of at least {SIDE_MIN}, width at most {WIDTH_MAX}, at most {PIXELS_MAX} pixels"
        )
    y = luma(rgb) if y is None else y
    n = h * w
    total = int(y.sum())
    bright = int((y >= limits.bright_level).sum())
    sharpness = sharpness_of(y)
    dark = total < limits.dark_mean_max * n
    reasons = 0
    reasons |= dark << REASONS.index("DARK")
    reasons |= (bright * PERMILLE > limits.bright_share_max_permille * n) << REASONS.index("BRIGHT")
    reasons |= (not dark and sharpness < limits.sharp_min) << REASONS.index("BLURRY")
    main_permille = NO_BOX
    if detected and len(boxes) == 0:
        reasons |= 1 << REASONS.index("NOTHING")
    elif detected:
        areas = [max(0, int(x2) - int(x1)) * max(0, int(y2) - int(y1)) for x1, y1, x2, y2 in boxes]
        main = int(np.argmax(areas))
        area = areas[main]
        x1, y1, x2, y2 = (int(v) for v in boxes[main])
        edge = limits.edge_px
        touches = x1 <= edge or y1 <= edge or x2 >= w - edge or y2 >= h - edge
        main_permille = rounded_permille(area, n)
        reasons |= (area * PERMILLE < limits.small_area_min_permille * n) << REASONS.index("SMALL")
        reasons |= (touches and area * PERMILLE < limits.cut_area_max_permille * n) << REASONS.index("CUT")
    return Scores((2 * total + n) // (2 * n), rounded_permille(bright, n), sharpness, main_permille, reasons)


def reasons_of(mask: int) -> list[str]:
    """The names of the reasons a mask holds, in the rules' order."""
    return [name for k, name in enumerate(REASONS) if mask >> k & 1]


def picture(rng: np.random.Generator, h: int, w: int, level: float, noise: float = 60.0, blur: int = 0) -> np.ndarray:
    """A textured (h, w, 3) picture around level, box-blurred over blur pixels each way when blur > 0."""
    base = rng.normal(level, noise, size=(h, w, 3))
    if blur:
        kernel = np.ones(2 * blur + 1) / (2 * blur + 1)
        for axis in (0, 1):
            base = np.apply_along_axis(lambda line: np.convolve(line, kernel, mode="same"), axis, base)
    return np.clip(np.rint(base), 0, 255).astype(np.uint8)


def ramp(h: int, w: int) -> np.ndarray:
    """A smooth (h, w, 3) gradient with no detail: the Laplacian of a ramp is nothing but its rounding."""
    rows, cols = np.mgrid[0:h, 0:w]
    level = 40.0 + 160.0 * (rows / (h - 1) + cols / (w - 1)) / 2.0
    return np.repeat(np.rint(level)[..., None], 3, axis=2).astype(np.uint8)


def case(rgb: np.ndarray, boxes: list[list[int]], detected: bool, limits: Limits, wrong_luma: bool = False) -> dict:
    """The tensors of one case: the picture, the boxes, detected and the limits, and the scores; wrong_luma scores a
    negative control with luma weights one step off."""
    held = np.array(boxes, dtype=np.int32).reshape(-1, 4)
    y = None
    if wrong_luma:
        r, g, b = (rgb[..., k].astype(np.int64) for k in range(3))
        y = (76 * r + 150 * g + 30 * b + 128) >> LUMA_SHIFT
    scores = check(rgb, held, detected, limits, y)
    return {
        "rgb": rgb,
        "boxes": held,
        "config": np.array([int(detected), *astuple(limits)], dtype=np.int32),
        "scores": np.array(astuple(scores), dtype=np.int32),
    }


def emit(root: Path) -> list[Path]:
    """One case a rule: a sound picture with a big box; a dark one with no box; a smooth ramp with a small box; a
    blown one with a small box at an edge; one detect did not run on; and a negative control, luma weights one off."""
    rng = np.random.default_rng(SEED)
    limits = limits_of(load_yaml(VISION))
    cases = {
        "case_000": case(picture(rng, 64, 48, 128.0), [[8, 10, 40, 54]], True, limits),
        "case_001": case(picture(rng, 48, 64, 18.0, noise=8.0), [], True, limits),
        "case_002": case(ramp(72, 96), [[40, 30, 44, 35]], True, limits),
        "case_003": case(picture(rng, 64, 48, 252.0, noise=6.0), [[0, 20, 12, 40]], True, limits),
        "case_004": case(picture(rng, 40, 30, 100.0, blur=1), [], False, limits),
        "case_neg_000": case(picture(rng, 64, 48, 128.0), [[8, 10, 40, 54]], True, limits, wrong_luma=True),
    }
    written = []
    for name, tensors in cases.items():
        path = root / BLOCK / f"{name}.gold"
        write_gold(path, tensors)
        written.append(path)
    return written


def board_view(path: Path) -> np.ndarray:
    """A full picture as the board's decoder hands it to detect: every DECODE_STEP-th pixel of the decoded frame, as
    esp_new_jpeg's 1:5 step picks the nearest one and smooths nothing (board_c.md 4.32), turned a quarter clockwise."""
    from PIL import Image

    with Image.open(path) as image:
        full = image.convert("RGB")
        size = (full.width // DECODE_STEP, full.height // DECODE_STEP)
        frame = full.resize(size, Image.Resampling.NEAREST).transpose(Image.Transpose.ROTATE_270)
        return np.asarray(frame, dtype=np.uint8)


def measure(folder: Path, limits: Limits) -> list[tuple[str, Scores]]:
    """The scores of every JPEG under folder as the board would see it, with no boxes: the picture's rules alone."""
    found = []
    for path in sorted([*folder.rglob("*.jpg"), *folder.rglob("*.JPG")]):
        found.append((str(path.relative_to(folder)), check(board_view(path), np.zeros((0, 4)), False, limits)))
    return found


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("step", nargs="?", default="emit", choices=["emit", "measure"])
    parser.add_argument("folder", nargs="?", type=Path)
    parser.add_argument("--out", type=Path, default=GOLDEN_ROOT)
    args = parser.parse_args(argv)
    if args.step == "emit":
        for path in emit(args.out):
            print(path)
        return 0
    if args.folder is None:
        parser.error("measure needs a folder of JPEGs")
    for name, scores in measure(args.folder, limits_of(load_yaml(VISION))):
        named = ",".join(reasons_of(scores.reasons))
        print(f"{name}\t{scores.brightness}\t{scores.bright_permille}\t{scores.sharpness}\t{named}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
