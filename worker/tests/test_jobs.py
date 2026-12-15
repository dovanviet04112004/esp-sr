"""The job table against the web profile's Postgres: claiming without doubles, GPU jobs, the worker role's columns."""

from __future__ import annotations

import io
import json
import os
import threading
import time
import uuid
from pathlib import Path
from types import SimpleNamespace

import psycopg
import pytest
from minio.error import S3Error
from srworker import __main__ as loop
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


def test_a_job_given_back_is_taken_again_and_writes_its_log_on(conn, made) -> None:
    goal = f"t10-{uuid.uuid4().hex[:6]}"
    job_id = made(goal)
    job = jobs.claim(conn, "first-worker", "abc", False, [goal])
    jobs.beat(conn, job.id, 4, 0.3)
    assert jobs.hand_back(conn, job, 5)
    row = conn.execute('SELECT "status", "host", "startedAt" FROM "Job" WHERE "id" = %s', (job_id,)).fetchone()
    assert row == ("QUEUED", None, None)
    again = jobs.claim(conn, "second-worker", "abc", False, [goal])
    assert again.id == job_id and again.chunks == 5


def test_a_job_the_web_asked_to_stop_is_not_given_back(conn, made) -> None:
    goal = f"t10-{uuid.uuid4().hex[:6]}"
    made(goal)
    job = jobs.claim(conn, "test-worker", "abc", False, [goal])
    conn.execute("""UPDATE "Job" SET "status" = 'CANCELLING' WHERE "id" = %s""", (job.id,))
    assert not jobs.hand_back(conn, job, 1)
    assert jobs.claim(conn, "test-worker", "abc", False, [goal]) is None


def test_the_table_goes_on_after_its_connection_is_cut(conn) -> None:
    table = jobs.Table(ADMIN_URL, 0.05, lambda: True)
    pid = "SELECT pg_backend_pid()"
    first = table(lambda held: held.execute(pid).fetchone()[0])
    conn.execute("SELECT pg_terminate_backend(%s)", (first,))
    second = table(lambda held: held.execute(pid).fetchone()[0])
    table.close()
    assert second != first


class Store:
    """MinIO as a job's log and measures see it."""

    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}

    def put_object(self, _bucket: str, key: str, body, _length: int, content_type: str) -> None:
        self.objects[key] = body.read()

    def get_object(self, _bucket: str, key: str):
        if key not in self.objects:
            raise S3Error(SimpleNamespace(status=404), "NoSuchKey", "not there", key, "", "")
        held = io.BytesIO(self.objects[key])
        return SimpleNamespace(read=held.read, close=held.close, release_conn=lambda: None)


SLOW = """import pathlib, signal, sys, time
done = pathlib.Path("part"); held = int(done.read_text()) if done.exists() else 0
def stop(*_): done.write_text(str(held)); print("saved at", held, flush=True); sys.exit(130)
signal.signal(signal.SIGINT, stop)
while held < 20: held += 1; print("part", held, flush=True); time.sleep(0.1)
print("whole", flush=True)
"""


TRAIN = """import pathlib, signal, sys, time
run = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path(f"ml/artifacts/t/runs/{time.time_ns()}")
state = run / "checkpoints" / "last.pt"; step = int(state.read_text()) if state.exists() else 0
asked = []; signal.signal(signal.SIGINT, lambda *_: asked.append(1)); run.mkdir(parents=True, exist_ok=True)
while step < 20 and not asked:
    step += 1
    print("step", step)
    print(f"METRIC step={step} loss=0.5", flush=True)
    time.sleep(0.1)
if asked: state.parent.mkdir(parents=True, exist_ok=True); state.write_text(str(step)); sys.exit(130)
(run / "model.pt").write_text("learnt")
"""


