# net_wifi

Tầng L3: Wi-Fi theo KẾ HOẠCH §7.2. `net_task` ở `main` gọi `net_wifi_init`, rồi `net_wifi_enable_setup` ở board có
trang (§10.7), rồi `net_wifi_apply`, và mỗi vòng `net_wifi_tend`. Bit `APP_BIT_WIFI_OK` của `eg_system` theo đường nối.

| Mục | Nội dung |
|---|---|
| Phụ thuộc | `common`; riêng tư `sys_storage`, `esp_wifi`, `esp_netif`, `esp_event`, `esp_timer` |
| Thông tin mạng | NVS `wifi/ssid`, `wifi/pass` qua `sys_storage`; driver khởi tạo với `nvs_enable = 0` nên không tự đọc ghi NVS |
| Nối lại | mỗi lần rớt chờ 1 s rồi gấp đôi tới 30 s, **không bỏ cuộc**; có địa chỉ thì về lại 1 s |
| Wi-Fi riêng | chỉ khi `net_wifi_enable_setup` đã gọi: mở, kênh 1, `192.168.4.1`, DHCP mang option 114; bật khi chưa có mạng lưu hay `NET_WIFI_SETUP_AFTER_S` không có địa chỉ, tắt `NET_WIFI_AP_LINGER_S` sau khi có |
| Thử mạng | `net_wifi_try` nạp mạng trang chọn, `net_wifi_tend` báo nối được (người gọi ghi NVS) hay hỏng (`WRONG_PASSWORD`, `NO_NETWORK`, `TIMEOUT`, rồi nạp lại mạng đã lưu); mật khẩu chỉ giữ tới khi lần thử xong |
| Quét | `net_wifi_scan` xin, `net_wifi_tend` bắt đầu khi station không bận nối, đọc kết quả: tối đa 16 tên UTF-8, mỗi tên một lần, mạnh trước |
| Task | không có task riêng: nối lại chạy trong callback của `sys_evt` và `esp_timer`, phần còn lại trong `net_task` (§5.2); trạng thái cho trang dưới spinlock `s_wifi` (§5.3) |
| Tiết kiệm điện | `WIFI_PS_MIN_MODEM`; luồng tiếng đổi sang `WIFI_PS_NONE`; đặt lại sau khi Wi-Fi riêng tắt |
| Tên máy | DHCP host name là `deviceId` (`sr-` + MAC) |
| Kiểm | trên board: tắt điểm phát 5 phút rồi bật lại, máy tự về mà không khởi động lại (E5-T8); board C: Wi-Fi riêng, thử sai rồi đúng (E16-T26) |
