#pragma once

#include <math.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "dsp_spec/fft.h"

#define SPEC_ALIGN_BYTES 16 // S3 SIMD FFT kernels load 16 bytes at a time
#define SPEC_MIN_FFT_POINTS 64
#define SPEC_MAX_FFT_POINTS 2048

typedef struct {
    uint8_t *at;
    uint8_t *end;
} spec_carver_t;

static inline size_t spec_round_up(size_t bytes)
{
    return (bytes + SPEC_ALIGN_BYTES - 1) & ~(size_t)(SPEC_ALIGN_BYTES - 1);
}

static inline bool spec_fft_points_ok(size_t n)
{
    return n >= SPEC_MIN_FFT_POINTS && n <= SPEC_MAX_FFT_POINTS && (n & (n - 1)) == 0;
}

static inline spec_carver_t spec_carver(void *mem, size_t bytes)
{
    const uintptr_t start = (uintptr_t)mem;
    const uintptr_t aligned = (start + SPEC_ALIGN_BYTES - 1) & ~(uintptr_t)(SPEC_ALIGN_BYTES - 1);
    spec_carver_t c = {.at = (uint8_t *)aligned, .end = (uint8_t *)mem + bytes};
    return c;
}

// Returns NULL once the region is exhausted; every block starts 16-byte aligned.
static inline void *spec_carve(spec_carver_t *c, size_t bytes)
{
    uint8_t *block = c->at;
    c->at += spec_round_up(bytes);
    return c->at <= c->end ? block : NULL;
}

size_t spec_fft_points(const dsp_spec_fft_t *fft);

#if defined(__XTENSA__)
// libgcc's __ieee754_sqrtf, instruction for instruction: sqrtf's bits without its two calls and errno check.
static inline float spec_sqrt_f32(float x)
{
    float y;
    __asm__("mov.s f1, %1\n\t"
            "sqrt0.s f2, f1\n\t"
            "const.s f3, 0\n\t"
            "maddn.s f3, f2, f2\n\t"
            "nexp01.s f4, f1\n\t"
            "const.s f0, 3\n\t"
            "addexp.s f4, f0\n\t"
            "maddn.s f0, f3, f4\n\t"
            "nexp01.s f3, f1\n\t"
            "neg.s f5, f3\n\t"
            "maddn.s f2, f0, f2\n\t"
            "const.s f0, 0\n\t"
            "const.s f6, 0\n\t"
            "const.s f7, 0\n\t"
            "maddn.s f0, f5, f2\n\t"
            "maddn.s f6, f2, f4\n\t"
            "const.s f4, 3\n\t"
            "maddn.s f7, f4, f2\n\t"
            "maddn.s f3, f0, f0\n\t"
            "maddn.s f4, f6, f2\n\t"
            "neg.s f2, f7\n\t"
            "maddn.s f0, f3, f2\n\t"
            "maddn.s f7, f4, f7\n\t"
            "mksadj.s f2, f1\n\t"
            "nexp01.s f1, f1\n\t"
            "maddn.s f1, f0, f0\n\t"
            "neg.s f3, f7\n\t"
            "addexpm.s f0, f2\n\t"
            "addexp.s f3, f2\n\t"
            "divn.s f0, f1, f3\n\t"
            "mov.s %0, f0"
            : "=f"(y)
            : "f"(x)
            : "f0", "f1", "f2", "f3", "f4", "f5", "f6", "f7");
    return y;
}
#else
static inline float spec_sqrt_f32(float x)
{
    return sqrtf(x);
}
#endif

static inline float spec_bin_magnitude(float re, float im)
{
    return spec_sqrt_f32(re * re + im * im);
}

// spec_bin_magnitude of each of the n / 2 + 1 bins dsp_spec_fft_forward gives for in times window.
esp_err_t spec_fft_magnitudes(dsp_spec_fft_t *fft, const float *in, const float *window, float *magnitude);

// Kaldi's POV feature of an NCCF in [-1, 1], (1.0001 - c)^0.15 - 1, in double, as pitch.py takes it.
float spec_pov_feature(float nccf);

// The module's float32 ln, within 2e-6 of ln, as srpipe.dsp.spec.mel.ln_f32 takes it (ADR-0020).
float spec_ln_f32(float x);
