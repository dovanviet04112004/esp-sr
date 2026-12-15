"""Train the punctuation net of KEHOACH 3.21 from dragonSwing/vibert-capu: marks and capitals on TED's spoken
Vietnamese, cue ends on people's own cues, a step from one corpus or the other.
A window runs over several sentences, some of its words dropped, doubled or swapped as the recogniser errs. val is
scored every train.eval_every steps as the service reads a note, and the best step is kept; Ctrl-C or SIGTERM stops at
the next step with the best so far. Run: python -m srpipe.tasks.punct.train [--set KEY=VALUE ...]"""

from __future__ import annotations

import argparse
import random
import time
from bisect import bisect_right
from pathlib import Path

import numpy as np
import torch
import yaml
from torch.nn import functional

from srpipe.core.config import apply_overrides, data_paths, load_yaml
from srpipe.core.logger import get_logger
from srpipe.core.run_dir import create_run_dir, pause_asked
from srpipe.core.seed import seed_everything
from srpipe.subtitle.punct import Reading, read
from srpipe.subtitle.tokens import WordPieces
from srpipe.tasks import punct
from srpipe.tasks.punct import data, human_cues
from srpipe.tasks.punct.model import PunctNet, from_gector

LOG = get_logger(__name__)
SCORED = ("sentence_end", "comma", "question", "name")


class Windows:
    """Random training windows over labelled words in their order, each a pure function of its seed."""

    def __init__(
        self, words: list[str], starts: list[int], labels: list[list[int]], pieces: WordPieces, cfg: dict
    ) -> None:
        """labels: a label of every word for each thing learned, the first one what stands after the word, the others
        how the word itself is written; starts: where a sentence or a cue opens."""
        self.words, self.starts, self.labels, self.pieces, self.cfg = words, starts, labels, pieces, cfg
        self.vocabulary = sorted(set(words))

    @classmethod
    def of_lines(cls, lines: list[data.Line], pieces: WordPieces, cfg: dict) -> Windows:
        lines = [line for line in lines if line.words]
        starts = np.cumsum([0, *(len(line.words) for line in lines[:-1])]).tolist()
        marks, cases = [v for line in lines for v in line.marks], [v for line in lines for v in line.cases]
        return cls([w for line in lines for w in line.words], starts, [marks, cases], pieces, cfg)

    @classmethod
    def of_documents(cls, docs: list[human_cues.Document], pieces: WordPieces, cfg: dict) -> Windows:
        ends = [end for doc in docs for end in doc.ends()]
        starts = [0, *(k + 1 for k, end in enumerate(ends[:-1]) if end)]
        return cls([w for doc in docs for w in doc.words()], starts, [ends], pieces, cfg)

    def draw(self, rng: random.Random) -> tuple[list[int], list[list[int]]]:
        """Piece ids of one window, and a row a label: at each word's first piece its label, UNKNOWN elsewhere."""
        spec = self.cfg["train"]
        size = rng.randint(*spec["words"])
        at = rng.choice(self.starts)
        if rng.random() < spec["mid_sentence"]:
            at += rng.randrange(size)
        at = max(0, min(at, len(self.words) - size))
        stop = at + size
        if rng.random() < spec["whole_end"]:
            # A recording ends where its last sentence does, not where a window runs out.
            whole = self.starts[bisect_right(self.starts, stop) - 1]
            stop = whole if whole - at >= spec["words"][0] // 2 else stop
        words, rows = [], [[] for _ in self.labels]
        for k in range(at, stop):
            after, *own = (label[k] for label in self.labels)
            fate = rng.random() / spec["noise"]
            if fate < 1 / 3 and words and not after:
                continue  # dropped
            swapped = 1 / 3 <= fate < 2 / 3
            words.append(rng.choice(self.vocabulary) if swapped else self.words[k])
            for row, label in zip(rows, (after, *own), strict=True):
                row.append(label)
            if swapped:
                for row in rows[1:]:
                    row[-1] = punct.UNKNOWN
            if 2 / 3 <= fate < 1:
                words.append(words[-1])
                rows[0][-1] = 0  # doubled: what follows the word follows the second
                for row, label in zip(rows, (after, *own), strict=True):
                    row.append(label)
        ids, firsts = self.pieces.window(words, self.cfg["model"]["pieces_max"])
        placed = [[punct.UNKNOWN] * len(ids) for _ in rows]
        for out, row in zip(placed, rows, strict=True):
            for at_piece, label in zip(firsts, row, strict=False):
                out[at_piece] = label
        return ids, placed


