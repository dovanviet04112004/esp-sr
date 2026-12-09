#include <math.h>
#include <string.h>

#include "gen_sensing.h"
#include "nav_priv.h"

#define CM 0.01
#define DEG (M_PI / 180.0)
#define WGS84_A 6378137.0
#define WGS84_E2 6.69437999014e-3
#define E7 1e7
#define R68 1.5096f // 68 % radius of a circular 2-D Gaussian, in sigmas
#define NIS_START 2.0f
#define NIS_CAP 50.0
#define SCALE_SIGMA0 0.15
#define REINIT_COURSE_DEG 10.0
#define POS_ROWS 2
_Static_assert(POS_ROWS <= NAV_UPDATE_ROWS_MAX, "the update's scratch holds a position");

typedef float mat_t[NAV_STATES][NAV_STATES];

double nav_py_mod(double x, double y)
{
    double r = fmod(x, y);
    if (r != 0.0) {
        if ((r < 0.0) != (y < 0.0)) { r += y; }
    } else {
        r = copysign(0.0, y);
    }
    return r;
}

double nav_wrap(double angle)
{
    return nav_py_mod(angle + M_PI, 2.0 * M_PI) - M_PI;
}

void nav_plane_init(nav_plane_t *p, int32_t lat_e7, int32_t lon_e7)
{
    p->lat0 = lat_e7 / E7;
    p->lon0 = lon_e7 / E7;
    const double s = sin(p->lat0 * DEG);
    const double w = 1.0 - WGS84_E2 * s * s;
    p->m_per_deg_n = WGS84_A * (1.0 - WGS84_E2) / (w * sqrt(w)) * DEG;
    p->m_per_deg_e = WGS84_A / sqrt(w) * cos(p->lat0 * DEG) * DEG;
}

void nav_plane_to_plane(const nav_plane_t *p, int32_t lat_e7, int32_t lon_e7, double *east_m, double *north_m)
{
    *east_m = (lon_e7 / E7 - p->lon0) * p->m_per_deg_e;
    *north_m = (lat_e7 / E7 - p->lat0) * p->m_per_deg_n;
}

void nav_plane_to_degrees(const nav_plane_t *p, double east_m, double north_m, int32_t *lat_e7,
                          int32_t *lon_e7)
{
    const double lat = p->lat0 + north_m / p->m_per_deg_n;
    const double lon = p->lon0 + east_m / p->m_per_deg_e;
    // Python's round() takes a half to the even neighbour, as rint does.
    *lat_e7 = (int32_t)rint(lat * E7);
    *lon_e7 = (int32_t)rint(lon * E7);
}

