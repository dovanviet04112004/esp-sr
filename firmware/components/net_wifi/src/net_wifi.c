#include "net_wifi.h"

#include <stdbool.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>

#include "app_events.h"
#include "esp_check.h"
#include "esp_event.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "mdns.h"
#include "sys_storage.h"

#define BACKOFF_MIN_MS 1000 // KEHOACH 7.2: 1 s doubling up to 30 s, never giving up
#define BACKOFF_MAX_MS 30000
#define TRY_RETRY_MS 1000
#define FAILS_MAX 2 // one failure twice ends a try or moves on
#define TRY_KICK_MS 200
#define SCAN_WAIT_S 10 // a scan the station keeps refusing is dropped
#define SCAN_RECORDS_MAX 32
#define RSSI_EVERY_US 1000000
#define AP_CHANNEL 1
#define PASSWORD_MIN_BYTES 8
#define US_PER_MS 1000
#define US_PER_S 1000000

static const char *TAG = "net_wifi";
#define AP_PREFIX "esp-sr-" // own Wi-Fi name, then the id's last 4 (KEHOACH 7.2)
#define AP_SUFFIX_CHARS 4
// DHCP option 114 (RFC 8910) points phones at the page; esp_netif keeps this pointer, not a copy.
static char s_portal_uri[] = "http://192.168.4.1/";

typedef struct {
    net_wifi_state_t view;
    net_wifi_network_t networks[NET_WIFI_NETWORKS_MAX];
    size_t network_count;
    net_wifi_network_t known[STORAGE_WIFI_KNOWN_MAX]; // names only, for the page
    size_t known_count;
    bool has_saved; // a network is remembered: the station rejoins it
    bool try_joined;
    net_wifi_fail_t try_fail;
    uint8_t handshake_fails;
    uint8_t missing_fails;
    uint8_t held_fails; // failures in a row of the held network
    bool joined_now;    // an address came since the last tend
    bool scan_done;
    bool scan_wanted;
    int64_t unjoined_since_us; // 0 while joined
} shared_t;

static EventGroupHandle_t s_system;
static esp_netif_t *s_netif;
static esp_netif_t *s_ap_netif; // made the first time the own Wi-Fi rises
static esp_timer_handle_t s_retry_timer;
static uint32_t s_backoff_ms = BACKOFF_MIN_MS;
static net_wifi_stats_t s_stats;
static wifi_ps_type_t s_ps = WIFI_PS_MIN_MODEM;
static bool s_ready;
static bool s_started;
static char s_ap_ssid[NET_WIFI_SSID_BYTES + 1];
static portMUX_TYPE s_lock = portMUX_INITIALIZER_UNLOCKED;
static shared_t *s;                   // s_lock: sys_evt writes; net_task, trang_task read
static storage_wifi_known_t *s_known; // net_task only: newest first, passwords included
static uint8_t s_held;                // net_task only: the remembered network in the station
static bool s_known_dirty;            // net_task only: the list differs from NVS
static storage_wifi_net_t s_try;      // net_task only, wiped when the try ends
static int64_t s_try_until_us;        // net_task only; 0 when no try runs
static int64_t s_confirm_us;          // net_task only: wait for net_wifi_confirm; 0 none
static int64_t s_confirm_until_us;    // net_task only; 0 until the try holds an address
static bool s_confirmed;              // net_task only
static int64_t s_scan_asked_us;       // net_task only
static int64_t s_rssi_at_us;          // net_task only
static wifi_ap_record_t *s_records;   // net_task only, made at the first scan

static void join(void *arg)
{
    const esp_err_t err = esp_wifi_connect();
    if (err != ESP_OK) { ESP_LOGW(TAG, "connect: %s", esp_err_to_name(err)); }
}

static void retry_in(uint32_t ms)
{
    esp_timer_stop(s_retry_timer);
    esp_timer_start_once(s_retry_timer, (uint64_t)ms * US_PER_MS);
}

static void retry_later(void)
{
    retry_in(s_backoff_ms);
    s_backoff_ms = s_backoff_ms * 2 > BACKOFF_MAX_MS ? BACKOFF_MAX_MS : s_backoff_ms * 2;
}

static net_wifi_fail_t fail_of(uint16_t reason)
{
    switch (reason) {
    case WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT:
    case WIFI_REASON_HANDSHAKE_TIMEOUT:
    case WIFI_REASON_AUTH_FAIL:
    case WIFI_REASON_MIC_FAILURE: return NET_WIFI_FAIL_WRONG_PASSWORD;
    case WIFI_REASON_NO_AP_FOUND:
    case WIFI_REASON_NO_AP_FOUND_W_COMPATIBLE_SECURITY:
    case WIFI_REASON_NO_AP_FOUND_IN_AUTHMODE_THRESHOLD:
    case WIFI_REASON_NO_AP_FOUND_IN_RSSI_THRESHOLD: return NET_WIFI_FAIL_NO_NETWORK;
    default: return NET_WIFI_FAIL_NONE;
    }
}

