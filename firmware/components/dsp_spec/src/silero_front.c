#include <string.h>

#include "dsp_spec/fft.h"
#include "dsp_spec/silero_front.h"
#include "spec_internal.h"

#define CONTEXT_SAMPLES 64 // the previous chunk's tail, read ahead of it
#define PAD_SAMPLES 64     // reflected past the end, as Silero's ONNX graph pads
#define STEP_SAMPLES 128
#define FRAME_SAMPLES (CONTEXT_SAMPLES + DSP_SPEC_SILERO_FRONT_CHUNK_SAMPLES + PAD_SAMPLES)

_Static_assert(STEP_SAMPLES *(DSP_SPEC_SILERO_FRONT_FRAMES - 1) + DSP_SPEC_SILERO_FRONT_WINDOW_POINTS ==
                   FRAME_SAMPLES,
               "the frames span the padded chunk exactly");

struct dsp_spec_silero_front_s {
    const float *window;
    dsp_spec_fft_t *fft;
    float *frame;   // context, chunk, reflection
    float *context; // the last chunk's tail
};

size_t dsp_spec_silero_front_workspace_bytes(void)
{
    return SPEC_ALIGN_BYTES + spec_round_up(sizeof(struct dsp_spec_silero_front_s)) +
           spec_round_up(dsp_spec_fft_workspace_bytes(DSP_SPEC_SILERO_FRONT_WINDOW_POINTS)) +
           spec_round_up(FRAME_SAMPLES * sizeof(float)) + spec_round_up(CONTEXT_SAMPLES * sizeof(float));
}

esp_err_t dsp_spec_silero_front_init(dsp_spec_silero_front_t **out, const float *window, void *mem,
                                     size_t bytes)
{
    if (out == NULL || window == NULL || mem == NULL) { return ESP_ERR_INVALID_ARG; }
    if (bytes < dsp_spec_silero_front_workspace_bytes()) { return ESP_ERR_INVALID_SIZE; }
    spec_carver_t c = spec_carver(mem, bytes);
    dsp_spec_silero_front_t *f = spec_carve(&c, sizeof(*f));
    if (f == NULL) { return ESP_ERR_INVALID_SIZE; }
    memset(f, 0, sizeof(*f));
    f->window = window;
    const size_t fft_bytes = dsp_spec_fft_workspace_bytes(DSP_SPEC_SILERO_FRONT_WINDOW_POINTS);
    const esp_err_t err =
        dsp_spec_fft_init(&f->fft, DSP_SPEC_SILERO_FRONT_WINDOW_POINTS, spec_carve(&c, fft_bytes), fft_bytes);
    if (err != ESP_OK) { return err; }
    f->frame = spec_carve(&c, FRAME_SAMPLES * sizeof(float));
    f->context = spec_carve(&c, CONTEXT_SAMPLES * sizeof(float));
    if (f->context == NULL) { return ESP_ERR_INVALID_SIZE; }
    dsp_spec_silero_front_reset(f);
    *out = f;
    return ESP_OK;
}

void dsp_spec_silero_front_reset(dsp_spec_silero_front_t *front)
{
    if (front == NULL) { return; }
    memset(front->context, 0, CONTEXT_SAMPLES * sizeof(float));
}

esp_err_t dsp_spec_silero_front_push(dsp_spec_silero_front_t *front, const float *chunk, float *out)
{
    if (front == NULL || chunk == NULL || out == NULL) { return ESP_ERR_INVALID_ARG; }
    float *frame = front->frame;
    const size_t heard = CONTEXT_SAMPLES + DSP_SPEC_SILERO_FRONT_CHUNK_SAMPLES;
    memcpy(frame, front->context, CONTEXT_SAMPLES * sizeof(float));
    memcpy(frame + CONTEXT_SAMPLES, chunk, DSP_SPEC_SILERO_FRONT_CHUNK_SAMPLES * sizeof(float));
    // Reflection leaves the last sample out, as torch and numpy reflect.
    for (size_t i = 0; i < PAD_SAMPLES; i++) {
        frame[heard + i] = frame[heard - 2 - i];
    }
    memcpy(front->context, frame + heard - CONTEXT_SAMPLES, CONTEXT_SAMPLES * sizeof(float));
    for (size_t f = 0; f < DSP_SPEC_SILERO_FRONT_FRAMES; f++) {
        const esp_err_t err = spec_fft_magnitudes(front->fft, frame + f * STEP_SAMPLES, front->window,
                                                  out + f * DSP_SPEC_SILERO_FRONT_BINS);
        if (err != ESP_OK) { return err; }
    }
    return ESP_OK;
}
