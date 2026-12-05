"""A detect package uploaded on the web, unpacked under interim/detect/<name>/ before detect-import (KEHOACH 10.9)."""

from __future__ import annotations

import hashlib
import io
import json
import stat
import zipfile
from pathlib import Path

import pytest
from minio.error import S3Error
from srworker import catalog
from srworker.config import REPO_ROOT
from srworker.packages import MARKER, PACKAGE_BUCKET, PACKAGE_PREFIX, PackageError, chosen, fetch
from srworker.unzip import UnzipError, extract

NAME = "vuon_yolo26n"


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
    """Objects by (bucket, key); every get is counted, so a test sees what was fetched."""

    def __init__(self, objects: dict[tuple[str, str], bytes]) -> None:
        self.objects = objects
        self.gets: list[tuple[str, str]] = []

    def get_object(self, bucket: str, key: str) -> Body:
        self.gets.append((bucket, key))
        if (bucket, key) not in self.objects:
            raise S3Error(None, "NoSuchKey", "missing", key, "", "", bucket, key)
        return Body(self.objects[(bucket, key)])


def zipped(members: dict[str, bytes], link: str | None = None) -> bytes:
    held = io.BytesIO()
    with zipfile.ZipFile(held, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in members.items():
            archive.writestr(name, data)
        if link:
            info = zipfile.ZipInfo(link)
            info.external_attr = (stat.S_IFLNK | 0o777) << 16
            archive.writestr(info, "/etc/passwd")
    return held.getvalue()


PACKAGE = {
    "model.pt": b"weights",
    "data/data.yaml": b"names:\n- person\n",
    "data/images/train/a.jpg": b"jpeg",
    "data/labels/train/a.txt": b"0 0.5 0.5 0.1 0.1\n",
    "data/images/val/b.jpg": b"jpeg",
    "data/labels/val/b.txt": b"0 0.5 0.5 0.1 0.1\n",
}


def uploaded(data: bytes, sha256: str | None = None) -> FakeMinio:
    key = f"{PACKAGE_PREFIX}/0b5e.zip"
    manifest = {
        "name": NAME,
        "key": key,
        "sha256": sha256 or hashlib.sha256(data).hexdigest(),
        "sizeBytes": len(data),
        "unpackedBytes": sum(len(one) for one in PACKAGE.values()),
        "classes": ["person"],
    }
    return FakeMinio(
        {(PACKAGE_BUCKET, key): data, (PACKAGE_BUCKET, f"{PACKAGE_PREFIX}/{NAME}.json"): json.dumps(manifest).encode()}
    )


def test_the_package_set_names_is_read_from_among_other_sets() -> None:
    assert chosen(["SRPIPE_CHIP=esp32s3", f"SET=size=512 package=detect/{NAME}"]) == NAME
    assert chosen(["SET=size=512"]) is None
    assert chosen([]) is None
    with pytest.raises(PackageError) as refused:
        chosen(["SET=package=detect/../etc"])
    assert refused.value.reason == "PARAMS_INVALID"


def test_an_uploaded_package_is_unpacked_once_and_kept(tmp_path: Path) -> None:
    data = zipped(PACKAGE)
    minio = uploaded(data)
    lines: list[str] = []
    folder = fetch(minio, [f"SET=package=detect/{NAME}"], tmp_path, lines.append)
    assert folder == tmp_path / "detect" / NAME
    assert (folder / "data" / "data.yaml").read_bytes() == PACKAGE["data/data.yaml"]
    assert json.loads((folder / MARKER).read_text())["sha256"] == hashlib.sha256(data).hexdigest()
    assert not list((tmp_path / "detect").glob(".*part"))
    fetched = len(minio.gets)
    assert fetch(minio, [f"SET=package=detect/{NAME}"], tmp_path, lines.append) == folder
    assert len(minio.gets) == fetched + 1, "only the manifest is read again"


def test_a_package_whose_bytes_differ_from_its_manifest_is_refused(tmp_path: Path) -> None:
    with pytest.raises(PackageError) as refused:
        fetch(uploaded(zipped(PACKAGE), sha256="0" * 64), [f"SET=package=detect/{NAME}"], tmp_path, print)
    assert refused.value.reason == "SHA256_MISMATCH"
    assert not (tmp_path / "detect" / NAME).exists()


def test_a_folder_placed_by_hand_is_read_and_never_overwritten(tmp_path: Path) -> None:
    hand = tmp_path / "detect" / "coco2017_yolo26n"
    hand.mkdir(parents=True)
    assert fetch(FakeMinio({}), ["SET=package=detect/coco2017_yolo26n"], tmp_path, print) == hand
    with pytest.raises(PackageError) as missing:
        fetch(FakeMinio({}), ["SET=package=detect/never_sent"], tmp_path, print)
    assert missing.value.reason == "PACKAGE_MISSING"
    (tmp_path / "detect" / NAME).mkdir()
    with pytest.raises(PackageError) as taken:
        fetch(uploaded(zipped(PACKAGE)), [f"SET=package=detect/{NAME}"], tmp_path, print)
    assert taken.value.reason == "PACKAGE_CONFLICT"


@pytest.mark.parametrize(
    ("members", "link", "cap"),
    [
        ({"../evil.txt": b"x"}, None, 1 << 20),
        ({"/etc/evil": b"x"}, None, 1 << 20),
        ({"ok.txt": b"x"}, "data/images/train/l.jpg", 1 << 20),
        ({"zeros.bin": bytes(4096)}, None, 1024),
    ],
)
def test_unzip_refuses_what_lands_outside_or_fills_the_disk(
    tmp_path: Path, members: dict[str, bytes], link: str | None, cap: int
) -> None:
    archive = tmp_path / "a.zip"
    archive.write_bytes(zipped(members, link))
    with pytest.raises(UnzipError) as refused:
        extract(archive, tmp_path / "out", cap)
    assert refused.value.reason == "ZIP_UNSAFE"
    assert not (tmp_path / "out").exists() and not (tmp_path / ".out.part").exists()
    assert not (tmp_path.parent / "evil.txt").exists()


def test_the_repo_catalogue_marks_detect_import_and_the_detect_chain_as_reading_a_package() -> None:
    goals = catalog.load(REPO_ROOT)
    assert goals["detect-import"].package == "detect"
    assert catalog.load_chains(REPO_ROOT, goals)["detect"].package == "detect"
