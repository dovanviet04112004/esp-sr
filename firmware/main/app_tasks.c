#include "app_tasks.h"

#include <inttypes.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#include "ai_engine.h"
#include "app_boot.h"
#include "app_err.h"
#include "app_events.h"
#include "app_health.h"
#include "app_ota.h"
#include "app_wiring.h"
#include "drv_audio.h"
#include "dsp_afe.h"
#include "esp_app_desc.h"
#include "esp_attr.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "gen_grid.h"
#include "gen_payload.h"
#include "gen_topics.h"
#include "gen_vision.h"
#include "net_mqtt.h"
#include "net_wifi.h"
#include "sdkconfig.h"
#include "svc_front.h"
#include "svc_capture.h"
#include "svc_listen.h"
#include "svc_note.h"
#include "svc_outbox.h"
#include "svc_report.h"
#include "svc_sensors.h"
#include "svc_speak.h"
#include "svc_vision.h"
#if CONFIG_APP_WEB_ENABLE
#include "svc_web.h"
#endif
#include "sys_storage.h"
#include "sys_time.h"

#define CORE_FRAME 1    // hard 16 ms deadline; phu_task only below it (KEHOACH 5.1)
#define CORE_BUFFERED 0 // Wi-Fi, lwIP and every task a queue shields

#define THU_STACK_BYTES 2048
#define SACH_STACK_BYTES 6144
#define NHAN_STACK_BYTES 8192
#define XAC_STACK_BYTES 8192
#define DIEU_STACK_BYTES 4096
#define NOI_STACK_BYTES 8192
#define GUI_STACK_BYTES 4096
#define NET_STACK_BYTES 4096
#define LUONG_STACK_BYTES 4096
#define PHU_STACK_BYTES 4096
#define NHIN_STACK_BYTES 16384
#define DO_STACK_BYTES 4096
#define GHI_STACK_BYTES 4096
#define TRANG_STACK_BYTES 4096

#define THU_PRIORITY 17
#define SACH_PRIORITY 16
#define NHAN_PRIORITY 10
#define NHAN_WORK_PRIORITY 2 // window work, with the console (KEHOACH 5.2)
#define XAC_PRIORITY 3       // a heard command waits on it (KEHOACH 5.2)
#define DIEU_PRIORITY 8
#define NOI_PRIORITY 5
#define GUI_PRIORITY 4
#define NET_PRIORITY 3
#define LUONG_PRIORITY 3
#define NHIN_PRIORITY 1 // under every speech task: a picture waits (KEHOACH 3.18)
#define DO_PRIORITY 2
#define GHI_PRIORITY 2 // over nhin_task, shooting meanwhile (KEHOACH 5.2)
#define TRANG_PRIORITY 2
#define PHU_PRIORITY 1 // core 1's idle time, under thu and sach (KEHOACH 5.1)
_Static_assert(APP_DETECT_PRIORITY > NHAN_PRIORITY, "detect runs above the listener (KEHOACH 3.18)");

#define DMA_WAIT_MS (2 * GEN_GRID_HOP_US / 1000)
#define FRAME_WAIT_MS 100
#define CLEAN_WAIT_MS 100
#define VERIFY_WAIT_MS 100
#define PHU_WAIT_MS 100
#define DIEU_WAIT_MS 100
#define GUI_PERIOD_MS 100
#define CRED_POLL_MS 2000
#define NET_SERVE_MS 200 // the page's Wi-Fi asks wait at most this (KEHOACH 5.2)
#define VOLUME_FULL_PERCENT 100
#define AP_PREFIX "esp-sr-" // own Wi-Fi name, then the id's last 4 (KEHOACH 7.2)
#define AP_SUFFIX_CHARS 4
#define US_PER_MS 1000
#define HEARTBEAT_TICKS (GEN_TOPIC_HEARTBEAT_INTERVAL_S * 1000 / GUI_PERIOD_MS)
#define US_PER_S 1000000
#define US_PER_MS 1000

typedef struct {
    TaskFunction_t entry;
    const char *name;
    StackType_t *stack;
    uint32_t stack_bytes;
    UBaseType_t priority;
    BaseType_t core;
} task_spec_t;

// The roster's copies, about 1.1 KB each: in PSRAM from app_tasks_start, each field one task's alone.
typedef struct {
    app_speaker_state_t written;      // xac_task
    net_mqtt_speakers_t set_in;       // xac_task
    app_speaker_request_t request_in; // xac_task
    app_speaker_request_t enrol;      // dieu_task
    app_speaker_state_t published;    // gui_task
    speaker_roster_t payload;         // gui_task
} roster_copies_t;

static const char *TAG = "app_tasks";

static int16_t s_drain[APP_FRAME_MAX_SAMPLES];
static roster_copies_t *s_copies;
#if CONFIG_APP_CAMERA_ENABLE
static app_note_hop_t *s_note_hop; // nhan_task's, PSRAM
#endif

static void count_in_stats(const app_wiring_t *w, uint32_t *field)
{
    taskENTER_CRITICAL(w->afe_stats_lock);
    (*field)++;
    taskEXIT_CRITICAL(w->afe_stats_lock);
}

static void return_slot(const app_wiring_t *w, uint8_t slot)
{
    const BaseType_t sent = xQueueSend(w->free_slots, &slot, 0);
    // q_free is as deep as the pool, so a slot coming home always fits (KEHOACH 5.3).
    configASSERT(sent == pdTRUE);
    (void)sent;
}

static void thu_task(void *arg)
{
    const app_wiring_t *w = arg;
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    for (;;) {
        uint8_t slot = 0;
        bool have_slot = xQueueReceive(w->free_slots, &slot, 0) == pdTRUE;
        int16_t *dst = have_slot ? w->pool[slot].pcm : s_drain;
        uint32_t seq = 0;
        const esp_err_t err = drv_audio_read_frame(dst, &seq, DMA_WAIT_MS);
        if (err != ESP_OK) {
            if (have_slot) { return_slot(w, slot); }
        } else {
            if (!have_slot && xQueueReceive(w->free_slots, &slot, 0) == pdTRUE) {
                // A slot sach_task returns while the frame is on its way still takes it.
                memcpy(w->pool[slot].pcm, s_drain, sizeof(s_drain));
                have_slot = true;
            }
            if (!have_slot) {
                count_in_stats(w, &w->afe_stats->frames_dropped);
            } else {
                w->pool[slot].seq = seq;
                if (xQueueSend(w->frame, &slot, 0) != pdTRUE) {
                    return_slot(w, slot);
                    count_in_stats(w, &w->afe_stats->frames_dropped);
                }
            }
        }
        esp_task_wdt_reset();
    }
}