void nav_fuse_init(nav_fuse_t *f)
{
    memset(f, 0, sizeof(*f));
    f->step_len_sigma = (float)(GEN_SENSING_NAV_FUSE_STEP_LEN_SIGMA_PCT / 100.0);
    f->step_dir_sigma = (float)(GEN_SENSING_NAV_FUSE_STEP_DIR_SIGMA_DEG * DEG);
    f->scale_rw = (float)(GEN_SENSING_NAV_FUSE_SCALE_RW_PCT / 100.0);
    f->nis_alpha = (float)GEN_SENSING_NAV_FUSE_NIS_ALPHA;
    f->nis_scale_min = (float)GEN_SENSING_NAV_FUSE_NIS_SCALE_MIN;
    f->nis_scale_max = (float)GEN_SENSING_NAV_FUSE_NIS_SCALE_MAX;
    f->fake_speed = (float)(GEN_SENSING_NAV_FUSE_FAKE_SPEED_CM_S * CM);
    f->steady_deg = GEN_SENSING_NAV_MOTION_RIDE_COURSE_DEG;
    f->steady_speed = GEN_SENSING_NAV_MOTION_MOVE_CM_S * CM;
    f->velocity_s = GEN_SENSING_NAV_FUSE_FUSED_S;
    f->settle_s = GEN_SENSING_NAV_MOTION_STAND_S;
    f->gap_yaw = (float)(GEN_SENSING_NAV_FUSE_GAP_YAW_DPS * DEG);
    f->clip_yaw = (float)(GEN_SENSING_NAV_FUSE_CLIP_YAW_DEG * DEG);
    f->ride_speed = GEN_SENSING_NAV_MOTION_RIDE_CM_S * CM;
    f->yaw_rw = (float)(GEN_SENSING_NAV_FUSE_YAW_RW_DPS * DEG);
    f->yaw_bias_rw = (float)(GEN_SENSING_NAV_FUSE_YAW_BIAS_RW_DPS * DEG);
    f->yaw_bias_sigma0 = (float)(GEN_SENSING_NAV_FUSE_YAW_BIAS_SIGMA0_DPS * DEG);
    f->yaw_bias_still = (float)(GEN_SENSING_NAV_FUSE_YAW_BIAS_STILL_DPS * DEG);
    f->head_tau = GEN_SENSING_NAV_FUSE_HEAD_TAU_S;
    f->head_sigma = (float)(GEN_SENSING_NAV_FUSE_HEAD_SIGMA_DEG * DEG);
    f->ride_accel = (float)(GEN_SENSING_NAV_FUSE_RIDE_ACCEL_CM_S2 * CM);
    f->move_speed = (float)(GEN_SENSING_NAV_FUSE_MOVE_SPEED_CM_S * CM);
    f->accuracy_floor = (float)(GEN_SENSING_NAV_FUSE_ACCURACY_FLOOR_CM * CM);
    f->last_hdop = 1.0f;
    f->stand_drift = (float)(GEN_SENSING_NAV_FUSE_STAND_DRIFT_CM_S * CM);
    f->bias_tau = GEN_SENSING_NAV_FUSE_GPS_BIAS_TAU_S;
    f->bias_sigma = (float)(GEN_SENSING_NAV_FUSE_GPS_BIAS_SIGMA_CM * CM);
    f->white = (float)(GEN_SENSING_NAV_FUSE_GPS_WHITE_CM * CM);
    f->white_min = (float)(GEN_SENSING_NAV_FUSE_GPS_WHITE_MIN_CM * CM);
    f->course_min = GEN_SENSING_NAV_FUSE_COURSE_MIN_CM_S * CM;
    f->speed_sigma = (float)(GEN_SENSING_NAV_FUSE_SPEED_SIGMA_CM_S * CM);
    f->course_sigma_min = GEN_SENSING_NAV_FUSE_COURSE_SIGMA_MIN_DEG * DEG;
    f->course_sigma_max = GEN_SENSING_NAV_FUSE_COURSE_SIGMA_MAX_DEG * DEG;
    f->gate2 = (float)(GEN_SENSING_NAV_FUSE_GATE_CHI2_E1 / 10.0);
    f->gate1 = (float)(GEN_SENSING_NAV_FUSE_GATE1_CHI2_E1 / 10.0);
    f->reinit_count = GEN_SENSING_NAV_FUSE_REINIT_COUNT;
    f->reinit_s = GEN_SENSING_NAV_FUSE_REINIT_S;
    f->origin_m = GEN_SENSING_NAV_FUSE_ORIGIN_KM * 1000.0;
    f->alt_factor = (float)(GEN_SENSING_NAV_FUSE_ALT_SIGMA_FACTOR_E1 / 10.0);
    f->climb_stand = GEN_SENSING_NAV_FUSE_CLIMB_STAND_CM_S * CM;
    f->climb_walk = GEN_SENSING_NAV_FUSE_CLIMB_WALK_CM_S * CM;
    f->climb_run = GEN_SENSING_NAV_FUSE_CLIMB_RUN_CM_S * CM;
    f->climb_ride = GEN_SENSING_NAV_FUSE_CLIMB_RIDE_CM_S * CM;
    f->climb_move = GEN_SENSING_NAV_FUSE_CLIMB_MOVE_CM_S * CM;
    f->climb_lost = GEN_SENSING_NAV_FUSE_CLIMB_LOST_CM_S * CM;
    f->scale_min = (float)GEN_SENSING_NAV_STEPS_SCALE_MIN;
    f->scale_max = (float)GEN_SENSING_NAV_STEPS_SCALE_MAX;
    f->x[NAV_S] = 1.0f;
    f->alt_var = -1.0f;
    f->nis = NIS_START;
    f->gps_scale = 1.0f;
    f->slow_scale = 1.0f;
    f->recent_max = GEN_SENSING_NAV_FUSE_VELOCITY_FIXES;
}

// a times b, or times b transposed, each float sum from 0 in index order: the numba kernels of fuse.py.
static void product(const float *a, int rows, int inner, const float *b, int b_cols, bool b_transposed,
                    int cols, float *out)
{
    for (int i = 0; i < rows; i++) {
        for (int j = 0; j < cols; j++) {
            float acc = 0.0f;
            for (int k = 0; k < inner; k++) {
                acc = acc + a[i * inner + k] * (b_transposed ? b[j * b_cols + k] : b[k * b_cols + j]);
            }
            out[i * cols + j] = acc;
        }
    }
}

static void symmetric(const mat_t *m, mat_t *out)
{
    for (int i = 0; i < NAV_STATES; i++) {
        for (int j = 0; j < NAV_STATES; j++) {
            (*out)[i][j] = ((*m)[i][j] + (*m)[j][i]) * 0.5f;
        }
    }
}

static void propagate(nav_fuse_t *f, const mat_t jac, const mat_t noise)
{
    mat_t left, full;
    product(&jac[0][0], NAV_STATES, NAV_STATES, &f->cov[0][0], NAV_STATES, false, NAV_STATES, &left[0][0]);
    product(&left[0][0], NAV_STATES, NAV_STATES, &jac[0][0], NAV_STATES, true, NAV_STATES, &full[0][0]);
    for (int i = 0; i < NAV_STATES; i++) {
        for (int j = 0; j < NAV_STATES; j++) {
            full[i][j] = full[i][j] + noise[i][j];
        }
    }
    symmetric(&full, &f->cov);
}

