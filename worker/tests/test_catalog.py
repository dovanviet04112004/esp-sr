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
    (tmp_path / catalog.CHIPS).write_text("default: esp32s3\nchips:\n  esp32s3: {int8_dir: int8}\n")
    return tmp_path


def test_a_deployed_model_carries_what_the_meta_of_its_own_run_says(tmp_path: Path) -> None:
    lock = tmp_path / catalog.MODELS_LOCK
    lock.parent.mkdir(parents=True)
    lock.write_text(json.dumps({"models": {"detect": {"run": "r1", "size": 512}, "wake": {"run": "w1", "row": "kl"}}}))
    meta = tmp_path / catalog.MODEL_META.format(branch="detect")
    meta.parent.mkdir(parents=True)
    meta.write_text(
        json.dumps(
            {
                "run": "r1",
                "learnt_from": {"package": "detect/coco"},
                "names": ["a", "b", "c"],
                "val": {"images": 9, "int8": {"map50_95": 0.35}},
            }
        )
    )
    models = catalog.load_models(tmp_path)
    assert models["detect"] == {"run": "r1", "package": "coco", "classes": 3, "valImages": 9, "map50_95": 0.35}
    assert models["wake"] == {"run": "w1", "row": "kl"}, "a branch without a meta.json gets nothing more"
    meta.write_text(json.dumps({"run": "r0", "learnt_from": {"package": "detect/old"}, "names": ["a"]}))
    assert catalog.load_models(tmp_path)["detect"] == {"run": "r1"}, "a meta of another run says nothing about this one"


def test_the_repo_catalogue_loads_with_a_description_for_every_goal() -> None:
    goals = catalog.load(REPO_ROOT)
    assert "wake-train" in goals and goals["wake-train"].gpu
    assert all(goal.description for goal in goals.values())


def test_the_repo_chains_make_their_run_before_taking_it_and_wait_for_a_row_to_deploy() -> None:
    chains = catalog.load_chains(REPO_ROOT, catalog.load(REPO_ROOT))
    wake = chains["wake"]
    deployed = catalog.load_models(REPO_ROOT)[wake.model]
    assert wake.fixed == (f"ROW={deployed['row']}",), "the chain deploys the row the board runs"
    assert any(step.ladder for step in wake.steps)
    files = wake.data["files"]
    assert wake.chips["default"] in wake.chips["names"] and len(wake.chips["names"]) > 1
    assert [step.goal for step in wake.steps if step.deploys] == ["wake-deploy"], "S3 only: it writes firmware/"
    packs = {"wake": "models-pack", "command": "models-pack", "detect": "vision-pack"}
    assert set(chains) == set(packs)
    for chain in chains.values():
        goals = [step.goal for step in chain.steps]
        assert [step.goal for step in chain.steps if step.release] == [packs[chain.chain]], chain.chain
        assert goals.index(packs[chain.chain]) > max(at for at, step in enumerate(chain.steps) if step.deploys)
    detect = chains["detect"]
    assert detect.fixed == ("SPLIT=val",), "the mAP gate reads the int8 score on val"
    assert [step.goal for step in detect.steps if step.deploys] == ["detect-deploy"], "a run off the gate stops here"
    detect_goals = [step.goal for step in detect.steps]
    assert detect_goals.index("detect-eval") < detect_goals.index("detect-deploy")
    assert wake.data["split"].startswith("wake/") and sum(one["clips"] for one in files) > 0
    assert [step.run for step in wake.steps].index("makes") < [step.run for step in wake.steps].index("takes")
    assert all("ROW" in step.needs for step in wake.steps if step.goal.endswith("-deploy"))
    assert all(chain.description for chain in chains.values())


def test_a_chains_data_is_the_split_its_config_names_with_the_table_of_its_split_md(tmp_path: Path) -> None:
    (tmp_path / "wake.yaml").write_text("train:\n  split: s1\n")
    (tmp_path / "splits/s1").mkdir(parents=True)
    (tmp_path / "splits/s1/SPLIT.md").write_text(
        "| File | Mẩu | Giờ |\n|---|---|---|\n| `train_pos.txt` | 12 | 0.25 |\n"
    )
    held = {"config": "wake.yaml", "key": "train.split", "splits": "splits"}
    assert catalog.split_data(tmp_path, held) == {
        "split": "splits/s1",
        "files": [{"file": "train_pos.txt", "clips": 12, "hours": 0.25}],
    }
    with pytest.raises(catalog.CatalogueError, match="has no"):
        catalog.split_data(tmp_path, {**held, "key": "train.version"})
    (tmp_path / "wake.yaml").write_text('word: "vừng ơi"\ntrain:\n  split: s1\n')
    joined = catalog.split_data(tmp_path, {**held, "split_keys": ["simulate.split", "train.split"], "word": "word"})
    assert [joined["base"], joined["split_keys"], joined["word"]] == [
        "s1",
        ["simulate.split", "train.split"],
        "vừng ơi",
    ], "a chain that joins web datasets names its base split, the keys its steps read it from, and its wake word"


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
        ([{"goal": "test", "ladder": True}], "ladder of a run"),
        ([{"goal": "test", "release": True}, {"goal": "wake-train", "deploys": True}], "releases before"),
        ([{"goal": "test", "deploys": True, "release": True}], "releases before"),
    ],
)
def test_a_chain_that_breaks_its_rules_is_refused(tmp_path: Path, steps: list[dict], complaint: str) -> None:
    chain = {"chain": "wake", "group": "wake", "description": "Wake", "params": ["SET"], "steps": steps}
    repo = repo_with(tmp_path, TWO, [chain])
    with pytest.raises(catalog.CatalogueError, match=complaint):
        catalog.load_chains(repo, catalog.load(repo))


