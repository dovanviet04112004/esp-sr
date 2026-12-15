"""The make goals and chains a worker may run: its commit's catalogue, goals described by ## (KEHOACH 4.4.2)."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path

import yaml

CATALOGUE = Path("ml/configs/common/server_goals.json")
MODELS_LOCK = Path("contracts/models.lock.json")
MODEL_META = "firmware/models/{branch}/meta.json"
CHIPS = Path("ml/configs/common/chip.yaml")
# What a training card shows of the model the repo deploys: its run, its int8 row and its word if any.
LOCK_SHOWN = ("run", "row", "word")
DESCRIBED = re.compile(r"^([a-z][a-z0-9-]*):[^#\n]*##[ \t]*(.+)$", re.M)
NAME = re.compile(r"^[A-Z][A-Z0-9_]*$")
CHAIN_NAME = re.compile(r"^[a-z][a-z0-9-]{0,63}$")
MAKES, TAKES = "makes", "takes"
# The parameter naming the dataset a goal marked "dataset" reads; the worker copies it ahead of make (KEHOACH 10.9).
DATASET = "DATASET"
# The parameter by which a goal that "resumes" goes on with a run it stopped part way.
RESUME = "RESUME"
# What a goal marked "datasets" takes: the datasets a chain snapshot, copied ahead of make, and the split it derives.
APP, SPLIT_AS = "APP", "SPLIT_AS"
# The roles that feed learning and the origin of board rows, as srpipe.core.splits' room rule reads a split.
LEARNING_ROLES = ("train", "val", "calib")
BOARD_ORIGIN = "board"
# What a goal marked "package" reads: a detect package, fetched ahead of make when SET= names an uploaded one.
PACKAGE_KINDS = ("detect",)
# What a goal marked "import" takes: the corpus imported on the web and its kind (KEHOACH 10.9).
IMPORT_PARAMS = ("IMPORT", "KIND")
# A row of the table srpipe's split builders write into SPLIT.md: | `file` | clips | hours | ...
SPLIT_ROW = re.compile(r"^\| `([^`]+)` \| (\d+) \| ([\d.]+) \|", re.M)
FIXED = re.compile(r"^[A-Z][A-Z0-9_]*=[^\n]{1,200}$")
# Goals that reach a board, flash, the web stack or the broker never run as jobs; a release step sends through the
# worker itself, never through make (KEHOACH 4.4.2, 10.9).
BARRED = re.compile(
    r"^(fw-|board-|flash|monitor|wifi|models-flash|storage-flash|nvs-|product|capture-|calib-|bench-board|vision-flash|"
    r"web-|broker-|backend-test|host-live|ota|speakers|speaker-enrol|speaker-name|speaker-forget|session|stream-record|"
    r"commands|settings|detect$|journal|vision-live|worker|release|models-release)"
)


class CatalogueError(ValueError):
    """The catalogue names a goal it may not, one the Makefile does not describe, or a chain that breaks its rules."""


class ParamError(ValueError):
    """A job parameter is not NAME=value with an upper-case name."""


@dataclass(frozen=True)
class Goal:
    goal: str
    group: str
    gpu: bool
    params: tuple[str, ...]
    description: str
    dataset: bool = False
    package: str = ""
    imports: bool = False
    datasets: bool = False
    resumes: str = ""  # the state a stopped run leaves, from its folder

    def as_row(self) -> dict:
        return {
            "goal": self.goal,
            "group": self.group,
            "gpu": self.gpu,
            "params": list(self.params),
            "description": self.description,
            "dataset": self.dataset,
            "package": self.package,
            "import": self.imports,
            "datasets": self.datasets,
        }


def load(repo: Path) -> dict[str, Goal]:
    """Every goal of the catalogue at repo, by name; anything malformed stops the worker before it takes a job."""
    held = json.loads((repo / CATALOGUE).read_text(encoding="utf-8"))
    described = dict(DESCRIBED.findall((repo / "Makefile").read_text(encoding="utf-8")))
    goals: dict[str, Goal] = {}
    for row in held["goals"]:
        name = row["goal"]
        if BARRED.match(name):
            raise CatalogueError(f"{name} reaches a board or the web stack and cannot be a job")
        if name not in described:
            raise CatalogueError(f"{name} has no ## comment in the Makefile")
        if name in goals:
            raise CatalogueError(f"{name} is listed twice")
        loose = [param for param in row["params"] if not NAME.match(param)]
        if loose:
            raise CatalogueError(f"{name} suggests parameters that are not upper case: {loose}")
        dataset = bool(row.get("dataset", False))
        if dataset and DATASET not in row["params"]:
            raise CatalogueError(f"{name} copies a dataset but takes no {DATASET}=")
        package = str(row.get("package", ""))
        if package and package not in PACKAGE_KINDS:
            raise CatalogueError(f"{name} reads a package of kind {package}, none of {PACKAGE_KINDS}")
        datasets = bool(row.get("datasets", False))
        if datasets and not {APP, SPLIT_AS} <= set(row["params"]):
            raise CatalogueError(f"{name} copies the datasets of a chain but takes no {APP}= and {SPLIT_AS}=")
        imports = bool(row.get("import", False))
        if imports and not set(IMPORT_PARAMS) <= set(row["params"]):
            raise CatalogueError(f"{name} screens an import but does not take {list(IMPORT_PARAMS)}")
        resumes = str(row.get("resumes", ""))
        if resumes and RESUME not in row["params"]:
            raise CatalogueError(f"{name} goes on with a saved run but takes no {RESUME}=")
        goals[name] = Goal(
            name,
            row["group"],
            bool(row["gpu"]),
            tuple(row["params"]),
            described[name].strip(),
            dataset,
            package,
            imports,
            datasets,
            resumes,
        )
    return goals


@dataclass(frozen=True)
class Step:
    goal: str
    run: str | None
    needs: tuple[str, ...]
    ladder: bool = False
    deploys: bool = False
    release: bool = False
    app: bool = False

    def as_row(self) -> dict:
        return {
            "goal": self.goal,
            "run": self.run,
            "needs": list(self.needs),
            "ladder": self.ladder,
            "deploys": self.deploys,
            "release": self.release,
            "app": self.app,
        }


@dataclass(frozen=True)
class Chain:
    chain: str
    group: str
    description: str
    params: tuple[str, ...]
    steps: tuple[Step, ...]
    model: str = ""
    fixed: tuple[str, ...] = ()
    data: dict = field(default_factory=dict)
    chips: dict = field(default_factory=dict)
    package: str = ""

    def as_row(self) -> dict:
        return {
            "chain": self.chain,
            "group": self.group,
            "description": self.description,
            "model": self.model,
            "params": list(self.params),
            "fixed": list(self.fixed),
            "data": self.data,
            "chips": self.chips,
            "package": self.package,
            "steps": [step.as_row() for step in self.steps],
        }


def split_data(repo: Path, held: dict) -> dict:
    """The split a chain trains on at repo, as its model config names it, with clips and hours of each file."""
    value = config_value(repo / held["config"], held["key"])
    folder = repo / held["splits"] / str(value)
    table = (folder / "SPLIT.md").read_text(encoding="utf-8") if (folder / "SPLIT.md").is_file() else ""
    files = [
        {"file": name, "clips": int(clips), "hours": float(hours)} for name, clips, hours in SPLIT_ROW.findall(table)
    ]
    data = {"split": f"{Path(held['splits']).name}/{value}", "files": files}
    if held.get("split_keys"):
        data |= {"base": str(value), "split_keys": list(held["split_keys"]), "rooms": board_rooms(folder)}
    if held.get("word"):
        data["word"] = str(config_value(repo / held["config"], held["word"]))
    return data


def board_rooms(folder: Path) -> dict[str, list[str]]:
    """The boards of a split's board rows in its test files and in its learning files, so the api can warn when the web
    datasets a chain joins would leave no test board unseen by learning (KEHOACH 1.3, 10.9)."""
    rooms: dict[str, set[str]] = {"test": set(), "learning": set()}
    for path in sorted(folder.glob("*.txt")):
        role = path.stem.split("_", 1)[0]
        side = "test" if role == "test" else "learning" if role in LEARNING_ROLES else None
        if side is None:
            continue
        with path.open(encoding="utf-8") as f:
            for line in f:
                cells = line.rstrip("\n").split("\t")
                if len(cells) >= 4 and cells[3] == BOARD_ORIGIN:
                    rooms[side].add(cells[2])
    return {side: sorted(found) for side, found in rooms.items()}


def config_value(config: Path, key: str) -> object:
    """The value at a dotted key of a model config, as split_data reads the split it names."""
    value = yaml.safe_load(config.read_text(encoding="utf-8"))
    for part in key.split("."):
        if not isinstance(value, dict) or part not in value:
            raise CatalogueError(f"{config.name} has no {key}")
        value = value[part]
    return value


def load_chips(repo: Path) -> dict:
    """The chips ESP-PPQ quantises for at repo (ADR-0046): the default, every name, and each one's int8 folder."""
    held = yaml.safe_load((repo / CHIPS).read_text(encoding="utf-8"))
    return {"default": held["default"], "int8_dirs": {name: row["int8_dir"] for name, row in held["chips"].items()}}