static void publish_clean(const app_wiring_t *w, const dsp_afe_frame_t *clean)
{
    // Zero timeout: a full q_clean drops the hop, never stalls core 1 (KEHOACH 5.3).
    const bool queued = xQueueSend(w->clean, clean, 0) == pdTRUE;
    taskENTER_CRITICAL(w->afe_stats_lock);
    w->afe_stats->hops++;
    w->afe_stats->clean_dropped += queued ? 0u : 1u;
    w->afe_stats->doa_deg = clean->doa_deg;
    w->afe_stats->doa_conf = clean->doa_conf;
    w->afe_stats->vad = clean->vad;
    w->afe_stats->level_dbfs = clean->level_dbfs;
    w->afe_stats->gain_db = clean->gain_db;
    w->afe_stats->flags = clean->flags;
    taskEXIT_CRITICAL(w->afe_stats_lock);
}

static void sach_task(void *arg)
{
    const app_wiring_t *w = arg;
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    for (;;) {
        uint8_t slot = 0;
        if (xQueueReceive(w->frame, &slot, pdMS_TO_TICKS(FRAME_WAIT_MS)) == pdTRUE) {
            dsp_afe_frame_t clean;
            const esp_err_t err = svc_front_step(w->pool[slot].pcm, w->pool[slot].seq, &clean);
#if CONFIG_NET_STREAM_ENABLE
            svc_report_stream_push(w->pool[slot].seq, w->pool[slot].pcm, err == ESP_OK ? clean.pcm : NULL);
#endif
            return_slot(w, slot);
            if (err == ESP_OK) { publish_clean(w, &clean); }
        }
        esp_task_wdt_reset();
    }
}

#if CONFIG_AI_ENGINE_CORES_TWO
static void phu_task(void *arg)
{
    (void)arg;
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    for (;;) {
        ai_engine_helper_serve(PHU_WAIT_MS);
        esp_task_wdt_reset();
    }
}
#endif

static void send_up(const app_wiring_t *w, const app_event_t *e)
{
    // Zero timeout: nhan_task never waits behind the network (KEHOACH 5.3).
    if (xQueueSend(w->event_up, e, 0) != pdTRUE) { count_in_stats(w, &w->afe_stats->events_dropped); }
}

static void raise_decision(const app_wiring_t *w, const svc_listen_decision_t *d)
{
    const app_event_t *e = &d->event;
    // The event leaves first: the log line can wait on a busy UART.
    send_up(w, e);
    const bool heard = e->kind == APP_EVT_COMMAND || e->kind == APP_EVT_WAKE || e->kind == APP_EVT_REJECT;
    if (heard && xQueueSend(w->dialog, e, 0) != pdTRUE) { count_in_stats(w, &w->afe_stats->events_dropped); }
    if (e->kind == APP_EVT_WAKE) {
        ESP_LOGI(TAG, "WAKE score %u at hop %" PRIu32 " of the utterance from %" PRIu32,
                 (unsigned)e->score_permille, e->seq, d->speech_seq);
        return;
    }
    ESP_LOGI(TAG,
             "%s %s score %u margin %u gap %u syllable %u, hops %" PRIu32 "..%" PRIu32 " speech %" PRIu32
             " fill %" PRIu32 "+%u, %" PRIu32 " ms work, %" PRIu32
             " ms after the close, speaker %d milli-z %d %s %u noise %u in %" PRIu32 " ms",
             e->kind == APP_EVT_COMMAND ? "COMMAND" : "REJECT",
             e->kind == APP_EVT_COMMAND ? e->command_id : e->code, (unsigned)e->score_permille,
             (unsigned)e->margin_permille, (unsigned)d->free_gap_permille, (unsigned)d->syllable_gap_permille,
             d->first_seq, e->seq, d->speech_seq, d->fill_first_seq, (unsigned)d->fill_hops,
             d->work_us / US_PER_MS, d->close_us / US_PER_MS, e->has_speaker ? d->speaker_milli_z : 0,
             e->has_speaker ? e->speaker_permille : 0, e->speaker_id[0] != '\0' ? e->speaker_id : "-",
             (unsigned)e->enrol_count, (unsigned)d->noise_bin, d->verify_us / US_PER_MS);
}

// A heard command waits for xac_task's speaker check; with no slot free, or its audio gone, it leaves
// rejected.
static void hand_over(const app_wiring_t *w, svc_listen_decision_t *d)
{
    if (d->event.kind != APP_EVT_COMMAND || !svc_listen_verifies()) {
        raise_decision(w, d);
        return;
    }
    uint8_t slot = 0;
    const bool held = xQueueReceive(w->verify_free, &slot, 0) == pdTRUE;
    if (held && svc_listen_hold(d, slot) == ESP_OK) {
        // q_verify is as deep as the slots, so a held slot always fits (KEHOACH 5.3).
        const BaseType_t sent = xQueueSend(w->verify, &slot, 0);
        configASSERT(sent == pdTRUE);
        (void)sent;
        return;
    }
    if (held) { xQueueSend(w->verify_free, &slot, 0); }
    svc_listen_busy_reject(d);
    raise_decision(w, d);
}

static void raise_error(const app_wiring_t *w, uint32_t seq, const char *code, const char *command_id)
{
    app_event_t e = {.kind = APP_EVT_ERROR, .seq = seq, .doa_deg = -1};
    strlcpy(e.code, code, sizeof(e.code));
    if (command_id != NULL) { strlcpy(e.command_id, command_id, sizeof(e.command_id)); }
    send_up(w, &e);
    ESP_LOGW(TAG, "ERROR %s %s at hop %" PRIu32, e.code, e.command_id, seq);
}

