#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "svc_journal/flow.h"

#define REMIND_MS 30000
#define CLOSE_MS 90000
#define LIMIT_MS 180000
#define DARK (1u << 0)
#define BLURRY (1u << 2)
#define NOTHING (1u << 3)
#define CUT (1u << 5)

// One picture that may be left out after two tries, then a note: the shape of most kinds of work.
static const svc_journal_plan_t kPictureThenNote = {
    .n_steps = 2,
    .steps = {{.note = false, .skip_after = 2}, {.note = true, .skip_after = SVC_JOURNAL_SKIP_NEVER}}};

static svc_journal_flow_t s_flow;
static svc_journal_out_t s_out;

static bool said(size_t count, const svc_journal_line_t *lines)
{
    return s_out.n_say == count && memcmp(s_out.say, lines, count * sizeof(*lines)) == 0;
}
#define SAID(...)                                                                                            \
    said(sizeof((svc_journal_line_t[]){__VA_ARGS__}) / sizeof(svc_journal_line_t),                           \
         (svc_journal_line_t[]){__VA_ARGS__})

static void begin(const svc_journal_plan_t *plan)
{
    svc_journal_flow_begin(&s_flow, plan, 0, &s_out);
}

static void shoot(uint32_t reasons, uint32_t now_ms)
{
    svc_journal_flow_shoot(&s_flow, now_ms, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_SHOOTING) && s_out.shoot && s_flow.state == SVC_JOURNAL_SHOOTING);
    svc_journal_flow_judged(&s_flow, reasons, now_ms, &s_out);
}

static void test_a_good_picture_then_a_note_ends_the_entry(void)
{
    begin(&kPictureThenNote);
    assert(SAID(SVC_JOURNAL_LINE_OPEN, SVC_JOURNAL_LINE_ASK));
    assert(s_flow.state == SVC_JOURNAL_ASKING && !s_out.note);
    shoot(0, 1000);
    assert(SAID(SVC_JOURNAL_LINE_GOOD, SVC_JOURNAL_LINE_ASK));
    assert(s_out.note && s_flow.step == 1 && svc_journal_flow_last(&s_flow));
    svc_journal_flow_noted(&s_flow, true, 9000, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_DONE));
    assert(s_out.end == SVC_JOURNAL_END_DONE && !s_out.record_end && s_flow.state == SVC_JOURNAL_IDLE);
}

static void test_the_first_reason_is_the_one_said(void)
{
    begin(&kPictureThenNote);
    shoot(BLURRY | NOTHING | CUT, 1000);
    assert(SAID(SVC_JOURNAL_LINE_BLURRY));
    assert(s_flow.state == SVC_JOURNAL_ASKING && s_flow.step == 0 && s_flow.attempt == 1);
    shoot(CUT, 2000);
    assert(SAID(SVC_JOURNAL_LINE_CUT, SVC_JOURNAL_LINE_SKIP));
    assert(s_flow.attempt == 2);
}

static void test_a_skip_waits_for_its_tries_and_is_offered_once(void)
{
    begin(&kPictureThenNote);
    svc_journal_flow_skip(&s_flow, 500, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_SKIP_LATER) && s_flow.step == 0 && s_flow.state == SVC_JOURNAL_ASKING);
    shoot(DARK, 1000);
    assert(SAID(SVC_JOURNAL_LINE_DARK));
    shoot(DARK, 2000);
    assert(SAID(SVC_JOURNAL_LINE_DARK, SVC_JOURNAL_LINE_SKIP));
    shoot(DARK, 3000);
    assert(SAID(SVC_JOURNAL_LINE_DARK));
    svc_journal_flow_skip(&s_flow, 4000, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_SKIPPED, SVC_JOURNAL_LINE_ASK));
    assert(s_out.note && s_flow.step == 1 && s_flow.attempt == 0);
}

static void test_a_picture_of_anything_may_be_left_out_at_once(void)
{
    const svc_journal_plan_t any = {.n_steps = 1, .steps = {{.note = false, .skip_after = 0}}};
    begin(&any);
    svc_journal_flow_skip(&s_flow, 500, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_SKIPPED, SVC_JOURNAL_LINE_DONE) && s_out.end == SVC_JOURNAL_END_DONE);
    assert(!s_out.record_end); // no capture, nothing to close
}

static void test_a_last_picture_left_out_still_closes_on_the_server(void)
{
    const svc_journal_plan_t two = {.n_steps = 2, .steps = {{.skip_after = 0}, {.skip_after = 0}}};
    begin(&two);
    shoot(0, 1000);
    svc_journal_flow_skip(&s_flow, 2000, &s_out);
    assert(s_out.end == SVC_JOURNAL_END_DONE && s_out.record_end);
}

static void test_never_means_never(void)
{
    const svc_journal_plan_t must = {.n_steps = 1, .steps = {{.skip_after = SVC_JOURNAL_SKIP_NEVER}}};
    begin(&must);
    for (uint32_t k = 1; k <= 300; k++) {
        shoot(DARK, k);
        assert(SAID(SVC_JOURNAL_LINE_DARK));
    }
    svc_journal_flow_skip(&s_flow, 400, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_SKIP_NEVER));
    assert(s_flow.state == SVC_JOURNAL_ASKING && s_flow.attempt == UINT8_MAX);
}

