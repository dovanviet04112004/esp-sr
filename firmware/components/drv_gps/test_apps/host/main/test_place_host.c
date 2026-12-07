#include <assert.h>
#include <stdio.h>

#include "drv_gps/place.h"

#define MS_PER_S 1000
#define LAT 209737000
#define LON 1058421000
#define E7_PER_20_M 1809  // 20 m of latitude, inside moved_m
#define E7_PER_100_M 9044 // 100 m of latitude, past moved_m
#define E7_PER_1_KM 90437
#define E7_PER_1_M 90
#define FAST_CM_S GEN_VISION_GPS_MOVING_CM_S
#define SLOW_CM_S 10
#define SPIKE_CM_S 301 // board C's top speed standing at a window
#define DRIFT_CM_S (GEN_VISION_GPS_MOVING_CM_S - 3)
#define NO_SPEED (-1)

static drv_gps_place_t s_place;

static drv_gps_fix_t fix_at(int32_t lat_e7, int32_t lon_e7, int speed_cm_s)
{
    return (drv_gps_fix_t){.has_fix = true,
                           .lat_e7 = lat_e7,
                           .lon_e7 = lon_e7,
                           .satellites = GEN_VISION_GPS_SATELLITES_MIN,
                           .has_hdop = true,
                           .hdop_e1 = GEN_VISION_GPS_HDOP_E1_MAX,
                           .has_speed = speed_cm_s != NO_SPEED,
                           .speed_cm_s = speed_cm_s == NO_SPEED ? 0 : (uint16_t)speed_cm_s};
}

static void add_every_second(int64_t from_s, int count, int32_t lat_e7, int32_t lon_e7, int speed_cm_s)
{
    for (int i = 0; i < count; ++i) {
        const drv_gps_fix_t fix = fix_at(lat_e7, lon_e7, speed_cm_s);
        assert(drv_gps_place_add(&s_place, &fix, (from_s + i) * MS_PER_S));
    }
}

static drv_gps_place_report_t report_at(int64_t at_s)
{
    drv_gps_place_report_t report;
    assert(drv_gps_place_get(&s_place, at_s * MS_PER_S, &report));
    return report;
}

static bool stands_at(drv_gps_place_report_t report, int32_t lat_e7, int32_t lon_e7)
{
    return !report.moving && report.lat_e7 == lat_e7 && report.lon_e7 == lon_e7;
}

static void test_a_poor_fix_is_not_kept(void)
{
    drv_gps_place_reset(&s_place);
    drv_gps_fix_t fix = fix_at(LAT, LON, SLOW_CM_S);
    fix.satellites = GEN_VISION_GPS_SATELLITES_MIN - 1;
    assert(!drv_gps_place_add(&s_place, &fix, 0));
    fix = fix_at(LAT, LON, SLOW_CM_S);
    fix.hdop_e1 = GEN_VISION_GPS_HDOP_E1_MAX + 1;
    assert(!drv_gps_place_add(&s_place, &fix, 0));
    fix = fix_at(LAT, LON, SLOW_CM_S);
    fix.has_hdop = false;
    assert(!drv_gps_place_add(&s_place, &fix, 0));
    fix = fix_at(LAT, LON, SLOW_CM_S);
    fix.has_fix = false;
    assert(!drv_gps_place_add(&s_place, &fix, 0));
    drv_gps_place_report_t report;
    assert(!drv_gps_place_get(&s_place, 0, &report));
}

static void test_a_board_stands_from_its_first_fix(void)
{
    drv_gps_place_reset(&s_place);
    add_every_second(100, 1, LAT, LON, SLOW_CM_S);
    assert(stands_at(report_at(100), LAT, LON) && report_at(100).still_s == 0);
    add_every_second(101, 9, LAT, LON, SLOW_CM_S);
    assert(report_at(109).still_s == 9);
}

// The median's reason to be: one fix 1 km off moves a mean by tens of metres and the median not at all.
static void test_a_jump_does_not_move_a_standing_place(void)
{
    drv_gps_place_reset(&s_place);
    add_every_second(0, 20, LAT, LON, SLOW_CM_S);
    add_every_second(20, 1, LAT + E7_PER_1_KM, LON, SLOW_CM_S);
    assert(stands_at(report_at(21), LAT, LON));
}

