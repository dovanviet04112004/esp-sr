/** The static task table of KEHOACH 5.2: the only place a task is created.
 *  @ctx task | blocking | core, priority and stack of every task come from that table
 */
#pragma once

#include <stdint.h>

#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/stream_buffer.h"

#ifdef __cplusplus
extern "C" {
#endif

/** Create every task of the table, pinned, on static stacks, and log the table.
 *  @ctx task | blocking | once, after app_boot; noi_task only with APP_SOUND_ENABLE
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE wiring not up or already started
 */
esp_err_t app_tasks_start(void);

/** Log how many stack bytes each task has never touched.
 *  @ctx task | non-blocking
 */
void app_tasks_log_watermarks(void);

/** Have thu_task take a hop of sb_feed into every microphone channel of each frame in place of the
 * microphones, zeros where it runs short; NULL gives the microphones back (KEHOACH 5.6).
 *  @ctx task | non-blocking | the caller owns feed: it lets go and waits three frames, then deletes it
 */
void app_tasks_feed_from(StreamBufferHandle_t feed);

/** Hops thu_task found sb_feed short of since app_tasks_feed_from last handed one out.
 *  @ctx any | non-blocking
 */
uint32_t app_tasks_feed_short(void);

#ifdef __cplusplus
}
#endif
