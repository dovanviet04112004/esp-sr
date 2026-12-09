#include "dsp_nav.h"

#include <math.h>
#include <string.h>

#include "gen_sensing.h"
#include "nav_priv.h"

#define US_PER_S 1e6
#define TICK_SLACK_S 1e-9

typedef enum {
    EV_TICK = 0,
    EV_STEP = 1,
    EV_GAP = 2,
    EV_LOST = 3,
    EV_FIX = 4
} event_kind_t; // same-time order

typedef struct {
    double t_s;
    uint8_t kind;
    uint32_t serial;
    union {
        struct {
            double dt;
            double yaw;
            dsp_nav_motion_t state;
            int clipped;
            bool stepping;
        } tick;
        nav_step_t step;
        double gap_s;
        nav_fix_t fix;
    } u;
} event_t;

typedef struct {
    double t_s;
    dsp_nav_place_t place;
} held_t;

typedef struct {
    held_t items[NAV_HISTORY_MAX];
    int head;
    int count;
    int cap;
} ring_t;

struct dsp_nav_s {
    nav_att_t att;
    nav_steps_t steps;
    nav_motion_t motion;
    nav_fuse_t fuse;
    nav_fuse_t ahead; // place_now's replay, off the task stack
    nav_update_scratch_t scratch;
    double lag_s;
    double tick_s;
    double sample_s;
    double fused_s;
    double lost_m;
    double lost_s;
    double stand_s;
    float pitch_max;
    float azimuth_sigma_max;
    event_t events[NAV_EVENTS_MAX];
    int events_n;
    uint32_t serial;
    bool has_tick_from;
    double tick_from;
    double tick_yaw;
    bool tick_still;
    int tick_clipped;
    dsp_nav_motion_t state;
    double state_since;
    uint32_t step_count;
    bool has_last_imu;
    double last_imu_s;
    bool imu_lost;
    double lagged_s;
    dsp_nav_motion_t lagged_state;
    ring_t history;
    ring_t lagged_history;
    dsp_nav_stop_t stops[NAV_STOPS_MAX];
    int stops_head;
    int stops_n;
    bool resting;
    double rest_from;
    bool has_last_lagged;
    dsp_nav_place_t last_lagged;
    float up[3];
    bool has_motion_plane;
    nav_plane_t motion_plane;
    bool has_step_speed;
    double last_step_speed;
};

static double seconds(int64_t t_us)
{
    return (double)t_us / US_PER_S;
}

static int64_t micros(double t_s)
{
    return (int64_t)llrint(t_s * US_PER_S);
}

static bool resting_motion(dsp_nav_motion_t m)
{
    return m == DSP_NAV_STILL || m == DSP_NAV_STAND;
}

static void ring_push(ring_t *r, double t_s, const dsp_nav_place_t *place)
{
    const int at = (r->head + r->count) % r->cap;
    r->items[at] = (held_t){.t_s = t_s, .place = *place};
    if (r->count < r->cap) {
        r->count++;
    } else {
        r->head = (r->head + 1) % r->cap;
    }
}

// The kept moment closest to t_s, the oldest of equals, as Python's min() picks.
static const held_t *ring_closest(const ring_t *r, double t_s)
{
    const held_t *best = NULL;
    double best_off = 0.0;
    for (int i = 0; i < r->count; i++) {
        const held_t *h = &r->items[(r->head + i) % r->cap];
        const double off = fabs(h->t_s - t_s);
        if (best == NULL || off < best_off) {
            best = h;
            best_off = off;
        }
    }
    return best;
}

static bool event_before(const event_t *a, const event_t *b)
{
    if (a->t_s != b->t_s) { return a->t_s < b->t_s; }
    if (a->kind != b->kind) { return a->kind < b->kind; }
    return a->serial < b->serial;
}

static void apply(dsp_nav_t *nav, nav_fuse_t *fuse, const event_t *e, bool lagged);

