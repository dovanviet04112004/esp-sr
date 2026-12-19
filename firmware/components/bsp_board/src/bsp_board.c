#include "bsp_board.h"

#include <stdatomic.h>

#include "app_config.h"
#include "driver/gpio.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"

#ifdef APP_AMP_SD_GPIO
#define AMP_QUIET_GPIO APP_AMP_SD_GPIO
#else
// No shutdown pin and the microphone's clocks running: a floating DIN comes out of the speaker as noise.
#define AMP_QUIET_GPIO APP_I2S_DOUT_GPIO
#endif

#define US_PER_MS 1000

#define LIT_BY_STREAM 1u
#define LIT_BY_CAMERA 2u
#define LIT_BY_NOTE 4u

static atomic_uint s_lit_by;
static portMUX_TYPE s_button_lock = portMUX_INITIALIZER_UNLOCKED;
static bsp_board_presses_t s_button; // on_button's and dieu_task's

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

static uint32_t now_ms(void)
{
    return (uint32_t)(esp_timer_get_time() / US_PER_MS);
}

static void on_button(void *arg)
{
    (void)arg;
    portENTER_CRITICAL_ISR(&s_button_lock);
    bsp_board_press_edge(&s_button, gpio_get_level(APP_BUTTON_GPIO) == 0, now_ms());
    portEXIT_CRITICAL_ISR(&s_button_lock);
}

esp_err_t bsp_board_button_init(uint32_t hold_ms, uint32_t double_ms)
{
    bsp_board_press_reset(&s_button, hold_ms, double_ms);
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

bsp_board_press_t bsp_board_button_take(void)
{
    portENTER_CRITICAL(&s_button_lock);
    const bsp_board_press_t press = bsp_board_press_tell(&s_button, now_ms());
    portEXIT_CRITICAL(&s_button_lock);
    return press;
}
