"""Check the punctuation net's labels, splits, pieces, windows and score (KEHOACH 3.21)."""

from __future__ import annotations

import random
from pathlib import Path

import numpy as np
import pytest

from srpipe.subtitle.punct import ran_on, read, spans, with_silence, written
from srpipe.subtitle.tokens import UNKNOWN, WordPieces
from srpipe.tasks import punct
from srpipe.tasks.punct import data, human_cues
from srpipe.tasks.punct.heard import files_of, matched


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


def test_a_recording_s_last_word_is_closed_unless_the_net_marks_it() -> None:
    assert punct.closed([0, 1, 0]) == [0, 1, 2] and punct.closed([0, 4]) == [0, 4] and punct.closed([]) == []


def test_heard_words_carry_the_marks_of_the_transcript_they_match() -> None:
    line = data.labelled("Sáng nay, trời mưa to.")
    marks = matched(["sáng", "nay", "giời", "mưa", "to"], line, marked=True)
    assert marks == [0, 1, punct.UNKNOWN, 0, punct.UNKNOWN], "nothing is told of a word heard wrong, nor of the last"


def test_the_downloads_empty_markers_are_not_taken_for_speech(tmp_path: Path) -> None:
    for name in ("speech/lsvsc/data/a.parquet", "speech/lsvsc/.done/data/a.parquet"):
        (tmp_path / name).parent.mkdir(parents=True)
        (tmp_path / name).touch()
    assert [str(path.relative_to(tmp_path)) for path in files_of(tmp_path, "lsvsc")] == ["speech/lsvsc/data/a.parquet"]


def test_silences_move_only_the_marks_that_have_a_curve() -> None:
    marks = np.zeros((2, 3))
    out = with_silence(marks, [0, 100], {",": ((0, 0.0), (100, 2.0))}, ["", ",", "."])
    assert out.tolist() == [[0, 0, 0], [0, 2.0, 0]] and not marks.any()


def test_a_capital_that_only_opened_a_sentence_goes_when_the_silences_say_it_runs_on() -> None:
    words = ["nông", "dân", "chúng", "tôi", "về", "hà", "nội", "nam", "ở", "lại"]
    cases = ["capital", "lower", "capital", "lower", "lower", "capital", "capital", "capital", "lower", "lower"]
    alone = ["", ".", "", "", ".", "", ",", "", "", "."]
    marks = ["", ",", "", "", "", "", ",", "", "", "."]
    assert " ".join(written(words, marks, ran_on(cases, alone, marks))) == "Nông dân, chúng tôi về Hà Nội, Nam ở lại."
    assert ran_on(cases, alone, alone) == cases, "where the silences agree nothing changes"


def test_the_shown_text_opens_every_sentence_with_a_capital_whatever_the_net_says() -> None:
    words = ["hôm", "nay", "ở", "hà", "nội", "mưa", "to", "mai", "về", "ted"]
    marks = ["", "", "", "", "", "", ".", "", "", "?"]
    cases = ["lower", "lower", "lower", "capital", "capital", "lower", "lower", "lower", "lower", "upper"]
    assert " ".join(written(words, marks, cases)) == "Hôm nay ở Hà Nội mưa to. Mai về TED?"
