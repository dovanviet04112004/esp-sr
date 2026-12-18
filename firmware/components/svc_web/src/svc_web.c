#include "svc_web.h"

#include <inttypes.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#include "app_events.h"
#include "esp_heap_caps.h"
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "freertos/semphr.h"
#include "gen_enrol.h"
#include "gen_payload.h"
#include "gen_speaker.h"
#include "lwip/sockets.h"
#include "net_mqtt.h"
#include "net_wifi.h"
#include "net_wifi/captive_dns.h"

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
#define CLAIM_WAIT_S 15
#define PERSON_WAIT_S 15
#define PERSON_KEEP_S 30 // an answer stays for the page that asked, then goes
#define CODE_PREFIX "spk_"
#define CODE_DIGITS_MIN 3 // recorder_ask.schema.json: spk_ and 3 to 5 digits
#define CODE_DIGITS_MAX 5
#define BODY_BYTES 256
#define ACTION_BYTES 512 // web_action with SSID, password, token
#define FRAME_BYTES 2048 // one WebSocket fragment of web_state
#define TOKEN_HEX 32
#define JSON_AREA_BYTES 4096 // httpd's cJSON: web_login, web_action
#define PIN_TEXT_BYTES 12    // a u32 at its widest
#define PORTAL_BYTES 32
#define RESULTS_MAX 8
#define TAKE_GRACE_S 30 // past seconds, a take svc_capture never ended
#define PASSWORD_MIN_BYTES 8
#define PRINTABLE_FIRST 0x20
#define PRINTABLE_LAST 0x7E
#define ASCII_DEL 0x7F
#define PERCENT_FULL 100
#define US_PER_MS 1000
#define US_PER_S 1000000

extern const uint8_t s_page_start[] asm("_binary_index_html_gz_start");
extern const uint8_t s_page_end[] asm("_binary_index_html_gz_end");

static const char *TAG = "svc_web";
static const char *const kApKey = "WIFI_AP_DEF"; // esp_netif's key of the default AP

typedef struct {
    sample_result_t results[RESULTS_MAX]; // newest first
    uint8_t results_count;
    char take_id[APP_SAMPLE_ID_BYTES]; // the take that runs; empty when none
    int64_t take_started_us;
    uint8_t take_seconds;
    bool stop_asked;   // Dừng ahead of NOTE_ON: set NOTE_STOP once it rises
    bool take_enrols;  // an enrolment command: ends once the chip holds one
    uint8_t take_held; // the chip's held commands as the take began
    char enrol_code[sizeof(((recorder_ask_t *)NULL)->code)]; // the page's chip enrolment
    bool enrol_cut;                                          // a lost headset cancelled it, once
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
    bool has_person;
    web_state_person_op_t person_op;
    web_state_person_state_t person_state;
    int64_t person_at_us; // asked at while ASKING, answered at after
    char person_code[sizeof(((recorder_answer_t *)NULL)->code)];
    svc_web_settings_t settings;
    svc_web_headset_t headset;
    bool has_headset;
    int ws_fd;    // the page's WebSocket; -1 when none
    int taken_fd; // a page taken over, still to be told; -1: none
    bool dirty;
    char refusal[sizeof(((web_error_t *)NULL)->code)]; // for trang_task to send
} page_t;

typedef struct {
    int fd;
    bool started;
} frames_t;

