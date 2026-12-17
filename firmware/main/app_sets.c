#include "app_sets.h"

#include <inttypes.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>

#include "ai_engine.h"
#include "app_err.h"
#include "app_events.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "net_mqtt.h"
#include "storage_format.h"
#include "sys_storage.h"
#if CONFIG_APP_JOURNAL_ENABLE
#include "gen_journal.h"
#include "svc_voice.h"
#endif

#define US_PER_MS 1000
#define HEX 16

_Static_assert(sizeof(((command_set_t *)0)->commands) / sizeof(((command_set_t *)0)->commands[0]) <=
                   AI_ENGINE_COMMANDS_MAX,
               "a parsed set's names fit the arrays name_commands fills (KEHOACH 4.5.5)");

typedef struct {
    char id[APP_EVT_ID_MAX_BYTES];
    uint32_t clip;
} reply_t;

static const char *TAG = "app_sets";

static reply_t *s_replies; // PSRAM: the commands with an answer in words
static size_t s_replies_count;
static _Atomic uint32_t s_commands_version, s_works_version;
static atomic_bool s_changed;

#if CONFIG_APP_JOURNAL_ENABLE
#define WORKS_MAX (sizeof(((activity_set_t *)0)->activities) / sizeof(activity_set_activities_item_t))
#define CLIPS_MAX                                                                                            \
    (AI_ENGINE_COMMANDS_MAX + sizeof(activity_set_lines_t) / sizeof(((activity_set_lines_t *)0)->good) +     \
     WORKS_MAX * (2 + 2 * sizeof(((activity_set_activities_item_t *)0)->actions) /                           \
                          sizeof(activity_set_activities_item_actions_item_t)))

typedef struct {
    char id[sizeof(((activity_set_activities_item_t *)0)->id)];
    char text[sizeof(((activity_set_activities_item_t *)0)->text)];
} work_name_t;

static const char *const kWordIds[GEN_JOURNAL_PHRASE_COUNT] = GEN_JOURNAL_PHRASE_IDS;
static const char *const kWords[GEN_JOURNAL_PHRASE_COUNT] = GEN_JOURNAL_PHRASE_TEXTS;

static work_name_t *s_works; // PSRAM: listened for outside an entry
static size_t s_works_count;
static uint32_t *s_work_clips; // PSRAM, CLIPS_MAX
static size_t s_work_clips_count;
static activity_set_t *s_loaded; // read at boot, for app_sets_share
static atomic_int s_focus_asked; // svc_journal_focus_t
static int s_focus;              // the one in use
#endif

static void *take(size_t count, size_t bytes)
{
    return heap_caps_calloc(count, bytes, MALLOC_CAP_SPIRAM);
}

static uint32_t clip_of(bool has, const char *digits)
{
    return has ? (uint32_t)strtoul(digits, NULL, HEX) : 0;
}

static void raise_error(uint32_t seq, const char *code, const char *id)
{
    const app_wiring_t *w = app_wiring();
    app_event_t e = {.kind = APP_EVT_ERROR, .seq = seq, .doa_deg = -1};
    strlcpy(e.code, code, sizeof(e.code));
    if (id != NULL) { strlcpy(e.command_id, id, sizeof(e.command_id)); }
    if (xQueueSend(w->event_up, &e, 0) != pdTRUE) {
        taskENTER_CRITICAL(w->afe_stats_lock);
        w->afe_stats->events_dropped++;
        taskEXIT_CRITICAL(w->afe_stats_lock);
    }
    ESP_LOGW(TAG, "ERROR %s %s", e.code, e.command_id);
}

static void keep_replies(const command_set_t *set)
{
    s_replies_count = 0;
    for (size_t c = 0; s_replies != NULL && c < set->commands_count; c++) {
        const uint32_t clip = clip_of(set->commands[c].has_clip, set->commands[c].clip);
        if (clip == 0) { continue; }
        reply_t *reply = &s_replies[s_replies_count++];
        strlcpy(reply->id, set->commands[c].id, sizeof(reply->id));
        reply->clip = clip;
    }
    atomic_store(&s_commands_version, set->version);
}

uint32_t app_sets_reply(const char *command_id)
{
    for (size_t i = 0; i < s_replies_count; i++) {
        if (strcmp(s_replies[i].id, command_id) == 0) { return s_replies[i].clip; }
    }
    return 0;
}

