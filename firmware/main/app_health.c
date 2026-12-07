#include "app_health.h"

#include <inttypes.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "app_config.h"
#include "esp_flash.h"
#include "esp_log.h"
#include "esp_psram.h"
#include "esp_rom_crc.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "gen_features.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "soc/soc_caps.h"
#include "storage_format.h"
#include "sys_storage/ota.h"
#if CONFIG_APP_SENSORS_ENABLE
#include "svc_sensors.h"
#endif
#if SOC_TEMP_SENSOR_SUPPORTED
#include "driver/temperature_sensor.h"
#endif

static const char *TAG = "app_health";

// The sensor measures best inside the range it is installed for: a board in a room or a closed box.
#define TEMP_RANGE_MIN_C (-10)
#define TEMP_RANGE_MAX_C 80
#define PCT 100U

#if CONFIG_APP_BOARD_C
#define BOARD_NAME "C"
#elif CONFIG_APP_BOARD_B
#define BOARD_NAME "B"
#else
#define BOARD_NAME ""
#endif

_Static_assert((int)STATUS_LAST_OTA_RESULT_REFUSED == (int)STORAGE_OTA_RESULT_REFUSED &&
                   (int)STATUS_LAST_OTA_RESULT_OK == (int)STORAGE_OTA_RESULT_OK,
               "status.schema.json lists lastOtaResult in storage_ota_result_t's order");

#if SOC_TEMP_SENSOR_SUPPORTED
static temperature_sensor_handle_t s_tsens;
#endif
static heartbeat_reset_reason_t s_reset = HEARTBEAT_RESET_REASON_UNKNOWN;
static char s_models[sizeof(((status_t *)NULL)->models)];
static char s_vision[sizeof(((status_t *)NULL)->vision)];
#if CONFIG_FREERTOS_GENERATE_RUN_TIME_STATS
static configRUN_TIME_COUNTER_TYPE s_idle[portNUM_PROCESSORS];
static int64_t s_since_us;
#endif

static heartbeat_reset_reason_t reason_of(esp_reset_reason_t reason)
{
    switch (reason) {
    case ESP_RST_POWERON: return HEARTBEAT_RESET_REASON_POWERON;
    case ESP_RST_EXT: return HEARTBEAT_RESET_REASON_EXT;
    case ESP_RST_SW: return HEARTBEAT_RESET_REASON_SW;
    case ESP_RST_PANIC: return HEARTBEAT_RESET_REASON_PANIC;
    case ESP_RST_INT_WDT: return HEARTBEAT_RESET_REASON_INT_WDT;
    case ESP_RST_TASK_WDT: return HEARTBEAT_RESET_REASON_TASK_WDT;
    case ESP_RST_WDT: return HEARTBEAT_RESET_REASON_WDT;
    case ESP_RST_DEEPSLEEP: return HEARTBEAT_RESET_REASON_DEEPSLEEP;
    case ESP_RST_BROWNOUT: return HEARTBEAT_RESET_REASON_BROWNOUT;
    case ESP_RST_SDIO: return HEARTBEAT_RESET_REASON_SDIO;
    case ESP_RST_USB: return HEARTBEAT_RESET_REASON_USB;
    case ESP_RST_JTAG: return HEARTBEAT_RESET_REASON_JTAG;
    case ESP_RST_EFUSE: return HEARTBEAT_RESET_REASON_EFUSE;
    case ESP_RST_PWR_GLITCH: return HEARTBEAT_RESET_REASON_PWR_GLITCH;
    case ESP_RST_CPU_LOCKUP: return HEARTBEAT_RESET_REASON_CPU_LOCKUP;
    default: return HEARTBEAT_RESET_REASON_UNKNOWN;
    }
}

