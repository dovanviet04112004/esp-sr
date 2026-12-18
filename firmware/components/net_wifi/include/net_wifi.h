/** Station-mode Wi-Fi that rejoins forever with a 1 to 30 s back-off; on a board with a page, also its own
 *  open Wi-Fi while it has no network, scans, and networks saved only once they join (KEHOACH 7.2).
 *  @ctx task | non-blocking once up | retries run in sys_evt and esp_timer callbacks, no task of its own
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "storage_format.h"

#ifdef __cplusplus
extern "C" {
#endif

#define NET_WIFI_SSID_BYTES 32     // 802.11: an SSID is at most 32 bytes
#define NET_WIFI_PASSWORD_BYTES 64 // WPA2: 8..63 characters, or 64 hex digits
#define NET_WIFI_NETWORKS_MAX 16

typedef struct {
    uint32_t connects; // addresses obtained
    uint32_t disconnects;
    uint16_t last_reason; // wifi_err_reason_t of the latest drop, 0 until one
    uint32_t backoff_ms;  // wait ahead of the next attempt
    int8_t rssi_dbm;      // 0 when not associated
} net_wifi_stats_t;

typedef enum {
    NET_WIFI_FAIL_NONE = 0,
    NET_WIFI_FAIL_WRONG_PASSWORD, // the handshake failed twice
    NET_WIFI_FAIL_NO_NETWORK,     // nothing answered to the name twice
    NET_WIFI_FAIL_TIMEOUT,        // no address within NET_WIFI_TRY_S
    NET_WIFI_FAIL_NO_SERVER,      // an address but no net_wifi_confirm in time
} net_wifi_fail_t;

typedef struct {
    char ssid[NET_WIFI_SSID_BYTES + 1]; // being tried, else held or saved; empty when none
    bool joined;
    uint32_t ip; // IPv4, network order; 0 when not joined
    int8_t rssi_dbm;
    bool trying;
    bool confirming;        // the try holds an address and waits for net_wifi_confirm
    net_wifi_fail_t failed; // of the latest try, until the next one starts
    bool scanning;
    bool ap_on;
    char ap_ssid[NET_WIFI_SSID_BYTES + 1]; // empty on a board without its own Wi-Fi
    int64_t ap_off_at_us;                  // esp_timer time it goes off; 0 when not set
} net_wifi_state_t;

typedef struct {
    char ssid[NET_WIFI_SSID_BYTES + 1]; // UTF-8, never empty
    int8_t rssi_dbm;
    bool secure;
} net_wifi_network_t;

typedef enum {
    NET_WIFI_SECURITY_OPEN = 0,
    NET_WIFI_SECURITY_WEP,
    NET_WIFI_SECURITY_WPA,
    NET_WIFI_SECURITY_WPA2,
    NET_WIFI_SECURITY_WPA3,
    NET_WIFI_SECURITY_WPA2_WPA3,
    NET_WIFI_SECURITY_OTHER,
} net_wifi_security_t;

typedef struct {
    uint32_t netmask; // IPv4, network order, like the addresses below
    uint32_t gateway;
    uint32_t dns; // 0 when the network gave none
    uint8_t channel;
    uint8_t bssid[6];
    net_wifi_security_t security;
} net_wifi_info_t;

/** Create netif, the default event loop and the driver in station mode; credentials stay in RAM.
 *  @ctx task | blocking ~100 ms | once; APP_BIT_WIFI_OK of system follows the link from then on
 *  @param hostname DHCP host name, the deviceId; NULL keeps the IDF default
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG system NULL | ESP_ERR_INVALID_STATE on a second call | an IDF error
 */
esp_err_t net_wifi_init(EventGroupHandle_t system, const char *hostname);

/** The board's own Wi-Fi name, also its .local name: esp-sr- and the last 4 characters of device_id
 * (KEHOACH 7.2).
 *  @ctx any | non-blocking
 *  @param out NET_WIFI_SSID_BYTES + 1 bytes
 */
void net_wifi_setup_name(const char *device_id, char *out);

/** The own Wi-Fi's address, for the DNS that sends a phone to the page.
 *  @ctx task | non-blocking
 *  @param ip network order
 *  @ret false while the own Wi-Fi has no address
 */
