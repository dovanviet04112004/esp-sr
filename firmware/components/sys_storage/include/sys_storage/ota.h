/** Update through the recovery app (KEHOACH 7.6, ADR-0050): the request in NVS ota, the boot slot,
 *  and one writer of an image into ota_0 or models_0 that hashes the bytes as they go by.
 *  @ctx task | blocking on flash | builds with SYS_STORAGE_OTA; one writer at a time on one slot
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"
#include "storage_format.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    storage_ota_kind_t kind;
    uint32_t size_bytes;
    uint8_t sha256[STORAGE_OTA_SHA256_BYTES];
    char url[STORAGE_OTA_URL_MAX_BYTES];
    char version[STORAGE_OTA_VERSION_MAX_BYTES];
} sys_storage_ota_request_t;

typedef struct sys_storage_ota_writer sys_storage_ota_writer_t;

/** Hold request in NVS ota for the recovery app, in place of any held; its kind goes in last, and
 *  sys/last_ota_result reads NONE until an attempt on it ends (KEHOACH 7.6, 10.10).
 *  @ctx task | blocking on NVS, takes m_storage
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG kind, url or size out of range | an NVS error
 */
esp_err_t sys_storage_ota_request_set(const sys_storage_ota_request_t *request);

/** The request NVS ota holds.
 *  @ctx task | blocking on NVS, takes m_storage
 *  @ret ESP_OK | ESP_ERR_NOT_FOUND none, or one written in part | an NVS error
 */
esp_err_t sys_storage_ota_request_get(sys_storage_ota_request_t *out);

/** Drop the held request, its kind first, so a half-cleared one reads as none.
 *  @ctx task | blocking on NVS, takes m_storage
 */
esp_err_t sys_storage_ota_request_clear(void);

/** Keep result, a storage_ota_result_t, in NVS sys/last_ota_result.
 *  @ctx task | blocking on NVS, takes m_storage
 */
esp_err_t sys_storage_ota_result_set(storage_ota_result_t result);

/** The result the latest attempt on the held request left in NVS sys/last_ota_result, NONE when none did.
 *  @ctx task | blocking on NVS, takes m_storage
 */
storage_ota_result_t sys_storage_ota_result_get(void);

/** Boot the factory slot's recovery app on the next start: blank otadata, not checking that app again.
 *  @ctx task | blocking on flash, erases otadata | the caller restarts
 *  @ret ESP_OK | ESP_ERR_NOT_FOUND the table has no factory or otadata slot | a flash error
 */
esp_err_t sys_storage_ota_boot_recovery(void);

/** Boot ota_0 on the next start, after checking its image whole and signed.
 *  @ctx task | blocking on flash, reads the whole image | the caller restarts
 *  @ret ESP_OK | ESP_ERR_NOT_FOUND no ota_0 | ESP_ERR_OTA_VALIDATE_FAILED its image is not sound
 */
esp_err_t sys_storage_ota_boot_app(void);

/** Whether ota_0 holds a sound image, signature included when the build signs.
 *  @ctx task | blocking on flash, reads the whole image
 */
bool sys_storage_ota_app_sound(void);

/** Whether the bootloader gave ota_0's image up because it restarted unconfirmed.
 *  @ctx any | non-blocking
 */
bool sys_storage_ota_app_rolled_back(void);

/** Whether the running image waits to be confirmed, as a new image does until sys_storage_ota_confirm.
 *  @ctx any | non-blocking
 */
bool sys_storage_ota_pending(void);

/** Whether ota_0 or models_0 is erased for an update that never closed it whole; it outlives a power cut.
 *  @ctx task | blocking on NVS, takes m_storage
 */
bool sys_storage_ota_partial(void);

/** Forget every half-written mark: the caller runs whole, a firmware with its models loaded.
 *  @ctx task | blocking on NVS only when a mark is there, takes m_storage
 */
esp_err_t sys_storage_ota_partial_clear(void);

/** Confirm the running image, so the bootloader keeps booting it rather than the recovery app.
 *  @ctx task | blocking on flash | ESP_OK too when nothing waits
 */
esp_err_t sys_storage_ota_confirm(void);

/** Open the slot of kind for size_bytes: erase what the image needs and start its sha256.
 *  @ctx task | blocking on flash, seconds for a large image | ESP_ERR_INVALID_STATE while a writer is open
 *  @ret ESP_OK | ESP_ERR_INVALID_SIZE size_bytes over the slot | ESP_ERR_NOT_FOUND no slot | a flash error
 */
esp_err_t sys_storage_ota_begin(storage_ota_kind_t kind, uint32_t size_bytes, sys_storage_ota_writer_t **out);

/** Append bytes of the image, in order.
 *  @ctx task | blocking on flash
 *  @ret ESP_OK | ESP_ERR_INVALID_SIZE past size_bytes | a flash error
 */
esp_err_t sys_storage_ota_write(sys_storage_ota_writer_t *writer, const void *data, size_t bytes);

/** Close and free the writer: every byte written, the sha256 asked for, an app image whole and signed.
 *  @ctx task | blocking on flash
 *  @ret ESP_OK | ESP_ERR_INVALID_SIZE short | ESP_ERR_INVALID_CRC sha256 differs | esp_ota_end's error
 */
esp_err_t sys_storage_ota_end(sys_storage_ota_writer_t *writer,
                              const uint8_t sha256[STORAGE_OTA_SHA256_BYTES]);

/** Drop an open writer; the slot holds the bytes written so far, unsound.
 *  @ctx task | non-blocking
 */
void sys_storage_ota_abort(sys_storage_ota_writer_t *writer);

#ifdef __cplusplus
}
#endif
