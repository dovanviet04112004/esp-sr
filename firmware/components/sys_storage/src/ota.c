#include "sys_storage/ota.h"

#include <inttypes.h>
#include <string.h>

#include "esp_heap_caps.h"
#include "esp_image_format.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_partition.h"
#include "psa/crypto.h"
#include "sys_storage.h"

static const char *TAG = "sys_storage_ota";

#define SECTOR_BYTES 4096u

struct sys_storage_ota_writer {
    bool open;
    storage_ota_kind_t kind;
    const esp_partition_t *slot;
    esp_ota_handle_t app;
    uint32_t size_bytes;
    uint32_t written;
    uint8_t *head; // VISION: header sector, written once all checks out
    psa_hash_operation_t hash;
};

static sys_storage_ota_writer_t s_writer;

static void release_head(sys_storage_ota_writer_t *writer)
{
    heap_caps_free(writer->head);
    writer->head = NULL;
}

// The header sector's bytes stay in RAM; the rest go straight to the slot.
static esp_err_t write_past_head(sys_storage_ota_writer_t *writer, const uint8_t *data, size_t bytes)
{
    size_t into_head = 0;
    if (writer->written < STORAGE_VISION_HEADER_BYTES) {
        into_head = STORAGE_VISION_HEADER_BYTES - writer->written;
        into_head = into_head < bytes ? into_head : bytes;
        memcpy(writer->head + writer->written, data, into_head);
    }
    if (into_head == bytes) { return ESP_OK; }
    const size_t at = writer->written + into_head;
    return esp_partition_write(writer->slot, at, data + into_head, bytes - into_head);
}

static const esp_partition_t *slot_of(storage_ota_kind_t kind)
{
    if (kind == STORAGE_OTA_KIND_FIRMWARE) {
        return esp_partition_find_first(ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_APP_OTA_0, NULL);
    }
    if (kind == STORAGE_OTA_KIND_MODELS) {
        return esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_ANY,
                                        STORAGE_MODEL_LABEL_SLOT0);
    }
    if (kind == STORAGE_OTA_KIND_VISION) {
        return esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_ANY,
                                        STORAGE_VISION_LABEL);
    }
    return NULL;
}

esp_err_t sys_storage_ota_request_set(const sys_storage_ota_request_t *request)
{
    if (request == NULL || slot_of(request->kind) == NULL || request->size_bytes == 0 ||
        request->url[0] == '\0' || strnlen(request->url, sizeof(request->url)) == sizeof(request->url) ||
        strnlen(request->version, sizeof(request->version)) == sizeof(request->version)) {
        return ESP_ERR_INVALID_ARG;
    }
    esp_err_t err = sys_storage_erase(STORAGE_NS_OTA, STORAGE_KEY_OTA_KIND);
    if (err == ESP_OK || err == ESP_ERR_NOT_FOUND) {
        err = sys_storage_ota_result_set(STORAGE_OTA_RESULT_NONE);
    }
    if (err == ESP_OK) { err = sys_storage_set_str(STORAGE_NS_OTA, STORAGE_KEY_OTA_URL, request->url); }
    if (err == ESP_OK) {
        err = sys_storage_set_blob(STORAGE_NS_OTA, STORAGE_KEY_OTA_SHA256, request->sha256,
                                   sizeof(request->sha256));
    }
    if (err == ESP_OK) {
        err = sys_storage_set_u32(STORAGE_NS_OTA, STORAGE_KEY_OTA_SIZE, request->size_bytes);
    }
    if (err == ESP_OK && request->version[0] != '\0') {
        err = sys_storage_set_str(STORAGE_NS_OTA, STORAGE_KEY_OTA_VERSION, request->version);
    }
    return err == ESP_OK ? sys_storage_set_u8(STORAGE_NS_OTA, STORAGE_KEY_OTA_KIND, (uint8_t)request->kind)
                         : err;
}

esp_err_t sys_storage_ota_request_get(sys_storage_ota_request_t *out)
{
    if (out == NULL) { return ESP_ERR_INVALID_ARG; }
    memset(out, 0, sizeof(*out));
    uint8_t kind = 0;
    esp_err_t err = sys_storage_get_u8(STORAGE_NS_OTA, STORAGE_KEY_OTA_KIND, &kind);
    if (err != ESP_OK) { return err; }
    out->kind = (storage_ota_kind_t)kind;
    if (slot_of(out->kind) == NULL) { return ESP_ERR_NOT_FOUND; }
    err = sys_storage_get_str(STORAGE_NS_OTA, STORAGE_KEY_OTA_URL, out->url, sizeof(out->url));
    if (err == ESP_OK) {
        err = sys_storage_get_blob(STORAGE_NS_OTA, STORAGE_KEY_OTA_SHA256, out->sha256, sizeof(out->sha256));
    }
    if (err == ESP_OK) { err = sys_storage_get_u32(STORAGE_NS_OTA, STORAGE_KEY_OTA_SIZE, &out->size_bytes); }
    if (err != ESP_OK) { return err; }
    err = sys_storage_get_str(STORAGE_NS_OTA, STORAGE_KEY_OTA_VERSION, out->version, sizeof(out->version));
    return err == ESP_ERR_NOT_FOUND ? ESP_OK : err;
}

