# Sổ kiểm lỗi đồng thời FreeRTOS

Danh mục những kiểu hỏng mà một hệ nhiều task hay dính, kèm **luật của repo này**, **cách kiểm bằng
máy** và **trạng thái hiện tại**. Soát lại mỗi khi thêm một task, một khoá, một hàng đợi, hoặc chuyển
một việc sang nhân khác — đó là lúc các luật dưới đây bị phá (KẾ HOẠCH §5.5).

Bảng task, hàng đợi và khoá là KẾ HOẠCH §5.2 và §5.3. File này không chép lại chúng; nó chỉ hỏi
"chúng có dính lỗi kinh điển nào không".

Ký hiệu: ✅ đã kiểm và sạch · ⚠ có phát hiện, xem §14 · ⏳ chưa kiểm được vì phần liên quan chưa tồn tại.

**Firmware sản phẩm chạy trên board B.** ⏳ là dòng chưa kiểm, ✅ ghi bằng chứng và ngày. Cột "Luật" là thứ code phải
giữ; cột "Cách kiểm" là thứ chạy để xác nhận.

---

## 0. Ba chỗ hệ này khác một hệ điều khiển thường

| Chỗ | Vì sao nguy hiểm | Luật đỡ |
|---|---|---|
| **Hạn cứng 16 ms, mất là mất vĩnh viễn** | một khung lỡ làm STFT đứt mạch, AEC và BSS mất trạng thái hội tụ | nhân 1 chỉ có `thu_task` và `sach_task`, cộng `phu_task` ưu tiên 1 dưới cả hai khi bật hai nhân (KẾ HOẠCH §5.1); không mutex, không mạng, không log trong vòng khung |
| **Ghi flash đóng băng cả hai nhân** | xoá một sector tắt cache hàng chục tới hàng trăm ms 🔬; `thu_task` nằm trong flash nên không chạy được | DMA RX 128 ms; không ghi flash theo nhịp; OTA dừng chuỗi nghe |
| **Wi-Fi chung nhân với `nhan_task`** | Wi-Fi ưu tiên 23 chen bất cứ lúc nào | `q_clean` sâu 2 s; điểm cao nhất xuất ra `heartbeat` |

---

## 1. Vòng đời task

| # | Kiểu hỏng | Luật | Cách kiểm | Trạng thái |
|---|---|---|---|---|
| 1.1 | `vTaskDelete` không trả bộ nhớ ngay — IDLE mới là kẻ dọn | không task nào của sản phẩm tự xoá: `net_task` ở lại sau khi nối mạng để ghi flash (KẾ HOẠCH §5.2) | `grep vTaskDelete firmware/main firmware/components` chỉ ra app thử | ✅ chỉ còn trong `ai_engine/test_apps` @ 04/12 |
| 1.2 | Task tự xoá mà chưa dọn tài nguyên của nó | không task nào của sản phẩm tự xoá (1.1) | như 1.1 | ✅ như 1.1 @ 04/12 |
| 1.3 | `vTaskSuspend` xoá phần trễ còn lại | không dùng | `grep vTaskSuspend` ra rỗng | ✅ `grep vTaskSuspend` ngoài `managed_components` ra rỗng @ 03/11 |
| 1.4 | Tạo task động có thể thất bại lúc chạy | **mọi task tạo tĩnh** bằng `xTaskCreateStaticPinnedToCore` | thiếu RAM lộ lúc link | ✅ mọi task của `app_tasks.c` tạo bằng `xTaskCreateStaticPinnedToCore`, kể cả `nhin_task` @ 04/11 |

## 2. Lập lịch và ưu tiên

| # | Kiểu hỏng | Luật | Cách kiểm | Trạng thái |
|---|---|---|---|---|
| 2.1 | Bỏ đói: task không bao giờ Blocked → IDLE đói → watchdog `IDLE1` | mỗi vòng lặp có một chỗ chặn; `sach_task` chặn trên `q_frame` | tìm `for(;;)` không có lời gọi chặn | ⏳ |
| 2.2 | `vTaskDelay(0)` không đưa vào Blocked | không dùng | `grep "vTaskDelay(0)"` | ✅ `grep "vTaskDelay(0)"` ra rỗng @ 03/11 |
| 2.3 | Xếp ưu tiên theo độ quan trọng thay vì độ gấp của hạn chót | `thu` 17 > `sach` 16 > `phu` 1; `nhan` 10 = `noi` 10 > `dieu` 8 > `mqtt` 5 > `gui` 4 > `luong` = `net` = `xac` 3 > việc cửa sổ của `nhan` 2, ngang console > `nhin` 1, riêng chặng giải ảnh, `detect` và chấm 11 trên `nhan`; `noi` ngang `nhan` để tiếng báo của ảnh không chờ `nhan` đuổi theo hop | đối chiếu KẾ HOẠCH §5.2 | ⏳ |
| 2.7 | Một đợt dài ở ưu tiên 3 bỏ đói mọi task từ 3 trở xuống | `xac_task` chạy b0 liền 504 ms trung vị mỗi lệnh (`latency.md` §32), b3 ~1,4 s: việc cửa sổ của `nhan`, console và IDLE0 chờ hết đợt. `nhan_task` nhận lệnh từ giữa một đợt việc cửa sổ, ở ưu tiên 2, nên cũng chờ hết lần chạy mới nạp khung tiếp: `q_clean` sâu 2 s chứa trọn lần chạy ấy. `luong` và `net` cùng mức hầu như luôn chặn (KẾ HOẠCH §5.2, §5.3) | log của `raise_decision` in thời gian xác minh; `heartbeat` không thấy `clean_dropped` tăng qua một lệnh được xác minh | ✅ 11/10: 9 lệnh được kiểm trên firmware sản phẩm, `clean_dropped` 0 (`measurements/latency.md` §28) |
| 2.10 | `dong_task` ở ưu tiên 12 chen lượt `detect` và `nhan_task` lâu, hay chính nó bị bỏ đói thì FIFO của MPU-6500 hay đệm UART của GPS tràn | mỗi vòng chỉ đọc FIFO qua I2C (vài ms ở 100 kHz) và các byte UART đang chờ, cắt câu NMEA, rồi chặn tới nhịp `nav.imu.drain_ms` sau; không log trong vòng, trừ lần đổi trạng thái IMU; gửi `sb_imu` timeout 0. Chỉ task IDF 18–24 trên nó, đều ngắn (KẾ HOẠCH §3.20, §5.2) | `dong` trong `RUN_TIME_STATS` dưới 1% nhân 0; bộ đếm tràn FIFO 0 qua các lượt `detect` | ⏳ |
| 2.9 | Chặng ở ưu tiên 11 (giải JPEG, `detect`, chấm) bỏ đói `nhan_task` quá chiều sâu `q_clean` | ~2,5 s một ảnh rồi về ưu tiên 1, `q_clean` của board C sâu 3 s; `mqtt_task` cũng đứng nên khung gửi thẳng từ `nhin_task`; tiếng báo xếp trước khi hạ | `clean_dropped` 0, `qCleanPeak` cao nhất qua các ảnh, `measurements/board_c.md` §4.5, §10.2 | ✅ 4 lượt, 0 rớt @ 04/11; 0.1.27: 9 ảnh, `qCleanPeak` 158 trên 192, 0 rớt @ 18/12 |
| 2.4 | Task ứng dụng chèn Wi-Fi | mọi task ứng dụng dưới 18 | đọc bảng `kTasks[]` | ✅ ưu tiên cao nhất là `thu_task` 17 @ 03/11 |
| 2.5 | Task IDF không ghim chạy sang nhân 1 | `LWIP_TCPIP_TASK_AFFINITY_CPU0`, `ESP_TIMER_TASK_AFFINITY_CPU0`, `MQTT_USE_CORE_0` | `grep` ba khoá trong `sdkconfig.defaults.esp32s3`; ở `bench` in `vTaskGetInfo` từng task lúc boot | ✅ ba khoá ở `sdkconfig.defaults.esp32s3:24-27` @ 03/11 |
| 2.6 | Khoá log của IDF lấy bằng `portMAX_DELAY` — một `ESP_LOGx` có thể chặn sau lưng | không log trong vòng khung của nhân 1, không log trong vùng khoá, không log trong ISR | `grep ESP_LOG` trong `svc_front/src` chỉ ra đường khởi tạo và lỗi hiếm | ⏳ |
| 2.8 | Task phụ ở nhân 1 chen khung hay bỏ đói IDLE1 | `phu_task` ưu tiên 1, dưới `thu` và `sach`, nên không bao giờ chen một khung. Nó chạy một phần op tới vài chục ms rồi chặn chờ phần sau, nên IDLE1 chạy giữa hai op. Phần nó chưa nhận khi task giao xong phần 0 thì task giao tự làm, nên mạng không bao giờ chờ nhân 1 rảnh (KẾ HOẠCH §5.3) | `phu` trong `RUN_TIME_STATS`; task watchdog không kêu IDLE1 qua lượt dò hai nhân; µs đỉnh của chuỗi `dsp_afe` ở nhân 1 trong lúc speaker chạy hai nhân (7.4) | ⏳ |

## 3. Chặn đúng cách

