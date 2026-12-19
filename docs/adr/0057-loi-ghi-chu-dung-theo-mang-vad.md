# ADR-0057 — Lời ghi chú dừng theo mạng `vad` của `svc_listen`, GMM giữ cho `agc`

- **Trạng thái**: Chấp nhận (chủ repo 19/12: "phải theo vad mới chứ", "t cần fix cả 3"; "2,5 thôi")
- **Ngày**: 2026-12-19
- **Liên quan**: KẾ HOẠCH §3.10, §3.19, §3.22, §5.2; ADR-0052; TASKS E16-T81; `docs/measurements/board_c.md` §13

---

## Bối cảnh

ADR-0052 cho mạng Silero thay cờ GMM ở một chỗ: cửa sổ lệnh của `svc_listen`. Cờ trong lời ghi chú (`sb_note`) đi theo `agc` và vẫn là cờ
GMM, mà ADR ấy chỉ nêu lý do cho `agc`: nó chạy ở nhân 1 và cần cờ của chính bước đang qua. Lời ghi chú lại được đọc ở `nhan_task`, nhân 0,
đúng chỗ mạng chạy.

Chủ repo thử nhật ký trên board C ngày 18–19/12: lời ghi chú trong phòng ồn không dừng. Bản soi gương GMM (mức 2, như board) ra đúng độ dài
của cả 12 lời ghi chú tải về. Ở các lời ghi chú ồn, nó báo lời ở 57–95% số bước không có chữ, nên lời ghi chú chạy tới trần 30 s. Bản soi
gương của mạng (ngưỡng 0,5, `post_agc`) dừng những lời ấy 2,5 s sau chữ cuối (`board_c.md` §13).

## Các phương án

| Phương án | Được | Mất |
|---|---|---|
| Như cũ, cờ GMM | không đổi gì | tiếng ồn giữ lời ghi chú tới 30 s |
| GMM mức 3 | một dòng NVS | chỉ sửa 1 trong 6 lời ghi chú ồn |
| Một bản mạng thứ hai cho lời ghi chú | tách bạch | thêm PSRAM mà board C không còn, thêm một đồ thị esp-dl |
| **Chính mạng của `svc_listen` chạy tiếp trên hop của lời ghi chú** | không thêm bộ nhớ; mạng đã ấm từ hop trước | `nhan_task` chạy mạng ~2 ms mỗi bước suốt lời ghi chú; lúc ấy nó không chạy log-mel, cao độ hay cửa sổ lệnh |

## Quyết định

- Hop chép vào `sb_note` không vào `svc_listen_feed`, nên `nhan_task` gọi `svc_listen_note_speech` trên hop ấy: cùng front, trạng thái LSTM và bộ
  giữ, đứt `seq` thì về đầu như ở `svc_listen_feed`. Cờ của hop trong `sb_note` là cờ mạng.
- Lúc đăng ký giọng, hop vào cả hai. Mạng không chạy hai lần trên một hop, nên cờ là của GMM, và lời đăng ký chỉ dừng bằng `NOTE_STOP` (§10.18).
- Không có mạng trong bản dựng, hay NVS `afe/vad_engine` 0, thì vẫn là cờ GMM. Board D (S31) chưa dựng mạng nên vẫn chạy GMM: lời ghi chú của
  nó qua tai nghe sát miệng.
- Luật dừng giữ nguyên (`vision.yaml` mục `note`): 5 s không nói, 2,5 s im sau lời. Chủ repo chốt 2,5 s ngày 15/12 và giữ ngày 19/12.
- `agc`, `afe_stats` và luồng tiếng vẫn mang cờ GMM.

## Hệ quả

- Bảy lời ghi chú mà GMM giữ 10,3–28,9 s thì theo mạng dừng ở 5,0–15,6 s.
- Ngừng quá 2,5 s giữa câu thì lời ghi chú dừng ở đó. Trên 35 lời ghi chú, 4 lời có tiếng nói sau một khoảng ngừng dài hơn 2,5 s:
  2,7 s, 3,15 s, 4,05 s và 4,82 s; ở lời sau cùng, phần sau là chủ repo nói chuyện với người khác. GMM ghi được các phần ấy chỉ vì nó không dừng.
- Tiếng mạng không nhận là lời thì không giữ lời ghi chú: một lời chỉ có câu của bản tin phát ở xa (−43 dBFS, dưới nền −40 dBFS, xác suất
  trung vị 0,02) dừng như lời trống ở giây thứ 5.
- Đổi `afe/vad_engine` giữa chừng thì lời ghi chú đang dở đổi cờ ở bước kế, như cửa sổ lệnh.