// Only while no window is open or waits: each utterance is decided by the set it met (KEHOACH 5.3).
static void take_commands(const app_wiring_t *w, uint32_t seq)
{
    const net_mqtt_commands_t *in = NULL;
    if (svc_listen_busy() || xQueueReceive(w->cmdset, &in, 0) != pdTRUE) { return; }
    if (in->parsed != ESP_OK) {
        raise_error(w, seq,
                    in->parsed == APP_ERR_COMMANDS_INVALID ? APP_CODE_COMMANDS_INVALID
                                                           : APP_CODE_COMMANDS_REFUSED,
                    NULL);
        return;
    }
    if (in->set.version == svc_listen_commands_version()) {
        ESP_LOGI(TAG, "commands v%" PRIu32 " already in use", in->set.version);
        return;
    }
    // Two pointers a command outgrow what nhan_task's stack spares; svc_listen copies what it keeps of them.
    const char **names = heap_caps_malloc(2 * AI_ENGINE_COMMANDS_MAX * sizeof(*names), MALLOC_CAP_SPIRAM);
    if (names == NULL) {
        raise_error(w, seq, APP_CODE_COMMANDS_REFUSED, NULL);
        return;
    }
    const svc_listen_commands_t commands = app_boot_commands(&in->set, names, names + AI_ENGINE_COMMANDS_MAX);
    uint16_t unreadable = 0;
    int64_t began_us = esp_timer_get_time();
    esp_err_t err = svc_listen_set_commands(&commands, &unreadable);
    if (err != ESP_OK) {
        const bool invalid = err == APP_ERR_COMMANDS_INVALID;
        raise_error(w, seq, invalid ? APP_CODE_COMMANDS_INVALID : APP_CODE_COMMANDS_REFUSED,
                    invalid ? commands.ids[unreadable] : NULL);
        heap_caps_free(names);
        return;
    }
    heap_caps_free(names);
    const uint32_t read_ms = (uint32_t)((esp_timer_get_time() - began_us) / US_PER_MS);
    began_us = esp_timer_get_time();
    err = sys_storage_write_file(STORAGE_PATH_COMMANDS, in->text, in->text_bytes);
    const uint32_t write_ms = (uint32_t)((esp_timer_get_time() - began_us) / US_PER_MS);
    ESP_LOGI(TAG, "commands v%" PRIu32 " in use: lang_vi %" PRIu32 " ms, %s %s in %" PRIu32 " ms",
             in->set.version, read_ms, STORAGE_PATH_COMMANDS, esp_err_to_name(err), write_ms);
    if (err != ESP_OK) { raise_error(w, seq, APP_CODE_COMMANDS_NOT_SAVED, NULL); }
}

static void note_clean_depth(const app_wiring_t *w, uint32_t hops)
{
    taskENTER_CRITICAL(w->afe_stats_lock);
    if (hops > w->afe_stats->q_clean_peak) { w->afe_stats->q_clean_peak = (uint16_t)hops; }
    taskEXIT_CRITICAL(w->afe_stats_lock);
}

// A note's hops go to nhin_task without waiting, whole or not at all (KEHOACH 3.19, 5.3).
static bool note_hop(const app_wiring_t *w, const dsp_afe_frame_t *frame, bool deaf)
{
#if CONFIG_APP_CAMERA_ENABLE
    if (w->note == NULL || (xEventGroupGetBits(w->system) & APP_BIT_NOTE_ON) == 0) { return false; }
    s_note_hop->seq = frame->seq;
    s_note_hop->flags = (uint8_t)((frame->vad != 0 ? APP_NOTE_VAD : 0) | (deaf ? APP_NOTE_DEAF : 0));
    memcpy(s_note_hop->pcm, frame->pcm, sizeof(s_note_hop->pcm));
    if (xStreamBufferSpacesAvailable(w->note) >= sizeof(*s_note_hop)) {
        (void)xStreamBufferSend(w->note, s_note_hop, sizeof(*s_note_hop), 0);
    }
    return true;
#else
    (void)w;
    (void)frame;
    (void)deaf;
    return false;
#endif
}

static void nhan_task(void *arg)
{
    const app_wiring_t *w = arg;
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    uint32_t seq = 0;
    for (;;) {
        dsp_afe_frame_t frame;
        take_commands(w, seq);
        // With window work left a frame is awaited a tick only: IDLE0's turn between bursts (KEHOACH 5.4).
        const TickType_t wait = svc_listen_pending() ? 1 : pdMS_TO_TICKS(CLEAN_WAIT_MS);
        svc_listen_decision_t decision;
        if (xQueueReceive(w->clean, &frame, wait) == pdTRUE) {
            seq = frame.seq;
            const uint32_t queued_hops = uxQueueMessagesWaiting(w->clean);
            note_clean_depth(w, queued_hops + 1);
            const bool gap = (frame.flags & DSP_AFE_FLAG_GAP) != 0;
            const bool deaf = (frame.flags & SVC_FRONT_FLAG_DEAF) != 0;
            // A voice note never reaches the listener, which hears a seq gap: no wake, no command
            // (KEHOACH 3.19).
            if (!note_hop(w, &frame, deaf)) {
                if (svc_listen_feed(frame.pcm, frame.seq, frame.vad != 0, gap, deaf) == ESP_ERR_NO_MEM) {
                    ESP_LOGW(TAG, "window queue full: the utterance opened at hop %" PRIu32 " gets no window",
                             frame.seq);
                }
                // A WAKE leaves now: its beep does not wait out the hops a detect run left (KEHOACH 5.4).
                if (svc_listen_woke(queued_hops) && svc_listen_work(&decision)) { hand_over(w, &decision); }
            }
        } else {
            // Back to back while no frame waits, but under core 0's other app tasks (KEHOACH 5.2, 5.4).
            vTaskPrioritySet(NULL, NHAN_WORK_PRIORITY);
            do {
                if (svc_listen_work(&decision)) { hand_over(w, &decision); }
                esp_task_wdt_reset();
            } while (svc_listen_pending() && uxQueueMessagesWaiting(w->clean) == 0);
            vTaskPrioritySet(NULL, NHAN_PRIORITY);
        }
        esp_task_wdt_reset();
    }
}

// Only after a change: gui_task publishes each state it finds new (KEHOACH 5.3).
static void write_roster(const app_wiring_t *w)
{
    static uint32_t written;
    static bool any;
    app_speaker_state_t *state = &s_copies->written;
    if (svc_listen_speaker_state(state) != ESP_OK || (any && state->serial == written)) { return; }
    xQueueOverwrite(w->roster, state);
    written = state->serial;
    any = true;
}

static void speaker_error(const app_wiring_t *w, esp_err_t err)
{
    const char *code = err == APP_ERR_SPEAKERS_INVALID     ? APP_CODE_SPEAKERS_INVALID
                       : err == APP_ERR_SPEAKER_UNKNOWN    ? APP_CODE_SPEAKER_UNKNOWN
                       : err == APP_ERR_SPEAKERS_NOT_SAVED ? APP_CODE_SPEAKERS_NOT_SAVED
                                                           : APP_CODE_SPEAKERS_REFUSED;
    if (err != ESP_OK) { raise_error(w, 0, code, NULL); }
}

// Every way in lands here: a roster from MQTT, and the requests of the console and of dieu_task
// (KEHOACH 3.17).
static void take_speakers(const app_wiring_t *w)
{
    net_mqtt_speakers_t *set = &s_copies->set_in;
    app_speaker_request_t *request = &s_copies->request_in;
    if (xQueueReceive(w->speaker_sets, set, 0) == pdTRUE) {
        speaker_error(w, set->parsed == ESP_OK ? svc_listen_speaker_set(&set->set) : set->parsed);
    }
    while (xQueueReceive(w->speaker_requests, request, 0) == pdTRUE) {
        speaker_error(w, request->op == APP_SPEAKER_SET     ? svc_listen_speaker_set(&request->set)
                         : request->op == APP_SPEAKER_ENROL ? svc_listen_speaker_enrol(request->id)
                                                            : svc_listen_speaker_enrol_cancel());
    }
    svc_listen_speaker_expire();
    write_roster(w);
}

