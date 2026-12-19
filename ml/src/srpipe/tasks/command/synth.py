"""Command clips from the desktop TTS engines for both command tracks (E11-T7, E16-T83, KEHOACH 1.2, 3.12), heard back.

positives reads every learned command, never an unseen one; negatives its near misses, tone changes, hand-picked
phrases and shorter runs, every command each clip's rival; pilot a few of both; select keeps what the margins allow;
voices screens OmniVoice's presets and core reads the ctc split's core phrases, kept when the asr service's 30M hears
them exactly. Run: python -m srpipe.tasks.command.synth {pilot,positives,negatives,select,voices,core}
"""

from __future__ import annotations

import argparse
import json
import re
import unicodedata
from collections import defaultdict
from pathlib import Path

import numpy as np
import yaml

from srpipe.core import corpus, phrases, screen
from srpipe.core.config import data_paths, load_yaml
from srpipe.generated import lang_vi
from srpipe.lang import g2p
from srpipe.lang.normalize import LangError
from srpipe.tasks.command import COMMANDS, CONFIG, JOURNAL, learned
from srpipe.tts import CONFIG as TTS_CONFIG
from srpipe.tts import clips, engines

SETS = {
    "pilot": "synth_pilot",
    "positives": "synth_pos",
    "negatives": "synth_neg",
    "voices": "synth_voices",
    "core": "synth_core",
}
CORE_ENGINE = "omnivoice"  # passed by the owner for wake and in the core pilot
SETS_KEPT = ("positives", "negatives")
HELD_ROLES = ("val", "test")
KINDS = ("near", "opening", "tone", "half", "phrase")
TONE_MARKS = ("\u0300", "\u0301", "\u0309", "\u0303", "\u0323")  # huyền, sắc, hỏi, ngã, nặng after their vowel
VOWELS = "aeiouy"


def forms(text: str, templates: list[str]) -> list[str]:
    """text in each template: {text} as written, {Text} with its first letter capitalised."""
    return [t.format(text=text, Text=text[:1].upper() + text[1:]) for t in templates]


def held_speakers(split: Path) -> set[str]:
    """Every speaker the command split gives to a held-out role; their voices must not reach train (KEHOACH 1.3)."""
    held: set[str] = set()
    for role in HELD_ROLES:
        for listing in sorted(split.glob(f"{role}*.txt")):
            held |= {line.split("\t")[1] for line in listing.read_text(encoding="utf-8").splitlines() if "\t" in line}
    return held


def clone_speakers(corpus_root: Path, split: Path) -> list[str]:
    """The VIVOS train speakers the command split gives to train."""
    held = held_speakers(split)
    return sorted(d.name for d in (corpus_root / "waves").iterdir() if d.is_dir() and d.name not in held)


def positive_requests(
    cfg: dict, commands: list[dict], spec: dict, presets: list[dict], refs: list[clips.Reference], out: Path
) -> dict:
    """Each command in each form of its engine: VieNeu over presets and clones and their seeds, F5 over clones, seeds
    and speeds; each clip must say its command."""
    templates = cfg["synth"]["forms"]
    for command in commands:
        for text in forms(command["text"], templates):
            if clips.spelled(text) != clips.spelled(command["text"]):
                raise ValueError(f"form {text!r} does not spell the command {command['text']!r}")
    requests: dict[str, list[dict]] = {"vieneu": [], "f5": []}
    for c, command in enumerate(commands):
        for engine, s in spec.items():
            for f in s["forms"]:
                n = c * len(templates) + f
                text = forms(command["text"], templates)[f]
                if engine == "vieneu":
                    for seed in s["preset_seeds"]:
                        requests[engine] += [
                            clips.preset_request(k, v, n, text, seed, out / engine) for k, v in enumerate(presets)
                        ]
                    for seed in s["clone_seeds"]:
                        requests[engine] += [
                            clips.clone_request(engine, r, n, text, seed, 1.0, out / engine) for r in refs
                        ]
                else:
                    for ref in refs:
                        for seed in s["seeds"]:
                            requests[engine] += [
                                clips.clone_request(engine, ref, n, text, seed, v, out / engine) for v in s["speeds"]
                            ]
    by_text = {t: c["text"] for c in commands for t in forms(c["text"], templates)}
    return {engine: [r | {"say": by_text[r["text"]]} for r in reqs] for engine, reqs in requests.items()}


