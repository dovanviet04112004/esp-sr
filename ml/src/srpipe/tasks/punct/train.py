"""Train the punctuation net of KEHOACH 3.21 on TED's spoken Vietnamese, from dragonSwing/vibert-capu.

A window runs over several sentences, its first word anywhere in one, some of its words dropped, doubled or swapped as
the recogniser errs. val is scored every train.eval_every steps as the service reads a note, and the best step is kept.
Ctrl-C or SIGTERM stops at the next step with the best so far.
Run: python -m srpipe.tasks.punct.train [--set KEY=VALUE ...]"""

from __future__ import annotations

import argparse
import random
import time
from itertools import accumulate
from pathlib import Path

import torch
import yaml
from torch.nn import functional

from srpipe.core.config import apply_overrides, data_paths, load_yaml
from srpipe.core.logger import get_logger
from srpipe.core.run_dir import create_run_dir, pause_asked
from srpipe.core.seed import seed_everything
from srpipe.subtitle.punct import spans
from srpipe.subtitle.tokens import WordPieces
from srpipe.tasks import punct
from srpipe.tasks.punct import data
from srpipe.tasks.punct.model import PunctNet, from_gector

LOG = get_logger(__name__)
IGNORED = -100  # no label: a later piece, or a swapped word


class Windows:
    """Random training windows over lines joined in their order, each a pure function of its seed."""

    def __init__(self, lines: list[data.Line], pieces: WordPieces, cfg: dict) -> None:
        self.words = [w for x in lines for w in x.words]
        self.marks = [m for x in lines for m in x.marks]
        self.cases = [c for x in lines for c in x.cases]
        self.starts = [0, *accumulate(len(x.words) for x in lines)]
        self.starts = [s for s, t in zip(self.starts, self.starts[1:], strict=False) if t > s]
        self.pieces, self.cfg = pieces, cfg
        self.vocabulary = sorted(set(self.words))

    def draw(self, rng: random.Random) -> tuple[list[int], list[int], list[int]]:
        spec = self.cfg["train"]
        size = rng.randint(*spec["words"])
        at = rng.choice(self.starts)
        if rng.random() < spec["mid_sentence"]:
            at += rng.randrange(size)
        at = max(0, min(at, len(self.words) - size))
        words, marks, cases = [], [], []
        for k in range(at, at + size):
            mark, case = self.marks[k], self.cases[k]
            fate = rng.random() / spec["noise"]
            if fate < 1 / 3 and words and not mark:
                continue  # dropped
            word = rng.choice(self.vocabulary) if 1 / 3 <= fate < 2 / 3 else self.words[k]
            words.append(word)
            marks.append(mark)
            cases.append(IGNORED if word != self.words[k] else case)
            if 2 / 3 <= fate < 1:
                words.append(word)
                marks.append(mark)
                cases.append(case)
                marks[-2] = 0  # doubled: the mark follows the second
        ids, firsts = self.pieces.window(words, self.cfg["model"]["pieces_max"])
        mark_row, case_row = [IGNORED] * len(ids), [IGNORED] * len(ids)
        for at_piece, mark, case in zip(firsts, marks, cases, strict=False):
            mark_row[at_piece], case_row[at_piece] = mark, case
        return ids, mark_row, case_row


def batch_of(windows: Windows, seed: int, size: int, device: torch.device) -> tuple[torch.Tensor, ...]:
    rng = random.Random(seed)
    rows = [windows.draw(rng) for _ in range(size)]
    longest = max(len(ids) for ids, _, _ in rows)
    ids = torch.zeros(size, longest, dtype=torch.long)
    marks, cases = (torch.full((size, longest), IGNORED) for _ in range(2))
    for k, (row, mark, case) in enumerate(rows):
        ids[k, : len(row)] = torch.tensor(row)
        marks[k, : len(row)], cases[k, : len(row)] = torch.tensor(mark), torch.tensor(case)
    mask = torch.arange(longest) < torch.tensor([[len(r[0])] for r in rows])
    return tuple(x.to(device, non_blocking=True) for x in (ids, mask.long(), marks, cases))


