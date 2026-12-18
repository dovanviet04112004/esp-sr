#include "net_mqtt.h"

#include <inttypes.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "app_err.h"
#include "app_events.h"
#include "cJSON.h"
#include "esp_heap_caps.h"
#include "esp_netif.h"
#include "esp_log.h"
#include "esp_rom_crc.h"
#include "freertos/task.h"
#include "gen_journal.h"
#include "gen_topics.h"
#include "gen_vision.h"
#include "mqtt_client.h"
#include "sdkconfig.h"
#include "sys_storage.h"

#define JSON_ARENAS 3                                // gui, esp-mqtt and nhin build at once; httpd lends
#define STATUS_BYTES (GEN_STATUS_TEXT_MAX_BYTES + 8) // cJSON wants 5 B past the text
#define STA_NETIF_KEY "WIFI_STA_DEF"
#define JSON_ALIGN 8     // cJSON nodes hold doubles
#define PRINT_BYTES 4096 // detections: GEN_VISION_BOXES_MAX boxes
#define URI_BYTES 128
#define USER_BYTES 65
#define PASS_BYTES sizeof(((board_ticket_t *)NULL)->token) // a ticket is the longest password
#define REFUSALS_BEFORE_BATCH 3
#define TLS_SCHEME "mqtts://"
#define COMMANDS_SLOTS 2 // the set its receiver reads, and one filling or waiting
#define IMAGE_OUTBOX_MAX_BYTES (128 * 1024)
#define IMAGE_DRAIN_POLL_MS 10
#define IMAGE_DRAIN_TIMEOUT_MS 10000
#define CHUNK_BYTES (GEN_VISION_CHUNK_HEADER_BYTES + GEN_VISION_CHUNK_PAYLOAD_BYTES)

_Static_assert(sizeof(((speaker_set_t *)0)->speakers) / sizeof(((speaker_set_t *)0)->speakers[0]) ==
                       APP_SPEAKERS_MAX &&
                   sizeof(((speaker_set_speakers_item_t *)0)->id) == APP_SPEAKER_ID_BYTES &&
                   sizeof(((speaker_set_speakers_item_t *)0)->name) == APP_SPEAKER_NAME_BYTES,
               "app_speaker_set_t holds what speaker_set.schema.json allows");

typedef struct {
    char *text;
    size_t cap, bytes;
    bool fits;
} rx_text_t;

typedef struct {
    TaskHandle_t owner;
    uint8_t *base;
    size_t cap;
    size_t used;
} json_arena_t;

typedef struct {
    gen_topic_id_t id;
    bool cut; // the text outgrew the writer's buffer
} whole_t;

static const char *TAG = "net_mqtt";

static json_arena_t s_arena[JSON_ARENAS];
static json_arena_t s_lent; // a task's own area, kept until reboot
static portMUX_TYPE s_arena_lock = portMUX_INITIALIZER_UNLOCKED;
static size_t s_arena_peak;
static bool s_arena_ready;

static esp_mqtt_client_handle_t s_client;
static EventGroupHandle_t s_system;
static volatile bool s_connected;
static char s_device_id[GEN_TOPIC_DEVICE_ID_MAX + 1];
static char s_fw[sizeof(((status_t *)NULL)->fw)];
static status_t s_report;
static portMUX_TYPE s_report_lock = portMUX_INITIALIZER_UNLOCKED;
static char s_report_text[STATUS_BYTES]; // net_mqtt_report's caller only
static hardware_t *s_hardware;           // PSRAM copy of the config's, esp-mqtt task reads it
static char *s_hardware_text;            // PSRAM, esp-mqtt task only
static char s_status_topic[GEN_TOPIC_MAX_LEN + 1];
static char s_will[STATUS_BYTES];
static net_mqtt_stats_t s_stats;

static QueueHandle_t s_cmdset, s_cmd, s_spkset, s_ack, s_ota, s_plan, s_result, s_claim, s_recorder, s_ticket;
static QueueHandle_t s_activities, s_clip, s_enrol;
// Whole: esp_mqtt_set_config puts every number left at 0 back to its default.
static esp_mqtt_client_config_t s_mqtt;
static char s_uri[URI_BYTES];
static char s_user[USER_BYTES];
static char *s_password;    // PSRAM, the stored password; s_password_lock
static bool s_password_new; // net_task switched it; s_password_lock
static portMUX_TYPE s_password_lock = portMUX_INITIALIZER_UNLOCKED;
static uint8_t s_refusals;                 // esp-mqtt task only: connects refused in a row
static bool s_on_batch;                    // esp-mqtt task only: this connect uses the batch token
static board_ticket_t *s_ticket_in;        // PSRAM, esp-mqtt task only
static net_mqtt_commands_t *s_commands;    // COMMANDS_SLOTS in PSRAM
static net_mqtt_commands_t *s_filling;     // esp-mqtt task only: the slot a payload goes into
static net_mqtt_commands_t *s_sent;        // esp-mqtt task only: the slot queued last
static gen_topic_id_t s_rx;                // esp-mqtt task only: topic of the data events in flight
static rx_text_t s_rx_text;                // esp-mqtt task only: where their pieces go
static char *s_cmd_text, *s_speakers_text; // PSRAM, esp-mqtt task only
static char *s_plan_text;                  // PSRAM, esp-mqtt task only: every payload over 2 KB
static sample_plan_t *s_plan_in;           // PSRAM, esp-mqtt task only
static uint8_t *s_chunk;                   // PSRAM, nhin_task only: header, then data
static device_cmd_t *s_cmd_in;             // PSRAM, esp-mqtt task only
static char *s_wifi_text;                  // PSRAM, net_task only
static speaker_set_t *s_set_in;            // PSRAM, esp-mqtt task only
static net_mqtt_speakers_t *s_speakers_in; // PSRAM, esp-mqtt task only

// A task owns an arena from its first allocation until json_end, so two tasks never share one.
static json_arena_t *arena_of_caller(bool claim)
{
    const TaskHandle_t self = xTaskGetCurrentTaskHandle();
    json_arena_t *found = NULL;
    taskENTER_CRITICAL(&s_arena_lock);
    if (s_lent.owner == self) { found = &s_lent; }
    for (size_t i = 0; i < JSON_ARENAS && found == NULL; i++) {
        if (s_arena[i].owner == self) { found = &s_arena[i]; }
    }
    for (size_t i = 0; i < JSON_ARENAS && found == NULL && claim; i++) {
        if (s_arena[i].owner == NULL) {
            s_arena[i].owner = self;
            found = &s_arena[i];
        }
    }
    taskEXIT_CRITICAL(&s_arena_lock);
    return found;
}

static void *json_malloc(size_t bytes)
{
    json_arena_t *arena = arena_of_caller(true);
    const size_t need = (bytes + JSON_ALIGN - 1) & ~(size_t)(JSON_ALIGN - 1);
    if (arena == NULL || arena->used + need > arena->cap) {
        s_stats.json_alloc_failures++;
        return NULL;
    }
    void *block = arena->base + arena->used;
    arena->used += need;
    if (arena->used > s_arena_peak) { s_arena_peak = arena->used; }
    return block;
}

static void json_free(void *block)
{
    (void)block;
}

static void json_end(void)
{
    json_arena_t *arena = arena_of_caller(false);
    if (arena == NULL) { return; }
    taskENTER_CRITICAL(&s_arena_lock);
    arena->used = 0;
    if (arena != &s_lent) { arena->owner = NULL; }
    taskEXIT_CRITICAL(&s_arena_lock);
}

