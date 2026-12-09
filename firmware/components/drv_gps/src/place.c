#include "drv_gps/place.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

#define MS_PER_S 1000
#define STALE_MS ((int64_t)GEN_SENSING_GPS_STALE_S * MS_PER_S)
#define STILL_MS ((int64_t)GEN_SENSING_GPS_STILL_S * MS_PER_S)
#define MOVED_MS ((int64_t)GEN_SENSING_GPS_MOVED_S * MS_PER_S)
#define MINUTE_MS ((int64_t)GEN_SENSING_GPS_MINUTE_S * MS_PER_S)
#define HALVES 2
#define NONE_MS (-1)
#define M_PER_E7_LAT 0.0110574f         // 110 574 m a degree of latitude
#define M_PER_E7_LON_EQUATOR 0.0111320f // 111 320 m a degree of longitude at the equator
#define PI_F 3.14159265f
#define DEGREES_PER_HALF_TURN 180.0f
#define E7 1e7f
#define RAD_PER_E7 (PI_F / DEGREES_PER_HALF_TURN / E7)

_Static_assert(GEN_SENSING_GPS_MOVING_S <= DRV_GPS_PLACE_SCRATCH_MAX,
               "the speed median sorts in the same scratch");

void drv_gps_place_reset(drv_gps_place_t *place)
{
    memset(place, 0, sizeof(*place));
    place->away_since_ms = NONE_MS;
    place->slow_since_ms = NONE_MS;
}

static float metres_between(drv_gps_place_point_t a, drv_gps_place_point_t b)
{
    const float north_m = (float)((int64_t)a.lat_e7 - b.lat_e7) * M_PER_E7_LAT;
    const float east_m =
        (float)((int64_t)a.lon_e7 - b.lon_e7) * M_PER_E7_LON_EQUATOR * cosf((float)b.lat_e7 * RAD_PER_E7);
    return sqrtf(north_m * north_m + east_m * east_m);
}

static int ascending(const void *a, const void *b)
{
    const int32_t x = *(const int32_t *)a;
    const int32_t y = *(const int32_t *)b;
    return (x > y) - (x < y);
}

static int32_t median_of(int32_t *values, size_t count)
{
    qsort(values, count, sizeof(values[0]), ascending);
    const size_t mid = count / HALVES;
    if (count % HALVES != 0) { return values[mid]; }
    return (int32_t)(((int64_t)values[mid - 1] + values[mid]) / HALVES);
}

static drv_gps_place_point_t median_point(drv_gps_place_t *place, const drv_gps_place_point_t *points,
                                          size_t first, size_t count, size_t capacity)
{
    drv_gps_place_point_t out;
    for (size_t i = 0; i < count; ++i) {
        place->scratch[i] = points[(first + i) % capacity].lat_e7;
    }
    out.lat_e7 = median_of(place->scratch, count);
    for (size_t i = 0; i < count; ++i) {
        place->scratch[i] = points[(first + i) % capacity].lon_e7;
    }
    out.lon_e7 = median_of(place->scratch, count);
    return out;
}

static void forget_hold(drv_gps_place_t *place)
{
    place->has_held = false;
    place->minute_count = 0;
    place->minutes_first = 0;
    place->minutes_count = 0;
}

static void close_minute(drv_gps_place_t *place)
{
    const drv_gps_place_point_t minute =
        median_point(place, place->minute, 0, place->minute_count, DRV_GPS_PLACE_MINUTE_FIXES_MAX);
    if (place->minutes_count == DRV_GPS_PLACE_MINUTES_MAX) {
        place->minutes_first = (place->minutes_first + 1) % DRV_GPS_PLACE_MINUTES_MAX;
        place->minutes_count--;
    }
    place->minutes[(place->minutes_first + place->minutes_count) % DRV_GPS_PLACE_MINUTES_MAX] = minute;
    place->minutes_count++;
    place->minute_count = 0;
    place->held = median_point(place, place->minutes, place->minutes_first, place->minutes_count,
                               DRV_GPS_PLACE_MINUTES_MAX);
}

