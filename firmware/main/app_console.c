#include "app_console.h"

#include <ctype.h>
#include <inttypes.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "app_events.h"
#include "app_tasks.h"
#include "app_wiring.h"
#include "argtable3/argtable3.h"
#include "drv_camera.h"
#include "drv_i2c.h"
#include "drv_sd.h"
#include "esp_check.h"
#include "esp_console.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_wifi_types.h"
#include "freertos/FreeRTOS.h"
#include "freertos/stream_buffer.h"
#include "sdkconfig.h"
#include "svc_front.h"
#include "svc_listen.h"
#include "svc_report.h"
#include "svc_sensors.h"
#include "sys_storage.h"

#define REPL_STACK_BYTES 4096
#define REPL_PRIORITY 2
#define REPL_CORE 0
#define CMDLINE_BYTES 256
#define VALUE_BYTES 192
#define PROMPT "sr> "
#define I2C_ADDRESS_FIRST 0x08
#define I2C_ADDRESS_LAST 0x77
#define I2C_DUMP_BYTES_MAX 64
#define SSID_MAX_BYTES sizeof(((wifi_sta_config_t *)NULL)->ssid)
#define PASS_MAX_BYTES (sizeof(((wifi_sta_config_t *)NULL)->password) - 1)
#define PASS_MIN_BYTES 8 // WPA2 passphrase, IEEE 802.11i
#define STREAM_HOST_BYTES 64
#define HEX_BASE 16

typedef enum {
    TYPE_STR = 0,
    TYPE_U8,
    TYPE_I8,
    TYPE_U16,
    TYPE_U32,
    TYPE_COUNT,
} value_type_t;

static const char *TAG = "app_console";
static const char *const kTypeNames[TYPE_COUNT] = {"str", "u8", "i8", "u16", "u32"};
static const int64_t kTypeMin[TYPE_COUNT] = {0, 0, INT8_MIN, 0, 0};
static const int64_t kTypeMax[TYPE_COUNT] = {0, UINT8_MAX, INT8_MAX, UINT16_MAX, UINT32_MAX};

static struct {
    struct arg_str *action;
    struct arg_str *ssid;
    struct arg_str *pass;
    struct arg_lit *hex;
    struct arg_end *end;
} s_wifi_args;

static struct {
    struct arg_str *action;
    struct arg_str *ns;
    struct arg_str *key;
    struct arg_str *value;
    struct arg_str *type;
    struct arg_end *end;
} s_nvs_args;

static bool is_secret(const char *key)
{
    return strcmp(key, STORAGE_KEY_PASS) == 0 || strcmp(key, STORAGE_KEY_MQTT_PASS) == 0;
}

// linenoise keeps printable ASCII only, so a name with other bytes, as UTF-8 is, arrives as two hex digits a
// byte.
static bool from_hex(const char *hex, char *out, size_t cap)
{
    const size_t n = strlen(hex);
    if (n == 0 || n % 2 != 0 || n / 2 >= cap) { return false; }
    for (size_t i = 0; i < n; i++) {
        if (!isxdigit((unsigned char)hex[i])) { return false; }
    }
    for (size_t i = 0; i < n / 2; i++) {
        const char pair[3] = {hex[2 * i], hex[2 * i + 1], '\0'};
        out[i] = (char)strtoul(pair, NULL, 16);
        if (out[i] == '\0') { return false; }
    }
    out[n / 2] = '\0';
    return true;
}

static int wifi_cmd(int argc, char **argv)
{
    if (arg_parse(argc, argv, (void **)&s_wifi_args) != 0 ||
        strcmp(s_wifi_args.action->sval[0], "set") != 0) {
        printf("usage: wifi set [-x] <ssid> [pass]\n");
        return 1;
    }
    char decoded[SSID_MAX_BYTES + 1];
    const char *ssid = s_wifi_args.ssid->sval[0];
    if (s_wifi_args.hex->count > 0) {
        if (!from_hex(ssid, decoded, sizeof(decoded))) {
            printf("with -x the ssid is 1..%u bytes, two hex digits each, none zero\n",
                   (unsigned)SSID_MAX_BYTES);
            return 1;
        }
        ssid = decoded;
    }
    const char *pass = s_wifi_args.pass->count > 0 ? s_wifi_args.pass->sval[0] : "";
    const size_t pass_len = strlen(pass);
    if (strlen(ssid) > SSID_MAX_BYTES || pass_len > PASS_MAX_BYTES ||
        (pass_len > 0 && pass_len < PASS_MIN_BYTES)) {
        printf("ssid is 1..%u bytes, pass is empty or %u..%u bytes\n", (unsigned)SSID_MAX_BYTES,
               (unsigned)PASS_MIN_BYTES, (unsigned)PASS_MAX_BYTES);
        return 1;
    }
    esp_err_t err = sys_storage_set_str(STORAGE_NS_WIFI, STORAGE_KEY_SSID, ssid);
    if (err == ESP_OK) {
        err = pass_len > 0 ? sys_storage_set_str(STORAGE_NS_WIFI, STORAGE_KEY_PASS, pass)
                           : sys_storage_erase(STORAGE_NS_WIFI, STORAGE_KEY_PASS);
    }
    printf("wifi/ssid %s, wifi/pass %u chars: %s\n", ssid, (unsigned)pass_len, esp_err_to_name(err));
    return err == ESP_OK ? 0 : 1;
}

static esp_err_t read_int(const char *ns, const char *key, value_type_t type, int64_t *out)
{
    uint8_t u8 = 0;
    int8_t i8 = 0;
    uint16_t u16 = 0;
    uint32_t u32 = 0;
    esp_err_t err = ESP_ERR_INVALID_ARG;
    switch (type) {
    case TYPE_U8:
        err = sys_storage_get_u8(ns, key, &u8);
        *out = u8;
        break;
    case TYPE_I8:
        err = sys_storage_get_i8(ns, key, &i8);
        *out = i8;
        break;
    case TYPE_U16:
        err = sys_storage_get_u16(ns, key, &u16);
        *out = u16;
        break;
    case TYPE_U32:
        err = sys_storage_get_u32(ns, key, &u32);
        *out = u32;
        break;
    default: break;
    }
    return err;
}

