# svc_listen

Tầng L4, dịch vụ ghép: nửa `nhan` của chuỗi nghe (KẾ HOẠCH §3.12, §5.2, §5.4). Mọi lời gọi trừ `svc_listen_init`
chạy trong `nhan_task` ở nhân 0.

| Mục | Nội dung |
|---|---|
| Phụ thuộc | `common`, `lang_vi`; riêng: `ai_engine`, `dsp_spec`, `sys_storage` |
| Đặc trưng | mỗi bước sạch: STFT, log-mel theo `contracts/listen.yaml` (`gen_listen.h`); cao độ SwiftF0 chạy mỗi bước ở mọi trạng thái, chỉ đặt lại khi luồng đứt (KẾ HOẠCH §3.11 bước 3.4) |
| Cắt câu | đoạn `vad` cách nhau không quá `utterance.gap_s` là một câu, câu ngắn hơn `utterance.min_s` bị bỏ; cửa sổ kết thúc ở bước sau đoạn `vad` cuối, lùi tối đa `window_s`, không lấn cửa sổ trước, đúng như Cửa 3 cắt (`srpipe.tasks.command.eval`). Ảnh không có `wake`: mọi câu có cửa sổ. Ảnh có `wake`: mọi bước qua `ai_engine_wake_step` ở mọi trạng thái; `NGHE` không mở cửa sổ; điểm vượt `kws/wake_th` ở bước k (mỗi lần vượt tính một lần) ra sự kiện `WAKE` và vào `LENH`; trong `LENH` lần vượt ngưỡng chỉ tính ở một câu mới, từ `SVC_LISTEN_WAKE_REPEAT_PERMILLE` (450‰), và thức lại: mốc mới, thời gian chờ tính lại, không `WAKE` mới, chỉ một dòng log; mốc chặn là cuối từ đánh thức, max(k + 1, j − `SVC_LISTEN_WAKE_END_MS`) với j là khung điểm rơi lại dưới ngưỡng (ADR-0039); câu chạy qua k có đúng một cửa sổ, mở ở k + 1 rồi dời về mốc khi mốc chốt (cửa sổ nó đã có thì dời về đó), và chỉ giữ khi phần sau mốc dài hơn `min_s` cộng hangover của `vad`; một `COMMAND` của cửa sổ mở sau lần thức gần nhất, `SVC_LISTEN_COMMAND_TRIES` (2) lần mạng `command` từ chối, hay `SVC_LISTEN_COMMAND_WAIT_MS` không còn cửa sổ đã chốt hay câu dài tới `min_s`, đưa về `NGHE`; `REJECT` khác, kể cả lệnh bị chặn vì người nói (tính một lần), để máy chờ tiếp (KẾ HOẠCH §5.4, ADR-0041) |
| Bước điếc | khung mang `SVC_FRONT_FLAG_DEAF` có tiếng của chính loa: không mở câu, câu đang chạy đi xuyên qua, không tính vào `gap_s`; bước đầu tiên sau đợt ấy thấy `vad` bật thì cả đợt là lời, `vad` tắt thì đợt ấy không tính vào độ dài câu (KẾ HOẠCH §3.19, §5.4) |
| Chạy | `svc_listen_feed` mỗi bước; `svc_listen_work` chạy một bước của cửa sổ đang chờ (cao độ, rồi mạng, mỗi khối một lần chạy) xen giữa các bước mới, nên `q_clean` không đầy |
| Bộ lệnh | `lang_vi_lexicon_entry` dựng mọi cách đọc của từng dòng; lúc init từ `/lfs/cmd/set.json` do `main` đọc, lúc chạy qua `svc_listen_set_commands` khi không còn cửa sổ chờ chấm: bộ mới đọc vào bảng dự phòng, đổi bảng chỉ khi đọc được mọi dòng, không thì bảng cũ ở lại và dòng hỏng được báo ra |
| Trong một lượt nhật ký | `svc_listen_focus` đổi sang từ điển nhỏ của lượt: mọi câu có cửa sổ mà không cần từ đánh thức, riêng lời chụp nhận theo ngưỡng `words.shoot_reject_permille` và bỏ qua khoảng cách; `svc_listen_set_commands` đưa từ điển cũ về (KẾ HOẠCH §3.22) |
| Bộ nhớ | vòng 512 bước log-mel và mẫu sạch, hai bảng lexicon, đầu đặc trưng: PSRAM, cấp một lần lúc init; bảng `dl_fft` của FFT riêng ở RAM nội |
| Không làm | không đọc ngưỡng ở NVS (`δ₁`, `δ₂`, ngưỡng `wake` do `main` đọc và trao vào); phần xác minh người nói của `xac_task` đọc và ghi mẫu giọng qua `sys_storage`; không tạo task, không tạo hàng đợi, không gửi MQTT |
| Kiểm | trên board qua `main`: mỗi quyết định in bước đầu, bước cuối của cửa sổ để so với Python trên luồng tiếng ghi cùng lúc |
