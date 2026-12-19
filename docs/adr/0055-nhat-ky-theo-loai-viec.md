# ADR-0055 — Nhật ký theo loại việc: luật sửa trên web, board chấm và dẫn từng bước, giọng sinh sẵn nằm trên thẻ

- **Trạng thái**: Chấp nhận (chủ repo 17/12: "ok triển khai cả s3 và s31")
- **Ngày**: 2026-12-17
- **Liên quan**: KẾ HOẠCH §3.19, §3.22, §5.4, §7.3, §10.5, §10.17; ADR-0041, ADR-0044; ADR-1002 của fork; TASKS E16-T70 tới E16-T73; KẾ HOẠCH §6.2.8
  và §7.8 của repo face attendance

---

## Bối cảnh

"ghi nhật ký" gom một ảnh, khung của `detect`, cảm biến và lời ghi chú, nhưng không biết người ta đang làm việc gì và không biết ảnh sau có
phải chụp lại của ảnh trước. Chủ repo muốn mỗi việc có luật riêng (bón phân phải có ảnh bao phân, đúng vật, đủ sáng, đủ nét), máy đọc yêu cầu
và báo lỗi bằng giọng, và luật đổi được trên web không cần dựng lại firmware. Board C có micro và loa; board S31 chỉ có tai nghe Bluetooth.

## Các phương án

| Câu hỏi | Phương án | Được | Mất |
|---|---|---|---|
| Ai chấm ảnh theo luật | máy chủ | đổi luật là có ngay, model lớn hơn | chỗ làm mất mạng là máy im; mỗi ảnh chờ một vòng mạng |
| | **board, máy chủ chấm lại** | chạy khi mất mạng, trả lời ngay sau `detect` | luật phải xuống board; vật phải có tên trong model của board |
| Giọng | ghép mẩu hay mạng trên chip (E12) | nói được câu bất kỳ | chưa có, tốn PSRAM mà board C không còn |
| | máy chủ gửi từng câu lúc cần | không phải giữ gì | mất mạng là câm |
| | **sinh sẵn như kiosk của face attendance, board giữ bản chép trên thẻ** | một giọng, đã nghe lại trước khi dùng; mất mạng vẫn nói | câu mới phải chờ sinh và chờ tải |
| Đường tải giọng | HTTPS như kiosk | đường đã viết ở repo kia | thêm một phiên TLS trên board C; app chính của board C chưa từng tải HTTP, OTA chạy ở app cứu hộ vì thiếu RAM |
| | **MQTT, board xin từng khúc** | cùng phiên, cùng vé, cùng quyền `down/#`; board tự quyết nhịp | nhiều vòng hỏi đáp cho một câu |
| Nghe trong lúc làm việc | gọi "vừng ơi" trước mỗi lời | không đổi gì | ba, bốn lần gọi cho một việc |
| | **một từ điển nhỏ, nghe mở suốt lượt** | chỉ nói "chụp ảnh" | thêm một chế độ của `svc_listen` |
| Lệnh và việc trên một board | cả hai cùng lúc | nói được mọi thứ | trùng câu, nghe lẫn, hai gói tin phải tới đúng thứ tự |
| | **một lúc một thứ** | ít câu nên ít nhầm; một gói tin quyết hết | đang ghi nhật ký thì không bật tắt đèn |
| Ảnh không đạt | bắt chụp tới khi đạt | nhật ký nào cũng đủ ảnh | `detect` sót gần một phần năm số bao và chai (`measurements/detect.md` §12): người ta kẹt |
| | **bắt chụp lại, sau vài lần cho bỏ qua, ghi là chưa đạt** | không ai kẹt, vẫn biết mục nào thiếu | có mục thiếu ảnh |

## Quyết định

1. Luật là dữ liệu: bảng `Activity` ở máy chủ, `activity_set` retained xuống board, board chỉ làm theo. Đổi luật là gửi lại. Một việc là một danh sách hành
   động theo thứ tự, mỗi hành động chụp một ảnh hay nói một lời ghi chú, nên việc chỉ ghi chú, việc nhiều ảnh và "Việc khác" là cùng một thứ.
   Một board nghe một thứ một lúc: bộ lệnh, hay bộ việc (chủ repo 17/12: "1 lúc 1 cái thôi"). Bộ việc quyết, nên không cần hai gói tin tới đúng thứ tự, và bộ
   lệnh nằm chờ ở flash cho lúc không còn việc nào. Trộn hai thứ vào một từ điển thì lệnh và việc trùng câu, nghe lẫn, và mỗi lần chuyển một câu từ bên này
   sang bên kia là một lần board phải từ chối.
2. Board chấm ngay sau `detect` bằng phép kiểm ảnh của §3.19, chỉ với vật và lý do mà luật đòi. Vật mà model trên board không biết thì bỏ khỏi
   luật lúc nhận, nên đổi model không bao giờ làm luật cũ bắt chụp mãi.
3. Giọng sinh bằng đúng cách, đúng giọng nữ của kiosk face attendance: container có GPU xin câu, đọc, kiểm chỗ ngắt và nhịp, nộp; máy chủ cho service
   `asr` của hệ nghe lại rồi mới giữ; board xin qua MQTT và phát từ thẻ. Câu chưa có thì phát tiếng bíp cùng nghĩa. Mỗi đoạn là trọn câu có dấu câu, board
   chỉ nối ở chỗ hết câu (chủ repo 17/12: "nói mượt mà dấu câu các thứ chuẩn vào, kiểm kĩ").
4. Trong một lượt, `svc_listen` nghe liền với một từ điển riêng ba ý: chụp, bỏ qua, dừng.
5. Một lượt làm việc là nhiều lần chụp mang cùng một khoá, đi đúng đường thẻ, gửi bù và ack của §3.19. Ảnh kế tiếp của cùng một bước chính là ảnh
   chụp lại.
6. Nút trên board làm thay giọng cho người mà mạng `wake` hay `command` không nhận ra (chủ repo 20/12): một lần bấm vào thẳng "Việc khác", hai lần là
   "chụp ảnh", giữ lâu là "dừng lại". Vì thế bộ việc nào cũng có "Việc khác", máy chủ tự thêm và không cho xoá. Ảnh ngoài lượt không mang việc; web gợi ý,
   người gắn.
7. S3 và S31 dùng chung toàn bộ phần này. Khác nhau chỉ ở nguồn micro và nơi phát: board C dùng của nó, S31 dùng tai nghe (ADR-1002).

## Hệ quả

- Câu gọi của việc mới chạy được ngay vì `command` là `ctc` có từ điển mở, nhưng độ đúng của từng câu phải đo 🔬.
- Người nghe lại giọng là service `asr`, Zipformer 30M, giấy phép CC BY-NC-ND 4.0 (chủ repo chấp nhận 09/12); `asr` tắt thì giọng mới phải chờ.
- Ảnh trong lượt ghi thẻ trước, gửi sau, để máy rảnh cho lần chụp kế.
