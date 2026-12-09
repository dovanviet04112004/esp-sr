/** The check of a picture just taken: luma, blown share, sharpness and three rules on detect's boxes, all in
 * integers so that srpipe.tasks.detect.postproc.quality gives the same numbers (KEHOACH 3.19).
 *  @ctx any | non-blocking | pure: the caller owns every buffer
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    SVC_VISION_QUALITY_DARK = 1u << 0,
    SVC_VISION_QUALITY_BRIGHT = 1u << 1,
    SVC_VISION_QUALITY_BLURRY = 1u << 2,
    SVC_VISION_QUALITY_NOTHING = 1u << 3,
    SVC_VISION_QUALITY_SMALL = 1u << 4,
    SVC_VISION_QUALITY_CUT = 1u << 5,
} svc_vision_quality_reason_t;

typedef struct {
    uint8_t dark_mean_max;              // mean luma under this: DARK
    uint8_t bright_level;               // luma from this up counts as blown
    uint16_t bright_share_max_permille; // blown share over this: BRIGHT
    uint32_t sharp_min;                 // sharpness under this, not DARK: BLURRY
    uint16_t small_area_min_permille;   // biggest box under this share: SMALL
    uint16_t edge_px;                   // a box this close to a border touches it
    uint16_t cut_area_max_permille;     // touching and under this share: CUT
} svc_vision_quality_limits_t;

typedef struct {
    uint16_t x1, y1, x2, y2; // in the picture's pixels
} svc_vision_quality_box_t;

typedef struct {
    uint8_t brightness;       // mean luma, rounded
    uint16_t bright_permille; // pixels at bright_level or over, rounded
    uint32_t sharpness;       // variance of the 4-neighbour Laplacian
    int16_t main_permille;    // the biggest box's share; -1 without one
    uint32_t reasons;         // svc_vision_quality_reason_t bits
} svc_vision_quality_t;

/** Workspace the check needs for a picture this wide: three rows of luma.
 *  @ctx any | non-blocking
 */
size_t svc_vision_quality_workspace_bytes(uint16_t width);

/** Score an RGB888 picture, top row first, and detect's boxes in its pixels; detected says detect ran.
 *  @ctx any | non-blocking, one pass over the picture | workspace from svc_vision_quality_workspace_bytes
 *  @ret false for sides under 3, a width over 4096, over 1 << 20 pixels, a short workspace or a missing
 * buffer
 */
bool svc_vision_quality_check(const uint8_t *rgb, uint16_t width, uint16_t height,
                              const svc_vision_quality_box_t *boxes, size_t n_boxes, bool detected,
                              const svc_vision_quality_limits_t *limits, uint8_t *workspace,
                              size_t workspace_bytes, svc_vision_quality_t *out);

#ifdef __cplusplus
}
#endif
