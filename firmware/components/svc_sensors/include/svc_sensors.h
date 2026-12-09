/** Board C's peripherals beside the camera, gathered onto up/sensors, and the raw log of the IMU and GPS for
 *  positioning (KEHOACH 3.19, 3.20).
 *  @ctx dong_task, do_task and vet_task after init, each its own call | never creates a task
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "freertos/FreeRTOS.h"
#include "freertos/message_buffer.h"
#include "gen_payload.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    uint32_t boot;              // the boot counter, in every report
    MessageBufferHandle_t raw;  // sb_imu: IMU batches, sentences, dong to do
    MessageBufferHandle_t card; // sb_trk: do_task's raw log records to vet_task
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

/** One drain of GEN_SENSING_NAV_IMU_DRAIN_MS: the IMU's FIFO and the GPS UART into sb_imu, each sample and
 *  sentence timed; each second also the IMU's temperature and one ADC step.
 *  @ctx dong_task | blocks on the I2C bus, a few ms; never waits on sb_imu
 */
void svc_sensors_drain(void);

/** One tick of GEN_SENSING_NAV_TICK_MS: read sb_imu's batches and sentences into dsp_nav, hand a new GPS time
 *  to sys_time, feed the raw log when asked; each second read the infrared and report on a change of state,
 *  the first time included, or when the report is due, sooner while the wearer moves (KEHOACH 3.20).
 *  @ctx do_task | never blocks on the card, the buses or sb_trk
 */
void svc_sensors_step(void);

/** Write what sb_trk holds into the track's and the raw log's files on the card, waiting up to wait_ms for
 *  it; mark each closed file pending for svc_outbox, and the track files a power cut left open
 * (KEHOACH 3.20).
 *  @ctx vet_task | blocks on the card, up to drv_sd's 10 s
 */
void svc_sensors_store(uint32_t wait_ms);

/** Skip the IMU's drains for seconds, 0 to drain again: a dead IMU on a board whose IMU is soldered on
 * (KEHOACH 3.20).
 *  @ctx any task | non-blocking; dong_task skips from its next drain
 */
void svc_sensors_imu_pause(uint32_t seconds);

/** Ask for the raw log for seconds, at most GEN_SENSING_NAV_LOG_MAX_S, or stop it with 0 (KEHOACH 3.20).
 *  @ctx any task | non-blocking; do_task acts on it at its next tick
 */
void svc_sensors_nav_log(uint32_t seconds);

/** Hold the place at a capture's shutter for its record, and note the shutter in the raw log when it runs.
 *  @ctx any task | non-blocking, spinlocks; a fifth shutter in one tick misses the raw log
 *  @param at_us esp_timer at the shutter
 */
void svc_sensors_shutter(uint32_t boot, uint32_t capture_seq, int64_t at_us);

/** Copy the latest reading, reported or not, its place swapped for the one svc_sensors_shutter held at
 *  shutter_us: lagged with the GPS fixes after it once nav.fuse.lag_ms has passed (KEHOACH 3.20).
 *  @ctx any task | non-blocking, two spinlocks around one copy each
 *  @ret false until do_task made its first reading
 */
bool svc_sensors_reading_at(int64_t shutter_us, sensors_t *out);

#ifdef __cplusplus
}
#endif
