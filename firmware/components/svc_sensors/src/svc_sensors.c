#include "svc_sensors.h"

#include <inttypes.h>
#include <math.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

#include "drv_gps.h"
#include "drv_gps/place.h"
#include "drv_i2c.h"
#include "drv_i2c/ads1115.h"
#include "drv_i2c/mpu6500.h"
#include "drv_ir.h"
#include "dsp_nav.h"
#include "esp_attr.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "gen_payload.h"
#include "gen_sensing.h"
#include "navlog.h"
#include "net_mqtt.h"
#include "sys_time.h"
#include "track.h"

#define US_PER_S 1000000LL
#define US_PER_MS 1000
#define MS_PER_S 1000
#define MG_PER_G 1000
#define E2 100
#define TICKS_PER_READ (GEN_SENSING_PERIOD_MS / GEN_SENSING_NAV_TICK_MS)
#define READS_PER_REPORT (GEN_SENSING_REPORT_S * MS_PER_S / GEN_SENSING_PERIOD_MS)
#define READS_PER_MOVING_REPORT (GEN_SENSING_NAV_REPORT_MOVING_S * MS_PER_S / GEN_SENSING_PERIOD_MS)
#define READS_PER_REPORT_MIN (GEN_SENSING_REPORT_MIN_S * MS_PER_S / GEN_SENSING_PERIOD_MS)
#define SETTLED_US ((GEN_SENSING_NAV_FUSE_LAG_MS + GEN_SENSING_NAV_TICK_MS) * US_PER_MS)
#define SETTLE_LATEST_US (GEN_SENSING_NAV_FUSE_HISTORY_S * US_PER_S) // the lagged history's reach
#define ACCURACY_DM_MAX 1000000
#define R68_E4 15096          // r68 of a circular 2-D Gaussian in sigmas, times 1e4
#define NAV_COST_REPORT_S 600 // one cost line in the log this often, for budget.md
#define DRAINS_PER_TEMP (GEN_SENSING_NAV_IMU_TEMP_S * MS_PER_S / GEN_SENSING_NAV_IMU_DRAIN_MS)
#define DRAINS_PER_ADC (MS_PER_S / GEN_SENSING_NAV_IMU_DRAIN_MS)
#define PERIOD_WINDOW_US (10 * US_PER_S) // one measure of the chip's period
#define RAW_MESSAGE_MAX_BYTES                                                                                \
    (GEN_SENSING_NAV_LOG_RECORD_BYTES + GEN_SENSING_NAV_LOG_IMU_BYTES +                                      \
     GEN_SENSING_NAV_IMU_BATCH_MAX * DRV_I2C_MPU6500_SAMPLE_BYTES)

_Static_assert(GEN_SENSING_PERIOD_MS % GEN_SENSING_NAV_TICK_MS == 0, "a reading falls on a tick");
_Static_assert(GEN_SENSING_NAV_LOG_NMEA_BYTES + DRV_GPS_NMEA_LINE_MAX_BYTES <=
                   GEN_SENSING_NAV_LOG_IMU_BYTES +
                       GEN_SENSING_NAV_IMU_BATCH_MAX * DRV_I2C_MPU6500_SAMPLE_BYTES,
               "a sentence fits a raw message");

static const char *TAG = "svc_sensors";

static svc_sensors_config_t s_cfg;
static svc_sensors_up_t s_up;

// dong_task's.
static struct {
    drv_i2c_ads1115_t adc;
    uint32_t drains;
    int64_t window_since_us; // samples counted from here, none lost, for the period
    uint32_t window_samples;
    uint32_t period_us; // the chip's measured sample period
    bool gap;           // samples lost since the last batch sb_imu took
    uint32_t overflows;
    uint32_t dropped;
    uint32_t bus_errors;
} s_dong;
static EXT_RAM_BSS_ATTR uint8_t s_dong_message[RAW_MESSAGE_MAX_BYTES];
static volatile uint32_t s_imu_paused_until_s; // the console's, read by dong_task (FREERTOS 8.43)

// What dong_task reads for do_task's report, behind s_shared_lock.
static portMUX_TYPE s_shared_lock = portMUX_INITIALIZER_UNLOCKED;
static struct {
    bool has_temp;
    int16_t temp_c_e1;
    bool has_adc;
    int16_t adc_mv[DRV_I2C_ADS1115_CHANNELS];
} s_shared;

// do_task's.
static struct {
    uint32_t ticks;
    uint32_t reads;
    bool clock_reported; // the last report carried utcMs
    bool imu_lost;
    int64_t imu_heard_us; // the newest batch's last sample
    drv_i2c_mpu6500_raw_t imu_latest;
    drv_gps_fix_t fix;
    int64_t rmc_heard_us; // the latest RMC handed to dsp_nav
    sensors_gps_t gps;
    bool has_place;
    sensors_place_t place;
    sensors_ir_t ir;
} s_do;
static EXT_RAM_BSS_ATTR uint8_t s_do_message[RAW_MESSAGE_MAX_BYTES];
static EXT_RAM_BSS_ATTR uint8_t s_vet_message[RAW_MESSAGE_MAX_BYTES];

