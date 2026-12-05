"""PROGRESS and METRIC lines of a job's log: the share done, and the rows kept for its Số đo card (KEHOACH 10.9)."""

from __future__ import annotations

import json

from srworker.storage import METRICS_MAX, Measures, metric_row, metrics_key


class FakeMinio:
    def __init__(self) -> None:
        self.objects: dict[tuple[str, str], bytes] = {}

    def put_object(self, bucket: str, key: str, body, length: int, content_type: str) -> None:
        self.objects[(bucket, key)] = body.read()


def test_a_metric_line_is_a_row_and_any_other_shape_is_only_a_log_line() -> None:
    assert metric_row("METRIC step=500 loss=0.123457 lr=0.001") == {"step": 500, "loss": 0.123457, "lr": 0.001}
    for line in (
        "METRIC loss=0.1",
        "METRIC step=5",
        "METRIC step=5 Loss=1",
        "METRIC step=5 loss=nan",
        "METRIC step=x loss=1",
        "step 5 loss 1",
    ):
        assert metric_row(line) is None, line


def test_measures_follow_the_log_and_are_written_only_when_new() -> None:
    minio = FakeMinio()
    measures = Measures(minio, "logs", "j1")
    for line in ("epoch begins\n", "PROGRESS 250/1000\n", "METRIC step=250 loss=0.5\n", "PROGRESS 0/0\n"):
        measures.read(line)
    assert measures.progress == 0.25
    measures.flush()
    assert json.loads(minio.objects[("logs", metrics_key("j1"))]) == [{"step": 250, "loss": 0.5}]
    minio.objects.clear()
    measures.flush()
    assert not minio.objects, "nothing new, nothing written"
    measures.read("PROGRESS 2000/1000")
    assert measures.progress == 1.0


def test_past_the_cap_every_other_row_goes_and_the_last_stays() -> None:
    measures = Measures(FakeMinio(), "logs", "j2")
    for step in range(1, METRICS_MAX + 2):
        measures.read(f"METRIC step={step} loss={1 / step}")
    assert len(measures.rows) <= METRICS_MAX // 2 + 1
    assert measures.rows[0]["step"] == 1 and measures.rows[-1]["step"] == METRICS_MAX + 1