static void push(dsp_nav_t *nav, event_t *e)
{
    e->serial = ++nav->serial;
    if (nav->events_n == NAV_EVENTS_MAX) {
        // A full queue settles its oldest event early rather than drop it.
        apply(nav, &nav->fuse, &nav->events[0], true);
        nav->lagged_s = nav->events[0].t_s;
        memmove(nav->events, nav->events + 1, (NAV_EVENTS_MAX - 1) * sizeof(event_t));
        nav->events_n--;
    }
    int at = nav->events_n;
    while (at > 0 && event_before(e, &nav->events[at - 1])) {
        at--;
    }
    memmove(nav->events + at + 1, nav->events + at, (size_t)(nav->events_n - at) * sizeof(event_t));
    nav->events[at] = *e;
    nav->events_n++;
}

static void push_step(dsp_nav_t *nav, const nav_step_t *step)
{
    event_t e = {.t_s = step->t_s, .kind = EV_STEP};
    e.u.step = *step;
    push(nav, &e);
    nav->step_count++;
}

static void apply(dsp_nav_t *nav, nav_fuse_t *fuse, const event_t *e, bool lagged)
{
    switch (e->kind) {
    case EV_TICK:
        nav_fuse_tick(fuse, e->u.tick.dt, e->u.tick.yaw, e->u.tick.state, e->u.tick.clipped,
                      e->u.tick.stepping);
        nav_fuse_climb(fuse, e->u.tick.dt, e->u.tick.state);
        if (lagged) { nav->lagged_state = e->u.tick.state; }
        break;
    case EV_STEP:
        nav_fuse_step(fuse, e->u.step.length_m);
        if (lagged) {
            nav->has_step_speed = true;
            nav->last_step_speed = e->u.step.length_m * e->u.step.cadence_hz;
        }
        break;
    case EV_GAP: nav_fuse_gap(fuse, e->u.gap_s); break;
    case EV_LOST: nav_fuse_imu_lost(fuse); break;
    default:
        nav_fuse_fix(fuse, &e->u.fix, nav->lagged_state, nav->has_step_speed, nav->last_step_speed);
        break;
    }
}

static void report(const dsp_nav_t *nav, const nav_fuse_t *fuse, double now_s, dsp_nav_motion_t motion,
                   bool has_since, double since_s, float pitch, float roll, dsp_nav_place_t *out)
{
    memset(out, 0, sizeof(*out));
    out->t_us = micros(now_s);
    const bool placed = fuse->placed && fuse->has_last_kept;
    const double accuracy = placed ? nav_fuse_accuracy_m(fuse) : INFINITY;
    out->has_fix = placed && accuracy <= nav->lost_m && now_s - fuse->last_kept_s <= nav->lost_s;
    out->accuracy_m = (float)accuracy;
    if (placed) { nav_fuse_degrees(fuse, &out->lat_e7, &out->lon_e7); }
    out->course_acc_deg = out->azimuth_acc_deg = out->alt_acc_m = -1.0f;
    if (fuse->heading_known) {
        const float course_var =
            fuse->cov[NAV_PSI][NAV_PSI] + fuse->cov[NAV_DEL][NAV_DEL] - 2.0f * fuse->cov[NAV_PSI][NAV_DEL];
        out->course_deg = (float)nav_py_mod(
            nav_wrap((double)(fuse->x[NAV_PSI] - fuse->x[NAV_DEL])) * (180.0 / M_PI), 360.0);
        out->course_acc_deg = (float)(sqrt(fmax((double)course_var, 0.0)) * (180.0 / M_PI));
        const double azimuth_sigma = sqrt(fmax((double)fuse->cov[NAV_PSI][NAV_PSI], 0.0)) * (180.0 / M_PI);
        if (fabs((double)pitch) <= nav->pitch_max && azimuth_sigma <= nav->azimuth_sigma_max) {
            out->azimuth_deg = (float)nav_py_mod(nav_wrap((double)fuse->x[NAV_PSI]) * (180.0 / M_PI), 360.0);
            out->azimuth_acc_deg = (float)azimuth_sigma;
        }
    }
    out->fused = placed && now_s - fuse->last_kept_s <= nav->fused_s;
    out->motion = motion;
    out->steps = nav->step_count;
    out->still_s = resting_motion(motion) && has_since ? (float)(now_s - since_s) : -1.0f;
    out->pitch_deg = pitch;
    out->roll_deg = roll;
    if (fuse->alt_var >= 0.0f) {
        out->alt_m = fuse->alt;
        out->alt_acc_m = (float)nav_fuse_alt_accuracy_m(fuse);
    }
}

