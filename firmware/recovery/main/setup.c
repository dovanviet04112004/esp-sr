#include "setup.h"

#include <ctype.h>
#include <inttypes.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "app_events.h"
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"

#define US_PER_S 1000000LL
#define BODY_MAX_BYTES 512
#define STATE_MAX_BYTES 3072
#define PIN_FIELD_BYTES 16
#define ENCODED_PER_BYTE 3 // %XX
#define HEX 16

extern const char setup_html_start[] asm("_binary_setup_html_start");
extern const char setup_html_end[] asm("_binary_setup_html_end");

static const char *TAG = "setup";

static httpd_handle_t s_server;                            // app_main's
static portMUX_TYPE s_lock = portMUX_INITIALIZER_UNLOCKED; // guards the five below
static uint32_t s_pin;
static uint8_t s_tries;
static int64_t s_locked_until_us;
static setup_join_t s_join;
static bool s_has_join;
static bool s_scan;
static char s_state[STATE_MAX_BYTES]; // httpd's, as the four below
static net_wifi_network_t s_networks[NET_WIFI_NETWORKS_MAX];
static char s_body[BODY_MAX_BYTES + 1];
static char s_field[NET_WIFI_PASSWORD_BYTES * ENCODED_PER_BYTE + 1];
static setup_join_t s_asked;

static size_t put(char *out, size_t at, const char *format, ...)
{
    if (at >= STATE_MAX_BYTES) { return at; }
    va_list args;
    va_start(args, format);
    const int wrote = vsnprintf(out + at, STATE_MAX_BYTES - at, format, args);
    va_end(args);
    return wrote < 0 ? STATE_MAX_BYTES : at + (size_t)wrote;
}

static size_t put_text(char *out, size_t at, const char *text)
{
    at = put(out, at, "\"");
    for (const unsigned char *c = (const unsigned char *)text; *c != '\0'; c++) {
        at = *c == '"' || *c == '\\' ? put(out, at, "\\%c", *c)
             : *c < 0x20             ? put(out, at, "\\u%04x", *c)
                                     : put(out, at, "%c", *c);
    }
    return put(out, at, "\"");
}

static esp_err_t send_json(httpd_req_t *req, const char *status, const char *json)
{
    httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_sendstr(req, json);
}

static esp_err_t on_page(httpd_req_t *req)
{
    httpd_resp_set_type(req, "text/html; charset=utf-8");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_send(req, setup_html_start, setup_html_end - setup_html_start - 1);
}

static esp_err_t on_state(httpd_req_t *req)
{
    net_wifi_state_t wifi;
    net_wifi_state(&wifi);
    const size_t count = net_wifi_networks(s_networks, NET_WIFI_NETWORKS_MAX);
    const int64_t now = esp_timer_get_time();
    portENTER_CRITICAL(&s_lock);
    const bool asks_pin = s_pin != 0;
    const int64_t locked_us = s_locked_until_us > now ? s_locked_until_us - now : 0;
    portEXIT_CRITICAL(&s_lock);
    size_t at = put(s_state, 0,
                    "{\"pin\":%s,\"lockedS\":%" PRId64
                    ",\"scanning\":%s,\"joined\":%s,\"trying\":%s,\"failed\":%d,\"ssid\":",
                    asks_pin ? "true" : "false", (locked_us + US_PER_S - 1) / US_PER_S,
                    wifi.scanning ? "true" : "false", wifi.joined ? "true" : "false",
                    wifi.trying ? "true" : "false", (int)wifi.failed);
    at = put_text(s_state, at, wifi.ssid);
    at = put(s_state, at, ",\"networks\":[");
    for (size_t i = 0; i < count; i++) {
        at = put(s_state, at, "%s{\"ssid\":", i == 0 ? "" : ",");
        at = put_text(s_state, at, s_networks[i].ssid);
        at = put(s_state, at, ",\"rssi\":%d,\"secure\":%s}", s_networks[i].rssi_dbm,
                 s_networks[i].secure ? "true" : "false");
    }
    at = put(s_state, at, "]}");
    if (at >= STATE_MAX_BYTES) {
        return send_json(req, "500 Internal Server Error", "{\"code\":\"TOO_MANY\"}");
    }
    return send_json(req, "200 OK", s_state);
}

static esp_err_t on_scan(httpd_req_t *req)
{
    portENTER_CRITICAL(&s_lock);
    s_scan = true;
    portEXIT_CRITICAL(&s_lock);
    return send_json(req, "202 Accepted", "{}");
}

static bool url_decode(char *text)
{
    char *out = text;
    for (const char *in = text; *in != '\0'; in++) {
        if (*in == '%') {
            if (!isxdigit((unsigned char)in[1]) || !isxdigit((unsigned char)in[2])) { return false; }
            const char hex[3] = {in[1], in[2], '\0'};
            *out++ = (char)strtol(hex, NULL, HEX);
            in += 2;
        } else {
            *out++ = *in == '+' ? ' ' : *in;
        }
    }
    *out = '\0';
    return true;
}

// A field absent reads as empty; one too long for out fails.
static bool field(const char *name, char *out, size_t out_bytes)
{
    const esp_err_t err = httpd_query_key_value(s_body, name, s_field, sizeof(s_field));
    if (err == ESP_ERR_NOT_FOUND) {
        out[0] = '\0';
        return true;
    }
    if (err != ESP_OK || !url_decode(s_field) || strlen(s_field) >= out_bytes) { return false; }
    strlcpy(out, s_field, out_bytes);
    return true;
}

