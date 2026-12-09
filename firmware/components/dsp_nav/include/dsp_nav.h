/** The helmet camera's place from its MPU-6500 and GPS (KEHOACH 3.20): attitude, steps and motion state, a
 * nine-state EKF trailing by a set lag, the place now, a capture's place from the history, and closed stops.
 * Pure: the caller owns the workspace and every call; srpipe.dsp.nav is the reference it matches on
 * contracts/golden/nav.
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    DSP_NAV_STILL = 0,
    DSP_NAV_STAND = 1,
    DSP_NAV_WALK = 2,
    DSP_NAV_RUN = 3,
    DSP_NAV_RIDE = 4,
    DSP_NAV_MOVE = 5,
    DSP_NAV_LOST = 255, // no IMU sample for nav.imu.fail_s
} dsp_nav_motion_t;

typedef struct {
    int64_t t_us; // the fix's epoch on esp_timer
    int32_t lat_e7;
    int32_t lon_e7;
    uint16_t hdop_e1;
    uint8_t satellites;
    bool has_speed;
    uint16_t speed_cm_s;
    bool has_course;
    uint16_t course_de1; // tenths of a degree clockwise from north
    bool has_alt;
    int32_t alt_dm;
} dsp_nav_fix_t;

typedef struct {
    int64_t t_us;
    bool has_fix;
    int32_t lat_e7;
    int32_t lon_e7;
    float accuracy_m; // 68 % radius; meaningless without has_fix
    bool fused;       // a kept fix within nav.fuse.fused_s
    dsp_nav_motion_t motion;
    uint32_t steps; // since dsp_nav_init
    float still_s;  // time resting so far; < 0 when moving
    float course_deg;
    float course_acc_deg; // < 0: no course known
    float pitch_deg;
    float roll_deg;
    float azimuth_deg;
    float azimuth_acc_deg; // < 0: no azimuth to report
    float alt_m;
    float alt_acc_m; // < 0: no altitude known
} dsp_nav_place_t;

typedef struct {
    int64_t start_us;
    int64_t end_us;
    dsp_nav_place_t place; // the lagged place as the stop ended
} dsp_nav_stop_t;

typedef struct dsp_nav_s dsp_nav_t;

/** Bytes dsp_nav_init needs, history rings and event queue included.
 *  @ctx any | non-blocking
 */
size_t dsp_nav_workspace_bytes(void);

/** Build the filter in mem for a chip of these scales: nothing placed, no heading, the board still.
 *  @ctx task | non-blocking | caller owns mem, at least dsp_nav_workspace_bytes()
 *  @param gyro_lsb_per_dps_e1 counts per deg/s times 10, as the raw log's header keeps it
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG | ESP_ERR_INVALID_SIZE
 */
esp_err_t dsp_nav_init(dsp_nav_t **out, uint16_t accel_lsb_per_g, uint16_t gyro_lsb_per_dps_e1, void *mem,
                       size_t bytes);

/** Take one sample of the chip's counts at its time; gap_before when samples went missing just ahead of it.
 *  @ctx one task | non-blocking | same task as every other call
 */
void dsp_nav_feed_imu(dsp_nav_t *nav, int64_t t_us, const int16_t accel[3], const int16_t gyro[3],
                      bool gap_before);

/** Tick on without a sample: call every nav.tick_ms while no sample came for nav.imu.fail_s.
 *  @ctx one task | non-blocking
 */
void dsp_nav_imu_lost(dsp_nav_t *nav, int64_t t_us);

/** Take one RMC with a fix that passed the GPS gates of KEHOACH 3.19, as soon as it is heard.
 *  @ctx one task | non-blocking
 */
void dsp_nav_feed_fix(dsp_nav_t *nav, const dsp_nav_fix_t *fix);

/** The place now: the lagged state moved on by the newer ticks and steps.
 *  @ctx one task | non-blocking | about 30 ticks of the EKF replayed
 */
void dsp_nav_get(dsp_nav_t *nav, int64_t now_us, dsp_nav_place_t *out);

/** The place "now" of the newest tick, as dsp_nav_get gave it then, without replaying anything.
 *  @ctx one task | non-blocking
 *  @ret false until the first tick
 */
bool dsp_nav_latest(const dsp_nav_t *nav, dsp_nav_place_t *out);

/** The place at t_us from the lagged history once t_us is past the lag, else from the history of "now".
 *  @ctx one task | non-blocking
 *  @ret false while the history holds nothing
 */
bool dsp_nav_place_at(const dsp_nav_t *nav, int64_t t_us, dsp_nav_place_t *out);

/** The oldest stop closed and not yet taken; each comes once.
 *  @ctx one task | non-blocking
 *  @ret false when none waits
 */
bool dsp_nav_take_stop(dsp_nav_t *nav, dsp_nav_stop_t *out);

/** Settle every event into the filter and close a stop still open: the end of a replayed log.
 *  @ctx one task | non-blocking
 */
void dsp_nav_finish(dsp_nav_t *nav, int64_t t_us);

#ifdef __cplusplus
}
#endif
