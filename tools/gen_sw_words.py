#!/usr/bin/env python3
"""Write the service worker's lock-screen words and app name from both catalogues (KEHOACH 10.11).

The worker cannot load the app's catalogues, so it reads this one generated copy, and no
sentence is typed into the worker by hand. Run with --check to fail when the committed file
differs from what the catalogues give, as pre-commit and CI do.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MESSAGES = Path("frontend") / "messages"
OUT = Path("frontend") / "public" / "sw-words.js"
LOCALES = ("vi", "en")
SECTION = "push"


def render(root: Path) -> str:
    """The file's text for the repo under `root`: the three-line banner, then the name and words per locale.

    Raises:
        ValueError: when one catalogue has a lock-screen word the other lacks.
    """
    names, words = {}, {}
    for locale in LOCALES:
        catalogue = json.loads((root / MESSAGES / f"{locale}.json").read_text(encoding="utf-8"))
        names[locale] = catalogue["app"]["name"]
        words[locale] = catalogue.get(SECTION, {})
    lopsided = sorted(set(words["vi"]) ^ set(words["en"]))
    if lopsided:
        raise ValueError(f"push words in one catalogue only: {lopsided}")
    return (
        "// GENERATED FILE - DO NOT EDIT.\n"
        "// Source: frontend/messages/{vi,en}.json\n"
        "// Regenerate: python3 tools/gen_sw_words.py\n"
        f"self.SW_NAME = {json.dumps(names, ensure_ascii=False, indent=2, sort_keys=True)};\n"
        f"self.SW_WORDS = {json.dumps(words, ensure_ascii=False, indent=2, sort_keys=True)};\n"
    )


def stale(root: Path) -> bool:
    """Whether the committed file under `root` differs from what the catalogues give."""
    held = root / OUT
    return not held.exists() or held.read_text(encoding="utf-8") != render(root)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="compare with the committed file instead of writing it")
    args = parser.parse_args()
    try:
        text = render(ROOT)
    except ValueError as fell:
        print(f"gen_sw_words: {fell}", file=sys.stderr)
        return 1
    if args.check:
        if stale(ROOT):
            print(f"{OUT} is out of date with the catalogues; run python3 tools/gen_sw_words.py", file=sys.stderr)
            return 1
        print(f"gen_sw_words: {OUT} matches the catalogues")
        return 0
    (ROOT / OUT).write_text(text, encoding="utf-8")
    print(f"gen_sw_words: wrote {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
