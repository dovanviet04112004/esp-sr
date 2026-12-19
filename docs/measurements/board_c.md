# Board C: kiểm phần cứng

Kiểm ngày 04/11 trên board C (KẾ HOẠCH §2.1, bảng chân §2.2), E2-T12. Chip và eFuse đọc bằng esptool và espefuse. Các khối
còn lại chạy bằng app thử `firmware/test_apps/board_c` (`make board-c-check`), dựng trên IDF 6.0.2 và `esp32-camera` 2.1.7:
máy tính gửi một ký tự qua UART0, app chạy một khối rồi in kết quả.

## 1. Kết quả từng khối

| Khối | Chân | Kết quả | Trạng thái |
|---|---|---|---|
| Chip, flash, PSRAM | | ESP32-S3 QFN56 rev v0.2, flash 16 MB quad (mã 0x46 / 0x4018), PSRAM 8 MB AP_3v3, VDD_SPI 3,3 V; secure boot và mã hoá flash tắt | đạt |
| UART0, chế độ nạp | 43, 44, 0 | ROM in `boot:0x3 (DOWNLOAD(USB/UART0))`, trả lời SYNC ở 115 200 baud | đạt |
| Micro | 9, 3, 48 | khe trái: nền −67 dBFS, đỉnh −56 dBFS; khe phải: −16 tới −22 dBFS, đỉnh 0 dBFS, là dây thả nổi | đạt, **khe trái** |
| Loa | 9, 3, 14 | tone 1 kHz ở −20 dBFS: chủ repo nghe thấy; micro đo 1 kHz từ −113 lên −52,6 dBFS, tắt tone về −99,8 dBFS | đạt |
| Camera | 18, 38–41, 15, 4–8, 16, 17, 46 | OV5640 (PID 0x5640, SCCB 0x3C); QVGA RGB565, XCLK 20 MHz: 30/30 khung, 7,9 khung/s; dải màu thử cho OR 0xFF, AND 0x00, cả tám dây đổi mức; ảnh là cảnh thật, còn nhòe | đạt |
| Thẻ SD | 10–13 | `sdmmc_card_init` qua SPI 20 MHz: SDHC tên `SD16G`, 29 818 MB; chưa đọc ghi | đạt |
| I2C | 1, 2 | hai dây có kéo lên; thấy thiết bị ở 0x48 và 0x68 | đạt, chưa biết là gì 🔬 |
| GPS | 20 | NMEA 9600 baud, cả GPS lẫn BeiDou; báo `ANTENNA OPEN`, chưa có vị trí | đạt, **thiếu anten** |
| Hồng ngoại | 19 | yên thì ở mức cao; vẫy tay đổi mức 266 và 165 lần trong hai lượt 8 s, rung ở mức mili giây | đạt, cần lọc |
| Đèn | 42 | chớp ba lần, chủ repo thấy | đạt |

## 2. Vấn đề của board

- **Không reset được từ máy tính.** CP2102 là mạch rời, DTR và RTS không tới EN hay GPIO 0, và board có nguồn riêng nên rút
  cáp USB không khởi động lại chip. Nút duy nhất là GPIO 0. Cách xử lý ở KẾ HOẠCH §2.1.
- **Khe phải là rác.** Đọc hai khe sẽ trộn rác vào tiếng; phải đọc đúng khe trái.
- **Không có chân tắt ampli.** Ampli luôn thức và nhận xung của micro. Bản sản phẩm đầu tiên để GPIO 14 thả nổi và loa rè
  (chủ repo nghe thấy 04/11); `bsp_board` giữ chân ấy ở mức thấp.
- **Đèn riêng tư là đèn chiếu sáng.** Board không có LED trạng thái, nên GPIO 42 sáng khi luồng tiếng mở.
- **GPS thiếu anten**, nên chưa kiểm được vị trí.
- **Hồng ngoại rung**, khi dùng phải lọc trong firmware.
- **Ống kính nét cố định, không có motor** (§4.3). Ảnh của vật gần nhòe vì vật nằm ngoài điểm nét đặt sẵn; đổi điểm nét bằng
  cách xoay ren ống kính, `make vision-live` hiện ảnh và độ nét. Cỡ JPEG không đo được độ nét: ảnh nhòe hẳn mà nhiễu ở độ lợi cao vẫn 69 KB, ảnh nét hơn 49 KB.
- **Hai thiết bị I2C** ở 0x48 và 0x68 chưa rõ là gì 🔬.
- **Micro chưa đo SNR và `pcm_shift`.** Board C tạm dùng `pcm_shift` 13 của board B 🔬.

## 3. Bản sản phẩm trên board

`make product BOARD=C` ngày 04/11, profile `bench`, 460 800 baud: `models.bin` 5,4 MB ghi trong 97 s, hash khớp mọi ảnh.

- Boot: `sr-30eda01e4630, 1 mic(s), 1 channel(s), speaker off`, thức ở 800‰, kiểm người nói tắt vì chưa có giọng mẫu.
- NVS đặt như board B: `pcm_shift` 13, `wake_th` 800, ngưỡng lệnh 300 / 10 / 65 535.
- Mạng `esp` như board B, broker ở PC, trạng thái `ONLINE`.
- Heartbeat đầu: RAM nội còn 48,5 KiB, thấp nhất 23,6 KiB, không rớt khung, DMA hay sự kiện.
- `WAKE` đầu tiên điểm 0,84 lúc 17:05:43, chưa rõ là người nói thật hay thức nhầm 🔬.

## 4. Luồng ảnh và RAM nội (E15-T7, T15, T20, T21, 04/11)

Firmware sản phẩm, profile `bench`, một micro, b0, `detect` dựng lúc boot, broker ở PC, không ai nói. Cảnh cố định: một cái
cốc cách camera ~30 cm, khung hình xoay 90°.

### 4.1 DMA của camera

`CONFIG_CAMERA_PSRAM_DMA` bỏ gần hết khung JPEG (`NO-EOI`): ở chế độ này `esp32-camera` chỉ dò dấu kết thúc JPEG ở 1 KB cuối,
mà sensor đệm thêm sau dấu ấy. Không bật thì đệm DMA 16 KB ở RAM nội, dò cả khung, mọi khung dùng được.

### 4.2 RAM nội

Lúc đầu Wi-Fi không đủ RAM: phiên MQTT chết khi gửi ảnh, RAM nội còn ~2,5 KiB. Cột trước là bản có Wi-Fi và lwIP ưu tiên PSRAM
(`SPIRAM_TRY_ALLOCATE_WIFI_LWIP`), đệm tĩnh RX và TX 6. Cột sau thêm các khoản ở bảng dưới.

| Bước của boot, B trống / khối lớn nhất | Trước | Sau |
|---|---|---|
| `storage` | 177 951 / 118 784 | 242 499 / 212 992 |
| `front` | 84 683 / 40 960 | 149 223 / 131 072 |
| `detect` | 84 063 / 40 960 | 148 603 / 131 072 |
| `camera` | 62 299 / 31 744 | 126 835 / 110 592 |
| `vision` | 59 919 / 31 744 | 124 595 / 106 496 |
| Wi-Fi lên | 10 319 / 5 120 | 74 763 / 57 344 |
| Heartbeat: trống, thấp nhất | 12,6 KiB, 4,2 KiB | 75,6 KiB, 35,2 KiB |

| Khoản lấy lại, DIRAM tĩnh | Giảm |
|---|---|
| Mã Wi-Fi và PHY, ISR của SPI, log ra khỏi IRAM (`.text`) | 25 260 B |
| Bảng thanh ghi của 14 sensor không lắp (`.data`) | 7 956 B |
| `.bss` của Wi-Fi, lwIP ra PSRAM; ngăn xếp `gui`, `dieu`, `luong` ra PSRAM; pool `q_frame` một kênh khi không có loa (`.bss`) | 30 880 B |
| **DIRAM tĩnh** | **226 619 → 162 523 B** |

`SPIRAM_MALLOC_RESERVE_INTERNAL` từ 32 KB xuống 8 KB không đổi tổng mà trả khối liền: vùng dành riêng không nhập vào khối lớn.

`front` lấy 77,8 KB: `hot` của `dsp_afe` một micro 75 072 B, trong đó `ns_omlsa` 33 312 B.

### 4.3 Ống kính

Giữ MCU lấy nét ở reset (`cam reg 3000 20`), ghi tay DAC ống kính (`3603`, `3602`), chụp mỗi vị trí. Phương sai Laplace của ba
vùng trên cùng một cảnh:

| DAC | Cỡ JPEG B | Giấy | Bàn | Giữa |
|---|---|---|---|---|
| 0 | 44 414 | 2,14 | 4,80 | 3,04 |
| 200 | 44 500 | 2,12 | 4,76 | 3,08 |
| 400 | 44 553 | 2,08 | 4,77 | 2,99 |
| 600 | 44 374 | 2,20 | 4,88 | 3,08 |
| 800 | 44 531 | 2,16 | 4,91 | 2,96 |
| 1 000 | 44 847 | 2,09 | 4,62 | 2,98 |

Cả dải DAC không đổi ảnh, chênh trung bình giữa các ảnh dưới 1,2 mức xám. Bật phần sụn lấy nét thì sáu lần trên cùng cảnh dừng
ở 0x147, 0x2AC, 0x18F, 0x1D6, 0x02A, 0x055, ảnh vẫn y hệt: nó dò trên nhiễu. Chủ repo xác nhận ống kính là ống ren tròn. Mỗi lượt
dò tốn ~900 ms, nạp phần sụn ~4 s lúc boot, nên bỏ.

### 4.4 Chất lượng JPEG

`jpeg_quality` của OV5640 là hệ số của bảng lượng tử, không phải thang 0–100 quen thuộc:

| `jpeg_quality` | DC độ sáng | Trung bình bảng độ sáng / màu | Cỡ ảnh, cùng cảnh |
|---|---|---|---|
| 12 | 12 | 43,3 / 64,4, cỡ JPEG Q60 | 33 KB |
| 6 | 6 | 21,7 / 32,2 | 44 KB |

Khung 4:2:2. Mặc định `esp32-camera` cấp `width × height / 5` = 184 320 B, chật cho cảnh nhiều chi tiết ở mức 6, nên board C cấp
320 KB (`CAMERA_JPEG_MODE_FRAME_SIZE`).

### 4.5 Thời gian từng chặng

| Chặng | Bản đầu, 33 KB | Bản cuối, 51 KB |
|---|---|---|
| Từ lệnh tới khung | 1 539–1 581 ms, gồm lấy nét ~900 ms | 673–751 ms, gồm chờ phơi sáng 7–8 lần lấy khung, 493–653 ms |
| Gửi ảnh | 353–1 410 ms, chờ từng khúc | 4–39 ms, xếp vào outbox |
| Giải JPEG 1:2 | 1 153–1 199 ms, `esp_jpeg` | 270–389 ms, `esp_new_jpeg` |
| `detect` | 4 329 ms, vùng mượn 0 / 32 768 B | **1 930–1 936 ms** (4 lần), vùng mượn đủ |
| Ghi thẻ | 131–208 ms, trước khi gửi | 176–308 ms, sau cùng |
| Boot tới `vision` | 10,5 s, nạp phần sụn lấy nét ~4 s | 6,5 s |

Từ lệnh tới lúc khung lên MQTT cộng các chặng ~3,0 s; chưa đo trọn một lượt từ host 🔬. Khung đến mỗi ~70 ms một lần lấy, tức một khung
của sensor bỏ một, vì chỉ có một đệm.

Lượt `detect` tách theo ưu tiên, `nhin_task` so với `nhan_task` (ưu tiên 10):

| `nhin_task` | Tiền xử lý | Mạng | Giải khung | Cả lượt |
|---|---|---|---|---|
| ưu tiên 1, dưới chuỗi nghe | 41 ms | 3 266–3 303 ms | 34–38 ms | 3 345–3 385 ms |
| ưu tiên 12, trên chuỗi nghe | 30 ms | 1 863–1 865 ms | 26 ms | ~1 920 ms |

Trong một lượt 3 385 ms ở ưu tiên 1, theo bộ đếm thời gian chạy của FreeRTOS: `nhin_task` 1 971 ms, `nhan_task` 1 316 ms (39%), `mqtt_task`
47 ms, `wifi` 37 ms, `tcpip` 18 ms; nhân 1: `sach_task` 702 ms (21%), `IDLE1` 2 679 ms. Chuỗi nghe là thứ duy nhất đáng kể. Khi ở trên nó,
`nhan_task` đuổi kịp phần khung tồn trong ~1,1 s (1 090 ms đo). Trong lúc ấy `nhin_task` đã về ưu tiên 1, nên ghi thẻ và sự kiện `CAPTURE`
đứng sau; khung đã gửi thẳng từ trước. `clean_dropped` 0 qua mọi lượt đo.

Đo ở ưu tiên 12, 19, 24 như nhau: không task nào trên `nhan_task` chiếm thời gian đáng kể. Con số 3,03 s đọc được lúc đầu ở các ưu tiên ấy
là bấm giờ sau khi hạ ưu tiên, gộp cả ~1,1 s chuỗi nghe đuổi kịp.

Vùng mượn: `s_loan` từng là một biến chung, `WeightLoan` của `wake` xin 0 B vẫn xoá nó khi hết lượt. `detect` chạy ở ưu tiên 1 nên
mất vùng ngay sau bước `wake` đầu tiên, và một mạng không xin được RAM sẽ thấy vùng của `detect`. Vùng giờ theo từng task.
`AI_ENGINE_LOAN_RESERVE_BYTES` 16 KB làm vùng hụt 64 B (`32704 of 32768`), xuống 8 KB thì đủ.

Lúc nghe, sau `esp_new_jpeg` (+6,5 KB DIRAM): RAM nội trống 65,0 KiB, thấp nhất 35,5 KiB.

Ngăn xếp `main` (E15-T27, 05/11): `app_boot` dựng mọi mạng trên `main`, dùng 3 340 B, ở mặc định 3 584 B chỉ dư 244 B. Heap báo khối lớn nhất theo bậc 2 KB
(`tlsf_fit_size`), và lỗ `main` để lại sau `app_main` không liền với khối ấy, nên ngăn xếp `main` lớn hơn là khối ấy nhỏ đi:

| `main` / `thu_task` | `main` dư | Vùng mượn | `detect` |
|---|---|---|---|
| 3 584 / 3 072 B | 244 B | 26 560 B | 1 950–1 954 ms |
| 5 120 / 3 072 B | 1 780 B | 24 512 B | 2 020–2 026 ms |
| 4 608 / 2 048 B, bản chốt | 1 268 B | 26 560 B | 1 951–1 959 ms (3 lần, boot 60) |

`thu_task` dùng 848 B, nên trả 1 KB `.bss` cho heap để bù phần `main` nới thêm.

Gửi lại tin QoS 1 (E13-T18, 09/11): esp-mqtt gửi lại tin chưa được xác nhận sau 1 000 ms, mà chuỗi nghe đuổi kịp giành CPU của `mqtt_task` ~1,1 s sau mỗi lượt `detect`,
nên `up/detections` đến hai lần (cách nhau 1,3 s, cùng `captureSeq`). Đếm số bản `Receiver` bỏ, `make detect` nối tiếp, `make vision-live` của chủ repo chạy cả hai lần:

| `NET_MQTT_RETRANSMIT_MS` | Lượt `detect` | `detections` nhận | Bản trùng |
|---|---|---|---|
| 1 000 (thư viện) | 5 | 5 | 3 |
| 5 000 | 6 | 6 | **0** |

Mẫu nhỏ, nhưng 3 trong 5 mà thành 0 trong 6 không phải ngẫu nhiên. Một lượt `make detect` 3,7–3,8 s, có lần 5,0 s.

Outbox của esp-mqtt sang PSRAM (E15-T25): vùng mượn vẫn 26 560 B, `detect` 1 950–1 954 ms, RAM nội thấp nhất 23 955 B, nên outbox không phải lý do vùng hụt. `qCleanPeak` 122–127 / 192 sau mỗi lượt
`detect`, `clean_dropped` 0.

**Vùng mượn của `detect` theo từng boot (10/11).** Cùng app, cùng model COCO, khối RAM nội lớn nhất lúc `link up` chỉ có vài mức, mỗi mức chốt cho cả
boot: 29 696, 34 816, 36 864 hay 38 912 B. Khối lớn nhất lúc chạy nhỏ hơn mức ấy 0–2 KB (MQTT khởi động sau `link up`). Heap
trước khi bật Wi-Fi giống từng byte (86 016 B liền ở bước `vision`), nên khối nhỏ nằm giữa xuất hiện trong lúc Wi-Fi nối; hai boot liền nhau
khác `aid` (3 so với 5) và RSSI (−46 so với −32 dBm), chưa chứng minh là nguyên nhân 🔬.

| `AI_ENGINE_LOAN_RESERVE_BYTES` | Boot | Khối lớn nhất lúc `link up` | Vùng mượn | `detect` |
|---|---|---|---|---|
| 8 192 | 94, 96, 98, 100, 102 | 29 696 B | 21 440 B | 2 016–2 031 ms |
| 8 192 | 95 | 34 816 B | 26 560 B | 1 950–1 974 ms |
| 8 192 | 97, 99, 101, 103–105 | 36 864 B | 28 608 B | 1 951–1 962 ms |
| 2 048 | 107–110, 113 | 29 696 B | 27 584 B | 1 951–1 970 ms |
| 2 048 | 111, 112 | 36 864 B | 32 704 B | 1 941–1 956 ms |
| 2 048 | 114 | 38 912 B | 32 768 B, đủ | 1 931–1 936 ms |
| 2 048, giữ 40 960 B | 116–123 | 40 960 B sau `net settled` | đủ 32 768 B; một lượt 25 536 B | 1 930–1 948 ms; một lượt 1 992 |
| 2 048, giữ 36 864 B | 125–132 | 36 864 B sau `net settled` | đủ 32 768 B | 1 930–1 951 ms |

Vùng mượn là khối lớn nhất lúc chạy trừ dự trữ và 64 B đệm, nên dự trữ 8 KB biến bố cục 29 696 B thành vùng 21 440 B, dưới ngưỡng ~25 KB
mà tốc độ nhảy thêm ~65 ms. Các task khác chỉ cấp thêm khoảng 130 B RAM nội trong lúc `detect` chạy (RAM nội trống thấp nhất 23 955 B
trong khi vùng mượn 28 608 B đang giữ), nên dự trữ 8 KB không dùng tới. Hạ xuống 2 KB: RAM nội thấp nhất ở boot 114, vùng mượn đủ 32 768 B,
sau ba lượt `detect` và hai nhịp tim, 23,6 KiB (nhịp tim `heapInternalMin`), không thấp hơn trước; `dropped` dma, frames, clean, events, stream đều 0.
Chưa chạy dài để thấy đáy RAM nội 🔬.

**Giữ một khối RAM nội lúc Wi-Fi khởi động.** `net_task` giữ `APP_NET_HEAP_HOLD_BYTES` ngay trước `net_wifi_init` và trả nguyên khối khi MQTT lên (tối đa
10 s), nên Wi-Fi chia heap quanh khối ấy và khối liền lớn nhất sau `net settled` đúng bằng khối giữ, ở cả 16 boot đo, không còn mức 29 696 B.
- Giữ 40 960 B: đáy RAM nội 6,7 KiB; 23 trên 24 lượt `detect` 1 930–1 948 ms. Lượt còn lại chạy 1 992 ms vì `pitch` đang giữ vùng mượn
  14 272 B của nó lúc `detect` xin, nên `detect` chỉ được 25 536 B: hai vùng mượn chồng nhau, không do Wi-Fi.
- Giữ 36 864 B, đủ cho 32 768 B vùng mượn, 2 048 B dự trữ và 64 B đệm: đáy RAM nội **10,1 KiB** (nhịp tim `heapInternalMin`), 24 lượt `detect` 1 930–1 951 ms,
  `dropped` dma, frames, clean, events, stream đều 0; Wi-Fi và MQTT lên ở cả 8 boot.
- Lúc giữ khối, khối lớn nhất chỉ 7 680–8 704 B, nên `pitch` (chạy suốt lúc nghe) mượn 5 568 hay 6 592 B trên 14 272 B xin trong vài giây ấy. Chưa đo
  `pitch` chậm bao nhiêu 🔬.
- Đáy RAM nội trước khi giữ là 23,6 KiB; giữ 36 864 B lấy đi ~13,5 KiB lề lúc Wi-Fi khởi động. Mới thử trên mạng `esp` (hotspot điện thoại); nơi nhiều
  AP hơn thì lượt quét Wi-Fi cần nhiều RAM nội hơn 🔬.
- Không đưa vào sản phẩm: lợi thêm ~20 ms chênh lệch giữa các boot, đổi lấy ~13,5 KiB lề RAM nội lúc khởi động. Bản chốt chỉ hạ dự trữ xuống 2 KB; boot 133
  chạy 1 944, 2 029, 1 944 ms, lượt 2 029 ms nhiều khả năng là vùng mượn của `pitch` chồng lên `detect` như ở boot 123 🔬.

### 4.6 `detect` trên ảnh thật

Ảnh đầu (`jpeg_quality` 12, chưa có đèn) board ra 0 hộp. Cùng ảnh, giảm 1:2 trên PC, qua mô phỏng int8 của ESP-PPQ: điểm cao nhất
0,19 `microwave`, dưới ngưỡng 0,25, khớp board. Xoay ảnh đúng chiều thì `bottle` 0,31: khung xoay 90° làm `detect` kém đi.

Ảnh sau (`jpeg_quality` 6, đèn sáng) board ra `suitcase` 0,57–0,86 trên cái cốc, có lượt ra 0 hộp. Khung ở đúng chỗ, tên sai: cốc nằm
ngang và nhòe.

Chỉnh ống kính tay, lật sensor (`vflip`, `4514` = `BB`), xoay 90° lúc giải JPEG, cùng cái cốc ~30 cm:

| Ảnh qua `detect` | Kết quả |
|---|---|
| Nằm ngang, float trên PC | `book` 0,16, dưới ngưỡng |
| Đúng chiều, float trên PC | `cup` 0,72 |
| Đúng chiều, trên board, 3 lần liên tiếp | **`cup` 0,88–0,91**, khung (0, 122)–(359, 570) trên 360 × 640 bao đúng cốc, 1 921–1 947 ms |

Mới một vật, một cảnh: chưa phải phép chấm độ đúng của `detect` trên board C 🔬. Chữ trên cốc đọc rõ ở ~30 cm. Khung gửi đi 64 KB.

### 4.7 Xem trực tiếp

`make vision-live`, 1280 × 720, `jpeg_quality` 6, 49–64 KB một khung: 3,4–5,4 khung/s, tuổi khung mới nhất ở host dưới 0,2 s, QoS 0, không
ghi thẻ. Windows hay tự chuyển PC về mạng nhà, broker mất đường tới board, nên trang báo `NO SIGNAL` sau 2 s không có khung.

Ống kính rất nhạy: ren đi ~0,4 mm một vòng 🔬, còn từ vô cực tới 30 cm thấu kính 3,6 mm chỉ dịch ~0,04 mm, nên 1/8 vòng đã qua hẳn vùng
nét. Độ nét trên trang: bậc thang lớn nhất ở bản thu nhỏ 160 × 90 chia cho độ tương phản. Ảnh nhòe ~7, ảnh đầu ~33, sau khi chỉnh 43.

