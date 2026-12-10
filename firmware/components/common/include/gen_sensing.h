// GENERATED FILE - DO NOT EDIT.
// Source: contracts/sensing.yaml
// Regenerate: python3 tools/gen_contracts.py

#pragma once

#include <stddef.h>
#include <stdint.h>

#define GEN_SENSING_PERIOD_MS 1000
#define GEN_SENSING_REPORT_S 10
#define GEN_SENSING_REPORT_MIN_S 3
#define GEN_SENSING_IR_RELEASE_MS 300
#define GEN_SENSING_GPS_SATELLITES_MIN 6
#define GEN_SENSING_GPS_HDOP_E1_MAX 20
#define GEN_SENSING_GPS_STALE_S 30
#define GEN_SENSING_GPS_MOVING_CM_S 100
#define GEN_SENSING_GPS_MOVING_S 10
#define GEN_SENSING_GPS_STILL_S 30
#define GEN_SENSING_GPS_MOVED_M 50
#define GEN_SENSING_GPS_MOVED_S 60
#define GEN_SENSING_GPS_MINUTE_S 60
#define GEN_SENSING_GPS_HOLD_S 10800

#define GEN_SENSING_NAV_TICK_MS 100
#define GEN_SENSING_NAV_REPORT_MOVING_S 3
#define GEN_SENSING_NAV_ATT_ACCEL_TRUST_MG 150
#define GEN_SENSING_NAV_ATT_KP_STILL 2.0
#define GEN_SENSING_NAV_ATT_KP_MOVE 0.2
#define GEN_SENSING_NAV_ATT_KI 0.01
#define GEN_SENSING_NAV_ATT_STILL_GYRO_SD_DPS 0.25
#define GEN_SENSING_NAV_ATT_STILL_MG 5
#define GEN_SENSING_NAV_ATT_STILL_WINDOW_MS 500
#define GEN_SENSING_NAV_ATT_STILL_S 1.0
#define GEN_SENSING_NAV_ATT_BIAS_TAU_S 5
#define GEN_SENSING_NAV_ATT_BIAS_MAX_DPS 20
#define GEN_SENSING_NAV_STEPS_BAND_LOW_HZ 0.5
#define GEN_SENSING_NAV_STEPS_BAND_HIGH_HZ 5.0
#define GEN_SENSING_NAV_STEPS_PEAK_MIN_MG 60
#define GEN_SENSING_NAV_STEPS_PEAK_SHARE 0.35
#define GEN_SENSING_NAV_STEPS_VALLEY_MG 30
#define GEN_SENSING_NAV_STEPS_INTERVAL_MIN_MS 250
#define GEN_SENSING_NAV_STEPS_INTERVAL_MAX_MS 2000
#define GEN_SENSING_NAV_STEPS_NOD_MAX 300
#define GEN_SENSING_NAV_STEPS_ROUGH_MAX_MG 120
#define GEN_SENSING_NAV_STEPS_CONFIRM 4
#define GEN_SENSING_NAV_STEPS_CV_MAX 0.35
#define GEN_SENSING_NAV_STEPS_LEN_BASE_CM 30
#define GEN_SENSING_NAV_STEPS_LEN_PER_HZ_CM 25
#define GEN_SENSING_NAV_STEPS_SCALE_MIN 0.6
#define GEN_SENSING_NAV_STEPS_SCALE_MAX 1.6
#define GEN_SENSING_NAV_MOTION_RUN_HZ 2.4
#define GEN_SENSING_NAV_MOTION_STAND_S 2.0
#define GEN_SENSING_NAV_MOTION_RIDE_CM_S 250
#define GEN_SENSING_NAV_MOTION_RIDE_S 5
#define GEN_SENSING_NAV_MOTION_RIDE_SHARE 0.7
#define GEN_SENSING_NAV_MOTION_RIDE_COURSE_DEG 30
#define GEN_SENSING_NAV_MOTION_STRIDE_MAX_CM 220
#define GEN_SENSING_NAV_MOTION_RIDE_END_S 10
#define GEN_SENSING_NAV_MOTION_MOVE_M 5
#define GEN_SENSING_NAV_MOTION_MOVE_S 10
#define GEN_SENSING_NAV_MOTION_MOVE_CM_S 80
#define GEN_SENSING_NAV_FUSE_ORIGIN_KM 20
#define GEN_SENSING_NAV_FUSE_LAG_MS 3000
#define GEN_SENSING_NAV_FUSE_FIX_LATENCY_MS 300
#define GEN_SENSING_NAV_FUSE_HISTORY_S 10
#define GEN_SENSING_NAV_FUSE_STEP_LEN_SIGMA_PCT 10
#define GEN_SENSING_NAV_FUSE_STEP_DIR_SIGMA_DEG 5
#define GEN_SENSING_NAV_FUSE_SCALE_RW_PCT 1
#define GEN_SENSING_NAV_FUSE_YAW_RW_DPS 0.1
#define GEN_SENSING_NAV_FUSE_YAW_BIAS_RW_DPS 0.002
#define GEN_SENSING_NAV_FUSE_YAW_BIAS_SIGMA0_DPS 3.0
#define GEN_SENSING_NAV_FUSE_YAW_BIAS_STILL_DPS 0.05
#define GEN_SENSING_NAV_FUSE_HEAD_TAU_S 3.0
#define GEN_SENSING_NAV_FUSE_HEAD_SIGMA_DEG 30
#define GEN_SENSING_NAV_FUSE_RIDE_ACCEL_CM_S2 200
#define GEN_SENSING_NAV_FUSE_MOVE_SPEED_CM_S 150
#define GEN_SENSING_NAV_FUSE_STAND_DRIFT_CM_S 5
#define GEN_SENSING_NAV_FUSE_GPS_BIAS_TAU_S 60
#define GEN_SENSING_NAV_FUSE_GPS_BIAS_SIGMA_CM 300
#define GEN_SENSING_NAV_FUSE_GPS_WHITE_CM 150
#define GEN_SENSING_NAV_FUSE_GPS_WHITE_MIN_CM 150
#define GEN_SENSING_NAV_FUSE_ACCURACY_FLOOR_CM 100
#define GEN_SENSING_NAV_FUSE_COURSE_MIN_CM_S 100
#define GEN_SENSING_NAV_FUSE_SPEED_SIGMA_CM_S 40
#define GEN_SENSING_NAV_FUSE_COURSE_SIGMA_MIN_DEG 3
#define GEN_SENSING_NAV_FUSE_COURSE_SIGMA_MAX_DEG 45
#define GEN_SENSING_NAV_FUSE_GATE_CHI2_E1 138
#define GEN_SENSING_NAV_FUSE_GATE1_CHI2_E1 108
#define GEN_SENSING_NAV_FUSE_NIS_ALPHA 0.1
#define GEN_SENSING_NAV_FUSE_NIS_SCALE_MIN 0.25
#define GEN_SENSING_NAV_FUSE_NIS_SCALE_MAX 25
#define GEN_SENSING_NAV_FUSE_FAKE_SPEED_CM_S 20
#define GEN_SENSING_NAV_FUSE_VELOCITY_FIXES 3
#define GEN_SENSING_NAV_FUSE_GAP_YAW_DPS 90
#define GEN_SENSING_NAV_FUSE_CLIP_YAW_DEG 5
#define GEN_SENSING_NAV_FUSE_REINIT_COUNT 5
#define GEN_SENSING_NAV_FUSE_REINIT_S 10
#define GEN_SENSING_NAV_FUSE_LOST_M 100
#define GEN_SENSING_NAV_FUSE_LOST_S 900
#define GEN_SENSING_NAV_FUSE_FUSED_S 5
#define GEN_SENSING_NAV_FUSE_ALT_SIGMA_FACTOR_E1 20
#define GEN_SENSING_NAV_FUSE_CLIMB_STAND_CM_S 2
#define GEN_SENSING_NAV_FUSE_CLIMB_WALK_CM_S 30
#define GEN_SENSING_NAV_FUSE_CLIMB_RUN_CM_S 50
#define GEN_SENSING_NAV_FUSE_CLIMB_RIDE_CM_S 100
#define GEN_SENSING_NAV_FUSE_CLIMB_MOVE_CM_S 50
#define GEN_SENSING_NAV_FUSE_CLIMB_LOST_CM_S 100
#define GEN_SENSING_NAV_CAMERA_AXIS {0.0f, 0.0f, 1.0f}
#define GEN_SENSING_NAV_CAMERA_UP {0.0f, -1.0f, 0.0f}
#define GEN_SENSING_NAV_CAMERA_PITCH_MAX_DEG 60
#define GEN_SENSING_NAV_CAMERA_AZIMUTH_SIGMA_MAX_DEG 30
#define GEN_SENSING_NAV_IMU_RATE_HZ 100
#define GEN_SENSING_NAV_IMU_LOWPASS_HZ 41
#define GEN_SENSING_NAV_IMU_ACCEL_RANGE_G 8
#define GEN_SENSING_NAV_IMU_GYRO_RANGE_DPS 1000
#define GEN_SENSING_NAV_IMU_DRAIN_MS 50
#define GEN_SENSING_NAV_IMU_FIFO_BYTES 512
#define GEN_SENSING_NAV_IMU_BATCH_MAX 40
#define GEN_SENSING_NAV_IMU_BUFFER_BYTES 16384
#define GEN_SENSING_NAV_IMU_FAIL_S 2
#define GEN_SENSING_NAV_IMU_PERIOD_TAU_S 30
#define GEN_SENSING_NAV_IMU_TEMP_S 1
#define GEN_SENSING_NAV_LOG_MAX_S 7200
#define GEN_SENSING_NAV_LOG_FILE_S 600
#define GEN_SENSING_NAV_LOG_FOLDER "NAV"
#define GEN_SENSING_NAV_LOG_PENDING "NAV/PND"
#define GEN_SENSING_NAV_LOG_MAGIC 0x564e5253u // "SRNV" little-endian
#define GEN_SENSING_NAV_LOG_VERSION 1
#define GEN_SENSING_NAV_LOG_HEADER_BYTES 32
#define GEN_SENSING_NAV_LOG_RECORD_BYTES 4
#define GEN_SENSING_NAV_LOG_IMU_BYTES 16
#define GEN_SENSING_NAV_LOG_NMEA_BYTES 8
#define GEN_SENSING_NAV_LOG_EVENT_BYTES 24
#define GEN_SENSING_NAV_LOG_TEMP_BYTES 16
#define GEN_SENSING_NAV_LOG_TYPE_IMU 1
#define GEN_SENSING_NAV_LOG_TYPE_NMEA 2
#define GEN_SENSING_NAV_LOG_TYPE_EVENT 3
#define GEN_SENSING_NAV_LOG_TYPE_TEMP 4
#define GEN_SENSING_NAV_LOG_IMU_FLAG_GAP 1
#define GEN_SENSING_NAV_LOG_EVENT_CAPTURE 1
#define GEN_SENSING_NAV_LOG_EVENT_START 2
#define GEN_SENSING_NAV_LOG_EVENT_STOP 3
#define GEN_SENSING_NAV_LOG_EVENT_IMU_LOST 4
#define GEN_SENSING_NAV_LOG_EVENT_IMU_BACK 5
#define GEN_SENSING_NAV_LOG_EVENT_OVERFLOW 6
#define GEN_SENSING_NAV_LOG_EVENT_DROPPED 7
#define GEN_SENSING_NAV_FILE_NAV 1
#define GEN_SENSING_NAV_FILE_TRACK 2
#define GEN_SENSING_NAV_TRK_BUFFER_BYTES 24576

