"""Hold every committed split to KEHOACH 1.3, and make each rule fire on a planted violation."""

from __future__ import annotations

from pathlib import Path

import pytest

from srpipe.core import config, corpus, splits


def write_version(directory: Path, files: dict[str, list[str]]) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    for name, rows in files.items():
        (directory / name).write_text("".join(row + "\n" for row in rows), encoding="utf-8")
    sums = "".join(f"- {name}: {splits.sha256_of(directory / name)}\n" for name in files)
    (directory / "SPLIT.md").write_text(f"Luật: theo người nói, seed 42\n\n{sums}", encoding="utf-8")
    return directory


def sound_files() -> dict[str, list[str]]:
    return {
        "train.txt": [
            "speech/vivos/train/VIVOSSPK01/a.wav\tVIVOSSPK01\t-\tpublic",
            "interim/wake/synth_pos/0001.wav\ttts_a\t-\tsynth",
            "device/board_b/20261001_r1_001\t-\tr1\tboard",
            "device/board_b/20261001_r1_002\tspk_001\tr1\tboard",
        ],
        "val.txt": ["speech/vivos/train/VIVOSSPK02/a.wav\tVIVOSSPK02\t-\tpublic"],
        "test_pos.txt": ["device/board_b/20261002_r2_001\tspk_003\tr2\tboard"],
        "test_neg.txt": [
            "device/board_b/20261002_r2_002\tspk_003\tr2\tboard",
            "device/board_b/20261002_r2_003\t-\tr2\tboard",
            "speech/common_voice_vi/held/0001.mp3\tcv_0009\t-\tpublic",
        ],
        "calib_wake.txt": ["processed/wake/sim/0001.npy\tVIVOSSPK01\t-\tscene"],
        "calib_ns.txt": [
            "processed/ns/sim/0001.npy\ttts_a\t-\tscene",
            "device/board_b/20261001_r1_002\tspk_001\tr1\tboard",
        ],
    }


def problems_with(tmp_path: Path, **changes: list[str]) -> str:
    files = sound_files()
    files.update({f"{name}.txt": rows for name, rows in changes.items()})
    return " | ".join(splits.check_version(write_version(tmp_path / "v1", files)))


def test_every_committed_split_keeps_the_rules() -> None:
    root = config.data_paths()["splits"]
    # A derived split of app-join is not committed and is checked when the join builds it (KEHOACH 10.9).
    committed = [v for v in splits.versions(root) if "+" not in v.name]
    broken = {str(v.relative_to(root)): splits.check_version(v) for v in committed}
    assert not any(broken.values()), broken


def test_a_sound_version_passes_with_calib_speakers_from_train(tmp_path: Path) -> None:
    assert problems_with(tmp_path) == ""


def test_a_speaker_in_train_and_test_fails(tmp_path: Path) -> None:
    rows = [*sound_files()["test_pos.txt"], "speech/vivos/test/VIVOSSPK01/b.wav\tVIVOSSPK01\t-\tpublic"]
    assert "speaker VIVOSSPK01 sits in ['test', 'train']" in problems_with(tmp_path, test_pos=rows)


def test_a_calib_speaker_in_test_fails(tmp_path: Path) -> None:
    rows = [*sound_files()["calib_ns.txt"], "processed/ns/sim/0002.npy\tcv_0009\t-\tscene"]
    assert "speaker cv_0009 sits in ['test', 'train']" in problems_with(tmp_path, calib_ns=rows)


def test_synthetic_speech_in_a_test_set_fails(tmp_path: Path) -> None:
    rows = [*sound_files()["test_pos.txt"], "interim/wake/synth_pos/0002.wav\ttts_b\t-\tsynth"]
    assert "test_pos.txt: 1 synthetic rows in a test set" in problems_with(tmp_path, test_pos=rows)


def test_an_item_in_calib_and_test_fails(tmp_path: Path) -> None:
    rows = [*sound_files()["calib_ns.txt"], "speech/common_voice_vi/held/0001.mp3\t-\t-\tpublic"]
    assert "1 items in both calib and test" in problems_with(tmp_path, calib_ns=rows)


