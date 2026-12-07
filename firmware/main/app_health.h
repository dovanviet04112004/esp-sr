#pragma once

#include <stdbool.h>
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

/** Note the vision image as KEHOACH 3.18 names it: vis-<CRC-32 of its STORAGE_VISION_HEADER_BYTES header>.
 *  @ctx task | non-blocking | once in app_boot; header stays the caller's
 */
void app_health_note_vision(const uint8_t *header);

/** The status fields of this boot besides state and fw: chip, board, models, vision, last update's result.
 *  @ctx task | blocking on NVS, takes m_storage
 */
void app_health_status(status_t *out);

/** Note whether the camera or the SD card came up at boot, for the hardware report (KEHOACH 10.6).
 *  @ctx app_boot | non-blocking | while the drivers open, ahead of net_task's report
 */
void app_health_note_part(const char *kind, bool up);

/** The board's hardware report: chip, board, flash, PSRAM, each part with its model and whether its driver
 * came up, and every pin of app_config.h.
 *  @ctx net_task, once app_boot is done | non-blocking | out is the caller's, built once and kept as is
 */
void app_health_hardware(hardware_t *out);

/** The heartbeat's health fields: chip, board, models, vision, chip temperature, reset reason, core load.
 *  @ctx gui_task only | non-blocking | core load is the share since the previous call
 */
void app_health_fill(heartbeat_t *hb);