// PSRAM: the held place's ~3 KB would crowd internal RAM, which detect borrows (KEHOACH 3.19).
static drv_gps_place_t *s_place;

// do_task's positioning filter; its workspace sits in PSRAM like the rest (KEHOACH 3.20).
static dsp_nav_t *s_filter;
static struct {
    int64_t step_us; // spent in dsp_nav this step
    int64_t spent_us;
    int64_t worst_us;
    uint32_t steps;
    int64_t since_us;
} s_cost;

// s_nav: the newest place from do_task, and the place at the last shutter for nhin_task's record.
static struct {
    portMUX_TYPE lock;
    bool has_now;
    dsp_nav_place_t now;
    bool has_shutter;
    bool settled; // at_shutter is the lagged place, later GPS fixes in it
    int64_t shutter_us;
    dsp_nav_place_t at_shutter;
} s_nav = {.lock = portMUX_INITIALIZER_UNLOCKED};
static int64_t s_published_us; // do_task's: the newest place in s_nav
static sensors_t s_latest;
static bool s_read_once;
static portMUX_TYPE s_latest_lock = portMUX_INITIALIZER_UNLOCKED;

static bool opened(const char *device, esp_err_t err)
{
    if (err != ESP_OK) { ESP_LOGE(TAG, "no %s: %s", device, esp_err_to_name(err)); }
    return err == ESP_OK;
}

void svc_sensors_init(const svc_sensors_config_t *cfg)
{
    s_cfg = *cfg;
    s_dong.period_us = US_PER_S / GEN_SENSING_NAV_IMU_RATE_HZ;
    s_place = heap_caps_calloc(1, sizeof(*s_place), MALLOC_CAP_SPIRAM);
    (void)opened("gps position filter", s_place != NULL ? ESP_OK : ESP_ERR_NO_MEM);
    s_up.gps = opened("gps", drv_gps_init());
    s_up.ir = opened("infrared", drv_ir_init());
    if (opened("i2c", drv_i2c_init())) {
        s_up.imu = opened("mpu6500", drv_i2c_mpu6500_init());
        s_up.adc = opened("ads1115", drv_i2c_ads1115_init(&s_dong.adc));
    }
    navlog_init(cfg->card, cfg->boot, drv_i2c_mpu6500_accel_lsb_per_g(),
                drv_i2c_mpu6500_gyro_lsb_per_dps_e1());
    track_init(cfg->card, cfg->boot);
    s_do.reads = READS_PER_REPORT_MIN;
    s_do.imu_lost = true;
    if (!s_up.imu) { return; }
    const size_t bytes = dsp_nav_workspace_bytes();
    void *mem = heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM);
    const esp_err_t err = mem == NULL ? ESP_ERR_NO_MEM
                                      : dsp_nav_init(&s_filter, drv_i2c_mpu6500_accel_lsb_per_g(),
                                                     drv_i2c_mpu6500_gyro_lsb_per_dps_e1(), mem, bytes);
    if (!opened("positioning filter", err)) {
        heap_caps_free(mem);
        s_filter = NULL;
        return;
    }
    ESP_LOGI(TAG, "positioning filter: %u B in PSRAM", (unsigned)bytes);
}

svc_sensors_up_t svc_sensors_up(void)
{
    return s_up;
}

static bool send_raw(uint8_t type, const void *head, size_t head_bytes, const void *tail, size_t tail_bytes)
{
    const size_t bytes = head_bytes + tail_bytes;
    if (s_cfg.raw == NULL || GEN_SENSING_NAV_LOG_RECORD_BYTES + bytes > sizeof(s_dong_message)) {
        return false;
    }
    const gen_sensing_nav_record_t record = {.type = type, .bytes = (uint16_t)bytes};
    memcpy(s_dong_message, &record, sizeof(record));
    memcpy(s_dong_message + sizeof(record), head, head_bytes);
    if (tail_bytes > 0) { memcpy(s_dong_message + sizeof(record) + head_bytes, tail, tail_bytes); }
    const size_t total = sizeof(record) + bytes;
    if (xMessageBufferSend(s_cfg.raw, s_dong_message, total, 0) == total) { return true; }
    s_dong.dropped++;
    return false;
}

