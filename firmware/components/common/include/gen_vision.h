// GENERATED FILE - DO NOT EDIT.
// Source: contracts/vision.yaml
// Regenerate: python3 tools/gen_contracts.py

#pragma once

#include <stddef.h>
#include <stdint.h>

#define GEN_VISION_COMMAND_PHOTO "chup_anh"
#define GEN_VISION_COMMAND_JOURNAL "ghi_nhat_ki"
#define GEN_VISION_FULL_WIDTH 2560
#define GEN_VISION_FULL_HEIGHT 1920
#define GEN_VISION_FULL_FRAME_SIZE FRAMESIZE_QSXGA
#define GEN_VISION_FULL_JPEG_QUALITY 12
#define GEN_VISION_FULL_SETTLE_QUALITY 50
#define GEN_VISION_FULL_QUALITY_STEPS 7
#define GEN_VISION_FULL_QUALITY_LADDER {12, 16, 20, 25, 32, 40, 50}
#define GEN_VISION_FULL_SIZE_EXPONENT 0.9f
#define GEN_VISION_FULL_FILL_MAX 0.8f
#define GEN_VISION_XCLK_HZ 20000000
#define GEN_VISION_SETTLE_FRAMES_MIN 4
#define GEN_VISION_SETTLE_FRAMES_MAX 30
#define GEN_VISION_STILL_FRAMES 3
#define GEN_VISION_STILL_GAIN_RATIO 0.15f
#define GEN_VISION_FOCUS_TIMEOUT_MS 3000
#define GEN_VISION_PREVIEW_HOLD_MS 5000
#define GEN_VISION_VFLIP 1
#define GEN_VISION_TURN_DEG 90
#define GEN_VISION_DECODE_WIDTH 512
#define GEN_VISION_DECODE_HEIGHT 384
#define GEN_VISION_BOXES_MAX 32
#define GEN_VISION_QUALITY_DARK_MEAN_MAX 50
#define GEN_VISION_QUALITY_BRIGHT_LEVEL 250
#define GEN_VISION_QUALITY_BRIGHT_SHARE_MAX_PERMILLE 300
#define GEN_VISION_QUALITY_SHARP_MIN 60
#define GEN_VISION_QUALITY_SMALL_AREA_MIN_PERMILLE 15
#define GEN_VISION_QUALITY_EDGE_PX 2
#define GEN_VISION_QUALITY_CUT_AREA_MAX_PERMILLE 100
#define GEN_VISION_NOTE_START_S 5.0f
#define GEN_VISION_NOTE_END_SILENCE_S 1.5f
#define GEN_VISION_NOTE_MAX_S 30.0f
#define GEN_VISION_NOTE_BUFFER_S 3.0f
#define GEN_VISION_NOTE_CARD_BLOCK_BYTES 8192
#define GEN_VISION_SENSORS_PERIOD_MS 1000
#define GEN_VISION_GPS_SATELLITES_MIN 6
#define GEN_VISION_GPS_HDOP_E1_MAX 20
#define GEN_VISION_GPS_STALE_S 30
#define GEN_VISION_GPS_MOVING_CM_S 100
#define GEN_VISION_GPS_MOVING_S 10
#define GEN_VISION_GPS_STILL_S 30
#define GEN_VISION_GPS_MOVED_M 50
#define GEN_VISION_GPS_MOVED_S 60
#define GEN_VISION_GPS_MINUTE_S 60
#define GEN_VISION_GPS_HOLD_S 10800
#define GEN_VISION_OUTBOX_RETRY_S 120
#define GEN_VISION_OUTBOX_BATCH 16
#define GEN_VISION_OUTBOX_STEP_WAIT_MS 20
#define GEN_VISION_OUTBOX_CARD_FREE_MIN_PCT 10
#define GEN_VISION_OUTBOX_CARD_FREE_TARGET_PCT 15
#define GEN_VISION_SENSORS_REPORT_S 10
#define GEN_VISION_IR_RELEASE_MS 300
#define GEN_VISION_CLOCK_YEAR_MIN 2026
#define GEN_VISION_CLOCK_WINDOW_S 600
#define GEN_VISION_CLOCK_TZ "ICT-7"
#define GEN_VISION_CHUNK_MAGIC 0x4d495253u // "SRIM" little-endian
#define GEN_VISION_CHUNK_VERSION 1
#define GEN_VISION_CHUNK_HEADER_BYTES 28
#define GEN_VISION_CHUNK_PAYLOAD_BYTES 16384
#define GEN_VISION_CHUNK_FLAG_PREVIEW 1
#define GEN_VISION_CHUNK_FLAG_FULL 2
#define GEN_VISION_CHUNK_FLAG_LATE 4

