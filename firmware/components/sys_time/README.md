# `sys_time` — L2

Giờ thật của board, lấy từ GPS và từ host (KẾ HOẠCH §3.19). Board không có pin RTC: mất nguồn là mất giờ, bật lại thì có giờ khi
nguồn đầu tiên tới.

- `sys_time_offer`: `do_task` đưa giờ UTC của mỗi câu `RMC` mới cùng lúc câu ấy tới, `dieu_task` đưa `utcMs` của `SET_TIME` cùng
  lúc nhận. Mỗi ứng viên không lớn hơn độ lệch thật, nên ứng viên đầu nhận ngay, sau đó mỗi `clock.window_s` nhận ứng viên lớn
  nhất của khoảng ấy, rồi `settimeofday`; đặt xong mà độ lệch đã đổi thì đặt lại.
- `sys_time_utc_ms`: đổi giờ máy (`esp_timer`) của lượt chạy này ra giờ UTC, cho `capture.utcMs`, `up/sensors` và lúc điền giờ
  cho mục chụp trước khi có giờ.
- `sys_time_init` đặt múi giờ của ngày giờ file trên thẻ: `device/tz` của NVS, vắng thì `clock.tz` của `vision.yaml`.
- Phụ thuộc: `common`, `esp_timer`.
