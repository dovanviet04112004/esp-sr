"""Train the wake TCN on board-simulated log-mel (E11-T11, KEHOACH 3.11) and write a run directory.

Windows around a positive's end, a hard near miss, a negative sentence's onset, noise alone or a negative, at fixed
shares per batch; per-hop BCE past the warm-up plus a CTC side task; the threshold keeps the false accepts on speech
and on val_noise within the target; the last weights are kept. Run: python -m srpipe.tasks.wake.train"""

from __future__ import annotations

import argparse
import json
import math
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import torch
import yaml
from torch import nn
from torch.nn import functional
from torch.optim.swa_utils import AveragedModel, get_ema_multi_avg_fn

from srpipe.core.config import apply_overrides, data_paths, device_of, load_yaml
from srpipe.core.logger import metric_line, progress_line, row_line
from srpipe.core.run_dir import create_run_dir
from srpipe.core.seed import seed_everything
from srpipe.dsp.spec.mel import hz_to_mel, mel_to_hz
from srpipe.generated import grid
from srpipe.lang import g2p
from srpipe.tasks.wake import CONFIG
from srpipe.tasks.wake.data import (
    APP_SETS,
    BOARD_HARD_SET,
    BOARD_SET,
    F0_TABLE,
    HOPS_PER_S,
    IGNORED,
    LOUD_NAT,
    Shard,
    board_built_as,
    board_rows,
    label_hops,
    load_set,
    public_items,
    read_units,
    set_folder,
)
from srpipe.tasks.wake.eval import Sweep, checkpoint, held, held_sweep, operating_point, sweep
from srpipe.tasks.wake.model.tcn import Tcn

# Per processed file: whether every item says the wake word, and the dtype its features are held in.
SETS = {
    "train_pos": (True, "float16"),
    "train_neg": (False, "float16"),
    "train_hard": (False, "float16"),
    "val_pos": (True, "float32"),
    "val_neg": (False, "float32"),
    "val_hard": (False, "float32"),
    "test_neg": (False, "float32"),
    "train_noise": (False, "float16"),
    "val_noise": (False, "float32"),
}
OPTIONAL = ("train_hard", "val_hard", "train_noise", "val_noise")  # wake/v1 has none
TILT_PIVOT_HZ = 1000.0  # word_tilt_db turns the spectrum about here
PEAK_MARGIN = 1e-6  # a peak is held this far off 0 and 1 under its log
EDGE_HOPS = 3  # hops a removed syllable takes with it on its outer side
DB_PER_NAT = 10.0 / math.log(10.0)


def role_sets(sets: dict[str, list[Shard]], role: str) -> tuple[list[Shard], list[Shard], list[Shard]]:
    """A role's positives, negatives and hard negatives, web dataset clips among them (KEHOACH 3.11)."""

    def of(*names: str) -> list[Shard]:
        return [shard for name in names for shard in sets.get(name, [])]

    return (
        of(f"{role}_pos", f"{role}_app_pos"),
        of(f"{role}_neg", f"{role}_app_neg"),
        of(f"{role}_hard", f"{role}_app_hard"),
    )


def ahead[T](draw: Callable[[], T], count: int) -> Iterator[T]:
    """count results of draw, in order, each drawn on one other thread while the caller still uses the one before:
    the GPU steps while the CPU cuts the next batch, and draw's random stream runs as a plain loop would run it."""
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(draw)
        for k in range(count):
            result = pending.result()
            if k + 1 < count:
                pending = pool.submit(draw)
            yield result


def band_stats(shards: list[Shard]) -> tuple[np.ndarray, np.ndarray]:
    """Mean and standard deviation of every band over the training hops, in float64 before they are stored."""
    total, square, count = 0.0, 0.0, 0
    for shard in shards:
        x = shard.features.astype(np.float64)
        total, square, count = total + x.sum(axis=0), square + (x * x).sum(axis=0), count + len(x)
    mean = total / count
    return mean.astype(np.float32), np.sqrt(square / count - mean * mean).astype(np.float32)


def pitch_weights(f0_hz: list[float | None], spec: dict) -> np.ndarray:
    """Draw probabilities that give items of these F0s the log-normal of spec (median_hz, spread_st): the target density
    over the items' own by semitone bins, capped at max_weight times the mean; an item without F0 weighs the mean."""
    st = np.array([12.0 * math.log2(hz / spec["median_hz"]) if hz else np.nan for hz in f0_hz])
    voiced = ~np.isnan(st)
    weights = np.ones(len(st))
    if voiced.any():
        edges = np.arange(math.floor(st[voiced].min()), math.ceil(st[voiced].max()) + 1.0)
        counts, _ = np.histogram(st[voiced], edges)
        own = counts[np.clip(np.digitize(st[voiced], edges) - 1, 0, len(counts) - 1)]
        weights[voiced] = np.exp(-0.5 * (st[voiced] / spec["spread_st"]) ** 2) / own
        weights[voiced] /= weights[voiced].mean()
    weights = np.minimum(weights, spec["max_weight"])
    return weights / weights.sum()


