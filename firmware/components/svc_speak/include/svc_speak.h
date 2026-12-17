/** noi_task's work: what goes out of the speaker (KEHOACH 3.19).
 *  @ctx noi_task after init | one request at a time
 */
#pragma once

#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef esp_err_t (*svc_speak_read_t)(const char *path, size_t offset, uint8_t *data, size_t bytes,
                                      size_t *got);

typedef struct {
    QueueHandle_t requests; // q_speak: app_speak_req_t
    svc_speak_read_t read;  // drv_sd_read on board C; NULL refuses clips
} svc_speak_config_t;

/** Keep the queue this service serves.
 *  @ctx app_boot | non-blocking | once
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG
 */
esp_err_t svc_speak_init(const svc_speak_config_t *cfg);

/** Scale every sound from the next block on to percent of full level, past 100 kept at 100 (KEHOACH 7.3).
 *  @ctx any | non-blocking, one atomic store
 */
void svc_speak_set_volume(uint8_t percent);

/** The volume in use, percent of full, for heartbeat.
 *  @ctx any | non-blocking
 */
uint8_t svc_speak_volume(void);

/** Wait a while for one request and play it: a clip, a 16 kHz mono 16-bit WAV read through cfg.read, or the
 * request's tone when it has no clip or the card has not got it whole.
 *  @ctx noi_task | blocking, as long as the sound; a clip up to 4 s is held in PSRAM meanwhile | loop on it
 */
void svc_speak_step(void);

#ifdef __cplusplus
}
#endif
