/** The board's voice on its card (KEHOACH 3.22): which clips its sets name, the missing ones asked for chunk
 * by chunk from the server, the ones nobody names deleted; and the enrolment passages (KEHOACH 10.18).
 *  @ctx nhin_task after init | between captures, one short step a call
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"

#ifdef __cplusplus
extern "C" {
#endif

#define SVC_VOICE_PATH_BYTES 20 // VOX/1A2B3C4D.WAV and its NUL

typedef struct {
    QueueHandle_t wants;  // q_wants: app_clips_t *, freed here
    QueueHandle_t chunks; // q_clip: net_mqtt_clip_chunk_t *, freed here
    QueueHandle_t enrol;  // q_enrol: net_mqtt_enrol_t *, freed here; or NULL
} svc_voice_config_t;

/** Keep the queues and take one chunk's block of PSRAM.
 *  @ctx app_boot | non-blocking | once, after drv_sd
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG | ESP_ERR_NO_MEM: no clip is ever fetched
 */
esp_err_t svc_voice_init(const svc_voice_config_t *cfg);

/** Take a new list in, read the folder once for it, then fetch the clips still missing, an ask or an answer a
 * call.
 *  @ctx nhin_task | blocking on the card, tens of ms | call it again within the ms it returns
 */
uint32_t svc_voice_step(void);

/** How many of the clips the sets name are on the card, for the heartbeat.
 *  @ctx any | non-blocking, one atomic load
 */
void svc_voice_count(uint16_t *held, uint16_t *wanted);

/** Whether every clip of this list is on the card, or the board has no card to keep any on.
 *  @ctx any | non-blocking, one atomic load
 *  @param list the number the list went out with
 */
bool svc_voice_whole(uint16_t list);

/** Where a clip lies on the card, there or not yet; "" for clip 0.
 *  @ctx any | non-blocking | path SVC_VOICE_PATH_BYTES long
 */
void svc_voice_path(uint32_t clip, char *path);

#ifdef __cplusplus
}
#endif
