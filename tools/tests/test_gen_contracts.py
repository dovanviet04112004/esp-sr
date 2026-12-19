"""Check gen_contracts.py is deterministic, committed output is fresh, and the C and TypeScript it emits work."""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tools import gen_contracts

REPO = Path(__file__).resolve().parents[2]
CJSON_CANDIDATES = [
    os.environ.get("CJSON_DIR", ""),
    str(REPO / "firmware/managed_components/espressif__cjson/cJSON"),
]

C_PROBE = r"""
#include <stdio.h>
#include <stdlib.h>
#include "cJSON.h"
#include "gen_array.h"
#include "gen_grid.h"
#include "gen_payload.h"
#include "gen_stream.h"
#include "gen_topics.h"

static char *read_all(FILE *f)
{
    static char buf[65536];
    size_t n = fread(buf, 1, sizeof(buf) - 1, f);
    buf[n] = '\0';
    return buf;
}

static int pieces;
static int fail_at = -1;

static bool to_stdout(void *ctx, const char *text, size_t bytes, bool last)
{
    (void) ctx;
    (void) last;
    if (pieces++ == fail_at) { return false; }
    return fwrite(text, 1, bytes, stdout) == bytes;
}

// w, f: web_state written through 7 bytes, f failing the second flush; i: wifi_state; x: web_state by cJSON.
static int written(char mode, cJSON *in)
{
    static web_state_t web;
    static wifi_state_t wifi;
    char small[7];
    gen_json_out_t out = {.buf = small, .cap = sizeof(small), .flush = to_stdout};
    if (mode == 'f') { fail_at = 1; }
    if (mode == 'i') {
        if (!wifi_state_from_json(in, &wifi)) { return 3; }
        wifi_state_write(&wifi, &out);
    } else {
        if (!web_state_from_json(in, &web)) { return 3; }
        if (mode == 'x') {
            fputs(cJSON_PrintUnformatted(web_state_to_json(&web)), stdout);
            return 0;
        }
        web_state_write(&web, &out);
    }
    return gen_json_end(&out) ? 0 : 7;
}

int main(int argc, char **argv)
{
    if (argc < 2) { return 2; }
    cJSON *in = cJSON_Parse(read_all(stdin));
    char *text = NULL;
    if (argv[1][0] == 'c') {
        static command_set_t set;
        if (!command_set_from_json(in, &set)) { return 3; }
        text = cJSON_PrintUnformatted(command_set_to_json(&set));
    } else if (argv[1][0] == 't') {
        static telemetry_t t;
        if (!telemetry_from_json(in, &t)) { return 3; }
        text = cJSON_PrintUnformatted(telemetry_to_json(&t));
    } else if (argv[1][0] == 'd') {
        static device_cmd_t d;
        if (!device_cmd_from_json(in, &d)) { return 3; }
        text = cJSON_PrintUnformatted(device_cmd_to_json(&d));
    } else if (strchr("wfix", argv[1][0]) != NULL) {
        return written(argv[1][0], in);
    } else if (argv[1][0] == 'p') {
        char topic[GEN_TOPIC_MAX_LEN + 1];
        if (!gen_topic_event("sr-3485188f7a70", topic, sizeof(topic))) { return 4; }
        if (gen_topic_match(topic, strlen(topic), "sr-3485188f7a70") != GEN_TOPIC_EVENT) { return 5; }
        if (gen_topic_match(topic, strlen(topic), "sr-000000000000") != GEN_TOPIC_NONE) { return 6; }
        printf("%s %u %d\n", topic, (unsigned) GEN_GRID_HASH, gen_stream_mode_channels(GEN_STREAM_MODE_RAW_REF));
        return 0;
    }
    puts(text);
    return 0;
}
"""


TS_PROBE = r"""
import { readFileSync } from "node:fs";

import * as gen from "./gen/index.js";
import { type DeviceCmdPayload, deviceCmdSchema } from "./gen/index.js";

// A schema whose utcMs stops being a number makes this line a type error.
const setTime: DeviceCmdPayload = { op: "SET_TIME", utcMs: 1764763200000 };

interface Case {
  schema: string;
  value: unknown;
}

const input = JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")) as { cases: Case[]; header: string };
const validators = gen as unknown as Record<string, { safeParse(value: unknown): { success: boolean } }>;
const event = gen.matchTopic(gen.buildTopic("event", "sr-3485188f7a70"));
const header = gen.readChunkHeader(Uint8Array.from(Buffer.from(input.header, "hex")));
console.log(
  JSON.stringify({
    verdicts: input.cases.map((one) => validators[`${one.schema}Schema`]?.safeParse(one.value).success ?? null),
    setTime: deviceCmdSchema.safeParse(setTime).success,
    header,
    written: header && Buffer.from(gen.writeChunkHeader(header)).toString("hex"),
    short: gen.readChunkHeader(new Uint8Array(gen.CHUNK_HEADER_BYTES - 1)),
    event: event && { id: event.topic.id, deviceId: event.deviceId },
    stranger: gen.matchTopic("other/sr-3485188f7a70/up/event"),
    filter: gen.topicFilter("status"),
  }),
);
"""

TS_CONFIG = {
    "compilerOptions": {
        "module": "node16",
        "moduleResolution": "node16",
        "target": "ES2023",
        "lib": ["ES2023"],
        "strict": True,
        "noUnusedLocals": True,
        "skipLibCheck": True,
        "types": ["node"],
        "rootDir": ".",
        "outDir": "out",
    },
    "include": ["probe.ts", "gen/*.ts"],
}

BACKEND_MODULES = REPO / "backend/node_modules"
TSC = BACKEND_MODULES / ".bin/tsc"


def find_cjson() -> Path | None:
    for candidate in CJSON_CANDIDATES:
        if candidate and (Path(candidate) / "cJSON.c").exists():
            return Path(candidate)
    return None


