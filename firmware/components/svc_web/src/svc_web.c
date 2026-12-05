#include "svc_web.h"

#include <inttypes.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#include "app_events.h"
#include "esp_heap_caps.h"
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "freertos/semphr.h"
#include "gen_payload.h"
#include "net_mqtt.h"

#define STACK_BYTES 6144
#define SERVER_PRIORITY 5
#define SERVER_CORE 0
#define SOCKETS_MAX 3 // the WebSocket and the requests loading the page
#define LOCK_WAIT_MS 100
#define STEP_WAIT_MS 200
#define TICK_US 1000000 // a running take's clock moves on the page this often
#define SESSION_S 1800
#define TRIES_MAX 5
#define LOCKED_S 300
#define BODY_BYTES 256
#define TOKEN_HEX 32
#define QUERY_BYTES 64
#define STATE_TEXT_BYTES 24576
#define ERROR_TEXT_BYTES 64
#define SESSION_TEXT_BYTES 96
#define PIN_TEXT_BYTES 12 // a u32 at its widest
#define RESULTS_MAX 8
#define TAKE_GRACE_S 30 // past seconds, a take svc_capture never ended
#define US_PER_MS 1000
#define US_PER_S 1000000

extern const uint8_t s_page_start[] asm("_binary_index_html_gz_start");
extern const uint8_t s_page_end[] asm("_binary_index_html_gz_end");

static const char *TAG = "svc_web";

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
    int ws_fd; // the page's WebSocket; -1 when none
    bool dirty;
} page_t;

static svc_web_config_t s_cfg;
static char s_device_id[sizeof(((web_state_t *)NULL)->device_id)];
static httpd_handle_t s_server;
static SemaphoreHandle_t m_web;
static StaticSemaphore_t s_web_mutex;
static page_t *s;                // PSRAM, under m_web
static sample_plan_t *s_plan_in; // PSRAM, trang_task only
static web_state_t *s_state;     // PSRAM, trang_task only
static char *s_text;             // PSRAM, trang_task only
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
    if (find_item(take_id) == NULL) { return "TAKE_UNKNOWN"; }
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

static const char *act(int fd, const web_action_t *action)
{
    if (!lock()) { return "VISION_BUSY"; }
    const int64_t now = esp_timer_get_time();
    const char *code = NULL;
    if (fd != s->ws_fd || now >= s->token_until_us) {
        code = "TOKEN_EXPIRED";
    } else {
        s->token_until_us = now + (int64_t)SESSION_S * US_PER_S;
        code = action->op == WEB_ACTION_OP_RECORD ? start_take(action->take_id) : stop_take();
    }
    unlock();
    return code;
}

static bool open_socket(httpd_req_t *req)
{
    char query[QUERY_BYTES], token[TOKEN_HEX + 1];
    bool ok = httpd_req_get_url_query_str(req, query, sizeof(query)) == ESP_OK &&
              httpd_query_key_value(query, "token", token, sizeof(token)) == ESP_OK;
    if (!ok || !lock()) { return false; }
    const int64_t now = esp_timer_get_time();
    ok = s->token[0] != '\0' && strcmp(token, s->token) == 0 && now < s->token_until_us;
    if (ok) {
        const int old = s->ws_fd;
        s->ws_fd = httpd_req_to_sockfd(req);
        s->token_until_us = now + (int64_t)SESSION_S * US_PER_S;
        s->dirty = true;
        // One page at a time: a newer one takes over the socket (KEHOACH 10.7).
        if (old >= 0 && old != s->ws_fd) { httpd_sess_trigger_close(s_server, old); }
    }
    unlock();
    return ok;
}

static esp_err_t on_socket(httpd_req_t *req)
{
    if (req->method == HTTP_GET) {
        if (open_socket(req)) { return ESP_OK; }
        send_ws_error(req, "TOKEN_EXPIRED");
        return ESP_FAIL;
    }
    uint8_t body[BODY_BYTES];
    httpd_ws_frame_t frame = {0};
    if (httpd_ws_recv_frame(req, &frame, 0) != ESP_OK) { return ESP_FAIL; }
    if (frame.type != HTTPD_WS_TYPE_TEXT || frame.len >= sizeof(body)) { return ESP_OK; }
    frame.payload = body;
    if (httpd_ws_recv_frame(req, &frame, frame.len) != ESP_OK) { return ESP_FAIL; }
    web_action_t action;
    if (net_mqtt_parse_web_action((const char *)body, frame.len, &action) != ESP_OK) {
        ESP_LOGW(TAG, "a frame outside web_action, %u bytes", (unsigned)frame.len);
        return ESP_OK;
    }
    const char *code = act(httpd_req_to_sockfd(req), &action);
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

esp_err_t svc_web_init(const svc_web_config_t *cfg)
{
    if (cfg == NULL || cfg->vision == NULL || cfg->system == NULL || cfg->plan == NULL ||
        cfg->result == NULL || cfg->done == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (s_server != NULL) { return ESP_ERR_INVALID_STATE; }
    s_cfg = *cfg;
    strlcpy(s_device_id, cfg->device_id != NULL ? cfg->device_id : "", sizeof(s_device_id));
    m_web = xSemaphoreCreateMutexStatic(&s_web_mutex);
    s = heap_caps_calloc(1, sizeof(*s), MALLOC_CAP_SPIRAM);
    s_plan_in = heap_caps_malloc(sizeof(*s_plan_in), MALLOC_CAP_SPIRAM);
    s_state = heap_caps_malloc(sizeof(*s_state), MALLOC_CAP_SPIRAM);
    s_text = heap_caps_malloc(STATE_TEXT_BYTES, MALLOC_CAP_SPIRAM);
    if (s == NULL || s_plan_in == NULL || s_state == NULL || s_text == NULL) { return ESP_ERR_NO_MEM; }
    s->pin = cfg->pin;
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
        {.uri = "/api/ws", .method = HTTP_GET, .handler = on_socket, .is_websocket = true},
    };
    for (size_t i = 0; i < sizeof(routes) / sizeof(routes[0]) && err == ESP_OK; i++) {
        err = httpd_register_uri_handler(s_server, &routes[i]);
    }
    ESP_LOGI(TAG, "page on port %d, %s", server.server_port, s->pin != 0 ? "PIN set" : "no PIN yet");
    return err;
}

void svc_web_set_pin(uint32_t pin)
{
    if (s == NULL || !lock()) { return; }
    s->pin = pin;
    s->tries = 0;
    s->locked_until_us = 0;
    s->token[0] = '\0';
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

static void fill_state(int64_t now)
{
    memset(s_state, 0, sizeof(*s_state));
    strlcpy(s_state->device_id, s_device_id, sizeof(s_state->device_id));
    s_state->online = (xEventGroupGetBits(s_cfg.system) & APP_BIT_MQTT_OK) != 0;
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

void svc_web_step(void)
{
    if (s == NULL) {
        vTaskDelay(pdMS_TO_TICKS(STEP_WAIT_MS));
        return;
    }
    app_sample_done_t done;
    const bool told = xQueueReceive(s_cfg.done, &done, pdMS_TO_TICKS(STEP_WAIT_MS)) == pdTRUE;
    sample_result_t result;
    if (!lock()) { return; }
    const int64_t now = esp_timer_get_time();
    if (told) { take_done(&done); }
    while (xQueueReceive(s_cfg.result, &result, 0) == pdTRUE) {
        take_result(&result);
    }
    take_plan();
    follow_take(now);
    const bool ticking = s->take_id[0] != '\0' && now - s_pushed_us >= TICK_US;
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