static svc_web_config_t s_cfg;
static char s_device_id[sizeof(((web_state_t *)NULL)->device_id)];
static char s_fw[sizeof(((web_state_status_t *)NULL)->fw)];
static httpd_handle_t s_server;
static SemaphoreHandle_t m_web;
static StaticSemaphore_t s_web_mutex;
static page_t *s;                      // PSRAM, under m_web
static claim_offer_t *s_offer_in;      // PSRAM, trang_task only
static web_state_t *s_state;           // PSRAM: plan under m_web, the rest trang_task's
static char *s_frame;                  // PSRAM, trang_task only
static uint8_t *s_json_area;           // PSRAM, httpd only, lent to net_mqtt
static net_wifi_state_t s_wifi;        // trang_task only: the link this step
static net_wifi_state_t s_wifi_shown;  // trang_task only: the link the page last got
static net_wifi_network_t *s_networks; // PSRAM, trang_task only
static app_speaker_state_t *s_roster;  // PSRAM, under m_web: q_roster as last peeked
static app_speaker_request_t *s_ask;   // PSRAM, httpd only: the page's enrolment request
static app_speaker_request_t *s_cut;   // PSRAM, trang_task only: the cancel a lost headset sends
static int64_t s_pushed_us;

static bool lock(void)
{
    return xSemaphoreTake(m_web, pdMS_TO_TICKS(LOCK_WAIT_MS)) == pdTRUE;
}

static void unlock(void)
{
    xSemaphoreGive(m_web);
}

static void json_headers(httpd_req_t *req, const char *status)
{
    httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
}

// A generated writer's flush for an HTTP body: its buffer holds the whole body, sent at the end.
static bool respond_whole(void *ctx, const char *text, size_t bytes, bool last)
{
    return last && httpd_resp_send(ctx, text, (ssize_t)bytes) == ESP_OK;
}

static esp_err_t send_error(httpd_req_t *req, const char *status, const char *code)
{
    web_error_t error = {0};
    strlcpy(error.code, code, sizeof(error.code));
    char text[GEN_WEB_ERROR_TEXT_MAX_BYTES];
    gen_json_out_t out = {.buf = text, .cap = sizeof(text), .flush = respond_whole, .ctx = req};
    json_headers(req, status);
    web_error_write(&error, &out);
    return gen_json_end(&out) ? ESP_OK : ESP_FAIL;
}

// Only trang_task sends on the WebSocket, so httpd leaves its refusal for it; a socket taken over is closing.
static void refuse(int fd, const char *code)
{
    if (!lock()) { return; }
    if (fd == s->ws_fd) { strlcpy(s->refusal, code, sizeof(s->refusal)); }
    unlock();
}

static void lend_json_area(void)
{
    if (net_mqtt_json_lend(s_json_area, JSON_AREA_BYTES) != ESP_OK) {
        ESP_LOGW(TAG, "JSON area held by another task");
    }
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
        if (++s->tries < APP_PIN_TRIES_MAX) { return "PIN_WRONG"; }
        s->tries = 0;
        s->locked_until_us = now + (int64_t)APP_PIN_LOCKED_S * US_PER_S;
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
    lend_json_area();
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
    char text[GEN_WEB_SESSION_TEXT_MAX_BYTES];
    gen_json_out_t out = {.buf = text, .cap = sizeof(text), .flush = respond_whole, .ctx = req};
    json_headers(req, "200 OK");
    web_session_write(&session, &out);
    return gen_json_end(&out) ? ESP_OK : ESP_FAIL;
}

static const sample_plan_items_item_t *find_item(const char *take_id)
{
    const sample_plan_t *plan = &s_state->plan;
    for (uint8_t i = 0; s_state->has_plan && i < plan->items_count; i++) {
        if (strcmp(plan->items[i].take_id, take_id) == 0) { return &plan->items[i]; }
    }
    return NULL;
}

// The commands the chip has held of the person the page enrols, while that enrolment runs; else 0.
static uint8_t chip_held(void)
{
    const bool known = s_cfg.roster != NULL && xQueuePeek(s_cfg.roster, s_roster, 0) == pdTRUE;
    return known && s->enrol_code[0] != '\0' && strcmp(s_roster->enrolling, s->enrol_code) == 0
               ? s_roster->enrol_count
               : 0;
}

