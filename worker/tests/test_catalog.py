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


def repo_with(tmp_path: Path, goals: list[dict], chains: list[dict] | None = None) -> Path:
    tmp_path.mkdir(parents=True, exist_ok=True)
    (tmp_path / "Makefile").write_text(MAKEFILE)
    target = tmp_path / catalog.CATALOGUE
    target.parent.mkdir(parents=True)
    target.write_text(json.dumps({"version": 1, "goals": goals, "chains": chains or []}))
    return tmp_path


def test_the_repo_catalogue_loads_with_a_description_for_every_goal() -> None:
    goals = catalog.load(REPO_ROOT)
    assert "wake-train" in goals and goals["wake-train"].gpu
    assert all(goal.description for goal in goals.values())


def test_the_repo_chains_make_their_run_before_taking_it_and_wait_for_a_row_to_deploy() -> None:
    chains = catalog.load_chains(REPO_ROOT, catalog.load(REPO_ROOT))
    wake = chains["wake"]
    assert [step.run for step in wake.steps].index("makes") < [step.run for step in wake.steps].index("takes")
    assert all("ROW" in step.needs for step in wake.steps if step.goal.endswith("-deploy"))
    assert all(chain.description for chain in chains.values())


TWO = [
    {"goal": "test", "group": "check", "gpu": False, "params": []},
    {"goal": "wake-train", "group": "wake", "gpu": True, "params": ["RUN"]},
]


@pytest.mark.parametrize(
    ("steps", "complaint"),
    [
        ([{"goal": "ghost"}], "not a goal"),
        ([{"goal": "test", "run": "takes"}, {"goal": "wake-train", "run": "makes"}], "before any step makes"),
        ([{"goal": "wake-train", "run": "makes"}, {"goal": "test", "run": "makes"}], "second step"),
        ([{"goal": "test", "needs": ["ROW"]}], "beyond its parameters"),
    ],
)
def test_a_chain_that_breaks_its_rules_is_refused(tmp_path: Path, steps: list[dict], complaint: str) -> None:
    chain = {"chain": "wake", "group": "wake", "description": "Wake", "params": ["SET"], "steps": steps}
    repo = repo_with(tmp_path, TWO, [chain])
    with pytest.raises(catalog.CatalogueError, match=complaint):
        catalog.load_chains(repo, catalog.load(repo))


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
