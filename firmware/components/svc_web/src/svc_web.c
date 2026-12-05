#include "svc_web.h"

#include <inttypes.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#include "app_events.h"
#include "captive_dns.h"
#include "esp_heap_caps.h"
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "freertos/semphr.h"
#include "gen_payload.h"
#include "net_mqtt.h"
#include "net_wifi.h"

// IDF v6 calls no URI handler on a WebSocket handshake: the page's socket comes from its hook.
#if !CONFIG_HTTPD_WS_POST_HANDSHAKE_CB_SUPPORT
#error "svc_web needs CONFIG_HTTPD_WS_POST_HANDSHAKE_CB_SUPPORT=y"
#endif

#define STACK_BYTES 6144
#define SERVER_PRIORITY 5
#define SERVER_CORE 0
#define SOCKETS_MAX 4 // the WebSocket, the page, and a phone's network checks
#define LOCK_WAIT_MS 100
#define STEP_WAIT_MS 200
#define STEP_WAIT_AP_MS 20 // how long a phone's DNS query may wait for its answer
#define TICK_US 1000000    // a running take's clock moves on the page this often
#define STATUS_EVERY_US 5000000
#define SESSION_S 1800
#define TRIES_MAX 5
#define LOCKED_S 300
#define CLAIM_WAIT_S 15
#define BODY_BYTES 256
#define ACTION_BYTES 512 // web_action with SSID, password, token
#define TOKEN_HEX 32
#define STATE_TEXT_BYTES 24576
#define ERROR_TEXT_BYTES 64
#define SESSION_TEXT_BYTES 96
#define PIN_TEXT_BYTES 12 // a u32 at its widest
#define PORTAL_BYTES 32
#define RESULTS_MAX 8
#define TAKE_GRACE_S 30 // past seconds, a take svc_capture never ended
#define PASSWORD_MIN_BYTES 8
#define PRINTABLE_FIRST 0x20
#define PRINTABLE_LAST 0x7E
#define PERCENT_FULL 100
#define US_PER_MS 1000
#define US_PER_S 1000000

extern const uint8_t s_page_start[] asm("_binary_index_html_gz_start");
extern const uint8_t s_page_end[] asm("_binary_index_html_gz_end");

static const char *TAG = "svc_web";
static const char *const kApKey = "WIFI_AP_DEF"; // esp_netif's key of the default AP

typedef struct {
    sample_plan_t plan; // the work as q_plan last held it
    bool has_plan;
    sample_result_t results[RESULTS_MAX]; // newest first
    uint8_t results_count;
    char take_id[APP_SAMPLE_ID_BYTES]; // the take that runs; empty when none
    int64_t take_started_us;
    uint8_t take_seconds;
    bool stop_asked; // Dừng ahead of NOTE_ON: set NOTE_STOP once it rises
    app_sample_done_t done;
    bool has_done;
    char token[TOKEN_HEX + 1]; // the one session; empty when none
    int64_t token_until_us;
    uint32_t pin;
    uint8_t tries;
    int64_t locked_until_us;
    bool has_claim;
    web_state_claim_state_t claim_state;
    int64_t claim_at_us; // asked at while ASKING, gone at while OFFERED
    char claim_url[sizeof(((claim_offer_t *)NULL)->url)];
    svc_web_settings_t settings;
    svc_web_headset_t headset;
    bool has_headset;
    int ws_fd; // the page's WebSocket; -1 when none
    bool dirty;
} page_t;

static svc_web_config_t s_cfg;
static char s_device_id[sizeof(((web_state_t *)NULL)->device_id)];
static char s_fw[sizeof(((web_state_status_t *)NULL)->fw)];
static char s_models[sizeof(((web_state_status_t *)NULL)->models)];
static char s_vision[sizeof(((web_state_status_t *)NULL)->vision)];
static httpd_handle_t s_server;
static SemaphoreHandle_t m_web;
static StaticSemaphore_t s_web_mutex;
static page_t *s;                      // PSRAM, under m_web
static sample_plan_t *s_plan_in;       // PSRAM, trang_task only
static claim_offer_t *s_offer_in;      // PSRAM, trang_task only
static web_state_t *s_state;           // PSRAM, trang_task only
static char *s_text;                   // PSRAM, trang_task only
static net_wifi_state_t s_wifi;        // trang_task only: the link this step
static net_wifi_state_t s_wifi_shown;  // trang_task only: the link the page last got
static net_wifi_network_t *s_networks; // PSRAM, trang_task only
static int64_t s_pushed_us;

static bool lock(void)
{
    return xSemaphoreTake(m_web, pdMS_TO_TICKS(LOCK_WAIT_MS)) == pdTRUE;
}

static void unlock(void)
{
    xSemaphoreGive(m_web);
}

static esp_err_t send_json(httpd_req_t *req, const char *status, const char *text)
{
    httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_sendstr(req, text);
}

