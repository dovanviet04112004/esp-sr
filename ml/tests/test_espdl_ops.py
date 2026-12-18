"""The esp-dl list of ADR-0056: made from the lock, held to it at packing, grown only with a new firmware."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from srpipe.core.config import default_chip
from srpipe.export import espdl_ops, pack_models

ON_DISK = (espdl_ops.ESPDL_SPEC / "spec" / "ops.yml").is_file()
needs_spec = pytest.mark.skipif(not ON_DISK, reason="esp-dl's spec arrives with a firmware build")


def lock_with(tmp_path: Path, sha: str) -> Path:
    lock = tmp_path / "models.lock.json"
    row = {"files": [{"file": "wake.espdl", "entry": "wake", "kind": "espdl", "sha256": sha}]}
    lock.write_text(json.dumps({"version": 1, "models": {"wake": row}}), encoding="utf-8")
    return lock


def test_the_s3_list_holds_every_net_of_its_lock(monkeypatch) -> None:
    monkeypatch.setattr(pack_models, "LOCK", pack_models.lock_path(default_chip()))
    monkeypatch.setattr(pack_models, "MODELS", pack_models.models_dir(default_chip()))
    monkeypatch.setattr(espdl_ops, "LIST", espdl_ops.req_path(default_chip()))
    assert espdl_ops.unlisted() == []


def test_a_net_the_list_lacks_stops_the_pack(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(pack_models, "LOCK", lock_with(tmp_path, "aa" * 32))
    monkeypatch.setattr(pack_models, "MODELS", tmp_path)
    listed = tmp_path / "espdl_ops.yml"
    listed.write_text("firmware: 0.1.0\nnets:\n  wake/wake.espdl: " + "bb" * 32 + "\n", encoding="utf-8")
    monkeypatch.setattr(espdl_ops, "LIST", listed)
    assert espdl_ops.unlisted() == ["wake/wake.espdl"]
    with pytest.raises(ValueError, match="make espdl-ops"):
        pack_models.locked()
    listed.write_text("firmware: 0.1.0\nnets:\n  wake/wake.espdl: " + "aa" * 32 + "\n", encoding="utf-8")
    assert espdl_ops.unlisted() == []


def grown(tmp_path: Path, monkeypatch, old_firmware: str, project: str) -> Path:
    listed = tmp_path / "espdl_ops.yml"
    listed.write_text(f"firmware: {old_firmware}\nops:\n  - Conv\nkernels:\n  - k1\n", encoding="utf-8")
    monkeypatch.setattr(espdl_ops, "LIST", listed)
    monkeypatch.setattr(espdl_ops, "project_version", lambda: project)
    new = {"kernel_abi": 1, "nets": {}, "ops": ["Conv", "Relu"], "kernels": ["k1", "k2"]}
    monkeypatch.setattr(espdl_ops, "made", lambda: new)
    return listed


def test_a_list_that_grows_waits_for_a_firmware_raised_past_its_own(tmp_path, monkeypatch) -> None:
    listed = grown(tmp_path, monkeypatch, "0.1.25", "0.1.25")
    with pytest.raises(ValueError, match="NEW_FIRMWARE=1"):
        espdl_ops.refresh()
    with pytest.raises(ValueError, match="Relu, k2"):
        espdl_ops.refresh(new_firmware=True)
    monkeypatch.setattr(espdl_ops, "project_version", lambda: "0.1.26")
    with pytest.raises(ValueError):
        espdl_ops.refresh()
    espdl_ops.refresh(new_firmware=True)
    assert "firmware: 0.1.26\n" in listed.read_text(encoding="utf-8")


def test_a_list_that_shrinks_keeps_its_firmware(tmp_path, monkeypatch) -> None:
    listed = grown(tmp_path, monkeypatch, "0.1.0", "0.1.25")
    monkeypatch.setattr(espdl_ops, "made", lambda: {"kernel_abi": 1, "nets": {}, "ops": ["Conv"], "kernels": []})
    espdl_ops.refresh()
    assert "firmware: 0.1.0\n" in listed.read_text(encoding="utf-8")


def test_a_models_image_never_asks_for_a_firmware_older_than_the_list(tmp_path, monkeypatch) -> None:
    listed = tmp_path / "espdl_ops.yml"
    monkeypatch.setattr(espdl_ops, "LIST", listed)
    listed.write_text("firmware: 0.1.0\n", encoding="utf-8")
    assert espdl_ops.floor("0.1.22") is None
    listed.write_text("firmware: 0.1.25\n", encoding="utf-8")
    assert "0.1.25" in espdl_ops.floor("0.1.24")
    assert espdl_ops.floor("0.1.25") is None and espdl_ops.floor("0.2.0") is None


@needs_spec
def test_kernels_follow_esp_dls_rules_on_each_chip() -> None:
    vad_enc0 = espdl_ops.Conv("w8a16", False, "hw", True, "relu", False, False)
    assert espdl_ops.kernels({vad_enc0}, "esp32s3") == {"dl_tie728_w8a16_unaligned_conv2d_hwcn_bias_relu"}
    pointwise = espdl_ops.Conv("s8", False, "11", True, "linear", True, True)
    assert all(k.startswith("dl_esp32p4_s8_") for k in espdl_ops.kernels({pointwise}, "esp32s31"))
    unknown = espdl_ops.Conv("s8", False, "11", True, "relu", True, None)
    with pytest.raises(ValueError, match="no kernel"):
        espdl_ops.kernels({unknown}, "esp32s3")


@needs_spec
def test_the_list_reads_back_as_esp_dl_reads_it(tmp_path) -> None:
    body = {"firmware": "0.1.0", "kernel_abi": 1, "nets": {"wake/wake.espdl": "aa"}, "ops": ["Conv"], "kernels": ["k"]}
    path = tmp_path / "list.yml"
    path.write_text(espdl_ops.written(body, default_chip()), encoding="utf-8")
    ops, kernels, abi = espdl_ops.finalize().union_reqs([path])
    assert (ops, kernels, abi) == ({"Conv"}, {"k"}, 1)
