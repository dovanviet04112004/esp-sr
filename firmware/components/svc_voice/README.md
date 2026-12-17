# `svc_voice` — L4

Câu giọng của board trên thẻ nhớ (KẾ HOẠCH §3.22): bộ việc hay bộ lệnh đang giữ cần những đoạn nào, đoạn nào đã có, xin đoạn còn thiếu từ
server, xoá đoạn không bộ nào gọi tên. `nhin_task` gọi `svc_voice_step` giữa hai lần chụp, xen với `svc_outbox_step`; component không tạo
task, không tạo hàng đợi.

- Danh sách mã tới từ `nhan_task` qua `q_wants` mỗi khi một bộ đổi và một lần lúc boot; chưa có danh sách thì không xoá gì.
- Một đoạn là `VOX/<8 số hex>.WAV`; đang tải là `.PRT`. Mỗi lần xin một khúc 4 KB (`up/clip_ask`), khúc tới qua `q_clip` đã kiểm crc32.
  Đủ khúc thì đọc lại cả file, sha256 phải đúng tên, rồi mới đổi đuôi, nên `.WAV` nào có trên thẻ cũng trọn vẹn.
- Mất điện giữa chừng: `.PRT` là số nguyên lần khúc thì tải tiếp, không thì tải lại từ đầu.
- Không trả lời trong `clips.answer_s` thì xin lại; `clips.tries` lần liền thì nghỉ `clips.retry_s`. Server không có đoạn ấy thì làm đoạn khác
  trước, hết lượt mới hỏi lại.
- `svc_voice_count` cho `heartbeat.clips`; `svc_voice_path` cho nơi phát (`svc_journal`, câu đáp của lệnh trong `main`).
- Phụ thuộc: `common`; riêng `drv_sd`, `net_mqtt`, `mbedtls` (PSA). Tắt `APP_JOURNAL_ENABLE` thì component rỗng.
