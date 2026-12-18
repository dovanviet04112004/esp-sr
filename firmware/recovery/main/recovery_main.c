#include <inttypes.h>
#include <stdio.h>
#include <string.h>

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
#include "net_wifi/captive_dns.h"
#include "setup.h"
#include "storage_format.h"
#include "sys_storage.h"
#include "sys_storage/ota.h"

#define MS_PER_S 1000
#define TEND_MS 200 // a wait tends Wi-Fi this often, as net_task does

static const char *TAG = "recovery";

static EventGroupHandle_t s_system;
static status_t s_report;
static uint32_t s_pin; // the settings PIN the network picker asks for

static bool linked(void)
{
    return (xEventGroupGetBits(s_system) & APP_BIT_WIFI_OK) != 0;
}

// The remembered networks in turn, then the board's own Wi-Fi with its network picker (KEHOACH 7.6).
static void tend(void)
{
    const esp_err_t saved = net_wifi_tend();
    if (saved != ESP_OK) { ESP_LOGW(TAG, "networks not saved: %s", esp_err_to_name(saved)); }
    net_wifi_state_t wifi;
    net_wifi_state(&wifi);
    uint32_t ap_ip = 0;
    if (wifi.ap_on) {
        (void)setup_start(s_pin);
        if (net_wifi_ap_address(&ap_ip)) { (void)net_wifi_captive_dns_open(ap_ip); }
    } else {
        setup_stop();
        net_wifi_captive_dns_close();
    }
    net_wifi_captive_dns_serve();
    if (setup_take_scan()) { (void)net_wifi_scan(); }
    setup_join_t join;
    if (setup_take_join(&join)) {
        const esp_err_t err = net_wifi_try(join.ssid, join.password, 0);
        ESP_LOGW(TAG, "joining %s from the picker: %s", join.ssid, esp_err_to_name(err));
        memset(&join, 0, sizeof(join));
    }
}

// Waits up to wait_ms for a newer request, tending Wi-Fi meanwhile; a link that comes up ends a wait begun
// without one.
static bool wait_asked(QueueHandle_t asked, uint32_t wait_ms, bool until_link, sys_storage_ota_request_t *out)
{
    const bool was_down = !linked();
    for (uint32_t waited_ms = 0; waited_ms < wait_ms; waited_ms += TEND_MS) {
        const uint32_t slice_ms = wait_ms - waited_ms < TEND_MS ? wait_ms - waited_ms : TEND_MS;
        if (xQueueReceive(asked, out, pdMS_TO_TICKS(slice_ms)) == pdTRUE) { return true; }
        tend();
        if (until_link && was_down && linked()) { return false; }
    }
    return false;
}

static bool link_up(void)
{
    for (uint32_t waited_ms = 0; !linked() && waited_ms < CONFIG_NET_OTA_LINK_WAIT_S * MS_PER_S;
         waited_ms += TEND_MS) {
        xEventGroupWaitBits(s_system, APP_BIT_WIFI_OK, pdFALSE, pdTRUE, pdMS_TO_TICKS(TEND_MS));
        tend();
    }
    return linked();
}

static void boot_app(void)
{
    if (sys_storage_ota_boot_app() == ESP_OK) { esp_restart(); }
    ESP_LOGE(TAG, "ota_0 holds no sound image: waiting for down/ota");
}

// The web follows a fetch through these reports; offline, the next connect carries the latest (KEHOACH 7.6).
static void report_progress(uint8_t done_pct, void *ctx)
{
    (void)ctx;
    s_report.ota_progress_pct = done_pct;
    s_report.has_ota_progress_pct = true;
    net_mqtt_report(&s_report);
}

static void report_result(storage_ota_result_t result)
{
    s_report.last_ota_result = (status_last_ota_result_t)result;
    s_report.has_ota_progress_pct = false;
    net_mqtt_report(&s_report);
}

static bool network_failure(storage_ota_result_t result)
{
    return result == STORAGE_OTA_RESULT_NO_LINK || result == STORAGE_OTA_RESULT_FETCH_FAILED;
}

static bool newer_request(QueueHandle_t asked, uint32_t wait_s, sys_storage_ota_request_t *request)
{
    sys_storage_ota_request_t next;
    if (!wait_asked(asked, wait_s * MS_PER_S, true, &next)) { return false; }
    if (sys_storage_ota_request_set(&next) != ESP_OK) { return false; }
    *request = next;
    return true;
}

