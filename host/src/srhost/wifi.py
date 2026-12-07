"""Put board B on a Wi-Fi network and point it at this PC: make wifi; --point keeps its network (KEHOACH 7.2).

Asks the network, the one Windows is on by default, and its key without echo, the key Windows saved by default; sends
them through the console of main, restarts the board until it has an address, then points device/mqtt_uri and
device/stream_host at this PC's address on that network. The key never reaches the screen, a file or a log. A network
Windows' scan hears only off 2.4 GHz is refused before the board is touched: ESP32-S3 has a 2.4 GHz radio only.
"""

from __future__ import annotations

import argparse
import getpass
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import serial

from srhost.config import ConfigError, record_config

PROMPT = b"sr> "
RESTART_LINE = b"restart\r\n"
BAUD = 115200
PROMPT_TIMEOUT_S = 40.0
REPLY_TIMEOUT_S = 5.0
LINK_TIMEOUT_S = 40.0
SETTLE_S = 0.3
POLL_S = 0.1
KEY_BYTES_MIN, KEY_BYTES_MAX = 8, 63  # WPA2 passphrase, as wifi set of main checks it
SSID_LINE = re.compile(r"^\s*SSID\s*:\s*(.+?)\s*$", re.MULTILINE)
KEY_LINE = re.compile(r"^\s*Key Content\s*:\s*(.+?)\s*$", re.MULTILINE)
SCAN_SSID = re.compile(r"^SSID \d+ : ", re.MULTILINE)
SCAN_BSSID = re.compile(r"^\s*BSSID \d+\s*:", re.MULTILINE)
SCAN_BAND = re.compile(r"^\s*Band\s*:\s*(.+?)\s*$", re.MULTILINE)
SCAN_CHANNEL = re.compile(r"^\s*Channel\s*:\s*(\d+)", re.MULTILINE)
BAND_24, BAND_5 = "2.4 GHz", "5 GHz"
CHANNEL_24_MAX = 14  # netsh of older Windows prints the channel and no band
IPV4_LINE = re.compile(r"IPv4[^:\r\n]*:\s*(\d+\.\d+\.\d+\.\d+)")
STA_IP = re.compile(rb"sta ip: (\d+\.\d+\.\d+\.\d+)(?=\D)")  # the next byte too: a cut line must not match
SESSION_UP = re.compile(rb"net_mqtt: session up")
WIFI_SET = re.compile(r"wifi/ssid .*, wifi/pass \d+ chars: (\S+)")
NVS_STR = re.compile(r'device/mqtt_uri = "([^"]*)" \(str\)')
NVS_SET = re.compile(r"device/\w+ = .* \(\w+\): (\S+)")
BOARD_API_KEY = "BOARD_API_URL="


class BoardError(RuntimeError):
    """The board did not answer as main's console does."""


def windows(*command: str) -> str:
    """Text a Windows tool prints, or "" when it is missing or fails."""
    try:
        # A Windows tool run through WSL reads the stdin it inherits and swallows answers piped to the prompts.
        done = subprocess.run(command, capture_output=True, stdin=subprocess.DEVNULL, check=False, timeout=15)
    except (OSError, subprocess.TimeoutExpired):
        return ""
    return done.stdout.decode(errors="replace") if done.returncode == 0 else ""


def current_ssid(netsh_interfaces: str) -> str:
    """The network of the first connected Wi-Fi adapter in netsh wlan show interfaces, or ""."""
    found = SSID_LINE.search(netsh_interfaces)
    return found.group(1) if found else ""


def scan_bands(netsh_networks: str) -> dict[str, set[str]]:
    """Every named network of netsh wlan show networks mode=bssid, with the bands its access points are heard on."""
    heard: dict[str, set[str]] = {}
    for block in SCAN_SSID.split(netsh_networks)[1:]:
        name, _, rest = block.partition("\n")
        for ap in SCAN_BSSID.split(rest)[1:]:
            band, channel = SCAN_BAND.search(ap), SCAN_CHANNEL.search(ap)
            if name.strip() and (band or channel):
                low = channel is not None and int(channel.group(1)) <= CHANNEL_24_MAX
                heard.setdefault(name.strip(), set()).add(band.group(1) if band else BAND_24 if low else BAND_5)
    return heard


def check_band(ssid: str, heard: dict[str, set[str]]) -> None:
    """Refuse a network the scan hears only off 2.4 GHz; one out of the scan may still reach the board, so it passes."""
    bands = heard.get(ssid)
    if bands and BAND_24 not in bands:
        raise BoardError(
            f"{ssid} is on {', '.join(sorted(bands))} only here and ESP32-S3 joins 2.4 GHz networks only: "
            "pick a 2.4 GHz one, such as the esp hotspot"
        )


def saved_key(netsh_profile: str) -> str:
    """The key of netsh wlan show profile ... key=clear, or "" for an open network or none saved."""
    found = KEY_LINE.search(netsh_profile)
    return found.group(1) if found else ""


