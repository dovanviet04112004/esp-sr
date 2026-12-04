"""Check the address catalogue the api and the web are generated from, and the checks places_vn.py runs on a fetch."""

from __future__ import annotations

import json
import re
import unittest
from pathlib import Path

from tools import places_vn

CATALOGUE = Path(__file__).resolve().parents[2] / "contracts" / "places_vn.json"


def unit(code: str, name: str, wards: list[tuple[str, str, str]]) -> dict:
    return {
        "Code": code,
        "FullName": name,
        "Wards": [{"Code": c, "FullName": n, "ProvinceCode": p} for c, n, p in wards],
    }


class PlacesTest(unittest.TestCase):
    def setUp(self) -> None:
        self.held = json.loads(CATALOGUE.read_text(encoding="utf-8"))

    def test_codes_are_unique_and_shaped_as_the_catalogue_writes_them(self) -> None:
        provinces = self.held["provinces"]
        wards = [ward for province in provinces for ward in province["wards"]]
        self.assertTrue(all(re.fullmatch(r"[0-9]{2}", one["code"]) for one in provinces))
        self.assertTrue(all(re.fullmatch(r"[0-9]{5}", one["code"]) for one in wards))
        self.assertEqual(len({one["code"] for one in provinces}), len(provinces))
        self.assertEqual(len({one["code"] for one in wards}), len(wards))
        self.assertTrue(all(one["name"].strip() for one in [*provinces, *wards]))

    def test_the_source_is_pinned_and_the_licence_travels_with_the_data(self) -> None:
        source = self.held["source"]
        self.assertRegex(source["ref"], r"^[0-9a-f]{40}$")
        self.assertRegex(source["sha256"], r"^[0-9a-f]{64}$")
        self.assertIn("Permission is hereby granted", self.held["license"])

    def test_a_fetch_is_sorted_by_code(self) -> None:
        provinces = places_vn.provinces_of(
            [
                unit("82", "Tỉnh Đồng Tháp", [("28468", "Xã Tân Phú", "82"), ("28441", "Xã Mỹ An", "82")]),
                unit("01", "Thành phố Hà Nội", [("00004", "Phường Ba Đình", "01")]),
            ]
        )
        self.assertEqual([one["code"] for one in provinces], ["01", "82"])
        self.assertEqual([one["code"] for one in provinces[1]["wards"]], ["28441", "28468"])

    def test_a_ward_filed_under_another_province_stops_the_fetch(self) -> None:
        with self.assertRaises(ValueError):
            places_vn.provinces_of([unit("82", "Tỉnh Đồng Tháp", [("28468", "Xã Tân Phú", "79")])])

    def test_a_repeated_ward_stops_the_fetch(self) -> None:
        with self.assertRaises(ValueError):
            places_vn.provinces_of(
                [
                    unit("82", "Tỉnh Đồng Tháp", [("28468", "Xã Tân Phú", "82")]),
                    unit("79", "Thành phố Hồ Chí Minh", [("28468", "Phường X", "79")]),
                ]
            )


if __name__ == "__main__":
    unittest.main()