static void test_a_refused_skip_starts_the_wait_over(void)
{
    begin(&kPictureThenNote);
    svc_journal_flow_skip(&s_flow, REMIND_MS - 1, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_SKIP_LATER));
    svc_journal_flow_tick(&s_flow, REMIND_MS, CLOSE_MS, LIMIT_MS, REMIND_MS, &s_out);
    assert(s_out.n_say == 0);
    svc_journal_flow_tick(&s_flow, REMIND_MS, CLOSE_MS, LIMIT_MS, 2 * REMIND_MS - 1, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_ASK));
}

static void test_stop_closes_and_tells_the_server_only_of_what_was_taken(void)
{
    begin(&kPictureThenNote);
    svc_journal_flow_stop(&s_flow, 1000, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_STOPPED) && s_out.end == SVC_JOURNAL_END_STOPPED && !s_out.record_end);
    begin(&kPictureThenNote);
    shoot(DARK, 1000);
    svc_journal_flow_stop(&s_flow, 2000, &s_out);
    assert(s_out.end == SVC_JOURNAL_END_STOPPED && s_out.record_end);
}

static void test_a_stop_while_the_camera_works_waits_for_it(void)
{
    begin(&kPictureThenNote);
    svc_journal_flow_shoot(&s_flow, 1000, &s_out);
    svc_journal_flow_stop(&s_flow, 1500, &s_out);
    assert(s_out.n_say == 0 && s_flow.state == SVC_JOURNAL_SHOOTING);
    svc_journal_flow_judged(&s_flow, 0, 3000, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_GOOD, SVC_JOURNAL_LINE_STOPPED) && s_out.record_end);
}

static void test_a_stop_after_the_last_good_picture_changes_nothing(void)
{
    const svc_journal_plan_t one = {.n_steps = 1, .steps = {{.skip_after = 3}}};
    begin(&one);
    svc_journal_flow_shoot(&s_flow, 1000, &s_out);
    svc_journal_flow_stop(&s_flow, 1500, &s_out);
    svc_journal_flow_judged(&s_flow, 0, 3000, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_GOOD, SVC_JOURNAL_LINE_DONE));
    assert(s_out.end == SVC_JOURNAL_END_DONE && !s_out.record_end);
}

static void test_no_camera_is_no_try(void)
{
    begin(&kPictureThenNote);
    svc_journal_flow_shoot(&s_flow, 1000, &s_out);
    svc_journal_flow_failed(&s_flow, 1200, &s_out);
    assert(s_out.n_say == 0 && s_flow.state == SVC_JOURNAL_ASKING && s_flow.attempt == 0);
    svc_journal_flow_stop(&s_flow, 1300, &s_out);
    assert(!s_out.record_end);
}

static void test_silence_is_reminded_of_then_closed(void)
{
    begin(&kPictureThenNote);
    svc_journal_flow_tick(&s_flow, REMIND_MS, CLOSE_MS, LIMIT_MS, REMIND_MS - 1, &s_out);
    assert(s_out.n_say == 0);
    svc_journal_flow_tick(&s_flow, REMIND_MS, CLOSE_MS, LIMIT_MS, REMIND_MS, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_ASK));
    svc_journal_flow_tick(&s_flow, REMIND_MS, CLOSE_MS, LIMIT_MS, REMIND_MS + 100, &s_out);
    assert(s_out.n_say == 0);
    svc_journal_flow_tick(&s_flow, REMIND_MS, CLOSE_MS, LIMIT_MS, 2 * REMIND_MS, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_ASK));
    svc_journal_flow_tick(&s_flow, REMIND_MS, CLOSE_MS, LIMIT_MS, CLOSE_MS, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_UNFINISHED) && s_out.end == SVC_JOURNAL_END_TIMEOUT && !s_out.record_end);
}

static void test_a_word_starts_the_wait_over(void)
{
    begin(&kPictureThenNote);
    shoot(DARK, CLOSE_MS - 1);
    svc_journal_flow_tick(&s_flow, REMIND_MS, CLOSE_MS, LIMIT_MS, CLOSE_MS, &s_out);
    assert(s_out.n_say == 0 && s_flow.state == SVC_JOURNAL_ASKING);
    svc_journal_flow_tick(&s_flow, REMIND_MS, CLOSE_MS, LIMIT_MS, 2 * CLOSE_MS - 1, &s_out);
    assert(s_out.end == SVC_JOURNAL_END_TIMEOUT && s_out.record_end);
}

static void test_the_clock_may_wrap(void)
{
    svc_journal_flow_begin(&s_flow, &kPictureThenNote, UINT32_MAX - 1000, &s_out);
    svc_journal_flow_tick(&s_flow, REMIND_MS, CLOSE_MS, LIMIT_MS, 1000, &s_out);
    assert(s_out.n_say == 0 && s_flow.state == SVC_JOURNAL_ASKING);
}