esp_err_t net_mqtt_json_lend(void *area, size_t bytes)
{
    if (area == NULL || bytes == 0) { return ESP_ERR_INVALID_ARG; }
    const TaskHandle_t self = xTaskGetCurrentTaskHandle();
    esp_err_t err = ESP_OK;
    taskENTER_CRITICAL(&s_arena_lock);
    if (s_lent.owner == NULL) {
        s_lent = (json_arena_t){.owner = self, .base = area, .cap = bytes};
    } else if (s_lent.owner != self) {
        err = ESP_ERR_INVALID_STATE;
    }
    taskEXIT_CRITICAL(&s_arena_lock);
    return err;
}

esp_err_t net_mqtt_init(void)
{
    if (s_arena_ready) { return ESP_ERR_INVALID_STATE; }
    uint8_t *region =
        heap_caps_malloc((size_t)JSON_ARENAS * CONFIG_NET_MQTT_JSON_ARENA_BYTES, MALLOC_CAP_SPIRAM);
    s_commands = heap_caps_calloc(COMMANDS_SLOTS, sizeof(net_mqtt_commands_t), MALLOC_CAP_SPIRAM);
    s_cmd_text = heap_caps_malloc(NET_MQTT_CMD_TEXT_BYTES, MALLOC_CAP_SPIRAM);
    s_speakers_text = heap_caps_malloc(NET_MQTT_SPEAKERS_TEXT_BYTES, MALLOC_CAP_SPIRAM);
    s_cmd_in = heap_caps_malloc(sizeof(*s_cmd_in), MALLOC_CAP_SPIRAM);
    s_set_in = heap_caps_malloc(sizeof(*s_set_in), MALLOC_CAP_SPIRAM);
    s_speakers_in = heap_caps_malloc(sizeof(*s_speakers_in), MALLOC_CAP_SPIRAM);
    s_plan_text = heap_caps_malloc(NET_MQTT_PLAN_TEXT_BYTES, MALLOC_CAP_SPIRAM);
    s_plan_in = heap_caps_malloc(sizeof(*s_plan_in), MALLOC_CAP_SPIRAM);
    s_wifi_text = heap_caps_malloc(GEN_WIFI_STATE_TEXT_MAX_BYTES, MALLOC_CAP_SPIRAM);
    s_password = heap_caps_calloc(1, PASS_BYTES, MALLOC_CAP_SPIRAM);
    s_ticket_in = heap_caps_calloc(1, sizeof(*s_ticket_in), MALLOC_CAP_SPIRAM);
    if (region == NULL || s_commands == NULL || s_cmd_text == NULL || s_speakers_text == NULL ||
        s_cmd_in == NULL || s_set_in == NULL || s_speakers_in == NULL || s_plan_text == NULL ||
        s_plan_in == NULL || s_wifi_text == NULL || s_password == NULL || s_ticket_in == NULL) {
        void *const blocks[] = {region,    s_commands,  s_cmd_text,    s_speakers_text,
                                s_cmd_in,  s_set_in,    s_speakers_in, s_plan_text,
                                s_plan_in, s_wifi_text, s_password,    s_ticket_in};
        for (size_t i = 0; i < sizeof(blocks) / sizeof(blocks[0]); i++) {
            heap_caps_free(blocks[i]);
        }
        s_commands = NULL;
        return ESP_ERR_NO_MEM;
    }
    for (size_t i = 0; i < JSON_ARENAS; i++) {
        s_arena[i].base = region + i * CONFIG_NET_MQTT_JSON_ARENA_BYTES;
        s_arena[i].cap = CONFIG_NET_MQTT_JSON_ARENA_BYTES;
    }
    cJSON_Hooks hooks = {.malloc_fn = json_malloc, .free_fn = json_free};
    cJSON_InitHooks(&hooks);
    s_arena_ready = true;
    return ESP_OK;
}

static esp_err_t status_json(status_state_t state, char *out, size_t cap)
{
    status_t status;
    taskENTER_CRITICAL(&s_report_lock);
    status = s_report;
    taskEXIT_CRITICAL(&s_report_lock);
    status.state = state;
    status.has_fw = true;
    esp_netif_ip_info_t ip;
    esp_netif_t *sta = esp_netif_get_handle_from_ifkey(STA_NETIF_KEY);
    if (state == STATUS_STATE_ONLINE && sta != NULL && esp_netif_get_ip_info(sta, &ip) == ESP_OK &&
        ip.ip.addr != 0) {
        snprintf(status.ip, sizeof(status.ip), IPSTR, IP2STR(&ip.ip));
        status.has_ip = true;
    }
    strlcpy(status.device_id, s_device_id, sizeof(status.device_id));
    strlcpy(status.fw, s_fw, sizeof(status.fw));
    cJSON *root = status_to_json(&status);
    const bool printed = root != NULL && cJSON_PrintPreallocated(root, out, (int)cap, false);
    cJSON_Delete(root);
    json_end();
    return printed ? ESP_OK : ESP_ERR_NO_MEM;
}

static esp_err_t send_text(cJSON *root, gen_topic_id_t id, bool at_once, size_t print_bytes)
{
    char topic[GEN_TOPIC_MAX_LEN + 1];
    char *text = root != NULL ? json_malloc(print_bytes) : NULL;
    esp_err_t err = ESP_ERR_NO_MEM;
    if (text != NULL && cJSON_PrintPreallocated(root, text, (int)print_bytes, false) &&
        gen_topic_build(id, s_device_id, topic, sizeof(topic))) {
        const gen_topic_info_t *info = &GEN_TOPIC_INFO[id];
        const int sent =
            at_once ? esp_mqtt_client_publish(s_client, topic, text, 0, info->qos, info->retain)
                    : esp_mqtt_client_enqueue(s_client, topic, text, 0, info->qos, info->retain, true);
        err = sent >= 0 ? ESP_OK : ESP_ERR_NO_MEM;
    }
    if (err != ESP_OK) { s_stats.publish_failures++; }
    cJSON_Delete(root);
    json_end();
    return err;
}

static esp_err_t send_payload(cJSON *root, gen_topic_id_t id, bool at_once)
{
    return send_text(root, id, at_once, PRINT_BYTES);
}

// A generated writer's flush: the text goes to the outbox only whole, never cut at the buffer's end.
static bool publish_whole(void *ctx, const char *text, size_t bytes, bool last)
{
    whole_t *whole = ctx;
    char topic[GEN_TOPIC_MAX_LEN + 1];
    whole->cut = !last;
    if (!last || !gen_topic_build(whole->id, s_device_id, topic, sizeof(topic))) { return false; }
    const gen_topic_info_t *info = &GEN_TOPIC_INFO[whole->id];
    return esp_mqtt_client_enqueue(s_client, topic, text, (int)bytes, info->qos, info->retain, true) >= 0;
}

static esp_err_t sent_whole(gen_json_out_t *out, const whole_t *whole)
{
    if (gen_json_end(out)) { return ESP_OK; }
    s_stats.publish_failures++;
    return whole->cut ? ESP_ERR_INVALID_SIZE : ESP_ERR_NO_MEM;
}

static void subscribe(gen_topic_id_t id, QueueHandle_t into)
{
    char topic[GEN_TOPIC_MAX_LEN + 1];
    if (into == NULL || !gen_topic_build(id, s_device_id, topic, sizeof(topic))) { return; }
    if (esp_mqtt_client_subscribe_single(s_client, topic, GEN_TOPIC_INFO[id].qos) < 0) {
        ESP_LOGW(TAG, "subscribe to %s not sent", topic);
    }
}

