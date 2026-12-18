"""The reference engines of KEHOACH 3.16 and 3.17 on the PC, each a pinned uv project ml/afe_ref/<name>/ or
ml/spk_ref/<name>/ run through its run.py as srpipe.tts runs the TTS engines, since their dependencies clash with
srpipe's. Weights come to cache/afe_ref/<name>/ or cache/spk_ref/<name>/ from pinned URLs and must match their sha256.
dnsmos scores clips, kept by the clip's bytes in cache/afe_ref/dnsmos/scores.jsonl so a clip is scored once; nsnet2 and
rnnoise clean clips into new files; a speaker extractor embeds windows of samples."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import urllib.parse
from pathlib import Path

import numpy as np
import requests

from srpipe.core.config import ML_ROOT

PROJECTS = ML_ROOT / "afe_ref"
SPEAKER_PROJECTS = ML_ROOT / "spk_ref"
CHUNK_BYTES = 1 << 20
TIMEOUT_S = 120


def sha256_of(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fetch(spec: dict, path: Path) -> Path:
    """path, fetched from spec's URL when absent; refuse a file whose sha256 is not spec's."""
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_suffix(path.suffix + ".part")
        with requests.get(spec["url"], stream=True, timeout=TIMEOUT_S) as r:
            r.raise_for_status()
            with part.open("wb") as f:
                for chunk in r.iter_content(CHUNK_BYTES):
                    f.write(chunk)
        part.rename(path)
    if sha256_of(path) != spec["sha256"]:
        raise ValueError(f"{path}: sha256 {sha256_of(path)}, the pin is {spec['sha256']}")
    return path


def weights(name: str, spec: dict, cache: Path) -> Path:
    """The engine's weights under cache/afe_ref/<name>/, fetched as fetch does."""
    return fetch(spec, cache / "afe_ref" / name / Path(urllib.parse.urlsplit(spec["url"]).path).name)


def run(name: str, *args: str, projects: Path = PROJECTS, script: str = "run.py") -> None:
    """<projects>/<name>/<script> in that project's environment, not srpipe's."""
    env = {k: v for k, v in os.environ.items() if k != "VIRTUAL_ENV"}
    project = projects / name
    subprocess.run(
        ["uv", "run", "--project", str(project), "python", str(project / script), *args], env=env, check=True
    )


def dnsmos(clips: dict[str, Path], spec: dict, cache: Path, work: Path) -> dict[str, dict[str, float]]:
    """DNSMOS P.835 SIG, BAK and OVRL of every clip by id; a clip whose bytes were scored before is not run again."""
    store = cache / "afe_ref" / "dnsmos" / "scores.jsonl"
    model = weights("dnsmos", spec, cache)
    pin = spec["sha256"]
    known = {}
    if store.exists():
        for row in map(json.loads, store.read_text(encoding="utf-8").splitlines()):
            if row["model"] == pin:
                known[row["sha256"]] = {k: row[k] for k in ("sig", "bak", "ovrl")}
    digest = {cid: sha256_of(wav) for cid, wav in clips.items()}
    todo = {digest[cid]: wav for cid, wav in clips.items() if digest[cid] not in known}
    if todo:
        work.mkdir(parents=True, exist_ok=True)
        listing, out = work / "dnsmos_clips.jsonl", work / "dnsmos_scores.jsonl"
        listing.write_text("".join(json.dumps({"id": s, "wav": str(w)}) + "\n" for s, w in todo.items()), "utf-8")
        run("dnsmos", str(model), str(listing), str(out))
        rows = [json.loads(line) for line in out.read_text(encoding="utf-8").splitlines()]
        known |= {r["id"]: {k: r[k] for k in ("sig", "bak", "ovrl")} for r in rows}
        store.parent.mkdir(parents=True, exist_ok=True)
        with store.open("a", encoding="utf-8") as f:
            f.writelines(json.dumps({"model": pin, "sha256": r["id"], **r}) + "\n" for r in rows)
    return {cid: known[digest[cid]] for cid in clips}


def enhance(name: str, jobs: list[tuple[Path, Path]], spec: dict | None, cache: Path, work: Path) -> None:
    """Clean every (in, out) pair of mono wavs with the engine name: run.py of ml/afe_ref/<spec's project, else name>/,
    given its weights when spec pins any (a url, or files fetched into cache/afe_ref/<project>/ at their paths and
    that folder passed), the job list, then spec's args."""
    missing = [str(src) for src, _ in jobs if not src.exists()]
    if missing:
        raise FileNotFoundError(f"{name}: {len(missing)} inputs missing, e.g. {missing[0]}")
    work.mkdir(parents=True, exist_ok=True)
    listing = work / f"{name}_jobs.jsonl"
    listing.write_text("".join(json.dumps({"in": str(a), "out": str(b)}) + "\n" for a, b in jobs), "utf-8")
    spec = spec or {}
    project = spec.get("project", name)
    if "files" in spec:
        folder = cache / "afe_ref" / project
        for path, pin in spec["files"].items():
            fetch(pin, folder / path)
        pinned = [str(folder)]
    else:
        pinned = [str(weights(name, spec, cache))] if "url" in spec else []
    run(project, *pinned, str(listing), *spec.get("args", []))


def embedding_key(audio: np.ndarray, bounds: np.ndarray, spec: dict) -> str:
    """sha256 of the windows and of the extractor's pins and arguments: equal keys give equal embeddings."""
    digest = hashlib.sha256(audio.tobytes())
    digest.update(bounds.astype(np.int64).tobytes())
    digest.update(json.dumps(spec, sort_keys=True).encode("utf-8"))
    return digest.hexdigest()


def speaker_files(name: str, spec: dict, cache: Path) -> Path:
    """cache/spk_ref/<name>/ with every file of the extractor's spec at its path there, fetched as fetch does."""
    folder = cache / "spk_ref" / name
    for path, pin in spec["files"].items():
        fetch(pin, folder / path)
    return folder


def embed(name: str, spec: dict, windows: list[np.ndarray], cache: Path, work: Path) -> np.ndarray:
    """Speaker embeddings (windows, dims) of float 16 kHz windows by extractor name: every file of spec's files fetched
    into cache/spk_ref/<name>/ at its path there, then run.py of ml/spk_ref/<spec's project, else name>/ with spec's
    args after the weights folder, the npz of windows it reads under work and the npy it writes. The npy is kept with
    embedding_key beside it and given back while the key holds."""
    folder = speaker_files(name, spec, cache)
    work.mkdir(parents=True, exist_ok=True)
    listing, out, keyed = (work / f"{name}_{part}" for part in ("windows.npz", "embeddings.npy", "embeddings.key"))
    audio, bounds = np.concatenate(windows).astype(np.float32), np.cumsum([0, *(len(w) for w in windows)])
    key = embedding_key(audio, bounds, spec)
    if out.exists() and keyed.exists() and keyed.read_text(encoding="utf-8") == key:
        return np.load(out)
    keyed.unlink(missing_ok=True)
    np.savez(listing, audio=audio, bounds=bounds)
    run(
        spec.get("project", name), str(folder), str(listing), str(out), *spec.get("args", []), projects=SPEAKER_PROJECTS
    )
    keyed.write_text(key, encoding="utf-8")
    return np.load(out)
