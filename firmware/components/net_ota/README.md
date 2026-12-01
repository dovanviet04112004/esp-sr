# net_ota

Tầng L3: tải ảnh của một yêu cầu cập nhật qua HTTP hay HTTPS vào khe của nó (KẾ HOẠCH §7.6, ADR-0050). Chỉ app cứu
hộ `firmware/recovery/` dùng; firmware sản phẩm không gọi.

| Mục | Nội dung |
|---|---|
| Phụ thuộc | `common`, `sys_storage` (công khai, vì `sys_storage_ota_request_t`); riêng tư `esp_http_client`, `mbedtls`, `app_update` |
| Ghi | từng khúc `NET_OTA_CHUNK_BYTES` qua `sys_storage_ota_write`; component không gọi `esp_partition_*` hay `esp_ota_*` ghi flash (CLAUDE.md §4.1) |
| Kiểm | mã HTTP 200, `Content-Length` bằng `sizeBytes`, sha256 của phần đã ghi, và với `FIRMWARE` thêm chữ ký RSA-3072 do `esp_ota_end` kiểm |
| HTTPS | tin bộ cert của ESP (`esp_crt_bundle_attach`) |
| Kết quả | một `storage_ota_result_t`: `OK` hay phép kiểm đầu tiên hỏng; người gọi ghi nó vào NVS `sys/last_ota_result` |
| Thử lại | `NET_OTA_RETRIES` lần cách `NET_OTA_RETRY_S` giây, do app cứu hộ đếm; component không có task, mỗi lúc một lần tải. Sau rollback, app cứu hộ khởi động lại `ota_0` còn đúng khi `NET_OTA_APP_RETRY_S` giây không có `down/ota` |
| Kiểm thử | `make ota` gửi ảnh thật tới board có khe `factory`; ảnh sai sha256, sai cỡ hay không chữ ký phải ra kết quả tương ứng và board quay về `ota_0` cũ |