### 4.8 Khung 5 MP, bước 0 (10/11)

Bản thử, không commit: `contracts/vision.yaml` 2560 × 1920 (`FRAMESIZE_QSXGA`, 4:3), `CAMERA_JPEG_MODE_FRAME_SIZE` 716 800 B, trần hàng đợi gửi ảnh 64 KB,
chất lượng 6 và 4407 chỉnh qua `cam reg 4407 <giá trị>`. Cảnh phòng tĩnh, cùng chỗ đặt board.
- Vòng 1, giải mã 1:5 ra 512 × 384 (RGB 590 KB): PSRAM trống sau boot 125 004 B (412 748 B ở 720p), gửi ảnh báo `outbox_enqueue: Memory exhausted`, bộ giải JPEG
  báo `allocate memory failed`; ảnh vẫn lên thẻ.
- Vòng 2, giải mã 1:8 ra 320 × 240 (chỉ để nhường PSRAM, `detect` không dùng được): PSRAM trống 484 428 B, gửi và giải mã chạy.

| Chất lượng | JPEG | Từ lệnh tới khung | Gửi | Giải JPEG 1:8 (hiệu `detect` log và `detectMs`) | Thẻ | Cả lệnh từ host |
|---|---|---|---|---|---|---|
| 4 | 521 389 B | 3 292 ms | 2 981 ms | ~2 290 ms | 1 376 ms | 9,8 s |
| 6 | 363 892 B | 3 287 ms | 2 828 ms | ~2 079 ms | 1 203 ms | 9,1 s |
| 10 | 228 731 B | 3 250 ms | 895 ms | ~2 027 ms | 696 ms | 7,2 s |
| 16 | 163 787 B | 5 492 ms | 381 ms | ~2 003 ms | 496 ms | 8,8 s |
| 30 | 125 666 B | 5 272 ms | 2 445 ms | ~1 985 ms | 417 ms | 10,6 s |

720p cùng chất lượng 6 (§4.5): 51–57 KB, từ lệnh tới khung 673–751 ms, gửi 4–39 ms, giải JPEG 1:2 270–389 ms, thẻ 176–308 ms, cả lệnh ~3,7 s.
- Chờ phơi sáng 5–7 khung mất 2,8 s ở ba lượt đầu và 4,8–5,1 s ở hai lượt sau (cùng phơi sáng 8400, gain 23); chưa rõ vì sao.
- Gửi 126–521 KB mất 0,4–3,0 s với hàng đợi 64 KB, không đều giữa các lượt.
- Giải JPEG 5 MP về 320 × 240 mất khoảng 2,0–2,3 s, gấp 5–8 lần 720p.
- Góc nhìn: ảnh 5 MP là cả mảng 4:3, ảnh 720p là dải 16:9 ở giữa, tức 75% bề ngang của ảnh dựng đứng, cả chiều cao. Quy đổi khung từ ảnh `detect`
  (360 × 640) sang ảnh 5 MP dựng đứng (1920 × 2560): x' = 240 + x / 360 × 1440, y' = y / 640 × 2560. Kiểm bằng một vật (đầu ghế) lệch ~2% 🔬.
- Độ nét: trích 720 × 720 điểm ở giữa ảnh 5 MP vẫn mềm (lưới ghế không tách ra, nhiễu): cảnh ở xa ngoài tầm nét cố định 30 cm, nên điểm ảnh nhiều chưa
  thêm chi tiết. Chưa thử vật ở đúng 30 cm 🔬.

**Bản đầu của hai cỡ khung (E15-T29, 10/11), bộ đệm khung 512 KB, ảnh đầy đủ chất lượng 10, trần outbox ảnh 128 KB:** 10 lượt
`make detect` và 5 lượt `PHOTO`, boot 140.
- Khung 720p chụp và lên host ở cả 10 lượt (53,8–54,7 KB, chụp 636–1 228 ms). Ảnh đầy đủ chụp và lên thẻ ở cả 15 lượt: 220,9–226,1 KB
  ở cảnh phòng, 266,9–309,5 KB khi cảnh đổi; chụp 2,9–3,4 s, có lượt 6,3 s và 11,2 s khi phơi sáng chờ 13–14 khung.
- PSRAM trống: 216 140 B ở bước `vision` lúc boot, nhưng **122 364 B lúc đứng yên** sau khi Wi-Fi và MQTT lên, thấp nhất 9 968 B.
- Hỏng: giải JPEG 720p báo `JPEG allocate memory failed` ở 9 trên 10 lượt (`DETECT_FAIL`), khúc đầu của ảnh đầy đủ báo
  `outbox_enqueue: Memory exhausted` ở 14 trên 15 lượt (lượt còn lại MQTT đã rớt); MQTT rớt ba lần `No PING_RESP`. Một lượt `detect` chạy được
  thì giải JPEG mất ~1,7 s thay vì 270–389 ms.
- Một lượt "nhận diện" cần ~130 KB PSRAM tạm (ảnh 720p trong outbox, bộ giải JPEG, `detect`), một ảnh đầy đủ tới 144 KB (trần outbox
  cộng một khúc): cả hai quá 122 KB.

**Bản chốt (E15-T29, 10/11): bộ đệm khung 384 KB, ảnh đầy đủ chất lượng 12, trần outbox ảnh 128 KB.** Boot 142: 10 lượt `make detect`,
5 lượt `PHOTO`, rồi 3 lượt `--capture DETECT --once` bấm giờ ở host. Cảnh lúc này có người ngồi làm việc.
- Đủ cả 15 lượt. Ảnh 720p 60,6–70,5 KB; khung ra ở cả 10 lượt (`person`, `tv`, `chair`), `detectMs` 1 935–2 029. Ảnh đầy đủ 226–258 KB;
  khung trên `_full_boxes.jpg` nằm đúng người, màn hình và ghế.
- PSRAM trống 347 212 B ở bước `vision`, **253 648 B lúc đứng yên, thấp nhất 84 260 B**; RAM nội thấp nhất 21 767 B. Không còn
  `Memory exhausted` hay `JPEG allocate memory failed`, MQTT không rớt.
- Ảnh 720p: chụp 756–888 ms, xếp outbox 4–59 ms, thẻ 250–461 ms. Từ sau lúc gửi tới trước lúc ghi thẻ 3 585–3 707 ms: giải JPEG ~0,4 s,
  `detect` ~1,94 s, rồi ~1,3 s tới lúc ghi thẻ, nhiều khả năng là `up/detections` chờ `mqtt_task` trong lúc chuỗi nghe đuổi kịp (§4.5) 🔬.
- Ảnh đầy đủ: chụp 2,9–3,4 s, gửi 0,3–2,0 s (hai lượt 7,3 và 10,1 s), thẻ 0,67–0,83 s.
- Ở host: khung về 3,4–3,6 s sau lệnh, như trước; ảnh đầy đủ về sau đó 5,2–5,7 s, cả lệnh 8,6–9,3 s. `PHOTO` 3,8–4,3 s, lượt đầu 10,9 s
  vì gửi mất 7,3 s.

**Khung `detect` 640 × 480 (E15-T30, 10/11), giải thẳng về 512 × 384, ảnh nhỏ không ghi thẻ, live ở khung đầy đủ.** Boot 145: 10 lượt
`make detect`, 5 lượt `PHOTO`, rồi 4 lượt bấm giờ ở host; `vision-live` tắt.
- Đủ cả 15 lượt. Ảnh `detect` 28,9–31,7 KB (60,6–70,5 KB ở 1280 × 720); `detectMs` 1 935–1 939; khung 4:3 thấy rộng hơn, có lượt ra 4 `person`.
- Bước 50 Hz theo hệ số đọc lại: 640 × 480 `line total 2060, PLL x180, 10 ms is 218 lines`, khung đầy đủ `2844, PLL x200, 175 lines`.
- PSRAM trống 448 588 B ở bước `vision`, **356 672 B lúc đứng yên, thấp nhất 191 740 B** (253 648 và 84 260 B với RGB 640 × 360).
- Chụp ảnh `detect` 681–1 266 ms, phần lớn 771 ms: không nhanh hơn 1 280 × 720 (756–888 ms), vì thời gian nằm ở các khung chờ phơi sáng.
  Từ sau lúc gửi tới hết `detect` 3 427–3 490 ms, nhanh hơn chừng 150 ms nhờ giải JPEG nhỏ; một lượt 5 819 ms.
- Ở host khung về 3,2–4,4 s sau lệnh, không khác 3,4–3,6 s của 1 280 × 720 trong độ dao động của lượt chụp.
- Ảnh đầy đủ sau khung 640 × 480: chụp 2,9–8,3 s (sau 1 280 × 720 là 2,9–3,4 s), về host 8,6–11,4 s sau lệnh. `PHOTO` không qua khung nhỏ:
  3,7–4,2 s. Nguyên nhân: thanh ghi phơi sáng đếm 1/16 dòng, và ba cỡ cùng ổn định ở 30 ms trong phòng này (8 400, 10 464 và 9 072, tức 525,
  654 và 567 dòng, đúng ba bước 10 ms của mỗi cỡ). Một dòng dài 56,9 µs ở khung đầy đủ (2 844 điểm, 50 MHz), 45,8 µs ở 640 × 480 (2 060,
  45 MHz), 52,9 µs ở 1 280 × 720 (2 644, 50 MHz). Giữ số dòng khi đổi cỡ thì khung đầy đủ phơi 37 ms sau 640 × 480 (quá 25%), 32 ms sau
  1 280 × 720 (quá 8%), và AEC dò lại lâu hơn.
- Live 5 MP: 0,83–1,02 khung/s, khung 2560 × 1920 ~274 KB.

**Quy đổi phơi sáng khi đổi cỡ (E15-T30, 10/11).** `drv_camera_use` quy phơi sáng theo tỉ lệ thời gian dòng, giữ độ lợi, ghi lúc AEC và AGC ở
chế độ tay rồi trả tự động. Boot 147, cùng bài thử 10 lượt `make detect` và 5 lượt `PHOTO`.
- Phép quy đổi đúng: `exposure 10464 -> 8421` khi sang khung đầy đủ (AEC ổn định ở 8 400), `8400 -> 10437` khi về 640 × 480 (AEC ở 10 464).
- Ảnh đầy đủ sau khung `detect`: chờ phơi sáng 6–7 khung, 2,30–2,78 s ở 7 trên 10 lượt, 10–11 khung, 4,1–4,6 s ở 2 lượt, 5 khung 4,5 s ở một lượt
  độ lợi nhảy 33 → 60; chụp 2,9–5,3 s. Hết các lượt 6–8 s của bản không quy đổi, nhưng chưa xuống dưới 6 khung.
- `PHOTO` từ trạng thái nghỉ: chờ 4–5 khung, 1,45–1,93 s, chụp 2,1–2,6 s (2,9–3,2 s ở bản không quy đổi).
- Khung `detect` sau ảnh đầy đủ: 4–7 khung, 0,54–1,07 s ở 8 trên 10 lượt, nhưng **18 khung, ~3 s ở 2 lượt** (chụp 3,2 s): chưa gặp ở bản không quy
  đổi (4–7 khung). Nghi giá trị quy đổi lệch lưới bước 10 ms của cỡ mới (10 437 so với 3 × 3 488 = 10 464; 8 421 so với 3 × 2 800 = 8 400), làm AEC
  dò quanh lưới; chưa thử làm tròn 🔬.
- `detectMs` 1 939–1 947; ảnh `detect` 24,7–30,3 KB; ảnh đầy đủ 195,8–360,6 KB (lượt 360,6 KB độ lợi 60). PSRAM trống lúc đứng yên
  354 336–358 232 B, thấp nhất 194 680 B; RAM nội thấp nhất 22 119 B.
- Hai lượt `PHOTO` hỏng vì MQTT rớt (`No PING_RESP`, `session down` hai lần): một ảnh không gửi được (`ESP_ERR_INVALID_STATE`, vẫn lên thẻ),
  một lệnh không tới board. Một lần ghi thẻ 5 361 ms.

**Làm tròn phơi sáng quy đổi về bước 10 ms của cỡ mới (E15-T31, 11/11).** Boot 156, cùng bài thử 10 lượt `make detect` và 5 lượt `PHOTO`.
- Quy đổi nằm đúng lưới: `exposure 10464 -> 8400` sang khung đầy đủ, `8400 -> 10464` về 640 × 480; AEC dừng ở đúng giá trị ấy cả 15 lượt.
- Khung `detect`: 6 khung (một lượt 7), 0,84–1,03 s, chụp 0,99–1,22 s; không còn lượt 18 khung.
- Ảnh đầy đủ sau khung `detect` và `PHOTO`: 6 khung, 2,31–2,37 s ở cả 15 lượt, chụp 2,94–3,01 s (2,9–5,3 s trước khi làm tròn). `PHOTO` về host
  3,8–4,6 s.
- `detectMs` 1 936–1 946; đủ ảnh cả 15 lượt; PSRAM trống lúc đứng yên 358 232 B, thấp nhất 193 768 B; RAM nội thấp nhất 22 071 B.
- Khung `detect` chờ 6 khung thay vì 4–5 của bản không quy đổi: độ lợi mang từ ảnh đầy đủ (30) về 28 ở 640 × 480 trong hai khung đầu, nên
  phép đếm khung đứng yên bắt đầu lại; chụp lâu hơn bản ấy ~0,3 s nhưng không còn lượt dài.
- Không lượt nào rớt MQTT. Dòng `session down` ở đầu log là lúc bài thử khởi động lại board (`net_wifi: down, reason 8`, tức
  `ASSOC_LEAVE`), không phải rớt mạng.
- Hai lần `No PING_RESP` của boot 147 là rớt thật: board rảnh giữa hai lượt, Wi-Fi vẫn nối (không có `net_wifi: down`), mà ping của esp-mqtt
  (gửi sau 7,5 s im lặng, chờ tới 15 s với keepalive 15 s) không có trả lời; log EMQX ở mức warning không ghi gì lúc ấy. Ba lần của boot 140
  trùng lúc PSRAM còn ~10 KB, chưa gặp lại từ khi bộ đệm còn 384 KB. Log serial của boot 147 không còn, nên chưa khoanh được chặng nào tắc 🔬.

**Chạy dài 30 phút có log mọi chặng (11/11, boot 156).** `make detect` mỗi 30 s; cùng lúc log serial gắn giờ PC, `ping.exe` tới board mỗi giây,
log EMQX mức info, `emqx ctl clients show` mỗi 5 s, và `srhost.live --jsonl`. Log ở `interim/net_soak/20261111/` của data root.
- MQTT không rớt: một phiên suốt 30 phút (`created_at` không đổi qua 328 lần đọc), 64 lần chụp.
- Ping 1 775 gói: trung vị 140 ms, 90% dưới 241 ms, 99% dưới 537 ms, 6 gói quá 1 s, lâu nhất 3,1 s. Mất 2 gói, mỗi lần một quãng ~4 s không có
  trả lời, lúc board rảnh, không có `net_wifi: down`. Độ trễ ấy là của modem sleep (`WIFI_PS_MIN_MODEM`): board thức theo nhịp DTIM của hotspot.
- esp-mqtt cắt phiên khi ping của nó không có trả lời trong 15 s (keepalive 15 s), nên quãng 4 s không đủ. Hai lần rớt của boot 147 cần quãng câm
  từ 15 s trở lên; chưa gặp lại 🔬.
- 3 trên 18 lượt đầu báo `no detections in 30 s` dù tin đã tới: `srhost.live` và `make detect` cùng lưu ảnh và vẽ khung vào một thư mục, một bên
  mở ảnh lúc bên kia đang ghi đè, lỗi của PIL làm `OneShot` bỏ qua tin `detections`. Ghi file nguyên tử và luôn ghi nhận tin đã tới: 46/46 lượt
  sau đó đủ.

**Ảnh đầy đủ hỏng khi phòng tối (11/11, 18:45, boot 173).** `PHOTO` và mọi lượt chụp khung đầy đủ ra `CAMERA_FAIL`: AEC lên độ lợi 234
(ban ngày 27–32), ảnh 2560 × 1920 ở chất lượng 12 nhiễu nên JPEG vượt bộ đệm khung 384 KB, `cam_hal` báo `FB-OVF` liên tục rồi
`NO-EOI`, `Failed to get frame: timeout`. Ban ngày cùng chất lượng 220–310 KB. Khung 640 × 480 vẫn chụp được.
- Chất lượng theo cảnh (E15-T35, boot 175, 176, độ lợi 248): khung chờ ở 50 nặng 229–258 KB; dự đoán ở 40 là 280–316 KB, thật
  274–299 KB (số mũ đo được ~0,76 giữa 50 và 40, contract dùng 0,9). 8 trên 8 lượt `PHOTO`, `DETECT` ra ảnh đủ, 7 lượt ở 40, một ở 50
  vì dự đoán ở 40 vượt ngưỡng 80% đúng 1 KB. Chất lượng 12 đặt lúc đổi cỡ từng để vài khung đầu ở 5 MP tràn (`FB-OVF`), đợt chờ
  1,83–1,93 s; đặt mức thô ngay lúc đổi cỡ: không còn tràn, đợt chờ 4 khung 1,37–1,46 s, chụp 2,51–2,57 s (bản cũ lúc sáng
  2,94–3,01 s). `PHOTO` về host 3,7–4,1 s. Ở độ lợi ấy mức 40 vỡ hạt: nhiễu chiếm dung lượng; khử nhiễu của OV5640 chưa thử 🔬.

### 4.9 Ghi nhật ký (E15-T32, 11/11)

Boot 158: bản đầu, mọi việc nằm trong `svc_vision`, hop ghi chú vào `svc_listen` như hop điếc. Boot 160: bản tách `svc_note` và `svc_journal`
(KẾ HOẠCH §3.19), hop ghi chú không vào `svc_listen`. Cả hai bật cảm biến. `make journal` 1 + 5 lượt ở boot 158, 5 lượt ở boot 160, không ai
nói với máy nhưng phòng có người nói chuyện (khung `detect` thấy 1–4 người). Log ở `interim/journal/20261111/` của data root, bản thu ở
`raw/images/sr-30eda01e4630/`, không vào git.
- Đủ cả 11 lượt: ảnh `detect`, khung, ảnh đầy đủ, `.wav`, `_journal.json`; `noteDropped` 0, `noteSaved` và `saved` đúng ở mọi lượt. WAV 16 kHz,
  một kênh, 16 bit; lượt đầu có tiếng nói −21 đến −25 dBFS từ 0,5 s đến 3,5 s, đuôi im −48 dBFS.
- Lời ghi chú dài 4,8–16,0 s: tiếng người trong phòng giữ đoạn ghi mở, nên chưa lượt nào dừng ở mốc 5 s "chưa ai nói". `qCleanPeak` 123 hop,
  `cleanDropped` 0.
- Hop điếc không giữ được bộ nghe: lượt 4 của boot 158 có `WAKE` 826 giữa lời ghi chú (09:33:05, ghi chú 09:33:01,9–09:33:15,5), rồi
  `REJECT LOW_MARGIN`, vì `wake` chạy trên mọi hop, kể cả hop điếc. Boot 160 không đưa hop ghi chú vào `svc_listen`: 5 lượt, 46 s ghi chú, không có
  `WAKE` hay `REJECT` nào suốt bài thử. Điều này đúng do cấu trúc; 5 lượt chỉ xác nhận, không đo được tỉ lệ.
- `detectMs` 1 946–1 969 khi cảm biến bật (1 936–1 947 khi tắt, §4.8); vùng mượn 30 656 của 32 768 B. Boot 160: RAM nội ở bước `sensors`
  101 771 B, khối lớn nhất 86 016 B; lúc nối mạng 51 375 B, khối lớn nhất 34 816 B; PSRAM ở bước `vision` 337 460 B, bằng boot 158, vì đệm khúc
  16 KB chuyển từ `svc_vision` sang `net_mqtt` mà không đổi cỡ.
- Heartbeat boot 160: RAM nội thấp nhất 22 699 B, PSRAM thấp nhất 78 672 B, PSRAM trống 208 364–246 508 B. Lúc đứng yên thấp hơn §4.8 ~112 KB:
  `sb_note` 97 KB, khối thẻ 8 KB, cảm biến ~4 KB.
- Lời ghi chú ghi xong thì khung `detect` chụp 1,09–1,34 s (6–8 khung đứng yên), ảnh đầy đủ chụp 2,94–2,96 s, gửi 0,3–0,9 s (một lượt 6,2 s),
  ghi thẻ 0,70–0,89 s. Mục nhật ký về host 16,0–29,3 s sau lệnh, phần lớn là lời ghi chú. Khung `detect` của boot 160 chờ 7–8 khung thay vì 6
  (độ lợi 27 so với 30–32), chưa rõ vì cảnh hay vì gì khác; code camera không đổi giữa hai bản 🔬.
- Lượt đầu tiên của boot 158 chậm hẳn: ảnh đầy đủ chụp 7,5 s, ghi thẻ 4,6 s. Chưa gặp lại ở 10 lượt sau 🔬.
- `_journal.json` mang bản `up/sensors` mới nhất: GPS chưa có fix trong nhà (thấy 12 vệ tinh, ăng-ten báo hở), hồng ngoại, gia tốc, con quay,
  nhiệt độ của MPU-6500, ADC 0 mV ở cả bốn kênh vì chưa nối gì (§7). Board C không có cảm biến quang phổ.
- `.JSN` trên thẻ (boot 162, 164, 3 + 3 lượt): `card kept` cả 6 lượt. Bản đầu in vào đệm 8 KB cố định: PSRAM ở bước `vision` 329 160 B,
  thấp nhất 68 784 B. Bản in vào vùng JSON của `nhin_task`: 337 356 B ở bước `vision` (kém bản không có `.JSN` 104 B, chỗ cho một lần đọc
  cảm biến), thấp nhất 79 876 B, `jsonArenaPeak` 7 896 B. Mục thật ~0,8 KB; tệ nhất, 32 khung, ~4,1 KB (tính). Nội dung trên thẻ chưa
  đọc lại: console chưa có lệnh đọc thẻ 🔬.
- Tiếng bíp nhận lệnh lọt vào đầu lời ghi chú (chủ repo nghe thấy, 11/11). Lời ghi chú bắt đầu lúc lệnh được nhận, khi hai tiếng bíp
  1500 Hz còn đang phát; khử vang bớt chúng còn −38 đến −49 dBFS. 5 trên 13 lượt nói bằng giọng ở boot 164 (`000008`, `000009`,
  `000017`–`000019`) có 1500 Hz chiếm 85–97% năng lượng ở 40–140 ms đầu, nền sau đó −29 đến −31 dBFS; các lượt `make journal` không có
  tiếng bíp nên sạch. Tiếng bíp ra loa ở −12 dBFS: khử vang bớt 26–37 dB, nhưng một tiếng thuần trên nền im vẫn nghe rõ.
- Lời ghi chú và ảnh cùng lúc (boot 166, 5 lượt `make journal`, `ghi_task` ghi thẻ trong lúc `nhin_task` chụp): đủ cả 5 lượt, `noteDropped`
  0, `cleanDropped` 0. Khung `detect` chụp ngay sau lệnh, 1,27–1,36 s; ảnh đầy đủ chụp 3,02–3,53 s, ghi thẻ 0,41–0,87 s trong lúc
  `ghi_task` cùng ghi. Mục về host 9,3–15,1 s sau lệnh với lời ghi chú 5,2–12,2 s; bản nối tiếp cần lời ghi chú cộng ~10 s.
