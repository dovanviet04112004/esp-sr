#!/usr/bin/env python3
"""Generate C headers, Python modules and TypeScript from contracts/ (KEHOACH 4.2, 10.15).

One entry point for every target so CI can regenerate and diff in one step. The output is a
pure function of contracts/: running it twice must write identical bytes.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import pprint
import re
import struct
import sys
import unicodedata
from dataclasses import dataclass
from pathlib import Path

import yaml

REPO_ROOT = Path(__file__).resolve().parent.parent
CONTRACTS = REPO_ROOT / "contracts"

COMMON_INC = "firmware/components/common/include"
MQTT_INC = "firmware/components/net_mqtt/include"
AFE_INC = "firmware/components/dsp_afe/include"
APP_MAIN = "firmware/main"
ML_GEN = "ml/src/srpipe/generated"
HOST_GEN = "host/src/srhost/generated"
BACKEND_GEN = "backend/src/common/generated"
FRONTEND_GEN = "frontend/lib/generated"

UTF8_MAX_BYTES_PER_CHAR = 4
C_INT_TYPES = [
    ("uint8_t", 0, 255),
    ("int8_t", -128, 127),
    ("uint16_t", 0, 65535),
    ("int16_t", -32768, 32767),
    ("uint32_t", 0, 4294967295),
    ("int32_t", -2147483648, 2147483647),
    ("int64_t", -(2**63), 2**63 - 1),
]
STRUCT_FORMAT = {"u8": "B", "u16": "H", "u32": "I", "u64": "Q", "i16": "h", "i32": "i"}
C_FIELD_TYPE = {
    "u8": "uint8_t",
    "u16": "uint16_t",
    "u32": "uint32_t",
    "u64": "uint64_t",
    "i16": "int16_t",
    "i32": "int32_t",
}


def banner(source: str, mark: str) -> str:
    return (
        f"{mark} GENERATED FILE - DO NOT EDIT.\n"
        f"{mark} Source: {source}\n"
        f"{mark} Regenerate: python3 tools/gen_contracts.py\n"
    )


def load_yaml(name: str) -> dict:
    return yaml.safe_load((CONTRACTS / name).read_text(encoding="utf-8"))


def snake(name: str) -> str:
    return re.sub(r"(?<=[a-z0-9])([A-Z])", r"_\1", name).lower()


def pascal(name: str) -> str:
    return "".join(part[:1].upper() + part[1:] for part in re.split(r"_", snake(name)))


def c_int_type(node: dict) -> str:
    lo, hi = node["minimum"], node["maximum"]
    return next(t for t, tlo, thi in C_INT_TYPES if tlo <= lo and hi <= thi)


def string_bytes(node: dict) -> int:
    """Buffer size in bytes, NUL excluded; ASCII-patterned strings are one byte per character."""
    ascii_only = "pattern" in node and node["pattern"].isascii()
    return node["maxLength"] * (1 if ascii_only else UTF8_MAX_BYTES_PER_CHAR)


def grid_values() -> dict:
    grid = load_yaml("grid.yaml")
    canonical = "fs={sample_rate_hz};hop={hop_samples};fft={fft_size};window={window};v={version}".format(**grid)
    return {
        **grid,
        "n_bins": grid["fft_size"] // 2 + 1,
        "frames_per_s": grid["sample_rate_hz"] / grid["hop_samples"],
        "hop_us": grid["hop_samples"] * 1_000_000 // grid["sample_rate_hz"],
        "grid_hash": int.from_bytes(hashlib.sha256(canonical.encode()).digest()[:4], "big"),
        "canonical": canonical,
    }


def gen_grid_h(g: dict) -> str:
    return banner("contracts/grid.yaml", "//") + (
        "\n#pragma once\n\n"
        f"#define GEN_GRID_VERSION {g['version']}\n"
        f"#define GEN_GRID_SAMPLE_RATE_HZ {g['sample_rate_hz']}\n"
        f"#define GEN_GRID_HOP_SAMPLES {g['hop_samples']}\n"
        f"#define GEN_GRID_FFT_SIZE {g['fft_size']}\n"
        f"#define GEN_GRID_N_BINS {g['n_bins']}\n"
        f"#define GEN_GRID_HOP_US {g['hop_us']}\n"
        f"#define GEN_GRID_FRAMES_PER_S {g['frames_per_s']!r}f\n"
        f"#define GEN_GRID_WINDOW_{g['window'].upper()} 1\n"
        f'#define GEN_GRID_CANONICAL "{g["canonical"]}"\n'
        f"#define GEN_GRID_HASH 0x{g['grid_hash']:08x}u     // first 4 bytes of sha256(GEN_GRID_CANONICAL)\n"
    )


def gen_grid_py(g: dict) -> str:
    return banner("contracts/grid.yaml", "#") + (
        "\n"
        f"VERSION = {g['version']}\n"
        f"SAMPLE_RATE_HZ = {g['sample_rate_hz']}\n"
        f"HOP_SAMPLES = {g['hop_samples']}\n"
        f"FFT_SIZE = {g['fft_size']}\n"
        f"N_BINS = {g['n_bins']}\n"
        f"HOP_US = {g['hop_us']}\n"
        f"FRAMES_PER_S = {g['frames_per_s']!r}\n"
        f'WINDOW = "{g["window"]}"\n'
        f'GRID_CANONICAL = "{g["canonical"]}"\n'
        f"GRID_HASH = 0x{g['grid_hash']:08x}\n"
    )


def array_values(g: dict) -> dict:
    a = load_yaml("array.yaml")
    names = [c["name"] for c in a["channels"]]
    return {
        **a,
        "names": names,
        "phase_index": names.index(a["phase_reference"]),
        "zero_index": names.index(a["zero_degree_side"]),
        "max_delay_samples": a["spacing_m"] / a["speed_of_sound_m_s"] * g["sample_rate_hz"],
        "alias_hz": a["speed_of_sound_m_s"] / (2 * a["spacing_m"]),
    }


def gen_array_h(a: dict) -> str:
    lines = [
        banner("contracts/array.yaml", "//"),
        "#pragma once\n",
        f"#define GEN_ARRAY_VERSION {a['version']}",
        f"#define GEN_ARRAY_N_MICS {a['n_mics']}",
        f"#define GEN_ARRAY_SPACING_M {a['spacing_m']!r}f",
        f"#define GEN_ARRAY_SPEED_OF_SOUND_M_S {a['speed_of_sound_m_s']!r}f",
        f"#define GEN_ARRAY_PHASE_REFERENCE_INDEX {a['phase_index']}",
        f"#define GEN_ARRAY_ZERO_DEGREE_INDEX {a['zero_index']}",
        f"#define GEN_ARRAY_DOA_MIN_DEG {a['doa_range_deg'][0]}",
        f"#define GEN_ARRAY_DOA_MAX_DEG {a['doa_range_deg'][1]}",
        f"#define GEN_ARRAY_MAX_DELAY_SAMPLES {a['max_delay_samples']:.6f}f",
        f"#define GEN_ARRAY_ALIAS_HZ {a['alias_hz']:.3f}f",
    ]
    return "\n".join(lines) + "\n"


def gen_array_py(a: dict) -> str:
    return banner("contracts/array.yaml", "#") + (
        "\n"
        f"VERSION = {a['version']}\n"
        f"N_MICS = {a['n_mics']}\n"
        f"SPACING_M = {a['spacing_m']!r}\n"
        f"SPEED_OF_SOUND_M_S = {a['speed_of_sound_m_s']!r}\n"
        f"CHANNELS = {tuple(a['names'])!r}\n"
        f"PHASE_REFERENCE_INDEX = {a['phase_index']}\n"
        f"ZERO_DEGREE_INDEX = {a['zero_index']}\n"
        f"DOA_RANGE_DEG = {tuple(a['doa_range_deg'])!r}\n"
        f"MAX_DELAY_SAMPLES = {a['max_delay_samples']:.6f}\n"
        f"ALIAS_HZ = {a['alias_hz']:.3f}\n"
    )


LISTEN_NUMBERS = ("features", "kaldi_pitch")
# The pitch section's keys that name rather than count: its source, the row the chip runs, the streaming rule.
PITCH_NAMES = {"source": str, "int8": dict, "stream": bool}


def listen_values(g: dict) -> dict:
    """listen.yaml, checked to hold numbers only in features, kaldi_pitch and pitch past its names; the cut, the
    window and the pitch dims' windows also in hops of the grid, rounded as Python rounds them, so the board cuts
    where Gate 3 does; and the contract's hash, the first four bytes of sha256 of it as JSON with sorted keys, that a
    model image carries to be refused on another listener."""
    doc = load_yaml("listen.yaml")
    for section in LISTEN_NUMBERS:
        for name, value in doc[section].items():
            if not is_number(value):
                raise ValueError(f"listen.yaml {section}.{name} must be a number, got {value!r}")
    for name, value in doc["pitch"].items():
        if not isinstance(value, PITCH_NAMES.get(name, float | int)) or (
            name not in PITCH_NAMES and not is_number(value)
        ):
            raise ValueError(f"listen.yaml pitch.{name} is {value!r}, not a {PITCH_NAMES.get(name, 'number')}")
    rate = g["frames_per_s"]
    canonical = json.dumps(doc, sort_keys=True, separators=(",", ":"))
    return {
        **doc,
        "listen_hash": int.from_bytes(hashlib.sha256(canonical.encode()).digest()[:4], "big"),
        "gap_hops": round(doc["utterance"]["gap_s"] * rate),
        "min_hops": round(doc["utterance"]["min_s"] * rate),
        "lead_hops": round(doc["utterance"]["lead_s"] * rate),
        "window_hops": round(doc["window_s"] * rate),
        "pitch_left_frames": round(doc["pitch"]["normalization_left_s"] * rate),
        "pitch_right_frames": round(doc["pitch"]["normalization_right_s"] * rate),
    }


def c_initializer(fields: dict) -> str:
    """A designated initializer of a struct whose fields are named as the contract's keys."""
    return "{" + ", ".join(f".{name} = {c_number(value)}" for name, value in fields.items()) + "}"


def swift_dims_initializer(v: dict) -> str:
    """dsp_spec_swift_dims_config_t of the pitch section, its windows in frames."""
    pitch = v["pitch"]
    return c_initializer(
        {
            "confidence": float(pitch["confidence"]),
            "left_frames": v["pitch_left_frames"],
            "right_frames": v["pitch_right_frames"],
            "pov_scale": float(pitch["pov_scale"]),
            "pitch_scale": float(pitch["pitch_scale"]),
            "delta_scale": float(pitch["delta_pitch_scale"]),
        }
    )


def gen_listen_h(v: dict) -> str:
    lines = [
        banner("contracts/listen.yaml", "//"),
        "#pragma once\n",
        f"#define GEN_LISTEN_VERSION {v['version']}",
        f"#define GEN_LISTEN_HASH 0x{v['listen_hash']:08x}u // sha256 of the sorted JSON, 4 bytes",
        f"#define GEN_LISTEN_N_BANDS {v['features']['n_bands']}",
        f"#define GEN_LISTEN_MEL_CONFIG {c_initializer(v['features'])}       // dsp_spec_mel_config_t",
        f"#define GEN_LISTEN_KALDI_PITCH_CONFIG {c_initializer(v['kaldi_pitch'])}       // dsp_spec_pitch_config_t",
        f"#define GEN_LISTEN_PITCH_MIN_F0_HZ {c_number(v['pitch']['min_f0_hz'])}",
        f"#define GEN_LISTEN_PITCH_MAX_F0_HZ {c_number(v['pitch']['max_f0_hz'])}",
        f"#define GEN_LISTEN_PITCH_SILENCE_PEAK {c_number(v['pitch']['silence_peak'])}",
        f"#define GEN_LISTEN_SWIFT_DIMS_CONFIG {swift_dims_initializer(v)}       // dsp_spec_swift_dims_config_t",
        f"#define GEN_LISTEN_UTTERANCE_GAP_HOPS {v['gap_hops']}",
        f"#define GEN_LISTEN_UTTERANCE_MIN_HOPS {v['min_hops']}",
        f"#define GEN_LISTEN_UTTERANCE_LEAD_HOPS {v['lead_hops']}",
        f"#define GEN_LISTEN_WINDOW_HOPS {v['window_hops']}",
    ]
    return "\n".join(lines) + "\n"


def bessel_i0(x: float) -> float:
    """The modified Bessel function of order 0 by its series, to double precision."""
    total, term, k = 1.0, 1.0, 1
    while term > 1e-17 * total:
        term *= (x / (2.0 * k)) ** 2
        total += term
        k += 1
    return total


def float32(value: float) -> float:
    return struct.unpack("<f", struct.pack("<f", value))[0]


def headset_values() -> dict | None:
    """headset.yaml, the repo esp-sr-s31's alone, with the taps of dsp_rate's half-band filter; None without it.

    The filter is a Kaiser-windowed sinc cut at a quarter of the grid's rate. Of its 4k-1 taps the centre is 0.5 and
    every other one beside it is zero, so only the side taps, those an odd number of places from the centre, are kept,
    oldest first, each rounded to float32 here so the C and the mirror use the very same numbers (KEHOACH-S31 3.2).
    """
    if not (CONTRACTS / "headset.yaml").exists():
        return None
    h = load_yaml("headset.yaml")
    return {**h, "side": half_band_side(h["rate"]["taps"], float(h["rate"]["kaiser_beta"]))}


def half_band_side(taps: int, beta: float) -> list[float]:
    """The side taps of a half-band filter of taps taps, oldest first, in float32."""
    if taps < 3 or (taps + 1) % 4 != 0:
        raise SystemExit(f"headset.yaml: rate.taps {taps} is no half-band length 4k-1")
    centre = (taps - 1) // 2
    side = []
    for n in range(0, taps, 2):
        offset = n - centre
        ratio = 2.0 * n / (taps - 1) - 1.0
        window = bessel_i0(beta * math.sqrt(max(0.0, 1.0 - ratio * ratio))) / bessel_i0(beta)
        sinc = math.sin(math.pi * 0.5 * offset) / (math.pi * 0.5 * offset)
        side.append(float32(0.5 * sinc * window))
    return side


def gen_headset_h(h: dict) -> str:
    side = ", ".join(f"{value:.9g}f" for value in h["side"])
    return banner("contracts/headset.yaml", "//") + (
        "#pragma once\n\n"
        f"#define GEN_HEADSET_RATE_TAPS {h['rate']['taps']}\n"
        f"#define GEN_HEADSET_RATE_SIDE {len(h['side'])}\n"
        f"#define GEN_HEADSET_RATE_SIDE_TAPS {{{side}}}\n"
    )


def gen_headset_py(h: dict) -> str:
    side = ", ".join(repr(value) for value in h["side"])
    return banner("contracts/headset.yaml", "#") + (
        "\n"
        f"RATE_TAPS = {h['rate']['taps']}\n"
        f"RATE_KAISER_BETA = {float(h['rate']['kaiser_beta'])!r}\n"
        f"RATE_SIDE_TAPS = ({side},)\n"
    )


def gen_listen_py(v: dict) -> str:
    def literal(value: object) -> str:
        return pprint.pformat(value, width=112, sort_dicts=False)

    return banner("contracts/listen.yaml", "#") + (
        "\n"
        f"VERSION = {v['version']}\n"
        f"HASH = 0x{v['listen_hash']:08x}\n"
        f"FEATURES = {literal(v['features'])}\n"
        f"PITCH = {literal(v['pitch'])}\n"
        f"KALDI_PITCH = {literal(v['kaldi_pitch'])}\n"
        f"N_BANDS = {v['features']['n_bands']}\n"
        f"UTTERANCE_GAP_S = {v['utterance']['gap_s']!r}\n"
        f"UTTERANCE_MIN_S = {v['utterance']['min_s']!r}\n"
        f"UTTERANCE_LEAD_S = {v['utterance']['lead_s']!r}\n"
        f"UTTERANCE_GAP_HOPS = {v['gap_hops']}\n"
        f"UTTERANCE_MIN_HOPS = {v['min_hops']}\n"
        f"UTTERANCE_LEAD_HOPS = {v['lead_hops']}\n"
        f"WINDOW_S = {v['window_s']!r}\n"
        f"WINDOW_HOPS = {v['window_hops']}\n"
    )