@pytest.fixture()
def loop_on(tmp_path, monkeypatch):
    """Runs the worker's loop on a Makefile of one goal, against the test database and a MinIO in memory."""
    store = Store()
    monkeypatch.setattr(loop, "client", lambda _cfg: store)
    monkeypatch.setattr("srworker.storage.client", lambda _cfg: store)
    cfg = SimpleNamespace(
        name="t10-loop", gpu=False, repo_root=tmp_path, log_bucket="logs", poll_s=0.05, beat_s=0.05, cancel_grace_s=10.0
    )

    def take(goal: catalog.Goal, stop_after_s: float | None = None) -> None:
        stop = loop.Stop()
        if stop_after_s is not None:
            threading.Thread(target=lambda: (time.sleep(stop_after_s), setattr(stop, "now", True))).start()
        assert loop.take_one(jobs.Table(ADMIN_URL, 0.05, stop.waiting), cfg, {goal.goal: goal}, "abc", stop)

    take.log = lambda job: b"".join(
        v for k, v in sorted(store.objects.items()) if k.startswith(f"jobs/{job}/log-")
    ).decode()
    take.measures = lambda job: json.loads(store.objects[f"jobs/{job}/metrics.json"])
    return take


def test_a_worker_told_to_stop_gives_the_job_back_and_the_next_one_ends_it(conn, made, tmp_path, loop_on) -> None:
    goal = catalog.Goal(f"t10-{uuid.uuid4().hex[:6]}", "test", False, (), "")
    job_id = made(goal.goal)
    (tmp_path / "Makefile").write_text(f"{goal.goal}:\n\t@python3 slow.py\n")
    (tmp_path / "slow.py").write_text(SLOW)
    status = 'SELECT "status", "exitCode" FROM "Job" WHERE "id" = %s'

    loop_on(goal, stop_after_s=0.8)
    assert conn.execute(status, (job_id,)).fetchone() == ("QUEUED", None)
    assert int((tmp_path / "part").read_text()) < 20, "stopped before its end, with what it had saved"
    loop_on(goal)
    assert conn.execute(status, (job_id,)).fetchone() == ("DONE", 0)
    log = loop_on.log(job_id)
    assert log.index("saved at") < log.index("goes back to the queue") < log.index("whole"), "one log, in order"
    assert log.count("part 1\n") == 1, "the second run went on from what the first saved"


STATE = "checkpoints/last.pt"
RESUMED = 'SELECT "status", "params", "resumeFrom" FROM "Job" WHERE "id" = %s'


@pytest.fixture()
def training(conn, made, tmp_path):
    """A goal that learns in steps and saves them when stopped, resuming or not, and its queued job."""

    def queue(resumes: str = STATE) -> tuple[catalog.Goal, str]:
        goal = catalog.Goal(f"t10-{uuid.uuid4().hex[:6]}", "test", False, ("RESUME",), "", resumes=resumes)
        job_id = made(goal.goal)
        conn.execute('UPDATE "Job" SET "makesRun" = true WHERE "id" = %s', (job_id,))
        (tmp_path / "Makefile").write_text(f"{goal.goal}:\n\t@python3 train.py $(RESUME)\n")
        (tmp_path / "train.py").write_text(TRAIN)
        return goal, job_id

    return queue


def runs_of(repo: Path) -> list[Path]:
    return sorted((repo / "ml" / "artifacts" / "t" / "runs").iterdir())


@pytest.mark.parametrize("resumes", [STATE, ""])
def test_a_training_given_back_goes_on_with_its_own_run_where_its_goal_can(
    conn, training, tmp_path, loop_on, resumes
) -> None:
    goal, job_id = training(resumes)
    loop_on(goal, stop_after_s=0.8)
    saved = str(runs_of(tmp_path)[0])
    assert conn.execute(RESUMED, (job_id,)).fetchone() == ("QUEUED", [], saved if resumes else None)
    loop_on(goal)
    runs = runs_of(tmp_path)
    assert conn.execute(RESUMED, (job_id,)).fetchone() == ("DONE", [], None), "what ended has nothing to go on from"
    if resumes:
        assert len(runs) == 1 and (runs[0] / "model.pt").exists()
        assert loop_on.log(job_id).count("step 1\n") == 1, "no step learnt twice"
        assert [row["step"] for row in loop_on.measures(job_id)] == list(range(1, 21)), "one chart across the stop"
    else:
        assert len(runs) == 2, "a goal that cannot go on learns a run of its own again"