typedef struct {
    uint32_t magic;
    uint16_t version;
    uint16_t header_bytes;
    uint32_t boot;
    uint32_t file_seq;
    uint64_t start_us;
    uint16_t accel_lsb_per_g;
    uint16_t gyro_lsb_per_dps_e1;
    uint16_t rate_hz;
    uint16_t flags;
} gen_sensing_nav_header_t;

_Static_assert(sizeof(gen_sensing_nav_header_t) == GEN_SENSING_NAV_LOG_HEADER_BYTES, "gen_sensing_nav_header_t size");
_Static_assert(offsetof(gen_sensing_nav_header_t, magic) == 0, "gen_sensing_nav_header_t magic");
_Static_assert(offsetof(gen_sensing_nav_header_t, version) == 4, "gen_sensing_nav_header_t version");
_Static_assert(offsetof(gen_sensing_nav_header_t, header_bytes) == 6, "gen_sensing_nav_header_t header_bytes");
_Static_assert(offsetof(gen_sensing_nav_header_t, boot) == 8, "gen_sensing_nav_header_t boot");
_Static_assert(offsetof(gen_sensing_nav_header_t, file_seq) == 12, "gen_sensing_nav_header_t file_seq");
_Static_assert(offsetof(gen_sensing_nav_header_t, start_us) == 16, "gen_sensing_nav_header_t start_us");
_Static_assert(offsetof(gen_sensing_nav_header_t, accel_lsb_per_g) == 24, "gen_sensing_nav_header_t accel_lsb_per_g");
_Static_assert(offsetof(gen_sensing_nav_header_t, gyro_lsb_per_dps_e1) == 26, "gen_sensing_nav_header_t gyro_lsb_per_dps_e1");
_Static_assert(offsetof(gen_sensing_nav_header_t, rate_hz) == 28, "gen_sensing_nav_header_t rate_hz");
_Static_assert(offsetof(gen_sensing_nav_header_t, flags) == 30, "gen_sensing_nav_header_t flags");

