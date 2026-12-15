"""Check the punctuation net, its training windows and what is fitted beside it (KEHOACH 3.21)."""

from __future__ import annotations

import random

import numpy as np
import pytest

torch = pytest.importorskip("torch")

from srpipe.subtitle.cues import Habits, Splitter, Word, on  # noqa: E402
from srpipe.subtitle.punct import Reading  # noqa: E402
from srpipe.subtitle.tokens import UNKNOWN, WordPieces  # noqa: E402
from srpipe.tasks import punct  # noqa: E402
from srpipe.tasks.punct import habits  # noqa: E402
from srpipe.tasks.punct.heard import Heard  # noqa: E402
from srpipe.tasks.punct.model import PunctNet  # noqa: E402
from srpipe.tasks.punct.train import Windows, best_f1, loss_of  # noqa: E402

PIECES = WordPieces([UNKNOWN, "một", "hai", "ba", "bốn", "năm", "##x"])


def test_padding_changes_no_answer_for_the_real_pieces() -> None:
    torch.manual_seed(0)
    net = PunctNet(50, dropout=0.0).eval()
    ids = torch.randint(1, 50, (1, 9))
    padded = torch.cat([ids, torch.zeros(1, 6, dtype=torch.long)], dim=1)
    mask = torch.cat([torch.ones(1, 9), torch.zeros(1, 6)], dim=1)
    with torch.no_grad():
        alone, beside = net(ids, torch.ones(1, 9)), net(padded, mask)
    for a, b in zip(alone, beside, strict=True):
        assert torch.allclose(a[0], b[0, :9], atol=1e-5)


def test_a_window_s_labels_follow_its_words_through_the_noise() -> None:
    cfg = {"model": {"pieces_max": 64}, "train": {"words": [6, 6], "mid_sentence": 0.0, "whole_end": 0.0, "noise": 0.9}}
    words = ["một", "hai", "ba", "bốn", "năm"] * 30
    ends, own = [int(w == "ba") for w in words], [PIECES.of(w)[0] for w in words]
    windows = Windows(words, [0, 30, 60], [ends, own], PIECES, cfg)
    swapped = 0
    for seed in range(60):
        ids, (after, itself) = windows.draw(random.Random(seed))
        for piece, label in zip(ids[1:], itself[1:], strict=True):
            swapped += label == punct.UNKNOWN
            assert label in (punct.UNKNOWN, piece), "a label never moves to another word"
        assert after.count(1) >= 1, "an end is never dropped"
    assert swapped > 0


@pytest.mark.parametrize("whole", [0.0, 1.0])
def test_windows_end_with_a_sentence_as_recordings_do(whole: float) -> None:
    cfg = {
        "model": {"pieces_max": 64},
        "train": {"words": [5, 12], "mid_sentence": 0.3, "whole_end": whole, "noise": 1e-9},
    }
    words, starts = ["một", "hai", "ba"] * 40, list(range(0, 120, 3))
    ends = [int(k % 3 == 2) for k in range(120)]
    windows = Windows(words, starts, [ends], PIECES, cfg)
    last = [windows.draw(random.Random(seed))[1][0][-1] for seed in range(60)]
    assert all(last) if whole else not all(last)


def test_cues_teach_the_cut_head_alone_and_marked_lines_the_other_two() -> None:
    torch.manual_seed(0)
    net = PunctNet(50, dropout=0.0)
    ids = torch.randint(1, 50, (2, 6))
    mask, label = torch.ones(2, 6, dtype=torch.long), torch.zeros(2, 6, dtype=torch.long)
    for wanted, taught in (((label,), {"cut_head"}), ((label, label), {"mark_head", "case_head"})):
        net.zero_grad(set_to_none=True)
        loss_of(net, (ids, mask, *wanted)).backward()
        heads = {name.split(".")[0] for name, p in net.named_parameters() if "_head" in name and p.grad is not None}
        assert heads == taught


def test_the_best_threshold_finds_what_the_odds_can_tell() -> None:
    assert best_f1(np.array([3.0, 2.0, -1.0, -5.0]), np.array([1, 1, 0, 0])) == pytest.approx(1.0)
    assert best_f1(np.array([3.0, 2.0, -1.0, -5.0]), np.array([0, 0, 0, 1])) == pytest.approx(0.4)


def heard_clips(seed: int, count: int) -> list[habits.Clip]:
    """Clips where a comma is followed by a silence and no other word is, and the text tells little of either."""
    rng, out = np.random.default_rng(seed), []
    for _ in range(count):
        comma = rng.random(12) < 0.2
        silences = np.where(comma, rng.integers(200, 600, 12), rng.integers(0, 40, 12)).tolist()
        marks = np.full((12, len(punct.MARKS)), -8.0)
        marks[:, 0], marks[:, 1] = 1.0, np.where(comma, 0.0, -2.0)
        cuts = np.where(comma, -0.5, -3.0)
        said = Reading(marks, np.zeros((12, 3)), cuts)
        out.append(habits.Clip(Heard(["một"] * 12, silences, comma.astype(int).tolist()), said))
    return out