static void test_the_median_of_an_even_count_lies_between(void)
{
    drv_gps_place_reset(&s_place);
    add_every_second(0, 3, LAT, LON, SLOW_CM_S);
    add_every_second(3, 3, LAT + 2 * E7_PER_20_M, LON, SLOW_CM_S);
    assert(stands_at(report_at(6), LAT + E7_PER_20_M, LON));
}

static void test_the_place_follows_most_minutes_and_moves_once_a_minute(void)
{
    drv_gps_place_reset(&s_place);
    const int minute = GEN_VISION_GPS_MINUTE_S;
    add_every_second(0, 3 * minute, LAT, LON, SLOW_CM_S);
    add_every_second(3 * minute, 2 * minute, LAT + E7_PER_20_M, LON, SLOW_CM_S);
    add_every_second(5 * minute, 1, LAT + E7_PER_20_M, LON, SLOW_CM_S);
    assert(stands_at(report_at(5 * minute), LAT, LON));
    // Negative control: the open minute alone does not move the place, its close does.
    add_every_second(5 * minute + 1, minute - 1, LAT + E7_PER_20_M, LON, SLOW_CM_S);
    assert(stands_at(report_at(6 * minute - 1), LAT, LON));
    add_every_second(6 * minute, minute + 1, LAT + E7_PER_20_M, LON, SLOW_CM_S);
    assert(stands_at(report_at(7 * minute), LAT + E7_PER_20_M, LON));
    assert(report_at(7 * minute).still_s == (uint32_t)(7 * minute));
}

static void test_a_median_at_walking_pace_starts_moving_and_each_fix_is_reported(void)
{
    drv_gps_place_reset(&s_place);
    add_every_second(0, 120, LAT, LON, SLOW_CM_S);
    // Negative control: a steady drift just under the threshold, as the window gave, leaves it standing.
    add_every_second(120, 60, LAT, LON, DRIFT_CM_S);
    assert(stands_at(report_at(179), LAT, LON));
    add_every_second(180, 60, LAT, LON, SLOW_CM_S);
    // Negative controls: a spike, then fewer than half of each moving_s speeds fast, leave it standing.
    add_every_second(240, 1, LAT, LON, SPIKE_CM_S);
    const int cycles = 6;
    for (int i = 0; i < cycles * GEN_VISION_GPS_MOVING_S; ++i) {
        const bool fast = i % GEN_VISION_GPS_MOVING_S < GEN_VISION_GPS_MOVING_S / 2 - 1;
        add_every_second(241 + i, 1, LAT, LON, fast ? FAST_CM_S : SLOW_CM_S);
    }
    const int from_s = 241 + cycles * GEN_VISION_GPS_MOVING_S;
    assert(stands_at(report_at(from_s - 1), LAT, LON));
    for (int i = 0; i < GEN_VISION_GPS_MOVING_S; ++i) {
        add_every_second(from_s + i, 1, LAT + i * E7_PER_1_M, LON, FAST_CM_S);
        if (i < GEN_VISION_GPS_MOVING_S / 2 - 1) { assert(!report_at(from_s + i).moving); }
    }
    const drv_gps_place_report_t moving = report_at(from_s + GEN_VISION_GPS_MOVING_S - 1);
    assert(moving.moving && moving.still_s == 0);
    assert(moving.lat_e7 == LAT + (GEN_VISION_GPS_MOVING_S - 1) * E7_PER_1_M);
    add_every_second(from_s + GEN_VISION_GPS_MOVING_S, 1, LAT + E7_PER_1_KM, LON, FAST_CM_S);
    assert(report_at(from_s + GEN_VISION_GPS_MOVING_S).lat_e7 == LAT + E7_PER_1_KM);
}

static void test_standing_again_starts_a_fresh_hold_where_the_board_stopped(void)
{
    drv_gps_place_reset(&s_place);
    add_every_second(0, 600, LAT, LON, SLOW_CM_S);
    add_every_second(600, GEN_VISION_GPS_MOVING_S, LAT + E7_PER_100_M, LON, FAST_CM_S);
    assert(report_at(600 + GEN_VISION_GPS_MOVING_S - 1).moving);
    const int stop_s = 600 + GEN_VISION_GPS_MOVING_S;
    // The median of moving_s speeds turns slow with the slow ones in half of them.
    const int turn_s = stop_s + (GEN_VISION_GPS_MOVING_S + 1) / 2 - 1;
    add_every_second(stop_s, turn_s - stop_s + GEN_VISION_GPS_STILL_S, LAT + E7_PER_1_KM, LON, SLOW_CM_S);
    // Negative control: one second short of still_s after the turn the board still moves.
    assert(report_at(turn_s + GEN_VISION_GPS_STILL_S - 1).moving);
    add_every_second(turn_s + GEN_VISION_GPS_STILL_S, 1, LAT + E7_PER_1_KM, LON, SLOW_CM_S);
    const drv_gps_place_report_t stopped = report_at(turn_s + GEN_VISION_GPS_STILL_S);
    assert(stands_at(stopped, LAT + E7_PER_1_KM, LON) && stopped.still_s == 0);
}