static void measure_period(int64_t now_us, size_t got)
{
    if (s_dong.gap || s_dong.window_since_us == 0) {
        s_dong.window_since_us = now_us;
        s_dong.window_samples = 0;
        return;
    }
    s_dong.window_samples += (uint32_t)got;
    const int64_t span_us = now_us - s_dong.window_since_us;
    if (span_us < PERIOD_WINDOW_US || s_dong.window_samples == 0) { return; }
    const int64_t measured_us = span_us / s_dong.window_samples;
    const int64_t step_us = (measured_us - (int64_t)s_dong.period_us) * PERIOD_WINDOW_US /
                            ((int64_t)GEN_SENSING_NAV_IMU_PERIOD_TAU_S * US_PER_S);
    s_dong.period_us = (uint32_t)((int64_t)s_dong.period_us + step_us);
    s_dong.window_since_us = now_us;
    s_dong.window_samples = 0;
}

static void drain_imu(int64_t now_us)
{
    drv_i2c_mpu6500_raw_t samples[GEN_SENSING_NAV_IMU_BATCH_MAX];
    size_t got = 0;
    bool overflowed = false;
    if (drv_i2c_mpu6500_drain(samples, GEN_SENSING_NAV_IMU_BATCH_MAX, &got, &overflowed) != ESP_OK) {
        s_dong.bus_errors++;
        s_dong.gap = true;
        return;
    }
    if (overflowed) {
        s_dong.overflows++;
        s_dong.gap = true;
        const gen_sensing_nav_event_t event = {
            .t_us = (uint64_t)now_us, .code = GEN_SENSING_NAV_LOG_EVENT_OVERFLOW, .a = s_dong.overflows};
        (void)send_raw(GEN_SENSING_NAV_LOG_TYPE_EVENT, &event, sizeof(event), NULL, 0);
    }
    if (got == 0) { return; }
    measure_period(now_us, got);
    const gen_sensing_nav_imu_t head = {
        .t_us = (uint64_t)now_us,
        .period_us = s_dong.period_us,
        .count = (uint16_t)got,
        .flags = s_dong.gap ? GEN_SENSING_NAV_LOG_IMU_FLAG_GAP : 0,
    };
    // A batch sb_imu cannot take is lost, so the next one says samples are missing ahead of it.
    s_dong.gap =
        !send_raw(GEN_SENSING_NAV_LOG_TYPE_IMU, &head, sizeof(head), samples, got * sizeof(samples[0]));
}

static void send_sentence(void *ctx, const char *line, size_t bytes, int64_t heard_us)
{
    (void)ctx;
    const gen_sensing_nav_nmea_t head = {.t_us = (uint64_t)heard_us};
    (void)send_raw(GEN_SENSING_NAV_LOG_TYPE_NMEA, &head, sizeof(head), line, bytes);
}

static void read_temp(int64_t now_us)
{
    int16_t temp_c_e1 = 0;
    const bool read = drv_i2c_mpu6500_temp(&temp_c_e1) == ESP_OK;
    portENTER_CRITICAL(&s_shared_lock);
    s_shared.has_temp = read;
    s_shared.temp_c_e1 = temp_c_e1;
    portEXIT_CRITICAL(&s_shared_lock);
    if (!read) { return; }
    const gen_sensing_nav_temp_t temp = {.t_us = (uint64_t)now_us, .temp_ce1 = temp_c_e1};
    (void)send_raw(GEN_SENSING_NAV_LOG_TYPE_TEMP, &temp, sizeof(temp), NULL, 0);
}

static void step_adc(void)
{
    const bool read = drv_i2c_ads1115_step(&s_dong.adc) == ESP_OK;
    portENTER_CRITICAL(&s_shared_lock);
    s_shared.has_adc = read;
    memcpy(s_shared.adc_mv, s_dong.adc.channel_mv, sizeof(s_shared.adc_mv));
    portEXIT_CRITICAL(&s_shared_lock);
}

void svc_sensors_imu_pause(uint32_t seconds)
{
    s_imu_paused_until_s = seconds == 0 ? 0 : (uint32_t)(esp_timer_get_time() / US_PER_S) + seconds;
    ESP_LOGI(TAG, "imu paused for %" PRIu32 " s", seconds);
}

void svc_sensors_drain(void)
{
    const int64_t now_us = esp_timer_get_time();
    if (s_up.imu && (uint32_t)(now_us / US_PER_S) >= s_imu_paused_until_s) { drain_imu(now_us); }
    if (s_up.gps) { drv_gps_drain(send_sentence, NULL); }
    s_dong.drains++;
    if (s_up.imu && s_dong.drains % DRAINS_PER_TEMP == 0) { read_temp(now_us); }
    if (s_up.adc && s_dong.drains % DRAINS_PER_ADC == 0) { step_adc(); }
}

// The fix's epoch on esp_timer: its UTC through sys_time's offset, else heard less the receiver's lag.
static int64_t fix_epoch_us(const drv_gps_fix_t *fix)
{
    int64_t heard_utc_ms;
    if (fix->has_time && sys_time_utc_ms(fix->utc_heard_us, &heard_utc_ms)) {
        const int64_t lag_us = (heard_utc_ms - (int64_t)fix->utc_s * MS_PER_S) * US_PER_MS;
        if (lag_us >= 0 && lag_us <= GEN_SENSING_NAV_FUSE_LAG_MS * US_PER_MS) {
            return fix->utc_heard_us - lag_us;
        }
    }
    return fix->utc_heard_us - GEN_SENSING_NAV_FUSE_FIX_LATENCY_MS * US_PER_MS;
}