class Windows:
    """Examples of window_hops hops: one that holds a positive's whole label past the warm-up, one over a hard near miss
    or, in parts.share of them, a positive with one syllable gone, one ending in the first onset_s of a negative
    sentence's speech, one anywhere in noise alone, or one anywhere in a negative; talk_share of the words follow other
    talk. Words are changed by word and drawn by pitch_weights, noise alone and the negatives are changed as words are
    under noise_changed and speech_changed (KEHOACH 3.11)."""

    def __init__(
        self,
        positives: list[Shard],
        negatives: list[Shard],
        cfg: dict,
        rng: np.random.Generator,
        hard: list[Shard] | None = None,
        f0_hz: dict[str, float | None] | None = None,
        noise: list[Shard] | None = None,
    ) -> None:
        self.cfg, self.rng = cfg["train"], rng
        self.positives, self.negatives, self.hard, self.noise = positives, negatives, hard or [], noise or []
        self.before, self.after = label_hops(self.cfg["label_s"])
        width = self.cfg["window_hops"]
        if short := [
            len(s.features) for s in positives + negatives + self.hard + self.noise if len(s.features) < width
        ]:
            raise ValueError(f"a shard of {min(short)} hops is shorter than a {width}-hop window")
        words = [(k, i) for k, s in enumerate(positives) for i in s.items if not i.get("ignore")]
        self.ends = [(k, i["frame_offset"] + i["heard_end"]) for k, i in words]
        spans = [tuple(i["frame_offset"] + f for f in i["speech_frames"]) for _, i in words]
        self.spans = dict(zip(self.ends, spans, strict=True))
        spoken = [i["origin"] != "synth" for _, i in words]
        self.real = [e for e, r in zip(self.ends, spoken, strict=True) if r]
        self.synth = [e for e, r in zip(self.ends, spoken, strict=True) if not r]
        self.hard_items = [(k, i) for k, s in enumerate(self.hard) for i in s.items if not i.get("ignore")]
        balance = self.cfg.get("f0_balance") if f0_hz is not None else None
        real_items = [i["item"] for _, i in words if i["origin"] != "synth"]
        self.real_p = pitch_weights([f0_hz.get(k) for k in real_items], balance) if balance and self.real else None
        hard_f0 = [f0_hz.get(i["item"]) for _, i in self.hard_items] if balance else []
        self.hard_p = pitch_weights(hard_f0, balance) if hard_f0 else None
        self.spoken = [(k, i) for k, s in enumerate(negatives) for i in s.items]
        self.onsets = [(k, i["frame_offset"] + i["speech_frames"][0]) for k, i in self.spoken]
        self.parts = self.cfg.get("parts") or {"share": 0.0}
        over = self.parts.get("clear_db", 0.0)
        self.clear = {e for e, (_, i) in zip(self.ends, words, strict=True) if i["over_db"] >= over}
        if self.parts["share"] and not self.clear:
            raise ValueError(f"no word stands {over} dB over the sound ahead of it: parts has none to cut")
        rate = grid.SAMPLE_RATE_HZ / grid.HOP_SAMPLES
        self.gap_hops = round(self.cfg.get("talk_gap_s", 0.0) * rate)
        self.onset_hops, self.word_hops = round(self.cfg["onset_s"] * rate), round(self.cfg["word_s"] * rate)
        self.weights = np.array([len(s.features) for s in negatives], dtype=np.float64)
        self.weights /= self.weights.sum()
        self.noise_weights = np.array([len(s.features) for s in self.noise], dtype=np.float64)
        self.noise_weights /= self.noise_weights.sum() if self.noise else 1.0
        self.slack = width - self.cfg["warmup_hops"] - self.before - self.after
        if self.slack < 1:
            raise ValueError("window_hops leaves no room for a whole label past the warm-up")
        self.warp, self.gain_db = self.cfg.get("word_warp"), self.cfg.get("word_gain_db")
        self.other_gain_db = self.cfg.get("other_gain_db", self.gain_db)
        self.tilt_db, self.tempo = self.cfg.get("word_tilt_db"), self.cfg.get("word_tempo")
        features = device_of(cfg)["features"]
        self.log_floor = np.float32(features["log_floor"])
        edges = np.linspace(hz_to_mel(features["f_min_hz"]), hz_to_mel(features["f_max_hz"]), features["n_bands"] + 2)
        self.centres_mel = edges[1:-1]
        self.octaves = np.log2(mel_to_hz(self.centres_mel) / TILT_PIVOT_HZ)

    def word(self, x: np.ndarray, other: bool = False) -> np.ndarray:
        """x, a window, as the log-mel of other samples of its sound: its frequencies scaled by word_warp, louder by
        word_gain_db, or by other_gain_db a window of sentences or noise alone, and tilted by word_tilt_db an octave
        about TILT_PIVOT_HZ, each when set. The band energy under the log changes and its floor does not, so the result
        is what the board would compute from such samples."""
        drawn = self.other_gain_db if other else self.gain_db
        if not (self.warp or drawn or self.tilt_db):
            return x
        energy = np.maximum(np.exp(x.astype(np.float32)) - self.log_floor, np.float32(0.0))
        if self.warp:
            energy = self.warped(energy, self.rng.uniform(*self.warp))
        gain_db = self.rng.uniform(*drawn) if drawn else 0.0
        db = gain_db + self.rng.uniform(*self.tilt_db) * self.octaves if self.tilt_db else np.float64(gain_db)
        power = (10.0 ** (db / 10.0)).astype(np.float32)
        return np.log(power * energy + self.log_floor).astype(x.dtype)

    def beside(self, talk: np.ndarray, word: np.ndarray) -> np.ndarray:
        """talk made as loud as the word it stands by, its loudest hop over the word's by a draw from talk_over_db when
        set: the agc lifts a sentence over a word said alone, and one talker's word and talk are level."""
        over = self.cfg.get("talk_over_db")
        if not over or not len(talk):
            return talk
        loudest = [float(np.logaddexp.reduce(h.astype(np.float32), axis=1).max()) for h in (word, talk)]
        db = (loudest[0] - loudest[1]) * DB_PER_NAT + self.rng.uniform(*over)
        energy = np.maximum(np.exp(talk.astype(np.float32)) - self.log_floor, np.float32(0.0))
        return np.log(np.float32(10.0 ** (db / 10.0)) * energy + self.log_floor).astype(talk.dtype)

    def warped(self, energy: np.ndarray, factor: float) -> np.ndarray:
        """Band energies of the same sound at factor times its frequencies: each band reads the energy at its centre
        over factor, between the two nearest bands; past either edge it reads the edge band."""
        centres = np.arange(len(self.centres_mel))
        read = np.interp(hz_to_mel(mel_to_hz(self.centres_mel) / factor), self.centres_mel, centres)
        low = np.floor(read).astype(np.int64)
        high = np.minimum(low + 1, len(centres) - 1)
        share = (read - low).astype(np.float32)
        return energy[:, low] * (1.0 - share) + energy[:, high] * share

    def rate(self) -> float:
        """Source hops a window hop, drawn from word_tempo when set."""
        return float(self.rng.uniform(*self.tempo)) if self.tempo else 1.0

    def source(self, shard: Shard, stop: int, rate: float) -> np.ndarray:
        """The hops of shard that a window ending at stop reads, kept inside it, rate of them a window hop: each the
        nearest, never a blend, so the speech in it runs rate times faster."""
        width = self.cfg["window_hops"]
        back = np.rint((width - 1 - np.arange(width)) * rate).astype(np.int64)
        span = int(back[0]) + 1
        start = min(max(0, stop - span), len(shard.features) - span)
        return np.clip(start + span - 1 - back, 0, len(shard.features) - 1)

    def cut(self, shard: Shard, stop: int, rate: float = 1.0) -> tuple[np.ndarray, np.ndarray]:
        """The window ending at stop and its labels, as source reads them."""
        hops = self.source(shard, stop, rate)
        return shard.features[hops], shard.labels[hops]

    def placed(self, shard: Shard, first: int, end: int, *later: int) -> tuple[np.ndarray, np.ndarray, list[int]]:
        """A window that word_stop places over the word at first..end, its labels, and where in it lie the word's first
        hop within LOUD_NAT of its loudest, its end and each hop of later."""
        rate = self.rate()
        hops = self.source(shard, self.word_stop(end, rate), rate)
        level = np.logaddexp.reduce(shard.features[first:end].astype(np.float32), axis=1)
        loud = first + int(np.flatnonzero(level >= level.max() - LOUD_NAT)[0])
        return shard.features[hops], shard.labels[hops], np.searchsorted(hops, (loud, end, *later)).tolist()

    def talk(self, count: int, ahead: bool) -> np.ndarray:
        """count hops of the negatives in a row that stop inside a sentence, as talk ahead of a word, or start there."""
        shard_index, item = self.spoken[int(self.rng.integers(len(self.spoken)))]
        first, last = (item["frame_offset"] + f for f in item["speech_frames"])
        at, features = int(self.rng.integers(first + 1, last + 1)), self.negatives[shard_index].features
        start = min(max(0, at - count if ahead else at), len(features) - count)
        return features[start : start + count]

    def after_talk(self, x: np.ndarray, y: np.ndarray, begin: int) -> None:
        """In talk_share of the calls, put other talk in x up to talk_gap_s ahead of the word at begin, in place."""
        share = self.cfg.get("talk_share", 0.0)
        if share and self.rng.random() < share:
            upto = max(0, begin - int(self.rng.integers(self.gap_hops + 1)))
            x[:upto], y[:upto] = self.beside(self.talk(upto, ahead=True), x[begin:]), 0

    def part(self, shard: Shard, first: int, end: int, silent: int) -> tuple[np.ndarray, np.ndarray]:
        """A window of the word heard from first to end and faded by silent, its first or its last syllable gone, other
        talk in its place or the quiet ahead of the word: none of it a label, and other words left unread. The cut lies
        at a share of the heard word: parts.first where the first syllable stays, parts.last where the last does."""
        x, y, (begin, stop, faded) = self.placed(shard, first, end, silent)
        last_alone, talking = self.rng.random(2) < 0.5
        at = begin + round((stop - begin) * self.rng.uniform(*self.parts["last" if last_alone else "first"]))
        if talking:
            hops = slice(0, at) if last_alone else slice(at, len(x))
            x[hops] = self.beside(self.talk(hops.stop - hops.start, ahead=bool(last_alone)), x[begin:stop])
        else:
            hops = slice(max(0, begin - EDGE_HOPS), at) if last_alone else slice(at, min(len(x), faded + EDGE_HOPS))
            count, before = hops.stop - hops.start, max(1, first - EDGE_HOPS)
            x[hops] = np.resize(shard.features[max(0, before - count) : before], (count, x.shape[1]))
        own = slice(hops.start if talking and last_alone else begin, faded + 2 * self.after)
        others = np.where(y == 0, 0, IGNORED).astype(y.dtype)
        others[own] = 0
        if talking:
            others[hops] = 0
        return x, others

    def clear_ends(self, count: int) -> list[tuple[int, int]]:
        """count words drawn as positive_ends draws them, each clear of the sound ahead by parts.clear_db: a syllable
        lost in noise leaves the word as it was."""
        picks: list[tuple[int, int]] = []
        while len(picks) < count:
            picks += [e for e in self.positive_ends(count) if e in self.clear]
        return picks[:count]

    def counts(self) -> tuple[int, int, int]:
        """Positives, hard negatives and other negatives of a batch."""
        n = self.cfg["batch"]
        n_pos = round(n * self.cfg["positive_share"])
        n_hard = round(n * self.cfg.get("hard_share", 0.0)) if self.hard_items else 0
        return n_pos, n_hard, n - n_pos - n_hard

    def negative_counts(self, n_neg: int) -> tuple[int, int, int]:
        """Of a batch's other negatives, those ending at a sentence's onset, those from noise alone, and the rest."""
        n_onset = round(n_neg * self.cfg["onset_share"]) if self.onsets else 0
        n_noise = round((n_neg - n_onset) * self.cfg.get("noise_share", 0.0)) if self.noise else 0
        return n_onset, n_noise, n_neg - n_onset - n_noise

    def expected_real(self, n_pos: int) -> float:
        """Real positives a batch draws on average: real_share of them while both kinds exist, else all of one."""
        if not self.real or not self.synth:
            return float(n_pos) if self.real else 0.0
        return n_pos * self.cfg.get("real_share", 0.0)

    def real_count(self, n_pos: int) -> int:
        """Positives of this batch from real speech: expected_real rounded at random, so a share under one clip a batch
        still comes up in its proportion of batches."""
        wanted = self.expected_real(n_pos)
        return int(wanted) + int(self.rng.random() < wanted - int(wanted))

    def drawn(self, n: int, count: int, p: np.ndarray | None) -> np.ndarray:
        """count indices below n, by the probabilities p when given, else uniformly."""
        return self.rng.choice(n, size=count, p=p) if p is not None else self.rng.integers(n, size=count)

    def positive_ends(self, n_pos: int) -> list[tuple[int, int]]:
        n_real = self.real_count(n_pos)
        picks = [self.real[k] for k in self.drawn(len(self.real), n_real, self.real_p)] if n_real else []
        if n_pos > n_real:
            picks += [self.synth[k] for k in self.rng.integers(len(self.synth), size=n_pos - n_real)]
        return picks

    def word_stop(self, end: int, rate: float) -> int:
        """Where a window of rate source hops a hop stops so that a word ending at end leaves its whole label past the
        warm-up."""
        return end + round((self.after + int(self.rng.integers(self.slack))) * rate)

    def near_miss(self, shard: Shard, item: dict) -> tuple[np.ndarray, np.ndarray]:
        """A window over a hard negative: a TTS phrase or a clip no longer than a word lies in it as a positive would,
        after other talk as often; a corpus sentence has no word timing, so the window ends anywhere in its speech."""
        first, end = (item["frame_offset"] + f for f in item["speech_frames"])
        if item["origin"] == "synth" or end - first <= self.word_hops:
            x, y, (begin, _) = self.placed(shard, first, end)
            self.after_talk(x, y, begin)
            return x, y
        rate = self.rate()
        return self.cut(shard, int(self.rng.integers(first + 1, end + self.after + 1)), rate)

    def part_count(self, n_hard: int) -> int:
        """Of a batch's hard windows, the words with a syllable gone."""
        return round(n_hard * self.parts["share"])

    def batch(self) -> tuple[np.ndarray, np.ndarray]:
        width = self.cfg["window_hops"]
        n_pos, n_hard, n_neg = self.counts()
        xs, ys = [], []
        for e in self.positive_ends(n_pos):
            x, y, (begin, _) = self.placed(self.positives[e[0]], self.spans[e][0], e[1])
            self.after_talk(x, y, begin)
            xs.append(self.word(x)), ys.append(y)
        n_part = self.part_count(n_hard)
        for e in self.clear_ends(n_part) if n_part else []:
            first, silent = self.spans[e]
            x, y = self.part(self.positives[e[0]], first, e[1], silent)
            xs.append(self.word(x)), ys.append(y)
        for k in self.drawn(len(self.hard_items), n_hard - n_part, self.hard_p) if n_hard > n_part else []:
            shard_index, item = self.hard_items[k]
            x, y = self.near_miss(self.hard[shard_index], item)
            xs.append(self.word(x)), ys.append(y)
        n_onset, n_noise, n_rest = self.negative_counts(n_neg)
        noise, speech = self.cfg.get("noise_changed", False), self.cfg.get("speech_changed", False)
        for k in self.rng.integers(len(self.onsets), size=n_onset) if n_onset else []:
            shard_index, first = self.onsets[k]
            stop = first + 1 + int(self.rng.integers(self.onset_hops))
            x, y = self.cut(self.negatives[shard_index], stop, self.rate() if speech else 1.0)
            xs.append(self.word(x, other=True) if speech else x), ys.append(y)
        anywhere = [(self.noise, self.noise_weights, n_noise, noise), (self.negatives, self.weights, n_rest, speech)]
        for shards, weights, count, as_words in anywhere:
            for k in self.rng.choice(len(shards), size=count, p=weights) if count else []:
                stop = int(self.rng.integers(width, len(shards[k].features) + 1))
                x, y = self.cut(shards[k], stop, self.rate() if as_words else 1.0)
                xs.append(self.word(x, other=True) if as_words else x), ys.append(y)
        return np.stack(xs), np.stack(ys)