def test_a_test_set_without_an_unseen_room_fails(tmp_path: Path) -> None:
    rows = [*sound_files()["val.txt"], "device/board_b/20261003_r2_004\t-\tr2\tboard"]
    assert "every board room of the test sets also feeds learning" in problems_with(tmp_path, val=rows)


def test_a_file_edited_after_signing_fails(tmp_path: Path) -> None:
    directory = write_version(tmp_path / "v1", sound_files())
    with (directory / "val.txt").open("a", encoding="utf-8") as handle:
        handle.write("speech/vivos/train/VIVOSSPK09/b.wav\tVIVOSSPK09\t-\tpublic\n")
    assert "val.txt no longer matches its sha256 in SPLIT.md" in splits.check_version(directory)


def test_a_file_missing_from_split_md_fails(tmp_path: Path) -> None:
    directory = write_version(tmp_path / "v1", sound_files())
    (directory / "val_extra.txt").write_text("speech/vivos/x.wav\tVIVOSSPK07\t-\tpublic\n", encoding="utf-8")
    assert "SPLIT.md has no sha256 for val_extra.txt" in splits.check_version(directory)


def test_an_unknown_role_fails(tmp_path: Path) -> None:
    assert "holdout.txt: role 'holdout'" in problems_with(tmp_path, holdout=["speech/vivos/y.wav\tV1\t-\tpublic"])


def test_a_row_without_four_fields_is_refused(tmp_path: Path) -> None:
    path = tmp_path / "train.txt"
    path.write_text("device/board_b/20261001_r1_001\tspk_001\tboard\n", encoding="utf-8")
    with pytest.raises(ValueError, match=r"train\.txt:1"):
        splits.read_split(path)


def test_speaker_roles_take_their_shares_once_and_the_same_every_time() -> None:
    speakers = {f"s{k:02d}" for k in range(20)}
    roles = splits.speaker_roles(speakers, {"val": 0.1, "test": 0.25}, "train", seed=7)
    assert set(roles) == speakers
    assert sorted(roles.values()).count("val") == 2 and sorted(roles.values()).count("test") == 5
    assert splits.speaker_roles(speakers, {"val": 0.1, "test": 0.25}, "train", seed=7) == roles
    assert splits.speaker_roles(speakers, {"val": 0.1, "test": 0.25}, "train", seed=8) != roles


def test_a_written_version_records_every_file_and_passes(tmp_path: Path) -> None:
    rows = {
        "train_a.txt": [splits.Row("speech/a/1.wav", "s1", "-", "public")],
        "test.txt": [splits.Row("speech/a/2.wav", "s2", "-", "public")],
    }
    splits.write_version(tmp_path / "v1", rows, "# notes")
    assert splits.check_version(tmp_path / "v1") == []
    assert splits.read_split(tmp_path / "v1" / "train_a.txt") == rows["train_a.txt"]
    assert (tmp_path / "v1" / "SPLIT.md").read_text().startswith("# notes\n\n- train_a.txt: ")


APP_SPEC = {"layout": "app", "max_s": 8.0, "min_gap_s": 0.1, "margin_s": 0.15}
APP_HEADER = "item\tspeaker\trole\tsource\ttext_source\tseconds\ttext\twords\n"


def app_row(file: str, speaker: str, role: str, text_source: str, seconds: float, words: list[tuple]) -> str:
    said = " ".join(word for _, _, word in words) or "bật đèn"
    timed = ",".join(f'[{start},{end},"{word}"]' for start, end, word in words)
    return f"app/d_v1/{file}\t{speaker}\t{role}\tBROWSER\t{text_source}\t{seconds:.3f}\t{said}\t[{timed}]\n"


def note_words() -> list[tuple]:
    """Twenty words of 0.4 s, a 0.05 s pause between them and 0.6 s after every fifth, in a 20 s recording."""
    out, at = [], 0.5
    for k in range(20):
        out.append((round(at, 3), round(at + 0.4, 3), f"w{k:02d}"))
        at += 0.4 + (0.6 if k % 5 == 4 else 0.05)
    return out


def app_paths(tmp_path: Path, *rows: str) -> dict[str, Path]:
    paths = {"raw": tmp_path / "raw", "interim": tmp_path / "interim"}
    (paths["raw"] / "app").mkdir(parents=True)
    (paths["raw"] / "app" / "d_v1.tsv").write_text(APP_HEADER + "".join(rows), encoding="utf-8")
    return paths