class DeterminismTests(unittest.TestCase):
    def test_two_runs_give_identical_bytes(self) -> None:
        self.assertEqual(gen_contracts.outputs(), gen_contracts.outputs())

    def test_committed_output_matches_the_generator(self) -> None:
        stale = [
            rel for rel, text in gen_contracts.outputs().items() if (REPO / rel).read_text(encoding="utf-8") != text
        ]
        self.assertEqual(stale, [], "run: python3 tools/gen_contracts.py")

    def test_every_output_opens_with_the_three_line_banner(self) -> None:
        for rel, text in gen_contracts.outputs().items():
            with self.subTest(file=rel):
                self.assertIn("GENERATED FILE - DO NOT EDIT.", text.splitlines()[0])
                self.assertIn("Regenerate: python3 tools/gen_contracts.py", text.splitlines()[2])

    def test_every_generated_c_function_has_a_doc_comment_with_ctx(self) -> None:
        for rel, text in gen_contracts.outputs().items():
            if not rel.endswith(".h"):
                continue
            lines = text.splitlines()
            for i, line in enumerate(lines):
                if not line.startswith("static inline"):
                    continue
                start = next((k for k in range(i - 1, max(i - 8, -1), -1) if lines[k].startswith("/**")), None)
                with self.subTest(file=rel, function=line[:60]):
                    self.assertEqual(lines[i - 1].strip(), "*/")
                    self.assertIsNotNone(start)
                    self.assertLessEqual(i - start, 6)
                    self.assertTrue(any("@ctx" in b for b in lines[start:i]))

    def test_unicode_strings_get_four_bytes_per_character(self) -> None:
        self.assertEqual(gen_contracts.string_bytes({"maxLength": 64}), 256)
        self.assertEqual(gen_contracts.string_bytes({"maxLength": 32, "pattern": "^[a-z]+$"}), 32)

    def test_an_array_counts_its_items_in_the_smallest_type_its_max_items_fits(self) -> None:
        item = {"type": "integer", "minimum": 0, "maximum": 9}
        for most, count in ((255, "uint8_t n_count;"), (256, "uint16_t n_count;"), (301, "uint16_t n_count;")):
            emit = gen_contracts.PayloadC()
            n = {"type": "array", "maxItems": most, "items": item}
            emit.struct("s", {"type": "object", "properties": {"n": n}})
            self.assertIn(f"    {count}", emit.out)


@unittest.skipIf(find_cjson() is None or shutil.which("gcc") is None, "needs gcc and cJSON sources (set CJSON_DIR)")
class GeneratedCTests(unittest.TestCase):
    exe: Path

    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp = tempfile.TemporaryDirectory()
        tmp = Path(cls.tmp.name)
        (tmp / "probe.c").write_text(C_PROBE)
        cjson = find_cjson()
        cls.exe = tmp / "probe"
        subprocess.run(
            [
                "gcc",
                "-std=c11",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-O1",
                f"-I{REPO / gen_contracts.COMMON_INC}",
                f"-I{REPO / gen_contracts.MQTT_INC}",
                f"-I{cjson}",
                str(tmp / "probe.c"),
                str(cjson / "cJSON.c"),
                "-lm",
                "-o",
                str(cls.exe),
            ],
            check=True,
        )

    @classmethod
    def tearDownClass(cls) -> None:
        cls.tmp.cleanup()

    def run_probe(self, mode: str, payload: dict | None = None) -> subprocess.CompletedProcess:
        data = json.dumps(payload, ensure_ascii=False) if payload is not None else ""
        return subprocess.run([str(self.exe), mode], input=data.encode(), capture_output=True)

    def test_default_commands_survive_a_round_trip(self) -> None:
        original = json.loads((REPO / "contracts/commands/default_vi.json").read_text(encoding="utf-8"))
        result = self.run_probe("c", original)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(json.loads(result.stdout), original)

    def test_telemetry_survives_a_round_trip(self) -> None:
        sample = {"doaDeg": 90, "doaConf": 200, "vad": True, "levelDbfs": -30, "gainDb": 6}
        original = {"deviceId": "sr-3485188f7a70", "seq": 1234, "state": "LISTEN", "samples": [sample] * 10}
        result = self.run_probe("t", original)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(json.loads(result.stdout), original)

    def test_optional_nested_object_survives_a_round_trip(self) -> None:
        original = {"op": "SET_STREAM", "stream": {"mode": 3, "host": "192.168.40.10", "port": 7000}}
        result = self.run_probe("d", original)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(json.loads(result.stdout), original)

    def test_out_of_range_integer_is_rejected(self) -> None:
        sample = {"doaDeg": 200, "doaConf": 0, "vad": False, "levelDbfs": -30, "gainDb": 0}
        bad = {"deviceId": "sr-3485188f7a70", "seq": 1, "state": "LISTEN", "samples": [sample]}
        self.assertEqual(self.run_probe("t", bad).returncode, 3)

    def test_unknown_enum_is_rejected(self) -> None:
        self.assertEqual(self.run_probe("d", {"op": "SELF_DESTRUCT"}).returncode, 3)

    def test_too_long_string_is_rejected_not_truncated(self) -> None:
        bad = {"version": 1, "commands": [{"id": "x" * 40, "text": "bật đèn"}]}
        self.assertEqual(self.run_probe("c", bad).returncode, 3)

    def test_too_many_array_items_are_rejected(self) -> None:
        sample = {"doaDeg": 0, "doaConf": 0, "vad": False, "levelDbfs": 0, "gainDb": 0}
        bad = {"deviceId": "sr-3485188f7a70", "seq": 1, "state": "LISTEN", "samples": [sample] * 11}
        self.assertEqual(self.run_probe("t", bad).returncode, 3)

    def test_a_page_state_written_through_a_tiny_buffer_matches_cjson(self) -> None:
        state = self.page_state()
        written = self.run_probe("w", state)
        self.assertEqual(written.returncode, 0, written.stderr)
        self.assertEqual(json.loads(written.stdout), state)
        self.assertEqual(written.stdout, self.run_probe("x", state).stdout, "byte for byte what cJSON prints")

    def test_the_largest_page_state_the_schema_allows_is_written_whole(self) -> None:
        loaded = dict(gen_contracts.schemas())
        state = largest(loaded["web_state"], loaded)
        written = self.run_probe("w", state)
        self.assertEqual(written.returncode, 0, written.stderr)
        self.assertEqual(json.loads(written.stdout), state)
        self.assertEqual(len(written.stdout), gen_contracts.text_max(loaded["web_state"], loaded))

    def test_the_largest_wifi_state_meets_its_generated_bound(self) -> None:
        loaded = dict(gen_contracts.schemas())
        state = largest(loaded["wifi_state"], loaded)
        written = self.run_probe("i", state)
        self.assertEqual(written.returncode, 0, written.stderr)
        self.assertEqual(json.loads(written.stdout), state)
        self.assertEqual(len(written.stdout), gen_contracts.text_max(loaded["wifi_state"], loaded))

    def test_a_failed_flush_stops_the_writing(self) -> None:
        failed = self.run_probe("f", self.page_state())
        self.assertEqual(failed.returncode, 7)
        self.assertEqual(len(failed.stdout), 7, "only the piece ahead of the failure went out")

    def page_state(self) -> dict:
        return {
            "deviceId": "sr-30eda01e4630",
            "online": True,
            "pinSet": False,
            "results": [],
            "wifi": {"ssid": 'nh\u00e0 "B\u1ea3y"\\\n', "joined": True, "ap": False, "scanning": False, "rssiDbm": -61},
            "settings": {"volume": 70, "volumeMin": 20},
            "status": {"fw": "0.1.2"},
        }

    def test_topics_build_and_match(self) -> None:
        result = self.run_probe("p")
        self.assertEqual(result.returncode, 0, result.stderr)
        topic, grid_hash, channels = result.stdout.decode().split()
        self.assertEqual(topic, "sr/sr-3485188f7a70/up/event")
        self.assertEqual(int(grid_hash), gen_contracts.grid_values()["grid_hash"])
        self.assertEqual(int(channels), 3)


