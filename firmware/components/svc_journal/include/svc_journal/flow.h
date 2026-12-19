/** One guided journal entry as a state machine: words, verdicts and silence in; what to say, shoot or record
 * out (KEHOACH 3.22).
 *  @ctx any | non-blocking | pure: the caller keeps the state and the clock
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define SVC_JOURNAL_ACTIONS_MAX 5    // activity_set.schema.json's actions
#define SVC_JOURNAL_SAY_MAX 3        // lines one step may ask for
#define SVC_JOURNAL_SKIP_NEVER 0xFFu // an action without skipAfter

typedef enum {
    SVC_JOURNAL_IDLE = 0, // no entry
    SVC_JOURNAL_ASKING,   // a picture is asked for, the word to take it awaited
    SVC_JOURNAL_SHOOTING, // the camera has it
    SVC_JOURNAL_NOTING,   // a note is being spoken
} svc_journal_state_t;

typedef enum {
    SVC_JOURNAL_LINE_OPEN = 0,
    SVC_JOURNAL_LINE_ASK,     // of the action under way, as MISSING
    SVC_JOURNAL_LINE_MISSING, // none of the objects asked for is in the picture
    SVC_JOURNAL_LINE_GOOD,
    SVC_JOURNAL_LINE_DARK,
    SVC_JOURNAL_LINE_BRIGHT,
    SVC_JOURNAL_LINE_BLURRY,
    SVC_JOURNAL_LINE_SMALL,
    SVC_JOURNAL_LINE_CUT,
    SVC_JOURNAL_LINE_SKIP, // how to leave the action out
    SVC_JOURNAL_LINE_DONE,
    SVC_JOURNAL_LINE_STOPPED,
    SVC_JOURNAL_LINE_UNFINISHED,
    SVC_JOURNAL_LINE_SHOOTING, // as the camera shoots
    SVC_JOURNAL_LINE_SKIPPED,
    SVC_JOURNAL_LINE_SKIP_LATER, // fewer failed shots than skip_after
    SVC_JOURNAL_LINE_SKIP_NEVER,
    SVC_JOURNAL_LINE_UPDATING, // vision_0 holds no image (KEHOACH 10.10)
} svc_journal_line_t;

typedef enum {
    SVC_JOURNAL_END_NONE = 0,
    SVC_JOURNAL_END_DONE,
    SVC_JOURNAL_END_STOPPED,
    SVC_JOURNAL_END_TIMEOUT,
} svc_journal_end_t;

typedef struct {
    bool note;          // a spoken note, else a picture
    uint8_t skip_after; // pictures short until "bỏ qua" works
} svc_journal_step_t;

typedef struct {
    uint8_t n_steps; // 1..SVC_JOURNAL_ACTIONS_MAX
    svc_journal_step_t steps[SVC_JOURNAL_ACTIONS_MAX];
} svc_journal_plan_t;

typedef struct {
    svc_journal_plan_t plan;
    svc_journal_state_t state;
    uint8_t step;      // the action under way
    uint8_t attempt;   // pictures asked of it so far
    uint8_t shorts;    // of those, the ones that fell short
    bool told_skip;    // this action's way out has been said
    bool stopping;     // "dừng lại" came while the camera worked
    bool expired;      // its limit passed while the camera or a note worked
    bool captured;     // a capture of this entry exists
    uint32_t began_ms; // when the entry began
    uint32_t since_ms; // when the state began or a word last came
    uint32_t reminded; // reminders since then
} svc_journal_flow_t;

typedef struct {
    svc_journal_line_t say[SVC_JOURNAL_SAY_MAX]; // in order
    uint8_t n_say;
    bool shoot;            // take a picture for flow->step, its flow->attempt-th
    bool note;             // record a note for flow->step
    svc_journal_end_t end; // the entry closed
    bool record_end;       // no capture carries it: send a record that closes
} svc_journal_out_t;

/** Start an entry: its opening line, then the first action's.
 *  @ctx any | non-blocking | plan is copied; a running entry is forgotten
 */
void svc_journal_flow_begin(svc_journal_flow_t *f, const svc_journal_plan_t *plan, uint32_t now_ms,
                            svc_journal_out_t *out);

/** "Chụp ảnh", the button or the web: only a picture asked for is taken.
 *  @ctx any | non-blocking
 */
void svc_journal_flow_shoot(svc_journal_flow_t *f, uint32_t now_ms, svc_journal_out_t *out);

/** "Bỏ qua": leaves the action out once skip_after allows it, else asks for its picture again.
 *  @ctx any | non-blocking
 */
void svc_journal_flow_skip(svc_journal_flow_t *f, uint32_t now_ms, svc_journal_out_t *out);

/** "Dừng lại" or a long press: closes the entry, once the camera is done with a picture under way.
 *  @ctx any | non-blocking
 */
void svc_journal_flow_stop(svc_journal_flow_t *f, uint32_t now_ms, svc_journal_out_t *out);

/** The picture came out, with the verdict on it.
 *  @ctx any | non-blocking
 *  @param reasons quality.schema.json's, as bits in its order; 0 when it will do
 */
void svc_journal_flow_judged(svc_journal_flow_t *f, uint32_t reasons, uint32_t now_ms,
                             svc_journal_out_t *out);

/** The camera gave no picture: the action waits for another try, none counted.
 *  @ctx any | non-blocking
 */
void svc_journal_flow_failed(svc_journal_flow_t *f, uint32_t now_ms, svc_journal_out_t *out);

/** The note ended.
 *  @ctx any | non-blocking
 *  @param kept a capture carries it, with the entry's end for the last action
 */
void svc_journal_flow_noted(svc_journal_flow_t *f, bool kept, uint32_t now_ms, svc_journal_out_t *out);

/** Let time pass: every remind_ms without a word the picture is asked for again, close_ms closes the entry,
 *  and limit_ms after it began it closes whatever came, once the camera or a note under way is done.
 *  @ctx any | non-blocking | a camera or a note that never answers closes it too
 */
void svc_journal_flow_tick(svc_journal_flow_t *f, uint32_t remind_ms, uint32_t close_ms, uint32_t limit_ms,
                           uint32_t now_ms, svc_journal_out_t *out);

/** Whether a capture of the action under way ends the entry when it will do.
 *  @ctx any | non-blocking
 */
bool svc_journal_flow_last(const svc_journal_flow_t *f);

#ifdef __cplusplus
}
#endif
