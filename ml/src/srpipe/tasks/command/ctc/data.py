"""Split command/v<n> (KEHOACH 1.3, 3.12): screened public speech by speaker, each prefix of command_ctc.yaml giving val
and test their shares of its speakers and train the rest; a clip saying an unseen command leaves train and val. core
grows a version by the core phrases' files; join adds the web datasets flagged for commands (KEHOACH 10.9); simulate
runs each file through the board simulation with pitch and cuts the board sessions given to train.
Run: python -m srpipe.tasks.command.ctc.data [split|core|simulate|join]"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import signal
from collections import Counter
from pathlib import Path

import numpy as np
import yaml

from srpipe.core import corpus, extract, screen, splits
from srpipe.core.audio_io import ItemReader, to_float, to_int16
from srpipe.core.config import apply_overrides, data_paths, device_of, load_yaml
from srpipe.dsp.afe.chain import ChainConfig
from srpipe.dsp.spec.mel import Mel, MelConfig
from srpipe.dsp.spec.stft import Stft
from srpipe.generated import grid, listen
from srpipe.scenes import device, room
from srpipe.tasks import command
from srpipe.tasks.command import ctc
from srpipe.tasks.wake.data import NAMED_VOICES, sentence_units, write_units

PUBLIC, SYNTH = "public", "synth"
LEARNING = ("train", "val")
VAL_COMMANDS = "val_commands.txt"  # val's role, never trained on: delta1, delta2
COMMANDS_STREAM = 2  # the draw of VAL_COMMANDS: [seed, COMMANDS_STREAM]
HOURS_STREAM = 4
BOARD = "board"  # under processed/command/<version>, one shard
BOARD_CHAIN = "sittings"  # eval.heard_rows: one chain over a sitting
BOARD_SHARD = "shard_00000"
BOARD_NOTE = "- Phiên thu qua board vào `train` (KẾ HOẠCH §1.3, `eval.board.train` của `command.yaml`): "
HOPS_PER_S = grid.SAMPLE_RATE_HZ / grid.HOP_SAMPLES
APP_SUFFIX = "_app"  # <role>_app.txt: web clips (KEHOACH 10.9)
CORE_FILES = ("train_freed", "train_owner", "train_synth")  # what core adds to its base (KEHOACH 3.12)
CORE_SYNTH = "command/synth_core"  # under interim/, command/synth.py's core step
IMPORTS = "import"  # under raw/ and interim/screen/ (KEHOACH 10.9)


def unseen_phrases(unseen: list[str], commands: dict) -> dict[str, list[str]]:
    """The syllables of each unseen command, by its text."""
    texts = {c["id"]: c["text"] for c in commands["commands"]}
    if missing := [i for i in unseen if i not in texts]:
        raise ValueError(f"unseen commands {missing} are not in {command.COMMANDS.name}")
    return {texts[i]: corpus.words(texts[i]) for i in unseen}


def roles_of(clips: list[corpus.Clip], spec: dict) -> dict[str, str]:
    """The role of every clip by its corpus prefix and speaker; a prefix without shares is all train."""
    roles: dict[str, str] = {}
    for prefix, shares in spec["corpora"].items():
        mine = [c for c in clips if c.item.startswith(prefix)]
        speakers = {c.speaker for c in mine if c.speaker}
        if shares and not all(c.speaker for c in mine):
            raise ValueError(f"{prefix}: shares need a speaker on every clip")
        by_speaker = splits.speaker_roles(speakers, shares, "train", spec["seed"]) if shares else {}
        roles |= {c.item: by_speaker.get(c.speaker or "", "train") for c in mine}
    return roles


def build(spec: dict, clips: list[corpus.Clip], unseen: dict[str, list[str]]) -> tuple[dict, dict[str, int]]:
    """Every split file as rows, train one file per corpus so none grows past what a reader opens at once, and how
    many clips of each unseen command left learning."""
    roles = roles_of(clips, spec)
    dropped = dict.fromkeys(unseen, 0)
    files: dict[str, list[splits.Row]] = {}
    for c in clips:
        if c.item not in roles:
            continue
        role = roles[c.item]
        said = corpus.words(c.text or "")
        heard = [text for text, phrase in unseen.items() if corpus.says(said, phrase)]
        if role in LEARNING and heard:
            for text in heard:
                dropped[text] += 1
            continue
        name = f"train_{c.item.split('/')[1]}.txt" if role == "train" else f"{role}.txt"
        files.setdefault(name, []).extend(splits.clip_rows([c], PUBLIC))
    return dict(sorted(files.items())), dropped


def command_rows(spec: dict, raw: Path, learned: list[dict]) -> list[splits.Row]:
    """VAL_COMMANDS: spec's per_command clips of the extract it names for the text of each learned command, drawn with
    the split's seed among those whose checker heard just that text: real voices saying the commands, which training
    never reads, to choose delta1 and delta2 on (KEHOACH 1.3, 3.12)."""
    index = extract.read_index(raw / "speech" / spec["extract"])
    rng = np.random.default_rng([spec["seed"], COMMANDS_STREAM])
    rows = []
    real = [r for r in index if r["origin"] == PUBLIC]
    for c in learned:
        said = [r for r in real if r["phrase"] == c["text"] and corpus.words(r["heard"]) == corpus.words(c["text"])]
        picks = sorted(rng.choice(len(said), min(spec["per_command"], len(said)), replace=False)) if said else []
        rows += [
            splits.Row(f"speech/{spec['extract']}/{said[k]['file']}", splits.ABSENT, splits.ABSENT, PUBLIC)
            for k in picks
        ]
    return rows


def source_words(spec: dict, raw: Path, rows: list[splits.Row]) -> set[tuple[str, ...]]:
    """The words of the whole sentence each VAL_COMMANDS row was cut from, as the extract's index records it."""
    index = {f"speech/{spec['extract']}/{r['file']}": r for r in extract.read_index(raw / "speech" / spec["extract"])}
    return {tuple(corpus.words(index[r.item]["text"])) for r in rows}