static svc_listen_commands_t name_commands(const command_set_t *set, const char **texts, const char **ids)
{
    for (uint16_t c = 0; c < set->commands_count; c++) {
        texts[c] = set->commands[c].text;
        ids[c] = set->commands[c].id;
    }
    return (svc_listen_commands_t){
        .texts = texts, .ids = ids, .n_commands = set->commands_count, .version = set->version};
}

static esp_err_t listen_to_commands(const command_set_t *set, uint16_t *unreadable)
{
    // Two pointers a command outgrow what nhan_task's stack spares; svc_listen copies what it keeps of them.
    const char **names = take(2 * AI_ENGINE_COMMANDS_MAX, sizeof(*names));
    if (names == NULL) { return ESP_ERR_NO_MEM; }
    const svc_listen_commands_t commands = name_commands(set, names, names + AI_ENGINE_COMMANDS_MAX);
    const esp_err_t err = svc_listen_set_commands(&commands, unreadable);
    heap_caps_free(names);
    return err;
}

static esp_err_t read_commands(command_set_t *set)
{
    char *text = take(1, NET_MQTT_COMMANDS_TEXT_BYTES);
    if (text == NULL) { return ESP_ERR_NO_MEM; }
    size_t len = 0;
    esp_err_t err = sys_storage_read_file(STORAGE_PATH_COMMANDS, text, NET_MQTT_COMMANDS_TEXT_BYTES, &len);
    if (err == ESP_OK) { err = net_mqtt_parse_command_set(text, len, set); }
    heap_caps_free(text);
    return err;
}

#if CONFIG_APP_JOURNAL_ENABLE
static void add_clip(uint32_t *ids, size_t *count, uint32_t clip)
{
    for (size_t i = 0; i < *count; i++) {
        if (ids[i] == clip) { return; }
    }
    if (clip != 0 && *count < CLIPS_MAX) { ids[(*count)++] = clip; }
}

// Both sets': putting the other one back on a board should not have it fetch every line again.
static void want_clips(void)
{
    app_clips_t *want = heap_caps_malloc(sizeof(*want) + CLIPS_MAX * sizeof(want->ids[0]), MALLOC_CAP_SPIRAM);
    if (want == NULL) {
        ESP_LOGW(TAG, "no PSRAM for the list of clips");
        return;
    }
    size_t count = 0;
    for (size_t i = 0; i < s_work_clips_count; i++) {
        add_clip(want->ids, &count, s_work_clips[i]);
    }
    for (size_t i = 0; i < s_replies_count; i++) {
        add_clip(want->ids, &count, s_replies[i].clip);
    }
    want->count = (uint16_t)count;
    app_clips_t *waiting = NULL;
    const QueueHandle_t wants = app_wiring()->wants;
    if (xQueueReceive(wants, &waiting, 0) == pdTRUE) { heap_caps_free(waiting); }
    if (xQueueSend(wants, &want, 0) != pdTRUE) { heap_caps_free(want); }
}

static void keep_works(const activity_set_t *set)
{
    const activity_set_lines_t *l = &set->lines;
    const uint32_t shared[] = {
        clip_of(l->has_good, l->good),
        clip_of(l->has_dark, l->dark),
        clip_of(l->has_bright, l->bright),
        clip_of(l->has_blurry, l->blurry),
        clip_of(l->has_small, l->small),
        clip_of(l->has_cut, l->cut),
        clip_of(l->has_skip, l->skip),
        clip_of(l->has_stopped, l->stopped),
        clip_of(l->has_unfinished, l->unfinished),
    };
    s_work_clips_count = 0;
    for (size_t i = 0; set->activities_count > 0 && i < sizeof(shared) / sizeof(shared[0]); i++) {
        add_clip(s_work_clips, &s_work_clips_count, shared[i]);
    }
    s_works_count = set->activities_count;
    for (size_t i = 0; i < s_works_count; i++) {
        const activity_set_activities_item_t *work = &set->activities[i];
        strlcpy(s_works[i].id, work->id, sizeof(s_works[i].id));
        strlcpy(s_works[i].text, work->text, sizeof(s_works[i].text));
        add_clip(s_work_clips, &s_work_clips_count, clip_of(work->has_open_clip, work->open_clip));
        add_clip(s_work_clips, &s_work_clips_count, clip_of(work->has_done_clip, work->done_clip));
        for (size_t a = 0; a < work->actions_count; a++) {
            const activity_set_activities_item_actions_item_t *action = &work->actions[a];
            add_clip(s_work_clips, &s_work_clips_count, clip_of(action->has_ask_clip, action->ask_clip));
            add_clip(s_work_clips, &s_work_clips_count,
                     clip_of(action->has_missing_clip, action->missing_clip));
        }
    }
    atomic_store(&s_works_version, set->version);
}