def halves(text: str) -> list[str]:
    """Every run of consecutive words of text shorter than text, longest first."""
    w = corpus.words(text)
    return [" ".join(w[i : i + n]) for n in range(len(w) - 1, 0, -1) for i in range(len(w) - n + 1)]


def readings(text: str) -> list[list[tuple[str, ...]]] | None:
    """text's syllables as each dialect of lang_vi reads them, a list a dialect; None when spelling cannot build one."""
    try:
        return [
            [tuple(s.units()) for w in corpus.words(text) for s in g2p.syllables(w, d)]
            for d in range(len(lang_vi.DIALECTS))
        ]
    except (LangError, ValueError):
        return None


def mark_spots(plain: str) -> list[int]:
    """Where a tone mark may go in an unmarked NFD syllable: after each vowel and the vowel's own marks."""
    spots = []
    for i, ch in enumerate(plain):
        if ch in VOWELS:
            j = i + 1
            while j < len(plain) and unicodedata.combining(plain[j]):
                j += 1
            spots.append(j)
    return spots


def retoned(syllable: str) -> list[str]:
    """syllable in each other tone lang_vi can spell, its sounds otherwise the same, one spelling a tone; the spot
    of its own mark is tried first."""
    bare = unicodedata.normalize("NFD", syllable)
    plain = "".join(ch for ch in bare if ch not in TONE_MARKS)
    own = corpus.reading(syllable)
    marked = next((i for i, ch in enumerate(bare) if ch in TONE_MARKS), None)
    spots = mark_spots(plain)
    if marked is not None:
        before = len([ch for ch in bare[:marked] if ch not in TONE_MARKS])
        spots = sorted(spots, key=lambda spot: spot != before)
    found: dict[str, str] = {}
    for spelled in [plain] + [plain[:at] + mark + plain[at:] for mark in TONE_MARKS for at in spots]:
        text = unicodedata.normalize("NFC", spelled)
        heard = corpus.reading(text)
        if len(heard) > 1 and heard[:-1] == own[:-1] and heard[-1] != own[-1]:
            found.setdefault(heard[-1], text)
    return list(found.values())


def tone_changes(text: str) -> list[str]:
    """text with one syllable in another tone, never one that any dialect reads as text itself."""
    words, own = corpus.words(text), readings(text)
    changed = (" ".join([*words[:k], v, *words[k + 1 :]]) for k, w in enumerate(words) for v in retoned(w))
    return [t for t in changed if (heard := readings(t)) and not any(a == b for a, b in zip(heard, own, strict=True))]


def sounds_like_one(text: str, commands: list[dict]) -> bool:
    """Whether some dialect reads text as some command; the north reading alone for text spelling cannot build."""
    heard = readings(text)
    if heard is None:
        return any(corpus.sounds(text) == corpus.sounds(c["text"]) for c in commands)
    return any(any(a == b for a, b in zip(heard, readings(c["text"]), strict=True)) for c in commands)


def negative_texts(
    cfg: dict, commands: list[dict], stream: np.ndarray, vocab: list[str], codes: np.ndarray, tables: dict
) -> list[dict]:
    """Per command its commonest corpus neighbours and openings and its tone changes, then every half of every
    command, then the hand-picked phrases, without repeats and without any that a dialect reads as a whole command:
    [{text, kind}]."""
    spec = cfg["synth"]["negatives"]
    found: dict[str, str] = {}
    for command in commands:
        near = phrases.neighbours(command["text"], spec["misses"], stream, vocab, codes, tables)
        found |= {p: "near" for p, _ in near.most_common(spec["neighbours"]) if p not in found}
        opening = phrases.openings(command["text"], stream, vocab)
        found |= {p: "opening" for p, _ in opening.most_common(spec["openings"]) if p not in found}
        found |= {t: "tone" for t in tone_changes(command["text"]) if t not in found}
    for command in commands:
        found |= {h: "half" for h in halves(command["text"]) if h not in found}
    found |= {p: "phrase" for p in spec["phrases"] if p not in found}
    return [{"text": t, "kind": k} for t, k in found.items() if not sounds_like_one(t, commands)]


