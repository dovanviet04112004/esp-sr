#include "bsp_board.h"

#include <stdatomic.h>

#include "app_config.h"
#include "driver/gpio.h"
#include "esp_timer.h"

#ifdef APP_AMP_SD_GPIO
#define AMP_QUIET_GPIO APP_AMP_SD_GPIO
#else
// No shutdown pin and the microphone's clocks running: a floating DIN comes out of the speaker as noise.
#define AMP_QUIET_GPIO APP_I2S_DOUT_GPIO
#endif

#define US_PER_MS 1000
#define BOUNCE_MS 20 // a press lasts longer than its contacts chatter

#define LIT_BY_STREAM 1u
#define LIT_BY_CAMERA 2u
#define LIT_BY_NOTE 4u

static atomic_uint s_lit_by;
static atomic_uint s_down_ms, s_up_ms; // on_button's: first fall, last rise; 0 none
static bool s_held_told;

static void light(unsigned reason, bool on)
{
    const unsigned lit =
        on ? atomic_fetch_or(&s_lit_by, reason) | reason : atomic_fetch_and(&s_lit_by, ~reason) & ~reason;
    gpio_set_level(APP_LED_GPIO, lit != 0);
}

esp_err_t bsp_board_init(void)
{
    const gpio_config_t outputs = {
        .pin_bit_mask = (1ULL << AMP_QUIET_GPIO) | (1ULL << APP_LED_GPIO),
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    esp_err_t err = gpio_config(&outputs);
    if (err != ESP_OK) { return err; }
    gpio_set_level(AMP_QUIET_GPIO, 0);
    gpio_set_level(APP_LED_GPIO, 0);
    return ESP_OK;
}

void bsp_board_led(bool on)
{
    light(LIT_BY_STREAM, on);
}

void bsp_board_camera_light(bool on)
{
    light(LIT_BY_CAMERA, on);
}

void bsp_board_note_light(bool on)
{
    light(LIT_BY_NOTE, on);
}

static unsigned stamp_ms(void)
{
    return (unsigned)(esp_timer_get_time() / US_PER_MS) | 1u;
}

static void on_button(void *arg)
{
    (void)arg;
    if (gpio_get_level(APP_BUTTON_GPIO) != 0) {
        atomic_store(&s_up_ms, stamp_ms());
    } else if (atomic_load(&s_down_ms) == 0) {
        atomic_store(&s_down_ms, stamp_ms());
    }
}

esp_err_t bsp_board_button_init(void)
{
    const gpio_config_t input = {
        .pin_bit_mask = 1ULL << APP_BUTTON_GPIO,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .intr_type = GPIO_INTR_ANYEDGE,
    };
    esp_err_t err = gpio_config(&input);
    if (err == ESP_OK) { err = gpio_install_isr_service(0); }
    if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) { return err; }
    return gpio_isr_handler_add(APP_BUTTON_GPIO, on_button, NULL);
}

bsp_board_press_t bsp_board_button_take(uint32_t hold_ms)
{
    const unsigned down_ms = atomic_load(&s_down_ms);
    if (down_ms == 0) { return BSP_BOARD_PRESS_NONE; }
    if (gpio_get_level(APP_BUTTON_GPIO) == 0) {
        if (s_held_told || stamp_ms() - down_ms < hold_ms) { return BSP_BOARD_PRESS_NONE; }
        s_held_told = true;
        return BSP_BOARD_PRESS_LONG;
    }
    const unsigned held_ms = atomic_load(&s_up_ms) - down_ms;
    const bool told = s_held_told;
    s_held_told = false;
    atomic_store(&s_down_ms, 0);
    if (told || held_ms < BOUNCE_MS) { return BSP_BOARD_PRESS_NONE; }
    return held_ms >= hold_ms ? BSP_BOARD_PRESS_LONG : BSP_BOARD_PRESS_SHORT;
}