JOIN = {"goal": "wake-join", "group": "wake", "gpu": False, "params": ["APP", "SPLIT_AS", "SET"], "datasets": True}


def joining_repo(tmp_path: Path, goals: list[dict], steps: list[dict], data: dict) -> Path:
    chain = {"chain": "wake", "group": "wake", "description": "Wake", "params": ["SET"], "steps": steps, "data": data}
    repo = repo_with(tmp_path, goals, [chain])
    with (repo / "Makefile").open("a", encoding="utf-8") as f:
        f.write("wake-join: ## Join the flagged web datasets to the base split\n\ttrue\n")
    (repo / "wake.yaml").write_text("train:\n  split: s1\n")
    split = repo / "splits" / "s1"
    split.mkdir(parents=True, exist_ok=True)
    (split / "train_board.txt").write_text("a.wav\tspk\tsr-a\tboard\nb.wav\tspk\tsr-x\tpublic\n", encoding="utf-8")
    (split / "test_board.txt").write_text("c.wav\tspk2\tsr-b\tboard\n", encoding="utf-8")
    (split / "val_commands.txt").write_text("d.wav\t-\t-\tpublic\n", encoding="utf-8")
    return repo


def test_a_chain_joins_web_datasets_in_its_first_step_only_through_a_goal_that_copies_them(tmp_path: Path) -> None:
    data = {"config": "wake.yaml", "key": "train.split", "splits": "splits", "split_keys": ["train.split"]}
    first = [{"goal": "wake-join", "app": True}, {"goal": "wake-train", "run": "makes"}]
    repo = joining_repo(tmp_path / "ok", [*TWO, JOIN], first, data)
    chain = catalog.load_chains(repo, catalog.load(repo))["wake"]
    assert [step.app for step in chain.steps] == [True, False] and chain.data["split_keys"] == ["train.split"]
    assert chain.data["rooms"] == {"test": ["sr-b"], "learning": ["sr-a"]}, (
        "the boards the api checks a join's rooms on"
    )
    for at, (steps, held, complaint) in enumerate(
        [
            (list(reversed(first)), data, "must come first"),
            ([{"goal": "test", "app": True}], data, "must come first"),
            (first, {key: value for key, value in data.items() if key != "split_keys"}, "names no split_keys"),
        ]
    ):
        bad = joining_repo(tmp_path / str(at), [*TWO, JOIN], steps, held)
        with pytest.raises(catalog.CatalogueError, match=complaint):
            catalog.load_chains(bad, catalog.load(bad))
    loose = joining_repo(tmp_path / "loose", [*TWO, {**JOIN, "params": ["APP"]}], first, data)
    with pytest.raises(catalog.CatalogueError, match="takes no APP= and SPLIT_AS="):
        catalog.load(loose)


def test_a_chain_fixes_only_values_of_its_own_parameters(tmp_path: Path) -> None:
    chain = {
        "chain": "wake",
        "group": "wake",
        "description": "Wake",
        "params": ["ROW"],
        "steps": [{"goal": "wake-train"}],
    }
    repo = repo_with(tmp_path, TWO, [{**chain, "fixed": ["ROW=kl"]}])
    assert catalog.load_chains(repo, catalog.load(repo))["wake"].fixed == ("ROW=kl",)
    for fixed in (["SET=train.steps=5"], ["ROW="]):
        loose = repo_with(tmp_path / fixed[0][:3], TWO, [{**chain, "fixed": fixed}])
        with pytest.raises(catalog.CatalogueError, match="fixes a value"):
            catalog.load_chains(loose, catalog.load(loose))


def test_a_goal_that_reaches_a_board_is_refused(tmp_path: Path) -> None:
    repo = repo_with(tmp_path, [{"goal": "fw-dev", "group": "check", "gpu": False, "params": []}])
    with pytest.raises(catalog.CatalogueError, match="board"):
        catalog.load(repo)


@pytest.mark.parametrize("goal", ["release", "models-release", "release-token"])
def test_a_goal_that_sends_to_the_web_itself_is_refused(tmp_path: Path, goal: str) -> None:
    repo = repo_with(tmp_path, [{"goal": goal, "group": "release", "gpu": False, "params": []}])
    with pytest.raises(catalog.CatalogueError, match="web stack"):
        catalog.load(repo)
    assert "models-pack" in catalog.load(REPO_ROOT), "the pack the worker sends is a goal like any other"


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


def test_a_goal_that_copies_a_dataset_without_taking_its_folder_is_refused(tmp_path: Path) -> None:
    repo = repo_with(tmp_path, [{"goal": "test", "group": "check", "gpu": False, "params": [], "dataset": True}])
    with pytest.raises(catalog.CatalogueError, match="DATASET"):
        catalog.load(repo)
