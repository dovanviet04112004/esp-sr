# Giọng của board (E16-T71)

Container `voice/` (KẾ HOẠCH §4.13), RTX 3050 Laptop 4 GB, `kjanh/KhanhTTS-OmniVoice` ở bản ghim của `voice/speech.yaml`,
float16, giọng nữ của kiosk face attendance: một câu mẫu "Xin cảm ơn." 0,99 s, seed 0, mọi câu nhân từ câu ấy.

## 1. Hai lượt thử, 17/12

| Mục | Lượt 1 | Lượt 2 |
|---|---|---|
| Câu | 27: chín câu chung, câu của bốn việc mẫu, một câu ghép hai lời | 14: cách nói khác của các câu hay bị nghe nhầm, và câu ngắn |
| Seed mỗi câu | 2 | 4 |
| Bản đọc | 54, dài 89,0 s | 56, dài 76,8 s |
| Đọc một bản | ~3,5 s | ~3,5 s |
| Qua phép kiểm trên sóng âm (`checks.py`) | 54/54 | 56/56 |
| `asr` của hệ nghe đúng từng chữ | 48/54 | 51/56 |
| Nhịp, giây mỗi âm tiết | 0,220–0,278 | 0,207–0,263 |
| Lặng ở dấu phẩy | 0,13–0,33 s, đúng chỗ ở mọi câu | 0,15–0,29 s, đúng chỗ ở mọi câu |

- Bộ nghe sai ở chữ, không ở giọng: sáu bản sai của lượt 1 nằm trọn trong ba câu. "Mời nói ghi chú" nghe thành "nó ghi chú" ở cả hai bản và cả
  trong câu ghép, "Ảnh bị mờ, mời chụp lại" thành "mờ mờ" ở cả hai bản. Hai âm giống nhau đứng cạnh nhau thì nhoè, nên đổi chữ chứ không đọc lại:
  "Mời bạn nói ghi chú." và "Ảnh chưa rõ nét, mời chụp lại." (`contracts/responses/vi.json`, `contracts/journal.yaml`). "Ảnh mờ quá" chỉ đúng
  1/4 bản, cùng lý do.
- Câu ba, bốn âm tiết đọc được khi độ dài xin sẵn theo số âm tiết; để model tự chọn thì nó đọc to cả lời tả giọng cho đủ giờ.

## 2. Có đúng là giọng của kiosk không

Mạng người nói đang dùng (`speaker`, run `20261010_5a45475-dirty_94e5a9`) so từng bản với tâm của các câu trong `firmware/assets/sounds/vi` của face attendance, mỗi clip lặp cho
đủ 2 s:

| Cặp | Cosine |
|---|---|
| Từng câu của kiosk với tâm của chúng | 0,59–0,78 |
| Hai câu bất kỳ của kiosk với nhau | 0,22–0,51 |
| Bản đọc của lượt 1 với tâm ấy, trung vị | 0,64 |
| Bản đọc của lượt 2 với tâm ấy, trung vị | 0,57 |

Câu của board giống tâm giọng kiosk ngang câu của chính kiosk: cùng một giọng. Chủ repo nghe và duyệt 17/12 ("nghe ok r").

## 3. Lượt đọc thật đầu tiên, 17/12

`make voice-up` trên máy phát triển, trong lúc một job dựng dữ liệu chạy cùng: chín câu chung, câu của bốn việc (Bón phân, Phun thuốc, Thu hoạch, Việc
khác) và câu đáp của hai bộ lệnh.

| Mục | Số |
|---|---|
| Câu | 30, có đủ giọng cả 30, tổng 47,4 s |
| Bản đọc mỗi câu | 8; chỉ một bản của một câu bị phép kiểm trên sóng âm loại |
| `asr` nghe đúng ngay bản nộp đầu | 28/30; hai câu còn lại ở bản thứ hai ("Đã tắt quạt.", "Ảnh chói quá, mời chụp lại.") |
| Từ câu này sang câu sau | 12,5–38 s, trung vị 24,6 s; lần đầu thêm ~80 s nạp model |
| GPU | ~2,5 GB khi đọc; 5 phút không có câu nào thì trả hết |

## 4. Chữ khác mà tiếng một, 17/12

Câu "Mời chụp ảnh chai." bị từ chối cả tám bản đọc: `asr` nghe thành "mời chụp ảnh trai". Ở giọng Bắc "ch" và "tr" là một âm, nên bản đọc đúng mà chữ khác. So
bằng chữ thì mọi câu có "chai", "trồng", "giống", "sâu" đều hỏng. `asr` nay trả thêm các giọng của `lang_vi` mà ở đó hai câu phát âm như nhau
(`alike`), và `api` nhận bản đọc khi giọng Bắc, giọng của người đọc, có trong ấy (KẾ HOẠCH §10.17). Sau khi sửa, câu ấy qua ngay ở bản nộp kế tiếp; ba bản có chữ
sai thật ("tối" thành "tốt", thiếu chữ, thừa chữ) vẫn bị từ chối trong test.
