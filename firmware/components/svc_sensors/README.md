# `svc_sensors` — L4

Gom GPS, hồng ngoại, MPU-6500 và ADC của board C, chạy bộ lọc vị trí `dsp_nav` và đăng `up/sensors` (KẾ HOẠCH §3.19, §3.20).
`dong_task` gọi `svc_sensors_drain` rút FIFO của IMU và UART của GPS, `do_task` gọi `svc_sensors_step` mỗi `nav.tick_ms`,
`vet_task` gọi `svc_sensors_store` ghi thẻ; component không tự tạo task.

- Một thiết bị hỏng lúc boot thì các thiết bị khác vẫn chạy, và khối của nó vắng khỏi payload.
- Khối `place` là của `dsp_nav` khi IMU có mẫu trong `nav.imu.fail_s` gần nhất, không thì của `drv_gps/place`.
- Nhịp `up/sensors`: `sensors.report_s` lúc đứng, `nav.report_moving_s` lúc đi, và ngay khi trạng thái, nguồn hay vị trí đổi.
- `svc_sensors_shutter` giữ vị trí mới nhất làm vị trí lúc bấm; qua trễ `nav.fuse.lag_ms` mà bản ghi chưa dựng thì `do_task` thay nó
  bằng vị trí trễ. `svc_sensors_reading_at` chép lần đọc mới nhất với `place` ấy, cho bản ghi của `svc_capture` (KẾ HOẠCH §5.3).
- Mỗi câu `RMC` mới có giờ đi vào `sys_time_offer`; báo cáo mang `utcMs` khi board đã có giờ, và đăng ngay lần đầu có.
- Vết đi (`track.c`): `do_task` lấy điểm từ lần đọc mỗi giây và điểm đóng của mỗi lần dừng, `vet_task` ghi
  `TRK/B<boot>/<n>.TRK`; dấu `OPN` của file đang ghi thành dấu chờ gửi ở lần khởi động sau, nên mất điện không mất file.
- Lệnh console `imu pause <giây>` thôi rút FIFO của IMU chừng ấy giây, để thử đường GPS một mình.
- Mỗi 10 phút log `positioning:` thời gian nằm trong `dsp_nav`, trung bình và lớn nhất một nhịp.
- Phụ thuộc: `common`, `net_mqtt`; riêng: `drv_gps`, `drv_i2c`, `drv_ir`, `drv_sd`, `dsp_nav`, `sys_time`.
- Board không có các khối này thì `APP_SENSORS_ENABLE` tắt, component rỗng.