static void hold(drv_gps_place_t *place, drv_gps_place_point_t point, int64_t now_ms)
{
    if (!place->has_held) {
        place->has_held = true;
        place->held_since_ms = now_ms;
    }
    const bool minute_over =
        place->minute_count == DRV_GPS_PLACE_MINUTE_FIXES_MAX || now_ms - place->minute_since_ms >= MINUTE_MS;
    if (place->minute_count > 0 && minute_over) { close_minute(place); }
    if (place->minute_count == 0) { place->minute_since_ms = now_ms; }
    place->minute[place->minute_count++] = point;
    // The open minute's median until a minute closes, then the place moves once a minute (KEHOACH 3.19).
    if (place->minutes_count == 0) {
        place->held =
            median_point(place, place->minute, 0, place->minute_count, DRV_GPS_PLACE_MINUTE_FIXES_MAX);
    }
}

static void note_speed(drv_gps_place_t *place, const drv_gps_fix_t *fix)
{
    if (!fix->has_speed) { return; }
    place->speeds_cm_s[place->speeds_next] = fix->speed_cm_s;
    place->speeds_next = (place->speeds_next + 1) % GEN_SENSING_GPS_MOVING_S;
}

// Slots no speed has filled yet hold the 0 of the reset, so they count as slow.
static bool at_walking_pace(drv_gps_place_t *place)
{
    for (size_t i = 0; i < GEN_SENSING_GPS_MOVING_S; ++i) {
        place->scratch[i] = place->speeds_cm_s[i];
    }
    // A spike or a short multipath drift moves single speeds, not their median (KEHOACH 3.19).
    return median_of(place->scratch, GEN_SENSING_GPS_MOVING_S) >= GEN_SENSING_GPS_MOVING_CM_S;
}

static void start_moving(drv_gps_place_t *place, bool fast, int64_t now_ms)
{
    place->moving = true;
    place->slow_since_ms = fast ? NONE_MS : now_ms;
    forget_hold(place);
}

static void start_standing(drv_gps_place_t *place)
{
    place->moving = false;
    place->away_since_ms = NONE_MS;
}

bool drv_gps_place_add(drv_gps_place_t *place, const drv_gps_fix_t *fix, int64_t now_ms)
{
    const bool good = fix->has_fix && fix->satellites >= GEN_SENSING_GPS_SATELLITES_MIN && fix->has_hdop &&
                      fix->hdop_e1 <= GEN_SENSING_GPS_HDOP_E1_MAX;
    if (!good) { return false; }
    const drv_gps_place_point_t point = {.lat_e7 = fix->lat_e7, .lon_e7 = fix->lon_e7};
    note_speed(place, fix);
    const bool fast = at_walking_pace(place);
    place->has_kept = true;
    place->kept_ms = now_ms;
    place->latest = point;
    if (place->moving) {
        if (fast) {
            place->slow_since_ms = NONE_MS;
        } else if (place->slow_since_ms == NONE_MS) {
            place->slow_since_ms = now_ms;
        }
        if (place->slow_since_ms == NONE_MS || now_ms - place->slow_since_ms < STILL_MS) { return true; }
        start_standing(place);
        hold(place, point, now_ms);
        return true;
    }
    const bool away = place->has_held && metres_between(point, place->held) > GEN_SENSING_GPS_MOVED_M;
    if (!away) {
        place->away_since_ms = NONE_MS;
    } else if (place->away_since_ms == NONE_MS) {
        place->away_since_ms = now_ms;
    }
    const bool moved = place->away_since_ms != NONE_MS && now_ms - place->away_since_ms >= MOVED_MS;
    // At a window the receiver reports walking pace while its fix only drifts metres, so speed needs distance
    // too.
    if ((fast && away) || moved) {
        start_moving(place, fast, now_ms);
        return true;
    }
    hold(place, point, now_ms);
    return true;
}

bool drv_gps_place_get(const drv_gps_place_t *place, int64_t now_ms, drv_gps_place_report_t *report)
{
    if (!place->has_kept || now_ms - place->kept_ms > STALE_MS) { return false; }
    const bool held = !place->moving && place->has_held;
    const drv_gps_place_point_t point = held ? place->held : place->latest;
    *report = (drv_gps_place_report_t){
        .lat_e7 = point.lat_e7,
        .lon_e7 = point.lon_e7,
        .moving = place->moving,
        .still_s = held ? (uint32_t)((now_ms - place->held_since_ms) / MS_PER_S) : 0,
    };
    return true;
}
