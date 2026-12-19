// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/*.schema.json
// Regenerate: python3 tools/gen_contracts.py

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include "cJSON.h"

#ifdef __cplusplus
extern "C" {
#endif

/** Where a generated _write puts JSON: text fills buf, flush takes it whenever buf is full and once more at
 *  gen_json_end with last set; a flush that returns false stops the rest. Nothing is allocated.
 */
typedef struct {
    char *buf;
    size_t cap;
    size_t used;
    bool (*flush)(void *ctx, const char *text, size_t bytes, bool last);
    void *ctx;
    bool failed;
} gen_json_out_t;

/** Append bytes, handing a full buffer to out->flush first.
 *  @ctx the writer's task | blocking as long as out->flush | nothing once a flush failed
 */
static inline void gen_json_put(gen_json_out_t *out, const char *text, size_t bytes)
{
    while (bytes > 0 && !out->failed) {
        if (out->used == out->cap) {
            out->failed = !out->flush(out->ctx, out->buf, out->used, false);
            out->used = 0;
            continue;
        }
        const size_t room = out->cap - out->used;
        const size_t n = bytes < room ? bytes : room;
        memcpy(out->buf + out->used, text, n);
        out->used += n;
        text += n;
        bytes -= n;
    }
}

/** Hand what buf holds to out->flush as the last piece.
 *  @ctx the writer's task | blocking as long as out->flush
 *  @ret false when this flush or an earlier one failed
 */
static inline bool gen_json_end(gen_json_out_t *out)
{
    if (!out->failed) { out->failed = !out->flush(out->ctx, out->buf, out->used, true); }
    out->used = 0;
    return !out->failed;
}

/** Append a JSON string: quote, backslash and control bytes escaped as cJSON does, other bytes as they are.
 *  @ctx the writer's task | blocking as long as out->flush
 */
static inline void gen_json_text(gen_json_out_t *out, const char *s)
{
    static const char hex[] = "0123456789abcdef";
    gen_json_put(out, "\"", 1);
    const char *run = s;
    for (; *s != '\0'; s++) {
        const unsigned char c = (unsigned char) *s;
        if (c >= 0x20 && c != '"' && c != '\\') { continue; }
        gen_json_put(out, run, (size_t) (s - run));
        char esc[6] = {'\\', 'u', '0', '0', hex[c >> 4], hex[c & 0xF]};
        size_t n = 2;
        switch (c) {
        case '"': esc[1] = '"'; break;
        case '\\': esc[1] = '\\'; break;
        case '\b': esc[1] = 'b'; break;
        case '\f': esc[1] = 'f'; break;
        case '\n': esc[1] = 'n'; break;
        case '\r': esc[1] = 'r'; break;
        case '\t': esc[1] = 't'; break;
        default: n = sizeof(esc); break;
        }
        gen_json_put(out, esc, n);
        run = s + 1;
    }
    gen_json_put(out, run, (size_t) (s - run));
    gen_json_put(out, "\"", 1);
}

/** Append an integer in decimal, without printf.
 *  @ctx the writer's task | blocking as long as out->flush
 */
static inline void gen_json_int(gen_json_out_t *out, int64_t v)
{
    char digits[21];
    size_t at = sizeof(digits);
    uint64_t u = v < 0 ? (uint64_t) 0 - (uint64_t) v : (uint64_t) v;
    do {
        digits[--at] = (char) ('0' + u % 10);
        u /= 10;
    } while (u != 0);
    if (v < 0) { digits[--at] = '-'; }
    gen_json_put(out, digits + at, sizeof(digits) - at);
}

/** Append true or false.
 *  @ctx the writer's task | blocking as long as out->flush
 */
static inline void gen_json_bool(gen_json_out_t *out, bool v)
{
    gen_json_put(out, v ? "true" : "false", v ? 4 : 5);
}

/** Append the key of the next member, after a comma unless it is the first.
 *  @ctx the writer's task | blocking as long as out->flush
 */
static inline void gen_json_key(gen_json_out_t *out, bool *first, const char *key)
{
    if (!*first) { gen_json_put(out, ",", 1); }
    *first = false;
    gen_json_text(out, key);
    gen_json_put(out, ":", 1);
}

typedef enum {
    ACK_KIND_NAV = 0,
    ACK_KIND_TRACK = 1,
    ACK_KIND_COUNT = 2,
} ack_kind_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *ack_kind_str(ack_kind_t v)
{
    switch (v) {
    case ACK_KIND_NAV: return "NAV";
    case ACK_KIND_TRACK: return "TRACK";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool ack_kind_parse(const char *s, ack_kind_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "NAV") == 0) { *out = ACK_KIND_NAV; return true; }
    if (strcmp(s, "TRACK") == 0) { *out = ACK_KIND_TRACK; return true; }
    return false;
}

typedef struct {
    uint32_t boot;
    uint32_t capture_seq;
    ack_kind_t kind;
    uint32_t file_seq;
    bool has_capture_seq;
    bool has_kind;
    bool has_file_seq;
} ack_t;

/** Fill out from a parsed ack object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool ack_from_json(const cJSON *root, ack_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "boot");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->boot = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "captureSeq");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->capture_seq = (uint32_t) item->valuedouble;
        out->has_capture_seq = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "kind");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !ack_kind_parse(item->valuestring, &out->kind)) { return false; }
        out->has_kind = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "fileSeq");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->file_seq = (uint32_t) item->valuedouble;
        out->has_file_seq = true;
    }
    return true;
}

/** Build the JSON object of one ack for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *ack_to_json(const ack_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "boot", (double) in->boot);
    if (in->has_capture_seq) {
        cJSON_AddNumberToObject(root, "captureSeq", (double) in->capture_seq);
    }
    if (in->has_kind) {
        cJSON_AddStringToObject(root, "kind", ack_kind_str(in->kind));
    }
    if (in->has_file_seq) {
        cJSON_AddNumberToObject(root, "fileSeq", (double) in->file_seq);
    }
    return root;
}

/** Print one ack as ack_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void ack_write(const ack_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "boot");
    gen_json_int(out, (int64_t) in->boot);
    if (in->has_capture_seq) {
        gen_json_key(out, &first, "captureSeq");
        gen_json_int(out, (int64_t) in->capture_seq);
    }
    if (in->has_kind) {
        gen_json_key(out, &first, "kind");
        gen_json_text(out, ack_kind_str(in->kind));
    }
    if (in->has_file_seq) {
        gen_json_key(out, &first, "fileSeq");
        gen_json_int(out, (int64_t) in->file_seq);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_ACK_TEXT_MAX_BYTES 79 // no string escaped

typedef struct {
    char good[9];
    char dark[9];
    char bright[9];
    char blurry[9];
    char small[9];
    char cut[9];
    char skip[9];
    char stopped[9];
    char unfinished[9];
    char shooting[9];
    char skipped[9];
    char skip_later[9];
    char skip_never[9];
    char updating[9];
    bool has_good;
    bool has_dark;
    bool has_bright;
    bool has_blurry;
    bool has_small;
    bool has_cut;
    bool has_skip;
    bool has_stopped;
    bool has_unfinished;
    bool has_shooting;
    bool has_skipped;
    bool has_skip_later;
    bool has_skip_never;
    bool has_updating;
} activity_set_lines_t;

/** Fill out from a parsed activity_set_lines object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool activity_set_lines_from_json(const cJSON *root, activity_set_lines_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "good");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->good)) { return false; }
        strcpy(out->good, item->valuestring);
        out->has_good = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "dark");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->dark)) { return false; }
        strcpy(out->dark, item->valuestring);
        out->has_dark = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "bright");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->bright)) { return false; }
        strcpy(out->bright, item->valuestring);
        out->has_bright = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "blurry");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->blurry)) { return false; }
        strcpy(out->blurry, item->valuestring);
        out->has_blurry = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "small");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->small)) { return false; }
        strcpy(out->small, item->valuestring);
        out->has_small = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "cut");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->cut)) { return false; }
        strcpy(out->cut, item->valuestring);
        out->has_cut = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "skip");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->skip)) { return false; }
        strcpy(out->skip, item->valuestring);
        out->has_skip = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "stopped");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->stopped)) { return false; }
        strcpy(out->stopped, item->valuestring);
        out->has_stopped = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "unfinished");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->unfinished)) { return false; }
        strcpy(out->unfinished, item->valuestring);
        out->has_unfinished = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "shooting");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->shooting)) { return false; }
        strcpy(out->shooting, item->valuestring);
        out->has_shooting = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "skipped");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->skipped)) { return false; }
        strcpy(out->skipped, item->valuestring);
        out->has_skipped = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "skip_later");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->skip_later)) { return false; }
        strcpy(out->skip_later, item->valuestring);
        out->has_skip_later = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "skip_never");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->skip_never)) { return false; }
        strcpy(out->skip_never, item->valuestring);
        out->has_skip_never = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "updating");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->updating)) { return false; }
        strcpy(out->updating, item->valuestring);
        out->has_updating = true;
    }
    return true;
}

/** Build the JSON object of one activity_set_lines for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *activity_set_lines_to_json(const activity_set_lines_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    if (in->has_good) {
        cJSON_AddStringToObject(root, "good", in->good);
    }
    if (in->has_dark) {
        cJSON_AddStringToObject(root, "dark", in->dark);
    }
    if (in->has_bright) {
        cJSON_AddStringToObject(root, "bright", in->bright);
    }
    if (in->has_blurry) {
        cJSON_AddStringToObject(root, "blurry", in->blurry);
    }
    if (in->has_small) {
        cJSON_AddStringToObject(root, "small", in->small);
    }
    if (in->has_cut) {
        cJSON_AddStringToObject(root, "cut", in->cut);
    }
    if (in->has_skip) {
        cJSON_AddStringToObject(root, "skip", in->skip);
    }
    if (in->has_stopped) {
        cJSON_AddStringToObject(root, "stopped", in->stopped);
    }
    if (in->has_unfinished) {
        cJSON_AddStringToObject(root, "unfinished", in->unfinished);
    }
    if (in->has_shooting) {
        cJSON_AddStringToObject(root, "shooting", in->shooting);
    }
    if (in->has_skipped) {
        cJSON_AddStringToObject(root, "skipped", in->skipped);
    }
    if (in->has_skip_later) {
        cJSON_AddStringToObject(root, "skip_later", in->skip_later);
    }
    if (in->has_skip_never) {
        cJSON_AddStringToObject(root, "skip_never", in->skip_never);
    }
    if (in->has_updating) {
        cJSON_AddStringToObject(root, "updating", in->updating);
    }
    return root;
}

/** Print one activity_set_lines as activity_set_lines_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void activity_set_lines_write(const activity_set_lines_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    if (in->has_good) {
        gen_json_key(out, &first, "good");
        gen_json_text(out, in->good);
    }
    if (in->has_dark) {
        gen_json_key(out, &first, "dark");
        gen_json_text(out, in->dark);
    }
    if (in->has_bright) {
        gen_json_key(out, &first, "bright");
        gen_json_text(out, in->bright);
    }
    if (in->has_blurry) {
        gen_json_key(out, &first, "blurry");
        gen_json_text(out, in->blurry);
    }
    if (in->has_small) {
        gen_json_key(out, &first, "small");
        gen_json_text(out, in->small);
    }
    if (in->has_cut) {
        gen_json_key(out, &first, "cut");
        gen_json_text(out, in->cut);
    }
    if (in->has_skip) {
        gen_json_key(out, &first, "skip");
        gen_json_text(out, in->skip);
    }
    if (in->has_stopped) {
        gen_json_key(out, &first, "stopped");
        gen_json_text(out, in->stopped);
    }
    if (in->has_unfinished) {
        gen_json_key(out, &first, "unfinished");
        gen_json_text(out, in->unfinished);
    }
    if (in->has_shooting) {
        gen_json_key(out, &first, "shooting");
        gen_json_text(out, in->shooting);
    }
    if (in->has_skipped) {
        gen_json_key(out, &first, "skipped");
        gen_json_text(out, in->skipped);
    }
    if (in->has_skip_later) {
        gen_json_key(out, &first, "skip_later");
        gen_json_text(out, in->skip_later);
    }
    if (in->has_skip_never) {
        gen_json_key(out, &first, "skip_never");
        gen_json_text(out, in->skip_never);
    }
    if (in->has_updating) {
        gen_json_key(out, &first, "updating");
        gen_json_text(out, in->updating);
    }
    gen_json_put(out, "}", 1);
}

typedef enum {
    ACTIVITY_SET_ACTIVITIES_ITEM_ACTIONS_ITEM_KIND_PHOTO = 0,
    ACTIVITY_SET_ACTIVITIES_ITEM_ACTIONS_ITEM_KIND_NOTE = 1,
    ACTIVITY_SET_ACTIVITIES_ITEM_ACTIONS_ITEM_KIND_COUNT = 2,
} activity_set_activities_item_actions_item_kind_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *activity_set_activities_item_actions_item_kind_str(activity_set_activities_item_actions_item_kind_t v)
{
    switch (v) {
    case ACTIVITY_SET_ACTIVITIES_ITEM_ACTIONS_ITEM_KIND_PHOTO: return "PHOTO";
    case ACTIVITY_SET_ACTIVITIES_ITEM_ACTIONS_ITEM_KIND_NOTE: return "NOTE";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool activity_set_activities_item_actions_item_kind_parse(const char *s, activity_set_activities_item_actions_item_kind_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "PHOTO") == 0) { *out = ACTIVITY_SET_ACTIVITIES_ITEM_ACTIONS_ITEM_KIND_PHOTO; return true; }
    if (strcmp(s, "NOTE") == 0) { *out = ACTIVITY_SET_ACTIVITIES_ITEM_ACTIONS_ITEM_KIND_NOTE; return true; }
    return false;
}

typedef struct {
    activity_set_activities_item_actions_item_kind_t kind;
    uint8_t names[4];
    uint8_t names_count;
    uint8_t checks;
    uint8_t skip_after;
    char ask_clip[9];
    char missing_clip[9];
    bool has_skip_after;
    bool has_ask_clip;
    bool has_missing_clip;
} activity_set_activities_item_actions_item_t;

/** Fill out from a parsed activity_set_activities object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool activity_set_activities_item_actions_item_from_json(const cJSON *root, activity_set_activities_item_actions_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "kind");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !activity_set_activities_item_actions_item_kind_parse(item->valuestring, &out->kind)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "names");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 4) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!cJSON_IsNumber(el)) { return false; }
            if (el->valuedouble < 0.0 || el->valuedouble > 15.0) { return false; }
            out->names[out->names_count] = (uint8_t) el->valuedouble;
            out->names_count++;
        }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "checks");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 63.0) { return false; }
        out->checks = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "skipAfter");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 9.0) { return false; }
        out->skip_after = (uint8_t) item->valuedouble;
        out->has_skip_after = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "askClip");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->ask_clip)) { return false; }
        strcpy(out->ask_clip, item->valuestring);
        out->has_ask_clip = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "missingClip");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->missing_clip)) { return false; }
        strcpy(out->missing_clip, item->valuestring);
        out->has_missing_clip = true;
    }
    return true;
}

/** Build the JSON object of one activity_set_activities for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *activity_set_activities_item_actions_item_to_json(const activity_set_activities_item_actions_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "kind", activity_set_activities_item_actions_item_kind_str(in->kind));
    cJSON *names_arr = cJSON_AddArrayToObject(root, "names");
    for (int i = 0; names_arr != NULL && i < in->names_count; i++) {
        cJSON_AddItemToArray(names_arr, cJSON_CreateNumber((double) in->names[i]));
    }
    cJSON_AddNumberToObject(root, "checks", (double) in->checks);
    if (in->has_skip_after) {
        cJSON_AddNumberToObject(root, "skipAfter", (double) in->skip_after);
    }
    if (in->has_ask_clip) {
        cJSON_AddStringToObject(root, "askClip", in->ask_clip);
    }
    if (in->has_missing_clip) {
        cJSON_AddStringToObject(root, "missingClip", in->missing_clip);
    }
    return root;
}

/** Print one activity_set_activities as activity_set_activities_item_actions_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void activity_set_activities_item_actions_item_write(const activity_set_activities_item_actions_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "kind");
    gen_json_text(out, activity_set_activities_item_actions_item_kind_str(in->kind));
    gen_json_key(out, &first, "names");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->names_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        gen_json_int(out, (int64_t) in->names[i]);
    }
    gen_json_put(out, "]", 1);
    gen_json_key(out, &first, "checks");
    gen_json_int(out, (int64_t) in->checks);
    if (in->has_skip_after) {
        gen_json_key(out, &first, "skipAfter");
        gen_json_int(out, (int64_t) in->skip_after);
    }
    if (in->has_ask_clip) {
        gen_json_key(out, &first, "askClip");
        gen_json_text(out, in->ask_clip);
    }
    if (in->has_missing_clip) {
        gen_json_key(out, &first, "missingClip");
        gen_json_text(out, in->missing_clip);
    }
    gen_json_put(out, "}", 1);
}

typedef struct {
    char id[33];
    char text[129];
    char open_clip[9];
    char done_clip[9];
    activity_set_activities_item_actions_item_t actions[5];
    uint8_t actions_count;
    bool has_open_clip;
    bool has_done_clip;
} activity_set_activities_item_t;

/** Fill out from a parsed activity_set_activities object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool activity_set_activities_item_from_json(const cJSON *root, activity_set_activities_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "id");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->id)) { return false; }
        strcpy(out->id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "text");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->text)) { return false; }
        strcpy(out->text, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "openClip");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->open_clip)) { return false; }
        strcpy(out->open_clip, item->valuestring);
        out->has_open_clip = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "doneClip");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->done_clip)) { return false; }
        strcpy(out->done_clip, item->valuestring);
        out->has_done_clip = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "actions");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 5) { return false; }
        if (cJSON_GetArraySize(item) < 1) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!activity_set_activities_item_actions_item_from_json(el, &out->actions[out->actions_count])) { return false; }
            out->actions_count++;
        }
    }
    return true;
}

/** Build the JSON object of one activity_set_activities for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *activity_set_activities_item_to_json(const activity_set_activities_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "id", in->id);
    cJSON_AddStringToObject(root, "text", in->text);
    if (in->has_open_clip) {
        cJSON_AddStringToObject(root, "openClip", in->open_clip);
    }
    if (in->has_done_clip) {
        cJSON_AddStringToObject(root, "doneClip", in->done_clip);
    }
    cJSON *actions_arr = cJSON_AddArrayToObject(root, "actions");
    for (int i = 0; actions_arr != NULL && i < in->actions_count; i++) {
        cJSON_AddItemToArray(actions_arr, activity_set_activities_item_actions_item_to_json(&in->actions[i]));
    }
    return root;
}

/** Print one activity_set_activities as activity_set_activities_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void activity_set_activities_item_write(const activity_set_activities_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "id");
    gen_json_text(out, in->id);
    gen_json_key(out, &first, "text");
    gen_json_text(out, in->text);
    if (in->has_open_clip) {
        gen_json_key(out, &first, "openClip");
        gen_json_text(out, in->open_clip);
    }
    if (in->has_done_clip) {
        gen_json_key(out, &first, "doneClip");
        gen_json_text(out, in->done_clip);
    }
    gen_json_key(out, &first, "actions");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->actions_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        activity_set_activities_item_actions_item_write(&in->actions[i], out);
    }
    gen_json_put(out, "]", 1);
    gen_json_put(out, "}", 1);
}

typedef struct {
    uint32_t version;
    char names[16][32];
    uint8_t names_count;
    activity_set_lines_t lines;
    activity_set_activities_item_t activities[12];
    uint8_t activities_count;
} activity_set_t;

/** Fill out from a parsed activity_set object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool activity_set_from_json(const cJSON *root, activity_set_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "version");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 2147483647.0) { return false; }
        out->version = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "names");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 16) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!cJSON_IsString(el) || strlen(el->valuestring) >= sizeof(out->names[out->names_count])) { return false; }
            strcpy(out->names[out->names_count], el->valuestring);
            out->names_count++;
        }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "lines");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!activity_set_lines_from_json(item, &out->lines)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "activities");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 12) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!activity_set_activities_item_from_json(el, &out->activities[out->activities_count])) { return false; }
            out->activities_count++;
        }
    }
    return true;
}

/** Build the JSON object of one activity_set for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *activity_set_to_json(const activity_set_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "version", (double) in->version);
    cJSON *names_arr = cJSON_AddArrayToObject(root, "names");
    for (int i = 0; names_arr != NULL && i < in->names_count; i++) {
        cJSON_AddItemToArray(names_arr, cJSON_CreateString(in->names[i]));
    }
    cJSON_AddItemToObject(root, "lines", activity_set_lines_to_json(&in->lines));
    cJSON *activities_arr = cJSON_AddArrayToObject(root, "activities");
    for (int i = 0; activities_arr != NULL && i < in->activities_count; i++) {
        cJSON_AddItemToArray(activities_arr, activity_set_activities_item_to_json(&in->activities[i]));
    }
    return root;
}

/** Print one activity_set as activity_set_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void activity_set_write(const activity_set_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "version");
    gen_json_int(out, (int64_t) in->version);
    gen_json_key(out, &first, "names");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->names_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        gen_json_text(out, in->names[i]);
    }
    gen_json_put(out, "]", 1);
    gen_json_key(out, &first, "lines");
    activity_set_lines_write(&in->lines, out);
    gen_json_key(out, &first, "activities");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->activities_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        activity_set_activities_item_write(&in->activities[i], out);
    }
    gen_json_put(out, "]", 1);
    gen_json_put(out, "}", 1);
}

#define GEN_ACTIVITY_SET_TEXT_MAX_BYTES 10381 // no string escaped

typedef struct {
    char token[513];
    uint32_t expires_at;
} board_ticket_t;

/** Fill out from a parsed board_ticket object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool board_ticket_from_json(const cJSON *root, board_ticket_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "token");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->token)) { return false; }
        strcpy(out->token, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "expiresAt");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->expires_at = (uint32_t) item->valuedouble;
    }
    return true;
}

/** Build the JSON object of one board_ticket for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *board_ticket_to_json(const board_ticket_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "token", in->token);
    cJSON_AddNumberToObject(root, "expiresAt", (double) in->expires_at);
    return root;
}

/** Print one board_ticket as board_ticket_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void board_ticket_write(const board_ticket_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "token");
    gen_json_text(out, in->token);
    gen_json_key(out, &first, "expiresAt");
    gen_json_int(out, (int64_t) in->expires_at);
    gen_json_put(out, "}", 1);
}

#define GEN_BOARD_TICKET_TEXT_MAX_BYTES 547 // no string escaped

typedef enum {
    CAPTURE_MODE_PHOTO = 0,
    CAPTURE_MODE_DETECT = 1,
    CAPTURE_MODE_JOURNAL = 2,
    CAPTURE_MODE_SAMPLE = 3,
    CAPTURE_MODE_COUNT = 4,
} capture_mode_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *capture_mode_str(capture_mode_t v)
{
    switch (v) {
    case CAPTURE_MODE_PHOTO: return "PHOTO";
    case CAPTURE_MODE_DETECT: return "DETECT";
    case CAPTURE_MODE_JOURNAL: return "JOURNAL";
    case CAPTURE_MODE_SAMPLE: return "SAMPLE";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool capture_mode_parse(const char *s, capture_mode_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "PHOTO") == 0) { *out = CAPTURE_MODE_PHOTO; return true; }
    if (strcmp(s, "DETECT") == 0) { *out = CAPTURE_MODE_DETECT; return true; }
    if (strcmp(s, "JOURNAL") == 0) { *out = CAPTURE_MODE_JOURNAL; return true; }
    if (strcmp(s, "SAMPLE") == 0) { *out = CAPTURE_MODE_SAMPLE; return true; }
    return false;
}

typedef struct {
    char device_id[33];
    uint32_t boot;
    uint32_t capture_seq;
    capture_mode_t mode;
    uint32_t uptime_ms;
    uint32_t sent_boot;
    uint32_t sent_uptime_ms;
    bool late;
    uint32_t image_bytes;
    bool sent;
    bool saved;
    uint32_t note_ms;
    uint32_t note_bytes;
    uint32_t note_dropped;
    bool note_saved;
    int64_t utc_ms;
    char sample_id[37];
    bool has_utc_ms;
    bool has_sample_id;
} capture_t;

/** Fill out from a parsed capture object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool capture_from_json(const cJSON *root, capture_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "deviceId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->device_id)) { return false; }
        strcpy(out->device_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "boot");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->boot = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "captureSeq");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->capture_seq = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "mode");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !capture_mode_parse(item->valuestring, &out->mode)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "uptimeMs");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->uptime_ms = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "sentBoot");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->sent_boot = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "sentUptimeMs");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->sent_uptime_ms = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "late");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->late = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "imageBytes");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->image_bytes = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "sent");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->sent = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "saved");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->saved = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "noteMs");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->note_ms = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "noteBytes");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->note_bytes = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "noteDropped");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->note_dropped = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "noteSaved");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->note_saved = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "utcMs");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 9007199254740991.0) { return false; }
        out->utc_ms = (int64_t) item->valuedouble;
        out->has_utc_ms = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "sampleId");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->sample_id)) { return false; }
        strcpy(out->sample_id, item->valuestring);
        out->has_sample_id = true;
    }
    return true;
}

/** Build the JSON object of one capture for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *capture_to_json(const capture_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "deviceId", in->device_id);
    cJSON_AddNumberToObject(root, "boot", (double) in->boot);
    cJSON_AddNumberToObject(root, "captureSeq", (double) in->capture_seq);
    cJSON_AddStringToObject(root, "mode", capture_mode_str(in->mode));
    cJSON_AddNumberToObject(root, "uptimeMs", (double) in->uptime_ms);
    cJSON_AddNumberToObject(root, "sentBoot", (double) in->sent_boot);
    cJSON_AddNumberToObject(root, "sentUptimeMs", (double) in->sent_uptime_ms);
    cJSON_AddBoolToObject(root, "late", in->late);
    cJSON_AddNumberToObject(root, "imageBytes", (double) in->image_bytes);
    cJSON_AddBoolToObject(root, "sent", in->sent);
    cJSON_AddBoolToObject(root, "saved", in->saved);
    cJSON_AddNumberToObject(root, "noteMs", (double) in->note_ms);
    cJSON_AddNumberToObject(root, "noteBytes", (double) in->note_bytes);
    cJSON_AddNumberToObject(root, "noteDropped", (double) in->note_dropped);
    cJSON_AddBoolToObject(root, "noteSaved", in->note_saved);
    if (in->has_utc_ms) {
        cJSON_AddNumberToObject(root, "utcMs", (double) in->utc_ms);
    }
    if (in->has_sample_id) {
        cJSON_AddStringToObject(root, "sampleId", in->sample_id);
    }
    return root;
}

/** Print one capture as capture_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void capture_write(const capture_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "deviceId");
    gen_json_text(out, in->device_id);
    gen_json_key(out, &first, "boot");
    gen_json_int(out, (int64_t) in->boot);
    gen_json_key(out, &first, "captureSeq");
    gen_json_int(out, (int64_t) in->capture_seq);
    gen_json_key(out, &first, "mode");
    gen_json_text(out, capture_mode_str(in->mode));
    gen_json_key(out, &first, "uptimeMs");
    gen_json_int(out, (int64_t) in->uptime_ms);
    gen_json_key(out, &first, "sentBoot");
    gen_json_int(out, (int64_t) in->sent_boot);
    gen_json_key(out, &first, "sentUptimeMs");
    gen_json_int(out, (int64_t) in->sent_uptime_ms);
    gen_json_key(out, &first, "late");
    gen_json_bool(out, in->late);
    gen_json_key(out, &first, "imageBytes");
    gen_json_int(out, (int64_t) in->image_bytes);
    gen_json_key(out, &first, "sent");
    gen_json_bool(out, in->sent);
    gen_json_key(out, &first, "saved");
    gen_json_bool(out, in->saved);
    gen_json_key(out, &first, "noteMs");
    gen_json_int(out, (int64_t) in->note_ms);
    gen_json_key(out, &first, "noteBytes");
    gen_json_int(out, (int64_t) in->note_bytes);
    gen_json_key(out, &first, "noteDropped");
    gen_json_int(out, (int64_t) in->note_dropped);
    gen_json_key(out, &first, "noteSaved");
    gen_json_bool(out, in->note_saved);
    if (in->has_utc_ms) {
        gen_json_key(out, &first, "utcMs");
        gen_json_int(out, (int64_t) in->utc_ms);
    }
    if (in->has_sample_id) {
        gen_json_key(out, &first, "sampleId");
        gen_json_text(out, in->sample_id);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_CAPTURE_TEXT_MAX_BYTES 401 // no string escaped

typedef struct {
    char device_id[33];
} claim_ask_t;

/** Fill out from a parsed claim_ask object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool claim_ask_from_json(const cJSON *root, claim_ask_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "deviceId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->device_id)) { return false; }
        strcpy(out->device_id, item->valuestring);
    }
    return true;
}

/** Build the JSON object of one claim_ask for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *claim_ask_to_json(const claim_ask_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "deviceId", in->device_id);
    return root;
}

/** Print one claim_ask as claim_ask_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void claim_ask_write(const claim_ask_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "deviceId");
    gen_json_text(out, in->device_id);
    gen_json_put(out, "}", 1);
}

#define GEN_CLAIM_ASK_TEXT_MAX_BYTES 47 // no string escaped

typedef enum {
    CLAIM_OFFER_STATE_OFFERED = 0,
    CLAIM_OFFER_STATE_OWNED = 1,
    CLAIM_OFFER_STATE_COUNT = 2,
} claim_offer_state_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *claim_offer_state_str(claim_offer_state_t v)
{
    switch (v) {
    case CLAIM_OFFER_STATE_OFFERED: return "OFFERED";
    case CLAIM_OFFER_STATE_OWNED: return "OWNED";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool claim_offer_state_parse(const char *s, claim_offer_state_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "OFFERED") == 0) { *out = CLAIM_OFFER_STATE_OFFERED; return true; }
    if (strcmp(s, "OWNED") == 0) { *out = CLAIM_OFFER_STATE_OWNED; return true; }
    return false;
}

typedef struct {
    claim_offer_state_t state;
    char url[1021];
    uint32_t expires_in_s;
    bool has_url;
    bool has_expires_in_s;
} claim_offer_t;

/** Fill out from a parsed claim_offer object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool claim_offer_from_json(const cJSON *root, claim_offer_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "state");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !claim_offer_state_parse(item->valuestring, &out->state)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "url");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->url)) { return false; }
        strcpy(out->url, item->valuestring);
        out->has_url = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "expiresInS");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 604800.0) { return false; }
        out->expires_in_s = (uint32_t) item->valuedouble;
        out->has_expires_in_s = true;
    }
    return true;
}

/** Build the JSON object of one claim_offer for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *claim_offer_to_json(const claim_offer_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "state", claim_offer_state_str(in->state));
    if (in->has_url) {
        cJSON_AddStringToObject(root, "url", in->url);
    }
    if (in->has_expires_in_s) {
        cJSON_AddNumberToObject(root, "expiresInS", (double) in->expires_in_s);
    }
    return root;
}

/** Print one claim_offer as claim_offer_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void claim_offer_write(const claim_offer_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "state");
    gen_json_text(out, claim_offer_state_str(in->state));
    if (in->has_url) {
        gen_json_key(out, &first, "url");
        gen_json_text(out, in->url);
    }
    if (in->has_expires_in_s) {
        gen_json_key(out, &first, "expiresInS");
        gen_json_int(out, (int64_t) in->expires_in_s);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_CLAIM_OFFER_TEXT_MAX_BYTES 1068 // no string escaped

typedef struct {
    char device_id[33];
    char clip[9];
    uint16_t index;
} clip_ask_t;

/** Fill out from a parsed clip_ask object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool clip_ask_from_json(const cJSON *root, clip_ask_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "deviceId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->device_id)) { return false; }
        strcpy(out->device_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "clip");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->clip)) { return false; }
        strcpy(out->clip, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "index");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 65535.0) { return false; }
        out->index = (uint16_t) item->valuedouble;
    }
    return true;
}

/** Build the JSON object of one clip_ask for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *clip_ask_to_json(const clip_ask_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "deviceId", in->device_id);
    cJSON_AddStringToObject(root, "clip", in->clip);
    cJSON_AddNumberToObject(root, "index", (double) in->index);
    return root;
}

/** Print one clip_ask as clip_ask_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void clip_ask_write(const clip_ask_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "deviceId");
    gen_json_text(out, in->device_id);
    gen_json_key(out, &first, "clip");
    gen_json_text(out, in->clip);
    gen_json_key(out, &first, "index");
    gen_json_int(out, (int64_t) in->index);
    gen_json_put(out, "}", 1);
}

#define GEN_CLIP_ASK_TEXT_MAX_BYTES 79 // no string escaped

typedef struct {
    char id[33];
    char text[257];
    char response[33];
    char clip[9];
    bool has_response;
    bool has_clip;
} command_set_commands_item_t;

/** Fill out from a parsed command_set_commands object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool command_set_commands_item_from_json(const cJSON *root, command_set_commands_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "id");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->id)) { return false; }
        strcpy(out->id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "text");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->text)) { return false; }
        strcpy(out->text, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "response");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->response)) { return false; }
        strcpy(out->response, item->valuestring);
        out->has_response = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "clip");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->clip)) { return false; }
        strcpy(out->clip, item->valuestring);
        out->has_clip = true;
    }
    return true;
}

/** Build the JSON object of one command_set_commands for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *command_set_commands_item_to_json(const command_set_commands_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "id", in->id);
    cJSON_AddStringToObject(root, "text", in->text);
    if (in->has_response) {
        cJSON_AddStringToObject(root, "response", in->response);
    }
    if (in->has_clip) {
        cJSON_AddStringToObject(root, "clip", in->clip);
    }
    return root;
}

/** Print one command_set_commands as command_set_commands_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void command_set_commands_item_write(const command_set_commands_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "id");
    gen_json_text(out, in->id);
    gen_json_key(out, &first, "text");
    gen_json_text(out, in->text);
    if (in->has_response) {
        gen_json_key(out, &first, "response");
        gen_json_text(out, in->response);
    }
    if (in->has_clip) {
        gen_json_key(out, &first, "clip");
        gen_json_text(out, in->clip);
    }
    gen_json_put(out, "}", 1);
}

typedef struct {
    uint32_t version;
    command_set_commands_item_t commands[64];
    uint8_t commands_count;
} command_set_t;

/** Fill out from a parsed command_set object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool command_set_from_json(const cJSON *root, command_set_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "version");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 2147483647.0) { return false; }
        out->version = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "commands");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 64) { return false; }
        if (cJSON_GetArraySize(item) < 1) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!command_set_commands_item_from_json(el, &out->commands[out->commands_count])) { return false; }
            out->commands_count++;
        }
    }
    return true;
}

/** Build the JSON object of one command_set for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *command_set_to_json(const command_set_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "version", (double) in->version);
    cJSON *commands_arr = cJSON_AddArrayToObject(root, "commands");
    for (int i = 0; commands_arr != NULL && i < in->commands_count; i++) {
        cJSON_AddItemToArray(commands_arr, command_set_commands_item_to_json(&in->commands[i]));
    }
    return root;
}

/** Print one command_set as command_set_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void command_set_write(const command_set_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "version");
    gen_json_int(out, (int64_t) in->version);
    gen_json_key(out, &first, "commands");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->commands_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        command_set_commands_item_write(&in->commands[i], out);
    }
    gen_json_put(out, "]", 1);
    gen_json_put(out, "}", 1);
}

#define GEN_COMMAND_SET_TEXT_MAX_BYTES 23843 // no string escaped

typedef struct {
    char name[32];
    uint16_t score_permille;
    uint16_t x1;
    uint16_t y1;
    uint16_t x2;
    uint16_t y2;
} detections_boxes_item_t;

/** Fill out from a parsed detections_boxes object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool detections_boxes_item_from_json(const cJSON *root, detections_boxes_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "name");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->name)) { return false; }
        strcpy(out->name, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "scorePermille");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 1000.0) { return false; }
        out->score_permille = (uint16_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "x1");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 65535.0) { return false; }
        out->x1 = (uint16_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "y1");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 65535.0) { return false; }
        out->y1 = (uint16_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "x2");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 65535.0) { return false; }
        out->x2 = (uint16_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "y2");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 65535.0) { return false; }
        out->y2 = (uint16_t) item->valuedouble;
    }
    return true;
}

/** Build the JSON object of one detections_boxes for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *detections_boxes_item_to_json(const detections_boxes_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "name", in->name);
    cJSON_AddNumberToObject(root, "scorePermille", (double) in->score_permille);
    cJSON_AddNumberToObject(root, "x1", (double) in->x1);
    cJSON_AddNumberToObject(root, "y1", (double) in->y1);
    cJSON_AddNumberToObject(root, "x2", (double) in->x2);
    cJSON_AddNumberToObject(root, "y2", (double) in->y2);
    return root;
}

/** Print one detections_boxes as detections_boxes_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void detections_boxes_item_write(const detections_boxes_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "name");
    gen_json_text(out, in->name);
    gen_json_key(out, &first, "scorePermille");
    gen_json_int(out, (int64_t) in->score_permille);
    gen_json_key(out, &first, "x1");
    gen_json_int(out, (int64_t) in->x1);
    gen_json_key(out, &first, "y1");
    gen_json_int(out, (int64_t) in->y1);
    gen_json_key(out, &first, "x2");
    gen_json_int(out, (int64_t) in->x2);
    gen_json_key(out, &first, "y2");
    gen_json_int(out, (int64_t) in->y2);
    gen_json_put(out, "}", 1);
}

typedef struct {
    char device_id[33];
    uint32_t boot;
    uint32_t capture_seq;
    uint16_t width;
    uint16_t height;
    uint32_t detect_ms;
    detections_boxes_item_t boxes[32];
    uint8_t boxes_count;
} detections_t;

/** Fill out from a parsed detections object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool detections_from_json(const cJSON *root, detections_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "deviceId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->device_id)) { return false; }
        strcpy(out->device_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "boot");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->boot = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "captureSeq");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->capture_seq = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "width");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 65535.0) { return false; }
        out->width = (uint16_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "height");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 65535.0) { return false; }
        out->height = (uint16_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "detectMs");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->detect_ms = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "boxes");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 32) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!detections_boxes_item_from_json(el, &out->boxes[out->boxes_count])) { return false; }
            out->boxes_count++;
        }
    }
    return true;
}

/** Build the JSON object of one detections for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *detections_to_json(const detections_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "deviceId", in->device_id);
    cJSON_AddNumberToObject(root, "boot", (double) in->boot);
    cJSON_AddNumberToObject(root, "captureSeq", (double) in->capture_seq);
    cJSON_AddNumberToObject(root, "width", (double) in->width);
    cJSON_AddNumberToObject(root, "height", (double) in->height);
    cJSON_AddNumberToObject(root, "detectMs", (double) in->detect_ms);
    cJSON *boxes_arr = cJSON_AddArrayToObject(root, "boxes");
    for (int i = 0; boxes_arr != NULL && i < in->boxes_count; i++) {
        cJSON_AddItemToArray(boxes_arr, detections_boxes_item_to_json(&in->boxes[i]));
    }
    return root;
}

/** Print one detections as detections_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void detections_write(const detections_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "deviceId");
    gen_json_text(out, in->device_id);
    gen_json_key(out, &first, "boot");
    gen_json_int(out, (int64_t) in->boot);
    gen_json_key(out, &first, "captureSeq");
    gen_json_int(out, (int64_t) in->capture_seq);
    gen_json_key(out, &first, "width");
    gen_json_int(out, (int64_t) in->width);
    gen_json_key(out, &first, "height");
    gen_json_int(out, (int64_t) in->height);
    gen_json_key(out, &first, "detectMs");
    gen_json_int(out, (int64_t) in->detect_ms);
    gen_json_key(out, &first, "boxes");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->boxes_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        detections_boxes_item_write(&in->boxes[i], out);
    }
    gen_json_put(out, "]", 1);
    gen_json_put(out, "}", 1);
}

#define GEN_DETECTIONS_TEXT_MAX_BYTES 3606 // no string escaped

typedef enum {
    DEVICE_CMD_OP_SET_CONFIG = 0,
    DEVICE_CMD_OP_SET_STREAM = 1,
    DEVICE_CMD_OP_SPEAK = 2,
    DEVICE_CMD_OP_CALIBRATE = 3,
    DEVICE_CMD_OP_REBOOT = 4,
    DEVICE_CMD_OP_SPEAKER_ENROL = 5,
    DEVICE_CMD_OP_SPEAKER_ENROL_CANCEL = 6,
    DEVICE_CMD_OP_CAPTURE = 7,
    DEVICE_CMD_OP_SET_TIME = 8,
    DEVICE_CMD_OP_WIFI_SCAN = 9,
    DEVICE_CMD_OP_WIFI_JOIN = 10,
    DEVICE_CMD_OP_WIFI_FORGET = 11,
    DEVICE_CMD_OP_NAV_LOG = 12,
    DEVICE_CMD_OP_START_ACTIVITY = 13,
    DEVICE_CMD_OP_COUNT = 14,
} device_cmd_op_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *device_cmd_op_str(device_cmd_op_t v)
{
    switch (v) {
    case DEVICE_CMD_OP_SET_CONFIG: return "SET_CONFIG";
    case DEVICE_CMD_OP_SET_STREAM: return "SET_STREAM";
    case DEVICE_CMD_OP_SPEAK: return "SPEAK";
    case DEVICE_CMD_OP_CALIBRATE: return "CALIBRATE";
    case DEVICE_CMD_OP_REBOOT: return "REBOOT";
    case DEVICE_CMD_OP_SPEAKER_ENROL: return "SPEAKER_ENROL";
    case DEVICE_CMD_OP_SPEAKER_ENROL_CANCEL: return "SPEAKER_ENROL_CANCEL";
    case DEVICE_CMD_OP_CAPTURE: return "CAPTURE";
    case DEVICE_CMD_OP_SET_TIME: return "SET_TIME";
    case DEVICE_CMD_OP_WIFI_SCAN: return "WIFI_SCAN";
    case DEVICE_CMD_OP_WIFI_JOIN: return "WIFI_JOIN";
    case DEVICE_CMD_OP_WIFI_FORGET: return "WIFI_FORGET";
    case DEVICE_CMD_OP_NAV_LOG: return "NAV_LOG";
    case DEVICE_CMD_OP_START_ACTIVITY: return "START_ACTIVITY";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool device_cmd_op_parse(const char *s, device_cmd_op_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "SET_CONFIG") == 0) { *out = DEVICE_CMD_OP_SET_CONFIG; return true; }
    if (strcmp(s, "SET_STREAM") == 0) { *out = DEVICE_CMD_OP_SET_STREAM; return true; }
    if (strcmp(s, "SPEAK") == 0) { *out = DEVICE_CMD_OP_SPEAK; return true; }
    if (strcmp(s, "CALIBRATE") == 0) { *out = DEVICE_CMD_OP_CALIBRATE; return true; }
    if (strcmp(s, "REBOOT") == 0) { *out = DEVICE_CMD_OP_REBOOT; return true; }
    if (strcmp(s, "SPEAKER_ENROL") == 0) { *out = DEVICE_CMD_OP_SPEAKER_ENROL; return true; }
    if (strcmp(s, "SPEAKER_ENROL_CANCEL") == 0) { *out = DEVICE_CMD_OP_SPEAKER_ENROL_CANCEL; return true; }
    if (strcmp(s, "CAPTURE") == 0) { *out = DEVICE_CMD_OP_CAPTURE; return true; }
    if (strcmp(s, "SET_TIME") == 0) { *out = DEVICE_CMD_OP_SET_TIME; return true; }
    if (strcmp(s, "WIFI_SCAN") == 0) { *out = DEVICE_CMD_OP_WIFI_SCAN; return true; }
    if (strcmp(s, "WIFI_JOIN") == 0) { *out = DEVICE_CMD_OP_WIFI_JOIN; return true; }
    if (strcmp(s, "WIFI_FORGET") == 0) { *out = DEVICE_CMD_OP_WIFI_FORGET; return true; }
    if (strcmp(s, "NAV_LOG") == 0) { *out = DEVICE_CMD_OP_NAV_LOG; return true; }
    if (strcmp(s, "START_ACTIVITY") == 0) { *out = DEVICE_CMD_OP_START_ACTIVITY; return true; }
    return false;
}

typedef struct {
    uint8_t mode;
    char host[65];
    uint16_t port;
    uint16_t duration_s;
    bool has_host;
    bool has_port;
    bool has_duration_s;
} device_cmd_stream_t;

/** Fill out from a parsed device_cmd_stream object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool device_cmd_stream_from_json(const cJSON *root, device_cmd_stream_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "mode");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4.0) { return false; }
        out->mode = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "host");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->host)) { return false; }
        strcpy(out->host, item->valuestring);
        out->has_host = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "port");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 65535.0) { return false; }
        out->port = (uint16_t) item->valuedouble;
        out->has_port = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "durationS");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 3600.0) { return false; }
        out->duration_s = (uint16_t) item->valuedouble;
        out->has_duration_s = true;
    }
    return true;
}

/** Build the JSON object of one device_cmd_stream for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *device_cmd_stream_to_json(const device_cmd_stream_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "mode", (double) in->mode);
    if (in->has_host) {
        cJSON_AddStringToObject(root, "host", in->host);
    }
    if (in->has_port) {
        cJSON_AddNumberToObject(root, "port", (double) in->port);
    }
    if (in->has_duration_s) {
        cJSON_AddNumberToObject(root, "durationS", (double) in->duration_s);
    }
    return root;
}

/** Print one device_cmd_stream as device_cmd_stream_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void device_cmd_stream_write(const device_cmd_stream_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "mode");
    gen_json_int(out, (int64_t) in->mode);
    if (in->has_host) {
        gen_json_key(out, &first, "host");
        gen_json_text(out, in->host);
    }
    if (in->has_port) {
        gen_json_key(out, &first, "port");
        gen_json_int(out, (int64_t) in->port);
    }
    if (in->has_duration_s) {
        gen_json_key(out, &first, "durationS");
        gen_json_int(out, (int64_t) in->duration_s);
    }
    gen_json_put(out, "}", 1);
}

typedef enum {
    DEVICE_CMD_CAPTURE_MODE_PHOTO = 0,
    DEVICE_CMD_CAPTURE_MODE_PREVIEW = 1,
    DEVICE_CMD_CAPTURE_MODE_JOURNAL = 2,
    DEVICE_CMD_CAPTURE_MODE_COUNT = 3,
} device_cmd_capture_mode_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *device_cmd_capture_mode_str(device_cmd_capture_mode_t v)
{
    switch (v) {
    case DEVICE_CMD_CAPTURE_MODE_PHOTO: return "PHOTO";
    case DEVICE_CMD_CAPTURE_MODE_PREVIEW: return "PREVIEW";
    case DEVICE_CMD_CAPTURE_MODE_JOURNAL: return "JOURNAL";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool device_cmd_capture_mode_parse(const char *s, device_cmd_capture_mode_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "PHOTO") == 0) { *out = DEVICE_CMD_CAPTURE_MODE_PHOTO; return true; }
    if (strcmp(s, "PREVIEW") == 0) { *out = DEVICE_CMD_CAPTURE_MODE_PREVIEW; return true; }
    if (strcmp(s, "JOURNAL") == 0) { *out = DEVICE_CMD_CAPTURE_MODE_JOURNAL; return true; }
    return false;
}

typedef struct {
    device_cmd_op_t op;
    char request_id[17];
    char key[32];
    int32_t value;
    device_cmd_stream_t stream;
    char text[513];
    char speaker_id[10];
    device_cmd_capture_mode_t capture_mode;
    int64_t utc_ms;
    char ssid[129];
    char password[65];
    uint16_t nav_log_s;
    char activity_id[33];
    bool has_request_id;
    bool has_key;
    bool has_value;
    bool has_stream;
    bool has_text;
    bool has_speaker_id;
    bool has_capture_mode;
    bool has_utc_ms;
    bool has_ssid;
    bool has_password;
    bool has_nav_log_s;
    bool has_activity_id;
} device_cmd_t;

/** Fill out from a parsed device_cmd object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool device_cmd_from_json(const cJSON *root, device_cmd_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "op");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !device_cmd_op_parse(item->valuestring, &out->op)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "requestId");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->request_id)) { return false; }
        strcpy(out->request_id, item->valuestring);
        out->has_request_id = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "key");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->key)) { return false; }
        strcpy(out->key, item->valuestring);
        out->has_key = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "value");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -2147483648.0 || item->valuedouble > 2147483647.0) { return false; }
        out->value = (int32_t) item->valuedouble;
        out->has_value = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "stream");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!device_cmd_stream_from_json(item, &out->stream)) { return false; }
        out->has_stream = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "text");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->text)) { return false; }
        strcpy(out->text, item->valuestring);
        out->has_text = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "speakerId");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->speaker_id)) { return false; }
        strcpy(out->speaker_id, item->valuestring);
        out->has_speaker_id = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "captureMode");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !device_cmd_capture_mode_parse(item->valuestring, &out->capture_mode)) { return false; }
        out->has_capture_mode = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "utcMs");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 9007199254740991.0) { return false; }
        out->utc_ms = (int64_t) item->valuedouble;
        out->has_utc_ms = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "ssid");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->ssid)) { return false; }
        strcpy(out->ssid, item->valuestring);
        out->has_ssid = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "password");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->password)) { return false; }
        strcpy(out->password, item->valuestring);
        out->has_password = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "navLogS");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 7200.0) { return false; }
        out->nav_log_s = (uint16_t) item->valuedouble;
        out->has_nav_log_s = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "activityId");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->activity_id)) { return false; }
        strcpy(out->activity_id, item->valuestring);
        out->has_activity_id = true;
    }
    return true;
}

/** Build the JSON object of one device_cmd for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *device_cmd_to_json(const device_cmd_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "op", device_cmd_op_str(in->op));
    if (in->has_request_id) {
        cJSON_AddStringToObject(root, "requestId", in->request_id);
    }
    if (in->has_key) {
        cJSON_AddStringToObject(root, "key", in->key);
    }
    if (in->has_value) {
        cJSON_AddNumberToObject(root, "value", (double) in->value);
    }
    if (in->has_stream) {
        cJSON_AddItemToObject(root, "stream", device_cmd_stream_to_json(&in->stream));
    }
    if (in->has_text) {
        cJSON_AddStringToObject(root, "text", in->text);
    }
    if (in->has_speaker_id) {
        cJSON_AddStringToObject(root, "speakerId", in->speaker_id);
    }
    if (in->has_capture_mode) {
        cJSON_AddStringToObject(root, "captureMode", device_cmd_capture_mode_str(in->capture_mode));
    }
    if (in->has_utc_ms) {
        cJSON_AddNumberToObject(root, "utcMs", (double) in->utc_ms);
    }
    if (in->has_ssid) {
        cJSON_AddStringToObject(root, "ssid", in->ssid);
    }
    if (in->has_password) {
        cJSON_AddStringToObject(root, "password", in->password);
    }
    if (in->has_nav_log_s) {
        cJSON_AddNumberToObject(root, "navLogS", (double) in->nav_log_s);
    }
    if (in->has_activity_id) {
        cJSON_AddStringToObject(root, "activityId", in->activity_id);
    }
    return root;
}

/** Print one device_cmd as device_cmd_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void device_cmd_write(const device_cmd_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "op");
    gen_json_text(out, device_cmd_op_str(in->op));
    if (in->has_request_id) {
        gen_json_key(out, &first, "requestId");
        gen_json_text(out, in->request_id);
    }
    if (in->has_key) {
        gen_json_key(out, &first, "key");
        gen_json_text(out, in->key);
    }
    if (in->has_value) {
        gen_json_key(out, &first, "value");
        gen_json_int(out, (int64_t) in->value);
    }
    if (in->has_stream) {
        gen_json_key(out, &first, "stream");
        device_cmd_stream_write(&in->stream, out);
    }
    if (in->has_text) {
        gen_json_key(out, &first, "text");
        gen_json_text(out, in->text);
    }
    if (in->has_speaker_id) {
        gen_json_key(out, &first, "speakerId");
        gen_json_text(out, in->speaker_id);
    }
    if (in->has_capture_mode) {
        gen_json_key(out, &first, "captureMode");
        gen_json_text(out, device_cmd_capture_mode_str(in->capture_mode));
    }
    if (in->has_utc_ms) {
        gen_json_key(out, &first, "utcMs");
        gen_json_int(out, (int64_t) in->utc_ms);
    }
    if (in->has_ssid) {
        gen_json_key(out, &first, "ssid");
        gen_json_text(out, in->ssid);
    }
    if (in->has_password) {
        gen_json_key(out, &first, "password");
        gen_json_text(out, in->password);
    }
    if (in->has_nav_log_s) {
        gen_json_key(out, &first, "navLogS");
        gen_json_int(out, (int64_t) in->nav_log_s);
    }
    if (in->has_activity_id) {
        gen_json_key(out, &first, "activityId");
        gen_json_text(out, in->activity_id);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_DEVICE_CMD_TEXT_MAX_BYTES 1118 // no string escaped

typedef struct {
    uint32_t version;
    char passages[3][1601];
    uint8_t passages_count;
} enrol_text_t;

/** Fill out from a parsed enrol_text object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool enrol_text_from_json(const cJSON *root, enrol_text_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "version");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 4294967295.0) { return false; }
        out->version = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "passages");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 3) { return false; }
        if (cJSON_GetArraySize(item) < 1) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!cJSON_IsString(el) || strlen(el->valuestring) >= sizeof(out->passages[out->passages_count])) { return false; }
            strcpy(out->passages[out->passages_count], el->valuestring);
            out->passages_count++;
        }
    }
    return true;
}

/** Build the JSON object of one enrol_text for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *enrol_text_to_json(const enrol_text_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "version", (double) in->version);
    cJSON *passages_arr = cJSON_AddArrayToObject(root, "passages");
    for (int i = 0; passages_arr != NULL && i < in->passages_count; i++) {
        cJSON_AddItemToArray(passages_arr, cJSON_CreateString(in->passages[i]));
    }
    return root;
}

/** Print one enrol_text as enrol_text_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void enrol_text_write(const enrol_text_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "version");
    gen_json_int(out, (int64_t) in->version);
    gen_json_key(out, &first, "passages");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->passages_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        gen_json_text(out, in->passages[i]);
    }
    gen_json_put(out, "]", 1);
    gen_json_put(out, "}", 1);
}

#define GEN_ENROL_TEXT_TEXT_MAX_BYTES 4844 // no string escaped

typedef enum {
    ENTRY_END_DONE = 0,
    ENTRY_END_STOPPED = 1,
    ENTRY_END_TIMEOUT = 2,
    ENTRY_END_COUNT = 3,
} entry_end_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *entry_end_str(entry_end_t v)
{
    switch (v) {
    case ENTRY_END_DONE: return "DONE";
    case ENTRY_END_STOPPED: return "STOPPED";
    case ENTRY_END_TIMEOUT: return "TIMEOUT";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool entry_end_parse(const char *s, entry_end_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "DONE") == 0) { *out = ENTRY_END_DONE; return true; }
    if (strcmp(s, "STOPPED") == 0) { *out = ENTRY_END_STOPPED; return true; }
    if (strcmp(s, "TIMEOUT") == 0) { *out = ENTRY_END_TIMEOUT; return true; }
    return false;
}

typedef struct {
    char activity_id[33];
    uint32_t version;
    uint32_t started_ms;
    uint8_t step;
    uint8_t attempt;
    entry_end_t end;
    bool has_end;
} entry_t;

/** Fill out from a parsed entry object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool entry_from_json(const cJSON *root, entry_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "activityId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->activity_id)) { return false; }
        strcpy(out->activity_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "version");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 2147483647.0) { return false; }
        out->version = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "startedMs");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->started_ms = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "step");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 5.0) { return false; }
        out->step = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "attempt");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 255.0) { return false; }
        out->attempt = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "end");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !entry_end_parse(item->valuestring, &out->end)) { return false; }
        out->has_end = true;
    }
    return true;
}

/** Build the JSON object of one entry for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *entry_to_json(const entry_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "activityId", in->activity_id);
    cJSON_AddNumberToObject(root, "version", (double) in->version);
    cJSON_AddNumberToObject(root, "startedMs", (double) in->started_ms);
    cJSON_AddNumberToObject(root, "step", (double) in->step);
    cJSON_AddNumberToObject(root, "attempt", (double) in->attempt);
    if (in->has_end) {
        cJSON_AddStringToObject(root, "end", entry_end_str(in->end));
    }
    return root;
}

/** Print one entry as entry_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void entry_write(const entry_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "activityId");
    gen_json_text(out, in->activity_id);
    gen_json_key(out, &first, "version");
    gen_json_int(out, (int64_t) in->version);
    gen_json_key(out, &first, "startedMs");
    gen_json_int(out, (int64_t) in->started_ms);
    gen_json_key(out, &first, "step");
    gen_json_int(out, (int64_t) in->step);
    gen_json_key(out, &first, "attempt");
    gen_json_int(out, (int64_t) in->attempt);
    if (in->has_end) {
        gen_json_key(out, &first, "end");
        gen_json_text(out, entry_end_str(in->end));
    }
    gen_json_put(out, "}", 1);
}

#define GEN_ENTRY_TEXT_MAX_BYTES 132 // no string escaped

typedef enum {
    EVENT_KIND_WAKE = 0,
    EVENT_KIND_COMMAND = 1,
    EVENT_KIND_REJECT = 2,
    EVENT_KIND_ERROR = 3,
    EVENT_KIND_CAPTURE = 4,
    EVENT_KIND_CONFIG = 5,
    EVENT_KIND_COUNT = 6,
} event_kind_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *event_kind_str(event_kind_t v)
{
    switch (v) {
    case EVENT_KIND_WAKE: return "WAKE";
    case EVENT_KIND_COMMAND: return "COMMAND";
    case EVENT_KIND_REJECT: return "REJECT";
    case EVENT_KIND_ERROR: return "ERROR";
    case EVENT_KIND_CAPTURE: return "CAPTURE";
    case EVENT_KIND_CONFIG: return "CONFIG";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool event_kind_parse(const char *s, event_kind_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "WAKE") == 0) { *out = EVENT_KIND_WAKE; return true; }
    if (strcmp(s, "COMMAND") == 0) { *out = EVENT_KIND_COMMAND; return true; }
    if (strcmp(s, "REJECT") == 0) { *out = EVENT_KIND_REJECT; return true; }
    if (strcmp(s, "ERROR") == 0) { *out = EVENT_KIND_ERROR; return true; }
    if (strcmp(s, "CAPTURE") == 0) { *out = EVENT_KIND_CAPTURE; return true; }
    if (strcmp(s, "CONFIG") == 0) { *out = EVENT_KIND_CONFIG; return true; }
    return false;
}

typedef struct {
    char device_id[33];
    uint32_t seq;
    event_kind_t kind;
    uint16_t score_permille;
    uint16_t margin_permille;
    char command_id[33];
    char code[33];
    int16_t doa_deg;
    int16_t speaker_permille;
    char speaker_id[10];
    uint8_t enrol_count;
    uint32_t boot;
    uint32_t capture_seq;
    uint32_t image_bytes;
    bool saved;
    uint32_t ts;
    bool has_score_permille;
    bool has_margin_permille;
    bool has_command_id;
    bool has_code;
    bool has_doa_deg;
    bool has_speaker_permille;
    bool has_speaker_id;
    bool has_enrol_count;
    bool has_boot;
    bool has_capture_seq;
    bool has_image_bytes;
    bool has_saved;
    bool has_ts;
} event_t;

/** Fill out from a parsed event object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool event_from_json(const cJSON *root, event_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "deviceId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->device_id)) { return false; }
        strcpy(out->device_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "seq");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->seq = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "kind");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !event_kind_parse(item->valuestring, &out->kind)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "scorePermille");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 1000.0) { return false; }
        out->score_permille = (uint16_t) item->valuedouble;
        out->has_score_permille = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "marginPermille");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 1000.0) { return false; }
        out->margin_permille = (uint16_t) item->valuedouble;
        out->has_margin_permille = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "commandId");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->command_id)) { return false; }
        strcpy(out->command_id, item->valuestring);
        out->has_command_id = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "code");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->code)) { return false; }
        strcpy(out->code, item->valuestring);
        out->has_code = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "doaDeg");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -1.0 || item->valuedouble > 180.0) { return false; }
        out->doa_deg = (int16_t) item->valuedouble;
        out->has_doa_deg = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "speakerPermille");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -1000.0 || item->valuedouble > 1000.0) { return false; }
        out->speaker_permille = (int16_t) item->valuedouble;
        out->has_speaker_permille = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "speakerId");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->speaker_id)) { return false; }
        strcpy(out->speaker_id, item->valuestring);
        out->has_speaker_id = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "enrolCount");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 255.0) { return false; }
        out->enrol_count = (uint8_t) item->valuedouble;
        out->has_enrol_count = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "boot");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->boot = (uint32_t) item->valuedouble;
        out->has_boot = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "captureSeq");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->capture_seq = (uint32_t) item->valuedouble;
        out->has_capture_seq = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "imageBytes");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->image_bytes = (uint32_t) item->valuedouble;
        out->has_image_bytes = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "saved");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->saved = cJSON_IsTrue(item);
        out->has_saved = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "ts");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->ts = (uint32_t) item->valuedouble;
        out->has_ts = true;
    }
    return true;
}

/** Build the JSON object of one event for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *event_to_json(const event_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "deviceId", in->device_id);
    cJSON_AddNumberToObject(root, "seq", (double) in->seq);
    cJSON_AddStringToObject(root, "kind", event_kind_str(in->kind));
    if (in->has_score_permille) {
        cJSON_AddNumberToObject(root, "scorePermille", (double) in->score_permille);
    }
    if (in->has_margin_permille) {
        cJSON_AddNumberToObject(root, "marginPermille", (double) in->margin_permille);
    }
    if (in->has_command_id) {
        cJSON_AddStringToObject(root, "commandId", in->command_id);
    }
    if (in->has_code) {
        cJSON_AddStringToObject(root, "code", in->code);
    }
    if (in->has_doa_deg) {
        cJSON_AddNumberToObject(root, "doaDeg", (double) in->doa_deg);
    }
    if (in->has_speaker_permille) {
        cJSON_AddNumberToObject(root, "speakerPermille", (double) in->speaker_permille);
    }
    if (in->has_speaker_id) {
        cJSON_AddStringToObject(root, "speakerId", in->speaker_id);
    }
    if (in->has_enrol_count) {
        cJSON_AddNumberToObject(root, "enrolCount", (double) in->enrol_count);
    }
    if (in->has_boot) {
        cJSON_AddNumberToObject(root, "boot", (double) in->boot);
    }
    if (in->has_capture_seq) {
        cJSON_AddNumberToObject(root, "captureSeq", (double) in->capture_seq);
    }
    if (in->has_image_bytes) {
        cJSON_AddNumberToObject(root, "imageBytes", (double) in->image_bytes);
    }
    if (in->has_saved) {
        cJSON_AddBoolToObject(root, "saved", in->saved);
    }
    if (in->has_ts) {
        cJSON_AddNumberToObject(root, "ts", (double) in->ts);
    }
    return root;
}

/** Print one event as event_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void event_write(const event_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "deviceId");
    gen_json_text(out, in->device_id);
    gen_json_key(out, &first, "seq");
    gen_json_int(out, (int64_t) in->seq);
    gen_json_key(out, &first, "kind");
    gen_json_text(out, event_kind_str(in->kind));
    if (in->has_score_permille) {
        gen_json_key(out, &first, "scorePermille");
        gen_json_int(out, (int64_t) in->score_permille);
    }
    if (in->has_margin_permille) {
        gen_json_key(out, &first, "marginPermille");
        gen_json_int(out, (int64_t) in->margin_permille);
    }
    if (in->has_command_id) {
        gen_json_key(out, &first, "commandId");
        gen_json_text(out, in->command_id);
    }
    if (in->has_code) {
        gen_json_key(out, &first, "code");
        gen_json_text(out, in->code);
    }
    if (in->has_doa_deg) {
        gen_json_key(out, &first, "doaDeg");
        gen_json_int(out, (int64_t) in->doa_deg);
    }
    if (in->has_speaker_permille) {
        gen_json_key(out, &first, "speakerPermille");
        gen_json_int(out, (int64_t) in->speaker_permille);
    }
    if (in->has_speaker_id) {
        gen_json_key(out, &first, "speakerId");
        gen_json_text(out, in->speaker_id);
    }
    if (in->has_enrol_count) {
        gen_json_key(out, &first, "enrolCount");
        gen_json_int(out, (int64_t) in->enrol_count);
    }
    if (in->has_boot) {
        gen_json_key(out, &first, "boot");
        gen_json_int(out, (int64_t) in->boot);
    }
    if (in->has_capture_seq) {
        gen_json_key(out, &first, "captureSeq");
        gen_json_int(out, (int64_t) in->capture_seq);
    }
    if (in->has_image_bytes) {
        gen_json_key(out, &first, "imageBytes");
        gen_json_int(out, (int64_t) in->image_bytes);
    }
    if (in->has_saved) {
        gen_json_key(out, &first, "saved");
        gen_json_bool(out, in->saved);
    }
    if (in->has_ts) {
        gen_json_key(out, &first, "ts");
        gen_json_int(out, (int64_t) in->ts);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_EVENT_TEXT_MAX_BYTES 387 // no string escaped

typedef struct {
    char kind[13];
    char model[21];
    uint8_t count;
    bool up;
} hardware_parts_item_t;

/** Fill out from a parsed hardware_parts object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool hardware_parts_item_from_json(const cJSON *root, hardware_parts_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "kind");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->kind)) { return false; }
        strcpy(out->kind, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "model");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->model)) { return false; }
        strcpy(out->model, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "count");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 8.0) { return false; }
        out->count = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "up");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->up = cJSON_IsTrue(item);
    }
    return true;
}

/** Build the JSON object of one hardware_parts for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *hardware_parts_item_to_json(const hardware_parts_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "kind", in->kind);
    cJSON_AddStringToObject(root, "model", in->model);
    cJSON_AddNumberToObject(root, "count", (double) in->count);
    cJSON_AddBoolToObject(root, "up", in->up);
    return root;
}

/** Print one hardware_parts as hardware_parts_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void hardware_parts_item_write(const hardware_parts_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "kind");
    gen_json_text(out, in->kind);
    gen_json_key(out, &first, "model");
    gen_json_text(out, in->model);
    gen_json_key(out, &first, "count");
    gen_json_int(out, (int64_t) in->count);
    gen_json_key(out, &first, "up");
    gen_json_bool(out, in->up);
    gen_json_put(out, "}", 1);
}

typedef struct {
    char name[13];
    uint8_t gpio;
    char part[13];
} hardware_pins_item_t;

/** Fill out from a parsed hardware_pins object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool hardware_pins_item_from_json(const cJSON *root, hardware_pins_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "name");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->name)) { return false; }
        strcpy(out->name, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "gpio");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 63.0) { return false; }
        out->gpio = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "part");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->part)) { return false; }
        strcpy(out->part, item->valuestring);
    }
    return true;
}

/** Build the JSON object of one hardware_pins for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *hardware_pins_item_to_json(const hardware_pins_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "name", in->name);
    cJSON_AddNumberToObject(root, "gpio", (double) in->gpio);
    cJSON_AddStringToObject(root, "part", in->part);
    return root;
}

/** Print one hardware_pins as hardware_pins_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void hardware_pins_item_write(const hardware_pins_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "name");
    gen_json_text(out, in->name);
    gen_json_key(out, &first, "gpio");
    gen_json_int(out, (int64_t) in->gpio);
    gen_json_key(out, &first, "part");
    gen_json_text(out, in->part);
    gen_json_put(out, "}", 1);
}

typedef struct {
    char device_id[33];
    char chip[14];
    char board[2];
    uint32_t flash_bytes;
    uint32_t psram_bytes;
    hardware_parts_item_t parts[16];
    uint8_t parts_count;
    hardware_pins_item_t pins[40];
    uint8_t pins_count;
    bool has_flash_bytes;
    bool has_psram_bytes;
} hardware_t;

/** Fill out from a parsed hardware object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool hardware_from_json(const cJSON *root, hardware_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "deviceId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->device_id)) { return false; }
        strcpy(out->device_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "chip");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->chip)) { return false; }
        strcpy(out->chip, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "board");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->board)) { return false; }
        strcpy(out->board, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "flashBytes");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->flash_bytes = (uint32_t) item->valuedouble;
        out->has_flash_bytes = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "psramBytes");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->psram_bytes = (uint32_t) item->valuedouble;
        out->has_psram_bytes = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "parts");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 16) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!hardware_parts_item_from_json(el, &out->parts[out->parts_count])) { return false; }
            out->parts_count++;
        }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "pins");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 40) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!hardware_pins_item_from_json(el, &out->pins[out->pins_count])) { return false; }
            out->pins_count++;
        }
    }
    return true;
}

/** Build the JSON object of one hardware for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *hardware_to_json(const hardware_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "deviceId", in->device_id);
    cJSON_AddStringToObject(root, "chip", in->chip);
    cJSON_AddStringToObject(root, "board", in->board);
    if (in->has_flash_bytes) {
        cJSON_AddNumberToObject(root, "flashBytes", (double) in->flash_bytes);
    }
    if (in->has_psram_bytes) {
        cJSON_AddNumberToObject(root, "psramBytes", (double) in->psram_bytes);
    }
    cJSON *parts_arr = cJSON_AddArrayToObject(root, "parts");
    for (int i = 0; parts_arr != NULL && i < in->parts_count; i++) {
        cJSON_AddItemToArray(parts_arr, hardware_parts_item_to_json(&in->parts[i]));
    }
    cJSON *pins_arr = cJSON_AddArrayToObject(root, "pins");
    for (int i = 0; pins_arr != NULL && i < in->pins_count; i++) {
        cJSON_AddItemToArray(pins_arr, hardware_pins_item_to_json(&in->pins[i]));
    }
    return root;
}

/** Print one hardware as hardware_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void hardware_write(const hardware_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "deviceId");
    gen_json_text(out, in->device_id);
    gen_json_key(out, &first, "chip");
    gen_json_text(out, in->chip);
    gen_json_key(out, &first, "board");
    gen_json_text(out, in->board);
    if (in->has_flash_bytes) {
        gen_json_key(out, &first, "flashBytes");
        gen_json_int(out, (int64_t) in->flash_bytes);
    }
    if (in->has_psram_bytes) {
        gen_json_key(out, &first, "psramBytes");
        gen_json_int(out, (int64_t) in->psram_bytes);
    }
    gen_json_key(out, &first, "parts");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->parts_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        hardware_parts_item_write(&in->parts[i], out);
    }
    gen_json_put(out, "]", 1);
    gen_json_key(out, &first, "pins");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->pins_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        hardware_pins_item_write(&in->pins[i], out);
    }
    gen_json_put(out, "]", 1);
    gen_json_put(out, "}", 1);
}

#define GEN_HARDWARE_TEXT_MAX_BYTES 3605 // no string escaped

typedef enum {
    HEARTBEAT_RESET_REASON_UNKNOWN = 0,
    HEARTBEAT_RESET_REASON_POWERON = 1,
    HEARTBEAT_RESET_REASON_EXT = 2,
    HEARTBEAT_RESET_REASON_SW = 3,
    HEARTBEAT_RESET_REASON_PANIC = 4,
    HEARTBEAT_RESET_REASON_INT_WDT = 5,
    HEARTBEAT_RESET_REASON_TASK_WDT = 6,
    HEARTBEAT_RESET_REASON_WDT = 7,
    HEARTBEAT_RESET_REASON_DEEPSLEEP = 8,
    HEARTBEAT_RESET_REASON_BROWNOUT = 9,
    HEARTBEAT_RESET_REASON_SDIO = 10,
    HEARTBEAT_RESET_REASON_USB = 11,
    HEARTBEAT_RESET_REASON_JTAG = 12,
    HEARTBEAT_RESET_REASON_EFUSE = 13,
    HEARTBEAT_RESET_REASON_PWR_GLITCH = 14,
    HEARTBEAT_RESET_REASON_CPU_LOCKUP = 15,
    HEARTBEAT_RESET_REASON_COUNT = 16,
} heartbeat_reset_reason_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *heartbeat_reset_reason_str(heartbeat_reset_reason_t v)
{
    switch (v) {
    case HEARTBEAT_RESET_REASON_UNKNOWN: return "UNKNOWN";
    case HEARTBEAT_RESET_REASON_POWERON: return "POWERON";
    case HEARTBEAT_RESET_REASON_EXT: return "EXT";
    case HEARTBEAT_RESET_REASON_SW: return "SW";
    case HEARTBEAT_RESET_REASON_PANIC: return "PANIC";
    case HEARTBEAT_RESET_REASON_INT_WDT: return "INT_WDT";
    case HEARTBEAT_RESET_REASON_TASK_WDT: return "TASK_WDT";
    case HEARTBEAT_RESET_REASON_WDT: return "WDT";
    case HEARTBEAT_RESET_REASON_DEEPSLEEP: return "DEEPSLEEP";
    case HEARTBEAT_RESET_REASON_BROWNOUT: return "BROWNOUT";
    case HEARTBEAT_RESET_REASON_SDIO: return "SDIO";
    case HEARTBEAT_RESET_REASON_USB: return "USB";
    case HEARTBEAT_RESET_REASON_JTAG: return "JTAG";
    case HEARTBEAT_RESET_REASON_EFUSE: return "EFUSE";
    case HEARTBEAT_RESET_REASON_PWR_GLITCH: return "PWR_GLITCH";
    case HEARTBEAT_RESET_REASON_CPU_LOCKUP: return "CPU_LOCKUP";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool heartbeat_reset_reason_parse(const char *s, heartbeat_reset_reason_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "UNKNOWN") == 0) { *out = HEARTBEAT_RESET_REASON_UNKNOWN; return true; }
    if (strcmp(s, "POWERON") == 0) { *out = HEARTBEAT_RESET_REASON_POWERON; return true; }
    if (strcmp(s, "EXT") == 0) { *out = HEARTBEAT_RESET_REASON_EXT; return true; }
    if (strcmp(s, "SW") == 0) { *out = HEARTBEAT_RESET_REASON_SW; return true; }
    if (strcmp(s, "PANIC") == 0) { *out = HEARTBEAT_RESET_REASON_PANIC; return true; }
    if (strcmp(s, "INT_WDT") == 0) { *out = HEARTBEAT_RESET_REASON_INT_WDT; return true; }
    if (strcmp(s, "TASK_WDT") == 0) { *out = HEARTBEAT_RESET_REASON_TASK_WDT; return true; }
    if (strcmp(s, "WDT") == 0) { *out = HEARTBEAT_RESET_REASON_WDT; return true; }
    if (strcmp(s, "DEEPSLEEP") == 0) { *out = HEARTBEAT_RESET_REASON_DEEPSLEEP; return true; }
    if (strcmp(s, "BROWNOUT") == 0) { *out = HEARTBEAT_RESET_REASON_BROWNOUT; return true; }
    if (strcmp(s, "SDIO") == 0) { *out = HEARTBEAT_RESET_REASON_SDIO; return true; }
    if (strcmp(s, "USB") == 0) { *out = HEARTBEAT_RESET_REASON_USB; return true; }
    if (strcmp(s, "JTAG") == 0) { *out = HEARTBEAT_RESET_REASON_JTAG; return true; }
    if (strcmp(s, "EFUSE") == 0) { *out = HEARTBEAT_RESET_REASON_EFUSE; return true; }
    if (strcmp(s, "PWR_GLITCH") == 0) { *out = HEARTBEAT_RESET_REASON_PWR_GLITCH; return true; }
    if (strcmp(s, "CPU_LOCKUP") == 0) { *out = HEARTBEAT_RESET_REASON_CPU_LOCKUP; return true; }
    return false;
}

typedef struct {
    uint32_t rx_total;
    uint32_t rx_good;
    uint32_t rx_bad;
    uint32_t rx_none;
    uint32_t rx_lost;
    uint32_t tx_total;
    uint32_t tx_lost;
} heartbeat_headset_link_t;

/** Fill out from a parsed heartbeat_headset_link object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool heartbeat_headset_link_from_json(const cJSON *root, heartbeat_headset_link_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "rxTotal");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->rx_total = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "rxGood");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->rx_good = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "rxBad");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->rx_bad = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "rxNone");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->rx_none = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "rxLost");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->rx_lost = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "txTotal");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->tx_total = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "txLost");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->tx_lost = (uint32_t) item->valuedouble;
    }
    return true;
}

/** Build the JSON object of one heartbeat_headset_link for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *heartbeat_headset_link_to_json(const heartbeat_headset_link_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "rxTotal", (double) in->rx_total);
    cJSON_AddNumberToObject(root, "rxGood", (double) in->rx_good);
    cJSON_AddNumberToObject(root, "rxBad", (double) in->rx_bad);
    cJSON_AddNumberToObject(root, "rxNone", (double) in->rx_none);
    cJSON_AddNumberToObject(root, "rxLost", (double) in->rx_lost);
    cJSON_AddNumberToObject(root, "txTotal", (double) in->tx_total);
    cJSON_AddNumberToObject(root, "txLost", (double) in->tx_lost);
    return root;
}

/** Print one heartbeat_headset_link as heartbeat_headset_link_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void heartbeat_headset_link_write(const heartbeat_headset_link_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "rxTotal");
    gen_json_int(out, (int64_t) in->rx_total);
    gen_json_key(out, &first, "rxGood");
    gen_json_int(out, (int64_t) in->rx_good);
    gen_json_key(out, &first, "rxBad");
    gen_json_int(out, (int64_t) in->rx_bad);
    gen_json_key(out, &first, "rxNone");
    gen_json_int(out, (int64_t) in->rx_none);
    gen_json_key(out, &first, "rxLost");
    gen_json_int(out, (int64_t) in->rx_lost);
    gen_json_key(out, &first, "txTotal");
    gen_json_int(out, (int64_t) in->tx_total);
    gen_json_key(out, &first, "txLost");
    gen_json_int(out, (int64_t) in->tx_lost);
    gen_json_put(out, "}", 1);
}

typedef struct {
    uint16_t held;
    uint16_t wanted;
} heartbeat_clips_t;

/** Fill out from a parsed heartbeat_clips object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool heartbeat_clips_from_json(const cJSON *root, heartbeat_clips_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "held");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 65535.0) { return false; }
        out->held = (uint16_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "wanted");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 65535.0) { return false; }
        out->wanted = (uint16_t) item->valuedouble;
    }
    return true;
}

/** Build the JSON object of one heartbeat_clips for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *heartbeat_clips_to_json(const heartbeat_clips_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "held", (double) in->held);
    cJSON_AddNumberToObject(root, "wanted", (double) in->wanted);
    return root;
}

/** Print one heartbeat_clips as heartbeat_clips_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void heartbeat_clips_write(const heartbeat_clips_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "held");
    gen_json_int(out, (int64_t) in->held);
    gen_json_key(out, &first, "wanted");
    gen_json_int(out, (int64_t) in->wanted);
    gen_json_put(out, "}", 1);
}

typedef struct {
    bool mounted;
    uint32_t total_mib;
    uint32_t free_mib;
    uint32_t pending;
    uint32_t pruned;
    uint32_t write_failures;
    bool has_total_mib;
    bool has_free_mib;
    bool has_pending;
    bool has_pruned;
    bool has_write_failures;
} heartbeat_sd_t;

/** Fill out from a parsed heartbeat_sd object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool heartbeat_sd_from_json(const cJSON *root, heartbeat_sd_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "mounted");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->mounted = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "totalMib");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->total_mib = (uint32_t) item->valuedouble;
        out->has_total_mib = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "freeMib");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->free_mib = (uint32_t) item->valuedouble;
        out->has_free_mib = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "pending");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->pending = (uint32_t) item->valuedouble;
        out->has_pending = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "pruned");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->pruned = (uint32_t) item->valuedouble;
        out->has_pruned = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "writeFailures");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->write_failures = (uint32_t) item->valuedouble;
        out->has_write_failures = true;
    }
    return true;
}

/** Build the JSON object of one heartbeat_sd for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *heartbeat_sd_to_json(const heartbeat_sd_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddBoolToObject(root, "mounted", in->mounted);
    if (in->has_total_mib) {
        cJSON_AddNumberToObject(root, "totalMib", (double) in->total_mib);
    }
    if (in->has_free_mib) {
        cJSON_AddNumberToObject(root, "freeMib", (double) in->free_mib);
    }
    if (in->has_pending) {
        cJSON_AddNumberToObject(root, "pending", (double) in->pending);
    }
    if (in->has_pruned) {
        cJSON_AddNumberToObject(root, "pruned", (double) in->pruned);
    }
    if (in->has_write_failures) {
        cJSON_AddNumberToObject(root, "writeFailures", (double) in->write_failures);
    }
    return root;
}

/** Print one heartbeat_sd as heartbeat_sd_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void heartbeat_sd_write(const heartbeat_sd_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "mounted");
    gen_json_bool(out, in->mounted);
    if (in->has_total_mib) {
        gen_json_key(out, &first, "totalMib");
        gen_json_int(out, (int64_t) in->total_mib);
    }
    if (in->has_free_mib) {
        gen_json_key(out, &first, "freeMib");
        gen_json_int(out, (int64_t) in->free_mib);
    }
    if (in->has_pending) {
        gen_json_key(out, &first, "pending");
        gen_json_int(out, (int64_t) in->pending);
    }
    if (in->has_pruned) {
        gen_json_key(out, &first, "pruned");
        gen_json_int(out, (int64_t) in->pruned);
    }
    if (in->has_write_failures) {
        gen_json_key(out, &first, "writeFailures");
        gen_json_int(out, (int64_t) in->write_failures);
    }
    gen_json_put(out, "}", 1);
}

typedef struct {
    char device_id[33];
    char fw[33];
    char models[33];
    char vision[33];
    char chip[14];
    char board[2];
    uint32_t uptime_s;
    uint32_t heap_internal_free;
    uint32_t heap_internal_min;
    uint32_t heap_psram_free;
    uint32_t heap_psram_min;
    uint32_t dma_overflows;
    uint32_t frames_dropped;
    uint32_t clean_dropped;
    uint32_t events_dropped;
    uint32_t stream_dropped;
    uint16_t q_clean_peak;
    uint32_t json_arena_peak;
    int8_t rssi_dbm;
    uint8_t core_load_pct[2];
    uint8_t core_load_pct_count;
    int8_t chip_temp_c;
    heartbeat_reset_reason_t reset_reason;
    uint32_t i2s_read_errors;
    uint32_t ts;
    uint8_t volume_percent;
    bool headset_linked;
    heartbeat_headset_link_t headset_link;
    uint32_t commands_version;
    uint32_t activities_version;
    heartbeat_clips_t clips;
    heartbeat_sd_t sd;
    bool has_models;
    bool has_vision;
    bool has_chip;
    bool has_board;
    bool has_heap_psram_free;
    bool has_heap_psram_min;
    bool has_stream_dropped;
    bool has_q_clean_peak;
    bool has_json_arena_peak;
    bool has_rssi_dbm;
    bool has_core_load_pct;
    bool has_chip_temp_c;
    bool has_reset_reason;
    bool has_i2s_read_errors;
    bool has_ts;
    bool has_volume_percent;
    bool has_headset_linked;
    bool has_headset_link;
    bool has_commands_version;
    bool has_activities_version;
    bool has_clips;
    bool has_sd;
} heartbeat_t;

/** Fill out from a parsed heartbeat object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool heartbeat_from_json(const cJSON *root, heartbeat_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "deviceId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->device_id)) { return false; }
        strcpy(out->device_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "fw");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->fw)) { return false; }
        strcpy(out->fw, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "models");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->models)) { return false; }
        strcpy(out->models, item->valuestring);
        out->has_models = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "vision");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->vision)) { return false; }
        strcpy(out->vision, item->valuestring);
        out->has_vision = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "chip");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->chip)) { return false; }
        strcpy(out->chip, item->valuestring);
        out->has_chip = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "board");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->board)) { return false; }
        strcpy(out->board, item->valuestring);
        out->has_board = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "uptimeS");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->uptime_s = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "heapInternalFree");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->heap_internal_free = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "heapInternalMin");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->heap_internal_min = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "heapPsramFree");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->heap_psram_free = (uint32_t) item->valuedouble;
        out->has_heap_psram_free = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "heapPsramMin");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->heap_psram_min = (uint32_t) item->valuedouble;
        out->has_heap_psram_min = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "dmaOverflows");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->dma_overflows = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "framesDropped");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->frames_dropped = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "cleanDropped");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->clean_dropped = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "eventsDropped");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->events_dropped = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "streamDropped");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->stream_dropped = (uint32_t) item->valuedouble;
        out->has_stream_dropped = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "qCleanPeak");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 65535.0) { return false; }
        out->q_clean_peak = (uint16_t) item->valuedouble;
        out->has_q_clean_peak = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "jsonArenaPeak");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 262144.0) { return false; }
        out->json_arena_peak = (uint32_t) item->valuedouble;
        out->has_json_arena_peak = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "rssiDbm");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -127.0 || item->valuedouble > 0.0) { return false; }
        out->rssi_dbm = (int8_t) item->valuedouble;
        out->has_rssi_dbm = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "coreLoadPct");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 2) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!cJSON_IsNumber(el)) { return false; }
            if (el->valuedouble < 0.0 || el->valuedouble > 100.0) { return false; }
            out->core_load_pct[out->core_load_pct_count] = (uint8_t) el->valuedouble;
            out->core_load_pct_count++;
        }
        out->has_core_load_pct = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "chipTempC");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -40.0 || item->valuedouble > 125.0) { return false; }
        out->chip_temp_c = (int8_t) item->valuedouble;
        out->has_chip_temp_c = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "resetReason");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !heartbeat_reset_reason_parse(item->valuestring, &out->reset_reason)) { return false; }
        out->has_reset_reason = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "i2sReadErrors");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->i2s_read_errors = (uint32_t) item->valuedouble;
        out->has_i2s_read_errors = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "ts");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->ts = (uint32_t) item->valuedouble;
        out->has_ts = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "volumePercent");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 100.0) { return false; }
        out->volume_percent = (uint8_t) item->valuedouble;
        out->has_volume_percent = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "headsetLinked");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->headset_linked = cJSON_IsTrue(item);
        out->has_headset_linked = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "headsetLink");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!heartbeat_headset_link_from_json(item, &out->headset_link)) { return false; }
        out->has_headset_link = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "commandsVersion");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 2147483647.0) { return false; }
        out->commands_version = (uint32_t) item->valuedouble;
        out->has_commands_version = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "activitiesVersion");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 2147483647.0) { return false; }
        out->activities_version = (uint32_t) item->valuedouble;
        out->has_activities_version = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "clips");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!heartbeat_clips_from_json(item, &out->clips)) { return false; }
        out->has_clips = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "sd");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!heartbeat_sd_from_json(item, &out->sd)) { return false; }
        out->has_sd = true;
    }
    return true;
}

/** Build the JSON object of one heartbeat for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *heartbeat_to_json(const heartbeat_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "deviceId", in->device_id);
    cJSON_AddStringToObject(root, "fw", in->fw);
    if (in->has_models) {
        cJSON_AddStringToObject(root, "models", in->models);
    }
    if (in->has_vision) {
        cJSON_AddStringToObject(root, "vision", in->vision);
    }
    if (in->has_chip) {
        cJSON_AddStringToObject(root, "chip", in->chip);
    }
    if (in->has_board) {
        cJSON_AddStringToObject(root, "board", in->board);
    }
    cJSON_AddNumberToObject(root, "uptimeS", (double) in->uptime_s);
    cJSON_AddNumberToObject(root, "heapInternalFree", (double) in->heap_internal_free);
    cJSON_AddNumberToObject(root, "heapInternalMin", (double) in->heap_internal_min);
    if (in->has_heap_psram_free) {
        cJSON_AddNumberToObject(root, "heapPsramFree", (double) in->heap_psram_free);
    }
    if (in->has_heap_psram_min) {
        cJSON_AddNumberToObject(root, "heapPsramMin", (double) in->heap_psram_min);
    }
    cJSON_AddNumberToObject(root, "dmaOverflows", (double) in->dma_overflows);
    cJSON_AddNumberToObject(root, "framesDropped", (double) in->frames_dropped);
    cJSON_AddNumberToObject(root, "cleanDropped", (double) in->clean_dropped);
    cJSON_AddNumberToObject(root, "eventsDropped", (double) in->events_dropped);
    if (in->has_stream_dropped) {
        cJSON_AddNumberToObject(root, "streamDropped", (double) in->stream_dropped);
    }
    if (in->has_q_clean_peak) {
        cJSON_AddNumberToObject(root, "qCleanPeak", (double) in->q_clean_peak);
    }
    if (in->has_json_arena_peak) {
        cJSON_AddNumberToObject(root, "jsonArenaPeak", (double) in->json_arena_peak);
    }
    if (in->has_rssi_dbm) {
        cJSON_AddNumberToObject(root, "rssiDbm", (double) in->rssi_dbm);
    }
    if (in->has_core_load_pct) {
        cJSON *core_load_pct_arr = cJSON_AddArrayToObject(root, "coreLoadPct");
        for (int i = 0; core_load_pct_arr != NULL && i < in->core_load_pct_count; i++) {
            cJSON_AddItemToArray(core_load_pct_arr, cJSON_CreateNumber((double) in->core_load_pct[i]));
        }
    }
    if (in->has_chip_temp_c) {
        cJSON_AddNumberToObject(root, "chipTempC", (double) in->chip_temp_c);
    }
    if (in->has_reset_reason) {
        cJSON_AddStringToObject(root, "resetReason", heartbeat_reset_reason_str(in->reset_reason));
    }
    if (in->has_i2s_read_errors) {
        cJSON_AddNumberToObject(root, "i2sReadErrors", (double) in->i2s_read_errors);
    }
    if (in->has_ts) {
        cJSON_AddNumberToObject(root, "ts", (double) in->ts);
    }
    if (in->has_volume_percent) {
        cJSON_AddNumberToObject(root, "volumePercent", (double) in->volume_percent);
    }
    if (in->has_headset_linked) {
        cJSON_AddBoolToObject(root, "headsetLinked", in->headset_linked);
    }
    if (in->has_headset_link) {
        cJSON_AddItemToObject(root, "headsetLink", heartbeat_headset_link_to_json(&in->headset_link));
    }
    if (in->has_commands_version) {
        cJSON_AddNumberToObject(root, "commandsVersion", (double) in->commands_version);
    }
    if (in->has_activities_version) {
        cJSON_AddNumberToObject(root, "activitiesVersion", (double) in->activities_version);
    }
    if (in->has_clips) {
        cJSON_AddItemToObject(root, "clips", heartbeat_clips_to_json(&in->clips));
    }
    if (in->has_sd) {
        cJSON_AddItemToObject(root, "sd", heartbeat_sd_to_json(&in->sd));
    }
    return root;
}

/** Print one heartbeat as heartbeat_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void heartbeat_write(const heartbeat_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "deviceId");
    gen_json_text(out, in->device_id);
    gen_json_key(out, &first, "fw");
    gen_json_text(out, in->fw);
    if (in->has_models) {
        gen_json_key(out, &first, "models");
        gen_json_text(out, in->models);
    }
    if (in->has_vision) {
        gen_json_key(out, &first, "vision");
        gen_json_text(out, in->vision);
    }
    if (in->has_chip) {
        gen_json_key(out, &first, "chip");
        gen_json_text(out, in->chip);
    }
    if (in->has_board) {
        gen_json_key(out, &first, "board");
        gen_json_text(out, in->board);
    }
    gen_json_key(out, &first, "uptimeS");
    gen_json_int(out, (int64_t) in->uptime_s);
    gen_json_key(out, &first, "heapInternalFree");
    gen_json_int(out, (int64_t) in->heap_internal_free);
    gen_json_key(out, &first, "heapInternalMin");
    gen_json_int(out, (int64_t) in->heap_internal_min);
    if (in->has_heap_psram_free) {
        gen_json_key(out, &first, "heapPsramFree");
        gen_json_int(out, (int64_t) in->heap_psram_free);
    }
    if (in->has_heap_psram_min) {
        gen_json_key(out, &first, "heapPsramMin");
        gen_json_int(out, (int64_t) in->heap_psram_min);
    }
    gen_json_key(out, &first, "dmaOverflows");
    gen_json_int(out, (int64_t) in->dma_overflows);
    gen_json_key(out, &first, "framesDropped");
    gen_json_int(out, (int64_t) in->frames_dropped);
    gen_json_key(out, &first, "cleanDropped");
    gen_json_int(out, (int64_t) in->clean_dropped);
    gen_json_key(out, &first, "eventsDropped");
    gen_json_int(out, (int64_t) in->events_dropped);
    if (in->has_stream_dropped) {
        gen_json_key(out, &first, "streamDropped");
        gen_json_int(out, (int64_t) in->stream_dropped);
    }
    if (in->has_q_clean_peak) {
        gen_json_key(out, &first, "qCleanPeak");
        gen_json_int(out, (int64_t) in->q_clean_peak);
    }
    if (in->has_json_arena_peak) {
        gen_json_key(out, &first, "jsonArenaPeak");
        gen_json_int(out, (int64_t) in->json_arena_peak);
    }
    if (in->has_rssi_dbm) {
        gen_json_key(out, &first, "rssiDbm");
        gen_json_int(out, (int64_t) in->rssi_dbm);
    }
    if (in->has_core_load_pct) {
        gen_json_key(out, &first, "coreLoadPct");
        gen_json_put(out, "[", 1);
        for (int i = 0; i < in->core_load_pct_count; i++) {
            if (i > 0) { gen_json_put(out, ",", 1); }
            gen_json_int(out, (int64_t) in->core_load_pct[i]);
        }
        gen_json_put(out, "]", 1);
    }
    if (in->has_chip_temp_c) {
        gen_json_key(out, &first, "chipTempC");
        gen_json_int(out, (int64_t) in->chip_temp_c);
    }
    if (in->has_reset_reason) {
        gen_json_key(out, &first, "resetReason");
        gen_json_text(out, heartbeat_reset_reason_str(in->reset_reason));
    }
    if (in->has_i2s_read_errors) {
        gen_json_key(out, &first, "i2sReadErrors");
        gen_json_int(out, (int64_t) in->i2s_read_errors);
    }
    if (in->has_ts) {
        gen_json_key(out, &first, "ts");
        gen_json_int(out, (int64_t) in->ts);
    }
    if (in->has_volume_percent) {
        gen_json_key(out, &first, "volumePercent");
        gen_json_int(out, (int64_t) in->volume_percent);
    }
    if (in->has_headset_linked) {
        gen_json_key(out, &first, "headsetLinked");
        gen_json_bool(out, in->headset_linked);
    }
    if (in->has_headset_link) {
        gen_json_key(out, &first, "headsetLink");
        heartbeat_headset_link_write(&in->headset_link, out);
    }
    if (in->has_commands_version) {
        gen_json_key(out, &first, "commandsVersion");
        gen_json_int(out, (int64_t) in->commands_version);
    }
    if (in->has_activities_version) {
        gen_json_key(out, &first, "activitiesVersion");
        gen_json_int(out, (int64_t) in->activities_version);
    }
    if (in->has_clips) {
        gen_json_key(out, &first, "clips");
        heartbeat_clips_write(&in->clips, out);
    }
    if (in->has_sd) {
        gen_json_key(out, &first, "sd");
        heartbeat_sd_write(&in->sd, out);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_HEARTBEAT_TEXT_MAX_BYTES 1074 // no string escaped

typedef enum {
    OTA_MANIFEST_KIND_FIRMWARE = 0,
    OTA_MANIFEST_KIND_MODELS = 1,
    OTA_MANIFEST_KIND_VISION = 2,
    OTA_MANIFEST_KIND_COUNT = 3,
} ota_manifest_kind_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *ota_manifest_kind_str(ota_manifest_kind_t v)
{
    switch (v) {
    case OTA_MANIFEST_KIND_FIRMWARE: return "FIRMWARE";
    case OTA_MANIFEST_KIND_MODELS: return "MODELS";
    case OTA_MANIFEST_KIND_VISION: return "VISION";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool ota_manifest_kind_parse(const char *s, ota_manifest_kind_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "FIRMWARE") == 0) { *out = OTA_MANIFEST_KIND_FIRMWARE; return true; }
    if (strcmp(s, "MODELS") == 0) { *out = OTA_MANIFEST_KIND_MODELS; return true; }
    if (strcmp(s, "VISION") == 0) { *out = OTA_MANIFEST_KIND_VISION; return true; }
    return false;
}

typedef struct {
    ota_manifest_kind_t kind;
    char version[33];
    char url[257];
    char sha256[65];
    uint32_t size_bytes;
} ota_manifest_t;

/** Fill out from a parsed ota_manifest object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool ota_manifest_from_json(const cJSON *root, ota_manifest_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "kind");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !ota_manifest_kind_parse(item->valuestring, &out->kind)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "version");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->version)) { return false; }
        strcpy(out->version, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "url");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->url)) { return false; }
        strcpy(out->url, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "sha256");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->sha256)) { return false; }
        strcpy(out->sha256, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "sizeBytes");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 4294967295.0) { return false; }
        out->size_bytes = (uint32_t) item->valuedouble;
    }
    return true;
}

/** Build the JSON object of one ota_manifest for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *ota_manifest_to_json(const ota_manifest_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "kind", ota_manifest_kind_str(in->kind));
    cJSON_AddStringToObject(root, "version", in->version);
    cJSON_AddStringToObject(root, "url", in->url);
    cJSON_AddStringToObject(root, "sha256", in->sha256);
    cJSON_AddNumberToObject(root, "sizeBytes", (double) in->size_bytes);
    return root;
}

/** Print one ota_manifest as ota_manifest_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void ota_manifest_write(const ota_manifest_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "kind");
    gen_json_text(out, ota_manifest_kind_str(in->kind));
    gen_json_key(out, &first, "version");
    gen_json_text(out, in->version);
    gen_json_key(out, &first, "url");
    gen_json_text(out, in->url);
    gen_json_key(out, &first, "sha256");
    gen_json_text(out, in->sha256);
    gen_json_key(out, &first, "sizeBytes");
    gen_json_int(out, (int64_t) in->size_bytes);
    gen_json_put(out, "}", 1);
}

#define GEN_OTA_MANIFEST_TEXT_MAX_BYTES 428 // no string escaped

typedef enum {
    QUALITY_REASONS_DARK = 0,
    QUALITY_REASONS_BRIGHT = 1,
    QUALITY_REASONS_BLURRY = 2,
    QUALITY_REASONS_NOTHING = 3,
    QUALITY_REASONS_SMALL = 4,
    QUALITY_REASONS_CUT = 5,
    QUALITY_REASONS_COUNT = 6,
} quality_reasons_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *quality_reasons_str(quality_reasons_t v)
{
    switch (v) {
    case QUALITY_REASONS_DARK: return "DARK";
    case QUALITY_REASONS_BRIGHT: return "BRIGHT";
    case QUALITY_REASONS_BLURRY: return "BLURRY";
    case QUALITY_REASONS_NOTHING: return "NOTHING";
    case QUALITY_REASONS_SMALL: return "SMALL";
    case QUALITY_REASONS_CUT: return "CUT";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool quality_reasons_parse(const char *s, quality_reasons_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "DARK") == 0) { *out = QUALITY_REASONS_DARK; return true; }
    if (strcmp(s, "BRIGHT") == 0) { *out = QUALITY_REASONS_BRIGHT; return true; }
    if (strcmp(s, "BLURRY") == 0) { *out = QUALITY_REASONS_BLURRY; return true; }
    if (strcmp(s, "NOTHING") == 0) { *out = QUALITY_REASONS_NOTHING; return true; }
    if (strcmp(s, "SMALL") == 0) { *out = QUALITY_REASONS_SMALL; return true; }
    if (strcmp(s, "CUT") == 0) { *out = QUALITY_REASONS_CUT; return true; }
    return false;
}

typedef struct {
    bool ok;
    quality_reasons_t reasons[6];
    uint8_t reasons_count;
    uint8_t brightness;
    uint16_t bright_permille;
    uint32_t sharpness;
    uint16_t main_permille;
    uint16_t check_ms;
    bool has_main_permille;
    bool has_check_ms;
} quality_t;

/** Fill out from a parsed quality object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool quality_from_json(const cJSON *root, quality_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "ok");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->ok = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "reasons");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 6) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!cJSON_IsString(el) || !quality_reasons_parse(el->valuestring, &out->reasons[out->reasons_count])) { return false; }
            out->reasons_count++;
        }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "brightness");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 255.0) { return false; }
        out->brightness = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "brightPermille");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 1000.0) { return false; }
        out->bright_permille = (uint16_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "sharpness");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->sharpness = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "mainPermille");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 1000.0) { return false; }
        out->main_permille = (uint16_t) item->valuedouble;
        out->has_main_permille = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "checkMs");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 65535.0) { return false; }
        out->check_ms = (uint16_t) item->valuedouble;
        out->has_check_ms = true;
    }
    return true;
}

/** Build the JSON object of one quality for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *quality_to_json(const quality_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddBoolToObject(root, "ok", in->ok);
    cJSON *reasons_arr = cJSON_AddArrayToObject(root, "reasons");
    for (int i = 0; reasons_arr != NULL && i < in->reasons_count; i++) {
        cJSON_AddItemToArray(reasons_arr, cJSON_CreateString(quality_reasons_str(in->reasons[i])));
    }
    cJSON_AddNumberToObject(root, "brightness", (double) in->brightness);
    cJSON_AddNumberToObject(root, "brightPermille", (double) in->bright_permille);
    cJSON_AddNumberToObject(root, "sharpness", (double) in->sharpness);
    if (in->has_main_permille) {
        cJSON_AddNumberToObject(root, "mainPermille", (double) in->main_permille);
    }
    if (in->has_check_ms) {
        cJSON_AddNumberToObject(root, "checkMs", (double) in->check_ms);
    }
    return root;
}

/** Print one quality as quality_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void quality_write(const quality_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "ok");
    gen_json_bool(out, in->ok);
    gen_json_key(out, &first, "reasons");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->reasons_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        gen_json_text(out, quality_reasons_str(in->reasons[i]));
    }
    gen_json_put(out, "]", 1);
    gen_json_key(out, &first, "brightness");
    gen_json_int(out, (int64_t) in->brightness);
    gen_json_key(out, &first, "brightPermille");
    gen_json_int(out, (int64_t) in->bright_permille);
    gen_json_key(out, &first, "sharpness");
    gen_json_int(out, (int64_t) in->sharpness);
    if (in->has_main_permille) {
        gen_json_key(out, &first, "mainPermille");
        gen_json_int(out, (int64_t) in->main_permille);
    }
    if (in->has_check_ms) {
        gen_json_key(out, &first, "checkMs");
        gen_json_int(out, (int64_t) in->check_ms);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_QUALITY_TEXT_MAX_BYTES 182 // no string escaped

typedef struct {
    bool has_fix;
    int32_t lat_e7;
    int32_t lon_e7;
    uint8_t satellites;
    uint8_t in_view;
    bool antenna_open;
    uint16_t hdop_e1;
    uint8_t fix_quality;
    char mode[2];
    bool moving;
    uint16_t speed_cm_s;
    uint32_t still_s;
    bool has_hdop_e1;
    bool has_fix_quality;
    bool has_mode;
    bool has_moving;
    bool has_speed_cm_s;
    bool has_still_s;
} sensors_gps_t;

/** Fill out from a parsed sensors_gps object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool sensors_gps_from_json(const cJSON *root, sensors_gps_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "hasFix");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->has_fix = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "latE7");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -900000000.0 || item->valuedouble > 900000000.0) { return false; }
        out->lat_e7 = (int32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "lonE7");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -1800000000.0 || item->valuedouble > 1800000000.0) { return false; }
        out->lon_e7 = (int32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "satellites");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 255.0) { return false; }
        out->satellites = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "inView");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 255.0) { return false; }
        out->in_view = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "antennaOpen");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->antenna_open = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "hdopE1");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 9999.0) { return false; }
        out->hdop_e1 = (uint16_t) item->valuedouble;
        out->has_hdop_e1 = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "fixQuality");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 9.0) { return false; }
        out->fix_quality = (uint8_t) item->valuedouble;
        out->has_fix_quality = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "mode");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->mode)) { return false; }
        strcpy(out->mode, item->valuestring);
        out->has_mode = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "moving");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->moving = cJSON_IsTrue(item);
        out->has_moving = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "speedCmS");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 65535.0) { return false; }
        out->speed_cm_s = (uint16_t) item->valuedouble;
        out->has_speed_cm_s = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "stillS");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 2147483647.0) { return false; }
        out->still_s = (uint32_t) item->valuedouble;
        out->has_still_s = true;
    }
    return true;
}

/** Build the JSON object of one sensors_gps for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *sensors_gps_to_json(const sensors_gps_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddBoolToObject(root, "hasFix", in->has_fix);
    cJSON_AddNumberToObject(root, "latE7", (double) in->lat_e7);
    cJSON_AddNumberToObject(root, "lonE7", (double) in->lon_e7);
    cJSON_AddNumberToObject(root, "satellites", (double) in->satellites);
    cJSON_AddNumberToObject(root, "inView", (double) in->in_view);
    cJSON_AddBoolToObject(root, "antennaOpen", in->antenna_open);
    if (in->has_hdop_e1) {
        cJSON_AddNumberToObject(root, "hdopE1", (double) in->hdop_e1);
    }
    if (in->has_fix_quality) {
        cJSON_AddNumberToObject(root, "fixQuality", (double) in->fix_quality);
    }
    if (in->has_mode) {
        cJSON_AddStringToObject(root, "mode", in->mode);
    }
    if (in->has_moving) {
        cJSON_AddBoolToObject(root, "moving", in->moving);
    }
    if (in->has_speed_cm_s) {
        cJSON_AddNumberToObject(root, "speedCmS", (double) in->speed_cm_s);
    }
    if (in->has_still_s) {
        cJSON_AddNumberToObject(root, "stillS", (double) in->still_s);
    }
    return root;
}

/** Print one sensors_gps as sensors_gps_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void sensors_gps_write(const sensors_gps_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "hasFix");
    gen_json_bool(out, in->has_fix);
    gen_json_key(out, &first, "latE7");
    gen_json_int(out, (int64_t) in->lat_e7);
    gen_json_key(out, &first, "lonE7");
    gen_json_int(out, (int64_t) in->lon_e7);
    gen_json_key(out, &first, "satellites");
    gen_json_int(out, (int64_t) in->satellites);
    gen_json_key(out, &first, "inView");
    gen_json_int(out, (int64_t) in->in_view);
    gen_json_key(out, &first, "antennaOpen");
    gen_json_bool(out, in->antenna_open);
    if (in->has_hdop_e1) {
        gen_json_key(out, &first, "hdopE1");
        gen_json_int(out, (int64_t) in->hdop_e1);
    }
    if (in->has_fix_quality) {
        gen_json_key(out, &first, "fixQuality");
        gen_json_int(out, (int64_t) in->fix_quality);
    }
    if (in->has_mode) {
        gen_json_key(out, &first, "mode");
        gen_json_text(out, in->mode);
    }
    if (in->has_moving) {
        gen_json_key(out, &first, "moving");
        gen_json_bool(out, in->moving);
    }
    if (in->has_speed_cm_s) {
        gen_json_key(out, &first, "speedCmS");
        gen_json_int(out, (int64_t) in->speed_cm_s);
    }
    if (in->has_still_s) {
        gen_json_key(out, &first, "stillS");
        gen_json_int(out, (int64_t) in->still_s);
    }
    gen_json_put(out, "}", 1);
}

typedef enum {
    SENSORS_PLACE_SOURCE_FUSED = 0,
    SENSORS_PLACE_SOURCE_STEPS = 1,
    SENSORS_PLACE_SOURCE_GPS = 2,
    SENSORS_PLACE_SOURCE_COUNT = 3,
} sensors_place_source_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *sensors_place_source_str(sensors_place_source_t v)
{
    switch (v) {
    case SENSORS_PLACE_SOURCE_FUSED: return "FUSED";
    case SENSORS_PLACE_SOURCE_STEPS: return "STEPS";
    case SENSORS_PLACE_SOURCE_GPS: return "GPS";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool sensors_place_source_parse(const char *s, sensors_place_source_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "FUSED") == 0) { *out = SENSORS_PLACE_SOURCE_FUSED; return true; }
    if (strcmp(s, "STEPS") == 0) { *out = SENSORS_PLACE_SOURCE_STEPS; return true; }
    if (strcmp(s, "GPS") == 0) { *out = SENSORS_PLACE_SOURCE_GPS; return true; }
    return false;
}

typedef enum {
    SENSORS_PLACE_MOTION_STILL = 0,
    SENSORS_PLACE_MOTION_STAND = 1,
    SENSORS_PLACE_MOTION_WALK = 2,
    SENSORS_PLACE_MOTION_RUN = 3,
    SENSORS_PLACE_MOTION_RIDE = 4,
    SENSORS_PLACE_MOTION_MOVE = 5,
    SENSORS_PLACE_MOTION_COUNT = 6,
} sensors_place_motion_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *sensors_place_motion_str(sensors_place_motion_t v)
{
    switch (v) {
    case SENSORS_PLACE_MOTION_STILL: return "STILL";
    case SENSORS_PLACE_MOTION_STAND: return "STAND";
    case SENSORS_PLACE_MOTION_WALK: return "WALK";
    case SENSORS_PLACE_MOTION_RUN: return "RUN";
    case SENSORS_PLACE_MOTION_RIDE: return "RIDE";
    case SENSORS_PLACE_MOTION_MOVE: return "MOVE";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool sensors_place_motion_parse(const char *s, sensors_place_motion_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "STILL") == 0) { *out = SENSORS_PLACE_MOTION_STILL; return true; }
    if (strcmp(s, "STAND") == 0) { *out = SENSORS_PLACE_MOTION_STAND; return true; }
    if (strcmp(s, "WALK") == 0) { *out = SENSORS_PLACE_MOTION_WALK; return true; }
    if (strcmp(s, "RUN") == 0) { *out = SENSORS_PLACE_MOTION_RUN; return true; }
    if (strcmp(s, "RIDE") == 0) { *out = SENSORS_PLACE_MOTION_RIDE; return true; }
    if (strcmp(s, "MOVE") == 0) { *out = SENSORS_PLACE_MOTION_MOVE; return true; }
    return false;
}

typedef struct {
    int16_t pitch_de1;
    int16_t roll_de1;
    uint16_t azimuth_de1;
    uint16_t azimuth_acc_de1;
    bool has_azimuth_de1;
    bool has_azimuth_acc_de1;
} sensors_place_camera_t;

/** Fill out from a parsed sensors_place_camera object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool sensors_place_camera_from_json(const cJSON *root, sensors_place_camera_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "pitchDe1");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -900.0 || item->valuedouble > 900.0) { return false; }
        out->pitch_de1 = (int16_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "rollDe1");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -1800.0 || item->valuedouble > 1800.0) { return false; }
        out->roll_de1 = (int16_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "azimuthDe1");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 3599.0) { return false; }
        out->azimuth_de1 = (uint16_t) item->valuedouble;
        out->has_azimuth_de1 = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "azimuthAccDe1");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 1800.0) { return false; }
        out->azimuth_acc_de1 = (uint16_t) item->valuedouble;
        out->has_azimuth_acc_de1 = true;
    }
    return true;
}

/** Build the JSON object of one sensors_place_camera for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *sensors_place_camera_to_json(const sensors_place_camera_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "pitchDe1", (double) in->pitch_de1);
    cJSON_AddNumberToObject(root, "rollDe1", (double) in->roll_de1);
    if (in->has_azimuth_de1) {
        cJSON_AddNumberToObject(root, "azimuthDe1", (double) in->azimuth_de1);
    }
    if (in->has_azimuth_acc_de1) {
        cJSON_AddNumberToObject(root, "azimuthAccDe1", (double) in->azimuth_acc_de1);
    }
    return root;
}

/** Print one sensors_place_camera as sensors_place_camera_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void sensors_place_camera_write(const sensors_place_camera_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "pitchDe1");
    gen_json_int(out, (int64_t) in->pitch_de1);
    gen_json_key(out, &first, "rollDe1");
    gen_json_int(out, (int64_t) in->roll_de1);
    if (in->has_azimuth_de1) {
        gen_json_key(out, &first, "azimuthDe1");
        gen_json_int(out, (int64_t) in->azimuth_de1);
    }
    if (in->has_azimuth_acc_de1) {
        gen_json_key(out, &first, "azimuthAccDe1");
        gen_json_int(out, (int64_t) in->azimuth_acc_de1);
    }
    gen_json_put(out, "}", 1);
}

typedef struct {
    bool has_fix;
    int32_t lat_e7;
    int32_t lon_e7;
    uint32_t accuracy_dm;
    sensors_place_source_t source;
    sensors_place_motion_t motion;
    uint32_t still_s;
    uint32_t steps;
    uint16_t course_de1;
    uint16_t course_acc_de1;
    sensors_place_camera_t camera;
    int32_t alt_dm;
    uint32_t alt_acc_dm;
    bool has_motion;
    bool has_still_s;
    bool has_steps;
    bool has_course_de1;
    bool has_course_acc_de1;
    bool has_camera;
    bool has_alt_dm;
    bool has_alt_acc_dm;
} sensors_place_t;

/** Fill out from a parsed sensors_place object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool sensors_place_from_json(const cJSON *root, sensors_place_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "hasFix");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->has_fix = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "latE7");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -900000000.0 || item->valuedouble > 900000000.0) { return false; }
        out->lat_e7 = (int32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "lonE7");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -1800000000.0 || item->valuedouble > 1800000000.0) { return false; }
        out->lon_e7 = (int32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "accuracyDm");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 1000000.0) { return false; }
        out->accuracy_dm = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "source");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !sensors_place_source_parse(item->valuestring, &out->source)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "motion");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !sensors_place_motion_parse(item->valuestring, &out->motion)) { return false; }
        out->has_motion = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "stillS");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 2147483647.0) { return false; }
        out->still_s = (uint32_t) item->valuedouble;
        out->has_still_s = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "steps");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 2147483647.0) { return false; }
        out->steps = (uint32_t) item->valuedouble;
        out->has_steps = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "courseDe1");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 3599.0) { return false; }
        out->course_de1 = (uint16_t) item->valuedouble;
        out->has_course_de1 = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "courseAccDe1");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 1800.0) { return false; }
        out->course_acc_de1 = (uint16_t) item->valuedouble;
        out->has_course_acc_de1 = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "camera");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!sensors_place_camera_from_json(item, &out->camera)) { return false; }
        out->has_camera = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "altDm");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -100000.0 || item->valuedouble > 1000000.0) { return false; }
        out->alt_dm = (int32_t) item->valuedouble;
        out->has_alt_dm = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "altAccDm");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 1000000.0) { return false; }
        out->alt_acc_dm = (uint32_t) item->valuedouble;
        out->has_alt_acc_dm = true;
    }
    return true;
}

/** Build the JSON object of one sensors_place for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *sensors_place_to_json(const sensors_place_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddBoolToObject(root, "hasFix", in->has_fix);
    cJSON_AddNumberToObject(root, "latE7", (double) in->lat_e7);
    cJSON_AddNumberToObject(root, "lonE7", (double) in->lon_e7);
    cJSON_AddNumberToObject(root, "accuracyDm", (double) in->accuracy_dm);
    cJSON_AddStringToObject(root, "source", sensors_place_source_str(in->source));
    if (in->has_motion) {
        cJSON_AddStringToObject(root, "motion", sensors_place_motion_str(in->motion));
    }
    if (in->has_still_s) {
        cJSON_AddNumberToObject(root, "stillS", (double) in->still_s);
    }
    if (in->has_steps) {
        cJSON_AddNumberToObject(root, "steps", (double) in->steps);
    }
    if (in->has_course_de1) {
        cJSON_AddNumberToObject(root, "courseDe1", (double) in->course_de1);
    }
    if (in->has_course_acc_de1) {
        cJSON_AddNumberToObject(root, "courseAccDe1", (double) in->course_acc_de1);
    }
    if (in->has_camera) {
        cJSON_AddItemToObject(root, "camera", sensors_place_camera_to_json(&in->camera));
    }
    if (in->has_alt_dm) {
        cJSON_AddNumberToObject(root, "altDm", (double) in->alt_dm);
    }
    if (in->has_alt_acc_dm) {
        cJSON_AddNumberToObject(root, "altAccDm", (double) in->alt_acc_dm);
    }
    return root;
}

/** Print one sensors_place as sensors_place_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void sensors_place_write(const sensors_place_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "hasFix");
    gen_json_bool(out, in->has_fix);
    gen_json_key(out, &first, "latE7");
    gen_json_int(out, (int64_t) in->lat_e7);
    gen_json_key(out, &first, "lonE7");
    gen_json_int(out, (int64_t) in->lon_e7);
    gen_json_key(out, &first, "accuracyDm");
    gen_json_int(out, (int64_t) in->accuracy_dm);
    gen_json_key(out, &first, "source");
    gen_json_text(out, sensors_place_source_str(in->source));
    if (in->has_motion) {
        gen_json_key(out, &first, "motion");
        gen_json_text(out, sensors_place_motion_str(in->motion));
    }
    if (in->has_still_s) {
        gen_json_key(out, &first, "stillS");
        gen_json_int(out, (int64_t) in->still_s);
    }
    if (in->has_steps) {
        gen_json_key(out, &first, "steps");
        gen_json_int(out, (int64_t) in->steps);
    }
    if (in->has_course_de1) {
        gen_json_key(out, &first, "courseDe1");
        gen_json_int(out, (int64_t) in->course_de1);
    }
    if (in->has_course_acc_de1) {
        gen_json_key(out, &first, "courseAccDe1");
        gen_json_int(out, (int64_t) in->course_acc_de1);
    }
    if (in->has_camera) {
        gen_json_key(out, &first, "camera");
        sensors_place_camera_write(&in->camera, out);
    }
    if (in->has_alt_dm) {
        gen_json_key(out, &first, "altDm");
        gen_json_int(out, (int64_t) in->alt_dm);
    }
    if (in->has_alt_acc_dm) {
        gen_json_key(out, &first, "altAccDm");
        gen_json_int(out, (int64_t) in->alt_acc_dm);
    }
    gen_json_put(out, "}", 1);
}

typedef struct {
    bool active;
    uint32_t hits;
} sensors_ir_t;

/** Fill out from a parsed sensors_ir object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool sensors_ir_from_json(const cJSON *root, sensors_ir_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "active");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->active = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "hits");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->hits = (uint32_t) item->valuedouble;
    }
    return true;
}

/** Build the JSON object of one sensors_ir for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *sensors_ir_to_json(const sensors_ir_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddBoolToObject(root, "active", in->active);
    cJSON_AddNumberToObject(root, "hits", (double) in->hits);
    return root;
}

/** Print one sensors_ir as sensors_ir_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void sensors_ir_write(const sensors_ir_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "active");
    gen_json_bool(out, in->active);
    gen_json_key(out, &first, "hits");
    gen_json_int(out, (int64_t) in->hits);
    gen_json_put(out, "}", 1);
}

typedef struct {
    int16_t accel_mg[3];
    uint8_t accel_mg_count;
    int16_t gyro_dps_e1[3];
    uint8_t gyro_dps_e1_count;
    int16_t temp_ce1;
} sensors_motion_t;

/** Fill out from a parsed sensors_motion object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool sensors_motion_from_json(const cJSON *root, sensors_motion_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "accelMg");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 3) { return false; }
        if (cJSON_GetArraySize(item) < 3) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!cJSON_IsNumber(el)) { return false; }
            if (el->valuedouble < -32768.0 || el->valuedouble > 32767.0) { return false; }
            out->accel_mg[out->accel_mg_count] = (int16_t) el->valuedouble;
            out->accel_mg_count++;
        }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "gyroDpsE1");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 3) { return false; }
        if (cJSON_GetArraySize(item) < 3) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!cJSON_IsNumber(el)) { return false; }
            if (el->valuedouble < -32768.0 || el->valuedouble > 32767.0) { return false; }
            out->gyro_dps_e1[out->gyro_dps_e1_count] = (int16_t) el->valuedouble;
            out->gyro_dps_e1_count++;
        }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "tempCE1");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -32768.0 || item->valuedouble > 32767.0) { return false; }
        out->temp_ce1 = (int16_t) item->valuedouble;
    }
    return true;
}

/** Build the JSON object of one sensors_motion for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *sensors_motion_to_json(const sensors_motion_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON *accel_mg_arr = cJSON_AddArrayToObject(root, "accelMg");
    for (int i = 0; accel_mg_arr != NULL && i < in->accel_mg_count; i++) {
        cJSON_AddItemToArray(accel_mg_arr, cJSON_CreateNumber((double) in->accel_mg[i]));
    }
    cJSON *gyro_dps_e1_arr = cJSON_AddArrayToObject(root, "gyroDpsE1");
    for (int i = 0; gyro_dps_e1_arr != NULL && i < in->gyro_dps_e1_count; i++) {
        cJSON_AddItemToArray(gyro_dps_e1_arr, cJSON_CreateNumber((double) in->gyro_dps_e1[i]));
    }
    cJSON_AddNumberToObject(root, "tempCE1", (double) in->temp_ce1);
    return root;
}

/** Print one sensors_motion as sensors_motion_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void sensors_motion_write(const sensors_motion_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "accelMg");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->accel_mg_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        gen_json_int(out, (int64_t) in->accel_mg[i]);
    }
    gen_json_put(out, "]", 1);
    gen_json_key(out, &first, "gyroDpsE1");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->gyro_dps_e1_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        gen_json_int(out, (int64_t) in->gyro_dps_e1[i]);
    }
    gen_json_put(out, "]", 1);
    gen_json_key(out, &first, "tempCE1");
    gen_json_int(out, (int64_t) in->temp_ce1);
    gen_json_put(out, "}", 1);
}

typedef struct {
    int16_t channels_mv[4];
    uint8_t channels_mv_count;
} sensors_adc_t;

/** Fill out from a parsed sensors_adc object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool sensors_adc_from_json(const cJSON *root, sensors_adc_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "channelsMv");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 4) { return false; }
        if (cJSON_GetArraySize(item) < 4) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!cJSON_IsNumber(el)) { return false; }
            if (el->valuedouble < -32768.0 || el->valuedouble > 32767.0) { return false; }
            out->channels_mv[out->channels_mv_count] = (int16_t) el->valuedouble;
            out->channels_mv_count++;
        }
    }
    return true;
}

/** Build the JSON object of one sensors_adc for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *sensors_adc_to_json(const sensors_adc_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON *channels_mv_arr = cJSON_AddArrayToObject(root, "channelsMv");
    for (int i = 0; channels_mv_arr != NULL && i < in->channels_mv_count; i++) {
        cJSON_AddItemToArray(channels_mv_arr, cJSON_CreateNumber((double) in->channels_mv[i]));
    }
    return root;
}

/** Print one sensors_adc as sensors_adc_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void sensors_adc_write(const sensors_adc_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "channelsMv");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->channels_mv_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        gen_json_int(out, (int64_t) in->channels_mv[i]);
    }
    gen_json_put(out, "]", 1);
    gen_json_put(out, "}", 1);
}

typedef struct {
    char device_id[33];
    uint32_t boot;
    uint32_t uptime_s;
    int64_t utc_ms;
    sensors_gps_t gps;
    sensors_place_t place;
    sensors_ir_t ir;
    sensors_motion_t motion;
    sensors_adc_t adc;
    bool has_utc_ms;
    bool has_place;
    bool has_motion;
    bool has_adc;
} sensors_t;

/** Fill out from a parsed sensors object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool sensors_from_json(const cJSON *root, sensors_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "deviceId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->device_id)) { return false; }
        strcpy(out->device_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "boot");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->boot = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "uptimeS");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->uptime_s = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "utcMs");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 9007199254740991.0) { return false; }
        out->utc_ms = (int64_t) item->valuedouble;
        out->has_utc_ms = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "gps");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!sensors_gps_from_json(item, &out->gps)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "place");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!sensors_place_from_json(item, &out->place)) { return false; }
        out->has_place = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "ir");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!sensors_ir_from_json(item, &out->ir)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "motion");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!sensors_motion_from_json(item, &out->motion)) { return false; }
        out->has_motion = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "adc");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!sensors_adc_from_json(item, &out->adc)) { return false; }
        out->has_adc = true;
    }
    return true;
}

/** Build the JSON object of one sensors for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *sensors_to_json(const sensors_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "deviceId", in->device_id);
    cJSON_AddNumberToObject(root, "boot", (double) in->boot);
    cJSON_AddNumberToObject(root, "uptimeS", (double) in->uptime_s);
    if (in->has_utc_ms) {
        cJSON_AddNumberToObject(root, "utcMs", (double) in->utc_ms);
    }
    cJSON_AddItemToObject(root, "gps", sensors_gps_to_json(&in->gps));
    if (in->has_place) {
        cJSON_AddItemToObject(root, "place", sensors_place_to_json(&in->place));
    }
    cJSON_AddItemToObject(root, "ir", sensors_ir_to_json(&in->ir));
    if (in->has_motion) {
        cJSON_AddItemToObject(root, "motion", sensors_motion_to_json(&in->motion));
    }
    if (in->has_adc) {
        cJSON_AddItemToObject(root, "adc", sensors_adc_to_json(&in->adc));
    }
    return root;
}

/** Print one sensors as sensors_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void sensors_write(const sensors_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "deviceId");
    gen_json_text(out, in->device_id);
    gen_json_key(out, &first, "boot");
    gen_json_int(out, (int64_t) in->boot);
    gen_json_key(out, &first, "uptimeS");
    gen_json_int(out, (int64_t) in->uptime_s);
    if (in->has_utc_ms) {
        gen_json_key(out, &first, "utcMs");
        gen_json_int(out, (int64_t) in->utc_ms);
    }
    gen_json_key(out, &first, "gps");
    sensors_gps_write(&in->gps, out);
    if (in->has_place) {
        gen_json_key(out, &first, "place");
        sensors_place_write(&in->place, out);
    }
    gen_json_key(out, &first, "ir");
    sensors_ir_write(&in->ir, out);
    if (in->has_motion) {
        gen_json_key(out, &first, "motion");
        sensors_motion_write(&in->motion, out);
    }
    if (in->has_adc) {
        gen_json_key(out, &first, "adc");
        sensors_adc_write(&in->adc, out);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_SENSORS_TEXT_MAX_BYTES 814 // no string escaped

typedef struct {
    capture_t capture;
    detections_t detections;
    quality_t quality;
    sensors_t sensors;
    entry_t entry;
    bool has_detections;
    bool has_quality;
    bool has_sensors;
    bool has_entry;
} record_t;

/** Fill out from a parsed record object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool record_from_json(const cJSON *root, record_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "capture");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!capture_from_json(item, &out->capture)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "detections");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!detections_from_json(item, &out->detections)) { return false; }
        out->has_detections = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "quality");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!quality_from_json(item, &out->quality)) { return false; }
        out->has_quality = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "sensors");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!sensors_from_json(item, &out->sensors)) { return false; }
        out->has_sensors = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "entry");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!entry_from_json(item, &out->entry)) { return false; }
        out->has_entry = true;
    }
    return true;
}

/** Build the JSON object of one record for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *record_to_json(const record_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddItemToObject(root, "capture", capture_to_json(&in->capture));
    if (in->has_detections) {
        cJSON_AddItemToObject(root, "detections", detections_to_json(&in->detections));
    }
    if (in->has_quality) {
        cJSON_AddItemToObject(root, "quality", quality_to_json(&in->quality));
    }
    if (in->has_sensors) {
        cJSON_AddItemToObject(root, "sensors", sensors_to_json(&in->sensors));
    }
    if (in->has_entry) {
        cJSON_AddItemToObject(root, "entry", entry_to_json(&in->entry));
    }
    return root;
}

/** Print one record as record_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void record_write(const record_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "capture");
    capture_write(&in->capture, out);
    if (in->has_detections) {
        gen_json_key(out, &first, "detections");
        detections_write(&in->detections, out);
    }
    if (in->has_quality) {
        gen_json_key(out, &first, "quality");
        quality_write(&in->quality, out);
    }
    if (in->has_sensors) {
        gen_json_key(out, &first, "sensors");
        sensors_write(&in->sensors, out);
    }
    if (in->has_entry) {
        gen_json_key(out, &first, "entry");
        entry_write(&in->entry, out);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_RECORD_TEXT_MAX_BYTES 5192 // no string escaped

typedef enum {
    RECORDER_ANSWER_OP_ADD = 0,
    RECORDER_ANSWER_OP_EDIT = 1,
    RECORDER_ANSWER_OP_REMOVE = 2,
    RECORDER_ANSWER_OP_ENROL = 3,
    RECORDER_ANSWER_OP_COUNT = 4,
} recorder_answer_op_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *recorder_answer_op_str(recorder_answer_op_t v)
{
    switch (v) {
    case RECORDER_ANSWER_OP_ADD: return "ADD";
    case RECORDER_ANSWER_OP_EDIT: return "EDIT";
    case RECORDER_ANSWER_OP_REMOVE: return "REMOVE";
    case RECORDER_ANSWER_OP_ENROL: return "ENROL";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool recorder_answer_op_parse(const char *s, recorder_answer_op_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "ADD") == 0) { *out = RECORDER_ANSWER_OP_ADD; return true; }
    if (strcmp(s, "EDIT") == 0) { *out = RECORDER_ANSWER_OP_EDIT; return true; }
    if (strcmp(s, "REMOVE") == 0) { *out = RECORDER_ANSWER_OP_REMOVE; return true; }
    if (strcmp(s, "ENROL") == 0) { *out = RECORDER_ANSWER_OP_ENROL; return true; }
    return false;
}

typedef enum {
    RECORDER_ANSWER_STATE_ADDED = 0,
    RECORDER_ANSWER_STATE_EDITED = 1,
    RECORDER_ANSWER_STATE_REMOVED = 2,
    RECORDER_ANSWER_STATE_FULL = 3,
    RECORDER_ANSWER_STATE_NOT_FOUND = 4,
    RECORDER_ANSWER_STATE_NO_OWNER = 5,
    RECORDER_ANSWER_STATE_REFUSED = 6,
    RECORDER_ANSWER_STATE_OPENED = 7,
    RECORDER_ANSWER_STATE_COUNT = 8,
} recorder_answer_state_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *recorder_answer_state_str(recorder_answer_state_t v)
{
    switch (v) {
    case RECORDER_ANSWER_STATE_ADDED: return "ADDED";
    case RECORDER_ANSWER_STATE_EDITED: return "EDITED";
    case RECORDER_ANSWER_STATE_REMOVED: return "REMOVED";
    case RECORDER_ANSWER_STATE_FULL: return "FULL";
    case RECORDER_ANSWER_STATE_NOT_FOUND: return "NOT_FOUND";
    case RECORDER_ANSWER_STATE_NO_OWNER: return "NO_OWNER";
    case RECORDER_ANSWER_STATE_REFUSED: return "REFUSED";
    case RECORDER_ANSWER_STATE_OPENED: return "OPENED";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool recorder_answer_state_parse(const char *s, recorder_answer_state_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "ADDED") == 0) { *out = RECORDER_ANSWER_STATE_ADDED; return true; }
    if (strcmp(s, "EDITED") == 0) { *out = RECORDER_ANSWER_STATE_EDITED; return true; }
    if (strcmp(s, "REMOVED") == 0) { *out = RECORDER_ANSWER_STATE_REMOVED; return true; }
    if (strcmp(s, "FULL") == 0) { *out = RECORDER_ANSWER_STATE_FULL; return true; }
    if (strcmp(s, "NOT_FOUND") == 0) { *out = RECORDER_ANSWER_STATE_NOT_FOUND; return true; }
    if (strcmp(s, "NO_OWNER") == 0) { *out = RECORDER_ANSWER_STATE_NO_OWNER; return true; }
    if (strcmp(s, "REFUSED") == 0) { *out = RECORDER_ANSWER_STATE_REFUSED; return true; }
    if (strcmp(s, "OPENED") == 0) { *out = RECORDER_ANSWER_STATE_OPENED; return true; }
    return false;
}

typedef struct {
    recorder_answer_op_t op;
    recorder_answer_state_t state;
    char code[10];
    bool has_code;
} recorder_answer_t;

/** Fill out from a parsed recorder_answer object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool recorder_answer_from_json(const cJSON *root, recorder_answer_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "op");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !recorder_answer_op_parse(item->valuestring, &out->op)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "state");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !recorder_answer_state_parse(item->valuestring, &out->state)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "code");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->code)) { return false; }
        strcpy(out->code, item->valuestring);
        out->has_code = true;
    }
    return true;
}

/** Build the JSON object of one recorder_answer for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *recorder_answer_to_json(const recorder_answer_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "op", recorder_answer_op_str(in->op));
    cJSON_AddStringToObject(root, "state", recorder_answer_state_str(in->state));
    if (in->has_code) {
        cJSON_AddStringToObject(root, "code", in->code);
    }
    return root;
}

/** Print one recorder_answer as recorder_answer_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void recorder_answer_write(const recorder_answer_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "op");
    gen_json_text(out, recorder_answer_op_str(in->op));
    gen_json_key(out, &first, "state");
    gen_json_text(out, recorder_answer_state_str(in->state));
    if (in->has_code) {
        gen_json_key(out, &first, "code");
        gen_json_text(out, in->code);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_RECORDER_ANSWER_TEXT_MAX_BYTES 54 // no string escaped

typedef enum {
    RECORDER_ASK_OP_ADD = 0,
    RECORDER_ASK_OP_EDIT = 1,
    RECORDER_ASK_OP_REMOVE = 2,
    RECORDER_ASK_OP_ENROL = 3,
    RECORDER_ASK_OP_COUNT = 4,
} recorder_ask_op_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *recorder_ask_op_str(recorder_ask_op_t v)
{
    switch (v) {
    case RECORDER_ASK_OP_ADD: return "ADD";
    case RECORDER_ASK_OP_EDIT: return "EDIT";
    case RECORDER_ASK_OP_REMOVE: return "REMOVE";
    case RECORDER_ASK_OP_ENROL: return "ENROL";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool recorder_ask_op_parse(const char *s, recorder_ask_op_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "ADD") == 0) { *out = RECORDER_ASK_OP_ADD; return true; }
    if (strcmp(s, "EDIT") == 0) { *out = RECORDER_ASK_OP_EDIT; return true; }
    if (strcmp(s, "REMOVE") == 0) { *out = RECORDER_ASK_OP_REMOVE; return true; }
    if (strcmp(s, "ENROL") == 0) { *out = RECORDER_ASK_OP_ENROL; return true; }
    return false;
}

typedef enum {
    RECORDER_ASK_GENDER_MALE = 0,
    RECORDER_ASK_GENDER_FEMALE = 1,
    RECORDER_ASK_GENDER_COUNT = 2,
} recorder_ask_gender_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *recorder_ask_gender_str(recorder_ask_gender_t v)
{
    switch (v) {
    case RECORDER_ASK_GENDER_MALE: return "MALE";
    case RECORDER_ASK_GENDER_FEMALE: return "FEMALE";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool recorder_ask_gender_parse(const char *s, recorder_ask_gender_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "MALE") == 0) { *out = RECORDER_ASK_GENDER_MALE; return true; }
    if (strcmp(s, "FEMALE") == 0) { *out = RECORDER_ASK_GENDER_FEMALE; return true; }
    return false;
}

typedef enum {
    RECORDER_ASK_REGION_BAC = 0,
    RECORDER_ASK_REGION_TRUNG = 1,
    RECORDER_ASK_REGION_NAM = 2,
    RECORDER_ASK_REGION_COUNT = 3,
} recorder_ask_region_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *recorder_ask_region_str(recorder_ask_region_t v)
{
    switch (v) {
    case RECORDER_ASK_REGION_BAC: return "BAC";
    case RECORDER_ASK_REGION_TRUNG: return "TRUNG";
    case RECORDER_ASK_REGION_NAM: return "NAM";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool recorder_ask_region_parse(const char *s, recorder_ask_region_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "BAC") == 0) { *out = RECORDER_ASK_REGION_BAC; return true; }
    if (strcmp(s, "TRUNG") == 0) { *out = RECORDER_ASK_REGION_TRUNG; return true; }
    if (strcmp(s, "NAM") == 0) { *out = RECORDER_ASK_REGION_NAM; return true; }
    return false;
}

typedef struct {
    recorder_ask_op_t op;
    char code[10];
    char name[129];
    recorder_ask_gender_t gender;
    recorder_ask_region_t region;
    uint16_t birth_year;
    bool consent;
    bool has_code;
    bool has_name;
    bool has_gender;
    bool has_region;
    bool has_birth_year;
    bool has_consent;
} recorder_ask_t;

/** Fill out from a parsed recorder_ask object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool recorder_ask_from_json(const cJSON *root, recorder_ask_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "op");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !recorder_ask_op_parse(item->valuestring, &out->op)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "code");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->code)) { return false; }
        strcpy(out->code, item->valuestring);
        out->has_code = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "name");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->name)) { return false; }
        strcpy(out->name, item->valuestring);
        out->has_name = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "gender");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !recorder_ask_gender_parse(item->valuestring, &out->gender)) { return false; }
        out->has_gender = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "region");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !recorder_ask_region_parse(item->valuestring, &out->region)) { return false; }
        out->has_region = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "birthYear");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1900.0 || item->valuedouble > 2100.0) { return false; }
        out->birth_year = (uint16_t) item->valuedouble;
        out->has_birth_year = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "consent");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->consent = cJSON_IsTrue(item);
        out->has_consent = true;
    }
    return true;
}

/** Build the JSON object of one recorder_ask for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *recorder_ask_to_json(const recorder_ask_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "op", recorder_ask_op_str(in->op));
    if (in->has_code) {
        cJSON_AddStringToObject(root, "code", in->code);
    }
    if (in->has_name) {
        cJSON_AddStringToObject(root, "name", in->name);
    }
    if (in->has_gender) {
        cJSON_AddStringToObject(root, "gender", recorder_ask_gender_str(in->gender));
    }
    if (in->has_region) {
        cJSON_AddStringToObject(root, "region", recorder_ask_region_str(in->region));
    }
    if (in->has_birth_year) {
        cJSON_AddNumberToObject(root, "birthYear", (double) in->birth_year);
    }
    if (in->has_consent) {
        cJSON_AddBoolToObject(root, "consent", in->consent);
    }
    return root;
}

/** Print one recorder_ask as recorder_ask_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void recorder_ask_write(const recorder_ask_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "op");
    gen_json_text(out, recorder_ask_op_str(in->op));
    if (in->has_code) {
        gen_json_key(out, &first, "code");
        gen_json_text(out, in->code);
    }
    if (in->has_name) {
        gen_json_key(out, &first, "name");
        gen_json_text(out, in->name);
    }
    if (in->has_gender) {
        gen_json_key(out, &first, "gender");
        gen_json_text(out, recorder_ask_gender_str(in->gender));
    }
    if (in->has_region) {
        gen_json_key(out, &first, "region");
        gen_json_text(out, recorder_ask_region_str(in->region));
    }
    if (in->has_birth_year) {
        gen_json_key(out, &first, "birthYear");
        gen_json_int(out, (int64_t) in->birth_year);
    }
    if (in->has_consent) {
        gen_json_key(out, &first, "consent");
        gen_json_bool(out, in->consent);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_RECORDER_ASK_TEXT_MAX_BYTES 240 // no string escaped

typedef struct {
    char id[33];
    char text[513];
} responses_responses_item_t;

/** Fill out from a parsed responses_responses object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool responses_responses_item_from_json(const cJSON *root, responses_responses_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "id");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->id)) { return false; }
        strcpy(out->id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "text");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->text)) { return false; }
        strcpy(out->text, item->valuestring);
    }
    return true;
}

/** Build the JSON object of one responses_responses for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *responses_responses_item_to_json(const responses_responses_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "id", in->id);
    cJSON_AddStringToObject(root, "text", in->text);
    return root;
}

/** Print one responses_responses as responses_responses_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void responses_responses_item_write(const responses_responses_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "id");
    gen_json_text(out, in->id);
    gen_json_key(out, &first, "text");
    gen_json_text(out, in->text);
    gen_json_put(out, "}", 1);
}

typedef struct {
    uint32_t version;
    responses_responses_item_t responses[64];
    uint8_t responses_count;
} responses_t;

/** Fill out from a parsed responses object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool responses_from_json(const cJSON *root, responses_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "version");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 2147483647.0) { return false; }
        out->version = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "responses");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 64) { return false; }
        if (cJSON_GetArraySize(item) < 1) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!responses_responses_item_from_json(el, &out->responses[out->responses_count])) { return false; }
            out->responses_count++;
        }
    }
    return true;
}

/** Build the JSON object of one responses for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *responses_to_json(const responses_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "version", (double) in->version);
    cJSON *responses_arr = cJSON_AddArrayToObject(root, "responses");
    for (int i = 0; responses_arr != NULL && i < in->responses_count; i++) {
        cJSON_AddItemToArray(responses_arr, responses_responses_item_to_json(&in->responses[i]));
    }
    return root;
}

/** Print one responses as responses_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void responses_write(const responses_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "version");
    gen_json_int(out, (int64_t) in->version);
    gen_json_key(out, &first, "responses");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->responses_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        responses_responses_item_write(&in->responses[i], out);
    }
    gen_json_put(out, "]", 1);
    gen_json_put(out, "}", 1);
}

#define GEN_RESPONSES_TEXT_MAX_BYTES 36132 // no string escaped

typedef struct {
    uint16_t phrases;
    uint8_t styles;
    uint8_t takes;
    uint16_t near;
    bool has_near;
} sample_plan_work_t;

/** Fill out from a parsed sample_plan_work object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool sample_plan_work_from_json(const cJSON *root, sample_plan_work_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "phrases");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 10000.0) { return false; }
        out->phrases = (uint16_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "styles");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 7.0) { return false; }
        out->styles = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "takes");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 10.0) { return false; }
        out->takes = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "near");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 10000.0) { return false; }
        out->near = (uint16_t) item->valuedouble;
        out->has_near = true;
    }
    return true;
}

/** Build the JSON object of one sample_plan_work for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *sample_plan_work_to_json(const sample_plan_work_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "phrases", (double) in->phrases);
    cJSON_AddNumberToObject(root, "styles", (double) in->styles);
    cJSON_AddNumberToObject(root, "takes", (double) in->takes);
    if (in->has_near) {
        cJSON_AddNumberToObject(root, "near", (double) in->near);
    }
    return root;
}

/** Print one sample_plan_work as sample_plan_work_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void sample_plan_work_write(const sample_plan_work_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "phrases");
    gen_json_int(out, (int64_t) in->phrases);
    gen_json_key(out, &first, "styles");
    gen_json_int(out, (int64_t) in->styles);
    gen_json_key(out, &first, "takes");
    gen_json_int(out, (int64_t) in->takes);
    if (in->has_near) {
        gen_json_key(out, &first, "near");
        gen_json_int(out, (int64_t) in->near);
    }
    gen_json_put(out, "}", 1);
}

typedef enum {
    SAMPLE_PLAN_PEOPLE_ITEM_GENDER_MALE = 0,
    SAMPLE_PLAN_PEOPLE_ITEM_GENDER_FEMALE = 1,
    SAMPLE_PLAN_PEOPLE_ITEM_GENDER_COUNT = 2,
} sample_plan_people_item_gender_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *sample_plan_people_item_gender_str(sample_plan_people_item_gender_t v)
{
    switch (v) {
    case SAMPLE_PLAN_PEOPLE_ITEM_GENDER_MALE: return "MALE";
    case SAMPLE_PLAN_PEOPLE_ITEM_GENDER_FEMALE: return "FEMALE";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool sample_plan_people_item_gender_parse(const char *s, sample_plan_people_item_gender_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "MALE") == 0) { *out = SAMPLE_PLAN_PEOPLE_ITEM_GENDER_MALE; return true; }
    if (strcmp(s, "FEMALE") == 0) { *out = SAMPLE_PLAN_PEOPLE_ITEM_GENDER_FEMALE; return true; }
    return false;
}

typedef enum {
    SAMPLE_PLAN_PEOPLE_ITEM_REGION_BAC = 0,
    SAMPLE_PLAN_PEOPLE_ITEM_REGION_TRUNG = 1,
    SAMPLE_PLAN_PEOPLE_ITEM_REGION_NAM = 2,
    SAMPLE_PLAN_PEOPLE_ITEM_REGION_COUNT = 3,
} sample_plan_people_item_region_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *sample_plan_people_item_region_str(sample_plan_people_item_region_t v)
{
    switch (v) {
    case SAMPLE_PLAN_PEOPLE_ITEM_REGION_BAC: return "BAC";
    case SAMPLE_PLAN_PEOPLE_ITEM_REGION_TRUNG: return "TRUNG";
    case SAMPLE_PLAN_PEOPLE_ITEM_REGION_NAM: return "NAM";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool sample_plan_people_item_region_parse(const char *s, sample_plan_people_item_region_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "BAC") == 0) { *out = SAMPLE_PLAN_PEOPLE_ITEM_REGION_BAC; return true; }
    if (strcmp(s, "TRUNG") == 0) { *out = SAMPLE_PLAN_PEOPLE_ITEM_REGION_TRUNG; return true; }
    if (strcmp(s, "NAM") == 0) { *out = SAMPLE_PLAN_PEOPLE_ITEM_REGION_NAM; return true; }
    return false;
}

typedef struct {
    char code[10];
    char name[129];
    sample_plan_people_item_gender_t gender;
    sample_plan_people_item_region_t region;
    uint16_t birth_year;
    bool voiceprint;
    bool has_gender;
    bool has_region;
    bool has_birth_year;
    bool has_voiceprint;
} sample_plan_people_item_t;

/** Fill out from a parsed sample_plan_people object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool sample_plan_people_item_from_json(const cJSON *root, sample_plan_people_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "code");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->code)) { return false; }
        strcpy(out->code, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "name");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->name)) { return false; }
        strcpy(out->name, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "gender");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !sample_plan_people_item_gender_parse(item->valuestring, &out->gender)) { return false; }
        out->has_gender = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "region");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !sample_plan_people_item_region_parse(item->valuestring, &out->region)) { return false; }
        out->has_region = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "birthYear");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1900.0 || item->valuedouble > 2100.0) { return false; }
        out->birth_year = (uint16_t) item->valuedouble;
        out->has_birth_year = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "voiceprint");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->voiceprint = cJSON_IsTrue(item);
        out->has_voiceprint = true;
    }
    return true;
}

/** Build the JSON object of one sample_plan_people for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *sample_plan_people_item_to_json(const sample_plan_people_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "code", in->code);
    cJSON_AddStringToObject(root, "name", in->name);
    if (in->has_gender) {
        cJSON_AddStringToObject(root, "gender", sample_plan_people_item_gender_str(in->gender));
    }
    if (in->has_region) {
        cJSON_AddStringToObject(root, "region", sample_plan_people_item_region_str(in->region));
    }
    if (in->has_birth_year) {
        cJSON_AddNumberToObject(root, "birthYear", (double) in->birth_year);
    }
    if (in->has_voiceprint) {
        cJSON_AddBoolToObject(root, "voiceprint", in->voiceprint);
    }
    return root;
}

/** Print one sample_plan_people as sample_plan_people_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void sample_plan_people_item_write(const sample_plan_people_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "code");
    gen_json_text(out, in->code);
    gen_json_key(out, &first, "name");
    gen_json_text(out, in->name);
    if (in->has_gender) {
        gen_json_key(out, &first, "gender");
        gen_json_text(out, sample_plan_people_item_gender_str(in->gender));
    }
    if (in->has_region) {
        gen_json_key(out, &first, "region");
        gen_json_text(out, sample_plan_people_item_region_str(in->region));
    }
    if (in->has_birth_year) {
        gen_json_key(out, &first, "birthYear");
        gen_json_int(out, (int64_t) in->birth_year);
    }
    if (in->has_voiceprint) {
        gen_json_key(out, &first, "voiceprint");
        gen_json_bool(out, in->voiceprint);
    }
    gen_json_put(out, "}", 1);
}

typedef enum {
    SAMPLE_PLAN_ITEMS_ITEM_STYLE_NORMAL = 0,
    SAMPLE_PLAN_ITEMS_ITEM_STYLE_LOUD = 1,
    SAMPLE_PLAN_ITEMS_ITEM_STYLE_SOFT = 2,
    SAMPLE_PLAN_ITEMS_ITEM_STYLE_LOW_PITCH = 3,
    SAMPLE_PLAN_ITEMS_ITEM_STYLE_HIGH_PITCH = 4,
    SAMPLE_PLAN_ITEMS_ITEM_STYLE_FAR = 5,
    SAMPLE_PLAN_ITEMS_ITEM_STYLE_NEAR = 6,
    SAMPLE_PLAN_ITEMS_ITEM_STYLE_COUNT = 7,
} sample_plan_items_item_style_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *sample_plan_items_item_style_str(sample_plan_items_item_style_t v)
{
    switch (v) {
    case SAMPLE_PLAN_ITEMS_ITEM_STYLE_NORMAL: return "NORMAL";
    case SAMPLE_PLAN_ITEMS_ITEM_STYLE_LOUD: return "LOUD";
    case SAMPLE_PLAN_ITEMS_ITEM_STYLE_SOFT: return "SOFT";
    case SAMPLE_PLAN_ITEMS_ITEM_STYLE_LOW_PITCH: return "LOW_PITCH";
    case SAMPLE_PLAN_ITEMS_ITEM_STYLE_HIGH_PITCH: return "HIGH_PITCH";
    case SAMPLE_PLAN_ITEMS_ITEM_STYLE_FAR: return "FAR";
    case SAMPLE_PLAN_ITEMS_ITEM_STYLE_NEAR: return "NEAR";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool sample_plan_items_item_style_parse(const char *s, sample_plan_items_item_style_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "NORMAL") == 0) { *out = SAMPLE_PLAN_ITEMS_ITEM_STYLE_NORMAL; return true; }
    if (strcmp(s, "LOUD") == 0) { *out = SAMPLE_PLAN_ITEMS_ITEM_STYLE_LOUD; return true; }
    if (strcmp(s, "SOFT") == 0) { *out = SAMPLE_PLAN_ITEMS_ITEM_STYLE_SOFT; return true; }
    if (strcmp(s, "LOW_PITCH") == 0) { *out = SAMPLE_PLAN_ITEMS_ITEM_STYLE_LOW_PITCH; return true; }
    if (strcmp(s, "HIGH_PITCH") == 0) { *out = SAMPLE_PLAN_ITEMS_ITEM_STYLE_HIGH_PITCH; return true; }
    if (strcmp(s, "FAR") == 0) { *out = SAMPLE_PLAN_ITEMS_ITEM_STYLE_FAR; return true; }
    if (strcmp(s, "NEAR") == 0) { *out = SAMPLE_PLAN_ITEMS_ITEM_STYLE_NEAR; return true; }
    return false;
}

typedef enum {
    SAMPLE_PLAN_ITEMS_ITEM_ENROL_COMMAND = 0,
    SAMPLE_PLAN_ITEMS_ITEM_ENROL_PASSAGE = 1,
    SAMPLE_PLAN_ITEMS_ITEM_ENROL_COUNT = 2,
} sample_plan_items_item_enrol_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *sample_plan_items_item_enrol_str(sample_plan_items_item_enrol_t v)
{
    switch (v) {
    case SAMPLE_PLAN_ITEMS_ITEM_ENROL_COMMAND: return "COMMAND";
    case SAMPLE_PLAN_ITEMS_ITEM_ENROL_PASSAGE: return "PASSAGE";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool sample_plan_items_item_enrol_parse(const char *s, sample_plan_items_item_enrol_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "COMMAND") == 0) { *out = SAMPLE_PLAN_ITEMS_ITEM_ENROL_COMMAND; return true; }
    if (strcmp(s, "PASSAGE") == 0) { *out = SAMPLE_PLAN_ITEMS_ITEM_ENROL_PASSAGE; return true; }
    return false;
}

typedef struct {
    char take_id[37];
    uint8_t person;
    char text[193];
    sample_plan_items_item_style_t style;
    uint8_t take;
    bool again;
    sample_plan_items_item_enrol_t enrol;
    uint8_t part;
    uint8_t seconds;
    bool has_enrol;
    bool has_part;
    bool has_seconds;
} sample_plan_items_item_t;

/** Fill out from a parsed sample_plan object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool sample_plan_items_item_from_json(const cJSON *root, sample_plan_items_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "takeId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->take_id)) { return false; }
        strcpy(out->take_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "person");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 7.0) { return false; }
        out->person = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "text");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->text)) { return false; }
        strcpy(out->text, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "style");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !sample_plan_items_item_style_parse(item->valuestring, &out->style)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "take");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 10.0) { return false; }
        out->take = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "again");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->again = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "enrol");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !sample_plan_items_item_enrol_parse(item->valuestring, &out->enrol)) { return false; }
        out->has_enrol = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "part");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 10.0) { return false; }
        out->part = (uint8_t) item->valuedouble;
        out->has_part = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "seconds");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 30.0) { return false; }
        out->seconds = (uint8_t) item->valuedouble;
        out->has_seconds = true;
    }
    return true;
}

/** Build the JSON object of one sample_plan for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *sample_plan_items_item_to_json(const sample_plan_items_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "takeId", in->take_id);
    cJSON_AddNumberToObject(root, "person", (double) in->person);
    cJSON_AddStringToObject(root, "text", in->text);
    cJSON_AddStringToObject(root, "style", sample_plan_items_item_style_str(in->style));
    cJSON_AddNumberToObject(root, "take", (double) in->take);
    cJSON_AddBoolToObject(root, "again", in->again);
    if (in->has_enrol) {
        cJSON_AddStringToObject(root, "enrol", sample_plan_items_item_enrol_str(in->enrol));
    }
    if (in->has_part) {
        cJSON_AddNumberToObject(root, "part", (double) in->part);
    }
    if (in->has_seconds) {
        cJSON_AddNumberToObject(root, "seconds", (double) in->seconds);
    }
    return root;
}

/** Print one sample_plan as sample_plan_items_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void sample_plan_items_item_write(const sample_plan_items_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "takeId");
    gen_json_text(out, in->take_id);
    gen_json_key(out, &first, "person");
    gen_json_int(out, (int64_t) in->person);
    gen_json_key(out, &first, "text");
    gen_json_text(out, in->text);
    gen_json_key(out, &first, "style");
    gen_json_text(out, sample_plan_items_item_style_str(in->style));
    gen_json_key(out, &first, "take");
    gen_json_int(out, (int64_t) in->take);
    gen_json_key(out, &first, "again");
    gen_json_bool(out, in->again);
    if (in->has_enrol) {
        gen_json_key(out, &first, "enrol");
        gen_json_text(out, sample_plan_items_item_enrol_str(in->enrol));
    }
    if (in->has_part) {
        gen_json_key(out, &first, "part");
        gen_json_int(out, (int64_t) in->part);
    }
    if (in->has_seconds) {
        gen_json_key(out, &first, "seconds");
        gen_json_int(out, (int64_t) in->seconds);
    }
    gen_json_put(out, "}", 1);
}

typedef struct {
    uint8_t person;
} sample_plan_enrol_t;

/** Fill out from a parsed sample_plan_enrol object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool sample_plan_enrol_from_json(const cJSON *root, sample_plan_enrol_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "person");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 7.0) { return false; }
        out->person = (uint8_t) item->valuedouble;
    }
    return true;
}

/** Build the JSON object of one sample_plan_enrol for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *sample_plan_enrol_to_json(const sample_plan_enrol_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "person", (double) in->person);
    return root;
}

/** Print one sample_plan_enrol as sample_plan_enrol_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void sample_plan_enrol_write(const sample_plan_enrol_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "person");
    gen_json_int(out, (int64_t) in->person);
    gen_json_put(out, "}", 1);
}

typedef struct {
    uint32_t version;
    uint8_t seconds;
    sample_plan_work_t work;
    sample_plan_people_item_t people[8];
    uint8_t people_count;
    sample_plan_items_item_t items[48];
    uint8_t items_count;
    sample_plan_enrol_t enrol;
    bool has_work;
    bool has_enrol;
} sample_plan_t;

/** Fill out from a parsed sample_plan object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool sample_plan_from_json(const cJSON *root, sample_plan_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "version");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->version = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "seconds");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 30.0) { return false; }
        out->seconds = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "work");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!sample_plan_work_from_json(item, &out->work)) { return false; }
        out->has_work = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "people");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 8) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!sample_plan_people_item_from_json(el, &out->people[out->people_count])) { return false; }
            out->people_count++;
        }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "items");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 48) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!sample_plan_items_item_from_json(el, &out->items[out->items_count])) { return false; }
            out->items_count++;
        }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "enrol");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!sample_plan_enrol_from_json(item, &out->enrol)) { return false; }
        out->has_enrol = true;
    }
    return true;
}

/** Build the JSON object of one sample_plan for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *sample_plan_to_json(const sample_plan_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "version", (double) in->version);
    cJSON_AddNumberToObject(root, "seconds", (double) in->seconds);
    if (in->has_work) {
        cJSON_AddItemToObject(root, "work", sample_plan_work_to_json(&in->work));
    }
    cJSON *people_arr = cJSON_AddArrayToObject(root, "people");
    for (int i = 0; people_arr != NULL && i < in->people_count; i++) {
        cJSON_AddItemToArray(people_arr, sample_plan_people_item_to_json(&in->people[i]));
    }
    cJSON *items_arr = cJSON_AddArrayToObject(root, "items");
    for (int i = 0; items_arr != NULL && i < in->items_count; i++) {
        cJSON_AddItemToArray(items_arr, sample_plan_items_item_to_json(&in->items[i]));
    }
    if (in->has_enrol) {
        cJSON_AddItemToObject(root, "enrol", sample_plan_enrol_to_json(&in->enrol));
    }
    return root;
}

/** Print one sample_plan as sample_plan_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void sample_plan_write(const sample_plan_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "version");
    gen_json_int(out, (int64_t) in->version);
    gen_json_key(out, &first, "seconds");
    gen_json_int(out, (int64_t) in->seconds);
    if (in->has_work) {
        gen_json_key(out, &first, "work");
        sample_plan_work_write(&in->work, out);
    }
    gen_json_key(out, &first, "people");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->people_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        sample_plan_people_item_write(&in->people[i], out);
    }
    gen_json_put(out, "]", 1);
    gen_json_key(out, &first, "items");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->items_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        sample_plan_items_item_write(&in->items[i], out);
    }
    gen_json_put(out, "]", 1);
    if (in->has_enrol) {
        gen_json_key(out, &first, "enrol");
        sample_plan_enrol_write(&in->enrol, out);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_SAMPLE_PLAN_TEXT_MAX_BYTES 18729 // no string escaped

typedef enum {
    SAMPLE_RESULT_VERDICT_ACCEPTED = 0,
    SAMPLE_RESULT_VERDICT_REJECTED = 1,
    SAMPLE_RESULT_VERDICT_REVIEW = 2,
    SAMPLE_RESULT_VERDICT_FAILED = 3,
    SAMPLE_RESULT_VERDICT_COUNT = 4,
} sample_result_verdict_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *sample_result_verdict_str(sample_result_verdict_t v)
{
    switch (v) {
    case SAMPLE_RESULT_VERDICT_ACCEPTED: return "ACCEPTED";
    case SAMPLE_RESULT_VERDICT_REJECTED: return "REJECTED";
    case SAMPLE_RESULT_VERDICT_REVIEW: return "REVIEW";
    case SAMPLE_RESULT_VERDICT_FAILED: return "FAILED";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool sample_result_verdict_parse(const char *s, sample_result_verdict_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "ACCEPTED") == 0) { *out = SAMPLE_RESULT_VERDICT_ACCEPTED; return true; }
    if (strcmp(s, "REJECTED") == 0) { *out = SAMPLE_RESULT_VERDICT_REJECTED; return true; }
    if (strcmp(s, "REVIEW") == 0) { *out = SAMPLE_RESULT_VERDICT_REVIEW; return true; }
    if (strcmp(s, "FAILED") == 0) { *out = SAMPLE_RESULT_VERDICT_FAILED; return true; }
    return false;
}

typedef struct {
    char take_id[37];
    sample_result_verdict_t verdict;
    char reason[33];
    char heard[193];
    bool has_reason;
    bool has_heard;
} sample_result_t;

/** Fill out from a parsed sample_result object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool sample_result_from_json(const cJSON *root, sample_result_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "takeId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->take_id)) { return false; }
        strcpy(out->take_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "verdict");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !sample_result_verdict_parse(item->valuestring, &out->verdict)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "reason");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->reason)) { return false; }
        strcpy(out->reason, item->valuestring);
        out->has_reason = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "heard");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->heard)) { return false; }
        strcpy(out->heard, item->valuestring);
        out->has_heard = true;
    }
    return true;
}

/** Build the JSON object of one sample_result for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *sample_result_to_json(const sample_result_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "takeId", in->take_id);
    cJSON_AddStringToObject(root, "verdict", sample_result_verdict_str(in->verdict));
    if (in->has_reason) {
        cJSON_AddStringToObject(root, "reason", in->reason);
    }
    if (in->has_heard) {
        cJSON_AddStringToObject(root, "heard", in->heard);
    }
    return root;
}

/** Print one sample_result as sample_result_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void sample_result_write(const sample_result_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "takeId");
    gen_json_text(out, in->take_id);
    gen_json_key(out, &first, "verdict");
    gen_json_text(out, sample_result_verdict_str(in->verdict));
    if (in->has_reason) {
        gen_json_key(out, &first, "reason");
        gen_json_text(out, in->reason);
    }
    if (in->has_heard) {
        gen_json_key(out, &first, "heard");
        gen_json_text(out, in->heard);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_SAMPLE_RESULT_TEXT_MAX_BYTES 317 // no string escaped

typedef struct {
    char id[10];
    char name[125];
    bool enrolled;
} speaker_roster_speakers_item_t;

/** Fill out from a parsed speaker_roster_speakers object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool speaker_roster_speakers_item_from_json(const cJSON *root, speaker_roster_speakers_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "id");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->id)) { return false; }
        strcpy(out->id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "name");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->name)) { return false; }
        strcpy(out->name, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "enrolled");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->enrolled = cJSON_IsTrue(item);
    }
    return true;
}

/** Build the JSON object of one speaker_roster_speakers for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *speaker_roster_speakers_item_to_json(const speaker_roster_speakers_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "id", in->id);
    cJSON_AddStringToObject(root, "name", in->name);
    cJSON_AddBoolToObject(root, "enrolled", in->enrolled);
    return root;
}

/** Print one speaker_roster_speakers as speaker_roster_speakers_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void speaker_roster_speakers_item_write(const speaker_roster_speakers_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "id");
    gen_json_text(out, in->id);
    gen_json_key(out, &first, "name");
    gen_json_text(out, in->name);
    gen_json_key(out, &first, "enrolled");
    gen_json_bool(out, in->enrolled);
    gen_json_put(out, "}", 1);
}

typedef struct {
    char device_id[33];
    uint32_t version;
    bool check;
    speaker_roster_speakers_item_t speakers[8];
    uint8_t speakers_count;
    char enrolling_id[10];
    uint8_t enrol_count;
    bool has_enrolling_id;
    bool has_enrol_count;
} speaker_roster_t;

/** Fill out from a parsed speaker_roster object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool speaker_roster_from_json(const cJSON *root, speaker_roster_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "deviceId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->device_id)) { return false; }
        strcpy(out->device_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "version");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 2147483647.0) { return false; }
        out->version = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "check");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->check = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "speakers");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 8) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!speaker_roster_speakers_item_from_json(el, &out->speakers[out->speakers_count])) { return false; }
            out->speakers_count++;
        }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "enrollingId");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->enrolling_id)) { return false; }
        strcpy(out->enrolling_id, item->valuestring);
        out->has_enrolling_id = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "enrolCount");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 255.0) { return false; }
        out->enrol_count = (uint8_t) item->valuedouble;
        out->has_enrol_count = true;
    }
    return true;
}

/** Build the JSON object of one speaker_roster for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *speaker_roster_to_json(const speaker_roster_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "deviceId", in->device_id);
    cJSON_AddNumberToObject(root, "version", (double) in->version);
    cJSON_AddBoolToObject(root, "check", in->check);
    cJSON *speakers_arr = cJSON_AddArrayToObject(root, "speakers");
    for (int i = 0; speakers_arr != NULL && i < in->speakers_count; i++) {
        cJSON_AddItemToArray(speakers_arr, speaker_roster_speakers_item_to_json(&in->speakers[i]));
    }
    if (in->has_enrolling_id) {
        cJSON_AddStringToObject(root, "enrollingId", in->enrolling_id);
    }
    if (in->has_enrol_count) {
        cJSON_AddNumberToObject(root, "enrolCount", (double) in->enrol_count);
    }
    return root;
}

/** Print one speaker_roster as speaker_roster_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void speaker_roster_write(const speaker_roster_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "deviceId");
    gen_json_text(out, in->device_id);
    gen_json_key(out, &first, "version");
    gen_json_int(out, (int64_t) in->version);
    gen_json_key(out, &first, "check");
    gen_json_bool(out, in->check);
    gen_json_key(out, &first, "speakers");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->speakers_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        speaker_roster_speakers_item_write(&in->speakers[i], out);
    }
    gen_json_put(out, "]", 1);
    if (in->has_enrolling_id) {
        gen_json_key(out, &first, "enrollingId");
        gen_json_text(out, in->enrolling_id);
    }
    if (in->has_enrol_count) {
        gen_json_key(out, &first, "enrolCount");
        gen_json_int(out, (int64_t) in->enrol_count);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_SPEAKER_ROSTER_TEXT_MAX_BYTES 1498 // no string escaped

typedef struct {
    char id[10];
    char name[125];
} speaker_set_speakers_item_t;

/** Fill out from a parsed speaker_set_speakers object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool speaker_set_speakers_item_from_json(const cJSON *root, speaker_set_speakers_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "id");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->id)) { return false; }
        strcpy(out->id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "name");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->name)) { return false; }
        strcpy(out->name, item->valuestring);
    }
    return true;
}

/** Build the JSON object of one speaker_set_speakers for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *speaker_set_speakers_item_to_json(const speaker_set_speakers_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "id", in->id);
    cJSON_AddStringToObject(root, "name", in->name);
    return root;
}

/** Print one speaker_set_speakers as speaker_set_speakers_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void speaker_set_speakers_item_write(const speaker_set_speakers_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "id");
    gen_json_text(out, in->id);
    gen_json_key(out, &first, "name");
    gen_json_text(out, in->name);
    gen_json_put(out, "}", 1);
}

typedef struct {
    uint32_t version;
    bool check;
    speaker_set_speakers_item_t speakers[8];
    uint8_t speakers_count;
} speaker_set_t;

/** Fill out from a parsed speaker_set object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool speaker_set_from_json(const cJSON *root, speaker_set_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "version");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 2147483647.0) { return false; }
        out->version = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "check");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->check = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "speakers");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 8) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!speaker_set_speakers_item_from_json(el, &out->speakers[out->speakers_count])) { return false; }
            out->speakers_count++;
        }
    }
    return true;
}

/** Build the JSON object of one speaker_set for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *speaker_set_to_json(const speaker_set_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "version", (double) in->version);
    cJSON_AddBoolToObject(root, "check", in->check);
    cJSON *speakers_arr = cJSON_AddArrayToObject(root, "speakers");
    for (int i = 0; speakers_arr != NULL && i < in->speakers_count; i++) {
        cJSON_AddItemToArray(speakers_arr, speaker_set_speakers_item_to_json(&in->speakers[i]));
    }
    return root;
}

/** Print one speaker_set as speaker_set_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void speaker_set_write(const speaker_set_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "version");
    gen_json_int(out, (int64_t) in->version);
    gen_json_key(out, &first, "check");
    gen_json_bool(out, in->check);
    gen_json_key(out, &first, "speakers");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->speakers_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        speaker_set_speakers_item_write(&in->speakers[i], out);
    }
    gen_json_put(out, "]", 1);
    gen_json_put(out, "}", 1);
}

#define GEN_SPEAKER_SET_TEXT_MAX_BYTES 1273 // no string escaped

typedef enum {
    STATUS_STATE_ONLINE = 0,
    STATUS_STATE_OFFLINE = 1,
    STATUS_STATE_COUNT = 2,
} status_state_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *status_state_str(status_state_t v)
{
    switch (v) {
    case STATUS_STATE_ONLINE: return "ONLINE";
    case STATUS_STATE_OFFLINE: return "OFFLINE";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool status_state_parse(const char *s, status_state_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "ONLINE") == 0) { *out = STATUS_STATE_ONLINE; return true; }
    if (strcmp(s, "OFFLINE") == 0) { *out = STATUS_STATE_OFFLINE; return true; }
    return false;
}

typedef enum {
    STATUS_LAST_OTA_RESULT_NONE = 0,
    STATUS_LAST_OTA_RESULT_OK = 1,
    STATUS_LAST_OTA_RESULT_NO_LINK = 2,
    STATUS_LAST_OTA_RESULT_FETCH_FAILED = 3,
    STATUS_LAST_OTA_RESULT_SIZE_MISMATCH = 4,
    STATUS_LAST_OTA_RESULT_SHA256_MISMATCH = 5,
    STATUS_LAST_OTA_RESULT_IMAGE_INVALID = 6,
    STATUS_LAST_OTA_RESULT_WRITE_FAILED = 7,
    STATUS_LAST_OTA_RESULT_ROLLED_BACK = 8,
    STATUS_LAST_OTA_RESULT_REFUSED = 9,
    STATUS_LAST_OTA_RESULT_COUNT = 10,
} status_last_ota_result_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *status_last_ota_result_str(status_last_ota_result_t v)
{
    switch (v) {
    case STATUS_LAST_OTA_RESULT_NONE: return "NONE";
    case STATUS_LAST_OTA_RESULT_OK: return "OK";
    case STATUS_LAST_OTA_RESULT_NO_LINK: return "NO_LINK";
    case STATUS_LAST_OTA_RESULT_FETCH_FAILED: return "FETCH_FAILED";
    case STATUS_LAST_OTA_RESULT_SIZE_MISMATCH: return "SIZE_MISMATCH";
    case STATUS_LAST_OTA_RESULT_SHA256_MISMATCH: return "SHA256_MISMATCH";
    case STATUS_LAST_OTA_RESULT_IMAGE_INVALID: return "IMAGE_INVALID";
    case STATUS_LAST_OTA_RESULT_WRITE_FAILED: return "WRITE_FAILED";
    case STATUS_LAST_OTA_RESULT_ROLLED_BACK: return "ROLLED_BACK";
    case STATUS_LAST_OTA_RESULT_REFUSED: return "REFUSED";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool status_last_ota_result_parse(const char *s, status_last_ota_result_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "NONE") == 0) { *out = STATUS_LAST_OTA_RESULT_NONE; return true; }
    if (strcmp(s, "OK") == 0) { *out = STATUS_LAST_OTA_RESULT_OK; return true; }
    if (strcmp(s, "NO_LINK") == 0) { *out = STATUS_LAST_OTA_RESULT_NO_LINK; return true; }
    if (strcmp(s, "FETCH_FAILED") == 0) { *out = STATUS_LAST_OTA_RESULT_FETCH_FAILED; return true; }
    if (strcmp(s, "SIZE_MISMATCH") == 0) { *out = STATUS_LAST_OTA_RESULT_SIZE_MISMATCH; return true; }
    if (strcmp(s, "SHA256_MISMATCH") == 0) { *out = STATUS_LAST_OTA_RESULT_SHA256_MISMATCH; return true; }
    if (strcmp(s, "IMAGE_INVALID") == 0) { *out = STATUS_LAST_OTA_RESULT_IMAGE_INVALID; return true; }
    if (strcmp(s, "WRITE_FAILED") == 0) { *out = STATUS_LAST_OTA_RESULT_WRITE_FAILED; return true; }
    if (strcmp(s, "ROLLED_BACK") == 0) { *out = STATUS_LAST_OTA_RESULT_ROLLED_BACK; return true; }
    if (strcmp(s, "REFUSED") == 0) { *out = STATUS_LAST_OTA_RESULT_REFUSED; return true; }
    return false;
}

typedef struct {
    char device_id[33];
    status_state_t state;
    char fw[33];
    char chip[14];
    char board[2];
    char project[25];
    char features[10][13];
    uint8_t features_count;
    char models[33];
    char vision[33];
    char ip[16];
    status_last_ota_result_t last_ota_result;
    uint8_t ota_progress_pct;
    bool has_fw;
    bool has_chip;
    bool has_board;
    bool has_project;
    bool has_features;
    bool has_models;
    bool has_vision;
    bool has_ip;
    bool has_last_ota_result;
    bool has_ota_progress_pct;
} status_t;

/** Fill out from a parsed status object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool status_from_json(const cJSON *root, status_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "deviceId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->device_id)) { return false; }
        strcpy(out->device_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "state");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !status_state_parse(item->valuestring, &out->state)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "fw");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->fw)) { return false; }
        strcpy(out->fw, item->valuestring);
        out->has_fw = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "chip");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->chip)) { return false; }
        strcpy(out->chip, item->valuestring);
        out->has_chip = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "board");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->board)) { return false; }
        strcpy(out->board, item->valuestring);
        out->has_board = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "project");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->project)) { return false; }
        strcpy(out->project, item->valuestring);
        out->has_project = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "features");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 10) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!cJSON_IsString(el) || strlen(el->valuestring) >= sizeof(out->features[out->features_count])) { return false; }
            strcpy(out->features[out->features_count], el->valuestring);
            out->features_count++;
        }
        out->has_features = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "models");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->models)) { return false; }
        strcpy(out->models, item->valuestring);
        out->has_models = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "vision");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->vision)) { return false; }
        strcpy(out->vision, item->valuestring);
        out->has_vision = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "ip");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->ip)) { return false; }
        strcpy(out->ip, item->valuestring);
        out->has_ip = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "lastOtaResult");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !status_last_ota_result_parse(item->valuestring, &out->last_ota_result)) { return false; }
        out->has_last_ota_result = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "otaProgressPct");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 100.0) { return false; }
        out->ota_progress_pct = (uint8_t) item->valuedouble;
        out->has_ota_progress_pct = true;
    }
    return true;
}

/** Build the JSON object of one status for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *status_to_json(const status_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "deviceId", in->device_id);
    cJSON_AddStringToObject(root, "state", status_state_str(in->state));
    if (in->has_fw) {
        cJSON_AddStringToObject(root, "fw", in->fw);
    }
    if (in->has_chip) {
        cJSON_AddStringToObject(root, "chip", in->chip);
    }
    if (in->has_board) {
        cJSON_AddStringToObject(root, "board", in->board);
    }
    if (in->has_project) {
        cJSON_AddStringToObject(root, "project", in->project);
    }
    if (in->has_features) {
        cJSON *features_arr = cJSON_AddArrayToObject(root, "features");
        for (int i = 0; features_arr != NULL && i < in->features_count; i++) {
            cJSON_AddItemToArray(features_arr, cJSON_CreateString(in->features[i]));
        }
    }
    if (in->has_models) {
        cJSON_AddStringToObject(root, "models", in->models);
    }
    if (in->has_vision) {
        cJSON_AddStringToObject(root, "vision", in->vision);
    }
    if (in->has_ip) {
        cJSON_AddStringToObject(root, "ip", in->ip);
    }
    if (in->has_last_ota_result) {
        cJSON_AddStringToObject(root, "lastOtaResult", status_last_ota_result_str(in->last_ota_result));
    }
    if (in->has_ota_progress_pct) {
        cJSON_AddNumberToObject(root, "otaProgressPct", (double) in->ota_progress_pct);
    }
    return root;
}

/** Print one status as status_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void status_write(const status_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "deviceId");
    gen_json_text(out, in->device_id);
    gen_json_key(out, &first, "state");
    gen_json_text(out, status_state_str(in->state));
    if (in->has_fw) {
        gen_json_key(out, &first, "fw");
        gen_json_text(out, in->fw);
    }
    if (in->has_chip) {
        gen_json_key(out, &first, "chip");
        gen_json_text(out, in->chip);
    }
    if (in->has_board) {
        gen_json_key(out, &first, "board");
        gen_json_text(out, in->board);
    }
    if (in->has_project) {
        gen_json_key(out, &first, "project");
        gen_json_text(out, in->project);
    }
    if (in->has_features) {
        gen_json_key(out, &first, "features");
        gen_json_put(out, "[", 1);
        for (int i = 0; i < in->features_count; i++) {
            if (i > 0) { gen_json_put(out, ",", 1); }
            gen_json_text(out, in->features[i]);
        }
        gen_json_put(out, "]", 1);
    }
    if (in->has_models) {
        gen_json_key(out, &first, "models");
        gen_json_text(out, in->models);
    }
    if (in->has_vision) {
        gen_json_key(out, &first, "vision");
        gen_json_text(out, in->vision);
    }
    if (in->has_ip) {
        gen_json_key(out, &first, "ip");
        gen_json_text(out, in->ip);
    }
    if (in->has_last_ota_result) {
        gen_json_key(out, &first, "lastOtaResult");
        gen_json_text(out, status_last_ota_result_str(in->last_ota_result));
    }
    if (in->has_ota_progress_pct) {
        gen_json_key(out, &first, "otaProgressPct");
        gen_json_int(out, (int64_t) in->ota_progress_pct);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_STATUS_TEXT_MAX_BYTES 506 // no string escaped

typedef enum {
    TELEMETRY_STATE_LISTEN = 0,
    TELEMETRY_STATE_COMMAND = 1,
    TELEMETRY_STATE_REPLY = 2,
    TELEMETRY_STATE_COUNT = 3,
} telemetry_state_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *telemetry_state_str(telemetry_state_t v)
{
    switch (v) {
    case TELEMETRY_STATE_LISTEN: return "LISTEN";
    case TELEMETRY_STATE_COMMAND: return "COMMAND";
    case TELEMETRY_STATE_REPLY: return "REPLY";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool telemetry_state_parse(const char *s, telemetry_state_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "LISTEN") == 0) { *out = TELEMETRY_STATE_LISTEN; return true; }
    if (strcmp(s, "COMMAND") == 0) { *out = TELEMETRY_STATE_COMMAND; return true; }
    if (strcmp(s, "REPLY") == 0) { *out = TELEMETRY_STATE_REPLY; return true; }
    return false;
}

typedef struct {
    int16_t doa_deg;
    uint8_t doa_conf;
    bool vad;
    int8_t level_dbfs;
    int8_t gain_db;
} telemetry_samples_item_t;

/** Fill out from a parsed telemetry_samples object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool telemetry_samples_item_from_json(const cJSON *root, telemetry_samples_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "doaDeg");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -1.0 || item->valuedouble > 180.0) { return false; }
        out->doa_deg = (int16_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "doaConf");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 255.0) { return false; }
        out->doa_conf = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "vad");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->vad = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "levelDbfs");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -128.0 || item->valuedouble > 0.0) { return false; }
        out->level_dbfs = (int8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "gainDb");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -40.0 || item->valuedouble > 40.0) { return false; }
        out->gain_db = (int8_t) item->valuedouble;
    }
    return true;
}

/** Build the JSON object of one telemetry_samples for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *telemetry_samples_item_to_json(const telemetry_samples_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "doaDeg", (double) in->doa_deg);
    cJSON_AddNumberToObject(root, "doaConf", (double) in->doa_conf);
    cJSON_AddBoolToObject(root, "vad", in->vad);
    cJSON_AddNumberToObject(root, "levelDbfs", (double) in->level_dbfs);
    cJSON_AddNumberToObject(root, "gainDb", (double) in->gain_db);
    return root;
}

/** Print one telemetry_samples as telemetry_samples_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void telemetry_samples_item_write(const telemetry_samples_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "doaDeg");
    gen_json_int(out, (int64_t) in->doa_deg);
    gen_json_key(out, &first, "doaConf");
    gen_json_int(out, (int64_t) in->doa_conf);
    gen_json_key(out, &first, "vad");
    gen_json_bool(out, in->vad);
    gen_json_key(out, &first, "levelDbfs");
    gen_json_int(out, (int64_t) in->level_dbfs);
    gen_json_key(out, &first, "gainDb");
    gen_json_int(out, (int64_t) in->gain_db);
    gen_json_put(out, "}", 1);
}

typedef struct {
    char device_id[33];
    uint32_t seq;
    telemetry_state_t state;
    telemetry_samples_item_t samples[10];
    uint8_t samples_count;
} telemetry_t;

/** Fill out from a parsed telemetry object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool telemetry_from_json(const cJSON *root, telemetry_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "deviceId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->device_id)) { return false; }
        strcpy(out->device_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "seq");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->seq = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "state");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !telemetry_state_parse(item->valuestring, &out->state)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "samples");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 10) { return false; }
        if (cJSON_GetArraySize(item) < 1) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!telemetry_samples_item_from_json(el, &out->samples[out->samples_count])) { return false; }
            out->samples_count++;
        }
    }
    return true;
}

/** Build the JSON object of one telemetry for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *telemetry_to_json(const telemetry_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "deviceId", in->device_id);
    cJSON_AddNumberToObject(root, "seq", (double) in->seq);
    cJSON_AddStringToObject(root, "state", telemetry_state_str(in->state));
    cJSON *samples_arr = cJSON_AddArrayToObject(root, "samples");
    for (int i = 0; samples_arr != NULL && i < in->samples_count; i++) {
        cJSON_AddItemToArray(samples_arr, telemetry_samples_item_to_json(&in->samples[i]));
    }
    return root;
}

/** Print one telemetry as telemetry_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void telemetry_write(const telemetry_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "deviceId");
    gen_json_text(out, in->device_id);
    gen_json_key(out, &first, "seq");
    gen_json_int(out, (int64_t) in->seq);
    gen_json_key(out, &first, "state");
    gen_json_text(out, telemetry_state_str(in->state));
    gen_json_key(out, &first, "samples");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->samples_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        telemetry_samples_item_write(&in->samples[i], out);
    }
    gen_json_put(out, "]", 1);
    gen_json_put(out, "}", 1);
}

#define GEN_TELEMETRY_TEXT_MAX_BYTES 804 // no string escaped

typedef enum {
    TRANSCRIPT_SOURCE_ASR = 0,
    TRANSCRIPT_SOURCE_PHRASE = 1,
    TRANSCRIPT_SOURCE_PERSON = 2,
    TRANSCRIPT_SOURCE_COUNT = 3,
} transcript_source_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *transcript_source_str(transcript_source_t v)
{
    switch (v) {
    case TRANSCRIPT_SOURCE_ASR: return "ASR";
    case TRANSCRIPT_SOURCE_PHRASE: return "PHRASE";
    case TRANSCRIPT_SOURCE_PERSON: return "PERSON";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool transcript_source_parse(const char *s, transcript_source_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "ASR") == 0) { *out = TRANSCRIPT_SOURCE_ASR; return true; }
    if (strcmp(s, "PHRASE") == 0) { *out = TRANSCRIPT_SOURCE_PHRASE; return true; }
    if (strcmp(s, "PERSON") == 0) { *out = TRANSCRIPT_SOURCE_PERSON; return true; }
    return false;
}

typedef struct {
    uint32_t start_ms;
    uint32_t end_ms;
    char text[4097];
} transcript_segments_item_t;

/** Fill out from a parsed transcript_segments object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool transcript_segments_item_from_json(const cJSON *root, transcript_segments_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "startMs");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->start_ms = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "endMs");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->end_ms = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "text");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->text)) { return false; }
        strcpy(out->text, item->valuestring);
    }
    return true;
}

/** Build the JSON object of one transcript_segments for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *transcript_segments_item_to_json(const transcript_segments_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "startMs", (double) in->start_ms);
    cJSON_AddNumberToObject(root, "endMs", (double) in->end_ms);
    cJSON_AddStringToObject(root, "text", in->text);
    return root;
}

/** Print one transcript_segments as transcript_segments_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void transcript_segments_item_write(const transcript_segments_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "startMs");
    gen_json_int(out, (int64_t) in->start_ms);
    gen_json_key(out, &first, "endMs");
    gen_json_int(out, (int64_t) in->end_ms);
    gen_json_key(out, &first, "text");
    gen_json_text(out, in->text);
    gen_json_put(out, "}", 1);
}

typedef struct {
    uint32_t start_ms;
    uint32_t end_ms;
    char word[65];
    uint8_t segment;
} transcript_words_item_t;

/** Fill out from a parsed transcript_words object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool transcript_words_item_from_json(const cJSON *root, transcript_words_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "startMs");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->start_ms = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "endMs");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->end_ms = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "word");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->word)) { return false; }
        strcpy(out->word, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "segment");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 255.0) { return false; }
        out->segment = (uint8_t) item->valuedouble;
    }
    return true;
}

/** Build the JSON object of one transcript_words for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *transcript_words_item_to_json(const transcript_words_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "startMs", (double) in->start_ms);
    cJSON_AddNumberToObject(root, "endMs", (double) in->end_ms);
    cJSON_AddStringToObject(root, "word", in->word);
    cJSON_AddNumberToObject(root, "segment", (double) in->segment);
    return root;
}

/** Print one transcript_words as transcript_words_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void transcript_words_item_write(const transcript_words_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "startMs");
    gen_json_int(out, (int64_t) in->start_ms);
    gen_json_key(out, &first, "endMs");
    gen_json_int(out, (int64_t) in->end_ms);
    gen_json_key(out, &first, "word");
    gen_json_text(out, in->word);
    gen_json_key(out, &first, "segment");
    gen_json_int(out, (int64_t) in->segment);
    gen_json_put(out, "}", 1);
}

typedef struct {
    char text[32001];
    transcript_source_t source;
    char model[129];
    transcript_segments_item_t segments[256];
    uint16_t segments_count;
    transcript_words_item_t words[2048];
    uint16_t words_count;
} transcript_t;

/** Fill out from a parsed transcript object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool transcript_from_json(const cJSON *root, transcript_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "text");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->text)) { return false; }
        strcpy(out->text, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "source");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !transcript_source_parse(item->valuestring, &out->source)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "model");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->model)) { return false; }
        strcpy(out->model, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "segments");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 256) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!transcript_segments_item_from_json(el, &out->segments[out->segments_count])) { return false; }
            out->segments_count++;
        }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "words");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 2048) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!transcript_words_item_from_json(el, &out->words[out->words_count])) { return false; }
            out->words_count++;
        }
    }
    return true;
}

/** Build the JSON object of one transcript for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *transcript_to_json(const transcript_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "text", in->text);
    cJSON_AddStringToObject(root, "source", transcript_source_str(in->source));
    cJSON_AddStringToObject(root, "model", in->model);
    cJSON *segments_arr = cJSON_AddArrayToObject(root, "segments");
    for (int i = 0; segments_arr != NULL && i < in->segments_count; i++) {
        cJSON_AddItemToArray(segments_arr, transcript_segments_item_to_json(&in->segments[i]));
    }
    cJSON *words_arr = cJSON_AddArrayToObject(root, "words");
    for (int i = 0; words_arr != NULL && i < in->words_count; i++) {
        cJSON_AddItemToArray(words_arr, transcript_words_item_to_json(&in->words[i]));
    }
    return root;
}

/** Print one transcript as transcript_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void transcript_write(const transcript_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "text");
    gen_json_text(out, in->text);
    gen_json_key(out, &first, "source");
    gen_json_text(out, transcript_source_str(in->source));
    gen_json_key(out, &first, "model");
    gen_json_text(out, in->model);
    gen_json_key(out, &first, "segments");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->segments_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        transcript_segments_item_write(&in->segments[i], out);
    }
    gen_json_put(out, "]", 1);
    gen_json_key(out, &first, "words");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->words_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        transcript_words_item_write(&in->words[i], out);
    }
    gen_json_put(out, "]", 1);
    gen_json_put(out, "}", 1);
}

#define GEN_TRANSCRIPT_TEXT_MAX_BYTES 1360319 // no string escaped

typedef enum {
    WEB_ACTION_OP_RECORD = 0,
    WEB_ACTION_OP_STOP = 1,
    WEB_ACTION_OP_PERSON_ADD = 2,
    WEB_ACTION_OP_PERSON_EDIT = 3,
    WEB_ACTION_OP_PERSON_REMOVE = 4,
    WEB_ACTION_OP_SCAN = 5,
    WEB_ACTION_OP_JOIN = 6,
    WEB_ACTION_OP_FORGET = 7,
    WEB_ACTION_OP_CLAIM = 8,
    WEB_ACTION_OP_SET = 9,
    WEB_ACTION_OP_BT_SEARCH = 10,
    WEB_ACTION_OP_BT_PAIR = 11,
    WEB_ACTION_OP_BT_DISCONNECT = 12,
    WEB_ACTION_OP_BT_FORGET = 13,
    WEB_ACTION_OP_ENROL = 14,
    WEB_ACTION_OP_ENROL_START = 15,
    WEB_ACTION_OP_ENROL_CANCEL = 16,
    WEB_ACTION_OP_COUNT = 17,
} web_action_op_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *web_action_op_str(web_action_op_t v)
{
    switch (v) {
    case WEB_ACTION_OP_RECORD: return "RECORD";
    case WEB_ACTION_OP_STOP: return "STOP";
    case WEB_ACTION_OP_PERSON_ADD: return "PERSON_ADD";
    case WEB_ACTION_OP_PERSON_EDIT: return "PERSON_EDIT";
    case WEB_ACTION_OP_PERSON_REMOVE: return "PERSON_REMOVE";
    case WEB_ACTION_OP_SCAN: return "SCAN";
    case WEB_ACTION_OP_JOIN: return "JOIN";
    case WEB_ACTION_OP_FORGET: return "FORGET";
    case WEB_ACTION_OP_CLAIM: return "CLAIM";
    case WEB_ACTION_OP_SET: return "SET";
    case WEB_ACTION_OP_BT_SEARCH: return "BT_SEARCH";
    case WEB_ACTION_OP_BT_PAIR: return "BT_PAIR";
    case WEB_ACTION_OP_BT_DISCONNECT: return "BT_DISCONNECT";
    case WEB_ACTION_OP_BT_FORGET: return "BT_FORGET";
    case WEB_ACTION_OP_ENROL: return "ENROL";
    case WEB_ACTION_OP_ENROL_START: return "ENROL_START";
    case WEB_ACTION_OP_ENROL_CANCEL: return "ENROL_CANCEL";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool web_action_op_parse(const char *s, web_action_op_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "RECORD") == 0) { *out = WEB_ACTION_OP_RECORD; return true; }
    if (strcmp(s, "STOP") == 0) { *out = WEB_ACTION_OP_STOP; return true; }
    if (strcmp(s, "PERSON_ADD") == 0) { *out = WEB_ACTION_OP_PERSON_ADD; return true; }
    if (strcmp(s, "PERSON_EDIT") == 0) { *out = WEB_ACTION_OP_PERSON_EDIT; return true; }
    if (strcmp(s, "PERSON_REMOVE") == 0) { *out = WEB_ACTION_OP_PERSON_REMOVE; return true; }
    if (strcmp(s, "SCAN") == 0) { *out = WEB_ACTION_OP_SCAN; return true; }
    if (strcmp(s, "JOIN") == 0) { *out = WEB_ACTION_OP_JOIN; return true; }
    if (strcmp(s, "FORGET") == 0) { *out = WEB_ACTION_OP_FORGET; return true; }
    if (strcmp(s, "CLAIM") == 0) { *out = WEB_ACTION_OP_CLAIM; return true; }
    if (strcmp(s, "SET") == 0) { *out = WEB_ACTION_OP_SET; return true; }
    if (strcmp(s, "BT_SEARCH") == 0) { *out = WEB_ACTION_OP_BT_SEARCH; return true; }
    if (strcmp(s, "BT_PAIR") == 0) { *out = WEB_ACTION_OP_BT_PAIR; return true; }
    if (strcmp(s, "BT_DISCONNECT") == 0) { *out = WEB_ACTION_OP_BT_DISCONNECT; return true; }
    if (strcmp(s, "BT_FORGET") == 0) { *out = WEB_ACTION_OP_BT_FORGET; return true; }
    if (strcmp(s, "ENROL") == 0) { *out = WEB_ACTION_OP_ENROL; return true; }
    if (strcmp(s, "ENROL_START") == 0) { *out = WEB_ACTION_OP_ENROL_START; return true; }
    if (strcmp(s, "ENROL_CANCEL") == 0) { *out = WEB_ACTION_OP_ENROL_CANCEL; return true; }
    return false;
}

typedef enum {
    WEB_ACTION_KEY_VOLUME = 0,
    WEB_ACTION_KEY_COUNT = 1,
} web_action_key_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *web_action_key_str(web_action_key_t v)
{
    switch (v) {
    case WEB_ACTION_KEY_VOLUME: return "VOLUME";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool web_action_key_parse(const char *s, web_action_key_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "VOLUME") == 0) { *out = WEB_ACTION_KEY_VOLUME; return true; }
    return false;
}

typedef enum {
    WEB_ACTION_GENDER_MALE = 0,
    WEB_ACTION_GENDER_FEMALE = 1,
    WEB_ACTION_GENDER_COUNT = 2,
} web_action_gender_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *web_action_gender_str(web_action_gender_t v)
{
    switch (v) {
    case WEB_ACTION_GENDER_MALE: return "MALE";
    case WEB_ACTION_GENDER_FEMALE: return "FEMALE";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool web_action_gender_parse(const char *s, web_action_gender_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "MALE") == 0) { *out = WEB_ACTION_GENDER_MALE; return true; }
    if (strcmp(s, "FEMALE") == 0) { *out = WEB_ACTION_GENDER_FEMALE; return true; }
    return false;
}

typedef enum {
    WEB_ACTION_REGION_BAC = 0,
    WEB_ACTION_REGION_TRUNG = 1,
    WEB_ACTION_REGION_NAM = 2,
    WEB_ACTION_REGION_COUNT = 3,
} web_action_region_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *web_action_region_str(web_action_region_t v)
{
    switch (v) {
    case WEB_ACTION_REGION_BAC: return "BAC";
    case WEB_ACTION_REGION_TRUNG: return "TRUNG";
    case WEB_ACTION_REGION_NAM: return "NAM";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool web_action_region_parse(const char *s, web_action_region_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "BAC") == 0) { *out = WEB_ACTION_REGION_BAC; return true; }
    if (strcmp(s, "TRUNG") == 0) { *out = WEB_ACTION_REGION_TRUNG; return true; }
    if (strcmp(s, "NAM") == 0) { *out = WEB_ACTION_REGION_NAM; return true; }
    return false;
}

typedef struct {
    web_action_op_t op;
    char take_id[37];
    char token[33];
    char ssid[129];
    char password[65];
    web_action_key_t key;
    uint8_t value;
    char address[18];
    char code[10];
    char name[129];
    web_action_gender_t gender;
    web_action_region_t region;
    uint16_t birth_year;
    bool consent;
    bool has_take_id;
    bool has_token;
    bool has_ssid;
    bool has_password;
    bool has_key;
    bool has_value;
    bool has_address;
    bool has_code;
    bool has_name;
    bool has_gender;
    bool has_region;
    bool has_birth_year;
    bool has_consent;
} web_action_t;

/** Fill out from a parsed web_action object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_action_from_json(const cJSON *root, web_action_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "op");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !web_action_op_parse(item->valuestring, &out->op)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "takeId");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->take_id)) { return false; }
        strcpy(out->take_id, item->valuestring);
        out->has_take_id = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "token");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->token)) { return false; }
        strcpy(out->token, item->valuestring);
        out->has_token = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "ssid");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->ssid)) { return false; }
        strcpy(out->ssid, item->valuestring);
        out->has_ssid = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "password");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->password)) { return false; }
        strcpy(out->password, item->valuestring);
        out->has_password = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "key");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !web_action_key_parse(item->valuestring, &out->key)) { return false; }
        out->has_key = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "value");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 100.0) { return false; }
        out->value = (uint8_t) item->valuedouble;
        out->has_value = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "address");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->address)) { return false; }
        strcpy(out->address, item->valuestring);
        out->has_address = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "code");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->code)) { return false; }
        strcpy(out->code, item->valuestring);
        out->has_code = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "name");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->name)) { return false; }
        strcpy(out->name, item->valuestring);
        out->has_name = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "gender");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !web_action_gender_parse(item->valuestring, &out->gender)) { return false; }
        out->has_gender = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "region");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !web_action_region_parse(item->valuestring, &out->region)) { return false; }
        out->has_region = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "birthYear");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1900.0 || item->valuedouble > 2100.0) { return false; }
        out->birth_year = (uint16_t) item->valuedouble;
        out->has_birth_year = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "consent");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->consent = cJSON_IsTrue(item);
        out->has_consent = true;
    }
    return true;
}

/** Build the JSON object of one web_action for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_action_to_json(const web_action_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "op", web_action_op_str(in->op));
    if (in->has_take_id) {
        cJSON_AddStringToObject(root, "takeId", in->take_id);
    }
    if (in->has_token) {
        cJSON_AddStringToObject(root, "token", in->token);
    }
    if (in->has_ssid) {
        cJSON_AddStringToObject(root, "ssid", in->ssid);
    }
    if (in->has_password) {
        cJSON_AddStringToObject(root, "password", in->password);
    }
    if (in->has_key) {
        cJSON_AddStringToObject(root, "key", web_action_key_str(in->key));
    }
    if (in->has_value) {
        cJSON_AddNumberToObject(root, "value", (double) in->value);
    }
    if (in->has_address) {
        cJSON_AddStringToObject(root, "address", in->address);
    }
    if (in->has_code) {
        cJSON_AddStringToObject(root, "code", in->code);
    }
    if (in->has_name) {
        cJSON_AddStringToObject(root, "name", in->name);
    }
    if (in->has_gender) {
        cJSON_AddStringToObject(root, "gender", web_action_gender_str(in->gender));
    }
    if (in->has_region) {
        cJSON_AddStringToObject(root, "region", web_action_region_str(in->region));
    }
    if (in->has_birth_year) {
        cJSON_AddNumberToObject(root, "birthYear", (double) in->birth_year);
    }
    if (in->has_consent) {
        cJSON_AddBoolToObject(root, "consent", in->consent);
    }
    return root;
}

/** Print one web_action as web_action_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_action_write(const web_action_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "op");
    gen_json_text(out, web_action_op_str(in->op));
    if (in->has_take_id) {
        gen_json_key(out, &first, "takeId");
        gen_json_text(out, in->take_id);
    }
    if (in->has_token) {
        gen_json_key(out, &first, "token");
        gen_json_text(out, in->token);
    }
    if (in->has_ssid) {
        gen_json_key(out, &first, "ssid");
        gen_json_text(out, in->ssid);
    }
    if (in->has_password) {
        gen_json_key(out, &first, "password");
        gen_json_text(out, in->password);
    }
    if (in->has_key) {
        gen_json_key(out, &first, "key");
        gen_json_text(out, web_action_key_str(in->key));
    }
    if (in->has_value) {
        gen_json_key(out, &first, "value");
        gen_json_int(out, (int64_t) in->value);
    }
    if (in->has_address) {
        gen_json_key(out, &first, "address");
        gen_json_text(out, in->address);
    }
    if (in->has_code) {
        gen_json_key(out, &first, "code");
        gen_json_text(out, in->code);
    }
    if (in->has_name) {
        gen_json_key(out, &first, "name");
        gen_json_text(out, in->name);
    }
    if (in->has_gender) {
        gen_json_key(out, &first, "gender");
        gen_json_text(out, web_action_gender_str(in->gender));
    }
    if (in->has_region) {
        gen_json_key(out, &first, "region");
        gen_json_text(out, web_action_region_str(in->region));
    }
    if (in->has_birth_year) {
        gen_json_key(out, &first, "birthYear");
        gen_json_int(out, (int64_t) in->birth_year);
    }
    if (in->has_consent) {
        gen_json_key(out, &first, "consent");
        gen_json_bool(out, in->consent);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_WEB_ACTION_TEXT_MAX_BYTES 611 // no string escaped

typedef struct {
    char code[33];
} web_error_t;

/** Fill out from a parsed web_error object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_error_from_json(const cJSON *root, web_error_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "code");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->code)) { return false; }
        strcpy(out->code, item->valuestring);
    }
    return true;
}

/** Build the JSON object of one web_error for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_error_to_json(const web_error_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "code", in->code);
    return root;
}

/** Print one web_error as web_error_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_error_write(const web_error_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "code");
    gen_json_text(out, in->code);
    gen_json_put(out, "}", 1);
}

#define GEN_WEB_ERROR_TEXT_MAX_BYTES 43 // no string escaped

typedef struct {
    char pin[7];
} web_login_t;

/** Fill out from a parsed web_login object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_login_from_json(const cJSON *root, web_login_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "pin");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->pin)) { return false; }
        strcpy(out->pin, item->valuestring);
    }
    return true;
}

/** Build the JSON object of one web_login for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_login_to_json(const web_login_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "pin", in->pin);
    return root;
}

/** Print one web_login as web_login_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_login_write(const web_login_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "pin");
    gen_json_text(out, in->pin);
    gen_json_put(out, "}", 1);
}

#define GEN_WEB_LOGIN_TEXT_MAX_BYTES 16 // no string escaped

typedef struct {
    char token[33];
    uint32_t expires_in_s;
} web_session_t;

/** Fill out from a parsed web_session object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_session_from_json(const cJSON *root, web_session_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "token");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->token)) { return false; }
        strcpy(out->token, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "expiresInS");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 86400.0) { return false; }
        out->expires_in_s = (uint32_t) item->valuedouble;
    }
    return true;
}

/** Build the JSON object of one web_session for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_session_to_json(const web_session_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "token", in->token);
    cJSON_AddNumberToObject(root, "expiresInS", (double) in->expires_in_s);
    return root;
}

/** Print one web_session as web_session_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_session_write(const web_session_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "token");
    gen_json_text(out, in->token);
    gen_json_key(out, &first, "expiresInS");
    gen_json_int(out, (int64_t) in->expires_in_s);
    gen_json_put(out, "}", 1);
}

#define GEN_WEB_SESSION_TEXT_MAX_BYTES 63 // no string escaped

typedef struct {
    char take_id[37];
    uint32_t elapsed_ms;
    uint8_t seconds;
} web_state_recording_t;

/** Fill out from a parsed web_state_recording object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_state_recording_from_json(const cJSON *root, web_state_recording_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "takeId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->take_id)) { return false; }
        strcpy(out->take_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "elapsedMs");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 4294967295.0) { return false; }
        out->elapsed_ms = (uint32_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "seconds");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 30.0) { return false; }
        out->seconds = (uint8_t) item->valuedouble;
    }
    return true;
}

/** Build the JSON object of one web_state_recording for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_state_recording_to_json(const web_state_recording_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "takeId", in->take_id);
    cJSON_AddNumberToObject(root, "elapsedMs", (double) in->elapsed_ms);
    cJSON_AddNumberToObject(root, "seconds", (double) in->seconds);
    return root;
}

/** Print one web_state_recording as web_state_recording_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_state_recording_write(const web_state_recording_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "takeId");
    gen_json_text(out, in->take_id);
    gen_json_key(out, &first, "elapsedMs");
    gen_json_int(out, (int64_t) in->elapsed_ms);
    gen_json_key(out, &first, "seconds");
    gen_json_int(out, (int64_t) in->seconds);
    gen_json_put(out, "}", 1);
}

typedef struct {
    char take_id[37];
    bool saved;
    bool sent;
    char code[33];
    bool has_code;
} web_state_done_t;

/** Fill out from a parsed web_state_done object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_state_done_from_json(const cJSON *root, web_state_done_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "takeId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->take_id)) { return false; }
        strcpy(out->take_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "saved");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->saved = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "sent");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->sent = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "code");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->code)) { return false; }
        strcpy(out->code, item->valuestring);
        out->has_code = true;
    }
    return true;
}

/** Build the JSON object of one web_state_done for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_state_done_to_json(const web_state_done_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "takeId", in->take_id);
    cJSON_AddBoolToObject(root, "saved", in->saved);
    cJSON_AddBoolToObject(root, "sent", in->sent);
    if (in->has_code) {
        cJSON_AddStringToObject(root, "code", in->code);
    }
    return root;
}

/** Print one web_state_done as web_state_done_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_state_done_write(const web_state_done_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "takeId");
    gen_json_text(out, in->take_id);
    gen_json_key(out, &first, "saved");
    gen_json_bool(out, in->saved);
    gen_json_key(out, &first, "sent");
    gen_json_bool(out, in->sent);
    if (in->has_code) {
        gen_json_key(out, &first, "code");
        gen_json_text(out, in->code);
    }
    gen_json_put(out, "}", 1);
}

typedef enum {
    WEB_STATE_WIFI_FAILED_WRONG_PASSWORD = 0,
    WEB_STATE_WIFI_FAILED_NO_NETWORK = 1,
    WEB_STATE_WIFI_FAILED_TIMEOUT = 2,
    WEB_STATE_WIFI_FAILED_COUNT = 3,
} web_state_wifi_failed_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *web_state_wifi_failed_str(web_state_wifi_failed_t v)
{
    switch (v) {
    case WEB_STATE_WIFI_FAILED_WRONG_PASSWORD: return "WRONG_PASSWORD";
    case WEB_STATE_WIFI_FAILED_NO_NETWORK: return "NO_NETWORK";
    case WEB_STATE_WIFI_FAILED_TIMEOUT: return "TIMEOUT";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool web_state_wifi_failed_parse(const char *s, web_state_wifi_failed_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "WRONG_PASSWORD") == 0) { *out = WEB_STATE_WIFI_FAILED_WRONG_PASSWORD; return true; }
    if (strcmp(s, "NO_NETWORK") == 0) { *out = WEB_STATE_WIFI_FAILED_NO_NETWORK; return true; }
    if (strcmp(s, "TIMEOUT") == 0) { *out = WEB_STATE_WIFI_FAILED_TIMEOUT; return true; }
    return false;
}

typedef struct {
    char ssid[129];
    bool secure;
} web_state_wifi_known_item_t;

/** Fill out from a parsed web_state_wifi_known object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_state_wifi_known_item_from_json(const cJSON *root, web_state_wifi_known_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "ssid");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->ssid)) { return false; }
        strcpy(out->ssid, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "secure");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->secure = cJSON_IsTrue(item);
    }
    return true;
}

/** Build the JSON object of one web_state_wifi_known for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_state_wifi_known_item_to_json(const web_state_wifi_known_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "ssid", in->ssid);
    cJSON_AddBoolToObject(root, "secure", in->secure);
    return root;
}

/** Print one web_state_wifi_known as web_state_wifi_known_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_state_wifi_known_item_write(const web_state_wifi_known_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "ssid");
    gen_json_text(out, in->ssid);
    gen_json_key(out, &first, "secure");
    gen_json_bool(out, in->secure);
    gen_json_put(out, "}", 1);
}

typedef enum {
    WEB_STATE_WIFI_INFO_SECURITY_OPEN = 0,
    WEB_STATE_WIFI_INFO_SECURITY_WEP = 1,
    WEB_STATE_WIFI_INFO_SECURITY_WPA = 2,
    WEB_STATE_WIFI_INFO_SECURITY_WPA2 = 3,
    WEB_STATE_WIFI_INFO_SECURITY_WPA3 = 4,
    WEB_STATE_WIFI_INFO_SECURITY_WPA2_WPA3 = 5,
    WEB_STATE_WIFI_INFO_SECURITY_OTHER = 6,
    WEB_STATE_WIFI_INFO_SECURITY_COUNT = 7,
} web_state_wifi_info_security_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *web_state_wifi_info_security_str(web_state_wifi_info_security_t v)
{
    switch (v) {
    case WEB_STATE_WIFI_INFO_SECURITY_OPEN: return "OPEN";
    case WEB_STATE_WIFI_INFO_SECURITY_WEP: return "WEP";
    case WEB_STATE_WIFI_INFO_SECURITY_WPA: return "WPA";
    case WEB_STATE_WIFI_INFO_SECURITY_WPA2: return "WPA2";
    case WEB_STATE_WIFI_INFO_SECURITY_WPA3: return "WPA3";
    case WEB_STATE_WIFI_INFO_SECURITY_WPA2_WPA3: return "WPA2_WPA3";
    case WEB_STATE_WIFI_INFO_SECURITY_OTHER: return "OTHER";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool web_state_wifi_info_security_parse(const char *s, web_state_wifi_info_security_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "OPEN") == 0) { *out = WEB_STATE_WIFI_INFO_SECURITY_OPEN; return true; }
    if (strcmp(s, "WEP") == 0) { *out = WEB_STATE_WIFI_INFO_SECURITY_WEP; return true; }
    if (strcmp(s, "WPA") == 0) { *out = WEB_STATE_WIFI_INFO_SECURITY_WPA; return true; }
    if (strcmp(s, "WPA2") == 0) { *out = WEB_STATE_WIFI_INFO_SECURITY_WPA2; return true; }
    if (strcmp(s, "WPA3") == 0) { *out = WEB_STATE_WIFI_INFO_SECURITY_WPA3; return true; }
    if (strcmp(s, "WPA2_WPA3") == 0) { *out = WEB_STATE_WIFI_INFO_SECURITY_WPA2_WPA3; return true; }
    if (strcmp(s, "OTHER") == 0) { *out = WEB_STATE_WIFI_INFO_SECURITY_OTHER; return true; }
    return false;
}

typedef struct {
    char netmask[16];
    char gateway[16];
    char dns[16];
    uint8_t channel;
    char bssid[18];
    web_state_wifi_info_security_t security;
    bool has_dns;
} web_state_wifi_info_t;

/** Fill out from a parsed web_state_wifi_info object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_state_wifi_info_from_json(const cJSON *root, web_state_wifi_info_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "netmask");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->netmask)) { return false; }
        strcpy(out->netmask, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "gateway");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->gateway)) { return false; }
        strcpy(out->gateway, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "dns");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->dns)) { return false; }
        strcpy(out->dns, item->valuestring);
        out->has_dns = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "channel");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 14.0) { return false; }
        out->channel = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "bssid");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->bssid)) { return false; }
        strcpy(out->bssid, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "security");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !web_state_wifi_info_security_parse(item->valuestring, &out->security)) { return false; }
    }
    return true;
}

/** Build the JSON object of one web_state_wifi_info for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_state_wifi_info_to_json(const web_state_wifi_info_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "netmask", in->netmask);
    cJSON_AddStringToObject(root, "gateway", in->gateway);
    if (in->has_dns) {
        cJSON_AddStringToObject(root, "dns", in->dns);
    }
    cJSON_AddNumberToObject(root, "channel", (double) in->channel);
    cJSON_AddStringToObject(root, "bssid", in->bssid);
    cJSON_AddStringToObject(root, "security", web_state_wifi_info_security_str(in->security));
    return root;
}

/** Print one web_state_wifi_info as web_state_wifi_info_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_state_wifi_info_write(const web_state_wifi_info_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "netmask");
    gen_json_text(out, in->netmask);
    gen_json_key(out, &first, "gateway");
    gen_json_text(out, in->gateway);
    if (in->has_dns) {
        gen_json_key(out, &first, "dns");
        gen_json_text(out, in->dns);
    }
    gen_json_key(out, &first, "channel");
    gen_json_int(out, (int64_t) in->channel);
    gen_json_key(out, &first, "bssid");
    gen_json_text(out, in->bssid);
    gen_json_key(out, &first, "security");
    gen_json_text(out, web_state_wifi_info_security_str(in->security));
    gen_json_put(out, "}", 1);
}

typedef struct {
    char ssid[129];
    bool joined;
    char ip[16];
    int8_t rssi_dbm;
    bool ap;
    char ap_ssid[33];
    uint16_t ap_off_in_s;
    bool scanning;
    char trying[129];
    web_state_wifi_failed_t failed;
    web_state_wifi_known_item_t known[5];
    uint8_t known_count;
    web_state_wifi_info_t info;
    bool has_ip;
    bool has_rssi_dbm;
    bool has_ap_ssid;
    bool has_ap_off_in_s;
    bool has_trying;
    bool has_failed;
    bool has_known;
    bool has_info;
} web_state_wifi_t;

/** Fill out from a parsed web_state_wifi object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_state_wifi_from_json(const cJSON *root, web_state_wifi_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "ssid");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->ssid)) { return false; }
        strcpy(out->ssid, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "joined");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->joined = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "ip");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->ip)) { return false; }
        strcpy(out->ip, item->valuestring);
        out->has_ip = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "rssiDbm");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -128.0 || item->valuedouble > 0.0) { return false; }
        out->rssi_dbm = (int8_t) item->valuedouble;
        out->has_rssi_dbm = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "ap");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->ap = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "apSsid");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->ap_ssid)) { return false; }
        strcpy(out->ap_ssid, item->valuestring);
        out->has_ap_ssid = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "apOffInS");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 3600.0) { return false; }
        out->ap_off_in_s = (uint16_t) item->valuedouble;
        out->has_ap_off_in_s = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "scanning");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->scanning = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "trying");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->trying)) { return false; }
        strcpy(out->trying, item->valuestring);
        out->has_trying = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "failed");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !web_state_wifi_failed_parse(item->valuestring, &out->failed)) { return false; }
        out->has_failed = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "known");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 5) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!web_state_wifi_known_item_from_json(el, &out->known[out->known_count])) { return false; }
            out->known_count++;
        }
        out->has_known = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "info");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!web_state_wifi_info_from_json(item, &out->info)) { return false; }
        out->has_info = true;
    }
    return true;
}

/** Build the JSON object of one web_state_wifi for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_state_wifi_to_json(const web_state_wifi_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "ssid", in->ssid);
    cJSON_AddBoolToObject(root, "joined", in->joined);
    if (in->has_ip) {
        cJSON_AddStringToObject(root, "ip", in->ip);
    }
    if (in->has_rssi_dbm) {
        cJSON_AddNumberToObject(root, "rssiDbm", (double) in->rssi_dbm);
    }
    cJSON_AddBoolToObject(root, "ap", in->ap);
    if (in->has_ap_ssid) {
        cJSON_AddStringToObject(root, "apSsid", in->ap_ssid);
    }
    if (in->has_ap_off_in_s) {
        cJSON_AddNumberToObject(root, "apOffInS", (double) in->ap_off_in_s);
    }
    cJSON_AddBoolToObject(root, "scanning", in->scanning);
    if (in->has_trying) {
        cJSON_AddStringToObject(root, "trying", in->trying);
    }
    if (in->has_failed) {
        cJSON_AddStringToObject(root, "failed", web_state_wifi_failed_str(in->failed));
    }
    if (in->has_known) {
        cJSON *known_arr = cJSON_AddArrayToObject(root, "known");
        for (int i = 0; known_arr != NULL && i < in->known_count; i++) {
            cJSON_AddItemToArray(known_arr, web_state_wifi_known_item_to_json(&in->known[i]));
        }
    }
    if (in->has_info) {
        cJSON_AddItemToObject(root, "info", web_state_wifi_info_to_json(&in->info));
    }
    return root;
}

/** Print one web_state_wifi as web_state_wifi_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_state_wifi_write(const web_state_wifi_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "ssid");
    gen_json_text(out, in->ssid);
    gen_json_key(out, &first, "joined");
    gen_json_bool(out, in->joined);
    if (in->has_ip) {
        gen_json_key(out, &first, "ip");
        gen_json_text(out, in->ip);
    }
    if (in->has_rssi_dbm) {
        gen_json_key(out, &first, "rssiDbm");
        gen_json_int(out, (int64_t) in->rssi_dbm);
    }
    gen_json_key(out, &first, "ap");
    gen_json_bool(out, in->ap);
    if (in->has_ap_ssid) {
        gen_json_key(out, &first, "apSsid");
        gen_json_text(out, in->ap_ssid);
    }
    if (in->has_ap_off_in_s) {
        gen_json_key(out, &first, "apOffInS");
        gen_json_int(out, (int64_t) in->ap_off_in_s);
    }
    gen_json_key(out, &first, "scanning");
    gen_json_bool(out, in->scanning);
    if (in->has_trying) {
        gen_json_key(out, &first, "trying");
        gen_json_text(out, in->trying);
    }
    if (in->has_failed) {
        gen_json_key(out, &first, "failed");
        gen_json_text(out, web_state_wifi_failed_str(in->failed));
    }
    if (in->has_known) {
        gen_json_key(out, &first, "known");
        gen_json_put(out, "[", 1);
        for (int i = 0; i < in->known_count; i++) {
            if (i > 0) { gen_json_put(out, ",", 1); }
            web_state_wifi_known_item_write(&in->known[i], out);
        }
        gen_json_put(out, "]", 1);
    }
    if (in->has_info) {
        gen_json_key(out, &first, "info");
        web_state_wifi_info_write(&in->info, out);
    }
    gen_json_put(out, "}", 1);
}

typedef struct {
    char ssid[129];
    int8_t rssi_dbm;
    bool secure;
} web_state_networks_item_t;

/** Fill out from a parsed web_state_networks object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_state_networks_item_from_json(const cJSON *root, web_state_networks_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "ssid");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->ssid)) { return false; }
        strcpy(out->ssid, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "rssiDbm");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -128.0 || item->valuedouble > 0.0) { return false; }
        out->rssi_dbm = (int8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "secure");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->secure = cJSON_IsTrue(item);
    }
    return true;
}

/** Build the JSON object of one web_state_networks for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_state_networks_item_to_json(const web_state_networks_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "ssid", in->ssid);
    cJSON_AddNumberToObject(root, "rssiDbm", (double) in->rssi_dbm);
    cJSON_AddBoolToObject(root, "secure", in->secure);
    return root;
}

/** Print one web_state_networks as web_state_networks_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_state_networks_item_write(const web_state_networks_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "ssid");
    gen_json_text(out, in->ssid);
    gen_json_key(out, &first, "rssiDbm");
    gen_json_int(out, (int64_t) in->rssi_dbm);
    gen_json_key(out, &first, "secure");
    gen_json_bool(out, in->secure);
    gen_json_put(out, "}", 1);
}

typedef enum {
    WEB_STATE_CLAIM_STATE_ASKING = 0,
    WEB_STATE_CLAIM_STATE_OFFERED = 1,
    WEB_STATE_CLAIM_STATE_OWNED = 2,
    WEB_STATE_CLAIM_STATE_FAILED = 3,
    WEB_STATE_CLAIM_STATE_COUNT = 4,
} web_state_claim_state_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *web_state_claim_state_str(web_state_claim_state_t v)
{
    switch (v) {
    case WEB_STATE_CLAIM_STATE_ASKING: return "ASKING";
    case WEB_STATE_CLAIM_STATE_OFFERED: return "OFFERED";
    case WEB_STATE_CLAIM_STATE_OWNED: return "OWNED";
    case WEB_STATE_CLAIM_STATE_FAILED: return "FAILED";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool web_state_claim_state_parse(const char *s, web_state_claim_state_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "ASKING") == 0) { *out = WEB_STATE_CLAIM_STATE_ASKING; return true; }
    if (strcmp(s, "OFFERED") == 0) { *out = WEB_STATE_CLAIM_STATE_OFFERED; return true; }
    if (strcmp(s, "OWNED") == 0) { *out = WEB_STATE_CLAIM_STATE_OWNED; return true; }
    if (strcmp(s, "FAILED") == 0) { *out = WEB_STATE_CLAIM_STATE_FAILED; return true; }
    return false;
}

typedef struct {
    web_state_claim_state_t state;
    char url[1021];
    uint32_t expires_in_s;
    bool has_url;
    bool has_expires_in_s;
} web_state_claim_t;

/** Fill out from a parsed web_state_claim object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_state_claim_from_json(const cJSON *root, web_state_claim_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "state");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !web_state_claim_state_parse(item->valuestring, &out->state)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "url");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->url)) { return false; }
        strcpy(out->url, item->valuestring);
        out->has_url = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "expiresInS");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 604800.0) { return false; }
        out->expires_in_s = (uint32_t) item->valuedouble;
        out->has_expires_in_s = true;
    }
    return true;
}

/** Build the JSON object of one web_state_claim for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_state_claim_to_json(const web_state_claim_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "state", web_state_claim_state_str(in->state));
    if (in->has_url) {
        cJSON_AddStringToObject(root, "url", in->url);
    }
    if (in->has_expires_in_s) {
        cJSON_AddNumberToObject(root, "expiresInS", (double) in->expires_in_s);
    }
    return root;
}

/** Print one web_state_claim as web_state_claim_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_state_claim_write(const web_state_claim_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "state");
    gen_json_text(out, web_state_claim_state_str(in->state));
    if (in->has_url) {
        gen_json_key(out, &first, "url");
        gen_json_text(out, in->url);
    }
    if (in->has_expires_in_s) {
        gen_json_key(out, &first, "expiresInS");
        gen_json_int(out, (int64_t) in->expires_in_s);
    }
    gen_json_put(out, "}", 1);
}

typedef enum {
    WEB_STATE_PERSON_OP_ADD = 0,
    WEB_STATE_PERSON_OP_EDIT = 1,
    WEB_STATE_PERSON_OP_REMOVE = 2,
    WEB_STATE_PERSON_OP_ENROL = 3,
    WEB_STATE_PERSON_OP_COUNT = 4,
} web_state_person_op_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *web_state_person_op_str(web_state_person_op_t v)
{
    switch (v) {
    case WEB_STATE_PERSON_OP_ADD: return "ADD";
    case WEB_STATE_PERSON_OP_EDIT: return "EDIT";
    case WEB_STATE_PERSON_OP_REMOVE: return "REMOVE";
    case WEB_STATE_PERSON_OP_ENROL: return "ENROL";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool web_state_person_op_parse(const char *s, web_state_person_op_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "ADD") == 0) { *out = WEB_STATE_PERSON_OP_ADD; return true; }
    if (strcmp(s, "EDIT") == 0) { *out = WEB_STATE_PERSON_OP_EDIT; return true; }
    if (strcmp(s, "REMOVE") == 0) { *out = WEB_STATE_PERSON_OP_REMOVE; return true; }
    if (strcmp(s, "ENROL") == 0) { *out = WEB_STATE_PERSON_OP_ENROL; return true; }
    return false;
}

typedef enum {
    WEB_STATE_PERSON_STATE_ASKING = 0,
    WEB_STATE_PERSON_STATE_ADDED = 1,
    WEB_STATE_PERSON_STATE_EDITED = 2,
    WEB_STATE_PERSON_STATE_REMOVED = 3,
    WEB_STATE_PERSON_STATE_FULL = 4,
    WEB_STATE_PERSON_STATE_NOT_FOUND = 5,
    WEB_STATE_PERSON_STATE_NO_OWNER = 6,
    WEB_STATE_PERSON_STATE_REFUSED = 7,
    WEB_STATE_PERSON_STATE_FAILED = 8,
    WEB_STATE_PERSON_STATE_OPENED = 9,
    WEB_STATE_PERSON_STATE_COUNT = 10,
} web_state_person_state_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *web_state_person_state_str(web_state_person_state_t v)
{
    switch (v) {
    case WEB_STATE_PERSON_STATE_ASKING: return "ASKING";
    case WEB_STATE_PERSON_STATE_ADDED: return "ADDED";
    case WEB_STATE_PERSON_STATE_EDITED: return "EDITED";
    case WEB_STATE_PERSON_STATE_REMOVED: return "REMOVED";
    case WEB_STATE_PERSON_STATE_FULL: return "FULL";
    case WEB_STATE_PERSON_STATE_NOT_FOUND: return "NOT_FOUND";
    case WEB_STATE_PERSON_STATE_NO_OWNER: return "NO_OWNER";
    case WEB_STATE_PERSON_STATE_REFUSED: return "REFUSED";
    case WEB_STATE_PERSON_STATE_FAILED: return "FAILED";
    case WEB_STATE_PERSON_STATE_OPENED: return "OPENED";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool web_state_person_state_parse(const char *s, web_state_person_state_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "ASKING") == 0) { *out = WEB_STATE_PERSON_STATE_ASKING; return true; }
    if (strcmp(s, "ADDED") == 0) { *out = WEB_STATE_PERSON_STATE_ADDED; return true; }
    if (strcmp(s, "EDITED") == 0) { *out = WEB_STATE_PERSON_STATE_EDITED; return true; }
    if (strcmp(s, "REMOVED") == 0) { *out = WEB_STATE_PERSON_STATE_REMOVED; return true; }
    if (strcmp(s, "FULL") == 0) { *out = WEB_STATE_PERSON_STATE_FULL; return true; }
    if (strcmp(s, "NOT_FOUND") == 0) { *out = WEB_STATE_PERSON_STATE_NOT_FOUND; return true; }
    if (strcmp(s, "NO_OWNER") == 0) { *out = WEB_STATE_PERSON_STATE_NO_OWNER; return true; }
    if (strcmp(s, "REFUSED") == 0) { *out = WEB_STATE_PERSON_STATE_REFUSED; return true; }
    if (strcmp(s, "FAILED") == 0) { *out = WEB_STATE_PERSON_STATE_FAILED; return true; }
    if (strcmp(s, "OPENED") == 0) { *out = WEB_STATE_PERSON_STATE_OPENED; return true; }
    return false;
}

typedef struct {
    web_state_person_op_t op;
    web_state_person_state_t state;
    char code[10];
    bool has_code;
} web_state_person_t;

/** Fill out from a parsed web_state_person object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_state_person_from_json(const cJSON *root, web_state_person_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "op");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !web_state_person_op_parse(item->valuestring, &out->op)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "state");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !web_state_person_state_parse(item->valuestring, &out->state)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "code");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->code)) { return false; }
        strcpy(out->code, item->valuestring);
        out->has_code = true;
    }
    return true;
}

/** Build the JSON object of one web_state_person for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_state_person_to_json(const web_state_person_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "op", web_state_person_op_str(in->op));
    cJSON_AddStringToObject(root, "state", web_state_person_state_str(in->state));
    if (in->has_code) {
        cJSON_AddStringToObject(root, "code", in->code);
    }
    return root;
}

/** Print one web_state_person as web_state_person_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_state_person_write(const web_state_person_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "op");
    gen_json_text(out, web_state_person_op_str(in->op));
    gen_json_key(out, &first, "state");
    gen_json_text(out, web_state_person_state_str(in->state));
    if (in->has_code) {
        gen_json_key(out, &first, "code");
        gen_json_text(out, in->code);
    }
    gen_json_put(out, "}", 1);
}

typedef struct {
    uint8_t volume;
    uint8_t volume_min;
} web_state_settings_t;

/** Fill out from a parsed web_state_settings object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_state_settings_from_json(const cJSON *root, web_state_settings_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "volume");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 100.0) { return false; }
        out->volume = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "volumeMin");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 100.0) { return false; }
        out->volume_min = (uint8_t) item->valuedouble;
    }
    return true;
}

/** Build the JSON object of one web_state_settings for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_state_settings_to_json(const web_state_settings_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddNumberToObject(root, "volume", (double) in->volume);
    cJSON_AddNumberToObject(root, "volumeMin", (double) in->volume_min);
    return root;
}

/** Print one web_state_settings as web_state_settings_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_state_settings_write(const web_state_settings_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "volume");
    gen_json_int(out, (int64_t) in->volume);
    gen_json_key(out, &first, "volumeMin");
    gen_json_int(out, (int64_t) in->volume_min);
    gen_json_put(out, "}", 1);
}

typedef struct {
    char fw[129];
} web_state_status_t;

/** Fill out from a parsed web_state_status object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_state_status_from_json(const cJSON *root, web_state_status_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "fw");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->fw)) { return false; }
        strcpy(out->fw, item->valuestring);
    }
    return true;
}

/** Build the JSON object of one web_state_status for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_state_status_to_json(const web_state_status_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "fw", in->fw);
    return root;
}

/** Print one web_state_status as web_state_status_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_state_status_write(const web_state_status_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "fw");
    gen_json_text(out, in->fw);
    gen_json_put(out, "}", 1);
}

typedef struct {
    char address[18];
    char name[129];
    bool paired;
    bool connected;
    bool connecting;
    bool failed;
    uint8_t battery_percent;
    bool has_battery_percent;
} web_state_headset_devices_item_t;

/** Fill out from a parsed web_state_headset_devices object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_state_headset_devices_item_from_json(const cJSON *root, web_state_headset_devices_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "address");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->address)) { return false; }
        strcpy(out->address, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "name");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->name)) { return false; }
        strcpy(out->name, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "paired");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->paired = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "connected");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->connected = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "connecting");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->connecting = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "failed");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->failed = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "batteryPercent");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 10.0 || item->valuedouble > 100.0) { return false; }
        out->battery_percent = (uint8_t) item->valuedouble;
        out->has_battery_percent = true;
    }
    return true;
}

/** Build the JSON object of one web_state_headset_devices for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_state_headset_devices_item_to_json(const web_state_headset_devices_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "address", in->address);
    cJSON_AddStringToObject(root, "name", in->name);
    cJSON_AddBoolToObject(root, "paired", in->paired);
    cJSON_AddBoolToObject(root, "connected", in->connected);
    cJSON_AddBoolToObject(root, "connecting", in->connecting);
    cJSON_AddBoolToObject(root, "failed", in->failed);
    if (in->has_battery_percent) {
        cJSON_AddNumberToObject(root, "batteryPercent", (double) in->battery_percent);
    }
    return root;
}

/** Print one web_state_headset_devices as web_state_headset_devices_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_state_headset_devices_item_write(const web_state_headset_devices_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "address");
    gen_json_text(out, in->address);
    gen_json_key(out, &first, "name");
    gen_json_text(out, in->name);
    gen_json_key(out, &first, "paired");
    gen_json_bool(out, in->paired);
    gen_json_key(out, &first, "connected");
    gen_json_bool(out, in->connected);
    gen_json_key(out, &first, "connecting");
    gen_json_bool(out, in->connecting);
    gen_json_key(out, &first, "failed");
    gen_json_bool(out, in->failed);
    if (in->has_battery_percent) {
        gen_json_key(out, &first, "batteryPercent");
        gen_json_int(out, (int64_t) in->battery_percent);
    }
    gen_json_put(out, "}", 1);
}

typedef struct {
    bool searching;
    web_state_headset_devices_item_t devices[8];
    uint8_t devices_count;
} web_state_headset_t;

/** Fill out from a parsed web_state_headset object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_state_headset_from_json(const cJSON *root, web_state_headset_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "searching");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->searching = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "devices");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 8) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!web_state_headset_devices_item_from_json(el, &out->devices[out->devices_count])) { return false; }
            out->devices_count++;
        }
    }
    return true;
}

/** Build the JSON object of one web_state_headset for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_state_headset_to_json(const web_state_headset_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddBoolToObject(root, "searching", in->searching);
    cJSON *devices_arr = cJSON_AddArrayToObject(root, "devices");
    for (int i = 0; devices_arr != NULL && i < in->devices_count; i++) {
        cJSON_AddItemToArray(devices_arr, web_state_headset_devices_item_to_json(&in->devices[i]));
    }
    return root;
}

/** Print one web_state_headset as web_state_headset_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_state_headset_write(const web_state_headset_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "searching");
    gen_json_bool(out, in->searching);
    gen_json_key(out, &first, "devices");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->devices_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        web_state_headset_devices_item_write(&in->devices[i], out);
    }
    gen_json_put(out, "]", 1);
    gen_json_put(out, "}", 1);
}

typedef enum {
    WEB_STATE_ENROL_STATE_LISTENING = 0,
    WEB_STATE_ENROL_STATE_DONE = 1,
    WEB_STATE_ENROL_STATE_ENDED = 2,
    WEB_STATE_ENROL_STATE_COUNT = 3,
} web_state_enrol_state_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *web_state_enrol_state_str(web_state_enrol_state_t v)
{
    switch (v) {
    case WEB_STATE_ENROL_STATE_LISTENING: return "LISTENING";
    case WEB_STATE_ENROL_STATE_DONE: return "DONE";
    case WEB_STATE_ENROL_STATE_ENDED: return "ENDED";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool web_state_enrol_state_parse(const char *s, web_state_enrol_state_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "LISTENING") == 0) { *out = WEB_STATE_ENROL_STATE_LISTENING; return true; }
    if (strcmp(s, "DONE") == 0) { *out = WEB_STATE_ENROL_STATE_DONE; return true; }
    if (strcmp(s, "ENDED") == 0) { *out = WEB_STATE_ENROL_STATE_ENDED; return true; }
    return false;
}

typedef struct {
    bool checks;
    bool records;
    char enrolled[8][10];
    uint8_t enrolled_count;
    char code[10];
    uint8_t count;
    uint8_t need;
    web_state_enrol_state_t state;
    bool has_code;
    bool has_count;
    bool has_need;
    bool has_state;
} web_state_enrol_t;

/** Fill out from a parsed web_state_enrol object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_state_enrol_from_json(const cJSON *root, web_state_enrol_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "checks");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->checks = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "records");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->records = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "enrolled");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 8) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!cJSON_IsString(el) || strlen(el->valuestring) >= sizeof(out->enrolled[out->enrolled_count])) { return false; }
            strcpy(out->enrolled[out->enrolled_count], el->valuestring);
            out->enrolled_count++;
        }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "code");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->code)) { return false; }
        strcpy(out->code, item->valuestring);
        out->has_code = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "count");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 0.0 || item->valuedouble > 255.0) { return false; }
        out->count = (uint8_t) item->valuedouble;
        out->has_count = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "need");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 255.0) { return false; }
        out->need = (uint8_t) item->valuedouble;
        out->has_need = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "state");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !web_state_enrol_state_parse(item->valuestring, &out->state)) { return false; }
        out->has_state = true;
    }
    return true;
}

/** Build the JSON object of one web_state_enrol for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_state_enrol_to_json(const web_state_enrol_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddBoolToObject(root, "checks", in->checks);
    cJSON_AddBoolToObject(root, "records", in->records);
    cJSON *enrolled_arr = cJSON_AddArrayToObject(root, "enrolled");
    for (int i = 0; enrolled_arr != NULL && i < in->enrolled_count; i++) {
        cJSON_AddItemToArray(enrolled_arr, cJSON_CreateString(in->enrolled[i]));
    }
    if (in->has_code) {
        cJSON_AddStringToObject(root, "code", in->code);
    }
    if (in->has_count) {
        cJSON_AddNumberToObject(root, "count", (double) in->count);
    }
    if (in->has_need) {
        cJSON_AddNumberToObject(root, "need", (double) in->need);
    }
    if (in->has_state) {
        cJSON_AddStringToObject(root, "state", web_state_enrol_state_str(in->state));
    }
    return root;
}

/** Print one web_state_enrol as web_state_enrol_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_state_enrol_write(const web_state_enrol_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "checks");
    gen_json_bool(out, in->checks);
    gen_json_key(out, &first, "records");
    gen_json_bool(out, in->records);
    gen_json_key(out, &first, "enrolled");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->enrolled_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        gen_json_text(out, in->enrolled[i]);
    }
    gen_json_put(out, "]", 1);
    if (in->has_code) {
        gen_json_key(out, &first, "code");
        gen_json_text(out, in->code);
    }
    if (in->has_count) {
        gen_json_key(out, &first, "count");
        gen_json_int(out, (int64_t) in->count);
    }
    if (in->has_need) {
        gen_json_key(out, &first, "need");
        gen_json_int(out, (int64_t) in->need);
    }
    if (in->has_state) {
        gen_json_key(out, &first, "state");
        gen_json_text(out, web_state_enrol_state_str(in->state));
    }
    gen_json_put(out, "}", 1);
}

typedef struct {
    char device_id[33];
    bool online;
    sample_plan_t plan;
    web_state_recording_t recording;
    web_state_done_t done;
    sample_result_t results[8];
    uint8_t results_count;
    bool pin_set;
    web_state_wifi_t wifi;
    web_state_networks_item_t networks[16];
    uint8_t networks_count;
    web_state_claim_t claim;
    web_state_person_t person;
    web_state_settings_t settings;
    web_state_status_t status;
    web_state_headset_t headset;
    web_state_enrol_t enrol;
    bool has_plan;
    bool has_recording;
    bool has_done;
    bool has_networks;
    bool has_claim;
    bool has_person;
    bool has_headset;
    bool has_enrol;
} web_state_t;

/** Fill out from a parsed web_state object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool web_state_from_json(const cJSON *root, web_state_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "deviceId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->device_id)) { return false; }
        strcpy(out->device_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "online");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->online = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "plan");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!sample_plan_from_json(item, &out->plan)) { return false; }
        out->has_plan = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "recording");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!web_state_recording_from_json(item, &out->recording)) { return false; }
        out->has_recording = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "done");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!web_state_done_from_json(item, &out->done)) { return false; }
        out->has_done = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "results");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 8) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!sample_result_from_json(el, &out->results[out->results_count])) { return false; }
            out->results_count++;
        }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "pinSet");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->pin_set = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "wifi");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!web_state_wifi_from_json(item, &out->wifi)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "networks");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 16) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!web_state_networks_item_from_json(el, &out->networks[out->networks_count])) { return false; }
            out->networks_count++;
        }
        out->has_networks = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "claim");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!web_state_claim_from_json(item, &out->claim)) { return false; }
        out->has_claim = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "person");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!web_state_person_from_json(item, &out->person)) { return false; }
        out->has_person = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "settings");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!web_state_settings_from_json(item, &out->settings)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "status");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!web_state_status_from_json(item, &out->status)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "headset");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!web_state_headset_from_json(item, &out->headset)) { return false; }
        out->has_headset = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "enrol");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!web_state_enrol_from_json(item, &out->enrol)) { return false; }
        out->has_enrol = true;
    }
    return true;
}

/** Build the JSON object of one web_state for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *web_state_to_json(const web_state_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "deviceId", in->device_id);
    cJSON_AddBoolToObject(root, "online", in->online);
    if (in->has_plan) {
        cJSON_AddItemToObject(root, "plan", sample_plan_to_json(&in->plan));
    }
    if (in->has_recording) {
        cJSON_AddItemToObject(root, "recording", web_state_recording_to_json(&in->recording));
    }
    if (in->has_done) {
        cJSON_AddItemToObject(root, "done", web_state_done_to_json(&in->done));
    }
    cJSON *results_arr = cJSON_AddArrayToObject(root, "results");
    for (int i = 0; results_arr != NULL && i < in->results_count; i++) {
        cJSON_AddItemToArray(results_arr, sample_result_to_json(&in->results[i]));
    }
    cJSON_AddBoolToObject(root, "pinSet", in->pin_set);
    cJSON_AddItemToObject(root, "wifi", web_state_wifi_to_json(&in->wifi));
    if (in->has_networks) {
        cJSON *networks_arr = cJSON_AddArrayToObject(root, "networks");
        for (int i = 0; networks_arr != NULL && i < in->networks_count; i++) {
            cJSON_AddItemToArray(networks_arr, web_state_networks_item_to_json(&in->networks[i]));
        }
    }
    if (in->has_claim) {
        cJSON_AddItemToObject(root, "claim", web_state_claim_to_json(&in->claim));
    }
    if (in->has_person) {
        cJSON_AddItemToObject(root, "person", web_state_person_to_json(&in->person));
    }
    cJSON_AddItemToObject(root, "settings", web_state_settings_to_json(&in->settings));
    cJSON_AddItemToObject(root, "status", web_state_status_to_json(&in->status));
    if (in->has_headset) {
        cJSON_AddItemToObject(root, "headset", web_state_headset_to_json(&in->headset));
    }
    if (in->has_enrol) {
        cJSON_AddItemToObject(root, "enrol", web_state_enrol_to_json(&in->enrol));
    }
    return root;
}

/** Print one web_state as web_state_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void web_state_write(const web_state_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "deviceId");
    gen_json_text(out, in->device_id);
    gen_json_key(out, &first, "online");
    gen_json_bool(out, in->online);
    if (in->has_plan) {
        gen_json_key(out, &first, "plan");
        sample_plan_write(&in->plan, out);
    }
    if (in->has_recording) {
        gen_json_key(out, &first, "recording");
        web_state_recording_write(&in->recording, out);
    }
    if (in->has_done) {
        gen_json_key(out, &first, "done");
        web_state_done_write(&in->done, out);
    }
    gen_json_key(out, &first, "results");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->results_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        sample_result_write(&in->results[i], out);
    }
    gen_json_put(out, "]", 1);
    gen_json_key(out, &first, "pinSet");
    gen_json_bool(out, in->pin_set);
    gen_json_key(out, &first, "wifi");
    web_state_wifi_write(&in->wifi, out);
    if (in->has_networks) {
        gen_json_key(out, &first, "networks");
        gen_json_put(out, "[", 1);
        for (int i = 0; i < in->networks_count; i++) {
            if (i > 0) { gen_json_put(out, ",", 1); }
            web_state_networks_item_write(&in->networks[i], out);
        }
        gen_json_put(out, "]", 1);
    }
    if (in->has_claim) {
        gen_json_key(out, &first, "claim");
        web_state_claim_write(&in->claim, out);
    }
    if (in->has_person) {
        gen_json_key(out, &first, "person");
        web_state_person_write(&in->person, out);
    }
    gen_json_key(out, &first, "settings");
    web_state_settings_write(&in->settings, out);
    gen_json_key(out, &first, "status");
    web_state_status_write(&in->status, out);
    if (in->has_headset) {
        gen_json_key(out, &first, "headset");
        web_state_headset_write(&in->headset, out);
    }
    if (in->has_enrol) {
        gen_json_key(out, &first, "enrol");
        web_state_enrol_write(&in->enrol, out);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_WEB_STATE_TEXT_MAX_BYTES 29367 // no string escaped

typedef enum {
    WIFI_STATE_INFO_SECURITY_OPEN = 0,
    WIFI_STATE_INFO_SECURITY_WEP = 1,
    WIFI_STATE_INFO_SECURITY_WPA = 2,
    WIFI_STATE_INFO_SECURITY_WPA2 = 3,
    WIFI_STATE_INFO_SECURITY_WPA3 = 4,
    WIFI_STATE_INFO_SECURITY_WPA2_WPA3 = 5,
    WIFI_STATE_INFO_SECURITY_OTHER = 6,
    WIFI_STATE_INFO_SECURITY_COUNT = 7,
} wifi_state_info_security_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *wifi_state_info_security_str(wifi_state_info_security_t v)
{
    switch (v) {
    case WIFI_STATE_INFO_SECURITY_OPEN: return "OPEN";
    case WIFI_STATE_INFO_SECURITY_WEP: return "WEP";
    case WIFI_STATE_INFO_SECURITY_WPA: return "WPA";
    case WIFI_STATE_INFO_SECURITY_WPA2: return "WPA2";
    case WIFI_STATE_INFO_SECURITY_WPA3: return "WPA3";
    case WIFI_STATE_INFO_SECURITY_WPA2_WPA3: return "WPA2_WPA3";
    case WIFI_STATE_INFO_SECURITY_OTHER: return "OTHER";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool wifi_state_info_security_parse(const char *s, wifi_state_info_security_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "OPEN") == 0) { *out = WIFI_STATE_INFO_SECURITY_OPEN; return true; }
    if (strcmp(s, "WEP") == 0) { *out = WIFI_STATE_INFO_SECURITY_WEP; return true; }
    if (strcmp(s, "WPA") == 0) { *out = WIFI_STATE_INFO_SECURITY_WPA; return true; }
    if (strcmp(s, "WPA2") == 0) { *out = WIFI_STATE_INFO_SECURITY_WPA2; return true; }
    if (strcmp(s, "WPA3") == 0) { *out = WIFI_STATE_INFO_SECURITY_WPA3; return true; }
    if (strcmp(s, "WPA2_WPA3") == 0) { *out = WIFI_STATE_INFO_SECURITY_WPA2_WPA3; return true; }
    if (strcmp(s, "OTHER") == 0) { *out = WIFI_STATE_INFO_SECURITY_OTHER; return true; }
    return false;
}

typedef struct {
    char netmask[16];
    char gateway[16];
    char dns[16];
    uint8_t channel;
    char bssid[18];
    wifi_state_info_security_t security;
    bool has_dns;
} wifi_state_info_t;

/** Fill out from a parsed wifi_state_info object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool wifi_state_info_from_json(const cJSON *root, wifi_state_info_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "netmask");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->netmask)) { return false; }
        strcpy(out->netmask, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "gateway");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->gateway)) { return false; }
        strcpy(out->gateway, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "dns");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->dns)) { return false; }
        strcpy(out->dns, item->valuestring);
        out->has_dns = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "channel");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < 1.0 || item->valuedouble > 14.0) { return false; }
        out->channel = (uint8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "bssid");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->bssid)) { return false; }
        strcpy(out->bssid, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "security");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !wifi_state_info_security_parse(item->valuestring, &out->security)) { return false; }
    }
    return true;
}

/** Build the JSON object of one wifi_state_info for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *wifi_state_info_to_json(const wifi_state_info_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "netmask", in->netmask);
    cJSON_AddStringToObject(root, "gateway", in->gateway);
    if (in->has_dns) {
        cJSON_AddStringToObject(root, "dns", in->dns);
    }
    cJSON_AddNumberToObject(root, "channel", (double) in->channel);
    cJSON_AddStringToObject(root, "bssid", in->bssid);
    cJSON_AddStringToObject(root, "security", wifi_state_info_security_str(in->security));
    return root;
}

/** Print one wifi_state_info as wifi_state_info_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void wifi_state_info_write(const wifi_state_info_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "netmask");
    gen_json_text(out, in->netmask);
    gen_json_key(out, &first, "gateway");
    gen_json_text(out, in->gateway);
    if (in->has_dns) {
        gen_json_key(out, &first, "dns");
        gen_json_text(out, in->dns);
    }
    gen_json_key(out, &first, "channel");
    gen_json_int(out, (int64_t) in->channel);
    gen_json_key(out, &first, "bssid");
    gen_json_text(out, in->bssid);
    gen_json_key(out, &first, "security");
    gen_json_text(out, wifi_state_info_security_str(in->security));
    gen_json_put(out, "}", 1);
}

typedef struct {
    char ssid[129];
    bool secure;
} wifi_state_known_item_t;

/** Fill out from a parsed wifi_state_known object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool wifi_state_known_item_from_json(const cJSON *root, wifi_state_known_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "ssid");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->ssid)) { return false; }
        strcpy(out->ssid, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "secure");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->secure = cJSON_IsTrue(item);
    }
    return true;
}

/** Build the JSON object of one wifi_state_known for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *wifi_state_known_item_to_json(const wifi_state_known_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "ssid", in->ssid);
    cJSON_AddBoolToObject(root, "secure", in->secure);
    return root;
}

/** Print one wifi_state_known as wifi_state_known_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void wifi_state_known_item_write(const wifi_state_known_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "ssid");
    gen_json_text(out, in->ssid);
    gen_json_key(out, &first, "secure");
    gen_json_bool(out, in->secure);
    gen_json_put(out, "}", 1);
}

typedef struct {
    char ssid[129];
    int8_t rssi_dbm;
    bool secure;
} wifi_state_networks_item_t;

/** Fill out from a parsed wifi_state_networks object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool wifi_state_networks_item_from_json(const cJSON *root, wifi_state_networks_item_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "ssid");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->ssid)) { return false; }
        strcpy(out->ssid, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "rssiDbm");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -128.0 || item->valuedouble > 0.0) { return false; }
        out->rssi_dbm = (int8_t) item->valuedouble;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "secure");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->secure = cJSON_IsTrue(item);
    }
    return true;
}

/** Build the JSON object of one wifi_state_networks for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *wifi_state_networks_item_to_json(const wifi_state_networks_item_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "ssid", in->ssid);
    cJSON_AddNumberToObject(root, "rssiDbm", (double) in->rssi_dbm);
    cJSON_AddBoolToObject(root, "secure", in->secure);
    return root;
}

/** Print one wifi_state_networks as wifi_state_networks_item_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void wifi_state_networks_item_write(const wifi_state_networks_item_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "ssid");
    gen_json_text(out, in->ssid);
    gen_json_key(out, &first, "rssiDbm");
    gen_json_int(out, (int64_t) in->rssi_dbm);
    gen_json_key(out, &first, "secure");
    gen_json_bool(out, in->secure);
    gen_json_put(out, "}", 1);
}

typedef enum {
    WIFI_STATE_LAST_OP_JOIN = 0,
    WIFI_STATE_LAST_OP_FORGET = 1,
    WIFI_STATE_LAST_OP_COUNT = 2,
} wifi_state_last_op_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *wifi_state_last_op_str(wifi_state_last_op_t v)
{
    switch (v) {
    case WIFI_STATE_LAST_OP_JOIN: return "JOIN";
    case WIFI_STATE_LAST_OP_FORGET: return "FORGET";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool wifi_state_last_op_parse(const char *s, wifi_state_last_op_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "JOIN") == 0) { *out = WIFI_STATE_LAST_OP_JOIN; return true; }
    if (strcmp(s, "FORGET") == 0) { *out = WIFI_STATE_LAST_OP_FORGET; return true; }
    return false;
}

typedef enum {
    WIFI_STATE_LAST_RESULT_OK = 0,
    WIFI_STATE_LAST_RESULT_WRONG_PASSWORD = 1,
    WIFI_STATE_LAST_RESULT_NO_NETWORK = 2,
    WIFI_STATE_LAST_RESULT_TIMEOUT = 3,
    WIFI_STATE_LAST_RESULT_NO_SERVER = 4,
    WIFI_STATE_LAST_RESULT_REFUSED = 5,
    WIFI_STATE_LAST_RESULT_BUSY = 6,
    WIFI_STATE_LAST_RESULT_COUNT = 7,
} wifi_state_last_result_t;

/** Contract spelling of a value; "" when it is out of range.
 *  @ctx any | non-blocking | returns a static string
 */
static inline const char *wifi_state_last_result_str(wifi_state_last_result_t v)
{
    switch (v) {
    case WIFI_STATE_LAST_RESULT_OK: return "OK";
    case WIFI_STATE_LAST_RESULT_WRONG_PASSWORD: return "WRONG_PASSWORD";
    case WIFI_STATE_LAST_RESULT_NO_NETWORK: return "NO_NETWORK";
    case WIFI_STATE_LAST_RESULT_TIMEOUT: return "TIMEOUT";
    case WIFI_STATE_LAST_RESULT_NO_SERVER: return "NO_SERVER";
    case WIFI_STATE_LAST_RESULT_REFUSED: return "REFUSED";
    case WIFI_STATE_LAST_RESULT_BUSY: return "BUSY";
    default: return "";
    }
}

/** Value of a contract spelling.
 *  @ctx any | non-blocking
 *  @ret false for NULL or a spelling the contract does not list
 */
static inline bool wifi_state_last_result_parse(const char *s, wifi_state_last_result_t *out)
{
    if (s == NULL || out == NULL) { return false; }
    if (strcmp(s, "OK") == 0) { *out = WIFI_STATE_LAST_RESULT_OK; return true; }
    if (strcmp(s, "WRONG_PASSWORD") == 0) { *out = WIFI_STATE_LAST_RESULT_WRONG_PASSWORD; return true; }
    if (strcmp(s, "NO_NETWORK") == 0) { *out = WIFI_STATE_LAST_RESULT_NO_NETWORK; return true; }
    if (strcmp(s, "TIMEOUT") == 0) { *out = WIFI_STATE_LAST_RESULT_TIMEOUT; return true; }
    if (strcmp(s, "NO_SERVER") == 0) { *out = WIFI_STATE_LAST_RESULT_NO_SERVER; return true; }
    if (strcmp(s, "REFUSED") == 0) { *out = WIFI_STATE_LAST_RESULT_REFUSED; return true; }
    if (strcmp(s, "BUSY") == 0) { *out = WIFI_STATE_LAST_RESULT_BUSY; return true; }
    return false;
}

typedef struct {
    wifi_state_last_op_t op;
    char ssid[129];
    wifi_state_last_result_t result;
} wifi_state_last_t;

/** Fill out from a parsed wifi_state_last object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool wifi_state_last_from_json(const cJSON *root, wifi_state_last_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "op");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !wifi_state_last_op_parse(item->valuestring, &out->op)) { return false; }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "ssid");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->ssid)) { return false; }
        strcpy(out->ssid, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "result");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || !wifi_state_last_result_parse(item->valuestring, &out->result)) { return false; }
    }
    return true;
}

/** Build the JSON object of one wifi_state_last for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *wifi_state_last_to_json(const wifi_state_last_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "op", wifi_state_last_op_str(in->op));
    cJSON_AddStringToObject(root, "ssid", in->ssid);
    cJSON_AddStringToObject(root, "result", wifi_state_last_result_str(in->result));
    return root;
}

/** Print one wifi_state_last as wifi_state_last_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void wifi_state_last_write(const wifi_state_last_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "op");
    gen_json_text(out, wifi_state_last_op_str(in->op));
    gen_json_key(out, &first, "ssid");
    gen_json_text(out, in->ssid);
    gen_json_key(out, &first, "result");
    gen_json_text(out, wifi_state_last_result_str(in->result));
    gen_json_put(out, "}", 1);
}

typedef struct {
    char device_id[33];
    bool joined;
    char ssid[129];
    char ip[16];
    int8_t rssi_dbm;
    wifi_state_info_t info;
    wifi_state_known_item_t known[5];
    uint8_t known_count;
    wifi_state_networks_item_t networks[16];
    uint8_t networks_count;
    bool scanning;
    wifi_state_last_t last;
    bool has_ssid;
    bool has_ip;
    bool has_rssi_dbm;
    bool has_info;
    bool has_last;
} wifi_state_t;

/** Fill out from a parsed wifi_state object, checking type, range, enum and size.
 *  @ctx any | non-blocking | out is cleared first; strings are copied, not borrowed
 *  @ret false on the first field outside the contract; out is then partly filled
 */
static inline bool wifi_state_from_json(const cJSON *root, wifi_state_t *out)
{
    if (!cJSON_IsObject(root) || out == NULL) { return false; }
    memset(out, 0, sizeof(*out));
    const cJSON *item = NULL;
    item = cJSON_GetObjectItemCaseSensitive(root, "deviceId");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->device_id)) { return false; }
        strcpy(out->device_id, item->valuestring);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "joined");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->joined = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "ssid");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->ssid)) { return false; }
        strcpy(out->ssid, item->valuestring);
        out->has_ssid = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "ip");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsString(item) || strlen(item->valuestring) >= sizeof(out->ip)) { return false; }
        strcpy(out->ip, item->valuestring);
        out->has_ip = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "rssiDbm");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!cJSON_IsNumber(item)) { return false; }
        if (item->valuedouble < -128.0 || item->valuedouble > 0.0) { return false; }
        out->rssi_dbm = (int8_t) item->valuedouble;
        out->has_rssi_dbm = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "info");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!wifi_state_info_from_json(item, &out->info)) { return false; }
        out->has_info = true;
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "known");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 5) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!wifi_state_known_item_from_json(el, &out->known[out->known_count])) { return false; }
            out->known_count++;
        }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "networks");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsArray(item) || cJSON_GetArraySize(item) > 16) { return false; }
        if (cJSON_GetArraySize(item) < 0) { return false; }
        const cJSON *el = NULL;
        cJSON_ArrayForEach(el, item) {
            if (!wifi_state_networks_item_from_json(el, &out->networks[out->networks_count])) { return false; }
            out->networks_count++;
        }
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "scanning");
    if (item == NULL) { return false; }
    if (item != NULL) {
        if (!cJSON_IsBool(item)) { return false; }
        out->scanning = cJSON_IsTrue(item);
    }
    item = cJSON_GetObjectItemCaseSensitive(root, "last");
    if (item == NULL) { item = NULL; }
    if (item != NULL) {
        if (!wifi_state_last_from_json(item, &out->last)) { return false; }
        out->has_last = true;
    }
    return true;
}