static void test_a_board_moved_without_speed_is_found_by_distance(void)
{
    drv_gps_place_reset(&s_place);
    add_every_second(0, 120, LAT, LON, NO_SPEED);
    // Negative control: one fix back near the place restarts the run beyond moved_m.
    add_every_second(120, GEN_VISION_GPS_MOVED_S - 1, LAT + E7_PER_100_M, LON, NO_SPEED);
    add_every_second(120 + GEN_VISION_GPS_MOVED_S - 1, 1, LAT, LON, NO_SPEED);
    const int away_s = 120 + GEN_VISION_GPS_MOVED_S;
    add_every_second(away_s, GEN_VISION_GPS_MOVED_S, LAT + E7_PER_100_M, LON, NO_SPEED);
    assert(stands_at(report_at(away_s + GEN_VISION_GPS_MOVED_S - 1), LAT, LON));
    add_every_second(away_s + GEN_VISION_GPS_MOVED_S, 1, LAT + E7_PER_100_M, LON, NO_SPEED);
    assert(report_at(away_s + GEN_VISION_GPS_MOVED_S).moving);
    const int stop_s = away_s + GEN_VISION_GPS_MOVED_S;
    add_every_second(stop_s + 1, GEN_VISION_GPS_STILL_S, LAT + E7_PER_100_M, LON, NO_SPEED);
    assert(stands_at(report_at(stop_s + GEN_VISION_GPS_STILL_S), LAT + E7_PER_100_M, LON));
}

static void test_no_fix_kept_lately_gives_no_position_and_keeps_the_hold(void)
{
    drv_gps_place_reset(&s_place);
    add_every_second(0, 10, LAT, LON, SLOW_CM_S);
    assert(report_at(9 + GEN_VISION_GPS_STALE_S).still_s == 9 + GEN_VISION_GPS_STALE_S);
    drv_gps_place_report_t report;
    assert(!drv_gps_place_get(&s_place, (10 + GEN_VISION_GPS_STALE_S) * MS_PER_S, &report));
    add_every_second(600, 1, LAT + E7_PER_1_KM, LON, SLOW_CM_S);
    assert(stands_at(report_at(600), LAT, LON) && report_at(600).still_s == 600);
}

static void test_the_hold_keeps_only_the_newest_minutes(void)
{
    drv_gps_place_reset(&s_place);
    const int minute = GEN_VISION_GPS_MINUTE_S;
    add_every_second(0, 100 * minute, LAT, LON, SLOW_CM_S);
    const int later_s = 100 * minute;
    add_every_second(later_s, (DRV_GPS_PLACE_MINUTES_MAX + 1) * minute, LAT + E7_PER_20_M, LON, SLOW_CM_S);
    assert(s_place.minutes_count == DRV_GPS_PLACE_MINUTES_MAX);
    assert(
        stands_at(report_at(later_s + (DRV_GPS_PLACE_MINUTES_MAX + 1) * minute - 1), LAT + E7_PER_20_M, LON));
}

void test_place(void)
{
    test_a_poor_fix_is_not_kept();
    test_a_board_stands_from_its_first_fix();
    test_a_jump_does_not_move_a_standing_place();
    test_the_median_of_an_even_count_lies_between();
    test_the_place_follows_most_minutes_and_moves_once_a_minute();
    test_a_median_at_walking_pace_starts_moving_and_each_fix_is_reported();
    test_standing_again_starts_a_fresh_hold_where_the_board_stopped();
    test_a_board_moved_without_speed_is_found_by_distance();
    test_no_fix_kept_lately_gives_no_position_and_keeps_the_hold();
    test_the_hold_keeps_only_the_newest_minutes();
    printf("drv_gps place: 10 tests passed\n");
}
