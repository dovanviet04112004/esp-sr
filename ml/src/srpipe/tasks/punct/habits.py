"""What the net cannot read off the words, fitted beside it (KEHOACH 3.21): what the silence after a word says of its
mark and of a cue's end, how long people let a cue run, and how close the cues cut by it all come to people's own."""

from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass, replace

import numpy as np
import torch

from srpipe.subtitle.cues import Curve, Habits, Splitter, Word, mark_of
from srpipe.subtitle.punct import Reading, with_silence, written
from srpipe.tasks import punct
from srpipe.tasks.punct.heard import Heard
from srpipe.tasks.punct.human_cues import Document

SILENCE_MS = np.array([0, 60, 120, 200, 300, 450, 700, 1000], float)
CHARS = np.array([0, 8, 16, 24, 32, 42, 52, 64, 76, 84], float)
SPEECH_MS = np.array([0, 700, 1400, 2200, 3000, 4000, 5000, 7000], float)
ROUNDS = 2  # of expectation and maximisation: more overstate silences
PRIOR = 20.0  # silences of any mark each mark starts from
RIDGE = 1e-5
CUT_MARKS = punct.MARKS[1:]

Read = Callable[[list[str]], Reading]


def weights(x: np.ndarray, knots: np.ndarray) -> np.ndarray:
    """Share of each value that falls to each knot, the two beside it: rows of 1."""
    x = np.clip(x, knots[0], knots[-1])
    at = np.clip(np.searchsorted(knots, x, side="right") - 1, 0, len(knots) - 2)
    part = (x - knots[at]) / (knots[at + 1] - knots[at])
    out = np.zeros((len(x), len(knots)))
    out[np.arange(len(x)), at], out[np.arange(len(x)), at + 1] = 1 - part, part
    return out


def curve(knots: np.ndarray, values: np.ndarray) -> Curve:
    return tuple((float(x), round(float(y), 3)) for x, y in zip(knots, values, strict=True))


def softmax(scores: np.ndarray) -> np.ndarray:
    out = np.exp(scores - scores.max(1, keepdims=True))
    return out / out.sum(1, keepdims=True)


def evidence(scores: np.ndarray, truth: np.ndarray, silences_ms: np.ndarray) -> np.ndarray:
    """What a silence at each knot adds to the score of every class over the first one: log P(silence | class) against
    the first class. truth holds the class of a word, UNKNOWN where nothing tells and the text's own scores weigh the
    classes, again with the silences once those are known."""
    share, told = weights(silences_ms, SILENCE_MS), truth != punct.UNKNOWN
    known = np.zeros_like(scores)
    known[told, truth[told]] = 1.0
    table = np.zeros((len(SILENCE_MS), scores.shape[1]))
    for _ in range(ROUNDS):
        belief = np.where(told[:, None], known, softmax(scores + share @ table))
        seen = share.T @ belief
        others = seen[:, 1:].sum(1, keepdims=True)
        seen[:, 1:] += PRIOR * others / others.sum()
        seen += 0.5
        spread = np.log(seen / seen.sum(0, keepdims=True))
        table = spread - spread[:, :1]
    return table


@dataclass(frozen=True)
class Clip:
    """A heard clip with the net's reading of its words."""

    heard: Heard
    said: Reading


def inner(rows: Iterable) -> np.ndarray:
    """A value of every word but the last of each clip, after which the recording ends and no silence is measured."""
    return np.concatenate([np.asarray(row)[:-1] for row in rows])


