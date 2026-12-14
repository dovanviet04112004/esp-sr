#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "ai_engine.h"
#include "core/espdl_net.hpp"
#include "core/model_image.hpp"
#include "dl_model_base.hpp"
#include "esp_heap_caps.h"
#include "esp_partition.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "storage_format.h"
#include "sys_storage.h"
#include "unity.h"

extern const uint8_t vad_streams_start[] asm("_binary_vad_streams_bin_start");

namespace {

constexpr size_t kSectorBytes = 4096;
constexpr int kToleranceSteps = 1; // one int8 step, as model->test() allows (KEHOACH 3.14)
constexpr uint32_t kPorts = 6;     // mag, h, c in; p, h_next, c_next out
constexpr size_t kStateBytesMax = 256;
constexpr size_t kCutsMax = 8;
constexpr int64_t kUsPerMs = 1000;

// Layout written by srpipe.tasks.vad.probe; each chunk's int8 data is padded to four bytes.
struct StreamsHead {
    char magic[4];
    uint32_t chunks;
    uint32_t ports;
};
struct PortRecord {
    char name[16];
    uint32_t bytes; // int8 values of the port a chunk
    int32_t exponent;
};
static_assert(sizeof(StreamsHead) == 12 && sizeof(PortRecord) == 24, "vad_streams.bin layout");

struct Ports {
    ai::Int8Tensor tensor[kPorts];
};

Ports ports_of(ai::EspdlNet &net, const PortRecord *rec)
{
    Ports p{};
    for (uint32_t k = 0; k < kPorts; k++) {
        p.tensor[k] = k < kPorts / 2 ? net.input(rec[k].name) : net.output(rec[k].name);
        TEST_ASSERT_NOT_NULL_MESSAGE(p.tensor[k].data, rec[k].name);
        TEST_ASSERT_EQUAL_MESSAGE(rec[k].bytes, p.tensor[k].elements, rec[k].name);
        TEST_ASSERT_EQUAL_MESSAGE(rec[k].exponent, p.tensor[k].exponent, rec[k].name);
    }
    return p;
}

int worst_of(const int8_t *a, const int8_t *b, size_t n)
{
    int worst = 0;
    for (size_t i = 0; i < n; i++) {
        const int diff = abs(a[i] - b[i]);
        worst = diff > worst ? diff : worst;
    }
    return worst;
}

struct Drift {
    int output; // worst |board - simulation| over p and both states
    int first;  // first chunk with any difference, -1 if none
};

// Every chunk from zero state against the simulation, its h and c copied into the next chunk's when feed.
Drift stream(ai::EspdlNet &net, const Ports &p, const PortRecord *rec, uint32_t chunks, const uint8_t *data,
             bool feed, int64_t *mean_us, int64_t *peak_us)
{
    memset(p.tensor[1].data, 0, p.tensor[1].elements);
    memset(p.tensor[2].data, 0, p.tensor[2].elements);
    size_t chunk_bytes = 0;
    for (uint32_t k = 0; k < kPorts; k++) {
        chunk_bytes += k == 1 || k == 2 ? 0 : rec[k].bytes;
    }
    chunk_bytes = (chunk_bytes + 3) / 4 * 4;
    Drift drift{0, -1};
    int64_t total_us = 0;
    *peak_us = 0;
    for (uint32_t t = 0; t < chunks; t++) {
        const int8_t *at = reinterpret_cast<const int8_t *>(data + t * chunk_bytes);
        memcpy(p.tensor[0].data, at, rec[0].bytes);
        at += rec[0].bytes;
        const int64_t started_us = esp_timer_get_time();
        TEST_ASSERT_EQUAL(ESP_OK, net.step());
        const int64_t took_us = esp_timer_get_time() - started_us;
        total_us += took_us;
        *peak_us = took_us > *peak_us ? took_us : *peak_us;
        int worst = 0;
        for (uint32_t k = kPorts / 2; k < kPorts; k++) {
            const int diff = worst_of(p.tensor[k].data, at, rec[k].bytes);
            worst = diff > worst ? diff : worst;
            at += rec[k].bytes;
        }
        drift.output = worst > drift.output ? worst : drift.output;
        if (drift.first < 0 && worst > 0) { drift.first = static_cast<int>(t); }
        // esp-dl may reuse a state input it has read for a state output: stage both first.
        static int8_t staged[2 * kStateBytesMax];
        if (feed) {
            memcpy(staged, p.tensor[4].data, rec[4].bytes);
            memcpy(staged + kStateBytesMax, p.tensor[5].data, rec[5].bytes);
            memcpy(p.tensor[1].data, staged, rec[1].bytes);
            memcpy(p.tensor[2].data, staged + kStateBytesMax, rec[2].bytes);
        }
        // Let IDLE0 run between chunks: seconds of chunks on core 0 trip the task watchdog.
        vTaskDelay(1);
    }
    *mean_us = total_us / chunks;
    return drift;
}

void model_test(const char *entry)
{
    const ai::Blob blob = ai::image_find(entry, STORAGE_MODEL_KIND_ESPDL);
    TEST_ASSERT_NOT_NULL_MESSAGE(blob.data, entry);
    dl::Model model(reinterpret_cast<const char *>(blob.data), fbs::MODEL_LOCATION_IN_FLASH_RODATA, 0,
                    dl::MEMORY_MANAGER_GREEDY, nullptr, false);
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
    TEST_ASSERT_LESS_OR_EQUAL(kStateBytesMax, rec[1].bytes);
    TEST_ASSERT_LESS_OR_EQUAL(kStateBytesMax, rec[2].bytes);
    const uint8_t *data = vad_streams_start + sizeof(head) + sizeof(rec);

    model_test("vad");
    for (size_t k = 0; k < kCutsMax; k++) {
        char entry[16];
        snprintf(entry, sizeof(entry), "vad_c%u", (unsigned)k);
        if (ai::image_find(entry, STORAGE_MODEL_KIND_ESPDL).data == nullptr) { break; }
        model_test(entry);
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
    TEST_ASSERT_LESS_OR_EQUAL(kToleranceSteps, fed.output);

    // Each chunk from zero state instead: the outputs past the first must move away from the simulation.
    const Drift stateless = stream(net, p, rec, head.chunks, data, false, &mean_us, &peak_us);
    printf("vad without the state fed back: worst |board - simulation| %d\n", stateless.output);
    TEST_ASSERT_GREATER_THAN(kToleranceSteps, stateless.output);
    net.release();

    TEST_ASSERT_EQUAL(ESP_OK, esp_partition_erase_range(part, 0, kSectorBytes));
}

extern "C" void app_main(void)
{
    ESP_ERROR_CHECK(sys_storage_init());
    UNITY_BEGIN();
    unity_run_tests_by_tag("[vad_probe]", false);
    UNITY_END();
}
