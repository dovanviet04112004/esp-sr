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