**Luật**: mỗi vòng lặp có ít nhất một chỗ đưa task vào Blocked, và mọi chỗ chờ có hạn.

| Chờ gì | Dùng gì | Hạn |
|---|---|---|
| Một khung DMA | `drv_audio_read_frame` (bên trong `i2s_channel_read`) | một khung cộng biên; hết hạn là lỗi phần cứng, log và đếm |
| Khung thô | `xQueueReceive(q_frame)` | 100 ms; hết hạn thì nạp watchdog và đếm |
| Khung sạch | `xQueueReceive(q_clean)` | 100 ms; 1 tick khi `svc_listen` có bước của cửa sổ đang chạy theo luồng hay cửa sổ đã chốt chờ chấm. Hết tick mà không có khung, `nhan_task` chạy liền các bước của cửa sổ (cao độ, rồi một khối mạng, khoảng 84 ms với mạng bề rộng 160 theo `measurements/latency.md` §18) tới khi `q_clean` có khung chờ hay hết việc; các bước ấy chạy ở ưu tiên 2 nên `mqtt_task`, `gui_task`, `luong_task` chen vào ngay khi có việc, và tick chờ giữa hai đợt là lượt của IDLE0 (KẾ HOẠCH §5.2, §5.4) |
| Sự kiện, lệnh | `xQueueReceive(q_dialog)`, rồi `q_cmd` không chờ; `xQueueReceive(q_speak)` | `q_dialog` 100 ms (`DIEU_WAIT_MS`), `q_speak` 1 s (`SPEAK_WAIT_MS`), rồi nạp watchdog |
| Lệnh chờ xác minh người nói | `xQueueReceive(q_verify)`, rồi `q_spkset` và `q_spk` không chờ | 100 ms, rồi nạp watchdog; một lần chạy b0 giữ `xac_task` 504 ms trung vị, b3 ~1,4 s, giữa hai lần nạp (KẾ HOẠCH §3.17) |
| Phần việc của op, ở `phu_task` | `ulTaskNotifyTake` trong `ai_engine_helper_serve` | 100 ms, rồi nạp watchdog |
| Phần 1 mà `phu_task` đã nhận, ở task chạy mạng | quay đọc trạng thái nguyên tử của `s_split` | phần còn lại của phần ấy, cộng tối đa một khung của `sach` chen vào nhân 1; phần chưa nhận thì task giao tự làm, không chờ |
| Nhịp `gui_task` | `vTaskDelayUntil` 100 ms | — |

## 4. Thời gian và tick

| # | Kiểu hỏng | Luật | Trạng thái |
|---|---|---|---|
| 4.1 | `pdMS_TO_TICKS` về 0 tick | `FREERTOS_HZ = 1000` | ⏳ — ràng buộc phụ thuộc cấu hình, hạ tick là dính lại |
| 4.2 | Đo thời gian bằng đồng hồ tường mà SNTP chỉnh | đo khoảng bằng `esp_timer_get_time()`; `t_us` của khung luồng tiếng cũng lấy từ đó | ⏳ |
| 4.3 | Nhịp khung trôi theo tick | nhịp của chuỗi nghe là **nhịp DMA**, không phải timer | ⏳ |

## 5. Ngăn xếp

| # | Kiểu hỏng | Luật | Cách kiểm | Trạng thái |
|---|---|---|---|---|
| 5.1 | Tràn ngăn xếp im lặng, lần chạy xanh che lần panic | `dev` bật `COMPILER_STACK_CHECK_MODE_NORM` và canary | `bench_mem` in watermark từng task sau 10 phút tải thật | ⏳ |
| 5.2 | Mảng lớn trên ngăn xếp trong đường xử lý khung | vùng làm việc của `dsp_*` do người gọi cấp từ heap lúc boot, không đặt trên ngăn xếp | `-Werror=stack-usage=1024` cho `dsp_*`, `lang_*` | ⏳ `dsp_nav` bật 09/12, sau khi khung 1 920 B của nó làm tràn `do_task` 4 KB trên board C (`measurements/board_c.md` §4.34); `dsp_afe`, `dsp_spec` bật 10/12, khung lớn nhất trên chip: `bss` 320 B, mọi module của hai bản dựng board và bản máy tính đạt. `lang_vi` chưa: `lang_normalize_for` 1 104 B (mảng 256 `item_t` của câu), chạy lúc nạp bộ lệnh ở `svc_listen`, không trong đường khung; xuống dưới 1 KB phải đổi hợp đồng đã đóng băng (người gọi cấp vùng nháp) |
| 5.3 | Nhầm đơn vị watermark | nhân `sizeof(StackType_t)` | đọc code | ⏳ |
| 5.4 | Ngăn xếp ở PSRAM bị chạm khi cache tắt | `mqtt_task` có ngăn xếp ở PSRAM; board C thêm `nhin_task`, `gui_task`, `luong_task`, `noi_task`, `do_task`, `dong_task`, `vet_task`, `ghi_task`, `dieu_task` bằng `EXT_RAM_BSS_ATTR`, không task nào của nhân 1. Các task này không gọi `nvs_*`, `lfs_*`, `esp_partition_*`, cả đọc: thẻ SD ở SPI2, không phải flash. `xac_task`, `nhan_task` và `net_task` (giá trị `SET_CONFIG`, yêu cầu OTA, lần xác nhận firmware mới) chạm flash, nên ngăn xếp của chúng ở RAM nội; task ngăn xếp ở PSRAM mà chạm flash thì IDF assert ở `spi_flash_disable_interrupts_caches_and_other_cpu` | đọc `sdkconfig.board_c`, bảng task, thân từng task; trên board C, `SET_CONFIG` ghi được NVS và `down/ota` tới `net_task` ghi NVS rồi khởi động vào app cứu hộ | ✅ board C 04/12: `SET_CONFIG` ghi `ESP_OK` ở `net_task`, bốn `down/ota` qua `net_task`, xác nhận firmware ở `net_task`, không assert (`measurements/board_c.md` §4.17, §4.18) |

## 6. Heap

| # | Kiểu hỏng | Luật | Cách kiểm | Trạng thái |
|---|---|---|---|---|
| 6.1 | Rò heap | xin một lần lúc boot, không bao giờ trả | `soak` ghi heap nội và PSRAM mỗi phút, đường phẳng | ⏳ |
| 6.2 | Phân mảnh: còn trống nhiều mà mảnh liền không đủ | vùng lớn (`bss`, pool khung, đệm DMA) xin **trước** Wi-Fi | in `heap_caps_get_largest_free_block` sau mỗi bước của `app_boot` | ⏳ |
| 6.3 | Cấp phát sau boot | cấm (CLAUDE.md §4.1); `dsp_*` không có `malloc` nào; đệm của `svc_vision` xin ở `svc_vision_init`, còn `fopen` của `drv_sd`, outbox của esp-mqtt và `jpeg_dec_open` của `esp_new_jpeg` cấp bên trong thư viện | `check_purity.py`; `grep malloc` trong `svc_*` chỉ ra `*_init` | ✅ `net_mqtt` cấp cJSON trên hai vùng PSRAM lấy lúc boot (`cJSON_InitHooks`, `jsonArenaPeak` trong `heartbeat`); `malloc` của `svc_*` chỉ trong `svc_front_init` và `svc_listen_init` @ 03/11 |
| 6.4 | `prod` tắt poisoning nên hỏng heap ngoài hiện trường vô hình | `soak` chạy với `ci` (poisoning đầy đủ) trước mỗi bản phát hành | — | ⏳ |

## 7. PSRAM, cache và ghi flash

