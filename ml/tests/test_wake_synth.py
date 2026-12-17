"""Wake synthesis: positives ask every engine for every voice, text, seed and speed and refuse any text but the wake
word; negatives list the corpus near misses before the hand-picked ones and read each with distinct voices."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import torch
import yaml

from srpipe.core import corpus, phrases
from srpipe.core.audio_io import write_wav
from srpipe.core.config import front_of, load_yaml
from srpipe.dsp.spec.mel import Mel, MelConfig
from srpipe.generated import grid
from srpipe.tasks.command import eval as gate
from srpipe.tasks.command.ctc import CONFIG as CTC_CONFIG
from srpipe.tasks.command.ctc.postproc import ctc_score
from srpipe.tasks.wake import CONFIG, said, synth
from srpipe.tts import clips

VOICES = [{"label": "Một", "id": "v1"}, {"label": "Hai", "id": "v2"}, {"label": "Ba", "id": "v3"}]
PRESETS = {"vieneu": VOICES, "omnivoice": VOICES}


def refs(root: Path) -> list[clips.Reference]:
    return [clips.Reference(s, root / f"{s}.wav", f"câu của {s}") for s in ("A", "B", "C")]


def test_positives_ask_every_engine_for_every_voice_text_seed_and_speed(tmp_path: Path) -> None:
    """The pilot speaks the word of ADR-0011, the one its texts carry, whatever word the branch learns on now."""
    cfg = load_yaml(CONFIG) | {"word": "trợ lý"}
    spec = cfg["synth"]["pilot"]
    requests = synth.positive_requests(cfg, spec, PRESETS, refs(tmp_path), tmp_path)
    vieneu, f5 = spec["vieneu"], spec["f5"]
    voices = len(VOICES) * len(vieneu["preset_seeds"]) + 3 * len(vieneu["clone_seeds"])
    assert len(requests["vieneu"]) == len(vieneu["texts"]) * voices
    assert len(requests["f5"]) == len(f5["texts"]) * 3 * len(f5["seeds"]) * len(f5["speeds"])
    for reqs in requests.values():
        assert len({r["id"] for r in reqs}) == len({r["out"] for r in reqs}) == len(reqs)
        assert all(clips.spelled(r["text"]) == clips.spelled(cfg["word"]) for r in reqs)
    assert {r["speed"] for r in requests["f5"]} == set(f5["speeds"])
    assert all(r["ref_text"].startswith("câu của") for r in requests["f5"])
    assert {r["speaker"] for r in requests["vieneu"]} == {"Một", "Hai", "Ba", "A", "B", "C"}
    assert all(r["say"] == cfg["word"] for reqs in requests.values() for r in reqs)


def test_omnivoice_reads_its_designs_and_clones_at_every_speed(tmp_path: Path) -> None:
    """ADR-0040's positives: OmniVoice's designed voices and clones, each at every speed, a clone with its reference's
    text, every id once."""
    cfg = load_yaml(CONFIG)
    spec = cfg["synth"]["positives"]
    e = spec["omnivoice"]
    requests = synth.positive_requests(cfg, spec, PRESETS, refs(tmp_path), tmp_path)["omnivoice"]
    voices = len(VOICES) * len(e.get("preset_seeds", [])) + 3 * len(e["clone_seeds"])
    assert len(requests) == len(e["texts"]) * voices * len(e["speeds"])
    assert len({r["id"] for r in requests}) == len({r["out"] for r in requests}) == len(requests)
    assert {r["speed"] for r in requests} == set(e["speeds"])
    assert all(r["ref_text"].startswith("câu của") for r in requests if "ref_audio" in r)
    assert all(r["say"] == cfg["word"] for r in requests)


def test_a_positive_that_is_not_the_wake_word_is_refused(tmp_path: Path) -> None:
    cfg = load_yaml(CONFIG)
    cfg["synth"]["positives"]["omnivoice"]["texts"] = ["vững ơi"]
    with pytest.raises(ValueError, match="not the wake word"):
        synth.positive_requests(cfg, cfg["synth"]["positives"], PRESETS, refs(tmp_path), tmp_path)


def pinned() -> dict:
    """wake.yaml with the word and near-miss settings these tests were written around, whatever word is chosen."""
    cfg = load_yaml(CONFIG)
    cfg["word"] = "chào mi na"
    cfg["synth"]["heard_back"] = True
    cfg["synth"].pop("said")
    phrases = ["chào mi", "mi na", "mi na ơi", "chào chị na", "chào mi nhé"]
    cfg["synth"]["negatives"] |= {"misses": 3, "openings": 30, "phrases": phrases}
    cfg["synth"]["hard"] = {
        "onsets": ["m", "n", "J", "l", "b_<", "v"],
        "near_syllables": 30,
        "any_syllables": 15,
        "families": [{"text": "chào {x}", "fill": "near"}],
        "held_out": ["chào mẹ"],
        "voices": {"vieneu": 4, "f5": 3},
    }
    return cfg


def stream_of(texts: list[str]) -> tuple[np.ndarray, list[str]]:
    vocab: dict[str, int] = {}
    ids: list[int] = []
    for text in texts:
        ids += [vocab.setdefault(w, len(vocab)) for w in corpus.words(text)]
        ids.append(phrases.SEPARATOR)
    return np.array(ids, dtype=np.int32), list(vocab)


def test_negatives_come_neighbours_first_then_openings_then_the_hand_picked(tmp_path: Path) -> None:
    cfg = pinned()
    corpus = ["trào thi đua", "trào thi đua nhé", "cho mi na", "chào mọi người", "chào mọi người", "chào mi nhé"]
    stream, vocab = stream_of(corpus)
    texts = synth.negative_texts(cfg, stream, vocab, *phrases.component_codes(vocab))
    picked = cfg["synth"]["negatives"]["phrases"]
    assert texts[:2] == ["trào thi đua", "cho mi na"]
    assert texts.index("chào mọi người") < texts.index(picked[0])
    assert texts.count("chào mi nhé") == 1
    assert texts[-(len(picked) - 1) :] == [p for p in picked if p != "chào mi nhé"]


def test_no_negative_sounds_like_the_wake_word_however_it_is_spelled() -> None:
    cfg = load_yaml(CONFIG)
    cfg["word"] = "trợ lý"
    cfg["synth"]["negatives"] |= {"misses": 1, "openings": 1, "phrases": ["trợ lý ơi", "hỗ trợ"]}
    stream, vocab = stream_of(["trợ lí", "trợ lí nhé", "trợ giúp", "chị lý"])
    texts = synth.negative_texts(cfg, stream, vocab, *phrases.component_codes(vocab))
    assert texts == ["chị lý", "trợ giúp", "hỗ trợ"]


def test_each_negative_is_read_by_distinct_voices(tmp_path: Path) -> None:
    cfg = load_yaml(CONFIG)
    cfg["synth"]["negatives"]["voices"] = {"vieneu": 4, "f5": 2}
    texts = ["chào mi", "mi na ơi"]
    requests = synth.negative_requests(
        cfg, texts, PRESETS, refs(tmp_path), np.random.default_rng(0), tmp_path, cfg["synth"]["negatives"]["voices"]
    )
    assert len(requests["vieneu"]) == 4 * len(texts) and len(requests["f5"]) == 2 * len(texts)
    for reqs in requests.values():
        assert len({r["id"] for r in reqs}) == len(reqs)
        for text in texts:
            assert len({r["speaker"] for r in reqs if r["text"] == text}) == sum(r["text"] == text for r in reqs)
    assert all(r["speed"] == 1.0 and r["seed"] == 0 for r in requests["f5"])
    assert all(r["rivals"] == [cfg["word"]] and "say" not in r for reqs in requests.values() for r in reqs)


def test_hard_near_misses_are_read_at_the_speeds_of_the_positives(tmp_path: Path) -> None:
    """A fast clip must not mean the wake word: each near miss takes a speed drawn from the positives' own."""
    cfg = load_yaml(CONFIG)
    speeds = cfg["synth"]["hard"]["speeds"]
    assert set(speeds) == set(cfg["synth"]["positives"]["omnivoice"]["speeds"])
    texts = [f"câu {n}" for n in range(20)]
    requests = synth.negative_requests(
        cfg, texts, PRESETS, refs(tmp_path), np.random.default_rng(0), tmp_path, {"omnivoice": 4}, speeds
    )["omnivoice"]
    assert {r["speed"] for r in requests} == set(speeds)
    assert all(r["id"].endswith(f"_v{round(r['speed'] * 100)}") for r in requests)


