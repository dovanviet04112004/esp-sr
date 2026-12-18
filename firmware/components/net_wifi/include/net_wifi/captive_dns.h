/** DNS of the board's own Wi-Fi: every A query gets the board's address, any other type an empty answer, so a
 *  phone's network check lands on the page (KEHOACH 7.6, 10.7).
 *  @ctx one task only: trang_task in the product, app_main in the recovery app
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

/** Bind UDP port 53 on ip, never blocking on it; a second call while open keeps the first socket.
 *  @ctx that task | non-blocking
 *  @param ip the own Wi-Fi's address, network order
 *  @ret false when the socket cannot be made or bound
 */
bool net_wifi_captive_dns_open(uint32_t ip);

/** Answer every query waiting on the socket, then return.
 *  @ctx that task | non-blocking
 */
void net_wifi_captive_dns_serve(void);

/** Close the socket; nothing when it is not open.
 *  @ctx that task | non-blocking
 */
void net_wifi_captive_dns_close(void);
