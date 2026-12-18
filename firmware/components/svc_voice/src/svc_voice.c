#include "svc_voice.h"

#include <inttypes.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

#include "app_events.h"
#include "drv_sd.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "gen_enrol.h"
#include "gen_journal.h"
#include "net_mqtt.h"
#include "psa/crypto.h"

#define WHOLE_EXTENSION ".WAV"
#define PART_EXTENSION ".PRT"
#define CLIP_DIGITS 8
#define CLIP_BYTES 4 // of the sha256, as many as its digits spell
#define SHA256_BYTES 32
#define HEX 16
#define FILE_NAME_BYTES 16
#define SPARES_MAX 8      // files deleted in one look at the folder
#define ANSWER_POLL_MS 20 // q_vision's turn between an ask and its answer
#define IDLE_WAIT_MS 1000
#define US_PER_S 1000000LL
#define NOT_NAMED SIZE_MAX

typedef enum {
    CLIP_MISSING = 0,
    CLIP_HELD,
    CLIP_REFUSED, // the server has none for now
} clip_state_t;

typedef struct {
    size_t count;
    char names[SPARES_MAX][FILE_NAME_BYTES];
} spares_t;

static const char *TAG = "svc_voice";

static svc_voice_config_t s_cfg;
static uint8_t *s_block;         // PSRAM, one chunk of a file read back
static _Atomic uint32_t s_count; // held, then wanted in its low half
static _Atomic uint16_t s_whole; // the number of the last list with nothing left to fetch

static struct {
    app_clips_t *want;
    uint8_t *state; // a clip_state_t for each of want's
    bool looked;    // want knows what the folder holds
    bool fetching;  // want's clip at is under way
    size_t at;
    uint16_t index; // its next chunk
    bool asked;
    int64_t asked_us;
    uint8_t tries; // asks or files gone wrong in a row
    int64_t rest_until_us;
} s;

esp_err_t svc_voice_init(const svc_voice_config_t *cfg)
{
    if (cfg == NULL || cfg->wants == NULL || cfg->chunks == NULL) { return ESP_ERR_INVALID_ARG; }
    s_block = heap_caps_malloc(GEN_JOURNAL_CLIP_PAYLOAD_BYTES, MALLOC_CAP_SPIRAM);
    if (s_block == NULL) { return ESP_ERR_NO_MEM; }
    s_cfg = *cfg;
    return ESP_OK;
}

static void path_of(uint32_t clip, const char *extension, char *path)
{
    snprintf(path, SVC_VOICE_PATH_BYTES, GEN_JOURNAL_CLIP_FOLDER "/%08" PRIX32 "%s", clip, extension);
}

void svc_voice_path(uint32_t clip, char *path)
{
    path[0] = '\0';
    if (clip != 0) { path_of(clip, WHOLE_EXTENSION, path); }
}

void svc_voice_count(uint16_t *held, uint16_t *wanted)
{
    const uint32_t count = atomic_load(&s_count);
    *held = (uint16_t)(count >> 16);
    *wanted = (uint16_t)count;
}

bool svc_voice_whole(uint16_t list)
{
    return atomic_load(&s_whole) == list;
}

static void publish_count(void)
{
    uint32_t held = 0;
    for (size_t i = 0; i < s.want->count; i++) {
        held += s.state[i] == CLIP_HELD ? 1 : 0;
    }
    atomic_store(&s_count, held << 16 | s.want->count);
    if (s.looked && held == s.want->count) { atomic_store(&s_whole, s.want->list); }
}

// Asks and answers of the old list mean nothing to the new one; a clip half fetched goes on if it is still
// named.
static void take_want(void)
{
    app_clips_t *next = NULL;
    if (xQueueReceive(s_cfg.wants, &next, 0) != pdTRUE) { return; }
    uint8_t *state = heap_caps_calloc(next->count + 1u, sizeof(*state), MALLOC_CAP_SPIRAM);
    if (state == NULL) {
        ESP_LOGW(TAG, "no PSRAM for %u clips: the old list stays", (unsigned)next->count);
        heap_caps_free(next);
        return;
    }
    heap_caps_free(s.want);
    heap_caps_free(s.state);
    memset(&s, 0, sizeof(s));
    s.want = next;
    s.state = state;
    publish_count();
}

static size_t index_of(uint32_t clip)
{
    for (size_t i = 0; i < s.want->count; i++) {
        if (s.want->ids[i] == clip) { return i; }
    }
    return NOT_NAMED;
}

