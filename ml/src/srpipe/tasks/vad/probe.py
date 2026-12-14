"""The board probe of Silero VAD's network (KEHOACH 3.10, 3.14 step 1.2, E9-T14): a row of the run's ladder in a model
image for ai_engine/test_apps/unit, with probe.cuts cuts each model->test()ed, and probe.chunks chunks of the loudest
stretch of a val session with what the simulation gives each, its state fed back, every tensor in esp-dl's layout.
Run: python -m srpipe.tasks.vad.probe --run <run> --row <input>/<row> | timing [--cuts <n>] [--chunks <n>]"""

from __future__ import annotations

import argparse
import itertools
import struct
from pathlib import Path

import numpy as np

from srpipe.compress.quant import esp_ppq_patches, export_espdl, ptq_espdl
from srpipe.core.config import ML_ROOT, data_paths, load_yaml
from srpipe.dsp.spec import silero_front
from srpipe.export import pack_models
from srpipe.tasks.pitch.probe import stored_ports
from srpipe.tasks.speaker.probe import cut_points, truncated
from srpipe.tasks.vad import model, quant

PROBE_DIR = ML_ROOT.parent / "firmware" / "components" / "ai_engine" / "test_apps" / "unit" / "main" / "probe"
MODELS_FILE, STREAMS_FILE = "vad_models.bin", "vad_streams.bin"
ENTRY, CUT_ENTRY = "vad", "vad_c{}"
# Magic, chunks and ports, each port's name, int8 bytes a chunk and exponent (inputs, then outputs), then
# chunk after chunk the input magnitudes and each output, padded to four bytes.
HEAD = struct.Struct("<4sII")
MAGIC = b"SRVD"
PORT = struct.Struct("<16sIi")
PORT_NAME_BYTES = 16
# model->test() lets an output sit one int8 step off the value ESP-PPQ stored (KEHOACH 3.14).
TEST_STEPS = 1


def graph_folder(run: Path, row: str) -> Path:
    return run / quant.INT8_DIR / row


def loudest(mags: np.ndarray, chunks: int) -> slice:
    """The stretch of chunks consecutive chunks of the most magnitude, from the first chunk when shorter."""
    energy = mags.reshape(len(mags), -1).sum(axis=1)
    if len(mags) <= chunks:
        return slice(0, len(mags))
    start = int(np.argmax(np.convolve(energy, np.ones(chunks), "valid")))
    return slice(start, start + chunks)


def order_within(values: np.ndarray, dims: tuple[int, ...], raw: bytes, steps: int) -> tuple[int, ...] | None:
    """The order of values' axes in which raw holds them as esp-dl's dims within steps int8 steps, None when none."""
    stored = np.frombuffer(raw, dtype=np.int8)
    for order in itertools.permutations(range(values.ndim)):
        laid = values.transpose(order)
        if laid.shape == dims and np.abs(laid.astype(np.int16).ravel() - stored).max(initial=0) <= steps:
            return order
    return None


