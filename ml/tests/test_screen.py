"""Screening: every layout lists its clips under the names splits use, long transcripts are read in pieces, the
measures see silence, clipping and noise, a clip is rejected by the first rule it breaks, a duplicate only repeats a
kept clip, and a corpus is measured again only when what measures it changes."""

from __future__ import annotations

import csv
import io
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import pytest
import soundfile as sf

from srpipe.core import audio_io, corpus, screen, spans
from srpipe.core.audio_io import write_wav
from srpipe.core.config import load_yaml
from srpipe.generated import grid

RATE = grid.SAMPLE_RATE_HZ


def speech(seconds: float, level: float, seed: int = 0) -> np.ndarray:
    """Bursts of noise shaped like syllables with pauses between them, at a peak near level."""
    rng = np.random.default_rng(seed)
    t = np.arange(round(seconds * RATE)) / RATE
    return level * rng.standard_normal(len(t)) * (np.sin(2 * np.pi * 2.0 * t) > 0) / 4


def wav_bytes(x: np.ndarray) -> bytes:
    buf = io.BytesIO()
    sf.write(buf, x, RATE, format="WAV", subtype="PCM_16")
    return buf.getvalue()


def test_a_transcript_longer_than_normalize_takes_is_read_whole() -> None:
    text = " ".join(["một hai ba bốn năm"] * 30)
    assert len(text) > corpus.CHUNK_CHARS
    assert corpus.read_text(text) == (["một", "hai", "ba", "bốn", "năm"] * 30, 0)
    assert corpus.read_text("") == ([], 0)


def test_every_layout_names_its_clips_as_splits_do(tmp_path: Path) -> None:
    raw = tmp_path
    vivos = raw / "speech" / "v" / "train"
    write_wav(vivos / "waves" / "S1" / "S1_1.wav", speech(1.0, 0.5))
    (vivos / "prompts.txt").write_text("S1_1 XIN CHÀO\n", encoding="utf-8")
    cv = raw / "speech" / "cv" / "cv-corpus-1" / "vi"
    (cv / "clips").mkdir(parents=True)
    (cv / "validated.tsv").write_text("client_id\tpath\tsentence\nk\ta.mp3\tmột câu\n", encoding="utf-8")
    table = pa.Table.from_pylist([{"audio": {"bytes": b"", "path": None}, "transcription": t} for t in "ab"])
    (raw / "speech" / "p" / "data").mkdir(parents=True)
    pq.write_table(table, raw / "speech" / "p" / "data" / "train-0.parquet")
    write_wav(raw / "noise" / "n" / "x" / "hum.wav", speech(1.0, 0.1))
    assert corpus.clips(raw, "speech", "v", {"layout": "vivos", "parts": ["train"]}) == [
        corpus.Clip("speech/v/train/waves/S1/S1_1.wav", "S1", "XIN CHÀO")
    ]
    spec = {"layout": "common_voice", "dirs": "cv-corpus-*/vi", "lists": ["validated.tsv"]}
    assert corpus.clips(raw, "speech", "cv", spec) == [
        corpus.Clip("speech/cv/cv-corpus-1/vi/clips/a.mp3", "k", "một câu")
    ]
    assert corpus.clips(raw, "speech", "p", {"layout": "parquet", "files": "data/*.parquet"}) == [
        corpus.Clip("speech/p/data/train-0.parquet#0", None, "a"),
        corpus.Clip("speech/p/data/train-0.parquet#1", None, "b"),
    ]
    assert corpus.clips(raw, "noise", "n", {"layout": "files"}) == [corpus.Clip("noise/n/x/hum.wav")]


def test_a_parquet_corpus_reads_the_text_and_speaker_columns_it_names(tmp_path: Path) -> None:
    rows = [{"audio": {"bytes": b"", "path": None}, "utt": t, "speaker_id": s} for t, s in (("a", "s1"), ("b", "s2"))]
    (tmp_path / "speech" / "m" / "data").mkdir(parents=True)
    pq.write_table(pa.Table.from_pylist(rows), tmp_path / "speech" / "m" / "data" / "test-0.parquet")
    spec = {"layout": "parquet", "files": "data/*.parquet", "text": "utt", "speaker": "speaker_id"}
    assert corpus.clips(tmp_path, "speech", "m", spec) == [
        corpus.Clip("speech/m/data/test-0.parquet#0", "s1", "a"),
        corpus.Clip("speech/m/data/test-0.parquet#1", "s2", "b"),
    ]
    with pytest.raises(pa.ArrowInvalid, match="transcription"):
        corpus.clips(tmp_path, "speech", "m", {"layout": "parquet", "files": "data/*.parquet"})