static void inverse(const float *m, int n, float *out)
{
    if (n == 1) {
        out[0] = (float)(1.0 / (double)m[0]);
        return;
    }
    const double a = m[0], b = m[1], c = m[2], d = m[3];
    const double det = a * d - b * c;
    out[0] = (float)(d / det);
    out[1] = (float)(-b / det);
    out[2] = (float)(-c / det);
    out[3] = (float)(a / det);
}

// The Kalman update of m rows through its Mahalanobis gate: the numba _updated of fuse.py.
static bool update(nav_fuse_t *f, const float *obs, int m, const float *y, const float *obs_var, float gate,
                   float *d2_out)
{
    nav_update_scratch_t *s = f->scratch;
    float *hp = s->hp, *innov = s->innov, *inv = s->inv;
    product(obs, m, NAV_STATES, &f->cov[0][0], NAV_STATES, false, NAV_STATES, hp);
    product(hp, m, NAV_STATES, obs, NAV_STATES, true, m, innov);
    for (int r = 0; r < m; r++) {
        for (int c = 0; c < m; c++) {
            innov[r * m + c] = innov[r * m + c] + obs_var[r * m + c];
        }
    }
    inverse(innov, m, inv);
    float d2 = 0.0f;
    for (int c = 0; c < m; c++) {
        float acc = 0.0f;
        for (int r = 0; r < m; r++) {
            acc = acc + y[r] * inv[r * m + c];
        }
        d2 = d2 + acc * y[c];
    }
    *d2_out = d2;
    if ((double)d2 > (double)gate) { return false; }
    float *pht = s->pht, *gain = s->gain, *kr = s->kr;
    product(&f->cov[0][0], NAV_STATES, NAV_STATES, obs, NAV_STATES, true, m, pht);
    product(pht, NAV_STATES, m, inv, m, false, m, gain);
    float(*keep)[NAV_STATES] = s->keep;
    float(*left)[NAV_STATES] = s->left;
    float(*full)[NAV_STATES] = s->full;
    float(*spread)[NAV_STATES] = s->spread;
    for (int i = 0; i < NAV_STATES; i++) {
        float acc = 0.0f;
        for (int c = 0; c < m; c++) {
            acc = acc + gain[i * m + c] * y[c];
        }
        f->x[i] = f->x[i] + acc;
        for (int j = 0; j < NAV_STATES; j++) {
            acc = 0.0f;
            for (int c = 0; c < m; c++) {
                acc = acc + gain[i * m + c] * obs[c * NAV_STATES + j];
            }
            keep[i][j] = (i == j ? 1.0f : 0.0f) - acc;
        }
    }
    product(&keep[0][0], NAV_STATES, NAV_STATES, &f->cov[0][0], NAV_STATES, false, NAV_STATES, &left[0][0]);
    product(&left[0][0], NAV_STATES, NAV_STATES, &keep[0][0], NAV_STATES, true, NAV_STATES, &full[0][0]);
    product(gain, NAV_STATES, m, obs_var, m, false, m, kr);
    product(kr, NAV_STATES, m, gain, m, true, NAV_STATES, &spread[0][0]);
    for (int i = 0; i < NAV_STATES; i++) {
        for (int j = 0; j < NAV_STATES; j++) {
            full[i][j] = full[i][j] + spread[i][j];
        }
    }
    symmetric(&s->full, &f->cov);
    return true;
}

static void start(nav_fuse_t *f, const nav_fix_t *fix, float sigma)
{
    nav_plane_init(&f->plane, fix->lat_e7, fix->lon_e7);
    f->placed = true;
    memset(f->x, 0, sizeof(f->x));
    f->x[NAV_S] = 1.0f;
    memset(f->cov, 0, sizeof(f->cov));
    const float bias_var = f->bias_sigma * f->bias_sigma;
    const int pairs[2][2] = {{NAV_E, NAV_BE}, {NAV_N, NAV_BN}};
    for (int p = 0; p < 2; p++) {
        const int at = pairs[p][0], b = pairs[p][1];
        // The fix holds place plus slow error: neither alone is known yet.
        f->cov[at][at] = sigma * sigma + bias_var;
        f->cov[b][b] = bias_var;
        f->cov[at][b] = f->cov[b][at] = -bias_var;
    }
    f->cov[NAV_PSI][NAV_PSI] = (float)(M_PI * M_PI);
    f->cov[NAV_DEL][NAV_DEL] = f->head_sigma * f->head_sigma;
    f->cov[NAV_S][NAV_S] = (float)(SCALE_SIGMA0 * SCALE_SIGMA0);
    f->cov[NAV_V][NAV_V] = 1.0f;
    f->cov[NAV_BPSI][NAV_BPSI] = f->yaw_bias_sigma0 * f->yaw_bias_sigma0;
}