static esp_err_t write_int(const char *ns, const char *key, value_type_t type, int64_t value)
{
    switch (type) {
    case TYPE_U8: return sys_storage_set_u8(ns, key, (uint8_t)value);
    case TYPE_I8: return sys_storage_set_i8(ns, key, (int8_t)value);
    case TYPE_U16: return sys_storage_set_u16(ns, key, (uint16_t)value);
    case TYPE_U32: return sys_storage_set_u32(ns, key, (uint32_t)value);
    default: return ESP_ERR_INVALID_ARG;
    }
}

// NVS lookups are typed, so a key is found by asking for each type of KEHOACH 6.2 in turn.
static int nvs_get(const char *ns, const char *key)
{
    char text[VALUE_BYTES];
    const esp_err_t err = sys_storage_get_str(ns, key, text, sizeof(text));
    if (err == ESP_OK) {
        if (is_secret(key)) {
            printf("%s/%s: str, %u chars\n", ns, key, (unsigned)strlen(text));
        } else {
            printf("%s/%s = \"%s\" (str)\n", ns, key, text);
        }
        return 0;
    }
    if (err == ESP_ERR_INVALID_SIZE) {
        printf("%s/%s: str longer than %u bytes\n", ns, key, (unsigned)sizeof(text) - 1);
        return 1;
    }
    for (value_type_t type = TYPE_U8; type < TYPE_COUNT; type++) {
        int64_t value = 0;
        if (read_int(ns, key, type, &value) == ESP_OK) {
            printf("%s/%s = %" PRId64 " (%s)\n", ns, key, value, kTypeNames[type]);
            return 0;
        }
    }
    printf("%s/%s: absent\n", ns, key);
    return 1;
}

static int nvs_set(const char *ns, const char *key, const char *value, const char *type_name)
{
    value_type_t type = TYPE_COUNT;
    for (value_type_t t = TYPE_STR; t < TYPE_COUNT; t++) {
        if (strcmp(type_name, kTypeNames[t]) == 0) { type = t; }
    }
    if (type == TYPE_COUNT) {
        printf("type is one of str u8 i8 u16 u32\n");
        return 1;
    }
    esp_err_t err = ESP_OK;
    if (type == TYPE_STR) {
        err = sys_storage_set_str(ns, key, value);
    } else {
        char *end = NULL;
        const long long parsed = strtoll(value, &end, 0);
        if (*value == '\0' || *end != '\0' || parsed < kTypeMin[type] || parsed > kTypeMax[type]) {
            printf("%s is not a %s\n", value, kTypeNames[type]);
            return 1;
        }
        err = write_int(ns, key, type, parsed);
    }
    if (is_secret(key)) {
        printf("%s/%s set to %u chars: %s\n", ns, key, (unsigned)strlen(value), esp_err_to_name(err));
    } else {
        printf("%s/%s = %s (%s): %s\n", ns, key, value, kTypeNames[type], esp_err_to_name(err));
    }
    return err == ESP_OK ? 0 : 1;
}

static int nvs_cmd(int argc, char **argv)
{
    if (arg_parse(argc, argv, (void **)&s_nvs_args) != 0) {
        arg_print_errors(stdout, s_nvs_args.end, argv[0]);
        return 1;
    }
    const char *action = s_nvs_args.action->sval[0];
    const char *ns = s_nvs_args.ns->sval[0];
    const char *key = s_nvs_args.key->sval[0];
    if (strcmp(action, "get") == 0) { return nvs_get(ns, key); }
    if (strcmp(action, "set") == 0 && s_nvs_args.value->count > 0) {
        const char *type = s_nvs_args.type->count > 0 ? s_nvs_args.type->sval[0] : kTypeNames[TYPE_STR];
        return nvs_set(ns, key, s_nvs_args.value->sval[0], type);
    }
    if (strcmp(action, "del") == 0) {
        const esp_err_t err = sys_storage_erase(ns, key);
        printf("%s/%s dropped: %s\n", ns, key, esp_err_to_name(err));
        return err == ESP_OK ? 0 : 1;
    }
    printf("usage: nvs get <ns> <key> | nvs set <ns> <key> <value> [-t type] | nvs del <ns> <key>\n");
    return 1;
}

#if CONFIG_NET_STREAM_ENABLE
static struct {
    struct arg_int *mode;
    struct arg_int *seconds;
    struct arg_end *end;
} s_stream_args;

static int stream_cmd(int argc, char **argv)
{
    if (arg_parse(argc, argv, (void **)&s_stream_args) != 0) {
        arg_print_errors(stdout, s_stream_args.end, argv[0]);
        return 1;
    }
    const int mode = s_stream_args.mode->ival[0];
    if (mode == 0) {
        svc_report_stream_stop();
        printf("stream off\n");
        return 0;
    }
    char host[STREAM_HOST_BYTES];
    uint16_t port = 0;
    if (sys_storage_get_str(STORAGE_NS_DEVICE, STORAGE_KEY_STREAM_HOST, host, sizeof(host)) != ESP_OK ||
        sys_storage_get_u16(STORAGE_NS_DEVICE, STORAGE_KEY_STREAM_PORT, &port) != ESP_OK) {
        printf("set device/stream_host and device/stream_port (-t u16) first\n");
        return 1;
    }
    const int seconds = s_stream_args.seconds->count > 0 ? s_stream_args.seconds->ival[0] : 0;
    if (mode < 0 || mode > UINT8_MAX || seconds < 0) {
        printf("mode is 0..255 and seconds is not negative\n");
        return 1;
    }
    const esp_err_t err = svc_report_stream_start((uint8_t)mode, host, port, (uint32_t)seconds);
    printf("stream mode %d to %s:%u: %s\n", mode, host, (unsigned)port, esp_err_to_name(err));
    return err == ESP_OK ? 0 : 1;
}