typedef struct {
    uint32_t magic;
    uint16_t version;
    uint16_t index;
    uint16_t count;
    uint16_t flags;
    uint32_t boot;
    uint32_t seq;
    uint32_t total_bytes;
    uint32_t crc32;
} gen_vision_chunk_header_t;

_Static_assert(sizeof(gen_vision_chunk_header_t) == GEN_VISION_CHUNK_HEADER_BYTES, "chunk header size");
_Static_assert(offsetof(gen_vision_chunk_header_t, magic) == 0, "magic offset");
_Static_assert(offsetof(gen_vision_chunk_header_t, version) == 4, "version offset");
_Static_assert(offsetof(gen_vision_chunk_header_t, index) == 6, "index offset");
_Static_assert(offsetof(gen_vision_chunk_header_t, count) == 8, "count offset");
_Static_assert(offsetof(gen_vision_chunk_header_t, flags) == 10, "flags offset");
_Static_assert(offsetof(gen_vision_chunk_header_t, boot) == 12, "boot offset");
_Static_assert(offsetof(gen_vision_chunk_header_t, seq) == 16, "seq offset");
_Static_assert(offsetof(gen_vision_chunk_header_t, total_bytes) == 20, "total_bytes offset");
_Static_assert(offsetof(gen_vision_chunk_header_t, crc32) == 24, "crc32 offset");