static void feed_fix(const drv_gps_fix_t *fix)
{
    const bool gated = fix->has_fix && fix->satellites >= GEN_SENSING_GPS_SATELLITES_MIN && fix->has_hdop &&
                       fix->hdop_e1 <= GEN_SENSING_GPS_HDOP_E1_MAX;
    if (s_filter == NULL || !gated) { return; }
    const dsp_nav_fix_t heard = {
        .t_us = fix_epoch_us(fix),
        .lat_e7 = fix->lat_e7,
        .lon_e7 = fix->lon_e7,
        .hdop_e1 = fix->hdop_e1,
        .satellites = fix->satellites,
        .has_speed = fix->has_speed,
        .speed_cm_s = fix->speed_cm_s,
        .has_course = fix->has_course,
        .course_de1 = fix->course_de1,
        .has_alt = fix->has_alt,
        .alt_dm = fix->alt_dm,
    };
    const int64_t from_us = esp_timer_get_time();
    dsp_nav_feed_fix(s_filter, &heard);
    s_cost.step_us += esp_timer_get_time() - from_us;
}

static void take_sentence(const uint8_t *payload, size_t bytes)
{
    gen_sensing_nav_nmea_t head;
    memcpy(&head, payload, sizeof(head));
    if (!drv_gps_take((const char *)payload + sizeof(head), bytes - sizeof(head), (int64_t)head.t_us)) {
        return;
    }
    drv_gps_fix(&s_do.fix);
    if (s_do.fix.utc_heard_us != s_do.rmc_heard_us) {
        s_do.rmc_heard_us = s_do.fix.utc_heard_us;
        feed_fix(&s_do.fix);
    }
    if (!s_do.fix.has_time) { return; }
    sys_time_offer((int64_t)s_do.fix.utc_s * MS_PER_S, s_do.fix.utc_heard_us, "GPS");
    // Each timed RMC is one fix for the place filter, on esp_timer like drv_gps_place_get's clock.
    if (s_place != NULL && s_do.fix.has_fix) {
        (void)drv_gps_place_add(s_place, &s_do.fix, s_do.fix.utc_heard_us / US_PER_MS);
    }
}

static void take_batch(const uint8_t *payload, size_t bytes)
{
    gen_sensing_nav_imu_t head;
    memcpy(&head, payload, sizeof(head));
    if (head.count == 0 || bytes != sizeof(head) + head.count * sizeof(drv_i2c_mpu6500_raw_t)) { return; }
    memcpy(&s_do.imu_latest, payload + sizeof(head) + (head.count - 1) * sizeof(drv_i2c_mpu6500_raw_t),
           sizeof(s_do.imu_latest));
    s_do.imu_heard_us = (int64_t)head.t_us;
    if (s_filter == NULL) { return; }
    // The batch's last sample came at its drain; each earlier one a measured period ahead of the next.
    const int64_t from_us = esp_timer_get_time();
    for (uint16_t i = 0; i < head.count; i++) {
        drv_i2c_mpu6500_raw_t sample;
        memcpy(&sample, payload + sizeof(head) + i * sizeof(sample), sizeof(sample));
        const int64_t t_us = (int64_t)head.t_us - (int64_t)(head.count - 1 - i) * head.period_us;
        const bool gap = i == 0 && (head.flags & GEN_SENSING_NAV_LOG_IMU_FLAG_GAP) != 0;
        dsp_nav_feed_imu(s_filter, t_us, sample.accel, sample.gyro, gap);
    }
    s_cost.step_us += esp_timer_get_time() - from_us;
}

static void take_raw(void)
{
    size_t got;
    while (s_cfg.raw != NULL && (got = xMessageBufferReceive(s_cfg.raw, s_do_message, sizeof(s_do_message),
                                                             0)) >= GEN_SENSING_NAV_LOG_RECORD_BYTES) {
        gen_sensing_nav_record_t record;
        memcpy(&record, s_do_message, sizeof(record));
        const uint8_t *payload = s_do_message + sizeof(record);
        if (record.bytes != got - sizeof(record)) { continue; }
        if (record.type == GEN_SENSING_NAV_LOG_TYPE_IMU && record.bytes >= GEN_SENSING_NAV_LOG_IMU_BYTES) {
            take_batch(payload, record.bytes);
        } else if (record.type == GEN_SENSING_NAV_LOG_TYPE_NMEA &&
                   record.bytes > GEN_SENSING_NAV_LOG_NMEA_BYTES) {
            take_sentence(payload, record.bytes);
        }
        navlog_record(s_do_message, got);
    }
}