static esp_err_t register_stream(void)
{
    s_stream_args.mode =
        arg_int1(NULL, NULL, "<mode>",
                 "0 off, 1 clean, 2 ch0 ch1, 3 +ref, 4 +ref +clean, 5 +clean, 9 mic, 10 mic +clean");
    s_stream_args.seconds = arg_int0(NULL, NULL, "<seconds>", "how long; the maximum when left out");
    s_stream_args.end = arg_end(2);
    const esp_console_cmd_t stream = {
        .command = "stream",
        .help = "Open or close the audio stream to device/stream_host:stream_port (KEHOACH 7.4)",
        .func = stream_cmd,
        .argtable = &s_stream_args,
    };
    return esp_console_cmd_register(&stream);
}
#else
static esp_err_t register_stream(void)
{
    return ESP_OK;
}
#endif

static struct {
    struct arg_str *action;
    struct arg_str *id;
    struct arg_str *name;
    struct arg_lit *hex;
    struct arg_end *end;
} s_spk_args;

// The console task's copies of the roster, about 1.1 KB each: in PSRAM from app_console_start.
static app_speaker_state_t *s_spk_state;
static app_speaker_request_t *s_spk_request;

static void spk_list(const app_speaker_state_t *st)
{
    printf("roster v%" PRIu32 ", check %s, %u people\n", st->version, st->check ? "on" : "off",
           (unsigned)st->count);
    for (uint8_t i = 0; i < st->count; i++) {
        printf("  %s %s: %s\n", st->speakers[i].id, st->speakers[i].name,
               st->enrolled[i] ? "enrolled" : "no voiceprint");
    }
    if (st->enrolling[0] != '\0') {
        printf("  enrolling %s: %u commands so far\n", st->enrolling, (unsigned)st->enrol_count);
    }
}

static int listed_at(const app_speaker_state_t *st, const char *id)
{
    for (int i = 0; i < st->count; i++) {
        if (strcmp(st->speakers[i].id, id) == 0) { return i; }
    }
    return -1;
}

// The roster as it stands, its version one above, for a change made on top of it (KEHOACH 3.17).
static app_speaker_set_t *set_from(const app_speaker_state_t *st)
{
    memset(s_spk_request, 0, sizeof(*s_spk_request));
    s_spk_request->op = APP_SPEAKER_SET;
    app_speaker_set_t *set = &s_spk_request->set;
    set->version = st->version + 1;
    set->check = st->check;
    set->count = st->count;
    memcpy(set->speakers, st->speakers, sizeof(set->speakers));
    return set;
}

static bool spk_name(char *out)
{
    const char *typed = s_spk_args.name->count > 0 ? s_spk_args.name->sval[0] : "";
    const bool hex = s_spk_args.hex->count > 0;
    const bool fits =
        hex ? from_hex(typed, out, APP_SPEAKER_NAME_BYTES)
            : typed[0] != '\0' && strlcpy(out, typed, APP_SPEAKER_NAME_BYTES) < APP_SPEAKER_NAME_BYTES;
    if (!fits) {
        printf("the name is 1..%d characters%s\n", APP_SPEAKER_NAME_MAX_CHARS, hex ? ", in hex" : "");
    }
    return fits;
}

// Builds s_spk_request from the latest roster; returns false with the reason printed.
static bool spk_request(const char *action, const char *id)
{
    const int at = listed_at(s_spk_state, id);
    if (strcmp(action, "enrol") == 0) {
        memset(s_spk_request, 0, sizeof(*s_spk_request));
        s_spk_request->op = APP_SPEAKER_ENROL;
        strlcpy(s_spk_request->id, id, sizeof(s_spk_request->id));
        return true;
    }
    app_speaker_set_t *set = set_from(s_spk_state);
    if (strcmp(action, "on") == 0 || strcmp(action, "off") == 0) {
        set->check = strcmp(action, "on") == 0;
        return true;
    }
    if (strcmp(action, "add") == 0 && at < 0 && set->count < APP_SPEAKERS_MAX) {
        strlcpy(set->speakers[set->count].id, id, sizeof(set->speakers[set->count].id));
        return spk_name(set->speakers[set->count++].name);
    }
    if (strcmp(action, "name") == 0 && at >= 0) { return spk_name(set->speakers[at].name); }
    if (strcmp(action, "del") == 0 && at >= 0) {
        memmove(&set->speakers[at], &set->speakers[at + 1],
                (size_t)(set->count - at - 1) * sizeof(set->speakers[0]));
        set->count--;
        return true;
    }
    printf("spk add <id> <name> [-x] | name <id> <name> [-x] | del <id> | enrol <id> | on | off | list:\n"
           "%s is %s, the roster holds %u of %d\n",
           id, at >= 0 ? "on the roster" : "not on the roster", (unsigned)s_spk_state->count,
           APP_SPEAKERS_MAX);
    return false;
}

static int spk_cmd(int argc, char **argv)
{
    if (arg_parse(argc, argv, (void **)&s_spk_args) != 0) {
        arg_print_errors(stdout, s_spk_args.end, argv[0]);
        return 1;
    }
    const app_wiring_t *w = app_wiring();
    if (w == NULL || xQueuePeek(w->roster, s_spk_state, 0) != pdTRUE) {
        printf("no speaker check here: the image has no speaker\n");
        return 1;
    }
    const char *action = s_spk_args.action->sval[0];
    const char *id = s_spk_args.id->count > 0 ? s_spk_args.id->sval[0] : "";
    if (strcmp(action, "list") == 0) {
        spk_list(s_spk_state);
        return 0;
    }
    if (!spk_request(action, id)) { return 1; }
    // Zero timeout: a speaker run holds xac_task about 1.5 s, and the console says so rather than wait.
    const bool sent = xQueueSend(w->speaker_requests, s_spk_request, 0) == pdTRUE;
    printf("spk %s %s: %s\n", action, id,
           sent ? "sent to xac_task, spk list shows the outcome" : "busy, again later");
    return sent ? 0 : 1;
}

#if CONFIG_APP_SOUND_ENABLE
static struct {
    struct arg_str *action;
    struct arg_end *end;
} s_tone_args;