- `sb_note` đầy nhất 122–125 hop (~2 s, 65% của 3 s): lượt `detect` chạy trên `nhan_task`, `nhan_task` chép bù một lượt khi xong.
- Chặng `detect` của `svc_vision` (giải JPEG, `detect`, gửi khung) 2,12–2,15 s, so với 3,37–3,46 s khi chụp sau lời ghi chú;
  `detectMs` 1 945–1 949 không đổi. Trong lúc ghi chú `svc_listen` không chạy, nên nhân 0 rảnh hơn cho phần giải JPEG ở ưu tiên 1.
- RAM: `ghi_task` dùng 928 của 4 096 B ngăn xếp ở PSRAM; PSRAM ở bước `vision` 333 340 B (kém 4 KB), thấp nhất 76 748 B; RAM nội ở bước
  `sensors` 101 227 B, khối lớn nhất 81 920 B (kém 4 KB), lúc nối mạng vẫn 34 816 B, vùng mượn vẫn 30 656 B; RAM nội thấp nhất 22 131 B.

### 4.10 Bản ghi, thẻ và gửi bù (E15-T36, 11/11)

Boot 178 và 180, cảm biến bật, chụp bằng `cam shot` trên console, `srhost.live` nhận và gửi ack, broker tắt bằng `docker stop sr-emqx`.
Log và script ở `interim/outbox/20261111/` của data root, ảnh và lời ghi chú ở `raw/images/sr-30eda01e4630/`, không vào git.
- Có broker (boot 178, `PHOTO`, `DETECT`; boot 180, 3 × `DETECT`): mỗi lần chụp `record sent, kept`, ack về 0,0–1,0 s sau bản ghi, dấu
  `IMG/PND/` xoá ngay; host ghi `<stem>_record.json` đủ ba khoá.
- Tắt broker giữa một lần ghi nhật ký (`000003`) rồi chụp 5 lần (`000004`–`000008`, `PHOTO`, `DETECT`, `JOURNAL`, `PHOTO`, `DETECT`):
  ảnh, `.JSN`, `.WAV` ghi thẻ như thường, `sd ls IMG/PND` thấy đúng 6 dấu. Lời ghi chú của `000003` không gửi được, mục vẫn đủ trên thẻ.
- Bật broker: board nối lại sau 13 s, quét thấy 6 mục và gửi bù: `000003` (ảnh 258 KB, lời ghi chú 960 KB) xong trong 5,4 s, cả 6 mục
  trong 21 s, 2,76 MB, kể cả ~8 s chụp `000009` chen giữa. Lệnh `DETECT` ra giữa lúc gửi bù (`000009`) được chụp ngay, khung về host như lúc
  không có việc gửi bù.
- `srhost.live` chỉ đăng ký lại 13 s sau board (paho chờ lùi dần), nên bản ghi `000003`–`000006` và các khúc đầu của ảnh `000007`
  không tới ai; `000008` và `000009` có ack. Lượt gửi lại sau `outbox.retry_s` (120 s) bù `000003`–`000005` có ack trong 0,2–0,4 s; `000006`
  có ack ở lượt ấy, `000007` gửi lại ngay khi phiên mới nối sau khởi động lại (boot 180) và có ack. Hết bài thử không còn dấu nào.
- Giờ chụp host suy ra khớp lúc gõ lệnh trong khoảng 0,4 s ở mọi mục, kể cả mục gửi bù 2–3 phút sau (`000008`: lệnh 20:01:12,2,
  suy ra 20:01:11,8). Mục gửi bù có khung vẽ trên ảnh đầy đủ (`_full_boxes.jpg`) từ `detections` của bản ghi.
- `detectMs` 1 994–2 002 ở boot 178, khi trạng thái mới nằm ở RAM nội (~350 B): vùng mượn 25 536 B, dưới ngưỡng ~25 KB của §4.5. Trạng
  thái của `svc_outbox` và khối điều khiển của `q_ack` sang PSRAM, RAM nội chỉ hơn 32 B: boot 180 vùng mượn 26 560 B, `detectMs`
  1 961–1 968, trong dải theo boot ở §4.5. Chặng `detect` của `svc_vision` 3,48–3,52 s như ở §4.9; con số ấy gồm giải JPEG và gửi khung.
- PSRAM lúc đứng yên 224,4–224,8 KB, thấp nhất 61,9 KB, so với 239,6 KB và 75,4 KB ở §4.9: hai bản ghi 1 592 B và chữ `.JSN` 6 KB
  (đã hạ về 5 KB, bằng phòng in của `net_mqtt`, sau bài thử). `jsonArenaPeak` 9 256 B của 40 960 B. RAM nội thấp nhất 21 327 B.
- Ghi thẻ ảnh đầy đủ 0,50–0,97 s; lần đầu của boot 178 3,7 s, lúc thư mục `B178` còn chưa có, như lượt đầu của boot 158 ở §4.9 🔬.

### 4.11 Một khung cho cả ảnh và `detect` (E15-T37, 12/11)

Boot 183, phòng sáng ban ngày (độ lợi 21–22, phơi sáng 8 400), 5 lượt `make detect`, 2 lượt `PHOTO` và 1 lượt `JOURNAL` qua `cam shot`,
rồi 1 lượt `make detect` kiểm ack. Log ở `interim/camera/20261112/single/` của data root, ảnh ở `raw/images/sr-30eda01e4630/`, không vào git.
- Đủ cả 9 lượt, không `allocate memory failed`, không mất khung. Ảnh 5 MP ở mức 20, 154–158 KB. `detectMs` 1 963–1 964, vùng mượn
  26 560 B. Khung nằm đúng người và ghế trên `_full_boxes.jpg`: cùng một khung nên không còn lệch giữa hai lần chụp.
- Chụp 3,26–3,76 s, trong đó chờ phơi sáng 6–7 khung, 2,33–2,78 s (mỗi khung 5 MP ~0,4 s). Chặng giải JPEG + `detect` + gửi khung
  3,95–4,05 s, tức giải JPEG 5 MP về 512 × 384 ~2,0 s. Gửi ảnh 0,14–0,77 s, ghi thẻ 0,48–0,66 s.
- Khung xong trên board ~7,7 s sau lúc nhận lệnh; `make detect` đủ khung và ảnh 8,3–9,2 s sau lệnh. Khung nhỏ của §4.8 về host
  3,2–4,4 s và ảnh đầy đủ sau đó, nên khung muộn hơn ~4 s, cả lệnh như cũ.
- PSRAM trống lúc đứng yên 225 464 B, **thấp nhất 38 412 B** (61,9 KB ở §4.10): bộ giải JPEG cho ảnh rộng 2 560 điểm lấy ~187 KB tạm
  lúc chạy, tính từ hai số này 🔬. RAM nội thấp nhất 22 007 B. `dropped` frames, clean, events đều 0.
- `make detect` thoát ngay khi có khung và ảnh, trước bản ghi, nên không ack: board gửi bù cả lần chụp sau `outbox.retry_s`
  (`000004`, `000005`). Nó giờ chờ bản ghi tới 5 s sau khi in thời gian; lượt kiểm `000009` có ack 1,0 s sau bản ghi.

### 4.12 Chờ phơi sáng ở 5 MP (E15-T38, 12/11)

Boot 185, 187, 189, phòng sáng ban ngày, phơi sáng 8 400 suốt. `cam shot PHOTO` và `make detect`; log ghi phơi sáng, độ lợi, mức JPEG đọc từ
bảng lượng tử (DQT) và cỡ của từng khung chờ. Log ở `interim/camera/20261112/settle*/` của data root.
- Mỗi khung 5 MP ~0,40 s. Sau khi thức, độ lợi luôn bắt đầu ở trần, 237–248, rồi 40–48, rồi 21–25, đứng ở 19–23 từ khung 3–4. Lượt 7
  khung là lượt độ lợi còn bò 25 → 22 hay 23 → 22 và bị đếm lại từ đầu.
- Khung ngay sau lúc đặt mức JPEG đã ở mức mới: 149–152 KB ở mức 20, so với 113–117 KB ở mức 50, cả 10/10 lượt của boot 185. Khung
  "bỏ vì còn mức cũ" của bản trước là một khung 5 MP ở mức mới, bị bỏ phí. Ô đầu của bảng DQT đúng bằng số mức (12, 20, 25, 32, 40, 50).
- Ba bản, cùng phòng:

| Bản | Khung | Chụp | `make detect` cả lệnh |
|---|---|---|---|
| Kiểm đứng yên xong mới đặt mức, bỏ một khung (§4.11, boot 183) | 8–9 | 3,26–3,76 s | 8,3–9,2 s |
| Đặt mức sớm một khung, vẫn bỏ khung kế (boot 185) | 7–8 | 2,81–3,26 s | 7,4–8,1 s |
| Khung kế là ảnh, độ lợi chênh trong 15% coi là đứng yên (boot 187, 189) | 6, lượt đầu sau boot 7 | 2,38–2,43 s, lượt đầu 2,83 s | 6,9–7,2 s |

- Độ sáng trung bình của ảnh 116–122 ở cả boot 185 và 187, cùng mức 20: bớt khung chờ không làm ảnh lệch sáng. Lượt đầu sau boot còn 7
  khung vì độ lợi đi 25 → 20, chênh 20%.
- Sensor nghỉ ở mức đặt cuối cùng: sau mỗi ảnh, bước chọn mức cho khung kế (của xem trực tiếp) đặt mức 12, nên khung đầu sau khi thức là
  q12 (105–110 KB trong phòng sáng). Phòng tối đi giữa hai lần chụp thì khung ấy tràn bộ đệm và lần chụp hỏng sau 4 s chờ. Sensor giờ
  nghỉ ở mức 50; boot 189 khung đầu q50. Ở mức 50, phòng tối nhất của §4.10 cho khung 266–272 KB, dưới 384 KB. Chưa thử tối thật sau
  bản sửa 🔬.
- Ghi thẻ một lượt 2,7 s (bình thường 0,47–0,64 s), chưa rõ vì sao 🔬.

### 4.13 Giờ GPS khi chưa có anten (E15-T39, 13/11)

Boot 194, bản đọc giờ từ `RMC` (KẾ HOẠCH §3.19), board trong phòng, chưa gắn anten, module vừa được cấp nguồn lại lúc nạp. Log ở
`interim/camera/20261113/clock/` của data root.
- 13 phút 28 s (uptime 46 → 854 s, 112 lần `up/sensors`): **không có giờ**, không có `utcMs`, không có vị trí; `antennaOpen` suốt.
- Số vệ tinh thấy được 0 → 20, hầu hết 9–20, theo cách đếm của bản này (hệ lớn nhất trong 10 s, chưa cộng GPS với BeiDou, E15-T41).
  Module thấy vệ tinh mà không ra giờ: có lẽ tín hiệu không anten quá yếu để giải bản tin của vệ tinh, chưa kiểm 🔬.
- RAM nội lúc đứng yên 54 355 B, thấp nhất 33 971 B; PSRAM 229 220 B, thấp nhất 213 440 B; chưa chạy `detect`, nên vùng mượn chưa
  đo lại.
- Chưa kiểm được `capture.utcMs`, ngày giờ file trên thẻ và độ lệch của đồng hồ: cả ba cần giờ thật, tức cần anten hay chỗ thấy trời.

Boot 195 (bản cộng các hệ, E15-T41), cùng chỗ, chưa anten, boot lúc 03:01 UTC; xem lúc uptime ~14 600 s. Log từ 07:05 UTC ở
`interim/camera/20261113/watch/` của data root.
- Sau ~4 giờ vẫn **không có giờ**: `satellites` 0, `inView` 19–22, `hdopE1` 255, `fixQuality` 0, `mode` `N`, `antennaOpen` suốt.
- Sáu lần chụp `B195_000001`…`000006`, đều không có `utcMs`; năm bản sau chỉ được xác nhận khi `host-live` mở lúc 07:02 UTC.
- RAM nội lúc đứng yên 53 975 B, thấp nhất 22 039 B; PSRAM 206 412 B, thấp nhất 61 372 B, sau các lượt `detect`.
- **`eventsDropped` 52**, các lượt đo trước đều 0. Phiên MQTT trên broker bắt đầu lúc 06:53:07 UTC, 3 giờ 52 phút sau boot: board đã
  rớt MQTT ít nhất một lần, và sự kiện lúc rớt bị đếm vào đây. 52 lần có phải hết do đó không thì chưa rõ, vì bộ đếm gộp cả hàng đợi
  `q_event_up` đầy và gửi lỗi (E15-T42). Từ 07:05 UTC con số đứng yên.

### 4.14 Hoạ âm của tiếng bíp ở đầu lời ghi chú (E10-T9, 16/11)

25 lời ghi chú gần nhất của board C (`B193_000012` … `B202_000021`, `raw/images/sr-30eda01e4630/` của data root), bản `aec` học độ
ghép lúc chạy (§6).
- 4 lời mở đầu bằng một đợt 4–5 kHz cao hơn chính dải ấy lúc 0,3 s 13–38 dB: `B195_000001`, `B202_000004`, `B202_000018`,
  `B202_000021`. Ở `B202_000021`, đỉnh 4 500 Hz trong ~60 ms đầu, cao hơn nền ~15 dB; 1 500 Hz chỉ còn một đỉnh yếu (~1 625 Hz,
  −6 dB) ngay sau; tiếng nói bắt đầu ở ~0,95 s.
- `contracts/tones.yaml` không có tiếng nào 4,5 kHz; 4 500 Hz = 3 × 1 500 Hz của hai tiếng bíp nhận lệnh, nên đây là hoạ âm bậc 3: loa
  méo tiếng bíp, `aec` chỉ có tham chiếu là sin sạch nên khử được tần số gốc mà không khử được hoạ âm 🔬 (chưa đo méo của loa).
- `svc_note` ghi cả hop điếc vào `.WAV`: hop điếc chỉ không tính là nói hay im (KẾ HOẠCH §3.19), nên đuôi tiếng bíp lúc lời ghi chú
  vừa mở nằm ở đầu file.

### 4.15 GPS có anten, sát cửa sổ (E2-T15, E15-T39, E15-T40, 03/12)

Anten gắn 03/12, `antennaOpen` **false** ở mọi bản từ đó. Log MQTT, nối tiếp và các bước ở `interim/camera/20261203/clock/` của data
root (vết vị trí chỉ ở đó, không vào git). Giờ host là giờ WSL, chậm hơn Windows 575–675 ms lúc đo cuối lượt.

- **Boot 267** (khởi động lại khi `make wifi-point`), anten trong phòng: uptime ~60 → 950 s `inView` 9–20, `satellites` 0,
  `hdopE1` 255, `mode` `N`, không vị trí; uptime 728 s đã có `utcMs` dù chưa có vị trí (lúc có giờ đầu tiên không ghi lại).
- **Boot 268**, khởi động lại bằng `restart` ở console, module GPS vẫn có điện (khởi động ấm): `sys_time: clock set from GPS` ở
  **6,9 s** sau boot. `REBOOT` qua `down/cmd` không làm gì: firmware chỉ xử lý đăng ký giọng, `CAPTURE` và `SET_CONFIG`.
- Vị trí đầu ở uptime **296 s**, khi anten đã ra sát cửa sổ (lúc dời anten không ghi lại). Từ đó 31 phút đứng yên, 227 bản có vị
  trí, không lần mất vị trí nào quá 25 s; dùng 6–9 vệ tinh, thấy 10–26, `hdopE1` 174 → 23, `mode` luôn `A`.
- Khoảng cách tới điểm trung vị: **50% 16,8 m, 95% 165,6 m, lớn nhất 198,6 m**. Bước giữa hai bản liền nhau: trung vị 2,1 m, lớn
  nhất **115,8 m**. Vị trí trôi dần về Đông Nam tới 217 m so với vị trí đầu trong 9 phút rồi quay lại: trời chỉ thấy một phía cửa.
- `utcMs` trừ giờ host nhận, 256 bản: trung vị −668 ms, 5% −1 633 ms, 95% +159 ms, khoảng −3 005 … +304 ms; trung vị 20 bản đầu
  −277 ms, 20 bản cuối −1 344 ms. Trừ độ chậm của WSL, board chậm hơn giờ Windows khoảng 1,1–1,3 s, trong khoảng 1–2 s KẾ HOẠCH
  §3.19 ước. Không tách được độ lệch tăng dần là do board hay do WSL trôi: độ chậm của WSL chỉ đo ở cuối.
- `CAPTURE` `DETECT` ở uptime 30 s: `capture.utcMs` 08:40:04.258 UTC, 2,2 s sau lúc host chạy lệnh; `capturedUtc` của host lấy từ
  đó. Lần chụp thứ hai, khi đã có vị trí, host ghi `B268_000002_place.json`.
- `detect` 1 980 ms và 1 983 ms; `link up` RAM nội 50 435 B trống, khối lớn nhất 27 648 B; `detect` mượn 32 768 B mỗi lượt, không
  có cảnh báo vùng mượn.
- `sys_time` của boot 268 ở mỗi `clock.window_s` 600 s: `clock moved` +0, **−1000**, +0 ms. Bước lùi 1 s ở cửa sổ thứ hai khớp với
  độ lệch đi từ −0,28 s xuống −1,34 s. Đọc UART mỗi 1 s cùng nhịp với `RMC` mỗi 1 s: khi suốt một cửa sổ lần đọc nào cũng rơi ngay
  trước câu mới thì ứng viên lớn nhất cũ đúng 1 s, và giờ lùi 1 s 🔬 (E15-T43).
- **Boot 269**, sau lần tắt nguồn để nạp `sd ls` mới: module mất nguồn rồi có lại từ lúc bật, qua ~1,5 phút chờ nạp và ghi. Bản
  `up/sensors` đầu, ở uptime 16 s, đã có `utcMs` và vị trí (9 vệ tinh, `hdopE1` 65): giờ trở lại trong 16 s sau boot, vị trí có
  trong ≤ ~2 phút sau khi có điện. Thời gian ra vị trí từ lúc bật nguội chính xác thì không tách được khỏi lúc nạp.
- `sd ls` mới (`c3a0eeb9`) trên boot 269: hai lần chụp của boot 268 ghi lúc 15:40:10 và 15:46:38 giờ VN, khớp lúc chụp; thư mục
  tạo trước khi có giờ GPS mang 1980-01-01.
- Chưa đo: đứng yên ngoài trời, đi bộ.

### 4.16 Giờ từ host và ảnh chụp lúc chưa có giờ (E15-T44, 03/12)

Boot 270, firmware có `SET_TIME` và điền giờ, anten rút ra, `host-live` chưa chạy. Log ở `interim/camera/20261203/clock2/` của data
root.
- `cam shot PHOTO` ở uptime 69,1 s, board chưa có giờ: `B270/000001` lên thẻ và gửi đi không `utcMs`, chưa ai ack.
- Bật `host-live`, nó gửi `SET_TIME` khi đọc `ONLINE`: `clock set from host` ở uptime 95,9 s; 0,5 s sau `B270/000001 dated`.
- Trên thẻ: `.JSN` mang `utcMs` 1796291635885 (09:53:55.885 UTC, lúc ra lệnh chụp); `sd ls` cho `.JPG` và `.JSN` cùng
  2026-12-03 16:53:54 giờ VN (FAT giữ giây chẵn).
- Gửi bù ở uptime 129 s, `late`, có `utcMs`: host ghi `capturedUtc` 09:53:55.885, `capturedFrom` `board`.
- Giờ host là giờ WSL, chậm hơn Windows ~0,6 s (§4.15): bản thử này board theo giờ ấy.

### 4.17 Ngăn xếp của `dieu_task` và vùng mượn của `detect` (E13-T9, 04/12)

Bật OTA trên board C, `down/ota` tới `dieu_task` (ngăn xếp 4 KB ở PSRAM) làm IDF assert lúc ghi NVS; đưa ngăn xếp về RAM nội 4 KB
thì `esp_ota_set_boot_partition(factory)` tràn khi kiểm chữ ký RSA-3072 của app cứu hộ, nên bản thử dùng 8 KB RAM nội. Log ở
scratch của phiên, cùng board, cùng mạng `esp`:

| `dieu_task` | Lúc `link up`: RAM nội trống, khối liền lớn nhất | Vùng mượn lúc chạy | Nhịp tim |
|---|---|---|---|
| 4 KB ở PSRAM, 2 boot | 49 503–50 611 B, 28 672–32 768 B | `pitch` đủ 14 272 B | — |
| 8 KB ở RAM nội, 1 boot | 41 199 B, 24 576 B | `pitch` 12 736 / 14 272 B lúc nối mạng; `detect` 20 416 / 32 768 B | RAM nội thấp nhất 18 kB (trước đó 22–24 KiB, §4.11, §4.15) |

- 8 KB RAM nội lấy đi ~8–9 KB RAM trống lúc nối mạng và 4–8 KB khối liền lớn nhất; vùng mượn của `detect` hụt 6 144 B so với
  26 560 B của §4.11, ba bậc 2 KB. Hụt một bậc ở §7 đã làm một lượt `detect` từ 1 921–1 947 ms lên 2 007–2 016 ms.
- Một lượt giải JPEG + `detect` + gửi khung trên bản 8 KB: 4 149 ms (3,95–4,05 s ở §4.11), một lượt, chưa tách phần của vùng mượn 🔬.
- Ngăn xếp dùng: `dieu_task` 1 648 B (bản 4 KB) và 2 752 B (bản 8 KB) ngoài lần OTA; `net_task` 2 064–2 192 B lúc nối mạng.
- Bản chốt (chủ repo 04/12, KẾ HOẠCH §5.2): `dieu_task` về 4 KB ở PSRAM, `net_task` ở lại sau khi nối mạng làm mọi lần ghi flash
  (`SET_CONFIG`, yêu cầu OTA, xác nhận firmware mới), và chuyển sang app cứu hộ bằng cách xoá `otadata`, không kiểm lại chữ ký
  (§7.6), nên không task nào thêm RAM nội.

Bản chốt, lên board C qua OTA (`FIRMWARE` qua app cứu hộ, host báo thành công), boot đầu:
- `link up`: RAM nội trống 49 455 B, khối liền lớn nhất 32 768 B, như bản 4 KB ở PSRAM; `pitch` mượn đủ, không cảnh báo vùng mượn.
- `net_task` xác nhận firmware mới ở 10,4 s; ngăn xếp dùng: `dieu_task` 1 536 / 4 096 B ở PSRAM, `net_task` 2 224 / 4 096 B.
- `SET_CONFIG afe/ns_engine 0`, đúng giá trị đang chạy: `dieu_task` nhận ở 31,2 s, `net_task` ghi NVS `ESP_OK` 1 ms sau, không assert.
- Vùng mượn của `detect` lúc chạy chưa đo trên bản này: cần một lần chụp 🔬.

### 4.18 OTA qua app cứu hộ (E13-T9, 04/12)

Board C trên mạng `esp`, file phục vụ từ PC (cổng 8070, `make ota`), app cứu hộ ở `factory` là bản nạp cáp trước khi nó báo `chip` và
`lastOtaResult`. Host xét thành công theo `lastOtaResult` của `status` sau khi sản phẩm quay lại.

