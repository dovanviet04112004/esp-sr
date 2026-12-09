#include "svc_sensors.h"

#include <inttypes.h>
#include <stdbool.h>
#include <string.h>

#include "drv_gps.h"
#include "drv_gps/place.h"
#include "drv_i2c.h"
#include "drv_i2c/ads1115.h"
#include "drv_i2c/mpu6500.h"
#include "drv_ir.h"
#include "esp_attr.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "gen_payload.h"
#include "gen_vision.h"
#include "navlog.h"
#include "net_mqtt.h"
#include "sys_time.h"

#define US_PER_S 1000000LL
#define US_PER_MS 1000
#define MS_PER_S 1000
#define MG_PER_G 1000
#define E2 100
#define TICKS_PER_READ (GEN_VISION_SENSORS_PERIOD_MS / GEN_VISION_NAV_TICK_MS)
#define READS_PER_REPORT (GEN_VISION_SENSORS_REPORT_S * MS_PER_S / GEN_VISION_SENSORS_PERIOD_MS)
#define DRAINS_PER_TEMP (GEN_VISION_NAV_IMU_TEMP_S * MS_PER_S / GEN_VISION_NAV_IMU_DRAIN_MS)
#define DRAINS_PER_ADC (MS_PER_S / GEN_VISION_NAV_IMU_DRAIN_MS)
#define PERIOD_WINDOW_US (10 * US_PER_S) // one measure of the chip's period
#define RAW_MESSAGE_MAX_BYTES                                                                                \
    (GEN_VISION_NAV_LOG_RECORD_BYTES + GEN_VISION_NAV_LOG_IMU_BYTES +                                        \
     GEN_VISION_NAV_IMU_BATCH_MAX * DRV_I2C_MPU6500_SAMPLE_BYTES)

_Static_assert(GEN_VISION_SENSORS_PERIOD_MS % GEN_VISION_NAV_TICK_MS == 0, "a reading falls on a tick");
_Static_assert(GEN_VISION_NAV_LOG_NMEA_BYTES + DRV_GPS_NMEA_LINE_MAX_BYTES <=
                   GEN_VISION_NAV_LOG_IMU_BYTES + GEN_VISION_NAV_IMU_BATCH_MAX * DRV_I2C_MPU6500_SAMPLE_BYTES,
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
    sensors_gps_t gps;
    sensors_ir_t ir;
} s_do;
static EXT_RAM_BSS_ATTR uint8_t s_do_message[RAW_MESSAGE_MAX_BYTES];

// PSRAM: the held place's ~3 KB would crowd internal RAM, which detect borrows (KEHOACH 3.19).
static drv_gps_place_t *s_place;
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
    s_dong.period_us = US_PER_S / GEN_VISION_NAV_IMU_RATE_HZ;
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
    s_do.imu_lost = true;
}

svc_sensors_up_t svc_sensors_up(void)
{
    return s_up;
}

static bool send_raw(uint8_t type, const void *head, size_t head_bytes, const void *tail, size_t tail_bytes)
{
    const size_t bytes = head_bytes + tail_bytes;
    if (s_cfg.raw == NULL || GEN_VISION_NAV_LOG_RECORD_BYTES + bytes > sizeof(s_dong_message)) {
        return false;
    }
    const gen_vision_nav_record_t record = {.type = type, .bytes = (uint16_t)bytes};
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
                            ((int64_t)GEN_VISION_NAV_IMU_PERIOD_TAU_S * US_PER_S);
    s_dong.period_us = (uint32_t)((int64_t)s_dong.period_us + step_us);
    s_dong.window_since_us = now_us;
    s_dong.window_samples = 0;
}

