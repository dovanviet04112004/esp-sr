# ADR-0056 — Firmware chỉ gộp phép và nhân esp-dl mà các mạng trong khoá dùng

- **Trạng thái**: Chấp nhận (chủ repo 18/12: "ok triển khai rule cho các model giờ và sau và các dự án sau", "ổn hợp lí thì chốt thôi")
- **Ngày**: 2026-12-18
- **Liên quan**: KẾ HOẠCH §4.5.6, §6.3; ADR-0053 (một khoá mỗi chip); ADR-1005 của fork S31; TASKS E11-T68, S31-T20 của fork;
  `measurements/budget.md` mục "Cỡ app trên flash"

---

## Bối cảnh

Bảng tạo module của esp-dl 3.3.14 đăng ký mọi phép nó có, và mỗi phép tích chập kéo theo mọi nhân của nó (8 bit, 16 bit, W8A16, thẳng hàng hay
không, có bias hay không, từng hàm kích hoạt), nên app gộp cả mã không mạng nào gọi. Ở app S31 esp-dl chiếm 1 559 144 B; ở S3 app board C đã
2 822 144 B của khe 3 MiB. S31 với flash 16 MB và lượng tử theo kênh cần lấy chỗ cho model từ chính app (ADR-1005 của fork).

esp-dl có sẵn đường bỏ bớt: mỗi component kê phép và nhân trong một tệp `compile_req.yml` (`cmake/compile_register.cmake`), lúc dựng nó chỉ
biên dịch những thứ ấy. Nhân của một tích chập chọn lúc chạy theo khoá đóng từ chính tích chập ấy (kiểu số, nhóm, cỡ nhân, bias, hàm kích hoạt,
theo kênh, số kênh chia hết làn) qua `spec/select/Conv.yml`; mọi thứ khoá cần đều nằm trong tệp `.espdl`.

## Các phương án

| Phương án | Được | Mất |
|---|---|---|
| Giữ cả esp-dl | model nào cũng nạp được không cần firmware mới | ~0,6 MB mỗi app, S31 không đủ chỗ cho model |
| Bỏ theo họ kiểu số không dùng | giữ mọi loại phép | lợi ít hơn; VAD và `detect` vẫn cần nhân 16 bit và W8A16 |
| **Danh sách sinh từ khoá** | lợi đủ (đo dưới đây), không ai viết tay | model mang phép mới cần firmware mới |

## Quyết định

- `python -m srpipe.export.espdl_ops` (`make espdl-ops`) đọc mọi `.espdl` trong khoá của chip, gom phép theo tên của `spec/ops.yml` và nhân theo
  luật của `Conv.yml` bằng chính hàm đóng khoá của esp-dl, cộng phép esp-dl mà op riêng của `ai_engine` gọi vào (`BiasNorm` gọi `RMSNormalization`;
  `ConvLut`, `UpsampleConcatConv`, `C3k2Block` gọi nhân tích chập). Kết quả là `firmware/components/ai_engine/espdl_ops.<chip>.yml`, tệp sinh
  được commit, ghi sha256 của từng mạng đã đọc.
- Kconfig `AI_ENGINE_ESPDL_LISTED` bật ở cấu hình sản phẩm (`sdkconfig.defaults`); `ai_engine` trao tệp cho esp-dl. App thử nạp model đủ loại
  nên để tắt.
- Mỗi lần deploy ghi khoá, `update_lock` sinh lại danh sách. `pack_models` từ chối đóng ảnh khi một mạng trong khoá không nằm trong danh sách.
- Danh sách ghi `firmware`: bản firmware cũ nhất gộp đủ những gì nó kê, 0.1.0 cho danh sách đầu vì mọi bản trước gộp cả esp-dl. Danh sách cần
  phép hay nhân mới thì bị từ chối tới khi `PROJECT_VER` được nâng qua mọi bản đã phát hành và chạy lại với `NEW_FIRMWARE=1`; khi ấy `firmware`
  thành bản mới. `make models-release` từ chối ảnh model đòi firmware cũ hơn số ấy, nên board chạy firmware thiếu phép không bao giờ được mời ảnh
  cần phép ấy.
- Luật này áp cho mọi model về sau và mọi chip, kể cả fork S31 (danh sách `espdl_ops.esp32s31.yml` sinh từ khoá của nó).

## Hệ quả

- App bench board B 2 297 856 → 1 708 032 B, board C 2 822 144 → 2 232 320 B, cùng commit, 0 cảnh báo.
- Thử trên board C qua OTA: lần đầu bias 64 bit của lớp 16 bit bị đọc thiếu, VAD và hai lớp của `detect` không có nhân, log ghi rõ từng khoá;
  sửa rồi mọi model nạp và chạy, không rớt khung.
- Thiếu một nhân thì mạng ấy không nạp, board vẫn chạy; nên ảnh model qua `pack_models` và board B trước khi phát hành cho board khác.
- Đổi bản esp-dl phải sinh lại danh sách: tên nhân và luật chọn có thể đổi.