static void on_drop(uint16_t reason)
{
    const net_wifi_fail_t fail = fail_of(reason);
    portENTER_CRITICAL(&s_lock);
    s->view.joined = false;
    s->view.ip = 0;
    if (s->unjoined_since_us == 0) { s->unjoined_since_us = esp_timer_get_time(); }
    const bool trying = s->view.trying;
    const bool saved = s->has_saved;
    if (trying && fail == NET_WIFI_FAIL_WRONG_PASSWORD) { s->handshake_fails++; }
    if (trying && fail == NET_WIFI_FAIL_NO_NETWORK) { s->missing_fails++; }
    if (!trying && fail != NET_WIFI_FAIL_NONE && s->held_fails < UINT8_MAX) { s->held_fails++; }
    const bool ended = trying && (s->handshake_fails >= FAILS_MAX || s->missing_fails >= FAILS_MAX);
    if (ended && s->try_fail == NET_WIFI_FAIL_NONE) { s->try_fail = fail; }
    portEXIT_CRITICAL(&s_lock);
    if (trying) {
        if (!ended) { retry_in(TRY_RETRY_MS); }
        return;
    }
    ESP_LOGW(TAG, "down, reason %u, next try in %u ms", (unsigned)reason, (unsigned)s_backoff_ms);
    if (saved) { retry_later(); }
}

static void on_wifi_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    if (id == WIFI_EVENT_STA_START) {
        portENTER_CRITICAL(&s_lock);
        const bool rejoins = s->has_saved || s->view.trying;
        portEXIT_CRITICAL(&s_lock);
        if (rejoins) { join(NULL); }
    } else if (id == WIFI_EVENT_STA_DISCONNECTED) {
        const wifi_event_sta_disconnected_t *event = data;
        xEventGroupClearBits(s_system, APP_BIT_WIFI_OK);
        s_stats.disconnects++;
        s_stats.last_reason = event->reason;
        on_drop(event->reason);
    } else if (id == WIFI_EVENT_SCAN_DONE) {
        portENTER_CRITICAL(&s_lock);
        s->scan_done = true;
        portEXIT_CRITICAL(&s_lock);
    }
}

static void on_ip_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    if (id == IP_EVENT_STA_GOT_IP) {
        const ip_event_got_ip_t *event = data;
        s_backoff_ms = BACKOFF_MIN_MS;
        s_stats.connects++;
        wifi_ap_record_t ap = {0};
        esp_wifi_sta_get_ap_info(&ap);
        ESP_LOGI(TAG, "up: " IPSTR ", rssi %d dBm, channel %u", IP2STR(&event->ip_info.ip), ap.rssi,
                 (unsigned)ap.primary);
        portENTER_CRITICAL(&s_lock);
        s->view.joined = true;
        s->view.ip = event->ip_info.ip.addr;
        s->view.rssi_dbm = ap.rssi;
        s->unjoined_since_us = 0;
        s->held_fails = 0;
        s->joined_now = true;
        if (s->view.trying) { s->try_joined = true; }
        portEXIT_CRITICAL(&s_lock);
        xEventGroupSetBits(s_system, APP_BIT_WIFI_OK);
    } else if (id == IP_EVENT_STA_LOST_IP) {
        xEventGroupClearBits(s_system, APP_BIT_WIFI_OK);
        portENTER_CRITICAL(&s_lock);
        s->view.joined = false;
        s->view.ip = 0;
        if (s->unjoined_since_us == 0) { s->unjoined_since_us = esp_timer_get_time(); }
        portEXIT_CRITICAL(&s_lock);
    }
}

