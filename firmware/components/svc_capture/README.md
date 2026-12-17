# `svc_capture` — L5

Một lần chụp của board C, ở cả ba lệnh "chụp ảnh", "nhận diện", "ghi nhật ký" (KẾ HOẠCH §3.19): ảnh của `svc_vision`, lời ghi chú
của `svc_note` khi là nhật ký, rồi bản ghi `up/record` mà `svc_outbox` gửi và giữ trên thẻ. Nằm ở L5 vì nối các component L4.
`nhin_task` gọi `svc_capture_keep` khi `svc_vision_step` trả một yêu cầu chụp; component không tự tạo task.

- "Chụp ảnh": một ảnh đầy đủ. "Nhận diện": một ảnh đầy đủ, `detect` chạy trên chính nó. "Ghi nhật ký": lời ghi chú và ảnh cùng lúc,
  `svc_note_start` đưa `seq` cho `ghi_task`, rồi ảnh như "nhận diện", rồi `svc_note_wait` và `svc_note_send`.
- Bản ghi có ba khoá `capture`, `detections`, `sensors`, mỗi khoá đúng schema cùng tên; khoá nào không có thì vắng.
- Một bước của lượt nhật ký có dẫn (KẾ HOẠCH §3.22): `STEP` chụp và chấm theo luật của hành động, báo kết quả vào `q_journal` ngay khi
  chấm xong, rồi ảnh chỉ ghi ra thẻ, `svc_outbox` gửi sau; `SAY` thu lời ghi chú, không ai nói thì không giữ gì; `CLOSE` là bản ghi chỉ
  để đóng lượt. Bản ghi của cả ba mang khối `entry`, loại `JOURNAL`.
- Số đo cảm biến lấy qua hàm `main` cắm vào (`svc_sensors_reading_at`), với vị trí lúc bấm; `NULL` khi cảm biến tắt.
- `capture.utcMs` là giờ UTC lúc nhận lệnh, từ `sys_time`; board chưa có giờ GPS thì vắng.
- Tiếng báo của hai lệnh ảnh do `svc_vision` phát ngay khi ảnh tới được một nơi; tiếng cuối của nhật ký ở đây: dài khi lời ghi chú
  và ảnh đầy đủ tới được ít nhất một nơi, trầm nếu không.
- Không ra được ảnh, khung hay lời ghi chú nào thì không có bản ghi.
- Board không vẽ khung lên ảnh; server và host vẽ từ `up/detections` hay `up/record`.
- Phụ thuộc: `common`, `net_mqtt`, `svc_vision`, `svc_note`, `svc_outbox`, `sys_time`.
- Board không có camera thì `APP_CAMERA_ENABLE` tắt, component rỗng.
- Số đo ở `docs/measurements/board_c.md` §4.9.
