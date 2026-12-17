#include "svc_outbox.h"

#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

#include "app_err.h"
#include "drv_sd.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "files.h"
#include "gen_topics.h"
#include "gen_sensing.h"
#include "gen_vision.h"
#include "net_mqtt.h"
#include "sys_time.h"

#define PATH_BYTES 40
#define RUNS_DIR "IMG"
#define MARKS_DIR "IMG/PND"
#define MARK_EXTENSION ".PND"
#define RECORD_EXTENSION ".JSN"
#define ENTRY_FILES_MAX (3 * (DRV_SD_NAME_COPIES_MAX + 1)) // JPG, JSN, WAV, each with its copies
#define FILE_NAME_BYTES 16
#define PRUNE_LOOKS_MAX 4 // folder listings one step may make
#define BYTES_PER_MIB (1024u * 1024u)
#define PERCENT 100
#define IDLE_WAIT_MS 1000
#define DECIMAL 10
#define US_PER_MS 1000
#define US_PER_S 1000000
#define MS_PER_S 1000
#define SEQ_DIGITS 6

typedef enum {
    PART_PICTURE = 0,
    PART_NOTE,
    PART_RECORD,
} part_t;

typedef struct {
    uint32_t boot;
    uint32_t seq;
    bool acked;
} pending_t;

typedef struct {
    const char *stem;
    bool plain; // written as <seq>.JSN, not a copy's name
} card_name_t;

typedef struct {
    record_t record; // the pending capture being sent
    char text[NET_MQTT_RECORD_TEXT_BYTES];
    pending_t pending[GEN_VISION_OUTBOX_BATCH];
    size_t pending_count;
    size_t next; // pending's capture being sent; pending_count when none
    bool opened; // record holds pending[next]
    part_t part;
    size_t chunk;
    bool online;
    int64_t scan_at_us;
    bool dated;         // every capture of this run has utcMs
    uint32_t dated_seq; // the last of them looked at
    svc_outbox_card_t card;
    bool counted;   // pending holds a count of the marks
    bool space_due; // measure the card at the next step
    bool pruning;
    int64_t prune_at_us; // a pass that ran out of entries waits until then
    uint32_t walked_run; // the pass is past every run up to this one
    uint32_t run;        // the run folder being walked; 0 none
    uint32_t pruned_seq; // its entries up to this one are done
    uint64_t total_bytes;
    uint64_t free_bytes;
} outbox_t;

typedef struct {
    bool collect; // add each mark to pending, as a pass does
    uint32_t count;
} marks_t;

typedef struct {
    uint32_t after;
    uint32_t boot; // the lowest run folder past after
    bool found;
} run_t;

typedef struct {
    uint32_t after;
    uint32_t seq; // the lowest entry past after
    bool found;
    bool record; // a .JSN among its files: kept, not still being written
    bool more;   // past ENTRY_FILES_MAX files: the same seq again next step
    size_t count;
    char names[ENTRY_FILES_MAX][FILE_NAME_BYTES];
} card_entry_t;

typedef struct {
    uint32_t after;
    uint32_t seq; // the smallest <seq>.JSN past after
    bool found;
} next_record_t;

static const char *TAG = "svc_outbox";

static svc_outbox_config_t s_cfg;
// PSRAM: internal RAM moves detect's loan in 2 KB steps (measurements/board_c.md §4).
static outbox_t *s;
static portMUX_TYPE s_card_lock = portMUX_INITIALIZER_UNLOCKED;
static svc_outbox_card_t s_card; // what gui_task reads for the heartbeat

esp_err_t svc_outbox_init(const svc_outbox_config_t *cfg)
{
    if (cfg == NULL) { return ESP_ERR_INVALID_ARG; }
    if (s != NULL) { return ESP_ERR_INVALID_STATE; }
    s_cfg = *cfg;
    s = heap_caps_calloc(1, sizeof(*s), MALLOC_CAP_SPIRAM);
    if (s == NULL) { return ESP_ERR_NO_MEM; }
    s->space_due = true;
    return ESP_OK;
}

