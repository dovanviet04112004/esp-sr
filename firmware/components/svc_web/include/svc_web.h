/** The board's own page (KEHOACH 10.7): esp_http_server serves it, one WebSocket carries web_state out and
 *  web_action in; a take of the board's work goes into q_vision as a journal entry does, Wi-Fi asks go to
 *  net_task, settings go to dieu_task as SET_CONFIG, and the settings password guards all but Thu and Dừng.
 *  While the board's own Wi-Fi is up it answers DNS for every name and sends unknown paths to the page.
 *  @ctx svc_web_init in net_task, svc_web_step in trang_task; the handlers run in the httpd task
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/queue.h"

#ifdef __cplusplus
extern "C" {
#endif

#define SVC_WEB_PIN_MAX 999999 // six digits; 0 is no PIN
#define SVC_WEB_HEADSETS_MAX 8
#define SVC_WEB_HEADSET_NAME_BYTES 32

typedef enum {
    SVC_WEB_VOLUME = 0, // speak/volume, percent; the page sets nothing else
} svc_web_setting_t;

typedef struct {
    uint8_t volume_percent;
    uint8_t volume_min_percent;
} svc_web_settings_t;

typedef esp_err_t (*svc_web_read_t)(const char *path, size_t offset, uint8_t *data, size_t bytes,
                                    size_t *got);

typedef struct {
    uint8_t address[6]; // most significant byte first
    char name[SVC_WEB_HEADSET_NAME_BYTES + 1];
    bool paired;
    bool connected;
    bool connecting;         // a link the person asked for
    bool failed;             // the last such link did not come
    uint8_t battery_percent; // 0 when the headset tells none
} svc_web_headset_device_t;

typedef struct {
    bool searching;
    uint8_t count;
    svc_web_headset_device_t devices[SVC_WEB_HEADSETS_MAX];
} svc_web_headset_t;

typedef struct {
    QueueHandle_t vision;      // q_vision: app_vision_req_t; NULL: cannot record
    EventGroupHandle_t system; // eg_system: MQTT_OK, NOTE_ON, NOTE_STOP
    QueueHandle_t plan;        // q_plan: sample_plan_t, overwritten
    QueueHandle_t result;      // q_result: sample_result_t
    QueueHandle_t done;        // q_web: app_sample_done_t
    QueueHandle_t speak;       // q_speak: app_speak_req_t; NULL without a speaker
    QueueHandle_t wifi;        // q_wifi: app_wifi_req_t for net_task
    QueueHandle_t cmd;         // q_cmd: device_cmd_t, the page's SET_CONFIG for dieu_task
    QueueHandle_t claim;       // q_claim: claim_offer_t, overwritten
    QueueHandle_t signup;      // q_signup: recorder_answer_t, overwritten
    QueueHandle_t bt;          // q_bt: app_bt_req_t; NULL without Bluetooth
    QueueHandle_t speakers;    // q_spk: app_speaker_request_t, or NULL
    QueueHandle_t roster;      // q_roster: app_speaker_state_t, peeked, or NULL
    svc_web_read_t read;       // drv_sd_read on a card board; NULL: no passages
    const char *device_id;     // copied: the page's title
    const char *fw;            // copied: status
    uint32_t pin;              // 0 until the web sets one
    svc_web_settings_t settings;
} svc_web_config_t;

/** Take the page's buffers from PSRAM and start the server on port 80, its stack in PSRAM.
 *  @ctx net_task, ahead of any address | blocking briefly | once
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG | ESP_ERR_INVALID_STATE a second call | ESP_ERR_NO_MEM | httpd's
 */
esp_err_t svc_web_init(const svc_web_config_t *cfg);

/** Take what came on the queues and the note bits, answer DNS while the own Wi-Fi is up, and push
 *  web_state to the page when a part moved, and every 5 s.
 *  @ctx trang_task | blocking up to 200 ms, 20 ms while the own Wi-Fi is up | loop on it
 */
void svc_web_step(void);

/** Open sessions with pin from now on, ending the sessions of the old one; the pin it holds changes nothing.
 *  @ctx any | non-blocking, m_web up to 100 ms
 */
void svc_web_set_pin(uint32_t pin);

/** The value a setting runs with now, once dieu_task applied it, for the page to show.
 *  @ctx any | non-blocking, m_web up to 100 ms
 */
void svc_web_note_setting(svc_web_setting_t setting, uint16_t value);

/** The Bluetooth devices the board knows and whether it searches, for the page; the first call makes the
 *  page show its Bluetooth row.
 *  @ctx any | non-blocking, m_web up to 100 ms | headset copied
 */
void svc_web_note_headset(const svc_web_headset_t *headset);

#ifdef __cplusplus
}
#endif