| # | Kiểu hỏng | Luật | Cách kiểm | Trạng thái |
|---|---|---|---|---|
| 7.1 | ISR chạm PSRAM hoặc mã trong flash khi cache tắt | ISR của I2S ở IRAM (`I2S_ISR_IRAM_SAFE`), chỉ chạm bộ đếm trong RAM nội; ngắt cạnh của `drv_ir` không mang cờ IRAM nên nghỉ lúc cache tắt, mất vài cạnh của một lần chạm là chấp nhận được | đọc callback trong `drv_audio`, `drv_ir` | ⏳ |
| 7.2 | **Ghi flash đóng băng `thu_task` quá chiều sâu DMA** | DMA RX 8 × 256 mẫu = 128 ms; chỉ ghi flash khi đổi cấu hình, đổi bộ lệnh, hiệu chuẩn | E14-T7: ghi NVS liên tục 10 phút, đếm khung mất | ⏳ |
| 7.3 | Đệm DMA ở PSRAM | đệm DMA luôn `MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL`; `CONFIG_CAMERA_PSRAM_DMA` tắt (`measurements/board_c.md` §4.1) | đọc `drv_audio`, `sdkconfig` của board C | ⏳ |
| 7.4 | Tranh chấp băng thông MSPI giữa flash, PSRAM và Wi-Fi làm chậm `sach_task` | trọng số `command_ctc` đọc thẳng từ flash (ADR-0028), tensor ở PSRAM chỉ trong `LENH`; `speaker` đọc trọng số từ flash và tensor ở PSRAM liền 504 ms với b0 sau mỗi lệnh khi kiểm người nói bật; khi bật hai nhân, `phu_task` đọc ghi PSRAM ngay trên nhân 1 lúc `sach` chạy (KẾ HOẠCH §5.1) | E14-T6 đo µs đỉnh của `sach_task` trong `LENH` so với `NGHE`, và trong một lần chạy b0; với hai nhân, app thử của `ai_engine` chạy chuỗi `dsp_afe` mỗi 16 ms ở nhân 1, ưu tiên của `sach`, trong lúc speaker chạy hai nhân: đỉnh dưới 12,8 ms | ⏳ |
| 7.7 | Hai nhân cùng gọi bộ preload của ROM: một nhân khởi vùng trong lúc vùng của nhân kia chưa kết thúc | phần việc chạy song song giữ bước "xem rảnh rồi khởi vùng" dưới spinlock; mỗi nhân chỉ kết thúc vùng nó khởi (KẾ HOẠCH §3.14, ADR-0027) | đọc `espdl_preload.cpp`; lượt dò hai nhân khớp từng bit, cả khi nhân 1 ghi NVS | ✅ 28/10: b3 hai nhân khớp từng bit ở 10 cửa sổ và 3 cửa sổ dưới 358 lần ghi NVS (`measurements/latency.md` §31) |
| 7.8 | Phần việc chạy song song đọc lại PSRAM nó vừa ghi | phần ấy chỉ ghi PSRAM; vùng nháp, mảng tham số của nhân và hàng đợi preload ở RAM nội (vùng mượn, ngăn xếp). Trên board B, `ConvBlock` có vòng hàng ở PSRAM ra số sai khi hai nhân chạy cùng lúc (KẾ HOẠCH §3.14, ADR-0027) | bài thử `[psram_lines]` của app thử `ai_engine` (hai nhân ghi xen hai nửa mọi dòng cache); lượt dò hai nhân khớp từng bit | ✅ 28/10: `[psram_lines]` 0 byte mất; b3 khớp từng bit khi nửa `ConvBlock` chỉ chạy trong vùng mượn (`measurements/latency.md` §31) |
| 7.9 | Hai đồ thị của hai task chen nhau trên một nhân, mạng này xoá hay ghi đè vùng mượn của mạng kia | vùng mượn thuộc từng task (`thread_local` ở `espdl_loan.cpp`): `wake`, `pitch`, `speaker` chen nhau và chen `detect`, lượt của mỗi mạng chỉ thấy vùng của chính nó | đọc `espdl_loan.cpp`; `detect` cạnh chuỗi nghe trên board C | ⏳ |
| 7.6 | `xac_task` ghi flash giữa chuỗi nghe | chỉ khi danh sách người nói đổi hay một lần đăng ký xong: mẫu giọng 768 B và `roster` 1 128 B khi đăng ký xong; với mỗi `SET` mới hơn bản đang giữ, xoá `tpl<k>` của người bị bỏ, `chip` khi cờ đổi, rồi `roster`; bản trùng `version` (retained gửi lại mỗi lần nối) không ghi; không ghi theo nhịp | đọc `svc_listen_verify` và `svc_listen_speaker_set`; `frames_dropped` không tăng qua một lần đăng ký hay đổi danh sách | ✅ 11/10: 0 qua 10 lệnh đăng ký và 6 lần gửi danh sách (`measurements/latency.md` §28) |
| 7.5 | `nhan_task` ghi `set.json` hay chạy `ai_engine_command_prepare` lâu quá 2 s đệm của `q_clean` | ghi một lần mỗi bộ lệnh mới, sau khi `lang_vi` đọc được mọi dòng và `prepare` nhận bộ ấy; bộ trùng `version` với bộ đang dùng (bản retained gửi lại mỗi lần nối) không ghi; `ctc` chỉ chép nhãn, còn `rnnt` chạy mạng dự đoán một lần cho mỗi ngữ cảnh chưa gặp, bộ lệnh lớn có thể chạm 1 s 🔬 | log in thời gian `lang_vi` và thời gian ghi; trên board B `clean_dropped` và `frames_dropped` của `heartbeat` không tăng qua một lần đổi bộ lệnh | ⏳ |

## 8. Hàng đợi và đệm

