#include "svc_journal/flow.h"

#include <string.h>

// quality.schema.json's reasons in its order: the first one set is the one said.
static const svc_journal_line_t kReasonLines[] = {
    SVC_JOURNAL_LINE_DARK,    SVC_JOURNAL_LINE_BRIGHT, SVC_JOURNAL_LINE_BLURRY,
    SVC_JOURNAL_LINE_MISSING, SVC_JOURNAL_LINE_SMALL,  SVC_JOURNAL_LINE_CUT,
};
#define REASON_COUNT (sizeof(kReasonLines) / sizeof(kReasonLines[0]))

static void say(svc_journal_out_t *out, svc_journal_line_t line)
{
    if (out->n_say < SVC_JOURNAL_SAY_MAX) { out->say[out->n_say++] = line; }
}

static void enter(svc_journal_flow_t *f, svc_journal_state_t state, uint32_t now_ms)
{
    f->state = state;
    f->since_ms = now_ms;
    f->reminded = 0;
}

static void ask(svc_journal_flow_t *f, uint32_t now_ms, svc_journal_out_t *out)
{
    const bool note = f->plan.steps[f->step].note;
    say(out, SVC_JOURNAL_LINE_ASK);
    out->note = note;
    enter(f, note ? SVC_JOURNAL_NOTING : SVC_JOURNAL_ASKING, now_ms);
}

static void end_entry(svc_journal_flow_t *f, svc_journal_end_t end, bool carried, uint32_t now_ms,
                      svc_journal_out_t *out)
{
    say(out, end == SVC_JOURNAL_END_DONE      ? SVC_JOURNAL_LINE_DONE
             : end == SVC_JOURNAL_END_STOPPED ? SVC_JOURNAL_LINE_STOPPED
                                              : SVC_JOURNAL_LINE_UNFINISHED);
    out->end = end;
    out->record_end = f->captured && !carried;
    enter(f, SVC_JOURNAL_IDLE, now_ms);
}

static void next_step(svc_journal_flow_t *f, bool carried, uint32_t now_ms, svc_journal_out_t *out)
{
    if (svc_journal_flow_last(f)) {
        f->step = f->plan.n_steps;
        end_entry(f, SVC_JOURNAL_END_DONE, carried, now_ms, out);
        return;
    }
    f->step++;
    f->attempt = 0;
    f->shorts = 0;
    f->told_skip = false;
    ask(f, now_ms, out);
}

static bool may_skip(const svc_journal_flow_t *f)
{
    const uint8_t after = f->plan.steps[f->step].skip_after;
    return after != SVC_JOURNAL_SKIP_NEVER && f->shorts >= after;
}

bool svc_journal_flow_last(const svc_journal_flow_t *f)
{
    return f->step + 1 >= f->plan.n_steps;
}

void svc_journal_flow_begin(svc_journal_flow_t *f, const svc_journal_plan_t *plan, uint32_t now_ms,
                            svc_journal_out_t *out)
{
    memset(out, 0, sizeof(*out));
    memset(f, 0, sizeof(*f));
    if (plan->n_steps == 0 || plan->n_steps > SVC_JOURNAL_ACTIONS_MAX) { return; }
    f->plan = *plan;
    f->began_ms = now_ms;
    say(out, SVC_JOURNAL_LINE_OPEN);
    ask(f, now_ms, out);
}

void svc_journal_flow_shoot(svc_journal_flow_t *f, uint32_t now_ms, svc_journal_out_t *out)
{
    memset(out, 0, sizeof(*out));
    if (f->state != SVC_JOURNAL_ASKING) { return; }
    f->attempt += f->attempt < UINT8_MAX ? 1 : 0;
    say(out, SVC_JOURNAL_LINE_SHOOTING);
    out->shoot = true;
    enter(f, SVC_JOURNAL_SHOOTING, now_ms);
}

void svc_journal_flow_skip(svc_journal_flow_t *f, uint32_t now_ms, svc_journal_out_t *out)
{
    memset(out, 0, sizeof(*out));
    if (f->state != SVC_JOURNAL_ASKING) { return; }
    if (may_skip(f)) {
        say(out, SVC_JOURNAL_LINE_SKIPPED);
        next_step(f, false, now_ms, out);
        return;
    }
    const bool never = f->plan.steps[f->step].skip_after == SVC_JOURNAL_SKIP_NEVER;
    say(out, never ? SVC_JOURNAL_LINE_SKIP_NEVER : SVC_JOURNAL_LINE_SKIP_LATER);
    enter(f, SVC_JOURNAL_ASKING, now_ms);
}