static int tone_cmd(int argc, char **argv)
{
    if (arg_parse(argc, argv, (void **)&s_tone_args) != 0) {
        arg_print_errors(stdout, s_tone_args.end, argv[0]);
        return 1;
    }
    if (strcmp(s_tone_args.action->sval[0], "erle") == 0) {
        dsp_afe_stats_t stats;
        svc_front_stats(&stats);
        printf("tone erle %.1f dB, %" PRIu32 " resets\n", (double)stats.aec_erle_db, stats.aec_resets);
        return 0;
    }
    static const struct {
        const char *name;
        app_tone_t tone;
    } kTones[] = {
        {"test", APP_TONE_TEST}, {"wake", APP_TONE_WAKE}, {"command", APP_TONE_COMMAND},
        {"done", APP_TONE_DONE}, {"fail", APP_TONE_FAIL},
    };
    const char *name = s_tone_args.action->sval[0];
    for (size_t i = 0; i < sizeof(kTones) / sizeof(kTones[0]); i++) {
        if (strcmp(name, kTones[i].name) != 0) { continue; }
        const app_speak_req_t request = {.tone = kTones[i].tone};
        const bool sent = xQueueSend(app_wiring()->speak, &request, 0) == pdTRUE;
        printf("tone %s: %s\n", name, sent ? "sent" : "busy");
        return sent ? 0 : 1;
    }
    printf("tone %s: no such tone\n", name);
    return 1;
}

static esp_err_t register_tone(void)
{
    s_tone_args.action = arg_str1(NULL, NULL, "test|erle|wake|command|done|fail",
                                  "play noise or a beep, or read what aec cancels");
    s_tone_args.end = arg_end(2);
    const esp_console_cmd_t tone = {
        .command = "tone",
        .help = "Measure aec: noise or one of the product's beeps out of the speaker, then the echo return "
                "loss enhancement",
        .func = tone_cmd,
        .argtable = &s_tone_args,
    };
    return esp_console_cmd_register(&tone);
}
#endif

#if CONFIG_APP_SENSORS_ENABLE
static struct {
    struct arg_int *address;
    struct arg_int *reg;
    struct arg_int *count;
    struct arg_end *end;
} s_i2c_args;

static void i2c_scan(void)
{
    for (uint8_t address = I2C_ADDRESS_FIRST; address <= I2C_ADDRESS_LAST; address++) {
        if (drv_i2c_present(address)) { printf("i2c found 0x%02X\n", address); }
    }
    printf("i2c scan done\n");
}

static int i2c_cmd(int argc, char **argv)
{
    if (arg_parse(argc, argv, (void **)&s_i2c_args) != 0) {
        arg_print_errors(stdout, s_i2c_args.end, argv[0]);
        return 1;
    }
    const int address = s_i2c_args.address->ival[0];
    if (address == 0) {
        i2c_scan();
        return 0;
    }
    const int reg = s_i2c_args.reg->count > 0 ? s_i2c_args.reg->ival[0] : -1;
    const int count = s_i2c_args.count->count > 0 ? s_i2c_args.count->ival[0] : 1;
    if (address > I2C_ADDRESS_LAST || reg > UINT8_MAX || count < 1 || count > I2C_DUMP_BYTES_MAX) {
        printf("i2c: address 1..0x77, register up to 0xFF or -1 for none, 1..%d bytes\n", I2C_DUMP_BYTES_MAX);
        return 1;
    }
    const uint8_t command = (uint8_t)reg;
    uint8_t data[I2C_DUMP_BYTES_MAX];
    const esp_err_t err = drv_i2c_read((uint8_t)address, &command, reg < 0 ? 0 : 1, data, (size_t)count);
    if (err != ESP_OK) {
        printf("i2c 0x%02X: %s\n", address, esp_err_to_name(err));
        return 1;
    }
    printf("i2c 0x%02X reg %d:", address, reg);
    for (int i = 0; i < count; i++) {
        printf(" %02X", data[i]);
    }
    printf("\n");
    return 0;
}

// Parsed by hand like sd: an argtable takes internal RAM for good, and 2 KB of it is detect's loan
// (KEHOACH 3.18).
static int imu_cmd(int argc, char **argv)
{
    char *end = NULL;
    const unsigned long seconds =
        argc == 3 && strcmp(argv[1], "pause") == 0 && argv[2][0] != '-' ? strtoul(argv[2], &end, 10) : 0;
    if (end == NULL || end == argv[2] || *end != '\0' || seconds > UINT32_MAX) {
        printf("imu: pause <seconds>, 0 drains again\n");
        return 1;
    }
    svc_sensors_imu_pause((uint32_t)seconds);
    printf("imu pause %lu s\n", seconds);
    return 0;
}

static esp_err_t register_imu(void)
{
    const esp_console_cmd_t imu = {
        .command = "imu",
        .help = "Stop draining the IMU for a while, as if it died: the GPS-only place (KEHOACH 3.20)",
        .hint = "pause <seconds>",
        .func = imu_cmd,
    };
    return esp_console_cmd_register(&imu);
}

static esp_err_t register_i2c(void)
{
    s_i2c_args.address = arg_int1(NULL, NULL, "<address>", "7-bit address, 0 scans the bus");
    s_i2c_args.reg = arg_int0(NULL, NULL, "<register>", "written ahead of the read, -1 sends none");
    s_i2c_args.count = arg_int0(NULL, NULL, "<bytes>", "how many to read");
    s_i2c_args.end = arg_end(3);
    const esp_console_cmd_t i2c = {
        .command = "i2c",
        .help = "Scan the I2C bus or read a device's registers (KEHOACH 3.19)",
        .func = i2c_cmd,
        .argtable = &s_i2c_args,
    };
    return esp_console_cmd_register(&i2c);
}
#endif

#if CONFIG_APP_CAMERA_ENABLE
static struct {
    struct arg_str *action;
    struct arg_str *reg;
    struct arg_str *value;
    struct arg_end *end;
} s_cam_args;