def logistic(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Weights of the logistic regression of y, 0 or 1, on the rows of x."""
    rows, want = torch.tensor(x), torch.tensor(y, dtype=torch.float64)
    w = torch.zeros(x.shape[1], dtype=torch.float64, requires_grad=True)
    fit = torch.optim.LBFGS([w], max_iter=300, line_search_fn="strong_wolfe")

    def closure() -> torch.Tensor:
        fit.zero_grad()
        loss = torch.nn.functional.binary_cross_entropy_with_logits(rows @ w, want) + RIDGE * (w**2).sum()
        loss.backward()
        return loss

    fit.step(closure)
    return w.detach().numpy()


def best_cutoff(odds: np.ndarray, truth: np.ndarray) -> float:
    """The log-odds to pass for a yes that finds truth, 0 or 1, with the best F1."""
    order = np.argsort(-odds)
    f1 = 2 * np.cumsum(truth[order]) / (np.arange(1, len(odds) + 1) + truth.sum())
    at = int(f1.argmax())
    return float(odds[order[at : at + 2]].mean())


def stop_curve(scores: np.ndarray, truth: np.ndarray, silences_ms: np.ndarray) -> np.ndarray:
    """What a silence at each knot adds to the net's odds that some mark follows a word, beside what the text says, in
    the net's own units; level where the marks it gives come closest to truth."""
    odds = np.logaddexp.reduce(scores[:, 1:], axis=1) - scores[:, 0]
    x, stops = np.column_stack([odds, weights(silences_ms, SILENCE_MS)]), (truth > 0).astype(float)
    w = logistic(x, stops)
    return (w[1:] - best_cutoff(x @ w, stops)) / w[0]


def mark_curves(clips: list[Clip]) -> dict[str, Curve]:
    """What the silence after a word adds to the score of each mark: that some mark stands there as the transcripts that
    carry marks tell it, which mark as the silences of all clips share it out. The comma is the one they tell often."""
    scores, truth = inner(c.said.marks for c in clips), inner(c.heard.marks for c in clips)
    silences_ms = inner(c.heard.silences_ms for c in clips).astype(float)
    told = truth != punct.UNKNOWN
    stop = stop_curve(scores[told], truth[told], silences_ms[told])
    table = evidence(scores, truth, silences_ms)
    return {mark: curve(SILENCE_MS, stop + table[:, k] - table[:, 1]) for k, mark in enumerate(punct.MARKS) if k}


def news(clips: list[Clip]) -> float:
    """The share of what a silence says alone that the text has not said already, from the marks of the clips whose
    transcripts carry them: the slope of the curve fitted beside the text on the one silences give by themselves."""
    scores, truth = inner(c.said.marks for c in clips), inner(c.heard.marks for c in clips)
    silences_ms = inner(c.heard.silences_ms for c in clips).astype(float)
    told = truth != punct.UNKNOWN
    scores, stops, silences_ms = scores[told], (truth[told] > 0).astype(int), silences_ms[told]
    alone = evidence(np.zeros((len(stops), 2)), stops, silences_ms)[:, 1]
    beside, seen = stop_curve(scores, stops, silences_ms), weights(silences_ms, SILENCE_MS).sum(0)
    alone, beside = (x - np.average(x, weights=seen) for x in (alone, beside))
    return float(np.clip((seen * alone * beside).sum() / (seen * alone**2).sum(), 0.0, 1.0))


def cut_curve(clips: list[Clip]) -> Curve:
    """What the silence after a word adds to the log-odds of a cue's end. Nobody cut these clips into cues: the net's
    reading stands in for where people would, so only the share of it that is news beside the text counts."""
    odds = inner(c.said.cuts for c in clips)
    scores = np.stack([np.zeros_like(odds), odds], 1)
    silences_ms = inner(c.heard.silences_ms for c in clips).astype(float)
    table = evidence(scores, np.full(len(odds), punct.UNKNOWN), silences_ms)[:, 1]
    return curve(SILENCE_MS, news(clips) * table)


def marks_heard(clips: list[Clip], curves: dict[str, Curve]) -> dict:
    """The score of the marks of clips whose transcripts carry them, by the curves; stop is any mark at all."""
    score, stop = punct.Score(), punct.Counts()
    for clip in clips:
        marks = with_silence(clip.said.marks, clip.heard.silences_ms, curves, list(punct.MARKS)).argmax(-1).tolist()
        plain = [0] * len(marks)
        score.add(clip.heard.marks, plain, marks, plain)
        for want, got in zip(clip.heard.marks, marks, strict=True):
            if want != punct.UNKNOWN:
                stop.add(want > 0, got > 0)
    return score.figures() | {"stop": stop.figures()}


@dataclass(frozen=True)
class Subtitled:
    """A person's document as the service would read it: its words as shown, timed, with the net's log-odds of a cut
    after each, the marks the person wrote, and 1 where a cue of theirs ends."""

    words: list[Word]
    drawn: list[float]
    marks: list[int]
    ends: np.ndarray


def subtitled(doc: Document, read: Read) -> Subtitled:
    """Each cue's time is shared among its words by their length; no silence is known inside one."""
    words = doc.words()
    said = read(words)
    marks = [punct.MARKS[k] for k in said.marks.argmax(-1)]
    shown = iter(written(words, marks, [punct.CASES[k] for k in said.cases.argmax(-1)]))
    out = []
    for start_ms, end_ms, line in doc.cues:
        texts = [next(shown) for _ in line.words]
        ends = np.cumsum([len(text) + 1 for text in texts]) / sum(len(text) + 1 for text in texts)
        at = [start_ms, *(start_ms + round((end_ms - start_ms) * float(x)) for x in ends)]
        out += [Word(text, a, b) for text, a, b in zip(texts, at, at[1:], strict=False)]
    return Subtitled(out, said.cuts.tolist(), [m for _, _, line in doc.cues for m in line.marks], np.array(doc.ends()))


def ran(doc: Subtitled) -> tuple[np.ndarray, np.ndarray]:
    """Characters shown and milliseconds said from the opening of its cue, as the person cut it, to each word's end."""
    chars, speech, length, opened = [], [], 0, 0
    for word, ends in zip(doc.words, doc.ends, strict=True):
        if length == 0:
            opened = word.start_ms
        length += len(word.text) + (length > 0)
        chars.append(length)
        speech.append(word.end_ms - opened)
        if ends:
            length = 0
    return np.array(chars, float), np.array(speech, float)


def lengths(docs: list[Subtitled]) -> Habits:
    """The likeliest habits behind the cues of docs: a logistic regression of where a cue ends on the net's log-odds,
    the mark shown after the word, and how long the cue has run."""
    rows = []
    for doc in docs:
        chars, speech = ran(doc)
        marks = np.array([[mark_of(word.text) == mark for mark in CUT_MARKS] for word in doc.words], float)
        rows.append(np.column_stack([doc.drawn, marks, weights(chars, CHARS), weights(speech, SPEECH_MS)])[:-1])
    found = logistic(np.concatenate(rows), np.concatenate([doc.ends[:-1] for doc in docs]))
    first = 1 + len(CUT_MARKS)
    return Habits(
        net=round(float(found[0]), 3),
        marks={mark: round(float(v), 3) for mark, v in zip(CUT_MARKS, found[1:first], strict=True)},
        chars=curve(CHARS, found[first : first + len(CHARS)]),
        speech_ms=curve(SPEECH_MS, found[first + len(CHARS) :]),
    )


def fitted(clips: list[Clip], docs: list[Subtitled]) -> Habits:
    """Lengths from people's cues, silences from speech."""
    return replace(lengths(docs), silence_ms=cut_curve(clips))


def cuts_scored(docs: list[Subtitled], splitter: Splitter) -> dict:
    """F1 of the cues' ends against people's, of all and of those inside a sentence, where no mark a person wrote ends
    one; the last word of a document counts in neither."""
    every, inside = punct.Counts(), punct.Counts()
    for doc in docs:
        _, cues = splitter.cues(doc.words, doc.drawn)
        ours = {cue.last for cue in cues}
        for k, (mark, ends) in enumerate(zip(doc.marks[:-1], doc.ends[:-1], strict=True)):
            every.add(bool(ends), k in ours)
            if mark not in punct.ENDS:
                inside.add(bool(ends), k in ours)
    return {"all": every.figures(), "inside": inside.figures()}


def plain(habits: Habits) -> dict:
    """Habits as JSON holds them, what Habits.of reads."""
    return {
        "net": habits.net,
        "marks": habits.marks,
        "silence_ms": [list(point) for point in habits.silence_ms],
        "chars": [list(point) for point in habits.chars],
        "speech_ms": [list(point) for point in habits.speech_ms],
    }
