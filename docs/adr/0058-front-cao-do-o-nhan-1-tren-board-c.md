# ADR-0058 — Front cao độ SwiftF0 chạy ở nhân 1 trên board C, chọn bằng Kconfig

- **Trạng thái**: Chấp nhận (chủ repo 19/12: "ok chuyển front cao độ sang nhân 1 cho board C đi")
- **Ngày**: 2026-12-19
- **Liên quan**: KẾ HOẠCH §3.11, §5.1, §5.2, §5.6; ADR-0027; TASKS E16-T82; `docs/measurements/board_c.md` §13.3, §13.5;
  `docs/measurements/latency.md` §31

---

## Bối cảnh

Trên board C, quyết định của lệnh tới 1,5–4 s sau câu, trong khi board B khoảng 0,9 s. `top` trên 0.1.38 cho thấy lúc đứng yên `nhan_task`
đã chiếm 52,6% nhân 0 cho việc mỗi bước (log-mel, cao độ, mạng `vad`, `wake`), các task khác cộng lại ~8%. Việc chấm lệnh chỉ còn ~39%
nhân 0. Nhân 1 bận 22%, rảnh 78%.

KẾ HOẠCH §5.6 cấm chuyển việc sang nhân 1, để giữ hạn cứng 16 ms của `thu_task` và `sach_task`. Front SwiftF0 (`dsp_spec/swift_front`) là
phần lớn nhất của việc mỗi bước mà không phải mạng: ba FFT, căn bậc hai, log, ~2,4 ms mỗi bước. Nó thuần DSP, không chạy đồ thị esp-dl, nên
không dính lỗi "hai đồ thị esp-dl trên hai nhân" của `latency.md` §33.

## Các phương án

| Phương án | Được | Mất |
|---|---|---|
| Giữ như cũ | không đổi gì | lời đáp 1,5–4 s |
| Rút phần dẫn 2 s | bớt ~0,9 s việc mỗi cửa sổ | phải học lại mạng lệnh, độ chính xác phải đo lại |
| Front làm trong `sach_task` và gửi theo `q_clean` | không thêm task | mỗi khung thêm 1,5 KB, `q_clean` 192 khung thêm ~295 KB PSRAM |
| **Task phụ `cao_task` ở nhân 1, ưu tiên 1, làm front của từng hop `nhan_task` trao** | nhân 0 bớt ~2,4 ms mỗi bước; chỉ một hop đang chờ, không thêm hàng đợi lớn | thêm một task ở nhân 1; vùng làm việc của front ghi rồi đọc lại PSRAM lúc nhân 0 chạy mạng |

## Quyết định

- **Cờ:** Kconfig `SVC_LISTEN_FRONT_FAR`, mặc định tắt, lớp `sdkconfig.board_c` bật. Cờ đổi danh sách nguồn của `svc_listen`:
  `src/front_far.c` hay `src/front_here.c`, cùng một mặt trong (`front_give`, `front_take`, `front_reset`), không rẽ nhánh theo cờ.
- **Task:** `cao_task` ghim nhân 1, ưu tiên 1, dưới `thu` 17 và `sach` 16, tạo trong `main/app_tasks.c` như `phu_task`. Nó chờ việc trong
  `svc_listen_front_serve`.
- **Trao việc:** đầu mỗi bước, `nhan_task` lấy khung front của hop trước, đã xong trong lúc nó làm bước trước, rồi chép hop này vào ô việc
  ở RAM nội và đánh thức `cao_task`. Tới chỗ cao độ, nó đặt khung của hop trước vào lô của CNN, nên thứ tự và từng số của cao độ y như khi
  tự tính, chỉ trễ thêm một bước (16 ms). Chờ kết quả của chính hop ấy thì việc chấm, cùng task, mất đúng lúc chờ, và front ở nhân 1
  tốn 3,7 ms mỗi bước nên chỉ lợi ~0,7 ms (`board_c.md` §13.8). Ô việc và ngăn xếp `cao_task` ở RAM nội.
- **Phép kiểm:** vùng làm việc của front (lịch sử 2 048 mẫu, vùng FFT) vẫn ở PSRAM vì RAM nội board C không còn ~48 KB. Đó đúng là kiểu
  ghi rồi đọc lại PSRAM mà ADR-0027 thấy lệch số khi hai nhân chạy cùng lúc, chưa rõ cơ chế. Lệnh console `front check <bước>` dựng tạm một
  front thứ hai ở nhân 0, cho chạy song song trên cùng các hop và so từng bit, sau 8 bước khi lịch sử của hai bên đã như nhau. Lệch là
  board C tắt cờ.
- **Board B giữ front ở nhân 0:** hai micro, `aec`, `doa` làm nhân 1 lúc nặng nhất ~70%, thêm 2,4 ms là quá trần 80% của §5.6.
- **S31:** chưa có cao độ. Bật cờ khi có chip và `top` thấy nhân kia còn chỗ cùng UL-UNAS, Bluetooth, màn hình; S31 có 512 KB RAM nội nên
  vùng làm việc của front đặt được ở đó.

## Hệ quả

- Nhân 0 của board C bớt ~15% mỗi bước, phần cho việc chấm từ ~39% lên ~54% 🔬; nhân 1 từ 22% lên ~37%, lúc loa phát có `aec` ~50% 🔬.
- Cao độ trễ thêm một bước, 16 ms; không đổi thứ tự hay giá trị nào.
- `sach_task` chung bus MSPI và dcache với `cao_task`: µs đỉnh của nó đo lại sau khi bật, phải trong 12,8 ms của §5.6.
