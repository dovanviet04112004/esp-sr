"""Command split: an unseen command leaves learning but stays in test, speakers keep one role, a corpus without
speaker ids trains whole, and train is one file per corpus; features simulated otherwise than the config asks are
named before any training reads them, a board session saying an unseen command is refused, and a board cut's units
leave out the runs its config names noise."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest
import yaml

from srpipe.core import config, corpus, splits
from srpipe.core.config import load_device, load_yaml
from srpipe.scenes import device
from srpipe.tasks import command
from srpipe.tasks.command.ctc import data

COMMANDS = {"commands": [{"id": "bat_den", "text": "bật đèn"}, {"id": "chup_anh", "text": "chụp ảnh"}]}


def spec(**corpora: dict) -> dict:
    return {"seed": 3, "corpora": corpora}


def test_an_unseen_command_leaves_learning_and_stays_in_test() -> None:
    clips = [
        corpus.Clip(f"speech/cv/{s}_{n}.mp3", s, "anh chụp ảnh đi") for s in ("a", "b", "c", "d") for n in range(2)
    ]
    clips += [corpus.Clip(f"speech/bud500/data/x.parquet#{n}", None, "bật đèn lên") for n in range(3)]
    clips += [corpus.Clip("speech/bud500/data/x.parquet#3", None, "Chụp Ảnh!")]
    layout = spec(**{"speech/cv/": {"test": 0.5}, "speech/bud500/": {}})
    files, dropped = data.build(layout, clips, data.unseen_phrases(["chup_anh"], COMMANDS))
    assert sorted(files) == ["test.txt", "train_bud500.txt"]
    assert [r.item for r in files["train_bud500.txt"]] == [f"speech/bud500/data/x.parquet#{n}" for n in range(3)]
    assert len(files["test.txt"]) == 4
    assert len({r.spk for r in files["test.txt"]}) == 2
    assert dropped == {"chụp ảnh": 5}


def test_shares_need_speakers_and_unseen_commands_must_exist() -> None:
    clips = [corpus.Clip("speech/bud500/data/x.parquet#0", None, "bật đèn")]
    with pytest.raises(ValueError, match="need a speaker"):
        data.build(spec(**{"speech/bud500/": {"val": 0.1}}), clips, {})
    with pytest.raises(ValueError, match="not in"):
        data.unseen_phrases(["chup_hinh"], COMMANDS)


def test_an_hours_cap_draws_a_corpus_down_and_leaves_the_others_whole() -> None:
    rows = {
        "train_bud500.txt": [
            splits.Row(f"speech/bud500/{k}.wav", splits.ABSENT, splits.ABSENT, "public") for k in range(10)
        ],
        "train_vivos.txt": [splits.Row("speech/vivos/train/a.wav", "S1", splits.ABSENT, "public")],
    }
    seconds = {r.item: 1800.0 for rs in rows.values() for r in rs}
    spec = {"seed": 1, "hours": {"speech/bud500/": 2.0}}
    capped = data.capped(rows, seconds, spec)
    kept = capped["train_bud500.txt"]
    assert len(kept) == 4 and kept == sorted(kept, key=lambda r: int(r.item.split("/")[-1].split(".")[0]))
    assert capped["train_vivos.txt"] == rows["train_vivos.txt"] and data.capped(rows, seconds, spec) == capped


def built(
    paths: dict,
    name: str,
    config: dict,
    speeds: list[float] | None = None,
    dtype: str = "float32",
    cut: str = "pads",
    marks: dict | None = None,
) -> None:
    """A finished build of split file name under paths, as device.build's manifest records it; marks in place of
    the cut's own, as a build of another vad or listen.yaml recorded them."""
    split = paths["splits"] / "command" / "v9" / f"{name}.txt"
    split.parent.mkdir(parents=True, exist_ok=True)
    split.write_text(f"speech/x/{name}.wav\tA\t-\tpublic\n", encoding="utf-8")
    out = paths["processed"] / "command" / "v9" / name
    out.mkdir(parents=True)
    body = {"config": config, "split": {"file": split.name, "sha256": splits.sha256_of(split)}}
    body |= ({"speeds": speeds} if speeds else {}) | ({"dtype": dtype} if dtype != "float32" else {})
    body |= device.cut_marks(cut) if marks is None else marks
    (out / "manifest.yaml").write_text(yaml.safe_dump(body), encoding="utf-8")


