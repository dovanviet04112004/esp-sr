# `svc_web` — L4

Trang của chính board C (KẾ HOẠCH §10.7): `esp_http_server` phục vụ trang nén trong flash, một WebSocket đẩy `web_state`
ra và nhận `web_action` vào, không hỏi mật khẩu; mật khẩu cài đặt (`web/pin`) mở một phiên cho phần Cài đặt. Khuôn tin là
`contracts/schema/web_*`, đọc ghi qua `net_mqtt`.
Bấm **Thu** đẩy yêu cầu `SAMPLE` vào `q_vision` như một mục nhật ký không ảnh (KẾ HOẠCH §3.19); **Dừng** bật
`APP_BIT_NOTE_STOP`. Component không tự tạo task: `trang_task` của `main` gọi `svc_web_step`, task của máy chủ là của
thư viện.

- Một trang mỗi lúc: trang mới chiếm WebSocket của trang cũ. Sai mật khẩu cài đặt 5 lần thì khoá 5 phút; phiên Cài đặt
  hết hạn sau 30 phút không dùng.
- Việc thu lấy từ `q_plan` (bản mới nhất), kết quả từ `q_result`, số phận lần thu trên board từ `q_web`
  (`svc_capture`).
- Ngăn xếp của máy chủ, trạng thái và bộ đệm JSON ở PSRAM; mã PIN mới đi qua `q_config` cho `net_task` ghi NVS.
- Trang ở `www/index.html`, nén gzip lúc dựng.
- Phụ thuộc: `common`, `net_mqtt` (khuôn `web_*`, `sample_plan`, `sample_result`), `esp_http_server`.
- `APP_WEB_ENABLE` tắt (mặc định chỉ bật trên board C có camera) thì component rỗng.