esp_err_t sys_storage_ota_request_clear(void)
{
    static const char *const keys[] = {
        STORAGE_KEY_OTA_KIND, STORAGE_KEY_OTA_URL,     STORAGE_KEY_OTA_SHA256,
        STORAGE_KEY_OTA_SIZE, STORAGE_KEY_OTA_VERSION,
    };
    for (size_t k = 0; k < sizeof(keys) / sizeof(keys[0]); k++) {
        esp_err_t err = sys_storage_erase(STORAGE_NS_OTA, keys[k]);
        if (err != ESP_OK && err != ESP_ERR_NOT_FOUND) { return err; }
    }
    return ESP_OK;
}

esp_err_t sys_storage_ota_result_set(storage_ota_result_t result)
{
    return sys_storage_set_u8(STORAGE_NS_SYS, STORAGE_KEY_LAST_OTA_RESULT, (uint8_t)result);
}

storage_ota_result_t sys_storage_ota_result_get(void)
{
    uint8_t held = STORAGE_OTA_RESULT_NONE;
    if (sys_storage_get_u8(STORAGE_NS_SYS, STORAGE_KEY_LAST_OTA_RESULT, &held) != ESP_OK ||
        held > STORAGE_OTA_RESULT_REFUSED) {
        return STORAGE_OTA_RESULT_NONE;
    }
    return (storage_ota_result_t)held;
}

esp_err_t sys_storage_ota_boot_recovery(void)
{
    const esp_partition_t *factory =
        esp_partition_find_first(ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_APP_FACTORY, NULL);
    const esp_partition_t *otadata =
        esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_OTA, NULL);
    if (factory == NULL || otadata == NULL) { return ESP_ERR_NOT_FOUND; }
    // esp_ota_set_boot_partition(factory) minus its RSA check of the recovery app (KEHOACH 7.6).
    return esp_partition_erase_range(otadata, 0, otadata->size);
}

esp_err_t sys_storage_ota_boot_app(void)
{
    const esp_partition_t *app = slot_of(STORAGE_OTA_KIND_FIRMWARE);
    return app == NULL ? ESP_ERR_NOT_FOUND : esp_ota_set_boot_partition(app);
}

bool sys_storage_ota_app_sound(void)
{
    const esp_partition_t *app = slot_of(STORAGE_OTA_KIND_FIRMWARE);
    if (app == NULL) { return false; }
    const esp_partition_pos_t at = {.offset = app->address, .size = app->size};
    esp_image_metadata_t image;
    return esp_image_verify(ESP_IMAGE_VERIFY_SILENT, &at, &image) == ESP_OK;
}

bool sys_storage_ota_app_rolled_back(void)
{
    const esp_partition_t *app = slot_of(STORAGE_OTA_KIND_FIRMWARE);
    esp_ota_img_states_t state;
    return app != NULL && esp_ota_get_state_partition(app, &state) == ESP_OK && state == ESP_OTA_IMG_ABORTED;
}

bool sys_storage_ota_pending(void)
{
    esp_ota_img_states_t state;
    return esp_ota_get_state_partition(esp_ota_get_running_partition(), &state) == ESP_OK &&
           state == ESP_OTA_IMG_PENDING_VERIFY;
}

esp_err_t sys_storage_ota_confirm(void)
{
    return sys_storage_ota_pending() ? esp_ota_mark_app_valid_cancel_rollback() : ESP_OK;
}

static uint8_t partial_bits(void)
{
    uint8_t bits = 0;
    return sys_storage_get_u8(STORAGE_NS_OTA, STORAGE_KEY_OTA_PARTIAL, &bits) == ESP_OK ? bits : 0;
}

static esp_err_t mark_partial(storage_ota_kind_t kind, bool partial)
{
    const uint8_t bits = partial_bits();
    const uint8_t mask = (uint8_t)(1u << kind);
    const uint8_t next = partial ? (uint8_t)(bits | mask) : (uint8_t)(bits & ~mask);
    return next == bits ? ESP_OK : sys_storage_set_u8(STORAGE_NS_OTA, STORAGE_KEY_OTA_PARTIAL, next);
}

bool sys_storage_ota_partial(void)
{
    return partial_bits() != 0;
}

esp_err_t sys_storage_ota_partial_clear(void)
{
    return partial_bits() == 0 ? ESP_OK : sys_storage_set_u8(STORAGE_NS_OTA, STORAGE_KEY_OTA_PARTIAL, 0);
}