static void publish_card(void)
{
    portENTER_CRITICAL(&s_card_lock);
    s_card = s->card;
    portEXIT_CRITICAL(&s_card_lock);
}

void svc_outbox_card(svc_outbox_card_t *out)
{
    portENTER_CRITICAL(&s_card_lock);
    *out = s_card;
    portEXIT_CRITICAL(&s_card_lock);
}

static void marks_changed(int delta)
{
    if (s == NULL || (delta < 0 && s->card.pending == 0)) { return; }
    s->card.pending = (uint32_t)((int64_t)s->card.pending + delta);
    publish_card();
}

static uint32_t uptime_ms(void)
{
    return (uint32_t)(esp_timer_get_time() / US_PER_MS);
}

static void stem_of(uint32_t boot, uint32_t seq, char *out, size_t bytes)
{
    snprintf(out, bytes, "IMG/B%" PRIu32 "/%06" PRIu32, boot, seq);
}

static void file_of(uint32_t boot, uint32_t seq, const char *extension, char *out, size_t bytes)
{
    snprintf(out, bytes, "IMG/B%" PRIu32 "/%06" PRIu32 ".%s", boot, seq, extension);
}

static void mark_of(uint32_t boot, uint32_t seq, char *out, size_t bytes)
{
    snprintf(out, bytes, MARKS_DIR "/B%" PRIu32 "_%06" PRIu32 MARK_EXTENSION, boot, seq);
}

static esp_err_t write_card(void *ctx, const char *text, size_t bytes)
{
    card_name_t *name = ctx;
    char path[PATH_BYTES], plain[PATH_BYTES];
    esp_err_t err = drv_sd_name(name->stem, "JSN", path, sizeof(path));
    if (err == ESP_OK) { err = drv_sd_write(path, (const uint8_t *)text, bytes); }
    snprintf(plain, sizeof(plain), "%s.JSN", name->stem);
    name->plain = err == ESP_OK && strcmp(path, plain) == 0;
    return err;
}

static bool keep_on_card(record_t *rec)
{
    if (!drv_sd_ready()) { return false; }
    char stem[PATH_BYTES], mark[PATH_BYTES];
    stem_of(rec->capture.boot, rec->capture.capture_seq, stem, sizeof(stem));
    card_name_t name = {.stem = stem};
    esp_err_t err = net_mqtt_print_record(rec, write_card, &name);
    mark_of(rec->capture.boot, rec->capture.capture_seq, mark, sizeof(mark));
    // A copy's name means an older run left this stem: the late path reads <seq>.* alone, so no mark.
    if (err == ESP_OK && name.plain) {
        err = drv_sd_write(mark, (const uint8_t *)"", 0);
        if (err == ESP_OK) { marks_changed(1); }
    }
    if (s != NULL) { s->space_due = true; }
    if (err != ESP_OK) { ESP_LOGW(TAG, "%s record not kept: %s", stem, esp_err_to_name(err)); }
    return err == ESP_OK;
}

svc_outbox_kept_t svc_outbox_keep(record_t *rec)
{
    rec->capture.late = false;
    rec->capture.sent_boot = s_cfg.boot;
    rec->capture.sent_uptime_ms = uptime_ms();
    const esp_err_t told = net_mqtt_publish_record(rec);
    if (told != ESP_OK && told != ESP_ERR_INVALID_STATE) {
        ESP_LOGW(TAG, "record not sent: %s", esp_err_to_name(told));
    }
    return (svc_outbox_kept_t){.sent = told == ESP_OK, .saved = keep_on_card(rec)};
}

void svc_outbox_hurry(void)
{
    if (s == NULL) { return; }
    const int64_t soon_us = esp_timer_get_time() + (int64_t)GEN_VISION_OUTBOX_AGAIN_S * US_PER_S;
    if (soon_us < s->scan_at_us) { s->scan_at_us = soon_us; }
}

