"""The esp-dl operators and convolution kernels the nets of a chip's lock run, for ai_engine to hand esp-dl so the
firmware links only those (ADR-0056, KEHOACH 4.5.6). The kernel a convolution binds comes from esp-dl's own rules
(spec/select/Conv.yml) through esp-dl's own key, compile_finalize.py's, from what the .espdl holds. The list names the
lock rows it was made from by sha256 and the oldest firmware that links all of it, so pack_models refuses a net the
firmware was not built for and a models image never asks less of the firmware than it needs.
Run: python -m srpipe.export.espdl_ops [--check]"""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
from dataclasses import dataclass
from functools import cache
from pathlib import Path

import yaml

from srpipe.core.config import chip
from srpipe.export import pack_models

ESPDL_SPEC = pack_models.FIRMWARE / "managed_components" / "espressif__esp-dl"
HEAD_BYTES = 16  # of an .espdl, ahead of its FlatBuffer
PROJECT = pack_models.FIRMWARE / "CMakeLists.txt"
LIST_HEADER = "# GENERATED FILE - DO NOT EDIT.\n# Source: contracts/{lock}\n# Regenerate: make espdl-ops{chip}\n"
# Our modules that run esp-dl code of these operators (ai_engine/src/core/espdl/ops/).
CALLS = {
    "BiasNorm": {"RMSNormalization"},
    "ConvLut": {"Conv"},
    "UpsampleConcatConv": {"Conv"},
    "C3k2Block": {"Conv"},
}
DTYPES = {"S8": "s8", "S16": "s16", "W8A16": "w8a16"}
ACTS = {"Linear": "linear", "Relu": "relu", "ReLU": "relu", "LeakyRelu": "leakyrelu", "PRelu": "prelu"}
LANES = {"s8": 16, "s16": 8, "w8a16": 8}  # dl_conv_key_from_args: channels a vector holds
FIRST_FIRMWARE = "0.1.0"  # the first list's: older apps link all of esp-dl
BIASES = {6, 7}  # .espdl data types of a bias: int32, int64
FILTERS = {3, 5}  # int8 and int16


@dataclass(frozen=True)
class Conv:
    """What esp-dl keys a convolution's kernel on (dl_conv_key_from_args); c_align None when the model does not say,
    as a MatMul of two activations."""

    dtype: str
    depthwise: bool
    kshape: str
    bias: bool
    act: str
    per_ch: bool
    c_align: bool | None


def spec_dir() -> Path:
    if not (ESPDL_SPEC / "spec" / "ops.yml").is_file():
        raise FileNotFoundError(f"{ESPDL_SPEC}: esp-dl's spec is fetched by a firmware build: make fw-bench first")
    return ESPDL_SPEC


@cache
def finalize():
    """esp-dl's own compile_finalize.py, whose YAML reader and key packing the build runs."""
    path = spec_dir() / "cmake" / "compile_finalize.py"
    module = importlib.util.spec_from_file_location("espdl_compile_finalize", path)
    loaded = importlib.util.module_from_spec(module)
    module.loader.exec_module(loaded)
    return loaded


def req_path(of: dict | None = None) -> Path:
    """The list ai_engine hands esp-dl for a chip, the process's unless told."""
    return pack_models.FIRMWARE / "components" / "ai_engine" / f"espdl_ops.{(of or chip())['name']}.yml"


LIST = req_path()


def version(text: str) -> tuple[int, ...]:
    return tuple(int(part) for part in text.split("."))


def project_version() -> str:
    found = re.search(r'^set\(PROJECT_VER "([^"]+)"\)$', PROJECT.read_text(encoding="utf-8"), re.MULTILINE)
    if found is None:
        raise ValueError(f"{PROJECT} sets no PROJECT_VER")
    return found.group(1)


def attributes(node) -> dict:
    out = {}
    for i in range(node.AttributeLength()):
        a = node.Attribute(i)
        name = a.Name().decode()
        if a.IntsLength():
            out[name] = [int(v) for v in a.IntsAsNumpy()]
        elif a.SLength():
            out[name] = bytes(a.SAsNumpy()).decode()
        else:
            value = a.I()
            out[name] = value.I() if hasattr(value, "I") else value
    return out