// The entry's words first when asked for, then the works' names.
static uint16_t name_works(const char **texts, const char **ids, bool words, bool works)
{
    uint16_t n = 0;
    for (size_t i = 0; words && i < GEN_JOURNAL_PHRASE_COUNT; i++, n++) {
        texts[n] = kWords[i];
        ids[n] = kWordIds[i];
    }
    for (size_t i = 0; works && i < s_works_count; i++, n++) {
        texts[n] = s_works[i].text;
        ids[n] = s_works[i].id;
    }
    return n;
}

static esp_err_t listen_to_works(uint16_t *unreadable)
{
    const char *texts[WORKS_MAX], *ids[WORKS_MAX];
    const svc_listen_commands_t commands = {.texts = texts,
                                            .ids = ids,
                                            .n_commands = name_works(texts, ids, false, true),
                                            .version = atomic_load(&s_works_version)};
    return svc_listen_set_commands(&commands, unreadable);
}

static esp_err_t go_back(void)
{
    uint16_t unreadable = 0;
    if (s_works_count > 0) { return listen_to_works(&unreadable); }
    command_set_t *set = take(1, sizeof(*set));
    if (set == NULL) { return ESP_ERR_NO_MEM; }
    esp_err_t err = read_commands(set);
    if (err == ESP_OK) { err = listen_to_commands(set, &unreadable); }
    if (err == ESP_OK) { keep_replies(set); }
    heap_caps_free(set);
    return err;
}

void app_sets_focus(svc_journal_focus_t focus)
{
    atomic_store(&s_focus_asked, (int)focus);
}

bool app_sets_stale(void)
{
    return svc_listen_focused() && atomic_load(&s_focus_asked) == (int)SVC_JOURNAL_FOCUS_OFF;
}

static void follow_focus(void)
{
    const int asked = atomic_load(&s_focus_asked);
    if (asked == s_focus) { return; }
    const int64_t began_us = esp_timer_get_time();
    esp_err_t err = ESP_OK;
    if (asked == (int)SVC_JOURNAL_FOCUS_OFF) {
        err = go_back();
    } else {
        const char *texts[GEN_JOURNAL_PHRASE_COUNT + WORKS_MAX], *ids[GEN_JOURNAL_PHRASE_COUNT + WORKS_MAX];
        uint16_t unreadable = 0;
        const bool works = asked == (int)SVC_JOURNAL_FOCUS_WIDE;
        const svc_listen_commands_t words = {.texts = texts,
                                             .ids = ids,
                                             .n_commands = name_works(texts, ids, true, works),
                                             .version = atomic_load(&s_works_version)};
        err =
            svc_listen_focus(&words, GEN_JOURNAL_WORD_SHOOT, GEN_JOURNAL_SHOOT_REJECT_PERMILLE, &unreadable);
    }
    // Asked for once: a board that cannot swap still has its button.
    s_focus = asked;
    ESP_LOGI(TAG, "listening %s: %s in %" PRIu32 " ms",
             asked == (int)SVC_JOURNAL_FOCUS_OFF    ? "after a wake"
             : asked == (int)SVC_JOURNAL_FOCUS_WIDE ? "for an entry's words and the works"
                                                    : "for an entry's words",
             esp_err_to_name(err), (uint32_t)((esp_timer_get_time() - began_us) / US_PER_MS));
}

static esp_err_t hand_to_journal(const activity_set_t *set)
{
    activity_set_t *own = heap_caps_malloc(sizeof(*own), MALLOC_CAP_SPIRAM);
    if (own == NULL) { return ESP_ERR_NO_MEM; }
    *own = *set;
    const esp_err_t err = svc_journal_take(own);
    if (err != ESP_OK) { heap_caps_free(own); }
    return err;
}

