#include <math.h>
#include <string.h>

#include "ai_engine.h"
#include "core/branch.hpp"
#include "core/espdl_net.hpp"
#include "core/model_image.hpp"
#include "dsp_spec/silero_front.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "storage_format.h"

namespace {

const char *const TAG = "ai_vad";
constexpr const char *kEntry = "vad_silero";
constexpr size_t kMagnitudes = DSP_SPEC_SILERO_FRONT_FRAMES * DSP_SPEC_SILERO_FRONT_BINS;
constexpr size_t kWindowBytes = DSP_SPEC_SILERO_FRONT_WINDOW_POINTS * sizeof(float);
constexpr int kBits = 16;
constexpr float kInt16Min = -32768.0f;
constexpr float kInt16Max = 32767.0f;

struct Vad {
    bool ready;
    ai::Int8Tensor mag, h, c, p, h_next, c_next;
    size_t state_bytes;
    int16_t *staged; // h_next then c_next, ahead of the copy back
    float inverse_step;
    const float *window;
};

ai::EspdlNet s_net;
Vad s;

// Half up as ESP-PPQ quantises the graph's input: lrintf rounds exact halves to even (KEHOACH 3.10).
int16_t on_grid(float x, float inverse_step)
{
    const float q = floorf(x * inverse_step + 0.5f);
    return static_cast<int16_t>(q < kInt16Min ? kInt16Min : (q > kInt16Max ? kInt16Max : q));
}

int16_t *values(const ai::Int8Tensor &t)
{
    return reinterpret_cast<int16_t *>(t.data);
}

bool same_grid(const ai::Int8Tensor &in, const ai::Int8Tensor &out)
{
    return in.data != nullptr && out.data != nullptr && in.bits == kBits && out.bits == kBits &&
           in.elements == out.elements && in.exponent == out.exponent;
}

// Silero VAD's step graph as srpipe.tasks.vad.model names it: mag, h, c in; p, h_next, c_next out.
bool ports_found()
{
    s.mag = s_net.input("mag");
    s.h = s_net.input("h");
    s.c = s_net.input("c");
    s.p = s_net.output("p");
    s.h_next = s_net.output("h_next");
    s.c_next = s_net.output("c_next");
    return s.mag.data != nullptr && s.mag.bits == kBits && s.mag.elements == kMagnitudes &&
           s.p.data != nullptr && s.p.bits == kBits && s.p.elements == 1 && same_grid(s.h, s.h_next) &&
           same_grid(s.c, s.c_next) && s.h.elements == s.c.elements;
}

void clear_state()
{
    memset(s.h.data, 0, s.state_bytes);
    memset(s.c.data, 0, s.state_bytes);
}

} // namespace

namespace ai {

void vad_drop() noexcept
{
    s_net.release();
    heap_caps_free(s.staged);
    s = Vad{};
}

esp_err_t vad_load() noexcept
{
    const Blob graph = image_find(kEntry, STORAGE_MODEL_KIND_ESPDL);
    const Blob window = image_find(kEntry, STORAGE_MODEL_KIND_WEIGHTS);
    if (graph.data == nullptr || window.data == nullptr) { return ESP_OK; }
    if (window.size != kWindowBytes) {
        ESP_LOGE(TAG, "%s: a window of %u bytes, the front end takes %u: GMM cuts", kEntry,
                 (unsigned)window.size, (unsigned)kWindowBytes);
        return ESP_OK;
    }
    const esp_err_t err = s_net.build(graph, kEntry);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "%s not built (%s): GMM cuts", kEntry, esp_err_to_name(err));
        vad_drop();
        return ESP_OK;
    }
    s.state_bytes = ports_found() ? s.h.elements * sizeof(int16_t) : 0;
    s.staged = s.state_bytes == 0
                   ? nullptr
                   : static_cast<int16_t *>(heap_caps_malloc(2 * s.state_bytes, MALLOC_CAP_SPIRAM));
    if (s.staged == nullptr) {
        ESP_LOGE(TAG, "%s: not Silero's step graph, or no memory for its state: GMM cuts", kEntry);
        vad_drop();
        return ESP_OK;
    }
    s.inverse_step = ldexpf(1.0f, -s.mag.exponent);
    s.window = reinterpret_cast<const float *>(window.data);
    clear_state();
    s.ready = true;
    ESP_LOGI(TAG, "%s: %u magnitudes at 2^%d a chunk, state %u at 2^%d and 2^%d, speech at 2^%d", kEntry,
             (unsigned)kMagnitudes, s.mag.exponent, (unsigned)s.h.elements, s.h.exponent, s.c.exponent,
             s.p.exponent);
    return ESP_OK;
}

bool vad_ready() noexcept
{
    return s.ready;
}

} // namespace ai

const float *ai_engine_vad_window(void)
{
    return s.ready ? s.window : nullptr;
}

esp_err_t ai_engine_vad_step(const float *magnitudes, float *prob)
{
    if (magnitudes == nullptr || prob == nullptr) { return ESP_ERR_INVALID_ARG; }
    if (!s.ready) { return ESP_ERR_INVALID_STATE; }
    int16_t *in = values(s.mag);
    for (size_t i = 0; i < kMagnitudes; i++) {
        in[i] = on_grid(magnitudes[i], s.inverse_step);
    }
    const esp_err_t err = s_net.step();
    if (err != ESP_OK) { return err; }
    // esp-dl may reuse a state input it has read for a state output: stage both first.
    memcpy(s.staged, s.h_next.data, s.state_bytes);
    memcpy(s.staged + s.h.elements, s.c_next.data, s.state_bytes);
    memcpy(s.h.data, s.staged, s.state_bytes);
    memcpy(s.c.data, s.staged + s.h.elements, s.state_bytes);
    *prob = ldexpf(static_cast<float>(values(s.p)[0]), s.p.exponent);
    return ESP_OK;
}

void ai_engine_vad_reset(void)
{
    if (!s.ready) { return; }
    s_net.reset();
    clear_state();
}
