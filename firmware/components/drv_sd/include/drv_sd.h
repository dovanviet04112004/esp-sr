/** The SD card of board C on SPI, FAT under DRV_SD_ROOT (KEHOACH 3.19).
 *  @ctx nhin_task, ghi_task after init | a missing card is an error code, never a stall; each file call holds
 * m_sd, waits for it up to 10 s, then returns ESP_ERR_TIMEOUT, or false for drv_sd_exists
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <time.h>

#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define DRV_SD_ROOT "/sdcard"
#define DRV_SD_NAME_COPIES_MAX 16 // past it, the last copy's name is written over

/** Bring up SPI and mount the card; no card leaves the driver idle, and writes then refuse.
 *  @ctx app_boot | blocking, up to a second | once
 *  @ret ESP_OK | ESP_ERR_NOT_FOUND no card or no FAT on it | ESP_ERR_INVALID_STATE a second call
 */
esp_err_t drv_sd_init(void);

/** Whether a card is mounted.
 *  @ctx any | non-blocking
 */
bool drv_sd_ready(void);

/** Whether a file is there, so a caller can keep from overwriting it.
 *  @ctx nhin_task, ghi_task | blocking, a few ms | path is relative to DRV_SD_ROOT
 */
bool drv_sd_exists(const char *path);

/** Name a new file stem.extension, or stem_1.extension and on while a name is taken: a lost NVS counts boots
 * again.
 *  @ctx nhin_task, ghi_task | blocking, a few ms a name | path is relative to DRV_SD_ROOT, path_bytes long
 *  @ret ESP_OK | ESP_ERR_INVALID_SIZE the name does not fit
 */
esp_err_t drv_sd_name(const char *stem, const char *extension, char *path, size_t path_bytes);

/** Write one file, its folders made as needed, then close it; a failed write leaves no file.
 *  @ctx nhin_task, ghi_task | blocking, tens of ms | path is relative to DRV_SD_ROOT
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no card | ESP_ERR_INVALID_SIZE path too long | ESP_FAIL card full or
 * gone
 */
esp_err_t drv_sd_write(const char *path, const uint8_t *data, size_t bytes);

/** Add data to the end of a file that drv_sd_write began, then close it.
 *  @ctx nhin_task, ghi_task | blocking, tens of ms | path is relative to DRV_SD_ROOT
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no card | ESP_ERR_INVALID_SIZE path too long | ESP_FAIL no such file,
 * card full or gone; the bytes already on the card stay
 */
esp_err_t drv_sd_append(const char *path, const uint8_t *data, size_t bytes);

/** Write data over a file's bytes from offset on, as a header filled in once its sizes are known.
 *  @ctx nhin_task, ghi_task | blocking, tens of ms | path is relative to DRV_SD_ROOT
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no card | ESP_ERR_INVALID_SIZE path too long | ESP_FAIL no such file
 * or gone
 */
esp_err_t drv_sd_patch(const char *path, size_t offset, const uint8_t *data, size_t bytes);

/** Read up to bytes from offset into data; got says how many came, 0 past the end.
 *  @ctx nhin_task, ghi_task | blocking, a few ms | path is relative to DRV_SD_ROOT
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no card | ESP_ERR_INVALID_SIZE path too long | ESP_FAIL no such file
 * or gone
 */
esp_err_t drv_sd_read(const char *path, size_t offset, uint8_t *data, size_t bytes, size_t *got);

/** The size of one file; ESP_ERR_NOT_FOUND only when the card says the file is not there.
 *  @ctx nhin_task, ghi_task | blocking, a few ms | path is relative to DRV_SD_ROOT
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no card | ESP_ERR_INVALID_SIZE path too long | ESP_ERR_NOT_FOUND |
 *  ESP_ERR_TIMEOUT | ESP_FAIL the card did not answer
 */
esp_err_t drv_sd_size(const char *path, size_t *bytes);

/** Delete one file.
 *  @ctx nhin_task | blocking, a few ms | path is relative to DRV_SD_ROOT
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no card | ESP_ERR_INVALID_SIZE path too long | ESP_ERR_NOT_FOUND
 */
esp_err_t drv_sd_remove(const char *path);

/** Give one file another name in the same folder or another that exists, over no file already there.
 *  @ctx nhin_task | blocking, a few ms | paths are relative to DRV_SD_ROOT
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no card | ESP_ERR_INVALID_SIZE path too long | ESP_FAIL
 */
esp_err_t drv_sd_rename(const char *from, const char *to);

/** Set one file's last write time, as FAT keeps it: local time in the zone sys_time set.
 *  @ctx nhin_task | blocking, a few ms | path is relative to DRV_SD_ROOT
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no card | ESP_ERR_INVALID_SIZE path too long | ESP_ERR_NOT_FOUND |
 * ESP_FAIL
 */
esp_err_t drv_sd_set_time(const char *path, time_t modified_s);

/** The card's size and free space as FAT counts them; the first call after mount may read the whole FAT.
 *  @ctx nhin_task, console | blocking, a few ms, m_sd held
 *  @ret ESP_OK | ESP_ERR_INVALID_ARG | ESP_ERR_INVALID_STATE no card | ESP_ERR_TIMEOUT | ESP_FAIL
 */
esp_err_t drv_sd_space(uint64_t *total_bytes, uint64_t *free_bytes);

/** Writes, appends and patches the mounted card failed since boot: the card's one health sign over SPI.
 *  @ctx any | non-blocking
 */
uint32_t drv_sd_write_failures(void);

typedef void (*drv_sd_entry_t)(void *ctx, const char *name, size_t bytes, bool is_dir, time_t modified_s);

/** Call each with every entry of a folder: size, last write as epoch seconds (0 unknown), whether a folder.
 *  @ctx console, nhin_task | blocking, a few ms an entry, m_sd held throughout | path is relative to
 * DRV_SD_ROOT, "" its root
 *  @ret ESP_OK | ESP_ERR_INVALID_STATE no card | ESP_ERR_INVALID_SIZE path too long | ESP_ERR_NOT_FOUND no
 * such folder
 */
esp_err_t drv_sd_list(const char *path, drv_sd_entry_t each, void *ctx);

#ifdef __cplusplus
}
#endif
