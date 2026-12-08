"""Wake split: voices follow their speaker's role, clones of speakerless corpora train, negatives never say the wake
word, test_neg comes only from its corpora less the speakers moved whole into val_neg, train_neg stops at its hours,
and the extract's clips of the word join the train positives; a build's items get their clip's median F0 once, and
train_neg its sentences' units, refused for another dialect; the owner's board sessions saying the word are cut into
real positives that end where the word does."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest
import yaml

from srpipe.core import corpus, extract, splits
from srpipe.core.audio_io import write_wav
from srpipe.core.config import load_device, load_yaml
from srpipe.generated import grid
from srpipe.scenes import device
from srpipe.tasks.wake import CONFIG, data, synth


def synth_clip(kind: str, speaker: str, n: int) -> dict:
    ident = f"preset_{n:02d}_t0_s0" if kind == "preset" else f"clone_{speaker}_t0_s{n}"
    return {"engine": "f5", "id": ident, "speaker": speaker, "kept": n != 3, "seconds": 1.0}


def pinned() -> dict:
    """wake.yaml with the word and hard near-miss settings these tests were written around, whatever word is chosen."""
    cfg = load_yaml(CONFIG)
    cfg["word"] = "chào mi na"
    cfg["synth"]["hard"] = {"held_out": ["chào mẹ", "chào minh", "chào bạn"]}
    cfg["split"]["hard"] = ["\\bchào [mnlbv]", "\\bmươi (lăm|năm|ba|nhăm)\\b", "i n[aàáảãạ]\\b"]
    cfg["split"].pop("val_from_test", None)
    return cfg


def test_the_wake_split_keeps_speakers_words_and_sources_apart() -> None:
    cfg = pinned()
    cfg["split"] |= {"val_speakers": 0.5, "negative_hours": 3 / 3600}
    speakers = [f"VIVOSSPK{k:02d}" for k in range(1, 5)]
    public = [
        corpus.Clip(f"speech/vivos/train/waves/{s}/{s}_{n}.wav", s, "một câu") for s in speakers for n in range(2)
    ]
    public += [corpus.Clip(f"speech/bud500/data/train-0.parquet#{n}", None, "câu khác") for n in range(6)]
    public += [corpus.Clip("speech/bud500/data/train-0.parquet#6", None, "chào mi na nhé")]
    public += [corpus.Clip("speech/common_voice_vi/c/vi/clips/a.mp3", "cv1", "câu thử")]
    public += [corpus.Clip("speech/common_voice_vi/c/vi/clips/b.mp3", "cv2", "Chào Mi Na!")]
    seconds = dict.fromkeys((c.item for c in public), 1.0)
    clones = [synth_clip("clone", s, n) for s in [*speakers, "bud500_00000_001_00002"] for n in range(4)]
    manifests = {synth.SETS["positives"]: clones, synth.SETS["negatives"]: [synth_clip("preset", "Adam", 0)]}
    files = data.build(cfg, public, seconds, manifests)
    role_of = {r.spk: name.split("_")[0] for name, rows in files.items() for r in rows if r.spk != splits.ABSENT}
    val_speakers = {s for s in speakers if role_of.get(s) == "val"}
    assert len(val_speakers) == 2
    assert {r.spk for r in files["val_pos.txt"]} == val_speakers
    assert all(r.spk == splits.ABSENT for r in files["train_pos.txt"] if "bud500" in r.item)
    assert len(files["train_pos.txt"]) + len(files["val_pos.txt"]) == 5 * 3
    negatives = [r.item for name in ("train_neg.txt", "val_neg.txt", "test_neg.txt") for r in files[name]]
    assert "speech/bud500/data/train-0.parquet#6" not in negatives
    assert [r.item for r in files["test_neg.txt"]] == ["speech/common_voice_vi/c/vi/clips/a.mp3"]
    assert sum(r.origin == "public" for r in files["train_neg.txt"]) == 3


def test_a_share_of_test_speakers_moves_whole_into_val_neg() -> None:
    cfg = pinned()
    cfg["split"] |= {"val_speakers": 0.5, "negative_hours": 1.0, "val_from_test": {"speech/common_voice_vi/": 0.5}}
    people = [f"cv{k}" for k in range(6)]
    public = [
        corpus.Clip(f"speech/common_voice_vi/c/vi/clips/{p}_{n}.mp3", p, "câu thử") for p in people for n in range(3)
    ]
    public += [corpus.Clip("speech/vivos/test/waves/VIVOSDEV01/VIVOSDEV01_1.wav", "VIVOSDEV01", "câu khác")]
    public += [corpus.Clip("speech/vivos/train/waves/VIVOSSPK01/VIVOSSPK01_1.wav", "VIVOSSPK01", "một câu")]
    seconds = dict.fromkeys((c.item for c in public), 1.0)
    manifests = {synth.SETS["positives"]: [], synth.SETS["negatives"]: []}
    files = data.build(cfg, public, seconds, manifests)
    in_val = {r.spk for r in files["val_neg.txt"] if "common_voice" in r.item}
    in_test = {r.spk for r in files["test_neg.txt"] if "common_voice" in r.item}
    assert len(in_val) == 3 and in_val | in_test == set(people) and not in_val & in_test
    assert sum(r.spk in in_val for r in files["val_neg.txt"]) == 3 * 3
    assert any("vivos/test" in r.item for r in files["test_neg.txt"])
    without = {**cfg, "split": {k: v for k, v in cfg["split"].items() if k != "val_from_test"}}
    assert {r.spk for r in data.build(without, public, seconds, manifests)["test_neg.txt"]} >= set(people)


def test_hard_files_mine_the_families_by_role_and_leave_the_other_five_as_they_were() -> None:
    cfg = pinned()
    cfg["split"] |= {"val_speakers": 0.5, "negative_hours": 1.0}
    speakers = [f"VIVOSSPK{k:02d}" for k in range(1, 5)]
    texts = ["sáu mươi lăm", "chào mọi người", "chào mẹ đi", "một câu"]
    public = [
        corpus.Clip(f"speech/vivos/train/waves/{s}/{s}_{n}.wav", s, t) for s in speakers for n, t in enumerate(texts)
    ]
    seconds = dict.fromkeys((c.item for c in public), 1.0)
    clones = [synth_clip("clone", s, n) for s in speakers for n in range(2)]
    hard = [synth_clip("clone", s, 7) | {"id": f"clone_{s}_t9_s0"} for s in speakers]
    manifests = {synth.SETS["positives"]: clones, synth.SETS["negatives"]: [synth_clip("preset", "Adam", 0)]}
    without = {**cfg, "split": {k: v for k, v in cfg["split"].items() if k != "hard"}}
    before = data.build(without, public, seconds, manifests)
    after = data.build(cfg, public, seconds, manifests | {synth.SETS["hard"]: hard})
    assert {name: after[name] for name in before} == before
    mined = {r.item.rsplit("_", 1)[1] for name in ("train_hard.txt", "val_hard.txt") for r in after[name]}
    assert mined >= {"0.wav", "1.wav"} and "2.wav" not in mined and "3.wav" not in mined
    val_voices = {r.spk for r in after["val_pos.txt"]}
    assert not {r.spk for r in after["train_hard.txt"] if r.origin == "public"} & val_voices
    assert not {r.item for r in after["val_hard.txt"]} & {r.item for r in after["val_neg.txt"]}
    for role in ("train", "val"):
        assert sum(r.item.startswith("wake/synth_hard/") for r in after[f"{role}_hard.txt"]) == 2


def test_tts_positives_end_just_after_their_word(tmp_path) -> None:
    cfg = pinned()
    hop, fs = grid.HOP_SAMPLES, grid.SAMPLE_RATE_HZ
    word = np.zeros(fs)
    word[10 * hop : 30 * hop] = 0.5 * np.sin(np.arange(20 * hop) * 0.3)
    assert data.speech_end_s(word, 40.0) == 30 * hop / fs
    write_wav(tmp_path / "wake/synth_pos/f5/a.wav", word)
    write_wav(tmp_path / "wake/synth_pos/f5/b.wav", word[: 30 * hop])
    clips = [{"engine": "f5", "id": i, "speaker": "S", "kept": i != "c", "seconds": 1.0} for i in ("a", "b", "c")]
    clips[1]["seconds"] = 30 * hop / fs
    out = data.trimmed(clips, "synth_pos", cfg, tmp_path)
    assert out[0]["cut_s"] == round(30 * hop / fs, 3) and "cut_s" not in out[1] and "cut_s" not in out[2]
    rows = data.synth_rows(out, "synth_pos", {})["train"]
    assert rows[0].item == f"wake/synth_pos/f5/a.wav@0.000-{out[0]['cut_s']:.3f}"
    assert rows[1].item == "wake/synth_pos/f5/b.wav" and len(rows) == 2


def test_simulate_links_a_twin_build_instead_of_running_it_again(tmp_path, monkeypatch) -> None:
    cfg = load_yaml(CONFIG)
    device_cfg = load_device(cfg["features"])
    lines = "wake/synth_pos/f5/a.wav\tx\t-\tsynth\n"
    split_v1, split_v2 = tmp_path / "splits" / "wake" / "v1", tmp_path / "splits" / "wake" / "v2"
    for folder in (split_v1, split_v2):
        folder.mkdir(parents=True)
        (folder / "val_pos.txt").write_text(lines, encoding="utf-8")
    built = tmp_path / "processed" / "wake" / "v1" / "val_pos"
    built.mkdir(parents=True)
    (built / "shard_00000.features.npy").write_bytes(b"features")
    manifest = {"config": device_cfg, "split": {"sha256": splits.sha256_of(split_v1 / "val_pos.txt")}, "repeats": 1}
    (built / "manifest.yaml").write_text(data.yaml.safe_dump(manifest), encoding="utf-8")
    monkeypatch.setattr(data.device, "build", lambda *a, **k: (_ for _ in ()).throw(AssertionError("simulated")))
    paths = {"splits": tmp_path / "splits", "processed": tmp_path / "processed", "raw": tmp_path, "interim": tmp_path}
    unboarded = cfg["eval"] | {"board": cfg["eval"]["board"] | {"train": []}}
    no_side_task = cfg["train"] | {"aux": cfg["train"]["aux"] | {"weight": 0}}
    run = {"simulate": {"split": "v2", "workers": 1, "repeats": {}}, "eval": unboarded, "train": no_side_task}
    data.simulate(cfg | run, paths)
    linked = tmp_path / "processed" / "wake" / "v2" / "val_pos" / "shard_00000.features.npy"
    assert linked.stat().st_ino == (built / "shard_00000.features.npy").stat().st_ino


def test_simulate_links_the_board_cut_another_version_made_of_the_same_sessions(tmp_path, monkeypatch) -> None:
    cfg = load_yaml(CONFIG)
    (tmp_path / "splits" / "wake" / "v2").mkdir(parents=True)
    built = tmp_path / "processed" / "wake" / "v1" / data.BOARD_SET
    built.mkdir(parents=True)
    (built / "manifest.yaml").write_text("cut: board\n", encoding="utf-8")
    monkeypatch.setattr(data, "board_rows", lambda *_: {data.BOARD_SET: [{"session": "s1"}]})
    monkeypatch.setattr(data, "board_built_as", lambda out, *_: out.parent.name == "v1")
    monkeypatch.setattr(data, "cut_board", lambda *_: (_ for _ in ()).throw(AssertionError("cut again")))
    paths = {"splits": tmp_path / "splits", "processed": tmp_path / "processed", "raw": tmp_path, "interim": tmp_path}
    no_side_task = cfg["train"] | {"aux": cfg["train"]["aux"] | {"weight": 0}}
    data.simulate(cfg | {"simulate": {"split": "v2", "workers": 1, "repeats": {}}, "train": no_side_task}, paths)
    linked = tmp_path / "processed" / "wake" / "v2" / data.BOARD_SET / "manifest.yaml"
    assert linked.stat().st_ino == (built / "manifest.yaml").stat().st_ino, (
        "a derived split's board cut is linked, not cut"
    )


def test_the_extracts_clips_of_the_word_join_the_train_positives(tmp_path: Path) -> None:
    folder = tmp_path / "speech" / "x"
    folder.mkdir(parents=True)
    hop, fs = grid.HOP_SAMPLES, grid.SAMPLE_RATE_HZ
    clip = np.zeros(round(0.52 * fs))
    clip[5 * hop : 20 * hop] = 0.5 * np.sin(np.arange(15 * hop) * 0.3)
    write_wav(folder / "tro_ly" / "a__0.wav", clip)
    rows = [
        ["tro_ly/a__0.wav", "trợ lí", "0.52", "public", "nhờ trợ lí", "o/d", "rev0", "a", "Trợ lí."],
        ["tro_ly/c__0.wav", "trợ lý", "0.5", "synth", "gọi trợ lý", "t/s", "rev0", "c", "Trợ lý."],
        ["mo_cua/b__0.wav", "mở cửa", "0.4", "public", "mở cửa ra", "o/d", "rev0", "b", "Mở cửa."],
    ]
    lines = [extract.INDEX_FIELDS, *rows]
    (folder / "clips.tsv").write_text("".join("\t".join(r) + "\n" for r in lines), encoding="utf-8")
    cfg = pinned()
    cfg["word"] = "trợ lý"
    cfg["split"] |= {"val_speakers": 0.5, "negative_hours": 1.0, "real_pos": "x"}
    real = data.real_positives(cfg, tmp_path)
    end = round(20 * hop / fs, 3)
    assert real == {f"speech/x/tro_ly/a__0.wav@0.000-{end:.3f}": end}
    assert data.says_word(corpus.Clip("a", None, "nhờ trợ lí nhé"), corpus.sounds("trợ lý"))
    assert not data.says_word(corpus.Clip("a", None, "hỗ trợ lực lượng"), corpus.sounds("trợ lý"))
    public = [corpus.Clip(f"speech/vlsp/a_{n}.wav", None, "một câu") for n in range(3)]
    public += [corpus.Clip("speech/vlsp/a_3.wav", None, "theo các trợ lý tổng thống")]
    seconds = dict.fromkeys((c.item for c in public), 1.0) | real
    manifests = {synth.SETS["positives"]: [], synth.SETS["negatives"]: []}
    files = data.build(cfg, public, seconds, manifests, tuple(real))
    assert [(r.item, r.spk, r.origin) for r in files["train_pos.txt"]] == [(*real, "-", "public")]
    assert not files["val_pos.txt"]
    negatives = [r.item for name in ("train_neg.txt", "val_neg.txt", "test_neg.txt") for r in files[name]]
    assert "speech/vlsp/a_3.wav" not in negatives and len(negatives) == 3


def test_each_items_clean_clip_gets_its_median_f0_once(tmp_path: Path) -> None:
    pytest.importorskip("parselmouth")
    raw, fs = tmp_path / "raw", grid.SAMPLE_RATE_HZ
    t = np.arange(fs) / fs
    voice = sum(np.sin(2 * np.pi * 150.0 * k * t) / k for k in range(1, 20))
    write_wav(raw / "speech" / "x" / "voice.wav", 0.3 * voice / np.abs(voice).max())
    write_wav(raw / "speech" / "x" / "noise.wav", 0.1 * np.random.default_rng(0).standard_normal(fs))
    build = tmp_path / "train_pos"
    build.mkdir()
    rows = [{"item": f"speech/x/{name}.wav", "origin": "public"} for name in ("voice", "noise", "voice")]
    (build / "shard_00000.items.jsonl").write_text("\n".join(json.dumps(r) for r in rows), encoding="utf-8")
    roots, spec = {"raw": raw, "interim": tmp_path}, {"time_step_s": 0.01, "f0_range_hz": [60.0, 600.0]}
    hz = json.loads(data.f0_table(build, roots, spec, 1).read_text(encoding="utf-8"))
    assert set(hz) == {"speech/x/voice.wav", "speech/x/noise.wav"} and hz["speech/x/noise.wav"] is None
    assert hz["speech/x/voice.wav"] == pytest.approx(150.0, rel=0.02)
    (build / data.F0_TABLE).write_text("{}", encoding="utf-8")
    assert data.f0_table(build, roots, spec, 1).read_text(encoding="utf-8") == "{}"


def test_the_units_table_holds_its_items_and_is_refused_for_other_items_or_dialect(tmp_path, monkeypatch) -> None:
    build = tmp_path / "train_neg"
    build.mkdir()
    rows = [{"item": "speech/x/a.wav", "origin": "public"}, {"item": "wake/synth_neg/b.wav", "origin": "synth"}]
    (build / "shard_00000.items.jsonl").write_text("\n".join(json.dumps(r) for r in rows), encoding="utf-8")
    clips = [corpus.Clip("speech/x/a.wav", text="mở cửa"), corpus.Clip("speech/x/c.wav", text="bật đèn")]
    listed = []
    monkeypatch.setattr(data.screen, "kept_clips", lambda *a: listed.append(1) or clips)
    items = data.public_items(build)
    assert items == {"speech/x/a.wav"}
    data.write_units(build, items, "north", {})
    assert data.read_units(build, items, "north") == data.sentence_units(clips, items, "north")
    assert data.read_texts(build, items, "north") == {"speech/x/a.wav": "mở cửa"}
    data.write_units(build, items, "north", {})
    assert len(listed) == 1
    with pytest.raises(ValueError, match="other items, dialect"):
        data.read_units(build, items, "south")
    with pytest.raises(ValueError, match="other items, dialect"):
        data.read_units(build, items | {"speech/x/c.wav"}, "north")
    (build / data.UNITS_TABLE).unlink()
    with pytest.raises(FileNotFoundError, match="features step"):
        data.read_units(build, items, "north")


def test_a_build_counts_as_built_only_in_the_dtype_asked(tmp_path: Path) -> None:
    split_file = tmp_path / "train_neg.txt"
    split_file.write_text("speech/x/a.wav\t-\t-\tpublic\n", encoding="utf-8")
    device_cfg = {"seed": 1}
    out = tmp_path / "train_neg"
    out.mkdir()
    body = {"config": device_cfg, "split": {"sha256": splits.sha256_of(split_file)}, "repeats": 2}
    for store, built in (({"dtype": "float16", "pcm": False}, True), ({"dtype": "float32", "pcm": False}, False)):
        (out / "manifest.yaml").write_text(yaml.safe_dump(body | store), encoding="utf-8")
        assert data.built_as(out, device_cfg, split_file, 2, "float16") is built
    assert not data.built_as(out, device_cfg, split_file, 1, "float32")


def test_a_build_counts_as_built_only_for_the_ns_engine_it_ran(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A floor's build stands in for no GTCRN build, a GTCRN build for no floor's, and each records its engine."""
    split_file = tmp_path / "train_neg.txt"
    split_file.write_text("speech/x/a.wav\t-\t-\tpublic\n", encoding="utf-8")
    device_cfg = {"seed": 1}
    out = tmp_path / "train_neg"
    out.mkdir()
    body = {"config": device_cfg, "split": {"sha256": splits.sha256_of(split_file)}, "repeats": 1}
    monkeypatch.delenv("SRPIPE_NS", raising=False)
    assert device.heard_ns() == {}
    for store, floor, gtcrn in (({}, True, False), ({"ns": "gtcrn"}, False, True), ({"ns": "ulunas"}, False, False)):
        (out / "manifest.yaml").write_text(yaml.safe_dump(body | store), encoding="utf-8")
        monkeypatch.delenv("SRPIPE_NS", raising=False)
        assert data.built_as(out, device_cfg, split_file, 1, "float32") is floor
        monkeypatch.setenv("SRPIPE_NS", "gtcrn")
        assert data.built_as(out, device_cfg, split_file, 1, "float32") is gtcrn
    assert device.heard_ns() == {"ns": "gtcrn"}