def test_runs_end_in_silences_within_max_s_and_leave_out_a_stretch_with_none() -> None:
    times = [(0.5, 1.0), (1.05, 2.0), (2.4, 3.0), (3.1, 6.9), (7.5, 8.0)]
    words = [{"word": w, "start": s, "end": e} for w, (s, e) in zip("abcde", times, strict=True)]
    got = spans.runs(words, max_s=3.0, min_gap_s=0.1, margin_s=0.15, end_s=8.5)
    assert [r[2] for r in got] == [["a", "b", "c"], ["e"]]
    assert [r[:2] for r in got] == [pytest.approx((0.35, 3.05)), pytest.approx((7.35, 8.15))]


def long_rows(raw: Path) -> dict:
    """A parquet corpus vm: a short row, a long row the fake aligner aligns, one it aligns wrongly, one with no text."""
    rows = [(2.0, "Một hai.", "s1"), (10.0, "ba bốn năm", "s2"), (10.0, "sáu bảy", "s2"), (10.0, "", "s3")]
    table = [{"audio": {"bytes": wav_bytes(speech(s, 0.5)), "path": None}, "text": t, "spk": p} for s, t, p in rows]
    (raw / "speech" / "vm" / "data").mkdir(parents=True)
    pq.write_table(pa.Table.from_pylist(table), raw / "speech" / "vm" / "data" / "train-0.parquet")
    return {"layout": "parquet", "files": "data/*.parquet", "text": "text", "speaker": "spk"}


def fake_align(asked: list[dict], tts: dict, work: Path, cache: Path) -> dict[str, list[dict]]:
    times = {"ba bốn năm": [("ba", 1.0, 2.0), ("bốn", 2.5, 3.5), ("năm", 8.0, 9.0)], "sáu bảy": [("sáu", 1.0, 2.0)]}
    out = {}
    for c in asked:
        assert sf.info(c["wav"]).samplerate == RATE and sf.info(c["wav"]).duration == pytest.approx(10.0)
        out[c["id"]] = [{"word": w, "start": s, "end": e} for w, s, e in times[c["text"]]]
    return out


def test_long_rows_are_cut_into_aligned_runs_short_ones_kept_and_a_rerun_goes_on(tmp_path: Path, monkeypatch) -> None:
    raw, calls = tmp_path / "raw", []
    rows_spec = long_rows(raw)
    spec = {"layout": "spans", "rows": rows_spec, "max_s": 4.0, "min_gap_s": 0.1, "margin_s": 0.15, "align_batch": 2}
    spec["align_jobs"], spec["clip_processes"], tts = 3, 1, {"align": {"jobs": 1}}
    paths = {"raw": raw, "interim": tmp_path / "interim", "cache": tmp_path / "cache"}
    monkeypatch.setattr(spans.engines, "align", lambda *a: calls.append(a[1]["align"]["jobs"]) or fake_align(*a))
    out = spans.cut("vm", {"corpora": {"speech": {"vm": spec}}}, tts, paths)
    item, clip = "speech/vm/data/train-0.parquet", "speech/vm/data/train-0"
    assert corpus.clips(raw, "speech", "vm", spec) == [
        corpus.Clip(f"{clip}/0.flac", "s1", "một hai"),
        corpus.Clip(f"{clip}/1_0.850-3.650.flac", "s2", "ba bốn"),
        corpus.Clip(f"{clip}/1_7.850-9.150.flac", "s2", "năm"),
    ]
    assert (tmp_path / "interim" / "spans" / clip / "1_0.850-3.650.flac").exists()
    assert out == tmp_path / "interim" / "spans" / "vm.tsv" and calls == [3, 3]
    assert not list((tmp_path / "cache" / "spans" / "vm").glob("wav*"))
    spans.cut("vm", {"corpora": {"speech": {"vm": spec}}}, tts, paths)
    assert calls == [3, 3]
    reader = audio_io.ItemReader(raw)
    span, decoded = reader.read(f"{item}#1@0.850-3.650"), reader.read(f"{clip}/1_0.850-3.650.flac")
    assert len(span) == round(2.8 * RATE)
    np.testing.assert_array_equal(decoded, audio_io.to_int16(span) / audio_io.INT16_SCALE)


