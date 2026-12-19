// GENERATED FILE - DO NOT EDIT.
// Source: contracts/speaker.yaml
// Regenerate: python3 tools/gen_contracts.py

#pragma once

#define GEN_SPEAKER_VERSION 1
#define GEN_SPEAKER_HASH 0x40fb2565u // sha256 of the sorted JSON, 4 bytes
#define GEN_SPEAKER_WINDOW_SAMPLES 24000
#define GEN_SPEAKER_PAUSE_HOPS 10
#define GEN_SPEAKER_WAKE_HOPS 32
#define GEN_SPEAKER_TAIL_HOPS 4
#define GEN_SPEAKER_ENROL_COMMANDS 10
#define GEN_SPEAKER_N_FRAMES 149
#define GEN_SPEAKER_N_BANDS 72
#define GEN_SPEAKER_FBANK_CONFIG {.window_samples = 24000, .frame_samples = 400, .hop_samples = 160, .fft_size = 512, .n_bands = 72, .f_min_hz = 20.0f, .f_max_hz = 7600.0f, .preemphasis = 0.97f, .eps = 1e-08f}       // dsp_spec_spk_fbank_config_t