class Sentences:
    """Whole public sentences of the negatives with their lang_vi units, for the CTC side task (KEHOACH 3.11): each
    example is warmup_hops of what came before it, then the sentence, padded to the longest of its batch."""

    def __init__(self, shards: list[Shard], units: dict[str, list[int]], cfg: dict, rng: np.random.Generator) -> None:
        self.cfg, self.rng, self.shards = cfg["train"], rng, shards
        longest = round(self.cfg["aux"]["max_s"] * grid.SAMPLE_RATE_HZ / grid.HOP_SAMPLES)
        self.items = [
            (k, item["frame_offset"], item["n_frames"], units[item["item"]])
            for k, shard in enumerate(shards)
            for item in shard.items
            if item["item"] in units and item["n_frames"] <= longest
        ]
        if not self.items:
            raise ValueError("no sentence of the negatives has lang_vi units within aux.max_s")

    def batch(self) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        """Features (batch, hops, bands), each sentence's hops, all units shifted past the CTC blank, their counts."""
        lead = self.cfg["warmup_hops"]
        picks = [self.items[k] for k in self.rng.integers(len(self.items), size=self.cfg["aux"]["batch"])]
        width = lead + max(n for _, _, n, _ in picks)
        xs = []
        for k, offset, n, _ in picks:
            start = max(0, offset - lead)
            x = self.shards[k].features[start : offset + n]
            xs.append(np.pad(x, ((lead - (offset - start), width - lead - n), (0, 0)), mode="edge"))
        lengths = np.array([n for _, _, n, _ in picks], dtype=np.int64)
        targets = np.concatenate([np.asarray(u, dtype=np.int64) + 1 for *_, u in picks])
        counts = np.array([len(u) for *_, u in picks], dtype=np.int64)
        return np.stack(xs), lengths, targets, counts


