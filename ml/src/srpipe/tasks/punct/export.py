"""A punctuation run as the asr service runs it (KEHOACH 3.21): what silences and lengths say fitted beside the net, and
the net as int8 ONNX held to its float on test, with the pieces and the compounds in <run>/service under meta.json.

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
from srpipe.subtitle.cues import Splitter
from srpipe.subtitle.tokens import WordPieces
from srpipe.tasks import punct
from srpipe.tasks.punct import data, habits, heard, human_cues
from srpipe.tasks.punct.model import PunctNet
from srpipe.tasks.punct.train import reader

LOG = get_logger(__name__)
OPSET = 17
F1_LOST_MAX = 0.005  # the most int8 may cost a figure on test
THREADS = 4
HEARD_TEST = 5  # one marked clip in so many scores the fit


def marks_scored(read: habits.Read, lines: list[data.Line]) -> dict:
    """The figures of the marks and cases over the test passages, text alone."""
    score = punct.Score()
    for line in lines:
        said = read(line.words)
        marks = punct.closed(said.marks.argmax(-1).tolist())
        score.add(line.marks, line.cases, marks, said.cases.argmax(-1).tolist())
    return score.figures()


def fit(read: habits.Read, cfg: dict, paths: dict) -> tuple[dict, dict]:
    """The tables meta.json carries, and what they gain on the marked clips kept from the fit."""
    clips = {
        kind: [habits.Clip(clip, read(clip.words)) for clip in heard.load(heard.path_of(cfg, paths, kind))]
        for kind in heard.KINDS
    }
    LOG.info("%s clips read", {kind: len(found) for kind, found in clips.items()})
    kept = clips["marked"][::HEARD_TEST]
    learned = [clip for k, clip in enumerate(clips["marked"]) if k % HEARD_TEST] + clips["long"]
    curves = habits.mark_curves(learned)
    people = human_cues.load(human_cues.folder_of(cfg, paths) / "val.jsonl")
    said = habits.fitted(learned, [habits.subtitled(doc, read) for doc in people])
    scored = {"text_alone": habits.marks_heard(kept, {}), "with_silences": habits.marks_heard(kept, curves)}
    gain = {name: {key: figures[key] for key in ("stop", "comma")} for name, figures in scored.items()}
    LOG.info("any mark on heard speech, F1: %s", {name: kinds["stop"]["f1"] for name, kinds in gain.items()})
    tables = {"silence": {mark: [list(point) for point in c] for mark, c in curves.items()}}
    return tables | {"habits": habits.plain(said)}, {"heard": gain}


def held(figures: dict) -> dict[str, float]:
    """The F1s int8 is held to: the marks together, where sentences end and where cues do; test has too few questions to
    tell three of them from chance."""
    return {"marks": figures["value"], "ends": figures["sentence_end"]["f1"], "cuts": figures["cuts"]["all"]["f1"]}


def to_onnx(net: PunctNet, path: Path) -> None:
    sample = torch.ones(1, 8, dtype=torch.long)
    names = ["marks", "cases", "cuts"]
    torch.onnx.export(
        net, (sample, sample), path, input_names=["ids", "mask"], output_names=names,
        dynamic_axes={name: {0: "batch", 1: "pieces"} for name in ("ids", "mask", *names)},
        opset_version=OPSET, dynamo=False,
    )  # fmt: skip


def export(run: Path, paths: dict) -> Path:
    import onnxruntime.quantization as quantization

    cfg = load_yaml(run / "config.resolved.yaml")
    marked, cache = paths["processed"] / punct.BRANCH / cfg["split"]["version"], punct.cache_dir(paths)
    pieces = WordPieces(cache / "vocab.txt")
    net = PunctNet(pieces.size, dropout=0.0)
    net.load_state_dict(torch.load(run / "model.pt", map_location="cpu", mmap=True, weights_only=True))
    net.eval()
    read = reader(net, pieces, cfg)
    tables, report = fit(read, cfg, paths)
    out = run / "service"
    out.mkdir(exist_ok=True)
    float_path = run / "punct.float.onnx"
    to_onnx(net, float_path)
    quantization.quantize_dynamic(
        float_path, out / runtime.MODEL, op_types_to_quantize=["MatMul", "Gather"], per_channel=True,
        weight_type=quantization.QuantType.QInt8, extra_options={"MatMulConstBOnly": True},
    )  # fmt: skip
    shutil.copyfile(cache / "vocab.txt", out / "vocab.txt")
    shutil.copyfile(marked / runtime.COMPOUNDS, out / runtime.COMPOUNDS)
    files = (runtime.MODEL, "vocab.txt", runtime.COMPOUNDS)
    meta = {
        "run": run.name,
        "marks": list(punct.MARKS),
        "cases": list(punct.CASES),
        "model": cfg["model"],
        **tables,
        "sha256": {name: hashlib.sha256((out / name).read_bytes()).hexdigest() for name in files},
    }
    (out / runtime.META).write_text(json.dumps(meta, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    service = runtime.Punctuator(out, THREADS)
    splitter = Splitter(service.habits, service.compounds)
    passages = data.load(marked / "test_passages.jsonl")
    people = human_cues.load(human_cues.folder_of(cfg, paths) / "test.jsonl")
    for name, say in (("float", read), ("int8", service.read)):
        began = time.perf_counter()
        figures = marks_scored(say, passages)
        ms = 1000 * (time.perf_counter() - began) / len(passages)
        cuts = habits.cuts_scored([habits.subtitled(doc, say) for doc in people], splitter)
        report[name] = figures | {"cuts": cuts, "ms_a_passage": round(ms, 1)}
        LOG.info("%s: marks %.4f, cuts %.4f, inside a sentence %.4f, %.0f ms a passage", name, figures["value"],
                 cuts["all"]["f1"], cuts["inside"]["f1"], ms)  # fmt: skip
    (run / "service.yaml").write_text(yaml.safe_dump(report | {"threads": THREADS}), encoding="utf-8")
    lost = {key: held(report["float"])[key] - held(report["int8"])[key] for key in held(report["float"])}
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