// Wrong PINs lock the page as they lock the board's own page (KEHOACH 10.7).
static const char *check_pin(const char *typed)
{
    const int64_t now = esp_timer_get_time();
    const uint32_t given = (uint32_t)strtoul(typed, NULL, 10);
    const char *code = NULL;
    portENTER_CRITICAL(&s_lock);
    if (s_pin == 0) {
        code = NULL;
    } else if (s_locked_until_us > now) {
        code = "PIN_LOCKED";
    } else if (typed[0] == '\0' || given != s_pin) {
        s_tries++;
        if (s_tries >= APP_PIN_TRIES_MAX) {
            s_tries = 0;
            s_locked_until_us = now + (int64_t)APP_PIN_LOCKED_S * US_PER_S;
            code = "PIN_LOCKED";
        } else {
            code = "PIN_WRONG";
        }
    } else {
        s_tries = 0;
    }
    portEXIT_CRITICAL(&s_lock);
    return code;
}

static esp_err_t on_join(httpd_req_t *req)
{
    if (req->content_len == 0 || req->content_len > BODY_MAX_BYTES) {
        return send_json(req, "400 Bad Request", "{\"code\":\"BAD_INPUT\"}");
    }
    size_t got = 0;
    while (got < req->content_len) {
        const int part = httpd_req_recv(req, s_body + got, req->content_len - got);
        if (part <= 0) { return ESP_FAIL; }
        got += (size_t)part;
    }
    s_body[got] = '\0';
    char pin[PIN_FIELD_BYTES];
    const bool read = field("ssid", s_asked.ssid, sizeof(s_asked.ssid)) &&
                      field("password", s_asked.password, sizeof(s_asked.password)) &&
                      field("pin", pin, sizeof(pin));
    memset(s_body, 0, sizeof(s_body));
    memset(s_field, 0, sizeof(s_field));
    if (!read || s_asked.ssid[0] == '\0') {
        memset(&s_asked, 0, sizeof(s_asked));
        return send_json(req, "400 Bad Request", "{\"code\":\"BAD_INPUT\"}");
    }
    const char *refused = check_pin(pin);
    if (refused != NULL) {
        memset(&s_asked, 0, sizeof(s_asked));
        return send_json(req, "403 Forbidden",
                         strcmp(refused, "PIN_LOCKED") == 0 ? "{\"code\":\"PIN_LOCKED\"}"
                                                            : "{\"code\":\"PIN_WRONG\"}");
    }
    portENTER_CRITICAL(&s_lock);
    s_join = s_asked;
    s_has_join = true;
    portEXIT_CRITICAL(&s_lock);
    ESP_LOGW(TAG, "the page asks to join %s", s_asked.ssid);
    memset(&s_asked, 0, sizeof(s_asked));
    return send_json(req, "202 Accepted", "{}");
}

// A phone checks for a captive portal at some other path: sending it to the page opens the picker.
static esp_err_t on_missing(httpd_req_t *req, httpd_err_code_t error)
{
    (void)error;
    httpd_resp_set_status(req, "302 Found");
    httpd_resp_set_hdr(req, "Location", "/");
    return httpd_resp_send(req, NULL, 0);
}

esp_err_t setup_start(uint32_t pin)
{
    if (s_server != NULL) { return ESP_OK; }
    portENTER_CRITICAL(&s_lock);
    s_pin = pin;
    portEXIT_CRITICAL(&s_lock);
    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    config.lru_purge_enable = true;
    esp_err_t err = httpd_start(&s_server, &config);
    if (err != ESP_OK) {
        s_server = NULL;
        ESP_LOGE(TAG, "no page: %s", esp_err_to_name(err));
        return err;
    }
    const httpd_uri_t routes[] = {
        {.uri = "/", .method = HTTP_GET, .handler = on_page},
        {.uri = "/api/state", .method = HTTP_GET, .handler = on_state},
        {.uri = "/api/scan", .method = HTTP_POST, .handler = on_scan},
        {.uri = "/api/join", .method = HTTP_POST, .handler = on_join},
    };
    for (size_t i = 0; i < sizeof(routes) / sizeof(routes[0]) && err == ESP_OK; i++) {
        err = httpd_register_uri_handler(s_server, &routes[i]);
    }
    if (err == ESP_OK) { err = httpd_register_err_handler(s_server, HTTPD_404_NOT_FOUND, on_missing); }
    ESP_LOGW(TAG, "network picker on port %d: %s", config.server_port, esp_err_to_name(err));
    return err;
}

void setup_stop(void)
{
    if (s_server == NULL) { return; }
    httpd_stop(s_server);
    s_server = NULL;
    ESP_LOGW(TAG, "network picker off");
}

bool setup_take_join(setup_join_t *out)
{
    portENTER_CRITICAL(&s_lock);
    const bool has = s_has_join;
    if (has) { *out = s_join; }
    memset(&s_join, 0, sizeof(s_join));
    s_has_join = false;
    portEXIT_CRITICAL(&s_lock);
    return has;
}

bool setup_take_scan(void)
{
    portENTER_CRITICAL(&s_lock);
    const bool asked = s_scan;
    s_scan = false;
    portEXIT_CRITICAL(&s_lock);
    return asked;
}
