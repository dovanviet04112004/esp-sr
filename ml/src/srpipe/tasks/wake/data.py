"""Split wake/v<n> (KEHOACH 1.3, 3.11): kept TTS clips of E11-T7 and public speech, by role and label.

split sorts TTS positives, near misses, real positives, public negatives and test_neg into files by role and label;
noise-split gives household noise clips, or spans of sound, roles by source recording; noise-pilot writes clips of
new pools to hear; simulate runs each file through the board simulation, then builds the sets of noise alone.
Run: python -m srpipe.tasks.wake.data {split,noise-split,noise-pilot,simulate}"""

from __future__ import annotations

import argparse
import csv
import hashlib
import inspect
import json
import math
import multiprocessing
import re
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import soundfile as sf
import yaml

from srpipe.core import corpus, extract, screen, splits
from srpipe.core.audio_io import ItemReader
from srpipe.core.config import apply_overrides, data_paths, load_device, load_yaml
from srpipe.dsp.afe.chain import ChainConfig
from srpipe.dsp.afe.vad import hangover_hops
from srpipe.dsp.spec.mel import Mel, MelConfig
from srpipe.dsp.spec.stft import Stft
from srpipe.generated import afe, grid, lang_vi, listen
from srpipe.lang import g2p
from srpipe.lang.normalize import LangError, normalize
from srpipe.scenes import device, room
from srpipe.tasks.wake import CONFIG, synth

PUBLIC, SYNTH, BOARD = "public", "synth", "board"
NAMED_VOICES = ("VIVOS", "spk_")  # speaker ids of VIVOS and of ViMD
SPEECH_COMMANDS_STREAM = 3
NEGATIVES = ("train_neg.txt", "val_neg.txt", "test_neg.txt")
F0_TABLE = "f0_hz.json"  # beside a build: each item's median F0, null if unvoiced
UNITS_TABLE = "units.json"  # beside train_neg: lang_vi units of its sentences
BOARD_SET = "train_board"  # eval.board.train's sessions saying the word
BOARD_HARD_SET = "train_board_hard"  # its other sessions: hard negatives
BOARD_SHARD = "shard_00000"
APP_SETS = tuple(f"{role}_app_{part}" for role in splits.APP_ROLES for part in ("pos", "hard", "neg"))
BOARD_CHAIN = "warm"  # chain run over a session twice, second pass kept
IGNORED = 2  # a label no loss reads: the hop may hold the word
LOUD_NAT = 4.6  # 20 dB: a word is heard while within it of its loudest hop
AHEAD_HOPS = 40  # hops ahead of a word that tell the sound it stands over
HANGOVER_HOPS = hangover_hops(afe.VAD_HANGOVER_MS)
HOPS_PER_S = grid.SAMPLE_RATE_HZ / grid.HOP_SAMPLES
FSD_PARTS = {"dev": "FSD50K.dev_audio", "eval": "FSD50K.eval_audio"}  # ground-truth part, audio folder
FREESOUND_ID = re.compile(r"Freesound_(?:validated_)?(\d+)")  # in DNS's names of Freesound clips
FRAMES_A_BLOCK = 4096  # frames of a long recording read at once


@dataclass
class Shard:
    """One shard of processed/wake/<split>/<file>: log-mel per hop, the per-hop target, and its items."""

    features: np.ndarray  # (hops, n_bands), natural-log mel as the device computes it
    labels: np.ndarray  # (hops,) uint8, 1 around the end of a positive's speech
    items: list[dict]
    positive: bool


def label_hops(label_s: list[float]) -> tuple[int, int]:
    """Hops before and after the end of a positive's speech that are labelled 1."""
    rate = grid.SAMPLE_RATE_HZ / grid.HOP_SAMPLES
    return round(label_s[0] * rate), round(label_s[1] * rate)


def heard_ends(shards: list[Shard]) -> None:
    """Give every word its heard_end, past its last hop within LOUD_NAT of its loudest, counted as speech_frames are,
    and over_db, how far that loudest stands over the sound ahead. All simulations of a clip take the quiet tail the
    clearest of them shows, since noise hides where a word fades (KEHOACH 3.11)."""
    words = [(shard, item) for shard in shards for item in shard.items if not item.get("ignore")]
    clearest: dict[str, tuple[float, int]] = {}
    for shard, item in words:
        first, end = (item["frame_offset"] + f for f in item["speech_frames"])
        start = max(0, first - AHEAD_HOPS)
        level = np.logaddexp.reduce(shard.features[start:end].astype(np.float32), axis=1)
        word, ahead = level[first - start :], level[: first - start]
        over = float(word.max() - np.median(ahead)) if len(ahead) else 0.0
        tail = len(word) - 1 - int(np.flatnonzero(word >= word.max() - LOUD_NAT)[-1])
        item["over_db"] = over * 10.0 / math.log(10.0)
        clearest[item["item"]] = max(clearest.get(item["item"], (-math.inf, 0)), (over, tail))
    for _, item in words:
        item["heard_end"] = item["speech_frames"][1] - clearest[item["item"]][1]


def load_set(
    folder: Path, positive: bool, around: tuple[int, int], dtype: str, resident: bool = False, margin: int = 0
) -> list[Shard]:
    """Every shard of one processed split file, labelled around where each word is heard to end, margin hops on each
    side of a label masked, its features as dtype: read into memory when resident, for windows cut anywhere, else mapped
    from the file, which reads fast only in order but leaves memory to the page cache; the folder must hold the manifest
    of a finished build."""
    if not (folder / "manifest.yaml").exists():
        raise FileNotFoundError(f"{folder} has no manifest.yaml: run make wake-features to the end")
    built = yaml.safe_load((folder / "manifest.yaml").read_text(encoding="utf-8"))["sha256"]
    shards = []
    for name in sorted(n for n in built if n.endswith(".items.jsonl")):
        listing = folder / name
        stem = str(listing).removesuffix(".items.jsonl")
        features = np.load(stem + ".features.npy", mmap_mode=None if resident else "r")
        if features.dtype != np.dtype(dtype):
            features = features.astype(dtype)
        items = [json.loads(line) for line in listing.read_text(encoding="utf-8").splitlines()]
        shards.append(Shard(features, np.zeros(len(features), dtype=np.uint8), items, positive))
    if positive:
        heard_ends(shards)
    for shard in shards if positive else []:
        for item in (i for i in shard.items if i.get("ignore")):
            first, stop = (item["frame_offset"] + f for f in item["speech_frames"])
            # A word in the run ends where its hangover begins, and its label reaches past the run (KEHOACH 3.11).
            shard.labels[first : stop + max(0, around[1] - HANGOVER_HOPS)] = IGNORED
        ends = [i["frame_offset"] + i["heard_end"] for i in shard.items if not i.get("ignore")]
        for end in ends if margin else []:
            shard.labels[max(0, end - around[0] - margin) : end + around[1] + margin] = IGNORED
        for end in ends:
            shard.labels[max(0, end - around[0]) : end + around[1]] = 1
    return shards


def voice_of(clip: dict) -> str:
    """The person a TTS clip sounds like: the VIVOS or ViMD speaker it was cloned from, the VieNeu preset it reads with,
    or ABSENT for a clone of a corpus without speaker ids."""
    if clip["id"].startswith("preset_"):
        return "vieneu_" + "_".join(clip["id"].split("_")[:2])
    return clip["speaker"] if clip["speaker"].startswith(NAMED_VOICES) else splits.ABSENT


def synth_item(folder: str, clip: dict) -> str:
    """A TTS clip's item under interim/, cut at cut_s when the split trimmed it."""
    item = f"wake/{folder}/{clip['engine']}/{clip['id']}.wav"
    return cut_item(item, 0.0, clip["cut_s"]) if "cut_s" in clip else item


def synth_rows(clips: list[dict], folder: str, roles: dict[str, str]) -> dict[str, list[splits.Row]]:
    """Kept clips of one synth manifest as rows under interim/, by the role of their voice; train when unknown."""
    rows: dict[str, list[splits.Row]] = {"train": [], "val": []}
    for c in clips:
        if c["kept"]:
            voice = voice_of(c)
            rows[roles.get(voice, "train")].append(splits.Row(synth_item(folder, c), voice, splits.ABSENT, SYNTH))
    return rows


