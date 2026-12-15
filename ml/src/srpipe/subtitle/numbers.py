"""Spoken numbers as figures, the way Vietnamese subtitles write them (KEHOACH 10.8): above ten, and at any size in a
date, a time, a decimal or a percentage; up to ten elsewhere in words, as at the start of a sentence. A number is shown
in figures only when lang_vi reads them back as the words said, so the aligner and a search meet the same speech."""

from __future__ import annotations

from dataclasses import replace

from srpipe.generated import lang_vi as rules
from srpipe.lang.normalize import number_words
from srpipe.subtitle.cues import Word, core_of, mark_of

SAID = rules.NUMBERS
DIGITS, TEN, TENS, HUNDRED = SAID["digits"], SAID["ten"], SAID["tens"], SAID["hundred"]
THOUSAND, MILLION, BILLION, AND = SAID["thousand"][0], SAID["million"], SAID["billion"], SAID["zero_tens"][0]
COMMA, ONE, FOUR, FIVE = SAID["decimal_comma"], SAID["one_after_tens"], SAID["four_after_tens"], SAID["five_after_ten"]
SCALES = {THOUSAND: 10**3, MILLION: 10**6, BILLION: 10**9}
UNITS = {word: k for k, word in enumerate(DIGITS)} | {ONE: 1, FOUR: 4, FIVE: 5}
# The other spellings people say and a recogniser writes.
SPELT = {"ngàn": THOUSAND, "lẻ": AND, "tỉ": BILLION, "bẩy": "bảy"}
AFTER_TENS = {DIGITS[4]: FOUR, DIGITS[1]: ONE}
INSIDE = {AND, TENS, HUNDRED, *SCALES, ONE, FOUR, FIVE}  # never open a number
GOES_ON = {*INSIDE, COMMA, SAID["dot"], "rưỡi", "mấy", "chục", "vạn"}  # after a number, part of it
VAGUE = {"mấy", "vài", "hàng", "chục", "vạn"}  # leading a number, part of it
DAY_PARTS = {"sáng", "trưa", "chiều", "tối", "đêm", "kém", "rưỡi"}
DAYS = {"ngày", "mùng", "mồng"}
YEAR = "năm"  # also the digit five
IN_WORDS_MAX = 10
NUMBER_WORDS_MAX = 24
PHONE_DIGITS_MIN = 8
COUNT_MIN = 3  # digits said one after another are a count
YEARS = range(1000, 3000)


def canonical(words: list[str]) -> list[str]:
    """Number words in the one spelling lang_vi reads figures out in."""
    out: list[str] = []
    for word in words:
        word = SPELT.get(word, word)
        out.append(AFTER_TENS.get(word, word) if out and out[-1] == TENS else word)
    return out


def value_of(words: list[str]) -> int | None:
    """The whole number canonical words say, or None when they say none."""
    total, group, unit = 0, 0, None
    for word in words:
        if word in UNITS:
            if unit is not None:
                return None
            unit = UNITS[word]
        elif word == TEN:
            group += 10
        elif word in (TENS, HUNDRED):
            group, unit = group + (unit or 0) * (10 if word == TENS else 100), None
        elif word in SCALES:
            total, group, unit = total + (group + (unit or 0)) * SCALES[word], 0, None
        elif word != AND:
            return None
    value = total + group + (unit or 0)
    return value if number_words(value, 0) == words else None