def test_a_pilot_drawing_its_train_negatives_leaves_out_the_word_and_the_kept_speakers(tmp_path: Path) -> None:
    """Fresh train negatives of split.learning: a sentence saying the word, a speaker of the kept val negatives and a
    corpus outside learning stay out; the val and test negatives come over as they are."""
    root, hop = tmp_path / "speech" / "sc", grid.HOP_SAMPLES
    tone = 0.3 * np.sin(2 * np.pi * 300.0 * np.arange(20 * hop) / grid.SAMPLE_RATE_HZ)
    for word, stem in (("on", "aa_nohash_0"), ("off", "bb_nohash_0")):
        write_wav(root / word / f"{stem}.wav", np.concatenate([tone, np.zeros(30 * hop)]))
    (root / "testing_list.txt").write_text("", encoding="utf-8")
    (root / "validation_list.txt").write_text("", encoding="utf-8")
    earlier = tmp_path / "splits" / "wake" / "v4"
    earlier.mkdir(parents=True)
    for name, spk in zip(data.NEGATIVES, ("BUD", "VIVOSSPK01", "VIVOSSPK02"), strict=True):
        (earlier / name).write_text(f"speech/x/{name}.wav\t{spk}\t-\tpublic\n", encoding="utf-8")
    pilot = {"dir": "speech/sc", "negatives_from": "v4", "hard_clips": {"train": 5, "val": 5}, "draw_train_neg": True}
    cfg = load_yaml(CONFIG)
    learning = ["speech/vivos/train/", "speech/fpt_open/"]
    split = cfg["split"] | {"speech_commands": pilot, "learning": learning, "negative_hours": 1.0}
    cfg = cfg | {"word": "on", "split": split}
    public = [
        corpus.Clip("speech/vivos/train/VIVOSSPK01_001.wav", "VIVOSSPK01", "một câu"),
        corpus.Clip("speech/vivos/train/VIVOSSPK03_001.wav", "VIVOSSPK03", "một câu"),
        corpus.Clip("speech/fpt_open/a.mp3", None, "câu khác"),
        corpus.Clip("speech/fpt_open/b.mp3", None, "hát on nhé"),
        corpus.Clip("speech/vlsp/c.wav", None, "câu ngoài"),
    ]
    heard_s = dict.fromkeys((c.item for c in public), 2.0)
    paths = {"raw": tmp_path, "splits": tmp_path / "splits"}
    files, seconds = data.speech_commands_files(cfg, paths, public, heard_s)
    drawn = [r.item for r in files["train_neg.txt"]]
    assert drawn == ["speech/vivos/train/VIVOSSPK03_001.wav", "speech/fpt_open/a.mp3"]
    assert files["val_neg.txt"] == splits.read_split(earlier / "val_neg.txt")
    assert files["test_neg.txt"] == splits.read_split(earlier / "test_neg.txt")
    assert seconds["speech/fpt_open/a.mp3"] == 2.0
    copying = split | {"speech_commands": pilot | {"draw_train_neg": False}}
    kept, _ = data.speech_commands_files(cfg | {"split": copying}, paths)
    assert kept["train_neg.txt"] == splits.read_split(earlier / "train_neg.txt")