static void clear_row_col(nav_fuse_t *f, int at)
{
    for (int i = 0; i < NAV_STATES; i++) {
        f->cov[at][i] = 0.0f;
        f->cov[i][at] = 0.0f;
    }
}

static bool carried(const nav_fuse_t *f, dsp_nav_motion_t motion)
{
    // A carry, a lost IMU, or a vehicle pulling away ahead of RIDE move with the receiver's own velocity.
    return f->has_velocity && (motion == DSP_NAV_MOVE || motion == DSP_NAV_STAND || motion == DSP_NAV_LOST);
}

void nav_fuse_tick(nav_fuse_t *f, double dt, double dpsi, dsp_nav_motion_t motion, int clipped, bool stepping)
{
    f->velocity_age += dt;
    if (f->velocity_age > f->velocity_s) { f->has_velocity = false; }
    const bool rest = motion == DSP_NAV_STILL || motion == DSP_NAV_STAND;
    f->rest_s = rest && !stepping ? f->rest_s + dt : 0.0;
    if (!rest) { f->fake_sq = f->fake_sq * (float)exp(-dt / f->bias_tau); }
    if (!f->placed) { return; }
    const float dt32 = (float)dt;
    if (motion == DSP_NAV_STILL) {
        // Still, the attitude learns the whole gyro bias: none is left about the vertical but its learning
        // error.
        f->x[NAV_BPSI] = 0.0f;
        clear_row_col(f, NAV_BPSI);
        f->cov[NAV_BPSI][NAV_BPSI] = f->yaw_bias_still * f->yaw_bias_still;
    }
    mat_t jac = {{0}}, noise = {{0}};
    for (int i = 0; i < NAV_STATES; i++) {
        jac[i][i] = 1.0f;
    }
    f->x[NAV_PSI] = (float)nav_wrap((double)(f->x[NAV_PSI] + (float)dpsi - f->x[NAV_BPSI] * dt32));
    jac[NAV_PSI][NAV_BPSI] = -dt32;
    const float turn = f->yaw_rw * f->yaw_rw * dt32 + (float)clipped * f->clip_yaw * f->clip_yaw;
    noise[NAV_BPSI][NAV_BPSI] = f->yaw_bias_rw * f->yaw_bias_rw * dt32;
    const float head = (float)exp(-dt / f->head_tau);
    // The gyro's turn is the head's first: a glance returns inside the offset, a real turn hands over to the
    // walk.
    f->x[NAV_DEL] = (f->x[NAV_DEL] + (float)dpsi - f->x[NAV_BPSI] * dt32) * head;
    jac[NAV_DEL][NAV_DEL] = head;
    jac[NAV_DEL][NAV_BPSI] = -dt32 * head;
    noise[NAV_PSI][NAV_PSI] = turn;
    noise[NAV_PSI][NAV_DEL] = noise[NAV_DEL][NAV_PSI] = turn * head;
    noise[NAV_DEL][NAV_DEL] = f->head_sigma * f->head_sigma * (1.0f - head * head) + turn * head * head;
    const float slow = (float)exp(-dt / f->bias_tau);
    const int biases[2] = {NAV_BE, NAV_BN};
    for (int k = 0; k < 2; k++) {
        const int b = biases[k];
        f->x[b] = f->x[b] * slow;
        jac[b][b] = slow;
        noise[b][b] = f->slow_scale * f->bias_sigma * f->bias_sigma * (1.0f - slow * slow);
    }
    if (motion == DSP_NAV_RIDE) {
        const double theta = (double)(f->x[NAV_PSI] - f->x[NAV_DEL]);
        const double v = (double)f->x[NAV_V];
        const float sin_t = (float)sin(theta), cos_t = (float)cos(theta);
        f->x[NAV_E] = f->x[NAV_E] + (float)v * dt32 * sin_t;
        f->x[NAV_N] = f->x[NAV_N] + (float)v * dt32 * cos_t;
        jac[NAV_E][NAV_PSI] = (float)v * dt32 * cos_t;
        jac[NAV_E][NAV_DEL] = -(float)v * dt32 * cos_t;
        jac[NAV_E][NAV_V] = dt32 * sin_t;
        jac[NAV_N][NAV_PSI] = -(float)v * dt32 * sin_t;
        jac[NAV_N][NAV_DEL] = (float)v * dt32 * sin_t;
        jac[NAV_N][NAV_V] = dt32 * cos_t;
        noise[NAV_V][NAV_V] = f->ride_accel * f->ride_accel * dt32;
    } else {
        f->x[NAV_V] = 0.0f;
        for (int j = 0; j < NAV_STATES; j++) {
            jac[NAV_V][j] = 0.0f;
        }
        if (carried(f, motion)) {
            f->x[NAV_E] = f->x[NAV_E] + (float)f->velocity[0] * dt32;
            f->x[NAV_N] = f->x[NAV_N] + (float)f->velocity[1] * dt32;
            noise[NAV_E][NAV_E] = noise[NAV_N][NAV_N] = f->speed_sigma * f->speed_sigma * dt32;
        } else if (motion == DSP_NAV_STAND) {
            noise[NAV_E][NAV_E] = noise[NAV_N][NAV_N] = f->stand_drift * f->stand_drift * dt32;
        } else if (motion == DSP_NAV_MOVE || motion == DSP_NAV_LOST) {
            // Without a steady GPS velocity a carried helmet, or one with no IMU, only spreads; fixes pull
            // it.
            const float last = (float)f->last_speed;
            const float spread = last > f->move_speed ? last : f->move_speed;
            noise[NAV_E][NAV_E] = noise[NAV_N][NAV_N] = spread * spread * dt32;
        }
    }
    propagate(f, jac, noise);
    if (motion != DSP_NAV_RIDE) {
        clear_row_col(f, NAV_V);
        f->cov[NAV_V][NAV_V] = 1.0f;
        f->speed_known = false;
    }
}