typedef struct {
    uint8_t type;
    uint8_t flags;
    uint16_t bytes;
} gen_sensing_nav_record_t;

_Static_assert(sizeof(gen_sensing_nav_record_t) == GEN_SENSING_NAV_LOG_RECORD_BYTES, "gen_sensing_nav_record_t size");
_Static_assert(offsetof(gen_sensing_nav_record_t, type) == 0, "gen_sensing_nav_record_t type");
_Static_assert(offsetof(gen_sensing_nav_record_t, flags) == 1, "gen_sensing_nav_record_t flags");
_Static_assert(offsetof(gen_sensing_nav_record_t, bytes) == 2, "gen_sensing_nav_record_t bytes");

typedef struct {
    uint64_t t_us;
    uint32_t period_us;
    uint16_t count;
    uint16_t flags;
} gen_sensing_nav_imu_t;

_Static_assert(sizeof(gen_sensing_nav_imu_t) == GEN_SENSING_NAV_LOG_IMU_BYTES, "gen_sensing_nav_imu_t size");
_Static_assert(offsetof(gen_sensing_nav_imu_t, t_us) == 0, "gen_sensing_nav_imu_t t_us");
_Static_assert(offsetof(gen_sensing_nav_imu_t, period_us) == 8, "gen_sensing_nav_imu_t period_us");
_Static_assert(offsetof(gen_sensing_nav_imu_t, count) == 12, "gen_sensing_nav_imu_t count");
_Static_assert(offsetof(gen_sensing_nav_imu_t, flags) == 14, "gen_sensing_nav_imu_t flags");