def coverage(cfg: dict, windows: Windows) -> str:
    """How often training sees each positive, each hard near miss and each negative hop, for the run's log."""
    spec = cfg["train"]
    n_pos, n_hard, n_neg = windows.counts()
    n_real = windows.expected_real(n_pos)
    negative_hops = sum(len(s.features) for s in windows.negatives)
    kinds = [(windows.real, n_real, "real"), (windows.synth, n_pos - n_real, "TTS")]
    line = f"{spec['steps']} steps: " + ", ".join(
        f"each of {len(ends)} {name} positives about {spec['steps'] * n / len(ends):.0f} times"
        for ends, n, name in kinds
        if ends
    )
    _, n_noise, n_rest = windows.negative_counts(n_neg)
    passes = spec["steps"] * n_rest * spec["window_hops"] / negative_hops
    line += f", each of {negative_hops} negative hops about {passes:.1f} times"
    if n_noise:
        noise_hops = sum(len(s.features) for s in windows.noise)
        noise_passes = spec["steps"] * n_noise * spec["window_hops"] / noise_hops
        line += f", each of {noise_hops} hops of noise alone about {noise_passes:.1f} times"
    if n_hard:
        n_part = windows.part_count(n_hard)
        hard_visits = spec["steps"] * (n_hard - n_part) / len(windows.hard_items)
        line += f", each of {len(windows.hard_items)} hard near misses about {hard_visits:.0f} times"
        if n_part:
            line += f", {n_part} words a step with a syllable gone"
    return line