| Lần gửi | Kết quả |
|---|---|
| `MODELS` đúng, 5 425 984 B | `OK`; board báo `img-3662f803`, khớp ảnh trên PC |
| `FIRMWARE` 2 560 000 B, ba lần | `OK`; firmware mới tự xác nhận 10,4 s sau khi khởi động; lần cuối do `net_task` của bản mới nhận yêu cầu |
| `MODELS` khai sha256 sai | ba lần tải, mỗi lần `close slot: ESP_ERR_INVALID_CRC`; lần đầu xong 33,7 s sau khi app cứu hộ khởi động (~180 KB/s), lần sau cách 30 s; board về `0.1.0`, `SHA256_MISMATCH`, nạp lại đúng `img-3662f803`, đủ năm mạng |

App cứu hộ của KẾ HOẠCH §7.6 bản 04/12 (lỗi mạng sau khi khe bị xoá thử mãi, giãn cách gấp đôi), nạp cáp bằng
`make recovery-flash BOARD=C`, rồi:

| Lần gửi | Kết quả |
|---|---|
| `FIRMWARE`, máy chủ file tắt 10 s sau khi app cứu hộ khởi động, bật lại sau ba lần hỏng | Tải đứt ở 753 664 / 2 560 000 B (`result 3`), rồi hai lần `ESP_ERR_HTTP_CONNECT`; cả ba "0 of 3 failures counted", chờ 30, 60, 120 s. Lần thứ tư tải xong, firmware mới xác nhận ở 10,4 s, host báo thành công, 4 phút 14 s sau lúc mất mạng, không ai gửi lại `down/ota` |
| `FIRMWARE`, máy chủ file tắt từ đầu | Ba lần `ESP_ERR_HTTP_CONNECT`, "1, 2, 3 of 3 failures counted" vì khe còn nguyên; app cứu hộ bỏ, khởi động lại firmware đang có, nó xác nhận; host báo `FETCH_FAILED` sau 2 phút 20 s |
| `FIRMWARE` phục vụ 25 KB/s, chủ repo rút điện ~1 phút sau khi tải, cắm lại ~5 phút sau | Bật lên vào thẳng app cứu hộ (`otadata` trống), yêu cầu còn trong NVS, tự tải lại từ đầu (16:18:19), tải xong vào firmware mới, xác nhận ở 10,35 s; host báo thành công |

Bản app cứu hộ của ba lần trên giữ "khe đã bị xoá" trong RAM, nên mất điện rồi mạng lại hỏng quá ba lần thì nó vẫn bỏ cuộc với
`ota_0` hỏng. Bản sau ghi dấu ấy vào NVS `ota/partial` (KẾ HOẠCH §6.2, §7.6), nạp cáp lần nữa, rồi:

| Lần gửi | Kết quả |
|---|---|
| `FIRMWARE` sai chữ ký (một byte của chữ ký RSA lật, CRC của khối tính lại) | Ba lần `Secure boot signature verification failed`, `ESP_ERR_OTA_VALIDATE_FAILED` (`result 6`), "1, 2 of 3", rồi "3 failures counted: given up"; `ota_0` mang ảnh hỏng nên app cứu hộ ở lại chờ, host hết 200 s vẫn thấy `recovery-0.1.0`. Gửi ảnh đúng thì nó nhận ngay, firmware mới xác nhận ở 10,36 s, `link up` 49 455 B, khối 32 768 B |

Chưa đo: mất điện rồi mạng hỏng quá ba lần với bản `ota/partial`; mất điện trong ~10 s chạy thử (cửa sổ quá hẹp để căn qua chat);
firmware cố ý không tự xác nhận 🔬.

**Rollout từ web lên board B** (E16-T19, 04/12, KẾ HOẠCH §10.10). Board B trên Wi-Fi nhà (2,4 GHz, RSSI −41 dBm), broker và
web trên PC cùng mạng. Bản `FIRMWARE 0.1.1` gửi bằng `make release BOARD=B` (2 232 320 B, ký RSA-3072), mời qua
`POST /releases/:id/offer`, link `<BOARD_API_URL>/releases/<id>/image/<deviceId>` do `api` phục vụ từ MinIO. Board chạy `0.1.0`
và app cứu hộ nạp bằng `make product` cùng ngày.

| Lần mời | Kết quả |
|---|---|
| 1, 20:35:33 | Mở cổng serial để ghi log làm board khởi động lại lúc 20:35:27; lời mời đi khi board chưa nối lại MQTT (phiên mới 20:35:35), `down/ota` mất. `up/status` sau đó mang `0.1.0`, kết quả `NONE`: `api` báo `INTERRUPTED` đúng bảng §10.10 |
| 2, 20:35:59 | 20:36:00 firmware nhận yêu cầu, khởi động `factory`; 20:36:19 app cứu hộ nối MQTT, web `UPDATING`; 20:36:24 tải và kiểm chữ ký xong, khởi động `ota_0`; 20:36:25 `App version: 0.1.1`; 20:36:32 MQTT; 20:36:33 `new firmware confirmed`; 20:36:34 web `DONE`. **35 s** từ lúc mời tới lúc web báo xong, board không nghe lệnh ~33 s |

Lần 1 cho thấy một lời mời gửi đúng lúc board đang nối lại thì rơi mất mà `api` vẫn tưởng board online; trạng thái `INTERRUPTED`
và nút mời lại là đường ra, không cần sửa gì thêm.

App cứu hộ mới (loại `VISION`, kết quả về `NONE` khi ghi yêu cầu, `ROLLED_BACK` ghi trước khi báo) nạp cáp bằng
`make recovery-flash`, rồi `FIRMWARE 0.1.2` bằng nút Cập nhật của trang board (`POST /rollouts/:deviceId/update`, bước kế
tiếp do `api` chọn): 21:47:24 bấm; 21:47:25 khởi động `factory`; 21:47:36 web `UPDATING`; 21:47:50 `App version: 0.1.2`;
21:47:57 MQTT; 21:47:58 `new firmware confirmed`, web `DONE`. **34 s**, như lần với app cứu hộ cũ: bộ ghi khe mới không làm
chậm đường `FIRMWARE`.

### 4.19 Trang của board làm hết PSRAM, và `sb_stream` 320 KB (E16-T24, 05/12)

Firmware có trang của board (`svc_web`, `net_wifi` có Wi-Fi riêng), board C trên mạng `esp`, nạp qua `make ota`, log qua cầu RFC 2217.

| Bước của `app_boot` | Boot 300, `sb_stream` 512 KB | Boot 302, `sb_stream` 320 KB |
|---|---|---|
| sau `wiring` | 7 550 156 B | 7 754 956 B |
| sau `detect` | 1 214 676 B | 1 419 476 B |
| sau `vision` | 188 664 B | 393 464 B |
| sau `sensors` | 184 812 B | 389 612 B |

- Boot 300, lúc đứng yên: `heapPsramFree` 9 636 B, thấp nhất 8 568 B (225 464 B ở §4.11). `cam shot PHOTO` ra
  `JPEG_DEC: JPEG allocate memory failed`, `svc_vision: detect: ESP_FAIL`, `picture not sent: ESP_ERR_NO_MEM`; mỗi lần gửi bù
  một mục trên thẻ là một tràng `outbox_enqueue: Memory exhausted` mỗi ~50 ms, rồi `No PING_RESP` và phiên MQTT rớt.
- Trang giữ PSRAM suốt đời board (`sizeof` đọc từ ELF bằng gdb): hai vùng JSON thêm cho `trang_task` và `httpd` 81 920 B;
  `svc_web` 75 980 B (trạng thái trang 16 368 B, bản chép việc thu 12 644 B, lời liên kết 1 036 B, `web_state_t` 20 796 B,
  chữ in 24 576 B, mạng quét 560 B); `net_mqtt` nhận việc thu 29 028 B (chữ 16 384 B, bản chép 12 644 B); `q_plan`
  12 644 B: ~200 KB, gần đúng phần PSRAM lúc đứng yên mất đi.
- Boot 302 (`sb_stream` 320 KB, bước `wiring` lấy lại 204 800 B): `cam shot PHOTO` ra `B302/000001` 145 352 B ở mức 20,
  chụp 2 382 ms, chặng `detect` 4 185 ms (3,95–4,05 s ở §4.11), gửi 1 178 ms, ghi thẻ 691 ms; ảnh và bản ghi đều gửi, không
  còn `outbox_enqueue`. Vùng mượn của `detect` 24 512 / 32 768 B (26 560 B ở §4.11), `pitch` 12 224 / 14 272 B.
- Nhịp tim sau đó, uptime 158 s: PSRAM trống 213 896 B, thấp nhất 184 176 B; RAM nội 47 691 B, thấp nhất 28 611 B;
  `jsonArenaPeak` 7 760 B. Trang mở (WebSocket): PSRAM 216 880–217 632 B, RAM nội 47 727–48 111 B.
- `web_state` lớn nhất theo schema (việc thu 48 ô, chữ 4 byte mỗi ký tự, tính 🔬): cây cJSON 57 312 B, quá vùng 40 960 B;
  chữ in 34 659 B, quá đệm 24 576 B. Việc thu thật nhỏ hơn nhiều, nhưng trang lớn nhất không in được (E16-T43).

### 4.20 Tên `.local` qua mDNS (E16-T45, 05/12)

`espressif/mdns` 1.15.1 trong `net_wifi_enable_setup`, task và bộ nhớ ở PSRAM (`sdkconfig.board_c`); board C trên mạng `esp`.

| | Boot 302, chưa có mDNS | Boot 308, có mDNS |
|---|---|---|
| RAM nội lúc `link up`, khối liền lớn nhất | 44 971 B, 28 672 B | 42 391 B, 25 600 B |
| Vùng mượn của `detect` / `pitch` | 24 512 / 12 224 B | 21 440 / 9 664 B |
| Chặng `detect` của một lần chụp | 4 185 ms | 4 135 ms |

- `.bss` của thư viện là 2 135 B ở RAM nội (`idf.py size-components`), gần hết phần hụt. Đưa nó sang PSRAM bằng linker fragment
  (`extram_bss`, như lwIP) thì firmware dừng sau bước `sensors`, không tự xác nhận, và app cứu hộ báo `the new firmware never
  confirmed itself`; bỏ fragment là chạy lại. Chưa tìm biến nào của mdns không được nằm ở PSRAM 🔬.
- Windows trên cùng mạng phân giải `esp-sr-4630.local` ra `192.168.154.81` và mở trang (HTTP 200). iPhone và Android chưa thử 🔬.
- Một lần chụp không thấy chậm đi; vùng mượn hụt 3 KB, ở §4.17 hụt một bậc 2 KB làm `detect` chậm ~80 ms, nên cần thêm lượt đo
  `detectMs` 🔬.

### 4.21 Cài đặt từ xa (E16-T47, 05/12)

Board C trên mạng `esp`, lệnh từ `api` thật (`POST /devices/:id/volume`, `/wifi/scan|join|forget`) bằng tài khoản quản trị.

| Lệnh | Board báo |
|---|---|
| Âm lượng 70 | `volumePercent` 70 ở nhịp tim sau đó |
| Quét | 16 mạng ở `up/wifi`, `scanning` về `false` trong 9 s |
| Quên `esp`, mạng đang nối | `last` = `FORGET esp REFUSED`, board ở lại `esp` |
| Nối lại `esp`, mạng đã nhớ, không mật khẩu | rời mạng rồi nối lại, giữ sau khi phiên MQTT mới mở: `JOIN esp OK` |
| Nối một mạng không có, mật khẩu 8 ký tự | `JOIN esp-sr-khong-co NO_NETWORK`, board về `esp` |

- `NO_SERVER` (mạng cho địa chỉ mà không tới broker) chưa thử được: cần một mạng như thế ở chỗ đặt board 🔬.
- Mật khẩu không có trong dòng kiểm toán (`device.wifi` chỉ ghi tên mạng); e2e kiểm cùng điều ấy.

### 4.22 Trang của board in trạng thái thẳng từ struct (E16-T43, 05/12)

Firmware 7cbbde75 (`web_state_write` thành khung WebSocket phân mảnh 2 KB, ba vùng JSON, `httpd` dùng vùng 4 KB cho mượn),
board C trên mạng `esp`, nạp qua `make ota`, số từ nhịp tim.

| | Bản 05/12 (§4.19) | Bản ngay trước (cài đặt từ xa, mDNS) | Bản này |
|---|---|---|---|
| PSRAM trống lúc đứng yên | 213 896 B, uptime 158 s | 202 768 B, uptime 2 721 s | 326 948 B, uptime 98 s |
| PSRAM thấp nhất | 184 176 B | 172 764 B | 297 708 B |
| RAM nội trống | 47 691 B | 45 271 B | 45 311 B |

- Hơn bản 05/12 113 052 B, hơn bản ngay trước 124 180 B; `jsonAllocFailures` 0. `jsonArenaPeak` 24 080 B là lúc `esp-mqtt` đọc
  việc thu thử 9 476 B dưới đây.
- Việc thu thử 48 ô, 8 người (gửi thẳng `down/sample_plan`, không retained, rồi gửi việc rỗng): trạng thái trang 9 291 B tới đủ qua
  5 khung, chậm nhất 125 ms từ khung đầu tới khung cuối. Trong lúc ấy 50 lần `STOP` trong 3 s ra 12 lời `NOT_RECORDING` (lời sau
  đè lời trước còn chờ, mỗi bước của `trang_task` gửi một), không thông điệp nào hỏng, socket còn mở.
- `up/wifi` vẫn tới sau boot, in bằng `wifi_state_write` vào đệm `GEN_WIFI_STATE_TEXT_MAX_BYTES` 4 113 B.
- Trạng thái thường của trang (16 mạng quét, không việc thu) là ~1,4 KB, vừa một khung.
- Một trang board mở ở máy khác nối lại sau 2 s và chiếm socket, nên hai trang cùng mở giành nhau ~3 s một lần (trang ở màn Lần
  đầu còn quét lại mỗi lần nối). Thấy lúc đo: socket của bài đo bị đóng ở 3,1 s, log board không có lỗi nào. Với `PAGE_TAKEN`
  (dcb22cf4, E16-T50), hai điện thoại: máy sau chiếm, máy trước hiện "Trang đang mở ở máy khác" và đứng yên 8 s; Dùng ở đây trên
  máy trước lấy lại, máy kia hiện thông báo.

### 4.23 Người dùng của board và thu khi mất mạng (E16-T53, 07/12)

Firmware 0.1.4 (96bccc78) nạp qua OTA của hệ web, board C trên mạng `esp`, chủ repo liên kết board với tài khoản trước khi đo.
Mọi bước bấm trên chính trang của board ở khổ 390 px.

- Cài đặt › Người dùng: thêm hai người (`ADDED` `spk_078`, `spk_079`), sửa người thứ hai (`EDITED`: tên, vùng, năm sinh), xoá
  người thứ nhất (`REMOVED`). Thêm lại đúng tên, giới, vùng của người đã xoá thì về lại `spk_078`; cùng tên mà khác vùng là người
  mới (`spk_080`). Hệ web và danh sách kiểm giọng board báo lại (`up/speakers`) cùng là `spk_079`, chưa có dấu giọng.
- Giao thu 39 câu, một kiểu, một lần: người còn lại có phần ngay. Một lần thu khi có mạng: "bật quạt", 2 976 ms, WAV 95 276 B
  trên thẻ, máy chủ trả `REJECTED` `WRONG_WORDS` vì nghe ra tiếng người nói gần board.
- Mất mạng: broker chặn mã client của board (EMQX `banned` rồi `kick`), trang hiện "Chưa nối máy chủ". Một lần thu: trang báo
  "Đã lưu mẫu trên thẻ nhớ; board gửi khi có mạng", 3 408 ms, WAV 109 100 B. Bỏ chặn lúc 02:45:59 UTC, mẫu tới máy chủ lúc
  02:46:04,97, tức khoảng 6 s gồm cả lần nối lại.
- Sau đó `IMG/PND/` trống: board xoá dấu chờ khi có ack. `IMG/B328/` còn đủ `000001` và `000002`, mỗi mục một `WAV` và một
  `JSN`: file trên thẻ là bản lưu, không bị xoá (KẾ HOẠCH §3.19). Thẻ đầy vẫn chưa làm.

### 4.24 Thẻ gần đầy và sức khoẻ thẻ (E15-T45, 07/12)

Firmware 0.1.5 nạp qua OTA của hệ web, board C, thẻ 32 GB đang dùng.

- Nhịp tim đầu tiên sau khởi động (uptime 8 s) đã mang khối `sd`: `mounted` true, `totalMib` 29 806, `freeMib` 29 498, `pending`
  0, `pruned` 0, `writeFailures` 0. `sd df` trên console cùng lúc ra đúng các số ấy, đọc chỗ trống mất 0 ms vì FAT giữ sẵn số
  cụm trống.
- Thẻ còn 99 % trống, dưới xa `outbox.card_free_min_pct` 10 %, nên không mục nào bị xoá. Nhánh xoá chưa chạy trên board: ép thẻ
  này gần đầy là xoá thật bản lưu của chủ repo, nên luật xoá (chỉ `IMG/B<lượt>/`, chỉ mục có `.JSN`, chỉ khi thẻ trả lời không
  có dấu chờ) mới được kiểm bằng đọc code 🔬.
- Thẻ Sức khoẻ trên web hiện "Còn 28,8 GB / 29,1 GB", "chờ gửi 0 · đã dọn 0", ghi thẻ hỏng 0, ở 390 px và 1440 px.

### 4.25 Chọn cách lọc vị trí trên vết đứng yên (E15-T40, 07/12)

Chủ repo 07/12: board đặt cố định, không mang đi bộ được, nên chọn trên vết đứng yên. Vết là bản `up/sensors` máy chủ lưu
(`SensorReading`, 10 s một bản, chỉ bản có vị trí) của board C, anten sát cửa sổ từ 03/12; xuất ở
`interim/camera/20261207/gps/` của data root (không vào git). Khoảng cách tính tới trung vị cả ngày của từng trục.

| Ngày | Bản | Thô: 50% / 95% / xa nhất | Thô: bước lớn nhất | Lọc: 50% / 95% / xa nhất | Lọc: bước lớn nhất |
|---|---|---|---|---|---|
| 05/12, 9 giờ | 4 622 | 8,8 / 26,4 / 150,3 m | 45,8 m | 8,4 / 24,1 / 30,5 m | 10,2 m |
| 07/12, 2,2 giờ | 978 | 6,2 / 12,3 / 17,4 m | 5,1 m | 6,0 / 12,1 / 12,8 m | 2,8 m |

- Cú nhảy dồn vào lúc HDOP xấu: ngày 05/12, bản có `hdopE1` 0–10 lệch trung vị 8,6 m, 95% 23 m; bản `hdopE1` trên 60 lệch
  trung vị 79 m. Hôm ấy dùng 4–23 vệ tinh, `hdopE1` trung vị 8; hôm nay 15–21 vệ tinh, `hdopE1` không quá 12.
- Thử: chỉ chặn chất lượng (xa nhất còn 71 m), trung vị 60, 120, 300, 600 s có và không chặn. Chặn `satellites` ≥ 6 và
  `hdopE1` ≤ 20, trung vị 300 s là chỗ xa nhất hết giảm nhiều (120 s: 32,2 m; 600 s: 27,9 m nhưng chậm gấp đôi khi board bị
  dời). Phần còn lại là độ trôi chậm vài mét theo hình học vệ tinh, cửa sổ ngắn không lọc được.
- Bản C (`drv_gps/place.h`) chạy lại cả vết trên máy tính: 5 553 lần báo, trùng thời điểm với mô hình Python cùng luật, lệch
  nhiều nhất 0,5 × 10⁻⁷ độ (làm tròn trung vị của số bản chẵn). Trên board mỗi giây một `RMC`, cửa sổ 300 s có ~300 bản thay
  vì 30, nên số trên board không tệ hơn bảng này.
- Trên board (0.1.7, từ 13:29 tới 13:52, 23 phút, 11–17 vệ tinh): 207 lần báo, lần nào cũng có vị trí; cách trung vị 50%
  3,8 m, 95% 7,3 m, xa nhất 7,5 m; bước lớn nhất giữa hai lần báo 2,5 m. Tốt hơn mô hình trên vết sáng nay (12,7 m, 2,8 m)
  vì cửa sổ 300 s trên board có ~300 bản thay vì 30.
- Kiểm lại lúc 14:25 và 14:40 trên 70 phút (13:29–14:39, 11–17 vệ tinh, `hdopE1` 8–28), so với trung vị của 6 749 lần
  báo từ khi gắn anten 03/12 (vết `board_c_fixes_018_1425.csv`, `board_c_fixes_018_1440.csv` cùng thư mục):

  | Đoạn | Bản | 50% / 95% / xa nhất | Bước lớn nhất |
  |---|---|---|---|
  | 0.1.7, 13:29–14:01 | 284 | 4,4 / 9,3 / 9,7 m | 3,0 m |
  | 0.1.8, 5 phút đầu sau khởi động lại (14:01:54–14:06) | 42 | 16,3 / 22,0 / 22,9 m | 3,4 m; 14,7 m qua lần khởi động lại |
  | 0.1.8, 14:06–14:25 | 149 | 3,8 / 9,2 / 9,2 m | 4,5 m |
  | 0.1.8, 14:25–14:39, không khởi động lại | 99 | 11,5 / 18,6 / 18,8 m | 4,9 m |

  Khởi động lại làm cửa sổ trung vị trống, nên vài phút đầu gần như vị trí thô; module GPS vẫn có điện và board không gửi
  lệnh nào cho nó. Từ 14:28 trung vị 300 s trôi dần về phía Đông tới 18,8 m: độ trôi chậm khi anten chỉ thấy trời qua một
  phía cửa, cửa sổ 300 s không lọc được. Vị trí của Windows (định vị qua Wi-Fi, Windows tự báo sai số ±102 m) cách trung vị
  nhiều ngày 8,8 m: khớp trong sai số ấy, chỉ loại được lỗi cỡ trăm mét.
- Cửa sổ dài hơn trên vết thô, cùng luật chặn (≥ 6 vệ tinh, `hdopE1` ≤ 20), xa nhất so với trung vị cả ngày:

  | Cửa sổ trung vị | 05/12, 9 giờ | 07/12, 2,2 giờ |
  |---|---|---|
  | 300 s | 30,5 m | 12,8 m |
  | 900 s | 27,2 m | 11,7 m |
  | 1 800 s | 26,0 m | 7,8 m |
  | 3 600 s | 15,0 m | 7,8 m |
  | 10 800 s | 8,8 m | 7,8 m |

  Cửa sổ dài chỉ dùng được khi biết board đứng yên: board bị dời thì vị trí mới chỉ hiện sau nửa cửa sổ.
- Trung vị của mọi bản từ lúc board đặt xuống (trung vị của trung vị từng phút, cùng luật chặn), chạy lại trên vết thô: 05/12
  xa nhất 8,9 m so với trung vị cả ngày, sau 2 giờ 5,8 m (cửa sổ 300 s: 30,5 m); 07/12 7,5 m (12,8 m). Đó là so với trung vị
  của chính GPS. Chiều 07/12 chấm xanh của điện thoại chủ repo nằm trong toà nhà phía tây con đường, ghim của board ở bên kia
  đường, nên lệch cố định của anten sau cửa sổ có thể vài chục mét, trung bình lâu không bỏ được 🔬.
