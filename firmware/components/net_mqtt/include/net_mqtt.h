/** MQTT to the broker of KEHOACH 7.3: retained status with an offline will, the up payloads, and, parsed into
 * their queues (KEHOACH 5.3), the down ones: command sets, works, clip chunks, instructions, rosters, acks
 * and update requests.
 *  @ctx task | non-blocking once started | esp-mqtt owns its task; cJSON allocates from boot arenas or a lent
 * area
 */
#pragma once

#include <stddef.h>
#include <stdint.h>

#include "app_events.h"
#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/queue.h"
#include "gen_payload.h"
#include "gen_topics.h"
#include "sys_storage/ota.h"

#ifdef __cplusplus
extern "C" {
#endif

#define NET_MQTT_COMMANDS_TEXT_BYTES 20480   // command_set JSON: 64 commands of 308 bytes
#define NET_MQTT_CMD_TEXT_BYTES 1024         // device_cmd JSON: SPEAK's 128 characters, every field
#define NET_MQTT_SPEAKERS_TEXT_BYTES 2048    // speaker_set JSON: 8 names of 31 escaped characters
#define NET_MQTT_RECORD_TEXT_BYTES 5632      // record JSON: 32 boxes and every part, 5192 at most
#define NET_MQTT_PLAN_TEXT_BYTES 16384       // sample_plan JSON: 48 slots of 48 escaped characters
#define NET_MQTT_ACTIVITIES_TEXT_BYTES 16384 // activity_set JSON, 11 KB at most
#define NET_MQTT_ENROL_TEXT_BYTES 8192       // enrol_text JSON: 3 passages of 400 escaped characters

typedef struct {
    const char *device_id;      // copied; also the client id and default username
    const char *fw_version;     // copied into status
    EventGroupHandle_t system;  // APP_BIT_MQTT_OK follows the session
    QueueHandle_t cmdset;       // q_cmdset, net_mqtt_commands_t *; NULL: not subscribed
    QueueHandle_t activities;   // q_activities, net_mqtt_activities_t *, or NULL
    QueueHandle_t clip;         // q_clip, net_mqtt_clip_chunk_t *, or NULL
    QueueHandle_t enrol;        // q_enrol, net_mqtt_enrol_t *; NULL: not subscribed
    QueueHandle_t cmd;          // q_cmd, device_cmd_t; NULL: not subscribed
    QueueHandle_t spkset;       // q_spkset, net_mqtt_speakers_t, depth 1, or NULL
    QueueHandle_t ack;          // q_ack, ack_t; NULL: not subscribed
    QueueHandle_t ota;          // q_ota, sys_storage_ota_request_t, depth 1, or NULL
    QueueHandle_t plan;         // q_plan, sample_plan_t, overwritten, or NULL
    QueueHandle_t result;       // q_result, sample_result_t; NULL: not subscribed
    QueueHandle_t claim;        // q_claim, claim_offer_t, overwritten, or NULL
    QueueHandle_t recorder;     // q_signup, recorder_answer_t, overwritten, or NULL
    QueueHandle_t ticket;       // q_ticket, board_ticket_t, overwritten, or NULL
    const status_t *report;     // copied: chip, board, models, lastOtaResult; NULL: none
    const hardware_t *hardware; // copied at start, sent on every connect; NULL: none
} net_mqtt_config_t;

typedef struct {
    esp_err_t parsed;  // ESP_OK | APP_ERR_COMMANDS_INVALID | ESP_ERR_NO_MEM
    command_set_t set; // valid when parsed is ESP_OK
    size_t text_bytes; // of text, the payload as it came, for set.json
    char text[NET_MQTT_COMMANDS_TEXT_BYTES];
} net_mqtt_commands_t;

// One block of PSRAM, the receiver's to free with heap_caps_free.
typedef struct {
    esp_err_t parsed;   // ESP_OK | APP_ERR_ACTIVITIES_INVALID | ESP_ERR_NO_MEM
    activity_set_t set; // valid when parsed is ESP_OK
    size_t text_bytes;  // of text, the payload as it came, for act.json
    char text[];
} net_mqtt_activities_t;

// One block of PSRAM, the receiver's to free with heap_caps_free: down/enrol as it came, checked.
typedef struct {
    size_t text_bytes; // of text, enrol_text JSON (KEHOACH 10.18)
    char text[];
} net_mqtt_enrol_t;

// One block of PSRAM, the receiver's to free with heap_caps_free; its crc32 is checked already.
typedef struct {
    uint32_t clip; // the clip's id, its eight hex digits as a number
    uint16_t index;
    uint16_t count;       // 0: the server has no such clip
    uint32_t total_bytes; // of the whole file
    size_t bytes;         // of data
    uint8_t data[];
} net_mqtt_clip_chunk_t;

typedef struct {
    esp_err_t parsed;      // ESP_OK | APP_ERR_SPEAKERS_INVALID | ESP_ERR_NO_MEM
    app_speaker_set_t set; // valid when parsed is ESP_OK
} net_mqtt_speakers_t;

typedef esp_err_t (*net_mqtt_fill_t)(const void *ctx, size_t offset, uint8_t *data, size_t bytes);

typedef esp_err_t (*net_mqtt_take_t)(void *ctx, const char *text, size_t bytes);

typedef struct {
    gen_topic_id_t topic; // GEN_TOPIC_IMAGE or GEN_TOPIC_NOTE
    uint16_t flags;       // GEN_VISION_CHUNK_FLAG_*
    uint32_t boot;
    uint32_t seq;
    size_t total_bytes;
    net_mqtt_fill_t fill; // the payload's bytes from offset on into data
    const void *ctx;      // fill's
    size_t first_index;   // the chunk to start from
    size_t chunks_max;    // how many to send from it; 0: to the end
} net_mqtt_chunks_t;

typedef struct {
    uint32_t connects;
    uint32_t disconnects;
    uint32_t publish_failures; // enqueue refused or payload too large
    uint32_t cmd_dropped;      // q_cmd full, or a down/cmd outside the contract
    uint32_t ack_dropped;      // q_ack full, or a down/ack outside the contract
    uint32_t ota_dropped;      // a down/ota outside the contract
    uint32_t plan_dropped;     // a down/sample_plan outside the contract or too long
    uint32_t result_dropped;   // q_result full, or outside the contract
    uint32_t claim_dropped;    // a down/claim outside the contract
    uint32_t recorder_dropped; // a down/recorder outside the contract
    uint32_t ticket_dropped;   // a down/ticket outside the contract
    uint32_t works_dropped;    // no PSRAM for a down/activities
    uint32_t clips_dropped;    // a down/clip broken on its way, or no PSRAM for it
    uint32_t auth_refusals;    // connects the broker refused as not authorized
    uint32_t json_alloc_failures;
    uint32_t json_arena_peak; // bytes, highest of the boot arenas
} net_mqtt_stats_t;

/** Take the JSON arenas and the two command-set buffers from PSRAM and point cJSON at the arenas.
 *  @ctx task | blocking briefly | once at boot, ahead of any cJSON call anywhere in the firmware
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE on a second call | ESP_ERR_NO_MEM
 */
esp_err_t net_mqtt_init(void);

/** Connect with NVS device/mqtt_uri (else NET_MQTT_URI_FALLBACK), mqtt_user (else deviceId), mqtt_pass
 *  (else NET_MQTT_BATCH_TOKEN, tried once after three refusals in a row, KEHOACH 10.6). down/commands
 *  replaces a waiting set (FREERTOS.md 8.10), down/cmd queues, others overwrite; empty ones go nowhere.
 *  @ctx task | non-blocking | once after Wi-Fi is up; esp-mqtt reconnects and subscribes again on its own
 *  @ret ESP_OK | ESP_ERR_NOT_FOUND no URI | ESP_ERR_NOT_SUPPORTED not mqtts under REQUIRE_TLS | ESP_FAIL
 */
esp_err_t net_mqtt_start(const net_mqtt_config_t *cfg);

/** Replace the status this board reports and publish it now while the session is up, retained as always.
 *  @ctx one task at a time | non-blocking: queued in esp-mqtt's outbox | copies report under a spinlock
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no client, or offline: it goes at the next connect | ESP_ERR_NO_MEM
 */
esp_err_t net_mqtt_report(const status_t *report);

/** Log in with password from the next connect on, and connect again now: the ticket net_task just kept.
 *  @ctx net_task | non-blocking, a spinlock | copies password, never logs it
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG empty or too long | ESP_ERR_INVALID_STATE with no client yet
 */
esp_err_t net_mqtt_use_password(const char *password);

/** Ask the server for the claim link of this board (KEHOACH 10.6); the answer comes to cfg.claim.
 *  @ctx task | non-blocking, never waits on the network | printed on the stack, no JSON arena
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no session | ESP_ERR_NO_MEM outbox full
 */
esp_err_t net_mqtt_ask_claim(void);

/** Ask the server to add, edit or remove one of the board's people (KEHOACH 10.7).
 *  @ctx task | non-blocking, never waits on the network | printed on the stack; answer on cfg.recorder
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG | ESP_ERR_INVALID_STATE no session | ESP_ERR_NO_MEM outbox full
 */
esp_err_t net_mqtt_ask_recorder(const recorder_ask_t *ask);

/** Ask the server for one chunk of a voice clip (KEHOACH 3.22); the answer comes to cfg.clip.
 *  @ctx nhin_task | non-blocking, never waits on the network | printed on the stack, no JSON arena
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no session | ESP_ERR_NO_MEM outbox full
 */
esp_err_t net_mqtt_ask_clip(uint32_t clip, uint16_t index);

/** Queue one heartbeat; deviceId and jsonArenaPeak are filled here.
 *  @ctx task | non-blocking, never waits on the network | caller keeps hb
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no session | ESP_ERR_NO_MEM arena or outbox full
 */
esp_err_t net_mqtt_publish_heartbeat(heartbeat_t *hb);

/** Queue one event of the listener; deviceId is filled here.
 *  @ctx task | non-blocking, never waits on the network | caller keeps ev
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no session | ESP_ERR_NO_MEM arena or outbox full
 */
esp_err_t net_mqtt_publish_event(event_t *ev);

/** Queue the speaker roster on up/speakers, retained; deviceId is filled here.
 *  @ctx task | non-blocking, never waits on the network | caller keeps roster
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no session | ESP_ERR_NO_MEM arena or outbox full
 */
esp_err_t net_mqtt_publish_roster(speaker_roster_t *roster);

/** Queue the board's Wi-Fi on up/wifi, retained (KEHOACH 10.6); deviceId is filled here.
 *  @ctx net_task | non-blocking, never waits on the network | caller keeps state; printed by wifi_state_write
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no session | ESP_ERR_INVALID_SIZE text past
 * GEN_WIFI_STATE_TEXT_MAX_BYTES | ESP_ERR_NO_MEM outbox full
 */
esp_err_t net_mqtt_publish_wifi(wifi_state_t *state);

/** Send what detect found in one capture now, without waiting for mqtt_task; deviceId is filled here.
 *  @ctx nhin_task | blocking on the network | caller keeps found
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no session | ESP_ERR_NO_MEM arena full or the send failed
 */
esp_err_t net_mqtt_publish_detections(detections_t *found);

/** Queue one report of board C's peripherals for mqtt_task; deviceId is filled here.
 *  @ctx do_task | non-blocking | caller keeps report
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no session | ESP_ERR_NO_MEM arena full or the outbox refused it
 */
esp_err_t net_mqtt_publish_sensors(sensors_t *report);

/** Whether a session is up, so a caller can leave work that needs one for later.
 *  @ctx any | non-blocking
 */
bool net_mqtt_connected(void);

/** Print one capture's record as up/record carries it, for take; deviceId is filled in each part.
 *  @ctx nhin_task | blocking as long as take | the text lives in the caller's JSON arena until take returns
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG | ESP_ERR_NO_MEM arena full | the error take returned
 */
esp_err_t net_mqtt_print_record(record_t *rec, net_mqtt_take_t take, void *ctx);

/** Parse a record printed by net_mqtt_print_record, as the card keeps it, through the caller's arena.
 *  @ctx nhin_task | non-blocking | text need not end in NUL; out is ~2 KB: not the stack
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG | APP_ERR_RECORD_INVALID not JSON or outside the schema | ESP_ERR_NO_MEM
 */
esp_err_t net_mqtt_parse_record(const char *text, size_t len, record_t *out);

/** Queue one capture's record for mqtt_task; deviceId is filled in each part.
 *  @ctx nhin_task | non-blocking | caller keeps rec
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no session | ESP_ERR_NO_MEM arena full or the outbox refused it
 */
esp_err_t net_mqtt_publish_record(record_t *rec);

/** Take the one chunk buffer of pictures and voice notes from PSRAM, for net_mqtt_publish_chunks.
 *  @ctx app_boot | blocking briefly | once, only with a camera
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE a second call | ESP_ERR_NO_MEM
 */
esp_err_t net_mqtt_chunks_init(void);

/** Send a picture, preview frame or voice note in chunks of contracts/vision.yaml, headed and checked here.
 *  @ctx nhin_task alone: one buffer | blocking: a preview now at QoS 0, others on an outbox over 128 KB;
 * a late chunk never waits
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no session or buffer | ESP_ERR_NO_MEM | ESP_ERR_TIMEOUT never drained
 * | ESP_ERR_NOT_FINISHED a late chunk met a full outbox | ESP_FAIL a preview chunk lost | fill's error
 */
esp_err_t net_mqtt_publish_chunks(const net_mqtt_chunks_t *chunks);

/** Give the calling task an area of its own for cJSON, used in place of the boot arenas until reboot.
 *  @ctx task | non-blocking | area stays the caller's for good; one task may hold it, a second call by it is
 * ESP_OK
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG | ESP_ERR_INVALID_STATE another task holds the lent area
 */
esp_err_t net_mqtt_json_lend(void *area, size_t bytes);

/** Parse a body the board's page sent, web_login or web_action, through the caller's arena (KEHOACH 10.7).
 *  @ctx httpd, in the area svc_web lends | non-blocking | text need not end in NUL
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG not JSON or outside its schema | ESP_ERR_NO_MEM arena full
 */
esp_err_t net_mqtt_parse_web_login(const char *text, size_t len, web_login_t *out);
esp_err_t net_mqtt_parse_web_action(const char *text, size_t len, web_action_t *out);

/** Parse a command set laid out as contracts/schema/command_set.schema.json, through the caller's arena.
 *  @ctx task | non-blocking | text need not end in NUL; out belongs to the caller, about 20 KB: not the stack
 *  @ret ESP_OK | APP_ERR_COMMANDS_INVALID not JSON or outside the schema | ESP_ERR_NO_MEM arena full
 */
esp_err_t net_mqtt_parse_command_set(const char *text, size_t len, command_set_t *out);

/** Parse an activity set laid out as contracts/schema/activity_set.schema.json, through the caller's arena.
 *  @ctx task | non-blocking | text need not end in NUL; out belongs to the caller, about 6 KB: not the stack
 *  @ret ESP_OK | APP_ERR_ACTIVITIES_INVALID not JSON or outside the schema | ESP_ERR_NO_MEM arena full
 */
esp_err_t net_mqtt_parse_activities(const char *text, size_t len, activity_set_t *out);

/** Parse the ota_manifest of a down/ota into an update request, through the caller's arena (KEHOACH 7.6).
 *  @ctx task | non-blocking | text need not end in NUL
 *  @ret ESP_OK | APP_ERR_OTA_INVALID not JSON or outside the schema | ESP_ERR_NO_MEM arena full
 */
esp_err_t net_mqtt_parse_ota(const char *text, size_t len, sys_storage_ota_request_t *out);

/** Session counters and arena peak.
 *  @ctx any | non-blocking
 */
void net_mqtt_stats(net_mqtt_stats_t *out);

#ifdef __cplusplus
}
#endif
