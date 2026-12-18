#include "svc_vision.h"

#include <inttypes.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "ai_engine.h"
#include "app_err.h"
#include "app_events.h"
#include "bsp_board.h"
#include "drv_camera.h"
#include "drv_sd.h"
#include "esp_heap_caps.h"
#include "esp_jpeg_dec.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "gen_payload.h"
#include "gen_vision.h"
#include "net_mqtt.h"
#include "svc_vision/quality.h"

#define PATH_BYTES 32
#define RGB_BYTES_PER_PIXEL 3
#define DECODED_WIDTH GEN_VISION_DECODE_WIDTH
#define DECODED_HEIGHT GEN_VISION_DECODE_HEIGHT
#define UPRIGHT_WIDTH DECODED_HEIGHT
#define UPRIGHT_HEIGHT DECODED_WIDTH
#define RGB_BYTES (DECODED_WIDTH * DECODED_HEIGHT * RGB_BYTES_PER_PIXEL)
#define RGB_ALIGN_BYTES 16 // jpeg_dec_process's output
#define SCALE_STEP_PIXELS 8
#define US_PER_MS 1000
#define PIECE_BYTES (16 * 1024) // m_sd is let go between two, for the line being spoken

_Static_assert(DECODED_WIDTH % SCALE_STEP_PIXELS == 0 && DECODED_HEIGHT % SCALE_STEP_PIXELS == 0,
               "esp_new_jpeg scales to multiples of 8");
_Static_assert(GEN_VISION_TURN_DEG == 90, "decode_picture and kExifTurn say a quarter turn clockwise");
_Static_assert(SVC_VISION_QUALITY_DARK == 1u << QUALITY_REASONS_DARK &&
                   SVC_VISION_QUALITY_BRIGHT == 1u << QUALITY_REASONS_BRIGHT &&
                   SVC_VISION_QUALITY_BLURRY == 1u << QUALITY_REASONS_BLURRY &&
                   SVC_VISION_QUALITY_NOTHING == 1u << QUALITY_REASONS_NOTHING &&
                   SVC_VISION_QUALITY_SMALL == 1u << QUALITY_REASONS_SMALL &&
                   SVC_VISION_QUALITY_CUT == 1u << QUALITY_REASONS_CUT,
               "a reason's bit is its place in quality.schema.json");

static const svc_vision_quality_limits_t kQualityLimits = {
    .dark_mean_max = GEN_VISION_QUALITY_DARK_MEAN_MAX,
    .bright_level = GEN_VISION_QUALITY_BRIGHT_LEVEL,
    .bright_share_max_permille = GEN_VISION_QUALITY_BRIGHT_SHARE_MAX_PERMILLE,
    .sharp_min = GEN_VISION_QUALITY_SHARP_MIN,
    .small_area_min_permille = GEN_VISION_QUALITY_SMALL_AREA_MIN_PERMILLE,
    .edge_px = GEN_VISION_QUALITY_EDGE_PX,
    .cut_area_max_permille = GEN_VISION_QUALITY_CUT_AREA_MAX_PERMILLE,
};

// APP1 with one EXIF tag, Orientation 6: viewers stand the file up, no recompression (KEHOACH 3.19).
static const uint8_t kExifTurn[] = {0xFF, 0xE1, 0x00, 0x22, 'E', 'x', 'i', 'f', 0,    0,    'I', 'I',
                                    0x2A, 0,    8,    0,    0,   0,   1,   0,   0x12, 0x01, 3,   0,
                                    1,    0,    0,    0,    6,   0,   0,   0,   0,    0,    0,   0};

static const char *TAG = "svc_vision";

static svc_vision_config_t s_cfg;
static uint8_t *s_rgb;
static ai_engine_box_t *s_boxes;
static detections_t *s_found;
static uint8_t *s_luma;
static svc_vision_quality_box_t *s_corners;
static quality_t s_quality;
static uint8_t s_reasons; // s_quality's, as bits
static bool s_ready;
static bool s_warm;          // awake and settled for an entry's next picture
static uint32_t s_decode_ms; // the last picture's, for its log line
static uint32_t s_boxes_ms;
static uint32_t s_seq;
static uint32_t s_events_lost;
static uint32_t s_preview_seq;
static bool s_previewing;
static int64_t s_preview_until_us;