def label(net: PunctNet, pieces: WordPieces, words: list[str], cfg: dict) -> tuple[list[int], list[int]]:
    """A mark and a case for every word, in the windows the asr service reads (srpipe.subtitle.punct.spans)."""
    spec, device = cfg["model"], next(net.parameters()).device
    marks, cases = [], []
    for taken, keep in spans(len(words), spec["window_words"], spec["overlap_words"]):
        window = words[taken]
        ids, firsts = pieces.window(window, spec["pieces_max"])
        row = torch.tensor([ids], device=device)
        with torch.autocast(device.type, enabled=device.type == "cuda"):
            mark_logits, case_logits = net(row, torch.ones_like(row))
        here = torch.tensor(firsts, device=device)
        for out, logits in ((marks, mark_logits), (cases, case_logits)):
            said = logits[0, here].argmax(-1).tolist()
            out += (said + [0] * (len(window) - len(said)))[keep]
    return marks, cases


def evaluate(net: PunctNet, pieces: WordPieces, lines: list[data.Line], cfg: dict) -> dict:
    """Score the net over lines joined into passages of several sentences, as the asr service reads a note."""
    net.eval()
    score = punct.Score()
    with torch.no_grad():
        for line in lines:
            score.add(line.marks, line.cases, *label(net, pieces, line.words, cfg))
    net.train()
    return score.figures()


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
    folder = paths["processed"] / punct.BRANCH / cfg["split"]["version"]
    cache = punct.cache_dir(paths)
    pieces = WordPieces(cache / "vocab.txt")
    splits = paths["splits"] / punct.BRANCH / cfg["split"]["version"]
    run = create_run_dir(paths["artifacts"], punct.BRANCH, cfg, sorted(splits.iterdir()))
    LOG.info("%s on %s", run, device)
    windows = Windows(data.load(folder / "train.jsonl"), pieces, cfg)
    val = joined(data.load(folder / "val.jsonl"), spec["val_words"])[:: spec["val_stride"]]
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
    history = [{"step": 0, **evaluate(net, pieces, val, cfg)}]
    LOG.info("start: val %s", history[0]["value"])
    best, began = history[0]["value"], time.perf_counter()
    torch.save(net.state_dict(), run / "model.pt")
    with pause_asked() as asked:
        for step in range(spec["steps"]):
            ids, mask, marks, cases = batch_of(windows, hash((spec["seed"], step)), spec["batch"], device)
            with torch.autocast(device.type, enabled=device.type == "cuda"):
                said = zip(net(ids, mask), (marks, cases), strict=True)
                loss = sum(
                    functional.cross_entropy(logits.flatten(0, 1).float(), want.flatten(), ignore_index=IGNORED)
                    for logits, want in said
                )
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
                figures = evaluate(net, pieces, val, cfg)
                history.append({"step": done, "loss": round(loss.item(), 4), **figures})
                if figures["value"] > best:
                    best = figures["value"]
                    torch.save(net.state_dict(), run / "model.pt")
                (run / "metrics.yaml").write_text(
                    yaml.safe_dump({"val_best": best, "history": history}), encoding="utf-8"
                )
                LOG.info(
                    "step %d val %.4f, sentence ends %.4f, commas %.4f, questions %.4f, names %.4f",
                    done,
                    figures["value"],
                    *(figures[k]["f1"] for k in ("sentence_end", "comma", "question", "name")),
                )
                if asked():
                    break
    print(run)
    return run


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--set", dest="overrides", action="append", default=[], metavar="KEY=VALUE")
    args = parser.parse_args(argv)
    train(apply_overrides(load_yaml(punct.CONFIG), args.overrides), data_paths())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
