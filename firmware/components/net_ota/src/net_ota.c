#include "net_ota.h"

#include <inttypes.h>
#include <string.h>

#include "esp_crt_bundle.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_ota_ops.h"

static const char *TAG = "net_ota";

#define HTTP_CLIENT_ERROR 400
#define HTTP_SERVER_ERROR 500

static uint8_t s_chunk[CONFIG_NET_OTA_CHUNK_BYTES];

static storage_ota_result_t result_of_end(esp_err_t err)
{
    switch (err) {
    case ESP_OK: return STORAGE_OTA_RESULT_OK;
    case ESP_ERR_INVALID_SIZE: return STORAGE_OTA_RESULT_SIZE_MISMATCH;
    case ESP_ERR_INVALID_CRC: return STORAGE_OTA_RESULT_SHA256_MISMATCH;
    case ESP_ERR_OTA_VALIDATE_FAILED: return STORAGE_OTA_RESULT_IMAGE_INVALID;
    default: return STORAGE_OTA_RESULT_WRITE_FAILED;
    }
}

#define PERCENT 100

static storage_ota_result_t copy_body(esp_http_client_handle_t client,
                                      const sys_storage_ota_request_t *request, net_ota_progress_fn progress,
                                      void *ctx)
{
    sys_storage_ota_writer_t *writer = NULL;
    esp_err_t err = sys_storage_ota_begin(request->kind, request->size_bytes, &writer);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "open slot: %s", esp_err_to_name(err));
        return err == ESP_ERR_INVALID_SIZE ? STORAGE_OTA_RESULT_SIZE_MISMATCH
                                           : STORAGE_OTA_RESULT_WRITE_FAILED;
    }
    uint32_t total = 0;
    uint32_t next_pct = 0;
    while (total < request->size_bytes) {
        const uint32_t done_pct = (uint32_t)((uint64_t)total * PERCENT / request->size_bytes);
        if (progress != NULL && done_pct >= next_pct) {
            progress((uint8_t)done_pct, ctx);
            next_pct = done_pct - done_pct % CONFIG_NET_OTA_PROGRESS_PCT + CONFIG_NET_OTA_PROGRESS_PCT;
        }
        int got = esp_http_client_read(client, (char *)s_chunk, sizeof(s_chunk));
        if (got <= 0) {
            ESP_LOGE(TAG, "transfer broke at %" PRIu32 " of %" PRIu32 " bytes", total, request->size_bytes);
            sys_storage_ota_abort(writer);
            return STORAGE_OTA_RESULT_FETCH_FAILED;
        }
        err = sys_storage_ota_write(writer, s_chunk, (size_t)got);
        if (err != ESP_OK) {
            ESP_LOGE(TAG, "write at %" PRIu32 ": %s", total, esp_err_to_name(err));
            sys_storage_ota_abort(writer);
            return err == ESP_ERR_INVALID_SIZE ? STORAGE_OTA_RESULT_SIZE_MISMATCH
                                               : STORAGE_OTA_RESULT_WRITE_FAILED;
        }
        total += (uint32_t)got;
    }
    if (esp_http_client_read(client, (char *)s_chunk, 1) > 0) {
        sys_storage_ota_abort(writer);
        return STORAGE_OTA_RESULT_SIZE_MISMATCH;
    }
    if (progress != NULL) { progress(PERCENT, ctx); }
    err = sys_storage_ota_end(writer, request->sha256);
    if (err != ESP_OK) { ESP_LOGE(TAG, "close slot: %s", esp_err_to_name(err)); }
    return result_of_end(err);
}

storage_ota_result_t net_ota_fetch(const sys_storage_ota_request_t *request, net_ota_progress_fn progress,
                                   void *ctx)
{
    if (request == NULL) { return STORAGE_OTA_RESULT_FETCH_FAILED; }
    const esp_http_client_config_t cfg = {
        .url = request->url,
        .timeout_ms = CONFIG_NET_OTA_TIMEOUT_MS,
        .crt_bundle_attach = strncmp(request->url, "https://", 8) == 0 ? esp_crt_bundle_attach : NULL,
        .keep_alive_enable = true,
    };
    esp_http_client_handle_t client = esp_http_client_init(&cfg);
    if (client == NULL) { return STORAGE_OTA_RESULT_FETCH_FAILED; }
    storage_ota_result_t result = STORAGE_OTA_RESULT_FETCH_FAILED;
    esp_err_t err = esp_http_client_open(client, 0);
    if (err == ESP_OK) {
        int64_t length = esp_http_client_fetch_headers(client);
        int status = esp_http_client_get_status_code(client);
        if (status != 200) {
            ESP_LOGE(TAG, "%s answered %d", request->url, status);
            if (status >= HTTP_CLIENT_ERROR && status < HTTP_SERVER_ERROR) {
                result = STORAGE_OTA_RESULT_REFUSED;
            }
        } else if (length >= 0 && length != (int64_t)request->size_bytes) {
            ESP_LOGE(TAG, "%" PRId64 " bytes offered, %" PRIu32 " asked", length, request->size_bytes);
            result = STORAGE_OTA_RESULT_SIZE_MISMATCH;
        } else {
            result = copy_body(client, request, progress, ctx);
        }
    } else {
        ESP_LOGE(TAG, "open %s: %s", request->url, esp_err_to_name(err));
    }
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return result;
}