static uint8_t file_kind(ack_kind_t kind)
{
    return kind == ACK_KIND_TRACK ? GEN_SENSING_NAV_FILE_TRACK : GEN_SENSING_NAV_FILE_NAV;
}

static void take_acks(void)
{
    ack_t ack;
    while (s_cfg.acks != NULL && xQueueReceive(s_cfg.acks, &ack, 0) == pdTRUE) {
        if (ack.has_kind && ack.has_file_seq) {
            files_ack(file_kind(ack.kind), ack.boot, ack.file_seq);
            continue;
        }
        if (!ack.has_capture_seq) { continue; }
        char mark[PATH_BYTES];
        mark_of(ack.boot, ack.capture_seq, mark, sizeof(mark));
        const esp_err_t removed = drv_sd_remove(mark);
        if (removed == ESP_OK) { marks_changed(-1); }
        for (size_t i = 0; s != NULL && i < s->pending_count; ++i) {
            if (s->pending[i].boot == ack.boot && s->pending[i].seq == ack.capture_seq) {
                s->pending[i].acked = true;
            }
        }
        ESP_LOGI(TAG, "B%" PRIu32 "/%06" PRIu32 " acked: %s", ack.boot, ack.capture_seq,
                 esp_err_to_name(removed));
    }
}

static bool older(uint32_t boot, uint32_t seq, const pending_t *than)
{
    return boot < than->boot || (boot == than->boot && seq < than->seq);
}

static void add_pending(uint32_t boot, uint32_t seq)
{
    size_t at = s->pending_count;
    if (at == GEN_VISION_OUTBOX_BATCH) {
        if (!older(boot, seq, &s->pending[at - 1])) { return; }
        at--;
    } else {
        s->pending_count++;
    }
    for (; at > 0 && older(boot, seq, &s->pending[at - 1]); --at) {
        s->pending[at] = s->pending[at - 1];
    }
    s->pending[at] = (pending_t){.boot = boot, .seq = seq};
}

static void each_mark(void *ctx, const char *name, size_t bytes, bool is_dir, time_t modified_s)
{
    (void)bytes;
    (void)modified_s;
    marks_t *marks = ctx;
    char *end = NULL;
    if (is_dir || name[0] != 'B') { return; }
    const unsigned long boot = strtoul(name + 1, &end, DECIMAL);
    if (end == name + 1 || *end != '_') { return; }
    const char *digits = end + 1;
    const unsigned long seq = strtoul(digits, &end, DECIMAL);
    if (end == digits || strcasecmp(end, MARK_EXTENSION) != 0) { return; }
    marks->count++;
    if (marks->collect) { add_pending((uint32_t)boot, (uint32_t)seq); }
}

static esp_err_t read_marks(marks_t *marks)
{
    const esp_err_t err = drv_sd_list(MARKS_DIR, each_mark, marks);
    if (err != ESP_OK && err != ESP_ERR_NOT_FOUND) {
        ESP_LOGW(TAG, "marks not read: %s", esp_err_to_name(err));
        return err;
    }
    s->card.pending = marks->count;
    s->counted = true;
    publish_card();
    return ESP_OK;
}

static void scan(void)
{
    s->pending_count = 0;
    s->next = 0;
    s->opened = false;
    marks_t marks = {.collect = true};
    (void)read_marks(&marks);
    if (s->pending_count > 0) { ESP_LOGI(TAG, "%u captures to send again", (unsigned)s->pending_count); }
}

static void finish(void)
{
    s->next++;
    s->opened = false;
}

// What the card holds of a part named in the record, so the server never waits for a file that is gone.
static uint32_t on_card(const pending_t *at, const char *extension, uint32_t bytes)
{
    char path[PATH_BYTES];
    size_t found = 0;
    file_of(at->boot, at->seq, extension, path, sizeof(path));
    return bytes > 0 && drv_sd_size(path, &found) == ESP_OK && found == bytes ? bytes : 0;
}

