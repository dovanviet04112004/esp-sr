#include <math.h>
#include <string.h>

#include "gen_sensing.h"
#include "nav_priv.h"

#define ONE 1.0f
#define HALF 0.5f
#define TWO 2.0f
#define G_PER_MG 0.001f
#define SATURATED_COUNTS 32700 // a sample this close to full scale has clipped
#define LEVEL_SIN_MIN 1e-6f

static const float k_axis[3] = GEN_SENSING_NAV_CAMERA_AXIS;
static const float k_image_up[3] = GEN_SENSING_NAV_CAMERA_UP;

static float deg_f(void)
{
    return (float)(M_PI / 180.0);
}

static float dot3(const float *a, const float *b)
{
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

static void cross3(const float *a, const float *b, float *out)
{
    out[0] = a[1] * b[2] - a[2] * b[1];
    out[1] = a[2] * b[0] - a[0] * b[2];
    out[2] = a[0] * b[1] - a[1] * b[0];
}

static float norm3(const float *a)
{
    return sqrtf(dot3(a, a));
}

void nav_att_init(nav_att_t *a, double accel_lsb_per_g, double gyro_lsb_per_dps)
{
    memset(a, 0, sizeof(*a));
    a->dt = (float)(1.0 / GEN_SENSING_NAV_IMU_RATE_HZ);
    a->accel_scale = (float)(1.0 / accel_lsb_per_g);
    a->gyro_scale = (float)(M_PI / 180.0 / gyro_lsb_per_dps);
    a->trust_g = (float)GEN_SENSING_NAV_ATT_ACCEL_TRUST_MG * G_PER_MG;
    a->kp_still = (float)GEN_SENSING_NAV_ATT_KP_STILL;
    a->kp_move = (float)GEN_SENSING_NAV_ATT_KP_MOVE;
    a->ki = (float)GEN_SENSING_NAV_ATT_KI;
    a->still_rate_sd = (float)GEN_SENSING_NAV_ATT_STILL_GYRO_SD_DPS * deg_f();
    a->still_sd_g = (float)GEN_SENSING_NAV_ATT_STILL_MG * G_PER_MG;
    a->window_alpha = a->dt / (float)(GEN_SENSING_NAV_ATT_STILL_WINDOW_MS / 1000.0);
    a->still_samples = (int)rint(GEN_SENSING_NAV_ATT_STILL_S * GEN_SENSING_NAV_IMU_RATE_HZ);
    a->bias_alpha = a->dt / (float)GEN_SENSING_NAV_ATT_BIAS_TAU_S;
    a->bias_max = (float)GEN_SENSING_NAV_ATT_BIAS_MAX_DPS * deg_f();
    a->q[0] = ONE;
    a->mag_mean = ONE;
}

void nav_att_gap(nav_att_t *a)
{
    a->still_count = 0;
}

void nav_att_restart(nav_att_t *a)
{
    a->started = false;
    a->still_count = 0;
}

void nav_att_up(const nav_att_t *a, float up[3])
{
    const float w = a->q[0], x = a->q[1], y = a->q[2], z = a->q[3];
    up[0] = TWO * (x * z - w * y);
    up[1] = TWO * (y * z + w * x);
    up[2] = w * w - x * x - y * y + z * z;
}

static void level(nav_att_t *a, const float measured_up[3])
{
    static const float world_up[3] = {0.0f, 0.0f, 1.0f};
    float axis[3];
    cross3(measured_up, world_up, axis);
    const float sin_angle = norm3(axis);
    const float cos_angle = measured_up[2];
    if (sin_angle < LEVEL_SIN_MIN) {
        a->q[0] = cos_angle > 0.0f ? ONE : 0.0f;
        a->q[1] = cos_angle > 0.0f ? 0.0f : ONE;
        a->q[2] = a->q[3] = 0.0f;
        return;
    }
    const float angle = (float)atan2((double)sin_angle, (double)cos_angle);
    const float half_sin = (float)sin((double)(angle * HALF)) / sin_angle;
    a->q[0] = (float)cos((double)(angle * HALF));
    a->q[1] = axis[0] * half_sin;
    a->q[2] = axis[1] * half_sin;
    a->q[3] = axis[2] * half_sin;
}

static void turn(nav_att_t *a, const float r[3])
{
    const float w = a->q[0], x = a->q[1], y = a->q[2], z = a->q[3];
    const float h = HALF * a->dt;
    const float q[4] = {
        w - h * (x * r[0] + y * r[1] + z * r[2]),
        x + h * (w * r[0] + y * r[2] - z * r[1]),
        y + h * (w * r[1] - x * r[2] + z * r[0]),
        z + h * (w * r[2] + x * r[1] - y * r[0]),
    };
    const float n = sqrtf(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    for (int i = 0; i < 4; i++) {
        a->q[i] = q[i] / n;
    }
}

static int abs_max3(const int16_t *v)
{
    int top = 0;
    for (int i = 0; i < 3; i++) {
        const int m = v[i] < 0 ? -v[i] : v[i];
        top = m > top ? m : top;
    }
    return top;
}

void nav_att_step(nav_att_t *a, const int16_t accel_counts[3], const int16_t gyro_counts[3],
                  nav_att_out_t *out)
{
    const bool gyro_clipped = abs_max3(gyro_counts) >= SATURATED_COUNTS;
    const bool saturated = gyro_clipped || abs_max3(accel_counts) >= SATURATED_COUNTS;
    float accel[3], rate_raw[3], unit[3], up[3];
    for (int i = 0; i < 3; i++) {
        accel[i] = (float)accel_counts[i] * a->accel_scale;
        rate_raw[i] = (float)gyro_counts[i] * a->gyro_scale;
    }
    const float magnitude = norm3(accel);
    if (!a->started) {
        if (magnitude > 0.0f) {
            for (int i = 0; i < 3; i++) {
                unit[i] = accel[i] / magnitude;
            }
            level(a, unit);
        }
        a->mag_mean = magnitude;
        memcpy(a->rate_mean, rate_raw, sizeof(rate_raw));
        a->started = true;
    }
    const float offset = magnitude - a->mag_mean;
    a->mag_mean = a->mag_mean + a->window_alpha * offset;
    a->mag_var = a->mag_var + a->window_alpha * (offset * offset - a->mag_var);
    float drift[3];
    for (int i = 0; i < 3; i++) {
        drift[i] = rate_raw[i] - a->rate_mean[i];
    }
    for (int i = 0; i < 3; i++) {
        a->rate_mean[i] = a->rate_mean[i] + a->window_alpha * drift[i];
    }
    a->rate_var = a->rate_var + a->window_alpha * (dot3(drift, drift) - a->rate_var);
    // The spread, not the size: the chip's own bias is a steady part of every reading (KEHOACH 3.20).
    const bool quiet = !saturated && sqrtf(a->rate_var) < a->still_rate_sd &&
                       sqrtf(a->mag_var) < a->still_sd_g && norm3(rate_raw) < a->bias_max;
    a->still_count = quiet ? a->still_count + 1 : 0;
    const bool still = a->still_count >= a->still_samples;
    float error[3] = {0.0f, 0.0f, 0.0f};
    if (!saturated && magnitude > 0.0f && fabsf(magnitude - ONE) < a->trust_g) {
        for (int i = 0; i < 3; i++) {
            unit[i] = accel[i] / magnitude;
        }
        nav_att_up(a, up);
        cross3(unit, up, error);
    }
    if (still && a->still_count == a->still_samples) {
        memcpy(a->bias, a->rate_mean, sizeof(a->bias));
    } else if (still) {
        for (int i = 0; i < 3; i++) {
            a->bias[i] = a->bias[i] + a->bias_alpha * (rate_raw[i] - a->bias[i]);
        }
    } else {
        const float k = a->ki * a->dt;
        for (int i = 0; i < 3; i++) {
            a->bias[i] = a->bias[i] - k * error[i];
        }
    }
    for (int i = 0; i < 3; i++) {
        a->bias[i] = fminf(fmaxf(a->bias[i], -a->bias_max), a->bias_max);
    }
    const float gain = still ? a->kp_still : a->kp_move;
    float r[3];
    for (int i = 0; i < 3; i++) {
        r[i] = rate_raw[i] - a->bias[i] + gain * error[i];
    }
    turn(a, r);
    nav_att_up(a, up);
    float true_rate[3], swing[3];
    for (int i = 0; i < 3; i++) {
        true_rate[i] = rate_raw[i] - a->bias[i];
    }
    const float about_up = dot3(true_rate, up);
    for (int i = 0; i < 3; i++) {
        swing[i] = true_rate[i] - about_up * up[i];
    }
    memcpy(out->up, up, sizeof(up));
    out->vertical_g = saturated ? 0.0f : dot3(accel, up) - ONE;
    out->yaw_rad = -about_up * a->dt;
    out->swing_dps = norm3(swing) / deg_f();
    out->still = still;
    out->saturated = saturated;
    out->gyro_clipped = gyro_clipped;
}

void nav_camera_angles(const float up[3], float *pitch_deg, float *roll_deg)
{
    const float d = dot3(k_axis, up);
    const float clipped = fminf(fmaxf(d, -ONE), ONE);
    *pitch_deg = (float)asin((double)clipped) / deg_f();
    float level_up[3], side[3];
    const float along = dot3(up, k_axis);
    for (int i = 0; i < 3; i++) {
        level_up[i] = up[i] - along * k_axis[i];
    }
    cross3(k_image_up, level_up, side);
    *roll_deg = (float)atan2((double)dot3(side, k_axis), (double)dot3(k_image_up, level_up)) / deg_f();
}
