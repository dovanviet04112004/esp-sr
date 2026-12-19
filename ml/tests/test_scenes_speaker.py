"""The speaker survey's figures: EER at the crossing, a threshold that lets at most the asked share of non-targets
through, and EER over the pairs of a set of windows; noise lands on a recording at the SNR asked."""

from __future__ import annotations

import itertools

import numpy as np
import pytest

from srpipe.generated import grid
from srpipe.generated import speaker as contract
from srpipe.scenes import device

pytest.importorskip("torch")

from srpipe.scenes import speaker


def test_eer_is_zero_when_apart_and_a_half_when_the_same() -> None:
    assert speaker.eer(np.array([0.8, 0.9]), np.array([0.1, 0.2])) == 0.0
    same = np.linspace(0.0, 1.0, 101)
    assert speaker.eer(same, same) == pytest.approx(0.5, abs=0.01)


def test_eer_of_one_crossing_pair() -> None:
    # Accepting at >= 0.5: one target of four missed, one non-target of four passing.
    target, nontarget = np.array([0.4, 0.6, 0.7, 0.8]), np.array([0.1, 0.2, 0.3, 0.5])
    assert speaker.eer(target, nontarget) == pytest.approx(0.25)


def test_threshold_lets_through_at_most_the_share_asked() -> None:
    nontarget = np.arange(100, dtype=np.float64)
    for passing in (0.0, 0.01, 0.05, 0.5):
        t = speaker.threshold_at(nontarget, passing)
        assert np.mean(nontarget > t) <= passing
        assert np.mean(nontarget > t - 1.0) > passing


def test_pair_eer_on_two_clean_clusters_is_zero() -> None:
    rng = np.random.default_rng(0)
    a, b = np.array([1.0, 0.0, 0.0]), np.array([0.0, 1.0, 0.0])
    x = np.stack(
        [a + 0.05 * rng.standard_normal(3) for _ in range(5)] + [b + 0.05 * rng.standard_normal(3) for _ in range(5)]
    )
    assert speaker.pair_eer(x, ["a"] * 5 + ["b"] * 5) == 0.0


def test_owner_figures_pool_a_distance_s_sessions_as_the_gate_reads_them() -> None:
    """At 3 m one session keeps 2 of its 4 accepted windows and the other 4 of 6: per distance that is 6 of 10, not
    the mean of the two shares nor the worse one."""
    toward, away, aside = np.eye(3)[0], -np.eye(3)[0], np.eye(3)[1]

    def owner(group: str, e: np.ndarray) -> tuple:
        return speaker.Window("me", group, np.zeros(16, np.float32), accepted=True), e

    rows = [owner("d1 100", toward), owner("d1 100", toward)]
    rows += [owner("d1 300", e) for e in (toward, toward, away, away)]
    rows += [owner("d2 300", e) for e in (toward,) * 4 + (away,) * 2]
    rows += [(speaker.Window(f"them{k}", "d1 100", np.zeros(16, np.float32)), aside) for k in range(20)]
    cfg = {
        "seed": 1,
        "owner": {"spk": "me", "enrol": {"date": "d1", "distance_cm": "100"}, "counts": [1], "draws": 1},
        "rule": {"impostors_passing": 0.05, "curve": [0.05]},
    }
    figures = speaker.owner_figures(np.array([e for _, e in rows]), [w for w, _ in rows], cfg, [1.0])[1]
    assert figures["kept accepted d1 300"] == 0.5
    assert figures["kept accepted d2 300"] == pytest.approx(4 / 6)
    assert figures["kept accepted 300 cm"] == pytest.approx(6 / 10)


def flat_pair() -> device.Microphones:
    """Board B's pair with no difference between its microphones and no self noise."""
    n = grid.N_BINS
    return device.Microphones(
        np.ones(n, dtype=np.complex64), np.linspace(0.0, grid.SAMPLE_RATE_HZ / 2, n), np.zeros(n), np.zeros(n), 0, 0, 0
    )


def recording(rng: np.random.Generator, hops: int, talk: np.ndarray) -> np.ndarray:
    """A floor on both channels everywhere and a louder talker on the hops of talk, (samples, mics) int16."""
    floor = 30.0 * rng.standard_normal((hops * speaker.HOP, 2))
    voice = np.repeat(talk, speaker.HOP)[:, None] * 2000.0 * rng.standard_normal((hops * speaker.HOP, 1))
    return np.clip(np.rint(floor + voice), -32768, 32767).astype(np.int16)