def speech_end_s(x: np.ndarray, below_peak_db: float) -> float:
    """Seconds to the end of the last hop within below_peak_db of the loudest hop."""
    last = int(np.flatnonzero(room.active_hops(x, below_peak_db))[-1])
    return (last + 1) * grid.HOP_SAMPLES / grid.SAMPLE_RATE_HZ


def trimmed(clips: list[dict], folder: str, cfg: dict, interim: Path) -> list[dict]:
    """The clips, each kept one given cut_s at its word's end when that falls inside it."""
    below_peak_db, reader = cfg["split"]["end_below_peak_db"], ItemReader(interim)
    out = []
    for c in clips:
        if c["kept"]:
            end = speech_end_s(reader.read(synth_item(folder, c)), below_peak_db)
            c = c | ({"cut_s": round(end, 3)} if end < c["seconds"] else {})
        out.append(c)
    return out


def cut_item(item: str, start_s: float, end_s: float) -> str:
    """The item that reads only [start_s, end_s) of item (core.audio_io.ItemReader)."""
    return f"{item}@{start_s:.3f}-{end_s:.3f}"


def says_word(clip: corpus.Clip, word: list[tuple[str, ...]]) -> bool:
    """Whether the clip's text holds a phrase that sounds like word (corpus.sounds), however it is spelled."""
    return corpus.says(corpus.sounds(clip.text or ""), word)


def app_part(row: dict, word: list[tuple[str, ...]]) -> str:
    """The part of a web clip that does not say the word: a look-alike of this word hard, of another word or any other
    phrase a negative; a row of a manifest older than its wake column keeps every look-alike hard (KEHOACH 3.11)."""
    if row.get("kind") != "WAKE_NEAR":
        return "neg"
    wake = row.get("wake") or ""
    return "hard" if not wake or corpus.sounds(wake) == word else "neg"


def app_files(cfg: dict, raw: Path) -> tuple[dict[str, list[splits.Row]], dict[str, float]]:
    """The clips of the web datasets split.app names (KEHOACH 3.11, 10.9) as <role>_app_<part> files in the role of
    their speaker: the wake word alone a positive cut at the end of its speech, a look-alike of it a hard negative, any
    other phrase a negative, the word among other words left out; each keeps its speaker and board as room."""
    spec, word = cfg["split"], corpus.sounds(cfg["word"])
    cut, reader = load_yaml(screen.CONFIG)["app"], ItemReader(raw)
    files: dict[str, list[splits.Row]] = {}
    seconds: dict[str, float] = {}
    for name in spec.get("app", []):
        for row in corpus.app_rows(raw / "app" / f"{name}.tsv"):
            for item, text in corpus.app_clips(row, cut):
                length = splits.clip_seconds(item, row["seconds"])
                if corpus.sounds(text) == word:
                    part = "pos"
                    end = (
                        length if "@" in item else round(speech_end_s(reader.read(item), spec["end_below_peak_db"]), 3)
                    )
                    if end < length:
                        item, length = cut_item(item, 0.0, end), end
                elif says_word(corpus.Clip(item, text=text), word):
                    continue
                else:
                    part = app_part(row, word)
                kept = splits.Row(
                    item, row["speaker"], row.get("room") or splits.ABSENT, splits.APP_ORIGINS[row["source"]]
                )
                files.setdefault(f"{row['role'].lower()}_app_{part}.txt", []).append(kept)
                seconds[item] = length
    return dict(sorted(files.items())), seconds


def draw_hours(clips: list[corpus.Clip], seconds: dict[str, float], hours: float, seed: int) -> list[corpus.Clip]:
    """Clips in a seeded random order until their length passes hours, then back in listing order."""
    order = np.random.default_rng(seed).permutation(len(clips))
    taken, total = [], 0.0
    for k in order:
        if total >= hours * splits.SECONDS_PER_HOUR:
            break
        taken.append(k)
        total += seconds[clips[k].item]
    return [clips[k] for k in sorted(taken)]


def build(
    cfg: dict,
    public: list[corpus.Clip],
    seconds: dict[str, float],
    manifests: dict[str, list[dict]],
    real: tuple[str, ...] = (),
) -> dict:
    """Every split file of the version as rows, from the screened public clips, their lengths, the synth manifests by
    folder and the items of the real positives, which name no speaker and so only feed train."""
    spec, word = cfg["split"], corpus.sounds(cfg["word"])
    usable = [c for c in public if not says_word(c, word)]
    learning = [c for c in usable if c.item.startswith(tuple(spec["learning"]))]
    vivos = {c.speaker for c in learning if c.speaker}
    presets = {voice_of(c) for clips in manifests.values() for c in clips if c["id"].startswith("preset_")}
    roles = splits.speaker_roles(vivos, {"val": spec["val_speakers"]}, "train", spec["seed"])
    roles |= splits.speaker_roles(presets, {"val": spec["val_speakers"]}, "train", spec["seed"])
    pos, near = (synth_rows(manifests[synth.SETS[s]], synth.SETS[s], roles) for s in ("positives", "negatives"))
    pos["train"] += [splits.Row(item, splits.ABSENT, splits.ABSENT, PUBLIC) for item in real]
    heard = [c for c in learning if roles.get(c.speaker or "", "train") == "train"]
    val = [c for c in learning if roles.get(c.speaker or "") == "val"]
    drawn = draw_hours(heard, seconds, spec["negative_hours"], spec["seed"])
    test = [c for c in usable if c.item.startswith(tuple(spec["test_neg"]))]
    moved = moved_to_val(test, spec.get("val_from_test", {}), spec["seed"])
    kept = {c.item for c in test} - {c.item for c in moved}
    files = {
        "train_pos.txt": pos["train"],
        "train_neg.txt": near["train"] + splits.clip_rows(drawn, PUBLIC),
        "val_pos.txt": pos["val"],
        "val_neg.txt": near["val"] + splits.clip_rows(val + moved, PUBLIC),
        "test_neg.txt": splits.clip_rows([c for c in test if c.item in kept], PUBLIC),
    }
    if "hard" not in spec:
        return files
    folder = synth.SETS["hard"]
    families = synth_rows(manifests.get(folder, []), folder, roles)
    held = [corpus.words(t) for t in cfg["synth"]["hard"]["held_out"]]
    patterns = [re.compile(p) for p in spec["hard"]]
    mined = {role: [c for c in clips if is_hard(c, patterns, held)] for role, clips in (("train", heard), ("val", val))}
    for role in ("train", "val"):
        files[f"{role}_hard.txt"] = families[role] + near[role] + splits.clip_rows(mined[role], PUBLIC)
    # val scores val_neg and val_hard together, so a clip in both would count twice among its false accepts.
    counted = {r.item for r in files["val_neg.txt"]}
    files["val_hard.txt"] = [r for r in files["val_hard.txt"] if r.item not in counted]
    return files


def fresh_train_negatives(
    cfg: dict, public: list[corpus.Clip], seconds: dict[str, float], kept: dict[str, list[splits.Row]]
) -> list[splits.Row]:
    """split.negative_hours of the public speech of split.learning drawn with the seed, none saying the word and none
    spoken by a speaker of the val and test negatives kept, so no voice is both learnt and scored."""
    spec, word = cfg["split"], corpus.sounds(cfg["word"])
    held = {r.spk for name in ("val_neg.txt", "test_neg.txt") for r in kept[name]} - {splits.ABSENT}
    pool = [
        c
        for c in public
        if c.item.startswith(tuple(spec["learning"])) and not says_word(c, word) and c.speaker not in held
    ]
    return splits.clip_rows(draw_hours(pool, seconds, spec["negative_hours"], spec["seed"]), PUBLIC)