def peak_loss(logits: torch.Tensor, heard: torch.Tensor, hops: int, ahead: bool = False) -> torch.Tensor:
    """Cross entropy of what the device holds against its threshold, the mean of the last hops probabilities
    (KEHOACH 3.11): at its highest within the label of a window (batch, hops) that says the word, at its highest over a
    window that does not, and with ahead also at its highest before the label, where the word is not yet whole; the mean
    over them all, masked hops counted in none."""
    trailing = functional.pad(torch.sigmoid(logits)[:, None], (hops - 1, 0))
    smoothed = functional.avg_pool1d(trailing, hops, 1)[:, 0]
    says = (heard == 1).any(1)

    def highest(counted: torch.Tensor) -> torch.Tensor:
        return smoothed.masked_fill(~counted, 0.0).amax(1).clamp(PEAK_MARGIN, 1.0 - PEAK_MARGIN)

    peak, target = highest(torch.where(says[:, None], heard == 1, heard == 0)), says.float()
    if ahead:
        before = (heard == 0) & says[:, None] & (torch.cumsum(heard == 1, 1) == 0)
        early = highest(before)[before.any(1)]
        peak, target = torch.cat([peak, early]), torch.cat([target, torch.zeros_like(early)])
    return functional.binary_cross_entropy(peak, target)