// Retained after the status on every connect, so a board's parts and pins are there whenever the server asks.
static void publish_hardware(void)
{
    if (s_hardware == NULL || s_hardware_text == NULL) { return; }
    whole_t whole = {.id = GEN_TOPIC_HARDWARE};
    gen_json_out_t out = {
        .buf = s_hardware_text, .cap = GEN_HARDWARE_TEXT_MAX_BYTES, .flush = publish_whole, .ctx = &whole};
    hardware_write(s_hardware, &out);
    if (sent_whole(&out, &whole) != ESP_OK) { ESP_LOGW(TAG, "hardware report not sent"); }
}

static void on_connected(void)
{
    char online[STATUS_BYTES];
    s_stats.connects++;
    s_connected = true;
    if (status_json(STATUS_STATE_ONLINE, online, sizeof(online)) != ESP_OK ||
        esp_mqtt_client_enqueue(s_client, s_status_topic, online, 0, GEN_TOPIC_INFO[GEN_TOPIC_STATUS].qos,
                                GEN_TOPIC_INFO[GEN_TOPIC_STATUS].retain, true) < 0) {
        s_stats.publish_failures++;
    }
    subscribe(GEN_TOPIC_COMMANDS, s_cmdset);
    subscribe(GEN_TOPIC_CMD, s_cmd);
    subscribe(GEN_TOPIC_SPEAKERS, s_spkset);
    subscribe(GEN_TOPIC_ACK, s_ack);
    subscribe(GEN_TOPIC_OTA, s_ota);
    subscribe(GEN_TOPIC_SAMPLE_PLAN, s_plan);
    subscribe(GEN_TOPIC_SAMPLE_RESULT, s_result);
    subscribe(GEN_TOPIC_CLAIM_OFFER, s_claim);
    subscribe(GEN_TOPIC_RECORDER_ANSWER, s_recorder);
    subscribe(GEN_TOPIC_TICKET, s_ticket);
    subscribe(GEN_TOPIC_ACTIVITIES, s_activities);
    subscribe(GEN_TOPIC_CLIP, s_clip);
    subscribe(GEN_TOPIC_ENROL, s_enrol);
    publish_hardware();
    s_refusals = 0;
    xEventGroupSetBits(s_system, APP_BIT_MQTT_OK);
    ESP_LOGI(TAG, "session up, %s ONLINE", s_status_topic);
}

// The topic of a payload worth taking, or GEN_TOPIC_NONE; an empty one is a retained copy cleared.
static gen_topic_id_t taken_topic(const esp_mqtt_event_handle_t e)
{
    if (e->topic == NULL || e->total_data_len <= 0) { return GEN_TOPIC_NONE; }
    const gen_topic_id_t id = gen_topic_match(e->topic, (size_t)e->topic_len, s_device_id);
    const bool wanted =
        (id == GEN_TOPIC_COMMANDS && s_cmdset != NULL) || (id == GEN_TOPIC_CMD && s_cmd != NULL) ||
        (id == GEN_TOPIC_SPEAKERS && s_spkset != NULL) || (id == GEN_TOPIC_ACK && s_ack != NULL) ||
        (id == GEN_TOPIC_OTA && s_ota != NULL) || (id == GEN_TOPIC_SAMPLE_PLAN && s_plan != NULL) ||
        (id == GEN_TOPIC_SAMPLE_RESULT && s_result != NULL) ||
        (id == GEN_TOPIC_CLAIM_OFFER && s_claim != NULL) ||
        (id == GEN_TOPIC_RECORDER_ANSWER && s_recorder != NULL) ||
        (id == GEN_TOPIC_TICKET && s_ticket != NULL) ||
        (id == GEN_TOPIC_ACTIVITIES && s_activities != NULL) || (id == GEN_TOPIC_CLIP && s_clip != NULL) ||
        (id == GEN_TOPIC_ENROL && s_enrol != NULL);
    return wanted ? id : GEN_TOPIC_NONE;
}

// A newer set takes back the one still waiting; the receiver keeps the one it took until it takes the next.
static net_mqtt_commands_t *commands_slot(void)
{
    net_mqtt_commands_t *waiting = NULL;
    if (s_filling != NULL) { return s_filling; }
    if (xQueueReceive(s_cmdset, &waiting, 0) == pdTRUE) { return waiting; }
    return s_sent == &s_commands[0] ? &s_commands[1] : &s_commands[0];
}

static void take_commands(void)
{
    net_mqtt_commands_t *slot = s_filling;
    slot->text_bytes = s_rx_text.bytes;
    slot->parsed = s_rx_text.fits ? net_mqtt_parse_command_set(slot->text, slot->text_bytes, &slot->set)
                                  : APP_ERR_COMMANDS_INVALID;
    s_filling = NULL;
    s_sent = slot;
    xQueueOverwrite(s_cmdset, &slot);
}

// A full q_cmd drops the instruction: waiting here stalls every topic (KEHOACH 5.3).
static void take_cmd(void)
{
    cJSON *root = s_rx_text.fits ? cJSON_ParseWithLength(s_rx_text.text, s_rx_text.bytes) : NULL;
    const bool valid = root != NULL && device_cmd_from_json(root, s_cmd_in);
    cJSON_Delete(root);
    json_end();
    if (!valid || xQueueSend(s_cmd, s_cmd_in, 0) != pdTRUE) {
        s_stats.cmd_dropped++;
        ESP_LOGW(TAG, "down/cmd dropped: %s", valid ? "q_cmd full" : "outside device_cmd.schema.json");
    }
    // A WIFI_JOIN carries a home network's password: no copy stays here (KEHOACH 10.6).
    memset(s_cmd_in, 0, sizeof(*s_cmd_in));
    memset(s_rx_text.text, 0, s_rx_text.bytes);
}

// A full q_ack drops the ack: the board sends that capture again later (KEHOACH 5.3).
static void take_ack(void)
{
    ack_t ack;
    cJSON *root = s_rx_text.fits ? cJSON_ParseWithLength(s_rx_text.text, s_rx_text.bytes) : NULL;
    const bool valid = root != NULL && ack_from_json(root, &ack);
    cJSON_Delete(root);
    json_end();
    if (!valid || xQueueSend(s_ack, &ack, 0) != pdTRUE) {
        s_stats.ack_dropped++;
        ESP_LOGW(TAG, "down/ack dropped: %s", valid ? "q_ack full" : "outside ack.schema.json");
    }
}

// A newer request takes the place of one waiting: only the latest manifest is worth fetching (KEHOACH 5.3).
static void take_ota(void)
{
    sys_storage_ota_request_t request;
    const esp_err_t err =
        s_rx_text.fits ? net_mqtt_parse_ota(s_rx_text.text, s_rx_text.bytes, &request) : APP_ERR_OTA_INVALID;
    if (err != ESP_OK) {
        s_stats.ota_dropped++;
        ESP_LOGW(TAG, "down/ota dropped: %s", esp_err_to_name(err));
        return;
    }
    xQueueOverwrite(s_ota, &request);
}

// Only the latest work matters to the board's page, as with a command set (KEHOACH 10.7).
static void take_plan(void)
{
    cJSON *root = s_rx_text.fits ? cJSON_ParseWithLength(s_rx_text.text, s_rx_text.bytes) : NULL;
    const bool valid = root != NULL && sample_plan_from_json(root, s_plan_in);
    cJSON_Delete(root);
    json_end();
    if (!valid) {
        s_stats.plan_dropped++;
        ESP_LOGW(TAG, "down/sample_plan dropped: outside sample_plan.schema.json or past %d bytes",
                 NET_MQTT_PLAN_TEXT_BYTES);
        return;
    }
    xQueueOverwrite(s_plan, s_plan_in);
}

