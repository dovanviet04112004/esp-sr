#include "app_wiring.h"

#include <stdbool.h>

#include "app_events.h"
#include "dsp_afe.h"
#include "esp_attr.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "gen_grid.h"
#include "gen_payload.h"
#include "gen_sensing.h"
#include "gen_vision.h"
#include "net_mqtt.h"
#include "sdkconfig.h"
#include "svc_listen.h"
#include "svc_note.h"
#include "sys_storage/ota.h"

#if CONFIG_APP_CAMERA_ENABLE
#define CLEAN_DEPTH 192 // ~3 s of hops: one detect run fits (KEHOACH 5.3)
#else
#define CLEAN_DEPTH 128 // about 2 s of hops: one speaker run fits (KEHOACH 5.3)
#endif
#define DIALOG_DEPTH 8
#define CMD_DEPTH 4
#define CMDSET_DEPTH 1
#define SPEAK_DEPTH 4
#define VISION_DEPTH 1 // a second request while one runs is refused (KEHOACH 5.3)
#define NOTE_DEPTH 1   // q_vision lets one journal entry run at a time
#define ACK_DEPTH 8
#define EVENT_UP_DEPTH 16
#define SPEAKER_REQUESTS_DEPTH 2
#define SPEAKER_SETS_DEPTH 1 // overwritten: a newer roster replaces the one waiting
#define ROSTER_DEPTH 1       // overwritten, peeked: the latest state alone
#define OTA_DEPTH 1
#define SAVE_DEPTH 2
#define PLAN_DEPTH 1 // overwritten: the board's latest work alone
#define RESULT_DEPTH 8
#define DONE_DEPTH 4
#define WIFI_DEPTH 1  // one try at a time (KEHOACH 5.3)
#define CLAIM_DEPTH 1 // overwritten: each ask voids the last link
#define SIGNUP_DEPTH 1
#define TICKET_DEPTH 1 // overwritten: the latest ticket alone
#define JOURNAL_DEPTH 4
#define BLOCK_DEPTH 1 // a newer block frees the one waiting (KEHOACH 5.3)
#define STREAM_BUFFER_BYTES (CONFIG_SVC_REPORT_STREAM_BUFFER_KB * 1024)
#define NOTE_HOPS ((size_t)(GEN_VISION_NOTE_BUFFER_S * GEN_GRID_FRAMES_PER_S) + 1)
#define NOTE_BUFFER_BYTES (NOTE_HOPS * sizeof(app_note_hop_t))

static const char *TAG = "app_wiring";

static app_wiring_t s_wiring;
static bool s_ready;
static size_t s_psram_bytes;

static app_frame_slot_t s_pool[APP_FRAME_SLOTS];
static uint8_t s_frame_items[APP_FRAME_SLOTS];
static uint8_t s_free_items[APP_FRAME_SLOTS];
static uint8_t s_cmdset_items[CMDSET_DEPTH * sizeof(const net_mqtt_commands_t *)];
static uint8_t s_verify_items[SVC_LISTEN_VERIFY_SLOTS];
static uint8_t s_verify_free_items[SVC_LISTEN_VERIFY_SLOTS];
static StaticQueue_t s_frame_q, s_free_q, s_clean_q, s_dialog_q, s_cmd_q, s_cmdset_q, s_event_up_q;
static StaticQueue_t s_verify_q, s_verify_free_q, s_speaker_requests_q, s_speaker_sets_q, s_roster_q;
#if CONFIG_APP_SOUND_ENABLE
static StaticQueue_t s_speak_q;
#endif
// PSRAM on board C: internal RAM moves detect's loan in 2 KB steps (measurements/board_c.md §4).
static EXT_RAM_BSS_ATTR StaticQueue_t s_config_q;
#if CONFIG_APP_CAMERA_ENABLE
static StaticQueue_t s_vision_q, s_note_q, s_note_done_q;
static EXT_RAM_BSS_ATTR StaticQueue_t s_ack_q;
static StaticStreamBuffer_t s_note_sb;
#endif
#if CONFIG_APP_JOURNAL_ENABLE
static EXT_RAM_BSS_ATTR StaticQueue_t s_activities_q, s_journal_q, s_wants_q, s_clip_q, s_enrol_q;
#endif
#if CONFIG_APP_WEB_ENABLE
static EXT_RAM_BSS_ATTR StaticQueue_t s_plan_q, s_result_q, s_done_q, s_wifi_q, s_claim_q, s_signup_q;
#endif
static EXT_RAM_BSS_ATTR StaticQueue_t s_ticket_q;
#if CONFIG_APP_SENSORS_ENABLE
static StaticMessageBuffer_t s_imu_mb, s_trk_mb;
#endif
static StaticEventGroup_t s_system_eg;
#if CONFIG_NET_STREAM_ENABLE
static StaticStreamBuffer_t s_stream_sb;
#endif
#if CONFIG_APP_OTA_ENABLE
static uint8_t s_ota_items[OTA_DEPTH * sizeof(sys_storage_ota_request_t)];
static StaticQueue_t s_ota_q;
#endif
static app_afe_stats_t s_afe_stats;
static portMUX_TYPE s_afe_stats_lock = portMUX_INITIALIZER_UNLOCKED;