esp_err_t net_wifi_init(EventGroupHandle_t system, const char *hostname)
{
    if (system == NULL) { return ESP_ERR_INVALID_ARG; }
    if (s_ready) { return ESP_ERR_INVALID_STATE; }
    s_system = system;
    s = heap_caps_calloc_prefer(1, sizeof(*s), 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT,
                                MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    s_known = heap_caps_calloc_prefer(1, sizeof(*s_known), 2, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT,
                                      MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (s == NULL || s_known == NULL) { return ESP_ERR_NO_MEM; }
    s->unjoined_since_us = esp_timer_get_time();
    ESP_RETURN_ON_ERROR(esp_netif_init(), TAG, "netif");
    const esp_err_t loop = esp_event_loop_create_default();
    if (loop != ESP_OK && loop != ESP_ERR_INVALID_STATE) { return loop; }
    s_netif = esp_netif_create_default_wifi_sta();
    if (s_netif == NULL) { return ESP_FAIL; }
    if (hostname != NULL) { ESP_RETURN_ON_ERROR(esp_netif_set_hostname(s_netif, hostname), TAG, "hostname"); }
    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    // The driver would otherwise keep its own copy of the credentials in NVS: only sys_storage writes NVS.
    cfg.nvs_enable = 0;
    ESP_RETURN_ON_ERROR(esp_wifi_init(&cfg), TAG, "wifi init");
    ESP_RETURN_ON_ERROR(
        esp_event_handler_instance_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_wifi_event, NULL, NULL), TAG,
        "wifi events");
    ESP_RETURN_ON_ERROR(
        esp_event_handler_instance_register(IP_EVENT, ESP_EVENT_ANY_ID, on_ip_event, NULL, NULL), TAG,
        "ip events");
    const esp_timer_create_args_t retry = {.callback = join, .name = "wifi_retry"};
    ESP_RETURN_ON_ERROR(esp_timer_create(&retry, &s_retry_timer), TAG, "timer");
    ESP_RETURN_ON_ERROR(esp_wifi_set_mode(WIFI_MODE_STA), TAG, "mode");
    ESP_RETURN_ON_ERROR(esp_wifi_set_ps(s_ps), TAG, "power save");
    s_ready = true;
    return ESP_OK;
}

void net_wifi_setup_name(const char *device_id, char *out)
{
    const size_t named = strlen(device_id);
    snprintf(out, NET_WIFI_SSID_BYTES + 1, AP_PREFIX "%.*s", AP_SUFFIX_CHARS,
             named >= AP_SUFFIX_CHARS ? device_id + named - AP_SUFFIX_CHARS : device_id);
}

esp_err_t net_wifi_enable_setup(const char *ap_ssid)
{
    if (!s_ready) { return ESP_ERR_INVALID_STATE; }
    if (ap_ssid == NULL || ap_ssid[0] == '\0' || strlen(ap_ssid) > NET_WIFI_SSID_BYTES) {
        return ESP_ERR_INVALID_ARG;
    }
    strlcpy(s_ap_ssid, ap_ssid, sizeof(s_ap_ssid));
    portENTER_CRITICAL(&s_lock);
    strlcpy(s->view.ap_ssid, ap_ssid, sizeof(s->view.ap_ssid));
    portEXIT_CRITICAL(&s_lock);
    // The own Wi-Fi's name is also the board's .local name, the one on its label (KEHOACH 7.2).
    esp_err_t named = mdns_init();
    if (named == ESP_OK) { named = mdns_hostname_set(ap_ssid); }
    if (named != ESP_OK) { ESP_LOGW(TAG, "no .local name: %s", esp_err_to_name(named)); }
    return ESP_OK;
}

static esp_err_t load(const char *ssid, const char *password)
{
    esp_timer_stop(s_retry_timer);
    if (s_started) { esp_wifi_disconnect(); }
    wifi_config_t cfg = {0};
    memcpy(cfg.sta.ssid, ssid, strlen(ssid));
    memcpy(cfg.sta.password, password, strlen(password));
    cfg.sta.threshold.authmode = password[0] != '\0' ? WIFI_AUTH_WPA2_PSK : WIFI_AUTH_OPEN;
    const esp_err_t err = esp_wifi_set_config(WIFI_IF_STA, &cfg);
    memset(&cfg, 0, sizeof(cfg));
    return err;
}

// Started radios join on STA_START; a running one gets a nudge, as a drop it left may raise no event.
static esp_err_t start_or_kick(uint32_t delay_ms)
{
    if (s_started) {
        retry_in(delay_ms);
        return ESP_OK;
    }
    ESP_RETURN_ON_ERROR(esp_wifi_start(), TAG, "start");
    s_started = true;
    return ESP_OK;
}

static int find_known(const char *ssid)
{
    for (uint8_t i = 0; i < s_known->count; i++) {
        if (strcmp(s_known->nets[i].ssid, ssid) == 0) { return i; }
    }
    return -1;
}

// The page sees names and whether a password is kept; the passwords stay with net_task.
static void publish_known(void)
{
    portENTER_CRITICAL(&s_lock);
    for (uint8_t i = 0; i < s_known->count; i++) {
        strlcpy(s->known[i].ssid, s_known->nets[i].ssid, sizeof(s->known[i].ssid));
        s->known[i].rssi_dbm = 0;
        s->known[i].secure = s_known->nets[i].pass[0] != '\0';
    }
    s->known_count = s_known->count;
    s->has_saved = s_known->count > 0;
    if (!s->view.trying) {
        strlcpy(s->view.ssid, s_known->count > 0 ? s_known->nets[s_held].ssid : "", sizeof(s->view.ssid));
    }
    portEXIT_CRITICAL(&s_lock);
}

// Newest first: the network goes to the head, the oldest falls off past STORAGE_WIFI_KNOWN_MAX.
static void remember(const char *ssid, const char *password)
{
    const int at = find_known(ssid);
    const uint8_t keep = at >= 0                                   ? (uint8_t)at
                         : s_known->count < STORAGE_WIFI_KNOWN_MAX ? s_known->count
                                                                   : STORAGE_WIFI_KNOWN_MAX - 1;
    memmove(&s_known->nets[1], &s_known->nets[0], keep * sizeof(s_known->nets[0]));
    strlcpy(s_known->nets[0].ssid, ssid, sizeof(s_known->nets[0].ssid));
    strlcpy(s_known->nets[0].pass, password, sizeof(s_known->nets[0].pass));
    if (at < 0 && s_known->count < STORAGE_WIFI_KNOWN_MAX) { s_known->count++; }
    s_known->format = STORAGE_WIFI_KNOWN_FORMAT;
    s_held = 0;
    s_known_dirty = true;
    publish_known();
}

static void read_known(void)
{
    if (sys_storage_get_blob(STORAGE_NS_WIFI, STORAGE_KEY_WIFI_KNOWN, s_known, sizeof(*s_known)) != ESP_OK ||
        s_known->format != STORAGE_WIFI_KNOWN_FORMAT || s_known->count > STORAGE_WIFI_KNOWN_MAX) {
        memset(s_known, 0, sizeof(*s_known));
        s_known->format = STORAGE_WIFI_KNOWN_FORMAT;
    }
    for (uint8_t i = 0; i < s_known->count; i++) {
        s_known->nets[i].ssid[sizeof(s_known->nets[i].ssid) - 1] = '\0';
        s_known->nets[i].pass[sizeof(s_known->nets[i].pass) - 1] = '\0';
    }
}

static esp_err_t join_held(uint32_t delay_ms)
{
    const storage_wifi_net_t *net = &s_known->nets[s_held];
    ESP_RETURN_ON_ERROR(load(net->ssid, net->pass), TAG, "config");
    publish_known();
    ESP_LOGI(TAG, "joining %s (%u of %u remembered)", net->ssid, (unsigned)s_held + 1,
             (unsigned)s_known->count);
    return start_or_kick(delay_ms);
}

esp_err_t net_wifi_apply(void)
{
    if (!s_ready) { return ESP_ERR_INVALID_STATE; }
    read_known();
    storage_wifi_net_t head = {0};
    esp_err_t err = sys_storage_get_str(STORAGE_NS_WIFI, STORAGE_KEY_SSID, head.ssid, sizeof(head.ssid));
    if (err == ESP_OK) {
        err = sys_storage_get_str(STORAGE_NS_WIFI, STORAGE_KEY_PASS, head.pass, sizeof(head.pass));
        if (err == ESP_ERR_NOT_FOUND) { head.pass[0] = '\0'; }
        const int at = find_known(head.ssid);
        if (at != 0 || strcmp(s_known->nets[0].pass, head.pass) != 0) { remember(head.ssid, head.pass); }
    }
    memset(&head, 0, sizeof(head));
    s_held = 0;
    publish_known();
    if (s_known->count == 0) { return ESP_ERR_NOT_FOUND; }
    s_backoff_ms = BACKOFF_MIN_MS;
    return join_held(TRY_KICK_MS);
}

esp_err_t net_wifi_try(const char *ssid, const char *password, uint16_t confirm_s)
{
    if (!s_ready || s_try_until_us != 0) { return ESP_ERR_INVALID_STATE; }
    if (ssid == NULL || password == NULL) { return ESP_ERR_INVALID_ARG; }
    const int known = find_known(ssid);
    if (password[0] == '\0' && known >= 0) { password = s_known->nets[known].pass; }
    const size_t ssid_bytes = strlen(ssid);
    const size_t password_bytes = strlen(password);
    if (ssid_bytes == 0 || ssid_bytes > NET_WIFI_SSID_BYTES || password_bytes > NET_WIFI_PASSWORD_BYTES ||
        (password_bytes > 0 && password_bytes < PASSWORD_MIN_BYTES)) {
        return ESP_ERR_INVALID_ARG;
    }
    portENTER_CRITICAL(&s_lock);
    s->view.trying = true;
    s->view.failed = NET_WIFI_FAIL_NONE;
    strlcpy(s->view.ssid, ssid, sizeof(s->view.ssid));
    s->try_joined = false;
    s->try_fail = NET_WIFI_FAIL_NONE;
    s->handshake_fails = 0;
    s->missing_fails = 0;
    portEXIT_CRITICAL(&s_lock);
    strlcpy(s_try.ssid, ssid, sizeof(s_try.ssid));
    strlcpy(s_try.pass, password, sizeof(s_try.pass));
    s_confirm_us = (int64_t)confirm_s * US_PER_S;
    s_confirm_until_us = 0;
    s_confirmed = false;
    s_try_until_us = esp_timer_get_time() + (int64_t)CONFIG_NET_WIFI_TRY_S * US_PER_S;
    esp_err_t err = load(ssid, password);
    if (err == ESP_OK) { err = start_or_kick(TRY_KICK_MS); }
    ESP_LOGI(TAG, "trying %s: %s", ssid, esp_err_to_name(err));
    if (err != ESP_OK) {
        portENTER_CRITICAL(&s_lock);
        s->try_fail = NET_WIFI_FAIL_TIMEOUT;
        portEXIT_CRITICAL(&s_lock);
    }
    return ESP_OK;
}

void net_wifi_confirm(void)
{
    if (s_try_until_us != 0) { s_confirmed = true; }
}

static void forget_station(void)
{
    esp_timer_stop(s_retry_timer);
    esp_wifi_disconnect();
    wifi_config_t none = {0};
    esp_wifi_set_config(WIFI_IF_STA, &none);
}

esp_err_t net_wifi_forget(const char *ssid)
{
    if (!s_ready || s_try_until_us != 0) { return ESP_ERR_INVALID_STATE; }
    if (ssid == NULL) { return ESP_ERR_INVALID_ARG; }
    const int at = find_known(ssid);
    if (at < 0) { return ESP_ERR_NOT_FOUND; }
    memmove(&s_known->nets[at], &s_known->nets[at + 1], (s_known->count - at - 1) * sizeof(s_known->nets[0]));
    s_known->count--;
    memset(&s_known->nets[s_known->count], 0, sizeof(s_known->nets[0]));
    s_known_dirty = true;
    ESP_LOGI(TAG, "forgot %s, %u remembered", ssid, (unsigned)s_known->count);
    const bool held = at == s_held;
    if (at < s_held) { s_held--; }
    if (!held) {
        publish_known();
        return ESP_OK;
    }
    s_held = 0;
    if (s_known->count > 0) { return join_held(TRY_KICK_MS); }
    forget_station();
    publish_known();
    return ESP_OK;
}

esp_err_t net_wifi_scan(void)
{
    if (!s_ready || !s_started || s_try_until_us != 0) { return ESP_ERR_INVALID_STATE; }
    s_scan_asked_us = esp_timer_get_time();
    portENTER_CRITICAL(&s_lock);
    s->scan_wanted = true;
    s->view.scanning = true;
    portEXIT_CRITICAL(&s_lock);
    return ESP_OK;
}

static bool continuation(uint8_t byte, uint8_t lo, uint8_t hi)
{
    return byte >= lo && byte <= hi;
}

// The page gets SSIDs as WebSocket text, which a browser drops whole on one byte that is not UTF-8.
static bool printable_utf8(const uint8_t *text)
{
    size_t i = 0;
    while (text[i] != 0) {
        const uint8_t lead = text[i];
        if (lead < 0x80) {
            if (lead < 0x20 || lead == 0x7F) { return false; }
            i++;
            continue;
        }
        const size_t more = lead >= 0xC2 && lead <= 0xDF   ? 1
                            : lead >= 0xE0 && lead <= 0xEF ? 2
                            : lead >= 0xF0 && lead <= 0xF4 ? 3
                                                           : 0;
        if (more == 0) { return false; }
        const uint8_t lo = lead == 0xE0 ? 0xA0 : lead == 0xF0 ? 0x90 : 0x80;
        const uint8_t hi = lead == 0xED ? 0x9F : lead == 0xF4 ? 0x8F : 0xBF;
        if (!continuation(text[i + 1], lo, hi)) { return false; }
        for (size_t k = 2; k <= more; k++) {
            if (!continuation(text[i + k], 0x80, 0xBF)) { return false; }
        }
        i += more + 1;
    }
    return i > 0;
}

static int stronger_first(const void *a, const void *b)
{
    return ((const wifi_ap_record_t *)b)->rssi - ((const wifi_ap_record_t *)a)->rssi;
}

static void read_scan(void)
{
    uint16_t count = SCAN_RECORDS_MAX;
    if (s_records == NULL) {
        s_records = heap_caps_calloc_prefer(SCAN_RECORDS_MAX, sizeof(*s_records), 2,
                                            MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT, MALLOC_CAP_8BIT);
    }
    if (s_records == NULL || esp_wifi_scan_get_ap_records(&count, s_records) != ESP_OK) { count = 0; }
    qsort(s_records, count, sizeof(*s_records), stronger_first);
    portENTER_CRITICAL(&s_lock);
    size_t kept = 0;
    for (uint16_t i = 0; i < count && kept < NET_WIFI_NETWORKS_MAX; i++) {
        const wifi_ap_record_t *one = &s_records[i];
        bool seen = !printable_utf8(one->ssid);
        for (size_t k = 0; k < kept && !seen; k++) {
            seen = strcmp(s->networks[k].ssid, (const char *)one->ssid) == 0;
        }
        if (seen) { continue; }
        net_wifi_network_t *slot = &s->networks[kept++];
        strlcpy(slot->ssid, (const char *)one->ssid, sizeof(slot->ssid));
        slot->rssi_dbm = one->rssi;
        slot->secure = one->authmode != WIFI_AUTH_OPEN && one->authmode != WIFI_AUTH_OWE;
    }
    s->network_count = kept;
    s->view.scanning = false;
    portEXIT_CRITICAL(&s_lock);
    ESP_LOGI(TAG, "scan: %u heard, %u named", (unsigned)count, (unsigned)kept);
}

static void take_scan(int64_t now)
{
    portENTER_CRITICAL(&s_lock);
    const bool done = s->scan_done;
    const bool wanted = s->scan_wanted;
    s->scan_done = false;
    portEXIT_CRITICAL(&s_lock);
    if (done) {
        read_scan();
        return;
    }
    if (!wanted) { return; }
    const wifi_scan_config_t scan = {.show_hidden = false};
    const esp_err_t err = esp_wifi_scan_start(&scan, false);
    if (err != ESP_OK && now - s_scan_asked_us < (int64_t)SCAN_WAIT_S * US_PER_S) { return; }
    portENTER_CRITICAL(&s_lock);
    s->scan_wanted = false;
    s->view.scanning = err == ESP_OK;
    portEXIT_CRITICAL(&s_lock);
    if (err != ESP_OK) { ESP_LOGW(TAG, "scan refused: %s", esp_err_to_name(err)); }
}

static void refresh_rssi(int64_t now)
{
    if (now < s_rssi_at_us) { return; }
    s_rssi_at_us = now + RSSI_EVERY_US;
    wifi_ap_record_t ap = {0};
    if (esp_wifi_sta_get_ap_info(&ap) != ESP_OK) { return; }
    portENTER_CRITICAL(&s_lock);
    s->view.rssi_dbm = ap.rssi;
    portEXIT_CRITICAL(&s_lock);
}

static void end_try(int64_t now)
{
    if (s_try_until_us == 0) { return; }
    portENTER_CRITICAL(&s_lock);
    bool joined = s->try_joined;
    net_wifi_fail_t fail = s->try_fail;
    portEXIT_CRITICAL(&s_lock);
    if (!joined && fail == NET_WIFI_FAIL_NONE && now < s_try_until_us) { return; }
    if (!joined && fail == NET_WIFI_FAIL_NONE) { fail = NET_WIFI_FAIL_TIMEOUT; }
    // A try from afar keeps its network only once the caller saw the broker on it (KEHOACH 7.2).
    if (joined && s_confirm_us > 0 && !s_confirmed) {
        if (s_confirm_until_us == 0) { s_confirm_until_us = now + s_confirm_us; }
        portENTER_CRITICAL(&s_lock);
        s->view.confirming = now < s_confirm_until_us;
        portEXIT_CRITICAL(&s_lock);
        if (now < s_confirm_until_us) { return; }
        joined = false;
        fail = NET_WIFI_FAIL_NO_SERVER;
    }
    s_try_until_us = 0;
    s_confirm_us = 0;
    portENTER_CRITICAL(&s_lock);
    s->view.trying = false;
    s->view.confirming = false;
    s->view.failed = joined ? NET_WIFI_FAIL_NONE : fail;
    s->joined_now = false;
    portEXIT_CRITICAL(&s_lock);
    if (joined) {
        remember(s_try.ssid, s_try.pass);
        ESP_LOGI(TAG, "joined %s, remembered first", s_try.ssid);
    } else {
        ESP_LOGW(TAG, "try of %s failed (%d), back to the remembered network", s_try.ssid, (int)fail);
    }
    memset(&s_try, 0, sizeof(s_try));
    if (joined) { return; }
    if (s_known->count > 0) {
        join_held(TRY_KICK_MS);
        return;
    }
    forget_station();
    publish_known();
}

// Two failures in a row of the network held pass the station to the next one remembered (KEHOACH 7.2).
static void follow_held(void)
{
    portENTER_CRITICAL(&s_lock);
    const bool joined_now = s->joined_now;
    const bool stuck = s->held_fails >= FAILS_MAX;
    s->joined_now = false;
    if (stuck) { s->held_fails = 0; }
    portEXIT_CRITICAL(&s_lock);
    if (s_try_until_us != 0 || s_known->count == 0) { return; }
    if (joined_now && s_held != 0) {
        const storage_wifi_net_t held = s_known->nets[s_held];
        remember(held.ssid, held.pass);
        return;
    }
    if (stuck && s_known->count > 1) {
        s_held = (uint8_t)((s_held + 1) % s_known->count);
        join_held(s_backoff_ms);
    }
}

static void ap_start(void)
{
    if (s_ap_netif == NULL) {
        s_ap_netif = esp_netif_create_default_wifi_ap();
        if (s_ap_netif == NULL) {
            ESP_LOGE(TAG, "own Wi-Fi: no netif");
            return;
        }
        const esp_err_t uri = esp_netif_dhcps_option(
            s_ap_netif, ESP_NETIF_OP_SET, ESP_NETIF_CAPTIVEPORTAL_URI, s_portal_uri, strlen(s_portal_uri));
        if (uri != ESP_OK) { ESP_LOGW(TAG, "DHCP portal option: %s", esp_err_to_name(uri)); }
    }
    wifi_config_t ap = {.ap = {.channel = AP_CHANNEL,
                               .authmode = WIFI_AUTH_OPEN,
                               .max_connection = CONFIG_NET_WIFI_AP_STATIONS}};
    memcpy(ap.ap.ssid, s_ap_ssid, strlen(s_ap_ssid));
    ap.ap.ssid_len = strlen(s_ap_ssid);
    esp_err_t err = esp_wifi_set_mode(WIFI_MODE_APSTA);
    if (err == ESP_OK) { err = esp_wifi_set_config(WIFI_IF_AP, &ap); }
    if (err == ESP_OK && !s_started) {
        err = esp_wifi_start();
        s_started = err == ESP_OK;
    }
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "own Wi-Fi %s: %s", s_ap_ssid, esp_err_to_name(err));
        return;
    }
    portENTER_CRITICAL(&s_lock);
    s->view.ap_on = true;
    s->view.ap_off_at_us = 0;
    portEXIT_CRITICAL(&s_lock);
    ESP_LOGI(TAG, "own Wi-Fi %s up, page at %s", s_ap_ssid, s_portal_uri);
}