// A full q_result drops the result: the work sent after it still shows the slot as it stands (KEHOACH 5.3).
static void take_result(void)
{
    sample_result_t result;
    cJSON *root = s_rx_text.fits ? cJSON_ParseWithLength(s_rx_text.text, s_rx_text.bytes) : NULL;
    const bool valid = root != NULL && sample_result_from_json(root, &result);
    cJSON_Delete(root);
    json_end();
    if (!valid || xQueueSend(s_result, &result, 0) != pdTRUE) {
        s_stats.result_dropped++;
        ESP_LOGW(TAG, "down/sample_result dropped: %s",
                 valid ? "q_result full" : "outside sample_result.schema.json");
    }
}

// Each ask voids the last link (KEHOACH 10.6), so only the latest answer matters.
static void take_claim(void)
{
    claim_offer_t offer;
    cJSON *root = s_rx_text.fits ? cJSON_ParseWithLength(s_rx_text.text, s_rx_text.bytes) : NULL;
    const bool valid = root != NULL && claim_offer_from_json(root, &offer);
    cJSON_Delete(root);
    json_end();
    if (!valid) {
        s_stats.claim_dropped++;
        ESP_LOGW(TAG, "down/claim dropped: outside claim_offer.schema.json");
        return;
    }
    xQueueOverwrite(s_claim, &offer);
}

// The page asks once at a time (KEHOACH 10.7), so only the latest answer matters.
static void take_recorder(void)
{
    recorder_answer_t answer;
    cJSON *root = s_rx_text.fits ? cJSON_ParseWithLength(s_rx_text.text, s_rx_text.bytes) : NULL;
    const bool valid = root != NULL && recorder_answer_from_json(root, &answer);
    cJSON_Delete(root);
    json_end();
    if (!valid) {
        s_stats.recorder_dropped++;
        ESP_LOGW(TAG, "down/recorder dropped: outside recorder_answer.schema.json");
        return;
    }
    xQueueOverwrite(s_recorder, &answer);
}

// Only the latest ticket matters, and no copy of it stays in the receive buffers (KEHOACH 10.6).
static void take_ticket(void)
{
    cJSON *root = s_rx_text.fits ? cJSON_ParseWithLength(s_rx_text.text, s_rx_text.bytes) : NULL;
    const bool valid = root != NULL && board_ticket_from_json(root, s_ticket_in);
    cJSON_Delete(root);
    json_end();
    if (valid) {
        xQueueOverwrite(s_ticket, s_ticket_in);
    } else {
        s_stats.ticket_dropped++;
        ESP_LOGW(TAG, "down/ticket dropped: outside board_ticket.schema.json");
    }
    memset(s_ticket_in, 0, sizeof(*s_ticket_in));
    memset(s_rx_text.text, 0, s_rx_text.bytes);
}

// A newer block takes the place of one waiting, which goes back to the heap here (FREERTOS.md 8.45).
static void hand_block(QueueHandle_t queue, void *block)
{
    void *waiting = NULL;
    if (xQueueReceive(queue, &waiting, 0) == pdTRUE) { heap_caps_free(waiting); }
    // This task alone sends to queue, so the place it emptied or found empty is still free.
    const BaseType_t sent = xQueueSend(queue, &block, 0);
    configASSERT(sent == pdTRUE);
    (void)sent;
}

static void take_activities(void)
{
    const size_t kept = s_rx_text.fits ? s_rx_text.bytes : 0;
    net_mqtt_activities_t *in = heap_caps_malloc(sizeof(*in) + kept, MALLOC_CAP_SPIRAM);
    if (in == NULL) {
        s_stats.works_dropped++;
        ESP_LOGW(TAG, "down/activities dropped: no PSRAM for %u bytes", (unsigned)kept);
        return;
    }
    in->parsed = s_rx_text.fits ? net_mqtt_parse_activities(s_rx_text.text, kept, &in->set)
                                : APP_ERR_ACTIVITIES_INVALID;
    in->text_bytes = kept;
    memcpy(in->text, s_rx_text.text, kept);
    hand_block(s_activities, in);
}

// Only checked here: the card is svc_voice's, in nhin_task, and the parsed passages are not kept
// (KEHOACH 10.18).
static void take_enrol(void)
{
    enrol_text_t *checked = heap_caps_malloc(sizeof(*checked), MALLOC_CAP_SPIRAM);
    cJSON *root =
        checked != NULL && s_rx_text.fits ? cJSON_ParseWithLength(s_rx_text.text, s_rx_text.bytes) : NULL;
    const bool valid = root != NULL && enrol_text_from_json(root, checked);
    cJSON_Delete(root);
    json_end();
    heap_caps_free(checked);
    net_mqtt_enrol_t *in = valid ? heap_caps_malloc(sizeof(*in) + s_rx_text.bytes, MALLOC_CAP_SPIRAM) : NULL;
    if (in == NULL) {
        s_stats.works_dropped++;
        ESP_LOGW(TAG, "down/enrol dropped: %s", valid ? "no PSRAM" : "outside enrol_text.schema.json");
        return;
    }
    in->text_bytes = s_rx_text.bytes;
    memcpy(in->text, s_rx_text.text, s_rx_text.bytes);
    hand_block(s_enrol, in);
}

static void take_clip(void)
{
    gen_vision_chunk_header_t header;
    const bool headed = s_rx_text.fits && s_rx_text.bytes >= sizeof(header);
    if (headed) { memcpy(&header, s_rx_text.text, sizeof(header)); }
    const size_t bytes = headed ? s_rx_text.bytes - sizeof(header) : 0;
    const uint8_t *data = (const uint8_t *)s_rx_text.text + sizeof(header);
    const bool whole = headed && header.magic == GEN_VISION_CHUNK_MAGIC &&
                       header.version == GEN_VISION_CHUNK_VERSION &&
                       header.crc32 == esp_rom_crc32_le(0, data, bytes);
    net_mqtt_clip_chunk_t *in = whole ? heap_caps_malloc(sizeof(*in) + bytes, MALLOC_CAP_SPIRAM) : NULL;
    if (in == NULL) {
        s_stats.clips_dropped++;
        ESP_LOGW(TAG, "down/clip dropped: %s", whole ? "no PSRAM" : "broken on its way");
        return;
    }
    *in = (net_mqtt_clip_chunk_t){.clip = header.seq,
                                  .index = header.index,
                                  .count = header.count,
                                  .total_bytes = header.total_bytes,
                                  .bytes = bytes};
    memcpy(in->data, data, bytes);
    hand_block(s_clip, in);
}

static void to_app_set(const speaker_set_t *in, app_speaker_set_t *out)
{
    memset(out, 0, sizeof(*out));
    out->version = in->version;
    out->check = in->check;
    out->count = in->speakers_count;
    for (uint8_t i = 0; i < in->speakers_count; i++) {
        strlcpy(out->speakers[i].id, in->speakers[i].id, sizeof(out->speakers[i].id));
        strlcpy(out->speakers[i].name, in->speakers[i].name, sizeof(out->speakers[i].name));
    }
}

static void take_speakers(void)
{
    const uint32_t failures = s_stats.json_alloc_failures;
    cJSON *root = s_rx_text.fits ? cJSON_ParseWithLength(s_rx_text.text, s_rx_text.bytes) : NULL;
    const bool valid = root != NULL && speaker_set_from_json(root, s_set_in);
    cJSON_Delete(root);
    json_end();
    s_speakers_in->parsed = valid                                     ? ESP_OK
                            : s_stats.json_alloc_failures != failures ? ESP_ERR_NO_MEM
                                                                      : APP_ERR_SPEAKERS_INVALID;
    if (valid) { to_app_set(s_set_in, &s_speakers_in->set); }
    xQueueOverwrite(s_spkset, s_speakers_in);
}

