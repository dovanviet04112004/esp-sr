"""Order a board's raw positioning log on down/cmd: NAV_LOG for some minutes, or 0 to stop it (KEHOACH 3.20).

The board writes its IMU 100 times a second and every GPS sentence to the card, a file every 10 minutes, and sends each
closed file over up/file once it is online; the board page lists them and make nav-pull copies them under the data root.
Run: uv run python -m srhost.nav --device <deviceId> --minutes <n>
"""

from __future__ import annotations

import argparse
import json
import sys

from srhost.config import ConfigError, mqtt_config
from srhost.generated.sensing import NAV_LOG_MAX_S
from srhost.settings import ANSWER_WAIT_S, DEVICE_ID, Answer, send

S_PER_MIN = 60


def body(seconds: int) -> bytes:
    """The device_cmd payload of NAV_LOG."""
    return json.dumps({"op": "NAV_LOG", "navLogS": seconds}, separators=(",", ":")).encode("utf-8")


def report(device: str, minutes: int, answer: Answer) -> tuple[str, int]:
    """What happened, and the exit code: NAV_LOG is not retained, so an absent or offline board never gets it."""
    if answer.online is None:
        return f"no status from {device}: is the deviceId right? NAV_LOG is not retained, send it again", 1
    if not answer.online:
        return f"{device} is offline: NAV_LOG is not retained, send it again once it is online", 1
    if minutes == 0:
        return f"{device} stops its raw log; the open file goes home once closed", 0
    pull = f"make nav-pull DEVICE={device}"
    return f"{device} logs raw for {minutes} min; files go home over up/file, {pull} copies them", 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--device", required=True, help="deviceId of the board, as its boot log prints it")
    parser.add_argument("--minutes", required=True, type=int, help=f"0 stops, at most {NAV_LOG_MAX_S // S_PER_MIN}")
    args = parser.parse_args(argv)
    if not DEVICE_ID.fullmatch(args.device):
        parser.error(f"--device {args.device!r} is not a deviceId")
    if not 0 <= args.minutes <= NAV_LOG_MAX_S // S_PER_MIN:
        parser.error(f"--minutes {args.minutes} is outside 0..{NAV_LOG_MAX_S // S_PER_MIN}")
    try:
        answer = send(mqtt_config(), args.device, body(args.minutes * S_PER_MIN), ANSWER_WAIT_S)
    except (ConfigError, OSError) as err:
        print(f"nav: {err}", file=sys.stderr)
        return 2
    line, code = report(args.device, args.minutes, answer)
    print(line)
    return code


if __name__ == "__main__":
    raise SystemExit(main())
