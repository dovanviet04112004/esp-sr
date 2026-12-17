#include "svc_capture.h"

#include <inttypes.h>
#include <stdbool.h>
#include <string.h>

#include "app_err.h"
#include "app_events.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "svc_note.h"
#include "svc_outbox.h"
#include "sys_time.h"

#define US_PER_MS 1000

_Static_assert(sizeof(((capture_t *)0)->sample_id) == APP_SAMPLE_ID_BYTES,
               "sampleId of capture and q_vision");
_Static_assert(sizeof(((entry_t *)0)->activity_id) == APP_EVT_ID_MAX_BYTES,
               "activityId of entry and q_vision");
_Static_assert((int)ENTRY_END_DONE == (int)APP_ENTRY_DONE - 1 &&
                   (int)ENTRY_END_STOPPED == (int)APP_ENTRY_STOPPED - 1 &&
                   (int)ENTRY_END_TIMEOUT == (int)APP_ENTRY_TIMEOUT - 1,
               "entry.schema.json lists end in app_entry_end_t's order");

static const char *TAG = "svc_capture";

static svc_capture_config_t s_cfg;
static record_t *s_record;

esp_err_t svc_capture_init(const svc_capture_config_t *cfg)
{
    if (cfg == NULL) { return ESP_ERR_INVALID_ARG; }
    s_cfg = *cfg;
    s_record = heap_caps_malloc(sizeof(*s_record), MALLOC_CAP_SPIRAM);
    return s_record != NULL ? ESP_OK : ESP_ERR_NO_MEM;
}

static void beep(app_tone_t tone)
{
    if (s_cfg.speak == NULL) { return; }
    const app_speak_req_t request = {.tone = tone};
    if (xQueueSend(s_cfg.speak, &request, 0) != pdTRUE) {
        ESP_LOGW(TAG, "q_speak full, tone %d lost", (int)tone);
    }
}

static void raise_error(const char *code)
{
    if (s_cfg.events == NULL) { return; }
    app_event_t event = {.kind = APP_EVT_ERROR, .doa_deg = -1};
    strlcpy(event.code, code, sizeof(event.code));
    if (xQueueSend(s_cfg.events, &event, 0) != pdTRUE) { ESP_LOGW(TAG, "q_event_up full, %s lost", code); }
}

static capture_mode_t mode_of(app_vision_mode_t mode)
{
    static const capture_mode_t kModes[] = {
        [APP_VISION_PHOTO] = CAPTURE_MODE_PHOTO,     [APP_VISION_PREVIEW] = CAPTURE_MODE_PHOTO,
        [APP_VISION_JOURNAL] = CAPTURE_MODE_JOURNAL, [APP_VISION_SAMPLE] = CAPTURE_MODE_SAMPLE,
        [APP_VISION_STEP] = CAPTURE_MODE_JOURNAL,    [APP_VISION_SAY] = CAPTURE_MODE_JOURNAL,
        [APP_VISION_CLOSE] = CAPTURE_MODE_JOURNAL,
    };
    return kModes[mode];
}

static svc_note_t journal(uint32_t seq, svc_vision_shot_t *shot, bool *note_sent)
{
    // The note and the picture at once: the picture shows the scene of the command (KEHOACH 3.19).
    const esp_err_t asked = svc_note_start(seq, 0);
    if (asked != ESP_OK) { ESP_LOGW(TAG, "no note: %s", esp_err_to_name(asked)); }
    *shot = svc_vision_shoot(seq, &(svc_vision_order_t){0});
    svc_note_t note = {.seq = seq};
    const esp_err_t heard = asked == ESP_OK ? svc_note_wait(seq, &note) : asked;
    if (heard != ESP_OK && asked == ESP_OK) { ESP_LOGW(TAG, "note: %s", esp_err_to_name(heard)); }
    const esp_err_t sent = note.saved ? svc_note_send() : ESP_ERR_INVALID_STATE;
    // No session leaves the note on the card for svc_outbox: nothing to warn about.
    if (sent != ESP_OK && sent != ESP_ERR_INVALID_STATE) {
        ESP_LOGW(TAG, "note not sent: %s", esp_err_to_name(sent));
    }
    *note_sent = sent == ESP_OK;
    return note;
}