def speech_commands_files(
    cfg: dict, paths: dict[str, Path], public: list[corpus.Clip] = (), heard_s: dict[str, float] | None = None
) -> tuple[dict[str, list[splits.Row]], dict[str, float]]:
    """A Speech Commands pilot's files and their lengths: the word's clips as positives, each cut at the end of its
    speech; the other words as hard negatives drawn to their counts, train_after more for train once val is drawn;
    val from the corpus's testing list, train from neither of its lists; an earlier version's negatives without
    their TTS clips, train_neg among them unless draw_train_neg draws it anew by fresh_train_negatives over public."""
    spec, word = cfg["split"]["speech_commands"], cfg["word"]
    if not isinstance(word, str):
        raise ValueError(f"word {word!r} is no string: YAML reads yes, no, on and off unquoted as booleans")
    root, reader = paths["raw"] / spec["dir"], ItemReader(paths["raw"])
    held = {n: set((root / f"{n}_list.txt").read_text(encoding="utf-8").split()) for n in ("testing", "validation")}
    found: dict[tuple[str, str], list[str]] = defaultdict(list)
    for folder in sorted(p for p in root.iterdir() if p.is_dir() and not p.name.startswith("_")):
        kind = "pos" if folder.name == word else "hard"
        for f in sorted(folder.glob("*.wav")):
            name = f"{folder.name}/{f.name}"
            if name not in held["validation"]:
                found[("val" if name in held["testing"] else "train", kind)].append(name)
    rng = np.random.default_rng([cfg["split"]["seed"], SPEECH_COMMANDS_STREAM])
    files: dict[str, list[splits.Row]] = {}
    seconds: dict[str, float] = {}
    picked: dict[tuple[str, str], list[str]] = {}
    for (role, kind), names in sorted(found.items()):
        if kind == "hard":
            count = min(spec["hard_clips"][role], len(names))
            names = sorted(rng.choice(names, size=count, replace=False).tolist())
        picked[(role, kind)] = names
    # Drawn after val, so a version without them keeps every draw of its own.
    if more := spec["hard_clips"].get("train_after", 0):
        left = sorted(set(found[("train", "hard")]) - set(picked[("train", "hard")]))
        extra = rng.choice(left, size=min(more, len(left)), replace=False).tolist()
        picked[("train", "hard")] = sorted(picked[("train", "hard")] + extra)
    for (role, kind), names in sorted(picked.items()):
        rows = []
        for name in names:
            item = f"{spec['dir']}/{name}"
            x = reader.read(item)
            length = len(x) / grid.SAMPLE_RATE_HZ
            if kind == "pos" and (end := round(speech_end_s(x, cfg["split"]["end_below_peak_db"]), 3)) < length:
                item, length = cut_item(item, 0.0, end), end
            rows.append(splits.Row(item, name.split("/")[1].split("_nohash_")[0], splits.ABSENT, PUBLIC))
            seconds[item] = length
        files[f"{role}_{kind}.txt"] = rows
    earlier = paths["splits"] / "wake" / spec["negatives_from"]
    files |= {name: [r for r in splits.read_split(earlier / name) if r.origin != SYNTH] for name in NEGATIVES}
    if spec.get("draw_train_neg"):
        files["train_neg.txt"] = fresh_train_negatives(cfg, list(public), heard_s or {}, files)
        seconds |= {r.item: (heard_s or {})[r.item] for r in files["train_neg.txt"]}
    return dict(sorted(files.items())), seconds


def moved_to_val(test: list[corpus.Clip], shares: dict[str, float], seed: int) -> list[corpus.Clip]:
    """The test clips of the speakers drawn with the seed into val, a share of each corpus's speakers taken whole."""
    moved = []
    for prefix, share in shares.items():
        clips = [c for c in test if c.item.startswith(prefix)]
        roles = splits.speaker_roles({c.speaker for c in clips if c.speaker}, {"val": share}, "test", seed)
        moved += [c for c in clips if roles.get(c.speaker or "") == "val"]
    return moved


def is_hard(clip: corpus.Clip, patterns: list[re.Pattern], held: list[list[str]]) -> bool:
    """Whether the clip's words hold a near-miss family and no held-out phrase."""
    said = corpus.words(clip.text or "")
    text = " ".join(said)
    return any(p.search(text) for p in patterns) and not any(corpus.says(said, h) for h in held)


def sentence_units(clips: list[corpus.Clip], items: set[str], dialect: str) -> dict[str, list[int]]:
    """lang_vi unit ids of every clip among items, read in dialect; a text lang_vi refuses, or none, is left out."""
    region = lang_vi.DIALECTS.index(dialect)
    units = {}
    for clip in clips:
        if clip.item not in items or not clip.text:
            continue
        try:
            said = g2p.g2p(normalize(clip.text, region), region)
        except LangError:
            continue
        if said:
            units[clip.item] = said
    return units


def units_stamp(items: set[str], dialect: str) -> dict[str, str]:
    """What a units table depends on: its items, the dialect, and the lang_vi rules and code that read them."""
    rules = hashlib.sha256()
    for source in (lang_vi, g2p, normalize):
        rules.update(Path(inspect.getfile(source)).read_bytes())
    listed = hashlib.sha256("\n".join(sorted(items)).encode("utf-8")).hexdigest()
    return {"items_sha256": listed, "dialect": dialect, "lang_vi_sha256": rules.hexdigest()}


def write_units(
    folder: Path, items: set[str], dialect: str, paths: dict[str, Path], more: list[corpus.Clip] | None = None
) -> Path:
    """folder's UNITS_TABLE: the text of each of items with one and its sentence_units in dialect, so that training and
    scoring read no corpus (KEHOACH 3.11, 3.12); a table of the same units_stamp is kept. more: clips no screening
    lists, as web datasets', with their text."""
    out = folder / UNITS_TABLE
    stamp = units_stamp(items, dialect)
    if out.exists() and json.loads(out.read_text(encoding="utf-8"))["stamp"] == stamp:
        return out
    screened = screen.kept_clips(load_yaml(screen.CONFIG), paths, "speech")
    clips = [c for c in [*screened, *(more or [])] if c.item in items]
    body = {"stamp": stamp, "units": sentence_units(clips, items, dialect), "text": {c.item: c.text for c in clips}}
    out.write_text(json.dumps(body, ensure_ascii=False), encoding="utf-8")
    return out


def units_body(folder: Path, items: set[str], dialect: str) -> dict:
    """folder's UNITS_TABLE, refused when its items, the dialect or lang_vi differ from when it was written."""
    table = folder / UNITS_TABLE
    if not table.exists():
        raise FileNotFoundError(f"{table} is missing: its features step writes it")
    body = json.loads(table.read_text(encoding="utf-8"))
    if body["stamp"] != units_stamp(items, dialect):
        raise ValueError(f"{table} was read from other items, dialect or lang_vi: its features step writes it again")
    return body


def read_units(folder: Path, items: set[str], dialect: str) -> dict[str, list[int]]:
    """The lang_vi units of folder's UNITS_TABLE by item."""
    return units_body(folder, items, dialect)["units"]


def read_texts(folder: Path, items: set[str], dialect: str) -> dict[str, str | None]:
    """The corpus text of folder's UNITS_TABLE by item."""
    return units_body(folder, items, dialect)["text"]


def public_items(folder: Path) -> set[str]:
    """The items of a build that came from a public corpus."""
    items = set()
    for listing in sorted(folder.glob("shard_*.items.jsonl")):
        rows = (json.loads(line) for line in listing.read_text(encoding="utf-8").splitlines())
        items |= {r["item"] for r in rows if r["origin"] == "public"}
    return items


def negatives_note(spec: dict) -> str:
    """SPLIT.md's line on a Speech Commands pilot's negatives, as speech_commands_files takes them."""
    earlier = f"lời nói công khai của `wake/{spec['speech_commands']['negatives_from']}`, không mẩu TTS nào"
    if not spec["speech_commands"].get("draw_train_neg"):
        return f"- `train_neg`, `val_neg`, `test_neg`: {earlier}."
    return (
        f"- `val_neg`, `test_neg`: {earlier}. `train_neg`: {spec['negative_hours']} giờ lời nói rút theo"
        f" seed từ {', '.join(spec['learning'])}, không câu nào đọc ra từ đánh thức, không người nói nào của `val_neg`,"
        " `test_neg`."
    )


def more_hard(pilot: dict) -> str:
    """SPLIT.md's words on the hard negatives drawn for train once val is, none without them."""
    more = pilot["hard_clips"].get("train_after", 0)
    return f", rồi thêm {more} mẩu cho `train` sau khi rút `val`, nên mọi lần rút trước đó giữ nguyên" if more else ""


