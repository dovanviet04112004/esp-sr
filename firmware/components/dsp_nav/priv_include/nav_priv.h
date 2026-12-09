/** dsp_nav's parts, each the C of its file in ml/src/srpipe/dsp/nav: attitude, steps and motion state, the
 * EKF, and the chain that runs them a set lag behind. float where srpipe.dsp.nav keeps float32, double
 * where it keeps Python floats, every step in the same order, so the goldens of contracts/golden/nav match
 * (KEHOACH 3.20).
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "dsp_nav.h"
#include "gen_sensing.h"

#define NAV_STATES 9
#define NAV_E 0
#define NAV_N 1
#define NAV_PSI 2
#define NAV_DEL 3
#define NAV_S 4
#define NAV_V 5
#define NAV_BPSI 6
#define NAV_BE 7
#define NAV_BN 8

#define NAV_STEPS_MAX 16    // steps one sample or one gap can give
#define NAV_CONFIRM_MAX 8   // nav.steps.confirm at most
#define NAV_MOTION_FIXES 32 // fixes the motion state keeps: ~12 at 1 Hz
#define NAV_RECENT_MAX 8    // nav.fuse.velocity_fixes at most
#define NAV_REJECTED_MAX 32 // refused fixes within nav.fuse.reinit_s
#define NAV_EVENTS_MAX 128  // lag's worst: 30 ticks, 16 steps, 4 fixes, 60 gaps
#define NAV_HISTORY_MAX (GEN_SENSING_NAV_FUSE_HISTORY_S * 1000 / GEN_SENSING_NAV_TICK_MS + 1)
#define NAV_STOPS_MAX 8       // closed stops not yet taken
#define NAV_UPDATE_ROWS_MAX 2 // rows of one measurement: east, north

double nav_py_mod(double x, double y);
double nav_wrap(double angle);

typedef struct {
    float dt;
    float accel_scale;
    float gyro_scale;
    float trust_g;
    float kp_still;
    float kp_move;
    float ki;
    float still_rate_sd;
    float still_sd_g;
    float window_alpha;
    int still_samples;
    float bias_alpha;
    float bias_max;
    float q[4];
    float bias[3];
    float mag_mean;
    float mag_var;
    float rate_mean[3];
    float rate_var;
    int still_count;
    bool started;
} nav_att_t;

typedef struct {
    float up[3];
    float vertical_g;
    float yaw_rad;
    float swing_dps;
    bool still;
    bool saturated;
    bool gyro_clipped;
} nav_att_out_t;

void nav_att_init(nav_att_t *a, double accel_lsb_per_g, double gyro_lsb_per_dps);
void nav_att_gap(nav_att_t *a);
void nav_att_restart(nav_att_t *a);
void nav_att_step(nav_att_t *a, const int16_t accel[3], const int16_t gyro[3], nav_att_out_t *out);
void nav_att_up(const nav_att_t *a, float up[3]);
void nav_camera_angles(const float up[3], float *pitch_deg, float *roll_deg);

typedef struct {
    double t_s;
    double length_m;
    double cadence_hz;
} nav_step_t;

typedef struct {
    double dt;
    float alpha_low;
    float alpha_high;
    float peak_min;
    float peak_share;
    float valley;
    double interval_min;
    double interval_max;
    float nod_max;
    float rough_max;
    float alpha_rough;
    int confirm;
    double cv_max;
    double len_base;
    double len_per_hz;
    float rough_sq;
    float last1;
    float last2;
    bool restart;
    float slow;
    float low1;
    float low2;
    float prev;
    bool rising;
    double peak_t;
    float peak;
    bool seeking_valley;
    float swing_sq;
    float bounce_sq;
    int cycle_n;
    float height;
    double chain[NAV_CONFIRM_MAX];
    int chain_n;
    bool gait;
    double last_step_t;
    double cadence;
} nav_steps_t;

void nav_steps_init(nav_steps_t *s);
void nav_steps_reset(nav_steps_t *s);
int nav_steps_step(nav_steps_t *s, double t_s, float vertical_g, float swing_dps, bool saturated,
                   nav_step_t *found);
int nav_steps_gap(nav_steps_t *s, double t_s, nav_step_t *found);
double nav_steps_gait_gap(const nav_steps_t *s);

typedef struct {
    double t_s;
    double east_m;
    double north_m;
    bool has_speed;
    double speed_m_s;
    bool has_course;
    double course_deg;
} nav_fix_view_t;

typedef struct {
    double run_hz;
    double stand_s;
    double ride_speed;
    double ride_s;
    double ride_share;
    double ride_course;
    double stride_max;
    double ride_end_s;
    double move_m;
    double move_s;
    double move_speed;
    int steady_fixes;
    double keep_s;
    dsp_nav_motion_t state;
    nav_fix_view_t fixes[NAV_MOTION_FIXES];
    int fixes_n;
    bool has_slow;
    double slow_since;
} nav_motion_t;

void nav_motion_init(nav_motion_t *m);
void nav_motion_resume(nav_motion_t *m);
void nav_motion_add_fix(nav_motion_t *m, const nav_fix_view_t *fix);
dsp_nav_motion_t nav_motion_tick(nav_motion_t *m, double t_s, const nav_steps_t *steps, bool still);

typedef struct {
    double lat0;
    double lon0;
    double m_per_deg_n;
    double m_per_deg_e;
} nav_plane_t;

void nav_plane_init(nav_plane_t *p, int32_t lat_e7, int32_t lon_e7);
void nav_plane_to_plane(const nav_plane_t *p, int32_t lat_e7, int32_t lon_e7, double *east_m,
                        double *north_m);
void nav_plane_to_degrees(const nav_plane_t *p, double east_m, double north_m, int32_t *lat_e7,
                          int32_t *lon_e7);

typedef struct {
    double t_s;
    int32_t lat_e7;
    int32_t lon_e7;
    double hdop;
    int satellites;
    bool has_speed;
    double speed_m_s;
    bool has_course;
    double course_deg;
    bool has_alt;
    double alt_m;
} nav_fix_t;

typedef struct {
    double t_s;
    bool has_speed;
    double speed_m_s;
    bool has_course;
    double course_deg;
} nav_recent_t;

typedef struct {
    double t_s;
    double east_m;
    double north_m;
} nav_rejected_t;

typedef struct {
    float hp[NAV_UPDATE_ROWS_MAX * NAV_STATES];
    float innov[NAV_UPDATE_ROWS_MAX * NAV_UPDATE_ROWS_MAX];
    float inv[NAV_UPDATE_ROWS_MAX * NAV_UPDATE_ROWS_MAX];
    float pht[NAV_STATES * NAV_UPDATE_ROWS_MAX];
    float gain[NAV_STATES * NAV_UPDATE_ROWS_MAX];
    float kr[NAV_STATES * NAV_UPDATE_ROWS_MAX];
    float keep[NAV_STATES][NAV_STATES];
    float left[NAV_STATES][NAV_STATES];
    float full[NAV_STATES][NAV_STATES];
    float spread[NAV_STATES][NAV_STATES];
} nav_update_scratch_t;

typedef struct {
    float step_len_sigma;
    float step_dir_sigma;
    float scale_rw;
    float nis_alpha;
    float nis_scale_min;
    float nis_scale_max;
    float fake_speed;
    double steady_deg;
    double steady_speed;
    double velocity_s;
    double settle_s;
    float gap_yaw;
    float clip_yaw;
    double ride_speed;
    float yaw_rw;
    float yaw_bias_rw;
    float yaw_bias_sigma0;
    float yaw_bias_still;
    double head_tau;
    float head_sigma;
    float ride_accel;
    float move_speed;
    float accuracy_floor;
    float last_hdop;
    double last_speed;
    float stand_drift;
    double bias_tau;
    float bias_sigma;
    float white;
    float white_min;
    double course_min;
    float speed_sigma;
    double course_sigma_min;
    double course_sigma_max;
    float gate2;
    float gate1;
    int reinit_count;
    double reinit_s;
    double origin_m;
    float alt_factor;
    double climb_stand;
    double climb_walk;
    double climb_run;
    double climb_ride;
    double climb_move;
    double climb_lost;
    float scale_min;
    float scale_max;
    float x[NAV_STATES];
    float cov[NAV_STATES][NAV_STATES];
    bool placed;
    nav_plane_t plane;
    bool heading_known;
    bool has_last_kept;
    double last_kept_s;
    nav_rejected_t rejected[NAV_REJECTED_MAX];
    int rejected_n;
    uint32_t kept;
    uint32_t refused;
    float alt;
    float alt_var;
    float nis;
    bool speed_known;
    float gps_scale;
    float fake_sq;
    float slow_scale;
    double rest_s;
    nav_recent_t recent[NAV_RECENT_MAX];
    int recent_n;
    int recent_max;
    bool has_velocity;
    double velocity[2];
    double velocity_age;
    nav_update_scratch_t *scratch; // the update's matrices, off the task stack
} nav_fuse_t;

void nav_fuse_init(nav_fuse_t *f);
void nav_fuse_tick(nav_fuse_t *f, double dt, double dpsi, dsp_nav_motion_t motion, int clipped,
                   bool stepping);
void nav_fuse_gap(nav_fuse_t *f, double gap_s);
void nav_fuse_imu_lost(nav_fuse_t *f);
void nav_fuse_step(nav_fuse_t *f, double length_m);
bool nav_fuse_fix(nav_fuse_t *f, const nav_fix_t *fix, dsp_nav_motion_t motion, bool has_step_speed,
                  double step_speed);
void nav_fuse_climb(nav_fuse_t *f, double dt, dsp_nav_motion_t motion);
double nav_fuse_accuracy_m(const nav_fuse_t *f);
double nav_fuse_alt_accuracy_m(const nav_fuse_t *f);
void nav_fuse_degrees(const nav_fuse_t *f, int32_t *lat_e7, int32_t *lon_e7);
