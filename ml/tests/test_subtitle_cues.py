"""Check the subtitle cues keep the limits of contracts/subtitle.yaml and are the likeliest split people's habits give
(KEHOACH 10.8)."""

from __future__ import annotations

import random
from itertools import combinations, pairwise

import pytest

from srpipe.generated import subtitle as rules
from srpipe.subtitle.cues import ELLIPSIS, FLASH, NBSP, Cue, Habits, Splitter, Word, on, surprise

WORD_MS, GAP_MS = 240, 60
PLAIN = -4.0  # log-odds of a cut where nothing calls for one
# People's habits in outline: they cut after a full stop nearly always, after a comma often, at a silence, past a line.
HABITS = Habits(
    net=1.0,
    marks={",": 3.0, ".": 7.0, "?": 7.0, ":": 2.0},
    silence_ms=((60, 0.0), (300, 2.0), (700, 5.0)),
    chars=((0, -3.0), (20, -1.0), (42, 0.5), (84, 2.0)),
)


def said(text: str, gaps: dict[int, int] | None = None, word_ms: int = WORD_MS) -> list[Word]:
    """Words of text spoken at an even pace, gaps[i] ms of silence after word i instead of GAP_MS."""
    out, at = [], 0
    for i, token in enumerate(text.split()):
        out.append(Word(token, at, at + word_ms))
        at += word_ms + (gaps or {}).get(i, GAP_MS)
    return out


def cut(
    text: str, gaps: dict[int, int] | None = None, compounds=(), drawn: dict[int, float] | None = None
) -> tuple[list[Word], list[Cue]]:
    """The cues of text; drawn[i] is the net's log-odds of a cut after word i where it is not PLAIN."""
    words = said(text, gaps)
    odds = [(drawn or {}).get(i, PLAIN) for i in range(len(words))]
    return Splitter(HABITS, frozenset(compounds)).cues(words, odds)


def plain(cue: Cue) -> str:
    return cue.text.replace("\n", " ").replace(NBSP, " ")


def lines(cue: Cue) -> list[str]:
    return cue.text.replace(NBSP, " ").split("\n")


def test_a_short_sentence_is_one_cue_on_one_line() -> None:
    _, cues = cut("Hôm nay trời đẹp.")
    assert [plain(c) for c in cues] == ["Hôm nay trời đẹp."]
    assert "\n" not in cues[0].text


def test_a_sentence_ends_its_cue() -> None:
    _, cues = cut("Sáng nay tôi ra thăm ruộng lúa ở cuối xóm. Nước trong ruộng cạn hơn hôm qua nhiều lắm.")
    assert [plain(c)[-1] for c in cues] == [".", "."]


def test_the_net_s_word_for_a_cut_is_followed_where_no_mark_stands() -> None:
    text = "Sáng nay tôi đi thăm ruộng lúa của nhà mình và thấy sâu cuốn lá đã lan ra gần hết bờ phía tây."
    after = text.split().index("và") - 1
    _, cues = cut(text, drawn={after: 3.0})
    assert plain(cues[0]).endswith("của nhà mình") and plain(cues[1]).startswith("và thấy")


def test_a_long_silence_always_ends_a_cue_and_an_unfinished_sentence_shows_it() -> None:
    shown, cues = cut("Cái cây này nó cứ vàng lá", {2: rules.PAUSE_MS})
    assert [plain(c) for c in cues] == [f"Cái cây này{ELLIPSIS}", "nó cứ vàng lá."]
    assert shown[2].text == f"này{ELLIPSIS}"


def test_a_short_silence_may_stay_inside_a_cue() -> None:
    _, cues = cut("Cái cây này nó cứ vàng lá", {2: 120})
    assert len(cues) == 1


def test_no_word_flashes_by_alone_when_it_can_stay_with_its_neighbours() -> None:
    text = "Nghị quyết không tám nói về các mô hình tích tụ ruộng đất."
    last = len(text.split()) - 1
    _, cues = cut(text, {last - 1: 300}, drawn={last - 1: 4.0})
    assert plain(cues[-1]).endswith("ruộng đất."), "240 ms and the hold after it are too short to read"
    _, alone = cut(text, {last - 1: rules.PAUSE_MS}, drawn={last - 1: 4.0})
    assert plain(alone[-1]) == "đất.", "a long silence still cuts"


@pytest.mark.parametrize(("last", "shown_as"), [("mưa", "mưa."), ("mưa,", "mưa."), ("mưa?", "mưa?"), ("mưa…", "mưa…")])
def test_a_recording_ends_as_a_sentence_does(last: str, shown_as: str) -> None:
    shown, _ = cut(f"Trời đang {last}")
    assert shown[-1].text == shown_as


@pytest.mark.parametrize("name", ["Nguyễn Văn An", "Hà Nội", "Thủ Đức"])
def test_a_name_is_never_divided_however_the_net_leans(name: str) -> None:
    text = f"Chiều qua anh cùng mọi người trong đội kỹ thuật về thăm vườn cà phê của gia đình ông {name} ở trên đồi."
    inside = text.split().index(name.split()[0])
    _, cues = cut(text, drawn={inside: 6.0})
    assert any(name in plain(c) for c in cues)
    assert any(name.replace(" ", NBSP) in c.text for c in cues), "no renderer breaks the name either"


