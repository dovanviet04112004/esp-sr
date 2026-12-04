"""The make goals and chains a worker may run: its commit's catalogue, goals described by ## (KEHOACH 4.4.2)."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

CATALOGUE = Path("ml/configs/common/server_goals.json")
DESCRIBED = re.compile(r"^([a-z][a-z0-9-]*):[^#\n]*##[ \t]*(.+)$", re.M)
NAME = re.compile(r"^[A-Z][A-Z0-9_]*$")
CHAIN_NAME = re.compile(r"^[a-z][a-z0-9-]{0,63}$")
MAKES, TAKES = "makes", "takes"
# Goals that reach a board, flash, the web stack or the broker never run as jobs (KEHOACH 4.4.2).
BARRED = re.compile(
    r"^(fw-|board-|flash|monitor|wifi|models-flash|storage-flash|nvs-|product|capture-|calib-|bench-board|vision-flash|"
    r"web-|broker-|backend-test|host-live|ota|speakers|speaker-enrol|speaker-name|speaker-forget|session|stream-record|"
    r"commands|settings|detect$|journal|vision-live|worker)"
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

    def as_row(self) -> dict:
        return {
            "goal": self.goal,
            "group": self.group,
            "gpu": self.gpu,
            "params": list(self.params),
            "description": self.description,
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
        goals[name] = Goal(name, row["group"], bool(row["gpu"]), tuple(row["params"]), described[name].strip())
    return goals


@dataclass(frozen=True)
class Step:
    goal: str
    run: str | None
    needs: tuple[str, ...]

    def as_row(self) -> dict:
        return {"goal": self.goal, "run": self.run, "needs": list(self.needs)}


@dataclass(frozen=True)
class Chain:
    chain: str
    group: str
    description: str
    params: tuple[str, ...]
    steps: tuple[Step, ...]

    def as_row(self) -> dict:
        return {
            "chain": self.chain,
            "group": self.group,
            "description": self.description,
            "params": list(self.params),
            "steps": [step.as_row() for step in self.steps],
        }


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
        steps = tuple(Step(step["goal"], step.get("run"), tuple(step.get("needs", []))) for step in row["steps"])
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
        chains[name] = Chain(name, row["group"], row["description"].strip(), params, steps)
    return chains


def argv(goal: Goal, params: list[str]) -> list[str]:
    """make and its arguments, each passed as it is and never through a shell."""
    for param in params:
        name, equals, _ = param.partition("=")
        if not equals or not NAME.match(name):
            raise ParamError(f"{param!r} is not NAME=value")
    return ["make", goal.goal, *params]