def notes(cfg: dict, files: dict[str, list[splits.Row]], seconds: dict[str, float]) -> str:
    """SPLIT.md ahead of the checksums: rules, seed, command and each file's size."""
    spec = cfg["split"]
    table = "\n".join(
        f"| `{name}` | {len(rows)} | {splits.hours(rows, seconds):.2f} | {sum(r.origin == SYNTH for r in rows)} |"
        for name, rows in files.items()
    )
    if pilot := spec["speech_commands"]:
        return f"""# wake/{spec["version"]}

Dựng bằng `python -m srpipe.tasks.wake.data split`, seed {spec["seed"]}, mục `split` của `ml/configs/models/wake.yaml`
(KẾ HOẠCH §1.3). Pilot kiểm đường wake trên kho nhiều người nói, từ đánh thức "{cfg["word"]}" của Speech Commands v0.02:

- `train_pos`, `val_pos`: mọi mẩu của từ ấy ở `raw/{pilot["dir"]}`, cắt ở cuối tiếng nói như mọi mẩu dương; `val` lấy từ
  `testing_list.txt`, `train` từ mẩu không nằm ở danh sách nào của bộ, nên người nói tách như bộ tách.
- `train_hard`, `val_hard`: các từ còn lại của bộ, rút theo seed {pilot["hard_clips"]["train"]} và
  {pilot["hard_clips"]["val"]} mẩu{more_hard(pilot)}.
{negatives_note(spec)}

| File | Mẩu | Giờ | Mẩu TTS |
|---|---|---|---|
{table}
"""
    real = (
        f", và mẩu người thật nói từ ấy của kho trích `{spec['real_pos']}` (`raw/speech/{spec['real_pos']}/`), cắt"
        "\n  đúng hai tiếng; kho ấy không có mã người nói nên mẩu chỉ vào `train`"
        if "real_pos" in spec
        else ""
    )
    moved = "".join(
        f"\n- {share:.0%} người nói của {prefix} rời `test_neg` sang `val_neg` trọn vẹn, rút theo seed, để mục tiêu báo"
        " nhầm của\n  `val` dựa trên nhiều lần vượt (KẾ HOẠCH §3.11)."
        for prefix, share in spec.get("val_from_test", {}).items()
    )
    hard = ""
    if "hard" in spec:
        held = ", ".join(f'"{t}"' for t in cfg["synth"]["hard"]["held_out"])
        hard = (
            "\n- `train_hard`, `val_hard` (KẾ HOẠCH §3.11): mẩu TTS có `kept` của `interim/wake/synth_hard`, âm bản"
            " gần âm của\n  `interim/wake/synth_neg`, và câu của kho học có lời khớp một mẫu của `split.hard`; không"
            f" câu nào chứa\n  {held}, để phiên gần âm thu qua board đo được mô hình tổng quát hoá. `val_hard` bỏ"
            " mẩu đã có trong\n  `val_neg`, vì `val` chấm báo nhầm trên cả hai file và mỗi mẩu chỉ được đếm một lần."
        )
    if web := spec.get("app"):
        named = ", ".join(f"`{name}`" for name in web)
        hard += (
            f"\n- Dataset của hệ web {named} (KẾ HOẠCH §3.11, §10.9): mỗi mẩu ở vai của người nói trong"
            " manifest;\n  nói đúng từ đánh thức vào `<vai>_app_pos` (cắt ở cuối tiếng nói), câu gần giống vào"
            " `<vai>_app_hard`, câu\n  khác vào `<vai>_app_neg`, câu có từ ấy lẫn lời khác bị bỏ;"
            " phòng là board thu mẩu."
        )
    return f"""# wake/{spec["version"]}

Dựng bằng `python -m srpipe.tasks.wake.data` (`make splits`), seed {spec["seed"]}, cấu hình mục `split` của
`ml/configs/models/wake.yaml`. Luật ở KẾ HOẠCH §1.3:

- Chỉ mẩu qua sàng lọc (`interim/screen/rejects.tsv`); không âm bản nào có lời đọc như "{cfg["word"]}" theo giọng
  Bắc, dù viết cách nào.
- Dương: mẩu TTS có `kept` của `interim/wake/synth_pos`, cắt bỏ khoảng lặng sau từ (`@0-cuối`){real}; âm bản gần
  âm: của `interim/wake/synth_neg`. Mẩu dương nào cũng chỉ có từ đánh thức và dừng ở âm cuối của nó.
- {spec["val_speakers"]:.0%} người nói VIVOS train và {spec["val_speakers"]:.0%} giọng có sẵn của VieNeu vào `val`
  trọn vẹn, cùng mọi giọng nhân bản từ họ; giọng nhân bản từ kho không có mã người nói chỉ vào `train`.
- `train_neg` rút {spec["negative_hours"]} giờ lời nói ngẫu nhiên từ {", ".join(spec["learning"])}.
- `test_neg` là {", ".join(spec["test_neg"])}: không kho nào đã làm giọng mẫu cho TTS. Đủ 24 giờ khi thêm nền phòng
  thu qua board (E11-T6); `test_pos` cũng chờ bản thu ấy.{moved}{hard}

| File | Mẩu | Giờ | Mẩu TTS |
|---|---|---|---|
{table}
"""


def built_as(out: Path, device_cfg: dict, split_file: Path, repeats: int, dtype: str) -> bool:
    """Whether out holds a finished simulation of split_file with this config, number of passes and features' dtype."""
    if not (out / "manifest.yaml").exists():
        return False
    body = yaml.safe_load((out / "manifest.yaml").read_text(encoding="utf-8"))
    same_split = body["split"]["sha256"] == splits.sha256_of(split_file)
    same_dtype = body.get("dtype", "float32") == dtype
    same_ns = device.same_ns(body)
    return body["config"] == device_cfg and same_split and body.get("repeats", 1) == repeats and same_dtype and same_ns


def _clip_f0(job: tuple[Path, str, float, list[float]]) -> float | None:
    root, item, time_step_s, f0_range_hz = job
    # Praat is the praat extra of pyproject: only this step loads it.
    from srpipe.core import repitch

    hz = repitch.clip_median_hz(ItemReader(root).read(item), time_step_s, tuple(f0_range_hz))
    return None if math.isnan(hz) else round(hz, 2)


def f0_table(folder: Path, roots: dict[str, Path], spec: dict, workers: int) -> Path:
    """folder's F0_TABLE: per item of its build, the median F0 Praat hears in the clean clip, None when it calls no
    frame voiced (KEHOACH 3.11); a table already there is kept."""
    out = folder / F0_TABLE
    if out.exists():
        return out
    origin = {}
    for listing in sorted(folder.glob("shard_*.items.jsonl")):
        for line in listing.read_text(encoding="utf-8").splitlines():
            row = json.loads(line)
            origin[row["item"]] = row["origin"]
    items = sorted(origin)
    jobs = [(roots[device.ROOT_OF[origin[i]]], i, spec["time_step_s"], spec["f0_range_hz"]) for i in items]
    with multiprocessing.get_context("spawn").Pool(workers) as pool:
        hz = pool.map(_clip_f0, jobs, chunksize=64)
    out.write_text(json.dumps(dict(zip(items, hz, strict=True))), encoding="utf-8")
    return out


def session_chain(session: Path, chain_cfg: ChainConfig, mel: Mel) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """device.listen over the microphones of a board session, cut to a common whole number of hops, warmed by a pass
    over the same session first, as a board that has long been running hears it (KEHOACH 3.11)."""
    pcm = device.session_mics(session)
    return device.listen(pcm, chain_cfg, mel, warm=pcm)


def session_kind(kind: str, prompt: str, word: list[tuple[str, ...]]) -> str:
    """A wake session says the configured word (corpus.sounds); one recorded for another word is a negative, and a
    command session whose prompt is the word alone counts as a wake session."""
    said = corpus.sounds(prompt)
    if kind == "cmd" and said == word:
        return "wake"
    return kind if kind != "wake" or corpus.says(said, word) else "neg"


