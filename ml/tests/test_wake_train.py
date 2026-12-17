"""Wake training: the smoothing and lockout the device mirrors, labels around a positive's end, windows that hold
the whole label past the warm-up, louder, warped, tilted and stretched word windows, pitch weights, sentences for the
CTC side task, a tiny run that keeps its last weights and saves each evaluated one, board tables and scores that leave
out the sessions a run learnt, real positives without a pitch drawn evenly, masked hops left out of the loss, a run
scored with the network it was trained as, and household noise in disjoint pools without speech, counted per pool."""

from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import pytest
import yaml

from srpipe.core import corpus, splits
from srpipe.core.audio_io import write_wav
from srpipe.core.config import device_of, load_yaml
from srpipe.dsp.spec.mel import Mel, MelConfig, mel_to_hz
from srpipe.generated import grid
from srpipe.scenes import device
from srpipe.tasks.wake import CONFIG, data
from srpipe.tasks.wake.postproc.smooth import smooth, triggers

torch = pytest.importorskip("torch")

from srpipe.tasks.wake import eval as wake_eval  # noqa: E402
from srpipe.tasks.wake import train  # noqa: E402
from srpipe.tasks.wake.model.tcn import Tcn  # noqa: E402

BANDS = 8


def test_smoothing_averages_the_hops_so_far_and_a_lockout_swallows_repeats() -> None:
    np.testing.assert_allclose(smooth(np.array([1, 0, 1, 1, 0, 0]), 3), [1, 0.5, 2 / 3, 2 / 3, 2 / 3, 1 / 3])
    s = np.array([0, 0.9, 0.9, 0.1, 0.9, 0, 0, 0, 0.95, 0])
    assert triggers(s, 0.5, 3).tolist() == [1, 8]
    assert triggers(s, 0.5, 0).tolist() == [1, 2, 4, 8]
    assert triggers(s, 0.99, 3).tolist() == []