esp_err_t sys_storage_ota_begin(storage_ota_kind_t kind, uint32_t size_bytes, sys_storage_ota_writer_t **out)
{
    if (out == NULL || size_bytes == 0) { return ESP_ERR_INVALID_ARG; }
    if (s_writer.open) { return ESP_ERR_INVALID_STATE; }
    const esp_partition_t *slot = slot_of(kind);
    if (slot == NULL) { return ESP_ERR_NOT_FOUND; }
    if (size_bytes > slot->size) { return ESP_ERR_INVALID_SIZE; }
    if (kind == STORAGE_OTA_KIND_VISION && size_bytes <= STORAGE_VISION_HEADER_BYTES) {
        return ESP_ERR_INVALID_SIZE;
    }
    s_writer = (sys_storage_ota_writer_t){.kind = kind, .slot = slot, .size_bytes = size_bytes};
    if (kind == STORAGE_OTA_KIND_VISION) {
        s_writer.head = heap_caps_calloc(1, STORAGE_VISION_HEADER_BYTES, MALLOC_CAP_8BIT);
        if (s_writer.head == NULL) { return ESP_ERR_NO_MEM; }
    }
    s_writer.hash = psa_hash_operation_init();
    if (psa_hash_setup(&s_writer.hash, PSA_ALG_SHA_256) != PSA_SUCCESS) {
        release_head(&s_writer);
        return ESP_ERR_NO_MEM;
    }
    // The mark goes ahead of the erase: a power cut halfway still reads as nothing to go back to.
    esp_err_t err = mark_partial(kind, true);
    if (err == ESP_OK) {
        err = kind == STORAGE_OTA_KIND_FIRMWARE
                  ? esp_ota_begin(slot, size_bytes, &s_writer.app)
                  : esp_partition_erase_range(slot, 0,
                                              (size_bytes + SECTOR_BYTES - 1) / SECTOR_BYTES * SECTOR_BYTES);
    }
    if (err != ESP_OK) {
        psa_hash_abort(&s_writer.hash);
        release_head(&s_writer);
        return err;
    }
    s_writer.open = true;
    *out = &s_writer;
    ESP_LOGI(TAG, "writing %" PRIu32 " bytes into %s", size_bytes, slot->label);
    return ESP_OK;
}

esp_err_t sys_storage_ota_write(sys_storage_ota_writer_t *writer, const void *data, size_t bytes)
{
    if (writer != &s_writer || !writer->open || data == NULL) { return ESP_ERR_INVALID_ARG; }
    if (bytes > writer->size_bytes - writer->written) { return ESP_ERR_INVALID_SIZE; }
    esp_err_t err = ESP_OK;
    if (writer->kind == STORAGE_OTA_KIND_FIRMWARE) {
        err = esp_ota_write(writer->app, data, bytes);
    } else if (writer->head != NULL) {
        err = write_past_head(writer, data, bytes);
    } else {
        err = esp_partition_write(writer->slot, writer->written, data, bytes);
    }
    if (err != ESP_OK) { return err; }
    if (psa_hash_update(&writer->hash, data, bytes) != PSA_SUCCESS) { return ESP_FAIL; }
    writer->written += (uint32_t)bytes;
    return ESP_OK;
}

esp_err_t sys_storage_ota_end(sys_storage_ota_writer_t *writer,
                              const uint8_t sha256[STORAGE_OTA_SHA256_BYTES])
{
    if (writer != &s_writer || !writer->open || sha256 == NULL) { return ESP_ERR_INVALID_ARG; }
    uint8_t digest[STORAGE_OTA_SHA256_BYTES];
    size_t digest_bytes = 0;
    esp_err_t err = writer->written == writer->size_bytes ? ESP_OK : ESP_ERR_INVALID_SIZE;
    if (psa_hash_finish(&writer->hash, digest, sizeof(digest), &digest_bytes) != PSA_SUCCESS) {
        err = ESP_FAIL;
    }
    if (err == ESP_OK && memcmp(digest, sha256, sizeof(digest)) != 0) { err = ESP_ERR_INVALID_CRC; }
    if (writer->kind == STORAGE_OTA_KIND_FIRMWARE && err == ESP_OK) {
        // esp_ota_end checks the image and, in a signing build, its signature against the bootloader's key.
        err = esp_ota_end(writer->app);
    } else if (writer->kind == STORAGE_OTA_KIND_FIRMWARE) {
        esp_ota_abort(writer->app);
    }
    // The header goes in only now, so a vision slot cut short never reads as an image (KEHOACH 7.6).
    if (err == ESP_OK && writer->head != NULL) {
        err = esp_partition_write(writer->slot, 0, writer->head, STORAGE_VISION_HEADER_BYTES);
    }
    release_head(writer);
    writer->open = false;
    if (err == ESP_OK && mark_partial(writer->kind, false) != ESP_OK) {
        ESP_LOGW(TAG, "%s is whole but still marked partial", writer->slot->label);
    }
    return err;
}

void sys_storage_ota_abort(sys_storage_ota_writer_t *writer)
{
    if (writer != &s_writer || !writer->open) { return; }
    if (writer->kind == STORAGE_OTA_KIND_FIRMWARE) { esp_ota_abort(writer->app); }
    psa_hash_abort(&writer->hash);
    release_head(writer);
    writer->open = false;
}