def test_features_simulated_otherwise_than_the_config_asks_are_named(tmp_path: Path) -> None:
    simulated = {"speeds": [0.9, 1.0, 1.1], "train_dtype": "float16"}
    cfg = {"features": "scenes/device.yaml", "split": {"version": "v9"}, "simulate": simulated}
    device_cfg = load_device(cfg["features"])
    paths = {"splits": tmp_path / "splits", "processed": tmp_path / "processed"}
    built(paths, "train_x", device_cfg, [0.9, 1.0, 1.1], "float16")
    built(paths, "val", device_cfg)
    assert data.unbuilt(cfg, paths) == []
    older = {k: v for k, v in device_cfg.items() if k != "microphone"} | {"microphone": {"pcm_shift": 13}}
    built(paths, "test", older)
    built(paths, "train_w", device_cfg, [0.9, 1.0, 1.1])
    built(paths, "train_y", device_cfg, dtype="float16")
    (paths["splits"] / "command" / "v9" / "train_z.txt").write_text("", encoding="utf-8")
    stale = [p.name for p in data.unbuilt(cfg, paths)]
    assert stale == ["test", "train_w", "train_y", "train_z"]
    assert data.options_of(cfg, paths["splits"] / "val.txt") == {"speeds": (), "dtype": "float32", "cut": "pads"}


def test_every_file_is_cut_as_simulate_cut_asks_and_another_cut_is_stale(tmp_path: Path) -> None:
    cfg = {"features": "scenes/device.yaml", "split": {"version": "v9"}, "simulate": {"cut": "listen"}}
    device_cfg = load_device(cfg["features"])
    paths = {"splits": tmp_path / "splits", "processed": tmp_path / "processed"}
    built(paths, "train_x", device_cfg, cut="listen")
    built(paths, "train_y", device_cfg, cut="listen", marks={"cut": "listen"})
    built(paths, "train_z", device_cfg, cut="listen", marks=device.cut_marks("listen") | {"listen_hash": "0x0"})
    built(paths, "val", device_cfg, cut="listen")
    built(paths, "test", device_cfg)
    assert [p.name for p in data.unbuilt(cfg, paths)] == ["test", "train_y", "train_z"]
    for name in ("train_x.txt", "val.txt"):
        assert data.options_of(cfg, paths["splits"] / name)["cut"] == "listen"


def test_the_board_sessions_a_split_cut_into_train_come_back_from_its_split_md(tmp_path: Path) -> None:
    spec = {"version": "v9", "seed": 1, "corpora": {}, "hours": {}, "board": {"min_s": 0.8, "max_s": 2.4, "repeat": 75}}
    sessions = ["20261004_home_001", "20261004_home_002"]
    (tmp_path / "SPLIT.md").write_text(data.notes(spec, {}, {}, {}, sessions), encoding="utf-8")
    assert data.split_board_sessions(tmp_path) == sessions
    (tmp_path / "SPLIT.md").write_text(data.notes(spec | {"board": None}, {}, {}, {}, []), encoding="utf-8")
    assert data.split_board_sessions(tmp_path) == []
    committed = Path(__file__).resolve().parents[1] / "data" / "splits" / "command"
    assert len(data.split_board_sessions(committed / "v8")) == 10
    assert data.split_board_sessions(committed / "v3") == []


