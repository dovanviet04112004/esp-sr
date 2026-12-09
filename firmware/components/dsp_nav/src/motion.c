#include <math.h>
#include <string.h>

#include "gen_sensing.h"
#include "nav_priv.h"

#define CM_PER_M 100.0
#define MOVE_FIXES_MIN 6

static double fmax3(double a, double b, double c)
{
    return fmax(fmax(a, b), c);
}

static void sort_doubles(double *v, int n)
{
    for (int i = 1; i < n; i++) {
        const double held = v[i];
        int j = i - 1;
        while (j >= 0 && v[j] > held) {
            v[j + 1] = v[j];
            j--;
        }
        v[j + 1] = held;
    }
}

static double degrees(double rad)
{
    return rad * (180.0 / M_PI);
}

static double course_off(double course_deg, double bearing_deg)
{
    return fabs(nav_py_mod(course_deg - bearing_deg + 180.0, 360.0) - 180.0);
}

void nav_motion_init(nav_motion_t *m)
{
    memset(m, 0, sizeof(*m));
    m->run_hz = GEN_SENSING_NAV_MOTION_RUN_HZ;
    m->stand_s = GEN_SENSING_NAV_MOTION_STAND_S;
    m->ride_speed = GEN_SENSING_NAV_MOTION_RIDE_CM_S / CM_PER_M;
    m->ride_s = GEN_SENSING_NAV_MOTION_RIDE_S;
    m->ride_share = GEN_SENSING_NAV_MOTION_RIDE_SHARE;
    m->ride_course = GEN_SENSING_NAV_MOTION_RIDE_COURSE_DEG;
    m->stride_max = GEN_SENSING_NAV_MOTION_STRIDE_MAX_CM / CM_PER_M;
    m->ride_end_s = GEN_SENSING_NAV_MOTION_RIDE_END_S;
    m->move_m = GEN_SENSING_NAV_MOTION_MOVE_M;
    m->move_s = GEN_SENSING_NAV_MOTION_MOVE_S;
    m->move_speed = GEN_SENSING_NAV_MOTION_MOVE_CM_S / CM_PER_M;
    m->steady_fixes = GEN_SENSING_NAV_FUSE_VELOCITY_FIXES;
    m->state = DSP_NAV_STILL;
    m->keep_s = fmax3(m->ride_s, m->move_s, m->ride_end_s) + 1.0;
}

void nav_motion_resume(nav_motion_t *m)
{
    m->state = DSP_NAV_STAND;
    m->has_slow = false;
}

void nav_motion_add_fix(nav_motion_t *m, const nav_fix_view_t *fix)
{
    if (m->fixes_n == NAV_MOTION_FIXES) {
        memmove(m->fixes, m->fixes + 1, (NAV_MOTION_FIXES - 1) * sizeof(nav_fix_view_t));
        m->fixes_n--;
    }
    m->fixes[m->fixes_n++] = *fix;
    int drop = 0;
    while (drop < m->fixes_n && fix->t_s - m->fixes[drop].t_s > m->keep_s) {
        drop++;
    }
    if (drop > 0) {
        memmove(m->fixes, m->fixes + drop, (size_t)(m->fixes_n - drop) * sizeof(nav_fix_view_t));
        m->fixes_n -= drop;
    }
}

// The fixes of the last span_s, oldest first, as indices into m->fixes.
static int window(const nav_motion_t *m, double t_s, double span_s, int *at)
{
    int n = 0;
    for (int i = 0; i < m->fixes_n; i++) {
        if (t_s - m->fixes[i].t_s <= span_s) { at[n++] = i; }
    }
    return n;
}

static bool median_speed(const nav_motion_t *m, const int *at, int n, double *out)
{
    double speeds[NAV_MOTION_FIXES];
    int k = 0;
    for (int i = 0; i < n; i++) {
        if (m->fixes[at[i]].has_speed) { speeds[k++] = m->fixes[at[i]].speed_m_s; }
    }
    if (k == 0) { return false; }
    sort_doubles(speeds, k);
    *out = speeds[k / 2];
    return true;
}

static bool median_course_off(const nav_motion_t *m, const int *at, int n, double bearing, double *out)
{
    double off[NAV_MOTION_FIXES];
    int k = 0;
    for (int i = 0; i < n; i++) {
        if (m->fixes[at[i]].has_course) { off[k++] = course_off(m->fixes[at[i]].course_deg, bearing); }
    }
    if (k == 0) { return false; }
    sort_doubles(off, k);
    *out = off[k / 2];
    return true;
}