static void xac_task(void *arg)
{
    const app_wiring_t *w = arg;
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    write_roster(w);
    for (;;) {
        uint8_t slot = 0;
        if (xQueueReceive(w->verify, &slot, pdMS_TO_TICKS(VERIFY_WAIT_MS)) == pdTRUE) {
            svc_listen_decision_t decision;
            const esp_err_t saved = svc_listen_verify(slot, &decision);
            const BaseType_t back = xQueueSend(w->verify_free, &slot, 0);
            configASSERT(back == pdTRUE);
            (void)back;
            raise_decision(w, &decision);
            speaker_error(w, saved);
        }
        take_speakers(w);
        esp_task_wdt_reset();
    }
}

// Zero timeout: a full q_spk refuses the enrolment, never stalls the dialog (KEHOACH 5.3).
static void enrol_from(const app_wiring_t *w, const device_cmd_t *cmd)
{
    app_speaker_request_t *request = &s_copies->enrol;
    memset(request, 0, sizeof(*request));
    request->op = cmd->op == DEVICE_CMD_OP_SPEAKER_ENROL ? APP_SPEAKER_ENROL : APP_SPEAKER_ENROL_CANCEL;
    strlcpy(request->id, cmd->has_speaker_id ? cmd->speaker_id : "", sizeof(request->id));
    if (xQueueSend(w->speaker_requests, request, 0) != pdTRUE) {
        raise_error(w, 0, APP_CODE_SPEAKERS_REFUSED, NULL);
    }
}

static void beep(const app_wiring_t *w, app_tone_t tone)
{
    if (w->speak == NULL) { return; }
    const app_speak_req_t request = {.tone = tone};
    // Zero timeout: a beep that waits answers the wrong moment, so a full queue drops it (KEHOACH 5.3).
    if (xQueueSend(w->speak, &request, 0) != pdTRUE) {
        ESP_LOGW(TAG, "q_speak full, tone %d lost", (int)tone);
    }
}

static void capture_for(const app_wiring_t *w, app_vision_mode_t mode)
{
    if (w->vision == NULL) { return; }
    const app_vision_req_t request = {.mode = mode};
    // Zero timeout: a picture taken later shows the wrong scene, so a busy camera refuses (KEHOACH 5.3).
    if (xQueueSend(w->vision, &request, 0) != pdTRUE && mode != APP_VISION_PREVIEW) {
        raise_error(w, 0, APP_CODE_VISION_BUSY, NULL);
        beep(w, APP_TONE_FAIL);
    }
}

static app_vision_mode_t vision_mode(device_cmd_capture_mode_t mode)
{
    static const app_vision_mode_t kModes[DEVICE_CMD_CAPTURE_MODE_COUNT] = {
        [DEVICE_CMD_CAPTURE_MODE_PHOTO] = APP_VISION_PHOTO,
        [DEVICE_CMD_CAPTURE_MODE_PREVIEW] = APP_VISION_PREVIEW,
        [DEVICE_CMD_CAPTURE_MODE_JOURNAL] = APP_VISION_JOURNAL,
    };
    return kModes[mode];
}

static void act_on(const app_wiring_t *w, const app_event_t *heard)
{
    if (heard->kind == APP_EVT_WAKE) {
        beep(w, APP_TONE_WAKE);
        return;
    }
    if (heard->kind != APP_EVT_COMMAND) {
        // An enrolment takes the command as a sample: heard, and nothing runs (KEHOACH 3.17).
        const bool sampled = strcmp(heard->code, APP_CODE_SPEAKER_ENROLLING) == 0;
        beep(w, sampled ? APP_TONE_COMMAND : APP_TONE_FAIL);
        return;
    }
    beep(w, APP_TONE_COMMAND);
    if (strcmp(heard->command_id, GEN_VISION_COMMAND_PHOTO) == 0) { capture_for(w, APP_VISION_PHOTO); }
    if (strcmp(heard->command_id, GEN_VISION_COMMAND_JOURNAL) == 0) { capture_for(w, APP_VISION_JOURNAL); }
}

static bool take_ns_engine(const device_cmd_t *cmd, app_config_save_t *save)
{
    if (cmd->value < 0 || svc_front_request_ns((uint8_t)cmd->value) != ESP_OK) { return false; }
    *save = (app_config_save_t){
        .ns = STORAGE_NS_AFE, .key = STORAGE_KEY_NS_ENGINE, .value = (uint32_t)cmd->value, .bytes = 1};
    return true;
}

static bool take_web_pin(const device_cmd_t *cmd, app_config_save_t *save)
{
#if CONFIG_APP_WEB_ENABLE
    if (cmd->value < 0 || cmd->value > SVC_WEB_PIN_MAX) { return false; }
    svc_web_set_pin((uint32_t)cmd->value);
    *save = (app_config_save_t){
        .ns = STORAGE_NS_WEB, .key = STORAGE_KEY_WEB_PIN, .value = (uint32_t)cmd->value, .bytes = 4};
    return true;
#else
    (void)cmd;
    (void)save;
    return false;
#endif
}

static bool take_wake(const device_cmd_t *cmd, app_config_save_t *save)
{
    if (cmd->value < CONFIG_APP_WAKE_MIN_PERMILLE || cmd->value > CONFIG_APP_WAKE_MAX_PERMILLE ||
        svc_listen_request_wake((uint16_t)cmd->value) != ESP_OK) {
        return false;
    }
#if CONFIG_APP_WEB_ENABLE
    svc_web_note_setting(SVC_WEB_WAKE_TH, (uint16_t)cmd->value);
#endif
    *save = (app_config_save_t){
        .ns = STORAGE_NS_KWS, .key = STORAGE_KEY_WAKE_TH, .value = (uint32_t)cmd->value, .bytes = 2};
    return true;
}

static bool take_volume(const app_wiring_t *w, const device_cmd_t *cmd, app_config_save_t *save)
{
#if CONFIG_APP_SPEAKER_ENABLE
    if (cmd->value < CONFIG_APP_VOLUME_MIN_PERCENT || cmd->value > VOLUME_FULL_PERCENT) { return false; }
    svc_speak_set_volume((uint8_t)cmd->value);
#if CONFIG_APP_WEB_ENABLE
    svc_web_note_setting(SVC_WEB_VOLUME, (uint16_t)cmd->value);
#endif
    // The new level sounds at once: the page's volume test is this tone (KEHOACH 10.7).
    beep(w, APP_TONE_WAKE);
    *save = (app_config_save_t){
        .ns = STORAGE_NS_SPEAK, .key = STORAGE_KEY_VOLUME, .value = (uint32_t)cmd->value, .bytes = 1};
    return true;
#else
    (void)w;
    (void)cmd;
    (void)save;
    return false;
#endif
}