esp_err_t svc_vision_init(const svc_vision_config_t *cfg)
{
    if (cfg == NULL || cfg->requests == NULL || cfg->events == NULL) { return ESP_ERR_INVALID_ARG; }
    if (s_cfg.requests != NULL) { return ESP_ERR_INVALID_STATE; }
    // First: nhin_task runs whatever comes of the buffers, and answers requests without them (KEHOACH 3.19).
    s_cfg = *cfg;
    s_rgb = heap_caps_aligned_alloc(RGB_ALIGN_BYTES, RGB_BYTES, MALLOC_CAP_SPIRAM);
    s_boxes = heap_caps_malloc(GEN_VISION_BOXES_MAX * sizeof(*s_boxes), MALLOC_CAP_SPIRAM);
    s_found = heap_caps_malloc(sizeof(*s_found), MALLOC_CAP_SPIRAM);
    // Without these the pictures go on unscored (KEHOACH 3.19).
    s_luma = heap_caps_malloc(svc_vision_quality_workspace_bytes(UPRIGHT_WIDTH), MALLOC_CAP_SPIRAM);
    s_corners = heap_caps_malloc(GEN_VISION_BOXES_MAX * sizeof(*s_corners), MALLOC_CAP_SPIRAM);
    s_ready = s_rgb != NULL && s_boxes != NULL && s_found != NULL;
    return s_ready ? ESP_OK : ESP_ERR_NO_MEM;
}

static void raise_event(app_event_t *event)
{
    if (xQueueSend(s_cfg.events, event, 0) != pdTRUE) {
        s_events_lost++;
        ESP_LOGW(TAG, "q_event_up full, event lost");
    }
}

static void raise_error(const char *code)
{
    app_event_t event = {.kind = APP_EVT_ERROR, .doa_deg = -1};
    strlcpy(event.code, code, sizeof(event.code));
    raise_event(&event);
}

static esp_err_t write_pieces(const char *path, const drv_camera_frame_t *frame, size_t piece_bytes)
{
    esp_err_t err = ESP_OK;
    for (size_t done = 0; err == ESP_OK && done < frame->bytes; done += piece_bytes) {
        const size_t left = frame->bytes - done;
        const size_t bytes = left < piece_bytes ? left : piece_bytes;
        err = done == 0 ? drv_sd_write(path, frame->jpeg, bytes)
                        : drv_sd_append(path, frame->jpeg + done, bytes);
    }
    if (err != ESP_OK) { (void)drv_sd_remove(path); }
    return err;
}

static bool keep_on_card(const drv_camera_frame_t *frame, uint32_t seq, size_t piece_bytes)
{
    char stem[PATH_BYTES], path[PATH_BYTES];
    snprintf(stem, sizeof(stem), "IMG/B%" PRIu32 "/%06" PRIu32, s_cfg.boot, seq);
    esp_err_t err = drv_sd_name(stem, "JPG", path, sizeof(path));
    if (err == ESP_OK) { err = write_pieces(path, frame, piece_bytes); }
    if (err != ESP_OK) { ESP_LOGW(TAG, "%s not kept: %s", stem, esp_err_to_name(err)); }
    return err == ESP_OK;
}

static esp_err_t fill_from_frame(const void *ctx, size_t offset, uint8_t *data, size_t bytes)
{
    const drv_camera_frame_t *frame = ctx;
    memcpy(data, frame->jpeg + offset, bytes);
    return ESP_OK;
}

static esp_err_t send_frame(const drv_camera_frame_t *frame, uint32_t seq, uint16_t flags)
{
    const net_mqtt_chunks_t chunks = {
        .topic = GEN_TOPIC_IMAGE,
        .flags = flags,
        .boot = s_cfg.boot,
        .seq = seq,
        .total_bytes = frame->bytes,
        .fill = fill_from_frame,
        .ctx = frame,
    };
    return net_mqtt_publish_chunks(&chunks);
}

