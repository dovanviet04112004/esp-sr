# `svc_web` — L4

Trang của chính board C (KẾ HOẠCH §10.7): `esp_http_server` phục vụ trang nén trong flash, một WebSocket đẩy `web_state`
ra và nhận `web_action` vào. Khuôn tin là `contracts/schema/web_*`, đọc ghi qua `net_mqtt`. Component không tự tạo task:
`trang_task` của `main` gọi `svc_web_step`, task của máy chủ là của thư viện.

- **Thu** đẩy yêu cầu `SAMPLE` vào `q_vision` như một mục nhật ký không ảnh (KẾ HOẠCH §3.19); **Dừng** bật
  `APP_BIT_NOTE_STOP`. Hai việc này không hỏi mật khẩu.
- Board có mật khẩu cài đặt (`web/pin`) thì `SCAN`, `JOIN`, `CLAIM`, `SET` mang `token` của `POST /api/login`; phiên 30
  phút, gia hạn mỗi lần dùng; sai 5 lần thì khoá 5 phút. Board chưa có mật khẩu thì trang chỉ có các bước Lần đầu.
- `SCAN`, `JOIN` vào `q_wifi` cho `net_task`; `SET` thành `SET_CONFIG` vào `q_cmd` cho `dieu_task`, như máy chủ gửi;
  `CLAIM` gửi `up/claim` qua `net_mqtt`, lời trả lời về `q_claim`.
- **Đăng ký giọng** (KẾ HOẠCH §10.18): `ENROL` hỏi máy chủ phần đăng ký của một người qua `up/recorder`; `ENROL_START`,
  `ENROL_CANCEL` vào `q_spk` cho `xac_task`, như console; tiến độ đọc lại từ `q_roster`. Ô lệnh của phần đăng ký dừng ngay
  khi chip giữ một lệnh. `GET /api/enrol` trả các đoạn văn `svc_voice` giữ trên thẻ. Trang chỉ gửi `ENROL_START` khi
  `sample_plan` mang phần đăng ký của người ấy và còn ô lệnh, hay chip chưa có mẫu giọng của họ; vào lại giữa đoạn văn thì đi
  thẳng tới đoạn đang dở.
- Wi-Fi riêng bật thì `src/captive_dns.c` trả lời DNS (UDP 53) mọi tên về địa chỉ của board, còn đường lạ trả 302 về
  trang, để điện thoại tự mở trang.
- Một trang mỗi lúc: trang mới chiếm WebSocket của trang cũ; `web_state` đẩy khi một phần đổi và mỗi 5 s.
- Việc thu lấy từ `q_plan` (bản mới nhất), kết quả từ `q_result`, số phận lần thu trên board từ `q_web` (`svc_capture`);
  mạng và các mạng quét được đọc từ `net_wifi`.
- Ngăn xếp của máy chủ, trạng thái và bộ đệm JSON ở PSRAM; mật khẩu cài đặt và giá trị cài đặt đi qua `q_config` cho
  `net_task` ghi NVS.
- Trang ở `www/index.html`, nén gzip lúc dựng.
- Phụ thuộc: `common`, `net_mqtt` (khuôn `web_*`, `sample_plan`, `sample_result`, `claim_offer`), `net_wifi`, `drv_sd`
  (đọc tệp đoạn văn), `esp_http_server`, `esp_netif`, `lwip`.
- `APP_WEB_ENABLE` tắt (mặc định chỉ bật trên board C có camera) thì component rỗng.