def batch_of(windows: Windows, seed: int, size: int, device: torch.device) -> tuple[torch.Tensor, ...]:
    """Piece ids, their padding mask and one tensor a label, of size windows drawn by seed."""
    rng = random.Random(seed)
    drawn = [windows.draw(rng) for _ in range(size)]
    longest = max(len(ids) for ids, _ in drawn)
    ids = torch.zeros(size, longest, dtype=torch.long)
    labels = [torch.full((size, longest), punct.UNKNOWN) for _ in windows.labels]
    for k, (row, placed) in enumerate(drawn):
        ids[k, : len(row)] = torch.tensor(row)
        for label, values in zip(labels, placed, strict=True):
            label[k, : len(values)] = torch.tensor(values)
    mask = torch.arange(longest) < torch.tensor([[len(row)] for row, _ in drawn])
    return tuple(x.to(device, non_blocking=True) for x in (ids, mask.long(), *labels))


def loss_of(net: PunctNet, batch: tuple[torch.Tensor, ...]) -> torch.Tensor:
    """What a step learns from: marks and cases where a batch has both labels, cuts where it has one."""
    ids, mask, *wanted = batch
    marks, cases, cuts = (out.flatten(0, 1).float() for out in net(ids, mask))
    if len(wanted) == 1:
        want = wanted[0].flatten()
        told = want != punct.UNKNOWN
        return functional.binary_cross_entropy_with_logits(cuts[told], want[told].float())
    return sum(
        functional.cross_entropy(logits, want.flatten(), ignore_index=punct.UNKNOWN)
        for logits, want in zip((marks, cases), wanted, strict=True)
    )


def reader(net: PunctNet, pieces: WordPieces, cfg: dict):
    """words -> Reading by the net as it stands, in the windows the asr service reads."""
    device = next(net.parameters()).device

    def run(ids: list[int]) -> tuple[np.ndarray, ...]:
        row = torch.tensor([ids], device=device)
        with torch.no_grad(), torch.autocast(device.type, enabled=device.type == "cuda"):
            return tuple(out[0].float().cpu().numpy() for out in net(row, torch.ones_like(row)))

    def words_read(words: list[str]) -> Reading:
        return read(words, pieces, cfg["model"], run)

    return words_read


def best_f1(odds: np.ndarray, cut: np.ndarray) -> float:
    """F1 of cutting wherever the log-odds pass the threshold that suits them best, no length looked at."""
    order = np.argsort(-odds)
    hits = np.cumsum(cut[order])
    return float(np.max(2 * hits / (np.arange(1, len(odds) + 1) + cut.sum())))


def evaluate(net: PunctNet, pieces: WordPieces, lines: list[data.Line], docs: list, cfg: dict) -> dict:
    """The net over passages of several sentences and over whole subtitled documents, as the asr service reads a note;
    value, the number a run is chosen by, is the mean F1 of SCORED and of the cuts."""
    net.eval()
    say, score = reader(net, pieces, cfg), punct.Score()
    for line in lines:
        said = say(line.words)
        marks = punct.closed(said.marks.argmax(-1).tolist())
        score.add(line.marks, line.cases, marks, said.cases.argmax(-1).tolist())
    odds = np.concatenate([say(doc.words()).cuts for doc in docs])
    cuts = best_f1(odds, np.concatenate([doc.ends() for doc in docs]))
    net.train()
    figures = score.figures()
    value = (len(SCORED) * score.value() + cuts) / (len(SCORED) + 1)
    return figures | {"marks": figures["value"], "value": round(value, 4), "cut": {"f1": round(cuts, 4)}}


def joined(lines: list[data.Line], words: int) -> list[data.Line]:
    """Consecutive lines joined into passages of at least words words, to be read as a note is."""
    out, held = [], data.Line([], [], [])
    for line in lines:
        held = data.Line(held.words + line.words, held.marks + line.marks, held.cases + line.cases)
        if len(held.words) >= words:
            out.append(held)
            held = data.Line([], [], [])
    return out


