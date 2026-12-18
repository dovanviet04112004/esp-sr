// GENERATED FILE - DO NOT EDIT.
// Source: contracts/mqtt_topics.yaml
// Regenerate: python3 tools/gen_contracts.py

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#ifdef __cplusplus
extern "C" {
#endif

#define GEN_TOPIC_DEVICE_ID_MAX 32
#define GEN_TOPIC_MAX_LEN 54
#define GEN_TOPIC_HEARTBEAT_INTERVAL_S 30
#define GEN_TOPIC_TELEMETRY_PERIOD_MS 1000
#define GEN_TOPIC_TELEMETRY_SAMPLES 10

typedef enum {
    GEN_TOPIC_STATUS = 0,
    GEN_TOPIC_HARDWARE = 1,
    GEN_TOPIC_HEARTBEAT = 2,
    GEN_TOPIC_TELEMETRY = 3,
    GEN_TOPIC_EVENT = 4,
    GEN_TOPIC_CMD = 5,
    GEN_TOPIC_COMMANDS = 6,
    GEN_TOPIC_SPEAKERS = 7,
    GEN_TOPIC_ROSTER = 8,
    GEN_TOPIC_IMAGE = 9,
    GEN_TOPIC_DETECTIONS = 10,
    GEN_TOPIC_SENSORS = 11,
    GEN_TOPIC_NOTE = 12,
    GEN_TOPIC_RECORD = 13,
    GEN_TOPIC_ACK = 14,
    GEN_TOPIC_OTA = 15,
    GEN_TOPIC_CLAIM_ASK = 16,
    GEN_TOPIC_CLAIM_OFFER = 17,
    GEN_TOPIC_TICKET = 18,
    GEN_TOPIC_RECORDER_ASK = 19,
    GEN_TOPIC_RECORDER_ANSWER = 20,
    GEN_TOPIC_SAMPLE_PLAN = 21,
    GEN_TOPIC_SAMPLE_RESULT = 22,
    GEN_TOPIC_WIFI = 23,
    GEN_TOPIC_FILE = 24,
    GEN_TOPIC_ACTIVITIES = 25,
    GEN_TOPIC_CLIP_ASK = 26,
    GEN_TOPIC_CLIP = 27,
    GEN_TOPIC_ENROL = 28,
    GEN_TOPIC_COUNT = 29,
    GEN_TOPIC_NONE = GEN_TOPIC_COUNT,
} gen_topic_id_t;

typedef struct {
    const char *prefix;
    const char *suffix;
    uint8_t qos;
    bool retain;
    bool up;
    bool will;
} gen_topic_info_t;

static const gen_topic_info_t GEN_TOPIC_INFO[GEN_TOPIC_COUNT] = {
    [GEN_TOPIC_STATUS] = {"sr/", "/up/status", 1, true, true, true},
    [GEN_TOPIC_HARDWARE] = {"sr/", "/up/hardware", 1, true, true, false},
    [GEN_TOPIC_HEARTBEAT] = {"sr/", "/up/heartbeat", 0, false, true, false},
    [GEN_TOPIC_TELEMETRY] = {"sr/", "/up/telemetry", 0, false, true, false},
    [GEN_TOPIC_EVENT] = {"sr/", "/up/event", 1, false, true, false},
    [GEN_TOPIC_CMD] = {"sr/", "/down/cmd", 1, false, false, false},
    [GEN_TOPIC_COMMANDS] = {"sr/", "/down/commands", 1, true, false, false},
    [GEN_TOPIC_SPEAKERS] = {"sr/", "/down/speakers", 1, true, false, false},
    [GEN_TOPIC_ROSTER] = {"sr/", "/up/speakers", 1, true, true, false},
    [GEN_TOPIC_IMAGE] = {"sr/", "/up/image", 1, false, true, false},
    [GEN_TOPIC_DETECTIONS] = {"sr/", "/up/detections", 1, false, true, false},
    [GEN_TOPIC_SENSORS] = {"sr/", "/up/sensors", 0, false, true, false},
    [GEN_TOPIC_NOTE] = {"sr/", "/up/note", 1, false, true, false},
    [GEN_TOPIC_RECORD] = {"sr/", "/up/record", 1, false, true, false},
    [GEN_TOPIC_ACK] = {"sr/", "/down/ack", 1, false, false, false},
    [GEN_TOPIC_OTA] = {"sr/", "/down/ota", 1, false, false, false},
    [GEN_TOPIC_CLAIM_ASK] = {"sr/", "/up/claim", 1, false, true, false},
    [GEN_TOPIC_CLAIM_OFFER] = {"sr/", "/down/claim", 1, false, false, false},
    [GEN_TOPIC_TICKET] = {"sr/", "/down/ticket", 1, false, false, false},
    [GEN_TOPIC_RECORDER_ASK] = {"sr/", "/up/recorder", 1, false, true, false},
    [GEN_TOPIC_RECORDER_ANSWER] = {"sr/", "/down/recorder", 1, false, false, false},
    [GEN_TOPIC_SAMPLE_PLAN] = {"sr/", "/down/sample_plan", 1, true, false, false},
    [GEN_TOPIC_SAMPLE_RESULT] = {"sr/", "/down/sample_result", 1, false, false, false},
    [GEN_TOPIC_WIFI] = {"sr/", "/up/wifi", 1, true, true, false},
    [GEN_TOPIC_FILE] = {"sr/", "/up/file", 1, false, true, false},
    [GEN_TOPIC_ACTIVITIES] = {"sr/", "/down/activities", 1, true, false, false},
    [GEN_TOPIC_CLIP_ASK] = {"sr/", "/up/clip_ask", 1, false, true, false},
    [GEN_TOPIC_CLIP] = {"sr/", "/down/clip", 1, false, false, false},
    [GEN_TOPIC_ENROL] = {"sr/", "/down/enrol", 1, true, false, false},
};

/** Write the NUL-terminated topic path of id for device_id into out.
 *  @ctx any | non-blocking | caller owns out, GEN_TOPIC_MAX_LEN + 1 bytes is always enough
 *  @ret false for an unknown id, an empty or over-long device_id, or a short buffer
 */
static inline bool gen_topic_build(gen_topic_id_t id, const char *device_id, char *out, size_t cap)
{
    if (id >= GEN_TOPIC_COUNT || device_id == NULL || out == NULL) { return false; }
    const size_t id_len = strlen(device_id);
    if (id_len == 0 || id_len > GEN_TOPIC_DEVICE_ID_MAX) { return false; }
    const size_t pre = strlen(GEN_TOPIC_INFO[id].prefix);
    const size_t suf = strlen(GEN_TOPIC_INFO[id].suffix);
    if (cap < pre + id_len + suf + 1) { return false; }
    memcpy(out, GEN_TOPIC_INFO[id].prefix, pre);
    memcpy(out + pre, device_id, id_len);
    memcpy(out + pre + id_len, GEN_TOPIC_INFO[id].suffix, suf + 1);
    return true;
}

/** Which topic of device_id a received path is.
 *  @ctx any | non-blocking | topic need not be NUL-terminated, len is its length
 *  @ret GEN_TOPIC_NONE when the path belongs to no topic of this device
 */
static inline gen_topic_id_t gen_topic_match(const char *topic, size_t len, const char *device_id)
{
    if (topic == NULL || device_id == NULL) { return GEN_TOPIC_NONE; }
    const size_t id_len = strlen(device_id);
    for (int id = 0; id < GEN_TOPIC_COUNT; id++) {
        const size_t pre = strlen(GEN_TOPIC_INFO[id].prefix);
        const size_t suf = strlen(GEN_TOPIC_INFO[id].suffix);
        if (len != pre + id_len + suf) { continue; }
        if (memcmp(topic, GEN_TOPIC_INFO[id].prefix, pre) != 0) { continue; }
        if (memcmp(topic + pre, device_id, id_len) != 0) { continue; }
        if (memcmp(topic + pre + id_len, GEN_TOPIC_INFO[id].suffix, suf) == 0) { return (gen_topic_id_t) id; }
    }
    return GEN_TOPIC_NONE;
}

/** gen_topic_build fixed to GEN_TOPIC_STATUS.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_status(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_STATUS, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_HARDWARE.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_hardware(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_HARDWARE, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_HEARTBEAT.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_heartbeat(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_HEARTBEAT, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_TELEMETRY.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_telemetry(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_TELEMETRY, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_EVENT.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_event(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_EVENT, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_CMD.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_cmd(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_CMD, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_COMMANDS.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_commands(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_COMMANDS, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_SPEAKERS.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_speakers(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_SPEAKERS, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_ROSTER.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_roster(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_ROSTER, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_IMAGE.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_image(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_IMAGE, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_DETECTIONS.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_detections(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_DETECTIONS, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_SENSORS.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_sensors(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_SENSORS, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_NOTE.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_note(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_NOTE, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_RECORD.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_record(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_RECORD, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_ACK.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_ack(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_ACK, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_OTA.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_ota(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_OTA, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_CLAIM_ASK.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_claim_ask(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_CLAIM_ASK, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_CLAIM_OFFER.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_claim_offer(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_CLAIM_OFFER, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_TICKET.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_ticket(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_TICKET, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_RECORDER_ASK.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_recorder_ask(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_RECORDER_ASK, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_RECORDER_ANSWER.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_recorder_answer(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_RECORDER_ANSWER, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_SAMPLE_PLAN.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_sample_plan(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_SAMPLE_PLAN, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_SAMPLE_RESULT.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_sample_result(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_SAMPLE_RESULT, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_WIFI.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_wifi(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_WIFI, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_FILE.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_file(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_FILE, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_ACTIVITIES.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_activities(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_ACTIVITIES, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_CLIP_ASK.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_clip_ask(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_CLIP_ASK, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_CLIP.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_clip(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_CLIP, device_id, out, cap);
}

/** gen_topic_build fixed to GEN_TOPIC_ENROL.
 *  @ctx any | non-blocking | caller owns out
 */
static inline bool gen_topic_enrol(const char *device_id, char *out, size_t cap)
{
    return gen_topic_build(GEN_TOPIC_ENROL, device_id, out, cap);
}

#ifdef __cplusplus
}
#endif