def without_sources(files: dict, text_of: dict[str, str | None], held: set[tuple[str, ...]]) -> tuple[dict, int]:
    """The files with every train row whose whole text is one of held left out, and how many left (KEHOACH 1.3)."""
    out, left = {}, 0
    for name, rows in files.items():
        kept = rows
        if name.startswith("train_"):
            kept = [r for r in rows if tuple(corpus.words(text_of.get(r.item) or "")) not in held]
            left += len(rows) - len(kept)
        out[name] = kept
    return out, left


def capped(files: dict, seconds: dict[str, float], spec: dict) -> dict:
    """The files with each train file of a corpus under an hours cap drawn down to it, rows in a seeded order until
    their length passes the cap, then back in listing order."""
    out = dict(files)
    for prefix, hours in spec["hours"].items():
        name = f"train_{prefix.strip('/').split('/')[1]}.txt"
        rows = files[name]
        order = np.random.default_rng([spec["seed"], HOURS_STREAM]).permutation(len(rows))
        total, taken = 0.0, []
        for k in order:
            if total >= hours * splits.SECONDS_PER_HOUR:
                break
            taken.append(k)
            total += seconds[rows[k].item]
        out[name] = [rows[k] for k in sorted(taken)]
    return out


def notes(
    spec: dict, files: dict, dropped: dict[str, int], seconds: dict[str, float], sessions: list[str], sourced: int = 0
) -> str:
    """SPLIT.md ahead of the checksums: rules, seed, command, the board sessions given to train and each file's size."""
    speakers = {name: len({r.spk for r in rows} - {splits.ABSENT}) for name, rows in files.items()}
    table = "\n".join(
        f"| `{name}` | {len(rows)} | {splits.hours(rows, seconds):.2f} | {speakers[name]} |"
        for name, rows in files.items()
    )
    shares = "\n".join(f"  - `{prefix}`: {shares or 'chỉ train'}" for prefix, shares in spec["corpora"].items())
    gone = ", ".join(f'"{text}" {count} mẩu' for text, count in dropped.items())
    on_board = (
        f"{BOARD_NOTE}{', '.join(sessions)}; cắt như Cửa 3, giữ câu từ {board['min_s']} đến {board['max_s']} s, "
        f"shard lặp {board['repeat']} lần trong thứ tự shard.\n"
        if (board := spec.get("board"))
        else ""
    )
    tuned = (
        f"- `{VAL_COMMANDS}`: tới {commands['per_command']} mẩu mỗi lệnh đã học của kho trích `{commands['extract']}`, "
        "người thật nói đúng lời lệnh, rút theo seed; không học, chỉ để chọn δ₁, δ₂ (KẾ HOẠCH §1.3, §3.12). Câu nguồn "
        f"của các mẩu ấy, khớp theo lời cả câu, không vào `train`: bỏ {sourced} mẩu.\n"
        if (commands := spec.get("commands"))
        else ""
    )
    return f"""# command/{spec["version"]}

Dựng bằng `python -m srpipe.tasks.command.ctc.data` (`make splits`), seed {spec["seed"]}, cấu hình mục `split` của
`ml/configs/models/command_ctc.yaml` và `unseen` của `ml/configs/models/command.yaml`. Luật ở KẾ HOẠCH §1.3:

- Chỉ mẩu qua sàng lọc (`interim/screen/rejects.tsv`).
- Theo người nói: mỗi kho trao cho `val` và `test` phần người nói của nó, còn lại vào `train`; kho không có mã người
  nói chỉ vào `train`.
{shares}
- Lệnh chưa học (E11-T13) không có trong `train` và `val`: bỏ {gone} có lời chứa lệnh ấy. Ở `test` thì giữ.
- Kho có trần giờ chỉ giữ phần rút theo seed tới trần: {spec["hours"] or "không kho nào"}.
- `train` chia một file mỗi kho; vai của file là phần tên trước dấu `_` đầu tiên.
{on_board}{tuned}
| File | Mẩu | Giờ | Người nói |
|---|---|---|---|
{table}
"""


