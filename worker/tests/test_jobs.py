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


def test_a_job_beat_keeps_the_worker_running_it_alive(conn, made) -> None:
    name = f"t10-worker-{uuid.uuid4().hex[:6]}"
    goal = f"t10-{uuid.uuid4().hex[:6]}"
    made(goal)
    try:
        jobs.announce(conn, name, True, "abc", {}, {}, {})
        conn.execute("""UPDATE "Worker" SET "beatAt" = now() - interval '1 hour' WHERE "name" = %s""", (name,))
        job = jobs.claim(conn, name, "abc", True, [goal])
        assert jobs.beat(conn, job.id, 1) == "RUNNING"
        fresh = """SELECT now() - "beatAt" < interval '1 minute' FROM "Worker" WHERE "name" = %s"""
        assert conn.execute(fresh, (name,)).fetchone()[0], "a beat in the middle of a job shows the worker alive"
    finally:
        conn.execute('DELETE FROM "Worker" WHERE "name" = %s', (name,))


def test_a_job_beats_then_finishes_and_a_cancel_shows_in_its_beat(conn, made) -> None:
    goal = f"t10-{uuid.uuid4().hex[:6]}"
    made(goal)
    job = jobs.claim(conn, "test-worker", "abc", False, [goal])
    assert jobs.beat(conn, job.id, 2, 0.5) == "RUNNING"
    conn.execute("""UPDATE "Job" SET "status" = 'CANCELLING' WHERE "id" = %s""", (job.id,))
    assert jobs.beat(conn, job.id, 3) == "CANCELLING"
    jobs.finish(conn, job, "CANCELLED", 130, 3, ["wake/runs/x"], "CANCELLED")
    row = conn.execute(
        'SELECT "status", "exitCode", "logChunks", "newRuns", "progress" FROM "Job" WHERE "id" = %s', (job.id,)
    ).fetchone()
    assert row == ("CANCELLED", 130, 3, ["wake/runs/x"], 0.5)


def test_a_worker_reports_its_catalogue(conn) -> None:
    name = f"test-{uuid.uuid4().hex[:6]}"
    goals = catalog.load(REPO_ROOT)
    chains = catalog.load_chains(REPO_ROOT, goals)
    try:
        jobs.announce(conn, name, True, "abc", goals, chains, catalog.load_models(REPO_ROOT))
        held = conn.execute(
            'SELECT "gpu", "goals", "chains", "models" FROM "Worker" WHERE "name" = %s', (name,)
        ).fetchone()
        assert held[0] is True and {row["goal"] for row in held[1]} == set(goals)
        assert {row["chain"] for row in held[2]} == set(chains)
        assert held[3]["wake"]["run"]
    finally:
        conn.execute('DELETE FROM "Worker" WHERE "name" = %s', (name,))


@pytest.fixture()
def chained(conn):
    ids: list[str] = []

    def chain(
        goals: list[str],
        gpu: bool = False,
        makes: int = -1,
        takes: tuple[int, ...] = (),
        ladder: int = -1,
        release: int = -1,
    ) -> list[str]:
        chain_id = str(uuid.uuid4())
        conn.execute(
            'INSERT INTO "Chain" ("id", "chain", "group", "gpu") VALUES (%s, %s, %s, %s)',
            (chain_id, "t10", "test", gpu),
        )
        ids.append(chain_id)
        steps = [str(uuid.uuid4()) for _ in goals]
        for at, (job_id, goal) in enumerate(zip(steps, goals, strict=True)):
            conn.execute(
                'INSERT INTO "Job" ("id", "goal", "group", "chainId", "step", "makesRun", "takesRun", "makesLadder",'
                ' "makesRelease") VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)',
                (job_id, goal, "test", chain_id, at, at == makes, at in takes, at == ladder, at == release),
            )
        return [chain_id, *steps]

    yield chain
    conn.execute('DELETE FROM "Chain" WHERE "id" = ANY(%s)', (ids,))


def chain_row(conn, chain_id: str) -> tuple:
    return conn.execute(
        'SELECT "status", "host", "run", "finishedAt" IS NOT NULL FROM "Chain" WHERE "id" = %s', (chain_id,)
    ).fetchone()


def step_rows(conn, chain_id: str) -> list[tuple]:
    return conn.execute(
        'SELECT "status", "reason", "params" FROM "Job" WHERE "chainId" = %s ORDER BY "step"', (chain_id,)
    ).fetchall()


def test_a_chain_runs_its_steps_in_order_on_the_machine_that_took_the_first(conn, chained) -> None:
    goals = [f"t10-{uuid.uuid4().hex[:6]}" for _ in range(2)]
    chain_id, first, second = chained(goals)
    taken = jobs.claim(conn, "w1", "abc", False, goals)
    assert taken.id == first and chain_row(conn, chain_id)[:2] == ("RUNNING", "w1")
    assert jobs.claim(conn, "w1", "abc", False, goals) is None, "the second step waits for the first"
    jobs.finish(conn, taken, "DONE", 0, 1, [])
    assert chain_row(conn, chain_id)[0] == "RUNNING"
    assert jobs.claim(conn, "w2", "abc", False, goals) is None, "another machine lacks the first step's files"
    last = jobs.claim(conn, "w1", "abc", False, goals)
    assert last.id == second
    jobs.finish(conn, last, "DONE", 0, 1, [])
    assert chain_row(conn, chain_id) == ("DONE", "w1", None, True)