def board_rows(cfg: dict, paths: dict[str, Path]) -> dict[str, list[dict]]:
    """The manifest rows of the sessions eval.board.train gives to train (KEHOACH 1.3, 3.11) by the build they feed:
    BOARD_SET those session_kind calls wake sessions, BOARD_HARD_SET the others; a session missing from the manifest or
    at another pcm_shift than the product's is refused."""
    spec, word = cfg["eval"]["board"], corpus.sounds(cfg["word"])
    wanted = spec.get("train", [])
    if not wanted:
        return {}
    with (paths["manifests"] / spec["manifest"]).open(encoding="utf-8") as f:
        rows = [r for r in csv.DictReader(f) if r["session"] in wanted]
    if missing := sorted(set(wanted) - {r["session"] for r in rows}):
        raise ValueError(f"{', '.join(missing)}: not in {spec['manifest']}")
    if shifts := sorted({r["pcm_shift"] for r in rows} - {str(spec["pcm_shift"])}):
        raise ValueError(f"train sessions at pcm_shift {shifts}; the product keeps {spec['pcm_shift']}")
    saying = {r["session"] for r in rows if session_kind(r["kind"], r["prompt"], word) == "wake"}
    return {
        BOARD_SET: [r for r in rows if r["session"] in saying],
        BOARD_HARD_SET: [r for r in rows if r["session"] not in saying],
    }


def run_items(
    session: str, vad: np.ndarray, x: np.ndarray, offset: int, run_hops: tuple[int, int], below_nat: float | None
) -> list[dict]:
    """The items of a board session's vad runs at offset in its shard (KEHOACH 3.11). A run lasting run_hops' shortest
    to longest, off the recording's last hop and, with below_nat, with its loudest log-mel hop no further than that
    under the median run's, ends where its hangover of HANGOVER_HOPS began, where the board's vad heard the speech
    stop. With below_nat, a longer run or one at the last hop is an ignored item, as it may hold the word; any other
    run gives no item."""
    shortest, longest = run_hops
    runs = device.utterances(vad)
    loudest = [float(x[first : last + 1].max()) for first, last in runs]
    median = float(np.median(loudest)) if runs else 0.0
    items = []
    for k, ((first, last), loud) in enumerate(zip(runs, loudest, strict=True)):
        length, cut = last + 1 - first, last + 1 >= len(vad)
        item = {"item": f"{BOARD}/{session}#{k}", "origin": BOARD, "frame_offset": offset, "n_frames": len(vad)}
        if below_nat is not None and (length > longest or cut):
            items.append(item | {"speech_frames": [first, last + 1], "ignore": True})
        elif shortest <= length <= longest and not cut and (below_nat is None or loud >= median - below_nat):
            items.append(item | {"speech_frames": [first, max(first + 1, last + 1 - HANGOVER_HOPS)]})
    return items


def board_cut(rows: list[dict], board: dict) -> dict:
    """What a board cut is made of besides the device config and dtype: the sessions and their audio, split.board,
    the chain's passes, the vad hangover and listen's utterance rules."""
    return {
        "sessions": [r["session"] for r in rows],
        "audio_sha256": [r["sha256"] for r in rows],
        "board": dict(board),
        "chain": BOARD_CHAIN,
        "hangover_hops": HANGOVER_HOPS,
        "listen_hash": f"0x{listen.HASH:08x}",
    }


def board_built_as(out: Path, device_cfg: dict, rows: list[dict], board: dict, dtype: str) -> bool:
    """Whether out holds the cut of these sessions as board_cut, this device config and dtype make it."""
    if not (out / "manifest.yaml").exists():
        return False
    body = yaml.safe_load((out / "manifest.yaml").read_text(encoding="utf-8"))
    same_cut = all(body.get(k) == v for k, v in board_cut(rows, board).items())
    same_ns = device.same_ns(body)
    return body["config"] == device_cfg and same_cut and body["dtype"] == dtype and same_ns


def cut_board(cfg: dict, paths: dict[str, Path], out: Path, rows: list[dict], positive: bool) -> str:
    """Board sessions as one shard of train's dtype, each through the warmed chain and log-mel of session_chain, its
    vad runs as run_items makes them: the words of sessions saying the wake word when positive, with
    split.board.below_nat, else their runs (KEHOACH 1.3, 3.11)."""
    device_cfg, board = load_device(cfg["features"]), cfg["split"]["board"]
    run_hops = (round(board["min_s"] * HOPS_PER_S), round(board["max_s"] * HOPS_PER_S))
    chain_cfg = ChainConfig(balance_gains=device.load_microphones(device_cfg["microphone"]).gains)
    mel = Mel(MelConfig(**device_cfg["features"]))
    features, items, offset, runs = [], [], 0, 0
    for r in rows:
        _, figures, x = session_chain(paths["raw"] / "device" / r["board"] / r["session"], chain_cfg, mel)
        vad = figures[:, 0].astype(bool)
        items += run_items(r["session"], vad, x, offset, run_hops, board["below_nat"] if positive else None)
        runs += len(device.utterances(vad))
        features.append(x)
        offset += len(x)
    dtype = cfg["simulate"].get("train_dtype", "float32")
    out.mkdir(parents=True, exist_ok=True)
    np.save(out / f"{BOARD_SHARD}.features.npy", np.concatenate(features).astype(dtype))
    lines = "".join(json.dumps(i, ensure_ascii=False) + "\n" for i in items)
    (out / f"{BOARD_SHARD}.items.jsonl").write_text(lines, encoding="utf-8")
    names = [f"{BOARD_SHARD}.features.npy", f"{BOARD_SHARD}.items.jsonl"]
    head = {"config": device_cfg} | board_cut(rows, board) | {"dtype": dtype} | device.heard_ns()
    head["sha256"] = {n: splits.sha256_of(out / n) for n in names}
    (out / "manifest.yaml").write_text(yaml.safe_dump(head, allow_unicode=True, sort_keys=False), encoding="utf-8")
    masked = sum(bool(i.get("ignore")) for i in items)
    kept = len(items) - masked
    return f"{out}: {kept} of {runs} runs of {len(rows)} sessions kept, {masked} masked, {runs - len(items)} left out"


def app_built_as(out: Path, device_cfg: dict, split_file: Path, dtype: str) -> bool:
    """Whether out holds the log-mel of split_file's web clips with this config and features' dtype."""
    if not (out / "manifest.yaml").exists():
        return False
    body = yaml.safe_load((out / "manifest.yaml").read_text(encoding="utf-8"))
    return [body.get("config"), body.get("split"), body.get("dtype")] == [
        device_cfg,
        splits.sha256_of(split_file),
        dtype,
    ]