static void angles_at(const dsp_nav_t *nav, double t_s, float *pitch, float *roll)
{
    const held_t *then = ring_closest(&nav->history, t_s);
    if (then == NULL) {
        nav_camera_angles(nav->up, pitch, roll);
        return;
    }
    *pitch = then->place.pitch_deg;
    *roll = then->place.roll_deg;
}

static void close_stop(dsp_nav_t *nav, double end_s)
{
    const int at = (nav->stops_head + nav->stops_n) % NAV_STOPS_MAX;
    nav->stops[at] = (dsp_nav_stop_t){
        .start_us = micros(nav->rest_from), .end_us = micros(end_s), .place = nav->last_lagged};
    if (nav->stops_n < NAV_STOPS_MAX) {
        nav->stops_n++;
    } else {
        nav->stops_head = (nav->stops_head + 1) % NAV_STOPS_MAX;
    }
    nav->resting = false;
}

static void settle(dsp_nav_t *nav, double until_s)
{
    int taken = 0;
    while (taken < nav->events_n && nav->events[taken].t_s <= until_s) {
        apply(nav, &nav->fuse, &nav->events[taken], true);
        nav->lagged_s = nav->events[taken].t_s;
        taken++;
    }
    memmove(nav->events, nav->events + taken, (size_t)(nav->events_n - taken) * sizeof(event_t));
    nav->events_n -= taken;
    if (!nav->has_tick_from || until_s < nav->state_since) { return; }
    float pitch, roll;
    angles_at(nav, until_s, &pitch, &roll);
    dsp_nav_place_t lagged;
    report(nav, &nav->fuse, until_s, nav->lagged_state, false, 0.0, pitch, roll, &lagged);
    ring_push(&nav->lagged_history, until_s, &lagged);
    const bool resting = resting_motion(nav->lagged_state);
    if (resting && !nav->resting) {
        nav->resting = true;
        nav->rest_from = until_s;
    } else if (!resting && nav->resting) {
        close_stop(nav, until_s);
    }
    nav->has_last_lagged = true;
    nav->last_lagged = lagged;
}

static void place_now(dsp_nav_t *nav, double now_s, dsp_nav_place_t *out)
{
    nav_fuse_t *ahead = &nav->ahead;
    *ahead = nav->fuse;
    for (int i = 0; i < nav->events_n; i++) {
        if (nav->events[i].kind != EV_FIX && nav->events[i].t_s <= now_s) {
            apply(nav, ahead, &nav->events[i], false);
        }
    }
    float pitch, roll;
    nav_camera_angles(nav->up, &pitch, &roll);
    report(nav, ahead, now_s, nav->state, true, nav->state_since, pitch, roll, out);
}

static void tick(dsp_nav_t *nav, double t_s)
{
    const dsp_nav_motion_t state =
        nav->imu_lost ? DSP_NAV_LOST : nav_motion_tick(&nav->motion, t_s, &nav->steps, nav->tick_still);
    if (state != nav->state) {
        nav->state = state;
        nav->state_since = t_s;
    }
    const bool stepping = t_s - nav->steps.last_step_t < nav->stand_s;
    event_t e = {.t_s = t_s, .kind = EV_TICK};
    e.u.tick.dt = t_s - nav->tick_from;
    e.u.tick.yaw = nav->tick_yaw;
    e.u.tick.state = state;
    e.u.tick.clipped = nav->tick_clipped;
    e.u.tick.stepping = stepping;
    push(nav, &e);
    nav->tick_from = t_s;
    nav->tick_yaw = 0.0;
    nav->tick_still = true;
    nav->tick_clipped = 0;
    settle(nav, t_s - nav->lag_s);
    dsp_nav_place_t now;
    place_now(nav, t_s, &now);
    ring_push(&nav->history, t_s, &now);
}