- Chỉ bằng GPS, trên cùng vết thô (10 s một bản, cùng luật chặn): bản giữ cách trung vị từ lúc đặt xuống, 05/12 99% dưới
  35,6 m, xa nhất 69,1 m, vượt 50 m nhiều nhất 3 bản liền (~30 s), vượt 35 m 22 bản liền; 07/12 xa nhất 20,4 m. Tốc độ suy từ
  hai bản cách ~10 s: 05/12 99% dưới 0,74 m/s, cao nhất 3,48 m/s; 07/12 cao nhất 0,61 m/s. Tốc độ Doppler của chính module
  (ô 7 của `RMC`) firmware chưa đọc, nên chưa đo.

### 4.26 Đồng hồ chỉ theo GPS hai giờ (E15-T43, 07/12)

Board C chạy 0.1.5 (đã có sửa đếm byte của `RMC`, 03/12), anten sát cửa sổ. Từ 10:22 broker chặn board (ban EMQX tới
12:32:39) nên không có `SET_TIME`, đồng hồ chỉ theo GPS; log console qua cầu RFC 2217, không khởi động lại board. Bản log ở
`interim/camera/20261207/clock/` của data root (không vào git). Mỗi dòng là một cửa sổ `clock.window_s` (600 s):

| Lúc | Đồng hồ dời | Ghi chú |
|---|---|---|
| 10:31 | −579 ms | bỏ giờ server, theo GPS |
| 10:41 → 11:51 (8 cửa sổ) | 0, 0, 0, +4, −4, −1, +1, 0 ms | |
| 12:01, 12:11, 12:21 | +76, −9, −67 ms | 12:04–12:25 máy rời hotspot `esp`, board mất broker; GPS vẫn chạy 🔬 |
| 12:31 | 0 ms | |
| 12:41 | +463 ms | 12:32:46 board nối lại, nhận giờ server |

- Hai giờ không có bước lùi 1 s nào: lỗi của §4.15 không còn. Ba cửa sổ 12:01–12:21 lệch tới 76 ms, chưa rõ vì sao 🔬
  (cửa sổ ấy trùng lúc máy đổi mạng, không đổi chỗ board).
- Giờ server lệch GPS khoảng 0,46–0,58 s, không phải lỗi board: server lấy giờ của máy ảo WSL, mà WSL trôi so với Windows
  (Windows trừ WSL +88 ms lúc 10:22, −286 ms lúc 13:00, khung đo 181–196 ms), và Windows lệch `time.windows.com` 0,78 s
  (`w32tm /stripchart`). Trên máy chủ công ty có NTP thì phần này mất 🔬.

### 4.27 Firmware 0.1.7 qua app cứu hộ mới: tiến độ, vé riêng, dự án, tính năng (E13-T19, E16-T23, E16-T57, E16-T58, 07/12)

App cứu hộ mới (báo `up/status` sau mỗi lần thử và mỗi 10 %) nạp vào khe `factory` qua cáp lúc 13:10 (856 064 B, hash
khớp). 13:28:30 web mời 0.1.7 (`d8c19e3e`); `api` hỏi trạng thái 3 giây một lần:

| Lúc | Trạng thái `api` đọc |
|---|---|
| 13:28:40 | `WAITING` |
| 13:28:47 | `WAITING`, `offline`: board khởi động vào app cứu hộ |
| 13:28:50 | `UPDATING` 90 % (các mốc dưới 90 % rơi giữa hai lần hỏi) |
| 13:28:53 | `UPDATING`, lần thử xong, hết phần trăm |
| 13:29:00 | `INTERRUPTED` 3 s: trạng thái đọc phiên bản trước khi module thiết bị ghi; sửa ở `ab8db9a9` |
| 13:29:03 | `DONE`, 33 s sau lời mời |

- 0.1.7 báo `project` `journal` (`api` tạo dự án tên tạm `journal`) và đủ bảy khoá `features` (`voice`, `camera`,
  `sensors`, `speaker`, `board_page`, `samples`, `ota`).
- Vé: 13:29:00 `api` gửi `down/ticket` lúc 0.1.7 báo `ONLINE`; 13:29:16 board nối lại bằng vé (`ticketUsedAt`), vé trước
  không còn (`prevTicketHash` trống). Log board chỉ in hạn vé và mã lỗi. Dòng của board C trong `users.csv` hết dùng.
- Chưa thử: lần tải hỏng thật (lý do mỗi lần thử), tắt hotspot giữa lúc tải (`offline` khi đang `UPDATING`) 🔬.

### 4.28 Firmware 0.1.8: phần cứng tự báo, tiến độ OTA từng 20 % (E16-T59, E13-T19, 07/12)

14:01:18 web mời 0.1.8 (`4482c032`); `api` hỏi 3 giây một lần: `WAITING` 14:01:25, `UPDATING` 20 % 14:01:31, 40 % 14:01:35,
60 % 14:01:38, 80 % 14:01:41, lần thử xong 14:01:44, `DONE` 14:01:54, 36 s sau lời mời, không còn `INTERRUPTED` thoáng qua
(`ab8db9a9`). Rồi board gửi `up/hardware`: esp32s3, board C, flash 16 MB, PSRAM 8 MB, tám linh kiện đều lên (INMP441 ×1,
MAX98357A, OV5640, thẻ SD, GPS NMEA 9600, hồng ngoại, MPU6500, ADS1115) và đủ 28 chân của `app_config.h`. Chưa thử: rút thẻ
SD rồi khởi động lại để dòng thẻ SD thành "Không lên" 🔬.

### 4.29 Firmware 0.1.9: giữ vị trí khi đứng yên, theo khi đi, luật ba bản liền (E15-T46, 07/12)

15:22:34 web mời 0.1.9 (`b403a602`): `WAITING` 15:22:37, `UPDATING` 20 % 15:22:47 rồi 40, 50, 80, 90 %, `DONE` 15:23:12, 38 s sau
lời mời. Luật của bản này: đang đi khi ba bản giữ liền có tốc độ module từ 0,8 m/s. 5,5 phút đầu, 15:23:16–15:28:53, board nằm
yên sát cửa sổ, 44 bản `up/sensors`:

- Đứng yên 15:24:05–15:27:06: `stillS` tăng liền 0 → 180 s, ghim đổi mỗi phút một lần như thiết kế.
- Đang đi nhầm hai lần: 15:23:16–15:23:56 ngay sau khởi động, và 15:27:09–15:28:53. Trong lúc ấy vị trí chạy theo bản thô, ra
  ~14 m về phía bắc rồi quay lại.
- `speedCmS` lúc nằm yên: 27 bản 0, 11 bản 20–79 cm/s, 6 bản từ 88 tới 301 cm/s (88, 91, 92, 97, 120, 301), trong đó 2 bản từ
  100. Đợt trôi 15:27–15:28 cho tốc độ 0,9–1 m/s nhiều bản liền: tốc độ của module ở đây đi theo vị trí nó tính ra.
- Kết luận: ba bản liền từ 0,8 m/s quá nhạy sát cửa sổ. Đổi sang trung vị 10 bản, ngưỡng 1 m/s (KẾ HOẠCH §3.19).

### 4.30 Firmware 0.1.10: trung vị 10 tốc độ từ 1 m/s (E15-T46, 07/12)

15:44:14 web mời 0.1.10 (`419a03d6`), `DONE` 15:44:53, 39 s sau. Board khởi động vào đứng yên; gai 1,2 m/s lúc khởi động
không còn đẩy nó sang đang đi. 11,5 phút nằm yên sát cửa sổ, 15:44:50–15:56:29, 81 bản `up/sensors`:

- `speedCmS`: trung vị 0, 95% dưới 80, cao nhất 162 cm/s; 5 bản từ 80.
- Đang đi nhầm một lần, 15:47:38–15:48:12: tốc độ trên 1 m/s phần lớn 10 giây, mà bản thô chỉ cách chỗ đang giữ 6,4 → 14,3 m.
  Trung vị đã giữ 158 s bị bỏ, giữ lại từ đầu lúc 15:48:12.
- Từ 15:48:12 đứng yên liền; lúc 15:56:29 ghim cách trung vị nhiều ngày 2,3 m. Thẻ Cảm biến hiện "Di chuyển: Đứng yên 7 phút".
- Kết luận: tốc độ một mình không đủ, kể cả trung vị. Chỉ tin tốc độ khi bản giữ đã cách chỗ giữ quá `gps.moved_m` 50 m
  (KẾ HOẠCH §3.19): cả hai đợt nhầm của 0.1.9 và 0.1.10 chỉ trôi tới ~14 m.

### 4.31 Firmware 0.1.11 và 0.1.12: tốc độ chỉ tính khi đã xa quá 50 m (E15-T46, 07–08/12)

Luật của §4.30 vào 0.1.11; 0.1.12 giữ nguyên phần GPS, chỉ đổi ô người nói và trang board. Cả hai lượt board C nằm yên
sát cửa sổ, chưa lượt nào đi thật.

| Lượt | Thời gian | Bản `up/sensors` | Đang đi nhầm | `stillS` | Cách trung vị p50 / p95 / xa nhất |
|---|---|---|---|---|---|
| 0.1.11, tối 07/12 | 1 giờ | — | 0 | liền | 3,1 / 9,8 / 12,8 m (xa nhất ngay sau khởi động) |
| 0.1.12, 08/12 08:46:01–11:01:24 | 2,26 giờ | 992, cách nhau trung vị 9,6 s, xa nhất 105 s | 0 | liền, 17 → 8 139 s, không lần nào đặt lại | 1,8 / 6,7 / 7,3 m |

- 0.1.12: mọi bản đều có vị trí; trung vị 10 vệ tinh, HDOP 1,2; 118 vị trí khác nhau, vì vị trí báo lên là trung vị của
  các phút nên đổi chậm.
- Tốc độ của máy thu vẫn nhiễu khi đứng yên: trung vị 0, 95% dưới 106 cm/s, cao nhất 312 cm/s, 53 bản từ 1 m/s. Không bản
  nào trong số ấy làm board sang đang đi, vì không lần nào vị trí xa quá `gps.moved_m`.
- So với trung vị của các ngày trước 08/12 (cùng chỗ cửa sổ), 992 bản của 0.1.12 cách p50 8,1 m, p95 9,7 m, xa nhất
  13,1 m; 47 bản (4,7%) quá 10 m. Tiêu chí "xa nhất ≤ 10 m" của E15-T46 chưa đạt: trung vị từng ngày tự trôi 2–6 m vì anten
  nằm sau cửa sổ, chỉ thấy một phần trời.
- Còn: đi thật ngoài trời để đo lúc bắt đầu đi và lúc đứng lại (chủ repo); anten ra chỗ thấy trời rồi đo lại tiêu chí 10 m 🔬.

### 4.32 Ngưỡng của kiểm ảnh vừa chụp, đo trên ảnh thật như board thấy (E15-T47, 09/12)

**Cách board thu ảnh cho `detect`.** Ba ảnh board C chấm trên 0.1.13 (B341_000001 đến 000003) cùng ảnh đầy đủ 2560 × 1920 của
chúng cho biết bước thu 1:5 của `esp_new_jpeg` là lấy điểm gần nhất, không làm mịn: giải đủ khung trên máy tính rồi lấy cứ 5
điểm một (`python -m srpipe.tasks.detect.postproc.quality measure <thư mục>`) cho ra số của board, còn thu bằng trung bình khối
cho độ nét chỉ bằng nửa.

| Ảnh | Board: độ sáng / cháy ‰ / độ nét | Lấy điểm gần nhất | Trung bình khối 5 × 5 |
|---|---|---|---|
| 000001, người ngồi gần | 127 / 14 / 204 | 127 / 14 / 201 | 127 / 13 / 115 |
| 000002, người ngồi gần | 128 / 14 / 202 | 129 / 14 / 201 | 129 / 13 / 112 |
| 000003, ngón tay che ống kính | 142 / 0 / 37 | 142 / 0 / 39 | 142 / 0 / 20 |

**58 ảnh cũ** (mọi lần chụp của board C trên hệ web đến 09/12, chép từ bucket `captures`), đo như board thấy:

| Số đo | Thấp nhất | p10 | p50 | Cao nhất |
|---|---|---|---|---|
| Độ sáng trung bình | 31 | 36 | 125 | 132 |
| Phần nghìn điểm cháy (Y ≥ 250) | 0 | 1 | 13 | 50 |
| Độ nét, ảnh đủ sáng | 128 | 149 | — | — |
| Độ nét, cả 58 | 128 | 150 | 234 | 3 679 |

- Độ sáng chia hai cụm: 7 ảnh phòng tối 31–36, nhìn gần như đen; ảnh tối nhất còn xem rõ người là 73, mọi ảnh khác từ 84. Ảnh
  tối có độ nét cao nhất cả bộ, vì nhiễu sọc ở độ lợi cao trông như chi tiết, nên `DARK` xét trước và chặn `BLURRY`.
- Không ảnh cũ nào mờ hay chói thật. Làm mờ Gauss sáu ảnh tốt trên khung 5 MP rồi đo như board: σ 2 điểm 45–106, σ 3 23–55,
  σ 4 13–30, σ 6 5–11; làm rung ngang 10 điểm 51–121, 20 điểm 22–74, 40 điểm 10–50.
- Khung lớn nhất của mỗi ảnh: hai người ở xa phủ 9 và 12 phần nghìn; vật nhỏ chạm mép (xe 36, ghế 45 và 60); còn lại từ 110
  phần nghìn, nhiều người và bàn chạm mép mà phủ 110–367, tức vật lớn nằm một phần ngoài ảnh, chuyện thường của board đặt
  trên bàn.

Ngưỡng ở `vision.yaml` mục `quality`: `dark_mean_max` 50, `bright_level` 250, `bright_share_max_permille` 300, `sharp_min` 60
(ảnh tốt thấp nhất 128, gấp đôi; bắt mờ từ σ 3, rung mạnh và ảnh ngón tay che), `small_area_min_permille` 15, `edge_px` 2,
`cut_area_max_permille` 100. Trên 58 ảnh cũ, 20 ảnh chưa đạt: `NOTHING` 11 (model COCO không thấy gì trên tường, trần, túi
nhựa), `DARK` 7, `CUT` 3, `SMALL` 2, không `BLURRY`, không `BRIGHT`. Ba luật theo `detect` bật cho mọi model theo chủ repo; tỉ
lệ `NOTHING` sẽ đổi khi model học đúng vật cần chụp. Thời gian chấm trên chip nằm ở `checkMs` của mỗi bản ghi từ 0.1.14.

### 4.33 Nhật ký thô định vị trên firmware 0.1.16 (E15-T48, 09/12)

Board C cập nhật qua web lên 0.1.16; `make nav-log MIN=1` ghi một phút lúc board nằm yên trên bàn trong nhà, file `NAV`
150 848 B về server 65 s sau lệnh, `make nav-pull` kéo về và đọc từng bản ghi:

| Đo | Số |
|---|---|
| Mẫu IMU | 6 009 mẫu trong 60,05 s: 100,07 Hz; 1 202 lô, 0 lô mang dấu khe |
| Lô mỗi lần rút | 5 mẫu ở 1 193 lô, 4 hay 6 ở 9 lô; khoảng giữa hai lần rút trung vị 50,0 ms (48,8–51,2) |
| Chu kỳ mẫu chip đo được | 10 001–10 002 µs |
| Câu NMEA | 840 câu, 14 mỗi giây (GGA, GLL, 2 GSA, 6 GSV, RMC, VTG, ZDA, TXT); RMC cách nhau 950–1 050 ms |
| GPS lúc đo | cờ `A`, 11 vệ tinh dùng, HDOP 1,2 |
| Gia tốc khi nằm yên | trung bình (0,036; −0,975; 0,251) g, độ lớn 1,0073 g, độ lệch chuẩn độ lớn 1,13 mg |
| Con quay khi nằm yên | sai lệch (2,77; 3,20; −0,77) °/s, nhiễu mỗi mẫu 0,042–0,045 °/s |
| Nhiệt độ IMU | 60 bản ghi, 31,8 °C |
| Cỡ file | ~2,5 KB mỗi giây, ~9 MB mỗi giờ |

- Sai lệch con quay khi để nguyên đủ quay 190° mỗi phút; nhiễu thì nhỏ (0,04 °/s), nên phần lớn sai số hướng là sai lệch,
  và sai lệch phải học lúc yên như KẾ HOẠCH §3.20.
- Module báo hướng đi cả khi tốc độ 0 (39,26° rồi 314,67° lúc nằm yên): hướng chỉ được tin từ `nav.fuse.course_min_cm_s`.
- Chưa đo: tràn FIFO và lô mất trong lúc `detect` chạy (cần một lượt nhật ký có chụp ảnh), cỡ FIFO thật.

### 4.34 Firmware 0.1.17 sập lặp vì tràn ngăn xếp `do_task` (E15-T52, 09/12)

Board C cập nhật qua web lên 0.1.17, bản đầu tiên chạy `dsp_nav` trong `do_task`. Giờ UTC:

| Lúc | Thấy |
|---|---|
| 08:59:41 | lời mời 0.1.17; ~30 s sau board báo 0.1.17, firmware đã tự xác nhận (Wi-Fi, MQTT, model xong) |
| 09:00–09:03 | khởi động lại mỗi ~23 s, nhịp tim nào cũng `resetReason` `PANIC`, `uptimeS` 8; không một `up/sensors` nào của 0.1.17 |
| 09:02:02 | lời mời về 0.1.16 không tới: board đang giữa hai lần sập |
| 09:03:29 | lời mời lại 1 s sau khi `up/status` mới tới; app cứu hộ 09:03:41, 0.1.16 chạy lại 09:03:58 (`SW`) |

- PSRAM trống: 192 416 B trên 0.1.17 lúc `uptimeS` 8, 255 056 B trên 0.1.16 lúc `uptimeS` 368.
- Nguyên nhân, đo bằng `-fstack-usage` của trình biên dịch Xtensa: chuỗi `svc_sensors_step` 176 B → `dsp_nav_feed_imu` 560 →
  `tick` 288 → `place_now` 1 920 → `apply` 64 → `nav_fuse_tick` 720 → `propagate` 704 là 4 432 B, hơn 4 096 B ngăn xếp `do_task`.
  `place_now` chép cả trạng thái EKF (1 840 B) lên ngăn xếp, `update` giữ 1 712 B ma trận nháp. Chuỗi chỉ qua EKF khi bộ lọc đã có
  vị trí, nên mỗi lần board sống tới bản GPS đầu tiên.
- Đó là điều `FREERTOS.md` 5.2 cấm (khung `dsp_*` dưới 1 KB), mà phép kiểm của dòng ấy chưa bật.
- Vùng làm việc `dsp_nav` đo `sizeof` là 51 648 B, không phải ~8 KB như KẾ HOẠCH ước; thêm vòng 101 vị trí 7 272 B của
  `svc_sensors`.
- Rollback của KẾ HOẠCH §7.6 không cứu: firmware xác nhận chính nó lúc ~8 s, trước khi đường sập chạy. App cứu hộ cứu được, khi
  lời mời tới trong ~15 s board online sau mỗi lần khởi động.

Sửa ở 0.1.18, parity máy tính vẫn khớp từng bit năm ca:
- `place_now` còn 96 B, `update` 112 B; chuỗi sâu nhất của `do_task` 2 768 B; `dsp_nav` dựng với `-Werror=stack-usage=1024`.
- `do_task` 6 KB ngăn xếp ở PSRAM.
- Hàng đợi sự kiện 128 bản, vòng lịch sử đúng 101 bản: vùng làm việc 36 064 B. Vòng vị trí của `svc_sensors` thay bằng vị trí lúc
  bấm giữ trong `s_nav`.

0.1.18 qua web lúc 09:20:30, board nằm yên trên bàn trong nhà, 14–15 vệ tinh, HDOP 1,0:

| Đo | Số |
|---|---|
| Khởi động | 0.1.18 báo sau ~30 s, `resetReason` `SW`; quá 180 s không sập, `up/sensors` mỗi 10 s |
| `place` đầu tiên (09:21:01) | `FUSED`, `STILL`, 0 bước, ± 5,3 m, `stillS` 3 |
| Đứng yên 2 phút | độ chắc thu dần 5,3 → 4,2 → 3,9 → 3,5 → 3,3 m (09:21–09:23) |
| `make photo` (09:23:12) | bản ghi mang `place` lúc bấm: `FUSED`, `STILL`, ± 3,1 m, ngửa 1,1°, nghiêng 1,7°, chưa có hướng chụp (chưa đi nên hướng chưa biết), độ cao 17,3 m ± 0,1 m; `Capture` của `api` có `latE7`, `lonE7`, `placeAccuracyDm` 31 |
| PSRAM trống lúc nghỉ | 212 544 B (0.1.16: 255 056 B) |
| PSRAM thấp nhất qua lần chụp ấy (`detect` 2 074 ms) | 33 496 B; 0.1.16 thấp nhất 93 384 B qua 16 phút trước đó |
| RAM nội thấp nhất | 17 939 B (0.1.16: 23 251 B) |

- Độ cao ± 0,1 m sau 2 phút là quá tự tin: bộ lọc độ cao chưa có sàn cho lỗi chậm như phần ngang (KẾ HOẠCH §3.20), nên đứng càng
  lâu phương sai càng về 0. Bản C khớp bản Python, lỗi nằm ở mô hình; việc của E15-T50.
- Chưa đo: chi phí `positioning:` mỗi nhịp (log serial, board C chưa cắm cổng), lần rút IMU, đi thật.

### 4.35 Vết đi, xác nhận sau 30 s và nhịp báo trên 0.1.19, 0.1.20 (E15-T52, E15-T53, 10/12)

Board C nằm yên trên bàn trong nhà. Tối 09/12 cả hệ thống web và broker dừng lúc ~19:13 (máy tắt), board offline tới khi bật lại
lúc 08:17 ngày 10/12 thì nó tự nối ngay. Giờ địa phương:

| Lúc | Thấy |
|---|---|
| 08:17:52 | lời mời 0.1.19; 08:18 board chạy 0.1.19, `resetReason` `SW`, quá 30 s không sập nên tự xác nhận |
| 08:18–08:31 | GPS không fix (thấy 21–22 vệ tinh, dùng 0); `place` là `STEPS`, độ chắc tối đa; không điểm vết nào, đúng luật |
| 08:31:54 | GPS fix, 8 vệ tinh; `place` `FUSED`, ± 3,7 m |
| 08:42:06 | file vết đầu `TRK/B367/000001`: 464 B, 10 điểm (đứng yên: một điểm lúc bắt đầu, rồi 60 s một điểm), `FUSED`, 9 `STILL`, 1 `STAND`, độ chắc 3,1–8,2 m, 0 bản ghi bị bỏ |
| 08:42:24 | lời mời 0.1.20 cắt ngang file thứ hai đang ghi |
| 08:42:52 | file ấy (`B367/000002`, 68 B, 1 điểm) tới sau khi board khởi động lại: dấu `OPN` đã thành dấu chờ gửi |
| 08:44 | 0.1.20 chạy 67 s, `SW`, đã xác nhận |

- Nhịp báo: 0.1.19 gửi `up/sensors` gần mỗi giây khi có người đứng cạnh (hồng ngoại bật tắt) và `STILL`, `STAND` đổi qua lại; 0.1.20
  với `report_min_s` 3 s gửi 3–4 s một lần trong cùng cảnh.