static esp_err_t open_capture(const pending_t *at)
{
    char path[PATH_BYTES];
    size_t got = 0;
    file_of(at->boot, at->seq, "JSN", path, sizeof(path));
    esp_err_t err = drv_sd_read(path, 0, (uint8_t *)s->text, NET_MQTT_RECORD_TEXT_BYTES, &got);
    if (err == ESP_OK) { err = got < NET_MQTT_RECORD_TEXT_BYTES ? ESP_OK : ESP_ERR_INVALID_SIZE; }
    if (err == ESP_OK) { err = net_mqtt_parse_record(s->text, got, &s->record); }
    if (err != ESP_OK) { return err; }
    capture_t *capture = &s->record.capture;
    capture->image_bytes = on_card(at, "JPG", capture->image_bytes);
    capture->saved = capture->image_bytes > 0;
    capture->note_bytes = on_card(at, "WAV", capture->note_bytes);
    capture->note_saved = capture->note_bytes > 0;
    s->part = PART_PICTURE;
    s->chunk = 0;
    s->opened = true;
    return ESP_OK;
}

static esp_err_t fill_from_card(const void *ctx, size_t offset, uint8_t *data, size_t bytes)
{
    size_t got = 0;
    const esp_err_t err = drv_sd_read(ctx, offset, data, bytes, &got);
    if (err != ESP_OK) { return err; }
    return got == bytes ? ESP_OK : ESP_ERR_INVALID_SIZE;
}

static esp_err_t send_chunk(const pending_t *at, gen_topic_id_t topic, uint16_t flags, const char *extension,
                            uint32_t bytes, bool *done)
{
    char path[PATH_BYTES];
    file_of(at->boot, at->seq, extension, path, sizeof(path));
    const net_mqtt_chunks_t chunks = {
        .topic = topic,
        .flags = flags | GEN_VISION_CHUNK_FLAG_LATE,
        .boot = at->boot,
        .seq = at->seq,
        .total_bytes = bytes,
        .fill = fill_from_card,
        .ctx = path,
        .first_index = s->chunk,
        .chunks_max = 1,
    };
    *done = bytes == 0;
    if (*done) { return ESP_OK; }
    const esp_err_t err = net_mqtt_publish_chunks(&chunks);
    if (err == ESP_OK) { *done = ++s->chunk * GEN_VISION_CHUNK_PAYLOAD_BYTES >= bytes; }
    return err;
}

static esp_err_t send_record(void)
{
    capture_t *capture = &s->record.capture;
    capture->late = true;
    capture->sent_boot = s_cfg.boot;
    capture->sent_uptime_ms = uptime_ms();
    // The clock may have come after the capture, but it only knows this run's uptime (KEHOACH 3.19).
    if (!capture->has_utc_ms && capture->boot == s_cfg.boot) {
        capture->has_utc_ms = sys_time_utc_ms((int64_t)capture->uptime_ms * US_PER_MS, &capture->utc_ms);
    }
    return net_mqtt_publish_record(&s->record);
}

static esp_err_t send_part(const pending_t *at, bool *done)
{
    const capture_t *capture = &s->record.capture;
    switch (s->part) {
    case PART_PICTURE:
        return send_chunk(at, GEN_TOPIC_IMAGE, GEN_VISION_CHUNK_FLAG_FULL, "JPG", capture->image_bytes, done);
    case PART_NOTE: return send_chunk(at, GEN_TOPIC_NOTE, 0, "WAV", capture->note_bytes, done);
    default: *done = true; return send_record();
    }
}