static esp_err_t send_error(httpd_req_t *req, const char *status, const char *code)
{
    char text[ERROR_TEXT_BYTES];
    if (net_mqtt_print_web_error(code, text, sizeof(text)) != ESP_OK) { return httpd_resp_send_500(req); }
    return send_json(req, status, text);
}

static esp_err_t send_ws_error(httpd_req_t *req, const char *code)
{
    char text[ERROR_TEXT_BYTES];
    esp_err_t err = net_mqtt_print_web_error(code, text, sizeof(text));
    httpd_ws_frame_t frame = {.type = HTTPD_WS_TYPE_TEXT, .payload = (uint8_t *)text, .len = strlen(text)};
    if (err == ESP_OK) { err = httpd_ws_send_frame(req, &frame); }
    return err;
}

static esp_err_t on_page(httpd_req_t *req)
{
    httpd_resp_set_type(req, "text/html; charset=utf-8");
    httpd_resp_set_hdr(req, "Content-Encoding", "gzip");
    httpd_resp_set_hdr(req, "Cache-Control", "no-cache");
    return httpd_resp_send(req, (const char *)s_page_start, s_page_end - s_page_start);
}

static bool ap_address(esp_netif_ip_info_t *out)
{
    esp_netif_t *ap = esp_netif_get_handle_from_ifkey(kApKey);
    return ap != NULL && esp_netif_get_ip_info(ap, out) == ESP_OK && out->ip.addr != 0;
}

// While the own Wi-Fi is up, a phone's network check of any name lands here and goes on to the page.
static esp_err_t on_missing(httpd_req_t *req, httpd_err_code_t error)
{
    net_wifi_state_t wifi;
    net_wifi_state(&wifi);
    esp_netif_ip_info_t ip;
    if (!wifi.ap_on || !ap_address(&ip)) { return httpd_resp_send_err(req, error, NULL); }
    char portal[PORTAL_BYTES];
    snprintf(portal, sizeof(portal), "http://" IPSTR "/", IP2STR(&ip.ip));
    httpd_resp_set_status(req, "302 Found");
    httpd_resp_set_hdr(req, "Location", portal);
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_send(req, NULL, 0);
}

static void new_token(char *out)
{
    uint8_t raw[TOKEN_HEX / 2];
    esp_fill_random(raw, sizeof(raw));
    for (size_t i = 0; i < sizeof(raw); i++) {
        snprintf(out + 2 * i, 3, "%02x", raw[i]);
    }
}

static const char *check_pin(const web_login_t *login, bool parsed)
{
    const int64_t now = esp_timer_get_time();
    if (s->pin == 0) { return "PIN_UNSET"; }
    if (now < s->locked_until_us) { return "PIN_LOCKED"; }
    char want[PIN_TEXT_BYTES];
    snprintf(want, sizeof(want), "%06" PRIu32, s->pin);
    if (!parsed || strcmp(login->pin, want) != 0) {
        if (++s->tries < TRIES_MAX) { return "PIN_WRONG"; }
        s->tries = 0;
        s->locked_until_us = now + (int64_t)LOCKED_S * US_PER_S;
        return "PIN_LOCKED";
    }
    s->tries = 0;
    new_token(s->token);
    s->token_until_us = now + (int64_t)SESSION_S * US_PER_S;
    return NULL;
}

static const char *status_of(const char *code)
{
    if (strcmp(code, "PIN_UNSET") == 0) { return "409 Conflict"; }
    return strcmp(code, "PIN_LOCKED") == 0 ? "429 Too Many Requests" : "401 Unauthorized";
}

static esp_err_t on_login(httpd_req_t *req)
{
    char body[BODY_BYTES];
    size_t got = 0;
    while (req->content_len < sizeof(body) && got < req->content_len) {
        const int n = httpd_req_recv(req, body + got, req->content_len - got);
        if (n <= 0) { return ESP_FAIL; }
        got += (size_t)n;
    }
    web_login_t login = {0};
    // A body outside web_login counts as a wrong PIN, so it cannot dodge the lock.
    const bool parsed = got == req->content_len && net_mqtt_parse_web_login(body, got, &login) == ESP_OK;
    if (!lock()) { return httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, NULL); }
    const char *code = check_pin(&login, parsed);
    web_session_t session = {.expires_in_s = SESSION_S};
    strlcpy(session.token, s->token, sizeof(session.token));
    unlock();
    if (code != NULL) { return send_error(req, status_of(code), code); }
    char text[SESSION_TEXT_BYTES];
    if (net_mqtt_print_web_session(&session, text, sizeof(text)) != ESP_OK) {
        return httpd_resp_send_500(req);
    }
    return send_json(req, "200 OK", text);
}

static const sample_plan_items_item_t *find_item(const char *take_id)
{
    for (uint8_t i = 0; s->has_plan && i < s->plan.items_count; i++) {
        if (strcmp(s->plan.items[i].take_id, take_id) == 0) { return &s->plan.items[i]; }
    }
    return NULL;
}