void app_health_init(void)
{
    s_reset = reason_of(esp_reset_reason());
#if SOC_TEMP_SENSOR_SUPPORTED
    const temperature_sensor_config_t range =
        TEMPERATURE_SENSOR_CONFIG_DEFAULT(TEMP_RANGE_MIN_C, TEMP_RANGE_MAX_C);
    esp_err_t err = temperature_sensor_install(&range, &s_tsens);
    if (err == ESP_OK) { err = temperature_sensor_enable(s_tsens); }
    if (err != ESP_OK) {
        s_tsens = NULL;
        ESP_LOGW(TAG, "no chip temperature: %s", esp_err_to_name(err));
    }
#endif
    ESP_LOGI(TAG, "last reset: %s", heartbeat_reset_reason_str(s_reset));
}

void app_health_note_models(const uint8_t *header)
{
    const uint32_t crc = esp_rom_crc32_le(0, header, STORAGE_MODEL_HEADER_BYTES);
    snprintf(s_models, sizeof(s_models), "img-%08" PRIx32, crc);
    ESP_LOGI(TAG, "models %s", s_models);
}

#define NOTED_MAX 4 // parts app_boot opens itself
static struct {
    const char *kind;
    bool up;
} s_noted[NOTED_MAX];
static size_t s_noted_count;

#define PIN_ROW(name, part) {#name, APP_##name##_GPIO, #part}
static const struct {
    const char *name;
    int gpio;
    const char *part;
} PINS[] = {APP_PINS(PIN_ROW)};

void app_health_note_part(const char *kind, bool up)
{
    if (s_noted_count < NOTED_MAX) {
        s_noted[s_noted_count].kind = kind;
        s_noted[s_noted_count].up = up;
        s_noted_count++;
    }
}

static __attribute__((unused)) bool noted_up(const char *kind)
{
    for (size_t i = 0; i < s_noted_count; i++) {
        if (strcmp(s_noted[i].kind, kind) == 0) { return s_noted[i].up; }
    }
    return false;
}

static void add_part(hardware_t *out, const char *kind, const char *model, uint8_t count, bool up)
{
    if (out->parts_count >= sizeof(out->parts) / sizeof(out->parts[0])) { return; }
    hardware_parts_item_t *part = &out->parts[out->parts_count++];
    strlcpy(part->kind, kind, sizeof(part->kind));
    strlcpy(part->model, model, sizeof(part->model));
    part->count = count;
    part->up = up;
}

void app_health_hardware(hardware_t *out)
{
    memset(out, 0, sizeof(*out));
    strlcpy(out->chip, CONFIG_IDF_TARGET, sizeof(out->chip));
    strlcpy(out->board, BOARD_NAME, sizeof(out->board));
    uint32_t flash_bytes = 0;
    out->has_flash_bytes = esp_flash_get_size(NULL, &flash_bytes) == ESP_OK;
    out->flash_bytes = flash_bytes;
    out->psram_bytes = (uint32_t)esp_psram_get_size();
    out->has_psram_bytes = out->psram_bytes > 0;
    // A part counts as up once its driver opened; I2S has to, or the board never gets this far.
    add_part(out, "mic", APP_MIC_MODEL, CONFIG_APP_MIC_COUNT, true);
#if CONFIG_APP_SPEAKER_ENABLE
    add_part(out, "speaker", APP_SPEAKER_MODEL, 1, true);
#endif
#if CONFIG_APP_CAMERA_ENABLE
    add_part(out, "camera", APP_CAMERA_MODEL, 1, noted_up("camera"));
    add_part(out, "sd", APP_SD_MODEL, 1, noted_up("sd"));
#endif
#if CONFIG_APP_SENSORS_ENABLE
    const svc_sensors_up_t sensors = svc_sensors_up();
    add_part(out, "gps", APP_GPS_MODEL, 1, sensors.gps);
    add_part(out, "ir", APP_IR_MODEL, 1, sensors.ir);
    add_part(out, "imu", APP_IMU_MODEL, 1, sensors.imu);
    add_part(out, "adc", APP_ADC_MODEL, 1, sensors.adc);
#endif
    for (size_t i = 0;
         i < sizeof(PINS) / sizeof(PINS[0]) && out->pins_count < sizeof(out->pins) / sizeof(out->pins[0]);
         i++) {
        hardware_pins_item_t *pin = &out->pins[out->pins_count++];
        strlcpy(pin->name, PINS[i].name, sizeof(pin->name));
        pin->gpio = (uint8_t)PINS[i].gpio;
        strlcpy(pin->part, PINS[i].part, sizeof(pin->part));
    }
}

