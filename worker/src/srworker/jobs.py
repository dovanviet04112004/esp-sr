"""The job table as a worker sees it: claim with SKIP LOCKED, beat, finish, and report itself (KEHOACH 10.2, 10.9)."""

from __future__ import annotations

from dataclasses import dataclass

import psycopg
from psycopg.types.json import Jsonb

from srworker.catalog import Chain, Goal

# A chain's step waits for every earlier step and runs only where its chain runs, on a machine able to run it all.
CLAIM = """
UPDATE "Job" SET "status" = 'RUNNING', "host" = %(host)s, "commit" = %(commit)s, "startedAt" = now(), "beatAt" = now()
 WHERE "id" = (
   SELECT j."id" FROM "Job" j LEFT JOIN "Chain" c ON c."id" = j."chainId"
    WHERE j."status" = 'QUEUED' AND (%(gpu)s OR NOT j."gpu") AND j."goal" = ANY(%(goals)s)
      AND (j."chainId" IS NULL OR (
            (c."host" IS NULL OR c."host" = %(host)s) AND (%(gpu)s OR NOT c."gpu")
        AND NOT EXISTS (SELECT 1 FROM "Job" p
                         WHERE p."chainId" = j."chainId" AND p."step" < j."step" AND p."status" <> 'DONE')
        AND NOT EXISTS (SELECT 1 FROM "Job" s WHERE s."chainId" = j."chainId" AND s."goal" <> ALL(%(goals)s))))
    ORDER BY j."createdAt", j."step" NULLS FIRST, j."id"
    FOR UPDATE OF j SKIP LOCKED
    LIMIT 1)
RETURNING "id", "goal", "params", "chainId", "makesRun", "makesLadder", "makesRelease"
"""

PIN = """UPDATE "Chain" SET "host" = %(host)s WHERE "id" = %(chain)s AND "host" IS NULL"""

LADDER = """UPDATE "Chain" SET "ladder" = %(ladder)s WHERE "id" = %(chain)s"""

HAND_RUN = """
WITH chain AS (UPDATE "Chain" SET "run" = %(run)s WHERE "id" = %(chain)s)
UPDATE "Job" SET "params" = array_append("params", 'RUN=' || %(run)s)
 WHERE "chainId" = %(chain)s AND "takesRun" AND "status" IN ('QUEUED', 'WAITING')
   AND NOT EXISTS (SELECT 1 FROM unnest("params") AS given WHERE given LIKE 'RUN=%%')
"""

# A worker deep in one long job is alive too, so each of the job's beats is also the worker's (KEHOACH 10.5).
BEAT = """
WITH "alive" AS (
  UPDATE "Worker" SET "beatAt" = now() WHERE "name" = (SELECT "host" FROM "Job" WHERE "id" = %(id)s)
)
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
INSERT INTO "Worker" ("name", "gpu", "commit", "goals", "chains", "models", "beatAt")
VALUES (%(name)s, %(gpu)s, %(commit)s, %(goals)s, %(chains)s, %(models)s, now())
ON CONFLICT ("name") DO UPDATE SET "gpu" = EXCLUDED."gpu", "commit" = EXCLUDED."commit", "goals" = EXCLUDED."goals",
       "chains" = EXCLUDED."chains", "models" = EXCLUDED."models", "beatAt" = EXCLUDED."beatAt"
"""


@dataclass(frozen=True)
class Claimed:
    id: str
    goal: str
    params: list[str]
    chain_id: str | None = None
    makes_run: bool = False
    makes_ladder: bool = False
    makes_release: bool = False


def claim(conn: psycopg.Connection, host: str, commit: str, gpu: bool, goals: list[str]) -> Claimed | None:
    """The oldest queued job this worker can run, now its own; a chain's first step pins the chain to this worker."""
    with conn.transaction():
        row = conn.execute(CLAIM, {"host": host, "commit": commit, "gpu": gpu, "goals": goals}).fetchone()
        if row is None:
            return None
        if row[3] is not None:
            conn.execute(PIN, {"host": host, "chain": row[3]})
            conn.execute("SELECT settle_chain(%s)", (row[3],))
    return Claimed(row[0], row[1], list(row[2] or []), row[3], bool(row[4]), bool(row[5]), bool(row[6]))


def beat(conn: psycopg.Connection, job_id: str, chunks: int, progress: float | None = None) -> str:
    """Show the job alive and return its status, CANCELLING when the web asked it to stop."""
    row = conn.execute(BEAT, {"id": job_id, "chunks": chunks, "progress": progress}).fetchone()
    return row[0] if row else "CANCELLED"


def finish(
    conn: psycopg.Connection,
    job: Claimed,
    status: str,
    exit_code: int | None,
    chunks: int,
    new_runs: list[str],
    reason: str | None = None,
    run: str | None = None,
    ladder: list[dict] | None = None,
) -> None:
    """Record how a job ended; a chain's step also hands its run or ladder on, or stops the steps after it."""
    with conn.transaction():
        conn.execute(
            FINISH,
            {
                "id": job.id,
                "status": status,
                "exit_code": exit_code,
                "reason": reason,
                "chunks": chunks,
                "new_runs": new_runs,
            },
        )
        if job.chain_id is None:
            return
        if run is not None:
            conn.execute(HAND_RUN, {"chain": job.chain_id, "run": run})
        if ladder is not None:
            conn.execute(LADDER, {"chain": job.chain_id, "ladder": Jsonb(ladder)})
        if status == "DONE":
            conn.execute("SELECT settle_chain(%s)", (job.chain_id,))
        else:
            conn.execute("SELECT stop_chain(%s, 'CHAIN_STOPPED')", (job.chain_id,))


def announce(
    conn: psycopg.Connection,
    name: str,
    gpu: bool,
    commit: str,
    goals: dict[str, Goal],
    chains: dict[str, Chain],
    models: dict[str, dict] | None = None,
) -> None:
    """Report this machine, its catalogue and deployed models; the api takes only what a live worker reported."""
    rows = {
        "goals": Jsonb([goal.as_row() for goal in goals.values()]),
        "chains": Jsonb([chain.as_row() for chain in chains.values()]),
        "models": Jsonb(models or {}),
    }
    conn.execute(ANNOUNCE, {"name": name, "gpu": gpu, "commit": commit, **rows})