- Trang board: mục Hành trình hiện một chặng "Dừng 08:31–08:41 · 10 phút" kèm link Bản đồ, ở 1440 và 390 px, không lỗi console.
- Chưa thấy trên board: chặng đi, điểm đóng lần dừng và ảnh được chốt về nó (cần đi thật), `imu pause` (cần USB của board C).

### 4.36 Firmware 0.1.21 qua web: lời ghi chú dừng sau 2,5 s, không còn tiếng bíp (15/12)

Bản `FIRMWARE` 0.1.21 (release `d6fcbcf4`, commit `36b6656e`, 2 756 608 B, đã ký), chủ repo cho đẩy. Mời một mình board C từ
`api` lúc 12:35:46, đọc tình trạng mỗi 3 s:

| Lúc | Việc |
|---|---|
| 12:35:46 | `api` gửi `down/ota`, board ở 0.1.20 |
| 12:35:58 | board vào app cứu hộ `recovery-0.1.0`, đã tải 10 % |
| 12:36:16 | tải và ghi xong |
| 12:36:25 | 0.1.21 nối lại broker, `DONE`: 39 s từ lúc mời |
| 12:37:56 | vẫn online sau 90 s, không khởi động lại; ảnh model `img-0e3b5131` và `vis-238be802` giữ nguyên |

Chưa có lời ghi chú nào thu bằng bản này: chỗ dừng 2,5 s và tiếng bíp đầu bản thu chờ chủ repo nghe 🔬.

### 4.37 Ảnh tới máy chủ trễ bao lâu, và vì sao (E16-T67, 15/12)

Giờ đọc từ `CaptureArrival` và `Capture` của hệ web, mọi lần chụp board C gửi trực tiếp từ khi mạng `vad` cắt câu (§9):

| Lần chụp | Bấm máy | Bản ghi tới sau | Ảnh tới sau | Ảnh sau bản ghi |
|---|---|---|---|---|
| B495/000001, 14/12 | 14:50:59 | 12,6 s | 12,0 s | — |
| B495/000002, 14/12 | 14:53:15 | 12,6 s | 102,7 s | 90,1 s |
| B495/000003, 14/12 | 14:53:53 | 10,9 s | 10,8 s | — |
| B495/000004, 14/12 | 14:54:03 | 9,9 s | 56,4 s | 46,6 s |
| B496/000001, nhật ký, 15/12 | 12:01:41 | 9,7 s | 83,0 s | 73,3 s |

Trước đó, 31 lần chụp trực tiếp từ 04/12 đều có ảnh trong 4,5–9 s.

- Hai ảnh trễ của 14/12 là hai lần đường trực tiếp báo `outbox_enqueue: Memory exhausted` (§9): ảnh ~156 KB chia 10 khúc nằm
  trong hộp thư esp-mqtt ở PSRAM, lúc chụp chỉ còn từng ấy trống. Khúc không vào được thì cả ảnh bị bỏ ngay, rồi nằm trên thẻ chờ
  lượt gửi bù kế tiếp, tối đa `outbox.retry_s` 120 s. Ảnh 15/12 trễ cùng kiểu, không có log dây để xác nhận.
- Hệ web cũ đợi ảnh rồi mới ghi `Capture`, nên chữ của ghi chú và thông báo chụp lại trễ theo: thông báo của B495/000002 và
  000004 tới sau bản ghi 90 và 47 s, chữ của B496/000001 sau 73 s.
- Sửa ở máy chủ (đã chạy): `Capture` có ngay khi bản ghi tới, ảnh gắn vào sau. Sửa ở firmware 0.1.22: khúc trực tiếp gặp hết
  PSRAM thì đợi broker lấy bớt một khúc rồi thử lại; vẫn bỏ lại phần nào thì gửi bù sau `outbox.again_s` 3 s.
- 0.1.22 (release `9acc926f`) lên board C ngày 15/12, chủ repo cho đẩy: mời lúc 14:02:31, vào app cứu hộ 14:02:43, nối lại
  broker và `DONE` 14:03:01, tức 30 s; 90 s sau vẫn online, không khởi động lại, ảnh model giữ nguyên; PSRAM thấp nhất
  149 064 B, RAM nội thấp nhất 27 051 B lúc `uptimeS` 97, chưa chụp ảnh nào. Trễ mới của ảnh chưa đo 🔬.

### 4.38 Luật chụp lại đối chiếu bằng mắt trên 22 ảnh (E15-T47, 15/12)

Mọi ảnh board C chấm từ 09/12 tới 15/12, tải từ hệ web, chấm lại trên máy tính như board thấy (§4.32) rồi xem từng tấm cùng khung
của `detect` (COCO, `vis-238be802`). Máy tính ra đúng lý do của board ở 21/22 ảnh, độ nét lệch dưới 6 %; ảnh còn lại là ngón tay
che ống kính, chụp khi ngưỡng mờ còn 12.

12/22 ảnh bị báo chưa đạt:

| Số ảnh | Lý do board báo | Xem bằng mắt |
|---|---|---|
| 2 | `NOTHING` (ngón tay che), `BLURRY` + `CUT` (rung tay) | hỏng thật, chụp lại là đúng |
| 3 | `CUT` | ảnh sáng, nét; người hay bàn tay chỉ lọt một phần ở mép, chụp lại là hợp lý |
| 7 | `NOTHING` 3, `SMALL` 3, `SMALL` + `CUT` 1 | ảnh sáng, nét; `detect` không nhận ra vật chính: điện thoại cầm sát máy, lưng ghế to ngay trước ống kính, người ngồi ở mép hay sau ghế |

- Ba luật của ảnh (`DARK`, `BRIGHT`, `BLURRY`) không báo oan ảnh nào. Ba luật theo `detect` báo oan 7/12, vì model COCO trượt vật
  chứ ảnh không hỏng.
- Cùng một cảnh có thể lúc đạt lúc không: năm ảnh chụp từ 12:03 tới 15:06 ngày 09/12 của một góc phòng đạt ba, trượt hai, tuỳ
  `detect` khoanh được chiếc ghế nào; ba ảnh liền nhau 14:53–14:54 ngày 14/12 ra `NOTHING`, `SMALL`, `NOTHING`, khung
  người ở xa đúng bằng ngưỡng 0,25.

## 5. Loa và tiếng nói (E2-T14, 04/11)

`drv_audio` chạy TX cùng BCLK/WS với RX. `thu_task` đẩy một khối TX sau mỗi khối RX, nên trễ từ đó tới DMA là hằng số; bao nhiêu bước
chưa đo 🔬 (§6).
`speaker on`, 1 micro, 2 kênh; RAM nội lúc nghe 54,5 KiB, thấp nhất 23,9 KiB; vùng mượn của `detect` 26 560 / 32 768 B, `detect` vẫn
1 938–1 947 ms. Chủ repo nghe được bíp.

Micro nghe tiếng bíp sau từ đánh thức thành một câu. Log trước khi sửa, 4/4 lần:

```
23:37:16 WAKE 0.82
23:37:18 REJECT LOW_SCORE
23:37:20 COMMAND nhan_dien 0.97
```

`svc_front` tắt `vad` từ lúc tham chiếu có tiếng tới 420 ms sau hết tiếng. Sau khi sửa, 2/2 lần `WAKE` đi thẳng tới `COMMAND`. Mới hai lần 🔬.

Bằng giọng: `chup_anh` 0,88–0,90, `nhan_dien` 0,92–0,97, `COMMAND` tới `CAPTURE` ~2 s.

## 6. Khử vang (E10-T3, T4, 05/11)

`aec` MDF, 8 phân đoạn, 128 ms, một micro, toàn bộ ở PSRAM: RAM nội không đổi, lúc nghe 54,2 KiB, thấp nhất 31,9 KiB sau 14 phút, không rớt khung nào. Phòng
mô phỏng, bản Python:

| Phép thử | Kết quả |
|---|---|
| Chỉ tiếng loa, sau khi hội tụ | 40,5 dB; 14,8 dB trong 2 s đầu |
| Tắt học, đối chứng âm | 0,0 dB |
| Loa méo `tanh` | 12,3 dB, phần còn lại là việc của khe `ns` |
| Hai bên cùng nói | tiếng người mất 0,01 dB, không phân kỳ, 36,7 dB sau đó |

Bản C so với Python trên máy tính khớp từng bit, cả 5 ca của `aec` lẫn chuỗi `"MR"`, `"MMR"` qua `chain_aec`: phép nhân phức của numpy gộp nhân và cộng trên một số
CPU, nên bản Python nhân từng phần như `aec.c`, và bộ vàng sinh ra giống nhau dù tắt AVX2, FMA, SSE4. Hai đối chứng âm đều đỏ: chuỗi bỏ qua tham chiếu, và chuỗi giữ
tham chiếu qua chỗ hở ngắn. Chưa chạy trên chip 🔬.

So với SpeexDSP 1.2.1 (`mdf.c` dựng float, cùng khối 256, đuôi 2 048 mẫu, cùng đầu vào int16, 30 s, phòng 1 200 mẫu), ngưỡng khớp là ERLE sau hội tụ lệch
không quá 3 dB:

| Phép thử | `aec` | SpeexDSP |
|---|---|---|
| Chỉ tiếng loa, 2 s đầu / 2 s kế / cuối | 13,0 / 31,1 / 73,9 dB | 15,3 / 37,1 / 73,3 dB |
| Có nền phòng −60 dB, cuối | 41,0 dB | 41,1 dB |
| Hai bên cùng nói, ERLE lúc có người nói | 10,4 dB | 10,8 dB |
| Hai bên cùng nói, tiếng người giữ được | 0,00 dB | −0,15 dB |

Hội tụ chậm hơn chút ở 4 s đầu: SpeexDSP có thêm bộ lọc nhấn tần cao trước khi học. Ở đây lệch đó không đổi điểm dừng nên không thêm.

Trên board, loa phát nhiễu 10 s ở −12 dBFS, số do `aec` tự tính từ công suất micro và sai số:

| Lần | ERLE | Reset |
|---|---|---|
| Kênh tham chiếu trễ 7 bước | −0,1 dB, 0,0 dB | 0 |
| Kênh tham chiếu đi ngay lúc ghi | **26,1 / 26,3 / 25,9 dB** | 0 |
| Bản cuối, lượt nhiễu đầu sau khởi động | 25,1 dB | 0 |

Bản đầu giả định một khối ghi vào sẽ ra loa sau `dma_desc_num − 1` bước, nên làm trễ tham chiếu 7 bước. Tiếng ra sớm hơn thế, tham chiếu tới sau tiếng
vọng, và bộ lọc chỉ nhìn được về quá khứ.

Bản thu thật, `stream 11`, hai lượt nhiễu ở phòng yên, không hở khung (`interim/aec/echo1`). Trễ từ kênh tham chiếu tới micro **542 mẫu, 33,9 ms, 2,12 bước**,
đỉnh tương quan gấp 904 lần trung vị; mới một lần đo, chưa qua các lần khởi động 🔬.

Bản Python chạy trên bản thu ra 25,8 dB, khớp số board tự báo. Theo dải, giây 14–22, công suất dB tương đối:

| Dải | Micro | Sau `aec` | Nền phòng | Giảm |
|---|---|---|---|---|
| 60–250 Hz | −12,0 | −11,9 | −11,1 | loa không phát ở dải này |
| 250–500 Hz | −17,8 | −22,2 | −19,7 | chạm nền |
| 500 Hz–1 kHz | −5,6 | −27,9 | −29,4 | 22,3 dB, chạm nền |
| 1–2 kHz | −2,6 | −27,0 | −29,1 | 24,4 dB, chạm nền |
| 2–4 kHz | 8,5 | −18,7 | −38,4 | 27,3 dB, trên nền 20 dB |
| 4–8 kHz | 3,4 | −24,1 | −44,3 | 27,5 dB, trên nền 20 dB |

Nền phòng sau `hpf` −51,4 dBFS, micro lúc loa phát −21,1 dBFS, nên phòng này cho tối đa ~30 dB ở mức loa đã thử. SpeexDSP trên cùng bản thu với cùng đuôi
ra 26,2 dB, từng dải lệch không quá 0,1 dB. Phần còn lại trên 2 kHz là đuôi phòng dài hơn tầm với của bộ lọc, không phải méo loa, vì đuôi dài hơn thì nó giảm:

| Phân đoạn | `aec_delay` mẫu | Tầm với | ERLE | Lúc 4 s |
|---|---|---|---|---|
| 8 | 0 | 128 ms | 25,8 dB | 25,2 dB |
| 8 | 448 | 156 ms | 27,6 dB | 27,2 dB |
| 12 | 0 | 192 ms | 28,5 dB | 25,2 dB |
| 16 | 0 | 256 ms | 29,0 dB | 22,1 dB |
| SpeexDSP 4 096 mẫu | 0 | 256 ms | 29,7 dB | |

Đã qua cửa 20 dB nên giữ 8 phân đoạn và `aec_delay` 0: `aec_delay` lớn hơn trễ thật là về 0 dB như bản đầu, nên chỉ đặt sau khi đo lại qua nhiều lần khởi động.

Bộ lọc cần vài giây để học nên không giúp tiếng bíp 0,1 s; phần đó là `vad` tắt trong lúc loa phát (§5).

Chi phí, `bench_afe` chạy trên board C vì board B không cắm, trạng thái ở PSRAM như sản phẩm (`budget.md`):

| Dòng | Trung bình | Đỉnh | % khung 16 ms |
|---|---|---|---|
| `aec` một micro | 2 126 µs | 2 131 µs | 13,3 |
| `aec` hai micro | 4 368 µs | 4 378 µs | 27,3 |
| Chuỗi một micro, loa đang phát | 4 371 µs | 4 554 µs | 27,3 |
| Chuỗi một micro, loa im | 2 354 µs | 2 463 µs | 14,7 |

Các dòng còn lại trùng số của board B tới 0,1 µs (chuỗi hai micro 2 621,3 so với 2 621,2 µs), nên hai board đổi chỗ được trong `budget.md`. Trên sản phẩm, sau
hai lượt nhiễu 10 s, `dropped` của `dma`, khung, `clean` và sự kiện đều 0.

Hai bên cùng nói (E10-T6): chủ repo đọc 45 giây ở chỗ hay ra lệnh, loa im (`interim/aec/talker2`), rồi cộng từ giây 6 vào bản thu chỉ có tiếng loa. Phòng và `hpf`
tuyến tính nên phép cộng cho đúng tín hiệu hai bên cùng nói, và cho biết phần nào của lối ra là tiếng loa còn sót: lối ra trừ `hpf` của tiếng người.

| Phép thử | Tiếng loa / người lúc vào | Lúc ra | ERLE trước khi nói | ERLE lúc đang nói | Reset |
|---|---|---|---|---|---|
| Như đã thu: người −39,0, loa −21,6 dBFS | −17,4 dB | +8,1 dB | 24,1 dB | 25,5 dB | 0 |
| Người to hơn 15 dB | −2,4 dB | +22,0 dB | 24,1 dB | 24,4 dB | 0 |
| Đối chứng âm, tắt học | −17,4 dB | −17,4 dB | 0,0 dB | 0,0 dB | 0 |

Tiếng người giữ được, chiếu lối ra lên lối ra của cùng tiếng người không có loa, lúc loa phát: **+0,07 dB qua `aec`, −0,07 dB qua `aec` và `ns`**, cửa là mất không quá
3 dB. Không khung nào mang `DSP_AFE_FLAG_AEC_DIVERGED`.

Trễ tham chiếu → micro không còn hằng số sau một lần `thu_task` đứng (bản rà 05/11, E10-T7). Hàng TX của driver sâu `dma_desc_num − 1` ô và thường đầy, nên khối vừa ghi
phát ngay sau đó. `thu_task` đứng qua một EOF, như lúc xoá sector khi ghi `set.json` (27–168 ms, `latency.md` §20), rồi đọc dồn m + 1 khối RX và ghi m + 1 khối TX một mạch:
hàng tụt m ô và không đầy lại, trễ tăng 16·m ms tới lần đứng sau, tối đa +6 khối. Cơ chế đọc từ `i2s_common.c` của IDF 6.0.2; độ dài thật của mỗi lần đứng chưa đo trên board 🔬.
Bản Python trên `interim/aec/echo1`, cho tiếng vọng trễ thêm m khối (mô phỏng trên bản thu thật, chạy lại 05/11):

| m khối | Tham chiếu → micro | ERLE sau hội tụ | Lệch giữa hai lượt phát, giây đầu / giây thứ ba / 2 s cuối |
|---|---|---|---|
| 0 | 34 ms | 25,9 dB | 26,0 / 25,9 / 25,9 dB |
| 1 | 50 ms | 25,0 dB | −0,6 / 1,0 / 24,9 dB |
| 2 | 66 ms | 23,4 dB | −0,8 / 0,9 / 23,4 dB |
| 3 | 82 ms | 21,3 dB | −0,8 / 0,9 / 21,2 dB |
| 4 | 98 ms | 18,1 dB | −0,7 / 0,8 / 18,0 dB |
| 5 | 114 ms | 16,3 dB | −0,7 / 0,8 / 15,8 dB |
| 6 | 130 ms | −0,1 dB | −1,1 / −0,2 / −0,1 dB |

m ≥ 4 dưới cửa 20 dB, m = 6 quá tầm 128 ms. Lệch giữa hai lượt phát thì bộ lọc học lại gần hết lượt, nên tiếng nói ngắn sau một lần ghi flash gần như không được khử.

Sau khi sửa `drv_audio`, boot 56: `stream 11` trước và sau một lần ghi `set.json` 27 ms cùng ra **546 mẫu** (`interim/aec/txdelay_a`, `txdelay_b`). Chỗ đo mới 34,1 ms thay 33,9 ms, có tiếng cưa nhà bên: nền
p10 −50 dBFS thay −54, micro lúc loa phát −23,9 thay −21,1 dBFS. ERLE board 19,2 và 19,5 dB, bản Python trên cùng bản thu 19–20 dB, tức chuỗi vẫn khớp, phòng là thứ thấp đi.

Chưa đo: tiếng nói thật qua loa thay nhiễu, chạy dài 30 phút (E10-T1), âm lượng tối đa (E10-T2), parity trên chip 🔬.

**Tiếng bíp của chính máy trong âm đã lọc (E10-T9, 11/11).**

Bản thu `stream 11` (micro và tham chiếu) ở boot 166 vừa khởi động, phòng yên: `tone command` × 6, `wake` × 2, `done`, `fail`, cách nhau
~3 s (`interim/aec/beeps1`, script và phép phân tích ở `interim/aec/beeps1_run/`). Chạy lại offline bằng bản soi gương Python của chuỗi
board C (`hpf`, `aec`, `ns_omlsa`, `vad`, `agc`). Mức là dBFS của dải ±80 Hz quanh tần số tiếng bíp trong 0,4 s từ lúc bíp; nền là toàn
dải lúc không bíp. `tone erle` ngay sau loạt bíp: **−0,5 dB**.

| Tầng | Tiếng bíp 1500 Hz | Nền |
|---|---|---|
| Micro | −44 đến −46 | −48,9 |
| `aec`, bộ lọc từ 0 như sau boot | −43 ở tiếng đầu, −55 đến −57 từ tiếng thứ tư | −51,4 |
| `aec` + `ns` | −44 ở tiếng đầu, −59 đến −60 về sau | −55,0 |
| Cả chuỗi, sau `agc` | −21 đến −35 | −29,6 |

- `aec` chỉ bớt 0–13 dB trên tiếng bíp 70–300 ms: bộ lọc bắt đầu từ 0 sau mỗi boot và cần vài giây tiếng loa để học (KẾ HOẠCH §3.5).
- Khử vọng dư thêm 1–4 dB: vọng dư ước bằng `leak × vọng đã ước`, và `ns` dìm mỗi vạch tối đa `ns_floor_db`, −12 dB.
- `agc` nâng nền và phần vọng dư cùng ~25 dB, nên tiếng bíp nổi trên nền như ở micro. So với thước §3.5, ERLE sau khử vọng dư trên tiếng
  bíp chỉ ~12 dB, dưới 20 dB.
- Thử trên bản soi gương: sàn −40 dB và vọng dư × 10 đưa tiếng bíp từ tiếng thứ ba về −68 đến −79; hai tiếng đầu vẫn −47 đến −52 vì
  bộ lọc chưa ước được vọng. Riêng sàn −40 dB hay riêng × 10 chỉ thêm 0–7 dB.
- Bộ lọc học trước bằng bản `echo1` của 04/11 (giả lập lưu trọng số rồi nạp lúc boot) làm tiếng bíp đầu to hơn micro (−39,9 so với −44,4):
  board đã đổi chỗ, đường vọng khác. Lưu trọng số qua boot không dùng được.

**Sau khử vọng dư theo độ ghép (E10-T9, 11/11, boot 167).** Độ ghép loa → micro học lúc chạy, vọng dư giữ thêm 0,4 s sau tham chiếu,
sàn vọng −40 dB trong `ns` (KẾ HOẠCH §3.5, §3.9). Bản soi gương khớp bản C ở mọi ca golden.
- Bản soi gương trên `beeps1` (sau `aec` + `ns`): tiếng bíp nhận lệnh, kể cả tiếng đầu sau boot, −82 đến −94 dBFS trong dải, nền dải
  1500 Hz −80,6; `wake` −88, −89; `done` −72,5, nền 1000 Hz −74,0. Lúc `fail` có người nói trong phòng (toàn dải −28 đến −41 dBFS ở micro),
  nên số ấy không phải vọng. Người gần cộng từ `talker2` giữ −0,07 dB.
- Board, `stream 10` (micro và lối ra của chính board, `interim/aec/beeps2_clean`): ba tiếng bíp nhận lệnh −60,1, −58,6, −56,8 dBFS trong
  dải sau `agc`, `wake` −61,2, nền dải 1500 Hz của lối ra −52,1: dưới nền 5–9 dB. `tone erle` sau 17 s tiếng nói: 15,7 dB.
- Tiếng nói qua loa: `play IMG/B164/000009.WAV` (lời ghi chú 17,7 s của chủ repo), `stream 11` (`interim/aec/beeps2_ref`), đo phần lối ra
  một FIR 10 hop của tham chiếu giải thích được ở từng vạch, nên tiếng phòng không tính vào:

| Tầng | Bản cũ: vọng so với cả lối ra | Bản mới |
|---|---|---|
| `aec` | −10,7 dB, ERLE 27,7 dB | như cũ |
| `aec` + `ns` | −11,0 dB | −27,5 dB |
| Cả chuỗi, như lối ra ghi thẻ | −12,0 dB | −29,4 dB |

  Gain của `ns` đổi theo thời gian làm độ kết hợp giảm, nên phép đo này có thể nhẹ tay với lối ra của `ns`; hai bản đo cùng cách.
- Người gần nói đè lên tiếng nói của loa (`talker2` cộng vào đoạn phát): người −38,7 dBFS dưới vọng −34,5 thì giữ −2,06 dB (bản cũ
  −0,12); người −23,7 dBFS thì −0,20 dB (bản cũ 0,00). Trong cửa 3 dB, nhưng khi bộ lọc đã học, độ ghép × tham chiếu ước dư vọng.
