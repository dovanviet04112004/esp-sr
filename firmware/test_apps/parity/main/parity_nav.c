#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "dsp_nav.h"
#include "parity.h"

#define US_PER_MS 1000

// Column names of the case's tensors, as srpipe.dsp.nav.emit_golden writes them.
enum { IMU_AX, IMU_AY, IMU_AZ, IMU_GX, IMU_GY, IMU_GZ, IMU_COLS };
enum {
    FIX_LAT,
    FIX_LON,
    FIX_HDOP_E1,
    FIX_SATS,
    FIX_HAS_SPEED,
    FIX_CM_S,
    FIX_HAS_COURSE,
    FIX_DE1,
    FIX_HAS_ALT,
    FIX_DM,
    FIX_COLS
};
enum { DECIDE_HAS_FIX, DECIDE_MOTION, DECIDE_STEPS, DECIDE_FUSED, DECIDE_COLS };
enum { PLACE_LAT, PLACE_LON, PLACE_COLS };
enum {
    FIG_ACCURACY,
    FIG_STILL,
    FIG_COURSE,
    FIG_COURSE_ACC,
    FIG_PITCH,
    FIG_ROLL,
    FIG_AZIMUTH,
    FIG_AZIMUTH_ACC,
    FIG_ALT,
    FIG_ALT_ACC,
    FIGURE_COLS
};
enum { STOP_START, STOP_END, STOP_LAT, STOP_LON, STOP_ACCURACY, STOP_COLS };
enum { OP_IMU, OP_LOST, OP_FIX, OP_GET, OP_AT };

typedef struct {
    gold_tensor_t ops, scales, origin, imu_t, imu, imu_gap, fix_t, fix, lost_t, get_t, finish_t;
    gold_tensor_t decide, place, figures, stops;
} nav_case_t;

static bool load(const void *buf, size_t len, nav_case_t *c)
{
    return parity_tensor(buf, len, "ops", &c->ops) && parity_tensor(buf, len, "scales", &c->scales) &&
           parity_tensor(buf, len, "origin", &c->origin) && parity_tensor(buf, len, "imu_t_ms", &c->imu_t) &&
           parity_tensor(buf, len, "imu", &c->imu) && parity_tensor(buf, len, "imu_gap", &c->imu_gap) &&
           parity_tensor(buf, len, "fix_t_ms", &c->fix_t) && parity_tensor(buf, len, "fix", &c->fix) &&
           parity_tensor(buf, len, "lost_t_ms", &c->lost_t) &&
           parity_tensor(buf, len, "get_t_ms", &c->get_t) &&
           parity_tensor(buf, len, "finish_t_ms", &c->finish_t) &&
           parity_tensor(buf, len, "decide", &c->decide) && parity_tensor(buf, len, "place", &c->place) &&
           parity_tensor(buf, len, "figures", &c->figures) && parity_tensor(buf, len, "stops", &c->stops) &&
           c->ops.dtype == GOLD_U8 && c->imu.dtype == GOLD_I16 && c->imu_gap.dtype == GOLD_U8 &&
           c->fix.dtype == GOLD_I32 && c->imu_t.dtype == GOLD_I32 && c->fix_t.dtype == GOLD_I32 &&
           c->lost_t.dtype == GOLD_I32 && c->get_t.dtype == GOLD_I32 && c->scales.dtype == GOLD_I32 &&
           c->origin.dtype == GOLD_I32 && c->finish_t.dtype == GOLD_I32;
}

static float or_minus_one(float v, bool known)
{
    return known ? v : -1.0f;
}

static void record(const dsp_nav_place_t *p, const int32_t *origin, float *decide, float *place,
                   float *figures)
{
    decide[DECIDE_HAS_FIX] = p->has_fix ? 1.0f : 0.0f;
    decide[DECIDE_MOTION] = (float)p->motion;
    decide[DECIDE_STEPS] = (float)p->steps;
    decide[DECIDE_FUSED] = p->fused ? 1.0f : 0.0f;
    place[PLACE_LAT] = (float)((int64_t)p->lat_e7 - origin[0]);
    place[PLACE_LON] = (float)((int64_t)p->lon_e7 - origin[1]);
    figures[FIG_ACCURACY] = or_minus_one(p->accuracy_m, !isinf(p->accuracy_m));
    figures[FIG_STILL] = p->still_s;
    figures[FIG_COURSE] = p->course_deg;
    figures[FIG_COURSE_ACC] = p->course_acc_deg;
    figures[FIG_PITCH] = p->pitch_deg;
    figures[FIG_ROLL] = p->roll_deg;
    figures[FIG_AZIMUTH] = p->azimuth_deg;
    figures[FIG_AZIMUTH_ACC] = p->azimuth_acc_deg;
    figures[FIG_ALT] = p->alt_m;
    figures[FIG_ALT_ACC] = p->alt_acc_m;
}

static size_t rows(const gold_tensor_t *t)
{
    return t->ndim > 0 ? t->dims[0] : 0;
}

static void take_stops(dsp_nav_t *nav, const int32_t *origin, float *got, size_t cap, size_t *n)
{
    dsp_nav_stop_t stop;
    while (dsp_nav_take_stop(nav, &stop)) {
        if (*n < cap) {
            float *row = got + *n * STOP_COLS;
            row[STOP_START] = (float)(stop.start_us / US_PER_MS);
            row[STOP_END] = (float)(stop.end_us / US_PER_MS);
            row[STOP_LAT] = (float)((int64_t)stop.place.lat_e7 - origin[0]);
            row[STOP_LON] = (float)((int64_t)stop.place.lon_e7 - origin[1]);
            row[STOP_ACCURACY] = or_minus_one(stop.place.accuracy_m, !isinf(stop.place.accuracy_m));
        }
        (*n)++;
    }
}