static void take_works(uint32_t seq)
{
    net_mqtt_activities_t *in = NULL;
    if (xQueueReceive(app_wiring()->activities, &in, 0) != pdTRUE) { return; }
    const bool held = in->parsed == ESP_OK && in->set.version == atomic_load(&s_works_version);
    if (in->parsed != ESP_OK || held) {
        if (!held) {
            raise_error(seq,
                        in->parsed == APP_ERR_ACTIVITIES_INVALID ? APP_CODE_ACTIVITIES_INVALID
                                                                 : APP_CODE_ACTIVITIES_REFUSED,
                        NULL);
        }
        heap_caps_free(in);
        return;
    }
    const size_t had = s_works_count;
    // First of all: a phrase lang_vi cannot read refuses the whole set, the old one intact (KEHOACH 3.22).
    const char *texts[WORKS_MAX], *ids[WORKS_MAX];
    for (size_t i = 0; i < in->set.activities_count; i++) {
        texts[i] = in->set.activities[i].text;
        ids[i] = in->set.activities[i].id;
    }
    const svc_listen_commands_t names = {
        .texts = texts, .ids = ids, .n_commands = in->set.activities_count, .version = in->set.version};
    uint16_t unreadable = 0;
    const esp_err_t err = names.n_commands > 0 ? svc_listen_set_commands(&names, &unreadable) : ESP_OK;
    if (err != ESP_OK) {
        const bool invalid = err == APP_ERR_COMMANDS_INVALID;
        raise_error(seq, invalid ? APP_CODE_ACTIVITIES_INVALID : APP_CODE_ACTIVITIES_REFUSED,
                    invalid ? ids[unreadable] : NULL);
        heap_caps_free(in);
        return;
    }
    keep_works(&in->set);
    if (in->set.activities_count == 0 && had > 0) {
        const esp_err_t back = go_back();
        ESP_LOGI(TAG, "no works left: back to the commands, %s", esp_err_to_name(back));
    }
    if (hand_to_journal(&in->set) != ESP_OK) { ESP_LOGW(TAG, "svc_journal keeps the old works"); }
    const esp_err_t saved = sys_storage_write_file(STORAGE_PATH_ACTIVITIES, in->text, in->text_bytes);
    ESP_LOGI(TAG, "works v%" PRIu32 " in use: %u, %s %s", in->set.version, (unsigned)s_works_count,
             STORAGE_PATH_ACTIVITIES, esp_err_to_name(saved));
    if (saved != ESP_OK) { raise_error(seq, APP_CODE_ACTIVITIES_NOT_SAVED, NULL); }
    heap_caps_free(in);
    want_clips();
    atomic_store(&s_changed, true);
}

static void load_works(void)
{
    char *text = take(1, NET_MQTT_ACTIVITIES_TEXT_BYTES);
    s_loaded = take(1, sizeof(*s_loaded));
    size_t len = 0;
    esp_err_t err =
        text != NULL && s_loaded != NULL && s_works != NULL && s_work_clips != NULL
            ? sys_storage_read_file(STORAGE_PATH_ACTIVITIES, text, NET_MQTT_ACTIVITIES_TEXT_BYTES, &len)
            : ESP_ERR_NO_MEM;
    if (err == ESP_OK) { err = net_mqtt_parse_activities(text, len, s_loaded); }
    heap_caps_free(text);
    if (err == ESP_OK) {
        keep_works(s_loaded);
        return;
    }
    heap_caps_free(s_loaded);
    s_loaded = NULL;
    if (err != ESP_ERR_NOT_FOUND) { ESP_LOGW(TAG, "%s: %s", STORAGE_PATH_ACTIVITIES, esp_err_to_name(err)); }
}

void app_sets_share(void)
{
    if (s_loaded != NULL && svc_journal_take(s_loaded) != ESP_OK) { heap_caps_free(s_loaded); }
    s_loaded = NULL;
    want_clips();
}
#else
bool app_sets_stale(void)
{
    return false;
}

void app_sets_share(void)
{}
#endif