def train(cfg: dict, paths: dict) -> Path:
    spec = cfg["train"]
    seed_everything(spec["seed"])
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    marked, people = paths["processed"] / punct.BRANCH / cfg["split"]["version"], human_cues.folder_of(cfg, paths)
    cache = punct.cache_dir(paths)
    pieces = WordPieces(cache / "vocab.txt")
    splits = [paths["splits"] / punct.BRANCH / cfg[name]["version"] for name in ("split", "cues")]
    held = [path for folder in splits for path in sorted(folder.iterdir())]
    run = create_run_dir(paths["artifacts"], punct.BRANCH, cfg, held)
    LOG.info("%s on %s", run, device)
    lines = Windows.of_lines(data.load(marked / "train.jsonl"), pieces, cfg)
    cues = Windows.of_documents(human_cues.load(people / "train.jsonl"), pieces, cfg)
    val = joined(data.load(marked / "val.jsonl"), spec["val_words"])[:: spec["val_stride"]]
    val_docs = human_cues.load(people / "val.jsonl")
    net = from_gector(cache / "init.bin", spec["dropout"]).to(device)
    heads = [p for name, p in net.named_parameters() if name.split(".")[0].endswith("_head")]
    body = [p for name, p in net.named_parameters() if not name.split(".")[0].endswith("_head")]
    optimizer = torch.optim.AdamW(
        [{"params": body, "lr": spec["learning_rate"]}, {"params": heads, "lr": spec["head_learning_rate"]}],
        weight_decay=spec["weight_decay"],
    )
    warmup = max(1, round(spec["warmup_share"] * spec["steps"]))

    def share(step: int) -> float:
        return min(1.0, (step + 1) / warmup) * max(0.0, (spec["steps"] - step) / spec["steps"])

    schedule = torch.optim.lr_scheduler.LambdaLR(optimizer, share)
    scaler = torch.amp.GradScaler(device.type, enabled=device.type == "cuda")
    history = [{"step": 0, **evaluate(net, pieces, val, val_docs, cfg)}]
    LOG.info("start: val %s", figures_line(history[0]))
    best, began = history[0]["value"], time.perf_counter()
    torch.save(net.state_dict(), run / "model.pt")
    with pause_asked() as asked:
        for step in range(spec["steps"]):
            source = cues if random.Random(f"{spec['seed']} {step}").random() < spec["cuts_share"] else lines
            batch = batch_of(source, hash((spec["seed"], step)), spec["batch"], device)
            with torch.autocast(device.type, enabled=device.type == "cuda"):
                loss = loss_of(net, batch)
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(net.parameters(), spec["clip_norm"])
            scaler.step(optimizer)
            scaler.update()
            optimizer.zero_grad(set_to_none=True)
            schedule.step()
            done = step + 1
            if done % 200 == 0:
                LOG.info("step %d loss %.4f %.1f steps/s", done, loss.item(), done / (time.perf_counter() - began))
            if done % spec["eval_every"] == 0 or done == spec["steps"] or asked():
                figures = evaluate(net, pieces, val, val_docs, cfg)
                history.append({"step": done, "loss": round(loss.item(), 4), **figures})
                if figures["value"] > best:
                    best = figures["value"]
                    torch.save(net.state_dict(), run / "model.pt")
                (run / "metrics.yaml").write_text(
                    yaml.safe_dump({"val_best": best, "history": history}), encoding="utf-8"
                )
                LOG.info("step %d val %s", done, figures_line(figures))
                if asked():
                    break
    print(run)
    return run


def figures_line(figures: dict) -> str:
    named = zip(("sentence ends", "commas", "questions", "names", "cuts"), (*SCORED, "cut"), strict=True)
    return f"{figures['value']:.4f}, " + ", ".join(f"{name} {figures[key]['f1']:.4f}" for name, key in named)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--set", dest="overrides", action="append", default=[], metavar="KEY=VALUE")
    args = parser.parse_args(argv)
    train(apply_overrides(load_yaml(punct.CONFIG), args.overrides), data_paths())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