static void send_next(void)
{
    const pending_t *at = &s->pending[s->next];
    if (at->acked) {
        finish();
        return;
    }
    esp_err_t err = s->opened ? ESP_OK : open_capture(at);
    if (err == APP_ERR_RECORD_INVALID || err == ESP_FAIL || err == ESP_ERR_INVALID_SIZE) {
        char mark[PATH_BYTES];
        mark_of(at->boot, at->seq, mark, sizeof(mark));
        ESP_LOGW(TAG, "B%" PRIu32 "/%06" PRIu32 " dropped: .JSN %s", at->boot, at->seq, esp_err_to_name(err));
        if (drv_sd_remove(mark) == ESP_OK) { marks_changed(-1); }
    }
    if (err != ESP_OK) {
        finish();
        return;
    }
    bool done = false;
    err = send_part(at, &done);
    // Full outbox, arena or session: the same chunk again on a later step.
    if (err == ESP_ERR_NOT_FINISHED || err == ESP_ERR_NO_MEM || err == ESP_ERR_INVALID_STATE) { return; }
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "B%" PRIu32 "/%06" PRIu32 " part %d: %s", at->boot, at->seq, (int)s->part,
                 esp_err_to_name(err));
        finish();
        return;
    }
    if (!done) { return; }
    s->chunk = 0;
    if (s->part != PART_RECORD) {
        s->part++;
        return;
    }
    ESP_LOGI(TAG, "B%" PRIu32 "/%06" PRIu32 " sent again: picture %" PRIu32 " B, note %" PRIu32 " B",
             at->boot, at->seq, s->record.capture.image_bytes, s->record.capture.note_bytes);
    finish();
}

static void next_record(void *ctx, const char *name, size_t bytes, bool is_dir, time_t modified_s)
{
    (void)bytes;
    (void)modified_s;
    next_record_t *next = ctx;
    char *end = NULL;
    const unsigned long seq = strtoul(name, &end, DECIMAL);
    if (is_dir || end != name + SEQ_DIGITS || strcasecmp(end, ".JSN") != 0 || seq <= next->after) { return; }
    if (!next->found || seq < next->seq) {
        next->seq = (uint32_t)seq;
        next->found = true;
    }
}

static esp_err_t rewrite_card(void *ctx, const char *text, size_t bytes)
{
    return drv_sd_write(ctx, (const uint8_t *)text, bytes);
}

static void date_files(uint32_t seq, int64_t utc_ms)
{
    static const char *const EXTENSIONS[] = {"JSN", "JPG", "WAV"};
    for (size_t i = 0; i < sizeof(EXTENSIONS) / sizeof(EXTENSIONS[0]); ++i) {
        char path[PATH_BYTES];
        file_of(s_cfg.boot, seq, EXTENSIONS[i], path, sizeof(path));
        (void)drv_sd_set_time(path, (time_t)(utc_ms / MS_PER_S));
    }
}

// A capture of an unset clock gets utcMs once the clock is set, so a later run's resend says when
// (KEHOACH 3.19).
static void date_next(void)
{
    int64_t now_ms = 0;
    if (!sys_time_utc_ms(esp_timer_get_time(), &now_ms)) { return; }
    char folder[PATH_BYTES], path[PATH_BYTES];
    snprintf(folder, sizeof(folder), "IMG/B%" PRIu32, s_cfg.boot);
    next_record_t next = {.after = s->dated_seq};
    if (drv_sd_list(folder, next_record, &next) != ESP_OK || !next.found) {
        s->dated = true;
        return;
    }
    s->dated_seq = next.seq;
    file_of(s_cfg.boot, next.seq, "JSN", path, sizeof(path));
    size_t got = 0;
    esp_err_t err = drv_sd_read(path, 0, (uint8_t *)s->text, NET_MQTT_RECORD_TEXT_BYTES, &got);
    if (err == ESP_OK && got < NET_MQTT_RECORD_TEXT_BYTES) {
        err = net_mqtt_parse_record(s->text, got, &s->record);
    }
    capture_t *capture = &s->record.capture;
    if (err != ESP_OK || got >= NET_MQTT_RECORD_TEXT_BYTES || capture->has_utc_ms ||
        capture->boot != s_cfg.boot) {
        return;
    }
    capture->has_utc_ms = sys_time_utc_ms((int64_t)capture->uptime_ms * US_PER_MS, &capture->utc_ms);
    err = net_mqtt_print_record(&s->record, rewrite_card, path);
    if (err == ESP_OK) { date_files(next.seq, capture->utc_ms); }
    ESP_LOGI(TAG, "B%" PRIu32 "/%06" PRIu32 " dated: %s", s_cfg.boot, next.seq, esp_err_to_name(err));
}

