"""srpipe.scenes.device: levels in dB SPL that distance and sensitivity turn into dBFS, ch0 hearing ch1 through
calib/bal, the datasheet self noise or the board's captured floor, a talker's spectral tilt, drv_audio's shift, the
same shards for the same seed, pitch and wider pads that leave every other file alone; the playback file; the inputs
the training server needs, every file a split, a noise pool or a board session reads and nothing else."""

from __future__ import annotations

import dataclasses
import itertools
import json
import math
from pathlib import Path

import numpy as np
import pytest
import yaml

from srpipe.core import screen, splits
from srpipe.core.audio_io import INT16_SCALE, ItemReader, to_float, write_wav
from srpipe.core.config import CONFIGS, load_device, load_yaml
from srpipe.dsp.afe.chain import ChainConfig
from srpipe.dsp.spec.mel import Mel, MelConfig
from srpipe.dsp.spec.pitch import PitchConfig, pitch_features
from srpipe.generated import afe, array, grid, listen
from srpipe.metrics import mic_pair
from srpipe.scenes import device, inputs, room

FS = grid.SAMPLE_RATE_HZ


def fake_vivos(root: Path) -> Path:
    rng = np.random.default_rng(3)
    lines = []
    for spk in ("SPK02", "SPK01"):
        for n in (2, 1):
            utterance = f"{spk}_R00{n}"
            write_wav(root / "waves" / spk / f"{utterance}.wav", 0.01 * n * rng.standard_normal(grid.SAMPLE_RATE_HZ))
            lines.append(f"{utterance} CÂU {n}")
    (root / "prompts.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return root


def test_playback_takes_speakers_in_turn_at_one_level(tmp_path: Path) -> None:
    signal, items = device.playback(fake_vivos(tmp_path), seconds=10.0)
    assert [i["utterance"] for i in items] == ["SPK01_R001", "SPK02_R001", "SPK01_R002", "SPK02_R002"]
    assert items[0]["text"] == "CÂU 1"
    for item in items:
        start = round(item["start_s"] * grid.SAMPLE_RATE_HZ)
        x = signal[start : start + grid.SAMPLE_RATE_HZ]
        assert abs(10 * np.log10(np.mean(x**2)) - device.LEVEL_DBFS) < 0.1


def test_playback_stops_once_long_enough(tmp_path: Path) -> None:
    _, items = device.playback(fake_vivos(tmp_path), seconds=1.0)
    assert len(items) == 1


def board_b() -> device.Microphones:
    return device.load_microphones(load_yaml(CONFIGS / "scenes" / "device.yaml")["microphone"])


def flat(pcm_shift: int) -> device.Microphones:
    freqs = np.arange(grid.N_BINS) * FS / grid.FFT_SIZE
    zeros = np.zeros(grid.N_BINS)
    return device.Microphones(np.ones(grid.N_BINS, np.complex64), freqs, zeros, zeros, -29.0, 0.0, pcm_shift)


def test_a_talker_level_in_spl_lands_at_the_dbfs_of_its_distance() -> None:
    cfg = load_yaml(CONFIGS / "scenes" / "device.yaml")
    mics_m = np.array([[2.0 - array.SPACING_M / 2, 2.0, 1.0], [2.0 + array.SPACING_M / 2, 2.0, 1.0]]).T
    distance_m = 2.0
    p = room.Placement(np.array([5.0, 4.0, 3.0]), mics_m, np.array([2.0, 2.0 + distance_m, 1.0]), None)
    built, _ = room.fitted_room(p, 0.0, cfg["rooms"])
    tone = np.sin(2 * np.pi * 1000.0 * np.arange(FS) / FS) * math.sqrt(2.0)
    spl_db = 65.0
    level = -29.0 + spl_db - device.SENSITIVITY_SPL_DB
    source = tone * device.TALKER_REFERENCE_M * 10.0 ** (level / 20.0)
    at_mic = np.convolve(source, built.rir[1][0])[FS // 4 : FS]
    expected = level - 20.0 * math.log10(distance_m)
    assert abs(10.0 * math.log10(np.mean(at_mic**2)) - expected) < 0.1


def test_ch0_hears_ch1_through_calib_bal() -> None:
    mics = dataclasses.replace(board_b(), self_noise_rms=0.0, pcm_shift=12)
    air = np.random.default_rng(4).standard_normal(20 * FS) * 0.004
    pcm = device.hear(np.stack([air, air]), mics, np.random.default_rng(5)).astype(np.float64)
    frames = pcm[: len(pcm) // grid.FFT_SIZE * grid.FFT_SIZE].reshape(-1, grid.FFT_SIZE, 2)
    spectra = np.fft.rfft(frames * np.hanning(grid.FFT_SIZE)[:, None], axis=1)
    s00, s11 = (np.sum(np.abs(spectra[:, :, c]) ** 2, axis=0) for c in (0, 1))
    s10 = np.sum(spectra[:, :, 1] * np.conj(spectra[:, :, 0]), axis=0)
    band = slice(4, grid.N_BINS - 4)
    level_error_db = 10 * np.log10(s00 / s11) - 20 * np.log10(np.abs(mics.gains))
    phase_error_deg = np.degrees(np.angle(s10 * mics.gains))
    assert np.max(np.abs(level_error_db[band])) < 0.2
    assert np.max(np.abs(phase_error_deg[band])) < 1.0


def test_the_floor_of_silence_is_the_datasheet_self_noise() -> None:
    mics = board_b()
    pcm = device.hear(np.zeros((2, 30 * FS)), mics, np.random.default_rng(6))
    stats = mic_pair.pair_stats(pcm[:, 0], pcm[:, 1])
    datasheet = load_yaml(CONFIGS / "scenes" / "device.yaml")["microphone"]["self_noise_dbfs_a"]
    # The datasheet level is on the slot's scale; the shift sets how far int16 full scale sits below it.
    expected = datasheet + 20 * math.log10(2.0 ** (device.SLOT_FRACTION_BITS - mics.pcm_shift) / INT16_SCALE)
    for channel in (0, 1):
        assert abs(mic_pair.noise_floor_dbfs(stats, channel) - expected) < 0.5


def test_the_shift_floors_and_saturates_as_drv_audio() -> None:
    air = np.array([[0.5, -0.5, -1e-5, 1e-5, 0.99, -1.0]] * 2)
    np.testing.assert_array_equal(
        device.hear(air, flat(16), np.random.default_rng(0))[:, 1], [16384, -16384, -1, 0, 32440, -32768]
    )
    np.testing.assert_array_equal(
        device.hear(air, flat(15), np.random.default_rng(0))[:, 1], [32767, -32768, -1, 0, 32767, -32768]
    )


@pytest.fixture
def raw_root(tmp_path: Path) -> Path:
    rng = np.random.default_rng(7)
    raw = tmp_path / "raw"
    for spk in ("A", "B", "C"):
        for n in range(2):
            burst = rng.standard_normal(FS) * np.hanning(FS) * 0.1
            write_wav(raw / "speech" / "corpus" / spk / f"{spk}{n}.wav", burst)
    write_wav(raw / "noise" / "hum" / "hum.wav", 0.05 * rng.standard_normal(3 * FS))
    floor_session(raw, "floor_a", "probe", 13, rng.integers(-40, 40, (2, FS // 2)))
    return raw


def floor_session(raw: Path, name: str, kind: str, pcm_shift: int, samples: np.ndarray) -> Path:
    """A capture session of int16 samples (2, n) as srhost.session writes it, under raw/device/board_b."""
    folder = raw / "device" / "board_b" / name
    for m in range(array.N_MICS):
        write_wav(folder / f"ch{m}.wav", samples[m] / INT16_SCALE)
    (folder / "session.json").write_text(json.dumps({"kind": kind, "pcm_shift": pcm_shift}), encoding="utf-8")
    return folder


def tiny(**changes: object) -> dict:
    """The board simulation at two rooms of two items, hearing Kaldi's tracker: the contract's SwiftF0 needs a run."""
    cfg = load_device(CONFIGS / "scenes" / "device.yaml")
    small = {
        "pitch": dict(listen.KALDI_PITCH),
        "rooms": {
            **cfg["rooms"],
            "count": 2,
            "room_m": {"x": [3.0, 3.5], "y": [3.0, 3.5], "z": [2.4, 2.5]},
            "rt60_s": [0.15, 0.2],
            "talker": {"distance_m": [0.5, 1.0], "height_m": [1.0, 1.2]},
            "interferer": {"distance_m": [0.5, 1.0], "height_m": [1.0, 1.2], "min_separation_deg": 0.0},
        },
        "session": {"items": 2, "lead_s": 0.5, "gap_s": [0.2, 0.3], "pad_s": 0.1},
        "noise": {**cfg["noise"], "probability": 0.5, "pools": [{"dir": "noise/hum", "glob": "*.wav", "weight": 1}]},
        "sessions_per_shard": 2,
        "microphone": {**cfg["microphone"], "floor": {"board": "board_b", "sessions": ["floor_a"]}},
    }
    return {**cfg, **small, **changes}


def split_file(path: Path, raw: Path, origin: str = "public") -> Path:
    items = sorted(str(p.relative_to(raw)) for p in (raw / "speech").rglob("*.wav"))
    lines = [f"{item}\t{Path(item).parent.name}\t-\t{origin}" for item in items[:5]]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def screened(interim: Path, *rejected: str) -> Path:
    """interim with the rejects.tsv make screen would write, listing rejected."""
    rows = [{"item": item, "corpus": "-", "reason": "silent", "seconds": 1.0} for item in rejected]
    screen.write_tsv(interim / "screen" / "rejects.tsv", screen.REJECT_FIELDS, rows)
    return interim


def test_the_same_seed_writes_the_same_shards_and_items_line_up(raw_root: Path, tmp_path: Path) -> None:
    split = split_file(tmp_path / "train.txt", raw_root)
    for interim in ("interim", "interim_again"):
        screened(tmp_path / interim)
    first = device.build(tiny(), split, raw_root, tmp_path / "interim", tmp_path / "a", workers=2)
    second = device.build(tiny(), split, raw_root, tmp_path / "interim_again", tmp_path / "b", workers=1)
    assert yaml.safe_load(first.read_text()) == yaml.safe_load(second.read_text())
    features = np.concatenate([np.load(p) for p in sorted((tmp_path / "a").glob("*.features.npy"))])
    assert features.shape[1] == listen.N_BANDS and features.dtype == np.float32
    shards = sorted((tmp_path / "a").glob("*.items.jsonl"))
    assert sum(len(shard.read_text().splitlines()) for shard in shards) == 5
    for shard in shards:
        rows = [json.loads(line) for line in shard.read_text().splitlines()]
        stem = str(shard).removesuffix(".items.jsonl")
        n = len(np.load(stem + ".features.npy"))
        assert rows[0]["frame_offset"] == 0 and rows[-1]["frame_offset"] + rows[-1]["n_frames"] == n
        assert len(np.load(stem + ".figures.npy")) == n and len(np.load(stem + ".pcm.npy")) == n * grid.HOP_SAMPLES
        for row in rows:
            assert 0 < row["speech_frames"][0] < row["speech_frames"][1] <= row["n_frames"]
            assert row["room"] == "-" and 0 <= row["bank_room"] < 2


def test_board_recordings_are_refused(raw_root: Path, tmp_path: Path) -> None:
    split = split_file(tmp_path / "test.txt", raw_root, origin="board")
    with pytest.raises(ValueError, match="clean speech"):
        device.build(tiny(), split, raw_root, tmp_path / "interim", tmp_path / "out")


def test_screening_rejects_leave_the_noise_pools_and_refuse_a_split(raw_root: Path, tmp_path: Path) -> None:
    write_wav(raw_root / "noise" / "hum" / "zero.wav", np.zeros(FS))
    assert device.noise_files(tiny(), raw_root, set()) == [["noise/hum/hum.wav", "noise/hum/zero.wav"]]
    assert device.noise_files(tiny(), raw_root, {"noise/hum/zero.wav"}) == [["noise/hum/hum.wav"]]
    split = split_file(tmp_path / "train.txt", raw_root)
    interim = screened(tmp_path / "interim", split.read_text().split("\t")[0])
    with pytest.raises(ValueError, match="screening rejected"):
        device.build(tiny(), split, raw_root, interim, tmp_path / "out")


def test_synth_rows_are_read_from_interim(raw_root: Path, tmp_path: Path) -> None:
    interim = screened(tmp_path / "interim")
    burst = np.random.default_rng(3).standard_normal(FS) * np.hanning(FS) * 0.1
    write_wav(interim / "wake" / "synth_pos" / "f5" / "clone_a.wav", burst)
    split = split_file(tmp_path / "train.txt", raw_root)
    split.write_text(split.read_text() + "wake/synth_pos/f5/clone_a.wav\t-\t-\tsynth\n", encoding="utf-8")
    device.build(tiny(), split, raw_root, interim, tmp_path / "out")
    items = [
        json.loads(line)
        for p in sorted((tmp_path / "out").glob("*.items.jsonl"))
        for line in p.read_text().splitlines()
    ]
    assert [i["origin"] for i in items] == ["public"] * 5 + ["synth"]


def test_repeats_pass_over_the_split_again_in_other_sessions(raw_root: Path, tmp_path: Path) -> None:
    split = split_file(tmp_path / "train.txt", raw_root)
    manifest = device.build(tiny(), split, raw_root, screened(tmp_path / "interim"), tmp_path / "out", repeats=2)
    items = [
        json.loads(line)
        for p in sorted((tmp_path / "out").glob("*.items.jsonl"))
        for line in p.read_text().splitlines()
    ]
    assert yaml.safe_load(manifest.read_text())["repeats"] == 2 and len(items) == 10
    assert [i["item"] for i in items[:5]] == [i["item"] for i in items[5:]]
    assert all(first["session"] != again["session"] for first, again in zip(items[:5], items[5:], strict=True))


def items_of(out: Path) -> list[dict]:
    return [json.loads(line) for p in sorted(out.glob("*.items.jsonl")) for line in p.read_text().splitlines()]


def test_pitch_rides_along_and_changes_no_other_file(raw_root: Path, tmp_path: Path) -> None:
    split = split_file(tmp_path / "train.txt", raw_root)
    interim = screened(tmp_path / "interim")
    plain = yaml.safe_load(device.build(tiny(), split, raw_root, interim, tmp_path / "plain").read_text())
    with_pitch = yaml.safe_load(
        device.build(tiny(), split, raw_root, interim, tmp_path / "pitch", pitch=True).read_text()
    )
    assert "pitch" not in plain and "pads_s" not in plain and with_pitch["pitch"] is True
    assert {n: s for n, s in with_pitch["sha256"].items() if not n.endswith(".pitch.npy")} == plain["sha256"]
    stem = str(sorted((tmp_path / "pitch").glob("*.items.jsonl"))[0]).removesuffix(".items.jsonl")
    feats, pitch = (np.load(f"{stem}.{kind}.npy") for kind in ("features", "pitch"))
    assert pitch.shape == (len(feats), 3) and pitch.dtype == np.float32
    cfg, rows = tiny(), splits.read_split(split)[: tiny()["session"]["items"]]
    mics = device.load_microphones(cfg["microphone"])
    floor = device.load_floor(cfg["microphone"]["floor"], raw_root, mics.pcm_shift)
    readers = {"raw": ItemReader(raw_root), "interim": ItemReader(interim)}
    pools = device.noise_files(cfg, raw_root, set())
    bank = device.room_bank(cfg, interim, 1)
    captured, spans, draws, talker = device.simulate_session(cfg, 0, rows, bank, mics, pools, readers, floor)
    chain = dataclasses.replace(ChainConfig(balance_gains=mics.gains), agc_start_db=draws.get("agc_start_db"))
    clean, _, _ = device.listen(captured, chain, Mel(MelConfig(**cfg["features"])))
    heard, _ = pitch_features(to_float(clean), PitchConfig(**cfg["pitch"]))
    items = [json.loads(line) for line in Path(stem + ".items.jsonl").read_text().splitlines()]
    pads = (cfg["session"]["pad_s"],) * 2
    for item, (first, stop, _, _) in zip(items, device.cut_items("pads", spans, pads, talker), strict=False):
        at, n = item["frame_offset"], item["n_frames"]
        assert n == stop - first and np.array_equal(pitch[at : at + n], heard[first:stop])


def test_wider_pads_keep_more_hops_before_each_item(raw_root: Path, tmp_path: Path) -> None:
    split = split_file(tmp_path / "train.txt", raw_root)
    interim = screened(tmp_path / "interim")
    pad = tiny()["session"]["pad_s"]
    device.build(tiny(), split, raw_root, interim, tmp_path / "plain")
    manifest = device.build(tiny(), split, raw_root, interim, tmp_path / "wide", pads_s=(pad + 0.2, pad))
    assert yaml.safe_load(manifest.read_text())["pads_s"] == [pad + 0.2, pad]
    whole = round(0.2 * FS) // grid.HOP_SAMPLES
    for plain, wide in zip(items_of(tmp_path / "plain"), items_of(tmp_path / "wide"), strict=True):
        extra = wide["speech_frames"][0] - plain["speech_frames"][0]
        assert extra in (whole, whole + 1)
        assert wide["n_frames"] - plain["n_frames"] == extra
        assert (
            wide["speech_frames"][1] - wide["speech_frames"][0] == plain["speech_frames"][1] - plain["speech_frames"][0]
        )


def test_each_session_starts_its_agc_at_a_gain_drawn_for_it(raw_root: Path, tmp_path: Path) -> None:
    split = split_file(tmp_path / "train.txt", raw_root)
    interim = screened(tmp_path / "interim")
    session = {**tiny()["session"], "agc_start_drawn": True}
    device.build(tiny(session=session), split, raw_root, interim, tmp_path / "drawn")
    device.build(tiny(), split, raw_root, interim, tmp_path / "boot")
    drawn, boot = items_of(tmp_path / "drawn"), items_of(tmp_path / "boot")
    starts = {i["session"]: i["agc_start_db"] for i in drawn}
    assert len(set(starts.values())) == len(starts) and all(0.0 <= v <= afe.AGC_GAIN_MAX_DB for v in starts.values())
    assert not any("agc_start_db" in i for i in boot)
    for out, first, start in ((tmp_path / "drawn", drawn[0], starts[0]), (tmp_path / "boot", boot[0], 0.0)):
        figures = np.load(sorted(out.glob("*.figures.npy"))[0])
        assert abs(int(figures[first["frame_offset"], 2]) - start) <= 1.5


LEAD, LEAST = listen.UTTERANCE_LEAD_HOPS, listen.UTTERANCE_MIN_HOPS


def vad_runs(n: int, *runs: tuple[int, int]) -> np.ndarray:
    vad = np.zeros(n, dtype=bool)
    for first, last in runs:
        vad[first : last + 1] = True
    return vad


def test_a_clip_gets_the_window_the_board_cuts_around_its_utterance() -> None:
    at = LEAD + 50
    windows, unheard = device.listen_windows([(at - 5, at + 50)], vad_runs(at + 300, (at, at + 40)))
    assert windows == [device.Window(at - LEAD, at + 41, at, at + 40, (0,))] and unheard == []


def test_a_window_never_reaches_back_past_the_one_before() -> None:
    at = LEAD + 50
    vad = vad_runs(at + 400, (at, at + 40), (at + 100, at + 140))
    windows, _ = device.listen_windows([(at - 5, at + 50), (at + 95, at + 150)], vad)
    assert windows[1].start == windows[0].end + 1 == at + 42 > at + 100 - LEAD


def test_clips_sharing_an_utterance_are_one_window_holding_both() -> None:
    at = LEAD + 50
    vad = vad_runs(at + 400, (at, at + 40), (at + 50, at + 90))
    windows, _ = device.listen_windows([(at - 5, at + 45), (at + 46, at + 100)], vad)
    assert windows == [device.Window(at - LEAD, at + 91, at, at + 90, (0, 1))]


def test_a_clip_a_long_pause_splits_stays_one_window() -> None:
    at = LEAD + 50
    windows, _ = device.listen_windows([(at - 5, at + 150)], vad_runs(at + 400, (at, at + 40), (at + 100, at + 140)))
    assert windows == [device.Window(at - LEAD, at + 141, at, at + 140, (0,))]


def test_a_clip_no_utterance_reaches_is_left_out() -> None:
    at = LEAD + 50
    short = vad_runs(at + 400, (at, at + 40), (at + 200, at + 200 + LEAST - 1))
    windows, unheard = device.listen_windows([(at - 5, at + 50), (at + 195, at + 250)], short)
    assert [w.clips for w in windows] == [(0,)] and unheard == [1]


def test_an_utterance_no_clip_holds_is_still_a_floor_as_on_the_board() -> None:
    at = LEAD + 50
    vad = vad_runs(at + 500, (at, at + 40), (at + 100, at + 130), (at + 200, at + 240))
    windows, _ = device.listen_windows([(at - 5, at + 50), (at + 195, at + 250)], vad)
    assert [w.clips for w in windows] == [(0,), (1,)] and windows[1].start == at + 132 > at + 200 - LEAD


def test_a_window_longer_than_the_boards_is_never_cut_back() -> None:
    at = LEAD + 50
    long = (at, at + listen.WINDOW_HOPS + 50)
    windows, _ = device.listen_windows([(at - 5, at + 400)], vad_runs(at + 800, long))
    assert windows[0].start == at - LEAD and device.command_cut([long])[0][0] > at - LEAD


def session_zero(cfg: dict, split: Path, raw_root: Path, interim: Path) -> tuple:
    """Session 0 of a build of split under cfg simulated again: capture, spans, draws and the talker's vad."""
    rows = splits.read_split(split)[: cfg["session"]["items"]]
    mics = device.load_microphones(cfg["microphone"])
    floor = device.load_floor(cfg["microphone"]["floor"], raw_root, mics.pcm_shift)
    readers = {"raw": ItemReader(raw_root), "interim": ItemReader(interim)}
    pools = device.noise_files(cfg, raw_root, set())
    return device.simulate_session(cfg, 0, rows, device.room_bank(cfg, interim, 1), mics, pools, readers, floor)


def test_the_listen_cut_cuts_the_boards_windows_on_the_talkers_vad(raw_root: Path, tmp_path: Path) -> None:
    split = split_file(tmp_path / "train.txt", raw_root)
    interim = screened(tmp_path / "interim")
    manifest = device.build(tiny(), split, raw_root, interim, tmp_path / "cut", pitch=True, cut="listen")
    body = yaml.safe_load(manifest.read_text())
    items = items_of(tmp_path / "cut")
    assert {k: body.get(k) for k in device.cut_marks("listen")} == device.cut_marks("listen") and items
    assert sum(len(i.get("clips", [i["item"]])) for i in items) + body["unheard"] == body["items"] == 5
    _, spans, _, talker = session_zero(tiny(), split, raw_root, interim)
    cut = device.cut_items("listen", spans, (0.0, 0.0), talker)
    assert [(i["n_frames"], i["speech_frames"]) for i in items if i["session"] == 0] == [
        (stop - first, speech) for first, stop, _, speech in cut
    ]
    for first, stop, _, (a, b) in cut:
        assert a <= LEAD and b == stop - first - 1
        assert talker[first + a] and talker[first + b - 1] and not talker[first + b]


def test_the_talkers_vad_hears_every_clip_of_a_quiet_talker_the_chains_vad_misses(
    raw_root: Path, tmp_path: Path
) -> None:
    split = split_file(tmp_path / "train.txt", raw_root)
    interim = screened(tmp_path / "interim")
    quiet = tiny(talker={**tiny()["talker"], "spl_1m_db": [20.0, 20.0]}, noise={**tiny()["noise"], "probability": 0.0})
    captured, spans, draws, talker = session_zero(quiet, split, raw_root, interim)
    mics = device.load_microphones(quiet["microphone"])
    chain = dataclasses.replace(ChainConfig(balance_gains=mics.gains), agc_start_db=draws.get("agc_start_db"))
    _, figures, _ = device.listen(captured, chain, Mel(MelConfig(**quiet["features"])))
    lag = device.CHAIN_LAG_HOPS
    clip_hops = [(a // grid.HOP_SAMPLES + lag, -(-b // grid.HOP_SAMPLES) + lag) for a, b in spans]
    _, missed = device.listen_windows(clip_hops, figures[:, 0].astype(bool))
    windows, unheard = device.listen_windows(clip_hops, talker)
    assert missed and not unheard
    for w in windows:
        for k in w.clips:
            on = np.flatnonzero(talker[clip_hops[k][0] : clip_hops[k][1]]) + clip_hops[k][0]
            assert w.start <= on[0] and on[-1] < w.end


def test_the_listen_cut_takes_no_pads(raw_root: Path, tmp_path: Path) -> None:
    split = split_file(tmp_path / "train.txt", raw_root)
    with pytest.raises(ValueError, match="cut"):
        device.build(
            tiny(), split, raw_root, screened(tmp_path / "interim"), tmp_path / "o", pads_s=(0.5, 0.1), cut="listen"
        )


def hear_as_one_formula(air: np.ndarray, mics: device.Microphones, rng: np.random.Generator) -> np.ndarray:
    """hear as one expression, the form it had while wake and command features were built from it."""
    n = air.shape[1]
    size = device.sfft.next_fast_len(n + 2 * grid.FFT_SIZE)
    freqs = np.fft.rfftfreq(size, 1.0 / FS)
    level = np.interp(freqs, mics.freqs_hz, mics.level_db)
    response = 10.0 ** (level / 20.0) * np.exp(1j * np.interp(freqs, mics.freqs_hz, mics.phase_rad))
    ch0 = device.sfft.irfft(device.sfft.rfft(air[0], size) * response, size)[:n]
    louder = max(1.0, float(np.median(np.abs(mics.gains))))
    x = np.stack([ch0, air[1]]) / louder + mics.self_noise_rms * rng.standard_normal((2, n))
    pcm = np.floor(x * 2.0 ** (device.SLOT_FRACTION_BITS - mics.pcm_shift))
    return np.clip(pcm, -32768, 32767).astype(np.int16).T.copy()


def test_hear_is_respond_plus_self_noise_then_the_shift_byte_for_byte() -> None:
    mics = board_b()
    air = 0.01 * np.random.default_rng(5).standard_normal((2, 3 * FS))
    got = device.hear(air, mics, np.random.default_rng(6))
    assert np.array_equal(got, hear_as_one_formula(air, mics, np.random.default_rng(6)))
    assert not np.array_equal(got, hear_as_one_formula(air, mics, np.random.default_rng(7)))


def test_the_slot_bins_are_the_chains_hop_by_hop() -> None:
    from srpipe.dsp.afe import balance, hpf
    from srpipe.dsp.spec.stft import Stft

    mics = board_b()
    pcm = device.hear(0.05 * np.random.default_rng(8).standard_normal((2, 2 * FS)), mics, np.random.default_rng(9))
    x = pcm.T.astype(np.float32) / np.float32(INT16_SCALE)
    got = device.slot_bins(x, mics.gains)
    filters, stfts = hpf.Hpf(), [Stft(), Stft()]
    for t, hop in enumerate(pcm.reshape(-1, grid.HOP_SAMPLES, array.N_MICS)):
        samples = hop.astype(np.float32) / np.float32(INT16_SCALE)
        bins = [stfts[m].analyze(filters.process(m, samples[:, m])) for m in range(array.N_MICS)]
        want = np.float32(0.5) * (bins[0] + balance.apply(bins[1], mics.gains))
        power, want_power = np.abs(got[t]) ** 2, np.abs(want) ** 2
        db = np.abs(10 * np.log10((power + 1e-30) / (want_power + 1e-30)))
        loud = want_power > want_power.max() * 1e-6
        # Bins 0-3 lie in the hpf's stopband, where float32 and float64 filtering part by up to a dB.
        assert np.all(db[4:][loud[4:]] < 1e-2) and np.all(db[:4] < 1.5)


def test_the_diffuse_pair_has_the_coherence_of_the_spacing() -> None:
    from scipy import signal

    rng = np.random.default_rng(10)
    pair = device.diffuse_pair(rng.standard_normal(40 * FS), rng.standard_normal(40 * FS))
    freqs, coherence = signal.csd(pair[0], pair[1], FS, nperseg=grid.FFT_SIZE)
    _, p0 = signal.welch(pair[0], FS, nperseg=grid.FFT_SIZE)
    _, p1 = signal.welch(pair[1], FS, nperseg=grid.FFT_SIZE)
    measured = np.real(coherence) / np.sqrt(p0 * p1)
    expected = np.sinc(2.0 * freqs * array.SPACING_M / array.SPEED_OF_SOUND_M_S)
    assert np.max(np.abs(measured - expected)) < 0.05
    independent = np.real(signal.csd(pair[0], rng.standard_normal(40 * FS), FS, nperseg=grid.FFT_SIZE)[1])
    assert np.max(np.abs(independent / np.sqrt(p0 * p0))) < 0.1


def test_a_stopped_build_goes_on_from_its_finished_shards_and_refuses_another_config(
    raw_root: Path, tmp_path: Path
) -> None:
    split = split_file(tmp_path / "train.txt", raw_root)
    interim, out = screened(tmp_path / "interim"), tmp_path / "out"
    whole = yaml.safe_load(device.build(tiny(), split, raw_root, interim, tmp_path / "whole").read_text())
    device.build(tiny(), split, raw_root, interim, out)
    (out / "manifest.yaml").unlink()
    device.shard_done(out, 1).unlink()
    for path in device.shard_files(out, 1, False, True):
        path.unlink()
    kept = (out / "shard_00000.features.npy").stat().st_mtime_ns
    again = yaml.safe_load(device.build(tiny(), split, raw_root, interim, out).read_text())
    assert again == whole and (out / "shard_00000.features.npy").stat().st_mtime_ns == kept
    (out / "manifest.yaml").unlink()
    with pytest.raises(ValueError, match="another config"):
        device.build(tiny(), split, raw_root, interim, out, repeats=2)


def test_a_build_without_clean_samples_keeps_every_other_file(raw_root: Path, tmp_path: Path) -> None:
    split = split_file(tmp_path / "train.txt", raw_root)
    interim = screened(tmp_path / "interim")
    full = yaml.safe_load(device.build(tiny(), split, raw_root, interim, tmp_path / "full").read_text())
    lean = yaml.safe_load(device.build(tiny(), split, raw_root, interim, tmp_path / "lean", keep_pcm=False).read_text())
    assert lean.pop("pcm") is False and not list((tmp_path / "lean").glob("*.pcm.npy"))
    assert {k: v for k, v in full["sha256"].items() if not k.endswith(".pcm.npy")} == lean.pop("sha256")
    assert {k: v for k, v in full.items() if k != "sha256"} == lean


def test_a_build_stored_in_float16_holds_the_float32_features_rounded(raw_root: Path, tmp_path: Path) -> None:
    split = split_file(tmp_path / "train.txt", raw_root)
    interim = screened(tmp_path / "interim")
    full = yaml.safe_load(device.build(tiny(), split, raw_root, interim, tmp_path / "full", pitch=True).read_text())
    half = device.build(tiny(), split, raw_root, interim, tmp_path / "half", pitch=True, dtype="float16")
    assert yaml.safe_load(half.read_text())["dtype"] == "float16" and "dtype" not in full
    for kind in (".features.npy", ".pitch.npy"):
        wide, narrow = (np.load(tmp_path / d / f"shard_00000{kind}") for d in ("full", "half"))
        assert narrow.dtype == np.float16 and np.array_equal(narrow, wide.astype(np.float16))


def test_a_build_on_another_pitch_links_the_log_mel_and_writes_only_its_pitch(raw_root: Path, tmp_path: Path) -> None:
    split = split_file(tmp_path / "train.txt", raw_root)
    interim, kept, out = screened(tmp_path / "interim"), tmp_path / "kept", tmp_path / "out"
    device.build(tiny(), split, raw_root, interim, kept, pitch=True, keep_pcm=False)
    scaled = tiny(pitch=tiny()["pitch"] | {"pitch_scale": 3.0})
    body = yaml.safe_load(
        device.build(scaled, split, raw_root, interim, out, pitch=True, keep_pcm=False, mel_from=kept).read_text()
    )
    assert body["mel_from"] == str(kept)
    for kind in (".features.npy", ".figures.npy", ".items.jsonl"):
        assert (out / f"shard_00000{kind}").stat().st_ino == (kept / f"shard_00000{kind}").stat().st_ino
    old, new = (np.load(d / "shard_00000.pitch.npy") for d in (kept, out))
    assert np.allclose(new[:, 1], old[:, 1] * 1.5, atol=1e-6) and np.array_equal(new[:, 0], old[:, 0])


def test_a_build_links_no_log_mel_simulated_otherwise_or_changed_since(raw_root: Path, tmp_path: Path) -> None:
    split = split_file(tmp_path / "train.txt", raw_root)
    interim, kept = screened(tmp_path / "interim"), tmp_path / "kept"
    device.build(tiny(), split, raw_root, interim, kept, pitch=True, keep_pcm=False)
    scaled = tiny(pitch=tiny()["pitch"] | {"pitch_scale": 3.0})
    with pytest.raises(ValueError, match="simulated otherwise"):
        device.build(
            tiny(seed=tiny()["seed"] + 1),
            split,
            raw_root,
            interim,
            tmp_path / "a",
            pitch=True,
            keep_pcm=False,
            mel_from=kept,
        )
    with pytest.raises(ValueError, match="simulated otherwise"):
        device.build(scaled, split, raw_root, interim, tmp_path / "b", pitch=True, mel_from=kept)
    features = np.load(kept / "shard_00000.features.npy")
    np.save(kept / "shard_00000.features.npy", features + np.float32(1e-3))
    with pytest.raises(ValueError, match="differ from this simulation"):
        device.build(scaled, split, raw_root, interim, tmp_path / "c", pitch=True, keep_pcm=False, mel_from=kept)


def test_the_captured_floor_comes_back_sample_for_sample_wrapping_round(tmp_path: Path) -> None:
    samples = np.random.default_rng(8).integers(-300, 300, (2, 1000))
    floor_session(tmp_path, "f", "probe", 13, samples)
    floor = device.load_floor({"board": "board_b", "sessions": ["f"]}, tmp_path, 13)
    mics = dataclasses.replace(board_b(), pcm_shift=13)
    pcm = device.digitise(np.zeros((2, 2500)), mics, np.random.default_rng(0), floor)
    wrapped = np.concatenate([samples] * 4, axis=1)
    assert sum(np.array_equal(wrapped[:, k : k + 2500], pcm.T) for k in range(1000)) == 1


def test_a_floor_is_a_probe_at_the_products_shift(tmp_path: Path) -> None:
    samples = np.zeros((2, 100), dtype=np.int64)
    floor_session(tmp_path, "noise", "noise", 13, samples)
    floor_session(tmp_path, "shift16", "probe", 16, samples)
    for name in ("noise", "shift16"):
        with pytest.raises(ValueError, match="a floor a probe at 13"):
            device.load_floor({"board": "board_b", "sessions": [name]}, tmp_path, 13)


def test_a_build_without_a_floor_takes_the_self_noise_and_records_no_floor(raw_root: Path, tmp_path: Path) -> None:
    split = split_file(tmp_path / "train.txt", raw_root)
    screened(tmp_path / "interim")
    microphone = {k: v for k, v in tiny()["microphone"].items() if k != "floor"}
    manifest = device.build(tiny(microphone=microphone), split, raw_root, tmp_path / "interim", tmp_path / "out")
    body = yaml.safe_load(manifest.read_text())
    assert "floor_sha256" not in body and "floor" not in body["config"]["microphone"]
    assert body["items"] == 5 and sorted((tmp_path / "out").glob("*.features.npy"))


def test_a_tilt_is_flat_below_its_corner_and_slopes_by_the_octave_above() -> None:
    t = np.arange(4 * FS) / FS
    for hz, octaves in ((500.0, 0.0), (2000.0, 1.0), (4000.0, 2.0)):
        tone = np.sin(2 * np.pi * hz * t)
        gain_db = 20 * np.log10(np.std(device.tilted(tone, -6.0, 1000.0)) / np.std(tone))
        assert abs(gain_db - (-6.0 * octaves)) < 0.01


def test_a_band_level_is_the_power_of_what_falls_in_the_band() -> None:
    t = np.arange(4 * FS) / FS
    levels = device.band_levels(0.1 * np.sin(2 * np.pi * 1500.0 * t))
    assert abs(levels[2] - 10 * np.log10(0.1**2 / 2)) < 0.1
    assert max(levels[:2] + levels[3:]) < levels[2] - 60


def test_a_speed_resamples_so_the_clip_shortens_and_its_pitch_rises() -> None:
    t = np.arange(FS) / FS
    tone = np.sin(2 * np.pi * 200.0 * t)
    assert device.spoken_at(tone, 1.0) is tone
    fast = device.spoken_at(tone, 1.1)
    assert abs(len(fast) - FS / 1.1) <= 1
    peak_hz = np.argmax(np.abs(np.fft.rfft(fast))) * FS / len(fast)
    assert abs(peak_hz - 220.0) < 2.0


def test_speeds_draw_per_item_and_leave_the_rooms_levels_and_noise_alone(raw_root: Path, tmp_path: Path) -> None:
    split = split_file(tmp_path / "train.txt", raw_root)
    interim = screened(tmp_path / "interim")
    plain = device.build(tiny(), split, raw_root, interim, tmp_path / "plain")
    sped = device.build(tiny(), split, raw_root, interim, tmp_path / "sped", speeds=(0.9, 1.1))
    assert "speeds" not in yaml.safe_load(plain.read_text()) and yaml.safe_load(sped.read_text())["speeds"] == [
        0.9,
        1.1,
    ]
    for before, after in zip(items_of(tmp_path / "plain"), items_of(tmp_path / "sped"), strict=True):
        assert after["speed"] in (0.9, 1.1) and "speed" not in before
        assert all(after[k] == before[k] for k in ("item", "session", "bank_room", "spl_1m_db", "noise"))
    assert {i["speed"] for i in items_of(tmp_path / "sped")} == {0.9, 1.1}


def test_a_one_microphone_session_is_heard_as_the_same_microphone_twice(tmp_path: Path) -> None:
    rng = np.random.default_rng(11)
    x = 0.05 * rng.standard_normal(40 * grid.HOP_SAMPLES + 77)
    write_wav(tmp_path / "one" / "mic.wav", x)
    for m in range(array.N_MICS):
        write_wav(tmp_path / "two" / f"ch{m}.wav", x)
    one, two = device.session_mics(tmp_path / "one"), device.session_mics(tmp_path / "two")
    assert one.shape == (40 * grid.HOP_SAMPLES, 1) and two.shape == (40 * grid.HOP_SAMPLES, array.N_MICS)
    mel = Mel(MelConfig(**tiny()["features"]))
    heard = [device.listen(pcm, ChainConfig(), mel) for pcm in (one, two)]
    assert all(np.array_equal(a, b) for a, b in zip(*heard, strict=True))


NOISE_SESSION = {"seed": 5, "session_s": 6.0, "spl_1m_db": [60.0, 60.0], "gap_s": [0.5, 0.5]}


def noise_session(raw: Path, interim: Path, spec: dict, names: list[str]) -> tuple:
    cfg = tiny()
    mics = dataclasses.replace(device.load_microphones(cfg["microphone"]), self_noise_rms=0.0)
    bank = device.room_bank(cfg, interim, 1)
    return device.simulate_noise_session(cfg, spec, 1, 3, names, bank, mics, ItemReader(raw))


def test_a_noise_session_is_its_clips_apart_by_the_gap_and_the_same_for_its_seed(
    raw_root: Path, tmp_path: Path
) -> None:
    names = ["noise/hum/hum.wav"]
    pcm, spans, draws = noise_session(raw_root, tmp_path / "interim", NOISE_SESSION, names)
    again, _, _ = noise_session(raw_root, tmp_path / "interim", NOISE_SESSION, names)
    assert np.array_equal(pcm, again) and len(pcm) == round(NOISE_SESSION["session_s"] * FS)
    gap = round(NOISE_SESSION["gap_s"][0] * FS)
    assert spans[0][0] == gap and all(b[0] - a[1] == gap for a, b in itertools.pairwise(spans))
    assert [s[2] for s in spans] == names * len(spans) and spans[-1][1] <= len(pcm)
    assert set(draws) == {"session", "bank_room"}
    other, _, _ = noise_session(raw_root, tmp_path / "interim", NOISE_SESSION | {"seed": 6}, names)
    assert not np.array_equal(pcm, other)


def test_a_louder_noise_session_is_louder_by_its_spl(raw_root: Path, tmp_path: Path) -> None:
    names = ["noise/hum/hum.wav"]
    quiet, _, _ = noise_session(raw_root, tmp_path / "interim", NOISE_SESSION, names)
    loud, _, _ = noise_session(raw_root, tmp_path / "interim", NOISE_SESSION | {"spl_1m_db": [70.0, 70.0]}, names)
    gain_db = 10 * math.log10(np.mean(loud.astype(np.float64) ** 2) / np.mean(quiet.astype(np.float64) ** 2))
    assert abs(gain_db - 10.0) < 0.2


def test_a_noise_build_holds_its_sessions_and_goes_on_alike(raw_root: Path, tmp_path: Path) -> None:
    cfg, spec = tiny(), NOISE_SESSION | {"session_s": 3.0, "sessions_per_shard": 2}
    pools = {"hum": ["noise/hum/hum.wav"], "again": ["noise/hum/hum.wav"]}
    interim = tmp_path / "interim"
    manifest = device.build_noise(cfg, spec, pools, 1, 2, raw_root, interim, tmp_path / "a")
    built = yaml.safe_load(manifest.read_text())
    assert built["sessions"] == 4 and abs(built["hours"] - 4 * 3.0 / 3600) < 1e-3
    items = items_of(tmp_path / "a")
    assert [i["pool"] for i in items] == ["hum", "hum", "again", "again"]
    assert sum(i["n_frames"] for i in items) == sum(len(np.load(f)) for f in (tmp_path / "a").glob("*.features.npy"))
    assert device.build_noise(cfg, spec, pools, 1, 2, raw_root, interim, tmp_path / "a") == manifest
    device.build_noise(cfg, spec, pools, 1, 2, raw_root, interim, tmp_path / "b")
    device.build_noise(cfg, spec, pools, 2, 2, raw_root, interim, tmp_path / "c")
    same, other = (yaml.safe_load((tmp_path / d / "manifest.yaml").read_text())["sha256"] for d in "bc")
    assert same == built["sha256"] and other != built["sha256"]
    with pytest.raises(ValueError, match="other draws"):
        device.build_noise(cfg, spec, pools, 2, 2, raw_root, interim, tmp_path / "a")
    wider = spec | {"workers": 3, "split": "other", "pools": [{"name": "hum"}]}
    assert device.build_noise(cfg, wider, pools, 1, 2, raw_root, interim, tmp_path / "a") == manifest
    with pytest.raises(ValueError, match="other draws"):
        device.build_noise(cfg, spec | {"spl_1m_db": [50.0, 50.0]}, pools, 1, 2, raw_root, interim, tmp_path / "a")


def test_a_noise_build_that_recorded_its_whole_spec_is_still_its_own(raw_root: Path, tmp_path: Path) -> None:
    cfg, spec, interim = tiny(), NOISE_SESSION | {"session_s": 3.0, "sessions_per_shard": 2}, tmp_path / "interim"
    pools = {"hum": ["noise/hum/hum.wav"]}
    manifest = device.build_noise(cfg, spec, pools, 1, 1, raw_root, interim, tmp_path / "a")
    begun = tmp_path / "a" / "build.yaml"
    whole = yaml.safe_load(begun.read_text()) | {"noise": spec | {"workers": 10, "split": "noise4"}}
    begun.write_text(yaml.safe_dump(whole))
    assert device.build_noise(cfg, spec, pools, 1, 1, raw_root, interim, tmp_path / "a") == manifest


def test_srpipe_ns_puts_its_engine_in_the_slot_and_an_unknown_engine_stops(monkeypatch) -> None:
    cfg = ChainConfig()
    monkeypatch.delenv("SRPIPE_NS", raising=False)
    assert device.with_ns_engine(cfg) is cfg
    own = dataclasses.replace(cfg, ns_slot=lambda: None)
    monkeypatch.setenv("SRPIPE_NS", "gtcrn")
    assert device.with_ns_engine(own) is own
    pytest.importorskip("torch")
    pytest.importorskip("einops")
    monkeypatch.setenv("SRPIPE_NS", "nsnet9")
    with pytest.raises(SystemExit, match="nsnet9"):
        device.with_ns_engine(cfg)


def test_srpipe_ns_floor_db_floors_the_plugged_net_and_goes_into_the_build_record(monkeypatch) -> None:
    from srpipe.tasks.ns import ulunas_mirror

    monkeypatch.setattr(ulunas_mirror, "slot_factory", lambda: "slot")
    monkeypatch.setenv("SRPIPE_NS", "ulunas")
    monkeypatch.delenv("SRPIPE_NS_FLOOR_DB", raising=False)
    assert device.with_ns_engine(ChainConfig()).ns_floor_db == ChainConfig().ns_floor_db
    assert device.heard_ns() == {"ns": "ulunas"}
    monkeypatch.setenv("SRPIPE_NS_FLOOR_DB", "-128")
    plugged = device.with_ns_engine(ChainConfig())
    assert (plugged.ns_slot, plugged.ns_floor_db) == ("slot", -128.0)
    assert device.heard_ns() == {"ns": "ulunas", "ns_floor_db": -128}
    assert device.same_ns({"ns": "ulunas", "ns_floor_db": -128})
    assert not device.same_ns({"ns": "ulunas"})
    assert not device.same_ns({"ns": "ulunas", "ns_floor_db": -12})


@pytest.mark.parametrize("raw", ["-129", "1", "-12.5", "none"])
def test_negative_control_a_floor_the_nvs_key_cannot_hold_stops(monkeypatch, raw: str) -> None:
    monkeypatch.setenv("SRPIPE_NS", "ulunas")
    monkeypatch.setenv("SRPIPE_NS_FLOOR_DB", raw)
    with pytest.raises(SystemExit, match="whole dB"):
        device.heard_ns()


def test_negative_control_a_floor_without_a_net_stops(monkeypatch) -> None:
    monkeypatch.delenv("SRPIPE_NS", raising=False)
    monkeypatch.setenv("SRPIPE_NS_FLOOR_DB", "-128")
    with pytest.raises(SystemExit, match="must name the net"):
        device.with_ns_engine(ChainConfig())


def test_the_server_inputs_are_every_file_the_splits_pools_and_boards_read_and_nothing_else(tmp_path: Path) -> None:
    root = tmp_path
    files = [
        "raw/speech/x/a.wav",
        "raw/speech/x/unused.wav",
        "raw/speech/y/part.parquet",
        "interim/wake/synth/b.wav",
        "interim/spans/speech/vimd/data/f/0_0.000-1.000.flac",
        "raw/noise/pool/n1.wav",
        "raw/noise/pool/n2.wav",
        "raw/noise/pool/rejected.wav",
        "raw/device/board_b/s1/ch0.wav",
        "raw/device/board_b/s1/session.json",
        "raw/device/board_b/s2/ch0.wav",
        "interim/scenes/device/rooms/rooms.yaml",
    ]
    for name in files:
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_bytes(b"x")
    screened = root / "interim" / "screen" / "rejects.tsv"
    screened.parent.mkdir(parents=True)
    screened.write_text("item\treason\nnoise/pool/rejected.wav\tclipped\n", encoding="utf-8")
    folder = root / "splits" / "wake" / "v1"
    folder.mkdir(parents=True)
    rows = [
        "speech/x/a.wav@0.000-1.000\ts\tr\tpublic",
        "speech/y/part.parquet#7\ts\tr\tpublic",
        "wake/synth/b.wav\ts\tr\tsynth",
        "speech/vimd/data/f/0_0.000-1.000.flac\ts\tr\tpublic",
    ]
    (folder / "train.txt").write_text("\n".join(rows) + "\n", encoding="utf-8")
    manifest = root / "board.csv"
    manifest.write_text("session,board\ns1,board_b\n", encoding="utf-8")
    paths = {"raw": root / "raw", "interim": root / "interim", "splits": root / "splits", "manifests": root}
    index = inputs.data_index(root)
    spec = {"splits": ["wake/v1"], "boards": ["board.csv"], "folders": ["interim/scenes/device/rooms"]}
    found, missing = inputs.inputs(spec, paths, index)
    pools = inputs.pool_inputs({"noise": {"pools": [{"dir": "noise/pool", "glob": "*.wav"}]}}, paths)
    assert missing == []
    assert found == {
        "raw/speech/x/a.wav",
        "raw/speech/y/part.parquet",
        "interim/wake/synth/b.wav",
        "interim/spans/speech/vimd/data/f/0_0.000-1.000.flac",
        "raw/device/board_b/s1/ch0.wav",
        "raw/device/board_b/s1/session.json",
        "interim/scenes/device/rooms/rooms.yaml",
    }
    assert pools == {"raw/noise/pool/n1.wav", "raw/noise/pool/n2.wav"}
    (folder / "val.txt").write_text("speech/x/gone.wav\ts\tr\tpublic\n", encoding="utf-8")
    assert inputs.inputs(spec, paths, index)[1] == ["speech/x/gone.wav"]
    with pytest.raises(FileNotFoundError, match="nothing under"):
        inputs.inputs({"folders": ["interim/absent"]}, paths, index)


def test_the_server_gets_the_pitch_run_the_contract_names_and_a_missing_one_stops(tmp_path: Path, monkeypatch) -> None:
    named = inputs.swift_pitch.int8_run(load_device(Path("scenes/device.yaml"))["pitch"])
    assert named is not None and named.name == listen.PITCH["int8"]["run"]
    run = tmp_path / "artifacts" / "pitch" / "runs" / "r1"
    monkeypatch.setattr(inputs, "ARTIFACTS", tmp_path / "artifacts")
    monkeypatch.setattr(inputs.swift_pitch, "int8_run", lambda spec: run)
    spec = {"simulations": ["scenes/device.yaml"]}
    with pytest.raises(FileNotFoundError, match="absent from ml/artifacts"):
        inputs.run_inputs(spec)
    run.mkdir(parents=True)
    assert inputs.run_inputs(spec) == {"pitch/runs/r1"}
