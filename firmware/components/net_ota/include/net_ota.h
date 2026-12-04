/** Fetch an update's image over HTTP or HTTPS into its slot through sys_storage (KEHOACH 7.6, ADR-0050).
 *  @ctx task | blocking, tens of seconds | the recovery app's; no task of its own, one fetch at a time
 */
#pragma once

#include "storage_format.h"
#include "sys_storage/ota.h"

#ifdef __cplusplus
extern "C" {
#endif

/** Fetch request's image into its slot in chunks, checking size, sha256 and, for an app, its signature.
 *  @ctx task | blocking, tens of seconds; Wi-Fi up | an https URL trusts the ESP certificate bundle
 *  @ret STORAGE_OTA_RESULT_OK | FETCH_FAILED no transfer, or it broke | the first check that failed
 */
storage_ota_result_t net_ota_fetch(const sys_storage_ota_request_t *request);

#ifdef __cplusplus
}
#endif
