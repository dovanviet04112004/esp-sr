#!/usr/bin/env python3
"""Every notification kind is declared in all the places that name it (KEHOACH 10.11).

The Prisma enum, the api's kinds table, the web's union and look table, the web's
sentence keys and both catalogues each list the kinds. Two `Record`s catch a table
missing a row; nothing else catches a sentence missing from a catalogue, or a kind
whose group differs between the api and the web.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCHEMA = ROOT / "backend" / "prisma" / "schema.prisma"
BACKEND_KINDS = ROOT / "backend" / "src" / "modules" / "notifications" / "notice-kinds.ts"
FRONTEND_KINDS = ROOT / "frontend" / "components" / "notifications" / "kinds.ts"
MESSAGES = ROOT / "frontend" / "messages"
LOCALES = ("vi", "en")

BACKEND_TABLE = "export const NOTICE_KINDS: Record<NoticeKind, KindRule> = {"
FRONTEND_TABLE = "export const NOTICE_LOOK: Record<NoticeKind, KindLook> = {"
ENTRY = re.compile(r"^  ([A-Z][A-Z_]*): \{$", re.MULTILINE)
CATEGORY = re.compile(r'category: "([A-Z_]+)"')
QUOTED = re.compile(r'"([A-Za-z][A-Za-z0-9_]*)"')


def block(text: str, opening: str, closing: str) -> str:
    """The text between `opening` and the first `closing` after it."""
    start = text.index(opening) + len(opening)
    return text[start : text.index(closing, start)]


def table(text: str, opening: str) -> dict[str, str]:
    """Each kind a table lists, with the category its row names."""
    body = block(text, opening, "\n};")
    heads = list(ENTRY.finditer(body))
    rows: dict[str, str] = {}
    for at, head in enumerate(heads):
        end = heads[at + 1].start() if at + 1 < len(heads) else len(body)
        named = CATEGORY.search(body[head.end() : end])
        rows[head.group(1)] = named.group(1) if named else ""
    return rows


def found_in(root: Path) -> dict[str, object]:
    """Every list of kinds and sentences the repo under `root` holds."""
    schema = (root / SCHEMA.relative_to(ROOT)).read_text(encoding="utf-8")
    front = (root / FRONTEND_KINDS.relative_to(ROOT)).read_text(encoding="utf-8")
    back = (root / BACKEND_KINDS.relative_to(ROOT)).read_text(encoding="utf-8")
    messages = root / MESSAGES.relative_to(ROOT)
    return {
        "enum": re.findall(r"^\s+([A-Z][A-Z_]*)$", block(schema, "enum NoticeKind {", "\n}"), re.MULTILINE),
        "backend": table(back, BACKEND_TABLE),
        "union": QUOTED.findall(block(front, "export type NoticeKind =", ";")),
        "sentences": set(QUOTED.findall(block(front, "export type NoticeSentence =", ";"))),
        "looks": table(front, FRONTEND_TABLE),
        "catalogues": {
            locale: json.loads((messages / f"{locale}.json").read_text(encoding="utf-8")).get("notices", {})
            for locale in LOCALES
        },
    }


def problems_of(found: dict[str, object]) -> tuple[int, list[str]]:
    """How many kinds there are, and one line per place that fails to name one."""
    backend, looks, sentences = found["backend"], found["looks"], found["sentences"]
    kinds = sorted(set(found["enum"]) | set(backend) | set(found["union"]) | set(looks))
    problems: list[str] = []
    for kind in kinds:
        held = [
            ("the NoticeKind enum", kind in found["enum"]),
            ("NOTICE_KINDS in notice-kinds.ts", kind in backend),
            ("the NoticeKind union in kinds.ts", kind in found["union"]),
            ("NOTICE_LOOK in kinds.ts", kind in looks),
            (f'NoticeSentence, as "label_{kind}"', f"label_{kind}" in sentences),
            (
                f'NoticeSentence, as "line_{kind}"',
                any(s == f"line_{kind}" or s.startswith(f"line_{kind}_") for s in sentences),
            ),
        ]
        problems += [f"{kind}: missing from {name}" for name, ok in held if not ok]
        if kind in backend and kind in looks and backend[kind] != looks[kind]:
            problems.append(f"{kind}: category {backend[kind]} in the api, {looks[kind]} in the web")
    for locale, catalogue in found["catalogues"].items():
        problems += [f"notices.{key} missing from {locale}.json" for key in sorted(sentences) if key not in catalogue]
    return len(kinds), problems


def main() -> int:
    count, problems = problems_of(found_in(ROOT))
    for problem in problems:
        print(problem, file=sys.stderr)
    print(f"check_notice_kinds: {count} kind(s), {len(problems)} problem(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