static void each_file(void *ctx, const char *name, size_t bytes, bool is_dir, time_t modified_s)
{
    (void)bytes;
    (void)modified_s;
    spares_t *spares = ctx;
    char *end = NULL;
    if (is_dir) { return; }
    const unsigned long clip = strtoul(name, &end, HEX);
    const size_t at = end == name + CLIP_DIGITS ? index_of((uint32_t)clip) : NOT_NAMED;
    const bool whole = strcasecmp(end, WHOLE_EXTENSION) == 0;
    if (at != NOT_NAMED && (whole || strcasecmp(end, PART_EXTENSION) == 0)) {
        if (whole) { s.state[at] = CLIP_HELD; }
        return;
    }
    if (spares->count < SPARES_MAX) { strlcpy(spares->names[spares->count++], name, FILE_NAME_BYTES); }
}

static void look(void)
{
    spares_t spares = {0};
    const esp_err_t err = drv_sd_list(GEN_JOURNAL_CLIP_FOLDER, each_file, &spares);
    if (err != ESP_OK && err != ESP_ERR_NOT_FOUND) { return; }
    for (size_t i = 0; i < spares.count; i++) {
        char path[sizeof(GEN_JOURNAL_CLIP_FOLDER) + FILE_NAME_BYTES];
        snprintf(path, sizeof(path), GEN_JOURNAL_CLIP_FOLDER "/%s", spares.names[i]);
        ESP_LOGI(TAG, "%s named by no set, deleted: %s", path, esp_err_to_name(drv_sd_remove(path)));
    }
    s.looked = spares.count < SPARES_MAX;
    publish_count();
}

static void rest(int64_t now_us)
{
    s.tries = 0;
    s.fetching = false;
    s.rest_until_us = now_us + (int64_t)GEN_JOURNAL_CLIP_RETRY_S * US_PER_S;
}

static void count_failure(int64_t now_us)
{
    if (++s.tries >= GEN_JOURNAL_CLIP_TRIES) { rest(now_us); }
}

static bool spells_its_name(uint32_t clip, const char *path, size_t total_bytes)
{
    uint8_t digest[SHA256_BYTES];
    size_t digest_bytes = 0;
    psa_hash_operation_t hash = psa_hash_operation_init();
    bool right = psa_hash_setup(&hash, PSA_ALG_SHA_256) == PSA_SUCCESS;
    for (size_t done = 0, got = 0; right && done < total_bytes; done += got) {
        right = drv_sd_read(path, done, s_block, GEN_JOURNAL_CLIP_PAYLOAD_BYTES, &got) == ESP_OK && got > 0 &&
                psa_hash_update(&hash, s_block, got) == PSA_SUCCESS;
    }
    right = right && psa_hash_finish(&hash, digest, sizeof(digest), &digest_bytes) == PSA_SUCCESS;
    (void)psa_hash_abort(&hash);
    uint32_t spelt = 0;
    for (size_t i = 0; i < CLIP_BYTES; i++) {
        spelt = spelt << 8 | digest[i];
    }
    return right && spelt == clip;
}

static void finish(uint32_t total_bytes, int64_t now_us)
{
    const uint32_t clip = s.want->ids[s.at];
    char part[SVC_VOICE_PATH_BYTES], whole[SVC_VOICE_PATH_BYTES];
    path_of(clip, PART_EXTENSION, part);
    path_of(clip, WHOLE_EXTENSION, whole);
    s.fetching = false;
    if (!spells_its_name(clip, part, total_bytes) || drv_sd_rename(part, whole) != ESP_OK) {
        ESP_LOGW(TAG, "%s is not what its name says, fetched again", part);
        (void)drv_sd_remove(part);
        count_failure(now_us);
        return;
    }
    s.state[s.at] = CLIP_HELD;
    s.tries = 0;
    publish_count();
    ESP_LOGI(TAG, "%s held, %" PRIu32 " B", whole, total_bytes);
}

