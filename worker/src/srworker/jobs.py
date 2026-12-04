"""The job table as a worker sees it: claim with SKIP LOCKED, beat, finish, and report itself (KEHOACH 10.2, 10.9)."""

from __future__ import annotations

import json
from dataclasses import dataclass

import psycopg
from psycopg.types.json import Jsonb

from srworker.catalog import Goal

CLAIM = """
UPDATE "Job" SET "status" = 'RUNNING', "host" = %(host)s, "commit" = %(commit)s, "startedAt" = now(), "beatAt" = now()
 WHERE "id" = (
   SELECT "id" FROM "Job"
    WHERE "status" = 'QUEUED' AND (%(gpu)s OR NOT "gpu") AND "goal" = ANY(%(goals)s)
    ORDER BY "createdAt", "id"
    FOR UPDATE SKIP LOCKED
    LIMIT 1)
RETURNING "id", "goal", "params"
"""

BEAT = """
UPDATE "Job" SET "beatAt" = now(), "logChunks" = %(chunks)s, "progress" = COALESCE(%(progress)s, "progress")
 WHERE "id" = %(id)s
RETURNING "status"
"""

FINISH = """
UPDATE "Job" SET "status" = %(status)s, "exitCode" = %(exit_code)s, "reason" = %(reason)s, "logChunks" = %(chunks)s,
       "newRuns" = %(new_runs)s, "finishedAt" = now(), "beatAt" = now()
 WHERE "id" = %(id)s
"""

ANNOUNCE = """
INSERT INTO "Worker" ("name", "gpu", "commit", "goals", "beatAt")
VALUES (%(name)s, %(gpu)s, %(commit)s, %(goals)s, now())
ON CONFLICT ("name") DO UPDATE SET "gpu" = EXCLUDED."gpu", "commit" = EXCLUDED."commit", "goals" = EXCLUDED."goals",
       "beatAt" = EXCLUDED."beatAt"
"""


@dataclass(frozen=True)
class Claimed:
    id: str
    goal: str
    params: list[str]


def claim(conn: psycopg.Connection, host: str, commit: str, gpu: bool, goals: list[str]) -> Claimed | None:
    """The oldest queued job this worker can run, now its own; two workers never take the same one."""
    row = conn.execute(CLAIM, {"host": host, "commit": commit, "gpu": gpu, "goals": goals}).fetchone()
    return Claimed(row[0], row[1], list(row[2] or [])) if row else None


def beat(conn: psycopg.Connection, job_id: str, chunks: int, progress: float | None = None) -> str:
    """Show the job alive and return its status, CANCELLING when the web asked it to stop."""
    row = conn.execute(BEAT, {"id": job_id, "chunks": chunks, "progress": progress}).fetchone()
    return row[0] if row else "CANCELLED"


def finish(
    conn: psycopg.Connection,
    job_id: str,
    status: str,
    exit_code: int | None,
    chunks: int,
    new_runs: list[str],
    reason: str | None = None,
) -> None:
    conn.execute(
        FINISH,
        {
            "id": job_id,
            "status": status,
            "exit_code": exit_code,
            "reason": reason,
            "chunks": chunks,
            "new_runs": new_runs,
        },
    )


def announce(conn: psycopg.Connection, name: str, gpu: bool, commit: str, goals: dict[str, Goal]) -> None:
    """Report this machine and its commit's goals; the api takes jobs only for goals a live worker reported."""
    rows = [goal.as_row() for goal in goals.values()]
    conn.execute(ANNOUNCE, {"name": name, "gpu": gpu, "commit": commit, "goals": Jsonb(json.loads(json.dumps(rows)))})
