/** Board C's peripherals beside the camera, gathered onto up/sensors (KEHOACH 3.19).
 *  @ctx do_task after init | never creates a task
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "gen_payload.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    uint32_t boot; // the boot counter, in every report
} svc_sensors_config_t;

typedef struct {
    bool gps; // the UART reader opened
    bool ir;
    bool imu; // answered on the I2C bus
    bool adc;
} svc_sensors_up_t;

/** Open each device; one that fails is logged and left out of the reports.
 *  @ctx app_boot | blocks on the buses | once
 */
void svc_sensors_init(const svc_sensors_config_t *cfg);

/** Which devices svc_sensors_init opened, for the board's hardware report (KEHOACH 10.6).
 *  @ctx any task, after svc_sensors_init | non-blocking | the flags never change after it
 */
svc_sensors_up_t svc_sensors_up(void);

/** One tick of GEN_VISION_SENSORS_PERIOD_MS: read everything, hand a new GPS time to sys_time, report on a
 *  change, the first time included, or when the report is due.
 *  @ctx do_task | blocks on the I2C bus, never on the network
 */
void svc_sensors_step(void);

/** Copy the latest reading, reported or not, for a journal entry.
 *  @ctx any task | non-blocking, a spinlock around one copy
 *  @ret false until the first svc_sensors_step has read
 */
bool svc_sensors_latest(sensors_t *out);

#ifdef __cplusplus
}
#endif