static bool riding(const nav_motion_t *m, double t_s)
{
    int at[NAV_MOTION_FIXES];
    const int n = window(m, t_s, m->ride_s, at);
    double speed;
    const int need = (int)m->ride_s - 1 > 2 ? (int)m->ride_s - 1 : 2;
    if (n < need || !median_speed(m, at, n, &speed) || speed < m->ride_speed) { return false; }
    const nav_fix_view_t *first = &m->fixes[at[0]], *last = &m->fixes[at[n - 1]];
    const double span = last->t_s - first->t_s;
    const double de = last->east_m - first->east_m, dn = last->north_m - first->north_m;
    const double travelled = sqrt(de * de + dn * dn);
    if (span <= 0 || travelled < m->ride_share * speed * span) { return false; }
    const double bearing = nav_py_mod(degrees(atan2(de, dn)), 360.0);
    double off;
    return median_course_off(m, at, n, bearing, &off) && off <= m->ride_course;
}

static bool steady(const nav_motion_t *m, double t_s, int count)
{
    if (m->fixes_n < count || count <= 0) { return false; }
    const nav_fix_view_t *last = &m->fixes[m->fixes_n - count];
    if (t_s - last[0].t_s > count + 1) { return false; }
    for (int i = 0; i < count; i++) {
        if (!last[i].has_speed || !last[i].has_course || last[i].speed_m_s < m->move_speed) { return false; }
    }
    for (int i = 1; i < count; i++) {
        if (course_off(last[i].course_deg, last[i - 1].course_deg) > m->ride_course) { return false; }
    }
    return true;
}

static double median_of(const nav_motion_t *m, const int *at, int n, bool north)
{
    double v[NAV_MOTION_FIXES];
    for (int i = 0; i < n; i++) {
        v[i] = north ? m->fixes[at[i]].north_m : m->fixes[at[i]].east_m;
    }
    sort_doubles(v, n);
    return v[n / 2];
}

static bool moved(const nav_motion_t *m, double t_s, double last_step_t)
{
    // Distance walked inside the window is the wearer's own: only a window without steps can be a carry.
    if (t_s - last_step_t < m->move_s || !steady(m, t_s, (int)rint(m->move_s) - 1)) { return false; }
    int at[NAV_MOTION_FIXES];
    const int n = window(m, t_s, m->move_s, at);
    if (n < MOVE_FIXES_MIN) { return false; }
    const int third = n / 3;
    // Medians of each end, so one jump of the receiver never reads as a carry.
    const double head_e = median_of(m, at, third, false), head_n = median_of(m, at, third, true);
    const double tail_e = median_of(m, at + n - third, third, false),
                 tail_n = median_of(m, at + n - third, third, true);
    const double de = tail_e - head_e, dn = tail_n - head_n;
    const double travelled = sqrt(de * de + dn * dn);
    double speed;
    if (travelled <= m->move_m || !median_speed(m, at, n, &speed) || speed < m->move_speed) { return false; }
    // A window's fake speed claims more ground than the fixes cover; a carry covers what it claims.
    const double span = m->fixes[at[n - third + third / 2]].t_s - m->fixes[at[third / 2]].t_s;
    if (travelled < m->ride_share * speed * span) { return false; }
    const double bearing = nav_py_mod(degrees(atan2(de, dn)), 360.0);
    double off;
    return median_course_off(m, at, n, bearing, &off) && off <= m->ride_course;
}

dsp_nav_motion_t nav_motion_tick(nav_motion_t *m, double t_s, const nav_steps_t *steps, bool still)
{
    int at[NAV_MOTION_FIXES];
    const int n = window(m, t_s, m->ride_s, at);
    double speed = 0.0;
    const bool has_speed = median_speed(m, at, n, &speed);
    const bool gait = steps->gait && t_s - steps->last_step_t <= nav_steps_gait_gap(steps);
    const bool shaking = gait && has_speed && steps->cadence > 0 && speed / steps->cadence > m->stride_max;
    if (m->state == DSP_NAV_RIDE) {
        // A ride ends on a gait that fits the speed, a still helmet, or once the GPS has been slow for
        // ride_end_s.
        const bool slow = has_speed && speed < m->ride_speed;
        if (slow) {
            m->slow_since = m->has_slow ? m->slow_since : t_s;
            m->has_slow = true;
        } else {
            m->has_slow = false;
        }
        const bool ended = m->has_slow && (still || t_s - m->slow_since >= m->ride_end_s);
        if ((gait && !shaking) || ended) {
            m->state = still ? DSP_NAV_STILL : DSP_NAV_STAND;
            m->has_slow = false;
        } else {
            return m->state;
        }
    }
    if (gait && !shaking) {
        m->state = steps->cadence >= m->run_hz ? DSP_NAV_RUN : DSP_NAV_WALK;
    } else if ((shaking || (!still && t_s - steps->last_step_t >= m->ride_s)) && riding(m, t_s)) {
        m->state = DSP_NAV_RIDE;
        m->has_slow = false;
    } else if (still) {
        m->state = DSP_NAV_STILL;
    } else if (t_s - steps->last_step_t >= m->stand_s) {
        const bool carrying = m->state == DSP_NAV_MOVE && steady(m, t_s, m->steady_fixes);
        m->state = carrying || moved(m, t_s, steps->last_step_t) ? DSP_NAV_MOVE : DSP_NAV_STAND;
    }
    return m->state;
}