typedef struct {
    uint64_t t_us;
} gen_sensing_nav_nmea_t;

_Static_assert(sizeof(gen_sensing_nav_nmea_t) == GEN_SENSING_NAV_LOG_NMEA_BYTES, "gen_sensing_nav_nmea_t size");
_Static_assert(offsetof(gen_sensing_nav_nmea_t, t_us) == 0, "gen_sensing_nav_nmea_t t_us");

typedef struct {
    uint64_t t_us;
    uint16_t code;
    uint16_t pad;
    uint32_t a;
    uint32_t b;
    uint32_t c;
} gen_sensing_nav_event_t;

_Static_assert(sizeof(gen_sensing_nav_event_t) == GEN_SENSING_NAV_LOG_EVENT_BYTES, "gen_sensing_nav_event_t size");
_Static_assert(offsetof(gen_sensing_nav_event_t, t_us) == 0, "gen_sensing_nav_event_t t_us");
_Static_assert(offsetof(gen_sensing_nav_event_t, code) == 8, "gen_sensing_nav_event_t code");
_Static_assert(offsetof(gen_sensing_nav_event_t, pad) == 10, "gen_sensing_nav_event_t pad");
_Static_assert(offsetof(gen_sensing_nav_event_t, a) == 12, "gen_sensing_nav_event_t a");
_Static_assert(offsetof(gen_sensing_nav_event_t, b) == 16, "gen_sensing_nav_event_t b");
_Static_assert(offsetof(gen_sensing_nav_event_t, c) == 20, "gen_sensing_nav_event_t c");

