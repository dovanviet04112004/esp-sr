#include <math.h>
#include <string.h>

#include "gen_sensing.h"
#include "nav_priv.h"

#define G_PER_MG 0.001f
#define CM_PER_M 100.0
#define NO_STEP_S (-1e9)
#define ROUGH_CUTOFF_HZ 1.0
#define HEIGHT_PULL 0.2f
#define NOD_FLOOR 1e-4f

static float alpha(double rate_hz, double cutoff_hz)
{
    const double x = 2.0 * M_PI * cutoff_hz / rate_hz;
    return (float)(x / (1.0 + x));
}

void nav_steps_init(nav_steps_t *s)
{
    memset(s, 0, sizeof(*s));
    const double rate = GEN_SENSING_NAV_IMU_RATE_HZ;
    s->dt = 1.0 / rate;
    s->alpha_low = alpha(rate, GEN_SENSING_NAV_STEPS_BAND_LOW_HZ);
    s->alpha_high = alpha(rate, GEN_SENSING_NAV_STEPS_BAND_HIGH_HZ);
    s->peak_min = (float)GEN_SENSING_NAV_STEPS_PEAK_MIN_MG * G_PER_MG;
    s->peak_share = (float)GEN_SENSING_NAV_STEPS_PEAK_SHARE;
    s->valley = (float)GEN_SENSING_NAV_STEPS_VALLEY_MG * G_PER_MG;
    s->interval_min = GEN_SENSING_NAV_STEPS_INTERVAL_MIN_MS / 1000.0;
    s->interval_max = GEN_SENSING_NAV_STEPS_INTERVAL_MAX_MS / 1000.0;
    s->nod_max = (float)GEN_SENSING_NAV_STEPS_NOD_MAX;
    s->rough_max = (float)GEN_SENSING_NAV_STEPS_ROUGH_MAX_MG * G_PER_MG;
    s->alpha_rough = alpha(rate, ROUGH_CUTOFF_HZ);
    s->confirm = GEN_SENSING_NAV_STEPS_CONFIRM;
    s->cv_max = GEN_SENSING_NAV_STEPS_CV_MAX;
    s->len_base = GEN_SENSING_NAV_STEPS_LEN_BASE_CM / CM_PER_M;
    s->len_per_hz = GEN_SENSING_NAV_STEPS_LEN_PER_HZ_CM / CM_PER_M;
    nav_steps_reset(s);
}

void nav_steps_reset(nav_steps_t *s)
{
    s->rough_sq = s->last1 = s->last2 = 0.0f;
    s->restart = true;
    s->slow = s->low1 = s->low2 = s->prev = 0.0f;
    s->rising = false;
    s->peak_t = 0.0;
    s->peak = 0.0f;
    s->seeking_valley = false;
    s->swing_sq = s->bounce_sq = 0.0f;
    s->cycle_n = 0;
    s->height = s->peak_min / s->peak_share;
    s->chain_n = 0;
    s->gait = false;
    s->last_step_t = NO_STEP_S;
    s->cadence = 0.0;
}

static void chain_push(nav_steps_t *s, double t_s)
{
    if (s->chain_n == s->confirm) {
        memmove(s->chain, s->chain + 1, (size_t)(s->confirm - 1) * sizeof(double));
        s->chain_n--;
    }
    s->chain[s->chain_n++] = t_s;
}