def test_a_clip_is_kept_only_when_the_command_net_hears_it_say_its_text() -> None:
    """KEHOACH 3.11: within the limit, and for a near miss nearer its own text than the wake word; a clip dropped
    before stays dropped."""
    cfg = load_yaml(CONFIG)
    cfg["synth"]["said"]["gap_permille"] = 100
    rows = [{"engine": "e", "id": f"clone_{n}", "text": "bừng ơi", "kept": n != 3} for n in range(5)]
    asked = {}

    def gaps_of(items: list[str], texts: list[list[str]]) -> list[list[int]]:
        asked.update(zip(items, texts, strict=True))
        heard = [[20, 60], [101, 300], [90, 40], [5, 80], [50, 50]]
        return [h[: len(t)] for h, t in zip(heard, texts, strict=True)]

    hard = synth.judged(cfg, "hard", rows, gaps_of)
    assert asked["synth_hard/e/clone_0.wav"] == ["bừng ơi", cfg["word"]]
    assert [c["kept"] for c in hard] == [True, False, False, False, False]
    assert (hard[0]["gap_permille"], hard[0]["word_gap_permille"]) == (20, 60)
    positives = synth.judged(cfg, "positives", rows, gaps_of)
    assert asked["synth_pos/e/clone_0.wav"] == [cfg["word"]]
    assert [c["kept"] for c in positives] == [True, False, True, False, True]
    assert "word_gap_permille" not in positives[0]