static void drain_imu(int64_t now_us)
{
    drv_i2c_mpu6500_raw_t samples[GEN_VISION_NAV_IMU_BATCH_MAX];
    size_t got = 0;
    bool overflowed = false;
    if (drv_i2c_mpu6500_drain(samples, GEN_VISION_NAV_IMU_BATCH_MAX, &got, &overflowed) != ESP_OK) {
        s_dong.bus_errors++;
        s_dong.gap = true;
        return;
    }
    if (overflowed) {
        s_dong.overflows++;
        s_dong.gap = true;
        const gen_vision_nav_event_t event = {
            .t_us = (uint64_t)now_us, .code = GEN_VISION_NAV_LOG_EVENT_OVERFLOW, .a = s_dong.overflows};
        (void)send_raw(GEN_VISION_NAV_LOG_TYPE_EVENT, &event, sizeof(event), NULL, 0);
    }
    if (got == 0) { return; }
    measure_period(now_us, got);
    const gen_vision_nav_imu_t head = {
        .t_us = (uint64_t)now_us,
        .period_us = s_dong.period_us,
        .count = (uint16_t)got,
        .flags = s_dong.gap ? GEN_VISION_NAV_LOG_IMU_FLAG_GAP : 0,
    };
    // A batch sb_imu cannot take is lost, so the next one says samples are missing ahead of it.
    s_dong.gap =
        !send_raw(GEN_VISION_NAV_LOG_TYPE_IMU, &head, sizeof(head), samples, got * sizeof(samples[0]));
}

static void send_sentence(void *ctx, const char *line, size_t bytes, int64_t heard_us)
{
    (void)ctx;
    const gen_vision_nav_nmea_t head = {.t_us = (uint64_t)heard_us};
    (void)send_raw(GEN_VISION_NAV_LOG_TYPE_NMEA, &head, sizeof(head), line, bytes);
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
    const gen_vision_nav_temp_t temp = {.t_us = (uint64_t)now_us, .temp_ce1 = temp_c_e1};
    (void)send_raw(GEN_VISION_NAV_LOG_TYPE_TEMP, &temp, sizeof(temp), NULL, 0);
}

static void step_adc(void)
{
    const bool read = drv_i2c_ads1115_step(&s_dong.adc) == ESP_OK;
    portENTER_CRITICAL(&s_shared_lock);
    s_shared.has_adc = read;
    memcpy(s_shared.adc_mv, s_dong.adc.channel_mv, sizeof(s_shared.adc_mv));
    portEXIT_CRITICAL(&s_shared_lock);
}

void svc_sensors_drain(void)
{
    const int64_t now_us = esp_timer_get_time();
    if (s_up.imu) { drain_imu(now_us); }
    if (s_up.gps) { drv_gps_drain(send_sentence, NULL); }
    s_dong.drains++;
    if (s_up.imu && s_dong.drains % DRAINS_PER_TEMP == 0) { read_temp(now_us); }
    if (s_up.adc && s_dong.drains % DRAINS_PER_ADC == 0) { step_adc(); }
}

static void take_sentence(const uint8_t *payload, size_t bytes)
{
    gen_vision_nav_nmea_t head;
    memcpy(&head, payload, sizeof(head));
    if (!drv_gps_take((const char *)payload + sizeof(head), bytes - sizeof(head), (int64_t)head.t_us)) {
        return;
    }
    drv_gps_fix(&s_do.fix);
    if (!s_do.fix.has_time) { return; }
    sys_time_offer((int64_t)s_do.fix.utc_s * MS_PER_S, s_do.fix.utc_heard_us, "GPS");
    // Each timed RMC is one fix for the place filter, on esp_timer like drv_gps_place_get's clock.
    if (s_place != NULL && s_do.fix.has_fix) {
        (void)drv_gps_place_add(s_place, &s_do.fix, s_do.fix.utc_heard_us / US_PER_MS);
    }
}

static void take_batch(const uint8_t *payload, size_t bytes)
{
    gen_vision_nav_imu_t head;
    memcpy(&head, payload, sizeof(head));
    if (head.count == 0 || bytes != sizeof(head) + head.count * sizeof(drv_i2c_mpu6500_raw_t)) { return; }
    memcpy(&s_do.imu_latest, payload + sizeof(head) + (head.count - 1) * sizeof(drv_i2c_mpu6500_raw_t),
           sizeof(s_do.imu_latest));
    s_do.imu_heard_us = (int64_t)head.t_us;
}