| # | Kiểu hỏng | Luật | Cách kiểm | Trạng thái |
|---|---|---|---|---|
| 8.1 | Gửi bỏ qua kết quả → mất khung im lặng | mọi `xQueueSend` kiểm giá trị trả về; thất bại thì tăng bộ đếm có tên | `grep` các lời gửi không nằm trong điều kiện | ⏳ |
| 8.2 | Nhận không kiểm kết quả | mọi `xQueueReceive` nằm trong điều kiện | `grep` | ⏳ |
| 8.3 | Người gửi nhân 1 chờ người nhận nhân 0 | `thu_task` và `sach_task` gửi với timeout 0 | `grep "xQueueSend.*q_clean"` phải thấy `0` | ✅ mọi `xQueueSend` của `app_tasks.c` timeout 0 @ 03/11 |
| 8.4 | Pool nhỏ hơn nhịp tiêu thụ | pool `q_frame` 8 ô = 128 ms biên | `heartbeat` khai điểm cao nhất `q_frame` | ⏳ |
| 8.9 | Hai task cùng giữ một ô pool: người ghi ghi đè ô người đọc đang đọc | một ô chỉ đi qua đúng một vòng `q_free` → `thu_task` → `q_frame` → `sach_task` → `q_free`; `thu_task` chỉ ghi vào ô vừa lấy từ `q_free` | đọc `app_tasks.c`; test đẩy `sach_task` chậm quá 8 khung thì chỉ `frames_dropped` tăng, dữ liệu ô không bao giờ lẫn `seq` | ⏳ |
| 8.5 | Stream buffer bị ghi nửa khung | `sach_task` kiểm `xStreamBufferSpacesAvailable` trước, không đủ thì bỏ cả khung | đọc code; `host` không bao giờ thấy khung cụt | ✅ `svc_report_stream_push` @ `253ddf7`; máy nhận nghẽn 30 s trên board B: không khung cụt nào, mọi khung thiếu đều nằm ở `streamDropped` |
| 8.6 | Stream buffer có hai người ghi | chỉ `sach_task` ghi `sb_stream` | đọc code | ✅ `xStreamBufferSend` chỉ có ở `svc_report_stream_push`, gọi từ `sach_task` @ `253ddf7` |
| 8.7 | Hở `seq` không ai xử lý | `sach_task`: hở không quá `chain.gap_keep_s` thì `dsp_afe_resume`, dài hơn thì `dsp_afe_reset` (KẾ HOẠCH §4.5.5); `nhan_task` thấy hở thì đặt lại STFT và bộ dò cao độ, câu đang mở thành `REJECT FRAME_GAP` (KẾ HOẠCH §5.4); `host` ghi hở vào json | phép kiểm chặn mạng 5 s ở E5-T10 | ⏳ |
| 8.8 | Callback esp-mqtt làm việc dài | callback chỉ phân tích rồi bỏ vào `q_cmd` (timeout 0), `q_cmdset` hay `q_spkset` (ghi đè) | đọc `on_data` trong `net_mqtt.c` | ✅ `take_commands`, `take_cmd`, `take_speakers` chỉ phân tích trong vùng JSON của task esp-mqtt rồi `xQueueOverwrite` hay `xQueueSend` timeout 0; không ghi flash, không chờ @ `8f9a10e` |
| 8.10 | Bản mới từ `down/commands` ghi đè bộ lệnh `nhan_task` đang đọc | hai ô bộ lệnh của `net_mqtt`, cấp lúc boot; task esp-mqtt chỉ ghi vào ô nó đang điền dở, ô nó rút lại được khỏi `q_cmdset` (bản chờ), hoặc, khi `q_cmdset` rỗng, ô không phải ô gửi sau cùng: `nhan_task` nhận theo thứ tự gửi và xong ô trước rồi mới nhận ô sau, nên ô ấy đã xong. Bản mới thay bản chờ bằng `xQueueOverwrite` | đọc `commands_slot` trong `net_mqtt.c`; trên board B gửi ba bộ lệnh liền nhau trong lúc `nhan_task` đang ghi `set.json`: bộ cuối được dùng, không bộ nào lẫn dòng của bộ khác | ⏳ |
| 8.11 | Hai task cùng giữ một ô xác minh | một ô chỉ đi qua đúng một vòng `q_verify_free` → `nhan_task` (`svc_listen_hold`) → `q_verify` → `xac_task` (`svc_listen_verify`) → `q_verify_free`; `nhan_task` lấy ô với timeout 0, hết ô thì lệnh thành `REJECT SPEAKER_BUSY` (KẾ HOẠCH §5.3) | đọc `hand_over` và `xac_task` trong `app_tasks.c` | ✅ `hand_over` lấy ô với timeout 0 và trả ô khi `svc_listen_hold` hỏng; `xac_task` trả ô ngay sau `svc_listen_verify`; ô không đi đường nào khác @ `d129790` |
| 8.12 | Cờ dùng chung đọc không khoá | `s_diverting` và `s_enrolling` là `atomic_bool` một người ghi (`xac_task`) một người đọc (`nhan_task`); đọc lệch đúng lúc bật hay tắt chỉ cho một lệnh qua không xác minh, đưa một lệnh qua `xac_task` để nó thả đi, hay mở hoặc không mở cửa sổ cho một câu đúng lúc đăng ký bắt đầu, kết thúc | đọc `svc_listen.c` | ✅ chỉ `divert` ghi cả hai, gọi từ `load_speaker` và `release` (lúc `svc_listen_init`, trước các task), `enrol`, `svc_listen_speaker_set`, `svc_listen_speaker_enrol` (đều ở `xac_task`); `nhan_task` chỉ đọc, qua `svc_listen_verifies` và `commands_open` @ 29/10 |
| 8.13 | Danh sách người nói đọc dở trong lúc bị ghi | danh sách, mẫu giọng, cờ và lần đăng ký dở chỉ `xac_task` chạm (KẾ HOẠCH §5.3); `q_spkset`, `q_spk` chở bản chép theo giá trị, không con trỏ chung | đọc `svc_listen.c`, `app_tasks.c`, `net_mqtt.c` | ✅ `svc_listen_speaker_set`, `_enrol`, `_state` và `svc_listen_verify` chỉ được gọi từ `xac_task` (`take_speakers`, `write_roster`, vòng xác minh); console và `dieu_task` chỉ gửi yêu cầu theo giá trị @ `8bcac9e` |
| 8.14 | Người đọc `q_roster` thấy nửa bản trạng thái | một người ghi (`xac_task`, `xQueueOverwrite`), người đọc (`gui_task`, console) `xQueuePeek` chép cả bản dưới khoá của hàng đợi; `serial` cho biết bản mới | đọc `write_roster`, `send_roster`, `spk_cmd` | ✅ `xQueueOverwrite(w->roster)` chỉ ở `write_roster`; `send_roster` và `spk_cmd` chỉ `xQueuePeek` vào bản của riêng task @ `8bcac9e` |
| 8.15 | Yêu cầu người nói chờ một lần chạy b0 | console và `dieu_task` gửi `q_spk` với timeout 0: đầy thì console báo bận, `dieu_task` ra `ERROR SPEAKERS_REFUSED` | đọc `spk_cmd`, `enrol_from` | ✅ hai lời gửi duy nhất vào `q_spk` đều timeout 0 và xử lý lúc đầy @ `8bcac9e` |
| 8.18 | Vòng TX bị hai người ghi, hay `thu_task` đứng chờ loa | một người ghi (`noi_task`, `drv_audio_write`) một người đọc (`thu_task`), hai bộ đếm nguyên tử; `thu_task` đẩy TX với timeout 0, hết chỗ thì đếm `tx_underruns` | đọc `drv_audio.c` | ⏳ |
| 8.17 | Lệnh ảnh chờ một ảnh đang chạy, chụp trễ, sai cảnh | `dieu_task` gửi `q_vision` với timeout 0; `nhin_task` xem yêu cầu bằng `xQueuePeek` và chỉ xoá khi xong ảnh, nên suốt lần chụp hàng đầy và lệnh thứ hai thành `ERROR VISION_BUSY` | đọc `capture_for`, `svc_vision_step`; gửi hai `CAPTURE` liền nhau trên board C | ✅ lệnh thứ hai ra `VISION_BUSY` @ 04/11 |
| 8.16 | Cờ mở lại `LENH` sau từ chối vì người nói | `s_rearm_gen` là `_Atomic uint32_t`: `reject_as` ghi vào đó thế hệ `LENH` của cửa sổ khi một lệnh thành `SPEAKER`, `SPEAKER_BUSY` hay `SPEAKER_UNENROLLED` (ở `xac_task`, hay ở `nhan_task` qua `svc_listen_busy_reject`); cửa sổ mở ở `NGHE` mang 0 nên không ghi. `nhan_task` đọc rồi xoá nó trong một `atomic_exchange` ở `svc_listen_feed`, và chỉ mở lại `LENH` khi thế hệ ấy là lần thức hiện tại. Hai lần chặn trước một lần đọc gộp làm một, nên `LENH` mở lại một lần, đúng một lần thử (ADR-0041) | đọc `svc_listen.c` | ✅ chỉ `reject_as` ghi, chỉ `svc_listen_feed` đọc và xoá @ 03/11 |
| 8.19 | Lời ghi chú làm `nhan_task` chờ thẻ, hay `sb_note` bị ghi nửa bản ghi | một người ghi (`nhan_task`, chỉ khi `APP_BIT_NOTE_ON`), một người đọc (`ghi_task`); `nhan_task` kiểm `xStreamBufferSpacesAvailable` rồi gửi cả bản ghi với timeout 0, không đủ chỗ thì bỏ hop và tăng `note_dropped`; mọi lượt ghi thẻ nằm ở `ghi_task` và `nhin_task`, không ở `nhan_task` | đọc code; `make journal` trên board C, `note_dropped` 0 | ✅ 10 lượt `noteDropped` 0, `qCleanPeak` 123 @ 11/11 |
| 8.20 | Hai task cùng ghi đệm khúc của `net_mqtt`, một khúc mang header của khúc khác | chỉ `nhin_task` gọi `net_mqtt_publish_chunks`: ảnh, khung xem trực tiếp và lời ghi chú đều đi từ `svc_vision` và `svc_note` trong task ấy; hàm không khoá, `@ctx` ghi một task | đọc code, mọi nơi gọi `net_mqtt_publish_chunks`; host kiểm crc32 từng khúc | ✅ hai nơi gọi, cả hai trong `nhin_task`; 5 lượt nhật ký, mọi khúc qua crc32 @ 11/11 |
| 8.22 | Lô IMU rách giữa `dong_task` và `do_task`, hay `do_task` trễ làm mất mẫu không ai biết | `sb_imu` là message buffer, một người ghi một người đọc: tin ghi trọn hay không ghi; đầy thì bỏ cả lô và đếm `imu_dropped`, lô sau mang dấu khe để `dsp_nav` biết có khoảng mất (KẾ HOẠCH §5.3) | test máy tính của đường khe; trên board `imu_dropped` 0 qua lượt `detect` và lúc thẻ bị giữ | ⏳ |
| 8.23 | `do_task` chờ thẻ, nên bộ lọc vị trí trễ theo lần ghi ảnh dài | `do_task` không gọi `drv_sd`; điểm vết và nhật ký thô qua `sb_trk` (message buffer, timeout 0) tới `vet_task`, chỉ task ấy chờ `m_sd`; đầy thì bỏ nhật ký thô trước, điểm vết sau, đếm riêng | đọc code: `grep drv_sd` trong phần `do_task` ra rỗng; trên board `trk_dropped` 0 qua một lần ghi ảnh đầy đủ | ⏳ |
| 8.24 | `nhin_task` đọc nửa bản vị trí `do_task` đang ghi | `s_nav` của `svc_sensors` giữ vị trí mới nhất và vị trí lúc bấm, `nhin_task` không chạm bộ nhớ của `dsp_nav`: mỗi phía chép một bản 72 B dưới spinlock, không gọi gì bên trong; `svc_sensors_shutter`, `svc_sensors_reading_at` không chặn | đọc code; vị trí của bản ghi khớp lịch sử ở nhật ký thô cùng lúc | ⏳ |
| 8.21 | `nhin_task` đọc nửa lần đo cảm biến `do_task` đang ghi | `s_latest` của `svc_sensors` chỉ chép dưới `s_latest_lock` (spinlock), cả hai phía, một lần chép 200 B, không gọi gì bên trong; `svc_sensors_reading_at` không chặn | đọc code; `.JSN` trên thẻ khớp `up/sensors` cùng lúc | ✅ `sd cat` hai mục: đủ trường, lần đọc mới hơn bản gửi 4 s @ 11/11 |
| 8.21a | `gui_task` đọc nửa bản số liệu thẻ `nhin_task` đang ghi, hay chờ `m_sd` để dựng nhịp tim | `s_card` của `svc_outbox` chỉ chép dưới `s_card_lock` (spinlock), cả hai phía, một lần chép ~24 B, không gọi gì bên trong; `svc_outbox_card` không chạm thẻ; `drv_sd_write_failures` chỉ đọc một số 32 bit | đọc code; trên board C, khối `sd` của `heartbeat` khớp `sd df` | ✅ firmware 0.1.5 trên board C 07/12: nhịp tim ở uptime 8 s và `sd df` cùng ra 29 806 / 29 498 MiB (`board_c.md` §4.24) |
| 8.22 | `ghi_task`, `nhin_task`, `noi_task` khi `play` và console khi `sd` cùng mở file trên thẻ, FAT chỉ mở một file, một lời gọi hỏng hay ghi chéo nhau | mọi lời gọi file của `drv_sd` giữ `m_sd` từ lúc mở tới lúc đóng, chờ có hạn 10 s; `drv_sd_name` giữ khoá suốt vòng dò tên; không lời gọi nào lấy khoá khác bên trong | đọc code; `make journal` trên board C, `.WAV`, ảnh và `.JSN` đủ, `noteDropped` 0 | ✅ hai task: 5 lượt cùng lúc, ghi ảnh 0,41–0,87 s giữa các khối WAV, `noteDropped` 0 @ 11/11; ⏳ `play` và `sd` |
| 8.23 | `nhin_task` đọc tên file và cỡ của lời ghi chú lúc `ghi_task` còn ghi, hay lấy kết quả của mục cũ | `nhin_task` chỉ gọi `svc_note_send` sau khi nhận đúng `seq` ở `q_note_done`; `ghi_task` ghi `s_path`, `s_saved_bytes` trước khi gửi kết quả, nên hàng đợi giữ thứ tự; kết quả mang `seq`, `svc_note_wait` bỏ qua kết quả của mục cũ đã quá hạn chờ | đọc code; `make journal` liền nhau trên board C | ✅ 5 lượt cách nhau ~10 s, mỗi kết quả đúng `seq` của mục @ 11/11 |
| 8.24 | `down/ack` tới lúc `nhin_task` đang ghi dấu chờ của chính lần chụp ấy, hay callback esp-mqtt chạm thẻ | callback chỉ đưa `ack_t` vào `q_ack` với timeout 0, đầy thì bỏ và tăng `ack_dropped`; chỉ `nhin_task` tạo và xoá dấu `IMG/PND/*.PND`, và chỉ đọc `q_ack` trong `svc_outbox_step`, sau khi `svc_capture_keep` đã ghi xong dấu | đọc code; chụp liền nhau có broker, mỗi lần một dòng `acked: ESP_OK` | ✅ 12 ack, mỗi ack sau dòng `record ... kept` của cùng lần chụp, mọi dấu xoá được @ 11/11 |
| 8.25 | Khúc gửi bù chen giữa khúc của một lần chụp, hay giữ `nhin_task` lúc có lệnh ảnh | gửi bù và chụp cùng ở `nhin_task`, gửi bù mỗi bước một khúc rồi trả về; giữa hai bước `svc_vision_step` chờ `q_vision` `outbox.step_wait_ms`; khúc gửi bù không chờ hộp thư esp-mqtt, đầy thì bước sau | đọc code; tắt broker, chụp vài lần, bật lại, ra lệnh chụp giữa lúc gửi bù | ✅ `DETECT` giữa 6 mục gửi bù chụp ngay, khung và ảnh về host đủ, mục gửi bù sau nó tiếp từ khúc dở @ 11/11 |
| 8.26 | Đổi bản khe `ns` lúc chạy | `s_ns_engine` là `_Atomic uint8_t` của `svc_front`: `dieu_task` đặt yêu cầu khi `SET_CONFIG afe/ns_engine` (`svc_front_request_ns`), `sach_task` đọc mỗi khung trong `svc_front_step` và đổi bản bằng `dsp_afe_set_ns` giữa hai khung, cùng task với `feed`; lần đổi bị từ chối thì `sach_task` ghi lại bản đang chạy, nên trạng thái khe không bị dựng lại mỗi khung. Hai người ghi, ghi đè, lần sau thắng: một yêu cầu tới đúng lúc một lần đổi bị từ chối có thể mất, và `make settings` gửi lại. NVS ghi ở `net_task` qua `q_config` (nhân 0); `sach_task` không ghi flash, không log | đọc `svc_front.c`, `app_tasks.c` | ✅ chỉ `svc_front_request_ns` và `swap_ns` ghi; `svc_front_init` chạy trước các task @ 25/11 |
| 8.27 | `down/ota` làm callback esp-mqtt ghi flash, hay khởi động lại giữa lúc một task ghi NVS | callback chỉ phân tích `down/ota` rồi `xQueueOverwrite(q_ota)`, sâu 1, bản mới thay bản chờ; `net_task` (nhân 0) đọc với timeout 0 ở `app_ota_step`, ghi yêu cầu vào NVS, xoá `otadata`, rồi mới khởi động lại. Lần xác nhận firmware mới (otadata, rồi xoá yêu cầu) chạy một lần mỗi boot ở `net_task`, khi đủ `WIFI_OK`, `MQTT_OK`, `MODELS_OK`; DMA RX 128 ms đỡ lần ghi ấy | đọc `take_ota`, `app_ota.c`; `make ota` trên board có khe `factory`, `clean_dropped` 0 qua lần xác nhận | ⏳ đường ghi chạy đúng trên board C 04/12 (`board_c.md` §4.18); chưa đọc `clean_dropped` qua lần xác nhận |
| 8.28 | `SET_CONFIG` chờ `net_task` ghi xong, hay mất im lặng | `dieu_task` gửi `q_config` (sâu 2) với timeout 0, đầy thì ra `ERROR CONFIG_NOT_SAVED`; `net_task` ghi NVS rồi mới lấy mục sau, ghi hỏng cũng ra `CONFIG_NOT_SAVED`; mục chở namespace và khoá là chuỗi hằng, giá trị theo giá trị, không con trỏ tới bộ nhớ của `dieu_task` | đọc `set_config`, vòng của `net_task`; trên board C gửi `SET_CONFIG` mang đúng giá trị đang chạy: không assert, `net_task` log lần ghi | ✅ `afe/ns_engine 0 asked` ở 31 179 ms, `saved: ESP_OK` 1 ms sau @ 04/12 |
| 8.29 | Lần Thu của trang board chen giữa một lần chụp hay một lời ghi chú, hai lần thu trộn vào một `WAV`, hay Dừng của lần trước cắt lần sau | `httpd` (`svc_web`) gửi yêu cầu `SAMPLE` vào `q_vision` timeout 0, `nhin_task` giữ yêu cầu tới hết mẫu, nên hàng đầy là `VISION_BUSY` cho trang; `ghi_task` ghi một yêu cầu `q_note` mỗi lúc; `ghi_task` xoá `NOTE_STOP` lúc bắt đầu mỗi lần ghi, nên Dừng bấm muộn không cắt lần sau | đọc `svc_vision_step`, `svc_note_step`, `svc_web`; trên board C bấm Thu giữa một lần "ghi nhật ký", bấm Dừng hai lần | ⏳ |
| 8.30 | Máy chủ web làm hụt RAM nội của `detect`, hay ghi flash từ ngăn xếp PSRAM | `httpd` có ngăn xếp ở PSRAM (`task_caps`), một kết nối; `trang_task` ngăn xếp PSRAM; mã PIN mới đi qua `q_config` cho `net_task` ghi NVS; không handler nào gọi `sys_storage` ghi | đọc `svc_web`; trên board C khối RAM nội lớn nhất lúc `link up` và `detect` một lượt khi trang mở (E16-T24) | ⏳ 🔬 |
| 8.31 | `trang_task` gửi WebSocket lúc `httpd` đóng phiên ấy, hay việc thu đổi giữa lúc trang đọc | `trang_task` chỉ gửi qua `httpd_ws_send_frame_async` với socket còn trong danh sách của `httpd`; việc thu là bản `xQueuePeek` chép trọn từ `q_plan` (ghi đè), không đọc chung bộ nhớ với task của esp-mqtt | đọc `svc_web`; mở rồi đóng trang giữa lúc việc thu mới tới | ⏳ |
| 8.32 | Mật khẩu Wi-Fi nhà lọt ra log, NVS của driver hay một ô hàng đợi còn sót | `JOIN` mang mật khẩu qua WebSocket một lần; `svc_web` không log khung ấy, chép vào ô `q_wifi` rồi xoá bản của nó; `net_task` xoá ô sau khi đưa cho `net_wifi_try`; `net_wifi` giữ bản thử tới khi `net_task` ghi NVS hay lần thử hỏng, rồi xoá; driver không ghi NVS (`nvs_enable = 0`) | đọc `svc_web`, `app_tasks.c`, `net_wifi`; log một lần thử sai rồi đúng trên board C không có mật khẩu | ⏳ |
| 8.33 | Hai lần thử mạng chồng nhau, quét giữa lúc thử, lần thử hỏng làm mất mạng đã lưu, hay danh sách mạng đã nhớ ghi dở | `q_wifi` sâu 1, `net_task` làm một yêu cầu mỗi vòng; `net_wifi` từ chối quét và thử mới khi một lần thử đang chạy (`BOARD_BUSY`); lần thử hỏng nạp lại mạng đã lưu từ NVS, không gì được ghi trước khi có địa chỉ; chỉ `net_task` ghi `wifi/known` rồi `wifi/ssid`, `wifi/pass`, trong `net_wifi_tend` sau mỗi lần nối hay quên; danh sách có mật khẩu chỉ `net_task` chạm, trang chỉ đọc bản tên dưới `s_wifi` | đọc `net_wifi_tend`; trên board C thử sai mật khẩu khi đang nối mạng nhà | ⏳ |
| 8.34 | `trang_task` đọc nửa trạng thái mạng lúc `sys_evt` đang ghi | `s_wifi` chép dưới spinlock cả hai phía, không gọi gì bên trong; bản ghi quét của driver đọc ở `net_task` rồi mới chép vào dưới khoá | đọc `net_wifi` | ⏳ |
| 8.35 | Đổi độ nhạy gọi hay âm lượng giữa một bước của `nhan_task` hay một khối của `noi_task` | `s_wake_th`, `s_volume` là biến nguyên tử, `dieu_task` ghi, task dùng đọc ở đầu bước hay khối; các ngưỡng phụ của `wake` dựng lại trong `nhan_task`; giá trị từ trang và từ máy chủ cùng qua `q_cmd` tới `dieu_task`, lần sau thắng | đọc `svc_listen`, `svc_speak`, `set_config` | ⏳ |
| 8.36 | DNS của Wi-Fi riêng chặn `trang_task`, hay còn mở khi Wi-Fi riêng tắt | socket UDP không chặn, mở khi `net_wifi_state` báo Wi-Fi riêng bật, đóng khi tắt, chỉ `trang_task` chạm nó (ở app cứu hộ chỉ `app_main`); mỗi bước đọc hết gói đang chờ rồi trả về | đọc `net_wifi/src/captive_dns.c`; trên board C điện thoại Android và iOS nối Wi-Fi riêng thấy trang tự bật | ⏳ |
| 8.37 | Task `mdns` của thư viện lấy RAM nội của `detect`, hay trả lời giữa lúc Wi-Fi đổi mạng | `espressif/mdns` tạo task ngăn xếp ở PSRAM, cấp bộ nhớ ở PSRAM (`MDNS_TASK_CREATE_FROM_SPIRAM`, `MDNS_MEMORY_ALLOC_SPIRAM`), ưu tiên 1 ở nhân 0; nó tự theo sự kiện IP của netif mặc định, không task nào của dự án gọi vào nó sau `net_wifi_enable_setup`; không chạm flash | đọc `sdkconfig.board_c`, `net_wifi_enable_setup`; trên board C RAM nội lúc nối mạng trước và sau khi bật | ⏳ |
| 8.38 | Lệnh Wi-Fi từ xa chen lệnh của trang, mất im lặng, hay để lại mật khẩu | `dieu_task` gửi `WIFI_*` của `q_cmd` vào `q_wifi` timeout 0, đầy thì bỏ và log; `net_mqtt` xoá `s_cmd_in` và chữ đã nhận ngay sau khi đẩy vào `q_cmd`, `dieu_task` xoá bản chép; chỉ `net_task` chạm radio, theo dõi lần thử tới khi xong, gọi `net_wifi_confirm` khi thấy phiên MQTT mới, và báo kết quả ở `up/wifi` | đọc `wifi_from_afar`, `serve_wifi`, `follow_afar`; trên board C nối lại `esp` từ web ra `OK`, sai mật khẩu ra `WRONG_PASSWORD` | ✅ 05/12 board C: nối lại `esp` từ web ra `OK` sau phiên MQTT mới, mạng không có ra `NO_NETWORK` và board ở lại `esp`, quên `esp` đang dùng ra `REFUSED` |
| 8.39 | `httpd` và `trang_task` cùng gửi một WebSocket, xen header của khung này vào thân khung kia, hay `httpd` giành vùng JSON của task khác | `web_state` đi thành khung phân mảnh từ `trang_task`; mọi lần gửi trên WebSocket đi từ đó, lời từ chối của `httpd` nằm ở `refusal` dưới `m_web` cho bước sau của `trang_task`, chỉ khi socket hỏi vẫn là trang; `httpd` dùng cJSON trong vùng 4 KB `svc_web` cho mượn (`net_mqtt_json_lend`), không giành ba vùng của `net_mqtt`; `up/wifi` của `net_task` in bằng `wifi_state_write` vào đệm riêng | đọc `svc_web.c` (`refuse`, `push`, `send_frame`), `net_mqtt.c` (`arena_of_caller`, `publish_whole`); trên board C bấm liền việc bị từ chối trong lúc trang nhận trạng thái mà socket không đứt | ✅ 05/12 board C: trạng thái 9 291 B (việc thu 48 ô) tới đủ qua 5 khung trong 125 ms; 50 lần `STOP` trong 3 s ra 12 lời `NOT_RECORDING`, không khung nào hỏng, socket còn mở |
| 8.40 | Một việc người dùng (thêm, sửa, xoá) trên trang board chờ máy chủ trong `httpd`, hay lời trả lời cũ lẫn vào việc sau | `httpd` (`svc_web`) gửi `up/recorder` bằng `net_mqtt_ask_recorder`, xếp vào hộp thư của esp-mqtt, không chờ PUBACK, rồi đặt `ASKING` dưới `m_web`; đang `ASKING` thì việc khác bị từ chối `BOARD_BUSY`; lời trả lời đi `q_signup` (sâu 1, ghi đè) tới `trang_task`, timeout 0, chỉ được nhận khi `ASKING` và cùng `op` với việc đang hỏi, nên lời trả lời muộn của một việc đã `FAILED` không lẫn vào việc sau; quá 15 s thì `FAILED` | đọc `svc_web`, `net_mqtt`; trên board C: thêm, sửa, xoá một người từ Cài đặt › Người dùng | ✅ trên board C 07/12, firmware 0.1.4: thêm, sửa, xoá từ Cài đặt › Người dùng về đủ `ADDED`, `EDITED`, `REMOVED` qua `q_signup`, và `NO_OWNER` lúc board chưa có chủ (`board_c.md` §4.23); `FULL`, `NOT_FOUND`, `REFUSED` kiểm ở e2e `board-samples` |
| 8.41 | Vé broker mới lẫn giữa hai task, ghi NVS từ task của esp-mqtt, hay vé lọt ra log | `down/ticket` đi `q_ticket` (sâu 1, ghi đè) tới `net_task`, timeout 0; chỉ `net_task` ghi `device/mqtt_pass` qua `sys_storage`; mật khẩu cho lần nối sau là `s_password` của `net_mqtt`, chép dưới spinlock cả hai phía, đọc ở `MQTT_EVENT_BEFORE_CONNECT`; không log vé, đệm xoá sau khi dùng | đọc code; trên board C nhận vé, nối lại bằng vé, log không có vé | ✅ trên board C 07/12, firmware 0.1.7: vé tới qua `q_ticket`, ghi NVS ở `net_task`, nối lại bằng vé 16 s sau; log chỉ có hạn vé và mã lỗi (`board_c.md` §4.27) |
| 8.42 | App cứu hộ đổi báo trạng thái giữa lúc task của esp-mqtt in nó khi nối lại, nên `up/status` mang nửa báo cũ nửa báo mới | `s_report` của `net_mqtt` chép vào và ra dưới spinlock `s_report_lock`, không gọi gì trong khoá; mỗi phía in JSON từ bản chép của mình, ở vùng JSON của task mình | đọc `net_mqtt`; trên board C: OTA qua app cứu hộ mới, web thấy phần trăm tăng và lý do mỗi lần thử | ✅ một phần trên board C 07/12: OTA 0.1.7 qua app cứu hộ mới, `api` đọc 90 % rồi kết quả của lần thử (`board_c.md` §4.27); lần thử hỏng chưa thử 🔬 |
| 8.43 | Console đặt giả mất IMU giữa lúc `dong_task` đọc, đọc nửa giá trị | `s_imu_paused_until_s` của `svc_sensors` là một `uint32_t` giây, một lần ghi (task console) một lần đọc (`dong_task`), Xtensa ghi và đọc 32 bit nguyên một lần; lệch một vòng rút không hại gì | đọc code; `imu pause 60` trên board C làm `up/sensors` sang nguồn `GPS` rồi về `FUSED` | ⏳ |
| 8.44 | Đổi cờ cắt câu giữa một bước của `nhan_task`, hay mạng `vad` chạy tiếp trên trạng thái của lần trước | `s_vad_asked` là `_Atomic uint8_t` của `svc_listen`: `dieu_task` đặt bộ dò cộng 1 khi `SET_CONFIG afe/vad_engine` (`svc_listen_request_vad`, chỉ đọc con trỏ front mà `svc_listen_init` đặt trước các task); `nhan_task` lấy và xoá nó bằng một `atomic_exchange` ở đầu `svc_listen_feed`, đổi bộ dò giữa hai bước, sang mạng thì xoá front, trạng thái LSTM, nửa lượt và bộ giữ; mạng chỉ chạy ở `nhan_task`, nhân 0 (KẾ HOẠCH §3.10). Hai lần ghi trước một lần lấy gộp làm một, lần sau thắng. NVS ghi ở `net_task` qua `q_config` | đọc `svc_listen.c`, `app_tasks.c`; trên board C gửi `SET_CONFIG` 0 rồi 1 | ✅ 14/12 board C: `windows cut by dsp_afe's GMM` rồi `windows cut by the vad net`, không khởi động lại, không bỏ khung (`board_c.md` §9) |
| 8.45 | Khối PSRAM đi qua hàng đợi con trỏ (`q_activities`, `q_wants`, `q_clip`) bị giải phóng hai lần, hay rò khi bản mới đè bản cũ | mỗi hàng sâu 1 và chỉ một task gửi: nó rút khối đang chờ, trả bộ nhớ, rồi mới gửi khối mới; `xQueueReceive` trao khối cho đúng một phía, nên khối luôn có một chủ; người nhận trả bộ nhớ. Không dùng `xQueueOverwrite` với con trỏ: khối bị đè thì không ai trả | đọc `net_mqtt` (`hand_block`), `app_sets` (`want_clips`), `svc_voice` (`take_want`); gửi bộ việc 20 lần liền trên board C, `heap_psram_free` về mức cũ 🔬 | ⏳ |
| 8.46 | Từ điển của lượt còn trong `svc_listen` một lúc sau khi lượt đã đóng, nên tên một việc nói trong lúc trò chuyện mở lượt mới mà không ai gọi "vừng ơi" | `svc_journal` xin từ điển qua `s_focus_asked`, `nhan_task` đổi khi không câu nào dở; quyết định chốt lúc đã xin thôi mà chưa đổi (`app_sets_stale`) thì chỉ ghi log, không lên `q_dialog` hay `q_event_up`; trong lượt, câu không hiểu cũng vậy | đọc `app_sets`, `hand_over` của `app_tasks.c`; trên board C nói tên việc ngay sau "đã ghi xong" thì không vào lượt 🔬 | ⏳ |
| 8.47 | Lời đáp muộn của một lượt đã đóng (ảnh chấm xong sau khi hết giờ) rơi vào lượt sau, hay yêu cầu chụp mất vì `q_vision` đang bận | `app_journal_evt_t` mang `started_ms` của lượt, khác lượt đang chạy thì bỏ; `svc_journal` giữ yêu cầu chụp, ghi chú, đóng lượt thành cờ và thử lại mỗi vòng tới khi `q_vision` nhận; bản ghi đóng lượt giữ riêng, nên lượt mới bắt đầu ngay cũng không làm mất nó | đọc `svc_journal` (`pump`, `svc_journal_step`); `make parity-host` chạy test của `flow.h` | ✅ phần `flow.h` trên máy tính 17/12; trên board ⏳ |
| 8.48 | Nút dội tiếp điểm thành nhiều lần bấm, hay `dieu_task` (100 ms một vòng) bỏ sót một lần bấm ngắn | ngắt chỉ ghi lúc nhấn xuống đầu tiên và lúc nhả cuối cùng vào hai biến nguyên tử; `dieu_task` đọc, phân bấm ngắn, giữ lâu, và xoá; dưới 20 ms là dội | đọc `bsp_board`; trên board C bấm 20 lần, đếm 20 | ⏳ |
| 8.49 | `nhan_task` đổi sang bộ mới khi giọng chưa đủ, vì đọc số đếm của danh sách cũ lúc danh sách mới còn nằm trong `q_wants` | mỗi danh sách mang số hiệu tăng dần; `svc_voice` ghi số hiệu của danh sách nó đã soát thư mục và thấy đủ vào một biến nguyên tử (`svc_voice_whole`), `nhan_task` chỉ đổi khi số hiệu ấy là của danh sách nó vừa gửi | đọc `app_sets` (`want_clips`, `take_sets`), `svc_voice` (`publish_count`); trên board C gửi bộ có một câu mới: nhật ký board ghi đổi bộ sau khi câu ấy về thẻ | ⏳ |
| 8.50 | `nhin_task` (ưu tiên 1) giải ảnh của một lượt trong lúc `nhan_task` (2 khi chạy việc cửa sổ, 10 khi nhận hop) giải mã tiếng người nói xung quanh: lời đáp trễ cả chục giây, người dùng tưởng máy không nghe và nói "chụp" lại | `svc_journal` đặt `s_focus_asked` là `SVC_JOURNAL_FOCUS_REST` lúc chụp và lúc ghi chú; `nhan_task` đọc nó mỗi vòng, bỏ mọi cửa sổ (`svc_listen_rest`) và chỉ rút `q_clean`; hop bỏ đi làm `svc_listen` thấy bước nhảy `seq` và tự bắt đầu lại từ đầu. Không đụng mức ưu tiên của task nào | đọc `nhan_task`, `app_sets_step`; trên board C, có người nói chuyện bên cạnh, từ lời chụp tới lời đáp dưới 6 s | ⏳ |
| 8.51 | Trang board mở hay huỷ lần đăng ký giọng trên chip giữa lúc `xac_task` đang chấm, hay `httpd` chờ `xac_task` | `ENROL_START`, `ENROL_CANCEL` của trang đi `q_spk` từ `httpd` (`svc_web`) với timeout 0, theo giá trị như console và `dieu_task`; đầy thì trang nhận `BOARD_BUSY`; trạng thái đăng ký chỉ `xac_task` chạm (8.13) | đọc `svc_web`, vòng `xac_task`; trên board C bấm Bắt đầu hai lần liền (KẾ HOẠCH §10.18) | ⏳ |
| 8.52 | Lúc đăng ký giọng, câu đọc vào bản thu mà bộ nghe không nghe, hay bộ nghe mở cửa sổ trên lời ghi chú của một lượt nhật ký | `nhan_task` đọc `s_enrolling` (nguyên tử, 8.13) mỗi hop: đang đăng ký và `APP_BIT_NOTE_ON` thì hop vào cả `sb_note` lẫn `svc_listen`; ngoài lần đăng ký thì như 8.19. Lượt nhật ký và lần đăng ký không cùng lúc: lệnh nghe được khi đăng ký chỉ thành mẫu giọng (`REJECT SPEAKER_ENROLLING`), không mở lượt | đọc `nhan_task`; trên board C đăng ký một người qua trang, log có `enrolling` và đủ 10 lệnh giữ trong 10 ô (KẾ HOẠCH §3.19, §10.18) | ⏳ |
| 8.53 | Trang thấy số lệnh chip đã giữ từ một danh sách người nói cũ, hay ô lệnh không dừng khi chip giữ lệnh | `trang_task` đọc trạng thái người nói bằng `xQueuePeek` trên `q_roster` (sâu 1, ghi đè, `xac_task` ghi), một bản chép theo giá trị mỗi bước như `gui_task`; số lệnh đã giữ so với số lúc ô bắt đầu, lên thì đặt `APP_BIT_NOTE_STOP` như Dừng thu (8.29) | đọc `svc_web`, `gui_task`; trên board C ô lệnh dừng chưa tới 1 s sau khi chip giữ (KẾ HOẠCH §10.18) | ⏳ |
| 8.54 | Ghi thẻ từ task của esp-mqtt, hay khối đoạn văn đăng ký giọng rò hoặc giải phóng hai lần | `down/enrol` đi `q_enrol` (sâu 1, con trỏ) như `q_activities` (8.45): task của esp-mqtt chỉ kiểm schema và chép nguyên văn vào một khối PSRAM; `svc_voice` ở `nhin_task` ghi thẻ rồi trả khối; `httpd` (`svc_web`) chỉ đọc tệp ấy bằng `drv_sd_read` | đọc `net_mqtt` (`take_enrol`), `svc_voice`, `svc_web`; trên board C gửi đoạn mới hai lần liền, trang đọc đúng bản sau (KẾ HOẠCH §10.18) | ⏳ |
| 8.55 | Trang chọn mạng của app cứu hộ gọi `net_wifi_try` hay `net_wifi_scan` từ task của `httpd`, cùng lúc `app_main` gọi `net_wifi_tend`, nên hai task cùng đổi trạng thái của `net_wifi` | handler của `httpd` chỉ đặt yêu cầu (một mạng, hay một lần quét) vào một ô chép dưới spinlock; `app_main` lấy ra trong vòng chờ của nó rồi mới gọi `net_wifi_*`, như mọi việc của `net_task` ở firmware sản phẩm; PIN và số lần sai cũng chỉ đổi dưới spinlock ấy | đọc `recovery/main/setup.c`, `recovery_main.c`; trên board C: kẹt ở app cứu hộ với mạng cũ tắt, sau 5 phút chọn mạng khác trên trang, lần tải tiếp tục (§7.6) | ⏳ |
| 8.56 | `nhan_task` chạy việc chấm của câu đã chốt ở ưu tiên 10: các task 3–9 của nhân 0 (`dieu`, `xac`, `gui`, `mqtt`, `httpd`, `net`) đói, và `dieu_task` không nhận được quyết định vừa ra vì `nhan_task` đi tiếp sang cửa sổ sau | chỉ đợt bắt đầu lúc cửa sổ đầu hàng đã đóng (`svc_listen_deciding`) mới giữ 10, và hạ 2 ngay sau quyết định đầu tiên trao đi, nên `dieu_task` (8) và `xac_task` (3) chen vào liền; đợt vẫn dừng khi có khung chờ, và vòng ngoài vẫn chờ một tick khi `q_clean` trống. Phần đói tối đa là việc còn lại của một cửa sổ `window_s`, chưa tới 1 s, dưới 5 s của task watchdog | đọc vòng `nhan_task`; trên board C, lời đáp sau lệnh và `top` lúc nói; `heartbeat` không mất nhịp, MQTT không rớt | ⏳ |
| 8.57 | `cao_task` ở nhân 1 chen khung của `thu`/`sach`, `nhan_task` chờ mãi một front không về, hay front đọc lại PSRAM nó vừa ghi lúc nhân 0 chạy mạng và ra số sai (ADR-0027) | `cao_task` ưu tiên 1, dưới `thu` 17 và `sach` 16, ngăn xếp và ô việc ở RAM nội; một hop đang chờ là tối đa: `nhan_task` chỉ trao hop sau khi đã lấy hop trước, chờ mọi semaphore có hạn (100 ms), quá hạn thì hop ấy không có front và lần trao sau chờ việc dở xong; `front_reset` chỉ chạy khi không việc nào dở. Phép kiểm `front check` so từng bit với một front chạy ở nhân 0 trên cùng các hop | đọc `front_far.c`, vòng `cao_task`; trên board C: `front check 2000` lệch 0, `top` thấy `sach_task` trong 12,8 ms đỉnh, `cleanDropped` 0 | ✅ một phần 19/12: board C 0.1.39 `front check 2000` lệch 0 lúc đứng yên; lúc nói và µs đỉnh của `sach` chưa đo |
| 8.58 | Lệnh `feed` làm `thu_task` (nhân 1, hạn cứng 16 ms) chờ thẻ hay nhận từ `sb_feed` đã bị xoá | console đọc thẻ ở nhân 0 và gửi vào `sb_feed` với chờ có hạn, ở ưu tiên 11 trong lúc `feed` (trên `nhan_task`, vì ở 2 nó đói lúc việc chấm chạy ở 10), rồi về 2; `thu_task` nhận một hop với timeout 0, thiếu thì điền 0; con trỏ `sb_feed` trao bằng atomic, console bỏ con trỏ rồi chờ ba khung mới xoá bộ đệm; một `feed` một lúc. `thu_task` không gọi thẻ, khoá hay log | đọc `thu_task` và `feed_cmd`; trên board C, `feed` một lời ghi chú: `framesDropped` 0, số hop thiếu 0 | ⏳ |