typedef struct {
    uint64_t t_us;
    int16_t temp_ce1;
    uint16_t pad;
    uint32_t pad2;
} gen_sensing_nav_temp_t;

_Static_assert(sizeof(gen_sensing_nav_temp_t) == GEN_SENSING_NAV_LOG_TEMP_BYTES, "gen_sensing_nav_temp_t size");
_Static_assert(offsetof(gen_sensing_nav_temp_t, t_us) == 0, "gen_sensing_nav_temp_t t_us");
_Static_assert(offsetof(gen_sensing_nav_temp_t, temp_ce1) == 8, "gen_sensing_nav_temp_t temp_ce1");
_Static_assert(offsetof(gen_sensing_nav_temp_t, pad) == 10, "gen_sensing_nav_temp_t pad");
_Static_assert(offsetof(gen_sensing_nav_temp_t, pad2) == 12, "gen_sensing_nav_temp_t pad2");

#define GEN_SENSING_NAV_TRACK_MOVING_S 5
#define GEN_SENSING_NAV_TRACK_STILL_S 60
#define GEN_SENSING_NAV_TRACK_FILE_S 600
#define GEN_SENSING_NAV_TRACK_LINK_POINTS 10
#define GEN_SENSING_NAV_TRACK_RESERVE_BYTES 2048
#define GEN_SENSING_NAV_TRACK_FOLDER "TRK"
#define GEN_SENSING_NAV_TRACK_PENDING "TRK/PND"
#define GEN_SENSING_NAV_TRACK_OPEN "TRK/OPN"
#define GEN_SENSING_NAV_TRACK_MAGIC 0x4b545253u // "SRTK" little-endian
#define GEN_SENSING_NAV_TRACK_VERSION 1
#define GEN_SENSING_NAV_TRACK_HEADER_BYTES 24
#define GEN_SENSING_NAV_TRACK_POINT_BYTES 40
#define GEN_SENSING_NAV_TRACK_STOP_BYTES 32
#define GEN_SENSING_NAV_TRACK_TYPE_POINT 1
#define GEN_SENSING_NAV_TRACK_TYPE_STOP 2
#define GEN_SENSING_NAV_TRACK_MOTION_STILL 0
#define GEN_SENSING_NAV_TRACK_MOTION_STAND 1
#define GEN_SENSING_NAV_TRACK_MOTION_WALK 2
#define GEN_SENSING_NAV_TRACK_MOTION_RUN 3
#define GEN_SENSING_NAV_TRACK_MOTION_RIDE 4
#define GEN_SENSING_NAV_TRACK_MOTION_MOVE 5
#define GEN_SENSING_NAV_TRACK_MOTION_LOST 255
#define GEN_SENSING_NAV_TRACK_SOURCE_FUSED 0
#define GEN_SENSING_NAV_TRACK_SOURCE_STEPS 1
#define GEN_SENSING_NAV_TRACK_SOURCE_GPS 2
#define GEN_SENSING_NAV_TRACK_FLAG_MOVING 1
#define GEN_SENSING_NAV_TRACK_FLAG_ALT 2

typedef struct {
    uint32_t magic;
    uint16_t version;
    uint16_t header_bytes;
    uint32_t boot;
    uint32_t file_seq;
    uint64_t start_us;
} gen_sensing_track_header_t;