def test_measures_see_silence_the_rail_and_noise() -> None:
    m = load_yaml(screen.CONFIG)["measure"]
    clean = screen.measure(speech(2.0, 0.5), RATE, "một hai ba", m)
    assert clean["syllables"] == 3 and clean["refused"] == 0 and clean["clipped"] == 0.0
    assert clean["loud_dbfs"] - clean["quiet_dbfs"] > 60 and 0.9 < clean["active_seconds"] < 1.2
    assert screen.measure(np.zeros(RATE), RATE, None, m)["rms_dbfs"] == -np.inf
    railed = screen.measure(np.clip(16 * speech(2.0, 0.5), -1, 1), RATE, None, m)
    assert railed["clipped"] > 0.1 and railed["syllables"] is None
    drowned = speech(2.0, 0.5) + 0.2 * np.random.default_rng(1).standard_normal(2 * RATE)
    noisy = screen.measure(drowned, RATE, None, m)
    assert noisy["loud_dbfs"] - noisy["quiet_dbfs"] < 6


def good_row(**change) -> dict:
    row = {"error": None, "rms_dbfs": -25.0, "syllables": 8.0, "refused": 0.0, "clipped": 0.0}
    return row | {"loud_dbfs": -15.0, "quiet_dbfs": -55.0, "active_seconds": 2.0, "pcm": "p"} | change


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ({"error": "LibsndfileError", "rms_dbfs": None}, "decode"),
        ({"rms_dbfs": -np.inf, "syllables": 0.0}, "silent"),
        ({"syllables": 0.0}, "text"),
        ({"refused": 1.0}, "text"),
        ({"clipped": 0.2}, "clipped"),
        ({"quiet_dbfs": -17.0}, "noisy"),
        ({"active_seconds": 0.1}, "rate"),
        ({"active_seconds": 60.0}, "rate"),
        ({}, None),
    ],
)
def test_a_clip_is_rejected_by_the_first_rule_it_breaks(change: dict, reason: str | None) -> None:
    rules = {"silent_rms_dbfs": -60.0, "text": True, "clipped_fraction": 0.01, "noisy_span_db": 6.0}
    rules |= {"syllables_per_second": [0.5, 12.0]}
    assert screen.broken(good_row(**change), rules) == reason
    assert screen.broken(good_row(**change), {"silent_rms_dbfs": rules["silent_rms_dbfs"]}) in (reason, None)


def test_a_duplicate_repeats_a_kept_clip_and_the_rejects_are_listed(tmp_path: Path) -> None:
    cfg = {"corpora": {"speech": {"a": {}, "b": {}}}, "judge": {"speech": load_yaml(screen.CONFIG)["judge"]["speech"]}}
    rows = {
        "a": [good_row(item="a1", pcm="x", syllables=0.0), good_row(item="a2", pcm="y")],
        "b": [good_row(item="b1", pcm="x"), good_row(item="b2", pcm="y")],
    }
    for name, measured in rows.items():
        screen.write_tsv(tmp_path / "speech" / f"{name}.tsv", screen.FIELDS, [r | {"seconds": 2.0} for r in measured])
    rejects = screen.judge(cfg, tmp_path)
    assert [(r["item"], r["reason"]) for r in rejects] == [("a1", "text"), ("b2", "duplicate")]
    screen.write_tsv(tmp_path / "screen" / "rejects.tsv", screen.REJECT_FIELDS, rejects)
    assert screen.rejected(tmp_path) == {"a1": "text", "b2": "duplicate"}
    with pytest.raises(FileNotFoundError, match="make screen"):
        screen.rejected(tmp_path / "none")


