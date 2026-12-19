#include "svc_journal.h"

#include <inttypes.h>
#include <stdlib.h>
#include <string.h>

#include "ai_engine.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/semphr.h"
#include "gen_journal.h"
#include "svc_journal/flow.h"
#include "svc_voice.h"

#define HEX 16
#define MS_PER_S 1000u
#define US_PER_MS 1000
#define LOCK_TIMEOUT_MS 100

typedef activity_set_activities_item_t work_t;
typedef activity_set_activities_item_actions_item_t action_t;

_Static_assert(sizeof(((work_t *)0)->actions) / sizeof(action_t) == SVC_JOURNAL_ACTIONS_MAX,
               "flow.h holds what activity_set.schema.json allows");
_Static_assert(sizeof(((action_t *)0)->names) == APP_ENTRY_CLASSES_MAX, "q_vision carries every object");
_Static_assert(sizeof(((work_t *)0)->id) == APP_EVT_ID_MAX_BYTES, "a work's id is a command's");
_Static_assert((int)SVC_JOURNAL_END_DONE == (int)APP_ENTRY_DONE &&
                   (int)SVC_JOURNAL_END_STOPPED == (int)APP_ENTRY_STOPPED &&
                   (int)SVC_JOURNAL_END_TIMEOUT == (int)APP_ENTRY_TIMEOUT,
               "flow.h ends an entry in app_entry_end_t's order");

typedef struct {
    svc_journal_flow_t flow;
    work_t work; // as it stood when the entry began
    activity_set_lines_t lines;
    uint8_t classes[SVC_JOURNAL_ACTIONS_MAX][APP_ENTRY_CLASSES_MAX]; // detect's
    uint8_t n_classes[SVC_JOURNAL_ACTIONS_MAX];
    uint32_t version;
    uint32_t started_ms;
    bool shoot_due; // waits for q_vision to have room
    bool note_due;
    bool close_due;
    bool warm_due;
    bool cool_due;
    bool warmed;             // WARM asked for, and no shot since
    app_vision_req_t close;  // outlives its entry
    app_speak_req_t request; // off dieu_task's stack
} journal_t;

static const char *TAG = "svc_journal";

static svc_journal_config_t s_cfg;
static activity_set_t *s_set; // PSRAM, read and swapped under m_rules
static SemaphoreHandle_t m_rules;
static StaticSemaphore_t s_rules_mutex;
static journal_t *s; // PSRAM, dieu_task's alone
static svc_journal_focus_t s_focus;

static uint32_t now_ms(void)
{
    return (uint32_t)(esp_timer_get_time() / US_PER_MS);
}

