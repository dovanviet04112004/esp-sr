# ADR-0054 — Mẩu dương "vừng ơi" qua mạng `command` chấm, thêm giọng các tỉnh và nhịp nhanh

- **Trạng thái**: Chấp nhận (chủ repo 17/12: "sàng lọc dựng quả cho s31 bản đẹp nhất luôn ulunas k sàn")
- **Ngày**: 2026-12-17
- **Liên quan**: KẾ HOẠCH §3.11; ADR-0040; TASKS E11-T66, S31-T15 của fork; `docs/measurements/wake.md` §21

---

## Bối cảnh

ADR-0040 giữ mọi mẩu OmniVoice đọc, vì PhoWhisper nghe sai cụm hai âm tiết đứng riêng. Soát lại 1 744 mẩu của `wake/vung1`: 53 mẩu không ra
từ, phần lớn gần như câm, dồn vào vài giọng mẫu. Đường mô phỏng kéo mọi mẩu về mức nói của người, nên tiếng rè vào học to như lời và mang
nhãn "vừng ơi". Mẩu TTS còn dài 0,91 s so với 0,64 s của chủ repo, và cả tập chỉ có một người thật.

## Các phương án

| Phương án | Được | Mất |
|---|---|---|
| Ngưỡng trên tiếng: mức đỉnh, độ phẳng phổ | không cần mạng nào | bắt 38 trong 53 mẩu; mẩu to mà đọc sai lọt |
| PhoWhisper nghe lại | đường đã có | sai trên cụm ngắn đứng riêng (`tts_engines.md` §2) |
| **Mạng `command` chấm mẩu với chính chữ của nó** | trên file gốc, ở mức 100 ‰: bỏ 96% mẩu hỏng, 5% mẩu tốt; là mạng của repo, chấm như chip quyết lệnh | giọng mà mạng ấy nghe kém cũng bị bỏ |

Cao độ giữ ở trung bình lúc học khi chấm: tính cao độ thật thì bỏ nhầm 3% thay 5%, nhưng phép chấm phụ thuộc chip. Tỉ lệ bị bỏ không lệch
theo độ cao giọng trong khoảng 100–290 Hz (2–10%).

## Quyết định

1. `synth select` chỉ giữ mẩu dương và mẩu gần âm nào mạng `command` ở `synth.said.run` nghe ra đúng chữ của nó, hụt tối đa
   `synth.said.gap_permille`; mẩu gần âm còn phải hợp chữ của nó hơn "vừng ơi".
2. Bốn tốc độ 0,9, 1,1, 1,3, 1,5 cho mẩu dương; âm bản khó rút tốc độ từ cùng danh sách.
3. Thêm 240 người nói ViMD làm giọng mẫu, mỗi người một mẩu. Giọng vào vai của người ấy, nên `val_pos` cũng có giọng các tỉnh.
4. Split mới `wake/vung2`; `vung1` giữ nguyên. Ba file âm bản trùng từng byte.

## Hệ quả

- Bước `select` cần run `command` ở `ml/artifacts/`. Nó thuộc đường TTS, vốn chỉ chạy ở máy phát triển (KẾ HOẠCH §4.4.2); máy chủ học từ split
  đã commit và mẩu đã chép sang.
- Giọng thật vẫn chỉ có một người. Bản thu của nhiều người qua board vẫn là việc cần nhất 🔬.
