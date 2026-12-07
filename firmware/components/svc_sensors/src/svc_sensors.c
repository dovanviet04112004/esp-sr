#include "svc_sensors.h"

#include <stdbool.h>
#include <string.h>

#include "drv_gps.h"
#include "drv_gps/place.h"
#include "drv_i2c.h"
#include "drv_i2c/ads1115.h"
#include "drv_i2c/mpu6500.h"
#include "drv_ir.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "gen_payload.h"
#include "gen_vision.h"
#include "net_mqtt.h"
#include "sys_time.h"

#define US_PER_S 1000000
#define US_PER_MS 1000
#define MS_PER_S 1000
#define TICKS_PER_REPORT (GEN_VISION_SENSORS_REPORT_S * MS_PER_S / GEN_VISION_SENSORS_PERIOD_MS)

static const char *TAG = "svc_sensors";

static struct {
    uint32_t boot;
    uint32_t ticks;
    bool motion_ready;
    bool adc_ready;
    bool clock_reported; // the last report carried utcMs
    drv_i2c_ads1115_t adc;
    sensors_gps_t gps;
    sensors_ir_t ir;
} s_sensors;

// PSRAM: the held place's ~3 KB would crowd internal RAM, which detect borrows (KEHOACH 3.19).
static drv_gps_place_t *s_place;
static sensors_t s_latest;
static bool s_read_once;
static portMUX_TYPE s_latest_lock = portMUX_INITIALIZER_UNLOCKED;

static svc_sensors_up_t s_up;

static bool opened(const char *device, esp_err_t err)
{
    if (err != ESP_OK) { ESP_LOGE(TAG, "no %s: %s", device, esp_err_to_name(err)); }
    return err == ESP_OK;
}

void svc_sensors_init(const svc_sensors_config_t *cfg)
{
    s_sensors.boot = cfg->boot;
    s_place = heap_caps_calloc(1, sizeof(*s_place), MALLOC_CAP_SPIRAM);
    (void)opened("gps position filter", s_place != NULL ? ESP_OK : ESP_ERR_NO_MEM);
    s_up.gps = opened("gps", drv_gps_init());
    s_up.ir = opened("infrared", drv_ir_init());
    if (!opened("i2c", drv_i2c_init())) { return; }
    s_sensors.motion_ready = opened("mpu6500", drv_i2c_mpu6500_init());
    s_sensors.adc_ready = opened("ads1115", drv_i2c_ads1115_init(&s_sensors.adc));
    s_up.imu = s_sensors.motion_ready;
    s_up.adc = s_sensors.adc_ready;
}

svc_sensors_up_t svc_sensors_up(void)
{
    return s_up;
}

static void read_gps(sensors_gps_t *gps)
{
    drv_gps_fix_t fix;
    drv_gps_poll(&fix);
    if (fix.has_time) { sys_time_offer((int64_t)fix.utc_s * MS_PER_S, fix.utc_heard_us, "GPS"); }
    const int64_t now_ms = esp_timer_get_time() / US_PER_MS;
    // has_time marks an RMC heard since the last poll: each one is one fix for the place filter.
    if (s_place != NULL && fix.has_time && fix.has_fix) { (void)drv_gps_place_add(s_place, &fix, now_ms); }
    drv_gps_place_report_t place = {0};
    const bool placed = s_place != NULL && drv_gps_place_get(s_place, now_ms, &place);
    *gps = (sensors_gps_t){
        .has_fix = placed,
        .lat_e7 = place.lat_e7,
        .lon_e7 = place.lon_e7,
        .moving = place.moving,
        .has_moving = placed,
        .still_s = place.still_s,
        .has_still_s = placed && !place.moving,
        .speed_cm_s = fix.speed_cm_s,
        .has_speed_cm_s = fix.has_speed,
        .satellites = fix.satellites,
        .in_view = fix.in_view,
        .antenna_open = fix.antenna_open,
        .hdop_e1 = fix.hdop_e1,
        .has_hdop_e1 = fix.has_hdop,
        .fix_quality = fix.fix_quality,
        .has_fix_quality = fix.has_quality,
        .mode = {fix.mode, '\0'},
        .has_mode = fix.mode != '\0',
    };
}

static void read_motion(sensors_t *report)
{
    drv_i2c_mpu6500_sample_t sample;
    report->has_motion = s_sensors.motion_ready && drv_i2c_mpu6500_read(&sample) == ESP_OK;
    if (!report->has_motion) { return; }
    report->motion.accel_mg_count = DRV_I2C_MPU6500_AXES;
    report->motion.gyro_dps_e1_count = DRV_I2C_MPU6500_AXES;
    memcpy(report->motion.accel_mg, sample.accel_mg, sizeof(sample.accel_mg));
    memcpy(report->motion.gyro_dps_e1, sample.gyro_dps_e1, sizeof(sample.gyro_dps_e1));
    report->motion.temp_ce1 = sample.temp_c_e1;
}

static void read_adc(sensors_t *report)
{
    report->has_adc = s_sensors.adc_ready && drv_i2c_ads1115_step(&s_sensors.adc) == ESP_OK;
    if (!report->has_adc) { return; }
    report->adc.channels_mv_count = DRV_I2C_ADS1115_CHANNELS;
    memcpy(report->adc.channels_mv, s_sensors.adc.channel_mv, sizeof(s_sensors.adc.channel_mv));
}

static bool something_changed(const sensors_t *report)
{
    return report->ir.active != s_sensors.ir.active || report->ir.hits != s_sensors.ir.hits ||
           report->gps.has_fix != s_sensors.gps.has_fix ||
           report->gps.has_still_s != s_sensors.gps.has_still_s ||
           report->gps.antenna_open != s_sensors.gps.antenna_open ||
           report->has_utc_ms != s_sensors.clock_reported;
}

void svc_sensors_step(void)
{
    sensors_t report = {.boot = s_sensors.boot, .uptime_s = (uint32_t)(esp_timer_get_time() / US_PER_S)};
    drv_ir_state_t ir;
    drv_ir_read(&ir);
    report.ir = (sensors_ir_t){.active = ir.active, .hits = ir.hits};
    read_gps(&report.gps);
    report.has_utc_ms = sys_time_utc_ms(esp_timer_get_time(), &report.utc_ms);
    read_motion(&report);
    read_adc(&report);
    taskENTER_CRITICAL(&s_latest_lock);
    s_latest = report;
    s_read_once = true;
    taskEXIT_CRITICAL(&s_latest_lock);
    s_sensors.ticks++;
    if (!something_changed(&report) && s_sensors.ticks < TICKS_PER_REPORT) { return; }
    s_sensors.gps = report.gps;
    s_sensors.ir = report.ir;
    s_sensors.clock_reported = report.has_utc_ms;
    s_sensors.ticks = 0;
    net_mqtt_publish_sensors(&report);
}

bool svc_sensors_latest(sensors_t *out)
{
    taskENTER_CRITICAL(&s_latest_lock);
    const bool any = s_read_once;
    if (any) { *out = s_latest; }
    taskEXIT_CRITICAL(&s_latest_lock);
    return any;
}