def test_a_cancelled_training_leaves_its_run_to_go_on_from_and_a_failed_one_does_not(
    conn, training, made, tmp_path, loop_on
) -> None:
    goal, job_id = training()

    def ask_to_stop() -> None:
        with psycopg.connect(ADMIN_URL, autocommit=True) as web:
            web.execute("""UPDATE "Job" SET "status" = 'CANCELLING' WHERE "id" = %s""", (job_id,))

    threading.Timer(0.8, ask_to_stop).start()
    loop_on(goal)
    saved = str(runs_of(tmp_path)[0])
    assert conn.execute(RESUMED, (job_id,)).fetchone() == ("CANCELLED", [], saved)

    again = made(goal.goal)
    conn.execute('UPDATE "Job" SET "resumeFrom" = %s WHERE "id" = %s', (saved, again))
    (tmp_path / "Makefile").write_text(f"{goal.goal}:\n\t@test -n '$(RESUME)' && exit 3\n")
    loop_on(goal)
    assert conn.execute(RESUMED, (again,)).fetchone() == ("FAILED", [], None), "it fails the same from the same state"

    (tmp_path / "Makefile").write_text(f"{goal.goal}:\n\t@python3 train.py $(RESUME)\n")
    gone = made(goal.goal)
    conn.execute('UPDATE "Job" SET "resumeFrom" = %s WHERE "id" = %s', (str(tmp_path / "gone"), gone))
    loop_on(goal)
    assert conn.execute(RESUMED, (gone,)).fetchone()[0] == "DONE"
    assert "starting from the beginning" in loop_on.log(gone) and len(runs_of(tmp_path)) == 2


def test_a_training_whose_machine_dies_keeps_the_run_it_saved(conn, training) -> None:
    goal, job_id = training()
    job = jobs.claim(conn, "t10-loop", "abc", False, [goal.goal])
    assert job is not None and job.resume_from is None
    assert jobs.beat(conn, job_id, 1, 0.1) == "RUNNING"
    assert jobs.beat(conn, job_id, 2, 0.5, "/runs/a") == "RUNNING"
    assert jobs.beat(conn, job_id, 3, 0.6) == "RUNNING"
    assert conn.execute(RESUMED, (job_id,)).fetchone()[2] == "/runs/a", "in the row while it runs: no last word needed"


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
def test_the_worker_role_can_give_a_job_back(made) -> None:
    goal = f"t10-{uuid.uuid4().hex[:6]}"
    made(goal)
    with psycopg.connect(ROLE_URL, autocommit=True) as role:
        job = jobs.claim(role, "role-worker", "abc", False, [goal])
        assert jobs.beat(role, job.id, 1, 0.5, "/runs/a") == "RUNNING"
        assert jobs.hand_back(role, job, 2, "/runs/b")
        assert jobs.claim(role, "role-worker", "abc", False, [goal]).chunks == 2


@pytest.mark.skipif(not ROLE_URL, reason="needs the sr_worker role's password")
def test_the_worker_role_writes_only_a_job_outcome(made) -> None:
    job_id = made(f"t10-{uuid.uuid4().hex[:6]}")
    with psycopg.connect(ROLE_URL, autocommit=True) as role:
        role.execute("""UPDATE "Job" SET "progress" = 0.1 WHERE "id" = %s""", (job_id,))
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            role.execute("""UPDATE "Job" SET "goal" = 'flash' WHERE "id" = %s""", (job_id,))
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            role.execute('SELECT 1 FROM "User" LIMIT 1')