static bool measure(void)
{
    uint64_t size_bytes = 0, room_bytes = 0;
    const esp_err_t err = drv_sd_space(&size_bytes, &room_bytes);
    s->card.mounted = drv_sd_ready();
    s->card.measured = err == ESP_OK;
    s->card.total_mib = (uint32_t)(size_bytes / BYTES_PER_MIB);
    s->card.free_mib = (uint32_t)(room_bytes / BYTES_PER_MIB);
    publish_card();
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "card space not read: %s", esp_err_to_name(err));
        return false;
    }
    s->total_bytes = size_bytes;
    s->free_bytes = room_bytes;
    return true;
}

static void each_run(void *ctx, const char *name, size_t bytes, bool is_dir, time_t modified_s)
{
    (void)bytes;
    (void)modified_s;
    run_t *run = ctx;
    char *end = NULL;
    if (!is_dir || name[0] != 'B') { return; }
    const unsigned long boot = strtoul(name + 1, &end, DECIMAL);
    if (end == name + 1 || *end != '\0' || boot <= run->after) { return; }
    if (!run->found || boot < run->boot) {
        run->boot = (uint32_t)boot;
        run->found = true;
    }
}

static void each_entry(void *ctx, const char *name, size_t bytes, bool is_dir, time_t modified_s)
{
    (void)bytes;
    (void)modified_s;
    card_entry_t *entry = ctx;
    char *end = NULL;
    const unsigned long seq = strtoul(name, &end, DECIMAL);
    if (is_dir || end != name + SEQ_DIGITS || (*end != '.' && *end != '_') || seq <= entry->after) { return; }
    if (!entry->found || seq < entry->seq) {
        *entry = (card_entry_t){.after = entry->after, .seq = (uint32_t)seq, .found = true};
    }
    if (seq != entry->seq) { return; }
    const char *dot = strrchr(name, '.');
    entry->record = entry->record || (dot != NULL && strcasecmp(dot, RECORD_EXTENSION) == 0);
    if (entry->count == ENTRY_FILES_MAX) {
        entry->more = true;
        return;
    }
    strlcpy(entry->names[entry->count++], name, FILE_NAME_BYTES);
}

static void delete_entry(const char *folder, const card_entry_t *entry)
{
    for (size_t i = 0; i < entry->count; ++i) {
        char path[PATH_BYTES + FILE_NAME_BYTES];
        snprintf(path, sizeof(path), "%s/%s", folder, entry->names[i]);
        const esp_err_t err = drv_sd_remove(path);
        if (err != ESP_OK) { ESP_LOGW(TAG, "%s not deleted: %s", path, esp_err_to_name(err)); }
    }
    s->card.pruned++;
    publish_card();
    ESP_LOGI(TAG, "%s/%06" PRIu32 " off the card: %u files", folder, entry->seq, (unsigned)entry->count);
}

