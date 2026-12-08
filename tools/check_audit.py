#!/usr/bin/env python3
"""Known vulnerabilities in a project's locked dependencies fail unless tools/audit_policy.json accepts them.

npm projects are judged by `npm audit --omit=dev` from the policy's level up; uv projects by pip-audit on every pin of
uv.lock, which rates nothing, so every finding counts. An accepted entry past its review date, or an id in it that no
finding carries any more, fails too, so the list cannot outlive its reasons (KEHOACH 10.14).
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POLICY = ROOT / "tools" / "audit_policy.json"
NPM_LEVELS = ("info", "low", "moderate", "high", "critical")
UNRATED = "unrated"
AUDIT_TIMEOUT_S = 600
ENTRY_KEYS = ("project", "package", "ids", "why", "review_by")


@dataclass(frozen=True)
class Finding:
    package: str
    ids: frozenset[str]  # the advisory's own id and its aliases
    severity: str
    title: str

    def label(self) -> str:
        return f"{self.package} {'/'.join(sorted(self.ids))} ({self.severity}): {self.title}"


def npm_findings(report: dict) -> list[Finding]:
    """Advisories of an `npm audit --json` report; packages that only lead to one are not findings themselves."""
    found: dict[tuple[str, str], Finding] = {}
    for vulnerability in report.get("vulnerabilities", {}).values():
        for via in vulnerability.get("via", []):
            if not isinstance(via, dict):
                continue
            advisory = via["url"].rstrip("/").rsplit("/", 1)[-1]
            found[(via["name"], advisory)] = Finding(via["name"], frozenset({advisory}), via["severity"], via["title"])
    return list(found.values())


def pip_findings(report: dict) -> list[Finding]:
    """Vulnerabilities of a `pip-audit -f json` report."""
    found: dict[tuple[str, str], Finding] = {}
    for dependency in report.get("dependencies", []):
        for vuln in dependency.get("vulns", []):
            lines = (vuln.get("description") or "").strip().splitlines()
            ids = frozenset({vuln["id"], *vuln.get("aliases", [])})
            title = lines[0] if lines else ""
            found[(dependency["name"], vuln["id"])] = Finding(dependency["name"], ids, UNRATED, title)
    return list(found.values())


def policy_problems(policy: dict) -> list[str]:
    problems = []
    if policy.get("level") not in NPM_LEVELS:
        problems.append(f"audit_policy.json: level must be one of {', '.join(NPM_LEVELS)}")
    for index, entry in enumerate(policy.get("allow", [])):
        missing = [key for key in ENTRY_KEYS if not entry.get(key)]
        if missing:
            problems.append(f"audit_policy.json: allow[{index}] lacks {', '.join(missing)}")
            continue
        try:
            dt.date.fromisoformat(entry["review_by"])
        except ValueError:
            problems.append(f"audit_policy.json: allow[{index}] review_by is not a YYYY-MM-DD date")
    return problems


def gates(finding: Finding, level: str) -> bool:
    return finding.severity == UNRATED or NPM_LEVELS.index(finding.severity) >= NPM_LEVELS.index(level)


def judge(project: str, findings: list[Finding], policy: dict, today: dt.date) -> list[str]:
    """Problems of one project's findings against the policy; empty means the project passes."""
    entries = [entry for entry in policy["allow"] if entry["project"] == project]
    problems = []
    for finding in findings:
        if not gates(finding, policy["level"]):
            continue
        accepting = [e for e in entries if e["package"] == finding.package and finding.ids & set(e["ids"])]
        if not accepting:
            problems.append(f"{project}: {finding.label()}")
        elif all(dt.date.fromisoformat(e["review_by"]) < today for e in accepting):
            problems.append(f"{project}: accepted until {accepting[0]['review_by']}, review it: {finding.label()}")
    for entry in entries:
        carried = {i for f in findings if f.package == entry["package"] for i in f.ids}
        for advisory in entry["ids"]:
            if advisory not in carried:
                problems.append(f"{project}: {entry['package']} {advisory} is accepted but no longer found; drop it")
    return problems


def run_json(command: list[str], cwd: Path) -> dict:
    # Both auditors exit non-zero when they find something, so the report on stdout decides, not the status.
    done = subprocess.run(command, cwd=cwd, capture_output=True, text=True, timeout=AUDIT_TIMEOUT_S, check=False)
    try:
        report = json.loads(done.stdout)
    except json.JSONDecodeError as error:
        raise RuntimeError(f"{' '.join(command)} gave no report: {done.stderr.strip()[-500:]}") from error
    if "error" in report:
        raise RuntimeError(f"{' '.join(command)} failed: {report['error']}")
    return report


def findings_of(project_dir: Path) -> list[Finding]:
    if (project_dir / "package-lock.json").is_file():
        return npm_findings(run_json(["npm", "audit", "--omit=dev", "--json"], project_dir))
    if not (project_dir / "uv.lock").is_file():
        raise RuntimeError(f"{project_dir.name}: neither package-lock.json nor uv.lock")
    if shutil.which("pip-audit") is None:
        raise RuntimeError("pip-audit is not on PATH; install the CI's pin with `uv tool install pip-audit==2.10.1`")
    exported = subprocess.run(
        ["uv", "export", "--frozen", "--no-hashes", "--no-emit-project", "--no-emit-local", "--all-extras",
         "--all-groups", "--quiet"],
        cwd=project_dir, capture_output=True, text=True, timeout=AUDIT_TIMEOUT_S, check=True,
    ).stdout  # fmt: skip
    with tempfile.NamedTemporaryFile("w", suffix=".txt") as pins:
        pins.write(exported)
        pins.flush()
        command = ["pip-audit", "--no-deps", "--disable-pip", "--progress-spinner", "off", "-f", "json", "-r"]
        return pip_findings(run_json([*command, pins.name], project_dir))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("projects", nargs="+", help="directories under the repo root, e.g. backend worker")
    args = parser.parse_args(argv)
    policy = json.loads(POLICY.read_text(encoding="utf-8"))
    problems = policy_problems(policy)
    if problems:
        print("\n".join(problems), file=sys.stderr)
        return 1
    today = dt.date.today()
    for project in args.projects:
        try:
            findings = findings_of(ROOT / project)
        except (RuntimeError, subprocess.SubprocessError) as error:
            problems.append(f"{project}: {error}")
            continue
        found = judge(project, findings, policy, today)
        problems += found
        print(f"check_audit: {project}: {len(findings)} finding(s), {len(found)} problem(s)")
    for problem in problems:
        print(problem, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
