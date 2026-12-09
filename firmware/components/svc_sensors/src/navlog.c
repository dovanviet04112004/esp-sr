#include "navlog.h"

#include <inttypes.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>

#include "drv_sd.h"
#include "esp_attr.h"
#include "esp_log.h"
#include "gen_sensing.h"

#define US_PER_S 1000000LL
#define PATH_BYTES 48
#define SEQ_DIGITS_MAX 999999
#define SHUTTERS_MAX 4
#define FLUSH_BYTES 4096
#define WRITE_BUFFER_BYTES (2 * FLUSH_BYTES)
#define NO_REQUEST (-1)
#define TYPE_OPEN 0x80 // sb_trk only: a new file, its header the payload
#define TYPE_CLOSE 0x81
#define IMU_SAMPLE_BYTES 12 // six int16, as vision.yaml's nav.log.imu says
#define MESSAGE_MAX_BYTES                                                                                    \
    (GEN_SENSING_NAV_LOG_RECORD_BYTES + GEN_SENSING_NAV_LOG_IMU_BYTES +                                      \
     GEN_SENSING_NAV_IMU_BATCH_MAX * IMU_SAMPLE_BYTES)

static const char *TAG = "navlog";

typedef struct {
    uint32_t boot;
    uint32_t seq;
    int64_t at_us;
} shutter_t;

// do_task's half.
static struct {
    MessageBufferHandle_t card;
    uint32_t boot;
    uint16_t accel_lsb_per_g;
    uint16_t gyro_lsb_per_dps_e1;
    bool active;
    int64_t until_us;
    int64_t file_since_us;
    uint32_t file_seq;
    uint32_t dropped; // records sb_trk had no room for since the last one it took
} s_log;

static atomic_int_least32_t s_request = NO_REQUEST;
static portMUX_TYPE s_shutter_lock = portMUX_INITIALIZER_UNLOCKED;
static shutter_t s_shutters[SHUTTERS_MAX];
static size_t s_shutter_count;

// vet_task's half; PSRAM: a card write may hold it for seconds and internal RAM is detect's (KEHOACH 3.20).
static struct {
    bool open;
    char path[PATH_BYTES];
    uint32_t boot;
    uint32_t seq;
    size_t used;
    uint32_t write_failures;
} s_store;
static EXT_RAM_BSS_ATTR uint8_t s_write[WRITE_BUFFER_BYTES];
static EXT_RAM_BSS_ATTR uint8_t s_message[MESSAGE_MAX_BYTES];

void navlog_init(MessageBufferHandle_t card, uint32_t boot, uint16_t accel_lsb_per_g,
                 uint16_t gyro_lsb_per_dps_e1)
{
    s_log.card = card;
    s_log.boot = boot;
    s_log.accel_lsb_per_g = accel_lsb_per_g;
    s_log.gyro_lsb_per_dps_e1 = gyro_lsb_per_dps_e1;
}

void navlog_request(uint32_t seconds)
{
    const uint32_t capped = seconds > GEN_SENSING_NAV_LOG_MAX_S ? GEN_SENSING_NAV_LOG_MAX_S : seconds;
    atomic_store(&s_request, (int_least32_t)capped);
}

void navlog_shutter(uint32_t boot, uint32_t capture_seq, int64_t at_us)
{
    portENTER_CRITICAL(&s_shutter_lock);
    if (s_shutter_count < SHUTTERS_MAX) {
        s_shutters[s_shutter_count++] = (shutter_t){.boot = boot, .seq = capture_seq, .at_us = at_us};
    }
    portEXIT_CRITICAL(&s_shutter_lock);
}