def negative_requests(
    commands: list[dict],
    texts: list[dict],
    presets: list[dict],
    refs: list[clips.Reference],
    rng: np.random.Generator,
    out: Path,
    counts: dict[str, int],
    first: int = 0,
) -> dict:
    """Each text read by counts of VieNeu voices drawn from presets and clones, and of F5 clones, at seed 0 and speed
    1; every command is each clip's rival. Text numbers start at first, so a set holding positives too keeps ids
    apart."""
    requests: dict[str, list[dict]] = {"vieneu": [], "f5": []}
    pool = len(presets) + len(refs)
    for n, entry in enumerate(texts, start=first):
        text = entry["text"]
        for i in sorted(rng.choice(pool, counts["vieneu"], replace=False)):
            requests["vieneu"].append(
                clips.preset_request(i, presets[i], n, text, 0, out / "vieneu")
                if i < len(presets)
                else clips.clone_request("vieneu", refs[i - len(presets)], n, text, 0, 1.0, out / "vieneu")
            )
        for i in sorted(rng.choice(len(refs), counts["f5"], replace=False)):
            requests["f5"].append(clips.clone_request("f5", refs[i], n, text, 0, 1.0, out / "f5"))
    rivals = [c["text"] for c in commands]
    return {engine: [r | {"rivals": rivals} for r in reqs] for engine, reqs in requests.items()}


def nearest(clip: dict) -> float:
    """How much more the checker believes what it heard than the command it most nearly heard."""
    return min(clip["rivals"].values())


def threshold(negatives: list[dict], false_accept: float) -> float:
    """The margin to the nearest command under which only false_accept of the negatives heard right fall."""
    return float(np.quantile([nearest(c) for c in negatives if c["passed"]], false_accept))


def select(cfg: dict, interim: Path) -> float:
    """Mark kept on every set made: a positive heard as its command or within the threshold of it, a negative heard
    right and beyond it from every command, and none when an earlier kept clip has the same bytes; the threshold, set
    on the negatives and returned, goes into every manifest."""
    false_accept = cfg["synth"]["false_accept"]
    made = [s for s in SETS_KEPT if (interim / SETS[s] / "manifest.yaml").exists()]
    body = {s: yaml.safe_load((interim / SETS[s] / "manifest.yaml").read_text(encoding="utf-8")) for s in made}
    margin = threshold(body["negatives"]["clips"], false_accept)
    for c in body["positives"]["clips"]:
        c["kept"] = c["passed"] or c["margin"] <= margin
    for c in body["negatives"]["clips"]:
        c["kept"] = c["passed"] and nearest(c) > margin
    seen: set[str] = set()
    for s in made:
        for c in body[s]["clips"]:
            c["kept"] = c["kept"] and c["sha256"] not in seen
            seen |= {c["sha256"]} if c["kept"] else set()
        body[s]["threshold"] = {"false_accept": false_accept, "margin": round(margin, 3)}
        clips.write_manifest(interim / SETS[s], body[s])
    return margin


def measure(rows: list[dict], quality: dict) -> list[dict]:
    """Each row with the edges of its clip (clips.edges), to hear before an overnight run whether starts or ends are
    cut."""
    return [r | clips.edges(Path(r["wav"]), quality["frame_s"], quality["below_peak_db"]) for r in rows]