size_t dsp_nav_workspace_bytes(void)
{
    return sizeof(dsp_nav_t);
}

esp_err_t dsp_nav_init(dsp_nav_t **out, uint16_t accel_lsb_per_g, uint16_t gyro_lsb_per_dps_e1, void *mem,
                       size_t bytes)
{
    if (out == NULL || mem == NULL || accel_lsb_per_g == 0 || gyro_lsb_per_dps_e1 == 0) {
        return ESP_ERR_INVALID_ARG;
    }
    if (bytes < sizeof(dsp_nav_t)) { return ESP_ERR_INVALID_SIZE; }
    dsp_nav_t *nav = mem;
    memset(nav, 0, sizeof(*nav));
    nav_att_init(&nav->att, (double)accel_lsb_per_g, gyro_lsb_per_dps_e1 / 10.0);
    nav_steps_init(&nav->steps);
    nav_motion_init(&nav->motion);
    nav_fuse_init(&nav->fuse);
    nav->fuse.scratch = &nav->scratch;
    nav->lag_s = GEN_SENSING_NAV_FUSE_LAG_MS / 1000.0;
    nav->tick_s = GEN_SENSING_NAV_TICK_MS / 1000.0;
    nav->sample_s = 1.0 / GEN_SENSING_NAV_IMU_RATE_HZ;
    nav->fused_s = GEN_SENSING_NAV_FUSE_FUSED_S;
    nav->lost_m = GEN_SENSING_NAV_FUSE_LOST_M;
    nav->lost_s = GEN_SENSING_NAV_FUSE_LOST_S;
    nav->stand_s = GEN_SENSING_NAV_MOTION_STAND_S;
    nav->pitch_max = (float)GEN_SENSING_NAV_CAMERA_PITCH_MAX_DEG;
    nav->azimuth_sigma_max = (float)GEN_SENSING_NAV_CAMERA_AZIMUTH_SIGMA_MAX_DEG;
    nav->tick_still = true;
    nav->state = DSP_NAV_STILL;
    nav->lagged_s = -INFINITY;
    nav->lagged_state = DSP_NAV_STILL;
    const int kept = (int)rint(GEN_SENSING_NAV_FUSE_HISTORY_S / nav->tick_s) + 1;
    nav->history.cap = nav->lagged_history.cap = kept < NAV_HISTORY_MAX ? kept : NAV_HISTORY_MAX;
    nav->up[2] = 1.0f;
    *out = nav;
    return ESP_OK;
}

void dsp_nav_feed_imu(dsp_nav_t *nav, int64_t t_us, const int16_t accel[3], const int16_t gyro[3],
                      bool gap_before)
{
    const double t_s = seconds(t_us);
    nav_step_t found[NAV_STEPS_MAX];
    if (nav->imu_lost) {
        nav->imu_lost = false;
        nav_att_restart(&nav->att);
        nav_steps_reset(&nav->steps);
        nav_motion_resume(&nav->motion);
    } else if (gap_before && nav->has_last_imu) {
        nav_att_gap(&nav->att);
        const int n = nav_steps_gap(&nav->steps, t_s, found);
        for (int i = 0; i < n; i++) {
            push_step(nav, &found[i]);
        }
        event_t e = {.t_s = t_s, .kind = EV_GAP};
        e.u.gap_s = t_s - nav->last_imu_s - nav->sample_s;
        push(nav, &e);
    }
    nav->has_last_imu = true;
    nav->last_imu_s = t_s;
    nav_att_out_t out;
    nav_att_step(&nav->att, accel, gyro, &out);
    memcpy(nav->up, out.up, sizeof(nav->up));
    if (!nav->has_tick_from) {
        nav->has_tick_from = true;
        nav->tick_from = nav->state_since = t_s;
    }
    nav->tick_yaw += (double)out.yaw_rad;
    nav->tick_still = nav->tick_still && out.still;
    nav->tick_clipped += out.gyro_clipped ? 1 : 0;
    const int n = nav_steps_step(&nav->steps, t_s, out.vertical_g, out.swing_dps, out.saturated, found);
    for (int i = 0; i < n; i++) {
        push_step(nav, &found[i]);
    }
    if (t_s - nav->tick_from >= nav->tick_s - TICK_SLACK_S) { tick(nav, t_s); }
}