def test_a_silence_is_learned_as_a_sign_of_a_comma_and_of_a_cut() -> None:
    clips = heard_clips(1, 80)
    curves = habits.mark_curves(clips)
    assert on(curves[","], 400) > 2.0 and on(curves[","], 0) < -1.0
    kept = heard_clips(2, 20)
    alone, beside = habits.marks_heard(kept, {}), habits.marks_heard(kept, curves)
    assert alone["comma"]["f1"] < 0.2 < 0.9 < beside["comma"]["f1"]
    assert alone["stop"]["f1"] < 0.2 < 0.9 < beside["stop"]["f1"]
    cut = habits.cut_curve(clips)
    assert on(cut, 400) > 1.0 > on(cut, 0)


def pausing_clips(seed: int, count: int) -> list[habits.Clip]:
    """A speaker who also stops inside phrases, read by a net that mostly knows where the commas are."""
    rng, out = np.random.default_rng(seed), []
    for _ in range(count):
        comma = rng.random(30) < 0.15
        stops = np.where(comma, rng.random(30) < 0.6, rng.random(30) < 0.12)
        silences = np.where(stops, rng.integers(200, 450, 30), rng.integers(0, 40, 30)).tolist()
        marks = np.full((30, len(punct.MARKS)), -9.0)
        marks[:, 0], marks[:, 1] = 0.0, np.where(comma, 2.0, -2.0) + rng.normal(0, 1.5, 30)
        said = Reading(marks, np.zeros((30, 3)), np.full(30, -3.0))
        out.append(habits.Clip(Heard(["một"] * 30, silences, comma.astype(int).tolist()), said))
    return out


def test_silences_are_weighed_beside_the_text_and_not_on_top_of_it() -> None:
    clips, kept = pausing_clips(1, 200), pausing_clips(2, 200)
    alone = habits.marks_heard(kept, {})["comma"]["f1"]
    beside = habits.marks_heard(kept, habits.mark_curves(clips))["comma"]["f1"]
    table = habits.evidence(
        np.concatenate([c.said.marks for c in clips]),
        np.concatenate([c.heard.marks for c in clips]),
        np.concatenate([c.heard.silences_ms for c in clips]).astype(float),
    )
    on_top = habits.marks_heard(kept, {",": habits.curve(habits.SILENCE_MS, table[:, 1])})["comma"]["f1"]
    assert beside > alone and beside > on_top


def told_clips(repeats: bool) -> list[habits.Clip]:
    """Clips where the text tells most commas; a long silence either repeats what the text tells, right or wrong, or
    follows the commas themselves, whatever the text says."""
    rng, out = np.random.default_rng(4), []
    for _ in range(300):
        if repeats:
            odds = rng.normal(-1.5, 2.0, 30)
            comma, stops = rng.random(30) < 1 / (1 + np.exp(-odds)), rng.random(30) < 1 / (1 + np.exp(-2 * odds))
        else:
            comma = rng.random(30) < 0.2
            odds = np.where(comma, 1.0, -1.0) + rng.normal(0, 2**0.5, 30) + np.log(0.2 / 0.8)
            stops = rng.random(30) < np.where(comma, 0.7, 0.08)
        silences = np.where(stops, rng.integers(200, 600, 30), rng.integers(0, 40, 30)).tolist()
        marks = np.full((30, len(punct.MARKS)), -12.0)
        marks[:, 0], marks[:, 1] = 0.0, odds
        said = Reading(marks, np.zeros((30, 3)), odds)
        out.append(habits.Clip(Heard(["một"] * 30, silences, comma.astype(int).tolist()), said))
    return out


def test_a_silence_counts_in_a_cut_for_what_it_adds_to_the_text_alone() -> None:
    repeated, added = told_clips(True), told_clips(False)
    assert habits.news(repeated) < 0.2 < 0.8 < habits.news(added) <= 1.0
    gain = [on(habits.cut_curve(clips), 400) - on(habits.cut_curve(clips), 0) for clips in (repeated, added)]
    assert 3 * gain[0] < gain[1] and gain[1] > 1.0


def test_the_end_of_a_clip_teaches_nothing_about_silences() -> None:
    clips = heard_clips(1, 80)
    ended = []
    for clip in clips:
        words, silences, marks = clip.heard.words, clip.heard.silences_ms, clip.heard.marks
        ended.append(habits.Clip(Heard(words, [*silences[:-1], 700], [*marks[:-1], punct.UNKNOWN]), clip.said))
    assert habits.mark_curves(ended) == habits.mark_curves(clips)
    assert habits.cut_curve(ended) == habits.cut_curve(clips)


def test_lengths_learned_from_people_cut_as_they_do() -> None:
    """A person who cuts after every word the net likes, once the cue has run past 20 characters."""
    rng, docs = random.Random(5), []
    for _ in range(12):
        words, drawn, ends, at, length = [], [], [], 0, 0
        for _ in range(150):
            likes = rng.random() < 0.4
            words.append(Word("chữ", at, at + 300))
            length += 4
            cut = likes and length > 20
            drawn.append(2.0 if likes else -2.0)
            ends.append(int(cut))
            at, length = at + 300, 0 if cut else length
        docs.append(habits.Subtitled(words, drawn, [0] * 150, np.array(ends)))
    learned = habits.lengths(docs[:8])
    assert Habits.of(habits.plain(learned)) == learned, "meta.json carries them whole"
    kept = habits.cuts_scored(docs[8:], Splitter(learned))
    blind = habits.cuts_scored(docs[8:], Splitter(Habits()))
    assert kept["all"]["f1"] > 0.9 > blind["all"]["f1"]
