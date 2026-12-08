"""A frozen dataset copied to raw/app as MinIO's bytes, named by sha256, with its .tsv (KEHOACH 10.9)."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest
from minio.error import S3Error
from srworker import catalog
from srworker.config import REPO_ROOT, raw_root
from srworker.materialize import FIELDS, MANIFEST_BUCKET, MaterializeError, apps_of, dataset_of, materialize

FOLDER = "wake_home_v2"


class Body:
    def __init__(self, data: bytes) -> None:
        self.data = data

    def read(self) -> bytes:
        return self.data

    def close(self) -> None:
        pass

    def release_conn(self) -> None:
        pass


class FakeMinio:
    """Objects by (bucket, key); every get is counted, so a test sees what was fetched."""

    def __init__(self, objects: dict[tuple[str, str], bytes]) -> None:
        self.objects = objects
        self.gets: list[tuple[str, str]] = []

    def get_object(self, bucket: str, key: str) -> Body:
        self.gets.append((bucket, key))
        if (bucket, key) not in self.objects:
            raise S3Error(None, "NoSuchKey", "missing", key, "", "", bucket, key)
        return Body(self.objects[(bucket, key)])


def item(speaker: str, data: bytes, role: str, text: str, words: list[dict]) -> dict:
    sha = hashlib.sha256(data).hexdigest()
    return {
        "file": f"{speaker}/{sha}.wav",
        "bucket": "samples",
        "key": f"{speaker}/s1/{sha[:8]}.wav",
        "sha256": sha,
        "bytes": len(data),
        "speaker": speaker,
        "source": "BROWSER",
        "role": role,
        "textSource": "PHRASE",
        "text": text,
        "words": words,
        "durationMs": 1500,
    }


def store(items: list[dict]) -> FakeMinio:
    objects = {(one["bucket"], one["key"]): bytes.fromhex("52494646") + one["sha256"].encode() for one in items}
    for one in items:
        data = objects[(one["bucket"], one["key"])]
        one["sha256"] = hashlib.sha256(data).hexdigest()
        one["bytes"] = len(data)
        one["file"] = f"{one['speaker']}/{one['sha256']}.wav"
    manifest = {"dataset": FOLDER, "items": items}
    objects[(MANIFEST_BUCKET, f"{FOLDER}/manifest.json")] = json.dumps(manifest).encode()
    return FakeMinio(objects)


def two_items() -> list[dict]:
    words = [{"startMs": 120, "endMs": 480, "word": "Vừng"}, {"startMs": 500, "endMs": 900, "word": "ơi\t"}]
    # An older manifest names no kind, wake word nor room; the board recording a sample is its room (KEHOACH 10.9).
    return [
        item("spk_002", b"b", "TEST", "Vừng  ơi", words)
        | {"kind": "WAKE", "wake": "vừng\tơi", "room": "sr-30eda01e4630"},
        item("spk_001", b"a", "TRAIN", "Bật\tđèn", []),
    ]


def copy(client: FakeMinio, raw: Path, lines: list[str] | None = None) -> Path | None:
    return materialize(client, FOLDER, raw, (lines if lines is not None else []).append, lambda: True, 60.0)


def test_a_dataset_lands_as_minios_bytes_named_by_sha256_with_a_tab_separated_row_each(tmp_path: Path) -> None:
    items = two_items()
    client = store(items)
    tsv = copy(client, tmp_path)
    assert tsv == tmp_path / "app" / f"{FOLDER}.tsv"
    for one in items:
        path = tmp_path / "app" / FOLDER / one["file"]
        assert hashlib.sha256(path.read_bytes()).hexdigest() == one["sha256"]
    lines = tsv.read_text(encoding="utf-8").splitlines()
    assert lines[0].split("\t") == list(FIELDS)
    rows = [dict(zip(FIELDS, line.split("\t"), strict=True)) for line in lines[1:]]
    assert [row["speaker"] for row in rows] == ["spk_001", "spk_002"], "rows sorted by file"
    assert rows[0]["text"] == "Bật đèn" and rows[0]["words"] == "[]"
    assert rows[1]["item"] == f"app/{FOLDER}/{items[0]['file']}" and rows[1]["seconds"] == "1.500"
    assert json.loads(rows[1]["words"]) == [[0.12, 0.48, "Vừng"], [0.5, 0.9, "ơi"]]
    assert [[row["kind"], row["wake"], row["room"]] for row in rows] == [
        ["", "", ""],
        ["WAKE", "vừng ơi", "sr-30eda01e4630"],
    ]


def test_a_second_build_fetches_nothing_already_there_and_writes_the_same_bytes(tmp_path: Path) -> None:
    client = store(two_items())
    first = copy(client, tmp_path).read_bytes()
    fetched = len(client.gets)
    lines: list[str] = []
    assert copy(client, tmp_path, lines).read_bytes() == first
    assert client.gets[fetched:] == [(MANIFEST_BUCKET, f"{FOLDER}/manifest.json")]
    assert "0 copied, 2 already there" in lines[-1]


def test_a_file_cut_short_on_disk_is_fetched_again(tmp_path: Path) -> None:
    items = two_items()
    client = store(items)
    copy(client, tmp_path)
    path = tmp_path / "app" / FOLDER / items[0]["file"]
    path.write_bytes(b"R")
    copy(client, tmp_path)
    assert hashlib.sha256(path.read_bytes()).hexdigest() == items[0]["sha256"]


def test_an_object_that_changed_or_went_fails_the_job_and_writes_no_tsv(tmp_path: Path) -> None:
    items = two_items()
    client = store(items)
    client.objects[(items[1]["bucket"], items[1]["key"])] = b"changed"
    with pytest.raises(MaterializeError) as changed:
        copy(client, tmp_path)
    assert changed.value.reason == "SHA256_MISMATCH"
    del client.objects[(items[1]["bucket"], items[1]["key"])]
    with pytest.raises(MaterializeError) as gone:
        copy(client, tmp_path)
    assert gone.value.reason == "OBJECT_MISSING"
    assert not (tmp_path / "app" / f"{FOLDER}.tsv").exists()


def test_a_dataset_without_a_manifest_fails_as_missing(tmp_path: Path) -> None:
    with pytest.raises(MaterializeError) as missing:
        copy(FakeMinio({}), tmp_path)
    assert missing.value.reason == "DATASET_MISSING"


def test_a_cancel_stops_the_copy_before_the_tsv(tmp_path: Path) -> None:
    client = store(two_items())
    assert materialize(client, FOLDER, tmp_path, [].append, lambda: False, 0.0) is None
    assert not (tmp_path / "app" / f"{FOLDER}.tsv").exists()


@pytest.mark.parametrize(
    "params",
    [[], ["DATASET=Wake_v1"], ["DATASET=wake"], ["DATASET=../x_v1"], ["DATASET=a_v1", "DATASET=b_v1"]],
)
def test_only_one_dataset_folder_name_is_taken(params: list[str]) -> None:
    with pytest.raises(MaterializeError) as refused:
        dataset_of(params)
    assert refused.value.reason == "PARAMS_INVALID"


def test_the_folder_comes_from_its_parameter() -> None:
    assert dataset_of(["X=1", f"DATASET={FOLDER}"]) == FOLDER


def test_raw_is_found_as_srpipe_finds_it(tmp_path: Path) -> None:
    (tmp_path / "ml" / "configs" / "common").mkdir(parents=True)
    (tmp_path / "ml" / "configs" / "common" / "paths.yaml").write_text('data_root: data\nraw: "{data_root}/raw"\n')
    assert raw_root(tmp_path, {}) == tmp_path / "ml" / "data" / "raw"
    (tmp_path / "ml" / ".env").write_text("# data\nSRPIPE_DATA_ROOT=/mnt/e/data\n")
    assert raw_root(tmp_path, {}) == Path("/mnt/e/data/raw")
    assert raw_root(tmp_path, {"SRPIPE_DATA_ROOT": "/srv/data"}) == Path("/srv/data/raw")


def test_the_repos_dataset_goal_takes_its_folder_and_is_marked() -> None:
    goals = catalog.load(REPO_ROOT)
    assert goals["app-split"].dataset and catalog.DATASET in goals["app-split"].params
    assert not goals["splits"].dataset


def test_a_chains_datasets_name_their_manifest_sha256_and_a_changed_manifest_is_refused(tmp_path: Path) -> None:
    sha, other = "a" * 64, "b" * 64
    assert apps_of([f"APP={FOLDER}:{sha},other_v1:{other}", "SPLIT_AS=vung1+abc123"]) == [
        (FOLDER, sha),
        ("other_v1", other),
    ]
    for bad in ["APP=", f"APP={FOLDER}", f"APP={FOLDER}:abc", f"APP=Bad_v1:{sha}"]:
        with pytest.raises(MaterializeError, match="APP="):
            apps_of([bad])
    client = store(two_items())
    snapshot = hashlib.sha256(client.objects[(MANIFEST_BUCKET, f"{FOLDER}/manifest.json")]).hexdigest()
    assert materialize(client, FOLDER, tmp_path / "same", [].append, lambda: True, 60.0, snapshot) is not None
    with pytest.raises(MaterializeError) as caught:
        materialize(client, FOLDER, tmp_path / "changed", [].append, lambda: True, 60.0, "0" * 64)
    assert caught.value.reason == "SHA256_MISMATCH", "a manifest other than the chain's snapshot is not trained on"