static const char *start_take(const char *take_id)
{
    if (s_cfg.vision == NULL || find_item(take_id) == NULL) { return "TAKE_UNKNOWN"; }
    if (s->take_id[0] != '\0') { return "VISION_BUSY"; }
    app_vision_req_t request = {.mode = APP_VISION_SAMPLE, .seconds = s->plan.seconds};
    strlcpy(request.sample_id, take_id, sizeof(request.sample_id));
    // Zero timeout: a board busy with a picture or a take refuses at once (KEHOACH 5.3).
    if (xQueueSend(s_cfg.vision, &request, 0) != pdTRUE) { return "VISION_BUSY"; }
    strlcpy(s->take_id, take_id, sizeof(s->take_id));
    s->take_started_us = esp_timer_get_time();
    s->take_seconds = s->plan.seconds;
    s->stop_asked = false;
    s->has_done = false;
    s->dirty = true;
    return NULL;
}

static const char *stop_take(void)
{
    if (s->take_id[0] == '\0') { return "NOT_RECORDING"; }
    if ((xEventGroupGetBits(s_cfg.system) & APP_BIT_NOTE_ON) != 0) {
        xEventGroupSetBits(s_cfg.system, APP_BIT_NOTE_STOP);
    } else {
        s->stop_asked = true;
    }
    return NULL;
}

// A session slides: each op it carries gives it SESSION_S more.
static bool authorized(const web_action_t *action, int64_t now)
{
    if (s->pin == 0) { return true; }
    if (!action->has_token || s->token[0] == '\0' || now >= s->token_until_us) { return false; }
    if (strcmp(action->token, s->token) != 0) { return false; }
    s->token_until_us = now + (int64_t)SESSION_S * US_PER_S;
    return true;
}

static bool printable_ascii(const char *text)
{
    for (; *text != '\0'; text++) {
        if (*text < PRINTABLE_FIRST || *text > PRINTABLE_LAST) { return false; }
    }
    return true;
}

static const char *ask_wifi(const web_action_t *action)
{
    app_wifi_req_t request = {.op = action->op == WEB_ACTION_OP_JOIN     ? APP_WIFI_JOIN
                                    : action->op == WEB_ACTION_OP_FORGET ? APP_WIFI_FORGET
                                                                         : APP_WIFI_SCAN};
    if (request.op == APP_WIFI_FORGET) {
        const size_t ssid_bytes = strlen(action->ssid);
        if (!action->has_ssid || ssid_bytes == 0 || ssid_bytes > APP_WIFI_SSID_BYTES) {
            return "SET_REFUSED";
        }
        strlcpy(request.ssid, action->ssid, sizeof(request.ssid));
    }
    if (request.op == APP_WIFI_JOIN) {
        const size_t ssid_bytes = strlen(action->ssid);
        const size_t password_bytes = action->has_password ? strlen(action->password) : 0;
        const bool fits = action->has_ssid && ssid_bytes > 0 && ssid_bytes <= APP_WIFI_SSID_BYTES &&
                          password_bytes <= APP_WIFI_PASSWORD_BYTES &&
                          (password_bytes == 0 || password_bytes >= PASSWORD_MIN_BYTES) &&
                          (!action->has_password || printable_ascii(action->password));
        if (!fits) { return "SET_REFUSED"; }
        strlcpy(request.ssid, action->ssid, sizeof(request.ssid));
        if (action->has_password) { strlcpy(request.password, action->password, sizeof(request.password)); }
    }
    // Zero timeout: one ask at a time, net_task takes it within a loop (KEHOACH 5.3).
    const bool queued = xQueueSend(s_cfg.wifi, &request, 0) == pdTRUE;
    memset(&request, 0, sizeof(request));
    return queued ? NULL : "BOARD_BUSY";
}

static const char *ask_claim(int64_t now)
{
    if ((xEventGroupGetBits(s_cfg.system) & APP_BIT_MQTT_OK) == 0) { return "CLAIM_OFFLINE"; }
    const esp_err_t err = net_mqtt_ask_claim();
    if (err != ESP_OK) { return err == ESP_ERR_INVALID_STATE ? "CLAIM_OFFLINE" : "BOARD_BUSY"; }
    if (!lock()) { return NULL; }
    s->has_claim = true;
    s->claim_state = WEB_STATE_CLAIM_STATE_ASKING;
    s->claim_at_us = now;
    s->claim_url[0] = '\0';
    s->dirty = true;
    unlock();
    return NULL;
}

static bool parse_address(const char *text, uint8_t *out)
{
    unsigned parts[6];
    if (sscanf(text, "%2x:%2x:%2x:%2x:%2x:%2x", &parts[0], &parts[1], &parts[2], &parts[3], &parts[4],
               &parts[5]) != 6) {
        return false;
    }
    for (size_t i = 0; i < 6; i++) {
        out[i] = (uint8_t)parts[i];
    }
    return true;
}

