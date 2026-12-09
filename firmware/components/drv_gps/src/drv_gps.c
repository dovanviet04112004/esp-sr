#include "drv_gps.h"

#include <stdbool.h>

#include "app_config.h"
#include "driver/uart.h"
#include "esp_timer.h"

#define GPS_UART UART_NUM_1
#define GPS_BAUD 9600
#define BITS_PER_BYTE 10 // start, 8 data, stop
#define US_PER_S 1000000LL
#define RX_BUFFER_BYTES 1024
#define READ_CHUNK_BYTES 128

static drv_gps_nmea_t s_nmea;    // do_task's half
static drv_gps_nmea_cut_t s_cut; // dong_task's half
static bool s_ready;

esp_err_t drv_gps_init(void)
{
    if (s_ready) { return ESP_ERR_INVALID_STATE; }
    const uart_config_t cfg = {
        .baud_rate = GPS_BAUD,
        .data_bits = UART_DATA_8_BITS,
        .parity = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1,
        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
        .source_clk = UART_SCLK_DEFAULT,
    };
    esp_err_t err = uart_driver_install(GPS_UART, RX_BUFFER_BYTES, 0, 0, NULL, 0);
    if (err == ESP_OK) { err = uart_param_config(GPS_UART, &cfg); }
    if (err == ESP_OK) {
        err = uart_set_pin(GPS_UART, UART_PIN_NO_CHANGE, APP_GPS_RX_GPIO, UART_PIN_NO_CHANGE,
                           UART_PIN_NO_CHANGE);
    }
    if (err != ESP_OK) { return err; }
    drv_gps_nmea_reset(&s_nmea);
    s_ready = true;
    return ESP_OK;
}

void drv_gps_drain(drv_gps_each_t each, void *ctx)
{
    size_t waiting = 0;
    if (!s_ready || uart_get_buffered_data_len(GPS_UART, &waiting) != ESP_OK || waiting == 0) { return; }
    const int64_t read_us = esp_timer_get_time();
    uint8_t chunk[READ_CHUNK_BYTES];
    size_t done = 0;
    while (done < waiting) {
        const size_t want = waiting - done < sizeof(chunk) ? waiting - done : sizeof(chunk);
        const int got = uart_read_bytes(GPS_UART, chunk, want, 0);
        if (got <= 0) { return; }
        for (int i = 0; i < got; i++, done++) {
            const size_t bytes = drv_gps_nmea_cut(&s_cut, chunk[i]);
            if (bytes == 0) { continue; }
            // Each byte heard after this one took a character time: back from the read (KEHOACH 3.19).
            const int64_t after = (int64_t)(waiting - 1 - done);
            each(ctx, s_cut.line, bytes, read_us - after * BITS_PER_BYTE * US_PER_S / GPS_BAUD);
        }
    }
}

bool drv_gps_take(const char *line, size_t bytes, int64_t heard_us)
{
    for (size_t i = 0; i < bytes; i++) {
        (void)drv_gps_nmea_feed(&s_nmea, (uint8_t)line[i]);
    }
    const bool passed = drv_gps_nmea_feed(&s_nmea, '\n');
    // The parser zeroes its count at a timed RMC: zero right after this line marks one.
    if (passed && s_nmea.fix.has_time && s_nmea.bytes_since_time == 0) { s_nmea.fix.utc_heard_us = heard_us; }
    return passed;
}

void drv_gps_fix(drv_gps_fix_t *fix)
{
    *fix = s_nmea.fix;
    s_nmea.fix.has_time = false;
}