def largest(node: dict, loaded: dict[str, dict]) -> object:
    """The instance of node whose written text is longest: every field, item and byte the schema allows."""
    if "$ref" in node:
        return largest(loaded[node["$ref"]], loaded)
    if "enum" in node:
        return max(node["enum"], key=lambda one: len(one.encode()))
    kind = node["type"]
    if kind == "string":
        ascii_only = gen_contracts.string_bytes(node) == node["maxLength"]
        return ("a" if ascii_only else "\U0001f600") * node["maxLength"]
    if kind == "integer":
        return max((node["minimum"], node["maximum"]), key=lambda one: len(str(one)))
    if kind == "boolean":
        return False
    if kind == "array":
        return [largest(node["items"], loaded)] * node["maxItems"]
    return {key: largest(value, loaded) for key, value in node["properties"].items()}


class TypeScriptEmitterTests(unittest.TestCase):
    """What the TypeScript emitter cannot translate stops the run instead of vanishing from the zod check."""

    def test_an_unknown_keyword_is_refused(self) -> None:
        schema = {"description": "d", "type": "object", "properties": {"a": {"type": "string", "format": "email"}}}
        with self.assertRaisesRegex(SystemExit, "format"):
            gen_contracts.gen_payload_ts("x", schema, ".js")

    def test_an_allof_that_is_not_if_const_then_required_is_refused(self) -> None:
        schema = {"description": "d", "type": "object", "properties": {}, "allOf": [{"if": {}, "then": {}}]}
        with self.assertRaisesRegex(SystemExit, "allOf"):
            gen_contracts.gen_payload_ts("x", schema, ".js")

    def test_interfaces_never_take_a_global_name(self) -> None:
        names = {gen_contracts.ts_name(name) for name, _ in gen_contracts.schemas()}
        self.assertIn("RecordPayload", names)
        self.assertTrue(all(name.endswith("Payload") for name in names))

    def test_node_imports_carry_js_and_bundler_imports_none(self) -> None:
        out = gen_contracts.outputs()
        self.assertIn('from "./capture.js";', out[f"{gen_contracts.BACKEND_GEN}/record.ts"])
        self.assertIn('from "./capture";', out[f"{gen_contracts.FRONTEND_GEN}/record.ts"])


def ts_files(contracts: Path) -> dict[str, str]:
    with mock.patch.object(gen_contracts, "CONTRACTS", contracts):
        return gen_contracts.ts_outputs(
            "gen",
            ".js",
            gen_contracts.topic_values(),
            gen_contracts.vision_values(),
            gen_contracts.sensing_values(),
            gen_contracts.features_values(),
            gen_contracts.journal_values(),
        )


def compile_probe(root: Path, files: dict[str, str]) -> subprocess.CompletedProcess:
    for rel, text in files.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text(text, encoding="utf-8")
    (root / "probe.ts").write_text(TS_PROBE, encoding="utf-8")
    (root / "tsconfig.json").write_text(json.dumps(TS_CONFIG), encoding="utf-8")
    (root / "package.json").write_text('{"type": "module"}', encoding="utf-8")
    (root / "node_modules").symlink_to(BACKEND_MODULES, target_is_directory=True)
    return subprocess.run([str(TSC), "-p", str(root)], capture_output=True, text=True)


CAPTURE = {
    "deviceId": "sr-30eda01e4630",
    "boot": 270,
    "captureSeq": 12,
    "mode": "DETECT",
    "uptimeMs": 81234,
    "sentBoot": 270,
    "sentUptimeMs": 90120,
    "late": False,
    "imageBytes": 287104,
    "sent": True,
    "saved": True,
    "noteMs": 0,
    "noteBytes": 0,
    "noteDropped": 0,
    "noteSaved": False,
    "utcMs": 1764763200000,
}
BOX = {"name": "person", "scorePermille": 870, "x1": 40, "y1": 60, "x2": 300, "y2": 500}
DETECTIONS = {**{k: CAPTURE[k] for k in ("deviceId", "boot", "captureSeq")}, "width": 384, "height": 512}
DETECTIONS = {**DETECTIONS, "detectMs": 3020, "boxes": [BOX]}
SAMPLE = {"doaDeg": 90, "doaConf": 200, "vad": True, "levelDbfs": -30, "gainDb": 6}
TELEMETRY = {"deviceId": "sr-3485188f7a70", "seq": 1234, "state": "LISTEN", "samples": [SAMPLE] * 10}
TAKE = "0b6f2c1e-4a7d-4c9b-9e3f-2d1a5b7c8e90"
PLAN = {
    "version": 3,
    "seconds": 10,
    "people": [{"code": "spk_007", "name": "Nguyễn Thị Cúc"}],
    "items": [{"takeId": TAKE, "person": 0, "text": "bật đèn phòng khách", "style": "FAR", "take": 1, "again": False}],
}