static const char *ask_headset(const web_action_t *action)
{
    if (s_cfg.bt == NULL) { return "NO_BLUETOOTH"; }
    app_bt_req_t request = {.op = action->op == WEB_ACTION_OP_BT_PAIR     ? APP_BT_PAIR
                                  : action->op == WEB_ACTION_OP_BT_FORGET ? APP_BT_FORGET
                                                                          : APP_BT_SEARCH};
    if (request.op != APP_BT_SEARCH &&
        (!action->has_address || !parse_address(action->address, request.address))) {
        return "SET_REFUSED";
    }
    return xQueueSend(s_cfg.bt, &request, 0) == pdTRUE ? NULL : "BOARD_BUSY";
}

// The page's settings take the server's path: dieu_task applies them, net_task writes them (KEHOACH 7.3).
static const char *ask_setting(const web_action_t *action, const svc_web_settings_t *bounds)
{
    const bool wake = action->key == WEB_ACTION_KEY_WAKE_TH;
    const uint16_t lo = wake ? bounds->wake_min_permille : bounds->volume_min_percent;
    const uint16_t hi = wake ? bounds->wake_max_permille : PERCENT_FULL;
    if (!action->has_key || !action->has_value || action->value < lo || action->value > hi) {
        return "SET_REFUSED";
    }
    device_cmd_t cmd = {.op = DEVICE_CMD_OP_SET_CONFIG, .has_key = true, .has_value = true};
    strlcpy(cmd.key, wake ? "kws/wake_th" : "speak/volume", sizeof(cmd.key));
    cmd.value = action->value;
    return xQueueSend(s_cfg.cmd, &cmd, 0) == pdTRUE ? NULL : "BOARD_BUSY";
}

// With no network the board's Wi-Fi opens to whoever stands by it, PIN or not (KEHOACH 10.7).
static bool open_to_all(const web_action_t *action)
{
    if (action->op != WEB_ACTION_OP_SCAN && action->op != WEB_ACTION_OP_JOIN) { return false; }
    net_wifi_state_t link;
    net_wifi_state(&link);
    return link.ap_on && !link.joined;
}

// No password for Thu and Dừng: the board takes only the web's work, and beeps ahead of each take
// (KEHOACH 10.7).
static const char *act(int fd, const web_action_t *action)
{
    const int64_t now = esp_timer_get_time();
    const bool open = open_to_all(action);
    if (!lock()) { return "BOARD_BUSY"; }
    const bool own = fd == s->ws_fd;
    const bool take = action->op == WEB_ACTION_OP_RECORD || action->op == WEB_ACTION_OP_STOP;
    const char *code = !own                                 ? "BOARD_BUSY"
                       : action->op == WEB_ACTION_OP_RECORD ? start_take(action->take_id)
                       : action->op == WEB_ACTION_OP_STOP   ? stop_take()
                       : !open && !authorized(action, now)  ? "TOKEN_EXPIRED"
                                                            : NULL;
    const svc_web_settings_t bounds = s->settings;
    unlock();
    if (code != NULL || take) { return code; }
    switch (action->op) {
    case WEB_ACTION_OP_SCAN:
    case WEB_ACTION_OP_JOIN:
    case WEB_ACTION_OP_FORGET: return ask_wifi(action);
    case WEB_ACTION_OP_CLAIM: return ask_claim(now);
    case WEB_ACTION_OP_SET: return ask_setting(action, &bounds);
    default: return ask_headset(action);
    }
}

static bool open_socket(httpd_req_t *req)
{
    if (!lock()) { return false; }
    const int old = s->ws_fd;
    s->ws_fd = httpd_req_to_sockfd(req);
    s->dirty = true;
    // One page at a time: a newer one takes over the socket (KEHOACH 10.7).
    if (old >= 0 && old != s->ws_fd) { httpd_sess_trigger_close(s_server, old); }
    unlock();
    return true;
}

static esp_err_t on_handshake(httpd_req_t *req)
{
    return open_socket(req) ? ESP_OK : ESP_FAIL;
}

static esp_err_t on_socket(httpd_req_t *req)
{
    uint8_t body[ACTION_BYTES];
    httpd_ws_frame_t frame = {0};
    if (httpd_ws_recv_frame(req, &frame, 0) != ESP_OK) { return ESP_FAIL; }
    if (frame.type != HTTPD_WS_TYPE_TEXT || frame.len >= sizeof(body)) { return ESP_OK; }
    frame.payload = body;
    if (httpd_ws_recv_frame(req, &frame, frame.len) != ESP_OK) { return ESP_FAIL; }
    web_action_t action;
    const esp_err_t parsed = net_mqtt_parse_web_action((const char *)body, frame.len, &action);
    memset(body, 0, sizeof(body));
    if (parsed != ESP_OK) {
        ESP_LOGW(TAG, "a frame outside web_action, %u bytes", (unsigned)frame.len);
        return ESP_OK;
    }
    const char *code = act(httpd_req_to_sockfd(req), &action);
    memset(&action, 0, sizeof(action));
    if (code != NULL) { send_ws_error(req, code); }
    return ESP_OK;
}

static void on_close(httpd_handle_t server, int fd)
{
    (void)server;
    if (lock()) {
        if (s->ws_fd == fd) { s->ws_fd = -1; }
        unlock();
    }
    close(fd);
}