static int cam_shot(const char *mode_name, int seconds)
{
    static const char *const kModes[] = {
        [APP_VISION_PHOTO] = "PHOTO",
        [APP_VISION_PREVIEW] = NULL,
        [APP_VISION_JOURNAL] = "JOURNAL",
        [APP_VISION_SAMPLE] = "SAMPLE",
    };
    for (size_t mode = 0; mode < sizeof(kModes) / sizeof(kModes[0]); ++mode) {
        if (kModes[mode] == NULL || strcmp(kModes[mode], mode_name) != 0) { continue; }
        const bool sample = mode == APP_VISION_SAMPLE;
        if (sample && (seconds < 1 || seconds > UINT8_MAX)) { break; }
        // A sample with an id no take has: the api keeps nothing and still acks it (KEHOACH 10.7).
        app_vision_req_t request = {.mode = (app_vision_mode_t)mode,
                                    .seconds = sample ? (uint8_t)seconds : 0};
        if (sample) { strlcpy(request.sample_id, "console", sizeof(request.sample_id)); }
        const bool queued = xQueueSend(app_wiring()->vision, &request, 0) == pdTRUE;
        printf("cam shot %s: %s\n", mode_name, queued ? "queued" : "busy");
        return queued ? 0 : 1;
    }
    printf("cam shot PHOTO|JOURNAL|SAMPLE <seconds>\n");
    return 1;
}

static int cam_cmd(int argc, char **argv)
{
    if (arg_parse(argc, argv, (void **)&s_cam_args) != 0) {
        arg_print_errors(stdout, s_cam_args.end, argv[0]);
        return 1;
    }
    if (strcmp(s_cam_args.action->sval[0], "shot") == 0) {
        const int seconds = s_cam_args.value->count > 0 ? atoi(s_cam_args.value->sval[0]) : 0;
        return cam_shot(s_cam_args.reg->sval[0], seconds);
    }
    const uint16_t reg = (uint16_t)strtoul(s_cam_args.reg->sval[0], NULL, HEX_BASE);
    if (s_cam_args.value->count > 0) {
        const uint8_t value = (uint8_t)strtoul(s_cam_args.value->sval[0], NULL, HEX_BASE);
        const esp_err_t wrote = drv_camera_reg_set(reg, value);
        printf("cam %04X <- %02X: %s\n", (unsigned)reg, (unsigned)value, esp_err_to_name(wrote));
        return wrote == ESP_OK ? 0 : 1;
    }
    uint8_t value = 0;
    const esp_err_t read = drv_camera_reg_get(reg, &value);
    printf("cam %04X = %02X: %s\n", (unsigned)reg, (unsigned)value, esp_err_to_name(read));
    return read == ESP_OK ? 0 : 1;
}

static esp_err_t register_cam(void)
{
    s_cam_args.action = arg_str1(NULL, NULL, "reg|shot", "a sensor register, or one capture as by voice");
    s_cam_args.reg = arg_str1(NULL, NULL, "<reg|mode>", "register in hex, or PHOTO, JOURNAL, SAMPLE");
    s_cam_args.value =
        arg_str0(NULL, NULL, "<value>", "byte to write in hex, leave out to read; a SAMPLE's seconds");
    s_cam_args.end = arg_end(3);
    const esp_console_cmd_t cam = {
        .command = "cam",
        .help = "Read or write one OV5640 register between pictures, a restart forgets it; or take a capture",
        .func = cam_cmd,
        .argtable = &s_cam_args,
    };
    return esp_console_cmd_register(&cam);
}
#endif

#if CONFIG_APP_CAMERA_ENABLE
#define SD_CHUNK_BYTES 256
#define SD_CAT_MAX_BYTES (64 * 1024) // a .JSN is a few KB; a picture would flood the serial line
#define BYTES_PER_MIB (1024ull * 1024ull)
#define US_PER_MS 1000

static void sd_entry(void *ctx, const char *name, size_t bytes, bool is_dir, time_t modified_s)
{
    (void)ctx;
    char when[sizeof("2026-12-03 15:40:04")] = "-";
    struct tm local = {0};
    if (modified_s > 0 && localtime_r(&modified_s, &local) != NULL) {
        strftime(when, sizeof(when), "%Y-%m-%d %H:%M:%S", &local);
    }
    if (is_dir) {
        printf("  %s/ %s\n", name, when);
    } else {
        printf("  %s %u B %s\n", name, (unsigned)bytes, when);
    }
}

static int sd_cat(const char *path)
{
    uint8_t chunk[SD_CHUNK_BYTES];
    size_t offset = 0;
    size_t got = 0;
    esp_err_t err = ESP_OK;
    do {
        err = drv_sd_read(path, offset, chunk, sizeof(chunk), &got);
        if (err == ESP_OK) {
            fwrite(chunk, 1, got, stdout);
            offset += got;
        }
    } while (err == ESP_OK && got == sizeof(chunk) && offset < SD_CAT_MAX_BYTES);
    printf("\nsd cat %s: %u bytes, %s\n", path, (unsigned)offset, esp_err_to_name(err));
    return err == ESP_OK ? 0 : 1;
}

static int sd_df(void)
{
    uint64_t total_bytes = 0, free_bytes = 0;
    const int64_t started_us = esp_timer_get_time();
    const esp_err_t err = drv_sd_space(&total_bytes, &free_bytes);
    const int64_t took_us = esp_timer_get_time() - started_us;
    printf("sd df: %llu MiB total, %llu MiB free, %u write failures, %lld ms: %s\n",
           (unsigned long long)(total_bytes / BYTES_PER_MIB),
           (unsigned long long)(free_bytes / BYTES_PER_MIB), (unsigned)drv_sd_write_failures(),
           (long long)(took_us / US_PER_MS), esp_err_to_name(err));
    return err == ESP_OK ? 0 : 1;
}

// Parsed by hand: an argtable takes internal RAM for good, and 2 KB of it is detect's loan (KEHOACH 3.18).
static int sd_cmd(int argc, char **argv)
{
    const char *action = argc > 1 ? argv[1] : "";
    const char *path = argc > 2 ? argv[2] : "";
    if (strcmp(action, "ls") == 0) {
        const esp_err_t err = drv_sd_list(path, sd_entry, NULL);
        printf("sd ls %s: %s\n", path, esp_err_to_name(err));
        return err == ESP_OK ? 0 : 1;
    }
    if (strcmp(action, "cat") == 0 && path[0] != '\0') { return sd_cat(path); }
    if (strcmp(action, "df") == 0) { return sd_df(); }
    printf("sd: ls [<folder>] | cat <file> | df\n");
    return 1;
}

