# `svc_journal` — L5

Board dẫn một lượt nhật ký theo loại việc (KẾ HOẠCH §3.22, ADR-0055). `dieu_task` gọi mọi hàm; riêng `svc_journal_take` thì `nhan_task` gọi khi
một bộ việc mới được nhận. Component không tạo task, không tạo hàng đợi.

- `svc_journal/flow.h` là máy trạng thái thuần: nghe thấy gì, ảnh chấm ra sao, chờ bao lâu thì nói gì, chụp hay ghi. Test máy tính ở
  `test_apps/host`, chạy trong `make parity-host`.
- `svc_journal.c` nối nó với ngoài: câu nói thành đoạn giọng trên thẻ kèm tiếng bíp thay thế (`q_speak`), lời chụp và lời ghi chú thành
  yêu cầu cho `nhin_task` (`q_vision`), kết quả nhận ở `q_journal`. Camera đang bận thì yêu cầu chờ, không mất.
- Lúc vào lượt, luật của việc được chép ra, nên bộ việc mới tới giữa chừng không đổi lượt đang chạy. `m_rules` chỉ giữ lúc chép và lúc
  đổi con trỏ.
- Vật mà model không biết bị bỏ lúc vào lượt; hành động không còn vật nào thì ảnh gì cũng được.
- Từ điển cần nghe báo qua hàm `focus` của `main`, vì chỉ `nhan_task` đổi được bảng của `svc_listen`.
- Phụ thuộc: `common`, `net_mqtt` (khuôn `activity_set`); riêng `ai_engine` (tên lớp), `svc_voice` (đường dẫn đoạn giọng). Tắt
  `APP_JOURNAL_ENABLE` thì component rỗng.