static void test_a_note_no_card_could_hold_leaves_the_rest_to_go_on(void)
{
    const svc_journal_plan_t note_first = {.n_steps = 2, .steps = {{.note = true}, {.skip_after = 0}}};
    begin(&note_first);
    assert(s_out.note && s_flow.state == SVC_JOURNAL_NOTING);
    svc_journal_flow_shoot(&s_flow, 100, &s_out);
    assert(!s_out.shoot && s_out.n_say == 0);
    svc_journal_flow_skip(&s_flow, 150, &s_out);
    assert(s_out.n_say == 0 && s_flow.state == SVC_JOURNAL_NOTING);
    svc_journal_flow_noted(&s_flow, false, 200, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_ASK) && s_flow.state == SVC_JOURNAL_ASKING && !s_flow.captured);
}

static void test_an_entry_closes_at_its_limit_whatever_comes(void)
{
    begin(&kPictureThenNote);
    for (uint32_t at = 10000; at < LIMIT_MS; at += 10000) {
        shoot(DARK, at);
        svc_journal_flow_tick(&s_flow, REMIND_MS, CLOSE_MS, LIMIT_MS, at + 1, &s_out);
        assert(s_out.end == SVC_JOURNAL_END_NONE && s_flow.state == SVC_JOURNAL_ASKING);
    }
    svc_journal_flow_tick(&s_flow, REMIND_MS, CLOSE_MS, LIMIT_MS, LIMIT_MS, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_UNFINISHED) && s_out.end == SVC_JOURNAL_END_TIMEOUT && s_out.record_end);
}

static void test_the_limit_waits_for_the_camera(void)
{
    begin(&kPictureThenNote);
    svc_journal_flow_shoot(&s_flow, LIMIT_MS - 1, &s_out);
    svc_journal_flow_tick(&s_flow, REMIND_MS, CLOSE_MS, LIMIT_MS, LIMIT_MS, &s_out);
    assert(s_out.n_say == 0 && s_out.end == SVC_JOURNAL_END_NONE && s_flow.state == SVC_JOURNAL_SHOOTING);
    svc_journal_flow_judged(&s_flow, 0, LIMIT_MS + 5000, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_GOOD, SVC_JOURNAL_LINE_UNFINISHED));
    assert(s_out.end == SVC_JOURNAL_END_TIMEOUT && s_out.record_end && !s_out.note);
}

static void test_the_limit_lets_the_last_action_finish(void)
{
    begin(&kPictureThenNote);
    shoot(0, LIMIT_MS - 10000);
    svc_journal_flow_tick(&s_flow, REMIND_MS, CLOSE_MS, LIMIT_MS, LIMIT_MS, &s_out);
    assert(s_out.end == SVC_JOURNAL_END_NONE && s_flow.state == SVC_JOURNAL_NOTING);
    svc_journal_flow_noted(&s_flow, true, LIMIT_MS + 6000, &s_out);
    assert(SAID(SVC_JOURNAL_LINE_DONE) && s_out.end == SVC_JOURNAL_END_DONE && !s_out.record_end);
}

static void test_negative_control_a_word_before_an_entry_does_nothing(void)
{
    memset(&s_flow, 0, sizeof(s_flow));
    svc_journal_flow_shoot(&s_flow, 0, &s_out);
    assert(!s_out.shoot && s_out.n_say == 0);
    svc_journal_flow_skip(&s_flow, 0, &s_out);
    assert(s_out.n_say == 0);
    svc_journal_flow_stop(&s_flow, 0, &s_out);
    assert(s_out.end == SVC_JOURNAL_END_NONE && s_out.n_say == 0);
    svc_journal_flow_tick(&s_flow, REMIND_MS, CLOSE_MS, LIMIT_MS, 10 * CLOSE_MS, &s_out);
    assert(s_out.n_say == 0);
}

int main(void)
{
    test_a_good_picture_then_a_note_ends_the_entry();
    test_the_first_reason_is_the_one_said();
    test_a_skip_waits_for_its_tries_and_is_offered_once();
    test_a_picture_of_anything_may_be_left_out_at_once();
    test_a_last_picture_left_out_still_closes_on_the_server();
    test_never_means_never();
    test_a_refused_skip_starts_the_wait_over();
    test_stop_closes_and_tells_the_server_only_of_what_was_taken();
    test_a_stop_while_the_camera_works_waits_for_it();
    test_a_stop_after_the_last_good_picture_changes_nothing();
    test_no_camera_is_no_try();
    test_silence_is_reminded_of_then_closed();
    test_a_word_starts_the_wait_over();
    test_the_clock_may_wrap();
    test_a_note_no_card_could_hold_leaves_the_rest_to_go_on();
    test_an_entry_closes_at_its_limit_whatever_comes();
    test_the_limit_waits_for_the_camera();
    test_the_limit_lets_the_last_action_finish();
    test_negative_control_a_word_before_an_entry_does_nothing();
    puts("journal flow: all passed");
    return 0;
}
