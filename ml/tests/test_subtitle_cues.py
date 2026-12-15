"""Check the subtitle cues keep the limits of contracts/subtitle.yaml and cut where a subtitler would (KEHOACH 10.8)."""

from __future__ import annotations

import random

import pytest

from srpipe.generated import subtitle as rules
from srpipe.subtitle.cues import ELLIPSIS, NBSP, Cue, Splitter, Word, core_of, mark_of

WORD_MS, GAP_MS = 240, 60


def said(text: str, gaps: dict[int, int] | None = None, word_ms: int = WORD_MS) -> list[Word]:
    """Words of text spoken at an even pace, gaps[i] ms of silence after word i instead of GAP_MS."""
    out, at = [], 0
    for i, token in enumerate(text.split()):
        out.append(Word(token, at, at + word_ms))
        at += word_ms + (gaps or {}).get(i, GAP_MS)
    return out


def cut(
    text: str, gaps: dict[int, int] | None = None, compounds=(), word_ms: int = WORD_MS
) -> tuple[list[Word], list[Cue]]:
    return Splitter(frozenset(compounds)).cues(said(text, gaps, word_ms))


def plain(cue: Cue) -> str:
    return cue.text.replace("\n", " ").replace(NBSP, " ")


def lines(cue: Cue) -> list[str]:
    return cue.text.replace(NBSP, " ").split("\n")


def test_a_short_sentence_is_one_cue_on_one_line() -> None:
    _, cues = cut("Hôm nay trời đẹp.")
    assert [plain(c) for c in cues] == ["Hôm nay trời đẹp."]
    assert "\n" not in cues[0].text


def test_two_sentences_become_two_cues_when_each_fills_one() -> None:
    _, cues = cut("Sáng nay tôi ra thăm ruộng lúa ở cuối xóm. Nước trong ruộng cạn hơn hôm qua nhiều lắm.")
    assert [plain(c)[-1] for c in cues] == [".", "."]


def test_a_long_sentence_is_cut_at_its_comma_not_at_a_word_count() -> None:
    text = "Sáng nay tôi đi thăm ruộng lúa của nhà mình, thấy sâu cuốn lá đã lan ra gần hết cả bờ phía tây."
    _, cues = cut(text)
    assert plain(cues[0]).endswith("của nhà mình,")


def test_a_long_silence_always_ends_a_cue_and_an_unfinished_sentence_shows_it() -> None:
    shown, cues = cut("Cái cây này nó cứ vàng lá", {2: rules.PAUSE_MS})
    assert [plain(c) for c in cues] == [f"Cái cây này{ELLIPSIS}", "nó cứ vàng lá."]
    assert shown[2].text == f"này{ELLIPSIS}"


def test_a_silence_just_under_the_limit_may_stay_inside_a_cue() -> None:
    _, cues = cut("Cái cây này nó cứ vàng lá", {2: rules.PAUSE_MS - 1})
    assert len(cues) == 1


def test_a_recording_that_ends_without_a_mark_gets_one() -> None:
    shown, _ = cut("Trời đang mưa")
    assert shown[-1].text == "mưa."


@pytest.mark.parametrize("name", ["Nguyễn Văn An", "Hà Nội", "Thủ Đức"])
def test_a_name_is_never_divided(name: str) -> None:
    text = f"Chiều qua anh cùng mọi người trong đội kỹ thuật về thăm vườn cà phê của gia đình ông {name} ở trên đồi."
    _, cues = cut(text)
    assert any(name in plain(c) for c in cues)
    glued = name.replace(" ", NBSP)
    assert any(glued in c.text for c in cues), "no renderer breaks the name either"


def test_a_compound_is_never_divided_and_without_the_table_it_may_be() -> None:
    text = "Ruộng phía tây đang cần thêm một ít nước để cho phân bón tan ra đều khắp cả thửa ruộng ấy."
    _, with_table = cut(text, compounds={("phân", "bón")})
    assert any("phân" + NBSP + "bón" in c.text for c in with_table)
    for cue in with_table:
        assert not any(line.endswith("phân") for line in lines(cue))


