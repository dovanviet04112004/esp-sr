"""The catalogue the worker runs from: every goal described in the Makefile, none that reaches a board."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from srworker import catalog
from srworker.config import REPO_ROOT

MAKEFILE = (
    "test: ## Host-side tests\n\ttrue\nfw-dev: ## Build the firmware\n\ttrue\nwake-train: ## Train wake\n\ttrue\n"
)


def repo_with(tmp_path: Path, goals: list[dict]) -> Path:
    tmp_path.mkdir(parents=True, exist_ok=True)
    (tmp_path / "Makefile").write_text(MAKEFILE)
    target = tmp_path / catalog.CATALOGUE
    target.parent.mkdir(parents=True)
    target.write_text(json.dumps({"version": 1, "goals": goals}))
    return tmp_path


def test_the_repo_catalogue_loads_with_a_description_for_every_goal() -> None:
    goals = catalog.load(REPO_ROOT)
    assert "wake-train" in goals and goals["wake-train"].gpu
    assert all(goal.description for goal in goals.values())


def test_a_goal_that_reaches_a_board_is_refused(tmp_path: Path) -> None:
    repo = repo_with(tmp_path, [{"goal": "fw-dev", "group": "check", "gpu": False, "params": []}])
    with pytest.raises(catalog.CatalogueError, match="board"):
        catalog.load(repo)


def test_a_goal_the_makefile_does_not_describe_is_refused(tmp_path: Path) -> None:
    repo = repo_with(tmp_path, [{"goal": "ghost", "group": "check", "gpu": False, "params": []}])
    with pytest.raises(catalog.CatalogueError, match="no ## comment"):
        catalog.load(repo)


def test_parameters_are_upper_case_names_with_a_value(tmp_path: Path) -> None:
    repo = repo_with(tmp_path, [{"goal": "wake-train", "group": "wake", "gpu": True, "params": ["RUN"]}])
    goal = catalog.load(repo)["wake-train"]
    assert catalog.argv(goal, ["RUN=20261204_x", "SET=train.epochs=5"]) == [
        "make",
        "wake-train",
        "RUN=20261204_x",
        "SET=train.epochs=5",
    ]
    for bad in (["run=x"], ["; rm -rf /"], ["RUN"]):
        with pytest.raises(catalog.ParamError):
            catalog.argv(goal, bad)
    loose = repo_with(tmp_path / "loose", [{"goal": "wake-train", "group": "wake", "gpu": True, "params": ["run"]}])
    with pytest.raises(catalog.CatalogueError, match="upper case"):
        catalog.load(loose)
