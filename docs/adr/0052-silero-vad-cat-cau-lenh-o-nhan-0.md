# ADR-0052 — Silero VAD cắt cửa sổ lệnh ở nhân 0, hàng `lstm_enc0`, GMM giữ cho `agc`, đổi qua lại lúc dựng và lúc chạy

- **Trạng thái**: Chấp nhận (chủ repo, 2026-12-14: "ok ghép theo hướng đó trên board C đi", "con fig swap đc giữa model vs
  gmm thường ấy giống mấy model khử nhiễu swap qua lại đc nhanh", "vad để ở psram thôi")
- **Ngày**: 2026-12-14
- **Liên quan**: KẾ HOẠCH §3.10, §3.14, §4.5.2, §4.5.8, §5.2, §5.3, §6.2, §6.3, §6.6, §7.3; ADR-0045, ADR-0049;
  `measurements/afe/vad.md` §8–§10; TASKS E9-T14

---

## Bối cảnh

Cờ `vad` của chuỗi là GMM của WebRTC trong `dsp_afe`. Nó gác `agc` và cắt cửa sổ lệnh của `svc_listen`. GMM không tách
lời nói với nhạc, ồn hay lời nhỏ (`vad.md` §5, §6). Trên 250 phiên `test` cắt như board (`vad.md` §8), chỉ 60,4% mẩu lệnh
nằm một mình và đủ tiếng trong cửa sổ của nó. Silero VAD 6.3 float đạt 75,0%; VADNet của ESP-SR, chạy trên board C, đạt
75,1% (`vad.md` §10).

Thang của §3.14 đã có hàng qua cửa, và giờ trên chip đã đo trên board C (`vad.md` §9):

| Hàng | Một lượt 32 ms | Đồ thị |
|---|---|---|
| mọi op int16 | 6 092 µs | |
| `ih`, `hh` W8A16 | 4 622 µs | |
| `ih`, `hh`, `enc.0` W8A16 và op `LstmCell` | 3 698 µs | 341 248 B với bảng bước 32 |
| như trên, đồ thị đọc thẳng từ flash | 8 959 µs | 21,5 KB PSRAM |

## Các phương án

| Câu hỏi | Phương án | Chọn | Vì sao |
|---|---|---|---|
| Mạng thay cờ ở đâu | cả `agc` lẫn cửa sổ, hay chỉ cửa sổ | chỉ cửa sổ | `agc` ở nhân 1 cần cờ của chính bước đang qua; mạng chạy ở nhân 0, vì hai đồ thị esp-dl trên hai nhân làm hỏng nhân 0 (`latency.md` §33). Thước của §8 đo đúng việc cắt cửa sổ |
| Đầu vào | trước `agc` (chia lại độ lợi) hay sau `agc` | sau `agc` | cùng thước, hàng `post_agc` không kém; `nhan_task` có sẵn tiếng ra sau `agc`, không cần chở độ lợi từng bước |
| Hàng | `lstm` hay `lstm_enc0`, bảng bước 16 | `minmax_w8a16_lstm_enc0_lut16` | nhanh hơn 0,6 ms, nhỏ hơn ~50 KB; trên 198 phiên `val` bằng float: 84,27% một mình đủ tiếng, 0,32% không chạm (`vad.md` §11) |
| Trọng số | PSRAM hay flash | PSRAM | chủ repo 14/12; ở flash một lượt chậm 2,4 lần |
| Chỗ PSRAM trên board C | gỡ `sb_stream`, đọc `pitch` hay `wake` từ flash, đổi bộ đệm thị giác | gỡ `sb_stream` | thứ tự gỡ của §6.6; luồng chỉ là việc của bàn thử trên board C, mẫu thu trên web đi qua thẻ |
| Đổi bộ dò | chỉ lúc dựng, hay lúc dựng và lúc chạy | cả hai, như `ns` | `make VAD=` quyết bản dựng có mạng không (và PSRAM), NVS `afe/vad_engine` chọn GMM hay mạng mà không nạp lại |

## Quyết định

- `nhan_task` gom hai bước của tiếng ra thành một lượt 512 mẫu, chạy `dsp_spec/silero_front` rồi `ai_engine_vad_step`.
  Lời khi xác suất ≥ `vad.net_threshold` (0,5) của `contracts/afe.yaml`, giữ `vad.hangover_ms` như cờ GMM. Bước đầu của
  một cặp mang quyết định của lượt trước, bước sau mang lượt vừa chạy; `quant.per_hop` của bản soi gương theo đúng luật
  ấy. Bước điếc có cờ 0; đứt `seq` thì front, trạng thái LSTM, nửa lượt và bộ giữ về đầu.
- Kconfig `AI_ENGINE_VAD_BACKEND` (`none` | `silero`), `make VAD=`; `sdkconfig.board_c` chọn `silero` và tắt
  `NET_STREAM_ENABLE`, `VAD=none` bật lại luồng.
- NVS `afe/vad_engine` gieo 1, đổi bằng `SET_CONFIG`; bản dựng không có mạng từ chối 1.
- Khoá model có hàng `vad_silero`: đồ thị không kèm dữ liệu thử, và cửa sổ Hann của ONNX ghim là mục `WEIGHTS`.
  `make vad-deploy` từ chối hàng chưa qua `vad-confirm`, hay ngưỡng chấm khác ngưỡng của hợp đồng.

## Hệ quả

- Nhân 0 thêm ~4,1 ms mỗi 32 ms (~13%). Trên board C chặng `detect` của một lần chụp dài thêm 2,0–2,6 s, `qCleanPeak` lên
  146 bước, không bỏ khung (`board_c.md` §9, `latency.md` §37). Giờ chốt lệnh trong sản phẩm chưa đo với mạng.
- PSRAM của board C: mạng ~380 KB, `sb_stream` trả 320 KB. Lúc nghỉ còn 165 KB, một lần chụp xuống 8 KB, và ảnh đầy đủ có
  lúc không vào được outbox (thẻ giữ, gửi bù). Chủ repo giữ như vậy (14/12): board C chủ yếu chạy âm thanh, sản phẩm về sau
  chạy trên S31 dư RAM.
- Board C mất luồng tiếng về máy tính ở bản `silero` (thu phiên qua luồng, đo `aec`).
- `agc`, `afe_stats`, cờ trong lời ghi chú và luồng tiếng vẫn mang cờ GMM.
- Front end float32 của board lệch bản Python trong dung sai của golden `silero_front`, nên một giá trị đầu vào int16 có
  thể lệch một bước; trên PCM thật của 64 lượt, đường của nhánh khớp bản soi gương 0,00000 (`vad.md` §11), và mạng khớp
  từng số nguyên khi cùng đầu vào.
