"""Speak the lines the api asks for and hand their clips in (KEHOACH 4.13, 10.17).

Takes one line at a time from POST /voices/claim, speaks it as often as speech.yaml says, drops every take whose
pauses, pace or level are wrong, and hands in the rest, the least odd first, until the api's recogniser hears one word
for word.
VOICE_API_URL and VOICE_WORKER_TOKEN come from the environment.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from pathlib import Path

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parent))
import checks
import speech

IDLE_S = 10
RETRY_S = 30
# The api answers once its recogniser has read the clip.
HTTP_TIMEOUT_S = 120
REASON_MAX = 200  # VoiceFailedDto's reason
OK, DONE, MISHEARD, AWAY = 200, 204, 422, 503


class Api:
    """The container's three routes, with the token on every call."""

    def __init__(self, base: str, token: str) -> None:
        self.base = base.rstrip("/")
        self.token = token

    def _call(self, method: str, path: str, body: bytes | None = None, kind: str | None = None) -> tuple[int, dict]:
        headers = {"Authorization": f"Bearer {self.token}", **({"Content-Type": kind} if kind else {})}
        ask = urllib.request.Request(self.base + path, data=body, method=method, headers=headers)
        try:
            with urllib.request.urlopen(ask, timeout=HTTP_TIMEOUT_S) as answer:
                status, text = answer.status, answer.read()
        except urllib.error.HTTPError as refused:
            status, text = refused.code, refused.read()
        try:
            return status, json.loads(text) if text else {}
        except ValueError:
            return status, {}

    def claim(self) -> dict | None:
        """The next line to speak, or None; raises RuntimeError for any other answer."""
        status, body = self._call("POST", "/voices/claim")
        if status == DONE:
            return None
        if status != OK:
            raise RuntimeError(f"claim answered {status} {body.get('message', '')}")
        return body

    def deliver(self, job: dict, clip: bytes) -> tuple[int, dict]:
        claim = urllib.parse.quote(job["claimId"])
        return self._call("PUT", f"/voices/{job['id']}?claimId={claim}", clip, "audio/wav")

    def fail(self, job: dict, reason: str) -> int:
        body = json.dumps({"claimId": job["claimId"], "reason": reason[:REASON_MAX]}).encode()
        return self._call("POST", f"/voices/{job['id']}/failed", body, "application/json")[0]


def wav_of(clip: np.ndarray, rate_hz: int) -> bytes:
    """A clip as the 16-bit mono WAV whose header svc_speak reads."""
    out = io.BytesIO()
    sf.write(out, clip, rate_hz, subtype="PCM_16", format="WAV")
    return out.getvalue()


def takes_of(voice: speech.Voice, job: dict, config: dict) -> tuple[list[np.ndarray], Counter]:
    """The takes of one line worth hearing, the least odd first, and what was wrong with the others."""
    rate_hz, limits = config["shape"]["rate_hz"], config["checks"]
    first = job["round"] * config["takes"]
    good, faults = [], Counter()
    for seed in range(first, first + config["takes"]):
        take = voice.take(job["text"], seed)
        fault = checks.fault(take, rate_hz, job["text"], limits)
        if fault is None:
            good.append(take)
        else:
            faults[fault] += 1
    order = checks.nearest_first(good, rate_hz, limits["quiet_db"]) if good else []
    return [good[at] for at in order], faults


def hand_in(api: Api, job: dict, takes: list[np.ndarray], faults: Counter, config: dict) -> str:
    """Offer the takes until one is kept; what became of the line, for the log."""
    rate_hz, heard = config["shape"]["rate_hz"], []
    for tried, take in enumerate(takes, 1):
        clip = wav_of(checks.shaped(take, rate_hz, config["shape"], config["checks"]["quiet_db"]), rate_hz)
        status, body = api.deliver(job, clip)
        while status == AWAY:
            print(f"the api's recogniser is away; again in {RETRY_S} s", flush=True)
            time.sleep(RETRY_S)
            status, body = api.deliver(job, clip)
        if status == DONE:
            return f"kept, take {tried} of {len(takes)}, {len(take) / rate_hz:.2f} s"
        if status != MISHEARD:
            return f"dropped, the api answered {status} {body.get('message', '')}"
        heard.append(body.get("heard", ""))
    reason = f"MISHEARD:{Counter(heard).most_common(1)[0][0]}" if heard else ",".join(sorted(faults))
    return f"failed, {reason}, the api answered {api.fail(job, reason)}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--once", action="store_true", help="stop once no line is waiting")
    args = parser.parse_args(argv)
    base, token = os.environ.get("VOICE_API_URL", ""), os.environ.get("VOICE_WORKER_TOKEN", "")
    if not base or not token:
        sys.exit("set VOICE_API_URL and VOICE_WORKER_TOKEN in worker/voice/.env")
    api, config = Api(base, token), speech.settings()
    voice = speech.Voice(config)
    print(f"ready, asking {api.base}", flush=True)
    while True:
        try:
            job = api.claim()
            if job is None:
                if args.once:
                    return 0
                voice.release_if_idle()
                time.sleep(IDLE_S)
                continue
            takes, faults = takes_of(voice, job, config)
            print(f"{job['text']!r}: {hand_in(api, job, takes, faults, config)}", flush=True)
        except (OSError, RuntimeError) as lost:
            # A claim left open lapses and its line comes back, so nothing is lost by waiting.
            print(f"api not answering: {lost}; again in {RETRY_S} s", flush=True)
            time.sleep(RETRY_S)


if __name__ == "__main__":
    raise SystemExit(main())
