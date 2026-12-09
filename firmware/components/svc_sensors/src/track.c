#include "track.h"

#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

#include "drv_sd.h"
#include "esp_attr.h"
#include "esp_log.h"

#define US_PER_S 1000000LL
#define PATH_BYTES 48
#define DECIMAL 10
#define SEQ_DIGITS 6
#define SEQ_DIGITS_MAX 999999
#define FLUSH_BYTES 1024
#define LEFT_OPEN_MAX 8 // OPN marks a boot turns pending; the rest wait a boot
#define TYPE_OPEN 0x90  // sb_trk only, apart from the raw log's 0x80s
#define TYPE_CLOSE 0x91
#define TYPE_POINT 0x92
#define TYPE_STOP 0x93
#define OPEN_EXTENSION ".OPN"
#define PENDING_EXTENSION ".PND"

static const char *TAG = "track";

// do_task's half.
static struct {
    MessageBufferHandle_t card;
    uint32_t boot;
    bool open;
    uint32_t file_seq;
    int64_t file_since_us;
    bool has_point;
    int64_t point_us;
    bool resting;
    uint32_t dropped;
} s_pick;

// vet_task's half; PSRAM: a card write may hold it for seconds and internal RAM is detect's (KEHOACH 3.20).
static struct {
    bool recovered;
    bool open;
    char path[PATH_BYTES];
    uint32_t boot;
    uint32_t seq;
    size_t used;
    uint32_t write_failures;
} s_file;
static EXT_RAM_BSS_ATTR uint8_t s_write[2 * FLUSH_BYTES];

void track_init(MessageBufferHandle_t card, uint32_t boot)
{
    s_pick.card = card;
    s_pick.boot = boot;
}

static bool send(uint8_t type, const void *payload, size_t bytes)
{
    uint8_t message[GEN_SENSING_NAV_LOG_RECORD_BYTES + GEN_SENSING_NAV_TRACK_POINT_BYTES];
    if (bytes > sizeof(message) - GEN_SENSING_NAV_LOG_RECORD_BYTES) { return false; }
    const gen_sensing_nav_record_t record = {.type = type, .bytes = (uint16_t)bytes};
    memcpy(message, &record, sizeof(record));
    if (bytes > 0) { memcpy(message + sizeof(record), payload, bytes); }
    const size_t total = sizeof(record) + bytes;
    if (s_pick.card != NULL && xMessageBufferSend(s_pick.card, message, total, 0) == total) { return true; }
    if (s_pick.dropped++ == 0) { ESP_LOGW(TAG, "sb_trk full: track records dropped"); }
    return false;
}

static void open_file(int64_t now_us)
{
    const gen_sensing_track_header_t header = {
        .magic = GEN_SENSING_NAV_TRACK_MAGIC,
        .version = GEN_SENSING_NAV_TRACK_VERSION,
        .header_bytes = GEN_SENSING_NAV_TRACK_HEADER_BYTES,
        .boot = s_pick.boot,
        .file_seq = s_pick.file_seq + 1,
        .start_us = (uint64_t)now_us,
    };
    if (!send(TYPE_OPEN, &header, sizeof(header))) { return; }
    s_pick.file_seq = header.file_seq;
    s_pick.file_since_us = now_us;
    s_pick.open = true;
}

static void roll(int64_t now_us)
{
    if (s_pick.open && now_us - s_pick.file_since_us >= (int64_t)GEN_SENSING_NAV_TRACK_FILE_S * US_PER_S) {
        s_pick.open = !send(TYPE_CLOSE, NULL, 0);
    }
    if (!s_pick.open) { open_file(now_us); }
}

static bool due(int64_t now_us, bool resting)
{
    if (!s_pick.has_point || (resting && !s_pick.resting)) { return true; }
    const int64_t every_s = resting ? GEN_SENSING_NAV_TRACK_STILL_S : GEN_SENSING_NAV_TRACK_MOVING_S;
    return now_us - s_pick.point_us >= every_s * US_PER_S;
}

void track_place(int64_t now_us, const gen_sensing_track_point_t *point)
{
    const bool resting = (point->flags & GEN_SENSING_NAV_TRACK_FLAG_MOVING) == 0;
    const bool take = due(now_us, resting);
    s_pick.resting = resting;
    if (!take) { return; }
    roll(now_us);
    if (!s_pick.open || !send(TYPE_POINT, point, sizeof(*point))) { return; }
    s_pick.has_point = true;
    s_pick.point_us = now_us;
}

void track_stop(int64_t now_us, const gen_sensing_track_stop_t *stop)
{
    roll(now_us);
    if (s_pick.open) { (void)send(TYPE_STOP, stop, sizeof(*stop)); }
}

bool track_owns(uint8_t type)
{
    return type >= TYPE_OPEN && type <= TYPE_STOP;
}

static void mark_of(const char *folder, const char *extension, uint32_t boot, uint32_t seq, char *out)
{
    snprintf(out, PATH_BYTES, "%s/B%" PRIu32 "_%06" PRIu32 "%s", folder, boot, seq, extension);
}

static void mark(const char *folder, const char *extension, uint32_t boot, uint32_t seq)
{
    char path[PATH_BYTES];
    mark_of(folder, extension, boot, seq, path);
    const esp_err_t err = drv_sd_write(path, (const uint8_t *)"", 0);
    if (err != ESP_OK) { ESP_LOGW(TAG, "%s not written: %s", path, esp_err_to_name(err)); }
}

static void unmark(const char *folder, const char *extension, uint32_t boot, uint32_t seq)
{
    char path[PATH_BYTES];
    mark_of(folder, extension, boot, seq, path);
    (void)drv_sd_remove(path);
}