#define GEN_VISION_NAV_TICK_MS 100
#define GEN_VISION_NAV_REPORT_MOVING_S 3
#define GEN_VISION_NAV_ATT_ACCEL_TRUST_MG 150
#define GEN_VISION_NAV_ATT_KP_STILL 2.0
#define GEN_VISION_NAV_ATT_KP_MOVE 0.2
#define GEN_VISION_NAV_ATT_KI 0.01
#define GEN_VISION_NAV_ATT_STILL_GYRO_SD_DPS 0.25
#define GEN_VISION_NAV_ATT_STILL_MG 5
#define GEN_VISION_NAV_ATT_STILL_WINDOW_MS 500
#define GEN_VISION_NAV_ATT_STILL_S 1.0
#define GEN_VISION_NAV_ATT_BIAS_TAU_S 5
#define GEN_VISION_NAV_ATT_BIAS_MAX_DPS 20
#define GEN_VISION_NAV_STEPS_BAND_LOW_HZ 0.5
#define GEN_VISION_NAV_STEPS_BAND_HIGH_HZ 5.0
#define GEN_VISION_NAV_STEPS_PEAK_MIN_MG 60
#define GEN_VISION_NAV_STEPS_PEAK_SHARE 0.35
#define GEN_VISION_NAV_STEPS_VALLEY_MG 30
#define GEN_VISION_NAV_STEPS_INTERVAL_MIN_MS 250
#define GEN_VISION_NAV_STEPS_INTERVAL_MAX_MS 2000
#define GEN_VISION_NAV_STEPS_NOD_MAX 300
#define GEN_VISION_NAV_STEPS_ROUGH_MAX_MG 120
#define GEN_VISION_NAV_STEPS_CONFIRM 4
#define GEN_VISION_NAV_STEPS_CV_MAX 0.35
#define GEN_VISION_NAV_STEPS_LEN_BASE_CM 30
#define GEN_VISION_NAV_STEPS_LEN_PER_HZ_CM 25
#define GEN_VISION_NAV_STEPS_SCALE_MIN 0.6
#define GEN_VISION_NAV_STEPS_SCALE_MAX 1.6
#define GEN_VISION_NAV_MOTION_RUN_HZ 2.4
#define GEN_VISION_NAV_MOTION_STAND_S 2.0
#define GEN_VISION_NAV_MOTION_RIDE_CM_S 250
#define GEN_VISION_NAV_MOTION_RIDE_S 5
#define GEN_VISION_NAV_MOTION_RIDE_SHARE 0.7
#define GEN_VISION_NAV_MOTION_RIDE_COURSE_DEG 30
#define GEN_VISION_NAV_MOTION_STRIDE_MAX_CM 220
#define GEN_VISION_NAV_MOTION_RIDE_END_S 10
#define GEN_VISION_NAV_MOTION_MOVE_M 5
#define GEN_VISION_NAV_MOTION_MOVE_S 10
#define GEN_VISION_NAV_MOTION_MOVE_CM_S 80
#define GEN_VISION_NAV_FUSE_ORIGIN_KM 20
#define GEN_VISION_NAV_FUSE_LAG_MS 3000
#define GEN_VISION_NAV_FUSE_FIX_LATENCY_MS 300
#define GEN_VISION_NAV_FUSE_HISTORY_S 10
#define GEN_VISION_NAV_FUSE_STEP_LEN_SIGMA_PCT 10
#define GEN_VISION_NAV_FUSE_STEP_DIR_SIGMA_DEG 5
#define GEN_VISION_NAV_FUSE_SCALE_RW_PCT 1
#define GEN_VISION_NAV_FUSE_YAW_RW_DPS 0.1
#define GEN_VISION_NAV_FUSE_YAW_BIAS_RW_DPS 0.002
#define GEN_VISION_NAV_FUSE_YAW_BIAS_SIGMA0_DPS 3.0
#define GEN_VISION_NAV_FUSE_YAW_BIAS_STILL_DPS 0.05
#define GEN_VISION_NAV_FUSE_HEAD_TAU_S 3.0
#define GEN_VISION_NAV_FUSE_HEAD_SIGMA_DEG 30
#define GEN_VISION_NAV_FUSE_RIDE_ACCEL_CM_S2 200
#define GEN_VISION_NAV_FUSE_MOVE_SPEED_CM_S 150
#define GEN_VISION_NAV_FUSE_STAND_DRIFT_CM_S 5
#define GEN_VISION_NAV_FUSE_GPS_BIAS_TAU_S 60
#define GEN_VISION_NAV_FUSE_GPS_BIAS_SIGMA_CM 300
#define GEN_VISION_NAV_FUSE_GPS_WHITE_CM 150
#define GEN_VISION_NAV_FUSE_GPS_WHITE_MIN_CM 150
#define GEN_VISION_NAV_FUSE_ACCURACY_FLOOR_CM 100
#define GEN_VISION_NAV_FUSE_COURSE_MIN_CM_S 100
#define GEN_VISION_NAV_FUSE_SPEED_SIGMA_CM_S 40
#define GEN_VISION_NAV_FUSE_COURSE_SIGMA_MIN_DEG 3
#define GEN_VISION_NAV_FUSE_COURSE_SIGMA_MAX_DEG 45
#define GEN_VISION_NAV_FUSE_GATE_CHI2_E1 138
#define GEN_VISION_NAV_FUSE_GATE1_CHI2_E1 108
#define GEN_VISION_NAV_FUSE_NIS_ALPHA 0.1
#define GEN_VISION_NAV_FUSE_NIS_SCALE_MIN 0.25
#define GEN_VISION_NAV_FUSE_NIS_SCALE_MAX 25
#define GEN_VISION_NAV_FUSE_FAKE_SPEED_CM_S 20
#define GEN_VISION_NAV_FUSE_VELOCITY_FIXES 3
#define GEN_VISION_NAV_FUSE_GAP_YAW_DPS 90
#define GEN_VISION_NAV_FUSE_CLIP_YAW_DEG 5
#define GEN_VISION_NAV_FUSE_REINIT_COUNT 5
#define GEN_VISION_NAV_FUSE_REINIT_S 10
#define GEN_VISION_NAV_FUSE_LOST_M 100
#define GEN_VISION_NAV_FUSE_LOST_S 900
#define GEN_VISION_NAV_FUSE_FUSED_S 5
#define GEN_VISION_NAV_FUSE_ALT_SIGMA_FACTOR_E1 20
#define GEN_VISION_NAV_FUSE_CLIMB_STAND_CM_S 2
#define GEN_VISION_NAV_FUSE_CLIMB_WALK_CM_S 30
#define GEN_VISION_NAV_FUSE_CLIMB_RUN_CM_S 50
#define GEN_VISION_NAV_FUSE_CLIMB_RIDE_CM_S 100
#define GEN_VISION_NAV_FUSE_CLIMB_MOVE_CM_S 50
#define GEN_VISION_NAV_FUSE_CLIMB_LOST_CM_S 100
#define GEN_VISION_NAV_CAMERA_AXIS {0.0f, 0.0f, 1.0f}
#define GEN_VISION_NAV_CAMERA_UP {0.0f, -1.0f, 0.0f}
#define GEN_VISION_NAV_CAMERA_PITCH_MAX_DEG 60
#define GEN_VISION_NAV_CAMERA_AZIMUTH_SIGMA_MAX_DEG 30
#define GEN_VISION_NAV_IMU_RATE_HZ 100
#define GEN_VISION_NAV_IMU_LOWPASS_HZ 41
#define GEN_VISION_NAV_IMU_ACCEL_RANGE_G 8
#define GEN_VISION_NAV_IMU_GYRO_RANGE_DPS 1000
#define GEN_VISION_NAV_IMU_DRAIN_MS 50
#define GEN_VISION_NAV_IMU_FIFO_BYTES 512
#define GEN_VISION_NAV_IMU_BATCH_MAX 40
#define GEN_VISION_NAV_IMU_BUFFER_BYTES 16384
#define GEN_VISION_NAV_IMU_FAIL_S 2
#define GEN_VISION_NAV_IMU_PERIOD_TAU_S 30
#define GEN_VISION_NAV_IMU_TEMP_S 1
#define GEN_VISION_NAV_LOG_MAX_S 7200
#define GEN_VISION_NAV_LOG_FILE_S 600
#define GEN_VISION_NAV_LOG_FOLDER "NAV"
#define GEN_VISION_NAV_LOG_PENDING "NAV/PND"
#define GEN_VISION_NAV_LOG_MAGIC 0x564e5253u // "SRNV" little-endian
#define GEN_VISION_NAV_LOG_VERSION 1
#define GEN_VISION_NAV_LOG_HEADER_BYTES 32
#define GEN_VISION_NAV_LOG_RECORD_BYTES 4
#define GEN_VISION_NAV_LOG_IMU_BYTES 16
#define GEN_VISION_NAV_LOG_NMEA_BYTES 8
#define GEN_VISION_NAV_LOG_EVENT_BYTES 24
#define GEN_VISION_NAV_LOG_TEMP_BYTES 16
#define GEN_VISION_NAV_LOG_TYPE_IMU 1
#define GEN_VISION_NAV_LOG_TYPE_NMEA 2
#define GEN_VISION_NAV_LOG_TYPE_EVENT 3
#define GEN_VISION_NAV_LOG_TYPE_TEMP 4
#define GEN_VISION_NAV_LOG_IMU_FLAG_GAP 1
#define GEN_VISION_NAV_LOG_EVENT_CAPTURE 1
#define GEN_VISION_NAV_LOG_EVENT_START 2
#define GEN_VISION_NAV_LOG_EVENT_STOP 3
#define GEN_VISION_NAV_LOG_EVENT_IMU_LOST 4
#define GEN_VISION_NAV_LOG_EVENT_IMU_BACK 5
#define GEN_VISION_NAV_LOG_EVENT_OVERFLOW 6
#define GEN_VISION_NAV_LOG_EVENT_DROPPED 7
#define GEN_VISION_NAV_FILE_NAV 1
#define GEN_VISION_NAV_FILE_TRACK 2
#define GEN_VISION_NAV_TRK_BUFFER_BYTES 24576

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
} gen_vision_nav_header_t;