static void copy_or_empty(char *out, size_t cap, const char *text)
{
    strlcpy(out, text != NULL ? text : "", cap);
}

esp_err_t svc_web_init(const svc_web_config_t *cfg)
{
    if (cfg == NULL || cfg->system == NULL || cfg->plan == NULL || cfg->result == NULL || cfg->done == NULL ||
        cfg->wifi == NULL || cfg->cmd == NULL || cfg->claim == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (s_server != NULL) { return ESP_ERR_INVALID_STATE; }
    s_cfg = *cfg;
    copy_or_empty(s_device_id, sizeof(s_device_id), cfg->device_id);
    copy_or_empty(s_fw, sizeof(s_fw), cfg->fw);
    copy_or_empty(s_models, sizeof(s_models), cfg->models);
    copy_or_empty(s_vision, sizeof(s_vision), cfg->vision_image);
    m_web = xSemaphoreCreateMutexStatic(&s_web_mutex);
    s = heap_caps_calloc(1, sizeof(*s), MALLOC_CAP_SPIRAM);
    s_plan_in = heap_caps_malloc(sizeof(*s_plan_in), MALLOC_CAP_SPIRAM);
    s_offer_in = heap_caps_malloc(sizeof(*s_offer_in), MALLOC_CAP_SPIRAM);
    s_state = heap_caps_malloc(sizeof(*s_state), MALLOC_CAP_SPIRAM);
    s_text = heap_caps_malloc(STATE_TEXT_BYTES, MALLOC_CAP_SPIRAM);
    s_networks = heap_caps_malloc(NET_WIFI_NETWORKS_MAX * sizeof(*s_networks), MALLOC_CAP_SPIRAM);
    if (s == NULL || s_plan_in == NULL || s_offer_in == NULL || s_state == NULL || s_text == NULL ||
        s_networks == NULL) {
        return ESP_ERR_NO_MEM;
    }
    s->pin = cfg->pin;
    s->settings = cfg->settings;
    s->ws_fd = -1;
    httpd_config_t server = HTTPD_DEFAULT_CONFIG();
    server.stack_size = STACK_BYTES;
    // PSRAM: internal RAM at link up is one block short of detect's loan (KEHOACH 10.7).
    server.task_caps = MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT;
    server.task_priority = SERVER_PRIORITY;
    server.core_id = SERVER_CORE;
    server.max_open_sockets = SOCKETS_MAX;
    server.lru_purge_enable = true;
    server.close_fn = on_close;
    esp_err_t err = httpd_start(&s_server, &server);
    if (err != ESP_OK) { return err; }
    const httpd_uri_t routes[] = {
        {.uri = "/", .method = HTTP_GET, .handler = on_page},
        {.uri = "/api/login", .method = HTTP_POST, .handler = on_login},
        {.uri = "/api/ws",
         .method = HTTP_GET,
         .handler = on_socket,
         .is_websocket = true,
         .ws_post_handshake_cb = on_handshake},
    };
    for (size_t i = 0; i < sizeof(routes) / sizeof(routes[0]) && err == ESP_OK; i++) {
        err = httpd_register_uri_handler(s_server, &routes[i]);
    }
    if (err == ESP_OK) { err = httpd_register_err_handler(s_server, HTTPD_404_NOT_FOUND, on_missing); }
    ESP_LOGI(TAG, "page on port %d, %s", server.server_port, s->pin != 0 ? "PIN set" : "no PIN yet");
    return err;
}

void svc_web_set_pin(uint32_t pin)
{
    if (s == NULL || !lock()) { return; }
    if (s->pin != pin) {
        s->pin = pin;
        s->tries = 0;
        s->locked_until_us = 0;
        s->token[0] = '\0';
        s->dirty = true;
    }
    unlock();
}

void svc_web_note_setting(svc_web_setting_t setting, uint16_t value)
{
    if (s == NULL || !lock()) { return; }
    if (setting == SVC_WEB_WAKE_TH) { s->settings.wake_permille = value; }
    if (setting == SVC_WEB_VOLUME) { s->settings.volume_percent = (uint8_t)value; }
    s->dirty = true;
    unlock();
}

void svc_web_note_headset(const svc_web_headset_t *headset)
{
    if (s == NULL || headset == NULL || !lock()) { return; }
    s->headset = *headset;
    if (s->headset.count > SVC_WEB_HEADSETS_MAX) { s->headset.count = SVC_WEB_HEADSETS_MAX; }
    s->has_headset = true;
    s->dirty = true;
    unlock();
}

static void beep(app_tone_t tone)
{
    if (s_cfg.speak == NULL) { return; }
    const app_speak_req_t request = {.tone = tone};
    if (xQueueSend(s_cfg.speak, &request, 0) != pdTRUE) {
        ESP_LOGW(TAG, "q_speak full, tone %d lost", (int)tone);
    }
}

static void take_plan(void)
{
    if (xQueuePeek(s_cfg.plan, s_plan_in, 0) != pdTRUE) { return; }
    if (s->has_plan && s->plan.version == s_plan_in->version) { return; }
    // One short tone when work arrives on a board that had none (KEHOACH 10.7).
    if ((!s->has_plan || s->plan.items_count == 0) && s_plan_in->items_count > 0) { beep(APP_TONE_WAKE); }
    s->plan = *s_plan_in;
    s->has_plan = true;
    s->dirty = true;
}

static void take_result(const sample_result_t *result)
{
    const uint8_t kept = s->results_count < RESULTS_MAX ? s->results_count : RESULTS_MAX - 1;
    memmove(&s->results[1], &s->results[0], kept * sizeof(s->results[0]));
    s->results[0] = *result;
    s->results_count = kept + 1;
    s->dirty = true;
}

static void take_done(const app_sample_done_t *done)
{
    s->done = *done;
    s->has_done = true;
    if (strcmp(s->take_id, done->take_id) == 0) { s->take_id[0] = '\0'; }
    s->dirty = true;
}

static void take_claim(const claim_offer_t *offer, int64_t now)
{
    s->has_claim = true;
    s->claim_state =
        offer->state == CLAIM_OFFER_STATE_OWNED ? WEB_STATE_CLAIM_STATE_OWNED : WEB_STATE_CLAIM_STATE_OFFERED;
    s->claim_at_us = now + (int64_t)offer->expires_in_s * US_PER_S;
    strlcpy(s->claim_url, offer->has_url ? offer->url : "", sizeof(s->claim_url));
    s->dirty = true;
}

static void follow_take(int64_t now)
{
    if (s->take_id[0] == '\0') { return; }
    const bool on = (xEventGroupGetBits(s_cfg.system) & APP_BIT_NOTE_ON) != 0;
    if (s->stop_asked && on) {
        xEventGroupSetBits(s_cfg.system, APP_BIT_NOTE_STOP);
        s->stop_asked = false;
    }
    if (now > s->take_started_us + ((int64_t)s->take_seconds + TAKE_GRACE_S) * US_PER_S) {
        ESP_LOGW(TAG, "take %s: no word from svc_capture, dropped", s->take_id);
        s->take_id[0] = '\0';
        s->dirty = true;
    }
}

// A link past its time is dropped, and the page asks for a new one; an ask unanswered becomes FAILED.
static void follow_claim(int64_t now)
{
    if (!s->has_claim) { return; }
    const bool asking = s->claim_state == WEB_STATE_CLAIM_STATE_ASKING;
    if (asking && now - s->claim_at_us > (int64_t)CLAIM_WAIT_S * US_PER_S) {
        s->claim_state = WEB_STATE_CLAIM_STATE_FAILED;
        s->dirty = true;
    }
    if (s->claim_state == WEB_STATE_CLAIM_STATE_OFFERED && now >= s->claim_at_us) {
        s->has_claim = false;
        s->dirty = true;
    }
}

static bool wifi_moved(void)
{
    const bool moved = s_wifi.joined != s_wifi_shown.joined || s_wifi.ip != s_wifi_shown.ip ||
                       s_wifi.trying != s_wifi_shown.trying || s_wifi.failed != s_wifi_shown.failed ||
                       s_wifi.scanning != s_wifi_shown.scanning || s_wifi.ap_on != s_wifi_shown.ap_on ||
                       s_wifi.ap_off_at_us != s_wifi_shown.ap_off_at_us ||
                       strcmp(s_wifi.ssid, s_wifi_shown.ssid) != 0;
    s_wifi_shown = s_wifi;
    return moved;
}

static uint32_t seconds_until(int64_t at_us, int64_t now)
{
    return at_us > now ? (uint32_t)((at_us - now + US_PER_S - 1) / US_PER_S) : 0;
}

static void fill_wifi(web_state_wifi_t *out, int64_t now)
{
    strlcpy(out->ssid, s_wifi.ssid, sizeof(out->ssid));
    out->joined = s_wifi.joined;
    out->has_ip = s_wifi.joined && s_wifi.ip != 0;
    if (out->has_ip) {
        const esp_ip4_addr_t ip = {.addr = s_wifi.ip};
        snprintf(out->ip, sizeof(out->ip), IPSTR, IP2STR(&ip));
    }
    out->has_rssi_dbm = s_wifi.joined;
    out->rssi_dbm = s_wifi.rssi_dbm;
    out->ap = s_wifi.ap_on;
    out->has_ap_ssid = s_wifi.ap_on && s_wifi.ap_ssid[0] != '\0';
    strlcpy(out->ap_ssid, s_wifi.ap_ssid, sizeof(out->ap_ssid));
    out->has_ap_off_in_s = s_wifi.ap_on && s_wifi.ap_off_at_us != 0;
    out->ap_off_in_s = (uint16_t)seconds_until(s_wifi.ap_off_at_us, now);
    out->scanning = s_wifi.scanning;
    out->has_trying = s_wifi.trying;
    strlcpy(out->trying, s_wifi.trying ? s_wifi.ssid : "", sizeof(out->trying));
    out->has_failed = s_wifi.failed != NET_WIFI_FAIL_NONE;
    out->failed = s_wifi.failed == NET_WIFI_FAIL_WRONG_PASSWORD ? WEB_STATE_WIFI_FAILED_WRONG_PASSWORD
                  : s_wifi.failed == NET_WIFI_FAIL_NO_NETWORK   ? WEB_STATE_WIFI_FAILED_NO_NETWORK
                                                                : WEB_STATE_WIFI_FAILED_TIMEOUT;
}

static web_state_wifi_info_security_t security_of(net_wifi_security_t security)
{
    switch (security) {
    case NET_WIFI_SECURITY_OPEN: return WEB_STATE_WIFI_INFO_SECURITY_OPEN;
    case NET_WIFI_SECURITY_WEP: return WEB_STATE_WIFI_INFO_SECURITY_WEP;
    case NET_WIFI_SECURITY_WPA: return WEB_STATE_WIFI_INFO_SECURITY_WPA;
    case NET_WIFI_SECURITY_WPA2: return WEB_STATE_WIFI_INFO_SECURITY_WPA2;
    case NET_WIFI_SECURITY_WPA3: return WEB_STATE_WIFI_INFO_SECURITY_WPA3;
    case NET_WIFI_SECURITY_WPA2_WPA3: return WEB_STATE_WIFI_INFO_SECURITY_WPA2_WPA3;
    default: return WEB_STATE_WIFI_INFO_SECURITY_OTHER;
    }
}

static void print_ip(char *out, size_t cap, uint32_t addr)
{
    const esp_ip4_addr_t ip = {.addr = addr};
    snprintf(out, cap, IPSTR, IP2STR(&ip));
}

static void fill_known(web_state_wifi_t *out)
{
    const size_t count = net_wifi_known(s_networks, STORAGE_WIFI_KNOWN_MAX);
    for (size_t i = 0; i < count; i++) {
        strlcpy(out->known[i].ssid, s_networks[i].ssid, sizeof(out->known[i].ssid));
        out->known[i].secure = s_networks[i].secure;
    }
    out->known_count = (uint8_t)count;
    out->has_known = count > 0;
    net_wifi_info_t info;
    out->has_info = s_wifi.joined && net_wifi_info(&info);
    if (!out->has_info) { return; }
    print_ip(out->info.netmask, sizeof(out->info.netmask), info.netmask);
    print_ip(out->info.gateway, sizeof(out->info.gateway), info.gateway);
    out->info.has_dns = info.dns != 0;
    print_ip(out->info.dns, sizeof(out->info.dns), info.dns);
    out->info.channel = info.channel;
    snprintf(out->info.bssid, sizeof(out->info.bssid), "%02x:%02x:%02x:%02x:%02x:%02x", info.bssid[0],
             info.bssid[1], info.bssid[2], info.bssid[3], info.bssid[4], info.bssid[5]);
    out->info.security = security_of(info.security);
}

static void fill_networks(void)
{
    const size_t count = net_wifi_networks(s_networks, NET_WIFI_NETWORKS_MAX);
    for (size_t i = 0; i < count; i++) {
        web_state_networks_item_t *one = &s_state->networks[i];
        strlcpy(one->ssid, s_networks[i].ssid, sizeof(one->ssid));
        one->rssi_dbm = s_networks[i].rssi_dbm;
        one->secure = s_networks[i].secure;
    }
    s_state->networks_count = (uint8_t)count;
    s_state->has_networks = count > 0;
}

static void fill_claim(int64_t now)
{
    s_state->has_claim = s->has_claim;
    if (!s->has_claim) { return; }
    s_state->claim.state = s->claim_state;
    const bool offered = s->claim_state == WEB_STATE_CLAIM_STATE_OFFERED && s->claim_url[0] != '\0';
    s_state->claim.has_url = offered;
    strlcpy(s_state->claim.url, offered ? s->claim_url : "", sizeof(s_state->claim.url));
    s_state->claim.has_expires_in_s = offered;
    s_state->claim.expires_in_s = offered ? seconds_until(s->claim_at_us, now) : 0;
}

static void fill_headset(void)
{
    s_state->has_headset = s->has_headset;
    if (!s->has_headset) { return; }
    s_state->headset.searching = s->headset.searching;
    s_state->headset.devices_count = s->headset.count;
    for (uint8_t i = 0; i < s->headset.count; i++) {
        const svc_web_headset_device_t *in = &s->headset.devices[i];
        web_state_headset_devices_item_t *out = &s_state->headset.devices[i];
        snprintf(out->address, sizeof(out->address), "%02x:%02x:%02x:%02x:%02x:%02x", in->address[0],
                 in->address[1], in->address[2], in->address[3], in->address[4], in->address[5]);
        strlcpy(out->name, in->name, sizeof(out->name));
        out->paired = in->paired;
        out->connected = in->connected;
    }
}

static void fill_status(int64_t now)
{
    web_state_status_t *out = &s_state->status;
    strlcpy(out->fw, s_fw, sizeof(out->fw));
    out->has_models = s_models[0] != '\0';
    strlcpy(out->models, s_models, sizeof(out->models));
    out->has_vision = s_vision[0] != '\0';
    strlcpy(out->vision, s_vision, sizeof(out->vision));
    out->uptime_s = (uint32_t)(now / US_PER_S);
    out->internal_free_bytes = (uint32_t)heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
    out->internal_largest_bytes = (uint32_t)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL);
    out->psram_free_bytes = (uint32_t)heap_caps_get_free_size(MALLOC_CAP_SPIRAM);
}