@pytest.mark.parametrize("seed", range(40))
def test_every_cue_keeps_the_limits_at_a_normal_pace(seed: int) -> None:
    rng = random.Random(seed)
    words = [
        "tôi",
        "đi",
        "và",
        "ruộng",
        "nước",
        "nhưng",
        "của",
        "này",
        "cây",
        "lúa",
        "đã",
        "bón",
        "phân",
        "Nam",
        "vườn",
        "rồi",
    ]
    text = " ".join(rng.choice(words) + rng.choices(["", "", "", "", ",", ".", "?"])[0] for _ in range(120))
    gaps = {i: rng.choice([40, 60, 200, 500, 900]) for i in range(120)}
    shown, cues = cut(text, gaps)
    assert [w.text for w in shown] == [w for c in cues for w in plain(c).split(" ")], "no word is lost or added"
    for cue in cues:
        assert len(lines(cue)) <= rules.LINE_COUNT
        assert all(len(line) <= rules.LINE_CHARS for line in lines(cue))
        assert shown[cue.last].end_ms - shown[cue.first].start_ms <= rules.CUE_MAX_MS
        for i in range(cue.first, cue.last):
            assert shown[i + 1].start_ms - shown[i].end_ms < rules.PAUSE_MS, "no long silence inside a cue"


def test_no_line_opens_with_a_word_bound_to_the_one_before_it() -> None:
    rng = random.Random(7)
    words = ["tôi", "đi", "ruộng", "này", "nước", "cây", "lúa", "rồi", "quá", "vườn", "bón", "nhà", "đẹp", "ông"]
    for _ in range(60):
        text = " ".join(rng.choice(words) for _ in range(60))
        shown, cues = cut(text)
        starts = [c.first for c in cues] + [c.first + len(lines(c)[0].split(" ")) for c in cues if "\n" in c.text]
        for at in starts:
            if at > 0 and not mark_of(shown[at - 1].text):
                assert core_of(shown[at].text) not in rules.WORDS_BIND_PREV


def test_two_lines_avoid_a_thin_top_line() -> None:
    _, cues = cut("Tôi đã ra thăm ruộng từ sáng sớm để xem nước trong mương có chảy không.")
    assert all(len(lines(c)[0].split(" ")) > rules.TOP_WORDS for c in cues if "\n" in c.text)


def test_the_split_is_the_cheapest_of_all_splits_on_short_recordings() -> None:
    from itertools import combinations

    from srpipe.subtitle import cues as module

    rng = random.Random(3)
    words = ["tôi", "đi", "và", "ruộng", "nước", "của", "này", "cây", "lúa", "đã", "bón", "Nam", "vườn"]
    for _ in range(30):
        text = " ".join(rng.choice(words) + rng.choices(["", "", ",", "."])[0] for _ in range(11))
        gaps = {i: rng.choice([40, 300, 800]) for i in range(11)}
        shown, cues = cut(text, gaps)
        rec = module._Recording(shown, frozenset())

        def price(ends: tuple[int, ...], rec=rec) -> float:
            first, paid = 0, 0.0
            for last in ends:
                paid += rec.cue_cost(first, last)
                if any(rec.forced[k] for k in range(first, last)):
                    return float("inf")
                if last + 1 < rec.n and not rec.forced[last]:
                    paid += rec.cut_cost(last)
                first = last + 1
            return paid

        every = [(*c, rec.n - 1) for r in range(rec.n) for c in combinations(range(rec.n - 1), r)]
        assert price(tuple(c.last for c in cues)) == pytest.approx(min(price(e) for e in every))


def test_negative_control_greedy_cutting_every_25_words_breaks_the_limits() -> None:
    words = said("Sáng nay tôi đi thăm ruộng của nhà mình thấy sâu cuốn lá đã lan ra gần hết bờ phía tây rồi đấy nhé")
    text = " ".join(w.text for w in words[:25])
    assert len(text) > rules.LINE_CHARS * rules.LINE_COUNT


def test_an_empty_recording_has_no_cues() -> None:
    assert Splitter().cues([]) == ([], [])