void dsp_nav_imu_lost(dsp_nav_t *nav, int64_t t_us)
{
    const double t_s = seconds(t_us);
    if (!nav->imu_lost) {
        nav->imu_lost = true;
        event_t e = {.t_s = t_s, .kind = EV_LOST};
        push(nav, &e);
    }
    if (!nav->has_tick_from) {
        nav->has_tick_from = true;
        nav->tick_from = nav->state_since = t_s;
    }
    tick(nav, t_s);
}

void dsp_nav_feed_fix(dsp_nav_t *nav, const dsp_nav_fix_t *in)
{
    const nav_fix_t fix = {
        .t_s = seconds(in->t_us),
        .lat_e7 = in->lat_e7,
        .lon_e7 = in->lon_e7,
        .hdop = in->hdop_e1 / 10.0,
        .satellites = in->satellites,
        .has_speed = in->has_speed,
        .speed_m_s = in->speed_cm_s / 100.0,
        .has_course = in->has_course,
        .course_deg = in->course_de1 / 10.0,
        .has_alt = in->has_alt,
        .alt_m = in->alt_dm / 10.0,
    };
    if (!nav->has_motion_plane) {
        nav->has_motion_plane = true;
        nav_plane_init(&nav->motion_plane, fix.lat_e7, fix.lon_e7);
    }
    nav_fix_view_t view = {.t_s = fix.t_s,
                           .has_speed = fix.has_speed,
                           .speed_m_s = fix.speed_m_s,
                           .has_course = fix.has_course,
                           .course_deg = fix.course_deg};
    nav_plane_to_plane(&nav->motion_plane, fix.lat_e7, fix.lon_e7, &view.east_m, &view.north_m);
    nav_motion_add_fix(&nav->motion, &view);
    event_t e = {.t_s = fix.t_s, .kind = EV_FIX};
    e.u.fix = fix;
    push(nav, &e);
}

void dsp_nav_get(dsp_nav_t *nav, int64_t now_us, dsp_nav_place_t *out)
{
    place_now(nav, seconds(now_us), out);
}

bool dsp_nav_latest(const dsp_nav_t *nav, dsp_nav_place_t *out)
{
    if (nav->history.count == 0) { return false; }
    *out = nav->history.items[(nav->history.head + nav->history.count - 1) % nav->history.cap].place;
    return true;
}

bool dsp_nav_place_at(const dsp_nav_t *nav, int64_t t_us, dsp_nav_place_t *out)
{
    const double t_s = seconds(t_us);
    const ring_t *kept =
        t_s <= nav->lagged_s && nav->lagged_history.count > 0 ? &nav->lagged_history : &nav->history;
    const held_t *best = ring_closest(kept, t_s);
    if (best == NULL) { return false; }
    *out = best->place;
    return true;
}

bool dsp_nav_take_stop(dsp_nav_t *nav, dsp_nav_stop_t *out)
{
    if (nav->stops_n == 0) { return false; }
    *out = nav->stops[nav->stops_head];
    nav->stops_head = (nav->stops_head + 1) % NAV_STOPS_MAX;
    nav->stops_n--;
    return true;
}

void dsp_nav_finish(dsp_nav_t *nav, int64_t t_us)
{
    const double t_s = seconds(t_us);
    settle(nav, t_s);
    if (nav->resting && nav->has_last_lagged) { close_stop(nav, t_s); }
}