def test_noise_lands_at_the_snr_asked_over_the_talker_with_the_floor_taken_out() -> None:
    rng, hops = np.random.default_rng(3), 200
    talk = np.zeros(hops, dtype=bool)
    talk[50:120] = True
    pcm = recording(rng, hops, talk)
    rirs = np.zeros((2, 2, 4), dtype=np.float32)
    rirs[device.NOISE, :, 0] = 1.0
    out = speaker.with_noise(pcm, talk, rirs, rng.standard_normal(len(pcm)), 10.0, flat_pair())
    added = out.astype(np.float64) - pcm
    power = np.mean(pcm[:, 0].astype(np.float64).reshape(-1, speaker.HOP) ** 2, axis=1)
    talker = power[talk].mean() - power[~talk].mean()
    assert 10 * np.log10(talker / np.mean(added[:, 0] ** 2)) == pytest.approx(10.0, abs=0.05)
    assert np.max(np.abs(added[:, 0] - added[:, 1])) <= 1.0


def test_a_one_microphone_recording_keeps_one_channel_and_gets_ch0s_noise() -> None:
    rng, hops = np.random.default_rng(5), 200
    talk = np.zeros(hops, dtype=bool)
    talk[50:120] = True
    pcm = recording(rng, hops, talk)
    rirs = np.zeros((2, 2, 4), dtype=np.float32)
    rirs[device.NOISE, :, 0] = 1.0
    noise = rng.standard_normal(len(pcm))
    two = speaker.with_noise(pcm, talk, rirs, noise, 10.0, flat_pair())
    one = speaker.with_noise(pcm[:, :1], talk, rirs, noise, 10.0, flat_pair())
    assert one.shape == (len(pcm), 1)
    assert np.array_equal(one[:, 0], two[:, 0])


def test_noise_saturates_as_the_board_does_and_needs_speech_and_silence() -> None:
    rng, hops = np.random.default_rng(4), 100
    talk = np.zeros(hops, dtype=bool)
    talk[20:60] = True
    pcm = recording(rng, hops, talk)
    rirs = np.zeros((2, 2, 1), dtype=np.float32)
    rirs[device.NOISE, :, 0] = 1.0
    music = rng.standard_normal(len(pcm))
    loud = speaker.with_noise(pcm, talk, rirs, music, -40.0, flat_pair())
    assert loud.dtype == np.int16 and loud.max() == 32767 and loud.min() == -32768
    with pytest.raises(ValueError, match="speech and hops without"):
        speaker.with_noise(pcm, np.zeros(hops, dtype=bool), rirs, music, 10.0, flat_pair())


def test_a_window_from_its_first_vad_hop_and_its_snr_over_its_lead() -> None:
    lead = np.full(3 * speaker.HOP, 0.01, dtype=np.float32)
    talk = np.full(2 * speaker.HOP, 0.1, dtype=np.float32)
    w = speaker.Window("owner", "x", np.concatenate([lead, talk]), True, ("s#0",), 3)
    assert speaker.speech_of(w).samples.tolist() == talk.tolist() and speaker.speech_of(w).lead_hops == 0
    assert speaker.snr_db(w) == pytest.approx(20.0)
    assert np.isnan(speaker.snr_db(speaker.speech_of(w)))


def a_window(lead_hops: int, speech_hops: int, value: int, ahead: np.ndarray | None) -> speaker.Window:
    """A command window as svc_listen cuts it: a lead of 1, speech of value, then vad's hangover and the hop past it."""
    hops = [1] * lead_hops + [value] * speech_hops + [2] * (speaker.HANGOVER_HOPS + 1)
    samples = np.repeat(np.array(hops, np.float32), speaker.HOP) / speaker.PCM_FULL_SCALE
    return speaker.Window("owner", "g 5", samples, lead_hops=lead_hops, ahead=ahead)


def hop_values(pcm: np.ndarray) -> list[int]:
    """The value of each whole hop of a speaker window, read from its end."""
    whole = len(pcm) // speaker.HOP * speaker.HOP
    return pcm[len(pcm) - whole :].reshape(-1, speaker.HOP)[:, 0].tolist()


def test_the_speaker_hears_the_wake_word_then_the_command_with_the_pause_and_the_hangover_cut() -> None:
    word = np.full(contract.WINDOW_SAMPLES, 7 / speaker.PCM_FULL_SCALE, np.float32)
    heard = hop_values(speaker.voice_of(a_window(125, 30, 9, word), contract.WINDOW_SAMPLES))
    tail = speaker.HANGOVER_HOPS + 1 - speaker.TRIM_HOPS
    assert heard[-tail:] == [2] * tail
    assert heard[-tail - 30 : -tail] == [9] * 30
    assert heard[-tail - 30 - contract.PAUSE_HOPS : -tail - 30] == [1] * contract.PAUSE_HOPS
    assert set(heard[: -tail - 30 - contract.PAUSE_HOPS]) == {7}, "everything ahead of the pause is the wake word's"
    alone = hop_values(speaker.voice_of(a_window(125, 30, 9, None), contract.WINDOW_SAMPLES))
    assert 7 not in alone and alone[-tail - 30 : -tail] == [9] * 30, "without a wake word, its own lead"