void nav_fuse_gap(nav_fuse_t *f, double gap_s)
{
    if (!f->placed) { return; }
    // Like any turn, a hidden one belongs to the head until the offset hands it over.
    const float turned = f->gap_yaw * (float)gap_s;
    const float hidden = turned * turned;
    f->cov[NAV_PSI][NAV_PSI] = f->cov[NAV_PSI][NAV_PSI] + hidden;
    f->cov[NAV_DEL][NAV_DEL] = f->cov[NAV_DEL][NAV_DEL] + hidden;
    f->cov[NAV_PSI][NAV_DEL] = f->cov[NAV_PSI][NAV_DEL] + hidden;
    f->cov[NAV_DEL][NAV_PSI] = f->cov[NAV_DEL][NAV_PSI] + hidden;
}

void nav_fuse_imu_lost(nav_fuse_t *f)
{
    f->heading_known = false;
    if (f->placed) {
        clear_row_col(f, NAV_PSI);
        f->cov[NAV_PSI][NAV_PSI] = (float)(M_PI * M_PI);
    }
}

static double course_off(double course_deg, double from_deg)
{
    return fabs(nav_py_mod(course_deg - from_deg + 180.0, 360.0) - 180.0);
}

static void steady(nav_fuse_t *f, const nav_fix_t *fix)
{
    // A velocity counts once velocity_fixes fixes in a row agree on the course: a window's fake speeds
    // wander.
    if (f->recent_n == f->recent_max) {
        memmove(f->recent, f->recent + 1, (size_t)(f->recent_max - 1) * sizeof(nav_recent_t));
        f->recent_n--;
    }
    f->recent[f->recent_n++] = (nav_recent_t){.t_s = fix->t_s,
                                              .has_speed = fix->has_speed,
                                              .speed_m_s = fix->speed_m_s,
                                              .has_course = fix->has_course,
                                              .course_deg = fix->course_deg};
    f->has_velocity = false;
    if (f->recent_n < f->recent_max || fix->t_s - f->recent[0].t_s > f->recent_max) { return; }
    for (int i = 0; i < f->recent_n; i++) {
        const nav_recent_t *r = &f->recent[i];
        if (!r->has_speed || !r->has_course || r->speed_m_s < f->steady_speed) { return; }
    }
    double worst = 0.0;
    for (int i = 0; i < f->recent_n; i++) {
        const double off = course_off(f->recent[i].course_deg, fix->course_deg);
        worst = i == 0 || off > worst ? off : worst;
    }
    if (worst > f->steady_deg) { return; }
    const double course = fix->course_deg * DEG;
    f->velocity[0] = fix->speed_m_s * sin(course);
    f->velocity[1] = fix->speed_m_s * cos(course);
    f->has_velocity = true;
    f->velocity_age = 0.0;
}