bool net_wifi_ap_address(uint32_t *ip)
{
    esp_netif_ip_info_t info;
    if (ip == NULL || s_ap_netif == NULL || esp_netif_get_ip_info(s_ap_netif, &info) != ESP_OK ||
        info.ip.addr == 0) {
        return false;
    }
    *ip = info.ip.addr;
    return true;
}

static void ap_stop(void)
{
    const esp_err_t err = esp_wifi_set_mode(WIFI_MODE_STA);
    esp_wifi_set_ps(s_ps);
    portENTER_CRITICAL(&s_lock);
    s->view.ap_on = err != ESP_OK;
    s->view.ap_off_at_us = 0;
    portEXIT_CRITICAL(&s_lock);
    ESP_LOGI(TAG, "own Wi-Fi off: %s", esp_err_to_name(err));
}

static void tend_ap(int64_t now)
{
    if (s_ap_ssid[0] == '\0') { return; }
    portENTER_CRITICAL(&s_lock);
    const bool joined = s->view.joined;
    const bool ap_on = s->view.ap_on;
    const bool saved = s->has_saved;
    const bool trying = s->view.trying;
    const int64_t since = s->unjoined_since_us;
    const int64_t off_at = s->view.ap_off_at_us;
    if (ap_on && joined && off_at == 0) {
        s->view.ap_off_at_us = now + (int64_t)CONFIG_NET_WIFI_AP_LINGER_S * US_PER_S;
    }
    if (ap_on && !joined) { s->view.ap_off_at_us = 0; }
    portEXIT_CRITICAL(&s_lock);
    const bool stale = since != 0 && now - since >= (int64_t)CONFIG_NET_WIFI_SETUP_AFTER_S * US_PER_S;
    if (!ap_on && !joined && !trying && (!saved || stale)) { ap_start(); }
    if (ap_on && joined && off_at != 0 && now >= off_at) { ap_stop(); }
}