## 9. Khoá

| # | Kiểu hỏng | Luật | Cách kiểm | Trạng thái |
|---|---|---|---|---|
| 9.1 | Mutex chờ vô hạn | cấm `portMAX_DELAY` cho mutex (CLAUDE.md §4.1) | `grep` ra rỗng | ✅ `xSemaphoreTake` duy nhất là `sys_storage.c:39`, chờ 200 ms @ 03/11 |
| 9.2 | Deadlock | chỉ một khoá, `m_storage`, là khoá lá | thêm khoá thứ hai phải ghi thứ tự vào KẾ HOẠCH §5.3 trước | ⏳ |
| 9.3 | Đảo ngược ưu tiên giữa nhân 1 và nhân 0 | task nhân 1 không lấy mutex nào; dữ liệu chung chỉ qua spinlock vài chục byte | `grep xSemaphoreTake` trong `svc_front` ra rỗng | ✅ `svc_front` không lấy khoá nào @ 03/11 |
| 9.4 | Giữ spinlock quá lâu | vùng `portENTER_CRITICAL` chỉ chép struct, không gọi hàm | đọc code | ⏳ |
| 9.5 | `nhin_task` đọc độ lệch giờ 64 bit rách giữa hai lần ghi của `do_task` | `s_clock` của `sys_time` chỉ đọc và ghi dưới spinlock; `settimeofday` và log gọi sau khi nhả khoá (KẾ HOẠCH §5.3) | đọc code; chụp lúc giờ vừa được nhận, `capture.utcMs` khớp `capturedUtc` suy từ giờ nhận | ⏳ |
| 9.6 | `do_task` (GPS) và `dieu_task` (`SET_TIME`) cùng đưa ứng viên: một task đặt `settimeofday` bằng độ lệch đã cũ sau task kia, giờ hệ thống giữ độ lệch cũ | sau `settimeofday`, task đọc lại độ lệch dưới spinlock, khác thì đặt lại tới khi khớp (KẾ HOẠCH §3.19) | test máy tính của vòng đặt lại; trên board, `clock moved` của hai nguồn và `time()` khớp `sys_time_utc_ms` | ⏳ |

