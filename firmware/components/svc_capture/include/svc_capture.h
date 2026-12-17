/** One capture of "chụp ảnh" or "ghi nhật ký": svc_vision's picture and boxes, svc_note's voice note, a
 * sample the board's page asked for, or a step of a guided entry; then the record svc_outbox sends and keeps
 * (KEHOACH 3.19, 3.22).
 *  @ctx nhin_task after init | one capture at a time
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "gen_payload.h"
#include "svc_vision.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    QueueHandle_t speak;  // q_speak: app_speak_req_t; NULL without a speaker
    QueueHandle_t events; // q_event_up: app_event_t, a sample's SAMPLE_FAIL
    QueueHandle_t done;   // q_web: app_sample_done_t; NULL without the board's page
    QueueHandle_t entry;  // q_journal: app_journal_evt_t; NULL without
    uint32_t boot;        // the record's and the card's
    bool (*sensors)(int64_t shutter_us, sensors_t *out); // reading, place at the shutter
    void (*shutter)(uint32_t boot, uint32_t capture_seq,
                    int64_t at_us); // told at each capture's start; may be NULL
} svc_capture_config_t;

/** Keep the configuration and take room for one record from PSRAM.
 *  @ctx app_boot | non-blocking | once
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG | ESP_ERR_NO_MEM: captures then leave no record
 */
esp_err_t svc_capture_init(const svc_capture_config_t *cfg);

/** Carry out the capture svc_vision_step handed out, then send and keep its record.
 *  @ctx nhin_task, from svc_vision_step to svc_vision_done | blocking, ~8 s, a journal note.max_s more; a
 *       sample its seconds and the sending
 */
void svc_capture_keep(const svc_vision_capture_t *capture);

#ifdef __cplusplus
}
#endif