def table(rows: list[dict], key) -> list[str]:
    """Clips heard as their own text, kept once selected, and the median edges, per group of key(row)."""
    groups: dict[tuple, list[dict]] = defaultdict(list)
    for r in rows:
        groups[key(r)].append(r)
    kept = all("kept" in r for r in rows)
    head = ["Nhóm", "Nghe đúng chữ", *(["Giữ"] if kept else []), "Lặng đầu (s)", "Lặng cuối (s)", "Đỉnh (dBFS)"]
    lines = [f"| {' | '.join(head)} |", "|" + "---|" * len(head)]
    for k, g in sorted(groups.items()):
        cells = [
            " / ".join(map(str, k)),
            f"{sum(r['passed'] for r in g)}/{len(g)}",
            *([f"{sum(r['kept'] for r in g)}/{len(g)}"] if kept else []),
            f"{np.median([r['lead_s'] for r in g]):.2f}",
            f"{np.median([r['tail_s'] for r in g]):.2f}",
            f"{np.max([r['peak_dbfs'] for r in g]):.1f}",
        ]
        lines.append(f"| {' | '.join(cells)} |")
    return lines


def references(cfg: dict, paths: dict, interim: Path) -> list[clips.Reference]:
    """The clone voices: VIVOS train speakers the command split keeps in train, and the parquet draws."""
    spec = cfg["synth"]
    vivos = clone_speakers(paths["raw"] / spec["references"]["vivos"], paths["splits"] / cfg["speaker_split"])
    rejected = set(screen.rejected(paths["interim"]))
    out = interim / clips.REFERENCES
    return clips.training_references(
        spec["references"], spec["ref_seconds"], spec["seed"], paths["raw"], out, rejected, vivos
    )


def core_phrases(cfg: dict) -> list[str]:
    """The texts the core step reads, each once: every learned command, every word of the journal's entries, then the
    works of synth.core; none that says an unseen command (KEHOACH 1.3)."""
    words = yaml.safe_load(JOURNAL.read_text(encoding="utf-8"))["words"]
    commands = json.loads(COMMANDS.read_text(encoding="utf-8"))["commands"]
    unseen = [corpus.words(c["text"]) for c in commands if c["id"] in set(cfg["unseen"])]
    texts = [c["text"] for c in learned(cfg)]
    texts += [said for word in words.values() for said in word["say"]]
    texts = list(dict.fromkeys(texts + cfg["synth"]["core"]["works"]))
    return [t for t in texts if not any(corpus.says(corpus.words(t), phrase) for phrase in unseen)]


def voice_requests(spec: dict, presets: list[dict], out: Path) -> list[dict]:
    """Every preset of the core engine reading each screening text of spec at its speed, seed 0."""
    folder = out / CORE_ENGINE
    return [
        clips.preset_request(k, voice, n, text, 0, folder, spec["speed"])
        for k, voice in enumerate(presets)
        for n, text in enumerate(spec["texts"])
    ]


def kept_voices(rows: list[dict], presets: list[dict], keep_share: float) -> list[str]:
    """The labels of the presets the checker heard as exactly their text in at least keep_share of their clips."""
    heard: dict[str, list[bool]] = defaultdict(list)
    for r in rows:
        heard[r["speaker"]].append(r["passed"])
    return [
        p["label"]
        for p in presets
        if heard[p["label"]] and sum(heard[p["label"]]) >= keep_share * len(heard[p["label"]])
    ]


def core_requests(
    cfg: dict, texts: list[str], presets: list[tuple[int, dict]], refs: list[clips.Reference], out: Path
) -> list[dict]:
    """Each text in each core form, by every kept preset, given with its index among all presets, over the preset seeds
    and by every clone over the clone seeds, at each core speed; every clip must say its text."""
    spec, templates = cfg["synth"]["core"], cfg["synth"]["forms"]
    folder, reqs = out / CORE_ENGINE, []
    for t, text in enumerate(texts):
        for f in spec["forms"]:
            said = forms(text, templates)[f]
            if clips.spelled(said) != clips.spelled(text):
                raise ValueError(f"form {said!r} does not spell the phrase {text!r}")
            n = t * len(templates) + f
            asked = []
            for seed in spec["preset_seeds"]:
                for k, voice in presets:
                    asked += [clips.preset_request(k, voice, n, said, seed, folder, v) for v in spec["speeds"]]
            for seed in spec["clone_seeds"]:
                for ref in refs:
                    asked += [clips.clone_request(CORE_ENGINE, ref, n, said, seed, v, folder) for v in spec["speeds"]]
            reqs += [r | {"say": text} for r in asked]
    return reqs