_Static_assert(NET_MQTT_ACTIVITIES_TEXT_BYTES <= NET_MQTT_PLAN_TEXT_BYTES &&
                   NET_MQTT_ENROL_TEXT_BYTES <= NET_MQTT_PLAN_TEXT_BYTES &&
                   GEN_VISION_CHUNK_HEADER_BYTES + GEN_JOURNAL_CLIP_PAYLOAD_BYTES <= NET_MQTT_PLAN_TEXT_BYTES,
               "down/activities, down/clip and down/enrol land where a plan does");

static void begin_rx(const esp_mqtt_event_handle_t e)
{
    s_rx = taken_topic(e);
    switch (s_rx) {
    case GEN_TOPIC_COMMANDS:
        s_filling = commands_slot();
        s_rx_text = (rx_text_t){.text = s_filling->text, .cap = NET_MQTT_COMMANDS_TEXT_BYTES};
        break;
    case GEN_TOPIC_CMD:
    case GEN_TOPIC_ACK:
    case GEN_TOPIC_SAMPLE_RESULT:
    case GEN_TOPIC_CLAIM_OFFER:
    case GEN_TOPIC_RECORDER_ANSWER:
    case GEN_TOPIC_TICKET:
    case GEN_TOPIC_OTA: s_rx_text = (rx_text_t){.text = s_cmd_text, .cap = NET_MQTT_CMD_TEXT_BYTES}; break;
    case GEN_TOPIC_SAMPLE_PLAN:
    case GEN_TOPIC_ACTIVITIES:
    case GEN_TOPIC_CLIP: s_rx_text = (rx_text_t){.text = s_plan_text, .cap = NET_MQTT_PLAN_TEXT_BYTES}; break;
    case GEN_TOPIC_ENROL:
        s_rx_text = (rx_text_t){.text = s_plan_text, .cap = NET_MQTT_ENROL_TEXT_BYTES};
        break;
    case GEN_TOPIC_SPEAKERS:
        s_rx_text = (rx_text_t){.text = s_speakers_text, .cap = NET_MQTT_SPEAKERS_TEXT_BYTES};
        break;
    default: return;
    }
    s_rx_text.fits = (size_t)e->total_data_len <= s_rx_text.cap;
}

// esp-mqtt hands a payload longer than its buffer over in pieces; only the first names the topic.
static void on_data(const esp_mqtt_event_handle_t e)
{
    if (e->current_data_offset == 0) { begin_rx(e); }
    if (s_rx == GEN_TOPIC_NONE) { return; }
    const size_t piece = (size_t)e->data_len;
    if (s_rx_text.fits && (size_t)e->current_data_offset == s_rx_text.bytes &&
        s_rx_text.bytes + piece <= s_rx_text.cap) {
        memcpy(s_rx_text.text + s_rx_text.bytes, e->data, piece);
        s_rx_text.bytes += piece;
    } else {
        s_rx_text.fits = false;
    }
    if (e->current_data_offset + e->data_len < e->total_data_len) { return; }
    switch (s_rx) {
    case GEN_TOPIC_COMMANDS: take_commands(); break;
    case GEN_TOPIC_CMD: take_cmd(); break;
    case GEN_TOPIC_ACK: take_ack(); break;
    case GEN_TOPIC_OTA: take_ota(); break;
    case GEN_TOPIC_SAMPLE_PLAN: take_plan(); break;
    case GEN_TOPIC_SAMPLE_RESULT: take_result(); break;
    case GEN_TOPIC_CLAIM_OFFER: take_claim(); break;
    case GEN_TOPIC_RECORDER_ANSWER: take_recorder(); break;
    case GEN_TOPIC_TICKET: take_ticket(); break;
    case GEN_TOPIC_ACTIVITIES: take_activities(); break;
    case GEN_TOPIC_CLIP: take_clip(); break;
    case GEN_TOPIC_ENROL: take_enrol(); break;
    default: take_speakers(); break;
    }
    s_rx = GEN_TOPIC_NONE;
}

// Three refusals in a row: one connect with the batch token, the stored password back for the next
// (KEHOACH 10.6).
static void before_connect(void)
{
    const bool batch =
        s_refusals >= REFUSALS_BEFORE_BATCH && !s_on_batch && CONFIG_NET_MQTT_BATCH_TOKEN[0] != '\0';
    char pass[PASS_BYTES];
    taskENTER_CRITICAL(&s_password_lock);
    const bool fresh = s_password_new;
    s_password_new = false;
    memcpy(pass, s_password, sizeof(pass));
    taskEXIT_CRITICAL(&s_password_lock);
    if (batch || fresh || s_on_batch) {
        s_mqtt.credentials.authentication.password = batch ? CONFIG_NET_MQTT_BATCH_TOKEN : pass;
        if (esp_mqtt_set_config(s_client, &s_mqtt) != ESP_OK) { ESP_LOGW(TAG, "password not switched"); }
        s_mqtt.credentials.authentication.password = NULL;
        if (batch) {
            s_refusals = 0;
            ESP_LOGW(TAG, "%d refusals in a row: one try with the batch token", REFUSALS_BEFORE_BATCH);
        }
        s_on_batch = batch;
    }
    memset(pass, 0, sizeof(pass));
}

static void on_error(const esp_mqtt_event_handle_t event)
{
    const esp_mqtt_error_codes_t *error = event->error_handle;
    if (error->error_type == MQTT_ERROR_TYPE_CONNECTION_REFUSED &&
        (error->connect_return_code == MQTT_CONNECTION_REFUSE_NOT_AUTHORIZED ||
         error->connect_return_code == MQTT_CONNECTION_REFUSE_BAD_USERNAME)) {
        s_refusals++;
        s_stats.auth_refusals++;
    }
    ESP_LOGW(TAG, "error type %d, connect rc %d, tls 0x%x", (int)error->error_type,
             (int)error->connect_return_code, (unsigned)error->esp_tls_last_esp_err);
}

static void on_mqtt_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    const esp_mqtt_event_handle_t event = data;
    switch ((esp_mqtt_event_id_t)id) {
    case MQTT_EVENT_BEFORE_CONNECT: before_connect(); break;
    case MQTT_EVENT_CONNECTED: on_connected(); break;
    case MQTT_EVENT_DATA: on_data(event); break;
    case MQTT_EVENT_DISCONNECTED:
        s_connected = false;
        s_stats.disconnects++;
        xEventGroupClearBits(s_system, APP_BIT_MQTT_OK);
        ESP_LOGW(TAG, "session down");
        break;
    case MQTT_EVENT_ERROR: on_error(event); break;
    default: break;
    }
}