static esp_err_t decode_picture(const drv_camera_frame_t *frame)
{
    jpeg_dec_config_t cfg = DEFAULT_JPEG_DEC_CONFIG();
    cfg.output_type = JPEG_PIXEL_FORMAT_RGB888;
    cfg.scale.width = DECODED_WIDTH;
    cfg.scale.height = DECODED_HEIGHT;
    cfg.rotate = JPEG_ROTATE_90D;
    jpeg_dec_handle_t decoder = NULL;
    if (jpeg_dec_open(&cfg, &decoder) != JPEG_ERR_OK) { return ESP_ERR_NO_MEM; }
    jpeg_dec_io_t io = {.inbuf = (uint8_t *)frame->jpeg, .inbuf_len = (int)frame->bytes, .outbuf = s_rgb};
    jpeg_dec_header_info_t header;
    jpeg_error_t err = jpeg_dec_parse_header(decoder, &io, &header);
    if (err == JPEG_ERR_OK) { err = jpeg_dec_process(decoder, &io); }
    jpeg_dec_close(decoder);
    return err == JPEG_ERR_OK ? ESP_OK : ESP_FAIL;
}

static uint16_t pixel(int16_t value)
{
    return value < 0 ? 0 : (uint16_t)value;
}

static esp_err_t report_boxes(uint32_t seq, size_t found, uint32_t detect_ms)
{
    memset(s_found, 0, sizeof(*s_found));
    s_found->boot = s_cfg.boot;
    s_found->capture_seq = seq;
    s_found->width = UPRIGHT_WIDTH;
    s_found->height = UPRIGHT_HEIGHT;
    s_found->detect_ms = detect_ms;
    s_found->boxes_count = (uint8_t)found;
    for (size_t i = 0; i < found; ++i) {
        const ai_engine_box_t *box = &s_boxes[i];
        const char *name = ai_engine_detect_name(box->cls);
        strlcpy(s_found->boxes[i].name, name != NULL ? name : "unknown", sizeof(s_found->boxes[i].name));
        s_found->boxes[i].score_permille = box->score_permille;
        s_found->boxes[i].x1 = pixel(box->x1);
        s_found->boxes[i].y1 = pixel(box->y1);
        s_found->boxes[i].x2 = pixel(box->x2);
        s_found->boxes[i].y2 = pixel(box->y2);
    }
    return net_mqtt_publish_detections(s_found);
}

static esp_err_t detect_and_send(uint32_t seq, bool *reported)
{
    size_t found = 0;
    const int64_t started_us = esp_timer_get_time();
    esp_err_t err =
        ai_engine_detect_run(s_rgb, UPRIGHT_WIDTH, UPRIGHT_HEIGHT, s_boxes, GEN_VISION_BOXES_MAX, &found);
    const uint32_t detect_ms = (uint32_t)((esp_timer_get_time() - started_us) / US_PER_MS);
    if (err == ESP_OK) {
        // Not detect's failure: a QoS 1 copy stays in the outbox, and the card keeps the record
        // (KEHOACH 3.19).
        const int64_t boxes_us = esp_timer_get_time();
        const esp_err_t sent = report_boxes(seq, found, detect_ms);
        s_boxes_ms = (uint32_t)((esp_timer_get_time() - boxes_us) / US_PER_MS);
        if (sent != ESP_OK && sent != ESP_ERR_INVALID_STATE) {
            ESP_LOGW(TAG, "boxes not sent: %s", esp_err_to_name(sent));
        }
        *reported = sent == ESP_OK;
    }
    return err;
}

static void beep(app_tone_t tone)
{
    if (s_cfg.speak == NULL) { return; }
    const app_speak_req_t request = {.tone = tone};
    if (xQueueSend(s_cfg.speak, &request, 0) != pdTRUE) {
        ESP_LOGW(TAG, "q_speak full, tone %d lost", (int)tone);
    }
}

static bool detect_picture(const drv_camera_frame_t *frame, uint32_t seq, bool *reported, bool *decoded)
{
    *reported = false;
    s_boxes_ms = 0;
    const int64_t started_us = esp_timer_get_time();
    esp_err_t err = decode_picture(frame);
    s_decode_ms = (uint32_t)((esp_timer_get_time() - started_us) / US_PER_MS);
    *decoded = err == ESP_OK;
    if (err == ESP_OK) { err = detect_and_send(seq, reported); }
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "detect: %s", esp_err_to_name(err));
        raise_error(APP_CODE_DETECT_FAIL);
    }
    return err == ESP_OK;
}