def options_of(cfg: dict, split_file: Path) -> dict:
    """How a file of the split is simulated: every file cut as simulate.cut asks (KEHOACH 1.2), train at
    simulate.speeds and stored as simulate.train_dtype, val and test at speed one and in float32; a file core added
    split.core.rooms times over."""
    spec = cfg["simulate"]
    cut = spec.get("cut", "pads")
    if splits.role_of(split_file.name) != "train":
        return {"speeds": (), "dtype": "float32", "cut": cut}
    rooms = {"repeats": cfg["split"]["core"]["rooms"][split_file.stem]} if split_file.stem in CORE_FILES else {}
    return {"speeds": tuple(spec.get("speeds", ())), "dtype": spec.get("train_dtype", "float32"), "cut": cut} | rooms


def built_as(out: Path, device_cfg: dict, split_file: Path, options: dict) -> bool:
    """Whether out holds a finished simulation of split_file with this config and these options of options_of."""
    if not (out / "manifest.yaml").exists():
        return False
    body = yaml.safe_load((out / "manifest.yaml").read_text(encoding="utf-8"))
    same_split = body["split"]["sha256"] == splits.sha256_of(split_file)
    same_options = (
        body.get("speeds", []) == list(options["speeds"])
        and body.get("dtype", "float32") == options["dtype"]
        and body.get("cut", "pads") == options["cut"]
        and body.get("repeats", 1) == options.get("repeats", 1)
        and all(body.get(k) == v for k, v in device.cut_marks(options["cut"]).items())
    )
    same_chip = body.get("chip") == device.heard_chip(device_cfg, pitch=True).get("chip")
    same_ns = device.same_ns(body)
    return body["config"] == device_cfg and same_split and same_options and same_chip and same_ns


def split_board_sessions(folder: Path) -> list[str]:
    """The board sessions the SPLIT.md of a split folder says were cut into train, none for a split without them: a
    run's config does not carry them, its split does (KEHOACH 6.3)."""
    for line in (folder / "SPLIT.md").read_text(encoding="utf-8").splitlines():
        if line.startswith(BOARD_NOTE):
            return line.removeprefix(BOARD_NOTE).split(";", 1)[0].split(", ")
    return []


def board_rows(paths: dict) -> list[dict]:
    """The manifest rows of the board sessions Gate 3's spec gives to train (KEHOACH 1.3); a session at another
    pcm_shift than the product's, or whose prompt says an unseen command, is refused."""
    branch = load_yaml(command.CONFIG)
    spec = branch["eval"]["board"]
    wanted = spec.get("train", [])
    with (paths["manifests"] / spec["manifest"]).open(encoding="utf-8") as f:
        rows = [r for r in csv.DictReader(f) if r["session"] in wanted]
    if missing := sorted(set(wanted) - {r["session"] for r in rows}):
        raise ValueError(f"{', '.join(missing)}: not in {spec['manifest']}")
    if shifts := sorted({r["pcm_shift"] for r in rows} - {str(spec["pcm_shift"])}):
        raise ValueError(f"train sessions at pcm_shift {shifts}; the product keeps {spec['pcm_shift']}")
    unseen = unseen_phrases(branch["unseen"], json.loads(command.COMMANDS.read_text(encoding="utf-8"))).values()
    if heard := [r["session"] for r in rows if any(corpus.says(corpus.words(r["prompt"]), p) for p in unseen)]:
        raise ValueError(f"{', '.join(heard)}: say a command no learning role may hear (unseen, KEHOACH 1.3)")
    return rows


def board_cut(board: dict) -> dict:
    """What of split.board shapes the cut; repeat only weighs it in training."""
    return {"min_s": board["min_s"], "max_s": board["max_s"]}


def board_built_as(out: Path, device_cfg: dict, rows: list[dict], board: dict) -> bool:
    """Whether out holds the cut of these sessions with this device config and this split.board."""
    if not (out / "manifest.yaml").exists():
        return False
    body = yaml.safe_load((out / "manifest.yaml").read_text(encoding="utf-8"))
    same_sessions = body["sessions"] == [r["session"] for r in rows]
    same_rule = body.get("listen_hash") == f"0x{listen.HASH:08x}" and body.get("chain") == BOARD_CHAIN
    same_chip = body.get("chip") == device.heard_chip(device_cfg, pitch=True).get("chip")
    same_ns = device.same_ns(body)
    same_cut = body["config"] == device_cfg and same_sessions and body["board"] == board_cut(board)
    return same_cut and same_rule and same_chip and same_ns


