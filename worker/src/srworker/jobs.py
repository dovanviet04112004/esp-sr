"""The job table as a worker sees it: claim with SKIP LOCKED, beat, finish, and report itself (KEHOACH 10.2, 10.9)."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Concatenate, ParamSpec, TypeVar

import psycopg
from psycopg.types.json import Jsonb

from srworker.catalog import Chain, Goal

log = logging.getLogger("srworker")
P = ParamSpec("P")
T = TypeVar("T")

# How a database that does not answer shows.
GONE = (psycopg.OperationalError, psycopg.InterfaceError)
# A web that vanished without a word is noticed in half a minute, not after the system's two hours.
REACH = {
    "connect_timeout": 10,
    "keepalives_idle": 15,
    "keepalives_interval": 5,
    "keepalives_count": 3,
    "tcp_user_timeout": 30_000,
}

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
RETURNING "id", "goal", "params", "chainId", "makesRun", "makesLadder", "makesRelease", "logChunks", "resumeFrom"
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
UPDATE "Job" SET "beatAt" = now(), "logChunks" = %(chunks)s, "progress" = COALESCE(%(progress)s, "progress"),
       "resumeFrom" = COALESCE(%(saved)s, "resumeFrom")
 WHERE "id" = %(id)s
RETURNING "status"
"""

# A stopped job leaves the run it saved to go on from; one that failed by itself starts over (KEHOACH 10.9).
FINISH = """
UPDATE "Job" SET "status" = %(status)s, "exitCode" = %(exit_code)s, "reason" = %(reason)s, "logChunks" = %(chunks)s,
       "newRuns" = %(new_runs)s, "finishedAt" = now(), "beatAt" = now(),
       "resumeFrom" = CASE WHEN %(stopped)s THEN COALESCE(%(saved)s, "resumeFrom") END
 WHERE "id" = %(id)s
"""

# Only a job still running goes back: one the web asked to stop, or gave up on, has its end already.
HAND_BACK = """
UPDATE "Job" SET "status" = 'QUEUED', "host" = NULL, "startedAt" = NULL, "beatAt" = NULL, "progress" = NULL,
       "logChunks" = %(chunks)s, "resumeFrom" = COALESCE(%(saved)s, "resumeFrom")
 WHERE "id" = %(id)s AND "status" = 'RUNNING'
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
    chunks: int = 0
    resume_from: str | None = None


class Table:
    """The web's database over one connection, made again whenever it drops: a restart there or a break in the network
    ends no job (KEHOACH 10.13). waiting is asked between tries; once it says no, the failure goes to the caller."""

    def __init__(self, url: str, wait_s: float, waiting: Callable[[], bool]) -> None:
        self._url = url
        self._wait_s = wait_s
        self._waiting = waiting
        self._conn: psycopg.Connection | None = None

    def __call__(self, act: Callable[Concatenate[psycopg.Connection, P], T], *args: P.args, **kwargs: P.kwargs) -> T:
        """act on the connection, again from its start for as long as the database does not answer."""
        told = False
        while True:
            try:
                if self._conn is None or self._conn.closed:
                    self._conn = psycopg.connect(self._url, autocommit=True, **REACH)
                    if told:
                        log.info("the database answers again")
                return act(self._conn, *args, **kwargs)
            except GONE as error:
                self.close()
                if not self._waiting():
                    raise
                if not told:
                    log.warning("the database does not answer, trying again every %g s: %s", self._wait_s, error)
                    told = True
                time.sleep(self._wait_s)

    def close(self) -> None:
        if self._conn is not None:
            self._conn.close()
            self._conn = None


def claim(conn: psycopg.Connection, host: str, commit: str, gpu: bool, goals: list[str]) -> Claimed | None:
    """The oldest queued job this worker can run, now its own; a chain's first step pins the chain to this worker."""
    with conn.transaction():
        row = conn.execute(CLAIM, {"host": host, "commit": commit, "gpu": gpu, "goals": goals}).fetchone()
        if row is None:
            return None
        if row[3] is not None:
            conn.execute(PIN, {"host": host, "chain": row[3]})
            conn.execute("SELECT settle_chain(%s)", (row[3],))
    makes = [bool(one) for one in row[4:7]]
    return Claimed(row[0], row[1], list(row[2] or []), row[3], *makes, chunks=int(row[7]), resume_from=row[8])


def beat(
    conn: psycopg.Connection, job_id: str, chunks: int, progress: float | None = None, saved: str | None = None
) -> str:
    """Show the job alive, with the run it has saved so far; its status, CANCELLING when the web asked it to stop."""
    row = conn.execute(BEAT, {"id": job_id, "chunks": chunks, "progress": progress, "saved": saved}).fetchone()
    return row[0] if row else "CANCELLED"


def hand_back(conn: psycopg.Connection, job: Claimed, chunks: int, saved: str | None = None) -> bool:
    """Put a job this worker was made to stop back in the queue, its log so far kept for the next one to write on and
    the run it saved to go on from; False when the web had already ended it."""
    return conn.execute(HAND_BACK, {"id": job.id, "chunks": chunks, "saved": saved}).rowcount == 1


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
    saved: str | None = None,
) -> None:
    """Record how a job ended, with the run it saved when it was stopped; a chain's step also hands its run or ladder
    on, or stops the steps after it."""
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
                "stopped": status == "CANCELLED",
                "saved": saved,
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
