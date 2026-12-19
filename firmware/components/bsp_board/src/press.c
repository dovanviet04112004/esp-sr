#include "bsp_board/press.h"

#define BOUNCE_MS 20 // contacts are quiet this long after a press

void bsp_board_press_reset(bsp_board_presses_t *p, uint32_t hold_ms, uint32_t double_ms)
{
    *p = (bsp_board_presses_t){.hold_ms = hold_ms, .double_ms = double_ms};
}

static void settle(bsp_board_presses_t *p, uint32_t now_ms)
{
    if (p->raw_down == p->down || now_ms - p->edge_ms < BOUNCE_MS) { return; }
    p->down = p->raw_down;
    if (!p->down) {
        p->up_ms = p->edge_ms;
        return;
    }
    // Two presses far apart that nobody asked about in between are one: the older came to nothing.
    const bool second = p->presses > 0 && p->edge_ms - p->up_ms <= p->double_ms;
    p->presses = second ? 2 : 1;
    p->down_ms = p->edge_ms;
}

void bsp_board_press_edge(bsp_board_presses_t *p, bool down, uint32_t now_ms)
{
    settle(p, now_ms);
    p->raw_down = down;
    p->edge_ms = now_ms;
}

bsp_board_press_t bsp_board_press_tell(bsp_board_presses_t *p, uint32_t now_ms)
{
    settle(p, now_ms);
    if (p->presses == 0) { return BSP_BOARD_PRESS_NONE; }
    bsp_board_press_t told = BSP_BOARD_PRESS_NONE;
    if (p->presses > 1) {
        told = BSP_BOARD_PRESS_TWICE;
    } else if ((p->down ? now_ms : p->up_ms) - p->down_ms >= p->hold_ms) {
        told = BSP_BOARD_PRESS_HOLD;
    } else if (!p->down && !p->raw_down && now_ms - p->up_ms > p->double_ms) {
        told = BSP_BOARD_PRESS_ONCE;
    }
    if (told != BSP_BOARD_PRESS_NONE) { p->presses = 0; }
    return told;
}