static void watch_imu(int64_t now_us)
{
    if (!s_up.imu) { return; }
    const bool lost =
        s_do.imu_heard_us == 0 || now_us - s_do.imu_heard_us > GEN_SENSING_NAV_IMU_FAIL_S * US_PER_S;
    if (lost == s_do.imu_lost) { return; }
    s_do.imu_lost = lost;
    navlog_event(now_us, lost ? GEN_SENSING_NAV_LOG_EVENT_IMU_LOST : GEN_SENSING_NAV_LOG_EVENT_IMU_BACK, 0);
    if (lost) {
        ESP_LOGW(TAG, "imu silent %d s: %" PRIu32 " overflows, %" PRIu32 " dropped, %" PRIu32 " bus errors",
                 GEN_SENSING_NAV_IMU_FAIL_S, s_dong.overflows, s_dong.dropped, s_dong.bus_errors);
    } else {
        ESP_LOGI(TAG, "imu heard");
    }
}

static void read_gps(int64_t now_us, sensors_gps_t *gps)
{
    const drv_gps_fix_t *fix = &s_do.fix;
    drv_gps_place_report_t place = {0};
    const bool placed = s_place != NULL && drv_gps_place_get(s_place, now_us / US_PER_MS, &place);
    *gps = (sensors_gps_t){
        .has_fix = placed,
        .lat_e7 = place.lat_e7,
        .lon_e7 = place.lon_e7,
        .moving = place.moving,
        .has_moving = placed,
        .still_s = place.still_s,
        .has_still_s = placed && !place.moving,
        .speed_cm_s = fix->speed_cm_s,
        .has_speed_cm_s = fix->has_speed,
        .satellites = fix->satellites,
        .in_view = fix->in_view,
        .antenna_open = fix->antenna_open,
        .hdop_e1 = fix->hdop_e1,
        .has_hdop_e1 = fix->has_hdop,
        .fix_quality = fix->fix_quality,
        .has_fix_quality = fix->has_quality,
        .mode = {fix->mode, '\0'},
        .has_mode = fix->mode != '\0',
    };
}

static void read_motion(sensors_t *report)
{
    portENTER_CRITICAL(&s_shared_lock);
    const bool has_temp = s_shared.has_temp;
    const int16_t temp_c_e1 = s_shared.temp_c_e1;
    portEXIT_CRITICAL(&s_shared_lock);
    report->has_motion = s_up.imu && !s_do.imu_lost && has_temp;
    if (!report->has_motion) { return; }
    const int32_t accel_lsb = drv_i2c_mpu6500_accel_lsb_per_g();
    const int32_t gyro_lsb_e1 = drv_i2c_mpu6500_gyro_lsb_per_dps_e1();
    report->motion.accel_mg_count = DRV_I2C_MPU6500_AXES;
    report->motion.gyro_dps_e1_count = DRV_I2C_MPU6500_AXES;
    for (size_t axis = 0; axis < DRV_I2C_MPU6500_AXES; axis++) {
        report->motion.accel_mg[axis] = (int16_t)(s_do.imu_latest.accel[axis] * MG_PER_G / accel_lsb);
        report->motion.gyro_dps_e1[axis] = (int16_t)(s_do.imu_latest.gyro[axis] * E2 / gyro_lsb_e1);
    }
    report->motion.temp_ce1 = temp_c_e1;
}

static void read_adc(sensors_t *report)
{
    portENTER_CRITICAL(&s_shared_lock);
    report->has_adc = s_up.adc && s_shared.has_adc;
    memcpy(report->adc.channels_mv, s_shared.adc_mv, sizeof(report->adc.channels_mv));
    portEXIT_CRITICAL(&s_shared_lock);
    report->adc.channels_mv_count = report->has_adc ? DRV_I2C_ADS1115_CHANNELS : 0;
}

static uint32_t clamp_u32(float v, uint32_t top)
{
    return v <= 0.0f ? 0u : v >= (float)top ? top : (uint32_t)lrintf(v);
}

static int32_t clamp_i32(float v, int32_t bottom, int32_t top)
{
    return v <= (float)bottom ? bottom : v >= (float)top ? top : (int32_t)lrintf(v);
}

static sensors_place_motion_t motion_of(dsp_nav_motion_t m)
{
    switch (m) {
    case DSP_NAV_STAND: return SENSORS_PLACE_MOTION_STAND;
    case DSP_NAV_WALK: return SENSORS_PLACE_MOTION_WALK;
    case DSP_NAV_RUN: return SENSORS_PLACE_MOTION_RUN;
    case DSP_NAV_RIDE: return SENSORS_PLACE_MOTION_RIDE;
    case DSP_NAV_MOVE: return SENSORS_PLACE_MOTION_MOVE;
    default: return SENSORS_PLACE_MOTION_STILL;
    }
}