def test_board_units_leave_out_the_runs_named_noise_and_refuse_a_name_no_utterance_holds(tmp_path: Path) -> None:
    rows = [{"item": f"{data.BOARD}/s1#{k}", "text": "bật đèn"} for k in (0, 2, 3)]
    (tmp_path / "shard_00000.items.jsonl").write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
    (tmp_path / "manifest.yaml").write_text(yaml.safe_dump({"said": {"s1": 4}}), encoding="utf-8")
    every = data.board_units(tmp_path, "north", [])
    kept = data.board_units(tmp_path, "north", ["s1#2"])
    assert sorted(every) == [f"{data.BOARD}/s1#{k}" for k in (0, 2, 3)]
    assert (
        sorted(kept) == [f"{data.BOARD}/s1#0", f"{data.BOARD}/s1#3"]
        and kept[f"{data.BOARD}/s1#0"] == every[f"{data.BOARD}/s1#0"]
    )
    assert data.board_units(tmp_path, "north", ["s1#1"]) == every
    with pytest.raises(ValueError, match="s1#4"):
        data.board_units(tmp_path, "north", ["s1#4"])


def test_a_board_cut_of_another_listen_yaml_or_chain_run_is_stale(tmp_path: Path) -> None:
    device_cfg = load_device("scenes/device.yaml")
    rows, board = [{"session": "s1"}], {"min_s": 0.8, "max_s": 2.4, "repeat": 75}
    body = {"config": device_cfg, "sessions": ["s1"], "board": data.board_cut(board), "chain": data.BOARD_CHAIN}
    for listen_hash, fresh in ((device.cut_marks("listen")["listen_hash"], True), ("0x0", False), (None, False)):
        written = body | ({"listen_hash": listen_hash} if listen_hash else {})
        (tmp_path / "manifest.yaml").write_text(yaml.safe_dump(written), encoding="utf-8")
        assert data.board_built_as(tmp_path, device_cfg, rows, board) is fresh
    per_session = body | {"listen_hash": device.cut_marks("listen")["listen_hash"], "chain": None}
    (tmp_path / "manifest.yaml").write_text(yaml.safe_dump(per_session), encoding="utf-8")
    assert not data.board_built_as(tmp_path, device_cfg, rows, board)


def test_a_build_heard_on_an_int8_pitch_row_counts_only_for_its_own_chip(tmp_path: Path, monkeypatch) -> None:
    device_cfg = load_device("scenes/device.yaml")
    assert device_cfg["pitch"].get("int8")
    split_file = tmp_path / "test.txt"
    split_file.write_text("item\n", encoding="utf-8")
    options = data.options_of({"simulate": {"cut": "listen"}}, split_file)
    s3 = {"config": device_cfg, "split": {"sha256": splits.sha256_of(split_file)}, **device.cut_marks("listen")}
    rows, board = [{"session": "s1"}], {"min_s": 0.8, "max_s": 2.4, "repeat": 75}
    s3_board = {"config": device_cfg, "sessions": ["s1"], "board": data.board_cut(board), "chain": data.BOARD_CHAIN}
    s3_board |= {"listen_hash": device.cut_marks("listen")["listen_hash"]}
    for chip, built_for in ((None, None), ("esp32s31", None), ("esp32s31", "esp32s31"), (None, "esp32s31")):
        if chip:
            monkeypatch.setenv(config.CHIP_ENV, chip)
        else:
            monkeypatch.delenv(config.CHIP_ENV, raising=False)
        mark = {"chip": built_for} if built_for else {}
        (tmp_path / "manifest.yaml").write_text(yaml.safe_dump(s3 | mark), encoding="utf-8")
        assert data.built_as(tmp_path, device_cfg, split_file, options) is (chip == built_for)
        (tmp_path / "manifest.yaml").write_text(yaml.safe_dump(s3_board | mark), encoding="utf-8")
        assert data.board_built_as(tmp_path, device_cfg, rows, board) is (chip == built_for)