def test_a_speech_commands_pilot_cuts_the_word_reuses_public_negatives_and_draws_hard_ones(tmp_path: Path) -> None:
    root, hop = tmp_path / "speech" / "sc", grid.HOP_SAMPLES
    tone = 0.3 * np.sin(2 * np.pi * 300.0 * np.arange(20 * hop) / grid.SAMPLE_RATE_HZ)
    said = {"yes": ["aa_nohash_0", "bb_nohash_0", "cc_nohash_0"], "no": ["aa_nohash_0", "dd_nohash_0"]}
    for word, stems in said.items():
        for stem in stems:
            write_wav(root / word / f"{stem}.wav", np.concatenate([tone, np.zeros(30 * hop)]))
    write_wav(root / "_background_noise_" / "white.wav", np.zeros(hop))
    (root / "testing_list.txt").write_text("yes/bb_nohash_0.wav\nno/dd_nohash_0.wav\n", encoding="utf-8")
    (root / "validation_list.txt").write_text("yes/cc_nohash_0.wav\n", encoding="utf-8")
    earlier = tmp_path / "splits" / "wake" / "v4"
    earlier.mkdir(parents=True)
    for name in data.NEGATIVES:
        public = f"speech/vivos/{name}.wav\tVIVOSSPK01\t-\tpublic\n"
        tts = f"wake/synth_neg/f5/{name}.wav\tvieneu_preset_02\t-\tsynth\n"
        (earlier / name).write_text(public + tts, encoding="utf-8")
    pilot = {"dir": "speech/sc", "negatives_from": "v4", "hard_clips": {"train": 5, "val": 5}}
    cfg = load_yaml(CONFIG)
    cfg = cfg | {"word": "yes", "split": cfg["split"] | {"speech_commands": pilot}}
    files, seconds = data.speech_commands_files(cfg, {"raw": tmp_path, "splits": tmp_path / "splits"})
    assert set(files) == {"train_pos.txt", "val_pos.txt", "train_hard.txt", "val_hard.txt", *data.NEGATIVES}
    assert [r.item for r in files["train_pos.txt"]] == ["speech/sc/yes/aa_nohash_0.wav@0.000-0.320"]
    assert [r.spk for r in files["val_pos.txt"]] == ["bb"] and [r.spk for r in files["val_hard.txt"]] == ["dd"]
    assert [r.spk for r in files["train_hard.txt"]] == ["aa"]
    assert files["train_neg.txt"] == splits.read_split(earlier / "train_neg.txt")[:1]
    assert seconds["speech/sc/yes/aa_nohash_0.wav@0.000-0.320"] == 0.32