def load_models(repo: Path) -> dict[str, dict]:
    """The model each branch deploys at repo, as models.lock.json names it: run, int8 row, word, and what the branch's
    meta.json says that run learnt from and scored."""
    held = json.loads((repo / MODELS_LOCK).read_text(encoding="utf-8"))["models"]
    return {
        name: {
            **{key: row[key] for key in LOCK_SHOWN if key in row},
            **learnt_of(repo / MODEL_META.format(branch=name), row.get("run")),
        }
        for name, row in held.items()
    }


def learnt_of(meta_path: Path, run: str | None) -> dict:
    """The package a deployed run learnt from, its class count and its int8 mAP50-95 on val, from a meta.json of that
    same run; nothing when the file is missing, names another run, or holds none of them."""
    if not meta_path.is_file():
        return {}
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    if meta.get("run") != run:
        return {}
    package = (meta.get("learnt_from") or {}).get("package")
    val = meta.get("val") or {}
    score = (val.get("int8") or {}).get("map50_95")
    found = {
        "package": package.split("/")[-1] if isinstance(package, str) else None,
        "classes": len(meta["names"]) if isinstance(meta.get("names"), list) else None,
        "valImages": val.get("images") if isinstance(val.get("images"), int) else None,
        "map50_95": score if isinstance(score, (int, float)) else None,
    }
    return {key: value for key, value in found.items() if value is not None}


