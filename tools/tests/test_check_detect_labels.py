"""Check that tools/check_detect_labels.py holds the locked detect model's classes to both catalogues."""

from __future__ import annotations

import unittest

from tools import check_detect_labels

NAMES = ["person", "water buffalo"]


def catalogues(vi: dict[str, str], en: dict[str, str]) -> dict[str, dict]:
    return {"vi": {"detectClasses": vi}, "en": {"detectClasses": en}}


class DetectLabelsTests(unittest.TestCase):
    def test_every_class_labelled_in_both_catalogues_passes(self) -> None:
        english = {"person": "person", "water buffalo": "water buffalo"}
        both = catalogues({"person": "người", "water buffalo": "trâu"}, english)
        self.assertEqual(check_detect_labels.problems_of(NAMES, both), [])

    def test_a_new_class_without_a_vietnamese_label_fails(self) -> None:
        short = catalogues({"person": "người"}, {"person": "person", "water buffalo": "water buffalo"})
        problems = check_detect_labels.problems_of(NAMES, short)
        self.assertEqual(len(problems), 1)
        self.assertIn("vi.json", problems[0])
        self.assertIn("water buffalo", problems[0])

    def test_a_blank_label_counts_as_missing(self) -> None:
        blank = catalogues({"person": "người", "water buffalo": " "}, {"person": "person", "water buffalo": ""})
        self.assertEqual(len(check_detect_labels.problems_of(NAMES, blank)), 2)

    def test_the_repo_labels_every_class_of_its_model(self) -> None:
        self.assertEqual(check_detect_labels.main(), 0)


if __name__ == "__main__":
    unittest.main()