_Static_assert(sizeof(gen_sensing_track_header_t) == GEN_SENSING_NAV_TRACK_HEADER_BYTES, "gen_sensing_track_header_t size");
_Static_assert(offsetof(gen_sensing_track_header_t, magic) == 0, "gen_sensing_track_header_t magic");
_Static_assert(offsetof(gen_sensing_track_header_t, version) == 4, "gen_sensing_track_header_t version");
_Static_assert(offsetof(gen_sensing_track_header_t, header_bytes) == 6, "gen_sensing_track_header_t header_bytes");
_Static_assert(offsetof(gen_sensing_track_header_t, boot) == 8, "gen_sensing_track_header_t boot");
_Static_assert(offsetof(gen_sensing_track_header_t, file_seq) == 12, "gen_sensing_track_header_t file_seq");
_Static_assert(offsetof(gen_sensing_track_header_t, start_us) == 16, "gen_sensing_track_header_t start_us");

typedef struct {
    uint64_t t_us;
    uint64_t utc_ms;
    int32_t lat_e7;
    int32_t lon_e7;
    uint32_t accuracy_dm;
    int32_t alt_dm;
    uint32_t steps;
    uint8_t motion;
    uint8_t source;
    uint8_t flags;
    uint8_t pad;
} gen_sensing_track_point_t;

_Static_assert(sizeof(gen_sensing_track_point_t) == GEN_SENSING_NAV_TRACK_POINT_BYTES, "gen_sensing_track_point_t size");
_Static_assert(offsetof(gen_sensing_track_point_t, t_us) == 0, "gen_sensing_track_point_t t_us");
_Static_assert(offsetof(gen_sensing_track_point_t, utc_ms) == 8, "gen_sensing_track_point_t utc_ms");
_Static_assert(offsetof(gen_sensing_track_point_t, lat_e7) == 16, "gen_sensing_track_point_t lat_e7");
_Static_assert(offsetof(gen_sensing_track_point_t, lon_e7) == 20, "gen_sensing_track_point_t lon_e7");
_Static_assert(offsetof(gen_sensing_track_point_t, accuracy_dm) == 24, "gen_sensing_track_point_t accuracy_dm");
_Static_assert(offsetof(gen_sensing_track_point_t, alt_dm) == 28, "gen_sensing_track_point_t alt_dm");
_Static_assert(offsetof(gen_sensing_track_point_t, steps) == 32, "gen_sensing_track_point_t steps");
_Static_assert(offsetof(gen_sensing_track_point_t, motion) == 36, "gen_sensing_track_point_t motion");
_Static_assert(offsetof(gen_sensing_track_point_t, source) == 37, "gen_sensing_track_point_t source");
_Static_assert(offsetof(gen_sensing_track_point_t, flags) == 38, "gen_sensing_track_point_t flags");
_Static_assert(offsetof(gen_sensing_track_point_t, pad) == 39, "gen_sensing_track_point_t pad");

typedef struct {
    uint64_t start_utc_ms;
    uint64_t end_utc_ms;
    int32_t lat_e7;
    int32_t lon_e7;
    uint32_t accuracy_dm;
    uint32_t pad;
} gen_sensing_track_stop_t;

_Static_assert(sizeof(gen_sensing_track_stop_t) == GEN_SENSING_NAV_TRACK_STOP_BYTES, "gen_sensing_track_stop_t size");
_Static_assert(offsetof(gen_sensing_track_stop_t, start_utc_ms) == 0, "gen_sensing_track_stop_t start_utc_ms");
_Static_assert(offsetof(gen_sensing_track_stop_t, end_utc_ms) == 8, "gen_sensing_track_stop_t end_utc_ms");
_Static_assert(offsetof(gen_sensing_track_stop_t, lat_e7) == 16, "gen_sensing_track_stop_t lat_e7");
_Static_assert(offsetof(gen_sensing_track_stop_t, lon_e7) == 20, "gen_sensing_track_stop_t lon_e7");
_Static_assert(offsetof(gen_sensing_track_stop_t, accuracy_dm) == 24, "gen_sensing_track_stop_t accuracy_dm");
_Static_assert(offsetof(gen_sensing_track_stop_t, pad) == 28, "gen_sensing_track_stop_t pad");
