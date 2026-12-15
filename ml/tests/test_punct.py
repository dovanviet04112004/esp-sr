"""Check the punctuation net's labels, split, pieces, score and masking (KEHOACH 3.21)."""

from __future__ import annotations

import torch

from srpipe.subtitle.punct import spans, written
from srpipe.subtitle.tokens import UNKNOWN, WordPieces
from srpipe.tasks import punct
from srpipe.tasks.punct import data
from srpipe.tasks.punct.model import PunctNet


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


def test_compounds_are_the_pairs_said_together_and_bound_words_are_left_out() -> None:
    lines = [data.labelled("nông dân trồng cà phê của mình")] * 40 + [data.labelled("cà chua của dân")] * 5
    noise = [data.labelled("lúa xanh trời nắng gió mát sông dài")] * 40
    pairs = data.compounds(lines + noise, [], {"count_min": 12, "npmi_min": 0.36})
    assert ("nông", "dân") in pairs and ("cà", "phê") in pairs
    assert all("của" not in pair for pair in pairs)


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


def test_the_shown_text_opens_every_sentence_with_a_capital_whatever_the_net_says() -> None:
    words = ["hôm", "nay", "ở", "hà", "nội", "mưa", "to", "mai", "về", "ted"]
    marks = ["", "", "", "", "", "", ".", "", "", "?"]
    cases = ["lower", "lower", "lower", "capital", "capital", "lower", "lower", "lower", "lower", "upper"]
    assert " ".join(written(words, marks, cases)) == "Hôm nay ở Hà Nội mưa to. Mai về TED?"
