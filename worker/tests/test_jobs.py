"""The job table against the web profile's Postgres: claiming without doubles, GPU jobs, the worker role's columns."""

from __future__ import annotations

import os
import threading
import uuid

import psycopg
import pytest
from srworker import catalog, jobs
from srworker.config import REPO_ROOT

ADMIN_URL = os.environ.get("WORKER_TEST_DATABASE_URL")
ROLE_URL = os.environ.get("WORKER_TEST_ROLE_URL")
pytestmark = pytest.mark.skipif(not ADMIN_URL, reason="needs the web profile's Postgres (make worker-test)")


@pytest.fixture()
def conn():
    with psycopg.connect(ADMIN_URL, autocommit=True) as held:
        yield held


@pytest.fixture()
def made(conn):
    ids: list[str] = []

    def queue(goal: str, gpu: bool = False) -> str:
        job_id = str(uuid.uuid4())
        conn.execute(
            'INSERT INTO "Job" ("id", "goal", "group", "gpu") VALUES (%s, %s, %s, %s)', (job_id, goal, "test", gpu)
        )
        ids.append(job_id)
        return job_id

    yield queue
    conn.execute('DELETE FROM "Job" WHERE "id" = ANY(%s)', (ids,))


def test_two_workers_never_take_the_same_job(made) -> None:
    goal = f"t10-{uuid.uuid4().hex[:6]}"
    queued = {made(goal), made(goal)}
    taken: list[str] = []

    def take() -> None:
        with psycopg.connect(ADMIN_URL, autocommit=True) as own:
            got = jobs.claim(own, "test-worker", "abc", False, [goal])
            if got:
                taken.append(got.id)

    threads = [threading.Thread(target=take) for _ in range(2)]
    [thread.start() for thread in threads]
    [thread.join() for thread in threads]
    assert sorted(taken) == sorted(queued)


def test_a_worker_without_a_gpu_leaves_gpu_jobs_and_unknown_goals(conn, made) -> None:
    goal = f"t10-{uuid.uuid4().hex[:6]}"
    made(goal, gpu=True)
    made(f"{goal}-other")
    assert jobs.claim(conn, "cpu-worker", "abc", False, [goal]) is None
    assert jobs.claim(conn, "gpu-worker", "abc", True, [goal]) is not None


def test_a_job_beats_then_finishes_and_a_cancel_shows_in_its_beat(conn, made) -> None:
    goal = f"t10-{uuid.uuid4().hex[:6]}"
    made(goal)
    job = jobs.claim(conn, "test-worker", "abc", False, [goal])
    assert jobs.beat(conn, job.id, 2, 0.5) == "RUNNING"
    conn.execute("""UPDATE "Job" SET "status" = 'CANCELLING' WHERE "id" = %s""", (job.id,))
    assert jobs.beat(conn, job.id, 3) == "CANCELLING"
    jobs.finish(conn, job.id, "CANCELLED", 130, 3, ["wake/runs/x"], "CANCELLED")
    row = conn.execute(
        'SELECT "status", "exitCode", "logChunks", "newRuns", "progress" FROM "Job" WHERE "id" = %s', (job.id,)
    ).fetchone()
    assert row == ("CANCELLED", 130, 3, ["wake/runs/x"], 0.5)


def test_a_worker_reports_its_catalogue(conn) -> None:
    name = f"test-{uuid.uuid4().hex[:6]}"
    goals = catalog.load(REPO_ROOT)
    try:
        jobs.announce(conn, name, True, "abc", goals)
        held = conn.execute('SELECT "gpu", "goals" FROM "Worker" WHERE "name" = %s', (name,)).fetchone()
        assert held[0] is True and {row["goal"] for row in held[1]} == set(goals)
    finally:
        conn.execute('DELETE FROM "Worker" WHERE "name" = %s', (name,))


@pytest.mark.skipif(not ROLE_URL, reason="needs the sr_worker role's password")
def test_the_worker_role_writes_only_a_job_outcome(made) -> None:
    job_id = made(f"t10-{uuid.uuid4().hex[:6]}")
    with psycopg.connect(ROLE_URL, autocommit=True) as role:
        role.execute("""UPDATE "Job" SET "progress" = 0.1 WHERE "id" = %s""", (job_id,))
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            role.execute("""UPDATE "Job" SET "goal" = 'flash' WHERE "id" = %s""", (job_id,))
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            role.execute('SELECT 1 FROM "User" LIMIT 1')
