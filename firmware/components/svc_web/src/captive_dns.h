/** DNS of the board's own Wi-Fi: every A query gets the board's address, any other type an empty answer, so a
 *  phone's network check lands on the page (KEHOACH 10.7).
 *  @ctx trang_task only: open, serve and close come from svc_web_step
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

/** Bind UDP port 53 on ip, never blocking on it; a second call while open keeps the first socket.
 *  @ctx trang_task | non-blocking
 *  @param ip the own Wi-Fi's address, network order
 *  @ret false when the socket cannot be made or bound
 */
bool captive_dns_open(uint32_t ip);

/** Answer every query waiting on the socket, then return.
 *  @ctx trang_task | non-blocking
 */
void captive_dns_serve(void);

/** Close the socket; nothing when it is not open.
 *  @ctx trang_task | non-blocking
 */
void captive_dns_close(void);