def kept_once(rows: list[dict]) -> list[dict]:
    """Each row kept when the checker heard its phrase and no kept row before it has the same bytes."""
    seen: set[str] = set()
    out = []
    for r in rows:
        kept = r["passed"] and r["sha256"] not in seen
        seen |= {r["sha256"]} if kept else set()
        out.append(r | {"kept": kept})
    return out


SEED_AT_END = re.compile(r"_s\d+(_v\d+)?$")  # a request id ends in _s<seed>[_v<speed>]


def slot_of(request: dict) -> str:
    """What a request reads whatever its seed: its id without the seed."""
    return SEED_AT_END.sub(r"\1", request["id"])


def reseeded(request: dict, seed: int) -> dict:
    """The same slot read with another seed; its id and file name carry the seed."""
    rid = SEED_AT_END.sub(lambda m: f"_s{seed}{m.group(1) or ''}", request["id"])
    return request | {"id": rid, "seed": seed, "out": str(Path(request["out"]).with_name(f"{rid}.wav"))}


def retried(rows: list[dict], requests: list[dict], retries: int, render) -> tuple[list[dict], list[dict]]:
    """Each slot the checker misheard read again with the next seed, up to retries times; the row of each slot's last
    try, and the request behind it."""
    asked = {slot_of(r): r for r in requests}
    if len(asked) != len(requests):
        raise ValueError("two requests read one slot: the core step takes one seed a voice")
    last = {slot_of(asked_r): row for asked_r, row in zip(requests, rows, strict=True)}
    for round_ in range(1, retries + 1):
        again = [reseeded(asked[slot], asked[slot]["seed"] + 1) for slot, row in last.items() if not row["passed"]]
        if not again:
            break
        print(f"try {round_ + 1}: {len(again)} slots misheard, read again with the next seed", flush=True)
        for request, row in zip(again, render(again), strict=True):
            asked[slot_of(request)], last[slot_of(request)] = request, row
    return [last[slot] for slot in asked], list(asked.values())