esp_err_t svc_journal_init(const svc_journal_config_t *cfg)
{
    if (cfg == NULL || cfg->vision == NULL || cfg->results == NULL || cfg->focus == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    s = heap_caps_calloc(1, sizeof(*s), MALLOC_CAP_SPIRAM);
    if (s == NULL) { return ESP_ERR_NO_MEM; }
    s_cfg = *cfg;
    m_rules = xSemaphoreCreateMutexStatic(&s_rules_mutex);
    return ESP_OK;
}

static int class_of(const char *name)
{
    for (uint16_t cls = 0;; cls++) {
        const char *known = ai_engine_detect_name(cls);
        if (known == NULL) { return -1; }
        if (strcmp(known, name) == 0) { return cls; }
    }
}

// Worth a line in the log: such a picture is judged as if it asked for nothing (KEHOACH 3.22).
static void name_the_unknown(const activity_set_t *set)
{
    for (uint8_t i = 0; i < set->names_count; i++) {
        if (class_of(set->names[i]) < 0) { ESP_LOGW(TAG, "the model knows no \"%s\"", set->names[i]); }
    }
}

esp_err_t svc_journal_take(activity_set_t *set)
{
    if (m_rules == NULL) { return ESP_ERR_INVALID_STATE; }
    if (xSemaphoreTake(m_rules, pdMS_TO_TICKS(LOCK_TIMEOUT_MS)) != pdTRUE) { return ESP_ERR_TIMEOUT; }
    activity_set_t *old = s_set;
    s_set = set;
    xSemaphoreGive(m_rules);
    heap_caps_free(old);
    ESP_LOGI(TAG, "works v%" PRIu32 ": %u", set->version, (unsigned)set->activities_count);
    name_the_unknown(set);
    return ESP_OK;
}

static void speak(bool has_clip, const char *clip, app_tone_t tone)
{
    if (s_cfg.speak == NULL) { return; }
    memset(&s->request, 0, sizeof(s->request));
    s->request.tone = tone;
    if (has_clip) { svc_voice_path((uint32_t)strtoul(clip, NULL, HEX), s->request.clip); }
    if (s->request.clip[0] == '\0' && tone == APP_TONE_NONE) { return; }
    if (xQueueSend(s_cfg.speak, &s->request, 0) != pdTRUE) { ESP_LOGW(TAG, "q_speak full, a line lost"); }
}

// Each line's tone stands in for a clip that is not on the card (KEHOACH 3.22).
static void say(svc_journal_line_t line, bool alone)
{
    const work_t *work = &s->work;
    const activity_set_lines_t *shared = &s->lines;
    const uint8_t step = s->flow.step < work->actions_count ? s->flow.step : work->actions_count - 1;
    const action_t *action = &work->actions[step];
    switch (line) {
    case SVC_JOURNAL_LINE_OPEN: speak(work->has_open_clip, work->open_clip, APP_TONE_COMMAND); break;
    case SVC_JOURNAL_LINE_ASK:
        speak(action->has_ask_clip, action->ask_clip,
              alone || s->flow.plan.steps[step].note ? APP_TONE_WAKE : APP_TONE_NONE);
        break;
    case SVC_JOURNAL_LINE_MISSING:
        speak(action->has_missing_clip, action->missing_clip, APP_TONE_RETAKE);
        break;
    case SVC_JOURNAL_LINE_GOOD: speak(shared->has_good, shared->good, APP_TONE_DONE); break;
    case SVC_JOURNAL_LINE_DARK: speak(shared->has_dark, shared->dark, APP_TONE_RETAKE); break;
    case SVC_JOURNAL_LINE_BRIGHT: speak(shared->has_bright, shared->bright, APP_TONE_RETAKE); break;
    case SVC_JOURNAL_LINE_BLURRY: speak(shared->has_blurry, shared->blurry, APP_TONE_RETAKE); break;
    case SVC_JOURNAL_LINE_SMALL: speak(shared->has_small, shared->small, APP_TONE_RETAKE); break;
    case SVC_JOURNAL_LINE_CUT: speak(shared->has_cut, shared->cut, APP_TONE_RETAKE); break;
    case SVC_JOURNAL_LINE_SKIP: speak(shared->has_skip, shared->skip, APP_TONE_NONE); break;
    case SVC_JOURNAL_LINE_DONE: speak(work->has_done_clip, work->done_clip, APP_TONE_DONE); break;
    case SVC_JOURNAL_LINE_STOPPED: speak(shared->has_stopped, shared->stopped, APP_TONE_DONE); break;
    case SVC_JOURNAL_LINE_UNFINISHED: speak(shared->has_unfinished, shared->unfinished, APP_TONE_FAIL); break;
    case SVC_JOURNAL_LINE_SHOOTING: speak(shared->has_shooting, shared->shooting, APP_TONE_WAKE); break;
    case SVC_JOURNAL_LINE_SKIPPED: speak(shared->has_skipped, shared->skipped, APP_TONE_COMMAND); break;
    case SVC_JOURNAL_LINE_SKIP_LATER: speak(shared->has_skip_later, shared->skip_later, APP_TONE_FAIL); break;
    case SVC_JOURNAL_LINE_SKIP_NEVER: speak(shared->has_skip_never, shared->skip_never, APP_TONE_FAIL); break;
    case SVC_JOURNAL_LINE_UPDATING: speak(shared->has_updating, shared->updating, APP_TONE_FAIL); break;
    }
}

static app_vision_req_t ask_for(app_vision_mode_t mode)
{
    const uint8_t step = s->flow.step;
    app_vision_req_t request = {.mode = mode,
                                .entry = {.version = s->version,
                                          .started_ms = s->started_ms,
                                          .step = step,
                                          .attempt = s->flow.attempt,
                                          .last = svc_journal_flow_last(&s->flow)}};
    strlcpy(request.entry.activity_id, s->work.id, sizeof(request.entry.activity_id));
    if (mode == APP_VISION_STEP) {
        request.entry.checks = s->work.actions[step].checks;
        request.entry.n_classes = s->n_classes[step];
        memcpy(request.entry.classes, s->classes[step], sizeof(request.entry.classes));
    }
    return request;
}

static void look_for(svc_journal_focus_t focus)
{
    if (focus == s_focus) { return; }
    s_focus = focus;
    s_cfg.focus(focus);
}

static void apply(const svc_journal_out_t *out)
{
    for (uint8_t i = 0; i < out->n_say; i++) {
        say(out->say[i], out->n_say == 1);
    }
    if (out->shoot) { s->shoot_due = true; }
    s->note_due = s->note_due || out->note;
    if (out->end != SVC_JOURNAL_END_NONE) {
        s->shoot_due = s->note_due = false;
        if (out->record_end) {
            s->close = ask_for(APP_VISION_CLOSE);
            s->close.entry.step = s->work.actions_count;
            s->close.entry.attempt = 0;
            s->close.entry.end = (app_entry_end_t)out->end;
            s->close_due = true;
        }
        ESP_LOGI(TAG, "%s ended %d at step %u%s", s->work.id, (int)out->end, (unsigned)s->flow.step,
                 s->flow.captured ? "" : ", nothing taken");
    }
    look_for(s->flow.state == SVC_JOURNAL_IDLE     ? SVC_JOURNAL_FOCUS_OFF
             : s->flow.state != SVC_JOURNAL_ASKING ? SVC_JOURNAL_FOCUS_REST
             : s->flow.captured                    ? SVC_JOURNAL_FOCUS_WORDS
                                                   : SVC_JOURNAL_FOCUS_WIDE);
    // The shot rests the sensor itself; leaving the wait any other way has to (KEHOACH 3.22).
    const bool asking = s->flow.state == SVC_JOURNAL_ASKING;
    if (out->shoot) {
        s->warmed = s->warm_due = s->cool_due = false;
    } else if (asking != s->warmed) {
        s->warmed = asking;
        s->warm_due = asking;
        s->cool_due = !asking;
    }
}

static bool hand(const app_vision_req_t *request)
{
    return xQueueSend(s_cfg.vision, request, 0) == pdTRUE;
}

// The camera may still be at the last capture: what waits goes as soon as q_vision has room (KEHOACH 3.22).
static void pump(void)
{
    if (s->close_due && hand(&s->close)) { s->close_due = false; }
    if (s->close_due) { return; }
    if (s->shoot_due) {
        const app_vision_req_t request = ask_for(APP_VISION_STEP);
        s->shoot_due = !hand(&request);
    } else if (s->note_due) {
        const app_vision_req_t request = ask_for(APP_VISION_SAY);
        s->note_due = !hand(&request);
    } else if (s->cool_due || s->warm_due) {
        const app_vision_req_t request = {.mode = s->cool_due ? APP_VISION_COOL : APP_VISION_WARM};
        if (hand(&request)) { s->cool_due = s->warm_due = false; }
    }
}

static void resolve(const activity_set_t *set)
{
    for (uint8_t a = 0; a < s->work.actions_count; a++) {
        const action_t *action = &s->work.actions[a];
        s->n_classes[a] = 0;
        for (uint8_t k = 0; k < action->names_count; k++) {
            const int cls = action->names[k] < set->names_count ? class_of(set->names[action->names[k]]) : -1;
            if (cls >= 0 && cls <= UINT8_MAX) { s->classes[a][s->n_classes[a]++] = (uint8_t)cls; }
        }
    }
}

static bool hold_work(const char *activity_id)
{
    if (xSemaphoreTake(m_rules, pdMS_TO_TICKS(LOCK_TIMEOUT_MS)) != pdTRUE) { return false; }
    const work_t *found = NULL;
    for (uint8_t i = 0; s_set != NULL && i < s_set->activities_count && found == NULL; i++) {
        if (strcmp(s_set->activities[i].id, activity_id) == 0) { found = &s_set->activities[i]; }
    }
    if (found != NULL) {
        s->work = *found;
        s->lines = s_set->lines;
        s->version = s_set->version;
        resolve(s_set);
    }
    xSemaphoreGive(m_rules);
    return found != NULL;
}

static bool needs_objects(const work_t *work)
{
    for (uint8_t a = 0; a < work->actions_count; a++) {
        if (work->actions[a].names_count > 0) { return true; }
    }
    return false;
}

esp_err_t svc_journal_begin(const char *activity_id)
{
    if (s == NULL || activity_id == NULL) { return ESP_ERR_NOT_FOUND; }
    const bool taken = s->flow.captured || s->flow.state == SVC_JOURNAL_SHOOTING;
    if (svc_journal_running() && (taken || s->flow.state == SVC_JOURNAL_NOTING)) {
        return ESP_ERR_INVALID_STATE;
    }
    if (!hold_work(activity_id)) { return ESP_ERR_NOT_FOUND; }
    if (ai_engine_detect_name(0) == NULL && needs_objects(&s->work)) {
        say(SVC_JOURNAL_LINE_UPDATING, true);
        return ESP_ERR_NOT_SUPPORTED;
    }
    svc_journal_plan_t plan = {.n_steps = s->work.actions_count};
    for (uint8_t a = 0; a < s->work.actions_count; a++) {
        const action_t *action = &s->work.actions[a];
        plan.steps[a] = (svc_journal_step_t){
            .note = action->kind == ACTIVITY_SET_ACTIVITIES_ITEM_ACTIONS_ITEM_KIND_NOTE,
            .skip_after = action->has_skip_after ? action->skip_after : (uint8_t)SVC_JOURNAL_SKIP_NEVER,
        };
    }
    s->shoot_due = s->note_due = false;
    s->started_ms = now_ms();
    ESP_LOGI(TAG, "%s begins, %u steps", s->work.id, (unsigned)plan.n_steps);
    svc_journal_out_t out;
    svc_journal_flow_begin(&s->flow, &plan, s->started_ms, &out);
    apply(&out);
    return ESP_OK;
}

bool svc_journal_running(void)
{
    return s != NULL && s->flow.state != SVC_JOURNAL_IDLE;
}

void svc_journal_shoot(void)
{
    if (!svc_journal_running()) { return; }
    svc_journal_out_t out;
    svc_journal_flow_shoot(&s->flow, now_ms(), &out);
    apply(&out);
}

void svc_journal_stop(void)
{
    if (!svc_journal_running()) { return; }
    svc_journal_out_t out;
    svc_journal_flow_stop(&s->flow, now_ms(), &out);
    apply(&out);
}

static void skip(void)
{
    if (!svc_journal_running()) { return; }
    svc_journal_out_t out;
    svc_journal_flow_skip(&s->flow, now_ms(), &out);
    apply(&out);
}

bool svc_journal_hear(const char *command_id)
{
    if (s == NULL) { return false; }
    if (strcmp(command_id, GEN_JOURNAL_WORD_SHOOT) == 0) {
        svc_journal_shoot();
    } else if (strcmp(command_id, GEN_JOURNAL_WORD_SKIP) == 0) {
        skip();
    } else if (strcmp(command_id, GEN_JOURNAL_WORD_STOP) == 0) {
        svc_journal_stop();
    } else {
        // A work's name that comes too late to switch to is still the journal's: nothing else answers it.
        return svc_journal_begin(command_id) != ESP_ERR_NOT_FOUND;
    }
    return true;
}

static void take_result(const app_journal_evt_t *told, svc_journal_out_t *out)
{
    const uint32_t now = now_ms();
    if (told->kind == APP_JOURNAL_JUDGED) {
        svc_journal_flow_judged(&s->flow, told->reasons, now, out);
        return;
    }
    if (told->kind == APP_JOURNAL_FAILED) { speak(false, "", APP_TONE_FAIL); }
    if (s->flow.state == SVC_JOURNAL_NOTING) {
        svc_journal_flow_noted(&s->flow, told->kept, now, out);
    } else {
        svc_journal_flow_failed(&s->flow, now, out);
    }
}

void svc_journal_step(void)
{
    if (s == NULL) { return; }
    app_journal_evt_t told;
    svc_journal_out_t out;
    while (xQueueReceive(s_cfg.results, &told, 0) == pdTRUE) {
        // An entry given up on may still get its last answer.
        if (!svc_journal_running() || told.started_ms != s->started_ms) { continue; }
        take_result(&told, &out);
        apply(&out);
    }
    if (svc_journal_running()) {
        svc_journal_flow_tick(&s->flow, GEN_JOURNAL_REMIND_S * MS_PER_S, GEN_JOURNAL_CLOSE_S * MS_PER_S,
                              GEN_JOURNAL_ENTRY_MAX_S * MS_PER_S, now_ms(), &out);
        apply(&out);
    }
    pump();
}
