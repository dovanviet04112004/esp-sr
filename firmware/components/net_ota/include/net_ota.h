/** Fetch an update's image over HTTP or HTTPS into its slot through sys_storage (KEHOACH 7.6, ADR-0050).
 *  @ctx task | blocking, tens of seconds | the recovery app's; no task of its own, one fetch at a time
 */
#pragma once

#include "storage_format.h"
#include "sys_storage/ota.h"

#ifdef __cplusplus
extern "C" {
#endif

/** Told how far a fetch got, on the fetching task.
 *  @param done_pct whole percent of the image written, from 0, each step of NET_OTA_PROGRESS_PCT once
 */
typedef void (*net_ota_progress_fn)(uint8_t done_pct, void *ctx);

/** Fetch request's image into its slot in chunks, checking size, sha256 and, for an app, its signature.
 *  @ctx task | blocking, tens of seconds; Wi-Fi up | an https URL trusts the ESP certificate bundle
 *  @param progress may be NULL; called on this task between chunks, so it must not block long
 *  @ret STORAGE_OTA_RESULT_OK | FETCH_FAILED no transfer, or it broke | the first check that failed
 */
storage_ota_result_t net_ota_fetch(const sys_storage_ota_request_t *request, net_ota_progress_fn progress,
                                   void *ctx);

#ifdef __cplusplus
}
#endif