# The board page's state with every block the contract requires (KEHOACH 10.7).
PAGE = {
    "deviceId": "sr-30eda01e4630",
    "online": True,
    "pinSet": False,
    "results": [{"takeId": TAKE, "verdict": "ACCEPTED"}],
    "wifi": {
        "ssid": "Nhà Ba",
        "joined": True,
        "ip": "192.168.1.23",
        "rssiDbm": -52,
        "ap": True,
        "apSsid": "esp-sr-4630",
        "apOffInS": 45,
        "scanning": False,
    },
    "settings": {"volume": 100, "volumeMin": 20},
    "status": {"fw": "0.2.0"},
}

KNOWN = {"ssid": "Nhà Ba", "secure": True}
INFO = {
    "netmask": "255.255.255.0",
    "gateway": "192.168.1.1",
    "dns": "192.168.1.1",
    "channel": 6,
    "bssid": "a4:c1:38:0b:2e:7f",
    "security": "WPA2",
}
HEADSET = {
    "address": "a4:c1:38:0b:2e:7f",
    "name": "Tai nghe Lan",
    "paired": True,
    "connected": False,
    "connecting": True,
    "failed": False,
    "batteryPercent": 70,
}


@unittest.skipIf(not TSC.exists() or shutil.which("node") is None, "needs node and backend/node_modules (npm ci)")
class GeneratedTsTests(unittest.TestCase):
    """The TypeScript backend/ and frontend/ import: it compiles, its validators judge payloads as the schemas do."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.tmp.name)
        built = compile_probe(cls.root, ts_files(gen_contracts.CONTRACTS))
        if built.returncode != 0:
            raise AssertionError(built.stdout + built.stderr)
        vision = gen_contracts.vision_values()
        cls.header = {"magic": vision["magic_u32"], "version": vision["version"], "index": 2, "count": 3}
        cls.header |= {"flags": 6, "boot": 270, "seq": 4242, "total_bytes": 300000, "crc32": 0xDEADBEEF}
        fmt = "<" + "".join(gen_contracts.STRUCT_FORMAT[f["type"]] for f in vision["fields"])
        packed = struct.pack(fmt, *(cls.header[f["name"]] for f in vision["fields"]))
        default = json.loads((REPO / "contracts/commands/default_vi.json").read_text(encoding="utf-8"))
        cls.cases = [
            ("commandSet", default, True),
            ("commandSet", {"version": 1, "commands": [{"id": "x" * 40, "text": "bật đèn"}]}, False),
            ("deviceCmd", {"op": "SET_TIME", "utcMs": 1764763200000}, True),
            ("deviceCmd", {"op": "SET_TIME"}, False),
            ("deviceCmd", {"op": "RECORD_SAMPLE", "sampleId": TAKE, "seconds": 10}, False),
            ("deviceCmd", {"op": "SELF_DESTRUCT"}, False),
            ("deviceCmd", {"op": "REBOOT", "extra": 1}, False),
            ("telemetry", TELEMETRY, True),
            ("telemetry", {**TELEMETRY, "samples": [{**SAMPLE, "doaDeg": 200}]}, False),
            ("telemetry", {**TELEMETRY, "samples": [SAMPLE] * 11}, False),
            ("record", {"capture": CAPTURE, "detections": DETECTIONS}, True),
            ("record", {"capture": {**CAPTURE, "mode": "VIDEO"}}, False),
            (
                "record",
                {"capture": {**CAPTURE, "mode": "SAMPLE", "sampleId": TAKE}},
                True,
            ),
            ("record", {"capture": {**CAPTURE, "mode": "SAMPLE", "sampleId": "bad id/"}}, False),
            ("samplePlan", PLAN, True),
            ("samplePlan", {**PLAN, "items": [{**PLAN["items"][0], "person": 8}]}, False),
            ("samplePlan", {**PLAN, "items": [{**PLAN["items"][0], "text": "x" * 49}]}, False),
            (
                "sampleResult",
                {"takeId": TAKE, "verdict": "REJECTED", "reason": "WRONG_WORDS", "heard": "bật quạt"},
                True,
            ),
            ("sampleResult", {"takeId": TAKE, "verdict": "MAYBE"}, False),
            ("webAction", {"op": "RECORD", "takeId": TAKE}, True),
            ("webAction", {"op": "RECORD"}, False),
            ("webAction", {"op": "JOIN", "ssid": "Nhà Ba", "password": "mat khau 8", "token": "0" * 32}, True),
            ("webAction", {"op": "JOIN", "password": "mat khau 8"}, False),
            ("webAction", {"op": "FORGET"}, False),
            ("webAction", {"op": "BT_PAIR", "address": "a4:c1:38:0b:2e:7f"}, True),
            ("webAction", {"op": "BT_PAIR", "address": "a4:c1:38"}, False),
            ("webState", {**PAGE, "wifi": {**PAGE["wifi"], "known": [KNOWN], "info": INFO}}, True),
            ("webState", {**PAGE, "wifi": {**PAGE["wifi"], "known": [KNOWN] * 6}}, False),
            ("webState", {**PAGE, "wifi": {**PAGE["wifi"], "info": {**INFO, "security": "WPA9"}}}, False),
            ("webState", {**PAGE, "headset": {"searching": True, "devices": [HEADSET]}}, True),
            ("webState", {**PAGE, "headset": {"searching": False, "devices": [{**HEADSET, "address": "x"}]}}, False),
            (
                "webState",
                {**PAGE, "headset": {"searching": False, "devices": [{**HEADSET, "batteryPercent": 5}]}},
                False,
            ),
            ("webAction", {"op": "SET", "key": "VOLUME", "value": 101}, False),
            ("webAction", {"op": "SET", "key": "WAKE_TH", "value": 820}, False),
            ("webState", {**PAGE, "settings": {**PAGE["settings"], "wakeTh": 800}}, False),
            ("webState", {**PAGE, "wifi": {**PAGE["wifi"], "failed": "SLOW"}}, False),
            ("webState", {**PAGE, "networks": [{"ssid": "Nhà Ba", "rssiDbm": -40, "secure": True}] * 17}, False),
            (
                "webState",
                {
                    **PAGE,
                    "plan": PLAN,
                    "claim": {"state": "OFFERED", "url": "https://sr.example/claim/x", "expiresInS": 600},
                },
                True,
            ),
            (
                "webState",
                {**PAGE, "results": [{"takeId": TAKE, "verdict": "ACCEPTED"}] * 9},
                False,
            ),
            ("detections", {**DETECTIONS, "boxes": [{**BOX, "name": "per\u0001son"}]}, False),
            ("detections", {**DETECTIONS, "boxes": [{**BOX, "scorePermille": 1001}]}, False),
        ]
        cls.packed = packed
        cases = cls.root / "cases.json"
        cases.write_text(
            json.dumps({"cases": [{"schema": s, "value": v} for s, v, _ in cls.cases], "header": packed.hex()}),
            encoding="utf-8",
        )
        ran = subprocess.run(["node", str(cls.root / "out/probe.js"), str(cases)], capture_output=True, text=True)
        if ran.returncode != 0:
            raise AssertionError(ran.stderr)
        cls.result = json.loads(ran.stdout)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.tmp.cleanup()

    def test_validators_judge_each_payload_as_its_schema_does(self) -> None:
        for (schema, value, expected), verdict in zip(self.cases, self.result["verdicts"], strict=True):
            with self.subTest(schema=schema, value=json.dumps(value, ensure_ascii=False)[:80]):
                self.assertEqual(verdict, expected)

    def test_a_typed_literal_passes_its_own_validator(self) -> None:
        self.assertTrue(self.result["setTime"])

    def test_the_chunk_header_reads_what_python_packs(self) -> None:
        self.assertEqual(self.result["header"], self.header)
        self.assertIsNone(self.result["short"])

    def test_a_chunk_header_written_back_gives_the_bytes_python_packed(self) -> None:
        self.assertEqual(self.result["written"], self.packed.hex())

    def test_topics_build_match_and_filter(self) -> None:
        self.assertEqual(self.result["event"], {"id": "event", "deviceId": "sr-3485188f7a70"})
        self.assertIsNone(self.result["stranger"])
        self.assertEqual(self.result["filter"], "sr/+/up/status")

    def test_a_schema_with_one_field_changed_breaks_the_typecheck(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            contracts = Path(raw) / "contracts"
            shutil.copytree(gen_contracts.CONTRACTS / "schema", contracts / "schema")
            shutil.copytree(gen_contracts.CONTRACTS / "responses", contracts / "responses")
            for name in ("mqtt_topics.yaml", "vision.yaml", "sensing.yaml", "features.yaml", "journal.yaml"):
                shutil.copy(gen_contracts.CONTRACTS / name, contracts / name)
            path = contracts / "schema/device_cmd.schema.json"
            schema = json.loads(path.read_text(encoding="utf-8"))
            schema["properties"]["utcMs"] = {"type": "string", "maxLength": 16}
            path.write_text(json.dumps(schema), encoding="utf-8")
            root = Path(raw) / "probe"
            root.mkdir()
            built = compile_probe(root, ts_files(contracts))
        self.assertNotEqual(built.returncode, 0)
        self.assertIn("probe.ts", built.stdout)
        self.assertIn("not assignable to type 'string'", built.stdout)


class FeaturesTests(unittest.TestCase):
    def test_header_guards_each_key_with_its_kconfig(self) -> None:
        header = gen_contracts.gen_features_h(gen_contracts.features_values())
        self.assertIn('    "voice",\n#if defined(CONFIG_APP_CAMERA_ENABLE)\n    "camera",\n#endif', header)
        self.assertIn('#if defined(CONFIG_APP_WEB_ENABLE) && defined(CONFIG_APP_CAMERA_ENABLE)\n    "samples",', header)

    def test_a_status_array_of_strings_gets_a_char_matrix(self) -> None:
        self.assertIn("char features[10][13];", gen_contracts.gen_payload_h())

    def test_a_legacy_key_outside_the_list_stops_generation(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            contracts = Path(raw) / "contracts"
            shutil.copytree(gen_contracts.CONTRACTS / "schema", contracts / "schema")
            (contracts / "features.yaml").write_text(
                "features:\n  voice: []\nlegacy:\n  B: [voice, radio]\n", encoding="utf-8"
            )
            with mock.patch.object(gen_contracts, "CONTRACTS", contracts), self.assertRaises(SystemExit):
                gen_contracts.features_values()


class JournalTests(unittest.TestCase):
    """journal.yaml reaches the board and the web with the same words, and a line nobody wrote stops generation."""

    def test_the_header_pairs_each_phrase_with_the_id_it_asks(self) -> None:
        values = gen_contracts.journal_values()
        header = gen_contracts.gen_journal_h(values)
        self.assertIn(f"#define GEN_JOURNAL_PHRASE_COUNT {len(values['phrases'])}\n", header)
        ids = re.search(r"GEN_JOURNAL_PHRASE_IDS \{(.*)\}", header).group(1).split(", ")
        self.assertEqual(ids, [f'"{word}"' for word, _ in values["phrases"]])
        self.assertEqual(ids[0], f'"{values["words"]["shoot"]["id"]}"')

    def test_the_web_gets_every_line_in_vietnamese(self) -> None:
        values = gen_contracts.journal_values()
        source = gen_contracts.gen_journal_ts(values)
        for key, text in values["texts"].items():
            with self.subTest(line=key):
                self.assertIn(f"  {key}: {json.dumps(text, ensure_ascii=False)},", source)

    def test_a_line_without_words_stops_generation(self) -> None:
        broken = gen_contracts.load_yaml("journal.yaml")
        broken["lines"]["dark"] = "khong_co"
        with mock.patch.object(gen_contracts, "load_yaml", return_value=broken), self.assertRaises(SystemExit):
            gen_contracts.journal_values()

    def test_the_board_and_the_web_name_the_same_other_work(self) -> None:
        values = gen_contracts.journal_values()
        key = values["other"]["key"]
        self.assertIn(f'#define GEN_JOURNAL_OTHER_KEY "{key}"\n', gen_contracts.gen_journal_h(values))
        self.assertIn(f'export const JOURNAL_OTHER_KEY = "{key}";\n', gen_contracts.gen_journal_ts(values))

    def test_an_other_work_named_as_a_word_stops_generation(self) -> None:
        broken = gen_contracts.load_yaml("journal.yaml")
        broken["other"]["key"] = broken["words"]["stop"]["id"]
        with mock.patch.object(gen_contracts, "load_yaml", return_value=broken), self.assertRaises(SystemExit):
            gen_contracts.journal_values()

    def test_one_phrase_under_two_words_stops_generation(self) -> None:
        broken = gen_contracts.load_yaml("journal.yaml")
        broken["words"]["skip"]["say"].append(broken["words"]["stop"]["say"][0])
        with mock.patch.object(gen_contracts, "load_yaml", return_value=broken), self.assertRaises(SystemExit):
            gen_contracts.journal_values()


class HeadsetTests(unittest.TestCase):
    """dsp_rate's half-band taps (KEHOACH-S31 3.2): a lowpass of gain 1, symmetric, refused at a length not 4k-1."""

    def test_the_side_taps_and_the_centre_make_a_gain_of_one(self) -> None:
        side = gen_contracts.half_band_side(31, 8.0)
        self.assertEqual(len(side), 16)
        self.assertAlmostEqual(0.5 + sum(side), 1.0, places=3)
        self.assertEqual(side, side[::-1])

    def test_a_kaiser_window_of_zero_beta_is_a_plain_sinc(self) -> None:
        side = gen_contracts.half_band_side(3, 0.0)
        self.assertEqual(side, [gen_contracts.float32(1.0 / math.pi)] * 2)

    def test_negative_control_a_length_not_4k_minus_1_stops_generation(self) -> None:
        with self.assertRaises(SystemExit):
            gen_contracts.half_band_side(30, 8.0)