def processed(
    folder: Path, items: list[tuple[int, int, int]], rng: np.random.Generator, mark: bool, origin: str = "public"
) -> Path:
    """A finished build of items (n_frames, speech_first, speech_stop); positives carry a bump in band 0."""
    folder.mkdir(parents=True)
    feats, rows, offset = [], [], 0
    for n, first, stop in items:
        x = rng.normal(-8.0, 1.0, (n, BANDS)).astype(np.float32)
        if mark:
            x[first:stop, 0] += 6.0
        feats.append(x)
        rows.append(
            {
                "item": f"i{offset}",
                "origin": origin,
                "frame_offset": offset,
                "n_frames": n,
                "speech_frames": [first, stop],
            }
        )
        offset += n
    np.save(folder / "shard_00000.features.npy", np.concatenate(feats))
    (folder / "shard_00000.items.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))
    (folder / "shard_00001.items.jsonl").write_text("left over from a larger build, not in the manifest\n")
    listed = {"shard_00000.features.npy": "-", "shard_00000.items.jsonl": "-"}
    (folder / "manifest.yaml").write_text(yaml.safe_dump({"sha256": listed}))
    return folder


def test_labels_sit_around_the_end_of_a_positive_and_a_build_must_be_finished(tmp_path: Path) -> None:
    rng = np.random.default_rng(0)
    folder = processed(tmp_path / "pos", [(40, 10, 25), (40, 5, 20)], rng, mark=True)
    (shard,) = data.load_set(folder, True, (2, 3), "float16")
    assert shard.features.dtype == np.float16
    assert np.flatnonzero(shard.labels).tolist() == [23, 24, 25, 26, 27, 58, 59, 60, 61, 62]
    (negative,) = data.load_set(folder, False, (2, 3), "float32")
    assert not negative.labels.any()
    (folder / "manifest.yaml").unlink()
    with pytest.raises(FileNotFoundError, match="make wake-features"):
        data.load_set(folder, True, (2, 3), "float32")


def tiny_cfg() -> dict:
    """wake.yaml on a tiny net and window, its words changed by gain alone, since the other changes read real mel bands;
    noise and sentences as recorded, and every word whole and after quiet, until a test asks otherwise."""
    cfg = load_yaml(CONFIG)
    changes = ("word_warp", "word_tilt_db", "word_tempo", "parts", "talk_share", "noise_changed", "speech_changed")
    for change in (*changes, "talk_over_db", "other_gain_db"):
        cfg["train"].pop(change, None)
    cfg["model"] = {"kernel": 3, "channels": 4, "dilations": [1, 2]}
    cfg["train"] |= {"window_hops": 32, "warmup_hops": 8, "batch": 16, "steps": 40, "eval_every": 20}
    cfg["train"]["label_s"] = [0.032, 0.048]
    cfg["eval"]["thresholds"] = {"first": 0.05, "step": 0.05, "fine_from": 0.9, "fine_step": 0.01, "last": 0.95}
    return cfg


def test_windows_hold_the_label_past_the_warm_up(tmp_path: Path) -> None:
    rng = np.random.default_rng(1)
    around = data.label_hops(tiny_cfg()["train"]["label_s"])
    pos = data.load_set(processed(tmp_path / "p", [(60, 20, 40)] * 4, rng, True), True, around, "float16")
    neg = data.load_set(processed(tmp_path / "n", [(60, 0, 60)] * 4, rng, False), False, around, "float16")
    x, y = train.Windows(pos, neg, tiny_cfg(), np.random.default_rng(2)).batch()
    assert x.shape == (16, 32, BANDS) and y.shape == (16, 32)
    assert all(y[k, 8:].any() for k in range(4)) and not y[4:].any()


def test_a_louder_word_window_is_the_log_mel_of_louder_samples(tmp_path: Path) -> None:
    rng = np.random.default_rng(3)
    cfg = tiny_cfg()
    around = data.label_hops(cfg["train"]["label_s"])
    pos = data.load_set(processed(tmp_path / "p", [(60, 20, 40)] * 4, rng, True), True, around, "float16")
    neg = data.load_set(processed(tmp_path / "n", [(60, 0, 60)] * 4, rng, False), False, around, "float16")
    cfg["train"].pop("word_gain_db")
    plain = train.Windows(pos, neg, cfg, np.random.default_rng(4))
    doubled_db = 20.0 * math.log10(2.0)
    loud = tiny_cfg()
    loud["train"]["word_gain_db"] = [doubled_db, doubled_db]
    windows = train.Windows(pos, neg, loud, np.random.default_rng(4))
    mel = Mel(MelConfig(**device_of(cfg)["features"]))
    tone = 3000.0 * np.sin(2.0 * np.pi * 440.0 * np.arange(20 * grid.HOP_SAMPLES) / grid.SAMPLE_RATE_HZ)
    hops = (tone + rng.normal(0.0, 30.0, len(tone))).astype(np.int16).reshape(-1, grid.HOP_SAMPLES)

    def log_mel(scale: int) -> np.ndarray:
        stft = device.Stft()
        return np.stack([mel.log(stft.analyze(device.to_float(scale * h))) for h in hops]).astype(np.float32)

    quiet = log_mel(1)
    np.testing.assert_allclose(windows.word(quiet), log_mel(2), atol=1e-3)
    assert plain.word(quiet) is quiet


def test_pitch_weights_pull_the_draws_to_the_target_and_cap_any_item() -> None:
    spec = {"median_hz": 160.0, "spread_st": 3.0, "max_weight": 4.0}
    p = train.pitch_weights([100.0] * 80 + [160.0] * 20 + [None] * 10, spec)
    assert p.sum() == pytest.approx(1.0)
    assert p[80:100].sum() > 0.8 > p[:80].sum()
    assert p[80] / p[100] == pytest.approx(4.0)


def test_pitch_weighted_windows_draw_words_near_the_target_pitch(tmp_path: Path) -> None:
    rng = np.random.default_rng(9)
    cfg = tiny_cfg()
    cfg["train"]["f0_balance"] = {"median_hz": 167.0, "spread_st": 3.0, "max_weight": 5.0}
    around = data.label_hops(cfg["train"]["label_s"])
    pos = data.load_set(processed(tmp_path / "p", [(60, 20, 40)] * 8, rng, True), True, around, "float16")
    neg = data.load_set(processed(tmp_path / "n", [(60, 0, 60)] * 4, rng, False), False, around, "float16")
    f0 = {i["item"]: 167.0 if k % 2 else 100.0 for k, i in enumerate(i for s in pos for i in s.items)}
    windows = train.Windows(pos, neg, cfg, np.random.default_rng(10), f0_hz=f0)
    near = {e for e, item in zip(windows.real, f0, strict=True) if f0[item] == 167.0}
    drawn = [windows.real[k] for k in windows.drawn(len(windows.real), 4000, windows.real_p)]
    assert sum(e in near for e in drawn) > 0.9 * len(drawn)
    plain = train.Windows(pos, neg, tiny_cfg(), np.random.default_rng(10))
    assert plain.real_p is None and plain.hard_p is None


def test_sentences_carry_the_lead_before_them_their_units_and_nothing_too_long(tmp_path: Path) -> None:
    rng = np.random.default_rng(8)
    cfg = tiny_cfg()
    cfg["train"]["aux"] |= {"batch": 64, "max_s": 50 * grid.HOP_SAMPLES / grid.SAMPLE_RATE_HZ}
    around = data.label_hops(cfg["train"]["label_s"])
    (shard,) = data.load_set(
        processed(tmp_path / "n", [(30, 0, 30), (50, 0, 50), (60, 0, 60)], rng, False), False, around, "float32"
    )
    units = {"i0": [0, 5], "i30": [1, 2, 3]}
    sentences = train.Sentences([shard], units | {"i80": [4]}, cfg, np.random.default_rng(9))
    assert sorted(i[1] for i in sentences.items) == [0, 30]
    x, lengths, targets, counts = sentences.batch()
    lead = cfg["train"]["warmup_hops"]
    assert x.shape == (64, lead + lengths.max(), BANDS) and set(lengths.tolist()) == {30, 50}
    assert counts.sum() == len(targets) and set(targets.tolist()) <= {1, 2, 3, 4, 6}
    k = int(np.flatnonzero(lengths == 50)[0])
    np.testing.assert_array_equal(x[k, : lead + 50], shard.features[30 - lead : 80])
    j = int(np.flatnonzero(lengths == 30)[0])
    np.testing.assert_array_equal(x[j, lead : lead + 30], shard.features[:30])
    with pytest.raises(ValueError, match=r"aux\.max_s"):
        train.Sentences([shard], {"i80": [4]}, cfg, np.random.default_rng(9))


def test_a_tiny_run_keeps_its_last_weights_saves_each_evaluated_one_and_its_sweep_is_monotonic(tmp_path: Path) -> None:
    rng = np.random.default_rng(3)
    cfg = tiny_cfg()
    around = data.label_hops(cfg["train"]["label_s"])
    pos = [(60, 20, 40)] * 6
    neg = [(60, 0, 60)] * 6
    sets = {
        "train_pos": data.load_set(processed(tmp_path / "tp", pos, rng, True), True, around, "float16"),
        "train_neg": data.load_set(processed(tmp_path / "tn", neg, rng, False), False, around, "float16"),
        "val_pos": data.load_set(processed(tmp_path / "vp", pos, rng, True), True, around, "float32"),
        "val_neg": data.load_set(processed(tmp_path / "vn", neg, rng, False), False, around, "float32"),
    }
    units = {i["item"]: [3, 7, 3] for s in sets["train_neg"] for i in s.items}
    model, stats, history = train.train(cfg, sets, "cpu", units, tmp_path / "run")
    assert [row["step"] for row in history] == [20, 40] and stats["kept"] == history[-1]
    assert all(row["ctc_loss"] > 0 for row in history)
    last = torch.load(wake_eval.checkpoint(tmp_path / "run", 40))
    assert last.keys() == model.state_dict().keys() and wake_eval.checkpoint(tmp_path / "run", 20).exists()
    assert all(torch.equal(last[k], v) for k, v in model.state_dict().items())
    result = wake_eval.sweep(model, sets["val_pos"], sets["val_neg"], stats["mean"], stats["std"], cfg, "cpu")
    assert result.positives == 6 and np.all(np.diff(result.recall) <= 0)
    assert np.all(np.diff(result.false_accepts_per_hour) <= 0)
    _, _, plain = train.train(cfg, sets, "cpu")
    assert "ctc_loss" not in plain[-1]


@pytest.mark.skipif(not torch.cuda.is_available(), reason="the run-to-run spread is the GPU's")
def test_two_runs_of_one_seed_on_the_gpu_end_with_the_same_weights_and_figures(tmp_path: Path) -> None:
    rng = np.random.default_rng(13)
    cfg = tiny_cfg()
    around = data.label_hops(cfg["train"]["label_s"])
    pos = [(60, 20, 40)] * 6
    neg = [(60, 0, 60)] * 6
    sets = {
        "train_pos": data.load_set(processed(tmp_path / "tp", pos, rng, True), True, around, "float16"),
        "train_neg": data.load_set(processed(tmp_path / "tn", neg, rng, False), False, around, "float16"),
        "val_pos": data.load_set(processed(tmp_path / "vp", pos, rng, True), True, around, "float32"),
        "val_neg": data.load_set(processed(tmp_path / "vn", neg, rng, False), False, around, "float32"),
    }
    units = {i["item"]: [3, 7, 3] for s in sets["train_neg"] for i in s.items}
    runs = [train.train(cfg, sets, "cuda", units) for _ in range(2)]
    (first, _, history), (second, _, again) = runs
    assert history == again
    assert all(torch.equal(v, second.state_dict()[k]) for k, v in first.state_dict().items())
    cfg["train"]["seed"] += 1
    other, _, _ = train.train(cfg, sets, "cuda", units)
    assert not all(torch.equal(v, other.state_dict()[k]) for k, v in first.state_dict().items())


def test_a_sweep_of_shards_held_on_the_device_gives_the_figures_of_one_read_from_the_file(tmp_path: Path) -> None:
    rng = np.random.default_rng(12)
    cfg = tiny_cfg()
    around = data.label_hops(cfg["train"]["label_s"])
    pos = data.load_set(processed(tmp_path / "p", [(60, 20, 40)] * 4, rng, True), True, around, "float32")
    neg = data.load_set(processed(tmp_path / "n", [(60, 0, 60)] * 4, rng, False), False, around, "float32")
    torch.manual_seed(12)
    model = Tcn(BANDS, **cfg["model"]).eval()
    mean, std = train.band_stats(pos + neg)
    read = wake_eval.sweep(model, pos, neg, mean, std, cfg, "cpu")
    on_device = [wake_eval.held(s, mean, std, "cpu") for s in (pos, neg)]
    kept = wake_eval.held_sweep(model, *on_device, cfg)
    for name, value in vars(read).items():
        np.testing.assert_array_equal(getattr(kept, name), value)
    (off,) = wake_eval.held(neg[:1], mean + 1.0, std, "cpu")
    file_probs = wake_eval.probabilities(model, neg[0], mean, std, "cpu")
    assert not np.array_equal(wake_eval.net_probabilities(model, off.inputs), file_probs)


def test_hard_windows_take_their_share_hold_the_phrase_and_carry_no_label(tmp_path: Path) -> None:
    rng = np.random.default_rng(4)
    cfg = tiny_cfg()
    cfg["train"]["hard_share"] = 0.25
    around = data.label_hops(cfg["train"]["label_s"])
    pos = data.load_set(processed(tmp_path / "p", [(60, 20, 40)] * 4, rng, True), True, around, "float16")
    neg = data.load_set(processed(tmp_path / "n", [(60, 0, 60)] * 4, rng, False), False, around, "float16")
    tts = data.load_set(processed(tmp_path / "h", [(60, 20, 40)] * 4, rng, True, "synth"), False, around, "float16")
    windows = train.Windows(pos, neg, cfg, np.random.default_rng(5), tts)
    assert windows.counts() == (4, 4, 8)
    x, y = windows.batch()
    assert x.shape == (16, 32, BANDS) and not y[4:].any()
    after, warmup = around[1], cfg["train"]["warmup_hops"]
    for _ in range(50):
        shard_index, item = windows.hard_items[int(windows.rng.integers(len(windows.hard_items)))]
        first, end = (item["frame_offset"] + f for f in item["speech_frames"])
        _, _, (begin, stop) = windows.placed(tts[shard_index], first, end)
        assert begin < stop and warmup <= stop <= cfg["train"]["window_hops"] - after
    cfg["train"]["word_s"] = 0.32

    def last_hop(drawer: train.Windows, shard: data.Shard, item: dict) -> int:
        """The shard's hop a near miss's window ends at, its features numbering the hops."""
        shard.features[:] = np.arange(len(shard.features))[:, None]
        return int(drawer.near_miss(shard, item)[0][-1, 0])

    cfg["train"].pop("word_gain_db")
    corpus = data.load_set(processed(tmp_path / "c", [(60, 10, 50)] * 2, rng, False), False, around, "float16")
    spoken = train.Windows(pos, neg, cfg, np.random.default_rng(6), corpus)
    for k, item in spoken.hard_items:
        first, end = (item["frame_offset"] + f for f in item["speech_frames"])
        width = cfg["train"]["window_hops"]
        assert all(max(first, width - 1) <= last_hop(spoken, corpus[k], item) < end + after for _ in range(20))
    words = data.load_set(processed(tmp_path / "w", [(60, 20, 35)] * 2, rng, False), False, around, "float16")
    said = train.Windows(pos, neg, cfg, np.random.default_rng(6), words)
    for k, item in said.hard_items:
        end = item["frame_offset"] + item["speech_frames"][1]
        assert all(end + after <= last_hop(said, words[k], item) + 1 <= end + after + said.slack for _ in range(20))
    assert train.Windows(pos, neg, cfg, np.random.default_rng(7)).counts() == (4, 0, 12)


def test_onset_windows_end_in_the_first_seconds_of_a_negative_sentence(tmp_path: Path) -> None:
    cfg = tiny_cfg()
    cfg["train"] |= {"onset_share": 0.5, "onset_s": 0.16}
    around = data.label_hops(cfg["train"]["label_s"])
    pos = data.load_set(
        processed(tmp_path / "p", [(60, 20, 40)] * 4, np.random.default_rng(10), True), True, around, "float16"
    )
    items = [
        {"item": f"s{k}", "origin": "public", "frame_offset": 100 * k, "n_frames": 100, "speech_frames": [50, 95]}
        for k in range(4)
    ]
    position = np.arange(400, dtype=np.float32)[:, None].repeat(BANDS, axis=1)
    windows = train.Windows(
        pos, [data.Shard(position, np.zeros(400, np.uint8), items, False)], cfg, np.random.default_rng(11)
    )
    n_pos, _, n_neg = windows.counts()
    x, y = windows.batch()
    stops = x[n_pos : n_pos + round(n_neg * 0.5), -1, 0] + 1
    first = [i["frame_offset"] + i["speech_frames"][0] for i in items]
    assert all(any(f < stop <= f + windows.onset_hops for f in first) for stop in stops) and not y[n_pos:].any()


def test_real_speech_takes_its_share_of_the_positives_however_few_its_clips(tmp_path: Path) -> None:
    rng = np.random.default_rng(8)
    cfg = tiny_cfg()
    cfg["train"]["real_share"] = 0.5
    around = data.label_hops(cfg["train"]["label_s"])
    tts = data.load_set(processed(tmp_path / "t", [(60, 20, 40)] * 8, rng, True, "synth"), True, around, "float16")
    real = data.load_set(processed(tmp_path / "r", [(60, 20, 40)], rng, True), True, around, "float16")
    neg = data.load_set(processed(tmp_path / "n", [(60, 0, 60)] * 4, rng, False), False, around, "float16")
    windows = train.Windows(tts + real, neg, cfg, np.random.default_rng(9))
    assert (len(windows.real), len(windows.synth), windows.real_count(4)) == (1, 8, 2)
    for _ in range(20):
        assert [shard for shard, _ in windows.positive_ends(4)].count(1) == 2
    assert "each of 1 real positives about 80 times, each of 8 TTS positives about 10 times" in train.coverage(
        cfg, windows
    )
    assert train.Windows(tts, neg, cfg, np.random.default_rng(9)).real_count(4) == 0
    assert train.Windows(real, neg, cfg, np.random.default_rng(9)).real_count(4) == 4
    cfg["train"]["real_share"] = 0.01
    rare = train.Windows(real + tts, neg, cfg, np.random.default_rng(9))
    drawn = [rare.real_count(32) for _ in range(4000)]
    assert set(drawn) == {0, 1} and abs(np.mean(drawn) - 0.32) < 0.03


def test_board_rows_keep_their_columns_when_a_prompt_lists_phrases() -> None:
    results = [
        wake_eval.BoardSession("s1", "wake", "chào mi na", 40.0, [0.9, 0.2], 1, 0),
        wake_eval.BoardSession("s2", "neg", "chào mi | mi na | chào mẹ", 60.0, [0.1], 0, 0),
    ]
    rows = [line for line in wake_eval.board_table(results, 0.5).splitlines() if line.startswith("| s")]
    header = wake_eval.board_table([], 0.5).splitlines()[2]
    assert len(rows) == 2
    assert all(row.replace("\\|", "").count("|") == header.count("|") for row in rows)


def test_a_run_is_scored_with_its_own_network_and_the_current_scoring_rules(tmp_path: Path) -> None:
    cfg = load_yaml(CONFIG)
    trained = cfg | {"model": cfg["model"] | {"channels": cfg["model"]["channels"] // 4}, "features": "trained.yaml"}
    (tmp_path / "config.resolved.yaml").write_text(yaml.safe_dump(trained), encoding="utf-8")
    net = Tcn(BANDS, **trained["model"])
    torch.save(net.state_dict(), tmp_path / "model.pt")
    np.savez(tmp_path / "band_stats.npz", mean=np.zeros(BANDS), std=np.ones(BANDS))
    history = [{"step": 10, "threshold": 0.6}, {"step": 20, "threshold": 0.8}]
    (tmp_path / "metrics.yaml").write_text(yaml.safe_dump({"val": history[-1], "history": history}), encoding="utf-8")
    earlier = Tcn(BANDS, **trained["model"])
    wake_eval.checkpoint(tmp_path, 10).parent.mkdir()
    torch.save(earlier.state_dict(), wake_eval.checkpoint(tmp_path, 10))
    scoring = cfg | {"eval": cfg["eval"] | {"smooth_hops": 3}}
    model, stats, used, threshold = wake_eval.load_run(tmp_path, scoring)
    assert threshold == 0.8 and len(stats["mean"]) == BANDS
    assert model.inp.out_channels == trained["model"]["channels"]
    assert used["model"] == trained["model"] and used["features"] == "trained.yaml"
    assert used["eval"]["smooth_hops"] == 3
    model, _, _, threshold = wake_eval.load_run(tmp_path, scoring, 10)
    assert threshold == 0.6 and torch.equal(model.inp.weight, earlier.inp.weight)
    with pytest.raises(ValueError, match="no step 30"):
        wake_eval.load_run(tmp_path, scoring, 30)


def test_a_wake_session_for_another_word_is_scored_as_a_negative() -> None:
    word = corpus.sounds("trợ lý")
    assert wake_eval.session_kind("wake", "Trợ lý!", word) == "wake"
    assert wake_eval.session_kind("wake", "trợ lí", word) == "wake"
    assert wake_eval.session_kind("wake", "chào mi na", word) == "neg"
    assert wake_eval.session_kind("cmd", "trợ lý bật đèn", word) == "cmd"
    assert wake_eval.session_kind("cmd", "yes", corpus.sounds("yes")) == "wake"


def test_board_items_without_a_pitch_are_drawn_evenly_under_pitch_balance(tmp_path: Path) -> None:
    rng = np.random.default_rng(11)
    cfg = tiny_cfg()
    cfg["train"] |= {"f0_balance": {"median_hz": 167.0, "spread_st": 3.0, "max_weight": 5.0}, "real_share": 0.5}
    around = data.label_hops(cfg["train"]["label_s"])
    tts = data.load_set(processed(tmp_path / "t", [(60, 20, 40)] * 4, rng, True, "synth"), True, around, "float16")
    board = data.load_set(processed(tmp_path / "b", [(60, 20, 40)] * 3, rng, True, "board"), True, around, "float16")
    neg = data.load_set(processed(tmp_path / "n", [(60, 0, 60)] * 4, rng, False), False, around, "float16")
    hard = data.load_set(processed(tmp_path / "h", [(60, 20, 40)] * 2, rng, False, "board"), False, around, "float16")
    windows = train.Windows(tts + board, neg, cfg, np.random.default_rng(12), hard, f0_hz={"elsewhere": 120.0})
    assert len(windows.real) == 3 and np.allclose(windows.real_p, 1 / 3)
    assert len(windows.hard_items) == 2 and np.allclose(windows.hard_p, 1 / 2)


def test_the_board_score_leaves_out_the_sessions_a_run_learnt(tmp_path: Path, monkeypatch) -> None:
    cfg = load_yaml(CONFIG) | {"word": "vừng ơi"}
    rows = [("s1", "wake", "vừng ơi"), ("s2", "wake", "vừng ơi"), ("s3", "neg", "mừng ơi")]
    lines = ["session,board,pcm_shift,kind,prompt"] + [f"{s},board_b,13,{k},{p}" for s, k, p in rows]
    (tmp_path / "b.csv").write_text("\n".join(lines) + "\n", encoding="utf-8")
    for s, _, _ in rows:
        (tmp_path / "raw" / "device" / "board_b" / s).mkdir(parents=True)
    cfg["eval"] = cfg["eval"] | {"board": {"manifest": "b.csv", "pcm_shift": 13}}
    vad = np.zeros(200, dtype=bool)
    vad[50:80] = True
    monkeypatch.setattr(wake_eval, "session_features", lambda *_: (np.zeros((200, BANDS), np.float32), vad))
    model = Tcn(BANDS, kernel=3, channels=4, dilations=[1, 2]).eval()
    paths = {"manifests": tmp_path, "raw": tmp_path / "raw"}
    mean, std = np.zeros(BANDS, np.float32), np.ones(BANDS, np.float32)
    score_of = wake_eval.float_scorer(model, mean, std, cfg, "cpu")
    results = wake_eval.board(score_of, cfg, paths, 0.5, frozenset({"s2"}))
    assert [(r.session, r.kind) for r in results] == [("s1", "wake"), ("s3", "neg")]
    flat = wake_eval.board(lambda features, _: np.zeros(len(features)), cfg, paths, 0.5)
    assert [r.peaks for r in flat] == [[0.0]] * 3 and sum(r.triggers for r in flat) == 0
    old = tmp_path / "old_run"
    old.mkdir()
    (old / "config.resolved.yaml").write_text(yaml.safe_dump({"eval": {}}), encoding="utf-8")
    assert wake_eval.learnt_sessions(old) == frozenset()
    assert "same speaker, same room" in wake_eval.board_report(results, 0.5, frozenset({"s2"}))


def changing(change: str, span: list[float], tmp_path: Path) -> train.Windows:
    """Windows over tiny shards whose words take only one change, its range span."""
    rng = np.random.default_rng(5)
    cfg = tiny_cfg()
    cfg["train"].pop("word_gain_db")
    cfg["train"][change] = span
    around = data.label_hops(cfg["train"]["label_s"])
    pos = data.load_set(processed(tmp_path / "p", [(60, 20, 40)] * 2, rng, True), True, around, "float16")
    neg = data.load_set(processed(tmp_path / "n", [(60, 0, 60)] * 2, rng, False), False, around, "float16")
    return train.Windows(pos, neg, cfg, np.random.default_rng(6))


def test_a_warped_word_moves_its_energy_to_the_bands_of_its_scaled_frequencies(tmp_path: Path) -> None:
    windows = changing("word_warp", [1.1, 1.1], tmp_path)
    hz = mel_to_hz(windows.centres_mel)
    x = np.full((4, len(hz)), math.log(1e-3), np.float32)
    x[:, 30] = 0.0
    moved = windows.word(x)
    assert abs(int(np.argmax(moved[0])) - int(np.argmin(np.abs(hz - 1.1 * hz[30])))) <= 1
    assert np.argmax(moved[0]) > 30 and moved.dtype == x.dtype


def test_a_tilted_word_gains_its_db_an_octave_about_the_pivot(tmp_path: Path) -> None:
    windows = changing("word_tilt_db", [3.0, 3.0], tmp_path)
    x = np.zeros((4, len(windows.octaves)), np.float32)
    gained_db = (windows.word(x) - x) * 10.0 / math.log(10.0)
    np.testing.assert_allclose(gained_db[0], 3.0 * windows.octaves, atol=1e-3)


def test_a_faster_window_takes_the_nearest_source_hops_and_their_labels(tmp_path: Path) -> None:
    windows = changing("word_tempo", [1.15, 1.15], tmp_path)
    width = windows.cfg["window_hops"]
    labels = np.zeros(80, np.uint8)
    labels[50:60] = 1
    shard = data.Shard(np.repeat(np.arange(80, dtype=np.float32)[:, None], BANDS, axis=1), labels, [], True)
    x, y = windows.cut(shard, 70, 1.15)
    hops = x[:, 0].astype(int)
    assert len(hops) == width and hops[-1] == 69 and np.all(np.diff(hops) >= 1) and np.all(np.diff(hops) <= 2)
    assert np.array_equal(y, labels[hops]) and 8 <= int(y.sum()) <= 9
    x, y = windows.cut(shard, 70)
    assert x[:, 0].tolist() == list(range(70 - width, 70))


def test_word_windows_at_any_tempo_hold_their_label_past_the_warm_up(tmp_path: Path) -> None:
    windows = changing("word_tempo", [0.85, 1.15], tmp_path)
    for _ in range(20):
        _, y = windows.batch()
        n_pos = windows.counts()[0]
        assert all(y[k, windows.cfg["warmup_hops"] :].any() for k in range(n_pos))


def test_masked_hops_hold_no_word_and_add_nothing_to_the_loss(tmp_path: Path) -> None:
    rng = np.random.default_rng(13)
    cfg = tiny_cfg()
    around = data.label_hops(cfg["train"]["label_s"])
    folder = processed(tmp_path / "b", [(60, 20, 40)] * 3, rng, True, "board")
    listing = folder / "shard_00000.items.jsonl"
    items = [json.loads(line) for line in listing.read_text().splitlines()]
    items[1] |= {"ignore": True}
    listing.write_text("".join(json.dumps(i) + "\n" for i in items))
    board = data.load_set(folder, True, around, "float16")
    windows = train.Windows(board, board, cfg, np.random.default_rng(14))
    assert len(windows.ends) == 2 and (board[0].labels == data.IGNORED).sum() == 20
    sets = {
        "train_pos": board,
        "train_neg": data.load_set(processed(tmp_path / "n", [(60, 0, 60)] * 4, rng, False), False, around, "float16"),
        "val_pos": data.load_set(processed(tmp_path / "vp", [(60, 20, 40)] * 2, rng, True), True, around, "float32"),
        "val_neg": data.load_set(processed(tmp_path / "vn", [(60, 0, 60)] * 2, rng, False), False, around, "float32"),
    }
    _, _, history = train.train(cfg, sets, "cpu")
    assert all(np.isfinite(row["loss"]) for row in history)


def audioset_labels(folder: Path, rows: dict[str, list[str]]) -> Path:
    """AudioSet's class index and segment lists under folder, each id of rows in one list with its class names."""
    names = sorted({n for classes in rows.values() for n in classes} | {"Speech", "Music"})
    mids = {n: f"/m/{k:03d}" for k, n in enumerate(names)}
    folder.mkdir(parents=True)
    index = [f'{k},{mids[n]},"{n}"' for k, n in enumerate(names)]
    (folder / corpus.AUDIOSET_CLASS_INDEX).write_text("index,mid,display_name\n" + "\n".join(index) + "\n")
    lists = {name: ["# YTID, start_seconds, end_seconds, positive_labels"] for name in corpus.AUDIOSET_SEGMENT_LISTS}
    for k, (clip, classes) in enumerate(rows.items()):
        listing = corpus.AUDIOSET_SEGMENT_LISTS[k % len(lists)]
        lists[listing].append(f'{clip}, 30.000, 40.000, "{",".join(mids[n] for n in classes)}"')
    for name, lines in lists.items():
        (folder / name).write_text("\n".join(lines) + "\n")
    return folder


def noise_raw(raw: Path, files: list[str]) -> Path:
    for name in files:
        write_wav(raw / "noise" / "dns" / name, np.zeros(grid.HOP_SAMPLES))
    return raw


NOISE_SPEC = {
    "audioset": "noise/dns",
    "labels": "noise/labels",
    "exclude": ["Speech", "Music"],
    "pools": [
        {"name": "door", "prefix": "noise/dns/door_"},
        {"name": "saw", "labels": ["Sawing"]},
        {"name": "tools", "labels": ["Power tool"]},
    ],
}


def test_household_noise_pools_are_disjoint_and_leave_out_speech_and_rejects(tmp_path: Path) -> None:
    raw = noise_raw(tmp_path, ["door_1.wav", "door_2.wav", *(f"{c * 11}.wav" for c in "ABCDE")])
    rows = {
        "AAAAAAAAAAA": ["Sawing"],
        "BBBBBBBBBBB": ["Sawing", "Power tool"],
        "CCCCCCCCCCC": ["Sawing", "Speech"],
        "DDDDDDDDDDD": ["Power tool"],
        "EEEEEEEEEEE": ["Music", "Power tool"],
    }
    audioset_labels(raw / "noise" / "labels", rows)
    pools = data.noise_pools(NOISE_SPEC, raw, {"noise/dns/door_2.wav"})
    assert pools == {
        "door": ["noise/dns/door_1.wav"],
        "saw": ["noise/dns/AAAAAAAAAAA.wav", "noise/dns/BBBBBBBBBBB.wav"],
        "tools": ["noise/dns/DDDDDDDDDDD.wav"],
    }


def test_a_noise_pool_naming_a_class_audioset_has_not_is_refused(tmp_path: Path) -> None:
    raw = noise_raw(tmp_path, ["AAAAAAAAAAA.wav"])
    audioset_labels(raw / "noise" / "labels", {"AAAAAAAAAAA": ["Sawing"]})
    spec = NOISE_SPEC | {"pools": [{"name": "saw", "labels": ["Sawing", "Hand saw"]}]}
    with pytest.raises(ValueError, match="Hand saw"):
        data.noise_pools(spec, raw, set())


def test_a_trigger_is_put_on_the_clip_last_begun_before_it() -> None:
    hop = grid.HOP_SAMPLES
    spans = [(10 * hop, 30 * hop, "a.wav"), (50 * hop, 60 * hop, "b.wav")]
    lag = device.CHAIN_LAG_HOPS
    assert wake_eval.begun_before(spans, 5 + lag) == ""
    assert wake_eval.begun_before(spans, 40 + lag) == "a.wav"
    assert wake_eval.begun_before(spans, 50 + lag) == "b.wav"


def test_the_noise_table_counts_each_pool_and_all() -> None:
    sessions = [
        wake_eval.NoiseSession("door", 1800.0, ["x/door_1.wav", "x/door_1.wav"]),
        wake_eval.NoiseSession("saw", 3600.0, []),
    ]
    rows = wake_eval.noise_table({"door": 4, "saw": 2}, sessions, 0.8).splitlines()
    assert rows[4] == "| door | 4 | 0.50 | 2 | 4.0 | door_1.wav x2 |"
    assert rows[5] == "| saw | 2 | 1.00 | 0 | 0.0 |  |"
    assert rows[6] == "| all | 6 | 1.50 | 2 | 1.3 | door_1.wav x2 |"


def test_a_noise_clip_belongs_to_the_recording_it_was_cut_from() -> None:
    assert data.noise_source("noise/dns/door_Freesound_validated_182324_3.wav") == "door_Freesound_validated_182324"
    assert data.noise_source("noise/musan/noise-free-sound-0258.wav") == "noise-free-sound-0258"
    assert data.noise_source("noise/dns/abcdefgh_12.wav") == "abcdefgh_12"
    assert data.noise_source("noise/fsd50k/FSD50K.dev_audio/64760.wav@0.100-2.300") == "64760"
    assert data.noise_source("noise/qut_noise/HOME-KITCHEN-1.wav@30.000-60.000") == "HOME-KITCHEN-1"


CC0, CC_BY, CC_BY_NC = (
    "http://creativecommons.org/publicdomain/zero/1.0/",
    "http://creativecommons.org/licenses/by/3.0/",
    "http://creativecommons.org/licenses/by-nc/3.0/",
)


def fsd50k_tree(raw: Path, parts: dict[str, dict[str, tuple[list[str], str]]]) -> None:
    """FSD50K's vocabulary, ground truth and clips_info under raw/noise/fsd50k: per part, fname -> (labels, licence)."""
    root = raw / "noise" / "fsd50k"
    (root / "FSD50K.ground_truth").mkdir(parents=True)
    (root / "FSD50K.metadata").mkdir(parents=True)
    names = sorted({n for clips in parts.values() for labels, _ in clips.values() for n in labels} | {"Speech"})
    (root / "FSD50K.ground_truth" / "vocabulary.csv").write_text(
        "".join(f"{k},{n},/m/{k}\n" for k, n in enumerate(names))
    )
    for part, clips in parts.items():
        lines = ["fname,labels,mids"] + [f'{f},"{",".join(labels)}",/m/0' for f, (labels, _) in clips.items()]
        (root / "FSD50K.ground_truth" / f"{part}.csv").write_text("\n".join(lines) + "\n")
        info = {f: {"license": licence} for f, (_, licence) in clips.items()}
        (root / "FSD50K.metadata" / f"{part}_clips_info_FSD50K.json").write_text(json.dumps(info))


FSD_SPEC = NOISE_SPEC | {
    "fsd50k": "noise/fsd50k",
    "licences": [CC0, CC_BY],
    "fsd_exclude": ["Speech"],
    "pools": [{"name": "desk", "fsd50k": ["Typing"]}, {"name": "furniture", "fsd50k": ["Door"]}],
}


def test_fsd50k_pools_take_open_licences_and_leave_out_speech_and_what_dns_holds(tmp_path: Path) -> None:
    raw = noise_raw(tmp_path, ["door_Freesound_validated_222_0.wav"])
    audioset_labels(raw / "noise" / "labels", {})
    dev = {
        "111": (["Typing"], CC0),
        "222": (["Typing"], CC_BY),
        "333": (["Typing", "Speech"], CC0),
        "444": (["Typing"], CC_BY_NC),
    }
    fsd50k_tree(raw, {"dev": dev, "eval": {"555": (["Door"], CC_BY)}})
    pools = data.noise_pools(FSD_SPEC, raw, set())
    assert pools == {
        "desk": ["noise/fsd50k/FSD50K.dev_audio/111.wav"],
        "furniture": ["noise/fsd50k/FSD50K.eval_audio/555.wav"],
    }
    with pytest.raises(ValueError, match="Drawer"):
        data.noise_pools(FSD_SPEC | {"pools": [{"name": "drawers", "fsd50k": ["Drawer"]}]}, raw, set())


def test_a_folder_pool_takes_every_file_its_glob_finds_below_it(tmp_path: Path) -> None:
    raw = noise_raw(tmp_path, [])
    audioset_labels(raw / "noise" / "labels", {})
    for name in ("music/fma/a.wav", "music/jamendo/b.wav", "speech/c.wav"):
        write_wav(raw / "noise" / "musan" / name, np.zeros(grid.HOP_SAMPLES))
    spec = NOISE_SPEC | {"pools": [{"name": "music", "dir": "noise/musan/music"}]}
    assert data.noise_pools(spec, raw, set()) == {
        "music": ["noise/musan/music/fma/a.wav", "noise/musan/music/jamendo/b.wav"]
    }


CUT = {"frame_s": 0.1, "pad_s": 0.1, "min_s": 0.5, "silent_dbfs": -70.0, "rail_share": 0.01, "full_scale": 0.999}
TRIM = CUT | {"kind": "trim", "below_peak_db": 40.0}
LONG = CUT | {"kind": "long", "floor_percentile": 10, "above_floor_db": 10.0, "gap_s": 0.3, "span_s": 2.0}


def test_a_trim_keeps_one_padded_span_from_the_first_to_the_last_sound() -> None:
    levels, rails = np.full(50, -90.0), np.zeros(50)
    levels[10:20], levels[30] = -20.0, -25.0
    assert data.sound_spans(levels, rails, 0.1, TRIM) == [pytest.approx((0.9, 3.2))]
    assert data.sound_spans(np.full(50, -80.0), rails, 0.1, TRIM) == []
    clipped = rails.copy()
    clipped[12:20] = 0.5
    assert data.sound_spans(levels, clipped, 0.1, TRIM) == []


def test_a_long_cut_joins_near_runs_splits_long_ones_and_drops_short_ones() -> None:
    levels, rails = np.full(100, -60.0), np.zeros(100)
    levels[10:15], levels[17:20] = -30.0, -30.0
    levels[40:41] = -30.0
    levels[60:90] = -30.0
    spans = data.sound_spans(levels, rails, 0.1, LONG)
    assert [(round(a, 1), round(b, 1)) for a, b in spans] == [(0.9, 2.1), (5.9, 7.9), (7.9, 9.1)]


def test_frame_levels_read_block_by_block_match_the_whole_file(tmp_path: Path, monkeypatch) -> None:
    rate, frame_s = 16000, 0.01
    x = np.concatenate([np.full(1600, 0.1), np.full(1600, 1.0), np.full(1650, 0.01)])
    path = tmp_path / "a.wav"
    import soundfile as sf

    sf.write(path, np.stack([x, x], axis=1), rate, subtype="FLOAT")
    monkeypatch.setattr(data, "FRAMES_A_BLOCK", 7)
    levels, rails = data.frame_levels(path, frame_s, 0.999)
    assert len(levels) == len(rails) == 30
    assert np.allclose(levels[:10], -20.0) and np.allclose(levels[10:20], 0.0) and np.allclose(levels[20:], -40.0)
    assert rails[:10].max() == 0.0 and rails[10:20].min() == 1.0


def test_cut_pools_give_spans_of_sound_and_cap_a_pool_at_its_hours(tmp_path: Path) -> None:
    import soundfile as sf

    raw, rate = tmp_path, 16000
    x = np.zeros(10 * rate)
    x[rate : 5 * rate] = 0.2 * np.sin(np.arange(4 * rate) * 0.3)
    for k in range(3):
        (raw / "noise" / "long").mkdir(parents=True, exist_ok=True)
        sf.write(raw / "noise" / "long" / f"r{k}.wav", x, rate)
    pools = {"long": [f"noise/long/r{k}.wav" for k in range(3)], "whole": ["noise/dns/x.wav"]}
    spec = {
        "seed": 1,
        "workers": 1,
        "cuts": {"long": LONG | {"pad_s": 0.0}},
        "pools": [{"name": "long", "cut": "long", "max_hours": 4.0 / 3600.0}, {"name": "whole"}],
    }
    out = data.cut_pools(pools, spec, raw)
    assert out["whole"] == ["noise/dns/x.wav"]
    assert len(out["long"]) == 2 and all("@" in s and data.span_seconds(s) == pytest.approx(2.0) for s in out["long"])
    with pytest.raises(ValueError, match="whole"):
        data.cut_pools(
            pools, spec | {"pools": [{"name": "long", "cut": "long"}, {"name": "whole", "max_hours": 1.0}]}, raw
        )


def test_the_noise_split_keeps_each_recording_in_one_role(tmp_path: Path) -> None:
    raw = noise_raw(tmp_path / "raw", [f"door_Freesound_validated_{n}_{k}.wav" for n in range(40) for k in range(3)])
    audioset_labels(raw / "noise" / "labels", {})
    screened = tmp_path / "interim" / "screen"
    screened.mkdir(parents=True)
    (screened / "rejects.tsv").write_text("item\tcorpus\treason\tseconds\n")
    spec = NOISE_SPEC | {"split": "n1", "seed": 4, "roles": {"val": 0.2, "test": 0.2}, "pools": NOISE_SPEC["pools"][:1]}
    paths = {"raw": raw, "interim": tmp_path / "interim", "splits": tmp_path / "splits"}
    out = data.noise_split({"noise": spec}, paths)
    assert splits.check_version(out) == []
    roles = {}
    for role in ("train", "val", "test"):
        for item in data.read_noise_split(paths, spec, role)["door"]:
            roles.setdefault(data.noise_source(item), set()).add(role)
    assert len(roles) == 40 and all(len(r) == 1 for r in roles.values())
    assert {next(iter(r)) for r in roles.values()} == {"train", "val", "test"}
    noise_raw(raw, [f"typing_Freesound_validated_{n}_0.wav" for n in range(60)])
    typing = {"name": "typing", "prefix": "noise/dns/typing_"}
    wider = spec | {"split": "n2", "pools": [*spec["pools"], typing]}

    def moved(more: dict) -> int:
        data.noise_split({"noise": more}, paths)
        told = {data.noise_source(i): r for r in roles_named for i in data.read_noise_split(paths, more, r)["door"]}
        return sum(told[source] != next(iter(role)) for source, role in roles.items())

    roles_named = ("train", "val", "test")
    assert moved(wider | {"base": "n1"}) == 0, "a recording of the base split changed its role"
    assert moved(wider) > 0, "the new recordings must shift the draw, or base proves nothing"
    test_file = out / "test_noise.txt"
    row = splits.read_split(out / "train_noise.txt")[0]
    test_file.write_text(test_file.read_text() + "\t".join((row.item, row.spk, row.room, row.origin)) + "\n")
    assert any("sits in" in problem for problem in splits.check_version(out))


def sweep_of(rates: list[float]) -> wake_eval.Sweep:
    return wake_eval.Sweep(np.array([0.5, 0.6, 0.7, 0.8]), np.array([0.9, 0.8, 0.7, 0.6]), np.array(rates), 10, 1.0)


def test_a_threshold_keeps_both_speech_and_noise_within_the_target() -> None:
    speech, noise = sweep_of([5.0, 2.0, 1.0, 0.0]), sweep_of([40.0, 20.0, 3.0, 1.0])
    assert wake_eval.operating_point(speech, 3.0) == (0.6, 0.8, 2.0)
    assert wake_eval.operating_point(speech, 3.0, (noise,)) == (0.7, 0.7, 1.0)


def test_noise_windows_come_from_noise_alone_at_their_share(tmp_path: Path) -> None:
    rng = np.random.default_rng(15)
    cfg = tiny_cfg()
    cfg["train"] |= {"onset_share": 0.0, "noise_share": 0.5}
    around = data.label_hops(cfg["train"]["label_s"])
    pos = data.load_set(processed(tmp_path / "p", [(60, 20, 40)] * 3, rng, True), True, around, "float32")
    neg = data.load_set(processed(tmp_path / "n", [(600, 0, 600)] * 2, rng, False), False, around, "float32")
    noise = [data.Shard(np.full((600, len(pos[0].features[0])), 7.0, np.float32), np.zeros(600, np.uint8), [], False)]
    windows = train.Windows(pos, neg, cfg, np.random.default_rng(16), noise=noise)
    _, n_noise, n_rest = windows.negative_counts(windows.counts()[2])
    assert n_noise == n_rest
    x, y = windows.batch()
    from_noise = (x == 7.0).all(axis=(1, 2))
    assert from_noise.sum() == n_noise and not y[from_noise].any()
    plain = train.Windows(pos, neg, cfg, np.random.default_rng(16))
    assert plain.negative_counts(plain.counts()[2])[1] == 0 and not (plain.batch()[0] == 7.0).all(axis=(1, 2)).any()


def test_noise_is_changed_as_the_words_are_only_when_asked(tmp_path: Path) -> None:
    rng = np.random.default_rng(17)
    cfg = tiny_cfg()
    cfg["train"] |= {"onset_share": 0.0, "noise_share": 1.0, "word_gain_db": [10.0, 10.0]}
    around = data.label_hops(cfg["train"]["label_s"])
    pos = data.load_set(processed(tmp_path / "p", [(60, 20, 40)] * 3, rng, True), True, around, "float32")
    neg = data.load_set(processed(tmp_path / "n", [(60, 0, 60)] * 2, rng, False), False, around, "float32")
    noise = [data.Shard(np.full((600, BANDS), 2.0, np.float32), np.zeros(600, np.uint8), [], False)]
    for changed, level in ((False, 2.0), (True, 2.0 + np.log(10.0))):
        cfg["train"]["noise_changed"] = changed
        x, y = train.Windows(pos, neg, cfg, np.random.default_rng(18), noise=noise).batch()
        flat = np.ptp(x, axis=(1, 2)) < 1e-6
        assert flat.sum() == 12 and not y[flat].any()
        np.testing.assert_allclose(x[flat], level, rtol=1e-5)


def test_sentences_are_changed_as_the_words_are_only_when_asked(tmp_path: Path) -> None:
    """Both the windows over a sentence's onset and those anywhere in the negatives."""
    rng = np.random.default_rng(27)
    cfg = tiny_cfg()
    cfg["train"] |= {"onset_share": 0.5, "noise_share": 0.0, "word_gain_db": [10.0, 10.0]}
    around = data.label_hops(cfg["train"]["label_s"])
    pos = data.load_set(processed(tmp_path / "p", [(60, 20, 40)] * 3, rng, True), True, around, "float32")
    neg = data.load_set(processed(tmp_path / "n", [(60, 0, 60)] * 2, rng, False), False, around, "float32", True)
    for shard in neg:
        shard.features[:] = 2.0
    for changed, level in ((False, 2.0), (True, 2.0 + np.log(10.0))):
        cfg["train"]["speech_changed"] = changed
        x, y = train.Windows(pos, neg, cfg, np.random.default_rng(28)).batch()
        flat = np.ptp(x, axis=(1, 2)) < 1e-6
        assert flat.sum() == 12 and not y[flat].any()
        np.testing.assert_allclose(x[flat], level, rtol=1e-5)


FIRST, SECOND, TALK, QUIET, FAINT = 1.0, 2.0, 5.0, -9.0, -4.0


FADE = 12


def word_windows(root: Path, **spec) -> train.Windows:
    """A drawer over words of two syllables at known levels, 10 hops each, that fade for FADE hops more, in quiet, and
    negatives that talk."""
    rng = np.random.default_rng(31)
    cfg = tiny_cfg()
    cfg["train"].pop("word_gain_db")
    cfg["train"] |= {"window_hops": 64, "warmup_hops": 24, "hard_share": 0.5} | spec
    around = data.label_hops(cfg["train"]["label_s"])
    folder = processed(root / "p", [(90, 40, 60 + FADE)] * 4, rng, True)
    features = np.full((4 * 90, BANDS), QUIET, np.float32)
    for first in range(40, len(features), 90):
        features[first : first + 10], features[first + 10 : first + 20] = FIRST, SECOND
        features[first + 20 : first + 20 + FADE] = FAINT
    np.save(folder / "shard_00000.features.npy", features)
    pos = data.load_set(folder, True, around, "float32", True)
    neg = data.load_set(processed(root / "n", [(90, 0, 90)] * 4, rng, False), False, around, "float32", True)
    for shard in neg:
        shard.features[:] = TALK
    return train.Windows(pos, neg, cfg, np.random.default_rng(32), neg)


PARTS = {"share": 1.0, "first": [0.3, 0.5], "last": [0.5, 0.7], "clear_db": 20}


def test_a_word_with_a_syllable_gone_is_never_a_label(tmp_path: Path) -> None:
    """Either syllable goes, for quiet or for other talk, nothing of it stays however long the word fades, and no window
    carries a label of the word (KEHOACH 3.11)."""
    windows = word_windows(tmp_path, parts=PARTS)
    assert windows.part_count(windows.counts()[1]) == 8
    seen = set()
    for e in windows.clear_ends(200):
        first, silent = windows.spans[e]
        x, y = windows.part(windows.positives[e[0]], first, e[1], silent)
        left = {level for level in (FIRST, SECOND) if (x == level).any()}
        assert len(left) == 1 and not (y == 1).any()
        assert SECOND in left or not (x[: 40 + FADE] == FAINT).any()
        seen.add((left.pop(), bool((x == TALK).any())))
    assert seen == {(FIRST, False), (FIRST, True), (SECOND, False), (SECOND, True)}


def test_only_words_clear_of_the_sound_ahead_lose_a_syllable(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="no word stands 60 dB"):
        word_windows(tmp_path / "none", parts=PARTS | {"clear_db": 60})
    windows = word_windows(tmp_path / "some", parts=PARTS)
    kept = windows.ends[0]
    windows.clear = {kept}
    assert set(windows.clear_ends(20)) == {kept}


def test_a_word_ends_where_its_clearest_simulation_is_last_heard(tmp_path: Path) -> None:
    """The label lies about the word, not about the quiet a clip ends in; a simulation in noise, which hides where the
    word fades, takes the end a clear one of the same clip shows (wake.md 24)."""
    features = np.full((180, BANDS), QUIET, np.float32)
    features[90:] = FIRST - 1.0
    for first in (40, 130):
        features[first : first + 20] = FIRST
    folder = processed(tmp_path / "p", [(90, 40, 72), (90, 40, 72)], np.random.default_rng(34), True)
    np.save(folder / "shard_00000.features.npy", features)
    rows = [json.loads(line) | {"item": "one clip"} for line in (folder / "shard_00000.items.jsonl").open()]
    (folder / "shard_00000.items.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))
    (shard,) = data.load_set(folder, True, (2, 3), "float32")
    assert [i["heard_end"] for i in shard.items] == [60, 60]
    assert [round(i["over_db"]) for i in shard.items] == [43, 4]
    assert np.flatnonzero(shard.labels).tolist() == [58, 59, 60, 61, 62, 148, 149, 150, 151, 152]


def test_talk_goes_ahead_of_a_word_and_leaves_it_whole(tmp_path: Path) -> None:
    windows = word_windows(tmp_path / "asked", talk_share=1.0, talk_gap_s=0.0)
    x, y = windows.batch()
    for k in range(windows.counts()[0]):
        begin = int(np.flatnonzero(x[k, :, 0] == FIRST)[0])
        assert (x[k, :begin] == TALK).all() and (x[k] == SECOND).all(1).sum() == 10 and (y[k] == 1).any()
    plain, _ = word_windows(tmp_path / "plain", talk_share=0.0).batch()
    assert not (plain[: windows.counts()[0]] == TALK).any()


def test_talk_beside_a_word_is_as_loud_as_the_word_when_asked(tmp_path: Path) -> None:
    """Ahead of a whole word and in the place of a lost syllable; unset, the talk keeps the level it has."""
    spec = {"talk_share": 1.0, "talk_gap_s": 0.0, "talk_over_db": [3.0, 3.0]}
    windows = word_windows(tmp_path / "level", **spec)
    nat = 3.0 / train.DB_PER_NAT
    x, _ = windows.batch()
    for k in range(windows.counts()[0]):
        begin = int(np.flatnonzero(x[k, :, 0] == FIRST)[0])
        np.testing.assert_allclose(x[k, :begin], SECOND + nat, atol=1e-3)
    talking = windows.beside(np.full((4, BANDS), TALK, np.float32), np.full((4, BANDS), FIRST, np.float32))
    np.testing.assert_allclose(talking, FIRST + nat, atol=1e-3)
    plain = word_windows(tmp_path / "plain", talk_share=1.0, talk_gap_s=0.0)
    assert (plain.beside(np.full((4, BANDS), TALK, np.float32), x[0]) == TALK).all()


def test_sentences_and_noise_take_a_gain_of_their_own(tmp_path: Path) -> None:
    """Raised as the words are, the negatives would stand over what the board hears, and a low level would tell a word
    (wake.md 26)."""
    rng = np.random.default_rng(29)
    cfg = tiny_cfg()
    cfg["train"] |= {
        "onset_share": 0.5,
        "noise_share": 0.5,
        "word_gain_db": [10.0, 10.0],
        "other_gain_db": [-5.0, -5.0],
    }
    cfg["train"] |= {"noise_changed": True, "speech_changed": True}
    around = data.label_hops(cfg["train"]["label_s"])
    pos = data.load_set(processed(tmp_path / "p", [(60, 20, 40)] * 3, rng, True), True, around, "float32")
    neg = data.load_set(processed(tmp_path / "n", [(60, 0, 60)] * 2, rng, False), False, around, "float32", True)
    for shard in neg:
        shard.features[:] = 2.0
    noise = [data.Shard(np.full((600, BANDS), 2.0, np.float32), np.zeros(600, np.uint8), [], False)]
    x, _ = train.Windows(pos, neg, cfg, np.random.default_rng(30), noise=noise).batch()
    flat = np.ptp(x, axis=(1, 2)) < 1e-6
    assert flat.sum() == 12
    np.testing.assert_allclose(x[flat], 2.0 - 5.0 / train.DB_PER_NAT, rtol=1e-5)


def test_hops_beside_a_label_are_masked_by_the_margin(tmp_path: Path) -> None:
    folder = processed(tmp_path / "p", [(60, 20, 40)], np.random.default_rng(33), True)
    (shard,) = data.load_set(folder, True, (2, 3), "float32", margin=4)
    assert shard.labels[34:47].tolist() == [data.IGNORED] * 4 + [1] * 5 + [data.IGNORED] * 4
    assert not shard.labels[:34].any() and not shard.labels[47:].any()


def test_the_peak_loss_reads_what_the_device_holds_against_its_threshold() -> None:
    """A word is judged at its label's highest smoothed score, any other window at its highest; masked hops and a peak
    outside the label win nothing."""
    low, high = torch.full((1, 40), -9.0), torch.full((1, 40), -9.0)
    high[0, 20:25] = 9.0
    label, quiet = torch.zeros(1, 40), torch.zeros(1, 40)
    label[0, 18:30] = 1.0
    good, bad = 0.0002, 8.0
    assert train.peak_loss(high, label, 5) < good and train.peak_loss(low, quiet, 5) < good
    assert train.peak_loss(high, quiet, 5) > bad and train.peak_loss(low, label, 5) > bad
    elsewhere = torch.roll(high, 15, 1)
    assert train.peak_loss(elsewhere, label, 5) > bad
    masked = torch.where(high > 0, float(data.IGNORED), quiet)
    masked[0, 25:29] = data.IGNORED
    assert train.peak_loss(high, masked, 5) < good
    one_hop = torch.full((1, 40), -9.0)
    one_hop[0, 20] = 9.0
    assert 0.2 < train.peak_loss(one_hop, quiet, 5) < 0.25
    both = train.peak_loss(torch.cat([high, high]), torch.cat([label, quiet]), 5)
    torch.testing.assert_close(both, (train.peak_loss(high, label, 5) + train.peak_loss(high, quiet, 5)) / 2)


def test_a_peak_before_the_word_is_whole_counts_against_the_net_when_asked() -> None:
    """Half a word must not wake the device: with ahead the highest score up to the label is judged as a negative."""
    logits, label = torch.full((1, 60), -9.0), torch.zeros(1, 60)
    logits[0, 40:48] = 9.0
    label[0, 36:50] = 1.0
    early = logits.clone()
    early[0, 10:18] = 9.0
    assert train.peak_loss(early, label, 5) < 0.0002
    assert train.peak_loss(logits, label, 5, ahead=True) < 0.0002
    assert train.peak_loss(early, label, 5, ahead=True) > 4.0
    at_once = torch.ones(1, 60)
    assert train.peak_loss(torch.full((1, 60), 9.0), at_once, 5, ahead=True) < 0.0002


def test_a_run_may_keep_the_running_mean_of_its_weights(tmp_path: Path) -> None:
    rng = np.random.default_rng(19)
    cfg = tiny_cfg()
    around = data.label_hops(cfg["train"]["label_s"])
    pos, neg = [(60, 20, 40)] * 6, [(60, 0, 60)] * 6
    sets = {
        "train_pos": data.load_set(processed(tmp_path / "tp", pos, rng, True), True, around, "float16"),
        "train_neg": data.load_set(processed(tmp_path / "tn", neg, rng, False), False, around, "float16"),
        "val_pos": data.load_set(processed(tmp_path / "vp", pos, rng, True), True, around, "float32"),
        "val_neg": data.load_set(processed(tmp_path / "vn", neg, rng, False), False, around, "float32"),
    }
    cfg["train"]["peak"] = {"weight": 1.0}

    def kept(average: float, run: Path | None = None) -> dict:
        cfg["train"]["average"] = average
        return train.train(cfg, sets, "cpu", run=run)[0].state_dict()

    last, all_but_last, mean = kept(0.0), kept(1e-9), kept(0.9, tmp_path / "run")
    for name, value in last.items():
        torch.testing.assert_close(all_but_last[name], value)
    assert not torch.allclose(mean["inp.weight"], last["inp.weight"])
    saved = torch.load(wake_eval.checkpoint(tmp_path / "run", 40))
    assert saved.keys() == last.keys() and all(torch.equal(saved[k], v) for k, v in mean.items())


def test_sets_of_noise_alone_lie_under_the_noise_split_and_the_rest_under_the_speech_split() -> None:
    cfg, paths = {"train": {"split": "v9"}, "noise": {"split": "n3"}}, {"processed": Path("/p")}
    assert data.set_folder(paths, cfg, "val_noise") == Path("/p/wake/n3/val_noise")
    assert data.set_folder(paths, cfg, "val_neg") == Path("/p/wake/v9/val_neg")


def test_batches_drawn_ahead_come_in_the_order_and_values_a_plain_loop_draws() -> None:
    plain, early = np.random.default_rng(5), np.random.default_rng(5)
    expected = [plain.normal(size=3) for _ in range(6)]
    got = list(train.ahead(lambda: early.normal(size=3), 6))
    assert len(got) == 6 and all(np.array_equal(a, b) for a, b in zip(got, expected, strict=True))
    assert not np.array_equal(got[0], np.random.default_rng(6).normal(size=3))
