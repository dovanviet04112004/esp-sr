"""Shared guard of the ml tests: no test reaches the real model lock or firmware/models."""

from __future__ import annotations

from pathlib import Path

import pytest

from srpipe.export import espdl_ops, pack_models, update_lock


@pytest.fixture(autouse=True)
def models_in_tmp(tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The lock and firmware/models of pack_models and update_lock, and the esp-dl list, moved into a temp folder for
    every test, so a refusal that stops refusing writes there (E11-T42); a test that sets its own paths overrides
    these. A deploy in a test leaves the list alone."""
    root = tmp_path_factory.mktemp("models_guard")
    for module in (pack_models, update_lock):
        monkeypatch.setattr(module, "LOCK", root / "models.lock.json")
        monkeypatch.setattr(module, "MODELS", root / "models")
    monkeypatch.setattr(pack_models, "SHARED_LOCK", root / "models.lock.json")
    monkeypatch.setattr(pack_models, "SHARED_MODELS", root / "models")
    monkeypatch.setattr(espdl_ops, "LIST", root / "espdl_ops.yml")
    monkeypatch.setattr(update_lock, "refresh_espdl_ops", lambda: None)
    return root
