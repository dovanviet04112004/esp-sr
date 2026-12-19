/** A button's edges into presses: one, two in a row, or a hold, with no OS under it (KEHOACH 3.22).
 *  @ctx one context at a time | non-blocking | the caller owns the state and the clock
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    BSP_BOARD_PRESS_NONE = 0,
    BSP_BOARD_PRESS_ONCE,  // let go, and no second press came
    BSP_BOARD_PRESS_TWICE, // told as the second one lands
    BSP_BOARD_PRESS_HOLD,  // told once, while still held
} bsp_board_press_t;

typedef struct {
    uint32_t hold_ms;   // held this long it is a hold
    uint32_t double_ms; // from a release to the next press
    uint32_t edge_ms;   // the last edge, chatter too
    uint32_t down_ms;   // the last press that lasted
    uint32_t up_ms;     // and the last release
    uint8_t presses;    // not yet told
    bool raw_down;      // since edge_ms
    bool down;          // the level once the contacts rest
} bsp_board_presses_t;

/** Start with the button up and nothing to tell.
 *  @ctx any | non-blocking
 */
void bsp_board_press_reset(bsp_board_presses_t *p, uint32_t hold_ms, uint32_t double_ms);

/** Take one edge; down is the level after it.
 *  @ctx isr-safe | non-blocking
 */
void bsp_board_press_edge(bsp_board_presses_t *p, bool down, uint32_t now_ms);

/** What the presses so far amount to, each told once; contact chatter is no press.
 *  @ctx any | non-blocking
 */
bsp_board_press_t bsp_board_press_tell(bsp_board_presses_t *p, uint32_t now_ms);

#ifdef __cplusplus
}
#endif