class EnrolTests(unittest.TestCase):
    """The passages a person reads to enrol (KEHOACH 10.18) reach the api word for word; a passage past the page's
    bound stops generation."""

    def test_the_typescript_carries_every_passage_and_the_command_count(self) -> None:
        values = gen_contracts.enrol_values(gen_contracts.speaker_values(gen_contracts.grid_values()))
        text = gen_contracts.gen_enrol_ts(values)
        for passage in values["passages"]:
            self.assertIn(json.dumps(passage, ensure_ascii=False), text)
        self.assertIn(f"export const ENROL_COMMANDS = {values['commands']};", text)
        lock = json.loads((gen_contracts.CONTRACTS / "models.lock.json").read_text(encoding="utf-8"))
        self.assertIn(f'export const ENROL_WAKE = "{lock["models"]["wake"]["word"]}";', text)

    def test_negative_control_a_passage_too_long_stops_generation(self) -> None:
        with tempfile.TemporaryDirectory() as held:
            (Path(held) / "enrol").mkdir()
            doc = {"version": 1, "passage_seconds": 30, "passage": ["a" * (gen_contracts.ENROL_PASSAGE_CHARS_MAX + 1)]}
            (Path(held) / "enrol" / "vi.json").write_text(json.dumps(doc), encoding="utf-8")
            (Path(held) / "models.lock.json").write_text('{"models": {"wake": {"word": "a"}}}', encoding="utf-8")
            with mock.patch.object(gen_contracts, "CONTRACTS", Path(held)), self.assertRaises(SystemExit):
                gen_contracts.enrol_values({"enrol_commands": 10})