// The oldest entry the server acknowledged goes, lowest run then lowest seq; false once none is left.
static bool prune_one(void)
{
    for (size_t look = 0; look < PRUNE_LOOKS_MAX; ++look) {
        if (s->run == 0) {
            run_t run = {.after = s->walked_run};
            if (drv_sd_list(RUNS_DIR, each_run, &run) != ESP_OK || !run.found) { return false; }
            s->run = run.boot;
            s->pruned_seq = 0;
        }
        char folder[PATH_BYTES], mark[PATH_BYTES];
        snprintf(folder, sizeof(folder), RUNS_DIR "/B%" PRIu32, s->run);
        card_entry_t entry = {.after = s->pruned_seq};
        if (drv_sd_list(folder, each_entry, &entry) != ESP_OK || !entry.found) {
            // Empty once every entry went; a run still holding pending entries keeps its folder.
            (void)drv_sd_remove(folder);
            s->walked_run = s->run;
            s->run = 0;
            continue;
        }
        mark_of(s->run, entry.seq, mark, sizeof(mark));
        size_t mark_bytes = 0;
        // Only a card that says the mark is gone makes an entry sent: a busy or failing card keeps it.
        const bool sent = entry.record && drv_sd_size(mark, &mark_bytes) == ESP_ERR_NOT_FOUND;
        if (!sent || !entry.more) { s->pruned_seq = entry.seq; }
        if (!sent) { continue; }
        delete_entry(folder, &entry);
        return true;
    }
    return true;
}

static void tend_card(void)
{
    if (!s->counted) {
        marks_t marks = {0};
        (void)read_marks(&marks);
    }
    if (!s->pruning && (!s->space_due || esp_timer_get_time() < s->prune_at_us)) { return; }
    s->space_due = false;
    if (!measure()) { return; }
    const uint64_t floor_bytes = s->total_bytes * GEN_VISION_OUTBOX_CARD_FREE_MIN_PCT / PERCENT;
    const uint64_t target_bytes = s->total_bytes * GEN_VISION_OUTBOX_CARD_FREE_TARGET_PCT / PERCENT;
    if (!s->pruning && s->free_bytes >= floor_bytes) { return; }
    if (!s->pruning) {
        s->pruning = true;
        s->walked_run = 0;
        s->run = 0;
        ESP_LOGW(TAG, "card %" PRIu32 " of %" PRIu32 " MiB free: the oldest sent entries go",
                 s->card.free_mib, s->card.total_mib);
    }
    if (s->free_bytes >= target_bytes) {
        s->pruning = false;
        ESP_LOGI(TAG, "card %" PRIu32 " MiB free again", s->card.free_mib);
        return;
    }
    if (!prune_one()) {
        s->pruning = false;
        s->prune_at_us = esp_timer_get_time() + (int64_t)GEN_VISION_OUTBOX_RETRY_S * US_PER_S;
        ESP_LOGW(TAG, "card still %" PRIu32 " MiB free: no sent entry is left to delete", s->card.free_mib);
    }
}

uint32_t svc_outbox_step(void)
{
    take_acks();
    if (s == NULL) { return IDLE_WAIT_MS; }
    const bool online = net_mqtt_connected();
    if (online && !s->online) {
        // A new session: what the old one held may be lost, so the pass starts over.
        s->next = s->pending_count;
        s->scan_at_us = 0;
    }
    s->online = online;
    if (!s->dated && !s->opened && drv_sd_ready()) { date_next(); }
    if (drv_sd_ready()) { tend_card(); }
    const uint32_t idle_ms = s->pruning ? GEN_VISION_OUTBOX_STEP_WAIT_MS : IDLE_WAIT_MS;
    const int64_t now_us = esp_timer_get_time();
    if (!online || !drv_sd_ready()) {
        (void)files_step(false, now_us);
        return idle_ms;
    }
    if (s->next >= s->pending_count) {
        // Captures first: a card file goes only while no capture is due.
        if (now_us < s->scan_at_us) {
            return files_step(true, now_us) ? GEN_VISION_OUTBOX_STEP_WAIT_MS : idle_ms;
        }
        s->scan_at_us = now_us + (int64_t)GEN_VISION_OUTBOX_RETRY_S * US_PER_S;
        scan();
        if (s->pending_count == 0) {
            return files_step(true, now_us) ? GEN_VISION_OUTBOX_STEP_WAIT_MS : idle_ms;
        }
    }
    send_next();
    return GEN_VISION_OUTBOX_STEP_WAIT_MS;
}