static void place_of_nav(const dsp_nav_place_t *p, sensors_place_t *out)
{
    memset(out, 0, sizeof(*out));
    out->has_fix = p->has_fix;
    out->lat_e7 = p->lat_e7;
    out->lon_e7 = p->lon_e7;
    out->accuracy_dm =
        isfinite(p->accuracy_m) ? clamp_u32(p->accuracy_m * 10.0f, ACCURACY_DM_MAX) : ACCURACY_DM_MAX;
    out->source = p->fused ? SENSORS_PLACE_SOURCE_FUSED : SENSORS_PLACE_SOURCE_STEPS;
    out->has_motion = p->motion != DSP_NAV_LOST;
    out->motion = motion_of(p->motion);
    out->has_still_s = p->still_s >= 0.0f;
    out->still_s = clamp_u32(p->still_s, INT32_MAX);
    out->has_steps = true;
    out->steps = p->steps > INT32_MAX ? INT32_MAX : p->steps;
    out->has_course_de1 = out->has_course_acc_de1 = p->course_acc_deg >= 0.0f;
    out->course_de1 = (uint16_t)(clamp_u32(p->course_deg * 10.0f, 3600) % 3600);
    out->course_acc_de1 = (uint16_t)clamp_u32(p->course_acc_deg * 10.0f, 1800);
    out->has_camera = true;
    out->camera.pitch_de1 = (int16_t)clamp_i32(p->pitch_deg * 10.0f, -900, 900);
    out->camera.roll_de1 = (int16_t)clamp_i32(p->roll_deg * 10.0f, -1800, 1800);
    out->camera.has_azimuth_de1 = out->camera.has_azimuth_acc_de1 = p->azimuth_acc_deg >= 0.0f;
    out->camera.azimuth_de1 = (uint16_t)(clamp_u32(p->azimuth_deg * 10.0f, 3600) % 3600);
    out->camera.azimuth_acc_de1 = (uint16_t)clamp_u32(p->azimuth_acc_deg * 10.0f, 1800);
    out->has_alt_dm = out->has_alt_acc_dm = p->alt_acc_m >= 0.0f;
    out->alt_dm = clamp_i32(p->alt_m * 10.0f, -100000, 1000000);
    out->alt_acc_dm = clamp_u32(p->alt_acc_m * 10.0f, ACCURACY_DM_MAX);
}

// The GPS-only path of KEHOACH 3.19 when no IMU works: its held place, sure to a fix's white error.
static void place_of_gps(const sensors_gps_t *gps, sensors_place_t *out)
{
    memset(out, 0, sizeof(*out));
    out->has_fix = gps->has_fix;
    out->lat_e7 = gps->lat_e7;
    out->lon_e7 = gps->lon_e7;
    const uint64_t hdop_e1 = gps->has_hdop_e1 ? gps->hdop_e1 : GEN_SENSING_GPS_HDOP_E1_MAX;
    out->accuracy_dm = (uint32_t)((uint64_t)GEN_SENSING_NAV_FUSE_GPS_WHITE_CM * hdop_e1 * R68_E4 / 1000000u);
    out->source = SENSORS_PLACE_SOURCE_GPS;
    out->has_still_s = gps->has_still_s;
    out->still_s = gps->still_s;
}

static void read_place(sensors_t *report)
{
    dsp_nav_place_t place;
    if (s_filter != NULL && !s_do.imu_lost && dsp_nav_latest(s_filter, &place)) {
        place_of_nav(&place, &report->place);
        report->has_place = true;
        return;
    }
    report->has_place = s_place != NULL && s_up.gps;
    if (report->has_place) { place_of_gps(&report->gps, &report->place); }
}

static bool moving(const sensors_t *report)
{
    const sensors_place_motion_t m = report->place.motion;
    if (report->has_place && report->place.has_motion) {
        return m != SENSORS_PLACE_MOTION_STILL && m != SENSORS_PLACE_MOTION_STAND;
    }
    return report->gps.has_fix && report->gps.has_moving && report->gps.moving;
}

static bool something_changed(const sensors_t *report)
{
    const bool place = report->has_place != s_do.has_place || report->place.source != s_do.place.source ||
                       report->place.has_motion != s_do.place.has_motion ||
                       report->place.motion != s_do.place.motion ||
                       report->place.has_fix != s_do.place.has_fix;
    return place || report->ir.active != s_do.ir.active || report->ir.hits != s_do.ir.hits ||
           report->gps.has_fix != s_do.gps.has_fix || report->gps.has_still_s != s_do.gps.has_still_s ||
           report->gps.antenna_open != s_do.gps.antenna_open || report->has_utc_ms != s_do.clock_reported;
}

