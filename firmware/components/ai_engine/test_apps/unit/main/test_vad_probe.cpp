#include <inttypes.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "ai_engine.h"
#include "core/espdl/espdl_ops.hpp"
#include "core/espdl_net.hpp"
#include "core/model_image.hpp"
#include "dl_model_base.hpp"
#include "dsp_spec/silero_front.h"
#include "esp_heap_caps.h"
#include "esp_partition.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "gen_afe.h"
#include "storage_format.h"
#include "sys_storage.h"
#include "unity.h"

extern const uint8_t vad_streams_start[] asm("_binary_vad_streams_bin_start");

namespace {

constexpr size_t kSectorBytes = 4096;
constexpr int kStreamSteps = 0;        // fed back, a step off grows (measurements/afe/vad.md 9)
constexpr uint32_t kPorts = 6;         // mag, h, c in; p, h_next, c_next out
constexpr size_t kStateBytesMax = 256; // 128 values of int16
constexpr size_t kCutsMax = 8;
constexpr int64_t kUsPerMs = 1000;
constexpr uint32_t kAttachDelayMs = 3000;
constexpr size_t kChunkSamples = DSP_SPEC_SILERO_FRONT_CHUNK_SAMPLES;
constexpr size_t kMagnitudes = DSP_SPEC_SILERO_FRONT_FRAMES * DSP_SPEC_SILERO_FRONT_BINS;
constexpr float kPcmFullScale = 32768.0f;

// Layout written by srpipe.tasks.vad.probe; each chunk's int8 data is padded to four bytes.
struct StreamsHead {
    char magic[4];
    uint32_t chunks;
    uint32_t ports;
};
struct PortRecord {
    char name[16];
    uint32_t values; // of the port a chunk
    uint32_t bits;   // 8 or 16
    int32_t exponent;
};
// After the chunks: the stretch's PCM and the mirror's probability of each chunk, for the vad branch's path.
struct PcmHead {
    char magic[4];
    uint32_t chunks; // 0 for a row the branch never reads
    float prob_gap;  // largest |board - mirror| allowed
};
static_assert(sizeof(StreamsHead) == 12 && sizeof(PortRecord) == 28 && sizeof(PcmHead) == 12,
              "vad_streams.bin layout");

size_t bytes_of(const PortRecord &rec)
{
    return rec.values * rec.bits / 8;
}

struct Ports {
    ai::Int8Tensor tensor[kPorts];
};

Ports ports_of(ai::EspdlNet &net, const PortRecord *rec)
{
    Ports p{};
    for (uint32_t k = 0; k < kPorts; k++) {
        p.tensor[k] = k < kPorts / 2 ? net.input(rec[k].name) : net.output(rec[k].name);
        TEST_ASSERT_NOT_NULL_MESSAGE(p.tensor[k].data, rec[k].name);
        TEST_ASSERT_EQUAL_MESSAGE(rec[k].values, p.tensor[k].elements, rec[k].name);
        TEST_ASSERT_EQUAL_MESSAGE(rec[k].exponent, p.tensor[k].exponent, rec[k].name);
        TEST_ASSERT_EQUAL_MESSAGE(rec[k].bits, p.tensor[k].bits, rec[k].name);
    }
    return p;
}

// The worst step between two ports' values, read as int8 or int16 as the record says.
int worst_of(const void *a, const void *b, const PortRecord &rec)
{
    int worst = 0;
    for (size_t i = 0; i < rec.values; i++) {
        const int x = rec.bits == 16 ? static_cast<const int16_t *>(a)[i] : static_cast<const int8_t *>(a)[i];
        const int y = rec.bits == 16 ? static_cast<const int16_t *>(b)[i] : static_cast<const int8_t *>(b)[i];
        worst = abs(x - y) > worst ? abs(x - y) : worst;
    }
    return worst;
}

// The first values of a port where the board first leaves the simulation, the board's then the simulation's.
void show_first_off(const PortRecord &rec, const void *board, const void *want, uint32_t chunk)
{
    printf("chunk %" PRIu32 " %s off:", chunk, rec.name);
    for (size_t i = 0; i < rec.values && i < 6; i++) {
        const int b =
            rec.bits == 16 ? static_cast<const int16_t *>(board)[i] : static_cast<const int8_t *>(board)[i];
        const int w =
            rec.bits == 16 ? static_cast<const int16_t *>(want)[i] : static_cast<const int8_t *>(want)[i];
        printf(" %d/%d", b, w);
    }
    printf("\n");
}

struct Drift {
    int output; // worst |board - simulation| over p and both states
    int first;  // first chunk with any difference, -1 if none
};

// A chunk's record: its input magnitudes and each output, padded to four bytes.
size_t chunk_bytes_of(const PortRecord *rec)
{
    size_t bytes = 0;
    for (uint32_t k = 0; k < kPorts; k++) {
        bytes += k == 1 || k == 2 ? 0 : bytes_of(rec[k]);
    }
    return (bytes + 3) / 4 * 4;
}

// Every chunk from zero state against the simulation, its h and c copied into the next chunk's when feed.
Drift stream(ai::EspdlNet &net, const Ports &p, const PortRecord *rec, uint32_t chunks, const uint8_t *data,
             bool feed, int64_t *mean_us, int64_t *peak_us)
{
    memset(p.tensor[1].data, 0, bytes_of(rec[1]));
    memset(p.tensor[2].data, 0, bytes_of(rec[2]));
    const size_t chunk_bytes = chunk_bytes_of(rec);
    Drift drift{0, -1};
    bool shown = false;
    int64_t total_us = 0;
    *peak_us = 0;
    for (uint32_t t = 0; t < chunks; t++) {
        const uint8_t *at = data + t * chunk_bytes;
        memcpy(p.tensor[0].data, at, bytes_of(rec[0]));
        at += bytes_of(rec[0]);
        const int64_t started_us = esp_timer_get_time();
        TEST_ASSERT_EQUAL(ESP_OK, net.step());
        const int64_t took_us = esp_timer_get_time() - started_us;
        total_us += took_us;
        *peak_us = took_us > *peak_us ? took_us : *peak_us;
        int worst = 0;
        for (uint32_t k = kPorts / 2; k < kPorts; k++) {
            const int diff = worst_of(p.tensor[k].data, at, rec[k]);
            if (diff > kStreamSteps && !shown) {
                show_first_off(rec[k], p.tensor[k].data, at, t);
                shown = true;
            }
            worst = diff > worst ? diff : worst;
            at += bytes_of(rec[k]);
        }
        drift.output = worst > drift.output ? worst : drift.output;
        if (drift.first < 0 && worst > 0) { drift.first = static_cast<int>(t); }
        // esp-dl may reuse a state input it has read for a state output: stage both first.
        static int8_t staged[2 * kStateBytesMax];
        if (feed) {
            memcpy(staged, p.tensor[4].data, bytes_of(rec[4]));
            memcpy(staged + kStateBytesMax, p.tensor[5].data, bytes_of(rec[5]));
            memcpy(p.tensor[1].data, staged, bytes_of(rec[1]));
            memcpy(p.tensor[2].data, staged + kStateBytesMax, bytes_of(rec[2]));
        }
        // Let IDLE0 run between chunks: seconds of chunks on core 0 trip the task watchdog.
        vTaskDelay(1);
    }
    *mean_us = total_us / chunks;
    return drift;
}

struct Gap {
    float worst; // largest |board - mirror| speech probability
    int flips;   // chunks the two decide apart at afe.yaml's threshold
};

// The vad branch's path over PCM as svc_listen feeds it, from a cleared front and state; carried keeps the
// state.
Gap branch_gap(const int16_t *pcm, const float *want, uint32_t chunks, bool carried)
{
    static float chunk[kChunkSamples];
    static float mags[kMagnitudes];
    const size_t bytes = dsp_spec_silero_front_workspace_bytes();
    void *mem = heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM);
    TEST_ASSERT_NOT_NULL(mem);
    dsp_spec_silero_front_t *front = nullptr;
    TEST_ASSERT_EQUAL(ESP_OK, dsp_spec_silero_front_init(&front, ai_engine_vad_window(), mem, bytes));
    ai_engine_vad_reset();
    Gap gap{0.0f, 0};
    for (uint32_t k = 0; k < chunks; k++) {
        for (size_t i = 0; i < kChunkSamples; i++) {
            chunk[i] = static_cast<float>(pcm[k * kChunkSamples + i]) / kPcmFullScale;
        }
        TEST_ASSERT_EQUAL(ESP_OK, dsp_spec_silero_front_push(front, chunk, mags));
        if (!carried) { ai_engine_vad_reset(); }
        float prob = 0.0f;
        TEST_ASSERT_EQUAL(ESP_OK, ai_engine_vad_step(mags, &prob));
        gap.worst = fmaxf(gap.worst, fabsf(prob - want[k]));
        gap.flips += (prob >= GEN_AFE_VAD_NET_THRESHOLD) != (want[k] >= GEN_AFE_VAD_NET_THRESHOLD) ? 1 : 0;
        vTaskDelay(1);
    }
    heap_caps_free(mem);
    return gap;
}

