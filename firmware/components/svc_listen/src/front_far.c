#include <inttypes.h>
#include <stdatomic.h>
#include <string.h>

#include "ai_engine.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "front.h"
#include "gen_grid.h"
#include "svc_listen.h"

#define FRONT_VALUES (DSP_SPEC_SWIFT_FRONT_SPECTRA * DSP_SPEC_SWIFT_FRONT_BANDS)
#define JOB_WAIT_MS 100         // past this, core 1 starves: q_clean holds seconds
#define LONGEST_FFT_POINTS 2048 // swift_front's history; two fronts agree once filled
#define CHECK_SETTLE_HOPS (LONGEST_FFT_POINTS / GEN_GRID_HOP_SAMPLES)

typedef struct {
    int16_t pcm[GEN_GRID_HOP_SAMPLES];
    float out[FRONT_VALUES];
    bool ready;
    esp_err_t err;
} job_t;

typedef struct {
    float out[FRONT_VALUES];
    bool ready;
    esp_err_t err;
    bool valid;
} held_t;

typedef struct {
    dsp_spec_swift_front_t *front;
    void *mem;
    float prev[FRONT_VALUES], next[FRONT_VALUES]; // the last hop's frame, then this hop's
    bool prev_ready, next_ready, has_next;
    uint32_t wanted, hops, compared, differ;
} check_t;

static const char *TAG = "svc_listen";

static dsp_spec_swift_front_t *s_front; // cao_task's while a job is out, nhan_task's otherwise
static job_t s_job;                     // internal RAM, as ADR-0027's rule on PSRAM wants
static held_t s_held;                   // the last hop's frame, for front_take
static SemaphoreHandle_t s_given, s_done;
static StaticSemaphore_t s_given_buf, s_done_buf;
static bool s_out;  // a hop given and not collected
static bool s_lost; // this hop not given: cao_task still held the last
static _Atomic uint32_t s_check_asked;
static check_t s_check; // nhan_task's alone

esp_err_t front_init(dsp_spec_swift_front_t *front)
{
    s_given = xSemaphoreCreateBinaryStatic(&s_given_buf);
    s_done = xSemaphoreCreateBinaryStatic(&s_done_buf);
    s_front = front;
    return ESP_OK;
}

uint32_t front_lag_hops(void)
{
    return 1;
}

// The job out comes back into s_held: the front's state is one task's at a time.
static bool collected(void)
{
    if (!s_out) { return true; }
    if (xSemaphoreTake(s_done, pdMS_TO_TICKS(JOB_WAIT_MS)) != pdTRUE) { return false; }
    s_out = false;
    s_held.err = s_job.err;
    s_held.ready = s_job.err == ESP_OK && s_job.ready;
    if (s_held.ready) { memcpy(s_held.out, s_job.out, sizeof(s_held.out)); }
    s_held.valid = true;
    return true;
}

static void check_close(void)
{
    heap_caps_free(s_check.mem);
    memset(&s_check, 0, sizeof(s_check));
}

static void check_open(uint32_t hops)
{
    dsp_spec_swift_front_tables_t tables[DSP_SPEC_SWIFT_FRONT_SPECTRA];
    const size_t bytes = dsp_spec_swift_front_workspace_bytes();
    s_check.mem = heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM);
    esp_err_t err = s_check.mem == NULL ? ESP_ERR_NO_MEM : ai_engine_pitch_tables(tables);
    if (err == ESP_OK) { err = dsp_spec_swift_front_init(&s_check.front, tables, s_check.mem, bytes); }
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "front check: no second front (%s)", esp_err_to_name(err));
        check_close();
        return;
    }
    s_check.wanted = hops;
    ESP_LOGI(TAG, "front check: a front on nhan_task beside cao_task's for %" PRIu32 " hops", hops);
}

// The check's own front on this hop, keeping the last hop's frame for the far one it pairs with.
static void check_give(const int16_t *pcm)
{
    const uint32_t asked = atomic_exchange(&s_check_asked, 0);
    if (asked != 0 && s_check.front == NULL) { check_open(asked); }
    if (s_check.front == NULL) { return; }
    memcpy(s_check.prev, s_check.next, sizeof(s_check.prev));
    s_check.prev_ready = s_check.has_next && s_check.next_ready;
    s_check.has_next = true;
    if (dsp_spec_swift_front_push(s_check.front, pcm, s_check.next, &s_check.next_ready) != ESP_OK) {
        s_check.next_ready = false;
    }
}

static void check_take(const float *out, bool ready)
{
    if (s_check.front == NULL) { return; }
    if (++s_check.hops > CHECK_SETTLE_HOPS && ready && s_check.prev_ready) {
        s_check.compared++;
        if (memcmp(out, s_check.prev, sizeof(s_check.prev)) != 0) { s_check.differ++; }
    }
    if (s_check.hops < s_check.wanted + CHECK_SETTLE_HOPS) { return; }
    ESP_LOGI(TAG, "front check: %" PRIu32 " hops compared bit for bit, %" PRIu32 " differ", s_check.compared,
             s_check.differ);
    check_close();
}

void front_give(const int16_t *pcm)
{
    s_held.valid = false;
    s_lost = false;
    if (s_front == NULL) { return; }
    if (!collected()) {
        s_lost = true;
        return;
    }
    memcpy(s_job.pcm, pcm, sizeof(s_job.pcm));
    s_out = true;
    xSemaphoreGive(s_given);
    check_give(pcm);
}

esp_err_t front_take(float *out, bool *ready)
{
    *ready = false;
    if (s_lost) { return ESP_ERR_TIMEOUT; }
    // Right after a reset no frame is held yet, as no frame is ready over the front's own delay.
    if (!s_held.valid) { return ESP_OK; }
    *ready = s_held.ready;
    if (*ready) { memcpy(out, s_held.out, sizeof(s_held.out)); }
    check_take(out, *ready);
    return s_held.err;
}

void front_reset(void)
{
    if (!collected()) {
        ESP_LOGE(TAG, "front reset skipped: cao_task still holds the front");
        return;
    }
    s_held.valid = false;
    dsp_spec_swift_front_reset(s_front);
    if (s_check.front != NULL) {
        dsp_spec_swift_front_reset(s_check.front);
        s_check.hops = 0;
        s_check.has_next = false;
    }
}

void svc_listen_front_serve(uint32_t wait_ms)
{
    if (s_given == NULL) {
        vTaskDelay(pdMS_TO_TICKS(wait_ms));
        return;
    }
    if (xSemaphoreTake(s_given, pdMS_TO_TICKS(wait_ms)) != pdTRUE) { return; }
    s_job.err = dsp_spec_swift_front_push(s_front, s_job.pcm, s_job.out, &s_job.ready);
    xSemaphoreGive(s_done);
}

esp_err_t svc_listen_front_check(uint32_t hops)
{
    if (hops == 0) { return ESP_ERR_INVALID_ARG; }
    if (s_front == NULL) { return ESP_ERR_INVALID_STATE; }
    atomic_store(&s_check_asked, hops);
    return ESP_OK;
}