def cut_board(cfg: dict, paths: dict, out: Path) -> str:
    """The board sessions given to train as one shard in train's dtype: each utterance whose vad run lasts
    split.board's min_s to max_s, as its Gate 3 command window of log-mel and pitch, its session's prompt its text.
    Only windows that hold exactly one utterance of eval.said_alone, held by no other window and itself lasting
    min_s to max_s, are kept and named by its index: the chain run over the sitting also opens windows on breaths and
    splits or joins utterances."""
    # Gate 3 reads a session beside the nets that score it, which need torch; only the board cut pays for that.
    from srpipe.tasks.command import eval as gate

    board, rows = cfg["split"]["board"], board_rows(paths)
    device_cfg = device_of(cfg)
    n_bands = device_cfg["features"]["n_bands"]
    chain_cfg = ChainConfig(balance_gains=device.load_microphones(device_cfg["microphone"]).gains)
    mel = Mel(MelConfig(**device_cfg["features"]))
    shortest, longest = (round(board[k] * HOPS_PER_S) for k in ("min_s", "max_s"))
    items, mels, pitches, offset, dropped, unowned, said = [], [], [], 0, 0, 0, {}
    for r, _clean, vad, features, pitch in gate.heard_rows(cfg, rows, paths):
        spans = device.utterances(vad)
        windows = gate.ctc_windows(features, pitch, spans) if spans else []
        alone = gate.said_alone(r, paths, chain_cfg, mel)
        said[r["session"]] = len(alone)
        owned = gate.owners(spans, alone)
        held = Counter(k for o in owned for k in o)
        for (first, last), (start, _), x, o in zip(spans, device.command_cut(spans), windows, owned, strict=True):
            if len(o) != 1 or held[o[0]] != 1:
                unowned += 1
                continue
            lasting = (last + 1 - first, alone[o[0]][1] + 1 - alone[o[0]][0])
            if not all(shortest <= n <= longest for n in lasting):
                dropped += 1
                continue
            items.append(
                {
                    "item": f"{BOARD}/{r['session']}#{o[0]}",
                    "text": r["prompt"],
                    "frame_offset": offset,
                    "n_frames": len(x),
                    "speech_frames": [first - start, last + 1 - start],
                }
            )
            mels.append(x[:, :n_bands])
            pitches.append(x[:, n_bands:])
            offset += len(x)
    dtype = cfg["simulate"].get("train_dtype", "float32")
    out.mkdir(parents=True, exist_ok=True)
    np.save(out / f"{BOARD_SHARD}.features.npy", np.concatenate(mels).astype(dtype))
    np.save(out / f"{BOARD_SHARD}.pitch.npy", np.concatenate(pitches).astype(dtype))
    lines = "".join(json.dumps(i, ensure_ascii=False) + "\n" for i in items)
    (out / f"{BOARD_SHARD}.items.jsonl").write_text(lines, encoding="utf-8")
    names = [f"{BOARD_SHARD}{s}" for s in (".features.npy", ".pitch.npy", ".items.jsonl")]
    head = {
        "pitch": True,
        **device.heard_chip(device_cfg, pitch=True),
        **device.heard_ns(),
        "config": device_cfg,
        "sessions": [r["session"] for r in rows],
        "board": board_cut(board),
        "listen_hash": f"0x{listen.HASH:08x}",
        "chain": BOARD_CHAIN,
        "said": said,
        "dtype": dtype,
        "sha256": {n: hashlib.sha256((out / n).read_bytes()).hexdigest() for n in names},
    }
    (out / "manifest.yaml").write_text(yaml.safe_dump(head, allow_unicode=True, sort_keys=False), encoding="utf-8")
    held_apart = f"{dropped} outside {board['min_s']}-{board['max_s']} s, {unowned} not one utterance alone"
    return f"{out}: {len(items)} utterances of {len(rows)} sessions, {held_apart}"


def board_units(folder: Path, dialect: str, noise: list[str]) -> dict[str, list[int]]:
    """lang_vi unit ids of every item of a board cut, its session's prompt read in dialect, but the <session>#<run>
    utterances noise names; a name that is no utterance of its session, kept or not, is refused."""
    items = [
        json.loads(line) for f in sorted(folder.glob("*.items.jsonl")) for line in f.read_text("utf-8").splitlines()
    ]
    said = yaml.safe_load((folder / "manifest.yaml").read_text(encoding="utf-8"))["said"]
    runs = {f"{session}#{k}" for session, n in said.items() for k in range(n)}
    if absent := sorted(set(noise) - runs):
        raise ValueError(f"{', '.join(absent)}: not utterances of the board cut {folder}")
    said = [i for i in items if i["item"].removeprefix(f"{BOARD}/") not in noise]
    return sentence_units([corpus.Clip(i["item"], None, i["text"]) for i in said], {i["item"] for i in said}, dialect)


def is_app(split_file: Path) -> bool:
    """Whether a split file holds web dataset clips, which a board recorded and no simulation runs over."""
    return split_file.stem.endswith(APP_SUFFIX)


