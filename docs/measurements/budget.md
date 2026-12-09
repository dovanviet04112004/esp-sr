# Ngân sách chạy theo module

Bảng dưới do `tools/budget.py` ghi từ CSV của `test_apps/bench_*` (TỔNG QUAN V5.0.10, TASKS E5-T13).
Chỉ số từ profile `bench`; số từ `dev` không vào bảng này.

| Module | Nhân | RAM tĩnh B | Vùng `hot` B | Vùng `cold` B | µs trung bình | µs đỉnh | % khung 16 ms | Commit | Ngày |
|---|---|---|---|---|---|---|---|---|---|
| dsp_afe aec hai micro, loa đang phát | 1 | 0 | 0 | 81360 | 5632,9 | 5705,6 | 35,2 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe aec một micro, loa đang phát | 1 | 0 | 0 | 59712 | 2809,2 | 2810,6 | 17,6 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe agc | 1 | 0 | 1216 | 0 | 257,2 | 260,9 | 1,6 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe agc chặn đỉnh mọi mẫu | 1 | 0 | 1216 | 0 | 340,8 | 356,6 | 2,1 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe balance | 1 | 0 | 2056 | 0 | 18,4 | 22,7 | 0,1 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe bss LEARN và lối ra trễ 4 s của bss_live | 1 | 0 | 5808 | 770000 | 287,0 | 455,6 | 1,8 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe bss LEARN, hai người đổi lượt | 1 | 0 | 5328 | 0 | 86,3 | 255,0 | 0,5 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe bss chia ở chính diện | 1 | 0 | 5328 | 0 | 25,5 | 30,1 | 0,2 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe chuỗi (hpf + stft x2 + balance + doa + trộn + ns + istft + vad + agc) | 1 | 0 | 86480 | 0 | 2633,4 | 3317,7 | 16,5 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe chuỗi một micro (hpf + stft + ns + istft + vad + agc) | 1 | 0 | 76000 | 0 | 2365,6 | 2474,4 | 14,8 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe chuỗi một micro, loa đang phát (hpf + aec + stft + ns + istft + vad + agc) | 1 | 0 | 76000 | 59728 | 5443,8 | 5643,4 | 34,0 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe doa gộp phổ chéo | 1 | 0 | 4304 | 0 | 22,1 | 26,4 | 0,1 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe doa gộp và dò lưới | 1 | 0 | 4304 | 0 | 640,9 | 642,6 | 4,0 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe gsc học | 1 | 0 | 4160 | 0 | 140,5 | 144,2 | 0,9 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe gsc học và đổi góc lái mỗi bước | 1 | 0 | 4160 | 0 | 485,4 | 492,3 | 3,0 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe hpf (2 kênh) | 1 | 0 | 64 | 0 | 41,1 | 45,3 | 0,3 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe ns_omlsa | 1 | 0 | 33288 | 0 | 1704,7 | 1896,0 | 10,7 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_afe vad | 1 | 0 | 2640 | 0 | 138,0 | 175,3 | 0,9 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_spec istft | 1 | 0 | 11856 | 0 | 158,0 | 162,0 | 1,0 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_spec stft (2 kênh) | 1 | 0 | 18032 | 0 | 283,7 | 287,0 | 1,8 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_spec log-mel (80 dải) | 0 | 0 | 3680 | 0 | 87,7 | 93,3 | 0,5 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_spec pitch Kaldi (vùng làm việc PSRAM) | 0 | 0 | 158496 | 0 | 2101,6 | 2202,2 | 13,1 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_spec spk_fbank (72 băng) một cửa sổ speaker | 0 | 0 | 0 | 59568 | 79155,3 | 79157,0 | 494,7 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_spec swift_dims ba chiều cao độ của SwiftF0 | 0 | 0 | 656 | 0 | 44,2 | 68,7 | 0,3 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| dsp_spec swift_front ba STFT của SwiftF0 (vùng làm việc PSRAM) | 0 | 0 | 60160 | 0 | 2375,5 | 2463,5 | 14,8 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |
| lang_vi lexicon_entry một lệnh ba vùng lúc nạp bộ lệnh | 0 | 0 | 0 | 0 | 1183,0 | 1188,0 | 7,4 | `contract-v1-2393-g5fc759f4` | 2026-11-11 |

Tổng nhân 1: trung bình 16,5%, đỉnh cộng dồn 20,7% một khung (mục tiêu KẾ HOẠCH §5.6: trung bình ≤ 50%, đỉnh một khung ≤ 80%); gồm dsp_afe chuỗi (hpf + stft x2 + balance + doa + trộn + ns + istft + vad + agc).
Tổng nhân 0: trung bình 15,7%, đỉnh cộng dồn 16,4% một khung (mục tiêu KẾ HOẠCH §5.6: trung bình ≤ 70%); gồm dsp_spec log-mel (80 dải), dsp_spec swift_dims ba chiều cao độ của SwiftF0, dsp_spec swift_front ba STFT của SwiftF0 (vùng làm việc PSRAM).

## Việc theo lệnh, không theo khung

Việc chạy một lần mỗi lệnh hay lúc nạp, không nằm trong nhịp 16 ms nên không vào bảng trên. Số đo trên board B,
profile `bench`, ghi tay từ `measurements/latency.md` §27.