void app_health_note_vision(const uint8_t *header)
{
    const uint32_t crc = esp_rom_crc32_le(0, header, STORAGE_VISION_HEADER_BYTES);
    snprintf(s_vision, sizeof(s_vision), "vis-%08" PRIx32, crc);
    ESP_LOGI(TAG, "vision %s", s_vision);
}

void app_health_status(status_t *out)
{
    memset(out, 0, sizeof(*out));
    strlcpy(out->chip, CONFIG_IDF_TARGET, sizeof(out->chip));
    out->has_chip = true;
    strlcpy(out->board, BOARD_NAME, sizeof(out->board));
    out->has_board = out->board[0] != '\0';
    strlcpy(out->project, CONFIG_APP_PROJECT_KEY, sizeof(out->project));
    out->has_project = out->project[0] != '\0';
    for (size_t i = 0; i < GEN_FEATURE_COUNT && i < sizeof(out->features) / sizeof(out->features[0]); i++) {
        strlcpy(out->features[out->features_count++], GEN_FEATURES[i], sizeof(out->features[0]));
    }
    out->has_features = true;
    strlcpy(out->models, s_models, sizeof(out->models));
    out->has_models = s_models[0] != '\0';
    strlcpy(out->vision, s_vision, sizeof(out->vision));
    out->has_vision = s_vision[0] != '\0';
    out->last_ota_result = (status_last_ota_result_t)sys_storage_ota_result_get();
    out->has_last_ota_result = true;
}

#if CONFIG_FREERTOS_GENERATE_RUN_TIME_STATS
static void fill_core_load(heartbeat_t *hb)
{
    const int64_t now_us = esp_timer_get_time();
    const int64_t span_us = now_us - s_since_us;
    for (int core = 0; core < portNUM_PROCESSORS; core++) {
        TaskStatus_t idle_task;
        vTaskGetInfo(xTaskGetIdleTaskHandleForCore(core), &idle_task, pdFALSE, eRunning);
        const configRUN_TIME_COUNTER_TYPE idle = idle_task.ulRunTimeCounter;
        const configRUN_TIME_COUNTER_TYPE idle_us = idle - s_idle[core];
        s_idle[core] = idle;
        const uint32_t idle_pct = span_us > 0 ? (uint32_t)((uint64_t)idle_us * PCT / (uint64_t)span_us) : PCT;
        hb->core_load_pct[core] = (uint8_t)(PCT - (idle_pct < PCT ? idle_pct : PCT));
    }
    hb->core_load_pct_count = portNUM_PROCESSORS;
    hb->has_core_load_pct = true;
    s_since_us = now_us;
}
#endif

void app_health_fill(heartbeat_t *hb)
{
    strlcpy(hb->chip, CONFIG_IDF_TARGET, sizeof(hb->chip));
    hb->has_chip = true;
    strlcpy(hb->board, BOARD_NAME, sizeof(hb->board));
    hb->has_board = hb->board[0] != '\0';
    strlcpy(hb->models, s_models, sizeof(hb->models));
    hb->has_models = s_models[0] != '\0';
    strlcpy(hb->vision, s_vision, sizeof(hb->vision));
    hb->has_vision = s_vision[0] != '\0';
    hb->reset_reason = s_reset;
    hb->has_reset_reason = true;
#if SOC_TEMP_SENSOR_SUPPORTED
    float celsius = 0;
    if (s_tsens != NULL && temperature_sensor_get_celsius(s_tsens, &celsius) == ESP_OK) {
        hb->chip_temp_c = (int8_t)(celsius < 0 ? celsius - 0.5f : celsius + 0.5f);
        hb->has_chip_temp_c = true;
    }
#endif
#if CONFIG_FREERTOS_GENERATE_RUN_TIME_STATS
    fill_core_load(hb);
#endif
}