def test_a_long_note_of_a_dataset_is_cut_at_its_word_times_into_runs_within_max_s_with_their_words(
    tmp_path: Path,
) -> None:
    words = note_words()
    paths = app_paths(
        tmp_path,
        app_row("spk_001/aa.wav", "spk_001", "TRAIN", "PHRASE", 2.0, []),
        app_row("spk_002/bb.wav", "spk_002", "TEST", "PERSON", 20.0, words),
    )
    out, problems = splits.app_split("d_v1", APP_SPEC, paths)
    assert problems == []
    test = splits.read_split(out / "test.txt")
    assert len(test) > 1 and all(row.spk == "spk_002" and row.origin == "web" for row in test)
    rows = corpus.app_rows(paths["raw"] / "app" / "d_v1.tsv")
    clips = corpus.app_clips(rows[1], APP_SPEC)
    assert [item for item, _ in clips] == [row.item for row in test]
    assert " ".join(text for _, text in clips).split() == [word for _, _, word in words], "every word, in order"
    for item, text in clips:
        start, end = (float(v) for v in item.partition("@")[2].split("-"))
        spoken = [w for w in words if w[2] in text.split()]
        assert spoken[-1][1] - spoken[0][0] <= APP_SPEC["max_s"]
        assert end - start <= APP_SPEC["max_s"] + 2 * APP_SPEC["margin_s"]
    assert splits.read_split(out / "train.txt") == [splits.Row("app/d_v1/spk_001/aa.wav", "spk_001", "-", "web")]


def test_unedited_asr_text_outside_train_breaks_a_dataset_split_and_passes_in_train(tmp_path: Path) -> None:
    asr_in_test = app_paths(tmp_path / "a", app_row("spk_002/cc.wav", "spk_002", "TEST", "ASR", 2.0, []))
    assert any("unedited ASR text in test" in p for p in splits.app_split("d_v1", APP_SPEC, asr_in_test)[1])
    asr_in_train = app_paths(tmp_path / "b", app_row("spk_002/cc.wav", "spk_002", "TRAIN", "ASR", 2.0, []))
    assert splits.app_split("d_v1", APP_SPEC, asr_in_train)[1] == []


def test_a_long_recording_without_word_times_is_left_out_of_a_dataset_split(tmp_path: Path) -> None:
    paths = app_paths(tmp_path, app_row("spk_001/dd.wav", "spk_001", "TRAIN", "PHRASE", 9.5, []))
    out, problems = splits.app_split("d_v1", APP_SPEC, paths)
    assert problems == [] and splits.read_split(out / "train.txt") == []
    assert "1 longer recordings without word times left out" in (out / "SPLIT.md").read_text(encoding="utf-8")


def board_row(file: str, speaker: str, role: str, room: str) -> str:
    return f"app/d_v1/{file}\t{speaker}\t{role}\tBOARD\tPHRASE\tWAKE\t{room}\t1.000\tvừng ơi\t[]\n"


def test_a_dataset_split_takes_each_board_as_the_room_of_its_samples(tmp_path: Path) -> None:
    header = "item\tspeaker\trole\tsource\ttext_source\tkind\troom\tseconds\ttext\twords\n"
    learnt = board_row("spk_001/aa.wav", "spk_001", "TRAIN", "sr-a")
    one_board = app_paths(tmp_path / "a")
    (one_board["raw"] / "app" / "d_v1.tsv").write_text(
        header + learnt + board_row("spk_002/bb.wav", "spk_002", "TEST", "sr-a")
    )
    problems = splits.app_split("d_v1", APP_SPEC, one_board)[1]
    assert any("every board room of the test sets also feeds learning" in p for p in problems), "one board in both"
    apart = app_paths(tmp_path / "b")
    (apart["raw"] / "app" / "d_v1.tsv").write_text(
        header + learnt + board_row("spk_002/bb.wav", "spk_002", "TEST", "sr-b")
    )
    out, problems = splits.app_split("d_v1", APP_SPEC, apart)
    assert problems == []
    assert splits.read_split(out / "test.txt") == [splits.Row("app/d_v1/spk_002/bb.wav", "spk_002", "sr-b", "board")]
