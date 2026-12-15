"""Check spoken numbers show as Vietnamese subtitles write them, and read back as the words said (KEHOACH 10.8)."""

from __future__ import annotations

import pytest

from srpipe.lang.normalize import normalize
from srpipe.subtitle.cues import Word
from srpipe.subtitle.numbers import AFTER_TENS, SPELT, TENS, shown


def spoken(text: str) -> tuple[list[Word], list[float]]:
    words = [Word(token, 100 * k, 100 * k + 80) for k, token in enumerate(text.split())]
    return words, [float(k) for k in range(len(words))]


def read(text: str) -> str:
    return " ".join(word.text for word in shown(*spoken(text))[0])


FIGURES = [
    ("nhiệt độ hai mươi lăm độ", "nhiệt độ 25 độ"),
    ("cách đây mười lăm ngày", "cách đây 15 ngày"),
    ("hai mươi năm trước", "20 năm trước"),
    ("một trăm năm nữa", "100 năm nữa"),
    ("năm mươi năm nữa", "50 năm nữa"),
    ("sinh năm hai nghìn không trăm hai mươi sáu", "sinh năm 2026"),
    ("giá ba mươi sáu nghìn đồng", "giá 36.000 đồng"),
    ("giá mười hai ngàn đồng", "giá 12.000 đồng"),
    ("mua mười hai triệu đồng", "mua 12 triệu đồng"),
    ("hết một triệu năm trăm nghìn đồng", "hết 1.500.000 đồng"),
    ("lúc tám giờ ba mươi phút", "lúc 8 giờ 30 phút"),
    ("lúc tám giờ sáng", "lúc 8 giờ sáng"),
    ("mười chín giờ", "19 giờ"),
    ("ngày năm tháng ba", "ngày 5 tháng 3"),
    ("ngày hai mươi lăm tháng mười hai năm hai nghìn không trăm hai mươi sáu", "ngày 25 tháng 12 năm 2026"),
    ("pha ba phẩy năm lít", "pha 3,5 lít"),
    ("không phẩy không năm gam", "0,05 gam"),
    ("giảm hai mươi phần trăm, rồi năm phần trăm", "giảm 20%, rồi 5%"),
    ("tăng một phẩy hai mươi lăm phần trăm", "tăng 1,25%"),
    ("mười hai mười ba tuổi", "12 13 tuổi"),
    ("tháng năm năm hai nghìn không trăm hai mươi sáu", "tháng 5 năm 2026"),
    ("đếm một hai ba, rồi hai mươi lăm cây", "đếm một hai ba, rồi 25 cây"),
    ("một trăm lẻ năm cây", "105 cây"),
    ("hai mươi bốn giờ", "24 giờ"),
    ("gọi không chín tám bảy sáu năm bốn ba hai một.", "gọi 0987654321."),
    ("ba trăm sáu mươi lăm ngày", "365 ngày"),
    ("các lô mười hai, mười ba, mười bốn", "các lô 12, 13, 14"),
]
KEPT = [
    "Hai mươi lăm người ở lại.",
    "ba triệu đồng",
    "mười năm trước",
    "hai giờ liền",
    "ngày một tốt hơn",
    "mỗi tháng hai lần",
    "hai ba người",
    "một trăm hai",
    "hai mươi mấy người",
    "một trăm rưỡi",
    "hàng trăm người",
    "mấy chục cây",
    "một nghìn lẻ một đêm",
    "một hai ba bốn",
    "một hai ba bốn năm sáu bảy tám chín mười mười một mười hai ba mười bốn mười năm",
    "Một, hai, ba, bốn, năm, sáu, bảy, tám, chín, mười, mười một, mười hai, ba, mười bốn.",
    "mã là không chín tám hai mươi lăm",
    "tôi không hai lòng",
    "thứ hai mười giờ",
    "tháng tư",
    "Chương Mười Hai",
    "năm năm",
]


@pytest.mark.parametrize(("said", "expected"), FIGURES)
def test_numbers_above_ten_dates_times_and_shares_show_in_figures(said: str, expected: str) -> None:
    assert read(said) == expected


@pytest.mark.parametrize("said", KEPT)
def test_small_vague_and_opening_numbers_stay_in_words(said: str) -> None:
    assert read(said) == said


@pytest.mark.parametrize("said", [said for said, _ in FIGURES])
def test_the_figures_read_back_as_the_words_said(said: str) -> None:
    """What the aligner and /check see: lang_vi's reading of the shown text, in its own spelling of number words."""
    words: list[str] = []
    for word in said.replace(",", "").replace(".", "").split():
        word = SPELT.get(word, word)
        words.append(AFTER_TENS.get(word, word) if words and words[-1] == TENS else word)
    assert normalize(read(said)).split() == words


def test_a_number_keeps_the_time_of_its_words_its_mark_and_the_last_word_s_odds() -> None:
    words, odds = shown(*spoken("bón hai mươi lăm, rồi tưới"))
    assert [w.text for w in words] == ["bón", "25,", "rồi", "tưới"]
    assert (words[1].start_ms, words[1].end_ms) == (100, 380) and odds == [0.0, 3.0, 4.0, 5.0]


def test_a_mark_inside_ends_the_number() -> None:
    assert read("có mười hai, ba mươi cây") == "có 12, 30 cây"
