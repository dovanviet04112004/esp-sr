# bsp_board

Tầng L1: `include/app_config.h` là chỗ **duy nhất** khai chân GPIO của board B (KẾ HOẠCH §2.2), và
`bsp_board_init()` đặt mức an toàn cho chân ampli và LED lúc khởi động.

| Mục | Nội dung |
|---|---|
| Phụ thuộc | `common`, `esp_driver_gpio`; riêng `esp_timer` |
| Chặn lúc biên dịch | bật console USB-Serial-JTAG (kể cả console phụ) trong khi I2S đang ở GPIO 19/20 là lỗi dịch |
| Nút | `bsp_board_button_init()` sau boot: ngắt chỉ ghi từng cạnh và giờ của nó; `bsp_board_button_take()` đổi thành một lần bấm, hai lần bấm, giữ lâu, hay không có gì (KẾ HOẠCH §3.22). Phép đếm là `bsp_board/press.h`, thuần, test máy tính ở `test_apps/host` trong `make parity-host`. Chạm nảy dưới 20 ms không tính |
| Đổi chân | sửa `app_config.h` và KẾ HOẠCH §2.2 trong **cùng một commit** (CLAUDE.md §1.3) |
| Giới hạn | chân ampli (17, 18) và LED (21) là đề xuất, xác nhận ở E2-T8 và E5-T14 |
