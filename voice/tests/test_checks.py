"""The checks of a take on sound built for them, each with the case it must refuse."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import checks

RATE_HZ = 16000
LIMITS = {
    "quiet_db": -38,
    "pause_s": 0.10,
    "stray_s": 0.16,
    "place_syllables": 1.1,
    "syllable_s": [0.16, 0.36],
    "clipped_samples": 8,
}
SHAPE = {"lead_s": 0.05, "tail_s": 0.25, "fade_s": 0.005, "level_dbfs": -18, "peak_dbfs": -3}
LINE = "Ảnh tối quá, mời chụp lại."


def voice(seconds: float, hz: float = 230.0, level: float = 0.3) -> np.ndarray:
    """A vowel: a buzz whose harmonics fall away, as a throat makes them."""
    t = np.arange(int(seconds * RATE_HZ)) / RATE_HZ
    buzz = sum(np.sin(2 * np.pi * hz * k * t) / k for k in range(1, 12))
    return (level * buzz / np.abs(buzz).max()).astype(np.float32)


def hush(seconds: float) -> np.ndarray:
    return np.zeros(int(seconds * RATE_HZ), np.float32)


def reading(*parts: np.ndarray) -> np.ndarray:
    return np.concatenate([hush(0.1), *parts, hush(0.1)])


class Marks(unittest.TestCase):
    def test_counts_words_before_each_mark_inside(self):
        self.assertEqual(checks.syllables(LINE), 6)
        self.assertEqual(checks.marks_inside(LINE), [3])
        self.assertEqual(checks.marks_inside("Ảnh đạt rồi. Mời bạn nói ghi chú."), [3])
        self.assertEqual(checks.marks_inside("Đã dừng ghi."), [], "the last mark has no word after it")


class Faults(unittest.TestCase):
    def test_takes_a_reading_that_rests_at_its_comma(self):
        self.assertIsNone(checks.fault(reading(voice(0.75), hush(0.2), voice(0.75)), RATE_HZ, LINE, LIMITS))

    def test_refuses_one_that_runs_through_its_comma(self):
        self.assertEqual(checks.fault(reading(voice(1.5)), RATE_HZ, LINE, LIMITS), "NO_PAUSE")

    def test_refuses_a_rest_in_the_wrong_place(self):
        early = reading(voice(0.25), hush(0.2), voice(1.25))
        self.assertEqual(checks.fault(early, RATE_HZ, LINE, LIMITS), "NO_PAUSE")
        twice = reading(voice(0.25), hush(0.2), voice(0.5), hush(0.2), voice(0.75))
        self.assertEqual(checks.fault(twice, RATE_HZ, LINE, LIMITS), "STRAY_PAUSE")

    def test_lets_the_closure_of_a_stop_consonant_pass(self):
        stop = reading(voice(0.4), hush(0.06), voice(0.35), hush(0.2), voice(0.75))
        self.assertIsNone(checks.fault(stop, RATE_HZ, LINE, LIMITS))

    def test_refuses_a_rush_a_drawl_a_broken_top_and_silence(self):
        self.assertEqual(checks.fault(reading(voice(0.3), hush(0.2), voice(0.3)), RATE_HZ, LINE, LIMITS), "PACE")
        self.assertEqual(checks.fault(reading(voice(1.4), hush(0.2), voice(1.4)), RATE_HZ, LINE, LIMITS), "PACE")
        torn = reading(np.clip(5 * voice(0.75), -1, 1), hush(0.2), voice(0.75))
        self.assertEqual(checks.fault(torn, RATE_HZ, LINE, LIMITS), "CLIPPED")
        self.assertEqual(checks.fault(hush(1.0), RATE_HZ, LINE, LIMITS), "SILENT")


class Shape(unittest.TestCase):
    def test_gives_every_clip_the_same_margins_and_loudness(self):
        clips = [
            checks.shaped(reading(voice(0.8, level=level)), RATE_HZ, SHAPE, LIMITS["quiet_db"]) for level in (0.05, 0.5)
        ]
        self.assertEqual(len(clips[0]), len(clips[1]))
        self.assertAlmostEqual(len(clips[0]) / RATE_HZ, 0.05 + 0.8 + 0.25, delta=0.02)
        for clip in clips:
            sound = clip[int(0.1 * RATE_HZ) : int(0.7 * RATE_HZ)]
            self.assertAlmostEqual(20 * np.log10(np.sqrt(np.mean(sound**2))), SHAPE["level_dbfs"], delta=0.5)
            self.assertEqual(clip[0], 0.0)
            self.assertEqual(clip[-1], 0.0)

    def test_never_passes_the_peak(self):
        spiky = reading(voice(0.8, level=0.02))
        spiky[RATE_HZ // 2] = 0.9
        clip = checks.shaped(spiky, RATE_HZ, SHAPE, -60)
        self.assertLessEqual(20 * np.log10(np.abs(clip).max()), SHAPE["peak_dbfs"] + 0.01)


class Choice(unittest.TestCase):
    def test_finds_a_pitch(self):
        self.assertAlmostEqual(checks.f0_hz(voice(0.5, hz=230.0), RATE_HZ), 230.0, delta=4)
        self.assertEqual(checks.f0_hz(hush(0.5), RATE_HZ), 0.0)

    def test_puts_the_odd_take_last(self):
        takes = [reading(voice(1.0, hz=hz)) for hz in (228.0, 330.0, 232.0, 230.0)]
        self.assertEqual(checks.nearest_first(takes, RATE_HZ, LIMITS["quiet_db"])[-1], 1)


if __name__ == "__main__":
    unittest.main()
