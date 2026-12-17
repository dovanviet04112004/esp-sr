"""The asr service with stand-ins for its two nets: an answer on contracts/schema/transcript.schema.json, cues and words
that agree, the files it refuses and its HTTP surface (KEHOACH 10.8)."""

from __future__ import annotations

import base64
import importlib.util
import io
import json
import re
import socket
import threading
import time
import urllib.error
import urllib.request
from itertools import pairwise
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from srpipe.generated import subtitle as rules
from srpipe.subtitle.cues import NBSP, Habits, Splitter

REPO = Path(__file__).resolve().parents[2]
SCHEMA = json.loads((REPO / "contracts" / "schema" / "transcript.schema.json").read_text(encoding="utf-8"))
FS_HZ = 16000
SENTENCE = "sáng nay tôi ra thăm ruộng ở hà nội thấy phân bón tan chưa hết còn nước thì cạn nhiều lắm"


def service():
    spec = importlib.util.spec_from_file_location("asr_server", REPO / "worker" / "asr" / "server.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


server = service()


def restore(words: list[str], silences_ms: list[int]) -> tuple[list[str], list[float]]:
    """A stand-in for the net: names written as names, a comma where the speaker stops a moment."""
    assert len(words) == len(silences_ms)
    shown = [w.capitalize() if k == 0 or w in ("hà", "nội") else w for k, w in enumerate(words)]
    return [w + "," if 300 <= ms < 700 else w for w, ms in zip(shown, silences_ms, strict=True)], [-3.0] * len(words)


def models(heard: list[tuple[str, float]], max_s: float = 30.0):
    habits = Habits(marks={",": 4.0}, chars=((0, -3.0), (42, 0.5), (84, 3.0)))
    splitter = Splitter(habits, frozenset({("phân", "bón")}))
    return server.Models(lambda audio: heard, restore, splitter, "ears@1+punct-run", frozenset({"ừ"}), max_s)


def paced(text: str, start_s: float = 0.4, step_s: float = 0.3) -> list[tuple[str, float]]:
    return [(word, start_s + k * step_s) for k, word in enumerate(text.split())]


def wav(heard: list[tuple[str, float]], seconds: float, fs_hz: int = FS_HZ, channels: int = 1) -> bytes:
    """A tone from each word's start for a quarter of a second over a quiet room."""
    x = 0.001 * np.random.default_rng(4).standard_normal(round(seconds * fs_hz))
    tone = 0.1 * np.sin(2 * np.pi * 220 * np.arange(round(0.25 * fs_hz)) / fs_hz)
    for _, at in heard:
        first = round(at * fs_hz)
        x[first : first + len(tone)] = tone[: len(x) - first]
    out = io.BytesIO()
    sf.write(out, np.repeat(x[:, None], channels, axis=1), fs_hz, format="WAV", subtype="PCM_16")
    return out.getvalue()


def flat(text: str) -> str:
    return " ".join(text.split())


def on_contract(answer: dict) -> None:
    """Every key, bound and pattern the schema sets, read from the schema itself."""
    fields = SCHEMA["properties"]
    assert sorted(answer) == sorted(SCHEMA["required"])
    assert len(answer["text"]) <= fields["text"]["maxLength"] and answer["source"] in fields["source"]["enum"]
    assert re.fullmatch(fields["model"]["pattern"], answer["model"])
    for name in ("segments", "words"):
        items = fields[name]["items"]
        assert len(answer[name]) <= fields[name]["maxItems"]
        for row in answer[name]:
            assert sorted(row) == sorted(items["required"])
            for key, rule in items["properties"].items():
                if rule["type"] == "integer":
                    assert isinstance(row[key], int) and rule["minimum"] <= row[key] <= rule["maximum"]
                else:
                    assert len(row[key]) <= rule["maxLength"]
                    assert "pattern" not in rule or re.fullmatch(rule["pattern"], row[key])


def test_the_service_s_limits_are_the_contract_s() -> None:
    fields = SCHEMA["properties"]
    words, segments = fields["words"], fields["segments"]
    assert (
        fields["text"]["maxLength"],
        segments["maxItems"],
        words["maxItems"],
    ) == (server.TEXT_MAX, server.SEGMENTS_MAX, server.WORDS_MAX)
    assert segments["items"]["properties"]["text"]["maxLength"] == server.SEGMENT_TEXT_MAX
    assert words["items"]["properties"]["word"]["maxLength"] == server.WORD_MAX


def test_a_cue_s_words_joined_are_the_cue_and_the_whole_text_has_plain_spaces() -> None:
    heard = paced(SENTENCE)
    answer = server.transcript(models(heard), wav(heard, 8.0))
    on_contract(answer)
    assert len(answer["words"]) == len(heard) and len(answer["segments"]) > 1
    for at, segment in enumerate(answer["segments"]):
        said = [word for word in answer["words"] if word["segment"] == at]
        assert " ".join(word["word"] for word in said) == flat(segment["text"])
        assert (segment["startMs"], segment["endMs"]) == (said[0]["startMs"], said[-1]["endMs"])
        assert all(len(line) <= rules.LINE_CHARS for line in segment["text"].split("\n"))
    shown = "\n".join(segment["text"] for segment in answer["segments"])
    assert f"Hà{NBSP}Nội" in shown and f"phân{NBSP}bón" in shown, "a name and a compound hold together"
    assert answer["text"] == flat(shown), "search reads no line break and no no-break space"
    assert NBSP not in answer["text"] and "\n" not in answer["text"]
    assert all(a["endMs"] <= b["startMs"] for a, b in pairwise(answer["words"]))


def test_a_silence_reaches_the_marks_and_the_cues() -> None:
    heard = [*paced("ruộng khô quá", 0.4), *paced("phải bơm nước", 0.4 + 3 * 0.3 + 0.35)]
    far = [*heard, *paced("chiều nay", heard[-1][1] + 1.5)]
    answer = server.transcript(models(far), wav(far, 6.0))
    assert answer["text"] == "Ruộng khô quá, phải bơm nước… chiều nay."
    assert answer["segments"][-1]["text"] == "chiều nay."


def test_a_long_recording_keeps_within_the_contract() -> None:
    """Ten minutes of fast speech in short stretches has more words and more cues than a transcript holds."""
    heard, at = [], 0.3
    for k in range(2700):
        heard.append((f"chữ{k % 7}", at))
        at += 1.1 if k % 9 == 8 else 0.16
    answer = server.transcript(models(heard, max_s=900.0), wav(heard, at + 1.0))
    on_contract(answer)
    assert len(answer["segments"]) == server.SEGMENTS_MAX and len(answer["words"]) == server.WORDS_MAX


def test_words_no_one_said_are_left_out_and_silence_is_an_empty_transcript(capsys) -> None:
    heard = [*paced("ruộng khô quá", 0.4), ("ừ", 3.0)]
    answer = server.transcript(models(heard), wav(heard, 5.0))
    assert answer["text"] == "Ruộng khô quá." and "1 word(s)" in capsys.readouterr().err
    nothing = server.transcript(models([]), wav([], 2.0))
    on_contract(nothing)
    assert (nothing["text"], nothing["segments"], nothing["words"]) == ("", [], [])


@pytest.mark.parametrize(
    ("body", "fault"),
    [
        (wav([], 1.0, fs_hz=8000), "WAV_NOT_16K_MONO"),
        (wav([], 1.0, channels=2), "WAV_NOT_16K_MONO"),
        (wav([], 3.0), "WAV_TOO_LONG"),
    ],
)
def test_only_16_khz_mono_within_the_limit_is_read(body: bytes, fault: str) -> None:
    with pytest.raises(ValueError, match=fault):
        server.transcript(models([], max_s=2.0), body)


def test_a_sample_is_compared_as_it_is_read_aloud() -> None:
    assert server.normalized(f"Bật 2 đèn…\nphòng{NBSP}Khách, nhé?") == "bật hai đèn phòng khách nhé"
    assert server.cer("bật đèn", "bật đèn") == 0.0 and server.cer("", "bật") == 1.0
    assert server.cer("bật đèn", "bật đèm") == pytest.approx(1 / 7)


def test_words_an_accent_says_as_one_are_alike_in_that_accent_only() -> None:
    everywhere = ["north", "central", "south"]
    assert server.alike("mời chụp ảnh trai", "mời chụp ảnh chai") == ["north"]
    assert server.alike("đã vừng", "đã dừng") == ["south"]
    assert server.alike("bật đèn zalo", "bật đèn zalo") == everywhere, "a word lang_vi cannot read stays as written"
    assert server.alike("bật đèm", "bật đèn") == server.alike("bật", "bật đèn") == server.alike("", "bật") == []


@pytest.fixture
def url(monkeypatch) -> str:
    """The service on a free port with stand-in nets, as main() serves it."""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    heard = paced("bật đèn phòng khách")
    monkeypatch.setattr(server, "settings", lambda: {"ASR_PORT": str(port)})
    monkeypatch.setattr(server, "load", lambda cfg: models(heard, max_s=5.0))
    threading.Thread(target=server.main, daemon=True).start()
    address = f"http://127.0.0.1:{port}"
    for _ in range(100):
        try:
            urllib.request.urlopen(f"{address}/health", timeout=1)
            break
        except urllib.error.URLError:
            time.sleep(0.02)
    return address


def asked(address: str, body: bytes | None) -> tuple[int, dict]:
    try:
        with urllib.request.urlopen(urllib.request.Request(address, data=body), timeout=10) as answer:
            return answer.status, json.load(answer)
    except urllib.error.HTTPError as refused:
        return refused.code, json.load(refused)


def test_the_http_surface_answers_and_refuses_with_codes(url: str) -> None:
    sample = wav(paced("bật đèn phòng khách"), 3.0)
    assert asked(f"{url}/health", None) == (200, {"model": "ears@1+punct-run"})
    status, answer = asked(f"{url}/transcribe", sample)
    assert status == 200 and answer["text"] == "Bật đèn phòng khách."
    question = {"wav": base64.b64encode(sample).decode(), "expected": "Bật đèn phòng khách!"}
    status, checked = asked(f"{url}/check", json.dumps(question).encode())
    assert status == 200 and checked["cer"] == 0.0 and checked["transcript"] == answer
    assert checked["heard"] == checked["said"] == "bật đèn phòng khách"
    assert checked["alike"] == ["north", "central", "south"]
    assert asked(f"{url}/elsewhere", b"x") == (404, {"message": "ROUTE_NOT_FOUND"})
    assert asked(f"{url}/transcribe", b"not a wav") == (400, {"message": "WAV_INVALID"})
    assert asked(f"{url}/transcribe", b"") == (400, {"message": "BODY_INVALID"})
    assert asked(f"{url}/check", b"{}") == (400, {"message": "BODY_INVALID"})
    assert asked(f"{url}/transcribe", wav([], 5.1)) == (400, {"message": "WAV_TOO_LONG"})
    assert asked(f"{url}/transcribe", wav([], 6.0))[0] == 413