def train(
    cfg: dict,
    sets: dict[str, list[Shard]],
    device: str,
    units: dict[str, list[int]] | None = None,
    run: Path | None = None,
    f0_hz: dict[str, float | None] | None = None,
) -> tuple[Tcn, dict, list[dict]]:
    """The weights of the last step, or with train.average their running mean over the steps, the band statistics and
    one row of val figures per evaluation; with units, the trunk also learns the CTC side task; each evaluated net is
    saved in the run's checkpoints when run is given; with f0_hz, the words are drawn by pitch as f0_balance asks; the
    val sets stay on device for the whole run."""
    spec, rng = cfg["train"], seed_everything(cfg["train"]["seed"])
    # Some cuDNN backward kernels differ from run to run of one seed (wake.md 15).
    torch.backends.cudnn.deterministic = True
    mean, std = band_stats(sets["train_pos"] + sets["train_neg"])
    n_bands = len(mean)
    model = Tcn(n_bands, **cfg["model"]).to(device)
    sentences = Sentences(sets["train_neg"], units, cfg, rng) if units else None
    reader = nn.Conv1d(cfg["model"]["channels"], len(g2p.UNIT_ID) + 1, 1).to(device) if sentences else None
    learned = list(model.parameters()) + (list(reader.parameters()) if reader else [])
    mean_net = AveragedModel(model, multi_avg_fn=get_ema_multi_avg_fn(kept)) if (kept := spec.get("average")) else None
    scored = mean_net.module if mean_net else model
    peak = {"weight": 0.0, "ahead": False} | (spec.get("peak") or {})
    optimiser = torch.optim.Adam(learned, lr=spec["learning_rate"])
    final = spec["final_learning_rate"] / spec["learning_rate"]
    schedule = torch.optim.lr_scheduler.LambdaLR(
        optimiser, lambda step: final + (1 - final) * 0.5 * (1 + math.cos(math.pi * step / spec["steps"]))
    )
    train_pos, train_neg, train_hard = role_sets(sets, "train")
    positives = train_pos + sets.get(BOARD_SET, [])
    hard = train_hard + sets.get(BOARD_HARD_SET, [])
    windows = Windows(positives, train_neg, cfg, rng, hard, f0_hz, sets.get("train_noise"))
    mean_t, std_t = torch.tensor(mean, device=device)[:, None], torch.tensor(std, device=device)[:, None]
    val_pos, val_neg, val_hard = role_sets(sets, "val")
    val_pos = held(val_pos, mean, std, device)
    val_neg = held(val_neg + val_hard, mean, std, device)
    val_noise = held(sets["val_noise"], mean, std, device) if "val_noise" in sets else None
    history, losses, side = [], [], []
    print(coverage(cfg, windows) + (side_coverage(cfg, sentences) if sentences else ""), flush=True)
    for name, p in (("positives", windows.real_p), ("hard words", windows.hard_p)):
        if p is not None:
            print(f"pitch-weighted {name}: {1.0 / np.sum(p * p):.0f} effective of {len(p)}", flush=True)
    batches = ahead(lambda: (windows.batch(), sentences.batch() if sentences else None), spec["steps"])
    for step, ((x, y), side_batch) in enumerate(batches, start=1):
        x = (torch.from_numpy(x.astype(np.float32)).to(device).transpose(1, 2) - mean_t) / std_t
        y = torch.from_numpy(y.astype(np.float32)).to(device)
        logits = model(x)[:, 0, spec["warmup_hops"] :]
        heard = y[:, spec["warmup_hops"] :]
        learnt = (heard != IGNORED).float()
        target = (heard == 1).float() * (1.0 - spec["label_smoothing"]) + spec["label_smoothing"] / 2
        bce = functional.binary_cross_entropy_with_logits(logits, target, reduction="none")
        loss = (bce * learnt).sum() / learnt.sum()
        if peak["weight"]:
            loss = loss + peak["weight"] * peak_loss(logits, heard, cfg["eval"]["smooth_hops"], peak["ahead"])
        if sentences:
            heard, lengths, targets, counts = side_batch
            heard = (torch.from_numpy(heard.astype(np.float32)).to(device).transpose(1, 2) - mean_t) / std_t
            log_probs = reader(model.trunk(heard))[:, :, spec["warmup_hops"] :].log_softmax(1).permute(2, 0, 1)
            # On the CPU: the CUDA backward of ctc_loss differs from run to run of one seed (wake.md 15).
            ctc = functional.ctc_loss(
                log_probs.cpu(),
                torch.from_numpy(targets),
                torch.from_numpy(lengths),
                torch.from_numpy(counts),
                zero_infinity=True,
            )
            side.append(ctc.item())
            loss = loss + spec["aux"]["weight"] * ctc
        optimiser.zero_grad()
        loss.backward()
        optimiser.step()
        schedule.step()
        if mean_net:
            mean_net.update_parameters(model)
        losses.append(loss.item())
        if step % spec["eval_every"] == 0 or step == spec["steps"]:
            scored.eval()
            val = held_sweep(scored, val_pos, val_neg, cfg)
            noise = held_sweep(scored, [], val_noise, cfg) if val_noise is not None else None
            scored.train()
            threshold, recall, rate = operating_point(val, cfg["eval"]["false_accepts_per_hour"], noise_sweeps(noise))
            row = {"step": step, "loss": float(np.mean(losses)), "lr": schedule.get_last_lr()[0]}
            row |= {"ctc_loss": float(np.mean(side))} if side else {}
            row |= {"threshold": threshold, "recall": recall, "fa_per_hour": rate}
            row |= {"noise_fa_per_hour": rate_at(noise, threshold)} if noise else {}
            losses, side = [], []
            history.append(row)
            print(row_line(row), flush=True)
            print(metric_line(row), progress_line(step, spec["steps"]), sep="\n", flush=True)
            if run:
                checkpoint(run, step).parent.mkdir(parents=True, exist_ok=True)
                torch.save(scored.state_dict(), checkpoint(run, step))
    scored.eval()
    return scored, {"mean": mean, "std": std, "kept": history[-1]}, history