## 10. ISR

| # | Kiểu hỏng | Luật | Trạng thái |
|---|---|---|---|
| 10.1 | Log, `malloc`, I2C trong ISR | cấm; chỉ `*FromISR` + trả cờ yield | ⏳ |
| 10.2 | Float trong ISR | cấm: ngữ cảnh FPU không được lưu cho ISR trên Xtensa | ⏳ |
| 10.3 | Mutex trong ISR | cấm; cần khoá thì `portENTER_CRITICAL_ISR` | ⏳ |

## 11. Watchdog

| # | Kiểu hỏng | Luật | Trạng thái |
|---|---|---|---|
| 11.1 | Task có vòng lặp mà không đăng ký watchdog | mọi task trong bảng §5.2 đăng ký và nạp mỗi vòng, trừ `nhin_task`: một ảnh giữ nó nhiều giây ở ưu tiên 1, nên board C đặt hạn 15 s cho IDLE0 (`sdkconfig.board_c`); giữa hai lần nạp của `xac_task` có một lần chạy b0 504 ms trung vị, b3 ~1,4 s, dưới 5 s của task watchdog, và IDLE0 đói đúng chừng ấy | ⏳ |
| 11.2 | Task có watchdog chặn vô hạn → watchdog kêu nhầm tên | mọi chỗ chờ có hạn (§3), hết hạn thì nạp rồi chờ tiếp | ⏳ |
| 11.3 | IDLE1 không bao giờ chạy | `sach_task` chặn trên `q_frame` giữa hai khung; ở tải tới ~51% (NSNet-16k L, KẾ HOẠCH §5.6) IDLE1 luôn có lượt. `phu_task` chặn sau mỗi phần việc, nên IDLE1 chạy giữa hai op; một cửa sổ b3 giữ nhân 1 lâu nhất cỡ một op, dưới 5 s của task watchdog | ⏳ |

