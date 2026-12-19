"""The ctc track: a streaming acoustic model with CTC over the units E11-T3 picks (KEHOACH 3.12, ADR-0010)."""

from srpipe.core.config import CONFIGS, apply_overrides, load_config

CONFIG = CONFIGS / "models" / "command_ctc.yaml"
RECIPE = "recipe"


def configured(overrides: list[str]) -> dict:
    """command_ctc.yaml under overrides, each key=value; recipe=<name>[+<name>] first lays command_ctc_<name>.yaml of
    each name over it in turn."""
    names = apply_overrides({}, overrides).get(RECIPE)
    files = [CONFIG.stem, *(f"{CONFIG.stem}_{name}" for name in (names.split("+") if names else []))]
    return load_config(*(f"models/{file}" for file in files), overrides=overrides)