def near(board_ip: str, ipconfig: str) -> str:
    """This PC's IPv4 address on the board's /24, or "" when the PC is not on that network."""
    prefix = board_ip.rsplit(".", 1)[0] + "."
    return next((ip for ip in IPV4_LINE.findall(ipconfig) if ip.startswith(prefix) and ip != board_ip), "")


def quoted(key: str) -> str:
    """key as one argument of the console, which splits on spaces and reads backslash escapes in quotes."""
    return '"' + key.replace("\\", "\\\\").replace('"', '\\"') + '"'


def with_host(uri: str, host: str) -> str:
    """uri with its host replaced, scheme and port kept."""
    parts = urlsplit(uri)
    netloc = host if parts.port is None else f"{host}:{parts.port}"
    return urlunsplit((parts.scheme, netloc, parts.path, parts.query, parts.fragment))


def web_pointed(env_text: str, pc_ip: str) -> tuple[str, str | None]:
    """env_text with its BOARD_API_URL host moved to pc_ip, and that URL; (env_text, None) without the line."""
    lines = env_text.splitlines(keepends=True)
    for at, line in enumerate(lines):
        if line.startswith(BOARD_API_KEY):
            url = with_host(line[len(BOARD_API_KEY) :].strip(), pc_ip)
            lines[at] = f"{BOARD_API_KEY}{url}\n"
            return "".join(lines), url
    return env_text, None


def point_web(env_path: Path, pc_ip: str) -> None:
    """Point the address boards download updates from at this PC, in the web system's env file (KEHOACH 10.10)."""
    if not env_path.is_file():
        print(f"no {env_path}: the web system's update address is left as it is")
        return
    before = env_path.read_text()
    after, url = web_pointed(before, pc_ip)
    if url is None:
        print(f"{env_path} names no BOARD_API_URL: boards are offered no update until it does")
        return
    if after != before:
        env_path.write_text(after)
    print(f"update downloads {url}")


def check_key(key: str) -> None:
    if key and not (KEY_BYTES_MIN <= len(key) <= KEY_BYTES_MAX and key.isascii() and key.isprintable()):
        raise BoardError(f"the key must be {KEY_BYTES_MIN}..{KEY_BYTES_MAX} printable ASCII characters, or empty")


class Console:
    """main's console over PORT; opening it restarts the board: the bridge resets board B, a console line board C."""

    def __init__(self, port_name: str) -> None:
        self.port = serial.serial_for_url(port_name, BAUD, timeout=POLL_S, do_not_open=True)
        # Lines released: over the RFC 2217 bridge a raised DTR is esptool's cue for the bootloader (KEHOACH 2.1).
        self.port.dtr = False
        self.port.rts = False
        self.port.open()
        # Board C's serial lines reach no reset pin; on board B this line falls into the reset (KEHOACH 2.1).
        self.port.write(RESTART_LINE)
        self.seen = b""

    def close(self) -> None:
        self.port.close()

    def wait(self, pattern: re.Pattern[bytes] | bytes, timeout_s: float) -> re.Match[bytes] | None:
        """Read until pattern shows up in what the board printed since the last wait, or timeout_s passes."""
        deadline = time.monotonic() + timeout_s
        while time.monotonic() < deadline:
            self.seen += self.port.read(self.port.in_waiting or 1)
            found = re.search(pattern if isinstance(pattern, re.Pattern) else re.escape(pattern), self.seen)
            if found:
                self.seen = self.seen[found.end() :]
                return found
        return None

    def prompt(self) -> None:
        self.port.write(b"\r\n")
        if self.wait(PROMPT, PROMPT_TIMEOUT_S) is None:
            raise BoardError(
                "no 'sr> ' prompt: board B runs no product; make product puts it back (make bss sets bss_live's Wi-Fi)"
            )
        time.sleep(SETTLE_S)
        self.port.reset_input_buffer()
        self.seen = b""

    def run(self, line: str, answer: re.Pattern[str], missing: str = "no answer from the board") -> str:
        """Send one console line and return the first group of its answer; the echo of the line is never kept."""
        self.port.write(line.encode() + b"\r\n")
        # Waits for the answer's whole line: the console's echo can carry a prompt, which comes ahead of it.
        found = self.wait(re.compile(answer.pattern.encode() + rb"\r?\n"), REPLY_TIMEOUT_S)
        if found is None:
            raise BoardError(f"{line.split(' ')[0]}: {missing}")
        return found.group(1).decode(errors="replace")


def join(port_name: str, ssid: str, key: str) -> str:
    """Store ssid and key, restart, and return the board's address once it has one."""
    console = Console(port_name)
    try:
        console.prompt()
        line = f"wifi set -x {ssid.encode().hex()}" + (f" {quoted(key)}" if key else "")
        status = console.run(line, WIFI_SET)
        if status != "ESP_OK":
            raise BoardError(f"wifi set: {status}")
    finally:
        console.close()
    console = Console(port_name)
    try:
        address = console.wait(STA_IP, LINK_TIMEOUT_S)
    finally:
        console.close()
    if address is None:
        raise BoardError(f"board B did not join {ssid} in {LINK_TIMEOUT_S:.0f} s: is the key right?")
    return address.group(1).decode()