esp_err_t net_mqtt_start(const net_mqtt_config_t *cfg)
{
    if (cfg == NULL || cfg->device_id == NULL || cfg->fw_version == NULL || cfg->system == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (!s_arena_ready || s_client != NULL) { return ESP_ERR_INVALID_STATE; }
    if (sys_storage_get_str(STORAGE_NS_DEVICE, STORAGE_KEY_MQTT_URI, s_uri, sizeof(s_uri)) != ESP_OK) {
        strlcpy(s_uri, CONFIG_NET_MQTT_URI_FALLBACK, sizeof(s_uri));
    }
    if (s_uri[0] == '\0') { return ESP_ERR_NOT_FOUND; }
#if CONFIG_NET_MQTT_REQUIRE_TLS
    if (strncmp(s_uri, TLS_SCHEME, strlen(TLS_SCHEME)) != 0) { return ESP_ERR_NOT_SUPPORTED; }
#endif
    s_system = cfg->system;
    s_cmdset = cfg->cmdset;
    s_cmd = cfg->cmd;
    s_spkset = cfg->spkset;
    s_ack = cfg->ack;
    s_ota = cfg->ota;
    s_plan = cfg->plan;
    s_result = cfg->result;
    s_claim = cfg->claim;
    s_recorder = cfg->recorder;
    s_ticket = cfg->ticket;
    s_activities = cfg->activities;
    s_clip = cfg->clip;
    s_enrol = cfg->enrol;
    s_rx = GEN_TOPIC_NONE;
    strlcpy(s_device_id, cfg->device_id, sizeof(s_device_id));
    strlcpy(s_fw, cfg->fw_version, sizeof(s_fw));
    s_report = cfg->report != NULL ? *cfg->report : (status_t){0};
    if (cfg->hardware != NULL && s_hardware == NULL) {
        s_hardware = heap_caps_malloc(sizeof(*s_hardware), MALLOC_CAP_SPIRAM);
        s_hardware_text = heap_caps_malloc(GEN_HARDWARE_TEXT_MAX_BYTES, MALLOC_CAP_SPIRAM);
        if (s_hardware == NULL || s_hardware_text == NULL) {
            ESP_LOGW(TAG, "no room for the hardware report");
        }
    }
    if (cfg->hardware != NULL && s_hardware != NULL) {
        *s_hardware = *cfg->hardware;
        strlcpy(s_hardware->device_id, s_device_id, sizeof(s_hardware->device_id));
    }
    if (sys_storage_get_str(STORAGE_NS_DEVICE, STORAGE_KEY_MQTT_USER, s_user, sizeof(s_user)) != ESP_OK) {
        strlcpy(s_user, s_device_id, sizeof(s_user));
    }
    const bool has_pass =
        sys_storage_get_str(STORAGE_NS_DEVICE, STORAGE_KEY_MQTT_PASS, s_password, PASS_BYTES) == ESP_OK;
    const bool batch = !has_pass && CONFIG_NET_MQTT_BATCH_TOKEN[0] != '\0';
    if (!gen_topic_status(s_device_id, s_status_topic, sizeof(s_status_topic)) ||
        status_json(STATUS_STATE_OFFLINE, s_will, sizeof(s_will)) != ESP_OK) {
        return ESP_ERR_INVALID_ARG;
    }
    s_mqtt = (esp_mqtt_client_config_t){
        .broker.address.uri = s_uri,
        .credentials.username = s_user,
        .credentials.client_id = s_device_id,
        .session.keepalive = CONFIG_NET_MQTT_KEEPALIVE_S,
        .session.message_retransmit_timeout = CONFIG_NET_MQTT_RETRANSMIT_MS,
        .session.last_will =
            {
                .topic = s_status_topic,
                .msg = s_will,
                .qos = GEN_TOPIC_INFO[GEN_TOPIC_STATUS].qos,
                .retain = GEN_TOPIC_INFO[GEN_TOPIC_STATUS].retain,
            },
    };
    s_mqtt.credentials.authentication.password = has_pass ? s_password
                                                 : batch  ? CONFIG_NET_MQTT_BATCH_TOKEN
                                                          : NULL;
    s_client = esp_mqtt_client_init(&s_mqtt);
    s_mqtt.credentials.authentication.password = NULL;
    if (s_client == NULL) { return ESP_FAIL; }
    if (esp_mqtt_client_register_event(s_client, ESP_EVENT_ANY_ID, on_mqtt_event, NULL) != ESP_OK ||
        esp_mqtt_client_start(s_client) != ESP_OK) {
        return ESP_FAIL;
    }
    ESP_LOGI(TAG, "connecting to %s as %s%s", s_uri, s_user,
             has_pass ? " with its password"
             : batch  ? " with the batch token"
                      : "");
    return ESP_OK;
}

esp_err_t net_mqtt_report(const status_t *report)
{
    if (report == NULL) { return ESP_ERR_INVALID_ARG; }
    if (s_client == NULL) { return ESP_ERR_INVALID_STATE; }
    taskENTER_CRITICAL(&s_report_lock);
    s_report = *report;
    taskEXIT_CRITICAL(&s_report_lock);
    if (!s_connected) { return ESP_ERR_INVALID_STATE; }
    if (status_json(STATUS_STATE_ONLINE, s_report_text, sizeof(s_report_text)) != ESP_OK) {
        return ESP_ERR_NO_MEM;
    }
    const gen_topic_info_t *info = &GEN_TOPIC_INFO[GEN_TOPIC_STATUS];
    const int queued =
        esp_mqtt_client_enqueue(s_client, s_status_topic, s_report_text, 0, info->qos, info->retain, true);
    return queued >= 0 ? ESP_OK : ESP_ERR_NO_MEM;
}

esp_err_t net_mqtt_use_password(const char *password)
{
    if (s_client == NULL || s_password == NULL) { return ESP_ERR_INVALID_STATE; }
    if (password == NULL || password[0] == '\0' || strlen(password) >= PASS_BYTES) {
        return ESP_ERR_INVALID_ARG;
    }
    taskENTER_CRITICAL(&s_password_lock);
    strlcpy(s_password, password, PASS_BYTES);
    s_password_new = true;
    taskEXIT_CRITICAL(&s_password_lock);
    // A clean disconnect sends no will; esp-mqtt connects again on its own, through before_connect.
    return esp_mqtt_client_disconnect(s_client);
}

esp_err_t net_mqtt_publish_heartbeat(heartbeat_t *hb)
{
    if (hb == NULL) { return ESP_ERR_INVALID_ARG; }
    if (s_client == NULL || !s_connected) { return ESP_ERR_INVALID_STATE; }
    strlcpy(hb->device_id, s_device_id, sizeof(hb->device_id));
    hb->json_arena_peak = s_arena_peak;
    hb->has_json_arena_peak = true;
    return send_payload(heartbeat_to_json(hb), GEN_TOPIC_HEARTBEAT, false);
}

esp_err_t net_mqtt_ask_claim(void)
{
    if (s_client == NULL || !s_connected) { return ESP_ERR_INVALID_STATE; }
    claim_ask_t ask = {0};
    strlcpy(ask.device_id, s_device_id, sizeof(ask.device_id));
    char text[GEN_CLAIM_ASK_TEXT_MAX_BYTES];
    whole_t whole = {.id = GEN_TOPIC_CLAIM_ASK};
    gen_json_out_t out = {.buf = text, .cap = sizeof(text), .flush = publish_whole, .ctx = &whole};
    claim_ask_write(&ask, &out);
    return sent_whole(&out, &whole);
}

esp_err_t net_mqtt_ask_clip(uint32_t clip, uint16_t index)
{
    if (s_client == NULL || !s_connected) { return ESP_ERR_INVALID_STATE; }
    clip_ask_t ask = {.index = index};
    strlcpy(ask.device_id, s_device_id, sizeof(ask.device_id));
    snprintf(ask.clip, sizeof(ask.clip), "%08" PRIx32, clip);
    char text[GEN_CLIP_ASK_TEXT_MAX_BYTES];
    whole_t whole = {.id = GEN_TOPIC_CLIP_ASK};
    gen_json_out_t out = {.buf = text, .cap = sizeof(text), .flush = publish_whole, .ctx = &whole};
    clip_ask_write(&ask, &out);
    return sent_whole(&out, &whole);
}

esp_err_t net_mqtt_ask_recorder(const recorder_ask_t *ask)
{
    if (ask == NULL) { return ESP_ERR_INVALID_ARG; }
    if (s_client == NULL || !s_connected) { return ESP_ERR_INVALID_STATE; }
    char text[GEN_RECORDER_ASK_TEXT_MAX_BYTES];
    whole_t whole = {.id = GEN_TOPIC_RECORDER_ASK};
    gen_json_out_t out = {.buf = text, .cap = sizeof(text), .flush = publish_whole, .ctx = &whole};
    recorder_ask_write(ask, &out);
    return sent_whole(&out, &whole);
}

esp_err_t net_mqtt_publish_roster(speaker_roster_t *roster)
{
    if (roster == NULL) { return ESP_ERR_INVALID_ARG; }
    if (s_client == NULL || !s_connected) { return ESP_ERR_INVALID_STATE; }
    strlcpy(roster->device_id, s_device_id, sizeof(roster->device_id));
    return send_payload(speaker_roster_to_json(roster), GEN_TOPIC_ROSTER, false);
}

esp_err_t net_mqtt_publish_wifi(wifi_state_t *state)
{
    if (state == NULL) { return ESP_ERR_INVALID_ARG; }
    if (s_client == NULL || !s_connected) { return ESP_ERR_INVALID_STATE; }
    strlcpy(state->device_id, s_device_id, sizeof(state->device_id));
    whole_t whole = {.id = GEN_TOPIC_WIFI};
    gen_json_out_t out = {
        .buf = s_wifi_text, .cap = GEN_WIFI_STATE_TEXT_MAX_BYTES, .flush = publish_whole, .ctx = &whole};
    wifi_state_write(state, &out);
    return sent_whole(&out, &whole);
}

esp_err_t net_mqtt_parse_command_set(const char *text, size_t len, command_set_t *out)
{
    if (text == NULL || out == NULL) { return ESP_ERR_INVALID_ARG; }
    const uint32_t failures = s_stats.json_alloc_failures;
    cJSON *root = cJSON_ParseWithLength(text, len);
    const bool valid = root != NULL && command_set_from_json(root, out);
    cJSON_Delete(root);
    json_end();
    if (valid) { return ESP_OK; }
    return s_stats.json_alloc_failures != failures ? ESP_ERR_NO_MEM : APP_ERR_COMMANDS_INVALID;
}

esp_err_t net_mqtt_parse_activities(const char *text, size_t len, activity_set_t *out)
{
    if (text == NULL || out == NULL) { return ESP_ERR_INVALID_ARG; }
    const uint32_t failures = s_stats.json_alloc_failures;
    cJSON *root = cJSON_ParseWithLength(text, len);
    const bool valid = root != NULL && activity_set_from_json(root, out);
    cJSON_Delete(root);
    json_end();
    if (valid) { return ESP_OK; }
    return s_stats.json_alloc_failures != failures ? ESP_ERR_NO_MEM : APP_ERR_ACTIVITIES_INVALID;
}

static bool hex_bytes(const char *hex, uint8_t *out, size_t bytes)
{
    if (strlen(hex) != 2 * bytes) { return false; }
    for (size_t i = 0; i < 2 * bytes; i++) {
        const char c = hex[i];
        const int nibble = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1;
        if (nibble < 0) { return false; }
        out[i / 2] = (uint8_t)(i % 2 == 0 ? nibble << 4 : out[i / 2] | nibble);
    }
    return true;
}

esp_err_t net_mqtt_parse_ota(const char *text, size_t len, sys_storage_ota_request_t *out)
{
    if (text == NULL || out == NULL) { return ESP_ERR_INVALID_ARG; }
    _Static_assert(sizeof(((ota_manifest_t *)0)->url) == STORAGE_OTA_URL_MAX_BYTES &&
                       sizeof(((ota_manifest_t *)0)->version) == STORAGE_OTA_VERSION_MAX_BYTES,
                   "sys_storage_ota_request_t holds what ota_manifest.schema.json allows");
    const uint32_t failures = s_stats.json_alloc_failures;
    ota_manifest_t manifest;
    cJSON *root = cJSON_ParseWithLength(text, len);
    const bool valid = root != NULL && ota_manifest_from_json(root, &manifest);
    cJSON_Delete(root);
    json_end();
    if (!valid) { return s_stats.json_alloc_failures != failures ? ESP_ERR_NO_MEM : APP_ERR_OTA_INVALID; }
    memset(out, 0, sizeof(*out));
    static const storage_ota_kind_t kinds[OTA_MANIFEST_KIND_COUNT] = {
        [OTA_MANIFEST_KIND_FIRMWARE] = STORAGE_OTA_KIND_FIRMWARE,
        [OTA_MANIFEST_KIND_MODELS] = STORAGE_OTA_KIND_MODELS,
        [OTA_MANIFEST_KIND_VISION] = STORAGE_OTA_KIND_VISION,
    };
    out->kind = kinds[manifest.kind];
    out->size_bytes = manifest.size_bytes;
    strlcpy(out->url, manifest.url, sizeof(out->url));
    strlcpy(out->version, manifest.version, sizeof(out->version));
    return hex_bytes(manifest.sha256, out->sha256, sizeof(out->sha256)) ? ESP_OK : APP_ERR_OTA_INVALID;
}

esp_err_t net_mqtt_publish_event(event_t *ev)
{
    if (ev == NULL) { return ESP_ERR_INVALID_ARG; }
    if (s_client == NULL || !s_connected) { return ESP_ERR_INVALID_STATE; }
    strlcpy(ev->device_id, s_device_id, sizeof(ev->device_id));
    return send_payload(event_to_json(ev), GEN_TOPIC_EVENT, false);
}

esp_err_t net_mqtt_publish_detections(detections_t *found)
{
    if (found == NULL) { return ESP_ERR_INVALID_ARG; }
    if (s_client == NULL || !s_connected) { return ESP_ERR_INVALID_STATE; }
    strlcpy(found->device_id, s_device_id, sizeof(found->device_id));
    // At once: mqtt_task sits under nhan_task, which is catching up on the hops detect held back
    // (KEHOACH 3.18).
    return send_payload(detections_to_json(found), GEN_TOPIC_DETECTIONS, true);
}

esp_err_t net_mqtt_publish_sensors(sensors_t *report)
{
    if (report == NULL) { return ESP_ERR_INVALID_ARG; }
    if (s_client == NULL || !s_connected) { return ESP_ERR_INVALID_STATE; }
    strlcpy(report->device_id, s_device_id, sizeof(report->device_id));
    return send_payload(sensors_to_json(report), GEN_TOPIC_SENSORS, false);
}

bool net_mqtt_connected(void)
{
    return s_client != NULL && s_connected;
}

static cJSON *record_json(record_t *rec)
{
    strlcpy(rec->capture.device_id, s_device_id, sizeof(rec->capture.device_id));
    strlcpy(rec->detections.device_id, s_device_id, sizeof(rec->detections.device_id));
    strlcpy(rec->sensors.device_id, s_device_id, sizeof(rec->sensors.device_id));
    return record_to_json(rec);
}

esp_err_t net_mqtt_print_record(record_t *rec, net_mqtt_take_t take, void *ctx)
{
    if (rec == NULL || take == NULL) { return ESP_ERR_INVALID_ARG; }
    cJSON *root = record_json(rec);
    char *text = root != NULL ? json_malloc(NET_MQTT_RECORD_TEXT_BYTES) : NULL;
    const bool printed =
        text != NULL && cJSON_PrintPreallocated(root, text, NET_MQTT_RECORD_TEXT_BYTES, false);
    cJSON_Delete(root);
    const esp_err_t err = printed ? take(ctx, text, strlen(text)) : ESP_ERR_NO_MEM;
    json_end();
    return err;
}

esp_err_t net_mqtt_parse_record(const char *text, size_t len, record_t *out)
{
    if (text == NULL || out == NULL) { return ESP_ERR_INVALID_ARG; }
    const uint32_t failures = s_stats.json_alloc_failures;
    cJSON *root = cJSON_ParseWithLength(text, len);
    const bool valid = root != NULL && record_from_json(root, out);
    cJSON_Delete(root);
    json_end();
    if (valid) { return ESP_OK; }
    return s_stats.json_alloc_failures != failures ? ESP_ERR_NO_MEM : APP_ERR_RECORD_INVALID;
}

esp_err_t net_mqtt_parse_web_login(const char *text, size_t len, web_login_t *out)
{
    if (text == NULL || out == NULL) { return ESP_ERR_INVALID_ARG; }
    const uint32_t failures = s_stats.json_alloc_failures;
    cJSON *root = cJSON_ParseWithLength(text, len);
    const bool valid = root != NULL && web_login_from_json(root, out);
    cJSON_Delete(root);
    json_end();
    if (valid) { return ESP_OK; }
    return s_stats.json_alloc_failures != failures ? ESP_ERR_NO_MEM : ESP_ERR_INVALID_ARG;
}

esp_err_t net_mqtt_parse_web_action(const char *text, size_t len, web_action_t *out)
{
    if (text == NULL || out == NULL) { return ESP_ERR_INVALID_ARG; }
    const uint32_t failures = s_stats.json_alloc_failures;
    cJSON *root = cJSON_ParseWithLength(text, len);
    const bool valid = root != NULL && web_action_from_json(root, out);
    cJSON_Delete(root);
    json_end();
    if (valid) { return ESP_OK; }
    return s_stats.json_alloc_failures != failures ? ESP_ERR_NO_MEM : ESP_ERR_INVALID_ARG;
}

esp_err_t net_mqtt_publish_record(record_t *rec)
{
    if (rec == NULL) { return ESP_ERR_INVALID_ARG; }
    if (s_client == NULL || !s_connected) { return ESP_ERR_INVALID_STATE; }
    return send_text(record_json(rec), GEN_TOPIC_RECORD, false, NET_MQTT_RECORD_TEXT_BYTES);
}

esp_err_t net_mqtt_chunks_init(void)
{
    if (s_chunk != NULL) { return ESP_ERR_INVALID_STATE; }
    s_chunk = heap_caps_malloc(CHUNK_BYTES, MALLOC_CAP_SPIRAM);
    return s_chunk != NULL ? ESP_OK : ESP_ERR_NO_MEM;
}

static bool drain_to(int most_bytes)
{
    const TickType_t started = xTaskGetTickCount();
    while (esp_mqtt_client_get_outbox_size(s_client) > most_bytes) {
        if (xTaskGetTickCount() - started > pdMS_TO_TICKS(IMAGE_DRAIN_TIMEOUT_MS)) { return false; }
        vTaskDelay(pdMS_TO_TICKS(IMAGE_DRAIN_POLL_MS));
    }
    return true;
}

static esp_err_t queue_chunk(const char *topic, gen_topic_id_t id, size_t bytes, bool late)
{
    const gen_topic_info_t *info = &GEN_TOPIC_INFO[id];
    // A late chunk leaves the outbox to the captures: nhin_task comes back for it (KEHOACH 3.19).
    if (late && esp_mqtt_client_get_outbox_size(s_client) > IMAGE_OUTBOX_MAX_BYTES) {
        return ESP_ERR_NOT_FINISHED;
    }
    while (esp_mqtt_client_enqueue(s_client, topic, (const char *)s_chunk, (int)bytes, info->qos,
                                   info->retain, true) < 0) {
        s_stats.publish_failures++;
        // Queued chunks hold the PSRAM this one needs: it goes in once the broker took as much.
        const int held = esp_mqtt_client_get_outbox_size(s_client);
        if (late || held < (int)bytes || !drain_to(held - (int)bytes)) { return ESP_ERR_NO_MEM; }
    }
    // Detect's picture fits the outbox whole and leaves during detect; a full one waits (KEHOACH 3.19).
    return late || drain_to(IMAGE_OUTBOX_MAX_BYTES) ? ESP_OK : ESP_ERR_TIMEOUT;
}

static esp_err_t send_chunk(const char *topic, const net_mqtt_chunks_t *chunks, size_t bytes)
{
    if ((chunks->flags & GEN_VISION_CHUNK_FLAG_PREVIEW) == 0) {
        return queue_chunk(topic, chunks->topic, bytes, (chunks->flags & GEN_VISION_CHUNK_FLAG_LATE) != 0);
    }
    // QoS 0 from this task: a late preview frame is worth nothing, so none waits in the outbox.
    return esp_mqtt_client_publish(s_client, topic, (const char *)s_chunk, (int)bytes, 0, false) >= 0
               ? ESP_OK
               : ESP_FAIL;
}

esp_err_t net_mqtt_publish_chunks(const net_mqtt_chunks_t *chunks)
{
    if (chunks == NULL || chunks->fill == NULL || chunks->total_bytes == 0) { return ESP_ERR_INVALID_ARG; }
    if (s_chunk == NULL || s_client == NULL || !s_connected) { return ESP_ERR_INVALID_STATE; }
    char topic[GEN_TOPIC_MAX_LEN + 1];
    if (!gen_topic_build(chunks->topic, s_device_id, topic, sizeof(topic))) { return ESP_ERR_INVALID_SIZE; }
    uint8_t *data = s_chunk + GEN_VISION_CHUNK_HEADER_BYTES;
    const size_t count =
        (chunks->total_bytes + GEN_VISION_CHUNK_PAYLOAD_BYTES - 1) / GEN_VISION_CHUNK_PAYLOAD_BYTES;
    const size_t end = chunks->chunks_max == 0 || chunks->first_index + chunks->chunks_max > count
                           ? count
                           : chunks->first_index + chunks->chunks_max;
    for (size_t index = chunks->first_index; index < end; ++index) {
        const size_t offset = index * GEN_VISION_CHUNK_PAYLOAD_BYTES;
        const size_t left = chunks->total_bytes - offset;
        const size_t bytes = left < GEN_VISION_CHUNK_PAYLOAD_BYTES ? left : GEN_VISION_CHUNK_PAYLOAD_BYTES;
        esp_err_t err = chunks->fill(chunks->ctx, offset, data, bytes);
        if (err != ESP_OK) { return err; }
        const gen_vision_chunk_header_t header = {
            .magic = GEN_VISION_CHUNK_MAGIC,
            .version = GEN_VISION_CHUNK_VERSION,
            .index = (uint16_t)index,
            .count = (uint16_t)count,
            .flags = chunks->flags,
            .boot = chunks->boot,
            .seq = chunks->seq,
            .total_bytes = (uint32_t)chunks->total_bytes,
            .crc32 = esp_rom_crc32_le(0, data, bytes),
        };
        memcpy(s_chunk, &header, sizeof(header));
        err = send_chunk(topic, chunks, GEN_VISION_CHUNK_HEADER_BYTES + bytes);
        if (err != ESP_OK) { return err; }
    }
    return ESP_OK;
}

void net_mqtt_stats(net_mqtt_stats_t *out)
{
    *out = s_stats;
    out->json_arena_peak = s_arena_peak;
}
