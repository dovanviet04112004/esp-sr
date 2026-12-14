"""The board probe of Silero VAD's network (KEHOACH 3.10, 3.14 step 1.2, E9-T14): a row of the run's ladder in a model
image for ai_engine/test_apps/unit, with probe.cuts cuts each model->test()ed, and probe.chunks chunks of the loudest
stretch of a val session with what the simulation gives each, its state fed back, every tensor in esp-dl's layout;
for a post_agc row also the stretch's PCM with the probability the mirror gives it, for the vad branch's own path.
Run: python -m srpipe.tasks.vad.probe --run <run> --row <input>/<row> | timing [--cuts <n>] [--chunks <n>]"""

from __future__ import annotations

import argparse
import itertools
import struct
from pathlib import Path

import numpy as np

from srpipe.compress.quant import esp_ppq_patches, export_espdl, ptq_espdl
from srpipe.core.audio_io import to_float
from srpipe.core.config import ML_ROOT, data_paths, load_yaml
from srpipe.dsp.spec import silero_front
from srpipe.export import pack_models
from srpipe.tasks.command.ctc.probe import ESPDL_HEAD_BYTES
from srpipe.tasks.speaker.probe import cut_points, truncated
from srpipe.tasks.vad import model, quant

PROBE_DIR = ML_ROOT.parent / "firmware" / "components" / "ai_engine" / "test_apps" / "unit" / "main" / "probe"
MODELS_FILE, STREAMS_FILE = "vad_models.bin", "vad_streams.bin"
ENTRY, CUT_ENTRY = "vad", "vad_c{}"
# Magic, chunks and ports, each port's name, values, bits and exponent (inputs, then outputs), then chunk after
# chunk the input magnitudes and each output, little-endian, padded to four bytes.
HEAD = struct.Struct("<4sII")
MAGIC = b"SRVD"
PORT = struct.Struct("<16sIIi")
PORT_NAME_BYTES = 16
# After them: magic, chunks and the largest gap of speech probability allowed, then the chunks' int16 PCM, then the
# mirror's float32 probability of each; no chunks for a row the board's path never reads.
PCM_HEAD = struct.Struct("<4sIf")
PCM_MAGIC = b"SRVP"


def graph_folder(run: Path, row: str) -> Path:
    return run / quant.INT8_DIR / row


def loudest(mags: np.ndarray, chunks: int) -> slice:
    """The stretch of chunks consecutive chunks of the most magnitude, from the first chunk when shorter."""
    energy = mags.reshape(len(mags), -1).sum(axis=1)
    if len(mags) <= chunks:
        return slice(0, len(mags))
    start = int(np.argmax(np.convolve(energy, np.ones(chunks), "valid")))
    return slice(start, start + chunks)


def stored_values(espdl: Path) -> dict[str, tuple[tuple[int, ...], bytes]]:
    """Each test input and output ESP-PPQ stored in an .espdl for model->test(): its dims in esp-dl's layout and
    every byte of its values, int8 or int16."""
    from esp_ppq.parser.espdl.FlatBuffers.Dl.Model import Model

    graph = Model.GetRootAs(espdl.read_bytes()[ESPDL_HEAD_BYTES:], 0).Graph()
    tensors = [graph.TestInputsValue(j) for j in range(graph.TestInputsValueLength())]
    tensors += [graph.TestOutputsValue(j) for j in range(graph.TestOutputsValueLength())]
    out = {}
    for t in tensors:
        raw = b"".join(t.RawData(j).BytesAsNumpy().tobytes() for j in range(t.RawDataLength()))
        out[t.Name().decode("ascii")] = (tuple(int(d) for d in t.DimsAsNumpy()), raw)
    return out


def port_bits(graph, name: str) -> int:
    """Bits the int values of a graph input or output take: its first reader's, or its producer's."""
    if name in graph.inputs:
        var = graph.inputs[name]
        reader = var.dest_ops[0]
        return int(reader.input_quant_config[reader.inputs.index(var)].num_of_bits)
    var = graph.outputs[name]
    return int(var.source_op.output_quant_config[var.source_op.outputs.index(var)].num_of_bits)