static bool fetched(QueueHandle_t asked, sys_storage_ota_request_t *request)
{
    int failures = 0;
    uint32_t wait_s = CONFIG_NET_OTA_RETRY_S;
    for (;;) {
        const storage_ota_result_t result =
            link_up() ? net_ota_fetch(request, report_progress, NULL) : STORAGE_OTA_RESULT_NO_LINK;
        sys_storage_ota_result_set(result);
        report_result(result);
        if (result == STORAGE_OTA_RESULT_OK) { return true; }
        const bool network = network_failure(result);
        // A half-written slot has nothing to go back to; the server still holds the image (KEHOACH 7.6).
        if (!(network && sys_storage_ota_partial())) { failures++; }
        const uint32_t next_s = network ? wait_s : (uint32_t)CONFIG_NET_OTA_RETRY_S;
        if (failures >= CONFIG_NET_OTA_RETRIES) {
            ESP_LOGW(TAG, "fetch of %s: result %d, %d failures counted: given up", request->url, (int)result,
                     failures);
            return false;
        }
        ESP_LOGW(TAG, "fetch of %s: result %d, %d of %d failures counted, next in %" PRIu32 " s",
                 request->url, (int)result, failures, CONFIG_NET_OTA_RETRIES, next_s);
        if (newer_request(asked, next_s, request)) {
            failures = 0;
            wait_s = CONFIG_NET_OTA_RETRY_S;
        } else if (network) {
            wait_s = wait_s * 2 < CONFIG_NET_OTA_RETRY_MAX_S ? wait_s * 2 : CONFIG_NET_OTA_RETRY_MAX_S;
        }
    }
}

// A firmware request stays until the new firmware confirms itself; a model image needs no confirmation
// (KEHOACH 7.6).
static void serve(QueueHandle_t asked, sys_storage_ota_request_t *request)
{
    if (fetched(asked, request)) {
        if (request->kind != STORAGE_OTA_KIND_FIRMWARE) { sys_storage_ota_request_clear(); }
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
    if (net_wifi_init(s_system, device_id) != ESP_OK) {
        ESP_LOGE(TAG, "no Wi-Fi driver");
        return;
    }
    if (sys_storage_get_u32(STORAGE_NS_WEB, STORAGE_KEY_WEB_PIN, &s_pin) != ESP_OK) { s_pin = 0; }
    char ap_ssid[NET_WIFI_SSID_BYTES + 1];
    net_wifi_setup_name(device_id, ap_ssid);
    if (net_wifi_enable_setup(ap_ssid) != ESP_OK) { ESP_LOGE(TAG, "no own Wi-Fi %s", ap_ssid); }
    // No network remembered still goes on: the board's own Wi-Fi comes up at once to take one.
    if (net_wifi_apply() != ESP_OK) { ESP_LOGE(TAG, "no Wi-Fi in NVS wifi/"); }
    const char *version = esp_app_get_description()->version;
    if (snprintf(fw, fw_bytes, "recovery-%s", version) >= (int)fw_bytes) {
        ESP_LOGW(TAG, "status fw cut short: version %s is too long", version);
    }
    s_report = (status_t){.has_chip = true,
                          .last_ota_result = (status_last_ota_result_t)sys_storage_ota_result_get(),
                          .has_last_ota_result = true};
    strlcpy(s_report.chip, CONFIG_IDF_TARGET, sizeof(s_report.chip));
    const net_mqtt_config_t mqtt = {
        .device_id = device_id, .fw_version = fw, .system = s_system, .ota = asked, .report = &s_report};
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
    const bool rolled_back = sys_storage_ota_app_rolled_back();
    if (rolled_back) {
        const esp_reset_reason_t why = esp_reset_reason();
        // Power or the reset button cut the trial short, not the firmware: try it at once (KEHOACH 7.6).
        if (why == ESP_RST_POWERON || why == ESP_RST_EXT) { boot_app(); }
        ESP_LOGE(TAG, "the new firmware never confirmed itself: trying it again after %d s without down/ota",
                 CONFIG_NET_OTA_APP_RETRY_S);
        sys_storage_ota_result_set(STORAGE_OTA_RESULT_ROLLED_BACK);
        sys_storage_ota_request_clear();
    }
    // The status report reads the result here, so ROLLED_BACK is kept ahead of it (KEHOACH 10.10).
    start_link(asked, fw, sizeof(fw));
    sys_storage_ota_request_t request;
    if (!rolled_back && sys_storage_ota_request_get(&request) == ESP_OK) {
        serve(asked, &request);
    } else if (!rolled_back && sys_storage_ota_app_sound()) {
        boot_app();
    }
    for (;;) {
        // A rolled-back ota_0 is tried again, so a firmware that only lacked a network heals (KEHOACH 7.6).
        if (!wait_asked(asked, CONFIG_NET_OTA_APP_RETRY_S * MS_PER_S, false, &request)) {
            if (sys_storage_ota_app_sound()) { boot_app(); }
        } else if (sys_storage_ota_request_set(&request) == ESP_OK) {
            serve(asked, &request);
        }
    }
}