// The list first, then its head where the console, the recovery app and older firmware read it (KEHOACH 6.2).
static esp_err_t save_known(void)
{
    esp_err_t err = sys_storage_set_blob(STORAGE_NS_WIFI, STORAGE_KEY_WIFI_KNOWN, s_known, sizeof(*s_known));
    const storage_wifi_net_t *head = &s_known->nets[0];
    if (err == ESP_OK && s_known->count == 0) {
        err = sys_storage_erase(STORAGE_NS_WIFI, STORAGE_KEY_SSID);
        if (err == ESP_OK) { err = sys_storage_erase(STORAGE_NS_WIFI, STORAGE_KEY_PASS); }
    } else if (err == ESP_OK) {
        err = sys_storage_set_str(STORAGE_NS_WIFI, STORAGE_KEY_SSID, head->ssid);
        if (err == ESP_OK) {
            err = head->pass[0] != '\0' ? sys_storage_set_str(STORAGE_NS_WIFI, STORAGE_KEY_PASS, head->pass)
                                        : sys_storage_erase(STORAGE_NS_WIFI, STORAGE_KEY_PASS);
        }
    }
    ESP_LOGI(TAG, "%u remembered networks kept: %s", (unsigned)s_known->count, esp_err_to_name(err));
    return err;
}