_Static_assert(sizeof(gen_vision_nav_header_t) == GEN_VISION_NAV_LOG_HEADER_BYTES, "gen_vision_nav_header_t size");
_Static_assert(offsetof(gen_vision_nav_header_t, magic) == 0, "gen_vision_nav_header_t magic");
_Static_assert(offsetof(gen_vision_nav_header_t, version) == 4, "gen_vision_nav_header_t version");
_Static_assert(offsetof(gen_vision_nav_header_t, header_bytes) == 6, "gen_vision_nav_header_t header_bytes");
_Static_assert(offsetof(gen_vision_nav_header_t, boot) == 8, "gen_vision_nav_header_t boot");
_Static_assert(offsetof(gen_vision_nav_header_t, file_seq) == 12, "gen_vision_nav_header_t file_seq");
_Static_assert(offsetof(gen_vision_nav_header_t, start_us) == 16, "gen_vision_nav_header_t start_us");
_Static_assert(offsetof(gen_vision_nav_header_t, accel_lsb_per_g) == 24, "gen_vision_nav_header_t accel_lsb_per_g");
_Static_assert(offsetof(gen_vision_nav_header_t, gyro_lsb_per_dps_e1) == 26, "gen_vision_nav_header_t gyro_lsb_per_dps_e1");
_Static_assert(offsetof(gen_vision_nav_header_t, rate_hz) == 28, "gen_vision_nav_header_t rate_hz");
_Static_assert(offsetof(gen_vision_nav_header_t, flags) == 30, "gen_vision_nav_header_t flags");

