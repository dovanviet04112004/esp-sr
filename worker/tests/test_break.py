"""A web that does not answer: lines wait for MinIO, the job table is asked again; an old image says so."""

from __future__ import annotations

import hashlib
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import psycopg
import pytest
import urllib3
from minio.error import S3Error
from srworker import __main__ as loop
from srworker import catalog, config, jobs
from srworker.__main__ import Stop
from srworker.storage import LogSink, log_key

CFG = SimpleNamespace(log_bucket="logs")


class AwayMinio:
    """MinIO that fails as error says until it has been asked times times."""

    def __init__(self, times: int, error: Exception) -> None:
        self.objects: dict[str, bytes] = {}
        self.asked = 0
        self._times = times
        self._error = error

    def put_object(self, _bucket: str, key: str, body, _length: int, content_type: str) -> None:
        self.asked += 1
        if self.asked <= self._times:
            raise self._error
        self.objects[key] = body.read()


def no(status: int, code: str) -> S3Error:
    return S3Error(SimpleNamespace(status=status, data=b""), code, code, None, None, None)


def test_lines_wait_while_minio_is_away_and_arrive_whole_and_in_order() -> None:
    minio = AwayMinio(2, urllib3.exceptions.ProtocolError("gone"))
    sink = LogSink(CFG, "j1", minio, chunks=3)
    sink.write("one\n")
    assert not sink.flush() and sink.chunks == 3
    sink.write("two\n")
    sink.drain(0.0, lambda: True)
    assert minio.objects == {log_key("j1", 3): b"one\ntwo\n"} and sink.chunks == 4


def test_the_last_lines_wait_for_a_minio_that_starts_but_not_for_one_that_refuses() -> None:
    starting = AwayMinio(3, no(503, "XMinioServerNotInitialized"))
    sink = LogSink(CFG, "j2", starting)
    sink.write("one\n")
    sink.drain(0.0, lambda: True)
    assert starting.objects
    refusing = AwayMinio(1000, no(403, "AccessDenied"))
    sink = LogSink(CFG, "j3", refusing)
    sink.write("one\n")
    sink.drain(0.0, lambda: True)
    assert refusing.asked < 5 and not refusing.objects


def test_the_table_asks_again_until_told_not_to() -> None:
    tries = []
    table = jobs.Table("postgresql://nobody@127.0.0.1:1/none", 0.0, lambda: len(tries) < 3 and not tries.append(1))
    with pytest.raises(psycopg.OperationalError):
        table(jobs.beat, "j1", 0)
    assert len(tries) == 3


def test_asked_to_stop_a_worker_waits_for_the_web_only_with_a_job_in_hand() -> None:
    assert Stop().waiting()
    assert not Stop(after_job=True).waiting()
    assert Stop(after_job=True, job_in_hand=True).waiting()
    assert not Stop(after_job=True, now=True, job_in_hand=True).waiting()


def test_a_store_lost_while_a_job_fetches_its_data_fails_the_job_and_not_the_worker(
    tmp_path: Path, monkeypatch
) -> None:
    class Gone(AwayMinio):
        def get_object(self, *_: str) -> None:
            raise urllib3.exceptions.MaxRetryError(None, "/datasets", "no route to host")

    store, ended = Gone(0, RuntimeError()), []

    def table(act, *args):
        if act is jobs.finish:
            ended.append((args[1], args[5]))
        return "RUNNING"

    monkeypatch.setattr(loop, "client", lambda _cfg: store)
    monkeypatch.setattr("srworker.storage.client", lambda _cfg: store)
    cfg = SimpleNamespace(log_bucket="logs", repo_root=tmp_path, raw_root=tmp_path, beat_s=0.05, poll_s=0.0)
    goal = catalog.Goal("app-split", "data", False, ("DATASET",), "", dataset=True)
    job = jobs.Claimed("j4", goal.goal, ["DATASET=voices_v1"])
    loop.run_job(table, cfg, goal, job, "abc", Stop())
    assert ended == [("FAILED", "STORE_LOST")]
    assert b"no route to host" in b"".join(store.objects.values()), "the log says what broke"


def test_a_machine_going_down_with_its_web_still_lets_the_job_save(tmp_path: Path, monkeypatch) -> None:
    (tmp_path / "Makefile").write_text("learn:\n\t@trap 'echo 7 > state; exit 130' INT; sleep 30 & wait\n")
    store = AwayMinio(1000, urllib3.exceptions.ProtocolError("gone"))
    monkeypatch.setattr(loop, "client", lambda _cfg: store)
    monkeypatch.setattr("srworker.storage.client", lambda _cfg: store)
    cfg = SimpleNamespace(log_bucket="logs", repo_root=tmp_path, beat_s=0.05, poll_s=0.01, cancel_grace_s=1.0)
    stop = Stop(job_in_hand=True)
    table = jobs.Table("postgresql://nobody@127.0.0.1:1/none", 0.01, stop.waiting)
    threading.Timer(0.5, lambda: setattr(stop, "now", True)).start()
    began = time.monotonic()
    with pytest.raises(jobs.GONE):
        loop.run_job(
            table, cfg, catalog.Goal("learn", "test", False, (), ""), jobs.Claimed("j5", "learn", []), "abc", stop
        )
    assert (tmp_path / "state").read_text() == "7\n", "interrupted, not killed or left running"
    assert time.monotonic() - began < 10, "what the job left behind holds nobody up"


def test_an_image_built_from_other_locks_names_them(tmp_path: Path) -> None:
    for name in ("ml/uv.lock", "worker/uv.lock"):
        (tmp_path / name).parent.mkdir()
        (tmp_path / name).write_text(name)
    listing = tmp_path / "locks.sha256"
    listing.write_text(
        "".join(f"{hashlib.sha256(n.encode()).hexdigest()}  {n}\n" for n in ("ml/uv.lock", "worker/uv.lock"))
    )
    assert config.stale_locks(tmp_path, listing) == []
    (tmp_path / "ml" / "uv.lock").write_text("a library more")
    assert config.stale_locks(tmp_path, listing) == ["ml/uv.lock"]