def web_clips(raw: Path, folders: list[str]) -> tuple[list[tuple[dict, str, str]], int]:
    """Each clip of the web datasets in folders as app-split cuts them (KEHOACH 10.9): its dataset row, item and text;
    and how many long recordings without word times gave none."""
    spec = load_yaml(screen.CONFIG)["app"]
    clips, uncut = [], 0
    for folder in folders:
        for row in corpus.app_rows(raw / "app" / f"{folder}.tsv"):
            cut = corpus.app_clips(row, spec)
            uncut += not cut
            clips += [(row, item, text) for item, text in cut]
    return clips, uncut


def web_texts(raw: Path, items: set[str]) -> list[corpus.Clip]:
    """The text of every web dataset clip among items, read from its dataset's tsv as join cut it."""
    folders = sorted({item.split("/")[1] for item in items if item.startswith("app/")})
    clips, _ = web_clips(raw, folders)
    return [corpus.Clip(item, row["speaker"], text) for row, item, text in clips if item in items]


def join(cfg: dict, paths: dict, apps: list[tuple[str, str]], name: str) -> Path:
    """The derived split name (KEHOACH 10.9): the version it names before its +, byte for byte, and in <role>_app.txt
    the clips of the web datasets apps, each in the strictest role its speaker holds in their manifests; words the asr
    service heard and nobody edited only in train, a clip saying an unseen command out of train and val (KEHOACH 1.3).
    Refused when name is not the one apps give."""
    base = splits.derived_base(name, apps)
    clips, uncut = web_clips(paths["raw"], [folder for folder, _ in apps])
    files: dict[str, list[splits.Row]] = {}
    seconds, said = {}, {}
    for row, item, text in clips:
        if row["source"] not in splits.APP_ORIGINS:
            raise ValueError(f"{item}: source {row['source']!r} is none of {sorted(splits.APP_ORIGINS)}")
        kept = splits.Row(item, row["speaker"], row.get("room") or splits.ABSENT, splits.APP_ORIGINS[row["source"]])
        files.setdefault(f"{row['role'].lower()}{APP_SUFFIX}.txt", []).append(kept)
        seconds[item] = splits.clip_seconds(item, row["seconds"])
        said[item] = (corpus.words(text), row["text_source"] == splits.UNEDITED)
    files, moved = splits.one_role_each(files)
    listed = json.loads(command.COMMANDS.read_text(encoding="utf-8"))
    unseen = list(unseen_phrases(load_yaml(command.CONFIG)["unseen"], listed).values())
    joined: dict[str, list[splits.Row]] = {}
    unedited = heard = 0
    for file, rows in files.items():
        role = splits.role_of(file)
        for r in rows:
            words, asr = said[r.item]
            if asr and role != "train":
                unedited += 1
            elif role in LEARNING and any(corpus.says(words, phrase) for phrase in unseen):
                heard += 1
            else:
                joined.setdefault(file, []).append(r)
    table = "\n".join(
        f"| `{file}` | {len(rows)} | {splits.hours(rows, seconds):.2f} | {len({r.spk for r in rows})} |"
        for file, rows in joined.items()
    )
    datasets = "".join(f"- `{folder}`: manifest sha256 `{sha}`\n" for folder, sha in apps)
    notes = (
        f"# command/{name}\n\nDẫn xuất bởi `make ctc-join` (KẾ HOẠCH §10.9): mọi file của `command/{base}` giữ nguyên"
        " byte, cộng mẩu của các dataset web bật cho Lệnh, mỗi mẩu ở vai người nói của nó trong manifest; bản thu dài"
        f" cắt theo mốc từng từ như `app-split`, bỏ {uncut} bản thu dài không có mốc. {moved} người nói dời về vai chặt"
        f" nhất họ có; bỏ {unedited} mẩu chữ ASR chưa sửa ngoài `train` và {heard} mẩu nói lệnh chưa học ở `train`,"
        f" `val`. Không commit: dựng lại bằng cùng `APP=`.\n\n| File | Mẩu | Giờ | Người nói |\n|---|---|---|---|\n"
        f"{table}\n\n{datasets}"
    )
    out = paths["splits"] / "command" / name
    splits.join_version(paths["splits"] / "command" / base, out, joined, notes)
    return out


def core_voice(clip: dict) -> str:
    """The person a clip of the core step sounds like: its preset, the named speaker it was cloned from, or ABSENT."""
    if clip["id"].startswith("preset_"):
        return f"{clip['engine']}_{'_'.join(clip['id'].split('_')[:2])}"
    return clip["speaker"] if clip["speaker"].startswith(NAMED_VOICES) else splits.ABSENT


def synth_clips(interim: Path) -> list[tuple[corpus.Clip, float]]:
    """Each clip the core step kept, by its item under interim/, with its voice and the phrase it says; its seconds."""
    body = yaml.safe_load((interim / CORE_SYNTH / "manifest.yaml").read_text(encoding="utf-8"))
    return [
        (corpus.Clip(f"{CORE_SYNTH}/{c['engine']}/{c['id']}.wav", core_voice(c), c["say"]), c["seconds"])
        for c in body["clips"]
        if c["kept"]
    ]