static bool asked_for(const app_entry_t *rule, uint16_t cls)
{
    for (uint8_t k = 0; k < rule->n_classes; ++k) {
        if (rule->classes[k] == cls) { return true; }
    }
    return false;
}

// Under a rule only the boxes of what it asks for count; asking for nothing is judged as detect not run.
static const quality_t *score_picture(bool detected, const app_entry_t *rule)
{
    s_reasons = 0;
    if (s_corners == NULL) { return NULL; }
    if (rule != NULL && rule->n_classes == 0) { detected = false; }
    size_t found = 0;
    for (size_t i = 0; detected && i < s_found->boxes_count; ++i) {
        if (rule != NULL && !asked_for(rule, s_boxes[i].cls)) { continue; }
        s_corners[found++] = (svc_vision_quality_box_t){
            .x1 = s_found->boxes[i].x1,
            .y1 = s_found->boxes[i].y1,
            .x2 = s_found->boxes[i].x2,
            .y2 = s_found->boxes[i].y2,
        };
    }
    svc_vision_quality_t got;
    const int64_t started_us = esp_timer_get_time();
    if (!svc_vision_quality_check(s_rgb, UPRIGHT_WIDTH, UPRIGHT_HEIGHT, s_corners, found, detected,
                                  &kQualityLimits, s_luma, svc_vision_quality_workspace_bytes(UPRIGHT_WIDTH),
                                  &got)) {
        return NULL;
    }
    const int64_t check_ms = (esp_timer_get_time() - started_us) / US_PER_MS;
    s_reasons = (uint8_t)(rule != NULL ? got.reasons & rule->checks : got.reasons);
    s_quality = (quality_t){
        .ok = s_reasons == 0,
        .brightness = got.brightness,
        .bright_permille = got.bright_permille,
        .sharpness = got.sharpness,
        .main_permille = got.main_permille < 0 ? 0 : (uint16_t)got.main_permille,
        .has_main_permille = got.main_permille >= 0,
        .check_ms = check_ms > UINT16_MAX ? UINT16_MAX : (uint16_t)check_ms,
        .has_check_ms = true,
    };
    for (int k = 0; k < QUALITY_REASONS_COUNT; ++k) {
        if (s_reasons & (1u << k)) { s_quality.reasons[s_quality.reasons_count++] = (quality_reasons_t)k; }
    }
    return &s_quality;
}

static app_tone_t done_tone(const svc_vision_shot_t *shot)
{
    return shot->quality != NULL && !shot->quality->ok ? APP_TONE_RETAKE : APP_TONE_DONE;
}

static esp_err_t take_picture(drv_camera_frame_t *frame)
{
    bsp_board_camera_light(true);
    esp_err_t err = ESP_OK;
    if (s_warm) {
        drv_camera_drop();
    } else {
        err = drv_camera_wake();
    }
    s_warm = false;
    if (err == ESP_OK) {
        // A soft picture beats none: a failed focus still shoots.
        const esp_err_t focused = drv_camera_focus();
        if (focused != ESP_OK && focused != ESP_ERR_NOT_SUPPORTED) {
            ESP_LOGW(TAG, "focus: %s", esp_err_to_name(focused));
        }
        err = drv_camera_grab(frame);
    }
    bsp_board_camera_light(false);
    return err;
}

static esp_err_t shoot(drv_camera_frame_t *frame)
{
    const esp_err_t err = s_ready ? take_picture(frame) : ESP_ERR_INVALID_STATE;
    // The sensor stops first: from here on the listener gets PSRAM's bandwidth back.
    const esp_err_t rested = drv_camera_rest();
    if (rested != ESP_OK) { ESP_LOGW(TAG, "rest: %s", esp_err_to_name(rested)); }
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "no picture: %s", esp_err_to_name(err));
        raise_error(APP_CODE_CAMERA_FAIL);
        return err;
    }
    const esp_err_t tagged = drv_camera_insert(frame, kExifTurn, sizeof(kExifTurn));
    if (tagged != ESP_OK) { ESP_LOGW(TAG, "orientation not tagged: %s", esp_err_to_name(tagged)); }
    return ESP_OK;
}

