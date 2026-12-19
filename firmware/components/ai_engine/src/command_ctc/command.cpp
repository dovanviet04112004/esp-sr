#include <math.h>

#include "ai_engine.h"
#include "command_ctc/ctc_score.h"
#include "core/branch.hpp"
#include "core/espdl_net.hpp"
#include "core/model_image.hpp"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "gen_listen.h"
#include "sdkconfig.h"
#include "storage_format.h"
#include "sys_storage.h"

namespace {

const char *const TAG = "ai_command";
// The image names a branch's entries after its backend (KEHOACH 6.3).
const char *const kEntry = "command_ctc";
constexpr long kInt8Min = -128;
constexpr long kInt8Max = 127;
constexpr size_t kLayoutRank = 3; // esp-dl: (1, features, hops) in, (1, frames, classes) out
constexpr uint16_t kFieldMax = UINT16_MAX;

struct Window {
    bool ready, open, streaming;
    ai::Int8Tensor in, out;
    const float *mean, *deviation; // NORM entry: means, then deviations
    int8_t *zero;                  // raw zeros on the input grid: the pad
    float *log_probs;              // frames x classes of the window, PSRAM
    void *work;                    // the forward passes' and the decision's, PSRAM
    float inverse_step;            // 2^-exponent of the input
    size_t features, chunk_hops, chunk_frames, classes, hops_max, frames_max, per_frames;
    size_t hops, pending, frames, scored;
    uint16_t reject, margin, syllable;
    int64_t net_us, frames_us; // the window's net runs and frame scoring, for its log line
    uint32_t net_runs;
};

ai::EspdlNet s_net;
Window s;

int8_t on_grid(float x, float inverse_step)
{
    const long q = lrintf(x * inverse_step);
    return static_cast<int8_t>(q < kInt8Min ? kInt8Min : (q > kInt8Max ? kInt8Max : q));
}

esp_err_t run_chunk()
{
    const int64_t began_us = esp_timer_get_time();
    const esp_err_t err = s_net.step();
    s.net_us += esp_timer_get_time() - began_us;
    s.net_runs++;
    if (err != ESP_OK) { return err; }
    float *frames = s.log_probs + s.frames * s.classes;
    s.frames += s.chunk_frames;
    s.pending = 0;
    return ai_engine_command_ctc_log_probs(s.out.data, s.out.exponent, s.classes, s.chunk_frames, frames);
}

bool laid_out(const ai::Blob &norm)
{
    const ai::Int8Tensor &in = s.in, &out = s.out;
    return in.data != nullptr && out.data != nullptr && in.rank == kLayoutRank && out.rank == kLayoutRank &&
           in.dims[1] * 2 * sizeof(float) == norm.size && out.dims[1] > 0 && in.dims[2] % out.dims[1] == 0 &&
           out.dims[2] >= 2 && out.dims[2] <= AI_ENGINE_COMMAND_CTC_CLASSES_MAX;
}

// The chunk's hop h of features, a feature every chunk_hops int8 apart in esp-dl's (1, features, hops).
void put_hop(size_t h, const int8_t *hop)
{
    for (size_t d = 0; d < s.features; d++) {
        s.in.data[d * s.chunk_hops + h] = hop[d];
    }
}

// The forward passes over the window's frames not yet scored, up to frames; off for the window on an error.
void score_to(size_t frames)
{
    const int64_t began_us = esp_timer_get_time();
    // Timed for the window's log line only.
    const struct Timed {
        int64_t from;
        ~Timed()
        {
            s.frames_us += esp_timer_get_time() - from;
        }
    } timed{began_us};
    if (s.streaming && frames > s.scored) {
        const float *from = s.log_probs + s.scored * s.classes;
        s.streaming = ai_engine_command_ctc_frames(from, frames - s.scored, s.work) == ESP_OK;
        s.scored = frames;
    }
}

} // namespace