def test_hard_negatives_drawn_after_val_add_to_train_and_keep_every_earlier_draw(tmp_path: Path) -> None:
    root, hop = tmp_path / "speech" / "sc", grid.HOP_SAMPLES
    tone = 0.3 * np.sin(2 * np.pi * 300.0 * np.arange(20 * hop) / grid.SAMPLE_RATE_HZ)
    said = {"on": ["aa_nohash_0"], "no": ["aa_nohash_0", "dd_nohash_0"], "up": ["ee_nohash_0", "ff_nohash_0"]}
    for word, stems in said.items():
        for stem in stems:
            write_wav(root / word / f"{stem}.wav", np.concatenate([tone, np.zeros(30 * hop)]))
    (root / "testing_list.txt").write_text("no/dd_nohash_0.wav\nup/ff_nohash_0.wav\n", encoding="utf-8")
    (root / "validation_list.txt").write_text("", encoding="utf-8")
    earlier = tmp_path / "splits" / "wake" / "v4"
    earlier.mkdir(parents=True)
    for name in data.NEGATIVES:
        (earlier / name).write_text(f"speech/vivos/{name}.wav\tVIVOSSPK01\t-\tpublic\n", encoding="utf-8")
    cfg = load_yaml(CONFIG)
    paths = {"raw": tmp_path, "splits": tmp_path / "splits"}

    def cut(**more: int) -> dict:
        pilot = {"dir": "speech/sc", "negatives_from": "v4", "hard_clips": {"train": 1, "val": 1, **more}}
        return data.speech_commands_files(
            cfg | {"word": "on", "split": cfg["split"] | {"speech_commands": pilot}}, paths
        )[0]

    base, more = cut(), cut(train_after=5)
    assert more["val_hard.txt"] == base["val_hard.txt"] and len(base["train_hard.txt"]) == 1
    assert {r.item for r in base["train_hard.txt"]} < {r.item for r in more["train_hard.txt"]}
    assert len(more["train_hard.txt"]) == 2


