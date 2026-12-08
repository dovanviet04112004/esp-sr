"""A web import: unpacked into raw/import/<name>/ before import-screen, its table sent after (KEHOACH 10.9)."""

from __future__ import annotations

import hashlib
import io
import json
import zipfile
from pathlib import Path

import pytest
from minio.error import S3Error
from srworker import catalog
from srworker.config import REPO_ROOT
from srworker.fetch import Hub
from srworker.imports import IMPORT_BUCKET, ImportCorpusError, name_of, publish
from srworker.imports import prepare as prepare_with

HUB = Hub("https://hub.invalid", None, 1.0)


NAME = "nha_toi"


class Body:
    def __init__(self, data: bytes) -> None:
        self.data = data

    def read(self) -> bytes:
        return self.data

    def stream(self, size: int):
        for at in range(0, len(self.data), size):
            yield self.data[at : at + size]

    def close(self) -> None:
        pass

    def release_conn(self) -> None:
        pass


class FakeMinio:
    """Objects by (bucket, key); puts land in the same table, so a test sees what was sent."""

    def __init__(self, objects: dict[tuple[str, str], bytes]) -> None:
        self.objects = objects

    def get_object(self, bucket: str, key: str) -> Body:
        if (bucket, key) not in self.objects:
            raise S3Error(None, "NoSuchKey", "missing", key, "", "", bucket, key)
        return Body(self.objects[(bucket, key)])

    def fput_object(self, bucket: str, key: str, path: str, content_type: str) -> None:
        self.objects[(bucket, key)] = Path(path).read_bytes()


def prepare(client: FakeMinio, params: list[str], raw: Path, write) -> Path | None:
    """prepare as an upload calls it, never reaching the Hub."""
    return prepare_with(client, params, raw, write, HUB, lambda: True, 60.0)


def zipped(members: dict[str, bytes]) -> bytes:
    held = io.BytesIO()
    with zipfile.ZipFile(held, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in members.items():
            archive.writestr(name, data)
    return held.getvalue()


CORPUS = {"metadata.tsv": b"file\ttext\tspeaker\na.wav\tbat den\ts1\n", "a.wav": b"RIFF"}


def uploaded(data: bytes, sha256: str | None = None) -> FakeMinio:
    manifest = {
        "key": f"{NAME}.zip",
        "sha256": sha256 or hashlib.sha256(data).hexdigest(),
        "sizeBytes": len(data),
        "unpackedBytes": sum(len(one) for one in CORPUS.values()),
    }
    return FakeMinio(
        {(IMPORT_BUCKET, f"{NAME}.zip"): data, (IMPORT_BUCKET, f"{NAME}.json"): json.dumps(manifest).encode()}
    )


def test_the_import_is_named_once_as_a_folder() -> None:
    assert name_of([f"IMPORT={NAME}", "KIND=SPEECH"]) == NAME
    for params in ([], ["IMPORT=../raw"], [f"IMPORT={NAME}", "IMPORT=other"]):
        with pytest.raises(ImportCorpusError) as refused:
            name_of(params)
        assert refused.value.reason == "PARAMS_INVALID"


def test_an_uploaded_corpus_is_unpacked_and_one_already_there_is_kept(tmp_path: Path) -> None:
    folder = prepare(uploaded(zipped(CORPUS)), [f"IMPORT={NAME}"], tmp_path, print)
    assert folder == tmp_path / "import" / NAME
    assert (folder / "metadata.tsv").read_bytes() == CORPUS["metadata.tsv"]
    assert not list((tmp_path / "import").glob(".*"))
    assert prepare(FakeMinio({}), [f"IMPORT={NAME}"], tmp_path, print) == folder, "a folder there is read as it is"


def test_a_corpus_with_neither_upload_nor_folder_or_with_other_bytes_is_refused(tmp_path: Path) -> None:
    with pytest.raises(ImportCorpusError) as missing:
        prepare(FakeMinio({}), [f"IMPORT={NAME}"], tmp_path, print)
    assert missing.value.reason == "IMPORT_MISSING"
    with pytest.raises(ImportCorpusError) as differs:
        prepare(uploaded(zipped(CORPUS), sha256="0" * 64), [f"IMPORT={NAME}"], tmp_path, print)
    assert differs.value.reason == "SHA256_MISMATCH"
    assert not (tmp_path / "import" / NAME).exists()


def test_the_screening_table_is_sent_where_the_api_reads_it(tmp_path: Path) -> None:
    minio = FakeMinio({})
    with pytest.raises(ImportCorpusError) as none:
        publish(minio, [f"IMPORT={NAME}"], tmp_path, print)
    assert none.value.reason == "IMPORT_REPORT_MISSING"
    table = tmp_path / "screen" / "import" / f"{NAME}.tsv"
    table.parent.mkdir(parents=True)
    table.write_text("item\tseconds\treason\nimport/nha_toi/a.wav\t1.2\t\n", encoding="utf-8")
    publish(minio, [f"IMPORT={NAME}"], tmp_path, print)
    assert minio.objects[(IMPORT_BUCKET, f"{NAME}/report.tsv")] == table.read_bytes()


def test_the_repo_catalogue_marks_import_screen_as_an_import() -> None:
    goals = catalog.load(REPO_ROOT)
    assert goals["import-screen"].imports and goals["import-screen"].params == ("IMPORT", "KIND")