| Việc | Nhân | Khi nào | Thời gian | RAM nội | PSRAM | Commit | Ngày |
|---|---|---|---|---|---|---|---|
| `speaker`: một lần xác minh, `spk_fbank` + b0 + chấm Z-norm với 8 mẫu giọng (`xac_task`) | 0 | mỗi lệnh được nhận, khi kiểm người nói bật | 1256,7 ms trung bình, 1257,9 ms đỉnh | 0 B thêm | 0 B thêm | `7c77692` | 2026-10-11 |
| trong đó `spk_fbank` một cửa sổ 1,5 s | 0 | như trên | 79,3 ms | 0 B thêm | 0 B thêm | `7c77692` | 2026-10-11 |
| trong đó mạng b0, trọng số đọc thẳng từ flash | 0 | như trên | 1173,7 ms | 0 B thêm | 0 B thêm | `7c77692` | 2026-10-11 |
| `speaker` lúc nạp: dựng b0 cùng một lần chạy thử | 0 | lúc boot | 1783 ms | 0 | 2 134 920 B: tensor, bảng `exp` của Softmax | `7c77692` | 2026-10-11 |
| `speaker` lúc nạp: `spk_fbank_init` | 0 | lúc boot | ~141 ms | 0 | 59 568 B vùng làm việc, đo bằng `bench_afe` | `6521d03` | 2026-10-11 |
| `svc_listen_hold`: chép 1,5 s cuối cửa sổ sang ô xác minh, cộng hai tổng bình phương của cửa sổ lệnh (`nhan_task`) | 0 | mỗi lệnh được nhận, khi kiểm người nói bật | 3,66 ms trung bình, 4,47 ms đỉnh, 170 lần | 0 B thêm | 0 B thêm | `898a1ba` | 2026-10-13 |
| `detect`: một ảnh qua `ai_engine_detect_run`: letterbox của esp-dl, YOLO26n S = 512 trọng số đọc thẳng từ flash, `decode.c` (app thử của `ai_engine`, profile `detect`) | 0 | mỗi ảnh (E15-T7) | 2 658 ms trung bình, 2 690 ms đỉnh, 8 ảnh | 320 B thêm lúc chạy | 11 152 B thêm lúc chạy | `38a87388` | 2026-10-30 |
| `detect` lúc nạp: `ai_engine_detect_load`, ánh xạ `vision_0`, sha256 của 2,85 MiB, dựng mạng | 0 | lúc boot và mỗi lần đổi model | 2 965 ms | 6 132 B; 5 808 B ở lại sau lần gỡ đầu | 2 825 888 B: tensor và đồ thị | `38a87388` | 2026-10-30 |
| `svc_vision_quality_check`: chấm ảnh vừa chụp trên khung RGB888 384 × 512 ở PSRAM, sau `detect` (`nhin_task`, KẾ HOẠCH §3.19), `checkMs` của bản ghi trên board C | 0 | mỗi ảnh chụp | 0.1.14 cộng 64 bit mỗi điểm: 93–94 ms; 0.1.15 cộng 32 bit theo dòng: 62–64 ms, 3 ảnh mỗi bản gọi bằng `make photo`; 0.1.15 gọi bằng nút Chụp trên web: 63–69 ms (B343/5–8), riêng ảnh đầu sau 20 phút nghỉ (B343/4) 111 ms, chưa rõ vì sao 🔬 | 0 B | 1 152 B vùng 3 dòng độ sáng và 256 B khung, lấy một lần lúc khởi động | `1a6feb69` | 2026-12-09 |
| `dsp_nav` trong `do_task` trên board C (firmware 0.1.18, profile `bench`, KẾ HOẠCH §3.20): từng mẫu IMU, từng `RMC`, mỗi nhịp phát lại vị trí bây giờ; log `positioning:` của `svc_sensors` | 0 | mỗi nhịp `nav.tick_ms` (100 ms) | 6,93 ms trung bình một nhịp, 6 002 nhịp trong 600 s: ~6,9 % nhân 0; 269 ms đỉnh ở nhịp dồn hàng sau lượt `detect` giữ nhân 0 | 0 B (ngăn xếp `do_task` ở PSRAM) | 36 064 B vùng làm việc | `ab3efd66` | 2026-12-09 |

- "0 B thêm" là heap còn trống trước và sau lần xác minh đầu tiên sau nạp; ca chuỗi đỏ nếu lệch một byte.
- Hai dòng `detect` ghi tay từ `measurements/detect.md` §3 và §7, run `20261030_38a8738-dirty_37f714`: RAM nội và PSRAM
  là heap còn trống quanh lần nạp và đáy của nó trong 8 lần chạy. `nhin_task` chưa có (E15-T7); một ảnh giữ nhân 0
  ~2,7 s. Cạnh sản phẩm thì chỗ chật là RAM nội (`measurements/ram.md` §5).
- Thời gian chấm ảnh là giờ đồng hồ của `nhin_task`, ưu tiên dưới chuỗi nghe, nên gồm cả lúc bị chuỗi nghe chen; phần lớn là đọc 576 KB ảnh từ PSRAM và tính trên 196 608 điểm. Tiếng báo đến sau `detect` chừng ấy, người nghe không nhận ra.
- Một lần chạy b0 giữ nhân 0 ~1,26 s, ở ưu tiên 3 dưới mọi task theo nhịp khung và theo mạng (KẾ HOẠCH §5.2).
