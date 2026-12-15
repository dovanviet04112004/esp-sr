"""Check the punctuation net's labels, splits, pieces, windows, score, fits and masking (KEHOACH 3.21)."""

from __future__ import annotations

import random

import numpy as np
import pytest
import torch

from srpipe.subtitle.cues import Habits, Splitter, Word, on
from srpipe.subtitle.punct import Reading, read, spans, with_silence, written
from srpipe.subtitle.tokens import UNKNOWN, WordPieces
from srpipe.tasks import punct
from srpipe.tasks.punct import data, habits, human_cues
from srpipe.tasks.punct.heard import Heard, matched
from srpipe.tasks.punct.model import PunctNet
from srpipe.tasks.punct.train import Windows, best_f1, loss_of


def words(line: data.Line) -> list[tuple[str, str, str]]:
    return [(w, punct.MARKS[m], punct.CASES[c]) for w, m, c in zip(line.words, line.marks, line.cases, strict=True)]


def test_a_number_is_read_out_and_its_mark_follows_the_last_word() -> None:
    line = data.labelled("Năm 1975, ông Nam về quê.")
    assert words(line)[0] == ("năm", "", "capital")
    assert [w for w, m, _ in words(line) if m == ","] == ["lăm"]
    assert words(line)[-1] == ("quê", ".", "lower")
    assert ("nam", "", "capital") in words(line)


def test_asides_quotes_and_dashes_leave_no_words_and_exclamation_ends_a_sentence() -> None:
    line = data.labelled("(Cười) “Thật tuyệt!” - ông nói...")
    assert [w for w, _, _ in words(line)] == ["thật", "tuyệt", "ông", "nói"]
    assert words(line)[1][1] == "." and words(line)[-1][1] == "."


def test_a_lone_mark_joins_the_word_before_it_and_the_strongest_wins() -> None:
    line = data.labelled("thật sao ? vâng , đúng")
    assert [m for _, m, _ in words(line)] == ["", "?", ",", ""]


def test_blocks_leave_whole_talks_apart() -> None:
    cut = data.blocks(10000, {"test_share": 0.05, "val_share": 0.025, "gap_lines": 200})
    assert cut["test"] == (9500, 10000)
    assert cut["test"][0] - cut["val"][1] >= 200 and cut["val"][0] - cut["train"][1] >= 200


def test_compounds_are_the_pairs_said_together_often_and_never_across_a_mark() -> None:
    lines = [data.labelled("nông dân trồng cà phê, của mình")] * 40 + [data.labelled("cà chua")] * 5
    pairs = data.compounds(lines, [], {"count_min": 12, "npmi_min": 0.36})
    assert ("nông", "dân") in pairs and ("cà", "phê") in pairs
    assert ("cà", "chua") not in pairs, "too rare to tell"
    assert ("phê", "của") not in pairs, "a comma stands between them"


def test_a_full_stop_left_out_before_a_capital_is_unknown_and_not_learned_as_none() -> None:
    lines = [data.labelled(text) for text in ("tôi đi rồi", "Anh ở lại", "vì trời mưa.", "Thế thôi.")]
    ends = [line.marks[-1] for line in data.settled(lines)]
    assert ends == [punct.UNKNOWN, 0, 2, 2], "a line the next one goes on with has no mark indeed"
    score = punct.Score()
    score.add([0, punct.UNKNOWN], [0, 0], [0, 2], [0, 0])
    assert score.figures()["sentence_end"]["support"] == 0 and score.by["sentence_end"].false == 0


OPUS = """<document><s id="1"><time id="T1S" value="00:00:01,500" />
Chào các bạn, <time id="T1E" value="00:00:02,75" /><time id="T2S" value="00:00:02,750" /> tôi là <i>Nam</i> &amp; Lan.
<time id="T2E" value="00:01:04,000" /></s></document>"""


def test_a_person_s_cues_are_read_with_their_times_and_labelled_word_by_word() -> None:
    cues = human_cues.shown(OPUS)
    assert [(c.start_ms, c.end_ms) for c in cues] == [(1500, 2750), (2750, 64000)]
    assert cues[1].text == "tôi là Nam & Lan."
    doc = human_cues.labelled("x", cues)
    assert doc.words() == ["chào", "các", "bạn", "tôi", "là", "nam", "và", "lan"], "& is read out"
    assert doc.ends() == [0, 0, 1, 0, 0, 0, 0, 1]


KEEP = {
    "cues_min": 3, "fit_share": 0.99, "ms_max": 7500, "ms_share": 0.98, "ends_share": 0.2, "marks_share": 0.03,
    "letters_share": 0.15, "unique_share": 0.9,
}  # fmt: skip


@pytest.mark.parametrize(
    ("change", "kept"),
    [
        ({}, True),
        ({"text": "Một câu dài quá hai dòng " * 5}, False),
        ({"end_ms": 60_000}, False),
        ({"text": "không có dấu nào cả ở đây"}, False),
        ({"text": "This one is English."}, False),
    ],
)
def test_only_documents_that_keep_a_subtitler_s_limits_teach_where_to_cut(change: dict, kept: bool) -> None:
    cues = [human_cues.Shown(k * 3000, k * 3000 + 2500, f"Đây là câu phụ đề thứ {k} của bài này.") for k in range(40)]
    for cue in cues if "text" in change else cues[:5]:
        for name, value in change.items():
            setattr(cue, name, cue.start_ms + value if name == "end_ms" else value)
    assert human_cues.professional(cues, KEEP) is kept


