/** The queues, pool, flags and shared stats of KEHOACH 5.3, created in one place.
 *  @ctx task | non-blocking | the only file that creates a queue (KEHOACH 4.5.3 rule 12)
 */
#pragma once

#include <stdint.h>

#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/queue.h"
#include "freertos/message_buffer.h"
#include "freertos/stream_buffer.h"
#include "gen_grid.h"
#include "sdkconfig.h"

#ifdef __cplusplus
extern "C" {
#endif

#define APP_FRAME_SLOTS 8
#define APP_DETECT_PRIORITY 11 // above nhan_task for one detect run (KEHOACH 3.18)
#define APP_CHAIN_MICS (CONFIG_APP_MIC_COUNT > 0 ? CONFIG_APP_MIC_COUNT : 1) // a headset is one channel
#if CONFIG_APP_SPEAKER_ENABLE
#define APP_FRAME_MAX_CHANNELS (CONFIG_APP_MIC_COUNT + 1) // the microphones and the speaker reference
#else
#define APP_FRAME_MAX_CHANNELS CONFIG_APP_MIC_COUNT
#endif
#define APP_FRAME_MAX_SAMPLES (GEN_GRID_HOP_SAMPLES * APP_FRAME_MAX_CHANNELS)

typedef struct {
    uint32_t hops;           // hops sach_task finished
    uint32_t frames_dropped; // thu_task found no free slot
    uint32_t clean_dropped;  // q_clean full, hop discarded
    uint32_t events_dropped; // q_event_up full, or no broker to send to
    uint16_t q_clean_peak;   // most hops q_clean has held
    int16_t doa_deg;         // -1 when unknown
    uint8_t doa_conf;
    uint8_t vad;
    int8_t level_dbfs;
    int8_t gain_db;
    uint16_t flags; // dsp_afe_flag_t bits
} app_afe_stats_t;

typedef struct {
    int16_t pcm[APP_FRAME_MAX_SAMPLES]; // interleaved, drv_audio_channels() per sample
    uint32_t seq;
} app_frame_slot_t;

typedef struct {
    const char *ns;  // a STORAGE_NS_* literal
    const char *key; // a STORAGE_KEY_* literal
    uint32_t value;
    uint8_t bytes; // 1, 2 or 4: the key's NVS type
} app_config_save_t;

typedef struct {
    QueueHandle_t frame;            // q_frame: slot index, thu_task -> sach_task
    QueueHandle_t free_slots;       // q_free: slot index, sach_task -> thu_task
    app_frame_slot_t *pool;         // APP_FRAME_SLOTS, internal RAM
    QueueHandle_t clean;            // q_clean: dsp_afe_frame_t, PSRAM
    QueueHandle_t dialog;           // q_dialog: app_event_t, PSRAM
    QueueHandle_t cmd;              // q_cmd: device_cmd_t, PSRAM
    QueueHandle_t cmdset;           // q_cmdset: const net_mqtt_commands_t *
    QueueHandle_t activities;       // q_activities: net_mqtt_activities_t *, or NULL
    QueueHandle_t journal;          // q_journal: app_journal_evt_t, or NULL
    QueueHandle_t wants;            // q_wants: app_clips_t *, or NULL
    QueueHandle_t clip;             // q_clip: net_mqtt_clip_chunk_t *, or NULL
    QueueHandle_t enrol;            // q_enrol: net_mqtt_enrol_t *, or NULL
    QueueHandle_t speak;            // q_speak: app_speak_req_t, PSRAM; NULL without a speaker
    QueueHandle_t vision;           // q_vision: app_vision_req_t, PSRAM; NULL without a camera
    QueueHandle_t event_up;         // q_event_up: app_event_t, PSRAM
    QueueHandle_t verify;           // q_verify: verify slot index, nhan_task -> xac_task
    QueueHandle_t verify_free;      // q_verify_free: verify slot index, xac_task -> nhan_task
    QueueHandle_t speaker_requests; // q_spk: app_speaker_request_t, PSRAM
    QueueHandle_t speaker_sets;     // q_spkset: net_mqtt_speakers_t, overwritten
    QueueHandle_t roster;           // q_roster: app_speaker_state_t, overwritten
    StreamBufferHandle_t stream;    // sb_stream, PSRAM; NULL without NET_STREAM_ENABLE
    StreamBufferHandle_t note;      // sb_note: app_note_hop_t, PSRAM; NULL without a camera
    QueueHandle_t note_start;       // q_note: app_note_req_t, PSRAM; NULL without a camera
    QueueHandle_t note_done;        // q_note_done: svc_note_t, PSRAM; NULL without a camera
    QueueHandle_t ack;              // q_ack: ack_t, PSRAM; NULL without a camera
    MessageBufferHandle_t imu_raw;  // sb_imu, PSRAM; NULL without sensors
    MessageBufferHandle_t trk;      // sb_trk, PSRAM; NULL without sensors
    QueueHandle_t ota;              // q_ota: sys_storage_ota_request_t; NULL without OTA
    QueueHandle_t config;           // q_config: app_config_save_t, PSRAM, dieu -> net_task
    QueueHandle_t plan;             // q_plan: sample_plan_t, overwritten; NULL without the page
    QueueHandle_t result;           // q_result: sample_result_t, PSRAM; NULL without the page
    QueueHandle_t sample_done;      // q_web: app_sample_done_t, PSRAM; NULL without the page
    QueueHandle_t wifi;             // q_wifi: app_wifi_req_t, PSRAM; NULL without the page
    QueueHandle_t claim;            // q_claim: claim_offer_t; NULL without the page
    QueueHandle_t signup;           // q_signup: recorder_answer_t; NULL without the page
    QueueHandle_t ticket;           // q_ticket: board_ticket_t, PSRAM, overwritten
    EventGroupHandle_t system;      // eg_system: app_system_bit_t
    app_afe_stats_t *afe_stats;     // s_afe_stats, copied under afe_stats_lock only
    portMUX_TYPE *afe_stats_lock;
} app_wiring_t;

/** Create every queue, fill q_free and q_verify_free with all their slots, and clear the stats.
 *  @ctx task | blocking | once in app_boot, ahead of app_tasks_start
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE on a second call | ESP_ERR_NO_MEM PSRAM refused a queue
 */
esp_err_t app_wiring_init(void);

/** The one set of handles, valid for the life of the device.
 *  @ctx any | non-blocking
 *  @ret NULL until app_wiring_init has returned ESP_OK
 */
const app_wiring_t *app_wiring(void);

#ifdef __cplusplus
}
#endif