// The server and the board's page send the same four keys (KEHOACH 7.3, 10.7).
static void set_config(const app_wiring_t *w, const device_cmd_t *cmd)
{
    const bool given = cmd->has_key && cmd->has_value;
    app_config_save_t save = {0};
    const bool taken = given && ((strcmp(cmd->key, "afe/ns_engine") == 0 && take_ns_engine(cmd, &save)) ||
                                 (strcmp(cmd->key, "web/pin") == 0 && take_web_pin(cmd, &save)) ||
                                 (strcmp(cmd->key, "kws/wake_th") == 0 && take_wake(cmd, &save)) ||
                                 (strcmp(cmd->key, "speak/volume") == 0 && take_volume(w, cmd, &save)));
    if (!taken) {
        raise_error(w, 0, APP_CODE_CONFIG_REFUSED, NULL);
        return;
    }
    // net_task saves it: a flash write from this PSRAM stack asserts (KEHOACH 5.2).
    if (xQueueSend(w->config, &save, 0) != pdTRUE) { raise_error(w, 0, APP_CODE_CONFIG_NOT_SAVED, NULL); }
    ESP_LOGI(TAG, "%s asked", cmd->key);
}

static void dieu_task(void *arg)
{
    const app_wiring_t *w = arg;
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    for (;;) {
        app_event_t event;
        if (xQueueReceive(w->dialog, &event, pdMS_TO_TICKS(DIEU_WAIT_MS)) == pdTRUE) { act_on(w, &event); }
        device_cmd_t cmd;
        while (xQueueReceive(w->cmd, &cmd, 0) == pdTRUE) {
            if (cmd.op == DEVICE_CMD_OP_SPEAKER_ENROL || cmd.op == DEVICE_CMD_OP_SPEAKER_ENROL_CANCEL) {
                enrol_from(w, &cmd);
            } else if (cmd.op == DEVICE_CMD_OP_CAPTURE) {
                capture_for(w, vision_mode(cmd.capture_mode));
            } else if (cmd.op == DEVICE_CMD_OP_SET_CONFIG) {
                set_config(w, &cmd);
            } else if (cmd.op == DEVICE_CMD_OP_SET_TIME && cmd.has_utc_ms) {
                sys_time_offer(cmd.utc_ms, esp_timer_get_time(), "host");
            }
        }
        esp_task_wdt_reset();
    }
}

#if CONFIG_APP_CAMERA_ENABLE
// Off the watchdog: one picture holds this task for seconds at the lowest priority (KEHOACH 3.18).
static void nhin_task(void *arg)
{
    (void)arg;
    for (;;) {
        svc_vision_capture_t capture;
        const uint32_t wait_ms = svc_vision_previewing() ? 0 : svc_outbox_step();
        if (svc_vision_step(wait_ms, &capture)) {
            svc_capture_keep(&capture);
            svc_vision_done();
        }
    }
}

// Off the watchdog like nhin_task: one note holds this task up to note.max_s (KEHOACH 5.2).
static void ghi_task(void *arg)
{
    (void)arg;
    for (;;) {
        svc_note_step();
    }
}
#endif

#if CONFIG_APP_WEB_ENABLE
// Off the watchdog like nhin_task: it waits on the page's socket and its queues (KEHOACH 5.2).
static void trang_task(void *arg)
{
    (void)arg;
    for (;;) {
        svc_web_step();
    }
}
#endif

#if CONFIG_APP_SENSORS_ENABLE
static void do_task(void *arg)
{
    (void)arg;
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    TickType_t wake = xTaskGetTickCount();
    for (;;) {
        svc_sensors_step();
        esp_task_wdt_reset();
        vTaskDelayUntil(&wake, pdMS_TO_TICKS(GEN_VISION_SENSORS_PERIOD_MS));
    }
}
#endif

#if CONFIG_NET_STREAM_ENABLE
static void luong_task(void *arg)
{
    (void)arg;
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    for (;;) {
        svc_report_luong_step();
        esp_task_wdt_reset();
    }
}
#endif

#if CONFIG_APP_SPEAKER_ENABLE
static void noi_task(void *arg)
{
    (void)arg;
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    for (;;) {
        svc_speak_step();
        esp_task_wdt_reset();
    }
}
#endif

static void fill_heartbeat(const app_afe_stats_t *afe, heartbeat_t *hb)
{
    drv_audio_stats_t audio;
    net_wifi_stats_t wifi;
    drv_audio_stats(&audio);
    net_wifi_stats(&wifi);
    memset(hb, 0, sizeof(*hb));
    strlcpy(hb->fw, esp_app_get_description()->version, sizeof(hb->fw));
    hb->uptime_s = (uint32_t)(esp_timer_get_time() / US_PER_S);
    hb->heap_internal_free = heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
    hb->heap_internal_min = heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL);
    hb->heap_psram_free = heap_caps_get_free_size(MALLOC_CAP_SPIRAM);
    hb->heap_psram_min = heap_caps_get_minimum_free_size(MALLOC_CAP_SPIRAM);
    hb->has_heap_psram_free = hb->has_heap_psram_min = true;
    hb->dma_overflows = audio.dma_overflows;
    hb->frames_dropped = afe->frames_dropped;
    hb->clean_dropped = afe->clean_dropped;
    hb->events_dropped = afe->events_dropped;
#if CONFIG_APP_CAMERA_ENABLE
    hb->events_dropped += svc_vision_events_lost();
#endif
    hb->q_clean_peak = afe->q_clean_peak;
    hb->has_q_clean_peak = true;
#if CONFIG_NET_STREAM_ENABLE
    hb->stream_dropped = svc_report_stream_dropped();
    hb->has_stream_dropped = true;
#endif
    hb->rssi_dbm = wifi.rssi_dbm;
    hb->has_rssi_dbm = wifi.rssi_dbm != 0;
    hb->i2s_read_errors = audio.read_errors;
    hb->has_i2s_read_errors = true;
    app_health_fill(hb);
}