def test_a_board_session_given_to_train_that_says_an_unseen_command_is_refused(tmp_path: Path, monkeypatch) -> None:
    board = {"manifest": "b.csv", "pcm_shift": 13, "train": ["s1", "s2"]}
    monkeypatch.setattr(data, "load_yaml", lambda _path: {"unseen": ["chup_anh"], "eval": {"board": board}})
    for prompt, refused in (("mở quạt", False), ("Chụp ảnh!", True)):
        (tmp_path / "b.csv").write_text(f"session,pcm_shift,prompt\ns1,13,bật đèn\ns2,13,{prompt}\n", encoding="utf-8")
        if refused:
            with pytest.raises(ValueError, match="s2"):
                data.board_rows({"manifests": tmp_path})
        else:
            assert [r["session"] for r in data.board_rows({"manifests": tmp_path})] == ["s1", "s2"]


def test_val_commands_hold_real_clips_heard_saying_just_a_learned_command_at_most_per_command(tmp_path: Path) -> None:
    folder = tmp_path / "speech" / "ext"
    folder.mkdir(parents=True)
    rows = [
        ("bat_den/a.wav", "bật đèn", "bật đèn.", "public"),
        ("bat_den/b.wav", "bật đèn", "bật đèn lên", "public"),
        ("bat_den/c.wav", "bật đèn", "Bật đèn!", "public"),
        ("bat_den/d.wav", "bật đèn", "bật đèn", "public"),
        ("bat_den/s.wav", "bật đèn", "bật đèn", "synth"),
        ("chup_anh/e.wav", "chụp ảnh", "chụp ảnh", "public"),
    ]
    head = "file\tphrase\tseconds\torigin\ttext\tsource\trevision\tkey\theard\n"
    body = "".join(f"{f}\t{p}\t0.8\t{o}\t-\t-\t-\t-\t{h}\n" for f, p, h, o in rows)
    (folder / "clips.tsv").write_text(head + body, encoding="utf-8")
    learned = [{"id": "bat_den", "text": "bật đèn"}, {"id": "tat_den", "text": "tắt đèn"}]
    got = data.command_rows({"extract": "ext", "per_command": 2, "seed": 3}, tmp_path, learned)
    assert len(got) == 2 and len({r.item for r in got}) == 2
    assert {r.item for r in got} <= {f"speech/ext/bat_den/{n}.wav" for n in "acd"}
    assert all(r.spk == splits.ABSENT and r.origin == "public" for r in got)
    assert got == data.command_rows({"extract": "ext", "per_command": 2, "seed": 3}, tmp_path, learned)
    every = data.command_rows({"extract": "ext", "per_command": 10, "seed": 3}, tmp_path, learned)
    assert {r.item for r in every} == {f"speech/ext/bat_den/{n}.wav" for n in "acd"}


def test_the_source_sentence_of_a_val_commands_clip_leaves_train_and_only_train(tmp_path: Path) -> None:
    folder = tmp_path / "speech" / "ext"
    folder.mkdir(parents=True)
    head = "file\tphrase\tseconds\torigin\ttext\tsource\trevision\tkey\theard\n"
    row = "bat_den/a.wav\tbật đèn\t0.8\tpublic\tAnh bật đèn lên nhé.\tdoof-ferb/LSVSC\t-\t-\tbật đèn\n"
    (folder / "clips.tsv").write_text(head + row, encoding="utf-8")
    tuned = [splits.Row("speech/ext/bat_den/a.wav", splits.ABSENT, splits.ABSENT, "public")]
    held = data.source_words({"extract": "ext"}, tmp_path, tuned)
    assert held == {("anh", "bật", "đèn", "lên", "nhé")}
    rows = {k: splits.Row(f"speech/lsvsc/x.parquet#{k}", splits.ABSENT, splits.ABSENT, "public") for k in range(3)}
    files = {"test.txt": [rows[2]], "train_lsvsc.txt": [rows[0], rows[1]], "val_commands.txt": tuned}
    said = {rows[0].item: "anh bật đèn lên nhé", rows[1].item: "anh bật đèn", rows[2].item: "Anh bật đèn lên nhé!"}
    kept, left = data.without_sources(files, said, held)
    assert kept == files | {"train_lsvsc.txt": [rows[1]]} and left == 1