def test_a_corpus_is_measured_again_only_when_what_measures_it_changes(tmp_path: Path, monkeypatch) -> None:
    raw, out = tmp_path / "raw", tmp_path / "out"
    rows = [
        {"audio": {"bytes": wav_bytes(speech(1.0, 0.5, k)), "path": None}, "transcription": "một"} for k in (1, 2, 3)
    ]
    rows.append({"audio": {"bytes": b"not audio", "path": None}, "transcription": "hai"})
    (raw / "speech" / "p" / "data").mkdir(parents=True)
    pq.write_table(pa.Table.from_pylist(rows), raw / "speech" / "p" / "data" / "train-0.parquet", row_group_size=2)
    cfg = load_yaml(screen.CONFIG)
    cfg["corpora"] = {"speech": {"p": {"layout": "parquet", "files": "data/*.parquet"}}}

    class Serial:
        def imap(self, f, tasks):
            return map(f, tasks)

    assert screen.measure_corpus(raw, out, "speech", "p", cfg, Serial())
    assert not screen.measure_corpus(raw, out, "speech", "p", cfg, Serial())
    measured = screen.read_measures(out / "speech" / "p.tsv")
    assert [r["item"] for r in measured] == [f"speech/p/data/train-0.parquet#{k}" for k in range(4)]
    assert [r["error"] for r in measured] == [None, None, None, "LibsndfileError"]
    assert len({r["pcm"] for r in measured[:3]}) == 3
    cfg["measure"]["frame_seconds"] *= 2
    assert screen.measure_corpus(raw, out, "speech", "p", cfg, Serial())
    with (out / "speech" / "p.tsv").open(encoding="utf-8") as f:
        assert next(csv.reader(f, delimiter="\t")) == list(screen.FIELDS)


def test_a_change_of_the_text_code_alone_reads_the_texts_again_without_decoding(tmp_path: Path, monkeypatch) -> None:
    raw, out = tmp_path / "raw", tmp_path / "out"
    rows = [{"audio": {"bytes": wav_bytes(speech(1.0, 0.5, k)), "path": None}, "transcription": "một"} for k in (1, 2)]
    rows.append({"audio": {"bytes": b"not audio", "path": None}, "transcription": "hai"})
    (raw / "speech" / "p" / "data").mkdir(parents=True)
    pq.write_table(pa.Table.from_pylist(rows), raw / "speech" / "p" / "data" / "train-0.parquet")
    cfg = load_yaml(screen.CONFIG)
    cfg["corpora"] = {"speech": {"p": {"layout": "parquet", "files": "data/*.parquet"}}}

    class Serial:
        def imap(self, f, tasks):
            return map(f, tasks)

    tsv = out / "speech" / "p.tsv"
    assert screen.measure_corpus(raw, out, "speech", "p", cfg, Serial())
    before = screen.read_measures(tsv)

    def decoded(_task):
        raise AssertionError("decoded again")

    monkeypatch.setattr(screen, "measure_batch", decoded)
    monkeypatch.setattr(screen, "TEXT_CODE", screen.TEXT_CODE + b"#")
    monkeypatch.setattr(screen.corpus, "read_text", lambda text: (["m", "ô", "t"], 1))
    assert screen.measure_corpus(raw, out, "speech", "p", cfg, Serial())
    after = screen.read_measures(tsv)
    assert [(r["syllables"], r["refused"]) for r in after] == [(3.0, 1.0), (3.0, 1.0), (None, None)]
    drop = ("syllables", "refused")
    assert [{k: v for k, v in r.items() if k not in drop} for r in after] == [
        {k: v for k, v in r.items() if k not in drop} for r in before
    ]
    assert not screen.measure_corpus(raw, out, "speech", "p", cfg, Serial())
    cfg["measure"]["frame_seconds"] *= 2
    with pytest.raises(AssertionError, match="decoded again"):
        screen.measure_corpus(raw, out, "speech", "p", cfg, Serial())


def test_edits_count_syllables_substituted_dropped_and_added() -> None:
    assert screen.edits(["chào", "mi", "na"], ["chào", "mi", "na"]) == 0
    assert screen.edits(["chào", "mí", "na"], ["chào", "mi", "na"]) == 1
    assert screen.edits(["chào", "na"], ["chào", "mi", "na"]) == 1
    assert screen.edits(["ừ", "chào", "mi", "na", "nhé"], ["chào", "mi", "na"]) == 2
    assert screen.edits([], ["chào", "mi", "na"]) == 3