static uint8_t track_motion(const sensors_place_t *p)
{
    if (!p->has_motion) { return GEN_SENSING_NAV_TRACK_MOTION_LOST; }
    switch (p->motion) {
    case SENSORS_PLACE_MOTION_STAND: return GEN_SENSING_NAV_TRACK_MOTION_STAND;
    case SENSORS_PLACE_MOTION_WALK: return GEN_SENSING_NAV_TRACK_MOTION_WALK;
    case SENSORS_PLACE_MOTION_RUN: return GEN_SENSING_NAV_TRACK_MOTION_RUN;
    case SENSORS_PLACE_MOTION_RIDE: return GEN_SENSING_NAV_TRACK_MOTION_RIDE;
    case SENSORS_PLACE_MOTION_MOVE: return GEN_SENSING_NAV_TRACK_MOTION_MOVE;
    default: return GEN_SENSING_NAV_TRACK_MOTION_STILL;
    }
}

static uint8_t track_source(sensors_place_source_t source)
{
    switch (source) {
    case SENSORS_PLACE_SOURCE_STEPS: return GEN_SENSING_NAV_TRACK_SOURCE_STEPS;
    case SENSORS_PLACE_SOURCE_GPS: return GEN_SENSING_NAV_TRACK_SOURCE_GPS;
    default: return GEN_SENSING_NAV_TRACK_SOURCE_FUSED;
    }
}

// A point needs a fix and a UTC time: without one it cannot be put on the journey's timeline (KEHOACH 3.20).
static void keep_point(int64_t now_us, const sensors_t *report, bool is_moving)
{
    const sensors_place_t *p = &report->place;
    if (!report->has_place || !p->has_fix || !report->has_utc_ms) { return; }
    const gen_sensing_track_point_t point = {
        .t_us = (uint64_t)now_us,
        .utc_ms = (uint64_t)report->utc_ms,
        .lat_e7 = p->lat_e7,
        .lon_e7 = p->lon_e7,
        .accuracy_dm = p->accuracy_dm,
        .alt_dm = p->has_alt_dm ? p->alt_dm : 0,
        .steps = p->has_steps ? p->steps : 0,
        .motion = track_motion(p),
        .source = track_source(p->source),
        .flags = (uint8_t)((is_moving ? GEN_SENSING_NAV_TRACK_FLAG_MOVING : 0) |
                           (p->has_alt_dm ? GEN_SENSING_NAV_TRACK_FLAG_ALT : 0)),
    };
    track_place(now_us, &point);
}

static void keep_stops(int64_t now_us)
{
    dsp_nav_stop_t stop;
    while (s_filter != NULL && dsp_nav_take_stop(s_filter, &stop)) {
        int64_t start_ms, end_ms;
        if (!stop.place.has_fix || !sys_time_utc_ms(stop.start_us, &start_ms) ||
            !sys_time_utc_ms(stop.end_us, &end_ms)) {
            continue;
        }
        const gen_sensing_track_stop_t record = {
            .start_utc_ms = (uint64_t)start_ms,
            .end_utc_ms = (uint64_t)end_ms,
            .lat_e7 = stop.place.lat_e7,
            .lon_e7 = stop.place.lon_e7,
            .accuracy_dm = isfinite(stop.place.accuracy_m)
                               ? clamp_u32(stop.place.accuracy_m * 10.0f, ACCURACY_DM_MAX)
                               : ACCURACY_DM_MAX,
        };
        track_stop(now_us, &record);
    }
}

static void read_and_report(int64_t now_us)
{
    sensors_t report = {.boot = s_cfg.boot, .uptime_s = (uint32_t)(now_us / US_PER_S)};
    drv_ir_state_t ir;
    drv_ir_read(&ir);
    report.ir = (sensors_ir_t){.active = ir.active, .hits = ir.hits};
    read_gps(now_us, &report.gps);
    read_place(&report);
    report.has_utc_ms = sys_time_utc_ms(now_us, &report.utc_ms);
    read_motion(&report);
    read_adc(&report);
    taskENTER_CRITICAL(&s_latest_lock);
    s_latest = report;
    s_read_once = true;
    taskEXIT_CRITICAL(&s_latest_lock);
    s_do.reads++;
    const bool is_moving = moving(&report);
    keep_point(now_us, &report, is_moving);
    const uint32_t due = is_moving ? READS_PER_MOVING_REPORT : READS_PER_REPORT;
    // A flip undone within report_min_s is no news (KEHOACH 3.20).
    if (s_do.reads < READS_PER_REPORT_MIN || (!something_changed(&report) && s_do.reads < due)) { return; }
    s_do.has_place = report.has_place;
    s_do.place = report.place;
    s_do.gps = report.gps;
    s_do.ir = report.ir;
    s_do.clock_reported = report.has_utc_ms;
    s_do.reads = 0;
    net_mqtt_publish_sensors(&report);
}

