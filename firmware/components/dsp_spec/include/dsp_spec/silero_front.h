/** Front end of the vad network Silero VAD: four 256-point magnitude spectra a 512-sample chunk of clean
 * samples (KEHOACH 3.10).
 *  @ctx any | non-blocking | the caller's window is read at every chunk; one stream per instance
 */
#pragma once

#include <stddef.h>

#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define DSP_SPEC_SILERO_FRONT_CHUNK_SAMPLES 512 // new samples a call: two grid hops
#define DSP_SPEC_SILERO_FRONT_WINDOW_POINTS 256 // FFT points and window length
#define DSP_SPEC_SILERO_FRONT_FRAMES 4          // frames a chunk, 128 samples apart
#define DSP_SPEC_SILERO_FRONT_BINS 129          // magnitudes a frame, DC first

typedef struct dsp_spec_silero_front_s dsp_spec_silero_front_t;

/** Bytes a front end needs, its FFT and its padded frame included.
 *  @ctx any | non-blocking
 */
size_t dsp_spec_silero_front_workspace_bytes(void);

/** Build a front end in mem over window, WINDOW_POINTS values of the pinned model, which must outlive it.
 *  @ctx task | non-blocking, dl_fft allocates once | caller owns mem and window
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG | ESP_ERR_INVALID_SIZE short mem | FFT errors
 */
esp_err_t dsp_spec_silero_front_init(dsp_spec_silero_front_t **out, const float *window, void *mem,
                                     size_t bytes);

/** Forget the context, as at the start of a stream.
 *  @ctx any | non-blocking
 */
void dsp_spec_silero_front_reset(dsp_spec_silero_front_t *front);

/** Take one chunk of samples in [-1, 1) and write FRAMES rows of BINS magnitudes, frame after frame.
 *  @ctx any | non-blocking | chunk holds CHUNK_SAMPLES values; caller owns out
 */
esp_err_t dsp_spec_silero_front_push(dsp_spec_silero_front_t *front, const float *chunk, float *out);

#ifdef __cplusplus
}
#endif