// A board that hears and speaks through a headset alone has no sound with none linked (KEHOACH 10.7).
static bool soundless(void)
{
    for (uint8_t i = 0; s->has_headset && i < s->headset.count; i++) {
        if (s->headset.devices[i].connected) { return false; }
    }
    return s->has_headset;
}

static const char *start_take(const char *take_id)
{
    if (soundless()) { return "NO_HEADSET"; }
    const sample_plan_items_item_t *item = find_item(take_id);
    if (s_cfg.vision == NULL || item == NULL) { return "TAKE_UNKNOWN"; }
    if (s->take_id[0] != '\0') { return "VISION_BUSY"; }
    const uint8_t seconds = item->has_seconds ? item->seconds : s_state->plan.seconds;
    app_vision_req_t request = {.mode = APP_VISION_SAMPLE, .seconds = seconds};
    strlcpy(request.sample_id, take_id, sizeof(request.sample_id));
    // Zero timeout: a board busy with a picture or a take refuses at once (KEHOACH 5.3).
    if (xQueueSend(s_cfg.vision, &request, 0) != pdTRUE) { return "VISION_BUSY"; }
    strlcpy(s->take_id, take_id, sizeof(s->take_id));
    s->take_started_us = esp_timer_get_time();
    s->take_seconds = seconds;
    s->take_enrols = item->has_enrol && item->enrol == SAMPLE_PLAN_ITEMS_ITEM_ENROL_COMMAND;
    s->take_held = chip_held();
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

// A name as people write it: printable, no quote or backslash, more than spaces (KEHOACH 10.7).
static bool name_fits(const char *name)
{
    bool word = false;
    for (const unsigned char *at = (const unsigned char *)name; *at != '\0'; at++) {
        if (*at < PRINTABLE_FIRST || *at == ASCII_DEL || *at == '"' || *at == '\\') { return false; }
        if (*at != ' ') { word = true; }
    }
    return word;
}

static bool code_fits(const char *code)
{
    const size_t prefix = strlen(CODE_PREFIX);
    if (strncmp(code, CODE_PREFIX, prefix) != 0) { return false; }
    size_t digits = 0;
    for (const char *at = code + prefix; *at != '\0'; at++, digits++) {
        if (*at < '0' || *at > '9') { return false; }
    }
    return digits >= CODE_DIGITS_MIN && digits <= CODE_DIGITS_MAX;
}

static bool person_code(const web_action_t *action, recorder_ask_t *ask)
{
    if (!action->has_code || !code_fits(action->code)) { return false; }
    ask->has_code = true;
    strlcpy(ask->code, action->code, sizeof(ask->code));
    return true;
}

static bool person_fields(const web_action_t *action, recorder_ask_t *ask)
{
    if (!action->has_name || !action->has_gender || !action->has_region || !name_fits(action->name)) {
        return false;
    }
    ask->has_name = ask->has_gender = ask->has_region = true;
    ask->has_birth_year = action->has_birth_year;
    ask->birth_year = action->birth_year;
    strlcpy(ask->name, action->name, sizeof(ask->name));
    return recorder_ask_gender_parse(web_action_gender_str(action->gender), &ask->gender) &&
           recorder_ask_region_parse(web_action_region_str(action->region), &ask->region);
}

// The server keeps the board's people: the page asks it for each change and waits for the answer
// (KEHOACH 10.7).
static const char *ask_person(const web_action_t *action, int64_t now)
{
    recorder_ask_t ask = {0};
    bool fits;
    if (action->op == WEB_ACTION_OP_PERSON_ADD) {
        ask.op = RECORDER_ASK_OP_ADD;
        ask.has_consent = ask.consent = true;
        fits = action->has_consent && action->consent && person_fields(action, &ask);
    } else if (action->op == WEB_ACTION_OP_PERSON_EDIT) {
        ask.op = RECORDER_ASK_OP_EDIT;
        fits = person_code(action, &ask) && person_fields(action, &ask);
    } else if (action->op == WEB_ACTION_OP_ENROL) {
        ask.op = RECORDER_ASK_OP_ENROL;
        fits = person_code(action, &ask);
    } else {
        ask.op = RECORDER_ASK_OP_REMOVE;
        fits = person_code(action, &ask);
    }
    web_state_person_op_t op;
    if (!fits || !web_state_person_op_parse(recorder_ask_op_str(ask.op), &op)) { return "SET_REFUSED"; }
    if ((xEventGroupGetBits(s_cfg.system) & APP_BIT_MQTT_OK) == 0) { return "PERSON_OFFLINE"; }
    if (!lock()) { return "BOARD_BUSY"; }
    const bool asking = s->has_person && s->person_state == WEB_STATE_PERSON_STATE_ASKING;
    unlock();
    if (asking) { return "BOARD_BUSY"; }
    const esp_err_t err = net_mqtt_ask_recorder(&ask);
    if (err != ESP_OK) { return err == ESP_ERR_INVALID_STATE ? "PERSON_OFFLINE" : "BOARD_BUSY"; }
    if (!lock()) { return NULL; }
    s->has_person = true;
    s->person_op = op;
    s->person_state = WEB_STATE_PERSON_STATE_ASKING;
    s->person_at_us = now;
    strlcpy(s->person_code, ask.has_code ? ask.code : "", sizeof(s->person_code));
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
    app_bt_req_t request = {.op = action->op == WEB_ACTION_OP_BT_PAIR         ? APP_BT_PAIR
                                  : action->op == WEB_ACTION_OP_BT_DISCONNECT ? APP_BT_UNLINK
                                  : action->op == WEB_ACTION_OP_BT_FORGET     ? APP_BT_FORGET
                                                                              : APP_BT_SEARCH};
    if (request.op != APP_BT_SEARCH &&
        (!action->has_address || !parse_address(action->address, request.address))) {
        return "SET_REFUSED";
    }
    return xQueueSend(s_cfg.bt, &request, 0) == pdTRUE ? NULL : "BOARD_BUSY";
}

// The chip's part of an enrolment goes to xac_task as the console's does; the page reads its progress back
// from q_roster (KEHOACH 10.18).
static const char *ask_enrol(const web_action_t *action)
{
    if (s_cfg.speakers == NULL) { return "NO_VOICE_CHECK"; }
    const bool start = action->op == WEB_ACTION_OP_ENROL_START;
    if (start && (!action->has_code || !code_fits(action->code))) { return "SET_REFUSED"; }
    memset(s_ask, 0, sizeof(*s_ask));
    s_ask->op = start ? APP_SPEAKER_ENROL : APP_SPEAKER_ENROL_CANCEL;
    if (start) { strlcpy(s_ask->id, action->code, sizeof(s_ask->id)); }
    // Zero timeout: xac_task may be in a run of the speaker net, and the page is told the board is busy.
    if (xQueueSend(s_cfg.speakers, s_ask, 0) != pdTRUE) { return "BOARD_BUSY"; }
    if (!lock()) { return NULL; }
    if (start) { strlcpy(s->enrol_code, action->code, sizeof(s->enrol_code)); }
    s->dirty = true;
    unlock();
    return NULL;
}

// The page's settings take the server's path: dieu_task applies them, net_task writes them (KEHOACH 7.3).
static const char *ask_setting(const web_action_t *action, const svc_web_settings_t *bounds)
{
    const uint16_t lo = bounds->volume_min_percent;
    const uint16_t hi = PERCENT_FULL;
    if (!action->has_key || !action->has_value || action->value < lo || action->value > hi) {
        return "SET_REFUSED";
    }
    device_cmd_t cmd = {.op = DEVICE_CMD_OP_SET_CONFIG, .has_key = true, .has_value = true};
    strlcpy(cmd.key, "speak/volume", sizeof(cmd.key));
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
    const bool mute = soundless();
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
    case WEB_ACTION_OP_PERSON_ADD:
    case WEB_ACTION_OP_PERSON_EDIT:
    case WEB_ACTION_OP_PERSON_REMOVE: return ask_person(action, now);
    case WEB_ACTION_OP_ENROL: return mute ? "NO_HEADSET" : ask_person(action, now);
    case WEB_ACTION_OP_ENROL_START: return mute ? "NO_HEADSET" : ask_enrol(action);
    case WEB_ACTION_OP_ENROL_CANCEL: return ask_enrol(action);
    case WEB_ACTION_OP_SET: return ask_setting(action, &bounds);
    default: return ask_headset(action);
    }
}