def owner_clips(spec: dict, paths: dict) -> list[tuple[corpus.Clip, float]]:
    """Each clip of the import split.core.owner that screening kept, but those of the recordings held_out names by
    <recording>_<take>.wav (KEHOACH 1.3); its seconds."""
    with (paths["interim"] / "screen" / IMPORTS / f"{spec['owner']}.tsv").open(encoding="utf-8", newline="") as f:
        kept = {r["item"]: float(r["seconds"]) for r in csv.DictReader(f, delimiter="\t") if not r["reason"]}
    said = [c for c in corpus.clips(paths["raw"], IMPORTS, spec["owner"], {"layout": "import"}) if c.item in kept]
    recordings = {c.item: Path(c.item).stem.rpartition("_")[0] for c in said}
    if absent := sorted(set(spec["held_out"]) - set(recordings.values())):
        raise ValueError(f"{', '.join(absent)}: no recordings of {IMPORTS}/{spec['owner']}")
    return [(c, kept[c.item]) for c in said if recordings[c.item] not in spec["held_out"]]


def freed_clips(spec: dict, clips: list[corpus.Clip], freed: dict[str, list[str]], held: set[str]) -> list[corpus.Clip]:
    """The clips that say a command of freed, by speakers the split gives to train, and are in none of held: what a
    base left out while the command was unseen."""
    roles = roles_of(clips, spec)
    said = [c for c in clips if roles.get(c.item) == "train" and c.item not in held]
    return [c for c in said if any(corpus.says(corpus.words(c.text or ""), phrase) for phrase in freed.values())]


def grow(cfg: dict, paths: dict) -> Path:
    """split.version made of split.core.base, every file of it byte for byte, and CORE_FILES: the public clips freed,
    the owner's own recordings and the core step's TTS clips, all train (KEHOACH 1.3, 3.12)."""
    spec, screening = cfg["split"], load_yaml(screen.CONFIG)
    core = spec["core"]
    base = paths["splits"] / "command" / core["base"]
    held = {r.item for f in base.glob("*.txt") for r in splits.read_split(f)}
    listed = json.loads(command.COMMANDS.read_text(encoding="utf-8"))
    freed = freed_clips(
        spec, screen.kept_clips(screening, paths, "speech"), unseen_phrases(core["freed"], listed), held
    )
    lengths = screen.lengths(screening, paths, "speech")
    owner, synth = owner_clips(core, paths), synth_clips(paths["interim"])
    seconds = {c.item: lengths[c.item] for c in freed} | {c.item: s for c, s in owner + synth}
    files = {
        "train_freed.txt": splits.clip_rows(freed, PUBLIC),
        "train_owner.txt": splits.clip_rows([c for c, _ in owner], PUBLIC),
        "train_synth.txt": splits.clip_rows([c for c, _ in synth], SYNTH),
    }
    speakers = {name: len({r.spk for r in rows} - {splits.ABSENT}) for name, rows in files.items()}
    table = "\n".join(
        f"| `{name}` | {len(rows)} | {splits.hours(rows, seconds):.2f} | {speakers[name]} |"
        for name, rows in files.items()
    )
    sessions = ", ".join(split_board_sessions(base))
    notes = f"""# command/{spec["version"]}

Dựng bằng `make ctc-core-split` (KẾ HOẠCH §1.3, §3.12), mục `split.core` của `ml/configs/models/command_ctc.yaml`:
mọi file của `command/{core["base"]}` giữ nguyên byte, luật của chúng ở `SPLIT.md` của bản ấy, cộng ba file chỉ vào
`train`:

- `train_freed.txt`: mẩu kho công khai mà bản gốc loại vì nói lệnh lúc ấy chưa học ({", ".join(core["freed"])}), chỉ
  của người nói bản gốc giao cho `train`.
- `train_owner.txt`: bản thu không qua board của người dùng thật, kho `raw/import/{core["owner"]}`, trừ các bản giữ
  lại để chấm: {", ".join(core["held_out"])}.
- `train_synth.txt`: mẩu TTS giữ lại ở `interim/{CORE_SYNTH}/manifest.yaml`.
{BOARD_NOTE}{sessions}; cắt như bản gốc.

| File | Mẩu | Giờ | Người nói |
|---|---|---|---|
{table}
"""
    out = paths["splits"] / "command" / spec["version"]
    splits.join_version(base, out, files, notes)
    print("\n".join(f"{name}: {len(rows)} rows, {splits.hours(rows, seconds):.2f} h" for name, rows in files.items()))
    return out


def core_texts(cfg: dict, paths: dict, items: set[str]) -> list[corpus.Clip]:
    """The text of every clip core added among items, which no screening of raw/speech lists."""
    core = cfg["split"].get("core")
    if not core or not any(i.startswith((f"{IMPORTS}/", f"{CORE_SYNTH}/")) for i in items):
        return []
    said = [c for c, _ in owner_clips(core, paths) + synth_clips(paths["interim"])]
    return [c for c in said if c.item in items]


