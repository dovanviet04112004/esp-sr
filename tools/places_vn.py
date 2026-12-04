#!/usr/bin/env python3
"""Refresh contracts/places_vn.json from one pinned commit of the provinces database (KEHOACH 4.2, 10.5).

The upstream project republishes the statistics office's two-tier catalogue after every resolution that moves a
border or renames a unit. The repo keeps one commit of it, with the file's sha256 and the upstream licence, and
gen_contracts.py turns it into places.ts for the api and the web. Without --ref the commit already pinned is fetched
again, which must give back the same file.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
TARGET = REPO_ROOT / "contracts" / "places_vn.json"
UNITS_FILE = "json/vn_only_simplified_json_generated_data_vn_units.json"
METADATA_FILE = "json/vn_provinces_metadata.json"
LICENSE_FILE = "LICENSE"
TIMEOUT_S = 60
PROVINCE_CODE = re.compile(r"^[0-9]{2}$")
WARD_CODE = re.compile(r"^[0-9]{5}$")
CATALOGUE = "Danh mục hành chính hai cấp của Cục Thống kê, Quyết định 19/2025/QĐ-TTg, hiệu lực 01/7/2025"


def fetch(base: str, ref: str, path: str) -> bytes:
    with urllib.request.urlopen(f"{base}/{ref}/{path}", timeout=TIMEOUT_S) as reply:
        return reply.read()


def provinces_of(units: list[dict]) -> list[dict]:
    """The catalogue as stored: provinces by code, each with its wards by code; anything malformed stops the run."""
    provinces: list[dict] = []
    seen: set[str] = set()
    for unit in units:
        code, name = unit["Code"], unit["FullName"].strip()
        if not PROVINCE_CODE.match(code) or not name or code in seen:
            raise ValueError(f"province {code!r} {name!r} is malformed or repeated")
        seen.add(code)
        wards = []
        for ward in unit["Wards"]:
            ward_code, ward_name = ward["Code"], ward["FullName"].strip()
            if not WARD_CODE.match(ward_code) or not ward_name or ward_code in seen or ward["ProvinceCode"] != code:
                raise ValueError(f"ward {ward_code!r} {ward_name!r} of {code} is malformed, repeated or misfiled")
            seen.add(ward_code)
            wards.append({"code": ward_code, "name": ward_name})
        if not wards:
            raise ValueError(f"province {code} has no wards")
        provinces.append({"code": code, "name": name, "wards": sorted(wards, key=lambda one: one["code"])})
    return sorted(provinces, key=lambda one: one["code"])


def render(source: dict, licence: str, provinces: list[dict]) -> str:
    """One ward per line, so a renamed ward is a one-line diff."""
    lines = [
        "{",
        f'  "source": {json.dumps(source, ensure_ascii=False)},',
        f'  "license": {json.dumps(licence, ensure_ascii=False)},',
        '  "provinces": [',
    ]
    for at, province in enumerate(provinces):
        name = json.dumps(province["name"], ensure_ascii=False)
        lines.append(f'    {{"code": "{province["code"]}", "name": {name}, "wards": [')
        wards = province["wards"]
        lines += [
            f"      {json.dumps(ward, ensure_ascii=False)}{',' if index < len(wards) - 1 else ''}"
            for index, ward in enumerate(wards)
        ]
        lines.append(f"    ]}}{',' if at < len(provinces) - 1 else ''}")
    lines += ["  ]", "}"]
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base", help="raw-file root of the upstream repo; default: the one places_vn.json names")
    parser.add_argument("--ref", help="upstream commit to pin; default: the one places_vn.json names")
    args = parser.parse_args()
    held = json.loads(TARGET.read_text(encoding="utf-8"))["source"] if TARGET.exists() else {}
    base, ref = args.base or held.get("base"), args.ref or held.get("ref")
    if not base or not ref:
        parser.error("no places_vn.json yet: give --base and --ref")
    raw = fetch(base, ref, UNITS_FILE)
    metadata = json.loads(fetch(base, ref, METADATA_FILE))
    licence = fetch(base, ref, LICENSE_FILE).decode("utf-8").strip()
    provinces = provinces_of(json.loads(raw))
    source = {
        "base": base,
        "ref": ref,
        "file": UNITS_FILE,
        "sha256": hashlib.sha256(raw).hexdigest(),
        "version": metadata["DatasetVersion"],
        "latestDecree": metadata["LatestDecree"],
        "generatedAt": metadata["GeneratedAt"],
        "catalogue": CATALOGUE,
    }
    TARGET.write_text(render(source, licence, provinces), encoding="utf-8")
    wards = sum(len(one["wards"]) for one in provinces)
    print(f"wrote {TARGET.relative_to(REPO_ROOT)}: {len(provinces)} provinces, {wards} wards")
    print(f"upstream {source['version']}, latest decree {source['latestDecree']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