def test_a_compound_is_divided_only_without_the_table() -> None:
    text = "Ruộng phía tây đang cần thêm một ít nước để cho phân bón tan ra đều khắp cả thửa ruộng ấy."
    leaning = {text.split().index("phân"): 6.0}
    _, with_table = cut(text, compounds={("phân", "bón")}, drawn=leaning)
    assert any("phân" + NBSP + "bón" in c.text for c in with_table)
    assert not any(line.endswith("phân") for cue in with_table for line in lines(cue))
    _, without = cut(text, drawn=leaning)
    assert any(plain(c).endswith("phân") for c in without), "the table, not chance, keeps the pair together"


@pytest.mark.parametrize("seed", range(40))
def test_every_cue_keeps_the_limits_whatever_the_net_says(seed: int) -> None:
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
    shown, cues = cut(text, gaps, drawn={i: rng.uniform(-9, 4) for i in range(120)})
    assert [w.text for w in shown] == [w for c in cues for w in plain(c).split(" ")], "no word is lost or added"
    assert [c.first for c in cues] == [0, *(c.last + 1 for c in cues[:-1])]
    for cue in cues:
        assert len(lines(cue)) <= rules.LINE_COUNT
        assert all(len(line) <= rules.LINE_CHARS for line in lines(cue))
        assert shown[cue.last].end_ms - shown[cue.first].start_ms <= rules.CUE_MAX_MS
        for i in range(cue.first, cue.last):
            assert shown[i + 1].start_ms - shown[i].end_ms < rules.PAUSE_MS, "no long silence inside a cue"


def test_a_word_longer_than_two_lines_still_shows() -> None:
    _, cues = cut("Nó " + "a" * 100 + " rồi.")
    assert any("a" * 100 in plain(c) for c in cues)


def test_the_second_line_starts_where_the_net_leans_and_the_lines_stay_even() -> None:
    text = "Tôi đã ra thăm ruộng từ sáng sớm để xem nước trong mương có chảy không."
    turn = text.split().index("để") - 1
    _, cues = cut(text, drawn={turn: 1.0})
    two = [c for c in cues if "\n" in c.text]
    assert all(len(lines(c)[0].split(" ")) > rules.TOP_WORDS for c in two)
    assert [lines(c)[1].split(" ")[0] for c in two] in ([], ["để"])


def test_the_split_is_the_likeliest_of_all_splits_on_short_recordings() -> None:
    rng = random.Random(3)
    words = [
        "tôi",
        "đi",
        "và",
        "ruộng",
        "nước",
        "của",
        "này",
        "cây",
        "lúa",
        "đã",
        "bón",
        "Nam",
        "vườn",
        "thênh-thang-bát-ngát",
    ]
    for _ in range(25):
        n = 11
        text = " ".join(rng.choice(words) + rng.choices(["", "", ",", "."])[0] for _ in range(n))
        gaps, drawn = {i: rng.choice([40, 300, 800]) for i in range(n)}, {i: rng.uniform(-6, 3) for i in range(n)}
        shown, cues = cut(text, gaps, drawn=drawn)
        rec = recording(shown, [drawn[i] for i in range(n)])
        best = min(price(rec, (0, *inner, n)) for size in range(n) for inner in combinations(range(1, n), size))
        assert price(rec, (0, *(c.last + 1 for c in cues))) == pytest.approx(best)


def recording(shown: list[Word], drawn: list[float]):
    from srpipe.subtitle import cues as module

    return module._Recording(shown, drawn, HABITS, frozenset())


def price(rec, bounds: tuple[int, ...]) -> float:
    """What a split costs, written out: every word runs on or ends its cue, each with its odds at that point."""
    total = 0.0
    for first, after in pairwise(bounds):
        last = after - 1
        speech = rec.words[last].end_ms - rec.words[first].start_ms
        layout = rec.line_break(first, last)
        if last > first and (layout is None or speech > rules.CUE_MAX_MS or any(rec.forced[first:last])):
            return float("inf")
        total += layout[0] if layout else 0.0
        if speech + rec.held[last] < rules.CUE_MIN_MS:
            total += FLASH
        for k in range(first, last + 1):
            ran = rec.words[k].end_ms - rec.words[first].start_ms
            odds = rec.odds[k] + on(HABITS.chars, rec.length(first, k)) + on(HABITS.speech_ms, ran)
            if k < last:
                total += surprise(-odds)
            elif not rec.forced[k]:
                total += surprise(odds) + rec.bond(k)
    return total


def test_a_curve_is_level_past_its_ends_and_straight_between_its_points() -> None:
    points = ((10, 1.0), (20, 3.0), (40, 3.0))
    assert [on(points, x) for x in (0, 10, 15, 20, 30, 99)] == [1.0, 1.0, 2.0, 3.0, 3.0, 3.0]
    assert on((), 5) == 0.0


def test_surprise_is_the_log_of_the_probability_at_any_odds() -> None:
    assert surprise(0.0) == pytest.approx(0.6931, abs=1e-4)
    assert surprise(50.0) == pytest.approx(0.0) and surprise(-50.0) == pytest.approx(50.0)


def test_nothing_heard_is_no_cue() -> None:
    assert Splitter(HABITS).cues([], []) == ([], [])