typedef struct {
    uint8_t type;
    uint8_t flags;
    uint16_t bytes;
} gen_vision_nav_record_t;

_Static_assert(sizeof(gen_vision_nav_record_t) == GEN_VISION_NAV_LOG_RECORD_BYTES, "gen_vision_nav_record_t size");
_Static_assert(offsetof(gen_vision_nav_record_t, type) == 0, "gen_vision_nav_record_t type");
_Static_assert(offsetof(gen_vision_nav_record_t, flags) == 1, "gen_vision_nav_record_t flags");
_Static_assert(offsetof(gen_vision_nav_record_t, bytes) == 2, "gen_vision_nav_record_t bytes");

typedef struct {
    uint64_t t_us;
    uint32_t period_us;
    uint16_t count;
    uint16_t flags;
} gen_vision_nav_imu_t;

_Static_assert(sizeof(gen_vision_nav_imu_t) == GEN_VISION_NAV_LOG_IMU_BYTES, "gen_vision_nav_imu_t size");
_Static_assert(offsetof(gen_vision_nav_imu_t, t_us) == 0, "gen_vision_nav_imu_t t_us");
_Static_assert(offsetof(gen_vision_nav_imu_t, period_us) == 8, "gen_vision_nav_imu_t period_us");
_Static_assert(offsetof(gen_vision_nav_imu_t, count) == 12, "gen_vision_nav_imu_t count");
_Static_assert(offsetof(gen_vision_nav_imu_t, flags) == 14, "gen_vision_nav_imu_t flags");

typedef struct {
    uint64_t t_us;
} gen_vision_nav_nmea_t;

_Static_assert(sizeof(gen_vision_nav_nmea_t) == GEN_VISION_NAV_LOG_NMEA_BYTES, "gen_vision_nav_nmea_t size");
_Static_assert(offsetof(gen_vision_nav_nmea_t, t_us) == 0, "gen_vision_nav_nmea_t t_us");

typedef struct {
    uint64_t t_us;
    uint16_t code;
    uint16_t pad;
    uint32_t a;
    uint32_t b;
    uint32_t c;
} gen_vision_nav_event_t;

_Static_assert(sizeof(gen_vision_nav_event_t) == GEN_VISION_NAV_LOG_EVENT_BYTES, "gen_vision_nav_event_t size");
_Static_assert(offsetof(gen_vision_nav_event_t, t_us) == 0, "gen_vision_nav_event_t t_us");
_Static_assert(offsetof(gen_vision_nav_event_t, code) == 8, "gen_vision_nav_event_t code");
_Static_assert(offsetof(gen_vision_nav_event_t, pad) == 10, "gen_vision_nav_event_t pad");
_Static_assert(offsetof(gen_vision_nav_event_t, a) == 12, "gen_vision_nav_event_t a");
_Static_assert(offsetof(gen_vision_nav_event_t, b) == 16, "gen_vision_nav_event_t b");
_Static_assert(offsetof(gen_vision_nav_event_t, c) == 20, "gen_vision_nav_event_t c");

typedef struct {
    uint64_t t_us;
    int16_t temp_ce1;
    uint16_t pad;
    uint32_t pad2;
} gen_vision_nav_temp_t;

_Static_assert(sizeof(gen_vision_nav_temp_t) == GEN_VISION_NAV_LOG_TEMP_BYTES, "gen_vision_nav_temp_t size");
_Static_assert(offsetof(gen_vision_nav_temp_t, t_us) == 0, "gen_vision_nav_temp_t t_us");
_Static_assert(offsetof(gen_vision_nav_temp_t, temp_ce1) == 8, "gen_vision_nav_temp_t temp_ce1");
_Static_assert(offsetof(gen_vision_nav_temp_t, pad) == 10, "gen_vision_nav_temp_t pad");
_Static_assert(offsetof(gen_vision_nav_temp_t, pad2) == 12, "gen_vision_nav_temp_t pad2");