/** Build the JSON object of one wifi_state for publishing.
 *  @ctx any | non-blocking | allocates through cJSON: caller frees with cJSON_Delete
 *  @ret NULL when the root object cannot be allocated
 */
static inline cJSON *wifi_state_to_json(const wifi_state_t *in)
{
    if (in == NULL) { return NULL; }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) { return NULL; }
    cJSON_AddStringToObject(root, "deviceId", in->device_id);
    cJSON_AddBoolToObject(root, "joined", in->joined);
    if (in->has_ssid) {
        cJSON_AddStringToObject(root, "ssid", in->ssid);
    }
    if (in->has_ip) {
        cJSON_AddStringToObject(root, "ip", in->ip);
    }
    if (in->has_rssi_dbm) {
        cJSON_AddNumberToObject(root, "rssiDbm", (double) in->rssi_dbm);
    }
    if (in->has_info) {
        cJSON_AddItemToObject(root, "info", wifi_state_info_to_json(&in->info));
    }
    cJSON *known_arr = cJSON_AddArrayToObject(root, "known");
    for (int i = 0; known_arr != NULL && i < in->known_count; i++) {
        cJSON_AddItemToArray(known_arr, wifi_state_known_item_to_json(&in->known[i]));
    }
    cJSON *networks_arr = cJSON_AddArrayToObject(root, "networks");
    for (int i = 0; networks_arr != NULL && i < in->networks_count; i++) {
        cJSON_AddItemToArray(networks_arr, wifi_state_networks_item_to_json(&in->networks[i]));
    }
    cJSON_AddBoolToObject(root, "scanning", in->scanning);
    if (in->has_last) {
        cJSON_AddItemToObject(root, "last", wifi_state_last_to_json(&in->last));
    }
    return root;
}

