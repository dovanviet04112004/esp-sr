# ADR-0051 — S3 có khe `factory`: 1 MiB lấy từ đuôi `models_0`, bật OTA cho bản dựng S3

- **Trạng thái**: Chấp nhận (chủ repo, 2026-12-04: "ok làm luôn bật ota cho s3 đi")
- **Ngày**: 2026-12-04
- **Liên quan**: KẾ HOẠCH §6.1, §7.6, §10.10; ADR-0028, ADR-0050; TASKS E13-T9, E16-T19

---

## Bối cảnh

ADR-0050 chọn OTA qua app cứu hộ ở khe `factory` 1 MiB và để bản dựng S3 tắt, vì bảng §6.1 không có khe ấy. Nó hẹn xét
lại khi S3 đổi bảng. Chủ repo muốn đưa model học trên web xuống board qua Wi-Fi (E16-T19), nên S3 cần khe `factory`.

Bảng S3 kín chỗ: chỉ còn 64 KiB cuối flash. Cỡ đo ngày 04/12:

| Khe | Cỡ khe | Đang chứa |
|---|---|---|
| `ota_0` | 3 MiB | firmware 2,18–2,47 MB (bản board C lớn nhất) |
| `models_0` | 9 MiB | ảnh tiếng nói ~5,3–5,7 MiB với speaker b0; 8,91 MiB với b3 |
| `vision_0` | 3,25 MiB | ảnh `detect` 2,83 MiB |
| `storage` | 0,5 MiB | `set.json`, `vi.json` |

App cứu hộ S3 nặng ~0,97 MB, chưa tính 4 KiB chữ ký.

## Các phương án

| Phương án | Được | Mất |
|---|---|---|
| **A. `factory` ở 0xB20000, `models_0` còn 8 MiB** | `models_0`, `vision_0`, `storage`, `nvs` giữ nguyên offset: ảnh model đang có vẫn đọc được, chỉ cần nạp lại bảng, bootloader, app cứu hộ và firmware | speaker b3 (ảnh 8,91 MiB) không còn vừa; còn ~2,3 MiB cho `ns` NSNet L hay `synth` với b0 |
| B. `factory` ở đầu như fork S31 | giống bảng S31 | mọi khe dời chỗ: nạp lại cả ảnh model, ảnh thị giác, `storage`; ngưỡng và bộ lệnh lấy lại từ broker |
| C. Bớt `vision_0` | không đụng `models_0` | ảnh `detect` 2,83 MiB không còn vừa nếu bớt 1 MiB |
| D. Bớt `ota_0` | — | chỉ dư ~0,6 MiB, không đủ 1 MiB |

## Quyết định

**A.** Bảng S3:

```csv
ota_0,      app,  ota_0,    0x20000,   0x300000,
models_0,   data, 0x40,     0x320000,  0x800000,
factory,    app,  factory,  0xB20000,  0x100000,
vision_0,   data, 0x43,     0xC20000,  0x340000,
```

- Bản dựng S3 bật `APP_OTA_ENABLE`. Bootloader đã có rollback (`BOOTLOADER_APP_ROLLBACK_ENABLE`).
- Nạp USB ghi firmware sản phẩm vào `ota_0` và app cứu hộ vào `factory` một cách tường minh. Khi bảng có khe `factory`,
  `idf.py` mặc định coi `factory` là khe khởi động, nên dòng ứng dụng của `flash_args` không được dùng nguyên.
- `otadata` vẫn không ghi khi nạp USB. Board có `otadata` trống thì khởi động `factory`; app cứu hộ thấy không có yêu cầu
  và `ota_0` đúng thì đặt khởi động về `ota_0` rồi khởi động lại: một lần ghé vài giây.
- Ký bằng chung khoá RSA-3072 của fork S31, nằm ngoài cả hai repo, đường dẫn ở `firmware/sdkconfig.secrets` của mỗi repo:
  một khoá cho mọi board của chủ repo. Mất khoá là mọi board ký bằng nó chỉ cập nhật lại được bằng USB, nên chủ repo
  giữ một bản sao.

## Hệ quả

- `make product SPEAKER=b3` không còn đóng ảnh được: `pack_models` từ chối ảnh lớn hơn khe. Quay lại b3 thì phải đổi bảng.
- Board B và C nạp lại bằng cáp một lần: bảng phân vùng không đi qua OTA được (§6.1).
- Từ đó `make ota` và rollout của web (E16-T19) đưa được `MODELS` và `FIRMWARE` xuống board S3 qua Wi-Fi.
- **Xét lại** khi một model mới cần hơn 8 MiB, hay khi có board flash 32 MB.