static svc_note_t sample(const svc_vision_capture_t *capture, bool *sent)
{
    // Two short beeps, as for a spoken command: the reader starts after them (KEHOACH 3.19).
    beep(APP_TONE_COMMAND);
    svc_note_t note = {.seq = capture->seq};
    esp_err_t err = svc_note_start(capture->seq, capture->seconds);
    if (err == ESP_OK) { err = svc_note_wait(capture->seq, &note); }
    if (err == ESP_OK && note.saved) { err = svc_note_send(); }
    if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) { ESP_LOGW(TAG, "sample: %s", esp_err_to_name(err)); }
    *sent = err == ESP_OK && note.saved;
    return note;
}

static void answer(const svc_vision_capture_t *capture, app_journal_kind_t kind, uint8_t reasons, bool kept)
{
    if (s_cfg.entry == NULL) { return; }
    const app_journal_evt_t told = {
        .kind = kind, .started_ms = capture->entry.started_ms, .reasons = reasons, .kept = kept};
    if (xQueueSend(s_cfg.entry, &told, 0) != pdTRUE) { ESP_LOGW(TAG, "q_journal full, %d lost", (int)kind); }
}

static void judged(void *ctx, uint8_t reasons)
{
    answer(ctx, APP_JOURNAL_JUDGED, reasons, true);
}

// The verdict is spoken while the picture goes to the card, and svc_outbox sends it after (KEHOACH 3.22).
static svc_vision_shot_t step(const svc_vision_capture_t *capture)
{
    const svc_vision_order_t order = {.rule = &capture->entry, .judged = judged, .ctx = (void *)capture};
    const svc_vision_shot_t shot = svc_vision_shoot(capture->seq, &order);
    if (shot.bytes == 0) { answer(capture, APP_JOURNAL_FAILED, 0, false); }
    return shot;
}

static svc_note_t say(const svc_vision_capture_t *capture)
{
    svc_note_t note = {.seq = capture->seq};
    const esp_err_t asked = svc_note_start_guided(capture->seq);
    const esp_err_t heard = asked == ESP_OK ? svc_note_wait(capture->seq, &note) : asked;
    if (heard != ESP_OK) { ESP_LOGW(TAG, "no note: %s", esp_err_to_name(heard)); }
    answer(capture, asked == ESP_OK ? APP_JOURNAL_NOTED : APP_JOURNAL_FAILED, 0, note.saved);
    return note;
}

static void tell_page(const svc_vision_capture_t *capture, bool saved, bool sent)
{
    if (s_cfg.done == NULL) { return; }
    app_sample_done_t done = {.saved = saved, .sent = sent};
    strlcpy(done.take_id, capture->sample_id, sizeof(done.take_id));
    if (xQueueSend(s_cfg.done, &done, 0) != pdTRUE) { ESP_LOGW(TAG, "q_web full, %s lost", done.take_id); }
}

// The capture that answers the last action ends the entry with it; a picture that fell short answers nothing.
static void fill_entry(const svc_vision_capture_t *capture, const svc_vision_shot_t *shot)
{
    const app_entry_t *at = &capture->entry;
    const bool short_of = shot->quality != NULL && !shot->quality->ok;
    const app_entry_end_t end = capture->mode == APP_VISION_CLOSE ? at->end
                                : at->last && !short_of           ? APP_ENTRY_DONE
                                                                  : APP_ENTRY_OPEN;
    s_record->entry = (entry_t){
        .version = at->version, .started_ms = at->started_ms, .step = at->step, .attempt = at->attempt};
    strlcpy(s_record->entry.activity_id, at->activity_id, sizeof(s_record->entry.activity_id));
    s_record->entry.has_end = end != APP_ENTRY_OPEN;
    if (s_record->entry.has_end) { s_record->entry.end = (entry_end_t)(end - 1); }
    s_record->has_entry = true;
}