def board_manifest(folder: Path, rows: list[tuple[str, str, int, str]]) -> dict:
    """A board manifest b.csv of (session, kind, pcm_shift, prompt) rows on board_b, and eval.board pointing at it."""
    lines = ["session,board,pcm_shift,kind,prompt,sha256"] + [f"{s},board_b,{p},{k},{t},{s}00" for s, k, p, t in rows]
    (folder / "b.csv").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return {"manifest": "b.csv", "pcm_shift": 13}


def test_board_rows_sort_the_products_sessions_by_whether_they_say_the_word(tmp_path: Path) -> None:
    cfg = load_yaml(CONFIG) | {"word": "vừng ơi"}
    rows = [("s1", "wake", 13, "Vừng ơi!"), ("s2", "wake", 13, "vừng ơi giọng nhỏ"), ("s3", "wake", 13, "trợ lý")]
    rows += [("s4", "wake", 16, "vừng ơi"), ("s5", "neg", 13, "mừng ơi | vừng"), ("s6", "cmd", 13, "dừng lại")]
    board, paths = board_manifest(tmp_path, rows), {"manifests": tmp_path}
    cfg["eval"] = cfg["eval"] | {"board": board | {"train": ["s6", "s5", "s3", "s2", "s1"]}}
    sorted_rows = {name: [r["session"] for r in rows] for name, rows in data.board_rows(cfg, paths).items()}
    assert sorted_rows == {data.BOARD_SET: ["s1", "s2"], data.BOARD_HARD_SET: ["s3", "s5", "s6"]}
    for wrong, refusal in (("s4", "pcm_shift"), ("s9", "b.csv")):
        cfg["eval"]["board"]["train"] = [wrong]
        with pytest.raises(ValueError, match=refusal):
            data.board_rows(cfg, paths)
    cfg["eval"]["board"]["train"] = []
    assert data.board_rows(cfg, paths) == {}