def noise_sweeps(noise: Sweep | None) -> tuple[Sweep, ...]:
    """The sweeps besides speech that a threshold must also keep within the target: val_noise's when built."""
    return (noise,) if noise is not None else ()


def rate_at(result: Sweep, threshold: float) -> float:
    """False accepts per hour of a sweep at the swept threshold nearest threshold."""
    return float(result.false_accepts_per_hour[int(np.argmin(np.abs(result.thresholds - threshold)))])


def side_coverage(cfg: dict, sentences: Sentences) -> str:
    spec = cfg["train"]["aux"]
    visits = cfg["train"]["steps"] * spec["batch"] / len(sentences.items)
    return f"; CTC side task on {len(sentences.items)} sentences, each about {visits:.1f} times"


def pitch_tables(root: Path, sets: dict[str, list[Shard]]) -> dict[str, float | None]:
    """Each item's F0 from the F0_TABLE of train_pos and, when present, train_hard under root."""
    f0_hz = {}
    for name in ("train_pos", "train_hard"):
        if name in sets:
            table = root / name / F0_TABLE
            if not table.exists():
                raise FileNotFoundError(f"{table}: f0_balance reads it; make wake-features writes it")
            f0_hz |= json.loads(table.read_text(encoding="utf-8"))
    return f0_hz


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--set",
        dest="overrides",
        action="append",
        default=[],
        metavar="KEY=VALUE",
        help="a dotted override of wake.yaml, e.g. model.channels=64",
    )
    cfg, paths = apply_overrides(load_yaml(CONFIG), parser.parse_args(argv).overrides), data_paths()
    device = "cuda" if torch.cuda.is_available() else "cpu"
    root = paths["processed"] / "wake" / cfg["train"]["split"]
    around = label_hops(cfg["train"]["label_s"])
    margin = round(cfg["train"].get("word_margin_s", 0.0) * HOPS_PER_S)
    # Train's windows are cut anywhere, so its shards sit in memory unless train.mapped leaves them to the page cache.
    mapped = cfg["train"].get("mapped", [])
    if unknown := set(mapped) - set(SETS):
        raise ValueError(f"train.mapped {sorted(unknown)}: the sets are {', '.join(SETS)}")
    sets = {
        name: load_set(
            set_folder(paths, cfg, name),
            positive,
            around,
            dtype,
            name.startswith("train") and name not in mapped,
            margin if name.startswith("train") else 0,
        )
        for name, (positive, dtype) in SETS.items()
        if name not in OPTIONAL or set_folder(paths, cfg, name).exists()
    }
    for name in (n for n in APP_SETS if (root / n).exists()):
        dtype = cfg["simulate"]["train_dtype"] if name.startswith("train") else "float32"
        learnt = name.startswith("train")
        sets[name] = load_set(root / name, name.endswith("_pos"), around, dtype, learnt, margin if learnt else 0)
    for name, rows in board_rows(cfg, paths).items():
        board, dtype = root / name, cfg["simulate"]["train_dtype"]
        if rows and not board_built_as(board, device_of(cfg), rows, cfg["split"]["board"], dtype):
            raise FileNotFoundError(f"{board} is no cut of eval.board.train's sessions as cfg asks: make wake-features")
        if rows:
            sets[name] = load_set(board, name == BOARD_SET, around, dtype, True, margin)
    split_files = sorted((paths["splits"] / "wake" / cfg["train"]["split"]).glob("*.txt"))
    if "train_noise" in sets:
        split_files += sorted((paths["splits"] / "wake" / cfg["noise"]["split"]).glob("*.txt"))
    units = None
    if cfg["train"].get("aux", {}).get("weight", 0) > 0:
        folder = set_folder(paths, cfg, "train_neg")
        units = read_units(folder, public_items(folder), cfg["train"]["aux"]["dialect"])
    f0_hz = pitch_tables(root, sets) if cfg["train"].get("f0_balance") else None
    run = create_run_dir(paths["artifacts"], "wake", cfg, split_files)
    model, stats, history = train(cfg, sets, device, units, run, f0_hz)
    threshold = stats["kept"]["threshold"]
    report = {"val": stats["kept"], "history": history}
    for name in ("val", "test"):
        pos, negatives, hard = role_sets(sets, name)
        negatives += hard
        result = sweep(model, pos, negatives, stats["mean"], stats["std"], cfg, device)
        k = int(np.argmin(np.abs(result.thresholds - threshold)))
        report[name] = {
            "threshold": threshold,
            "recall": float(result.recall[k]) if pos else None,
            "fa_per_hour": float(result.false_accepts_per_hour[k]),
            "positives": result.positives,
            "negative_hours": round(result.negative_hours, 2),
        }
        if f"{name}_noise" in sets:
            noise = sweep(model, [], sets[f"{name}_noise"], stats["mean"], stats["std"], cfg, device)
            report[name] |= {
                "noise_fa_per_hour": rate_at(noise, threshold),
                "noise_hours": round(noise.negative_hours, 2),
            }
    torch.save(model.state_dict(), run / "model.pt")
    np.savez(run / "band_stats.npz", mean=stats["mean"], std=stats["std"])
    (run / "metrics.yaml").write_text(yaml.safe_dump(report, sort_keys=False), encoding="utf-8")
    print(f"{run}\n" + yaml.safe_dump({k: report[k] for k in ("val", "test")}, sort_keys=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