void model_test(const char *entry, bool profiled)
{
    const ai::Blob blob = ai::image_find(entry, STORAGE_MODEL_KIND_ESPDL);
    TEST_ASSERT_NOT_NULL_MESSAGE(blob.data, entry);
    ai::register_espdl_ops();
    dl::Model model(reinterpret_cast<const char *>(blob.data), fbs::MODEL_LOCATION_IN_FLASH_RODATA, 0,
                    dl::MEMORY_MANAGER_GREEDY, nullptr, false);
    if (profiled) {
        model.run();
        // Back-to-back runs starve IDLE0 past the task watchdog, whose report lands inside a module's time.
        vTaskDelay(1);
        model.profile_module(true);
        vTaskDelay(1);
    }
    TEST_ASSERT_EQUAL_MESSAGE(ESP_OK, model.test(), entry);
    printf("%s: model->test() matches ESP-PPQ\n", entry);
}

} // namespace

TEST_CASE("the vad network and its cuts match ESP-PPQ, then stream with the LSTM state fed back, timed",
          "[vad_probe]")
{
    const esp_partition_t *part = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_ANY,
                                                           STORAGE_MODEL_LABEL_SLOT1);
    TEST_ASSERT_NOT_NULL(part);
    TEST_ASSERT_EQUAL_MESSAGE(ESP_OK, ai_engine_load(1),
                              "models_1 lacks vad_models.bin: run make ai-unit-vad");

    StreamsHead head;
    memcpy(&head, vad_streams_start, sizeof(head));
    TEST_ASSERT_EQUAL_MEMORY("SRVD", head.magic, 4);
    TEST_ASSERT_EQUAL(kPorts, head.ports);
    PortRecord rec[kPorts];
    memcpy(rec, vad_streams_start + sizeof(head), sizeof(rec));
    TEST_ASSERT_LESS_OR_EQUAL(kStateBytesMax, bytes_of(rec[1]));
    TEST_ASSERT_LESS_OR_EQUAL(kStateBytesMax, bytes_of(rec[2]));
    TEST_ASSERT_EQUAL(rec[1].bits, rec[4].bits);
    TEST_ASSERT_EQUAL(rec[2].bits, rec[5].bits);
    const uint8_t *data = vad_streams_start + sizeof(head) + sizeof(rec);

    model_test("vad", true);
    for (size_t k = 0; k < kCutsMax; k++) {
        char entry[16];
        snprintf(entry, sizeof(entry), "vad_c%u", (unsigned)k);
        if (ai::image_find(entry, STORAGE_MODEL_KIND_ESPDL).data == nullptr) { break; }
        model_test(entry, false);
    }

    static ai::EspdlNet net;
    const ai::Blob blob = ai::image_find("vad", STORAGE_MODEL_KIND_ESPDL);
    const size_t psram_before = heap_caps_get_free_size(MALLOC_CAP_SPIRAM);
    const size_t internal_before = heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
    const int64_t build_started_us = esp_timer_get_time();
    TEST_ASSERT_EQUAL(ESP_OK, net.build(blob, "vad"));
    const int64_t build_us = esp_timer_get_time() - build_started_us;
    const size_t psram_bytes = psram_before - heap_caps_get_free_size(MALLOC_CAP_SPIRAM);
    const size_t internal_bytes = internal_before - heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
    const Ports p = ports_of(net, rec);
    TEST_ASSERT_EQUAL(p.tensor[1].exponent, p.tensor[4].exponent);
    TEST_ASSERT_EQUAL(p.tensor[2].exponent, p.tensor[5].exponent);

    int64_t mean_us = 0;
    int64_t peak_us = 0;
    const Drift fed = stream(net, p, rec, head.chunks, data, true, &mean_us, &peak_us);
    printf("vad streamed %" PRIu32
           " chunks with h and c fed back: worst |board - simulation| %d, first off at chunk "
           "%d; %" PRId64 " us mean, %" PRId64 " us peak a 32 ms chunk; built in %" PRId64
           " ms, psram %u B, internal %u B\n",
           head.chunks, fed.output, fed.first, mean_us, peak_us, build_us / kUsPerMs, (unsigned)psram_bytes,
           (unsigned)internal_bytes);
    TEST_ASSERT_LESS_OR_EQUAL(kStreamSteps, fed.output);

    // Each chunk from zero state instead: the outputs past the first must move away from the simulation.
    const Drift stateless = stream(net, p, rec, head.chunks, data, false, &mean_us, &peak_us);
    printf("vad without the state fed back: worst |board - simulation| %d\n", stateless.output);
    TEST_ASSERT_GREATER_THAN(kStreamSteps, stateless.output);
    net.release();

    PcmHead pcm_head;
    const uint8_t *pcm_at = data + head.chunks * chunk_bytes_of(rec);
    memcpy(&pcm_head, pcm_at, sizeof(pcm_head));
    TEST_ASSERT_EQUAL_MEMORY("SRVP", pcm_head.magic, 4);
    if (pcm_head.chunks > 0) {
        TEST_ASSERT_TRUE_MESSAGE(ai_engine_has(AI_ENGINE_MODEL_VAD),
                                 "the vad branch did not build from vad_silero");
        const int16_t *pcm = reinterpret_cast<const int16_t *>(pcm_at + sizeof(pcm_head));
        const float *want = reinterpret_cast<const float *>(pcm + pcm_head.chunks * kChunkSamples);
        const Gap carried = branch_gap(pcm, want, pcm_head.chunks, true);
        printf("vad branch over %" PRIu32 " chunks of PCM: worst |board - mirror| %.5f, %d decided apart\n",
               pcm_head.chunks, (double)carried.worst, carried.flips);
        TEST_ASSERT_LESS_OR_EQUAL_FLOAT(pcm_head.prob_gap, carried.worst);
        // The state cleared at every chunk instead: the branch must leave the mirror.
        const Gap cleared = branch_gap(pcm, want, pcm_head.chunks, false);
        printf("vad branch with its state cleared each chunk: worst |board - mirror| %.5f\n",
               (double)cleared.worst);
        TEST_ASSERT_GREATER_THAN_FLOAT(pcm_head.prob_gap, cleared.worst);
    }

    TEST_ASSERT_EQUAL(ESP_OK, esp_partition_erase_range(part, 0, kSectorBytes));
}

extern "C" void app_main(void)
{
    // Board C has no reset line: the PC opens the port only after the flash has restarted the chip.
    vTaskDelay(pdMS_TO_TICKS(kAttachDelayMs));
    ESP_ERROR_CHECK(sys_storage_init());
    UNITY_BEGIN();
    unity_run_tests_by_tag("[vad_probe]", false);
    UNITY_END();
}