def board_address(port_name: str) -> str:
    """Restart the board and return the address it joins its stored network with."""
    console = Console(port_name)
    try:
        address = console.wait(STA_IP, LINK_TIMEOUT_S)
    finally:
        console.close()
    if address is None:
        raise BoardError(f"the board joined no network in {LINK_TIMEOUT_S:.0f} s: make wifi gives it one")
    return address.group(1).decode()


def point_at(port_name: str, pc_ip: str, stream_port: int) -> str:
    """Point the broker and the stream at pc_ip, keeping the broker's scheme and port; return the new mqtt_uri."""
    console = Console(port_name)
    try:
        console.prompt()
        missing = "board B has no device/mqtt_uri: set it once from the console"
        uri = with_host(console.run("nvs get device mqtt_uri", NVS_STR, missing), pc_ip)
        for line in (
            f"nvs set device mqtt_uri {uri}",
            f"nvs set device stream_host {pc_ip}",
            f"nvs set device stream_port {stream_port} -t u16",
        ):
            status = console.run(line, NVS_SET)
            if status != "ESP_OK":
                raise BoardError(f"{line.rsplit(' ', 1)[0]}: {status}")
    finally:
        console.close()
    return uri


def broker_reached(port_name: str) -> bool:
    """Restart the board and tell whether its MQTT session comes up."""
    console = Console(port_name)
    try:
        return console.wait(SESSION_UP, LINK_TIMEOUT_S) is not None
    finally:
        console.close()


def point_here(port_name: str, stream_port: int, web_env: Path | None = None) -> int:
    """Point the broker, the stream and the web system's update address at this PC on the network the board stored; 0
    once its session is up."""
    ssid = current_ssid(windows("netsh.exe", "wlan", "show", "interfaces")) or "no network"
    board_ip = board_address(port_name)
    print(f"Windows is on {ssid}, the board joined its stored network as {board_ip}")
    pc_ip = near(board_ip, windows("ipconfig.exe"))
    if not pc_ip:
        print(
            f"this PC has no address on {board_ip.rsplit('.', 1)[0]}.0/24: the board is on another network than {ssid}"
        )
        print("join the board's network here, or make wifi to give the board this one")
        return 1
    uri = point_at(port_name, pc_ip, stream_port)
    print(f"broker {uri}, stream {pc_ip}:{stream_port}")
    if web_env is not None:
        point_web(web_env, pc_ip)
    if not broker_reached(port_name):
        print(f"no MQTT session in {LINK_TIMEOUT_S:.0f} s: is the broker running in Docker Desktop on {pc_ip}?")
        return 1
    print("the board is on the broker")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", required=True, help="board B's serial port, the bridge's URL by default")
    parser.add_argument("--point", action="store_true", help="keep the stored network, point the addresses here")
    parser.add_argument("--web-env", type=Path, help="the web system's env file, whose BOARD_API_URL moves here too")
    args = parser.parse_args(argv)
    try:
        stream_port = record_config().stream_port
        if args.point:
            return point_here(args.port, stream_port, args.web_env)
        heard = scan_bands(windows("netsh.exe", "wlan", "show", "networks", "mode=bssid"))
        default = current_ssid(windows("netsh.exe", "wlan", "show", "interfaces"))
        if BAND_24 not in heard.get(default, {BAND_24}):
            print(f"Windows is on {default}, heard on {', '.join(sorted(heard[default]))} only: board B cannot join it")
            default = ""
        ssid = input(f"Wi-Fi network [{default}]: ").strip() or default
        if not ssid:
            raise BoardError("no network: type a 2.4 GHz one")
        check_band(ssid, heard)
        key = getpass.getpass(f"key for {ssid} (Enter: the key Windows saved for it): ")
        if not key:
            key = saved_key(windows("netsh.exe", "wlan", "show", "profile", f"name={ssid}", "key=clear"))
            print(f"using the key Windows saved for {ssid}" if key else f"no key saved for {ssid}: an open network")
        check_key(key)
        board_ip = join(args.port, ssid, key)
        print(f"board B joined {ssid} as {board_ip}")
        pc_ip = near(board_ip, windows("ipconfig.exe"))
        if not pc_ip:
            print(f"this PC has no address on {board_ip.rsplit('.', 1)[0]}.0/24: join {ssid} too, then run make wifi")
            return 1
        uri = point_at(args.port, pc_ip, stream_port)
        print(f"broker {uri}, stream {pc_ip}:{stream_port}")
        if args.web_env is not None:
            point_web(args.web_env, pc_ip)
        if not broker_reached(args.port):
            print(f"no MQTT session in {LINK_TIMEOUT_S:.0f} s: is the broker running in Docker Desktop on {pc_ip}?")
            return 1
        print("board B is on the broker")
    except (BoardError, ConfigError, serial.SerialException) as err:
        print(f"wifi: {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