def core_step(which: str, cfg: dict, tts: dict, paths: dict, interim: Path, cache: Path) -> int:
    """voices or core: the requests of the step, made, heard by the asr service and written to its manifest."""
    spec, out = cfg["synth"]["core"], interim / SETS[which]
    presets = engines.presets(CORE_ENGINE, tts, cache)
    refs: list[clips.Reference] = []
    if which == "voices":
        requests = voice_requests(spec["voices"], presets, out)
    else:
        screened = yaml.safe_load((interim / SETS["voices"] / "manifest.yaml").read_text(encoding="utf-8"))
        chosen = [(k, p) for k, p in enumerate(presets) if p["label"] in set(screened["kept_voices"])]
        refs = references(cfg, paths, interim)
        refs = refs[:: max(1, len(refs) // spec["clones"])][: spec["clones"]]
        requests = core_requests(cfg, core_phrases(cfg), chosen, refs, out)
    timings: dict[str, dict] = {}
    rows = clips.render({CORE_ENGINE: requests}, tts, out / "work", cache, timings, service=True)
    if which == "core":
        rows, requests = retried(
            rows,
            requests,
            spec["retries"],
            lambda asked: clips.render({CORE_ENGINE: asked}, tts, out / "work", cache, timings, service=True),
        )
    wav_of = {r["id"]: r["out"] for r in requests}
    rows = measure([r | {"wav": wav_of[r["id"]]} for r in rows], cfg["synth"]["quality"])
    body = {"synth": cfg["synth"], "tts": tts, "timings": timings, "references": [str(r.wav) for r in refs]}
    if which == "voices":
        body["kept_voices"] = kept_voices(rows, presets, spec["voices"]["keep_share"])
        print(f"{len(body['kept_voices'])} of {len(presets)} presets kept: {', '.join(body['kept_voices'])}")
    else:
        rows = kept_once(rows)
        short = sorted({r["say"] for r in rows if not r["passed"]})
        print(f"{sum(r['kept'] for r in rows)} of {len(rows)} slots kept; still misheard: {', '.join(short) or 'none'}")
    clips.write_manifest(out, body | {"clips": rows})
    print(json.dumps(timings, indent=1))
    print("\n".join(table(rows, lambda r: (r["speaker"],) if which == "voices" else (r["say"],))))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("set", choices=[*SETS, "select"])
    parser.add_argument("--make-only", action="store_true", help="make the clips, no checker and no manifest yet")
    args = parser.parse_args(argv)
    which = args.set
    cfg, tts, paths = load_yaml(CONFIG), load_yaml(TTS_CONFIG), data_paths()
    interim, cache = paths["interim"] / "command", paths["cache"]
    if which == "select":
        print(f"margin threshold {select(cfg, interim):.3f}")
        return 0
    if which in ("voices", "core"):
        return core_step(which, cfg, tts, paths, interim, cache)
    out = interim / SETS[which]
    commands = learned(cfg)
    refs = references(cfg, paths, interim)
    presets = engines.presets("vieneu", tts, cache)
    stream, vocab = phrases.token_stream(paths["raw"] / "speech", cache / phrases.CACHE)
    codes, tables = phrases.component_codes(vocab)
    rng = np.random.default_rng(cfg["synth"]["seed"])
    if which == "pilot":
        spec = cfg["synth"]["pilot"]
        commands = [c for c in commands if c["id"] in spec["commands"]]
        refs, presets = refs[:: max(1, len(refs) // spec["clones"])][: spec["clones"]], presets[: spec["presets"]]
        texts = negative_texts(cfg, commands, stream, vocab, codes, tables)
        texts = [t for kind in KINDS for t in [x for x in texts if x["kind"] == kind][: spec["negatives_per_kind"]]]
        requests = positive_requests(cfg, commands, spec["positives"], presets, refs, out)
        first = len(commands) * len(cfg["synth"]["forms"])
        negatives = negative_requests(commands, texts, presets, refs, rng, out, spec["voices"], first)
        requests = {e: requests[e] + negatives[e] for e in requests}
    elif which == "positives":
        requests = positive_requests(cfg, commands, cfg["synth"]["positives"], presets, refs, out)
    else:
        texts = negative_texts(cfg, commands, stream, vocab, codes, tables)
        requests = negative_requests(commands, texts, presets, refs, rng, out, cfg["synth"]["negatives"]["voices"])
    if args.make_only:
        for engine, reqs in requests.items():
            print(f"{engine}: {clips.make_clips(engine, reqs, tts, out / 'work', cache)} clips made", flush=True)
        return 0
    timings: dict[str, dict] = {}
    rows = clips.render(requests, tts, out / "work", cache, timings)
    wav_of = {(e, r["id"]): r["out"] for e, reqs in requests.items() for r in reqs}
    rows = measure([r | {"wav": wav_of[(r["engine"], r["id"])]} for r in rows], cfg["synth"]["quality"])
    body = {"commands": [c["id"] for c in commands], "synth": cfg["synth"], "tts": tts, "timings": timings}
    body |= {"texts": texts} if which != "positives" else {}
    body |= {"references": [str(r.wav) for r in refs], "clips": rows}
    clips.write_manifest(out, body)
    print(json.dumps(timings, indent=1))
    kind_of = {t["text"]: t["kind"] for t in body.get("texts", [])}
    print("\n".join(table(rows, lambda r: (r["engine"], r["id"].split("_")[0], kind_of.get(r["text"], r.get("say"))))))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