def test_a_chain_waits_for_a_machine_with_all_its_goals_and_a_gpu(conn, chained) -> None:
    goals = [f"t10-{uuid.uuid4().hex[:6]}" for _ in range(2)]
    _, first, _ = chained(goals, gpu=True)
    assert jobs.claim(conn, "w1", "abc", True, goals[:1]) is None, "the machine cannot run the second step"
    assert jobs.claim(conn, "w1", "abc", False, goals) is None, "a later step needs a GPU"
    assert jobs.claim(conn, "w1", "abc", True, goals).id == first


def test_the_run_a_step_made_goes_to_the_steps_that_take_it(conn, chained) -> None:
    goals = [f"t10-{uuid.uuid4().hex[:6]}" for _ in range(3)]
    chain_id, *_ = chained(goals, makes=0, takes=(2,))
    taken = jobs.claim(conn, "w1", "abc", False, goals)
    assert taken.makes_run
    jobs.finish(conn, taken, "DONE", 0, 1, ["wake/runs/r1"], run="/repo/ml/artifacts/wake/runs/r1")
    assert chain_row(conn, chain_id)[2] == "/repo/ml/artifacts/wake/runs/r1"
    assert [row[2] for row in step_rows(conn, chain_id)[1:]] == [[], ["RUN=/repo/ml/artifacts/wake/runs/r1"]]


def test_the_ladder_a_step_read_is_kept_on_its_chain(conn, chained) -> None:
    goals = [f"t10-{uuid.uuid4().hex[:6]}" for _ in range(2)]
    chain_id, *_ = chained(goals, ladder=0)
    taken = jobs.claim(conn, "w1", "abc", False, goals)
    assert taken.makes_ladder
    rows = [{"row": "kl", "choosable": True, "figures": {"threshold_permille": 790}}]
    jobs.finish(conn, taken, "DONE", 0, 1, [], ladder=rows)
    assert conn.execute('SELECT "ladder" FROM "Chain" WHERE "id" = %s', (chain_id,)).fetchone()[0] == rows


def test_a_release_step_is_claimed_as_one_so_the_worker_sends_what_it_packs(conn, chained) -> None:
    goals = [f"t10-{uuid.uuid4().hex[:6]}" for _ in range(2)]
    chained(goals, release=1)
    first = jobs.claim(conn, "w1", "abc", False, goals)
    assert not first.makes_release, "negative control: the step before it"
    jobs.finish(conn, first, "DONE", 0, 1, [])
    assert jobs.claim(conn, "w1", "abc", False, goals).makes_release


def test_a_broken_step_stops_the_steps_after_it(conn, chained) -> None:
    goals = [f"t10-{uuid.uuid4().hex[:6]}" for _ in range(3)]
    chain_id, *_ = chained(goals)
    jobs.finish(conn, jobs.claim(conn, "w1", "abc", False, goals), "FAILED", 2, 1, [], "FAILED")
    assert [row[:2] for row in step_rows(conn, chain_id)] == [
        ("FAILED", "FAILED"),
        ("CANCELLED", "CHAIN_STOPPED"),
        ("CANCELLED", "CHAIN_STOPPED"),
    ]
    assert chain_row(conn, chain_id)[0] == "FAILED" and chain_row(conn, chain_id)[3]


@pytest.mark.skipif(not ROLE_URL, reason="needs the sr_worker role's password")
def test_the_worker_role_runs_a_chain_but_cannot_rename_it(chained) -> None:
    goals = [f"t10-{uuid.uuid4().hex[:6]}" for _ in range(2)]
    chain_id, *_ = chained(goals, makes=0, takes=(1,))
    with psycopg.connect(ROLE_URL, autocommit=True) as role:
        taken = jobs.claim(role, "w1", "abc", False, goals)
        jobs.finish(role, taken, "DONE", 0, 1, ["wake/runs/r1"], run="/repo/ml/artifacts/wake/runs/r1", ladder=[])
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            role.execute("""UPDATE "Chain" SET "chain" = 'other' WHERE "id" = %s""", (chain_id,))


@pytest.mark.skipif(not ROLE_URL, reason="needs the sr_worker role's password")
def test_the_worker_role_writes_only_a_job_outcome(made) -> None:
    job_id = made(f"t10-{uuid.uuid4().hex[:6]}")
    with psycopg.connect(ROLE_URL, autocommit=True) as role:
        role.execute("""UPDATE "Job" SET "progress" = 0.1 WHERE "id" = %s""", (job_id,))
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            role.execute("""UPDATE "Job" SET "goal" = 'flash' WHERE "id" = %s""", (job_id,))
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            role.execute('SELECT 1 FROM "User" LIMIT 1')
