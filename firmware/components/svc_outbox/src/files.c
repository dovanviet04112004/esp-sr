#include "files.h"

#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

#include "drv_sd.h"
#include "esp_log.h"
#include "gen_topics.h"
#include "gen_sensing.h"
#include "gen_vision.h"
#include "net_mqtt.h"

#define PATH_BYTES 48
#define DECIMAL 10
#define SEQ_DIGITS 6
#define US_PER_S 1000000LL
#define MARK_EXTENSION ".PND"
#define AWAITING_MAX 8 // sent whole, unacked: skipped until retry_s
#define IDLE_SCAN_S 10 // how often the marks are looked at while nothing is due

typedef struct {
    uint8_t kind;        // GEN_SENSING_NAV_FILE_*
    const char *pending; // its marks, B<boot>_<seq>.PND
    const char *folder;  // its files, <folder>/B<boot>/<seq>.<extension>
    const char *extension;
} kind_t;

// Tracks first: a journey matters more than the raw log queued behind it.
static const kind_t kKinds[] = {
    {GEN_SENSING_NAV_FILE_TRACK, GEN_SENSING_NAV_TRACK_PENDING, GEN_SENSING_NAV_TRACK_FOLDER, "TRK"},
    {GEN_SENSING_NAV_FILE_NAV, GEN_SENSING_NAV_LOG_PENDING, GEN_SENSING_NAV_LOG_FOLDER, "NAV"},
};

typedef struct {
    const kind_t *kind;
    uint32_t boot;
    uint32_t seq;
    bool found;
    int64_t now_us;
} oldest_t;

typedef struct {
    const kind_t *kind;
    uint32_t boot;
    uint32_t seq;
    int64_t retry_at_us;
} awaiting_t;

static const char *TAG = "svc_outbox";

static struct {
    bool sending; // file holds the file being sent
    oldest_t file;
    char path[PATH_BYTES];
    size_t bytes;
    size_t chunk;
    int64_t scan_at_us;
    awaiting_t awaiting[AWAITING_MAX];
    size_t awaiting_count;
} s_files;

static bool is_awaited(const kind_t *kind, uint32_t boot, uint32_t seq, int64_t now_us)
{
    for (size_t i = 0; i < s_files.awaiting_count; i++) {
        const awaiting_t *at = &s_files.awaiting[i];
        if (at->kind == kind && at->boot == boot && at->seq == seq) { return now_us < at->retry_at_us; }
    }
    return false;
}

static void forget_awaited(const kind_t *kind, uint32_t boot, uint32_t seq)
{
    for (size_t i = 0; i < s_files.awaiting_count; i++) {
        const awaiting_t *at = &s_files.awaiting[i];
        if (at->kind != kind || at->boot != boot || at->seq != seq) { continue; }
        s_files.awaiting[i] = s_files.awaiting[--s_files.awaiting_count];
        return;
    }
}

static void await(const oldest_t *file, int64_t now_us)
{
    forget_awaited(file->kind, file->boot, file->seq);
    if (s_files.awaiting_count == AWAITING_MAX) {
        s_files.awaiting[0] = s_files.awaiting[--s_files.awaiting_count];
    }
    s_files.awaiting[s_files.awaiting_count++] = (awaiting_t){
        .kind = file->kind,
        .boot = file->boot,
        .seq = file->seq,
        .retry_at_us = now_us + (int64_t)GEN_VISION_OUTBOX_RETRY_S * US_PER_S,
    };
}

static void mark_of(const kind_t *kind, uint32_t boot, uint32_t seq, char *out)
{
    snprintf(out, PATH_BYTES, "%s/B%" PRIu32 "_%06" PRIu32 MARK_EXTENSION, kind->pending, boot, seq);
}

static void file_of(const kind_t *kind, uint32_t boot, uint32_t seq, char *out)
{
    snprintf(out, PATH_BYTES, "%s/B%" PRIu32 "/%06" PRIu32 ".%s", kind->folder, boot, seq, kind->extension);
}

void files_ack(uint8_t kind, uint32_t boot, uint32_t file_seq)
{
    for (size_t i = 0; i < sizeof(kKinds) / sizeof(kKinds[0]); i++) {
        if (kKinds[i].kind != kind) { continue; }
        char mark[PATH_BYTES];
        mark_of(&kKinds[i], boot, file_seq, mark);
        const esp_err_t removed = drv_sd_remove(mark);
        ESP_LOGI(TAG, "%s B%" PRIu32 "/%06" PRIu32 " acked: %s", kKinds[i].extension, boot, file_seq,
                 esp_err_to_name(removed));
        forget_awaited(&kKinds[i], boot, file_seq);
        if (s_files.sending && s_files.file.kind == &kKinds[i] && s_files.file.boot == boot &&
            s_files.file.seq == file_seq) {
            s_files.sending = false;
        }
    }
}

