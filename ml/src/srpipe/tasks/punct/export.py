"""A punctuation run as the asr service runs it (KEHOACH 3.21): int8 ONNX held to its float on test, beside the pieces
and the compounds, in <run>/service with meta.json's sha256s.

python -m srpipe.tasks.punct.export <run>"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import time
from pathlib import Path

import torch
import yaml

from srpipe.core.config import data_paths, load_yaml
from srpipe.core.logger import get_logger
from srpipe.subtitle import punct as runtime
from srpipe.subtitle.tokens import WordPieces
from srpipe.tasks import punct
from srpipe.tasks.punct import data
from srpipe.tasks.punct.model import PunctNet
from srpipe.tasks.punct.train import label

LOG = get_logger(__name__)
OPSET = 17
F1_LOST_MAX = 0.005  # int8 may cost each of these on test at most this much
HELD = ("sentence_end", "comma", "question", "name")
THREADS = 4


def score(read, lines: list[data.Line]) -> dict:
    """The figures of read, words to indices of marks and cases, over the test passages."""
    total = punct.Score()
    for line in lines:
        total.add(line.marks, line.cases, *read(line.words))
    return total.figures()


def export(run: Path, paths: dict) -> Path:
    import onnxruntime.quantization as quantization

    cfg = load_yaml(run / "config.resolved.yaml")
    folder, cache = paths["processed"] / punct.BRANCH / cfg["split"]["version"], punct.cache_dir(paths)
    pieces = WordPieces(cache / "vocab.txt")
    net = PunctNet(pieces.size, dropout=0.0)
    net.load_state_dict(torch.load(run / "model.pt", map_location="cpu", mmap=True, weights_only=True))
    net.eval()
    out = run / "service"
    out.mkdir(exist_ok=True)
    float_path = run / "punct.float.onnx"
    sample = torch.ones(1, 8, dtype=torch.long)
    torch.onnx.export(
        net, (sample, sample), float_path, input_names=["ids", "mask"], output_names=["marks", "cases"],
        dynamic_axes={name: {0: "batch", 1: "pieces"} for name in ("ids", "mask", "marks", "cases")},
        opset_version=OPSET, dynamo=False,
    )  # fmt: skip
    quantization.quantize_dynamic(
        float_path, out / runtime.MODEL, op_types_to_quantize=["MatMul", "Gather"], per_channel=True,
        weight_type=quantization.QuantType.QInt8, extra_options={"MatMulConstBOnly": True},
    )  # fmt: skip
    shutil.copyfile(cache / "vocab.txt", out / "vocab.txt")
    shutil.copyfile(folder / data.COMPOUNDS, out / data.COMPOUNDS)
    files = (runtime.MODEL, "vocab.txt", data.COMPOUNDS)
    meta = {
        "run": run.name,
        "marks": list(punct.MARKS),
        "cases": list(punct.CASES),
        **cfg["model"],
        "sha256": {name: hashlib.sha256((out / name).read_bytes()).hexdigest() for name in files},
    }
    (out / runtime.META).write_text(json.dumps(meta, indent=1) + "\n", encoding="utf-8")
    lines = data.load(folder / "test_passages.jsonl")
    with torch.no_grad():
        float_figures = score(lambda words: label(net, pieces, words, cfg), lines)
    service = runtime.Punctuator(out, THREADS)
    began = time.perf_counter()
    int8_figures = score(
        lambda words: tuple([labels.index(x) for x in said] for labels, said in
                            zip((punct.MARKS, punct.CASES), service.labels(words), strict=True)),
        lines,
    )  # fmt: skip
    ms = 1000 * (time.perf_counter() - began) / len(lines)
    report = {"float": float_figures, "int8": int8_figures, "int8_ms_a_passage": round(ms, 1), "threads": THREADS}
    (run / "service.yaml").write_text(yaml.safe_dump(report), encoding="utf-8")
    lost = {k: float_figures[k]["f1"] - int8_figures[k]["f1"] for k in HELD}
    LOG.info("float %s, int8 %s, %.0f ms a passage", float_figures["value"], int8_figures["value"], ms)
    if max(lost.values()) > F1_LOST_MAX:
        raise SystemExit(f"int8 costs more than {F1_LOST_MAX} F1: {lost}")
    print(out)
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("run", type=Path)
    args = parser.parse_args(argv)
    export(args.run.resolve(), data_paths())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