static void fill_state(int64_t now)
{
    memset(s_state, 0, sizeof(*s_state));
    strlcpy(s_state->device_id, s_device_id, sizeof(s_state->device_id));
    s_state->online = (xEventGroupGetBits(s_cfg.system) & APP_BIT_MQTT_OK) != 0;
    s_state->pin_set = s->pin != 0;
    s_state->has_plan = s->has_plan;
    if (s->has_plan) { s_state->plan = s->plan; }
    s_state->has_recording = s->take_id[0] != '\0';
    if (s_state->has_recording) {
        strlcpy(s_state->recording.take_id, s->take_id, sizeof(s_state->recording.take_id));
        s_state->recording.elapsed_ms = (uint32_t)((now - s->take_started_us) / US_PER_MS);
        s_state->recording.seconds = s->take_seconds;
    }
    s_state->has_done = s->has_done;
    if (s->has_done) {
        strlcpy(s_state->done.take_id, s->done.take_id, sizeof(s_state->done.take_id));
        s_state->done.saved = s->done.saved;
        s_state->done.sent = s->done.sent;
        s_state->done.has_code = !s->done.saved;
        if (!s->done.saved) { strlcpy(s_state->done.code, "SAMPLE_FAIL", sizeof(s_state->done.code)); }
    }
    memcpy(s_state->results, s->results, s->results_count * sizeof(s->results[0]));
    s_state->results_count = s->results_count;
    fill_wifi(&s_state->wifi, now);
    fill_known(&s_state->wifi);
    fill_networks();
    fill_claim(now);
    s_state->settings = (web_state_settings_t){
        .wake_th = s->settings.wake_permille,
        .wake_seed = s->settings.wake_seed_permille,
        .wake_min = s->settings.wake_min_permille,
        .wake_max = s->settings.wake_max_permille,
        .volume = s->settings.volume_percent,
        .volume_min = s->settings.volume_min_percent,
    };
    fill_headset();
    fill_status(now);
}