// Only while no window is open or waits: each utterance is decided by the set it met (KEHOACH 5.3).
static void take_commands(uint32_t seq)
{
    const net_mqtt_commands_t *in = NULL;
    if (xQueueReceive(app_wiring()->cmdset, &in, 0) != pdTRUE) { return; }
    if (in->parsed != ESP_OK) {
        raise_error(seq,
                    in->parsed == APP_ERR_COMMANDS_INVALID ? APP_CODE_COMMANDS_INVALID
                                                           : APP_CODE_COMMANDS_REFUSED,
                    NULL);
        return;
    }
    if (in->set.version == atomic_load(&s_commands_version)) {
        ESP_LOGI(TAG, "commands v%" PRIu32 " already held", in->set.version);
        return;
    }
    uint16_t unreadable = 0;
    int64_t began_us = esp_timer_get_time();
    const esp_err_t err = listen_to_commands(&in->set, &unreadable);
    if (err != ESP_OK) {
        const bool invalid = err == APP_ERR_COMMANDS_INVALID;
        raise_error(seq, invalid ? APP_CODE_COMMANDS_INVALID : APP_CODE_COMMANDS_REFUSED,
                    invalid ? in->set.commands[unreadable].id : NULL);
        return;
    }
    keep_replies(&in->set);
    const uint32_t read_ms = (uint32_t)((esp_timer_get_time() - began_us) / US_PER_MS);
    began_us = esp_timer_get_time();
    const esp_err_t saved = sys_storage_write_file(STORAGE_PATH_COMMANDS, in->text, in->text_bytes);
    const uint32_t write_ms = (uint32_t)((esp_timer_get_time() - began_us) / US_PER_MS);
    ESP_LOGI(TAG, "commands v%" PRIu32 " held: lang_vi %" PRIu32 " ms, %s %s in %" PRIu32 " ms",
             in->set.version, read_ms, STORAGE_PATH_COMMANDS, esp_err_to_name(saved), write_ms);
    if (saved != ESP_OK) { raise_error(seq, APP_CODE_COMMANDS_NOT_SAVED, NULL); }
#if CONFIG_APP_JOURNAL_ENABLE
    // Read through once and kept for later: the works still decide what the board listens for (KEHOACH 3.22).
    if (s_works_count > 0) { (void)go_back(); }
    want_clips();
#endif
    atomic_store(&s_changed, true);
}

void app_sets_step(uint32_t seq)
{
    if (svc_listen_busy()) { return; }
#if CONFIG_APP_JOURNAL_ENABLE
    follow_focus();
    if (s_focus != (int)SVC_JOURNAL_FOCUS_OFF) { return; }
    take_works(seq);
#endif
    take_commands(seq);
}

static esp_err_t start_on_commands(svc_listen_config_t *cfg, const command_set_t *set)
{
    const char **names = take(2 * AI_ENGINE_COMMANDS_MAX, sizeof(*names));
    if (names == NULL) { return ESP_ERR_NO_MEM; }
    cfg->commands = name_commands(set, names, names + AI_ENGINE_COMMANDS_MAX);
    const esp_err_t err = svc_listen_init(cfg);
    heap_caps_free(names);
    return err;
}

esp_err_t app_sets_load(svc_listen_config_t *cfg)
{
    s_replies = take(AI_ENGINE_COMMANDS_MAX, sizeof(*s_replies));
    command_set_t *set = take(1, sizeof(*set));
    esp_err_t err = set != NULL ? read_commands(set) : ESP_ERR_NO_MEM;
    if (err == ESP_OK) { keep_replies(set); }
#if CONFIG_APP_JOURNAL_ENABLE
    s_works = take(WORKS_MAX, sizeof(*s_works));
    s_work_clips = take(CLIPS_MAX, sizeof(*s_work_clips));
    load_works();
    if (s_works_count > 0) {
        const char *texts[WORKS_MAX], *ids[WORKS_MAX];
        cfg->commands = (svc_listen_commands_t){.texts = texts,
                                                .ids = ids,
                                                .n_commands = name_works(texts, ids, false, true),
                                                .version = atomic_load(&s_works_version)};
        const esp_err_t started = svc_listen_init(cfg);
        if (started == ESP_OK) {
            heap_caps_free(set);
            return ESP_OK;
        }
        // A firmware whose lang_vi reads less than the one that took them: the commands still work.
        ESP_LOGE(TAG, "the works do not load, %s: back to the commands", esp_err_to_name(started));
        s_works_count = 0;
    }
#endif
    if (err == ESP_OK) { err = start_on_commands(cfg, set); }
    heap_caps_free(set);
    return err;
}

void app_sets_fill(heartbeat_t *hb)
{
    hb->commands_version = atomic_load(&s_commands_version);
    hb->has_commands_version = hb->commands_version > 0;
#if CONFIG_APP_JOURNAL_ENABLE
    hb->activities_version = atomic_load(&s_works_version);
    hb->has_activities_version = hb->activities_version > 0;
    svc_voice_count(&hb->clips.held, &hb->clips.wanted);
    hb->has_clips = true;
#endif
}

bool app_sets_changed(void)
{
    return atomic_exchange(&s_changed, false);
}