## 12. FPU và nhân

| # | Kiểu hỏng | Luật | Trạng thái |
|---|---|---|---|
| 12.1 | Task không ghim dùng float bị IDF ghim ngầm vào nhân nó chạy lần đầu | mọi task ghim khi tạo | ⏳ |
| 12.2 | Việc có hạn cứng nằm chung nhân với Wi-Fi | chỉ `thu` + `sach` ở nhân 1, cộng `phu_task` ưu tiên 1 khi bật hai nhân | ⏳ |
| 12.3 | Task dùng thanh ghi PIE bị chen giữa một nhân asm | IDF lưu ngữ cảnh của cả hai bộ đồng xử lý của S3 (FPU và `cop_ai` của PIE) khi đổi task, như FPU; mọi task chạy nhân PIE đều ghim nhân (`phu_task` ở nhân 1) | lượt dò hai nhân khớp từng bit trong lúc `sach` (esp-dsp dùng PIE) chạy chen | ⏳ |

## 13. Đo tải và mất khung

| # | Cần biết | Đo bằng | Trạng thái |
|---|---|---|---|
| 13.1 | Tải từng nhân | `FREERTOS_GENERATE_RUN_TIME_STATS` ở `bench` | ⏳ |
| 13.2 | Khung mất ở DMA | callback tràn của I2S → `dma_overflows` | ⏳ |
| 13.3 | Khung mất giữa `thu` và `sach` | `frames_dropped` | ⏳ |
| 13.4 | Khung mất giữa `sach` và `nhan` | `clean_dropped` + điểm cao nhất `q_clean` | ⏳ |
| 13.5 | µs đỉnh của `sach_task` | `SR_PROFILING` ở `bench`, ghi histogram | ⏳ |