def conv_of(filt, bias: bool, attrs: dict, act: str | None = None) -> Conv:
    """The key fields of one convolution from its stored filter, [H, W, in, out] or [W, in, out] with in the channels
    and out 1 when depthwise, as esp-dl reads them."""
    dims = [int(d) for d in filt.DimsAsNumpy()]
    high, wide = (dims[0], dims[1]) if len(dims) == 4 else (1, dims[0])
    depthwise = int(attrs.get("group", 1) or 1) != 1
    channels_in, channels_out = dims[-2], dims[-2] if depthwise else dims[-1]
    dtype = DTYPES[attrs.get("quant_type", "S8")]
    kshape = "11" if (high, wide) == (1, 1) else "33" if (high, wide) == (3, 3) else "hw"
    lanes = LANES[dtype]
    return Conv(
        dtype,
        depthwise,
        kshape,
        bias,
        act or ACTS[attrs.get("activation", "Linear")],
        filt.ExponentsLength() > 1,
        channels_in % lanes == 0 and channels_out % lanes == 0,
    )


def needs(espdl: Path) -> tuple[set[str], set[Conv]]:
    """The operators an .espdl names, ours among them, and each convolution esp-dl binds a kernel for."""
    from esp_ppq.parser.espdl.FlatBuffers.Dl import Model

    graph = Model.Model.GetRootAs(espdl.read_bytes()[HEAD_BYTES:], 0).Graph()
    stored = {graph.Initializer(i).Name().decode(): graph.Initializer(i) for i in range(graph.InitializerLength())}
    ops, convs = set(), set()
    for i in range(graph.NodeLength()):
        node = graph.Node(i)
        op = node.OpType().decode()
        ops.add(op)
        attrs = attributes(node)
        consts = [stored[name] for j in range(node.InputLength()) if (name := node.Input(j).decode()) in stored]
        filters = [t for t in consts if t.DataType() in FILTERS and t.DimsLength() >= 3]
        biases = [t for t in consts if t.DataType() in BIASES and t.DimsLength() == 1]
        if op in ("Conv", "Gemm", "ConvLut", "UpsampleConcatConv"):
            linear = "linear" if op in CALLS else None
            convs |= {conv_of(f, bool(biases), attrs, linear) for f in filters[:1]}
        elif op == "C3k2Block":
            convs |= {conv_of(f, True, {"quant_type": attrs.get("quant_type", "S8")}, "linear") for f in filters}
        elif op == "MatMul":
            dtype, act = DTYPES[attrs.get("quant_type", "S8")], ACTS[attrs.get("activation", "Linear")]
            convs.add(Conv(dtype, False, "11", False, act, False, None))
    return ops, convs


def kernels(convs: set[Conv], target: str) -> set[str]:
    """The kernel names esp-dl binds for convs on target, IDF's name of the chip, by spec/select/Conv.yml. Refused for
    a convolution no rule covers: the chip would not run it."""
    fin = finalize()
    doc = fin.load_yaml(spec_dir() / "spec" / "select" / "Conv.yml")
    select = fin.select_target(target)
    slots = doc["slots"][select]
    rules = {fin.pack_conv_rule(r): r for r in doc["rules"] if r.get("target") == select}
    names = set()
    for c in convs:
        for align in (True, False) if c.c_align is None else (c.c_align,):
            group = "dw" if c.depthwise else "1"
            key = fin.pack_conv_key(c.dtype, group, c.kshape, c.bias, c.act, c.per_ch, align)
            if key not in rules:
                raise ValueError(f"{c} with c_align {align}: no kernel of esp-dl's Conv.yml on {target}")
            names |= {n for n in fin.conv_rule_slots(rules[key], slots) if n}
    return names


def esp_dl_ops(ops: set[str]) -> set[str]:
    """ops as esp-dl's spec/ops.yml names them, with what our modules call; ours left out, ai_engine registers them."""
    fin = finalize()
    canonical = fin.op_canonical_map(fin.load_yaml(spec_dir() / "spec" / "ops.yml"))
    called = set().union(*(CALLS.get(op, set()) for op in ops))
    return {canonical[op] for op in ops | called if op in canonical}


def lock_nets() -> dict[str, tuple[str, Path]]:
    """Each .espdl the process chip's lock lists, by its row and file: (sha256, path)."""
    lock = json.loads(pack_models.LOCK.read_text(encoding="utf-8")) if pack_models.LOCK.is_file() else {"models": {}}
    folder = pack_models.MODELS
    return {
        f"{branch}/{f['file']}": (f["sha256"], folder / branch / f["file"])
        for branch, row in lock["models"].items()
        for f in row["files"]
        if f["kind"] == "espdl"
    }