svc_vision_shot_t svc_vision_shoot(uint32_t seq, const svc_vision_order_t *order)
{
    const int64_t started_us = esp_timer_get_time();
    const bool sounds = order->sounds;
    drv_camera_frame_t frame = {0};
    svc_vision_shot_t shot = {0};
    if (shoot(&frame) != ESP_OK) {
        if (sounds) { beep(APP_TONE_FAIL); }
        return shot;
    }
    const int64_t shot_us = esp_timer_get_time();
    bool reported = false;
    bool decoded = false;
    const UBaseType_t own_priority = uxTaskPriorityGet(NULL);
    // Above nhan_task from decode to verdict: q_clean holds the hops, and the user waits (KEHOACH 3.18).
    vTaskPrioritySet(NULL, s_cfg.detect_priority);
    const bool answered = detect_picture(&frame, seq, &reported, &decoded);
    shot.found = answered && s_found->capture_seq == seq ? s_found : NULL;
    shot.quality = decoded ? score_picture(shot.found != NULL, order->rule) : NULL;
    if (order->judged != NULL) { order->judged(order->ctx, shot.quality != NULL ? s_reasons : 0); }
    // Boxes unsent but found: the tone waits to learn whether the picture reaches a place (KEHOACH 3.19).
    bool toned = sounds && (reported || !answered);
    if (toned) { beep(answered ? done_tone(&shot) : APP_TONE_FAIL); }
    const int64_t detected_us = esp_timer_get_time();
    // Back under nhan_task only now: its catch-up on held hops would hold the tone ~3 s (board_c.md 10.2).
    vTaskPrioritySet(NULL, own_priority);
    shot.saved = order->rule != NULL && drv_sd_ready() && keep_on_card(&frame, seq, PIECE_BYTES);
    const bool later = shot.saved;
    const int64_t pieces_us = esp_timer_get_time();
    const esp_err_t sent =
        later ? ESP_ERR_INVALID_STATE : send_frame(&frame, seq, GEN_VISION_CHUNK_FLAG_FULL);
    if (sent != ESP_OK && sent != ESP_ERR_INVALID_STATE) {
        ESP_LOGW(TAG, "picture not sent: %s", esp_err_to_name(sent));
    }
    if (sounds && !toned && sent == ESP_OK) {
        beep(done_tone(&shot));
        toned = true;
    }
    const int64_t sent_us = esp_timer_get_time();
    shot.bytes = (uint32_t)frame.bytes;
    shot.sent = sent == ESP_OK;
    if (!later) { shot.saved = keep_on_card(&frame, seq, frame.bytes); }
    if (sounds && !toned) { beep(shot.saved ? done_tone(&shot) : APP_TONE_FAIL); }
    app_event_t event = {
        .kind = APP_EVT_CAPTURE,
        .doa_deg = -1,
        .boot = s_cfg.boot,
        .capture_seq = seq,
        .image_bytes = shot.bytes,
        .saved = shot.saved,
    };
    raise_event(&event);
    drv_camera_release(&frame);
    ESP_LOGI(TAG,
             "B%" PRIu32 "/%06" PRIu32
             ": %u bytes at quality %u, luma %d, sharpness %ld, short of %u, shot %lld ms, decode %" PRIu32
             " ms, boxes %" PRIu32 " ms, judged %lld ms, sent %lld ms, card %lld ms",
             s_cfg.boot, seq, (unsigned)shot.bytes, (unsigned)frame.quality,
             shot.quality != NULL ? shot.quality->brightness : -1,
             shot.quality != NULL ? (long)shot.quality->sharpness : -1L,
             shot.quality != NULL ? (unsigned)shot.quality->reasons_count : 0u,
             (shot_us - started_us) / US_PER_MS, s_decode_ms, s_boxes_ms, (detected_us - shot_us) / US_PER_MS,
             (sent_us - pieces_us) / US_PER_MS,
             (pieces_us - detected_us + esp_timer_get_time() - sent_us) / US_PER_MS);
    return shot;
}