static bool send(uint8_t type, const void *payload, size_t bytes)
{
    uint8_t message[GEN_SENSING_NAV_LOG_RECORD_BYTES + GEN_SENSING_NAV_LOG_HEADER_BYTES];
    if (bytes > sizeof(message) - GEN_SENSING_NAV_LOG_RECORD_BYTES) { return false; }
    const gen_sensing_nav_record_t record = {.type = type, .bytes = (uint16_t)bytes};
    memcpy(message, &record, sizeof(record));
    if (bytes > 0) { memcpy(message + sizeof(record), payload, bytes); }
    const size_t total = sizeof(record) + bytes;
    if (s_log.card != NULL && xMessageBufferSend(s_log.card, message, total, 0) == total) { return true; }
    s_log.dropped++;
    return false;
}

static bool send_event(int64_t at_us, uint16_t code, uint32_t a, uint32_t b)
{
    const gen_sensing_nav_event_t event = {.t_us = (uint64_t)at_us, .code = code, .a = a, .b = b};
    return send(GEN_SENSING_NAV_LOG_TYPE_EVENT, &event, sizeof(event));
}

static void open_file(int64_t now_us)
{
    const gen_sensing_nav_header_t header = {
        .magic = GEN_SENSING_NAV_LOG_MAGIC,
        .version = GEN_SENSING_NAV_LOG_VERSION,
        .header_bytes = GEN_SENSING_NAV_LOG_HEADER_BYTES,
        .boot = s_log.boot,
        .file_seq = ++s_log.file_seq,
        .start_us = (uint64_t)now_us,
        .accel_lsb_per_g = s_log.accel_lsb_per_g,
        .gyro_lsb_per_dps_e1 = s_log.gyro_lsb_per_dps_e1,
        .rate_hz = GEN_SENSING_NAV_IMU_RATE_HZ,
    };
    s_log.file_since_us = now_us;
    if (!send(TYPE_OPEN, &header, sizeof(header))) {
        ESP_LOGW(TAG, "sb_trk full: file %" PRIu32 " not opened", header.file_seq);
    }
}

static void close_file(void)
{
    if (!send(TYPE_CLOSE, NULL, 0)) {
        ESP_LOGW(TAG, "sb_trk full: the file stays open until the next close");
    }
}

static void act_on_request(int64_t now_us)
{
    const int_least32_t seconds = atomic_exchange(&s_request, NO_REQUEST);
    if (seconds == NO_REQUEST) { return; }
    if (seconds == 0) {
        if (!s_log.active) { return; }
        (void)send_event(now_us, GEN_SENSING_NAV_LOG_EVENT_STOP, 0, 0);
        close_file();
        s_log.active = false;
        ESP_LOGI(TAG, "raw log stopped");
        return;
    }
    s_log.until_us = now_us + (int64_t)seconds * US_PER_S;
    if (s_log.active) { return; }
    s_log.active = true;
    s_log.dropped = 0;
    open_file(now_us);
    (void)send_event(now_us, GEN_SENSING_NAV_LOG_EVENT_START, (uint32_t)seconds, 0);
    ESP_LOGI(TAG, "raw log for %" PRIdLEAST32 " s", seconds);
}

void navlog_tick(int64_t now_us)
{
    act_on_request(now_us);
    shutter_t shutters[SHUTTERS_MAX];
    portENTER_CRITICAL(&s_shutter_lock);
    const size_t count = s_shutter_count;
    memcpy(shutters, s_shutters, count * sizeof(shutters[0]));
    s_shutter_count = 0;
    portEXIT_CRITICAL(&s_shutter_lock);
    if (!s_log.active) { return; }
    for (size_t i = 0; i < count; i++) {
        (void)send_event(shutters[i].at_us, GEN_SENSING_NAV_LOG_EVENT_CAPTURE, shutters[i].boot,
                         shutters[i].seq);
    }
    if (now_us >= s_log.until_us) {
        (void)send_event(now_us, GEN_SENSING_NAV_LOG_EVENT_STOP, 0, 0);
        close_file();
        s_log.active = false;
        ESP_LOGI(TAG, "raw log done");
        return;
    }
    if (now_us - s_log.file_since_us >= (int64_t)GEN_SENSING_NAV_LOG_FILE_S * US_PER_S) {
        close_file();
        open_file(now_us);
    }
}