def clip(n: int, passed: bool, margin: float, rival: float, sha: str) -> dict:
    return {
        "engine": "e",
        "id": f"clone_{n}",
        "passed": passed,
        "margin": margin,
        "rivals": {"chào mi na": rival},
        "sha256": sha,
    }


def test_the_threshold_lets_the_configured_share_of_near_misses_pass_and_no_clip_repeats(tmp_path: Path) -> None:
    cfg = pinned()
    cfg["synth"]["false_accept"] = 0.1
    negatives = [clip(n, True, 0.0, float(n + 1), f"n{n}") for n in range(10)]
    negatives += [clip(10, False, 3.0, 0.5, "n10"), clip(11, True, 0.0, 9.5, "n9")]
    positives = [clip(0, True, 0.0, 0.0, "p0"), clip(1, False, 1.5, 0.0, "p1"), clip(2, False, 4.0, 0.0, "p2")]
    positives += [clip(3, True, 0.0, 0.0, "p0")]
    hard = [clip(0, True, 0.0, 5.0, "h0"), clip(1, True, 0.0, 1.0, "h1"), clip(2, True, 0.0, 9.0, "n9")]
    for name, rows in (("positives", positives), ("negatives", negatives), ("hard", hard)):
        (tmp_path / synth.SETS[name]).mkdir()
        clips.write_manifest(tmp_path / synth.SETS[name], {"clips": rows})
    margin = synth.select(cfg, tmp_path)
    assert margin == pytest.approx(2.0)
    kept = {
        s: [c["kept"] for c in yaml.safe_load((tmp_path / synth.SETS[s] / "manifest.yaml").read_text())["clips"]]
        for s in synth.SETS_KEPT
    }
    assert kept["positives"] == [True, True, False, False]
    assert kept["negatives"] == [False, False, *[True] * 8, False, False]
    assert kept["hard"] == [True, False, False]


def test_unheard_clips_are_all_kept_but_a_repeat(tmp_path: Path) -> None:
    """ADR-0040: with heard_back off the checker never runs, so selection keeps every clip and drops only repeats."""
    cfg = pinned()
    cfg["synth"]["heard_back"] = False
    rows = {
        "positives": [clip(0, True, 0.0, 0.0, "p0"), clip(1, True, 0.0, 0.0, "p0")],
        "negatives": [clip(0, True, 0.0, 0.0, "n0"), clip(1, True, 0.0, 0.0, "n1")],
    }
    for name, clipped in rows.items():
        (tmp_path / synth.SETS[name]).mkdir()
        clips.write_manifest(tmp_path / synth.SETS[name], {"clips": clipped})
    synth.select(cfg, tmp_path)
    kept = {
        name: [c["kept"] for c in yaml.safe_load((tmp_path / synth.SETS[name] / "manifest.yaml").read_text())["clips"]]
        for name in rows
    }
    assert kept == {"positives": [True, False], "negatives": [True, True]}


def test_selection_hears_only_the_sets_it_is_told_to(tmp_path: Path, monkeypatch) -> None:
    cfg = pinned()
    cfg["synth"]["heard_back"] = False
    cfg["synth"]["said"] = {"sets": ["positives"], "gap_permille": 100}
    for name in ("positives", "negatives"):
        (tmp_path / synth.SETS[name]).mkdir()
        rows = [clip(n, True, 0.0, 0.0, f"{name}{n}") | {"text": "t"} for n in range(2)]
        clips.write_manifest(tmp_path / synth.SETS[name], {"clips": rows})
    monkeypatch.setattr(said, "gaps", lambda spec, root, items, texts: [[500 * (n == 1)] for n in range(len(items))])
    synth.select(cfg, tmp_path)
    kept = {
        s: [c["kept"] for c in yaml.safe_load((tmp_path / synth.SETS[s] / "manifest.yaml").read_text())["clips"]]
        for s in ("positives", "negatives")
    }
    assert kept == {"positives": [True, False], "negatives": [True, True]}