class _Figures:
    """The numbers of a run of lower-case words; closed[i] says that what word i is in ends with it, listed[i] that only
    a comma ends it."""

    def __init__(self, cores: list[str], closed: list[bool], listed: list[bool]) -> None:
        self.cores, self.closed, self.listed, self.n = cores, closed, listed, len(cores)
        self.counted = self.counts()

    def counts(self) -> set[int]:
        """The words of every run of numbers someone counts through: they stay as said, or half of them would change."""
        out: set[int] = set()
        first = 0
        while first < self.n:
            stop = first
            while stop < self.n and self.core(stop) in {*UNITS, TEN, *INSIDE}:
                stop += 1
                if self.closed[stop - 1] and not self.listed[stop - 1]:
                    break
            alone = row = 0
            for k in range(first, stop):
                row = row + 1 if self.core(k) in DIGITS and self.core(k + 1) not in {TENS, HUNDRED, *SCALES} else 0
                alone = max(alone, row)
            if alone >= COUNT_MIN:
                out.update(range(first, stop))
            first = max(stop, first + 1)
        return out

    def core(self, i: int) -> str:
        return SPELT.get(self.cores[i], self.cores[i]) if 0 <= i < self.n else ""

    def number(self, first: int) -> tuple[int, int] | None:
        """The last word and the value of the longest whole number that opens at first and nothing around it goes on."""
        if self.core(first) in INSIDE:
            return None
        stop = first
        while stop < self.n and stop - first < NUMBER_WORDS_MAX and (stop == first or not self.closed[stop - 1]):
            stop += 1
        for last in range(stop - 1, first - 1, -1):
            value = value_of(canonical(self.cores[first : last + 1]))
            if value is not None:
                return (last, value) if self.ends(last) else None
        return None

    def ends(self, last: int) -> bool:
        after = self.core(last + 1)
        if self.closed[last] or not after:
            return True
        if after == YEAR:
            return self.core(last + 2) not in GOES_ON or self.closed[last + 1]
        return after not in GOES_ON and after not in UNITS

    def opens(self, first: int, taken: int) -> bool:
        """Whether no number word or vague one before first belongs to it; words up to taken are a number already."""
        if first == 0 or first - 1 <= taken or self.closed[first - 1]:
            return True
        before = self.core(first - 1)
        return before == YEAR or before not in {*UNITS, TEN, *INSIDE, *VAGUE}

    def phone(self, first: int) -> tuple[int, str] | None:
        last = first
        while last < self.n and self.core(last) in DIGITS and (last == first or not self.closed[last - 1]):
            last += 1
        if self.core(first) != DIGITS[0] or last - first < PHONE_DIGITS_MIN:
            return None
        return last - 1, "".join(str(UNITS[self.core(k)]) for k in range(first, last))

    def small_allowed(self, first: int, last: int) -> bool:
        """Whether a number up to ten stands in a date or a time of day."""
        before, after = self.core(first - 1), self.core(last + 1)
        if before in DAYS and after == "tháng":
            return True
        if before == "tháng":
            dated = any(self.core(k) in DAYS for k in range(max(0, first - 5), first - 1))
            return dated or after == YEAR
        if after == "giờ":
            follows = self.core(last + 2)
            return follows in DAY_PARTS or self.number(last + 2) is not None
        return before == "giờ" and first >= 2 and self.number(first - 2) is not None

    def at(self, first: int, taken: int) -> tuple[int, str] | None:
        """The last word and the figures of the number shown from first on, or None for words that stay."""
        if phone := self.phone(first):
            return phone
        if first in self.counted or not self.opens(first, taken):
            return None
        if decimal := self.decimal(first):
            return self.share(decimal[0]) or decimal[0], decimal[1] + ("%" if self.share(decimal[0]) else "")
        found = self.number(first)
        if found is None:
            return None
        last, value = found
        if share := self.share(last):
            return share, f"{value}%"
        for scale, name in ((10**9, BILLION), (10**6, MILLION)):
            if value >= scale and value % scale == 0 and self.core(last) == name:
                return (last - 1, f"{value // scale}") if value // scale > IN_WORDS_MAX else None
        if value <= IN_WORDS_MAX and not self.small_allowed(first, last):
            return None
        year = self.core(first - 1) == YEAR and value in YEARS
        return last, str(value) if year else f"{value:,}".replace(",", ".")

    def share(self, last: int) -> int | None:
        """The last word of the "phần trăm" right after word last."""
        said = (self.core(last + 1), self.core(last + 2)) == ("phần", HUNDRED)
        return last + 2 if said and not any(self.closed[last : last + 2]) else None

    def decimal(self, first: int) -> tuple[int, str] | None:
        """The last word and the figures of a number with a comma said in it."""
        for comma in range(first + 1, min(self.n - 1, first + NUMBER_WORDS_MAX)):
            if self.closed[comma - 1]:
                return None
            if self.core(comma) != COMMA:
                continue
            whole = value_of(canonical(self.cores[first:comma]))
            zeros = comma + 1
            while self.core(zeros) == DIGITS[0] and self.core(zeros + 1) in DIGITS:
                zeros += 1
            part = self.number(zeros)
            if whole is None or part is None or self.closed[comma]:
                return None
            return part[0], f"{whole},{'0' * (zeros - comma - 1)}{part[1]}"
        return None


def shown(words: list[Word], drawn: list[float]) -> tuple[list[Word], list[float]]:
    """The words with every number subtitles write in figures as one word, and the log-odds of a cut after each word."""
    if not words:
        return [], []
    cores = [core_of(word.text) for word in words]
    written = [word.text[:1].isupper() for word in words]
    marks, afters = [mark_of(word.text) for word in words], [*written[1:], True]
    closed = [bool(mark) or after for mark, after in zip(marks, afters, strict=True)]
    listed = [mark == "," and not after for mark, after in zip(marks, afters, strict=True)]
    numbers, out, odds, i, taken = _Figures(cores, closed, listed), [], [], 0, -1
    while i < len(words):
        found = None if written[i] else numbers.at(i, taken)
        last = found[0] if found else i
        if found:
            taken = last
            out.append(replace(words[i], text=found[1] + mark_of(words[last].text), end_ms=words[last].end_ms))
        else:
            out.append(words[i])
        odds.append(drawn[last])
        i = last + 1
    return out, odds
