#include <assert.h>
#include <stdio.h>

#include "bsp_board/press.h"
#include "gen_journal.h"

#define HOLD_MS GEN_JOURNAL_BUTTON_LONG_MS
#define DOUBLE_MS GEN_JOURNAL_BUTTON_DOUBLE_MS
#define TAP_MS 80   // a quick press of a finger
#define POLL_MS 100 // dieu_task's round

static bsp_board_presses_t s_button;

static void press(uint32_t at_ms, uint32_t held_ms)
{
    bsp_board_press_edge(&s_button, true, at_ms);
    bsp_board_press_edge(&s_button, false, at_ms + held_ms);
}

// The contacts close and open a few times, then rest, at both ends of the press.
static void rough_press(uint32_t at_ms, uint32_t held_ms)
{
    for (uint32_t i = 0; i < 3; i++) {
        bsp_board_press_edge(&s_button, true, at_ms + 2 * i);
        bsp_board_press_edge(&s_button, false, at_ms + 2 * i + 1);
    }
    bsp_board_press_edge(&s_button, true, at_ms + 6);
    for (uint32_t i = 0; i < 3; i++) {
        bsp_board_press_edge(&s_button, false, at_ms + held_ms + 2 * i);
        bsp_board_press_edge(&s_button, true, at_ms + held_ms + 2 * i + 1);
    }
    bsp_board_press_edge(&s_button, false, at_ms + held_ms + 6);
}

static void expect(bsp_board_press_t want, uint32_t from_ms, uint32_t to_ms)
{
    uint32_t told = 0;
    for (uint32_t now = from_ms; now <= to_ms; now += POLL_MS) {
        const bsp_board_press_t got = bsp_board_press_tell(&s_button, now);
        assert(got == BSP_BOARD_PRESS_NONE || got == want);
        told += got != BSP_BOARD_PRESS_NONE;
    }
    assert(told == (want != BSP_BOARD_PRESS_NONE));
}

static void test_one_press_is_told_once_no_second_comes(void)
{
    bsp_board_press_reset(&s_button, HOLD_MS, DOUBLE_MS);
    press(1000, TAP_MS);
    assert(bsp_board_press_tell(&s_button, 1000 + TAP_MS + DOUBLE_MS) == BSP_BOARD_PRESS_NONE);
    expect(BSP_BOARD_PRESS_ONCE, 1000 + TAP_MS + DOUBLE_MS + 1, 5000);
}

static void test_two_presses_are_told_as_the_second_lands(void)
{
    bsp_board_press_reset(&s_button, HOLD_MS, DOUBLE_MS);
    press(1000, TAP_MS);
    bsp_board_press_edge(&s_button, true, 1300);
    assert(bsp_board_press_tell(&s_button, 1330) == BSP_BOARD_PRESS_TWICE);
    bsp_board_press_edge(&s_button, false, 1400);
    expect(BSP_BOARD_PRESS_NONE, 1430, 5000);
}

static void test_two_quick_presses_between_polls_are_still_two(void)
{
    bsp_board_press_reset(&s_button, HOLD_MS, DOUBLE_MS);
    press(1000, 40);
    press(1070, 40);
    expect(BSP_BOARD_PRESS_TWICE, 1150, 5000);
}

static void test_a_hold_is_told_while_held_and_its_release_is_nothing(void)
{
    bsp_board_press_reset(&s_button, HOLD_MS, DOUBLE_MS);
    bsp_board_press_edge(&s_button, true, 1000);
    expect(BSP_BOARD_PRESS_NONE, 1050, 1000 + HOLD_MS - 1);
    assert(bsp_board_press_tell(&s_button, 1000 + HOLD_MS) == BSP_BOARD_PRESS_HOLD);
    bsp_board_press_edge(&s_button, false, 4000);
    expect(BSP_BOARD_PRESS_NONE, 4030, 8000);
}

static void test_chatter_makes_no_press_and_adds_none(void)
{
    bsp_board_press_reset(&s_button, HOLD_MS, DOUBLE_MS);
    press(1000, 5);
    expect(BSP_BOARD_PRESS_NONE, 1030, 3000);
    rough_press(4000, TAP_MS);
    expect(BSP_BOARD_PRESS_ONCE, 4150, 7000);
    rough_press(8000, TAP_MS);
    rough_press(8250, TAP_MS);
    expect(BSP_BOARD_PRESS_TWICE, 8360, 12000);
}

static void test_the_clock_wrapping_changes_nothing(void)
{
    bsp_board_press_reset(&s_button, HOLD_MS, DOUBLE_MS);
    const uint32_t at = UINT32_MAX - 40;
    press(at, TAP_MS);
    assert(bsp_board_press_tell(&s_button, at + 120) == BSP_BOARD_PRESS_NONE);
    assert(bsp_board_press_tell(&s_button, at + TAP_MS + DOUBLE_MS + 1) == BSP_BOARD_PRESS_ONCE);
}

static void test_negative_control_presses_far_apart_are_not_two(void)
{
    bsp_board_press_reset(&s_button, HOLD_MS, DOUBLE_MS);
    press(1000, TAP_MS);
    press(1000 + TAP_MS + DOUBLE_MS + 1, TAP_MS);
    expect(BSP_BOARD_PRESS_ONCE, 1700, 6000);
    bsp_board_press_reset(&s_button, HOLD_MS, DOUBLE_MS);
    press(1000, TAP_MS);
    press(1000 + TAP_MS + DOUBLE_MS, TAP_MS);
    expect(BSP_BOARD_PRESS_TWICE, 1700, 6000);
}

int main(void)
{
    test_one_press_is_told_once_no_second_comes();
    test_two_presses_are_told_as_the_second_lands();
    test_two_quick_presses_between_polls_are_still_two();
    test_a_hold_is_told_while_held_and_its_release_is_nothing();
    test_chatter_makes_no_press_and_adds_none();
    test_the_clock_wrapping_changes_nothing();
    test_negative_control_presses_far_apart_are_not_two();
    puts("button presses: all passed");
    return 0;
}
