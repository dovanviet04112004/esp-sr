#include <stdint.h>
#include <stdlib.h>

#include "parity.h"
#include "svc_vision/quality.h"

enum {
    CFG_DETECTED = 0,
    CFG_DARK,
    CFG_BRIGHT_LEVEL,
    CFG_BRIGHT_SHARE,
    CFG_SHARP,
    CFG_SMALL,
    CFG_EDGE,
    CFG_CUT,
    CONFIG
};
enum { SCORE_BRIGHTNESS = 0, SCORE_BRIGHT, SCORE_SHARPNESS, SCORE_MAIN, SCORE_REASONS, SCORES };
enum { SIDES = 4, CHANNELS = 3 };

bool parity_photo_quality(const char *case_name, const void *buf, size_t len)
{
    gold_tensor_t rgb, boxes, config, scores;
    float cfg[CONFIG], want[SCORES];
    if (!parity_tensor(buf, len, "rgb", &rgb) || !parity_tensor(buf, len, "boxes", &boxes) ||
        !parity_tensor(buf, len, "config", &config) || !parity_tensor(buf, len, "scores", &scores) ||
        rgb.dtype != GOLD_U8 || rgb.ndim != 3 || rgb.dims[2] != CHANNELS || boxes.dims[1] != SIDES ||
        !parity_floats(&config, cfg, CONFIG) || !parity_floats(&scores, want, SCORES)) {
        return false;
    }
    const size_t n = boxes.dims[0];
    const uint16_t height = (uint16_t)rgb.dims[0];
    const uint16_t width = (uint16_t)rgb.dims[1];
    const size_t workspace_bytes = svc_vision_quality_workspace_bytes(width);
    float *corners = malloc((n * SIDES + 1) * sizeof(*corners));
    svc_vision_quality_box_t *held = malloc((n + 1) * sizeof(*held));
    uint8_t *workspace = malloc(workspace_bytes);
    bool ok =
        corners != NULL && held != NULL && workspace != NULL && parity_floats(&boxes, corners, n * SIDES);
    if (ok) {
        for (size_t i = 0; i < n; ++i) {
            held[i] = (svc_vision_quality_box_t){
                .x1 = (uint16_t)corners[i * SIDES],
                .y1 = (uint16_t)corners[i * SIDES + 1],
                .x2 = (uint16_t)corners[i * SIDES + 2],
                .y2 = (uint16_t)corners[i * SIDES + 3],
            };
        }
        const svc_vision_quality_limits_t limits = {
            .dark_mean_max = (uint8_t)cfg[CFG_DARK],
            .bright_level = (uint8_t)cfg[CFG_BRIGHT_LEVEL],
            .bright_share_max_permille = (uint16_t)cfg[CFG_BRIGHT_SHARE],
            .sharp_min = (uint32_t)cfg[CFG_SHARP],
            .small_area_min_permille = (uint16_t)cfg[CFG_SMALL],
            .edge_px = (uint16_t)cfg[CFG_EDGE],
            .cut_area_max_permille = (uint16_t)cfg[CFG_CUT],
        };
        svc_vision_quality_t got = {0};
        ok = svc_vision_quality_check(rgb.data, width, height, held, n, cfg[CFG_DETECTED] != 0.0f, &limits,
                                      workspace, workspace_bytes, &got);
        const float figures[SCORES] = {
            [SCORE_BRIGHTNESS] = got.brightness,      [SCORE_BRIGHT] = got.bright_permille,
            [SCORE_SHARPNESS] = (float)got.sharpness, [SCORE_MAIN] = got.main_permille,
            [SCORE_REASONS] = (float)got.reasons,
        };
        if (ok) { parity_report("photo_quality", case_name, "scores", want, figures, SCORES); }
    }
    free(workspace);
    free(held);
    free(corners);
    return ok;
}