static bool open_socket(httpd_req_t *req)
{
    const int fd = httpd_req_to_sockfd(req);
    // No Nagle: each fragment of a state would wait for the page's delayed ACK of the last one.
    const int on = 1;
    if (setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &on, sizeof(on)) != 0) {
        ESP_LOGW(TAG, "socket %d keeps Nagle", fd);
    }
    if (!lock()) { return false; }
    const int old = s->ws_fd;
    s->ws_fd = fd;
    s->dirty = true;
    // One page at a time: a newer one takes the socket, and trang_task tells the older why (KEHOACH 10.7).
    if (old >= 0 && old != fd) {
        if (s->taken_fd >= 0) { httpd_sess_trigger_close(s_server, s->taken_fd); }
        s->taken_fd = old;
    }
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
    lend_json_area();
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
    const int fd = httpd_req_to_sockfd(req);
    const char *code = act(fd, &action);
    memset(&action, 0, sizeof(action));
    if (code != NULL) { refuse(fd, code); }
    return ESP_OK;
}

static void on_close(httpd_handle_t server, int fd)
{
    (void)server;
    if (lock()) {
        if (s->ws_fd == fd) { s->ws_fd = -1; }
        if (s->taken_fd == fd) { s->taken_fd = -1; }
        unlock();
    }
    close(fd);
}

