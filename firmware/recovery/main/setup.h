#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "esp_err.h"
#include "net_wifi.h"

typedef struct {
    char ssid[NET_WIFI_SSID_BYTES + 1];
    char password[NET_WIFI_PASSWORD_BYTES + 1];
} setup_join_t;

/** Serve the network picker on port 80; a second call while it runs does nothing.
 *  @ctx app_main | blocking briefly while the server starts
 *  @param pin the settings PIN the page asks for; 0 asks for none
 *  @ret ESP_OK | an esp_http_server error
 */
esp_err_t setup_start(uint32_t pin);

/** Stop the picker, as the board's own Wi-Fi goes off.
 *  @ctx app_main | blocking briefly
 */
void setup_stop(void);

/** The network the page last asked to join, handed over once.
 *  @ctx app_main | non-blocking, copies under a spinlock
 */
bool setup_take_join(setup_join_t *out);

/** Whether the page asked for a scan since the last call.
 *  @ctx app_main | non-blocking
 */
bool setup_take_scan(void);