def test_a_board_word_ends_at_its_hangover_and_other_runs_are_left_out_or_masked() -> None:
    vad = np.zeros(440, dtype=bool)
    x = np.full((440, 4), -9.0, np.float32)
    runs = ((20, 59, 0.0), (100, 124, 0.5), (160, 185, -6.0), (220, 330, 0.2), (370, 380, 0.0), (420, 439, 0.1))
    for first, last, loud in runs:
        vad[first : last + 1], x[first : last + 1] = True, loud
    words = data.run_items("s", vad, x, 1000, (16, 100), 3.0)
    assert [(i["item"], i["speech_frames"], bool(i.get("ignore"))) for i in words] == [
        ("board/s#0", [20, 45], False),
        ("board/s#1", [100, 110], False),
        ("board/s#3", [220, 331], True),
        ("board/s#4", [420, 440], True),
    ]
    assert {i["frame_offset"] for i in words} == {1000} and {i["n_frames"] for i in words} == {440}
    unsorted = data.run_items("s", vad, x, 0, (16, 100), None)
    assert [i["item"] for i in unsorted] == ["board/s#0", "board/s#1", "board/s#2"]
    assert data.HANGOVER_HOPS == 15


@pytest.mark.parametrize(
    ("around", "words", "masked"),
    [
        ((2, 3), [38, 39, 40, 41, 42], range(70, 100)),
        ((2, data.HANGOVER_HOPS + 4), list(range(38, 59)), range(70, 104)),
    ],
)
def test_a_masked_run_is_labelled_ignored_with_the_label_a_word_in_it_would_reach_and_a_word_round_its_end(
    tmp_path: Path, around: tuple[int, int], words: list[int], masked: range
) -> None:
    folder = tmp_path / "board"
    folder.mkdir()
    np.save(folder / "shard_00000.features.npy", np.zeros((120, 4), np.float16))
    items = [
        {"item": "board/s#0", "origin": "board", "frame_offset": 0, "n_frames": 120, "speech_frames": [20, 40]},
        {
            "item": "board/s#1",
            "origin": "board",
            "frame_offset": 0,
            "n_frames": 120,
            "speech_frames": [70, 100],
            "ignore": True,
        },
    ]
    (folder / "shard_00000.items.jsonl").write_text("".join(json.dumps(i) + "\n" for i in items), encoding="utf-8")
    listed = {"shard_00000.features.npy": "-", "shard_00000.items.jsonl": "-"}
    (folder / "manifest.yaml").write_text(yaml.safe_dump({"sha256": listed}), encoding="utf-8")
    (shard,) = data.load_set(folder, True, around, "float16")
    assert np.flatnonzero(shard.labels == 1).tolist() == words
    assert np.flatnonzero(shard.labels == data.IGNORED).tolist() == list(masked)
    (negative,) = data.load_set(folder, False, around, "float16")
    assert not negative.labels.any()