static void take_raw(void)
{
    size_t got;
    while (s_cfg.raw != NULL && (got = xMessageBufferReceive(s_cfg.raw, s_do_message, sizeof(s_do_message),
                                                             0)) >= GEN_VISION_NAV_LOG_RECORD_BYTES) {
        gen_vision_nav_record_t record;
        memcpy(&record, s_do_message, sizeof(record));
        const uint8_t *payload = s_do_message + sizeof(record);
        if (record.bytes != got - sizeof(record)) { continue; }
        if (record.type == GEN_VISION_NAV_LOG_TYPE_IMU && record.bytes >= GEN_VISION_NAV_LOG_IMU_BYTES) {
            take_batch(payload, record.bytes);
        } else if (record.type == GEN_VISION_NAV_LOG_TYPE_NMEA &&
                   record.bytes > GEN_VISION_NAV_LOG_NMEA_BYTES) {
            take_sentence(payload, record.bytes);
        }
        navlog_record(s_do_message, got);
    }
}

static void watch_imu(int64_t now_us)
{
    if (!s_up.imu) { return; }
    const bool lost =
        s_do.imu_heard_us == 0 || now_us - s_do.imu_heard_us > GEN_VISION_NAV_IMU_FAIL_S * US_PER_S;
    if (lost == s_do.imu_lost) { return; }
    s_do.imu_lost = lost;
    navlog_event(now_us, lost ? GEN_VISION_NAV_LOG_EVENT_IMU_LOST : GEN_VISION_NAV_LOG_EVENT_IMU_BACK, 0);
    if (lost) {
        ESP_LOGW(TAG, "imu silent %d s: %" PRIu32 " overflows, %" PRIu32 " dropped, %" PRIu32 " bus errors",
                 GEN_VISION_NAV_IMU_FAIL_S, s_dong.overflows, s_dong.dropped, s_dong.bus_errors);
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

static bool something_changed(const sensors_t *report)
{
    return report->ir.active != s_do.ir.active || report->ir.hits != s_do.ir.hits ||
           report->gps.has_fix != s_do.gps.has_fix || report->gps.has_still_s != s_do.gps.has_still_s ||
           report->gps.antenna_open != s_do.gps.antenna_open || report->has_utc_ms != s_do.clock_reported;
}

static void read_and_report(int64_t now_us)
{
    sensors_t report = {.boot = s_cfg.boot, .uptime_s = (uint32_t)(now_us / US_PER_S)};
    drv_ir_state_t ir;
    drv_ir_read(&ir);
    report.ir = (sensors_ir_t){.active = ir.active, .hits = ir.hits};
    read_gps(now_us, &report.gps);
    report.has_utc_ms = sys_time_utc_ms(now_us, &report.utc_ms);
    read_motion(&report);
    read_adc(&report);
    taskENTER_CRITICAL(&s_latest_lock);
    s_latest = report;
    s_read_once = true;
    taskEXIT_CRITICAL(&s_latest_lock);
    s_do.reads++;
    if (!something_changed(&report) && s_do.reads < READS_PER_REPORT) { return; }
    s_do.gps = report.gps;
    s_do.ir = report.ir;
    s_do.clock_reported = report.has_utc_ms;
    s_do.reads = 0;
    net_mqtt_publish_sensors(&report);
}

void svc_sensors_step(void)
{
    const int64_t now_us = esp_timer_get_time();
    take_raw();
    watch_imu(now_us);
    navlog_tick(now_us);
    if (++s_do.ticks % TICKS_PER_READ == 0) { read_and_report(now_us); }
}

void svc_sensors_store(uint32_t wait_ms)
{
    navlog_store(wait_ms);
}

void svc_sensors_nav_log(uint32_t seconds)
{
    navlog_request(seconds);
}

void svc_sensors_shutter(uint32_t boot, uint32_t capture_seq, int64_t at_us)
{
    navlog_shutter(boot, capture_seq, at_us);
}

bool svc_sensors_latest(sensors_t *out)
{
    taskENTER_CRITICAL(&s_latest_lock);
    const bool any = s_read_once;
    if (any) { *out = s_latest; }
    taskEXIT_CRITICAL(&s_latest_lock);
    return any;
}