// The enrolment passages as svc_voice keeps them on the card, the down/enrol message whole (KEHOACH 10.18).
static esp_err_t on_passages(httpd_req_t *req)
{
    if (s_cfg.read == NULL) { return send_error(req, "404 Not Found", "NO_PASSAGES"); }
    char *text = heap_caps_malloc(NET_MQTT_ENROL_TEXT_BYTES, MALLOC_CAP_SPIRAM);
    size_t got = 0;
    const esp_err_t err =
        text != NULL ? s_cfg.read(GEN_ENROL_CARD_FILE, 0, (uint8_t *)text, NET_MQTT_ENROL_TEXT_BYTES, &got)
                     : ESP_ERR_NO_MEM;
    const esp_err_t sent =
        err == ESP_OK && got > 0 ? (json_headers(req, "200 OK"), httpd_resp_send(req, text, (ssize_t)got))
        : err == ESP_OK || err == ESP_FAIL ? send_error(req, "404 Not Found", "NO_PASSAGES")
                                           : send_error(req, "503 Service Unavailable", "NO_PASSAGES");
    heap_caps_free(text);
    return sent;
}

static void copy_or_empty(char *out, size_t cap, const char *text)
{
    strlcpy(out, text != NULL ? text : "", cap);
}

esp_err_t svc_web_init(const svc_web_config_t *cfg)
{
    if (cfg == NULL || cfg->system == NULL || cfg->plan == NULL || cfg->result == NULL || cfg->done == NULL ||
        cfg->wifi == NULL || cfg->cmd == NULL || cfg->claim == NULL || cfg->signup == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (s_server != NULL) { return ESP_ERR_INVALID_STATE; }
    s_cfg = *cfg;
    copy_or_empty(s_device_id, sizeof(s_device_id), cfg->device_id);
    copy_or_empty(s_fw, sizeof(s_fw), cfg->fw);
    m_web = xSemaphoreCreateMutexStatic(&s_web_mutex);
    s = heap_caps_calloc(1, sizeof(*s), MALLOC_CAP_SPIRAM);
    s_offer_in = heap_caps_malloc(sizeof(*s_offer_in), MALLOC_CAP_SPIRAM);
    s_state = heap_caps_calloc(1, sizeof(*s_state), MALLOC_CAP_SPIRAM);
    s_frame = heap_caps_malloc(FRAME_BYTES, MALLOC_CAP_SPIRAM);
    s_json_area = heap_caps_malloc(JSON_AREA_BYTES, MALLOC_CAP_SPIRAM);
    s_networks = heap_caps_malloc(NET_WIFI_NETWORKS_MAX * sizeof(*s_networks), MALLOC_CAP_SPIRAM);
    s_roster = heap_caps_calloc(1, sizeof(*s_roster), MALLOC_CAP_SPIRAM);
    s_ask = heap_caps_malloc(sizeof(*s_ask), MALLOC_CAP_SPIRAM);
    s_cut = heap_caps_malloc(sizeof(*s_cut), MALLOC_CAP_SPIRAM);
    if (s == NULL || s_offer_in == NULL || s_state == NULL || s_frame == NULL || s_json_area == NULL ||
        s_networks == NULL || s_roster == NULL || s_ask == NULL || s_cut == NULL) {
        return ESP_ERR_NO_MEM;
    }
    s->pin = cfg->pin;
    s->settings = cfg->settings;
    s->ws_fd = -1;
    s->taken_fd = -1;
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
        {.uri = "/api/enrol", .method = HTTP_GET, .handler = on_passages},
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
    const bool had_work = s_state->has_plan && s_state->plan.has_work;
    if (xQueueReceive(s_cfg.plan, &s_state->plan, 0) != pdTRUE) { return; }
    // One short tone when work arrives on a board that had none (KEHOACH 10.7).
    if (!had_work && s_state->plan.has_work) { beep(APP_TONE_WAKE); }
    s_state->has_plan = true;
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

// Only the answer to the ask in flight counts: a late one to an ask that already FAILED is dropped.
static void take_person(const recorder_answer_t *answer, int64_t now)
{
    web_state_person_state_t state;
    const bool asking = s->has_person && s->person_state == WEB_STATE_PERSON_STATE_ASKING;
    if (!asking || strcmp(recorder_answer_op_str(answer->op), web_state_person_op_str(s->person_op)) != 0 ||
        !web_state_person_state_parse(recorder_answer_state_str(answer->state), &state)) {
        return;
    }
    s->person_state = state;
    s->person_at_us = now;
    strlcpy(s->person_code, answer->has_code ? answer->code : "", sizeof(s->person_code));
    s->dirty = true;
}

// An ask unanswered becomes FAILED; an answer is dropped once the page that asked had its time with it.
static void follow_person(int64_t now)
{
    if (!s->has_person) { return; }
    const bool asking = s->person_state == WEB_STATE_PERSON_STATE_ASKING;
    if (asking && now - s->person_at_us > (int64_t)PERSON_WAIT_S * US_PER_S) {
        s->person_state = WEB_STATE_PERSON_STATE_FAILED;
        s->person_at_us = now;
        s->dirty = true;
    } else if (!asking && now - s->person_at_us > (int64_t)PERSON_KEEP_S * US_PER_S) {
        s->has_person = false;
        s->dirty = true;
    }
}

// An enrolment's command take ends once the chip holds a command, or the enrolment ends, so the person never
// waits on Dừng; the page follows the roster as it moves (KEHOACH 10.18).
static void follow_enrol(void)
{
    static uint32_t shown;
    if (s_cfg.roster == NULL || xQueuePeek(s_cfg.roster, s_roster, 0) != pdTRUE) { return; }
    if (s_roster->serial != shown) {
        shown = s_roster->serial;
        s->dirty = true;
    }
    if (s->take_id[0] == '\0' || !s->take_enrols) { return; }
    const bool enrolling = strcmp(s_roster->enrolling, s->enrol_code) == 0;
    if ((enrolling && s_roster->enrol_count > s->take_held) || !enrolling) {
        s->take_enrols = false;
        if (stop_take() == NULL) { ESP_LOGI(TAG, "take %s ends: the chip held its command", s->take_id); }
    }
}

// A lost headset ends the page's sound work: the take stops as on Dừng, the chip's enrolment is cancelled.
static void follow_sound(void)
{
    const bool enrolling = s->enrol_code[0] != '\0' && strcmp(s_roster->enrolling, s->enrol_code) == 0;
    if (!enrolling) { s->enrol_cut = false; }
    if (!soundless()) { return; }
    if (s->take_id[0] != '\0' && !s->stop_asked) { (void)stop_take(); }
    if (!enrolling || s->enrol_cut || s_cfg.speakers == NULL) { return; }
    memset(s_cut, 0, sizeof(*s_cut));
    s_cut->op = APP_SPEAKER_ENROL_CANCEL;
    s->enrol_cut = xQueueSend(s_cfg.speakers, s_cut, 0) == pdTRUE;
    ESP_LOGI(TAG, "headset lost: enrolment of %s cancelled", s->enrol_code);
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

static void fill_person(void)
{
    s_state->has_person = s->has_person;
    if (!s->has_person) { return; }
    s_state->person.op = s->person_op;
    s_state->person.state = s->person_state;
    s_state->person.has_code = s->person_code[0] != '\0';
    strlcpy(s_state->person.code, s->person_code, sizeof(s_state->person.code));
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
        out->connecting = in->connecting;
        out->failed = in->failed;
        out->has_battery_percent = in->battery_percent > 0;
        out->battery_percent = in->battery_percent;
    }
}

static void fill_enrol(void)
{
    web_state_enrol_t *out = &s_state->enrol;
    s_state->has_enrol = true;
    out->records = s_cfg.vision != NULL;
    out->checks = s_cfg.roster != NULL && xQueuePeek(s_cfg.roster, s_roster, 0) == pdTRUE;
    if (!out->checks) { return; }
    for (uint8_t i = 0; i < s_roster->count && out->enrolled_count < APP_SPEAKERS_MAX; i++) {
        if (s_roster->enrolled[i]) {
            strlcpy(out->enrolled[out->enrolled_count++], s_roster->speakers[i].id, sizeof(out->enrolled[0]));
        }
    }
    const char *code = s->enrol_code[0] != '\0' ? s->enrol_code : s_roster->enrolling;
    out->has_code = code[0] != '\0';
    if (!out->has_code) { return; }
    strlcpy(out->code, code, sizeof(out->code));
    out->has_need = true;
    out->need = GEN_SPEAKER_ENROL_COMMANDS;
    const bool listening = strcmp(s_roster->enrolling, code) == 0;
    const bool ended = !listening && strcmp(s_roster->ended, code) == 0;
    out->has_state = listening || ended;
    out->state = listening               ? WEB_STATE_ENROL_STATE_LISTENING
                 : s_roster->ended_whole ? WEB_STATE_ENROL_STATE_DONE
                                         : WEB_STATE_ENROL_STATE_ENDED;
    out->has_count = listening;
    out->count = listening ? s_roster->enrol_count : 0;
}

static void fill_status(void)
{
    web_state_status_t *out = &s_state->status;
    strlcpy(out->fw, s_fw, sizeof(out->fw));
}

static void fill_state(int64_t now)
{
    // The plan in s_state is the page's one copy of the work, so a refill clears all but it.
    const bool has_plan = s_state->has_plan;
    const size_t plan_end = offsetof(web_state_t, plan) + sizeof(s_state->plan);
    memset(s_state, 0, offsetof(web_state_t, plan));
    memset((uint8_t *)s_state + plan_end, 0, sizeof(*s_state) - plan_end);
    s_state->has_plan = has_plan;
    strlcpy(s_state->device_id, s_device_id, sizeof(s_state->device_id));
    s_state->online = (xEventGroupGetBits(s_cfg.system) & APP_BIT_MQTT_OK) != 0;
    s_state->pin_set = s->pin != 0;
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
    fill_person();
    s_state->settings = (web_state_settings_t){
        .volume = s->settings.volume_percent,
        .volume_min = s->settings.volume_min_percent,
    };
    fill_headset();
    fill_enrol();
    fill_status();
}

// A generated writer's flush: each buffer of text is one fragment of a single WebSocket message.
static bool send_frame(void *ctx, const char *text, size_t bytes, bool last)
{
    frames_t *frames = ctx;
    httpd_ws_frame_t frame = {
        .type = frames->started ? HTTPD_WS_TYPE_CONTINUE : HTTPD_WS_TYPE_TEXT,
        .final = last,
        .fragmented = frames->started || !last,
        .payload = (uint8_t *)text,
        .len = bytes,
    };
    frames->started = true;
    return httpd_ws_send_frame_async(s_server, frames->fd, &frame) == ESP_OK;
}

static void push(int fd, const char *refusal)
{
    frames_t frames = {.fd = fd};
    gen_json_out_t out = {.buf = s_frame, .cap = FRAME_BYTES, .flush = send_frame, .ctx = &frames};
    if (refusal[0] != '\0') {
        web_error_t error = {0};
        strlcpy(error.code, refusal, sizeof(error.code));
        web_error_write(&error, &out);
    } else {
        web_state_write(s_state, &out);
    }
    if (!gen_json_end(&out)) {
        ESP_LOGW(TAG, "page socket %d gone", fd);
        httpd_sess_trigger_close(s_server, fd);
    }
}

static void tend_dns(void)
{
    esp_netif_ip_info_t ip;
    if (s_wifi.ap_on && ap_address(&ip)) {
        net_wifi_captive_dns_open(ip.ip.addr);
    } else if (!s_wifi.ap_on) {
        net_wifi_captive_dns_close();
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
    net_wifi_captive_dns_serve();
    const bool offered = xQueueReceive(s_cfg.claim, s_offer_in, 0) == pdTRUE;
    recorder_answer_t answer;
    const bool answered = xQueueReceive(s_cfg.signup, &answer, 0) == pdTRUE;
    sample_result_t result;
    if (!lock()) { return; }
    const int64_t now = esp_timer_get_time();
    if (told) { take_done(&done); }
    while (xQueueReceive(s_cfg.result, &result, 0) == pdTRUE) {
        take_result(&result);
    }
    take_plan();
    if (offered) { take_claim(s_offer_in, now); }
    if (answered) { take_person(&answer, now); }
    follow_take(now);
    follow_enrol();
    follow_sound();
    follow_claim(now);
    follow_person(now);
    if (wifi_moved()) { s->dirty = true; }
    const bool ticking =
        (s->take_id[0] != '\0' && now - s_pushed_us >= TICK_US) || now - s_pushed_us >= STATUS_EVERY_US;
    const int fd = s->ws_fd;
    char refusal[sizeof(s->refusal)];
    strlcpy(refusal, s->refusal, sizeof(refusal));
    s->refusal[0] = '\0';
    const int taken = s->taken_fd;
    s->taken_fd = -1;
    const bool due = fd >= 0 && (s->dirty || ticking);
    if (due) {
        fill_state(now);
        s->dirty = false;
    }
    unlock();
    if (taken >= 0) {
        push(taken, "PAGE_TAKEN");
        httpd_sess_trigger_close(s_server, taken);
    }
    if (fd >= 0 && refusal[0] != '\0') { push(fd, refusal); }
    if (!due) { return; }
    s_pushed_us = now;
    push(fd, "");
}