static QueueHandle_t psram_queue(size_t depth, size_t item_bytes, StaticQueue_t *queue)
{
    uint8_t *items = heap_caps_calloc(depth, item_bytes, MALLOC_CAP_SPIRAM);
    if (items == NULL) { return NULL; }
    s_psram_bytes += depth * item_bytes;
    return xQueueCreateStatic(depth, item_bytes, items, queue);
}

#if CONFIG_APP_SENSORS_ENABLE
// A static message buffer needs one byte more storage than it holds.
static MessageBufferHandle_t psram_messages(size_t bytes, StaticMessageBuffer_t *buffer)
{
    uint8_t *storage = heap_caps_malloc(bytes + 1, MALLOC_CAP_SPIRAM);
    if (storage == NULL) { return NULL; }
    s_psram_bytes += bytes + 1;
    return xMessageBufferCreateStatic(bytes, storage, buffer);
}
#endif

esp_err_t app_wiring_init(void)
{
    if (s_ready) { return ESP_ERR_INVALID_STATE; }
    s_wiring.pool = s_pool;
    s_wiring.frame = xQueueCreateStatic(APP_FRAME_SLOTS, sizeof(uint8_t), s_frame_items, &s_frame_q);
    s_wiring.free_slots = xQueueCreateStatic(APP_FRAME_SLOTS, sizeof(uint8_t), s_free_items, &s_free_q);
    s_wiring.clean = psram_queue(CLEAN_DEPTH, sizeof(dsp_afe_frame_t), &s_clean_q);
    s_wiring.dialog = psram_queue(DIALOG_DEPTH, sizeof(app_event_t), &s_dialog_q);
    s_wiring.cmd = psram_queue(CMD_DEPTH, sizeof(device_cmd_t), &s_cmd_q);
    s_wiring.cmdset =
        xQueueCreateStatic(CMDSET_DEPTH, sizeof(const net_mqtt_commands_t *), s_cmdset_items, &s_cmdset_q);
    s_wiring.event_up = psram_queue(EVENT_UP_DEPTH, sizeof(app_event_t), &s_event_up_q);
    s_wiring.verify =
        xQueueCreateStatic(SVC_LISTEN_VERIFY_SLOTS, sizeof(uint8_t), s_verify_items, &s_verify_q);
    s_wiring.verify_free =
        xQueueCreateStatic(SVC_LISTEN_VERIFY_SLOTS, sizeof(uint8_t), s_verify_free_items, &s_verify_free_q);
    s_wiring.speaker_requests =
        psram_queue(SPEAKER_REQUESTS_DEPTH, sizeof(app_speaker_request_t), &s_speaker_requests_q);
    s_wiring.speaker_sets = psram_queue(SPEAKER_SETS_DEPTH, sizeof(net_mqtt_speakers_t), &s_speaker_sets_q);
    s_wiring.roster = psram_queue(ROSTER_DEPTH, sizeof(app_speaker_state_t), &s_roster_q);
    s_wiring.config = psram_queue(SAVE_DEPTH, sizeof(app_config_save_t), &s_config_q);
    s_wiring.system = xEventGroupCreateStatic(&s_system_eg);
    s_wiring.afe_stats = &s_afe_stats;
    s_wiring.afe_stats_lock = &s_afe_stats_lock;
    s_afe_stats.doa_deg = -1;
#if CONFIG_APP_SOUND_ENABLE
    s_wiring.speak = psram_queue(SPEAK_DEPTH, sizeof(app_speak_req_t), &s_speak_q);
    if (s_wiring.speak == NULL) { return ESP_ERR_NO_MEM; }
#endif
#if CONFIG_APP_CAMERA_ENABLE
    s_wiring.vision = psram_queue(VISION_DEPTH, sizeof(app_vision_req_t), &s_vision_q);
    if (s_wiring.vision == NULL) { return ESP_ERR_NO_MEM; }
    uint8_t *note_storage = heap_caps_malloc(NOTE_BUFFER_BYTES + 1, MALLOC_CAP_SPIRAM);
    if (note_storage == NULL) { return ESP_ERR_NO_MEM; }
    s_psram_bytes += NOTE_BUFFER_BYTES + 1;
    s_wiring.note =
        xStreamBufferCreateStatic(NOTE_BUFFER_BYTES, sizeof(app_note_hop_t), note_storage, &s_note_sb);
    s_wiring.note_start = psram_queue(NOTE_DEPTH, sizeof(app_note_req_t), &s_note_q);
    s_wiring.note_done = psram_queue(NOTE_DEPTH, sizeof(svc_note_t), &s_note_done_q);
    s_wiring.ack = psram_queue(ACK_DEPTH, sizeof(ack_t), &s_ack_q);
    if (s_wiring.note_start == NULL || s_wiring.note_done == NULL || s_wiring.ack == NULL) {
        return ESP_ERR_NO_MEM;
    }
#endif
#if CONFIG_APP_JOURNAL_ENABLE
    s_wiring.activities = psram_queue(BLOCK_DEPTH, sizeof(net_mqtt_activities_t *), &s_activities_q);
    s_wiring.journal = psram_queue(JOURNAL_DEPTH, sizeof(app_journal_evt_t), &s_journal_q);
    s_wiring.wants = psram_queue(BLOCK_DEPTH, sizeof(app_clips_t *), &s_wants_q);
    s_wiring.clip = psram_queue(BLOCK_DEPTH, sizeof(net_mqtt_clip_chunk_t *), &s_clip_q);
    s_wiring.enrol = psram_queue(BLOCK_DEPTH, sizeof(net_mqtt_enrol_t *), &s_enrol_q);
    if (s_wiring.activities == NULL || s_wiring.journal == NULL || s_wiring.wants == NULL ||
        s_wiring.clip == NULL || s_wiring.enrol == NULL) {
        return ESP_ERR_NO_MEM;
    }
#endif
#if CONFIG_APP_WEB_ENABLE
    s_wiring.plan = psram_queue(PLAN_DEPTH, sizeof(sample_plan_t), &s_plan_q);
    s_wiring.result = psram_queue(RESULT_DEPTH, sizeof(sample_result_t), &s_result_q);
    s_wiring.sample_done = psram_queue(DONE_DEPTH, sizeof(app_sample_done_t), &s_done_q);
    s_wiring.wifi = psram_queue(WIFI_DEPTH, sizeof(app_wifi_req_t), &s_wifi_q);
    s_wiring.claim = psram_queue(CLAIM_DEPTH, sizeof(claim_offer_t), &s_claim_q);
    s_wiring.signup = psram_queue(SIGNUP_DEPTH, sizeof(recorder_answer_t), &s_signup_q);
    if (s_wiring.plan == NULL || s_wiring.result == NULL || s_wiring.sample_done == NULL ||
        s_wiring.wifi == NULL || s_wiring.claim == NULL || s_wiring.signup == NULL) {
        return ESP_ERR_NO_MEM;
    }
#endif
#if CONFIG_APP_OTA_ENABLE
    s_wiring.ota = xQueueCreateStatic(OTA_DEPTH, sizeof(sys_storage_ota_request_t), s_ota_items, &s_ota_q);
#endif
    s_wiring.ticket = psram_queue(TICKET_DEPTH, sizeof(board_ticket_t), &s_ticket_q);
#if CONFIG_APP_SENSORS_ENABLE
    s_wiring.imu_raw = psram_messages(GEN_SENSING_NAV_IMU_BUFFER_BYTES, &s_imu_mb);
    s_wiring.trk = psram_messages(GEN_SENSING_NAV_TRK_BUFFER_BYTES, &s_trk_mb);
    if (s_wiring.imu_raw == NULL || s_wiring.trk == NULL) { return ESP_ERR_NO_MEM; }
#endif
#if CONFIG_NET_STREAM_ENABLE
    // A static stream buffer needs one byte more storage than it holds.
    uint8_t *stream_storage = heap_caps_malloc(STREAM_BUFFER_BYTES + 1, MALLOC_CAP_SPIRAM);
    if (stream_storage == NULL) { return ESP_ERR_NO_MEM; }
    s_psram_bytes += STREAM_BUFFER_BYTES + 1;
    s_wiring.stream = xStreamBufferCreateStatic(STREAM_BUFFER_BYTES, 1, stream_storage, &s_stream_sb);
#endif
    if (s_wiring.clean == NULL || s_wiring.dialog == NULL || s_wiring.cmd == NULL ||
        s_wiring.event_up == NULL || s_wiring.speaker_requests == NULL || s_wiring.speaker_sets == NULL ||
        s_wiring.roster == NULL || s_wiring.config == NULL || s_wiring.ticket == NULL) {
        return ESP_ERR_NO_MEM;
    }
    for (uint8_t slot = 0; slot < APP_FRAME_SLOTS; slot++) {
        if (xQueueSend(s_wiring.free_slots, &slot, 0) != pdTRUE) { return ESP_ERR_INVALID_STATE; }
    }
    for (uint8_t slot = 0; slot < SVC_LISTEN_VERIFY_SLOTS; slot++) {
        if (xQueueSend(s_wiring.verify_free, &slot, 0) != pdTRUE) { return ESP_ERR_INVALID_STATE; }
    }
    s_ready = true;
    ESP_LOGI(TAG, "pool %u x %u B internal, queues %u B in PSRAM", (unsigned)APP_FRAME_SLOTS,
             (unsigned)sizeof(app_frame_slot_t), (unsigned)s_psram_bytes);
    return ESP_OK;
}

const app_wiring_t *app_wiring(void)
{
    return s_ready ? &s_wiring : NULL;
}