def test_the_board_cut_labels_each_utterance_at_its_word_end_and_records_its_sessions(tmp_path, monkeypatch) -> None:
    cfg = load_yaml(CONFIG) | {"word": "vừng ơi"}
    board = board_manifest(tmp_path, [("s1", "wake", 13, "vừng ơi"), ("s2", "wake", 13, "vừng ơi")])
    cfg["eval"] = cfg["eval"] | {"board": board | {"train": ["s1", "s2"]}}
    paths = {"manifests": tmp_path, "raw": tmp_path / "raw"}

    def chain(session: Path, chain_cfg, mel) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        hops = 120 if session.name == "s1" else 90
        figures = np.zeros((hops, 3), np.int8)
        figures[20:55, 0] = 1
        return np.zeros(hops * grid.HOP_SAMPLES, np.int16), figures, np.full((hops, 4), -8.0, np.float32)

    monkeypatch.setattr(data, "session_chain", chain)
    out = tmp_path / data.BOARD_SET
    rows = data.board_rows(cfg, paths)[data.BOARD_SET]
    assert data.cut_board(cfg, paths, out, rows, True).endswith("2 of 2 runs of 2 sessions kept, 0 masked, 0 left out")
    (shard,) = data.load_set(out, True, (2, 3), "float16")
    assert [(i["item"], i["origin"]) for i in shard.items] == [("board/s1#0", "board"), ("board/s2#0", "board")]
    assert np.flatnonzero(shard.labels).tolist() == [38, 39, 40, 41, 42, 158, 159, 160, 161, 162]
    device_cfg, dtype, board = load_device(cfg["features"]), cfg["simulate"]["train_dtype"], cfg["split"]["board"]
    assert data.board_built_as(out, device_cfg, rows, board, dtype)
    assert not data.board_built_as(out, device_cfg, rows[:1], board, dtype)
    assert not data.board_built_as(out, device_cfg, rows, board | {"max_s": 1.0}, dtype)
    assert not data.board_built_as(out, device_cfg, [rows[0], rows[1] | {"sha256": "other"}], board, dtype)
    assert not data.board_built_as(out, device_cfg, rows, board, "float32")


def web_clip(raw: Path, name: str, speech_s: float, silence_s: float, seed: int) -> str:
    """A WAV of noise bursts like speech, then silence, under raw/app/w_v1/; its item."""
    rng = np.random.default_rng(seed)
    x = np.concatenate(
        [
            0.3 * rng.standard_normal(round(speech_s * grid.SAMPLE_RATE_HZ)),
            np.zeros(round(silence_s * grid.SAMPLE_RATE_HZ)),
        ]
    )
    write_wav(raw / "app" / "w_v1" / name, x)
    return f"app/w_v1/{name}"