def test_audit_bins_draw_each_measure_from_decodable_texted_and_audible_clips() -> None:
    cfg = load_yaml(screen.CONFIG)
    cfg["audit"] |= {"per_bin": 2, "bins": {"rms_dbfs": [-np.inf, -60, 0], "span_db": [0, 6, 1000]}}
    rows = [good_row(item=f"q{k}", rms_dbfs=-70.0, quiet_dbfs=-72.0, loud_dbfs=-69.0) for k in range(3)]
    rows += [good_row(item=f"n{k}", quiet_dbfs=-17.0) for k in range(3)]
    rows += [good_row(item="e", error="LibsndfileError"), good_row(item="t", syllables=0.0)]
    picks = screen.audit_picks(cfg, rows)
    assert {key: count for key, (count, _) in picks.items()} == {
        ("rms_dbfs", 0): 3,
        ("rms_dbfs", 1): 3,
        ("span_db", 0): 3,
        ("span_db", 1): 0,
    }
    assert all(len(group) == min(2, count) for count, group in picks.values())
    assert {r["item"][0] for r in picks[("span_db", 0)][1]} == {"n"}


class InlinePool:
    """Pool.imap in this process, so a test screens without spawning workers."""

    def imap(self, func, tasks):
        return map(func, tasks)


def test_an_imported_corpus_is_judged_by_its_kind_and_a_repeat_is_a_duplicate(tmp_path: Path) -> None:
    raw = tmp_path / "raw"
    root = raw / "import" / "nha_toi"
    root.mkdir(parents=True)
    said = speech(2.0, 0.3, seed=1)
    (root / "a.wav").write_bytes(wav_bytes(said))
    (root / "b.wav").write_bytes(wav_bytes(said))
    (root / "quiet.wav").write_bytes(wav_bytes(np.zeros(RATE)))
    (root / "broken.wav").write_bytes(b"RIFF not a wave")
    (root / "c.wav").write_bytes(wav_bytes(speech(2.0, 0.3, seed=2)))
    (root / "metadata.tsv").write_text(
        "file\ttext\tspeaker\na.wav\tbật đèn\tspk_1\nb.wav\tbật đèn\tspk_1\nquiet.wav\tbật đèn\tspk_2\n"
        "broken.wav\ttắt đèn\tspk_2\nc.wav\t\tspk_3\n",
        encoding="utf-8",
    )
    cfg = load_yaml(screen.CONFIG)
    paths = {"raw": raw, "interim": tmp_path / "interim"}
    lines = screen.screen_import(cfg, paths, "nha_toi", "speech", InlinePool())
    with (tmp_path / "interim" / "screen" / "import" / "nha_toi.tsv").open(encoding="utf-8") as f:
        reasons = {row["item"]: row["reason"] for row in csv.DictReader(f, delimiter="\t")}
    assert reasons == {
        "import/nha_toi/a.wav": "",
        "import/nha_toi/b.wav": "duplicate",
        "import/nha_toi/quiet.wav": "silent",
        "import/nha_toi/broken.wav": "decode",
        "import/nha_toi/c.wav": "text",
    }
    assert lines[0] == "import/nha_toi (speech): 5 clips, 1 kept, 4 rejected"
    noise = screen.screen_import(cfg, paths, "nha_toi", "noise", InlinePool())
    assert noise[0] == "import/nha_toi (noise): 5 clips, 2 kept, 3 rejected", "noise needs no text"


def test_an_import_without_a_list_takes_every_audio_file_and_one_climbing_out_is_refused(tmp_path: Path) -> None:
    root = tmp_path / "import" / "tieng_on"
    (root / "phong").mkdir(parents=True)
    (root / "phong" / "x.flac").write_bytes(b"")
    (root / "ghi_chu.txt").write_text("not audio", encoding="utf-8")
    assert corpus.clips(tmp_path, "import", "tieng_on", {"layout": "import"}) == [
        corpus.Clip("import/tieng_on/phong/x.flac")
    ]
    (root / "metadata.tsv").write_text("file\ttext\tspeaker\n../../secret.wav\tx\ty\n", encoding="utf-8")
    with pytest.raises(ValueError, match="outside the corpus"):
        corpus.clips(tmp_path, "import", "tieng_on", {"layout": "import"})


def test_an_import_listing_takes_a_byte_order_mark_and_any_known_text_column(tmp_path: Path) -> None:
    root = tmp_path / "raw" / "import" / "bom"
    root.mkdir(parents=True)
    (root / "a.wav").write_bytes(wav_bytes(speech(1.0, 0.3)))
    (root / "metadata.tsv").write_text("file\ttranscription\tspeaker_id\n./a.wav\tbật  đèn \t7\n", encoding="utf-8-sig")
    assert corpus.clips(tmp_path / "raw", "import", "bom", {"layout": "import"}) == [
        corpus.Clip("import/bom/a.wav", "7", "bật  đèn")
    ]
    (root / "metadata.tsv").write_text("file\tspeaker\na.wav\ts\n", encoding="utf-8")
    paths = {"raw": tmp_path / "raw", "interim": tmp_path / "interim"}
    lines = screen.screen_import(load_yaml(screen.CONFIG), paths, "bom", "speech", InlinePool())
    assert lines[1:] == ["  text: 1"], "a speech listing without a text column teaches no words"