def to_int(x: np.ndarray, exponent: int, bits: int) -> np.ndarray:
    """x on the grid 2^exponent as int8 or int16 values."""
    top = 2 ** (bits - 1)
    return np.clip(np.rint(x / 2.0**exponent), -top, top - 1).astype(np.int8 if bits == 8 else np.int16)


def order_of(values: np.ndarray, dims: tuple[int, ...], raw: bytes) -> tuple[int, ...] | None:
    """The order of values' axes in which raw holds them as esp-dl's dims, None when no order holds them."""
    stored = np.frombuffer(raw[: values.nbytes], dtype=values.dtype)
    for order in itertools.permutations(range(values.ndim)):
        laid = values.transpose(order)
        if laid.shape == dims and np.array_equal(laid.ravel(), stored):
            return order
    return None


def pcm_section(cfg: dict, sim, window: np.ndarray, pcm: np.ndarray | None) -> bytes:
    """The PCM part of vad_streams.bin: pcm's chunks and the probability the mirror gives each, silero_front from zero
    context and the simulation from zero state, as the vad branch starts a stream."""
    if pcm is None:
        return PCM_HEAD.pack(PCM_MAGIC, 0, 0.0)
    chunks = len(pcm) // silero_front.CHUNK_SAMPLES
    want = quant.simulated(sim, silero_front.stream(to_float(pcm), window)).astype("<f4")
    head = PCM_HEAD.pack(PCM_MAGIC, chunks, float(cfg["probe"]["pcm_prob_gap"]))
    return head + pcm[: chunks * silero_front.CHUNK_SAMPLES].astype("<i2").tobytes() + want[:chunks].tobytes()