def app_built_as(out: Path, device_cfg: dict, split_file: Path, dtype: str) -> bool:
    """Whether out holds cut_app's log-mel and pitch of split_file with this config, chip and dtype."""
    if not (out / "manifest.yaml").exists():
        return False
    body = yaml.safe_load((out / "manifest.yaml").read_text(encoding="utf-8"))
    held = [body.get("config"), body.get("split"), body.get("dtype"), body.get("chip")]
    return held == [
        device_cfg,
        splits.sha256_of(split_file),
        dtype,
        device.heard_chip(device_cfg, pitch=True).get("chip"),
    ]


def cut_app(cfg: dict, paths: dict, split_file: Path, out: Path, dtype: str) -> str:
    """A split file of web dataset clips as one shard: a board recorded each after its own chain, so only the product's
    log-mel and pitch run over it, no simulation (KEHOACH 3.12); its speech the hops within simulate.app_below_peak_db
    of its loudest, the lead its window holds."""
    device_cfg = device_of(cfg)
    mel, reader, pitch = (
        Mel(MelConfig(**device_cfg["features"])),
        ItemReader(paths["raw"]),
        device.pitch_of(device_cfg["pitch"]),
    )
    mels, pitches, items, offset = [], [], [], 0
    for row in splits.read_split(split_file):
        whole = to_int16(reader.read(row.item))
        hops = len(whole) // grid.HOP_SAMPLES
        clean = whole[: hops * grid.HOP_SAMPLES]
        stft = Stft()
        heard = [mel.log(stft.analyze(to_float(hop))) for hop in clean.reshape(hops, grid.HOP_SAMPLES)]
        mels.append(np.asarray(heard, dtype=np.float32).reshape(hops, mel.cfg.n_bands))
        pitches.append(pitch(clean))
        active = np.flatnonzero(room.active_hops(to_float(clean), cfg["simulate"]["app_below_peak_db"]))
        speech = [int(active[0]), int(active[-1]) + 1] if len(active) else [0, hops]
        items.append(
            {"item": row.item, "spk": row.spk, "room": row.room, "origin": row.origin}
            | {"frame_offset": offset, "n_frames": hops, "speech_frames": speech}
        )
        offset += hops
    out.mkdir(parents=True, exist_ok=True)
    np.save(out / f"{BOARD_SHARD}.features.npy", np.concatenate(mels).astype(dtype))
    np.save(out / f"{BOARD_SHARD}.pitch.npy", np.concatenate(pitches).astype(dtype))
    (out / f"{BOARD_SHARD}.items.jsonl").write_text(
        "".join(json.dumps(i, ensure_ascii=False) + "\n" for i in items), "utf-8"
    )
    names = [f"{BOARD_SHARD}{s}" for s in (".features.npy", ".pitch.npy", ".items.jsonl")]
    head = {"pitch": True, **device.heard_chip(device_cfg, pitch=True), "config": device_cfg}
    head |= {
        "split": splits.sha256_of(split_file),
        "dtype": dtype,
        "sha256": {n: splits.sha256_of(out / n) for n in names},
    }
    (out / "manifest.yaml").write_text(yaml.safe_dump(head, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return f"{out}: {len(items)} web clips, {offset} hops"


def unbuilt(cfg: dict, paths: dict) -> list[Path]:
    """Every file's processed folder that is missing, unfinished, or simulated with another device config or other
    options than cfg now asks: features of a board the simulation no longer is; with split.board, its cut too."""
    device_cfg = device_of(cfg)
    folder = paths["splits"] / "command" / cfg["split"]["version"]
    outs = {f: paths["processed"] / "command" / cfg["split"]["version"] / f.stem for f in sorted(folder.glob("*.txt"))}
    stale = [out for f, out in outs.items() if not current(out, device_cfg, f, cfg)]
    if board := cfg["split"].get("board"):
        out = paths["processed"] / "command" / cfg["split"]["version"] / BOARD
        stale += [] if board_built_as(out, device_cfg, board_rows(paths), board) else [out]
    return stale


def current(out: Path, device_cfg: dict, split_file: Path, cfg: dict) -> bool:
    """Whether out holds split_file built as cfg asks: cut_app for web clips, else the simulation of options_of."""
    options = options_of(cfg, split_file)
    if is_app(split_file):
        return app_built_as(out, device_cfg, split_file, options["dtype"])
    return built_as(out, device_cfg, split_file, options)


def simulate(cfg: dict, paths: dict) -> None:
    """Every file of the split into processed/command/<version>/<file>, smallest first, with pitch and without the
    clean samples, train's items each spoken at a speed of simulate.speeds and stored as simulate.train_dtype; with
    simulate.mel_from, the log-mel of that version's build of the file linked and only the pitch written anew
    (KEHOACH 1.2). A file stopped part way goes on from its finished shards; one another version built alike, as a
    derived split's base files are, is linked; web dataset clips are cut by cut_app. Then the version gets the
    UNITS_TABLE of all its split's items, so that training and scoring read no corpus."""
    spec, version = cfg["simulate"], cfg["split"]["version"]
    device_cfg = device_of(cfg)
    folder = paths["splits"] / "command" / version
    for split_file in sorted(folder.glob("*.txt"), key=lambda f: f.stat().st_size):
        out = paths["processed"] / "command" / version / split_file.stem
        options = options_of(cfg, split_file)
        if current(out, device_cfg, split_file, cfg):
            print(f"{out}: already built", flush=True)
            continue
        if is_app(split_file):
            print(cut_app(cfg, paths, split_file, out, options["dtype"]), flush=True)
            continue
        twins = [d for d in sorted(out.parent.parent.glob(f"*/{split_file.stem}")) if d != out]
        twin = next((d for d in twins if built_as(d, device_cfg, split_file, options)), None)
        if twin is not None:
            print(f"{out}: linked from {device.link_build(twin, out)}", flush=True)
            continue
        raw, interim, workers = paths["raw"], paths["interim"], spec["workers"]
        reused = paths["processed"] / "command" / spec["mel_from"] / split_file.stem if spec.get("mel_from") else None
        built = device.build(
            device_cfg, split_file, raw, interim, out, workers, pitch=True, keep_pcm=False, mel_from=reused, **options
        )
        print(built, flush=True)
    if board := cfg["split"].get("board"):
        out, rows = paths["processed"] / "command" / version / BOARD, board_rows(paths)
        twins = [d for d in sorted(out.parent.parent.glob(f"*/{BOARD}")) if d != out]
        twin = next((d for d in twins if board_built_as(d, device_cfg, rows, board)), None)
        if board_built_as(out, device_cfg, rows, board):
            print(f"{out}: already built", flush=True)
        elif twin is not None:
            print(f"{out}: linked from {device.link_build(twin, out)}", flush=True)
        else:
            print(cut_board(cfg, paths, out), flush=True)
    root, items = paths["processed"] / "command" / version, split_items(paths, version)
    more = web_texts(paths["raw"], items) + core_texts(cfg, paths, items)
    print(write_units(root, items, cfg["train"]["dialect"], paths, more), flush=True)


def split_items(paths: dict, version: str) -> set[str]:
    """Every item of the version's split files, each file's role alike."""
    return {r.item for f in (paths["splits"] / "command" / version).glob("*.txt") for r in splits.read_split(f)}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("step", nargs="?", default="split", choices=["split", "core", "simulate", "join"])
    parser.add_argument("--set", dest="overrides", action="append", default=[], metavar="KEY=VALUE")
    parser.add_argument("--app", default="", help="join: <name>_v<N>:<manifest sha256>,... of the flagged datasets")
    parser.add_argument("--as", dest="name", default="", help="join: the derived split's name, <version>+<code>")
    args = parser.parse_args(argv)
    cfg, paths = apply_overrides(load_yaml(ctc.CONFIG), args.overrides), data_paths()
    if args.step in ("core", "join"):
        out = grow(cfg, paths) if args.step == "core" else join(cfg, paths, splits.parse_apps(args.app), args.name)
        problems = splits.check_version(out)
        print("\n".join(problems) or f"{out}: every rule of KEHOACH 1.3 holds")
        return 1 if problems else 0
    if args.step == "simulate":
        try:
            simulate(cfg, paths)
        except KeyboardInterrupt:
            return 128 + signal.SIGINT
        return 0
    spec, screening = cfg["split"], load_yaml(screen.CONFIG)
    listed = json.loads(command.COMMANDS.read_text(encoding="utf-8"))
    unseen = unseen_phrases(load_yaml(command.CONFIG)["unseen"], listed)
    seconds = screen.lengths(screening, paths, "speech")
    clips = screen.kept_clips(screening, paths, "speech")
    files, dropped = build(spec, clips, unseen)
    files, sourced = capped(files, seconds, spec), 0
    if commands := spec.get("commands"):
        learned = command.learned(load_yaml(command.CONFIG))
        files[VAL_COMMANDS] = command_rows(commands | {"seed": spec["seed"]}, paths["raw"], learned)
        held = source_words(commands, paths["raw"], files[VAL_COMMANDS])
        files, sourced = without_sources(files, {c.item: c.text for c in clips}, held)
        index = extract.read_index(paths["raw"] / "speech" / commands["extract"])
        seconds |= {f"speech/{commands['extract']}/{r['file']}": r["seconds"] for r in index}
    out = paths["splits"] / "command" / spec["version"]
    sessions = [r["session"] for r in board_rows(paths)] if spec.get("board") else []
    splits.write_version(out, files, notes(spec, files, dropped, seconds, sessions, sourced))
    problems = splits.check_version(out)
    print("\n".join(f"{name}: {len(rows)} rows, {splits.hours(rows, seconds):.2f} h" for name, rows in files.items()))
    print(f"left learning: {dropped}")
    print("\n".join(problems) or f"{out}: every rule of KEHOACH 1.3 holds")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
