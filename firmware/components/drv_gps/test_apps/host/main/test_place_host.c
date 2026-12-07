#include <assert.h>
#include <stdio.h>

#include "drv_gps/place.h"

#define MS_PER_S 1000
#define NEAR_E7 100 // about 1 m in latitude

static drv_gps_place_t s_place;

static drv_gps_fix_t good_fix(int32_t lat_e7, int32_t lon_e7)
{
    return (drv_gps_fix_t){.has_fix = true,
                           .lat_e7 = lat_e7,
                           .lon_e7 = lon_e7,
                           .satellites = GEN_VISION_GPS_SATELLITES_MIN,
                           .has_hdop = true,
                           .hdop_e1 = GEN_VISION_GPS_HDOP_E1_MAX};
}

static void add_every_second(int64_t from_s, int count, int32_t lat_e7, int32_t lon_e7)
{
    for (int i = 0; i < count; ++i) {
        const drv_gps_fix_t fix = good_fix(lat_e7, lon_e7);
        assert(drv_gps_place_add(&s_place, &fix, (from_s + i) * MS_PER_S));
    }
}

static void test_a_poor_fix_is_not_kept(void)
{
    drv_gps_place_reset(&s_place);
    drv_gps_fix_t fix = good_fix(105000000, 210000000);
    fix.satellites = GEN_VISION_GPS_SATELLITES_MIN - 1;
    assert(!drv_gps_place_add(&s_place, &fix, 0));
    fix = good_fix(105000000, 210000000);
    fix.hdop_e1 = GEN_VISION_GPS_HDOP_E1_MAX + 1;
    assert(!drv_gps_place_add(&s_place, &fix, 0));
    fix = good_fix(105000000, 210000000);
    fix.has_hdop = false;
    assert(!drv_gps_place_add(&s_place, &fix, 0));
    fix = good_fix(105000000, 210000000);
    fix.has_fix = false;
    assert(!drv_gps_place_add(&s_place, &fix, 0));
    assert(s_place.count == 0);
}

static void test_too_few_fixes_give_no_position(void)
{
    drv_gps_place_reset(&s_place);
    int32_t lat = 0, lon = 0;
    add_every_second(0, GEN_VISION_GPS_FIXES_MIN - 1, 105000000, 210000000);
    assert(!drv_gps_place_get(&s_place, (GEN_VISION_GPS_FIXES_MIN - 1) * MS_PER_S, &lat, &lon));
    add_every_second(GEN_VISION_GPS_FIXES_MIN - 1, 1, 105000000, 210000000);
    assert(drv_gps_place_get(&s_place, GEN_VISION_GPS_FIXES_MIN * MS_PER_S, &lat, &lon));
    assert(lat == 105000000 && lon == 210000000);
}

// The median's reason to be: one fix 1 km off moves a mean by tens of metres and the median not at all.
static void test_a_jump_does_not_move_the_position(void)
{
    drv_gps_place_reset(&s_place);
    add_every_second(0, 20, 105000000, 210000000);
    add_every_second(20, 1, 105000000 + 1000 * NEAR_E7, 210000000);
    int32_t lat = 0, lon = 0;
    assert(drv_gps_place_get(&s_place, 21 * MS_PER_S, &lat, &lon));
    assert(lat == 105000000 && lon == 210000000);
}

static void test_the_median_of_an_even_count_lies_between(void)
{
    drv_gps_place_reset(&s_place);
    add_every_second(0, 3, 105000000, 210000000);
    add_every_second(3, 3, 105000000 + 2 * NEAR_E7, 210000000 - 2 * NEAR_E7);
    int32_t lat = 0, lon = 0;
    assert(drv_gps_place_get(&s_place, 6 * MS_PER_S, &lat, &lon));
    assert(lat == 105000000 + NEAR_E7 && lon == 210000000 - NEAR_E7);
}

static void test_no_fix_kept_lately_gives_no_position(void)
{
    drv_gps_place_reset(&s_place);
    add_every_second(0, 10, 105000000, 210000000);
    int32_t lat = 0, lon = 0;
    assert(drv_gps_place_get(&s_place, (9 + GEN_VISION_GPS_STALE_S) * MS_PER_S, &lat, &lon));
    assert(!drv_gps_place_get(&s_place, (10 + GEN_VISION_GPS_STALE_S) * MS_PER_S, &lat, &lon));
}

static void test_a_moved_board_wins_after_half_the_window(void)
{
    drv_gps_place_reset(&s_place);
    const int window = GEN_VISION_GPS_WINDOW_S;
    add_every_second(0, window, 105000000, 210000000);
    add_every_second(window, window / 2 + 1, 106000000, 211000000);
    int32_t lat = 0, lon = 0;
    assert(drv_gps_place_get(&s_place, (window + window / 2) * MS_PER_S, &lat, &lon));
    assert(lat == 106000000 && lon == 211000000);
    assert(s_place.count <= DRV_GPS_PLACE_FIXES_MAX);
}

static void test_fixes_past_the_window_leave(void)
{
    drv_gps_place_reset(&s_place);
    add_every_second(0, 10, 105000000, 210000000);
    const drv_gps_fix_t fix = good_fix(105000000, 210000000);
    assert(drv_gps_place_add(&s_place, &fix, (GEN_VISION_GPS_WINDOW_S + 20) * MS_PER_S));
    assert(s_place.count == 1);
}

void test_place(void)
{
    test_a_poor_fix_is_not_kept();
    test_too_few_fixes_give_no_position();
    test_a_jump_does_not_move_the_position();
    test_the_median_of_an_even_count_lies_between();
    test_no_fix_kept_lately_gives_no_position();
    test_a_moved_board_wins_after_half_the_window();
    test_fixes_past_the_window_leave();
    printf("drv_gps place: 7 tests passed\n");
}