def test_a_long_command_leaves_the_wake_word_its_share_and_is_heard_from_its_start() -> None:
    word = np.full(contract.WINDOW_SAMPLES, 7 / speaker.PCM_FULL_SCALE, np.float32)
    window = a_window(125, 60, 9, word)
    later = np.repeat(np.full(60, 5, np.float32), speaker.HOP) / speaker.PCM_FULL_SCALE
    tail = (speaker.HANGOVER_HOPS + 1) * speaker.HOP
    samples = np.concatenate([window.samples[:-tail], later, window.samples[-tail:]])
    heard = hop_values(speaker.voice_of(speaker.replace(window, samples=samples), contract.WINDOW_SAMPLES))
    assert 2 not in heard, "its end is what goes"
    assert heard[-2:] == [9, 9] and heard[-speaker.COMMAND_HOPS] == 1
    assert set(heard[: -speaker.COMMAND_HOPS]) == {7} and len(heard) - speaker.COMMAND_HOPS >= contract.WAKE_HOPS - 1


def test_a_command_said_in_the_same_breath_keeps_every_hop_between() -> None:
    word = np.full(contract.WINDOW_SAMPLES, 7 / speaker.PCM_FULL_SCALE, np.float32)
    heard = hop_values(speaker.voice_of(a_window(3, 30, 9, word), contract.WINDOW_SAMPLES))
    assert heard.count(1) == 3, "a lead shorter than the pause stays whole"


def test_the_words_end_lies_past_the_speech_and_within_vads_hangover() -> None:
    clean = np.arange(200 * speaker.HOP, dtype=np.int32).astype(np.int16)
    ahead = speaker.word_ahead(clean, 100, 100 + 30 + speaker.HANGOVER_HOPS - 1)
    assert len(ahead) == contract.WINDOW_SAMPLES
    assert round(float(ahead[-1]) * speaker.PCM_FULL_SCALE) == int(
        clean[(130 + speaker.MARK_LATE_HOPS) * speaker.HOP - 1]
    )


def test_phrases_last_as_commands_do_and_end_where_the_speech_is_quietest() -> None:
    spec = {"min_s": 0.45, "max_s": 0.8}
    x = np.ones(5 * 16000)
    for at in (9600, 19200, 30400):
        x[at : at + 160] = 0.01
    spans = speaker.phrases_of(x, spec)
    assert all(spec["min_s"] <= (b - a) / 16000 <= spec["max_s"] for a, b in spans)
    assert [b for _, b in spans][:3] == [9600, 19200, 30400]
    assert all(a == b for (_, b), (a, _) in itertools.pairwise(spans)), "one after another"


def test_a_strangers_wake_word_is_never_the_window_itself() -> None:
    clean = np.repeat(np.arange(300, dtype=np.int16), speaker.HOP)
    spans = [(20 * k, 20 * k + 16) for k in range(1, 12)]
    windows = [speaker.Window("s", "near", np.zeros(1, np.float32)) for _ in spans]
    got = speaker.after_another(windows, spans, clean, np.random.default_rng(3))
    own = [speaker.word_ahead(clean, *span) for span in spans]
    assert len(got) == len(windows)
    assert not any(np.array_equal(w.ahead, theirs) for w, theirs in zip(got, own, strict=True))
    assert speaker.after_another(windows[:1], spans[:1], clean, np.random.default_rng(3)) == []


def test_close_talkers_sound_alike_loud_with_the_noise_at_the_snr_asked() -> None:
    spec = {"lead_s": 1.0, "gap_s": 0.5, "level_dbfs": -30.0, "floor_dbfs": -90.0, "active_below_peak_db": 25}
    tone = np.sin(2 * np.pi * 440 * np.arange(8000) / 16000)
    pcm = speaker.close_pcm([0.5 * tone, 0.01 * tone], spec, None, np.random.default_rng(1))
    assert pcm.shape == ((1.0 + 2 * 1.0) * 16000 // speaker.HOP * speaker.HOP, 1)
    loud = [np.sqrt(np.mean((pcm[a + 1000 : a + 7000, 0] / 32768.0) ** 2)) for a in (16000, 32000)]
    assert np.allclose(20 * np.log10(loud), -30.0, atol=0.2)
    noisy = speaker.close_pcm(
        [tone], spec, (np.random.default_rng(2).normal(size=4000), 10.0), np.random.default_rng(1)
    )
    quiet = noisy[:15000, 0] / 32768.0
    assert abs(20 * np.log10(np.sqrt(np.mean(quiet**2))) + 40.0) < 0.5, "10 dB under the talker"
