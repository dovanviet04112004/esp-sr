# ADR-0050 — Cập nhật qua Wi-Fi bằng app cứu hộ và một khe app, ảnh app có chữ ký

- **Trạng thái**: Chấp nhận (chủ repo, 2026-11-30)
- **Ngày**: 2026-11-30
- **Liên quan**: KẾ HOẠCH §4, §6.1, §6.2, §7.6; ADR-0028; TASKS E13-T9; fork `esp-sr-s31` ADR-1003, S31-T3

---

## Bối cảnh

Bảng §6.1 chỉ có một khe app (ADR-0028): `models_0` 9 MiB lấy chỗ của `ota_1`. App không ghi được khe nó đang chạy:
`esp_ota_begin` từ chối, và ghi đè bằng cách khác thì mất điện giữa chừng là phải cứu bằng USB. §7.6 cũ chờ bảng có hai
khe app, nghĩa là bớt 3–4 MiB của model.

App mẫu `native_ota_example` của IDF v6.1, gồm Wi-Fi, tải HTTPS và ghi khe app, dựng cho S31 nặng 1 011 808 B. Tải HTTP
thì 1 009 584 B, vì Wi-Fi vẫn cần thư viện mã hoá. Fork S31 đo cho S31-T3.

## Các phương án

| Phương án | Được | Mất |
|---|---|---|
| A. Hai khe app A/B | firmware cũ chạy tiếp khi bản mới hỏng | thêm một khe app 3–4 MiB, bớt đúng từng ấy của model |
| **B. Một khe app cộng app cứu hộ ở khe `factory`** | ~1 MiB; app cứu hộ ghi được cả `ota_0` lẫn `models_0`, vì lúc nó chạy không gì đọc hai khe ấy | lúc cập nhật máy không nghe lệnh; bản mới hỏng thì máy chạy app cứu hộ tới khi tải lại xong |
| C. Chỉ cập nhật model qua Wi-Fi | không tốn chỗ | firmware vẫn nạp USB |

Ký ảnh app:

| Phương án | Được | Mất |
|---|---|---|
| Chỉ sha256 nhận qua MQTT | đơn giản | ai gửi được `down/ota` là đưa được firmware giả lên máy |
| **Ảnh app ký RSA-3072 (Secure Boot V2), kiểm khi cập nhật, chưa đốt eFuse** | chỉ ảnh mang chữ ký của khoá riêng mới vào máy qua Wi-Fi | thêm 4 KB chữ ký mỗi ảnh; giữ khoá riêng ngoài repo; ảnh nạp qua USB không bị kiểm |

## Quyết định

Chủ repo chọn **B**, cùng **ảnh app ký**, ngày 30/11:

- **Khe:** bảng có khe `factory` mang app cứu hộ `firmware/recovery/` và một khe `ota_0` mang firmware sản phẩm.
- **Luồng cập nhật:**
  - Firmware sản phẩm nhận `down/ota` (`ota_manifest`), ghi yêu cầu vào NVS `ota`, đặt khởi động là `factory` rồi khởi
    động lại.
  - App cứu hộ tải ảnh qua `net_ota` vào khe của `kind`: `FIRMWARE` là `ota_0`, `MODELS` là `models_0`. Ghi flash đi qua
    `sys_storage`, như mọi lần ghi flash (CLAUDE.md §4.1). sha256 và cỡ phải khớp yêu cầu; ảnh app còn phải đúng chữ ký.
  - Xong thì app cứu hộ ghi `sys/last_ota_result` và đặt khởi động về `ota_0`. Yêu cầu firmware còn giữ tới khi firmware
    mới xác nhận; yêu cầu model xoá ngay.
- **Rollback của bootloader:** firmware mới tự kiểm lúc khởi động rồi mới xác nhận mình hợp lệ, rồi xoá yêu cầu. Chưa
  xác nhận mà khởi động lại thì bootloader quay về `factory`; app cứu hộ ghi `ROLLED_BACK` và chờ `down/ota` mới.
- **App cứu hộ thử lại `ota_0`** (chủ repo, 01/12): hết `NET_OTA_APP_RETRY_S` giây sau rollback mà không có `down/ota`,
  nó khởi động lại `ota_0` nếu ảnh còn đúng. Không vậy thì một firmware tốt chỉ thiếu Wi-Fi lúc khởi động, hay một board
  mới nạp USB chưa có Wi-Fi, nằm mãi ở app cứu hộ và thôi nghe lệnh tới khi host gửi lại ảnh.
- **App cứu hộ nghe MQTT:** nó dùng lại `net_mqtt`, báo `up/status` và nhận `down/ota` khi đang chờ. Một khe app không
  có firmware cũ để quay về, nên đây là đường duy nhất để thay một firmware hỏng mà không cần USB.
- **Tải:** HTTPS khi URL là `https://`, HTTP khi là `http://`; ảnh app đằng nào cũng phải đúng chữ ký.
- **Khoá riêng** nằm ngoài repo, đường dẫn đọc từ `sdkconfig.secrets`, như mật khẩu của bàn thử. App cứu hộ kiểm ảnh
  mới bằng khoá công khai trong chữ ký của chính nó, nên nó ký cùng khoá. Bootloader không kiểm lúc khởi động: kiểu RSA
  chỉ có phép kiểm ấy khi bật Secure Boot phần cứng (`SECURE_SIGNED_ON_BOOT_NO_SECURE_BOOT` của IDF chỉ dành cho ECDSA).
- **Mặc định tắt.** Kconfig `SYS_STORAGE_OTA` và `APP_OTA_ENABLE` bật cơ chế cho bản dựng có bảng đủ khe. Bảng §6.1 của
  S3 chưa có khe `factory`, nên bản dựng S3 chưa bật. Fork S31 bật nó với bảng của ADR-1003.

## Hệ quả

- Firmware sản phẩm của bản dựng có OTA mang thêm phần nhận `down/ota` và phần xác nhận ảnh mới (`main/app_ota.c`).
- `net_ota` là component L3 của §4 từ trước nay mới có code. `host` có `make ota`.
- Đổi bảng phân vùng vẫn phải nạp qua USB: bảng không đi qua OTA được.
- **Xét lại** khi:
  - S3 đổi bảng để có khe `factory`;
  - một bản dựng có đủ flash cho hai khe app;
  - hoặc phải giấu nội dung firmware trên đường truyền mà HTTPS không đủ, ví dụ khi cần mã hoá flash.
