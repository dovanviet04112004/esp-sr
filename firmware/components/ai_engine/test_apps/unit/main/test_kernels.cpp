#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "core/espdl/ops/espdl_float.hpp"
#include "core/espdl/ops/espdl_float_ieee.hpp"
#include "core/espdl/runtime/espdl_preload.hpp"
#include "esp_heap_caps.h"
#include "esp_timer.h"
#include "kernel_cases.h"
#include "sha/sha_core.h"
#include "test_report.h"

extern "C" void ai_engine_stage_sum_row_s8_esp32s3(int8_t *row, const int8_t *x, const int8_t *weights,
                                                   const int32_t *run);
extern "C" void ai_engine_gemv_w8a16_esp32s3(int16_t *y, const int16_t *x, const int8_t *w,
                                             const int32_t *run);

namespace {

constexpr size_t kMaxCases = 640;
constexpr size_t kReportLines = kMaxCases + 8;
constexpr size_t kDigestBytes = 32;
constexpr size_t kAlignBytes = 16;
constexpr int kNegativeCases = 32;
constexpr int kNegativeVectors = 4;
constexpr size_t kVectorBytes = 16;
constexpr int kFloatCases = 100000;
// Silero VAD's LSTM gates as LstmCell runs them: two 512 x 128 int8 matrices, 16 blocks of 8 outputs a call.
constexpr int kGemvInputs = 128;
constexpr int kGemvBlocks = 64;
constexpr int kGemvChunkBlocks = 16;
constexpr int kGemvAhead = 2;
constexpr int kGemvRuns = 5;
constexpr size_t kBlockBiasBytes = 64;
constexpr size_t kLineBytes = 64;
constexpr size_t kEvictBytes = 256 * 1024;

struct Digest {
    const char *kernel;
    int index;
    uint8_t bytes[kDigestBytes];
};

Digest *s_pie = nullptr;
size_t s_pie_count = 0;
size_t s_c_count = 0;
int s_differ = 0;

void *alloc(size_t bytes)
{
    return heap_caps_aligned_alloc(kAlignBytes, bytes, MALLOC_CAP_SPIRAM);
}

void release(void *buffer)
{
    heap_caps_free(buffer);
}

void hex_of(const uint8_t *digest, char *hex)
{
    for (size_t i = 0; i < kDigestBytes; i++) {
        snprintf(hex + 2 * i, 3, "%02x", digest[i]);
    }
}

void record_pie(void *, const char *kernel, int index, const void *bytes, size_t n)
{
    if (s_pie_count == kMaxCases) { return; }
    Digest &d = s_pie[s_pie_count++];
    d.kernel = kernel;
    d.index = index;
    esp_sha(SHA2_256, static_cast<const unsigned char *>(bytes), n, d.bytes);
}

void check_c(void *, const char *kernel, int index, const void *bytes, size_t n)
{
    uint8_t digest[kDigestBytes];
    esp_sha(SHA2_256, static_cast<const unsigned char *>(bytes), n, digest);
    const Digest *pie = s_c_count < s_pie_count ? &s_pie[s_c_count] : nullptr;
    s_c_count++;
    const bool same = pie != nullptr && strcmp(pie->kernel, kernel) == 0 && pie->index == index &&
                      memcmp(pie->bytes, digest, kDigestBytes) == 0;
    s_differ += same ? 0 : 1;
    char hex[2 * kDigestBytes + 1];
    hex_of(pie != nullptr ? pie->bytes : digest, hex);
    test_report_line("kernel %s %d %s %s", kernel, index, hex, same ? "same" : "differs");
}

// The negative control: round half down where tie728 rounds half up must differ from the PIE kernel.
void stage_sum_half_down(int8_t *row, const int8_t *x, const int8_t *weights, const int32_t *run)
{
    for (int i = 0; i < run[0] * static_cast<int>(kVectorBytes); i++) {
        const int32_t p = static_cast<int32_t>(x[i]) * weights[i];
        const int32_t v = run[1] > 0 ? (p - 1 + (1 << (run[1] - 1))) >> run[1] : p;
        const int8_t product = static_cast<int8_t>(v > INT8_MAX ? INT8_MAX : v < INT8_MIN ? INT8_MIN : v);
        row[i] = product;
    }
}

int negative_control()
{
    const size_t bytes = kNegativeVectors * kVectorBytes;
    auto *x = static_cast<int8_t *>(alloc(bytes));
    auto *w = static_cast<int8_t *>(alloc(bytes));
    auto *a = static_cast<int8_t *>(alloc(bytes));
    auto *b = static_cast<int8_t *>(alloc(bytes));
    uint32_t state = 0x2545f491u;
    int differ = 0;
    for (int k = 0; k < kNegativeCases; k++) {
        for (size_t i = 0; i < bytes; i++) {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            x[i] = static_cast<int8_t>(state >> 24);
            w[i] = static_cast<int8_t>(state >> 16);
        }
        const int32_t run[] = {kNegativeVectors, 1 + k % 7, 1};
        ai_engine_stage_sum_row_s8_esp32s3(a, x, w, run);
        stage_sum_half_down(b, x, w, run);
        differ += memcmp(a, b, bytes) != 0 ? 1 : 0;
    }
    release(x);
    release(w);
    release(a);
    release(b);
    return differ;
}

uint32_t next(uint32_t &state)
{
    state ^= state << 13;
    state ^= state >> 17;
    state ^= state << 5;
    return state;
}

// A normal float of exponent field 64..190, so every quotient of two stays normal.
float normal(uint32_t &state)
{
    const uint32_t r = next(state);
    const uint32_t bits = (r & 0x807fffffu) | ((64u + (r >> 8) % 127u) << 23);
    float f;
    memcpy(&f, &bits, sizeof(f));
    return f;
}

int divides_apart()
{
    uint32_t state = 0x6b8b4567u;
    int apart = 0;
    for (int i = 0; i < kFloatCases; i++) {
        const float a = normal(state);
        const float b = normal(state);
        const float chip = ai::divide(a, b);
        const float ieee = ai::ieee::divide(a, b);
        apart += memcmp(&chip, &ieee, sizeof(float)) != 0 ? 1 : 0;
    }
    return apart;
}

int roundings_apart()
{
    uint32_t state = 0x327b23c6u;
    int apart = 0;
    for (int i = 0; i < kFloatCases; i++) {
        const float halves = static_cast<float>(static_cast<int32_t>(next(state) % 1201u) - 600) * 0.5f;
        const float v = i % 2 ? halves : halves + static_cast<float>(next(state) >> 8) * (1.0f / 16777216.0f);
        apart += ai::round_to_s8(v) != ai::ieee::round_half_up(v) ? 1 : 0;
    }
    return apart;
}

// Both matrices' product from PSRAM, the dcache emptied by reading other memory first, the next chunks
// preloaded or not (ADR-0026); the median of kGemvRuns runs.
int64_t gemv_us(bool preloaded)
{
    const size_t matrix_bytes = static_cast<size_t>(kGemvBlocks) * kGemvInputs * 8;
    const size_t chunk_bytes = static_cast<size_t>(kGemvChunkBlocks) * kGemvInputs * 8;
    auto *w = static_cast<int8_t *>(alloc(2 * matrix_bytes));
    auto *bias = static_cast<int8_t *>(alloc(kGemvBlocks * kBlockBiasBytes));
    auto *x = static_cast<int16_t *>(alloc(kGemvInputs * sizeof(int16_t)));
    auto *y = static_cast<int16_t *>(alloc(kGemvBlocks * 8 * sizeof(int16_t)));
    auto *evict = static_cast<uint8_t *>(alloc(kEvictBytes));
    if (w == nullptr || bias == nullptr || x == nullptr || y == nullptr || evict == nullptr) { return -1; }
    memset(w, 1, 2 * matrix_bytes);
    memset(bias, 0, kGemvBlocks * kBlockBiasBytes);
    memset(x, 1, kGemvInputs * sizeof(int16_t));
    memset(evict, 2, kEvictBytes);
    const int chunks = kGemvBlocks / kGemvChunkBlocks;
    auto at = [&](int k) { return w + (k / chunks) * matrix_bytes + (k % chunks) * chunk_bytes; };
    int64_t runs[kGemvRuns];
    for (int r = 0; r < kGemvRuns; r++) {
        volatile uint32_t sink = 0;
        for (size_t i = 0; i < kEvictBytes; i += kLineBytes) {
            sink += evict[i];
        }
        const int64_t started_us = esp_timer_get_time();
        ai::Preload preload(false);
        if (preloaded) {
            for (int k = 1; k <= kGemvAhead; k++) {
                preload.add(at(k), chunk_bytes);
            }
            preload.pump();
        }
        for (int k = 0; k < 2 * chunks; k++) {
            const int32_t run[] = {kGemvChunkBlocks, kGemvInputs, 7,
                                   static_cast<int32_t>(reinterpret_cast<intptr_t>(
                                       bias + (k % chunks) * kGemvChunkBlocks * kBlockBiasBytes)),
                                   k / chunks};
            ai_engine_gemv_w8a16_esp32s3(y + (k % chunks) * kGemvChunkBlocks * 8, x, at(k), run);
            if (preloaded) {
                if (k + kGemvAhead + 1 < 2 * chunks) { preload.add(at(k + kGemvAhead + 1), chunk_bytes); }
                preload.pump();
            }
        }
        preload.finish();
        runs[r] = esp_timer_get_time() - started_us;
    }
    for (void *b : {static_cast<void *>(w), static_cast<void *>(bias), static_cast<void *>(x),
                    static_cast<void *>(y), static_cast<void *>(evict)}) {
        release(b);
    }
    for (int i = 1; i < kGemvRuns; i++) {
        for (int j = i; j > 0 && runs[j] < runs[j - 1]; j--) {
            const int64_t t = runs[j];
            runs[j] = runs[j - 1];
            runs[j - 1] = t;
        }
    }
    return runs[kGemvRuns / 2];
}

} // namespace

extern "C" void app_main(void)
{
    s_pie = static_cast<Digest *>(heap_caps_calloc(kMaxCases, sizeof(Digest), MALLOC_CAP_SPIRAM));
    if (s_pie == nullptr || !test_report_begin("kernels", kReportLines)) {
        printf("kernels: no memory for the report\n");
        return;
    }
    const KernelSink pie = {alloc, release, record_pie, nullptr};
    kernel_cases_pie(&pie);
    const KernelSink c = {alloc, release, check_c, nullptr};
    kernel_cases_c(&c);
    test_report_line("negative stage_sum_row_s8 %d of %d differ", negative_control(), kNegativeCases);
    test_report_line("float divide %d of %d apart", divides_apart(), kFloatCases);
    test_report_line("float round %d of %d apart", roundings_apart(), kFloatCases);
    test_report_line("timing gemv_w8a16 %lld us plain, %lld us preloaded",
                     static_cast<long long>(gemv_us(false)), static_cast<long long>(gemv_us(true)));
    test_report_line("summary %u %u %d", static_cast<unsigned>(s_pie_count), static_cast<unsigned>(s_c_count),
                     s_differ);
    test_report_serve();
}