static bool replay(const nav_case_t *c, float *decide, float *place, float *figures, float *stops,
                   size_t stops_cap, size_t *stops_n)
{
    const int32_t *scales = c->scales.data, *origin = c->origin.data;
    void *mem = malloc(dsp_nav_workspace_bytes());
    dsp_nav_t *nav = NULL;
    if (mem == NULL || dsp_nav_init(&nav, (uint16_t)scales[0], (uint16_t)scales[1], mem,
                                    dsp_nav_workspace_bytes()) != ESP_OK) {
        free(mem);
        return false;
    }
    const uint8_t *ops = c->ops.data;
    const int32_t *imu_t = c->imu_t.data, *fix_t = c->fix_t.data, *lost_t = c->lost_t.data,
                  *get_t = c->get_t.data;
    const int16_t *imu = c->imu.data;
    const uint8_t *gap = c->imu_gap.data;
    const int32_t *fix = c->fix.data;
    size_t at_imu = 0, at_fix = 0, at_lost = 0, at_get = 0;
    bool ok = true;
    for (size_t i = 0; ok && i < rows(&c->ops); i++) {
        dsp_nav_place_t p;
        switch (ops[i]) {
        case OP_IMU:
            ok = at_imu < rows(&c->imu_t);
            if (ok) {
                dsp_nav_feed_imu(nav, (int64_t)imu_t[at_imu] * US_PER_MS, imu + at_imu * IMU_COLS,
                                 imu + at_imu * IMU_COLS + 3, gap[at_imu] != 0);
                at_imu++;
            }
            break;
        case OP_LOST:
            ok = at_lost < rows(&c->lost_t);
            if (ok) { dsp_nav_imu_lost(nav, (int64_t)lost_t[at_lost++] * US_PER_MS); }
            break;
        case OP_FIX: {
            ok = at_fix < rows(&c->fix_t);
            if (!ok) { break; }
            const int32_t *r = fix + at_fix * FIX_COLS;
            const dsp_nav_fix_t f = {.t_us = (int64_t)fix_t[at_fix] * US_PER_MS,
                                     .lat_e7 = r[FIX_LAT],
                                     .lon_e7 = r[FIX_LON],
                                     .hdop_e1 = (uint16_t)r[FIX_HDOP_E1],
                                     .satellites = (uint8_t)r[FIX_SATS],
                                     .has_speed = r[FIX_HAS_SPEED] != 0,
                                     .speed_cm_s = (uint16_t)r[FIX_CM_S],
                                     .has_course = r[FIX_HAS_COURSE] != 0,
                                     .course_de1 = (uint16_t)r[FIX_DE1],
                                     .has_alt = r[FIX_HAS_ALT] != 0,
                                     .alt_dm = r[FIX_DM]};
            dsp_nav_feed_fix(nav, &f);
            at_fix++;
            break;
        }
        case OP_GET:
        case OP_AT:
            ok = at_get < rows(&c->get_t);
            if (!ok) { break; }
            if (ops[i] == OP_GET) {
                dsp_nav_get(nav, (int64_t)get_t[at_get] * US_PER_MS, &p);
            } else {
                ok = dsp_nav_place_at(nav, (int64_t)get_t[at_get] * US_PER_MS, &p);
            }
            if (ok) {
                record(&p, origin, decide + at_get * DECIDE_COLS, place + at_get * PLACE_COLS,
                       figures + at_get * FIGURE_COLS);
                at_get++;
            }
            break;
        default: ok = false;
        }
        take_stops(nav, origin, stops, stops_cap, stops_n);
    }
    if (ok) {
        dsp_nav_finish(nav, (int64_t)((const int32_t *)c->finish_t.data)[0] * US_PER_MS);
        take_stops(nav, origin, stops, stops_cap, stops_n);
    }
    free(mem);
    return ok && at_get == rows(&c->get_t);
}

bool parity_nav(const char *case_name, const void *buf, size_t len)
{
    nav_case_t c;
    if (!load(buf, len, &c)) { return false; }
    const size_t gets = rows(&c.get_t), stops_want = rows(&c.stops);
    const size_t n_decide = gets * DECIDE_COLS, n_place = gets * PLACE_COLS, n_figures = gets * FIGURE_COLS;
    const size_t n_stops = stops_want * STOP_COLS;
    const size_t total = n_decide + n_place + n_figures + n_stops;
    float *want = malloc((total + 1) * sizeof(float));
    float *got = calloc(total + 1, sizeof(float));
    size_t stops_n = 0;
    bool ok = want != NULL && got != NULL && parity_floats(&c.decide, want, n_decide) &&
              parity_floats(&c.place, want + n_decide, n_place) &&
              parity_floats(&c.figures, want + n_decide + n_place, n_figures) &&
              parity_floats(&c.stops, want + n_decide + n_place + n_figures, n_stops) &&
              replay(&c, got, got + n_decide, got + n_decide + n_place, got + n_decide + n_place + n_figures,
                     stops_want, &stops_n);
    if (ok) {
        parity_report("nav", case_name, "decide", want, got, n_decide);
        parity_report("nav", case_name, "place", want + n_decide, got + n_decide, n_place);
        parity_report("nav", case_name, "figures", want + n_decide + n_place, got + n_decide + n_place,
                      n_figures);
        // A stop more or fewer than the reference fails the case on its own.
        const float count_want = (float)stops_want, count_got = (float)stops_n;
        parity_report("nav", case_name, "stop_count", &count_want, &count_got, 1);
        parity_report("nav", case_name, "stops", want + n_decide + n_place + n_figures,
                      got + n_decide + n_place + n_figures, n_stops);
    }
    free(got);
    free(want);
    return ok;
}
