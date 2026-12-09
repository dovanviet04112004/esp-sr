#include "svc_vision/quality.h"

enum {
    SIDE_MIN = 3,
    PIXELS_MAX = 1 << 20,
    WIDTH_MAX = 4096,
    ROWS = 3,
    CHANNELS = 3,
    PERMILLE = 1000,
    LUMA_R = 77,
    LUMA_G = 150,
    LUMA_B = 29,
    LUMA_SHIFT = 8,
};

static inline uint8_t luma_of(const uint8_t *pixel)
{
    return (uint8_t)((LUMA_R * pixel[0] + LUMA_G * pixel[1] + LUMA_B * pixel[2] + (1u << (LUMA_SHIFT - 1))) >>
                     LUMA_SHIFT);
}

static uint16_t rounded_permille(uint64_t part, uint64_t whole)
{
    return (uint16_t)((2u * PERMILLE * part + whole) / (2u * whole));
}

size_t svc_vision_quality_workspace_bytes(uint16_t width)
{
    return (size_t)ROWS * width;
}

static void judge_boxes(const svc_vision_quality_box_t *boxes, size_t n_boxes, uint16_t width,
                        uint16_t height, const svc_vision_quality_limits_t *limits, svc_vision_quality_t *out)
{
    const uint64_t pixels = (uint64_t)width * height;
    if (n_boxes == 0) {
        out->reasons |= SVC_VISION_QUALITY_NOTHING;
        return;
    }
    size_t main = 0;
    uint64_t area = 0;
    for (size_t i = 0; i < n_boxes; ++i) {
        const int32_t w = (int32_t)boxes[i].x2 - boxes[i].x1;
        const int32_t h = (int32_t)boxes[i].y2 - boxes[i].y1;
        const uint64_t own = (uint64_t)(w > 0 ? w : 0) * (uint64_t)(h > 0 ? h : 0);
        if (i == 0 || own > area) {
            main = i;
            area = own;
        }
    }
    const svc_vision_quality_box_t *box = &boxes[main];
    const int32_t edge = limits->edge_px;
    const bool touches = box->x1 <= edge || box->y1 <= edge || box->x2 >= (int32_t)width - edge ||
                         box->y2 >= (int32_t)height - edge;
    out->main_permille = (int16_t)rounded_permille(area, pixels);
    if (area * PERMILLE < (uint64_t)limits->small_area_min_permille * pixels) {
        out->reasons |= SVC_VISION_QUALITY_SMALL;
    }
    if (touches && area * PERMILLE < (uint64_t)limits->cut_area_max_permille * pixels) {
        out->reasons |= SVC_VISION_QUALITY_CUT;
    }
}

bool svc_vision_quality_check(const uint8_t *rgb, uint16_t width, uint16_t height,
                              const svc_vision_quality_box_t *boxes, size_t n_boxes, bool detected,
                              const svc_vision_quality_limits_t *limits, uint8_t *workspace,
                              size_t workspace_bytes, svc_vision_quality_t *out)
{
    const uint64_t pixels = (uint64_t)width * height;
    if (rgb == NULL || limits == NULL || workspace == NULL || out == NULL || (n_boxes > 0 && boxes == NULL) ||
        width < SIDE_MIN || height < SIDE_MIN || width > WIDTH_MAX || pixels > PIXELS_MAX ||
        workspace_bytes < svc_vision_quality_workspace_bytes(width)) {
        return false;
    }
    uint64_t total = 0;
    uint64_t bright = 0;
    int64_t sum = 0;
    int64_t squares = 0;
    for (uint32_t y = 0; y < height; ++y) {
        uint8_t *row = workspace + (size_t)(y % ROWS) * width;
        const uint8_t *src = rgb + (size_t)y * width * CHANNELS;
        // A row's sums fit 32 bits up to WIDTH_MAX (1020^2 * 4096 < 2^32): 64-bit adds a pixel cost time.
        // here.
        uint32_t row_total = 0;
        uint32_t row_bright = 0;
        for (uint32_t x = 0; x < width; ++x) {
            const uint8_t luma = luma_of(src + (size_t)x * CHANNELS);
            row[x] = luma;
            row_total += luma;
            row_bright += luma >= limits->bright_level;
        }
        total += row_total;
        bright += row_bright;
        if (y < ROWS - 1) { continue; }
        const uint8_t *up = workspace + (size_t)((y - 2) % ROWS) * width;
        const uint8_t *mid = workspace + (size_t)((y - 1) % ROWS) * width;
        int32_t row_sum = 0;
        uint32_t row_squares = 0;
        for (uint32_t x = 1; x + 1 < width; ++x) {
            const int32_t lap = 4 * (int32_t)mid[x] - up[x] - row[x] - mid[x - 1] - mid[x + 1];
            row_sum += lap;
            row_squares += (uint32_t)(lap * lap);
        }
        sum += row_sum;
        squares += row_squares;
    }
    // Inside int64 while pixels stay under PIXELS_MAX; the numerator is never negative.
    const int64_t m = (int64_t)(width - 2) * (height - 2);
    *out = (svc_vision_quality_t){
        .brightness = (uint8_t)((2u * total + pixels) / (2u * pixels)),
        .bright_permille = rounded_permille(bright, pixels),
        .sharpness = (uint32_t)((m * squares - sum * sum) / (m * m)),
        .main_permille = -1,
        .reasons = 0,
    };
    const bool dark = total < (uint64_t)limits->dark_mean_max * pixels;
    if (dark) { out->reasons |= SVC_VISION_QUALITY_DARK; }
    if (bright * PERMILLE > (uint64_t)limits->bright_share_max_permille * pixels) {
        out->reasons |= SVC_VISION_QUALITY_BRIGHT;
    }
    if (!dark && out->sharpness < limits->sharp_min) { out->reasons |= SVC_VISION_QUALITY_BLURRY; }
    if (detected) { judge_boxes(boxes, n_boxes, width, height, limits, out); }
    return true;
}