namespace ai {

void command_drop() noexcept
{
    s_net.release();
    heap_caps_free(s.zero);
    heap_caps_free(s.log_probs);
    heap_caps_free(s.work);
    s = Window{};
}

esp_err_t command_load() noexcept
{
    const Blob graph = image_find(kEntry, STORAGE_MODEL_KIND_ESPDL);
    const Blob norm = image_find(kEntry, STORAGE_MODEL_KIND_NORM);
    if (graph.data == nullptr || norm.data == nullptr || !image_listens_as_built(kEntry)) { return ESP_OK; }
    uint16_t reject = 0, margin = 0, syllable = 0;
    if (sys_storage_get_u16(STORAGE_NS_KWS, STORAGE_KEY_CMD_REJECT, &reject) != ESP_OK ||
        sys_storage_get_u16(STORAGE_NS_KWS, STORAGE_KEY_CMD_MARGIN, &margin) != ESP_OK ||
        sys_storage_get_u16(STORAGE_NS_KWS, STORAGE_KEY_CMD_SYLLABLE, &syllable) != ESP_OK) {
        ESP_LOGE(TAG, "%s: NVS %s/%s, %s or %s absent, command off until seeded", kEntry, STORAGE_NS_KWS,
                 STORAGE_KEY_CMD_REJECT, STORAGE_KEY_CMD_MARGIN, STORAGE_KEY_CMD_SYLLABLE);
        return ESP_OK;
    }
    const esp_err_t err = s_net.build(graph, kEntry);
    if (err != ESP_OK) { return err; }
    s.in = s_net.input();
    s.out = s_net.output();
    if (!laid_out(norm)) {
        ESP_LOGE(TAG, "%s: input rank %u, output rank %u, or %u norm bytes do not fit a streaming ctc net",
                 kEntry, (unsigned)s.in.rank, (unsigned)s.out.rank, (unsigned)norm.size);
        command_drop();
        return ESP_ERR_INVALID_SIZE;
    }
    s.features = s.in.dims[1];
    if (s.features > AI_ENGINE_COMMAND_CTC_FEATURES_MAX) {
        ESP_LOGE(TAG, "%s: %u features a hop, at most %d", kEntry, (unsigned)s.features,
                 AI_ENGINE_COMMAND_CTC_FEATURES_MAX);
        command_drop();
        return ESP_ERR_INVALID_SIZE;
    }
    s.chunk_hops = s.in.dims[2];
    s.chunk_frames = s.out.dims[1];
    s.classes = s.out.dims[2];
    s.hops_max = GEN_LISTEN_WINDOW_HOPS;
    const size_t stride = s.chunk_hops / s.chunk_frames;
    const size_t frames_max = (s.hops_max + s.chunk_hops - 1) / s.chunk_hops * s.chunk_frames;
    s.frames_max = frames_max;
    s.per_frames = (s.hops_max + stride - 1) / stride;
    s.mean = reinterpret_cast<const float *>(norm.data);
    s.deviation = s.mean + s.features;
    s.inverse_step = ldexpf(1.0f, -s.in.exponent);
    s.zero = static_cast<int8_t *>(heap_caps_malloc(s.features, MALLOC_CAP_SPIRAM));
    s.log_probs =
        static_cast<float *>(heap_caps_malloc(frames_max * s.classes * sizeof(float), MALLOC_CAP_SPIRAM));
    const size_t work_bytes = ai_engine_command_ctc_work_bytes(s.classes, frames_max);
    s.work = heap_caps_calloc(1, work_bytes, MALLOC_CAP_SPIRAM);
    if (s.zero == nullptr || s.log_probs == nullptr || s.work == nullptr) {
        ESP_LOGE(TAG, "%s: no PSRAM for %u B of scoring work, largest free block %u B", kEntry,
                 (unsigned)work_bytes, (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_SPIRAM));
        command_drop();
        return ESP_ERR_NO_MEM;
    }
    for (size_t d = 0; d < s.features; d++) {
        s.zero[d] = on_grid((0.0f - s.mean[d]) / s.deviation[d], s.inverse_step);
    }
    s.reject = reject;
    s.margin = margin;
    s.syllable = syllable;
    s.ready = true;
    ESP_LOGI(TAG, "%s: %u features, %u hops a chunk, %u frames of %u classes, %u hops at most", kEntry,
             (unsigned)s.features, (unsigned)s.chunk_hops, (unsigned)s.chunk_frames, (unsigned)s.classes,
             (unsigned)s.hops_max);
    return ESP_OK;
}

bool command_ready() noexcept
{
    return s.ready;
}

} // namespace ai