- `make journal` 2 lượt sau bản này: đủ ảnh, lời ghi chú, `.JSN`; `detectMs` 1 963–1 971, vùng mượn 30 656 B như trước: trạng thái thêm
  của `aec` nằm ở PSRAM. `sd cat` của `IMG/B164/000001.JSN` (649 B) và `000009.JSN` (729 B): đủ ba khoá; `journal` và `detections` trùng từng trường với
  `_journal.json` và `<stem>.json` của host; `sensors` là lần đọc mới nhất (`uptimeS` 51 so với bản `up/sensors` 47 host giữ).
- Lệnh console `sd` và `play` với argtable (boot 168, 169): `detectMs` 2 226–2 235 thay 1 958–1 972. Mỗi `arg_str` và `arg_end` xin
  RAM nội lúc đăng ký và giữ mãi: RAM nội lúc nối mạng 50 363 B thay 50 803, khối lớn nhất 32 768 B thay 34 816, nên vùng mượn của
  `detect` hụt một bậc 2 KB. Hai lệnh tự đọc `argv` (boot 171): 50 699 B, khối 34 816 B, vùng mượn 30 656 B, `detectMs` 1 958–1 972.
  Chỉ profile dev và bench có console; `sdkconfig.prod` tắt `APP_CONSOLE`.

## 7. GPS, hồng ngoại và hai thiết bị I2C (E2-T15, T16, T17, 05/11)

Đã chạy đầu cuối lên `up/sensors` và `make host-live` ở boot 50, rồi **tắt khỏi bản build của board C theo chủ repo** (`APP_SENSORS_ENABLE`, `sdkconfig.board_c`).
Code và test giữ nguyên.

| Khối | Đo được |
|---|---|
| 0x68 | `WHO_AM_I` 0x70: MPU-6500. Nằm yên −0,13 −0,99 +0,05 g, 32 °C; con quay lệch 2,9 3,1 −0,9 °/s chưa hiệu chỉnh |
| 0x48 | Cấu hình 0x8583, ngưỡng 0x8000, 0x7FFF lúc reset: họ ADS1x15. Kết quả có 0x0001, 0x000A, 4 bit thấp khác 0, nên là ADS1115 16 bit, không phải ADS1015 |
| Bốn đầu vào ADC | 0 tới 1 mV cả bốn: chưa nối gì, hoặc nối đất 🔬 |
| GPS | `no antenna`, như §1 |
| Hồng ngoại | Đổi `ON`, `off` theo tay, 2 lên 15 lần chạm trong ~70 s khi chủ repo được nhờ đưa tay 3 lần. Gia tốc đổi cùng lúc, tới −0,49 −0,62 +0,68 g, nên board bị chạm hoặc nhấc; chưa tách được là tay hay rung 🔬 |
| `do_task` | ngăn xếp dùng 1 568 / 4 096 B; không rớt khung |

Giá của chúng là `detect`. UART, I2C và ngắt GPIO ăn ~1 KB RAM nội nhưng khối liền lớn nhất mất 2 KB, vùng mượn của `detect` từ 26 560 xuống 24 512 / 32 768 B, và
một lượt từ 1 921–1 947 ms lên **2 007–2 016 ms**, 5 lần. Tắt đi thì vùng mượn về 26 560 B và một lượt về 1 944 ms. Bật lại thì phải lấy lại chừng ấy RAM nội trước.

## 8. Bản dựng mang GTCRN làm board C hết PSRAM (E9-T16, 26/11)

`make product BOARD=C` sau ADR-0049, khi `sdkconfig.defaults.esp32s3` chọn GTCRN cho mọi bản S3 và ảnh model mang hàng
`ns_gtcrn` (99 520 B trọng số) cùng trạng thái 152 620 B của mạng ở PSRAM. Log khởi động (dây và hotspot `esp` như hôm trước):

| Bước của `app_boot` | PSRAM trống |
|---|---|
| sau `models` | 4 453 152 B |
| sau `detect` | 1 092 440 B |
| sau `camera` | 697 956 B |
| sau `vision` | 66 456 B |
| sau `sensors` | 62 604 B |

- `E app_main: console: ESP_ERR_NO_MEM`: console không khởi, board không nhận lệnh nào qua UART, kể cả `restart`.
- Wi-Fi đặt bộ đệm ở PSRAM (`SPIRAM_TRY_ALLOCATE_WIFI_LWIP`): mỗi lần nối `auth → assoc → run` rồi 3 s sau rớt với
  `reason 15`, bắt tay WPA2 không xong; broker không thấy board.
- Chuỗi của board C là `MR` (một micro, tham chiếu loa): khe `ns` chạy sàn theo luật echo, nên mạng không bao giờ chạy ở đây.
- Sửa: `sdkconfig.board_c` chọn `AI_ENGINE_NS_BACKEND_NONE`, và `make` đọc mạng từ dòng cuối của các file defaults cộng lớp
  board, nên ảnh model của board C không có hàng `ns_*` (KẾ HOẠCH §3.9, §4.5.8).

## 9. Mạng `vad` cắt câu lệnh, `sb_stream` nhường PSRAM (E9-T14, 14/12)

`make product BOARD=C` với `sdkconfig.board_c` chọn `AI_ENGINE_VAD_BACKEND_SILERO` và tắt `NET_STREAM_ENABLE` (KẾ HOẠCH §3.10,
§6.6); ảnh model 10 mục, 5 782 016 B, có `vad_silero` 354 992 B; firmware 0.1.20 cộng nhánh `vad`. Log khởi động, so với boot
302 của §4.19 (có `sb_stream` 320 KB, chưa có mạng):

| Bước của `app_boot` | Boot 302, 05/12 | Boot 495, mạng `vad`, không `sb_stream` |
|---|---|---|
| sau `wiring` | 7 754 956 B | 8 031 212 B |
| sau `models` | — | 4 754 372 B |
| sau `detect` | 1 419 476 B | 1 383 828 B |
| sau `vision` | 393 464 B | 356 012 B |
| sau `sensors` | 389 612 B | 312 536 B |

- `vad_silero` dựng trong 20,6 ms: RAM nội 0 B, PSRAM 21 964 B; `svc_listen: windows cut by the vad net (afe/vad_engine 1, vad
  net built)`. `detect` vẫn dựng.
- Nhịp tim lúc `uptimeS` 99: PSRAM trống 165 612 B, thấp nhất 119 984 B; RAM nội 46 787 B, thấp nhất 26 151 B; `qCleanPeak` 4.
  Sáng cùng ngày, bản trước: 213 916 B và 121 712 B.
- Sau bốn lần `make photo` (`uptimeS` 549): PSRAM trống 155 024 B, **thấp nhất 8 324 B** (33 496 B ở §4.34); RAM nội thấp nhất
  17 903 B; `qCleanPeak` 146; `cleanDropped` 0.

| Lần chụp | Cờ cắt câu | Chặng `detect` (giải JPEG, mạng, chấm ảnh) | `detectMs` | Gửi ảnh đầy đủ |
|---|---|---|---|---|
| B495/000001 | mạng `vad` | 6 851 ms | 2 070 | 285 ms |
| B495/000002 | mạng `vad` | 7 398 ms | 2 320 | `outbox_enqueue: Memory exhausted`, `ESP_ERR_NO_MEM` |
| B495/000003 | GMM | 4 811 ms | 2 065 | 1 510 ms |
| B495/000004 | GMM | 4 742 ms | 2 065 | `outbox_enqueue: Memory exhausted`, `ESP_ERR_NO_MEM` |

- `SET_CONFIG afe/vad_engine 0` rồi `1` qua `make settings`: board in `windows cut by dsp_afe's GMM`, rồi `windows cut by the
  vad net`, không khởi động lại.
- Ảnh không gửi được vẫn ghi thẻ, `svc_outbox` gửi bù sau. Cờ GMM không lấy lại PSRAM: mạng vẫn dựng sẵn.
- Chặng `detect` thêm 2,0–2,6 s khi mạng chạy: phần giải JPEG ở mức ưu tiên 1 của `nhin_task` chờ `nhan_task` (~4,1 ms mỗi
  32 ms thêm ở nhân 0). Mạng `detect` không đổi.
- Chủ repo 14/12: để tạm như vậy; board C chủ yếu chạy âm thanh, sản phẩm về sau chạy trên S31 dư RAM. Kết quả của nhánh ở
  `afe/vad.md` §11.

## 10. Nhật ký theo loại việc trên firmware 0.1.23 (E16-T72, E16-T76, 17/12)

Board C, OTA qua web từ 0.1.22: mời 16:20, chạy bản mới 16:21:08, nhận bộ "Nhật ký" sau 4 s, đủ 40 câu giọng (10 câu đáp của bộ lệnh, 30 câu của các
việc) lúc 16:23:57. Lúc nghỉ: RAM nội trống ~46 KB, thấp nhất 25 951 B; PSRAM trống ~166 KB, thấp nhất 111 824 B; `cleanDropped` 0.

Chủ repo tự chạy thử bằng giọng, phòng đang đông người nói chuyện, boot 505. Giờ lấy từ `up/event` và bản ghi các lần chụp:

| Lượt | Gọi từ đánh thức tới khi nhận tên việc | "Chụp" được nhận lúc | Từ lúc chụp tới lúc lời ghi chú bắt đầu | `detectMs` | `checkMs` | Nghe ra gì trong lúc chờ |
|---|---|---|---|---|---|---|
| bón phân, 17:08 | 4,1 s (892/199) | 17:08:59,3 | **24,6 s** | 2 278 | 93 | "chụp" ba lần nữa |
| thu hoạch, 17:12 | 3,2 s (824/124) | 17:12:40,6 | **23,9 s** | 2 276 | 86 | "chụp" ba lần nữa |
| hái quả, 17:24 | 2,9 s (828/116) | 17:24:31,4 | **32,1 s** | 2 273 | **4 487** | "bón phân" (718/17) do người khác nói chuyện, rồi "chụp" |

- Cả ba ảnh đạt ngay lần đầu, ba lời ghi chú 6,9, 9,1 và 3,8 s, ba lượt đều đóng `DONE`. Việc "hái quả" do chủ repo tự thêm trên web lúc 17:22, gửi xuống
  17:23:49 và nghe được ở 17:24:01. Ghi chú lẫn cả tiếng người khác trong phòng.
- Lời đáp tới sau ~21 s (trừ ~3 s đọc "Ảnh đạt rồi. Mời bạn nói ghi chú."), nên người dùng tưởng máy không nghe và nói "chụp" lại. `detect` chỉ chiếm
  2,3 s trong đó. Phần còn lại là giải JPEG và chấm ảnh ở mức ưu tiên 1 của `nhin_task`, bị `nhan_task` giành nhân 0: trong một lượt, mọi câu `vad` tìm ra đều có
  cửa sổ, nên người xung quanh nói bao nhiêu thì nó giải mã bấy nhiêu. Chứng cứ là `checkMs`: cùng một phép tính mà 86–93 ms ở hai lượt đầu, 4 487 ms ở
  lượt sau.
- Một lần chụp rời lúc 17:18:31, ngoài lượt: ảnh có trên máy chủ sau 11,1 s.
- Sau các lượt này (`uptimeS` 4 314): PSRAM thấp nhất **12 324 B**, RAM nội thấp nhất 18 475 B, `qCleanPeak` 144, `cleanDropped` 0, `eventsDropped` 6, 36/36 câu giọng
  trên thẻ.

Firmware 0.1.24 bỏ việc nghe từ lúc nhận lời chụp tới lúc chấm xong và suốt lời ghi chú (KẾ HOẠCH §3.22, `FREERTOS.md` 8.50). Thời gian tới lời đáp của bản ấy
chưa đo trên board 🔬.

### 10.1 Firmware 0.1.25: tới lời đáp, và lượt chụp mãi không đóng (18/12)

Board C, loa đặt 0 bằng `nvs set speak volume 0` (chủ repo xin tắt tiếng khi thử), lượt mở và chụp bằng `START_ACTIVITY` và `CAPTURE` từ web, phòng làm việc
buổi sáng. Giờ lấy từ log của board:

| Lượt | Chụp, camera chờ sáng | Giải, nhận diện, chấm | Lời chụp tới lời đáp | Ghi thẻ, sau lời đáp | Kết quả |
|---|---|---|---|---|---|
| việc khác, 09:00 | 2 826 ms, 7 khung | 2 581 ms (`detectMs` 1 998, `checkMs` 48) | 5,4 s | 1 581 ms | đạt; ghi chú im 5 s, 0 B, lượt vẫn đóng `DONE` và nói đã ghi xong |
| bón phân, 09:03, ảnh đầu | 1 931 ms, 5 khung | 2 595 ms | 4,5 s | 2 054 ms | "Chưa thấy người, mời chụp lại." |
| bón phân, 09:28 | 2 826 ms, 7 khung | 2 592 ms | 5,4 s | 2 453 ms | "Chụp xa quá, mời lại gần rồi chụp lại."; 30 s sau máy mời lại, không gì khác |

- Lời đáp tới sau 4,5–5,4 s, hôm qua ~21 s: còn đúng phần của camera và `detect`, nên thôi nghe lúc chấm (0.1.24) đã làm được việc của nó. Camera chờ sáng
  ít nhất 5 khung 5 MP, ~0,38 s mỗi khung (`settle_frames_min` 4, `still_frames` 3).
- **Lượt bón phân 09:03 chụp 20 ảnh trong 5 phút từ hai lệnh chụp của web**, và không tự đóng: phải khởi động lại board. Mỗi ảnh sau lần hai do một lời
  "chụp" board tự nghe ra, 8 lời `viec_chup` trong log: điểm 803–904, `gap` 57–217, `syllable` 0, không lời nào bị loại. Sáu cửa sổ có tiếng chỉ 17 bước
  (0,27 s) sau bước vad đầu, vừa quá `utterance.min_s` 0,25 s: một tiếng ngắn trong phòng, khớp chữ "chụp" một tiếng dưới ngưỡng nới rộng (`gap` tới 300,
  không xét âm tiết). Ảnh thừa chấm hỏng thì máy mời chụp lại rồi nghe tiếp, và mỗi lần chụp đếm lại 90 s đóng lượt. Ngưỡng của board (`gap` 200) chỉ
  loại được ba trong tám lời: bỏ ngưỡng nới rộng thôi chưa đủ, nên lời chụp chỉ còn cách nói hai tiếng (KẾ HOẠCH §3.22).
- Không do thẻ nhớ: lượt mở, không chụp, cho thẻ đọc ba ảnh qua `sd cat` suốt 40 s, board không có cửa sổ nào. Loa 0% thì tham chiếu bằng 0, nên board
  không điếc lúc nó nói (`svc_front`); hôm qua loa bật chỉ thấy ba lời "chụp" thừa.
- Ảnh trong lượt lên máy chủ khi `nhin_task` rảnh, 3–7 s sau ảnh. Sau mỗi ảnh gửi lại, board nhận hai `ack`, cái thứ hai báo `ESP_ERR_NOT_FOUND`.

### 10.2 Firmware 0.1.26 và 0.1.27: lời của lượt theo ngưỡng của board, trần 3 phút, camera chờ sẵn (18/12)

Board C, loa 0, phòng làm việc có người nói chuyện, lượt bón phân mở từ web, `CAPTURE` từ web mỗi 20 s, không ai đứng trước camera:

| Bản | Ảnh | Chụp | Giải, nhận diện, chấm | Lời chụp tới lời đáp | Cửa sổ trong lượt | Kết thúc |
|---|---|---|---|---|---|---|
| 0.1.26 | 7 | 1 931–2 826 ms | 2 578–2 639 ms | 4,5–5,4 s | 7, đều bị loại: 4 `LOW_SCORE` (`gap` 308–340), 3 `PART` (`gap` 114–189) | ảnh thứ 7 có người nên đạt, ghi chú 3,9 s, `DONE` ở giây 138 |
| 0.1.27 | 9 | **263–416 ms** | 2 601–2 639 ms | **~3,0 s** | 15, đều bị loại | `TIMEOUT` ở giây 180,1, câu chưa ghi xong |

- Không còn lời "chụp" nào board tự nghe ra: 22 cửa sổ trong hai lượt, 0 lệnh.
- Camera chờ sẵn: cảm biến chờ sáng ở nền lúc máy đang nói, lời chụp tới thì chỉ lấy khung kế. Lúc người xung quanh nói nhiều, `nhan_task` giải mã liên
  tục và `nhin_task` ở ưu tiên 1 chậm theo: một lần chờ sáng 5 022 ms, một lần ghi thẻ 6 578 ms. Lời đáp không chậm theo, vì chặng ấy nằm sau nó.
- Sau lượt 0.1.27 (`heartbeat` ở giây 248): `qCleanPeak` 158 trên 192, `cleanDropped` 0, PSRAM thấp nhất 41 288 B, RAM nội thấp nhất 22 231 B,
  nhân 0 tải 64%.
- Ảnh ngoài lượt (`CAPTURE` PHOTO): từ lúc chụp xong tới lời đáp 5 969 và 5 949 ms trên 0.1.26, 5 685 và 5 765 ms trên 0.1.27, dù 0.1.27 đã giải JPEG
  ở ưu tiên 11. `detectMs` vẫn 1 994–1 999 ms và `checkMs` 44–45 ms như trong lượt: ~3 s dư nằm ở chỗ khác chuyện ưu tiên của phép giải.
- 0.1.28 ghi từng chặng của hai ảnh ngoài lượt: giải JPEG 473 và 468 ms, gửi khung 2 ms, `detect` ~2 000 ms, chấm 45 ms, tổng ~2,5 s, mà tới lúc xếp
  tiếng báo là 5 667 và 5 665 ms. `nhin_task` hạ về ưu tiên 1 rồi mới xếp tiếng báo, và `nhan_task` đuổi theo các hop nó giữ trong lúc `detect` nên
  `nhin_task` không có nhân 0 ~3,1 s. Trong lượt không bị, vì lời chấm đi trước lúc hạ. 0.1.29 xếp tiếng báo trước khi hạ.
- 0.1.29, hai ảnh ngoài lượt: giải JPEG 473 và 469 ms, gửi khung 2 ms, tới lúc xếp tiếng báo 2 518 và 2 512 ms. Tiếng báo còn chờ `noi_task` (ưu tiên 5)
  sau phần đuổi kịp của `nhan_task`, chưa đo 🔬.
- 0.1.30 chạy `noi_task` ngang `nhan_task` (KẾ HOẠCH §5.2) và ghi dòng log lúc tiếng báo bắt đầu: hai ảnh ngoài lượt, tới lúc chấm xong 2 524 và
  2 516 ms, tiếng báo bắt đầu cùng mili giây ấy, không còn chờ `nhan_task` đuổi theo hop. Ghi thẻ sau tiếng báo 4 036–4 281 ms, ảnh đã gửi trước đó.

## 11. App cứu hộ có Wi-Fi riêng và trang chọn mạng (E13-T20, 18/12)

Dựng `make recovery` (ESP32-S3, IDF 6.0.2, tối ưu cỡ), sau khi bật lại `ESP_WIFI_SOFTAP_SUPPORT` và thêm `esp_http_server` cùng
trang `setup.html`:

| | Trước (14/12) | Sau (18/12) |
|---|---|---|
| Ảnh đã ký (`sr_recovery.bin`) | 856 064 B (0xD1000) | 987 136 B (0xF1000) |
| Nội dung thật của ảnh chưa ký (hết phân đoạn cuối) | — | 952 400 B (0xE8850) |
| Khe `factory` | 1 048 576 B | 1 048 576 B |

Ảnh chưa ký được đệm tới bội 64 KiB rồi thêm 4 KiB chữ ký, nên giới hạn thật là nội dung tới 0xF0000 (983 040 B): còn
30 640 B. Thêm hơn chừng ấy thì ảnh ký thành 0x101000 và không vừa khe. Nạp vào khe `factory` của board C qua cáp lúc 15:16 (987 136 B,
hash khớp); thêm DNS của Wi-Fi riêng sau đó vẫn ký thành 0xF1000.

Thử thật trên board C (giờ UTC trong log, giờ máy +7), OTA firmware 0.1.35 bằng `srhost.ota` qua một máy chủ file 25 KB/s:

| Giờ | Việc |
|---|---|
| 08:24:05 | app cứu hộ bắt đầu tải 2 232 320 B |
| 08:24:49 | chủ repo tắt hotspot `esp`: đứt ở 1 084 416 B (49 %), khe `ota_0` ghi dở |
| 08:24:49–08:34 | mỗi lần thử ra `NO_LINK`, không đếm vào ba lần ("2 of 3 failures counted" đứng yên: một lần là máy chủ chưa mở cổng ra LAN, một là lần đứt), chờ 240 rồi 300 s |
| 08:29:50 | `setup: network picker on port 80: ESP_OK`: Wi-Fi riêng `esp-sr-4630` lên đúng 300 s sau lúc mất mạng |
| ~08:34:40 | hotspot bật lại, board tự nối `esp` nhờ xoay vòng mạng đã nhớ, tải lại từ đầu; đứt ở 20 % lúc trang chọn mạng được mở (có thể vì trang quét Wi-Fi giữa lúc tải 🔬) |
| ~08:36 | gửi lại yêu cầu qua máy chủ nhanh: tải xong, firmware 0.1.35 lên và tự xác nhận |

Điện thoại nối Wi-Fi riêng nhưng trang không tự mở: app cứu hộ chưa có DNS trả mọi tên về địa chỉ của board như trang của board,
nên điện thoại không thấy cổng đăng nhập; vào tay `http://192.168.4.1` thì mở được. Bản sửa dùng chung `net_wifi/captive_dns.h`,
chưa nạp lại 🔬. Trang hỏi PIN cũ dù web vừa đổi PIN lúc board ở app cứu hộ: app cứu hộ đọc PIN lúc khởi động, PIN mới tới
board khi firmware chính báo ONLINE.

## 12. Đổi mật khẩu cài đặt chờ board xác nhận (E16-T79, 19/12)

Firmware 0.1.36 qua web (OTA 08:22 UTC, 35 s từ lời mời tới khi chạy). Gọi `POST /devices/:id/web-pin` như nút trên web: `api`
trả 200 sau 1,5 s, tức là board ghi NVS rồi gửi sự kiện `CONFIG` `WEB_PIN`, và web hiện đúng mã board giữ. Đường không xác nhận
(firmware cũ, board từ chối, board ở app cứu hộ) chỉ thử bằng e2e có đối chứng âm, chưa thử trên board 🔬.

## 13. Ngưỡng lệnh, cờ của lời ghi chú và lời đáp chậm (E16-T80, E16-T81, E16-T82, 19/12)

Chủ repo thử nhật ký trên board C tối 18/12 và sáng 19/12, báo ba việc: lượt bắt cả lời không phải lệnh, lời đáp chậm, lời ghi chú
trong phòng ồn không dừng. Đo trên máy tính bằng script chẩn đoán chạy một lần, cùng mạng `command` của khoá
(`20261007_439d763-dirty_f438bd`, float, cao độ của hợp đồng) và bản soi gương của mạng `vad` (`post_agc`, 0,5).

### 13.1 Ngưỡng lệnh với từ điển của lượt

NVS của board C đọc qua console 19/12: `kws/cmd_reject` 300, `cmd_margin` 10, `cmd_syllable` 65 535, đặt tay lúc dựng board như board B
(§3); ảnh model đề xuất 100/0/70. Từ điển: sáu câu của `journal.yaml` `words`. Cửa sổ: 43 phiên Cửa 3 như `command-eval`, cộng
32 cửa sổ do mạng `vad` cắt trong 12 lời ghi chú tải từ máy chủ. Lời của bộ mặc định ngoài "chụp ảnh", "dừng lại" là câu không phải lệnh
với từ điển này.