static esp_err_t register_sd(void)
{
    const esp_console_cmd_t sd = {
        .command = "sd",
        .help = "Read the SD card without taking it out: a folder's entries, a text file such as a .JSN, its "
                "space",
        .hint = "ls [<folder>] | cat <file> | df",
        .func = sd_cmd,
    };
    return esp_console_cmd_register(&sd);
}
#endif

#define TOP_DEFAULT_S 5
#define TOP_MAX_S 60
#define TOP_SPARE_TASKS 8 // tasks that may start while top waits
#define TOP_MS_PER_S 1000
#define TOP_US_PER_MS 1000
#define TOP_PCT 100.0

static const TaskStatus_t *task_in(const TaskStatus_t *tasks, UBaseType_t n, TaskHandle_t handle)
{
    for (UBaseType_t i = 0; i < n; i++) {
        if (tasks[i].xHandle == handle) { return &tasks[i]; }
    }
    return NULL;
}

static const char *core_name(TaskHandle_t task)
{
    const BaseType_t core = xTaskGetCoreID(task);
    return core == tskNO_AFFINITY ? "-" : (core == 0 ? "0" : "1");
}

typedef struct {
    TaskStatus_t *tasks; // room at the start, then room at the end
    UBaseType_t room, n_before;
    configRUN_TIME_COUNTER_TYPE began;
} shares_t;

static bool shares_begin(shares_t *s)
{
    s->room = uxTaskGetNumberOfTasks() + TOP_SPARE_TASKS;
    s->tasks = heap_caps_calloc(2 * s->room, sizeof(TaskStatus_t), MALLOC_CAP_SPIRAM);
    if (s->tasks == NULL) {
        printf("no PSRAM for %u task records\n", (unsigned)(2 * s->room));
        return false;
    }
    s->n_before = uxTaskGetSystemState(s->tasks, s->room, &s->began);
    return true;
}

// Each task's share of its core since shares_begin, then the records go back.
static void shares_end(shares_t *s, const char *what)
{
    TaskStatus_t *after = s->tasks + s->room;
    configRUN_TIME_COUNTER_TYPE ended = 0;
    const UBaseType_t n_after = uxTaskGetSystemState(after, s->room, &ended);
    const uint32_t span = (uint32_t)(ended - s->began);
    printf("%s: %u ms\n%-16s core prio %%core\n", what, (unsigned)(span / TOP_US_PER_MS), "task");
    for (UBaseType_t i = 0; i < n_after; i++) {
        const TaskStatus_t *was = task_in(s->tasks, s->n_before, after[i].xHandle);
        const uint32_t ran =
            (uint32_t)(after[i].ulRunTimeCounter - (was != NULL ? was->ulRunTimeCounter : 0));
        printf("%-16s %4s %4u %5.1f\n", after[i].pcTaskName, core_name(after[i].xHandle),
               (unsigned)after[i].uxCurrentPriority, span > 0 ? TOP_PCT * ran / span : 0.0);
    }
    heap_caps_free(s->tasks);
    s->tasks = NULL;
}

#if CONFIG_APP_CAMERA_ENABLE
#define FEED_BUFFER_BYTES 8192 // sb_feed, internal RAM, ~256 ms (KEHOACH 5.3)
#define FEED_CHUNK_BYTES 2048
#define FEED_MAX_BYTES (3 * 16000 * 2) // the clip's head, read from the card ahead of the feed
#define FEED_SEND_WAIT_MS 1000
#define FEED_LET_GO_MS 64 // three frames: thu_task reads the handle once a frame
#define FEED_WAV_HEADER_BYTES 44
#define FEED_RATE_HZ 16000
#define FEED_BITS 16
#define FEED_PCM_FORMAT 1
#define FEED_PRIORITY 11 // over nhan_task: at 2 it starves (KEHOACH 5.6)

static uint32_t le_bytes(const uint8_t *p, size_t bytes)
{
    uint32_t value = 0;
    for (size_t i = bytes; i > 0; --i) {
        value = (value << 8) | p[i - 1];
    }
    return value;
}

// The canonical 44-byte header svc_note writes: RIFF, a 16-byte PCM fmt chunk, then data.
static bool feed_header_fits(const uint8_t *h, uint32_t *data_bytes)
{
    *data_bytes = le_bytes(h + 40, 4);
    return memcmp(h, "RIFF", 4) == 0 && memcmp(h + 8, "WAVEfmt ", 8) == 0 &&
           le_bytes(h + 20, 2) == FEED_PCM_FORMAT && le_bytes(h + 22, 2) == 1 &&
           le_bytes(h + 24, 4) == FEED_RATE_HZ && le_bytes(h + 34, 2) == FEED_BITS &&
           memcmp(h + 36, "data", 4) == 0;
}

static esp_err_t feed_clip(const uint8_t *clip, uint32_t bytes, StreamBufferHandle_t sb)
{
    bool handed = false;
    esp_err_t err = ESP_OK;
    for (uint32_t done = 0; err == ESP_OK && done < bytes;) {
        const size_t want = bytes - done < FEED_CHUNK_BYTES ? bytes - done : FEED_CHUNK_BYTES;
        if (xStreamBufferSend(sb, clip + done, want, pdMS_TO_TICKS(FEED_SEND_WAIT_MS)) != want) {
            err = ESP_ERR_TIMEOUT;
        }
        done += (uint32_t)want;
        // Handed out once full, so the clip starts without a gap.
        if (!handed && (xStreamBufferSpacesAvailable(sb) < FEED_CHUNK_BYTES || done >= bytes)) {
            app_tasks_feed_from(sb);
            handed = true;
        }
    }
    while (handed && err == ESP_OK && xStreamBufferBytesAvailable(sb) > 0) {
        vTaskDelay(pdMS_TO_TICKS(FEED_LET_GO_MS));
    }
    return err;
}