def test_web_dataset_clips_take_their_role_and_phrase_kind_and_only_the_products_log_mel(tmp_path: Path) -> None:
    cfg = load_yaml(CONFIG)
    cfg["split"]["app"] = ["w_v1"]
    raw = tmp_path / "raw"
    lines = []
    word = cfg["word"]
    for name, speaker, role, kind, wake, room, text, speech_s in [
        ("spk_a/pos.wav", "spk_a", "TRAIN", "WAKE", word, "sr-a", word, 0.6),
        ("spk_a/near.wav", "spk_a", "TRAIN", "WAKE_NEAR", word, "sr-a", "mừng ơi", 0.6),
        ("spk_a/old_near.wav", "spk_a", "TRAIN", "WAKE_NEAR", "", "sr-a", "vừng à", 0.6),
        ("spk_a/other_near.wav", "spk_a", "TRAIN", "WAKE_NEAR", "trợ lý", "sr-a", "trợ lời", 0.6),
        ("spk_a/other_wake.wav", "spk_a", "TRAIN", "WAKE", "trợ lý", "sr-a", "trợ lý", 0.6),
        ("spk_b/pos.wav", "spk_b", "TEST", "WAKE", word, "sr-b", word, 0.6),
        ("spk_b/cmd.wav", "spk_b", "TEST", "COMMAND", "", "sr-b", "bật đèn", 0.6),
        ("spk_b/mixed.wav", "spk_b", "TEST", "WAKE_NEAR", word, "sr-b", f"{word} nhé", 0.6),
    ]:
        item = web_clip(raw, name, speech_s, 0.8, len(lines))
        lines.append(
            f"{item}\t{speaker}\t{role}\tBOARD\tPHRASE\t{kind}\t{wake}\t{room}\t{speech_s + 0.8:.3f}\t{text}\t[]\n"
        )
    header = "item\tspeaker\trole\tsource\ttext_source\tkind\twake\troom\tseconds\ttext\twords\n"
    (raw / "app" / "w_v1.tsv").write_text(header + "".join(lines), encoding="utf-8")

    files, seconds = data.app_files(cfg, raw)
    assert sorted(files) == [
        "test_app_neg.txt",
        "test_app_pos.txt",
        "train_app_hard.txt",
        "train_app_neg.txt",
        "train_app_pos.txt",
    ], "the word is a positive, its look-alike hard, any other phrase a negative, the word among others left out"
    (pos,) = files["train_app_pos.txt"]
    assert pos.item.startswith("app/w_v1/spk_a/pos.wav@0.000-") and seconds[pos.item] < 0.7, "cut at its speech's end"
    assert [pos.spk, pos.room, pos.origin] == ["spk_a", "sr-a", "board"]
    assert [r.item for r in files["train_app_hard.txt"]] == [
        "app/w_v1/spk_a/near.wav",
        "app/w_v1/spk_a/old_near.wav",
    ], "a look-alike of this word, and one of a manifest without its wake word, are hard"
    assert [r.item for r in files["train_app_neg.txt"]] == [
        "app/w_v1/spk_a/other_near.wav",
        "app/w_v1/spk_a/other_wake.wav",
    ], "another word and its look-alikes are plain negatives"
    splits.write_version(tmp_path / "split", files, "# notes")
    assert splits.check_version(tmp_path / "split") == [], "the test board feeds no learning"

    out = tmp_path / "built" / "test_app_pos"
    data.cut_app(cfg, {"raw": raw}, tmp_path / "split" / "test_app_pos.txt", out, "float32")
    (shard,) = data.load_set(out, True, data.label_hops(cfg["train"]["label_s"]), "float32")
    (built,) = shard.items
    assert built["n_frames"] == len(shard.features) and built["speech_frames"][1] == built["n_frames"]
    assert shard.labels[-1] == 1 and shard.labels[0] == 0, "labelled at the end of the word"
    assert data.app_built_as(out, load_device(cfg["features"]), tmp_path / "split" / "test_app_pos.txt", "float32")
    assert not data.app_built_as(out, load_device(cfg["features"]), tmp_path / "split" / "test_app_pos.txt", "float16")


def web_tsv(raw: Path, folder: str, rows: list[tuple[str, str, str, str, str, str]]) -> None:
    """raw/app/<folder>.tsv as the worker writes it, a short WAV under raw/app/<folder>/ for each (file, speaker, role,
    kind, wake, text)."""
    header = "item\tspeaker\trole\tsource\ttext_source\tkind\twake\troom\tseconds\ttext\twords\n"
    lines = []
    for at, (name, speaker, role, kind, wake, text) in enumerate(rows):
        write_wav(raw / "app" / folder / name, 0.3 * np.random.default_rng(at).standard_normal(grid.SAMPLE_RATE_HZ))
        lines.append(
            f"app/{folder}/{name}\t{speaker}\t{role}\tBOARD\tPHRASE\t{kind}\t{wake}\tsr-a\t1.000\t{text}\t[]\n"
        )
    (raw / "app" / f"{folder}.tsv").write_text(header + "".join(lines), encoding="utf-8")


def test_a_derived_split_keeps_its_base_byte_for_byte_adds_the_flagged_datasets_and_one_role_a_speaker(
    tmp_path: Path,
) -> None:
    cfg = load_yaml(CONFIG)
    cfg["train"]["split"] = "base"
    paths = {"splits": tmp_path / "splits", "raw": tmp_path / "raw"}
    base = paths["splits"] / "wake" / "base"
    splits.write_version(base, {"train_neg.txt": [splits.Row("speech/vivos/a.wav", "VIVOS1", "-", "public")]}, "# base")
    word = cfg["word"]
    web_tsv(paths["raw"], "a_v1", [("spk_1/n.wav", "spk_1", "TRAIN", "WAKE_NEAR", word, "mừng ơi")])
    web_tsv(paths["raw"], "b_v1", [("spk_1/m.wav", "spk_1", "TEST", "COMMAND", "", "bật đèn")])
    apps = [("a_v1", "1" * 64), ("b_v1", "2" * 64)]
    name = splits.derived_name("base", apps)
    assert name.startswith("base+") and name == splits.derived_name("base", list(reversed(apps))), (
        "named in folder order"
    )

    out = data.join(cfg, paths, apps, name)
    assert (out / "train_neg.txt").read_bytes() == (base / "train_neg.txt").read_bytes(), "base files keep their bytes"
    assert sorted(f.name for f in out.glob("*_app_*.txt")) == ["test_app_hard.txt", "test_app_neg.txt"], (
        "spk_1 is train in a_v1 and test in b_v1: they go to test, never to learning"
    )
    notes = (out / "SPLIT.md").read_text(encoding="utf-8")
    assert "1" * 64 in notes and "2" * 64 in notes and "1 người nói dời" in notes
    assert splits.check_version(out) == []
    with pytest.raises(ValueError, match="give"):
        data.join(cfg, paths, apps[:1], name)