| δ₁ / δ₂ / δ₃ ‰ | "chụp ảnh" | "dừng lại" | Nhận nhầm: lệnh khác | câu không phải lệnh, tiếng ồn | lời ghi chú | Tổng |
|---|---|---|---|---|---|---|
| 300 / 10 / 65 535, NVS board C tới 19/12 | 8/11 | 9/11 | 53/271 | 6/64 | 3/32 | **62/369** |
| 300 / 0 / 70 | 7/11 | 9/11 | 6/271 | 0/64 | 0/32 | 6/369 |
| 100 / 10 / 65 535 | 8/11 | 9/11 | 8/271 | 0/64 | 0/32 | 8/369 |
| **100 / 0 / 70, của ảnh** | 7/11 | 9/11 | 4/271 | 0/64 | 0/32 | **4/369** |

- Phần lớn nhận nhầm ở bộ nới là do trần âm tiết tắt: chỉ bật δ₃ 70 đã từ 62 còn 6.
- Ba cửa sổ của lời ghi chú thật thành lệnh ở bộ nới: hai lần "chụp đi" (điểm 756, 741), một lần "bỏ qua" (733).
- Bốn nhận nhầm còn lại ở bộ của ảnh: ba lời "mở cửa" và một lời "bật quạt" nghe thành "bỏ qua" (`gap` 49–90, âm tiết 46–60).
- "Chụp ảnh" hụt thêm một lời ở bộ của ảnh: âm tiết kém 87 ‰, quá δ₃ 70. Các lời hụt khác bị `PART` loại ở mọi ngưỡng.
- Thêm năm câu gọi việc (trước ảnh đầu của lượt): 65/369 ở bộ nới, 4/369 ở bộ của ảnh. Gộp bốn cách nói "chụp …" thành một lệnh nhiều
  biến thể không đổi số nào.
- Margin δ₂ của "chụp ảnh" khi bốn cách nói là bốn lệnh: 24–143 ‰, trung vị 69; 6/11 lời có lệnh nhì là một cách nói "chụp …"
  khác. Gộp thành một lệnh: 33–173 ‰, trung vị 80. δ₂ của ảnh là 0 nên không lời nào đổi. Với δ₂ 50 hay 80, bốn lệnh tách nhận
  5/11 và 3/11 "chụp ảnh", gộp nhận 6/11 và 5/11; nhận nhầm vẫn 4/369 ở cả hai, nên δ₂ > 0 chỉ làm hụt lệnh. "Dừng lại" giữ
  margin 31–145 ‰ dù tách hay gộp, không lời nào lẫn với "chụp lại".
- ASR của máy chủ nghe 11 lời "chụp ảnh" sau chuỗi của board: đúng nguyên câu 5/11, ở 1 m 4/6, ở 3 m 1/5, hay nghe thành "châu
  khánh", "chu khánh"; "dừng lại" 9/11. Mạng của board C nhận 5/6 lời "chụp ảnh" ở 1 m, 2/5 ở 3 m: lời hụt phần lớn khó nghe cả
  với ASR. So với mạng S31 ở `measurements/esp32s31/command.md` §4 của fork.
- Chủ repo chọn một bộ cho mọi board, của model. Board C xoá ba khoá bằng `nvs del` lúc 09:05; lần khởi động sau gieo lại từ header ảnh 🔬.

### 13.2 Cờ của lời ghi chú: GMM và mạng `vad` trên 35 lời ghi chú

35 lời ghi chú của board C (04/12–19/12) tải từ máy chủ. Luật dừng như `svc_note`: 5 s không nói, 2,5 s im sau lời, trần 30 s. GMM mức 2
như board ra đúng độ dài từng file, trừ hai lời 08/12 của firmware cũ. Các lời mà GMM giữ lâu:

| Lời ghi chú | Nền, dBFS | GMM (độ dài file), s | GMM báo lời ở bước không chữ | GMM mức 3, s | Mạng `vad`, s | Xác suất trung vị trên chữ |
|---|---|---|---|---|---|---|
| 1208_103007, không chữ | −42,4 | 13,82 | 72% | 13,82 | 5,01, rỗng | — |
| 1216_124902 | −46,3 | 24,4 | 58% | 24,4 | 15,63 | 0,52 |
| 1218_120118 | −48,6 | 16,67 | 71% | 16,67 | 6,7 | 0,94 |
| 1218_120337 | −56,7 | 10,3 | 44% | 10,3 | 7,92 | 0,73 |
| 1218_171909 | −30,6 | 28,9 | 95% | 28,9 | 8,11 | 0,05 |
| 1219_075750 | −48,2 | 28,94 | 57% | 28,94 | 7,31 | 0,04 |
| 1219_080210 | −55,9 | 15,97 | 53% | 7,58 | 7,63 | 0,92 |

- Lời có tiếng nói sau một khoảng ngừng dài hơn 2,5 s, mà mạng cắt: 1218_120118 (ngừng 2,7 s trước chữ cuối), 1219_080210 (3,15 s, mất nửa
  sau), 1219_075750 (4,05 s), 1218_171909 (4,82 s, phần sau là nói chuyện với người khác). Im 3,5 s thì còn hai lời bị cắt, 4,5 s cũng hai.
  Chủ repo giữ 2,5 s.
- 1204_164055: chữ của máy chủ là một câu bản tin đều 0,2 s một chữ, mức −43,1 dBFS dưới nền −40,2, xác suất trung vị 0,02. GMM ghi 6,99 s,
  mạng dừng như lời trống ở giây 5.
- Lời của người nói gần máy có xác suất trung vị trên chữ 0,73–1,00.

### 13.3 Lời đáp chậm: từ cuối cửa sổ tới quyết định

Mỗi sự kiện mang `seq` là bước của nó (16 ms một bước từ lúc khởi động). Lấy giờ máy chủ nhận trừ `seq` × 16 ms, so với `WAKE` nhanh nhất
cùng lần khởi động: các `WAKE` lệch nhau 0–0,32 s, nên đó là độ chênh của đường mạng. `COMMAND` và `REJECT` mang bước cuối cửa sổ, tức
240 ms sau tiếng cuối. Số dưới đây là thời gian từ bước ấy tới lúc quyết định rời board, trừ phần của `WAKE`:

| Lần khởi động | Câu gọi việc sau từ đánh thức | Lời trong lượt | `REJECT` |
|---|---|---|---|
| 18/12 10:39 | 1,48, 1,71, 2,07 s | `viec_chup` 2,74–2,97 s; `viec_bo_qua` 3,06 s; `viec_dung` 3,21 s | 1,55, 2,81 s |
| 18/12 15:37 | 1,84, 1,99, 2,10, 2,34 s | `viec_chup` 2,71–3,95 s, một lần 6,39 s; `viec_dung` 2,92 s | 1,85–3,54 s |
| 19/12 00:44 | — | — | 0,84–1,25 s |

- Board B 29/10 (`latency.md` §32): câu chốt 400 ms sau cửa sổ, quyết định 514 ms sau câu chốt (trung vị), ~0,9 s; kiểm giọng thêm 504 ms.
  Board C tắt kiểm giọng (0 mẫu giọng của model), nên phần chênh không phải ở đó.
- Nhịp tim lúc đứng yên: board C 0.1.36 tải nhân 0 61%, nhân 1 22%; board B 0.1.24 (18/12) 39% và 22%. Nhân 0 của board C chạy thêm mạng `vad`
  (~2 ms mỗi bước, `latency.md` §37), camera, web và các cảm biến định vị. Cửa sổ lệnh thêm ~9,8 ms mỗi bước (`latency.md` §32), nên lúc có
  cửa sổ nhân 0 quá 100%, và phần dẫn 2 s của cửa sổ (`listen.yaml` `lead_s`) phải đuổi bù sau khi cửa sổ mở. Trong lượt, lời của người xung
  quanh cũng mở cửa sổ và việc dồn lại.
- Từng phần của nhân 0 trên board C lúc có cửa sổ chưa đo 🔬.

### 13.4 Firmware 0.1.37 trên board C

OTA qua web lúc 09:30:10, chạy bản mới 09:30:43, tự xác nhận ở giây 31. Lần khởi động đầu gieo `command thresholds 100, 0, 70`, rồi
`listening: after the wake at 800 permille, delta1 100, delta2 0, delta3 70` và `windows cut by the vad net`. Loa tắt suốt lúc nạp, rồi
NVS về 100 và khởi động lại bằng console (khởi động không phát tiếng); nhịp tim sau đó: `volumePercent` 100, tải nhân 62% và 22%. Lời ghi
chú dừng theo mạng chưa thu trên board 🔬.

### 13.5 Tải nhân theo task: `top` trên firmware 0.1.38

0.1.38 chấm cửa sổ đã chốt ở ưu tiên 10 (KẾ HOẠCH §5.4) và có lệnh console `top`. OTA 09:57:56, chạy bản mới sau 33 s, tự xác nhận ở
giây 31. `top 10` lúc board đứng yên, không ai nói, không lượt nào chạy:

| Nhân 0, task | Ưu tiên | % nhân |
|---|---|---|
| `nhan_task`: log-mel, cao độ SwiftF0, mạng `vad`, `wake` mỗi bước | 10 | **52,6** |
| `mqtt_task` | 5 | 2,5 |
| `wifi` | 23 | 1,6 |
| `dong_task` | 12 | 1,3 |
| `do_task` | 2 | 1,1 |
| `tcpip`, `net_task`, `nhin_task`, `esp_timer`, `xac_task`, `gui_task`, `trang_task` | | 0,5, 0,4, 0,2, 0,2, 0,1, 0,1, 0,1 |
| `IDLE0` | 0 | 39,3 |

Nhân 1: `sach_task` 21,2%, `thu_task` 0,8%, `IDLE1` 78,0%.

- `nhan_task` tốn 8,4 ms mỗi bước 16 ms khi chưa có cửa sổ nào, hơn tổng các phần đo riêng (~7 ms: front cao độ 2,37, CNN 1,9, mạng `vad`
  2,05, `wake` 0,3, log-mel ~0,4).
- Mọi task khác của nhân 0 cộng lại ~8%; các task 3–9, phần ưu tiên 10 của việc chấm giành lại, chỉ ~3%. Việc chấm ở ưu tiên 2 còn
  ~39% nhân 0 chủ yếu vì chính phần việc mỗi bước của `nhan_task`.
- Lời đáp sau lệnh trên 0.1.38 chưa đo, cần người nói 🔬.

### 13.6 Front cao độ ở nhân 1: firmware 0.1.39

OTA 10:22:49, chạy bản mới sau 35 s, tự xác nhận ở giây 31. `cao_task` lên ở nhân 1, ưu tiên 1, ngăn xếp dùng 864 trong 4 096 B.
`front check 2000` lúc đứng yên, trong khi nhân 0 vẫn chạy mạng `vad`, CNN cao độ và `wake`: **2 000 bước so từng bit, lệch 0**.
`top 10` lúc đứng yên, so với 0.1.38 (§13.5):

| | 0.1.38 | 0.1.39 |
|---|---|---|
| `nhan_task`, nhân 0 | 52,6% | **38,6%** |
| `IDLE0` | 39,3% | **52,0%** |
| `cao_task`, nhân 1 | — | 22,9% |
| `sach_task`, nhân 1 | 21,2% | 20,8% |
| `IDLE1` | 78,0% | 55,5% |

- Front chạy ở nhân 1 tốn 3,7 ms mỗi bước (22,9%), hơn 2,37 ms đo ở nhân 0 (`pitch.md` §7.1); nhân 0 bớt 2,2 ms mỗi bước.
- Phép kiểm chưa chạy lúc có người nói, khi việc chấm lệnh cũng chạy ở nhân 0 🔬. µs đỉnh của `sach_task` lúc loa phát chưa đo 🔬.

### 13.7 Căn bậc hai viết thẳng: firmware 0.1.40

`spec_bin_magnitude` chạy đúng 29 lệnh FPU của `__ieee754_sqrtf` trong libgcc: phần lõi dịch ra trùng từng dòng với `_sqrtf.o`,
`make parity-host` qua mọi ca vàng. OTA 10:36:13, `front check 2000` sau đó: 2 000 bước so từng bit, lệch 0. `top 10` lúc đứng yên:
`cao_task` 21,3% (0.1.39: 22,9%, tức bớt ~0,26 ms mỗi bước ở nhân 1), `nhan_task` 38,4% (38,6%), `IDLE0` 52,2%, `IDLE1` 57,1%.

### 13.8 Độ trễ đo trên board bằng `feed`: firmware 0.1.41 và 0.1.42

Lệnh console `feed` đưa ghi chú trên thẻ vào đường micro, loa 0. Lượt "bón phân" mở bằng `POST /devices/:id/activities/start`, rồi
đưa liền năm ghi chú tối 18/12 (`IMG/B530/000004`, `000009`, `000011`, `IMG/B525/000001`, `000002`, 38,7 s), tức người nói liên tục.

- 0.1.41, console ở ưu tiên 2: tiếng đưa vào hụt 181, 452 và 144 hop vì console đói lúc việc chấm chạy ở 10; số đo méo, bỏ.
- 0.1.42, console ở ưu tiên 11: hụt 0–4 hop mỗi file. Sáu cửa sổ, đều `REJECT`:

| Cửa sổ, bước | Bước | Việc của cửa sổ | Quyết định sau câu chốt |
|---|---|---|---|
| 3344..3534 | 190 | 2 108 ms | **4 227 ms** |
| 3535..3614 | 79 | 881 ms | 6 189 ms |
| 3718..3914 | 196 | 2 198 ms | 7 571 ms |
| 4202..4424 | 222 | 2 387 ms | 6 668 ms |
| 4698..4842 | 144 | 1 726 ms | 5 165 ms |
| 5096..5246 | 150 | 1 683 ms | 3 759 ms |

- Một cửa sổ một lúc, nên khi lời liền nhau các cửa sổ xếp hàng và độ trễ dồn lại. Cửa sổ đầu không chờ ai mà vẫn 4,2 s sau câu chốt.
- Từ lúc cửa sổ đầu mở tới quyết định là 5,7 s, trong đó các lượt `svc_listen_work` chỉ 2,1 s: phần còn lại `nhan_task` làm việc mỗi
  bước, hay chờ front ở nhân 1. Front ở nhân 1 tốn 3,7 ms mỗi bước và `nhan_task` đợi nó mỗi bước, nên việc chấm, cùng task, không
  dùng được lúc đợi ấy; lợi thật chỉ ~0,7 ms mỗi bước thay ~2,4 ms 🔬.

### 13.9 Độ trễ một lệnh đơn lẻ trong lượt: firmware 0.1.43 và 0.1.44

- 0.1.43 (front lệch một hop, `front check 2000` lệch 0), cùng năm ghi chú đưa liền: cửa sổ đầu 3 458 ms sau câu chốt (0.1.42: 4 227),
  các cửa sổ xếp hàng 4,5–7,6 s. Bảng tải trong lúc `feed` cho thấy console ăn 17,7–18,5% nhân 0 vì đọc thẻ từng khúc 2 KB, nhân 0 rảnh
  còn 5–7%: công cụ làm chậm chính thứ nó đo.
- 0.1.44 đọc trước 3 s đầu mỗi ghi chú vào PSRAM; console còn 0,4–0,5% nhân 0. Lượt "bón phân", mỗi đoạn đưa riêng, cách nhau ~6 s:

| Đoạn | Cửa sổ, bước | Việc của cửa sổ | Quyết định sau câu chốt | Từ hết tiếng tới quyết định |
|---|---|---|---|---|
| `B530/000004` | 144 | 1 462 ms | 2 173 ms | ~2,8 s |
| `B530/000009` | 190 | 1 716 ms | 2 518 ms | ~3,2 s |
| `B530/000011` | 196 | 1 878 ms | 2 287 ms | ~2,9 s |
| `B525/000001` | 115 | 1 181 ms | 1 119 ms | ~1,8 s |

- Cột cuối cộng 0,64 s cố định: `vad` giữ 0,24 s sau tiếng cuối, câu chốt sau 0,4 s im. Lời đáp bắt đầu ngay sau quyết định.
- Câu nối liền sau một câu (cửa sổ 71 bước) tới 2,57 và 2,84 s sau câu chốt vì chờ cửa sổ trước.
- Tối 18/12 trên 0.1.36, lời thật trong lượt: 2,7–4 s sau cuối cửa sổ (§13.3), tức ~2,9–4,2 s từ hết tiếng; hai cách đo khác nhau nên chỉ
  so được gần đúng 🔬.

### 13.10 Việc của cửa sổ là mạng lệnh đọc trọng số từ flash: firmware 0.1.45

0.1.45 ghi mỗi cửa sổ mạng chạy bao nhiêu lượt, mất bao lâu, chấm khung và chấm cuối bao lâu. `feed` ba đoạn trong lượt "bón phân":

| Cửa sổ, bước | Lượt mạng | Mạng | Chấm khung | Chấm cuối | Việc của cửa sổ | Sau câu chốt |
|---|---|---|---|---|---|---|
| 193 | 13 | 1 822 ms | 15 ms | 0 ms | 1 861 ms | 2 321 ms |
| 199 | 13 | 1 821 ms | 16 ms | 1 ms | 1 864 ms | 2 199 ms |
| 223 | 14 | 1 977 ms | 18 ms | 0 ms | 2 024 ms | 2 097 ms |

- Gần trọn việc của cửa sổ là mạng lệnh: **~140 ms mỗi lượt 16 bước**, trong khi đo riêng ngày 11/10 là 63,9 ms (`latency.md` §26). Mạng
  có `weights_in_flash` (ADR-0028), nên mỗi lượt đọc lại 3,1 MB trọng số từ flash qua bộ đệm.
- Board C đã ở mức nhanh nhất của bộ nhớ: flash QIO 80 MHz có HPM, PSRAM octal 80 MHz, dcache 64 KB dòng 64 B.
- Đưa trọng số vào PSRAM thì trùng từng bit và nhanh gấp ~2, nhưng cần ~3,1 MB, trong khi PSRAM trống lúc đứng yên là 164 KB (nhịp tim
  19/12) và PSRAM trống để dành cho model thị giác (chủ repo 29/10).

## 14. Đổi model thị giác một lần bấm, có cắt mạng giữa hai bước (E16-T78, 19/12)

Firmware 0.1.46 lên board C qua web (OTA 16:11:10–16:11:45, 35 s), `api` dựng lại với migration `20261219160000_vision_switch`. Gọi
`POST /rollouts/:deviceId/vision-switch` như nút Sửa việc rồi đổi; board tắt tiếng suốt lần thử. Giờ ghi theo giờ Việt Nam. Cắt mạng
bằng lệnh cấm `clientid` của board trên EMQX: chỉ MQTT bị chặn, HTTP vẫn thông.

**Chiều đi**: COCO `vis-238be802` (80 lớp) sang model nông nghiệp `vis-63ed1ea4` (leaf, fruit, pesticide_fertilizer). Ba ảnh mà model
mới để trống vật: Bón phân (person), Phun thuốc (bottle), Chọn giống (potted plant). Vật chọn lần lượt: phân thuốc, phân thuốc, lá.

| Lúc | Bước | Việc |
|---|---|---|
| 16:16:30 | `SET` | bấm; bộ chờ sr-voice đọc 6 câu mới, ~2 phút một câu vì GPU 4 GB chung với job TTS core (91 %, 3,9 GB) |
| 16:28:37 | `SET` | bộ v1797672516 đi; mỗi ảnh mang cả vật cũ lẫn vật mới |
| 16:29:11 | `SET` → `OTA` | nhịp tim báo đã nhận, mời `vis-63ed1ea4`; **cắt MQTT 120 s** cùng giây đó |
| 16:29–16:31 | `OTA` | board nhận `down/ota` ngay trước lúc cắt, vào app cứu hộ, tải ảnh qua HTTP và ghi `vision_0` dù MQTT từ chối (rc 5), rồi về app: `vision vis-63ed1ea4`, detect 3 lớp dựng trong 2,50 s |
| 16:31:19 | `OTA` → `PRUNE` | 8 s sau khi hết cắt, board báo model mới; chuỗi bỏ person, bottle, potted plant; 4 câu mới chờ đọc |
| 16:36:42 | `PRUNE` | **cắt MQTT lần hai, 240 s**, khi còn một câu |
| 16:38:19 | `PRUNE` | bộ v1797673097 đăng retained lúc board đang bị cắt |
| ~16:41:30 | `PRUNE` | board nối lại, nhận tin retained rồi bỏ: `down/activities dropped: no PSRAM for 1606 bytes` |
| 16:43:59 | `PRUNE` | gửi lại bộ bằng tay (`POST /command-sets/:id/send`, như nút Gửi) |
| 16:44:15 | `DONE` | board nhận v1797673438 sau 13 s |

**Chiều về**, không cắt mạng: bấm 16:45:23, bộ đi 16:49:50 sau 6 câu (35–45 s một câu, job TTS đã tạm dừng), board nhận 16:50:23,
OTA tới khi board báo COCO 39 s (16:51:02), bước `PRUNE` lại chờ đọc 6 câu tới 16:54:55, `DONE` 16:55:17. Bước cuối phải đọc lại vì sau
chiều đi máy chủ đã dọn clip của các câu không bộ nào còn dùng.

**PSRAM**: từng chặng lúc khởi động (`app_boot`) và nhịp tim, cùng firmware 0.1.46.

| | COCO `vis-238be802` | Nông nghiệp `vis-63ed1ea4` |
|---|---|---|
| detect dựng, PSRAM | 2 617 832 B | 2 750 456 B |
| PSRAM trống sau `detect` | 1 395 448 B | 1 262 824 B |
| sau `vision` | 367 044 B | 234 436 B |
| sau `sensors`, hết khởi động | 354 152 B | 184 676 B |
| nhịp tim: trống / đáy | 203 152 B / 174 036 B (322 s) | 33 676 B / 8 524 B (728 s) |

- Model nông nghiệp tốn hơn COCO 132 624 B PSRAM. Sau khởi động, các phần chạy giữ thêm ~150 KB, nên với model nông nghiệp đáy PSRAM
  chỉ còn 8,5 KB.
- Nhận một bộ việc thì phải xin một khối PSRAM liền: struct đã đọc 4 792 B cộng chữ của tin (1 606 B). Lúc nối lại, nhiều tin retained
  tới cùng lúc, nên khối ấy không xin được. Với model nông nghiệp, `down/clip dropped: no PSRAM` cũng hiện trong log.
- Luồng tự đi tiếp khi mất MQTT ở bước `OTA`. Ở bước `PRUNE` thì không: board đã bỏ tin, và máy chủ không gửi lại khi nhịp tim cho thấy
  board chưa có bản đã gửi.
- Không lúc nào app chính chạy với khe thị giác trống: nó chạy COCO hoặc model mới, còn việc ghi khe là của app cứu hộ. Câu `updating`
  chưa nghe trên board, vì cần nói một việc đúng lúc khe hỏng 🔬.
- Suốt lúc bị cấm, `api` vẫn báo board online: EMQX không phát tin di chúc cho client bị cấm. Đây là chỗ của cách thử, không phải lỗi
  sản phẩm.
- Âm lượng NVS trả về 100 lúc 16:57. Board chỉ đọc lại khi khởi động, nên tới lần khởi động sau nhịp tim vẫn báo 0.
