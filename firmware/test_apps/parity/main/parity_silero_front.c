#include <stdlib.h>

#include "dsp_spec.h"
#include "esp_heap_caps.h"
#include "parity.h"

#define CHUNK DSP_SPEC_SILERO_FRONT_CHUNK_SAMPLES
#define CHUNK_VALUES (DSP_SPEC_SILERO_FRONT_FRAMES * DSP_SPEC_SILERO_FRONT_BINS)

bool parity_silero_front(const char *case_name, const void *buf, size_t len)
{
    gold_tensor_t samples, reset, window, out;
    if (!parity_tensor(buf, len, "samples", &samples) || samples.dtype != GOLD_F32 ||
        !parity_tensor(buf, len, "reset", &reset) || !parity_tensor(buf, len, "window", &window) ||
        window.dtype != GOLD_F32 || !parity_tensor(buf, len, "out", &out)) {
        return false;
    }
    const size_t chunks = reset.dims[0];
    if (samples.dims[0] != chunks * CHUNK || window.dims[0] != DSP_SPEC_SILERO_FRONT_WINDOW_POINTS ||
        out.dims[0] != chunks || out.dims[1] != DSP_SPEC_SILERO_FRONT_FRAMES ||
        out.dims[2] != DSP_SPEC_SILERO_FRONT_BINS) {
        return false;
    }
    const size_t bytes = dsp_spec_silero_front_workspace_bytes();
    void *mem = heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM);
    float *flags = malloc(chunks * sizeof(float));
    float *got = heap_caps_calloc(chunks * CHUNK_VALUES, sizeof(float), MALLOC_CAP_SPIRAM);
    dsp_spec_silero_front_t *front = NULL;
    bool ok = mem != NULL && flags != NULL && got != NULL && parity_floats(&reset, flags, chunks) &&
              dsp_spec_silero_front_init(&front, window.data, mem, bytes) == ESP_OK;
    const float *x = samples.data;
    for (size_t k = 0; ok && k < chunks; k++) {
        if (flags[k] != 0.0f) { dsp_spec_silero_front_reset(front); }
        ok = dsp_spec_silero_front_push(front, x + k * CHUNK, got + k * CHUNK_VALUES) == ESP_OK;
    }
    if (ok) { parity_report("silero_front", case_name, "out", out.data, got, chunks * CHUNK_VALUES); }
    free(mem);
    free(flags);
    free(got);
    return ok;
}