void svc_journal_flow_stop(svc_journal_flow_t *f, uint32_t now_ms, svc_journal_out_t *out)
{
    memset(out, 0, sizeof(*out));
    if (f->state == SVC_JOURNAL_SHOOTING) { f->stopping = true; }
    if (f->state == SVC_JOURNAL_ASKING) { end_entry(f, SVC_JOURNAL_END_STOPPED, false, now_ms, out); }
}

void svc_journal_flow_judged(svc_journal_flow_t *f, uint32_t reasons, uint32_t now_ms, svc_journal_out_t *out)
{
    memset(out, 0, sizeof(*out));
    if (f->state != SVC_JOURNAL_SHOOTING) { return; }
    f->captured = true;
    if (reasons == 0) { say(out, SVC_JOURNAL_LINE_GOOD); }
    // The last picture left with the entry's end, so a stop or the limit meanwhile changes nothing.
    if ((f->stopping || f->expired) && !(reasons == 0 && svc_journal_flow_last(f))) {
        end_entry(f, f->stopping ? SVC_JOURNAL_END_STOPPED : SVC_JOURNAL_END_TIMEOUT, false, now_ms, out);
        return;
    }
    if (reasons == 0) {
        next_step(f, true, now_ms, out);
        return;
    }
    size_t first = 0;
    while (first + 1 < REASON_COUNT && (reasons & (1u << first)) == 0) {
        first++;
    }
    say(out, kReasonLines[first]);
    f->shorts += f->shorts < UINT8_MAX ? 1 : 0;
    if (may_skip(f) && !f->told_skip) {
        say(out, SVC_JOURNAL_LINE_SKIP);
        f->told_skip = true;
    }
    enter(f, SVC_JOURNAL_ASKING, now_ms);
}

void svc_journal_flow_failed(svc_journal_flow_t *f, uint32_t now_ms, svc_journal_out_t *out)
{
    memset(out, 0, sizeof(*out));
    if (f->state != SVC_JOURNAL_SHOOTING) { return; }
    f->attempt -= f->attempt > 0 ? 1 : 0;
    if (f->stopping || f->expired) {
        end_entry(f, f->stopping ? SVC_JOURNAL_END_STOPPED : SVC_JOURNAL_END_TIMEOUT, false, now_ms, out);
        return;
    }
    enter(f, SVC_JOURNAL_ASKING, now_ms);
}

void svc_journal_flow_noted(svc_journal_flow_t *f, bool kept, uint32_t now_ms, svc_journal_out_t *out)
{
    memset(out, 0, sizeof(*out));
    if (f->state != SVC_JOURNAL_NOTING) { return; }
    f->captured = f->captured || kept;
    if (f->expired && !svc_journal_flow_last(f)) {
        end_entry(f, SVC_JOURNAL_END_TIMEOUT, false, now_ms, out);
        return;
    }
    next_step(f, kept, now_ms, out);
}

void svc_journal_flow_tick(svc_journal_flow_t *f, uint32_t remind_ms, uint32_t close_ms, uint32_t limit_ms,
                           uint32_t now_ms, svc_journal_out_t *out)
{
    memset(out, 0, sizeof(*out));
    if (f->state == SVC_JOURNAL_IDLE) { return; }
    const uint32_t waited_ms = now_ms - f->since_ms;
    const bool over = now_ms - f->began_ms >= limit_ms;
    if (waited_ms >= close_ms || (over && f->state == SVC_JOURNAL_ASKING)) {
        end_entry(f, SVC_JOURNAL_END_TIMEOUT, false, now_ms, out);
        return;
    }
    if (over) {
        f->expired = true;
        return;
    }
    if (f->state != SVC_JOURNAL_ASKING || waited_ms < (f->reminded + 1) * remind_ms) { return; }
    f->reminded++;
    say(out, SVC_JOURNAL_LINE_ASK);
}