static int feed_cmd(int argc, char **argv)
{
    if (argc != 2) {
        printf("feed <file>: the first 3 s of a 16 kHz mono 16-bit WAV on the card into the microphones, "
               "nothing to the speaker\n");
        return 1;
    }
    uint8_t header[FEED_WAV_HEADER_BYTES];
    size_t got = 0;
    uint32_t data_bytes = 0;
    esp_err_t err = drv_sd_read(argv[1], 0, header, sizeof(header), &got);
    if (err == ESP_OK && (got != sizeof(header) || !feed_header_fits(header, &data_bytes))) {
        err = ESP_ERR_INVALID_RESPONSE;
    }
    const uint32_t bytes = data_bytes < FEED_MAX_BYTES ? data_bytes : FEED_MAX_BYTES;
    uint8_t *storage = heap_caps_malloc(FEED_BUFFER_BYTES + 1, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    StaticStreamBuffer_t *control = heap_caps_malloc(sizeof(StaticStreamBuffer_t), MALLOC_CAP_INTERNAL);
    uint8_t *clip = heap_caps_malloc(bytes > 0 ? bytes : 1, MALLOC_CAP_SPIRAM);
    StreamBufferHandle_t sb = NULL;
    if (err == ESP_OK && (storage == NULL || control == NULL || clip == NULL)) { err = ESP_ERR_NO_MEM; }
    if (err == ESP_OK) { err = drv_sd_read(argv[1], FEED_WAV_HEADER_BYTES, clip, bytes, &got); }
    if (err == ESP_OK && got != bytes) { err = ESP_ERR_INVALID_SIZE; }
    if (err == ESP_OK) { sb = xStreamBufferCreateStatic(FEED_BUFFER_BYTES, 1, storage, control); }
    const int64_t began_us = esp_timer_get_time();
    const UBaseType_t priority = uxTaskPriorityGet(NULL);
    vTaskPrioritySet(NULL, FEED_PRIORITY);
    shares_t shares;
    const bool sharing = shares_begin(&shares);
    if (sb != NULL) { err = feed_clip(clip, bytes, sb); }
    if (sharing) { shares_end(&shares, "feed"); }
    vTaskPrioritySet(NULL, priority);
    app_tasks_feed_from(NULL);
    vTaskDelay(pdMS_TO_TICKS(FEED_LET_GO_MS));
    if (sb != NULL) { vStreamBufferDelete(sb); }
    printf("feed %s: %u ms of audio in %lld ms, %u hops short: %s\n", argv[1],
           (unsigned)(bytes / (FEED_RATE_HZ / 1000 * sizeof(int16_t))),
           (long long)((esp_timer_get_time() - began_us) / 1000), (unsigned)app_tasks_feed_short(),
           esp_err_to_name(err));
    heap_caps_free(storage);
    heap_caps_free(control);
    heap_caps_free(clip);
    return err == ESP_OK ? 0 : 1;
}

static esp_err_t register_feed(void)
{
    const esp_console_cmd_t feed = {
        .command = "feed",
        .help = "Play a WAV on the card into the microphones in place of them, to measure without a speaker "
                "(KEHOACH 5.6)",
        .hint = "<file>, as IMG/B540/000009.WAV",
        .func = feed_cmd,
    };
    return esp_console_cmd_register(&feed);
}
#endif

#if CONFIG_APP_CAMERA_ENABLE && CONFIG_APP_SOUND_ENABLE
static int play_cmd(int argc, char **argv)
{
    if (argc != 2) {
        printf("play <file>: a 16 kHz mono 16-bit WAV on the card\n");
        return 1;
    }
    const char *path = argv[1];
    app_speak_req_t request = {.tone = APP_TONE_NONE};
    if (strlcpy(request.clip, path, sizeof(request.clip)) >= sizeof(request.clip)) {
        printf("play %s: the path is over %u characters\n", path, (unsigned)(sizeof(request.clip) - 1));
        return 1;
    }
    const bool sent = xQueueSend(app_wiring()->speak, &request, 0) == pdTRUE;
    printf("play %s: %s\n", path, sent ? "sent" : "busy");
    return sent ? 0 : 1;
}

static esp_err_t register_play(void)
{
    const esp_console_cmd_t play = {
        .command = "play",
        .help = "Play a WAV from the card through the speaker, to measure aec on speech (E10-T9)",
        .hint = "<file>, as IMG/B164/000009.WAV",
        .func = play_cmd,
    };
    return esp_console_cmd_register(&play);
}
#endif

static int top_cmd(int argc, char **argv)
{
    const int seconds = argc == 2 ? atoi(argv[1]) : TOP_DEFAULT_S;
    if (argc > 2 || seconds < 1 || seconds > TOP_MAX_S) {
        printf("top [seconds]: each task's share of a core over 1..%d s, %d when left out\n", TOP_MAX_S,
               TOP_DEFAULT_S);
        return 1;
    }
    shares_t shares;
    if (!shares_begin(&shares)) { return 1; }
    vTaskDelay(pdMS_TO_TICKS((uint32_t)seconds * TOP_MS_PER_S));
    shares_end(&shares, "top");
    return 0;
}

#define FRONT_CHECK_MAX_HOPS 60000 // 16 minutes of hops

static int front_cmd(int argc, char **argv)
{
    const long hops = argc == 3 && strcmp(argv[1], "check") == 0 ? strtol(argv[2], NULL, 10) : 0;
    if (hops < 1 || hops > FRONT_CHECK_MAX_HOPS) {
        printf("front check <hops>: compare cao_task's pitch front with one on nhan_task, 1..%d hops\n",
               FRONT_CHECK_MAX_HOPS);
        return 1;
    }
    const esp_err_t err = svc_listen_front_check((uint32_t)hops);
    printf("front check %ld: %s; svc_listen logs the result\n", hops, esp_err_to_name(err));
    return err == ESP_OK ? 0 : 1;
}

// Board C's serial lines reach no reset pin, so this is the PC's only way to restart it (KEHOACH 2.1).
static int restart_cmd(int argc, char **argv)
{
    esp_restart();
    return 0;
}

static esp_err_t register_commands(void)
{
    const esp_console_cmd_t restart = {
        .command = "restart",
        .help = "Restart the chip",
        .func = restart_cmd,
    };
    ESP_RETURN_ON_ERROR(esp_console_cmd_register(&restart), TAG, "restart");
    const esp_console_cmd_t top = {
        .command = "top",
        .help = "Each task's share of its core over some seconds, from FreeRTOS run time (KEHOACH 5.6)",
        .hint = "[seconds]",
        .func = top_cmd,
    };
    ESP_RETURN_ON_ERROR(esp_console_cmd_register(&top), TAG, "top");
    const esp_console_cmd_t front = {
        .command = "front",
        .help = "Check the pitch front on core 1 against one on nhan_task, bit for bit (ADR-0058)",
        .hint = "check <hops>",
        .func = front_cmd,
    };
    ESP_RETURN_ON_ERROR(esp_console_cmd_register(&front), TAG, "front");

    s_wifi_args.action = arg_str1(NULL, NULL, "set", "the only action");
    s_wifi_args.ssid = arg_str1(NULL, NULL, "<ssid>", "network name");
    s_wifi_args.pass = arg_str0(NULL, NULL, "<pass>", "password; leave out for an open network");
    s_wifi_args.hex =
        arg_lit0("x", "hex", "<ssid> is its bytes in hex, for a name with letters the console drops");
    s_wifi_args.end = arg_end(4);
    const esp_console_cmd_t wifi = {
        .command = "wifi",
        .help = "Store the network in NVS wifi/ssid and wifi/pass",
        .func = wifi_cmd,
        .argtable = &s_wifi_args,
    };
    ESP_RETURN_ON_ERROR(esp_console_cmd_register(&wifi), TAG, "wifi");

    s_nvs_args.action = arg_str1(NULL, NULL, "get|set|del", "what to do");
    s_nvs_args.ns = arg_str1(NULL, NULL, "<ns>", "namespace of KEHOACH 6.2");
    s_nvs_args.key = arg_str1(NULL, NULL, "<key>", "key inside it");
    s_nvs_args.value = arg_str0(NULL, NULL, "<value>", "value to store, for set");
    s_nvs_args.type = arg_str0("t", "type", "<str|u8|i8|u16|u32>", "type to store, str when left out");
    s_nvs_args.end = arg_end(5);
    const esp_console_cmd_t nvs = {
        .command = "nvs",
        .help = "Read, write or drop one NVS key; get finds the stored type by itself",
        .func = nvs_cmd,
        .argtable = &s_nvs_args,
    };
    ESP_RETURN_ON_ERROR(esp_console_cmd_register(&nvs), TAG, "nvs");

    s_spk_args.action =
        arg_str1(NULL, NULL, "<list|add|name|del|enrol|on|off>", "what to do with the roster");
    s_spk_args.id = arg_str0(NULL, NULL, "<id>", "spk_NNN, for add, name, del and enrol");
    s_spk_args.name = arg_str0(NULL, NULL, "<name>", "1..31 characters, for add and name");
    s_spk_args.hex = arg_lit0("x", "hex", "<name> is its UTF-8 bytes in hex, for letters the console drops");
    s_spk_args.end = arg_end(4);
    const esp_console_cmd_t spk = {
        .command = "spk",
        .help = "The chip path's speakers: the roster, its check, an enrolment (KEHOACH 3.17)",
        .func = spk_cmd,
        .argtable = &s_spk_args,
    };
    ESP_RETURN_ON_ERROR(esp_console_cmd_register(&spk), TAG, "spk");
#if CONFIG_APP_CAMERA_ENABLE
    ESP_RETURN_ON_ERROR(register_cam(), TAG, "cam");
    ESP_RETURN_ON_ERROR(register_sd(), TAG, "sd");
    ESP_RETURN_ON_ERROR(register_feed(), TAG, "feed");
#endif
#if CONFIG_APP_CAMERA_ENABLE && CONFIG_APP_SOUND_ENABLE
    ESP_RETURN_ON_ERROR(register_play(), TAG, "play");
#endif
#if CONFIG_APP_SOUND_ENABLE
    ESP_RETURN_ON_ERROR(register_tone(), TAG, "tone");
#endif
#if CONFIG_APP_SENSORS_ENABLE
    ESP_RETURN_ON_ERROR(register_i2c(), TAG, "i2c");
    ESP_RETURN_ON_ERROR(register_imu(), TAG, "imu");
#endif
    return register_stream();
}

esp_err_t app_console_start(void)
{
    s_spk_state = heap_caps_calloc(1, sizeof(*s_spk_state), MALLOC_CAP_SPIRAM);
    s_spk_request = heap_caps_calloc(1, sizeof(*s_spk_request), MALLOC_CAP_SPIRAM);
    if (s_spk_state == NULL || s_spk_request == NULL) { return ESP_ERR_NO_MEM; }
    esp_console_repl_config_t config = ESP_CONSOLE_REPL_CONFIG_DEFAULT();
    config.prompt = PROMPT;
    config.max_cmdline_length = CMDLINE_BYTES;
    config.task_stack_size = REPL_STACK_BYTES;
    config.task_priority = REPL_PRIORITY;
    config.task_core_id = REPL_CORE;
    // History stays in RAM: saved to flash, a typed password would outlive the session.
    config.history_save_path = NULL;
    const esp_console_dev_uart_config_t uart = ESP_CONSOLE_DEV_UART_CONFIG_DEFAULT();
    esp_console_repl_t *repl = NULL;
    ESP_RETURN_ON_ERROR(esp_console_new_repl_uart(&uart, &config, &repl), TAG, "repl");
    ESP_RETURN_ON_ERROR(esp_console_register_help_command(), TAG, "help");
    ESP_RETURN_ON_ERROR(register_commands(), TAG, "commands");
    ESP_RETURN_ON_ERROR(esp_console_start_repl(repl), TAG, "start");
    ESP_LOGW(TAG, "console on UART0 writes every NVS key: a dev build, never ship it");
    return ESP_OK;
}