static void take_chunk(const net_mqtt_clip_chunk_t *in, int64_t now_us)
{
    if (!s.asked || in->clip != s.want->ids[s.at] || (in->count > 0 && in->index != s.index)) { return; }
    s.asked = false;
    const size_t chunks =
        (in->total_bytes + GEN_JOURNAL_CLIP_PAYLOAD_BYTES - 1) / GEN_JOURNAL_CLIP_PAYLOAD_BYTES;
    if (in->count == 0 || in->total_bytes > GEN_JOURNAL_CLIP_MAX_BYTES || in->count != chunks ||
        in->bytes > GEN_JOURNAL_CLIP_PAYLOAD_BYTES) {
        s.state[s.at] = CLIP_REFUSED;
        s.fetching = false;
        return;
    }
    char part[SVC_VOICE_PATH_BYTES];
    path_of(in->clip, PART_EXTENSION, part);
    const esp_err_t err = in->bytes == 0 ? ESP_OK
                          : s.index == 0 ? drv_sd_write(part, in->data, in->bytes)
                                         : drv_sd_append(part, in->data, in->bytes);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "%s: %s", part, esp_err_to_name(err));
        rest(now_us);
        return;
    }
    s.tries = 0;
    s.index += in->bytes > 0 ? 1 : 0;
    if (s.index >= in->count) { finish(in->total_bytes, now_us); }
}

// A piece torn by a power cut is not a whole number of chunks: the clip starts over.
static void resume(uint32_t clip)
{
    char part[SVC_VOICE_PATH_BYTES];
    size_t bytes = 0;
    path_of(clip, PART_EXTENSION, part);
    const bool begun = drv_sd_size(part, &bytes) == ESP_OK;
    if (begun && bytes % GEN_JOURNAL_CLIP_PAYLOAD_BYTES != 0) {
        (void)drv_sd_remove(part);
        bytes = 0;
    }
    s.index = (uint16_t)(bytes / GEN_JOURNAL_CLIP_PAYLOAD_BYTES);
}

static bool open_next(int64_t now_us)
{
    bool refused = false;
    for (size_t i = 0; i < s.want->count; i++) {
        refused = refused || s.state[i] == CLIP_REFUSED;
        if (s.state[i] != CLIP_MISSING) { continue; }
        s.at = i;
        s.fetching = true;
        resume(s.want->ids[i]);
        return true;
    }
    if (!refused) { return false; }
    for (size_t i = 0; i < s.want->count; i++) {
        if (s.state[i] == CLIP_REFUSED) { s.state[i] = CLIP_MISSING; }
    }
    rest(now_us);
    return false;
}

// The enrolment passages as down/enrol brought them, whole, for the board's page to read back
// (KEHOACH 10.18).
static void take_passages(void)
{
    net_mqtt_enrol_t *in = NULL;
    if (s_cfg.enrol == NULL || xQueueReceive(s_cfg.enrol, &in, 0) != pdTRUE) { return; }
    const esp_err_t err = drv_sd_ready()
                              ? drv_sd_write(GEN_ENROL_CARD_FILE, (const uint8_t *)in->text, in->text_bytes)
                              : ESP_ERR_INVALID_STATE;
    ESP_LOGI(TAG, "enrolment passages, %u B: %s", (unsigned)in->text_bytes, esp_err_to_name(err));
    heap_caps_free(in);
}

uint32_t svc_voice_step(void)
{
    if (s_cfg.wants == NULL) { return IDLE_WAIT_MS; }
    const int64_t now_us = esp_timer_get_time();
    take_passages();
    take_want();
    net_mqtt_clip_chunk_t *in = NULL;
    if (xQueueReceive(s_cfg.chunks, &in, 0) == pdTRUE) {
        if (s.want != NULL) { take_chunk(in, now_us); }
        heap_caps_free(in);
    }
    if (s.want == NULL) { return IDLE_WAIT_MS; }
    if (!drv_sd_ready()) {
        // Without a card no clip is ever kept, so nothing is worth waiting for.
        atomic_store(&s_whole, s.want->list);
        return IDLE_WAIT_MS;
    }
    if (!s.looked) {
        look();
        return s.looked ? ANSWER_POLL_MS : IDLE_WAIT_MS;
    }
    if (s.asked && now_us - s.asked_us < (int64_t)GEN_JOURNAL_CLIP_ANSWER_S * US_PER_S) {
        return ANSWER_POLL_MS;
    }
    if (s.asked) {
        s.asked = false;
        count_failure(now_us);
    }
    if (now_us < s.rest_until_us || !net_mqtt_connected()) { return IDLE_WAIT_MS; }
    if (!s.fetching && !open_next(now_us)) { return IDLE_WAIT_MS; }
    if (net_mqtt_ask_clip(s.want->ids[s.at], s.index) != ESP_OK) { return IDLE_WAIT_MS; }
    s.asked = true;
    s.asked_us = now_us;
    return ANSWER_POLL_MS;
}