static int intervals(const nav_steps_t *s, double *gaps)
{
    for (int i = 1; i < s->chain_n; i++) {
        gaps[i - 1] = s->chain[i] - s->chain[i - 1];
    }
    return s->chain_n > 0 ? s->chain_n - 1 : 0;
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

static bool even(const nav_steps_t *s)
{
    double gaps[NAV_CONFIRM_MAX];
    const int n = intervals(s, gaps);
    if (n < s->confirm - 1) { return false; }
    double total = 0.0;
    for (int i = 0; i < n; i++) {
        total += gaps[i];
    }
    const double mean = total / n;
    double square = 0.0;
    for (int i = 0; i < n; i++) {
        square += (gaps[i] - mean) * (gaps[i] - mean);
    }
    const double spread = sqrt(square / n);
    return mean > 0 && spread / mean < s->cv_max;
}

static nav_step_t step_of(const nav_steps_t *s, double t_s)
{
    return (nav_step_t){
        .t_s = t_s, .length_m = s->len_base + s->len_per_hz * s->cadence, .cadence_hz = s->cadence};
}

static int accept(nav_steps_t *s, double t_s, nav_step_t *found)
{
    if (s->chain_n > 0 && t_s - s->chain[s->chain_n - 1] > s->interval_max) {
        s->chain_n = 0;
        s->gait = false;
    }
    if (s->chain_n > 0 && t_s - s->chain[s->chain_n - 1] < s->interval_min) { return 0; }
    chain_push(s, t_s);
    s->last_step_t = t_s;
    double gaps[NAV_CONFIRM_MAX];
    const int n = intervals(s, gaps);
    if (n > 0) {
        sort_doubles(gaps, n);
        s->cadence = 1.0 / gaps[n / 2];
    }
    if (!s->gait) {
        if (s->chain_n < s->confirm || !even(s)) { return 0; }
        // The gait is confirmed: its first steps count from when they came.
        s->gait = true;
        for (int i = 0; i < s->chain_n; i++) {
            found[i] = step_of(s, s->chain[i]);
        }
        return s->chain_n;
    }
    found[0] = step_of(s, t_s);
    return 1;
}

double nav_steps_gait_gap(const nav_steps_t *s)
{
    return s->cadence > 0 ? fmin(s->interval_max, 2.0 / s->cadence) : s->interval_max;
}

int nav_steps_gap(nav_steps_t *s, double t_s, nav_step_t *found)
{
    s->restart = true;
    s->seeking_valley = false;
    if (!s->gait || s->cadence <= 0 || t_s - s->last_step_t >= nav_steps_gait_gap(s)) { return 0; }
    const double length = s->len_base + s->len_per_hz * s->cadence;
    int missed = (int)ceil((t_s - s->last_step_t) * s->cadence) - 1;
    missed = missed > NAV_STEPS_MAX ? NAV_STEPS_MAX : missed;
    for (int k = 0; k < missed; k++) {
        found[k] = (nav_step_t){
            .t_s = s->last_step_t + (k + 1) / s->cadence, .length_m = length, .cadence_hz = s->cadence};
    }
    if (missed > 0) {
        s->last_step_t = found[missed - 1].t_s;
        chain_push(s, s->last_step_t);
    }
    return missed > 0 ? missed : 0;
}

static bool rough(const nav_steps_t *s)
{
    return sqrtf(s->rough_sq) > s->rough_max;
}

int nav_steps_step(nav_steps_t *s, double t_s, float vertical_g, float swing_dps, bool saturated,
                   nav_step_t *found)
{
    if (saturated) { return 0; }
    if (s->restart) {
        s->restart = false;
        s->slow = vertical_g;
        s->low1 = s->low2 = s->prev = 0.0f;
        s->last1 = s->last2 = vertical_g;
        s->rising = false;
    }
    s->slow = s->slow + s->alpha_low * (vertical_g - s->slow);
    s->low1 = s->low1 + s->alpha_high * ((vertical_g - s->slow) - s->low1);
    s->low2 = s->low2 + s->alpha_high * (s->low1 - s->low2);
    const float x = s->low2;
    // The second difference all but drops a gait's slow swing and keeps an engine's or a road's shaking.
    const float shake = vertical_g - 2.0f * s->last1 + s->last2;
    s->last2 = s->last1;
    s->last1 = vertical_g;
    s->rough_sq = s->rough_sq + s->alpha_rough * (shake * shake - s->rough_sq);
    int count = 0;
    if (s->seeking_valley) {
        s->swing_sq = s->swing_sq + swing_dps * swing_dps;
        s->bounce_sq = s->bounce_sq + x * x;
        s->cycle_n += 1;
        if (x < -s->valley) {
            s->seeking_valley = false;
            const float bounce = sqrtf(s->bounce_sq / (float)s->cycle_n);
            const float nod =
                sqrtf(s->swing_sq / (float)s->cycle_n) / (NOD_FLOOR > bounce ? NOD_FLOOR : bounce);
            // A nod swings the head; an engine shakes it above the gait's band: neither is a step.
            if (nod <= s->nod_max && !rough(s)) {
                s->height = s->height + HEIGHT_PULL * (s->peak - s->height);
                count = accept(s, s->peak_t, found);
            }
        } else if (t_s - s->peak_t > s->interval_max) {
            s->seeking_valley = false;
        }
    }
    const float share = s->peak_share * s->height;
    const float threshold = share > s->peak_min ? share : s->peak_min;
    if (!s->seeking_valley && s->rising && x < s->prev && s->prev > threshold) {
        s->peak = s->prev;
        s->peak_t = t_s - s->dt;
        s->seeking_valley = true;
        s->swing_sq = swing_dps * swing_dps;
        s->bounce_sq = x * x;
        s->cycle_n = 1;
    }
    s->rising = x > s->prev;
    s->prev = x;
    if (s->gait && t_s - s->last_step_t > nav_steps_gait_gap(s)) {
        s->gait = false;
        s->chain_n = 0;
    }
    return count;
}
