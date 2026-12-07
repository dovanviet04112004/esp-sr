/** Board C's position from its GPS fixes: kept by quality, reported as each axis's median over a window
 *  (KEHOACH 3.19). No OS under it; the caller owns the state.
 *  @ctx one task | non-blocking | the caller owns the state, ~6 KB
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "drv_gps/nmea.h"
#include "gen_vision.h"

#ifdef __cplusplus
extern "C" {
#endif

#define DRV_GPS_PLACE_FIXES_MAX GEN_VISION_GPS_WINDOW_S // one RMC a second fills the window

typedef struct {
    int32_t lat_e7;
    int32_t lon_e7;
    int64_t at_ms;
} drv_gps_place_fix_t;

typedef struct {
    drv_gps_place_fix_t fixes[DRV_GPS_PLACE_FIXES_MAX]; // a ring, fixes[first] the oldest
    size_t first;
    size_t count;
    int32_t scratch[DRV_GPS_PLACE_FIXES_MAX];
} drv_gps_place_t;

/** Forget every fix.
 *  @ctx one task | non-blocking
 */
void drv_gps_place_reset(drv_gps_place_t *place);

/** Keep a new RMC's fix when the latest GGA's satellites and HDOP pass; call once per new RMC.
 *  @ctx one task | non-blocking
 *  @param now_ms a monotonic clock, the same one drv_gps_place_get is given
 *  @ret true when it keeps the fix
 */
bool drv_gps_place_add(drv_gps_place_t *place, const drv_gps_fix_t *fix, int64_t now_ms);

/** The position: each axis's median over the fixes kept in the window.
 *  @ctx one task | non-blocking, sorts up to DRV_GPS_PLACE_FIXES_MAX values twice
 *  @ret false with fewer than GEN_VISION_GPS_FIXES_MIN fixes kept, or none for GEN_VISION_GPS_STALE_S
 */
bool drv_gps_place_get(drv_gps_place_t *place, int64_t now_ms, int32_t *lat_e7, int32_t *lon_e7);

#ifdef __cplusplus
}
#endif