esp_err_t net_wifi_tend(void)
{
    if (!s_ready) { return ESP_ERR_INVALID_STATE; }
    const int64_t now = esp_timer_get_time();
    take_scan(now);
    refresh_rssi(now);
    end_try(now);
    follow_held();
    tend_ap(now);
    if (!s_known_dirty) { return ESP_OK; }
    s_known_dirty = false;
    return save_known();
}

esp_err_t net_wifi_set_low_latency(bool on)
{
    if (!s_ready) { return ESP_ERR_INVALID_STATE; }
    s_ps = on ? WIFI_PS_NONE : WIFI_PS_MIN_MODEM;
    return esp_wifi_set_ps(s_ps);
}

void net_wifi_stats(net_wifi_stats_t *out)
{
    *out = s_stats;
    out->backoff_ms = s_backoff_ms;
    wifi_ap_record_t ap = {0};
    out->rssi_dbm = esp_wifi_sta_get_ap_info(&ap) == ESP_OK ? ap.rssi : 0;
}

void net_wifi_state(net_wifi_state_t *out)
{
    if (s == NULL) {
        memset(out, 0, sizeof(*out));
        return;
    }
    portENTER_CRITICAL(&s_lock);
    *out = s->view;
    portEXIT_CRITICAL(&s_lock);
}