static void event_payload(const app_event_t *e, event_t *out)
{
    static const event_kind_t kKinds[] = {
        [APP_EVT_WAKE] = EVENT_KIND_WAKE,       [APP_EVT_COMMAND] = EVENT_KIND_COMMAND,
        [APP_EVT_REJECT] = EVENT_KIND_REJECT,   [APP_EVT_ERROR] = EVENT_KIND_ERROR,
        [APP_EVT_CAPTURE] = EVENT_KIND_CAPTURE,
    };
    memset(out, 0, sizeof(*out));
    out->seq = e->seq;
    out->kind = kKinds[e->kind];
    out->score_permille = e->score_permille;
    out->margin_permille = e->margin_permille;
    out->has_score_permille = out->has_margin_permille =
        e->kind != APP_EVT_ERROR && e->kind != APP_EVT_CAPTURE;
    strlcpy(out->command_id, e->command_id, sizeof(out->command_id));
    out->has_command_id = e->command_id[0] != '\0';
    strlcpy(out->code, e->code, sizeof(out->code));
    out->has_code = e->code[0] != '\0';
    out->doa_deg = e->doa_deg;
    out->has_doa_deg = e->doa_deg >= 0;
    out->speaker_permille = e->speaker_permille;
    out->has_speaker_permille = e->has_speaker;
    strlcpy(out->speaker_id, e->speaker_id, sizeof(out->speaker_id));
    out->has_speaker_id = e->speaker_id[0] != '\0';
    out->enrol_count = e->enrol_count;
    out->has_enrol_count = e->enrol_count > 0;
    out->has_boot = out->has_capture_seq = out->has_image_bytes = out->has_saved = e->kind == APP_EVT_CAPTURE;
    out->boot = e->boot;
    out->capture_seq = e->capture_seq;
    out->image_bytes = e->image_bytes;
    out->saved = e->saved;
}

static void send_events(const app_wiring_t *w, bool online)
{
    app_event_t e;
    while (xQueueReceive(w->event_up, &e, 0) == pdTRUE) {
        event_t payload;
        event_payload(&e, &payload);
        if (!online || net_mqtt_publish_event(&payload) != ESP_OK) {
            count_in_stats(w, &w->afe_stats->events_dropped);
        }
    }
}

static void roster_payload(const app_speaker_state_t *state, speaker_roster_t *out)
{
    memset(out, 0, sizeof(*out));
    out->version = state->version;
    out->check = state->check;
    out->speakers_count = state->count;
    for (uint8_t i = 0; i < state->count; i++) {
        strlcpy(out->speakers[i].id, state->speakers[i].id, sizeof(out->speakers[i].id));
        strlcpy(out->speakers[i].name, state->speakers[i].name, sizeof(out->speakers[i].name));
        out->speakers[i].enrolled = state->enrolled[i];
    }
    strlcpy(out->enrolling_id, state->enrolling, sizeof(out->enrolling_id));
    out->has_enrolling_id = out->has_enrol_count = state->enrolling[0] != '\0';
    out->enrol_count = state->enrol_count;
}

// Retained, so a state is published again only when it changes or the session comes back (KEHOACH 7.3).
static void send_roster(const app_wiring_t *w, bool reconnected)
{
    static uint32_t sent;
    static bool due = true;
    app_speaker_state_t *state = &s_copies->published;
    due = due || reconnected;
    if (xQueuePeek(w->roster, state, 0) != pdTRUE || (!due && state->serial == sent)) { return; }
    roster_payload(state, &s_copies->payload);
    if (net_mqtt_publish_roster(&s_copies->payload) == ESP_OK) {
        sent = state->serial;
        due = false;
    }
}

static void gui_task(void *arg)
{
    const app_wiring_t *w = arg;
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    TickType_t wake = xTaskGetTickCount();
    uint32_t since_heartbeat = 0;
    bool was_online = false;
    for (;;) {
        vTaskDelayUntil(&wake, pdMS_TO_TICKS(GUI_PERIOD_MS));
        app_afe_stats_t snapshot;
        taskENTER_CRITICAL(w->afe_stats_lock);
        snapshot = *w->afe_stats;
        taskEXIT_CRITICAL(w->afe_stats_lock);
        const bool online = (xEventGroupGetBits(w->system) & APP_BIT_MQTT_OK) != 0;
        send_events(w, online);
        if (online) { send_roster(w, !was_online); }
        since_heartbeat++;
        if (online && (!was_online || since_heartbeat >= HEARTBEAT_TICKS)) {
            heartbeat_t hb;
            fill_heartbeat(&snapshot, &hb);
            net_mqtt_publish_heartbeat(&hb);
            since_heartbeat = 0;
        }
        was_online = online;
        esp_task_wdt_reset();
    }
}

static void net_task(void *arg);

static StackType_t s_thu_stack[THU_STACK_BYTES] __attribute__((aligned(portBYTE_ALIGNMENT)));
static StackType_t s_sach_stack[SACH_STACK_BYTES] __attribute__((aligned(portBYTE_ALIGNMENT)));
static StackType_t s_nhan_stack[NHAN_STACK_BYTES] __attribute__((aligned(portBYTE_ALIGNMENT)));
static StackType_t s_xac_stack[XAC_STACK_BYTES] __attribute__((aligned(portBYTE_ALIGNMENT)));
// EXT_RAM_BSS_ATTR is PSRAM on board C and nothing elsewhere: these tasks never reach flash (KEHOACH 5.2).
static EXT_RAM_BSS_ATTR StackType_t s_dieu_stack[DIEU_STACK_BYTES]
    __attribute__((aligned(portBYTE_ALIGNMENT)));
static EXT_RAM_BSS_ATTR StackType_t s_gui_stack[GUI_STACK_BYTES] __attribute__((aligned(portBYTE_ALIGNMENT)));
static StackType_t s_net_stack[NET_STACK_BYTES] __attribute__((aligned(portBYTE_ALIGNMENT)));
#if CONFIG_APP_SPEAKER_ENABLE
static EXT_RAM_BSS_ATTR StackType_t s_noi_stack[NOI_STACK_BYTES] __attribute__((aligned(portBYTE_ALIGNMENT)));
#endif
#if CONFIG_NET_STREAM_ENABLE
static EXT_RAM_BSS_ATTR StackType_t s_luong_stack[LUONG_STACK_BYTES]
    __attribute__((aligned(portBYTE_ALIGNMENT)));
#endif
#if CONFIG_AI_ENGINE_CORES_TWO
static StackType_t s_phu_stack[PHU_STACK_BYTES] __attribute__((aligned(portBYTE_ALIGNMENT)));
#endif
#if CONFIG_APP_CAMERA_ENABLE
static EXT_RAM_BSS_ATTR StackType_t s_nhin_stack[NHIN_STACK_BYTES]
    __attribute__((aligned(portBYTE_ALIGNMENT)));
static EXT_RAM_BSS_ATTR StackType_t s_ghi_stack[GHI_STACK_BYTES] __attribute__((aligned(portBYTE_ALIGNMENT)));
#endif
#if CONFIG_APP_SENSORS_ENABLE
static EXT_RAM_BSS_ATTR StackType_t s_do_stack[DO_STACK_BYTES] __attribute__((aligned(portBYTE_ALIGNMENT)));
#endif
#if CONFIG_APP_WEB_ENABLE
static EXT_RAM_BSS_ATTR StackType_t s_trang_stack[TRANG_STACK_BYTES]
    __attribute__((aligned(portBYTE_ALIGNMENT)));
#endif