typedef struct {
    uint32_t boot[LEFT_OPEN_MAX];
    uint32_t seq[LEFT_OPEN_MAX];
    size_t count;
} left_open_t;

static void each_open(void *ctx, const char *name, size_t bytes, bool is_dir, time_t modified_s)
{
    (void)bytes;
    (void)modified_s;
    left_open_t *left = ctx;
    char *end = NULL;
    if (is_dir || name[0] != 'B' || left->count == LEFT_OPEN_MAX) { return; }
    const unsigned long boot = strtoul(name + 1, &end, DECIMAL);
    if (end == name + 1 || *end != '_') { return; }
    const char *digits = end + 1;
    const unsigned long seq = strtoul(digits, &end, DECIMAL);
    if (end != digits + SEQ_DIGITS || strcasecmp(end, OPEN_EXTENSION) != 0) { return; }
    left->boot[left->count] = (uint32_t)boot;
    left->seq[left->count] = (uint32_t)seq;
    left->count++;
}

// A file an earlier run left open ends where the power went: it goes out as a closed one (KEHOACH 3.20).
static void recover(void)
{
    if (s_file.recovered) { return; }
    s_file.recovered = true;
    left_open_t left = {0};
    if (drv_sd_list(GEN_SENSING_NAV_TRACK_OPEN, each_open, &left) != ESP_OK) { return; }
    for (size_t i = 0; i < left.count; i++) {
        mark(GEN_SENSING_NAV_TRACK_PENDING, PENDING_EXTENSION, left.boot[i], left.seq[i]);
        unmark(GEN_SENSING_NAV_TRACK_OPEN, OPEN_EXTENSION, left.boot[i], left.seq[i]);
        ESP_LOGI(TAG, "B%" PRIu32 "/%06" PRIu32 " left open: pending now", left.boot[i], left.seq[i]);
    }
}

void track_flush(void)
{
    recover();
    if (!s_file.open || s_file.used == 0) { return; }
    const esp_err_t err = drv_sd_append(s_file.path, s_write, s_file.used);
    if (err != ESP_OK) {
        s_file.write_failures++;
        ESP_LOGW(TAG, "%s: %u B lost: %s", s_file.path, (unsigned)s_file.used, esp_err_to_name(err));
    }
    s_file.used = 0;
}

static void close_stored(void)
{
    if (!s_file.open) { return; }
    track_flush();
    mark(GEN_SENSING_NAV_TRACK_PENDING, PENDING_EXTENSION, s_file.boot, s_file.seq);
    unmark(GEN_SENSING_NAV_TRACK_OPEN, OPEN_EXTENSION, s_file.boot, s_file.seq);
    ESP_LOGI(TAG, "%s closed", s_file.path);
    s_file.open = false;
}

static void path_of(uint32_t boot, uint32_t seq, char *out)
{
    snprintf(out, PATH_BYTES, GEN_SENSING_NAV_TRACK_FOLDER "/B%" PRIu32 "/%06" PRIu32 ".TRK", boot, seq);
}

// A name an earlier run of the same boot number left is never written over: the next free seq is taken.
static void open_stored(gen_sensing_track_header_t *header)
{
    close_stored();
    char path[PATH_BYTES];
    uint32_t seq = header->file_seq;
    path_of(header->boot, seq, path);
    while (drv_sd_exists(path) && seq < SEQ_DIGITS_MAX) {
        path_of(header->boot, ++seq, path);
    }
    header->file_seq = seq;
    const esp_err_t err = drv_sd_write(path, (const uint8_t *)header, sizeof(*header));
    if (err != ESP_OK) {
        s_file.write_failures++;
        ESP_LOGW(TAG, "%s not started: %s", path, esp_err_to_name(err));
        return;
    }
    strlcpy(s_file.path, path, sizeof(s_file.path));
    s_file.boot = header->boot;
    s_file.seq = seq;
    s_file.used = 0;
    s_file.open = true;
    mark(GEN_SENSING_NAV_TRACK_OPEN, OPEN_EXTENSION, s_file.boot, s_file.seq);
}

static void append(uint8_t type, const uint8_t *payload, size_t bytes)
{
    if (!s_file.open) { return; }
    const gen_sensing_nav_record_t record = {.type = type, .bytes = (uint16_t)bytes};
    if (s_file.used + sizeof(record) + bytes > sizeof(s_write)) { track_flush(); }
    memcpy(s_write + s_file.used, &record, sizeof(record));
    memcpy(s_write + s_file.used + sizeof(record), payload, bytes);
    s_file.used += sizeof(record) + bytes;
    if (s_file.used >= FLUSH_BYTES) { track_flush(); }
}

void track_store(const uint8_t *message, size_t bytes)
{
    recover();
    gen_sensing_nav_record_t record;
    if (bytes < sizeof(record)) { return; }
    memcpy(&record, message, sizeof(record));
    const uint8_t *payload = message + sizeof(record);
    if (record.bytes != bytes - sizeof(record)) { return; }
    if (record.type == TYPE_OPEN && record.bytes == sizeof(gen_sensing_track_header_t)) {
        gen_sensing_track_header_t header;
        memcpy(&header, payload, sizeof(header));
        open_stored(&header);
    } else if (record.type == TYPE_CLOSE) {
        close_stored();
    } else if (record.type == TYPE_POINT && record.bytes == sizeof(gen_sensing_track_point_t)) {
        append(GEN_SENSING_NAV_TRACK_TYPE_POINT, payload, record.bytes);
    } else if (record.type == TYPE_STOP && record.bytes == sizeof(gen_sensing_track_stop_t)) {
        append(GEN_SENSING_NAV_TRACK_TYPE_STOP, payload, record.bytes);
    }
}