void nav_fuse_step(nav_fuse_t *f, double length_m)
{
    if (!f->placed) { return; }
    if (!f->heading_known) {
        // Without a heading a step only spreads the place.
        f->cov[NAV_E][NAV_E] = f->cov[NAV_E][NAV_E] + (float)(length_m * length_m);
        f->cov[NAV_N][NAV_N] = f->cov[NAV_N][NAV_N] + (float)(length_m * length_m);
        return;
    }
    const double theta = (double)(f->x[NAV_PSI] - f->x[NAV_DEL]);
    const float sin_t = (float)sin(theta), cos_t = (float)cos(theta);
    const float scale = f->x[NAV_S];
    const float d = scale * (float)length_m;
    f->x[NAV_E] = f->x[NAV_E] + d * sin_t;
    f->x[NAV_N] = f->x[NAV_N] + d * cos_t;
    mat_t jac = {{0}}, noise = {{0}};
    for (int i = 0; i < NAV_STATES; i++) {
        jac[i][i] = 1.0f;
    }
    jac[NAV_E][NAV_PSI] = d * cos_t;
    jac[NAV_E][NAV_DEL] = -d * cos_t;
    jac[NAV_E][NAV_S] = (float)length_m * sin_t;
    jac[NAV_N][NAV_PSI] = -d * sin_t;
    jac[NAV_N][NAV_DEL] = d * sin_t;
    jac[NAV_N][NAV_S] = (float)length_m * cos_t;
    float along = f->step_len_sigma * d;
    along = along * along;
    float across = f->step_dir_sigma * d;
    across = across * across;
    noise[NAV_E][NAV_E] = along * sin_t * sin_t + across * cos_t * cos_t;
    noise[NAV_N][NAV_N] = along * cos_t * cos_t + across * sin_t * sin_t;
    noise[NAV_E][NAV_N] = noise[NAV_N][NAV_E] = (along - across) * sin_t * cos_t;
    noise[NAV_S][NAV_S] = f->scale_rw * f->scale_rw;
    propagate(f, jac, noise);
    f->x[NAV_S] = fminf(fmaxf(f->x[NAV_S], f->scale_min), f->scale_max);
}

static bool reinit(nav_fuse_t *f, double fix_t, double east, double north, float sigma)
{
    int kept = 0;
    for (int i = 0; i < f->rejected_n; i++) {
        if (fix_t - f->rejected[i].t_s <= f->reinit_s) { f->rejected[kept++] = f->rejected[i]; }
    }
    f->rejected_n = kept;
    if (f->rejected_n == NAV_REJECTED_MAX) {
        memmove(f->rejected, f->rejected + 1, (NAV_REJECTED_MAX - 1) * sizeof(nav_rejected_t));
        f->rejected_n--;
    }
    f->rejected[f->rejected_n++] = (nav_rejected_t){.t_s = fix_t, .east_m = east, .north_m = north};
    if (f->rejected_n < f->reinit_count) { return false; }
    // A straight line at a steady speed through the refused fixes: standing still is the line of speed 0.
    const int count = f->rejected_n;
    double sum_t = 0.0, sum_e = 0.0, sum_n = 0.0;
    for (int i = 0; i < count; i++) {
        sum_t += f->rejected[i].t_s;
        sum_e += f->rejected[i].east_m;
        sum_n += f->rejected[i].north_m;
    }
    const double mean_t = sum_t / count, mean_e = sum_e / count, mean_n = sum_n / count;
    double span = 0.0, ve = 0.0, vn = 0.0;
    for (int i = 0; i < count; i++) {
        const nav_rejected_t *r = &f->rejected[i];
        span += (r->t_s - mean_t) * (r->t_s - mean_t);
        ve += (r->t_s - mean_t) * (r->east_m - mean_e);
        vn += (r->t_s - mean_t) * (r->north_m - mean_n);
    }
    if (span > 0) {
        ve = ve / span;
        vn = vn / span;
    } else {
        ve = vn = 0.0;
    }
    double worst = 0.0;
    for (int i = 0; i < count; i++) {
        const nav_rejected_t *r = &f->rejected[i];
        const double off_e = r->east_m - (mean_e + ve * (r->t_s - mean_t));
        const double off_n = r->north_m - (mean_n + vn * (r->t_s - mean_t));
        worst = fmax(worst, sqrt(off_e * off_e + off_n * off_n));
    }
    if (worst > 3.0 * (double)sigma) { return false; }
    const double last_t = f->rejected[count - 1].t_s;
    // The fixes agree among themselves and not with the filter: the filter is the one that is wrong.
    f->x[NAV_E] = (float)(mean_e + ve * (last_t - mean_t)) - f->x[NAV_BE];
    f->x[NAV_N] = (float)(mean_n + vn * (last_t - mean_t)) - f->x[NAV_BN];
    const int places[2] = {NAV_E, NAV_N};
    for (int k = 0; k < 2; k++) {
        clear_row_col(f, places[k]);
        f->cov[places[k]][places[k]] = 4.0f * sigma * sigma;
    }
    const double speed = sqrt(ve * ve + vn * vn);
    if (speed >= f->ride_speed) {
        f->x[NAV_V] = (float)speed;
        f->x[NAV_PSI] = (float)nav_wrap(atan2(ve, vn) + (double)f->x[NAV_DEL]);
        clear_row_col(f, NAV_V);
        f->cov[NAV_V][NAV_V] = 1.0f;
        clear_row_col(f, NAV_PSI);
        f->cov[NAV_PSI][NAV_PSI] =
            (float)((REINIT_COURSE_DEG * DEG) * (REINIT_COURSE_DEG * DEG)) + f->cov[NAV_DEL][NAV_DEL];
        f->heading_known = true;
    }
    f->rejected_n = 0;
    return true;
}