def document(name: str, words: list[str]) -> human_cues.Document:
    size = 6
    cues = [words[k : k + size] for k in range(0, len(words), size)]
    return human_cues.Document(
        name, [(k * 1000, k * 1000 + 900, data.Line(c, [0] * len(c), [0] * len(c))) for k, c in enumerate(cues)]
    )


def test_a_talk_never_sits_on_both_sides_of_either_split() -> None:
    def talk(seed: int) -> list[str]:
        rng = random.Random(seed)
        return [f"t{rng.randrange(500)}" for _ in range(120)]

    blocks = {"train": talk(1) + talk(2), "val": talk(3), "test": talk(4)}
    docs = [document(f"d{k}", talk(k)) for k in range(1, 12)]
    docs.append(document("copy", [*talk(7)[:100], *talk(99)[:20]]))
    spec = {"val_docs": 2, "test_docs": 2, "seed": 1, "shingle_words": 8, "shared_max": 0.05}
    roles = {role: {d.name for d in found} for role, found in human_cues.by_role(docs, blocks, spec).items()}
    assert "d3" in roles["val"] and "d4" in roles["test"] and {"d1", "d2"} <= roles["train"]
    assert len(roles["val"]) == 3 and len(roles["test"]) == 3
    for role in ("val", "test"):
        if roles[role] & {"d7", "copy"}:
            assert not roles["train"] & {"d7", "copy"}, "its near copy is left out of train"


def test_pieces_are_the_longest_that_fit_and_unspellable_words_are_unknown() -> None:
    pieces = WordPieces([UNKNOWN, "trồng", "tr", "##ồng", "lú", "##a", "a"])
    assert pieces.of("trồng") == [1] and pieces.of("lúa") == [4, 5]
    assert pieces.of("xoài") == [0]
    ids, firsts = pieces.window(["lúa", "trồng"], 10)
    assert ids == [pieces.start, 4, 5, 1] and firsts == [1, 3]


def test_the_score_counts_a_missed_end_a_wrong_comma_and_a_name() -> None:
    score = punct.Score()
    score.add([0, 2, 0, 0], [1, 0, 1, 0], [0, 1, 0, 2], [1, 0, 0, 0])
    figures = score.figures()
    assert figures["sentence_end"]["f1"] == 0.0 and figures["comma"]["precision"] == 0.0
    assert figures["name"]["recall"] == 0.0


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


def test_windows_read_every_word_once_and_never_at_an_edge_they_share() -> None:
    for count in (1, 40, 64, 65, 112, 113, 500):
        seen = []
        for taken, keep in spans(count, 64, 16):
            read = list(range(count))[taken]
            kept = read[keep]
            seen += kept
            if len(read) == 64 and taken.start > 0:
                assert kept[0] - read[0] == 8, "words near the window's start come from the window before"
        assert seen == list(range(count))


PIECES = WordPieces([UNKNOWN, "một", "hai", "ba", "bốn", "năm", "##x"])
MODEL = {"window_words": 8, "overlap_words": 4, "pieces_max": 12}


def test_every_word_gets_the_answer_of_its_own_first_piece_and_one_past_the_pieces_is_plain() -> None:
    def run(ids: list[int]) -> tuple[np.ndarray, ...]:
        at = np.array(ids, float)
        return np.stack([at, -at], 1), np.stack([-at, at], 1), at

    words = [["một", "hai", "ba", "bốn", "năm"][k % 5] for k in range(23)]
    said = read(words, PIECES, MODEL, run)
    assert said.cuts.tolist() == [PIECES.of(w)[0] for w in words] and len(said.marks) == 23
    long = read(["nămx"] * 8, PIECES, MODEL, run)
    assert len(long.cuts) == 8 and long.marks.argmax(-1)[-1] == 0 and long.cuts[-1] < -50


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


def test_a_recording_s_last_word_is_closed_unless_the_net_marks_it() -> None:
    assert punct.closed([0, 1, 0]) == [0, 1, 2] and punct.closed([0, 4]) == [0, 4] and punct.closed([]) == []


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


def test_heard_words_carry_the_marks_of_the_transcript_they_match() -> None:
    line = data.labelled("Sáng nay, trời mưa to.")
    marks = matched(["sáng", "nay", "giời", "mưa", "to"], line, marked=True)
    assert marks == [0, 1, punct.UNKNOWN, 0, punct.UNKNOWN], "nothing is told of a word heard wrong, nor of the last"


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
    cut = habits.cut_curve(clips)
    assert on(cut, 400) > 1.0 > on(cut, 0)


def test_silences_move_only_the_marks_that_have_a_curve() -> None:
    marks = np.zeros((2, 3))
    out = with_silence(marks, [0, 100], {",": ((0, 0.0), (100, 2.0))}, ["", ",", "."])
    assert out.tolist() == [[0, 0, 0], [0, 2.0, 0]] and not marks.any()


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


def test_the_shown_text_opens_every_sentence_with_a_capital_whatever_the_net_says() -> None:
    words = ["hôm", "nay", "ở", "hà", "nội", "mưa", "to", "mai", "về", "ted"]
    marks = ["", "", "", "", "", "", ".", "", "", "?"]
    cases = ["lower", "lower", "lower", "capital", "capital", "lower", "lower", "lower", "lower", "upper"]
    assert " ".join(written(words, marks, cases)) == "Hôm nay ở Hà Nội mưa to. Mai về TED?"
