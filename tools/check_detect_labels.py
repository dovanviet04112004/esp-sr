#!/usr/bin/env python3
"""Every class of the locked detect model has a label in both of the web's catalogues (KEHOACH 4.9).

A new model in contracts/models.lock.json brings its class names; whoever locks it writes their Vietnamese and English
labels into detectClasses of frontend/messages/{vi,en}.json in the same change, since machine translation proved wrong.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOCK = ROOT / "contracts" / "models.lock.json"
MESSAGES = ROOT / "frontend" / "messages"
LOCALES = ("vi", "en")
SECTION = "detectClasses"


def problems_of(names: list[str], catalogues: dict[str, dict]) -> list[str]:
    """One line per class of the model whose label is missing or blank in a catalogue."""
    problems = []
    for locale, catalogue in catalogues.items():
        labels = catalogue.get(SECTION, {})
        for name in names:
            if not str(labels.get(name, "")).strip():
                problems.append(f"frontend/messages/{locale}.json: {SECTION} lacks a label for {name!r}")
    return problems


def main() -> int:
    names = json.loads(LOCK.read_text(encoding="utf-8"))["models"]["detect"]["names"]
    catalogues = {locale: json.loads((MESSAGES / f"{locale}.json").read_text(encoding="utf-8")) for locale in LOCALES}
    problems = problems_of(names, catalogues)
    for problem in problems:
        print(problem, file=sys.stderr)
    print(f"check_detect_labels: {len(names)} class(es), {len(problems)} problem(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