def speaker_values(g: dict) -> dict:
    """speaker.yaml, checked to hold numbers only in features; the window in samples of the grid's rate, the pause, the
    wake word's share and the tail in its hops, the frames the front end makes of it, and the contract's hash, as listen_values takes it."""
    doc = load_yaml("speaker.yaml")
    for name, value in doc["features"].items():
        if not is_number(value):
            raise ValueError(f"speaker.yaml features.{name} must be a number, got {value!r}")
    f = doc["features"]
    window_samples = round(doc["window_s"] * g["sample_rate_hz"])
    canonical = json.dumps(doc, sort_keys=True, separators=(",", ":"))
    return {
        **doc,
        "speaker_hash": int.from_bytes(hashlib.sha256(canonical.encode()).digest()[:4], "big"),
        "window_samples": window_samples,
        "pause_hops": round(doc["pause_s"] * g["sample_rate_hz"] / g["hop_samples"]),
        "wake_hops": round(doc["wake_s"] * g["sample_rate_hz"] / g["hop_samples"]),
        "tail_hops": round(doc["tail_s"] * g["sample_rate_hz"] / g["hop_samples"]),
        "n_frames": 1 + (window_samples + 2 * (f["hop_samples"] // 2) - f["frame_samples"]) // f["hop_samples"],
    }


def gen_speaker_h(v: dict) -> str:
    fbank = {"window_samples": v["window_samples"], **v["features"]}
    lines = [
        banner("contracts/speaker.yaml", "//"),
        "#pragma once\n",
        f"#define GEN_SPEAKER_VERSION {v['version']}",
        f"#define GEN_SPEAKER_HASH 0x{v['speaker_hash']:08x}u // sha256 of the sorted JSON, 4 bytes",
        f"#define GEN_SPEAKER_WINDOW_SAMPLES {v['window_samples']}",
        f"#define GEN_SPEAKER_PAUSE_HOPS {v['pause_hops']}",
        f"#define GEN_SPEAKER_WAKE_HOPS {v['wake_hops']}",
        f"#define GEN_SPEAKER_TAIL_HOPS {v['tail_hops']}",
        f"#define GEN_SPEAKER_ENROL_COMMANDS {v['enrol_commands']}",
        f"#define GEN_SPEAKER_N_FRAMES {v['n_frames']}",
        f"#define GEN_SPEAKER_N_BANDS {v['features']['n_bands']}",
        f"#define GEN_SPEAKER_FBANK_CONFIG {c_initializer(fbank)}       // dsp_spec_spk_fbank_config_t",
    ]
    return "\n".join(lines) + "\n"


def gen_speaker_py(v: dict) -> str:
    return banner("contracts/speaker.yaml", "#") + (
        "\n"
        f"VERSION = {v['version']}\n"
        f"HASH = 0x{v['speaker_hash']:08x}\n"
        f"WINDOW_S = {v['window_s']!r}\n"
        f"WINDOW_SAMPLES = {v['window_samples']}\n"
        f"PAUSE_HOPS = {v['pause_hops']}\n"
        f"WAKE_HOPS = {v['wake_hops']}\n"
        f"TAIL_HOPS = {v['tail_hops']}\n"
        f"ENROL_COMMANDS = {v['enrol_commands']}\n"
        f"N_FRAMES = {v['n_frames']}\n"
        f"N_BANDS = {v['features']['n_bands']}\n"
        f"FEATURES = {pprint.pformat(v['features'], width=112, sort_dicts=False)}\n"
    )


AfeValue = int | float | tuple[int | float, ...]


def is_number(value: object) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


AFE_KCONFIG = "firmware/components/dsp_afe/Kconfig"
SDKCONFIG_AFE = "firmware/sdkconfig.afe"


def afe_switches() -> list[str]:
    """Module names in the order dsp_afe's Kconfig declares their DSP_AFE_<NAME>_ENABLE switches."""
    text = (REPO_ROOT / AFE_KCONFIG).read_text(encoding="utf-8")
    return [m.lower() for m in re.findall(r"^\s*config DSP_AFE_(\w+)_ENABLE\s*$", text, flags=re.MULTILINE)]


def afe_modules() -> list[str]:
    """modules: of afe.yaml, each a switch dsp_afe's Kconfig has."""
    modules = load_yaml("afe.yaml").get("modules", [])
    known = afe_switches()
    if not isinstance(modules, list) or any(m not in known for m in modules) or len(set(modules)) != len(modules):
        raise ValueError(f"afe.yaml modules must be distinct names out of {known}, got {modules!r}")
    return modules


def gen_sdkconfig_afe(modules: list[str]) -> str:
    """Every dsp_afe switch, on for the product's modules and explicitly off for the rest."""
    lines = [
        f"CONFIG_DSP_AFE_{m.upper()}_ENABLE=y" if m in modules else f"# CONFIG_DSP_AFE_{m.upper()}_ENABLE is not set"
        for m in afe_switches()
    ]
    return banner("contracts/afe.yaml", "#") + "\n".join(lines) + "\n"


def afe_values() -> list[tuple[str, AfeValue]]:
    """(MODULE_PARAM, value) for every number or list of numbers of afe.yaml; a list becomes a tuple."""
    doc = load_yaml("afe.yaml")
    doc.pop("modules", None)
    values: list[tuple[str, AfeValue]] = [("VERSION", doc.pop("version"))]
    for module, params in doc.items():
        for name, value in params.items():
            if isinstance(value, list) and value and all(is_number(v) for v in value):
                value = tuple(value)
            elif not is_number(value):
                raise ValueError(f"afe.yaml {module}.{name} must be a number or a list of numbers, got {value!r}")
            values.append((f"{module}_{name}".upper(), value))
    return values


def c_number(value: int | float) -> str:
    text = str(value) if isinstance(value, int) else f"{float(value)!r}f"
    return f"({text})" if value < 0 else text


def c_value(value: AfeValue) -> str:
    """A number, or a list as an initializer the caller gives a type: static const float t[] = GEN_AFE_X;"""
    return "{" + ", ".join(c_number(v) for v in value) + "}" if isinstance(value, tuple) else c_number(value)


def gen_afe_h(values: list[tuple[str, AfeValue]]) -> str:
    lines = [banner("contracts/afe.yaml", "//"), "#pragma once\n"]
    lines += [f"#define GEN_AFE_{name} {c_value(value)}" for name, value in values]
    return "\n".join(lines) + "\n"


def gen_afe_py(values: list[tuple[str, AfeValue]], modules: list[str]) -> str:
    lines = "".join(f"{name} = {value!r}\n" for name, value in values)
    return banner("contracts/afe.yaml", "#") + "\n" + lines + f"MODULES = {tuple(modules)!r}\n"


LANG_INC = "firmware/components/lang_vi/priv_include"
LANG_UNIT_NONE = 0xFF
LANG_RULE_KEYS = (
    "glide_drops_onset",
    "velar_codas",
    "velar_keep_after",
    "palatal_codas",
    "centralize",
    "centralize_before",
    "tone",
)
LANG_RHYME_ZERO_ONSET_ONLY = 1
LANG_RHYME_ONSET_ONLY = 2


def _lang_check(ok: bool, what: str) -> None:
    if not ok:
        raise ValueError(f"lang_vi.yaml: {what}")


def _lang_strings(node: object) -> list[str]:
    if isinstance(node, str):
        return [node]
    if isinstance(node, dict):
        return [s for k, v in node.items() for s in _lang_strings(k) + _lang_strings(v)]
    if isinstance(node, list):
        return [s for v in node for s in _lang_strings(v)]
    return []


def lang_vi_values() -> dict:
    """lang_vi.yaml, checked: units known, letters and marks as Unicode composes them, text in NFC lower case."""
    doc = load_yaml("lang_vi.yaml")
    tables = ("onsets", "rhymes", "q_rhymes", "symbols", "dictionary")
    _lang_check(all(isinstance(k, str) for t in tables for k in doc[t]), "YAML read a key as a non-string: quote it")
    units = doc["units"]
    _lang_check(len(set(units)) == len(units) < LANG_UNIT_NONE, "units must be distinct and fewer than 255")
    known = set(units)
    composed = {k: v for k, v in doc.items() if k != "tone_mark_aliases"}
    _lang_check(all(unicodedata.is_normalized("NFC", s) for s in _lang_strings(composed)), "strings must be NFC")
    n_dialects = len(doc["dialects"])
    tones, marks = doc["tones"], doc["tone_marks"]
    _lang_check(len(tones) == len(marks) and set(tones) <= known, "tones must be units, one mark each")
    for base, forms in doc["vowels"].items():
        _lang_check(len(forms) == len(tones) and forms[0] == base, f"vowel {base} needs its {len(tones)} tone forms")
        for form, mark in zip(forms, marks, strict=True):
            _lang_check(unicodedata.normalize("NFC", base + mark) == form, f"{form} is not {base} with its mark")
            _lang_check(len(form.upper()) == 1 and form.upper().lower() == form, f"{form} has no single upper case")
    for mark, pairs in doc["modifiers"].items():
        _lang_check(all(unicodedata.normalize("NFC", a + mark) == b for a, b in pairs.items()), f"modifier {mark!r}")
    _lang_check(all(unicodedata.normalize("NFC", a) == b for a, b in doc["tone_mark_aliases"].items()), "aliases")
    for spelling, per_dialect in doc["onsets"].items():
        _lang_check(len(per_dialect) == n_dialects and set(per_dialect) <= known, f"onset {spelling}")
    for table in ("rhymes", "q_rhymes"):
        for spelling, (glide, nucleus, coda) in doc[table].items():
            _lang_check(glide in ("", "w") and nucleus in known and coda in known | {""}, f"{table} {spelling}")
    _lang_check(set(doc["zero_onset_only"]) | set(doc["onset_only"]) <= set(doc["rhymes"]), "rhyme contexts")
    _lang_check(set(doc["checked_codas"]) | set(doc["checked_tones"]) <= known, "checked codas and tones")
    for dialect in doc["dialects"]:
        rules = doc["dialect_rules"][dialect]
        _lang_check(tuple(rules) == LANG_RULE_KEYS, f"{dialect} rules must be {LANG_RULE_KEYS}")
        _lang_check(set(_lang_strings(list(rules.values()))) <= known, f"{dialect} rules name unknown units")
    numbers = doc["numbers"]
    _lang_check(len(numbers["digits"]) == 10, "numbers need ten digits")
    _lang_check(all(len(numbers[k]) == n_dialects for k in ("thousand", "zero_tens")), "per-dialect number words")
    _lang_check(all(k == k.lower() for k in doc["dictionary"]), "dictionary keys must be lower case")
    letters = {}
    for base, forms in doc["vowels"].items():
        for tone, form in enumerate(forms):
            letters[form] = letters[form.upper()] = (base, tone)
    for extra in doc["extra_letters"]:
        letters[extra] = letters[extra.upper()] = (extra, 0)
    return {**doc, "letters": letters}


def c_str(text: str) -> str:
    """A C literal of text in UTF-8; other bytes as three-digit octal, which never swallows the next character."""
    body = "".join(chr(b) if 0x20 <= b < 0x7F and chr(b) not in '"\\' else f"\\{b:03o}" for b in text.encode("utf-8"))
    return f'"{body}"'


def _c_array(ctype: str, name: str, size: str, rows: list[str]) -> str:
    return f"static const {ctype} {name}[{size}] = {{\n" + "".join(f"    {r},\n" for r in rows) + "};\n"


def gen_units_h(v: dict) -> str:
    uid = {name: i for i, name in enumerate(v["units"])}
    return (
        banner("contracts/lang_vi.yaml", "//")
        + "\n#pragma once\n\n#include <stdint.h>\n\n"
        + f"#define GEN_UNITS_N_TONES {len(v['tones'])}\n\n"
        + "// lang_vi's tone units: every syllable's units end on exactly one of them.\n"
        + _c_array("uint8_t", "GEN_UNITS_TONES", "GEN_UNITS_N_TONES", [str(uid[t]) for t in v["tones"]])
    )


def gen_lang_vi_h(v: dict) -> str:
    uid = {name: i for i, name in enumerate(v["units"])}

    def unit(name: str) -> str:
        return str(uid[name]) if name else "GEN_LANG_VI_UNIT_NONE"

    def units(names: list[str]) -> str:
        return "{" + ", ".join(unit(n) for n in names) + "}"

    def pairs(mapping: dict) -> str:
        return "{" + ", ".join(f"{{{unit(a)}, {unit(b)}}}" for a, b in mapping.items()) + "}" if mapping else "{{0, 0}}"

    def rhymes(table: str) -> list[str]:
        flags = {s: LANG_RHYME_ZERO_ONSET_ONLY for s in v["zero_onset_only"]} if table == "rhymes" else {}
        flags |= {s: LANG_RHYME_ONSET_ONLY for s in v["onset_only"]} if table == "rhymes" else {}
        rows = v[table].items()
        return [f"{{{c_str(s)}, {unit(g)}, {unit(n)}, {unit(c)}, {flags.get(s, 0)}}}" for s, (g, n, c) in rows]

    rules = [v["dialect_rules"][d] for d in v["dialects"]]
    rule_max = max(len(r[k]) for r in rules for k in LANG_RULE_KEYS)
    spelling_rules = [(o, True, ls) for o, ls in v["front_only"].items()]
    spelling_rules += [(o, False, ls) for o, ls in v["never_front"].items()]
    front_max = max(len(ls) for _, _, ls in spelling_rules)
    onsets = sorted(v["onsets"].items(), key=lambda item: -len(item[0].encode("utf-8")))
    numbers = v["numbers"]
    tone_marks = [(m, t) for t, m in enumerate(v["tone_marks"]) if m]
    tone_marks += [(a, v["tone_marks"].index(m)) for a, m in v["tone_mark_aliases"].items()]
    modifiers = [(m, a, b) for m, ps in v["modifiers"].items() for a, b in ps.items()]
    counts = {
        "VERSION": v["version"],
        "N_UNITS": len(v["units"]),
        "N_DIALECTS": len(v["dialects"]),
        "N_TONES": len(v["tones"]),
        "N_VOWELS": len(v["vowels"]),
        "N_LETTERS": len(v["letters"]),
        "N_TONE_MARKS": len(tone_marks),
        "N_MODIFIERS": len(modifiers),
        "N_ONSETS": len(onsets),
        "N_SPELLING_RULES": len(spelling_rules),
        "FRONT_MAX": front_max,
        "N_NO_GLIDE": len(v["no_glide"]),
        "N_GI_SHARES_BEFORE": len(v["gi_shares_before"]),
        "N_GI_NEVER_BEFORE": len(v["gi_never_before"]),
        "N_RHYMES": len(v["rhymes"]),
        "N_Q_RHYMES": len(v["q_rhymes"]),
        "N_CHECKED_CODAS": len(v["checked_codas"]),
        "N_CHECKED_TONES": len(v["checked_tones"]),
        "RULE_MAX": rule_max,
        "NUMBER_MAX_DIGITS": numbers["max_digits"],
        "N_ORDINALS": len(numbers["ordinals"]),
        "N_SYMBOLS": len(v["symbols"]),
        "N_DICTIONARY": len(v["dictionary"]),
        "DICTIONARY_KEY_MAX_BYTES": max(len(k.encode("utf-8")) for k in v["dictionary"]),
    }
    out = [banner("contracts/lang_vi.yaml", "//"), "#pragma once\n", "#include <stdbool.h>", "#include <stdint.h>\n"]
    out += [f"#define GEN_LANG_VI_{name} {value}" for name, value in counts.items()]
    out += [
        f"#define GEN_LANG_VI_UNIT_NONE 0x{LANG_UNIT_NONE:02X}",
        f"#define GEN_LANG_VI_RHYME_ZERO_ONSET_ONLY {LANG_RHYME_ZERO_ONSET_ONLY}u",
        f"#define GEN_LANG_VI_RHYME_ONSET_ONLY {LANG_RHYME_ONSET_ONLY}u",
    ]
    for key in ("ten", "tens", "hundred", "million", "billion", "one_after_tens", "four_after_tens"):
        out.append(f"#define GEN_LANG_VI_NUMBER_{key.upper()} {c_str(numbers[key])}")
    for key in ("five_after_ten", "decimal_comma", "dot", "ordinal_word"):
        out.append(f"#define GEN_LANG_VI_NUMBER_{key.upper()} {c_str(numbers[key])}")
    out += [
        "",
        "typedef struct { uint32_t codepoint; uint32_t base; uint8_t tone; } gen_lang_vi_letter_t;",
        "typedef struct { uint32_t mark; uint8_t tone; } gen_lang_vi_tone_mark_t;",
        "typedef struct { uint32_t mark; uint32_t from; uint32_t to; } gen_lang_vi_modifier_t;",
        "typedef struct { const char *spelling; uint8_t units[GEN_LANG_VI_N_DIALECTS]; } gen_lang_vi_onset_t;",
        "typedef struct {",
        "    const char *onset;",
        "    bool only;",
        "    uint8_t n_letters;",
        "    uint32_t letters[GEN_LANG_VI_FRONT_MAX];",
        "} gen_lang_vi_spelling_rule_t;",
        "typedef struct {",
        "    const char *spelling;",
        "    uint8_t glide;",
        "    uint8_t nucleus;",
        "    uint8_t coda;",
        "    uint8_t flags;",
        "} gen_lang_vi_rhyme_t;",
        "typedef struct { uint8_t from; uint8_t to; } gen_lang_vi_pair_t;",
        "typedef struct {",
    ]
    for key in LANG_RULE_KEYS:
        kind = "gen_lang_vi_pair_t" if isinstance(rules[0][key], dict) else "uint8_t"
        out += [f"    uint8_t n_{key};", f"    {kind} {key}[GEN_LANG_VI_RULE_MAX];"]
    out += [
        "} gen_lang_vi_dialect_rules_t;",
        "typedef struct { uint32_t value; const char *word; } gen_lang_vi_ordinal_t;",
        "typedef struct { uint32_t codepoint; const char *text; } gen_lang_vi_symbol_t;",
        "typedef struct { const char *key; const char *text; } gen_lang_vi_entry_t;",
        "",
    ]
    out.append(_c_array("char *const", "GEN_LANG_VI_UNIT_NAMES", "GEN_LANG_VI_N_UNITS", [c_str(u) for u in v["units"]]))
    out.append(_c_array("uint8_t", "GEN_LANG_VI_TONE_UNITS", "GEN_LANG_VI_N_TONES", [unit(t) for t in v["tones"]]))
    out.append(
        _c_array(
            "uint32_t",
            "GEN_LANG_VI_VOWEL_FORMS",
            "GEN_LANG_VI_N_VOWELS][GEN_LANG_VI_N_TONES",
            ["{" + ", ".join(f"0x{ord(f):04X}" for f in forms) + "}" for forms in v["vowels"].values()],
        )
    )
    out.append(
        _c_array(
            "gen_lang_vi_letter_t",
            "GEN_LANG_VI_LETTERS",
            "GEN_LANG_VI_N_LETTERS",
            [f"{{0x{ord(c):04X}, 0x{ord(b):04X}, {t}}}" for c, (b, t) in v["letters"].items()],
        )
    )
    out.append(
        _c_array(
            "gen_lang_vi_tone_mark_t",
            "GEN_LANG_VI_TONE_MARKS",
            "GEN_LANG_VI_N_TONE_MARKS",
            [f"{{0x{ord(m):04X}, {t}}}" for m, t in tone_marks],
        )
    )
    out.append(
        _c_array(
            "gen_lang_vi_modifier_t",
            "GEN_LANG_VI_MODIFIERS",
            "GEN_LANG_VI_N_MODIFIERS",
            [f"{{0x{ord(m):04X}, 0x{ord(a):04X}, 0x{ord(b):04X}}}" for m, a, b in modifiers],
        )
    )
    out.append(
        _c_array(
            "gen_lang_vi_onset_t",
            "GEN_LANG_VI_ONSETS",
            "GEN_LANG_VI_N_ONSETS",
            [f"{{{c_str(s)}, {units(us)}}}" for s, us in onsets],
        )
    )
    out.append(
        _c_array(
            "gen_lang_vi_spelling_rule_t",
            "GEN_LANG_VI_SPELLING_RULES",
            "GEN_LANG_VI_N_SPELLING_RULES",
            [
                f"{{{c_str(o)}, {'true' if only else 'false'}, {len(ls)}, "
                + "{"
                + ", ".join(f"0x{ord(ch):04X}" for ch in ls)
                + "}}"
                for o, only, ls in spelling_rules
            ],
        )
    )
    out.append(
        _c_array("char *const", "GEN_LANG_VI_NO_GLIDE", "GEN_LANG_VI_N_NO_GLIDE", [c_str(o) for o in v["no_glide"]])
    )
    out.append(
        _c_array(
            "uint32_t",
            "GEN_LANG_VI_GI_SHARES_BEFORE",
            "GEN_LANG_VI_N_GI_SHARES_BEFORE",
            [f"0x{ord(ch):04X}" for ch in v["gi_shares_before"]],
        )
    )
    out.append(
        _c_array(
            "uint32_t",
            "GEN_LANG_VI_GI_NEVER_BEFORE",
            "GEN_LANG_VI_N_GI_NEVER_BEFORE",
            [f"0x{ord(ch):04X}" for ch in v["gi_never_before"]],
        )
    )
    out.append(_c_array("gen_lang_vi_rhyme_t", "GEN_LANG_VI_RHYMES", "GEN_LANG_VI_N_RHYMES", rhymes("rhymes")))
    out.append(_c_array("gen_lang_vi_rhyme_t", "GEN_LANG_VI_Q_RHYMES", "GEN_LANG_VI_N_Q_RHYMES", rhymes("q_rhymes")))
    out.append(
        _c_array(
            "uint8_t", "GEN_LANG_VI_CHECKED_CODAS", "GEN_LANG_VI_N_CHECKED_CODAS", [unit(c) for c in v["checked_codas"]]
        )
    )
    out.append(
        _c_array(
            "uint8_t", "GEN_LANG_VI_CHECKED_TONES", "GEN_LANG_VI_N_CHECKED_TONES", [unit(t) for t in v["checked_tones"]]
        )
    )
    rule_rows = []
    for r in rules:
        fields = []
        for key in LANG_RULE_KEYS:
            body = pairs(r[key]) if isinstance(r[key], dict) else units(r[key]) if r[key] else "{0}"
            fields.append(f".n_{key} = {len(r[key])}, .{key} = {body}")
        rule_rows.append("{" + ", ".join(fields) + "}")
    out.append(
        _c_array("gen_lang_vi_dialect_rules_t", "GEN_LANG_VI_DIALECT_RULES", "GEN_LANG_VI_N_DIALECTS", rule_rows)
    )
    out.append(_c_array("char *const", "GEN_LANG_VI_NUMBER_DIGITS", "10", [c_str(d) for d in numbers["digits"]]))
    for key in ("thousand", "zero_tens"):
        out.append(
            _c_array(
                "char *const",
                f"GEN_LANG_VI_NUMBER_{key.upper()}",
                "GEN_LANG_VI_N_DIALECTS",
                [c_str(w) for w in numbers[key]],
            )
        )
    out.append(
        _c_array(
            "gen_lang_vi_ordinal_t",
            "GEN_LANG_VI_ORDINALS",
            "GEN_LANG_VI_N_ORDINALS",
            [f"{{{n}, {c_str(w)}}}" for n, w in numbers["ordinals"].items()],
        )
    )
    out.append(
        _c_array(
            "gen_lang_vi_symbol_t",
            "GEN_LANG_VI_SYMBOLS",
            "GEN_LANG_VI_N_SYMBOLS",
            [f"{{0x{ord(s):04X}, {c_str(t)}}}" for s, t in v["symbols"].items()],
        )
    )
    out.append(
        _c_array(
            "gen_lang_vi_entry_t",
            "GEN_LANG_VI_DICTIONARY",
            "GEN_LANG_VI_N_DICTIONARY",
            [f"{{{c_str(k)}, {c_str(t)}}}" for k, t in v["dictionary"].items()],
        )
    )
    return "\n".join(out)


def gen_lang_vi_py(v: dict) -> str:
    names = [
        "version",
        "dialects",
        "units",
        "tones",
        "tone_marks",
        "tone_mark_aliases",
        "vowels",
        "modifiers",
        "extra_letters",
        "letters",
        "onsets",
        "front_only",
        "never_front",
        "no_glide",
        "gi_shares_before",
        "gi_never_before",
        "rhymes",
        "zero_onset_only",
        "onset_only",
        "q_rhymes",
        "checked_codas",
        "checked_tones",
        "dialect_rules",
        "numbers",
        "symbols",
        "dictionary",
    ]
    body = "".join(f"{n.upper()} = {pprint.pformat(v[n], width=116, sort_dicts=False)}\n" for n in names)
    # Combining marks only ever sit inside string literals here; escaped, they stay visible.
    body = "".join(f"\\u{ord(ch):04x}" if unicodedata.category(ch) == "Mn" else ch for ch in body)
    return banner("contracts/lang_vi.yaml", "#") + "\n" + body


def stream_values() -> dict:
    f = load_yaml("stream/frame.yaml")
    offset, fields = 0, []
    for field in f["header"]:
        size = int(field["type"][1:]) // 8
        if offset % size:
            sys.exit(f"stream/frame.yaml: {field['name']} is not aligned")
        fields.append({**field, "offset": offset})
        offset += size
    if offset != f["header_bytes"]:
        sys.exit(f"stream/frame.yaml: header is {offset} bytes, header_bytes says {f['header_bytes']}")
    return {**f, "fields": fields, "magic_u32": int.from_bytes(f["magic"].encode("ascii"), "little")}


def gen_stream_h(s: dict) -> str:
    out = [
        banner("contracts/stream/frame.yaml", "//"),
        "#pragma once\n",
        "#include <stddef.h>",
        "#include <stdint.h>\n",
    ]
    out.append(f'#define GEN_STREAM_MAGIC 0x{s["magic_u32"]:08x}u     // "{s["magic"]}" little-endian')
    out.append(f"#define GEN_STREAM_VERSION {s['version']}")
    out.append(f"#define GEN_STREAM_HEADER_BYTES {s['header_bytes']}\n")
    out.append("typedef enum {")
    out += [f"    GEN_STREAM_MODE_{m['name'].upper()} = {m['id']}," for m in s["modes"]]
    out.append("} gen_stream_mode_t;\n")
    out.append("typedef enum {")
    out += [f"    GEN_STREAM_FORMAT_{fm['name'].upper()} = {fm['id']}," for fm in s["formats"]]
    out.append("} gen_stream_format_t;\n")
    out.append("typedef struct {")
    out += [f"    {C_FIELD_TYPE[fl['type']]} {fl['name']};" for fl in s["fields"]]
    out.append("} gen_stream_header_t;\n")
    out.append('_Static_assert(sizeof(gen_stream_header_t) == GEN_STREAM_HEADER_BYTES, "stream header size");')
    out += [
        f'_Static_assert(offsetof(gen_stream_header_t, {fl["name"]}) == {fl["offset"]}, "{fl["name"]} offset");'
        for fl in s["fields"]
    ]
    out.append("\n/** Channels a frame carries in this mode; 0 for an unknown mode.\n *  @ctx any | non-blocking\n */")
    out.append("static inline uint8_t gen_stream_mode_channels(gen_stream_mode_t mode)\n{\n    switch (mode) {")
    out += [f"    case GEN_STREAM_MODE_{m['name'].upper()}: return {len(m['channels'])};" for m in s["modes"]]
    out.append("    default: return 0;\n    }\n}")
    return "\n".join(out) + "\n"


def gen_stream_py(s: dict) -> str:
    fmt = "<" + "".join(STRUCT_FORMAT[fl["type"]] for fl in s["fields"])
    modes = {m["id"]: (m["name"], len(m["channels"]), tuple(m["channels"])) for m in s["modes"]}
    formats = {fm["id"]: (fm["name"], fm["bytes"]) for fm in s["formats"]}
    return banner("contracts/stream/frame.yaml", "#") + (
        "\nimport struct\n\n"
        f"MAGIC = {s['magic'].encode('ascii')!r}\n"
        f"MAGIC_U32 = 0x{s['magic_u32']:08x}\n"
        f"VERSION = {s['version']}\n"
        f"HEADER_BYTES = {s['header_bytes']}\n"
        f'HEADER = struct.Struct("{fmt}")\n'
        f"HEADER_FIELDS = {tuple(fl['name'] for fl in s['fields'])!r}\n"
        f"MODES = {modes!r}\n"
        f"FORMATS = {formats!r}\n"
    )


def laid_out(where: str, layout: list[dict], expected_bytes: int) -> list[dict]:
    """The fields of a little-endian layout with their offsets; exits unless each sits on its own alignment.

    where names the yaml and the key, as "vision.yaml: chunk.header".
    """
    offset, fields = 0, []
    for field in layout:
        size = int(field["type"][1:]) // 8
        if offset % size:
            sys.exit(f"{where}.{field['name']} is not aligned")
        fields.append({**field, "offset": offset})
        offset += size
    if offset != expected_bytes:
        sys.exit(f"{where} is {offset} bytes, the yaml says {expected_bytes}")
    return fields


def magic_u32(text: str) -> int:
    return int.from_bytes(text.encode("ascii"), "little")


IMU_SAMPLE_BYTES = 12  # six int16 a sample, as nav.log.imu says

# The raw log's layouts (KEHOACH 3.20): yaml key, C type, the key of its size.
NAV_LAYOUTS = (
    ("header", "gen_sensing_nav_header_t", "header_bytes"),
    ("record", "gen_sensing_nav_record_t", "record_bytes"),
    ("imu", "gen_sensing_nav_imu_t", "imu_bytes"),
    ("nmea", "gen_sensing_nav_nmea_t", "nmea_bytes"),
    ("event", "gen_sensing_nav_event_t", "event_bytes"),
    ("temp", "gen_sensing_nav_temp_t", "temp_bytes"),
)

# The walked track's layouts (KEHOACH 3.20): yaml key, C type, the key of its size.
TRACK_LAYOUTS = (
    ("header", "gen_sensing_track_header_t", "header_bytes"),
    ("point", "gen_sensing_track_point_t", "point_bytes"),
    ("stop", "gen_sensing_track_stop_t", "stop_bytes"),
)


def vision_values() -> dict:
    v = load_yaml("vision.yaml")
    chunk = v["chunk"]
    fields = laid_out("vision.yaml: chunk.header", chunk["header"], chunk["header_bytes"])
    return {**v, "fields": fields, "magic_u32": magic_u32(chunk["magic"])}


def sensing_values() -> dict:
    s = load_yaml("sensing.yaml")
    log = s["nav"]["log"]
    nav_layouts = {key: laid_out(f"sensing.yaml: nav.log.{key}", log[key], log[size]) for key, _, size in NAV_LAYOUTS}
    kinds = s["nav"]["file"]["kinds"]
    if sorted(kinds.values()) != list(range(1, len(kinds) + 1)):
        sys.exit("sensing.yaml: nav.file.kinds must number 1, 2, … in some order")
    imu = s["nav"]["imu"]
    filled_per_drain = imu["drain_ms"] * imu["rate_hz"] * IMU_SAMPLE_BYTES // 1000
    if imu["batch_max"] * IMU_SAMPLE_BYTES > imu["fifo_bytes"] or filled_per_drain >= imu["fifo_bytes"]:
        sys.exit("sensing.yaml: nav.imu.batch_max and drain_ms must fit the FIFO between two drains")
    if s["gps"]["hold_s"] % s["gps"]["minute_s"] != 0:
        sys.exit("sensing.yaml: gps.hold_s must be a whole number of gps.minute_s")
    track = s["nav"]["track"]
    track_layouts = {
        key: laid_out(f"sensing.yaml: nav.track.{key}", track[key], track[size]) for key, _, size in TRACK_LAYOUTS
    }
    if len(track["motions"]) > track["motion_lost"]:
        sys.exit("sensing.yaml: nav.track.motion_lost must lie past every motion's index")
    return {**s, "nav_layouts": nav_layouts, "track_layouts": track_layouts}


def c_struct(type_name: str, fields: list[dict], size_macro: str) -> list[str]:
    """A packed-by-alignment C struct of a yaml layout, with its size and every offset pinned."""
    out = ["typedef struct {"]
    out += [f"    {C_FIELD_TYPE[fl['type']]} {fl['name']};" for fl in fields]
    out.append(f"}} {type_name};\n")
    out.append(f'_Static_assert(sizeof({type_name}) == {size_macro}, "{type_name} size");')
    out += [
        f'_Static_assert(offsetof({type_name}, {fl["name"]}) == {fl["offset"]}, "{type_name} {fl["name"]}");'
        for fl in fields
    ]
    return [*out, ""]


def nav_number(value: object) -> str:
    """A yaml number as a C literal that reads back the same: ints stay ints, floats keep Python's shortest repr."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        sys.exit(f"sensing.yaml: nav wants a number, got {value!r}")
    return str(value) if isinstance(value, int) else repr(float(value))


def gen_nav_h(s: dict) -> list[str]:
    nav = s["nav"]
    imu, log = nav["imu"], nav["log"]
    out = [f"#define GEN_SENSING_NAV_TICK_MS {nav['tick_ms']}"]
    out.append(f"#define GEN_SENSING_NAV_REPORT_MOVING_S {nav['report_moving_s']}")
    # dsp_nav reads these as srpipe.dsp.nav does, each through the same float or double steps (KEHOACH 3.20).
    for section in ("att", "steps", "motion", "fuse"):
        out += [
            f"#define GEN_SENSING_NAV_{section.upper()}_{key.upper()} {nav_number(value)}"
            for key, value in nav[section].items()
        ]
    camera = nav["camera"]
    for key in ("axis", "up"):
        values = ", ".join(f"{float(x)!r}f" for x in camera[key])
        out.append(f"#define GEN_SENSING_NAV_CAMERA_{key.upper()} {{{values}}}")
    out += [
        f"#define GEN_SENSING_NAV_CAMERA_{key.upper()} {nav_number(camera[key])}"
        for key in ("pitch_max_deg", "azimuth_sigma_max_deg")
    ]
    out += [f"#define GEN_SENSING_NAV_IMU_{key.upper()} {value}" for key, value in imu.items()]
    out.append(f"#define GEN_SENSING_NAV_LOG_MAX_S {log['max_s']}")
    out.append(f"#define GEN_SENSING_NAV_LOG_FILE_S {log['file_s']}")
    out.append(f'#define GEN_SENSING_NAV_LOG_FOLDER "{log["folder"]}"')
    out.append(f'#define GEN_SENSING_NAV_LOG_PENDING "{log["pending"]}"')
    out.append(f'#define GEN_SENSING_NAV_LOG_MAGIC 0x{magic_u32(log["magic"]):08x}u // "{log["magic"]}" little-endian')
    out.append(f"#define GEN_SENSING_NAV_LOG_VERSION {log['version']}")
    for _, _, size in NAV_LAYOUTS:
        out.append(f"#define GEN_SENSING_NAV_LOG_{size.upper()} {log[size]}")
    out += [f"#define GEN_SENSING_NAV_LOG_TYPE_{name.upper()} {code}" for name, code in log["types"].items()]
    out.append(f"#define GEN_SENSING_NAV_LOG_IMU_FLAG_GAP {log['imu_flag_gap']}")
    out += [f"#define GEN_SENSING_NAV_LOG_EVENT_{name.upper()} {code}" for name, code in log["events"].items()]
    out += [f"#define GEN_SENSING_NAV_FILE_{name} {code}" for name, code in nav["file"]["kinds"].items()]
    out.append(f"#define GEN_SENSING_NAV_TRK_BUFFER_BYTES {nav['trk_buffer_bytes']}\n")
    for key, type_name, size in NAV_LAYOUTS:
        out += c_struct(type_name, s["nav_layouts"][key], f"GEN_SENSING_NAV_LOG_{size.upper()}")
    return out + gen_track_h(s)


def gen_track_h(s: dict) -> list[str]:
    track = s["nav"]["track"]
    out = [
        f"#define GEN_SENSING_NAV_TRACK_{key.upper()} {track[key]}"
        for key in ("moving_s", "still_s", "file_s", "link_points", "reserve_bytes")
    ]
    out += [f'#define GEN_SENSING_NAV_TRACK_{key.upper()} "{track[key]}"' for key in ("folder", "pending", "open")]
    out.append(
        f'#define GEN_SENSING_NAV_TRACK_MAGIC 0x{magic_u32(track["magic"]):08x}u // "{track["magic"]}" little-endian'
    )
    out.append(f"#define GEN_SENSING_NAV_TRACK_VERSION {track['version']}")
    out += [f"#define GEN_SENSING_NAV_TRACK_{size.upper()} {track[size]}" for _, _, size in TRACK_LAYOUTS]
    out += [f"#define GEN_SENSING_NAV_TRACK_TYPE_{name.upper()} {code}" for name, code in track["types"].items()]
    out += [f"#define GEN_SENSING_NAV_TRACK_MOTION_{name} {i}" for i, name in enumerate(track["motions"])]
    out.append(f"#define GEN_SENSING_NAV_TRACK_MOTION_LOST {track['motion_lost']}")
    out += [f"#define GEN_SENSING_NAV_TRACK_SOURCE_{name} {i}" for i, name in enumerate(track["sources"])]
    out.append(f"#define GEN_SENSING_NAV_TRACK_FLAG_MOVING {track['flag_moving']}")
    out.append(f"#define GEN_SENSING_NAV_TRACK_FLAG_ALT {track['flag_alt']}\n")
    for key, type_name, size in TRACK_LAYOUTS:
        out += c_struct(type_name, s["track_layouts"][key], f"GEN_SENSING_NAV_TRACK_{size.upper()}")
    return out


# The picture check's thresholds, the fields of svc_vision_quality_limits_t (KEHOACH 3.19).
QUALITY_KEYS = (
    "dark_mean_max",
    "bright_level",
    "bright_share_max_permille",
    "sharp_min",
    "small_area_min_permille",
    "edge_px",
    "cut_area_max_permille",
)


def gen_vision_h(v: dict) -> str:
    camera, detect, chunk = v["camera"], v["detect"], v["chunk"]
    out = [banner("contracts/vision.yaml", "//"), "#pragma once\n", "#include <stddef.h>", "#include <stdint.h>\n"]
    out.append(f'#define GEN_VISION_COMMAND_PHOTO "{v["commands"]["photo"]}"')
    out.append(f'#define GEN_VISION_COMMAND_JOURNAL "{v["commands"]["journal"]}"')
    out.append(f"#define GEN_VISION_FULL_WIDTH {camera['full_width']}")
    out.append(f"#define GEN_VISION_FULL_HEIGHT {camera['full_height']}")
    out.append(f"#define GEN_VISION_FULL_FRAME_SIZE {camera['full_frame_size']}")
    out.append(f"#define GEN_VISION_FULL_JPEG_QUALITY {camera['full_jpeg_quality']}")
    ladder = camera["full_quality_ladder"]
    if (
        ladder != sorted(ladder)
        or ladder[0] != camera["full_jpeg_quality"]
        or ladder[-1] > camera["full_settle_quality"]
    ):
        raise ValueError(
            "vision.yaml full_quality_ladder must rise from full_jpeg_quality to at most full_settle_quality"
        )
    out.append(f"#define GEN_VISION_FULL_SETTLE_QUALITY {camera['full_settle_quality']}")
    out.append(f"#define GEN_VISION_FULL_QUALITY_STEPS {len(ladder)}")
    out.append("#define GEN_VISION_FULL_QUALITY_LADDER {" + ", ".join(str(q) for q in ladder) + "}")
    out.append(f"#define GEN_VISION_FULL_SIZE_EXPONENT {float(camera['full_size_exponent'])!r}f")
    out.append(f"#define GEN_VISION_FULL_FILL_MAX {float(camera['full_fill_max'])!r}f")
    out.append(f"#define GEN_VISION_XCLK_HZ {camera['xclk_hz']}")
    out.append(f"#define GEN_VISION_SETTLE_FRAMES_MIN {camera['settle_frames_min']}")
    out.append(f"#define GEN_VISION_SETTLE_FRAMES_MAX {camera['settle_frames_max']}")
    out.append(f"#define GEN_VISION_STILL_FRAMES {camera['still_frames']}")
    out.append(f"#define GEN_VISION_STILL_GAIN_RATIO {float(camera['still_gain_ratio'])!r}f")
    out.append(f"#define GEN_VISION_FOCUS_TIMEOUT_MS {camera['focus_timeout_ms']}")
    out.append(f"#define GEN_VISION_PREVIEW_HOLD_MS {camera['preview_hold_ms']}")
    out.append(f"#define GEN_VISION_VFLIP {camera['vflip']}")
    out.append(f"#define GEN_VISION_TURN_DEG {camera['turn_deg']}")
    out.append(f"#define GEN_VISION_DECODE_WIDTH {detect['decode_width']}")
    out.append(f"#define GEN_VISION_DECODE_HEIGHT {detect['decode_height']}")
    out.append(f"#define GEN_VISION_BOXES_MAX {detect['boxes_max']}")
    quality = v["quality"]
    if not (quality["dark_mean_max"] <= 255 and quality["bright_level"] <= 255):
        raise SystemExit("vision.yaml quality.dark_mean_max and quality.bright_level are luma, at most 255")
    if any(
        quality[k] > 1000 for k in ("bright_share_max_permille", "small_area_min_permille", "cut_area_max_permille")
    ):
        raise SystemExit("vision.yaml quality's permille thresholds are at most 1000")
    for key in QUALITY_KEYS:
        out.append(f"#define GEN_VISION_QUALITY_{key.upper()} {quality[key]}")
    note = v["note"]
    out.append(f"#define GEN_VISION_NOTE_START_S {float(note['start_s'])}f")
    out.append(f"#define GEN_VISION_NOTE_END_SILENCE_S {float(note['end_silence_s'])}f")
    out.append(f"#define GEN_VISION_NOTE_MAX_S {float(note['max_s'])}f")
    out.append(f"#define GEN_VISION_NOTE_BUFFER_S {float(note['buffer_s'])}f")
    out.append(f"#define GEN_VISION_NOTE_CARD_BLOCK_BYTES {note['card_block_bytes']}")
    outbox = v["outbox"]
    out.append(f"#define GEN_VISION_OUTBOX_RETRY_S {outbox['retry_s']}")
    out.append(f"#define GEN_VISION_OUTBOX_AGAIN_S {outbox['again_s']}")
    out.append(f"#define GEN_VISION_OUTBOX_BATCH {outbox['batch']}")
    out.append(f"#define GEN_VISION_OUTBOX_STEP_WAIT_MS {outbox['step_wait_ms']}")
    out.append(f"#define GEN_VISION_OUTBOX_CARD_FREE_MIN_PCT {outbox['card_free_min_pct']}")
    out.append(f"#define GEN_VISION_OUTBOX_CARD_FREE_TARGET_PCT {outbox['card_free_target_pct']}")
    clock = v["clock"]
    out.append(f"#define GEN_VISION_CLOCK_YEAR_MIN {clock['year_min']}")
    out.append(f"#define GEN_VISION_CLOCK_WINDOW_S {clock['window_s']}")
    out.append(f'#define GEN_VISION_CLOCK_TZ "{clock["tz"]}"')
    out.append(f'#define GEN_VISION_CHUNK_MAGIC 0x{v["magic_u32"]:08x}u // "{chunk["magic"]}" little-endian')
    out.append(f"#define GEN_VISION_CHUNK_VERSION {v['version']}")
    out.append(f"#define GEN_VISION_CHUNK_HEADER_BYTES {chunk['header_bytes']}")
    out.append(f"#define GEN_VISION_CHUNK_PAYLOAD_BYTES {chunk['payload_bytes']}")
    out.append(f"#define GEN_VISION_CHUNK_FLAG_PREVIEW {chunk['flag_preview']}")
    out.append(f"#define GEN_VISION_CHUNK_FLAG_FULL {chunk['flag_full']}")
    out.append(f"#define GEN_VISION_CHUNK_FLAG_LATE {chunk['flag_late']}\n")
    out.append("typedef struct {")
    out += [f"    {C_FIELD_TYPE[fl['type']]} {fl['name']};" for fl in v["fields"]]
    out.append("} gen_vision_chunk_header_t;\n")
    out.append(
        '_Static_assert(sizeof(gen_vision_chunk_header_t) == GEN_VISION_CHUNK_HEADER_BYTES, "chunk header size");'
    )
    out += [
        f'_Static_assert(offsetof(gen_vision_chunk_header_t, {fl["name"]}) == {fl["offset"]}, "{fl["name"]} offset");'
        for fl in v["fields"]
    ]
    return "\n".join(out).rstrip("\n") + "\n"


def gen_sensing_h(s: dict) -> str:
    out = [banner("contracts/sensing.yaml", "//"), "#pragma once\n", "#include <stddef.h>", "#include <stdint.h>\n"]
    out.append(f"#define GEN_SENSING_PERIOD_MS {s['period_ms']}")
    out.append(f"#define GEN_SENSING_REPORT_S {s['report_s']}")
    out.append(f"#define GEN_SENSING_REPORT_MIN_S {s['report_min_s']}")
    out.append(f"#define GEN_SENSING_IR_RELEASE_MS {s['ir_release_ms']}")
    gps = s["gps"]
    for key in ("satellites_min", "hdop_e1_max", "stale_s", "moving_cm_s", "moving_s", "still_s", "moved_m", "moved_s"):
        out.append(f"#define GEN_SENSING_GPS_{key.upper()} {gps[key]}")
    out.append(f"#define GEN_SENSING_GPS_MINUTE_S {gps['minute_s']}")
    out.append(f"#define GEN_SENSING_GPS_HOLD_S {gps['hold_s']}\n")
    out += gen_nav_h(s)
    return "\n".join(out).rstrip("\n") + "\n"


def gen_sensing_py(s: dict) -> str:
    return banner("contracts/sensing.yaml", "#") + (
        f"\nREPORT_S = {s['report_s']}\n"
        f"NAV_LOG_MAX_S = {s['nav']['log']['max_s']}\n"
        f"FILE_KINDS = {dict(s['nav']['file']['kinds'])!r}\n"
    )


def ts_layout(name: str, fields: list[dict]) -> str:
    rows = "".join(f'  {{ name: "{fl["name"]}", type: "{fl["type"]}", offset: {fl["offset"]} }},\n' for fl in fields)
    return f"export const {name}: readonly LayoutField[] = [\n{rows}];\n"


def ts_record(name: str, fields: list[dict]) -> str:
    return f"export interface {name} {{\n" + "".join(f"  {fl['name']}: number;\n" for fl in fields) + "}\n"


def gen_sensing_ts(s: dict) -> str:
    track = s["nav"]["track"]
    layouts = {**s["track_layouts"], "record": s["nav_layouts"]["record"]}
    cases = "".join(
        f'    case "{t}":\n      return {"Number(" if t == "u64" else ""}view.get{v}(offset{"" if t == "u8" else ", true"}){")" if t == "u64" else ""};\n'
        for t, v in TS_VIEW.items()
    )
    sets = "".join(
        f'    case "{t}":\n      view.set{v}(offset, {"BigInt(value)" if t == "u64" else "value"}{"" if t == "u8" else ", true"});\n      return;\n'
        for t, v in TS_VIEW.items()
    )
    return banner("contracts/sensing.yaml", "//") + (
        f"\nexport const SENSORS_REPORT_S = {s['report_s']};\n"
        f"export const NAV_LOG_MAX_S = {s['nav']['log']['max_s']};\n"
        "/** The kind of a card file sent over up/file, from the flags of its chunks' header (KEHOACH 3.20). */\n"
        "export const FILE_KINDS = {"
        + ", ".join(f'{code}: "{name}"' for name, code in s["nav"]["file"]["kinds"].items())
        + "} as const;\n\n"
        "/** One field of a little-endian layout: where it sits and how wide it is. */\n"
        'export interface LayoutField {\n  name: string;\n  type: "u8" | "u16" | "u32" | "u64" | "i16" | "i32";\n  offset: number;\n}\n\n'
        + ts_layout("TRACK_HEADER", layouts["header"])
        + ts_layout("TRACK_RECORD", layouts["record"])
        + ts_layout("TRACK_POINT", layouts["point"])
        + ts_layout("TRACK_STOP", layouts["stop"])
        + f"\nexport const TRACK_MAGIC_U32 = 0x{magic_u32(track['magic']):08x};\n"
        f"export const TRACK_VERSION = {track['version']};\n"
        f"export const TRACK_HEADER_BYTES = {track['header_bytes']};\n"
        f"export const TRACK_RECORD_BYTES = {s['nav']['log']['record_bytes']};\n"
        f"export const TRACK_POINT_BYTES = {track['point_bytes']};\n"
        f"export const TRACK_STOP_BYTES = {track['stop_bytes']};\n"
        "export const TRACK_TYPES = {"
        + ", ".join(f"{name}: {code}" for name, code in track["types"].items())
        + "} as const;\n"
        "export const TRACK_MOTIONS = [" + ", ".join(f'"{m}"' for m in track["motions"]) + "] as const;\n"
        f"export const TRACK_MOTION_LOST = {track['motion_lost']};\n"
        "export const TRACK_SOURCES = [" + ", ".join(f'"{m}"' for m in track["sources"]) + "] as const;\n"
        f"export const TRACK_FLAG_MOVING = {track['flag_moving']};\n"
        f"export const TRACK_FLAG_ALT = {track['flag_alt']};\n"
        f"export const TRACK_LINK_POINTS = {track['link_points']};\n\n"
        + ts_record("TrackHeader", layouts["header"])
        + "\n"
        + ts_record("TrackPointRecord", layouts["point"])
        + "\n"
        + ts_record("TrackStopRecord", layouts["stop"])
        + "\n/** One field read at offset; a u64 comes back as a number, exact below 2^53. */\n"
        'function readField(view: DataView, offset: number, type: LayoutField["type"]): number {\n'
        "  switch (type) {\n" + cases + "  }\n}\n\n"
        "/** A layout's fields read at offset, by name. */\n"
        "export function readLayout(view: DataView, offset: number, layout: readonly LayoutField[]): Record<string, number> {\n"
        "  return Object.fromEntries(layout.map((field) => [field.name, readField(view, offset + field.offset, field.type)]));\n"
        "}\n\n"
        "/** A layout's fields written at offset; a field values does not name stays as it is. */\n"
        "export function writeLayout(view: DataView, offset: number, layout: readonly LayoutField[], values: Record<string, number>): void {\n"
        "  for (const field of layout) {\n"
        "    const value = values[field.name];\n"
        "    if (value !== undefined) {\n"
        "      writeField(view, offset + field.offset, field.type, value);\n"
        "    }\n"
        "  }\n"
        "}\n\n"
        'function writeField(view: DataView, offset: number, type: LayoutField["type"], value: number): void {\n'
        "  switch (type) {\n" + sets + "  }\n}\n\n"
        "/** A TRK file's records; torn when its end cuts the last record short. */\n"
        "export interface TrackFile {\n  header: TrackHeader;\n  points: TrackPointRecord[];\n  stops: TrackStopRecord[];\n  torn: boolean;\n}\n\n"
        "/** Read a TRK file (KEHOACH 3.20); null when its header is not this format's. Records of an unknown type or size are skipped. */\n"
        "export function readTrack(bytes: Uint8Array): TrackFile | null {\n"
        "  if (bytes.byteLength < TRACK_HEADER_BYTES) {\n    return null;\n  }\n"
        "  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);\n"
        "  const header = readLayout(view, 0, TRACK_HEADER) as unknown as TrackHeader;\n"
        "  if (header.magic !== TRACK_MAGIC_U32 || header.version !== TRACK_VERSION || header.header_bytes < TRACK_HEADER_BYTES) {\n"
        "    return null;\n  }\n"
        "  const points: TrackPointRecord[] = [];\n  const stops: TrackStopRecord[] = [];\n"
        "  let at = header.header_bytes;\n"
        "  while (at + TRACK_RECORD_BYTES <= bytes.byteLength) {\n"
        "    const record = readLayout(view, at, TRACK_RECORD);\n"
        "    const body = at + TRACK_RECORD_BYTES;\n"
        "    const size = record.bytes ?? 0;\n"
        "    if (body + size > bytes.byteLength) {\n      return { header, points, stops, torn: true };\n    }\n"
        "    if (record.type === TRACK_TYPES.point && size === TRACK_POINT_BYTES) {\n"
        "      points.push(readLayout(view, body, TRACK_POINT) as unknown as TrackPointRecord);\n"
        "    } else if (record.type === TRACK_TYPES.stop && size === TRACK_STOP_BYTES) {\n"
        "      stops.push(readLayout(view, body, TRACK_STOP) as unknown as TrackStopRecord);\n"
        "    }\n"
        "    at = body + size;\n  }\n"
        "  return { header, points, stops, torn: at !== bytes.byteLength };\n"
        "}\n"
    )


def gen_vision_py(v: dict) -> str:
    fmt = "<" + "".join(STRUCT_FORMAT[fl["type"]] for fl in v["fields"])
    chunk = v["chunk"]
    return banner("contracts/vision.yaml", "#") + (
        "\nimport struct\n\n"
        f'COMMAND_PHOTO = "{v["commands"]["photo"]}"\n'
        f'COMMAND_JOURNAL = "{v["commands"]["journal"]}"\n'
        f"NOTE_MAX_S = {float(v['note']['max_s'])}\n"
        f"CHUNK_MAGIC_U32 = 0x{v['magic_u32']:08x}\n"
        f"CHUNK_VERSION = {v['version']}\n"
        f"CHUNK_HEADER_BYTES = {chunk['header_bytes']}\n"
        f"CHUNK_PAYLOAD_BYTES = {chunk['payload_bytes']}\n"
        f"CHUNK_FLAG_PREVIEW = {chunk['flag_preview']}\n"
        f"CHUNK_FLAG_FULL = {chunk['flag_full']}\n"
        f"CHUNK_FLAG_LATE = {chunk['flag_late']}\n"
        f"PREVIEW_HOLD_MS = {v['camera']['preview_hold_ms']}\n"
        f"CLOCK_WINDOW_S = {v['clock']['window_s']}\n"
        f'CHUNK_HEADER = struct.Struct("{fmt}")\n'
        f"CHUNK_HEADER_FIELDS = {tuple(fl['name'] for fl in v['fields'])!r}\n"
    )


def gen_tones_h(t: dict) -> str:
    out = [banner("contracts/tones.yaml", "//"), "#pragma once\n"]
    out.append(f"#define GEN_TONES_LEVEL_DBFS ({float(t['level_dbfs'])}f)")
    out.append(f"#define GEN_TONES_RAMP_MS {t['ramp_ms']}")
    out.append(f"#define GEN_TONES_DEAF_TAIL_MS {t['deaf_tail_ms']}")
    for name, tone in t["tones"].items():
        fields = f"{tone['hz']}, {tone['beeps']}, {tone['beep_ms']}, {tone['gap_ms']}"
        out.append(f"#define GEN_TONE_{name.upper()} {{{fields}}} // hz, beeps, beep_ms, gap_ms")
    return "\n".join(out) + "\n"


def journal_values() -> dict:
    """journal.yaml with the words of its lines, checked against activity_set and responses/vi.json."""
    j = load_yaml("journal.yaml")
    spoken = {
        one["id"]: one["text"]
        for one in json.loads((CONTRACTS / "responses" / "vi.json").read_text(encoding="utf-8"))["responses"]
    }
    schema = json.loads((CONTRACTS / "schema" / "activity_set.schema.json").read_text(encoding="utf-8"))
    if list(j["lines"]) != list(schema["properties"]["lines"]["properties"]):
        raise SystemExit("journal.yaml: lines must name activity_set's lines in their order")
    if missing := [reply for reply in j["lines"].values() if reply not in spoken]:
        raise SystemExit(f"journal.yaml: responses/vi.json has no {missing}")
    asks = [j["words"][key] for key in ("shoot", "skip", "stop")]
    if j["other"]["key"] in {ask["id"] for ask in asks}:
        raise SystemExit("journal.yaml: other.key is one of the words an entry listens for")
    phrases = [(ask["id"], phrase) for ask in asks for phrase in ask["say"]]
    if len({phrase for _, phrase in phrases}) != len(phrases) or len({ask["id"] for ask in asks}) != len(asks):
        raise SystemExit("journal.yaml: words must have their own ids and phrases")
    texts = {key: spoken[reply] for key, reply in j["lines"].items()}
    return {**j, "phrases": phrases, "texts": texts, "replies": spoken}


def gen_journal_h(j: dict) -> str:
    words, clips = j["words"], j["clips"]
    out = [banner("contracts/journal.yaml", "//"), "#pragma once\n"]
    for key in ("shoot", "skip", "stop"):
        out.append(f'#define GEN_JOURNAL_WORD_{key.upper()} "{words[key]["id"]}"')
    out.append(f"#define GEN_JOURNAL_PHRASE_COUNT {len(j['phrases'])}")
    out.append("#define GEN_JOURNAL_PHRASE_IDS {" + ", ".join(c_str(word) for word, _ in j["phrases"]) + "}")
    out.append("#define GEN_JOURNAL_PHRASE_TEXTS {" + ", ".join(c_str(text) for _, text in j["phrases"]) + "}")
    out.append(f"#define GEN_JOURNAL_REMIND_S {j['waits']['remind_s']}")
    out.append(f"#define GEN_JOURNAL_CLOSE_S {j['waits']['close_s']}")
    out.append(f"#define GEN_JOURNAL_ENTRY_MAX_S {j['waits']['entry_max_s']}")
    out.append(f"#define GEN_JOURNAL_OTHER_KEY {c_str(j['other']['key'])}")
    out.append(f"#define GEN_JOURNAL_BUTTON_LONG_MS {j['button']['long_ms']}")
    out.append(f"#define GEN_JOURNAL_BUTTON_DOUBLE_MS {j['button']['double_ms']}")
    out.append(f'#define GEN_JOURNAL_CLIP_FOLDER "{clips["folder"]}"')
    for key in ("max_bytes", "payload_bytes", "answer_s", "retry_s", "tries"):
        out.append(f"#define GEN_JOURNAL_CLIP_{key.upper()} {clips[key]}")
    return "\n".join(out) + "\n"


def gen_journal_ts(j: dict) -> str:
    words = ", ".join(json.dumps(j["words"][key]["id"]) for key in ("shoot", "skip", "stop"))
    phrases = "".join(
        f"  {{ id: {json.dumps(word)}, text: {json.dumps(text, ensure_ascii=False)} }},\n"
        for word, text in j["phrases"]
    )
    replies = "".join(f"  {key}: {json.dumps(text, ensure_ascii=False)},\n" for key, text in j["replies"].items())
    lines = "".join(f"  {key}: {json.dumps(text, ensure_ascii=False)},\n" for key, text in j["texts"].items())
    templates = "".join(
        f"  {camel(key)}: {json.dumps(text, ensure_ascii=False)},\n" for key, text in j["templates"].items()
    )
    return banner("contracts/journal.yaml", "//") + (
        "\n/** Command ids a board keeps for the words it hears while an entry runs: no activity may take one. */\n"
        f"export const JOURNAL_WORD_IDS = [{words}] as const;\n\n"
        "/** The key of the kind of work every set of work holds: one press of a board's button begins it (KEHOACH 3.22). */\n"
        f"export const JOURNAL_OTHER_KEY = {json.dumps(j['other']['key'])};\n\n"
        "/** Every way to say each of those words, which a board hears only while an entry runs (KEHOACH 3.22). */\n"
        f"export const JOURNAL_PHRASES = [\n{phrases}] as const;\n\n"
        "/** What a command's response id says, as responses/vi.json words it (KEHOACH 10.17). */\n"
        f"export const RESPONSES: Readonly<Record<string, string>> = {{\n{replies}}};\n\n"
        "/** The words of the lines every kind of work shares, by their key in activity_set (KEHOACH 3.22). */\n"
        f"export const JOURNAL_LINES = {{\n{lines}}} as const;\n\n"
        "export type JournalLineKey = keyof typeof JOURNAL_LINES;\n\n"
        "/** An activity's own lines while nobody words them: {viec} its phrase, {vat} what a picture must show (KEHOACH 10.17). */\n"
        f"export const JOURNAL_TEMPLATES = {{\n{templates}}} as const;\n\n"
        f"export const CLIP_MAX_BYTES = {j['clips']['max_bytes']};\n"
        f"export const CLIP_PAYLOAD_BYTES = {j['clips']['payload_bytes']};\n"
    )


def topic_values() -> dict:
    t = load_yaml("mqtt_topics.yaml")
    topics = []
    for topic in t["topics"]:
        prefix, suffix = topic["path"].split("{deviceId}")
        topics.append({**topic, "prefix": prefix, "suffix": suffix, "will": topic.get("will", False)})
    max_len = max(len(x["prefix"]) + t["device_id_max"] + len(x["suffix"]) for x in topics)
    return {**t, "topics": topics, "max_len": max_len}


def gen_topics_h(t: dict) -> str:
    out = [banner("contracts/mqtt_topics.yaml", "//"), "#pragma once\n"]
    out += ["#include <stdbool.h>", "#include <stddef.h>", "#include <stdint.h>", "#include <string.h>\n"]
    out += ["#ifdef __cplusplus", 'extern "C" {', "#endif\n"]
    out.append(f"#define GEN_TOPIC_DEVICE_ID_MAX {t['device_id_max']}")
    out.append(f"#define GEN_TOPIC_MAX_LEN {t['max_len']}")
    out.append(f"#define GEN_TOPIC_HEARTBEAT_INTERVAL_S {t['heartbeat_interval_s']}")
    out.append(f"#define GEN_TOPIC_TELEMETRY_PERIOD_MS {t['telemetry_period_ms']}")
    out.append(f"#define GEN_TOPIC_TELEMETRY_SAMPLES {t['telemetry_samples']}\n")
    out.append("typedef enum {")
    out += [f"    GEN_TOPIC_{x['id'].upper()} = {i}," for i, x in enumerate(t["topics"])]
    out.append(f"    GEN_TOPIC_COUNT = {len(t['topics'])},")
    out.append("    GEN_TOPIC_NONE = GEN_TOPIC_COUNT,")
    out.append("} gen_topic_id_t;\n")
    out.append("typedef struct {")
    out += ["    const char *prefix;", "    const char *suffix;", "    uint8_t qos;", "    bool retain;"]
    out += ["    bool up;", "    bool will;", "} gen_topic_info_t;\n"]
    out.append("static const gen_topic_info_t GEN_TOPIC_INFO[GEN_TOPIC_COUNT] = {")
    for x in t["topics"]:
        flags = (
            f"{x['qos']}, {str(x['retain']).lower()}, {str(x['direction'] == 'up').lower()}, {str(x['will']).lower()}"
        )
        out.append(f'    [GEN_TOPIC_{x["id"].upper()}] = {{"{x["prefix"]}", "{x["suffix"]}", {flags}}},')
    out.append("};\n")
    out.append(
        "/** Write the NUL-terminated topic path of id for device_id into out.\n"
        " *  @ctx any | non-blocking | caller owns out, GEN_TOPIC_MAX_LEN + 1 bytes is always enough\n"
        " *  @ret false for an unknown id, an empty or over-long device_id, or a short buffer\n"
        " */\n"
        "static inline bool gen_topic_build(gen_topic_id_t id, const char *device_id, char *out, size_t cap)\n"
        "{\n"
        "    if (id >= GEN_TOPIC_COUNT || device_id == NULL || out == NULL) { return false; }\n"
        "    const size_t id_len = strlen(device_id);\n"
        "    if (id_len == 0 || id_len > GEN_TOPIC_DEVICE_ID_MAX) { return false; }\n"
        "    const size_t pre = strlen(GEN_TOPIC_INFO[id].prefix);\n"
        "    const size_t suf = strlen(GEN_TOPIC_INFO[id].suffix);\n"
        "    if (cap < pre + id_len + suf + 1) { return false; }\n"
        "    memcpy(out, GEN_TOPIC_INFO[id].prefix, pre);\n"
        "    memcpy(out + pre, device_id, id_len);\n"
        "    memcpy(out + pre + id_len, GEN_TOPIC_INFO[id].suffix, suf + 1);\n"
        "    return true;\n"
        "}\n"
    )
    out.append(
        "/** Which topic of device_id a received path is.\n"
        " *  @ctx any | non-blocking | topic need not be NUL-terminated, len is its length\n"
        " *  @ret GEN_TOPIC_NONE when the path belongs to no topic of this device\n"
        " */\n"
        "static inline gen_topic_id_t gen_topic_match(const char *topic, size_t len, const char *device_id)\n"
        "{\n"
        "    if (topic == NULL || device_id == NULL) { return GEN_TOPIC_NONE; }\n"
        "    const size_t id_len = strlen(device_id);\n"
        "    for (int id = 0; id < GEN_TOPIC_COUNT; id++) {\n"
        "        const size_t pre = strlen(GEN_TOPIC_INFO[id].prefix);\n"
        "        const size_t suf = strlen(GEN_TOPIC_INFO[id].suffix);\n"
        "        if (len != pre + id_len + suf) { continue; }\n"
        "        if (memcmp(topic, GEN_TOPIC_INFO[id].prefix, pre) != 0) { continue; }\n"
        "        if (memcmp(topic + pre, device_id, id_len) != 0) { continue; }\n"
        "        if (memcmp(topic + pre + id_len, GEN_TOPIC_INFO[id].suffix, suf) == 0) { return (gen_topic_id_t) id; }\n"
        "    }\n"
        "    return GEN_TOPIC_NONE;\n"
        "}\n"
    )
    for x in t["topics"]:
        name = x["id"]
        out.append(
            f"/** gen_topic_build fixed to GEN_TOPIC_{name.upper()}.\n *  @ctx any | non-blocking | caller owns out\n */\n"
            f"static inline bool gen_topic_{name}(const char *device_id, char *out, size_t cap)\n"
            f"{{\n    return gen_topic_build(GEN_TOPIC_{name.upper()}, device_id, out, cap);\n}}\n"
        )
    out += ["#ifdef __cplusplus", "}", "#endif"]
    return "\n".join(out) + "\n"


def gen_topics_py(t: dict) -> str:
    rows = "".join(
        f'    Topic("{x["id"]}", "{x["path"]}", "{x["direction"]}", {x["qos"]}, {x["retain"]}, "{x["schema"]}", {x["will"]}),\n'
        for x in t["topics"]
    )
    return banner("contracts/mqtt_topics.yaml", "#") + (
        "\nfrom dataclasses import dataclass\n\n"
        f"DEVICE_ID_MAX = {t['device_id_max']}\n"
        f"HEARTBEAT_INTERVAL_S = {t['heartbeat_interval_s']}\n"
        f"TELEMETRY_PERIOD_MS = {t['telemetry_period_ms']}\n"
        f"TELEMETRY_SAMPLES = {t['telemetry_samples']}\n\n\n"
        "@dataclass(frozen=True)\n"
        "class Topic:\n"
        "    id: str\n    path: str\n    direction: str\n    qos: int\n    retain: bool\n    schema: str\n    will: bool\n\n"
        "    def build(self, device_id: str) -> str:\n"
        '        return self.path.replace("{deviceId}", device_id)\n\n\n'
        f"TOPICS = (\n{rows})\n"
        "BY_ID = {t.id: t for t in TOPICS}\n\n\n"
        "def match(topic: str) -> tuple[Topic, str] | None:\n"
        "    for t in TOPICS:\n"
        '        prefix, suffix = t.path.split("{deviceId}")\n'
        "        if topic.startswith(prefix) and topic.endswith(suffix) and len(topic) > len(prefix) + len(suffix):\n"
        "            return t, topic[len(prefix) : len(topic) - len(suffix)]\n"
        "    return None\n"
    )


@dataclass
class Field:
    json_name: str
    c_name: str
    node: dict
    required: bool


def fields_of(node: dict) -> list[Field]:
    required = set(node.get("required", []))
    return [Field(k, snake(k), v, k in required) for k, v in node.get("properties", {}).items()]


JSON_WRITER_C = r"""
/** Where a generated _write puts JSON: text fills buf, flush takes it whenever buf is full and once more at
 *  gen_json_end with last set; a flush that returns false stops the rest. Nothing is allocated.
 */
typedef struct {
    char *buf;
    size_t cap;
    size_t used;
    bool (*flush)(void *ctx, const char *text, size_t bytes, bool last);
    void *ctx;
    bool failed;
} gen_json_out_t;

/** Append bytes, handing a full buffer to out->flush first.
 *  @ctx the writer's task | blocking as long as out->flush | nothing once a flush failed
 */
static inline void gen_json_put(gen_json_out_t *out, const char *text, size_t bytes)
{
    while (bytes > 0 && !out->failed) {
        if (out->used == out->cap) {
            out->failed = !out->flush(out->ctx, out->buf, out->used, false);
            out->used = 0;
            continue;
        }
        const size_t room = out->cap - out->used;
        const size_t n = bytes < room ? bytes : room;
        memcpy(out->buf + out->used, text, n);
        out->used += n;
        text += n;
        bytes -= n;
    }
}

/** Hand what buf holds to out->flush as the last piece.
 *  @ctx the writer's task | blocking as long as out->flush
 *  @ret false when this flush or an earlier one failed
 */
static inline bool gen_json_end(gen_json_out_t *out)
{
    if (!out->failed) { out->failed = !out->flush(out->ctx, out->buf, out->used, true); }
    out->used = 0;
    return !out->failed;
}

/** Append a JSON string: quote, backslash and control bytes escaped as cJSON does, other bytes as they are.
 *  @ctx the writer's task | blocking as long as out->flush
 */
static inline void gen_json_text(gen_json_out_t *out, const char *s)
{
    static const char hex[] = "0123456789abcdef";
    gen_json_put(out, "\"", 1);
    const char *run = s;
    for (; *s != '\0'; s++) {
        const unsigned char c = (unsigned char) *s;
        if (c >= 0x20 && c != '"' && c != '\\') { continue; }
        gen_json_put(out, run, (size_t) (s - run));
        char esc[6] = {'\\', 'u', '0', '0', hex[c >> 4], hex[c & 0xF]};
        size_t n = 2;
        switch (c) {
        case '"': esc[1] = '"'; break;
        case '\\': esc[1] = '\\'; break;
        case '\b': esc[1] = 'b'; break;
        case '\f': esc[1] = 'f'; break;
        case '\n': esc[1] = 'n'; break;
        case '\r': esc[1] = 'r'; break;
        case '\t': esc[1] = 't'; break;
        default: n = sizeof(esc); break;
        }
        gen_json_put(out, esc, n);
        run = s + 1;
    }
    gen_json_put(out, run, (size_t) (s - run));
    gen_json_put(out, "\"", 1);
}

/** Append an integer in decimal, without printf.
 *  @ctx the writer's task | blocking as long as out->flush
 */
static inline void gen_json_int(gen_json_out_t *out, int64_t v)
{
    char digits[21];
    size_t at = sizeof(digits);
    uint64_t u = v < 0 ? (uint64_t) 0 - (uint64_t) v : (uint64_t) v;
    do {
        digits[--at] = (char) ('0' + u % 10);
        u /= 10;
    } while (u != 0);
    if (v < 0) { digits[--at] = '-'; }
    gen_json_put(out, digits + at, sizeof(digits) - at);
}

/** Append true or false.
 *  @ctx the writer's task | blocking as long as out->flush
 */
static inline void gen_json_bool(gen_json_out_t *out, bool v)
{
    gen_json_put(out, v ? "true" : "false", v ? 4 : 5);
}

/** Append the key of the next member, after a comma unless it is the first.
 *  @ctx the writer's task | blocking as long as out->flush
 */
static inline void gen_json_key(gen_json_out_t *out, bool *first, const char *key)
{
    if (!*first) { gen_json_put(out, ",", 1); }
    *first = false;
    gen_json_text(out, key);
    gen_json_put(out, ":", 1);
}
"""


def text_max(node: dict, loaded: dict[str, dict]) -> int:
    """Longest text a generated _write prints for node, every string at its byte limit and none escaped."""
    if "$ref" in node:
        return text_max(loaded[node["$ref"]], loaded)
    if "enum" in node:
        return 2 + max(len(v.encode()) for v in node["enum"])
    kind = node["type"]
    if kind == "string":
        return 2 + string_bytes(node)
    if kind == "integer":
        return max(len(str(node["minimum"])), len(str(node["maximum"])))
    if kind == "boolean":
        return len("false")
    if kind == "array":
        most = node["maxItems"]
        return 2 + most * text_max(node["items"], loaded) + max(most - 1, 0)
    fs = fields_of(node)
    return 2 + sum(len(f.json_name.encode()) + 3 + text_max(f.node, loaded) for f in fs) + max(len(fs) - 1, 0)


class PayloadC:
    """Emit C structs plus cJSON parse and build functions for one schema tree."""

    def __init__(self) -> None:
        self.out: list[str] = []

    def enum(self, tname: str, values: list[str]) -> None:
        upper = tname.upper().removesuffix("_T")
        self.out.append("typedef enum {")
        self.out += [f"    {upper}_{v} = {i}," for i, v in enumerate(values)]
        self.out.append(f"    {upper}_COUNT = {len(values)},")
        self.out.append(f"}} {tname};\n")
        base = tname.removesuffix("_t")
        cases = "".join(f'    case {upper}_{v}: return "{v}";\n' for v in values)
        self.out.append(
            '/** Contract spelling of a value; "" when it is out of range.\n'
            " *  @ctx any | non-blocking | returns a static string\n */\n"
            f"static inline const char *{base}_str({tname} v)\n{{\n    switch (v) {{\n{cases}"
            '    default: return "";\n    }\n}\n'
        )
        checks = "".join(f'    if (strcmp(s, "{v}") == 0) {{ *out = {upper}_{v}; return true; }}\n' for v in values)
        self.out.append(
            "/** Value of a contract spelling.\n *  @ctx any | non-blocking\n"
            " *  @ret false for NULL or a spelling the contract does not list\n */\n"
            f"static inline bool {base}_parse(const char *s, {tname} *out)\n{{\n"
            f"    if (s == NULL || out == NULL) {{ return false; }}\n{checks}    return false;\n}}\n"
        )

    def ctype(self, owner: str, f: Field) -> tuple[str, str]:
        node = f.node
        if "$ref" in node:
            return f"{node['$ref']}_t", ""
        if "enum" in node:
            return f"{owner}_{f.c_name}_t", ""
        kind = node["type"]
        if kind == "string":
            return "char", f"[{string_bytes(node) + 1}]"
        if kind == "integer":
            return c_int_type(node), ""
        if kind == "boolean":
            return "bool", ""
        if kind == "object":
            return f"{owner}_{f.c_name}_t", ""
        if kind == "array":
            items = node["items"]
            if "$ref" in items:
                inner = f"{items['$ref']}_t"
            elif "enum" in items:
                inner = f"{owner}_{f.c_name}_t"
            elif items["type"] == "string":
                return "char", f"[{node['maxItems']}][{string_bytes(items) + 1}]"
            else:
                inner = f"{owner}_{f.c_name}_item_t" if items["type"] == "object" else c_int_type(items)
            return inner, f"[{node['maxItems']}]"
        raise SystemExit(f"{owner}.{f.json_name}: unsupported type {kind}")

    def declare(self, owner: str, node: dict) -> None:
        for f in fields_of(node):
            if "$ref" in f.node:
                continue
            if "enum" in f.node:
                self.enum(f"{owner}_{f.c_name}_t", f.node["enum"])
            elif f.node.get("type") == "object":
                self.declare(f"{owner}_{f.c_name}", f.node)
            elif f.node.get("type") == "array" and f.node["items"].get("type") == "object":
                self.declare(f"{owner}_{f.c_name}_item", f.node["items"])
            elif f.node.get("type") == "array" and "enum" in f.node["items"]:
                self.enum(f"{owner}_{f.c_name}_t", f.node["items"]["enum"])
        self.struct(owner, node)
        self.from_json(owner, node)
        self.to_json(owner, node)
        self.write(owner, node)

    def struct(self, owner: str, node: dict) -> None:
        self.out.append("typedef struct {")
        fs = fields_of(node)
        for f in fs:
            ctype, suffix = self.ctype(owner, f)
            self.out.append(f"    {ctype} {f.c_name}{suffix};")
            if f.node.get("type") == "array":
                count = c_int_type({"minimum": 0, "maximum": f.node["maxItems"]})
                self.out.append(f"    {count} {f.c_name}_count;")
        self.out += [f"    bool has_{f.c_name};" for f in fs if not f.required]
        self.out.append(f"}} {owner}_t;\n")

    def parse_value(self, owner: str, f: Field, src: str, dst: str, indent: str) -> list[str]:
        node, lines = f.node, []
        if "$ref" in node:
            lines.append(f"{indent}if (!{node['$ref']}_from_json({src}, &{dst})) {{ return false; }}")
        elif "enum" in node:
            lines.append(
                f"{indent}if (!cJSON_IsString({src}) || !{owner}_{f.c_name}_parse({src}->valuestring, &{dst})) {{ return false; }}"
            )
        elif node["type"] == "string":
            lines.append(
                f"{indent}if (!cJSON_IsString({src}) || strlen({src}->valuestring) >= sizeof({dst})) {{ return false; }}"
            )
            lines.append(f"{indent}strcpy({dst}, {src}->valuestring);")
        elif node["type"] == "integer":
            lines.append(f"{indent}if (!cJSON_IsNumber({src})) {{ return false; }}")
            lines.append(
                f"{indent}if ({src}->valuedouble < {node['minimum']}.0 || {src}->valuedouble > {node['maximum']}.0) {{ return false; }}"
            )
            lines.append(f"{indent}{dst} = ({c_int_type(node)}) {src}->valuedouble;")
        elif node["type"] == "boolean":
            lines.append(f"{indent}if (!cJSON_IsBool({src})) {{ return false; }}")
            lines.append(f"{indent}{dst} = cJSON_IsTrue({src});")
        elif node["type"] == "object":
            lines.append(f"{indent}if (!{owner}_{f.c_name}_from_json({src}, &{dst})) {{ return false; }}")
        return lines

    def from_json(self, owner: str, node: dict) -> None:
        body = [
            f"/** Fill out from a parsed {owner.split('_item')[0]} object, checking type, range, enum and size.",
            " *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed",
            " *  @ret false on the first field outside the contract; out is then partly filled",
            " */",
            f"static inline bool {owner}_from_json(const cJSON *root, {owner}_t *out)",
            "{",
        ]
        body += ["    if (!cJSON_IsObject(root) || out == NULL) { return false; }", "    memset(out, 0, sizeof(*out));"]
        body.append("    const cJSON *item = NULL;")
        for f in fields_of(node):
            body.append(f'    item = cJSON_GetObjectItemCaseSensitive(root, "{f.json_name}");')
            miss = "return false;" if f.required else "item = NULL;"
            body.append(f"    if (item == NULL) {{ {miss} }}")
            body.append("    if (item != NULL) {")
            if f.node.get("type") == "array":
                items = f.node["items"]
                elem = Field(f.json_name, f.c_name, items, True)
                body.append(
                    f"        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > {f.node['maxItems']}) {{ return false; }}"
                )
                body.append(f"        if (cJSON_GetArraySize(item) < {f.node.get('minItems', 0)}) {{ return false; }}")
                body.append("        const cJSON *el = NULL;")
                body.append("        cJSON_ArrayForEach(el, item) {")
                dst = f"out->{f.c_name}[out->{f.c_name}_count]"
                if "$ref" in items:
                    body.append(f"            if (!{items['$ref']}_from_json(el, &{dst})) {{ return false; }}")
                elif items["type"] == "object":
                    body.append(f"            if (!{owner}_{f.c_name}_item_from_json(el, &{dst})) {{ return false; }}")
                else:
                    body += self.parse_value(owner, elem, "el", dst, "            ")
                body.append(f"            out->{f.c_name}_count++;")
                body.append("        }")
            else:
                body += self.parse_value(owner, f, "item", f"out->{f.c_name}", "        ")
            if not f.required:
                body.append(f"        out->has_{f.c_name} = true;")
            body.append("    }")
        body += ["    return true;", "}\n"]
        self.out += body

    def build_value(self, owner: str, f: Field, src: str, parent: str, key: str | None, indent: str) -> list[str]:
        node = f.node
        add = (
            (lambda kind, val: f'{indent}cJSON_Add{kind}ToObject({parent}, "{key}", {val});')
            if key
            else (lambda kind, val: f"{indent}cJSON_AddItemToArray({parent}, cJSON_Create{kind}({val}));")
        )
        if "$ref" in node:
            return [f'{indent}cJSON_AddItemToObject({parent}, "{key}", {node["$ref"]}_to_json(&{src}));']
        if "enum" in node:
            return [add("String", f"{owner}_{f.c_name}_str({src})")]
        kind = node["type"]
        if kind == "string":
            return [add("String", src)]
        if kind == "integer":
            return [add("Number", f"(double) {src}")]
        if kind == "boolean":
            return [add("Bool", src)]
        if kind == "object":
            call = f"{owner}_{f.c_name}_to_json(&{src})"
            return [f'{indent}cJSON_AddItemToObject({parent}, "{key}", {call});']
        raise SystemExit(f"{owner}.{f.json_name}: unsupported type {kind}")

    def to_json(self, owner: str, node: dict) -> None:
        body = [
            f"/** Build the JSON object of one {owner.split('_item')[0]} for publishing.",
            " *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete",
            " *  @ret NULL when the root object cannot be allocated",
            " */",
            f"static inline cJSON *{owner}_to_json(const {owner}_t *in)",
            "{",
        ]
        body += ["    if (in == NULL) { return NULL; }", "    cJSON *root = cJSON_CreateObject();"]
        body.append("    if (root == NULL) { return NULL; }")
        for f in fields_of(node):
            indent = "    "
            if not f.required:
                body.append(f"    if (in->has_{f.c_name}) {{")
                indent = "        "
            if f.node.get("type") == "array":
                items = f.node["items"]
                body.append(f'{indent}cJSON *{f.c_name}_arr = cJSON_AddArrayToObject(root, "{f.json_name}");')
                body.append(f"{indent}for (int i = 0; {f.c_name}_arr != NULL && i < in->{f.c_name}_count; i++) {{")
                if "$ref" in items:
                    body.append(
                        f"{indent}    cJSON_AddItemToArray({f.c_name}_arr, {items['$ref']}_to_json(&in->{f.c_name}[i]));"
                    )
                elif items["type"] == "object":
                    body.append(
                        f"{indent}    cJSON_AddItemToArray({f.c_name}_arr, {owner}_{f.c_name}_item_to_json(&in->{f.c_name}[i]));"
                    )
                else:
                    elem = Field(f.json_name, f.c_name, items, True)
                    body += self.build_value(
                        owner, elem, f"in->{f.c_name}[i]", f"{f.c_name}_arr", None, indent + "    "
                    )
                body.append(f"{indent}}}")
            else:
                body += self.build_value(owner, f, f"in->{f.c_name}", "root", f.json_name, indent)
            if not f.required:
                body.append("    }")
        body += ["    return root;", "}\n"]
        self.out += body

    def write_value(self, owner: str, f: Field, src: str, indent: str) -> list[str]:
        node = f.node
        if "$ref" in node:
            return [f"{indent}{node['$ref']}_write(&{src}, out);"]
        if "enum" in node:
            return [f"{indent}gen_json_text(out, {owner}_{f.c_name}_str({src}));"]
        kind = node["type"]
        if kind == "string":
            return [f"{indent}gen_json_text(out, {src});"]
        if kind == "integer":
            return [f"{indent}gen_json_int(out, (int64_t) {src});"]
        if kind == "boolean":
            return [f"{indent}gen_json_bool(out, {src});"]
        if kind == "object":
            return [f"{indent}{owner}_{f.c_name}_write(&{src}, out);"]
        raise SystemExit(f"{owner}.{f.json_name}: unsupported type {kind}")

    def write(self, owner: str, node: dict) -> None:
        body = [
            f"/** Print one {owner.split('_item')[0]} as {owner}_to_json would, straight from the struct into out.",
            " *  @ctx the writer's task | blocking as long as out->flush | allocates nothing",
            " */",
            f"static inline void {owner}_write(const {owner}_t *in, gen_json_out_t *out)",
            "{",
        ]
        fs = fields_of(node)
        if not fs:
            self.out += [*body, "    (void) in;", '    gen_json_put(out, "{}", 2);', "}\n"]
            return
        body += ["    bool first = true;", '    gen_json_put(out, "{", 1);']
        for f in fs:
            indent = "    "
            if not f.required:
                body.append(f"    if (in->has_{f.c_name}) {{")
                indent = "        "
            body.append(f'{indent}gen_json_key(out, &first, "{f.json_name}");')
            if f.node.get("type") == "array":
                items = f.node["items"]
                body.append(f'{indent}gen_json_put(out, "[", 1);')
                body.append(f"{indent}for (int i = 0; i < in->{f.c_name}_count; i++) {{")
                body.append(f'{indent}    if (i > 0) {{ gen_json_put(out, ",", 1); }}')
                if "$ref" in items:
                    body.append(f"{indent}    {items['$ref']}_write(&in->{f.c_name}[i], out);")
                elif items["type"] == "object":
                    body.append(f"{indent}    {owner}_{f.c_name}_item_write(&in->{f.c_name}[i], out);")
                else:
                    elem = Field(f.json_name, f.c_name, items, True)
                    body += self.write_value(owner, elem, f"in->{f.c_name}[i]", indent + "    ")
                body.append(f"{indent}}}")
                body.append(f'{indent}gen_json_put(out, "]", 1);')
            else:
                body += self.write_value(owner, f, f"in->{f.c_name}", indent)
            if not f.required:
                body.append("    }")
        body += ['    gen_json_put(out, "}", 1);', "}\n"]
        self.out += body


def refs_of(node: object) -> set[str]:
    """Names of the schemas a schema tree points at with $ref."""
    if isinstance(node, dict):
        found = {node["$ref"]} if "$ref" in node else set()
        return found.union(*(refs_of(v) for v in node.values()))
    if isinstance(node, list):
        return set().union(*(refs_of(v) for v in node))
    return set()


def schemas() -> list[tuple[str, dict]]:
    """Every schema by name, one that points at others after them, so C declares each type before it is used."""
    paths = sorted((CONTRACTS / "schema").glob("*.schema.json"))
    loaded = {p.name.removesuffix(".schema.json"): json.loads(p.read_text(encoding="utf-8")) for p in paths}
    ordered: list[tuple[str, dict]] = []
    placed: set[str] = set()

    def place(name: str, path: tuple[str, ...]) -> None:
        if name in placed:
            return
        if name in path or name not in loaded:
            raise SystemExit(f"schema {name}: $ref loop or no such schema, through {' -> '.join(path)}")
        for ref in sorted(refs_of(loaded[name])):
            place(ref, (*path, name))
        placed.add(name)
        ordered.append((name, loaded[name]))

    for name in loaded:
        place(name, ())
    return ordered


def gen_payload_h() -> str:
    gen = PayloadC()
    ordered = schemas()
    loaded = dict(ordered)
    for name, schema in ordered:
        gen.declare(name, schema)
        gen.out.append(f"#define GEN_{name.upper()}_TEXT_MAX_BYTES {text_max(schema, loaded)} // no string escaped\n")
    head = [banner("contracts/schema/*.schema.json", "//"), "#pragma once\n"]
    head += ["#include <stdbool.h>", "#include <stddef.h>", "#include <stdint.h>", "#include <string.h>\n"]
    head += ['#include "cJSON.h"\n', "#ifdef __cplusplus", 'extern "C" {', "#endif", JSON_WRITER_C]
    return "\n".join(head + gen.out + ["#ifdef __cplusplus", "}", "#endif"]) + "\n"


def py_type(owner: str, name: str, node: dict, extra: list[str]) -> str:
    if "$ref" in node:
        return f'"{pascal(node["$ref"])}"'
    if "enum" in node:
        alias = pascal(owner) + pascal(name)
        extra.append(f"{alias} = Literal[{', '.join(repr(v) for v in node['enum'])}]\n")
        return alias
    kind = node["type"]
    if kind == "object":
        cls = pascal(owner) + pascal(name)
        extra.append(py_typed_dict(cls, owner + "_" + snake(name), node))
        return cls
    if kind == "array":
        return f"list[{py_type(owner, name + '_item', node['items'], extra)}]"
    return {"string": "str", "integer": "int", "boolean": "bool"}[kind]


def py_typed_dict(cls: str, owner: str, node: dict) -> str:
    extra: list[str] = []
    rows = []
    for f in fields_of(node):
        t = py_type(owner, f.json_name, f.node, extra)
        rows.append(f"    {f.json_name}: {t if f.required else f'NotRequired[{t}]'}\n")
    return "".join(extra) + f"\n\nclass {cls}(TypedDict):\n" + "".join(rows) + "\n"


def py_schemas() -> str:
    rows = [
        "\n\n# Every schema as parsed JSON, for host/ to validate what boards send (KEHOACH 7.7).",
        "SCHEMAS: dict[str, dict] = {",
    ]
    for name, schema in schemas():
        literal = pprint.pformat(schema, width=112, sort_dicts=False).replace("\n", "\n    ")
        rows.append(f"    {name!r}: {literal},")
    return "\n".join([*rows, "}"]) + "\n"


def gen_payload_py() -> str:
    body = "".join(py_typed_dict(pascal(name), name, schema) for name, schema in schemas())
    return banner("contracts/schema/*.schema.json", "#") + (
        "\nfrom typing import Literal, NotRequired, TypedDict\n" + body.rstrip("\n") + "\n" + py_schemas()
    )


# Every keyword the TypeScript emitter translates; any other would silently drop out of the zod check.
TS_KEYWORDS = {
    "$schema",
    "$id",
    "title",
    "description",
    "type",
    "properties",
    "required",
    "additionalProperties",
    "enum",
    "minimum",
    "maximum",
    "minLength",
    "maxLength",
    "pattern",
    "items",
    "minItems",
    "maxItems",
    "$ref",
    "allOf",
}
TS_SCALAR = {"string": "string", "integer": "number", "boolean": "boolean"}


def camel(name: str) -> str:
    p = pascal(name)
    return p[:1].lower() + p[1:]


def ts_name(name: str) -> str:
    """The interface of a schema; the suffix keeps record and event off TypeScript's Record and the DOM's Event."""
    return pascal(name) + "Payload"


def ts_refuse_unknown(owner: str, node: dict) -> None:
    unknown = sorted(set(node) - TS_KEYWORDS)
    if unknown:
        raise SystemExit(f"schema {owner}: TypeScript emitter has no translation for {', '.join(unknown)}")
    for name, child in node.get("properties", {}).items():
        ts_refuse_unknown(f"{owner}.{name}", child)
    if "items" in node:
        ts_refuse_unknown(f"{owner}[]", node["items"])


def ts_type(node: dict, indent: str) -> str:
    if "$ref" in node:
        return ts_name(node["$ref"])
    if "enum" in node:
        return " | ".join(json.dumps(v) for v in node["enum"])
    kind = node["type"]
    if kind == "object":
        return "{\n" + ts_fields(node, indent + "  ") + indent + "}"
    if kind == "array":
        item = ts_type(node["items"], indent)
        return f"({item})[]" if " | " in item else f"{item}[]"
    return TS_SCALAR[kind]


def ts_fields(node: dict, indent: str) -> str:
    rows = []
    for f in fields_of(node):
        if "description" in f.node:
            rows.append(f"{indent}/** {f.node['description']} */\n")
        rows.append(f"{indent}{f.json_name}{'' if f.required else '?'}: {ts_type(f.node, indent)};\n")
    return "".join(rows)


def zod_expr(node: dict, indent: str) -> str:
    if "$ref" in node:
        return f"{camel(node['$ref'])}Schema"
    if "enum" in node:
        values = node["enum"]
        if all(isinstance(v, str) for v in values):
            return "z.enum([" + ", ".join(json.dumps(v) for v in values) + "])"
        literals = [f"z.literal({json.dumps(v)})" for v in values]
        return literals[0] if len(literals) == 1 else "z.union([" + ", ".join(literals) + "])"
    kind = node["type"]
    out = {"string": "z.string()", "integer": "z.number().int()", "boolean": "z.boolean()"}.get(kind, "")
    if kind == "string":
        out += f".min({node['minLength']})" if "minLength" in node else ""
        out += f".max({node['maxLength']})" if "maxLength" in node else ""
        # JSON Schema patterns are ECMA-262 with Unicode semantics, the "u" flag.
        out += f'.regex(new RegExp({json.dumps(node["pattern"])}, "u"))' if "pattern" in node else ""
    elif kind == "integer":
        out += f".min({node['minimum']})" if "minimum" in node else ""
        out += f".max({node['maximum']})" if "maximum" in node else ""
    elif kind == "array":
        out = f"z.array({zod_expr(node['items'], indent)})"
        out += f".min({node['minItems']})" if "minItems" in node else ""
        out += f".max({node['maxItems']})" if "maxItems" in node else ""
    elif kind == "object":
        opener = "z.strictObject" if node.get("additionalProperties") is False else "z.object"
        out = f"{opener}({{\n{zod_fields(node, indent + '  ')}{indent}}})"
    return out


def zod_fields(node: dict, indent: str) -> str:
    return "".join(
        f"{indent}{f.json_name}: {zod_expr(f.node, indent)}{'' if f.required else '.optional()'},\n"
        for f in fields_of(node)
    )


def zod_conditions(owner: str, schema: dict) -> str:
    """The allOf if/then rules as one superRefine: a field that takes a constant makes others required."""
    rules = []
    for clause in schema.get("allOf", []):
        when = clause.get("if", {}).get("properties", {})
        needs = clause.get("then", {}).get("required", [])
        if set(clause) != {"if", "then"} or len(when) != 1 or "const" not in next(iter(when.values())) or not needs:
            raise SystemExit(f"schema {owner}: allOf takes only if <field const> then required")
        field, match = next(iter(when.items()))
        names = ", ".join(json.dumps(n) for n in needs)
        rules.append(
            f"    if (value.{field} === {json.dumps(match['const'])}) {{\n"
            f"      for (const name of [{names}] as const) {{\n"
            "        if (value[name] === undefined) {\n"
            f'          ctx.addIssue({{ code: "custom", path: [name], message: `${{name}} is required when {field} is '
            f"{match['const']}` }});\n"
            "        }\n"
            "      }\n"
            "    }\n"
        )
    return "\n  .superRefine((value, ctx) => {\n" + "".join(rules) + "  })" if rules else ""


def gen_payload_ts(name: str, schema: dict, suffix: str) -> str:
    ts_refuse_unknown(name, schema)
    imports = "".join(
        f'import {{ type {ts_name(r)}, {camel(r)}Schema }} from "./{r}{suffix}";\n' for r in sorted(refs_of(schema))
    )
    interface = f"/** {schema['description']} */\nexport interface {ts_name(name)} {{\n{ts_fields(schema, '  ')}}}\n"
    body = zod_expr({k: v for k, v in schema.items() if k != "allOf"}, "")
    # satisfies holds the validator and the interface to one shape at compile time.
    check = f"\nexport const {camel(name)}Schema = {body}{zod_conditions(name, schema)} satisfies z.ZodType<{ts_name(name)}>;\n"
    return (
        banner(f"contracts/schema/{name}.schema.json", "//")
        + '\nimport { z } from "zod";\n'
        + (f"\n{imports}" if imports else "")
        + "\n"
        + interface
        + check
    )


def gen_topics_ts(t: dict, suffix: str) -> str:
    known = {name for name, _ in schemas()}
    for x in t["topics"]:
        if x["schema"] != "binary" and x["schema"] not in known:
            raise SystemExit(f"mqtt_topics.yaml: topic {x['id']} names schema {x['schema']}, which does not exist")
    used = sorted({x["schema"] for x in t["topics"] if x["schema"] != "binary"})
    imports = "".join(f'import {{ {camel(s)}Schema }} from "./{s}{suffix}";\n' for s in used)
    rows = "".join(
        f'  {x["id"]}: {{ id: "{x["id"]}", path: "{x["path"]}", direction: "{x["direction"]}", qos: {x["qos"]}, '
        f"retain: {str(x['retain']).lower()}, will: {str(x['will']).lower()}, "
        f"schema: {'null' if x['schema'] == 'binary' else camel(x['schema']) + 'Schema'} }},\n"
        for x in t["topics"]
    )
    ids = "".join(f'\n  | "{x["id"]}"' for x in t["topics"])
    return banner("contracts/mqtt_topics.yaml", "//") + (
        '\nimport type { ZodType } from "zod";\n\n'
        + imports
        + f"\nexport const DEVICE_ID_MAX = {t['device_id_max']};\n"
        f"export const HEARTBEAT_INTERVAL_S = {t['heartbeat_interval_s']};\n"
        f"export const TELEMETRY_PERIOD_MS = {t['telemetry_period_ms']};\n"
        f"export const TELEMETRY_SAMPLES = {t['telemetry_samples']};\n\n"
        f"export type TopicId ={ids};\n\n"
        "export interface Topic {\n"
        "  readonly id: TopicId;\n"
        "  readonly path: string;\n"
        '  readonly direction: "up" | "down";\n'
        "  readonly qos: 0 | 1 | 2;\n"
        "  readonly retain: boolean;\n"
        "  readonly will: boolean;\n"
        "  /** The validator of the payload; null for a stream of binary chunks (vision.ts). */\n"
        "  readonly schema: ZodType | null;\n"
        "}\n\n"
        f"export const TOPICS = {{\n{rows}}} as const satisfies {{ readonly [K in TopicId]: Topic }};\n\n"
        "/** The path of a topic for one board. */\n"
        "export function buildTopic(id: TopicId, deviceId: string): string {\n"
        '  return TOPICS[id].path.replace("{deviceId}", deviceId);\n'
        "}\n\n"
        "/** The subscription filter of a topic for every board. */\n"
        "export function topicFilter(id: TopicId): string {\n"
        '  return TOPICS[id].path.replace("{deviceId}", "+");\n'
        "}\n\n"
        "/** Which topic a received path is, and of which board; null when it is none. */\n"
        "export function matchTopic(path: string): { topic: Topic; deviceId: string } | null {\n"
        "  for (const topic of Object.values(TOPICS) as Topic[]) {\n"
        '    const [prefix = "", suffix = ""] = topic.path.split("{deviceId}");\n'
        "    if (path.startsWith(prefix) && path.endsWith(suffix) && path.length > prefix.length + suffix.length) {\n"
        "      return { topic, deviceId: path.slice(prefix.length, path.length - suffix.length) };\n"
        "    }\n"
        "  }\n"
        "  return null;\n"
        "}\n"
    )


TS_READ = {"u8": "getUint8", "u16": "getUint16", "u32": "getUint32", "u64": "getBigUint64"}

# The DataView accessor of each layout type, without its get/set prefix; u64 goes through BigInt.
TS_VIEW = {"u8": "Uint8", "u16": "Uint16", "u32": "Uint32", "u64": "BigUint64", "i16": "Int16", "i32": "Int32"}


def gen_vision_ts(v: dict) -> str:
    chunk = v["chunk"]
    kinds = "".join(f"  {fl['name']}: {'bigint' if fl['type'] == 'u64' else 'number'};\n" for fl in v["fields"])
    reads = "".join(
        f"    {fl['name']}: view.{TS_READ[fl['type']]}({fl['offset']}{'' if fl['type'] == 'u8' else ', true'}),\n"
        for fl in v["fields"]
    )
    writes = "".join(
        f"  view.{TS_READ[fl['type']].replace('get', 'set')}({fl['offset']}, header.{fl['name']}"
        f"{'' if fl['type'] == 'u8' else ', true'});\n"
        for fl in v["fields"]
    )
    return banner("contracts/vision.yaml", "//") + (
        f'\nexport const COMMAND_PHOTO = "{v["commands"]["photo"]}";\n'
        f'export const COMMAND_JOURNAL = "{v["commands"]["journal"]}";\n'
        f"export const NOTE_MAX_S = {float(v['note']['max_s'])};\n"
        f"export const CLOCK_WINDOW_S = {v['clock']['window_s']};\n"
        f"export const PREVIEW_HOLD_MS = {v['camera']['preview_hold_ms']};\n"
        f"export const OUTBOX_CARD_FREE_MIN_PCT = {v['outbox']['card_free_min_pct']};\n"
        f"export const CHUNK_MAGIC_U32 = 0x{v['magic_u32']:08x};\n"
        f"export const CHUNK_VERSION = {v['version']};\n"
        f"export const CHUNK_HEADER_BYTES = {chunk['header_bytes']};\n"
        f"export const CHUNK_PAYLOAD_BYTES = {chunk['payload_bytes']};\n"
        f"export const CHUNK_FLAG_PREVIEW = {chunk['flag_preview']};\n"
        f"export const CHUNK_FLAG_FULL = {chunk['flag_full']};\n"
        f"export const CHUNK_FLAG_LATE = {chunk['flag_late']};\n"
        "\n/** The header at the start of every picture and note chunk, little-endian as the board writes it. */\n"
        f"export interface ChunkHeader {{\n{kinds}}}\n\n"
        "/** Read a chunk's header; null when the chunk is shorter than one. */\n"
        "export function readChunkHeader(bytes: Uint8Array): ChunkHeader | null {\n"
        "  if (bytes.byteLength < CHUNK_HEADER_BYTES) {\n"
        "    return null;\n"
        "  }\n"
        "  const view = new DataView(bytes.buffer, bytes.byteOffset, CHUNK_HEADER_BYTES);\n"
        f"  return {{\n{reads}  }};\n"
        "}\n"
        "\n/** The bytes of a chunk's header, as readChunkHeader reads them back. */\n"
        "export function writeChunkHeader(header: ChunkHeader): Uint8Array {\n"
        "  const bytes = new Uint8Array(CHUNK_HEADER_BYTES);\n"
        "  const view = new DataView(bytes.buffer);\n"
        f"{writes}"
        "  return bytes;\n"
        "}\n"
    )


FEATURE_KEY = re.compile(r"^[a-z][a-z0-9_]{1,11}$")
KCONFIG_NAME = re.compile(r"^[A-Z][A-Z0-9_]*$")


def features_values() -> dict:
    """The feature keys with the Kconfig each needs, and the keys of a board kind whose firmware predates the list."""
    doc = load_yaml("features.yaml")
    keys = list(doc["features"])
    status = json.loads((CONTRACTS / "schema" / "status.schema.json").read_text(encoding="utf-8"))
    most = status["properties"]["features"]["maxItems"]
    if len(keys) > most:
        raise SystemExit(f"features.yaml: {len(keys)} keys, status.schema.json takes {most}")
    for key, options in doc["features"].items():
        if not FEATURE_KEY.match(key) or not all(KCONFIG_NAME.match(one) for one in options):
            raise SystemExit(f"features.yaml: bad key or Kconfig name under {key!r}")
    for board, held in doc["legacy"].items():
        if unknown := [one for one in held if one not in keys]:
            raise SystemExit(f"features.yaml: legacy {board} names unknown keys {unknown}")
    return {"features": doc["features"], "legacy": doc["legacy"]}


def gen_features_h(v: dict) -> str:
    rows = []
    for key, options in v["features"].items():
        if options:
            rows.append("#if " + " && ".join(f"defined(CONFIG_{one})" for one in options))
            rows.append(f"    {c_str(key)},")
            rows.append("#endif")
        else:
            rows.append(f"    {c_str(key)},")
    return banner("contracts/features.yaml", "//") + (
        "#pragma once\n\n"
        '#include "sdkconfig.h"\n\n'
        "// The keys this build reports in up/status, in the contract's order.\n"
        "static const char *const GEN_FEATURES[] = {\n" + "\n".join(rows) + "\n};\n"
        "#define GEN_FEATURE_COUNT (sizeof(GEN_FEATURES) / sizeof(GEN_FEATURES[0]))\n"
    )


def gen_features_ts(v: dict) -> str:
    keys = list(v["features"])
    legacy = "".join(
        f"  {board}: [{', '.join(json.dumps(one) for one in held)}],\n" for board, held in v["legacy"].items()
    )
    return banner("contracts/features.yaml", "//") + (
        "\n/** What a board can do, in the contract's order (KEHOACH 10.6). */\n"
        f"export const FEATURES = [{', '.join(json.dumps(one) for one in keys)}] as const;\n\n"
        "export type Feature = (typeof FEATURES)[number];\n\n"
        "/** The keys of a board whose firmware predates the list, by the board kind it reports. */\n"
        f"export const LEGACY_FEATURES: Readonly<Record<string, readonly Feature[]>> = {{\n{legacy}}};\n\n"
        "export function isFeature(key: string): key is Feature {\n"
        "  return (FEATURES as readonly string[]).includes(key);\n"
        "}\n"
    )


# The bounds sample_plan puts on an enrolment's slots: a part is 1..10, a take at most 30 s.
ENROL_PARTS_MAX = 10
TAKE_SECONDS_MAX = 30
ENROL_PASSAGES_MAX = 3  # KEHOACH 10.18: three passages
ENROL_PASSAGE_CHARS_MAX = 400  # one phone screen, read inside one take


def enrol_values(speaker: dict) -> dict:
    """enrol/vi.json, the passages a person reads to enrol their voice (KEHOACH 10.18), with speaker.yaml's count of
    enrolment commands and the locked wake word said ahead of each; a passage too long, too many of them, or a take
    past the contract's bound is refused."""
    doc = json.loads((CONTRACTS / "enrol" / "vi.json").read_text(encoding="utf-8"))
    wake = json.loads((CONTRACTS / "models.lock.json").read_text(encoding="utf-8"))["models"]["wake"]
    passages, seconds = doc["passage"], doc["passage_seconds"]
    if not 1 <= len(passages) <= ENROL_PASSAGES_MAX:
        raise SystemExit(f"enrol/vi.json: one to {ENROL_PASSAGES_MAX} passages")
    if any(not text.strip() or len(text) > ENROL_PASSAGE_CHARS_MAX for text in passages):
        raise SystemExit(f"enrol/vi.json: each passage holds 1 to {ENROL_PASSAGE_CHARS_MAX} characters")
    if not isinstance(seconds, int) or not 1 <= seconds <= TAKE_SECONDS_MAX:
        raise SystemExit(f"enrol/vi.json: passage_seconds is 1 to {TAKE_SECONDS_MAX}")
    if not 1 <= speaker["enrol_commands"] <= ENROL_PARTS_MAX:
        raise SystemExit(f"speaker.yaml: enrol_commands is 1 to {ENROL_PARTS_MAX} to fit an enrolment's parts")
    if not re.fullmatch(r"[A-Z0-9_]{1,8}\.[A-Z0-9]{1,3}", doc["card_file"]):
        raise SystemExit("enrol/vi.json: card_file is an 8.3 name in capitals, as the card's FAT keeps it")
    return {
        "passages": passages,
        "seconds": seconds,
        "commands": speaker["enrol_commands"],
        "wake": wake["word"],
        "card_file": doc["card_file"],
    }


def gen_enrol_h(e: dict) -> str:
    out = [banner("contracts/enrol/vi.json", "//"), "#pragma once\n"]
    out.append(f'#define GEN_ENROL_CARD_FILE "{e["card_file"]}"')
    return "\n".join(out) + "\n"


def gen_enrol_ts(e: dict) -> str:
    passages = "".join(f"  {json.dumps(text, ensure_ascii=False)},\n" for text in e["passages"])
    return banner("contracts/enrol/vi.json", "//") + (
        "\n/** Commands a person says to enrol their voice: speaker.yaml's enrol_commands (KEHOACH 3.17, 10.18). */\n"
        f"export const ENROL_COMMANDS = {e['commands']};\n\n"
        "/** The wake word of the locked models, said ahead of each of them (KEHOACH 10.18, ADR-0059). */\n"
        f"export const ENROL_WAKE = {json.dumps(e['wake'], ensure_ascii=False)};\n\n"
        "/** The longest take of one passage, in seconds. */\n"
        f"export const ENROL_PASSAGE_SECONDS = {e['seconds']};\n\n"
        "/** The passages a person reads to enrol their voice, in order (KEHOACH 10.18). */\n"
        f"export const ENROL_PASSAGES = [\n{passages}] as const;\n"
    )


def places_values() -> list[dict]:
    return json.loads((CONTRACTS / "places_vn.json").read_text(encoding="utf-8"))["provinces"]


def gen_subtitle_py(v: dict) -> str:
    line, cue, cut, turn = v["line"], v["cue"], v["cut"], v["break"]
    return banner("contracts/subtitle.yaml", "#") + (
        f"\nLINE_CHARS = {line['chars']}\n"
        f"LINE_COUNT = {line['count']}\n"
        f"CUE_MIN_MS = {cue['min_ms']}\n"
        f"CUE_MAX_MS = {cue['max_ms']}\n"
        f"CUE_CHARS_PER_S = {float(cue['chars_per_s'])}\n"
        f"CUE_HOLD_MS = {cue['hold_ms']}\n"
        f"CUE_GAP_MS = {cue['gap_ms']}\n"
        f"PAUSE_MS = {cut['pause_ms']}\n"
        f"BOND = {float(cut['bond'])}\n"
        f"BREAK_SHARE = {float(turn['share'])}\n"
        f"TOP_LONGER = {float(turn['top_longer'])}\n"
        f"TOP_SHORTER = {float(turn['top_shorter'])}\n"
        f"TOP_WORDS = {turn['top_words']}\n"
        f"TOP_THIN = {float(turn['top_thin'])}\n"
    )


def gen_subtitle_ts(v: dict) -> str:
    """What the web shows a cue by, as a module of its own that only the subtitle code loads."""
    line, cue = v["line"], v["cue"]
    return banner("contracts/subtitle.yaml", "//") + (
        f"\nexport const LINE_CHARS = {line['chars']};\n"
        f"export const LINE_COUNT = {line['count']};\n"
        f"export const CUE_MIN_MS = {cue['min_ms']};\n"
        f"export const CUE_CHARS_PER_S = {cue['chars_per_s']};\n"
        f"export const CUE_HOLD_MS = {cue['hold_ms']};\n"
        f"export const CUE_GAP_MS = {cue['gap_ms']};\n"
    )


def gen_places_ts(provinces: list[dict]) -> str:
    """The catalogue as a module of its own, outside index.ts, so the web loads it only with an address form."""
    rows = []
    for province in provinces:
        rows.append(
            f"  {{ code: {json.dumps(province['code'])}, name: {json.dumps(province['name'], ensure_ascii=False)}, wards: [\n"
        )
        rows += [
            f"    {{ code: {json.dumps(ward['code'])}, name: {json.dumps(ward['name'], ensure_ascii=False)} }},\n"
            for ward in province["wards"]
        ]
        rows.append("  ] },\n")
    return banner("contracts/places_vn.json", "//") + (
        "\n/** One commune-level unit: a ward, a commune or a special zone (KEHOACH 10.5). */\n"
        "export interface Ward {\n  code: string;\n  name: string;\n}\n\n"
        "/** One province-level unit of the two-tier catalogue in force since 2025-07-01, its wards by code. */\n"
        "export interface Province {\n  code: string;\n  name: string;\n  wards: readonly Ward[];\n}\n\n"
        "export const PROVINCES: readonly Province[] = [\n" + "".join(rows) + "];\n"
    )


def ts_outputs(
    root: str, suffix: str, t: dict, vision: dict, sensing: dict, features: dict, journal: dict
) -> dict[str, str]:
    """The TypeScript of every contract under root; suffix is ".js" for Node's ESM, "" for a bundler."""
    files = {f"{root}/{name}.ts": gen_payload_ts(name, schema, suffix) for name, schema in schemas()}
    files[f"{root}/topics.ts"] = gen_topics_ts(t, suffix)
    files[f"{root}/vision.ts"] = gen_vision_ts(vision)
    files[f"{root}/sensing.ts"] = gen_sensing_ts(sensing)
    files[f"{root}/features.ts"] = gen_features_ts(features)
    files[f"{root}/journal.ts"] = gen_journal_ts(journal)
    stems = [rel.rsplit("/", 1)[1].removesuffix(".ts") for rel in files]
    files[f"{root}/index.ts"] = (
        banner("contracts/", "//") + "\n" + "".join(f'export * from "./{stem}{suffix}";\n' for stem in sorted(stems))
    )
    return files


def outputs() -> dict[str, str]:
    g = grid_values()
    a = array_values(g)
    s = stream_values()
    t = topic_values()
    afe = afe_values()
    modules = afe_modules()
    lang = lang_vi_values()
    listen = listen_values(g)
    speaker = speaker_values(g)
    subtitle = load_yaml("subtitle.yaml")
    vision = vision_values()
    sensing = sensing_values()
    features = features_values()
    journal = journal_values()
    places = places_values()
    enrol = enrol_values(speaker)
    init = banner("contracts/", "#")
    headset = headset_values()
    outputs = {
        f"{COMMON_INC}/gen_grid.h": gen_grid_h(g),
        f"{COMMON_INC}/gen_array.h": gen_array_h(a),
        f"{COMMON_INC}/gen_stream.h": gen_stream_h(s),
        f"{COMMON_INC}/gen_units.h": gen_units_h(lang),
        f"{COMMON_INC}/gen_listen.h": gen_listen_h(listen),
        f"{COMMON_INC}/gen_speaker.h": gen_speaker_h(speaker),
        f"{COMMON_INC}/gen_vision.h": gen_vision_h(vision),
        f"{COMMON_INC}/gen_sensing.h": gen_sensing_h(sensing),
        f"{COMMON_INC}/gen_tones.h": gen_tones_h(load_yaml("tones.yaml")),
        f"{COMMON_INC}/gen_journal.h": gen_journal_h(journal),
        f"{COMMON_INC}/gen_enrol.h": gen_enrol_h(enrol),
        f"{MQTT_INC}/gen_topics.h": gen_topics_h(t),
        f"{MQTT_INC}/gen_payload.h": gen_payload_h(),
        f"{AFE_INC}/gen_afe.h": gen_afe_h(afe),
        SDKCONFIG_AFE: gen_sdkconfig_afe(modules),
        f"{LANG_INC}/gen_lang_vi.h": gen_lang_vi_h(lang),
        f"{APP_MAIN}/gen_features.h": gen_features_h(features),
        f"{ML_GEN}/__init__.py": init,
        f"{ML_GEN}/grid.py": gen_grid_py(g),
        f"{ML_GEN}/array.py": gen_array_py(a),
        f"{ML_GEN}/afe.py": gen_afe_py(afe, modules),
        f"{ML_GEN}/lang_vi.py": gen_lang_vi_py(lang),
        f"{ML_GEN}/listen.py": gen_listen_py(listen),
        f"{ML_GEN}/speaker.py": gen_speaker_py(speaker),
        f"{ML_GEN}/subtitle.py": gen_subtitle_py(subtitle),
        f"{HOST_GEN}/__init__.py": init,
        f"{HOST_GEN}/grid.py": gen_grid_py(g),
        f"{HOST_GEN}/stream.py": gen_stream_py(s),
        f"{HOST_GEN}/vision.py": gen_vision_py(vision),
        f"{HOST_GEN}/sensing.py": gen_sensing_py(sensing),
        f"{HOST_GEN}/topics.py": gen_topics_py(t),
        f"{HOST_GEN}/payload.py": gen_payload_py(),
        **ts_outputs(BACKEND_GEN, ".js", t, vision, sensing, features, journal),
        **ts_outputs(FRONTEND_GEN, "", t, vision, sensing, features, journal),
        f"{BACKEND_GEN}/places.ts": gen_places_ts(places),
        f"{BACKEND_GEN}/enrol.ts": gen_enrol_ts(enrol),
        f"{FRONTEND_GEN}/places.ts": gen_places_ts(places),
        f"{FRONTEND_GEN}/subtitle.ts": gen_subtitle_ts(subtitle),
    }
    if headset is not None:
        outputs[f"{COMMON_INC}/gen_headset.h"] = gen_headset_h(headset)
        outputs[f"{ML_GEN}/headset.py"] = gen_headset_py(headset)
    return outputs


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out-root", type=Path, default=REPO_ROOT, help="write under this root instead of the repo")
    args = parser.parse_args()
    for rel, text in outputs().items():
        path = args.out_root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        if not path.exists() or path.read_text(encoding="utf-8") != text:
            path.write_text(text, encoding="utf-8")
            print(f"wrote {rel}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