esp_err_t ai_engine_command_prepare(const ai_engine_lexicon_t *lexicon)
{
    if (!s.ready || s.open) { return ESP_ERR_INVALID_STATE; }
    return ai_engine_command_ctc_prepare(lexicon, s.classes, s.frames_max, s.work);
}

esp_err_t ai_engine_command_begin(void)
{
    if (!s.ready) { return ESP_ERR_INVALID_STATE; }
    // Empty caches, as training and the int8 simulation start every window (KEHOACH 3.12).
    s_net.reset();
    s.hops = 0;
    s.pending = 0;
    s.frames = 0;
    s.scored = 0;
    s.net_us = 0;
    s.frames_us = 0;
    s.net_runs = 0;
    ai_engine_command_ctc_begin(s.work);
    s.streaming = true;
    s.open = true;
    return ESP_OK;
}

esp_err_t ai_engine_command_step(const float *log_mel)
{
    if (log_mel == nullptr) { return ESP_ERR_INVALID_ARG; }
    if (!s.open) { return ESP_ERR_INVALID_STATE; }
    if (s.hops == s.hops_max) { return ESP_ERR_NO_MEM; }
    int8_t hop[AI_ENGINE_COMMAND_CTC_FEATURES_MAX];
    for (size_t d = 0; d < s.features; d++) {
        hop[d] = on_grid((log_mel[d] - s.mean[d]) / s.deviation[d], s.inverse_step);
    }
    put_hop(s.pending, hop);
    s.hops++;
    s.pending++;
    if (s.pending < s.chunk_hops) { return ESP_OK; }
    const esp_err_t err = run_chunk();
    if (err == ESP_OK) { score_to(s.frames); }
    return err;
}

esp_err_t ai_engine_command_score(const ai_engine_lexicon_t *lexicon, ai_engine_command_result_t *out)
{
    if (lexicon == nullptr || out == nullptr) { return ESP_ERR_INVALID_ARG; }
    if (!s.open) { return ESP_ERR_INVALID_STATE; }
    s.open = false;
    if (s.pending > 0) {
        for (size_t h = s.pending; h < s.chunk_hops; h++) {
            put_hop(h, s.zero);
        }
        const esp_err_t err = run_chunk();
        if (err != ESP_OK) { return err; }
    }
    const size_t stride = s.chunk_hops / s.chunk_frames;
    const size_t frames = (s.hops + stride - 1) / stride;
    if (frames == 0) {
        *out = ai_engine_command_result_t{.command = AI_ENGINE_COMMAND_CTC_REJECTED,
                                          .closest = AI_ENGINE_COMMAND_CTC_REJECTED,
                                          .score_permille = 0,
                                          .margin_permille = kFieldMax,
                                          .free_gap_permille = kFieldMax,
                                          .syllable_gap_permille = kFieldMax};
        return ESP_OK;
    }
    score_to(frames);
    const int64_t finish_from_us = esp_timer_get_time();
    const esp_err_t err = s.streaming && ai_engine_command_ctc_prepared_for(lexicon, s.work)
                              ? ai_engine_command_ctc_finish(lexicon, s.per_frames, s.reject, s.margin,
                                                             s.syllable, s.work, nullptr, out)
                              : ai_engine_command_ctc_decide(s.log_probs, s.classes, frames, s.frames_max,
                                                             lexicon, s.per_frames, s.reject, s.margin,
                                                             s.syllable, s.work, nullptr, out);
    ESP_LOGI(TAG, "window of %u hops: %u net runs in %lld ms, frame scoring %lld ms, finish %lld ms",
             (unsigned)s.hops, (unsigned)s.net_runs, (long long)(s.net_us / 1000),
             (long long)(s.frames_us / 1000), (long long)((esp_timer_get_time() - finish_from_us) / 1000));
    return err;
}

esp_err_t ai_engine_command_abort(void)
{
    if (!s.ready) { return ESP_ERR_INVALID_STATE; }
    s.open = false;
    return ESP_OK;
}

size_t ai_engine_command_features(void)
{
    return s.ready ? s.features : 0;
}