/** Print one wifi_state as wifi_state_to_json would, straight from the struct into out.
 *  @ctx the writer's task | blocking as long as out->flush | allocates nothing
 */
static inline void wifi_state_write(const wifi_state_t *in, gen_json_out_t *out)
{
    bool first = true;
    gen_json_put(out, "{", 1);
    gen_json_key(out, &first, "deviceId");
    gen_json_text(out, in->device_id);
    gen_json_key(out, &first, "joined");
    gen_json_bool(out, in->joined);
    if (in->has_ssid) {
        gen_json_key(out, &first, "ssid");
        gen_json_text(out, in->ssid);
    }
    if (in->has_ip) {
        gen_json_key(out, &first, "ip");
        gen_json_text(out, in->ip);
    }
    if (in->has_rssi_dbm) {
        gen_json_key(out, &first, "rssiDbm");
        gen_json_int(out, (int64_t) in->rssi_dbm);
    }
    if (in->has_info) {
        gen_json_key(out, &first, "info");
        wifi_state_info_write(&in->info, out);
    }
    gen_json_key(out, &first, "known");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->known_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        wifi_state_known_item_write(&in->known[i], out);
    }
    gen_json_put(out, "]", 1);
    gen_json_key(out, &first, "networks");
    gen_json_put(out, "[", 1);
    for (int i = 0; i < in->networks_count; i++) {
        if (i > 0) { gen_json_put(out, ",", 1); }
        wifi_state_networks_item_write(&in->networks[i], out);
    }
    gen_json_put(out, "]", 1);
    gen_json_key(out, &first, "scanning");
    gen_json_bool(out, in->scanning);
    if (in->has_last) {
        gen_json_key(out, &first, "last");
        wifi_state_last_write(&in->last, out);
    }
    gen_json_put(out, "}", 1);
}

#define GEN_WIFI_STATE_TEXT_MAX_BYTES 4113 // no string escaped

#ifdef __cplusplus
}
#endif
