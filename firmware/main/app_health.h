#pragma once

#include <stdint.h>

#include "gen_payload.h"

/** Install the chip's temperature sensor and note why the chip last reset.
 *  @ctx task | blocking | once in app_boot, ahead of app_tasks_start
 */
void app_health_init(void);

/** Note the models image as KEHOACH 10.10 names it: img-<CRC-32 of its STORAGE_MODEL_HEADER_BYTES header>.
 *  @ctx task | non-blocking | once in app_boot; header stays the caller's
 */
void app_health_note_models(const uint8_t *header);

/** The status fields of this boot besides state and fw: chip, board, models, the last update's result.
 *  @ctx task | blocking on NVS, takes m_storage
 */
void app_health_status(status_t *out);

/** The heartbeat's health fields: chip, board, models, chip temperature, reset reason, each core's load.
 *  @ctx gui_task only | non-blocking | core load is the share since the previous call
 */
void app_health_fill(heartbeat_t *hb);