static void move_origin(nav_fuse_t *f, const nav_fix_t *fix)
{
    int32_t lat, lon;
    nav_plane_to_degrees(&f->plane, (double)f->x[NAV_E], (double)f->x[NAV_N], &lat, &lon);
    nav_plane_init(&f->plane, fix->lat_e7, fix->lon_e7);
    double east, north;
    nav_plane_to_plane(&f->plane, lat, lon, &east, &north);
    f->x[NAV_E] = (float)east;
    f->x[NAV_N] = (float)north;
}

static void course(nav_fuse_t *f, const nav_fix_t *fix, dsp_nav_motion_t motion)
{
    const bool moving = motion == DSP_NAV_WALK || motion == DSP_NAV_RUN || motion == DSP_NAV_RIDE;
    if (!fix->has_course || !fix->has_speed || fix->speed_m_s < f->course_min || !moving) { return; }
    const double sigma =
        fmin(fmax((double)f->speed_sigma / fix->speed_m_s, f->course_sigma_min), f->course_sigma_max);
    const double heard = nav_wrap(fix->course_deg * DEG);
    if (!f->heading_known) {
        f->x[NAV_PSI] = (float)nav_wrap(heard + (double)f->x[NAV_DEL]);
        clear_row_col(f, NAV_PSI);
        f->cov[NAV_PSI][NAV_PSI] = (float)(sigma * sigma) + f->cov[NAV_DEL][NAV_DEL];
        f->cov[NAV_PSI][NAV_DEL] = f->cov[NAV_DEL][NAV_PSI] = f->cov[NAV_DEL][NAV_DEL];
        f->heading_known = true;
        return;
    }
    float obs[NAV_STATES] = {0};
    obs[NAV_PSI] = 1.0f;
    obs[NAV_DEL] = -1.0f;
    const float y = (float)nav_wrap(heard - (double)(f->x[NAV_PSI] - f->x[NAV_DEL]));
    const float var = (float)(sigma * sigma);
    float d2;
    update(f, obs, 1, &y, &var, f->gate1, &d2);
    f->x[NAV_PSI] = (float)nav_wrap((double)f->x[NAV_PSI]);
}

static void speed(nav_fuse_t *f, const nav_fix_t *fix, dsp_nav_motion_t motion, bool has_step_speed,
                  double step_speed)
{
    if (!fix->has_speed) { return; }
    float obs[NAV_STATES] = {0};
    const float var = f->speed_sigma * f->speed_sigma;
    float y;
    if (motion == DSP_NAV_RIDE) {
        if (!f->speed_known) {
            // A ride starts from the receiver's speed, never from 0 through the gate.
            f->x[NAV_V] = (float)fix->speed_m_s;
            clear_row_col(f, NAV_V);
            f->cov[NAV_V][NAV_V] = var;
            f->speed_known = true;
            return;
        }
        obs[NAV_V] = 1.0f;
        y = (float)(fix->speed_m_s - (double)f->x[NAV_V]);
    } else if ((motion == DSP_NAV_WALK || motion == DSP_NAV_RUN) && has_step_speed && step_speed != 0.0 &&
               fix->speed_m_s >= f->course_min) {
        // The steps' own speed, scale times length times cadence, against the receiver's Doppler speed.
        obs[NAV_S] = (float)step_speed;
        y = (float)(fix->speed_m_s - (double)f->x[NAV_S] * step_speed);
    } else {
        return;
    }
    float d2;
    update(f, obs, 1, &y, &var, f->gate1, &d2);
    f->x[NAV_S] = fminf(fmaxf(f->x[NAV_S], f->scale_min), f->scale_max);
}

static void altitude(nav_fuse_t *f, const nav_fix_t *fix, float sigma)
{
    if (!fix->has_alt) { return; }
    const float noise = f->alt_factor * sigma;
    if (f->alt_var < 0.0f) {
        f->alt = (float)fix->alt_m;
        f->alt_var = noise * noise;
        return;
    }
    const float gain = f->alt_var / (f->alt_var + noise * noise);
    const float innovation = (float)fix->alt_m - f->alt;
    if (innovation * innovation > f->gate1 * (f->alt_var + noise * noise)) { return; }
    f->alt = f->alt + gain * innovation;
    f->alt_var = (1.0f - gain) * f->alt_var;
}