void navlog_record(const uint8_t *record, size_t bytes)
{
    if (!s_log.active || s_log.card == NULL) { return; }
    if (s_log.dropped > 0) {
        const uint32_t lost = s_log.dropped;
        s_log.dropped = 0;
        int64_t at_us = 0;
        // Every record's payload starts with its t_us (vision.yaml nav.log).
        memcpy(&at_us, record + GEN_SENSING_NAV_LOG_RECORD_BYTES, sizeof(at_us));
        if (!send_event(at_us, GEN_SENSING_NAV_LOG_EVENT_DROPPED, lost, 0)) {
            s_log.dropped = lost + 1;
            return;
        }
    }
    if (xMessageBufferSend(s_log.card, record, bytes, 0) != bytes) { s_log.dropped++; }
}

void navlog_event(int64_t at_us, uint16_t code, uint32_t a)
{
    if (s_log.active) { (void)send_event(at_us, code, a, 0); }
}

static void flush(void)
{
    if (!s_store.open || s_store.used == 0) { return; }
    const esp_err_t err = drv_sd_append(s_store.path, s_write, s_store.used);
    if (err != ESP_OK) {
        s_store.write_failures++;
        ESP_LOGW(TAG, "%s: %u B lost: %s", s_store.path, (unsigned)s_store.used, esp_err_to_name(err));
    }
    s_store.used = 0;
}

static void mark_pending(void)
{
    char mark[PATH_BYTES];
    snprintf(mark, sizeof(mark), GEN_SENSING_NAV_LOG_PENDING "/B%" PRIu32 "_%06" PRIu32 ".PND", s_store.boot,
             s_store.seq);
    const esp_err_t err = drv_sd_write(mark, (const uint8_t *)"", 0);
    if (err != ESP_OK) { ESP_LOGW(TAG, "%s not marked: %s", s_store.path, esp_err_to_name(err)); }
}

static void close_stored(void)
{
    if (!s_store.open) { return; }
    flush();
    mark_pending();
    ESP_LOGI(TAG, "%s closed", s_store.path);
    s_store.open = false;
}

static void path_of(uint32_t boot, uint32_t seq, char *out)
{
    snprintf(out, PATH_BYTES, GEN_SENSING_NAV_LOG_FOLDER "/B%" PRIu32 "/%06" PRIu32 ".NAV", boot, seq);
}

// A name an earlier run of the same boot number left is never written over: the next free seq is taken.
static void open_stored(gen_sensing_nav_header_t *header)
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
        s_store.write_failures++;
        ESP_LOGW(TAG, "%s not started: %s", path, esp_err_to_name(err));
        return;
    }
    strlcpy(s_store.path, path, sizeof(s_store.path));
    s_store.boot = header->boot;
    s_store.seq = seq;
    s_store.used = 0;
    s_store.open = true;
}

void navlog_store(uint32_t wait_ms)
{
    const size_t got =
        xMessageBufferReceive(s_log.card, s_message, sizeof(s_message), pdMS_TO_TICKS(wait_ms));
    if (got < GEN_SENSING_NAV_LOG_RECORD_BYTES) {
        flush();
        return;
    }
    gen_sensing_nav_record_t record;
    memcpy(&record, s_message, sizeof(record));
    if (record.type == TYPE_OPEN && record.bytes == sizeof(gen_sensing_nav_header_t)) {
        gen_sensing_nav_header_t header;
        memcpy(&header, s_message + sizeof(record), sizeof(header));
        open_stored(&header);
        return;
    }
    if (record.type == TYPE_CLOSE) {
        close_stored();
        return;
    }
    if (!s_store.open) { return; }
    if (s_store.used + got > sizeof(s_write)) { flush(); }
    memcpy(s_write + s_store.used, s_message, got);
    s_store.used += got;
    if (s_store.used >= FLUSH_BYTES) { flush(); }
}