static const task_spec_t kTasks[] = {
    {thu_task, "thu_task", s_thu_stack, THU_STACK_BYTES, THU_PRIORITY, CORE_FRAME},
    {sach_task, "sach_task", s_sach_stack, SACH_STACK_BYTES, SACH_PRIORITY, CORE_FRAME},
#if CONFIG_AI_ENGINE_CORES_TWO
    {phu_task, "phu_task", s_phu_stack, PHU_STACK_BYTES, PHU_PRIORITY, CORE_FRAME},
#endif
    {nhan_task, "nhan_task", s_nhan_stack, NHAN_STACK_BYTES, NHAN_PRIORITY, CORE_BUFFERED},
    {xac_task, "xac_task", s_xac_stack, XAC_STACK_BYTES, XAC_PRIORITY, CORE_BUFFERED},
    {dieu_task, "dieu_task", s_dieu_stack, DIEU_STACK_BYTES, DIEU_PRIORITY, CORE_BUFFERED},
#if CONFIG_APP_SPEAKER_ENABLE
    {noi_task, "noi_task", s_noi_stack, NOI_STACK_BYTES, NOI_PRIORITY, CORE_BUFFERED},
#endif
    {gui_task, "gui_task", s_gui_stack, GUI_STACK_BYTES, GUI_PRIORITY, CORE_BUFFERED},
#if CONFIG_NET_STREAM_ENABLE
    {luong_task, "luong_task", s_luong_stack, LUONG_STACK_BYTES, LUONG_PRIORITY, CORE_BUFFERED},
#endif
    {net_task, "net_task", s_net_stack, NET_STACK_BYTES, NET_PRIORITY, CORE_BUFFERED},
#if CONFIG_APP_CAMERA_ENABLE
    {nhin_task, "nhin_task", s_nhin_stack, NHIN_STACK_BYTES, NHIN_PRIORITY, CORE_BUFFERED},
    {ghi_task, "ghi_task", s_ghi_stack, GHI_STACK_BYTES, GHI_PRIORITY, CORE_BUFFERED},
#endif
#if CONFIG_APP_SENSORS_ENABLE
    {do_task, "do_task", s_do_stack, DO_STACK_BYTES, DO_PRIORITY, CORE_BUFFERED},
#endif
#if CONFIG_APP_WEB_ENABLE
    {trang_task, "trang_task", s_trang_stack, TRANG_STACK_BYTES, TRANG_PRIORITY, CORE_BUFFERED},
#endif
};

#define TASK_COUNT (sizeof(kTasks) / sizeof(kTasks[0]))

static StaticTask_t s_tcb[TASK_COUNT];
static TaskHandle_t s_handle[TASK_COUNT];

static void save_config(const app_wiring_t *w, const app_config_save_t *save)
{
    const esp_err_t err =
        save->bytes == sizeof(uint32_t)   ? sys_storage_set_u32(save->ns, save->key, save->value)
        : save->bytes == sizeof(uint16_t) ? sys_storage_set_u16(save->ns, save->key, (uint16_t)save->value)
                                          : sys_storage_set_u8(save->ns, save->key, (uint8_t)save->value);
    if (err != ESP_OK) { raise_error(w, 0, APP_CODE_CONFIG_NOT_SAVED, NULL); }
    ESP_LOGI(TAG, "%s/%s %u saved: %s", save->ns, save->key, (unsigned)save->value, esp_err_to_name(err));
}

#if CONFIG_APP_WEB_ENABLE
static svc_web_settings_t web_settings(void)
{
    svc_web_settings_t settings = {.wake_permille = CONFIG_SVC_LISTEN_WAKE_PERMILLE,
                                   .wake_min_permille = CONFIG_APP_WAKE_MIN_PERMILLE,
                                   .wake_max_permille = CONFIG_APP_WAKE_MAX_PERMILLE,
                                   .volume_percent = VOLUME_FULL_PERCENT,
                                   .volume_min_percent = CONFIG_APP_VOLUME_MIN_PERCENT};
    (void)sys_storage_get_u16(STORAGE_NS_KWS, STORAGE_KEY_WAKE_TH, &settings.wake_permille);
    settings.wake_seed_permille = settings.wake_permille;
    (void)sys_storage_get_u16(STORAGE_NS_KWS, STORAGE_KEY_WAKE_SEED, &settings.wake_seed_permille);
    (void)sys_storage_get_u8(STORAGE_NS_SPEAK, STORAGE_KEY_VOLUME, &settings.volume_percent);
    return settings;
}

// Ahead of any address: the board's own Wi-Fi needs the page while it has no network (KEHOACH 7.2).
static void start_web(const app_wiring_t *w, const char *device_id, const status_t *report)
{
    uint32_t pin = 0;
    if (sys_storage_get_u32(STORAGE_NS_WEB, STORAGE_KEY_WEB_PIN, &pin) != ESP_OK) { pin = 0; }
    const svc_web_config_t web = {
        .vision = w->vision,
        .system = w->system,
        .plan = w->plan,
        .result = w->result,
        .done = w->sample_done,
        .speak = w->speak,
        .wifi = w->wifi,
        .cmd = w->cmd,
        .claim = w->claim,
        .device_id = device_id,
        .fw = esp_app_get_description()->version,
        .models = report->has_models ? report->models : NULL,
        .vision_image = report->has_vision ? report->vision : NULL,
        .pin = pin,
        .settings = web_settings(),
    };
    esp_err_t err = svc_web_init(&web);
    if (err == ESP_OK) {
        char ap_ssid[NET_WIFI_SSID_BYTES + 1];
        const size_t named = strlen(device_id);
        snprintf(ap_ssid, sizeof(ap_ssid), AP_PREFIX "%.*s", AP_SUFFIX_CHARS,
                 named >= AP_SUFFIX_CHARS ? device_id + named - AP_SUFFIX_CHARS : device_id);
        err = net_wifi_enable_setup(ap_ssid);
    }
    if (err != ESP_OK) { ESP_LOGE(TAG, "no board page: %s", esp_err_to_name(err)); }
    ESP_LOGI(TAG, "board page: internal %u B free, %u B largest block",
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
             (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));
}

static void serve_page_wifi(const app_wiring_t *w)
{
    app_wifi_req_t request;
    if (xQueueReceive(w->wifi, &request, 0) != pdTRUE) { return; }
    const esp_err_t err =
        request.op == APP_WIFI_JOIN ? net_wifi_try(request.ssid, request.password) : net_wifi_scan();
    memset(&request, 0, sizeof(request));
    if (err != ESP_OK) { ESP_LOGW(TAG, "the page's Wi-Fi ask: %s", esp_err_to_name(err)); }
}
#endif