static void push(int fd)
{
    if (net_mqtt_print_web_state(s_state, s_text, STATE_TEXT_BYTES) != ESP_OK) {
        ESP_LOGW(TAG, "web_state not printed");
        return;
    }
    httpd_ws_frame_t frame = {
        .type = HTTPD_WS_TYPE_TEXT, .payload = (uint8_t *)s_text, .len = strlen(s_text)};
    if (httpd_ws_send_frame_async(s_server, fd, &frame) != ESP_OK) {
        ESP_LOGW(TAG, "page socket %d gone", fd);
        httpd_sess_trigger_close(s_server, fd);
    }
}

static void tend_dns(void)
{
    esp_netif_ip_info_t ip;
    if (s_wifi.ap_on && ap_address(&ip)) {
        captive_dns_open(ip.ip.addr);
    } else if (!s_wifi.ap_on) {
        captive_dns_close();
    }
}

void svc_web_step(void)
{
    if (s == NULL) {
        vTaskDelay(pdMS_TO_TICKS(STEP_WAIT_MS));
        return;
    }
    net_wifi_state(&s_wifi);
    tend_dns();
    app_sample_done_t done;
    const TickType_t wait = pdMS_TO_TICKS(s_wifi.ap_on ? STEP_WAIT_AP_MS : STEP_WAIT_MS);
    const bool told = xQueueReceive(s_cfg.done, &done, wait) == pdTRUE;
    captive_dns_serve();
    const bool offered = xQueueReceive(s_cfg.claim, s_offer_in, 0) == pdTRUE;
    sample_result_t result;
    if (!lock()) { return; }
    const int64_t now = esp_timer_get_time();
    if (told) { take_done(&done); }
    while (xQueueReceive(s_cfg.result, &result, 0) == pdTRUE) {
        take_result(&result);
    }
    take_plan();
    if (offered) { take_claim(s_offer_in, now); }
    follow_take(now);
    follow_claim(now);
    if (wifi_moved()) { s->dirty = true; }
    const bool ticking =
        (s->take_id[0] != '\0' && now - s_pushed_us >= TICK_US) || now - s_pushed_us >= STATUS_EVERY_US;
    const int fd = s->ws_fd;
    const bool due = fd >= 0 && (s->dirty || ticking);
    if (due) {
        fill_state(now);
        s->dirty = false;
    }
    unlock();
    if (!due) { return; }
    s_pushed_us = now;
    push(fd);
}
