# ADR-0053 — Một khoá model và một thư mục model cho mỗi chip

- **Trạng thái**: Chấp nhận (chủ repo, 2026-12-14: chọn "Khoá theo chip")
- **Ngày**: 2026-12-14
- **Liên quan**: KẾ HOẠCH §3.14, §4, §6.3; ADR-0046; fork `esp-sr-s31`: KẾ HOẠCH S31 §3.14, TASKS_S31 S31-T6

---

## Bối cảnh

ADR-0046 cho `ml/` lượng tử và chấm cho chip mà tiến trình chọn, kết quả của S31 ở `<run>/int8_esp32s31/`. Bước deploy thì
chưa theo chip: `update_lock` và `pack_models` ghi đọc đúng một khoá, `contracts/models.lock.json`, và đúng một thư mục,
`firmware/models/`. Một lệnh deploy với `SRPIPE_CHIP=esp32s31` sẽ ghi đồ thị S31 lên đồ thị S3 và đổi hàng khoá của S3.
Vì thế `detect`, `wake`, `pitch`, `command` và `speaker` đã có hàng S31 qua cửa mà chưa hàng nào được xuất cho S31
(`measurements/esp32s31/detect.md` của fork), và fork S31 chưa có ảnh model nào nạp được lên chip.

`.espdl` của S3 không chạy trên S31: bias int8 20 bit so với 32 bit, làm tròn nửa lên so với nửa về chẵn (KẾ HOẠCH S31
§3.14).

## Các phương án

| Phương án | Được | Mất |
|---|---|---|
| **A. Khoá theo chip**: `chip.yaml` ghi tên khoá và thư mục model của mỗi chip | S3 giữ nguyên tên và từng byte; khoá S31 chỉ nằm ở fork, merge từ `esp-sr` không đụng nó; một lệnh của S31 không thể chạm bộ S3 | hai file khoá, hai cây thư mục model |
| B. Một khoá, hàng mang hậu tố chip (`wake@esp32s31`) | một file | S3 và S31 lẫn trong một khoá; fork thêm hàng vào file mà `esp-sr` cũng sửa, nên merge hay xung đột; mọi chỗ đọc khoá phải lọc theo chip |

## Quyết định

Chọn **A** (chủ repo, 14/12).

1. Mỗi chip trong `ml/configs/common/chip.yaml` khai `lock` (dưới `contracts/`) và `models` (dưới `firmware/`): S3 là
   `models.lock.json` và `models`, như cũ; S31 là `models.lock.esp32s31.json` và `models_esp32s31`.
2. `pack_models.LOCK`, `pack_models.MODELS` lấy từ chip của tiến trình; `update_lock` và mọi lệnh deploy đi qua hai tên
   ấy, nên `SRPIPE_CHIP=esp32s31` đủ cho cả xuất, khoá và đóng gói.
3. Mạng không lượng tử (trọng số float32 của `ns_ulunas`) cũng deploy riêng cho mỗi chip, từ cùng run.
4. Khoá S31 chỉ ở fork; `esp-sr` không có file ấy.

## Hệ quả

- S3 không đổi bit nào: cùng khoá, cùng thư mục, cùng ảnh.
- Fork S31 xuất đủ bộ model của mình bằng các lệnh deploy sẵn có cộng `SRPIPE_CHIP=esp32s31`, rồi `pack_models` đóng ảnh
  theo `models_0` 7,6875 MiB của bảng phân vùng S31.
- Web và `worker` vẫn chỉ đọc khoá S3 (`srworker.catalog`): trang model chưa hiện bộ của S31.