def test_the_board_cut_keeps_windows_holding_one_utterance_alone_named_by_it(tmp_path: Path, monkeypatch) -> None:
    pytest.importorskip("torch")
    from srpipe.tasks.command import eval as gate

    row = {"session": "s1", "board": "b", "prompt": "bật đèn"}
    on, alone = np.zeros(1100, dtype=bool), np.zeros(1100, dtype=bool)
    for first, stop in ((60, 130), (200, 260), (320, 400), (460, 520), (560, 620), (700, 760), (880, 950)):
        on[first:stop] = True
    for first, stop in ((62, 128), (322, 350), (380, 398), (462, 618), (705, 755), (860, 1020)):
        alone[first:stop] = True
    features, pitch = np.zeros((1100, 80), np.float32), np.zeros((1100, 3), np.float32)
    monkeypatch.setattr(data, "board_rows", lambda _paths: [row])
    monkeypatch.setattr(gate, "heard_rows", lambda *_: iter([(row, None, on, features, pitch)]))
    monkeypatch.setattr(gate, "said_alone", lambda *_: device.utterances(alone))
    cfg = {
        "features": "scenes/device.yaml",
        "split": {"board": {"min_s": 0.8, "max_s": 2.4, "repeat": 1}},
        "simulate": {"train_dtype": "float32"},
    }
    said = data.cut_board(cfg, {"raw": tmp_path}, tmp_path / "board")
    items = [json.loads(line) for line in (tmp_path / "board" / "shard_00000.items.jsonl").read_text().splitlines()]
    assert [i["item"] for i in items] == [f"{data.BOARD}/s1#0", f"{data.BOARD}/s1#4"]
    assert all(i["text"] == "bật đèn" for i in items) and "1 outside 0.8-2.4 s, 4 not one utterance alone" in said
    assert yaml.safe_load((tmp_path / "board" / "manifest.yaml").read_text())["said"] == {"s1": 6}


def web_tsv(raw: Path, folder: str, rows: list[tuple[str, str, str, str, str, str]]) -> None:
    """raw/app/<folder>.tsv as the worker writes it, one row each (file, speaker, role, room, text_source, text)."""
    header = "item\tspeaker\trole\tsource\ttext_source\tkind\twake\troom\tseconds\ttext\twords\n"
    lines = "".join(
        f"app/{folder}/{name}\t{speaker}\t{role}\tBOARD\t{source}\tCOMMAND\t\t{room}\t1.000\t{text}\t[]\n"
        for name, speaker, role, room, source, text in rows
    )
    (raw / "app").mkdir(parents=True, exist_ok=True)
    (raw / "app" / f"{folder}.tsv").write_text(header + lines, encoding="utf-8")


