# ADR-0059 — Cửa sổ kiểm người nói luôn có từ đánh thức; đăng ký đọc cả câu

- **Trạng thái**: Chấp nhận (chủ repo 19/12: "Thử xem nào good thì triển khai full", "nhiều ng hơn thì sao đang để max 8")
- **Ngày**: 2026-12-19
- **Liên quan**: KẾ HOẠCH §3.17, §5.4, §10.18; ADR-0023, ADR-0032, ADR-0039; TASKS E11-T69; `docs/measurements/speaker.md` §9 và
  `docs/measurements/esp32s31/speaker.md` §4 ở repo `esp-sr-s31`

---

## Bối cảnh

b0 đọc 1,5 s cuối của cửa sổ lệnh. Một lệnh chỉ có chừng 0,6 s lời, phần còn lại là nền. Chấm trên lệnh ngắn bằng ngưỡng cho 5% người lạ lọt
thì một người đăng ký còn được giữ khá, đông người thì không: với tám người, chủ repo giữ 62% lệnh và người đăng ký khác giữ 30%. Vật liệu
đặt ngưỡng trước đây là cả câu 3–8 s của người lạ, nên bảng cũ không cho thấy điều này.

Từ đánh thức thì chính người ấy vừa nói ngay trước lệnh. Cửa sổ của lệnh nói liền đã có nó (ADR-0039); chỉ lệnh nói sau một nhịp ngừng là
không.

## Các phương án

| Phương án | Được | Mất |
|---|---|---|
| Đăng ký bằng giọng đọc dài, hay nhiều lệnh hơn | không đổi firmware | chỉ thêm 1–2 điểm: cái thiếu nằm ở lúc nhận, không ở mẫu giọng |
| Hai lần chạy b0, từ đánh thức riêng, lệnh riêng, lấy điểm trung bình | tốt nhất với một người | thêm một lần chạy ~0,5 s ở nhân 0 cạnh mạng `command` |
| **Ghép từ đánh thức vào trước lệnh trong cùng một cửa sổ** | gần bằng hai lần chạy, vẫn một lần chạy | phải đăng ký lại, đặt lại ngưỡng |

## Quyết định

1. **Cửa sổ là 1,5 s cuối của hai đoạn nối nhau:** tiếng trong vòng đệm tới mốc của từ đánh thức, rồi lệnh từ tối đa `pause_s` trước bước `vad`
   đầu của nó tới `tail_s` sau lời. Nhịp ngừng dài hơn `pause_s` và phần hangover `vad` cuối lệnh bị bỏ, nền thật quanh lời giữ nguyên: đệm số
   0 thay nền làm hỏng điểm. Từ đánh thức luôn được ít nhất `wake_s` (0,51 s) của cửa sổ; lệnh dài hơn phần còn lại thì nghe từ đầu của nó.
   Không có luật này, "quay phải 45 độ" chiếm hết 1,5 s: board B chặn nhầm 2 trong 3 câu như thế của chủ repo, và trên máy tính với tám người đăng
   ký, chủ repo chỉ giữ 53% lệnh dài, có luật thì 99%. Vòng đệm dài 8,2 s nên từ
   đánh thức vẫn còn đó, không chép thêm và không tốn thêm RAM. Từ đã trôi khỏi vòng đệm thì chấm riêng cửa sổ lệnh như trước.
2. **Đăng ký đọc cả câu như lúc dùng:** "vừng ơi, chụp ảnh", mười câu. Cửa sổ lúc đăng ký đi đúng đường của cửa sổ lúc kiểm, nên firmware bỏ
   luật "đang đăng ký thì câu nào cũng mở cửa sổ". Board không bíp sau từ đánh thức trong lúc ấy, vì tiếng bíp sẽ nằm trong bản thu gửi máy
   chủ và trong mẫu giọng.
3. **`pause_s`, `wake_s`, `tail_s` nằm trong `contracts/speaker.yaml`**, nên nằm trong `speaker_hash`: firmware mới từ chối ngưỡng đặt trên cửa sổ cũ. Mã của mẫu
   giọng là sha256 của mạng XOR băm ấy, nên mẫu giọng cũ không dùng nữa và mỗi người đăng ký lại một lần.
4. **Ngưỡng đặt trên câu ngắn, ở đúng khoảng cách của chip:** người lạ nói những mẩu dài như một lệnh, ghép với một mẩu khác của chính họ như từ
   đánh thức. S3 đặt trên phiên board B và phòng mô phỏng; S31 đặt trên tiếng nói sát một micro, vì nó chỉ nghe qua tai nghe.

## Hệ quả

- Firmware phải lên trước ảnh model: trong lúc chờ ảnh mới, khối nhận giọng tắt và lệnh đi lên không kiểm.
- Một lệnh mà người nói chờ quá lâu, hay lần nói lại thứ hai, có thể không còn từ đánh thức trong vòng đệm; lệnh ấy khó qua hơn, và người nói gọi
  lại từ đánh thức.
