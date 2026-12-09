/** Board C's place from its GPS fixes alone (KEHOACH 3.19): held as a median of minute medians while the
 * board stands, followed fix by fix while it moves. No OS under it; the caller owns the state.
 *  @ctx one task | non-blocking | the caller owns the state, ~3 KB
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "drv_gps/nmea.h"
#include "gen_sensing.h"

#ifdef __cplusplus
extern "C" {
#endif

#define DRV_GPS_PLACE_MINUTE_FIXES_MAX GEN_SENSING_GPS_MINUTE_S // one RMC a second fills a minute
#define DRV_GPS_PLACE_MINUTES_MAX (GEN_SENSING_GPS_HOLD_S / GEN_SENSING_GPS_MINUTE_S)
#define DRV_GPS_PLACE_SCRATCH_MAX                                                                            \
    (DRV_GPS_PLACE_MINUTES_MAX > DRV_GPS_PLACE_MINUTE_FIXES_MAX ? DRV_GPS_PLACE_MINUTES_MAX                  \
                                                                : DRV_GPS_PLACE_MINUTE_FIXES_MAX)

typedef struct {
    int32_t lat_e7;
    int32_t lon_e7;
} drv_gps_place_point_t;

typedef struct {
    bool moving;
    bool has_kept;
    int64_t kept_ms;                                // when the latest kept fix came
    drv_gps_place_point_t latest;                   // that fix
    uint16_t speeds_cm_s[GEN_SENSING_GPS_MOVING_S]; // a ring of the latest kept speeds
    size_t speeds_next;
    int64_t away_since_ms; // standing: first kept fix of a run past moved_m, or -1
    int64_t slow_since_ms; // moving: first kept fix of a slow run, or -1
    bool has_held;
    int64_t held_since_ms; // standing: when the hold began
    drv_gps_place_point_t held;
    drv_gps_place_point_t minute[DRV_GPS_PLACE_MINUTE_FIXES_MAX];
    size_t minute_count;
    int64_t minute_since_ms;
    drv_gps_place_point_t
        minutes[DRV_GPS_PLACE_MINUTES_MAX]; // a ring of minute medians, minutes[first] the oldest
    size_t minutes_first;
    size_t minutes_count;
    int32_t scratch[DRV_GPS_PLACE_SCRATCH_MAX];
} drv_gps_place_t;

typedef struct {
    int32_t lat_e7;
    int32_t lon_e7;
    bool moving;
    uint32_t still_s; // how long the place has been held; 0 while moving
} drv_gps_place_report_t;

/** Forget every fix and stand, as at boot.
 *  @ctx one task | non-blocking
 */
void drv_gps_place_reset(drv_gps_place_t *place);

/** Keep a new RMC's fix when the latest GGA's satellites and HDOP pass, and move between standing and moving.
 *  @ctx one task | non-blocking, sorts up to DRV_GPS_PLACE_SCRATCH_MAX values twice
 *  @param now_ms a monotonic clock, the same one drv_gps_place_get is given; call once per new RMC
 *  @ret true when it keeps the fix
 */
bool drv_gps_place_add(drv_gps_place_t *place, const drv_gps_fix_t *fix, int64_t now_ms);

/** The place to report: the held one while standing, the latest kept fix while moving.
 *  @ctx one task | non-blocking
 *  @ret false until a fix is kept, or with none kept for GEN_SENSING_GPS_STALE_S
 */
bool drv_gps_place_get(const drv_gps_place_t *place, int64_t now_ms, drv_gps_place_report_t *report);

#ifdef __cplusplus
}
#endif
