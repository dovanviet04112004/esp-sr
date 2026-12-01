#include <stdio.h>

#include "app_events.h"
#include "esp_app_desc.h"
#include "esp_log.h"
#include "esp_system.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/queue.h"
#include "net_mqtt.h"
#include "net_ota.h"
#include "net_wifi.h"
#include "sys_storage.h"
#include "sys_storage/ota.h"

static const char *TAG = "recovery";

static EventGroupHandle_t s_system;

static bool link_up(void)
{
    const EventBits_t bits = xEventGroupWaitBits(s_system, APP_BIT_WIFI_OK, pdFALSE, pdTRUE,
                                                 pdMS_TO_TICKS(CONFIG_NET_OTA_LINK_WAIT_S * 1000));
    return (bits & APP_BIT_WIFI_OK) != 0;
}

static void boot_app(void)
{
    if (sys_storage_ota_boot_app() == ESP_OK) { esp_restart(); }
    ESP_LOGE(TAG, "ota_0 holds no sound image: waiting for down/ota");
}

static bool fetched(const sys_storage_ota_request_t *request)
{
    for (int attempt = 1; attempt <= CONFIG_NET_OTA_RETRIES; attempt++) {
        const storage_ota_result_t result = link_up() ? net_ota_fetch(request) : STORAGE_OTA_RESULT_NO_LINK;
        sys_storage_ota_result_set(result);
        ESP_LOGW(TAG, "fetch %d of %d of %s: result %d", attempt, CONFIG_NET_OTA_RETRIES, request->url,
                 (int)result);
        if (result == STORAGE_OTA_RESULT_OK) { return true; }
        if (attempt < CONFIG_NET_OTA_RETRIES) { vTaskDelay(pdMS_TO_TICKS(CONFIG_NET_OTA_RETRY_S * 1000)); }
    }
    return false;
}

// A firmware request stays until the new firmware confirms itself; a model image needs no confirmation
// (KEHOACH 7.6).
static void serve(const sys_storage_ota_request_t *request)
{
    if (fetched(request)) {
        if (request->kind == STORAGE_OTA_KIND_MODELS) { sys_storage_ota_request_clear(); }
        boot_app();
        return;
    }
    sys_storage_ota_request_clear();
    if (sys_storage_ota_app_sound()) { boot_app(); }
}

static void start_link(QueueHandle_t asked, char *fw, size_t fw_bytes)
{
    static char device_id[GEN_TOPIC_DEVICE_ID_MAX + 1];
    if (sys_storage_device_id(device_id, sizeof(device_id)) != ESP_OK) { return; }
    if (net_wifi_init(s_system, device_id) != ESP_OK || net_wifi_apply() != ESP_OK) {
        ESP_LOGE(TAG, "no Wi-Fi in NVS wifi/");
        return;
    }
    const char *version = esp_app_get_description()->version;
    if (snprintf(fw, fw_bytes, "recovery-%s", version) >= (int)fw_bytes) {
        ESP_LOGW(TAG, "status fw cut short: version %s is too long", version);
    }
    const net_mqtt_config_t mqtt = {
        .device_id = device_id, .fw_version = fw, .system = s_system, .ota = asked};
    if (net_mqtt_init() != ESP_OK || net_mqtt_start(&mqtt) != ESP_OK) { ESP_LOGE(TAG, "no MQTT session"); }
}

void app_main(void)
{
    static char fw[sizeof(((status_t *)NULL)->fw)];
    s_system = xEventGroupCreate();
    QueueHandle_t asked = xQueueCreate(1, sizeof(sys_storage_ota_request_t));
    if (s_system == NULL || asked == NULL || sys_storage_init_nvs() != ESP_OK) {
        ESP_LOGE(TAG, "cannot start: booting ota_0");
        boot_app();
        return;
    }
    start_link(asked, fw, sizeof(fw));
    sys_storage_ota_request_t request;
    if (sys_storage_ota_app_rolled_back()) {
        ESP_LOGE(TAG, "the new firmware never confirmed itself: trying it again after %d s without down/ota",
                 CONFIG_NET_OTA_APP_RETRY_S);
        sys_storage_ota_result_set(STORAGE_OTA_RESULT_ROLLED_BACK);
        sys_storage_ota_request_clear();
    } else if (sys_storage_ota_request_get(&request) == ESP_OK) {
        serve(&request);
    } else if (sys_storage_ota_app_sound()) {
        boot_app();
    }
    for (;;) {
        // A rolled-back ota_0 is tried again, so a firmware that only lacked a network heals (KEHOACH 7.6).
        if (xQueueReceive(asked, &request, pdMS_TO_TICKS(CONFIG_NET_OTA_APP_RETRY_S * 1000)) != pdTRUE) {
            if (sys_storage_ota_app_sound()) { boot_app(); }
        } else if (sys_storage_ota_request_set(&request) == ESP_OK) {
            serve(&request);
        }
    }
}