Cả năm số đi trong `heartbeat` (KẾ HOẠCH §7.3), nên chạy dài không cần cáp.

## 14. Phát hiện đang mở

| # | Bẫy | Chỗ | Hướng ra | Row |
|---|---|---|---|---|
| **P3** | `publish` có thể chờ mạng | `esp_mqtt_client_enqueue` lấy `MQTT_API_LOCK` với `portMAX_DELAY`, và task của esp-mqtt giữ khoá ấy khi gửi lại hàng đợi với timeout mạng 10 s: TCP nghẽn mà Wi-Fi còn nối thì `gui_task` đứng tới ~10 s, task watchdog kêu, `events_dropped` tăng; nhân 1 không bị | đặt `network.timeout_ms` dưới 5 s của task watchdog, hay sửa hợp đồng "never waits" của `net_mqtt.h`; thử bằng cách chặn cổng 1883 khi board còn Wi-Fi | E13-T15 |

## 15. Lệnh soát nhanh

```bash
X="--exclude-dir=managed_components --exclude-dir=build --exclude-dir=test_apps"

# mutex chờ vô hạn — phải ra rỗng
grep -rn $X "portMAX_DELAY" firmware/components firmware/main | grep -i "semaphoretake"

# gửi hàng đợi bỏ qua kết quả — mỗi dòng phải nằm trong một điều kiện
grep -rn $X "xQueueSend\|xStreamBufferSend" firmware/components firmware/main

# nhân 1 không lấy khoá — phải ra rỗng
grep -rn $X "xSemaphoreTake" firmware/components/svc_front

# cấp phát sau boot — chỉ được thấy trong *_init
grep -rn $X "malloc\|heap_caps_" firmware/components/svc_* firmware/components/dsp_* firmware/components/lang_*

# task IDF ghim về nhân 0
grep -n "AFFINITY_CPU0\|MQTT_USE_CORE_0\|WIFI_TASK_PINNED_TO_CORE_0" firmware/sdkconfig.defaults.esp32s3

# tầng phụ thuộc và độ thuần
python3 tools/check_layers.py && python3 tools/check_purity.py
```