static void fill_record(const svc_vision_capture_t *capture, int64_t started_us,
                        const svc_vision_shot_t *shot, const svc_note_t *note)
{
    const uint32_t started_ms = (uint32_t)(started_us / US_PER_MS);
    memset(s_record, 0, sizeof(*s_record));
    s_record->capture = (capture_t){
        .boot = s_cfg.boot,
        .capture_seq = capture->seq,
        .mode = mode_of(capture->mode),
        .uptime_ms = started_ms,
        .image_bytes = shot->bytes,
        .sent = shot->sent,
        .saved = shot->saved,
        .note_ms = note->ms,
        .note_bytes = note->bytes,
        .note_dropped = note->dropped,
        .note_saved = note->saved,
    };
    s_record->capture.has_utc_ms =
        sys_time_utc_ms((int64_t)started_ms * US_PER_MS, &s_record->capture.utc_ms);
    if (capture->mode == APP_VISION_SAMPLE) {
        strlcpy(s_record->capture.sample_id, capture->sample_id, sizeof(s_record->capture.sample_id));
        s_record->capture.has_sample_id = true;
    }
    if (shot->found != NULL) {
        s_record->detections = *shot->found;
        s_record->has_detections = true;
    }
    if (shot->quality != NULL) {
        s_record->quality = *shot->quality;
        s_record->has_quality = true;
    }
    if (capture->entry.activity_id[0] != '\0') { fill_entry(capture, shot); }
    s_record->has_sensors = s_cfg.sensors != NULL && s_cfg.sensors(started_us, &s_record->sensors);
}

void svc_capture_keep(const svc_vision_capture_t *capture)
{
    const int64_t started_us = esp_timer_get_time();
    const bool closes = capture->mode == APP_VISION_CLOSE;
    if (s_cfg.shutter != NULL && !closes) { s_cfg.shutter(s_cfg.boot, capture->seq, started_us); }
    svc_vision_shot_t shot = {0};
    svc_note_t note = {.seq = capture->seq};
    bool note_sent = false;
    if (capture->mode == APP_VISION_SAMPLE) {
        note = sample(capture, &note_sent);
        beep(note.saved ? APP_TONE_DONE : APP_TONE_FAIL);
        if (!note.saved) {
            raise_error(APP_CODE_SAMPLE_FAIL);
            tell_page(capture, false, false);
        }
    } else if (capture->mode == APP_VISION_JOURNAL) {
        note = journal(capture->seq, &shot, &note_sent);
        const bool falls_short = shot.quality != NULL && !shot.quality->ok;
        beep(note.saved && (shot.saved || shot.sent) ? (falls_short ? APP_TONE_RETAKE : APP_TONE_DONE)
                                                     : APP_TONE_FAIL);
    } else if (capture->mode == APP_VISION_STEP) {
        shot = step(capture);
    } else if (capture->mode == APP_VISION_SAY) {
        note = say(capture);
    } else if (!closes) {
        shot = svc_vision_shoot(capture->seq, &(svc_vision_order_t){.sounds = true});
    }
    // Nothing came of it: no picture, boxes or note to keep or send later.
    const bool empty = shot.bytes == 0 && note.bytes == 0 && shot.found == NULL;
    if ((empty && !closes) || s_record == NULL) { return; }
    fill_record(capture, started_us, &shot, &note);
    const svc_outbox_kept_t kept = svc_outbox_keep(s_record);
    const bool in_part = (shot.saved && !shot.sent) || (note.saved && !note_sent) || !kept.sent;
    if (in_part && kept.saved) { svc_outbox_hurry(); }
    if (capture->mode == APP_VISION_SAMPLE) { tell_page(capture, kept.saved, note_sent && kept.sent); }
    ESP_LOGI(TAG, "B%" PRIu32 "/%06" PRIu32 ": picture %s%s, note %" PRIu32 " B, record %s%s", s_cfg.boot,
             capture->seq, shot.sent ? "sent" : "not sent", shot.saved ? ", kept" : "", note.bytes,
             kept.sent ? "sent" : "not sent", kept.saved ? ", kept" : "");
}