def probe(cfg: dict, run: Path, row: str, out: Path, mags: np.ndarray, kind: str) -> tuple[Path, Path]:
    """Write out/vad_models.bin and out/vad_streams.bin of the run's row over mags, the chunks streamed from zero
    state; refused when ESP-PPQ stored an input other than the simulation's or an output over TEST_STEPS off it,
    a state comes back at another exponent than it went in, or a port's name outgrows its field."""
    folder, patches = graph_folder(run, row), cfg["esp_ppq_patches"]
    graph = export_espdl.load_native(folder / quant.GRAPH_FILE)
    ins, outs = ptq_espdl.ports_of(graph)
    if [p.name for p in ins] != model.INPUTS or [p.name for p in outs] != model.OUTPUTS:
        raise ValueError(f"{folder}: ports {ins} and {outs}, the branch's are {model.INPUTS} and {model.OUTPUTS}")
    sim = ptq_espdl.Simulator(graph, patches)
    h, c = model.zero_state()
    fed, got = [], []
    for m in mags:
        x = ptq_espdl.to_int8(model.as_input(m), ins[0].exponent).astype(np.float32) * np.float32(
            2.0 ** ins[0].exponent
        )
        fed.append((x, h, c))
        p, h, c = sim.run(x, h, c)
        got.append((p, h, c))
    first = fed[0]
    with esp_ppq_patches.applied(patches):
        espdl = export_espdl.export(graph, folder / f"{ENTRY}.espdl", test_input=first)
    stored = {name: (dims, raw) for name, dims, raw in stored_ports(espdl)}
    ports = [*zip(ins, first, strict=True), *zip(outs, got[0], strict=True)]
    orders = {}
    for port, value in ports:
        if port.name not in stored or len(port.name.encode("ascii")) >= PORT_NAME_BYTES:
            raise ValueError(f"{port.name}: not among {list(stored)}, or longer than the field the board reads")
        steps = TEST_STEPS if port in outs else 0
        orders[port.name] = order_within(ptq_espdl.to_int8(value, port.exponent), *stored[port.name], steps)
        if orders[port.name] is None:
            raise ValueError(
                f"{port.name}: ESP-PPQ stored values for model->test() over {steps} steps off the simulation"
            )
    for into, back in zip(ins[1:], outs[1:], strict=True):
        if into.exponent != back.exponent:
            raise ValueError(f"{into.name} goes in at 2^{into.exponent} and comes back at 2^{back.exponent}")

    def laid(port, value) -> bytes:
        return np.ascontiguousarray(ptq_espdl.to_int8(value, port.exponent).transpose(orders[port.name])).tobytes()

    head = HEAD.pack(MAGIC, len(mags), len(ports))
    head += b"".join(PORT.pack(p.name.encode("ascii"), len(laid(p, v)), p.exponent) for p, v in ports)
    body = b""
    for (x, _, _), outputs in zip(fed, got, strict=True):
        chunk = laid(ins[0], x) + b"".join(laid(p, v) for p, v in zip(outs, outputs, strict=True))
        body += chunk + b"\0" * (-len(chunk) % 4)
    entries = [pack_models.Entry(ENTRY, "espdl", espdl.read_bytes())]
    for k, (index, name) in enumerate(cut_points(graph, cfg["probe"]["cuts"])):
        cut = truncated(graph, name)
        for unread in [n for n, v in cut.inputs.items() if not v.dest_ops]:
            cut.inputs.pop(unread)
        test = tuple(dict(zip(model.INPUTS, first, strict=True))[n] for n in cut.inputs)
        with esp_ppq_patches.applied(patches):
            part = export_espdl.export(cut, folder / f"{CUT_ENTRY.format(k)}.espdl", test_input=test)
        entries.append(pack_models.Entry(CUT_ENTRY.format(k), "espdl", part.read_bytes()))
        print(f"{CUT_ENTRY.format(k)}: op {index}, {name}, {part.stat().st_size} bytes of .espdl")
    out.mkdir(parents=True, exist_ok=True)
    image = out / MODELS_FILE
    image.write_bytes(pack_models.pack(entries))
    record = out / STREAMS_FILE
    record.write_bytes(head + body)
    print(f"{ENTRY}: {espdl.stat().st_size} bytes of .espdl, {len(mags)} chunks of {kind} streamed")
    return image, record


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--run", type=Path, required=True, help="a run of python -m srpipe.tasks.vad.quant import")
    parser.add_argument("--row", required=True, help="<input>/<row> of the run's int8 ladders, or timing")
    parser.add_argument("--cuts", type=int, help="cuts of the graph in the image; probe.cuts otherwise")
    parser.add_argument("--chunks", type=int, help="chunks streamed; probe.chunks otherwise")
    parser.add_argument("--workers", type=int, default=4, help="processes simulating the drawn sessions")
    parser.add_argument("--out", type=Path, default=PROBE_DIR)
    args = parser.parse_args(argv)
    cfg = load_yaml(quant.CONFIG)
    if args.cuts is not None:
        cfg = cfg | {"probe": cfg["probe"] | {"cuts": args.cuts}}
    kind = args.row.split("/")[0] if "/" in args.row else cfg["quant"]["input"]
    (session, *_) = quant.drawn_sessions(cfg, args.run, data_paths(), quant.ROWS, args.workers)
    mags = silero_front.stream(quant.heard_samples(session, kind), model.window(args.run / quant.MODEL_FILE))
    stretch = mags[loudest(mags, args.chunks or cfg["probe"]["chunks"])]
    for path in probe(cfg, args.run, args.row, args.out, stretch, kind):
        print(f"{path}: {path.stat().st_size} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