def cut_app(cfg: dict, paths: dict[str, Path], split_file: Path, out: Path, dtype: str) -> str:
    """A split file of web dataset clips as one shard. A board recorded each after its own chain, so only the product's
    log-mel runs over it, no simulation (KEHOACH 3.11); its speech spans the hops within split.end_below_peak_db of its
    loudest."""
    device_cfg = load_device(cfg["features"])
    mel, reader = Mel(MelConfig(**device_cfg["features"])), ItemReader(paths["raw"])
    features, items, offset = [], [], 0
    for row in splits.read_split(split_file):
        x = reader.read(row.item).astype(np.float32)
        hops = len(x) // grid.HOP_SAMPLES
        stft = Stft()
        heard = [mel.log(stft.analyze(hop)) for hop in x[: hops * grid.HOP_SAMPLES].reshape(hops, grid.HOP_SAMPLES)]
        active = np.flatnonzero(room.active_hops(x, cfg["split"]["end_below_peak_db"]))
        speech = [int(active[0]), int(active[-1]) + 1] if len(active) else [0, hops]
        items.append(
            {"item": row.item, "spk": row.spk, "room": row.room, "origin": row.origin}
            | {"frame_offset": offset, "n_frames": hops, "speech_frames": speech}
        )
        features.append(np.asarray(heard, dtype=np.float32).reshape(hops, mel.cfg.n_bands))
        offset += hops
    out.mkdir(parents=True, exist_ok=True)
    np.save(out / f"{BOARD_SHARD}.features.npy", np.concatenate(features).astype(dtype))
    lines = "".join(json.dumps(i, ensure_ascii=False) + "\n" for i in items)
    (out / f"{BOARD_SHARD}.items.jsonl").write_text(lines, encoding="utf-8")
    names = [f"{BOARD_SHARD}.features.npy", f"{BOARD_SHARD}.items.jsonl"]
    head = {"config": device_cfg, "split": splits.sha256_of(split_file), "dtype": dtype}
    head["sha256"] = {n: splits.sha256_of(out / n) for n in names}
    (out / "manifest.yaml").write_text(yaml.safe_dump(head, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return f"{out}: {len(items)} web clips, {offset} hops"


def simulate(cfg: dict, paths: dict[str, Path]) -> None:
    """Every file of the split through the board simulation into processed/wake/<split>/<file>, smallest first,
    each as many passes as simulate.repeats asks, train's features stored as simulate.train_dtype and the rest in
    float32, no clean samples kept; a file already built the same way is left as it is. Then each file simulate.f0
    lists gets its F0_TABLE, train_neg its UNITS_TABLE when the CTC side task is on, and eval.board.train's sessions
    their cuts, as board_rows sorts them."""
    spec = cfg["simulate"]
    device_cfg = load_device(cfg["features"])
    for split_file in sorted((paths["splits"] / "wake" / spec["split"]).glob("*.txt"), key=lambda f: f.stat().st_size):
        out = paths["processed"] / "wake" / spec["split"] / split_file.stem
        repeats = spec["repeats"].get(split_file.stem, 1)
        dtype = spec.get("train_dtype", "float32") if split_file.stem.startswith("train") else "float32"
        if split_file.stem in APP_SETS:
            done = app_built_as(out, device_cfg, split_file, dtype)
            print(f"{out}: already built" if done else cut_app(cfg, paths, split_file, out, dtype), flush=True)
            continue
        if built_as(out, device_cfg, split_file, repeats, dtype):
            print(f"{out}: already built", flush=True)
            continue
        twins = [d for d in sorted(out.parent.parent.glob(f"*/{split_file.stem}")) if d != out]
        twin = next((d for d in twins if built_as(d, device_cfg, split_file, repeats, dtype)), None)
        if twin is not None:
            print(f"{out}: linked from {device.link_build(twin, out)}", flush=True)
            continue
        out_file = device.build(
            device_cfg,
            split_file,
            paths["raw"],
            paths["interim"],
            out,
            spec["workers"],
            repeats,
            keep_pcm=False,
            dtype=dtype,
        )
        print(out_file)
    roots = {"raw": paths["raw"], "interim": paths["interim"]}
    for name in spec.get("f0", {}).get("sets", []):
        folder = paths["processed"] / "wake" / spec["split"] / name
        print(f0_table(folder, roots, spec["f0"], spec["workers"]), flush=True)
    if cfg["train"].get("aux", {}).get("weight", 0) > 0:
        folder = paths["processed"] / "wake" / spec["split"] / "train_neg"
        print(write_units(folder, public_items(folder), cfg["train"]["aux"]["dialect"], paths), flush=True)
    for name, rows in board_rows(cfg, paths).items():
        out, dtype = paths["processed"] / "wake" / spec["split"] / name, spec.get("train_dtype", "float32")
        twins = [d for d in sorted(out.parent.parent.glob(f"*/{name}")) if d != out]
        twin = next(
            (d for d in twins if rows and board_built_as(d, device_cfg, rows, cfg["split"]["board"], dtype)), None
        )
        if rows and board_built_as(out, device_cfg, rows, cfg["split"]["board"], dtype):
            print(f"{out}: already built", flush=True)
        elif twin is not None:
            print(f"{out}: linked from {device.link_build(twin, out)}", flush=True)
        elif rows:
            print(cut_board(cfg, paths, out, rows, name == BOARD_SET), flush=True)
    if spec.get("noise_hours"):
        simulate_noise(cfg, paths, device_cfg)


def fsd50k_clips(spec: dict, raw: Path) -> dict[str, set[str]]:
    """FSD50K's clips under a Freesound licence of spec['licences'], each its name under raw/ with its classes; a clip
    carrying a class of spec['fsd_exclude'], or whose Freesound id a DNS clip holds, is left out (KEHOACH 3.11)."""
    root = raw / spec["fsd50k"]
    with (root / "FSD50K.ground_truth" / "vocabulary.csv").open(encoding="utf-8") as f:
        vocabulary = {row[1] for row in csv.reader(f)}
    named = set(spec["fsd_exclude"]).union(*(pool.get("fsd50k", []) for pool in spec["pools"]))
    if unknown := sorted(named - vocabulary):
        raise ValueError(f"the noise block names classes FSD50K has not: {unknown}")
    in_dns = {m.group(1) for p in (raw / spec["audioset"]).glob("*.wav") if (m := FREESOUND_ID.search(p.stem))}
    excluded, licences, clips = set(spec["fsd_exclude"]), set(spec["licences"]), {}
    for part, audio in FSD_PARTS.items():
        info = json.loads((root / "FSD50K.metadata" / f"{part}_clips_info_FSD50K.json").read_text(encoding="utf-8"))
        with (root / "FSD50K.ground_truth" / f"{part}.csv").open(encoding="utf-8") as f:
            for row in csv.DictReader(f):
                has = set(row["labels"].split(","))
                if info[row["fname"]]["license"] in licences and not has & excluded and row["fname"] not in in_dns:
                    clips[f"{spec['fsd50k']}/{audio}/{row['fname']}.wav"] = has
    return clips


def noise_pools(spec: dict, raw: Path, rejected: set[str]) -> dict[str, list[str]]:
    """Each pool of the noise block as its clips, names under raw/, sorted: by a file prefix, every file a glob finds
    under a folder, DNS's AudioSet clips by their classes, or FSD50K's clips by theirs (fsd50k_clips); a clip goes to
    the first pool it matches, and neither screening's rejects nor a clip carrying a class of spec['exclude'] goes
    anywhere (KEHOACH 3.11)."""
    folder = raw / spec["audioset"]
    ids = {p.stem for p in folder.glob("*.wav") if corpus.AUDIOSET_ID.fullmatch(p.stem)}
    classes = corpus.audioset_classes(raw / spec["labels"], ids)
    known = set(corpus.audioset_class_names(raw / spec["labels"]).values())
    named = set(spec["exclude"]).union(*(pool.get("labels", []) for pool in spec["pools"]))
    if unknown := sorted(named - known):
        raise ValueError(f"the noise block names classes AudioSet has not: {unknown}")
    fsd = fsd50k_clips(spec, raw) if any("fsd50k" in pool for pool in spec["pools"]) else {}
    excluded, taken, pools = set(spec["exclude"]), set(rejected), {}
    for pool in spec["pools"]:
        if "prefix" in pool:
            start = raw / pool["prefix"]
            found = (str(p.relative_to(raw)) for p in start.parent.glob(f"{start.name}*.wav"))
        elif "dir" in pool:
            found = (str(p.relative_to(raw)) for p in (raw / pool["dir"]).glob(pool.get("glob", "**/*.wav")))
        elif "fsd50k" in pool:
            wanted = set(pool["fsd50k"])
            found = (name for name, has in fsd.items() if has & wanted)
        else:
            wanted = set(pool["labels"])
            found = (f"{spec['audioset']}/{c}.wav" for c, has in classes.items() if has & wanted and not has & excluded)
        pools[pool["name"]] = sorted(name for name in found if name not in taken)
        taken.update(pools[pool["name"]])
    return pools


def frame_levels(path: Path, frame_s: float, full_scale: float) -> tuple[np.ndarray, np.ndarray]:
    """Each whole frame of a recording read a block at a time, its channels averaged: its RMS in dBFS, and the share
    of its samples on the rail in any channel."""
    frame = max(1, round(frame_s * sf.info(path).samplerate))
    levels, rails = [], []
    for block in sf.blocks(path, blocksize=frame * FRAMES_A_BLOCK, dtype="float64", always_2d=True):
        n = len(block) // frame * frame
        mono = block[:n].mean(axis=1).reshape(-1, frame)
        levels.append(10.0 * np.log10(np.mean(mono**2, axis=1) + 1e-20))
        rails.append(np.mean((np.abs(block[:n]) >= full_scale).any(axis=1).reshape(-1, frame), axis=1))
    return (np.concatenate(levels), np.concatenate(rails)) if levels else (np.zeros(0), np.zeros(0))


def sound_spans(levels: np.ndarray, rails: np.ndarray, frame_s: float, cut: dict) -> list[tuple[float, float]]:
    """Seconds of a recording's stretches of sound from its frame levels: a trim keeps one span from its first to its
    last frame within cut['below_peak_db'] of its loudest; a long cut keeps every run of frames above its quiet
    percentile by cut['above_floor_db'], runs closer than cut['gap_s'] joined, in pieces of at most cut['span_s'].
    Each span is padded by cut['pad_s'], and one shorter than cut['min_s'], quieter than cut['silent_dbfs'] at its
    loudest frame, or with more than cut['rail_share'] of its samples on the rail is left out."""
    if not len(levels):
        return []
    if cut["kind"] == "trim":
        loud = np.flatnonzero(levels >= levels.max() - cut["below_peak_db"])
        runs = [(loud[0], loud[-1] + 1)]
    else:
        loud = levels > np.percentile(levels, cut["floor_percentile"]) + cut["above_floor_db"]
        edges = np.flatnonzero(np.diff(np.concatenate([[0], loud.astype(np.int8), [0]])))
        runs, gap = [], round(cut["gap_s"] / frame_s)
        for start, stop in zip(edges[::2], edges[1::2], strict=True):
            if runs and start - runs[-1][1] <= gap:
                runs[-1] = (runs[-1][0], stop)
            else:
                runs.append((start, stop))
    pad, spans = round(cut["pad_s"] / frame_s), []
    for start, stop in runs:
        start, stop = max(0, start - pad), min(len(levels), stop + pad)
        step = round(cut["span_s"] / frame_s) if "span_s" in cut else stop - start
        for first in range(start, stop, step):
            last = min(stop, first + step)
            quiet = levels[first:last].max() < cut["silent_dbfs"]
            if (last - first) * frame_s >= cut["min_s"] and not quiet and rails[first:last].mean() <= cut["rail_share"]:
                spans.append((first * frame_s, last * frame_s))
    return spans


def item_spans(task: tuple[Path, str, dict]) -> list[str]:
    """The items of one recording's sound_spans, <name>@<start>-<end> in seconds."""
    raw, name, cut = task
    levels, rails = frame_levels(raw / name, cut["frame_s"], cut["full_scale"])
    return [f"{name}@{a:.3f}-{b:.3f}" for a, b in sound_spans(levels, rails, cut["frame_s"], cut)]


def span_seconds(item: str) -> float:
    start, _, end = item.partition("@")[2].partition("-")
    return float(end) - float(start)


def cut_pools(pools: dict[str, list[str]], spec: dict, raw: Path) -> dict[str, list[str]]:
    """Each pool whose entry names a cut of spec['cuts'] as the spans of its clips, kept whole otherwise; a pool with
    max_hours keeps its spans in an order drawn by spec['seed'] up to that many hours (KEHOACH 3.11)."""
    entries, tasks = {p["name"]: p for p in spec["pools"]}, []
    if whole := sorted(n for n, e in entries.items() if "max_hours" in e and "cut" not in e):
        raise ValueError(f"pools {whole} cap their hours but keep whole clips: give them a cut")
    for name, items in pools.items():
        if "cut" in entries[name]:
            tasks += [(raw, item, spec["cuts"][entries[name]["cut"]]) for item in items]
    spans = {}
    if tasks:
        with multiprocessing.get_context("spawn").Pool(spec["workers"]) as pool:
            spans = dict(zip((t[1] for t in tasks), pool.map(item_spans, tasks, chunksize=16), strict=True))
    out, rng = {}, np.random.default_rng(spec["seed"])
    for name, items in pools.items():
        kept = [s for item in items for s in spans[item]] if "cut" in entries[name] else list(items)
        if hours := entries[name].get("max_hours"):
            drawn, total = [], 0.0
            for k in rng.permutation(len(kept)):
                if total >= hours * 3600.0:
                    break
                drawn.append(kept[k])
                total += span_seconds(kept[k])
            kept = sorted(drawn)
        out[name] = kept
    return out


def noise_source(item: str) -> str:
    """The recording a noise clip was cut from, a span of it or whole: an AudioSet clip's YouTube id, else the file's
    stem without the '_<n>' DNS gives each segment of one Freesound recording."""
    stem = Path(item.partition("@")[0]).stem
    return stem if corpus.AUDIOSET_ID.fullmatch(stem) else re.sub(r"_\d+$", "", stem)


def noise_roles(paths: dict[str, Path], spec: dict) -> dict[str, str]:
    """The role each recording of the split noise.base names has there; nothing without a base."""
    if not spec.get("base"):
        return {}
    held = spec | {"split": spec["base"]}
    clips = {role: read_noise_split(paths, held, role) for role in ("train", *spec["roles"])}
    return {noise_source(i): role for role, pools in clips.items() for items in pools.values() for i in items}


def noise_split(cfg: dict, paths: dict[str, Path]) -> Path:
    """data/splits/wake/<noise.split>/: each clip of noise_pools as a row of {role}_noise.txt, its source recording as
    the speaker so one recording keeps one role and its pool as the room; roles drawn by noise.seed, but for the
    recordings of the split noise.base names, which keep the role they have there (KEHOACH 3.11)."""
    spec = cfg["noise"]
    pools = cut_pools(noise_pools(spec, paths["raw"], set(screen.rejected(paths["interim"]))), spec, paths["raw"])
    sources = {noise_source(item) for items in pools.values() for item in items}
    roles = noise_roles(paths, spec)
    roles |= splits.speaker_roles(sources - roles.keys(), spec["roles"], "train", spec["seed"])
    files: dict[str, list[splits.Row]] = {f"{role}_noise.txt": [] for role in ("train", *spec["roles"])}
    for pool, items in pools.items():
        for item in items:
            source = noise_source(item)
            files[f"{roles[source]}_noise.txt"].append(splits.Row(item, source, pool, PUBLIC))
    counts = "\n".join(
        f"- {pool}: "
        + ", ".join(f"{name.removesuffix('.txt')} {sum(r.room == pool for r in rows)}" for name, rows in files.items())
        for pool in pools
    )
    notes = (
        f"# wake/{spec['split']}\n\n"
        "Noise alone for the wake (KEHOACH 3.11): python -m srpipe.tasks.wake.data noise-split.\n"
        "Each clip's speaker column is the recording it was cut from, its room column its pool.\n"
        f"Roles {spec['roles']} of the recordings by seed {spec['seed']}, train the rest; screening's rejects\n"
        "and clips labelled with a class of the noise block's exclude list are left out.\n"
        + (f"Recordings of wake/{spec['base']} keep the role they have there.\n" if spec.get("base") else "")
        + (
            "FSD50K clips only under the licences of the noise block, none labelled with a class of its fsd_exclude,\n"
            "none whose Freesound id a DNS clip holds.\n"
            if "fsd50k" in spec
            else ""
        )
        + (
            "A pool with a cut lists <item>@<start>-<end> spans of its recordings by the noise block's cuts;\n"
            "a pool with max_hours keeps that many hours of them, drawn by the seed.\n"
            if "cuts" in spec
            else ""
        )
        + f"\n{counts}\n"
    )
    out = paths["splits"] / "wake" / spec["split"]
    splits.write_version(out, files, notes)
    return out


def read_noise_split(paths: dict[str, Path], spec: dict, role: str) -> dict[str, list[str]]:
    """The clips of one role of the noise split by pool, in the noise block's order of pools."""
    listing = paths["splits"] / "wake" / spec["split"] / f"{role}_noise.txt"
    if not listing.exists():
        raise FileNotFoundError(f"{listing} is missing: run make wake-noise-split")
    rows = splits.read_split(listing)
    return {p["name"]: [r.item for r in rows if r.room == p["name"]] for p in spec["pools"]}


def noise_pilot(cfg: dict, paths: dict[str, Path]) -> Path:
    """cache/listen/wake_<split>/<pool>/: noise.pilot.clips items of train of each pool noise.pilot.pools names, drawn
    by the seed and read as the board simulation reads them, at the grid's rate, each brought to noise.pilot.peak, with
    items.tsv naming them: the owner hears a pool before its split is built on (KEHOACH 3.11)."""
    spec = cfg["noise"]
    pilot, pools = spec["pilot"], read_noise_split(paths, spec, "train")
    reader, rng = ItemReader(paths["raw"]), np.random.default_rng(spec["seed"])
    out = paths["cache"] / "listen" / f"wake_{spec['split']}"
    for name in pilot["pools"]:
        items, folder = pools[name], out / name
        folder.mkdir(parents=True, exist_ok=True)
        lines = []
        for k, i in enumerate(sorted(rng.choice(len(items), min(pilot["clips"], len(items)), replace=False))):
            x = reader.read(items[i])
            x = x * (pilot["peak"] / max(float(np.abs(x).max()), 1e-9))
            sf.write(folder / f"{k:02d}.wav", x.astype(np.float32), grid.SAMPLE_RATE_HZ, subtype="PCM_16")
            lines.append(f"{k:02d}.wav\t{items[i]}\t{len(x) / grid.SAMPLE_RATE_HZ:.2f}")
        (folder / "items.tsv").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return out


NOISE_STREAMS = {"train": 1, "val": 2, "test": 3}  # each role's sessions draw from a stream of their own
NOISE_SETS = ("train_noise", "val_noise")


def set_folder(paths: dict[str, Path], cfg: dict, name: str) -> Path:
    """Where a processed set of cfg lies: a set of noise alone under its noise split, any other under train.split."""
    split = cfg["noise"]["split"] if name in NOISE_SETS else cfg["train"]["split"]
    return paths["processed"] / "wake" / split / name


def simulate_noise(cfg: dict, paths: dict[str, Path], device_cfg: dict) -> None:
    """Each set of simulate.noise_hours as sessions of noise alone of its role's clips, every pool an equal share of
    the hours, into processed/wake/<noise.split>/<set> (KEHOACH 3.11)."""
    spec, sim = cfg["noise"], cfg["simulate"]
    for name, hours in sim.get("noise_hours", {}).items():
        role = name.removesuffix("_noise")
        pools = {pool: items for pool, items in read_noise_split(paths, spec, role).items() if items}
        per_pool = math.ceil(hours * 3600.0 / spec["session_s"] / len(pools))
        dtype = sim.get("train_dtype", "float32") if role == "train" else "float32"
        out = paths["processed"] / "wake" / spec["split"] / name
        stream, workers = NOISE_STREAMS[role], spec["workers"]
        built = device.build_noise(
            device_cfg, spec, pools, stream, per_pool, paths["raw"], paths["interim"], out, workers, dtype
        )
        print(built, flush=True)


def real_positives(cfg: dict, raw: Path) -> dict[str, float]:
    """Items under raw/ of the extract's clips of real voices that say the wake word, however spelled, each cut at the
    end of its speech as the TTS positives are, and their lengths in seconds."""
    folder, word = extract.clips_folder(raw, cfg["split"]["real_pos"]), corpus.sounds(cfg["word"])
    clips = [c for c in extract.read_index(folder) if c["origin"] == PUBLIC and corpus.sounds(c["phrase"]) == word]
    reader, items = ItemReader(raw), {}
    for c in clips:
        item = str((folder / c["file"]).relative_to(raw))
        end = round(speech_end_s(reader.read(item), cfg["split"]["end_below_peak_db"]), 3)
        items[cut_item(item, 0.0, end) if end < c["seconds"] else item] = min(end, c["seconds"])
    return items


def synth_manifests(cfg: dict, interim: Path) -> dict[str, list[dict]]:
    """The synth manifests under interim/wake by folder, positives trimmed at their word's end, hard only when built."""
    manifests = {}
    for folder in (synth.SETS["positives"], synth.SETS["negatives"], synth.SETS["hard"]):
        listing = interim / "wake" / folder / "manifest.yaml"
        if folder == synth.SETS["hard"] and not listing.exists():
            continue
        clips = yaml.safe_load(listing.read_text(encoding="utf-8"))["clips"]
        manifests[folder] = trimmed(clips, folder, cfg, interim) if folder == synth.SETS["positives"] else clips
    return manifests


def cut_split(cfg: dict, paths: dict[str, Path]) -> int:
    screening = load_yaml(screen.CONFIG)
    public = screen.kept_clips(screening, paths, "speech")
    seconds = screen.lengths(screening, paths, "speech")
    if cfg["split"]["speech_commands"]:
        files, lengths = speech_commands_files(cfg, paths, public, seconds)
        seconds |= lengths
    else:
        real = real_positives(cfg, paths["raw"]) if "real_pos" in cfg["split"] else {}
        manifests = synth_manifests(cfg, paths["interim"])
        seconds |= real
        seconds |= {synth_item(f, c): c.get("cut_s", c["seconds"]) for f, clips in manifests.items() for c in clips}
        files = build(cfg, public, seconds, manifests, tuple(real))
        web, lengths = app_files(cfg, paths["raw"])
        files |= web
        seconds |= lengths
    out = paths["splits"] / "wake" / cfg["split"]["version"]
    splits.write_version(out, files, notes(cfg, files, seconds))
    problems = splits.check_version(out)
    print("\n".join(f"{name}: {len(rows)} rows, {splits.hours(rows, seconds):.2f} h" for name, rows in files.items()))
    print("\n".join(problems) or f"{out}: every rule of KEHOACH 1.3 holds")
    return 1 if problems else 0


def join(cfg: dict, paths: dict[str, Path], apps: list[tuple[str, str]], name: str) -> Path:
    """The derived split name (KEHOACH 10.9): the split it names before its +, byte for byte, and the clips of the web
    datasets apps as app_files cuts them, each speaker in one role; refused when name is not the one apps give."""
    base = splits.derived_base(name, apps)
    files, _ = app_files({**cfg, "split": {**cfg["split"], "app": [folder for folder, _ in apps]}}, paths["raw"])
    files, moved = splits.one_role_each(files)
    listed = "".join(f"- `{folder}`: manifest sha256 `{sha}`\n" for folder, sha in apps)
    notes = (
        f"# wake/{name}\n\nDẫn xuất bởi `make wake-join` (KẾ HOẠCH §10.9): mọi file của `wake/{base}` giữ nguyên"
        f" byte, cộng mẩu của các dataset web bật cho “{cfg['word']}”, chia như §3.11; {moved} người nói dời về vai"
        f" chặt nhất họ có. Không commit: dựng lại bằng cùng `APP=`.\n\n{listed}"
    )
    out = paths["splits"] / "wake" / name
    splits.join_version(paths["splits"] / "wake" / base, out, files, notes)
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("step", choices=["split", "noise-split", "noise-pilot", "simulate", "join"])
    parser.add_argument("--set", dest="overrides", action="append", default=[], metavar="KEY=VALUE")
    parser.add_argument("--app", default="", help="join: <name>_v<N>:<manifest sha256>,... of the flagged datasets")
    parser.add_argument("--as", dest="name", default="", help="join: the derived split's name, <base>+<code>")
    args = parser.parse_args(argv)
    cfg, paths = apply_overrides(load_yaml(CONFIG), args.overrides), data_paths()
    if args.step == "join":
        out = join(cfg, paths, splits.parse_apps(args.app), args.name)
        problems = splits.check_version(out)
        print("\n".join(problems) or f"{out}: every rule of KEHOACH 1.3 holds")
        return 1 if problems else 0
    if args.step == "simulate":
        simulate(cfg, paths)
        return 0
    if args.step == "noise-pilot":
        print(noise_pilot(cfg, paths))
        return 0
    if args.step == "noise-split":
        out = noise_split(cfg, paths)
        problems = splits.check_version(out)
        print("\n".join(problems) or f"{out}: every rule of KEHOACH 1.3 holds")
        return 1 if problems else 0
    return cut_split(cfg, paths)


if __name__ == "__main__":
    raise SystemExit(main())