size_t net_wifi_networks(net_wifi_network_t *out, size_t max)
{
    if (s == NULL) { return 0; }
    portENTER_CRITICAL(&s_lock);
    const size_t count = s->network_count < max ? s->network_count : max;
    memcpy(out, s->networks, count * sizeof(*out));
    portEXIT_CRITICAL(&s_lock);
    return count;
}

size_t net_wifi_known(net_wifi_network_t *out, size_t max)
{
    if (s == NULL) { return 0; }
    portENTER_CRITICAL(&s_lock);
    const size_t count = s->known_count < max ? s->known_count : max;
    memcpy(out, s->known, count * sizeof(*out));
    portEXIT_CRITICAL(&s_lock);
    return count;
}

static net_wifi_security_t security_of(wifi_auth_mode_t mode)
{
    switch (mode) {
    case WIFI_AUTH_OPEN: return NET_WIFI_SECURITY_OPEN;
    case WIFI_AUTH_WEP: return NET_WIFI_SECURITY_WEP;
    case WIFI_AUTH_WPA_PSK: return NET_WIFI_SECURITY_WPA;
    case WIFI_AUTH_WPA2_PSK:
    case WIFI_AUTH_WPA_WPA2_PSK: return NET_WIFI_SECURITY_WPA2;
    case WIFI_AUTH_WPA3_PSK: return NET_WIFI_SECURITY_WPA3;
    case WIFI_AUTH_WPA2_WPA3_PSK: return NET_WIFI_SECURITY_WPA2_WPA3;
    default: return NET_WIFI_SECURITY_OTHER;
    }
}

bool net_wifi_info(net_wifi_info_t *out)
{
    esp_netif_ip_info_t ip;
    wifi_ap_record_t ap = {0};
    if (s_netif == NULL || esp_netif_get_ip_info(s_netif, &ip) != ESP_OK || ip.ip.addr == 0 ||
        esp_wifi_sta_get_ap_info(&ap) != ESP_OK) {
        return false;
    }
    esp_netif_dns_info_t dns = {0};
    const bool has_dns = esp_netif_get_dns_info(s_netif, ESP_NETIF_DNS_MAIN, &dns) == ESP_OK;
    *out = (net_wifi_info_t){
        .netmask = ip.netmask.addr,
        .gateway = ip.gw.addr,
        .dns = has_dns ? dns.ip.u_addr.ip4.addr : 0,
        .channel = ap.primary,
        .security = security_of(ap.authmode),
    };
    memcpy(out->bssid, ap.bssid, sizeof(out->bssid));
    return true;
}