static void each_mark(void *ctx, const char *name, size_t bytes, bool is_dir, time_t modified_s)
{
    (void)bytes;
    (void)modified_s;
    oldest_t *oldest = ctx;
    char *end = NULL;
    if (is_dir || name[0] != 'B') { return; }
    const unsigned long boot = strtoul(name + 1, &end, DECIMAL);
    if (end == name + 1 || *end != '_') { return; }
    const char *digits = end + 1;
    const unsigned long seq = strtoul(digits, &end, DECIMAL);
    if (end != digits + SEQ_DIGITS || strcasecmp(end, MARK_EXTENSION) != 0) { return; }
    if (is_awaited(oldest->kind, (uint32_t)boot, (uint32_t)seq, oldest->now_us)) { return; }
    if (oldest->found && (boot > oldest->boot || (boot == oldest->boot && seq >= oldest->seq))) { return; }
    oldest->boot = (uint32_t)boot;
    oldest->seq = (uint32_t)seq;
    oldest->found = true;
}

static bool open_oldest(int64_t now_us)
{
    for (size_t i = 0; i < sizeof(kKinds) / sizeof(kKinds[0]); i++) {
        oldest_t oldest = {.kind = &kKinds[i], .now_us = now_us};
        if (drv_sd_list(kKinds[i].pending, each_mark, &oldest) != ESP_OK || !oldest.found) { continue; }
        file_of(oldest.kind, oldest.boot, oldest.seq, s_files.path);
        size_t bytes = 0;
        if (drv_sd_size(s_files.path, &bytes) != ESP_OK || bytes == 0) {
            char mark[PATH_BYTES];
            mark_of(oldest.kind, oldest.boot, oldest.seq, mark);
            ESP_LOGW(TAG, "%s gone: its mark goes too", s_files.path);
            (void)drv_sd_remove(mark);
            return false;
        }
        s_files.file = oldest;
        s_files.bytes = bytes;
        s_files.chunk = 0;
        s_files.sending = true;
        return true;
    }
    return false;
}

static esp_err_t fill_from_card(const void *ctx, size_t offset, uint8_t *data, size_t bytes)
{
    size_t got = 0;
    const esp_err_t err = drv_sd_read(ctx, offset, data, bytes, &got);
    if (err != ESP_OK) { return err; }
    return got == bytes ? ESP_OK : ESP_ERR_INVALID_SIZE;
}

bool files_step(bool online, int64_t now_us)
{
    if (!online) {
        s_files.sending = false;
        return false;
    }
    if (!s_files.sending) {
        if (now_us < s_files.scan_at_us) { return false; }
        s_files.scan_at_us = now_us + (int64_t)IDLE_SCAN_S * US_PER_S;
        if (!open_oldest(now_us)) { return false; }
    }
    const net_mqtt_chunks_t chunks = {
        .topic = GEN_TOPIC_FILE,
        .flags = s_files.file.kind->kind,
        .boot = s_files.file.boot,
        .seq = s_files.file.seq,
        .total_bytes = s_files.bytes,
        .fill = fill_from_card,
        .ctx = s_files.path,
        .first_index = s_files.chunk,
        .chunks_max = 1,
    };
    const esp_err_t err = net_mqtt_publish_chunks(&chunks);
    // Full outbox, arena or session: the same chunk again on a later step.
    if (err == ESP_ERR_NOT_FINISHED || err == ESP_ERR_NO_MEM || err == ESP_ERR_INVALID_STATE) { return true; }
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "%s chunk %u: %s", s_files.path, (unsigned)s_files.chunk, esp_err_to_name(err));
        s_files.sending = false;
        return false;
    }
    if (++s_files.chunk * GEN_VISION_CHUNK_PAYLOAD_BYTES < s_files.bytes) { return true; }
    ESP_LOGI(TAG, "%s sent: %u B, waiting for its ack", s_files.path, (unsigned)s_files.bytes);
    await(&s_files.file, now_us);
    s_files.sending = false;
    s_files.scan_at_us = now_us;
    return true;
}