def load_chains(repo: Path, goals: dict[str, Goal]) -> dict[str, Chain]:
    """Every chain of the catalogue at repo, by name: steps are its goals, a run is made before it is taken."""
    held = json.loads((repo / CATALOGUE).read_text(encoding="utf-8"))
    chains: dict[str, Chain] = {}
    for row in held.get("chains", []):
        name = row["chain"]
        if not CHAIN_NAME.match(name) or name in chains:
            raise CatalogueError(f"chain {name!r} is not a lower-case name or is listed twice")
        params = tuple(row["params"])
        if not all(NAME.match(param) for param in params):
            raise CatalogueError(f"chain {name} suggests parameters that are not upper case: {list(params)}")
        steps = tuple(
            Step(
                step["goal"],
                step.get("run"),
                tuple(step.get("needs", [])),
                bool(step.get("ladder", False)),
                bool(step.get("deploys", False)),
                bool(step.get("release", False)),
                bool(step.get("app", False)),
            )
            for step in row["steps"]
        )
        made = False
        for step in steps:
            if step.goal not in goals:
                raise CatalogueError(f"chain {name}: step {step.goal} is not a goal of the catalogue")
            if step.run not in (None, MAKES, TAKES) or (step.run == MAKES and made):
                raise CatalogueError(f"chain {name}: step {step.goal} has run {step.run!r}, or a second step makes one")
            if step.run == TAKES and not made:
                raise CatalogueError(f"chain {name}: step {step.goal} takes a run before any step makes one")
            if not set(step.needs) <= set(params):
                raise CatalogueError(f"chain {name}: step {step.goal} needs {list(step.needs)} beyond its parameters")
            made = made or step.run == MAKES
        if not steps:
            raise CatalogueError(f"chain {name} has no steps")
        if any(step.ladder and step.run != TAKES for step in steps):
            raise CatalogueError(f"chain {name}: a step reads a ladder of a run it does not take")
        first_deploy = next((at for at, step in enumerate(steps) if step.deploys), len(steps))
        if any(step.release for step in steps[: first_deploy + 1]):
            raise CatalogueError(f"chain {name}: a step releases before any step deploys what it would pack")
        if any(step.app and (at > 0 or not goals[step.goal].datasets) for at, step in enumerate(steps)):
            raise CatalogueError(f"chain {name}: a step joining web datasets must come first and copy datasets")
        if any(step.app for step in steps) and not row.get("data", {}).get("split_keys"):
            raise CatalogueError(
                f"chain {name} joins web datasets but names no split_keys to point its steps at the join"
            )
        fixed = tuple(row.get("fixed", []))
        if any(not FIXED.match(param) or param.partition("=")[0] not in params for param in fixed):
            raise CatalogueError(f"chain {name} fixes a value that is not NAME=value of its parameters: {list(fixed)}")
        data = split_data(repo, row["data"]) if "data" in row else {}
        chips = load_chips(repo)
        chosen = {"default": chips["default"], "names": sorted(chips["int8_dirs"])}
        package = next((goals[step.goal].package for step in steps if goals[step.goal].package), "")
        if package and "SET" not in params:
            raise CatalogueError(f"chain {name} reads a {package} package but takes no SET= to name it")
        chains[name] = Chain(
            name,
            row["group"],
            row["description"].strip(),
            params,
            steps,
            row.get("model", ""),
            fixed,
            data,
            chosen,
            package,
        )
    return chains


def resumed(goal: Goal, params: list[str]) -> str | None:
    """The run a job of a goal that resumes goes on with, as its RESUME= names it."""
    given = [param.partition("=")[2] for param in params if param.startswith(f"{RESUME}=")]
    return given[-1] if goal.resumes and given and given[-1] else None


def argv(goal: Goal, params: list[str]) -> list[str]:
    """make and its arguments, each passed as it is and never through a shell."""
    for param in params:
        name, equals, _ = param.partition("=")
        if not equals or not NAME.match(name):
            raise ParamError(f"{param!r} is not NAME=value")
    return ["make", goal.goal, *params]