// Written only once the network gave an address, so a typo never strands the board (KEHOACH 7.2).
static void keep_network(const app_wiring_t *w, const net_wifi_join_t *joined)
{
    esp_err_t err = sys_storage_set_str(STORAGE_NS_WIFI, STORAGE_KEY_SSID, joined->ssid);
    if (err == ESP_OK) {
        err = joined->password[0] != '\0'
                  ? sys_storage_set_str(STORAGE_NS_WIFI, STORAGE_KEY_PASS, joined->password)
                  : sys_storage_erase(STORAGE_NS_WIFI, STORAGE_KEY_PASS);
    }
    ESP_LOGI(TAG, "wifi %s kept: %s", joined->ssid, esp_err_to_name(err));
    if (err != ESP_OK) { raise_error(w, 0, APP_CODE_CONFIG_NOT_SAVED, NULL); }
}

static void tend_wifi(const app_wiring_t *w, int64_t now, int64_t *poll_at)
{
#if CONFIG_APP_WEB_ENABLE
    serve_page_wifi(w);
#endif
    net_wifi_join_t joined;
    if (net_wifi_tend(&joined)) { keep_network(w, &joined); }
    memset(&joined, 0, sizeof(joined));
    net_wifi_state_t state;
    net_wifi_state(&state);
    if (state.ssid[0] != '\0' || state.trying || now < *poll_at) { return; }
    // A network typed on the console is read here while none is saved (KEHOACH 7.2).
    *poll_at = now + (int64_t)CRED_POLL_MS * US_PER_MS;
    if (net_wifi_apply() == ESP_OK) { ESP_LOGI(TAG, "wifi/ssid found"); }
}

static bool start_mqtt(const net_mqtt_config_t *mqtt, bool named, int64_t now, int64_t *poll_at)
{
    if (now < *poll_at) { return false; }
    if (*poll_at == 0) {
        ESP_LOGI(TAG, "link up: internal %u B free, %u B largest block",
                 (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
                 (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));
    }
    const bool first = *poll_at == 0;
    *poll_at = now + (int64_t)CRED_POLL_MS * US_PER_MS;
    const esp_err_t err = named ? net_mqtt_start(mqtt) : ESP_ERR_INVALID_STATE;
    if (err == ESP_ERR_NOT_FOUND) {
        if (first) { ESP_LOGW(TAG, "no device/mqtt_uri yet: nvs set device mqtt_uri mqtt://<broker>:1883"); }
        return false;
    }
    if (err != ESP_OK) { ESP_LOGE(TAG, "mqtt: %s, running without a broker", esp_err_to_name(err)); }
    return true;
}

static void net_task(void *arg)
{
    const app_wiring_t *w = arg;
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    char device_id[GEN_TOPIC_DEVICE_ID_MAX + 1];
    const bool named = sys_storage_device_id(device_id, sizeof(device_id)) == ESP_OK;
    status_t report;
    app_health_status(&report);
    const esp_err_t up = net_wifi_init(w->system, named ? device_id : NULL);
#if CONFIG_APP_WEB_ENABLE
    if (up == ESP_OK) { start_web(w, named ? device_id : "", &report); }
#endif
    const esp_err_t saved = up == ESP_OK ? net_wifi_apply() : up;
    if (saved == ESP_ERR_NOT_FOUND) { ESP_LOGW(TAG, "no wifi/ssid yet: the page or wifi set <ssid> <pass>"); }
    if (saved != ESP_OK && saved != ESP_ERR_NOT_FOUND) {
        ESP_LOGE(TAG, "wifi: %s, running without a network", esp_err_to_name(saved));
    }
    const net_mqtt_config_t mqtt = {.device_id = device_id,
                                    .fw_version = esp_app_get_description()->version,
                                    .system = w->system,
                                    .cmdset = w->cmdset,
                                    .cmd = w->cmd,
                                    .spkset = w->speaker_sets,
                                    .ack = w->ack,
                                    .ota = w->ota,
                                    .plan = w->plan,
                                    .result = w->result,
                                    .claim = w->claim,
                                    .report = &report};
    bool mqtt_started = false;
    int64_t wifi_poll_at = 0;
    int64_t mqtt_poll_at = 0;
    for (;;) {
        app_config_save_t save;
        if (xQueueReceive(w->config, &save, pdMS_TO_TICKS(NET_SERVE_MS)) == pdTRUE) { save_config(w, &save); }
        const int64_t now = esp_timer_get_time();
        if (up == ESP_OK) { tend_wifi(w, now, &wifi_poll_at); }
        const bool linked = (xEventGroupGetBits(w->system) & APP_BIT_WIFI_OK) != 0;
        if (!mqtt_started && linked) { mqtt_started = start_mqtt(&mqtt, named, now, &mqtt_poll_at); }
        app_ota_step(w->ota, w->system);
        esp_task_wdt_reset();
    }
}

esp_err_t app_tasks_start(void)
{
    const app_wiring_t *w = app_wiring();
    if (w == NULL || s_handle[0] != NULL) { return ESP_ERR_INVALID_STATE; }
    s_copies = heap_caps_calloc(1, sizeof(*s_copies), MALLOC_CAP_SPIRAM);
    if (s_copies == NULL) { return ESP_ERR_NO_MEM; }
#if CONFIG_APP_CAMERA_ENABLE
    s_note_hop = heap_caps_calloc(1, sizeof(*s_note_hop), MALLOC_CAP_SPIRAM);
    if (s_note_hop == NULL) { return ESP_ERR_NO_MEM; }
#endif
    uint32_t total_bytes = 0;
    for (size_t i = 0; i < TASK_COUNT; i++) {
        const task_spec_t *t = &kTasks[i];
        s_handle[i] = xTaskCreateStaticPinnedToCore(t->entry, t->name, t->stack_bytes, (void *)w, t->priority,
                                                    t->stack, &s_tcb[i], t->core);
        if (s_handle[i] == NULL) { return ESP_FAIL; }
        total_bytes += t->stack_bytes;
        ESP_LOGI(TAG, "%-10s core %d  prio %2u  stack %5u B", t->name, (int)t->core, (unsigned)t->priority,
                 (unsigned)t->stack_bytes);
    }
    ESP_LOGI(TAG, "%u tasks, %u B of static stack", (unsigned)TASK_COUNT, (unsigned)total_bytes);
    return ESP_OK;
}

void app_tasks_log_watermarks(void)
{
    for (size_t i = 0; i < TASK_COUNT; i++) {
        ESP_LOGI(TAG, "%-10s %5u of %5u B never used", kTasks[i].name,
                 (unsigned)uxTaskGetStackHighWaterMark(s_handle[i]), (unsigned)kTasks[i].stack_bytes);
    }
    ESP_LOGI(TAG, "%-10s %5u of %5u B never used", "main", (unsigned)uxTaskGetStackHighWaterMark(NULL),
             (unsigned)CONFIG_ESP_MAIN_TASK_STACK_SIZE);
}