def test_an_import_reads_hugging_face_listings_in_any_folder_each_relative_to_itself(tmp_path: Path) -> None:
    root = tmp_path / "import" / "hf"
    (root / "train").mkdir(parents=True)
    (root / "test" / "sub").mkdir(parents=True)
    (root / "train" / "a.wav").write_bytes(b"")
    (root / "test" / "sub" / "b.wav").write_bytes(b"")
    (root / "train" / "metadata.csv").write_text(
        'file_name,transcription,speaker_id\na.wav,"bật đèn, phòng ""khách""",7\n', encoding="utf-8-sig"
    )
    (root / "test" / "metadata.jsonl").write_text(
        '{"file_name": "sub/b.wav", "sentence": "tắt quạt", "client_id": 12}\n\n', encoding="utf-8"
    )
    assert corpus.clips(tmp_path, "import", "hf", {"layout": "import"}) == [
        corpus.Clip("import/hf/test/sub/b.wav", "12", "tắt quạt"),
        corpus.Clip("import/hf/train/a.wav", "7", 'bật đèn, phòng "khách"'),
    ]
    (root / "train" / "metadata.csv").write_text("path,transcription\na.wav,x\n", encoding="utf-8")
    with pytest.raises(ValueError, match="no file_name"):
        corpus.clips(tmp_path, "import", "hf", {"layout": "import"})


def audio_parquet(path: Path, columns: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(pa.table(columns), path)


def test_an_import_of_hugging_face_parquet_screens_each_row_and_one_without_audio_is_refused(tmp_path: Path) -> None:
    raw = tmp_path / "raw"
    clips = [wav_bytes(speech(2.0, 0.3, seed=3)), wav_bytes(np.zeros(RATE))]
    audio_parquet(
        raw / "import" / "hf_pq" / "data" / "train-0.parquet",
        {
            "audio": [{"bytes": b, "path": f"{k}.wav"} for k, b in enumerate(clips)],
            "sentence": ["bật đèn", "tắt đèn"],
            "speaker_id": ["s1", "s2"],
        },
    )
    (raw / "import" / "hf_pq" / "loose.wav").write_bytes(b"")
    assert corpus.clips(raw, "import", "hf_pq", {"layout": "import"}) == [
        corpus.Clip("import/hf_pq/data/train-0.parquet#0", "s1", "bật đèn"),
        corpus.Clip("import/hf_pq/data/train-0.parquet#1", "s2", "tắt đèn"),
    ]
    paths = {"raw": raw, "interim": tmp_path / "interim"}
    screen.screen_import(load_yaml(screen.CONFIG), paths, "hf_pq", "speech", InlinePool())
    with (tmp_path / "interim" / "screen" / "import" / "hf_pq.tsv").open(encoding="utf-8") as f:
        assert [row["reason"] for row in csv.DictReader(f, delimiter="\t")] == ["", "silent"]
    audio_parquet(raw / "import" / "text_only" / "x.parquet", {"text": ["bật đèn"]})
    with pytest.raises(ValueError, match="no audio column"):
        corpus.clips(raw, "import", "text_only", {"layout": "import"})


def test_an_import_of_pairs_takes_each_audio_beside_a_text_of_its_name_and_nothing_stray(tmp_path: Path) -> None:
    root = tmp_path / "import" / "vlsp_like"
    (root / "wav").mkdir(parents=True)
    (root / "wav" / "a.wav").write_bytes(b"")
    (root / "wav" / "a.txt").write_text("  xin   chào\nbạn\n", encoding="utf-8-sig")
    (root / "wav" / "b.wav").write_bytes(b"")
    (root / "wav" / "c.txt").write_text("không có tiếng", encoding="utf-8")
    (root / "README.txt").write_text("about", encoding="utf-8")
    assert corpus.clips(tmp_path, "import", "vlsp_like", {"layout": "import"}) == [
        corpus.Clip("import/vlsp_like/wav/a.wav", None, "xin chào bạn")
    ]