static void publish_place(void)
{
    dsp_nav_place_t place;
    const bool has = s_filter != NULL && !s_do.imu_lost && dsp_nav_latest(s_filter, &place);
    if (has && place.t_us == s_published_us) { return; }
    s_published_us = has ? place.t_us : 0;
    portENTER_CRITICAL(&s_nav.lock);
    s_nav.has_now = has;
    if (has) { s_nav.now = place; }
    portEXIT_CRITICAL(&s_nav.lock);
}

// A shutter past the lag takes its lagged place, which holds the GPS fixes after it (KEHOACH 3.20).
static void settle_shutter(int64_t now_us)
{
    portENTER_CRITICAL(&s_nav.lock);
    const bool pending = s_nav.has_shutter && !s_nav.settled;
    const int64_t shutter_us = s_nav.shutter_us;
    portEXIT_CRITICAL(&s_nav.lock);
    const int64_t age_us = now_us - shutter_us;
    dsp_nav_place_t place;
    if (!pending || age_us < SETTLED_US || age_us > SETTLE_LATEST_US || s_filter == NULL || s_do.imu_lost ||
        !dsp_nav_place_at(s_filter, shutter_us, &place) ||
        llabs(place.t_us - shutter_us) > GEN_SENSING_NAV_TICK_MS * US_PER_MS) {
        return;
    }
    portENTER_CRITICAL(&s_nav.lock);
    if (s_nav.has_shutter && s_nav.shutter_us == shutter_us) {
        s_nav.at_shutter = place;
        s_nav.settled = true;
    }
    portEXIT_CRITICAL(&s_nav.lock);
}

static void count_cost(int64_t now_us)
{
    if (s_filter == NULL) { return; }
    s_cost.spent_us += s_cost.step_us;
    s_cost.worst_us = s_cost.step_us > s_cost.worst_us ? s_cost.step_us : s_cost.worst_us;
    s_cost.step_us = 0;
    s_cost.steps++;
    if (s_cost.since_us == 0) { s_cost.since_us = now_us; }
    if (now_us - s_cost.since_us < NAV_COST_REPORT_S * US_PER_S) { return; }
    ESP_LOGI(TAG, "positioning: %" PRIu32 " ticks, %" PRId64 " us a tick on average, %" PRId64 " us at most",
             s_cost.steps, s_cost.spent_us / s_cost.steps, s_cost.worst_us);
    memset(&s_cost, 0, sizeof(s_cost));
    s_cost.since_us = now_us;
}

void svc_sensors_step(void)
{
    const int64_t now_us = esp_timer_get_time();
    take_raw();
    watch_imu(now_us);
    if (s_filter != NULL && s_do.imu_lost) {
        dsp_nav_imu_lost(s_filter, now_us);
        s_cost.step_us += esp_timer_get_time() - now_us;
    }
    publish_place();
    settle_shutter(now_us);
    keep_stops(now_us);
    navlog_tick(now_us);
    if (++s_do.ticks % TICKS_PER_READ == 0) { read_and_report(now_us); }
    count_cost(now_us);
}

void svc_sensors_store(uint32_t wait_ms)
{
    const size_t got =
        xMessageBufferReceive(s_cfg.card, s_vet_message, sizeof(s_vet_message), pdMS_TO_TICKS(wait_ms));
    if (got < GEN_SENSING_NAV_LOG_RECORD_BYTES) {
        navlog_flush();
        track_flush();
        return;
    }
    gen_sensing_nav_record_t record;
    memcpy(&record, s_vet_message, sizeof(record));
    if (track_owns(record.type)) {
        track_store(s_vet_message, got);
    } else {
        navlog_store(s_vet_message, got);
    }
}

void svc_sensors_nav_log(uint32_t seconds)
{
    navlog_request(seconds);
}

void svc_sensors_shutter(uint32_t boot, uint32_t capture_seq, int64_t at_us)
{
    navlog_shutter(boot, capture_seq, at_us);
    portENTER_CRITICAL(&s_nav.lock);
    s_nav.has_shutter = s_nav.has_now;
    s_nav.settled = false;
    s_nav.shutter_us = at_us;
    s_nav.at_shutter = s_nav.now;
    portEXIT_CRITICAL(&s_nav.lock);
}

bool svc_sensors_reading_at(int64_t shutter_us, sensors_t *out)
{
    taskENTER_CRITICAL(&s_latest_lock);
    const bool any = s_read_once;
    if (any) { *out = s_latest; }
    taskEXIT_CRITICAL(&s_latest_lock);
    dsp_nav_place_t place;
    portENTER_CRITICAL(&s_nav.lock);
    const bool held = s_nav.has_shutter && s_nav.shutter_us == shutter_us;
    if (held) { place = s_nav.at_shutter; }
    portEXIT_CRITICAL(&s_nav.lock);
    // No filtered place at that shutter: the reading's own place stands, the GPS-only one without an IMU.
    if (any && held) {
        place_of_nav(&place, &out->place);
        out->has_place = true;
    }
    return any;
}
