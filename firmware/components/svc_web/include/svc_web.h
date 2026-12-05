/** The board's own page (KEHOACH 10.7): esp_http_server serves it, one WebSocket carries web_state out and
 * web_action in with no password, a take of the board's work goes into q_vision as a journal entry does, and
 * the settings password (web/pin) opens a session for the settings.
 *  @ctx svc_web_init at boot, svc_web_step in trang_task; the handlers run in the httpd task
 */
#pragma once

#include <stdint.h>

#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/queue.h"

#ifdef __cplusplus
extern "C" {
#endif

#define SVC_WEB_PIN_MAX 999999 // six digits; 0 is no PIN

typedef struct {
    QueueHandle_t vision;      // q_vision: app_vision_req_t of a take
    EventGroupHandle_t system; // eg_system: MQTT_OK, NOTE_ON, NOTE_STOP
    QueueHandle_t plan;        // q_plan: sample_plan_t, overwritten
    QueueHandle_t result;      // q_result: sample_result_t
    QueueHandle_t done;        // q_web: app_sample_done_t
    QueueHandle_t speak;       // q_speak: app_speak_req_t; NULL without a speaker
    const char *device_id;     // copied: the page's title
    uint32_t pin;              // 0 until the web sets one
} svc_web_config_t;

/** Take the page's buffers from PSRAM and start the server on port 80, its stack in PSRAM.
 *  @ctx net_task, once the board has an address | blocking briefly | once
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG | ESP_ERR_INVALID_STATE a second call | ESP_ERR_NO_MEM | the server's
 * error
 */
esp_err_t svc_web_init(const svc_web_config_t *cfg);

/** Take what came on q_plan, q_result, q_web and the note bits, and push web_state to the page when it
 * differs.
 *  @ctx trang_task | blocking up to 200 ms | loop on it
 */
void svc_web_step(void);

/** Open sessions with pin from now on, ending the sessions of the old one.
 *  @ctx any | non-blocking, m_web up to 100 ms
 */
void svc_web_set_pin(uint32_t pin);

#ifdef __cplusplus
}
#endif