class Spelling(torch.nn.Module):
    """A net that gives each unit of one text in turn, whatever it reads: 44 units and the blank, a frame every two
    hops, as the command net's front has it."""

    def __init__(self, text: str) -> None:
        super().__init__()
        self.units, self.chunk_multiple = [int(u) + 1 for u in ctc_score.variants(text)[0]], 16
        self.front = SimpleNamespace(hop_stride=2)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        logits = torch.full((1, ctc_score.n_classes(), x.shape[2] // 2), -8.0)
        logits[0, ctc_score.BLANK] = 8.0
        for k, unit in enumerate(self.units):
            logits[0, :, 4 + 2 * k] = -8.0
            logits[0, unit, 4 + 2 * k] = 8.0
        return logits


def test_the_gap_tells_the_text_a_clip_says_from_any_other(tmp_path: Path, monkeypatch) -> None:
    cfg = load_yaml(CONFIG)
    spec, trained = cfg["synth"]["said"], load_yaml(CTC_CONFIG)
    dims = front_of(trained)["features"]["n_bands"] + gate.N_PITCH
    net = gate.Ctc(Spelling(cfg["word"]), np.zeros(dims, np.float32), np.ones(dims, np.float32), [], [], trained)
    monkeypatch.setattr(gate, "load_ctc", lambda run: net)
    tone = 0.1 * np.sin(2 * np.pi * 200 * np.arange(grid.SAMPLE_RATE_HZ) / grid.SAMPLE_RATE_HZ)
    write_wav(tmp_path / "a.wav", tone)
    write_wav(tmp_path / "silent.wav", np.zeros(grid.SAMPLE_RATE_HZ // 2))
    ((word, other), (silent,)) = said.gaps(
        spec, tmp_path, ["a.wav", "silent.wav"], [[cfg["word"], "bật đèn"], ["bừng ơi"]]
    )
    assert word < 5 < spec["gap_permille"] < other
    assert silent > word


def test_a_clip_reaches_the_net_at_one_level_whatever_it_was_made_at(tmp_path: Path) -> None:
    """A near-silent clip is judged as the simulation plays it, brought up to a talker's level (wake.md 21)."""
    spec = load_yaml(CONFIG)["synth"]["said"]
    mel = Mel(MelConfig(**front_of(load_yaml(CTC_CONFIG))["features"]))
    tone = np.sin(2 * np.pi * 200 * np.arange(grid.SAMPLE_RATE_HZ) / grid.SAMPLE_RATE_HZ).astype(np.float32)
    loud, faint = (said.log_mel(g * tone, spec, mel, 40.0) for g in (0.5, 0.005))
    np.testing.assert_allclose(loud, faint, atol=0.05)
    lead = round(spec["pads_s"][0] * grid.SAMPLE_RATE_HZ / grid.HOP_SAMPLES)
    assert loud[lead + 5].max() - loud[2].max() > 5.0


def test_hard_families_fill_their_slots_and_never_say_the_word_or_a_held_out_phrase() -> None:
    cfg = pinned()
    cfg["synth"]["hard"] |= {
        "near_syllables": 3,
        "any_syllables": 2,
        "held_out": ["chào mẹ"],
        "families": [
            {"text": "chào {x}", "fill": "near"},
            {"text": "chào {x} na", "fill": "near"},
            {"text": "{x} mi na", "fill": "any"},
        ],
    }
    vocab = ["mẹ", "mi", "là", "tôi", "chào", "na", "có"]
    counts = {"mẹ": 9, "mi": 8, "là": 7, "tôi": 6, "chào": 5, "na": 4, "có": 1}
    stream = np.array([vocab.index(w) for w, n in counts.items() for _ in range(n)], dtype=np.int32)
    codes, tables = phrases.component_codes(vocab)
    texts = synth.hard_texts(cfg, stream, vocab, codes, tables)
    assert texts == ["chào mi", "chào là", "chào là na", "mẹ mi na", "mi mi na"]
    assert "chào mi na" not in texts and "chào mẹ" not in texts and "chào mẹ na" not in texts
    assert len(texts) == len(set(texts))