def test_a_derived_split_keeps_its_version_and_adds_web_clips_by_role_under_the_rules_of_learning(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    branch = load_yaml(command.CONFIG) | {"unseen": ["chup_anh"]}
    monkeypatch.setattr(data, "load_yaml", lambda path: branch if path == command.CONFIG else load_yaml(path))
    paths = {"splits": tmp_path / "splits", "raw": tmp_path / "raw"}
    base = paths["splits"] / "command" / "v9"
    files = {
        name: [splits.Row(f"speech/x/{name}.wav", f"P{name}", "-", "public")] for name in ("train_x", "val", "test")
    }
    splits.write_version(base, {f"{name}.txt": rows for name, rows in files.items()}, "# v9")
    web_tsv(
        paths["raw"],
        "a_v1",
        [
            ("spk_1/a.wav", "spk_1", "TRAIN", "sr-a", "PHRASE", "bật đèn"),
            ("spk_2/b.wav", "spk_2", "TRAIN", "sr-a", "ASR", "mở cửa"),
            ("spk_3/c.wav", "spk_3", "VAL", "sr-a", "PHRASE", "chụp ảnh"),
            ("spk_3/d.wav", "spk_3", "VAL", "sr-a", "PHRASE", "tắt đèn"),
        ],
    )
    web_tsv(
        paths["raw"],
        "b_v1",
        [
            ("spk_4/e.wav", "spk_4", "TEST", "sr-b", "ASR", "tăng tốc độ"),
            ("spk_4/f.wav", "spk_4", "TEST", "sr-b", "PHRASE", "chụp ảnh"),
            ("spk_1/g.wav", "spk_1", "TEST", "sr-b", "PHRASE", "giảm tốc độ"),
        ],
    )
    apps = [("a_v1", "1" * 64), ("b_v1", "2" * 64)]
    name = splits.derived_name("v9", apps)

    out = data.join({}, paths, apps, name)
    for file in ("train_x.txt", "val.txt", "test.txt"):
        assert (out / file).read_bytes() == (base / file).read_bytes(), "the version's files keep their bytes"
    held = {file.name: [r.item.split("/", 2)[2] for r in splits.read_split(file)] for file in out.glob("*_app.txt")}
    assert held == {
        "train_app.txt": ["spk_2/b.wav"],
        "val_app.txt": ["spk_3/d.wav"],
        "test_app.txt": ["spk_1/a.wav", "spk_4/f.wav", "spk_1/g.wav"],
    }, "spk_1 tests in b_v1 so all their clips do; unedited ASR words only train; an unseen command leaves val"
    notes = (out / "SPLIT.md").read_text(encoding="utf-8")
    assert "1 người nói dời" in notes and "bỏ 1 mẩu chữ ASR" in notes and "1 mẩu nói lệnh chưa học" in notes
    assert "2" * 64 in notes and "| `test_app.txt` | 3 |" in notes
    assert splits.check_version(out) == []
    with pytest.raises(ValueError, match="give"):
        data.join({}, paths, apps[:1], name)
    with pytest.raises(FileNotFoundError, match="no split files"):
        data.join({}, paths, apps, splits.derived_name("v8", apps))


def test_web_clips_take_the_products_log_mel_and_pitch_and_a_derived_split_links_its_versions_builds(
    tmp_path: Path, monkeypatch
) -> None:
    from srpipe.core.audio_io import write_wav
    from srpipe.core.config import device_of, load_yaml
    from srpipe.generated import grid
    from srpipe.tasks.command import ctc

    cfg = load_yaml(ctc.CONFIG)
    cfg["split"] = {"version": "v9+abc123"}
    device_cfg = device_of(cfg)
    paths = {k: tmp_path / k for k in ("splits", "processed", "raw", "interim")}
    tone = 0.3 * np.sin(2 * np.pi * 180 * np.arange(grid.SAMPLE_RATE_HZ) / grid.SAMPLE_RATE_HZ)
    clip = np.concatenate([np.zeros(grid.SAMPLE_RATE_HZ // 2), tone, np.zeros(grid.SAMPLE_RATE_HZ // 4)])
    write_wav(paths["raw"] / "app" / "a_v1" / "spk_1" / "a.wav", clip)
    web_tsv(paths["raw"], "a_v1", [("spk_1/a.wav", "spk_1", "TRAIN", "sr-a", "PHRASE", "bật đèn")])
    version = paths["splits"] / "command" / "v9+abc123"
    version.mkdir(parents=True)
    (version / "train_app.txt").write_text("app/a_v1/spk_1/a.wav\tspk_1\tsr-a\tboard\n", encoding="utf-8")
    built(paths, "val", device_cfg, cut=cfg["simulate"]["cut"])
    (version / "val.txt").write_bytes((paths["splits"] / "command" / "v9" / "val.txt").read_bytes())
    units, trackers = {}, []
    monkeypatch.setattr(data, "write_units", lambda root, items, dialect, paths, more: units.update(more=more))

    def tracker(spec: dict):
        trackers.append(spec)
        return lambda clean: np.full((len(clean) // grid.HOP_SAMPLES, 3), 0.5, np.float32)

    # The product's tracker needs torch, an extra CI leaves out; tests of srpipe.scenes.device run it.
    monkeypatch.setattr(data.device, "pitch_of", tracker)

    data.simulate(cfg, paths)
    out = paths["processed"] / "command" / "v9+abc123"
    assert (out / "val" / "manifest.yaml").samefile(paths["processed"] / "command" / "v9" / "val" / "manifest.yaml")
    mel, pitch = (
        np.load(out / "train_app" / "shard_00000.features.npy"),
        np.load(out / "train_app" / "shard_00000.pitch.npy"),
    )
    (item,) = [json.loads(line) for line in (out / "train_app" / "shard_00000.items.jsonl").read_text().splitlines()]
    hops = len(clip) // grid.HOP_SAMPLES
    assert (
        mel.shape == (hops, device_cfg["features"]["n_bands"]) and pitch.shape == (hops, 3) and mel.dtype == np.float16
    )
    assert 0.45 < item["speech_frames"][0] / hops * len(clip) / grid.SAMPLE_RATE_HZ < 0.55, (
        "its lead ends with the tone"
    )
    assert yaml.safe_load((out / "train_app" / "manifest.yaml").read_text())["pitch"], (
        "the trainer reads pitch builds only"
    )
    assert [(c.item, c.text) for c in units["more"]] == [("app/a_v1/spk_1/a.wav", "bật đèn")], "units of web clips"
    assert trackers == [device_cfg["pitch"]] and np.all(pitch == 0.5), "the pitch the product's front asks"
    assert data.unbuilt(cfg, paths) == []
    assert not data.app_built_as(out / "train_app", device_cfg, version / "train_app.txt", "float32")
    (version / "train_app.txt").write_text("", encoding="utf-8")
    assert [p.name for p in data.unbuilt(cfg, paths)] == ["train_app"], "another list of clips is built again"


def import_corpus(paths: dict, name: str, rows: list[tuple[str, str, str]]) -> None:
    """raw/import/<name> of (file, text, reason) rows as a listing, and its screening."""
    folder = paths["raw"] / "import" / name
    folder.mkdir(parents=True)
    listing = "".join(f"{file}\t{text}\tspk_1\n" for file, text, _ in rows)
    (folder / "metadata.tsv").write_text(f"file\ttext\tspeaker\n{listing}", encoding="utf-8")
    screened = paths["interim"] / "screen" / "import"
    screened.mkdir(parents=True)
    body = "".join(f"import/{name}/{file}\t1.5\t{reason}\n" for file, _, reason in rows)
    (screened / f"{name}.tsv").write_text(f"item\tseconds\treason\n{body}", encoding="utf-8")


def test_a_grown_split_keeps_its_base_and_adds_freed_owner_and_synth_clips_to_train(
    tmp_path: Path, monkeypatch
) -> None:
    paths = {k: tmp_path / k for k in ("splits", "raw", "interim", "processed")}
    base = paths["splits"] / "command" / "v9"
    kept = {
        "train_cv.txt": [splits.Row("speech/cv/a_0.mp3", "a", splits.ABSENT, "public")],
        "val.txt": [splits.Row("speech/cv/b_0.mp3", "b", splits.ABSENT, "public")],
    }
    splits.write_version(base, kept, f"# v9\n\n{data.BOARD_NOTE}20261004_home_001; cắt như Cửa 3.\n")
    clips = [corpus.Clip("speech/cv/a_0.mp3", "a", "xin chào"), corpus.Clip("speech/cv/b_0.mp3", "b", "xin chào")]
    clips += [corpus.Clip(f"speech/cv/{s}_1.mp3", s, "anh chụp ảnh đi") for s in ("a", "b")]
    monkeypatch.setattr(data, "roles_of", lambda cs, spec: {c.item: "val" if c.speaker == "b" else "train" for c in cs})
    monkeypatch.setattr(data.screen, "kept_clips", lambda *a: clips)
    monkeypatch.setattr(data.screen, "lengths", lambda *a: {c.item: 2.0 for c in clips})
    monkeypatch.setattr(command, "COMMANDS", tmp_path / "commands.json")
    command.COMMANDS.write_text(json.dumps(COMMANDS), encoding="utf-8")
    takes = [("chup_anh_1_00.wav", "chụp ảnh", ""), ("chup_anh_1_01.wav", "chụp ảnh", "silent")]
    import_corpus(paths, "owner", [*takes, ("chup_anh_3_00.wav", "chụp ảnh", "")])
    said = {"engine": "omnivoice", "say": "chụp ảnh", "seconds": 1.0}
    made = [said | {"id": "preset_04_t0_s0_v100", "speaker": "male", "kept": True}]
    made += [said | {"id": "clone_x_t0_s0_v100", "speaker": "VIVOSSPK02", "kept": True}]
    made += [said | {"id": "clone_y_t0_s1_v100", "speaker": "fpt_1", "kept": False}]
    (paths["interim"] / data.CORE_SYNTH).mkdir(parents=True)
    (paths["interim"] / data.CORE_SYNTH / "manifest.yaml").write_text(yaml.safe_dump({"clips": made}), encoding="utf-8")
    core = {"base": "v9", "freed": ["chup_anh"], "owner": "owner", "held_out": ["chup_anh_3"]}
    cfg = {"split": {"version": "v10", "seed": 1, "corpora": {"speech/cv/": {}}, "core": core}}

    out = data.grow(cfg, paths)

    assert splits.check_version(out) == []
    for name in kept:
        assert (out / name).read_bytes() == (base / name).read_bytes(), "the base's builds are linked, not run again"
    items = {f.stem: [r.item for r in splits.read_split(f)] for f in out.glob("train_*.txt")}
    assert items["train_freed"] == ["speech/cv/a_1.mp3"], "a val speaker's clip stays out"
    assert items["train_owner"] == ["import/owner/chup_anh_1_00.wav"], "no rejected take and no held out recording"
    synth = splits.read_split(out / "train_synth.txt")
    assert [r.spk for r in synth] == ["omnivoice_preset_04", "VIVOSSPK02"] and {r.origin for r in synth} == {"synth"}
    assert data.split_board_sessions(out) == ["20261004_home_001"]
    texts = data.core_texts(cfg, paths, {r.item for r in synth} | set(items["train_owner"]))
    assert {c.item: c.text for c in texts} == dict.fromkeys([*items["train_owner"], *items["train_synth"]], "chụp ảnh")
    with pytest.raises(ValueError, match="chup_anh_9"):
        data.owner_clips(core | {"held_out": ["chup_anh_9"]}, paths)


def test_a_file_the_core_added_is_simulated_in_as_many_rooms_as_the_config_asks(tmp_path: Path) -> None:
    core = {"rooms": {"train_freed": 4, "train_owner": 8, "train_synth": 2}, "repeat": 2}
    cfg = {"features": "scenes/device.yaml", "split": {"version": "v9", "core": core}, "simulate": {}}
    device_cfg = load_device(cfg["features"])
    paths = {"splits": tmp_path / "splits", "processed": tmp_path / "processed"}
    built(paths, "train_x", device_cfg)
    built(paths, "train_owner", device_cfg, marks={"repeats": 8})
    built(paths, "train_synth", device_cfg)
    assert [p.name for p in data.unbuilt(cfg, paths)] == ["train_synth"], "one room a clip is not the two asked"