// Settled while an entry asks for a picture, its shot takes the next frame without settling (KEHOACH 3.22).
static void keep_warm(bool warm)
{
    if (!s_ready || s_previewing || warm == s_warm) { return; }
    const esp_err_t err = warm ? drv_camera_wake() : ESP_OK;
    s_warm = warm && err == ESP_OK;
    if (s_warm) { return; }
    if (err != ESP_OK) { ESP_LOGW(TAG, "warm: %s", esp_err_to_name(err)); }
    const esp_err_t rested = drv_camera_rest();
    if (rested != ESP_OK) { ESP_LOGW(TAG, "rest: %s", esp_err_to_name(rested)); }
}

static void end_preview(void)
{
    s_previewing = false;
    const esp_err_t rested = drv_camera_rest();
    if (rested != ESP_OK) { ESP_LOGW(TAG, "rest: %s", esp_err_to_name(rested)); }
    bsp_board_camera_light(false);
}

static void hold_preview(void)
{
    if (!s_previewing) {
        s_warm = false;
        bsp_board_camera_light(true);
        const esp_err_t woken = drv_camera_wake();
        if (woken != ESP_OK) {
            // No frames will come: a preview would spin this task with the light on.
            ESP_LOGW(TAG, "preview: %s", esp_err_to_name(woken));
            end_preview();
            return;
        }
        s_previewing = true;
    }
    s_preview_until_us = esp_timer_get_time() + (int64_t)GEN_VISION_PREVIEW_HOLD_MS * US_PER_MS;
}

static void send_preview_frame(void)
{
    drv_camera_frame_t frame = {0};
    if (drv_camera_grab(&frame) != ESP_OK) { return; }
    const esp_err_t sent = send_frame(&frame, ++s_preview_seq, GEN_VISION_CHUNK_FLAG_PREVIEW);
    if (sent != ESP_OK) { ESP_LOGD(TAG, "preview frame lost: %s", esp_err_to_name(sent)); }
    drv_camera_release(&frame);
}

static bool takes_picture(app_vision_mode_t mode)
{
    return mode != APP_VISION_SAMPLE && mode != APP_VISION_SAY && mode != APP_VISION_CLOSE &&
           mode != APP_VISION_WARM && mode != APP_VISION_COOL;
}

static void refuse(const app_vision_req_t *request)
{
    if (request->mode == APP_VISION_PREVIEW) { return; }
    raise_error(APP_CODE_CAMERA_FAIL);
    beep(APP_TONE_FAIL);
}

bool svc_vision_step(uint32_t wait_ms, svc_vision_capture_t *capture)
{
    app_vision_req_t request;
    const TickType_t wait = s_previewing ? 0 : pdMS_TO_TICKS(wait_ms);
    // Peeked, not taken: the full queue is what refuses a second command during this picture (KEHOACH 5.3).
    if (xQueuePeek(s_cfg.requests, &request, wait) == pdTRUE) {
        if (request.mode == APP_VISION_WARM || request.mode == APP_VISION_COOL) {
            keep_warm(request.mode == APP_VISION_WARM);
        } else if (!s_ready && request.mode != APP_VISION_STEP && takes_picture(request.mode)) {
            refuse(&request);
        } else if (request.mode == APP_VISION_PREVIEW) {
            hold_preview();
        } else {
            if (s_previewing) { end_preview(); }
            *capture = (svc_vision_capture_t){
                .mode = request.mode, .seq = ++s_seq, .seconds = request.seconds, .entry = request.entry};
            strlcpy(capture->sample_id, request.sample_id, sizeof(capture->sample_id));
            return true;
        }
        xQueueReset(s_cfg.requests);
    }
    if (s_previewing && esp_timer_get_time() > s_preview_until_us) { end_preview(); }
    if (s_previewing) { send_preview_frame(); }
    return false;
}

bool svc_vision_previewing(void)
{
    return s_previewing;
}

void svc_vision_done(void)
{
    xQueueReset(s_cfg.requests);
}

uint32_t svc_vision_events_lost(void)
{
    return s_events_lost;
}
