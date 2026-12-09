#include "app_ota.h"

#include "app_events.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "sys_storage/ota.h"

static const char *TAG = "app_ota";

#define SOUND_BITS (APP_BIT_WIFI_OK | APP_BIT_MQTT_OK | APP_BIT_MODELS_OK)
#define US_PER_S 1000000LL

static bool s_confirmed;

static void confirm_when_sound(EventGroupHandle_t system)
{
    if (s_confirmed || (xEventGroupGetBits(system) & SOUND_BITS) != SOUND_BITS ||
        esp_timer_get_time() < CONFIG_APP_OTA_SETTLE_S * US_PER_S) {
        return;
    }
    s_confirmed = true;
    // Running, with its models loaded: both slots are whole, whatever an update cut short left marked.
    if (sys_storage_ota_partial_clear() != ESP_OK) { ESP_LOGW(TAG, "a stale partial mark stays"); }
    if (!sys_storage_ota_pending()) { return; }
    const esp_err_t err = sys_storage_ota_confirm();
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "confirm the new firmware: %s", esp_err_to_name(err));
        return;
    }
    sys_storage_ota_request_clear();
    ESP_LOGI(TAG, "new firmware confirmed");
}

void app_ota_step(QueueHandle_t q_ota, EventGroupHandle_t system)
{
    confirm_when_sound(system);
    sys_storage_ota_request_t request;
    if (q_ota == NULL || xQueueReceive(q_ota, &request, 0) != pdTRUE) { return; }
    esp_err_t err = sys_storage_ota_request_set(&request);
    if (err == ESP_OK) { err = sys_storage_ota_boot_recovery(); }
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "update %s refused: %s", request.version, esp_err_to_name(err));
        return;
    }
    ESP_LOGW(TAG, "update %s from %s: restarting into the recovery app", request.version, request.url);
    esp_restart();
}
