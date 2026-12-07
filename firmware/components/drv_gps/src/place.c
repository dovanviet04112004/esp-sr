#include "drv_gps/place.h"

#include <stdlib.h>
#include <string.h>

#define MS_PER_S 1000
#define WINDOW_MS ((int64_t)GEN_VISION_GPS_WINDOW_S * MS_PER_S)
#define STALE_MS ((int64_t)GEN_VISION_GPS_STALE_S * MS_PER_S)
#define HALVES 2

void drv_gps_place_reset(drv_gps_place_t *place)
{
    memset(place, 0, sizeof(*place));
}

static const drv_gps_place_fix_t *at(const drv_gps_place_t *place, size_t index)
{
    return &place->fixes[(place->first + index) % DRV_GPS_PLACE_FIXES_MAX];
}

static void drop_old(drv_gps_place_t *place, int64_t now_ms)
{
    while (place->count > 0 && now_ms - at(place, 0)->at_ms > WINDOW_MS) {
        place->first = (place->first + 1) % DRV_GPS_PLACE_FIXES_MAX;
        place->count--;
    }
}

bool drv_gps_place_add(drv_gps_place_t *place, const drv_gps_fix_t *fix, int64_t now_ms)
{
    const bool good = fix->has_fix && fix->satellites >= GEN_VISION_GPS_SATELLITES_MIN && fix->has_hdop &&
                      fix->hdop_e1 <= GEN_VISION_GPS_HDOP_E1_MAX;
    drop_old(place, now_ms);
    if (!good) { return false; }
    if (place->count == DRV_GPS_PLACE_FIXES_MAX) {
        place->first = (place->first + 1) % DRV_GPS_PLACE_FIXES_MAX;
        place->count--;
    }
    place->fixes[(place->first + place->count) % DRV_GPS_PLACE_FIXES_MAX] =
        (drv_gps_place_fix_t){.lat_e7 = fix->lat_e7, .lon_e7 = fix->lon_e7, .at_ms = now_ms};
    place->count++;
    return true;
}

static int ascending(const void *a, const void *b)
{
    const int32_t x = *(const int32_t *)a;
    const int32_t y = *(const int32_t *)b;
    return (x > y) - (x < y);
}

static int32_t median(drv_gps_place_t *place, bool longitude)
{
    for (size_t i = 0; i < place->count; ++i) {
        place->scratch[i] = longitude ? at(place, i)->lon_e7 : at(place, i)->lat_e7;
    }
    qsort(place->scratch, place->count, sizeof(place->scratch[0]), ascending);
    const size_t mid = place->count / HALVES;
    if (place->count % HALVES != 0) { return place->scratch[mid]; }
    return (int32_t)(((int64_t)place->scratch[mid - 1] + place->scratch[mid]) / HALVES);
}

bool drv_gps_place_get(drv_gps_place_t *place, int64_t now_ms, int32_t *lat_e7, int32_t *lon_e7)
{
    drop_old(place, now_ms);
    if (place->count < GEN_VISION_GPS_FIXES_MIN || now_ms - at(place, place->count - 1)->at_ms > STALE_MS) {
        return false;
    }
    *lat_e7 = median(place, false);
    *lon_e7 = median(place, true);
    return true;
}
