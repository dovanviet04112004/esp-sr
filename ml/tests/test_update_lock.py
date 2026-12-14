"""update_lock: a branch's meta.json and lock row carry each deployed file's entry, kind and sha256, the grid, the run
and the train files of its split; a detect row carries its package, model and calibration list but no grid, and the
speech image leaves it out; another branch's row stays, a chip's first deploy starts its own lock, and a file outside
the branch's folder is refused."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest
import yaml

from srpipe.export import pack_models, update_lock
from srpipe.generated import grid, listen


def run_dir(root: Path) -> Path:
    run = root / "runs" / "20261002_abc_123"
    run.mkdir(parents=True)
    (run / "config.resolved.yaml").write_text(yaml.safe_dump({"split": {"version": "v2"}}), encoding="utf-8")
    (run / "split.lock").write_text("aa  test.txt\nbb  train_vivos.txt\ncc  val.txt\n", encoding="utf-8")
    return run


def test_a_branch_records_its_files_grid_run_and_sources(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    lock = tmp_path / "models.lock.json"
    lock.write_text(json.dumps({"version": 1, "models": {"wake": {"run": "older"}}}), encoding="utf-8")
    monkeypatch.setattr(update_lock, "LOCK", lock)
    monkeypatch.setattr(update_lock, "MODELS", tmp_path / "models")
    folder = tmp_path / "models" / "command"
    folder.mkdir(parents=True)
    (folder / "command_ctc.espdl").write_bytes(b"graph")
    files = [update_lock.Deployed(folder / "command_ctc.espdl", "command_ctc", "espdl")]
    meta, _ = update_lock.record("command", run_dir(tmp_path), files, {"backend": "ctc"})
    row = json.loads(lock.read_text(encoding="utf-8"))["models"]
    assert row["wake"] == {"run": "older"} and row["command"]["backend"] == "ctc"
    assert row["command"]["files"] == [
        {
            "file": "command_ctc.espdl",
            "entry": "command_ctc",
            "kind": "espdl",
            "sha256": hashlib.sha256(b"graph").hexdigest(),
        }
    ]
    assert row["command"]["grid_hash"] == f"0x{grid.GRID_HASH:08x}" and row["command"]["run"] == "20261002_abc_123"
    assert row["command"]["learnt_from"] == {"split": "v2", "train": [{"file": "train_vivos.txt", "sha256": "bb"}]}
    assert json.loads(meta.read_text(encoding="utf-8")) == {"branch": "command"} | row["command"]


def test_a_chips_first_deploy_starts_its_lock(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    lock = tmp_path / "models.lock.esp32s31.json"
    monkeypatch.setattr(update_lock, "LOCK", lock)
    monkeypatch.setattr(update_lock, "MODELS", tmp_path / "models_esp32s31")
    folder = tmp_path / "models_esp32s31" / "wake"
    folder.mkdir(parents=True)
    (folder / "wake.espdl").write_bytes(b"s31")
    update_lock.record("wake", run_dir(tmp_path), [update_lock.Deployed(folder / "wake.espdl", "wake", "espdl")], {})
    written = json.loads(lock.read_text(encoding="utf-8"))
    assert written["version"] == update_lock.LOCK_VERSION and list(written["models"]) == ["wake"]


def test_an_imported_run_records_the_pin_of_its_weights(tmp_path: Path) -> None:
    run = tmp_path / "runs" / "20261010_abc_123"
    run.mkdir(parents=True)
    pin = {"url": "https://example.org/b0.pt", "sha256": "ab" * 32}
    source = {"extractor": "redimnet2_b0", "pins": {"args": ["b0.pt", "redimnet2"], "files": {"b0.pt": pin}}}
    (run / "config.resolved.yaml").write_text(yaml.safe_dump({"source": source}), encoding="utf-8")
    (run / "split.lock").write_text("", encoding="utf-8")
    assert update_lock.learnt_from(run) == {"pretrained": "redimnet2_b0", "weights": {"file": "b0.pt"} | pin}


def test_a_detect_run_records_its_package_model_and_calibration_list_and_no_grid(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lock = tmp_path / "models.lock.json"
    lock.write_text(json.dumps({"version": 1, "models": {}}), encoding="utf-8")
    monkeypatch.setattr(update_lock, "LOCK", lock)
    monkeypatch.setattr(update_lock, "MODELS", tmp_path / "models")
    run = tmp_path / "runs" / "20261030_abc_123"
    run.mkdir(parents=True)
    (run / "config.resolved.yaml").write_text(yaml.safe_dump({"package": "detect/pkg"}), encoding="utf-8")
    (run / "split.lock").write_text("aa  test.txt\nbb  train.txt\ncc  val.txt\n", encoding="utf-8")
    (run / "model.onnx.json").write_text(json.dumps({"model_sha256": "dd"}), encoding="utf-8")
    folder = tmp_path / "models" / "detect"
    folder.mkdir(parents=True)
    (folder / "detect.espdl").write_bytes(b"graph")
    files = [update_lock.Deployed(folder / "detect.espdl", "detect", "espdl")]
    update_lock.record("detect", run, files, {"slot": "vision_0"}, grid_bound=False)
    row = json.loads(lock.read_text(encoding="utf-8"))["models"]["detect"]
    assert "grid_hash" not in row and row["slot"] == "vision_0"
    assert row["learnt_from"] == {
        "package": "detect/pkg",
        "model": {"file": "model.pt", "sha256": "dd"},
        "calibrated_on": [{"file": "train.txt", "sha256": "bb"}],
    }


def test_the_speech_image_leaves_out_a_row_of_another_slot(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    lock = tmp_path / "models.lock.json"
    monkeypatch.setattr(pack_models, "LOCK", lock)
    monkeypatch.setattr(pack_models, "MODELS", tmp_path / "models")
    (tmp_path / "models" / "command").mkdir(parents=True)
    (tmp_path / "models" / "command" / "c.espdl").write_bytes(b"ctc")
    ctc = {"file": "c.espdl", "entry": "command_ctc", "kind": "espdl", "sha256": hashlib.sha256(b"ctc").hexdigest()}
    detect = {"file": "detect.espdl", "entry": "detect", "kind": "espdl", "sha256": "00" * 32}
    rows = {"command": {"files": [ctc]}, "detect": {"slot": "vision_0", "files": [detect]}}
    lock.write_text(json.dumps({"version": 1, "models": rows}), encoding="utf-8")
    assert [e.name for e in pack_models.locked().entries] == ["command_ctc"]


def test_a_file_outside_the_branch_folder_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(update_lock, "MODELS", tmp_path / "models")
    (tmp_path / "stray.espdl").write_bytes(b"graph")
    with pytest.raises(ValueError, match="deploy into"):
        update_lock.record(
            "command", run_dir(tmp_path), [update_lock.Deployed(tmp_path / "stray.espdl", "x", "espdl")], {}
        )


def test_the_packer_takes_locked_files_and_refuses_a_changed_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lock = tmp_path / "models.lock.json"
    lock.write_text(json.dumps({"version": 1, "models": {}}), encoding="utf-8")
    for module in (update_lock, pack_models):
        monkeypatch.setattr(module, "LOCK", lock)
        monkeypatch.setattr(module, "MODELS", tmp_path / "models")
    folder = tmp_path / "models" / "command"
    folder.mkdir(parents=True)
    (folder / "command_ctc.espdl").write_bytes(b"graph")
    (folder / "command_ctc.norm.bin").write_bytes(b"\0" * 8)
    files = [
        update_lock.Deployed(folder / "command_ctc.espdl", "command_ctc", "espdl"),
        update_lock.Deployed(folder / "command_ctc.norm.bin", "command_ctc", "norm"),
    ]
    update_lock.record("command", run_dir(tmp_path), files, {"listen_hash": f"0x{listen.HASH:08x}"})
    got = pack_models.locked()
    assert [(e.name, e.kind, e.data) for e in got.entries] == [
        ("command_ctc", "espdl", b"graph"),
        ("command_ctc", "norm", b"\0" * 8),
    ]
    assert got.listen_hash == listen.HASH and got.thresholds == (0, 0, 0)
    (folder / "command_ctc.espdl").write_bytes(b"other")
    with pytest.raises(ValueError, match="differs from the sha256"):
        pack_models.locked()


def test_the_packer_refuses_rows_of_two_listen_contracts_and_takes_0_from_none(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lock = tmp_path / "models.lock.json"
    monkeypatch.setattr(pack_models, "LOCK", lock)
    rows = {"command": {"files": [], "listen_hash": "0x1"}, "wake": {"files": [], "listen_hash": "0x2"}}
    lock.write_text(json.dumps({"version": 1, "models": rows}), encoding="utf-8")
    with pytest.raises(ValueError, match=r"2 listen\.yaml"):
        pack_models.locked()
    lock.write_text(json.dumps({"version": 1, "models": {"wake": {"files": []}}}), encoding="utf-8")
    assert pack_models.locked() == pack_models.Locked([])


def test_a_run_that_learnt_board_sessions_names_each_with_its_manifest_sha256(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    run = run_dir(tmp_path)
    board = {"manifest": "device/board_x.csv", "train": ["s2", "s1"]}
    cfg = {"split": {"version": "v2"}, "eval": {"board": board}}
    (run / "config.resolved.yaml").write_text(yaml.safe_dump(cfg), encoding="utf-8")
    (tmp_path / "device").mkdir()
    (tmp_path / "device" / "board_x.csv").write_text("session,sha256\ns1,aa\ns2,bb\ns3,cc\n", encoding="utf-8")
    monkeypatch.setattr(update_lock, "data_paths", lambda: {"manifests": tmp_path})
    learnt = update_lock.learnt_from(run)
    assert learnt["board"] == [{"session": "s2", "sha256": "bb"}, {"session": "s1", "sha256": "aa"}]
    assert [f["file"] for f in learnt["train"]] == ["train_vivos.txt"]
    cfg["eval"]["board"]["train"] = ["s1", "s9"]
    (run / "config.resolved.yaml").write_text(yaml.safe_dump(cfg), encoding="utf-8")
    with pytest.raises(ValueError, match="s9: learnt by the run"):
        update_lock.learnt_from(run)
    del cfg["eval"]
    (run / "config.resolved.yaml").write_text(yaml.safe_dump(cfg), encoding="utf-8")
    assert "board" not in update_lock.learnt_from(run)


def test_a_run_whose_config_names_no_board_sessions_takes_those_its_deploy_gives(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    run = run_dir(tmp_path)
    (tmp_path / "device").mkdir()
    (tmp_path / "device" / "board_x.csv").write_text("session,sha256\ns1,aa\ns2,bb\n", encoding="utf-8")
    monkeypatch.setattr(update_lock, "data_paths", lambda: {"manifests": tmp_path})
    board = {"manifest": "device/board_x.csv", "train": ["s2"]}
    assert update_lock.learnt_from(run, board)["board"] == [{"session": "s2", "sha256": "bb"}]
    assert "board" not in update_lock.learnt_from(run, board | {"train": []})