class ListenTests(unittest.TestCase):
    """listen.yaml reaches the C initializers and Python with the same numbers, the cut in hops as Python rounds it."""

    def test_c_and_python_carry_every_number_of_the_contract(self) -> None:
        values = gen_contracts.listen_values(gen_contracts.grid_values())
        namespace: dict = {}
        exec(gen_contracts.gen_listen_py(values), namespace)
        self.assertEqual(namespace["FEATURES"], values["features"])
        self.assertEqual(namespace["PITCH"], values["pitch"])
        self.assertEqual(namespace["KALDI_PITCH"], values["kaldi_pitch"])
        sections = {"features": "GEN_LISTEN_MEL_CONFIG", "kaldi_pitch": "GEN_LISTEN_KALDI_PITCH_CONFIG"}
        fields = [f"struct {s} {{ " + " ".join(f"double {n};" for n in values[s]) + " };" for s in sections]
        lines = [f"    struct {s} {s} = {m};" for s, m in sections.items()]
        for section in sections:
            lines += [f'    printf("{section}.{n} %.9g\\n", {section}.{n});' for n in values[section]]
        for name in ("UTTERANCE_GAP_HOPS", "UTTERANCE_MIN_HOPS", "UTTERANCE_LEAD_HOPS", "WINDOW_HOPS"):
            lines.append(f'    printf("{name} %d\\n", GEN_LISTEN_{name});')
        dims = ("confidence", "left_frames", "right_frames", "pov_scale", "pitch_scale", "delta_scale")
        fields.append("struct dims { " + " ".join(f"double {n};" for n in dims) + " };")
        lines.append("    struct dims dims = GEN_LISTEN_SWIFT_DIMS_CONFIG;")
        lines += [f'    printf("dims.{n} %.9g\\n", dims.{n});' for n in dims]
        ends = ("MIN_F0_HZ", "MAX_F0_HZ", "SILENCE_PEAK")
        lines += [f'    printf("{n} %.9g\\n", (double)GEN_LISTEN_PITCH_{n});' for n in ends]
        probe = (
            '#include <stdio.h>\n#include "gen_listen.h"\n'
            + "\n".join(fields)
            + "\nint main(void)\n{\n"
            + "\n".join(lines)
            + "\n    return 0;\n}\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            src, exe = Path(tmp) / "listen.c", Path(tmp) / "listen"
            src.write_text(probe)
            inc = REPO / gen_contracts.COMMON_INC
            subprocess.run(["gcc", "-std=c11", "-Wall", "-Werror", f"-I{inc}", str(src), "-o", str(exe)], check=True)
            printed = dict(
                line.split() for line in subprocess.run([str(exe)], capture_output=True, text=True).stdout.splitlines()
            )
        for section in sections:
            for name, number in values[section].items():
                self.assertAlmostEqual(float(printed[f"{section}.{name}"]), float(number), places=6)
        rate = gen_contracts.grid_values()["frames_per_s"]
        pitch = values["pitch"]
        want = {
            "dims.confidence": pitch["confidence"],
            "dims.left_frames": round(pitch["normalization_left_s"] * rate),
            "dims.right_frames": round(pitch["normalization_right_s"] * rate),
            "dims.pov_scale": pitch["pov_scale"],
            "dims.pitch_scale": pitch["pitch_scale"],
            "dims.delta_scale": pitch["delta_pitch_scale"],
            "MIN_F0_HZ": pitch["min_f0_hz"],
            "MAX_F0_HZ": pitch["max_f0_hz"],
            "SILENCE_PEAK": pitch["silence_peak"],
        }
        for name, number in want.items():
            self.assertAlmostEqual(float(printed[name]), float(number), places=6)
        self.assertEqual(int(printed["UTTERANCE_GAP_HOPS"]), round(values["utterance"]["gap_s"] * rate))
        self.assertEqual(int(printed["UTTERANCE_MIN_HOPS"]), round(values["utterance"]["min_s"] * rate))
        self.assertEqual(int(printed["UTTERANCE_LEAD_HOPS"]), round(values["utterance"]["lead_s"] * rate))
        self.assertEqual(namespace["UTTERANCE_LEAD_HOPS"], int(printed["UTTERANCE_LEAD_HOPS"]))
        self.assertEqual(int(printed["WINDOW_HOPS"]), round(values["window_s"] * rate))
        self.assertEqual(namespace["WINDOW_HOPS"], int(printed["WINDOW_HOPS"]))

    def test_the_hash_follows_every_value_of_the_contract_and_c_holds_it_as_python(self) -> None:
        doc, grid = gen_contracts.load_yaml("listen.yaml"), gen_contracts.grid_values()
        values = gen_contracts.listen_values(grid)
        canonical = json.dumps(doc, sort_keys=True, separators=(",", ":")).encode()
        self.assertEqual(values["listen_hash"], int.from_bytes(hashlib.sha256(canonical).digest()[:4], "big"))
        original = gen_contracts.load_yaml
        hashes = set()
        for changed in (
            {**doc, "window_s": doc["window_s"] + 0.25},
            {**doc, "utterance": {**doc["utterance"], "lead_s": doc["utterance"]["lead_s"] + 0.25}},
            {**doc, "kaldi_pitch": {**doc["kaldi_pitch"], "delta_window": doc["kaldi_pitch"]["delta_window"] + 1}},
            {**doc, "pitch": {**doc["pitch"], "int8": {**doc["pitch"]["int8"], "row": "mse"}}},
        ):
            gen_contracts.load_yaml = lambda _, changed=changed: changed
            try:
                hashes.add(gen_contracts.listen_values(grid)["listen_hash"])
            finally:
                gen_contracts.load_yaml = original
        self.assertEqual(len(hashes | {values["listen_hash"]}), 5)
        header = (REPO / gen_contracts.COMMON_INC / "gen_listen.h").read_text()
        self.assertIn(f"#define GEN_LISTEN_HASH 0x{values['listen_hash']:08x}u", header)
        namespace: dict = {}
        exec(gen_contracts.gen_listen_py(values), namespace)
        self.assertEqual(namespace["HASH"], values["listen_hash"])

    def test_a_half_hop_rounds_to_even_as_python_does(self) -> None:
        doc, grid = gen_contracts.load_yaml("listen.yaml"), gen_contracts.grid_values()
        original = gen_contracts.load_yaml
        gen_contracts.load_yaml = lambda name: {**doc, "window_s": 1.0}
        try:
            values = gen_contracts.listen_values(grid)
        finally:
            gen_contracts.load_yaml = original
        self.assertEqual(grid["frames_per_s"], 62.5)
        self.assertEqual(values["window_hops"], 62)

    def test_a_value_that_is_not_a_number_is_refused(self) -> None:
        doc, grid = gen_contracts.load_yaml("listen.yaml"), gen_contracts.grid_values()
        original = gen_contracts.load_yaml
        for section, name, value in (
            ("features", "n_bands", "40"),
            ("pitch", "min_f0_hz", "40"),
            ("kaldi_pitch", "min_f0_hz", "40"),
            ("pitch", "stream", "yes"),
        ):
            bad = {**doc, section: {**doc[section], name: value}}
            gen_contracts.load_yaml = lambda _, bad=bad: bad
            try:
                with self.assertRaisesRegex(ValueError, f"{section}.{name}"):
                    gen_contracts.listen_values(grid)
            finally:
                gen_contracts.load_yaml = original


if __name__ == "__main__":
    unittest.main()


class AfeTests(unittest.TestCase):
    """afe.yaml reaches C and Python with the same numbers, and nothing else gets through."""

    def test_c_and_python_carry_every_number_of_the_contract(self) -> None:
        values = dict(gen_contracts.afe_values())
        namespace: dict = {}
        exec(gen_contracts.gen_afe_py(list(values.items()), gen_contracts.afe_modules()), namespace)
        lines = []
        for name, value in values.items():
            if isinstance(value, tuple):
                lines.append(f"    {{ static const double t[] = GEN_AFE_{name};")
                lines += [f'      printf("{name}[{i}] %.9g\\n", t[{i}]);' for i in range(len(value))]
                lines.append("    }")
            else:
                lines.append(f'    printf("{name} %.9g\\n", (double)GEN_AFE_{name});')
        probe = (
            '#include <stdio.h>\n#include "gen_afe.h"\nint main(void)\n{\n' + "\n".join(lines) + "\n    return 0;\n}\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            src, exe = Path(tmp) / "afe.c", Path(tmp) / "afe"
            src.write_text(probe)
            inc = REPO / gen_contracts.AFE_INC
            subprocess.run(["gcc", "-std=c11", "-Wall", "-Werror", f"-I{inc}", str(src), "-o", str(exe)], check=True)
            printed = dict(
                line.split() for line in subprocess.run([str(exe)], capture_output=True, text=True).stdout.splitlines()
            )
        for name, value in values.items():
            self.assertEqual(namespace[name], value)
            for key, number in (
                [(f"{name}[{i}]", v) for i, v in enumerate(value)] if isinstance(value, tuple) else [(name, value)]
            ):
                self.assertAlmostEqual(float(printed[key]), float(number), places=6)

    def test_a_negative_number_is_bracketed_for_the_preprocessor(self) -> None:
        self.assertEqual(gen_contracts.c_number(-3.0), "(-3.0f)")
        self.assertEqual(gen_contracts.c_number(8), "8")

    def test_the_module_list_turns_its_switches_on_and_the_rest_off(self) -> None:
        text = gen_contracts.gen_sdkconfig_afe(["vad"])
        self.assertIn("CONFIG_DSP_AFE_VAD_ENABLE=y\n", text)
        self.assertIn("# CONFIG_DSP_AFE_HPF_ENABLE is not set\n", text)
        self.assertEqual(text.count("CONFIG_DSP_AFE_"), len(gen_contracts.afe_switches()))

    def test_a_module_without_a_switch_is_refused(self) -> None:
        original = gen_contracts.load_yaml
        for bad in (["hpf", "sparkle"], ["vad", "vad"], "hpf"):
            gen_contracts.load_yaml = lambda name, bad=bad: {"version": 1, "modules": bad}
            try:
                with self.assertRaisesRegex(ValueError, "modules"):
                    gen_contracts.afe_modules()
            finally:
                gen_contracts.load_yaml = original

    def test_a_list_becomes_an_initializer(self) -> None:
        self.assertEqual(gen_contracts.c_value((1.5, -2.0, 3)), "{1.5f, (-2.0f), 3}")

    def test_a_value_that_is_not_a_number_is_refused(self) -> None:
        original = gen_contracts.load_yaml
        for bad in ("80", [80.0, "x"], [], True):
            gen_contracts.load_yaml = lambda name, bad=bad: {"version": 1, "hpf": {"cutoff_hz": bad}}
            try:
                with self.assertRaisesRegex(ValueError, "hpf.cutoff_hz"):
                    gen_contracts.afe_values()
            finally:
                gen_contracts.load_yaml = original


class LangViTest(unittest.TestCase):
    def patched(self, edit) -> None:
        doc = gen_contracts.load_yaml("lang_vi.yaml")
        edit(doc)
        original = gen_contracts.load_yaml
        gen_contracts.load_yaml = lambda name: doc
        try:
            gen_contracts.lang_vi_values()
        finally:
            gen_contracts.load_yaml = original

    def test_c_strings_escape_utf8_without_swallowing_the_next_digit(self) -> None:
        self.assertEqual(gen_contracts.c_str('à1"\\'), '"\\303\\2401\\042\\134"')

    def test_a_tone_form_that_is_not_its_base_with_the_mark_is_refused(self) -> None:
        with self.assertRaisesRegex(ValueError, "ặ"):
            self.patched(lambda doc: doc["vowels"]["a"].__setitem__(5, "ặ"))

    def test_a_key_yaml_reads_as_a_boolean_is_refused(self) -> None:
        with self.assertRaisesRegex(ValueError, "quote it"):
            self.patched(lambda doc: doc["rhymes"].__setitem__(True, ["", "O", "n"]))

    def test_a_rule_naming_an_unknown_unit_is_refused(self) -> None:
        with self.assertRaisesRegex(ValueError, "south rules"):
            self.patched(lambda doc: doc["dialect_rules"]["south"]["tone"].__setitem__("T3", "T9"))

    def test_the_c_tables_hold_every_row_of_the_contract(self) -> None:
        values = gen_contracts.lang_vi_values()
        header = gen_contracts.gen_lang_vi_h(values)
        for table in ("rhymes", "q_rhymes", "onsets", "dictionary"):
            self.assertIn(f"#define GEN_LANG_VI_N_{table.upper()} {len(values[table])}\n", header)
        self.assertEqual(len(values["letters"]), 2 * len(values["vowels"]) * len(values["tones"]) + 2)

    def test_the_tone_units_ai_engine_reads_are_the_ids_of_the_contracts_tones(self) -> None:
        values = gen_contracts.lang_vi_values()
        probe = (
            '#include <stdio.h>\n#include "gen_units.h"\nint main(void)\n{\n'
            '    for (int k = 0; k < GEN_UNITS_N_TONES; k++) { printf("%d\\n", GEN_UNITS_TONES[k]); }\n'
            "    return 0;\n}\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            src, exe = Path(tmp) / "units.c", Path(tmp) / "units"
            src.write_text(probe)
            inc = REPO / gen_contracts.COMMON_INC
            subprocess.run(["gcc", "-std=c11", "-Wall", "-Werror", f"-I{inc}", str(src), "-o", str(exe)], check=True)
            printed = subprocess.run([str(exe)], capture_output=True, text=True, check=True).stdout.split()
        self.assertEqual([int(p) for p in printed], [values["units"].index(t) for t in values["tones"]])
