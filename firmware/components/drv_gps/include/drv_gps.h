/** The GPS of board C: UART1 receive only. dong_task cuts what arrives into timed sentences, do_task reads
 *  them into the latest fix and UTC time (KEHOACH 3.19, 3.20).
 *  @ctx dong_task and do_task after init, each its own half | never creates a task
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "drv_gps/nmea.h"
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

/** Install UART1 on the GPS pin.
 *  @ctx app_boot | blocking | once
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE a second call | the UART driver's error
 */
esp_err_t drv_gps_init(void);

/** One sentence cut from the UART, NUL-terminated, ended at heard_us on esp_timer. */
typedef void (*drv_gps_each_t)(void *ctx, const char *line, size_t bytes, int64_t heard_us);

/** Read what arrived and hand each whole sentence to each, timed as the read less the bytes heard after it;
 *  nothing is parsed here.
 *  @ctx dong_task | non-blocking | line lives until each returns
 */
void drv_gps_drain(drv_gps_each_t each, void *ctx);

/** Read one sentence drv_gps_drain cut into the fix drv_gps_fix gives; an RMC with a time takes heard_us.
 *  @ctx do_task | non-blocking
 *  @ret true when it passed its checksum
 */
bool drv_gps_take(const char *line, size_t bytes, int64_t heard_us);

/** Give the latest fix; has_time starts over after each call, so it means an RMC with a time came since the
 *  last one, which ended at utc_heard_us.
 *  @ctx do_task | non-blocking
 */
void drv_gps_fix(drv_gps_fix_t *fix);

#ifdef __cplusplus
}
#endif