def probe(
    cfg: dict,
    run: Path,
    row: str,
    out: Path,
    mags: np.ndarray,
    kind: str,
    in_flash: bool = False,
    pcm: np.ndarray | None = None,
) -> tuple[Path, Path]:
    """Write out/vad_models.bin and out/vad_streams.bin of the run's row over mags, the chunks streamed from zero
    state, each graph copied into PSRAM at load or left in flash with in_flash, the graph and window also as the vad
    branch's entries, and pcm's section; refused when ESP-PPQ stored a value for model->test() other than the
    simulation's, a state fed back making any step grow, when a state comes back at another exponent than it went in,
    or a port's name outgrows its field."""
    folder, patches = graph_folder(run, row), cfg["esp_ppq_patches"]
    graph = export_espdl.load_native(folder / quant.GRAPH_FILE)
    ins, outs = ptq_espdl.ports_of(graph)
    if [p.name for p in ins] != model.INPUTS or [p.name for p in outs] != model.OUTPUTS:
        raise ValueError(f"{folder}: ports {ins} and {outs}, the branch's are {model.INPUTS} and {model.OUTPUTS}")
    bits = {p.name: port_bits(graph, p.name) for p in [*ins, *outs]}
    sim = ptq_espdl.Simulator(graph, patches)
    h, c = model.zero_state()
    fed, got = [], []
    for m in mags:
        x = to_int(model.as_input(m), ins[0].exponent, bits[ins[0].name]).astype(np.float32) * np.float32(
            2.0 ** ins[0].exponent
        )
        fed.append((x, h, c))
        p, h, c = sim.run(x, h, c)
        got.append((p, h, c))
    first = fed[0]
    with esp_ppq_patches.applied(patches):
        espdl = export_espdl.export(
            graph, folder / f"{ENTRY}.espdl", test_input=first, int16_lut_step=export_espdl.NO_INT16_TABLES
        )
    stored = stored_values(espdl)
    ports = [*zip(ins, first, strict=True), *zip(outs, got[0], strict=True)]
    orders = {}
    for port, value in ports:
        if port.name not in stored or len(port.name.encode("ascii")) >= PORT_NAME_BYTES:
            raise ValueError(f"{port.name}: not among {list(stored)}, or longer than the field the board reads")
        orders[port.name] = order_of(to_int(value, port.exponent, bits[port.name]), *stored[port.name])
        if orders[port.name] is None:
            raise ValueError(f"{port.name}: ESP-PPQ stored values for model->test() other than the simulation's")
    for into, back in zip(ins[1:], outs[1:], strict=True):
        if into.exponent != back.exponent or bits[into.name] != bits[back.name]:
            raise ValueError(f"{into.name} goes in on another grid than {back.name} comes back on")

    def laid(port, value) -> bytes:
        values = to_int(value, port.exponent, bits[port.name]).transpose(orders[port.name])
        return np.ascontiguousarray(values).astype(values.dtype.newbyteorder("<")).tobytes()

    head = HEAD.pack(MAGIC, len(mags), len(ports))
    head += b"".join(PORT.pack(p.name.encode("ascii"), v.size, bits[p.name], p.exponent) for p, v in ports)
    body = b""
    for (x, _, _), outputs in zip(fed, got, strict=True):
        chunk = laid(ins[0], x) + b"".join(laid(p, v) for p, v in zip(outs, outputs, strict=True))
        body += chunk + b"\0" * (-len(chunk) % 4)
    flags = pack_models.IN_FLASH if in_flash else 0
    window = model.window(run / quant.MODEL_FILE)
    entries = [
        pack_models.Entry(ENTRY, "espdl", espdl.read_bytes(), flags),
        pack_models.Entry(quant.DEPLOYED, "espdl", espdl.read_bytes(), flags),
        pack_models.Entry(quant.DEPLOYED, "weights", window.astype("<f4").tobytes()),
    ]
    for k, (index, name) in enumerate(cut_points(graph, cfg["probe"]["cuts"])):
        cut = truncated(graph, name)
        for unread in [n for n, v in cut.inputs.items() if not v.dest_ops]:
            cut.inputs.pop(unread)
        test = tuple(dict(zip(model.INPUTS, first, strict=True))[n] for n in cut.inputs)
        with esp_ppq_patches.applied(patches):
            part = export_espdl.export(
                cut,
                folder / f"{CUT_ENTRY.format(k)}.espdl",
                test_input=test,
                int16_lut_step=export_espdl.NO_INT16_TABLES,
            )
        entries.append(pack_models.Entry(CUT_ENTRY.format(k), "espdl", part.read_bytes(), flags))
        print(f"{CUT_ENTRY.format(k)}: op {index}, {name}, {part.stat().st_size} bytes of .espdl")
    out.mkdir(parents=True, exist_ok=True)
    image = out / MODELS_FILE
    image.write_bytes(pack_models.pack(entries))
    record = out / STREAMS_FILE
    record.write_bytes(head + body + pcm_section(cfg, sim, window, pcm))
    print(f"{ENTRY}: {espdl.stat().st_size} bytes of .espdl, {len(mags)} chunks of {kind} streamed")
    return image, record


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--run", type=Path, required=True, help="a run of python -m srpipe.tasks.vad.quant import")
    parser.add_argument("--row", required=True, help="<input>/<row> of the run's int8 ladders, or timing")
    parser.add_argument("--cuts", type=int, help="cuts of the graph in the image; probe.cuts otherwise")
    parser.add_argument("--chunks", type=int, help="chunks streamed; probe.chunks otherwise")
    parser.add_argument("--workers", type=int, default=4, help="processes simulating the drawn sessions")
    parser.add_argument("--in-flash", action="store_true", help="the graphs left in flash, PSRAM holding the tensors")
    parser.add_argument("--out", type=Path, default=PROBE_DIR)
    args = parser.parse_args(argv)
    cfg = load_yaml(quant.CONFIG)
    if args.cuts is not None:
        cfg = cfg | {"probe": cfg["probe"] | {"cuts": args.cuts}}
    kind = args.row.split("/")[0] if "/" in args.row else cfg["quant"]["input"]
    (session, *_) = quant.drawn_sessions(cfg, args.run, data_paths(), quant.ROWS, args.workers)
    mags = silero_front.stream(quant.heard_samples(session, kind), model.window(args.run / quant.MODEL_FILE))
    span = loudest(mags, args.chunks or cfg["probe"]["chunks"])
    samples = slice(span.start * silero_front.CHUNK_SAMPLES, span.stop * silero_front.CHUNK_SAMPLES)
    pcm = session.clean[samples] if kind == "post_agc" else None
    for path in probe(cfg, args.run, args.row, args.out, mags[span], kind, args.in_flash, pcm):
        print(f"{path}: {path.stat().st_size} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