def read_list() -> dict:
    return yaml.safe_load(LIST.read_text(encoding="utf-8")) if LIST.is_file() else {}


def made() -> dict:
    """The list of the process chip's lock as it stands: its nets by sha256, operators, kernels and their ABI."""
    nets = lock_nets()
    ops, convs = set(), set()
    for _, path in nets.values():
        o, c = needs(path)
        ops |= o
        convs |= c
    abi = finalize().load_yaml(spec_dir() / "spec" / "kernels.yml")["kernel_abi"]
    return {
        "kernel_abi": int(abi),
        "nets": {name: sha for name, (sha, _) in sorted(nets.items())},
        "ops": sorted(esp_dl_ops(ops)),
        "kernels": sorted(kernels(convs, chip()["name"])),
    }


def written(body: dict, of: dict) -> str:
    """The list as the file holds it: esp-dl's YAML subset, block style, the oldest firmware that links it first."""
    lines = [f"firmware: {body['firmware']}", f"kernel_abi: {body['kernel_abi']}", "nets:"]
    lines += [f"  {name}: {sha}" for name, sha in body["nets"].items()]
    lines += ["ops:", *(f"  - {op}" for op in body["ops"]), "kernels:", *(f"  - {k}" for k in body["kernels"])]
    suffix = "" if of["name"] == "esp32s3" else f" CHIP={of['name']}"
    return LIST_HEADER.format(lock=of["lock"], chip=suffix) + "\n".join(lines) + "\n"


def refresh(new_firmware: bool = False) -> Path:
    """Write the list of the process chip's lock. One that asks for an operator or kernel the last one did not cannot
    run on a firmware built from the last one, released or not: refused unless new_firmware says PROJECT_VER was raised
    past every firmware released, and then that version is the oldest a models image may ask for."""
    old, new = read_list(), made()
    since = str(old.get("firmware", FIRST_FIRMWARE))
    added = sorted(set(new["ops"]) - set(old.get("ops", [])))
    added += sorted(set(new["kernels"]) - set(old.get("kernels", [])))
    if old and added:
        if not new_firmware or version(project_version()) <= version(since):
            raise ValueError(
                f"the nets of {chip()['lock']} need {', '.join(added)}, which firmware {since} and after may lack:"
                " raise PROJECT_VER in firmware/CMakeLists.txt past every firmware released, then make espdl-ops"
                " NEW_FIRMWARE=1"
            )
        since = project_version()
    LIST.write_text(written(new | {"firmware": since}, chip()), encoding="utf-8")
    return LIST


def unlisted() -> list[str]:
    """Each .espdl of the process chip's lock the list was not made from: the firmware may lack what it runs. None
    without a list, as a build that links all of esp-dl."""
    if not LIST.is_file():
        return []
    listed = read_list().get("nets", {})
    return [name for name, (sha, _) in lock_nets().items() if listed.get(name) != sha]


def floor(min_fw: str) -> str | None:
    """Why a models image may not ask for min_fw: below the oldest firmware that links the list; None when it may."""
    since = str(read_list().get("firmware", FIRST_FIRMWARE))
    if version(min_fw) < version(since):
        return f"models need firmware {since} or later, which links what {LIST.name} names; {min_fw} may lack it"
    return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="only say whether the list holds every net of the lock")
    parser.add_argument("--floor", metavar="VERSION", help="only say whether a models image may ask for this firmware")
    parser.add_argument("--new-firmware", action="store_true", help="PROJECT_VER was raised past every release")
    args = parser.parse_args(argv)
    if args.check:
        missing = unlisted()
        print("\n".join(f"{name}: not in {LIST.name}" for name in missing) or f"{LIST.name} holds the lock")
        return 1 if missing else 0
    if args.floor:
        why = floor(args.floor)
        print(why or f"firmware {args.floor} links what {LIST.name} names", file=sys.stderr if why else sys.stdout)
        return 1 if why else 0
    try:
        print(refresh(args.new_firmware))
    except (ValueError, FileNotFoundError) as err:
        print(f"espdl_ops: {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
