"""Check tools/check_audit.py's reading of both auditors' reports and its judgement against the policy, offline."""

from __future__ import annotations

import datetime as dt
import unittest

from tools import check_audit

TODAY = dt.date(2026, 12, 8)
HIGH = "https://github.com/advisories/GHSA-aaaa-bbbb-cccc"
MODERATE = "https://github.com/advisories/GHSA-dddd-eeee-ffff"

NPM_REPORT = {
    "vulnerabilities": {
        "minio": {"via": ["query-string"]},
        "query-string": {"via": ["decode-uri-component"]},
        "decode-uri-component": {
            "via": [
                {"name": "decode-uri-component", "url": HIGH, "severity": "high", "title": "quadratic"},
                {"name": "decode-uri-component", "url": MODERATE, "severity": "moderate", "title": "exponential"},
            ]
        },
    }
}
PIP_REPORT = {
    "dependencies": [
        {"name": "onnx", "version": "1.17", "vulns": [{"id": "PYSEC-1", "aliases": ["CVE-9"], "description": "a\nb"}]},
        {"name": "pyyaml", "version": "6.0.3", "vulns": []},
    ]
}


def entry(**changes: object) -> dict:
    accepted = {
        "project": "backend",
        "package": "decode-uri-component",
        "ids": ["GHSA-aaaa-bbbb-cccc"],
        "why": "unreachable",
        "review_by": "2027-03-08",
    }
    return {**accepted, **changes}


def policy(*entries: dict) -> dict:
    return {"level": "high", "allow": list(entries)}


class ReportTests(unittest.TestCase):
    def test_npm_advisories_and_not_the_packages_leading_to_them(self) -> None:
        found = check_audit.npm_findings(NPM_REPORT)
        self.assertEqual({(f.package, *f.ids) for f in found}, {
            ("decode-uri-component", "GHSA-aaaa-bbbb-cccc"),
            ("decode-uri-component", "GHSA-dddd-eeee-ffff"),
        })  # fmt: skip

    def test_pip_vulnerabilities_carry_their_aliases_and_no_rating(self) -> None:
        (found,) = check_audit.pip_findings(PIP_REPORT)
        self.assertEqual(found.ids, {"PYSEC-1", "CVE-9"})
        self.assertEqual((found.severity, found.title), (check_audit.UNRATED, "a"))


class JudgeTests(unittest.TestCase):
    npm = check_audit.npm_findings(NPM_REPORT)
    pip = check_audit.pip_findings(PIP_REPORT)

    def test_a_finding_nobody_accepted_fails(self) -> None:
        problems = check_audit.judge("backend", self.npm, policy(), TODAY)
        self.assertEqual(len(problems), 1)
        self.assertIn("GHSA-aaaa-bbbb-cccc", problems[0])

    def test_an_accepted_finding_passes_and_one_below_the_level_never_gates(self) -> None:
        self.assertEqual(check_audit.judge("backend", self.npm, policy(entry()), TODAY), [])

    def test_an_acceptance_past_its_review_date_fails(self) -> None:
        problems = check_audit.judge("backend", self.npm, policy(entry(review_by="2026-12-07")), TODAY)
        self.assertEqual(len(problems), 1)
        self.assertIn("review it", problems[0])

    def test_an_id_no_finding_carries_fails(self) -> None:
        stale = entry(ids=["GHSA-aaaa-bbbb-cccc", "GHSA-gone-gone-gone"])
        problems = check_audit.judge("backend", self.npm, policy(stale), TODAY)
        self.assertEqual(len(problems), 1)
        self.assertIn("GHSA-gone-gone-gone", problems[0])

    def test_an_acceptance_holds_only_for_its_project(self) -> None:
        problems = check_audit.judge("frontend", self.npm, policy(entry()), TODAY)
        self.assertEqual(len(problems), 1)

    def test_every_python_finding_gates_and_an_alias_accepts_it(self) -> None:
        self.assertEqual(len(check_audit.judge("ml", self.pip, policy(), TODAY)), 1)
        onnx = entry(project="ml", package="onnx", ids=["CVE-9"])
        self.assertEqual(check_audit.judge("ml", self.pip, policy(onnx), TODAY), [])


class PolicyTests(unittest.TestCase):
    def test_the_repo_policy_is_well_formed(self) -> None:
        import json

        text = check_audit.POLICY.read_text(encoding="utf-8")
        self.assertEqual(check_audit.policy_problems(json.loads(text)), [])

    def test_an_entry_without_a_reason_or_a_date_is_refused(self) -> None:
        problems = check_audit.policy_problems(policy(entry(why=""), entry(review_by="soon")))
        self.assertEqual(len(problems), 2)

    def test_an_unknown_level_is_refused(self) -> None:
        self.assertEqual(len(check_audit.policy_problems({"level": "severe", "allow": []})), 1)


if __name__ == "__main__":
    unittest.main()