bool nav_fuse_fix(nav_fuse_t *f, const nav_fix_t *fix, dsp_nav_motion_t motion, bool has_step_speed,
                  double step_speed)
{
    steady(f, fix);
    if (f->rest_s >= f->settle_s && !f->has_velocity && fix->has_speed) {
        // A receiver that reports a wandering speed at rest sits in multipath: its slow error is large too.
        const float s = (float)fix->speed_m_s;
        f->fake_sq = f->fake_sq + f->nis_alpha * (s * s - f->fake_sq);
    }
    const float white = f->white * (float)fix->hdop;
    const float sigma = (white > f->white_min ? white : f->white_min) * sqrtf(f->gps_scale);
    if (!f->placed) {
        start(f, fix, sigma);
        f->has_last_kept = true;
        f->last_kept_s = fix->t_s;
        f->kept += 1;
        altitude(f, fix, sigma);
        return true;
    }
    f->last_hdop = (float)fix->hdop;
    f->last_speed = fix->has_speed ? fix->speed_m_s : 0.0;
    double east, north;
    nav_plane_to_plane(&f->plane, fix->lat_e7, fix->lon_e7, &east, &north);
    if (motion != DSP_NAV_RIDE && motion != DSP_NAV_STILL && fix->has_speed &&
        fix->speed_m_s >= f->ride_speed && f->has_last_kept) {
        // A vehicle moving ahead of RIDE: the place may be as far off as the GPS speed carried it.
        const float reach = (float)(fix->speed_m_s * fmax(fix->t_s - f->last_kept_s, 1.0));
        f->cov[NAV_E][NAV_E] = f->cov[NAV_E][NAV_E] + reach * reach;
        f->cov[NAV_N][NAV_N] = f->cov[NAV_N][NAV_N] + reach * reach;
    }
    if (sqrt(east * east + north * north) > f->origin_m) {
        move_origin(f, fix);
        east = north = 0.0;
    }
    float obs[POS_ROWS * NAV_STATES] = {0};
    obs[NAV_E] = obs[NAV_BE] = 1.0f;
    obs[NAV_STATES + NAV_N] = obs[NAV_STATES + NAV_BN] = 1.0f;
    const float y[POS_ROWS] = {(float)(east - (double)(f->x[NAV_E] + f->x[NAV_BE])),
                               (float)(north - (double)(f->x[NAV_N] + f->x[NAV_BN]))};
    const float var = sigma * sigma;
    const float obs_var[POS_ROWS * POS_ROWS] = {var, 0.0f, 0.0f, var};
    float d2;
    bool kept = update(f, obs, POS_ROWS, y, obs_var, f->gate2, &d2);
    // The GPS's own noise is not known in advance: a sky and a window differ tenfold, so the innovations size
    // it.
    f->nis = f->nis + f->nis_alpha * ((float)fmin((double)d2, NIS_CAP) - f->nis);
    const double scaled = (double)(f->gps_scale * f->nis / 2.0f);
    f->gps_scale = (float)fmin(fmax(scaled, (double)f->nis_scale_min), (double)f->nis_scale_max);
    const double fake = sqrt((double)f->fake_sq) / (double)f->fake_speed;
    f->slow_scale = (float)fmin(fmax((double)f->gps_scale, fake), (double)f->nis_scale_max);
    if (kept) {
        f->rejected_n = 0;
    } else {
        kept = reinit(f, fix->t_s, east, north, sigma);
    }
    if (kept) {
        f->kept += 1;
        f->has_last_kept = true;
        f->last_kept_s = fix->t_s;
    } else {
        f->refused += 1;
    }
    course(f, fix, motion);
    speed(f, fix, motion, has_step_speed, step_speed);
    altitude(f, fix, sigma);
    return kept;
}

void nav_fuse_climb(nav_fuse_t *f, double dt, dsp_nav_motion_t motion)
{
    if (f->alt_var < 0.0f) { return; }
    double rate;
    switch (motion) {
    case DSP_NAV_STILL: rate = 0.0; break;
    case DSP_NAV_STAND: rate = f->climb_stand; break;
    case DSP_NAV_WALK: rate = f->climb_walk; break;
    case DSP_NAV_RUN: rate = f->climb_run; break;
    case DSP_NAV_RIDE: rate = f->climb_ride; break;
    case DSP_NAV_MOVE: rate = f->climb_move; break;
    default: rate = f->climb_lost; break;
    }
    f->alt_var = f->alt_var + (float)(rate * rate * dt);
}

double nav_fuse_accuracy_m(const nav_fuse_t *f)
{
    const double a = f->cov[NAV_E][NAV_E], b = f->cov[NAV_N][NAV_N], c = f->cov[NAV_E][NAV_N];
    const double largest = 0.5 * (a + b) + sqrt(fmax(0.25 * (a - b) * (a - b) + c * c, 0.0));
    double floor = (double)(f->accuracy_floor * f->last_hdop);
    floor = floor * floor * (double)f->slow_scale;
    return (double)R68 * sqrt(fmax(largest, 0.0) + floor);
}

double nav_fuse_alt_accuracy_m(const nav_fuse_t *f)
{
    double floor = (double)(f->alt_factor * f->accuracy_floor * f->last_hdop);
    floor = floor * floor * (double)f->slow_scale;
    return sqrt(fmax((double)f->alt_var, 0.0) + floor);
}

void nav_fuse_degrees(const nav_fuse_t *f, int32_t *lat_e7, int32_t *lon_e7)
{
    nav_plane_to_degrees(&f->plane, (double)f->x[NAV_E], (double)f->x[NAV_N], lat_e7, lon_e7);
}