bool net_wifi_ap_address(uint32_t *ip);

/** Raise the board's own open Wi-Fi ap_ssid while it has no network; answer ap_ssid.local over mDNS.
 *  @ctx task | non-blocking | net_task, after net_wifi_init; boards without a page never call it
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG empty or over 32 bytes | ESP_ERR_INVALID_STATE init not done
 */
esp_err_t net_wifi_enable_setup(const char *ap_ssid);

/** Read the remembered networks (NVS wifi/known, its head from wifi/ssid and wifi/pass) and start joining
 *  the newest; returns without waiting for a link. A wifi/ssid the list lacks goes to its head.
 *  @ctx task | blocking briefly, reads NVS | net_task; a second call rejoins with fresh values
 *  @ret ESP_OK | ESP_ERR_NOT_FOUND no network remembered | ESP_ERR_INVALID_STATE init not done | an IDF error
 */
esp_err_t net_wifi_apply(void);

/** Leave the network held and join this one for up to NET_WIFI_TRY_S; net_wifi_tend gives the outcome.
 *  @ctx task | non-blocking | net_task; the password is kept only until the try ends
 *  @param password empty for an open network or a remembered one, which takes its saved password
 *  @param confirm_s 0 keeps the network on an address; else it waits as long for net_wifi_confirm
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG bad lengths | ESP_ERR_INVALID_STATE no init, or a try runs
 */
esp_err_t net_wifi_try(const char *ssid, const char *password, uint16_t confirm_s);

/** Keep the network of a try that waits on confirming, once its caller saw the broker answer on it.
 *  @ctx net_task | non-blocking | ahead of net_wifi_tend in the same loop
 */
void net_wifi_confirm(void);

/** Drop a remembered network; dropping the one in use moves the station to the next, or to none.
 *  @ctx task | non-blocking | net_task; net_wifi_tend then hands the shorter list over for NVS
 *  @ret ESP_OK | ESP_ERR_NOT_FOUND not remembered | ESP_ERR_INVALID_STATE no init, or a try runs
 */
esp_err_t net_wifi_forget(const char *ssid);

/** Ask for a scan: it starts once the station is not busy joining; its networks replace the last ones.
 *  @ctx task | non-blocking | net_task
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE init not done, radio off, or a try runs
 */
esp_err_t net_wifi_scan(void);

/** One turn: scan results, the try's outcome, the next remembered network after two failures, the own
 *  Wi-Fi up or down, and NVS wifi/known, wifi/ssid, wifi/pass rewritten after a join or a forget.
 *  @ctx net_task only, every loop: it writes flash, so never from a stack in PSRAM | blocking while it writes
 *  @ret ESP_OK | the NVS error of a write that failed, retried at the next change
 */
esp_err_t net_wifi_tend(void);

/** Keep the radio awake (WIFI_PS_NONE) while on, for the audio stream; modem sleep again when off.
 *  @ctx task | non-blocking
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE init not done | an esp_wifi error
 */
esp_err_t net_wifi_set_low_latency(bool on);

/** Link counters and signal level, for heartbeat.
 *  @ctx task | non-blocking
 */
void net_wifi_stats(net_wifi_stats_t *out);

/** The link as the board's page shows it.
 *  @ctx task | non-blocking, copies under a spinlock
 */
void net_wifi_state(net_wifi_state_t *out);

/** Networks of the last scan, strongest first, one per name.
 *  @ctx task | non-blocking, copies under a spinlock
 *  @ret the count copied, at most max
 */
size_t net_wifi_networks(net_wifi_network_t *out, size_t max);

/** Remembered networks, newest first; rssi_dbm is 0, secure tells a saved password.
 *  @ctx task | non-blocking, copies under a spinlock
 *  @ret the count copied, at most max
 */
size_t net_wifi_known(net_wifi_network_t *out, size_t max);

/** Details of the network the station holds, for the page's (i).
 *  @ctx task | non-blocking
 *  @ret false when not joined
 */
bool net_wifi_info(net_wifi_info_t *out);

#ifdef __cplusplus
}
#endif
