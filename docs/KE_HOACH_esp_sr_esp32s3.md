# Bộ nghe và nói tiếng Việt trên ESP32-S3 — Kế hoạch triển khai

Nguồn sự thật về kiến trúc của repo `esp-sr`. Lý do chọn hướng và bậc thang thuật toán nằm ở
`docs/tong_quan_version_5.md` (gọi tắt **TỔNG QUAN**). Chỗ nào hai file lệch nhau thì **file này
đúng**, và §0.2 liệt kê đủ từng chỗ lệch.

Quy tắc làm việc ở `CLAUDE.md`, backlog ở `docs/TASKS.md`, sổ kiểm lỗi đồng thời ở `docs/FREERTOS.md`.

Ký hiệu: 🔬 là số ước hoặc số của tài liệu ngoài, **chưa đo trên board của dự án**. Số đo thật nằm ở
`docs/measurements/`, không nằm ở đây.

## Mục lục

- [0. Phạm vi và quan hệ với TỔNG QUAN](#0-phạm-vi-và-quan-hệ-với-tổng-quan)
- [1. Mô hình, dữ liệu, giấy phép](#1-mô-hình-dữ-liệu-giấy-phép)
- [2. Phần cứng](#2-phần-cứng)
- [3. Thuật toán](#3-thuật-toán)
- [4. Cấu trúc repo](#4-cấu-trúc-repo)
- [5. FreeRTOS: task, nhân, IPC](#5-freertos-task-nhân-ipc)
- [6. Bộ nhớ và lưu trữ](#6-bộ-nhớ-và-lưu-trữ)
- [7. Mạng: Wi-Fi, MQTT, luồng tiếng, OTA](#7-mạng-wi-fi-mqtt-luồng-tiếng-ota)
- [8. Thứ tự thực hiện](#8-thứ-tự-thực-hiện)
- [9. Ngoài phạm vi](#9-ngoài-phạm-vi)
- [10. Hệ web: quản trị, thu mẫu, huấn luyện, OTA](#10-hệ-web-quản-trị-thu-mẫu-huấn-luyện-ota)
- [Nguồn tham khảo](#nguồn-tham-khảo)

---

## 0. Phạm vi và quan hệ với TỔNG QUAN

### 0.1 Việc và điều kiện xong

| | |
|---|---|
| Việc | chuỗi tiếng nói đầy đủ trên board hai micro, từ thu tới nói lại, bằng mã đọc được |
| Việc thêm | nhận diện vật thể trên ảnh bằng model server học rồi đẩy xuống qua Wi-Fi (§3.18, ADR-0030) |
| Ngôn ngữ đích | tiếng Việt cho từ đánh thức, lệnh và tiếng nói ra |
| Nền | `esp-dl`, `dl_fft` — hai thư viện mã mở của Espressif: `esp-dl` cho mọi mạng học; `dl_fft` là FFT chọn được bằng Kconfig, không mặc định vì không khớp bản soi gương từng bit (ADR-0020). `esp-dsp` được đo và loại ba lần: FFT ở ADR-0002, biquad của `hpf` ở ADR-0004, nhân phức của `balance` ở ADR-0005. **Không** link bất kỳ `.a` nào của ESP-SR vào sản phẩm (TỔNG QUAN §1); chỗ duy nhất được link là app đo `test_apps/espsr_compare` (§3.16, §4.5.1) |
| Chip | ESP32-S3, hai nhân Xtensa LX7 240 MHz, flash 16 MB, PSRAM 8 MB octal |
| Đường về máy tính | MQTT cho trạng thái, số liệu, sự kiện; TCP cho tiếng khi bật tay |
| XONG khi | mọi khối đạt cửa riêng; chạy đồng thời trong một bản dựng; liền 30 phút **0 khung mất**, heap không trôi; mọi con số dựng lại được bằng **một lệnh** `make` |

### 0.2 Chỗ kế hoạch này chốt khác TỔNG QUAN

Bảng này tồn tại cho tới khi TỔNG QUAN được sửa theo (E1-T9). Sửa xong thì xoá bảng.

| # | TỔNG QUAN | Kế hoạch chốt | Vì sao | Mục |
|---|---|---|---|---|
| 1 | Bốn component `mica_spec` `mica_afe` `mica_kws` `mica_tts`, mỗi cái trộn thuật toán thuần với mạng học | Chia theo **bản chất**: `dsp_spec`, `dsp_afe` (xử lý tín hiệu), `lang_vi` (luật ngôn ngữ), `ai_engine` (mọi mô hình học, mỗi model một thư mục), `svc_*` (ghép) | Thuật toán thuần dịch được trên máy tính và kiểm từng bit; mạng học cần esp-dl, C++, và kiểm bằng mô phỏng int8. Trộn hai thứ trong một component là bắt cả component mang gánh nặng của phần khó kiểm hơn. Luật tầng còn cấm `mica_tts` gọi ngang sang `g2p` nằm trong `mica_kws` | §4.5.4 |
| 2 | Module `mase` là tách mù | Module tên **`bss`** | Trong ESP-SR, MASE là *Mic Array Speech Enhancement*; tách mù của họ tên là BSS. Tên phải nói đúng việc | §3.8 |
| 3 | `mase` yếu vì hoán vị luồng giữa các dải tần | IVA sinh ra chính là để khử hoán vị giữa dải. Cái còn lại: chọn luồng ra nào là người nói, và phải dùng **bản online** | AuxIVA gốc chạy theo lô, không chạy dòng được | §3.8 |
| 4 | `aec` chọn AECM | **MDF** (NLMS khối miền tần số, chồng-lưu) cộng khử vọng dư; AECM chỉ làm đối chứng | AECM là bộ triệt theo biên độ phổ, không phải bộ lọc thích nghi tuyến tính; nó không nằm trên bậc thang mà chính TỔNG QUAN đã chọn | §3.5 |
| 5 | `balance` đứng trước AEC, làm ở miền thời gian | Sau STFT, nhân **một hệ số phức mỗi vạch** | Bù theo dải ở miền tần số là một phép nhân; ở miền thời gian phải dựng bộ lọc cân bằng. Phép bù tuyến tính nên đổi chỗ với AEC không đổi kết quả | §3.4 |
| 6 | "Bù bằng phần mềm chỉ sửa được biên độ", nhưng module `balance` lại "cân độ nhạy và pha" | Pha **tĩnh** bù được nếu đo ở hướng chính diện trong phòng ít vang; phần trôi theo nhiệt và tuổi thì không. Mốc 10° giữ nguyên làm tiêu chí chọn linh kiện | Hai câu trong TỔNG QUAN mâu thuẫn nhau | §2.3, §3.4 |
| 7 | Thứ tự `AGC → VAD` | **`VAD → AGC`** | AGC chỉ được thích nghi khi có người nói, nên cần cờ VAD; VAD dựa trên năng lượng dải, nên phải đọc mức chưa bị AGC kéo | §3.10 |
| 8 | DOA GCC-PHAT, không nói độ phân giải | Dò **lưới góc** trên phổ chéo đã làm trơn, không lấy đỉnh trễ nguyên | Micro của board B cách 4,5 cm ở 16 kHz chỉ có ±2,10 mẫu trễ: lấy đỉnh nguyên chỉ ra 5 góc | §3.6 |
| 9 | `command` so chuỗi âm vị với danh sách | Hai đường sau một hợp đồng (ADR-0012): **chấm CTC có ràng buộc** từng lệnh bằng thuật toán tiến, kèm **biến thể phương ngữ** (`ctc`); và **DS-CNN phân lớp** bộ lệnh cố định (`kws`). Sản phẩm chạy `ctc` (ADR-0015); `kws` chưa có mạng trên chip | Giải tham lam rồi so chuỗi vứt đi xác suất; tập lệnh đóng cho phép chấm thẳng từng lệnh với giá gần bằng không | §3.12 |
| 10 | Thanh điệu: ba đường | **Nhãn thanh chen trong cùng chuỗi CTC** trên 44 đơn vị, từ **log-mel 80 cộng ba chiều cao độ** (ADR-0010, ADR-0017) | Tài liệu: thanh phải nằm trong đơn vị và cao độ hạ lỗi rõ ở ngôn ngữ có thanh, còn cách đặt thanh không đổi lỗi gộp; một đầu ra, bộ ký hiệu nhỏ nhất | §3.11, §3.12 |
| 11 | Từ đánh thức 2–3 âm tiết | Đích: **"trợ lý"**, 2 âm tiết, ưu tiên bắt được (ADR-0011); cụm 3–4 âm tiết là hướng khi siết báo nhầm. Sản phẩm thức bằng **"vừng ơi"**, học từ tiếng KhanhTTS-OmniVoice và các phiên chủ repo nói qua board, tới khi có giọng thật nói "trợ lý" (ADR-0040, ADR-0043) | Cụm hai âm tiết dài chừng nửa giây và trùng lời nói thường nhiều hơn; đổi lại nó tự nhiên và người thật trong kho nói nó 223 lần, nên có mẫu dương giọng thật | §3.11 |
| 12 | `ns` mạng là RNNoise, không chọn mạng theo vạch vì đắt; ~24% một nhân, ~40 MFLOPS | **Hai ứng viên** cùng dữ liệu, cùng lưới, học trong một lượt, cắm vào cùng khe `ns` (chủ repo chốt 30/09 và 01/10): **RNNoise-16k**, dựng lại dải cho 16 kHz và huấn luyện lại, phần mạng ~11 MFLOP/s ở 62,5 khung/s 🔬; và **NSNet-16k**, mạng theo vạch họ NSNet2, cỡ L chủ repo chọn sau probe trên board B (ADR-0014). Bản hơn sàn bằng thước của §3.15 thì giữ, không bản nào hơn thì giữ sàn; ADR ghi | Bàn so §3.16 thấy mạng dìm nhiễu hạ nhiễu sâu hơn sàn nhiều trên cùng lối vào (`docs/measurements/afe/compare.md`, mục "Dìm nhiễu trên cùng lối vào gsc"). Giá của mạng theo vạch nằm ở bề rộng lớp hồi tiếp, hai lớp dày vào và ra chỉ tăng tuyến tính theo số vạch, nên NSNet-16k L, 5,1 ms mỗi bước trên board B, giữ nhân 1 quanh mục tiêu 50% (§5.6). Số 40 MFLOPS là của bản 48 kHz, 100 khung/s | §3.9 |
| 13 | Task `nhan` ở nhân 1 cùng `thu` và `sach` | `nhan` ở **nhân 0** | TỔNG QUAN tự nói "một nhân không đủ", nhưng lại dồn cả ba việc liên tục vào nhân 1; cửa sổ lệnh 11–18 ms mỗi 32 ms đẩy nhân 1 quá 100% | §5.1 |
| 14 | RAM nội ~97 KB; luật "RAM nội chỉ giữ thứ bị chạm mỗi khung" kéo trọng số `ns` và `wake` vào RAM nội | Ước lại, thiếu ba khoản: ngăn xếp mạng, trạng thái AEC thật, đệm luồng. **Mọi model — trọng số và vùng làm việc — nằm ở PSRAM**, trọng số chép từ flash lên lúc nạp; hai ngoại lệ ở §6.5 | Cộng cả trọng số `ns` và `wake` vào thì RAM nội vượt phần còn cấp được sau Wi-Fi | §6.5 |
| 15 | Mốc TTS ngoài chạy 22,05 kHz | Tiếng ra **16 kHz** | I2S song công dùng chung xung nhịp, nên phát và thu cùng một tần số | §2.4, §3.13 |
| 16 | `feed` nhận hai kênh xen kẽ | Hai **hoặc ba** kênh theo chuỗi định dạng `"MM"` / `"MMR"`, chốt ngay trong hợp đồng dù AEC làm sau | Đổi hợp đồng sau khi đã có module là đúng cái bẫy TỔNG QUAN §5.2 cảnh báo | §4.5.5 |
| 17 | Mỗi component có `CHANGELOG.md` | Không. `idf_component.yml` chỉ để khai phụ thuộc | Lịch sử nằm ở git (CLAUDE.md §8 luật 7). Component nội bộ không phát hành lên registry | §4.5.3 |
| 18 | Tham chiếu chéo | Sửa: bảng §3 dòng `synth` trỏ `V5.7.1` → **`V5.6.1`**; §3.2 trỏ `V5.6.1` → **`V5.5.2`**; §7 đánh số 6.1–6.3 → **7.1–7.3** | Lỗi đánh số | — |
| 19 | Mốc micro: SNR ≥ 62 dB | Board dùng **2 × INMP441**, SNR 61 dBA theo datasheet. Chấp nhận, ghi là giới hạn đã biết, **không chặn Cửa 0** | Chủ dự án chốt dùng micro đang lắp; SNR chỉ hạ trần của tầm thu, không phá chuỗi | §2.1 |
| 20 | Một đường đi thẳng tới app trọn vẹn ở pha C | Thêm **mốc demo MQTT** trước pha C: chuỗi nghe → `wake` → `command` → sự kiện lên server, không cần loa. Không bỏ module nào | Board hiện chưa có loa; demo chứng minh cả đường nghe và đường gửi về máy tính sớm nhất có thể | §8 |
| 21 | Thu bổ sung qua chính board, có giọng nam nữ, xa và gần (V5.5.6) | Học **từ kho công khai và TTS**, qua đường mô phỏng board dựng trên bản soi gương của `dsp_afe`; thu qua board vài người, **mặc định làm tập thử**, vào tập học khi cần tiếng thật | Chủ dự án chốt 27/09: không thu được hàng trăm người. Đường mô phỏng cho phần thuần của đặc trưng trùng board từng bit, nên tập thử chỉ còn đo phòng, micro và giọng thật | §1.2, §1.3, §3.11 |

Mã task: TỔNG QUAN dùng `V5.x.y`; `docs/TASKS.md` dùng `E<epic>-T<số>` như mọi repo của chủ dự án, và
có cột ánh xạ về mã `V5.x.y`.

---

## 1. Mô hình, dữ liệu, giấy phép

### 1.1 Bảng mô hình

Bảy khối dùng mô hình học; khối thứ năm, `speaker`, là khối nghiên cứu của §3.17, khối thứ sáu, `detect`, nhận diện
vật thể trên ảnh bằng model server học (§3.18), khối thứ bảy, `pitch`, là bộ dò cao độ SwiftF0 học sẵn (§3.11). Mọi khối khác là công thức, không cần
dữ liệu huấn luyện.

| Nhánh | Chỗ chạy | Kiến trúc | Vào | Ra | Cỡ mục tiêu | Khởi đầu từ |
|---|---|---|---|---|---|---|
| `ns` `rnnoise` | `ai_engine/src/ns_rnnoise/`, cắm vào khe `ns` của `dsp_afe` | **RNNoise-16k**: RNNoise dựng lại cho 16 kHz, dày 24 → GRU 24 / 48 / 96 → gain 18–22 dải + xác suất tiếng nói (§3.9) | đặc trưng dải tính từ 257 vạch | gain từng dải, nội suy ra 257 vạch | 82 603 tham số, 104 KB `.espdl` int8 (probe E9-T10) | kiến trúc RNNoise; **huấn luyện mới hoàn toàn** vì dải và tần số lấy mẫu khác bản gốc |
| `ns` `nsnet` | `ai_engine/src/ns_nsnet/`, cắm vào cùng khe | **NSNet-16k**: mạng theo vạch họ NSNet2, dày 256 → H → GRU H → GRU H → dày H → 256, một sigmoid mỗi vạch, vạch 256 lấy gain vạch 255; cỡ **L**, H = 144, chủ repo chọn; S (96) và M (128) học cùng lượt làm đường lùi (§3.9) | log công suất 256 vạch đầu | gain 257 vạch | L: 324 688 tham số, 337 KB `.espdl` int8, 5,1 ms mỗi bước trên board B (probe E9-T10, ADR-0014) | kiến trúc NSNet2; **huấn luyện mới hoàn toàn** vì NSNet2 công bố chạy khung 20 ms, 161 vạch |
| `ns` `gtcrn` | `ai_engine/src/ns_gtcrn/`, cắm vào cùng khe | **GTCRN** (Rong và cộng sự, 2024; mã MIT, commit ghim `502ebfab`): ERB, SFE, bộ mã hoá tích chập nhóm có chú ý theo thời gian, hai khối GRU hai đường, bộ giải mã, mặt nạ phức (§3.9) | độ lớn, phần thực, phần ảo của 257 vạch | gain 257 vạch: độ lớn mặt nạ chặn ở 1 | 50 054 tham số; mục `ns_gtcrn` 99 520 B float32 và int32 khi BN gộp vào tích chập và ERB giữ thưa; C float32 viết tay, không qua esp-dl (ADR-0047) | **học sẵn**: checkpoint DNS3 chính thức, không học lại |
| `ns` `ulunas` | `ai_engine/src/ns_ulunas/`, cắm vào cùng khe | **UL-UNAS** (Rong và cộng sự, TASLP 2026; mã MIT, commit ghim `00f7c700`): cùng ERB và hai khối DPGRNN như GTCRN; bộ mã hoá và giải mã 5 tầng, AffinePReLU, chú ý thời gian–tần số cTFA ở mọi khối; mặt nạ thực qua sigmoid (§3.9) | log10 độ lớn 257 vạch, nhân tỉ số cửa sổ Hann trên căn Hann | gain 257 vạch: mặt nạ, sàn `afe/ns_floor_db` | 171 328 tham số, ~35 triệu phép nhân-cộng mỗi giây; C float32 viết tay như GTCRN (ADR-0048) | **học sẵn**: checkpoint DNS3 chính thức, không học lại |
| `wake` | `ai_engine/src/wake/` | TCN tích chập giãn nở nhân quả, 6 tầng, bước giãn 1 → 32, 64 kênh | log-mel 80 dải × khung 16 ms | xác suất từ đánh thức mỗi khung | ~100 KB int8 🔬 | tự huấn luyện |
| `command` `kws` | `ai_engine/src/command_kws/` | DS-CNN (Zhang và cộng sự, 2017): một tích chập rồi bốn tầng tách chiều sâu, trung bình gộp, phân lớp một cửa sổ mỗi câu (ADR-0012) | log-mel 80 cộng ba chiều cao độ trên cửa sổ 94 bước tính ngược từ lúc `vad` tắt | xác suất của từng lệnh học được, `other`, `silence` | cỡ S của bài: `.espdl` 40,6 KB; M, L (156, 438 KB) quá ngân sách thời gian (§3.12) | tự huấn luyện trên mẩu lệnh người thật, TTS và âm bản |
| `command` `ctc` | `ai_engine/src/command_ctc/` | encoder chạy dòng theo bộ khung MultiNet7 của Espressif (ADR-0013): ba tích chập 2D giảm khung, 6 lớp chia 4 tầng tốc độ khung, mỗi lớp khối feedforward, khối tích chập có cổng và khối trộn thay attention; đầu CTC trên đơn vị của §3.12; lùi về TCN nếu một lớp của nó qua esp-dl không đạt trên board | log-mel 80 + ba chiều cao độ | xác suất đơn vị mỗi khung | **theo chất lượng**, từ cỡ MultiNet7 ~2,1 MB int8 🔬 trở lên; trần là µs trên board (§3.3), bộ nhớ nới theo §6.1, §6.6 (ADR-0013) | tự huấn luyện trên kho tiếng Việt |
| `command` `rnnt` | `ai_engine/src/command_rnnt/` | encoder của `ctc` cộng mạng dự đoán không trạng thái và bộ nối như MultiNet7 (ADR-0016): nhúng 45 lớp thành 384 chiều, tích chập ngữ cảnh 2, bộ nối 384 chiều; chấm chính xác mọi lệnh trên cây lệnh (§3.12) | log-mel 80 + ba chiều cao độ | xác suất đơn vị mỗi khung × ngữ cảnh của cây | encoder như `ctc` cộng ~0,23 MB int8 🔬 | cùng lượt học với `ctc` (RNN-T cộng CTC) |
| `synth` | `ai_engine/src/synth/` | chốt ở E12-T1: mạng chưng cất kiểu sanoTTS (trường độ → âm học → iSTFT) | chuỗi đơn vị + trường độ | PCM 16 kHz | ≤ 1 MB | tuỳ phương án; phương án không mạng nằm ở `svc_speak` (§3.13) |
| `speaker` máy chủ | service `speaker` của hệ web (`worker/speaker/`, `POST /embed`), bản ONNX xuất từ `ml/spk_ref/redimnet` | **ReDimNet M** của IDRnD, `M-vb2+vox2+cnc-ft_mix` (§3.17), lựa chọn tạm (§10.18) | PCM 16 kHz của đoạn văn đăng ký và của lời ghi chú | embedding 192 chiều, cosine với dấu giọng | 4,8 M tham số, float trên CPU máy chủ | học sẵn, không học lại |
| `speaker` chip | `ai_engine`, thư mục chốt khi cắm (§3.17) | **ReDimNet2 b0** của PalabraAI, `b0-vox2-lm` | PCM 16 kHz của cửa sổ lệnh | embedding 192 chiều, cosine với mẫu giọng | 1,1 M tham số, ~1,1 MB int8 🔬 | học sẵn; học lại trên dữ liệu nhiều ngôn ngữ cộng tiếng Việt nếu int8 kéo chất lượng xuống |
| `pitch` | `ai_engine/src/pitch/`, front end ở `dsp_spec/swift_front` | CNN 2-D của SwiftF0 với op dải riêng, chạy dòng 16 khung mỗi lượt (§3.11) | 3 × 128 dải log-tần số | 95 bậc cao độ + độ tin | 25 949 tham số, `.espdl` int8 39 KB | học sẵn (`swift-f0` 0.3.0, MIT), không học lại |
| `detect` | `ai_engine/src/detect/`, khe `vision_0` (§3.18) | **YOLO26n** của Ultralytics, đầu one-to-one không NMS, chạy bằng esp-dl | ảnh RGB letterbox S×S, S bội 32 trong 160–640 | K khung: lớp, điểm, toạ độ | 2,93 MiB int8 + int16 ở bản COCO | server học lớp riêng; bản thử học sẵn trên COCO |

Runtime của mọi khối chạy trên chip là `esp-dl`, ghim bản chính xác (§4.5.1). `esp-dl` có sẵn GRU int8
(`dl_module_gru.hpp`) cho `ns` và mô-đun `StreamingCache` (`dl_module_streaming_cache.hpp`) cho mạng
tích chập chạy dòng, nên `wake` không phải tính lại cả cửa sổ mỗi khung. E11-T10 đã chứng minh đường ấy
trên board B: TCN kiểu `wake` xuất qua ESP-PPQ, đẩy từng bước, ra int8 **trùng từng bit** với mô phỏng cả chuỗi
(`docs/measurements/latency.md` §8). Mỗi `StreamingCache` phải gắn vào đúng một tích chập: `auto_streaming` của
ESP-PPQ gắn bộ đệm cho mọi nơi đọc biến, nên phép cộng dư của khối TCN nhận cả cửa sổ thay vì bước hiện tại;
`srpipe.compress.quant.export_espdl` tự đăng ký bộ đệm theo từng tích chập.

### 1.2 Dữ liệu

**Học từ kho có sẵn, thu qua board để chấm.** Dự án không thu được tiếng của hàng trăm người qua board, nên dữ
liệu học đến từ kho công khai và tiếng tổng hợp. Chúng đi qua **đường mô phỏng board** (dưới đây) để mang đúng
miền thiết bị. Bản thu qua board gồm vài người nói ở ít nhất hai phòng, và mặc định chỉ dùng để chấm và chọn
model. Khi cần tiếng thật để học (đường lùi của Cửa 2 và 3), bản thu vào tập học theo luật tách người và phòng
của §1.3, cùng khuôn thư mục và split.

Bảng dưới là **ứng viên**. Danh sách chốt, số giờ thật và sha256 nằm ở `docs/DU_LIEU.md` sau E11-T1.

| Nguồn | Dùng cho | Cỡ | Giấy phép | Ghi chú |
|---|---|---|---|---|
| Common Voice tiếng Việt (Mozilla) | `command`, âm bản cho `wake` | vài chục giờ đã kiểm 🔬 | CC0 | nhiều người nói, câu đọc |
| VIVOS (AILAB, ĐHQG TP.HCM) | `command` | ~15 giờ, 65 người nói | CC BY-NC-SA 4.0 | **phi thương mại**, ràng buộc lan sang model |
| FPT Open Speech Data | `command` | ~30 giờ 🔬 | chưa kiểm 🔬 | |
| VLSP các năm | `command` | lớn | đăng ký, chỉ nghiên cứu 🔬 | |
| Bud500 (VietAI) | `command` | ~500 giờ, không có mã người nói | CC BY-NC-SA 4.0, chỉ nghiên cứu | người nói ba miền; **phi thương mại**; không vào tập học từ `command/v6`: 462 giờ của nó so với 25 giờ không đổi Cửa 3 (`measurements/command.md` §12.13) |
| LSVSC (Large-Scale Vietnamese Speech Corpus, bản parquet trên Hugging Face) | `command` | ~100 giờ, 56 823 câu; nhãn giới, phương ngữ, tuổi, không có mã người nói | CC BY 4.0 | nam nữ gần ngang: thêm giọng trầm cho tập học (`measurements/command.md` §12.12); chỉ vào tập học |
| Speech-MASSIVE, phần tiếng Việt | `command` | 5 122 câu ra lệnh cho trợ lý ảo, có mã người nói | CC BY 4.0 | lời cùng loại với bộ lệnh; tách theo người nói như §1.3 |
| ViMD (Vietnamese Multi-Dialect) | `command` | ~100 giờ 🔬, 63 tỉnh, có mã người nói và giới | CC BY-NC-ND 4.0, **không phái sinh** | giọng mọi vùng; câu dài ~19 s, quá `train.max_s`: cắt lại theo mốc từ trước khi vào split |
| **Mẩu trích theo lời** từ các kho tiếng Việt trên Hugging Face (`srpipe/core/extract.py`, `configs/common/extract.yaml`) | người thật nói đúng từ đánh thức và các lệnh của bộ lệnh, mỗi mẩu chỉ chứa cụm ấy; `wake` dương, `command` học | chỉ các câu có lời đọc ra một cụm; cắt xong câu gốc bị xoá, chỉ giữ mẩu | theo từng kho, ghi ở `DU_LIEU.md` | kho lớn (GigaSpeech2, YODAS2, PhoAudiobook, VietSpeech, viVoice…) quá cỡ ổ dữ liệu: dò lời qua mạng, chỉ kéo phần âm thanh chứa câu khớp; lệnh chưa học của E11-T13 không trích; chỉ vào tập học; kho tự ghi là tiếng tổng hợp (dolly-audio) vẫn trích nhưng mẩu mang nhãn `synth` ở `clips.tsv`, `wake` không lấy làm người thật |
| Speech Commands v0.02 (Google) | `wake/happy1` (ADR-0033): dương "happy", âm bản khó là các từ khác, kể cả "on"; split ấy là mốc báo nhầm của "vừng ơi" (ADR-0043) | 105 829 mẩu ≤ 1 s, 35 từ tiếng Anh, 2 618 người nói | CC BY 4.0 | người thật nhiều giọng; `val` theo `testing_list.txt` của bộ |
| COCO 2017 | `detect` bản thử (§3.18), không học: mẫu train2017 làm `train` để hiệu chuẩn, val2017 chia đôi làm `val` và `test` | val2017 5 000 ảnh, 80 lớp | nhãn CC BY 4.0, ảnh theo giấy phép Flickr của từng ảnh | chỉ hiệu chuẩn và chấm bản thử |
| Lệnh điều khiển nhà tự thu (repo `edge-ai-voice-control-esp32`) | `command` | ~1 300 lệnh 1 s: bật/tắt đèn, bật/tắt quạt, bật/tắt hết; nhiễu phòng | MIT | người thật nói đúng lệnh của bộ lệnh; không có mã người nói, chỉ vào tập học |
| MUSAN | `ns`, tăng cường; nhóm nhạc của âm bản `wake` | ~100 giờ nhiễu, nhạc, lời nói | CC BY 4.0 phần lớn 🔬 | |
| DEMAND | `ns` | 15 môi trường, 16 kênh | CC BY-SA 3.0 🔬 | |
| DNS Challenge (Microsoft) | `ns`; âm bản chỉ có nhiễu của `wake` | hàng trăm giờ | CC BY 4.0 phần nhiễu 🔬 | |
| FSD50K (MTG, Zenodo 4060432) | âm bản chỉ có nhiễu của `wake`: đồ gia dụng, bàn làm việc, bếp, cửa, cọ xát | 108 giờ, 51 197 mẩu, 200 lớp AudioSet, 44,1 kHz | CC BY cả bộ; mỗi mẩu một giấy phép, **chỉ lấy CC0 và CC-BY**, bỏ CC-BY-NC và Sampling+ | cùng gốc Freesound với DNS: bỏ mẩu trùng mã |
| QUT-NOISE, phần HOME | âm bản chỉ có nhiễu của `wake`: bếp và phòng khách thật, trẻ con, TV, nhạc | 1,4 GB, bản ghi dài | CC BY-SA | trang chặn công cụ tải, chủ repo tải bằng trình duyệt |
| The Sounds of Home, phần 2.3 (CVSSP, Zenodo 12802716) | âm bản chỉ có nhiễu của `wake`: giờ thu thật trong nhà | 13,3 GB của 197 GB; bản ghi một giờ | CC BY 4.0 | đã lọc tiếng người |
| OpenSLR 28 | tăng cường vang | RIR thật và mô phỏng | Apache 2.0 | |
| Cảnh dựng bằng `pyroomacoustics` | `doa` `gsc` `bss` `ns`, đường mô phỏng board | không giới hạn | của dự án | vật liệu **có nhãn** cho mọi khối không gian (§4.4) |
| Tiếng tổng hợp bằng TTS trên máy tính (`srpipe/tts/`, §4.4) | **`wake` dương — nguồn chính**, cụm gần âm cho âm bản; dương, cụm gần âm và nửa lệnh của `command` (§3.12); **tiếng nguồn của `synth`** (§3.13) | không giới hạn, nhiều giọng | theo giấy phép mô hình TTS dùng, ghi ở `DU_LIEU.md` | **không bao giờ** vào tập thử |
| Thu qua chính board | tập thử của `wake` và `command`, âm bản gần âm; nhiễu phòng; tập học khi cần tiếng thật | vài người nói, ≥ 2 phòng (E11-T6) | của dự án, có phiếu đồng ý (§1.4) | nguồn **duy nhất** đúng miền thiết bị |
| Bản thu hai kênh của repo `tinyai-signal`, dự án trước của chủ dự án, trên cùng board B | bàn so làm sạch (§3.16) và thước của `bss` (§3.8), **không vào split nào** | 6 tệp, ~1,5 phút: hai người nói luân phiên, đè nhau, từng người một mình, giọng cùng loa nhạc, và đầu ra chuỗi lọc của dự án ấy | của chủ dự án; tiếng người, không vào git | chép tay một lần vào `raw/device/tinyai/`, manifest có sha256 |

**Sàng lọc trước mọi lần dùng** (`srpipe/core/screen.py`, luật ở `configs/common/screen.yaml`, `make screen`). Kho
công khai có mẩu hỏng: FPT có hàng trăm mẩu câm hoàn toàn mà vẫn kèm lời, và một mẩu như thế dạy mô hình gắn chữ vào
im lặng. Nên mỗi mẩu của mọi kho trong `raw/` được **đo một lần**, rồi **chấm theo luật** trước khi vào split, làm
giọng mẫu cho TTS hay làm nhiễu để trộn. `raw/` giữ nguyên; mẩu bị loại chỉ nằm trong danh sách loại, và mọi nơi
đọc kho bỏ qua nó. Đo là giải mã toàn bộ nên chạy một lần, chấm chỉ đọc số đo, nên đổi ngưỡng không phải đo lại.
Số đo mang hai dấu: dấu âm thanh (layout, tham số đo, mã giải mã và đo) và dấu lời (mã đọc lời ra âm tiết, cả `normalize`
và `lang_vi`). Chỉ dấu lời đổi thì số âm tiết và số mẩu lời bị từ chối tính lại từ lời của kho, không giải mã lại: `lang_vi`
đổi thường xuyên, mà đo lại hai kho 11 GB mất vài giờ.

**Câu dài cắt theo mốc từ** (`srpipe/core/spans.py`, `make spans NAME=<kho>`). Kho có câu dài hơn cửa sổ học (ViMD,
~19 s) khai layout `spans` ở `screen.yaml`: câu dài hơn `max_s` được căn từng từ bằng bộ căn của §3.11 (mục `align`
của `configs/common/tts.yaml`), rồi cắt ở khoảng lặng giữa hai từ dài ít nhất `min_gap_s` thành đoạn dài nhất trong
`max_s`, mỗi đoạn mang lời của chính các từ trong nó; câu ngắn hơn giữ nguyên, câu không căn được hay phần không có
khoảng lặng nào trong `max_s` thì bỏ. Mỗi đoạn được giải mã một lần thành FLAC 16 kHz một kênh (cắt ở tần số gốc rồi
đổi tần số, như bộ đọc đọc `<mục>@<đầu>-<cuối>`) ở `interim/spans/speech/<kho>/`, tên mục như mẩu của kho
(`speech/<kho>/…flac`), và bộ đọc mục tìm ở `raw/` rồi ở `interim/spans/`: parquet của ViMD nén chung âm thanh cả nhóm
~100 câu, đọc một câu phải giải nén cả nhóm, ~1 GB mỗi tiến trình, nên 12 tiến trình dựng làm máy 10 GB hết RAM.
Danh sách mục, người nói, lời nằm ở `interim/spans/<kho>.tsv`; `raw/` giữ nguyên.

Một mẩu bị loại theo luật đầu tiên nó phạm, xét từ trên xuống:

| Lý do loại | Khi nào | Áp cho |
|---|---|---|
| `decode` | không giải mã được, hoặc không có mẫu nào | mọi kho |
| `silent` | RMS cả mẩu dưới sàn | mọi kho |
| `text` | lời rỗng, hoặc `lang.normalize` từ chối một đoạn của lời | tiếng nói |
| `clipped` | tỉ lệ mẫu chạm trần vượt ngưỡng | tiếng nói |
| `noisy` | khung to (phân vị cao) chỉ hơn khung nhỏ (phân vị thấp) dưới một khoảng dB: tiếng chìm trong nhiễu | tiếng nói |
| `rate` | số âm tiết mỗi giây tiếng hoạt động nằm ngoài khoảng: lời không khớp tiếng | tiếng nói |
| `duplicate` | qua mọi luật trên nhưng PCM đã giải mã trùng một mẩu **giữ lại** đứng trước, theo thứ tự kho trong cấu hình | mọi kho |

Luật chỉ loại mẩu **hỏng rõ ràng**. Mẩu ồn vừa phải vẫn giữ, vì mô hình phải chịu được nhiễu. Ngưỡng của tiếng nói
đặt bằng **quét**: mỗi thước chia thành ô, bộ nghe kiểm của `srpipe/tts` nghe một mẫu rút ngẫu nhiên của mỗi ô, và một
mẩu là **không dùng được** khi nó nghe sai từ nửa số âm tiết của lời trở lên. Ô nào từ nửa số mẩu trở lên không dùng
được thì luật cắt tới ranh của ô ấy; thước nào không có ô như thế thì luật của nó tắt trong cấu hình. Nhiễu và RIR
không có lời để nghe, nên chỉ loại mẩu dưới một bước lượng tử 16 bit và mẩu trùng. Bảng quét ghi ở
`docs/measurements/data_screen.md`, số mẩu và số giờ bị loại theo từng lý do ghi ở `DU_LIEU.md`.

**Đường mô phỏng board** (`srpipe/scenes/device.py`, cấu hình `configs/scenes/device.yaml`) biến các mẩu tiếng sạch
của một file split thành đúng thứ bộ nhận dạng thấy trên máy:
1. Mỗi **phiên** là vài mẩu liên tiếp của file split trong một phòng của **kho phòng** `pyroomacoustics` dựng một lần
   (hoặc chập RIR thật của OpenSLR 28), lên dàn hai micro của `array.yaml`: nền phòng một mình vài giây, rồi từng câu
   cách một quãng nghỉ rút cho câu, từ nhịp nói lệnh đo trên board (1,2–2,5 s giữa hai câu ở Cửa 3) tới thưa hơn, để
   phần trước câu của mẫu học (bước 4) như cửa sổ trên board; người nói ở mức dB SPL tại 1 m rút cho phiên, một nguồn
   nhiễu điểm ở SNR rút cho phiên. Chuỗi
   chạy liền cả phiên, nên `ns`, `vad`, `agc` đã nghe phòng trước khi câu tới, như trên máy. `agc` chỉ đổi độ lợi khi
   có tiếng, nên trên máy nó vào một lệnh với độ lợi mà lời nói trước để lại; phiên mô phỏng vì thế bắt đầu `agc` ở
   một độ lợi rút cho phiên giữa 0 dB (máy vừa bật) và độ lợi lớn nhất (đã nghe giọng nhỏ trong phòng yên), mức lời
   nói nó ước khớp với độ lợi ấy, từ một dòng ngẫu nhiên riêng; câu đầu phiên gặp độ lợi bất kỳ, câu sau gặp độ lợi đã
   theo người nói. Bắt đầu ở 0 dB như máy vừa bật thì phiên toàn câu dài nối nhau cho `agc` gần đích ở hầu hết câu
   học, còn phiên lệnh thật chỉ +5…+7 dB (`measurements/command.md` §12). Nhánh nào khai `speeds`
   thì mỗi câu học được đọc ở một tốc độ rút cho câu, lấy mẫu lại như đổi tốc độ của Kaldi (nhịp và cao độ cùng đổi);
   tốc độ rút từ dòng ngẫu nhiên riêng, nên phòng, mức và nhiễu vẫn như bản dựng không đổi tốc độ.
2. Áp độ nhạy micro theo datasheet và chênh lệch giữa hai micro theo hiệu chuẩn của board (`calib/bal`, §3.4). Tiếng
   người nói qua thêm một **độ nghiêng phổ** rút cho phiên, dB mỗi octave trên 1 kHz, khoảng ở cấu hình, phủ đáp ứng
   của vỏ hộp và giọng mà phòng mô phỏng không có. Rồi cộng **nhiễu tự thân của micro** theo datasheet, độc lập ở hai
   kênh. Mục `microphone.floor` của cấu hình, khi có, thay nhiễu ấy bằng **nền thật của board**: một đoạn rút ngẫu nhiên
   từ các phiên nền thu bằng `capture` ở đúng `pcm_shift` sản phẩm, nhãn `probe` nên không vào tập chấm, cộng thẳng vào
   mẫu hai kênh nên giữ đúng phổ, mức và tương quan giữa hai micro. Nền ấy phải thu ở phòng yên thật, không máy tính hay
   quạt chạy gần board: các phiên nền thu đến nay có tiếng quạt máy tính, cao hơn nhiễu tự thân 13–27 dB dưới 2 kHz
   (`measurements/mic_array.md` §4), nên cấu hình chưa khai nền nào. Cuối cùng lượng tử `pcm_shift` (dịch phải rồi bão
   hoà, như `drv_audio`).
3. Chạy `srpipe.dsp.afe.chain` và log-mel của `srpipe.dsp.spec`. Đây là bản soi gương khớp firmware từng bit
   (§3.14), với đúng danh sách module sản phẩm. Cao độ, ở nhánh khai nó, tính liền cả phiên bằng một bộ dò không đặt
   lại, như `svc_listen` tính mỗi bước trên board (§3.11); mỗi mẫu lấy phần của nó. Ra `processed/<nhánh>/<tập>/`: đặc
   trưng, số của chuỗi (`vad`, mức, gain), cộng manifest sha256; PCM sạch của từng mẫu chỉ lưu ở nhánh đọc nó, `command`
   và `wake` thì không. Nhánh nào khai kiểu lưu cho tập học thì đặc trưng của `train` lưu theo kiểu ấy (float16 ở
   `command` và `wake`, đúng kiểu bộ nạp giữ lúc học); `val` và `test` luôn float32.
4. Cắt mẫu. `command` `ctc` và `rnnt` cắt theo **luật cửa sổ lệnh của board** (§5.4), bằng chính code Cửa 3 dùng,
   trên `vad` của **riêng tiếng người nói**: bộ dò `vad` của chuỗi chạy trên tiếng người nói ở micro 0, đã qua phòng,
   chưa cộng nhiễu, đưa về mức đích của `agc`. Các đoạn `vad` ấy thành câu theo `utterance` của
   `contracts/listen.yaml`; các mẩu nối với nhau qua một câu chung thành một nhóm; mỗi nhóm là một mẫu, mở
   `utterance.lead_s` trước bước `vad` đầu của nhóm, không lùi qua bước sau mẫu trước, kết ở bước ngay sau bước `vad`
   cuối của nhóm; nhãn là lời các mẩu của nhóm theo thứ tự. Không cắt lùi theo `window_s`, vì câu của kho dài hơn lệnh
   và nhãn cần cả câu. Mạng học từ bộ đệm rỗng ở đầu mẫu, như `svc_listen` bắt đầu mạng ở đầu cửa sổ. Mẫu học vì thế
   có phần trước câu, cao độ và điểm kết như cửa sổ board cắt khi `vad` nghe trọn tiếng; cắt theo mẩu cộng khoảng chừa
   cố định thì phần trước câu dài 0–1,5 s (trung vị 0,86 s) trong khi board luôn mở `utterance.lead_s`, và âm tiết đầu
   của lệnh phụ thuộc mạnh vào phần ấy (`measurements/command.md` §12). `vad` của chuỗi trên tín hiệu có nhiễu không
   dùng để cắt: nó đọc mức trước `agc`, nên với người nói nhỏ hay xa nó tắt khi tiếng chưa hết và cắt mất phần lời mà
   nhãn vẫn đòi; nhiễu giữ nó bật thì nối nhiều câu thành mẫu dài quá `train.max_s`; có mẩu nó không chạm tới (§12.6).
   Cửa 3 vẫn cắt trên `vad` của bản thu thật, đúng như board. `wake` và `kws` cắt theo mẩu cộng `session.pad_s` hai
   bên, hay khoảng chừa nhánh khai.

Phần thuần của đặc trưng lúc học vì thế trùng đặc trưng trên board, và với `command` cả cách cắt cửa sổ. Phần còn
khác là phòng thật, micro thật và giọng thật, và tập thu qua board đo đúng phần ấy. Chuỗi đổi (bật một module, chọn
đường không gian) thì sinh lại đặc trưng bằng một lệnh. Nhánh khai `pitch_source` (§3.11) thì ba chiều cao độ do bộ
dò ấy tính trên cả phiên. Khi chỉ cao độ đổi, `simulate.mel_from` cho bản dựng mới móc cứng log-mel, số của chuỗi và
danh sách mẫu của bản dựng cùng file split ở phiên bản ấy, rồi chỉ ghi cao độ mới: mô phỏng vẫn chạy lại cả phiên, và
log-mel tính lại phải trùng từng byte bản cũ, không thì bản dựng dừng. Ổ dữ liệu chỉ đủ chỗ cho hai bản dựng đầy đủ:
`command/v8` lấy log-mel của `command/v7`, cùng mục; `command/v9` dựng lại cả bản, vì log-mel của v7 tính trước
ADR-0020 không còn trùng chuỗi hôm nay.

Nhiễu của chính phòng dùng (TỔNG QUAN V5.3.2) thu bằng `test_apps/capture` (§4.5.7), không thu bằng
máy khác: đáp ứng của micro là một phần của miền dữ liệu.

### 1.3 Quy tắc chia dữ liệu

| Luật | Vì sao |
|---|---|
| Tách theo **người nói**: một người chỉ nằm ở một tập, trừ người dùng thật ở luật dưới | Cùng giọng ở cả train lẫn test thổi phồng mọi con số nhận dạng |
| Bản thu qua board tách theo **phiên** và **phòng**; tập thử có ít nhất một phòng không góp gì vào tập học (`train`, `val`, `calib`), trừ người dùng thật ở luật dưới | Vang và nhiễu nền của phòng là thứ mô hình học thuộc được |
| Bản thu qua board của **người dùng thật** được vào `train` để mô hình nghe đúng giọng người ấy, chỉ những phiên split giao cho `train`; phiên của Cửa 3 không bao giờ vào `train`, `val`, `calib`. Số Cửa 3 của mô hình đã học giọng ấy ghi kèm **"cùng người nói, cùng phòng, khác phiên"** và không thay số trên người chưa học (chủ repo 04/10) | Board của một nhà cần nghe đúng giọng chủ nhà, mà mô phỏng chưa phủ được cách đọc của từng người, như "tắt" của chủ repo (`measurements/command.md` §9) |
| Bản thu **không qua board** của người dùng thật (tai nghe, điện thoại) vào `train` của `command` qua Nhập kho (§10.9) và đường mô phỏng board, như mẩu kho (chủ repo 19/12). Bản thu nêu ở `split.core.held_out` không vào tập nào của split: chỉ dùng để chấm trước và sau khi học, số ghi kèm **"cùng người nói, cùng buổi"** | Lệnh cốt lõi của nhật ký thiếu dữ liệu (§3.12). Chia theo bản thu như các phiên bật tắt, không trộn lời của một bản vào hai bên: câu có từ hai bản trở lên giữ lại một bản. Có thế mới biết câu ấy tốt lên, vì Cửa 3 chỉ có 11 lời "chụp ảnh" và không có câu gọi việc nào |
| Mỗi con số trên tập thu qua board ghi kèm **số người nói và số phòng** | Tập thử chỉ có vài người; con số không kèm cỡ mẫu trông chắc hơn thực tế |
| Âm bản để đo báo nhầm của `wake`: **≥ 24 giờ**, không trùng nguồn học — phần kho công khai giữ riêng, qua đường mô phỏng board, cộng nền phòng thu qua board | Đo "≤ 1 lần mỗi giờ" trên một giờ âm bản là không đo gì cả |
| Split, giọng mẫu TTS và nhiễu để trộn chỉ lấy mẩu đã qua sàng lọc (§1.2) | Mẩu câm hay lệch lời dạy sai, và nằm trong tập thử thì chấm sai |
| Lệnh ghi ở `unseen` của `configs/models/command.yaml` là **lệnh chưa học** (E11-T13): mẩu nào có lời chứa nó thì bỏ khỏi `train`, `val`, `calib`, và TTS không đọc nó. Danh sách nay trống: "chụp ảnh", lệnh giữ ra từ E11-T13, vào học từ 19/12 vì nó là lệnh cốt lõi của nhật ký (chủ repo) | Phép thử "thêm lệnh không cần học lại" chỉ đo được trên lệnh mô hình chưa từng nghe; lệnh sản phẩm dùng hằng ngày thì cần học |
| Âm bản của `wake` không có mẩu nào lời chứa từ đánh thức | Một câu nói từ đánh thức gắn nhãn âm dạy mô hình bỏ qua chính nó, và nằm trong tập thử thì tính thành báo nhầm |
| Tập thử không lấy từ kho đã làm giọng mẫu cho TTS của cùng nhánh | Kho không có mã người nói thì không tách được người; giọng đã nhân bản vào tập học sẽ có mặt ở cả hai phía |
| Tiếng tổng hợp không vào tập thử | Nó đúng miền của TTS, không đúng miền của người thật |
| Giọng mẫu để TTS nhân bản chỉ lấy từ vật liệu học của split chính nhánh ấy: người nói nó giao cho tập học, hoặc kho chỉ vào tập học; mẩu nhân bản vào đúng vai của người được nhân bản | Nhân bản giọng của một người ở tập thử là đưa người đó vào tập học qua đường TTS; hai nhánh chia người nói khác nhau, nên người `train` của `wake` có thể là người `val` của `command` |
| Tập hiệu chuẩn int8 lấy từ vật liệu học (mô phỏng board, hoặc bản thu của tập học), không lấy mẩu hay người nói nào của tập thử | Tập thử không góp gì vào model, kể cả dải giá trị của lượng tử |
| `δ₁`, `δ₂` của `command` chọn trên `val_commands` của split (§3.12): mẩu người thật nói đúng lời từng lệnh đã học, lấy từ kho trích (§1.2) mà tập học không đọc, qua đường mô phỏng board như `val`, không bao giờ vào `train`; câu nguồn của mỗi mẩu (lời cả câu ở `clips.tsv`) cũng không vào `train` khi kho của nó nằm trong `split.corpora`, mọi câu cùng lời ấy của kho đều bỏ | Ngưỡng là một thông số của từng model như điểm dừng học: chọn trên dữ liệu không học, không thử, để Cửa 3 vẫn là phép đo độc lập |
| Mỗi split có `SPLIT.md` ghi luật, seed, sha256, commit ở `ml/data/splits/`; trừ split dẫn xuất `<gốc>+<mã>` mà bước `app-join` dựng từ dataset web (§10.9): không commit, `SPLIT.md` của nó ghi split gốc và sha256 manifest từng dataset, run ghi tên nó | Dựng lại được bằng một lệnh |
| So hai biến thể: cùng split, cùng seed, cùng số epoch | Khác một điều kiện là bảng vô nghĩa |
| Chọn mô hình bằng số **sau int8** trên **tập thu qua board** | Số FP32 trên tập công khai không nói gì về máy thật |

### 1.4 Giấy phép và dữ liệu cá nhân

Tiếng nói ghi được của một người là **dữ liệu cá nhân** (Nghị định 13/2023/NĐ-CP; Luật Bảo vệ dữ liệu
cá nhân 2025, hiệu lực 01/01/2026 🔬 kiểm điều khoản áp dụng ở E11-T2). Năm luật:

1. **Phiếu đồng ý trước khi thu.** Không có phiếu thì không thu, kể cả thu thử.
2. **Mã hoá người nói.** Tên thật chỉ nằm trong một bảng ngoài repo; mọi file dùng mã `spk_NNN`.
3. **Bản thu không vào git** (CLAUDE.md §6). Chỉ `ml/data/manifests/` và `ml/data/splits/` vào git (§4.4.1).
4. **Xoá được theo yêu cầu.** Mã người nói trỏ được tới mọi file của người đó, nên xoá là một lệnh.
5. **Chỉ hai nơi giữ bản thu và đặc trưng dựng từ chúng:** thư mục dữ liệu của máy phát triển (`SRPIPE_DATA_ROOT`,
   §4.4.1), và bản sao ở `/data/ext/esp-sr/data` của máy chủ huấn luyện trong công ty (CadPro ML, dự án âm thanh ESP_SR),
   nơi job chạy lệnh `make` của repo ở một commit đã chọn; chỉ thành viên dự án ấy được đọc (chủ repo 17/11). Dịch vụ
   ngoài công ty (Colab, Kaggle…) không giữ chúng. Xoá theo luật 4 là xoá ở cả hai nơi.

Embedding giọng và mẫu giọng của một người là **dữ liệu sinh trắc**, loại dữ liệu cá nhân nhạy cảm 🔬 (kiểm ở E11-T2).
Chỉ tính khi phiếu đồng ý của người ấy ghi mục đích nhận diện người nói; không bao giờ vào git, không lên máy chủ huấn
luyện; xoá cùng bản thu theo mã người nói. Embedding của khảo sát nằm ở `cache/`; mẫu giọng của đường máy chủ ở thư mục dữ liệu ngoài repo của host, của
đường chip trên flash của board (§3.17).

Giấy phép **lan sang mô hình**: model huấn luyện trên VIVOS mang ràng buộc phi thương mại của VIVOS.
`docs/DU_LIEU.md` ghi giấy phép của từng nguồn, và `contracts/models.lock.json` ghi model nào đã học
từ nguồn nào. Model `detect` mang giấy phép của dữ liệu server học. Ultralytics (AGPL-3.0) chỉ chạy trong dự án uv
riêng `ml/detect_ref/ultralytics/` để xuất ONNX, không vào `srpipe` (§3.18).

---

## 2. Phần cứng

### 2.1 Board

Dự án chạy trên **board B**, và mọi phép đo thu âm thật tới nay chạy trên nó. **Board C** (cuối mục này) là board của sản
phẩm kế tiếp: một micro, một camera.

| | |
|---|---|
| Module | ESP32-S3-WROOM-1, revision v0.1 |
| Flash / PSRAM | 16 MB / 8 MB (AP_3v3, octal) |
| Cầu nạp | CH340 (`1a86:7523`); Windows giữ cổng COM, WSL tới nó qua cầu RFC 2217 (dưới đây); console là **UART0** |
| MAC cơ sở | `34:85:18:8f:7a:70` → `deviceId` mặc định `sr-3485188f7a70` (§6.2) |
| Micro | **2 × INMP441, đã lắp**, chung một dây dữ liệu I2S; firmware dựng được cho board chỉ có một micro (§2.3) |
| Loa, ampli | **chưa lắp**. Mốc demo (§8) chỉ gửi kết quả lên server qua MQTT nên chưa cần; cần từ `aec` (E10) và `synth` (E12) |
| Camera | không; `detect` nhận ảnh qua mạng tới khi gắn camera (§3.18) |

**INMP441 dưới mốc SNR 1 dB.** Datasheet ghi SNR 61 dBA, độ nhạy −26 dBFS ở 94 dB SPL, ra 24 bit trong
khe 32 bit; hướng dẫn phần cứng của Espressif đặt mốc 62 dB cho chuỗi này (TỔNG QUAN V5.0). Chủ dự án
chốt dùng cặp đang lắp. SNR không sửa được bằng phần mềm, nên đây là **giới hạn đã biết**: E2-T4 đo SNR
thật của từng micro, E14-T8 đo tầm thu thật. Thay bằng ICS-43434 (cùng cách đấu, cùng chân chọn kênh,
SNR 65 dBA) chỉ xét lại nếu Cửa 2 hoặc Cửa 3 trượt vì tầm thu.

**Thêm ampli MAX98357A và loa 4 Ω 3 W khi tới E10**, vào hai chân dành sẵn ở §2.2, dùng chung BCLK và
WS với micro để tham chiếu đồng bộ mẫu (§2.4). Chưa lắp thì chuỗi chạy với định dạng `"MM"` và mọi khối
trừ `aec` và đường phát vẫn làm và đo được. Công tắc là `APP_SPEAKER_ENABLE` trong `Kconfig.projbuild`,
mặc định **n** cho tới E10: tắt thì `drv_audio` không mở chiều TX, và `svc_dialog` bỏ bước phát nhưng vẫn gửi sự kiện. Đường
phát (`q_speak`, `noi_task`, `svc_speak`) dựng theo `APP_SOUND_ENABLE`, tự bật khi có loa; board phát tiếng qua thứ khác loa, như
tai nghe của S31 (repo `esp-sr-s31`), bật nó mà không cần I2S chiều TX. Phương án có vòng lặp phần cứng (ESP32-S3-BOX-3 hay Korvo-2,
ES7210 lấy một kênh từ đầu ra DAC) chỉ xét lại nếu E10 chứng minh tham chiếu số không đủ.

**16 MB flash và 8 MB PSRAM là đủ**: bảng phân vùng §6.1 cần 16 MB, `command` và `synth` cần PSRAM.
Đổi lại, chân 33–37 bị PSRAM octal chiếm.

**WSL tới board qua cầu RFC 2217 chạy trên Windows, không qua usbipd.** Từ 11/10, mọi luồng dài từ board qua USB/IP
vào WSL đều rơi byte ở mọi baud: FIFO 32 byte của CH340 chỉ đỡ 2,8 ms ở 115 200 baud, ngắn hơn một vòng khứ hồi của
USB/IP, còn đọc thẳng cổng COM trên Windows thì nguyên vẹn (TASKS E11-T30). Vì vậy Windows giữ cổng COM, và
`host/src/srhost/bridge.py` chạy bằng Python của Windows, chỉ cần pyserial đặt cạnh nó. Mỗi lần có máy nối tới, cầu tìm
cổng COM theo mã USB của board (`1a86:7523` của board B) rồi mở, nên cắm board sang cổng USB khác vẫn chạy. RFC 2217 không giữ được nhịp DTR/RTS của
esptool, nên cầu bắt đầu chuỗi reset ấy rồi tự phát cả chuỗi với đúng nhịp, như `esp_rfc2217_server` của esptool.
`make board-attach` trả board khỏi usbipd nếu đang gắn, chép script cùng pyserial của `host/` sang thư mục tạm của
Windows, bật cầu trong phiên tmux `board-bridge` rồi chờ cổng TCP nghe; cầu đang chạy thì lệnh không làm gì. Cầu chỉ
nghe ở địa chỉ phía Windows của mạng NAT của WSL (gateway mặc định của WSL), cổng 4011, nên máy khác trong LAN không nạp
được board. Mọi đích make mặc định `PORT=rfc2217://<địa chỉ ấy>:4011?ign_set_control`: thiếu `ign_set_control` thì
client chờ cầu xác nhận từng lệnh DTR/RTS mà cầu đã nuốt, và mở cổng hết giờ. Mở cổng là reset chip. `make
board-detach` tắt cầu, trả cổng COM cho chương trình Windows.

**Nạp qua cầu chỉ tốn phần khác.** pyserial phía WSL coi mỗi lần đổi timeout đọc là đổi cấu hình cổng: nó gửi lại
baud, số bit, parity, stop bit sang cầu rồi ngủ ít nhất 50 ms chờ trả lời. esptool đổi timeout quanh từng lệnh, nên qua
cầu mỗi lệnh tốn 305 ms thay vì 3,9 ms, và mỗi lần gọi esptool phí chừng 30 s (`measurements/latency.md` §30).
Timeout đọc không phải thứ cầu áp được. Vì vậy mọi đích make chạm board (`BOARD_GOALS` của Makefile) đặt
`tools/board_link/` lên đầu `PYTHONPATH`. `sitecustomize.py` trong đó chạy trước mọi Python của đích ấy, kể cả esptool
mà `idf.py` và parttool gọi. Khi `serial.rfc2217` được nạp, nó giữ timeout ở phía WSL.

Mỗi lần nạp chỉ ghi ảnh nào khác bản đang trên flash: esptool `--skip-flashed` so MD5 từng ảnh.
- App pytest bật nó qua `firmware/conftest.py`; `ON_BOARD` nạp file này nhờ `--confcutdir`.
- `idf.py flash` bật nó qua `--extra-args`.
- `models_0` và `storage` của `make product` được ghi thẳng vào offset của phân vùng, không xoá trắng trước: ảnh model
  tự khai cỡ từng model (§6.3), còn ảnh `storage` dài đúng bằng phân vùng.

`idf.py` nạp ở `FLASH_BAUD` qua `ESPBAUD`, như pytest-embedded.

**Board C** là board của sản phẩm kế tiếp (ADR-0042). Số dưới đây đọc từ chip và eFuse ngày 04/11; kết quả kiểm từng khối ở
`measurements/board_c.md`. `make product BOARD=C` dựng và nạp bản của nó: chuỗi nghe của board một micro (§2.3), cộng ảnh
và ngoại vi của §3.19.

| | |
|---|---|
| Chip | ESP32-S3 QFN56, revision v0.2, thạch anh 40 MHz; mã nguồn của board gọi nó là `CAMERA_MODEL_ESP32S3_SmartEyesG_V3` |
| Flash / PSRAM | 16 MB quad, 3,3 V / 8 MB (AP_3v3), như board B, nên bảng phân vùng §6.1 và `sdkconfig.defaults.esp32s3` dùng nguyên |
| Cầu nạp | mạch USB-TTL CP2102 rời (`10c4:ea60`), console là **UART0**; DTR và RTS không reset được chip |
| Nguồn | có nguồn riêng, nên rút cáp USB không khởi động lại chip |
| Nút | một nút, ở GPIO 0 |
| MAC cơ sở | `30:ed:a0:1e:46:30` → `deviceId` mặc định `sr-30eda01e4630` (§6.2) |
| Micro | 1 × INMP441 ở **khe trái**; khe phải để nổi và ra rác, nên phải đọc một khe |
| Loa, ampli | MAX98357A, không có chân tắt ampli; phát được tiếng, `APP_SPEAKER_ENABLE` vẫn tắt |
| Camera | OV5640, SCCB ở 0x3C, cùng loại với repo face attendance |
| Khác | đèn LED chiếu sáng, GPS (NMEA 9600 baud), cảm biến hồng ngoại, thẻ SD, MPU-6500 ở 0x68, ADC bốn kênh họ ADS1x15 ở 0x48 |

**Nạp board C.** Dây nối không reset được chip. Vào ROM loader phải làm tay: giữ nút, tắt rồi bật nguồn board, giữ thêm chừng
2 s rồi thả; ROM in `boot:0x3 (DOWNLOAD(USB/UART0))`. Rút cáp USB không có tác dụng, vì board có nguồn riêng. Đặt cờ
`RTC_CNTL_FORCE_DOWNLOAD_BOOT` rồi `esp_restart` làm ROM báo lỗi và chip treo tới khi tắt nguồn, nên không vào loader bằng
phần mềm được.

`make product BOARD=C` chờ chip vào ROM loader rồi ghi mọi ảnh trong một lệnh esptool, vì stub để lại giữ baud nạp và lệnh
sau không nối được; cuối cùng reset bằng watchdog. Khi board đang chạy, lệnh console `restart` khởi động lại, và
`srhost.wifi.Console` gửi nó mỗi khi mở cổng. Cầu RFC 2217 cũng bật bằng `make board-attach`: không có `BOARD`, lệnh đọc
phần thiết bị đang cắm của `usbipd list` và chọn board có mạch nạp ở đó, CH340 của board B hay CP2102 của board C, rồi in tên
board ấy. Cắm cả hai thì lệnh dừng và đòi `BOARD=B` hay `BOARD=C`; không thấy cái nào thì chạy như board B, và cầu báo thiếu
board sau 10 s. Cầu đang phục vụ board kia thì `make board-detach` trước.

### 2.2 Bảng chân

Chân GPIO khai ở **đúng hai chỗ**: bảng này và `firmware/components/bsp_board/include/app_config.h`,
sửa cùng một commit (CLAUDE.md §1.3). Ngay dưới các chân, `APP_PINS` của chính file ấy gọi tên từng chân một lần nữa để
board báo bảng chân và linh kiện của nó trong `up/hardware` (§10.6, Phần cứng của board); thêm chân là thêm cả dòng ở đó.

| Chức năng | GPIO | Trạng thái | Ghi chú |
|---|---|---|---|
| I2S0 BCLK (SCK) | **19** | đã lắp | chung cho RX và TX: đây là thứ làm tham chiếu đồng bộ mẫu (§2.4). **Trùng USB D−** |
| I2S0 WS (LRCL) | **20** | đã lắp | chung cho RX và TX. **Trùng USB D+** |
| I2S0 DIN (SD) — hai micro chung dây | **16** | đã lắp | micro nối L/R xuống GND ra khe trái, lên VDD ra khe phải; micro nào là `ch0` xác nhận ở E2-T7 |
| I2S0 DOUT → MAX98357A DIN | 17 | dành sẵn, lắp ở E10 🔬 | chân trống, cạnh GPIO 16; không nối gì khác vào |
| MAX98357A SD — tắt ampli | 18 | dành sẵn, lắp ở E10 🔬 | kéo xuống là ampli im và bớt dòng tĩnh |
| LED trạng thái và riêng tư | 21 | đề xuất 🔬 | nếu board có sẵn LED thì dùng chân của nó; sáng khi luồng tiếng đang mở (§7.5) |
| Nút | 0 | có sẵn | nút BOOT, chỉ đọc sau khi đã khởi động |
| Console | 43 / 44 | có sẵn | UART0 qua CH340 |

| Chân cấm | Vì sao |
|---|---|
| 3, 45, 46 | chân strapping |
| 26–32 | flash SPI |
| 33–37 | PSRAM octal |
| 43, 44 | console UART0 — đường nạp và log duy nhất của board này |

**GPIO 19 và 20 là hai chân USB của USB-Serial-JTAG trong chip, và ở board này chúng mang I2S.** Ba
hệ quả, cả ba phải nằm trong cấu hình chứ không nằm trong trí nhớ người dựng:

1. Console chỉ được là UART0: `CONFIG_ESP_CONSOLE_UART_DEFAULT=y`.
2. **Tắt console phụ**: `CONFIG_ESP_CONSOLE_SECONDARY_NONE=y`. IDF bật sẵn console phụ USB-Serial-JTAG
   trên ESP32-S3; để nguyên thì bộ USB tranh hai chân này với I2S.
3. Không gỡ lỗi JTAG qua USB được. Gỡ lỗi bằng log UART, core dump và GDB stub qua UART.

`bsp_board` kiểm lúc biên dịch: bật console USB-Serial-JTAG thì dừng dịch với một thông báo rõ, ở cả hai board.

**Khe I2S của RX là 32 bit × 2**: micro I2S số ra 24 bit trong khe 32 bit và cần 64 BCLK mỗi chu kỳ
WS. TX dùng chung BCLK và WS nên **cũng phải là khe 32 bit × 2**: `drv_audio` ghi mẫu phát dạng
`int32` trái phải, MAX98357A nhận được. Đổi một bên là đổi cả hai.

**Bảng chân của board C** (§2.1) do chủ repo đưa ngày 04/11, chép từ mã nguồn của board. `app_config.h` khai nó dưới
`CONFIG_APP_BOARD_C`, Kconfig chọn trong `firmware/main/Kconfig.projbuild`, và mọi khối đã chạy trên board
(`measurements/board_c.md`).

| Chức năng | GPIO | Ghi chú |
|---|---|---|
| I2S0 BCLK, WS | 9, **3** | chung cho micro và ampli, như board B. 3 là chân strapping: nó chỉ chọn nguồn JTAG khi eFuse `STRAP_JTAG_SEL` bật, mà eFuse này của board đang tắt |
| I2S0 DIN (INMP441) | 48 | cần mức 3,3 V: eFuse đặt VDD_SPI 3,3 V |
| I2S0 DOUT (MAX98357A) | 14 | |
| Camera XCLK, PCLK | 18, 15 | |
| Camera VSYNC, HREF | 40, 41 | |
| Camera SCCB: SIOD, SIOC | 38, 39 | bus riêng, không chung với I2C dưới |
| Camera D0–D7 (`Y2`–`Y9`) | 6, 4, **46**, 5, 7, 16, 17, 8 | 46 là chân strapping, cùng GPIO 0 chọn chế độ khởi động; camera lắp sẵn mà board vẫn vào được chế độ nạp |
| Camera PWDN, RESET | không nối | không tắt hay reset được sensor bằng chân |
| Thẻ SD: CLK, MISO, MOSI, CS | 12, 13, 11, 10 | |
| I2C: SDA, SCL | 1, 2 | có điện trở kéo lên; MPU-6500 ở 0x68 (`WHO_AM_I` 0x70), ADC bốn kênh họ ADS1x15 ở 0x48 (đúng ba thanh ghi lúc reset) |
| Đèn LED chiếu sáng | 42 | `APP_LED_GPIO`: board không có LED trạng thái, nên đèn này sáng khi luồng tiếng đang mở |
| GPS, NMEA 9600 baud | 20 | chân RX của UART. **Trùng USB D+** |
| Cảm biến hồng ngoại, tích cực mức thấp | 19 | **Trùng USB D−** |
| Nút | 0 | strapping, chỉ đọc sau khi đã khởi động |
| Console | 43 / 44 | UART0 qua USB-TTL |

Chân 3 và 46 nằm trong bảng chân cấm của board B, nhưng ở board C chúng đã đi dây cố định. Chân còn trống: 21, 45, 47; 45
là strapping. GPIO 19 và 20 cũng mang tín hiệu khác nên ba hệ quả về USB-Serial-JTAG ở trên giữ nguyên, và
`sdkconfig.defaults.esp32s3` đã đặt console UART0, tắt console phụ.

Board C không có chân tắt ampli: `APP_AMP_SD_GPIO` không khai, và GPIO 18 ở đây là XCLK. Ampli luôn thức và nhận BCLK, WS
của micro, nên `bsp_board` giữ GPIO 14 ở mức thấp khi chưa có đường phát; dây ấy thả nổi thì loa rè.

### 2.3 Dàn micro

**Khoảng cách của dàn đã lắp là số phải đo, không phải số được chọn** (E2-T3, thước kẹp, giữa tâm hai
lỗ âm). Nó đi vào `contracts/array.yaml` và từ đó vào `doa`, `gsc`, `bss` và bộ dựng cảnh. Bảng dưới
cho biết hai đầu của dải 4–6,5 cm trong hướng dẫn của Espressif mua được gì:

| | 4 cm | **4,5 cm — board B (E2-T3)** | 6,5 cm |
|---|---|---|---|
| Trễ lớn nhất giữa hai kênh ở 16 kHz | ±1,87 mẫu | **±2,10 mẫu** | ±3,03 mẫu |
| Tần số bắt đầu gập vòng pha, c / 2d | 4,29 kHz | **3,81 kHz** | 2,64 kHz |
| Tính hướng của chùm cố định dưới 1 kHz | gần như không có | gần như không có | gần như không có, nhưng hơn |

Board B đo bằng thước được khoảng **4,5 cm** giữa tâm hai lỗ âm, và bằng tiếng **44,4 mm** (E2-T4: vỗ tay ở hai đầu
dàn, khoảng cách là nửa hiệu hai trễ trung vị, nên lệch giờ tĩnh giữa hai kênh tự triệt). Hai số khớp trong sai số đo,
`array.yaml` giữ 0,045 m. Số nằm trong dải, nên dàn giữ nguyên.

Khoảng cách đo ra nằm ngoài 4–6,5 cm thì ghi thành một dòng ở `docs/measurements/mic_array.md` kèm hệ
quả cho `doa`, và **chỉ gắn lại dàn** nếu Cửa 1 trượt vì nó. Gắn lại thì chọn 6,5 cm: độ phân giải
hướng không mua lại được bằng phần mềm, còn GCC-PHAT vẫn đọc được tín hiệu băng rộng khi một phần dải
bị gập (§3.6).

Bốn chỉ tiêu phải đo và mốc chấm là của TỔNG QUAN V5.0 (khoảng cách, chênh độ nhạy ≤ 3 dB, chênh pha
≤ 10°, SNR ≥ 62 dB). Chênh pha **tĩnh** bù được bằng `balance` (§3.4); mốc 10° vẫn giữ làm tiêu chí
chọn cặp micro vì phần pha trôi theo nhiệt độ và tuổi linh kiện thì không bù được.

**Quy ước kênh và dấu** (TỔNG QUAN V5.0.3), đã xác nhận trên board B ở E2-T7 (vỗ tay đầu `ch1` cho `τ` +1,89 mẫu, đầu `ch0` cho −2,25 mẫu):

| Mục | Quy ước |
|---|---|
| `ch0` | micro khe trái, là kênh chuẩn pha và kênh ra của mọi phép bù |
| `ch1` | micro khe phải |
| `ref` | kênh sau các micro khi có AEC: bản sao luồng phát (§2.4) |
| `mic` | micro duy nhất của board một micro, ở khe mà `APP_MIC_SLOT` chọn |
| Trễ | `τ = t₀ − t₁`, giây; dương khi âm tới `ch1` trước |
| Góc | `θ = arccos(c·τ / d)`: **0° là phía `ch1`**, 90° là chính diện, 180° là phía `ch0` |
| Trước và sau | dàn thẳng hai micro **không phân biệt được** nguồn đằng trước với nguồn đối xứng đằng sau; góc ra chỉ trong 0–180° |

Đặt loa: cách dàn micro xa nhất có thể và **trên đường trung trực** của hai micro, để vọng trực tiếp
tới hai kênh cùng lúc và cùng mức.

**Một micro là một cấu hình build** (ADR-0042). Sản phẩm kế tiếp có một micro và một camera. Kconfig `APP_MIC_COUNT`
(1 hay 2, mặc định 2) và `APP_MIC_SLOT` (trái hay phải) nằm trong `firmware/main/Kconfig.projbuild`. Một micro thì:
- `drv_audio` đọc I2S mono ở khe ấy;
- `svc_front` cho `dsp_afe` định dạng `"M"`, hay `"MR"` khi có tham chiếu;
- chuỗi bỏ `balance`, `doa` và trộn trần (§3.2), nên khung ra luôn có `doa_deg` −1;
- `gsc` và `bss` không dựng được;
- luồng tiếng thô dùng mode `mic` và `mic_clean` (§7.4).

`firmware/sdkconfig.mic1` chọn một micro ở khe phải, tức `ch1` của board B. `make product MICS=1` nạp bản ấy để thử trên
board B. `firmware/sdkconfig.board_c` chọn khe trái, tức micro của board C. Model không đổi. Trên các phiên của board B, chỉ dùng micro tốt thì `wake` không đổi và lệnh mất 1 điểm
(`mic_array.md` §5). Micro của board C phải đo lại 🔬.

### 2.4 Đường tham chiếu cho khử vọng

**Một bộ I2S song công, RX và TX chung xung nhịp.** Mẫu phát và mẫu thu đi theo cùng BCLK nên lệch
nhau một **hằng số** — độ sâu hàng DMA cộng trễ của ampli — chứ không trôi. Ba hệ quả:

1. **Phát và thu cùng 16 kHz.** Mọi tiếng phát ra, kể cả của `synth`, phải ở 16 kHz (§3.13).
2. **TX không bao giờ dừng.** Lúc im, TX phát số 0 (`auto_clear` của driver I2S). Dừng TX là mất mốc
   căn giữa hai luồng, và mọi hệ số AEC đã học thành rác.
3. **Trễ khối đo một lần** bằng tiếng quét tần lúc hiệu chuẩn (E2-T9), lưu NVS `calib/aec_delay`
   (§6.2). AEC vẫn tự dò phần dư.

Hằng số ấy chỉ giữ được khi mỗi bước ghi đúng một khối TX. `thu_task` đứng quá một bước, như lúc xoá sector khi ghi flash, thì đọc
dồn các khối RX đã chờ; ghi TX theo từng khối dồn sẽ đẩy trễ lên 16 ms mỗi khối và giữ nguyên tới lần đứng sau
(`measurements/board_c.md` §6). Vì thế khối RX đọc cách khối trước dưới nửa bước không ghi TX: kênh tham chiếu của khung ấy là 0, mẫu
chờ phát dời sang bước sau. Hàng TX của driver đầy lại trong lúc đứng, nên bỏ như vậy đưa trễ về đúng mức cũ.

Giới hạn: tham chiếu là **số** gửi đi, không chứa méo phi tuyến của ampli và loa nhỏ khi mở to. Phần
méo ấy thành vọng dư mà bộ lọc tuyến tính không trừ được; `aec` phải có tầng khử vọng dư (§3.5), và âm
lượng tối đa đặt ở mức loa còn tuyến tính, đo ở E10.

Board có vòng lặp phần cứng (§2.1) lấy tham chiếu analog từ đầu ra DAC nên chứa cả méo của đường phát;
khung dữ liệu vào `dsp_afe` vẫn là `"MMR"`, nên đổi board không đổi hợp đồng.

### 2.5 Datasheet

PDF không vào git. `hardware/datasheets/INDEX.md` giữ tên file ↔ URL ↔ sha256, đúng khuôn của repo
face attendance.

| Linh kiện | Tài liệu |
|---|---|
| ESP32-S3 | Datasheet, Technical Reference Manual (chương I2S, GDMA, USB-Serial-JTAG, bộ nhớ) |
| ESP32-S3-WROOM-1 | Datasheet module (bản N16R8) |
| INMP441 | Datasheet TDK InvenSense — micro đang lắp |
| ICS-43434 | Datasheet TDK InvenSense — phương án thay nếu tầm thu trượt cửa |
| MAX98357A | Datasheet Analog Devices |
| CH340 | Datasheet WCH |
| Dàn micro | Hướng dẫn thiết kế micro cho ESP-SR (Espressif) |

---
## 3. Thuật toán

TỔNG QUAN §3 giữ bậc thang của từng khối và lý do chọn nấc. Mục này là **bản chốt**: thuật toán,
tham số khởi đầu, chi phí ước, thước đo. Mỗi khối ghi rõ nó là **thuật toán thuần** hay **mô hình
học**, vì hai loại nằm ở hai component khác nhau (§4.5.4) và kiểm bằng hai cách khác nhau (§3.14).

### 3.1 Lưới thời gian chung

Mọi khối đọc cùng một lưới. Đổi lưới là đổi hợp đồng: sửa `contracts/grid.yaml`, sinh lại header và
hằng số Python, sinh lại toàn bộ golden, sửa mục này — **trong cùng một commit** (CLAUDE.md §1.3).

| Tham số | Giá trị | Vì sao |
|---|---|---|
| Tần số lấy mẫu | 16 000 Hz | băng tiếng nói tới 8 kHz; mọi mô hình huấn luyện ở đây; phát và thu cùng tần số (§2.4) |
| Mẫu vào `dsp_afe` | `int16`, xen kẽ kênh | dạng `drv_audio` giao, khỏi một lần chép |
| Khung (bước) | **256 mẫu = 16 ms** | luỹ thừa 2 cho FFT của `dsp_spec`; khớp đúng khối 256 của AEC MDF (§3.5) |
| Cửa sổ và FFT | **512 mẫu = 32 ms**, căn Hann tuần hoàn cho cả phân tích lẫn tổng hợp | chồng 50%; tích hai cửa sổ là Hann, cộng dồn bằng hằng, nên không xử lý gì thì dựng lại đúng sóng gốc |
| Số vạch | 257, cách nhau 31,25 Hz | |
| Nhịp khung | 62,5 khung/s | mọi hằng số làm trơn lấy từ bài báo phải quy đổi theo nhịp này |
| Trễ thuật toán của STFT | một cửa sổ, 32 ms 🔬 xác nhận ở E6-T4 | |

**Vì sao không 10 ms như RNNoise và phần lớn bài báo.** 160 mẫu không phải luỹ thừa 2, mà FFT của `dsp_spec` chỉ
nhận luỹ thừa 2. Đệm 320 lên 512 thì phần tổng hợp không còn cộng dồn bằng hằng.

**Hằng số thời gian khai bằng giây, quy ra hệ số lúc khởi tạo.** Cấu hình ghi `tau_s`, code tính
`alpha = exp(−hop / (tau_s · fs))`. Viết thẳng `alpha = 0.98` là gắn chết hành vi vào một nhịp khung:
đổi lưới thì mọi bộ làm trơn chậm đi hoặc nhanh lên mà không ai thấy.

**Chi phí STFT, đo ở E6-T8** (`latency.md` §23, ADR-0020). Mỗi khung hai phân tích và một tổng hợp. Kconfig
`DSP_SPEC_FFT_BACKEND` chọn FFT thực của `dsp_spec`: mặc định là bản cơ số 4 viết tay, khớp bản soi gương từng bit
(§3.14); ở `-O2` trên board B, phân tích một bước mất 142 µs, tổng hợp 158 µs → **442 µs mỗi khung, ~2,8% một nhân**.
Bản kia là `dl_fft` (bản 0.7.0 đo cùng ngày 451 µs; sản phẩm giờ kéo 0.8.0 theo `esp-dl`), giữ để so. FFT `int16` nhanh gấp tám nhưng SNR chỉ ~58 dB ở 512 điểm,
không đủ cho AEC và NS, nên không dùng.

### 3.2 Chuỗi đã chốt

```mermaid
flowchart TB
    A["<b>thu</b> · drv_audio<br/>I2S song công, 16 kHz<br/>ch0 ch1 + ref"] --> B
    B["<b>hpf</b> · mỗi micro<br/>biquad 80 Hz"] --> C
    C["<b>aec</b> · mỗi micro<br/>MDF khối 256 + khử vọng dư"] --> D
    D["<b>stft</b> · mỗi micro<br/>512 / 256, căn Hann"] --> E
    E["<b>balance</b><br/>hệ số phức mỗi vạch cho ch1"] --> F
    F["<b>doa</b><br/>GCC-PHAT, dò lưới góc"] --> G
    E --> G
    G{"Kconfig<br/>DSP_AFE_SPATIAL"} -->|"gsc"| H1["<b>gsc</b><br/>lái theo DOA"]
    G -->|"bss"| H2["<b>bss</b><br/>cổng hướng theo ghế"]
    G -->|"none"| H3["<b>trộn trần</b><br/>trung bình hai kênh"]
    H1 --> I
    H2 --> I
    H3 --> I
    I["<b>khe ns</b><br/>OM-LSA + IMCRA (dsp_afe)<br/>hoặc một mạng của ai_engine:<br/>RNNoise-16k hay NSNet-16k"] --> J
    J["<b>istft</b>"] --> K
    K["<b>vad</b><br/>GMM sáu dải"] --> L
    L["<b>agc</b><br/>hai tầng, chỉ thích nghi khi vad = 1"] --> M
    M["đệm khung sạch → nhân 0"] --> N
    N["<b>mel</b> · dsp_spec<br/>log-mel 80 dải"] --> O
    O["<b>wake</b> · ai_engine"] -->|"thức"| P
    P["<b>command</b> · ai_engine<br/>DS-CNN (kws) hoặc CTC có ràng buộc (ctc)"] --> Q
    Q["<b>svc_dialog</b>"] --> R
    R["<b>synth</b> · ai_engine<br/>hoặc ghép mẩu · svc_speak"] -->|"PCM 16 kHz"| A
    L -.->|"số liệu"| S["<b>svc_report</b><br/>MQTT, TCP"]
    P -.-> S
```

Sáu chỗ khoá cứng của TỔNG QUAN §2.2 vẫn đúng. Ba chỗ đổi, đã ghi ở §0.2: `balance` sang sau STFT,
`vad` lên trước `agc`, `ns` thành một **khe** nhận sàn hay một bản mạng.

**Board một micro** (§2.3) chạy cùng chuỗi, chỉ bỏ ba khối cần một cặp micro: `balance`, `doa` và trộn trần. Phổ của
micro đi thẳng vào khe `ns`. Nếu hai micro thu cùng một tín hiệu và không có `balance`, chuỗi hai micro cho cùng tiếng
sạch, từng bit.

**Khe `ns` là cách giữ `dsp_afe` không biết mô hình học tồn tại.** `dsp_afe` khai một bảng hàm
`dsp_afe_ns_ops_t` (cỡ trạng thái, khởi tạo, đặt lại, xử lý một khung phổ phức ra gain 257 vạch). Bản OM-LSA nằm
ngay trong `dsp_afe` và tự tính công suất từ phổ; các mạng, RNNoise-16k ở `ai_engine/src/ns_rnnoise/`, NSNet-16k ở
`ai_engine/src/ns_nsnet/`, GTCRN ở `ai_engine/src/ns_gtcrn/` và UL-UNAS ở `ai_engine/src/ns_ulunas/`, mỗi bản phơi ra đúng bảng hàm ấy qua
`ai_engine_ns_ops()`; `svc_front` cắm sàn hay mạng đã dựng theo NVS `afe/ns_engine`, lúc khởi tạo và khi giá trị ấy
đổi, theo luật của §3.9. Hướng phụ thuộc vẫn đi xuống, và `dsp_afe` vẫn dịch
được trên máy tính mà không kéo theo esp-dl.

### 3.3 Bảng chốt từng khối

| Khối | Loại | Chỗ nằm | Thuật toán chốt | Tham số khởi đầu | Chi phí ước mỗi khung 🔬 | Cửa |
|---|---|---|---|---|---|---|
| `fft` `window` `stft` | thuần | `dsp_spec` | FFT thực viết tay cơ số 4, khớp bản soi gương từng bit; `dl_fft` chọn được bằng Kconfig (ADR-0020); căn Hann, chồng 50% | §3.1 | **442 µs đo** cả chuỗi | E6-T4, E6-T8 |
| `mel` | thuần | `dsp_spec` | log-mel với log float32 của module, MFCC giữ làm đối chiếu | 80 dải, 20–7 600 Hz | **~230 µs đo** (STFT một kênh 142, log-mel 80 dải 87,5; `budget.md`) | E6-T5, E6-T8 |
| `pitch` | thuần | `dsp_spec` | bộ dò cao độ của Kaldi chạy dòng, ngoài đường nghe từ 29/10 (§3.11 bước 3.5): NCCF ở 4 kHz, Viterbi, ra độ hữu thanh + log F0 trừ trung bình + delta (§3.11) | 50–400 Hz | **1,98 ms đo** mỗi bước ở nhân 0, vùng làm việc trong PSRAM (`measurements/pitch.md`); dựng cho `command` (ADR-0010) | E11-T8 |
| `swift_front` `swift_dims` | thuần | `dsp_spec` | front end của SwiftF0: ba STFT 512, 1 024, 2 048 bước 256 thành 128 dải theo bảng `FRONT`; ba chiều cao độ thang Kaldi, nhìn sau 0,4 s (§3.11) | `contracts/listen.yaml` mục `pitch` | **2 367 + 44 µs đo** mỗi bước, nhân 0 (`budget.md`) | E11-T37 |
| `silero_front` | thuần | `dsp_spec` | front end của mạng `vad`: mỗi lượt 512 mẫu sau 64 mẫu ngữ cảnh, đệm phản xạ 64, bốn khung 256 điểm bước 128 dưới cửa sổ của model ghim (Hann tuần hoàn), độ lớn 129 vạch (§3.10) | cửa sổ lấy từ ONNX ghim | **~0,4 ms đo** một lượt 32 ms trên board C, 202,5 µs trung bình mỗi bước (`measurements/budget.md`) | E9-T14 |
| `pitch` mạng | **mô hình** | `ai_engine/src/pitch/` | CNN 2-D của SwiftF0 int8, chạy dòng 16 khung mỗi lượt (§3.11) | 25 949 tham số | **1 913 µs đo** mỗi bước (`pitch.md` §7.4) | E11-T37 |
| `vad` mạng | **mô hình** | `ai_engine/src/vad_silero/`, bản dò `ai-unit-vad`; cắt câu ở `nhan_task` (§3.10) | Silero VAD 6.3 sau STFT, một lượt 32 ms, trạng thái LSTM 128 (§3.10) | 243 585 tham số (309 633 kể cả STFT) | **3,7 ms đo** một lượt 32 ms trên board C ở hàng deploy `lstm_enc0` bảng bước 16 với `LstmCell`, 3 710 µs trung bình (`measurements/afe/vad.md` §11), 355 KB `.espdl`; mốc: VADNet 1 163 µs mỗi bước | E9-T14 |
| `speaker` | **mô hình** + thuần | `ai_engine/src/speaker/` | ReDimNet2 b0, hay b3 đổi bằng `make product SPEAKER=`, int8; AS-norm trên nhóm chuẩn (§3.17) | embedding 192 chiều | **504 ms đo** mỗi lệnh với b0, nhân 0 (`latency.md` §32) | E11-T26 |
| `detect` | **mô hình** + thuần | `ai_engine/src/detect/` | YOLO26n int8, S 512, 80 lớp, op riêng của §3.18 | | **1 839 ms đo** mỗi ảnh, nhân 0 (`detect.md` §8) | E15-T5 |
| `hpf` | thuần | `dsp_afe` | IIR bậc hai Butterworth, dạng II chuyển vị viết tay (ADR-0004) | 80 Hz | ~41 µs hai kênh | E7-T1 |
| `balance` | thuần | `dsp_afe` | nhân hệ số phức hiệu chuẩn mỗi vạch cho `ch1`, vòng viết tay (ADR-0005) | từ NVS `calib/bal` | ~18 µs | E7-T2 |
| `aec` | thuần | `dsp_afe` | MDF chồng-lưu, bước học tự chỉnh, khử vọng dư | 8 phân đoạn × 256 = 128 ms đuôi | ~1,3 ms hai micro | E10-T4 |
| `doa` | thuần | `dsp_afe` | GCC-PHAT trên phổ chéo đã làm trơn, dò lưới 2°, xoay pha dồn viết tay (ADR-0008) | dải 2–8 kHz | **641 µs đo** ở bước dò, 22 µs các bước khác | E8-T1 |
| `gsc` | thuần | `dsp_afe` | chùm trễ và cộng, ma trận chặn, NLMS rò có điều khiển thích nghi, vòng viết tay | μ 0,05, rò 1e-4, trần 16 | **141 µs đo**; 485 µs ở bước đổi góc lái | E8-T2 |
| `bss` | thuần | `dsp_afe` | cổng hướng theo ghế trên góc của `doa`: FIXED ranh giới 90°, LEARN dò đỉnh của mật độ độ trễ (theo `micarray` của `tinyai-signal`) | độ dốc 20 mỗi mẫu trễ, tối đa 2 ghế | **25 µs đo** chia ở chính diện; LEARN 86 µs, đỉnh 256 µs; `vad` thứ hai thêm 138 µs | E8-T3 |
| `ns` sàn | thuần | `dsp_afe` | OM-LSA + IMCRA | gain sàn −12 dB | **1,69 ms đo** (đỉnh 1,88); FPU của S3 tốn 4–6 chu kỳ mỗi lệnh float, không chạy chồng | E9-T1 |
| `ns` mạng `rnnoise` | **mô hình** | `ai_engine/src/ns_rnnoise/` | RNNoise-16k: RNNoise dựng lại cho 16 kHz | 18–22 dải | 4,8 ms int8 đo trên board B (E9-T10) | E9-T12 |
| `ns` mạng `nsnet` | **mô hình** | `ai_engine/src/ns_nsnet/` | NSNet-16k: mạng theo vạch họ NSNet2, một gain sigmoid mỗi vạch | 256 vạch, GRU 2 × 144 (cỡ L) | 5,1 ms int8 đo trên board B (E9-T10), hơn `nsnet2` của ESP-SR 21%; chủ repo chọn L (ADR-0014) | E9-T12 |
| `ns` mạng `gtcrn` | **mô hình** | `ai_engine/src/ns_gtcrn/` | GTCRN học sẵn trên DNS3, C float32 viết tay (ADR-0047) | 257 vạch phức, 33 dải trong mạng | **9,9 ms đo** mỗi bước trên board B, trạng thái ở RAM trong, 11,4 ms ở PSRAM (`measurements/afe/ns.md` §10.9); vừa nhịp chuỗi thật của board B (§10.10); bản dựng S3 mang nó (ADR-0049) | E9-T16 |
| `ns` mạng `ulunas` | **mô hình** | `ai_engine/src/ns_ulunas/` | UL-UNAS học sẵn trên DNS3, C float32 viết tay (ADR-0048) | 257 vạch, 33 dải trong mạng | **19,9 ms đo** mỗi bước trên board B, trạng thái ở RAM trong, 23,2 ms ở PSRAM (`measurements/afe/ns.md` §10.9); không vừa nhịp S3, mạng của S31 (ADR-0049) | E9-T20 |
| `vad` | thuần | `dsp_afe` | GMM sáu dải kiểu WebRTC, kéo dài 240 ms | bảng WebRTC ở `contracts/afe.yaml` | ~140 µs | E7-T3 |
| `agc` | thuần | `dsp_afe` | hai tầng: chậm theo mức nói, nhanh chặn đỉnh nhìn trước 4 ms | đích −26 dBFS | ~260 µs, ~340 µs khi chặn mọi mẫu | E7-T4 |
| `wake` | **mô hình** | `ai_engine/src/wake/` | TCN giãn nở nhân quả int8, chạy dòng 8 khung mỗi lượt | trường nhìn ~2 s | **288 µs đo** mỗi khung, 80 dải, 64 kênh, trọng số ngẫu nhiên (`measurements/latency.md` §8) | E11-T11 |
| `normalize` `g2p` `lexicon` | thuần | `lang_vi` | luật chính tả → đơn vị, sinh biến thể phương ngữ | `contracts/lang_vi.yaml` | chỉ lúc nạp bộ lệnh: **1,18 ms đo** mỗi lệnh, ba vùng | E11-T4 |
| `command` `kws` | **mô hình** + thuần | `ai_engine/src/command_kws/` | DS-CNN phân lớp các lệnh đã học + `other` + `silence` trên một cửa sổ mỗi câu; từ chối theo lớp thắng, xác suất và khoảng cách nhất–nhì (ADR-0012) | cửa sổ 94 bước log-mel 80 + 3 chiều cao độ; cỡ S, M, L ở cấu hình | S **41,9 ms đo** ở 40 dải một lần mỗi câu (22 triệu MAC; M 277 ms, L 2,03 s, `measurements/latency.md` §10); `step` chỉ chép khung, còn `pitch` tốn ~2 ms mỗi bước trên nhân 0 (`measurements/pitch.md`) | E11-T17 |
| `command` `ctc` | **mô hình** + thuần | `ai_engine/src/command_ctc/` | encoder kiểu MultiNet7 + CTC (ADR-0013), chấm có ràng buộc từng lệnh, từ chối theo khoảng cách với vòng tự do | | 11–18 ms mỗi 32 ms, **chỉ trong cửa sổ lệnh**; chấm dần theo khối, sau bước chốt còn phần kết **1,5 ms đo** với bộ lệnh mặc định, 1,8 ms với 64 lệnh (§3.12) | E11-T13 |
| `command` `rnnt` | **mô hình** + thuần | `ai_engine/src/command_rnnt/` | encoder của `ctc` + mạng dự đoán và bộ nối kiểu MultiNet7 (ADR-0016), chấm chính xác mọi lệnh trên cây lệnh, từ chối như `ctc` | | encoder như `ctc`; vòng tìm chạy dần mỗi khối trong cửa sổ lệnh, bộ nối theo lô cho ngữ cảnh của nút còn sống 🔬; chấm từng cặp không tỉa đo 15,5 ms mỗi khung (`latency.md` §15) | E11-T20 |
| `synth` | **mô hình** hoặc thuần | `ai_engine/src/synth/` hoặc `svc_speak` | chốt ở E12-T1 | | < 1× thời gian thực, dựng trước rồi phát | E12-T4 |

Cột chi phí là **ước để kiểm kế hoạch có vừa không**, không phải số để báo cáo. Bước 4 của công thức
TỔNG QUAN §5.3 thay từng ô bằng số đo, ghi ở `docs/measurements/budget.md`.

### 3.4 `hpf` và `balance`

**`hpf`** — biquad Butterworth bậc hai, tần số cắt `hpf.cutoff_hz` của `contracts/afe.yaml` (80 Hz), float32, mỗi
micro một bộ, **dạng trực tiếp II chuyển vị viết tay**. Hệ số theo công thức RBJ (Q = 1/√2), module tự tính bằng float32
lúc init; bản Python soi gương đúng công thức và đúng thứ tự phép tính ấy. `esp-dsp` có sẵn biquad nhưng bị loại
(ADR-0004): kernel ấy là dạng II không chuyển vị, đo trên board **không nhanh hơn** vòng viết tay (biquad là đệ quy, mỗi
mẫu chờ kết quả mẫu trước nên độ trễ của bộ tính dấu phẩy động quyết định), mà sai số làm tròn lớn hơn 10–20 dB vì cực
nằm sát z = 1. Đứng đầu chuỗi vì lý do của TỔNG QUAN §2.2. Thước: độ lệch một chiều sau lọc so với trước, tính bằng dB;
đáp ứng biên độ ở 100 Hz và 200 Hz khớp bản Python.

**`balance`** — một hệ số phức `g[k]` cho mỗi vạch `k`, nhân vào `ch1` sau STFT:
`X₁'[k] = g[k] · X₁[k]`. Biên độ của `g` bù chênh độ nhạy, pha của `g` bù chênh pha **tĩnh**. Module là một vòng viết
tay, bốn phép nhân và hai phép cộng float32 mỗi vạch, đúng thứ tự của `srpipe.dsp.afe.balance.apply` (ADR-0005): không
thư viện nào có phép nhân phức từng phần tử, và ghép nó từ phép nhân thực của `esp-dsp` chậm gần ba lần. Không có
`calib` thì module không chạy và `ch1` đi qua nguyên vẹn.

Hệ số ước bằng `srpipe.dsp.afe.balance` (E2-T6) từ các phiên ồn trắng **chính diện**: loa trên đường trung trực
của dàn, sau một đoạn im (`mic_array.md` §0 bước 5), thu bằng `capture`, ở **ít nhất hai chỗ đặt loa** khác nhau
về phía hay khoảng cách — 20 cm trước hộp, 20 cm sau hộp, 1 m. Loa 20 cm cho độ kết hợp cao dưới 1,6 kHz; loa 1 m
cho trường gần khuếch tán, kém ở pha nhưng ít hố lược ở mức dải cao. Ở chính diện trễ thật bằng 0,
nên chênh lệch còn lại giữa hai kênh là của linh kiện **cộng** tiếng dội của phòng; đo trên board B cho thấy phần
thứ hai không bỏ qua được (`mic_array.md`): cùng một board, đặt loa trước hay sau hộp, chênh **mức** giữ nguyên còn
**pha** trên 1,6 kHz đổi tới 40°. Vì thế `g` chỉ lấy phần các chỗ đặt loa cùng đồng ý:

| Phần của `g[k]` | Cách ước | Vì sao |
|---|---|---|
| Biên độ | `√(ΣS₀₀ / ΣS₁₁)`, hai tổng lấy trên phổ tự cộng dồn của **mọi** phiên hiệu chuẩn (ít nhất hai chỗ đặt loa) và trên các vạch trong cửa sổ 1/3 octave quanh `k`, tối thiểu 5 vạch | mức là của linh kiện và trơn theo tần số; từng vạch ở dải cao mang hố lược của tiếng phản xạ, đổi theo chỗ đặt loa, nên tỉ số tổng trong 1/3 octave mới lặp lại được |
| Pha | `−(φ₀ + ω_k·τ)`, với `τ` và `φ₀` khớp từ đường pha của phổ chéo cộng dồn (`mic_pair.linear_phase_fit`, 200 Hz – c/2d) | pha từng vạch ở dải cao là của phòng; trễ nhỏ cộng pha hằng là phần mọi phép đo cùng thấy |
| Vạch 0 và 256 | phần ảo bằng 0 | hai vạch này của phổ thực là số thực |

Phổ lấy ở đúng lưới của firmware (FFT 512, 257 vạch). **Kiểm chéo trước khi ghi**: bỏ ra từng chỗ đặt loa, ước từ
các chỗ còn lại, áp lên chỗ bị bỏ ra; chênh biên độ sau bù phải dưới 1 dB ở mọi dải có độ kết hợp ≥ 0,9. Dải có độ
kết hợp thấp hơn không kiểm được bằng cách này: ở đó các chỗ đặt loa tự khác nhau vài dB vì phòng, và gộp thêm
chỗ đặt loa là cách duy nhất làm hẹp sai số. `host/src/srhost/calib.py`
ước, in bảng kiểm, lưu hệ số thành `docs/measurements/calib/<board>_balance.csv` (số đo, commit), rồi gửi xuống
console của `test_apps/calib`; app ấy ghi blob 257 × 2 float vào NVS `calib/bal` kèm `bal_ver`, `bal_at` và đọc lại
CRC32 để máy tính đối chiếu với bản đã gửi.

Vì sao sau STFT: bù theo dải ở miền tần số là **một phép nhân mỗi vạch**; ở miền thời gian phải dựng
một bộ lọc cân bằng pha tuyến tính. Phép bù tuyến tính và bất biến nên đổi chỗ với AEC (cũng tuyến
tính, mỗi kênh một bộ) không đổi kết quả; ràng buộc "trước mọi phép không gian" của TỔNG QUAN §2.2
vẫn giữ vì `balance` đứng ngay trước `doa`.

Thước: chênh biên độ sau bù **dưới 1 dB** toàn băng 50 Hz – 8 kHz (TỔNG QUAN V5.0.2) trên phiên không dùng để
ước; chênh pha sau bù ghi thành số, đo lại ở hai nhiệt độ phòng để biết phần trôi. Loa điện thoại gần như không
phát dưới 200 Hz; ở đó nguồn là chính tiếng phòng, vốn kết hợp tốt giữa hai micro cách nhau 4,5 cm.

### 3.5 `aec`

**MDF — bộ lọc thích nghi khối đa trễ miền tần số (Soo và Pang, 1990)**, chồng-lưu, khối 256, FFT
512, **8 phân đoạn** tức đuôi vọng 128 ms, mỗi micro một bộ, chạy **trước** STFT ở miền thời gian.

| Thành phần | Chốt | Vì sao |
|---|---|---|
| Khung | chồng-lưu, cửa sổ chữ nhật | phép chập tuyến tính cần chồng-lưu; cửa sổ căn Hann của STFT không cho phép chập tuyến tính, nên AEC có phép biến đổi riêng — chạy trên **cùng** bộ FFT 512 điểm của chuỗi mà `dsp_afe_aec_init` nhận vào, để bảng xoay pha chỉ dựng một lần trong `sach_task` |
| Ràng buộc gradient | luân phiên: mỗi khối ràng buộc **một** phân đoạn | ràng buộc đủ cả 8 là 16 FFT mỗi khối mỗi micro; luân phiên giữ hội tụ với 2 FFT |
| Bước học | tự chỉnh theo ước lượng vọng dư (Valin, 2007) | cho phép bỏ bộ dò hai bên cùng nói, thứ hay dò sai nhất |
| Khử vọng dư | ước phổ vọng dư mỗi vạch, **chuyển cho khe `ns`**: lớn hơn của `leak` × phổ vọng bộ lọc đã ước (Valin, 2007) và **độ ghép loa → micro** × công suất tham chiếu tích luỹ trên đuôi `aec.couple_tail_s`, cả hai qua cửa sổ của STFT. `ns` cộng nó vào phổ nhiễu, và ở vạch vọng chiếm thì dìm tới sàn riêng `ns.echo_floor_db` (§3.9) | loa nhỏ mở to méo phi tuyến; bộ lọc tuyến tính dừng ở cỡ 15–25 dB 🔬, và với tiếng bíp 70–300 ms của chính máy chỉ 0–13 dB vì nó học từ 0 sau mỗi boot. Ước theo bộ lọc thì thiếu đúng lúc ấy: tiếng bíp lọt vào âm đã lọc ở −38 đến −49 dBFS (`measurements/board_c.md` §6) |
| Độ ghép | mỗi micro mỗi vạch, bắt đầu ở `aec.couple_start_db` sau boot; mỗi hop có tham chiếu, ở vạch trong `aec.couple_peak_db` của vạch tham chiếu mạnh nhất hop ấy, tiến về công suất micro / tham chiếu tích luỹ, chặn ở `aec.couple_max_db`: lên với `aec.couple_up`, xuống với `aec.couple_down`; ngoài các vạch ấy giữ nguyên | đường từ loa tới micro trong hộp gần như cố định, khác trọng số của bộ lọc: trọng số học ở chỗ đặt khác làm tiếng bíp đầu to hơn cả micro nghe. Chỉ học gần đỉnh: vạch rò phổ có tham chiếu yếu chia vào nền phòng cho tỉ số sai lên tới +9 dB. Bắt đầu trên độ ghép đo được (−26 đến −31 dB): tiếng bíp đầu sau boot đã có chỗ dìm |
| Đuôi vọng dư | tham chiếu tắt quá 8 phân đoạn thì bộ lọc nghỉ, nhưng vọng dư theo độ ghép còn tắt dần tới `aec.couple_hold_s` rồi mới về 0 | vang của phòng dài hơn 128 ms của bộ lọc: sau tiếng bíp 1500 Hz micro còn −63 dBFS trong dải suốt ~150 ms, và lối ra bằng đúng mức ấy ngay khi vọng dư về 0. 0,4 s ngang `deaf_tail_ms` của `tones.yaml`, lúc `svc_listen` vốn không nghe |
| Trễ khối | bù bằng `calib/aec_delay` (§2.4) trước khi vào bộ lọc | 128 ms đuôi phải dành cho đường vọng, không dành cho trễ DMA |
| Số học | float32 | S3 có FPU đơn chính xác; bản số nguyên chỉ khi đo thấy nhanh hơn rõ |

**Vì sao không AECM.** AECM của WebRTC là bộ triệt cho điện thoại: dò trễ bằng phổ nhị phân rồi ước
đáp ứng theo **biên độ phổ** và nhân gain. Nó không trừ tín hiệu, nên lúc hai bên cùng nói nó dìm
luôn tiếng người gần — đúng lúc bộ nhận lệnh cần tiếng ấy nhất. Nó giữ vai **đối chứng** ở E10-T5
nếu MDF không vừa ngân sách.

**Chi phí** mỗi micro mỗi khối: một FFT của sai số, một IFFT của đầu ra, 8 × 257 phép nhân phức cho
lọc, 8 × 257 cho cập nhật, 2 FFT cho ràng buộc luân phiên; FFT của tham chiếu dùng chung hai micro. Vọng dư theo độ ghép thêm một FFT
có cửa sổ của tham chiếu, chung các micro, một FFT có cửa sổ của mỗi micro và một vòng 257 vạch; `ns` thêm một log2 và một exp2 ở mỗi
vạch có vọng dư. Chỉ tốn khi loa phát hoặc trong `aec.couple_hold_s` sau đó.
Đo ở `measurements/budget.md`. Trạng thái: trọng số 2 micro × 8 × 257 phức float = **33 KB**, phổ tham chiếu
8 × 257 phức = 16 KB, độ ghép và đuôi micro ~2 KB mỗi micro, tham chiếu tích luỹ 2 KB. Tất cả ở vùng `cold`, tức PSRAM: khối chỉ chạy khi loa phát hoặc còn dư âm trong đuôi lọc, lúc khác chỉ
chuyển tham chiếu qua đệm trễ, và nhân 1 còn dư thời gian. RAM nội không tốn gì (§6.5).

`drv_audio` đưa khối TX vào kênh tham chiếu ngay lúc ghi, nên tham chiếu luôn đi trước tiếng vọng; bộ lọc 128 ms tự học phần trễ TX cộng
đường âm thanh, `aec_delay` chỉ dùng khi phần ấy quá dài. Bộ lọc cần vài giây để học, nên không giúp gì cho tiếng bíp 0,1 s: phần đó là
bước điếc của `svc_front` (§3.19).

**Thước** (TỔNG QUAN V5.4): ERLE **≥ 20 dB** khi chỉ loa nói, đo sau cả khử vọng dư, ở âm lượng tối
đa đã chốt; lúc hai bên cùng nói **không phân kỳ** và tiếng người gần bị dìm **≤ 3 dB**. Mọi tiếng bíp của `tones.yaml` và tiếng máy nói, kể cả lần đầu sau boot, xuống tới nền phòng trong dải của nó sau `ns`, trên bản thu `stream 11` của board.

`aec` không chặn module nào: không có `ref` thì chuỗi định dạng là `"MM"` và khối này tự bỏ qua.

### 3.6 `doa`

**GCC-PHAT (Knapp và Carter, 1976) trên phổ chéo đã làm trơn, dò lưới góc thay vì lấy đỉnh trễ.**

Với d = 4,5 cm của board B và fs = 16 kHz, trễ lớn nhất là 2,10 mẫu. Lấy đỉnh của hàm tương quan ở trễ
nguyên chỉ ra 5 giá trị, tức 5 góc, và ở gần hai đầu dàn một mẫu trễ ứng với gần 60°. Nên:

```
Φ[k]  ← β·Φ[k] + (1−β)·X₀[k]·conj(X₁[k])          làm trơn, τ_β = 0,2 s
R(θ)  = Σₖ Re{ Φ[k]/|Φ[k]| · exp(j·ωₖ·d·cosθ / c) }   với k trong dải dùng
θ̂     = argmax R(θ) trên lưới 0°…180°, bước 2°
```

| Chốt | Giá trị | Vì sao |
|---|---|---|
| Dải dùng | **2–8 kHz** (193 vạch), chốt bằng đo ở E8-T1 (`afe/doa.md`) | dưới vài kHz trường vang khuếch tán giữa hai micro 4,5 cm còn kết hợp cao (sinc(kd) ≈ 0,9 ở 1 kHz) với pha 0, nên kéo góc về chính diện: dải 200 Hz – c/2d cho 4–12% khung trong ±10° ở hai đầu dàn trên cảnh dựng và lệch 35–75° trên bản thu board; trên tần số gập tiếng vang mất kết hợp, đỉnh ma của từng vạch không trùng nhau nên tổng trên dải vẫn một đỉnh. 2–8 kHz ngang hoặc hơn 200 Hz – 8 kHz ở mọi ô và rẻ hơn 23% |
| Pha xoay | tính dồn: `exp(jωₖτ) = exp(jω₁τ)^k`, mỗi vạch một phép nhân phức; góc θ và 180° − θ chung một lượt vì trễ ngược dấu: `R(θ) = Σaₖcₖ − Σbₖsₖ`, `R(180°−θ) = Σaₖcₖ + Σbₖsₖ` | bảng cos/sin nửa lưới trên dải dùng (46 × 193 phức) là 71 KB RAM nội để gọi tích vô hướng của `esp-dsp`, chỉ nhanh hơn 1,7 lần ở bước dò; ở PSRAM thì trượt cache (ADR-0008) |
| Khi nào cập nhật | khung trước có `vad = 1`, mỗi hai khung một lần; khi `bss` là khối không gian, `vad` ấy là quyết định thô của `vad` thứ hai trên trung bình hai micro (§3.8) | ngoài lúc nói, đỉnh là hướng của nhiễu |
| Ra | góc 0–180°; độ tin `255·(1 − trung bình/đỉnh)` của đáp ứng nâng về 0…1, tức `(R + K)/2K` với `K` số vạch có công suất | trước và sau không phân biệt được (§2.3); độ tin là một hàm tăng của tỉ số đỉnh trên trung bình, nằm sẵn trong 0…255 nên không cần thang riêng |

Chi phí đo trên board B (`budget.md`): 91 góc × 193 vạch, **641 µs** mỗi lần dò, 22 µs gộp phổ chéo ở các bước khác; trạng
thái 4,3 KB.

**Thước** (TỔNG QUAN V5.2.1): sai số góc trung bình và phần trăm khung trong ±10° trên cảnh dựng có
nhãn, theo SNR và RT60; ghi riêng vùng gần hai đầu dàn (0–30°, 150–180°) vì ở đó độ phân giải kém
nhất theo hình học.

### 3.7 `gsc`

**GSC hai micro ở miền STFT, lái theo `doa`**, bản bền vững theo Hoshuyama (1999):

```
căn:     X̃₁[k] = X₁[k] · exp(−jωₖτ̂)
chùm:    F[k]  = ½ (X₀[k] + X̃₁[k])
chặn:    B[k]  = X₀[k] − X̃₁[k]                       tham chiếu nhiễu duy nhất
trừ:     Y[k]  = F[k] − W[k]* · B[k]
học:     W[k] ← (1 − μλ)·W[k] + μ · B[k]·conj(Y[k]) / (|B[k]|² + ε)   chỉ khi được phép học
chặn chuẩn: |W[k]| ≤ W_max
```

| Chốt | Giá trị | Vì sao |
|---|---|---|
| `P_B` | `‖B[k]‖²` của chính bước ấy, `ε` 1e-10 | NLMS một nhánh chuẩn hoá theo năng lượng của chính đầu vào; `ε` chỉ chặn phép chia khi `B` bằng 0 |
| `W_max` | 16, chốt bằng đo ở E8-T2 (`afe/gsc.md`) | trọng số tối ưu cho một nguồn có hướng là `‖F/B‖`, vượt 4 dưới ~300 Hz ở 4,5 cm; trên cảnh dựng trần 4 → 16 thêm 1,2–1,8 dB SIR với nhiễu có hướng mà lái sai ±45° không dìm người nói thêm (−2,9 so với −2,8 dB), trần 32 thêm < 0,1 dB |
| Góc lái | pha `exp(−jω₁τ̂)` từ chuỗi double rồi xoay dồn qua 257 vạch, tính lại khi góc đổi | cùng lý do khớp từng bit như `doa`; mỗi lần đổi góc tốn ~345 µs 🔬 tối ưu sau |
| Điều khiển học | mặt tiền cho học khi bước trước `vad = 0` | vế "tỉ số `F/B` thấp" chưa dựng: trên bản thu hai người nói lệch 17°, học theo hướng của `doa` làm `gsc` triệt chính người được lái tới 13–17 dB |

**Điều khiển thích nghi là phần quyết định, không phải chi tiết.** GSC hỏng theo đúng một cách: tiếng
người nói lọt vào `B` (lái lệch, vang) rồi bộ lọc học cách trừ chính người nói. Nên `W` chỉ học khi
**không có người nói** hoặc khi tỉ số công suất `F/B` thấp; rò `λ` và chặn chuẩn `W_max` giới hạn
thiệt hại khi điều kiện ấy sai.

**Giới hạn vật lý phải ghi trước khi đo.** Ở 4,5 cm của board B, chùm cố định gần như **không có tính
hướng dưới 1 kHz** — bước sóng 34 cm dài gần gấp tám lần khoảng cách micro. Phần lợi đến từ bộ trừ thích nghi với
**nguồn nhiễu có hướng**; với nhiễu khuếch tán (điều hoà, đám đông) hai micro chỉ mua được cỡ 3 dB 🔬.
Kỳ vọng cao hơn thế là kỳ vọng sai.

**Thước** (TỔNG QUAN V5.2.2): cải thiện SIR và SI-SDR với một nguồn nhiễu có hướng lệch ≥ 60°; độ méo
của người nói; **cộng phép kiểm cố ý cho DOA sai ±20° và ±45°**, ghi mức người nói bị dìm.

### 3.8 `bss`

**Cổng hướng theo ghế: mỗi bước, cả khung của trộn trần được giữ hay dìm theo hướng `doa` vừa dò, theo cách tách hai
người của `micarray` trong `tinyai-signal` (module `separation`, commit `642e6e4`), dựng lại theo luật của repo này.**

Hai micro cách 4,5 cm không tách được hai người **nói cùng lúc** theo từng vạch. `tinyai-signal` đo pha theo từng ô thời
gian–tần số trên board B và ra kết quả âm. AuxIVA online, phương án trước của mục này, trên bản ghép hai người nói luân
phiên của board B chỉ dìm người kia 1,4–2,1 dB: mỗi lúc chỉ có một nguồn nên ma trận hiệp phương sai suy biến
(`measurements/afe/bss.md`). Cái hai micro biết chắc là **khung này đến từ hướng nào**, nên khối này nhân cả khung với
một hệ số theo hướng ấy: người ở ghế giữ đi qua, người ở ghế khác bị dìm, phổ không méo.

| Chốt | Giá trị | Vì sao |
|---|---|---|
| Hướng | góc của `doa` (§3.6) ở mỗi bước nó dò lại, đổi ra trễ giữa hai micro `τ = τ_max·cos θ` mẫu, τ_max = d·fs/c = 2,10; lần dò có độ tin dưới `conf_min` thì bỏ; giữa hai lần dò cổng giữ nguyên. Dưới `bss`, `doa` dò theo **quyết định thô của một `vad` thứ hai trên trung bình hai micro sau `hpf`**, không theo `vad` của lối ra | `doa` đã chạy trong chuỗi và chỉ dò khi có tiếng nói, nên hướng là của người nói. Trên bản thu board B, dải 2–8 kHz của nó cho hai người ở hai phía trễ ±1,4 mẫu, tách hẳn; bộ ước trễ riêng của `tinyai-signal` (300–3 800 Hz, cửa sổ 0,4 s) chỉ ra −0,8 / +0,6 mẫu và chồng lên nhau. `vad` của lối ra nghe tiếng đã qua cổng: cổng dìm ghế kia là `vad` tắt, `doa` thôi dò, cổng kẹt, và bản ghép A/B không tách được gì. Quyết định thô, không phần kéo dài, vì lúc khởi động phần kéo dài báo có tiếng 0,26 s trên nhiễu điện chung của hai micro, mà `doa` đọc ra 88° với độ tin 112–125. |
| Cổng | ghế j, đánh số theo τ tăng dần, nhận `σ(2s(τ − b_{j−1})) − σ(2s(τ − b_j))`: σ là hàm logistic, `s` là `gate_slope` 20 mỗi mẫu trễ, `b` các ranh giới, hai đầu ±∞ | các cổng cộng lại đúng 1 nên hai lối ra bù nhau; 20 mỗi mẫu là độ dốc của `tinyai-signal`, cách ranh giới 0,1 mẫu đã qua 98% |
| Lối ra | lối ra 0 là trộn trần (trung bình hai kênh) nhân cổng của ghế giữ, lối ra 1 là trộn trần nhân phần còn lại | trộn trần là đường gốc của §3.2, nên E8-T4 đo đúng phần cổng thêm vào |
| Số ghế | mỗi ghế giữ một số 0…`seats_max`−1 từ lúc được nhận tới lúc bị quên. Lần tách đầu đánh số theo τ tăng dần; ghế nhận sau lấy số nhỏ nhất còn trống, theo τ tăng dần; ghế dời về người mới giữ số của nó. Trước lần tách đầu, và ở FIXED, số 0 là phía τ < 0 (trên 90°), số 1 là phía τ > 0. Cổng của từng số đặt ở mỗi lần dò và giữ nguyên giữa hai lần dò, như cổng của ghế giữ; module trả cổng và hướng của mọi số | lối ra theo từng ghế (`test_apps/bss_live`) nghe được một người qua cả buổi, kể cả khi LEARN nhận thêm ghế xen giữa hai ghế cũ |
| Lối ra trễ | chỉ `test_apps/bss_live`, D giây chọn lúc chạy theo bước 0,5 s tới `BSS_LIVE_DELAY_MAX_S` (8), 0 là tắt, mặc định 4: bước t ra ở bước t + D, cổng của nó tính bằng ghế đang giữ ở t + D và góc đã giữ ở t + `lookahead_s`, 0,1 s. Module giữ góc của `history_s` giây gần nhất (sản phẩm 0) và trả cổng của mọi số cho một góc cũ dưới các ghế hiện tại; app giữ trộn trần (sau `ns` khi `ns` đặt trên trung bình) và hai kênh thô của D giây trong PSRAM, ~3 KB mỗi bước, và thu thêm D giây cho bước cuối có lối ra; mọi kênh của WAV trễ cùng D nên vẫn thẳng hàng | khi D dài hơn thời gian LEARN chờ tách (2–4 s), đoạn người mới nói trước khi có ghế vẫn vào đúng ghế: hai người cùng một phía, RT60 0,6 s, rò cả bài −5 dB ở lối ra sống, −26 dB với D 2 s, −76 dB với D 4 s. `doa` làm trơn 0,2 s nên góc đi sau người nói; nhìn trước 0,1 s cắt phần rò đầu mỗi lượt, còn từ 0,15 s trở lên thì đuôi lượt của người nói nối lời không nghỉ đã lấy góc người sau, rò ở phần ổn định lên −19 dB (`measurements/afe/bss.md` §9). Sản phẩm không dùng: mỗi lệnh sẽ chậm thêm D giây |
| FIXED, `mode` 0 (mặc định) | hai ghế, ranh giới b = 0 (90°, trục vuông góc của cặp micro); ghế giữ là phía chứa `keep_deg` | biết trước người ra lệnh ngồi phía nào thì tách ngay từ lần dò đầu |
| LEARN, `mode` 1 | ghế là các đỉnh của mật độ các lần dò, tối đa `seats_max` ghế; ghế giữ theo `keep_rule`: 0 là ghế có tâm gần `keep_deg` nhất, 1 là ghế được gán nhiều lần dò nhất kể từ lúc nhận, bắt đầu từ số đếm trong cửa sổ; trước khi có hai ghế, ghế giữ là phía của `keep_deg` | hai người ngồi cùng một phía của board, hay không biết trước ai ngồi đâu |

**LEARN** giữ histogram số lần dò rơi vào mỗi độ 0…180 trong `decision_s` giây tiếng nói gần nhất: vòng đệm các góc,
góc vào thì cộng một, góc rời thì trừ một. Hai luật chọn lần dò nào vào đó; cổng vẫn đi theo mọi lần dò:

- **Tiếng liền.** Một lần dò chỉ được đếm vào histogram, vào đồng hồ `seat_forget_s` và vào ghế có vùng chứa nó khi
  `doa` đã dò liền `learn_run_s` (0,096 s: lần thứ 3 liên tiếp, cách nhau `update_every_hops`). Tiếng gõ phím và tiếng
  tách dài 16–48 ms làm `vad` thô bật 1–3 bước, mỗi bàn phím một hướng: 10 phút tiếng phòng trên board B, quạt, gõ phím
  và có thể người nói chuyện ở xa, không ai nói với board, cho LEARN 4 ghế. Đòi tiếng liền ngay ở chỗ `doa` dò cũng chặn
  được, nhưng cổng giữ hướng người trước lâu hơn ở đầu mỗi lượt, rò tăng tới 30 dB; đòi ở chỗ LEARN đếm thì cổng
  không đổi (`measurements/afe/bss.md` §11).
- **Hạn.** Lần dò cũ hơn `window_horizon_s` (60 s) rời histogram. Không có hạn, tiếng lẻ tẻ cộng dồn qua nhiều phút
  thành đỉnh, vì cửa sổ đếm theo tiếng nói: 15 phút tiếng phòng ấy vẫn cho 4 ghế ở phút 12,7. Có cả hai luật, 30 phút
  tiếng phòng không cho ghế nào, còn người nói thật tách sau 3,4–3,9 s (`measurements/afe/bss.md` §11).

Mỗi `recheck_s`, lần đầu ngay khi các lần dò phủ `first_speech_s` giây tiếng nói, nó tìm **đỉnh** của histogram ấy:

- **Mật độ theo độ trễ.** Số đếm dồn vào các ô đều theo τ, mỗi `min_gap` chia `bins_per_gap` ô, rồi làm trơn bằng nhân
  tam giác nửa rộng `smooth_bins` ô, trọng số nguyên, nên C và bản soi gương ra cùng số nguyên.
- **Đỉnh nổi rõ.** Một cực đại là ứng viên khi chỗ trũng cao hơn trong hai chỗ trũng ngăn nó với đỉnh cao hơn mỗi bên
  thấp hơn (1 − `prominence`) chiều cao của nó; hai ứng viên gần nhau dưới `min_gap` thì giữ cái cao hơn.
- **Lõi.** Các lần dò trong ±`core_share` × `min_gap` mẫu quanh ô đỉnh là lõi; ứng viên chỉ được giữ khi lõi chiếm ít
  nhất `occupancy_min` số lần dò của cửa sổ, và tâm của nó là trung bình có trọng số của lõi. Người nói dồn lần dò vào
  lõi; lần dò lạc và lúc `doa` quét từ người này sang người kia trải mỏng, không đủ khối lượng ở lõi nào.
- **Tách lần đầu.** Chưa có ghế mà `confirm` lần liên tiếp cùng ra từ hai ứng viên trở lên, cùng số, mỗi tâm lệch dưới
  nửa `min_gap` so với lần trước: các ứng viên thành ghế, đánh số theo τ tăng dần. Quá `seats_max` thì giữ những đỉnh cao
  nhất, nhưng chỉ khi đỉnh bị bỏ thấp hơn (1 − `prominence`) đỉnh thấp nhất được giữ; không thì đợi, vì trong lúc đợi
  LEARN cắt như FIXED. Trên bản thu hai người luân phiên của board B, người thứ hai nói vài câu đầu ở 75° rồi ngồi yên
  54°, hai đỉnh cao 38 và 37: chọn ngay thì ghế khoá ở 75°.
- **Thêm ghế.** Ứng viên cách mọi ghế đang giữ từ `min_gap` trở lên là người mới; có mặt `confirm` lần liên tiếp, tâm lệch
  dưới nửa `min_gap`, thì thành ghế mới, lấy số nhỏ nhất còn trống. Ghế đang giữ không bị thay, dời hay đổi số vì chuyện
  này, kể cả ghế đang vắng mặt trong cửa sổ. Đủ `seats_max` mà có ghế không có ứng viên nào trong `min_gap` của nó, thì
  ứng viên mới, có mặt `confirm` lần, dời ghế gần nhất trong số ấy về mình, giữ số: ghế đặt lệch người của nó, hay người
  ngồi đó đã đi và người khác tới. Mọi ghế đều có người thì người thừa vào ghế có vùng chứa họ.
- **Theo ghế.** Ứng viên trong `min_gap` của một ghế là người ngồi ghế ấy (mỗi ghế lấy ứng viên gần nhất): tâm ghế đi
  `seat_follow` quãng về tâm ứng viên mỗi lần, rồi các ghế giữ thứ tự và cách nhau ít nhất `min_gap`.
- **Ranh giới** giữa hai ghế kề nhau, khi cả hai có mặt trong cửa sổ, là chỗ trũng thấp nhất của mật độ giữa hai đỉnh, giữ
  cho mỗi ghế ít nhất `boundary_share_min` khoảng cách, và đi `boundary_follow` quãng mỗi lần; thiếu một bên thì giữ nguyên.
- **Còn người.** Mỗi lần dò được tính cho ghế có vùng chứa nó. Ghế không được tính lần nào trong `seat_forget_s` giây
  tiếng nói thì bị bỏ; thời gian ấy đếm bằng các lần dò, như `decision_s`, nên im lặng không làm ghế nào cũ đi. LEARN
  không bỏ xuống dưới hai ghế: hai ghế cuối giữ tâm và số của chúng, và người mới tới thành ghế mới hay dời ghế trống
  về mình như trên. Đếm bằng thời gian thật thì cả phòng im quá `seat_forget_s` là ghế bị bỏ rồi dựng lại từ cửa sổ cũ
  theo số khác; về 0 ghế khi một trong hai người vắng thì người còn nói chuyển sang số theo phía của FIXED
  (`measurements/afe/bss.md` §6). Giữ hai ghế cuối, mỗi số nghe một người suốt buổi.
- Trước lần tách đầu, LEARN cắt như FIXED.

Ba chỗ hỏng `tinyai-signal` đo được ở chế độ học (báo cáo tuần 8 của nó), và cách khối này tránh:

| Chỗ hỏng ở `tinyai-signal` | Ở đây |
|---|---|
| chờ khoá nhanh nhất 10,4 s, bản thu người thật 22,4–37,4 s | cắt như FIXED tới lần tách đầu; dò đỉnh lần đầu sau `first_speech_s` thay vì đợi đầy cửa sổ |
| một người giữ lời quá 8 s là rớt về một người, phần còn lại của phiên không tách (0,0 dB) | lần kiểm lại không bớt ghế; ghế chỉ mất khi bỏ trống `seat_forget_s` giây tiếng nói, và không xuống dưới hai |
| hai người lệch mức 12 dB thì cổng mức loại hết khung của người nhỏ tiếng | không có cổng mức: mọi lần dò của `doa` đều tính, vì nó chỉ dò khi `vad` báo có tiếng |

Dò đỉnh trên histogram 181 độ và vài chục ô độ trễ nên không tốn theo độ dài cửa sổ; `tinyai-signal` phân cụm cả vòng
đệm 800 khung mỗi giây, và đỉnh một nhịp lên 2,9 ms. Bộ kịch bản LEARN (`ml/tests/test_bss_scenarios.py`) dựng `doa` có
quét chuyển và lần dò lạc: một người, hai người hai phía hay cùng phía, ba và bốn người, người thứ tư vào muộn khi cả
ba còn nói, khi chỉ một người còn nói hay khi một mình, người vắng quá `seat_forget_s` rồi quay lại, một trong hai người
cùng phía vắng lâu, cả phòng im lâu, đủ trần ghế, người nói 10%, hai người sát `min_gap`, người xê dịch, nói đè, nhạc,
lượt 0,5 s, lần dò lạc lẻ tẻ suốt 15 phút; mỗi người phải giữ một số suốt buổi.

**Giới hạn phải ghi:**
- hai người **nói đè** thì không tách (`tinyai-signal` đo kém trộn 5,45 dB trên khung đè);
- nhạc, TV phát cùng lúc với lời chỉ bị dìm ở những khung nó lấn tiếng người;
- hai người nối lời không nghỉ thì đầu mỗi lượt còn rò cỡ 0,5 s, vì `doa` làm trơn 0,2 s;
- hai người cùng một phía thì FIXED không tách được;
- người có mỗi câu chỉ chừng nửa giây, khi `doa` quét chuyển lâu cỡ 0,3 s, không đủ khối lượng ở lõi để có ghế;
- hai người lệch nhau dưới `min_gap` mẫu trễ (14° quanh chính diện, 27° quanh 30° và 150°) là một ghế;
- mỗi bước trao cho một ghế, hai micro không phân biệt trước sau (θ và −θ là một ghế).

**Chi phí:** không thêm FFT hay dò lưới. Mỗi bước nhân 257 vạch với một hệ số; mỗi lần dò cập nhật histogram, tính cho
ghế của vùng chứa nó và tính lại cổng; mỗi `recheck_s` dò đỉnh, toàn phép số nguyên trên vài chục ô. Hàm logistic tính bằng chuỗi lũy thừa trong double như bảng của
các khối khác, nên C khớp bản soi gương từng bit; FIXED dựng sẵn bảng 181 góc lúc init. Đo trên board B
(`measurements/afe/bss.md` §8): **25 µs** mỗi bước khi chia ở chính diện; LEARN **86 µs**, đỉnh 256 µs ở bước kiểm
lại; `vad` thứ hai thêm 138 µs.

**Thước** (TỔNG QUAN V5.2.3): rò của người kia vào luồng của mình và phần mất của chính mình, cả bài và từ 0,5 s sau mỗi
lần đổi người nói, trên hai vật liệu: bản ghép luân phiên từ bản thu một người của board B (`raw/device/tinyai`), và cảnh
dựng `standard` có người gây nhiễu, ghép luân phiên ảnh của hai người, theo RT60. Kèm thời điểm LEARN tách, và bộ vàng có
đối chứng âm cho C khớp bản soi gương từng bit.

**So ba đường** (TỔNG QUAN V5.2.4) chạy cả `gsc`, `bss` và trộn trần trên **cùng vật liệu**, cùng thước, và thước quyết
định là tỉ lệ bắt `wake` và đúng `command` trên tập thu qua board có nhiễu, không phải SI-SDR (§3.15). Thắng thì đường ấy
thành mặc định của Kconfig; không đường nào hơn trộn trần thì giữ trộn trần và ghi đúng như vậy (Cửa 1).

### 3.9 `ns`

**Sàn — OM-LSA cộng IMCRA (Cohen và Berdugo, 2001; Cohen, 2003)**, thuật toán thuần, nằm ở
`dsp_afe` (`ns_omlsa.c`) và cắm vào khe `ns` như mọi bản khác. Bắt buộc dựng, như TỔNG QUAN §3.1 đã nói. Bản dựng
theo `omlsa.m` 2003 của tác giả ở chế độ không dừng `medium`, quyết định toàn băng bật, dìm tông thuần tắt; mã ấy giữ
bản quyền nên chỉ lấy thuật toán và hằng số, cũng là của hai bài báo, không chép mã. Mọi hằng số nằm ở `ns:` của
`contracts/afe.yaml`.

| Phần | Cách làm |
|---|---|
| Vào, ra | công suất 257 vạch của lối ra không gian, phổ vọng dư của `aec` (§3.5) cộng thẳng vào ước lượng nhiễu khi có; ra một gain mỗi vạch và xác suất có tiếng nói của khung |
| Vọng dư trong gain | vạch có vọng dư R lấy sàn √((G²·λ_d + E²·R) / (λ_d + R)) thay G, E là `ns.echo_floor_db`, như sàn vọng của Speex; và vạch có công suất không quá λ_d + R, tức không có dấu hiệu người gần, giữ gain không quá sàn ấy | sàn −12 dB cho mọi vạch chỉ dìm vọng 12 dB; vọng dư ước dư thì LSA nâng vạch lên tới gain 1, nên mấy hop đầu của tiếng bíp không bị dìm. Một sàn cho cả lúc người gần nói: sàn −15 dB lúc có tiếng nói như Speex để lọt tiếng bíp vì `frame_p` cao cả khi phòng có người, mà người gần vẫn giữ −0,07 dB với một sàn (`measurements/board_c.md` §6). Không có loa thì R = 0 và gain như cũ |
| Bước | hằng số trong bài chuẩn cho **bước 128 mẫu ở 16 kHz**; ở đây bước 256, nên mọi hệ số làm trơn đổi `α → α²`. Cấu hình ghi `tau_s` (§3.1) và code tự quy đổi, không ai phải nhớ việc này |
| IMCRA | làm trơn tần số bằng cửa sổ Hann 3 vạch, làm trơn thời gian τ 76 ms; hai lượt tìm cực tiểu (thô, rồi chỉ trên vạch được coi là vắng tiếng) trên 8 cửa con 8 bước, tức ~1 s như 8 × 15 khung 8 ms của bài; `B_min` 1,66, `ζ₀` 1,67, `γ₀` 4,6, `γ₁` 3; nhiễu làm trơn τ 49 ms, chậm lại theo xác suất có tiếng, nhân bù 1,4685 |
| Vắng tiếng | xác suất tiên nghiệm từ `ξ` làm trơn τ 22 ms ở ba mức: cục bộ (Hann 3 vạch), toàn cục (Hann 31 vạch), khung (trung bình 50 Hz – 8 kHz); ngưỡng −10 / −5 dB, `P_min` 0,005, `q` tối đa 0,998; mức cục bộ ép về `P_min` ở 500–3500 Hz khi trung bình của nó dưới 0,25 |
| SNR tiên nghiệm | quyết định hướng, τ 156 ms, sàn −18 dB |
| Gain | `G = G_H1^p · G_min^(1−p)`, `G_H1` là gain LSA, gain Wiener khi `v > 5`. `G_min` là sàn, khởi đầu **−12 dB** (NVS `afe/ns_floor_db`), nông hơn con số −20 dB hay dùng cho nghe: tiếng nhạc và méo làm hỏng bộ nhận dạng nhanh hơn nhiễu còn sót. Chốt bằng thước cuối của §3.15. Gain áp ra chặn ở 1, khác `omlsa.m`: LSA nâng vạch nằm sâu dưới nhiễu về mức kỳ vọng, gain có lúc tới hàng nghìn, còn khe `ns` hứa 0..1 và năng lượng bịa từ tiên nghiệm không giúp bộ nhận dạng; trạng thái quyết định hướng vẫn dùng `G_H1` gốc |
| `E₁(v)` | tra bảng 256 điểm trên [0, 5] của phần trơn `E₁(v) + ln v`, dựng lúc khởi tạo bằng chuỗi ở double chỉ với phép tính cơ bản; lúc chạy `exp(E₁/2)` là giá trị bảng chia `√v`, không tính chuỗi |
| exp, log | của riêng module: `frexp`, `ldexp` và đa thức float32, sai số tương đối dưới 1e-6, nên C khớp bản soi gương từng bit mà không phụ thuộc `expf` / `logf` của từng libm, như `vad` (§3.10) |
| Chưa làm | dìm tông thuần và sàn gain thích nghi của `omlsa.m` (`tone_flag`); xoá vạch 0–2 và Nyquist như `omlsa.m` là việc của `hpf`. Thêm lại khi đo thấy có lợi |

Độ trung thành: bản soi gương chạy ở đúng khung của bài (Hamming 512, bước 128, hằng số gốc) so với `omlsa.m` gốc trong
Octave, trên cùng tín hiệu. Thước (TỔNG QUAN V5.3.1): nhiễu bị dìm bao nhiêu dB và tiếng nói mất bao nhiêu dB, đo bằng
cách áp đúng gain tính trên hỗn hợp vào riêng phần tiếng nói và riêng phần nhiễu, mỗi phần qua `hpf` trước như trong chuỗi.

**Mạng — hai ứng viên cùng dữ liệu, cùng lưới** (chủ repo chốt 30/09 và 01/10, ADR-0014): **RNNoise-16k** và
**NSNet-16k**, mô hình học, mỗi bản một thư mục ở `ai_engine/src/`, cắm vào khe `ns` qua `ai_engine_ns_ops()`, đúng hợp
đồng đã đóng băng của khe (§4.5.5). Bàn so §3.16 thấy mạng dìm nhiễu hạ nhiễu sâu hơn sàn nhiều trên cùng lối vào, đổi
lại tiếng nói cũng mất nhiều hơn, ở cả mạng tham chiếu trên máy tính lẫn mạng của ESP-SR chạy trên board B
(`docs/measurements/afe/compare.md`, mục "Dìm nhiễu trên cùng lối vào gsc"). Hai mạng tham chiếu trên máy tính lớn gấp
hàng chục lần mọi ứng viên dưới đây 🔬, nên số của chúng là mốc trên chứ không phải dự đoán; mạng của ESP-SR không vào
được sản phẩm (§0.1) nhưng cho mốc giá trên chính board B; NSNet-16k chọn cỡ L, hơn giá ấy 21% về thời gian (ADR-0014). Hai ứng viên
khác nhau đúng ở chỗ TỔNG QUAN §3.1 cân nhắc: RNNoise để mạng chỉ tính gain của 18–22 dải, họ NSNet tính thẳng một gain
mỗi vạch. Giá của mạng theo vạch nằm ở bề rộng lớp hồi tiếp, còn hai lớp dày vào và ra chỉ tăng tuyến tính theo số vạch,
nên mạng theo vạch cỡ bằng mạng của ESP-SR vẫn vừa nhân 1.

| Điểm | RNNoise-16k (`ns_rnnoise`) | NSNet-16k (`ns_nsnet`) |
|---|---|---|
| Kiến trúc | RNNoise (Valin, 2018): dày 24 → GRU 24 / 48 / 96 → gain 18–22 dải, cộng một đầu xác suất tiếng nói | họ NSNet2 (Braun và Tashev, 2020; NSNet: Xia và cộng sự, 2020): dày 256 → H (ReLU) → GRU H → GRU H → dày H → 256 (sigmoid); cỡ L, H = 144; S (96) và M (128) học cùng lượt làm đường lùi |
| Vào | DCT của log năng lượng 18–22 dải kiểu Bark dựng lại trên 257 vạch, 0–8 kHz, cùng đạo hàm và độ biến thiên phổ như RNNoise; không có đặc trưng cao độ, vì khe chỉ đưa công suất | log công suất 256 vạch đầu (0 – 7,97 kHz, bội 16 cho SIMD của esp-dl), chặn dưới ở một hằng số, chuẩn hoá trung bình và phương sai từng vạch theo thống kê của `train`; thống kê nằm trong ảnh model như của `wake` (§6.3) |
| Ra khe | gain từng dải nội suy tuyến tính ra 257 vạch, nên vẫn trong 0..1; đầu xác suất tiếng nói vào `speech_prob` | một gain sigmoid mỗi vạch, vạch 256 (8 kHz, trên dải mel) lấy gain vạch 255; `speech_prob` là phần công suất 300 – 3 400 Hz mà gain cho qua. Chuỗi không đọc `speech_prob`: cờ `vad` là của GMM (§3.10) |
| Trọng số công bố | không dùng được: 22 dải gốc trải tới 20 kHz ở 48 kHz | không dùng được: NSNet2 chạy khung 20 ms, 161 vạch |
| Bộ lọc cao độ | bỏ. Nó cần dò cao độ mỗi khung, tốn hơn cả phần mạng, và cần phổ phức của khung cùng của khung trễ theo cao độ, còn khe chỉ đưa công suất và nhận gain thực: giữ nó trên board là đổi hợp đồng đã đóng băng (§4.5.5). E9-T6 thử nó trên máy tính, chỉ khi bản này được giữ | không có |
| Cỡ | 82 603 tham số, 104 KB `.espdl` int8, 187 KB PSRAM cả tensor (E9-T10) | **L**, chủ repo chọn ngày 01/10 (ADR-0014): 324 688 tham số, 337 KB `.espdl` int8, 394 KB PSRAM cả tensor; S / M: 161 / 264 k tham số, 173 / 276 KB (E9-T10) |
| Chi phí | 5,1 MMAC/s, nhưng **4 809 µs** mỗi bước int8 trên board B (E9-T10): độ dài 24, 31, 79, 103 không chia hết cho 16 nên tích vô hướng của esp-dl chạy đường C, và mạng có 26 op nhỏ | L: 20 MMAC/s, **5 054 µs** mỗi bước int8 trên board B; S / M: 3 019 / 4 414 µs (E9-T10). Thời gian tăng theo số byte trọng số đọc từ PSRAM, 57–67 MB/s; 256 phép log mỗi bước ~0,2 ms 🔬 |

Chung cho hai ứng viên:

| Điểm | Chốt |
|---|---|
| Huấn luyện | tiếng Việt sạch trộn nhiễu của §1.2 cộng nhiễu phòng dùng, qua RIR, ở đúng lưới §3.1. Vào là công suất lối ra không gian của đường mô phỏng board (§1.2), đúng thứ khe nhận trên máy. **Một lượt học** cho RNNoise-16k và ba cỡ NSNet-16k trên cùng batch, cùng seed, cùng số epoch, split `ns/v<n>`; dùng **mọi mẩu tiếng sạch qua luật sạch và mọi file nhiễu đã sàng lọc, không trần giờ**. Common Voice không vào tập học: người nói của nó là giọng thử của `wake` và `command`; `val` và `test` là của `command/v1`. So bằng số sau int8 (§1.3). Batch trộn lúc học: worker của bộ nạp rút mọi lựa chọn và đọc nguồn trên CPU, nhiều luồng mỗi worker vì mỗi lần đọc E: qua 9P phải chờ; phép lọc (RIR, đáp ứng micro, trường khuếch tán, số hoá, `hpf` và STFT của khe) chạy cả batch trên GPU của lượt học, mỗi phép ở đúng độ chính xác bản numpy dựng `val` và `test`: phần tiếng nói qua các phép lọc trên cả ví dụ bằng float64 với phổ RIR float32 như `scipy` tính từ kho RIR float32, phần thu bằng float32. Hàm mất mát nén mũ 0,15 nâng nền làm tròn nằm ~120 dB dưới đỉnh tiếng lên, nên lọc phần tiếng bằng float32 làm loss lệch 0,4–1,7%; ở độ chính xác trên, loss của một batch khớp bản numpy trong 0,01%. Nhiễu tự thân rút trên GPU từ seed của chính ví dụ. Phép lọc là chỗ nghẽn khi chạy trên CPU (`measurements/afe/ns.md` §7) |
| Hàm mất mát | sai số giữa tiếng sạch và đầu ra trên phổ nén mũ c = 0,3, như Braun và Tashev (2020) học NSNet2: mỗi vạch (S^c − (g·X)^c)², với S, X là biên độ phần tiếng và của hỗn hợp, chia cho tổng công suất nén của hỗn hợp trong chuỗi; cùng một hàm cho mọi ứng viên. Đích lý tưởng là tỉ lệ biên độ S/X: chỗ không có tiếng nhiễu sót vẫn bị phạt theo gain mũ 0,6 nên mạng bị kéo xuống sâu, chỗ có tiếng đích không ép tiếng; gain lý tưởng dìm 37,6 dB ở quãng nghỉ, tiếng mất 0,15 dB. Hai hàm đã đo rồi bỏ: trọng số méo tiếng nói của Xia và cộng sự trên gain chưa nén (mạng chỉ dìm 18 dB ở quãng nghỉ trong khi đích là 41 dB), và cùng hàm ấy trên phổ nén, α = 0,7 (epoch 0 sâu hơn 2,7 dB nhưng tiếng mất 4,2 dB, vì đích ép cả vạch tiếng đang lấn nhiễu) (`measurements/afe/ns.md` §5) |
| Sàn | một sàn cho mọi bản của khe (ADR-0048): `afe/ns_floor_db`, gieo −12 dB từ `contracts/afe.yaml`, là `G_min` của OM-LSA và là chặn dưới mà `dsp_afe` áp lên gain của mọi mạng cắm vào khe; chuỗi Python áp y như vậy. Với sàn ấy UL-UNAS và GTCRN học sẵn giữ quãng lặng ngang OM-LSA (`measurements/afe/ns.md` §10.5). Với RNNoise-16k và NSNet-16k, cả gain lý tưởng chỉ dìm 11,5 dB ở sàn ấy, nên E9-T12 chấm thêm giá trị gieo −20, −30 dB và không sàn bằng thước §3.15; số `val` lúc học ghi không sàn |
| Trần cỡ | Mốc là `nsnet2` ESP-SR trên board B: 4 182 µs mỗi bước, 395 760 B PSRAM. NSNet-16k L hơn mốc 21% về thời gian và nằm trong mốc về PSRAM; chủ repo chọn L (ADR-0014): nhân 1 tới ~51% ở trường hợp nặng nhất, nhỉnh hơn mục tiêu trung bình 50% của §5.6; §6.1 và §6.6 tính 337 KB trong slot và 394 KB PSRAM cho `ns`. E9-T7 đo trên chuỗi thật có Wi-Fi; vượt nhịp thì lùi về M hay S, không kéo trọng số về RAM nội. Lớn hơn L phải kèm ADR mới |
| Chạy | GRU int8 của `esp-dl`. GRU ấy bắt đầu mỗi lần chạy từ `initial_h` hay từ 0, nên trạng thái ẩn của từng GRU là một cặp tensor vào và ra của mạng, chép lại sau mỗi bước; chạy dòng kiểm như `wake` (E11-T10): nhiều bước khớp từng bit mô phỏng cả chuỗi. Probe có trạng thái chạy trên board với trọng số ngẫu nhiên trong lúc học (E9-T10), trước khi lượng tử bản đã học. Phương án lùi: lớp dày và GRU int8 viết tay bằng C, như mã suy luận của RNNoise |
| Tiền và hậu xử lý | C thuần trong thư mục của ứng viên, soi gương `srpipe.tasks.ns`, bộ vàng có đối chứng âm (§3.14). Mạng ra logit, sigmoid tính ở hậu xử lý bằng float, vì int8 không biểu diễn được gain 1 |
| Trạng thái | trạng thái GRU và lịch sử đặc trưng nằm trong vùng trạng thái của khe; `reset` của khe xoá chúng và giữ mọi thứ `init` dựng từ cấu hình, nên `dsp_afe_reset` sau một chỗ hở `seq` dài không dựng lại gì, còn chỗ hở ngắn khe giữ nguyên (§4.5.5); trọng số và tensor của esp-dl nằm ở PSRAM của `ai_engine` |
| Chỗ đặt trọng số | bị chạm **mỗi khung**, nằm ở PSRAM như mọi model (§6.5); E9-T7 đo độ trễ đỉnh một khung của từng ứng viên |
| Vọng dư | bản đầu không đọc `echo_power`: chưa có loa thì chưa có vọng để học (E10). Sàn cộng vọng dư vào ước lượng nhiễu và dìm vạch vọng tới `ns.echo_floor_db`, nên chuỗi `"MMR"` chạy sàn tới khi bản được giữ học với phổ vọng dư |
| Dựng và cắm | Kconfig `AI_ENGINE_NS_BACKEND` đưa tối đa một mạng vào bản dựng (§4.5.2); `meta.json` của ảnh model khai mạng (§6.3). `svc_front` cấp vùng trạng thái của khe đủ cho sàn và cho mạng đã dựng, rồi cắm theo NVS `afe/ns_engine` (0 là sàn, 1 là mạng; gieo 0, đổi bằng `SET_CONFIG`, §6.2): mạng chỉ khi `ai_engine_ns_ops()` khác `NULL` và luật vọng dư ở trên cho phép, không thì sàn. Giá trị đổi lúc chạy thì `sach_task` đổi bản giữa hai khung bằng `dsp_afe_set_ns`, hàm ấy dựng lại trạng thái của bản mới |

**Luật chọn**: sàn, và hai ứng viên sau int8, chấm trên cùng vật liệu bằng thước quyết định của §3.15. Bản hơn sàn thì
giữ; cả hai hơn sàn thì giữ bản cao hơn, còn khi hai bản ngang nhau trong sai số của tập thử thì giữ bản rẻ hơn về µs
đỉnh và PSRAM; không bản nào hơn sàn thì bỏ cả hai và giữ sàn (Cửa 1). Thước chạy với `wake` và `command` đã học trên
chuỗi có sàn, trên phiên thu qua board có nhiễu, cho cả ba biến thể; chỉ bản thắng được học lại `wake` và `command` để
xác nhận. ADR ghi bảng ba cột, và bản được giữ thành mặc định của `AI_ENGINE_NS_BACKEND`.

**Ứng viên học sẵn: GTCRN và UL-UNAS** (E9-T15, E9-T16, E9-T19, E9-T20, §3.16, ADR-0047, ADR-0048). Chuỗi Python nhận một khe `ns` từ ngoài
(`ChainConfig.ns_slot`): mỗi bước khe nhận phổ phức 257 vạch của lối ra không gian và trả một gain ≤ 1 mỗi vạch, thay
sàn như khe của firmware. `SRPIPE_NS=gtcrn` hay `SRPIPE_NS=ulunas` trên môi trường của lệnh, không ở `.env`, như
`SRPIPE_CHIP`, cắm mạng ấy chạy dòng vào mọi chuỗi mà `device.listen` dựng, đúng như chip chạy: bản soi gương
`tasks/ns/gtcrn_mirror.py` hay `tasks/ns/ulunas_mirror.py` trên blob `ns_gtcrn` hay `ns_ulunas` mà khoá giữ, kiểm sha256
lúc nạp, nên phải `make ns-gtcrn-deploy` hay `make ns-ulunas-deploy` trước. Worker không nạp torch và chạy nhanh hơn bản
PyTorch: GTCRN ~6,5 ms một bước so với 9,3 ms, nhẹ hơn ~0,5 GB (`ns.md` §10.11); UL-UNAS ~5,3 ms so với 17,4 ms
(`ns.md` §10.12). StreamGTCRN và StreamULUNAS của PyTorch ở `tasks/ns/gtcrn.py`, `tasks/ns/ulunas.py` (các file ở commit
ghim, checkpoint DNS3 chính thức) chỉ còn để deploy kiểm bản soi gương trong `deploy.gain_atol`. `wake-board` và
`command-eval` nhờ thế chấm cùng phiên board, một lần với sàn và một lần với mạng, bằng thước của §3.15.
`SRPIPE_NS_FLOOR_DB`, chỉ đi cùng `SRPIPE_NS`, đặt sàn của gain mạng như NVS `afe/ns_floor_db` đặt trên chip: số dB nguyên
từ −128, giá trị nhỏ nhất kiểu i8 của khoá ấy giữ được, tới 0. Đặt −128 coi như không sàn. Không đặt thì giữ `ns.floor_db`
của `contracts/afe.yaml`. Bản dựng ở `processed/` chạy với `SRPIPE_NS` ghi động cơ ấy, và sàn của
`SRPIPE_NS_FLOOR_DB` khi có, vào `build.yaml` và manifest, và chỉ được coi là đã dựng cho đúng cặp ấy; bản không ghi là
của sàn. Phiên bản split dựng cho một động cơ mang tên động cơ, file split chép nguyên từ phiên bản gốc
(`wake/vung1_gtcrn` của `wake/vung1`), như phiên bản của chip khác (§3.14): bản dựng của động cơ này không bao giờ chạy tiếp, ghi đè hay đứng thay
bản của động cơ kia. Trên các phiên yên hiện có GTCRN thua sàn, vì checkpoint khử cả vang (`measurements/afe/ns.md` §10).

Chủ repo vẫn đưa GTCRN lên chip (22/11). Không bản lượng tử nào của esp-dl giữ được gain khi không học lại: lệch
7,6–47 dB (`ns.md` §10.3). Vì vậy `ai_engine/src/ns_gtcrn/` là GTCRN chạy dòng viết tay bằng C float32, trọng số float32
của checkpoint ghim là một mục của ảnh model, và `tasks/ns/gtcrn_mirror.py` là bản soi gương float32 bằng vòng lặp numba
theo đúng thứ tự cộng của C. Gain của khe là độ lớn của mặt nạ phức, chặn ở 1. Mặc định là sàn; NVS `afe/ns_engine` đổi
giữa sàn và GTCRN lúc chạy (bảng trên). Sau hai vòng tối ưu, sigmoid và tanh bốn làn rồi dạng ngắn hơn ở cả bản soi
gương (`ns.md` §10.8, §10.9), GTCRN tốn 11,4 ms một bước với trạng thái ở PSRAM và chạy kịp trong chuỗi thật của board B
(§10.10), nên bản dựng S3 mang GTCRN (`sdkconfig.defaults.esp32s3`, ADR-0049). Board C không mang mạng nào
(`sdkconfig.board_c` chọn `none`): chuỗi `MR` của nó có tham chiếu loa nên khe chạy sàn theo luật echo, và trọng số cùng
trạng thái của GTCRN, ~255 KB PSRAM, để board C còn 62 KB sau camera và `detect`, console và bắt tay Wi-Fi không cấp phát
được (`measurements/board_c.md` §8). `afe/ns_engine` gieo 0 tới khi `wake` học
lại trên chuỗi có GTCRN (split `wake/vung1_gtcrn`) thắng bản đang dùng trên phiên board; khi ấy `ns.engine` của
`contracts/afe.yaml` thành 1 cùng lúc với deploy bản ấy, sau khi `command` được chấm trên cùng chuỗi.

UL-UNAS (ADR-0048) là mạng kế tiếp của cùng tác giả, cùng lưới 512 điểm bước 256, cùng ERB và hai khối DPGRNN; vào là
log10 độ lớn, ra là mặt nạ thực. Chấm như trên, gain chặn dưới ở sàn chung, nó bắt 32/35 "vừng ơi" so với 33/35 của
sàn và 29/35 của GTCRN cùng sàn (`ns.md` §10.5). Nó đọc ~590 KB trọng số mỗi bước, mà bus PSRAM của S3 chỉ đọc ~90 MB/s,
nên không vừa nhịp S3 (23,2 ms, §10.9): UL-UNAS là mạng của S31, GTCRN của S3 (ADR-0049). `tasks/ns/ulunas_mirror.py`
là bản soi gương float32 của `ai_engine/src/ns_ulunas/` và là khe mà `SRPIPE_NS=ulunas` chạy trong chuỗi Python; mục
trọng số là `ns_ulunas`. UL-UNAS học với cửa sổ Hann thường, nên vạch
căn Hann của khe nhân với tỉ số tổng hai cửa sổ trước khi vào mạng; bỏ hệ số ấy không đổi điểm nào. Không lượng tử: chỉ xét
lại int8 khi bản int8 cho cùng điểm và gain lệch bản float dưới 1 dB. Fork S31 dựng `ulunas` (KẾ HOẠCH S31).

### 3.10 `vad` và `agc`

**`vad` đứng trước `agc`**, cả hai sau `istft`, cùng một khung.

`vad` — GMM hai lớp trên log năng lượng sáu dải, theo thiết kế VAD của WebRTC; kéo dài **240 ms** sau
khung nói cuối để không cắt cụt âm cuối. Đọc tín hiệu **chưa qua AGC**, vì đặc trưng của nó là năng
lượng tuyệt đối. Thước (TỔNG QUAN V5.1.4): hơn ngưỡng năng lượng trần bằng F1 mức khung trên tập có
nhãn, ghi riêng tỉ lệ bỏ sót và báo nhầm.

Module là bản float32 của thuật toán WebRTC (`common_audio/vad`, giấy phép BSD-3, ghi ở
`firmware/third_party/webrtc_vad/`), chạy mỗi bước 16 ms:

| Phần | Cách làm |
|---|---|
| Vào | bước sạch nhân 32 768, vì mô hình WebRTC học trên thang `int16` |
| Hạ mẫu | 16 → 8 kHz bằng cặp lọc thông tất nửa dải của WebRTC: 128 mẫu mỗi bước, nằm giữa khung 10 ms và 20 ms của nó |
| Sáu dải | cây lọc thông tất tách đôi: 80–250 Hz (lọc thông cao 80 Hz ở 500 Hz), 250–500 Hz, 500–1 k, 1–2 k, 3–4 k, 2–3 k theo chỉ số dải 0–5; 8, 8, 16, 32, 32, 32 mẫu mỗi bước. Nửa 2–4 kHz bị đảo phổ khi hạ mẫu, nên dải 4 của WebRTC là 3–4 kHz và dải 5 là 2–3 kHz, ngược với chú thích trong mã của nó; bảng GMM học trên chính mã ấy nên thứ tự giữ nguyên. Trên 4 kHz không dùng, như WebRTC |
| Đặc trưng | 10·log₁₀ năng lượng dải cộng bù từng dải; log₂ lấy tuyến tính trong mỗi quãng tám như WebRTC |
| GMM | hai Gauss mỗi dải cho mỗi lớp, bảng khởi đầu của WebRTC; mật độ dùng 2^x tuyến tính từng quãng rồi làm tròn xuống bội của 1/1024 như dạng Q10 của WebRTC, nên bằng 0 từ 2⁻¹⁰, tức khoảng 3,7σ; tỉ số hợp lý mỗi dải là hiệu phần nguyên log₂ của hai tổng, tổng bằng 0 tính là 2⁻²⁸ |
| Quyết định | một dải vượt ngưỡng riêng, hoặc tổng có trọng số vượt ngưỡng chung; ngưỡng theo `aggressiveness` 0–3 lấy cột 20 ms của WebRTC, cột gần bước 16 ms nhất. Đổi mức lúc chạy (`SET_CONFIG`, `afe/vad_mode`) chỉ đổi hai ngưỡng, như `WebRtcVad_set_mode`: mô hình đã thích nghi, vết cực tiểu, hangover và bộ lọc ở lại |
| Thích nghi | chỉ khi tổng năng lượng các dải > 10; lớp nhiễu học khi không nói, lớp nói học khi nói; trung bình nhiễu kéo về mức tối thiểu trượt (16 giá trị nhỏ nhất của 100 bước gần nhất); hai lớp giữ cách nhau và trong giới hạn, đúng hằng số hiệu dụng của WebRTC |
| Kéo dài | 240 ms (15 bước) thay cho bộ đếm kéo dài của WebRTC |

Ba phép xấp xỉ (log₂, 2^x, phần nguyên của tỉ số) giữ nguyên vì ngưỡng của WebRTC được chỉnh trên chính chúng; chúng chỉ
cần `frexp`, `ldexp`, `floor` và phép tính cơ bản, nên C khớp bản soi gương từng bit mà không phụ thuộc `logf`/`expf` của
từng libm. Các hệ số thích nghi của WebRTC tính theo **khung**, dùng chung cho khung 10–30 ms; module giữ chúng theo **bước**,
nên là ngoại lệ có chủ ý của luật hằng thời gian tính bằng giây (§3.1). Mọi bảng và hằng số nằm ở `vad:` của
`contracts/afe.yaml`. Độ trung thành kiểm không cần nhãn: bản soi gương chạy ở khung 20 ms, cộng bộ đếm kéo dài của WebRTC,
so từng khung với gói `webrtcvad` gốc (nhóm `dev` của `ml/`).

`agc` — hai tầng:

| Tầng | Việc | Chốt |
|---|---|---|
| Chậm | kéo mức lời nói về đích | đích −26 dBFS; lên 3 dB/s, xuống 6 dB/s; **chỉ thích nghi khi `vad = 1`**, im lặng thì đóng băng gain |
| Nhanh | chặn đỉnh | nhìn trước 4 ms (64 mẫu), trần −3 dBFS |

Đóng băng gain lúc im là thứ ngăn AGC khuếch đại nhiễu nền lên mức lời nói giữa hai câu. Thước (TỔNG
QUAN V5.1.3): mức ra trong ±3 dB quanh đích với mức vào từ −50 tới −10 dBFS; không cắt đỉnh; không dao
động chu kỳ.

| Phần | Cách làm |
|---|---|
| Mức lời nói | trung bình công suất của các bước `vad = 1` ở **đầu vào**, một cực hằng thời gian `level_tau_s` 2 s, chỉ trên các bước không thấp hơn mức hiện tại quá `level_gate_db` 10 dB, cùng ý với mức hoạt động của ITU-T P.56: `vad` gắn cờ cả khoảng nghỉ giữa từ và phần kéo dài, không có cổng thì mức ước thấp 1–3 dB và gain cao theo. Cổng 15,9 dB của P.56 làm cho đường bao của chính tín hiệu, không cho các bước `vad` gắn thừa: với nó đầu ra vẫn to hơn đích 1,2 dB, với 10 dB còn 0,8 dB. Khi mọi bước nói đều dưới cổng (người nói nhỏ hẳn đi), mức tụt `level_fall_db_per_s` 1 dB/s cho tới khi bắt lại. Mức khởi đầu là đích trừ `gain_max_db`, để tiếng −50 dBFS qua cổng ngay; gain vẫn bắt đầu ở 0 dB |
| Gain chậm | gain đích = √(công suất đích / mức lời nói), kẹp trong `gain_min_db` … `gain_max_db` (−20 … +30 dB, đủ cho vào −50 … −10 dBFS); gain đi về đích tối đa ×10^(3·0,016/20) mỗi bước lên, ×10^(−6·0,016/20) mỗi bước xuống, không vượt đích; áp một số cho cả bước |
| Chặn đỉnh | tín hiệu sau gain chậm trễ `lookahead_ms` (64 mẫu); gain cần cho mỗi mẫu = trần / \|x\| khi vượt trần −3 dBFS, không thì 1; lấy cực tiểu trượt trên 65 mẫu, hồi phục tuyến tính về 1 trong `release_ms` 50 ms, rồi trung bình hộp 65 mẫu. Mọi mẫu trong cửa sổ trung bình đều ≤ gain cần của mẫu đỉnh, nên mẫu ra không vượt trần |
| Số học | hằng số tuyến tính (công suất đích, bước lên xuống, giới hạn gain, hệ số làm trơn) tính một lần lúc init bằng double rồi làm tròn; mỗi bước chỉ còn nhân, cộng, chia, `sqrt`, nên C khớp bản soi gương từng bit. `gain_db` báo ra khung là 20·log₁₀ của gain chậm. Cực tiểu trượt là hàng đợi đơn điệu, trung bình hộp là tổng chạy cộng lại từ đầu mỗi bước: O(1) mỗi mẫu cả khi chặn đỉnh liên tục, vì quét lại cửa sổ 65 mẫu mỗi mẫu tốn tới 25 ms một bước trên board |

Trên tín hiệu dừng gain hội tụ về đúng đích rồi đứng yên (bước cuối dừng tại đích, không vượt), nên không có chu kỳ.
Mọi số ở `agc:` của `contracts/afe.yaml`.

`agc` chỉ tốt bằng cờ `vad` gác nó. `vad` của WebRTC chặn trung bình mô hình nhiễu ở 67–72 dB thang `int16` mỗi dải, nên
nền ồn to hơn cỡ −40 dBFS bị coi là lời nói; ở mức 0, nền ồn trắng −30 dBFS được gắn cờ gần như liên tục và `agc` thích
nghi trên nhiễu. Đo trên cảnh VIVOS, τ 0,5 s để gain bám cả chênh mức giữa các câu, lệch đích tới 4–7 dB; τ 2 s với
`vad` mức 2 giữ mọi mức vào −50 … −10 dBFS trong ±3 dB (`docs/measurements/afe/agc.md`). Vì thế mức mặc định gieo cho
NVS `afe/vad_mode` là **2**, ở `vad.aggressiveness` của `contracts/afe.yaml`.

Khi `bss` là khối không gian (§3.8), một thể hiện `vad` thứ hai, cùng mức, chạy trên trung bình hai micro sau `hpf`
ngay trong miền thời gian, chỉ để `doa` biết lúc có tiếng; nó không vào `agc` hay khung ra. `resume` xoá bộ lọc tách
dải của nó, `reset` đưa nó về như sau `init`, như thể hiện chính.

**`vad` học: nhánh `vad`, Silero VAD (E9-T14).** GMM không tách lời nói với nhạc, ồn hay lời nhỏ
(`measurements/afe/vad.md` §5, §6). Silero VAD 6.3 (Silero Team, MIT, gói PyPI `silero-vad==6.3` ở extra `silero` của
`ml/`) dẫn mọi bộ dò công khai đã chấm: F1 0,821 so với 0,765 của GMM mức 2 trên cảnh có nhãn (§7 của file đo), mẩu một
mình đủ tiếng 75% so với 60% khi cắt cửa sổ như board (§8). VADNet của ESP-SR là thư viện đóng, không vào sản phẩm
(CLAUDE.md §6); nó chỉ là mốc, chấm trên board qua job `VADNET` của `espsr_compare`.

| Mục | Chốt |
|---|---|
| Mạng | `silero_vad_16k_op15.onnx` của gói, sha256 ghim ở `configs/models/vad.yaml`; 309 633 tham số |
| Một lượt | 32 ms: 512 mẫu mới sau 64 mẫu ngữ cảnh của lượt trước, 64 mẫu cuối đệm phản xạ như đồ thị gốc |
| Front end | `dsp_spec/silero_front`, thuần, float32: STFT của đồ thị gốc là một tích chập 258 kênh mà trọng số đúng là cửa sổ Hann tuần hoàn nhân DFT 256 điểm (lệch 3·10⁻⁸), nên là bốn FFT 256 điểm bước 128 dưới cửa sổ lấy từ ONNX ghim, rồi độ lớn 129 vạch; khớp tích chập gốc tới 5·10⁻⁷ |
| Mạng | phần sau STFT: bốn tích chập và ReLU trên độ lớn, LSTMCell 128, phép chiếu ra và sigmoid; `h`, `c` của LSTM vào và ra mỗi lượt; ~415 nghìn phép nhân-cộng một lượt, ~13 triệu một giây |
| Đầu vào | tiếng ra của chuỗi, đọc theo một trong hai cách thang cùng đo: trước `agc` như GMM (tiếng ra chia lại độ lợi `agc` của từng bước) hay sau `agc` (`quant.input`) |

Nhánh đi đúng quy trình đưa model lên chip của §3.14:
1. `make vad-import`: file ONNX đúng bản ghim thành một run ở `artifacts/vad/runs/`. `tasks/vad/model.py` viết lại mạng
   sau STFT bằng torch cho esp-dl, không đổi phép tính float: LSTMCell thành hai Gemm và các cổng, `h` và `c` thành
   hai cặp cổng vào ra. Front end `srpipe.dsp.spec.silero_front` cộng mạng ấy lệch onnxruntime trên cả đồ thị gốc
   không quá `rewrite_rtol`. STFT ra khỏi đồ thị vì bình phương của độ lớn có dải động gấp đôi biên độ, vượt cả
   int16: lượng tử STFT trong đồ thị, kể cả toàn int16, lệch float xa (`measurements/afe/vad.md` §9).
2. Đúng: `make vad-timing`, rồi `make ai-unit-vad RUN=<run> ROW=timing`: `model->test()` khớp mô phỏng ở đồ thị và mọi
   bản cắt, rồi các lượt liền của một phiên, trạng thái của board đưa ngược, khớp mô phỏng đến từng số nguyên. Trạng
   thái ra của lượt này là trạng thái vào của lượt sau, nên một bước lệch lớn dần: mô phỏng tính tích và tổng int16 như
   chip (`conv_s16_as_espdl`, `gemm_s16_as_espdl`, `mul_s16_as_espdl` của `esp_ppq_patches`), sigmoid và tanh int16 là
   bảng bước `quant.lut_step` như esp-dl chạy, op int16 khác giữ kernel của esp-dl (`NO_INT16_TABLES`), mỗi trạng
   thái vào và ra cùng số mũ như các mạng GRU của khe `ns` (§3.9).
3. Nhanh: `make speed BRANCH=vad RUN=<run>`: giờ từng op của esp-dl từ log bản dò, rồi vá xuất giữ mọi số nguyên,
   hàng W8A16 (trọng số 8 bit, kích hoạt 16 bit) cho các Gemm đọc trọng số từ PSRAM mỗi lượt, và op riêng `LstmCell`
   (§3.14 bước 2.5) thay chuỗi mười tám op nhỏ của ô LSTM và đầu ra.
4. Chất lượng: `make vad-ptq` (bậc 1–2, bốn cách hiệu chuẩn), `make vad-mixed` (bậc 3, theo loại hàng: int16 cho k op
   đứng đầu theo sai số từng lớp của ESP-PPQ, hàng int16 đặt tên, các bước bảng `quant.lut_steps`, hàng W8A16
   `quant.w8a16_rows`), bậc 4 QAT chỉ khi chủ repo cho học. Hiệu chuẩn trên phiên `train` của bản dựng `command`
   `quant.build` mô phỏng lại, trạng thái float đưa ngược lại. Mỗi hàng chạy dòng trên phiên `val` mô phỏng lại, trạng
   thái lượng tử đưa ngược lại, cắt cửa sổ như board (§1.2) và đo bằng thước của `measurements/afe/vad.md` §8. Cửa của
   nhánh: hàng kém float không quá `quant.gate_whole_points` điểm ở mẩu một mình đủ tiếng và không quá
   `quant.gate_missed_points` điểm ở mẩu không chạm. Bốn mươi phiên chỉ có 320 mẩu, một điểm của cửa là ba mẩu, nên
   các hàng thang để lại gần cửa được `make vad-confirm` chấm lại trên mọi phiên `val` (`quant.confirm_sessions`)
   trước khi chọn.
5. Chốt: ADR-0052 ghi hàng, bậc và cách đọc đầu vào; giờ và PSRAM vào `latency.md`.

**Ghép vào chuỗi** (ADR-0052, ADR-0057). Mạng thay cờ ở hai việc của nhân 0: cờ mà `svc_listen` cắt cửa sổ lệnh theo, và cờ
quyết lúc dừng lời ghi chú (§3.19). `agc` vẫn chạy theo cờ GMM của `dsp_afe` ở nhân 1: nó cần cờ của chính bước đang qua, còn
mạng chạy ở nhân 0.

| Mục | Chốt |
|---|---|
| Chỗ chạy | `nhan_task`, nhân 0, trong `svc_listen_feed`: hai bước liền của tiếng ra (sau `agc`, đúng đầu vào `post_agc` của thang) thành một lượt 512 mẫu → `dsp_spec/silero_front` → `ai_engine_vad_step`. Không ở nhân 1: hai đồ thị esp-dl chạy trên hai nhân làm hỏng nhân 0 (`measurements/latency.md` §33) |
| Cờ | lời khi xác suất của lượt ≥ `vad.net_threshold` của `contracts/afe.yaml` (0,5, ngưỡng hàng `post_agc` ở `vad.yaml`; deploy từ chối khi hai số lệch), giữ `vad.hangover_ms` như cờ GMM. Bước đầu của một cặp mang quyết định của lượt trước, bước sau mang lượt vừa chạy: nhân quả, trễ tối đa một bước; `quant.per_hop` của bản soi gương theo đúng luật ấy |
| Bước điếc, đứt `seq` | bước điếc (loa đang kêu, §5.4) có cờ 0 như GMM, còn mạng và bộ giữ vẫn chạy. Đứt `seq` thì front, trạng thái LSTM, nửa lượt đang gom và bộ giữ về đầu, cùng lúc với STFT của `svc_listen` |
| Lời ghi chú | hop chép vào `sb_note` (§3.19) không vào `svc_listen_feed`, nên `nhan_task` gọi `svc_listen_note_speech`: chính mạng, front và bộ giữ ấy chạy tiếp trên hop, đứt `seq` thì về đầu, và cờ của hop là cờ mạng. Cờ GMM báo lời ở 57–95% số bước không có chữ của các lời ghi chú trong phòng ồn, nên lời ghi chú chạy tới 30 s (`measurements/board_c.md` §13). Lúc đăng ký giọng hop vào cả hai, mạng không chạy hai lần trên một hop, cờ là của GMM: lời đăng ký chỉ dừng bằng `NOTE_STOP` (§10.18). Bản dựng không có mạng, hay `afe/vad_engine` 0, thì vẫn là cờ GMM |
| Không đổi | `agc`, `afe_stats` và luồng tiếng vẫn mang cờ GMM |
| Chọn lúc dựng | Kconfig `AI_ENGINE_VAD_BACKEND` (`none` \| `silero`, §4.5.2), `make VAD=` (§4.5.8); ảnh model chỉ mang hàng `vad_silero` khi bản dựng mang mạng (§6.3) |
| Chọn lúc chạy | NVS `afe/vad_engine` (0 GMM, 1 mạng; gieo 1 từ `vad.engine`), đổi bằng `SET_CONFIG` (§7.3). `nhan_task` đổi giữa hai bước, và sang mạng thì mạng bắt đầu từ trạng thái 0. Bản dựng hay ảnh không có mạng từ chối 1 và chạy GMM |
| Bộ nhớ | đồ thị chép vào PSRAM (chủ repo 14/12: không đọc từ flash, 8 959 µs so với 3 698 µs một lượt), tensor 21,5 KB ở PSRAM, front ở vùng `svc_listen` lấy lúc init; board C lấy chỗ bằng cách bỏ `sb_stream` (§6.6) |
| Giờ | ~4,1 ms mỗi lượt 32 ms ở nhân 0 (mạng 3,7 ms, front 0,4 ms), ~13% nhân 0 🔬; trên board C chặng `detect` của một lần chụp dài thêm 2–2,6 s, vì phần giải JPEG ở mức ưu tiên 1 chờ `nhan_task` (`board_c.md` §9) |

### 3.11 Đặc trưng và `wake`

**Đặc trưng** — log-mel 80 dải (ADR-0017) từ một `rfft` 512 trên tín hiệu ra của `dsp_afe`, cùng lưới §3.1. Tham số của log-mel
và của cao độ nằm ở `contracts/listen.yaml`, nguồn chung cho `svc_listen` trên board, đường mô phỏng board và mọi nhánh
ml, nên board tính đúng đặc trưng mạng đã học. Số dải là một con số ở đó: đổi nó là sinh lại code, dựng lại firmware
và mô phỏng vào một phiên bản `processed` mới; `svc_listen` lúc khởi động kiểm model lệnh nhận đúng số dải ấy cộng ba
chiều cao độ, lệch thì từ chối chạy. Chuẩn hoá trung bình và phương sai theo **thống kê lúc huấn luyện**; thống kê ấy nằm **trong ảnh model**
(§6.3) chứ không nằm trong code, nên model và thống kê không thể lệch nhau (TỔNG QUAN V5.5.4).

**Cao độ vào `command`.** Tiếng Việt có thanh là âm vị (TỔNG QUAN §3.2), và dải mel thô ở vùng 100–300 Hz nơi F0
nằm. `command` `ctc` đọc log-mel 80 cộng ba chiều cao độ (log F0, delta, độ hữu thanh) của SwiftF0 chạy dòng
(`dsp_spec/swift_front`, nhánh `pitch` của `ai_engine`, `dsp_spec/swift_dims`; bước 3.4 dưới): mọi số đã
công bố cho ngôn ngữ có thanh đều thấy cao độ hạ lỗi, ở tiếng Việt khoảng 18% tương đối (ADR-0010); 80 dải làm F1, F2
của các cặp nguyên âm ă/â, ơ/ô/o mịn gấp đôi 40 dải, như fbank 80 chiều của MultiNet7 (ADR-0017). `command` `kws`
cũng đọc đủ 83 chiều ấy (§3.12). `wake` đọc log-mel 80 không cao độ, vì lỗi của nó nằm ở dữ liệu dương chứ không ở
thanh. Model khai đặc trưng nó đọc trong `meta.json` (§6.3).

**Bộ dò Kaldi** (`dsp_spec/pitch`) không còn trên đường nghe từ 29/10 (bước 3.5 dưới): nó còn bộ vàng và bench, tham số ở
mục `kaldi_pitch` của `contracts/listen.yaml`, giá 1,98 ms mỗi bước (`measurements/pitch.md` §3). Nó là bộ dò cao độ
của Kaldi (Ghahremani và cộng sự, 2014; `feat/pitch-functions.cc`) ở chế độ chạy dòng
không trễ của chính Kaldi (`max_frames_latency` 0), giữ mọi hằng số mặc định: hạ về 4 kHz qua lọc sinc cắt 1 kHz; NCCF
trên cửa sổ 25 ms ở mọi độ trễ nguyên, một bản có "ballast" theo năng lượng trung bình của `ballast_window_s` (2,0 s)
gần nhất (khung lặng ra gần 0) để dò, một bản không để đo độ hữu thanh; nội suy sinc lên 417 độ trễ cấp số nhân bước 0,5% từ 1/400 đến 1/50 s;
Viterbi với giá cục bộ `1 − NCCF + 10·L·NCCF` và phạt nhảy `0,1·ln²(1,005)·Δ²`, mỗi bước ra ngay trạng thái rẻ nhất.
Ra ba chiều như Kaldi: độ hữu thanh `2·((1,0001 − c)^0,15 − 1)`; log F0 trừ trung bình có trọng số xác suất hữu thanh,
×2; delta ±2 khung của log F0, ×10. Chỉ khác Kaldi ở chỗ chạy dòng buộc phải khác: bước khung là bước của lưới (16 ms
thay 10 ms); trung bình và delta chỉ dùng khung đã có, đúng như Kaldi thấy ở khung mới nhất khi chạy dòng — trên đường
Viterbi truy ngược từ trạng thái rẻ nhất của khung ấy, nên giữ con trỏ lùi của 48 khung gần nhất; không cộng nhiễu ngẫu
nhiên vào delta, việc ấy thuộc tăng cường lúc học; không tính lại 500 khung đầu khi ước lượng năng lượng đổi: bộ dò
chạy liền từ lúc luồng bắt đầu, nên chỉ 8 s đầu sau khi bật chịu phần ấy; và năng lượng của ballast lấy trên
`ballast_window_s` gần nhất chứ không từ lúc bắt đầu. Bộ dò chạy liền hàng giờ trên board mà mỗi phiên học chỉ vài chục
giây, nên năng lượng từ lúc bắt đầu là cả giờ phòng yên trên board và một phiên nhiều tiếng nói lúc học: Cửa 3 từ 86
xuống 82/112 khi phiên có 300 s phòng yên chạy trước (`measurements/command.md` §12.8). 2,0 s bằng phần trước câu của
cửa sổ `command`, nên ở một lệnh ballast gần như của Kaldi chạy từ đầu cửa sổ, và giống hệt nhau trên board và lúc học
(chủ repo 05/10). Min của Viterbi lấy bằng biến đổi khoảng cách thay phép dò có chặn
của Kaldi: cùng một min, thời gian tuyến tính theo số trạng thái. Trên bài của Kaldi, cao độ và độ hữu thanh ấy hạ WER
tiếng Việt từ 71,3% xuống 65,6%, hơn getf0 và SAcC; bản chạy dòng được đo trên VIVOS test so với chính Kaldi, qua kalpy trong image Docker của bộ căn
mốc (`ml/afe_ref/kaldi_pitch/run.py`, gọi từ `srpipe/metrics/pitch.py`): lượt đầu chạy dòng không trễ phải trùng trong
`ballast_window_s` đầu của mỗi câu, bản
đọc cả tệp là đích để đo; `compute_kaldi_pitch` của torchaudio không dùng được, lớp ma trận của nó làm hỏng Viterbi
(`docs/measurements/pitch.md`). Bộ dò của sản phẩm, nay là SwiftF0, chạy trong `svc_listen` mỗi bước trên tín hiệu sạch
ở mọi trạng thái, liền như log-mel, chỉ đặt lại khi luồng đứt, và giữ ba chiều ra trong vòng đệm cùng log-mel: cửa sổ
`command` đọc cao độ đã có thay vì tính lại từ đầu cửa sổ, nên mở cửa sổ sớm không làm chậm quyết định (§5.4), và nhánh
khác như `wake` đọc được khi cần (chủ repo 05/10).

**Lượt thử bộ dò SwiftF0** (E11-T12, chủ repo duyệt 07/10). Bộ dò trên sai 16–58% khung ở âm tiết đầu của lệnh và 0–16%
ở âm tiết sau, trên đầu ra của chuỗi như trên micro thô: đường Viterbi chạy dòng nối từ nền trước câu vào âm tiết đầu.
Thanh của âm tiết đầu vì thế đến mạng sai, dù v7 có nghe đường nét của nó, cả trên giọng chủ repo: mang khuôn F0 của
"bật", 27 trên 32 câu "tắt" đúng thành sai (`measurements/command.md` §12.18, §12.20). Bộ dò quyết từng khung không có
đường nối ấy; trong bốn bộ đo trên tín hiệu board, SwiftF0 (Nieradzik 2025: 95 842 tham số, STFT 1024 bước 256 ở
16 kHz; gói `swift-f0` MIT) giữ thanh của âm tiết đầu tốt nhất ở cả giọng chủ repo lẫn `val`, nhưng nguyên cỡ nặng gấp
chục lần sức esp-dl trên board. Lượt thử chỉ đổi ba chiều cao độ của đường mô phỏng và của Cửa 3, rồi học `command/v8`
đúng công thức v7, riêng hay cùng hoán đổi thanh tuỳ phép kiểm lật F0 dưới đây, để biết mạng có dùng thanh khi thanh
đến được, trước khi làm bộ dò cho chip:
- độ hữu thanh là độ tin của SwiftF0 qua phép biến đổi Kaldi dùng cho NCCF, ×2; log F0 của khung có độ tin từ 0,5 trở
  lên, nội suy thẳng qua khung không tiếng, trừ trung bình theo độ tin của các khung có tiếng trong 0,75 s trước và
  0,4 s sau, ×2; delta ±2 khung, ×10: ba chiều và thang như Kaldi;
- 0,4 s nhìn sau nằm trong 0,4 s `utterance.gap_s` board vốn chờ trước khi chốt câu, nên không thêm trễ quyết định;
- tham số ở mục `pitch_source` của `configs/models/command_ctc.yaml`; run học với nó ghi `listen_hash` 0, nên
  `make ctc-deploy` từ chối, vì board chưa tính được đặc trưng ấy.

**Phép kiểm lật F0** (`tasks/command/ctc/tone_flip.py`, `make ctc-tone-flip`; chủ repo duyệt 07/10), trước mọi lượt
học tiếp. Trên `val`, âm tiết đầu của v7 kém các âm tiết sau 8 điểm thanh đúng, và trên board "tắt" hỏng đều bị nghe
thành "bật". Còn hai cách hiểu. Hoặc bộ dò không đưa thanh tới mạng. Hoặc mạng học đoán thanh của âm tiết đầu từ âm
đoạn và các từ theo sau, một đường tắt: ở câu đọc thanh gần như luôn suy được từ chúng, nên dữ liệu học không buộc mạng
nghe F0. Số đã có không tách được hai cách hiểu: chênh 81,4 với 76,0% của nhánh A và C ngày 05/10 nằm trong sai số của
166 câu; giữ ba chiều cao độ ở trung bình thì v7 mất 11 điểm thanh đúng ở âm tiết đầu; còn phép đổi riêng mức F0 trên
giọng chủ repo chỉ lật 5/46 quyết định, lẫn với lỗi của Kaldi ở âm tiết đầu trên tiếng board (`measurements/command.md`
§12.3, §12.17, §12.18). Phép kiểm không học lại:
- câu `val` của split của run, cửa sổ chỉ chứa một mẩu; mốc từng âm tiết bằng bộ căn ở trên, chạy trên mẩu khô; hai vị
  trí: âm tiết đầu, và âm tiết vần tắc đầu tiên sau nó, khi âm tiết là vần tắc thanh sắc hay nặng;
- trên mẩu khô, đường F0 của âm tiết thay bằng khuôn của thanh kia ở cùng vị trí, bằng overlap-add của Praat (giữ
  formant); khuôn là đường F0 trung vị của thanh ấy ở vị trí ấy trên chính các câu được chọn, tính bằng nửa cung so
  với trung vị F0 của người nói, ở `points` điểm chia đều quãng có tiếng của âm tiết. Sắc đi lên, nặng đi xuống, nên
  đổi cả đường nét chứ không chỉ mức; tính theo người nói nên giọng nào cũng ở trong dải của chính nó. Đối chứng là
  cùng phép tổng hợp lại với F0 giữ nguyên;
- bỏ âm tiết mà Praat gọi có tiếng dưới `voiced_share` số khung, hay có tiếng ngắn hơn `min_voiced_s`: tiếng kẹt và
  chu kỳ không đều, những chỗ overlap-add cần chu kỳ sạch;
- mỗi phiên `val` chứa câu được chọn mô phỏng lại như bản dựng (cùng seed, phòng, nhiễu, chuỗi và bộ dò cao độ của bản
  dựng), mỗi vị trí, mỗi cách một lần; phiên đầu mô phỏng thêm một lần không đổi gì và phải trùng từng byte đặc trưng
  đã dựng;
- mỗi âm tiết hai số. Đặc trưng có theo không: ba chiều cao độ trên quãng có tiếng của âm tiết dịch bao nhiêu so với
  đối chứng, căn bậc hai trung bình bình phương theo độ lệch chuẩn lúc học, tức đơn vị mạng đọc. Mạng có theo không:
  điểm CTC của nhãn mang thanh kia trừ điểm của nhãn mang thanh gốc, lật khi dương.

Tham số ở mục `tone_flip` của `configs/models/command_ctc.yaml`. Quyết định so âm tiết đầu với âm tiết sau, vì ở âm tiết
sau thanh đến được mạng (bộ dò sai 0–16% khung, §12.18). Hai phép so: độ dịch đặc trưng trung bình, và phần âm tiết lật
thêm so với đối chứng:
- đặc trưng ở âm tiết đầu dịch dưới một nửa của âm tiết sau: thanh đổi không tới mạng ở âm tiết đầu, do bộ dò hay do
  chuẩn hoá chỉ nhìn về trước, nên phép kiểm không nói gì về mạng. Học `command/v8` riêng, rồi chạy lại phép kiểm trên
  v8;
- đặc trưng dịch từ một nửa trở lên, âm tiết đầu lật thêm từ một nửa của âm tiết sau trở lên: mạng dùng thanh khi thanh
  tới, lỗi trên board nằm ở bộ dò. Học `command/v8` riêng;
- đặc trưng dịch từ một nửa trở lên, âm tiết đầu lật thêm dưới một nửa của âm tiết sau: đường tắt. Học một lượt
  `command/v8` cùng hoán đổi thanh, không học v8 riêng.

Trên v7 (07/10) đặc trưng ở âm tiết đầu dịch 1,55 so với 1,09 độ lệch chuẩn của âm tiết sau, lật thêm 0,68 so với
0,91: nhánh thứ hai, học `command/v8` riêng (`measurements/command.md` §12.20).

**Hoán đổi thanh lúc học** (`core/repitch.py`), chỉ khi phép kiểm, trên v7 hay trên v8, chỉ ra đường tắt. Vần tắc chỉ
mang sắc hoặc nặng (§3.12), và ở đó hai thanh khác nhau chủ yếu ở đường F0 (giọng chủ repo: 200 so với 131 Hz ở "tắt"
và "bật"). Thanh ở vần mở khác nhau cả ở độ dài và tiếng kẹt, F0 một mình không đổi được chúng. Một tỉ lệ ở cấu hình của
các mẩu `train` có âm tiết vần tắc thanh sắc hay nặng, mỗi mẩu sinh một bản tổng hợp lại bằng đúng phép đổi của phép
kiểm, khuôn đo trên `train`:
- âm tiết đổi là âm tiết đầu khi nó là vần tắc, không thì một âm tiết vần tắc rút theo seed: chỗ hỏng là âm tiết đầu;
- nửa số bản đổi sang khuôn của thanh kia và đổi dấu thanh trong lời, nửa kia tổng hợp lại với F0 giữ nguyên và giữ
  lời, để dấu vết của phép tổng hợp không nói gì về nhãn. Nhãn là 44 đơn vị âm vị cộng thanh, không từ điển, không mô
  hình ngôn ngữ, nên âm tiết không nghĩa như "tặt" vẫn là nhãn đúng;
- âm tiết bỏ như phép kiểm bỏ: thanh nặng có kẹt đổi sang sắc vẫn mang kẹt;
- mẩu FLAC 16 kHz ở `interim/tone_swap/<kho>/`, lời mới cùng mã người nói gốc ở `interim/tone_swap/<kho>.tsv`, bộ đọc
  mục tìm ở đó như ở `interim/spans/` (§1.2); split liệt kê chúng ở file `train_tone_swap`, chỉ trong `train`, như
  tiếng tổng hợp (§1.3); các file split khác móc log-mel của bản dựng trước qua `simulate.mel_from`;
- chủ repo nghe vài chục cặp trước khi dựng cả kho.

**Chấm run của lượt thử**, v8 riêng hay cùng hoán đổi. `make ctc-watch RUN=<run>` chạy song song lượt học và ghi vào
thư mục run. Mỗi mốc `train.eval_every`: Cửa 3 (các phiên 07/10), "tắt" và "bật" tách riêng, nhận đúng ở δ₁ 200 ‰ và δ₂
50 ‰. Mỗi mốc thứ hai thêm phép đổi F0 giữ formant trên giọng chủ repo (`tone_flip owner`, §12.20), chấm cả "tắt" và
"bật" của 28/09 như thu. Cùng lượt nghe như thu, phép ấy quyết lại mọi câu với chiều độ hữu thanh giữ ở trung bình lúc
học, với hai chiều F0 giữ ở trung bình, và với cả ba: phép đổi F0 chỉ đổi đường nét, nên đây là chỗ tách manh mối lúc
bắt đầu có tiếng của phụ âm đầu ("bật" có tiếng từ /ɓ/, "tắt" lặng qua /t/) khỏi đường nét của thanh. Cuối lượt thêm
phép kiểm lật F0 trên `val`, và thanh đúng ở âm tiết đầu so với các âm tiết sau, mọi âm tiết và riêng âm tiết vần tắc
như "tắt", với ba chiều cao độ như mô phỏng và giữ ở trung bình (`tone_flip places`, §12.18). Hai phép `owner` và `places` chấm được cả các checkpoint giữa lượt
(`STEPS=`): thanh đúng khi giữ cả ba chiều cao độ, tức phần log-mel, đi qua các mốc trên `val` và trên giọng chủ repo,
tách mạng bỏ log-mel cho F0 ở mọi tiếng khỏi log-mel chỉ thôi khớp tiếng board. Ba điều chốt trước khi thấy số, đo trên
trọng số cuối như mọi run:
- mạng vẫn dùng thanh: `tone_flip owner` mang khuôn "bật" lật ít nhất ba phần tư số câu "tắt" đúng khi giữ F0 (v7:
  27/32), và `tone_flip val` lật âm tiết đầu từ `follows_share` của âm tiết sau trở lên (v7: 0,68 so với 0,91). v7 đạt
  cả hai, nên điều này chỉ giữ cho v8 không mất thanh; chỗ v8 phải hơn v7 là hai điều sau;
- "tắt" khá lên: ở tám phiên `20261007_home_001`–`008`, mọi câu như thu của `tone_flip owner`, đúng ít nhất 35/47 câu
  "tắt" như v7, nhận đúng ít nhất 20/47 (v7: 10/47);
- không hỏng chỗ khác: Cửa 3 đúng ít nhất 165/209 (v7: 170; ±5 là nhiễu đếm), từ chối ít nhất 122/126 ở δ₁ 200 ‰
  (v7: 124).

Phép thử chéo: run dùng thanh thì "tắt" 28/09 (v7: 1/22) cũng phải lên, vì hôm ấy nguyên âm trùng "bật" mà thanh rõ
(213–217 so với 141–144 Hz); không lên thì đo cao độ của bộ dò trên chính các câu ấy.

| Kết quả | Dấu hiệu | Việc tiếp |
|---|---|---|
| A. Đạt | cả ba điều | Chọn cao độ của board (dưới), thang int8 §3.14, deploy |
| B. Một phần | "tắt" khá lên mà phép đổi F0 lật ít, hay `val` khá mà giọng chủ repo không | Thanh tới mạng mà mạng chưa dựa vào: run chưa hoán đổi thì học lại cùng hoán đổi thanh; đã hoán đổi thì xét mạng nhìn trước (dưới) |
| C. Không đổi | ngang v7, phép đổi F0 gần như không lật | Như B, cộng kiểm chính các mẩu hoán đổi: nghe lại, và chạy phép kiểm lật F0 trên chúng |
| D. Tệ hơn | Cửa 3 hay lỗi đơn vị `val` kém v7 | So thanh đúng theo từng thanh, từng vị trí, và phân bố ba chiều cao độ giữa mô phỏng với board; rồi học với cả ba chiều Kaldi lẫn ba chiều SwiftF0, 86 chiều |
| E. Lỗi kỹ thuật | bản dựng dừng vì log-mel lệch bản cũ, hết RAM, hay học ra NaN | Dựng lại riêng file ấy không `simulate.mel_from`; bớt worker; học tiếp từ checkpoint cuối |

**Cao độ của board**, khi kết quả là A. Chủ repo chọn theo chất lượng (07/10, 08/10): cách cho Cửa 3 và "tắt" tốt nhất,
lấy số của chính run nghe bằng bộ dò nó học làm trần. Đo trên trọng số cuối của run, bằng `make command-eval` và các
câu "tắt" như thu của `tone_flip owner --kaldi-pitch`, ba cách:
1. Kaldi của `dsp_spec/pitch` như hiện nay (`KALDI=1`);
2. Kaldi với chiều độ hữu thanh giữ ở trung bình lúc học (`KALDI=1 HOLD=voicing`; phép `owner` đã quyết mọi câu với
   chiều ấy giữ): độ hữu thanh của Kaldi ở âm tiết đầu neo vào nền trước câu (§12.18) và kéo "tắt" về "bật" ở cả v7
   lẫn v8 (`measurements/command.md` §12.21);
3. cả ba chiều cao độ giữ ở trung bình lúc học (`KALDI=1 HOLD=pitch`): mạng chỉ nghe log-mel nên không theo bộ dò
   nào; ở v8, F0 của Kaldi trong hai cách trên đổi ba câu "đóng cửa" thành "mở cửa" (`measurements/command.md` §12.24).

Chiều giữ gập vào trọng số trước thang int8 (§3.14), board không đổi gì. Một cách chạm trần khi Cửa 3 đúng kém trần
không quá 5 câu (nhiễu đếm), từ chối từ 122/126 trở lên, "tắt" ở tám phiên 07/10 đúng kém trần không quá 3 câu. Trong
các cách chạm trần, dùng cách mà lệnh kém nhất nhận đúng nhiều nhất ở δ₁, δ₂ board đang chạy, rồi cách cả bộ nhận
đúng nhiều hơn. Deploy khi ấy ghi front Kaldi của hợp đồng, chiều giữ và `listen_hash` của nó cho run ấy, đúng thứ đã
đo. Không cách nào chạm trần thì chọn trong ba ứng viên bộ dò mới, đều chạy dòng mỗi bước ở nhân 0 và ra ba chiều
như hiện nay:
- Kaldi của `dsp_spec/pitch` với đường Viterbi dò lại 0,4 s sau và trung bình nhìn sau 0,4 s: tách "tắt" / "bật" của
  chủ repo ở AUC 0,88–1,00 nhưng `val` chỉ 0,67 (§12.18); thêm vòng truy ngược 25 khung;
- một bộ dò cộng hài âm kiểu SWIPE′ hay SHS ở `dsp_spec`, thuật toán thuần, một FFT mỗi octave ứng viên: trên giọng chủ
  repo SWIPE′ 0,22–1,00, SHS 0,56–1,00; `val` chưa đo;
- SwiftF0 ở `ai_engine` vì là mạng học: nguyên cỡ chỉ 0,21 tỉ MAC/s, 3,3 triệu mỗi hop (đo trên ONNX, mục dưới).

Chọn bằng AUC thanh của từ đầu trên `val` và trên giọng chủ repo, rồi µs đo trên board; bộ được chọn dựng lại đặc trưng
và học một lượt để xác nhận Cửa 3. Không bộ nào hơn cách tốt nhất trong ba cách trên thì dùng cách ấy.

**SwiftF0 lên chip** (chủ repo duyệt bước 1 ngày 28/10).
- **Lý do:** `command/v8` học trên cao độ SwiftF0. Board chạy nó không cao độ: cả ba chiều cao độ đặt cố định bằng
  trung bình lúc học, gập vào trọng số (`HOLD=pitch`), nên mạng chỉ nghe log-mel. Nghe SwiftF0 như lúc học thì, so với
  không cao độ (`measurements/command.md` §12.25):
  - trên 209 câu Cửa 3, đúng nhất 196 so với 194;
  - thanh các âm tiết sau 77% so với 66%;
  - lỗi đơn vị `val` 0,343 so với 0,375.
- **Bỏ Kaldi:** chủ repo chọn SwiftF0 cho sản phẩm ngày 29/10 (3.5), vì không cao độ đã hơn bộ dò Kaldi. Bộ dò ấy ra
  khỏi đường nghe; xoá hẳn khỏi repo chờ chủ repo.

Mạng, đo trên `model.onnx` của `swift-f0` 0.3.0 (28/10):
- 25 949 tham số. Đầu vào là mẫu PCM:
  - ba STFT cỡ 512, 1024 và 2048, bước 256;
  - biên độ của mỗi STFT qua một ma trận thành 128 dải log-tần số, rồi lấy log;
  - 3 × 128 mỗi khung vào một CNN 2-D 12 kênh: 13 conv, trong đó bốn cặp giãn theo tần số 17, 27, 40 và 48;
  - hai đầu ra: cao độ 95 bậc log từ 46,875 tới 2 093,75 Hz, và độ tin qua một sigmoid.
- 3,3 triệu phép nhân-cộng mỗi hop 16 ms: 2,3 triệu ở CNN, phần còn lại ở STFT. ONNX viết STFT bằng DFT nhân ma trận;
  trên chip đó là FFT.
- Trục thời gian của CNN là ±7 khung, nên một khung chốt khi đã có 10 khung sau (160 ms).
- **Chỗ đặt:** STFT và các dải là xử lý tín hiệu thuần, ở `dsp_spec`. CNN là mạng học, ở nhánh `pitch` của
  `ai_engine` (CLAUDE.md §3).

Bước 1, trên máy tính, không đụng chip:
1. `make pitch-import` nhập `model.onnx` theo bản ghim thành một run ở `artifacts/pitch/runs/`.
   - `tasks/pitch/model.py` viết lại CNN bằng torch, nạp trọng số từ ONNX.
   - Phải khớp phần CNN của ONNX trong `rewrite_rtol` của `configs/models/pitch.yaml`.
2. `srpipe.dsp.spec.swift_front` tính đầu vào của CNN bằng FFT float32. Lệch so với phần STFT của ONNX đo trên `val`,
   ghi vào `measurements/pitch.md`.
3. `make pitch-ptq RUN=` dựng bậc 2 của thang §3.14: kl, percentile, minmax, mse.
   - Hiệu chỉnh trên các khung của phiên `train` trong split của v8, qua chuỗi mô phỏng board, rút theo seed.
   - Mỗi hàng ghi hai số so với float, trên các khung có tiếng của `val`: lệch cao độ (cent), và phần khung đổi phía
     ngưỡng độ tin. `tasks/pitch/postproc/decode.py` giải cao độ và độ tin từ đầu ra của mạng, như board sẽ giải.
4. Hàng tốt nhất dựng lại ba chiều cao độ của `val` và của 209 câu Cửa 3.
   - Hàng ấy vào `pitch_source` như một bộ dò cùng giao diện `detect` với `swift-f0`.
   - Đo với v8 float như §12.25, bằng `make ctc-tone-flip CHECK=places` và `make command-eval`.

Điều kiện đạt, chốt trước khi thấy số:
- lỗi đơn vị `val` từ 0,359 trở xuống: còn ít nhất nửa phần hơn của SwiftF0 float so với không cao độ;
- thanh các âm tiết sau trên 209 câu từ 72% trở lên;
- đúng nhất kém SwiftF0 float không quá 5 câu (nhiễu đếm).

Không đạt thì dừng: SwiftF0 int8 không đáng đưa lên chip.

Bước 2, bản dò trên board B (chủ repo duyệt 28/10): bước 1.2 và bước 4 của quy trình §3.14 trên hàng bước 1 chọn.
1. `make ai-unit-pitch RUN=<run> ROW=<hàng>` xuất CNN của hàng ấy cho một cửa sổ cố định `CHUNK_HOPS` khung (256, 4,1 s),
   không chạy dòng, cùng `probe.cuts` bản cắt.
   - Đầu vào thử: đoạn to nhất của một phiên `val` mô phỏng lại, rút theo seed như các hàng của thang.
   - Lối xuất chạy dòng của §3.14 chỉ nhận tích chập nhân quả. CNN của SwiftF0 nhìn ±1 khung ở bảy tích chập, hai trong
     số ấy ở khối có nhánh tắt. Muốn chạy dòng phải viết lại nhân quả và làm trễ nhánh tắt cho khớp: việc của bước 3.
2. Trên board, ghi vào `measurements/pitch.md`:
   - `model->test()` của đồ thị và của mọi bản cắt;
   - `EspdlNet` chạy cửa sổ ấy `probe.runs` lượt sau một lượt không tính giờ, mỗi lượt so cả hai đầu ra với mô phỏng;
     giờ trung bình, giờ đỉnh, PSRAM;
   - bảng `profile_module`.
3. Giờ mỗi hop là giờ một cửa sổ chia số khung. Chạy dòng tính cùng số phép mỗi khung, cộng giờ gọi các module mỗi bước;
   phần ấy đo ở bước 3.

Điều kiện đạt: khớp mô phỏng từng bit ở đồ thị và mọi bản cắt. Giờ đặt cạnh chỗ Kaldi nhường ở nhân 0, 1 980 µs mỗi hop
(`measurements/pitch.md` §3). Ba STFT ước 🔬 đã chiếm ~1 300 µs của chỗ ấy: FFT 512 và 1 024 điểm đo ở `latency.md`
§23, 2 048 ngoại suy, cộng cửa sổ, biên độ, dải, log. CNN vừa phần còn lại thì sang bước 3. Không vừa thì chủ repo chọn:
qua vòng tăng tốc, bước 2 của §3.14, rồi mới sang bước 3; hay nhận thêm tải ở nhân 0.

Bước 2 khớp từng bit, nhưng CNN tốn 26,3 ms mỗi hop, quá cả khung 16 ms (`measurements/pitch.md` §5). Chủ repo chọn
vòng tăng tốc đủ như b0 và b3 (28/10): bước 2 của §3.14 trên cửa sổ ấy và hàng kl, tới khi mọi op chạy ở trần của nó.
Bước 3 chạy CNN dòng nên ưu tiên cách tăng tốc không dựa vào số khung mỗi lượt; cách gộp các khung theo thời gian chỉ
giữ được khi bước 3 chạy đủ khung mỗi bước.

Giờ của vòng tăng tốc đo trên cửa sổ 16 khung (`FRAMES=16`, một bước của `command`), không phải 256 khung:
- Ở cửa sổ 256 khung, hai dải liền nhau cách nhau 4 KB trong PSRAM. Một cột 128 dải chỉ rơi vào 2 trong 128 tập của
  cache dữ liệu 64 KB 8 đường, nên mỗi tap theo dải trượt cache.
- Chạy dòng ở bước 3 chỉ giữ vài chục KB mỗi bước, không gặp cảnh ấy.
- Khớp từng bit vẫn kiểm ở cả hai cửa sổ.

CNN còn 1,675 ms mỗi hop, khớp từng bit (`measurements/pitch.md` §6). Chủ repo cho sang bước 3 ngày 28/10.

**Bước 3, đường chip.** Năm phần theo thứ tự, mỗi phần qua mốc của nó mới sang phần sau.

3.1 **Front end ở `dsp_spec`** (`dsp_spec/swift_front.{h,c}`, bản soi gương `srpipe.dsp.spec.swift_front`):
- Mỗi hop nhận 256 mẫu sạch. Khung của hop h căn giữa ở mẫu đầu hop, nên ra khi đã có 1 024 mẫu sau đó: ra lúc
  nhận hop h + 3, trễ 3 hop.
- Ba STFT 1 024, 2 048 và 512 điểm, theo thứ tự kênh của mạng, trên FFT cơ số 4 của `dsp_spec`:
  - cửa sổ Hann tuần hoàn, số 0 trước đầu luồng;
  - biên độ bằng `sqrtf`. Trên S3 đó là đúng 29 lệnh FPU của `__ieee754_sqrtf` trong libgcc, viết thẳng vào `spec_bin_magnitude`:
    trùng từng bit, bớt hai lớp gọi hàm và bước kiểm số âm mà biên độ không bao giờ cần (chủ repo 19/12). S31 làm bằng lệnh của
    nó khi có cao độ (S31-T23 của fork);
  - ma trận dải thưa, mỗi dải cộng các bin theo thứ tự bin tăng;
  - `ln` của `mel.c` lấy trên tổng ấy cộng 1e-8;
  - ra float32, như `spk_fbank` của `speaker`.
- Cửa sổ và ma trận dải là bảng của model đã ghim, không có công thức gọn khớp từng bit:
  - deploy của nhánh `pitch` gói chúng vào ảnh model, thành mục kiểu mới `FRONT` (§6.3);
  - `ai_engine` trao con trỏ cho `dsp_spec` lúc dựng, nên `dsp_spec` vẫn thuần.
- Mốc: đủ bốn bước của TỔNG QUAN §5.3.
  - bản soi gương float32 cùng thứ tự phép với bản C;
  - bộ vàng `contracts/golden/swift_front/`, có đối chứng âm;
  - bản C khớp từng bit trên máy tính và trên board;
  - giờ đo trên board, ghi vào `budget.md`.
- Bớt `sqrtf` và `ln` của front end bằng cách tính khác (căn bằng lặp Newton, `ln` không phép chia) phải đổi phép tính
  ở trên, bản soi gương và bộ vàng: để sau 3.5, chỉ khi chủ repo chọn SwiftF0 (29/10).

3.2 **CNN chạy dòng.**
- `ai_engine` lượng tử khung của front end về int8 theo số mũ đầu vào của CNN, làm tròn nửa lên như ESP-PPQ làm cho
  S3 (`ESPDL_S3_INT8`), như đầu vào của `wake`. Đầu vào của `command` và `speaker` thì làm tròn về chẵn, như bản soi
  gương của chúng (`to_int8`).
- Mỗi lượt nhận S khung mới; S = 16, một bước của `command`.
- Bản vá xuất `band_stream` chỉ chạy ở lối xuất chạy dòng, sau mọi bản vá dải:
  - ghi vào mỗi op riêng thuộc tính `delay`, số khung mà đầu ra của op trễ sau đầu vào của đồ thị;
  - thay phần đuôi của nhánh độ tin bằng op riêng `BandTail`: Concat đỉnh với mức trung bình, conv 1-D 3 tap có
    ReLU, conv 1 × 1, cùng các Transpose và Gather quanh chúng.
- Op có `delay` chạy dòng. Op không có thì chạy cửa sổ như bước 2, nên bản dò cửa sổ và các bản cắt vẫn soi được
  từng op.
- Các op riêng giữ vòng cột của mình qua các lượt; `EspdlNet::reset` xoá chúng:
  - `BandStem` và `BandHead` giữ 2 cột vào; khối 7 × 3 giữ 2 cột vào và 2 cột giữa; `BandChain` không giữ cột nào;
  - `BandTail` giữ mức trung bình của 6 khung và 2 cột vào của conv 1-D.
- Mỗi op ra những khung đã có đủ khung sau nó:
  - `BandStem` trễ 1 khung, khối 7 × 3 trễ 2, `BandChain` không trễ, `BandHead` trễ 1: logit cao độ trễ 6 khung;
  - `BandTail` lấy mức trung bình trễ 6 khung cho khớp với đỉnh, conv 1-D trễ thêm 1: độ tin trễ 7 khung.
- Khung trước đầu luồng ra số 0 ở mọi op, đúng như phần đệm của đồ thị cửa sổ dài.
- Mốc: khớp từng bit với mô phỏng của đồ thị cửa sổ dài trên cùng các khung; giờ mỗi hop đo lại.
  - Bản dò xuất đồ thị S khung có `band_stream`, rồi mô phỏng đồ thị 256 khung trên cùng cửa sổ thử của bước 2.
  - Trên board, `EspdlNet` nhận 256 khung ấy theo từng lượt S khung sau `reset`. Logit so ở mọi khung còn đủ 6 khung
    sau trong cửa sổ, độ tin ở mọi khung còn đủ 7.

3.3 **Ba chiều cao độ ở chip.**
- Giải cao độ và độ tin là hậu xử lý của mạng, ở `ai_engine`. Bản soi gương là `tasks/pitch/postproc/decode.py`,
  viết bằng float32:
  - bậc lớn nhất trong [`min_f0_hz`, `max_f0_hz`], rồi softmax của nó và hai bậc kề trên logit int8;
  - log F0 là tổng log tần số của ba bậc theo các trọng số ấy;
  - độ tin là sigmoid của logit độ tin. Độ tin bằng 0 khi bậc lớn nhất trong cả 95 bậc nằm ngoài khoảng ấy, hay khi
    hop có đỉnh dưới ngưỡng im lặng của `swift-f0`;
  - bảng exp theo hiệu logit, bảng sigmoid và bảng log tần số dựng lúc nạp, bằng double rồi làm tròn về float32.
- Ba chiều thang Kaldi của `swift_pitch.features` là xử lý tín hiệu thuần, ở `dsp_spec`:
  - độ hữu thanh từ độ tin, bằng phép biến đổi POV của `pitch.c`;
  - log F0 nội suy qua khung không tiếng, chuẩn hoá trên 0,75 s trước và 0,4 s sau;
  - delta.
- Chạy dòng chỉ thấy 25 khung (0,4 s) sau khung đang ra. Chủ repo chọn cách nội suy ngày 29/10:
  - khung không tiếng nội suy thẳng giữa khung hữu thanh trước và khung hữu thanh sau mà chip đã thấy;
  - chưa thấy khung hữu thanh sau thì giữ log F0 của khung hữu thanh cuối; chưa có khung trước thì lấy của khung sau;
  - so với bản đọc cả luồng, chỉ khác ở khung không tiếng dài quá 0,4 s mà còn trong 0,75 s sau một khung hữu thanh.
- Trước bản C: bản soi gương chạy dòng dựng lại ba chiều của `val` và của 209 câu Cửa 3 trên hàng kl, rồi đo v8 như
  bước 1.4. Đạt khi vẫn qua mốc của bước 1: lỗi đơn vị `val` ≤ 0,359, thanh các âm tiết sau ≥ 72%.
- Mốc: bộ vàng khớp.

3.4 **`svc_listen` và `command`.** Chủ repo chọn ngày 29/10: CNN chạy trong `nhan_task`, và sản phẩm chuyển hẳn sang
SwiftF0 từ phần này.
- Mỗi hop `nhan_task` đưa PCM sạch vào `swift_front`. Cứ 16 khung front thì CNN chạy dòng một lượt (~28 ms), giải từng
  khung và áp ngưỡng im lặng theo đỉnh của hop ấy; `swift_dims` ra ba chiều của khung trễ 25 khung, vào vòng cao độ ở
  đúng ô của hop. Một lượt 28 ms làm chậm việc nạp chừng 2 hop, `q_clean` sâu 128 hop đỡ được.
- Cột cao độ đến muộn hơn log-mel 35 khung: 3 khung của STFT, 7 của CNN, 25 của 0,4 s nhìn sau; cộng tới 15 khung chờ
  đủ một lượt 16 khung. Cửa sổ `command` chỉ đọc hop đã có cột cao độ, nên log-mel và cao độ luôn thẳng hàng.
- Quyết định chậm thêm phần trễ vượt 0,4 s `utterance.gap_s`, cỡ 10–25 khung (0,16–0,4 s). Con số ấy đo lại trên board.
- Bộ dò Kaldi rời đường nghe. `dsp_spec/pitch` và bộ vàng của nó vẫn ở repo: xoá hẳn chờ chủ repo.
- `command` dùng run v8 đã học trên cao độ SwiftF0, không giữ chiều nào, với `listen_hash` của front mới trong
  `contracts/listen.yaml`.
- Làm theo thứ tự, mỗi phần một mốc:
  1. **Deploy của `pitch`:** `make pitch-deploy RUN=<run> ROW=<hàng>` xuất hàng ấy với `band_stream` cho 16 khung một
     lượt vào `firmware/models/pitch/pitch.espdl`, bảng front end vào `pitch.front.bin` (mục `FRONT`, §6.3), cùng
     `meta.json`. Dòng `pitch` của `models.lock.json` ghi run, hàng, `grid_hash`, số khung một lượt và độ trễ hai đầu
     ra; ảnh model mang mục `pitch` (`ESPDL`) và `pitch` (`FRONT`).
  2. **Nhánh `pitch` của `ai_engine`** (`src/pitch/`), thêm vào hợp đồng gọi §4.5.5:
     - `AI_ENGINE_MODEL_PITCH`; `ai_engine_pitch_tables` trao con trỏ vào mục `FRONT` cho `dsp_spec_swift_front_init`;
     - `ai_engine_pitch_run` nhận 16 khung front float, lượng tử theo số mũ đầu vào, làm tròn nửa lên như ESP-PPQ
       lượng tử đầu vào của đồ thị và như esp-dl làm tròn trên S3, chạy CNN một lượt, rồi giải 16 khung: log F0 và độ
       tin, khung đầu trễ 7 khung sau khung front đầu của lượt; `ai_engine_pitch_reset`;
     - mốc: bản dò trên board chạy chuỗi front, CNN, giải từ PCM và khớp từng bit chuỗi soi gương.
  3. **`contracts/listen.yaml`:** mục `pitch` thành của SwiftF0: `source`, hàng int8 (`int8.run`, `int8.row`), quy tắc
     chạy dòng (`stream`), khoảng F0, ngưỡng hữu thanh, hai cửa sổ và ba thang. Tham số của `dsp_spec/pitch` sang mục
     `kaldi_pitch`, chỉ cho bộ vàng và bench của nó. Mô phỏng đọc mục `pitch` nên tính đúng cao độ chip tính.
  4. **`svc_listen`:** mỗi hop đỉnh |PCM| vào vòng đỉnh, rồi `swift_front`; gom 16 khung thì `ai_engine_pitch_run`;
     mỗi khung giải ra, độ tin về 0 khi đỉnh hop của nó dưới ngưỡng im lặng của `swift-f0`, rồi `swift_dims`; ba chiều
     vào vòng cao độ ở ô của hop. Đứt nhịp thì reset cả ba và vòng gom; cửa sổ đã chốt mà cột cao độ chưa về tới bước
     cuối thì thành `FRAME_GAP` như câu đang mở (§5.4), vì cột của các bước ấy không bao giờ tới.
  5. **`command`:** run v8 nghe cao độ của hợp đồng, không gập chiều nào (§3.14, `CONTRACT=v9`):
     - bản dựng `command/v9`: split trùng từng dòng với v8, mô phỏng lại cả bản bằng front của hợp đồng: log-mel hôm
       nay, ba chiều SwiftF0 hàng kl chạy dòng như chip, cả các phiên board của `train`;
     - thang trên bản dựng ấy: bậc 2 với bốn cách hiệu chuẩn, bậc 3 trên cách tốt nhất; mỗi dòng đo lỗi đơn vị trên
       2 000 câu `test` và Cửa 3 trên các phiên board đã thu, quyết như chip;
     - `δ₁`–`δ₃` chọn lại cho dòng được chọn (§3.12) trên `val_commands` và `val` của `v9`; deploy với `listen_hash`
       của hợp đồng;
     - mốc: Cửa 3 của dòng ấy nhận đúng không kém dòng đang deploy (`int8_kaldi_pitch/percentile`, 163/209 ở δ của
       thang) quá `quant.gate_tie` câu, và lỗi đơn vị trên `test` thấp hơn của nó (0,434).
  6. **Trên board B:**
     - `make listen-unit` sinh lại với hàng của phần 5: mỗi phiên kèm thêm số bước im lặng bằng độ trễ lớn nhất của
       cột cao độ (trễ front, trễ độ tin của CNN, nhìn sau của `swift_dims`, một lượt 16 khung trừ một), để mọi cửa sổ
       được quyết trước chỗ hở `seq` app thử đặt giữa hai phiên; mốc: mọi cửa sổ trùng Python từng trường;
     - bản sản phẩm nghe lệnh của chủ repo; đo trễ quyết định, giờ nhân 0 và lệnh nhận đúng.

3.5 **Chọn cách nghe:** chủ repo chọn SwiftF0 cho sản phẩm ngày 29/10, trước số đo của 3.4. Phần còn chờ: xoá hẳn bộ
dò Kaldi, và bớt `sqrtf`, `ln` của front end (3.1).

**Hướng còn lại**, theo thứ tự, khi các bước trên chưa đủ:
- mạng nhìn trước tới 0,4 s: board vốn chờ `utterance.gap_s` 0,4 s trước khi chốt câu nên không thêm trễ quyết định;
  lượt thử với một lớp nhìn trước trên đỉnh encoder ở §3.12;
- thu thêm người thật nói lệnh qua board ở 1–3 m, nhất là những lệnh khác nhau ở thanh và nguyên âm như "tắt" / "bật":
  mạnh nhất vì là tiếng thật, chậm nhất vì cần người và phiếu đồng ý (E11-T2, E11-T6).

**Đã thử mà không đủ** (`measurements/command.md` §12.3–§12.14): chuẩn hoá ±0,75 s trên đường Viterbi cả câu (C), thêm
log F0 thô (D), log-mel trừ độ lợi `agc` (N), khoảng trước câu rút ngẫu nhiên cùng VTLP (v6), thêm giọng thật (v7).

**Không làm:**
- đầu phụ phân loại thanh từng âm tiết: CTC đã có một đơn vị thanh mỗi âm tiết, và đầu phụ cũng thoả được bằng chính
  đường tắt;
- cắt đoạn 1–3 âm tiết giữa câu làm mẫu học: giữa câu gần như không có chỗ lặng (chỉ chừng 1% chỗ nói một cụm có lặng
  hai bên), và mép cắt mang đồng cấu âm của từ bên cạnh, kiểu khởi âm board không gặp;
- làm mờ nguyên âm bằng dịch F1 ngẫu nhiên: hỏng luôn các cặp ă/â, ơ/ô/o mà 80 dải giữ (ADR-0017);
- cặp tối thiểu đọc bằng TTS: chủ repo không học trên tiếng TTS, vì `wake` học bằng TTS gần như không bắt được giọng
  thật trên board (`measurements/wake.md` §2, §5);
- sửa ở bộ giải: bộ giải vốn chỉ chấm trên danh sách lệnh, và "tắt" hỏng đều bị nghe thành "bật", không thành "tặt"
  (§12.17).

**`wake`** — TCN tích chập giãn nở nhân quả, kernel 3, giãn 1, 2, 4, …, 32 một lượt: trường nhìn 127 khung ≈ 2 s;
64 kênh, vì cùng việc phụ CTC dưới đây nó cho giọng thật cao nhất (`docs/measurements/wake.md` §5). Int8, chạy dòng
bằng `StreamingCache` của esp-dl, **8 khung mỗi lượt**. Mỗi lượt tốn ~1,9 ms cố định cho 26 module của esp-dl, mỗi
khung thêm chỉ ~50 µs, nên 8 khung mỗi lượt là 288 µs mỗi khung thay vì 1 965 µs (`measurements/latency.md` §8);
16 khung bớt thêm 118 µs mà trễ gấp đôi. `ai_engine_wake_step` vẫn nhận từng khung, và điểm nó trả là của khung 7 bước
trước (`ai_engine_wake_delay`, 112 ms), như nhau ở mọi khung, nên bước vượt ngưỡng vẫn biết đúng. Đầu vào chuẩn hoá
theo trung bình và độ lệch từng dải rồi lượng tử làm tròn nửa lên như ESP-PPQ; logit ra đổi sang xác suất ‰ bằng bảng
256 mục, dựng lúc nạp bằng phép double như bản Python (như bảng giải của `pitch`, không đổi khuôn ảnh), làm trơn
trung bình trượt 5 khung bằng số nguyên rồi so ngưỡng, nên điểm trên chip trùng bản Python từng ‰. Ngưỡng nằm ở NVS
`kws/wake_th`.

**Cách dạy `wake`** (chủ repo 16/12: chặn tiếng ho, tiếng động bằng chính mạng, không nghe lại bằng mạng khác, không thêm độ trễ; 17/12: tìm
tới gốc trước khi học cho S31). Mạng giữ nguyên, 6 khối và 104 nghìn trọng số: mạng có cổng 6 và 10 khối đã thử, không hơn rõ mà nặng hơn
47% và 140% (`measurements/wake.md` §20). Cái đổi là những gì mạng được dạy; mỗi dòng sửa một gốc đo được ở `measurements/wake.md` §23:

| Phần | Khoá của `wake.yaml` | Làm gì | Gốc nó sửa |
|---|---|---|---|
| Đổi mọi cửa sổ | `train.noise_changed`, `train.speech_changed` | tiếng động và câu nói của `train_neg` đi qua cùng các phép đổi của cửa sổ từ: nghiêng phổ, trục tần số, nhịp, và một độ lợi | chỉ từ bị đổi thì phép đổi báo nhãn, và tiếng không đổi bị học thuộc: lời lạ báo nhầm gấp năm lời đã học |
| Độ to đúng như thật | `train.word_gain_db`, `train.other_gain_db`, `train.talk_over_db` | từ lẻ được nâng 0–20 dB cho ngang câu nói; câu nói và tiếng động đổi quanh chính mức của chúng (±10 dB); lời ghép trước từ to từ kém 10 tới hơn 5 dB so với từ | câu nói bị nâng cùng phép của từ thì to hơn thật 10–13 dB, và mạng đọc "nhỏ" thành "từ": cùng ngưỡng, câu nói nhỏ đi 10 dB nhầm 5,96 lần mỗi giờ, to thêm 10 dB còn 2,11 (`measurements/wake.md` §28) |
| Nhãn cuối từ, có lề | `train.label_s`, `train.word_margin_s` | từ hết ở khung cuối còn trong 20 dB của khung to nhất, đọc ở lần mô phỏng rõ nhất của mẩu; nhãn bắt đầu 0,1 s trước đó; 0,1 s hai bên nhãn không mất mát nào đọc; mọi bước khác của cửa sổ dương là 0 | "ơi" của người thật dài 0,21 s, nên nhãn sớm 0,2 s bắt mạng trả lời khi mới hết "vừng"; bỏ hẳn các bước ngoài nhãn thì không gì dạy rằng nửa từ chưa phải từ; đuôi im sau từ dài từ 0 tới trên 0,3 s tuỳ mẩu, nên nhãn tính từ cuối đoạn lời bắt cùng một tiếng khi là 0 khi là 1 (§24) |
| Mất mát ở đỉnh | `train.peak` | cộng entropy chéo của đúng số máy đem so ngưỡng, điểm làm trơn: cao nhất trong nhãn của cửa sổ dương, cao nhất cả cửa sổ âm (max-pooling của WeKws, Wang và cộng sự, 2022); với `ahead`, cả đỉnh trước nhãn của cửa sổ dương, đích là 0 | trung bình theo bước chia một đỉnh sai cho cả trăm bước nên gần như không sửa nó |
| Từ thiếu một nửa | `train.parts` | một phần cửa sổ âm bản khó là chính mẩu dương bỏ một âm tiết, thay bằng khoảng lặng trước từ hay lời khác; cắt trong phần nghe thấy của từ, sớm khi giữ âm tiết đầu (`first`), muộn khi giữ âm tiết cuối (`last`), và chỉ từ đứng trên nền ít nhất `clear_db`, để không mẩu nào còn đủ từ mà bị dạy là không phải (§24) | một trong hai âm tiết đủ thức máy ở 70–82% mẩu TTS |
| Lời khác trước từ | `train.talk_share`, `train.talk_gap_s` | một phần cửa sổ từ, dương lẫn khó, có lời khác ngay trước từ thay cho khoảng lặng | mẩu dương nào cũng theo sau khoảng lặng: gọi khi đang nói thì mất một phần tư số lần bắt |
| Trung bình trọng số | `train.average` | mạng được chấm và giữ là trung bình trượt của trọng số qua các bước | hai lần chấm liền nhau của trọng số từng bước nhảy tới 12 điểm bắt được |

Mạng vẫn nhân quả, vẫn 8 khung mỗi lượt. Bản mới thay sản phẩm khi đạt cả ba, chấm trên chuỗi của board nó sẽ chạy, mỗi mạng ở ngưỡng riêng cho
lời nói `test_neg` nhầm chừng 2 lần mỗi giờ:
- **nghe đủ từ** trên `val_pos`, giọng không mạng nào học, hơn sản phẩm: phần câu thức khi đủ từ và không thức khi một âm tiết bị thay bằng lời
  khác (phép thử nửa từ, `measurements/wake.md` §23, §27);
- 35 câu của chủ repo: lúc yên kém không quá một câu, sau lời người khác không kém;
- ở ngưỡng board đang đặt, báo nhầm trên `test_neg` và trên `val_noise` đều ít hơn sản phẩm.

Số bắt trơn trên giọng lạ không quyết: một mạng thức vì nửa từ bắt được nhiều câu hơn mà không nghe ra từ, và sẽ thức vì "em ơi". Nó chỉ dùng để
so hai mạng cùng từ chối nửa từ. Đạt thì lượng tử, chọn ngưỡng và đo trên board như cũ. S31 học cùng công thức trên chuỗi có UL-UNAS.

**Từ đánh thức "trợ lý"** (ADR-0011, thay "Chào Mina" của ADR-0007). Chủ dự án chọn vì tự nhiên. Hai âm tiết, dài
chừng nửa giây, 28 lần mỗi triệu âm tiết lời nói: ngắn và thông dụng hơn luật 3–4 âm tiết, pha thanh khác nhau, mà
`candidates` vẫn chấm. Bản demo **ưu tiên bắt được**: cụm na ná như "trợ giúp", "trợ cấp" bị bắt nhầm cũng chấp nhận;
siết báo nhầm để sau, khi có dữ liệu thu thật.

**Từ "happy"** (ADR-0029, ADR-0033). Split `wake/happy1` học "happy" của Speech Commands v0.02, đọc gần "hép-pi"; nó là
mốc báo nhầm của "vừng ơi", cùng `test_neg` (ADR-0043). "on", từ tạm trước đó, chỉ qua 28/41 câu của chủ repo: một âm
tiết chừng 0,3 s là quá ít để bắt, và gần "ông", "không", "con" (`measurements/wake.md` §8, §9). Split dựng như `wake/on2`:
- dương: mọi mẩu "happy" của bộ, cắt ở cuối tiếng nói; `val` lấy từ `testing_list.txt`, `train` từ mẩu không nằm ở danh
  sách nào, nên người nói tách như bộ tách;
- âm bản khó: các từ còn lại của bộ, kể cả "on", rút theo seed: 3 000 cho `train` và 600 cho `val`, rồi thêm 27 000 cho
  `train` sau khi rút `val`. Với chỉ 3 000, mỗi mẩu lặp ~213 lần trong 20 000 bước, và `on1` bắt 89% ở bước 6 000 rồi
  tụt về 68% ở bước cuối (`measurements/wake.md` §8): mạng thuộc lòng âm bản khó;
- âm bản học: 100 giờ lời nói tiếng Việt rút mới từ các kho học còn trên đĩa, không Bud500; `val_neg`, `test_neg` là
  lời nói công khai của `wake/v4`, vốn không có Bud500, không mẩu TTS nào;
- mọi mẩu dương là giọng thật, nên không có tỉ lệ mẩu thật; việc phụ CTC giữ trên lời nói tiếng Việt của `train_neg`;
- cao độ và độ to không được báo nhãn. Mẩu của Speech Commands phần lớn giọng trầm ("on": F0 trung vị 122 Hz) và là từ
  đứng riêng mà `agc` không kịp kéo lên; âm bản tiếng Việt cao hơn (167 Hz) và là câu dài mà `agc` kéo tới mức đích, nên
  ở đầu vào mạng to hơn chừng 10 dB. `on2` học luôn hai đường tắt ấy, nên chấm thấp giọng chủ repo khi nói to và cao
  (`measurements/wake.md` §8). Vì thế lúc học, mẫu dương và âm bản khó, đều là từ tiếng Anh, được rút theo trọng số
  cao độ. F0 trung vị của mỗi mẩu gốc đo một lần bằng Praat. Trọng số là mật độ đích chia mật độ của tập, chặn trên;
  đích là phân bố log-chuẩn trung vị 167 Hz, lệch 5,4 nửa cung, trùng p10, p50, p90 của âm bản. Không sửa tiếng: dời
  cao độ bằng PSOLA nghe ra méo khi chủ repo nghe thử. Mỗi cửa sổ dương và âm bản khó còn nhân thêm một độ lợi rút đều
  0–20 dB ngay trên log-mel, tính qua sàn log nên đúng như tiếng sạch to hơn: mức của từ đứng riêng phủ được mức của
  câu.
Báo nhầm của "happy" đo trên phiên board thu lời nói tiếng Việt, gồm cả hát "Happy birthday" và âm gần như "hấp",
"hẹp".

**Từ của sản phẩm "vừng ơi"** (ADR-0040, ADR-0043, ADR-0054). Chủ repo muốn một từ tiếng Việt và chọn "vừng ơi"; sản phẩm thức bằng
nó. Split đi đường TTS của "trợ lý" dưới đây với bộ `omnivoice` (KhanhTTS-OmniVoice). Từ `wake/vung2`:
- **Giọng**: 24 giọng thiết kế, người nói VIVOS train, mẩu của `fpt_open`, `vlsp`, và 240 người nói ViMD rút theo seed, mỗi người một mẩu
  (`synth.references.spans`). Giọng của người có mã, VIVOS hay ViMD, vào vai của người ấy.
- **Nhịp**: bốn tốc độ 0,9–1,5, vì người thật gọi nhanh hơn giọng máy đọc chữ ấy (`measurements/wake.md` §21). Âm bản khó đọc cùng bốn tốc
  độ, mỗi mẩu rút một, để nhịp nhanh không thành dấu hiệu của từ.
- **Âm bản khó**: cụm "{x} ơi" với phụ âm đầu gần "v" và cụm "vừng {x}" với các âm tiết hay gặp nhất, để mỗi nửa của từ không đủ thức máy.
- **Lọc**: `synth select` cho mạng `command` chấm từng mẩu (`tasks/wake/said.py`): tiếng ấy hụt bao nhiêu so với vòng âm tự do khi phải đọc
  đúng chữ của nó, và chỉ giữ mẩu trong `synth.said.gap_permille`; mẩu gần âm còn phải hợp chữ của chính nó hơn "vừng ơi". Bộ nghe
  PhoWhisper hay sai trên cụm ngắn đứng riêng nên không dùng. Không lọc thì 3% mẩu dương là tiếng rè hay đọc sai mà đường mô phỏng kéo to
  bằng giọng người (`measurements/wake.md` §21).
- `train_neg`, `val_neg`, `test_neg` là của `wake/vung1`, trùng từng byte, nên bản dựng của chúng dùng chung.

Chỉ học TTS thì nó bắt 6/22 câu của chủ repo (`measurements/wake.md` §12), nên nó học thêm các phiên chủ repo nói "vừng ơi" qua board (đoạn
**Huấn luyện**).

Các đoạn dưới tả đường của "trợ lý".

**Dữ liệu dương** gồm tiếng tổng hợp nhiều giọng đọc từ đánh thức ở nhiều tốc độ và ngữ điệu, và **người thật nói
"trợ lý"**: mọi câu có lời đọc ra từ ấy, của kho học lẫn của những kho tiếng Việt lớn trên Hugging Face, trích theo
lời (§1.2), vào hai kho: `hf_wake` giữ từ đánh thức, và `wake` lấy mẩu người thật chỉ từ kho ấy; `hf_extract` giữ các
lệnh của `kws`. Cả hai chỉ lấy **chỗ người nói ngắt hơi sau cụm**: nhãn của `wake` và cuối cửa sổ của `kws` đều neo ở
đó, còn tiếng nói ngay trước cụm là chuyện thường khi gọi thiết bị ("ơi trợ lý", "này bật
đèn"). Cắt giữa câu thì mép nào cũng nằm giữa một nguyên âm, vì người nói không ngừng ở ranh giới từ. Ngày 13/10 có hai
lần cắt thử như thế: lần đầu mép rộng, lần sau nhiều cách cắt cho bộ nghe chọn. Chủ repo nghe cả hai lần ra tiếng bị
chặt (`measurements/wake.md` §7). Mốc từ lấy bằng **căn cưỡng bức** (Montreal Forced Aligner, mô hình tiếng Việt,
chạy trong Docker) trên lời của câu; ngay sau mốc cuối, qua một khoảng đệm cho sai số của bộ căn và cho hơi của phụ âm,
phải có một quãng lặng đủ dài mà mọi khung đều thấp hơn khung to nhất của cụm một ngưỡng, **và** bộ căn phải đặt từ
đứng sau cách mốc cuối ít nhất một khoảng (bốn số ở cấu hình). Hai phép thử bù nhau: phụ âm xát mở đầu từ
sau ("x", "s", "kh") nhỏ hơn khung to nhất quá ngưỡng nên lọt phép thử mức, như "bật đèn" trong "bật đèn xanh" của lần
cắt thử 30/09, còn bộ căn biết từ ấy đã bắt đầu; mốc của bộ căn lệch vài chục ms nên một mình nó không đủ. Mép trước cắt
vào giữa quãng lặng khi có, không thì ở mốc đầu lùi một khoảng đệm. Cụm là từ cuối của câu thì cuối file cũng là
quãng lặng: các kho thường cắt audio sát sau từ cuối, nên phần còn lại sau khoảng đệm chỉ cần lặng một khoảng ngắn hơn
(`end_quiet_s`) tới hết file; file dừng ngay trong khoảng đệm thì bỏ, vì đuôi từ có thể đã bị cắt. Bắt lặng cả hai bên
thì chỉ chừng 1% chỗ nói một cụm qua luật, vì "trợ lý" và các lệnh hầu như luôn nằm giữa câu
(`docs/measurements/wake.md` §6). Mẩu giữ tối đa một khoảng
lặng ở mỗi đầu (cấu hình) và được làm mềm mép. Bộ nghe lại (PhoWhisper nghe mẩu như lúc mô phỏng phát, giữ mẩu nó
nghe ra đúng cụm, không thừa tiếng) là tuỳ chọn `cut.hear` ở cấu hình; chủ repo tắt nó ngày 01/10, vì lời của câu và
bộ căn đã bảo đảm cụm có mặt, còn bộ nghe giữ GPU mà TTS và học đang cần; mẩu vì thế có thể còn mảnh của từ trước ở
mép đầu. Kho có sẵn trên đĩa cắt lại được ngay; câu của Hugging Face đã xóa sau lần cắt trước, tải lại chờ E11-T18. Trước khi chạy cả kho, cắt thử vài chục câu để
nghe. Mốc từng từ đọc từ chú ý chéo của PhoWhisper thì không dùng: nó chậm hơn 6 s mỗi mẩu trên card 4 GB, và mốc từ
của Whisper kém căn cưỡng bức, lý do WhisperX (Bain và cộng sự, 2023) căn lại bằng mô hình âm vị. Các kho ấy không có
mã người nói, nên mẩu cắt chỉ vào `train`.
Đường mô phỏng đặt nhãn ở cuối mẩu, nên trong split **mọi mẩu dương dừng ở bước cuối còn trong 40 dB** so với bước to
nhất của nó: mẩu thật bỏ quãng lặng sau từ, mẩu TTS bỏ khoảng lặng TTS để lại (VieNeu trung vị 0,16 s, 5% số mẩu tới
0,39 s). Hai mép vuốt nhỏ dần trong 10 ms (`talker.edge_ramp_s` của đường mô phỏng board) để mép cắt không có tiếng
"tách" mà âm bản không có. Mọi mẩu dương vì thế dừng ở âm cuối của từ đánh thức; nhãn đặt ở đó, và đường mô phỏng đặt
mẩu giữa khoảng lặng và nhiễu phòng như mọi câu khác (§1.2). Từ đánh thức được nhận theo **cách đọc** giọng Bắc
của `lang_vi`, không theo chữ viết: "trợ lí" cũng là nó.
**Âm bản** gồm các kho lời nói tiếng Việt trừ câu đọc ra từ đánh thức, cộng một bộ nhẹ cụm ngắn đọc bằng giọng TTS của
mẫu dương: cụm của kho cách từ đánh thức một thành phần âm tiết ("chị lý", "vợ lý") và cụm hay gặp nhất mở đầu bằng
"trợ" ("trợ giúp", "trợ cấp"), cùng từng nửa của từ đánh thức nói riêng ("trợ", "lý"), để giọng TTS không thành dấu
hiệu của lớp dương và một nửa của từ không đủ đánh thức.
Bản thu qua board để chấm, trừ phiên giao cho `train` (§1.3).

**Âm bản khó** — cơ chế để siết báo nhầm, **tắt ở bản demo**. Khi bật (mục `synth.hard` và `split.hard` của cấu
hình), split thêm `train_hard` và `val_hard` từ ba nguồn: TTS đọc các họ cụm gần âm, các cụm gần âm của `synth_neg`, và
câu thật của kho khớp mẫu họ; cụm của phiên gần âm thu qua board bị loại khỏi cả ba để đo tổng quát hoá; mỗi lô dành
một tỉ lệ cố định cho chúng. Cụm TTS và mẩu không dài hơn một từ (`train.word_s`) cắt cho cuối cụm rơi vào vùng nhãn như
mẩu dương; câu của kho không có mốc từng từ nên cắt ở chỗ ngẫu nhiên trong tiếng nói. Với "Chào Mina" nó chặn được các họ na ná, nhưng khắt khe tới mức giọng thật tụt theo khi
dương chỉ có TTS (`docs/measurements/wake.md` §3–§5).

**Huấn luyện** (`tasks/wake/train.py`, `eval.py`, mục `train` của `configs/models/wake.yaml`). Đầu vào là log-mel
của `processed/wake/<split>/` do đường mô phỏng board dựng, chuẩn hoá bằng trung bình và độ lệch từng dải tính trên
`train`. Nhãn theo bước: một mẩu dương gắn 1 ở các bước quanh lúc từ đánh thức vừa nói xong (cuối `speech_frames`,
độ rộng trước và sau ở cấu hình), vì chỉ khi ấy mạng đã nghe đủ cả từ; mọi bước khác và mọi mẩu âm gắn 0. Mạng học
trên cửa sổ dài hơn trường nhìn: cắt sao cho chứa cuối một mẩu dương, hoặc ở chỗ ngẫu nhiên trong một mẩu âm, với
tỉ lệ dương cố định mỗi lô. Một tỉ lệ cố định của cửa sổ âm (`train.onset_share`) dừng trong `train.onset_s` đầu tiếng
nói của một câu âm: mẩu dương nào cũng là một từ ngay sau khoảng lặng, nên thiếu những cửa sổ ấy mạng học lối tắt "đầu
câu cộng chừng 1 s" và báo nhầm ở đó (`measurements/speech_commands.md` §4). Trong phần dương, một tỉ lệ cố định
(`train.real_share`) lấy từ người thật: mẩu trích của kho, và câu của các phiên thu qua board mà `eval.board.train` giao
cho `train` (§1.3). Phiên ấy không qua đường mô phỏng mà qua đúng chuỗi và log-mel của sản phẩm. Chuỗi chạy qua phiên hai
lượt và chỉ giữ lượt sau, như board đã chạy lâu: chạy từ trạng thái đầu thì `agc` bắt đầu ở 0 dB và chỉ lên khi có tiếng,
nên các câu đầu phiên nhỏ hơn board thật nghe tới 7 nat, và lúc mở luồng có thêm đoạn `vad` board không có
(`measurements/wake.md` §12). Ở phiên nói từ đánh thức, mỗi đoạn `vad` là một mẫu dương khi nó dài trong
`split.board.min_s`–`max_s`, không chạm bước cuối của bản thu, và bước to nhất không thấp hơn trung vị các đoạn của phiên
quá `split.board.below_nat`. Đoạn ngắn hơn hay nhỏ hơn là tiếng thở, tiếng động, giữ nhãn 0. Cuối từ ở chỗ `vad` bắt đầu
hangover, tức cuối đoạn trừ `VAD_HANGOVER_MS`. Đoạn dài hơn, hay chạm cuối bản thu, có thể chứa từ đánh thức (hai lần
gọi dính nhau), nên các bước của nó không vào mất mát, kể cả các bước sau đoạn mà nhãn của một từ dứt ở đầu hangover còn
phủ tới: độ rộng sau của nhãn trừ `VAD_HANGOVER_MS`. Luật 40 dB của mẩu TTS không
dùng được ở đây: đỉnh lời của board chỉ cao hơn nền phòng 16–40 dB, nên luật ấy rơi vào nền (`measurements/wake.md`
§12). Phiên trong danh sách ấy mà không nói từ đánh thức (lệnh, từ đánh thức khác, cụm gần âm) cắt cùng luật thành âm
bản khó, rút chung với `train_hard`: chỉ học các phiên nói từ đánh thức thì giọng người ấy thành dấu hiệu của lớp dương,
và mạng thức khi người ấy nói "mừng ơi" hay "dừng lại" (`measurements/wake.md` §12). Mẫu người thật không có cao độ đo
sẵn thì rút đều; phiên đã học không bao giờ được chấm.

Dataset của hệ web (§10.9) vào split khi `split.app` khai tên nó, hay khi nó được bật cho đúng từ đánh thức và bước
`app-join` của chuỗi dựng split dẫn xuất (§10.9), mỗi mẩu ở vai người nói của nó trong manifest (`train`,
`val`, `test`), chia theo lời:
- nói đúng từ đánh thức: mẩu dương, cắt ở cuối tiếng nói như mẩu TTS;
- câu gần giống (`WAKE_NEAR`) của chính từ đánh thức đang học, theo cột `wake` của manifest: âm bản khó; câu gần giống
  của từ khác và câu đánh thức của từ khác: âm bản; manifest đóng băng trước khi có cột ấy thì mọi câu gần giống là âm bản
  khó;
- câu khác: âm bản;
- câu có từ đánh thức lẫn lời khác: bỏ, vì không chắc là dương hay âm.

Chúng nằm ở `<vai>_app_pos`, `<vai>_app_hard`, `<vai>_app_neg` và tính chung với `<vai>_pos`, `<vai>_hard`, `<vai>_neg` khi
học và khi chấm. `test_app_pos` cho số bắt được trên tập thử người thật, `test_app_hard` cho số báo nhầm trên câu gần giống.
Mẫu web thu qua board đã đi qua chuỗi thật của board (§10.7), nên không qua đường mô phỏng: chỉ log-mel của sản phẩm chạy
trên nó. Luật phòng của §1.3 chấm bằng board thu từng mẩu.

Luật cắt
của §1.2 chỉ để lại 24 mẩu "trợ lý" thật giữa 2 219 mẩu TTS, nên với chúng tỉ lệ ấy bằng đúng phần của chúng, chừng 1%:
đẩy cao hơn thì mạng học thuộc 24 mẩu (chủ repo, 01/10). Với "vừng ơi", học thêm một phiên của chủ repo ở 5% đưa phiên
khác của chính người ấy từ 2–3/12 lên 12/12 (`measurements/wake.md` §12). Vài phiên của một người không phủ hết cách
người ấy nói: giọng cao và to ở 1 m, kiểu chưa có trong tập học, chỉ bắt chừng 6/11 (`measurements/wake.md` §12). Vì
thế mỗi cửa sổ dương và âm bản khó, của người thật lẫn TTS, đi qua cùng bốn phép đổi, mỗi phép rút đều trong khoảng của
nó ở mục `train`; hai lớp cùng chịu phép đổi nên phép đổi không thành dấu hiệu của lớp nào:
- nắn trục tần số (`word_warp`): mỗi dải mel đọc năng lượng ở tần số tâm của nó chia hệ số rút được, nội suy giữa hai
  dải, như cùng từ ấy nói bằng giọng có ống thanh ngắn hay dài hơn (VTLP, Jaitly và Hinton, 2013);
- nghiêng phổ (`word_tilt_db`), tính bằng dB mỗi octave quanh 1 kHz: nói to dồn năng lượng lên dải cao, nói nhỏ thì
  ngược lại;
- đổi nhịp (`word_tempo`): mỗi bước của cửa sổ là bước gốc gần nhất, bỏ bớt hay lặp lại bước, không trộn hai bước, nhãn
  đi cùng bước của nó; cuối từ vẫn nằm sau phần khởi động;
- độ lợi (`word_gain_db`) như đoạn "happy" trên.
Ba phép đầu đổi năng lượng dưới log và giữ nguyên sàn log, như phép độ lợi. Mất mát là BCE theo bước. Chấm như trên máy: điểm làm trơn trung bình trượt 5 khung rồi so
ngưỡng. Bắt được là tỉ lệ mẩu dương có một lần vượt ngưỡng. Báo nhầm là số lần vượt trên âm bản, mỗi lần vượt khoá
một quãng rồi mới đếm tiếp như máy khoá sau khi thức, quy ra lần mỗi giờ. Ngưỡng chọn trên `val` sao cho báo nhầm
trên lời nói và trên nhiễu (đoạn **Âm bản chỉ có nhiễu**) đều không quá mục tiêu, rồi ghi vào NVS `kws/wake_th`.

**Việc phụ trên tiếng người thật.** Mẫu dương phần lớn là TTS; với "Chào Mina", thân mạng bám vào từ đánh thức kiểu TTS
và giọng thật nói đúng từ rơi ra ngoài (`docs/measurements/wake.md` §4). Vì thế cùng một thân mạng học thêm một việc
trên lời nói thật của `train_neg`: một đầu CTC đọc chuỗi đơn vị `lang_vi` (§3.12) của cả câu, đọc theo vùng Bắc vì kho
không ghi vùng người nói; mất mát CTC cộng vào BCE với trọng số ở cấu hình. Hàng nghìn người thật nói các âm của từ
đánh thức ("trợ" 1 919 lần, "lý" 9 318 trong kho), nên thân mạng phải biểu diễn các âm ấy theo giọng người; ở 64
kênh việc phụ nâng giọng thật lên, ở 32 kênh thì không (`wake.md` §5). Câu `lang_vi` không đọc được, hay dài quá cấu hình, bị bỏ khỏi việc phụ. Đơn vị
là đúng đơn vị của `command` (§3.12). Đầu phụ bị bỏ khi lưu mạng, nên mạng xuất ra board, chi phí và `StreamingCache`
không đổi.

**Mốc và ngưỡng.** Mạng giữ là trọng số cuối lịch học. Mỗi mốc chấm được lưu để xem đường học, không dùng để chọn:
chọn mốc có tỉ lệ bắt `val` cao nhất trong hàng chục lần đo nhiễu là chọn lần may, và mốc ấy báo nhầm gấp đôi mục tiêu
trên `test_neg` (`wake.md` §4). `val_neg` gồm thêm một phần người nói Common Voice rút theo seed (tỉ lệ ở mục `split`),
để mục tiêu báo nhầm của `val` dựa trên hàng chục lần vượt chứ không phải ba lần của 3,76 giờ; `test_neg` giữ phần còn
lại, và phần thiếu so với 24 giờ của Cửa 2 do nền phòng thu qua board (E11-T6) bù. Bản demo đặt mục tiêu báo nhầm
của `val` ở mục `eval` của cấu hình, rộng hơn Cửa 2, để ưu tiên bắt; ngưỡng trên máy chỉnh được qua NVS `kws/wake_th`
mà không học lại.

**Phiên chỉ có nhiễu** (mục `noise` của cấu hình). Tiếng động trong nhà (cửa đóng sầm, ghế kêu, kéo đồ, cọ xát và kèn
kẹt, bước chân, chén bát, cưa, dụng cụ điện, đập gõ), tiếng có cao độ của máy (bíp, chuông và rung điện thoại, tiếng tút, chuông báo, chuông cửa, đồ điện như lò
vi sóng, máy hút bụi), tiếng quạt đều và nhiễu MUSAN cả hai phần, không người nói. Tiếng có cao độ kéo dài rồi dứt giống
một nguyên âm ngân rồi lặng, đúng đuôi "ơi" của từ đánh thức: một mẩu rung điện thoại và một mẩu tút tút gây cả 11 lần báo
nhầm của `val_noise` khi chưa học chúng; học chúng rồi thì một bản ghi kéo đồ mạng chưa nghe gây 10 trong 11 lần, vì nhóm
kéo đồ chỉ có 35 bản ghi (`measurements/wake.md` §14). Mỗi phiên dài `session_s`, ở một phòng của kho phòng,
nguồn đặt ở chỗ nguồn nhiễu của phòng ấy. Các mẩu của một nhóm nối nhau, cách nhau một quãng lặng rút trong `gap_s` để
`agc` kịp kéo lên như phòng yên. Mỗi mẩu ở một mức rút trong `spl_1m_db`, tính trên các bước to của nó như mức người
nói. Sau đó là micro, chuỗi, log-mel như đường mô phỏng board. Nhóm lấy từ kho DNS và MUSAN: mẩu Freesound theo tên lớp,
mẩu AudioSet theo nhãn trong danh sách đoạn của AudioSet (`raw/noise/audioset_labels/`). Một mẩu thuộc nhóm đầu tiên khớp
nó. Mẩu mang nhãn lời nói hay nhạc bị bỏ, vì lời nói đã là âm bản. Sàn OM-LSA của khe `ns` bám nhiễu đều nên để tiếng
động ngắn lọt tới `wake`.

**Âm bản chỉ có nhiễu** (split `wake/noise1`, `make wake-noise-split`). Âm bản lời nói được cắt thành từng câu kèm
`session.pad_s` mỗi bên rồi nối liền, còn nhiễu của đường mô phỏng chạy suốt phiên và không bao giờ dứt. Mạng vì thế
chưa từng nghe nhiễu đứng một mình quá chừng 0,6 s, và thức trên mọi quãng dài chỉ có nhiễu: 33–95 lần mỗi giờ trên mô
phỏng, tiếng quạt cũng 45 (`measurements/wake.md` §13). Các mẩu của mục `noise` chia ba vai `train`, `val`, `test` theo
bản ghi gốc, rút bằng seed, mỗi vai một danh sách commit kèm `SPLIT.md`: mẩu Freesound cắt từ một bản ghi đi cùng nhau,
mẩu AudioSet theo mã YouTube, mẩu MUSAN theo file. `make wake-features` dựng `train_noise` và `val_noise` thành phiên chỉ
có nhiễu vào `processed/wake/<split nhiễu>/`, tách khỏi split lời nói nên đổi nhóm là một split nhiễu mới, số giờ ở
`simulate.noise_hours`, mỗi nhóm cùng số phiên. `val_noise` đủ giờ để mỗi nhóm có nhiều phiên: với vài giờ, một bản ghi
khó lặp lại vài lần đã đủ quyết ngưỡng. Lúc học, `train.noise_share` của các cửa sổ âm bản
không neo đầu câu lấy ở chỗ ngẫu nhiên trong `train_noise`: có cửa sổ nằm giữa tiếng, có cửa sổ chứa lúc tiếng dứt rồi
lặng, đúng kiểu "có tiếng rồi im" của mẫu dương. Ngưỡng chọn trên `val` là ngưỡng thấp nhất mà báo nhầm trên lời nói
(`val_neg` cùng `val_hard`) và trên `val_noise` đều không quá mục tiêu; gộp chung thì vài giờ nhiễu chìm trong 30 giờ
lời nói.

**Nguồn và làm sạch nhiễu** (split `wake/noise4`, chủ repo 21/11). Các nhóm lấy từ:
- mẩu AudioSet và Freesound của DNS như `noise3`, thêm các nhóm Freesound `typing`, `munching`, `breath`, `copy-machine`;
- mẩu FSD50K theo nhãn của chính bộ ấy, chỉ mẩu CC0 và CC-BY; bỏ mẩu cũng mang nhãn tiếng nói hay nhạc, và mẩu trùng mã
  Freesound với một mẩu của DNS;
- bản ghi dài của QUT-NOISE HOME và của The Sounds of Home, cắt thành đoạn có tiếng;
- hai nhóm nhạc và TV: nhạc của MUSAN và phòng khách có TV của QUT. Lời của TV là âm bản như mọi lời không chứa từ đánh
  thức.

Split `wake/noise5` (17/12) thêm sáu nhóm ngoài trời cho người làm ruộng, cũng từ FSD50K: `weather` (mưa, gió, sấm), `engines` (máy nổ, xe máy, ô tô, tiếng
đường), `birds`, `insects` (côn trùng, ếch), `livestock` (gà vịt, gia súc), `yard` (bước chân trên sỏi lá, lửa, suối). `noise.base` giữ vai cũ của mọi bản
ghi đã có ở `noise4`, chỉ bản ghi mới mới rút vai, nên mạng học trên split này vẫn so được với mạng cũ trên phần `test` của `noise4`.

Làm sạch không ghi lại âm thanh. Sàng lọc (§1.2) loại mẩu hỏng, cắt đỉnh hay gần như câm. Mỗi mẩu giữ lại là một mục
`<mục>@<đầu>-<cuối>` đã bỏ lặng đầu cuối; bản ghi dài cắt thành đoạn ≤ 30 s quanh chỗ có tiếng theo mức năng lượng; bộ đọc
mục đổi về 16 kHz một kênh. Mỗi nhóm có trần số giờ để các nhóm cân nhau, và vai chia theo bản ghi gốc: mã Freesound,
file QUT, giờ thu của The Sounds of Home. Trước khi dựng cả split, chủ repo nghe ~20 đoạn của mỗi nhóm mới.

**Báo nhầm trên tiếng động** (`make wake-noise RUN= ROW=`, mục `eval.noise` của cấu hình): phiên chỉ có nhiễu dựng từ
mẩu vai `test` của `wake/noise1`, mỗi nhóm `eval.noise.hours`, chấm bằng một hàng int8 như chip ở ngưỡng của hàng. Kết
quả là số lần báo nhầm mỗi giờ của từng nhóm, kèm các mẩu gây ra chúng. Số đo không làm cửa; tiếng quạt và nhiễu MUSAN là
hai nhóm đối chứng: một nhóm tiếng động cao hơn chúng là do chính tiếng ấy.

**Thước** (TỔNG QUAN V5.5.7, Cửa 2): bắt **≥ 95%** ở 1 m phòng yên; báo nhầm **≤ 1 lần mỗi giờ** đo
trên **≥ 24 giờ** âm bản. Ghi thêm, không làm cửa: bắt được ở 3 m, ở SNR 10 dB và 5 dB.

### 3.12 `lang_vi`, `g2p` và `command`

**`lang_vi`** — thuật toán thuần, dịch được trên máy tính.

| Module | Việc |
|---|---|
| `normalize` | NFC, chữ thường, **đọc số** theo luật tiếng Việt (mốt, tư, lăm, linh/lẻ, mươi), viết tắt, từ mượn qua một từ điển nhỏ |
| `g2p` | tách âm tiết thành âm đầu, âm đệm, âm chính, âm cuối, thanh; xử lý `gi` `qu` `ngh` `gh` `c/k/q` `y/i` |
| `lexicon` | biến một dòng lệnh thành **mọi biến thể phát âm**, gồm biến thể phương ngữ Bắc và Nam |

**Biến thể phương ngữ là việc bắt buộc, không phải tinh chỉnh.** `d`, `gi`, `r` đọc khác nhau giữa Bắc
và Nam; `-n` và `-ng` cuối nhập làm một ở miền Nam; hỏi và ngã nhập làm một ở phần lớn miền Nam và
miền Trung. Một lệnh chỉ có một chuỗi đơn vị là một lệnh chỉ nhận người nói một vùng. Chấm có ràng
buộc (dưới đây) lấy điểm cao nhất trên các biến thể, nên thêm biến thể gần như không tốn gì.

Mỗi vùng trong mặt nạ cho một cách đọc cả dòng; hai vùng đọc trùng nhau thì gộp, nên một lệnh có tối đa ba
biến thể. Luật khác nhau giữa ba vùng:

| Chỗ | Bắc (Hà Nội) | Trung (Huế) | Nam (Sài Gòn) |
|---|---|---|---|
| đầu `d`, `gi` | z | j | j |
| đầu `r` | z | ʐ | ʐ |
| đầu `v` | v | v | j |
| đầu `s` (`x` luôn là s) | s | ʂ | ʂ |
| đầu `tr` | c, như `ch` | ʈ | ʈ |
| `qu`, `h` trước âm đệm | kw, hw | kw, hw | w, w |
| cuối `-n`, `-t`, trừ sau `i`, `ê` | n, t | ŋ, k | ŋ, k |
| cuối `-nh`, `-ch` | ɲ, c | ɲ, c | n, t |
| `i`, `ê` trước `-n -t -nh -ch` | i, e | i, e | ɨ, ə |
| thanh ngã | ngã | hỏi | hỏi |
| số: 0 ở hàng chục, 1000 | linh, nghìn | lẻ, ngàn | lẻ, ngàn |

Cột Trung dựa trên mô tả giọng Huế, chưa đối chiếu người nói thật; E11-T13 đo tỉ lệ đúng theo vùng.
`lang_vi_normalize` đọc số theo giọng Bắc, còn `lang_vi_lexicon_entry` chuẩn hoá lại theo từng vùng.

**Đơn vị ra** là âm đoạn cộng nhãn thanh: 23 phụ âm đầu, âm đệm `w`, 14 âm chính (11 nguyên âm đơn,
3 nguyên âm đôi) và 6 thanh; âm cuối dùng lại ký hiệu phụ âm và bán âm. Cộng lại là 44 ký hiệu, đặt tên theo
X-SAMPA và vừa `lang_vi_unit_t` một byte. Mỗi âm tiết ra theo thứ tự đầu, đệm, chính, cuối, thanh: `má` là
`m a: T5`. Đây là đơn vị nhận dạng của `command` (dưới đây). Bản Python ra thêm cấu trúc từng âm tiết cho các thước
chạy trên máy tính, như `candidates` của `wake`.

**Âm tiết hợp lệ** là âm tiết mà chính tả tiếng Việt dựng được. Âm đầu ghép với vần theo luật `c/k/q`,
`g/gh`, `ng/ngh`, `gi` và `qu`; vần tắc (`-p -t -c -ch`) chỉ mang sắc hoặc nặng. Âm tiết không dựng được thì
`g2p` từ chối, nên từ mượn phải qua từ điển. Mọi bảng nằm ở `contracts/lang_vi.yaml`: âm đầu, vần, luật
vùng, cách đọc số, từ điển viết tắt và từ mượn. C và Python cùng sinh từ đó (§4.2).

Python ở `ml/src/srpipe/lang/` và C ở `lang_vi` phải cho **đầu ra giống hệt** trên danh sách mọi âm
tiết hợp lệ cộng bộ thử có nhãn gồm số, từ mượn, tên riêng. Sai số cho phép bằng 0.

**`command` có ba đường sau một hợp đồng** (ADR-0012, ADR-0016). Cả ba cắm sau cùng các hàm đã đóng băng
`ai_engine_command_{prepare,begin,step,score,abort,features}` (§4.5.5) và trả cùng một khuôn: chỉ số lệnh hoặc −1, kèm ba điểm. **`ctc`** và
**`rnnt`** dùng chung một encoder, nhận mọi bộ lệnh viết bằng chữ qua `lang_vi`, khác nhau ở cách giải; **`kws`** phân
lớp một bộ lệnh cố định lúc học. Kconfig `AI_ENGINE_COMMAND_BACKEND` chọn thư mục nguồn nào dựng vào `ai_engine`
(§4.5.2), và ảnh model khai đường của nó trong `meta.json` (§6.3). Sản phẩm chạy **`ctc`** (ADR-0015):
`sdkconfig.defaults` chọn đường của model đang khoá ở lock. `kws` chưa có mạng trên chip; Kconfig chọn nó thì chỉ dựng vỏ
`src/command/` (E11-T17). Đơn vị và phép chấm dưới đây là của `ctc`, rồi `rnnt`; `kws` ở sau.

**Đơn vị nhận dạng** của `ctc` là 44 đơn vị ở trên, **thanh chen trong cùng chuỗi CTC**: một đầu ra, CTC tự căn thanh
vào âm tiết. Chốt theo số đã công bố, không bằng phép so của repo (ADR-0010):

| Đường | Bộ ký hiệu | Giá |
|---|---|---|
| Âm đoạn + đầu ra thanh riêng | ~45 + 6 | hai đầu ra phải khớp theo thời gian; tầng thanh đứng riêng có lỗi thanh cao nhất |
| Âm vị mang thanh | vần × 6 thanh, hàng trăm | bộ ký hiệu phình; đổi hợp đồng `lang_vi` đã đóng băng (§4.5.5); lỗi gộp ngang các đường khác |
| Âm tiết | vài nghìn | quá nhiều ký hiệu cho đầu ra của một mạng chạy trên chip |
| **Nhãn thanh chen trong chuỗi CTC** | 44 | **chọn**: bộ ký hiệu nhỏ nhất, một đầu ra, `lang_vi` đã sinh và khớp từng bit |

**`ctc`** — encoder chạy dòng cùng bộ khung với MultiNet7, mạng nhận lệnh mới nhất Espressif chạy trên chính ESP32-S3,
dựng lại từ trọng số của nó (ADR-0013): ba tích chập 2D 3×3 (8, 32, 48 kênh) giảm khung rồi chiếu xuống bề rộng 160;
6 lớp chia 4 tầng (1, 2, 2, 1 lớp) ở tốc độ khung ×1, ×2, ×4, ×2, hạ và nâng khung giữa các tầng; mỗi lớp ba khối
feedforward bề rộng 320, hai khối tích chập có cổng (nhân theo chiều sâu 17, 9, 5, 9 theo tầng) và một khối trộn thay self-attention,
cộng một hệ số chuẩn hoá và một nhánh tắt; đầu CTC. MultiNet7 không có chiều cao độ nào và bản tiếng Trung của nó bỏ
thanh; `ctc` giữ đơn vị của ADR-0010 và đặc trưng của ADR-0017 — log-mel 80 cộng ba chiều cao độ, 44 đơn vị có nhãn thanh — và đầu ra
31,25 khung mỗi giây cho chuỗi đơn vị có thanh 🔬. Tăng cường lúc học, mỗi lần rút mới khi câu vào lô, trước mặt nạ
SpecAugment: cửa sổ mở ở một khoảng trước bước có tiếng đầu rút đều trong `train.augment.lead_s`, không dài hơn khoảng
cửa sổ đã có, vì board mở 2,0 s nhưng lệnh nói sát nhau bị cửa sổ trước chặn ngắn hơn, và mạng chỉ học đúng 2,0 s thì
dựa vào nó (`measurements/command.md` §12.12); đổi nhịp giữ cao độ (kéo hay nén trục bước theo hệ số rút log-đều trong
`train.augment.tempo`, không bao giờ ít bước hơn số khung CTC cần cho chuỗi đơn vị của câu, delta cao độ nhân theo),
time-warp của SpecAugment quanh một bước, một độ nghiêng thẳng qua các dải mel, và co giãn trục tần số (VTLP: mỗi dải mel
lấy phổ ở tần số tâm của nó chia một hệ số rút log-đều trong `train.augment.vtlp`; ba chiều cao độ là tỉ số nên giữ
nguyên), để mạng gặp cả giọng trầm và giọng cao hơn tập học (`measurements/command.md` §12.12); cộng đổi tốc độ lúc mô
phỏng của §1.2, vì tập học gần như không có câu nói nhanh (`measurements/command.md` §4). Đổi nhịp và time-warp lấy nguyên bước gốc gần nhất cho mỗi bước mới, bỏ
bớt hay lặp lại bước, không bao giờ trộn hai bước: board không bao giờ đưa khung trộn, và mạng học trên khung trộn
nghe khung thật kém hơn (`measurements/command.md` §8). Tập học là **mọi mẩu tiếng nói đã sàng lọc** của các kho ở `split.corpora`,
không trần giờ (từ split `command/v3`), cắt thành mẫu như board cắt cửa sổ (§1.2), cộng các phiên thu qua board mà `split.board` giao cho `train` (§1.3): câu cắt như Cửa 3 qua
đúng chuỗi của board, chỉ cửa sổ chứa đúng một câu mà chuỗi chạy riêng phiên ấy từ đầu tìm thấy, không chung câu ấy
với cửa sổ khác, cả hai dài trong `split.board.min_s`–`max_s`, đặt tên theo câu ấy (cửa sổ thừa, tách đôi hay gộp câu của chuỗi chạy liền không vào học, §3.12), nhãn là lời nhắc của phiên, trừ các lượt `split.board.noise` ghi là tiếng động (`measurements/command.md` §11), mỗi shard của chúng có mặt `split.board.repeat` lần trong thứ tự shard, để vài trăm câu ấy
vẫn vào lô giữa hàng trăm nghìn câu mô phỏng; cộng các câu cốt lõi (dưới đây) từ split
`command/v10`. Đặc trưng float16 của nó lớn hơn RAM máy học, nên bộ nạp giữ một vòng đệm cỡ
`train.pool_gb`: mỗi `train.rotate_steps` bước nạp thêm một shard, đè lên shard cũ nhất. Thứ tự shard rút lại mỗi lượt
bằng seed. Trung bình và độ lệch vẫn tính trên cả tập học, và lượt học tiếp tục dựng lại đúng vòng đệm của bước dừng.
Lô `train.batch` câu rút trong một nhóm độ dài: câu của vòng đệm xếp theo số bước, chia `train.length_groups` nhóm bằng
nhau; mỗi bước rút đều một nhóm rồi rút đều câu trong nhóm, nên câu nào cũng được rút đều như rút thẳng cả vòng, mà lô
chỉ đệm tới câu dài nhất của nhóm: đệm tới câu dài nhất cả vòng thì chừng 40% khung GPU là phần đệm
(`measurements/command.md` §12.13).

**Dataset của hệ web** (§10.9, chủ repo 08/12). Bước `app-join` của chuỗi dựng split dẫn xuất từ split gốc cộng các dataset
bật cho Lệnh, mỗi mẩu ở vai người nói của nó trong manifest: `train` vào `train_app.txt` và học cùng tập học, `val` vào
`val_app.txt` và chấm cùng `val.txt`, `test` vào `test_app.txt`, tập thử người thật qua board. Bản thu dài cắt theo mốc từng
từ như `app-split`; chữ `ASR` chưa ai sửa chỉ vào `train`.

**Nhìn trước** (`model.lookahead_frames`). Encoder nhân quả chỉ thấy tiếng đã qua, nên đơn vị của âm tiết đầu ra khi
mạng chưa nghe phần sau của chính âm tiết ấy và âm tiết kế tiếp: thanh đúng ở âm tiết đầu kém các âm tiết sau 8–10
điểm ở mọi cách nghe cao độ (`measurements/command.md` §12.25). Lớp nhìn trước là một tích chập theo chiều sâu nhân
`lookahead_frames` + 1 trên trạng thái encoder ngay trước đầu CTC, như row convolution của DeepSpeech2 (Amodei và cộng
sự, 2016): khung t đọc trạng thái t … t + `lookahead_frames`; trọng số khởi đầu là phép đồng nhất, 1 ở khung t và 0 ở
các khung sau, nên mạng mới ra đúng mạng nó khởi từ. 12 khung CTC là 0,384 s, trong 0,4 s `utterance.gap_s` board vốn
chờ trước khi chốt câu (§5.4), nên quyết định không trễ thêm. Luật cắt cửa sổ không đổi: sau bước cuối của cửa sổ nối
`hop_stride × lookahead_frames` bước đặc trưng bằng trung bình lúc học, tức 0 sau chuẩn hoá, để các khung cuối có
tương lai, ở lúc học, lúc chấm và trên chip như nhau. Trên chip lớp ấy là tích chập nhân quả thường mà `StreamingCache`
giữ được, đầu ra trễ `lookahead_frames` khung; `ai_engine` đẩy thêm các bước trung bình ấy khi câu chốt và `meta.json`
khai `lookahead_frames` (§6.3), phần firmware làm khi lượt thử dưới đây thắng và thay được v8.

**Học tinh chỉnh** (`train.init`, `train.hold`). Lượt học bắt đầu từ trọng số cuối và trung bình, độ lệch của run
`train.init`, với bộ tối ưu và lịch tốc độ học mới; `train.hold` giữ các chiều cao độ nó nêu ở trung bình lúc học trong
mọi lô và mọi lần chấm, nên cột của chúng trong `front.proj` không nhận gradient và deploy gập chúng (§3.14) ra đúng mạng
đã học. Học tinh chỉnh với cả ba chiều giữ làm "tắt" của chủ repo tụt: từ v8, không nhìn trước, Cửa 3 đúng nhất 170/209
so với 194/209 của v8, "tắt đèn" 17/35 so với 32/35 (`measurements/command.md` §12.29). Nên lượt thử nhìn trước (chủ repo
duyệt 08/10) học tinh chỉnh từ v8 với cao độ SwiftF0 như v8 học, không giữ chiều nào, rồi chấm như board nghe, cả ba
chiều giữ ở trung bình: hai lượt cùng seed, split và số bước, (D) không nhìn trước, làm đối chứng; (C)
`lookahead_frames` 12. Chấm cả hai bằng Cửa 3 ở δ₁ 100 ‰, δ₂ 25 ‰, `tone_flip places` và `tone_flip owner`. C thắng khi
Cửa 3 nhận đúng hơn D quá 5 câu (nhiễu đếm) mà từ chối không kém, hoặc thanh âm tiết đầu trên `val` hơn D quá 2 điểm mà
Cửa 3 không kém; C chỉ thay v8 trên board khi Cửa 3 nhận đúng của nó không kém v8.

**Học từ đầu không cao độ, rồi nhìn trước từ đầu** (chủ repo duyệt 09/10). Lượt nhanh E học đúng công thức v8, cùng seed
và split, với `train.hold` `pitch` từ bước 0, dừng ở bước 10 000 của lịch 40 000 bước; đối chứng là checkpoint 10 000
của v8, nên hai mạng chỉ khác ở cao độ lúc học. Chấm cả hai như board nghe, cả ba chiều giữ: Cửa 3 ở δ₁ 100 ‰, δ₂ 25 ‰,
`tone_flip owner` và `tone_flip places`. E đạt khi Cửa 3 nhận đúng không kém v8 ở cùng bước quá 5 câu và "tắt" của chủ
repo không kém quá 5 câu. Sau đó một lượt đủ 40 000 bước, `lookahead_frames` 12, cùng seed và split: không cao độ nếu E
đạt, cao độ SwiftF0 như v8 nếu không; chấm như trên, và nó thay v8 khi Cửa 3 nhận đúng hơn v8 quá 5 câu mà từ chối không
kém, rồi mới làm phần firmware của lớp nhìn trước.

**Sàng kiến trúc trước lượt học lại của S31** (chủ repo duyệt 30/11). Lỗi của mạng nằm ở chính mạng float, không ở int8:
int8 chỉ thêm 0,014 lỗi đơn vị `test`. Phần lớn lỗi là âm cuối n/ng, c/t, nguyên âm ă/a, ô/o, thanh ngang/huyền, hỏi/ngã,
nặng nhất khi xa, vang, ồn (`measurements/command.md` §4). Sáu lượt học từ đầu chạy trên split `command/v9` và bản dựng của
nó, `pitch_source` bỏ trống để ba chiều cao độ là của hợp đồng như chip tính. Lượt học `ctc` tất định: cùng seed thì
trùng từng bit (`measurements/command.md` §13), nên G1 và các biến thể cùng seed chỉ khác nhau ở kiến trúc. Cả sáu cùng
40 000 bước và mọi khoá `train` khác của `command_ctc.yaml`:

| Lượt | Khác bản gốc | Nhắm vào |
|---|---|---|
| G1, G2 | không; hai `train.seed` khác nhau | nhiễu giữa hai lượt học cùng công thức |
| A1 | `model.width` 192, `model.ff_width` 384, ~1,45 lần tham số | sức tách các cặp âm khó |
| A2 | 9 lớp: 2, 3, 2, 2 lớp ở bốn tầng | như A1, thêm ngữ cảnh |
| B | `model.pitch_every_layer`: ba chiều cao độ, trung bình về tốc độ khung của tầng, chiếu 1×1 cộng vào đầu mỗi lớp; phép chiếu khởi đầu bằng 0 | thanh: nay cao độ chỉ vào mạng ở `front.proj` |
| C | `model.mixer` `attention`: khối trộn thành attention nhân quả nhiều đầu trên các khung đã qua trong `model.attention.context_s`, ở tốc độ khung của tầng, mỗi đầu một độ lệch theo khoảng cách học được | nguyên âm và thanh cần ngữ cảnh dài hơn trung bình 8 khung |

Mỗi lượt chấm bằng bốn thước:
- lỗi đơn vị `val` và `test`, nghe cao độ của hợp đồng;
- `tone_flip places`;
- `tone_flip owner`;
- Cửa 3 float, nghe cao độ của hợp đồng, so ở cùng số nhận nhầm (chủ repo, 01/12).

Ngưỡng cố định trộn sức phân biệt lệnh với độ tự tin của điểm: một lượt điểm thấp hơn bị cắt nhiều hơn ở cả hai phía
(`measurements/command.md` §15). Nên mỗi lượt được dò ngưỡng riêng: δ₂ trên `quant.thresholds.margin_sweep`, δ₃ trên
`quant.thresholds.syllable_sweep`, và với mỗi cặp ấy δ₁ lớn nhất mà số câu không phải lệnh bị nhận không quá mức. Số đem
so là số lệnh nhận đúng lớn nhất ở mức `quant.screen_false_accepts` đầu tiên, 1 trên 150 câu. Hai mức sau, 3 và 10 câu,
và Cửa 3 ở δ₁ 100 ‰, δ₂ 25 ‰ được ghi kèm. Ngưỡng chọn ngay trên Cửa 3 nên lạc quan như nhau cho mọi lượt: chỉ dùng để
so, ngưỡng deploy vẫn chọn trên `val` (`quant thresholds`).

Nhiễu đếm n là số lớn hơn giữa 5 câu và độ lệch của số đem so ấy giữa G1 và G2. Một biến thể thắng bản gốc khi một trong
hai điều sau đúng:
- Cửa 3 nhận đúng ở cùng số nhận nhầm hơn lượt G tốt hơn quá n câu;
- lỗi đơn vị `test` thấp hơn cả hai lượt G quá 0,01 mà Cửa 3 ấy không kém lượt G tốt hơn quá n câu.

Run sản phẩm `20261007_439d763-dirty_f438bd` chấm cùng thước, trên cao độ của hợp đồng v9. Lượt học cuối của S31 phải hơn
nó ở cùng số nhận nhầm, không chỉ hơn G1, G2.

**Lượt chẩn đoán D1** (chủ repo, 03/12). Học tiếp run sản phẩm trên `command/v9`, float hay QAT, hạ lỗi đơn vị trên câu
mô phỏng mà làm mất 10–15 lệnh trên phiên thu thật (`measurements/command.md` §17): có thứ trong bản dựng v9 hay trong
lượt học làm mạng khái quát kém sang tiếng thật. Dữ liệu của bản dựng ấy chỉ khác bản run sản phẩm học ở cao độ lúc học
(của hợp đồng, int8 chạy luồng, so với SwiftF0 float cả phiên của `pitch_source`): lượt mô phỏng phòng, nhiễu chạy lại ra
lại log-mel của v7 (`measurements/command.md` §18). D1 học như G1 trên split `command/v9_swiftf0`: file split chép nguyên
byte từ v9, log-mel nối cứng từ bản dựng v9 (`simulate.mel_from: v9`, chỉ nối khi mô phỏng lại ra trùng từng bit), cao độ
SwiftF0 float cả phiên như run sản phẩm. Chấm cùng thước trên cao độ hợp đồng v9. D1 ra gần G1, G2
(`measurements/command.md` §19): cao độ lúc học không phải thủ phạm, nên lượt cuối của S31 học trên cao độ của hợp đồng.
Chênh còn lại nằm ở code học đổi giữa run sản phẩm (07/10) và G1 (30/11), hoặc ở chính lượt của run sản phẩm: cây có sửa
chưa commit, lượt học không tất định, nên không học lại được. Chủ repo chốt code học hiện tại, không chẩn đoán thêm (14/12).

Đợt sàng dừng ở G1, G2, B và D1 (chủ repo 14/12): C dừng ở bước 4 000, A1 và A2 không chạy, cỡ mạng xét lại sau lượt cuối
của S31. Lượt ấy học trên `command/v9_esp32s31_ulunas` (KẾ HOẠCH S31 §3.9) bằng công thức của G1 cộng B, bề rộng 160, rồi
lượng tử như §3.14. B vào lượt ấy theo quyết định của chủ repo (03/12) dù chưa thắng theo luật trên: ở 1 trên 150 câu nó
hơn G2 4 câu, chưa quá n, nhưng không kém lượt G nào ở cùng số nhận nhầm và chỉ thêm mỗi lớp một phép chiếu 1×1 từ ba chiều
cao độ (`measurements/command.md` §16). Lượt cuối cũng phải vừa phân vùng `models_0` của S31. C muốn vào một lượt sau thì
phải thắng trước, và khi ấy op chạy dòng của nó, với cache các khung đã qua, làm ở `ai_engine` trước.

**Lượt gộp theo Zipformer đầy đủ** (chủ repo 16/12: gộp hết vào một lượt, không thử riêng từng phần). MultiNet7 là
Zipformer thu nhỏ và bỏ lại vài phần mà bài báo đo là có lợi (`measurements/command.md` §20). Một lượt học từ đầu mang
đủ cấu trúc của nó, mười một phần dưới đây, trên cùng split, seed, số bước, bề rộng, số lớp và **cùng cách học** với lượt
S31-T16: Adam, 0,001 xuống 1e-5 theo cosine. Công thức nằm ở
`configs/models/command_ctc_zipformer.yaml`, chồng lên `command_ctc.yaml` bằng `SET="recipe=zipformer …"`. Giá trị
mặc định của mọi khoá là cách cũ: run cũ đọc, lượng tử và học tiếp như trước.

| Phần | Khoá | Làm gì | Trên chip |
|---|---|---|---|
| Swoosh | `model.activation: swoosh` | SwooshL giữa hai phép chiếu của feedforward, SwooshR sau các tích chập, thay cho Swish | cùng op bảng tra int8, khác nội dung bảng: bản vá `fuse_swoosh` (§3.14) |
| Trộn theo kênh | `model.blend: channel` | hệ số của bypass và combine mỗi kênh một số, giữ trong [sàn, 1]; sàn đi từ 0,9 xuống 0,2 trong `model.blend_floor.steps` bước đầu | `b` gộp vào thang của chuẩn hoá như §3.14, `(1 − b)·x` nhân theo kênh |
| BiasNorm | `model.norm: bias`, `model.front_norm: true` | chia cho RMS của `x − b`, `b` học được mỗi kênh một số, rồi nhân một thang học được: khung nhỏ ra vẫn nhỏ hơn khung to; thêm một cái ở lối ra của phần đầu, như Zipformer, vì chú ý đọc thẳng dòng vào lớp | op riêng `BiasNorm` của `ai_engine`, dùng chung cho S3 và S31 (§3.14) |
| Gộp khung học được | `model.downsampling: learnt` | lúc xuống nhịp, 2 hay 4 khung của một nhóm gộp theo trọng số học được (softmax, bắt đầu bằng nhau) thay cho trung bình | `AveragePool` thành tích chập theo chiều sâu cùng cỡ |
| Attention dùng chung | `model.mixer: zipformer`, `model.shared_attention` | thay khối trung bình 8 khung. Mỗi lớp tính trọng số chú ý một lần từ lối vào của lớp (4 đầu; truy vấn và khoá 32, vị trí tương đối 4 chiều mỗi đầu) rồi dùng ba lần: khối phi tuyến `y · Σ w·(x · tanh s)` theo đầu thứ nhất, một tự chú ý ngay sau nó, một tự chú ý nữa sau bypass giữa lớp (giá trị 12 mỗi đầu). Mỗi khung nhìn trọn khúc của nó và 8 khúc trước, 2,048 s; trước đầu câu khoá và giá trị là 0, đúng như bộ đệm trống của chip | hai op riêng `ChunkWeights`, `ChunkAttend` (§3.14); thêm ~0,8 triệu trọng số |
| Nhìn trước trong khúc | `model.chunk_lookahead: true` | mỗi khối tích chập cộng thêm một tích chập theo chiều sâu đọc khung hiện tại và các khung sau nó **trong cùng khúc 16 bước**, lối ra nhân một hệ số mỗi kênh mỗi chỗ trong khúc, như bản chạy dòng của Zipformer; khung đầu khúc ở nhịp 1 thấy thêm 7 khung, 224 ms, khung cuối khúc không thấy thêm gì | không thêm trễ, vì chip chỉ chạy khi đã đủ khúc; mỗi khối thêm một `Conv` đệm phải không bộ đệm khung, một `Mul`, một `Add`, đều là op của esp-dl: bản vá `chunk_convolutions` (§3.14) |
| Bypass giữa lớp | `model.mid_bypass: true` | sau feedforward thứ hai, dòng của lớp trộn lại với lối vào theo hệ số mỗi kênh, cùng sàn với bypass cuối lớp | hai `Mul`, một `Add` mỗi lớp |
| Khối bắt đầu nhỏ | `model.residual_init` [0,1; 0,05] | phép chiếu cuối của mỗi khối khởi tạo ở một phần mười cỡ thường với feedforward, một phần hai mươi với chú ý và tích chập, nên lúc đầu lớp gần như chép lối vào | không đổi |
| Phần đầu bắt đầu đúng cỡ | `model.front_init` [3; 5; 5; 2] | trọng số của ba tích chập và phép chiếu ở phần đầu khởi tạo to hơn cỡ thường từng ấy lần. Phần đầu của tác giả đọc log-mel thô cỡ 11, của mạng này đọc đặc trưng đã chuẩn hoá về 1: giữ cỡ thường thì lối ra tích chập thứ ba chỉ cỡ 0,02 và Swoosh ở đó gần như tuyến tính (`measurements/command.md` §22) | không đổi |
| Phanh điểm chú ý | `train.scores` | phạt những điểm đứng xa trung bình cửa sổ của khung hơn một ngưỡng, ngưỡng đi từ 6 tới 25 trong 11 000 bước đầu. Chỉ phép chiếu truy vấn, khoá và bảng khoảng cách của chính chú ý học nó; truyền nó xuống dòng vào lớp thì nó từng lấn át bài học ở phần đầu mạng gấp hai mươi lần. Bản gốc chỉ có ngưỡng 25: lô của họ lớn gấp gần hai mươi lần, còn ở đây gradient của nghìn bước đầu phần lớn là nhiễu, và không có phanh thì chú ý chụm vào một khung với Adam cũng như với ScaledAdam (§21, §22 của file đo) | không có gì |
| Bỏ ngẫu nhiên lúc học | `train.skips.use: true` | một phần tư số bước khối phi tuyến nhìn đều mọi khung, nửa số bước bỏ điểm vị trí; từng câu bỏ qua cả ba khối chú ý hay một khối tích chập (20%), feedforward hai, ba (10%). Các mức ấy xuống 2,5%, 0, 5% và 1% ở bước 11 000; chú ý và tích chập về 0 ở bước 43 000. Trọng số chú ý không bỏ, như bản gốc. Thiếu phần này thì chú ý của mọi lớp chụm vào một khung từ trước khi mạng nhận ra âm nào, và lớp khuếch đại gradient (`measurements/command.md` §21) | không có gì |

Phần chip ước 🔬 từ ~122 lên 155–160 ms mỗi khúc 256 ms ở S3: ~25 ms đọc và nhân thêm trọng số của attention, ~8 ms cho hai op
của nó bằng C++ thuần, 3–5 ms cho BiasNorm, nhìn trước trong khúc và bypass giữa lớp. Bộ đệm khoá và giá trị ~65 KB PSRAM.
`.espdl` ~4,7 MB ở S31, cả bộ model ước ~7,8 MB trên 7,93 MB của `models_0`, nên cỡ đo lại ngay sau khi lượng tử. Lượt này
nhắm S31; S3 giữ công thức cũ tới khi có lượt học riêng trên âm của chuỗi S3. Cái giá khác là phiên bản: model có op riêng
mới chỉ chạy trên firmware có op ấy, nên bản phát hành đầu tiên mang nó đặt `minFwVersion` là firmware đó (§10.10).

Để ngoài lượt này:
- CR-CTC: mạng không học vẹt (`measurements/command.md` §20), và nó tốn gấp đôi giờ học.
- Bỏ cả lớp và dropout trên kênh của feedforward: để chống học vẹt ở mạng mười chín lớp trở lên học hàng trăm nghìn bước; mạng này sáu
  lớp, 40 000 bước, không học vẹt.
- Nhìn trước quá khúc: một lớp 12 khung trước đầu CTC (`model.lookahead_frames`) đã thử ba lần, lỗi đơn vị `val` giảm
  1,5–2% mà Cửa 3 không hơn (`measurements/command.md` §12.29, §12.30, §12.35).

Lô dài nhất của mạng này giữ ~2,4 GB cho lượt lan ngược (mạng của S31-T16: ~1,4 GB), quá cỡ GPU 4 GB, nên mỗi bước chia 32
câu làm hai nửa theo độ dài (`train.parts`), chạy lần lượt rồi cộng gradient: cùng lô, cùng phép học.

Các lịch của phần bỏ ngẫu nhiên đi theo số giây tiếng đã nghe, như bản gốc: họ đếm bước quy về lô 600 giây, lô này ~221 giây, nên mỗi
mốc của họ nhân 2,7. Sàn của hệ số trộn giữ 8 000 bước, nhanh hơn luật ấy: mạng tự kéo phần của các tầng nhịp chậm xuống quanh 0,45 ngay khi
được phép.

**Cách học của tác giả để ngoài lượt này**: ScaledAdam (`train.optimiser: scaled_adam`) và các số hạng giữ activation, Whitener cùng
Balancer (`train.constraints`). Cả hai có trong mã và chạy được bằng `SET`, nhưng được chỉnh cho mỗi bước ~4 000 giây tiếng, lô này ~221.
Bước của ScaledAdam tỉ lệ với cỡ của tensor, nên chỗ khởi đầu nhỏ gần như đứng yên còn điểm chú ý phình theo cấp số nhân khi gradient phần
lớn là nhiễu. Năm lượt đã thử: ba lượt không vào học, một lượt hỏng ở bước 8 000, một lượt chú ý chụm từ bước 1 000; lượt khoẻ nhất vẫn kém
S31-T16 ở mọi mốc (`measurements/command.md` §21, §22). Adam thì mọi trọng số bước gần bằng nhau, nên phép chiếu truy vấn và khoá, vốn khởi
tạo nhỏ đi 32^¼ lần thay cho phép chia điểm, học chậm đi đúng từng ấy lần (`train.adam_groups`).

`attention_peak` ở mỗi lần chấm `val`, trung bình trọng số lớn nhất của mỗi khung ở lớp chụm nhất, báo sớm chú ý đang mở hay đã chụm:
gần 1 là chụm. Lượt gộp thắng theo luật
của đợt sàng ở trên với lượt S31-T16 làm mốc, rồi mới lượng tử và vào bản phát hành; thua thì S31 giữ run của S31-T16.

Cỡ chọn theo chất lượng: rộng hơn hay sâu hơn MultiNet7 (bề rộng 128, feedforward 256, khoảng 2,1 MB int8 🔬) khi µs đo
trên board còn trong ngân sách §3.3. Bề rộng 160 và feedforward 320 (ADR-0017) có 3,14 triệu tham số cho encoder và đầu
CTC, `.espdl` 3,4 MB, chạy 10,2 ms mỗi 32 ms trên board B với trọng số ngẫu nhiên (`measurements/latency.md` §18); bộ nhớ
nới theo §6.1 (ADR-0018) và §6.6. Học CTC cộng RNN-T phụ trợ như MultiNet7, so với CTC trơn cùng seed, split và số epoch.
**Dòng cộng dồn trong lớp có trần.** Dòng ấy chỉ đi vào phép chuẩn hoá cuối lớp, nên loss không giữ cỡ của nó và nó trôi
được tới hàng trăm nghìn; int8 một số mũ cho cả tensor, nên khung nhỏ hơn khung lớn nhất cỡ trăm lần thì mất
(`measurements/command.md` §10). Lúc học, mỗi khung của dòng sau mỗi khối cộng vào có RMS trên `train.stream.cap_rms`
thì loss cộng thêm `train.stream.weight` nhân bình phương số octave vượt trần, trung bình theo khung, cộng qua mọi điểm
của mọi lớp; dưới trần không thêm gì. Mỗi lần chấm `val` ghi RMS khung lớn nhất của dòng và lớp chứa nó. Chạy
int8 qua esp-dl với `StreamingCache`: một lớp encoder được xuất và chạy dòng trên board trước (E11-T12); không đạt thì
lùi về TCN nhân quả tách chiều sâu, đường E11-T10 đã chạy khớp từng bit. **Giải bằng chấm có ràng buộc**, không giải
tham lam rồi so chuỗi:

```
với mỗi lệnh c, mỗi biến thể v của c:
    s(v) = log P(v | X) / T_W       thuật toán tiến CTC trên ma trận xác suất X; T_W khung của cửa sổ window_s
s(c) = max_v s(v)
s_free = điểm đường tốt nhất không ràng buộc (vòng đơn vị tự do)
chọn c* = argmax s(c), v* = biến thể điểm cao nhất của c*
phần của c*: mỗi đoạn âm tiết liền nhau của một biến thể của c*, thiếu ít nhất một âm tiết
π = đường Viterbi của v*;  hụt(t) = max_k log X_t(k) − log X_t(π_t)
s_syl = max trên các âm tiết a của v* của  Σ_{t thuộc a} hụt(t) / T_W
từ chối khi  s_free − s(c*) > δ₁   hoặc   s(c*) − s(c₂) < δ₂   hoặc   s(p) ≥ s(c*) với một phần p của c*
         hoặc  v* có từ hai âm tiết và s_syl > δ₃
```

**Phần của lệnh không được hơn cả lệnh.** Chia cho `T_W` làm phần thiếu của một lệnh loãng theo cả cửa sổ: nói mỗi "chụp",
thuật toán tiến vẫn ép "ảnh" vào vài khung, mất vài chục nat, chia cho `T_W` còn dưới `δ₁`; không lệnh nào khác có
"chụp" nên `δ₂` cũng qua. Vòng tự do không bắt được chỗ thiếu cục bộ ấy, phần của lệnh thì bắt được: "chụp" một mình
hơn "chụp ảnh" khi chỉ có "chụp", và kém khi có đủ, vì lúc ấy nó phải đổ các khung của "ảnh" vào blank. Phép so là so
dấu, không ngưỡng: bắt phần kém cả lệnh `δ₂` nữa thì Cửa 3 mất thêm nhiều câu nhận đúng, vì chữ đầu của "tăng âm lượng"
nhiều câu nghe rất yếu (`measurements/command.md` §3). Âm tiết `lang_vi` nào cũng kết bằng đúng một đơn vị thanh, nên
phần tách thẳng từ chuỗi đơn vị của biến thể, không thêm gì vào hợp đồng gọi; chỉ phần của `c*` được chấm, vài chuỗi
ngắn mỗi câu.

**Âm tiết kém nhất của lệnh có trần `δ₃`.** Câu bộ lệnh không có mà chỉ khác một lệnh ở một âm tiết, như "bật đèn" khi
bộ có "tắt đèn" mà không có "bật đèn", chỉ kém lệnh ấy trên vài khung của âm tiết khác nhau: chia cho `T_W`, khoảng
cách tới vòng tự do vẫn dưới `δ₁`. Trên board B mạng nghe ra "bật" (`b_<` ở 57/63 cửa sổ, thanh nặng ở 58/63), mà âm
tiết "tắt" chỉ kém vòng tự do 51–162 ‰, nên ở `δ₁` 200 ‰ 42/80 cửa sổ "bật" thành lệnh (`measurements/command.md`
§12.27). Lệnh nói đúng mà xa thì hụt rải trên mọi âm tiết, 20–50 ‰ mỗi âm tiết (§12.23); âm tiết kém nhất của lệnh nghe
đúng có trung vị 28 ‰. Cách tính: đường Viterbi `π` của `v*` đi đúng các bước của thuật toán tiến (đứng yên, sang trạng
thái kế, nhảy qua blank khi hai nhãn khác nhau), mở ở blank đầu hay đơn vị đầu, kết ở đơn vị cuối hay blank cuối; bằng
điểm thì chọn đứng yên, rồi sang kế, rồi nhảy, và kết ở blank cuối. Hụt của khung t là log-xác suất của lớp cao nhất
khung ấy trừ log-xác suất của nhãn `π` đi qua, đều là float32 của `frame_log_probs`. Khung trên một đơn vị tính cho đơn
vị ấy, khung trên blank tính cho đơn vị sau nó, khung sau đơn vị cuối tính cho đơn vị cuối; âm tiết cắt như phần (mỗi âm
tiết kết bằng một đơn vị thanh); hụt cộng theo thứ tự khung bằng float32, chia `T_W`. Viterbi, không phải thuật toán
tiến, vì chia hụt cho từng khung cần một cách căn; chỉ `v*` được căn, một lượt mỗi cửa sổ. Lệnh một âm tiết không có
trần ấy: âm tiết của nó là cả lệnh, trần thành một `δ₁` chặt hơn mà không bắt thêm câu na ná nào.

**Thuật toán tiến chạy trong miền xác suất, mỗi trạng thái một số mũ riêng.** Trong miền log, mỗi trạng thái mỗi khung
cần hai, ba `exp` và một `log`; FPU của S3 chỉ có float, nên `exp` và `log` khớp từng bit với Python phải giả lập double,
706 ms một lần chấm bộ lệnh mặc định trên board B (`measurements/latency.md` §13). Ở đây mỗi trạng thái giữ phần định trị
float32 trong [1, 2) cùng một số mũ nguyên: cộng và nhân làm tròn như float32 nhưng không bao giờ tràn dưới, dù hai đường
căn cách nhau hàng nghìn nat, nên kết quả vẫn là tổng mọi đường căn, không xấp xỉ. Trong một phép cộng, số hạng có số mũ
thấp hơn số mũ lớn nhất quá 100 thì bỏ, vì làm tròn float32 đằng nào cũng xoá nó. `exp` chạy một lần mỗi khung × lớp vào
vùng làm việc người gọi cấp, 8 byte mỗi ô (cửa sổ 3 s: 94 × 45, ~34 KB ở PSRAM); `log` một lần mỗi biến thể. Vùng ấy
còn giữ log-xác suất của mọi khung, 4 byte mỗi ô, cho đường Viterbi của `v*`, và con trỏ lùi của nó, một byte mỗi trạng
thái mỗi khung. Mỗi trạng
thái mỗi khung còn hai phép cộng, một phép nhân và chỉnh số mũ: board B đo 14,7 ms cho bộ lệnh mặc định (19 biến thể) và
79,4 ms cho 64 lệnh (`measurements/latency.md` §13), trong ngân sách ≤ 100 ms một lần chấm như `kws`. Trên máy, thuật
toán tiến của mọi biến thể đi dần theo khối mạng của cửa sổ (Chạy `ctc` trên máy, dưới), nên lúc câu chốt chỉ còn khối
cuối và phần của `c*`: phần kết đo 1,5 ms với bộ lệnh mặc định, 1,8 ms với 64 lệnh (`measurements/latency.md` §16). Chi
phí chấm đi theo số biến thể, nên bộ tới 64 lệnh (§4.5.5) đo phần chấm dần mỗi khối trên board trước khi dùng. Mọi cách đọc
của bộ lệnh chấm trên một cây tiền tố: mỗi nút là một đơn vị, giữ trạng thái của đơn vị ấy và trạng thái blank sau nó,
chung cho mọi cách đọc mở đầu như nhau; mỗi khung cập nhật mỗi nút một lần, con trước cha, bằng đúng phép cộng nhân của
lượt tiến từng cách đọc, nên điểm của mỗi cách đọc trùng từng bit với chấm riêng nó và bản soi gương không đổi. Cây nằm
trong vùng cấp lúc nạp model, đủ `AI_ENGINE_COMMAND_CTC_NODES_MAX` 8 192 nút (`measurements/ram.md` §4);
`test64_vi.json` dựng 1 015 nút từ 2 041 đơn vị; bộ cần hơn thì `_prepare` từ chối bằng `ESP_ERR_INVALID_SIZE`. `δ₁`, `δ₂`, `δ₃` ở NVS
`kws/cmd_reject`, `kws/cmd_margin` và `kws/cmd_syllable` (§6.2), gieo từ header của ảnh model (§6.3). Mọi board chạy đúng một bộ, của
model (chủ repo 19/12): giá trị đặt tay qua console chỉ để thử, xong thì `nvs del` cả ba khoá cho board gieo lại. Bộ nới 300/10/65 535 từng
đặt tay ở board B và C nhận nhầm 62 trong 369 cửa sổ không phải lệnh với từ điển của lượt nhật ký, bộ của ảnh 4 (`measurements/board_c.md` §13).

**Mọi điểm chia cho `T_W`**, số khung của một cửa sổ dài `window_s` (94 khung với 3 s), không chia cho số khung của cửa
sổ đang chấm; đơn vị là nat mỗi khung của `window_s`. Cửa sổ lệnh dài ngắn theo câu và theo chỗ nó mở (§5.4), mà khung
lặng góp gần 0 vào hiệu giữa hai đường, nên chia cho số khung thật thì `δ₁`, `δ₂` đổi nghĩa theo lượng lặng quanh câu:
cửa sổ ngắn làm khoảng cách to ra, cùng ngưỡng nhận thêm cả lệnh sai (`measurements/command.md` §5), và cửa sổ mở sau
`wake` còn ngắn hơn. Chia cho `T_W` thì ngưỡng giữ một nghĩa ở mọi cửa sổ, và ở cửa sổ đủ `window_s` nó chính là chia
cho số khung của cửa sổ. `ai_engine_command_result_t` mang `closest`, chỉ số của c* dù c* có được nhận hay không, `score_permille` =
1000·e^s(c*) (‰), `margin_permille` = 1000·(s(c*) − s(c₂)), `free_gap_permille` = 1000·(s_free − s(c*)) và
`syllable_gap_permille` = 1000·s_syl, ba trường sau theo phần nghìn nat mỗi khung của `window_s`, chặn ở 65 535; `δ₁`,
`δ₂`, `δ₃` cùng đơn vị ấy. Biến thể là chuỗi đơn vị
`lang_vi` của câu lệnh theo từng vùng, bỏ cách đọc trùng. Bản soi gương
`ctc/postproc/ctc_score.py` tính bằng float32 đúng thứ tự phép tính của C: `exp` là cùng một đa thức float32 ở hai bên,
và C dịch không gộp nhân với cộng, vì `madd.s` của S3 chỉ làm tròn một lần còn numpy làm tròn hai lần; `log` cuối mỗi
biến thể lấy bằng double rồi làm tròn về float. Hai bên khớp từng bit, `tolerance.yaml` cho sai số 0; bộ vàng ở
`contracts/golden/command_ctc/` có đối chứng âm, bản C ở `ai_engine/src/command_ctc/`.

**Chạy `ctc` trên máy** (`ai_engine/src/command_ctc/`, dựng khi Kconfig `AI_ENGINE_COMMAND_BACKEND` là `ctc`). Ảnh model
mang hai mục tên `command_ctc` (§6.3): `ESPDL` là đồ thị của bậc thang đã chọn (§3.14), xuất chạy dòng `chunk_hops` = 16
bước một lần; `NORM` là trung bình rồi độ lệch 83 chiều của `train`, float32. `ai_engine_load` dựng mạng và đọc `δ₁`,
`δ₂`, `δ₃` từ NVS `kws/cmd_reject`, `kws/cmd_margin`, `kws/cmd_syllable` một lần, vì `_begin` và `_score` không được
chặn (§4.5.5); thiếu khoá thì
nhánh coi như không có (`ai_engine_has` trả false, ghi log một lần), nên khoá phải được gieo trước lúc nạp.

- `_prepare` nhận bộ lệnh lúc khởi động và mỗi lần đổi bộ lệnh, kiểm như phép chấm kiểm, chép chuỗi nhãn của mọi biến
  thể vào vùng của nhánh.
- `_begin` xoá mọi `StreamingCache` của mạng, như cửa sổ bắt đầu từ bộ đệm rỗng lúc học và lúc chấm trên máy tính, xoá
  khối bước đang gom, đặt thuật toán tiến của mọi biến thể về khung 0, mở cửa sổ.
- `_step` nhận một bước 83 chiều, chuẩn hoá bằng `NORM`, đưa về lưới int8 của số mũ đầu vào (làm tròn về số chẵn gần
  nhất, chặn ở −128..127, như `Int8Net` của `ctc/quant.py`); đủ 16 bước thì chạy mạng một lần ra 8 khung × 45 lớp int8,
  đổi ra float theo số mũ đầu ra, lấy log-softmax từng khung, rồi đẩy thuật toán tiến của mọi biến thể và tổng của vòng
  tự do qua 8 khung ấy, cùng phép tính, cùng thứ tự từng biến thể như chấm một lần. Cửa sổ giữ tối đa 3 s: 188 bước,
  94 khung × 45 lớp float ở PSRAM; bước thứ 189 trả `ESP_ERR_NO_MEM`.
- `_score` đệm khối dở cuối cửa sổ bằng đặc trưng 0 đã chuẩn hoá, như lúc học đệm lô, chạy nó, giữ ⌈bước/2⌉ khung, đẩy
  nốt, rồi quyết: chỉ phần của `c*` còn chấm trên cả cửa sổ. Bộ lệnh đưa vào khác bộ `_prepare` đã nhận thì chấm lại cả
  cửa sổ trên bộ ấy, nên quyết định không phụ thuộc việc đã chấm dần hay chưa.

Log-softmax mỗi khung trừ lớp lớn nhất, cộng `exp` bằng cùng đa thức float32 và cùng số mũ riêng của phép chấm, lấy `log`
của tổng bằng double rồi làm tròn về float, rồi trừ: bản soi gương ở `ctc_score.py`, ca vàng cùng thư mục
`contracts/golden/command_ctc/`, khớp từng bit. Trên board, bản dò của E11-T12 chạy dòng chính mục `command_ctc` của ảnh và
so int8 từng khối với mô phỏng; rồi đặc trưng thô của các câu thu qua board đi qua `_begin`, `_step`, `_score`, và bốn
trường của kết quả chấm phải bằng quyết định Python lấy trên mô phỏng int8 của cùng cửa sổ; đo µs mỗi bước, mỗi khối
và mỗi lần chấm. **Cửa 3 đo trên chip**: mọi cửa sổ của Cửa 3 (§3.12, Thước) đi qua chip, và Cửa 3 đếm trên chính quyết
định của chip. Bản ghi giữ đầu vào int8 của từng cửa sổ, tức đặc trưng đã chuẩn hoá trên lưới số mũ đầu vào, vì chip
lượng tử về đúng lưới ấy; test dựng lại đặc trưng thô từ đó bằng `NORM` rồi gọi `_step`, nên chip thấy đúng các số int8
của bản thu. Bản ghi nằm ở phân vùng `voice` của bảng app thử (§6.1), chia theo lượt cho vừa phân vùng ấy như
`make listen-unit`: mỗi lượt mang chỉ số cửa sổ đầu của nó, các lượt sau lượt đầu chỉ chạy Cửa 3 và chạy trước cả bộ, vì
ca chạy dòng của cả bộ xoá khe model 0 khi xong.

Với `ctc`, thêm lệnh là thêm một dòng chữ (TỔNG QUAN §3.1): dòng mới đi qua `lang_vi` **ngay trên máy** lúc nạp
bộ lệnh, qua MQTT `down/commands` hoặc từ `storage/cmd/set.json` (§6.4). Phép kiểm chứng minh của
V5.5.8 là thêm một lệnh chưa từng có trong dữ liệu huấn luyện rồi đo nó.

**`rnnt`** — cùng encoder với `ctc`, giải bằng RNN-T như MultiNet7 giải trên chip (ADR-0016). Trong `libmultinet.a` của
ESP-SR 2.5.5, MultiNet7 gọi `rnnt_beam_search_with_fst`: tìm chùm RNN-T bị ràng buộc bởi FST dựng từ bộ lệnh lúc nạp
(`fst_compile_from_commands`, tất định hoá, tối giản), chạy mạng dự đoán và bộ nối mỗi bước (`decoder_joiner_run`), kiểm
tiền tố và hậu tố của lệnh (`fst_command_list_contains_prefix`, `_suffix`), chốt bằng một ngưỡng phát hiện; nó không gọi
hàm giải CTC nào, còn MultiNet6 gọi cả hai. Ở đây mạng giống MultiNet7, còn cách giải thì chấm chính xác mọi lệnh như `ctc`,
vì tìm chùm làm rơi lệnh đúng (bảng dưới, ADR-0016). Thêm lệnh vẫn là thêm một dòng chữ: cây lệnh dựng trên máy từ `lang_vi`.

| Phần | Chốt |
|---|---|
| Mạng | encoder của `ctc`, cùng mã, cùng cỡ, giữ cả đầu CTC; cộng **mạng dự đoán không trạng thái** như MultiNet7: nhúng 45 lớp (blank làm lớp đầu chuỗi) thành 384 chiều, tích chập theo chiều sâu trên 2 đơn vị cuối, ReLU; và **bộ nối**: chiếu khung encoder 128 → 384 và đầu ra mạng dự đoán 384 → 384, cộng, tanh, chiếu 384 → 45 |
| Học | RNN-T cộng CTC trong cùng một lượt, như cấu hình `rnnt_ctc` của MultiNet7: `rnnt_loss` của torchaudio trên cả lưới khung × đơn vị, cộng CTC nhân hệ số ở cấu hình; cùng split, seed, số bước, SpecAugment với lượt CTC trơn. Lượt ấy ra cả hai đầu, nên `ctc` và `rnnt` so trên cùng một encoder. Lưới của bộ nối dựng theo nhóm câu có checkpoint, mỗi nhóm không quá `rnnt.lattice_cells` ô (số câu × khung dài nhất × số đơn vị nhiều nhất cộng một): câu xếp theo cỡ lưới để nhóm ít ô đệm, câu một mình đã vượt ngân sách thì đi riêng. Nhóm theo số câu cố định thì nhóm có câu dài đòi một khối hàng trăm MB, tràn VRAM của card 4 GB dùng chung với màn hình Windows; loss và gradient không phụ thuộc cách nhóm |
| Chấm | **chấm chính xác mọi lệnh**, như `ctc`, không tìm chùm: xác suất của mỗi biến thể và mỗi phần cộng trên mọi cách căn của lưới RNN-T, tính xuôi theo khung trên **cây lệnh**. Mỗi khung, nút kém nút tốt nhất quá `rnnt.beam_nats` nat bị bỏ trước (xác suất về 0, `AI_ENGINE_COMMAND_RNNT_BEAM_NATS` ở C), rồi vòng tìm hỏi một lượt log-xác suất cho mọi ngữ cảnh khác nhau (2 lớp cuối của tiền tố) của các nút còn lại và của con chúng: bộ nối chạy cho các ngữ cảnh ấy, rồi log-softmax 45 lớp bằng đúng hàm của `ctc`; trong khung, xác suất của mỗi nút đi xuống các nút con bằng đơn vị của cạnh, nút cha trước nút con, nên một khung phát được nhiều đơn vị như lưới học; ngữ cảnh của nút mới có xác suất giữa khung được hỏi thêm một lượt; hết khung, mọi nút còn xác suất cộng blank sang khung sau, kể cả khung cuối. Điểm của một chuỗi là xác suất ở nút cuối của nó chia `T_W`, như `ctc`. Ngưỡng bỏ đặt đủ rộng để mọi quyết định (nhận lệnh nào, hay từ chối) của bản dò và của Cửa 3 sau int8 trùng chấm không bỏ; lệnh bị bỏ có điểm −∞, nên ở cửa sổ bị từ chối lệnh điểm cao nhất có thể khác, và trường lead đọc CAP khi lệnh nhì bị bỏ (`measurements/latency.md` §15). Tìm chùm 4 như MultiNet7 làm rơi lệnh đúng giữa chừng khi phần của nó tạm điểm cao hơn: Cửa 3 float của run E11-T20, 53/112 câu lệnh nhận đúng ở chùm 4 và 66/112 ở chùm 16, chấm chính xác 81/112 lệnh đúng đứng đầu, `ctc` 84/112 (`measurements/command.md` §4) |
| Cây lệnh | dựng lúc nạp bộ lệnh: mọi biến thể `lang_vi` của mọi lệnh, cộng mọi **phần** của chúng như `ctc` (đoạn âm tiết liền nhau thiếu ít nhất một âm tiết); một cây tiền tố không tối giản, vì mạng dự đoán đọc 2 lớp cuối của chính tiền tố nên hai tiền tố khác nhau không gộp được. Nút đánh số theo chiều rộng từ gốc, con theo thứ tự đơn vị; mỗi nút giữ số của ngữ cảnh, ngữ cảnh đánh số theo lần đầu gặp; mỗi biến thể và mỗi phần biết nút cuối của nó |
| Quyết | hết cửa sổ, `c*` là lệnh điểm cao nhất, lệnh đầu trong các lệnh bằng điểm. Từ chối khi đường tham lam không ràng buộc hơn `c*` quá `δ₁`; khi lệnh nhì sát `c*` dưới `δ₂`; hay khi một phần của `c*` không kém `c*`. Đường tham lam đi trên chính lưới ấy: mỗi khung lấy lớp xác suất cao nhất, đơn vị thì nối vào và ở lại khung, tối đa 4 đơn vị rồi buộc blank, blank thì sang khung sau. Cùng các trường kết quả, `syllable_gap_permille` là 0 vì đường này chưa căn âm tiết; cùng `δ₁` `δ₂` ở NVS, `δ₃` không dùng, giá trị riêng của đường `rnnt` chọn trên `val` |
| Chạy | `_step` như `ctc`, nhưng chạy đồ thị `command_rnnt` và giữ các khung đã chiếu, đưa luôn về lưới đầu vào của bộ nối (cửa sổ 3 s: 96 × 384 byte int8 ở PSRAM). `_prepare` dựng cây của bộ lệnh và chạy mạng dự đoán cho mọi ngữ cảnh của cây, nên **vòng tìm chạy dần** từ khung đầu của mọi cửa sổ: mỗi khối 16 hop của `_step`, nó đi qua 8 khung mới; `_score` chạy nốt các khung còn lại rồi quyết định. Bộ lệnh đưa vào `_score` khác bộ `_prepare` đã nhận thì `_score` dựng lại cây và chấm lại từ khung đầu, nên quyết định không phụ thuộc việc đã chấm dần hay chưa; cây và trạng thái vòng tìm nằm trong vùng làm việc cấp lúc nạp, bảng tiền tố đã chiếu (mọi cặp ngữ cảnh × 384 byte) cũng vậy, mỗi ngữ cảnh chạy mạng dự đoán một lần trong đời model. Ba đồ thị int8 qua esp-dl, mục của ảnh ở §6.3: `command_rnnt` là encoder kèm phép chiếu khung 128 → 384 của bộ nối, một lần mỗi khung; `rnnt_predictor` đọc 2 lớp ngữ cảnh dạng one-hot, phép nhúng thành tích chập 1 × 1 ngay trong đồ thị để `model->test()` kiểm cả nó, ra phép chiếu ngữ cảnh 384 chiều; `rnnt_joiner` nhận hai khối `rnnt.joiner_columns` cột (khung lặp lại, tiền tố của từng ngữ cảnh), cộng, tanh, ra 45 logit int8 mỗi cột, một lần cho mỗi lượt hỏi của vòng tìm, nhiều lượt khi số ngữ cảnh vượt số cột; các cột tính độc lập nên khớp từng bit với chạy từng cặp. Chấm cả câu chỉ còn phần chưa chấm dần, trong ngân sách ≤ 100 ms như `ctc` 🔬 |
| Khớp | hai mạng nhỏ khớp mô phỏng ESP-PPQ bằng `model->test()`; cây lệnh và phép chấm là C thuần, bản soi gương `rnnt/postproc/rnnt_search.py` float32 cùng thứ tự phép, đọc đầu ra int8 của bộ nối như C đọc; bộ vàng `contracts/golden/command_rnnt/` có đối chứng âm (bỏ phần của lệnh thắng, gộp bằng max thay vì cộng xác suất, một đơn vị mỗi khung, ngưỡng bỏ nút bằng 0), sai số 0; chấm dần theo khối cho đúng quyết định của chấm một lần cả cửa sổ |
| Chọn | giữa `ctc` và `rnnt` bằng Cửa 3 sau int8 trên tập thu qua board, cùng encoder, trong ngân sách µs của §3.3 |

**`kws`** — DS-CNN (Zhang và cộng sự, 2017, "Hello Edge"): một tích chập thường, rồi các tầng tách chiều sâu (tích chập
từng kênh 3 × 3 rồi tích chập 1 × 1), trung bình gộp và một lớp ra, ở ba cỡ của bài: S (64 kênh, bốn tầng), M (172
kênh, bốn tầng), L (276 kênh, năm tầng); tích chập đầu nhân 10 × 4, bước 2 × 2 ở S, còn ở M và L bước 2 × 1 rồi tầng
tách chiều sâu đầu bước 2 × 2, theo `model_size_info` trong mã của bài. Bài đo 94,4 / 94,9 / 95,4% trên Google
Speech Commands 12 lớp, với cửa sổ 1 s và 10 MFCC tức 49 × 10 đầu vào; cửa sổ 94 bước × 83 chiều ở đây cho khoảng 16
lần số vị trí, nên S cỡ 40, M cỡ 150, L cỡ 430 triệu MAC mỗi câu 🔬. **Cỡ là lựa chọn cấu hình**: học các cỡ trên cùng
split, seed và số epoch, chọn bằng Cửa 3 sau int8 trên tập thu qua board, trong ngân sách một lần chạy **≤ 100 ms trên nhân
0** sau khi `vad` tắt. Đo trên board B ngày 30/09 với trọng số ngẫu nhiên, mỗi cỡ khớp mô phỏng ESP-PPQ tuyệt đối: S
41,9 ms, M 277 ms, L 2,03 s mỗi cửa sổ (`measurements/latency.md` §10), nên **bản đầu học S**. M và L giữ nguyên trong
cấu hình, mã mạng và probe (chủ repo, 30/09), để nâng cỡ khi cần, như khi S không đạt Cửa 3; nâng thì xét lại ngân
sách. Cỡ, cửa sổ và lịch học ở `configs/models/command_kws.yaml`.

| Phần | Chốt |
|---|---|
| Vào | log-mel 80 của `dsp_spec/mel` (§3.11) trên **cửa sổ 94 bước ≈ 1,5 s**, kết thúc ở bước `vad` tắt sau câu, tức gồm cả 240 ms kéo dài của `vad` (§3.10). Chuẩn hoá bằng trung bình và độ lệch từng dải của `train`, nằm trong ảnh model như `wake` |
| Lớp | các lệnh có dữ liệu của `contracts/commands/default_vi.json`, theo đúng thứ tự file: mọi lệnh trừ lệnh chưa học "chụp ảnh", đứng cuối file (§1.3); cộng `other` và `silence`, 11 lớp. Các lớp lệnh là phần đầu của bộ lệnh, nên chỉ số lớp trùng chỉ số trong bảng lệnh |
| `other` | lời nói thường của kho; cụm gần âm của từng lệnh — cụm của kho cách lệnh một thành phần âm tiết, như âm bản của `wake` (§3.11), cộng **mọi cách đổi thanh một âm tiết của lệnh** ("bất đèn", "tắt quát", "dứng lại", "tăng âm lương"…), vì cụm chỉ khác thanh là ca khó nhất mà kho hiếm khi có, cộng danh sách tay ở cấu hình ("bật điện", "tắt điện", "bật quạt trần", "mở cửa sổ", "đóng góp"…, gồm các cụm của phiên gần âm thu qua board); và **mọi cụm từ liền nhau ngắn hơn một lệnh** nói riêng ("bật", "đèn", "tăng âm", "âm lượng", "dừng", "lại"…), để nửa lệnh không thành lệnh |
| `silence` | nền phòng và nhiễu không người nói, qua cùng đường mô phỏng board |
| Dữ liệu | dương từ mẩu người thật của kho trích `hf_extract`, trích lại theo luật ngắt hơi của §3.11; từ `kws_vi_command`; và từ TTS của E11-T7 (§4.4). Mọi thứ qua đường mô phỏng board (§1.2) vào split `command_kws/v<n>` (§4.4.1). Mẩu không có mã người nói chỉ vào `train`; `val` gồm giọng TTS giữ riêng cả người lẫn mẩu nhân bản, cộng lời nói `val` của split `command`; tập thử là phiên thu qua board |
| Học | entropy chéo trên cửa sổ đặt như trên máy, vì đường mô phỏng ghi `vad` từng bước: mẩu lệnh, cụm TTS và mẩu người thật có cuối cửa sổ ở bước `vad` tắt sau mẩu hoặc muộn hơn tới 300 ms, quãng `LENH` chờ để chốt hết câu (§5.4); lời nói thường và nhiễu có cuối cửa sổ ở bước bất kỳ, vì `LENH` còn chấm khi `vad` tắt giữa câu hay hết 3 s. Mỗi phiên mô phỏng một mẩu, để cửa sổ không với tới lời của mẩu trước. Lô chia lớp và nguồn theo tỉ lệ ở cấu hình; SpecAugment che vài dải mel và vài bước; giữ trọng số bước cuối; int8 bằng ESP-PPQ theo thang §3.14 |
| Từ chối | lớp thắng là `other` hay `silence`; hoặc xác suất lớp thắng dưới ngưỡng; hoặc hơn lớp nhì quá ít. Hai ngưỡng ở NVS `kws/cmd_reject` và `kws/cmd_margin` (‰, §6.2), gieo từ Kconfig của `svc_listen`, chọn trên `val` |
| Chạy | `_step` chỉ chép khung vào vòng đệm 94 bước; `_score` chạy mạng một lần rồi hậu xử lý thuần (softmax, luật từ chối), có bộ vàng ở `contracts/golden/command_kws/`. Ở `LENH` nhân 0 gần như rảnh, trừ một lần chạy mạng lúc hết câu |
| Đổi lệnh | bộ lệnh cố định lúc học: khi chạy `kws`, `down/commands` bị từ chối bằng một mã lỗi mà `host` đổi thành câu (CLAUDE.md §3.1); lệnh chưa học không bao giờ được nhận |
| Cao độ | **học luôn log-mel 80 cộng ba chiều cao độ** của `dsp_spec/pitch` theo thứ tự POV, log F0 chuẩn hoá, delta: 83 chiều mỗi bước (chủ repo, 30/09: không học hai lượt), vì từ chối cụm gần âm chỉ khác thanh là việc khó nhất. Bộ dò chạy liền trên board (§3.11), và lúc học mô phỏng cũng tính cao độ liền cả phiên (§1.2) |

**Tiếng tổng hợp của lệnh** (E11-T7, `tasks/command/synth.py`, mục `synth` của `configs/models/command.yaml`) đi đúng
đường của `wake` (§3.11): cùng hai bộ TTS, cùng bộ nghe kiểm PhoWhisper, bốn bước `pilot`, `positives`, `negatives`,
`select` vào `interim/command/synth_{pilot,pos,neg}/manifest.yaml`. Dương là mọi lệnh của `default_vi.json` trừ lệnh của
`unseen` (§1.3). Âm bản gồm cụm của kho cách một
lệnh một thành phần âm tiết, mọi cách đổi thanh một âm tiết của lệnh, danh sách tay ở cấu hình, và mọi cụm từ liền nhau
ngắn hơn một lệnh nói riêng; không cụm nào đọc trùng một lệnh ở bất kỳ vùng nào của `lang_vi`: hỏi với ngã, "-n" với
"-ng", "-t" với "-c" nhập ở Trung và Nam, nên "mỡ cửa" không là âm bản, kẻo mạng học từ chối người
Nam nói "mở cửa". Mọi lệnh là đối thủ của từng âm bản. Ngưỡng độ chênh đặt trên âm bản như `wake`, để chỉ một tỉ lệ
cấu hình lọt thành dương. Giọng nhân bản chỉ lấy từ người nói mà split `command` giao cho `train`, nên giọng của một người
`val` hay `test` không tới được tập học qua TTS (§1.3). Các bộ ấy là dữ liệu của đường `kws`.

**Tiếng tổng hợp của các câu cốt lõi cho mạng `ctc`** (chủ repo 19/12, E16-T83): bước `core` của `tasks/command/synth.py`
đọc mọi lệnh đã học của `default_vi.json`, mọi câu `words` của `contracts/journal.yaml` và các câu gọi việc ở `synth.core.works`
(tên việc của trang Việc, hai âm tiết trở lên như câu chụp), bằng OmniVoice, bộ chủ repo nghe đạt ở `wake` (31/10) và ở bản thử
19/12. VieNeu và F5 không dùng: tiếng của chúng hỏng `wake` trên board (03/10). Bước `voices` cho từng giọng có sẵn của
OmniVoice đọc vài câu ở `synth.core.voices`; giọng nào ASR nghe đúng nguyên câu dưới `keep_share` thì bỏ: ở bản thử, một giọng
đoạn nào cũng có tiếng lạ ở đầu, giọng khác đọc lặp câu khi chậm. Mỗi câu được đọc bằng các giọng có sẵn còn lại và các giọng
nhân bản từ người nói `train` như trên, ở các tốc độ của cấu hình, không chậm hơn 1,0. Bộ nghe kiểm là Zipformer 30M của dịch vụ
`asr` (§10.8, chủ repo 19/12), chạy ngay trong môi trường `ml` như `punct-heard`; mẩu giữ khi ASR nghe đúng nguyên câu, cách viết
của `lang_vi`, không thêm không bớt tiếng nào. Mỗi ô (câu, giọng, cách viết, tốc độ) cần một mẩu đạt (chủ repo 19/12: đủ số
lượng ASR cho qua): ô trượt được đọc lại bằng seed kế tiếp, tới `synth.core.retries` lần, và ô vẫn trượt được kể tên khi xong.
Mẩu giữ vào `interim/command/synth_core/manifest.yaml`.

**Split cộng thêm các câu cốt lõi** (`command/v10`, chủ repo 19/12, E16-T83): `make ctc-core-split` dựng bản
`split.version` từ bản gốc `split.core.base`. Mọi file của bản gốc giữ nguyên từng byte, nên `ctc-features` nối lại bản dựng
đã có và chỉ mô phỏng phần mới. Phần mới là ba file, đều chỉ vào `train`, không bao giờ vào `val`, `test`, `calib` (§1.3):

| File | Mẩu |
|---|---|
| `train_synth.txt` | mẩu TTS giữ lại của bước `core` |
| `train_owner.txt` | bản thu không qua board của người dùng thật, kho `raw/import/<split.core.owner>` đã sàng, trừ các bản ở `split.core.held_out` |
| `train_freed.txt` | mẩu kho công khai mà bản gốc loại vì nói một lệnh lúc ấy chưa học (`split.core.freed`), chỉ của người nói bản gốc giao cho `train` |

Mỗi mẩu của ba file được mô phỏng `split.core.rooms` lần, mỗi lần một phòng, một mức và một nền nhiễu rút riêng. Các shard ấy có
mặt `split.core.repeat` lần trong thứ tự shard, như shard của phiên thu qua board: câu cốt lõi phải đủ dày trong lô giữa hơn hai
trăm nghìn câu, vì lệnh hụt ở Cửa 3 là lệnh thiếu dữ liệu chứ không phải lệnh khó phân biệt (`measurements/command.md` §24).

**Học tiếp từ một run** (`train.init`): run mới khởi từ trọng số và thống kê đặc trưng của run ấy. `train.init_steps` là số bước
run ấy đã học: mọi lịch theo bước của phần khởi đầu (phần bỏ ngẫu nhiên, phanh điểm chú ý, ràng buộc, sàn của `blend`) đi tiếp từ
bước ấy thay vì làm lại từ đầu, kẻo mạng đã học bị bỏ bớt như mạng mới. Thêm câu cốt lõi thì học tiếp từ run trong khoá của chip:
mạng ấy đã nghe tốt lời nói thường, chỉ thiếu vài câu. Cách học tiếp nằm ở `configs/models/command_ctc_core.yaml`, chồng lên công
thức của chip: `recipe=zipformer+core` cho S31, `recipe=core` cho S3.

**Thước** (Cửa 3), chung cho hai đường, ở `srpipe/tasks/command/eval.py`: mỗi lệnh **≥ 90%**, từ chối đúng **≥ 95%**,
trên các phiên thu qua board mà split giao cho `test`, tách theo người nói và phòng; phiên `train` của người dùng thật
không bao giờ được đếm (§1.3). Mỗi câu `vad` tìm ra chấm một lần, trên cửa sổ lệnh của §5.4:
`kws` trên cửa sổ 94 bước của nó, kết ở bước `vad` tắt sau câu, ngưỡng lấy từ `val` của run; `ctc` và `rnnt` từ
`utterance.lead_s` trước bước `vad` đầu của câu tới bước `vad` tắt sau nó, tối đa `window_s`, mạng chạy từ đầu cửa sổ
với bộ đệm rỗng như lúc học, bộ lệnh là mọi dòng của `default_vi.json` qua `lang_vi`, cả lệnh chưa học; board chạy bộ host
đẩy xuống (`/lfs/cmd/set.json`) thì chấm thêm trên chính bộ ấy (`make command-eval SET=`) để so với board, còn số chọn
model là số của bộ mặc định. Câu là các đoạn
`vad` cách nhau không quá `utterance.gap_s`, bỏ câu ngắn hơn `utterance.min_s`; mọi số của luật cắt nằm ở
`contracts/listen.yaml`. Chuỗi của sản phẩm và bộ dò cao độ chạy liền, không đặt lại, qua mọi phiên của một buổi thu
(các dòng liền nhau của manifest cùng board, firmware và `pcm_shift`), như board chạy liền giữa các câu: `agc` vào phiên
sau với độ lợi phiên trước để lại. Phiên ghi xong được nối thêm lặng như board nghe tiếp sau phiên, để câu cuối cũng
chốt. `vad` đã quen người nói bắt cả hơi thở và tiếng động giữa hai câu (`measurements/command.md` §12.9): trong phiên lệnh,
cửa sổ không chồng câu nào chuỗi tìm thấy khi chạy riêng phiên ấy từ đầu là cửa sổ thừa, đếm riêng như phần phải từ chối.
Board chưa có `wake` cắt đúng như vậy, nên quyết định của board trên tiếng nói trực tiếp là quyết định Cửa 3 đếm.

`δ₁`, `δ₂`, `δ₃` chọn riêng cho dòng int8 sẽ deploy (`make ctc-thresholds`, E11-T13): mọi cửa sổ của `val_commands`
(người thật nói đúng một lệnh đã học, §1.3) và của `val` (lời nói thường) quyết như chip quyết trên đồ thị int8 của dòng
ấy, cắt lùi về `window_s` như `svc_listen`; mỗi cửa sổ của `val_commands` còn quyết một lần trên các lệnh đã học trừ
chính lệnh nó nói, thành một câu bộ lệnh không có mà gần bộ ấy, như "bật đèn" của `measurements/command.md` §12.27.
Quét `δ₁` của `eval.reject_sweep`, `δ₂` của `quant.thresholds.margin_sweep` và `δ₃` của
`quant.thresholds.syllable_sweep` (65 535 là không trần). Nhận nhầm có hai nguồn, mỗi nguồn một trần riêng: cửa sổ `val`
bị nhận thành một lệnh mà lời nó không nói đúng lệnh ấy, dưới `quant.thresholds.false_accept` của số cửa sổ `val`; và
cửa sổ `val_commands` bị nhận thành một lệnh đã học khác, như "tắt quạt" thành "bật quạt", dưới
`quant.thresholds.swap_accept` của số cửa sổ `val_commands` (chủ repo 19/12: bật thay vì tắt tệ hơn không nhận,
`measurements/command.md` §27). Trong các bộ ba giữ cả hai trần ấy, và cửa sổ `val_commands` bị nhận khi bộ thiếu lệnh
của nó dưới `quant.thresholds.out_of_set_accept`, lấy bộ nhận đúng nhiều nhất ở lệnh kém nhất trong các lệnh có từ
`quant.thresholds.min_windows` cửa sổ (kho trích chỉ có vài mẩu của vài lệnh), rồi nhiều nhất trên mọi cửa sổ, rồi ít
lệnh thành lệnh khác nhất, rồi ít báo nhầm nhất. Không bộ nào giữ được cả ba thì lấy bộ ít câu ngoài bộ bị nhận nhất
trong các bộ giữ được hai trần nhận nhầm, không có thì bộ ít nhận nhầm nhất cộng cả hai nguồn, và ghi là trượt. Bộ ba ấy đi theo model tới board (§6.3); Cửa 3
sau int8 ở chính bộ ấy ghi cùng file, là số kết luận đạt hay trượt. Bảng của `ctc` ghi thêm lệnh điểm cao nhất của từng câu và quét `δ₁` để thấy đánh đổi; chấm
float để đọc nhanh, số chọn model là số sau int8 (§1.3).

### 3.13 `synth`

Chốt ở E12-T1 bằng bảng so bộ nhớ, flash, phép tính, chất lượng. Ba phương án, xếp từ chắc tới rủi ro:

| Phương án | Loại | Chỗ nằm | Giá |
|---|---|---|---|
| **Ghép mẩu cả câu và số** | thuần | `svc_speak` + mẩu tiếng trong phần dư của `models_0` hay `storage` (§6.1) | sinh sẵn câu trả lời và các từ số; 100 câu × 1,5 s × 16 kHz × 2 B = 4,8 MB PCM, ~1,2 MB với IMA-ADPCM. Chất lượng tốt nhất, chỉ nói được câu có sẵn |
| Ghép âm tiết hoặc âm đôi | thuần | `svc_speak` | kho âm tiết đóng làm việc này khả thi hơn ngôn ngữ đa âm tiết; ngôn điệu khô |
| Mạng chưng cất kiểu sanoTTS | mô hình | `ai_engine/src/synth/` | mốc ngoài: 567 008 tham số, 0,22× thời gian thực trên ESP32-S3, đường trường độ → âm học → iSTFT, **22,05 kHz**, tiếng Anh |

**Phương án ghép mẩu luôn được dựng**, vì nó là lối lui của Cửa 4 và là cách duy nhất có tiếng nói
trước khi mạng xong.

**Tiếng nguồn của cả ba phương án là một giọng của bộ TTS trên máy tính**, qua `srpipe/tts/` (§4.4). Đó
cũng là bộ sinh dương `wake` (E11-T7). Ghép mẩu và ghép âm tiết lấy mẩu từ giọng đó. Mạng chưng cất học
vài chục giờ tiếng của đúng giọng đó, bộ TTS máy tính làm thầy. Mẩu nào PhoWhisper nghe không ra đúng
chữ, kể cả dấu, thì sinh lại. Một giọng cho cả máy nên đổi câu trả lời chỉ cần sinh lại, không cần người
đọc hay phiếu đồng ý. E12-T1 chọn bộ và giọng bằng nghe thật, và ghi giấy phép của bộ đã chọn ở `DU_LIEU.md`.

**Tiếng ra 16 kHz** (§2.4): mạng phải huấn luyện ở 16 kHz; lấy mẫu lại 22,05 → 16 kHz trên máy tỉ lệ
320/441, đắt và thừa. Đường iSTFT của sanoTTS đi qua `dsp_spec`, nên `ai_engine` phụ thuộc `dsp_spec`.

**Dựng trước rồi phát.** `noi_task` dựng trọn câu vào PSRAM (5 s = 160 KB) rồi mới đẩy xuống TX. Phát
qua DMA gần như không tốn CPU; dựng thì không có hạn cứng. Nên `synth` chỉ cần **dưới 1× thời gian
thực** như TỔNG QUAN đòi, và độ trễ nghe thấy là thời gian dựng một câu.

### 3.14 Số học và sai số cho phép

| Loại khối | Số học | Kiểm khớp Python ↔ C bằng |
|---|---|---|
| Thuần, liên tục, cấp đặc trưng cho mạng (`dsp_spec`) | float32 cả hai bên, từng phép theo thứ tự của bản C | golden **khớp tuyệt đối** với FFT mặc định; riêng `pitch` giữ ngưỡng nới cho bảng `sin`, `cos` lấy từ libm, dù đo trùng từng bit trên máy tính và board B |
| Thuần, liên tục (`dsp_afe`) | float32 cả hai bên | golden, sai số tuyệt đối và SNR tối thiểu khai trong `contracts/golden/<module>/tolerance.yaml` |
| Thuần, rời rạc (`lang_vi`, chọn lệnh trong `command`) | số nguyên và chuỗi | golden, **khớp tuyệt đối** |
| Mô hình (`ai_engine`) | int8 qua esp-dl | `model->test()` và bản dò của nhánh so với mô phỏng ESP-PPQ, **khớp từng bit** ở int8; op int16 lệch tới một bước, như `model->test()` của esp-dl cho phép |

Python viết bằng **float32**, không float64: so float64 với float32 thì sai số của phép so che mất sai
số của thuật toán. Ngưỡng khớp là dữ liệu của golden, không phải hằng số trong code kiểm (§4.9).

**Vì sao `dsp_spec` phải khớp từng bit.** Đặc trưng của nó đi thẳng vào lưới int8 của mạng. Một phần tử lệch ở bit cuối
mà nằm sát ranh làm tròn thì sang ô bên cạnh, và quyết định của chip thôi bằng quyết định Python từng trường (§3.12).
`command/v8` đọc 80 dải log-mel trên bước 1/16 độ lệch chuẩn và lệch điểm ở 14/319 cửa sổ của `make listen-unit`, mỗi
cửa sổ vì đúng một phần tử log-mel như thế (`measurements/latency.md` §22). Nên mọi phép trên đường mỗi bước của
`dsp_spec` là mã của repo, hai bên viết theo cùng thứ tự. FFT thực mặc định là bản cơ số 4 viết tay, nhanh ngang
`dl_fft` (ADR-0020). Kconfig `DSP_SPEC_FFT_BACKEND` đổi sang `dl_fft` được, để so; khi ấy bộ vàng `stft`, `mel` và Cửa 3
trên chip thôi khớp từng bit, vì hợp ngữ S3 của nó gộp nhân-cộng và bảng của nó lấy `cosf`, `sinf` của newlib. Log của
mel là hàm float32 của module: số mũ đọc từ bit, phần định trị qua chuỗi atanh, như `ns_omlsa`.

Bộ vàng sinh ra phải **giống nhau từng byte trên mọi máy**: CI sinh lại và so với bản đã commit. Hai thứ của numpy đổi
theo CPU nên bản soi gương không dùng: hàm siêu việt float32 (`log10`, `log`, `sin`, …, đi đường SIMD khác trên máy
AVX-512) và tổng qua BLAS (`@`, `dot`, tự chia tổng). Hàm siêu việt tính ở double rồi làm tròn một lần sang float32, tức
bản float làm tròn đúng, ở cả hai bên; vậy là đủ cho các bảng dựng một lần lúc khởi tạo (xoay pha của FFT, cửa sổ căn
Hann, trọng số mel). Tổng float32 cộng lần lượt theo đúng thứ tự bản C (`np.cumsum` hay vòng lặp).

`dsp_afe` và `dsp_spec` dựng với **`-ffp-contract=off`** (ADR-0006, ADR-0020): trình biên dịch không gộp `a · b + c`
thành một lệnh làm tròn một lần, nên mỗi phép float32 làm tròn như numpy và bản C khớp bản soi gương từng bit ở mọi
profile, trên mọi máy. Parity trên board dựng bằng cờ trình biên dịch của `bench`, cũng là của `prod` (§4.5.8), để kiểm
đúng mã chạy thật.

**Mỗi bộ vàng có đối chứng âm** (TỔNG QUAN §5.3 bước 2): một ca cố ý sai một chỗ — đảo dấu một hệ số,
lệch một mẫu — và phép kiểm phải đỏ ở ca đó. Bộ vàng không bắt được lỗi cố ý là bộ vàng không kiểm gì.

**Lượng tử hoá mô hình.** esp-dl trên S3 nhận **một số mũ luỹ thừa 2 cho cả tensor**, đối xứng, zero point 0, ở cả
trọng số lẫn activation; không có hệ số riêng từng kênh như TFLite. Mạng có dải kênh lệch nhau mất độ chính xác đúng ở
luật ấy, nên mỗi nhánh đi một thang và dừng ở bậc đầu tiên đạt cửa của nó. Nhánh mà mạng float chưa đạt cửa thì không bậc
nào đạt được, nên đo đủ bốn bậc và chọn bậc mất ít nhất so với float trong ngân sách µs của §3.3.

| Bậc | Làm gì | Code | Khi nào |
|---|---|---|---|
| 1 | PTQ ESP-PPQ w8a8, gộp BatchNorm, **layerwise equalization** (4 vòng, ngưỡng 0,4, `opt_level` 2: bộ số repo face attendance đo ra, mỗi nhánh đo lại), bias correction | `ptq_espdl.py` | luôn |
| 2 | Thuật toán hiệu chuẩn: min-max, percentile, MSE, KL, cùng tập hiệu chuẩn (§1.3) | `ptq_espdl.py` | luôn, bảng bốn cột |
| 3 | int16 cho các tích chập nhạy nhất, xếp theo sai số từng lớp của ESP-PPQ trên đồ thị của bậc 2 đã chọn; mỗi dòng int16 cho k lớp đứng đầu. ESP-PPQ cho S3 giữ cả trọng số lẫn activation của lớp ấy ở 16 bit | `mixed_espdl.py` | khi bậc 2 còn trượt cửa và µs còn trong ngân sách §3.3 |
| 4 | QAT: học tiếp chính đồ thị int8 của bậc 2 đã chọn qua lượng tử giả của ESP-PPQ, gradient đi thẳng qua phép làm tròn; số mũ giữ như lúc hiệu chuẩn, chỉ tham số float học, nên đồ thị học xong là đồ thị xuất ra chip | `qat_espdl.py` | khi bậc 3 vẫn trượt |

Một mạng đi từ torch tới chip qua các file của `srpipe/compress/quant/`, mỗi file một bước:

1. `onnx_export.py`: torch thành ONNX opset 18 trên hình đầu vào cố định, hằng số gộp sẵn, như ESP-PPQ tự xuất;
   onnxruntime phải khớp torch trên mẩu hiệu chuẩn đầu, trong sai số `onnx_rtol` của `quant.yaml`;
2. `ptq_espdl.py`: ESP-PPQ lượng tử ONNX theo bậc 1–2, kèm lớp int16 khi bậc 3 khai, và mô phỏng int8 cả chuỗi trên
   máy tính (`Simulator`), đúng số chip tính;
3. `mixed_espdl.py`, `qat_espdl.py`: bậc 3 và bậc 4. ONNX của ESP-PPQ ghim lô 1 vào các phép `Reshape`, nên QAT học trên
   đồ thị dựng với lô lớn hơn rồi chép tham số và số mũ sang đồ thị lô 1 cùng các phép; hai đồ thị phải cho cùng đầu ra;
4. `export_espdl.py`: ghi `.espdl`, chạy dòng thì đặt `StreamingCache` trước từng tích chập nhân quả, kèm mẫu thử cho
   `model->test()`; ghi cả đồ thị native để bước sau đọc lại mà không lượng tử lại. Phép thụ động của ESP-PPQ (`Slice`,
   `Transpose`, `Reshape`, `Pad`, `MaxPool`…) phải ra cùng số mũ với đầu vào, vì module esp-dl của chúng chỉ chép số
   nguyên; đồ thị trái điều này bị từ chối ngay lúc xuất, mọi nhánh. `espdl_shapes.py` phát lại `get_output_shape`
   của từng module esp-dl trên `.info` vừa xuất. Chiều không dương, phép phát sóng mà ONNX từ chối (esp-dl lấy cỡ lớn
   hơn của từng trục mà không kiểm) hay `Reshape` lệch kích thước thì bị từ chối ngay trên máy tính, trước khi ghi
   flash; op nó chưa biết thì để hình dạng là chưa biết, không chặn. `espdl_replay.py` chạy chính file `.espdl` vừa xuất
   trên máy tính bằng số nguyên, từng bước như chip: bố cục và phép làm tròn của chip ấy, bộ đệm khung giữ từ bước này
   sang bước sau, rồi so từng giá trị với mô phỏng cả chuỗi. Mô phỏng của ESP-PPQ chạy trước khi bước xuất chèn bộ đệm,
   xoay bố cục và thêm phép lượng tử lại, nên lỗi của các việc ấy chỉ lộ ở đây hoặc trên board; với S31, chưa có board,
   đây là phép kiểm duy nhất. Bản dò và deploy của `ctc` gọi nó trước khi nạp; gặp op nó không biết thì từ chối.

`esp_ppq_patches/` sửa lỗi của ESP-PPQ 1.3.11, chỉ cho nhánh khai nó trong config, ở mọi chỗ nhánh ấy dùng ESP-PPQ:
lượng tử, QAT, mô phỏng và xuất; mỗi lỗi ghi triệu chứng trên board và test ghim nó. Package chia theo bước:
`quantise.py` vá lúc lượng tử và viết lại trước lượng tử, `simulate.py` tính như từng nhân S3, `layout.py` gồm các bản
vá xuất vẫn giữ op của esp-dl, `ops/<op>.py` mỗi op riêng của `ai_engine` một module cùng tên với `espdl_<op>.cpp`;
`base.py` giữ hằng số chip và hàm đồ thị dùng chung, `__init__.py` bảng tên → bản vá và `applied()`. Mỗi module một
file test `tests/test_esp_ppq_patches_<module>.py`. Bản vá ở bước xuất còn bỏ việc
thừa ESP-PPQ để lại cho chip mà không đổi một số nguyên nào của đồ thị: Transpose và QuantizeLinear trùng nhau, tích
chập có số kênh không chia hết cho 16 chạy lại trên đường vector của esp-dl bằng cách gộp các cột kề nhau vào kênh, tích
chập có trọng số lớn hơn cache dữ liệu tách theo kênh ra; test so số nguyên của bản xuất có và không có bản vá. Viết lại
mạng trước khi lượng tử để chip chạy nhanh hơn thì phải ra cùng số nguyên với bản chưa viết lại khi lượng tử bằng chính
các bậc của thang: bias correction của ESP-PPQ hiệu chỉnh theo khối op, nên thêm hay bớt op có thể đổi số nguyên dù phép
tính không đổi. Viết lại nào không qua được phép so ấy thì làm ở bước xuất. Viết lại để int8 làm tròn ít lần hơn thì
cố ý đổi số nguyên, nên phép so ấy không áp: nó vào khi thang của nhánh trên run sản phẩm không kém bản chưa viết lại.
`ctc` có một phép như vậy: trộn `x + (y − x)·b` của bypass mỗi lớp và của combine mỗi chồng chạy thành
`(1 − b)·x + b·y`, `b` gộp vào thang của RMSNorm cuối lớp (của combine thì vào lớp cuối của chồng), nên mỗi chỗ trộn
bỏ phép `Sub` và một lần làm tròn. Mô phỏng phải tính từng phép như
nhân esp-dl của S3, đến từng lần làm tròn float32, vì quyết định của chip phải bằng quyết định Python từng trường
(§3.12). `RMSNormalization` là một chỗ ESP-PPQ tính khác: nó chia cho căn rồi làm tròn ở lượng tử đầu ra, còn esp-dl
nhân số nguyên với `1/sqrtf` của bình phương trung bình đã nhân tỉ lệ hai lưới, nhân trọng số float rồi làm tròn nửa
lên; bản vá tính đúng chuỗi ấy, gradient của QAT đi qua bản float.


**Quy trình đưa một model lên chip**, nhánh nào cũng vậy. Mỗi bước là một lệnh make, có điều kiện qua; chưa qua thì
không sang bước sau. Mọi số đo ghi ngay vào `docs/measurements/` (`latency.md` cho giờ, `<nhánh>.md` cho chất lượng),
mỗi bước một commit.

1. **Đúng: chip tính như mô phỏng.**
   1. Viết lại mạng cho esp-dl trong `quant.py` của nhánh, không đổi phép tính float: lệch mạng gốc không quá
      `quant.rewrite_rtol`. Những gì esp-dl thiếu hay dựng khác ONNX thì viết thành phép nó có: pad `same` của tích chập
      1-D thành pad tường minh, tích chập nhóm nhân kênh thành tích chập thường khối chéo, LayerNorm kiểu channels-first
      thành `layer_norm` trên trục kênh đã dời ra cuối, `Expand` thành phép cộng theo kênh.
   2. `make <nhánh>-timing RUN=<run>`, rồi `make ai-unit-<nhánh> RUN=<run> ROW=timing`. Qua khi model nạp được và
      `model->test()` khớp mô phỏng từng bit ở cả đồ thị lẫn mọi bản cắt (`probe.cuts`). `espdl_shapes.py` đã chặn trên
      máy tính mọi đồ thị esp-dl dựng sai hình dạng. Lệch thì chia đôi bằng các bản cắt (`CUT_RANGE`) tới op đầu tiên
      lệch: op mà esp-dl tính khác ESP-PPQ thì sửa mô phỏng trong `esp_ppq_patches/simulate.py` (như `layernorm_as_espdl`,
      `softmax_as_espdl`), op esp-dl không có thì viết lại ở bước 1.1. Bản vá mô phỏng chép theo **mã máy** của nhân
      (`xtensa-esp32s3-elf-objdump` trên ELF của bản dò), không theo mã C. esp-dl dựng với `-ffast-math -O3`, nên
      trình biên dịch đổi thứ tự các phép float, gộp nhân-cộng thành `madd.s` và đổi phép chia thành nhân nghịch đảo.
2. **Nhanh: lặp `make speed BRANCH=<nhánh> RUN=<run>`.** Chuỗi ấy so số nguyên khi mã mạng đổi, lượng tử hàng `timing`,
   chạy bản dò trên board và in bảng xếp hạng, dừng ở bước đầu tiên không qua:
   1. Hàng `timing` (`quant.yaml` `timing`: minmax, không equalization, không bias correction) lượng tử nhanh. Giờ chạy
      trên chip chỉ phụ thuộc cấu trúc đồ thị, nên đo bằng nó là đủ. Bản dò đo thời gian từng module bằng
      `profile_module` của esp-dl. Hàng ấy hiệu chuẩn trên chính các cửa sổ thật của thang. Lưới hiệu chuẩn bằng nhiễu
      có thể không chạm giá trị nào sát nửa bước, nên che mất lỗi mô phỏng mà dữ liệu thật làm lộ ra.
   2. `espdl_profile.py` (`make ai-profile`) đọc bảng ấy cùng `.espdl` đã chạy: thời gian theo loại op, module chậm
      nhất, chu kỳ trên mỗi phép nhân-cộng của từng tích chập. Nó gắn nhãn các đường chậm của esp-dl trên S3, mỗi nhãn
      kèm bản vá xử lý nó: số kênh không chia hết cho 16 (nhân unaligned), trọng số tích chập lớn hơn cache dữ liệu
      64 KB, MatMul ra ít hơn 16 cột (vòng C), op chạy float, Transpose và QuantizeLinear do bước xuất chèn.
   3. Bật bản vá xuất của nhãn trong `esp_ppq_patches` của config nhánh, chạy lại chuỗi. Qua khi bản dò vẫn khớp từng
      bit; giữ bản vá khi giờ giảm.
   4. Nhãn không có bản vá thì viết lại mạng. Lệnh `<nhánh>-same-int8` lượng tử mạng đang sửa và mạng ở commit `AGAINST`
      (mặc định HEAD) bằng chính các bậc của thang, cùng dữ liệu hiệu chuẩn, rồi so mô phỏng trên vài cửa sổ. Qua khi
      không lệch số nào (`ptq_espdl.same_integers`), vì bias correction của ESP-PPQ hiệu chỉnh theo khối op nên thêm hay
      bớt op có thể đổi số nguyên dù phép tính không đổi. Viết lại không qua được thì làm ở bước xuất.
   5. **Op riêng của `ai_engine`.** Nhãn còn lại sau 3 và 4 thì bước xuất ghép op hay chuỗi op ấy thành một op riêng.
      Các nhãn ấy là nhân float của esp-dl, đường không căn, vòng gọi nhân một lần mỗi điểm ảnh, và chuỗi op mà op nào
      cũng đọc ghi cả tensor qua PSRAM. Bản vá trong `esp_ppq_patches` viết lại đồ thị sau `prepare_graph` của ESP-PPQ,
      khi bố cục, lưới và số mũ đã chốt, nên op riêng đọc đúng các tensor và lưới mà các op esp-dl kia đọc.
      `ai_engine/src/core/espdl/ops/espdl_<op>.cpp` cài module cùng tên với `esp_ppq_patches/ops/<op>.py`, đăng ký
      với `ModuleCreator` của esp-dl trước model đầu tiên. Module tính bằng nhân PIE viết tay
      (`kernels/<họ>_s8_esp32s3.S`, macro dùng chung ở `kernels/pie_s8_esp32s3.inc`) hay gọi đúng nhân esp-dl trên
      từng dải hàng nằm trong cache dữ liệu. Mỗi nhân PIE có bản C thuần `kernels/<họ>_s8.c` cùng chữ ký, hậu tố `_c`,
      ra đúng từng bit như nó; op gọi nhân bằng tên không hậu tố của `kernels/espdl_kernels.hpp`, và Kconfig
      `AI_ENGINE_KERNELS` chọn bản dựng: `pie` chỉ có trên S3 và mặc định ở đó, `c` có trên mọi chip (ADR-0045).
      Mỗi số nguyên ra phải đúng là số mà các op esp-dl kia tính, nên mô phỏng không đổi: qua khi bản dò khớp từng
      bit ở cả đồ thị lẫn mọi bản cắt; giữ khi giờ trên board giảm, khớp mà chậm hơn thì bỏ. Phần float của op riêng
      chép đúng chuỗi phép của bản vá mô phỏng (`layernorm_as_espdl`, `softmax_as_espdl`): dựng không `-ffast-math`,
      không gộp nhân-cộng ngầm, chỗ chip gộp thì gọi `fmaf` tường minh. Phép chia và mọi phép làm tròn về int8 của op
      riêng nằm ở `chip/<IDF_TARGET>/espdl_chip.hpp`: `divide`, `round_to_s8`, `round_probability_to_s8`,
      `shift_round_to_s8` (S3: chuỗi lệnh của `__divsf3` trong ROM, `floor.s`, nửa lên như `tool::round` của esp-dl trên
      S3), cùng cỡ và dòng dcache mà op chia việc theo; bản C của các nhân làm tròn qua `chip_to_s8`,
      `chip_probability_to_s8` của `espdl_chip_kernels.h`. Chip khác làm tròn như esp-dl của nó; chip không có lệnh chia
      riêng dùng bản C chuẩn `ops/espdl_float_ieee.hpp`. Phía
      `ml/`, chip chọn một lần cho tiến trình (`configs/common/chip.yaml`, `SRPIPE_CHIP`): đích ESP-PPQ, thư mục int8 của
      run, và phép làm tròn đầu ra của các bản vá mô phỏng theo nền, nửa lên trên S3, nửa về chẵn trên S31 như
      `tool::round` của esp-dl (ADR-0046); cả bảng phân vùng mà `pack_models` đọc cỡ `models_0`, `partitions.csv` của S3
      hay `partitions_esp32s31.csv` mà chỉ fork S31 có. Bản dựng ở `processed/` mà chiều cao độ lấy từ một hàng int8 ghi chip khác
      mặc định vào `build.yaml` và manifest, và chỉ được coi là đã dựng cho đúng chip ấy. Thư mục `pitch-rebuild` của
      hàng int8 mang tên chip; phiên bản split dựng cho chip khác cũng vậy, file split chép nguyên từ phiên bản gốc
      (`command/v9_esp32s31` của `command/v9`). Bản dựng của chip này không bao giờ chạy tiếp, ghi đè hay đứng thay bản
      của chip kia.
   6. Dừng khi mọi op còn lại chạy ở trần của chính nó: tích chập ở tốc độ nhân khi dữ liệu nằm trong cache, op chép và
      op từng phần tử ở băng thông PSRAM, và không còn chuỗi nào ghép lại mà bớt được lượt đọc ghi PSRAM.

**Op riêng của `ai_engine`** (bước 2.5), theo thứ tự làm cho b0 của `speaker` (§3.17), từ bảng xếp hạng ngày 11/10:
1193 ms cho 696 module (`measurements/latency.md` §25). Số giờ dưới đây là phần các op được thay đang tốn, chưa phải giờ
của op riêng.

| Op riêng | Nhận chỗ nào của đồ thị | Làm gì |
|---|---|---|
| `SoftmaxQuant` | `Softmax` int8 mà đầu đọc duy nhất là một `QuantizeLinear` theo tensor: ba attention ở 148 và 74 khung, softmax của pool; ~85 ms. Bản vá `softmax_scale` gộp thêm `Mul` nhân điểm attention với một hằng int8, khi hàng đủ 16 giá trị để esp-dl chạy nhân vector S3 | đọc vào int8, tra cùng bảng `exp` 256 giá trị esp-dl dựng, cộng tổng theo đúng thứ tự, nhân với nghịch đảo của tổng rồi lượng tử như `QuantizeLinear` của esp-dl, ra thẳng int8. Có `Mul` thì op đọc thẳng điểm chưa nhân, tra tích theo byte qua bảng 256 số int8 bản vá dựng đúng tích, làm tròn nửa lên và bão hoà của `Mul` int8 S3, rồi mới tra bảng `exp`. Các cột chạy theo nhóm 64 (một dòng cache): tổng của cả nhóm rồi chuẩn hoá nhóm ấy khi các hàng của nó còn trong cache; lượt tổng xen 8 cột từng bước (nạp byte, địa chỉ, tra bảng, cộng), lượt chuẩn hoá 4 cột xen nhau cho các phép float chồng lên nhau. Softmax theo trục liền (attention của YOLO, `measurements/detect.md` §8) cộng 4 hàng xen nhau, mỗi hàng theo đúng thứ tự của nó, rồi chuẩn hoá mỗi hàng bằng chính lượt 8 cột với tỉ lệ của hàng ở cả 8 làn; xác suất không âm nên `floor(v + 0,5)` là phép cắt của tổng float `v + 0,5`, đúng như `double` dưới 2^22. Tensor float32 và điểm đã nhân không ra PSRAM, mỗi head chạy trong cache |
| `LayerNormS8` | `LayerNormalization` int8 theo tensor trên trục cuối; ~81 ms, riêng stem 65 ms | đúng chuỗi float của `layernorm_as_espdl`. Khi số kênh n chia hết cho 4 và không quá 512 (ở b3 cả 18 LN 72 kênh của TCM và `red_dim`), `layernorm_s8_esp32s3.S` chạy từng khối 16 vị trí, hai vị trí một lượt. Tổng int8 lấy theo từ 32 bit, mỗi byte cộng 128 vào hai nửa 16 bit; trung bình bằng tích với `fl(1/n)` sửa một FMA, đúng thương float mà phép `double` cho mọi tổng int8: test duyệt mọi n ấy và mọi tổng, và không sửa thì 120 trong 128 giá trị n lệch; độ lệch và tổng bình phương của chúng bằng FMA theo đúng thứ tự kênh. Căn của phương sai x trong [2^-3, 2^12) không lặp: s0 = `sqrtf(x)` theo chuỗi `sqrt0.s`…`divn.s` của `__ieee754_sqrtf` trong libgcc, phần dư x − s0² đúng nhờ một FMA, so với h = s0·ulp(s0)/2 (đúng, vì nhân lũy thừa của 2) cho ra `fl(x/s0)` không cần chia, rồi một bước Newton `(q + s0)·0,5`. Bước cuối của Newton esp-dl chỉ phụ thuộc điểm trước nó qua phần dư, nên trùng bước này trừ khi x/s0 sát dưới một điểm giữa lưới: phần dư trong 2^-7·h dưới ±h, s0 là lũy thừa của 2, hay x ngoài khoảng thì vị trí ấy chạy Newton của esp-dl (~0,8% giá trị); test duyệt mọi float32 của khoảng so với `sqrt_newton` của mô phỏng. Hai vị trí xen nhau từng lệnh, mỗi vị trí 8 thanh ghi FPU; nghịch đảo của căn là chuỗi `div0.s`…`divn.s` của `__divsf3` trong ROM S3. Newton của esp-dl có bước đầu chia `x` cho chính nó, bằng 1 đúng. Gamma và beta nhân sẵn thang ra, lũy thừa của 2 nên không đổi phép làm tròn nào; mỗi giá trị ra là `floor.s` của tổng float `v + 0,5` rồi `clamps`, đúng như `double` dưới 2^22. Số kênh khác, vị trí lẻ cuối và phương sai bằng 0 chạy đường C cùng chuỗi phép |
| `GroupNormS8` | chuỗi GroupNorm của b3 như `Embed` viết nó: `Transpose`, `Reshape` về [1, G, n], `LayerNormalization` không affine, `Reshape`, `Mul` và `Add` theo kênh với hằng int8 cùng số mũ ra, `Transpose` về; trên map 1-D [T, C] mà mỗi nhóm là C/G kênh liền nhau ở mọi khung, hay map 2-D [T, F, C] mà `to1d` đọc thành [T, F·C] (`stem_gnorm`). 7 phép ở b3, ~3,3 s khi chạy bằng các op ấy, phần lớn là `Transpose`. Map nó đọc là đầu ra của một `Resize` nearest chỉ lặp mỗi khung k lần (`repeated_rows`) mà chỉ chuỗi ấy đọc thì op đọc thẳng map trước `Resize` và ghi một hàng ra cho mỗi hàng nguồn; `Resize` dời ra sau op, nơi `StageSum` gỡ nó như mọi `Resize` trước số hạng của nó: 4 phép ở b3, 25 ms cho các `Resize`, và map ra của op ngắn đi k lần | mỗi nhóm: tổng int8 chính xác, trung bình bằng phép `double` như esp-dl, bình phương độ lệch cộng dồn bằng FMA theo đúng thứ tự trục cuối của LayerNorm (kênh ngoài, khung trong), căn và nghịch đảo như `LayerNormS8` (`espdl_float.hpp`); mỗi giá trị ra LN int8, rồi `Mul` làm tròn như esp-dl và cộng bão hoà bias, đọc ghi thẳng map [T, C], không `Transpose` nào. LN int8 của một giá trị chỉ phụ thuộc giá trị int8 vào khi nhóm đã có trung bình và thang, nên mỗi nhóm một bảng 256 giá trị tính bằng đúng các bước float ấy. Chạy từng lô hai nhóm kề nhau qua mọi lượt, để các hàng của lô (~28 KB ở b3) nằm yên trong cache 64 KB: lô bốn nhóm (~52 KB) tràn vài tập của cache 8 đường và mỗi lượt quét lại trượt. `group_norm_s8_esp32s3.S`: tổng của mỗi nhóm bằng `ee.vmulas.s8.accx` với vector số 1, 8 giá trị cuối qua mặt nạ; bình phương hai nhóm xen từng lệnh, độ lệch tra từ bảng float 256 ô theo byte của nhóm (đúng phép trừ làm tròn một lần), mỗi nhóm đúng thứ tự của nó; ghi ra các kênh của lô ở mọi khung, tra bảng vào một đệm rồi `Mul` bằng QACC làm tròn như tie728 và cộng bão hoà `ee.vadds.s8`, 16 kênh một lượt. Map nào không đủ điều kiện (số nhóm lẻ, W không chia hết cho 8, C không chia hết cho 16, con trỏ lệch 16 byte) chạy bản C cùng phép tính. Với k lần lặp: tổng của nhóm là k lần tổng trên map nguồn; bình phương lặp mỗi giá trị k lần liền nhau, đúng thứ tự trục cuối của map đã lặp (nhân viết tay với k = 1, 2, 4, k khác chạy bản C); ghi ra mỗi hàng nguồn một lần, vì k hàng lặp của nó ra cùng giá trị |
| `StageSum` | một chuỗi `Add` int8 cộng dồn các `Mul` theo kênh của đầu ra từng stage vào đầu vào một stage sau (`weigth1d` của ReDimNet2), cả `Resize` nearest chỉ lặp hàng đưa đầu ra 74 và 37 khung về 148, kể cả `Resize` mà `GroupNormS8` dời ra sau nó; ~210 ms | mỗi tổng đọc thẳng các đầu ra stage nó cộng, bản 74 và 37 khung đọc trước `Resize` theo hàng `t / k`. Op chạy theo khối hàng ra cỡ k lớn nhất của các số hạng: mỗi số hạng cộng vào cả khối rồi mới tới số hạng sau, nên mỗi hàng nguồn đọc từ PSRAM một lần cho k hàng ra, và các hàng ra của khối nằm yên trong cache; mỗi phần tử vẫn cộng các số hạng theo thứ tự của chuỗi, qua đúng phép nhân, làm tròn và cộng bão hoà của `Mul` và `Add` int8 esp-dl, tích và tổng giữa không ra PSRAM. Khi `EspdlNet` cho mượn RAM nội (§6.5), trọng số theo kênh của mọi số hạng chép vào đó lúc op bắt đầu |
| `ConvBlock` | khối của stage 0–5: depthwise 3×3, pointwise, BN thành depthwise 1×1, depthwise 3×3, pointwise, cộng dư, `Relu`, cùng `Reshape` gộp cột và `RequantizeLinear` giữa chúng; ~500 ms. Số kênh C chia hết cho 8, mọi shift của tích chập từ 1, shift của nhánh dư từ 0, `Relu` là `max(0, x)` trên cùng số mũ | khối chạy từng hàng thời gian, mọi hàng giữa nằm trong cache: hai vòng ba hàng (đầu vào, đầu ra của BN) có điểm 0 ở hai mép, kênh đệm lên bội 16 bằng 0. Mỗi hàng: depthwise 3×3 chạy từng vector qua mọi điểm ảnh của hàng, tap 0–3 của vector giữ trong thanh ghi, đầu vào và tap 4–8 nạp kèm nhân-cộng, mỗi thanh ghi nạp trước khi dùng hai bước; pointwise thứ nhất, `Relu`, BN gộp một nhân; pointwise thứ hai cộng nhánh dư rồi `Relu` ghi thẳng C kênh của đầu ra. Với C = 24 và 48, hai pointwise trải phẳng mọi tích của một điểm ảnh, đầu vào giữ trong thanh ghi, mỗi tích nạp lại thanh ghi trọng số của chính nó cho tích sau đó hai bước, không vòng hay rẽ nhánh trong điểm ảnh. Với C = 96, 144 và 192 (b3), hai pointwise trải phẳng chuỗi tích mà không giữ đầu vào: tích thứ 16 của mỗi vector nạp vector vào kế, trọng số BN nạp trước chuỗi tích; vẫn là nhân chung về dải và vùng mượn. Số kênh khác chạy nhân chung có vòng. Với nhân chung, mỗi hàng chạy theo dải (depthwise rồi pointwise của một dải xong mới sang dải sau). Khi trọng số và hai vòng ba hàng nằm trong vùng mượn, dải rộng nhất phần còn lại của vùng chứa được, từ 4 điểm ảnh tới cả hàng, chừa chỗ cho trọng số conv nối khi chừa được (b3: cả hàng ở stage 0 và 2–4, 7 điểm ảnh ở stage 1); không thì dải 4 điểm ảnh. Mỗi dải tốn một lượt nạp tap và đặt lại con trỏ của mọi vector, và khi `EspdlNet` cho mượn RAM nội, khối chép lúc bắt đầu mọi trọng số nó đọc ở từng điểm ảnh vào đó: tap hai depthwise, hai pointwise, bias, BN, conv trước khối nếu có; trọng số cộng hai vòng ba hàng và một đệm dải chung cho hai depthwise còn vừa vùng mượn thì các hàng ấy cũng ở đó, không thì ở PSRAM (§6.5, ADR-0025). Mỗi bước nhân-cộng vào QACC, bias nạp theo bố cục `reset_bias_layout`, làm tròn nửa lên đúng `tie728_s8_vector_round_result`, cộng bão hoà như `Add` int8; tensor giữa các op con không ra PSRAM. Conv 1×1 làm ra x của khối (12, 24, 48 hay bội 16 giá trị vào mỗi điểm ảnh của khối, kể cả conv 1×2 bước 2 mà `aligned_pointwise` đã gộp cột) và conv 1×1 duy nhất đọc đầu ra của khối (ra 12 giá trị mỗi điểm ảnh ở khối 24 kênh, hay N bội 8 ở khối có C bội 16) cũng vào op, trọng số gốc lấy lại từ dạng gộp cột: hàng vào của khối tính từ hàng vào của conv trước khi khối cần, hàng ra đi thẳng qua conv sau rồi mới ghi; stage 0 và 1 của b0, đầu và cuối stage 0–2 của b3. Conv trước K = 12, 24, 48 chạy nhân giữ đầu vào trong thanh ghi, K khác nhân có vòng; conv sau của khối nhân chung chạy nhân có vòng theo cùng dải, đầu ra dải ở PSRAM. Trọng số của chúng vào vùng mượn cùng trọng số của khối khi tất cả cùng hàng vòng còn vừa; không thì hàng vòng được ưu tiên, chúng đọc tại chỗ. Mỗi hàng, op nạp trước vào dcache (ADR-0026) các byte PSRAM hàng ấy sẽ ghi (hàng y, hay hàng ra của conv sau), rồi các byte hàng sau sẽ đọc (hàng x thứ t + 3, hay hàng vào của conv trước), nối nhau giữa các dải trong lúc hàng tính |
| `MatMulS8` | `MatMul` int8 nhân các hàng của một bản đồ với trọng số hằng [K, N], K và N chia hết cho 8, shift từ 1, cùng `Add` bias đọc riêng nó trên cùng số mũ: 36 phép chiếu q, k, v, out và feed-forward của các TCM; ~27 ms | mỗi hàng như một pointwise: nhân-cộng vào QACC qua K đầu vào (hàng chép sang vector 16 byte khi K không chia hết cho 16), làm tròn nửa lên như `MatMul` của esp-dl ở cả nhân tie728 lẫn đuôi C `shift_and_round`, ReLU nếu có, rồi cộng bias bão hoà như `Add`; ghi N cột |
| `AttentionCore` | lõi attention của ReDimNet2 ở dạng b0 xuất ra: `Reshape`, `Transpose`, `Reshape` cắt key, query, value từ phép chiếu thành head, `MatMul` điểm key [H, T, D] × query [H, D, T], `SoftmaxQuant` theo trục 1 (kèm bảng scale nếu có), `MatMul` value [H, D, T] × xác suất, rồi `Reshape`, `Transpose`, `Reshape` gộp head; hai tích shift từ 1; 6 attention, ~45 ms | xếp mỗi head một lần: key thành hàng D giá trị đệm 0 lên 8, query thành cột 16 khung, value thành hàng khung đệm 0 lên bội 16. Mỗi khối 16 khung query: điểm bằng nhân pointwise của `MatMulS8`, softmax của khối như `SoftmaxQuant`, giá trị bằng pointwise qua các khung, rồi D cột của head ghi vào chỗ của nó trong [T, H·D]. Hai tích làm tròn nửa lên như `MatMul` của esp-dl ở cả nhân tie728 lẫn đuôi C; không map giữa nào ra PSRAM |
| `WeightedStats` | tổng có trọng số của pool b0: `Mul` int8 x·x, p·x và p·(x·x), mỗi tích một đầu đọc, rồi hai `ReduceSum` theo thời gian từ [1, T, C] ra [1, C], C chia hết cho 16, T tới 255, shift của tích từ 1; ~18,5 ms | mỗi hàng đọc p và x một lần: ba tích bằng QACC, làm tròn nửa lên và bão hoà như `Mul` int8 S3, hai tích có trọng số cộng vào tổng int16 theo kênh (mở rộng dấu bằng `ee.vcmp.lt.s8` và `ee.vzip.8`); cuối cùng mỗi tổng dịch và làm tròn nửa lên như `ReduceSum`. Không map nào ra PSRAM. Khi p là đầu ra của một `SoftmaxQuant` theo trục thời gian không bảng tích, chỉ op này đọc (pool của b0 và b3), softmax vào op: op đọc map điểm và số mũ của p (`prob_exponent`), mỗi nhóm 64 kênh lấy tổng và chuẩn hoá đúng như `SoftmaxQuant` vào một vùng nháp [T][64] (vùng mượn khi vừa, §6.5), rồi cộng có trọng số ngay khi các hàng ấy còn trong cache; xác suất không ra PSRAM (ở b3 bớt ghi và đọc lại map [148, 2016]) |
| `GlobalStats` | ngữ cảnh toàn cục của pool b0: `ReduceMean` int8 theo thời gian của x [1, T, C], `RequantizeLinear` của trung bình (có thể không có) cho riêng `Sub`, `Sub` x trừ nó trên một số mũ, `Mul` hiệu với chính nó, `ReduceMean` của bình phương; C chia hết cho 16, T tới 255, shift của bình phương từ 1; ~14,5 ms | lượt một cộng x theo kênh vào tổng int16, trung bình bằng đúng các bước float của `ReduceMean` int8 esp-dl (tổng nhân thang vào, chia số khung, nhân thang ra, `floor.s` của nó cộng 0,5); lượt hai lấy hiệu bão hoà, bình phương làm tròn nửa lên như `Mul`, cộng vào tổng int16, rồi trung bình như trên. Hai đầu ra: trung bình và trung bình bình phương lệch tâm. Op chạy theo nhóm 64 kênh (một dòng cache của mỗi hàng): hai lượt của một nhóm đi qua các hàng của nhóm khi chúng còn trong cache, nên x đọc từ PSRAM một lần thay hai (ở b3, [148, 2016]) |
| `PointwiseS8` | `Conv` int8 1×1 (kernel 1 mọi chiều, bước 1, không đệm, một nhóm, `Linear`) có hay không bias int32, số kênh vào K là 24, 48 hay bội 16, hay bội 8 trên map 1-D [1, T, K], số kênh ra N chia hết cho 8, shift từ 1; gộp cả `Add` dư đọc riêng đầu ra của nó, nhánh dư đọc thẳng hay qua `RequantizeLinear` dịch phải đọc riêng nó (ở b3: tổng dư [148, 1728] sau conv 72 → 1728 của mỗi stage, 8,4 ms một phép ở 148 khung). Khi bật, `aligned_pointwise` để nguyên cột các conv mà op này nhận như chúng là; conv 12 kênh vẫn gộp cột rồi op nhận dạng gộp. Ở b0: `exp_dim` với `Add` sau nó, `red_dim`, `pwconv1` với `Add` của TCM, conv 1×1 đầu và cuối stage, `head`, conv của pool; ~80 ms. Conv 2 chiều có kernel bằng bước (các mảnh không chồng nhau), K = kh·kw·C bội 16, trọng số không quá nửa dcache hay quá cả dcache (khi ấy op chạy theo lát), cũng vào op này: conv 2×2 của stage 3 ở b0, ~8 ms; conv 4×2 của stage 5 ở b3 (144 KB trọng số). Ở b3, conv `red_dim` 1728 → 72 kênh (124 KB) chạy theo lát; conv 72 → 1728 ngược lại, mà `cache_sized_convolutions` cắt thành bốn lát 432 kênh cộng `Concat`, gộp lại thành một op | mỗi hàng như một pointwise: bias nạp vào QACC theo bố cục `reset_bias_layout`, không bias thì QACC 0, K tích, làm tròn nửa lên như nhân tie728. K = 24 hay 48 giữ đầu vào của hàng trong thanh ghi (24 bằng ba lần nạp 8 byte), mỗi khối 16 đầu ra trải phẳng K tích, mỗi tích nạp lại thanh ghi trọng số của chính nó cho tích sau hai bước, các khối lặp bằng vòng phần cứng, khối cuối tách riêng để không đọc quá trọng số. Nhánh dư cộng bão hoà như `Add`; khi dịch, nó vào QACC rồi làm tròn nửa lên như `RequantizeLinear` int8. K = 72, 96, 128, 144 và 192 (b3) chạy nhân trải phẳng chuỗi tích như pointwise của `ConvBlock` 96–192 kênh, K = 72 bốn vector rồi 8 làn đuôi, vẫn theo lát và vùng mượn như nhân có vòng: bớt dựng vòng và nhánh đuôi mỗi khối 16 đầu ra. K khác chạy nhân có vòng theo vector vào, nhánh dư như trên, nạp theo nửa 8 byte vì hàng của nó chỉ thẳng hàng 8 byte; theo lát, mỗi lát đọc đúng cột của mình. K lẻ 8: op chép mọi hàng vào một bộ đệm có bước bội 16, rồi nhân có vòng đọc ⌊K/16⌋ vector và 8 làn đầu của vector sau. Hàng có N lẻ 8 nạp và ghi theo nửa 8 byte, khối cuối 8 byte. Với mảnh, mỗi hàng ra chép các mảnh của nó thành hàng K giá trị (kh hàng vào, mỗi hàng kw điểm ảnh liền nhau) rồi chạy nhân có vòng. `Concat` theo kênh mà mọi đầu vào là op này cùng đầu vào, shift, bias hay không, mỗi đầu ra bội 16 kênh và cùng số mũ với `Concat`, gộp thành một op ra thẳng map ghép (hai `Concat` của pool b0). Trọng số quá dcache thì op chạy theo lát khối chia đều như `cache_sized_convolutions`, mỗi lát không quá nửa dcache, lát nào cũng qua mọi hàng rồi ghi đúng cột của mình trong hàng ra. N lẻ 8 thì lát cuối giữ nửa khối như trên, các lát khác ghi mỗi khối hai nửa 8 byte vì hàng ra chỉ thẳng hàng 8 byte. Với mảnh, op chép mọi hàng mảnh một lần vào một bộ đệm rồi mới chạy từng lát qua nó. Khi `EspdlNet` cho mượn RAM nội (§6.5), nhân có vòng chạy theo lát vừa vùng mượn, mỗi lát chép trọng số và bias vào đó trước; trọng số vừa trọn vùng thì chép một lần cho mọi hàng. Trên vùng mượn, mỗi lát gọi nhân theo cụm hàng, đầu vào mỗi cụm tới một phần tư dcache, và nạp trước vào dcache (ADR-0026) đầu vào của cụm sau trong lúc cụm này tính: ở `red_dim` 1728 → 72, đọc một hàng vào lâu hơn tính nó trên một lát hai khối |
| `StrideDepthwise` | depthwise int8 có bias qua k khung với bước k, k = 2 hay 4, trên [1, T, F, C] với C chia hết cho 8, shift từ 1: stage 2 và 4 rút ngắn thời gian; ~9 ms | mỗi hàng ra đọc k hàng vào, đệm kênh lên bội 16 khi C không chia hết cho 16; mỗi vector ra nạp bias vào QACC rồi cộng k tích với tap xếp [Cp / 16][k][16], làm tròn nửa lên; ghi C kênh |
| `TimeDepthwise` | depthwise int8 1-D theo thời gian có bias, kernel K lẻ từ 3, bước 1, đệm K/2 hàng ở hai đầu, `Linear`, trên [1, T, C] với C chia hết cho 8, shift từ 1: 24 conv `dwconvs` của TCM ở b3 (72 kênh, K = 7, 19, 31, 59, ở 148, 74, 37 khung), 12,1 ms khi chạy bằng esp-dl (0,45–0,6 chu kỳ một phép nhân-cộng, 72 kênh qua nhân không thẳng hàng). Conv mang bảng kích hoạt (GELU của b0) không vào: thử ở b0, op tra bảng riêng chậm hơn conv esp-dl đã gộp bảng (`measurements/latency.md` §25) | chép x vào các hàng bước bội 16 byte, K/2 hàng 0 ở mỗi đầu. Hàng đệm và hàng ra nằm trong vùng mượn RAM nội khi vừa (§6.5, ADR-0025): ở PSRAM, mỗi op nạp nguội chúng ~0,5 ms mỗi lần chạy. Không được cấp thì chúng nằm trong một vùng nháp PSRAM dùng chung cho mọi `TimeDepthwise` (các op của một đồ thị chạy lần lượt; ~28 KB ở b3, thay ~385 KB nếu mỗi op giữ riêng). Byte đệm kênh giữ gì cũng được: tap và bias đệm 0, làn đệm không ghi ra. Mỗi vector ra nạp bias vào QACC theo bố cục `reset_bias_layout` rồi cộng K tích với tap xếp [K][Cp], mỗi tích nạp một hàng x và một tap, làm tròn nửa lên như nhân tie728; ghi C kênh mỗi hàng |
| `StemConv` | `Add` của log-mel [1, T, F, 1] với số 0 [1, 1, 1, C] (các bản sao `copies_by_broadcast` viết ra) và depthwise 3×3 có bias trên C kênh, C chia hết cho 4, shift từ 1; ~20 ms ở b0 (12 kênh), ~23 ms ở b3 (24 kênh) khi chạy bằng op esp-dl. Một `LayerNormS8` đọc riêng đầu ra của nó (LN của stem ở b0 và b3, trên C kênh mỗi điểm) vào op: gamma, beta và `epsilon` của LN thành đầu vào và thuộc tính của op | mỗi hàng: mỗi byte log-mel trải ra 16 làn bằng `ee.vldbc.8`, vòng ba hàng có điểm 0 ở hai mép; mỗi 16 kênh một lượt nhân depthwise 3×3 của `ConvBlock` trên cùng hàng đã trải, với tap và bias của 16 kênh ấy (tap xếp [V·9][16], V = ⌈C/16⌉) nạp vào QACC; rồi ghi C kênh mỗi điểm. Có LN thì hàng ra xen kênh vào một hàng nháp (vùng mượn khi vừa, §6.5) rồi chạy LN của `LayerNormS8` theo vị trí trên hàng ấy, cùng nhân cặp và cùng chuỗi float, ghi thẳng hàng LN ra: map của conv (255 KB ở b3) không ghi ra PSRAM rồi đọc lại |
| `BandBlock` | khối dư của SwiftF0 (§3.11) sau `aligned_channels`: `Conv` int8 có bias, kernel k_b × k_t với k_b lẻ và k_t = 1 hay 3, giãn d theo dải, bước 1, đệm giữ cỡ, `Relu` gộp; `Conv` thứ hai cùng hình, `Linear`; `Add` với đầu vào khối, hay với đầu vào ấy qua một `RequantizeLinear` đọc riêng nó, trên số mũ của tổng; `Relu`. Trên [1, B, T, 16], shift của tích chập từ 1, của nhánh dư từ 0; ~1 176 ms của 1 465 ms một cửa sổ (`measurements/pitch.md` §6) | mỗi khung một cột: conv thứ nhất ra cả cột B × 16 byte vào RAM nội, với k_t = 3 là một vòng ba cột, rồi conv thứ hai đọc cột ấy. Mỗi dải ra nạp bias vào QACC theo bố cục `reset_bias_layout`, cộng các tap còn trong dải (tap ngoài dải bỏ qua, đúng như đệm 0): mỗi tap một vector 16 kênh vào và một lệnh `ee.vsmulas.s8.qacc` cho mỗi kênh vào thật với hàng 16 kênh ra của trọng số; làm tròn nửa lên như `tie728_s8_vector_round_result`, `Relu`. Conv thứ hai cộng nhánh dư như `ConvBlock` (`RequantizeLinear` làm tròn nửa lên, cộng bão hoà như `Add`, `max(0, ·)`) rồi ghi thẳng cột ra. Trọng số hai conv và vòng cột ở vùng mượn khi đủ (§6.5), không thì ở PSRAM |
| `BandHead` | đầu ra của SwiftF0 (§3.11) sau `BandBlock`: `Slice` lấy 96 dải thấp của bản đồ thân [1, 128, T, 16]; `Conv` int8 3 × 3 có bias 16 → 4 kênh, đệm một dải dưới, không dải trên, một khung hai bên, `Relu` gộp; từ đầu ra ấy `Conv` 5 × 1 4 → 4 `Linear` rồi `ReduceMax` theo dải trên cùng số mũ, và `Conv` 1 × 1 4 → 1 `Linear`; shift của tích chập từ 1; 12,3 ms của 41,3 ms một cửa sổ 16 khung (`measurements/pitch.md` §6) | mỗi khung một cột: conv 3 × 3 và conv 5 × 1 chạy nhân của `BandBlock`, kênh ra đệm lên 16 bằng 0, `Relu` theo cờ, cột ở RAM nội; max theo dải của bốn kênh và conv 1 × 1 từng dải bằng C, làm tròn nửa lên, bão hoà như esp-dl. Hai đầu ra: logit cao độ [1, 95, T, 1] và đỉnh [1, T, 4], đúng bố cục các op esp-dl sau nó đọc |
| `BandStem` | tích chập đầu của SwiftF0 (§3.11): `Conv` int8 3 × 3 có bias, bước 1, đệm giữ cỡ, `Relu` gộp, đọc thẳng đầu vào của đồ thị [1, B, T, C] với C ≤ 12 (ba phổ), ra bản đồ [1, B, T, 16] mà `aligned_channels` đã đệm; shift từ 1; 3,5 ms của 32,1 ms một cửa sổ 16 khung, nhân unaligned của esp-dl | mỗi khung một cột: C byte mỗi dải của các cột vào xếp lại thành 16 byte ở RAM nội, cột ngoài khung là một cột số 0, rồi chạy nhân nhanh của `BandBlock` với C làn, mỗi tap một lệnh `ee.vsmulas.s8.qacc` cho mỗi kênh vào; trọng số [3][3][C][16] |
| `BandChain` | các `BandBlock` một khung thời gian (k_t = 1) nối tiếp nhau, mỗi khối đọc riêng đầu ra khối trước, không đầu ra nào giữa chuỗi là đầu ra của đồ thị: `blocks.1`–`blocks.4` của SwiftF0; 9,0 ms của 27,4 ms một cửa sổ 16 khung | mỗi khung một cột: gom cột x từ PSRAM vào RAM nội một lần, chạy lần lượt từng khối trên các cột RAM nội bằng nhân nhanh k1 của `BandBlock` (cột vào, cột giữa, cột ra, nhánh dư cách cột ra một khoảng cố định), rồi rải cột cuối về y; trọng số mọi khối và ba cột ở vùng mượn khi đủ, không thì ở PSRAM |
| `BandTail` | chỉ ở lối xuất chạy dòng của SwiftF0 (§3.11, bước 3.2), do `band_stream` dựng: `Concat` của đỉnh `BandHead` [1, T, 4] với mức trung bình của đầu vào [1, 1, T] trên cùng số mũ, `Transpose`, `Conv` 1-D int8 3 tap có bias, đệm một khung hai bên, `Relu` gộp, `Conv` 1 × 1 `Linear` ra một kênh, `Transpose` và `Gather` ra [1, T]; shift từ 1; ~0,4 ms một cửa sổ 16 khung | mỗi khung một cột bằng C vô hướng, đúng phép làm tròn của conv esp-dl; giữ qua các lượt mức trung bình của `lag` khung trước (6, số khung đỉnh trễ sau mức trung bình) và 2 cột vào conv 1-D, ra độ tin trễ `delay` khung. `band_stream` ở `esp_ppq_patches/ops/band_tail.py` |
| `LstmCell` | ô LSTM và đầu ra của Silero VAD (§3.10) sau phần mã hoá: `Transpose` và `Reshape` [1, 1, 1, 128] về [1, 128], hai `Gemm` W8A16 128 → 512 có bias (đầu vào và `h`), `Add` cùng số mũ, `Split` bốn cổng, sigmoid và tanh int16 bằng bảng (`LUT`), hai `Mul` và `Add` ra `c_next`, tanh bảng, `Mul` ra `h_next`, `Relu`, `Gemm` int16 128 → 1 có bias, sigmoid bảng ra `p`; ~2,2 ms một lượt 32 ms trên board C (`measurements/afe/vad.md` §9) | hai tích ma trận–vectơ bằng nhân `gemv_w8a16` trên trọng số [N / 8][K][8] int8, bias theo làn QACC 40 bit như esp-dl, cái sau cộng bão hoà vào cái trước như `Add`, nạp trước các khối trọng số sau vào dcache (ADR-0026); các bước từng phần tử bằng C vô hướng: bảng tra theo `int16_lut_step`, làm tròn và bão hoà của `Mul`, `Gemm` esp-dl trên chip ấy; ba đầu ra `p`, `h_next`, `c_next` đúng như các op esp-dl kia. `lstm_cell` ở `esp_ppq_patches/ops/lstm_cell.py` |
| `BiasNorm` | chuẩn hoá của Zipformer trong `ctc` (§3.12): bản vá `bias_norm` gộp `Sub`, `Pow`, `ReduceMean`, `Add`, `Sqrt`, `Div`, `Mul` ngay lúc nạp đồ thị thành một `RMSNormalization` đọc thêm bias, lúc xuất mới mang tên op; int8 theo tensor trên trục cuối, một thang và một bias mỗi kênh, bias học tiếp được ở QAT | bias ghi int16 ở lưới mịn hơn lối vào tối đa 7 bit, mịn nhất mà khung xấu nhất vẫn cộng bình phương vừa `uint32`: hiệu và tổng bình phương là số nguyên đúng. Từ tổng ấy đi đúng các phép float32 của `RMSNormalization` trong esp-dl rồi gọi chính nhân `rms_norm` của nó, nên mỗi chip làm tròn theo esp-dl của chip ấy. C++ thuần, không nhân riêng |
| `ChunkWeights` | trọng số chú ý của một lớp `ctc` (§3.12), đọc lối ra của một `Conv` mang truy vấn, khoá và vị trí của mọi đầu; bản vá `chunk_attention` gộp từ chuỗi `Slice`, `Concat`, `Einsum`, `Add`, `Softmax`; op giữ khoá của các khúc trước, xoá khi model `reset()` | điểm là tổng tích int8 truy vấn × khoá cộng vị trí × bảng vị trí int16 trên cùng lưới, số nguyên 32 bit đúng. Softmax cũng bằng số nguyên: hiệu với điểm lớn nhất của hàng tra bảng mũ 16 bit bước 1/32 nat do bước xuất ghi sẵn, nhân nghịch đảo nguyên của tổng, ra trọng số int16 lưới 2⁻¹⁵. Không phép float nào, nên S3, S31 và Python ra cùng số |
| `ChunkAttend` | tổng có trọng số của `ChunkWeights` trên một map giá trị, cho hai tự chú ý và khối phi tuyến; op giữ giá trị của các khúc trước, xoá khi model `reset()` | trọng số int16 × giá trị int8 cộng trong 32 bit đúng, dịch về int8 bằng phép làm tròn của chip (`shift_round_to_s8`) |

**Nạp trước vào dcache** (ADR-0026, chủ repo 28/10, `espdl_preload`). Ghi một dòng PSRAM qua cache tốn gấp đôi đọc
nó, vì cache nạp dòng trước khi ghi đè; đọc thì CPU đứng chờ mỗi dòng trượt. Op riêng của `ai_engine` tính lâu trong
RAM nội giữa các lần đọc ghi PSRAM thì nạp trước vùng nó sắp ghi rồi vùng nó sắp đọc bằng bộ preload của ROM
(`Cache_Start_DCache_Preload`), chạy nền trong lúc op tính.
- Bộ preload chạy một vùng mỗi lần: op xếp các vùng thành chuỗi, khởi vùng sau giữa các bước tính.
- Op kết thúc mọi preload trước khi trả về.
- IDF ghi các hàm này là nội bộ, nên đổi bản IDF thì kiểm lại.
- `Cache_Suspend_DCache` bản IDF vá chờ cache rảnh, nên một lần ghi flash rơi giữa preload chờ preload ấy xong.
- Cả chip chỉ có một bộ preload. Phần việc chạy song song (ADR-0027) giữ bước "xem rảnh rồi khởi vùng" dưới một
  spinlock, và mỗi nhân chỉ kết thúc vùng nó khởi; phần chạy một mình không khoá.

**Hai nhân** (ADR-0027, chủ repo 28/10, `espdl_split`). Với Kconfig `AI_ENGINE_CORES_TWO`, op riêng chia việc của nó
thành hai phần độc lập qua `split_run`: task chạy mạng làm phần 0, `phu_task` ở nhân 1 làm phần 1 (§5.1). Mỗi giá trị
ra vẫn do đúng nhân PIE ấy tính trên đúng các số ấy, nên khớp từng bit như một nhân. Với `AI_ENGINE_CORES_ONE`, op
chạy trọn ở task gọi như trước.

Phần chạy song song chỉ ghi PSRAM, không đọc lại thứ nó vừa ghi trong op: vùng nháp, mảng tham số của nhân và hàng
đợi preload của nó nằm ở RAM nội (vùng mượn hay ngăn xếp của task chạy nó). Trên board B, `ConvBlock` có vòng hàng ở
PSRAM ra số sai khi hai nhân chạy cùng lúc, dù hai nhân ghi chung dòng cache PSRAM không mất byte nào
(`measurements/latency.md` §31).
- `ConvBlock` chia theo nửa cột tần số. Depthwise 3×3 đọc cột bên cạnh, nên mỗi nửa nạp thêm hai cột x và tính thêm
  một cột của nhánh chuẩn hoá ở chỗ chia; trong op hai nửa không chờ nhau. Hai nửa chạy khi vùng mượn chứa vòng hàng,
  đệm dải và hàng vào conv sau của cả hai; không thì khối chạy cả hàng ở task gọi (§6.5). Mỗi nửa chỉ nạp trước các
  dòng hàng y nằm trọn trong phần của mình.
- `PointwiseS8` chia hàng của mỗi lát: lát chép vào vùng mượn một lần, hai phần cùng đọc, và lát sau chỉ chép khi cả
  hai xong.
- `GroupNormS8` (bảng và hàng nháp ở PSRAM) và `StageSum` (cộng dồn vào chính hàng ra) chạy trọn ở task gọi.
- Op khác chạy trọn ở task gọi cho tới khi số đo cho thấy đáng chia.

Mỗi op riêng có bảng nhãn ở `espdl_profile.py` trỏ về bản vá của nó, và mục giờ ở `measurements/latency.md` §25 sau
khi bản dò khớp từng bit. Op đầu tiên làm xong bước 2.5 thêm phần đăng ký vào `src/core/`; các op sau chỉ thêm module.
3. **Chất lượng.** `make <nhánh>-ptq RUN=<run>` chạy đủ các cách hiệu chuẩn của bậc 2. Chọn cách tốt nhất theo thước của
   nhánh, ghi vào `<nhánh>.md` cạnh float. Còn trượt cửa thì bậc 3, rồi bậc 4 (QAT, cần chủ repo cho học), như bảng
   trên.
4. **Chốt.** Bản dò chạy trên hàng đã chọn (`ROW=<cách hiệu chuẩn>`, không phải `timing`): khớp từng bit, giờ và PSRAM
   ghi vào `latency.md`. ADR ghi bậc đã chọn. Bản dò ghi đè firmware sản phẩm trên board, nên cuối đợt chạy
   `make fw-bench-flash && make models-flash` một lần.

Một nhánh vào quy trình khi có đủ các móc: lệnh `<nhánh>-timing`, `<nhánh>-same-int8` và `<nhánh>-ptq` gọi lệnh con cùng
tên của `quant.py` của nhánh (`tasks/speaker/quant.py`, `tasks/command/ctc/quant.py`); `ai-unit-<nhánh>` nhận `RUN`,
`ROW`, `CUT_RANGE`, chạy `model->test()` của bản dò với
`profile_module` bật. Makefile khai `SPEED_LOG_<nhánh>` là log của bản dò và `SPEED_ESPDL_<nhánh>` là `.espdl` của hàng
`timing`. Bản vá mới vào module của bước nó trong `esp_ppq_patches/`, op riêng mới thành một module mới trong `ops/`;
nhãn đường chậm mới vào `espdl_profile.py`; quy trình không đổi.

Mỗi nhánh dựng thang của mình ở `tasks/<nhánh>/quant.py`: mỗi bậc một lệnh con, mỗi dòng so với float bằng thước của
nhánh sau int8, ghi vào `<run>/int8/ladder.yaml`, đồ thị của dòng ở `<run>/int8/<dòng>/`. Bậc 3 và 4 dựng trên cách hiệu
chuẩn tốt nhất của bậc 2 theo thước ấy. Với `command` `ctc`: đếm câu lệnh được nhận đúng trên phiên board ở `δ₁`
`quant.reject` và `δ₂` `eval.margin`; cách nào kém cách đầu không quá `quant.gate_tie` câu, cỡ một sai số chuẩn của
phép đếm trên 112 câu, coi như hoà, và giữa các cách hoà thì lỗi đơn vị trên 2 000 câu thử thấp nhất thắng, rồi ít câu
nhận nhầm hơn. Mọi lượt lượng tử `ctc` để deploy, ở cả hai chip, chạy luôn bậc 4 trên cách thắng ấy, không chờ bậc 3
trượt (chủ repo, 03/12); hàng deploy là hàng tốt hơn theo cùng thước.

Run chạy trên board bằng cao độ khác cao độ nó học (§3.11): mọi bước của thang, ngưỡng và deploy nhận cách nghe ấy;
thống kê chuẩn hoá vẫn là của run, và mỗi cách nghe một thang riêng, tách khỏi thang trên cao độ lúc học.
- `CONTRACT=<bản dựng>`: cao độ của hợp đồng (`contracts/listen.yaml`), như chip tính. Hiệu chuẩn, câu thử, `val` và
  `val_commands` đọc shard của bản dựng ấy: cùng split với bản dựng của run, mô phỏng bằng front của hợp đồng; bản dựng
  có front khác bị từ chối. Cửa 3 tính cao độ ấy trên các phiên board. Thang ghi ở `<run>/int8_contract_<bản dựng>/`.
- `KALDI=1`: bộ dò Kaldi của mục `kaldi_pitch`, như board chạy tới 29/10. Shard đọc từ bản dựng `simulate.mel_from` của
  run: cùng mục, cùng log-mel, cao độ Kaldi. Thang ghi ở `<run>/int8_kaldi_<chiều>/`.
- `HOLD=<chiều>`: mạng vào thang đã gập chiều giữ vào trọng số: cột của chiều ấy trong phép chiếu `front.proj`, và
  với `model.pitch_every_layer` trong phép chiếu cao độ của mỗi lớp, về 0, đúng bằng giữ nó ở trung bình lúc học, vì
  ba chiều cao độ chỉ vào mạng qua phép trung bình theo bước và các phép chiếu ấy. QAT học với chiều giữ ở trung bình,
  nên các cột ấy ở 0 suốt lượt.

Deploy ghi `listen_hash` của hợp đồng như mạng học thẳng trên front ấy.

Cấu hình thang nằm ở `configs/models/quant.yaml`, một khối mặc định và một khối ghi đè mỗi nhánh; những gì thang đem ra
thử (các cách hiệu chuẩn, số lớp int16 mỗi dòng, bước học QAT) nằm ở mục `quant` của config nhánh. Chọn bậc bằng số
**sau int8 trên tập thu qua board** (§1.3), mỗi nhánh một ADR kèm bảng đối chứng, rồi ghi bậc đã chọn vào khối nhánh
của `quant.yaml`. Mạng mẫu của E11-T10 dùng cùng cấu hình, vì nó kiểm runtime khớp mô phỏng, không kiểm độ chính xác.

### 3.15 Thước đo

| Khối | Thước |
|---|---|
| `hpf` | độ lệch một chiều còn lại, dB |
| `balance` | chênh biên độ và pha sau bù theo tần số |
| `aec` | ERLE một bên nói; mức dìm tiếng người gần khi hai bên cùng nói |
| `doa` | sai số góc trung bình; % khung trong ±10° |
| `gsc` | cải thiện SIR, SDR, SI-SDR; méo người nói |
| `bss` | rò của người kia vào luồng của mình, phần mất của chính mình; thời điểm LEARN tách |
| `ns` | SI-SDR, STOI, PESQ (giấy phép của bản cài ghi rõ trong `ml/`); điểm tự động không cần tiếng sạch |
| `vad` | F1, tỉ lệ bỏ sót, tỉ lệ báo nhầm mức khung |
| `agc` | phân bố mức ra, số lần cắt đỉnh |
| `wake` | tỉ lệ bắt theo khoảng cách và SNR; báo nhầm mỗi giờ; đường DET |
| `command` | đúng từng lệnh; từ chối đúng; ma trận nhầm |
| `synth` | hệ số thời gian thực; điểm chất lượng tự động; nghe thật, ghi cả hai |

**Thước cuối của mọi khối làm sạch là thước của bộ nhận dạng.** `aec`, `gsc`, `bss`, `ns`, `agc` chọn
biến thể bằng tỉ lệ bắt `wake` và đúng `command` trên tập thu qua board có nhiễu. SI-SDR và PESQ đo
cái tai người nghe thấy; một bộ dìm nhiễu điểm PESQ cao vẫn có thể xoá đúng phần phổ mà mạng nhận
dạng cần. Hai loại số đều ghi, nhưng chỉ loại thứ hai được quyết.

### 3.16 Bàn so với bản ngoài

Chuỗi làm sạch của dự án được đặt cạnh ba thứ ngoài nó, trên **cùng vật liệu** và **cùng thước**: AFE đóng của ESP-SR
chạy trên chính board B, ba bộ dìm nhiễu công bố chạy trên máy tính, và chuỗi lọc của `tinyai-signal`, dự án trước của
chủ dự án trên cùng board. Bàn này không thay thước quyết định của §3.15: biến thể của sản phẩm vẫn chọn bằng tỉ lệ bắt
`wake` và đúng `command` khi hai khối ấy chạy. Nó đo sớm, bằng thước thay thế, để biết khoảng cách còn bao xa và việc
nào đáng làm trước (E8-T5, E9-T9).

**Bộ mục** khai ở `ml/configs/afe/compare.yaml`. Bước chuẩn bị (`srpipe.scenes.compare prepare`, tất định theo seed
của cấu hình) ghi mỗi mục vào `interim/scenes/afe_compare/<mục>/`: `input.wav` hai kênh `int16` 16 kHz, `item.json` mang
nguồn, lời và các đoạn đã biết, và với mục trộn thêm `clean.wav`, `noise.wav` là hai phần của hỗn hợp.

| Mục | Nguồn | Lời | Đoạn tiếng nói và chỉ nhiễu |
|---|---|---|---|
| `board_read_1m` | phiên `20260928_home_005`: một đoạn văn đọc ở 1 m, phòng yên | phần sau dấu hai chấm của `prompt` trong `session.json` | tự dò |
| `board_read_3m` | `20260928_home_007`: cùng đoạn ở 3 m | như trên | tự dò |
| `board_read_fan` | `20260928_home_009`: cùng đoạn, quạt chạy | như trên | tự dò |
| `board_read_music` | `20260928_home_011`: cùng đoạn, nhạc không lời | như trên | chỉ đoạn nhạc trước lời, khai tay |
| `board_cmd_bat_den`, `board_cmd_tang_am_luong` | `20260928_home_012`, `…_018`: một lệnh nói lặp nhiều lần | lệnh, mỗi đoạn tiếng nói một lần | tự dò |
| `mix_fan_snr5`, `mix_fan_snr0`, `mix_music_snr5`, `mix_music_snr0` | `20260928_home_005` cộng phiên nhiễu `…_008` (quạt) hay `…_010` (nhạc), cả hai thu qua board B, ở SNR 5 và 0 dB đo trên các bước có tiếng của phần sạch | như `board_read_1m` | dò trên phần sạch |
| `tinyai_alternating`, `tinyai_overlap` | hai người nói luân phiên 30 s, và đè nhau 10 s | — | — |
| `tinyai_talker_a`, `tinyai_talker_b` | từng người một mình, 15 s | — | — |
| `tinyai_music_voice` | giọng nói cùng loa nhạc đặt ở 90°, 9,6 s; kèm đầu ra chuỗi lọc của `tinyai-signal` làm biến thể `tinyai` | — | — |

"Tự dò" là luật năng lượng trên `ch0` của phần sạch: một bước có tiếng khi mức của nó cao hơn nền của chính mục (một
phân vị thấp của mức các bước) quá một ngưỡng; hai quãng gần nhau hơn một khoảng thì gộp, quãng quá ngắn thì bỏ; đoạn
chỉ nhiễu cách tiếng nói một lề. Mọi số của luật ở `compare.yaml`. Phiên có nhạc không dò được theo cách ấy, nên chỉ
mang đoạn khai tay. Hai người nói đè nhau nằm ngoài phạm vi (§9): mục ấy để nghe tách mù của ESP-SR làm được gì, không
để chấm đạt.

**Biến thể** mang tên cố định; mỗi bên dựng ghi `<biến thể>.wav` một kênh 16 kHz vào thư mục của mục. Chủ repo chốt ngày
30/09: BSS của ESP-SR, `gsc` của dự án và mọi mức dìm nhiễu của ESP-SR đều phải có số và có tệp để nghe; trên máy tính chỉ
so hai mạng dìm nhiễu công bố. Trên S3, BSS là khối không gian duy nhất ESP-SR chạy được, nên nó là bên đối của cả `gsc`
lẫn `bss` của dự án: GSC của họ (`esp_gsc.h`) chỉ có cho ESP32-P4 và S31, còn MASE (`esp_mase.h`) có header cho S3 nhưng
thư viện 2.5.5 thiếu phần cài đặt (`docs/measurements/afe/compare.md`, mục "Khối không gian ESP-SR có trên S3").

| Biến thể | Ai dựng | Là gì |
|---|---|---|
| `raw_ch0` | bước chuẩn bị | `ch0` như thu |
| `pc_mean`, `pc_gsc` | `srpipe.scenes.compare render` | `srpipe.dsp.afe.chain` trên máy tính: `hpf`, `balance` theo hiệu chuẩn board B, `doa`, `vad`, rồi trộn trần hay `gsc`; không `ns` |
| `pc_mean_omlsa`, `pc_gsc_omlsa` | như trên | cộng `ns_omlsa` với sàn của sản phẩm, `contracts/afe.yaml` |
| `pc_gsc_omlsa20` | như trên | `gsc` cộng `ns_omlsa` sàn −20 dB |
| `pc_gsc_nsnet2`, `pc_gsc_rnnoise` | `srpipe.scenes.refs` | lối ra `pc_gsc` qua NSNet2 hay RNNoise (dưới đây) |
| `tinyai` | có sẵn | đầu ra chuỗi lọc của `tinyai-signal`, chỉ ở `tinyai_music_voice` |
| `board_mean`, `board_gsc` | `test_apps/espsr_compare` | khối không gian của dự án: `dsp_afe` C trên board, không `ns` |
| `board_mean_omlsa`, `board_gsc_omlsa`, `board_gsc_omlsa20` | như trên | cả chuỗi của dự án: cộng `ns_omlsa` sàn của sản phẩm, hay −20 dB |
| `espsr_bss` | như trên | khối không gian của ESP-SR: AFE loại nhận dạng, hai micro, tách mù BSS (SE); lối ra là **kênh 1 của `raw_data`**, lối ra tách giữ người nói. AFE ra ba kênh xen kẽ: 0 và 1 là hai lối ra của BSS, 2 gần như micro đầu để thô; không có từ đánh thức thì VAD của họ chọn kênh 2, còn khoá kênh ra cũng trả micro đầu, nên cả hai cách chọn của chính AFE đều không đo BSS (`docs/measurements/afe/compare.md`, mục "Ba kênh ra của AFE ESP-SR") |
| `espsr_bss_ch0` | như trên | kênh 0 của `raw_data`, lối ra tách còn lại: để nghe và chấm BSS tách hai người nói ở các mục `tinyai_*` |
| `espsr_bss_webrtc_{mild,medium,aggressive}` | như trên | cả chuỗi của ESP-SR: lối ra `espsr_bss` qua NS WebRTC của họ ở ba mức |
| `espsr_bss_nsnet{1,2,3}` | như trên | lối ra `espsr_bss` qua ba mạng dìm nhiễu của họ |
| `board_gsc_espsr_webrtc_{mild,medium,aggressive}`, `board_gsc_espsr_nsnet{1,2,3}` | như trên | cùng sáu bộ dìm nhiễu của ESP-SR, nuôi bằng lối ra `board_gsc`: chỉ khối dìm nhiễu khác nhau |

`agc` tắt ở mọi biến thể, của dự án lẫn của Espressif, để thước mức chỉ đo phần làm sạch; bản để nghe được cân về cùng
độ to ở `cache/listen/afe_compare/`. Trong AFE của ESP-SR, hai micro bật SE thì NS bị bỏ qua (`esp_afe_config.h`), nên NS
của họ chạy bằng API riêng trên lối ra một kênh: WebRTC qua `ns_pro_create` với mức 0, 1, 2; mạng qua
`esp_nsnet_handle_from_name`. Kconfig của họ chỉ nạp một mạng NS, nên app đóng gói cả `nsnet1`, `nsnet2`, `nsnet3` vào
phân vùng model bằng `pack_model.py` của chính ESP-SR. API nào từ chối một tổ hợp thì app ghi đúng lý do vào báo cáo và
bảng để trống ô ấy, không bỏ im lặng.

**Bộ dìm nhiễu tham chiếu** chạy trên máy tính, mỗi bộ một dự án uv ghim bản ở `ml/afe_ref/<tên>/` như `ml/tts/`, vì phụ
thuộc của chúng đá nhau và đá `srpipe`. `srpipe.scenes.refs` gọi `run.py` của chúng qua `uv run` với một lô JSON, như
`srpipe.tts.engines`. NS WebRTC chỉ so trên board, qua ESP-SR:

| Tên | Là gì | Chạy |
|---|---|---|
| `nsnet2` | NSNet2, mốc của DNS Challenge (Microsoft), `nsnet2-20ms-baseline.onnx` | ONNX, 16 kHz |
| `rnnoise` | RNNoise gốc qua `pyrnnoise` | 48 kHz: lấy mẫu lên rồi xuống |
| `dnsmos` | DNSMOS P.835: thước không cần tiếng sạch, ra SIG, BAK, OVRL | ONNX, 16 kHz |
| `gtcrn` | GTCRN (Rong và cộng sự, ICASSP 2024; mã MIT), checkpoint học trên DNS3: 48 nghìn tham số, ~33 triệu phép nhân-cộng mỗi giây, STFT 512 điểm bước 256 cửa sổ căn Hann như lưới §3.1. Hai biến thể: mặt nạ phức của nó, và `gtcrn_gain` chỉ giữ tỉ số biên độ ≤ 1 trên phổ có nhiễu, như gain của khe `ns` | PyTorch trên CPU, 16 kHz |

Trọng số, và file mã mô hình của bộ cần nó (`gtcrn`, như `ml/spk_ref/`), tải vào `cache/` theo commit ghim và sha256,
không commit (CLAUDE.md §6); giấy phép của từng bộ ghi ở `DU_LIEU.md` khi đã kiểm.

**Thước** (`srpipe.scenes.compare score`, bảng ở `docs/measurements/afe/compare.md`), một thước cho mọi biến thể:

| Thước | Ở mục nào | Vì sao |
|---|---|---|
| CER của PhoWhisper trên lời đã biết, bằng bộ `asr_fast` của `configs/common/tts.yaml` | mục có lời | đứng thay thước bộ nhận dạng của §3.15 tới khi `wake` và `command` chạy |
| DNSMOS SIG, BAK, OVRL | mọi mục | điểm nghe không cần tiếng sạch, dùng được cả với bản thu thật |
| mức giảm trên bước chỉ nhiễu, mức mất trên bước có tiếng | mục biết đoạn | cùng ý với thước của `ns` (§3.9), trên bản thu thật |
| SI-SDR, STOI so với phần sạch | mục trộn | chỉ ở đây phần sạch được biết |
| µs mỗi khung và RAM của từng biến thể | biến thể chạy trên board | từ `test_report` của `espsr_compare` |

Ô nào mục thiếu thứ thước cần thì để trống, không suy.

Lúc học `ns` (E9-T4), sau mỗi epoch, sàn OM-LSA và trọng số epoch ấy của mọi ứng viên được chấm trên bốn mục trộn (quạt,
nhạc ở SNR 5 và 0 dB), ở đúng lối vào của khe `ns` trong đường mô phỏng (`hpf`, `balance`, trung bình hai micro), bằng
thước của tập giữ lại: nhiễu giảm, tiếng mất, SNR tăng sau `settle_s` (`tasks/ns/eval.py bench`). Số ấy cho thấy mạng làm
gì với nhiễu thu thật; nó không chọn epoch hay bản, luật chọn vẫn ở §3.9.

**App `espsr_compare`** (§4.5.1, §4.5.7) là chỗ duy nhất link `espressif/esp-sr`, ghim bản chính xác trong
`idf_component.yml` của chính nó. Bảng phân vùng riêng: `nvs` và `storage` đúng chỗ của sản phẩm để app đọc được
`wifi/*` qua `sys_storage`, app `factory`, và phân vùng model của ESP-SR, ghi bằng `esptool write_flash`. **Tiếng vào và
ra đi qua Wi-Fi TCP**, không qua console hay `esptool read_flash`: chiều board → máy tính của cầu CH340 qua usbipd rơi
byte với mọi luồng dài, đo ngày 30/09 thấy `read_flash` hỏng ở mọi tốc độ baud kể cả 115200 (chủ repo duyệt 30/09). Board
nối Wi-Fi bằng `wifi/ssid`, `wifi/pass`, mở một cổng TCP (Kconfig của app) và in địa chỉ ra console; máy tính nối tới
board, vì WSL chạy chế độ NAT nên nhận kết nối từ LAN không được. Mỗi mục là một việc: máy tính gửi khuôn việc (tên mục,
số mẫu, `balance` của hiệu chuẩn board B mà bản máy tính dùng, danh sách biến thể) rồi `input.wav`; board chạy lần lượt
mọi biến thể, gửi mỗi lối ra ngay khi xong kèm trạng thái, chi phí và CRC32 do board tính, và giữ trong PSRAM chỉ những
lối ra còn là nguồn của biến thể sau (`board_gsc`, `espsr_bss`). Khuôn việc và khuôn kết quả khai một lần ở
`main/job_format.h`; `items.py` phía máy tính đọc hằng số từ đó, như `pack_models` đọc `storage_format.h`. App cũng in chi
phí của mỗi biến thể qua `test_report`. Biến thể `board_*` dựng `dsp_afe` với `gsc` bật, dù sản phẩm hiện tắt nó.

### 3.17 Nhận diện người nói

Chỉ giọng đã đăng ký được ra lệnh. Khối nghiên cứu, hai đường (chủ repo chốt 10/10): **máy chủ** chạy ReDimNet M
nguyên bản học sẵn, **chip** chạy ReDimNet2 b0. Trọng số của cả hai không ghi giấy phép và học trên kho chỉ cho nghiên
cứu (`DU_LIEU.md`), nên khối này chỉ dùng trong khuôn khổ nghiên cứu của dự án, như mọi model mang ràng buộc của VIVOS
(§1.4).

**Khảo sát** (E11-T24, `docs/measurements/speaker.md`): 16 bộ trích học sẵn trên cửa sổ lệnh của chủ repo thu qua board B
và trên người lạ qua đường mô phỏng board.
- Dữ liệu học quyết định nhiều hơn cỡ mạng. Cùng ReDimNet2, thêm VoxBlink2 và CN-Celeb2 vào dữ liệu học nâng phần giữ
  của chủ repo ~20 điểm; trong thang chỉ học VoxCeleb2, mạng càng to càng kém.
- ReDimNet M đạt luật đi tiếp dưới đây trên các lệnh mà `command` nhận.
- ReDimNet2 b0, mạng nhẹ nhất, cách luật vài điểm ở 1% người lạ lọt và đạt khi nới tới 5%.

Bộ trích tham chiếu, mỗi họ một dự án uv ghim bản ở `ml/spk_ref/<họ>/`, như `ml/afe_ref/` (§3.16): `ecapa`, `speakerlab`
(3D-Speaker), `redimnet` (ReDimNet và ReDimNet2, trên GPU khi có). `srpipe.scenes.refs` đưa cửa sổ cho `run.py` của
chúng trong một tệp npz. Trọng số và các tệp mã mạng tải vào `cache/spk_ref/<bộ>/` theo bản ghim và sha256. Embedding
giữ ở `cache/` theo khoá sha256 của cửa sổ và bản ghim, nên thêm một bộ trích không chạy lại các bộ cũ.

| Tên | Là gì | Học trên |
|---|---|---|
| `ecapa` | ECAPA-TDNN của SpeechBrain, `speechbrain/spkrec-ecapa-voxceleb` | VoxCeleb 1 và 2, phần lớn tiếng Anh |
| `campplus`, `campplus_zh_en` | CAM++ của 3D-Speaker, `iic/speech_campplus_sv_zh-cn_16k-common` và `…_zh_en_16k-common_advanced`, 7,2 M tham số | 200 000 người nói tiếng Trung; kho lớn tiếng Trung và tiếng Anh |
| `eres2netv2` | ERes2NetV2 của 3D-Speaker, `iic/speech_eres2netv2_sv_zh-cn_16k-common`, 17,8 M tham số | 200 000 người nói tiếng Trung |
| `redimnet_m`, `redimnet_s` | ReDimNet M và S của IDRnD, `{M,S}-vb2+vox2+cnc-ft_mix` | VoxBlink2 (nhiều ngôn ngữ), VoxCeleb2, CN-Celeb |
| `redimnet_b6` | ReDimNet b6 của IDRnD, `b6-vox2-ft_lm` | VoxCeleb2 |
| `redimnet2_b0` … `redimnet2_b5`, `redimnet2_b6_vox2` | ReDimNet2 b0–b6 của PalabraAI, `b<n>-vox2-lm`, 1,1–12,3 M tham số | VoxCeleb2 |
| `redimnet2_b3_mix`, `redimnet2_b6` | ReDimNet2 b3 và b6, `b<n>-vb2+vox2+cnc2_v0-lm` | VoxBlink2, VoxCeleb2, CN-Celeb2 |

Vật liệu của khảo sát (`srpipe.scenes.speaker`, `make eval-speaker`):

| Vai | Nguồn |
|---|---|
| Đăng ký | k câu lệnh của chủ repo (`spk_001`) ở phiên Cửa 3 ngày 28/09, 1 m; k = 3, 5, 10 |
| Đích | mọi câu lệnh còn lại của chủ repo trong các phiên Cửa 3: 28/09 3 m, 07/10 1 m và 3 m; tính trên mọi cửa sổ, và riêng trên các cửa sổ mà model `command` đang khoá nhận đúng lệnh như board B quyết |
| Người lạ | người nói `test` của `command/v1` (VIVOS, Common Voice) qua đường mô phỏng board (`scenes/device.py`), cửa sổ cắt cùng luật, tách gần 1 m và gần 3 m |
| Mốc ngôn ngữ | người nói VIVOS `test` không qua board, cặp cùng người và khác người |

**Thước:** EER, và phần cửa sổ của chủ repo được giữ ở ngưỡng cho một tỉ lệ người lạ lọt (0,5 / 1 / 2 / 5 / 10%), tách
theo bộ trích, k, khoảng cách và độ dài cửa sổ. **Luật đi tiếp:** giữ ≥ 95% lệnh được nhận ở cả 1 m và 3 m, với ≤ 1%
người lạ lọt.

**Luật chung của hai đường**

| Điểm | Chốt |
|---|---|
| Chỗ trong luồng | sau khi `command` nhận một lệnh, trên lối ra `clean` của chuỗi (§3.2) của đúng lệnh ấy, cắt như `svc_listen` (§5.4), và của từ đánh thức ngay trước nó (hàng Cửa sổ dưới); một lần chạy cho mỗi lệnh, không chạy riêng trên `wake`, không chạy mỗi khung |
| Đăng ký | mẫu giọng là trung bình các embedding đã chuẩn hoá của 10 câu (`enrol_commands` của `contracts/speaker.yaml`) người dùng nói qua chính board, mỗi câu là từ đánh thức rồi một lệnh như lúc dùng thật; điểm là cosine với mẫu giọng |
| Ngưỡng | đặt trên vật liệu của khảo sát ở **5% người lạ lọt** (chủ repo, 14/10). Ở 1%, người đăng ký thêm chỉ được giữ 18–32% lệnh; ở 5% là 36–59%, còn chủ repo được giữ ≥ 97% ở cả hai mức (`measurements/speaker.md` §6.7). Đổi lại, cứ khoảng 20 lệnh của người lạ thì một lệnh lọt |
| Bị chặn | lệnh không được thi hành, sự kiện ghi lý do `SPEAKER` (`contracts/`) |
| Bật tắt | cờ NVS theo đường, tắt mặc định; tắt thì luồng lệnh như chưa có khối này |
| Dữ liệu cá nhân | mẫu giọng là dữ liệu sinh trắc (§1.4): chỉ của người có phiếu ghi mục đích nhận diện người nói, xoá theo mã người nói |
| Trước khi bật mặc định | người lạ thu thật qua board, nói chính các lệnh, có phiếu đồng ý; ngưỡng đặt lại trên họ |

**Đường máy chủ: ReDimNet M.** Trọng số `M-vb2+vox2+cnc-ft_mix` học sẵn, dùng nguyên, không học lại.
- **Lời ghi chú** (chủ repo 18/12, §10.18): bản ONNX của nó chạy trong service `speaker` của hệ web, cạnh `asr`. Dấu giọng
  tính từ ba đoạn văn người dùng đọc trên trang board; nó gọi tên người nói của mỗi lời ghi chú Nhật ký. Bộ trích là lựa chọn
  tạm, đổi bằng một dòng ghim mà không ai phải đọc lại.
- **Lệnh, chưa làm** (E13-T12, E13-T13):
  - Board: khi cờ NVS `speaker/server` bật, mỗi lệnh `command` nhận gửi thêm PCM int16 của cửa sổ lệnh (≤ 234 bước, ≤ 120 KB)
    lên topic `sr/{deviceId}/up/voice`, kèm `seq` của sự kiện. Đó là chỗ duy nhất tiếng lệnh rời board ở chế độ thường (§7.5).
    Board không chờ kết quả.
  - Host: `srhost.speaker` ghép tiếng với sự kiện cùng `seq`. Nó chạy ReDimNet M qua `ml/spk_ref/redimnet`, dự án uv riêng có
    torch, nên `host/` không kéo torch (§4.6). Rồi nó so với mẫu giọng ở thư mục dữ liệu ngoài repo của host và ghi kết quả vào
    sự kiện mà host thi hành hay hiện ra.
- **Số câu đăng ký:** chủ repo chọn 10 lệnh với b3 ngày 29/10, sau khi thử 5 lệnh với b0. 5 lệnh đăng ký nhanh hơn mà mẫu giọng
  kém hơn: trên khảo sát, ReDimNet M giữ 98,3% lệnh với 5 câu, 99,4% với 10 câu. Số câu nằm trong `GEN_SPEAKER_HASH`, nên đổi nó
  thì mọi bản deploy của `speaker` phải deploy lại, để ngưỡng tính trên mẫu giọng đúng số câu.

**Đường chip: ReDimNet2, hai biến thể đổi bằng `make product SPEAKER=b0|b3`** (ADR-0021, ADR-0028). Lock mang **b0**
(`b0-vox2-lm`, 1,1 M tham số). b3 (`b3-vb2+vox2+cnc2_v0-lm`, 4,51 M tham số, ~2,11 tỉ MAC cho 1,5 s lời) giữ được nhiều
lệnh hơn, nhưng chậm gần ba lần và chiếm gần gấp đôi PSRAM. Cả hai ra embedding 192 chiều, chạy trong `ai_engine`
(`src/speaker/`), int8 của esp-dl cùng các op riêng của §3.14, ở nhân 0 sau khi `command` nhận lệnh.
- **Đi đúng đường của `command_ctc`:** b0 nhập thành một run ở `artifacts/speaker/runs/` (`make speaker-import`):
  `model.pt` cùng mã mạng ở bản ghim. Thang int8 vào `<run>/int8/` (`make speaker-ptq`), bản dò board đọc một hàng
  của thang (`make ai-unit-speaker`). Đồ thị chạy từ đặc trưng của chính b0 tới embedding 192 chiều; khâu đặc trưng ở
  ngoài đồ thị. `make speaker-import EXTRACTOR=<bộ>` nhập một ReDimNet2 khác của khảo sát theo đúng đường ấy để đo
  trên chip (E11-T35: b3 nhiều ngôn ngữ). Ảnh dò của mạng lớn vượt khe 6 MB thì `CUTS=` bớt số bản cắt; `CUTS=0` chỉ
  còn đồ thị đầy đủ, khớp từng bit xét ở embedding ra. Trọng số cộng tensor vượt PSRAM thì `IN_FLASH=1` để đồ thị ở
  flash như `deploy.weights_in_flash`, PSRAM chỉ giữ tensor. b3 có `agg_gnorm`: một `GroupNorm` 24 nhóm sau stem và
  sau mỗi stage, mỗi nhóm là 72 kênh 1-D liền nhau trên mọi khung. `Embed` viết mỗi phép thành LayerNorm không affine
  trên các giá trị của nhóm rồi `Mul` và `Add` theo kênh: ESP-PPQ lượng tử được cả chuỗi, chip chạy nó bằng op sẵn
  có (`LayerNormS8` với n bất kỳ), mô phỏng của `layernorm_as_espdl` không đổi.
- **Điều kiện cắm** (E11-T25, ADR-0021): một lần chạy quanh 1 s trên cửa sổ 1,5 s; sau int8 giữ ≥ 95% lệnh được nhận ở
  cả 1 m và 3 m, gộp các phiên của mỗi khoảng cách, với ≤ 5% người lạ lọt. b0 đạt (hàng kl 342,7 ms sau các op của
  §3.14). b3 giữ nhiều lệnh hơn (EER int8 2,99% so với 4,00%, `measurements/speaker.md` §7) nhưng chạy ~1,4 s trên
  một nhân, 1,31 s trên hai (`measurements/latency.md` §31); chủ repo nhận mức ấy (ADR-0028).
- **Hàng được chọn vào firmware bằng `make speaker-deploy`**, như `ctc-deploy`:
  - kiểm run nhập theo đúng `contracts/speaker.yaml`, rồi đặt ngưỡng trên đường chip mô phỏng;
  - giữ bản deploy trong run, ở `<run>/int8/<hàng>/deploy/`: `speaker.espdl`, `cohort.bin`, và `lock_fields.json` mang
    các trường riêng của dòng lock cùng sha256 của hai tệp;
  - rồi cài bản ấy như `speaker-use` (dưới).

  Bước đóng gói đưa mục `speaker` và `speaker_cohort` vào ảnh với cờ để ở flash, và ghi ngưỡng cùng `speaker_hash`
  vào header (§6.3).
- **b0 và b3 đổi cho nhau bằng `make product SPEAKER=<biến thể>`** (chủ repo chọn 28/10, ADR-0028):
  - `variants` của `configs/models/speaker.yaml` gán mỗi tên một run và một hàng đã deploy.
  - `make speaker-use SPEAKER=…` chép bản giữ trong run vào `firmware/models/speaker/` (`speaker.espdl`, `cohort.bin`,
    `meta.json`) và vào dòng `speaker` của `contracts/models.lock.json`. Việc này mất vài giây, không mô phỏng lại. Thiếu
    bản giữ, hay tệp lệch sha256 đã giữ, thì từ chối.
  - `make product SPEAKER=…` chạy nó trước khi nạp; không có `SPEAKER` thì nạp đúng lock.

  Lock vì thế luôn ghi model đang trên board. Lock đã commit là mặc định của sản phẩm, nên đổi mặc định là một thay
  đổi của lock. Mẫu giọng gắn với sha256 của mục `speaker` (bảng dưới), nên sau mỗi lần đổi, mỗi người phải đăng ký
  lại.

**Đường chip trong chuỗi** (E11-T26):

| Điểm | Chốt |
|---|---|
| Cửa sổ | (ADR-0059) 1,5 s `clean`, 24 000 mẫu, luôn có từ đánh thức do chính người ấy nói: một lệnh chỉ chừng 0,6 s lời, quá ít để b0 phân biệt người. Cửa sổ là 1,5 s cuối của hai đoạn nối nhau. Đoạn một là tiếng trong vòng đệm tới mốc của từ đánh thức (§5.4), không lùi qua mốc chặn trước từ ấy. Đoạn hai là lệnh, từ tối đa `pause_s` (0,16 s) trước bước `vad` đầu của nó tới `tail_s` (64 ms) sau lời: phần còn lại của hangover `vad` ở cuối cửa sổ lệnh là tiếng lặng nên bị bỏ. Từ đánh thức luôn giữ ít nhất `wake_s` (0,51 s) của cửa sổ: lệnh dài hơn phần còn lại chỉ được nghe từ đầu của nó, không đẩy từ ấy ra ngoài. Người nói ngừng sau từ đánh thức thì phần ngừng dài hơn `pause_s` bị bỏ; nói liền thì cửa sổ là tiếng liền từ vòng đệm. Từ đánh thức đã trôi khỏi vòng đệm (8,2 s), hay ảnh không có `wake`, thì đoạn hai là cả cửa sổ lệnh, số 0 phía trước khi nó ngắn hơn. `window_s`, `pause_s`, `wake_s`, `tail_s` ở `contracts/speaker.yaml`; bản soi gương `srpipe.scenes.speaker.voice_of` |
| Đặc trưng | `dsp_spec/spk_fbank` (dưới), số của `contracts/speaker.yaml` qua `gen_speaker.h`; bản soi gương `srpipe.dsp.spec.spk_fbank`, khớp từng bit |
| Mạng | mục `speaker` của ảnh, trọng số đọc thẳng từ flash (`param_copy` tắt), vùng tensor ~1,98 MB ở PSRAM; đầu vào lượng tử `lrintf(x · 2^−e)` kẹp vào int8, như mô phỏng ESP-PPQ |
| Hậu xử lý | `ai_engine/src/speaker/`, bản soi gương `tasks/speaker/postproc/`: embedding int8 nhân 2^e thành float32, chia cho độ dài L2. μ_t, σ_t của chính embedding ấy trên nhóm chuẩn (dưới), tính một lần mỗi lệnh. Với mỗi mẫu giọng: d là tích vô hướng với embedding; z_e = (d − μ_e)/σ_e theo μ, σ của mẫu ấy, z_t = (d − μ_t)/σ_t; điểm là (z_e + z_t)/2, đổi ra phần nghìn bằng `lrintf`, trong ±32 767 (AS-norm, ADR-0023). Lấy điểm lớn nhất, bằng nhau thì người ở ô thấp hơn; nhận khi điểm ≥ ngưỡng của số người đang có mẫu giọng, ở dải độ ồn của cửa sổ (dưới). Mọi tổng là float32 cộng theo thứ tự, không phép nhân cộng gộp |
| Mẫu giọng | mỗi người một mẫu: tổng 10 embedding đã chuẩn hoá, cộng theo thứ tự đăng ký, chia cho độ dài L2 của tổng; 192 float32 ở NVS `speaker/tpl<k>` theo ô `k` của người ấy (§6.2), kèm mã của mạng lúc đăng ký, `ai_engine_speaker_model_id()`: 4 byte đầu sha256 của mục `speaker` XOR `GEN_SPEAKER_HASH`. Ảnh mang mục khác, hay firmware cắt cửa sổ theo hợp đồng khác, thì mẫu ấy không dùng, và người ấy đăng ký lại. μ và σ của mẫu không lưu: tính lại lúc khởi động và lúc đăng ký xong, chừng vài trăm nghìn phép nhân |
| Nhóm chuẩn | các embedding đơn vị đường chip của mọi cửa sổ của một nửa số người lạ của khảo sát, rút theo seed của khảo sát; mục `speaker_cohort` của ảnh, loại `COHORT`, float32 từng hàng `dims`, để ở flash (§6.3), ~0,3 MB. Với một vector v, mẫu giọng hay embedding của lệnh: s_i là tích vô hướng của v với hàng i; lấy K hàng có s_i lớn nhất, bằng nhau thì hàng đứng trước; μ là tổng s_i của K hàng ấy, cộng theo thứ tự hàng, chia cho K; σ là căn của tổng (s_i − μ)² trên K hàng ấy chia cho K, σ = 0 thì lấy 1. K là `deploy.cohort_top` của cấu hình `speaker`, hiện 100, ghi vào header ảnh (§6.3); ảnh có K ngoài 1…số hàng thì nhánh không dựng. Nhóm chuẩn hiện cùng kênh mô phỏng với người lạ thử; có bản thu người lạ qua board (E11-T27) thì thay |
| Ngưỡng | một ngưỡng cho mỗi số người có mẫu giọng, 1…8, và mỗi dải độ ồn, theo phần nghìn của điểm AS-norm: người lạ được so với mọi mẫu, nên càng nhiều người càng dễ lọt. `speaker-deploy` đặt bảng trên vật liệu của khảo sát chạy qua đúng đường chip mô phỏng: đặc trưng bản soi gương, mô phỏng ESP-PPQ của hàng deploy, hậu xử lý bản soi gương. Vật liệu ghép như chip ghép (ADR-0059): mỗi lệnh của chủ repo sau một lần chính họ nói từ đánh thức ở cùng khoảng cách; người lạ nói những mẩu dài như một lệnh (`impostors.phrase`), mỗi mẩu sau một mẩu khác của chính họ. Nghe ở đâu theo `deploy.heard` của chip: S3 là các phiên board B và phòng mô phỏng; S31 là nói sát một micro tai nghe, không phòng (`close`), vì đổi micro là đổi hẳn điểm (`measurements/esp32s31/speaker.md` §4 của `esp-sr-s31`). Người lạ của nhóm chuẩn không dự phần này. Với n người, mỗi lần rút lấy chủ repo cùng n − 1 người lạ ngoài nhóm chuẩn làm người đã đăng ký, mẫu giọng mỗi người từ 10 cửa sổ của chính họ; người lạ là những người ngoài nhóm chuẩn còn lại, điểm của họ là điểm lớn nhất qua n mẫu. **Dải yên nhất** dùng vật liệu yên: ngưỡng để 5% người lạ lọt, như hàng Ngưỡng của bảng trên. **Ba dải ồn** (ADR-0024): cùng vật liệu thêm ồn ở 20, 10 và 5 dB, rút từ các kho ồn của `scenes/device.yaml` theo trọng số của nó. Phiên của chủ repo trộn ồn phát từ một phòng của kho mô phỏng, với SNR là công suất lời ở ch0 trên các bước có VAD của lượt yên, trừ công suất nền. Người lạ nghe ồn qua nguồn ồn của mô phỏng. Biên là ba điểm tứ phân vị của độ ồn trên cửa sổ người lạ ở cả bốn mức; ngưỡng mỗi dải ồn để 5% người lạ trong dải lọt, ở mỗi số người. **Cổng:** cùng các cửa sổ ấy được chấm thêm dưới một ngưỡng, ngưỡng của vật liệu yên cho mọi cửa sổ như ADR-0023. Bảng dải chỉ được ghi khi, ở mọi số người: lúc yên nó không để lọt nhiều người lạ hơn và không giữ ít lệnh của chủ repo hơn ở khoảng cách nào; ở mỗi mức ồn nó để lọt không quá 5% người lạ, hay không quá một ngưỡng nếu một ngưỡng đã quá 5%. Không qua thì ba biên là 0 và bảng dải ồn chép ngưỡng của vật liệu yên, nên board chấm như ADR-0023; `deploy.yaml` ghi điều nào không qua. Ghi vào `meta.json` và header ảnh (§6.3). Ở mỗi mức, `speaker-deploy` ghi thêm phần lệnh của người đăng ký thêm được giữ, phần lệnh mà mẫu cao nhất là mẫu của chính người nói, của chủ repo và của người đăng ký thêm, và phần lệnh của chủ repo được giữ ở mỗi mức ồn |
| Độ ồn | (ADR-0024) lúc chép tiếng sang ô xác minh, `svc_listen` cộng bình phương mẫu `clean` int16 của cửa sổ lệnh trong vòng PCM: E_t trên đoạn trước lời, đoạn bù của cửa sổ sau `wake` rồi từ bước đầu cửa sổ tới trước bước VAD đầu của câu, và E_s trên đoạn lời, từ bước ấy tới bước cuối cửa sổ; n_t, n_s là số mẫu mỗi đoạn. `ai_engine_speaker_noise_bin` tính (E_s · n_t) / (E_t · n_s) bằng double theo đúng thứ tự ấy, rồi so với ba biên tăng dần của header ảnh, float32 đổi ra double: dải là số biên mà tỉ số ≥, 3 là dải yên nhất. Không có đoạn trước lời, E_t = 0, hay đoạn trước lời đã trôi khỏi vòng PCM, thì dải 3. Bản soi gương ở `tasks/speaker/postproc/`, bộ vàng có đối chứng âm |
| Task | `xac_task` ở nhân 0, ưu tiên 3 (§5.2). `nhan_task` không chờ nó: lệnh nhận được thì `svc_listen` chép 24 000 mẫu vào một trong hai ô ở PSRAM, rồi gửi chỉ số ô qua `q_verify` (§5.3) |
| Quyết định | `COMMAND` kèm `speakerPermille` và `speakerId` của người khớp nhất khi qua; `speakerPermille` là cosine của người ấy, phần nghìn, còn quyết định dựa trên điểm AS-norm. `REJECT` mã `SPEAKER` khi dưới ngưỡng, kèm hai trường ấy; `SPEAKER_BUSY` khi cả hai ô đang bận hay đuôi tiếng của cửa sổ đã trôi khỏi vòng PCM; `SPEAKER_UNENROLLED` khi cờ bật mà chưa ai có mẫu giọng của ảnh này; `SPEAKER_ENROLLING` trong lúc đăng ký, kèm `speakerId` và `enrolCount` 1…10. Mọi `REJECT` của khối giữ `commandId` của lệnh đã nhận |
| Bật tắt | trường `check` của danh sách người nói (dưới), lưu ở NVS `speaker/chip`. Tắt thì `nhan_task` đưa lệnh lên như chưa có khối này: không chép, không chạy mạng |
| Người nói | tối đa 8 người; thêm, xoá, sửa và đăng ký giọng đi như đổi bộ lệnh (dưới) |
| Trễ | lệnh rời board sau khi xác minh xong: với b0 thêm 504 ms trung vị trên sản phẩm (`measurements/latency.md` §32), với b3 ~1,4 s 🔬, kể cả khâu đặc trưng và phần nhân 0 nhường cho `nhan_task`. Vì thế `REJECT` của câu sau có thể rời board trước `COMMAND` của câu trước; `seq` cho thứ tự |
| Bộ nhớ | tensor b0 2 135 KB, b3 4 012 KB (`measurements/ram.md` §4), cộng 8 mẫu giọng 6 KB và chỗ chấm trên nhóm chuẩn, 6 B mỗi hàng, cấp lúc boot kể cả khi cờ tắt (§5.5 luật 6), §6.6. Vừa nhờ tối đa 64 lệnh (§4.5.5), trọng số `speaker` và `command_ctc` để ở flash (ADR-0028); nhóm chuẩn cũng đọc thẳng từ flash. Mỗi lần chạy mượn thêm 79 680 B RAM nội (§6.5) |

**Danh sách người nói** (E11-T31) đi như bộ lệnh (§4.6, §6.4): host giữ danh sách, board giữ mẫu giọng. Mọi lối vào
gửi cùng hai yêu cầu, nên màn hình của board sau này chỉ là thêm một lối vào.

| Điểm | Chốt |
|---|---|
| Danh sách | tối đa 8 người: `id` là mã người nói, `spk_` và 3–5 chữ số (§1.4), `name` để hiện, tối đa 31 ký tự; cờ `check` của khối. Khuôn `contracts/schema/speaker_set.schema.json`; `version` là giờ Unix lúc gửi |
| Đổi danh sách | yêu cầu `SET` mang cả danh sách. `id` mới thì thêm, chưa có mẫu giọng; `id` vắng thì xoá mẫu giọng của người ấy ngay (§1.4); tên khác thì sửa. Mỗi người giữ ô `k` của mình tới khi bị xoá, ô trống thấp nhất cho người mới. `version` không lớn hơn bản đang giữ thì bỏ qua, nên bản retained cũ tới lại lúc nối lại không lật một thay đổi sau nó |
| Đăng ký | yêu cầu `ENROL` mang `id` của một người trong danh sách: `enrol_commands` (10) lệnh kế tiếp `command` nhận thành mẫu giọng của người ấy, mỗi lệnh ra `REJECT SPEAKER_ENROLLING` thay vì được thi hành. Người ấy nói cả câu như lúc dùng thật, "vừng ơi, bật đèn", nên cửa sổ lúc đăng ký đi đúng đường của cửa sổ lúc kiểm (ADR-0059); ảnh không có `wake` thì nói mỗi lệnh. Trong lúc đăng ký board không bíp sau từ đánh thức, để tiếng bíp không lọt vào bản thu và mẫu giọng. Xong thì mẫu mới thay mẫu cũ, nên đăng ký lại là sửa giọng. Lần đăng ký chỉ mở trong `CONFIG_SVC_LISTEN_ENROL_WINDOW_S` (180 s) kể từ `ENROL`; quá hạn mà chưa đủ lệnh thì `xac_task` huỷ nó. Không có hạn này, một lần đăng ký bị bỏ dở nuốt mọi lệnh về sau: lệnh không được thi hành, và giọng của bất kỳ ai nói lúc dùng thật thành mẫu của người đang đăng ký. Yêu cầu `ENROL_CANCEL`, một `ENROL` khác, một `SET` bỏ người đang đăng ký, hay khởi động lại cũng huỷ lần đang dở; mẫu cũ còn nguyên |
| Lối vào | yêu cầu `app_speaker_request_t` (`common/include/app_events.h`, như mọi kiểu đi qua hàng đợi) vào `q_spk`, danh sách từ MQTT vào `q_spkset` (§5.3); chỉ `xac_task` đổi trạng thái của khối. MQTT: `down/speakers` (retained, `speaker_set`) và `down/cmd` op `SPEAKER_ENROL`, `SPEAKER_ENROL_CANCEL` (§7.3). Console ở `dev`, `bench`: `spk list`, `spk add <id> <tên>`, `spk del <id>`, `spk name <id> <tên>`, `spk enrol <id>`, `spk on`, `spk off`; mỗi lệnh dựng yêu cầu từ bản trạng thái mới nhất, `version` bằng bản ấy cộng 1 |
| Lối ra | sau mỗi thay đổi, `xac_task` ghi bản trạng thái vào `q_roster`; `gui_task` đăng `up/speakers` (retained, `speaker_roster`): `version`, `check`, mỗi người `id`, `name`, có mẫu giọng chưa; người đang đăng ký và số lệnh đã thu. Lỗi lên `ERROR`: `SPEAKERS_INVALID` (sai khuôn, trùng `id`), `SPEAKERS_REFUSED` (ảnh không có `speaker`, hay hàng đợi đầy), `SPEAKERS_NOT_SAVED` (ghi NVS hỏng), `SPEAKER_UNKNOWN` (`ENROL` một `id` không có trong danh sách) |
| Host | `make speakers DEVICE=… SET=<file>`: file theo khuôn `speaker_set`, mỗi người thêm `consent` là mã phiếu đồng ý; `srhost.speakers` từ chối người thiếu phiếu, bỏ `consent`, đóng `version`, gửi retained rồi in `up/speakers`. `make speaker-enrol DEVICE=… ID=spk_NNN [SET=<file>]` gửi `SPEAKER_ENROL`, rồi nhắc lần lượt câu cần nói, từ đánh thức của khoá model rồi mỗi lệnh của bộ `SET` một lần (mặc định `contracts/commands/default_vi.json`, bộ nướng sẵn), tới đủ `enrol_commands` của `contracts/speaker.yaml`. Theo `up/event`: board giữ một lệnh thì in số đã giữ cùng lệnh nó nghe, rồi nhắc lệnh đầu tiên của bộ mà board chưa nghe, nên một lệnh nghe nhầm không làm lời nhắc trôi lệch; `REJECT` khác không in, vì tiếng nói quanh board cũng ra `REJECT` mỗi vài giây và chen lẫn lời nhắc. Lệnh chờ tới 180 s, bằng hạn của board. Chưa đủ lệnh mà hết giờ, bị Ctrl+C, hay `up/speakers` báo board đã thôi đăng ký, thì nó gửi `SPEAKER_ENROL_CANCEL` rồi báo số lệnh đã giữ. Vì vậy không lần đăng ký nào sống lâu hơn lệnh make mở nó. `make host-live` in tên người cạnh `speakerId` của mỗi sự kiện, lấy từ `up/speakers`. Hai lệnh sửa từng người mà không mở file, cùng đọc file danh sách `ROSTER` (mặc định `host/speakers/home_vi.json`): `make speaker-name DEVICE=… ID=spk_NNN NAME=… [CONSENT=…]` đổi tên người ấy, hay thêm người ấy khi có `CONSENT`, ghi lại file rồi gửi như `make speakers`; `make speaker-forget DEVICE=… ID=spk_NNN` gửi danh sách thiếu người ấy rồi gửi lại cả file, nên board xoá mẫu giọng mà vẫn giữ người ấy để đăng ký lại. File danh sách mang tên người nên nằm ngoài git, trừ `host/speakers/example_vi.json` |

**Học giọng từ câu lệnh** (chủ repo chốt 04/12): người trong nhà không phải ghi danh trên board. Board gửi tiếng các lệnh họ
nói hằng ngày, máy chủ tách theo giọng, người ta đặt tên từng nhóm, máy chủ tính dấu giọng rồi đẩy xuống. `ENROL` trên board
vẫn còn làm lối vào dự phòng.

| Điểm | Chốt |
|---|---|
| Bật | cờ `learn` của danh sách người nói, chủ board hay quản trị bật trên web kèm phiếu đồng ý của cả nhà (§10.14); tắt thì board thôi gửi |
| Board gửi | mỗi lệnh `command` nhận được khi `learn` bật, `svc_listen` chép cửa sổ xác minh (24 000 mẫu sau AFE, đúng tiếng khối này đọc) như lúc kiểm, rồi gửi thẳng từ RAM qua `up/sample` (§10.15), là một mẫu `board` kèm `commandId`, `seq`, `utcMs`; `check` tắt vẫn gửi |
| Máy chủ tính | `worker` tính embedding đơn vị của từng câu bằng đúng đường chip: đặc trưng bản soi gương theo `speaker.yaml`, mô phỏng ESP-PPQ của ảnh `speaker` board đang chạy (`model_id`); gom các câu của một board thành nhóm theo cosine, ngưỡng đo trên tiếng thu qua board 🔬 |
| Đặt tên | web hiện các nhóm của board: số câu, lệnh nào, lúc nào, nghe lại từng câu; chủ board hay quản trị đặt tên một nhóm thành một người `spk_NNN` (kèm phiếu) hay gộp vào người đã có |
| Dấu giọng | tổng các embedding đơn vị của người ấy, chuẩn hoá về độ dài 1, đúng phép của `ai_engine_speaker_voiceprint`; máy chủ gửi trong danh sách người nói (`voiceprint`, `modelId`), board cài vào ô của người ấy như vừa đăng ký xong. Dấu giọng của ảnh khác (`modelId` khác `ai_engine_speaker_model_id`) thì board bỏ qua và báo `SPEAKERS_REFUSED` |
| Đổi model | ảnh `speaker` mới thì máy chủ tính lại mọi dấu giọng của board từ tiếng đã giữ rồi gửi lại, không ai phải nói lại |

**`contracts/speaker.yaml`** định cửa sổ và khâu đặc trưng của b0, như `listen.yaml` định của `command`. `speaker_hash`
là 4 byte đầu sha256 của tệp ấy viết thành JSON khoá xếp thứ tự. `speaker-import` và `speaker-deploy` từ chối run có
cấu hình đặc trưng khác tệp ấy. Firmware biên dịch với băm trong `gen_speaker.h`; ảnh mang băm khác thì nhánh `speaker`
không dựng, `ai_engine_has(AI_ENGINE_MODEL_SPEAKER)` trả false và lệnh đi lên như chưa có khối này. Đổi khâu đặc
trưng là học lại b0 trên đặc trưng mới.

**Khâu đặc trưng `spk_fbank`** chép `TFMelBanks` của ReDimNet ở bản ghim. Mọi phép tính là float32, trừ hai tổng của
bước 1:
1. chuẩn hoá cả cửa sổ: trung bình và phương sai lệch (chia N) cộng dồn kiểu double, làm tròn về float32 một lần; mỗi
   mẫu trừ trung bình rồi chia cho độ lệch chuẩn cộng `eps`;
2. tiền nhấn 0,97; mẫu đầu lấy mẫu sau nó làm mẫu trước (đệm phản xạ), nên y₀ = x₀ − 0,97·x₁;
3. 149 khung Hamming đối xứng 400 mẫu, bước 160, đệm 0 hai đầu 80 mẫu; FFT 512 radix-4 của `dsp_spec` (§3.1), vạch
   0–255;
4. công suất re² + im², kẹp vào [`eps`, 1/`eps`]; 72 băng tam giác theo bảng của TensorFlow: thang mel HTK 20–7600 Hz,
   vạch k đặt ở mel của k · 8000/255 Hz. Bảng dựng bằng double một lần, lưu float32; mỗi băng kẹp vào [`eps`,
   1/`eps`];
5. log của module (như `mel`, ADR-0020) của băng cộng `eps`, rồi trừ trung bình theo thời gian của từng băng.

So với `TFMelBanks` bằng torch (DFT bằng conv1d, tổng của torch), khâu này lệch ở mức làm tròn float32. Độ lệch ấy và
chất lượng sau int8 khi mạng đọc đặc trưng của nó đo trên vật liệu của khảo sát, ghi vào `speaker.md`.

**Hai phần thuần có bộ vàng** (bốn bước của TỔNG QUAN §5.3): `contracts/golden/spk_fbank/` (bản soi gương với C, khớp
từng bit) và `contracts/golden/speaker/` (hậu xử lý), mỗi bộ có đối chứng âm. Mạng chỉ cần `model->test()` và khớp mô
phỏng ESP-PPQ (§3.14). Cả chuỗi kiểm trên board B:
- app thử của `ai_engine` chạy PCM → đặc trưng bằng C → mạng → điểm trên cửa sổ của chủ repo và người lạ của khảo sát,
  so với cùng chuỗi trên Python, đo từng phần;
- `make listen-unit` phát lại các phiên Cửa 3 với khối bật, đăng ký trên `enrol_commands` lệnh đầu của phiên 28/09 1 m; với khối tắt
  thì mọi quyết định giữ nguyên;
- ca chuỗi của `ai_engine` đăng ký đủ 8 người (chủ repo và 7 người lạ ngoài nhóm chuẩn), tính μ, σ của cả 8 mẫu và
  của mỗi cửa sổ thử trên nhóm chuẩn của ảnh, rồi chấm mỗi cửa sổ với cả 8 mẫu như Python, kể cả người khớp nhất.

**Bước sau, nếu cần:** học lại b0 trên dữ liệu nhiều ngôn ngữ cộng tiếng Việt (VieSpeaker, CC BY-NC 4.0), hay trên đặc
trưng của hợp đồng.

### 3.18 Nhận diện vật thể (`detect`)

Board nhận diện vật thể trên ảnh bằng một model **server học theo lớp riêng rồi đẩy xuống** (ADR-0030). Repo không học
model ấy, mà làm từ bước nhập model trở xuống: nhập, lượng tử, đóng gói, đẩy qua Wi-Fi, chạy trên board. Bản thử là
YOLO26n học sẵn trên COCO.

**Mạng.** YOLO26n của Ultralytics có 2,4 M tham số và 5,4 GFLOPs ở 640. Đầu one-to-one ra thẳng khung, nên không cần
NMS, và không có DFL. Board chạy nó bằng esp-dl. Espressif phát hành component `espressif/yolo26` (MIT), lớp `YOLO26`
của nó lo bốn việc:
- giải JPEG thành RGB;
- letterbox về S×S với viền xám 114, khớp từng điểm ảnh bản Python;
- lượng tử điểm ảnh vào thẳng tensor đầu vào bằng bảng;
- hậu xử lý: lấy K khung điểm cao nhất (K = 32, ngưỡng điểm 0,25 mặc định).

Repo làm đúng các phép ấy nhưng không link component: tiền xử lý dùng `ImagePreprocessor` của esp-dl như `YOLO26`,
hậu xử lý viết lại ở `ai_engine/src/detect/decode.c` (dưới). Số lớp đọc từ hình tensor ra, tên lớp do người dùng đưa. Espressif đo trên S3 240 MHz, int8:

| S | Tiền xử lý | Model | Hậu xử lý | mAP50-95 COCO val2017 |
|---|---|---|---|---|
| 512 | 34,6 ms | 2 348 ms | 23,5 ms | 0,363 |
| 640 | 51,2 ms | 3 793 ms | 36,6 ms | 0,384 |

Trên board B, trọng số đọc từ flash, tiếng nói nghỉ: 512 mất 3,02 s, 640 mất 4,88 s; chỉ 512 vừa PSRAM của sản phẩm
(`measurements/detect.md` §1). Chủ repo chốt **S = 512** và đủ 80 lớp (01/11), không đổi gì làm giảm chất lượng. Số khi
tiếng nói cùng chạy đo ở E15-T7 🔬.

**Nâng esp-dl.** Ví dụ và component YOLO26 của Espressif dựng trên esp-dl ~3.3.14, nên repo nâng từ 3.3.11 trước mọi
việc khác của nhánh (E15-T1). Bản 3.3.14 viết lại kernel Conv, Gemm, MatMul, Resize, LUT và Pooling: chia khối theo
cache, kernel PIE cho S3. Mọi phép kiểm chip khớp Python của `wake`, `command`, `pitch`, `speaker` vẫn lệch 0, kể cả các op của repo và
phần nạp trước dcache (ADR-0026). Mạng chạy bằng conv của esp-dl nhanh lên 3,5–4%, mạng chủ yếu op riêng của repo
gần như không đổi (`measurements/latency.md` §35).

**Server giao gì.** Server học model rồi đưa xuống một gói thư mục, không làm gì thêm cho chip:
- `model.pt`: model gốc YOLO26 đã học, đúng file Ultralytics ghi ra, kèm bản Ultralytics đã dùng;
- `data/`: bộ dữ liệu theo khuôn YOLO, `images/{train,val,test}/` và `labels/{train,val,test}/`, mỗi ảnh một file
  nhãn khung (lớp, tâm, cỡ, đã chia cho cỡ ảnh); `data.yaml` ghi tên lớp theo thứ tự.

Gói thử là `yolo26n.pt` học sẵn trên COCO. `train` là mẫu rút từ train2017, `val` và `test` là hai nửa của val2017,
tách theo seed.

**Chuỗi từ gói xuống `.espdl`.** Mỗi bước ghi vào một run `ml/artifacts/detect/runs/<ngày>_<sha>_<cấu hình>/`.
1. Nhận gói: kiểm khuôn thư mục và `data.yaml`, băm danh sách ảnh của ba tập thành `split.lock` của run.
2. Xuất ONNX từ `model.pt`, trong dự án uv riêng `ml/detect_ref/ultralytics/`, ghim Ultralytics và torch như
   `spk_ref/` (§4.4). `srpipe` không bao giờ import Ultralytics (AGPL-3.0). Bản xuất dùng bản vá đầu dò trong
   `export.py` của quy trình YOLO26 của Espressif (esp-dl, MIT):
   - đầu vào `images` 1×3×S×S, S bội 32 trong 160–640, opset 13, hình tĩnh;
   - sáu đầu ra thô `one2many_p3…p5`, `one2one_p3…p5`, mỗi đầu ghép 4 kênh khung với các kênh lớp, không có phần giải
     khung;
   - khối Attention xuất theo bản vá ấy.
   Bước này đối chiếu ONNX với `model.pt` trên ảnh `val`: lệch quá ngưỡng thì dừng.
3. Lượng tử bằng ESP-PPQ của repo, theo quy trình YOLO26 của Espressif:
   - bỏ nhánh one-to-many, tách ba đầu one-to-one thành sáu tensor, khung và lớp ở ba tầng;
   - PTQ trên một mẫu ảnh `train` rút theo seed, rồi TQT. Ảnh hiệu chuẩn và ảnh chấm đi qua đúng letterbox của chip
     (láng giềng gần nhất, viền 114), không kéo dãn như notebook của Espressif;
   - int8 cho thân, int16 cho đầu khung, đầu lớp và lối ra của cổ;
   - Swish int16 bằng bảng nội suy bậc thang; Add và Concat căn về chung một thang;
   - xuất `.espdl` không kèm cặp thử của `model->test()`: ở 512 cặp ấy nặng ~1,6 MiB, khe `vision_0` không chứa
     nổi. Bước 5 đưa ảnh vào chip theo đường khác.
   Quy trình của Espressif ghim esp-ppq 1.2.4, repo ghim 1.3.11, vốn đã có sẵn TQT và pass LUT; chỗ khác vá như các
   bản vá ESP-PPQ đã có.
4. Chấm mAP50-95 float và int8 trên `val`, ảnh qua letterbox của chip. Model không xuống board khi 🔬:
   - int8 tụt quá ngưỡng của cấu hình so với float: lượng tử hỏng;
   - float thấp hơn một tỉ lệ của cấu hình so với mAP mà Ultralytics ghi vào `model.pt` lúc server học
     (`train_metrics`), khi có: nhãn hay ảnh của gói không khớp model, hoặc bước xuất hỏng. Một gói nhãn lệch kéo
     cả float lẫn int8 về gần 0, nên riêng mức tụt không thấy. Tỉ lệ chừa chỗ cho cỡ ảnh lúc học khác S và cho
     letterbox của chip khác của Ultralytics.
   `test` chỉ để báo số cuối, không dùng để chọn gì.
   Lệnh `deploy` chỉ nhận run đã qua cửa này. Nó xuất `.espdl` vào `firmware/models/detect/` và ghi dòng `detect`
   của `models.lock.json` với `slot: vision_0`; ảnh model tiếng nói (§6.3) bỏ qua dòng ấy.
5. Chip khớp mô phỏng ESP-PPQ từng giá trị trên vài ảnh, như mọi nhánh (§3.14).

**Ảnh thị giác và khe.** Model thị giác nằm trong ảnh riêng, khe riêng `vision_0`, không chung ảnh model tiếng nói.
Nhờ vậy server đổi model mà không đụng các nhánh tiếng nói.
- Ảnh gồm header 4 KB (magic, phiên bản khuôn, phiên bản model, S, số lớp, ngưỡng điểm, K, sha256, tên lớp) rồi
  tới `.espdl`, khuôn ở §6.3. Header ghi sau cùng.
- Trọng số đọc thẳng từ flash qua ánh xạ, không chép sang PSRAM, như speaker b3 (ADR-0028). PSRAM chỉ chứa tensor
  trung gian.
- Bảng phân vùng (§6.1): `ota_0` 3 MiB, `models_0` 9 MiB, `vision_0` 3,25 MiB, `storage` 0,5 MiB.
  - Ảnh tiếng nói nặng 5,17 MiB với b0, 8,91 MiB với b3; YOLO26n COCO của repo nặng 2,86 MiB (`measurements/detect.md`
    §2).
  - Hai khe vision thì không vừa: `models_0` còn ~5,3 MiB, b0 dư 0,1 MiB, b3 không vào.

**Đẩy xuống qua Wi-Fi** (chủ repo 04/12): ảnh thị giác đi đúng đường OTA của §7.6 như ảnh model tiếng nói, loại `VISION`
của `down/ota`. Firmware sản phẩm ghi yêu cầu và khởi động vào app cứu hộ; app cứu hộ xoá `vision_0`, ghi ảnh theo từng
khúc lúc tải trừ sector header, kiểm sha256 và cỡ của cả tệp, rồi mới ghi header 4 KB, và khởi động lại. Firmware sản
phẩm không mang thêm HTTP client hay bộ đệm nào, nên RAM nội chật của board C không đổi; đổi lại board không nghe lệnh
trong lúc tải, ~40 s với ảnh ~3 MB. Board báo phiên bản ảnh đang có ở `vision` của `status` và `heartbeat`:
`vis-<crc32 của header 4 KB>` (8 chữ số hex thường), như `models` của ảnh tiếng nói, vì header mang sha256 của `.espdl`.

Tải hỏng, sha256 sai hay mất điện lúc ghi thì `vision_0` không có header: nhận diện tắt, board vẫn nghe, và app cứu hộ
thử lại như §7.6 (khe ghi dở thì thử mãi tới khi mạng về). Lúc dựng có thêm đường USB, `make vision-flash`.

**Ảnh vào.** Camera của board C (§3.19) chụp ảnh, board trả `up/detections`: mỗi khung gồm lớp, điểm, toạ độ, cùng số ms.
Board B không có camera nên không chạy `detect` trong sản phẩm; phép kiểm khớp mô phỏng chạy ở app thử.

**Nhánh `detect` của `ai_engine`** (`src/detect/`, §4.5.5).
- `ai_engine_detect_load(label)` ánh xạ ảnh thị giác của phân vùng ấy qua `sys_storage` (`vision_0` ở sản phẩm, khe dò
  `models_0` ở app thử), kiểm magic, `format_ver` và sha256 của `.espdl`, rồi dựng mạng với trọng số đọc thẳng từ
  flash. `top_k`, ngưỡng điểm và tên lớp lấy từ header; `classes` khác số kênh lớp của mạng thì từ chối. Sản phẩm
  gọi nó một lần trong `app_boot`, cùng `ai_engine_load` và trước khi task nào chạy: lúc dựng, `ai_engine` đẩy cấp
  phát của esp-dl sang PSRAM cho mọi task, nên chỉ được dựng khi chưa task nào khác cấp phát. `ai_engine_detect_unload`
  chỉ app thử gọi.
- Op riêng của repo trong mạng (`ConvLut`, `C3k2Block`, `UpsampleConcatConv`) không cấp phát mỗi lượt: tham số của
  lượt nằm ở bộ đệm cấp lúc dựng (E15-T18). `Conv` của chính esp-dl vẫn cấp một vector nhỏ mỗi lượt, như ở mọi model
  tiếng nói; đó là mã thư viện ngoài.
- `ai_engine_detect_run` nhận một ảnh RGB888 cỡ bất kỳ, letterbox bằng `ImagePreprocessor` của esp-dl (viền 114, như
  `YOLO26`), chạy mạng, rồi `decode.c` giải theo đúng phép của `YOLO26::postprocess` (MIT): lọc trước bằng ngưỡng
  nguyên rồi mới sigmoid, giải khung quanh tâm ô, giữ K khung điểm cao. Khác component ở ba chỗ:
  - không cấp phát mỗi lượt; component dựng một `std::vector` cho từng khung, trái luật không `new` sau khi boot
    (CLAUDE.md §4.1) và làm vụn RAM nội;
  - xếp điểm cao trước; component chỉ chia nhóm bằng `nth_element`;
  - đổi khung từ ô S×S về điểm ảnh của ảnh gốc, như các bộ hậu xử lý detect của esp-dl: bỏ viền, nhân nghịch tỉ lệ,
    cắt về số nguyên, kẹp trong ảnh.
- Giải JPEG là việc của người gọi (`svc_vision`, §3.19). Phép kiểm chip đưa thẳng RGB888, nên bản mô phỏng thấy đúng
  những điểm ảnh ấy.
- Bước 5 của chuỗi, chip khớp mô phỏng, chạy ở app thử của `ai_engine` với profile `detect`. 8 ảnh COCO RGB888, CRC32
  của sáu tensor ra và các khung kỳ vọng do `tasks/detect/probe.py` dựng: ESP-PPQ mô phỏng đồ thị int8 trên letterbox
  của chip, `postproc/decode.py` ★ chép đúng `decode.c`. Ảnh có sha256 sai thì `load` từ chối.

**Chạy trên board.** `nhin_task` của `svc_vision` (§3.19) ở nhân 0, ưu tiên 1, dưới mọi task tiếng nói. Từ lúc giải JPEG tới
lúc chấm xong, gồm lượt `ai_engine_detect_run` và lúc gửi khung, nó lên ưu tiên 11, trên `nhan_task` (chủ repo 04/11): người dùng
chờ cả chặng ấy, và giải JPEG ở ưu tiên 1 thì `nhan_task` kéo ảnh ngoài lượt nhật ký từ ~2,6 lên ~6 s (`board_c.md` §10.1). Dưới chuỗi nghe một ảnh mất ~3,4 s vì
`nhan_task` lấy 1,3 s của nhân 0; trên chuỗi nghe 1,92 s (`measurements/board_c.md` §4.5). Trong lượt ấy chuỗi nghe dừng, khung nằm
lại ở `q_clean`, sâu 3 s trên board C, rồi đuổi kịp trong ~1,1 s: không mất khung, lệnh nói đúng lúc ấy chậm tới ~3 s. Không chạy ở
nhân 1: hai đồ thị esp-dl song song trên hai nhân từng làm sai kết quả (ADR-0027, `measurements/latency.md` §33). Tensor trung gian ở
PSRAM, cỡ đo ở E15-T2 🔬.

**Tối ưu tốc độ,** sau khi đã đúng, như đã làm với speaker b3. Mỗi bước đo trên board và chỉ giữ khi kết quả không
lệch ngoài ngưỡng:
1. hồ sơ từng toán tử trên board ở S đang dùng: thời gian, trọng số nằm ở flash hay PSRAM, lần trượt cache;
2. trọng số đọc từ flash so với chép sang PSRAM, đo cả hai;
3. nạp trước dcache cho trọng số của các tích chập nặng nhất (ADR-0026);
4. chọn S trong 320, 416, 512: đường mAP theo ms, vì thời gian đi theo bình phương của S;
5. độ chính xác hỗn hợp: đầu int16 hay int8, theo mAP mất và ms lợi (bậc thang §3.14);
6. kernel riêng cho các toán tử tốn nhiều thời gian nhất khi esp-dl chưa đủ, mỗi kernel một ADR;
7. bộ đệm nóng ở RAM nội khi vừa ngân sách §6.5;
8. sang nhân 1 chỉ khi trạng thái chung của `ai_engine` đã tách riêng từng task và phép kiểm hai nhân hết sai
   (ADR-0027).

**Op riêng của nhánh.** Bước xuất gộp mỗi tích chập với bảng tra hàm kích hoạt đọc riêng nó thành một `ConvLut`
(ADR-0031). Conv nào không có bảng theo sau cũng thành ConvLut, không bảng (ADR-0035). Khối C3k2 một bottleneck mà Add
và Concat cùng số mũ (`model.2`, `model.4`) thành một `C3k2Block`, chạy cả khối theo hàng, mọi map giữa nằm trong cache
(ADR-0036). Tích chập 1 × 1 của cổ đọc Concat của một map phóng đôi gần nhất và map kia (`model.13/cv1`, `model.16/cv1`)
thành một `UpsampleConcatConv`, dựng từng hàng của Concat trong cache (ADR-0037). Op chạy kernel tích
chập của esp-dl theo dải hàng và tra bảng lên dải khi dải còn trong cache. Ba chỗ op không chạy như esp-dl (ADR-0034,
ADR-0035):
- trọng số đọc từ vùng RAM nội mượn mỗi lượt (§6.5), theo lát kênh ra khi filter lớn hơn vùng: đọc qua cache từ flash,
  tích chập int8 chạy 0,2–0,27 chu kỳ một nhân-cộng, từ vùng mượn ~0,11. Dải của pass ấy giữ hàng vào cộng hàng ra trong
  nửa dcache;
- tích chập đầu, RGB 3 kênh vào 16 kênh ra bước 2, chạy trên kernel `stem` của repo thay kernel không căn của esp-dl;
- bảng tra int8 và int16 chạy trên kernel `lut` của repo, cùng phép làm tròn của esp-dl.

Bước xuất vẫn cắt các tích chập mà một nhóm làn đã lớn hơn vùng mượn (`cache_sized_convolutions`). Trên app thử, một ảnh
512 mất 1 833 ms với vùng 32 KB, khớp mô phỏng từng giá trị (`measurements/detect.md` §8). Trong sản phẩm, vùng được cấp
tuỳ RAM nội còn trống lúc chạy: board C cấp đủ 32 KB (`measurements/board_c.md` §4.2). `nhin_task` giữ nhân 0 nhiều giây mỗi ảnh, nên IDLE0 không kịp nuôi watchdog của task; board
C đặt hạn watchdog 15 s (`sdkconfig.board_c`).

**Thời gian mỗi ảnh chốt ở chừng 1,84 s** (S = 512, 80 lớp, khớp mô phỏng từng giá trị; chủ repo 01/11): phần tối ưu tốc
độ dừng ở đó. Bước nào còn lại mà làm giảm chất lượng thì không làm; `ConcatConv` khớp từng giá trị nhưng chậm hơn 61 ms
nên không dùng (ADR-0038, `measurements/detect.md` §10). Ngoài lượt `detect`, độ trễ lệnh tiếng nói không đổi, đo ở E15-T22 🔬.

### 3.19 Ảnh và ngoại vi của board C

Board C có camera, thẻ SD, loa, GPS, cảm biến hồng ngoại và hai thiết bị I2C (§2.1). Mọi ngoại vi đều có driver (ADR-0044);
board B không có các khối này, Kconfig `APP_CAMERA_ENABLE` và `APP_SENSORS_ENABLE` tắt chúng.

**Hai lệnh nói, hai loại lần chụp (chủ repo 04/12).** "chụp ảnh" chụp một ảnh đầy đủ, chạy `detect` (§3.18) trên chính ảnh ấy,
gửi khung rồi gửi và lưu ảnh: không có lệnh nhận diện riêng. "ghi nhật ký" làm đúng như thế cùng một lời ghi chú (dưới). Lần chụp nào
cũng mang lần đọc cảm biến mới nhất, nên máy chủ giữ hai loại: `PHOTO` là ảnh, khung và cảm biến; `JOURNAL` thêm tiếng.
Id của hai lệnh và số của luồng ảnh nằm ở `contracts/vision.yaml`; số của ngoại vi (GPS, hồng ngoại, nhịp `up/sensors`) và của định vị §3.20 nằm ở `contracts/sensing.yaml`. Host chụp được không cần nói, qua `CAPTURE` của `device_cmd`.

**Một khung cho cả hai việc (chủ repo 12/11).** OV5640 tự nén JPEG; cỡ và chất lượng nằm ở `vision.yaml`.
- Mọi lần chụp lấy một khung đầy đủ 2560 × 1920, cả mảng 4:3, rồi giải chính khung ấy về RGB888 512 × 384 (1:5,
  `esp_new_jpeg`), xoay thành 384 × 512, đúng chiều cao ô 512 của mạng nên letterbox không thu thêm. Khung và ảnh vì thế cùng một
  lúc: hai khung cách nhau ~2 s thì người hay vật đã dời, khung lệch khỏi ảnh gửi về. Sensor chạy một cỡ, nên không đổi cỡ, không quy
  đổi phơi sáng giữa hai cỡ, và bước chống nhấp nháy 50 Hz tính một lần lúc dựng, theo hệ số PLL đọc từ cảm biến.
- Cái giá: giải JPEG 5 MP về 512 × 384 mất ~2,0 s, nên khung xong trên board ~7,7 s sau lệnh thay vì 3,2–4,4 s của khung nhỏ; cả
  lệnh, khung và ảnh, vẫn 8,3–9,2 s như trước, vì bớt một lần chụp (`measurements/board_c.md` §4.11). Bộ giải cho ảnh rộng 2 560
  điểm lấy ~187 KB PSRAM tạm, nên PSRAM thấp nhất còn ~38 KB 🔬. Giải JPEG chạy ở ưu tiên của `nhin_task`, dưới chuỗi
  nghe; chỉ lượt `detect` lên trên nó (§3.18), vì `q_clean` (3 s) không đỡ được cả lượt giải lẫn lượt `detect`.
- Ảnh gửi về chất lượng tốt nhất 12 (`full_jpeg_quality`). Ở chất lượng 10 nó là 221–310 KB tuỳ cảnh, ở 6 là 364 KB; 12 nhỏ hơn
  10 chừng 10–15% 🔬. Phòng tối, độ lợi 234, ảnh ở 12 vượt bộ đệm 384 KB và không ra khung nào (`measurements/board_c.md` §4.8),
  nên chất lượng theo cảnh. Các khung chờ phơi sáng, vốn bị bỏ, chụp ở `full_settle_quality`, thô đến mức không tràn; khung cuối cho
  cỡ S. Khung giữ lại lấy mức tốt nhất của `full_quality_ladder` mà S × (settle / q)^`full_size_exponent` ≤ `full_fill_max` × bộ
  đệm. Số mũ 0,9 là đầu dư của bảng §4.8, nơi cỡ đi theo q^−0,54 đến q^−0,9. Vẫn tràn thì lên một bậc và lấy lại một lần:
  `esp32-camera` chờ một khung tới 4 s, nên không thử dần. Xem trực tiếp chọn mức của khung sau theo cỡ khung trước. Mức đã dùng in
  ra log, cùng phơi sáng và độ lợi của từng khung chờ.
- Mỗi khung 5 MP ~0,4 s, nên từng khung chờ đáng kể. Mức mới có hiệu lực ngay từ khung kế (`measurements/board_c.md` §4.12), vì
  thế mức đặt khi phơi sáng và độ lợi đã đứng yên `still_frames` − 1 khung, và khung kế vừa là lần kiểm đứng yên cuối vừa là ảnh.
  Mức của mỗi khung đọc từ bảng lượng tử (DQT) trong đầu JPEG, ô đầu của bảng độ sáng trùng số mức của OV5640, nên khung lỡ mang mức
  khác thì bị bỏ chứ không bị nhận nhầm. Đổi sáng đúng khung ấy thì về lại mức chờ và chờ tiếp. Sensor nghỉ ở mức chờ: khung đầu
  sau khi thức mang mức đặt lúc nghỉ, và mức mịn mà xem trực tiếp hay ảnh trước để lại làm khung ấy tràn bộ đệm nếu phòng đã tối.
- Sau khi thức, độ lợi bắt đầu ở trần, 240–248, rồi về ~22 trong 3 khung ở phòng sáng; mấy bước cuối, như 25 → 22, chỉ là AGC bò
  tới đích. Vì thế độ lợi chênh nhau trong `still_gain_ratio` của số lớn hơn coi như đứng yên, còn phơi sáng phải đúng bằng: nó đổi
  theo bước 10 ms, mỗi bước là một bậc sáng rõ. Ảnh lấy sau lần đứng yên ấy một đến hai khung, lúc AGC đã tới đích.
- Khung ở một bộ đệm 384 KB ở PSRAM (`CAMERA_JPEG_MODE_FRAME_SIZE`). PSRAM trống lúc đứng yên là phần còn lại sau Wi-Fi và MQTT,
  và một ảnh đầy đủ cần tới 144 KB tạm trong outbox. Bộ đệm 512 KB để lại 122 KB lúc đứng yên, nên giải JPEG và gửi ảnh hỏng;
  700 KB để lại 125 KB ngay sau boot (`measurements/board_c.md` §4.8).
- Khung của `detect` nằm trong ảnh dựng đứng 384 × 512, nên trên ảnh đầy đủ dựng đứng 1920 × 2560 nó là x' = 5x, y' = 5y. Board
  không vẽ khung (chủ repo chốt 11/11): vẽ lên ảnh 5 MP trên chip là giải nén rồi nén lại theo dải, tốn vài giây và ~150 KB PSRAM,
  ảnh nén hai lần. Ảnh đầy đủ đi sạch; host và server vẽ từ `up/detections` hay `up/record`.
- Đường RGB565 cần hơn 1,5 MB PSRAM và CPU để nén, không vừa §6.6.

**Sensor nghỉ giữa hai lần chụp.** Dựng một lần trong `app_boot`, rồi nghỉ qua SCCB, vì camera chạy liên tục chiếm băng thông
PSRAM của chuỗi nghe (§6.6).

**Ống kính nét cố định.** Ống ren tròn, không motor: đẩy thanh ghi ống kính từ 0 tới 1000 mà độ nét không đổi
(`measurements/board_c.md` §4.3). Vì thế không nạp phần sụn tự lấy nét. Điểm nét chỉnh tay một lần, `make vision-live` hiện ảnh và độ nét. Module có motor thì bật `CONFIG_CAMERA_AF_SUPPORT`, `drv_camera_focus` đã sẵn.

**DMA của camera qua đệm 16 KB ở RAM nội, khung JPEG ở PSRAM.** Chế độ DMA thẳng vào PSRAM của `esp32-camera`
(`CONFIG_CAMERA_PSRAM_DMA`) chỉ dò dấu kết thúc JPEG ở 1 KB cuối, nên bỏ gần hết khung (`measurements/board_c.md` §4.1). Camera
vì thế tốn 21 764 B RAM nội. Board C lấy lại bằng `sdkconfig.board_c` (§6.5): mã Wi-Fi và PHY chạy từ flash, `.bss` và đệm của Wi-Fi
và lwIP ở PSRAM, đệm tĩnh RX và TX còn 6, bảng thanh ghi của sensor không lắp bỏ khỏi `.data`.

**Camera gắn xoay 90°.** Khung của sensor nằm ngang và lật gương. Sensor lật dọc (`vflip`, cùng `4514`), bước giải JPEG xoay 90° theo
chiều kim đồng hồ cho `detect`, vì trên khung nằm ngang model nhận sai: `book` 0,16 thay vì `cup` 0,72 trên cùng ảnh. File JPEG
không xoay được nếu không nén lại, nên mang cờ EXIF orientation 6 và người xem tự dựng đứng. Số ở `vision.yaml`.

**Một lần chụp:**

1. `dieu_task` thấy `COMMAND` mang id ở `vision.yaml` thì đẩy yêu cầu vào `q_vision`. Lệnh đã qua kiểm người nói nếu kiểm bật.
2. `nhin_task` đánh thức sensor, bật đèn GPIO 42, chờ phơi sáng và độ lợi đứng yên, chọn chất lượng theo khung chờ cuối, chụp một
   khung đầy đủ, tắt đèn, cho sensor nghỉ ngay để chuỗi nghe lấy lại băng thông PSRAM. Chèn cờ EXIF vào khung.
3. Giải JPEG về 512 × 384 và xoay bằng `esp_new_jpeg` thành RGB888 384 × 512, `ai_engine_detect_run` lên trên
   chuỗi nghe (§3.18), gửi thẳng `up/detections`. Khung đi trước ảnh: người dùng chờ khung, và lúc giải JPEG outbox còn trống, nên
   PSRAM tạm của hai việc không cộng dồn.
4. Gửi ảnh theo khúc mang cờ `full` cùng `seq` (§7.3): ảnh lớn hơn trần outbox 128 KB nên `nhin_task` chờ từng phần được xác nhận.
   Ghi `/sdcard/IMG/B<boot>/<seq>.JPG`, rồi gửi sự kiện `CAPTURE` của lần chụp, mang cỡ và `saved` của ảnh.

Tên trên thẻ dựa vào lượt khởi động vì board chưa có đồng hồ. Mất NVS thì `boot` đếm lại, nên `drv_sd` không ghi đè: tên đã có thì ảnh
mới lấy hậu tố `_<n>`. Host cũng vậy: bộ file cũ của tên ấy chuyển sang `<stem>_old<n>`, để khung cũ không vẽ lên ảnh mới.

**Xem trực tiếp, để chỉnh ống kính.** `CAPTURE` với `PREVIEW` giữ sensor chạy ở khung đầy đủ, đèn sáng, và đẩy từng khung lên
`up/image` ở QoS 0, cờ `preview` ở đầu khúc, không ghi thẻ. Khung đầy đủ để nét được chỉnh trên đúng ảnh sẽ gửi về; mỗi khung ~230 KB
và cảm biến ra khung ấy chậm, nên chỉ vài khung mỗi giây 🔬. Không có `PREVIEW` mới trong `preview_hold_ms` thì tự tắt, nên chế độ này không sống lâu hơn
lệnh của nó. Một lệnh ảnh chen vào thì tắt ngay. Host giữ khung trong bộ nhớ cho trang của `make vision-live`, không ghi đĩa.

Host lưu ảnh đầy đủ `<stem>_full.jpg`, khung `<stem>.json` và ảnh đã vẽ khung cùng tên vật `<stem>_full_boxes.jpg` ở data root;
ảnh vẽ đúng chiều, không còn cờ EXIF. Khung đặt lên ảnh theo tỉ lệ chiều cao, canh giữa theo chiều ngang.

**Thử nhanh không cần tiếng nói.** `make photo` (`srhost.vision --capture PHOTO --once`) gửi `CAPTURE` tới board duy nhất đang `ONLINE` (trạng thái giữ lại của broker), hay tới `DEVICE=<deviceId>` khi có nhiều board, chờ khung và ảnh đầy đủ về, in nơi ảnh đã vẽ khung được lưu rồi thoát, không cần `make host-live`. Board từ chối bằng một sự kiện `ERROR` (`VISION_BUSY`, `CAMERA_FAIL`) thì dừng ngay với mã ấy; quá 30 s chưa đủ thì báo thiếu gì. In thời gian xong, nó còn chờ bản ghi tới 5 s để
gửi `down/ack`, không thì board gửi bù cả lần chụp sau `outbox.retry_s`.

Không có thẻ thì vẫn đẩy ảnh, sự kiện ghi `saved: false`. Mất MQTT thì mục ở lại thẻ và đi sau (bản ghi và gửi bù, dưới). Đang chạy mà có
lệnh mới thì từ chối ngay với mã `VISION_BUSY` và tiếng trầm, không xếp hàng: `nhin_task` giữ yêu cầu trong `q_vision` tới hết ảnh
(§5.3), nên lần chụp còn bận lúc gửi và ghi ảnh sau khi khung đã về, 0,6–1,4 s (`measurements/board_c.md` §4.11).

Tiếng dài báo ảnh đã tới ít nhất một nơi. Ảnh gửi được thì tiếng đi trước lúc ghi thẻ; không gửi được thì ghi thẻ trước rồi mới chọn tiếng,
cả hai hỏng là tiếng trầm. Với "chụp ảnh", tiếng đi ngay sau `detect` khi khung gửi được,
dài nếu `detect` chạy, trầm nếu không; khung không gửi được mà `detect` chạy thì tiếng chờ ảnh. Ảnh hỏng
sau khi đã có tiếng thì không thêm tiếng: camera hỏng thì có `CAMERA_FAIL`, gửi hỏng thì ảnh còn ở thẻ. `DETECT_FAIL` chỉ khi `detect` không chạy; gửi khung hỏng là việc của MQTT, bản QoS 1 còn nằm ở outbox.
Không có đệm (`svc_vision_init` hỏng) hay không có camera thì `nhin_task` vẫn chạy và từ chối từng yêu cầu bằng `CAMERA_FAIL`, board vẫn nghe.

**Kiểm ảnh vừa chụp (chủ repo 09/12).** Ngay sau `detect`, `svc_vision` chấm chính khung RGB888 384 × 512 vừa giải cho
`detect`: không giải thêm, không thêm PSRAM, chỉ ba dòng độ sáng ở vùng nhớ người gọi cấp. Bộ chấm thuần ở `svc_vision/quality.h`
(có test máy tính, như `drv_gps/place.h`), bản soi gương `srpipe.tasks.detect.postproc.quality` khớp từng số nguyên, bộ vàng
`contracts/golden/photo_quality/` có đối chứng âm. Số đo, mọi phép là số nguyên nên hai bên ra cùng một số:
- độ sáng Y = (77 R + 150 G + 29 B + 128) >> 8 của từng điểm; `brightness` là trung bình làm tròn, `brightPermille` là phần nghìn
  số điểm có Y từ `quality.bright_level` trở lên;
- độ nét `sharpness` là phương sai của Laplacian 4 lân cận trên Y ở các điểm trong (bỏ viền một điểm), lấy phần nguyên của
  (m Σ L² − (Σ L)²) / m²;
- khi `detect` chạy: khung lớn nhất theo diện tích (bằng nhau thì khung đầu), `mainPermille` là phần nghìn diện tích ảnh nó phủ.

Ảnh chưa đạt khi có ít nhất một lý do, theo thứ tự này: `DARK` (`brightness` dưới `quality.dark_mean_max`), `BRIGHT`
(`brightPermille` trên `quality.bright_share_max_permille`), `BLURRY` (`sharpness` dưới `quality.sharp_min`, chỉ khi không `DARK`: ảnh tối
nào cũng ít chi tiết), `NOTHING` (`detect` chạy mà không ra khung nào), `SMALL` (khung lớn nhất phủ dưới
`quality.small_area_min_permille`: vật quá xa), `CUT` (khung lớn nhất chạm mép, cách biên không quá `quality.edge_px`, mà phủ dưới
`quality.cut_area_max_permille`: vật nằm dở ngoài ảnh; vật phủ gần kín ảnh thì chạm mép là đúng). Ba luật theo `detect` bật cho mọi
model (chủ repo 09/12: model sau này học theo hướng ấy). Ngưỡng ở mục `quality` của `vision.yaml`, đo trên ảnh thật của board
C. `esp_new_jpeg` là thư viện đóng, nhưng bước thu 1:5 của nó là lấy điểm gần nhất, không làm mịn: giải đủ khung trên máy tính
rồi lấy cứ 5 điểm một cho ra số của board, lệch dưới 3% trên các ảnh board chấm thật (`measurements/board_c.md` §4.32), nên ngưỡng
đặt trên số ấy cùng ảnh làm mờ, làm rung nhân tạo. Bản ghi mang cả thời gian chấm (`checkMs`), nên chi phí đo được trên mọi board
đang chạy.

Kết quả vào bản ghi, khoá `quality` (`quality.schema.json`: `ok`, `reasons`, các số đo). Giải JPEG hỏng thì không chấm, bản ghi không
có `quality`; `detect` hỏng thì chỉ chấm ba luật của ảnh. Ảnh chưa đạt vẫn gửi và lưu như mọi ảnh, board không tự chụp lại: người
dùng nói lại lệnh. Tiếng báo: ảnh chưa đạt thì `retake` (hai tiếng trầm) thay tiếng dài, ngay sau `detect`; câu nói như "ảnh tối quá,
chụp lại nhé" chờ phần câu nói của loa (E12). Chi phí trên board ghi ở `measurements/budget.md`.

**Bản ghi, thẻ và gửi bù (chủ repo 11/11).** Mỗi lần chụp, ở cả hai lệnh, là một mục trên thẻ và một bản ghi gửi lên: mất mạng
không mất gì, có mạng lại thì board gửi dần.
- Mỗi component một việc: `svc_capture` (L5, §4.5.4) nối một lần chụp của "chụp ảnh" hay "ghi nhật ký"; `svc_vision` chụp,
  `detect` và gửi; `svc_note` ghi lời ghi chú; `svc_outbox` (L4) giữ mục trên thẻ và gửi bù. `svc_vision_step` trả mọi yêu cầu chụp cho
  `nhin_task`, task gọi `svc_capture_keep` rồi `svc_vision_done`, nên `q_vision` đầy suốt lần chụp (§5.3). Tiếng báo như ở trên.
- Bản ghi là một đối tượng JSON bốn khoá: `capture` (lệnh, `seq`, cỡ, `sent` và `saved` của ảnh đầy đủ, lời ghi chú khi có, `uptimeMs`
  lúc chụp, `sentBoot` và `sentUptimeMs` lúc gửi, `late`), `detections` khi `detect` chạy, `quality` khi ảnh được chấm (trên), `sensors`
  là lần đọc mới nhất của `do_task` khi cảm biến bật, `place` lấy lúc bấm (`svc_sensors_reading_at`, §3.20; `main` cắm vào). Mỗi khoá đúng schema cùng tên; `record.schema.json` trỏ tới chúng bằng `$ref`, bộ sinh dùng lại
  struct và hàm JSON của schema được trỏ. `net_mqtt_print_record` in nó vào vùng JSON của `nhin_task`, không có đệm riêng; bản tệ nhất,
  32 khung, ~4,2 KB.
- Mục trên thẻ là `/sdcard/IMG/B<boot>/<seq>.*`: `JPG` ảnh đầy đủ, `JSN` bản ghi, `WAV` lời ghi chú khi là nhật ký. Dấu chờ là
  `/sdcard/IMG/PND/B<boot>_<seq>.PND`, file rỗng nghĩa là server chưa xác nhận; mọi dấu chung một thư mục nên tìm mục chỉ đọc một thư
  mục. `drv_sd_name` phải đặt tên bản sao cho `JSN` (lượt chạy cũ để lại cùng tên) thì mục ấy không có dấu, chỉ đi trực tiếp. Server
  vẽ khung lên ảnh đầy đủ (x' = 5x).
- Có mạng: khung, ảnh đầy đủ, lời ghi chú đi như trên, rồi `up/record`. Server lưu đủ các phần bản ghi khai (ảnh khi `imageBytes`
  lớn hơn 0, lời ghi chú khi `noteBytes` lớn hơn 0) thì gửi `down/ack` {`boot`, `captureSeq`}; `net_mqtt` đưa nó vào `q_ack`, `svc_outbox`
  xoá dấu, các file của mục còn lại làm bản lưu tới khi thẻ gần đầy (dưới đây). Host của repo làm phần server ấy; server khác phải gửi ack như vậy, không thì mục được gửi lại mãi.
- Mất mạng hay gửi hỏng giữa chừng: dấu còn. Khi MQTT nối và `nhin_task` rảnh, không lệnh ảnh, không xem trực tiếp, `svc_outbox` gửi từ
  thẻ mục cũ nhất còn dấu: `JPG` theo khúc cờ `full` và `late`, `WAV` cờ `late`, rồi bản ghi đọc lại từ `JSN` với `late: true`,
  `sentBoot` và `sentUptimeMs` mới. Phần nào bản ghi khai mà thẻ không còn, hay khác cỡ, thì bản ghi gửi bù khai cỡ 0, để server không
  chờ mãi; `JSN` hỏng hay mất thì bỏ dấu. Mỗi bước một khúc 16 KB; giữa hai bước `svc_vision_step` chỉ xem `q_vision` `outbox.step_wait_ms`, nên lệnh ảnh mới
  vẫn được phục vụ ngay, và gửi bù không bao giờ chen giữa một lần chụp vì cả hai cùng ở `nhin_task`. Gửi hết một lượt mà còn mục chưa có
  ack thì chờ `outbox.retry_s` rồi gửi lại; host nhận trùng thì ghi đè cùng nội dung và ack lại. Hộp thư esp-mqtt quá 128 KB thì
  khúc gửi bù không vào, bước sau thử lại. Khúc trực tiếp thì chờ: hộp thư quá 128 KB, hay hết PSRAM vì các khúc trước còn nằm
  trong đó, thì đợi broker lấy bớt một khúc rồi thử lại, tối đa 10 giây. Lần chụp vừa xong mà đường trực tiếp vẫn bỏ lại một phần
  (ảnh, ghi chú hay bản ghi) thì `svc_capture` giục lượt gửi bù bắt đầu sau `outbox.again_s`, không chờ hết `outbox.retry_s`
  (`board_c.md` §4.37).
- Tìm mục: đọc `IMG/PND/` mỗi lần MQTT nối và mỗi lượt gửi lại, giữ trong RAM tối đa `outbox.batch` mục cũ nhất.
- Giờ chụp: `capture` mang `boot` và `uptimeMs` lúc chụp, `sentBoot` và `sentUptimeMs` lúc gửi, và `utcMs` khi board đã có giờ
  thật (đoạn "Giờ thật" dưới đây). `svc_capture` đổi `uptimeMs` ra `utcMs` qua `sys_time` lúc chụp. Mục chụp trước lúc có giờ: lần
  đầu lượt khởi động có giờ, `svc_outbox` điền `utcMs` vào `JSN` của mọi mục của lượt ấy còn thiếu, mỗi bước một mục, và đặt ngày
  giờ các file của mục bằng giờ chụp; gửi bù về sau, kể cả ở lượt khác, mang `utcMs` ấy. Host lấy giờ chụp từ `utcMs` khi có
  (`capturedFrom` `board`); không có mà cùng lượt thì giờ nhận − (`sentUptimeMs` − `uptimeMs`) (`received`); khác lượt thì
  `capturedUtc` rỗng, `capturedFrom` `unknown`: lượt ấy không bao giờ có giờ, trường hợp chủ repo chấp nhận 03/12. `api` đi thêm một bước (§10.5 `Capture`): lần chụp cùng lượt có giờ cho giờ cả lượt, không có thì lượt ấy chỉ được xếp thứ tự.
- Không có thẻ: không có mục, chỉ đường trực tiếp.
- Thẻ gần đầy (chủ repo 07/12): `svc_outbox` đo chỗ trống bằng `drv_sd_space` ở bước đầu và sau mỗi mục mới giữ lại. Còn
  dưới `outbox.card_free_min_pct` dung lượng thẻ thì mỗi bước rảnh nó xoá trọn một mục cũ nhất đã được ack (không còn dấu
  chờ), mục nào cũng vậy: ảnh, nhật ký hay mẫu thu của trang board (§10.7): lượt khởi động số nhỏ trước, trong một lượt `seq` nhỏ trước, mọi file mang tên `<seq>` của mục ấy, rồi thư mục lượt khi
  đã trống; dừng khi trống lại `outbox.card_free_target_pct`. Mục còn dấu chờ không bao giờ bị xoá: thẻ đầy toàn mục chưa gửi
  thì lời ghi hỏng và mục chỉ đi trực tiếp; một lượt dọn hết mục để xoá mà chưa đủ chỗ thì chờ `outbox.retry_s` mới dò lại.
  Chỉ chạm `IMG/B<lượt>/`, không chạm file nào khác trên thẻ. `drv_sd` chỉ đo chỗ và xoá file; biết mục nào đã gửi là việc
  của `svc_outbox`. Xoá lần chụp trên hệ web (§10.6) không chạm thẻ.
- Sức khoẻ thẻ về máy chủ (chủ repo 07/12): `svc_outbox` giữ bản đo mới nhất (thẻ có gắn không, dung lượng, chỗ trống, số dấu
  chờ, số mục đã dọn từ lúc khởi động) dưới một spinlock, `drv_sd` đếm lần ghi, nối, vá file hỏng khi có thẻ; `gui_task` chép
  cả hai vào khối `sd` của `heartbeat` mà không chạm thẻ. Số dấu chờ đếm lại ở mỗi lần đọc `IMG/PND/`, cộng khi giữ một mục,
  trừ khi xoá một dấu.
- Số ở `vision.yaml` mục `outbox`. Host lưu bản ghi thành `<stem>_record.json` cùng tên các file của mục.

**Ghi nhật ký.** "ghi nhật ký" (id `ghi_nhat_ki` của bộ lệnh, ghi ở `vision.yaml`; host gửi `CAPTURE` với `JOURNAL`) gom một mục nhật ký: lời ghi chú,
ảnh đầy đủ, khung của `detect` và số đo cảm biến. Số của lời ghi chú nằm ở `vision.yaml` mục `note`, khai bằng giây và quy ra hop lúc khởi tạo.
`svc_capture` nối lời ghi chú của `svc_note` với ảnh của `svc_vision` thành một mục. Lời ghi chú và ảnh chạy cùng lúc ở hai task của
nhân 0 (chủ repo 11/11): `ghi_task` ghi lời ra thẻ trong lúc `nhin_task` chụp, nên ảnh là cảnh lúc ra lệnh, không phải lúc nói xong,
và cả mục xong sớm hơn chừng thời gian chụp. Hai task theo hai nhịp khác nhau, hop của `sb_note` và khung của camera (§5.5 luật 1). Tiếng thì vẫn thu liên tục ở nhân 1 (`thu_task`, `sach_task`); cả hai
task này chờ thẻ và mạng nên không lên nhân 1 (§5.1). Việc hai bên cùng cần nằm ở
tầng dưới: khuôn khúc của `up/image` và `up/note` cùng crc32 ở `net_mqtt_publish_chunks`, với một đệm khúc ở PSRAM chỉ `nhin_task` dùng;
luật đặt tên file trên thẻ, kể cả hậu tố khi tên đã có, ở `drv_sd_name`; thẻ dùng chung qua khoá `m_sd` của `drv_sd`, giữ trong một lời
gọi file. Đèn GPIO 42 sáng khi còn một bên giữ: camera lúc chụp, `svc_note` lúc ghi (§7.5).
1. Sau hai tiếng bíp nhận lệnh, `svc_capture` gửi `seq` vào `q_note` rồi chụp ngay. `ghi_task` nhận, `svc_note` bật cờ `APP_BIT_NOTE_ON`
   và giữ đèn. Chừng nào cờ bật, `nhan_task` chép mỗi hop âm đã lọc cùng cờ lời vào `sb_note` với timeout 0 và không đưa hop ấy vào
   `svc_listen`. Cờ lời là cờ mạng `vad` khi `svc_listen` cắt câu bằng mạng, không thì cờ GMM (§3.10). Bộ nghe thấy một khoảng hở `seq` và đặt lại như mọi khoảng hở (§5.3), nên lời ghi chú không đánh thức hay thành lệnh.
   Báo hop điếc thì không đủ: `wake` vẫn chạy trên hop điếc, và đã thức giữa một lời ghi chú (`measurements/board_c.md` §4.9).
   Trừ lúc đăng ký giọng (§10.18): khi `svc_listen` đang đăng ký, hop vào cả `sb_note` lẫn `svc_listen`, để câu lệnh người ấy đọc vừa
   thành mẫu vừa thành lệnh chip giữ; lúc ấy không có lượt nhật ký nào, và lệnh nghe được chỉ thành mẫu giọng, không được thi hành.
2. `svc_note` lấy hop từ `sb_note`, ghi thành `/sdcard/IMG/B<boot>/<seq>.WAV` (PCM 16 kHz, một kênh, 16 bit) theo khối 8 KB, header WAV vá
   cỡ lúc xong. Đoạn ghi dừng khi người nói im `note.end_silence_s` sau tiếng nói đầu, khi chưa ai nói sau `note.start_s`, hay khi đủ
   `note.max_s`. Hop điếc, tức lúc loa đang phát tiếng bíp của chính nó, không vào file và không tính là nói hay im: khử vang
   để lại tiếng bíp nghe rõ trên nền im (`measurements/board_c.md` §4.9), còn board biết đúng hop nào là của nó. Độ dài lời
   ghi chú là độ dài file. Xong thì `ghi_task` phát một tiếng ngắn,
   lúc ấy, dù ảnh còn đang chụp, và gửi kết quả vào `q_note_done`.
3. Cùng lúc, `svc_capture` gọi `svc_vision_shoot` như "chụp ảnh": một ảnh đầy đủ và `detect` trên nó, không tiếng giữa chừng.
   Lượt `detect` chạy với ưu tiên trên `nhan_task` ~2 s: `nhan_task` thôi chép, `q_clean` (3 s) giữ hop, rồi chép bù vào `sb_note`. Lượt ghi ảnh
   đầy đủ lên thẻ (~0,8 s) giữ `m_sd`; `ghi_task` chờ, `sb_note` (3 s) đỡ. Đầy thì hop bị bỏ và hiện ở `noteDropped`.
4. Ảnh xong, `svc_capture` chờ `q_note_done`, tới `note.max_s` cộng 10 s. Rồi `svc_note_send` đọc lại `.WAV` từ thẻ và gửi `up/note` theo
   khúc của `vision.yaml` cùng `seq`, ở `nhin_task` vì đệm khúc chỉ của task ấy; rồi bản ghi, như mọi lần chụp, mang thêm độ dài, cỡ và
   `saved` của lời ghi chú.
5. Tiếng cuối: dài khi lời ghi chú và ảnh đầy đủ tới được ít nhất một nơi, trầm nếu không.

Không có thẻ thì không có lời ghi chú (`noteSaved: false`, cỡ 0) và không có mục: 30 s là 960 KB, không giữ được trong PSRAM. Host lưu
`<stem>.wav` và `<stem>_record.json`.
Lời ghi chú là tiếng người, dữ liệu cá nhân (§1.4): chỉ nằm ở thẻ và data root, không bao giờ vào git. `make journal` gửi `CAPTURE`
với `JOURNAL` như `make photo`, rồi chờ đủ hai ảnh, khung, lời ghi chú và bản ghi, thêm `note.max_s` vào hạn chờ.

**Thu mẫu qua board** (§10.7, E16-T13, E16-T27). Người thu bấm **Thu** trên trang của board: `svc_web` đẩy yêu cầu
`SAMPLE`, kèm `seconds` của việc thu và `takeId` của ô, vào `q_vision` với timeout 0; hàng đầy (đang chụp hay đang thu)
thì trang nhận `VISION_BUSY`. Mẫu đi đúng đường của một mục nhật ký không ảnh, nên thẻ, gửi bù và ack không có code riêng:
1. `svc_vision_step` trả yêu cầu `SAMPLE` cho `nhin_task` cả khi camera hỏng: mẫu không cần camera. `svc_capture` phát hai
   tiếng ngắn, nghe xong thì đọc, rồi gửi yêu cầu loại mẫu vào `q_note`. `ghi_task` ghi như lời ghi chú vào
   `IMG/B<boot>/<seq>.WAV`, chỉ khác luật dừng: mẫu chạy tới khi trang bấm **Dừng** (bit `NOTE_STOP` của `eg_system`,
   `ghi_task` xoá nó lúc bắt đầu mỗi lần ghi) hay đủ `seconds`, không dừng theo VAD.
2. Rồi như mục nhật ký: `svc_note_send` gửi `up/note`, bản ghi `capture` có `mode` `SAMPLE`, `sampleId` là `takeId`,
   `imageBytes` 0 và cảm biến; `svc_outbox` giữ mục trên thẻ tới `down/ack` và gửi bù khi có mạng lại. Tiếng cuối dài khi
   mẫu tới được ít nhất một nơi, trầm nếu không. `svc_capture` báo `svc_web` mẫu đã giữ và đã gửi chưa qua `q_web`.
3. Không có thẻ hay ghi thẻ hỏng thì không có mẫu, như lời ghi chú: board gửi `ERROR SAMPLE_FAIL`, không có bản ghi, và
   trang nhận đúng mã ấy.

`WAV` trên thẻ còn lại làm bản lưu như mọi mục; nó là tiếng người (§1.4), như lời ghi chú.

**Đọc thẻ và phát thử qua console.** `sd ls <thư mục>` liệt kê tên, cỡ và giờ ghi cuối theo múi giờ của FAT, `sd cat <file>` in một file, để đọc `.JSN` mà không rút thẻ, `sd df` in dung lượng và chỗ trống của thẻ. `play <file>` phát một WAV PCM 16 kHz, một kênh, 16 bit trên thẻ ra loa qua `q_speak`, để đo khử vang trên tiếng nói (E10-T9). `noi_task` vẫn là người duy nhất ghi TX: `svc_speak` đọc file qua `drv_sd_read` mà `main` cắm vào khi có thẻ, nên không phụ thuộc `drv_sd`. Console và `noi_task` đi qua `m_sd` như hai task của nhật ký (§5.3). `cam shot PHOTO|JOURNAL` đưa một yêu cầu chụp vào `q_vision` như lệnh nói, `cam shot SAMPLE <giây>` một mẫu mã `console` mà `api` không giữ nhưng vẫn ack, để thử đường thẻ và gửi bù khi không có broker; nó dùng lại bảng đối số của `cam`, không lấy thêm RAM nội.

**Ngoại vi còn lại** gom ở `svc_sensors`: `dong_task` giữ bus I2C (IMU, ADC) và UART của GPS (§3.20), `do_task` đọc hồng ngoại,
chạy bộ lọc vị trí và đăng `up/sensors` khi đổi và mỗi 10 s. `sdkconfig.board_c` bật
`APP_SENSORS_ENABLE` để nhật ký có vị trí và chuyển động (chủ repo 11/11). RAM nội chúng lấy từng làm `detect` chậm đi 1,94 → 2,01 s
(`measurements/board_c.md` §7), trước khi dự trữ vùng mượn hạ xuống 2 KB; đo lại 🔬.

- GPS: `drv_gps`, UART1 chỉ RX ở GPIO 20, 9600 baud. Phân tích NMEA là phần thuần, có test trên máy tính: vị trí và tốc độ trên
  mặt đất (ô 7, knot, đổi ra cm/s) từ `RMC`, giờ và ngày UTC từ `RMC` (đoạn "Giờ thật" dưới đây), số vệ tinh dùng, HDOP và loại fix
  từ `GGA`, chế độ (ô 12 của `RMC`: `A` tự định, `D` vi sai, `E` ước đoán, `N` không có). Số vệ tinh thấy được là tổng của mọi hệ:
  module chạy cả GPS lẫn BeiDou, mỗi hệ một chuỗi `GSV` với tổng riêng, nên `drv_gps` giữ tổng mới nhất của từng hệ và cộng lại.
- Vị trí **chỉ từ GPS**: đường của board không có IMU, hay IMU hỏng. Board có IMU dùng §3.20 (chủ repo 07/12 đặt luật này cho
  mọi board, 09/12 đổi khi board đội trên mũ). Board đứng yên thì ghim đứng im, board được mang đi thì ghim theo kịp. Một `RMC` có cờ `A` mới tới là một bản, giữ khi `GGA` mới nhất có từ `gps.satellites_min` vệ tinh dùng và
  HDOP không quá `gps.hdop_e1_max`. Board ở một trong hai trạng thái (`drv_gps/place.h`, thuần, test máy tính; số ở mục `gps` của
  `sensing.yaml`; `svc_sensors` cấp bộ nhớ ở PSRAM):
  - **Đứng yên**, cũng là trạng thái lúc khởi động: mỗi `gps.minute_s` bản giữ thành một trung vị phút (từng trục vĩ, kinh); vị
    trí báo là trung vị từng trục của tối đa `gps.hold_s` / `gps.minute_s` trung vị phút gần nhất, còn khi chưa đủ một phút là
    trung vị của các bản đã giữ. Vị trí đổi mỗi phút một lần, đứng càng lâu càng chắc.
  - **Đang đi**: vị trí báo là bản giữ mới nhất, mỗi giây một bản.
  - Tốc độ để xét là trung vị tốc độ của chính module (ô 7 của `RMC`) qua `gps.moving_s` bản giữ gần nhất có tốc độ; chỗ chưa có
    bản nào tính là 0. Sang đang đi khi bản giữ mới nhất cách vị trí đang giữ quá `gps.moved_m` mà trung vị ấy từ
    `gps.moving_cm_s`, hay khi mọi bản giữ suốt `gps.moved_s` đều cách quá `gps.moved_m` (board bị dời chậm, hay module không
    báo tốc độ): tốc độ một mình không đủ, vì sát cửa sổ module báo trên 1 m/s cả khi vị trí chỉ trôi 6–14 m. Các trung vị cũ
    bỏ hết. Về đứng yên khi suốt `gps.still_s` trung vị ấy dưới `gps.moving_cm_s`, và trung vị vị trí bắt đầu lại từ đó.
  - Có vị trí khi bản giữ mới nhất chưa quá `gps.stale_s`, không thì `hasFix` false; trung vị đang giữ còn nguyên qua lúc mất vị trí.
  - `up/sensors` báo thêm `speedCmS` (tốc độ của `RMC` có cờ `A` mới nhất), `moving` (đang đi hay đứng yên, có khi có vị trí) và
    `stillS` (số giây từ lúc bắt đầu giữ, chỉ có khi đứng yên), và báo ngay khi trạng thái đổi. Firmware cũ không gửi `moving`,
    nên web chỉ hiện đứng yên hay đang đi khi có trường ấy. Lần chụp lấy số đo mới nhất của `svc_sensors`, đọc mỗi giây, nên
    ảnh chụp lúc đang đi mang đúng chỗ chụp.

  Số đo dẫn tới cách này (`measurements/board_c.md` §4.25), đứng yên sát cửa sổ: bản thô cách trung vị cả ngày xa nhất 150 m; chặn
  HDOP và số vệ tinh rồi lấy trung vị 300 s vẫn xa nhất 30,5 m và trôi 19 m trong 10 phút; trung vị từ lúc đặt xuống trên cùng vết
  xa nhất 8,9 m. Lúc đứng yên, bản giữ chưa lần nào ở ngoài 50 m quá ~30 s, nên `gps.moved_m` 50 m suốt `gps.moved_s` 60 s không
  báo dời nhầm trên vết ấy. Tốc độ module báo khi nằm yên sát cửa sổ thì ồn (`board_c.md` §4.29): 6 trên 44 bản từ 0,88 tới
  3,01 m/s, có đợt vị trí trôi ~14 m rồi quay lại với tốc độ 0,9–1 m/s; luật ba bản liền từ 0,8 m/s báo đang đi nhầm hai lần trong
  5,5 phút. Trung vị 10 bản với ngưỡng 1 m/s (dưới bước đi thường ~1,3 m/s) vẫn báo nhầm một lần trong 11 phút (§4.30): tốc độ
  trên 1 m/s phần lớn 10 giây mà bản thô chỉ cách chỗ giữ 6–14 m, và trung vị đã giữ 158 s bị bỏ. Nên tốc độ chỉ được tin khi
  board đã ra ngoài `gps.moved_m`: đi bộ thì sau ~40 s, đi chậm hơn 1 m/s thì sau ~1,5 phút 🔬. Board bị dời chưa tới
  `gps.moved_m` thì vị trí mới chỉ thắng sau nửa `gps.hold_s`. Anten chỉ thấy trời qua cửa sổ còn lệch cố định cỡ vài chục mét, trung
  bình lâu không bỏ được: muốn hết lệch ấy thì anten phải thấy trời. HDOP, số vệ tinh, loại fix và chế độ vẫn báo lên
  `up/sensors` như nghe được. Module chỉ nối RX nên không đặt được chế độ lọc của chính nó. Có vị trí thì host ghi
  `<ảnh>_place.json` cạnh ảnh, từ `up/sensors` mới nhất.
- Hồng ngoại: `drv_ir`, GPIO 19, lọc rung vì đầu ra đổi mức dồn dập ở mili giây (`measurements/board_c.md`): ngắt đếm từng cạnh,
  và các cạnh cách nhau dưới `ir_release_ms` của `contracts/sensing.yaml` là một lần chạm. Bản đầu chỉ báo lên host, chưa tự
  kích chụp.
- I2C: `drv_i2c`, bus GPIO 1/2, mỗi thiết bị một file, mỗi file nhận dạng chip bằng thanh ghi lúc boot. Chỉ `dong_task` chạm bus.
  `mpu6500.h`: gia tốc và con quay qua FIFO của chip, `nav.imu.rate_hz` mẫu mỗi giây (§3.20); nhiệt độ đọc thanh ghi mỗi giây.
  `up/sensors` vẫn mang một mẫu gia tốc, con quay mới nhất trong khối `motion`. `ads1115.h`: bốn đầu vào so với đất, thang
  4,096 V, mỗi giây đọc một kênh nên một vòng là 4 s.
- Loa: bật `APP_SPEAKER_ENABLE`, `drv_audio` chạy TX. `svc_speak` phát bíp theo `contracts/tones.yaml`: một tiếng ngắn khi nghe từ
  đánh thức, hai tiếng ngắn khi nhận lệnh, một tiếng dài khi xong ảnh, hai tiếng trầm khi ảnh chưa đạt (Kiểm ảnh vừa chụp, trên),
một tiếng trầm khi không nghe ra lệnh hay ảnh lỗi. `thu_task`
  đẩy mỗi khối TX ngay sau mỗi khối RX, nên trễ TX → RX là hằng số, và khối ấy đi kèm khung như kênh tham chiếu của `aec` (§3.5). Từ lúc
  có TX, `bsp_board` không còn phải giữ GPIO 14 (§2.2). Micro nghe được tiếng của chính loa, và tiếng bíp sau từ đánh thức từng thành
  một câu bị `REJECT LOW_SCORE`. Vì thế từ lúc tham chiếu có tiếng tới `tones.deaf_tail_ms` sau hết tiếng, `svc_front` tắt cờ `vad` và gắn
  `SVC_FRONT_FLAG_DEAF` lên khung: phần ấy gồm trễ TX, tiếng vọng và hangover của `vad`. Bước điếc là bước `vad` không phán được, không phải
  bước im lặng: tiếng bíp dài hơn `utterance.gap_s` mà tính là im lặng thì câu đang nói bị chốt ngay giữa chừng (§5.4).

**Giờ thật** lấy từ hai nguồn, GPS và host (chủ repo 03/12); không SNTP. Board không có pin RTC, và không gắn thêm (chủ repo
03/12): mất nguồn là mất giờ, bật lại thì có giờ khi nguồn đầu tiên tới; chưa có giờ thì mọi thứ chạy như trước, chỉ thiếu
`utcMs`. Một lượt khởi động không nghe được GPS lẫn broker thì ảnh của nó không rõ giờ: trường hợp chấp nhận.
- Một câu `RMC` cho giờ khi ô giờ và ô ngày đủ chữ số, đúng khoảng (giờ dưới 24, ngày có trong tháng), và năm từ `clock.year_min`
  của `vision.yaml` trở đi: năm sớm hơn là ngày mặc định của module chưa nghe vệ tinh. Không đòi cờ `A`, vì module có thể có giờ
  trước khi có vị trí 🔬.
- GPS: `dong_task` rút UART mỗi `nav.imu.drain_ms` (§3.20), nên câu nào cũng được gắn giờ trong vòng một nhịp ấy. Với nhịp 1 s
  cũ, câu đã cũ từ 0 tới hơn 1 s, và cả một cửa sổ có thể toàn câu cũ 1 s (`measurements/board_c.md` §4.15). `drv_gps` đếm số byte nghe được sau câu `RMC` có giờ, nên câu
  ấy tới lúc đọc trừ số byte × 1,04 ms (9 600 baud, 10 bit một byte). Ứng viên độ lệch là giờ UTC của câu trừ lúc nó tới trên
  `esp_timer`; module gửi `RMC` sau đầu giây, nên ứng viên không lớn hơn độ lệch thật. Không có chân PPS: chỉ có GPS thì giờ board
  chậm hơn UTC đúng độ trễ gửi `RMC` của module 🔬.
- Host: `SET_TIME` của `down/cmd` mang `utcMs`, giờ host lúc gửi. `live.py` gửi khi board báo `ONLINE` và mỗi `clock.window_s`
  cho mỗi board đang online. `dieu_task` lấy lúc nhận lệnh trên `esp_timer`; ứng viên là `utcMs` trừ lúc nhận, cũng không lớn
  hơn độ lệch thật, vì trễ mạng và hàng đợi chỉ làm nó nhỏ đi. Có broker thì giờ board lệch giờ host cỡ trễ mạng.
- `sys_time` nhận ứng viên của hai nguồn như nhau: ứng viên đầu ngay, rồi mỗi `clock.window_s` ứng viên lớn nhất của khoảng
  ấy, nên trễ không kéo giờ lùi, còn thạch anh trôi thì được bám. Nguồn thôi gửi thì độ lệch đứng yên. Hai task đưa ứng viên:
  sau `settimeofday` task kiểm lại độ lệch, đổi rồi thì đặt lại, nên giờ hệ thống không giữ độ lệch cũ.
- Mỗi lần nhận độ lệch, `sys_time` gọi `settimeofday`, nên FAT ghi ngày giờ file đúng. Ngày giờ file là giờ địa phương theo
  `device/tz` của NVS, vắng thì `clock.tz` của `vision.yaml`; mọi giờ trong JSON là UTC.
- `up/sensors` mang `utcMs`, giờ board lúc đọc, khi đã có giờ, và đăng ngay lần đầu có.

### 3.20 Định vị cam mũ: GPS và IMU

Board C đội trên mũ, theo người đi bộ, đứng chụp, chạy hay ngồi xe (chủ repo 09/12). Việc của mục này: mỗi lần chụp mang vị
trí đúng nhất có thể kèm độ chắc; board báo vị trí sống; đường đã đi giữ được cả lúc không có mạng. Board có MPU-6500 thì
vị trí ghép GPS với IMU theo mục này. Board không có IMU, hay IMU hỏng giữa chừng, thì đi đường chỉ dùng GPS của §3.19
(`drv_gps/place.h`). Vì vậy board nào có GPS cũng có vị trí, và quyết định "chỉ từ GPS" ngày 07/12 chỉ còn là đường dự phòng
ấy.

**Giới hạn phần cứng.**
- MPU-6500 có sáu trục, không có la bàn. Hướng tuyệt đối chỉ đến từ hướng đi GPS lúc đang đi. Đứng yên lâu thì hướng trôi theo
  phần sai lệch con quay còn lại.
- GPS báo một lần mỗi giây. Module chỉ nối RX nên không đặt được nhịp hay chế độ của nó, và không có chân PPS.
- Độ đúng tuyệt đối do anten quyết định: anten đặt trên đỉnh mũ, thấy trời. IMU không bỏ được lệch do sóng dội.
- La bàn hay GPS hai băng tần có TX (5–10 lần mỗi giây) sau này vào cùng bộ lọc như một phép đo thêm; chưa làm.

**Đọc IMU và GPS.**
- Cấu hình MPU-6500 (`drv_i2c/mpu6500.h`): `nav.imu.rate_hz` mẫu mỗi giây, lọc thấp `nav.imu.lowpass_hz` cho cả hai cảm
  biến, gia tốc ±`nav.imu.accel_range_g`, con quay ±`nav.imu.gyro_range_dps`.
- FIFO của chip giữ gia tốc và con quay, 12 B mỗi mẫu. FIFO đầy thì chip thôi ghi, không đè, nên mẫu không lệch khung. Cỡ FIFO
  tính là 512 B, mức thấp nhất của họ chip này 🔬, đủ chừng 0,4 s.
- Task riêng `dong_task` (`svc_sensors`, §5.2) rút FIFO mỗi `nav.imu.drain_ms`. Task ở ưu tiên trên lượt `detect`, nên cả lúc
  `detect` chiếm nhân 0 FIFO vẫn không tràn.
- Gắn giờ: mẫu cuối của một lần rút lấy lúc rút, các mẫu trước lùi theo chu kỳ ước lượng. Chu kỳ thật của chip lệch danh định
  vài phần trăm, nên chu kỳ ước bằng số mẫu chia thời gian giữa các lần rút, lọc chậm.
- Mẫu đẩy vào `sb_imu` với timeout 0; đầy thì bỏ và đếm.
- FIFO tràn thì đặt lại FIFO, đếm, và gửi một dấu khe: phần sau hiểu khoảng ấy là mất dữ liệu.
- I2C lỗi liền `nav.imu.fail_s` thì IMU tính là hỏng cho tới lần đọc được tiếp theo.
- `dong_task` là task duy nhất chạm bus I2C: ADS1x15 cũng sang đây, mỗi giây một bước như cũ.
- `dong_task` cũng rút UART của GPS mỗi vòng. Đệm UART chỉ đỡ ~1 s ở 9600 baud, mà một lượt `detect` giữ nhân 0 ~2 s, nên
  một task ưu tiên thấp đọc UART sẽ mất bản GPS đúng lúc chụp. Nó cắt từng câu NMEA, gắn lúc câu ấy hết (lúc rút trừ số
  byte nghe sau câu × 1,04 ms), và đẩy câu vào `sb_imu` cùng các lô IMU theo đúng thứ tự nghe. `do_task` mới phân tích câu.

**Tư thế (`dsp_nav/attitude`).**
- Bộ lọc Mahony trên quaternion đưa khung board về khung ngang: tích phân con quay đã trừ sai lệch, sửa bằng gia tốc kế khi độ
  lớn gia tốc cách 1 g dưới `nav.att.accel_trust_mg`. Hệ số sửa lớn khi yên, nhỏ khi đi, để dao động của bước chân tự triệt.
- **Yên** khi suốt `nav.att.still_s`, trên cửa sổ `nav.att.still_window_ms`, độ dao động của con quay dưới
  `nav.att.still_gyro_sd_dps`, độ dao động độ lớn gia tốc dưới `nav.att.still_mg`, và con quay chưa trừ sai lệch dưới
  `nav.att.bias_max_dps`. Xét dao động chứ không xét độ lớn: sai lệch của chính chip (~4 °/s, `measurements/board_c.md`
  §4.33) là phần không đổi, xét độ lớn thì chưa học sai lệch sẽ không bao giờ thấy yên. Ngưỡng là của mặt bàn, không của
  đầu người: lúc vừa yên, sai lệch ba trục lấy ngay trung bình của cửa sổ ấy, rồi bám bằng trung bình trượt (hằng số thời gian
  `nav.att.bias_tau_s`), nên trôi
  theo nhiệt độ được bám. Ngoài lúc yên chỉ còn tích phân chậm của Mahony, và EKF học phần sai lệch quanh trục đứng từ
  hướng đi GPS (bψ).
- Mỗi mẫu cho ra:
  - hướng trọng lực trong khung board;
  - gia tốc đứng đã trừ 1 g;
  - độ xoay quanh trục đứng;
  - cờ yên;
  - cờ bão hoà: một trục chạm giới hạn, nên mẫu ấy không sửa tư thế, không vào đếm bước;
  - cờ con quay bị cắt: phần xoay quá giới hạn mất, nên EKF nới độ chắc của hướng `nav.fuse.clip_yaw_deg` mỗi mẫu như thế.
- Không có NVS: sai lệch con quay học lại sau mỗi lần khởi động. Đo thời gian hội tụ trên board rồi mới quyết có lưu hay không.
- Sau một khe mẫu (FIFO tràn), độ yên phải thấy lại từ đầu. IMU về sau khi mất thì tư thế cân lại theo trọng lực, giữ sai lệch
  đã học.
- Góc máy ảnh: trục quang và hướng "trên" của ảnh trong khung board là `nav.camera.axis`, `nav.camera.up`.
  - Cúi/ngửa: góc của trục quang so với mặt ngang.
  - Nghiêng: góc của "trên" của ảnh so với phương thẳng đứng, quanh trục quang.
  - Hướng chụp: hướng của trục quang chiếu lên mặt ngang. Chỉ báo khi cúi/ngửa trong `nav.camera.pitch_max_deg` và độ chắc của
    hướng dưới `nav.camera.azimuth_sigma_max_deg`.

**Bước chân và trạng thái chuyển động (`dsp_nav/steps`).**
- Tín hiệu là gia tốc đứng qua lọc dải `nav.steps.band_low_hz`–`nav.steps.band_high_hz`.
- Một bước:
  - một đỉnh vượt max(`nav.steps.peak_min_mg`, `nav.steps.peak_share` × biên độ đỉnh gần đây), có đáy theo sau;
  - cách bước trước từ `nav.steps.interval_min_ms` tới `nav.steps.interval_max_ms`;
  - mẫu bão hoà không làm đỉnh;
  - gật hay quay đầu làm con quay ngang lớn so với gia tốc đứng: tỉ số trên `nav.steps.nod_max` thì không là bước;
  - rung của máy hay của đường: trung bình bình phương sai phân bậc hai của gia tốc đứng trên `nav.steps.rough_max_mg` thì không là
    bước. Sai phân bậc hai gần như bỏ dao động chậm của bước chân (đi bộ ~4 mg, chạy ~60 mg) mà giữ rung máy (xe máy ~300 mg) 🔬.
- Nhịp đi được nhận khi có `nav.steps.confirm` bước liền với khoảng cách đều (hệ số biến thiên dưới `nav.steps.cv_max`). Các
  bước trước lúc nhận được tính bù, nên mấy bước đầu không mất.
- Sau một khe mẫu, bộ lọc dải bắt đầu lại từ mẫu kế. Nhịp đi còn sống qua khe (khe ngắn hơn hai bước của chính nó) được bù số
  bước nhịp ấy suy ra trong khe.
- Độ dài một bước: s × (`nav.steps.len_base_cm` + `nav.steps.len_per_hz_cm` × nhịp). s là hệ số riêng của người đội, bộ lọc học
  từ GPS, giới hạn trong `nav.steps.scale_min`–`nav.steps.scale_max`.
- Trạng thái, mỗi lần đổi qua trễ chuyển của chính nó:
  - `WALK`: có nhịp đi, nhịp dưới `nav.motion.run_hz`. `RUN`: có nhịp đi, nhịp từ ngưỡng ấy.
  - `RIDE` (xe máy, xe đạp, ô tô): không bước nào suốt `nav.motion.ride_s`, mà GPS có trung vị tốc độ từ `nav.motion.ride_cm_s`
    suốt cửa sổ ấy, quãng dời trong cửa sổ từ `nav.motion.ride_share` × tốc độ × thời gian, và hướng đi GPS khớp hướng dời trong
    `nav.motion.ride_course_deg`. Cửa sổ không bước là để người vừa chạy bộ dừng lại, GPS còn báo nhanh vài giây, không thành
    `RIDE`.
    - Có nhịp mà tốc độ GPS chia nhịp vượt `nav.motion.stride_max_cm` cũng là `RIDE`: không ai bước dài thế, đó là rung của xe.
    - Hết `RIDE` khi có nhịp đi hợp tốc độ, hay khi tốc độ GPS đã dưới ngưỡng mà IMU yên (xe đỗ tắt máy, mũ đã bỏ xuống) hoặc
      dưới ngưỡng suốt `nav.motion.ride_end_s`. Không có bản GPS nào là hầm, không phải dừng: `RIDE` đi tiếp theo tốc độ của nó.
    - Trôi do sóng dội sát cửa sổ (tới 3 m/s, dời ~14 m, §3.19) không qua được cả ba điều kiện cùng lúc.
  - `STILL`: không có nhịp và IMU yên: mũ đặt xuống, hay người đứng thật im.
  - `STAND`: không có nhịp từ `nav.motion.stand_s`, IMU không yên: đứng làm việc, quay đầu, ngồi xe đang dừng nổ máy.
  - `MOVE`: chưa đủ `RIDE`, không có bước nào suốt `nav.motion.move_s`, IMU không yên, và trong cửa sổ ấy:
    - mỗi bản GPS từ `nav.motion.move_cm_s`, hướng đi hai bản liền nhau lệch nhau trong `nav.motion.ride_course_deg`;
    - trung vị hai đầu của các bản cách nhau quá `nav.motion.move_m`, và từ `nav.motion.ride_share` × trung vị tốc độ × khoảng
      giữa hai trung vị;
    - hướng đi GPS khớp hướng dời trong `nav.motion.ride_course_deg`.

    Đó là bế mũ trên tay, đẩy xe, thang cuốn. Đã `MOVE` thì giữ khi `nav.fuse.velocity_fixes` bản cuối vẫn qua điều kiện đầu.
    Sát cửa sổ, tốc độ giả có lúc giữ một hướng vài giây và vị trí trôi theo, nhưng hướng của nó gãy giữa các bản liền nhau và
    quãng nó khai dài hơn quãng các bản đi được: không thành `MOVE`.

**Bộ lọc vị trí (`dsp_nav/fuse`).** EKF float32 trên mặt phẳng tiếp xúc Đông–Bắc. Gốc là bản GPS đầu tiên được nhận, và dời gốc
khi xa quá `nav.fuse.origin_km`; đổi vĩ, kinh ra mét bằng double, mỗi bản một lần. Trạng thái có 9 số:
- vị trí E, N;
- ψ: hướng của trục quang chiếu lên mặt ngang, theo chiều kim đồng hồ từ Bắc;
- δ: độ lệch đầu, bằng ψ trừ hướng đi;
- s: hệ số bước;
- v: tốc độ khi `RIDE` hay `MOVE`;
- bψ: sai lệch còn lại của con quay quanh trục đứng;
- bE, bN: lỗi chậm của GPS.

Mô hình theo trạng thái:
- Mỗi bước: vị trí dời s × L theo hướng ψ − δ, nhiễu theo độ dài (`nav.fuse.step_len_sigma_pct`) và theo hướng
  (`nav.fuse.step_dir_sigma_deg`).
- Mỗi lô 100 ms của IMU: ψ cộng độ xoay quanh trục đứng trừ bψ × thời gian; ψ và bψ đi ngẫu nhiên theo `nav.fuse.yaw_rw_dps`,
  `nav.fuse.yaw_bias_rw_dps`.
- Độ xoay của lô ấy vào cả δ: quay đầu nhìn rồi quay lại thì chỉ nằm ở δ. δ trở về 0 với hằng số thời gian
  `nav.fuse.head_tau_s`, độ lệch chuẩn dừng `nav.fuse.head_sigma_deg`, tức hướng đi theo dần hướng đầu: rẽ thật thì sau vài
  giây chuyển sang hướng đi. Lúc bắt đầu đi, δ về 0 với độ chắc rộng.
- Khe mẫu: ψ và δ cùng nới (`nav.fuse.gap_yaw_dps` × độ dài khe)², vì đầu có thể đã quay trong khe.
- `RIDE`: vị trí dời v × thời gian theo hướng ψ − δ; v đi ngẫu nhiên theo gia tốc `nav.fuse.ride_accel_cm_s2`.
- **Vận tốc GPS ổn định:** `nav.fuse.velocity_fixes` bản liền nhau trong chừng ấy giây, mỗi bản từ `nav.motion.move_cm_s`, hướng
  đi lệch hướng của bản mới nhất trong `nav.motion.ride_course_deg`. Vận tốc cũ hơn `nav.fuse.fused_s` thì bỏ.
- `MOVE`, `STAND` và lúc mất IMU: có vận tốc GPS ổn định thì vị trí dời theo nó, nhiễu `nav.fuse.speed_sigma_cm_s`. Mũ bế trên
  tay không nhìn về hướng đi, nên hướng là của GPS. Ở `STAND` đó là xe vừa chạy hay mũ vừa bế lên, chưa kịp thành `RIDE` hay
  `MOVE`: không dời theo thì quãng ấy bị coi là lỗi chậm của GPS.
- Không có vận tốc ổn định: `MOVE` và lúc mất IMU chỉ trôi rộng ra theo tốc độ GPS, không dưới `nav.fuse.move_speed_cm_s`, và
  bản GPS kéo vị trí về; `STAND` trôi rất chậm, `nav.fuse.stand_drift_cm_s`. `STILL`: vị trí đứng im, v = 0.
- **Mất IMU:** không mẫu nào suốt `nav.imu.fail_s` thì người gọi gọi `dsp_nav_imu_lost` mỗi nhịp thay cho mẫu. Hướng thành chưa
  biết tới hướng đi GPS kế; trạng thái vắng. IMU về thì tư thế cân lại, đếm bước bắt đầu lại, trạng thái là `STAND`.
- bE, bN là quá trình Gauss–Markov: hằng số thời gian `nav.fuse.gps_bias_tau_s`, độ lệch chuẩn `nav.fuse.gps_bias_sigma_cm` nhân
  căn hệ số lỗi chậm (dưới). Nhờ đó lỗi chậm của GPS (như trôi 19 m trong 10 phút, §3.19) không kéo vị trí đang đứng, và độ
  chắc báo ra không quá tự tin.

Phép đo, mỗi `RMC` cờ `A` qua cổng vệ tinh và HDOP của §3.19:
- **Vị trí:** đo (E + bE, N + bN). Nhiễu trắng = `nav.fuse.gps_white_cm` × HDOP, không dưới `nav.fuse.gps_white_min_cm`.
- **Hướng đi** (ô 8 của `RMC`): đo ψ − δ khi tốc độ GPS từ `nav.fuse.course_min_cm_s` và đang `WALK`, `RUN` hay `RIDE`. Độ lệch
  chuẩn bằng `nav.fuse.speed_sigma_cm_s` chia tốc độ, kẹp trong `nav.fuse.course_sigma_min_deg`–`nav.fuse.course_sigma_max_deg`.
- **Tốc độ:** `RIDE`, `MOVE` đo v; `WALK`, `RUN` đo s × L × nhịp, để s học dần.
- **Đứng:** `STILL` và `STAND` bỏ tốc độ và hướng của GPS, vì sát cửa sổ module báo tốc độ cả khi nằm im (§3.19).
- **Cổng:** mỗi phép đo qua cổng Mahalanobis: vị trí `nav.fuse.gate_chi2_e1` / 10, hướng đi, tốc độ và độ cao
  `nav.fuse.gate1_chi2_e1` / 10; vượt thì bỏ và đếm.
  - `nav.fuse.reinit_count` bản vị trí bị bỏ liền nhau trong `nav.fuse.reinit_s`, mà nằm gần nhau trong 3σ của GPS, thì vị trí
    đặt lại về trung bình của chúng và hiệp phương sai nới ra. Bộ lọc tự thoát khi chính nó sai, ví dụ ngồi tàu êm mà IMU tưởng
    là `STILL`.
  - Chưa là `RIDE` mà GPS đã báo tốc độ từ `nav.motion.ride_cm_s`, và IMU không yên, thì nhiễu quá trình nới theo tốc độ ấy. Lúc
    xe vừa chạy, bản GPS không bị coi là nhảy bậy.
  - Các bản bị bỏ liền nhau được xét như một đường thẳng tốc độ đều (đứng yên là tốc độ 0): nằm sát đường ấy trong 3σ thì vị trí
    đặt về cuối đường, và từ `nav.motion.ride_cm_s` trở lên thì tốc độ và hướng đi cũng lấy theo nó.

Thời gian và lịch sử:
- **Trễ cố định `nav.fuse.lag_ms`.** Bước, lô xoay, khe, bản GPS và lần đổi trạng thái xếp theo giờ của chúng, và chỉ vào bộ lọc
  khi cũ hơn trễ ấy:
  - `RMC` tới sau giờ đo của nó tới hơn 1 s;
  - nhịp đi chỉ được nhận ở bước thứ `nav.steps.confirm`, chậm nhất ~2,6 s sau bước đầu (đi chậm). Các bước bù phải vào bộ lọc
    trước những bản GPS cùng lúc, không thì quãng đã đi bị coi là lỗi chậm của GPS và dính lại cả chặng.
  - Giờ của một bản GPS là giờ UTC của nó đổi ra `esp_timer` qua độ lệch của `sys_time`. Chưa có giờ thì lấy lúc nghe trừ
    `nav.fuse.fix_latency_ms`.
  - Vị trí "bây giờ" là trạng thái trễ cộng các bước và lô xoay mới hơn, không sửa.
- **Lịch sử:** hai vòng `nav.fuse.history_s` giây, mỗi 100 ms một bản: của trạng thái trễ, và của vị trí "bây giờ".
  `dsp_nav_place_at` trả vị trí ở một lúc đã qua: từ vòng trễ khi lúc ấy đã qua trễ, không thì từ vòng "bây giờ".
- **Lần dừng:** một lần `STILL` hay `STAND` trên giờ trễ đóng lại bằng vị trí trễ ngay trước khi nó hết, vị trí đã gom mọi bản
  GPS của lần ấy. `dsp_nav_take_stop` trả từng lần dừng đã đóng (đầu, cuối, vị trí, độ chắc), mỗi lần một lần: đó là điểm
  đóng của vết đi (dưới).
- **Khởi đầu:** chưa có GPS thì chưa có vị trí; đếm bước, trạng thái và góc máy ảnh vẫn chạy. Bản GPS đầu đặt vị trí với độ
  chắc theo HDOP. ψ chưa biết (σ 180°) tới khi có hướng đi GPS. bψ bắt đầu từ 0 với σ `nav.fuse.yaw_bias_sigma0_dps`.
- **Mất GPS:**
  - đi bộ thì cộng bước, sai lớn dần theo quãng; `RIDE` thì giữ v, độ chắc nới nhanh;
  - độ chắc vượt `nav.fuse.lost_m`, hay mất GPS quá `nav.fuse.lost_s`, thì `hasFix` false.
- **Độ cao:** bộ lọc một chiều riêng trên độ cao `GGA` (ô 9).
  - Nhiễu quá trình theo trạng thái, tốc độ leo hay xuống `nav.fuse.climb_<trạng thái>_cm_s` (`STILL` bằng 0, mất IMU là
    `climb_lost_cm_s`); nhiễu đo bằng `nav.fuse.alt_sigma_factor_e1` / 10 lần nhiễu ngang.
  - Độ chắc báo ra là một độ lệch chuẩn (68 % của một chiều) của phương sai bộ lọc cộng một sàn: (`alt_sigma_factor_e1` / 10 ×
    `nav.fuse.accuracy_floor_cm` × HDOP)² × hệ số lỗi chậm. Như phần ngang, lỗi chậm của GPS theo phương đứng không trung bình đi
    được; thiếu sàn ấy board C đứng yên 2 phút đã báo ± 0,1 m (`measurements/board_c.md` §4.34).
- **Độ chắc báo ra:** bán kính 68% = 1,51 × căn trị riêng lớn nhất của hiệp phương sai vị trí cộng một sàn, đúng nghĩa
  "accuracy" của Android. Sàn bằng `nav.fuse.accuracy_floor_cm` × HDOP × căn hệ số lỗi chậm: lỗi chậm của GPS ở một chỗ đứng
  gần như không đổi, trung bình bao lâu cũng không bỏ được, nên không bộ lọc nào báo chắc hơn nó.
- **Nhiễu GPS tự cỡ:** trời thoáng và sát cửa sổ khác nhau cả chục lần, không đặt trước được.
  - Hệ số nhiễu: phương sai nhiễu trắng nhân với hệ số theo trung bình trượt của độ lệch chuẩn hoá (NIS) của các bản vị trí
    (`nav.fuse.nis_alpha`), kẹp trong `nav.fuse.nis_scale_min`–`nav.fuse.nis_scale_max`.
  - Tốc độ giả lúc nghỉ: module nằm trong sóng dội báo tốc độ cả khi đứng im, và lỗi chậm của nó lớn theo. Trung bình bình
    phương tốc độ GPS lúc nghỉ (`STILL`, `STAND` đã `nav.motion.stand_s` không bước, không có vận tốc ổn định), lấy căn, chia
    `nav.fuse.fake_speed_cm_s`, là một hệ số thứ hai. Lúc đi nó nhạt dần theo `nav.fuse.gps_bias_tau_s`.
  - Hệ số lỗi chậm, nhân phương sai của bE, bN và sàn của độ chắc, là hệ số lớn hơn trong hai, không quá `nav.fuse.nis_scale_max`.

**Hợp đồng của `dsp_nav`.**
- Thuần, như mọi `dsp_*` (§4.5.3): không FreeRTOS, không log, không cấp bộ nhớ. Người gọi cấp vùng làm việc
  `dsp_nav_workspace_bytes()`, 36 064 B trên ESP32-S3 (đo `sizeof`), `svc_sensors` để ở PSRAM. Phần lớn là hàng đợi 128 sự kiện
  chờ qua trễ (11 264 B; trễ 3 s chứa tối đa 30 nhịp, 16 bước, 4 bản GPS, 60 khe) và hai vòng lịch sử 101 bản (2 × 8 096 B).
- Không khung hàm nào quá 1 KB ngăn xếp (`-Werror=stack-usage=1024`, `FREERTOS.md` 5.2): bản sao trạng thái để phát lại vị trí
  bây giờ và ma trận nháp của phép cập nhật EKF nằm trong vùng làm việc. Chuỗi gọi sâu nhất là 2 768 B (`-fstack-usage`).
- Các hàm:
  - nạp: `dsp_nav_init`, `dsp_nav_feed_imu` (mẫu thô kèm giờ và dấu khe), `dsp_nav_feed_fix` (bản GPS kèm giờ đo),
    `dsp_nav_imu_lost` (mỗi nhịp khi mất IMU);
  - đọc: `dsp_nav_get` (vị trí bây giờ ở một lúc bất kỳ, phát lại các nhịp mới hơn trạng thái trễ), `dsp_nav_latest` (vị trí bây
    giờ của nhịp mới nhất, không phát lại), `dsp_nav_place_at`, `dsp_nav_take_stop` (lần dừng đã đóng, mỗi lần một lần);
  - `dsp_nav_finish`: cuối một nhật ký phát lại, dồn mọi sự kiện vào bộ lọc và đóng lần dừng còn mở.
- Python soi gương ở `ml/src/srpipe/dsp/nav/`, float32, vòng lặp viết như C (numba). Bản C khớp bản ấy trong ngưỡng của
  `contracts/golden/nav/tolerance.yaml`, và mọi quyết định rời rạc (bước, trạng thái, nhận hay bỏ bản GPS) phải khớp đúng.

**Ghép vào board (`svc_sensors`).**
- `do_task` đổi nhịp 1 s → `nav.tick_ms`. Mỗi nhịp nó rút `sb_imu` (lô IMU và câu NMEA), đọc hồng ngoại; mỗi `RMC` mới đưa cho
  cả `dsp_nav` lẫn `drv_gps/place`. Hai bộ lọc cùng chạy, nên IMU hỏng thì báo ngay theo đường GPS một mình.
- Có mẫu IMU trong `nav.imu.fail_s` gần nhất thì vị trí báo ra là của `dsp_nav`, không thì của `drv_gps/place`.
- Đường GPS một mình báo độ chắc của một bản GPS: `accuracyDm` = 1,51 × `nav.fuse.gps_white_cm` × HDOP. `drv_gps/place` không
  giữ hiệp phương sai, nên con số ấy chưa tính lỗi chậm và lạc quan hơn của `dsp_nav`.
- Mỗi nhịp `do_task` chép vị trí bây giờ mới nhất (`dsp_nav_latest`) vào `s_nav` (§5.3); `nhin_task` không chạm bộ lọc.
- `do_task` cộng thời gian nằm trong `dsp_nav` mỗi nhịp và mỗi 10 phút ghi log trung bình, lớn nhất một nhịp: số cho
  `measurements/budget.md`.
- `do_task` không chạm thẻ. Điểm của vết đi và khối của nhật ký thô qua `sb_trk` tới `vet_task`, task ghi thẻ: nó chờ `m_sd` tới
  10 s (lần giữ lâu nhất đo được 4,6 s, §5.3) mà bộ lọc không trễ theo. `sb_trk` đầy thì bỏ khối nhật ký thô trước, điểm vết sau,
  và đếm từng loại.
- `up/sensors` thêm khối `place` (`contracts/schema/sensors.schema.json`), khối `gps` giữ nguyên nghĩa:
  - `hasFix`, `latE7`, `lonE7`, `accuracyDm`;
  - `source`: `FUSED` khi bản GPS được nhận gần nhất chưa quá `nav.fuse.fused_s`, `STEPS` khi đang cộng bước không có GPS, `GPS`
    khi đi đường không IMU;
  - `motion` (sáu trạng thái trên, vắng khi không IMU), `steps` (từ lúc khởi động), `stillS`;
  - `courseDe1`, `courseAccDe1`: hướng đi khi biết;
  - `camera`: `pitchDe1`, `rollDe1`, cùng `azimuthDe1`, `azimuthAccDe1` khi biết;
  - `altDm`, `altAccDm`.
- Nhịp `up/sensors`: `report_s` của `sensing.yaml` lúc đứng, `nav.report_moving_s` lúc đi (`motion` là `WALK`, `RUN`, `RIDE`,
  `MOVE`; đường GPS một mình thì `gps.moving`), và khi trạng thái, nguồn, `hasFix`, hồng ngoại hay anten đổi. Lần báo vì đổi
  không sớm hơn `report_min_s` sau lần báo trước: thứ nhảy qua rồi về như cũ trong khoảng ấy (người đứng cạnh làm hồng ngoại
  bật tắt, `STILL` và `STAND` đổi qua lại trên bàn) không phải tin mới, và board C 0.1.19 báo gần mỗi giây vì chúng.
- Lần chụp:
  - lúc bấm, `svc_sensors_shutter` (`nhin_task`) giữ vị trí mới nhất của `s_nav` làm vị trí lúc bấm;
  - lúc bấm qua trễ `nav.fuse.lag_ms` mà bản ghi chưa dựng (nhật ký có lời ghi chú dài), `do_task` thay nó bằng
    `dsp_nav_place_at(lúc bấm)` của vòng trễ, đã gom các bản GPS sau lúc bấm. Ảnh chụp thường dựng bản ghi ~2 s sau, chưa qua trễ;
  - bản ghi lấy `svc_sensors_reading_at(lúc bấm)`: lần đọc mới nhất, `place` là vị trí lúc bấm ấy. Lời ghi chú dài bao lâu, vị trí
    vẫn là của lúc bấm, không phải lúc nói xong;
  - mất IMU lúc bấm thì `place` là của đường GPS một mình trong lần đọc ấy;
  - ảnh chụp lúc dừng được chốt lại sau bằng điểm đóng (dưới). `api` lấy `latE7`, `lonE7`, `placeAccuracyDm` của `Capture` từ
    `place` khi có, không thì từ `gps` như firmware cũ.

**Vết đi trên thẻ.** Board ghi `TRK/B<boot>/<n>.TRK`, nhị phân, khuôn ở `contracts/sensing.yaml` mục `nav.track`.
- Đầu file (magic, phiên bản, lượt chạy, số file, lúc mở), rồi các bản ghi nối nhau, mỗi bản ghi mở bằng đầu bản ghi của nhật
  ký thô (loại, cỡ).
- Bản ghi điểm: giờ `esp_timer` và giờ UTC (ms), vĩ, kinh, độ chắc, độ cao khi biết, trạng thái (chỉ số trong
  `nav.track.motions`, `motion_lost` khi mất IMU), nguồn vị trí, số bước, cờ đang đi. Điểm lấy từ lần đọc mỗi giây của `do_task`,
  cùng `place` với `up/sensors`, và chỉ khi `place.hasFix` và board đã có giờ: điểm không có giờ UTC không đặt được lên dòng
  thời gian.
- Lúc đi (cùng nghĩa "đi" của nhịp `up/sensors`): một điểm mỗi `nav.track.moving_s`. Lúc đứng: một điểm lúc bắt đầu, rồi mỗi
  `nav.track.still_s`.
- Bản ghi đóng một lần dừng, mỗi lần `dsp_nav_take_stop` trả một: lúc đầu và lúc cuối (UTC), vị trí và độ chắc của vị trí trễ
  ngay trước khi lần dừng hết, đã gom mọi bản GPS của lần ấy.
- `do_task` đẩy bản ghi qua `sb_trk` như nhật ký thô, `vet_task` ghi file và ghi xuống thẻ mỗi khi `sb_trk` lặng. Nhật ký thô chừa
  `nav.track.reserve_bytes` của `sb_trk` cho vết: `sb_trk` gần đầy thì khối nhật ký thô bị bỏ trước.
- Mỗi file dài nhất `nav.track.file_s`. Mở file thì đặt dấu `B<boot>_<n>.OPN` ở `nav.track.open`; đóng file thì dấu ấy thành dấu
  chờ gửi ở `nav.track.pending`. Mất điện thì file đang ghi không kịp đóng: lần đầu `vet_task` chạy sau khởi động, nó đổi mọi dấu
  `OPN` còn lại thành dấu chờ gửi, nên file của lần chạy trước hết ở chỗ nó dừng và đi như file đã đóng.
- `api` tách bản ghi vào bảng `TrackPoint`; bản ghi đóng lần dừng thành một dòng loại `STOP` có thêm `stillFrom`, `stillTo`. Khoá
  (`deviceId`, giờ, loại) nên gửi bù không nhân đôi. Trang board không vẽ bản đồ (chủ repo 05/12). Vết hiện thành **Hành trình**
  của 24 giờ gần nhất, mới trước: danh sách chặng đứng, đi bộ, chạy, đi xe, di chuyển không bước; mỗi chặng có giờ, thời lượng,
  quãng đường và số lần chụp.
  - Chặng là các điểm liền nhau cùng loại; điểm mất IMU là chặng đứng hay di chuyển theo cờ đang đi của nó. Chặng đứng trùng một
    dòng `STOP` lấy giờ và vị trí của dòng ấy.
  - Chặng đứng có link Google Maps tới chỗ đứng.
  - Chặng đi có link chỉ đường Google Maps qua tối đa `nav.track.link_points` điểm của chặng, chia đều.
  - Người xem bấm mới mở; trang không tải gì của dịch vụ ngoài.
- **Chốt vị trí ảnh chụp lúc đứng:** gặp dòng `STOP`, `api` đặt vị trí của mọi lần chụp của board có giờ chụp trong khoảng ấy về
  vị trí của dòng ấy, nếu độ chắc tốt hơn (hay lần chụp chưa có độ chắc). Lần chụp tới sau dòng `STOP` (gửi bù) được xét như thế
  lúc nhận. Ảnh chụp lúc dừng vì vậy mang vị trí trung bình của cả lần dừng.

**Gửi file trên thẻ.**
- `svc_outbox` gửi file như gửi ảnh: khúc nhị phân trên `up/file`, đầu khúc như khúc ảnh, `flags` mang loại file (`TRACK`,
  `NAV`); dấu chờ nằm trên thẻ tới khi `down/ack` mang `kind` và `fileSeq` của file ấy; mất mạng thì gửi bù.
- `api` giữ file ở bucket `boardfiles` và một dòng `BoardFile` (board, lượt chạy, số file, loại, cỡ, sha256). File `TRACK` thì tách
  điểm; file `NAV` để kỹ sư tải.

**Nhật ký thô (`NAV/B<boot>/<n>.NAV`)** để chỉnh và kiểm bộ lọc trên dữ liệu thật.
- Bật bằng lệnh `NAV_LOG` của `down/cmd`, kèm số giây (tới `nav.log.max_s`). Trên web, nút ở trang board cho nhân viên; ở máy,
  `make nav-log DEVICE=<id> MIN=<phút>`.
- Ghi:
  - từng lô IMU (số thô và lúc rút);
  - từng câu NMEA kèm lúc nghe;
  - lúc bấm chụp;
  - đầu ra của bộ lọc mỗi 100 ms, để so khi phát lại.
- Mỗi file 10 phút, gửi qua `up/file` loại `NAV`. `make nav-pull DEVICE=<id>` chép bucket `boardfiles` của board ấy về
  `raw/nav/<deviceId>/` dưới data root bằng `mc` của service `minio-init`, nên máy tính không giữ khoá MinIO.
- Vết vị trí là dữ liệu cá nhân như tiếng người (§1.4): không vào git.

**Kiểm thử.**
- `ml/src/srpipe/scenes/walk.py` dựng cảnh có đáp án: IMU 100 Hz trên đầu (dáng đi, dao động đầu, quay đầu, nhiễu và sai lệch đo
  được của MPU-6500 trên board C) và GPS 1 Hz (nhiễu trắng, lỗi chậm, nhảy, mất sóng, theo vết đo ở §3.19). Mỗi tình huống một
  cảnh:
  - đứng im 2 giờ; mũ đặt trên bàn; sát cửa sổ với tốc độ giả của module;
  - đi thẳng, đi vòng có góc vuông, dừng chụp 10–30 s mỗi 30–50 m;
  - vừa đi vừa quay đầu ±60°; gật đầu, nói chuyện lúc đứng; xoay tại chỗ;
  - đi chậm, đi nhanh, chạy, lên cầu thang;
  - mất GPS 30 s, 2 phút, 10 phút lúc đi, kèm bản xấu trước và sau;
  - xe máy có rung, dừng đèn đỏ, qua hầm; ô tô êm; xe đạp;
  - bế mũ trên tay;
  - khởi động lúc đang đi; khởi động trong nhà rồi ra ngoài;
  - không IMU, IMU đứt giữa chừng, FIFO tràn, va mạnh làm bão hoà.
- `ml/src/srpipe/metrics/nav.py` chấm chuỗi như `do_task` chạy nó (mẫu, khe, nhịp khi mất IMU, bản GPS lúc nghe):
  - sai số ngang (trung bình, 68%, 95%, lớn nhất);
  - ảnh lúc dừng: vị trí của bản ghi, thay bằng vị trí đóng của lần dừng khi chắc hơn như `api` làm, so với sai số của trung
    bình GPS cả lần dừng;
  - bảng nhầm trạng thái; số bước tới lúc nhận đi; độ trễ nhận dừng; độ trễ nhận `RIDE` từ lúc xe qua `nav.motion.ride_cm_s`;
  - số bước đếm trên xe; số bước tìm được so với số bước có IMU nghe;
  - sai thêm của mỗi lần mất GPS lúc đi, chia quãng đã đi trong lúc mất;
  - hướng máy ảnh khi khởi động lúc đang đi; độ bẻ vết khi quay đầu, so với chính cảnh ấy không quay đầu (cùng GPS, cùng nhiễu);
  - số lần báo đi nhầm: một trạng thái đi bắt đầu lúc người đang nghỉ (nhận dừng muộn không tính);
  - phần sai số nằm trong bán kính 68%, gộp mọi cảnh: một cảnh chỉ có vài lần rút lỗi chậm của GPS.
- Mức đạt trên cảnh nằm ở `nav.accept`, đều 🔬 tới khi đo thật. `make nav-scenes` chạy mọi cảnh, in từng mức đạt hay trượt:
  - cảnh nghỉ, kể cả đứng 2 giờ sát cửa sổ: `nav.accept.false_moves` lần báo đi nhầm;
  - ảnh lúc dừng, trung bình trên mọi ảnh: sai không quá trung bình sai của trung bình GPS các lần dừng cộng
    `nav.accept.photo_margin_cm`. Từng ảnh thì không bộ lọc nào bảo đảm được, vì lỗi chậm không tách khỏi vị trí;
  - nhận đi ở bước `nav.accept.start_steps`, nhận dừng trong `nav.accept.stop_s`;
  - quay đầu ±60° không bẻ vết quá `nav.accept.look_bend_cm`;
  - mất GPS từ `nav.accept.outage_s` lúc đi: sai thêm không quá `nav.accept.outage_drift_pct` quãng;
  - nhận `RIDE` trong `nav.accept.ride_s`, `nav.accept.ride_steps` bước trên xe;
  - `nav.accept.r68_min_pct`–`nav.accept.r68_max_pct` sai số nằm trong bán kính 68%, gộp từ `nav.accept.r68_min_s` giây;
  - khởi động lúc đang đi: hướng máy ảnh sai không quá `nav.accept.heading_deg` (p95) từ `nav.accept.heading_s`;
  - số bước lệch không quá `nav.accept.steps_pct`.
- Trên dữ liệu thật: lượt đi và lượt ngồi xe của chủ repo, nhật ký thô bật. Mốc so là vết điện thoại và các điểm dừng đánh dấu
  trên bản đồ. `ml/src/srpipe/scenes/navlog.py` phát lại và chấm như trên; số vào `measurements/board_c.md`.
- Board:
  - khối `nav` trong app parity;
  - chi phí CPU và RAM của `dsp_nav` vào `measurements/budget.md`;
  - `dong_task` đo tràn FIFO thật và cỡ FIFO thật;
  - lệnh console `imu pause <giây>` của `main` thôi rút FIFO chừng ấy giây như IMU hỏng (`0` rút lại): đường GPS một mình
    và lúc IMU về được kiểm trên board có IMU hàn chết, không phải rút dây (chủ repo 09/12).

Mọi số của mục này nằm ở `contracts/sensing.yaml` mục `nav`, sinh ra `gen_sensing.h`; `srpipe.dsp.nav` đọc thẳng file ấy.

### 3.21 Dấu câu, viết hoa và chỗ cắt của phụ đề

Chữ của service `asr` là chữ thường không dấu (§10.8). Câu phụ đề cần dấu để đọc được, cần viết hoa đầu câu và tên riêng, và cần
cắt ở chỗ một người làm phụ đề sẽ cắt. Một mạng trả lời cả ba trong một lượt. Nó chạy ở máy chủ, cạnh Zipformer trong service
`asr`, trên CPU; nó không lên board và không có hàng nào ở `models.lock.json`.

| | Chốt |
|---|---|
| Đầu vào | từ của cả lời, chữ thường, cửa sổ `window_words` từ gối nhau; mỗi từ tách thành mảnh WordPiece |
| Mạng | BERT tiếng Việt `FPTAI/vibert-base-cased` (12 lớp, 768, 38 168 mảnh); mảnh đầu của mỗi từ qua ba đầu ra |
| Đầu ra | mỗi từ: một dấu theo sau (không, `,`, `.`, `:`, `?`), một kiểu chữ (thường, hoa chữ đầu, hoa cả từ), và log-odds một người kết thúc câu phụ đề sau từ ấy |
| Khởi đầu | trọng số `dragonSwing/vibert-capu`, học trên văn viết của web; hai đầu dấu và kiểu chữ lấy các hàng tương ứng của đầu GECToR của nó |
| Dữ liệu của dấu, kiểu chữ | phụ đề tiếng Việt của TED (`raw/text/ted2020`): lời nói đã được người chấm câu. Văn viết không giống lời nói: model gốc sai ở cỡ một phần năm số chỗ hết câu và gần nửa số dấu phẩy (`measurements/tts_engines.md` §11) |
| Dữ liệu của chỗ cắt | phụ đề người làm của kho QED (`raw/text/qed`), mỗi câu có giờ. Chỉ lấy bản giữ giới hạn của nghề (`cues` của `punct.yaml`): thêm bản cẩu thả thì chỗ cắt học được kém đi (cùng mục đo) |
| Split | `punct/ted1`: khối dòng liền nhau, tức trọn bài nói, mỗi vai một khối, khoảng đệm giữa hai vai. `punct/qed1`: theo bản phụ đề; bản có lời trùng với phần `val`, `test` của một trong hai split thì không vào `train` |
| Học | cửa sổ qua nhiều câu liền, bỏ dấu và viết hoa, phần lớn kết thúc trọn câu như một lời nói; một phần từ đổi, lặp hay bỏ, như lỗi của bộ nghe. Chỗ người dịch TED quên dấu chấm cuối dòng thì không học. Mỗi bước một kho, `cuts_share` số bước là QED |
| Khoảng ngắt giọng | chữ không nói được chỗ người nói dừng. Sau khi học, fit trên LSVSC (tiếng thật, chữ có dấu) và VLSP (bản tin dài nhiều câu), nghe bằng chính bộ nghe và phép đo khoảng lặng của service: khoảng lặng sau một từ dài bao nhiêu thì cộng bao nhiêu log-odds cho từng dấu và cho chỗ cắt. Bảng của dấu fit cạnh điểm của mạng, không cộng chồng: chữ và khoảng lặng nói phần lớn cùng một điều. Không ai cắt sẵn tiếng thật thành câu phụ đề, nên bảng của chỗ cắt lấy phần mạng đọc làm mốc rồi chỉ giữ phần khoảng lặng nói thêm so với chữ, đúng tỉ lệ đo được ở dấu |
| Nhịp của câu phụ đề | fit trên câu người cắt: log-odds cộng thêm theo dấu sau từ, theo số ký tự và theo thời lượng kể từ đầu câu (§10.8) |
| Thước | trên phần thử: F1 chỗ hết câu, từng dấu, tên riêng, so với model gốc; F1 chỗ cắt so với người, mọi chỗ và riêng chỗ bên trong một câu nói, so với cắt theo luật đặt tay; rồi chủ repo đọc trên lời ghi chú thật |
| Chạy | ONNX int8 động cùng các bảng đã fit ở `meta.json`; thư mục run và sha256 ở mục `asr_service.punct` của `configs/common/tts.yaml` |

Cùng lượt dựng với model là bảng từ ghép của §10.8: các cặp từ liền nhau trong phần học của TED và trong lời các kho tiếng nói
của repo, đủ `compounds.count_min` lần và có thông tin tương hỗ chuẩn hoá từ `compounds.npmi_min` trở lên.

### 3.22 Ghi nhật ký theo loại việc

Chủ repo 17/12: mỗi loại việc có luật riêng. Nói "vừng ơi, bón phân" thì máy vào việc bón phân và đòi chụp bao phân; ảnh mờ, tối, cắt mép hay chưa có
bao thì nói ngay để chụp lại; ảnh đạt thì mời ghi chú, rồi báo đã ghi xong (ADR-0055). Hai tầng: **việc**, và **các hành động** của việc ấy theo thứ tự,
mỗi hành động là chụp một ảnh hay nói một lời ghi chú. "Việc khác" (`other.key`) dành cho việc không lường trước: ảnh gì cũng được, bỏ qua lúc nào cũng
được, rồi một lời nói việc vừa làm. Bộ việc nào cũng có nó, và một lần bấm nút là vào thẳng nó, không cần nói câu nào (chủ repo 20/12). Luật sửa trên web
rồi gửi xuống (§10.17), board chỉ làm theo, và mất mạng vẫn làm được. `svc_journal` giữ luật và dẫn lượt; số của mục này ở `contracts/journal.yaml`.

**Một lúc một thứ** (chủ repo 17/12). Board nghe các lệnh của `down/commands`, hoặc các việc của `down/activities`, không bao giờ cả hai. Bộ việc quyết:
giữ được ít nhất một việc thì chỉ nghe câu gọi các việc, không giữ việc nào thì nghe bộ lệnh. Bộ lệnh vẫn nằm ở flash trong lúc board nghe việc, nên hai gói
tới trước sau thế nào cũng ra một kết quả, và không có lúc nào board không nghe gì.

| | Chốt |
|---|---|
| Loại việc | `activity_set` trên `down/activities`, retained: tới 12 việc, mỗi việc một câu gọi, một tới năm hành động (`PHOTO`, `NOTE`), và mã các câu máy nói. Chữ JSON nằm ở `/lfs/cmd/act.json`, bản đã đọc ở PSRAM |
| Nhận bộ việc | `nhan_task` đổi khi không câu nào dở và không lượt nào chạy. `lang_vi` phải đọc được mọi câu gọi, không thì cả bộ bị từ chối bằng `ERROR ACTIVITIES_INVALID` kèm mã việc, bộ cũ giữ nguyên. Đổi xong, như khi đổi bộ lệnh, board gửi `heartbeat` ngay, mang `commandsVersion` và `activitiesVersion` đang giữ: web biết board đã dùng, không chỉ là đã gửi |
| Ảnh đạt | phép kiểm của §3.19 với hai điểm riêng: chỉ khung của vật hành động đòi mới tính, nên `NOTHING` là không thấy vật ấy, và vật to nhất trong số đó là vật bị chấm quá xa hay cắt mép; và chỉ những lý do hành động bật mới tính. Hành động không đòi vật thì còn tối, chói, chưa rõ nét. `detect` không chạy được thì cũng chấm như không đòi vật |
| Vật model không biết | máy chủ không để xảy ra (chủ repo 18/12: "đổi bản model thì các thứ phải đồng bộ, không để nó chạy trống, rule ép vậy luôn"): một ảnh đòi vật thì model của board phải nhận ra ít nhất một vật trong số ấy, nên mời ảnh thị giác (`RELEASE_LACKS_OBJECTS`, §10.10) và gửi bộ việc (`SET_LACKS_OBJECTS`, §10.17) đều bị từ chối khi một ảnh sẽ trống vật. Ảnh được chấm đạt khi thấy một trong các vật nó đòi, nên đổi sang model có vật khác đi theo ba bước: thêm vật model mới biết vào việc và gửi bộ, đổi model, rồi bỏ vật cũ. Trang board làm cả ba bằng một nút Sửa việc rồi đổi, hay đổi model rồi chuyển board sang một bộ việc khác hợp với model mới (§10.10). Lúc nhận bộ việc và mỗi lần khởi động, tên không có trong ảnh `vision_0` bị bỏ khỏi luật và ghi log, và thẻ Board đang nghe báo đỏ. Việc có ảnh không còn vật nào thì không mở lượt và board nói câu `updating` (§10.10); không có model cũng tính như thế. Chỉ hai chỗ chạm tới luật này: ảnh nạp ngoài web (`make`), và khoảng giữa hai bước của lần đổi sang bộ khác |

**Một lượt làm việc.** Máy trạng thái thuần ở `svc_journal/flow.h`, có test máy tính; `dieu_task` chạy nó.

| Trạng thái | Vào khi | Máy nói | Nhận | Ra |
|---|---|---|---|---|
| Đòi ảnh | tới một hành động chụp: lúc nghe câu gọi, một lần bấm nút ("Việc khác") hay `START_ACTIVITY` từ web, hay khi hành động trước đã xong | câu vào việc (chỉ lúc vào lượt), rồi câu mời của ảnh ấy | "chụp ảnh", "bỏ qua", "dừng lại"; nút của board; `CAPTURE` từ web; chưa chụp gì thì cả câu gọi của việc còn lại trong bộ | có lời chụp thì sang Chụp; "bỏ qua" được phép thì "Đã bỏ qua ảnh này." rồi hành động kế; chưa đủ `skipAfter` lần chưa đạt thì "Chưa bỏ qua được, hãy chụp thử thêm.", ảnh không có `skipAfter` thì "Ảnh này không bỏ qua được.", rồi đợi ảnh tiếp; tên việc khác thì vào lại từ đầu với việc ấy; im `waits.remind_s` thì nhắc lại câu mời; im `waits.close_s` thì Đóng, `TIMEOUT` |
| Chụp | có lời chụp; camera đang bận thì lời ấy chờ camera rảnh | "Đang chụp ảnh.": đã nghe lời chụp, nói cùng lúc camera chụp (chủ repo 18/12); thẻ chưa có đoạn ấy thì một tiếng bíp ngắn | — | đạt: "Ảnh đạt rồi." rồi hành động kế, hết thì Đóng; chưa đạt: câu của lý do đầu tiên theo thứ tự luật rồi về Đòi ảnh; camera hỏng: tiếng trầm rồi về Đòi ảnh |
| Ghi chú | tới một hành động ghi chú | câu mời ghi chú; hết câu là ghi, không bíp (chủ repo 17/12) | lời ghi chú, cùng số của §3.19: 5 s không nói, hay 2,5 s sau lời | hành động kế, hết thì Đóng, `DONE`. Board không có thẻ thì không ghi được lời: tiếng trầm rồi hành động kế |
| Đóng | như trên, hay "dừng lại" (`STOPPED`) | đã ghi xong, đã dừng, hay chưa ghi xong | — | về `NGHE` |

- **Trần của một lượt.** Một lượt dài nhất `waits.entry_max_s` (3 phút, chủ repo 18/12) tính từ lúc vào việc, bất kể lời nào tới: hết trần thì Đóng,
  `TIMEOUT`, câu chưa ghi xong. Ảnh hay lời ghi chú đang dở thì đóng khi nó xong, và ảnh hay lời ghi chú làm xong hành động cuối vẫn là `DONE`.
  `waits.close_s` đếm từ việc gần nhất, nên thiếu trần thì lời chụp cứ tới là lượt không bao giờ hết giờ (`docs/measurements/board_c.md` §10.1).
- **Nghe nhầm việc.** Máy luôn đọc tên việc khi vào lượt. Sai thì nói tên việc đúng là đổi ngay, vì trước ảnh đầu từ điển của lượt có cả câu gọi các việc;
  hay nói "dừng lại". Lượt chưa chụp gì thì không để lại gì. Ghi xong mới biết sai thì đổi việc trên web (§10.17).
- **Bỏ qua.** Sau `skipAfter` lần chưa đạt của một ảnh, máy nói thêm cách bỏ qua, và từ lúc ấy "bỏ qua" mới có tác dụng; `skipAfter` 0 thì bỏ qua lúc nào
  cũng được, không có khoá ấy thì không bao giờ. Hành động bỏ qua không có ảnh đạt, và web ghi nó là còn thiếu. Lý do ở ADR-0055: `detect` sót vật thật.
  Mỗi lời "bỏ qua" có câu đáp, như "dừng lại" có "Đã dừng ghi." (chủ repo 18/12): đã bỏ qua, chưa đủ lần chụp, hay ảnh này không bỏ qua được.
- **Nghe trong lượt.** Cả lượt là một `LENH` không hết giờ (§5.4) với một từ điển nhỏ riêng, ba ý, mỗi ý vài cách nói (`words`), dựng vào bảng dự
  phòng của `svc_listen` lúc vào lượt; hết lượt thì từ điển cũ trở lại. Không cần gọi từ đánh thức lại; ai vẫn gọi thì mốc cửa sổ dời như trong `LENH`
  thường. Mọi ý và câu gọi các việc dùng ngưỡng của board, tức bộ của model (§3.12): lượt không có từ đánh thức gác nên mọi câu nói quanh máy
  là một cửa sổ, và bộ nới đặt tay bắt 3 trong 32 câu của lời ghi chú thật thành "chụp đi" hay "bỏ qua" (`docs/measurements/board_c.md` §13).
  Lời chụp chỉ có cách nói hai tiếng: lượt nghe lâu, nên một tiếng ngắn trong phòng (0,3 s) lọt thành chữ "chụp" một tiếng, ảnh chụp thừa chấm
  hỏng thì máy lại mời chụp, và lượt chụp mãi không đóng (`docs/measurements/board_c.md` §10.1: 20 ảnh trong 5 phút). Câu không hiểu không phát
  tiếng báo. Kiểm người nói (§3.17) không chạy trong lượt. Bộ lệnh hay bộ việc tới giữa lượt thì chờ hết lượt.
- **Chỉ nghe lúc đòi ảnh.** Từ lúc nhận lời chụp tới lúc chấm xong, và suốt một hành động ghi chú, board không nghe lệnh: `nhan_task` bỏ các cửa sổ đang dở
  và không đưa tiếng vào `svc_listen`. Ở hai trạng thái ấy không lời nào có tác dụng, mà người xung quanh nói chuyện thì mỗi câu lại là một cửa sổ để
  giải mã, tranh nhân 0 với việc giải ảnh và chấm ảnh: lượt thật đầu tiên phải chờ lời đáp 21 s (`docs/measurements/board_c.md` §10). Chấm xong thì nghe lại từ
  đầu. Nút vẫn dùng được trong lúc ấy.
- **Bộ mới chỉ thay khi đủ giọng** (chủ repo 17/12: "phải đợi giọng chứ nếu k board nói chim gì"). Bộ tới thì `nhan_task` giữ nó bên cạnh bộ đang dùng và xin
  `svc_voice` đủ các câu của cả hai; board vẫn nghe và nói theo bộ cũ. Câu cuối về tới thẻ thì `nhan_task` đổi từ điển, ghi flash và chỉ xin câu của bộ mới,
  nên giọng của bộ cũ bị xoá khỏi thẻ. Gửi bộ lệnh cho board đang giữ việc là hai tin (bộ lệnh, rồi bộ việc rỗng): board chỉ rời các việc khi câu đáp của bộ
  lệnh đã đủ. Không có thẻ thì không có gì để chờ: đổi ngay và bíp. Mất điện giữa chừng thì bộ cũ vẫn ở flash, tin retained tới lại lúc nối mạng. Số bản trong
  `heartbeat` là của bộ đang dùng; `heartbeat.clips` đếm các câu đang xin, nên máy chủ thấy board tải tới đâu.
- **Giọng.** Mỗi đoạn là một WAV 16 kHz, 16 bit, một kênh trên thẻ: `VOX/<8 số hex>.WAV`, tên là tám chữ số hex đầu của sha256 của chính file. Một đoạn đọc
  trọn một lời có dấu câu, và board chỉ nối hai đoạn ở chỗ hết câu ("Ảnh đạt rồi." rồi "Mời bạn nói ghi chú."), nên một lời nói ra liền mạch mà không phải
  sinh mọi cách ghép; bỏ qua thì "Đã bỏ qua ảnh này." rồi câu mời, nhắc lại thì chỉ câu mời, không phát "Ảnh đạt rồi.". Mọi đoạn cùng độ to, cùng khoảng lặng đầu và cuối (§10.17).
  `svc_voice` chạy trong `nhin_task` lúc rảnh, sau `svc_outbox`: so các mã `nhan_task` xin với thư mục `VOX`, xin khúc còn thiếu đầu tiên bằng
  `up/clip_ask`, nhận `down/clip` theo khuôn khúc của §3.19, kiểm crc32 rồi nối vào file; file dở thì xin tiếp từ chỗ dở, mã mà bộ đang dùng và bộ đang chờ đều không
  gọi tên thì xoá file.
  Số đã có trên tổng số nằm ở `heartbeat.clips`. `svc_speak` đọc trọn đoạn vào PSRAM rồi mới phát, nên thẻ đang bận ghi ảnh không làm tiếng đứt; đoạn dài
  hơn 4 s hay lúc PSRAM thiếu thì đọc dần từ thẻ. Đoạn chưa có trên thẻ, hay board không có thẻ, thì phát tiếng bíp cùng nghĩa (§3.19), nên thiếu giọng không làm hỏng lượt.
- **Bản ghi.** Mỗi ảnh, đạt hay không, và mỗi lời ghi chú là một lần chụp như §3.19, loại `JOURNAL`, bản ghi thêm khối `entry`: mã việc, `version` của bộ
  việc, `startedMs` là uptime lúc vào lượt, `step` là hành động thứ mấy, lần thứ mấy, và `end` ở lần chụp đóng lượt. Khoá của lượt là `deviceId`, `boot`,
  `startedMs`. Lượt đóng mà không lần chụp nào mang `end` được (bỏ qua, dừng, hết giờ) thì gửi một bản ghi không ảnh không tiếng; lượt chưa chụp gì thì
  không gửi gì.
- **Camera thức sẵn lúc đòi ảnh.** Vào Đòi ảnh thì `svc_journal` gửi `WARM` qua `q_vision`: `nhin_task` đánh thức cảm biến, chờ
  sáng như một lần chụp rồi giữ khung cuối, nên driver không chạy DMA mà cảm biến vẫn tự chỉnh sáng. Lời chụp tới thì bỏ khung cũ và
  lấy khung kế, không chờ sáng lại: chặng chụp từ 1,9–2,8 s còn một tới hai khung (`board_c.md` §10.1). Rời Đòi ảnh mà không chụp
  thì `COOL` cho cảm biến nghỉ. Lời chụp tới lúc cảm biến còn đang chờ sáng thì đợi `q_vision` trống, rồi vẫn khỏi chờ sáng lại.
- **Ghi trước, gửi sau.** Ảnh trong lượt chỉ ghi thẻ, theo khúc 16 KB để câu nói đang phát không hụt; `svc_outbox` gửi khi `nhin_task` rảnh, và một lời
  chụp mới chen được ngay. Không có thẻ thì gửi thẳng như "chụp ảnh".
- **Nút.** Nút của board (§2.2) làm thay giọng, cho người mà mạng `wake` hay `command` không nhận ra (chủ repo 20/12):

  | Bấm | Ngoài lượt | Trong lượt |
  |---|---|---|
  | một lần | vào thẳng "Việc khác" | chưa chụp gì thì đổi sang "Việc khác" như khi nói tên nó; đã chụp thì không làm gì |
  | hai lần | "chụp ảnh" | lời chụp |
  | giữ `button.long_ms` | không làm gì | "dừng lại" |

  Hai lần bấm cách nhau không quá `button.double_ms`, nên một lần bấm có tác dụng sau khoảng ấy; hai lần thì có tác dụng ngay ở lần thứ hai. Board đang
  nghe bộ lệnh thì không có việc nào để vào: một lần bấm cũng là "chụp ảnh". Ngắt chỉ ghi giờ và số lần bấm; `dieu_task` đọc. Nút của tai nghe trên S31
  còn mang việc tăng giảm âm lượng, nên gán sau, khi có chip và tai nghe để thử 🔬.
- **S3 và S31.** Cùng mã và cùng `contracts/`. Board C nghe bằng micro của nó và nói ra loa của nó. S31 nghe và nói qua tai nghe, kênh thoại mở suốt (chủ
  repo 17/12); tai nghe chưa nối thì chỉ còn nút chụp và màn hình.

---

## 4. Cấu trúc repo

### 4.1 Tổng thể

```
esp-sr/
├── .github/workflows/{contracts.yml, ml.yml, firmware.yml, host.yml, backend.yml, frontend.yml, worker.yml, audit.yml}
│                   ★ CI chạy trên GitHub Actions của bản sao công khai; kết quả gắn ngược lên Gitea (§4.8)
├── .gitignore  ├── .gitattributes  ├── .editorconfig  ├── .pre-commit-config.yaml
├── ruff.toml                       # cấu hình ruff cho tools/; ml/ và host/ khai trong pyproject.toml riêng
├── README.md   ├── Makefile
├── CLAUDE.md                       ★ quy tắc làm việc — gitignore, chỉ có ở máy local
├── .claude/                        ★ gitignore
│
├── contracts/     hợp đồng dùng chung — nguồn sự thật duy nhất cho ml, firmware, host
├── ml/            Python — bản soi gương thuật toán, dữ liệu, huấn luyện, xuất model
├── firmware/      ESP-IDF — C; C++ chỉ trong ai_engine
├── host/          Python — công cụ máy tính nhận: xem, chấm, thu
├── backend/       NestJS — API của hệ web: thiết bị, thu mẫu, job, phát hành, thông báo (§4.10, §10)
├── frontend/      Next.js — giao diện của hệ web (§4.11, §10.12)
├── worker/        Python — phần tính toán của hệ web, mỗi việc một thư mục: job học, asr, align, speaker, voice (§4.12)
├── deploy/        Docker Compose: broker MQTT và cả hệ web — chỉ hạ tầng chạy, không chứa CI
├── hardware/      README.md · datasheets/INDEX.md · giá đỡ dàn micro (file in 3D nguồn)
├── tools/         script ngang khối: gen_contracts · gen_sw_words · check_comments · check_layers
│                   · check_purity · check_notice_kinds · check_audit (+ audit_policy.json, §10.14) · budget
│                   · places_vn; tests/ kiểm chính các script ấy
└── docs/
    ├── KE_HOACH_esp_sr_esp32s3.md       # kiến trúc — nguồn sự thật
    ├── tong_quan_version_5.md           # lý do và bậc thang thuật toán
    ├── TASKS.md                         # backlog
    ├── FREERTOS.md                      # sổ kiểm lỗi đồng thời, soát lại mỗi khi thêm task
    ├── DU_LIEU.md                       # dữ liệu đã tải, giấy phép, số giờ, sha256
    ├── TRIEN_KHAI_EMQX.md               # đội server dựng broker EMQX, và những gì họ gửi lại (§4.7, §7.5)
    ├── TRIEN_KHAI_HUAN_LUYEN.md         # máy chủ huấn luyện: hướng, trạng thái, việc phía nền tảng, vòng học lại (§4.4.2)
    ├── adr/                             # quyết định có bảng đối chứng
    ├── bao_cao/                         # báo cáo tuần gửi mentor, một file tuan_<nn>.md mỗi tuần
    └── measurements/{budget.md, latency.md, ram.md, parity.md, mic_array.md, tts_engines.md, data_screen.md, wake.md,
                                  speech_commands.md, command.md, speaker.md, pitch.md, detect.md, board_c.md}
                      ├ bench/           # CSV thô của bench_*, commit cùng bảng nó sinh ra
                      ├ calib/           # hệ số hiệu chuẩn từng board (balance), bản đã ghi xuống NVS
                      └ afe/             # số 🔬 của dsp_afe theo module
```

| File gốc | Vai trò |
|---|---|
| `.editorconfig` | thống nhất thụt lề và cuối dòng cho C, Python, YAML, Markdown |
| `.gitattributes` | `* text=auto eol=lf`, `*.espdl binary`, `*.gold binary`, `*.wav binary`, `*/generated/* linguist-generated` |
| `.pre-commit-config.yaml` | `check_comments` · `check_layers` · `check_purity` · `check_notice_kinds` · `gen_sw_words --check` · `ruff` · `clang-format` |
| `Makefile` | điểm vào duy nhất: `make gen` · `make lint` · `make golden` · `make fw-dev` · `make measure` · `make report` |

**Hai remote, một nguồn.** `origin` là Gitea nội bộ — nơi giữ mã và nơi đọc trạng thái. `github` là bản sao
công khai để chạy CI, vì máy phát triển không gánh nổi runner Docker (ổ C: gần đầy, Docker Desktop hỏng
đĩa khi thử). GitHub không vào được Gitea trong LAN, nên chiều ngược lại do `make ci-status` ở máy làm:
đọc kết quả bằng `gh`, gắn trạng thái `github/<workflow>` lên commit trên Gitea. Mật khẩu Gitea không bao
giờ đi sang GitHub; token Gitea nằm ở `~/.config/esp-sr/gitea_token`, ngoài repo.

**Một lệnh `git push origin` làm hết.** `origin` có hai địa chỉ push, Gitea và GitHub; git lấy token Gitea
qua credential helper riêng của repo, còn GitHub qua `gh`. Hook `pre-push` của pre-commit gọi
`ci_status.py --from-pre-push`: với lượt đẩy sang GitHub, nó tách một tiến trình nền theo dõi lượt chạy
và gắn trạng thái lên Gitea — vòng xoay khi bắt đầu, xanh hoặc đỏ khi xong — rồi trả lệnh push ngay.
Mỗi task gạch xong trong TASKS là một lần push; phần còn lại tự chạy. Cả hai repo để công khai theo
quyết định của chủ dự án; không bí mật nào nằm trong lịch sử git.

Ba khối `ml` / `firmware` / `host` **không bao giờ chép định nghĩa của nhau**. Lưới thời gian, hình
học dàn micro, tham số số của các module `dsp_afe`, payload MQTT, khuôn luồng tiếng, bộ lệnh mặc định,
vector vàng — tất cả nằm ở `contracts/`, mỗi bên sinh code từ đó. Đổi bộ micro hay chỉnh một tham số là sửa
đúng một file YAML rồi `make gen`; C và Python cùng nhận số mới.

**Vì sao `host/` tách khỏi `ml/`.** Cùng Python nhưng hai vòng đời: `ml/` kéo PyTorch, ESP-PPQ và chạy
hàng giờ trên GPU; `host/` chạy cạnh board suốt buổi đo, chỉ cần `paho-mqtt`, `numpy`, `pyserial`; `srpipe` là phần phụ `score` cho việc chấm và hiệu chuẩn.
Gộp lại là bắt máy đo cài PyTorch.

### 4.2 `contracts/`

```
contracts/
├── grid.yaml                      # lưới thời gian §3.1
├── array.yaml                     # hình học dàn micro, thứ tự kênh, quy ước dấu §2.3
├── afe.yaml                       # tham số số của từng module dsp_afe (§3.4–§3.10), mặc định cho cả hai đầu
├── lang_vi.yaml                   # bảng luật của lang_vi: đơn vị, âm đầu, vần, luật vùng, đọc số, từ điển (§3.12)
├── listen.yaml                    # đặc trưng bộ nhận dạng đọc (log-mel, cao độ), luật cắt câu từ vad, cửa sổ LENH
│                                  #   (§3.11, §3.12, §5.4): board và mọi nhánh ml tính cùng một thứ
├── speaker.yaml                   # cửa sổ và khâu đặc trưng của b0, đường chip §3.17: svc_listen, dsp_spec/spk_fbank
│                                  #   và nhánh ml speaker tính cùng một thứ
├── features.yaml                  # tính năng board báo trong up/status: khoá, Kconfig bật nó, tính năng của board cũ
│                                  #   theo loại board (§10.6, Tính năng của board)
├── vision.yaml                    # ảnh của board C (§3.19): lệnh ảnh, camera, detect, kiểm ảnh, lời ghi chú, thẻ, giờ, khúc
├── journal.yaml                   # nhật ký theo loại việc (§3.22): giới hạn, từ điển của lượt, giờ chờ, nút, khúc giọng, câu chung
├── sensing.yaml                   # cảm biến và định vị của board C (§3.19, §3.20): GPS, hồng ngoại, nhịp up/sensors, nav
├── subtitle.yaml                  # chuẩn phụ đề của web (§10.8): dòng, tốc độ đọc, thời lượng, quãng im, dáng hai dòng
├── schema/                        # JSON Schema — viết một lần, sinh ra C và Python
│   ├── status.schema.json         #   online/offline, kèm LWT
│   ├── hardware.schema.json       #   linh kiện, chân và driver lên được không, mỗi lần nối (§10.6)
│   ├── heartbeat.schema.json
│   ├── telemetry.schema.json
│   ├── event.schema.json
│   ├── device_cmd.schema.json
│   ├── command_set.schema.json
│   ├── speaker_set.schema.json    #   danh sách người nói gửi xuống board (§3.17)
│   ├── speaker_roster.schema.json #   danh sách và trạng thái đăng ký board đăng lên
│   ├── ota_manifest.schema.json
│   ├── capture.schema.json        #   tóm tắt một lần chụp của board C (§3.19)
│   ├── record.schema.json         #   bản ghi một lần chụp: capture, detections, quality, sensors qua $ref (§3.19)
│   ├── entry.schema.json          #   một lần chụp thuộc lượt nào, bước nào (§3.22)
│   ├── quality.schema.json        #   chấm ảnh vừa chụp: ok, lý do, số đo (§3.19)
│   ├── ack.schema.json            #   server đã lưu đủ một lần chụp (§3.19)
│   ├── activity_set.schema.json   #   luật của các loại việc gửi xuống board (§3.22)
│   ├── clip_ask.schema.json       #   board xin một khúc của một câu giọng (§3.22)
│   ├── transcript.schema.json     #   chữ có mốc giây của một bản thu, giữa api và worker — không phải payload MQTT
│   └── responses.schema.json      #   khuôn của responses/vi.json — không phải payload MQTT
├── mqtt_topics.yaml               # topic + QoS + retained + chiều + schema
├── stream/frame.yaml              # khuôn nhị phân một khung của luồng tiếng TCP (§7.4)
├── commands/default_vi.json       # bộ lệnh mặc định, hợp lệ theo command_set.schema.json
├── responses/vi.json              # id câu trả lời → chữ cho synth, tên mẩu cho ghép mẩu
├── enrol/vi.json                  # ba đoạn văn người dùng đọc khi đăng ký giọng trên trang board, trần mỗi đoạn (§10.18)
├── places_vn.json                 # tỉnh, phường/xã và mã theo danh mục hành chính hai cấp từ 01/7/2025 (§10.5),
│                                  #   kèm nguồn ghim và giấy phép; tools/places_vn.py làm mới
├── golden/                        # ✅ COMMIT — Python sinh, C kiểm
│   └── <khối>/{case_000.gold, …, tolerance.yaml}
├── models.lock.json               # model đang deploy: file, sha256, run_id, nguồn dữ liệu
├── models.lock.<chip>.json        # như trên cho chip khác S3, khi chip ấy có model đã deploy (§6.3, ADR-0053)
└── README.md
```

`tools/gen_contracts.py` là **một** điểm vào, sinh ra:

| Nguồn | File sinh ra | Ai dùng |
|---|---|---|
| `grid.yaml` | `firmware/components/common/include/gen_grid.h` | `dsp_spec`, `dsp_afe`, `ai_engine` |
| `grid.yaml` | `ml/src/srpipe/generated/grid.py` | mọi bản soi gương và mọi nhánh huấn luyện |
| `array.yaml` | `common/include/gen_array.h`, `ml/src/srpipe/generated/array.py` | `doa`, `gsc`, `bss`, bộ dựng cảnh |
| `afe.yaml` | `dsp_afe/include/gen_afe.h`, `ml/src/srpipe/generated/afe.py`, `firmware/sdkconfig.afe` | `dsp_afe` và bản soi gương của nó; `sdkconfig.afe` bật đúng các module của `modules:` cho mọi bản dựng sản phẩm, `bench_afe` và profile `modules` của parity, còn `srpipe.dsp.afe.chain` đọc cùng danh sách để dựng bộ vàng `chain_modules` |
| `lang_vi.yaml` | `lang_vi/priv_include/gen_lang_vi.h`, `ml/src/srpipe/generated/lang_vi.py` | `lang_vi` và bản soi gương `srpipe.lang` |
| `lang_vi.yaml` | `common/include/gen_units.h`: mã các đơn vị thanh, đơn vị kết mỗi âm tiết | `ai_engine` tách phần của lệnh khi chấm `ctc` (§3.12) |
| `vision.yaml` | `common/include/gen_vision.h`, `host/src/srhost/generated/vision.py`, `vision.ts` của `backend/` và `frontend/` | `drv_camera`, `svc_vision`, `svc_note`, `svc_capture`, `svc_outbox`, `net_mqtt`, `sys_time`, `main`, `host`, `api`, web |
| `journal.yaml`, `responses/vi.json` | `common/include/gen_journal.h`, `journal.ts` của `backend/` và `frontend/` | `svc_journal`, `svc_listen`, `svc_voice`, `net_mqtt`, `main`; `api` dựng `activity_set` và kiểm luật, web điền sẵn các câu |
| `sensing.yaml` | `common/include/gen_sensing.h`, `host/src/srhost/generated/sensing.py`, `sensing.ts` của `backend/` và `frontend/` | `drv_gps`, `drv_ir`, `drv_i2c`, `dsp_nav`, `svc_sensors`, `svc_outbox`, `main`, `host`, `api`; `srpipe.dsp.nav` và `srpipe.scenes.navlog` đọc thẳng file |
| `listen.yaml` | `common/include/gen_listen.h`, `ml/src/srpipe/generated/listen.py` | `svc_listen`, `ai_engine` (độ dài cửa sổ `command`), `bench_afe`; đường mô phỏng board, mọi nhánh ml tính đặc trưng, Cửa 3 |
| `speaker.yaml` | `common/include/gen_speaker.h`, `ml/src/srpipe/generated/speaker.py` | `svc_listen` (cỡ ô xác minh), `ai_engine` (khâu đặc trưng, `speaker_hash`); `srpipe.dsp.spec.spk_fbank`, nhánh `speaker` |
| `stream/frame.yaml` | `common/include/gen_stream.h`, `host/src/srhost/generated/stream.py` | `net_stream`, `svc_report`, `host` |
| `schema/` | `firmware/components/net_mqtt/include/gen_payload.h` | `svc_report`, `svc_dialog`, `main` |
| `schema/` | `host/src/srhost/generated/payload.py` | `host` |
| `mqtt_topics.yaml` | `net_mqtt/include/gen_topics.h`, `host/src/srhost/generated/topics.py` | `net_mqtt`, `host` |
| `features.yaml` | `firmware/main/gen_features.h` (danh sách khoá theo `CONFIG_*` của bản dựng), `backend/src/common/generated/features.ts`, `frontend/lib/generated/features.ts` | `main` báo `features`; `api` chặn route và suy tính năng của board cũ; web chọn thẻ và mục menu |
| `subtitle.yaml` | `ml/src/srpipe/generated/subtitle.py`, `frontend/lib/generated/subtitle.ts`, ngoài `index.ts` | `srpipe.subtitle` cắt câu trong service `asr`; phụ đề trên ảnh, danh sách câu và file `.srt` của web |
| `enrol/vi.json`, `enrol_commands` của `speaker.yaml` | `common/include/gen_enrol.h` (`card_file`), `backend/src/common/generated/enrol.ts` ngoài `index.ts` | `svc_voice` ghi và `svc_web` đọc tệp đoạn văn trên thẻ; `api` dựng câu `PASSAGE` mặc định và phần đăng ký giọng của một người (§10.18) |
| `places_vn.json` | `backend/src/common/generated/places.ts`, `frontend/lib/generated/places.ts`, cả hai ngoài `index.ts` | `api` kiểm mã và gọi tên địa chỉ; ô địa chỉ của web nạp nó lười, chỉ khi mở form |

**`gen_payload.h` nằm ở `net_mqtt`, không ở `common`.** Payload dựng bằng cJSON, và `common` phải là
header thuần để `dsp_spec` với `dsp_afe` dịch được trên máy tính mà không kéo theo thư viện JSON. Ngoài cặp
`_from_json`, `_to_json` qua cây cJSON, mỗi schema có `_write`: in thẳng từ struct vào một đệm nhỏ của người gọi, xả
qua hàm của họ mỗi khi đầy, không cây và không vùng JSON. `svc_web` in `web_state` như vậy thành các khung WebSocket
phân mảnh, nên trang lớn nhất theo schema in được mà không giữ chữ in của cả trang (E16-T43).

**Topic dựng bằng hàm, không bằng chuỗi định dạng**, như repo face attendance: `gen_topics.h` phát
mỗi topic một hàm nhận bộ đệm của người gọi cộng một macro chốt độ dài tối đa, nên tràn là lỗi lúc
biên dịch.

**Khuôn `.gold`** giữ nguyên khuôn của repo face attendance: magic `GOLD`, `version` u32, `count` u32,
mỗi tensor một bản ghi — tên 32 B, `dtype` u32 (0 `f32`, 1 `i8`, 2 `i32`, 3 `u8`, 4 `i16`), `ndim`,
`dims` 4 × u32, `nbytes`, dữ liệu đệm bội 4 B. `ml/src/srpipe/golden/gold.py` là chỗ **duy nhất** giữ
hàm ghi và hàm đọc. `test_apps/parity` nướng cả cây `contracts/golden/` vào phân vùng `storage` bằng
`littlefs_create_partition_image(... FLASH_IN_PROJECT)`, theo **bảng phân vùng riêng** của app ấy
(`test_apps/parity/partitions.csv`): `nvs` đúng chỗ và đúng cỡ như §6.1 để hiệu chuẩn và khoá trên board còn nguyên, app
512 KB ở chỗ `ota_0` (ảnh parity dưới 300 KB), `storage` 15,25 MB từ sau app tới 0xFE0000, chỗ `coredump` của §6.1
bắt đầu: cả bộ vàng nặng hơn 14,3 MB, còn sản phẩm giữ `storage` 0,5 MiB của §6.1.

**File sinh ra không sửa tay.** CI chạy lại generator rồi `git diff --exit-code`.

### 4.3 Quy ước git cho cả repo

| Loại | Ví dụ | Git |
|---|---|---|
| Source | code, YAML, schema, `SPLIT.md`, file in 3D nguồn | ✅ commit |
| Sinh từ `contracts/` | `gen_*.h`, `*/generated/*` | ✅ commit — không sửa tay, CI sinh lại rồi diff |
| Vector vàng | `contracts/golden/**` | ✅ commit — vài MB, mất là mất khả năng tái lập |
| Split và manifest | `ml/data/splits/**`, `ml/data/manifests/**` | ✅ commit; trừ split dẫn xuất `ml/data/splits/*/*+*/` của bước `app-join` (❌ gitignore, §10.9) |
| Khoá model | `contracts/models.lock.json`, `firmware/models/*/meta.json` | ✅ commit |
| Sinh lại được tại chỗ | `sdkconfig`, `managed_components/`, `build*/` | ❌ gitignore |
| Artifact nặng | checkpoint, `.onnx`, `.espdl`, `models.bin` | ❌ gitignore — lưu ngoài, ghi sha256 vào lock |
| Dữ liệu thô | kho tiếng tải về | ❌ gitignore — mô tả trong `ml/data/manifests/` |
| **Bản thu tiếng người** | thu qua board, mẩu câu trả lời | ❌ gitignore — dữ liệu cá nhân (§1.4); lưu ngoài, ghi sha256 |
| Cấu hình công cụ AI agent | `CLAUDE.md`, `.claude/` | ❌ gitignore — chỉ ở máy local |

### 4.4 `ml/` — Python

Ba tầng dữ liệu `raw/` → `interim/` → `processed/` theo đúng luật của repo face attendance: `raw/`
chỉ đọc, hai tầng sau sinh lại được bằng một lệnh; thư mục nào không sinh lại được là đang nằm sai tầng.

```
ml/
├── pyproject.toml  ├── uv.lock        # ✅ ghim phiên bản, không requirements.txt rời
├── .env.example                       # ✅ commit — biến và giá trị giả
├── configs/
│   ├── common/{paths.yaml, hardware.yaml, tts.yaml, screen.yaml, extract.yaml}   # extract.yaml: cụm và kho ghim bản
│   ├── common/chip.yaml   # chip ESP-PPQ lượng tử cho, mặc định esp32s3, SRPIPE_CHIP chọn khác: đích, thư mục int8, dcache,
│   │                      #   khoá và thư mục model của chip (ADR-0053)
│   ├── common/server_goals.json # danh mục lệnh make máy chủ huấn luyện chạy, nền tảng đọc ở commit của job (§4.4.2)
│   ├── common/server.yaml # split, cấu hình mô phỏng, manifest phiên board và thư mục mà máy chủ huấn luyện cần (§4.4.2)
│   │                                  #   của từng lần trích; tts.yaml: bộ TTS, bộ nghe kiểm và bộ căn
│   │                                  #   mốc từng từ, ghim bản; screen.yaml: bố cục từng kho và ngưỡng sàng lọc (§1.2)
│   ├── afe/{hpf.yaml, aec.yaml, doa.yaml, gsc.yaml, bss.yaml, ns_omlsa.yaml, vad.yaml, agc.yaml}  # chỉ ghi đè cho thí nghiệm; mặc định là contracts/afe.yaml
│   ├── afe/compare.yaml               # bàn so §3.16: mục, lời, đoạn, phép trộn, seed, biến thể, luật dò đoạn
│   ├── scenes/standard.yaml           # bộ cảnh có nhãn chuẩn của E4-T4: phòng, RT60, góc, SNR, seed
│   ├── scenes/speaker.yaml            # khảo sát §3.17: bộ trích ghim bản, phiên đăng ký và thử, người lạ, k, seed
│   ├── scenes/device.yaml             # đường mô phỏng board của E4-T8: kho phòng, mức nói, nhiễu, micro, log-mel
│   └── models/{ns.yaml, wake.yaml, command.yaml, command_kws.yaml, command_ctc.yaml, command_ctc_zipformer.yaml,
│                command_ctc_core.yaml, speaker.yaml, pitch.yaml, punct.yaml, vad.yaml, synth.yaml, quant.yaml, detect.yaml}
│                                      #   ns.yaml: split, bộ trộn, hai ứng viên và lịch học chung của khe ns
│                                      #   (§3.9); command.yaml: đường sản phẩm (backend), đặc trưng;
│                                      #   command_kws.yaml, command_ctc.yaml: split, mạng, lịch học của từng
│                                      #   đường; command_ctc_zipformer.yaml: công thức lượt gộp §3.12, SET
│                                      #   recipe=zipformer chồng nó lên; command_ctc_core.yaml: học tiếp trên
│                                      #   split thêm câu cốt lõi, recipe=<công thức>+core; speaker.yaml: đường chip §3.17, bộ trích nhập thành run, thang
│                                      #   int8, bản dò, biến thể b0/b3 của make product SPEAKER=; pitch.yaml:
│                                      #   SwiftF0 §3.11, bản ghim, thang int8; vad.yaml: Silero VAD §3.10, bản
│                                      #   ghim, cách đọc đầu vào, thang int8, cửa; quant.yaml: thang §3.14
│
├── src/srpipe/
│   ├── core/                          # ── HẠ TẦNG: không chứa tên khối nào ──
│   │   ├── config.py                  # pydantic + gộp YAML + ghi đè CLI
│   │   ├── run_dir.py                 # ★ thư mục run: config.resolved + env + split.lock; Ctrl-C dừng êm sau bước đang chạy
│   │   ├── audio_io.py  ├── seed.py  ├── logger.py
│   │   ├── scaled_adam.py             # ScaledAdam của Zipformer: bước tỉ lệ với cỡ tham số (§3.12)
│   │   ├── activation_constraints.py  # Whitener và Balancer của Zipformer: số hạng cộng vào gradient (§3.12)
│   │   ├── corpus.py                  # mọi mẩu của một kho trong raw/: tên mục như split, người nói nếu kho có, lời
│   │   ├── extract.py                 # câu của kho trên Hugging Face có lời đọc ra một cụm: dò lời qua mạng, kéo
│   │   │                              #   đúng phần âm thanh, căn và cắt lấy cụm, giữ mẩu vào raw/speech/<tên>/,
│   │   │                              #   xoá câu gốc; làm tiếp được khi bị ngắt (§1.2)
│   │   ├── screen.py                  # ★ sàng lọc (§1.2): đo mọi mẩu một lần, chấm theo luật, danh sách loại
│   │   ├── spans.py                   # câu dài của một kho căn từng từ, cắt ở khoảng lặng thành đoạn vừa cửa sổ
│   │   │                              #   học, mỗi đoạn một FLAC 16 kHz ở interim/spans/ (§1.2)
│   │   ├── repitch.py                 # đường F0 của một âm tiết thay bằng overlap-add của Praat, giữ formant; khuôn
│   │   │                              #   thanh theo nửa cung so với trung vị F0 của người nói (§3.11); extra `praat`
│   │   ├── phrases.py                 # dò cụm trên lời của mọi kho: dòng âm tiết, mã thành phần âm tiết, cụm cách một
│   │   │                              #   cụm cho trước vài thành phần, cụm mở đầu bằng âm tiết đầu của nó; wake và
│   │   │                              #   command lấy âm bản gần âm từ đây
│   │   └── splits.py                  # ★ đọc split, kiểm luật §1.3 (§4.4.1)
│   ├── generated/                     # sinh từ contracts/, không sửa tay
│   ├── golden/gold.py                 # ★ khuôn .gold — một khuôn, một chỗ
│   ├── scenes/                        # ★ dựng cảnh có nhãn bằng pyroomacoustics: phòng, RT60,
│   │                                  #   hướng người nói và nhiễu, SNR, dàn micro từ array.yaml
│   │   ├── room.py                    # ★ một cảnh: phòng hộp, dàn array.yaml, người nói và nguồn nhiễu ở góc cho
│   │   │                              #   trước → hỗn hợp hai kênh, ảnh riêng từng nguồn, nhãn góc tính từ hình học
│   │   ├── vad.py                     # câu đọc + khoảng nghỉ + nhiễu ở SNR và mức cho trước, nhãn mỗi bước
│   │   │                              #   từ tiếng sạch; chấm vad với ngưỡng năng lượng trần (§3.10)
│   │   ├── agc.py                     # cùng cảnh ở mức vào −50 … −10 dBFS qua vad rồi agc; mức ra, đỉnh (§3.10)
│   │   ├── ns.py                      # câu đọc + nhiễu ở SNR cho trước; chấm khe ns: nhiễu bị dìm, tiếng nói mất,
│   │   │                              #   bằng đúng gain áp riêng vào từng phần (§3.9)
│   │   ├── spatial.py                 # cảnh chuẩn của room.py qua doa, gsc, bss và trộn trần: lỗi góc theo SNR,
│   │   │                              #   RT60, vùng góc; SIR, SDR (§3.6–3.8)
│   │   ├── compare.py                 # bàn so §3.16: prepare dựng mục vào interim/scenes/afe_compare/, render dựng
│   │   │                              #   biến thể pc_*, score chấm mọi biến thể bằng một thước → afe/compare.md
│   │   ├── refs.py                    # gọi ml/afe_ref/<bộ>/run.py và ml/spk_ref/<bộ>/run.py qua uv run với một
│   │   │                              #   lô JSON: dìm nhiễu tham chiếu, DNSMOS, embedding người nói
│   │   ├── speaker.py                 # khảo sát §3.17: cửa sổ lệnh của chủ repo và của người lạ mô phỏng qua
│   │   │                              #   bộ trích tham chiếu; EER, phần chủ repo giữ ở 1% người lạ qua
│   │   ├── swift_pitch.py             # ba chiều cao độ của một phiên bằng SwiftF0, thang như Kaldi: lượt thử
│   │   │                              #   `pitch_source` của §3.11, gói swift-f0 ở extra `swiftf0` của pyproject
│   │   ├── device.py                  # ★ đường mô phỏng board: phòng hoặc RIR thật → dàn array.yaml → chênh micro
│   │   │                              #   đã hiệu chuẩn, pcm_shift → dsp.afe.chain → log-mel; dữ liệu học (§1.2)
│   │   ├── walk.py                    # cảnh định vị có đáp án (§3.20): IMU 100 Hz trên đầu và GPS 1 Hz cho từng
│   │   │                              #   tình huống đi, đứng, chạy, xe, mất sóng, lỗi IMU; chấm dsp.nav.chain
│   │   ├── navlog.py                  # nhật ký thô của board (NAV) và vết mốc: đọc, phát lại qua dsp.nav.chain, chấm
│   │   └── inputs.py                  # file đầu vào dưới data root mà split, mô phỏng và phiên board của
│   │                                  #   server.yaml đọc, để chép lên máy chủ huấn luyện (§4.4.2)
│   │
│   ├── tts/                           # ★ tiếng tổng hợp cho mọi nhánh: dương và âm bản của wake và command (E11-T7),
│   │   │                              #   tiếng nguồn của synth (§3.13); không biết nhánh nào gọi nó
│   │   ├── engines.py                 # gọi ml/tts/<bộ>/run.py qua uv run: giọng có sẵn, sinh theo lô, nghe lại (bản
│   │   │                              #   CTranslate2 int8 chỉ lấy chữ cho việc cắt mẩu); căn mốc bằng MFA trong Docker
│   │   └── clips.py                   # giọng nhân bản từ kho có chữ, giọng mẫu từ người nói học mà nhánh gọi đưa vào;
│   │                                  #   dựng yêu cầu giọng có sẵn và giọng nhân bản; sinh → nghe lại → dòng manifest:
│   │                                  #   chữ bộ nghe kiểm đọc ra và độ chênh log-xác suất với chữ phải nói, kể cả dấu
│   │
│   ├── dsp/                           # ── THUẬT TOÁN THUẦN, soi gương firmware 1:1 ──
│   │   ├── spec/{fft.py, window.py, stft.py, mel.py, pitch.py, spk_fbank.py, swift_front.py, swift_dims.py,
│   │   │         silero_front.py}
│   │   │                              # ★ dsp_spec; spk_fbank: khâu đặc trưng của b0 (§3.17); swift_front: ba STFT
│   │   │                              #   và 128 dải log-tần số vào CNN của SwiftF0; swift_dims: ba chiều cao độ
│   │   │                              #   thang Kaldi từ cao độ và độ tin của SwiftF0, chạy dòng (§3.11);
│   │   │                              #   silero_front: bốn phổ độ lớn 256 điểm mỗi lượt vào mạng `vad` (§3.10)
│   │   ├── afe/{hpf.py, balance.py, aec.py, doa.py, gsc.py, bss.py,
│   │   │        ns_omlsa.py, vad.py, agc.py, chain.py}                # ★ dsp_afe
│   │   ├── nav/{attitude.py, steps.py, fuse.py, chain.py, emit_golden.py}  # ★ dsp_nav (§3.20): tư thế, bước
│   │   │                              #   chân và trạng thái, EKF vị trí; chain.py là cả đường của chip từ mẫu thô và
│   │   │                              #   bản GPS; emit_golden.py → contracts/golden/nav/
│   │   └── emit_golden.py             # → contracts/golden/{spec,afe}/…
│   ├── lang/{normalize.py, g2p.py, lexicon.py, emit_golden.py}        # ★ lang_vi
│   ├── subtitle/{hear.py, pauses.py, tokens.py, punct.py, numbers.py, cues.py, transcript.py}   # phụ đề ở máy chủ
│   │                                  #   (§3.21, §10.8): từ của bộ nghe, khoảng lặng trên tiếng, mảnh WordPiece, dấu,
│   │                                  #   viết hoa và điểm cắt bằng ONNX, số viết chữ số, cắt câu, và cả chuỗi từ tiếng tới
│   │                                  #   câu phụ đề; service asr dùng lại
│   │
│   ├── tasks/                         # ── MÔ HÌNH HỌC, mỗi nhánh một thư mục độc lập ──
│   │   │   Cùng khuôn: README · model/ · data.py · train.py · eval.py · quant.py · postproc/
│   │   │   ★ postproc/ là phần phải khớp 1:1 với ai_engine/src/<nhánh>/, kiểm bằng golden
│   │   ├── ns/{README.md, data.py, gpu_mix.py, model/{rnnoise.py, nsnet.py}, postproc/{bands.py ★, bins.py ★}, gtcrn.py,
│   │   │    gtcrn_mirror.py ★, ulunas.py, ulunas_mirror.py ★,
│   │   │    train.py, eval.py, quant.py}   # hai ứng viên học trong một lượt trên cùng batch (§3.9); data.py
│   │   │                              #   dựng split ns/v<n>, kho giải mã sẵn và bộ trộn lúc học: công thức
│   │   │                              #   từng ví dụ (rút, đọc) và phép lọc numpy float64 của tập giữ lại;
│   │   │                              #   gpu_mix.py lọc cả batch học trên GPU, float32; postproc: dải của
│   │   │                              #   RNNoise-16k, log công suất và gain từng vạch của NSNet-16k; eval.py
│   │   │                              #   chấm sàn và các ứng viên trên cùng vật liệu, mạng vào khe ns của
│   │   │                              #   dsp.afe.chain như một hàm, dsp/ không biết nó; bench chấm từng epoch
│   │   │                              #   trên các mục trộn thu qua board của bàn so §3.16
│   │   ├── wake/                      # TCN; postproc/smooth.py ★; candidates.py chấm từ đánh thức trên kho (E11-T5)
│   │   │                              #   bằng core/phrases.py; synth.py chọn chữ, giọng, seed, tốc độ cho dương và
│   │   │                              #   âm bản gần âm (cụm của core/phrases.py) rồi sinh qua srpipe/tts vào
│   │   │                              #   interim/wake/synth_{pos,neg,hard}/ (E11-T7); ngưỡng độ chênh đặt trên âm bản
│   │   │                              #   gần âm, để chỉ 1% lọt thành dương; data.py dựng split wake/v<n> (§1.3), mẩu
│   │   │                              #   dương người thật lấy từ kho trích hf_extract; said.py chấm từng mẩu TTS bằng mạng
│   │   │                              #   command: nó có đọc đúng chữ của nó không, cho synth select
│   │   ├── command/                   # hai đường sau một hợp đồng (§3.12, ADR-0012); phần chung nằm ở gốc
│   │   │   ├── README.md  ├── backend.py   # giao diện chung: cửa sổ đặc trưng → lệnh hoặc từ chối, kèm ba điểm
│   │   │   ├── eval.py                # thước Cửa 3 cho cả hai đường, trên tập thu qua board
│   │   │   ├── synth.py               # TTS của lệnh cho cả hai đường (E11-T7): dương, âm bản gần âm, nửa lệnh, qua
│   │   │   │                          #   srpipe/tts và core/phrases.py vào interim/command/synth_{pilot,pos,neg}/
│   │   │   ├── kws/{model/, data.py, train.py, quant.py, postproc/}   # DS-CNN; data.py dựng split command_kws/v<n>
│   │   │   │                          #   và đặc trưng processed/command_kws/; postproc/ ★ softmax và luật từ chối
│   │   │   ├── ctc/{data.py, model/{encoder.py, attention.py, constraints.py, skips.py}, train.py, quant.py, qat.py, probe.py,
│   │   │   │        tone_flip.py, watch.py, postproc/ctc_score.py ★}
│   │   │   │                          # phần chung của ctc và rnnt cộng phần giải CTC: encoder kiểu MultiNet7,
│   │   │   │                          #   lượt học RNN-T cộng CTC, constraints.py chỗ đặt Whitener và Balancer, skips.py phần bỏ ngẫu nhiên lúc học
│   │   │   │                          #   của §3.12 trong mạng lúc học; data.py dựng split command/v<n>, bỏ lệnh chưa
│   │   │   │                          #   học khỏi tập học (§1.3); quant.py dựng thang §3.14, lệnh con ptq, int16,
│   │   │   │                          #   qat; qat.py vòng học CTC của bậc 4; probe.py bản dò board E11-T12;
│   │   │   │                          #   tone_flip.py ba phép kiểm thanh của §3.11 (lật F0 trên val, đổi F0 trên
│   │   │   │                          #   giọng chủ repo, thanh đúng theo vị trí); watch.py chấm từng mốc của
│   │   │   │                          #   lượt học khi nó vừa ghi ra
│   │   │   └── rnnt/{model/transducer.py, quant.py, probe.py, postproc/rnnt_search.py ★}
│   │   │                              # phần riêng của rnnt (ADR-0016): mạng dự đoán và bộ nối kiểu MultiNet7;
│   │   │                              #   quant.py dựng thang §3.14 cho ba đồ thị: encoder kèm phép chiếu khung,
│   │   │                              #   mạng dự đoán đọc ngữ cảnh one-hot, bộ nối hai đầu vào; probe.py bản dò
│   │   │                              #   board của ba đồ thị và của quyết định; chấm chính xác trên cây lệnh
│   │   ├── speaker/{quant.py, probe.py, postproc/score.py ★}   # đường chip §3.17, đi như ctc: quant.py lệnh con
│   │   │                              #   import nhập ReDimNet2 b0 học sẵn của khảo sát theo bản ghim thành một run
│   │   │                              #   (model.pt cùng mã mạng), ptq dựng thang §3.14 vào <run>/int8/, deploy đặt
│   │   │                              #   ngưỡng trên đường chip mô phỏng, giữ bản deploy trong run và khoá hàng,
│   │   │                              #   use cài lại một biến thể; probe.py bản dò board của một hàng và cả
│   │   │                              #   chuỗi PCM → điểm; score.py chuẩn hoá, mẫu giọng, điểm, ngưỡng
│   │   ├── punct/{data.py, human_cues.py, heard.py, model.py, train.py, habits.py, export.py}   # dấu câu, viết hoa, chỗ cắt của phụ đề (§3.21), chạy
│   │   │                              #   ở máy chủ: heard.py nghe LSVSC bằng bộ nghe của service, habits.py fit khoảng
│   │   │                              #   ngắt và nhịp câu phụ đề
│   │   ├── pitch/{model.py, quant.py, probe.py, postproc/decode.py ★}   # SwiftF0 lên chip §3.11: model.py
│   │   │                              #   CNN của SwiftF0 viết lại bằng torch, nạp trọng số từ ONNX; quant.py lệnh
│   │   │                              #   con import nhập model.onnx theo bản ghim thành một run, ptq dựng thang
│   │   │                              #   §3.14, deploy xuất một hàng chạy dòng cùng bảng front end vào
│   │   │                              #   firmware/models/pitch/; probe.py bản dò board của một hàng trên một cửa
│   │   │                              #   sổ cố định; decode.py giải cao độ và độ tin từ đầu ra của mạng
│   │   ├── vad/{model.py, quant.py, probe.py}   # Silero VAD lên chip §3.10: model.py mạng viết lại bằng torch,
│   │   │                              #   nạp trọng số từ ONNX; quant.py lệnh con import nhập ONNX theo bản ghim
│   │   │                              #   thành một run, ptq và mixed dựng thang §3.14 chạy dòng có trạng thái,
│   │   │                              #   timing, same-int8; probe.py bản dò board của một hàng qua nhiều lượt
│   │   ├── detect/{data.py, quant.py, eval.py, pack.py, probe.py, postproc/{decode.py ★, quality.py ★}}   # §3.18: data.py
│   │   │                              #   nhận gói của server (model.pt và data/ khuôn YOLO), letterbox của
│   │   │                              #   chip; quant.py gọi detect_ref xuất ONNX rồi lượng tử theo quy trình
│   │   │                              #   YOLO26 của Espressif; eval.py chấm mAP float và int8; pack.py đóng
│   │   │                              #   ảnh thị giác cho vision_0; probe.py dựng ảnh thử, CRC tensor ra và
│   │   │                              #   khung kỳ vọng cho app thử; decode.py là hậu xử lý của YOLO26
│   │   └── synth/                     # chỉ khi E12-T1 chọn mạng
│   │
│   ├── metrics/{sisdr.py, stoi.py, pesq.py, erle.py, doa_err.py, det.py, mic_pair.py, vad.py, pitch.py, nav.py}
│   ├── compress/quant/                # đường torch → chip của §3.14, mỗi bước một file
│   │   ├── onnx_export.py             # torch → ONNX như ESP-PPQ đọc, kiểm onnxruntime khớp torch
│   │   ├── ptq_espdl.py               # bậc 1–2: ESP-PPQ lượng tử, mô phỏng int8 trên máy tính
│   │   ├── mixed_espdl.py             # bậc 3: xếp tích chập theo sai số từng lớp, chọn lớp int16
│   │   ├── qat_espdl.py               # bậc 4: học tiếp đồ thị qua lượng tử giả, chép sang đồ thị lô 1
│   │   ├── export_espdl.py            # ghi .espdl (chạy dòng, mẫu thử) và đồ thị native
│   │   ├── espdl_shapes.py            # phát lại hình dạng esp-dl dựng trên .info vừa xuất, chặn đồ thị chip không dựng nổi
│   │   ├── espdl_replay.py            # chạy .espdl chạy dòng trên số nguyên, từng bước như chip, so với mô phỏng cả chuỗi
│   │   ├── espdl_profile.py           # xếp module theo thời gian đo trên board, gắn nhãn đường chậm của esp-dl S3
│   │   └── esp_ppq_patches/           # vá lỗi ESP-PPQ 1.3.11, mỗi bản vá một hàm ghi lỗi, triệu chứng trên board
│   │       │                          #   và test ghim nó; chỉ nhánh khai `esp_ppq_patches` trong config mới bật
│   │       ├── __init__.py            # bảng tên → bản vá, applied(), các tên module khác đọc
│   │       ├── base.py                # hằng số chip và hàm đồ thị mọi bản vá dùng chung
│   │       ├── quantise.py            # vá lúc lượng tử, viết lại trước lượng tử
│   │       ├── simulate.py            # mô phỏng float32 như từng nhân S3 của esp-dl
│   │       ├── layout.py              # bản vá xuất vẫn giữ op của esp-dl: bố cục, lượng tử, cột gộp, lát cache
│   │       └── ops/<op>.py            # mỗi op riêng của ai_engine một module, cùng tên espdl_<op>.cpp
│   └── export/{pack_models.py, update_lock.py, espdl_ops.py}   # espdl_ops: phép và nhân esp-dl của khoá (ADR-0056)
│
├── tts/<bộ>/{pyproject.toml, uv.lock, run.py}  # mỗi bộ TTS và bộ nghe kiểm (asr) một dự án uv riêng, ghim bản:
│                                      #   phụ thuộc của chúng đá nhau và đá torch của srpipe; srpipe/tts gọi qua uv run
├── afe_ref/<bộ>/{pyproject.toml, uv.lock, run.py}   # nsnet2, rnnoise, gtcrn, dnsmos (§3.16), kaldi_pitch (§3.11,
│                                      #   chỉ run.py, chạy trong image của bộ căn mốc vì cần Kaldi gốc): như
│                                      #   tts/; trọng số tải vào cache/ theo commit ghim và sha256
├── spk_ref/<họ>/{pyproject.toml, uv.lock, run.py}   # ecapa, speakerlab, redimnet: bộ trích embedding người
├── spk_ref/redimnet/export.py    # make speaker-onnx: ReDimNet ghim xuất ONNX cho asr, kiểm khớp torch trước khi ghi (§10.18)
│                                      #   nói của khảo sát §3.17, cùng khuôn afe_ref/
├── detect_ref/ultralytics/{pyproject.toml, uv.lock, run.py}   # §3.18: xuất ONNX từ model.pt của server bằng
│                                      #   Ultralytics ghim bản, đối chiếu với model.pt; srpipe không import nó
├── scripts/                           # đánh số theo thứ tự chạy; mỗi script một việc
│   ├── 10_prepare.sh  ├── 11_scenes.sh
│   ├── 20_train_ns.sh ├── 21_train_wake.sh ├── 22_train_command.sh ├── 23_train_synth.sh
│   ├── 30_quantize.sh ├── 40_export.sh     ├── 41_emit_golden.sh
│   ├── 50_pack_and_flash.sh               └── 60_eval_board.sh
├── data/{README.md, manifests/, splits/}   # ✅ chỉ siêu dữ liệu; dữ liệu ở SRPIPE_DATA_ROOT (§4.4.1)
├── artifacts/                         # ❌ gitignore — mỗi run một thư mục
└── tests/                             # pytest; mỗi golden có một phép kiểm đối chứng âm;
                                       #   test_splits.py chạy luật §1.3 trên mọi split đã commit;
                                       #   test_esp_ppq_patches_<module>.py mỗi module của esp_ppq_patches/,
                                       #   esp_ppq_cases.py các mạng và phép tính kiểu esp-dl chúng dùng chung;
                                       #   conftest.py dời lock và firmware/models sang thư mục tạm cho mọi test
```

**`dsp/` và `lang/` là thuật toán thuần, `tasks/` là mô hình học** — đúng đường ranh của firmware
(§4.5.4). Một file trong `dsp/` import từ `tasks/` là lỗi: bản thuần không được biết mạng tồn tại.

**Bản soi gương viết trước bản C** (TỔNG QUAN §5.3 bước 1). Bản C khớp bản Python, không phải ngược lại.

Mỗi lần huấn luyện ghi vào `artifacts/<nhánh>/runs/<ngày>_<gitsha>_<cfghash>/` (đúng cấu hình ấy học lại trong
ngày thì thêm `_2`, `_3`) kèm `config.resolved.yaml`, `split.lock`, `env.txt`, như repo face attendance. Model
học sẵn đưa xuống chip vào đúng chỗ ấy, nhập thành một run với `split.lock` rỗng vì không học ở đây
(`speaker`, §3.17).

#### 4.4.1 `ml/data/` — dữ liệu

Hai câu hỏi, hai cách chia:

| Câu hỏi | Trả lời | Vì sao |
|---|---|---|
| Nằm ở đâu? | **Siêu dữ liệu** (`README.md`, `manifests/`, `splits/`) ở `ml/data/` trong repo, commit. **Dữ liệu** (`raw/`, `interim/`, `processed/`, `cache/`) ở `SRPIPE_DATA_ROOT`, không bao giờ vào git | kho tiếng hàng trăm GB nằm ổ khác; thứ để dựng lại kết quả thì phải đi theo commit |
| Chia thế nào? | `raw/` theo **loại vật liệu**; từ `interim/` trở đi theo **nhánh** | một kho tiếng phục vụ nhiều nhánh — Common Voice là dữ liệu học của `command` và âm bản của `wake`, VIVOS là tiếng sạch để trộn của `ns` lẫn tập thử của `command` — nên tải một lần; xử lý và chia tập thì mỗi nhánh một kiểu |

```
ml/data/                                   # trong repo — chỉ siêu dữ liệu, ✅ commit
├── README.md                              # cái gì nằm ở đâu, lệnh nào sinh ra
├── manifests/                             # một file cho một kho, cùng bố cục với raw/
│   ├── speech/{common_voice_vi, vivos, fpt_open, vlsp, bud500, lsvsc, speech_massive_vi, vimd}.yaml
│   ├── noise/{musan, demand, dns, speech_commands, fsd50k, qut_noise, sounds_of_home}.yaml
│   ├── rir/openslr28.yaml
│   ├── device/board_b.csv                 # ★ mỗi phiên thu qua board một dòng
│   └── device/tinyai.yaml                 # bản thu của tinyai-signal chép tay vào raw/: nguồn, sha256, kênh, nội dung
└── splits/                                # mỗi nhánh một thư mục, mỗi phiên bản một thư mục con
    ├── ns/v1/{train, val, test}.txt + SPLIT.md
    ├── wake/v1/{train, val, test_pos, test_neg}.txt + SPLIT.md
    ├── command/v<n>/{train_<kho>, val, test}.txt + SPLIT.md   # đường ctc; train một file mỗi kho
    ├── command_kws/v1/{train*, val*, test*}.txt + SPLIT.md   # đường kws: lớp lệnh, other, silence (§3.12)
    ├── synth/                             # chỉ khi E12-T1 chọn mạng
    └── device/v1/{calib_ns, calib_wake, calib_command, test_device}.txt + SPLIT.md

$SRPIPE_DATA_ROOT/                         # ổ ngoài — ❌ không bao giờ vào git
├── raw/                                   # CHỈ ĐỌC; theo loại vật liệu
│   ├── speech/<kho>/  noise/<kho>/  rir/<kho>/   # đúng như lúc tải về
│   ├── device/board_b/<phiên>/            # ★ thu qua board; phiên = <yyyymmdd>_<phòng>_<nnn>
│   │   ├── ch0.wav  ch1.wav  [ref.wav]    # 16 kHz int16, đúng như stream_rx ghi
│   │   ├── session.json                   # nhãn của phiên, trường ở bảng dưới
│   │   └── gaps.txt                       # các đoạn hở seq
│   └── device/tinyai/                     # bản thu hai kênh của tinyai-signal, chép nguyên; chỉ cho bàn so §3.16
├── interim/                               # sinh lại được từ raw/; từ đây theo nhánh
│   ├── scenes/<bộ>/                       # cảnh dựng có nhãn (E4-T4) cho doa gsc bss ns; kho phòng của E4-T8;
│   │                                      #   afe_compare/<mục>/: input.wav, item.json, <biến thể>.wav (§3.16)
│   ├── screen/                            # sàng lọc (§1.2): measures/<kho>.tsv số đo mọi mẩu, rejects.tsv mẩu loại
│   └── {ns, wake, command, synth}/        # đã cắt, lấy mẫu lại, trộn, căn nhãn; TTS ở <nhánh>/synth_*:
│                                          #   wake/synth_{pos,neg,hard}, command/synth_{pilot,pos,neg} chung hai đường
├── processed/{ns, wake, command, command_kws, synth}/   # đặc trưng, shard sẵn sàng nạp; command_kws: của split
│                                          #   command_kws, tách khỏi đặc trưng của đường ctc
└── cache/                                 # xoá lúc nào cũng được; listen/afe_compare/: bản nghe đã cân độ to
```

**Bản thu qua board vào `raw/`** vì nó là nguồn gốc, như một kho vừa tải về: `host/session.py` ghi thư
mục phiên và thêm một dòng vào `manifests/device/board_b.csv` (E13-T3). Không script nào của `srpipe`
ghi vào `raw/`. Tiếng tổng hợp bằng TTS trên máy tính sinh lại được bằng một lệnh, nên nằm ở
`interim/<nhánh>/synth_*`, không ở `raw/`.

| `kind` của phiên | Là gì | Vào split của |
|---|---|---|
| `wake` | người nói đọc từ đánh thức | `wake` |
| `cmd` | câu lệnh | `command`, `command_kws` |
| `neg` | lời nói thường, âm bản gần âm | `wake` (âm bản), `command` và `command_kws` (từ chối) |
| `noise` | nhiễu phòng, không người nói (TỔNG QUAN V5.3.2) | `ns`, tăng cường, lớp `silence` của `command_kws` |
| `probe` | thu thử để kiểm đường thu | **không nhánh nào** |

`session.json` mang `session`, `board`, `fw` (`PROJECT_VER` + commit), `grid_hash`, `pcm_shift`, `kind`,
`spk` (`spk_NNN`, `null` với `noise`), `consent` (mã phiếu, `null` với `noise`), `room`, `distance_cm`,
`doa_deg`, `prompt` (chữ đã đọc), `start_utc`, `seq_gaps`, `first_seq` (`seq` của mẫu đầu, tức bước mà log của
board đếm, để dựng lại cửa sổ của một quyết định từ luồng tiếng). `board_b.csv` lặp lại các cột ấy trừ `first_seq` để
lọc mà không mở từng phiên, thêm `duration_s` và `sha256` của `ch0.wav`. Bảng tên thật ↔ `spk_NNN` và bản quét
phiếu đồng ý nằm **ngoài repo và ngoài `SRPIPE_DATA_ROOT`** (§1.4, E11-T2).

Manifest của một kho, ví dụ `manifests/speech/vivos.yaml`:

```yaml
name: vivos
source_url: https://ailab.hcmus.edu.vn/vivos
downloaded: 2026-10-01
license: CC BY-NC-SA 4.0
sha256: {vivos.tar.gz: 3fedf70d…}
counts: {hours: 15.7, speakers: 65, utterances: 12420}
consumed_by: [command]
notes: phi thương mại — ràng buộc lan sang model (§1.4)
```

**Một dòng split** là TSV bốn cột `item  spk  room  origin`: `item` là đường dẫn so với `raw/` hoặc
`interim/`, hay `<parquet>#<dòng>` với kho đóng gói parquet; dòng `synth` so với `interim/`, mọi dòng khác so với `raw/`; `spk` là mã người nói của kho hoặc `spk_NNN`, `-` với nhiễu; `room` là phòng thu với bản của
board, `-` với kho công khai; `origin` là `public` | `board` | `synth` | `scene` | `web` (bản thu trên trang thu mẫu của
web, §10.7). Một file tự đủ để kiểm luật mà không mở dữ liệu. `SPLIT.md` ghi luật, seed, lệnh sinh, và một dòng
`- <file>: <sha256>` cho mỗi file của phiên bản.

`ml/tests/test_splits.py` chạy `srpipe/core/splits.py` trên mọi split đã commit; mỗi luật có một ca đối
chứng âm cố ý vi phạm:

| Luật §1.3 | Phép kiểm trong một thư mục phiên bản |
|---|---|
| tách theo người nói | một `spk` khác `-` chỉ nằm ở một vai — `train`, `val`, `calib`, `test`: phần tên file trước dấu `_` đầu tiên |
| tiếng tổng hợp không vào tập thử | không dòng `synth` trong file tên bắt đầu `test` |
| hiệu chuẩn int8 tách khỏi tập thử | `calib_*` và `test*` không chung `item` |
| tập thử có phòng lạ | nếu `test*` có dòng `board`, ít nhất một `room` của nó không có trong `train*` |
| dựng lại được | sha256 trong `SPLIT.md` khớp từng file `.txt` |

#### 4.4.2 Chạy trên máy chủ huấn luyện

Máy chủ huấn luyện của công ty (CadPro ML, dự án âm thanh ESP_SR; dữ liệu theo §1.4 luật 5) chạy lệnh `make` của repo ở
một commit đã chọn trên máy GPU. Nền tảng lo hàng đợi, GPU, log và huỷ job; mọi bước là code của repo, không có code nào
riêng cho máy chủ, nên cùng một lệnh chạy như nhau ở máy phát triển và ở đó.

| | Máy chủ | Máy phát triển |
|---|---|---|
| Code | bản sao repo từ Gitea, nút "Đồng bộ repo"; job checkout đúng commit | cây làm việc |
| Môi trường | `ml/uv.lock`, torch của image NVIDIA thay bản ghim | `ml/uv.lock` |
| Dữ liệu | `/data/ext/esp-sr/data`, là `SRPIPE_DATA_ROOT`, cùng bố cục §4.4.1 | `SRPIPE_DATA_ROOT` của `ml/.env` |
| Kết quả | `/data/ext/esp-sr/artifacts`, là `ml/artifacts`: `RUN=` và `RESUME=` dùng chung giữa các job | `ml/artifacts` |

**Chạy ở máy chủ:** mọi bước từ file âm thanh đã có tới int8 — sàng lọc (`screen`), cắt split (`splits`,
`wake-noise-split`), dựng đặc trưng qua mô phỏng board (`wake-features`, `ctc-features`), học (`*-train`), lượng tử
(`*-ptq`, `ctc-qat`), chấm (`wake-board`, `wake-noise`, `ctc-thresholds`, `command-eval`), và `make test`.

**Không chạy ở máy chủ:** lệnh cần board hay ESP-IDF; tổng hợp TTS (`*-synth`) và cắt `spans`, vì chúng cần Docker và model
TTS — chạy ở máy phát triển, file âm thanh chúng sinh ra lên máy chủ như mọi đầu vào khác; `punct-init`, `punct-split`,
`punct-heard`, vì chúng tải trọng số, đọc kho phụ đề và chạy bộ nghe của service — `cache/punct/` và `processed/punct/` chúng
ghi ra lên máy chủ như đầu vào đã dựng; `*-deploy` ghi `firmware/` và
`contracts/`, nên trên máy chủ chỉ ra `repo.diff` của job, commit ở máy phát triển; bản xuất cho S31 deploy trong repo
`esp-sr-s31`.

**Danh mục lệnh** nằm trong repo, ở `ml/configs/common/server_goals.json`, khuôn do repo quyết (chủ repo 04/12: hệ web
của mình chạy chuỗi học, không chờ khuôn của nền tảng): mỗi lệnh một dòng gồm tên lệnh đúng như `Makefile`, nhóm, có cần
GPU không, các tham số hay dùng; mô tả không chép mà đọc từ chú thích `##` của lệnh ấy trong `Makefile`. Nơi chạy đọc nó
ở đúng commit của job, nên thêm hay bỏ một lệnh là một commit của repo, và commit cũ chạy với đúng danh mục của nó. Danh mục chỉ kê lệnh của nhóm chạy ở máy chủ; một test kiểm mọi lệnh
trong đó có ở `Makefile` và không lệnh nào thuộc nhóm không chạy ở máy chủ, đối chứng âm là một lệnh `fw-*` cố ý thêm
vào. Danh mục chỉ để hiện lệnh và chặn chạy nhầm; ranh giới an toàn là môi trường job của nền tảng: không mạng ngoài,
chỉ ghi `/data/ext/esp-sr/data`, `/data/ext/esp-sr/artifacts` và thư mục của job.

Cùng file kê các **chuỗi học** (§10.9): tên, nhóm, một dòng mô tả, tham số hay dùng, và các bước theo thứ tự, mỗi bước
là một lệnh của danh mục. Một bước có thể ra run (`"run": "makes"`, nhiều nhất một bước mỗi chuỗi), nhận run của bước ấy
(`"run": "takes"`, chỉ sau bước ra run), hay cần một giá trị người chọn (`"needs": ["ROW"]`, tên nằm trong tham số của
chuỗi). Chuỗi còn khai mô hình nó học (khoá của `contracts/models.lock.json`), các giá trị nó cố định cho mọi bước
(`"fixed"`, như hàng int8 `ROW=` nó xuất), bước ra bảng hàng int8 (`"ladder": true`), bước ghi `firmware/`
(`"deploys": true`) và bước phát hành (`"release": true`, chỉ sau một bước `"deploys"`: `worker` gửi ảnh nó đóng lên
`api`, §10.9). Lệnh tự gửi lên hệ web (`release`, `models-release`) không vào danh mục. Lệnh khai `"dataset": true`
nhận `DATASET=<thư mục>` của một dataset web đã đóng băng: `worker` chép dataset ấy xuống `raw/app/` trước khi chạy nó,
và `api` chỉ tạo job ấy từ trang dataset (§10.9). Lệnh khai `"datasets": true` (`app-join`) nhận `APP=<thư mục>,…` của
nhiều dataset, `worker` chép hết rồi mới chạy; bước của nó khai `"app": true`, đứng đầu chuỗi, và `api` bỏ bước ấy khi
không dataset nào được bật cho mô hình (§10.9). Lệnh khai `"resumes": "<file trong run>"` (`ctc-train`, `ns-train`) bị dừng thì lưu
trạng thái vào file ấy và học tiếp bằng `RESUME=<run>`; `worker` dùng nó khi phải trả job về hàng (§10.13). Dữ liệu học
của chuỗi khai thêm `split_keys`, mọi khoá config trỏ split mà các bước sau đọc, và với `wake` khoá giữ từ đánh thức
(`word`), để `api` biết chụp dataset nào.
Chuỗi bắt đầu từ dựng đặc trưng, không từ cắt split: `splits` đổi split đã commit (§1.3), nên nó là một lệnh lẻ
có chủ đích. Test của danh mục kiểm thêm mỗi bước là lệnh của danh mục và luật ra trước nhận, đối chứng âm là một bước
không có trong danh mục.

Mọi lệnh chạy ở máy chủ giữ năm luật:
1. Chỉ đọc file trong repo và dưới `SRPIPE_DATA_ROOT`, không mạng ngoài, không đường dẫn nào khác (§4.9). Một bước cần
   thứ khác thì thứ ấy phải thành file đầu vào trước: bảng đơn vị câu cho nhánh CTC nằm cạnh bản dựng (`units.json`),
   không liệt kê kho thô lúc học. Tải kho từ nguồn ngoài của Nhập kho (§10.9) là bước nhận dữ liệu của `worker`, chạy
   trước `make` và ngoài mọi lệnh học; máy nhận job ấy phải ra được Internet (máy chủ CadPro chưa kiểm 🔬).
2. Tham số chỉ qua biến make dạng `TÊN=giá trị`, tên chữ hoa (`RUN=`, `ROW=`, `SET=`, `RESUME=`, `SRPIPE_CHIP=`…), nên
   ô tham số của nền tảng nhận tự do mà không phải biết từng lệnh. Số worker của bước dựng theo máy chạy nó:
   `SET="simulate.workers=N"`, không sửa config.
3. Huỷ job là SIGINT: lượt học dừng sau bước đang chạy, lệnh nào nhận `RESUME=` chạy tiếp được; bước dựng làm tiếp từ
   các shard đã xong.
4. Học tất định: cùng seed cùng máy cho cùng trọng số. Hai máy GPU khác nhau chỉ cho kết quả gần nhau, nên so hai biến
   thể thì chạy cả hai trên cùng một máy.
5. Trước lần dựng đặc trưng đầu tiên trên một CPU mới, `make test` chạy ở đó: bản soi gương dịch bằng numba phải khớp
   golden trên chính CPU ấy, không thì đặc trưng của hai máy lệch nhau.

**Hai chip, một lượt học** (ADR-0046): học float dùng chung; lượng tử, chấm int8 và dựng đặc trưng có cao độ từ model
int8 thì chạy một lần cho mỗi chip, `SRPIPE_CHIP=esp32s31` cho S31. Kết quả của S31 nằm ở `<run>/int8_esp32s31/` cạnh
`int8/` của S3; bản dựng phụ thuộc chip mang hậu tố chip (`processed/command/<version>_esp32s31`). Deploy và đóng gói
cũng theo chip của tiến trình (ADR-0053): mỗi chip một khoá và một thư mục model, nên bản xuất cho S31 không bao giờ ghi
đè bản của S3 (§6.3).

**Dữ liệu lên máy chủ** chỉ là file đầu vào: `raw/` cùng các file âm thanh ở `interim/` mà máy chủ không sinh lại được
(đoạn `spans`, clip TTS); `processed/` dựng lại ở đó. `configs/common/server.yaml` kê split, cấu hình mô phỏng, manifest
phiên board và thư mục cần; `make server-data` gọi `srpipe.scenes.inputs` liệt kê đúng các file chúng đọc — mẩu trong
split, cả các nhóm tiếng nền mà mô phỏng rút (thiếu một file là bản dựng khác đi), phiên board, kho phòng, kết quả
sàng lọc, chỉ mục của kho trích — rồi rsync danh sách ấy tới đích `SRPIPE_SERVER_DATA` của `ml/.env`. Lượt dưới
`ml/artifacts` mà mô phỏng đọc, tức lượt cao độ có hàng int8 mà `contracts/listen.yaml` chỉ định cho ba chiều cao độ
(§3.11), đi tới `SRPIPE_SERVER_ARTIFACTS`; lượt nào trỏ tới bằng `SET=` mà không qua config đã commit thì phải kê thêm vào
`server.yaml` hoặc học ngay trên máy chủ. Chạy `make server-data` trên chính máy chủ là phép kiểm: thiếu một file hay một
lượt thì nó báo và trả mã lỗi. Kho thô chỉ lên trọn khi cần sàng lọc hay cắt split mới trên đó.

### 4.5 `firmware/` — ESP-IDF

#### 4.5.1 Ba nguồn code

| Nguồn | Nằm ở | Git | Khai báo bằng |
|---|---|---|---|
| ESP Component Registry | `managed_components/` | ❌, ✅ `dependencies.lock` | `idf_component.yml` của **chính component dùng nó** |
| Third-party không có trên registry | `third_party/<name>/` kèm `UPSTREAM.md` | vendor | `EXTRA_COMPONENT_DIRS` |
| Tự viết | `components/` | ✅ | tự động |

| Phụ thuộc | Khai ở | Ghim |
|---|---|---|
| `espressif/dl_fft` | `dsp_spec` | `>=0.7.0,<=0.8.0`, ngoại lệ duy nhất của luật ghim một bản: `esp-dl` 3.3.14 đòi 0.8.0, còn esp-sr 2.5.5 của `espsr_compare` chỉ dựng được với 0.7.0, mà cả hai app cùng dựng `dsp_spec`; file lock của từng app vẫn khoá đúng một bản (sản phẩm 0.8.0). Bản 0.7.0 đo ở E6-T3 (ADR-0002); FFT chọn được bằng Kconfig, không mặc định (ADR-0020) |
| `espressif/esp-dl` | `ai_engine` | `==3.3.14` (E15-T1, `measurements/latency.md` §35: mọi model tiếng nói vẫn khớp từng bit), cặp với ESP-PPQ `==1.3.11` ở `ml/pyproject.toml`; chạy dòng khớp mô phỏng từng bit ở E11-T10 |
| `espressif/mqtt`, `espressif/cjson` | `net_mqtt` | `^`; IDF v6 đã đưa cả hai ra khỏi lõi, `REQUIRES mqtt` trơ fail ở bước giải phụ thuộc |
| `joltwallet/littlefs` | `sys_storage` | `^` |
| `espressif/mdns` | `net_wifi` | `^1.15.1`; IDF v6 không có mDNS trong lõi |
| `espressif/esp32-camera` | `drv_camera` | `==2.1.7`, kéo theo `esp_jpeg` |
| `espressif/esp_new_jpeg` | `svc_vision` | `==1.0.2`, bản `esp-dl` kéo về; thu về cỡ bất kỳ bội 8 lúc giải, nhanh hơn `esp_jpeg` của `esp32-camera` |
| `silero-vad` | `ml/pyproject.toml`, extra `silero` | `==6.3`: chỉ để lấy file ONNX của nhánh `vad` (§3.10), sha256 ghim thêm ở `vad.yaml` |
| `espressif/esp-sr` | **chỉ** `test_apps/espsr_compare/main` | `==2.5.5`, bản mới nhất trên registry ngày 30/09; không dựng được trên IDF v6.0.2 thì ghim bản dựng được và sửa dòng này |
| `numba`, `llvmlite` | `ml/pyproject.toml` | `==0.68.0`, `==0.50.0`: các vòng lặp nóng của bản soi gương (bộ giới hạn của `agc`, biquad của `hpf`, bộ lọc tách băng và GMM của `vad`, cả bước của `ns_omlsa` cùng các hàm nghịch đảo, căn, log2, exp2 mà `gsc`, `doa`, `bss` dùng chung, vòng dò lưới của `doa`, biến đổi khoảng cách và đặc trưng theo đường Viterbi của `pitch`) biên dịch JIT, cùng thứ tự phép float32 nên ra đúng từng bit như numpy; LLVM khác bản có thể sinh mã khác |

**Ghim bản chính xác cho mọi thư viện tính toán.** Lý do là bài học đã trả giá ở repo face
attendance: thêm một phụ thuộc bất kỳ làm trình quản lý giải lại cả cây, một thư viện tính toán nhảy
bản, kernel đổi, và số trên board lệch số trên máy tính mà không dòng code nào của dự án đổi. Mọi số
trong `docs/measurements/` chỉ đúng với đúng bản đã đo.

**`espressif/esp-sr` bị cấm ở mọi nơi trừ một app đo.** Toàn bộ lý do tồn tại của repo này là TỔNG QUAN §1: `main`, mọi
component và mọi app khác không được khai nó trong `idf_component.yml`, cũng không `REQUIRES` nó. Ngoại lệ duy nhất là
`firmware/test_apps/espsr_compare/`, app so chuỗi của dự án với AFE của ESP-SR trên cùng board (§3.16); nó ghim bản
chính xác trong `idf_component.yml` của chính nó, và không gì của nó đi vào sản phẩm. `tools/check_layers.py` fail khi
thấy `esp-sr` trong manifest nằm ngoài thư mục ấy, hay trong `REQUIRES` của bất kỳ component nào.

#### 4.5.2 Cây thư mục

```
firmware/
├── CMakeLists.txt                    # project() + PROJECT_VER
├── sdkconfig.defaults                # chung mọi bản dựng
├── sdkconfig.defaults.esp32s3        # riêng chip: PSRAM octal, cache, nhân (§4.5.8)
├── sdkconfig.{dev,bench,prod,ci}     # bốn profile
├── sdkconfig.afe                     # sinh từ modules: của contracts/afe.yaml — module dsp_afe sản phẩm bật
├── sdkconfig.mic1                    # một micro ở khe phải: make product MICS=1 (§2.3, ADR-0042)
├── sdkconfig.board_c                 # chân và micro khe trái của board C: make product BOARD=C (§2.1, §2.2)
├── sdkconfig.secrets                 # ❌ gitignore — mật khẩu broker của bàn thử, nếu có
├── partitions.csv                    # §6.1
├── dependencies.lock                 # ✅
├── .clang-format                     # thụt 4, gần kiểu ESP-IDF; file gen_*.h không đi qua nó
├── conftest.py                       # mọi app pytest trên board B (ON_BOARD nạp): esptool chỉ ghi ảnh khác (§2.1)
│
├── main/
│   ├── CMakeLists.txt  ├── idf_component.yml  ├── Kconfig.projbuild
│   ├── app_main.c                    # gọi app_boot rồi app_tasks_start; in watermark từng task
│   │                                 #   một lần sau khi chạy ổn (§5.5 luật 11)
│   ├── app_boot.{c,h}                # ★ chuỗi khởi tạo, không logic; test_apps/soak dựng
│   │                                 #   đúng chuỗi này, không phải bản chép lại
│   ├── app_tasks.{c,h}               # ★ bảng task tĩnh §5.2, nơi DUY NHẤT tạo task
│   ├── app_wiring.{c,h}              # ★ nơi DUY NHẤT tạo hàng đợi, đệm, cờ §5.3
│   ├── app_sets.{c,h}                # board đang nghe gì: bộ việc, bộ lệnh hay từ điển của một lượt; nhận bộ mới, ghi flash, báo
│   │                                 #   phiên bản đang giữ và danh sách câu giọng (§3.22)
│   ├── app_console.{c,h}             # NVS, hiệu chuẩn, mở luồng tiếng qua USB; Kconfig tắt ở prod
│   ├── app_health.{c,h}              # nhiệt độ chip, lý do khởi động lại, tải từng nhân, phiên bản ảnh model cho
│   │                                 #   heartbeat và status (§7.3)
│   └── app_ota.{c,h}                 # APP_OTA_ENABLE: down/ota thành yêu cầu ở NVS rồi khởi động vào app cứu hộ;
│                                     #   xác nhận firmware mới sau khi tự kiểm (§7.6)
│
├── recovery/                         # app cứu hộ ở khe factory: Wi-Fi + net_mqtt + net_ota + sys_storage, ghi ota_0 hay
│                                     #   models_0 theo yêu cầu ở NVS hay down/ota rồi khởi động về ota_0 (§7.6, ADR-0050)
│   └── main/
│       ├── recovery_main.c           # vòng tải, thử lại, khởi động về ota_0
│       ├── setup.c, setup.h          # trang chọn mạng trên Wi-Fi riêng khi không nối được mạng nào (§7.6)
│       └── setup.html                # trang ấy, nhúng lúc dựng
│
├── components/                       # ── 100% CODE TỰ VIẾT ──
│   ├── common/        [C]   L0  # header thuần: app_err.h, app_events.h, gen_grid.h, gen_array.h, gen_stream.h, gen_units.h,
│   │                            #   gen_listen.h, gen_speaker.h
│   ├── dsp_spec/      [C]   L1  # fft, window, stft, mel, pitch, spk_fbank, swift_front, swift_dims, silero_front —
│   │                            #   thuật toán thuần;
│   │                            #   Kconfig DSP_SPEC_FFT_BACKEND chọn src/fft.c (viết tay, mặc định) hay src/fft_dl.c
│   │                            #   (dl_fft) vào danh sách nguồn
│   ├── lang_vi/       [C]   L1  # normalize, g2p, lexicon — luật ngôn ngữ thuần
│   ├── dsp_nav/       [C]   L1  # định vị cam mũ (§3.20): attitude, steps, fuse — thuần, test máy tính và bộ vàng
│   ├── bsp_board/     [C]   L1  # include/app_config.h: MỌI chân GPIO, một file duy nhất; press.h đếm lần bấm nút, thuần, có test máy tính
│   ├── dsp_afe/       [C]   L2  # hpf balance aec doa gsc bss ns_omlsa vad agc + khe ns
│   ├── drv_audio/     [C]   L2  # I2S song công, 24→16 bit, đếm khung, bắt tràn DMA, bản sao phát
│   ├── drv_led/       [C]   L2  # LED trạng thái và riêng tư
│   ├── drv_camera/    [C]   L2  # OV5640: JPEG, khung ở PSRAM, nghỉ qua SCCB (§3.19)
│   ├── drv_sd/        [C]   L2  # thẻ SD qua SPI, FAT ở /sdcard
│   ├── drv_gps/       [C]   L2  # UART1 RX, NMEA và lọc vị trí thuần (place.h), có test máy tính
│   ├── drv_ir/        [C]   L2  # cảm biến hồng ngoại, lọc rung
│   ├── drv_i2c/       [C]   L2  # bus I2C, mỗi thiết bị một file
│   ├── sys_storage/   [C]   L2  # NVS + LittleFS + mmap ảnh model + ghi khe khi cập nhật (§7.6); sở hữu storage_format.h
│   ├── sys_time/      [C]   L2  # giờ thật từ GPS và host, settimeofday, múi giờ của FAT
│   ├── ai_engine/     [C++] L3  # esp-dl; src/core/ không biết tên model;
│   │                            #   src/core/espdl/: espdl_ops.{cpp,hpp} đăng ký op riêng với esp-dl (§3.14);
│   │                            #     ops/ mỗi op riêng một cặp espdl_<op>.{cpp,hpp}, một-một với
│   │                            #     esp_ppq_patches/ops/<op>.py, cùng các bước float32 kiểu esp-dl mà op dùng
│   │                            #     chung espdl_float.hpp, bản C chuẩn của phép chia và làm tròn espdl_float_ieee.hpp;
│   │                            #     kernels/ nhân PIE <họ>_s8_esp32s3.S đặt tên theo việc chúng làm (depthwise,
│   │                            #     pointwise, pointwise_fused, layernorm, group_norm, softmax, stats, stage_sum, band,
│   │                            #     stem, lut, gemv; bản int16 mang _s16, trọng số int8 trên int16 _w8a16),
│   │                            #     dùng chung giữa các op, cùng macro PIE pie_s8_esp32s3.inc; mỗi nhân một bản C
│   │                            #     thuần <họ>_s8.c, hậu tố _c; op gọi tên không hậu tố của espdl_kernels.hpp,
│   │                            #     impl/{pie_esp32s3,c}/espdl_kernels_impl.hpp nối tên ấy sang bản đã dựng (ADR-0045);
│   │                            #     chip/<IDF_TARGET>/espdl_chip.hpp cỡ dcache, phép chia và làm tròn riêng của chip;
│   │                            #     chip/<IDF_TARGET>/espdl_chip_kernels.h luật số nguyên mà bản C theo: độ rộng
│   │                            #     làn QACC, bố cục bias, làm tròn của nhân, cộng bão hoà;
│   │                            #     runtime/ phần chạy chung của op: vùng RAM nội mượn lúc chạy
│   │                            #     espdl_loan.{cpp,hpp} (§6.5), chuỗi vùng nạp trước vào dcache
│   │                            #     espdl_preload.hpp cùng espdl_preload_<IDF_TARGET>.cpp (§3.14), chia việc của op
│   │                            #     cho hai nhân espdl_split.hpp cùng espdl_split_{one,two}.cpp (§5.1);
│   │                            #   src/{core,ns,wake,command,command_kws,command_ctc,command_rnnt,pitch,speaker,synth,detect,vad}/;
│   │                            #   ns_rnnoise/, ns_nsnet/ ở E9-T5, E9-T11, ns_gtcrn/ ở E9-T16, ns_ulunas/ ở E9-T20, ns_float/ phần float32 chung của
│   │                            #   hai thư mục ấy (số học tự viết, GRU, dense, LayerNorm, ERB thưa, DPGRNN); đường kws dựng vỏ src/command/;
│   │                            #   vad_silero/ Silero VAD ở E9-T14, vỏ trung tính src/vad/;
│   │                            #   Kconfig AI_ENGINE_NS_BACKEND chọn một thư mục ns*, AI_ENGINE_VAD_BACKEND một vad*, AI_ENGINE_COMMAND_BACKEND
│   │                            #   một thư mục command_*, AI_ENGINE_CORES một espdl_split_*, AI_ENGINE_KERNELS các
│   │                            #   .S hay các .c cùng thư mục impl/ của chúng vào danh sách nguồn;
│   │                            #   espdl_ops.<chip>.yml sinh từ khoá model, AI_ENGINE_ESPDL_LISTED trao nó cho esp-dl (§4.5.6)
│   ├── net_wifi/      [C]   L3  # station; Wi-Fi riêng lúc cài, quét, thử mạng rồi mới lưu (§7.2); Kconfig giờ của chúng; tên .local qua mDNS;
│   │                            #   captive_dns.h trả lời DNS của Wi-Fi riêng cho trang của board và trang của app cứu hộ
│   ├── net_mqtt/      [C]   L3  # include/gen_topics.h, gen_payload.h
│   ├── net_stream/    [C]   L3  # TCP khách, đẩy khung theo khuôn contracts/stream
│   ├── net_ota/       [C]   L3  # tải ảnh qua HTTP(S) theo từng khúc vào khe của sys_storage, kiểm sha256 (§7.6)
│   ├── svc_front/     [C]   L4  # thu + sach: drv_audio → dsp_afe (+ ns của ai_engine) → khung sạch
│   ├── svc_listen/    [C]   L4  # nhan: mel → wake → command, bảng lệnh qua lang_vi; src/front_{here,far}.c: front cao độ ở nhân này hay ở nhân 1 (§5.1)
│   ├── svc_speak/     [C]   L4  # noi: synth hoặc ghép mẩu → drv_audio TX
│   ├── svc_report/    [C]   L4  # gui: số liệu → MQTT, khung → net_stream
│   ├── svc_vision/    [C]   L4  # nhin: chụp, lưu thẻ, đẩy ảnh, detect, chấm ảnh thuần (quality.h, test máy tính) (§3.19)
│   ├── svc_note/      [C]   L4  # nhin: lời ghi chú, sb_note → .WAV trên thẻ → up/note (§3.19)
│   ├── svc_voice/     [C]   L4  # nhin: câu giọng trên thẻ, xin khúc thiếu qua MQTT, xoá câu thừa (§3.22); đoạn văn
│   │                              #   đăng ký giọng từ down/enrol vào thẻ (§10.18)
│   ├── svc_web/       [C]   L4  # trang của board: esp_http_server, WebSocket, mật khẩu cài đặt, khuôn web_* (§10.7);
│   │                            #   trang ở www/
│   ├── svc_outbox/    [C]   L4  # nhin: mục trên thẻ, up/record, gửi bù tới down/ack (§3.19); file trên thẻ qua up/file (§3.20)
│   ├── svc_sensors/   [C]   L4  # dong: I2C (IMU, ADC), UART GPS; do: NMEA, hồng ngoại, dsp_nav → up/sensors; vet: thẻ
│   ├── svc_capture/   [C]   L5  # nhin: một lần chụp của ba lệnh, svc_vision, svc_note → svc_outbox (§3.19)
│   ├── svc_journal/   [C]   L5  # dieu: luật các loại việc và lượt làm việc; flow.h thuần, test máy tính (§3.22)
│   └── svc_dialog/    [C]   L5  # máy trạng thái hội thoại §5.4
│
├── third_party/README.md
│   └── webrtc_vad/{LICENSE, UPSTREAM.md}   # nguồn của thuật toán và bảng `vad` (§3.10); không vendor mã
├── models/                           # *.espdl, *.bin gitignore; */meta.json commit; lock ở contracts/
├── models_<chip>/                    # như models/ cho chip khác S3, cùng cây nhánh (§6.3, ADR-0053)
│   └── {wake,command,pitch,speaker,detect,ns_gtcrn,ns_ulunas,vad_silero}/{*.espdl, *.bin, meta.json}
├── test_apps/                        # test TÍCH HỢP toàn hệ; unit test nằm trong component
│   ├── components/test_report/       # dòng kết quả có số thứ tự và CRC32, gửi lại khi máy tính xin (§4.5.7)
│   ├── test_report.py                # phía máy tính của test_report: kiểm CRC, xin lại dòng thiếu
│   ├── partitions_unit.csv           # unit test trên board: bảng riêng, bố cục trước ADR-0028, khe nháp models_1
│   ├── parity/                       # đọc contracts/golden/, so C với Python; partitions.csv riêng, storage 15,25 MB
│   ├── bench_afe/  ├── bench_kws/    # µs trung bình và đỉnh mỗi module → CSV
│   ├── bench_mem/                    # heap đỉnh, watermark ngăn xếp, RAM tĩnh
│   ├── soak/                         # chạy dài, đếm khung mất, theo dõi heap
│   ├── capture/                      # ★ app chỉ thu: đẩy thô ch0 ch1 ref về máy để lấy dữ liệu
│   ├── calib/                        # ★ hiệu chuẩn balance và trễ tham chiếu, ghi NVS
│   ├── board_c/                      # ★ kiểm từng khối của board C qua UART: make board-c-check
│   ├── bss_live/                     # tách trực tiếp: chuỗi bss trên tiếng thu, mỗi ghế một kênh về host/ (§3.8, §7.4)
│   └── espsr_compare/                # chỗ DUY NHẤT link espressif/esp-sr (§3.16, §4.5.1): AFE của ESP-SR và dsp_afe
│       ├── main/{idf_component.yml, Kconfig.projbuild, job_format.h, *.c}   # esp-sr ghim ở đây; khuôn việc
│       │                             #   và kết quả qua TCP một chỗ, cổng TCP ở Kconfig
│       ├── partitions.csv            # nvs và storage như sản phẩm, factory, model của ESP-SR
│       ├── items.py                  # phía máy tính: ảnh model nsnet1–3, khuôn việc, lối ra thành <biến thể>.wav
│       └── pytest_espsr_compare.py   # chạy app, nhận dòng chi phí qua test_report
└── scripts/                          # rỗng có chủ ý: script ngang khối ở /tools, nạp model ở ml/scripts
```

**Đường của `command` chọn lúc dựng** (§3.12). Kconfig `AI_ENGINE_COMMAND_BACKEND` của `ai_engine` (`kws` | `ctc` |
`rnnt`, mặc định `kws`) đưa đúng một trong `src/command_kws/`, `src/command_ctc/`, `src/command_rnnt/` vào danh sách
nguồn theo luật 5 của §4.5.3; `REQUIRES` không đổi. `firmware/sdkconfig.defaults` chọn đường của model `command` đang
khoá ở `contracts/models.lock.json`, hiện là `ctc` (ADR-0015). Độ dài cửa sổ của `command` lấy từ `window_s` của
`contracts/listen.yaml` qua `gen_listen.h`. Ba thư mục cài cùng ba hàm `ai_engine_command_*`, nên `svc_listen`
không biết đường nào đang chạy ngoài mã lỗi khi đổi bộ lệnh. `command_rnnt` dùng lại log-softmax của
`command_ctc/ctc_score.c`.

**Mạng của `ns` chọn lúc dựng, sàn hay mạng chọn lúc chạy** (§3.9). Kconfig `AI_ENGINE_NS_BACKEND` của `ai_engine`
(`none` | `rnnoise` | `nsnet` | `gtcrn` | `ulunas`, mặc định `none`) đưa đúng một trong `src/ns/`, `src/ns_rnnoise/`,
`src/ns_nsnet/`, `src/ns_gtcrn/`, `src/ns_ulunas/` vào danh sách nguồn theo luật 5 của §4.5.3, `gtcrn` và `ulunas` cùng
`src/ns_float/` mà hai bản dùng chung; `REQUIRES` không đổi. `src/ns/` là vỏ trung
tính của `none`: `ai_engine_ns_ops()` trả `NULL`, và bản dựng không mang mã hay bộ nhớ của mạng nào. Các thư mục mạng cài
cùng hàm ấy; ảnh model không có mục của mạng đã dựng thì hàm cũng trả `NULL`, và chuỗi chạy sàn bất kể NVS
`afe/ns_engine`.

**Mạng của `vad` chọn lúc dựng, GMM hay mạng chọn lúc chạy** (§3.10). Kconfig `AI_ENGINE_VAD_BACKEND` của `ai_engine`
(`none` | `silero`, mặc định `none`) đưa đúng một trong `src/vad/`, `src/vad_silero/` vào danh sách nguồn theo luật 5
của §4.5.3; `REQUIRES` không đổi. `src/vad/` là vỏ trung tính của `none`: `ai_engine_has(AI_ENGINE_MODEL_VAD)` sai,
`ai_engine_vad_window()` trả `NULL`. Ảnh model không có mục `vad_silero` thì `src/vad_silero/` cũng thế, và `svc_listen`
cắt theo cờ GMM bất kể NVS `afe/vad_engine`. `sdkconfig.board_c` chọn `silero`.

**App khung rỗng của TỔNG QUAN V5.0.9 không phải app thứ hai.** Nó là `main` khi mọi module của
`dsp_afe` còn tắt trong Kconfig: thu → STFT → iSTFT → gửi ra. Một app khung riêng sẽ trôi khỏi `main`
sau vài tuần, và số đo trên nó thôi nói về máy thật.

#### 4.5.3 Bố cục và quy chuẩn một component

```
components/dsp_afe/
├── CMakeLists.txt          # SRCS theo Kconfig; REQUIRES không điều kiện
├── idf_component.yml       # chỉ khi component có phụ thuộc registry
├── Kconfig                 # chỉ công tắc DSP_AFE_<MODULE>_ENABLE; số của module ở contracts/afe.yaml
├── include/
│   ├── dsp_afe.h           # ★ mặt tiền: workspace_bytes / init / feed / fetch / reset
│   └── dsp_afe/            # header riêng từng module, để kiểm độc lập
│       ├── hpf.h  ├── balance.h  ├── aec.h  ├── doa.h  ├── gsc.h
│       ├── bss.h  ├── ns.h       ├── vad.h  └── agc.h
├── priv_include/afe_internal.h
├── src/{dsp_afe.c, hpf.c, balance.c, aec.c, doa.c, gsc.c, bss.c, ns_omlsa.c, vad.c, agc.c}
├── test_apps/
│   ├── unit/{main/test_*.c, CMakeLists.txt, pytest_unit.py}   # chạy trên board
│   └── host/{main/test_*.c, CMakeLists.txt}                   # chạy trên máy tính
└── README.md               # một trang: làm gì, phụ thuộc gì, số đo ở đâu, giới hạn gì
```

Mười hai luật. Luật 1–6 áp cho mọi component; 7–10 riêng cho tầng thuật toán thuần (`common`,
`dsp_*`, `lang_*`); 11–12 riêng cho `svc_*`.

| # | Luật | Vì sao |
|---|---|---|
| 1 | Tên component có tiền tố **theo bản chất**: `dsp_` xử lý tín hiệu thuần · `lang_` luật ngôn ngữ thuần · `ai_` mô hình học · `bsp_` board · `drv_` driver · `sys_` hệ thống · `net_` mạng · `svc_` dịch vụ ghép | Nhìn tên là biết kiểm bằng cách nào và được gọi ai (§4.5.4) |
| 2 | Header công khai tên trùng component; header module nằm ở `include/<component>/`; symbol công khai mang tiền tố component | `#include "dsp_afe/doa.h"` là biết nó ở đâu |
| 3 | Header công khai chỉ cú pháp C: POD, handle mờ, `extern "C"`. C++ chỉ sống sau mặt tiền, và chỉ ở `ai_engine` | `app_main.c` và mọi component C gọi được |
| 4 | Mọi hàm công khai có doc comment theo khuôn CLAUDE.md §2.7, **bắt buộc `@ctx`** | Người gọi biết được gọi từ đâu, có chặn không, ai giữ bộ nhớ |
| 5 | Tắt một module là **đổi danh sách nguồn**: `if(CONFIG_DSP_AFE_GSC_ENABLE) list(APPEND srcs src/gsc.c) endif()`. `REQUIRES` **không** đặt trong điều kiện | Bọc lệnh rẽ nhánh vẫn nạp mã và bộ nhớ của khối đã tắt (TỔNG QUAN §4.3). CMake giải phụ thuộc trước khi đọc Kconfig, nên `REQUIRES` có điều kiện không hoạt động |
| 6 | Không hàm nghiệm thu nào trong `src/` hay header công khai; nghiệm thu nằm ở `test_apps/` của chính component | Để trong thư viện thì nó thành API vĩnh viễn và mỗi lần boot phải trả giá cho thứ chỉ dùng lúc cắm dây |
| 7 | **Người gọi cấp bộ nhớ.** Mỗi module có `_workspace_bytes(cfg)` và `_init(cfg, mem, bytes)`; bên trong không `malloc`, không `heap_caps_*`; bảng xoay pha của FFT mặc định cũng nằm trong vùng `dsp_spec_fft_init` nhận. **Ngoại lệ duy nhất:** khi Kconfig chọn `dl_fft`, bảng của nó — thư viện tự cấp bảng trong hàm init và không có đường nhận bộ nhớ ngoài; `dsp_spec_fft_init` để nó cấp **một lần** lúc khởi tạo, ép RAM nội, `workspace_bytes` chỉ tính phần của `dsp_spec`, và `check_purity.py` miễn đúng file bọc `dsp_spec/src/fft_dl.c` | Chỗ đặt (RAM nội hay PSRAM) là quyết định của người gọi và đo được; kiểm trên máy tính dùng `malloc` thường. Đây là câu hỏi "ai cấp phát bộ đệm" mà TỔNG QUAN §5.2 đòi chốt trước |
| 8 | Không FreeRTOS, không driver, không `esp_timer`, không log trong đường nóng. `tools/check_purity.py` quét `#include` | Dịch được trên máy tính, và một lời log trong vòng khung là một lần chặn trên khoá log của IDF |
| 9 | Không trạng thái toàn cục thay đổi được; mỗi thể hiện chỉ một task dùng một lúc; không khoá bên trong | Hai thể hiện chạy song song an toàn; khoá thuộc về tầng dùng, nơi biết ai chạm vào |
| 10 | Không chặn, không chờ. Lỗi trả `esp_err_t`; sự cố trong đường nóng ghi vào **bộ đếm** trong struct thống kê | Hàm thuần chạy trong hạn chót của khung; bộ đếm đọc được từ `svc_report` mà không tốn gì |
| 11 | Component **không tự tạo task** (trừ thư viện ngoài như esp-mqtt). Nó phơi `*_step()`; vòng lặp task sống ở `main/app_tasks.c` | Nhân, ưu tiên, ngăn xếp của cả hệ nằm trong một bảng, soát một chỗ (§5.2) |
| 12 | Component **không tự tạo hàng đợi dùng chung**; handle do `main/app_wiring.c` tạo và trao vào lúc khởi tạo | Hai component gặp nhau qua hàng đợi thì không ai phải `REQUIRES` ai |

Đơn vị luôn nằm trong tên: `_samples`, `_bins`, `_hz`, `_ms`, `_db`, `_dbfs`, `_deg`, `_bytes`.

#### 4.5.4 Bảng tầng và phụ thuộc

| L | Component | Bản chất | Ngôn ngữ | `REQUIRES` — chỉ đi xuống |
|---|---|---|---|---|
| L0 | `common` | header thuần | C | — |
| L1 | `dsp_spec` | thuật toán thuần | C | `common`, `dl_fft` |
| L1 | `lang_vi` | thuật toán thuần | C | `common` |
| L1 | `dsp_nav` | thuật toán thuần | C | `common` |
| L1 | `bsp_board` | board | C | `common`, `esp_driver_gpio`, `esp_driver_i2s` |
| L2 | `dsp_afe` | thuật toán thuần | C | `common`, `dsp_spec` |
| L2 | `drv_audio` | driver | C | `common`, `bsp_board`, `esp_driver_i2s` |
| L2 | `drv_led` | driver | C | `common`, `bsp_board` |
| L2 | `sys_storage` | hệ thống | C | `common`, `nvs_flash`, `esp_partition`, `littlefs` |
| L2 | `sys_time` | hệ thống | C | `common`, `esp_timer` |
| L3 | `ai_engine` | mô hình học | C++ | `common`, `dsp_spec`, `dsp_afe` (kiểu của khe `ns`), `sys_storage`, `esp-dl` |
| L3 | `net_wifi` / `net_mqtt` / `net_stream` / `net_ota` | mạng | C | `common`, `sys_storage`, `esp_wifi` / `mqtt` `cjson` / `lwip` / `esp_https_ota` |
| L4 | `svc_front` | ghép | C | `common`, `drv_audio`, `dsp_afe`, `ai_engine` |
| L4 | `svc_listen` | ghép | C | `common`, `dsp_spec`, `lang_vi`, `ai_engine`, `sys_storage` |
| L4 | `svc_speak` | ghép | C | `common`, `drv_audio`, `lang_vi`, `ai_engine`, `sys_storage` |
| L4 | `svc_report` | ghép | C | `common`, `net_mqtt`, `net_stream`, `net_wifi` (radio thức khi luồng tiếng mở, §7.2) |
| L4 | `svc_vision` | ghép | C | `common`, `bsp_board`, `drv_camera`, `drv_sd`, `ai_engine`, `net_mqtt` |
| L4 | `svc_note` | ghép | C | `common`, `bsp_board`, `drv_sd`, `net_mqtt` |
| L4 | `svc_sensors` | ghép | C | `common`, `drv_gps`, `drv_ir`, `drv_i2c`, `drv_sd`, `dsp_nav`, `sys_time`, `net_mqtt` |
| L4 | `svc_outbox` | ghép | C | `common`, `drv_sd`, `sys_time`, `net_mqtt` |
| L4 | `svc_web` | ghép | C | `common`, `sys_storage`, `net_mqtt` (khuôn `web_*`, `sample_plan`, `sample_result` sinh ở đó), `esp_http_server` |
| L5 | `svc_capture` | ghép | C | `common`, `svc_note`, `svc_outbox`, `svc_vision`, `sys_time`, `net_mqtt` |
| L5 | `svc_dialog` | ghép | C | `common`, `sys_storage` |
| L6 | `main` | nối dây | C | tất cả |

**Ba luật bất di bất dịch**, giữ nguyên từ repo face attendance:

1. Không component nào `REQUIRES` lên tầng trên hoặc ngang tầng, **không ngoại lệ**. Hai component
   cùng tầng cần nhau nghĩa là một trong hai đặt sai tầng: hạ nó xuống. Đây chính là lý do `g2p`
   rời `mica_kws` của TỔNG QUAN xuống `lang_vi` ở L1: cả `svc_listen` lẫn `svc_speak` cần nó.
2. **`dsp_afe` không biết `ai_engine` tồn tại.** Mạng dìm nhiễu của `ai_engine` vào chuỗi qua khe `dsp_afe_ns_ops_t`, do
   `svc_front` cắm (§3.2). **`svc_dialog` không gọi `svc_listen` hay `svc_speak`**; ba bên gặp nhau qua
   hàng đợi do `app_wiring.c` nối (§5.3).
3. `tools/check_layers.py` đọc `REQUIRES` và `PRIV_REQUIRES` trong mọi `CMakeLists.txt`, fail khi có
   cạnh đi ngược, khi một component `REQUIRES` `espressif/esp-sr`, hay khi một `idf_component.yml` ngoài
   `test_apps/espsr_compare/` khai nó (§4.5.1). `tools/check_purity.py` fail khi `common`, `dsp_*`,
   `lang_*` include một header FreeRTOS, driver, Wi-Fi, `esp_timer`, `esp_log` hay `esp_heap_caps`.

**Ánh xạ từ TỔNG QUAN §4.2** — 18 module, không mất module nào:

| TỔNG QUAN | Kế hoạch |
|---|---|
| `mica_spec/{fft, window, stft, mel}` | `dsp_spec/{fft, window, stft, mel}` |
| `mica_afe/{hpf, balance, aec, doa, gsc, agc, vad}` | `dsp_afe/{hpf, balance, aec, doa, gsc, agc, vad}` |
| `mica_afe/mase` | `dsp_afe/bss` |
| `mica_afe/ns` | sàn `dsp_afe/ns_omlsa` + mạng `ai_engine/src/ns_rnnoise/`, `ai_engine/src/ns_nsnet/` hoặc `ai_engine/src/ns_gtcrn/`, cùng khe `ns` |
| `mica_kws/feature` | `dsp_spec/mel`, cộng `dsp_spec/pitch` cho `command` (ADR-0010); chuẩn hoá đi theo model trong `ai_engine` |
| `mica_kws/g2p` | `lang_vi/{normalize, g2p, lexicon}` |
| `mica_kws/wake` | `ai_engine/src/wake/` |
| `mica_kws/command` | `ai_engine/src/command_ctc/` (mạng + chấm CTC), `ai_engine/src/command_rnnt/` (cùng encoder, chấm RNN-T chính xác trên cây lệnh, ADR-0016), hoặc `ai_engine/src/command_kws/` (DS-CNN, ADR-0012); bảng lệnh do `svc_listen` dựng qua `lang_vi` |
| `mica_tts/synth` | `ai_engine/src/synth/`, hoặc ghép mẩu trong `svc_speak` |

**`ai_engine` giữ đúng khuôn của repo face attendance.** `src/core/` nạp ảnh model, cấp vùng làm
việc, chạy, đo — không biết tên model nào. Mỗi model một thư mục `src/<nhánh>/` chứa tiền xử lý và
hậu xử lý riêng của nó (dải của `ns_rnnoise`, log công suất và sigmoid của `ns_nsnet`, làm trơn đầu ra `wake`, chấm CTC
của `command_ctc`, luật từ chối của `command_kws`, điểm với mẫu giọng của `speaker`). Phần hậu xử lý
là C thuần và có golden riêng, dù nằm trong component C++. `src/core/espdl/` giữ các op riêng mà bước xuất sinh ra
(§3.14 bước 2.5): mỗi op một cặp `.cpp` và `.hpp` ở `ops/`, nhân PIE dùng chung ở `kernels/`, phần chạy chung của
op (vùng mượn, preload, chia hai nhân) ở `runtime/`. Chúng biết op, không biết model, và chạy trên nhân của task gọi
model, cộng `phu_task` ở nhân 1 khi bật hai nhân (§5.1). Vùng đệm của op riêng thuộc từng module, không dùng chung giữa các
model: `nhan_task` và `xac_task` đều gọi model và có thể giành nhau giữa chừng (§5.2).

#### 4.5.5 Hợp đồng gọi — đóng băng ở E3

Đóng băng ở E3, **trước khi viết module đầu tiên** (TỔNG QUAN V5.0.4). Sau đó đổi phải qua quy trình
CLAUDE.md §1.2. Phác thảo dưới đây chốt **hình dạng**; tên trường cụ thể chốt ở E3-T2.

```c
// dsp_afe.h — mặt tiền. Một thể hiện, một task gọi cả feed lẫn fetch.
typedef struct {
    const char *input_format;              // "M", "MM", "MR", "MMR": các micro, rồi ref nếu có
    dsp_afe_spatial_t spatial;             // NONE | GSC | BSS, từ Kconfig
    const dsp_afe_ns_ops_t *ns;            // NULL là OM-LSA nội bộ; ai_engine cắm mạng dìm nhiễu vào đây
    void *ns_ctx;
    const dsp_afe_calib_t *calib;          // hệ số balance, trễ tham chiếu — từ NVS
} dsp_afe_config_t;

size_t    dsp_afe_workspace_bytes(const dsp_afe_config_t *cfg, size_t *hot_bytes);
esp_err_t dsp_afe_init(dsp_afe_t **out, const dsp_afe_config_t *cfg,
                       void *hot_mem, size_t hot_bytes,      // bị chạm mỗi khung → RAM nội
                       void *cold_mem, size_t cold_bytes);   // lớn, ít chạm → PSRAM
esp_err_t dsp_afe_feed(dsp_afe_t *afe, const int16_t *interleaved, size_t frames);
esp_err_t dsp_afe_fetch(dsp_afe_t *afe, dsp_afe_frame_t *out);   // ESP_ERR_NOT_FOUND khi chưa đủ
void      dsp_afe_resume(dsp_afe_t *afe);                        // sau chỗ hở ngắn: xoá mẫu cũ, giữ ước lượng
void      dsp_afe_reset(dsp_afe_t *afe);                         // sau chỗ hở dài: xoá trạng thái, giữ bảng
esp_err_t dsp_afe_set_ns(dsp_afe_t *afe, const dsp_afe_ns_ops_t *ns, void *ns_ctx);  // giữa hai khung

typedef struct {
    int16_t  pcm[GEN_GRID_HOP_SAMPLES];    // một kênh đã làm sạch
    uint32_t seq;                          // số thứ tự khung, liên tục từ lúc init
    int16_t  doa_deg;                      // 0..180, −1 khi chưa có
    uint8_t  doa_conf;                     // 0..255
    uint8_t  vad;                          // 0 | 1
    int8_t   level_dbfs;                   // trước agc
    int8_t   gain_db;                      // agc đang áp
    uint16_t flags;                        // DSP_AFE_FLAG_* : aec phân kỳ, cắt đỉnh, …
} dsp_afe_frame_t;
```

Bốn điểm đã chốt, mỗi điểm một lý do:

| Điểm | Chốt | Vì sao |
|---|---|---|
| Kênh vào | chuỗi định dạng `"MM"` / `"MMR"` ngay từ bản đầu; `"M"` / `"MR"` cho board một micro (ADR-0042) | AEC làm sau cùng (E10) mà không phải đổi hợp đồng; thêm định dạng chỉ thêm giá trị được nhận, chữ ký giữ nguyên |
| Bộ nhớ | hai vùng, `hot` và `cold`, người gọi cấp | luật 7 của §4.5.3; chỗ đặt đo được |
| Nhịp | `feed` và `fetch` **cùng một task**; hàng đệm bên trong chỉ vài khung | thư viện thuần không có khoá (luật 9). Chỗ "nạp và lấy không cùng nhịp" của TỔNG QUAN §4.3 là hàng đợi FreeRTOS **giữa** `sach_task` và `nhan_task` (§5.3), không nằm trong `dsp_afe` |
| Ra | một kênh + số liệu trong cùng struct | số liệu phải đi cùng đúng khung của nó; hai đường riêng thì lệch nhau |

Các component còn lại theo cùng khuôn `workspace_bytes / init / step`:

| Component | Hàm chính | `@ctx` |
|---|---|---|
| `dsp_spec` | `stft_analyze`, `stft_synthesize`, `mel_frame`, `pitch_frame`, `spk_fbank_run` (khâu đặc trưng của b0, §3.17), `swift_front_push` (front end của SwiftF0, §3.11), `swift_dims_push` (ba chiều cao độ của SwiftF0, §3.11), `silero_front_push` (front end của mạng `vad`, §3.10) | any, không chặn, người gọi giữ bộ nhớ |
| `lang_vi` | `lang_vi_normalize`, `lang_vi_g2p`, `lang_vi_lexicon_entry`, `lang_vi_unit_name` | any, không chặn |
| `ai_engine` | `ai_engine_load(slot)`, `ai_engine_wake_{step,delay,reset}`, `ai_engine_command_{prepare,begin,step,score,abort,features}`, `ai_engine_speaker_{embed,dims,voiceprint,norm,best,noise_bin,passes,model_id}`, `ai_engine_pitch_{tables,frames,delay,run,reset}` (SwiftF0, §3.11), `ai_engine_vad_{window,step,reset}` (Silero VAD, §3.10), `ai_engine_detect_{load,run,name,unload}` (§3.18), `ai_engine_ns_ops()`, `ai_engine_synth_render`, `ai_engine_helper_serve` | task; `load` chặn và đọc flash; `prepare` chặn, chỉ khi không có cửa sổ mở; `step` không chặn, `vad_step` ~3,7 ms một lượt ở `nhan_task`; `speaker_embed` chặn ~0,5 s với b0, ~1,4 s với b3, chỉ ở `xac_task`; `helper_serve` chặn tới hạn chờ, chỉ ở `phu_task` và chỉ có khi `AI_ENGINE_CORES_TWO` (§5.1); `detect_load` chặn và đọc flash, `detect_run` chặn vài giây, chỉ ở `nhin_task` |
| `drv_audio` | `drv_audio_read_frame`, `drv_audio_write`, `drv_audio_stats` | task; `read` chặn tối đa một khung cộng biên |
| `svc_*` | `svc_<x>_init`, `svc_<x>_step` | task, gọi từ đúng task của bảng §5.2 |

**`ai_engine_command_{prepare,begin,step,score,abort,features}` giữ nguyên cho mọi đường của `command`** (ADR-0012). Độ dài khung đặc
trưng mà `_step` nhận do model khai trong `meta.json` (`features`, §6.3): 80 với log-mel 80, 83 khi cộng ba chiều cao độ;
`svc_listen` dựng khung theo `contracts/listen.yaml` và lúc khởi động kiểm model nhận đúng số ấy, lệch thì từ chối chạy
(ADR-0017). `_prepare(lexicon)` nhận bộ lệnh trước mọi cửa sổ, lúc khởi động và mỗi lần đổi bộ lệnh,
để `_step` chấm dần theo khối thay vì để cả phép chấm tới lúc câu chốt (§5.4); `_score` vẫn nhận bộ lệnh và chấm lại cả
cửa sổ khi bộ ấy khác bộ `_prepare` đã nhận, nên thiếu `_prepare` chỉ chậm chứ không sai. `_score` trả cùng một khuôn
`ai_engine_command_result_t`: chỉ số lệnh hoặc −1, lệnh gần nhất dù nó có bị từ chối hay không (`closest`, −1 khi không lệnh
nào có điểm; `svc_listen` dùng nó để nới ngưỡng cho riêng một lệnh, §3.22), kèm bốn điểm, điểm thứ tư là âm tiết kém nhất của lệnh dưới vòng tự
do (§3.12), 0 ở đường không căn âm tiết. Bộ lệnh `ai_engine_lexicon_t` chứa tới
`AI_ENGINE_COMMANDS_MAX` 64 lệnh (chủ repo 11/10, nhường PSRAM cho b0 của §3.17; `measurements/ram.md` §4),
`n_commands` là `uint16_t`, mỗi lệnh tới `AI_ENGINE_VARIANTS_MAX`
4 cách đọc, như `maxItems` của `command_set.schema.json`. `_abort` đóng cửa sổ đang mở mà không chấm, không có
cửa sổ mở thì không làm gì: `svc_listen` gọi nó mỗi khi thôi chạy một cửa sổ chưa chấm (§5.4), vì `_prepare` chỉ nhận
bộ lệnh khi không có cửa sổ mở. Với `kws`, điểm là xác suất lớp thắng, khoảng cách tới
lớp nhì, xác suất của `other` cộng `silence`, và 0; bảng lệnh truyền vào chỉ được kiểm là có đủ các lớp lệnh, ở `_prepare`
cũng như ở `_score`.

**`ai_engine_speaker_passes` nhận dải độ ồn của cửa sổ** (ADR-0024). `ai_engine_speaker_noise_bin` nhận hai tổng bình
phương mẫu int16 của cửa sổ lệnh, một trên đoạn trước lời và một trên đoạn lời, cùng số mẫu mỗi đoạn, rồi trả dải
0…`AI_ENGINE_SPEAKER_NOISE_BINS` − 1 theo biên của ảnh (§3.17). `passes(milli_z, prints, noise_bin)` so điểm với ngưỡng
của số người ấy ở dải ấy. Ảnh không mang biên thì mọi cửa sổ vào dải yên nhất, nên chấm như ADR-0023.

**`ai_engine_ns_ops()` và khe `dsp_afe_ns_ops_t` giữ nguyên cho sàn và mọi mạng của `ns`** (§3.9): khe nhận phổ phức
257 vạch, thực và ảo xen nhau, cùng phổ vọng dư khi có, trả 257 gain trong 0..1 và `speech_prob` (ADR-0047). Khe có bốn
hàm: cỡ trạng thái, `init` dựng mọi thứ suy từ cấu hình rồi xoá trạng thái, `reset` chỉ xoá trạng thái, và xử lý một
khung. Công suất, đặc trưng, dải, chuẩn hoá và trạng thái của mạng nằm sau khe, trong thư mục của bản ấy, nên đổi bản
không chạm `dsp_afe` hay `svc_front`. `dsp_afe_set_ns` thay bản đang cắm giữa hai khung, cùng task với `feed`: nó gọi
`init` của bản mới trên vùng trạng thái mà `dsp_afe_workspace_bytes` đã tính cho bản lớn nhất của cấu hình. Gain của mọi bản
cắm từ ngoài bị chặn dưới ở `DSP_AFE_PARAM_NS_FLOOR_DB`, tham số OM-LSA dùng làm `G_min`, nên một sàn đúng cho mọi bản (ADR-0048).

**Chỗ hở `seq`: `dsp_afe_resume` hay `dsp_afe_reset`.** `svc_front` gọi một trong hai trên `sach_task` mỗi khi `seq`
hở, và khung sau cả hai mang `DSP_AFE_FLAG_GAP`. Hở không quá `chain.gap_keep_s` của `contracts/afe.yaml` thì
`resume`: chỉ xoá những gì giữ mẫu của trước chỗ hở, là bộ đệm STFT và iSTFT, bộ nhớ của `hpf`, tham chiếu của `aec`, các bộ
lọc tách dải của `vad`, đường nhìn trước và bộ hạn biên của `agc`; mọi ước lượng ở lại: nhiễu và SNR của `ns`, mô hình, vết cực tiểu và
hangover của `vad`, độ lợi và mức tiếng của `agc`, phổ chéo của `doa`, trọng số của `gsc` và `aec`. Khe `ns` nhận công suất từng
khung, không giữ mẫu tiếng, nên `resume` không gọi nó; khe mạng giữ cả trạng thái GRU lẫn lịch sử đặc trưng qua chỗ
hở ngắn. Lịch sử tham chiếu và đuôi tiếng vọng của `aec` giữ mẫu của trước chỗ hở nên `resume` xoá. Nhiễu phòng và mức tiếng không đổi qua chưa tới một giây, còn học lại từ
đầu thì `ns` mất cỡ một giây ước lượng nhiễu và `agc` về 0 dB. Hở dài hơn thì `reset`: mỗi khâu có hàm `reset` đưa
trạng thái thích nghi về đúng như sau `init`, giữ cửa sổ, bảng và hệ số `init` đã dựng, khe `ns` cũng vậy, nên chuỗi sau
`reset` ra từng bit như một chuỗi vừa `init`, trừ nhịp tìm hướng mỗi hai hop của `doa` theo `seq` chạy tiếp. `reset` dựng lại bảng thì lâu hơn 8 ô của `q_free` (§5.3), và một chỗ hở
sinh ra chỗ hở sau, mãi: ghi `set.json` 222 ms làm board bỏ 76% khung không dứt (`measurements/latency.md` §20).

#### 4.5.6 Model vào flash bằng cách nào

| Loại | Là gì | Vào flash bằng |
|---|---|---|
| `.espdl` | artifact của `ml/`, không phải source | `ml/scripts/50_pack_and_flash.sh`: kiểm sha256 theo `contracts/models.lock.json` → gộp `models.bin` theo khuôn §6.3 → `parttool.py write_partition` xuống `models_0`. Dòng có `slot` khác `models_0`, như `detect` (§3.18), không vào `models.bin` mà vào ảnh thị giác của khe ấy |
| Mẩu tiếng cho ghép mẩu | bản thu, không phải source | `svc_speak` đọc qua mmap từ phần dư của `models_0` hay từ `storage` (§6.1), khi E12-T2 tới |
| Bộ lệnh mặc định, câu trả lời | source ở `contracts/` | nướng vào ảnh LittleFS `storage` lúc dựng |

**Firmware không nhúng model.** Nhúng thành mảng C thì đổi model phải dựng lại cả firmware.

**Firmware chỉ gộp phần esp-dl mà khoá dùng** (ADR-0056). `make espdl-ops` đọc mọi `.espdl` của khoá chip, gom phép theo `spec/ops.yml` và nhân
tích chập theo luật `spec/select/Conv.yml` của esp-dl, cộng phép esp-dl mà op riêng của `ai_engine` gọi, rồi ghi
`ai_engine/espdl_ops.<chip>.yml` kèm sha256 từng mạng và `firmware`, bản firmware cũ nhất gộp đủ danh sách. Bản dựng sản phẩm bật
`AI_ENGINE_ESPDL_LISTED` nên chỉ biên dịch những thứ ấy; app thử để tắt. Deploy nào cũng sinh lại danh sách; `pack_models` từ chối ảnh có mạng
ngoài danh sách. Danh sách cần thêm phép hay nhân thì phải nâng `PROJECT_VER` qua mọi bản đã phát hành (`NEW_FIRMWARE=1`), và `models-release`
không cho ảnh model đòi firmware cũ hơn `firmware` của danh sách.

#### 4.5.7 Test

| Loại | Nằm ở | Chạy bằng |
|---|---|---|
| Unit trên board | `components/<c>/test_apps/unit/` | `idf.py build flash` + `pytest_*.py` (pytest-embedded) |
| Unit trên máy tính | `components/<c>/test_apps/host/` | **CMake thường + lớp đệm** `test_apps/host/shim/` (`esp_err.h`, `esp_heap_caps.h`, `esp_log.h`, …), `dsp_spec` với FFT mặc định; chạy thêm cả `contracts/golden/` qua bộ so của `test_apps/parity` ở ba bản dựng (mọi module tắt với `chain`, mọi module bật với bộ vàng từng module, đúng các module của `firmware/sdkconfig.afe` với `chain_modules`), phán bằng `pytest_parity.py`; một lệnh `make parity-host`, workflow `firmware` gọi nó mỗi lần push (chốt ở E6-T6). Target `linux` của IDF bị loại: đòi `libbsd-dev` trên máy và kéo cả cổng FreeRTOS vào một component thuần |
| Parity C ↔ Python | `test_apps/parity/` | đọc `contracts/golden/` trong LittleFS, so theo `tolerance.yaml`; dựng bằng cờ trình biên dịch của `bench` (§3.14), hai lần, mỗi lần một ảnh LittleFS chỉ chứa các bộ vàng lần ấy chạy, vì một ảnh chứa hết đã vượt phân vùng 15,25 MB: mọi module tắt với bộ vàng `chain` và mọi bộ vàng không cần module của `dsp_afe` (`dsp_spec`, `lang_vi`, `ai_engine`); profile `modules` (đúng `firmware/sdkconfig.afe`, thêm `gsc` và `bss`) với bộ vàng của từng module thật, `chain_modules` (chuỗi với các module ấy, hiệu chuẩn `balance` và số gieo `afe/*`) và `chain_bss` (chuỗi có `bss` làm khối không gian). Board in danh sách bộ vàng sẽ chạy ở dòng `plan`, máy tính chỉ chấm những bộ có tên ở đó, nên dòng ấy không được cắt |
| Nhân C ↔ PIE | `ai_engine/test_apps/unit/main/`: `kernel_cases.{h,inc}` dịch hai lần qua `kernel_cases_{pie,c}.cpp`, `test_kernels.cpp`, `pytest_kernels.py` (profile `kernels`); `ai_engine/test_apps/host/main/kernels_host.cpp` | `make ai-kernels`: trên board S3 mỗi nhân trong `kernels/` chạy bản `_esp32s3` và bản `_c` trên cùng dữ liệu giả ngẫu nhiên (xorshift32, hạt cố định), so digest SHA-256 từng ca, cùng `divide` và `round_half_up` của chip so với `espdl_float_ieee.hpp`; máy tính dịch các `kernels/*.c` bằng gcc, chạy cùng dữ liệu và so digest SHA-256 từng nhân với digest của board. Một biến thể C cố ý làm tròn nửa xuống là đối chứng âm, phải đỏ (ADR-0045) |
| Chi phí | `test_apps/bench_afe`, `bench_kws`, `bench_mem` | in CSV → lưu ở `docs/measurements/bench/` → `tools/budget.py` → `docs/measurements/budget.md` |
| Chạy dài | `test_apps/soak/` | 30 phút cho Cửa 5, 8 giờ trước khi báo cáo |
| Thu dữ liệu | `test_apps/capture/` | đẩy thô về `host/` |
| Hiệu chuẩn | `test_apps/calib/` | ghi NVS `calib/*` |
| Tách trực tiếp | `test_apps/bss_live/` | `make bss`: board vào Wi-Fi và in giới hạn của nó; máy tính hỏi chế độ, số ghế, chỗ đặt `ns`, số giây và độ trễ D của lối ra (`MODE=` `SEATS=` `NS=` `SECONDS=` `DELAY=` trả lời trước), mở `srhost.stream_rx` trong Docker và gửi việc kèm địa chỉ của mình; board chạy chuỗi `bss` từng bước như `dsp_afe`, luồng `mode` 6–8, mỗi ghế một WAV, dòng trạng thái mỗi giây qua `test_report`, mở đầu bằng số giây thu còn lại rồi số giây xuất nốt lối ra trễ. Enter trên máy tính gửi `stop`: board giữ console suốt lượt để nghe lệnh ấy, thôi thu, xuất nốt D giây trong vòng đệm rồi đóng luồng; máy tính dừng `srhost.stream_rx` bằng SIGTERM nên WAV đóng đúng, dài bằng đoạn đã thu. Board không vào được mạng, hay ở mạng khác máy tính, thì `make bss` hỏi mạng và khoá như `make wifi` (mặc định mạng Windows đang dùng khi nó có 2,4 GHz, khoá Windows đã lưu, hỏi không hiện chữ) và gửi `wifi <ssid hex> <khoá hex>` qua console; `bss_live` ghi NVS `wifi/ssid`, `wifi/pass` như `wifi set` của sản phẩm rồi vào lại mạng, không phải nạp bản sản phẩm, và chỉ in độ dài khoá. Một khung chờ gửi tới 4 s mới bỏ kết nối: mạng 2,4 GHz đông có lúc khựng quá 1 s, đệm 1 MB giữ hơn 5 s ở `mode` 8, còn watchdog cắn ở 5 s |
| So với ESP-SR | `test_apps/espsr_compare/` | `make espsr-compare`: `esptool write_flash` ảnh model của ESP-SR, board nối Wi-Fi và mở cổng TCP, máy tính gửi từng mục của bàn so §3.16 và nhận lối ra của mọi biến thể kèm CRC32 thành `<biến thể>.wav`, app in chi phí qua `test_report`; số vào `docs/measurements/afe/compare.md` |

Case cần người đứng nói gắn tag `[manual]`; vòng tự động bỏ qua, như repo face attendance.

**Kết quả từ board về máy tính đi qua một kênh tự kiểm.** Cầu CH340 sau usbipd có lúc rơi byte (`parity.md`), nên
`test_apps/components/test_report` in mỗi dòng kết quả thành `<tag> <số thứ tự> <nội dung> crc=<8 hex>`, CRC32 lấy trên
`<số thứ tự> <nội dung>` như `zlib.crc32`, và giữ mọi dòng. Dòng cuối là `end <n> lines`; sau đó board đọc lệnh
`resend <số> …` hay `resend end` trên cổng nối tiếp và in lại đúng các dòng ấy. `test_apps/test_report.py` phía máy tính bỏ
dòng sai CRC, xin lại dòng thiếu tới khi đủ `n` dòng, rồi mới chấm; log của bản dựng máy tính đọc cùng một khuôn. `parity`
và `bench_afe` dùng kênh này.

#### 4.5.8 Bốn profile build

`sdkconfig` gitignore; chỉ commit `sdkconfig.defaults*`. `prod` dựng trong thư mục riêng
(`-B build_prod -D SDKCONFIG=build_prod/sdkconfig`) vì IDF chỉ lấy defaults cho khoá **chưa có**.

| Kconfig | `dev` | `bench` | `prod` | `ci` |
|---|---|---|---|---|
| `COMPILER_OPTIMIZATION_*` | `DEBUG` | **`PERF`** | `PERF` | `DEBUG` |
| `COMPILER_OPTIMIZATION_ASSERTION_LEVEL` | full | silent | silent | full |
| `COMPILER_STACK_CHECK_MODE` | `NORM` | `NONE` | `NONE` | `NORM` |
| `LOG_DEFAULT_LEVEL` / `LOG_MAXIMUM_LEVEL` | `DEBUG` / `VERBOSE` | `INFO` / `INFO` | `WARN` / `WARN` | `INFO` |
| `HEAP_POISONING` | `LIGHT` | `NONE` | `NONE` | `COMPREHENSIVE` |
| `FREERTOS_USE_TRACE_FACILITY` + `GENERATE_RUN_TIME_STATS` | y / y | **y / y** | y / y | y / y |
| `SR_PROFILING` (Kconfig riêng) | n | **y** | n | n |
| `NET_MQTT_REQUIRE_TLS` | n | n | **y** | n |
| `NET_STREAM_ENABLE` | y | y | **n** | y |
| `APP_CONSOLE` | y | y | **n** | y |
| `NVS_ENCRYPTION` | n | n | **y** | n |

`bench` giống `prod` về tốc độ và chỉ khác ở chỗ còn bộ đo. **Số báo cáo lấy từ `bench`**; `-Og` của
`dev` chậm hơn đáng kể.

Board một micro (§2.3) là một lớp chồng lên profile, không phải profile thứ năm. `MICS=1` của `fw-bench` và `product`
thêm `sdkconfig.mic1` vào cuối danh sách defaults và dựng trong `build_bench_mic1`, để hai bản không dùng chung
`sdkconfig`. `BOARD=C` làm y như vậy với `sdkconfig.board_c` và `build_bench_c`. `NS=gtcrn` hay `NS=ulunas` của `fw-bench` và `product`
đặt `AI_ENGINE_NS_BACKEND` bằng một lớp `make` viết vào thư mục dựng riêng của nó (`…_ns<mạng>`). Không có `NS`, bản dựng mang
mạng mà `sdkconfig.defaults.<chip>` chọn, `gtcrn` ở S3 (§3.9), trừ khi lớp của board chọn khác (`none` ở `BOARD=C`); `make`
đọc tên mạng từ dòng cuối trong các file ấy, và ảnh model mang hàng `ns_<mạng>` của khoá (§6.3). `VAD=silero` hay `VAD=none`
làm y như vậy với `AI_ENGINE_VAD_BACKEND` (`…_vad<mạng>`); không có `VAD`, bản dựng mang mạng mà dòng cuối của các file
ấy chọn (`silero` ở `BOARD=C`, `none` ở chỗ khác), và ảnh model mang hàng `vad_<mạng>` của khoá. Ở `BOARD=C` lớp ấy kèm
`NET_STREAM_ENABLE`: `silero` tắt luồng tiếng vì `sb_stream` nhường PSRAM cho mạng (§6.6), `none` bật lại như bản
trước khi có mạng. `prod` không có luồng tiếng thô: một máy đặt trong phòng không được có đường
đẩy tiếng người ra ngoài chỉ vì ai đó quên tắt (§7.5).

Chung cả bốn (`sdkconfig.defaults.esp32s3`):

| Kconfig | Giá trị | Vì sao |
|---|---|---|
| `ESP_DEFAULT_CPU_FREQ_MHZ` | 240 | |
| `ESP_CONSOLE_UART_DEFAULT` | **y** | GPIO 19/20 mang I2S, nên console chỉ có đường CH340 (§2.2) |
| `ESP_CONSOLE_SECONDARY_NONE` | **y** | IDF bật sẵn console phụ USB-Serial-JTAG, và nó tranh GPIO 19/20 với I2S |
| `FREERTOS_UNICORE` | n | §5.1 cần hai nhân |
| `FREERTOS_HZ` | 1000 | chờ ngắn không làm tròn về 0 tick |
| `SPIRAM_MODE_OCT` + `SPIRAM_SPEED_80M` | y | PSRAM của N16R8 |
| `ESPTOOLPY_FLASHMODE_QIO` + `FLASHFREQ_80M` | y | ảnh model đọc qua mmap |
| `ESP32S3_DATA_CACHE_64KB` + `DATA_CACHE_LINE_64B` | y | trọng số và trạng thái đi qua D-cache |
| `ESP32S3_INSTRUCTION_CACHE_32KB` | y | vòng xử lý khung nằm gọn trong I-cache |
| `ESP_WIFI_TASK_PINNED_TO_CORE_0` | y | nhân 1 dành cho chuỗi khung (§5.1) |
| `LWIP_TCPIP_TASK_AFFINITY_CPU0` | **y** | mặc định lwIP **không ghim**, nghĩa là có thể chạy sang nhân 1 giữa hạn chót của khung |
| `ESP_TIMER_TASK_AFFINITY_CPU0` | y | như trên |
| `MQTT_TASK_CORE_SELECTION_ENABLED` + `MQTT_USE_CORE_0` | y | như trên |
| `MQTT_POLL_READ_TIMEOUT_MS` | 50 | esp-mqtt chỉ gửi tin đã xếp hàng khi vòng của nó thức, và vòng ấy ngủ trong `select` tới hạn này khi broker không gửi gì: mặc định 1000 ms làm sự kiện tới `host` trễ thêm tới 1 s (`measurements/latency.md` §21) |
| `I2S_ISR_IRAM_SAFE` | **y** | ISR của I2S phải chạy được khi cache tắt lúc ghi flash (§5.5) |
| `ESP_TASK_WDT_CHECK_IDLE_TASK_CPU1` | y | nhân 1 bận liên tục vẫn phải nhường IDLE |
| `SPIRAM_FETCH_INSTRUCTIONS` / `SPIRAM_RODATA` | n | đẩy mã sang PSRAM là chậm đi |
| `MBEDTLS_EXTERNAL_MEM_ALLOC` | y | vùng đệm TLS sang PSRAM, RAM nội để dành cho DMA và trạng thái khung |
| `BT_ENABLED` | n | không dùng Bluetooth; cấp Wi-Fi bằng console hoặc SoftAP (§7.2), tiết kiệm RAM nội |

### 4.6 `host/` — máy tính nhận

```
host/
├── pyproject.toml  ├── uv.lock  ├── .env.example
├── src/srhost/
│   ├── generated/                 # sinh từ contracts/: payload (kèm SCHEMAS), topics, stream, grid
│   ├── config.py                  # ★ chỗ DUY NHẤT đọc biến môi trường của host/, kiểm lúc khởi động
│   ├── mqtt_rx.py                 # đăng ký topic, kiểm schema, ghi jsonl theo phiên
│   ├── stream_rx.py               # máy chủ TCP: nhận khung, phát hiện hở seq, ghi WAV từng kênh + json kèm
│   ├── live.py                    # xem trực tiếp: hướng, cờ tiếng nói, mức, sự kiện kèm tên người nói; gửi SET_TIME (§3.19)
│   ├── commands.py                # gửi bộ lệnh xuống down/commands của một board, in lỗi COMMANDS_* board báo về
│   ├── speakers.py                # gửi danh sách người nói xuống down/speakers, đăng ký giọng, in up/speakers
│   ├── settings.py                # gửi SET_CONFIG xuống down/cmd của một board, in lỗi CONFIG_* board báo về
│   ├── ota.py                     # make ota: phục vụ ảnh qua HTTP(S), gửi down/ota, in up/status sau khởi động (§7.6)
│   ├── nav.py                     # §3.20: make nav-log gửi NAV_LOG xuống down/cmd của một board, in lỗi board báo về
│   ├── vision.py                  # §3.18, §3.19: ghép ảnh từ up/image, in up/detections và up/vision,
│   │                              #   phục vụ ảnh thị giác qua HTTP, báo down/vision
│   ├── session.py                 # phiên thu có nhãn: danh sách câu nhắc, mã người nói, mã phiếu đồng ý
│   ├── score.py                   # chấm một phiên đã thu theo nhãn, gọi ml/src/srpipe/metrics
│   ├── calib.py                   # ước balance từ phiên ồn trắng (srpipe), kiểm chéo; ghi calib/bal và calib/pcm_shift
│   │                              #   xuống test_apps/calib
│   ├── bridge.py                  # cầu RFC 2217 tới cổng COM của board B, chạy bằng Python của Windows (§2.1)
│   ├── wifi.py                    # make wifi: Wi-Fi của board qua console, broker và luồng trỏ về máy tính (§7.2)
│   ├── boot.py                    # make product: đọc log khởi động, in ngưỡng, danh sách người nói, bộ lệnh (§6.2)
│   └── speaker.py                 # §3.17 kiểm lệnh bằng đường máy chủ (E13-T13): ghép up/voice với sự kiện cùng seq,
│                                  #   embedding ReDimNet M qua ml/spk_ref/redimnet, cosine với mẫu giọng
├── plans/                         # kịch bản một buổi thu: mỗi dòng một lời dặn và nhãn một phiên
├── sets/                          # bộ lệnh để gửi bằng make commands, mỗi file một bộ đầy đủ theo command_set
├── speakers/                      # danh sách người nói cho make speakers; mang tên người nên ngoài git, trừ example_vi.json
└── tests/
```

Bộ lệnh để demo và thử đổi lệnh nằm ở `host/sets/`: mỗi file là cả danh sách lệnh board sẽ dùng, đúng khuôn
`command_set` của `contracts/`, nên thêm hay xoá một lệnh là sửa file rồi gửi lại bằng `make commands DEVICE=<deviceId>
SET=host/sets/<file>.json`; `commands.py` tự đóng `version` bằng giờ gửi. Bộ mặc định nướng vào firmware vẫn chỉ ở
`contracts/commands/default_vi.json`. `battat_vi.json` là bộ mặc định cộng hai cặp bật / tắt ti vi và điều hoà: bộ
mà phép đổi F0 trên giọng chủ repo quyết trên đó (§3.11). `test64_vi.json` là bộ 64 lệnh, đúng cỡ bộ lớn nhất (§4.5.5);
`id` mỗi lệnh mở đầu bằng số thứ tự của nó (`001_bat_den` … `064_bat_den_san_vuon`), nên sự kiện board gửi lên nói luôn
lệnh thứ mấy. Bộ gồm bộ mặc định, các lệnh demo của chủ repo và đèn từng phòng: số đọc bằng chữ lẫn viết bằng chữ số,
các lệnh chung phần đầu dài, các cặp bật / tắt.

Một buổi thu nhiều phiên đi theo một file ở `host/plans/`: `make session-plan` hiện lời dặn của từng dòng, chờ
người thu bấm Enter rồi chạy đúng `make session` với nhãn của dòng ấy, nên mỗi phiên vẫn là một thư mục và một dòng
manifest như thu tay. Mã người nói và mã phiếu điền lúc chạy, không nằm trong file.

Ba vai của TỔNG QUAN "gửi về máy để xem và chấm": **xem** (`live.py`), **chấm** (`score.py`), **thu**
(`session.py` + `stream_rx.py`). `score.py` import thước đo từ `ml/`, không viết lại: `srpipe` là phần phụ
`score` của `host/`, nhóm phụ thuộc mặc định: mọi `uv run` và `uv sync` dựng đủ nó cùng các gói `ml/` cần, nên không
lệnh nào gặp `srpipe` thiếu phụ thuộc; máy chỉ thu âm bỏ nó bằng `uv sync --no-group score`. Với mọi phiên, `score.py`
in mức, một chiều, đỉnh và số mẫu cắt của từng kênh. Với phiên `mode 5`, nó còn chạy `srpipe.dsp.afe.chain`
với mọi module tắt trên `ch0 ch1` rồi so với kênh `clean` của board, bỏ hai bước sau lúc mở và sau mỗi chỗ hở
`seq`, và phán theo `contracts/golden/chain/tolerance.yaml`. Đây là phép kiểm dựng lại của app khung rỗng
(E5-T11). Bản dựng có module (`firmware/sdkconfig.afe`) không so được theo cách này: trạng thái của `vad` và
`agc` kéo qua chỗ hở, mà máy tính không có phần tiếng đã mất; chuỗi ấy được kiểm bằng bộ vàng `chain_modules`.

`score.py` cũng là công cụ đo dàn micro của E2-T4, E2-T7 và đầu vào của E2-T6, bằng `srpipe.metrics.mic_pair`.
Nền ồn từng kênh có trọng số A được tính trên các khung im của mọi phiên. Phiên có nhãn `doa_deg` (một nguồn
ở góc đã biết) có thêm ba thứ, đều tính trên các khung có nguồn (năng lượng trên nền 10 dB):

| Hình | Cách tính | Dùng cho |
|---|---|---|
| Trễ `τ = t₀ − t₁` | GCC-PHAT trên phổ chéo trung bình, băng 200 Hz – 7 kHz, nội suy ×32 | dấu của `τ` so với nhãn (E2-T7); ở đầu dàn (`\|cos θ\| ≥ 0,9`) suy ra khoảng cách `d = c·τ / cos θ` (E2-T4) |
| Chênh mức `ch1 − ch0` | phổ tự trung bình, 8 dải gấp đôi từ 50 Hz tới 8 kHz | chênh độ nhạy (E2-T4, nguồn chính diện) |
| Chênh pha `ch1 − ch0` | góc của phổ chéo trung bình mỗi dải, thô và sau khi trừ trễ khớp từ đường pha (pha = φ₀ + ω·τ, bình phương nhỏ nhất có trọng số độ kết hợp, 200 Hz – c/2d) | chênh pha của linh kiện (E2-T4); phần trừ trễ bỏ được lỗi đặt nguồn lệch chính diện, còn GCC-PHAT bị một pha hằng kéo lệch nên không dùng ở đây |

Mỗi dải kèm độ kết hợp; dải có độ kết hợp dưới 0,9 không dùng để kết luận. SNR không đo được khi thiếu nguồn
chuẩn 94 dB SPL, nên `mic_array.md` ghi nó bằng độ nhạy trên datasheet trừ nền đo được, và nói rõ đó là chặn dưới
vì nền trong phòng gồm cả tiếng phòng. Quy trình đo từng bước nằm ở đầu `docs/measurements/mic_array.md`.

`make session ARGS="…"` chạy `srhost.session` trong một container có cổng luồng publish trên Windows: WSL ở
chế độ NAT không nhận được kết nối từ LAN (`.wslconfig` ghi vì sao không dùng `mirrored`), còn cổng Docker
Desktop publish thì board tới được, như cổng 1883 của broker. Trước khi mở máy nhận, `make session` giữ board
trong bootloader (`esptool --after no-reset`) và chỉ thả nó (`esptool run`) khi máy nhận đã nghe. Nhờ vậy phiên
của app `capture`, vốn gửi ngay từ lúc boot, bắt đầu ở `seq` 0 của đúng một lần boot, không lẫn khung của lần
chạy trước.

`session.py` ghi những trường của `session.json` mà `host` thấy được (`grid_hash` từ code sinh, `start_utc`,
`seq_gaps`, `first_seq`, `duration_s`, `sha256`); `fw` (`PROJECT_VER` + commit) và `pcm_shift` là tham số bắt buộc khi mở
phiên, đọc từ log boot của board, vì luồng tiếng không mang chúng. Tên kênh của từng `mode` nằm ở
`contracts/stream/frame.yaml`, không gõ lại ở `host/`.

`mqtt_rx.py` và `live.py` đăng nhập broker bằng tài khoản `srhost` (`SRHOST_MQTT_*` trong `host/.env`), đăng
ký mọi topic `up` lấy từ code sinh và kiểm từng payload bằng `SCHEMAS`. Payload không phải JSON, sai schema
hay mang `deviceId` khác với topic **không bị bỏ lặng lẽ**: nó thành một dòng jsonl có lý do và bản gốc, và
`live.py` đếm nó trên màn hình. File jsonl do người chạy chỉ ra bằng `--jsonl`, mỗi lần chạy nối thêm vào.
`live.py` chạy thẳng trong WSL: kết nối đi ra tới cổng 1883 của Docker Desktop ở `localhost`, nên không cần
container như máy nhận luồng.

`commands.py` (`make commands DEVICE=<deviceId> SET=<file.json>`) gửi một bộ lệnh xuống `down/commands` của đúng
một board, retained, cũng bằng tài khoản `srhost`. Trước khi gửi, nó kiểm bộ lệnh bằng `SCHEMAS` và từ chối hai lệnh
trùng `id` hay trùng dòng chữ sau khi chuẩn hoá (NFC, chữ thường, khoảng trắng): hai dòng như nhau luôn hoà điểm,
nên board từ chối cả hai mãi. `version` lấy giờ Unix lúc gửi, nên mỗi lần gửi là một bộ mới với board, còn bản
retained gửi lại lúc board nối lại thì trùng `version` với bộ đang dùng và bị bỏ qua (§5.3). Gửi xong, nó nghe
`up/status` và `up/event` của board 5 s: board offline thì báo bộ lệnh sẽ tới lúc board nối lại; sự kiện `ERROR` mã
`COMMANDS_*` thì in mã và lệnh hỏng nếu có `commandId`. Board không gửi xác nhận thành công: bằng chứng là log của
board và sự kiện `COMMAND` mang `id` mới. `CLEAR=1` xoá bản retained; board giữ bộ đang dùng.

`speakers.py` đi như `commands.py` cho danh sách người nói của §3.17. `make speakers DEVICE=<deviceId> SET=<file.json>`
đọc file theo khuôn `speaker_set`, mỗi người kèm `consent` là mã phiếu đồng ý ghi mục đích nhận diện người nói (§1.4):
thiếu phiếu, trùng `id` hay quá 8 người thì từ chối. Nó bỏ `consent`, đóng `version` bằng giờ gửi, gửi retained xuống
`down/speakers`, rồi nghe `up/speakers` và `up/event` 5 s: in danh sách board giữ, ai đã có mẫu giọng, và lỗi
`SPEAKERS_*`. `make speaker-enrol DEVICE=<deviceId> ID=spk_NNN` gửi `SPEAKER_ENROL` rồi in tiến độ đăng ký từ
`up/event` tới khi đủ `enrol_commands` (10) lệnh hay hết 180 s; người ấy nói chừng ấy lệnh với board trong lúc đó. Chưa đủ lệnh mà lệnh make
dừng thì nó gửi `SPEAKER_ENROL_CANCEL` (§3.17). `make speakers DEVICE=… LIST=1`
chỉ in `up/speakers`. File danh sách mang tên người thật nên để ngoài git (`host/speakers/` chỉ giữ
`example_vi.json` với người giả).

### 4.7 `deploy/`

```
deploy/
├── docker-compose.yml             # emqx/emqx:6.3.1, container sr-emqx: 1883 ra LAN, dashboard 127.0.0.1:18084;
│                                  #   cùng file mang hệ web của §10.13: profile web (traefik, web, api, postgres,
│                                  #   redis, minio), profile cpu (asr, align, speaker)
├── worker.yml                     # worker trong container, tệp riêng để máy GPU không cần secret nào của web (§10.13)
├── voice.yml                      # container đọc giọng của board trên máy GPU, đọc worker/voice/.env (§4.13, §10.13)
├── .env.example                   # EMQX_NODE_COOKIE, EMQX_DASHBOARD_PASSWORD, và biến của hệ web — giá trị giả
├── traefik/{traefik.yml, dynamic.yml}   # cửa vào: web ở /, api ở /api, socket.io ở /ws; HTTP ở :80, HTTPS ở :443
│                                  #   bằng certs/web/ (§10.14)
├── gen_certs.sh                   # CA của bàn thử, giữ nguyên nếu đã có, ký cert cho broker và web theo các tên/IP
├── certs/                         # ❌ gitignore — ca/ (khoá CA, không gắn vào container nào), broker/, web/
├── postgres/roles.sh              # user worker: chỉ nối và đọc ghi bảng job; chạy lúc tạo volume và mỗi `make web-up`,
│                                  #   không đổi gì khi đã có
├── minio/init.sh                  # bucket samples, captures, boardfiles, datasets, imports, models, firmware, logs, backups; chạy bằng service một lần minio-init
├── minio/Dockerfile               # minio và mc dựng từ mã nguồn, ghim tag (§10.2)
├── backup/{backup.sh, restore-drill.sh}   # pg_dump và mc mirror mỗi đêm, khôi phục thử (§10.13)
└── emqx/
    ├── emqx.conf                  # listener 1883 có trần kết nối, hỏi api rồi bảng user nội bộ, ACL, retained xuống
    │                              #   đĩa, cấm client ID nối chập chờn (§10.14)
    ├── acl.conf                   # mỗi deviceId chỉ nhánh của nó; srhost và svc-api đọc mọi up/, gửi down/
    ├── users.csv.example          # ✅ chỉ svc-api, mật khẩu giả: mẫu cho mọi máy
    ├── users.csv                  # ❌ gitignore — svc-api; máy phát triển thêm srhost cho host/, và board cũ chưa đổi
    │                              #   sang vé (§10.6, §10.14)
```

**Broker là EMQX chạy trong Docker Desktop** trên máy phát triển, cùng bản và cùng khuôn với repo face
attendance. Docker Desktop mở cổng trên máy Windows, nên board nối tới **IP LAN của máy** ở cổng 1883, không
phải tới địa chỉ của WSL. Dashboard chỉ ở loopback, cổng 18084 vì broker của repo face attendance đã giữ
18083 trên cùng máy. **Bàn thử cũng đòi mật khẩu**, hai tầng theo thứ tự (§10.6, Tài khoản board): tầng `http` hỏi `POST /api/mqtt/auth` của `api` cho board có vé hay đang xin vé bằng mã lô, rồi bảng user nội bộ nạp từ `users.csv` lúc khởi động, chỉ còn `srhost`, `svc-api` và board cũ chưa đổi sang vé. Board đăng nhập bằng username là `deviceId`, mật khẩu ở NVS `device/mqtt_pass`. `make broker-up` từ chối chạy khi chưa có `users.csv`. Retained lưu xuống đĩa (`EMQX_RETAINER__BACKEND__STORAGE_TYPE=disc`): để trong RAM thì
broker khởi động lại là mất `status` `offline` của máy đang tắt. Bàn thử dùng `mqtt://` trong mạng LAN;
`prod` chỉ nhận `mqtts://` (§7.5).

### 4.8 `tools/`

| Script | Việc | Chạy ở |
|---|---|---|
| `gen_contracts.py` | sinh mọi file ở bảng §4.2; chạy hai lần cho ra file giống hệt | `make gen`, CI |
| `check_comments.py` | luật comment CLAUDE.md §2.3, §2.4, §2.6 | pre-commit, CI |
| `check_layers.py` | bảng tầng §4.5.4, cấm `espressif/esp-sr` ngoài `test_apps/espsr_compare/` (§4.5.1) | pre-commit, CI |
| `check_purity.py` | `common`, `dsp_*`, `lang_*` không include FreeRTOS, driver, log, heap | pre-commit, CI |
| `check_notice_kinds.py` | mỗi loại thông báo có mặt ở enum `NoticeKind`, hai bảng tra, các câu của web, hai catalogue, câu màn khoá của hai catalogue và `sw-words.js`; nhóm của nó khớp giữa `api` và web; câu màn khoá không chỗ trống (§10.11) | pre-commit, CI |
| `gen_sw_words.py` | chữ màn khoá của tin đẩy: mục `push` và `app.name` của hai catalogue ra `frontend/public/sw-words.js`; `--check` so với file đã commit (§10.11) | pre-commit, CI |
| `budget.py` | gộp CSV của `bench_*` ở `docs/measurements/bench/` thành bảng RAM và µs theo module (TỔNG QUAN V5.0.10); CSV commit cùng bảng nên `make report` dựng lại số chỉ từ repo | `make measure` |
| `ci_status.py` | đọc kết quả GitHub Actions của một commit bằng `gh`, gắn trạng thái lên đúng commit ấy trên Gitea qua API | `make ci-status` |
| `board_link/sitecustomize.py` | Python của mọi đích make chạm board nạp nó trước tiên qua `PYTHONPATH`; khi `serial.rfc2217` được nạp, timeout đọc chỉ đặt ở phía WSL, không gửi sang cầu (§2.1) | đích board của Makefile |
| `tests/` + `__init__.py` | `unittest` cho chính các script trên: hợp đồng hợp lệ, generator tất định và C sinh ra chạy đúng, mỗi luật kiểm có một ca vi phạm cố ý | `make test`, CI |

### 4.9 Cấm hardcode — mỗi hằng số có đúng một nguồn

| Loại | Nguồn duy nhất | Phần còn lại lấy về bằng |
|---|---|---|
| Chân GPIO | `bsp_board/include/app_config.h` + §2.2 | `#include "app_config.h"` |
| Lưới thời gian | `contracts/grid.yaml` | `gen_grid.h` · `srpipe.generated.grid` |
| Hình học dàn, thứ tự kênh, dấu | `contracts/array.yaml` | `gen_array.h` · `srpipe.generated.array` |
| Đặc trưng bộ nhận dạng đọc (dải mel, cao độ), luật cắt câu từ `vad`, cửa sổ `LENH` | `contracts/listen.yaml` | `gen_listen.h` · `srpipe.generated.listen` |
| Cửa sổ và khâu đặc trưng của b0, đường chip của `speaker` | `contracts/speaker.yaml` | `gen_speaker.h` · `srpipe.generated.speaker` |
| Ngưỡng của model (`δ₁` `δ₂` `δ₃` của `command`, ngưỡng điểm của `speaker`, ngưỡng và số khung làm trơn của `wake`) | `meta.json` của hàng deploy | header ảnh model (§6.3) |
| Trường payload MQTT | `contracts/schema/*.json` | `gen_payload.h` · `srhost.generated.payload` |
| Topic, QoS, retained | `contracts/mqtt_topics.yaml` | `gen_topics.h` · `srhost.generated.topics` |
| Khuôn luồng tiếng | `contracts/stream/frame.yaml` | `gen_stream.h` · `srhost.generated.stream` |
| Tiếng bíp: tần số, số tiếng, độ dài, mức | `contracts/tones.yaml` | `gen_tones.h` |
| Cỡ ảnh, chất lượng JPEG, số khung chờ phơi sáng, khuôn khúc ảnh, id của hai lệnh ảnh, lời ghi chú, thẻ nhớ, năm sớm nhất và khoảng nhận giờ GPS, múi giờ mặc định | `contracts/vision.yaml` | `gen_vision.h` · `srhost.generated.vision` |
| Giới hạn bộ việc, từ điển và giờ chờ của lượt, giữ nút bao lâu, cỡ khúc giọng, chữ các câu chung | `contracts/journal.yaml`, chữ ở `contracts/responses/vi.json` | `gen_journal.h` · `journal.ts` |
| Nhịp đọc và báo `up/sensors`, hồng ngoại, luật giữ bản GPS và ngưỡng đứng yên, đang đi, mọi số của định vị cam mũ (mục `nav`, §3.20) | `contracts/sensing.yaml` | `gen_sensing.h` · `srhost.generated.sensing` |
| Model đang deploy, sha256 | `contracts/models.lock.json` | đọc file |
| Danh mục hành chính: tỉnh, phường/xã, mã, nguồn ghim | `contracts/places_vn.json`, làm mới bằng `tools/places_vn.py` | `places.ts` sinh cho `api` và web |
| Bộ lệnh mặc định, câu trả lời | `contracts/commands/`, `contracts/responses/` | nướng vào LittleFS |
| Ngưỡng khớp golden | `contracts/golden/<khối>/tolerance.yaml` | đọc file |
| Hệ số hiệu chuẩn từng board | NVS `calib/*` (§6.2) | `sys_storage` — **số đo**, không phải hằng số |
| Tham số số của module `dsp_afe` (tần số cắt, dải, bước học, hằng thời gian, bảng mô hình `vad`), và tập module sản phẩm bật (`modules:`) | `contracts/afe.yaml` | `gen_afe.h` · `srpipe.generated.afe`; bản dựng chỉ chọn module bật bằng Kconfig |
| Ngưỡng vận hành (`wake`, từ chối lệnh, gain sàn) | NVS `kws/*`, `afe/*`; `afe/*` gieo từ `contracts/afe.yaml`, `kws/*` từ header ảnh, ảnh không mang thì từ `Kconfig` của `svc_listen` | `SET_CONFIG` qua MQTT |
| URL broker, máy nhận luồng, credential | NVS `device/*`, giá trị lùi ở `Kconfig` | `sys_storage` |
| Đường dẫn dữ liệu | `ml/configs/common/paths.yaml` | nạp config |
| Chuẩn phụ đề: ký tự mỗi dòng, số dòng, tốc độ đọc, thời lượng, khoảng hở, quãng im luôn cắt | `contracts/subtitle.yaml` | `srpipe.generated.subtitle` · `subtitle.ts` của web |
| Siêu tham số | `ml/configs/**/*.yaml` | nạp config |
| Số hiệu firmware | `PROJECT_VER` trong `firmware/CMakeLists.txt` | `esp_app_get_description()` |
| Biến môi trường `host/`, `deploy/` | `.env.example` của từng khối | nạp lúc khởi động, thiếu là chết ngay |
| Loại thông báo: nhóm, mức, người nhận, đóng tay; cơ chế của chúng (lý do khởi động là sập, cửa sổ 24 giờ của job) | `backend/src/modules/notifications/notice-kinds.ts`; ngưỡng người vận hành chỉnh là `NOTICE_*` của `backend/.env.example` (§10.11) | `import`, `config/env.schema.ts` |
| Chữ màn khoá của tin đẩy, tên ứng dụng trên tin | mục `push` và `app.name` của `frontend/messages/{vi,en}.json` (§10.11) | `frontend/public/sw-words.js` sinh bằng `tools/gen_sw_words.py` |
| Nhãn tiếng Việt của lớp nhận diện | bảng `DetectLabel` của `api`, đi theo gói `detect` (§10.9): 80 lớp COCO đã duyệt nạp bằng migration, gói mang `names_vi`, người sửa ở bước Nhãn tiếng Việt của gói; không dịch máy (chủ repo 08/12) | web đọc `GET /detect-labels`; giao diện tiếng Anh hiện tên lớp của model |
| Khoá VAPID của tin đẩy, các dịch vụ đẩy được gửi tới | `VAPID_*`, `PUSH_ENDPOINT_HOSTS` của `backend/.env.example` (§10.11) | `config/env.schema.ts`; web hỏi khoá công khai qua `GET /notifications/push-key` |

Số đo được — µs, KB, tỉ lệ bắt — **không phải hằng số**: chúng ở `docs/measurements/`.

### 4.10 `backend/` — NestJS, API của hệ web (§10)

Theo khuôn `backend/` của repo face attendance (§4.6 của repo ấy): ESM, TypeScript 6, Prisma 7 với `@prisma/adapter-pg`,
cấu hình ở `bootstrap.ts`, e2e bằng `node --test` trên bản `tsc` biên dịch. Ở máy phát triển, `make backend-test` chạy e2e
trên database riêng (tên database của `DATABASE_URL` thêm `_e2e`, cùng máy Postgres, tạo khi chưa có) và db 1 của Redis, không
bao giờ trên database và hàng đợi của `api` đang chạy: e2e tạo rồi xoá người nói thử, mà mã `spk_` lấy từ sequence không lùi,
nên chạy trên database thật thì tiêu mã thật (07/12 mất 50 mã trong một buổi), còn worker của bản thử thì giành job của `api`
thật. CI có Postgres và Redis riêng.

```
backend/
├── Dockerfile                        # multi-stage: build → node:24-alpine
├── .env.example                      # ✅ mọi biến, giá trị giả; .env thật ❌ gitignore
├── package.json  ├── tsconfig.json  ├── tsconfig.build.json  ├── nest-cli.json
├── prisma.config.ts                  # url của datasource, lệnh seed
├── prisma/{schema.prisma, migrations/, seed.ts, demo.ts}
│                                     # seed: tài khoản mỗi vai, vài câu và bộ lệnh; demo: board, mẫu, job giả để xem màn
├── test/*.e2e-spec.ts                # e2e có Postgres, Redis, MinIO, EMQX như CI
└── src/
    ├── main.ts  ├── bootstrap.ts  ├── app.module.ts
    ├── config/env.schema.ts          # ★ zod — chỗ DUY NHẤT đọc process.env
    ├── common/
    │   ├── generated/                # ★ sinh từ contracts/ — commit, không sửa tay (§10.15)
    │   ├── dto/error-body.dto.ts     # khuôn lỗi duy nhất: statusCode, message là mã, fields, path, ts
    │   ├── dto/{pagination, cursor}.dto.ts   # skip/take có trần, con trỏ (khoá, id), đếm có trần (§10.12)
    │   ├── dto/batch.dto.ts          # lô mã của thao tác hàng loạt, tới BATCH_MAX; số làm được và số bỏ qua (§10.12)
    │   ├── local-day.ts              # một ngày của bộ lọc theo APP_TIMEZONE thành hai mốc UTC (§10.12)
    │   ├── places.ts                 # mã tỉnh, phường/xã thành tên và địa chỉ đầy đủ, kiểm xã thuộc tỉnh (§10.5)
    │   ├── filters/all-exceptions.filter.ts   # mọi lỗi ra ErrorBody; lỗi lạ chỉ ra INTERNAL_ERROR
    │   ├── decorators/api-docs.decorator.ts   # ApiErrors: mỗi mã lỗi của thao tác một dòng trong Swagger
    │   ├── decorators/{public, roles, scoped, viewer, audited, publisher, heavy}.decorator.ts   # khai trên route,
    │   │                             #   guard và Swagger đọc lại; publisher: route chỉ mở cho vé máy phát hành
    │   │                             #   (§10.10); heavy: route nặng, có hạn riêng (§10.14)
    │   ├── guards/{jwt-auth, rate, roles, scope}.guard.ts   # toàn cục, chạy theo thứ tự ấy, mặc định phải đăng nhập;
    │   │                             #   rate: request mỗi tài khoản mỗi phút (§10.14); scope: USER chỉ chạm board và
    │   │                             #   mẫu của mình (§10.4), ngoài tầm thì như không có
    │   ├── guards/publisher.guard.ts # chỉ route publisher: vé máy so với sha256 của RELEASE_PUBLISHERS, ra tên máy
    │   ├── interceptors/audit.interceptor.ts   # mỗi lần ghi một dòng AuditLog
    │   ├── speech.client.ts          # gọi service asr (/check) và align (/align) cho ghi chú và mẫu (§10.8)
    │   ├── speaker.client.ts         # gọi service speaker (/embed); embedding float32 ra byte và lại, cosine (§10.18)
    │   ├── storage/minio.service.ts  # tải lên, cả theo dòng; đọc cả object hay một đoạn byte
    │   ├── storage/zip-index.ts      # đọc mục lục zip của một object bằng đoạn byte, cả zip64, không giải nén (§10.9)
    │   ├── storage/zip-write.ts      # zip lưu không nén, viết theo dòng, cho Đóng gói ghi chú (§10.9)
    │   └── storage/signed-link.ts    # URL ký có hạn tới route của chính api: HMAC trên đường và hạn (§10.14)
    ├── modules/
    │   ├── auth/                     # đăng nhập, phiên làm mới xoay vòng, khoá khi sai nhiều, vé mở tài liệu API
    │   ├── users/                    # tài khoản và vai, chỉ ADMIN; đổi vai, khoá, đặt lại mật khẩu cắt mọi phiên
    │   ├── devices/                  # sổ thiết bị, chờ nhận, snapshot, telemetry gộp; vé broker của board và
    │   │                             #   POST /mqtt/auth EMQX hỏi (board-tickets, mqtt-auth, §10.6)
    │   ├── claims/                   # link nhận máy: trả lời up/claim, xem, nhận, đăng ký sau link (§10.6)
    │   ├── projects/                 # dự án: số đếm, mặc định, gửi mặc định khi một board được nhận (§10.6, Dự án)
    │   ├── captures/                 # lần chụp của board C: capture-intake nhận tệp và bản ghi từ mqtt, ghi bucket
    │   │                             #   captures và Capture rồi mới ack (§10.6); đọc, lọc, đếm, ảnh và ghi chú qua URL ký
    │   │                             #   note-speakers: người nói của lời ghi chú, chấm và chấm lại (§10.18)
    │   ├── activities/               # loại việc và luật, dựng activity_set, gửi xuống board; lượt làm việc, gắn việc (§10.17)
    │   ├── voices/                   # câu giọng: việc cho container voice/, bucket voices, trả khúc cho board (§10.17)
    │   ├── sensors/                  # chuỗi số đo và vị trí của board C; TrackPoint từ file vết, Hành trình, chốt vị trí
    │   │                             #   ảnh chụp lúc đứng (§3.20)
    │   ├── board-files/              # file trên thẻ gửi qua up/file: ghép khúc, bucket boardfiles, BoardFile, ack (§3.20)
    │   ├── mqtt/                     # ★ cầu MQTT: nghe up/, kiểm schema, phát down/; chunks.ts ghép khúc ảnh, ghi chú, mẫu
    │   ├── commands/                 # bộ lệnh, kiểm như host/commands.py
    │   ├── speakers/                 # người nói, phiếu đồng ý, danh sách xuống board; voiceprints: dấu giọng máy chủ (§10.18)
    │   ├── phrases/                  # CSDL câu cần dạy; passages: đoạn văn đăng ký giọng, sửa trên web, down/enrol (§10.18)
    │   ├── recording/                # phiên thu, tải lên từ trình duyệt; việc thu giao cho nhiều board, người dùng của board (thêm, sửa, xoá từ trang board), kết quả, mẫu của board; enrol: phần đăng ký giọng của một người (§10.18)
    │   ├── samples/                  # mẫu, duyệt, xoá theo yêu cầu
    │   ├── imports/                  # nhập kho tải về
    │   ├── datasets/                 # đóng băng, manifest
    │   ├── packages/                 # gói detect của nơi học: zip vào MinIO theo dòng, kiểm mục lục, tên lớp và
    │   │                             #   nhãn tiếng Việt của lớp, bảng DetectLabel (§10.9)
    │   ├── jobs/                     # ★ bảng job và chuỗi học cho worker: tạo, huỷ, nhật ký, tiến độ; chuỗi: giá trị
    │   │                             #   chờ, chạy lại từ bước hỏng (§10.9)
    │   ├── releases/                 # bản phát hành máy gửi (kiểm ảnh, nguồn, nối chuỗi học), đọc; rollout, down/ota;
    │   │                             #   vision-switch.service.ts: đổi model thị giác cùng luật vật (§10.10)
    │   ├── notifications/            # ★ hệ thông báo (§10.11): notice-kinds.ts bảng tra loại; tin và việc, người
    │   │                             #   nhận, xét heartbeat, sensors, status; lượt quét notify; đánh dấu, lựa chọn, giữ;
    │   │                             #   push.service.ts: máy nhận đẩy, gửi qua hàng notify, gom, thân tin không tên
    │   ├── realtime/                 # socket.io: tin của board theo phạm vi, tin thông báo tới đúng tài khoản
    │   ├── audit/                    # ghi AuditLog, đọc lại cho ADMIN
    │   ├── search/                   # GET /search: chỉ đọc, không giữ bảng, qua guard phạm vi (§10.12)
    │   ├── system/                   # GET /system/health của trang Sức khoẻ: dịch vụ và độ trễ, máy chạy job, hàng đợi,
    │   │                             #   ổ đĩa theo số đo của MinIO, bảng lớn dần, board; chỉ đọc, chỉ ADMIN (§10.12);
    │   │                             #   canh mỗi HEALTH_WATCH_SECONDS mở và đóng việc SYSTEM_ALERT (§10.11)
    │   └── health/                   # GET /health: Postgres, Redis, MinIO
    ├── queue/{queue.module.ts, queues.ts, processors/}   # BullMQ: lượt quét thông báo, chữ có mốc, mẫu, bảng lớn dần
    ├── database/{database.module.ts, prisma.service.ts, redis.service.ts}   # prisma.service: tìm trên chữ gập dấu
    └── database/partitions.service.ts   # bảng lớn dần (§10.5): tạo trước phân vùng tháng, bỏ tháng hết hạn, xoá dòng quá hạn
```

**Tài liệu API (Swagger).** Theo face attendance: mọi route có trong tài liệu ở `/api/docs`, bản JSON ở `/api/docs/json`,
không route nào lọt.

- Mỗi controller có `@ApiTags`; mỗi thẻ có một câu mô tả trong bảng thẻ ở `bootstrap.ts`.
- Mỗi thao tác có `@ApiOperation` với `summary` một câu, thêm `description` khi có luật cần nói (giới hạn, trạng thái,
  ai thấy gì); có kiểu trả về (`@ApiOkResponse`, `@ApiCreatedResponse`…) và mọi mã lỗi nó trả, khai bằng `@ApiErrors`.
- Mỗi trường của DTO vào và ra có `@ApiProperty` với `description` và `example`; đơn vị nằm trong tên (CLAUDE.md §3).
- Đầu mô tả mỗi thao tác tự ghi ai được gọi (công khai, hay những vai nào), đọc từ guard lúc dựng tài liệu, không viết tay.
- Lỗi chỉ một khuôn `ErrorBody`; `message` là mã `UPPER_SNAKE`, không câu chữ (CLAUDE.md §3.1), web đổi mã thành câu. Lỗi
  kiểm dữ liệu là `VALIDATION_FAILED` kèm `fields`, lỗi của bộ đọc body là `BODY_INVALID` hay `BODY_TOO_LARGE`.
- **Chữ trong tài liệu viết tiếng Việt** (chủ repo, 03/12/2026): tiêu đề, mô tả, `summary`, `description` của thao tác,
  thẻ và trường. Đây là ngoại lệ duy nhất của luật "chữ trong code tiếng Anh": tài liệu API là văn bản cho người đọc như
  `docs/`. Tên định danh, tên thẻ, mã lỗi và comment vẫn tiếng Anh.
- e2e kiểm chính tài liệu, có đối chứng âm: thao tác thiếu `summary` hay thẻ, lỗi không theo `ErrorBody`, trường thiếu mô
  tả, hay chữ mô tả không phải tiếng Việt thì đỏ.
- Ở máy chủ công ty tài liệu chỉ mở cho `ADMIN` và chỉ đọc, như face attendance (E16-T5); máy phát triển mở.

### 4.11 `frontend/` — Next.js, giao diện của hệ web (§10.12)

Theo khuôn `frontend/` của repo face attendance (§4.7 của repo ấy): Next.js 16 App Router, React 19, Tailwind 4, Kumo
ghim bản, Phosphor, Inter, next-intl, TanStack Query, socket.io-client. Khác ở một chỗ: chạy trong Docker sau Traefik
(`output: "standalone"`), không Vercel.

```
frontend/
├── Dockerfile                        # build → node:24-alpine, chạy server standalone
├── .env.example  ├── .dockerignore  ├── package.json  ├── next.config.ts  ├── tsconfig.json  ├── postcss.config.mjs
├── proxy.ts                          # next-intl: địa chỉ trần về /vi; CSP mang nonce mới mỗi request (§10.14)
├── i18n/{routing.ts, request.ts, navigation.ts}
├── messages/{vi.json, en.json}       # mọi chữ hiện ra, không chữ cứng trong component
├── public/{manifest.webmanifest, logo.svg, favicon.ico, icon-192.png, icon-512.png, icon-maskable.png, apple-touch-icon.png}
├── public/sw.js                      # service worker: nhận tin đẩy, hiện ở màn khoá, chạm thì mở trang (§10.11)
├── public/sw-words.js                # ★ sinh từ mục push của messages bằng tools/gen_sw_words.py — không sửa tay
├── lib/{nav.ts, theme.ts, env.ts, cn.ts}   # nav.ts: bảng mục điều hướng của mọi vai, cho thanh bên lẫn thanh tab
├── lib/{api.ts, socket.ts, fault.ts, format.ts, generated/}   # generated/ sinh từ contracts/
├── lib/auth.ts                       # phiên: access token chỉ trong bộ nhớ, cookie làm mới mở lại phiên khi tải trang
├── lib/history.ts                    # gác nút Back theo đăng nhập, gấp lịch sử của tab khi đăng xuất
├── lib/url-state.ts                  # tìm, lọc, sắp của một danh sách, và lớp đang mở trên trang (khung xem, ảnh đầy
│                                     #   màn hình), nằm trên đường dẫn (§10.12)
├── lib/zoom.ts                       # chỗ và cỡ của một ảnh trên màn: vừa màn, phóng quanh một điểm, không hở mép (§10.12)
├── lib/subtitles.ts                  # giờ hiện của câu phụ đề, từ đang nói, tệp .srt, từ bản ghi có mốc giây (§10.8)
├── lib/alike.ts                      # hai câu gọi nghe gần giống nhau: lệch không quá một phụ âm đầu, vần hay thanh (§10.17)
├── lib/zip-check.ts                  # đọc mục lục và bảng chữ của zip kho ngay trong trình duyệt, kiểm trước khi tải (§10.9)
├── components/
│   ├── nav/{sidebar.tsx, tab-bar.tsx, top-bar.tsx}   # thanh bên màn rộng, thanh tab đáy màn hẹp (§10.12)
│   ├── nav/{section-bar.tsx, breadcrumb.tsx}   # thanh tab phụ của một mục; vệt điều hướng của thanh trên
│   ├── nav/account-menu.tsx          # menu tài khoản ở thanh trên: Cài đặt, đổi mật khẩu, giao diện, đăng xuất
│   ├── search/global-search.tsx      # ô tìm kiếm và bảng lệnh: trang, rồi bản ghi từ GET /api/search
│   ├── ui/{page.tsx, theme-toggle.tsx, bottom-bar.tsx, skeleton.tsx, password-field.tsx, failed.tsx, pill.tsx}   # chỉ
│   │                                 #   thứ Kumo không có,
│   │                                 #   như face attendance; password-field: hiện/ẩn, thước độ mạnh; page: khung trang
│   │                                 #   và khung một bản ghi, ở trang riêng hay ở hộp mở tại chỗ (§10.12)
│   ├── ui/filter-bar.tsx             # tìm và lọc trên bảng, số đếm trong lựa chọn; tấm trượt trên điện thoại (face attendance)
│   ├── ui/{date-field.tsx, optional.tsx}   # ô ngày: lịch của Kumo trên máy tính, bánh xe ngày của máy trên điện thoại
│   ├── ui/notify.ts                  # thông báo nổi: mọi thao tác kết thúc bằng "xong" hay câu lỗi
│   ├── ui/contact-fields.tsx         # số điện thoại, email, địa chỉ: một bộ ô cho Tài khoản, Cài đặt và Nhận máy (§10.5)
│   ├── tables/{data-table.tsx, card-list.tsx}   # bảng trên máy tính, thẻ trên điện thoại, chọn nhiều dòng (face attendance)
│   ├── tables/batch.tsx              # gửi một lô mã, báo số làm được và lý do bỏ qua, hỏi lại thao tác không lấy lại được (§10.12)
│   ├── devices/{shared.tsx, owner-dialogs.tsx, device-cards.tsx, journey.tsx}   # cột, hộp nhận, sửa; thẻ một board;
│   │                                 #   journey.tsx: Hành trình, các chặng của vết đi với link Google Maps (§3.20)
│   ├── commands/{command-editor.tsx, send-set.tsx}   # sửa các lệnh của một bộ; hai hộp Gửi và bước của từng board sau khi gửi (§10.17)
│   ├── speakers/board-work.tsx       # việc thu đang mở trên board của một người; việc thu và người thu của một board (§10.7)
│   ├── speakers/speaker-panel.tsx    # một người thu: giọng, phiếu, board, mẫu, sửa, xoá giọng; ở trang của họ và ở hộp mở tại chỗ
│   ├── devices/board-page-card.tsx   # thẻ Trang của board: địa chỉ, mật khẩu cài đặt, đổi mật khẩu (§10.7)
│   ├── devices/board-settings-card.tsx   # thẻ Cài đặt board từ xa: âm lượng, Wi-Fi, cho chủ và quản trị (§10.6)
│   ├── recording/{player.tsx, subtitles.tsx, transcript.tsx}   # trình phát của một bản thu: máy phát, thanh thời gian, phím;
│   │                                 #   phụ đề trên ảnh và danh sách câu; hộp sửa phụ đề (§10.8)
│   ├── nav/section-head.tsx          # đầu chung của các trang Thu mẫu, và của các trang Lệnh và giọng: tab gạch chân có số (§10.12)
│   ├── samples/{shared.tsx, sample-list.tsx}   # kiểu, nhãn của mẫu, người nói, câu;
│   │                                 #   danh sách mẫu, nghe tại chỗ, nghe lần lượt mẫu đang chờ (§10.7, §10.8)
│   ├── samples/{phrase-picker.tsx, phrase-dialog.tsx}   # cây tick câu để giao thu; hộp thêm, sửa từ đánh thức và câu gần giống
│   ├── samples/passages.tsx          # khối Đoạn văn đăng ký giọng ở Câu cần thu: xem, sửa cả ba đoạn một lần (§10.18)
│   ├── captures/{capture-grid.tsx, box-overlay.tsx}   # lưới lần chụp, thẻ Ảnh mới nhất; khung vẽ đè lên ảnh lúc xem,
│   │                                 #   theo width × height của detect
│   ├── captures/{capture-viewer.tsx, picture-zoom.tsx}   # khung xem, và ảnh cùng lời ghi chú của một lần chụp ở khung xem
│   │                                 #   lẫn trang riêng; ảnh đầy màn hình của cả hai (§10.12)
│   ├── captures/{entry-steps.tsx, assign-activity.tsx}   # các bước và các lần chụp của một lượt board dẫn; gắn việc, đổi việc (§10.17)
│   ├── captures/shared.tsx           # kiểu, khoá truy vấn, nhãn tiếng Việt của lớp và tên lớp khớp chữ gõ, số đo lúc chụp
│   ├── activities/{activity-form.tsx, board-activities.tsx, voice-state.tsx, shared.tsx}   # sửa một loại việc; thẻ Board đang
│   │                                 #   nghe và bắt đầu một việc từ web; câu giọng đã có hay đang sinh, nghe thử; kiểu và nhãn (§10.17)
│   ├── releases/shared.tsx           # kiểu, cỡ, chip và board của một bản phát hành (§10.10)
│   ├── datasets/shared.tsx           # kiểu, nhãn vai, số bản thu, người nói và giờ của từng vai (§10.9)
│   ├── datasets/dataset-record.tsx   # một phiên bản dữ liệu: ở trang riêng và ở hộp mở tại chỗ (§10.9, §10.12)
│   ├── releases/rollout.tsx          # thẻ Bản mới nhất, nhãn cập nhật của dòng board, thẻ Cập nhật của một board
│   ├── releases/vision-switch.tsx    # hộp Sửa việc rồi đổi, dòng Đổi model của một board (§10.10)
│   ├── releases/release-record.tsx   # một bản phát hành: ở trang riêng và ở hộp mở tại chỗ (§10.10, §10.12)
│   ├── jobs/{log-stream.tsx, progress.tsx, workers.tsx, ladder.tsx}   # nhật ký; trạng thái, thời gian; máy; bảng hàng int8
│   ├── jobs/{job-record.tsx, training-run.tsx}   # một job, một lượt huấn luyện: ở trang riêng và ở hộp mở tại chỗ (§10.12)
│   ├── jobs/detect-packages.tsx      # gói detect: hộp tải zip lên có tiến độ rồi bước Nhãn tiếng Việt, chọn gói
│   │                                 #   khi học lại, sửa nhãn của gói đang chọn (§10.9)
│   ├── notifications/kinds.ts        # ★ bảng tra loại thông báo của web: biểu tượng, nhóm, câu, trang mở (§10.11)
│   ├── notifications/{notice-row.tsx, notice-list.tsx, bell.tsx, notice-prefs.tsx}   # một dòng (câu, trạng thái,
│   │                                 #   menu), danh sách của chuông, chuông, ô bật tắt từng loại và kênh của Cài đặt (§10.11)
│   └── notifications/{push-switch.tsx, push-devices.tsx}   # công tắc đẩy của máy này hay lý do không bật được; các máy
│                                     #   đang nhận đẩy, gỡ từng máy (§10.11)
└── app/
    ├── globals.css  ├── providers.tsx    # providers đăng ký public/sw.js
    └── [locale]/
    ├── layout.tsx  ├── page.tsx  ├── error.tsx  ├── not-found.tsx  ├── [...rest]/page.tsx
    ├── (auth)/{layout.tsx, login/page.tsx, change-password/page.tsx}   # đổi mật khẩu ở khung cửa, như face attendance
    ├── (auth)/claim/page.tsx         # nhận máy từ một link: tạo tài khoản hay đăng nhập, rồi board về tài khoản ấy
    └── (dashboard)/
        ├── layout.tsx  ├── overview/page.tsx
        ├── devices/{page.tsx, [id]/page.tsx, projects/page.tsx}   # chờ nhận là một lựa chọn của bộ lọc, không phải trang; Dự án là tab thứ hai của Thiết bị (§10.6)
        ├── captures/{page.tsx, [id]/page.tsx}   # mục Nhật ký: mọi lần chụp, cả hai loại, một danh sách (§10.12)
        ├── activities/{page.tsx, new/page.tsx, [id]/page.tsx}   # Loại việc: câu gọi, hành động, câu máy nói (§10.17)
        ├── record/{page.tsx, give/page.tsx}   # việc thu đang mở trên các board; trang Giao thu: board nào, câu nào, đọc thế nào (§10.7)
        ├── samples/page.tsx  ├── phrases/page.tsx  ├── command-sets/{page.tsx, [id]/page.tsx}  ├── voices/page.tsx
        ├── speakers/{page.tsx, [id]/page.tsx}  ├── imports/page.tsx  ├── datasets/{page.tsx, new/page.tsx, [id]/page.tsx}
        ├── training/{page.tsx, [id]/page.tsx}  ├── jobs/{page.tsx, [id]/page.tsx}
        ├── releases/{page.tsx, [id]/page.tsx}  ├── rollouts/page.tsx
        ├── notifications/{page.tsx, open/[id]/page.tsx}   # chạm một tin đẩy mở open/: đánh dấu đã đọc rồi tới trang của nó
        ├── users/page.tsx  ├── audit/page.tsx  ├── system/page.tsx
        └── me/page.tsx               # Cài đặt của người đang dùng: tài khoản, mật khẩu, thông báo, giao diện, ngôn ngữ;
                                      #   menu tài khoản mở nó
```

### 4.12 `worker/` — Python, việc tính toán của hệ web (§10.8, §10.9, §10.17, §10.18)

Mỗi việc tính toán một thư mục, cùng một khuôn: `Dockerfile` và mã của nó trong thư mục ấy, model ghim ở `ml/configs/`, tệp compose
ở `deploy/`, `.env` của máy chạy nó cạnh mã (§10.13). Gốc `worker/` là máy chạy job học.

```
worker/
├── Dockerfile                        # môi trường của mọi lệnh học, không có code: Ubuntu 24.04, python, make, git, và venv
│                                     #   theo ml/uv.lock, worker/uv.lock, host/uv.lock; repo gắn vào lúc chạy (§10.13)
├── uv.sh                             # `uv` của image: mỗi dự án chạy trên venv của nó trong image, không cài gì lúc chạy
├── pyproject.toml  ├── uv.lock       # phụ thuộc path: ../ml (srpipe), ../host (srhost)
├── src/srworker/
│   ├── __main__.py                   # vòng chính: báo máy, nhận job, chạy, nghỉ; SIGINT dừng sau job đang chạy; SIGINT
│   │                                 #   lần hai hay SIGTERM trả job về hàng rồi dừng; repo sang commit khác thì tự chạy lại
│   ├── config.py                     # ★ chỗ DUY NHẤT đọc biến môi trường của worker/
│   ├── catalog.py                    # danh mục lệnh và chuỗi: server_goals.json cộng mô tả `##` của Makefile
│   ├── jobs.py                       # nhận job bằng SELECT … FOR UPDATE SKIP LOCKED, chạy, ghi trạng thái; bước chuỗi
│   │                                 #   chỉ khi bước trước xong, trên máy của chuỗi; chuyển run sang bước nhận run
│   ├── run_make.py                   # chạy make <lệnh> TÊN=giá trị trong nhóm tiến trình riêng; huỷ = SIGINT cả nhóm
│   ├── storage.py                    # MinIO: kéo manifest, đẩy nhật ký và kết quả
│   ├── materialize.py                # chép tệp của một Dataset xuống raw/app/<dataset>/ theo sha256, ghi .tsv (§10.9)
│   ├── imports.py                    # giải zip của một lần nhập vào raw/import/<tên>/, đẩy bảng sàng lọc lên (§10.9)
│   ├── fetch.py                      # tải kho FETCH: bộ HF ở commit ghim, hay zip ở URL kèm sha256, kiểm từng tệp
│   ├── packages.py                   # kéo gói detect đã tải lên web xuống interim/detect/<tên>/ trước detect-import
│   ├── unzip.py                      # giải zip qua thư mục tạm: chặn đường tuyệt đối, .., liên kết, tổng cỡ quá trần
│   ├── check.py                      # kiểm mẫu: sàng lọc srpipe, gọi asr, chuẩn hoá lang_vi, CER
│   └── release.py                    # gửi ảnh lên api bằng vé của máy: ảnh bước phát hành khai, hay của make release,
│                                     #   make models-release; make release-token tạo vé (§10.10)
├── asr/
│   ├── Dockerfile                    # sherpa-onnx + Zipformer 30M tiếng Việt, onnxruntime + model dấu câu (§3.21) sẵn
│   │                                 #   trong image, không gọi mạng lúc chạy
│   └── server.py                     # POST /transcribe: WAV vào; câu phụ đề có dấu, mốc từng từ ra theo khuôn transcript (§10.8)
├── align/
│   ├── Dockerfile                    # trên image Montreal Forced Aligner mà make spans dùng, model vietnamese_mfa sẵn
│   └── server.py                     # POST /align: WAV và chữ vào, mốc từng từ ra (§3.11, §10.8)
├── speaker/
│   ├── Dockerfile                    # onnxruntime + bộ trích người nói ONNX của make speaker-onnx sẵn trong image (§10.18)
│   └── server.py                     # POST /embed: WAV vào; embedding đơn vị và tên model ra (§10.18)
├── voice/                            # container đọc giọng của board trên máy GPU, compose ở deploy/voice.yml (§4.13)
└── tests/
```

### 4.13 `worker/voice/` — giọng của board (§10.17)

Chép cách làm của `voice/` ở repo face attendance: cùng model, cùng giọng nữ. Nằm trong `worker/` như mọi phần tính toán (chủ repo
18/12), compose riêng ở `deploy/voice.yml` vì nó chạy trên máy có GPU, có thể khác máy web (§10.13). Khác ở hai chỗ: `api` nghe lại bằng service `asr` của hệ thay cho
một bộ nghe trong container, và thêm phép kiểm của một câu dài (§10.17), vì bên ấy chỉ đọc tên người.

```
worker/voice/
├── Dockerfile                        # python, venv theo uv.lock, gcc cho OmniVoice; cùng các lớp với image của face attendance
├── pyproject.toml  ├── uv.lock       # trùng từng byte với bản của face attendance, để hai image dùng chung lớp torch trên một máy
├── .env.example                      # VOICE_API_URL, VOICE_WORKER_TOKEN, volume cache; .env thật gitignore
├── speech.yaml                       # model ghim, giọng mẫu, nhịp đọc, số bản mỗi câu, ngưỡng của từng phép kiểm
├── speech.py                         # OmniVoice và giọng mẫu: một câu, một seed, một độ dài ra sóng âm
├── checks.py                         # phép kiểm thuần numpy: chỗ ngắt, nhịp, vỡ tiếng, bản nào lệch hơn cả; cắt lặng và đưa về
│                                     #   cùng độ to
├── clip_worker.py                    # vòng chính: POST /voices/claim, đọc nhiều bản, nộp từ bản ít lệch nhất tới khi api nghe đúng
└── tests/test_checks.py              # phép kiểm trên sóng dựng sẵn, có đối chứng âm
```

---
## 5. FreeRTOS: task, nhân, IPC

Sổ kiểm lỗi đồng thời ở `docs/FREERTOS.md` hỏi các bảng dưới có dính lỗi kinh điển nào không; nó
không chép lại các bảng này.

### 5.1 Nguyên tắc chia nhân

| Nhân | Giao cho | Vì sao |
|---|---|---|
| **Nhân 1** | **chỉ `thu_task` và `sach_task`**; khi bật hai nhân, thêm `phu_task` ở ưu tiên 1, dưới cả hai (dưới); board C thêm `cao_task` ở ưu tiên 1 cho front cao độ (dưới) | Chuỗi làm sạch có **hạn cứng mỗi 16 ms**: lỡ một khung là mất khung vĩnh viễn và STFT đứt mạch. Không chung nhân với Wi-Fi, lwIP, hay việc chạy từng đợt nào ở ưu tiên chen được khung |
| **Nhân 0** | Wi-Fi, lwIP, `esp_timer`, esp-mqtt, cộng `nhan_task`, `dieu_task`, `noi_task`, `gui_task`, `luong_task`, `net_task` | Toàn bộ là việc **chịu trễ được nhờ đệm**: `nhan_task` đọc hàng đợi sâu 1 s nên Wi-Fi chen vài chục ms không mất gì |

**Chỗ đổi so với TỔNG QUAN §6.3.** TỔNG QUAN đặt `thu`, `sach` và `nhan` cùng ở nhân 1, trong khi
chính nó tính tải liên tục là 66–81% một nhân và kết luận "một nhân không đủ". Cộng cửa sổ lệnh 11–18
ms mỗi 32 ms (34–56%) vào đó là nhân 1 quá 100% đúng lúc người dùng đang ra lệnh. Đặt `nhan` ở nhân 0
thì nhân 1 còn ~27% với sàn, tới ~51% với NSNet-16k L (§5.6), và mọi dao động của phần nhận dạng không chạm được vào hạn chót của khung.

Cái giá: `nhan_task` chung nhân với Wi-Fi. Hàng đợi `q_clean` sâu 2 s là thứ trả giá ấy, và điểm cao
nhất của nó là con số phải đo ở E14-T6 (TỔNG QUAN V5.7.6). Cao hơn nửa độ sâu thì nới hàng đợi hoặc
giảm việc trên nhân 0, **không** kéo `nhan` về nhân 1.

**Ba thứ IDF mặc định không ghim, phải ghim về nhân 0 bằng Kconfig**: task `tcpip` của lwIP, task
`esp_timer`, task của esp-mqtt (§4.5.8). Để mặc định thì chúng có thể chạy sang nhân 1 giữa một khung.

**Phần nhân 1 để không cho op riêng của `ai_engine`** (ADR-0027, chủ repo 28/10). Kconfig `AI_ENGINE_CORES` chọn
`ONE` (mặc định) hay `TWO`. Ở `TWO`:
- `phu_task` ghim nhân 1 ở ưu tiên 1, dưới `thu` 17 và `sach` 16. Nó chỉ chạy khi hai task ấy chặn, nên không khung
  nào phải chờ nó.
- Mỗi op riêng của `ai_engine` (§3.14) chia việc thành hai phần độc lập. Task chạy mạng làm phần 0, `phu_task` làm
  phần 1. Lý do: b3 chạy 1,4 s trên một nhân, trong khi nhân 1 để không bốn phần năm thời gian (`budget.md`).
- Cái `sach` mất là bus MSPI và dcache dùng chung. µs đỉnh của nó đo trong lúc speaker chạy hai nhân, và phải nằm
  trong 12,8 ms của §5.6.

**Front cao độ ở nhân 1, chỉ board C** (ADR-0058, chủ repo 19/12). Kconfig `SVC_LISTEN_FRONT_FAR`, lớp `sdkconfig.board_c` bật:
- `cao_task` ghim nhân 1 ở ưu tiên 1, dưới `thu` và `sach`, chạy front SwiftF0 (`dsp_spec/swift_front`: ba FFT, căn bậc hai, log; thuần
  DSP, không đồ thị esp-dl) cho hop mà `nhan_task` trao ở đầu mỗi bước. `nhan_task` lấy khung front của hop trước, đã xong trong lúc nó
  làm bước trước, đặt vào chỗ trước kia nó tự tính, nên cao độ y từng số và chỉ trễ thêm một bước (16 ms). Chờ kết quả của chính hop ấy
  thì việc chấm, cùng task, mất đúng lúc chờ: front ở nhân 1 tốn 3,7 ms mỗi bước và chỉ lợi ~0,7 ms (`measurements/board_c.md` §13.8).
  Lúc đứng yên `nhan_task` 52,6%, việc chấm chỉ còn ~39% nhân 0 (`measurements/board_c.md` §13.5).
- Board C một micro: nhân 1 21% lúc đứng yên, thêm front ~36%, lúc loa phát có `aec` ~50%, dưới 80% của §5.6 🔬. Board B hai micro đã ~70%
  lúc nặng nhất nên giữ front ở nhân 0.
- Vùng làm việc của front ghi rồi đọc lại PSRAM trong lúc nhân 0 chạy mạng, đúng kiểu ADR-0027 thấy lệch số. Lệnh console
  `front check <bước>` dựng tạm một front ở nhân 0, chạy song song trên cùng các hop và so từng bit; lệch thì tắt cờ.

### 5.2 Bảng task

Mọi task tạo ở `main/app_tasks.c` bằng `xTaskCreateStaticPinnedToCore` từ một bảng tĩnh; không
component nào tự tạo task (§4.5.3 luật 11). Cột ngăn xếp là **ước ban đầu** 🔬, E14-T3 thay bằng số
đo watermark cộng biên.

| Task | Component | Nhân | Ưu tiên | Ngăn xếp | Kích hoạt | Việc |
|---|---|---|---|---|---|---|
| `thu_task` | `svc_front` | 1 | 17 | 2 KB | chặn trong `drv_audio_read_frame` tới khi DMA đủ một khung | lấy khung `ch0 ch1 [ref]`, gắn `seq`, đẩy chỉ số ô vào `q_frame`; đếm tràn DMA. **Không làm gì khác** |
| `sach_task` | `svc_front` | 1 | 16 | 6 KB | `q_frame` | `dsp_afe_feed` rồi `fetch`; khung sạch vào `q_clean`; ghi `s_afe_stats`; luồng mở thì chép khung vào `sb_stream` không chờ |
| `phu_task` | `ai_engine` | 1 | 1 | 4 KB | chỉ khi `AI_ENGINE_CORES_TWO`; `ai_engine_helper_serve` chờ phần việc tới 100 ms | làm phần 1 của op riêng `ai_engine` mà task chạy mạng giao qua `s_split`, rồi báo xong (§5.1, ADR-0027); hết hạn chờ thì nạp watchdog |
| `cao_task` | `svc_listen` | 1 | 1 | 4 KB, RAM nội | ô việc của `nhan_task` (semaphore nhị phân) | chỉ khi `SVC_LISTEN_FRONT_FAR` (board C, ADR-0058): `svc_listen_front_serve` chờ hop tới 100 ms, chạy front SwiftF0 trên nó, trả khung front về ô việc; không chạm thẻ, mạng hay flash |
| `nhan_task` | `svc_listen` | 0 | 10; 2 khi chạy việc cửa sổ của câu còn mở | 8 KB | `q_clean`, `q_cmdset` | log-mel và front SwiftF0 mỗi bước, CNN cao độ một lượt mỗi 16 bước (~30 ms, `q_clean` đỡ), ba chiều cao độ trễ 35–50 bước (§3.11) → `wake` mỗi khung ở mọi trạng thái; với `afe/vad_engine` 1 và mạng trong bản dựng, front Silero và mạng `vad` một lượt mỗi hai bước (~4,1 ms), cờ của nó thay cờ GMM trong việc cắt câu (§3.10); trong `LENH` chạy thêm cửa sổ `command` theo luồng; câu chốt → chấm ở ưu tiên 10 tới quyết định (§5.4) → `q_dialog`; ảnh không có `wake` thì mở cửa sổ cho mọi câu `vad` tìm ra, cắt như Cửa 3 (§5.4), sự kiện → `q_event_up`; khi khối nhận diện người nói bật, lệnh nhận được đi sang `q_verify` thay vì lên thẳng (§3.17); giữa hai câu, `app_sets` đổi từ điển khi một lượt nhật ký xin, nhận bộ lệnh mới từ `q_cmdset` và bộ việc mới từ `q_activities`, đưa cho `ai_engine_command_prepare`, ghi `set.json`, `act.json` (§3.22, §5.3, §6.4); lúc `APP_BIT_NOTE_ON` bật thì chép mỗi hop vào `sb_note` và không đưa nó vào `svc_listen`, trừ lúc đăng ký giọng thì đưa cả hai (§3.19, §10.18), cờ lời của hop do mạng `vad` của `svc_listen` tính khi nó cắt câu bằng mạng (§3.10); lúc camera hay lời ghi chú của một lượt nhật ký đang làm việc thì bỏ cửa sổ dở và cũng không đưa hop vào `svc_listen` (§3.22) |
| `xac_task` | `svc_listen` | 0 | 3 | 8 KB | `q_verify`, `q_spk`, `q_spkset` | xác minh người nói của đường chip (§3.17): đặc trưng b0, mạng, điểm với mọi mẫu giọng → `COMMAND` hay `REJECT` vào `q_event_up`, trả ô qua `q_verify_free`; đổi danh sách người nói và đăng ký theo `q_spkset`, `q_spk`, huỷ lần đăng ký quá hạn mỗi vòng chờ 100 ms, ghi NVS qua `sys_storage`, ghi bản trạng thái vào `q_roster`. Ngăn xếp ở RAM nội vì nó ghi flash |
| `dieu_task` | `svc_journal` (§3.22), `svc_dialog` từ E14-T4 | 0 | 8 | 4 KB, ở PSRAM trên board C: nó không chạm flash | `q_dialog`, `q_cmd` | đổi lệnh của `q_cmd`: `SPEAKER_ENROL`, `SPEAKER_ENROL_CANCEL` thành yêu cầu `ENROL`, `ENROL_CANCEL` vào `q_spk`; `CAPTURE` và lệnh nói về ảnh vào `q_vision`; `SET_CONFIG` kiểm khoá, báo `svc_front` đổi bản hay `svc_web` đổi mã PIN, giá trị cần giữ qua `q_config` cho `net_task` ghi; `SET_TIME` cho `sys_time`. `NGHE` ↔ `LENH` do `svc_listen` quyết trong `nhan_task` (§5.4); `svc_journal` dẫn lượt nhật ký: câu nói ra `q_speak`, yêu cầu chụp và ghi chú ra `q_vision`, kết quả từ `q_journal`; nút của board (§3.22); trạng thái `DAP` có từ E14-T4 |
| `noi_task` | `svc_speak` | 0 | 10, ngang `nhan_task` | 8 KB, ở PSRAM trên board C | `q_speak` | dựng trọn câu vào PSRAM rồi đẩy xuống TX; giương `SPEAKING` suốt lúc phát. Ngang `nhan_task` vì sau một lượt `detect`, `nhan_task` đuổi theo các hop nó giữ, và tiếng báo của ảnh không được chờ phần ấy (`measurements/board_c.md` §10.2); nó chỉ chạy vài chục µs mỗi khối rồi lại chờ `q_speak` hay chỗ trong vòng TX |
| `gui_task` | `svc_report` | 0 | 4 | 4 KB, ở PSRAM trên board C | nhịp 100 ms | lấy mẫu `s_afe_stats`, gộp 10 mẫu thành một `telemetry` mỗi giây; phát `q_event_up`; `heartbeat` mỗi 30 s; đăng `up/speakers` khi `q_roster` có bản mới hay khi MQTT nối lại |
| `luong_task` | `svc_report` | 0 | 3 | 4 KB, ở PSRAM trên board C | `sb_stream` | đẩy khung qua `net_stream`; TCP nghẽn thì bỏ khung, đếm; không bao giờ chặn người ghi |
| `net_task` | `net_wifi`, `app_ota` | 0 | 3 | 4 KB, RAM nội cả trên board C: nó ghi flash | lúc boot; rồi `q_config` chờ tới 200 ms mỗi vòng, `q_wifi`, `q_ota`, `q_ticket` (ghi vé broker vào `device/mqtt_pass` rồi gọi `net_mqtt_use_password`, §10.6) | khởi Wi-Fi, rồi trang của board khi có (`APP_WEB_ENABLE`), trước khi có mạng vì Wi-Fi riêng cần trang, rồi nạp mạng đã lưu. Mỗi vòng: `net_wifi_tend` lái Wi-Fi riêng và lần thử mạng (§7.2); mạng trang gửi qua `q_wifi` nối được thì ghi `wifi/ssid`, `wifi/pass`; bắt đầu lần quét trang xin; chưa có mạng nào thì đọc lại NVS mỗi 2 s cho `wifi set` của console; nối MQTT một lần khi có địa chỉ đầu tiên. Ở lại làm mọi lần ghi flash mà máy chủ hay trang gây ra, vì ghi flash tắt cache và task có ngăn xếp ở PSRAM thì IDF assert: ghi giá trị `SET_CONFIG` từ `q_config`; nhận yêu cầu OTA từ `q_ota`, ghi vào NVS rồi khởi động vào app cứu hộ (§7.6); xác nhận firmware mới khi `WIFI_OK`, `MQTT_OK`, `MODELS_OK` cùng bật. Ngăn xếp ấy cấp sẵn từ trước, nên giữ task lại không tốn thêm RAM nội; đưa việc ghi về `dieu_task` thì RAM nội lúc nối mạng mất 8–9 KB và vùng mượn của `detect` tụt (`measurements/board_c.md` §4.17) |
| `nhin_task` | `svc_vision`, `svc_capture`, `svc_note`, `svc_outbox`, `svc_voice` | 0 | 1; 11 trong lượt `detect` | 16 KB **ở PSRAM** | `q_vision` | chụp, lưu thẻ, đẩy ảnh, `detect` (`svc_vision`); nối một lần chụp hay một mẫu trang board yêu cầu (`svc_capture`), gửi lời ghi chú hay mẫu đã ghi (`svc_note_send`), báo kết quả mẫu cho `svc_web` qua `q_web`, giữ mục trên thẻ và gửi bù lúc rảnh (`svc_outbox`) (§3.19); tải câu giọng còn thiếu về thẻ (`svc_voice`, §3.22); không ghi flash nên ngăn xếp ở PSRAM được; chỉ có ở board C |
| `trang_task` | `svc_web` | 0 | 2 | 4 KB **ở PSRAM** | `q_plan`, `q_result`, `q_web`, `q_claim`, `q_signup`, `eg_system`, chờ tới 200 ms, 20 ms khi Wi-Fi riêng bật | đẩy `web_state` qua WebSocket tới trang của board khi việc thu, lần đang thu, kết quả, mạng, lần liên kết, việc người dùng (thêm, sửa, xoá) hay giá trị cài đặt đổi, và mỗi 5 s cho tình trạng (§10.7), in bằng `web_state_write` thành khung phân mảnh từ đệm 2 KB; mọi lần gửi trên WebSocket đi từ task này, cả lỗi `httpd` xếp lại, vì hai task cùng gửi một socket xen header và thân khung; khi Wi-Fi riêng bật thì trả lời DNS (UDP 53) mọi tên về `192.168.4.1`; không ghi flash, mật khẩu cài đặt và giá trị cài đặt đi qua `q_config`; chỉ có khi `APP_WEB_ENABLE` |
| `mdns` | `espressif/mdns` | 0 | 1 | 4 KB **ở PSRAM** (`MDNS_TASK_CREATE_FROM_SPIRAM`) | thư viện tự tạo, chỉ ở board có trang | trả lời truy vấn mDNS cho tên board (§7.2); bộ nhớ của nó ở PSRAM (`MDNS_MEMORY_ALLOC_SPIRAM`); không chạm flash |
| `httpd` | `esp_http_server` | 0 | 5 | 6 KB **ở PSRAM** (`task_caps`) | thư viện tự tạo | phục vụ trang nén, `POST /api/login`, WebSocket `GET /api/ws`; khi Wi-Fi riêng bật, đường lạ trả 302 về `http://192.168.4.1/`; đẩy yêu cầu `SAMPLE` vào `q_vision`, `SCAN` và `JOIN` vào `q_wifi`, `SET_CONFIG` của trang vào `q_cmd` (cả ba timeout 0), bật `NOTE_STOP`, gửi `up/claim` vào hộp thư esp-mqtt không chờ; đọc `web_login`, `web_action`, in `web_session` và lời xin `up/claim` bằng cJSON trong vùng 4 KB `svc_web` cho mượn, không chiếm vùng JSON của `net_mqtt`; không tự gửi gì trên WebSocket: lỗi của nó xếp cho `trang_task`; một trang mỗi lúc (trang mới chiếm WebSocket, `trang_task` báo `PAGE_TAKEN` cho trang cũ rồi đóng socket của nó), tối đa 4 socket; không chạm flash; được tạo trong `net_task` ngay sau `net_wifi_init`, trước khi có mạng |
| `ghi_task` | `svc_note` | 0 | 2 | 4 KB **ở PSRAM** | `q_note`, `sb_note` | ghi lời ghi chú của mục nhật ký ra thẻ trong lúc `nhin_task` chụp, hay mẫu thu qua board, kết quả vào `q_note_done` (§3.19); như `nhin_task`, không đăng ký watchdog: một lời ghi chú giữ task tới `note.max_s`; không ghi flash nên ngăn xếp ở PSRAM được; điểm đầy cao nhất của `sb_note` in ở log mỗi lời ghi chú, hop bỏ ở `noteDropped` của `up/journal`; chỉ có ở board C |
| `dong_task` | `svc_sensors` | 0 | 12 | 3 KB **ở PSRAM** | nhịp `nav.imu.drain_ms` | rút FIFO của MPU-6500 và UART của GPS, gắn giờ, đẩy lô IMU và câu NMEA vào `sb_imu`; mỗi giây đọc nhiệt độ IMU và một bước ADS1x15; task duy nhất chạm bus I2C và UART của GPS (§3.20). Ưu tiên trên lượt `detect` (11) vì FIFO của chip chỉ đỡ ~0,4 s và đệm UART ~1 s; mỗi vòng chỉ vài ms; chỉ có ở board C |
| `do_task` | `svc_sensors` | 0 | 2 | 6 KB **ở PSRAM**: chuỗi sâu nhất qua `dsp_nav` 2 768 B (`-fstack-usage`) | nhịp `nav.tick_ms` | rút `sb_imu`, phân tích câu NMEA, đọc hồng ngoại; chạy `dsp_nav` và `drv_gps/place`; đưa giờ của câu `RMC` mới cho `sys_time` (§3.19); đăng `up/sensors`; đẩy điểm vết và nhật ký thô vào `sb_trk`; không chạm thẻ, I2C hay UART; chỉ có ở board C |
| `vet_task` | `svc_sensors` | 0 | 1 | 3 KB **ở PSRAM** | `sb_trk`, chờ tới 1 s | ghi vết đi `TRK/` và nhật ký thô `NAV/` ra thẻ qua `drv_sd`, đóng file rồi đặt dấu chờ cho `svc_outbox` gửi (§3.20); chỉ có ở board C |
| `mqtt_task` | esp-mqtt | 0 | 5 | 6 KB **ở PSRAM** | esp-mqtt tự tạo | gửi nhận, TLS ở `prod` |
| `console` | `esp_console` (REPL) | 0 | 2 | 4 KB | `esp_console` tự tạo, **chỉ khi** `APP_CONSOLE` — không có ở `prod` | đọc dòng lệnh trên UART0, ghi NVS qua `sys_storage`; lệnh `spk` đọc `q_roster`, gửi `q_spk`; không lưu lịch sử xuống flash |
| `wifi`, `tcpip`, `esp_timer`, `sys_evt` | IDF | 0 | 18–23 | — | — | IDF quản lý; ghim nhân 0 bằng Kconfig, `sys_evt` tự ghim nhân 0; `net_wifi` nối lại trong callback của `sys_evt` và `esp_timer`, không có task riêng |
| `ipc0`, `ipc1` | IDF | mỗi nhân một | 24 | — | — | IDF quản lý |

**Vì sao `thu` và `sach` là hai task.** `thu_task` chỉ việc rút DMA và gắn số thứ tự, nên nó luôn rút
kịp kể cả khi `sach_task` có một khung đỉnh vượt 16 ms; pool 8 ô giữa hai task là 128 ms biên đo được.
Gộp làm một thì một khung đỉnh của AEC là một lần tràn DMA, và không còn chỗ nào để biết khung mất vì
đâu.

**Luật ưu tiên:** mọi task ứng dụng dưới 18 để không chèn Wi-Fi. Xếp theo **độ gấp của hạn chót**,
không theo độ quan trọng: `thu` > `sach` > `phu` (nhân 1); `nhan` > `dieu` > `mqtt` = `noi` > `gui` > `luong`
= `net` = `xac` > việc cửa sổ của `nhan` (nhân 0). `nhan_task` có hai phần với hai hạn chót: nạp khung từ `q_clean`
(log-mel, cao độ, mở và cắt câu) phải theo kịp nhịp khung nên chạy ở 10; việc cửa sổ (mạng và phép chấm) đuổi kịp
liền cả giây mỗi khi câu mở, nên chạy ở 2, ngang console và dưới mọi task ứng dụng khác của nhân 0. Các task ấy chỉ dùng vài phần trăm
CPU, còn nhịp 100 ms của `gui_task`, keepalive và sự kiện của esp-mqtt không chờ được tới hết một đợt đuổi.
`xac_task` cũng chạy liền mỗi lệnh, 504 ms trung vị với b0 (`latency.md` §32) và ~1,4 s với b3 🔬, nên đứng dưới mọi task theo nhịp khung hay theo mạng; nó đứng trên việc
cửa sổ vì lệnh nó xác minh đã được nhận và người dùng đang chờ lệnh ấy, còn câu sau chưa xong. `luong_task` và
`net_task` cùng mức 3 hầu như luôn chặn, nên không tranh lát thời gian với nó. Một lần chạy b3 giữ IDLE0 ~1,5 s, dưới
5 s của task watchdog. Nó cũng giữ chính `nhan_task`: lệnh tới `xac_task` từ giữa một đợt việc cửa sổ, lúc `nhan_task`
còn ở ưu tiên 2, nên `nhan_task` chỉ nạp khung lại khi lần chạy ấy xong. Vì thế `q_clean` sâu 2 s, chứa trọn một lần
chạy b3 cùng phần khung đang chờ (§5.3); `clean_dropped` qua một lệnh được xác minh là phép đo của nó.

### 5.3 Hàng đợi, đệm, khoá, cờ

Handle nằm ở `main/app_wiring.c` (§4.5.3 luật 12). Mỗi dòng ghi rõ **đầy thì làm gì**; không hàng
đợi nào được đầy trong im lặng.

| Đối tượng | Kiểu | Cỡ | Gửi | Nhận | Đầy thì | Vì sao đặt thế |
|---|---|---|---|---|---|---|
| `q_frame` | Queue depth 8, chỉ số ô `uint8_t` + pool 8 khung `int16` ở **RAM nội** | 8 × 0,5 KB mỗi kênh; kênh tham chiếu loa chỉ khi có loa | `thu_task` | `sach_task` | không bao giờ đầy: chỉ ô lấy được từ `q_free` mới được gửi | không chép dữ liệu hai lần; pool cấp lúc boot |
| `q_free` | Queue depth 8, chỉ số ô `uint8_t`, nạp sẵn cả 8 ô lúc boot | 8 B | `sach_task` trả ô đã xử lý xong | `thu_task` lấy ô trước khi đọc DMA | `thu_task` **không chờ**: hết ô thì bỏ khung, tăng `frames_dropped` — con số của Cửa 5 | một ô chỉ có một chủ tại một lúc; thiếu hàng này thì `thu_task` ghi đè ô `sach_task` đang đọc ngay khi `q_frame` vừa có chỗ |
| `q_clean` | Queue depth **128** (~2 s), board C **192** (~3 s, chứa một lượt `detect` ở trên `nhan_task`), `dsp_afe_frame_t` ~530 B, bộ nhớ ở **PSRAM** | ~68 KB, ~102 KB | `sach_task` | `nhan_task` | `sach_task` không chờ: bỏ khung, tăng `clean_dropped`; `nhan_task` thấy hở `seq` thì đặt lại STFT và bộ dò cao độ của `svc_listen` (cả trạng thái `wake` khi có), câu đang mở thành `REJECT FRAME_GAP` (§5.4) | đây là chỗ "nạp và lấy không cùng nhịp" của TỔNG QUAN §4.3; điểm cao nhất xuất ra `heartbeat` |
| `s_afe_stats` | `portMUX_TYPE` + một struct (mức, hướng, cờ, gain, bộ đếm) | ~64 B | `sach_task` | `gui_task` | — ghi đè | số liệu là **mức**, không phải chuỗi sự kiện: `gui_task` chỉ cần giá trị mới nhất mỗi 100 ms. Chép dưới spinlock, vài chục byte, không gọi gì bên trong |
| `sb_stream` | StreamBuffer ở PSRAM, **chỉ tồn tại khi** `NET_STREAM_ENABLE`; cỡ `SVC_REPORT_STREAM_BUFFER_KB` | ~5 s ở `mode` rộng nhất của board: 512 KB trên board B (`mode` 5, ba kênh), 320 KB trên board C (`mode` 10 và 11, hai kênh, `sdkconfig.board_c`) | `sach_task` | `luong_task` | ghi với timeout 0; không đủ chỗ cho **cả khung** thì bỏ cả khung, đếm; không bao giờ ghi nửa khung | một người ghi, một người đọc — đúng hợp đồng của stream buffer. Đường tới máy nhận khựng 0,4–0,8 s vài lần mỗi 10 phút trên board B (`latency.md` §4), quá 64 KB |
| `q_dialog` | Queue depth 8, `app_event_t`, bộ nhớ ở PSRAM | 8 × 108 B | nơi chốt `COMMAND` (`nhan_task`, `xac_task`), timeout 0 | `dieu_task` | không chờ: bỏ, tăng `events_dropped` | `nhan_task` không được đứng chờ: sau lưng nó là đệm `q_clean` đang đầy dần |
| `q_cmd` | Queue depth 4, `device_cmd_t` (sinh từ `contracts/`, chở cả chữ 512 B của `SPEAK`), bộ nhớ ở PSRAM | 4 × ~600 B | task của esp-mqtt; `httpd` (`svc_web`) với `SET_CONFIG` của trang, timeout 0 | `dieu_task` | không chờ: bỏ, tăng `cmd_dropped` của `net_mqtt`, log; bản ngoài `device_cmd.schema.json` cũng vậy | callback esp-mqtt chỉ **phân tích** rồi bỏ vào đây; chờ ở callback là chặn cả đường MQTT |
| `q_cmdset` | Queue depth 1, con trỏ tới một trong hai ô bộ lệnh của `net_mqtt` ở PSRAM, cấp lúc boot: bộ đã phân tích, kết quả phân tích, payload nguyên văn | 4 B + 2 × ~43 KB | task của esp-mqtt | `nhan_task` (`app_sets`) | bản mới thay bản chờ: task esp-mqtt rút bản chờ về rồi gửi bản mới; ô `nhan_task` đã nhận giữ nguyên tới lần nhận sau (`FREERTOS.md` 8.10); payload rỗng, tức bản retained bị xoá, không vào hàng | `nhan_task` tự chạy `lang_vi`, đổi bảng lệnh và gọi `ai_engine_command_prepare` **giữa hai câu**: khi không có cửa sổ nào mở hay chờ chấm và không câu nào đang chạy, ở mọi trạng thái; bộ trùng `version` với bộ đang dùng bị bỏ qua |
| `q_vision` | Queue depth 1, `app_vision_req_t` {`mode`, `seconds`, `sampleId`}, bộ nhớ ở PSRAM | 1 × 44 B | `dieu_task`, `httpd` (`svc_web`) | `nhin_task`, xem bằng `xQueuePeek`, chỉ xoá khi xong ảnh | không chờ: `dieu_task` ra `ERROR VISION_BUSY`, như `q_spk`; trang board nhận `VISION_BUSY` | lệnh ảnh người dùng vừa nói, hay lần Thu của trang board; xếp hàng thì ảnh chụp trễ, sai cảnh, nên yêu cầu nằm trong hàng suốt lần chụp và hàng đầy chính là "đang bận". `WARM`, `COOL` của một lượt nhật ký (§3.22) cũng đi hàng này, nằm trong hàng suốt lúc cảm biến chờ sáng |
| `sb_note` | StreamBuffer ở PSRAM, bản ghi `app_note_hop_t`: `seq`, cờ `vad`, cờ điếc, một hop PCM; cỡ `note.buffer_s` của `vision.yaml`, chỉ có ở board C | 3 s, ~97 KB | `nhan_task`, chỉ khi `APP_BIT_NOTE_ON`, timeout 0 | `ghi_task` | không đủ chỗ cho cả bản ghi thì bỏ hop, tăng `note_dropped`; không bao giờ ghi nửa bản ghi | `nhan_task` không bao giờ chờ thẻ; một lượt ghi thẻ thường dưới 1 s, đệm 3 s đỡ được, lượt hiếm 5 s (`measurements/board_c.md` §4.8) làm lời ghi chú hở vài hop |
| `sb_feed` | StreamBuffer 8 KB ở RAM nội, chỉ có lúc lệnh console `feed` chạy: console tạo, trao cho `thu_task`, xoá sau (§5.6) | 8 KB, ~256 ms tiếng | console ở ưu tiên 11 trong lúc `feed`, chờ có hạn 1 s | `thu_task`, timeout 0, một hop mỗi khung | đầy thì console chờ; thiếu thì `thu_task` điền 0 và tăng bộ đếm thiếu của lệnh | console thôi trao rồi chờ ba khung mới xoá, nên `thu_task` không bao giờ nhận từ bộ đệm đã xoá |
| `q_note` | Queue depth 1, `app_note_req_t` {`seq` của mục, trần bằng hop, có phải mẫu}, bộ nhớ ở PSRAM | 8 B | `nhin_task` (`svc_note_start`), timeout 0 | `ghi_task` | không bao giờ đầy: `q_vision` cho một mục mỗi lúc, và `nhin_task` chờ kết quả trước mục sau; đầy thì mục ấy không có lời ghi chú, log | lời ghi chú bắt đầu cùng lúc với lần chụp đầu |
| `q_note_done` | Queue depth 1, `svc_note_t`, bộ nhớ ở PSRAM | 16 B | `ghi_task`, timeout 0 | `nhin_task` (`svc_note_wait`), chờ tới `note.max_s` cộng 10 s | không bao giờ đầy: một kết quả cho một yêu cầu; quá hạn chờ thì mục đi tiếp với lời ghi chú `saved: false` | kết quả đi theo giá trị; tên file và cỡ `ghi_task` để lại cho `svc_note_send` có thứ tự nhờ hàng này |
| `q_ack` | Queue depth 8, `ack_t` {`boot`, `captureSeq`} từ `down/ack`, bộ nhớ ở PSRAM | 8 × 8 B | task của esp-mqtt, timeout 0 | `nhin_task` (`svc_outbox`) | bỏ, tăng `ack_dropped` của `net_mqtt`: `PND` còn và mục được gửi lại sau `outbox.retry_s`, tốn băng thông chứ không mất | callback esp-mqtt không chạm thẻ; chỉ `nhin_task` tạo và xoá `PND` |
| `q_plan` | Queue depth 1, `sample_plan_t` từ `down/sample_plan`, ghi đè, bộ nhớ ở PSRAM | ~10 KB | task của esp-mqtt, `xQueueOverwrite` | `trang_task`, `xQueueReceive` thẳng vào việc thu trong `web_state_t` của `svc_web` | không bao giờ đầy: bản mới đè bản cũ, chỉ bản mới nhất có nghĩa | việc thu retained; trang luôn thấy bản cuối |
| `q_result` | Queue depth 8, `sample_result_t` từ `down/sample_result`, bộ nhớ ở PSRAM | 8 × ~300 B | task của esp-mqtt, timeout 0 | `trang_task` | bỏ, tăng `result_dropped` của `net_mqtt`: trang thiếu một kết quả, việc thu gửi lại vẫn đúng | kết quả kiểm từng mẫu cho trang |
| `q_web` | Queue depth 4, `app_sample_done_t` {`takeId`, giữ trên thẻ, đã gửi}, bộ nhớ ở PSRAM | 4 × 40 B | `nhin_task` (`svc_capture`), timeout 0 | `trang_task` | bỏ, log: trang vẫn thấy kết quả khi `sample_result` về | mẫu vừa thu đã giữ hay đã gửi chưa |
| `q_wifi` | Queue depth 1, `app_wifi_req_t` {`SCAN`, `JOIN` hay `FORGET`, `ssid`, `pass`}, bộ nhớ ở PSRAM | ~100 B | `httpd` (`svc_web`), timeout 0 | `net_task`, timeout 0 mỗi vòng | trang nhận `BOARD_BUSY`; `net_wifi` cũng từ chối quét hay thử mới khi một lần thử đang chạy | chỉ `net_task` lái lần thử mạng và ghi `wifi/*` (ngăn xếp RAM nội); một lần thử chiếm station tới 20 s, nên một yêu cầu mỗi lúc; `net_task` xoá mật khẩu khỏi ô ngay sau khi dùng |
| `q_claim` | Queue depth 1, `claim_offer_t` từ `down/claim`, ghi đè, bộ nhớ ở PSRAM | ~270 B | task của esp-mqtt, `xQueueOverwrite` | `trang_task`, timeout 0 | không bao giờ đầy: bản mới đè bản cũ | mỗi lần xin làm link cũ hết hiệu lực (§10.6), nên chỉ lời trả lời mới nhất có nghĩa |
| `q_ticket` | Queue depth 1, `board_ticket_t` từ `down/ticket`, ghi đè, bộ nhớ ở PSRAM | ~520 B | task của esp-mqtt, `xQueueOverwrite` | `net_task`, timeout 0 mỗi vòng | không bao giờ đầy: bản mới đè bản cũ | chỉ vé mới nhất có nghĩa; chỉ `net_task` ghi NVS (§10.6, Tài khoản board) |
| `q_activities` | Queue depth 1, con trỏ tới `net_mqtt_activities_t` (bộ việc đã đọc và chữ của nó, một khối PSRAM xin lúc tin tới) | 4 B | task của esp-mqtt; rút khối đang chờ ra trả lại bộ nhớ rồi mới gửi (`FREERTOS.md` 8.45) | `nhan_task` (`app_sets`), khi không câu nào dở và không lượt nào chạy; giữ lại chữ của bộ và mã các câu của nó tới khi đủ giọng (§3.22), phần còn lại trả ngay | không bao giờ đầy: bản mới thay bản chờ | chỉ `nhan_task` đổi từ điển và ghi `act.json` (§3.22) |
| `q_wants` | Queue depth 1, con trỏ tới `app_clips_t` (số hiệu của danh sách và mã các đoạn giọng mà bộ đang dùng và bộ đang chờ gọi tên, một khối PSRAM) | 4 B | `nhan_task` (`app_sets`) khi có bộ tới và khi nó thay bộ cũ, `app_boot` một lần; như `q_activities` | `nhin_task` (`svc_voice`), giữ khối làm danh sách của mình tới khối sau | không bao giờ đầy | danh sách đi cả khối, nên không cần khoá giữa hai task; số hiệu của danh sách đã đủ trên thẻ trả về bằng một biến nguyên tử (`FREERTOS.md` 8.49) |
| `q_journal` | Queue depth 4, `app_journal_evt_t` (ảnh đạt hay lý do, ghi chú xong, camera hỏng), bộ nhớ ở PSRAM | 4 × 8 B | `nhin_task`, timeout 0 | `dieu_task` mỗi vòng | bỏ, log; lượt ấy đóng theo `waits.close_s` | `nhin_task` không chờ lượt (§3.22) |
| `q_clip` | Queue depth 1, con trỏ tới một khúc giọng đã kiểm crc32 (PSRAM, xin lúc tin tới) | 4 B | task của esp-mqtt, như `q_activities` | `nhin_task` (`svc_voice`), lúc rảnh | không bao giờ đầy | board xin từng khúc một (§3.22) |
| `q_enrol` | Queue depth 1, con trỏ tới `net_mqtt_enrol_t` (đoạn văn đăng ký giọng đã kiểm schema và nguyên văn của tin, một khối PSRAM xin lúc tin tới) | 4 B | task của esp-mqtt, như `q_activities` | `nhin_task` (`svc_voice`), lúc rảnh | không bao giờ đầy: khối mới thay khối đang chờ | ghi thẻ không nằm ở task của esp-mqtt; tin hiếm, chừng 1,5 KB (§10.18) |
| `q_signup` | Queue depth 1, `recorder_answer_t` từ `down/recorder`, ghi đè, bộ nhớ ở PSRAM | ~16 B | task của esp-mqtt, `xQueueOverwrite` | `trang_task`, timeout 0 | không bao giờ đầy: bản mới đè bản cũ | trang gửi một việc người dùng (thêm, sửa, xoá) mỗi lúc (§10.7), nên chỉ lời trả lời mới nhất có nghĩa |
| `q_bt` | Queue depth 2, `app_bt_req_t` {`SEARCH`, `PAIR`, `UNLINK` hay `FORGET`, địa chỉ 6 B}, bộ nhớ ở PSRAM; chỉ có ở S31 (repo `esp-sr-s31`) | 2 × 8 B | `httpd` (`svc_web`), timeout 0 | phần tai nghe của `main` S31 | trang nhận `BOARD_BUSY` | `svc_web` không biết driver Bluetooth; board S3 không tạo hàng này nên các việc Bluetooth trả `NO_BLUETOOTH` |
| `q_speak` | Queue depth 4, `app_speak_req_t` (tiếng, câu, hoặc đường dẫn một `play`), bộ nhớ ở PSRAM | 4 × ~580 B | `dieu_task`, `nhin_task`, `ghi_task`, console | `noi_task` | bỏ, log | |
| `q_event_up` | Queue depth 16, `app_event_t`, bộ nhớ ở PSRAM | 16 × 108 B | `nhan_task`, `xac_task`, `dieu_task`, `nhin_task` | `gui_task` | bỏ, tăng `events_dropped` | **người phát sự kiện không bao giờ publish**: publish QoS 1 chờ PUBACK, và `nhan_task` đứng chờ mạng là đệm 1 s đầy dần |
| `q_verify` | Queue depth 2, chỉ số ô `uint8_t`; hai ô của `svc_listen` ở PSRAM, mỗi ô 24 000 mẫu `int16` cùng quyết định `COMMAND`, cấp lúc boot khi ảnh có `speaker` | 2 × ~47 KB | `nhan_task` | `xac_task` | không bao giờ đầy: chỉ ô lấy được từ `q_verify_free` mới được gửi | không chép tiếng hai lần; một ô chỉ có một chủ tại một lúc, như `q_frame` |
| `q_verify_free` | Queue depth 2, chỉ số ô, nạp sẵn cả hai lúc boot | 2 B | `xac_task` trả ô đã xác minh xong | `nhan_task` lấy ô trước khi chép, timeout 0 | hết ô thì lệnh thành `REJECT SPEAKER_BUSY` ngay, không chờ | `nhan_task` không bao giờ đứng chờ một lần chạy của `speaker` |
| `q_spk` | Queue depth 2, `app_speaker_request_t`: `SET` cả danh sách, `ENROL` một `id` hay `ENROL_CANCEL` (§3.17), ở PSRAM | 2 × 1 104 B | console, `dieu_task`, `httpd` (`svc_web`: `ENROL_START`, `ENROL_CANCEL` của trang board, §10.18) | `xac_task` | không chờ: console báo bận, `dieu_task` ra `ERROR SPEAKERS_REFUSED`, trang board nhận `BOARD_BUSY` | trạng thái của khối (danh sách, mẫu giọng, cờ, tổng đang đăng ký) chỉ một task chạm, nên không cần khoá |
| `q_spkset` | Queue depth 1, `net_mqtt_speakers_t` từ `down/speakers`: kết quả phân tích và `app_speaker_set_t`, ở PSRAM | 1 076 B | task esp-mqtt | `xac_task` | ghi đè: bản mới thay bản chờ; payload rỗng, tức bản retained bị xoá, không vào hàng | như `q_cmdset`: danh sách retained tới lúc nối lại không chen hàng với yêu cầu của console; bản sai khuôn vẫn vào hàng để `xac_task` ra `ERROR SPEAKERS_INVALID` |
| `q_roster` | Queue depth 1, `app_speaker_state_t`, ở PSRAM | 1 120 B | `xac_task`, ghi đè | `gui_task`, console, `trang_task` (`svc_web`: tiến độ đăng ký giọng của trang, §10.18), `xQueuePeek` | ghi đè | bản trạng thái mới nhất của danh sách người nói; người đọc chỉ nhìn, không lấy đi, không ai chờ trên nó |
| `q_ota` | Queue depth 1, `sys_storage_ota_request_t` đổi từ `ota_manifest_t` của `down/ota`; chỉ bản dựng có `APP_OTA_ENABLE` và app cứu hộ (§7.6) | ~330 B | task esp-mqtt, ghi đè | `net_task`; ở app cứu hộ, task của `app_main` | ghi đè: yêu cầu mới thay yêu cầu chờ; bản sai khuôn không vào hàng, tăng `ota_dropped` của `net_mqtt` | callback chỉ phân tích; người đọc ghi yêu cầu vào NVS qua `sys_storage`, rồi `net_task` khởi động vào app cứu hộ, còn app cứu hộ tải luôn |
| `q_config` | Queue depth 2, `app_config_save_t` {namespace, khoá, giá trị `uint32_t`, cỡ 1, 2 hay 4 B} của `SET_CONFIG`, bộ nhớ ở PSRAM | 2 × 16 B | `dieu_task`, timeout 0 | `net_task` | không chờ: `dieu_task` ra `ERROR CONFIG_NOT_SAVED`; bản mới vẫn chạy tới lần khởi động sau, như khi NVS ghi hỏng | ghi flash cần ngăn xếp ở RAM nội, mà `dieu_task` ở PSRAM trên board C; hai lần `SET_CONFIG` liền nhau vẫn vào hàng trong lúc `net_task` đang ghi |
| `s_focus_asked` | `atomic_int` trong `app_sets` của `main` | 4 B | `dieu_task` (`svc_journal`) mỗi khi lượt cần từ điển khác | `nhan_task`, đầu mỗi vòng khi không câu nào dở | — ghi đè; chỉ lần xin mới nhất có nghĩa | chỉ `nhan_task` đổi được bảng của `svc_listen`; quyết định chốt sau khi lượt đã xin thôi nghe thì bỏ (`FREERTOS.md` 8.46) |
| `s_diverting` | `atomic_bool` trong `svc_listen` | 1 B | `xac_task` | `nhan_task` | — ghi đè | kiểm người nói bật hay đang đăng ký: không thì `nhan_task` không chép, không gửi; một người ghi, một người đọc, một byte |
| `s_enrolling` | `atomic_bool` trong `svc_listen` | 1 B | `xac_task` | `nhan_task`, `dieu_task` | — ghi đè | đang đăng ký giọng: hop của bản thu cũng vào `svc_listen` (§10.18), và board không bíp sau từ đánh thức (§3.17); một người ghi, hai người đọc, một byte |
| `s_rearm_gen` | `_Atomic uint32_t` trong `svc_listen` | 4 B | `xac_task` khi lệnh thành `SPEAKER`, `SPEAKER_UNENROLLED`, `SPEAKER_BUSY`; `nhan_task` khi hết ô xác minh (`SPEAKER_BUSY`) | `nhan_task`, `atomic_exchange` trong `svc_listen_feed` | — ghi đè; hai lần ghi trước một lần đọc gộp làm một | thế hệ `LENH` của cửa sổ bị chặn vì người nói, 0 khi cửa sổ mở ở `NGHE`: chỉ cửa sổ của lần thức hiện tại mở lại `LENH`, một lần thử (ADR-0041) |
| `s_ns_engine` | `_Atomic uint8_t` trong `svc_front` | 1 B | `dieu_task` khi `SET_CONFIG afe/ns_engine` (§7.3) | `sach_task`, đọc mỗi khung trong `svc_front_step`, đổi bản bằng `dsp_afe_set_ns` khi khác bản đang cắm (§3.9) | — ghi đè; hai lần ghi trước một lần đọc gộp làm một | một người ghi, một người đọc, một byte; NVS ghi ở `net_task` qua `q_config` (nhân 0), `sach_task` không chạm flash |
| `s_vad_asked` | `_Atomic uint8_t` trong `svc_listen` | 1 B | `dieu_task` khi `SET_CONFIG afe/vad_engine` (§7.3) | `nhan_task`, lấy và xoá mỗi bước đầu `svc_listen_feed`, đổi bộ dò giữa hai bước, sang mạng thì xoá trạng thái mạng (§3.10) | — ghi đè; hai lần ghi trước một lần lấy gộp làm một | như `s_ns_engine`; giá trị 0 là "không hỏi", nên mang bộ dò cộng 1 |
| `s_wake_th` | `_Atomic uint16_t` trong `svc_listen` | 2 B | `dieu_task` khi `SET_CONFIG kws/wake_th` (`svc_listen_request_wake`) | `nhan_task`, đọc mỗi bước trong `svc_listen_feed`, dựng lại các ngưỡng của `wake` khi khác ngưỡng đang dùng | — ghi đè; hai lần ghi trước một lần đọc gộp làm một | như `s_ns_engine`: một người ghi, một người đọc; NVS ghi ở `net_task` qua `q_config` |
| `s_volume` | `_Atomic uint8_t` trong `svc_speak` | 1 B | `dieu_task` khi `SET_CONFIG speak/volume` (`svc_speak_set_volume`) | `noi_task`, đọc mỗi khối trước khi ghi TX | — ghi đè | một người ghi, một người đọc, một byte |
| `s_wifi` | `portMUX_TYPE` + trạng thái mạng và 16 mạng của lần quét cuối, trong `net_wifi`, ở PSRAM | ~900 B | `sys_evt` (sự kiện của driver), `net_task` (`net_wifi_tend`, lần thử, Wi-Fi riêng) | `trang_task` qua `net_wifi_state`, `net_wifi_networks`; `gui_task` qua `net_wifi_stats` | — ghi đè | trạng thái là **mức**: trang cần bản mới nhất. Chép dưới spinlock, không gọi gì bên trong; bản ghi quét của driver đọc ở `net_task`, ngoài khoá |
| `s_split` | một phần việc trong `ai_engine` (`espdl_split_two.cpp`), chỉ khi `AI_ENGINE_CORES_TWO`: con trỏ hàm, ngữ cảnh, trạng thái nguyên tử; thông báo task tới `phu_task` | ~16 B | task chạy mạng | `phu_task` | không bao giờ đầy, mỗi lần một phần việc. Task khác đang giữ nó thì op chạy cả hai phần ở chỗ. Task giao xong phần 0 mà `phu_task` chưa nhận phần 1 thì tự làm phần ấy | trạng thái nguyên tử thay khoá: task giao không chờ `phu_task` bắt đầu, chỉ chờ phần nó đã nhận, lâu nhất phần ấy cộng một khung của `sach` |
| `s_latest` | `portMUX_TYPE` + `sensors_t` trong `svc_sensors`, chỉ có khi `APP_SENSORS_ENABLE` | 200 B | `do_task`, mỗi lần đọc | `nhin_task` qua `svc_sensors_reading_at` | — ghi đè | số đo là **mức**: mục nhật ký cần lần đọc mới nhất, không cần chuỗi. Chép dưới spinlock, không gọi gì bên trong |
| `sb_imu` | Message buffer, PSRAM, `nav.imu.buffer_s` giây dữ liệu thô, mỗi tin một lô IMU (lúc rút, số mẫu, mẫu thô) hay một câu NMEA kèm lúc nghe | ~16 KB | `dong_task`, timeout 0 | `do_task` | bỏ cả lô mới, đếm `imu_dropped`; lô sau mang dấu khe. Message buffer ghi trọn tin hay không ghi, nên không có lô rách | `do_task` chờ `m_sd` không còn, nên chỉ `detect` hay mạng làm nó trễ; 8 s là biên |
| `sb_trk` | Message buffer, PSRAM, mỗi tin một khối có loại (điểm vết, nhật ký thô, đóng file) | 24 KB | `do_task`, timeout 0 | `vet_task` | bỏ khối nhật ký thô trước, rồi điểm vết; đếm `trk_dropped`, `navlog_dropped` | đủ ~14 s nhật ký thô, hay hàng giờ điểm vết, khi thẻ bị giữ |
| `s_nav` | `portMUX_TYPE` + vị trí bây giờ mới nhất của `dsp_nav` và vị trí lúc bấm gần nhất, trong `svc_sensors` | ~170 B | `do_task` mỗi nhịp (vị trí mới nhất; vị trí trễ khi lúc bấm qua trễ); `nhin_task` lúc bấm qua `svc_sensors_shutter` | `nhin_task` qua `svc_sensors_reading_at` khi dựng bản ghi | — ghi đè | mỗi phía chép một bản 72 B dưới spinlock, không gọi gì bên trong; `dsp_nav` chỉ `do_task` gọi |
| `s_password` | `portMUX_TYPE` + mật khẩu broker cho lần nối sau, trong `net_mqtt` | ~520 B | `net_task` qua `net_mqtt_use_password` | task của esp-mqtt ở `MQTT_EVENT_BEFORE_CONNECT` | — ghi đè | lần nối sau dùng vé mới; ba lần bị từ chối liền thì lần sau dùng mã lô một lần (§10.6). Chép dưới spinlock, không gọi gì bên trong |
| `s_report` | `portMUX_TYPE` + `status_t` board báo, trong `net_mqtt` | ~500 B | app cứu hộ qua `net_mqtt_report` (sau mỗi lần tải, mỗi `NET_OTA_PROGRESS_PCT`) | task của esp-mqtt khi nối (`MQTT_EVENT_CONNECTED`), người gọi `net_mqtt_report` | — ghi đè | báo mới nhất thắng; `up/status` retained nên máy chủ luôn đọc báo cuối (§7.6). Chép dưới spinlock, in JSON ngoài khoá |
| `s_hardware` | `hardware_t` và chữ in của nó trong `net_mqtt`, PSRAM | ~1,6 KB + 3,6 KB | `net_task` một lần ở `net_mqtt_start`, trước khi esp-mqtt chạy | task của esp-mqtt mỗi lần nối (`MQTT_EVENT_CONNECTED`) | — không đổi | chép một lần từ báo `main` dựng sau khi mọi driver đã mở (§10.6, Phần cứng của board); không khoá vì không ai ghi sau |
| `s_card` | `portMUX_TYPE` + `svc_outbox_card_t` trong `svc_outbox` (thẻ có gắn không, dung lượng, chỗ trống, số dấu chờ, số mục đã dọn), chỉ có ở board có camera | ~24 B | `nhin_task`, sau mỗi lần đo thẻ, giữ mục, ack hay dọn | `gui_task` qua `svc_outbox_card` cho `heartbeat` | — ghi đè | số liệu là **mức**: nhịp tim cần bản mới nhất; `gui_task` không chạm thẻ và không chờ `m_sd`. Chép dưới spinlock, ~24 byte, không gọi gì bên trong |
| `s_clock` | `portMUX_TYPE` + độ lệch giờ UTC − giờ máy, ứng viên lớn nhất và đầu khoảng của `clock.window_s`, trong `sys_time` | ~40 B | `do_task` qua `sys_time_offer` | `do_task`, `nhin_task` qua `sys_time_utc_ms` | — ghi đè | độ lệch là **mức**: giờ chụp cần độ lệch mới nhất. Vài phép gán dưới spinlock; `settimeofday` gọi sau khi nhả khoá |
| `eg_system` | EventGroup | 4 B | mọi task | mọi task | — | bit `WIFI_OK` `MQTT_OK` `TIME_OK` `MODELS_OK` `STREAM_ON` `SPEAKING` `CALIBRATING` `OTA_RUNNING` `NOTE_ON` `NOTE_STOP` |
| `m_storage` | Mutex, nội bộ `sys_storage` | — | mọi đường ghi NVS và LittleFS | — | chờ có hạn 200 ms | khoá lá, không lấy khoá nào khác bên trong |
| `m_rules` | Mutex, nội bộ `svc_journal` | — | `nhan_task` đổi con trỏ bộ việc; `dieu_task` chép luật của một việc lúc vào lượt | — | chờ tới 100 ms: `nhan_task` giữ bộ cũ, `dieu_task` coi như không có việc ấy | giữ vài chục µs; khoá lá, không gọi gì khác trong lúc giữ. Lượt chạy trên bản chép của nó, nên bộ mới tới giữa chừng không đổi luật của lượt |
| `m_sd` | Mutex, nội bộ `drv_sd` | — | mọi lời gọi file của `drv_sd` (`nhin_task`, `ghi_task`, `vet_task`; `noi_task` khi `play`, console khi `sd`) | — | chờ có hạn 10 s, quá thì lời gọi ra `ESP_ERR_TIMEOUT` | khoá lá, giữ trong một lần mở, ghi hay đọc, đóng; lần giữ lâu nhất là ghi ảnh đầy đủ, ~0,8 s, một lần 4,6 s (`measurements/board_c.md` §4.9); lượt dọn thẻ gần đầy giữ nó suốt một lần liệt kê thư mục lượt, ở `nhin_task` giữa hai lần chụp |
| `m_web` | Mutex, nội bộ `svc_web` | — | `httpd` (đăng nhập, Thu, Dừng, việc của Cài đặt và Liên kết tài khoản, mở và đóng WebSocket), `trang_task` (việc thu, kết quả, lời trả lời của `down/claim`, đẩy `web_state`), `dieu_task` (mật khẩu cài đặt mới, giá trị cài đặt mới) | — | chờ có hạn 100 ms; quá thì trang nhận `BOARD_BUSY`, lần đẩy bỏ qua tới bước sau | khoá lá: phiên, mật khẩu cài đặt và số lần sai, việc thu đang giữ, lần đang thu, 8 kết quả, lần liên kết, giá trị cài đặt, lỗi chờ gửi; gửi WebSocket và đọc `s_wifi` sau khi nhả khoá |

**Task ở nhân 1 không lấy mutex nào.** Thứ duy nhất `thu` và `sach` chạm chung với nhân 0 là `s_afe_stats` dưới
spinlock (vài chục byte) và hàng đợi với timeout 0. Một mutex dùng chung với nhân 0 là một lần đảo
ngược ưu tiên có thể xảy ra giữa hạn chót của khung. `phu_task` cũng không lấy khoá nào: nó nhận việc qua thông báo
task và trạng thái nguyên tử của `s_split`, và chỉ chạm spinlock của bộ preload, quanh vài lệnh ghi thanh ghi (§3.14).

**Thứ tự khoá:** chỉ có một khoá, `m_storage`, và nó là khoá lá. Thêm khoá thứ hai thì phải ghi thứ tự
vào đây trước khi viết code.

**ISR:** callback của driver I2S chạy trong ISR, nằm ở IRAM (`I2S_ISR_IRAM_SAFE`), chỉ tăng bộ đếm
nguyên tử và gọi hàm `*FromISR`. Không log, không `malloc`, không float.

### 5.4 Máy trạng thái hội thoại và lịch CPU theo trạng thái

```
        wake ≥ ngưỡng                  câu chốt: vad tắt quá utterance.gap_s
 NGHE ─────────────────► LENH ───────────────────────────────────► chấm
  ▲                        │ im 3 s                                  │
  │                        └──────────────► NGHE        lệnh ◄──────┤──── từ chối → LENH, tối đa 2 lần
  │                                                      │
  └────────────── phát xong ◄──── DAP ◄──────────────────┘
```

| Trạng thái | Nhân 1 | `nhan_task` | `noi_task` | Ghi chú |
|---|---|---|---|---|
| `NGHE` | `thu` + `sach` | `wake` nhận mỗi khung, mạng chạy mỗi 8 khung | nghỉ | tải thường trực |
| `LENH` | `thu` + `sach` | cửa sổ `command` theo luồng; `wake` vẫn nghe: câu mới vượt ngưỡng gọi lại thì thức lại | nghỉ | `ctc`, `rnnt`: mạng và phép chấm mỗi khối 16 bước trên log-mel và cao độ đã có, tối đa `window_s`; `kws`: chép khung, một lần chạy mạng lúc câu chốt (§3.12) |
| `DAP` | `thu` + `sach`; `aec` tiếp tục học | nghỉ | dựng rồi phát | nói chen khi máy đang nói nằm ngoài phạm vi (§9) |

Trong code và payload, ba trạng thái mang tên tiếng Anh theo CLAUDE.md §3.1: `NGHE` = `LISTEN`,
`LENH` = `COMMAND`, `DAP` = `REPLY` (`telemetry.schema.json`).

Chính máy trạng thái này là thứ làm tải nhân 0 **không cộng dồn**: `command` và `synth` không bao giờ chạy cùng lúc.
`wake` chạy ở mọi trạng thái: 8 khung mỗi lượt chỉ tốn ~0,3 ms mỗi bước (§3.11), và nghe liền thì không có khoảng
trường nhìn trống sau mỗi lệnh. Nói chen chỉ mở được sau khi Cửa của `aec` đạt, như một tuỳ chọn ở E14.

**Cửa sổ lệnh**, một luật cho ảnh có và không có `wake`, theo `contracts/listen.yaml`; Cửa 3 (§3.12) cắt đúng như vậy:

- câu là các đoạn `vad` cách nhau không quá `utterance.gap_s`, chốt ở bước `vad` đã tắt lâu hơn thế; câu ngắn hơn
  `utterance.min_s` bị bỏ, không chấm;
- cửa sổ mở `utterance.lead_s` 2,0 s trước bước `vad` đầu của câu, không lùi qua **mốc chặn**: bước sau cửa sổ trước,
  hay trong `LENH` bước sau quyết định của `wake`; nó kết ở bước ngay sau đoạn `vad` cuối của câu. Mạng bắt đầu cửa sổ
  từ bộ đệm rỗng, và âm tiết đầu của lệnh chỉ được nghe tốt khi mạng đã chạy chừng 2 s trước nó: mạng bề rộng 160 mở
  2,0 s thay 1,25 s thì Cửa 3 float 89 → 98/112, mở 3 hay 4 s không hơn (`measurements/command.md` §12). Mẫu học của
  `command` cắt cùng luật (§1.2), nên mạng thấy trước câu đúng như lúc học (ADR-0019);
- **phần trước câu sau `wake`** (ADR-0032): trong `LENH`, khi mốc của `wake` giữ bước đầu cửa sổ muộn hơn
  `SVC_LISTEN_WAKE_LEAD_MS` (0,5 s, `Kconfig` của `svc_listen`, vì đổi `listen.yaml` là đổi `listen_hash`) trước câu,
  phần còn thiếu được bù bằng các bước ngay trước bước `vad` đầu của câu chứa từ đánh thức, không lùi qua mốc chặn trước
  `wake` hay quá vòng đệm. Mạng chạy đoạn bù rồi cửa sổ từ bộ đệm rỗng và chấm cả hai như phần trước câu lúc học; từ
  đánh thức không bao giờ vào mạng `command`. Không bù thì lệnh nói liền sau "on" gần như mất hết: Cửa 3 với mốc 0 ms
  trước câu nhận đúng 6/209 câu thay 181, gần hết `PART`; bù tới 0,5 s thì 171, như bù tới 2 s (170), còn 0,25 s chỉ
  161 (`measurements/command.md` §12.38). Mỗi bước bù là công mạng quyết định phải chờ: bù tới 2 s đẩy thời gian từ bước
  chốt tới quyết định từ 487 lên 1 239 ms trung vị trên board B (§12.39). Mạng chạy qua tiếng thật trước mốc mà không
  chấm thì không thay được: nó nghe tiếng nói trong phần trước câu, điều mẫu học không có, và chỉ nhận 163;
- **cửa sổ mở trong `LENH` chốt ở `window_s`**, tính cả đoạn bù, dù câu còn chạy: lệnh luôn đến ngay sau từ đánh thức, nên
  phần đầu cửa sổ là phần có lệnh. Tiếng nền giữ `vad` bật (TV, nhạc từ điện thoại) thì câu không bao giờ chốt; cửa sổ
  lùi từ cuối như dưới đây thì board không quyết định gì tới khi tiếng nền ngừng, `LENH` không nhận `wake` mới, rồi chấm
  3,75 s cuối thay vì lệnh (board B 31/10: 15 s và 28 s, §12.39). Chốt sớm thì quyết định đến chậm nhất `window_s` sau
  mốc. Sau một từ chối máy chờ thêm `SVC_LISTEN_COMMAND_WAIT_MS` kể từ cửa sổ cuối, dù tiếng nền còn giữ `vad` bật;
- **bước điếc** (§3.19): khung mang `SVC_FRONT_FLAG_DEAF` có tiếng của chính loa, `vad` không phán được. Nó không mở câu, và câu đang chạy
  đi xuyên qua nó: bước điếc vào cửa sổ, không tính vào `utterance.gap_s`. Bước đầu tiên sau đợt điếc phán cả đợt: `vad` bật nghĩa là tiếng nói đã
  chạy xuyên qua, đợt ấy tính là lời; `vad` tắt thì đợt ấy không tính vào độ dài câu, nên tiếng bíp một mình không thành câu, còn lệnh nói tiếp
  trong `gap_s` vẫn cùng cửa sổ và giữ đoạn bù. Lệnh dứt hẳn sớm hơn hangover của `vad` tính ngược từ cuối đợt thì không thấy được, cỡ 0,28 s sau
  đầu tiếng bíp ngắn 🔬;
- **cửa sổ chạy theo luồng**: ngay từ bước `vad` đầu của câu, `svc_listen` đưa log-mel và cao độ đã có của từng bước
  của cửa sổ vào `ai_engine_command_step`, đuổi kịp phần trước câu rồi đi cùng các khung mới; mạng chạy mỗi khối và
  phép chấm đi tiếp trên khung mới, theo bộ lệnh `ai_engine_command_prepare` đã nhận. Cuối cửa sổ chỉ dời về sau, nên
  một bước đã qua mà câu còn mở chắc chắn thuộc cửa sổ; lúc câu chốt chỉ còn khối dở cuối và phần kết của phép chấm.
  Với mạng bề rộng 160 và cửa sổ mở 2,0 s, quyết định ra sau bước chốt khoảng 61 ms trung vị, 96 ms p90 🔬, ước trên các
  cửa sổ của Cửa 3 từ chi phí đo trên board B (`measurements/latency.md` §18);
- phần đuổi kịp là việc nặng nhất: 125 bước trước câu, mỗi bước chỉ còn phần mạng, 5,1 ms với bề rộng 160
  (`measurements/latency.md` §18), vì cao độ đã tính lúc các bước ấy tới; tính cao độ theo cửa sổ thì mỗi bước thêm
  1,98 ms và lệnh ngắn chậm tới khoảng 330 ms 🔬. Phần ấy bắt đầu từ bước `vad` đầu, không đợi câu đủ `utterance.min_s`
  (câu bị bỏ thì công ấy bỏ đi và cửa sổ của `ai_engine` đóng bằng `ai_engine_command_abort`, để bộ lệnh mới vẫn vào được
  giữa hai câu), và khi `q_clean` không có khung chờ, `nhan_task` chạy liền các bước của cửa sổ tới khi có khung mới,
  ở ưu tiên 2 để mọi task ứng dụng khác của nhân 0 chen vào ngay khi có việc (§5.2), và chờ một tick giữa hai đợt để
  IDLE0 chạy. Trong đợt ấy khung mới chỉ được nhận khi xong bước đang chạy và các task 3–9 của nhân 0 nhả CPU, nên
  không task nào trong số ấy được giữ CPU lâu, trừ `xac_task` với một lần chạy b3; `q_clean` 2 s là biên. Chạy mỗi lần một bước và đợi đủ `utterance.min_s` thì từ ngắn chưa đuổi kịp khi câu chốt
  (`measurements/latency.md` §17);
- cửa sổ đầu hàng đã chốt thì người nói đã xong và chỉ phần chấm còn đứng trước lời đáp: đợt ấy chạy ở ưu tiên 10 của chính
  `nhan_task` tới quyết định đầu tiên, rồi hạ 2 cho hết đợt, để `dieu_task` (8) và `xac_task` (3) nhận quyết định ngay. Ở ưu tiên 2,
  board C chỉ còn ~39% nhân 0 cho việc chấm vì web, định vị và mạng `vad` của nó, nên quyết định tới 1,5–4 s sau câu
  (`measurements/board_c.md` §13.3). Các task 3–9 của nhân 0 chờ tối đa phần việc còn lại của một cửa sổ, chưa tới 1 s với cửa sổ
  `window_s`, và vẫn có tick chờ giữa hai đợt;
- cửa sổ không mở trong `LENH` (ảnh không có `wake`, lượt nhật ký) dài quá `window_s` thì thôi chạy theo luồng: lúc
  câu chốt nó lùi từ bước cuối tối đa `window_s`, không qua mốc chặn, rồi chạy cả cửa sổ, quyết định chậm cỡ thời gian
  mạng chạy hết cửa sổ, khoảng 1,2 s 🔬;
- `svc_listen` tính log-mel và cao độ mỗi bước ở mọi trạng thái và giữ chúng cho các bước gần nhất ở PSRAM; bộ dò
  chỉ đặt lại khi luồng đứt; mạng bắt đầu từ bộ đệm rỗng ở đầu cửa sổ như lúc học;
- luồng đứt (`seq` hở hay khung mang `DSP_AFE_FLAG_GAP`) giữa một câu đang mở thì cửa sổ của câu ấy không được chấm:
  phần tiếng đã mất không lấy lại được, và chấm một câu thủng là có thể nhận nhầm. Cửa sổ ấy vẫn ra một quyết định đúng
  lượt của nó, `REJECT` mã `FRAME_GAP`, bước cuối là bước cuối của cửa sổ lúc hở, để `host` biết câu mất vì đâu thay vì
  không thấy gì. Lúc hở chưa biết câu đang mở là câu thật hay một tiếng click, nên click trùng chỗ hở cũng ra `FRAME_GAP`.
  Câu đã chốt mà cột cao độ chưa về tới bước cuối của cửa sổ cũng ra `FRAME_GAP`: cột của các bước ấy không bao giờ tới
  (§3.11 bước 3.4). Phần còn lại của câu bị hở không mở cửa sổ mới tới khi câu ấy chốt: mạng nguội sẽ chấm nửa sau của
  một lệnh thủng (ADR-0041);
- mỗi quyết định là một sự kiện vào `q_event_up`: `COMMAND` kèm điểm và khoảng cách nhất–nhì, hay `REJECT` kèm mã:
  `LOW_SCORE` khi lệnh tốt nhất kém vòng tự do quá `δ₁`, `LOW_MARGIN` khi hơn lệnh nhì chưa đủ `δ₂`, `LOW_SYLLABLE` khi
  âm tiết kém nhất của nó hụt quá `δ₃` (§3.12), `PART` khi một phần của lệnh được điểm bằng hay hơn cả lệnh, xét theo
  thứ tự ấy, `FRAME_GAP` khi câu gặp chỗ hở (điểm và khoảng cách là 0); kèm một dòng log
  có bước đầu, bước cuối, bước lời đầu của cửa sổ, bước đầu và số bước của đoạn bù, và thời gian từ bước chốt tới quyết
  định, còn dòng của `WAKE` có bước `vad` đầu của câu mang từ đánh thức, để máy tính dựng lại đúng cửa sổ ấy và mọi
  luật bù khác từ luồng tiếng (`mode` 5 mang mẫu sạch, `first_seq` của phiên căn bước) và so quyết định của board với
  Python;
- khi nhận diện người nói của đường chip bật, `COMMAND` qua `xac_task` trước khi lên (§3.17) và có thể thành `REJECT`
  mã `SPEAKER`, `SPEAKER_BUSY`, `SPEAKER_UNENROLLED` hay `SPEAKER_ENROLLING`, giữ `commandId`, cùng một dòng log có
  điểm người nói và thời gian xác minh. Lệnh bị chặn như thế để máy chờ tiếp ở `LENH`, tính là một lần từ chối: người nói
  nói lại lệnh được ngay, không phải gọi lại từ đánh thức (ADR-0041).

`WAKE` rời `svc_listen` ngay sau bước mang nó, không chờ `q_clean` cạn, để tiếng bíp không trễ theo phần đuổi kịp sau một lượt `detect`; thời gian
chờ của `LENH` tính từ khung mới nhất đang nằm ở `q_clean`, vì đó là lúc người dùng nghe tiếng bíp.

**Ảnh model không có `wake`** (trước khi `wake` qua Cửa 2, hay khi chỉ demo `command`): không có gì đưa máy vào `LENH`,
nên `nhan_task` mở cửa sổ cho mọi câu `vad` tìm ra, mốc chặn là bước sau cửa sổ trước.

**Ảnh có `wake`**: `wake` vượt ngưỡng ở bước k thì vào `LENH` và ra một sự kiện `WAKE` mang k và điểm ‰, trước mọi quyết
định của câu sau đó. Bước k là bước của điểm `ai_engine_wake_step` vừa trả, trễ `ai_engine_wake_delay()` bước so với
khung vừa nạp (§3.11). **Mốc chặn** của cửa sổ lệnh là cuối từ đánh thức, để cửa sổ không chứa từ ấy (ADR-0039). Điểm
làm trơn vượt ngưỡng trước cuối từ, nên mốc tạm k + 1 để đuôi từ lọt vào cửa sổ ở 68% số lần với "happy"
(`measurements/wake.md` §10). Điểm học là 1 tới 0,3 s sau cuối từ, nên khung j điểm rơi lại dưới ngưỡng bám cuối từ chặt
hơn. Lúc ấy mốc chốt ở max(k + 1, j − `SVC_LISTEN_WAKE_END_MS`) (224 ms): đuôi còn lọt ở 21% số lần, mốc trung vị 64 ms
sau cuối từ. Điểm chưa rơi sau `SVC_LISTEN_WAKE_FALL_MS` (768 ms) kể từ lúc vượt, hay câu chứa từ chốt trước khi điểm
rơi, thì mốc giữ k + 1. Hai hằng ở `Kconfig` của `svc_listen`; đổi từ đánh thức hay model `wake` thì đo lại. Câu đang
chạy qua k ("happy bật đèn" nói liền) mở cửa sổ ở mốc tạm, và cửa sổ dời về mốc khi mốc chốt; mạng giữ phần đoạn bù đã
chạy nếu chưa nghe bước nào sau mốc tạm. Câu sau đó mở như trên. Mỗi câu chỉ một cửa sổ: câu chạy qua k đã có cửa sổ
(mở trong `LENH` trước một `COMMAND`) thì cửa sổ ấy dời về mốc; cửa sổ thứ hai sẽ bỏ cái đầu mở
mãi, không ai chấm, và chặn hàng đợi. Cửa sổ của câu chạy qua k chỉ được giữ khi phần sau mốc dài hơn `utterance.min_s`
cộng hangover của `vad` (240 ms, `contracts/afe.yaml`): từ đánh thức nói riêng rồi dừng thì đuôi của nó bị bỏ lặng lẽ,
máy vẫn ở `LENH` chờ lệnh. Cửa sổ thấy trước lệnh ít hơn cửa sổ của ảnh không có `wake`; điểm chia `T_W` (§3.12) nên
`δ₁` `δ₂` giữ nguyên nghĩa, còn độ đúng thì đo lại trên phiên có `wake` khi `wake` vào ảnh (E11-T14). Trong `NGHE`
`svc_listen` vẫn theo dõi câu theo `vad` nhưng không mở cửa sổ. **Chỉ một `COMMAND` đưa máy về `NGHE`**, và chỉ khi
cửa sổ của nó mở sau lần thức gần nhất: lệnh của câu trước một lần thức lại không cắt lần thức ấy. `REJECT` để máy chờ
tiếp: tiếng động hay một lệnh không rõ không nuốt lệnh người nói nói lại ngay sau. Mỗi lần thức cho tối đa
`SVC_LISTEN_COMMAND_TRIES` (2) cửa sổ bị mạng `command` từ chối rồi về `NGHE`; `FRAME_GAP` và cửa sổ bỏ vì lỗi không tính,
thức lại đặt lại số đếm (ADR-0041). Im `SVC_LISTEN_COMMAND_WAIT_MS` (3 s, `Kconfig` của `svc_listen`, vì đổi
`listen.yaml` là đổi `listen_hash`) mà không có câu nào thì về `NGHE`, không chấm. Đồng hồ chờ chỉ tính lại khi có cửa sổ
đã chốt chờ chấm, hay câu đang mở đã dài tới `utterance.min_s`, nên một tiếng click không giữ máy chờ. Board không báo cho người nói lúc nào nó đã thức, nên người ta ngừng sau
từ đánh thức lâu hơn ta tưởng: chủ repo ngừng 1,5–2,2 s, và với 1,5 s một lệnh tới sau 2,24 s bị bỏ mà không có sự kiện
nào (`measurements/command.md` §12.41). Một lần vượt ngưỡng chỉ tính một lần: điểm phải xuống dưới ngưỡng rồi mới được
vượt lại. Trong `LENH`, lần vượt ngưỡng trong cùng câu với lần thức trước không tính: điểm làm trơn dao động quanh
ngưỡng trong một từ đánh thức, và tính chúng là ra nhiều `WAKE` liền cho một lần nói (board B, 29/10). Vượt ngưỡng ở một
câu mới là **thức lại** (ADR-0039): cửa sổ của câu ấy dời về mốc của nó như lần thức đầu, thời gian chờ tính lại; từ
đánh thức nói lại trong lúc chờ nên không thành một câu lệnh bị chấm và từ chối. Thức lại không ra `WAKE`, chỉ một dòng
log: máy vẫn ở `LENH`, và `WAKE` chỉ báo lúc chuyển từ `NGHE` (ADR-0041). Ở câu mới, ngưỡng ấy là
`SVC_LISTEN_WAKE_REPEAT_PERMILLE` (450‰), thấp hơn `wake_th`: người gọi lại thường nói to và cao hơn, và được ít điểm hơn
lần đầu (0,5–0,7 với "vừng ơi"), còn không câu lệnh nào của chủ repo quá 293‰ (ADR-0041). Khoá giữa hai lần thức chỉ
còn một câu, ngắn hơn `eval.lockout_s` 2 s mà ngưỡng được chọn theo: một tiếng giống từ đánh thức lặp lại trong `LENH`
có thể ra nhiều `WAKE` hơn số đo lúc chọn ngưỡng 🔬. Bộ đệm của `wake` chỉ xoá khi luồng đứt. Lúc đăng ký giọng
(§3.17) máy nghe như mọi lúc: người đăng ký nói từ đánh thức rồi lệnh, và chỉ cửa sổ trong `LENH` được chấm (ADR-0059).

### 5.5 Quy chuẩn thêm task hoặc việc song song

Áp dụng mỗi khi thêm một task, một hàng đợi, một khoá, hoặc chuyển một việc sang nhân khác. Sau mỗi
lần như vậy soát lại `docs/FREERTOS.md` từ đầu.

| # | Luật | Vì sao |
|---|---|---|
| 1 | **Một task cho mỗi nguồn nhịp khác nhau**, không cho mỗi module. Module của `dsp_*` và `ai_engine` là hàm do task sở hữu nhịp gọi | Chia task không làm nhanh lên; cái đắt là ngăn xếp và lỗi đồng thời |
| 2 | Việc có hạn cứng theo khung → nhân 1. Việc chịu trễ được nhờ đệm → nhân 0. Mạng luôn ở nhân 0, trừ phần 1 của op riêng `ai_engine` ở `phu_task` ưu tiên 1 khi `AI_ENGINE_CORES_TWO` | §5.1 |
| 3 | Ưu tiên theo độ gấp của hạn chót, dưới 18 | không chèn Wi-Fi; task quan trọng mà không gấp thì không cần ưu tiên cao |
| 4 | Mỗi hàng đợi ghi đủ: độ sâu, ai gửi, ai nhận, **đầy thì làm gì**, và tên bộ đếm khi bỏ | bỏ trong im lặng là lỗi không ai lần ra được |
| 5 | Task ở nhân 1 **không chặn** trên mạng, flash, mutex, hay `ESP_LOGx` trong vòng khung | khoá log của IDF lấy bằng `portMAX_DELAY` |
| 6 | Task, hàng đợi, pool **tạo tĩnh lúc boot**; không cấp phát động sau boot | thiếu RAM lộ ra lúc link hoặc lúc boot, không phải sau ba giờ chạy |
| 7 | Mọi task có vòng lặp tự đăng ký watchdog và nạp mỗi vòng; vòng nào cũng có một chỗ chặn | IDLE của nhân 1 phải được chạy, không thì watchdog kêu tên IDLE1 |
| 8 | Mọi task dùng float phải ghim nhân khi tạo; không float trong ISR | IDF tự ghim task không ghim vào nhân nó dùng FPU lần đầu — ghim ngầm là ghim sai chỗ |
| 9 | **Ghi flash đóng băng nhân kia.** Chiều sâu DMA của I2S phải dài hơn lần ghi flash lâu nhất có thể xảy ra lúc đang nghe | xoá một sector flash làm tắt cache cả hai nhân hàng chục tới hàng trăm ms 🔬; ISR I2S ở IRAM vẫn chạy, nhưng `thu_task` thì không |
| 10 | Chỉ ghi flash khi đổi cấu hình, đổi bộ lệnh, hiệu chuẩn; **không bao giờ theo nhịp**. OTA dừng chuỗi nghe và giương `OTA_RUNNING` — khung mất lúc ấy được khai báo, không tính vào Cửa 5 | luật 9 |
| 11 | Mỗi task mới có một dòng ở `bench_mem` (watermark) và ở `heartbeat` (điểm cao nhất của hàng đợi nó đọc) | không đo thì không biết nó có đủ chỗ không |
| 12 | Tải từng nhân đo bằng `FREERTOS_GENERATE_RUN_TIME_STATS`; mọi profile bật nó để `heartbeat` luôn báo tải (E13-T14), nhưng **số vào báo cáo chỉ lấy ở `bench`**, không lấy ở `dev` | `-Og` và poisoning làm số sai |

Luật 9 cộng luật 10 là lý do chiều sâu DMA RX đặt 8 khối × 256 mẫu = **128 ms** (§6.5), và là một phép
kiểm riêng ở E14-T7: ghi NVS liên tục trong lúc nghe, đếm khung mất.

### 5.6 Ngân sách thời gian mỗi khung

Hạn chót 16 ms. Mục tiêu: nhân 1 **trung bình ≤ 50%**, **đỉnh một khung ≤ 80%** (12,8 ms); nhân 0
trung bình ≤ 70%. Ô nhân 1 là ước 🔬 lấy từ §3.3, `docs/measurements/budget.md` thay bằng số đo; ô nhân 0 ghi số đo
khi đã có.

| Nhân 1, mỗi khung | µs ước | Nhân 0 | Tải ước |
|---|---|---|---|
| `thu` | 50 | Wi-Fi + lwIP | 5–15% 🔬 |
| `hpf` hai kênh | 20 | `wake`, mọi trạng thái (288 µs đo, `latency.md` §8) | ~1,8% |
| `aec` hai micro, chỉ khi loa phát (đo; một micro 2 126) | 4 368 | mạng `command`, trạng thái `LENH` (bề rộng 160 đo, `latency.md` §18) | ~32%, thêm vào `wake` |
| `stft` hai kênh | 314 | `synth`, trạng thái `DAP` | < 100% trong thời gian dựng |
| | | `speaker` sau mỗi lệnh nhận được, khi đường chip bật (§3.17) | 100% trong 504 ms với b0 (`latency.md` §32), ~1,4 s với b3 🔬 |
| `balance` | 10 | `gui` + `mqtt` + `luong` | 2–5% |
| `doa` (dò mỗi hai khung khi có tiếng; đo) | 641 | log-mel và cao độ SwiftF0 mỗi bước, mọi trạng thái (~4,6 ms đo, `pitch.md` §7.4) | ~29% |
| `gsc` (đo, ở bước đổi góc lái; `bss` cùng `vad` thứ hai của nó đo 163 µs khi chia ở chính diện, 224 µs với LEARN) | 485 | | |
| `ns` mạng thay sàn trong khe: RNNoise-16k 4 809, NSNet-16k L 5 054, đo trên board B (§3.9, ADR-0014) | 4 809–5 054 | | |
| `istft` | 196 | | |
| `vad` + `agc` | 80 | | |
| chép vào `sb_stream` | 20 | | |
| **Cộng, trường hợp nặng nhất** | **~11 200 µs ≈ 70%** | **Cộng, khi có cửa sổ** | **~94% 🔬, quá mục tiêu 70%**: ghép từ ba số đo (`latency.md` §32), đo tải nhân trực tiếp ở E14-T6 |

Trường hợp nặng nhất là hai micro, loa đang phát và `ns` mạng cùng lúc: vượt mục tiêu trung bình 50% nhưng còn dưới trần một khung 80%, và chỉ kéo dài lúc loa
phát. Board C một micro, khe `ns` chạy sàn, loa phát: 27% (`measurements/budget.md`). E9-T7 đo, vượt thì `ns` lùi về NSNet-16k M hay S, học cùng lượt. Nhân 0 quá mục tiêu khi có cửa sổ, và `top` trên board C xác nhận: việc mỗi bước của `nhan_task` đã 52,6% lúc đứng yên
(`measurements/board_c.md` §13.5). Thứ tự cắt là giảm tần suất `doa` và `telemetry` trong `LENH`, rồi thu nhỏ mạng `command`. Việc
duy nhất được chuyển sang nhân 1 là front cao độ của board C (§5.1, ADR-0058): thuần DSP, và nhân 1 của board C rảnh ~78%.

`phu_task` không có ô trong bảng: nó chỉ chạy lúc `thu` và `sach` chặn. Phần nó làm chậm `sach`, qua bus và dcache
dùng chung, đo riêng như §5.1.

Đo trực tiếp bằng lệnh console `top <giây>` của `main`: phần thời gian của từng task trên mỗi nhân trong chừng ấy giây, từ bộ đếm
thời gian chạy của FreeRTOS, cùng nhân và ưu tiên của task. Đó là phép đo tải nhân của E14-T6 và E16-T82.

Đo không cần người nói bằng lệnh console `feed <file>` của `main`, có ở board có thẻ như lệnh `sd`; micro trên board hay micro
tai nghe của S31 đều được: console đọc trước tối đa 3 s đầu của một WAV 16 kHz,
một kênh, 16 bit trên thẻ vào PSRAM, rồi chép dần vào `sb_feed` (§5.3), và `thu_task` lấy mỗi khung một hop, chép vào các kênh micro
thay tiếng micro, tới hết đoạn; kênh tham chiếu loa giữ nguyên, không gì phát ra loa. Đọc thẻ trong lúc đưa tiếng thì console ăn ~18%
nhân 0 và làm chậm chính thứ đang đo (`board_c.md` §13.9). Cả chuỗi chạy như với tiếng thật, nên log quyết định và `top` cho độ trễ và tải của sản
phẩm. `thu_task` không chạm thẻ: nó nhận với timeout 0, thiếu thì điền 0 và đếm. Trong lúc ấy console lên ưu tiên 11, trên
`nhan_task`: ở ưu tiên 2 nó đói đúng lúc việc chấm chạy ở 10, và tiếng đưa vào hụt hàng trăm hop (`board_c.md` §13.8). Nó chỉ đọc
thẻ và chép vào `sb_feed`, vài ms mỗi 64 ms tiếng, rồi về 2.

---

## 6. Bộ nhớ và lưu trữ

### 6.1 Phân vùng flash 16 MB (`partitions.csv`)

```csv
# Name,     Type, SubType,  Offset,    Size,      Flags
nvs,        data, nvs,      0x9000,    0x6000,
otadata,    data, ota,      0xF000,    0x2000,
phy_init,   data, phy,      0x11000,   0x1000,
nvs_keys,   data, nvs_keys, 0x12000,   0x1000,   encrypted
ota_0,      app,  ota_0,    0x20000,   0x300000,        # 3 MiB    firmware sản phẩm, khe app duy nhất
models_0,   data, 0x40,     0x320000,  0x800000,        # 8 MiB    wake + command + pitch + speaker b0 + ns; synth khi tới lượt
factory,    app,  factory,  0xB20000,  0x100000,        # 1 MiB    app cứu hộ của OTA (§7.6, ADR-0051)
vision_0,   data, 0x43,     0xC20000,  0x340000,        # 3,25 MiB ảnh thị giác của detect (§3.18)
storage,    data, littlefs, 0xF60000,  0x80000,         # 0,5 MiB  bộ lệnh, câu trả lời
coredump,   data, coredump, 0xFE0000,  0x10000,
# còn trống: 0xFF0000 → 0x1000000 (64 KB)
```

**Một khe model tiếng nói 8 MiB, một khe thị giác, một khe app, một khe app cứu hộ** (ADR-0028, ADR-0030, ADR-0051).
Ảnh model tiếng nói nặng ~5,3–5,7 MiB với speaker b0 và `ns`, nên còn ~2,3 MiB cho `synth`; speaker b3 (ảnh 8,91 MiB)
không vừa, quay lại b3 là đổi bảng. Khe `factory` 1 MiB lấy từ đuôi của `models_0` 9 MiB cũ, nên `models_0`, `vision_0`,
`storage`, `nvs` giữ nguyên offset và ảnh đang có trên board vẫn đọc được. `vision_0` mang ảnh thị giác (§6.3), ghi qua app cứu
hộ (§7.6) hay `make vision-flash`, không đụng ảnh tiếng nói. `storage` chứa `set.json` (5,5 KB với bộ 64 lệnh) và `vi.json` (0,7 KB):
0,5 MiB là 128 khối LittleFS 4 KB, đủ cho bản tạm của lần thay bộ lệnh. `nvs`, `nvs_keys`, `coredump` không dời, nên
ngưỡng và mẫu giọng còn nguyên khi bảng đổi; `storage` dời từ 0xE20000, nên lần nạp đầu với bảng này ghi lại ảnh
LittleFS, và bộ lệnh lấy lại từ tin retained của broker (§6.4). `synth` ghép mẩu (E12-T2) đặt mẩu tiếng trong phần
dư của `models_0` hay trong `storage` khi tới lượt.

Nạp USB ghi firmware sản phẩm vào `ota_0` và app cứu hộ vào `factory` tường minh: với khe `factory` trong bảng, `idf.py`
coi `factory` là khe khởi động mặc định. `otadata` không ghi; board có `otadata` trống khởi động `factory`, app cứu hộ
không thấy yêu cầu nào thì đặt khởi động về `ota_0` rồi khởi động lại (§7.6).

**Slot app 3 MB** vì esp-dl chiếm ~860 KB flash khi link (số của repo face attendance, cùng chip); cộng
Wi-Fi, MQTT, TLS, ảnh dựng 2,12 MB đo (28/10). `idf.py size` trong CI báo biên còn lại.

**Unit test trên board dựng với `test_apps/partitions_unit.csv`**, bảng riêng giữ bố cục trước ADR-0028:
- `ota_0` dài 3,5 MB, vì app thử của `ai_engine` nhúng probe của mọi khối, và với một run đã học thì quá 3 MB;
- 2,5 MB còn lại của vùng `ota_1` cũ là khe nháp `models_1`. Probe của `ai_engine`, bản ghi từng vòng của
  `make listen-unit` và các ca tự dựng ảnh model ghi vào đó;
- `models_0` 6 MB ở 0x620000 mang ảnh dò, và `voice` mang chuỗi của `make ai-unit-speaker CHAIN=1`;
- `voice` phủ đúng khoảng của `vision_0`; `nvs`, `nvs_keys`, `storage`, `coredump` ở đúng chỗ của bảng sản phẩm
  (`test_pack_models.py` kiểm), nên ngưỡng, mẫu giọng và bộ lệnh còn nguyên qua app thử. Ảnh thị giác của app thử nằm
  trong khe dò `models_0`.

Hai bảng khác nhau, nên sau mọi app thử, `make product` ghi lại cả bảng phân vùng, ảnh model và `storage`. Khe
`vision_0` thì không: app thử để header của nó hỏng, nhận diện tắt cho tới khi web mời lại bản `VISION` (§10.10) hay
`make vision-flash`.

Bảng phân vùng không đi qua OTA được: đổi bảng là nạp lại qua cổng CH340.

### 6.2 NVS

`prod` bật mã hoá NVS, khoá trong `nvs_keys`. Chỉ `sys_storage` gọi `nvs_*` (CLAUDE.md §4.1).

| Namespace | Key | Kiểu | Ghi chú |
|---|---|---|---|
| `wifi` | `ssid`, `pass` (str), `known` (blob `storage_wifi_known_t`, 494 B) | | `known`: tới 5 mạng đã nhớ, mới nhất trước, khuôn số `format` 1 (khuôn khác thì như chưa có danh sách); `ssid`, `pass` luôn là mạng đầu danh sách, để console, app cứu hộ và firmware cũ đọc như cũ (§7.2). Ghi qua console ở `dev`/`bench`; ở board có trang (§10.7) qua trang ấy, chỉ sau khi board nối được mạng ấy, và chỉ `net_task` ghi |
| `device` | `serial`, `mqtt_uri`, `mqtt_user`, `mqtt_pass`, `stream_host`, `stream_port`, `tz` | str / u16 | vắng `serial` thì dựng từ eFuse MAC: `sr-` + 12 hex thường (board B: `sr-3485188f7a70`); `mqtt_uri` mang cả scheme; vắng thì lùi về `Kconfig` của `net_mqtt`; `tz` là múi giờ POSIX của ngày giờ file trên thẻ, vắng thì `clock.tz` của `vision.yaml` (§3.19) |
| `calib` | `bal` (blob 257 × 2 float), `bal_ver` (u32), `bal_at` (u32 epoch), `aec_delay` (u32, mẫu), `pcm_shift` (u8) | | kết quả của `test_apps/calib`; **đo trên từng board**, không phải hằng số |
| `afe` | `ns_floor_db` (i8, sàn của mọi bản khe `ns`, §3.9), `agc_target_dbfs` (i8), `vad_mode` (u8), `ns_engine` (u8: 0 sàn, 1 mạng đã dựng, §3.9), `vad_engine` (u8: 0 cờ GMM, 1 mạng `vad` đã dựng cắt câu, §3.10) | | gieo từ `contracts/afe.yaml`, đổi bằng `SET_CONFIG` |
| `kws` | `wake_th` (u16, ‰), `wake_seed` (u16, ‰), `cmd_reject` (u16), `cmd_margin` (u16), `cmd_syllable` (u16), `cmd_seeds` (blob 3 × u16) | | `wake_th` gieo từ header của ảnh ở `models_0` (§6.3), ảnh không mang thì từ `Kconfig` của `svc_listen`; `wake_seed` giữ ngưỡng đã gieo, cùng luật với `cmd_seeds` dưới đây; ba khoá lệnh mang nghĩa của đường đang dựng (§3.12): `δ₁`, `δ₂`, `δ₃` của `ctc` theo phần nghìn nat mỗi khung, hay xác suất thấp nhất và khoảng nhất–nhì của `kws`, ‰, đường không dùng `δ₃`. Chúng gieo từ header của ảnh ở `models_0` (§6.3), ảnh không mang thì từ `Kconfig` (`δ₃` 65 535 là không trần); `cmd_seeds` giữ bộ ba đã gieo: lúc boot, bộ gợi ý khác nó, hay một trong ba khoá vắng, thì ghi lại cả ba, nên model mới mang ngưỡng chọn cho nó tới board, khoá bị xoá (app thử `svc_listen` xoá chúng) không rơi về `Kconfig`, còn giá trị `SET_CONFIG` ghi giữ tới khi bộ gợi ý đổi. `wake_th` cũng đổi lúc chạy bằng trang của board hay `SET_CONFIG` `kws/wake_th`, trong `APP_WAKE_MIN_PERMILLE`…`APP_WAKE_MAX_PERMILLE` (§7.3), và giữ như thế tới khi ảnh model mới gieo ngưỡng khác |
| `model` | `version` (str), `sha256` (blob 32 B) | | ảnh đang nằm ở `models_0` (§6.1) |
| `speaker` | `chip`, `server` (u8), `roster` (blob `storage_speaker_roster_t`, 1 128 B), `tpl0` … `tpl7` (blob, 4 B một chiều của embedding) | | `chip`, `server`: cờ kiểm người nói của hai đường (§3.17), vắng là tắt; `roster`: danh sách người nói của đường chip, khuôn số `format` 2 (khuôn khác thì như chưa có danh sách, nên board lên khuôn 2 mất danh sách và mẫu giọng của khuôn 1, phải đăng ký lại), `version` của nó, mỗi ô 140 B: `id` 10 B (`spk_` và 3–5 chữ số như sổ người đọc mẫu), `name` và mã của mạng lúc người ấy đăng ký (`ai_engine_speaker_model_id()`, §3.17; 0 khi chưa có mẫu; khác mã đang chạy thì mẫu không dùng); `tpl<k>`: mẫu giọng của người ở ô `k`, độ dài 1; xoá người là xoá luôn `tpl<k>` của họ (§1.4). Đổi danh sách ghi theo thứ tự: xoá `tpl<k>` của người bị bỏ, ghi `chip`, rồi `roster` sau cùng, nên mất điện giữa chừng thì `version` cũ còn đó và bản retained được áp lại; lúc khởi động, ô trống thì `tpl<k>` của nó bị xoá, nên mẫu của người đã xoá không sót lại. Khoá `tpl`, `tpl_model` của khuôn một người bị xoá lúc khởi động |
| `sys` | `boot_count` (u32), `seed_ver` (u32), `last_ota_result` (u8), `fw_valid` (u8) | | `last_ota_result`: kết quả lần thử gần nhất của yêu cầu ở `ota/`, về `NONE` khi một yêu cầu mới được ghi, một `storage_ota_result_t`: `NONE`, `OK`, `NO_LINK`, `FETCH_FAILED`, `SIZE_MISMATCH`, `SHA256_MISMATCH`, `IMAGE_INVALID`, `WRITE_FAILED`, `ROLLED_BACK`, `REFUSED`, cùng thứ tự với `lastOtaResult` của `status` (§7.6) |
| `ota` | `kind` (u8: 1 firmware, 2 model, 3 ảnh thị giác), `url` (str), `sha256` (blob 32 B), `size` (u32), `version` (str), `partial` (u8) | | yêu cầu cập nhật mà app cứu hộ đọc; xoá khi xong (§7.6). `partial`: mỗi bit `1 << kind` là một khe đã bị xoá để ghi mà chưa ghi xong đúng; đặt trước khi xoá khe, bỏ khi khe đóng đúng hay khi firmware sản phẩm chạy lành, nên còn qua mất điện |
| `web` | `pin` (u32) | | mật khẩu cài đặt 6 số của trang của board (§10.7), `SET_CONFIG` `web/pin` ghi qua `net_task`; vắng hay 0 là board chưa có chủ: trang là các bước Lần đầu |
| `speak` | `volume` (u8, %) | | âm lượng của loa, `APP_VOLUME_MIN_PERCENT`…100, vắng là 100; đổi bằng trang của board hay `SET_CONFIG` `speak/volume` (§7.3) |

**`pcm_shift`** là số bit dịch khi đổi mẫu 24 bit của micro sang `int16` (E2-T5). Cắt thẳng 8 bit thấp
đặt nền ồn của micro sát bước lượng tử `int16`; dịch ít hơn là thêm gain số, đổi lấy trần mức vào. Chọn
bằng đo: tiếng nói to ở 10 cm không cắt đỉnh, nền ồn phòng yên vẫn trên bước lượng tử.

**Chuỗi rỗng tính là vắng mặt**, và **bộ gieo có số hiệu** (`APP_SEED_VER` so với `sys/seed_ver`) —
hai luật giữ nguyên từ repo face attendance, cùng lý do: khoá rỗng đọc ra `ESP_OK` làm bỏ qua giá trị
lùi mà không log nào kêu; một phép đo mới đổi `Kconfig` phải đi tới được thiết bị đã boot một lần.
`APP_SEED_VER` là `version` của `contracts/afe.yaml`: đổi một số gieo `afe/*` thì tăng nó.

### 6.3 Ảnh model

Khuôn khai ở `sys_storage/include/storage_format.h` kèm `static_assert` chốt `sizeof`; không component
nào khai lại struct.

```
offset 0x000  header 1 KB
   +0x000 magic       'SRMD'
   +0x004 format_ver  u32, 12 cho khuôn này
   +0x008 count       u32, ≤ 12
   +0x00C grid_hash   u32 — băm của contracts/grid.yaml lúc huấn luyện
   +0x010 listen_hash u32 — băm của contracts/listen.yaml mà model command học theo; 0 khi ảnh không có command
   +0x014 cmd_reject_permille u16 — δ₁ chọn cho model command của ảnh; 0 khi ảnh không mang ngưỡng
   +0x016 cmd_margin_permille u16 — δ₂, cùng đơn vị
   +0x018 cmd_syllable_permille u16 — δ₃, cùng đơn vị; 0 khi ảnh không mang
   +0x01A wake_th_permille u16 — ngưỡng ‰ chọn cho model wake của ảnh; 0 khi ảnh không mang
   +0x01C speaker_hash u32 — băm của contracts/speaker.yaml mà speaker được nhập theo; 0 khi ảnh không có speaker
   +0x020 spk_accept_milli_z i16[8] — ngưỡng điểm của speaker khi n = 1…8 người có mẫu giọng, ở dải độ ồn yên nhất, phần nghìn của điểm AS-norm (ADR-0023, ADR-0024)
   +0x030 spk_cohort_top u16 — K, số hàng cao nhất của nhóm chuẩn mà AS-norm lấy μ, σ; 0 khi ảnh không có speaker
   +0x032 wake_smooth_hops u16 — số khung điểm wake làm trơn trung bình trượt; 0 khi ảnh không có wake
   +0x034 dự trữ 12 B
   +0x040 entry[12] × 64 B:
          name[16]  offset u32  size u32  sha256[32]  kind u32  flags u32
   +0x340 spk_noise_edges f32[3] — biên các dải độ ồn, tỉ số công suất lời trên đoạn trước lời, tăng dần; 0 khi ảnh không mang (ADR-0024)
   +0x34C spk_noisy_milli_z i16[8][3] — ngưỡng của 3 dải ồn khi n = 1…8 người, dải ồn nhất trước
   +0x37C dự trữ tới hết 1 KB
offset 0x400  dữ liệu, mỗi entry căn 64 B
```

`kind`: `ESPDL` (một file `.espdl`), `NORM` (thống kê chuẩn hoá của một model, float32), `UNITS`
(bảng đơn vị của `command` `ctc`), `COHORT` (nhóm chuẩn của `speaker`: embedding đơn vị float32, từng hàng
`dims`), `FRONT` (bảng front end của `pitch`, SwiftF0, §3.11: đầu `storage_model_front_t` 28 B ghi số dải, số điểm và
số trọng số của mỗi phổ; rồi mỗi phổ theo thứ tự kênh của mạng có cửa sổ float32, bin đầu và số bin uint16 của từng
dải, trọng số float32 dải nối dải, mỗi mảng đệm tới bội 4 B), `WEIGHTS` (các mảng float32 và int32 mà một mạng viết
tay đọc theo đúng thứ tự của nó, hiện là `ns_gtcrn` và `ns_ulunas`, ADR-0047, ADR-0048, và cửa sổ 256 float32 của front
end viết tay của `vad_silero`, lấy từ ONNX ghim, §3.10). `ai_engine` trao con trỏ vào mục `FRONT` cho `dsp_spec`. `flags`: bit 0 `IN_FLASH`, mục đọc tại chỗ qua mmap, không chép lên PSRAM (§6.5); bước đóng gói đặt nó cho đồ
thị của hàng deploy có `weights_in_flash`, hiện là `command_ctc` (ADR-0028) và `speaker` (§3.17), và cho nhóm chuẩn,
chỉ đọc lúc tính μ, σ.

**Một khoá mỗi chip** (ADR-0053). `.espdl` của S3 không chạy trên S31 (bias 20 bit so với 32 bit, làm tròn khác), nên mỗi
chip giữ khoá và thư mục model của mình, tên ghi ở `ml/configs/common/chip.yaml`: S3 là `contracts/models.lock.json` và
`firmware/models/`, chip khác là `contracts/models.lock.<chip>.json` và `firmware/models_<chip>/`, cùng cây nhánh và cùng
khuôn hàng. Mọi lệnh `deploy`, `update_lock` và `pack_models` đọc ghi bộ của chip mà tiến trình chọn (`SRPIPE_CHIP`,
ADR-0046), nên một lệnh của S31 không chạm khoá hay file của S3. Mạng không lượng tử, như trọng số float32 của
`ns_ulunas`, vẫn deploy riêng cho mỗi chip từ cùng run. Fork S31 giữ khoá của S31; `esp-sr` không có nó.

**`firmware/models/<nhánh>/meta.json`** đi cùng mỗi `.espdl` và được commit (§4.3): `grid_hash`, nguồn dữ liệu đã học
(CLAUDE.md §4.3), run sinh ra nó. Nguồn đã học gồm các file train của `split.lock` và, khi run học cả phiên thu qua board,
tên từng phiên cùng sha256 của nó trong manifest board: phiên của `wake` là `eval.board.train` trong cấu hình của run
(§3.11); phiên của `command` là các phiên mà `SPLIT.md` của split ấy ghi đã cắt vào `train`, vì cấu hình của run
không mang danh sách (§3.12). Của `command` có thêm ba trường (ADR-0012):

| Trường | Giá trị | Ai đọc |
|---|---|---|
| `backend` | `kws` \| `ctc` \| `rnnt` | bước đóng gói đặt tên mục trong ảnh theo nó (`command_kws`, `command_ctc`, hay `command_rnnt` cùng `rnnt_predictor` và `rnnt_joiner`), nên bản dựng của đường khác không tìm thấy model và coi ảnh là không có `command` |
| `features` | `log_mel<n>` \| `log_mel<n>_pitch3`, `<n>` số dải mel của `listen.yaml` mà run học (80 từ ADR-0017), kèm số chiều mỗi khung | `svc_listen`, qua độ dài khung của `ai_engine_command_step` (§4.5.5) |
| `classes` | `kws`: `id` các lệnh đã học theo thứ tự, rồi `other`, `silence`; `ctc`: không có | bước đóng gói kiểm các `id` lệnh là phần đầu của `contracts/commands/default_vi.json`, để chỉ số trả về trùng chỉ số trong bảng lệnh |

Của `command` còn có `listen_hash`: run ghi băm `contracts/listen.yaml` lúc bắt đầu học, bước deploy chép nó vào
`meta.json` và `models.lock.json`, và từ chối run không ghi băm hay ghi băm khác `listen.yaml` hiện tại; bước đóng gói
ghi nó vào header. Và `thresholds` (`reject_permille`, `margin_permille`, `syllable_permille`): `δ₁`, `δ₂`, `δ₃` chọn
cho đúng dòng thang int8 được deploy (§3.12), vì điểm của hai model khác nhau không cùng thang; deploy từ chối dòng chưa
chọn ngưỡng, bước đóng gói ghi bộ ấy vào header, 0 cho `δ₃` khi dòng chọn trước khi có nó, và lúc boot board gieo NVS
từ đó (§6.2).

Của `speaker` có `speaker_hash`, `threshold`, `cohort` và `weights_in_flash` (§3.17). `threshold` mang bảng 8
ngưỡng `milli_z` theo số người có mẫu giọng, phần nghìn của điểm AS-norm, cùng người lạ lọt và lệnh của chủ repo giữ
được ở mỗi mức; `threshold.noise` mang ba biên `edges` và bảng `milli_z` 8 × 3 của các dải ồn (ADR-0024), biên 0 và
bảng chép ngưỡng của vật liệu yên khi bảng dải không qua cổng của §3.17. `cohort` ghi
seed, số người, số hàng và `top` (K) của nhóm chuẩn; tệp `cohort.bin` nằm cạnh `speaker.espdl` và vào ảnh thành mục
`speaker_cohort`. Bước đóng gói ghi băm, hai bảng, biên và K vào header, đặt cờ `IN_FLASH` cho đồ thị và nhóm chuẩn,
và từ chối dòng `speaker` thiếu K hay có biên không hữu hạn, âm hay không tăng dần. Dòng chưa có `threshold.noise` thì
biên và bảng dải ồn là 0: mọi tỉ số ≥ 0, nên mọi cửa sổ rơi vào dải yên nhất và chấm như ADR-0023. `ai_engine` từ
chối dựng nhánh khi băm khác `gen_speaker.h`, như `listen_hash` với `command`, khi ảnh có `speaker` mà thiếu nhóm
chuẩn, khi K ngoài 1…số hàng của nhóm chuẩn, và khi biên không hữu hạn, âm hay không tăng dần.

Của `wake` có `threshold.permille`, ngưỡng chọn trên `val` cho đúng dòng thang int8 được deploy, theo điểm ‰ làm
trơn như chip chấm (§3.11), và `smooth_hops`, số khung làm trơn từ mục `eval` của `wake.yaml`; deploy từ chối dòng
chưa chọn ngưỡng, bước đóng gói ghi cả hai vào header, và lúc boot board gieo NVS `kws/wake_th` từ ngưỡng ấy (§6.2).

Của `ns` có thêm trường `backend` (`rnnoise` | `nsnet` | `gtcrn` | `ulunas`, §3.9): bước đóng gói đặt tên mục trong ảnh theo nó
(`ns_rnnoise`, `ns_nsnet`, `ns_gtcrn` hay `ns_ulunas`), nên bản dựng của mạng khác không tìm thấy model, `ai_engine_ns_ops()` trả
`NULL` và chuỗi chạy sàn. Mục `ns_gtcrn` và `ns_ulunas` là trọng số float32 của checkpoint ghim, không phải `.espdl` (ADR-0047, ADR-0048).
Khoá model giữ một hàng mỗi mạng, `ns_gtcrn` và `ns_ulunas`, trọng số và `meta.json` của mỗi mạng ở
`firmware/models/ns_<mạng>/` (ADR-0049). Bước đóng gói chỉ đưa vào ảnh hàng của mạng mà bản dựng mang (`pack_models --ns
<mạng>`); `make` đọc mạng ấy từ `sdkconfig.defaults.<chip>`, hoặc lấy từ `NS=` (§4.5.8). Bản dựng không mang mạng không có
hàng `ns_*` nào, nên không giữ trọng số vô ích trong PSRAM.

`vad` theo cùng luật với tiền tố `vad_`: khoá giữ hàng `vad_silero` (đồ thị `vad_silero.espdl` cùng cửa sổ
`vad_silero.window.bin`, mục `WEIGHTS`), `pack_models --vad <mạng>` chỉ đưa hàng của mạng bản dựng mang, `make` lấy mạng
từ `VAD=` hay dòng cuối của các file defaults và lớp board (§4.5.8). `meta.json` của nó ghi run, hàng, đầu vào và ngưỡng
mà hàng được chấm; deploy từ chối khi ngưỡng ấy khác `vad.net_threshold` của `contracts/afe.yaml` (§3.10).

**`grid_hash` chặn lệch lúc huấn luyện và lúc chạy.** Firmware biên dịch với băm của `grid.yaml`
trong `gen_grid.h`; ảnh model mang băm của lưới nó được huấn luyện. Khác nhau thì `ai_engine_load`
trả `ESP_ERR_INVALID_VERSION` và không nạp. Không có chốt này, đổi bước khung từ 256 sang 160 vẫn nạp
được model, vẫn chạy, và ra rác.

**`listen_hash` chặn lệch cửa sổ lệnh lúc huấn luyện và lúc chạy** (ADR-0019). `contracts/listen.yaml` định đặc
trưng, bộ dò cao độ và cách `svc_listen` cắt cửa sổ (§3.11, §3.12, §5.4), và mô phỏng cắt mẫu học đúng theo nó, nên
model `command` chỉ khớp một bản `listen.yaml`. Băm là 4 byte đầu sha256 của tệp ấy viết thành JSON khoá xếp thứ tự;
firmware biên dịch với nó trong `gen_listen.h`. Ảnh mang băm khác thì nhánh `command` không dựng và ghi lỗi kèm hai
băm: `ai_engine_has(AI_ENGINE_MODEL_COMMAND)` trả false, `svc_listen` không nghe, còn `wake` và `ns`, không đọc
`listen.yaml`, vẫn nạp. Không có chốt này, đổi `lead_s` từ 2,0 sang 1,25 s vẫn nạp được model, vẫn chạy, và nhận kém
đi mà không có dấu hiệu nào.

**Ảnh thị giác** (khe `vision_0`, §3.18). Khuôn khai ở `storage_format.h` (`storage_vision_header_t`), phiên bản
riêng, không chung `format_ver` với ảnh tiếng nói.

```
offset 0x000  header 4 KB, đúng một sector, ghi sau cùng
   +0x000 magic           'SRVI'
   +0x004 format_ver      u32, 1 cho khuôn này
   +0x008 version         char[32] — tên server đặt cho model, UTF-8
   +0x028 size            u16 — S của đầu vào S×S
   +0x02A classes         u16 — số kênh lớp của mạng, ≤ 120
   +0x02C score_permille  u16 — điểm thấp nhất một khung được giữ, ‰
   +0x02E top_k           u16 — số khung giữ lại mỗi ảnh, điểm cao trước, ≤ 64
   +0x030 espdl_offset    u32 — từ đầu phân vùng, 0x1000
   +0x034 espdl_size      u32
   +0x038 sha256          [32] — của `.espdl`
   +0x058 dự trữ 40 B
   +0x080 names[120][32]  — tên lớp theo thứ tự kênh, UTF-8, đệm NUL
   +0xF80 dự trữ tới hết 4 KB
offset 0x1000 `.espdl`, không kèm cặp thử của `model->test()`
```

Bước đóng gói lấy mọi trường từ dòng `detect` của `models.lock.json`: `.espdl` giữ đúng sha256 của dòng, `version`
là run, S, `names`, cùng `score_permille` và `top_k` mà `deploy` chép từ `detect.yaml` (0,25 và 32, §3.18). Ghi ảnh mới, qua USB (`make vision-flash`) hay qua Wi-Fi, đều xoá
sector header trước, ghi `.espdl`, rồi mới ghi header: mất điện giữa chừng thì header vắng, nhận diện tắt. `ai_engine`
từ chối dựng nhánh khi magic hay `format_ver` sai, hay khi `classes` khác số kênh lớp của mạng.

### 6.4 LittleFS (`storage`)

| Đường dẫn | Chứa | Ghi khi |
|---|---|---|
| `/lfs/cmd/set.json` | bộ lệnh đang dùng, theo `command_set.schema.json` | `down/commands` mang `version` khác bộ đang dùng và `lang_vi` đọc được mọi dòng: `nhan_task` ghi `set.json.tmp` rồi đổi tên — chống mất điện |
| `/lfs/cmd/act.json` | bộ việc đang dùng, theo `activity_set.schema.json` (§3.22) | `down/activities` mang `version` khác bộ đang dùng và `lang_vi` đọc được mọi câu gọi: `nhan_task`, như `set.json` |
| `/lfs/resp/vi.json` | câu trả lời: id → chữ, id → tên mẩu | nướng lúc dựng; đổi qua OTA |
| `/lfs/golden/**` | vector vàng | chỉ trong ảnh của `test_apps/parity`, phân vùng `storage` 15,25 MB của bảng riêng app ấy (§4.2) |

**Không ghi log hay hàng đợi offline xuống flash.** Số liệu mất được: mất mạng thì mất số liệu của
khoảng ấy, và `heartbeat` kế tiếp khai bộ đếm. Ghi theo nhịp vừa mòn flash vừa đóng băng nhân 1
(§5.5 luật 9).

### 6.5 RAM nội

TỔNG QUAN §7 ước ~97 KB và thiếu bốn khoản. Bảng ước lại 🔬:

| Khoản | Ước | Căn cứ |
|---|---|---|
| Đệm DMA I2S RX: 8 khối × 256 mẫu × 2 khe × 4 B | 16 KB | 128 ms phủ một lần ghi flash (§5.5) |
| Đệm DMA I2S TX: cùng khuôn | 16 KB | RX và TX căn theo khối |
| Pool `q_frame`: 8 × 0,5 KB mỗi kênh, kênh tham chiếu loa chỉ khi có loa | 4–12 KB | |
| `dsp_spec` + `dsp_afe` trừ `aec`: STFT hai kênh, `doa`, `bss`, `ns` sàn, `vad`, `agc` | ~28 KB | riêng `bss`: vòng đệm góc, histogram 181 ô, bảng trễ và cổng 181 góc, 2 944 B đo; `vad` thứ hai 2 640 B và đệm trung bình hai micro 1 KB |
| `aec` | 0 | cả khối ở vùng `cold`, tức PSRAM (§3.5, §6.6) |
| Ngăn xếp task ứng dụng (§5.2, trừ `mqtt_task`) | ~41 KB | |
| Wi-Fi + lwIP | 50–90 KB | tuỳ số đệm RX/TX trong sdkconfig |
| **Cộng — không có model nào** | **~185–225 KB** | |
| Board C thêm (§3.19): camera 21 764 B, SDSPI, FAT và `svc_vision` 2 380 B, `detect` 332 B lúc boot, cộng UART1 và I2C ~3 KB 🔬 | ~27 KB | `sdkconfig.board_c` lấy lại 64 KB DIRAM tĩnh: mã Wi-Fi ra khỏi IRAM, `.bss` của Wi-Fi, lwIP và ngăn xếp không chạm flash sang PSRAM, bỏ bảng thanh ghi sensor không lắp. Lúc nghe còn 75,6 KiB, thấp nhất 35,2 KiB, khối lớn nhất 56 KB, đủ vùng mượn 32 KB (`measurements/board_c.md` §4.2) |
| RAM nội còn sau IDF, ở bước `storage` của boot | 196 771 B đo | `ram.md` §5: Wi-Fi và MQTT lấy thêm 54 480 B; sản phẩm đang nghe còn 32 495 B, thấp nhất 12 675 B |

**Mọi model nằm ở PSRAM — trọng số lẫn vùng làm việc.** `ai_engine_load` mmap slot model qua
`sys_storage`, kiểm sha256 và `grid_hash`, **chép trọng số từng model lên PSRAM**, rồi nhả mmap: không model nào giữ
RAM nội. Hai ngoại lệ:
- **Mục mang cờ `IN_FLASH`** (§6.3), hiện là `command_ctc` và `speaker`: `ai_engine_load` kiểm sha256 ngay trên mmap và giữ mmap ấy,
  mạng đọc trọng số tại chỗ. b0 chậm 3,8% để đổi 1,72 MB PSRAM (`measurements/latency.md` §25, chủ repo 11/10).
- **Op của `ai_engine` mượn RAM nội cho trọng số trong lúc mạng chạy** (ADR-0025, chủ repo 28/10, `espdl_loan`).
  - `ConvBlock` chạy nhân chung (C khác 24 và 48) xin lúc dựng số byte trọng số nó đọc ở từng điểm ảnh.
  - `EspdlNet::step` cấp vùng ngay trước lượt chạy và nhả ngay sau, riêng cho task đang chạy: đồ thị của hai task chen
    nhau trên một nhân, mỗi lượt chỉ thấy vùng của mình. Vùng là khối RAM nội liền lớn nhất còn trống,
    tối đa bằng lần xin lớn nhất, chừa lại `AI_ENGINE_LOAN_RESERVE_BYTES` (Kconfig) cho các task khác.
  - b3 xin 79 680 B. Trên firmware sản phẩm, lúc nghe khối lớn nhất chỉ còn 49 152 B (`measurements/ram.md` §4),
    nên mỗi op dùng phần được cấp thật.
  - Mỗi khối chép trọng số của nó vào vùng ấy lúc bắt đầu. Trọng số cộng hai vòng ba hàng và một đệm dải còn vừa
    thì các hàng ấy cũng nằm ở đó, không thì ở PSRAM; khối không xin thêm byte nào cho chúng.
  - `PointwiseS8` nhân chung không xin thêm byte nào: nó mượn chính vùng ấy theo lát, chép mỗi lát trước khi chạy.
  - Op riêng khác của `ai_engine` chép vào vùng ấy hằng số nó đọc lại nhiều lần, khi vừa, cũng không xin thêm byte nào:
    `StageSum` chép trọng số theo kênh của mọi số hạng.
  - Op riêng cũng dùng vùng ấy làm vùng nháp khi vừa (hàng đệm, hàng ra, tổng tạm), không xin thêm byte nào:
    `TimeDepthwise` đặt hàng đệm và hàng ra ở đó.
  - `ConvLut` của `detect`, cả ConvLut không bảng, xin số byte trọng số của nó, tối đa 32 KB (ADR-0034, ADR-0035). Vùng
    chứa cả filter thì op chép cả; không thì op chạy theo lát kênh ra, mỗi lát chép vào vùng trước pass của nó.
    `C3k2Block` xin tổng trọng số bốn tích chập của khối và chép cả khi vừa (ADR-0036); `UpsampleConcatConv`
    xin như ConvLut, theo lát khi filter lớn hơn vùng (ADR-0037).
  - Ở hai nhân (ADR-0027) mỗi nửa của `ConvBlock` có vòng hàng, đệm dải và hàng vào conv sau riêng, cả hai trong
    vùng; vùng được cấp không đủ cho cả hai thì khối chạy cả hàng ở một nhân.

  Lý do: dcache của S3 không giữ dòng nóng, nên mỗi hàng đẩy trọng số ra và đọc lại từ flash
  (`measurements/latency.md` §31). Mỗi op chọn cách chạy theo cỡ được cấp lúc chạy: thứ vừa thì chép vào, thứ không
  vừa thì đọc tại chỗ. Kết quả như nhau ở mọi cỡ, chỉ giờ chạy khác.

Kéo trọng số `ns` (104 KB với RNNoise-16k,
337 KB với NSNet-16k L) và `wake` (~100 KB) về RAM nội như luật "chỉ giữ thứ bị chạm mỗi khung" của TỔNG QUAN
thì cộng lên ~440–720 KB,
vượt phần còn cấp được; RAM nội để dành cho đệm DMA, trạng thái khung của `dsp_afe`, ngăn xếp và Wi-Fi.
PSRAM octal cũng đọc nhanh hơn flash QIO, nên chép lên là lợi hơn chạy thẳng qua mmap.

E9-T7 và E11-T15 đo độ trễ đỉnh một khung của `ns` và `wake` với trọng số ở PSRAM, **có Wi-Fi đang
chạy**. Vượt nhịp thì thu nhỏ mạng hoặc giảm nhịp chạy, ghi ADR; **không tự kéo model về RAM nội**. Nếu
RAM nội vẫn chật: giảm đệm Wi-Fi.

Mốc ngoài để so: chuỗi làm sạch của ESP-SR lấy 48,7–91,1 KB RAM nội (TỔNG QUAN §7). Bản ở đây float32
nên lớn hơn; đó là giá của mã đọc được và khớp Python từng phép tính.

### 6.6 PSRAM

Board B, profile `bench`, lúc đã nghe: sản phẩm với b0 ở `measurements/ram.md` §5, với b3 ở §4. Số của §4 lấy với tối
đa 301 lệnh rồi trừ phần mà tối đa 64 lệnh (§4.5.5) giữ lại; dòng `speaker` cộng số đo với số tính từ code.

| Khoản | PSRAM |
|---|---|
| Hàng đợi (§5.3), `q_clean` 2 s, `sb_stream` 512 KB (chỉ khi `NET_STREAM_ENABLE`, không có ở `prod`; 320 KB ở board C) | 603 KB đo |
| `net_mqtt`: ba vùng JSON 3 × 40 KB, hai ô bộ lệnh của `q_cmdset` 2 × ~43 KB | ~0,23 MB tính 🔬; đo 344 KB khi `command_set.schema.json` còn 301 mục |
| Outbox của esp-mqtt trên board C (`MQTT_OUTBOX_DATA_ON_EXTERNAL_MEMORY`, `sdkconfig.board_c`): một ảnh đang gửi, tới `IMAGE_OUTBOX_MAX_BYTES` 128 KB cộng một khúc | ảnh đầy đủ tới ~144 KB lúc gửi, tính 🔬 |
| Trang của board (§10.7), chỉ board có trang: trạng thái của `svc_web`, `web_state_t` giữ bản việc thu duy nhất của trang, đệm gửi 2 KB và vùng 4 KB cho `httpd`, việc thu ở `net_mqtt` và `q_plan` | ~74 KB tính 🔬 (E16-T43; `measurements/board_c.md` §4.19 đo bản trước) |
| Ảnh model chép vào PSRAM: chỉ bảng chuẩn hoá của `command_ctc`; mạng của nó đọc thẳng từ flash (ADR-0028) | ~1 KB; 3 370 KB khi còn chép (đo) |
| Tensor `command_ctc`, vùng chấm ctc (cây tiền tố tới 8 192 nút) | ~628 KB đo |
| `svc_listen`: vòng 512 bước log-mel và cao độ, hai bảng lexicon | ~383 KB, đo 502 KB với 301 lệnh |
| `speaker` (§3.17): tensor b0 2 135 KB hay b3 4 012 KB (đo), vòng PCM 512 bước 256 KB, hai ô xác minh 94 KB, đặc trưng 42 KB, `spk_fbank` 58 KB đo, chỗ chấm trên nhóm chuẩn 2 KB | ~2,5 MB với b0, ~4,4 MB với b3 |
| `pitch` (SwiftF0, §3.11): đồ thị, tensor và cột giữ | 246 632 B đo (`pitch.md` §7.2) |
| `vad_silero` (§3.10), chỉ khi bản dựng mang mạng: đồ thị chép từ ảnh, tensor, front | ~380 KB: đồ thị 354 992 B, tensor 21 964 B đo trên board C (`measurements/afe/vad.md` §11), front và đệm của `svc_listen` ~8 KB tính |
| `aec` (§3.5), chỉ khi có loa: phổ tham chiếu 8 × 257 phức, đệm, mỗi micro trọng số 8 × 257 phức và thống kê | ~56 KB một micro, ~75 KB hai micro, tính 🔬 |
| **Còn trống khi nghe** | 4 278 432 B đo với b0, 4 258 212 B khi Wi-Fi và MQTT đã nối (`ram.md` §5); 2 022 720 B với b3, Wi-Fi chưa nối (`ram.md` §4) |
| `detect` cạnh sản phẩm (§3.18) | đồ thị 2 825 888 B cộng 11 152 B lúc chạy: vừa với b0, không vừa với b3 (`ram.md` §5) |
| Ảnh của board C (§3.19): bộ đệm khung JPEG 384 KB cho khung đầy đủ, RGB888 512 × 384 589 824 B, đệm giải JPEG 64 KB, khúc gửi 16 KB, `sb_note` 97 KB của nhật ký, ngăn xếp `nhin_task`, `do_task` và `ghi_task` 26 KB; định vị §3.20: ngăn xếp `dong_task`, `vet_task` 6 KB, `sb_imu` 16 KB, `sb_trk` 24 KB, vùng làm việc `dsp_nav` 36 064 B (đo `sizeof`) | ~1,3 MB; board C một micro, b0, `detect`: với bộ đệm 320 KB còn 412 748 B ở bước `vision` (đo 10/11); với 512 KB còn 216 140 B ở bước ấy và 122 364 B lúc đứng yên sau Wi-Fi và MQTT (đo); với 384 KB và RGB 640 × 360 253 648 B lúc đứng yên, thấp nhất 84 260 B (đo); RGB 512 × 384 thêm 101 376 B |
| Chưa có trong firmware: `ns` | 187 KB (RNNoise-16k) tới 394 KB (NSNet-16k L), đo ở E9-T10 |
| Chưa có: đệm dựng câu của `noi_task`, 5 s × 16 kHz × 2 B | 160 KB |
| Chưa có: `synth` nếu là mạng | ≤ 1 MB + ~0,3 MB |
| Chưa có: vùng TLS của `prod` | ~50 KB |

**Trọng số `command_ctc` đọc thẳng từ flash** (ADR-0028) để tensor của b3 vừa PSRAM; bước mạng chậm đi bao nhiêu đo
trên board B 🔬 (b0 chậm 3,8% khi để ở flash, `measurements/latency.md` §25). Phần chưa có vẫn chưa chắc vừa phần còn
lại; khi tới lượt chúng, thứ tự gỡ là bỏ `speaker` khỏi ảnh của bản dựng không cần nó, rồi bỏ `sb_stream` (512 KB),
vốn không có ở `prod`. Board C đã đi nửa bước ấy: `sb_stream` của nó giữ 5 s ở hai kênh, kênh nhiều nhất của một micro,
tức 320 KB, để một lượt `detect` (~190 KB tạm, §3.19) còn chỗ cạnh trang board (§10.7). Mạng `vad` đi hết bước ấy trên
board C (chủ repo 14/12, §3.10): lúc nghỉ board C chỉ còn ~214 KB, một lần chụp xuống ~33 KB (`measurements/board_c.md`
§4.34), mạng cần ~360 KB, nên bản dựng mang `silero` tắt `NET_STREAM_ENABLE` (§4.5.8). Board C mất luồng tiếng về máy
tính (thu phiên qua luồng, đo `aec`); mẫu thu trên web không đi qua luồng (§3.19). Đo sau bước ấy (`board_c.md` §9): một lần
chụp còn ~8 KB, và ảnh đầy đủ có lúc không vào được outbox (thẻ giữ, `svc_outbox` gửi bù). Chủ repo giữ như vậy (14/12): board C
chủ yếu chạy âm thanh, sản phẩm về sau chạy trên S31 dư RAM; không gỡ thêm khoản nào.

**Không đủ PSRAM lúc dựng một mạng** thì esp-dl chỉ log rồi để tensor NULL, và lượt chạy đầu sẽ panic ngay trong `app_boot`. `EspdlNet::build` kiểm
mọi tensor vào, ra và trả `ESP_ERR_NO_MEM`: mạng ấy vắng mặt, board vẫn boot và vẫn nghe. `detect` với b3 là trường hợp đã biết (`ram.md` §5).

**PSRAM không miễn phí về băng thông.** Flash và PSRAM chung một bus MSPI và chung cache dữ liệu; repo
face attendance đo được suy luận chậm đi 16,6% khi nhân kia đẩy ~8,7 MB/s qua PSRAM, kể cả model có
vùng làm việc ở RAM nội. Luồng tiếng thô ba kênh là 96 KB/s — nhỏ — nhưng `command` đọc hơn 2 MB trọng
số mỗi khúc chạy dòng thì không, và `ns` NSNet-16k L đọc 337 KB trọng số mỗi khung, ~21 MB/s, gấp đôi mốc
ấy. Đo ở E9-T7 và E14-T6.

---
## 7. Mạng: Wi-Fi, MQTT, luồng tiếng, OTA

### 7.1 Luồng dữ liệu

```
┌──────────────────────────── BOARD B (ESP32-S3) ─────────────────────────────┐
│ 2 micro ─I2S RX─► thu ─► sach (dsp_afe + ns) ─► q_clean ─► nhan (wake, command) │
│                           │  s_afe_stats           │                q_dialog │
│                           │  sb_stream (khi mở)    ▼                         │
│                           │                      dieu ──q_speak──► noi ─I2S TX─► loa
│                           ▼                        │                         │
│                         gui ◄──q_event_up──────────┘                         │
│                           │ telemetry · event · heartbeat     luong ─ khung ─┐│
└───────────────────────────┼──────────────────────────────────────────────────┼┘
                            │ MQTT 1883 (bàn) / MQTTS 8883 (prod)   TCP, chỉ khi bật tay
                            ▼                                                  ▼
                  ┌──────────────────┐                             ┌──────────────────┐
                  │ EMQX (Docker)    │ ◄──── down/cmd, commands ── │ host/            │
                  │ deploy/          │ ───── up/* ───────────────► │ live · score ·   │
                  └──────────────────┘                             │ session · stream │
                                                                   └──────────────────┘
```

### 7.2 Wi-Fi

| Mục | Chốt | Vì sao |
|---|---|---|
| Chế độ | station; thêm Wi-Fi riêng (AP cùng station) chỉ lúc cài, ở board có trang (§10.7) | máy nối vào mạng có sẵn; Wi-Fi riêng chỉ để người dùng chọn mạng ấy |
| Cấp thông tin | `dev`/`bench`: console qua CH340 (`wifi set`), gọi bằng `make wifi` (`srhost.wifi`): mặc định mạng Windows đang dùng và khoá Windows đã lưu cho mạng ấy, khoá hỏi không hiện chữ; mạng mà bản quét Wi-Fi của Windows chỉ thấy ở 5 hay 6 GHz bị từ chối trước khi chạm board, vì ESP32-S3 chỉ có sóng 2,4 GHz, và không làm mặc định; xong thì trỏ `device/mqtt_uri` và `device/stream_host` về địa chỉ của máy tính trên mạng ấy. Khoá không ra màn hình, file hay log. Sản phẩm: trang của board qua Wi-Fi riêng (§10.7, E16-T26); `espressif/network_provisioning` không dùng vì nó cần app riêng trên điện thoại | không dùng BLE: bật Bluetooth tốn RAM nội mà §6.5 không còn. Đổi mạng là đổi cả địa chỉ của broker và máy nhận luồng, nên một lệnh làm cả hai |
| Máy tính đổi địa chỉ | `make wifi-point` (`srhost.wifi --point`): giữ mạng board đã lưu, khởi động lại tới khi board có địa chỉ, trỏ `device/mqtt_uri` và `device/stream_host` về địa chỉ của máy tính trên mạng ấy, rồi chờ phiên MQTT lên; broker chưa chạy thì dựng lên trước bằng `make broker-up`. Cùng lúc nó đổi máy trong `BOARD_API_URL` của `deploy/.env` sang địa chỉ ấy (giữ scheme, cổng, đường dẫn) và dựng lại `api` nếu đang chạy, vì board tải bản cập nhật qua địa chỉ này (§10.10); `make wifi` cũng vậy. Không hỏi tên mạng hay khoá, không đụng `wifi/ssid`, `wifi/pass`. Máy tính không có địa chỉ trên mạng của board thì dừng và nói hai bên đang ở mạng nào | hotspot `esp` đổi dải địa chỉ giữa các ngày, máy tính vẫn là .251; board giữ địa chỉ cũ trong NVS, gọi nhầm broker và `session down` mãi. `make wifi` hỏi lại khoá không cần thiết |
| Wi-Fi riêng | `esp-sr-<4 ký tự cuối của mã board>`, mở, kênh 1 tới khi station nối, tối đa `NET_WIFI_AP_STATIONS` (2) máy, `192.168.4.1/24`, DHCP mang option 114 trỏ `http://192.168.4.1/` (RFC 8910); bật khi lúc boot chưa có `wifi/ssid`, hay station không có địa chỉ `NET_WIFI_SETUP_AFTER_S` (300 s) liền; tắt `NET_WIFI_AP_LINGER_S` (60 s) sau khi station có địa chỉ; trong lúc ấy station vẫn nối lại mạng đã lưu | mở để người dùng không phải gõ gì trước khi thấy trang; nó chỉ sống lúc cài, mật khẩu Wi-Fi nhà đi qua nó một lần, rủi ro chấp nhận như mọi trang cài kiểu này; OWE ("Enhanced Open", mở mà mã hoá) thì IDF không có ở SoftAP (`esp_wifi_types_generic.h`). 300 s dài hơn một lần router khởi động lại, nên board chỉ phát Wi-Fi riêng khi mạng nhà đổi hay mất lâu; 60 s để trang kịp báo địa chỉ mới và lấy link nhận máy trước khi điện thoại về Wi-Fi nhà |
| Tên trong mạng | `esp-sr-<4 ký tự cuối của mã board>.local` qua mDNS (`espressif/mdns`, khởi trong `net_wifi_enable_setup`, chỉ ở board có trang; task và bộ nhớ của nó ở PSRAM, `.bss` 2 KB ở RAM nội vì đưa sang PSRAM thì firmware treo lúc khởi mDNS, đo 05/12), trả lời ở mạng nhà lẫn ở Wi-Fi riêng; không quảng bá dịch vụ nào, chỉ tên | người dùng không biết IP (chủ repo 05/12) mà nhớ được tên in trên nhãn, đúng tên Wi-Fi riêng; lối chính vẫn là nút của hệ web (§10.7) vì Android không chắc hiểu `.local` |
| Đổi mạng | thử trước, lưu sau: `net_task` nạp mạng trang chọn vào station, chờ địa chỉ tới `NET_WIFI_TRY_S` (20 s); có thì mạng ấy lên đầu danh sách mạng đã nhớ; không thì nạp lại mạng đang có và báo `WRONG_PASSWORD` (bắt tay hỏng), `NO_NETWORK` (không thấy mạng) hay `TIMEOUT`. `JOIN` một mạng đã nhớ không kèm mật khẩu dùng mật khẩu đã lưu. Quét trả tới 16 mạng có tên, mỗi tên một lần với tín hiệu mạnh nhất, mạnh trước | gõ sai mật khẩu không làm board mất mạng đang chạy; board đặt xa không ai cầm cáp |
| Nhớ mạng | như điện thoại (chủ repo 05/12): tới `STORAGE_WIFI_KNOWN_MAX` (5) mạng ở `wifi/known`, mới nhất trước; `wifi/ssid`, `wifi/pass` luôn là mạng đầu. Station nối mạng đầu; một mạng hỏng hai lần liền (bắt tay hỏng hay không thấy) thì sang mạng kế, xoay vòng, lùi dần 1 → 30 s như mục Nối lại. Mạng nào nối được thì lên đầu, `net_task` ghi lại danh sách khi thứ tự đổi. `FORGET` bỏ một mạng; bỏ mạng đang nối thì board rời mạng ấy sang mạng kế, hết mạng thì Wi-Fi riêng bật ngay | board mang sang nhà khác, hay nhà có hai router, vẫn tự vào mạng đã biết; `ssid`, `pass` giữ chỗ cũ nên console, app cứu hộ và firmware cũ vẫn đọc được mạng chính |
| Đổi mạng từ xa | `WIFI_JOIN` của `down/cmd` (chủ board và quản trị trên hệ web, §10.6) thử như trang chọn, nhưng chỉ giữ mạng mới khi **nối lại được broker** trong `NET_WIFI_REMOTE_KEEP_S` (60 s): có địa chỉ mà không tới broker thì nạp lại mạng cũ và báo `NO_SERVER`; `WIFI_FORGET` từ xa không quên mạng đang nối (`REFUSED`); kết quả về `up/wifi` khi board nối lại | người đổi từ xa không đứng cạnh board để sửa: một mạng có IP mà không ra Internet sẽ làm mất board nếu chỉ kiểm địa chỉ |
| Nối lại | lùi dần 1 → 30 s, **không bỏ cuộc** | máy đặt trong phòng phải tự về khi router khởi động lại |
| Tiết kiệm điện | `WIFI_PS_MIN_MODEM` mặc định; `WIFI_PS_NONE` khi luồng tiếng mở | luồng tiếng cần thông lượng đều; số liệu thì không |
| Nhiễu nguồn | đo nền ồn của micro khi Wi-Fi phát và khi tắt (E2-T4) | cụm phát của Wi-Fi làm gợn nguồn; micro số chịu tốt hơn micro analog nhưng vẫn phải đo |

### 7.3 MQTT

Topic, QoS, retained và schema khai ở `contracts/mqtt_topics.yaml`; bảng dưới là bản đọc cho người.

| Topic | Chiều | QoS | Retained | Schema | Nhịp |
|---|---|---|---|---|---|
| `sr/{deviceId}/up/status` | lên | 1 | có | `status` | lúc nối; LWT `offline` |
| `sr/{deviceId}/up/hardware` | lên | 1 | có | `hardware` | lúc nối, sau `status`: linh kiện, chân, driver lên được không (§10.6) |
| `sr/{deviceId}/up/heartbeat` | lên | 0 | không | `heartbeat` | 30 s |
| `sr/{deviceId}/up/telemetry` | lên | 0 | không | `telemetry` | 1 s, mỗi bản 10 mẫu 100 ms |
| `sr/{deviceId}/up/event` | lên | 1 | không | `event` | khi có: thức, lệnh, từ chối, lỗi |
| `sr/{deviceId}/down/cmd` | xuống | 1 | không | `device_cmd` | khi cần: `SET_CONFIG`, `SET_STREAM`, `SPEAK`, `CALIBRATE`, `REBOOT`, `SPEAKER_ENROL`, `SPEAKER_ENROL_CANCEL`, `CAPTURE`, `START_ACTIVITY` (§3.22), `WIFI_SCAN`, `WIFI_JOIN`, `WIFI_FORGET` (§10.6); `SET_TIME` khi board `ONLINE` và mỗi `clock.window_s` (§3.19) |
| `sr/{deviceId}/up/wifi` | lên | 1 | **có** | `wifi_state` | lúc nối, khi mạng đổi, sau mỗi lần quét và mỗi lệnh Wi-Fi từ xa (§10.6); chỉ board có trang |
| `sr/{deviceId}/down/sample_plan` | xuống | 1 | **có** | `sample_plan` | khi việc thu của board đổi (§10.7) |
| `sr/{deviceId}/down/sample_result` | xuống | 1 | không | `sample_result` | khi một mẫu `BOARD` được kiểm, được duyệt hay không giữ được (§10.7) |
| `sr/{deviceId}/down/commands` | xuống | 1 | **có** | `command_set` | khi đổi bộ lệnh; retained nên máy nối lại là có bản mới nhất |
| `sr/{deviceId}/down/activities` | xuống | 1 | **có** | `activity_set` | khi gửi bộ việc, và khi câu giọng của nó vừa đủ (§10.17) |
| `sr/{deviceId}/down/enrol` | xuống | 1 | **có** | `enrol_text` | khi đoạn văn đăng ký giọng đổi, và mỗi khi board báo `ONLINE` (§10.18) |
| `sr/{deviceId}/up/clip_ask` | lên | 1 | không | `clip_ask` | khi thẻ còn thiếu một câu giọng, mỗi lần một khúc (§3.22) |
| `sr/{deviceId}/down/clip` | xuống | 1 | không | nhị phân, `contracts/vision.yaml` | trả lời `up/clip_ask`: một khúc của câu ấy, `seq` là mã của nó |
| `sr/{deviceId}/down/speakers` | xuống | 1 | **có** | `speaker_set` | khi đổi danh sách người nói (§3.17) |
| `sr/{deviceId}/up/speakers` | lên | 1 | **có** | `speaker_roster` | lúc nối và sau mỗi thay đổi của danh sách hay của một lần đăng ký |
| `sr/{deviceId}/up/voice` | lên | 1 | không | `voice` | khi cờ `speaker/server` bật: một lần mỗi lệnh `command` nhận (§3.17) |
| `sr/{deviceId}/up/image` | lên | 1 | không | nhị phân, `contracts/vision.yaml` | mỗi lần chụp, theo khúc (§3.19) |
| `sr/{deviceId}/up/detections` | lên | 1 | không | `detections` | mỗi lần chụp |
| `sr/{deviceId}/up/sensors` | lên | 0 | không | `sensors` | khi đổi, mỗi 10 s lúc đứng, mỗi `nav.report_moving_s` lúc đi (§3.20) |
| `sr/{deviceId}/up/note` | lên | 1 | không | nhị phân, `contracts/vision.yaml` | mỗi lần "ghi nhật ký": lời ghi chú `.WAV` theo khúc (§3.19) |
| `sr/{deviceId}/up/file` | lên | 1 | không | nhị phân, `contracts/vision.yaml` | file đã đóng trên thẻ, theo khúc: vết đi `TRK`, nhật ký thô `NAV` (§3.20) |
| `sr/{deviceId}/up/record` | lên | 1 | không | `record` | mỗi lần chụp, sau ảnh và lời ghi chú; bản gửi bù mang `late` (§3.19) |
| `sr/{deviceId}/down/ack` | xuống | 1 | không | `ack` | server đã lưu đủ một lần chụp, hay một file khi có `kind` và `fileSeq`; board xoá dấu chờ của nó (§3.19, §3.20) |
| `sr/{deviceId}/down/ota` | xuống | 1 | không | `ota_manifest` | E13 |
| `sr/{deviceId}/up/claim` | lên | 1 | không | `claim_ask` | khi trang của board chưa có mật khẩu cài đặt tới bước Liên kết tài khoản, hay người dùng bấm thử lại (§10.6, §10.7) |
| `sr/{deviceId}/down/ticket` | xuống | 1 | không | `board_ticket` | vé broker riêng của board: `api` gửi khi board được nhận, khi một board đã nhận nối vào mà chưa có vé dùng được, và khi vé còn dưới `BOARD_TICKET_RENEW_DAYS` ngày (§10.6) |
| `sr/{deviceId}/down/claim` | xuống | 1 | không | `claim_offer` | trả lời `up/claim`: link nhận máy dùng một lần và hạn của nó, hay "đã có chủ" |
| `sr/{deviceId}/up/recorder` | lên | 1 | không | `recorder_ask` | khi chủ board thêm, sửa hay xoá một người dùng ở Cài đặt của trang board (§10.7) |
| `sr/{deviceId}/down/recorder` | xuống | 1 | không | `recorder_answer` | trả lời `up/recorder`: đã thêm kèm mã người nói, đã sửa, đã xoá, board đủ người, không có người ấy, board chưa có chủ, hay bị từ chối |

| Payload | Nội dung | Cỡ ước |
|---|---|---|
| `status` | `state`, phiên bản firmware `fw`, `chip` (tên target của IDF, `CONFIG_IDF_TARGET`: `esp32s3`, `esp32s31`), `board`, phiên bản ảnh model `models`, phiên bản ảnh thị giác `vision` (`vis-<crc32 header>`, §3.18) khi khe `vision_0` có ảnh, kết quả lần OTA cuối `lastOtaResult` (NVS `sys/last_ota_result`, §7.6); app cứu hộ báo cùng khuôn với `fw` là `recovery-<phiên bản>` | ~160 B |
| `heartbeat` | uptime, heap nội và PSRAM còn / thấp nhất, `frames_dropped`, `clean_dropped`, `events_dropped`, điểm cao nhất `q_clean`, điểm cao nhất vùng nhớ JSON của `net_mqtt` (`FREERTOS.md` 6.3), tải từng nhân ở mọi profile, nhiệt độ chip từ cảm biến trong ESP32-S3, lý do khởi động lại lần trước, số lần đọc I2S lỗi, RSSI, phiên bản firmware, `chip` như `status`, `board`, phiên bản ảnh model `models` và ảnh thị giác `vision`; ở board có khe thẻ, khối `sd` (§3.19): thẻ có gắn không, dung lượng và chỗ trống (MiB), số mục chờ gửi, số mục đã dọn và số lần ghi thẻ hỏng từ lúc khởi động | ~560 B |
| `telemetry` | 10 × {hướng, độ tin, cờ tiếng nói, mức, gain}, trạng thái hội thoại | ~350 B |
| `sensors` | `gps` (có `hdopE1`, `fixQuality` khi `GGA` mang chúng, `mode` khi `RMC` mang nó), `ir`, và `motion`, `adc` khi thiết bị ấy chạy; thiết bị hỏng lúc boot thì vắng khối của nó; `utcMs` khi board đã có giờ GPS | ~310 B |
| `event` | loại, `seq` khung, điểm, lệnh, khoảng cách với lệnh thứ hai, lý do từ chối; khi kiểm người nói, `speakerPermille`, `speakerId`, lúc đăng ký `enrolCount`; khi đổi bộ lệnh hỏng, `ERROR` với `COMMANDS_INVALID` (kèm `commandId` của dòng `lang_vi` không đọc được), `COMMANDS_REFUSED` hay `COMMANDS_NOT_SAVED`; khi đổi danh sách người nói hỏng, `ERROR` mã `SPEAKERS_*` hay `SPEAKER_UNKNOWN` (§3.17) | ~180 B |
| `speaker_roster` | `version`, `check`, tới 8 × {`id`, `name`, có mẫu giọng}, người đang đăng ký và số lệnh đã thu | ~600 B |

Tổng ở chế độ thường: ~350 B/s telemetry + ~13 B/s heartbeat + sự kiện thưa → **dưới 1 KB/s**, đạt
TỔNG QUAN V5.7.4, **không gửi tiếng**. Khi đường máy chủ của §3.17 bật, mỗi lệnh được nhận gửi thêm một lần cửa sổ
lệnh, ≤ 120 KB, trên `up/voice`; topic ấy vào `contracts/mqtt_topics.yaml` ở E13-T12.

Callback của esp-mqtt chỉ phân tích payload rồi bỏ vào `q_cmd`, `q_cmdset` hoặc `q_spkset` (§5.3); không làm việc
dài, không ghi flash trong callback.

`SET_CONFIG` nhận năm khoá, từ máy chủ (`make settings DEVICE=<deviceId> KEY=<khoá> VALUE=<số>`, mật khẩu cài đặt từ
`api`) hay từ trang của board (§10.7), cùng một đường: `afe/ns_engine` (0 là sàn, 1 là mạng đã dựng, §3.9; `sach_task`
đổi bản ở khung sau), `afe/vad_engine` (0 là cờ GMM, 1 là mạng `vad` đã dựng, §3.10; `nhan_task` đổi ở bước sau, bản
dựng không có mạng từ chối 1), `web/pin` (0…999999), `kws/wake_th` (‰, `APP_WAKE_MIN_PERMILLE`…`APP_WAKE_MAX_PERMILLE`, `nhan_task`
dùng từ bước sau) và `speak/volume` (%, `APP_VOLUME_MIN_PERCENT`…100, `noi_task` dùng từ khối sau). `dieu_task` báo khối
liên quan, báo `svc_web` giá trị mới, và đưa giá trị qua `q_config` cho `net_task` ghi NVS (§5.2). Khoá khác hay giá trị
ngoài khoảng ra `ERROR CONFIG_REFUSED`; `q_config` đầy hay NVS không nhận thì `ERROR CONFIG_NOT_SAVED` và giá trị vẫn
dùng tới lần khởi động sau. Các khoá còn lại của §6.2 tới ở E13-T7.

**Gửi lại tin QoS 1.** esp-mqtt gửi lại tin chưa được xác nhận sau `session.message_retransmit_timeout`, mặc định của thư viện là 1 s. Chuỗi nghe (ưu tiên 10) giành CPU của `mqtt_task` (ưu tiên 5) ~1,1 s sau mỗi lượt `detect`, tới 3 s ở mức tồi nhất (`q_clean` của board C, §5.3), nên xác nhận đến muộn và `detections`, `event` hay khúc ảnh đi hai lần (đo 09/11: 3 bản trùng trong 5 lượt). `NET_MQTT_RETRANSMIT_MS` đặt 5 000 ms, trên 3 s ấy và dưới 30 s hết hạn của outbox. Máy nhận vẫn phải chịu được bản trùng (§7.7): gửi lại lúc nối lại là việc bình thường.

### 7.4 Luồng tiếng TCP

Chỉ để **thu dữ liệu và gỡ lỗi**. Tắt mặc định, không có trong `prod` (§4.5.8).

| Mục | Chốt |
|---|---|
| Ai nối ai | **board là khách**, nối tới `device/stream_host:stream_port` hoặc địa chỉ trong `SET_STREAM` — board không mở cổng nghe nào |
| Khung | theo `contracts/stream/frame.yaml`: đầu 24 B (`magic 'SRST'`, `version` u16, `mode` u16, `t_us` u64, `seq` u32, `channels` u8, `format` u8, `samples` u16 — mọi trường nằm đúng biên tự nhiên của nó) rồi PCM `int16` xen kẽ |
| Nghẽn | `sach_task` ghi `sb_stream` với timeout 0; thiếu chỗ thì bỏ cả khung; `seq` cho `host` biết chỗ hở và ghi nó vào file json đi kèm WAV |
| Mở, đóng | `SET_STREAM` qua MQTT (E13-T7) mang `mode`, máy nhận và thời lượng; ở `dev`/`bench` thêm lệnh console `stream <mode> [giây]` nhắm `device/stream_host:stream_port`. Tự tắt sau `SVC_REPORT_STREAM_MAX_S` (mặc định 600 s, §7.5) trừ khi được mở lại |
| Nối lại | `luong_task` giữ khung trong `sb_stream` khi mất kết nối và nối lại mỗi giây; khung không kịp vào `sb_stream` thành chỗ hở `seq` ở `host`, đếm ở `streamDropped` của `heartbeat` |

| `mode` | Kênh | Băng thông |
|---|---|---|
| 0 | tắt | 0 |
| 1 | khung sạch, một kênh | 32 KB/s |
| 2 | thô `ch0 ch1` | 64 KB/s |
| 3 | thô `ch0 ch1 ref` | 96 KB/s |
| 4 | thô `ch0 ch1 ref` + sạch | 128 KB/s |
| 5 | thô `ch0 ch1` + sạch | 96 KB/s |
| 6 | thô `ch0 ch1` + `seat0 seat1` | 128 KB/s |
| 7 | thô `ch0 ch1` + `seat0`…`seat2` | 160 KB/s |
| 8 | thô `ch0 ch1` + `seat0`…`seat3` | 192 KB/s |
| 9 | thô `mic` | 32 KB/s |
| 10 | thô `mic` + sạch | 64 KB/s |
| 11 | thô `mic ref` | 64 KB/s |

`mode` 9 và 10 là `mode` 2 và 5 của board một micro (§2.3), `mode` 11 là `mode` 3 của nó. Mode có `ch0 ch1` chỉ mở khi có hai micro, mode có `mic` chỉ
mở khi có một, và mode có `ref` chỉ mở khi có loa. `host` ghi `mic.wav`, và mọi chỗ đọc phiên chạy chuỗi `"M"` trên nó.

`mode` 6–8 là lối ra theo ghế của `bss` (§3.8), một kênh cho mỗi số ghế tới `seats_max`, chỉ `test_apps/bss_live` mở.
Kênh `seat<n>` là trộn trần sau `balance` nhân cổng của số n rồi tổng hợp; số không có ghế ở lần dò gần nhất thì im.
`ns`, nếu bật, chạy một lần trên trộn trần trước cổng (`mean`), hoặc riêng trên từng kênh sau cổng như chuỗi sản phẩm
(`each`): sau cổng, `ns` thấy cả quãng ghế mình bị dìm và hạ ước lượng sàn nhiễu theo.

`mode` 5 là `mode` 4 cho board không có loa: không có `ref` thì `mode` 4 không mở được, mà so vào với ra
trên cùng một bước (E5-T11, rồi từng module của E7–E9) cần cả hai trong một khung.

`test_apps/capture` chạy `mode` 3 — `mode` 2 trên board chưa lắp loa như board B, vì không có `ref` — và
không có gì khác trong chuỗi, để bản thu cho dữ liệu huấn luyện không phụ thuộc phiên bản `dsp_afe` nào. Nó
tự mở luồng ngay khi có Wi-Fi, trong `CAPTURE_DURATION_S` (mặc định 31 phút), tới `device/stream_host:stream_port`.
Với `CAPTURE_RADIO_OFF_S` khác 0 (bộ cấu hình `sdkconfig.radio_off`, nạp bằng `make capture-radio-off-flash`), nó thu
đúng bấy nhiêu giây vào `sb_stream` ở PSRAM khi radio **chưa bật**, rồi mới vào Wi-Fi và gửi lại phần đã thu: đó là
phiên nền ồn "Wi-Fi tắt" của E2-T4, cùng khuôn và cùng đường chấm với phiên thường. 60 s `mode 2` chiếm ~3,9 MB PSRAM.

### 7.5 Bảo mật và riêng tư

| Hạng mục | Cách làm |
|---|---|
| Board ↔ broker | bàn thử `mqtt://` trong LAN **có mật khẩu** (§4.7); `prod` chỉ nhận `mqtts://` (`NET_MQTT_REQUIRE_TLS`), cert CA nhúng trong firmware; username là `deviceId`, mật khẩu là vé riêng của board ở NVS `device/mqtt_pass`, board chưa có vé xin bằng mã lô nhúng lúc build (§10.6, Tài khoản board) |
| Bí mật trên máy | NVS; `prod` mã hoá NVS. `sdkconfig.secrets` gitignore |
| Tiếng người | **không rời máy** ở chế độ thường, trừ cửa sổ của lệnh đã nhận gửi trên `up/voice` khi cờ NVS `speaker/server` bật (§3.17, tắt mặc định); luồng tiếng chỉ mở bằng lệnh có chủ đích, **LED sáng suốt lúc mở**, tự tắt sau 10 phút nếu không gia hạn; `prod` không biên dịch luồng tiếng |
| Bản thu để huấn luyện | theo §1.4: phiếu đồng ý, mã người nói, lưu ngoài repo, xoá được |
| Ảnh | chỉ tạo khi có lệnh chụp, nhận diện hay ghi nhật ký; đèn sáng trong lúc chụp và lúc ghi lời ghi chú; host lưu ở data root, không vào git; ảnh trên thẻ không mã hoá |
| Console | Kconfig tắt ở `prod`, vì console ghi được mọi khoá NVS |
| ACL broker | mỗi `deviceId` chỉ ghi `sr/{chính nó}/up/#` và đọc `sr/{chính nó}/down/#` |

### 7.6 OTA — E13

**Cập nhật qua app cứu hộ** (ADR-0050). App không ghi được khe nó đang chạy, và bảng chỉ có một khe app, nên bản dựng
có OTA mang thêm khe `factory` với app cứu hộ `firmware/recovery/`. App cứu hộ chỉ có Wi-Fi, `net_mqtt`, `net_ota` và
`sys_storage`; không model, không chuỗi nghe. Nó nối broker bằng tài khoản của máy, báo `up/status` với `fw` là
`recovery-<phiên bản>`, và nhận `down/ota` khi đang chờ: firmware mới hỏng thì host vẫn gửi được bản sửa.

**App cứu hộ tự gỡ khi mạng cũ không còn** (chủ repo 18/12: "phải làm cái đó trước để vá lỗ hổng này, 5 phút thôi, cả 2 board").
Board kẹt ở app cứu hộ với khe ghi dở thì chỉ còn đường tải xong, nên app cứu hộ phải tự tìm được mạng: nó chạy `net_wifi_tend`
trong mọi lần chờ, nên xoay vòng các mạng đã nhớ như firmware sản phẩm (§7.2), và nối không được mạng nào suốt
`NET_WIFI_SETUP_AFTER_S` (300 s), hay không nhớ mạng nào, thì phát Wi-Fi riêng mở cùng tên với trang của board (`esp-sr-` và bốn
ký tự cuối của mã). Trên đó chỉ có một trang nhỏ ở địa chỉ của Wi-Fi riêng, và DNS của Wi-Fi riêng trả mọi tên về địa chỉ ấy như ở trang của board
(`net_wifi/captive_dns.h`), nên điện thoại nối vào là trang tự mở: các mạng quét được, ô mật khẩu, và PIN cài đặt khi
board đã có PIN, sai 5 lần thì khoá 5 phút như trang của board (§10.7). Trang không đọc, không đổi gì khác. Nối được thì mạng ấy
lên đầu danh sách đã nhớ, Wi-Fi riêng tắt sau `NET_WIFI_AP_LINGER_S`, và lần tải tiếp tục ở lần thử kế. Máy chủ HTTP chỉ chạy
lúc Wi-Fi riêng bật, nên lúc board đã vào mạng thì từ mạng LAN không ai mở được trang ấy. Trang và Wi-Fi riêng làm app cứu hộ
nặng thêm; nó vẫn phải vừa khe `factory` 1 MiB sau khi ký (`measurements/board_c.md`). App cứu hộ chỉ nạp qua USB, nên mỗi board
nhận bản này một lần bằng cáp.

1. Firmware sản phẩm nhận `down/ota` theo schema `ota_manifest` (hàng `q_ota`, §5.3). `net_task` ghi yêu cầu vào NVS `ota`
   (§6.2): `kind`, URL, sha256, cỡ, phiên bản; ghi yêu cầu cũng xoá `sys/last_ota_result` về `NONE`, nên kết quả board
   báo luôn nói về yêu cầu gần nhất (§10.10). Rồi nó xoá `otadata`, nên bootloader khởi động `factory`, và khởi động lại.
   `esp_ota_set_boot_partition` cũng xoá đúng như thế, nhưng trước đó kiểm lại chữ ký RSA-3072 của app cứu hộ, cần hơn
   4 KB ngăn xếp RAM nội (§5.2). Bỏ phép kiểm ấy không mở thêm đường nào: app cứu hộ chỉ nạp qua USB, và bootloader kiểm
   hash của ảnh ở mỗi lần khởi động, hỏng thì khởi động `ota_0`, còn lần cập nhật ấy hết hạn chờ ở host.
2. App cứu hộ đọc yêu cầu và nối Wi-Fi bằng `wifi/` của NVS. Nó tải ảnh qua `net_ota` vào khe của `kind`: `FIRMWARE` là
   `ota_0`, `MODELS` là `models_0`, `VISION` là `vision_0` (header ghi sau cùng, dưới đây). Ghi theo từng khúc lúc tải; mọi lần ghi flash đi qua `sys_storage` (CLAUDE.md §4.1).
   Nó chỉ xoá khe khi máy chủ đã trả 200 với đúng cỡ của yêu cầu, nên lần nối hỏng hay link sai để khe nguyên.
   Lúc app cứu hộ chạy không gì đọc hai khe ấy, nên không cần dừng chuỗi nghe hay giương `OTA_RUNNING`.
3. sha256 và cỡ phải khớp yêu cầu. Ảnh app còn phải đúng chữ ký: bản dựng ký ảnh app bằng RSA-3072 kiểu Secure Boot V2,
   chưa đốt eFuse. Chữ ký được kiểm lúc cập nhật: `esp_ota_end` và `esp_image_verify` của app cứu hộ kiểm ảnh mới bằng
   khoá công khai trong chữ ký của chính app cứu hộ, nên app cứu hộ ký cùng khoá. Bootloader không kiểm lúc khởi động:
   kiểu RSA chỉ có phép kiểm ấy khi bật Secure Boot phần cứng, nên ảnh nạp qua USB vẫn chạy. Khoá riêng nằm ngoài repo;
   `sdkconfig.secrets` bật `SECURE_BOOT_BUILD_SIGNED_BINARIES` và trỏ tới khoá, bản dựng không có file ấy ra ảnh không ký.
4. Khớp thì app cứu hộ ghi `sys/last_ota_result` là `OK` và đặt khởi động về `ota_0`. Yêu cầu `FIRMWARE` còn giữ tới khi
   firmware sản phẩm xác nhận (bước 5); yêu cầu `MODELS` xoá ngay. Hỏng thì app cứu hộ ghi kết quả của lần thử và tách hai loại:
   - **Lỗi nội dung:** sha256 hay cỡ sai, ảnh app sai chữ ký, ghi flash hỏng, máy chủ trả 4xx (`REFUSED`: link sai hay hết
     hạn). Thử lại tới `NET_OTA_RETRIES` lần, cách nhau `NET_OTA_RETRY_S` giây; vẫn hỏng thì xoá yêu cầu, khởi động về
     `ota_0` nếu firmware ở đó còn đúng, không thì ở lại chờ `down/ota` mới.
   - **Lỗi mạng:** Wi-Fi không lên (`NO_LINK`), không nối được, đứt giữa chừng, máy chủ trả 5xx (`FETCH_FAILED`). Ảnh trên
     máy chủ vẫn đúng. Không khe nào ghi dở thì sau `NET_OTA_RETRIES` lần app cứu hộ xoá yêu cầu và trả máy về `ota_0` với
     firmware và model cũ còn nguyên, máy chủ mời lại sau (§10.10). Có khe ghi dở (NVS `ota/partial`, §6.2: đặt trước khi xoá
     khe, nên còn qua mất điện) thì không còn gì để quay về, nên nó thử mãi, giãn cách từ `NET_OTA_RETRY_S` gấp đôi mỗi lần
     tới `NET_OTA_RETRY_MAX_S`, cho tới khi mạng về.
   Giữa hai lần thử app cứu hộ vẫn nhận `down/ota`: yêu cầu mới thay yêu cầu đang thử, như khi máy chủ mời lại bằng link mới.
   App cứu hộ báo lại `up/status` sau mỗi lần thử, với kết quả của lần ấy ở `lastOtaResult`, và mỗi `NET_OTA_PROGRESS_PCT`
   (10) phần trăm ảnh đã ghi, ở `otaProgressPct` (chủ repo 07/12): máy chủ thấy board tải tới đâu và lần thử hỏng vì gì ngay
   lúc ấy, không đợi board nối lại.
5. **Rollback:** firmware mới khởi động ở trạng thái chờ xác nhận. `main/app_ota.c` chỉ xác nhận khi Wi-Fi và MQTT nối
   được, ảnh model nạp xong và máy đã chạy `CONFIG_APP_OTA_SETTLE_S` giây (mặc định 30, như `OTA_SETTLE_MS` của face
   attendance), rồi xoá yêu cầu. Bản sập vài giây sau khi có mạng vì thế vẫn quay về: 0.1.17 tự xác nhận lúc ~8 s rồi sập lặp ở
   bản GPS đầu tiên (`measurements/board_c.md` §4.34). Chưa xác nhận mà khởi động lại thì bootloader quay về `factory`.
   App cứu hộ thấy `ota_0` bị bỏ thì ghi kết quả `ROLLED_BACK` trước khi nối MQTT, nên `up/status` của nó mang kết quả
   ấy, rồi xoá yêu cầu và chờ `down/ota` mới. Hết
   `NET_OTA_APP_RETRY_S` giây (mặc định 300) mà không có `down/ota`, nó khởi động lại `ota_0` nếu ảnh ở đó còn đúng.
   Firmware chỉ thiếu mạng lúc khởi động (Wi-Fi mất, board mới nạp USB chưa có Wi-Fi) thì tự lành và xác nhận khi có
   mạng. Firmware hỏng thật thì lặp chậm, mỗi vòng app cứu hộ lại nhận `down/ota` trong chừng ấy giây. Ở mỗi lần khởi
   động lại khi firmware còn chưa xác nhận, máy mất chừng ấy giây không nghe lệnh. Lần khởi động lại do bật nguồn hay nút
   reset (`esp_reset_reason` là `POWERON` hay `EXT`) không phải lỗi của firmware: app cứu hộ khởi động lại `ota_0` ngay,
   không ghi `ROLLED_BACK`, không xoá yêu cầu.
6. Ảnh model ghi đè `models_0` không có bản cũ để quay về. Khe ghi dở mà mạng hỏng thì app cứu hộ thử mãi như bước 4;
   hỏng vì nội dung thì máy chạy thiếu model, vì `ai_engine_load` kiểm sha256 từng mục và không nạp ảnh ghi dở, tới khi
   cập nhật lại thành công.

**Mất điện, mất mạng (chủ repo 04/12).** Face attendance có hai khe firmware và hai khe model nên máy vẫn chạy bản cũ lúc tải;
bảng S3 không đủ chỗ (ADR-0050, ADR-0051), nên app cứu hộ gánh việc ấy. Mất điện ở bước nào thì bật lại vẫn vào app cứu hộ,
vì `otadata` đã xoá ở bước 1, và yêu cầu còn ở NVS nên nó tải lại từ đầu; mất điện lúc firmware mới chạy thử thì nó thử lại
ngay (bước 5); mất mạng như bước 4. `api` suy trạng thái từng board như face (§10.10): đang cập nhật khi board báo
`recovery-<phiên bản>`, bị ngắt giữa chừng khi board quay về bản cũ sau lời mời mà không có kết quả mới, lỗi kèm lý do theo
`lastOtaResult`, bị quay về khi `ROLLED_BACK`; board nằm ở app cứu hộ quá hạn thì `api` mời lại bằng link mới (E16-T19).
Board đang cập nhật mà offline (đã nhận lời mời, vì lời mời chỉ tới board online) thì web nói board đang ở app cứu hộ mà mất
kết nối, kèm số phút từ lúc rớt; board ở app cứu hộ quá `OTA_STUCK_MINUTES` (30) thì là kẹt, và kỹ thuật nhận việc
`UPDATE_FAILED` với lý do cuối (chủ repo 07/12).

URL `https://` tải qua TLS, `http://` tải thường; ảnh app đằng nào cũng phải đúng chữ ký. `make ota DEVICE=<deviceId>
BIN=<file>` của `host` phục vụ file và gửi `down/ota`, rồi in `up/status` sau lần khởi động mới.

App cứu hộ phải vừa khe `factory` 1 MiB kể cả phần đệm tới mốc 64 KiB và 4 KiB chữ ký của ảnh ký, nên nó dựng gọn: `-Os`,
assert im lặng, không SoftAP, log từ `WARN`, không IPv6. Bộ cert đủ của IDF giữ nguyên để URL `https://` nào cũng tin được.
`make recovery` dựng lại `sdkconfig` khi defaults đổi; OTA không bao giờ thay app cứu hộ, nên đổi nó là một lần nạp qua cáp, `make recovery-flash` chỉ ghi khe `factory`. `make product` cũng gọi nó và ghi app cứu hộ vào `factory` mỗi lần,
vì app thử để lại bảng của chính nó, phủ lên vùng của khe `factory`.

Kconfig `SYS_STORAGE_OTA` và `APP_OTA_ENABLE` bật cơ chế, mặc định tắt ở Kconfig. Firmware sản phẩm S3 bật nó trong
`sdkconfig.defaults`, vì bảng §6.1 có khe `factory` (ADR-0051, chủ repo 04/12); app thử không bật. Fork S31 bật nó với
bảng của mình (KẾ HOẠCH S31 §6, ADR-1003). Hai repo ký bằng chung một khoá nằm ngoài repo, đường dẫn ở
`sdkconfig.secrets`; mất khoá thì mọi board ký bằng nó chỉ cập nhật lại được bằng USB.

Ảnh thị giác (`VISION`, khe `vision_0`, §3.18) đi đúng đường trên như `MODELS`, chủ repo chọn 04/12: app cứu hộ giữ
sector header 4 KB của tệp trong RAM, ghi phần còn lại theo từng khúc lúc tải, và chỉ ghi header khi sha256 và cỡ của
cả tệp khớp, nên khe ghi dở không bao giờ có header và `detect` không nạp nó. Yêu cầu `VISION` xoá ngay khi xong như
`MODELS`. App cứu hộ chỉ nạp qua USB, nên board đang mang app cứu hộ cũ hơn loại này cần một lần `make recovery-flash`
trước khi nhận được ảnh thị giác qua Wi-Fi.

### 7.7 Máy tính nhận

Ba vai — xem, chấm, thu — ở §4.6. `host/` đọc schema và khuôn khung từ code sinh, nên đổi hợp đồng ở
`contracts/` là đổi cả hai đầu trong một lần `make gen`.

Ba điều `Receiver` (`srhost.mqtt_rx`) phải chịu được, vì cả `make host-live`, `make photo` và `make vision-live` dựa vào nó:

- **Tin đến hai lần.** QoS 1 là ít nhất một lần: esp-mqtt trên board gửi lại tin chưa được xác nhận sau 1 s, mà chuỗi nghe đuổi kịp sau một lượt
  `detect` (~1,1 s, §3.18) giành CPU của `mqtt_task`, nên `detections` hay `event` đến hai lần (đo 05/11: cách nhau 1,3 s). `Receiver` bỏ bản giống hệt
  từng byte của `event` và `detections` đến trong 5 s sau bản đầu. Trạng thái và nhịp tim không qua bộ lọc này: cùng nội dung hai lần là hai việc thật.
- **Một tin hỏng không được giết luồng.** Mọi tin chạy ở luồng của paho, ngoại lệ ở đó kết thúc luồng và mất mọi tin sau; lỗi chỉ được ghi và đếm.
- **Thoát nhanh khi chưa có broker.** Luồng paho có thể kẹt trong một lần nối 5 s; `stop` không chờ nó khi chưa có phiên, và màn hình của
  `make host-live` nói đã chờ bao lâu và gợi ý `make broker-up`.

---

## 8. Thứ tự thực hiện

Backlog đầy đủ ở **`docs/TASKS.md`**: 16 epic, mỗi task có điều kiện "xong khi" đo được, task chặn
nó, và mã `V5.x.y` tương ứng của TỔNG QUAN.

```
E1 nền repo ─┬─► E2 phần cứng, dàn micro ──┐
             ├─► E3 hợp đồng, lưới ────────┼─► CỬA 0 ─┬─► E7 afe một kênh ─┐
             ├─► E4 ml/ nền ───────────────┤          ├─► E8 afe không gian ┼─► CỬA 1
             └─► E5 firmware nền ──────────┤          ├─► E9 dìm nhiễu ─────┘
                 E6 dsp_spec ──────────────┘          ├─► E10 khử vọng (khi có loa)
                                                      ├─► E11 lang_vi + nhận dạng ─► CỬA 2, 3
                                                      └─► E12 tiếng nói ra ────────► CỬA 4
                                        E13 mạng, máy tính nhận (song song từ E5)
                                                      ▼
                                          E14 ôm về thành app ─► CỬA 5
                                          E15 nhận diện vật thể (sau E11, E13)
                                          E16 hệ web: quản trị, thu mẫu, huấn luyện, OTA (sau E13, §10)
```

**Pha A của TỔNG QUAN là E1–E6**, pha B là E7–E12, pha C là E14. E13 chạy song song suốt từ lúc
`net_mqtt` có mặt ở E5.

**E3 đi trước module đầu tiên**, không phải sau: hợp đồng gọi, lưới thời gian và luật bộ nhớ ngấm vào
từng module, nên chốt muộn là sửa lại tất cả (TỔNG QUAN §5.2).

**E11-T1 (khảo sát dữ liệu) và E11-T2 (phiếu đồng ý) bắt đầu ngay sau E1**, không đợi Cửa 0: dữ liệu
là việc dài nhất của cả dự án và không cần một dòng firmware nào.

**Mốc demo MQTT — đích trước mắt, chạy được trên board hiện có, chưa cần loa.** Chuỗi nghe chạy trên
board, kết quả lên server, máy tính hiện ra theo thời gian thực:

```
2 × INMP441 → dsp_afe (hpf, balance, trộn trần, ns sàn, vad, agc) → wake → command
            → up/event qua MQTT → server → host/live.py hiện "đã thức", "lệnh X, điểm Y"
```

| Cần | Task |
|---|---|
| Nền, hợp đồng, app khung | Cửa 0 |
| Tầng một kênh và dìm nhiễu sàn | E7, E9-T1 |
| `lang_vi`, `wake`, `command` (đường `ctc`), `svc_listen` | E11-T4, E11-T9 … E11-T14, E11-T17 |
| Broker, kênh sự kiện, màn xem | E13-T1, E13-T2, E13-T5, E5-T9 |
| Kịch bản demo | E13-T11 |

Mốc demo **không bỏ module nào và không hạ cửa nào**. `gsc`/`bss`, `ns` mạng, `aec`, `synth` và
`svc_speak` vẫn nằm nguyên trong kế hoạch và trong TASKS; demo chỉ chạy trước chúng. Đường không gian
mặc định là trộn trần cho tới khi E8-T4 chốt; câu trả lời bằng tiếng chưa phát vì chưa có loa, còn
`svc_dialog` vẫn gửi sự kiện lên MQTT như thường.

| Cửa | Sau | Đòi | Không đạt thì |
|---|---|---|---|
| **0** | E2, E3, E5, E6 | dàn micro đạt ba chỉ tiêu sửa được; `dsp_spec` khớp Python trong ngưỡng; app khung chạy 10 phút 0 khung mất; hợp đồng đóng băng | **dừng hẳn** |
| **1** | E8, E9 | đường không gian thắng trộn trần; một trong hai ứng viên `ns` mạng, RNNoise-16k hay NSNet-16k, thắng sàn — **bằng thước của bộ nhận dạng** (§3.15) | giữ trộn trần, giữ sàn, ghi đúng như vậy |
| **2** | E11-T11 | `wake` bắt ≥ 95% ở 1 m, báo nhầm ≤ 1 lần mỗi giờ trên ≥ 24 giờ âm bản | thu thêm dữ liệu; vẫn không đạt thì đổi từ đánh thức |
| **3** | E11-T13, E11-T17 | mỗi lệnh ≥ 90%, từ chối đúng ≥ 95%, cùng một thước cho hai đường của `command`; đường đạt và tốt hơn thành mặc định (§3.12) | **giảm số lệnh**, không nới mô hình |
| **4** | E12 | `synth` dưới 1× thời gian thực, vừa bộ nhớ | **lui về ghép mẩu**, không nới ngân sách |
| **5** | E14 | liền 30 phút, 0 khung mất ngoài `OTA_RUNNING`, heap không trôi | bỏ khối đắt nhất theo `budget.md`, đo lại |

Không cửa nào cho phép "gần đạt thì đi tiếp" (TỔNG QUAN §8).

---

## 9. Ngoài phạm vi

Giữ nguyên TỔNG QUAN §9 — nhận dạng tự do, nhiều hơn hai micro, hai người nói đè nhau, khử vang — và
thêm ba mục:

| Mục | Vì sao |
|---|---|
| **Nói chen khi máy đang nói** | cần `wake` chạy trong `DAP` trên tín hiệu đã khử vọng, tức Cửa của `aec` phải đạt trước; mở như tuỳ chọn ở E14 nếu còn thời gian |
| **Thu xa hơn 3 m** | vang quyết định tầm thu, và chuỗi này không có khối khử vang (TỔNG QUAN §9.1). Tầm thu thật đo và ghi thành một con số ở E14-T8 |
| **Nhận dạng lời trên máy chủ** | toàn bộ chuỗi nhận dạng chạy trên board; máy tính xem, chấm, thu, và chỉ kiểm giọng của lệnh board đã nhận (§3.17). Chuyển tiếng thành chữ của hệ web (§10.8) chỉ kiểm mẫu thu để học, không nhận lệnh |

---

## 10. Hệ web: quản trị, thu mẫu, huấn luyện, OTA

Một hệ web của chính repo, chủ repo yêu cầu 03/12: quản trị mọi board (S3 và S31), thu mẫu giọng từ board, điện thoại
và kho tải về, kiểm mẫu bằng chuyển tiếng thành chữ, dựng dữ liệu và huấn luyện ngay trên web bằng chính lệnh `make`
của `ml/`, phát hành firmware và model qua OTA, và thông báo cho quản trị lẫn người dùng. Kiến trúc, cấu trúc repo,
giao diện và hạ tầng theo repo face attendance (`backend/` NestJS, `frontend/` Next.js, Postgres, Redis, MinIO, EMQX,
Traefik, Docker), thêm một khối Python làm mọi việc tính toán. Toàn bộ chạy trong Docker: dựng demo trên máy phát
triển, rồi chuyển sang máy chủ GPU của công ty mà không sửa code, chỉ đổi `.env` và profile.

### 10.1 Ranh giới

| Thuộc hệ web | Không thuộc hệ web |
|---|---|
| Sổ thiết bị, trạng thái trực tiếp, sự kiện, lệnh xuống (`down/cmd`, bộ lệnh, danh sách người nói, `SET_TIME`) | Nhận dạng lời: toàn bộ chuỗi nghe vẫn chạy trên board (§9) |
| Ảnh, nhận diện, nhật ký và cảm biến của board C: lần chụp, khung vẽ trên ảnh, ghi chú giọng và chữ của nó, chuỗi số đo, GPS trên bản đồ | |
| Thu mẫu ba nguồn, phiếu đồng ý, kiểm mẫu, duyệt tay | Công cụ bàn thử của `host/` (`make host-live`, `ota`, `wifi`, `stream-record`…): vẫn ở `host/`, cho người phát triển |
| Phiên bản dữ liệu, job huấn luyện, sổ model theo chip, đóng ảnh model | Nạp firmware qua cáp, đo trên chip, `make product` |
| Phát hành firmware và ảnh model, rollout OTA, theo dõi kết quả | Tổng hợp TTS và cắt `spans`: vẫn chạy ở máy phát triển (§4.4.2) |
| Thông báo, nhật ký kiểm toán | |

**Một hệ cho cả hai chip.** Hệ web chỉ phát triển trong repo này; repo `esp-sr-s31` không sửa `backend/`, `frontend/`,
`worker/`. Chip là một thuộc tính của thiết bị (`esp32s3`, `esp32s31`), và mọi thứ gắn với chip (int8, ảnh model,
firmware) mang chip trong khoá của nó, nên một bản cho S3 không bao giờ tới một board S31 (§10.10).

### 10.2 Kiến trúc

```
 board S3 / S31 ──MQTT──► emqx ◄──svc-api──► api (NestJS) ◄──REST, socket.io──► web (Next.js) ◄── trình duyệt,
  INMP441, AFE              │                  │   │   │                                          điện thoại
  down/ota ◄── HTTP ────────┼──────────────────┘   │   └──► postgres (metadata, job, thông báo, kiểm toán)
                            │                      ├──────► redis (cache, BullMQ: thông báo, chữ có mốc)
                            │                      └──────► minio (mẫu âm thanh, ảnh model, firmware, nhật ký job)
                            │
                  worker (Python, uv, srpipe) ◄── bảng job trong postgres     api ──► asr, align (chữ có mốc giây)
                    │  make <lệnh> của ml/, SRPIPE_CHIP=…
                    └► /data: kho dữ liệu (raw/, interim/, processed/) và ml/artifacts
```

| Service | Image | Cổng | Việc | Cần GPU |
|---|---|---|---|---|
| `traefik` | traefik:v3 | 80, 443 | cửa vào duy nhất: `web` ở `/`, `api` ở `/api`, `socket.io` ở `/ws`; HTTPS bằng cert của `gen_certs.sh` ở LAN demo, HTTP song song cho máy chưa cài CA; máy chủ công ty chỉ HTTPS (§10.14) | không |
| `web` | dựng từ `frontend/` (`output: standalone`) | 3000 nội bộ | giao diện | không |
| `api` | dựng từ `backend/` | 3001 nội bộ | REST, socket.io, cầu MQTT, luật, phát hành | không |
| `postgres` | postgres:16-alpine | 5432 nội bộ | mọi dữ liệu có cấu trúc | không |
| `redis` | redis:7-alpine | 6379 nội bộ | cache, BullMQ của `api` | không |
| `minio` | dựng từ mã nguồn ở `deploy/minio/Dockerfile`: `minio` RELEASE.2025-10-15T17-29-55Z và `mc` RELEASE.2025-08-13T08-35-41Z, ghim tag, AGPLv3, không sửa mã, chạy bằng root như image cũ nên volume dữ liệu giữ nguyên chủ. MinIO thôi phát image: từ 05/12 quay.io và Docker Hub không cho kéo nữa, còn bản dựng cuối của Bitnami (05/2025) cũ hơn bản đã ghi dữ liệu (RELEASE.2025-09-07) nên không hạ xuống được. `minio-init`, `make web-backup` và CI dùng đúng image ấy | 9000 nội bộ | mọi file: mẫu, ảnh model, firmware, nhật ký | không |
| `emqx` | emqx/emqx:6.3.1 (đang có, §4.7) | 1883 ra LAN | broker | không |
| `asr` | dựng từ `worker/asr/` | 8000 nội bộ | chuyển tiếng thành câu phụ đề có dấu, có mốc giây cho mẫu và lời ghi chú (§10.8) | CPU, model nghe int8 34 MB cộng model dấu câu int8 (§3.21), ở cả máy chủ lẫn demo |
| `align` | dựng từ `worker/align/` | 8000 nội bộ | căn chữ đã biết vào tiếng: câu mẫu, chữ người sửa (§10.8) | không |
| `speaker` | dựng từ `worker/speaker/` | 8000 nội bộ | embedding người nói của đoạn văn đăng ký và của lời ghi chú (§10.18) | không: ReDimNet M ONNX trên CPU, 1,2 s cho 30 s tiếng (`measurements/speaker.md` §8) |
| `voice` | dựng từ `worker/voice/`, compose riêng `deploy/voice.yml` (§4.13) | — | đọc câu board nói bằng giọng nữ của kiosk, nộp cho `api` (§10.17) | có; xin việc từ `api` qua HTTP nên ở máy nào có GPU cũng được |
| `worker` | dựng từ `worker/`, compose riêng `deploy/worker.yml` (§10.13) | — | chạy job: dựng dữ liệu, học, lượng tử, chấm, đóng ảnh | có; ở cùng máy với web hay ở một máy GPU riêng |

**Ai giữ cơ sở dữ liệu.** Chỉ `api` ghi các bảng nghiệp vụ. `worker` chỉ đọc job của nó và ghi đúng các cột trạng thái,
tiến độ và kết quả của job ấy, qua một tài khoản Postgres chỉ có quyền trên bảng job; file kết quả nó đưa vào MinIO và
`ml/artifacts`, rồi `api` đăng ký chúng khi job xong; ảnh phát hành thì nó gửi thẳng tới `api` bằng vé của máy, để `api`
kiểm và ghi (§10.10). Nhờ vậy mọi luật nghiệp vụ, quyền và kiểm toán nằm một chỗ.

**Vì sao job là một bảng Postgres, không phải BullMQ.** Hàng đợi BullMQ sống ở Redis và có thư viện tốt cho Node, còn job
huấn luyện chạy bằng Python và kéo dài hàng giờ. Bảng `job` với `SELECT … FOR UPDATE SKIP LOCKED` cho Python nhận việc
mà không cần thư viện hàng đợi thứ hai; job sống qua lần khởi động lại của Redis; và lịch sử job, tham số, commit, máy
chạy nằm cùng chỗ với model nó sinh ra. BullMQ vẫn dùng cho việc ngắn của `api`: lượt quét của thông báo (§10.11), chữ có mốc của bản thu (§10.8).

### 10.3 Chọn công nghệ

| Phần | Chọn | Theo face attendance | Khác face attendance và vì sao |
|---|---|---|---|
| API | NestJS 12 (ESM), TypeScript 6, Prisma 7 + `@prisma/adapter-pg`, zod cho biến môi trường, Swagger, e2e bằng `node --test` | §4.6 của repo ấy | thêm module `mqtt` dày hơn: cầu MQTT thay `host/live.py` ở sản phẩm |
| Web | Next.js 16 (App Router), React 19, Tailwind 4, Kumo `@cloudflare/kumo` ghim bản, Phosphor, Inter, next-intl (vi, en), TanStack Query, Zustand, socket.io-client | §4.7 | chạy trong Docker (`output: standalone`) sau Traefik, không Vercel: demo ở LAN và máy chủ công ty, không ra internet |
| CSDL | Postgres 16 | có | — |
| File | MinIO, API S3 | có nhưng chưa dùng | dùng thật: mẫu âm thanh, ảnh model, firmware |
| Hàng đợi | BullMQ cho `api`; bảng `job` cho `worker` | BullMQ | §10.2 |
| Tính toán | Python 3.12, `uv`, phụ thuộc thẳng vào `ml/` (`srpipe`) và `host/` (`srhost`) | không có | khối mới |
| Chuyển tiếng thành chữ | sherpa-onnx chạy Zipformer transducer 30M tiếng Việt (§10.8), trong Docker | không có | không dùng API ngoài: tiếng người là dữ liệu cá nhân, chỉ nằm trên máy chủ công ty (§1.4 luật 5). Giấy phép model ghi vào `docs/DU_LIEU.md` trước khi dùng 🔬 |
| Broker | EMQX 6.3.1 | có | giữ bảng user nội bộ ở pha demo; xác thực board qua `api` như face attendance §7.4 ở pha máy chủ (§10.14) |
| Cửa vào | Traefik v3 | có | — |

### 10.4 Vai trò

Ba vai (chủ repo 03/12): hai vai cho người của đội và một vai cho người dùng cuối.

| Vai | Được làm | Thấy |
|---|---|---|
| `ADMIN` | mọi việc của `ENGINEER`, cộng: tài khoản và vai, cài đặt hệ thống, nhật ký kiểm toán, xoá giọng theo yêu cầu; thông báo về sức khoẻ hệ thống và tài khoản (§10.11) | toàn hệ |
| `ENGINEER` | thiết bị và lệnh xuống, câu và bộ lệnh, người nói và phiếu, thu và duyệt mẫu, nhập kho, phiên bản dữ liệu, job huấn luyện, model, phát hành và rollout; thông báo về board, mẫu và job của cả hệ (§10.11) | toàn hệ trừ tài khoản, cài đặt và kiểm toán |
| `USER` | board của mình: nối hay chưa, cảm biến, ảnh và nhật ký, chụp ảnh và ghi nhật ký, người nói của board, thu mẫu giọng của mình, bộ lệnh của mình, thông báo về board của mình (§10.11); trên trang của board: Wi-Fi, Bluetooth (S31), âm lượng | board và mẫu của mình, không phần kỹ thuật |

Luật: một hành động ghi nào cũng qua guard vai và guard phạm vi, và để lại một dòng kiểm toán (§10.14). `ADMIN` và
`ENGINEER` thấy toàn hệ; `USER` chỉ thấy board mà `Device.ownerId` chỉ tới họ và mẫu của chính họ, và không bao giờ gửi
lệnh tuỳ ý xuống board ngoài những việc màn hình của họ cho phép (thu mẫu, đổi bộ lệnh của board mình).

**`USER` không thấy phần kỹ thuật** (chủ repo 05/12): ngưỡng model (`wake` và mọi `SET_CONFIG`), cập nhật firmware và
model, phiên bản firmware, ảnh model, ảnh thị giác, chip, RAM và nhịp tim, mức âm thanh và độ lợi chỉ `ADMIN`, `ENGINEER`
thấy và chỉnh, trên hệ web lẫn trang của board. Trang một board của `USER` chỉ có tên, nối hay chưa, lần cuối thấy, trang
của board (địa chỉ, mật khẩu cài đặt), chụp ảnh, ảnh và nhật ký, cảm biến, người nói và sự kiện; `api` không gửi họ các
trường kỹ thuật, nên giấu ở giao diện không phải là lớp chặn duy nhất.

**Người dùng cuối dùng hai nơi.** Tài khoản `USER` do chính người ấy tạo qua link nhận máy (§10.6), hay do `ADMIN` tạo
và gán board; với nó họ xem board của mình từ xa, xem việc thu của board và nhận thông báo trên hệ web. Đứng cạnh board, họ dùng web trên chính board (§10.7) cho cài đặt và thu mẫu tại chỗ
mà không cần đăng nhập hệ web; mẫu thu ở đó về `api` như mọi mẫu `board` (§3.19), và kết quả kiểm về lại trang
của board qua `down/sample_result`.

### 10.5 Mô hình dữ liệu

| Bảng | Trường chính | Ghi chú |
|---|---|---|
| `User`, `Session` | tên, vai, `email`, `phone`, địa chỉ (`provinceCode`, `wardCode`, `addressLine`), mật khẩu băm, khoá; phiên làm mới | như face attendance §9.4, không cần MFA ở demo. Tên đăng nhập là `email` hay `phone`: mỗi tài khoản có ít nhất một, không cái nào trùng giữa hai tài khoản. Người dùng cuối có thể không có email (chủ repo 04/12: nông dân), nên `USER` luôn có `phone` và `email` không bắt buộc. `phone` lưu một dạng: bỏ dấu cách, chấm, gạch, ngoặc; `+84` thành `0`. Địa chỉ không bắt buộc, nhưng đã ghi thì theo danh mục hành chính hai cấp từ 01/7/2025 (Quyết định 19/2025/QĐ-TTg, `contracts/places_vn.json`): mã tỉnh 2 số, mã phường/xã 5 số thuộc đúng tỉnh ấy, cả hai cùng có; `addressLine` (số nhà, đường, thôn, ấp) chỉ đi kèm hai mã ấy. Tên tỉnh, xã gọi từ mã lúc hiện, nên danh mục đổi tên thì địa chỉ đổi theo |
| `Project` | `key` (chữ thường, như `journal`, `smarthome`, firmware báo trong `up/status`), tên, mô tả, loại board và chip (của board đầu tiên báo dự án ấy, không sửa tay), bộ lệnh mặc định (không bắt buộc), âm lượng mặc định | một dòng sản phẩm (§10.6, Dự án); `api` tạo dòng khi gặp `key` lạ |
| `Device` | `deviceId` (khoá), `name`, `status` (`PENDING` chờ nhận, `ACTIVE`), `chip`, `board`, tính năng `features`, dự án `projectId`, `fwVersion`, `modelsVersion`, `ownerId`, `lastSeenAt`, `online`, `ip` (từ `up/status`), mã PIN trang board `webPin`, số hiệu việc thu đã gửi `planVersion`; bộ đang dùng: `commandSetId`, `commandsVersion`, `commandsSentAt`, `commandsRefusal`, và lần gửi đang chờ đủ giọng `setQueuedAt`, `setQueuedById` (§10.17); vé broker: sha256 `ticketHash` và `prevTicketHash`, `ticketIssuedAt`, `ticketExpiresAt`, lần nối gần nhất bằng vé `ticketUsedAt` | `chip` (`esp32s3`, `esp32s31`), `board` (B, C…) và `features` chỉ đến từ chính board (`up/status`, `heartbeat`, §10.15), không ô nào sửa tay (chủ repo 07/12); `modelsVersion` đến từ `heartbeat` |
| `DeviceSnapshot` | `status`, `heartbeat`, `sensors` và mẫu `telemetry` mới nhất của mỗi board, kèm giờ nhận từng thứ | chỉ bản mới nhất; chuỗi theo thời gian là bảng dưới |
| `Telemetry` | `deviceId`, phút; số mẫu, số mẫu có tiếng nói (VAD), tổng và đỉnh `levelDbfs`, tổng `gainDb` | một dòng mỗi board mỗi phút, mỗi tin cộng dồn vào dòng ấy; bảng phân vùng theo tháng, giữ theo `TELEMETRY_KEEP_DAYS`; `telemetry` 1 s không lưu nguyên |
| `DeviceEvent` | `up/event` của board: loại, lệnh, điểm, người nói | bảng phân vùng theo tháng, giữ theo `EVENT_KEEP_DAYS` |
| `Capture` | `deviceId`, `boot`, `captureSeq`, `uptimeMs` (khoá cùng nhau: bản gửi bù mang lại đúng bốn số ấy, còn tên `boot`, `captureSeq` cấp lại sau khi mất NVS thì khác `uptimeMs`), `mode` (`PHOTO`, `JOURNAL`; `DETECT` của firmware cũ đọc là `PHOTO`), giờ chụp `takenAt` và nguồn giờ (`BOARD`, `RECEIVED`, `RUN`, `UNKNOWN`; `RUN` là giờ suy từ một lần chụp có giờ cùng lượt khởi động: giờ của nó cộng chênh `uptimeMs`, ưu tiên lần có `BOARD`), `listedAt` (giờ chụp; không rõ thì cả lượt xếp ngay trước lần chụp có giờ sớm nhất của một lượt sau, giữ chênh `uptimeMs` trong lượt; chưa có lượt sau có giờ thì giờ nhận bản ghi), `late`, khoá MinIO, sha256 và cỡ của ảnh và của ghi chú, `noteMs`, `noteDropped`, chữ của ghi chú và `transcript` có mốc giây của nó (§10.8), cỡ ảnh `detect` chạy (`width`, `height`) và `detectMs`, `visionVersion` (phiên bản ảnh thị giác đã nhận diện: đổi ảnh thị giác luôn khởi động lại board, nên gửi trong cùng lượt khởi động thì là phiên bản board đang báo, gửi bù từ lượt sau thì lấy của một lần chụp khác cùng lượt, không có thì null; `detect` không chạy thì null; lần chụp có trước cột này mang `vis-238be802`, ảnh duy nhất board C chạy từ khi có lần chụp, vì dòng `detect` của `models.lock.json` không đổi từ 03/12; chủ repo 08/12), `sensors` của bản ghi và vị trí lúc chụp (từ `place` khi có, không thì `gps`; gặp điểm đóng của lần đứng chứa lúc chụp mà độ chắc tốt hơn thì đặt lại về điểm ấy, §3.20), `placeAccuracyDm`, `quality` của bản ghi (đạt hay không, lý do, số đo; null khi ảnh không được chấm hay lần chụp có trước khoá ấy) | một lần chụp của board C, từ `up/record` sống hay gửi bù từ `.JSN` trên thẻ; chỉ có khi mọi phần bản ghi khai đã nằm ở bucket `captures` (§10.6). Một bảng cho cả hai loại: lần chụp không có lời ghi chú thì `noteKey`, `noteSha256`, `noteText` là null và `noteBytes`, `noteMs` bằng 0. `listedAt` là thứ tự của danh sách và ngày của bộ lọc; chữ của ghi chú trống tới khi hàng `transcribe` xong |
| `Detection` | `captureId`, `name`, `scorePermille`, `x1`, `y1`, `x2`, `y2` | mỗi khung một dòng để lọc và đếm theo lớp; toạ độ trong ảnh `width` × `height` của lần chụp; web vẽ khung lên ảnh lúc xem, ảnh gốc không bị vẽ đè |
| `Activity`, `ActivityAction` | loại việc: `key` (mã câu gọi trên board, duy nhất), tên, câu gọi; mỗi hành động: thứ tự, loại (`PHOTO`, `NOTE`), các vật phải thấy, các lý do được chấm, số lần trước khi cho bỏ qua; câu vào việc, câu mời của từng hành động, câu thiếu vật, câu báo xong, trống là dựng từ khuôn | luật của nhật ký theo loại việc (§3.22, §10.17) |
| `JournalLine` | `key` của `journal.yaml`, chữ | câu chung nào người ta đã sửa; câu chưa sửa lấy từ `contracts/` |
| `JournalEntry` | `deviceId`, `boot`, `startedMs` (duy nhất cùng nhau, trống khi người gắn tay), `activityId` (trống khi loại việc đã xoá), tên và luật lúc ấy, trạng thái (`OPEN`, `DONE`, `STOPPED`, `TIMEOUT`), bắt đầu lúc, chủ lúc ấy; `Capture` mang `entryId`, `step`, `attempt` | một lượt làm việc và các lần chụp của nó (§10.17) |
| `ActivitySend` | `deviceId`, `version`, bộ việc đã gửi, tên và luật của từng việc lúc ấy, lúc gửi, người gửi | luật mà một bản ghi theo, tra bằng `version` của nó |
| `VoiceClip` | chữ (duy nhất, NFC), trạng thái (`PENDING`, `READY`, `FAILED`), `sha256`, cỡ, mã và giờ nhận việc, số lần hỏng, lý do, đã bảo đọc lại mấy lần | câu giọng của board (§10.17), file ở bucket `voices` |
| `CaptureArrival` | `deviceId`, `boot`, `captureSeq`, loại (`IMAGE`, `NOTE`, `RECORD`); khoá MinIO, sha256 và cỡ của tệp, hay bản ghi và `uptimeMs` của nó; giờ nhận | những gì board đã gửi dưới một tên, mỗi loại bản mới nhất: tệp tới trước bản ghi, hay bản ghi tới trước tệp, nằm đây tới khi đủ (§10.6). `Capture` có cỡ ảnh hay ghi chú mà chưa có khoá MinIO của nó là board còn gửi bù. Dòng `RECORD` không mang bản ghi là dấu của một lần chụp đã xoá |
| `SensorReading` | `deviceId`, giờ, GPS (`hasFix`, `latE7`, `lonE7`, `satellites`, `inView`, `hdopE1`, `antennaOpen`, `speedCmS`, `stillS`), vị trí ghép của §3.20 (`accuracyDm`, `placeSource`, `motion`, `steps`; `latE7`, `lonE7`, `hasFix` lấy từ `place` khi có), hồng ngoại (`active`, `hits`), IMU (`accelMg`, `gyroDpsE1`, `tempCE1`), `adc.channelsMv` | mỗi `up/sensors` một dòng (`report_s` của `vision.yaml`); bảng phân vùng theo tháng, giữ theo `SENSOR_KEEP_DAYS` |
| `TrackPoint` | `deviceId`, `ownerId`, giờ, `latE7`, `lonE7`, `accuracyDm`, `altDm`, `motion`, `steps`, loại `POINT` hay `STOP`, nguồn vị trí, cờ đang đi, điểm đóng một lần đứng thì thêm `stillFrom`, `stillTo` | mỗi bản ghi của file vết đi `TRK` (§3.20), khoá (`deviceId`, giờ, loại) nên gửi bù không nhân đôi; phân vùng theo tháng, giữ theo `SENSOR_KEEP_DAYS` |
| `BoardFile` | `deviceId`, `boot`, `fileSeq`, `kind` (`TRACK`, `NAV`), cỡ, `sha256`, khoá đối tượng ở bucket `boardfiles`, giờ nhận | mỗi file đã đóng trên thẻ gửi qua `up/file` (§3.20); khoá (`deviceId`, `boot`, `fileSeq`, `kind`) |
| `Phrase` | chữ, loại (`WAKE`, `WAKE_NEAR`, `COMMAND`, `PASSAGE` là một đoạn văn đăng ký giọng, §10.18), `commandId` (lệnh của bộ lệnh, chỉ với `COMMAND`), `wakeId` (câu `WAKE` mà câu `WAKE_NEAR` gần giống: bắt buộc với `WAKE_NEAR`, trống với loại khác, CSDL chặn), còn dùng hay đã tắt | CSDL câu cần dạy; `WAKE_NEAR` là câu nghe gần giống **một** câu đánh thức mà board không được thức (như "mừng ơi", "vừng", "ơi" của "vừng ơi"), mẫu âm khó của `wake` khi học đúng từ ấy (§3.11; chủ repo 08/12: câu gần giống không móc vào từ nào thì thêm từ mới là lẫn, lọc không được); câu đã có mẫu thì chỉ tắt, không xoá, để mẫu giữ nhãn. Đơn vị `lang_vi` của câu tính lúc dựng dữ liệu (§10.9), không lưu ở đây |
| `CommandSet`, `CommandSetItem`, `CommandSetActivity` | tên (duy nhất), loại (`COMMANDS`, `ACTIVITIES`), ghi chú, sửa lúc; bộ lệnh: mỗi lệnh có thứ tự, `commandId`, chữ, `response`, câu đáp tự viết `reply`; bộ việc: các `Activity` của nó | thứ một board nghe, một bộ một loại, một board một bộ (§10.17). Bộ lệnh theo khuôn `command_set`, gửi `down/commands` (§7.3), bộ việc theo khuôn `activity_set`, gửi `down/activities`; bộ đầu tiên là `contracts/commands/default_vi.json`, seed đưa vào |
| `Speaker`, `Consent` | người nói: mã `spk_` và 3–5 chữ số (`spk_007`, rồi `spk_1000` sau `spk_999`) cấp theo thứ tự từ sequence, không dùng lại; người cũ `formerId` khi đây là người đã rời board được thêm lại thành người mới (§10.18); tên thật; giọng nam hay nữ (`MALE`, `FEMALE`); vùng giọng (`BAC`, `TRUNG`, `NAM`); năm sinh và ghi chú; ba trường giọng và năm sinh không bắt buộc với người thêm trên web, có đủ với người dùng chủ board thêm ở trang board (§10.7); lúc xoá giọng. Phiếu: các mục đích (`TRAINING` học, `EVALUATION` thử, `SPEAKER_ID` nhận người nói), phạm vi bằng lời (phiếu người dùng của board tích lúc được thêm ở trang board mang `BOARD_PAGE`, hệ web và trang board hiện cùng một câu), ngày ký, ngày hết hạn (không bắt buộc), lúc rút, người ghi (chủ board với phiếu tích ở trang board). Người nói của một board (§3.17) là roster board báo, ở `DeviceSnapshot` | không có phiếu `TRAINING` hay `EVALUATION` còn hiệu lực (chưa rút, chưa hết hạn) thì không mở được phiên thu và không lưu được mẫu (§1.4); riêng tiếng lệnh lúc học giọng đi theo phiếu của cả nhà (§10.14). Xoá giọng (`ADMIN`) xoá mọi `Sample` và mọi tệp dưới `<spk_NNN>/` của bucket `samples`, rút mọi phiếu, xoá tên; mã giữ lại để không cấp cho người khác |
| `BoardWork` | board, các câu, các câu gần giống (`nearIds`), các kiểu đọc, số lần mỗi câu mỗi kiểu, người giao, lúc giao, lúc đóng, người đóng | việc thu của một board do trang Giao thu tạo (§10.7); mỗi board tối đa một việc đang mở, việc mới thay việc cũ; đổi chủ đóng nó |
| `DeviceRecorder` | board, người nói, người thêm (chủ board khi thêm ở Cài đặt của trang board), lúc thêm, lúc thôi dùng board `removedAt` | người dùng của một board (§10.7); xoá ở trang board và đổi chủ ghi `removedAt`, dòng ở lại để hệ web hiện ai đã thôi dùng board (§10.18) |
| `RecordingSession` | người nói, nguồn (`BOARD`; `BROWSER` chỉ còn ở công cụ và e2e), mục đích (`SAMPLES` của việc thu, `ENROL` của một lần đăng ký giọng, §10.18), board khi nguồn là board, việc thu của board (`workId`), các câu, các câu gần giống (`nearIds`), các kiểu đọc, số lần mỗi câu mỗi kiểu, người mở (chủ board khi phần mở lúc họ thêm người dùng ở trang board), lúc mở, lúc đóng | phần của một người trong việc thu của một board (§10.7): mở khi giao cho board mà người ấy đã là người dùng của nó, hay khi chủ board thêm người ấy lúc board đang có việc; câu, kiểu, số lần chép từ việc thu |
| `BoardTake` | phiên, board, câu, kiểu, lần, `seconds`, trạng thái (`PLANNED`, `RECORDED`, `FAILED`), mã khi không giữ được mẫu, mẫu ra, lúc đưa vào việc thu, lúc xong | một ô của phiên đã đưa xuống board trong `sample_plan` (§10.7); `id` của nó là `takeId`, board mang lại nó trong `sampleId` của bản ghi `SAMPLE` |
| `Sample` | nguồn (`BOARD`, `IMPORT`; `BROWSER` chỉ còn ở công cụ và e2e), phiên, `deviceId`, `speakerId`, `phraseId`, `commandId` (lệnh board đã nhận, với mẫu loại `command`), nhóm giọng máy chủ gom, kiểu đọc (`NORMAL`, `LOUD`, `SOFT`, `LOW_PITCH`, `HIGH_PITCH`, `FAR`, `NEAR`), khoá MinIO `<spk_NNN>/<phiên>/<mẫu>.wav`, sha256, độ dài, tần số, số kênh, chữ có mốc giây `transcript` (§10.8), chữ máy nghe đã chuẩn hoá, CER, trạng thái (`PENDING`, `ACCEPTED`, `REJECTED`, `REVIEW`), lý do (`NOTHING_HEARD`, `WRONG_WORDS`, `PERSON`), người duyệt | một đoạn âm thanh; mẫu `command` cũng là dữ liệu học lại có nhãn |
| `Voiceprint` | người nói, model (tên bộ trích `asr` trả), embedding float32 đơn vị, số chiều, giây lời, các mẫu đoạn văn tính ra nó, phần đăng ký, lúc tính | dấu giọng máy chủ của một người (§10.18), mỗi người một dòng mỗi model; dữ liệu sinh trắc, chỉ khi còn phiếu `SPEAKER_ID` |
| `NoteSpeaker` | lần chụp, model, embedding float32 của lời ghi chú, người được gọi tên (null là Không rõ), cosine cao nhất, lúc chấm | người nói của một lời ghi chú (§10.18); mỗi lần chụp một dòng mỗi model |
| `ImportBatch` | tên thư mục, loại (`SPEECH`, `NOISE`, `RIR`), nguồn, giấy phép, cách đưa lên (`UPLOAD`, `SERVER`), cỡ zip, job sàng lọc, số mẩu, giữ, loại, số theo lý do, mẩu bị loại đầu tiên kèm lý do, người tạo, giờ | nhập kho tải về (§10.9); trạng thái đọc từ job của nó, `UPLOADING` khi chờ zip |
| `Dataset`, `DatasetItem` | tên, phiên bản, thư mục `<tên>_v<N>`, bộ lọc, tỉ lệ `val` và `test`, có cho chữ `ASR` vào `train` không, khoá, sha256 và cỡ của manifest, người tạo, giờ đóng băng, lúc rút và mã người nói làm rút; mỗi bản thu: mẫu, bucket, khoá, sha256, tệp ở `raw/app/`, người nói, nguồn, vai (`TRAIN`, `VAL`, `TEST`), nguồn chữ, chữ, mốc từng từ, độ dài, loại câu và câu đánh thức của câu ấy (`kind`, `wakeId`, chép từ câu của mẫu lúc đóng băng) | đóng băng lúc tạo, không sửa; xoá giọng chỉ đánh dấu rút (§10.9) |
| `DatasetUse` | dataset, đích (`COMMAND`, hay `WAKE` kèm câu đánh thức), người bật, giờ bật | dataset nào chuỗi học nào tự lấy khi bấm Huấn luyện lại (§10.9); bật tắt lúc nào cũng được, mỗi lần một dòng kiểm toán; dataset đã rút không bật được và không được chụp |
| `Job` | loại (`asr`, `build`, `train`, `ptq`, `eval`, `pack`), lệnh `make`, tham số `TÊN=giá trị`, chip, commit, cần GPU, trạng thái (`WAITING`, `QUEUED`, `RUNNING`, `CANCELLING`, `DONE`, `FAILED`, `CANCELLED`), tiến độ, máy chạy, lần cuối báo sống, mã thoát, lý do, khoá nhật ký, run sinh ra; với bước của chuỗi: `chainId`, thứ tự bước, ra run hay nhận run, ra bảng hàng int8, bước phát hành, tên giá trị còn chờ | `worker` chỉ đọc và ghi bảng này, `Chain` và `Worker`; `WAITING` chỉ có ở bước chuỗi chờ người chọn giá trị (§10.9) |
| `Chain` | tên chuỗi trong danh mục, nhóm, tham số `TÊN=giá trị` chung, cần GPU, trạng thái (như `Job`), máy được ghim, đường dẫn run của chuỗi, các hàng int8 của bước `ladder`, chạy lại từ chuỗi nào, người tạo, giờ tạo, bắt đầu, kết thúc; các bản phát hành bước phát hành của nó ra hay gặp lại (`ChainRelease`: chuỗi, bản) | một lượt chạy chuỗi học (§10.9); các bước là các dòng `Job` của nó; chuỗi đã chạy không sửa, chạy lại là chuỗi mới. Một lượt xong là một bản đã học của mô hình, số đo của nó ở lượt (bảng hàng int8, thẻ Số đo của từng bước), ảnh của nó là các bản phát hành nối qua `ChainRelease`: repo không giữ sổ model riêng |
| `Worker` | tên máy, có GPU, commit đang chạy, danh mục của commit ấy (lệnh: tên, nhóm, mô tả, GPU, tham số; chuỗi: tên, nhóm, mô tả, mô hình, ô của form, các bước), bản model của mỗi mô hình trong `models.lock.json` ở commit ấy, lần cuối báo sống | mỗi `worker` tự báo lúc khởi động và mỗi nhịp; `api` chỉ nhận job có lệnh, và chuỗi có tên, trong danh mục của một máy còn sống |
| `DetectPackage` | tên (`^[a-z0-9_]{2,40}$`, không trùng), khoá zip ở bucket `models`, sha256, cỡ zip, cỡ khi giải, tên lớp theo thứ tự của `data.yaml`, số ảnh của `train`, `val`, `test`, người tải, giờ | gói của nơi học cho chuỗi `detect` (§10.9); đã nhận không sửa, không xoá |
| `DetectLabel` | tên lớp như model ghi và board gửi (khoá), nhãn tiếng Việt, nguồn (`BUILTIN` 80 lớp COCO đã duyệt, `PACKAGE` từ `names_vi` của gói, `PERSON` người sửa), gói mang nó tới, người sửa, giờ | một bảng chung cho mọi model: cùng tên lớp thì cùng nhãn (§10.9) |
| `Release`, `Rollout` | loại (`FIRMWARE`, `MODELS`, `VISION`), chip, board, phiên bản, khoá file, sha256, cỡ, `minFwVersion` (chỉ `MODELS`, `VISION`), nội dung đọc từ header của tệp, ghi chú; nguồn: máy gửi (tên của vé trong `RELEASE_PUBLISHERS`), commit dựng ra tệp, chuỗi học gửi nó và run của chuỗi ấy (chép lúc nhận), người tải với hai bản tải tay trước khi chỉ máy được gửi; thiết bị, trạng thái | §10.10; (loại, chip, board, sha256) không trùng, (loại, chip, board, phiên bản) không trùng; bản đã nhận không sửa |
| `NoticeItem` | khoá (duy nhất), loại, chủ thể và board, mức (`INFO`, `ACTION`, `WARNING`, `CRITICAL`), trạng thái (`OPEN`, `DONE`, `CLEARED`, `EXPIRED`), kết quả, người làm, `facts`, lúc mở, lúc đóng | một việc của thông báo, chung cho mọi người nhận (§10.11); việc của một tình trạng lặp lại mở lại dưới khoá cũ |
| `Notification` | người nhận, loại, việc (khi là việc), chủ thể và board, `dedupKey`, `facts` (mã và số, không chữ), đọc lúc, cất lúc, rời nhóm lúc, số lần nổi lại, lúc nổi lên | một dòng mỗi người nhận, chuông và `/notifications` (§10.11); `unique(userId, dedupKey)` chống trùng |
| `NotificationPreference` | người, loại, kênh (`IN_APP`), bật | chỉ ô người ấy đã đổi ở Cài đặt › Thông báo; ô chưa đổi theo mặc định của bảng tra (§10.11) |
| `AuditLog` | ai, làm gì, trên gì, trước và sau | mọi lần ghi |

Lược đồ do Prisma giữ; đổi lược đồ theo luật "nở rồi co" của face attendance §9.22.3, để bản cũ chạy được trên lược đồ mới
lúc lùi bản.

**Bảng lớn dần.** `Telemetry`, `DeviceEvent` và `SensorReading` thêm dòng theo nhịp của mọi board, nên mỗi bảng chia phân
vùng theo tháng của cột giờ (`minute`, `receivedAt`, `at`; tháng theo UTC), mỗi tháng một bảng con `<bảng>_pYYYYMM`; khoá
chính mang cột giờ, như Postgres đòi. Không có phân vùng mặc định: dòng của một tháng chưa có phân vùng bị từ chối và cầu
MQTT gửi lại, chứ không lẫn vào một chỗ phải dọn tay. Một job lặp của BullMQ (`KEEP_SWEEP_SECONDS`, và một lần lúc `api`
khởi động) tạo trước phân vùng của tháng này và tháng sau, bỏ hẳn phân vùng có tháng đã hết trước mốc giữ, và xoá dòng quá
hạn ở phân vùng giáp mốc; mốc giữ của từng bảng là `TELEMETRY_KEEP_DAYS`, `EVENT_KEEP_DAYS`, `SENSOR_KEEP_DAYS`. Trang Sức
khoẻ (§10.12) kể mỗi bảng giữ bao nhiêu ngày, có bao nhiêu tháng, và báo đỏ khi phân vùng tháng sau chưa có. Bỏ cả tháng là
`DROP TABLE`, không để lại khoảng chết phải `VACUUM`.

### 10.6 Thiết bị

- **Sổ thiết bị.** Không ai gõ board vào sổ (chủ repo 07/12): board vào sổ bằng cách tự nối. Board chưa có trong sổ mà
  nối được broker (bằng mã lô, Tài khoản board dưới đây) thành một dòng `PENDING`, hiện trong danh sách Thiết bị dưới lựa
  chọn "Chờ nhận" của bộ lọc: trạng thái online và tin mới nhất của nó vẫn cập nhật để người nhận biết mình nhận gì, nhưng
  sự kiện và telemetry chưa lưu, và nó không nhận lệnh nào cho tới khi được nhận thành `ACTIVE`. Chip, loại board và tính
  năng cũng không ai khai: board báo chúng mỗi lần nối (Tính năng của board dưới đây). Nhiều board nhận một lần: lọc "Chờ
  nhận", chọn nhiều dòng rồi nhận cả loạt với cùng chủ và dự án; chủ board cũng tự nhận board của mình bằng link nhận máy.
  Board đã trong sổ chọn nhiều dòng để đổi chủ cả loạt (`POST /devices/update-many`).
- **Tài khoản board** (E16-T23, chủ repo 07/12; theo face attendance §7.3–§7.4, khác ở chỗ ghi dưới đây). Không ai tạo
  tài khoản broker cho board bằng tay: một lô 30–100 board nạp cùng một ảnh firmware, không gõ gì riêng từng board.
  - Board đăng nhập bằng username là `deviceId` (MAC của chip), client ID bằng username, mật khẩu ở NVS `device/mqtt_pass`.
    Mật khẩu là **vé** của riêng board: JWT `api` ký bằng `BOARD_TICKET_SECRET`, `sub` là `deviceId`, hạn
    `BOARD_TICKET_DAYS` (365). `api` chỉ giữ sha256 của vé (`ticketHash`, và `prevTicketHash` trong lúc đổi vé), không giữ vé.
  - Board chưa có vé đăng nhập bằng **mã lô**: chuỗi bí mật nhúng vào firmware lúc build từ `firmware/sdkconfig.secrets`
    (`NET_MQTT_BATCH_TOKEN`, gitignore); `api` giữ các mã còn nhận ở `BOARD_BATCH_TOKENS`. Mã lô chỉ mở cửa cho board chưa có
    trong sổ, board `PENDING`, và board đã nhận mà chưa từng nối bằng vé (`ticketUsedAt` trống). Board vào bằng mã lô vẫn chỉ
    đi được nhánh của chính nó (ACL), và `api` không giữ gì của board `PENDING` ngoài trạng thái và tin mới nhất. Lộ mã lô thì
    người có nó chỉ thêm được dòng chờ nhận, không mạo được board đã có vé; lô sau dùng mã mới, mã cũ bỏ khỏi
    `BOARD_BATCH_TOKENS` khi lô cũ đã có vé hết.
  - `api` gửi vé trên `down/ticket` (QoS 1, không retained): khi board được nhận (nhận tay, nhận cả loạt, hay chủ tự liên
    kết) mà đang nối; khi một board đã nhận nối vào mà chưa có vé dùng được; và khi vé còn dưới `BOARD_TICKET_RENEW_DAYS` (30)
    ngày, xét mỗi lần board báo `ONLINE`. Board ghi vé vào `device/mqtt_pass` qua `sys_storage` rồi nối lại bằng vé; `api`
    thấy lần nối ấy thì ghi `ticketUsedAt`, từ đó mã lô không mở cửa cho board ấy nữa.
  - EMQX hỏi hai tầng: **`http` trước** (`POST /api/mqtt/auth`, `ignore_backend_failures = true`), bảng nội bộ sau. Face
    attendance đặt bảng nội bộ trước; ở đây có board cũ trong `users.csv`, và bảng nội bộ từ chối thẳng khi user có trong
    bảng mà mật khẩu sai, nên board cũ đã đổi sang vé không nối được nếu bảng đứng trước. `api` trả `allow` khi vé đúng chữ
    ký, chưa hết hạn, `sub` bằng username, client ID bằng username, board `ACTIVE`, sha256 của vé bằng `ticketHash` hay
    `prevTicketHash`; hay khi mật khẩu là một mã lô còn nhận, client ID bằng username và board ở một trong ba trường hợp trên.
    Username không đúng dạng `deviceId` firmware tự đặt (`sr-` và 12 chữ số hex thường của MAC, `sys_storage`) thì luôn
    `ignore`, nên mã lô không bao giờ mở được tên của tài khoản dịch vụ (`srhost`, `svc-api`) hay một tên chứa ký tự đại
    diện của topic. Mật khẩu không phải vé, không phải mã lô (board cũ) thì cũng `ignore`, để bảng nội bộ trả lời; vé sai,
    client ID lệch hay mã lô cho board đã nối bằng vé thì `deny`. `api` chết thì tầng `http` thành `ignore`: tài khoản dịch
    vụ và board cũ vẫn nối, board có vé chờ `api` sống lại. Kết quả `allow` cache 1 phút (`authentication_settings.node_cache`).
  - `/api/mqtt/auth` không ra internet: Traefik không đưa đường nào bắt đầu bằng `/api/mqtt` (không phân biệt hoa thường) tới
    `api`, nên nó rơi xuống `web` và nhận 404; `api` cũng trả 404 cho yêu cầu có `X-Forwarded-For`, dấu Traefik luôn để lại.
    EMQX gọi `api:3001` trong mạng compose.
  - **Gỡ vé** (`ADMIN`, `ENGINEER`, trên trang một board): xoá `ticketHash`, `prevTicketHash`, `ticketUsedAt`, đưa board về
    `PENDING`, xoá cache xác thực của EMQX rồi đá phiên đang mở (`POST /api/v5/authentication/node_cache/reset`,
    `DELETE /api/v5/clients/{deviceId}` bằng tài khoản dashboard). Board bị từ chối ba lần liền thì thử mã lô một lần, không
    xoá vé, nên nó về "Chờ nhận" và được nhận lại; board tắt quá hạn vé cũng cần gỡ vé rồi nhận lại. Xoá board khỏi sổ cũng
    xoá cache và đá phiên.
  - Board cũ (B, C có dòng trong `users.csv`) nhận vé ở lần nối đầu bằng mật khẩu cũ; khi nó đã nối bằng vé (`ticketUsedAt`
    có giá trị) thì dòng của nó trong `users.csv` hết dùng, chủ repo xoá khi tiện. App cứu hộ (§7.6) đọc cùng khoá NVS nên
    nối bằng cùng vé.
- **Dự án** (E16-T57, chủ repo 07/12). Một dự án là một dòng sản phẩm, như ghi nhật ký (board camera) hay nhà thông minh
  (board nghe lệnh): `key` (chữ thường, như `journal`, `smarthome`), tên, mô tả, loại board và chip (của board đầu tiên
  báo dự án ấy), bộ lệnh mặc định (không bắt buộc), âm lượng mặc định. Firmware khai dự án lúc build (`APP_PROJECT_KEY` của Kconfig, mặc định theo loại board: C là
  `journal`, B là `smarthome`) và báo trong `up/status` (`project`), nên board mới hiện ở "Chờ nhận" kèm dự án của nó; `api`
  tạo dòng `Project` khi gặp `key` lạ, tên tạm là `key`, quản trị đặt lại. Nhận board (một, cả loạt, hay chủ tự liên kết)
  thì board vào dự án nó báo, người nhận đổi được, và `api` gửi ngay mặc định của dự án: bộ lệnh, âm lượng (`SET_CONFIG`
  `speak/volume`). Board đã nhận vẫn giữ dự án người nhận chọn; chỉ board chờ nhận và board chưa có dự án theo `project` nó
  báo. Bộ lệnh đi retained nên board offline nhận khi nối lại; âm lượng đi `down/cmd`, không giữ, nên chỉ tới board đang
  online. Sửa mặc định thì trang dự án có nút gửi lại cho mọi board của dự án. Danh sách Thiết bị lọc theo dự án, số
  đếm trong lựa chọn; tab Dự án của Thiết bị (`ADMIN`, `ENGINEER`) liệt kê dự án với số board, online, chờ nhận, có bản cập
  nhật, và mặc định. Phát hành vẫn theo chip và loại board: một dự án một loại board, nên firmware đã đúng dự án. Dự án là
  cách gom board duy nhất (chủ repo 07/12: không còn nhóm board); chỗ đặt board nằm trong tên của nó. `USER` không thấy dự án.
- **Phần cứng của board** (E16-T59, chủ repo 07/12). Board tự báo nó gồm gì và cắm ở chân nào, như tính năng: firmware gửi
  `up/hardware` (retained, mỗi lần nối; tách khỏi `up/status` để trạng thái và tin will nhỏ) gồm chip, loại board, flash,
  PSRAM, mỗi linh kiện một dòng (loại, mẫu, số lượng, các chân nó dùng, và lúc khởi động driver của nó lên được không:
  micro và loa qua I2S, camera, thẻ SD, GPS qua UART, IMU và ADC trả lời địa chỉ I2C), và bảng chân dựng từ `APP_PINS`
  (§2.2), nên báo luôn khớp firmware đang chạy. Linh kiện của mỗi loại board khai một lần ở `bsp_board`, cạnh chân của nó.
  `api` giữ bản mới nhất ở `DeviceSnapshot.hardware`; trang board có thẻ Phần cứng cho `ADMIN`, `ENGINEER`: bảng linh kiện
  (khai mà driver không lên thì đỏ) và bảng chân. Một loại board là một cấu hình phần cứng: bản OTA theo chip và loại board
  (§10.10), nên board khác linh kiện là một loại board khác. Board nghe và nói chỉ qua tai nghe Bluetooth (S31, repo
  `esp-sr-s31`) báo thêm `heartbeat.headsetLinked`: `false` thì thẻ Board đang nghe nói rõ board chưa nghe được gì và cách nối.
- **Tính năng của board** (E16-T58, chủ repo 07/12). Board làm được gì là do firmware nó chạy, nên board tự báo và mọi phía
  đọc một danh sách: `contracts/features.yaml` là danh sách đóng các khoá, mỗi khoá kèm các tuỳ chọn Kconfig phải bật để có
  nó. `voice` (từ đánh thức, lệnh nói, kiểm người nói; luôn có), `camera` (chụp ảnh, mục nhật ký có lời ghi chú, nhận diện;
  `APP_CAMERA_ENABLE`), `sensors` (GPS, hồng ngoại, thiết bị I2C; `APP_SENSORS_ENABLE`), `speaker` (âm lượng, tiếng bíp, câu
  trả lời; `APP_SOUND_ENABLE`), `board_page` (trang của board; `APP_WEB_ENABLE`), `samples` (thu mẫu trên trang board;
  `APP_WEB_ENABLE` và `APP_CAMERA_ENABLE`), `ota` (`APP_OTA_ENABLE`).
  - Firmware gửi `features` trong `up/status`; `gen_features.h` dựng danh sách từ `CONFIG_*` của chính bản dựng, không ai gõ.
    `api` giữ `Device.features` như `chip` và `board`. Board chạy firmware chưa báo `features` thì `api` lấy theo loại board ở
    `legacy` của `features.yaml` (C có đủ bảy khoá, B có `voice`, `ota`) tới khi board lên bản mới.
  - `api` chặn theo khoá, không theo loại board: giao thu chỉ cho board có `samples`; mã PIN và Wi-Fi từ xa chỉ cho board có
    `board_page` (`BOARD_NO_PAGE`); chụp cần `camera`, âm lượng cần `speaker` (`FEATURE_MISSING`). Hết `RECORDING_BOARDS`.
  - Web hiện thẻ của trang board theo `features` của chính board, và hiện một mục menu hay một ô trang chủ chỉ khi người xem
    có ít nhất một board có khoá của mục ấy (`GET /devices/counts` trả hợp `features` của các board người xem thấy): người
    chỉ có board nhà thông minh không thấy Ảnh, nhật ký; người có board nhật ký không thấy trang của nhà thông minh.
  - Một tính năng mới (như của nhà thông minh) là một khoá trong `features.yaml`, module firmware và Kconfig của nó, route
    `api` và trang web gắn khoá ấy; dự án khác không đổi gì. Nhãn web của mọi khoá là một bảng kiểu `Record` của khoá sinh ra,
    nên thiếu nhãn là typecheck đỏ.
- **Trạng thái trực tiếp.** Module `mqtt` của `api` nghe mọi `up/` bằng tài khoản `svc-api`, kiểm schema bằng code sinh từ
  `contracts/` (§10.15), cập nhật `Device` và `DeviceSnapshot`, ghi `DeviceEvent`, gộp `telemetry`, và đẩy thay đổi tới
  web qua socket.io. Trạng thái online theo `up/status` và LWT, như `host/live.py`.
- **Lệnh xuống.** `api` thay `host/` ở sản phẩm cho mọi việc xuống board: bộ lệnh (`down/commands`), danh sách người nói
  (`down/speakers`), `SET_CONFIG` (cả mã PIN `web/pin`), `CAPTURE`, việc thu (`down/sample_plan`) và kết quả của từng mẫu
  (`down/sample_result`) (§10.7), và `SET_TIME` khi board `ONLINE` và mỗi
  `clock.window_s` (§3.19). Luật kiểm của `host/commands.py` và `host/speakers.py` (trùng `id`, trùng chữ, quá 8 người,
  thiếu phiếu) được viết lại trong `api` và kiểm bằng chính các ca test của `host/tests/`, chép thành fixture. Mọi tin
  xuống qua một cửa của module `mqtt`, kiểm bằng schema sinh từ `contracts/` như tin lên; cầu tắt thì cửa ấy trả lỗi
  `BROKER_DOWN`, không im lặng.
- **Bộ lệnh của một board.** Bộ lệnh là bản ghi `CommandSet`; chữ của nó qua đúng luật của `host/commands.py`: schema
  `command_set`, không hai lệnh trùng `id`, không hai lệnh trùng chữ sau khi chuẩn hoá NFC, gập hoa thường, gộp khoảng
  trắng (khác dấu thanh là hai lệnh). Gửi một bộ tới một hay nhiều board là đăng retained lên `down/commands` của từng
  board với `version` là giờ Unix lúc gửi, để bản retained board nhận lại khi nối lại không thành bộ mới; board offline
  nhận khi nối lại. `Device` nhớ bộ, `version` và lúc gửi; board từ chối thì nó gửi `up/event` `ERROR` mã `COMMANDS_*`,
  `api` ghi mã ấy vào `commandsRefusal` (kèm lệnh nếu có) và web hiện ngay. Sửa một bộ thì các board đang dùng nó thành
  "chưa có bản mới" cho tới khi gửi lại; trang của bộ có nút gửi bản mới tới mọi board ấy. Gửi đi từ ba chỗ: thẻ Bộ lệnh
  của một board, trang của bộ, và thao tác hàng loạt trên danh sách Thiết bị.
- **Nhận máy: người dùng cuối tự lấy board về tài khoản của mình** (chủ repo chọn 04/12). Một board có đúng một chủ, một
  tài khoản `USER` giữ được nhiều board. Bằng chứng "tôi đang cầm board này" đến từ chính board, không từ mã in sẵn:
  1. Người dùng mở trang của board (§10.7) để cài Wi-Fi, rồi bấm **Liên kết tài khoản**. Board gửi `up/claim`.
  2. `api` trả `down/claim`. Board chưa có chủ thì nhận một **link nhận máy** dùng một lần, hạn `CLAIM_CODE_MINUTES`
     (10 phút), trang của board hiện link ấy thành một nút bấm: không QR, không mã phải gõ, vì người dùng đang cầm chính
     điện thoại mở trang (chủ repo 05/12); mỗi lần xin làm link cũ của board ấy hết hiệu lực. Board đã có chủ thì nhận
     `OWNED` và trang nói board đã liên kết, không nói với ai.
  3. Link mở trang **Nhận máy** của hệ web. Chưa có tài khoản thì tạo ngay ở đó (tên, số điện thoại, mật khẩu; email và
     địa chỉ không bắt buộc): **đăng ký chỉ tồn tại sau một link còn hiệu lực**, nên hệ không có cửa đăng ký mở. Có rồi
     thì đăng nhập bằng email hay số điện thoại, và một lần bấm ấy nhận luôn board: board thứ hai trở đi về cùng tài
     khoản như thế.
  4. Xác nhận: board thành `ACTIVE` (đang `PENDING` thì coi như được nhận), chủ là tài khoản ấy; link bị tiêu ngay lúc
     đó. Chỉ vai `USER` làm chủ board; `ADMIN`, `ENGINEER` mở link thì được chỉ sang trang Thiết bị.

  Trong lúc firmware chưa có trang của board (E16-T36), `ADMIN` hay `ENGINEER` tạo đúng loại link ấy từ trang một board
  chưa có chủ (hạn `CLAIM_LINK_HOURS`, 72 giờ) và gửi cho người nhận máy. Đường gán tay vẫn nguyên: `ADMIN`, `ENGINEER`
  đặt hay bỏ chủ của mọi board bất cứ lúc nào; bỏ chủ rồi thì board mất mật khẩu cài đặt, trang về các bước Lần đầu, và
  board xin được link mới.
- **Cài đặt board từ xa** (chủ repo 05/12): trang một board có thẻ **Cài đặt board** cho chủ và quản trị, dùng được ở bất cứ
  đâu vì lệnh đi qua máy chủ; trang của board vẫn giữ lần đầu, liên kết tài khoản và thu mẫu, vốn cần đứng cạnh board.
  - Âm lượng: thanh kéo, `SET_CONFIG speak/volume` (`POST /devices/:id/volume`); board báo mức đang chạy ở `volumePercent`
    của `heartbeat`. Không có ngưỡng model (§10.4).
  - Wi-Fi: mạng đang nối với sóng, mạng đã nhớ, mạng quét được, nút quét lại, nối mạng khác (hộp nhập mật khẩu), quên một
    mạng không đang nối, thông tin mạng (IP, router, DNS, kênh, bảo mật). Lệnh `WIFI_SCAN`, `WIFI_JOIN`, `WIFI_FORGET`
    (`POST /devices/:id/wifi/scan|join|forget`); board báo `up/wifi`, `api` giữ ở `DeviceSnapshot.wifi` và đẩy qua socket.
    Đổi mạng từ xa chỉ được giữ khi board nối lại được broker (§7.2).
  - Mật khẩu Wi-Fi qua `api` một lần: không log, không lưu, không vào kiểm toán; dòng kiểm toán chỉ ghi tên mạng.
- **Người nói của một board** (§3.17). `api` nghe `up/speakers` (bản danh sách board giữ) và gửi `down/speakers`. Board đã
  có chủ: danh sách kiểm giọng **là người dùng của board còn phiếu `SPEAKER_ID`** (§10.7, chủ repo 07/12): `id` là mã người
  nói, `name` là tên; `api` gửi lại nó mỗi khi người dùng hay phiếu của họ đổi, giữ cờ kiểm giọng board đang giữ, nên sửa tên
  giữ dấu giọng, xoá người hay rút phiếu của họ là board xoá dấu giọng của họ, và người mới chưa có dấu giọng tới khi đăng ký. Một người chỉ khai một lần cho cả thu mẫu lẫn kiểm giọng.
  Thẻ Người nói của trang board hiện danh sách ấy: kiểm giọng bật hay tắt, mỗi người có dấu giọng chưa. Kiểm giọng bật mà chưa ai
  có dấu giọng (model `speaker` hay khuôn danh sách đổi thì board bỏ mọi dấu giọng) thì thẻ báo board đang từ chối mọi lệnh và cách gỡ. Quản trị và chủ board
  bật, tắt kiểm giọng; đổi tên và bỏ người đi đường của người dùng (như sửa, xoá ở trang board). Board chưa có chủ (board bàn
  thử) giữ danh sách công cụ host gửi (`make speakers`), thẻ Người nói đổi tên, bỏ người trên chính danh sách ấy. Ô người nói
  trên board mang đúng mã của sổ người đọc mẫu, `spk_` và 3–5 chữ số (§6.2), nên mọi người có phiếu `SPEAKER_ID` vào được
  danh sách kiểm giọng, cả khi mã đã qua `spk_999`. `version` là giờ Unix lúc gửi, nâng quá bản board đang giữ như bộ lệnh. Khi học giọng bật, thẻ ấy thêm các nhóm giọng máy chủ gom từ tiếng lệnh để nghe lại, đặt tên, xoá.
- **Ảnh, nhận diện, nhật ký và cảm biến của board C** (§3.19). Một lần chụp có đúng hai loại (chủ repo 04/12): `PHOTO`
  là ảnh, khung của `detect` và số đo cảm biến lúc chụp; `JOURNAL` thêm lời ghi chú. Bản ghi `DETECT` mà firmware cũ để
  lại trên thẻ là một `PHOTO`, không bao giờ bị từ chối, vì bản ghi bị từ chối thì board gửi lại mãi. Module `mqtt` thay
  `srhost.vision` ở sản phẩm, mọi tin của một board xử lý lần lượt như mọi tin khác của nó:
  1. Ghép khúc `up/image` cờ `full` và `up/note` theo khuôn khúc của `vision.yaml`, trong bộ nhớ của `api`. Khúc sai
     magic, phiên bản hay crc32, hay của tệp lớn hơn `CAPTURE_FILE_MAX_BYTES`, bị bỏ và ghi log; khúc `preview` không lưu.
     Tệp ghép xong mà không đúng `total_bytes` thì bỏ. Tệp dở quá một phút kể từ khúc mới nhất thì quên, nên mạng chậm mà còn
     gửi thì ảnh vẫn tới: board gửi lại cả lần chụp sau `outbox.retry_s`.
  2. Tệp đủ khúc vào bucket `captures` dưới `<deviceId>/<sha256>.jpg` hay `.wav`, nên tên `boot`, `captureSeq` cấp lại
     sau khi mất NVS không ghi đè ảnh cũ. `CaptureArrival` nhớ tệp mới nhất của mỗi tên, và cả `up/record`.
  3. Bản ghi tới là có `Capture` ngay, cùng `Detection`, `quality` và `sensors` của nó, trong một giao dịch. Ảnh hay ghi chú đã
     tới đúng cỡ thì gắn luôn; phần chưa tới để trống, web ghi "đang tới", và tự gắn khi tới, báo trang qua socket. Nên một
     ảnh trễ không giữ chân chữ của ghi chú hay thông báo chụp lại (đo 15/12: ảnh tới sau bản ghi 47–90 giây, `board_c.md`
     §4.37). `down/ack` {`boot`, `captureSeq`} chỉ đi khi mọi phần bản ghi khai đã đủ: tới lúc ấy board còn giữ mục trên thẻ và
     gửi bù. Không chờ phần không còn ở đâu: ảnh mà bản ghi nói chưa gửi được cũng không lưu được (`sent`, `saved` đều sai),
     ghi chú không lưu được (`noteSaved` sai), hay phần mà bản gửi bù khai cỡ 0 vì thẻ không còn. Bản gửi bù trùng không thêm
     dòng nào, chỉ được ack lại, như host. Khúc hỏng thì không ack: board gửi lại.
  4. Board chưa nhận (`PENDING`) hay chưa có trong sổ: không lưu, không ack, như sự kiện và telemetry; mục nằm trên thẻ
     tới khi board được nhận.

  `up/sensors` thành `SensorReading` và `DeviceSnapshot` (E16-T30). Ghi chú của lần `JOURNAL` vào hàng `transcribe`
  như mẫu (§10.8): chữ có mốc giây gắn vào `Capture`, để tìm và nghe theo phụ đề; trước khi `asr` trả lời chữ để trống và
  web nói chưa có. Web
  gửi `CAPTURE` (`PHOTO` hay `JOURNAL`) qua `down/cmd` như `make photo` và `make journal`, và lần chụp mới tới web qua
  socket.io.

  **Mỗi board một lệnh chụp, và web nói đúng điều board đã làm** (chủ repo 08/12: bấm dồn Chụp ảnh, hay Chụp ảnh rồi ngay
  Ghi nhật ký). Board từ chối mọi lệnh chụp tới lúc camera còn bận (`VISION_BUSY`, không xếp hàng, §5.3): một ảnh giữ
  camera vài giây, một mục nhật ký giữ tới hết lời ghi chú. Chỉ gửi rồi báo "đã gửi" thì web nói sai mỗi lần board bỏ lệnh. Luật:
  - `api` giữ một khoá cho mỗi board (`capture:<deviceId>` ở Redis, đặt bằng `SET NX`) từ lúc gửi `CAPTURE`. Lần bấm sau,
    của bất kỳ ai, nhận `409 VISION_BUSY` ngay, không có lệnh MQTT hay dòng kiểm toán nào.
  - `api` chờ câu trả lời của board, tối đa `CAPTURE_ANSWER_SECONDS`, rồi mới trả lời request:
    - sự kiện `CAPTURE`, tức ảnh đã chụp: `202` với `state` `TAKEN`;
    - `ERROR` `VISION_BUSY` (board đang bận việc khác: lệnh nói, lần Thu của trang board) hay `CAMERA_FAIL`: `409` với mã
      ấy, và khoá mở;
    - hết giờ chờ: `202` với `state` `WAITING`, khoá giữ tới hết hạn.
  - Ảnh (`PHOTO`) mở khoá ngay khi có câu trả lời. Nhật ký (`JOURNAL`) giữ khoá tới khi bản ghi của chính lần chụp ấy về,
    tức lời ghi chú đã xong, tối đa `NOTE_MAX_S` cộng giờ chờ, vì suốt lúc ấy board còn bận. Redis không trả lời thì lệnh
    vẫn đi, không khoá.
  - Trang giữ cả các nút lệnh nhanh ở trạng thái chờ tới khi `api` trả lời, rồi nói đúng điều đã xảy ra: đã chụp, đang ghi
    lời ghi chú, board đang bận, camera hỏng, hay board chưa trả lời.

  `ADMIN` xoá lần chụp theo lô (`POST /captures/delete`, tối đa `BATCH_MAX` mã): `api` tìm các mã trong phạm vi người gọi,
  xoá `Capture` (kéo theo `Detection`) và `CaptureArrival` của cùng tên trong một giao dịch, ghi một dòng kiểm toán
  `capture.delete` mang các mã, rồi xoá tệp ảnh, ghi chú khỏi `captures`; tệp nào MinIO không xoá được thì ghi log, dòng
  đã mất nên tệp ấy không còn ai trỏ tới. Lần chụp đã xoá không hiện lại: dưới tên nó còn một dòng `CaptureArrival` loại `RECORD`
  rỗng, nên board gửi bù gì của nó (lần chụp còn thiếu phần lúc xoá, hay ack lạc mất) thì `api` chỉ ack để board bỏ dấu, không lưu
  gì. Tên ấy cấp lại ở lượt khác, tức bản ghi khác `uptimeMs`, là một lần chụp mới. Tệp trên thẻ còn nguyên.

### 10.7 Thu mẫu: qua board, và kho nhập

**Hệ web giao việc cho board, người dùng của board thu ở board** (chủ repo 05/12, 07/12). Board là micro: người thu đứng
cạnh board, mở trang của chính board trên điện thoại, chọn tên mình trong danh sách người dùng của board rồi bấm **Thu** và
**Dừng**. Hệ web giao **việc** cho nhiều
board cùng lúc, không giao cho từng người: người ở văn phòng không biết ai sẽ đứng thu ở mỗi board, và gõ tay hồ sơ từng
người cho từng board thì không bao giờ xong (chủ repo 05/12). Hệ web gửi việc xuống từng board, báo chủ board, và theo dõi
tiến độ. Thu bằng micro của board là nguồn chính, vì model được chọn bằng số trên tập thu qua board (CLAUDE.md §4.3). Không
thu trên điện thoại (chủ repo 05/12): mọi mẫu giọng thu qua micro của board.

**Câu để thu đi theo các bộ** (chủ repo 17/12: "chọn bộ lệnh chọn board abc bị ngu"). Mọi câu một board phải nghe đều là câu để thu:
lệnh của mọi bộ, câu gọi của mọi loại việc nằm trong một bộ, và các cách nói trong lượt (`words` của `journal.yaml`) khi có bộ việc.
Lưu một bộ hay một loại việc thì `api` tự thêm câu còn thiếu vào `Phrase`, và soát lại lúc khởi động, nên không ai chép câu từ bộ
sang. Câu đã rời mọi bộ giữ mẫu của nó và nằm ở lựa chọn "Không bộ nào dùng"; chưa có mẫu thì xoá được. Chỉ từ đánh thức và câu gần
giống là nhập tay.

**Trang Giao thu** (`/record/give`, E16-T51, E16-T75). `ADMIN`, `ENGINEER` mở từ nút **Giao thu** của mục Thu mẫu, hay từ thẻ Người
thu trên board này (board ấy chọn sẵn). Một trang, ba thẻ theo thứ tự chọn, và một thanh ở đáy luôn nói việc thành ra sao:
- **1 · Thu ở board nào.** Các board thu được (đã trong sổ, có tính năng `samples`, §10.6), mỗi dòng: bộ board đang dùng, việc thu
  đang có và tiến độ. Board chưa liên kết tài khoản có trong danh sách nhưng không chọn được, kèm lý do (chủ repo 07/12). Chỉ có một
  board thu được thì nó chọn sẵn. Từ tám board trở lên mới hiện ô tìm và bộ lọc (trạng thái, dự án, chip); **Chọn cả N board** chọn
  mọi board khớp bộ lọc, tới `BATCH_MAX`.
- **2 · Thu câu nào.** Một cây tick (`GET /phrases/choices`): **Từ đánh thức**, mỗi từ một dòng kèm số câu gần giống đi cùng; rồi mỗi
  **bộ lệnh** một dòng, tick cả bộ hay mở ra bỏ từng câu. Một câu có ở hai bộ là một câu: tick ở đâu cũng thế và chỉ đếm một lần. Chọn
  sẵn đúng những câu các board đã chọn đang nghe, cùng các từ đánh thức đã có câu gần giống; người dùng đã sửa tay thì đổi board không
  đổi lại. Thêm từ đánh thức hay câu gần giống ngay tại đó, dán mỗi dòng một câu.
- **3 · Đọc thế nào.** Đọc kiểu nào (chọn nhiều trong bảy kiểu, mỗi kiểu nói rõ cách đọc và đứng cách board bao xa: Bình thường, To,
  Nhỏ, Trầm, Bổng cùng cách board khoảng 1 m, Xa khoảng 2 m, Gần một gang tay, khoảng 20 cm; mặc định `SAMPLE_STYLES`), và mỗi câu mỗi
  kiểu mấy lần (1, 2 hay 3, mặc định `SAMPLE_TAKES`).
- **Thanh đáy**: mấy board, mỗi người đọc bao nhiêu lần và chừng bao nhiêu phút (10 giây một lần thu), từ bản xem trước của `api`
  (`POST /recording/work` với `dryRun`), hỏi lại mỗi khi lựa chọn đổi, nên web không tự tính. Còn thiếu gì thì thanh nói thứ ấy thay cho
  số. Nút **Giao thu** giao ngay; chỉ hỏi lại khi có board đang có việc chưa xong, vì việc mới thay nó.

`POST /recording/work` nhận đúng các câu phải đọc (`phraseIds`, câu `WAKE` và `COMMAND`). **Câu gần giống câu đánh thức** (chủ repo
08/12: "thu 1 từ thì cần thu thêm nhiều từ phát âm giống để cho vào train bên ngược lại, giống như wake đang train"; "ít hơn số lần
đọc cũng được nhưng phải có để test, train") tự đi cùng: việc có một câu đánh thức thì kèm các câu `WAKE_NEAR` đang dùng của chính câu ấy,
không kèm của từ khác. Mỗi câu gần giống đọc **một lần**: câu thứ k đọc ở kiểu thứ k mod số kiểu, nên cả bộ trải đủ các kiểu mà mỗi câu
chỉ tốn một lần thu. Mọi người thu đều đọc đủ bộ, nên chia theo người nói (§10.9) thì `train`, `val`, `test` đều có câu gần giống. Từ
đánh thức chưa có câu gần giống nào thì dòng của nó nói thế: board dễ thức nhầm với câu nghe na ná.

Giao xong, mỗi board có đúng một **việc thu** (`BoardWork`: các câu, các kiểu, số lần); việc mới thay việc cũ chưa xong của board ấy:
việc cũ và các phiên còn mở của nó đóng, mẫu đã thu vẫn giữ. Board không nhận được thì bị bỏ kèm lý do (`DEVICE_NOT_FOUND`,
`BOARD_NO_PAGE`, `BOARD_NO_OWNER`). Người thu đã có tên trên board và còn phiếu được mở phiên của việc mới ngay. `api` gửi việc xuống
từng board và báo chủ board bằng việc `SAMPLE_REQUEST` (§10.11).

**Người dùng của board** (E16-T53, chủ repo 07/12, thay cách ghi tên lúc thu của 05/12). Chỉ board đã liên kết tài khoản
mới thu: board chưa có chủ không có tab Thu mẫu, Giao thu bỏ nó với `BOARD_NO_OWNER`, và `api` từ chối mọi việc người dùng
của nó (`NO_OWNER`). Người thu là **người dùng của board**, một danh sách chủ board giữ ở **Cài đặt › Người dùng** trên trang
board, sau mật khẩu cài đặt, nên chỉ người cầm mật khẩu thêm bớt người; nhập một lần, lần thu sau chỉ chọn tên, và quản trị
thấy đủ danh sách trên hệ web. Tối đa 8 người, trần của `sample_plan`. Mỗi người: tên, năm sinh (không bắt buộc), giọng nam
hay nữ, giọng vùng (Bắc, Trung, Nam); lúc thêm, người ấy tích ô đồng ý: "Tôi đồng ý cho board nhận ra giọng tôi và dùng giọng
đọc của tôi để dạy và thử máy nghe lệnh. Tôi có thể xin xoá giọng bất cứ lúc nào." Trang gửi `web_action` `PERSON_ADD`, `PERSON_EDIT` hay
`PERSON_REMOVE` kèm `token` của phiên Cài đặt; board gửi `up/recorder` (`recorder_ask`, `op` `ADD`, `EDIT` hay `REMOVE`, mã
`spk_NNN` với `EDIT` và `REMOVE`); `api` là gốc của danh sách và trả `down/recorder` (`recorder_answer`, `op` của lời hỏi và
`state`):
- `ADDED` kèm mã: `api` tạo người nói (tên, giới, vùng, năm sinh), phiếu `TRAINING`, `EVALUATION` và `SPEAKER_ID` ký hôm
  nay, không hạn, `scope` là `BOARD_PAGE`, người ghi là chủ board, vì người dùng của board cũng là danh sách kiểm giọng; đưa vào danh sách người dùng của board; board đang có việc thì mở ngay phần
  của người ấy, chủ board là người mở. Cùng tên (gập hoa thường và khoảng trắng, giữ dấu), cùng giới và cùng vùng là cùng
  một người khi người ấy đang ở danh sách của board này hay của board khác cùng chủ: không tạo người mới, để một người chỉ có
  một mã và phép tách theo người nói (§1.3) không vỡ; phiếu hết hiệu lực thì thêm phiếu mới. Người khớp chỉ có trong số người
  chủ ấy đã xoá thì là **một người mới** nối về người cũ (`formerId`), đăng ký giọng lại từ đầu (chủ repo 18/12, §10.18).
- `EDITED`: sửa tên, năm sinh, giới, vùng của người ấy (người nói có thể thu ở board khác, nên sửa là sửa người ấy).
- `REMOVED`: gỡ người ấy khỏi danh sách của board, board xoá mẫu giọng chip của họ; phần còn mở của họ ở board này đóng.
  Máy chủ giữ nguyên người ấy: mẫu đã thu, phiếu, dấu giọng máy chủ, tên trên lời ghi chú cũ; hệ web ghi họ đã thôi dùng board
  (`removedAt`, §10.18). Xoá giọng vẫn là việc của quản trị ở trang Người thu.
- `FULL`: board đã có 8 người dùng. `NOT_FOUND`: mã không có trong danh sách của board. `NO_OWNER`: board chưa có chủ.
- `REFUSED`: tên rỗng hay dài quá 32 ký tự, giới hay vùng lạ, năm sinh ngoài khoảng, hay thêm mà không đồng ý.

Mỗi thay đổi làm `api` gửi lại `sample_plan` và danh sách kiểm giọng (`down/speakers`), nên danh sách trên trang luôn là
danh sách của máy chủ. Không lời trả lời nào
trong 15 s thì trang báo và cho thử lại; board chưa nối máy chủ thì trang nhận `PERSON_OFFLINE`. Người nói tạo trên board có
ở trang Người thu như người khác: quản trị sửa tên, rút phiếu, xoá giọng ở đó.

**Người thu của board** (`DeviceRecorder`, chủ repo 05/12: một board một chủ, nhiều người thu). Người thu vào danh sách của
board chỉ qua Cài đặt › Người dùng trên trang board; không ai gõ hồ sơ người thu trên hệ web. Thẻ **Người thu trên board này**
của trang một board: việc thu đang có (câu × kiểu × lần, lúc giao) với **Giao thu** (trang Giao thu, board này chọn sẵn) và
**Huỷ việc thu**; mỗi người với giới, vùng, phiếu còn hay hết hiệu lực, kiểu đọc đang tới và tiến độ; mỗi dòng có Xem việc
thu và Gỡ khỏi board (đóng phiên đang mở của người ấy trên board, kể cả khi gỡ từ trang người nói). Chủ board chỉ xem. Đổi
chủ (§10.7) đóng việc thu của board và các phiên còn mở, ghi mọi người của danh sách là đã thôi dùng board (§10.18), như giọng.

**Việc thu của một board** (`down/sample_plan`, retained). `version` tăng mỗi lần gửi; `seconds` là trần một mẫu,
`SAMPLE_MAX_SECONDS` trong trần 30 của hợp đồng; `work` (số câu, số kiểu, số lần mỗi câu mỗi kiểu, số câu gần giống `near`,
mỗi câu một lần) có khi board có việc thu;
`people` là cả danh sách người dùng của board còn phiếu, có cả khi không có việc, tối đa 8 người, mỗi người mang mã
`spk_NNN`, tên, giới, vùng, năm sinh khi có; mỗi người có phần trong việc đang có mang tối đa 16 ô còn trống kế tiếp của phiên: câu, kiểu đọc, lần, `takeId`, và `again` khi ô ấy từng bị bỏ. Ô xếp theo kiểu đọc trước, rồi câu, rồi lần,
câu gần giống của kiểu ấy sau các câu:
người thu đọc mọi câu của một kiểu rồi mới sang kiểu kế, không chạy tới chạy lui giữa xa và gần. Mỗi ô đưa xuống là một
`BoardTake` `PLANNED`, `id` của nó là `takeId`; ô đã có mẫu giữ (`ACCEPTED`, `REVIEW`, `PENDING`) rời danh sách. `api` gửi
lại việc thu khi giao, khi danh sách người dùng đổi, khi một mẫu tới hay được kiểm, khi phiên hay việc đóng, khi phiếu bị
rút; board không có việc thì gửi việc không `work`, không ô, vẫn đủ người dùng. Board kêu một tiếng ngắn khi có việc mà trước đó không có.

**Kết quả của một mẫu** (`down/sample_result`): `takeId`, `verdict` (`ACCEPTED`, `REJECTED`, `REVIEW`, `FAILED`), lý do
(`NOTHING_HEARD`, `WRONG_WORDS`, `PERSON` của §10.8, hay mã khi mẫu không được giữ: `SLOT_TAKEN`, `CONSENT_MISSING`,
`WAV_INVALID`) và chữ máy nghe. `api` gửi khi một mẫu `BOARD` được kiểm hay được duyệt, và khi một mẫu tới mà không giữ
được.

**Trang của board** (chủ repo 03/12): S3 làm ở repo này, S31 ở repo `esp-sr-s31`, nơi có thêm tai nghe Bluetooth
(ADR-1002 của repo ấy). Người dùng không biết và không cần biết địa chỉ IP (chủ repo 05/12); ba lối vào, không lối nào gõ
IP:
1. Hệ web: thẻ Trang của board có nút **Mở trang của board**, trỏ tới `http://<ip>/` từ `ip` của `up/status`; điện thoại
   chỉ cần cùng Wi-Fi với board. `USER` không thấy địa chỉ, quản trị thấy nó trên nút. Thẻ đọc từ trên xuống: mật khẩu
   cài đặt, địa chỉ, một câu nói trang mở thế nào, rồi các nút rộng bằng thẻ (Mở trang của board, Đổi mật khẩu cài đặt);
   board offline thì thay nút mở bằng câu "Mở được khi board online", không có nút mờ.
2. Tên: board trả lời `esp-sr-<4 ký tự cuối của mã board>.local` qua mDNS, cùng tên với Wi-Fi riêng in trên nhãn
   (§7.2). iPhone và máy tính hiểu `.local`; Android tuỳ máy, nên đây là lối phụ.
3. Board không có mạng: Wi-Fi riêng, nối vào là trang tự bật lên.

- **Vào trang**: board đã có mật khẩu cài đặt thì trang có hai tab. **Thu mẫu** mở ngay, không hỏi gì (chủ repo 05/12):
  board chỉ thu câu hệ web đã giao, và kêu hai tiếng, sáng đèn trước mỗi lần thu, nên người đứng cạnh luôn biết.
  **Cài đặt** hỏi **mật khẩu cài đặt** 6 số (trong code và hợp đồng gọi là PIN, `web/pin`). Board có mật khẩu **chỉ khi có
  chủ** (chủ repo 05/12): người dùng nhận board qua link hay quản trị gán chủ thì `api` đặt mật khẩu và hiện nó ở thẻ Trang
  của board cho chủ và quản trị; bỏ chủ thì `api` xoá nó. Board chưa có chủ, kể cả board quản trị đã duyệt vào sổ, không có
  mật khẩu, vì người cầm board không có chỗ nào xem. **Đổi mật khẩu** (chủ repo 18/12: "board online mới cho
  đổi, offline không cho đổi, không thấy xác nhận từ máy thì về mật khẩu cũ") chỉ làm được khi board online bằng firmware
  chính; board offline hay đang ở app cứu hộ, vốn không nhận lệnh cài đặt, thì web khoá nút đổi và `api` trả `DEVICE_OFFLINE`.
  `api` gửi `SET_CONFIG` `web/pin` mã mới rồi chờ board xác nhận đã ghi NVS: sự kiện `CONFIG` mang tên khoá ở `code` viết hoa (`WEB_PIN` cho
  `web/pin`), không mang giá trị, trong `CONFIG_ANSWER_SECONDS`. Có xác nhận thì `api` giữ và hiện mã mới. Board từ chối
  (`CONFIG_REFUSED`, `CONFIG_NOT_SAVED`) hay hết giờ thì `api` giữ mã cũ, gửi lại mã cũ để board lỡ ghi muộn cũng quay về, và
  trả mã từ chối hay `BOARD_NO_ANSWER`; firmware chưa có sự kiện `CONFIG` vì thế không đổi được mật khẩu tới khi cập nhật.
  `api` vẫn gửi mã đang giữ, hay 0 khi không có, mỗi lần chủ đổi và mỗi lần firmware chính báo `ONLINE`, để board vừa mất NVS
  có lại mã; app cứu hộ báo `ONLINE` thì không gửi. Nhận lại đúng
  mật khẩu đang có thì board không xoá phiên Cài đặt đang mở, và NVS bỏ qua lần ghi trùng giá trị. Giao diện không dùng
  chữ PIN. Board không có mật khẩu, tức chưa có chủ, thì trang chỉ là các bước Lần đầu, không tab Thu mẫu: phải liên kết
  tài khoản mới thu (chủ repo 07/12). Thu không hỏi mật khẩu, còn danh sách người thu nằm sau mật khẩu, ở Cài đặt.
- **Lần đầu** (E16-T26, E16-T36, chủ repo 05/12): board chưa có Wi-Fi thì phát Wi-Fi riêng `esp-sr-<4 ký tự cuối của mã
  board>` (§7.2), mở, và trả mọi tên miền về chính nó, nên điện thoại nối vào là trang tự bật lên. Board chưa có mật khẩu
  cài đặt nên trang không hỏi gì: bước 1 Wi-Fi (board tự quét, người dùng chọn mạng và gõ mật khẩu, mạng ẩn thì gõ cả
  tên), board thử rồi mới lưu (§7.2), nối được thì trang báo địa chỉ mới; bước 2 **Liên kết tài khoản** (§10.6): trang
  xin link ngay khi board nối được máy chủ, rồi hiện một nút mở link nhận máy, không QR. Link chỉ mở được khi điện thoại
  có Internet, Wi-Fi riêng của board thì không: Wi-Fi riêng tắt một phút sau khi board nối được mạng nhà, điện thoại tự
  về Wi-Fi nhà, trang giữ nút và địa chỉ mới khi mất kết nối với board; trang mở qua Wi-Fi riêng nói vậy ngay dưới nút,
  kèm số giây còn lại. Người dùng bấm, tạo tài khoản bằng số điện thoại hay đăng nhập; board có chủ thì `api` đặt mật
  khẩu cài đặt và trang chuyển sang hai tab. Board chưa có chủ thì trang mở qua mạng nhà cũng vào thẳng bước 2. Bấm
  mạng đang nối hay nút (i) của nó mở thông tin mạng, như ở Cài đặt.
- **Board mất mạng** (tự quyết 05/12): board đã có mạng mà `NET_WIFI_SETUP_AFTER_S` (5 phút) không nối được mạng nào thì
  bật Wi-Fi riêng (§7.2) và vẫn thử lại các mạng đã nhớ. Board chưa có chủ thì trang là Lần đầu như trên. Board có chủ thì
  tab Cài đặt mở thẳng phần Wi-Fi, không có nhãn Bước 1, không hỏi mật khẩu cài đặt: điện thoại đang nối
  Wi-Fi riêng của board không lên được web để xem mật khẩu. Trong lúc board không có mạng, ai đứng cạnh cũng quét và nối
  được mạng cho nó (board trả lời `SCAN`, `JOIN` không cần phiên), vì board không mạng thì không làm được gì và người đứng
  cạnh là chủ hay người chủ nhờ; quên mạng và mọi cài đặt khác vẫn cần mật khẩu. Nối được thì Wi-Fi riêng tắt sau một
  phút và trang về như thường.
- **Đổi chủ** (tự quyết 05/12): đổi chủ là trao board, không phải reset. Board giữ mạng đang nối và các mạng đã nhớ,
  vẫn chạy như thường; trang không bao giờ hiện mật khẩu Wi-Fi, chủ mới muốn thì tự quên mạng.
  - Tháo chủ: `api` xoá mật khẩu cài đặt và gửi 0; trang về các bước Lần đầu với Bước 1 đã có mạng, để người khác nhận.
  - Gắn chủ cho board chưa có chủ: `api` đặt mật khẩu mới và gửi; trang về hai tab.
  - Đổi chủ A sang B: như tháo rồi gắn, nên mật khẩu đổi và phiên Cài đặt đang mở của A đóng; A không còn biết mật
    khẩu của board B.
  - Mọi lần đổi chủ (gắn, đổi, tháo), `api` gửi `down/speakers` rỗng: board xoá dấu giọng của người nhà chủ cũ hay của
    nhóm văn phòng, vì giọng là dữ liệu cá nhân (§1.4) (E16-T42).
  - Dữ liệu trên hệ web theo người, không theo board (chủ repo hỏi 05/12): mỗi bản ghi mang `ownerId`, và `USER` thấy đúng
    bản ghi mang mình. Ảnh và nhật ký cùng lời ghi chú, khung, cảm biến lúc chụp lấy chủ **lúc chụp** từ lịch sử chủ
    (`DeviceOwnership`, một dòng mỗi lần đổi chủ), vì board gửi bù từ thẻ có khi sau lần trao; sự kiện, cảm biến và
    telemetry tới ngay nên lấy chủ lúc tới. Đổi chủ A sang B thì A vẫn xem những gì board làm thời A, B chỉ thấy từ lúc B
    nhận; trao qua lại vẫn đúng; bản ghi lúc board chưa có chủ chỉ quản trị thấy. Board chưa trao lần nào là của chủ hiện
    tại từ đầu.
  - Thông báo về board đi theo chủ (§10.11): việc đang mở của board chuyển sang chủ mới, dòng của chủ cũ ghi Đã chuyển,
    và board ấy thành ẩn trong mọi thông báo cũ của họ.
  - Thẻ Người nói trên web bỏ danh sách cũ ngay lúc trao, chờ board báo danh sách mới (E16-T42).
- **Thu mẫu** (E16-T27, E16-T53), chỉ ở board đã có chủ: board có việc thì trang hiện mỗi người phải thu bao nhiêu (câu ×
  kiểu × lần) và danh sách người dùng của board từ `sample_plan` để chọn, không ô ghi tên; danh sách trống thì "Chưa có người
  dùng nào" kèm nút sang Cài đặt › Người dùng; không có việc thì "Chưa có việc thu nào". Người thu chọn tên mình, trang hiện
  ô kế tiếp: câu to,
  nhãn kiểu đọc kèm lần và khoảng cách (như "Kiểu xa · lần 2", "Lùi ra cách board khoảng 2 m") và lời nhắc cách đọc;
  người thu chuyển sang kiểu khác thì ô đầu của kiểu ấy hiện khung "Đổi sang kiểu …" nói chỗ đứng mới trước khi bấm Thu
  (ô đầu tiên của người ấy không có khung, vì nhãn kiểu đã nói chỗ đứng). Bấm **Thu**: board kêu hai tiếng rồi thu sau AFE, trang hiện Đang thu
  với đồng hồ đếm giây; bấm **Dừng thu** khi đọc xong, tới `seconds` thì
  tự dừng (§3.19). Mẫu đi như mục nhật ký không ảnh, `sampleId` là `takeId`; trang hiện đang gửi, đang kiểm, rồi **đạt**
  hay **thu lại** kèm lý do khi `sample_result` về, rồi ô kế tiếp. Mất mạng tới máy chủ vẫn thu được: mẫu nằm trên thẻ và
  đi khi có mạng lại, kết quả về sau.
- **Khung trang theo iPhone** (chủ repo 05/12): màn gốc có tiêu đề lớn, trang con có thanh trên với ‹ quay về; nhóm bo
  góc trên nền xám, dòng cao 44 px, đường kẻ lùi vào, tên nhóm chữ nhỏ ở trên và lời giải thích ở dưới nhóm. Board đã có
  mật khẩu cài đặt thì thanh tab ở đáy có **Thu mẫu** và **Cài đặt**. Mật khẩu cài đặt nhập như mã mở máy: 6 chấm, đủ 6 số
  thì gửi, sai thì chấm rung và xoá. Lần đầu mang tiêu đề **Cài đặt lần đầu** (không trùng tab Cài đặt) và hai nhóm
  **Bước 1 · Wi-Fi** và **Bước 2 · Liên kết tài khoản**; nối được mạng thì Bước 2 nằm ngay dưới mạng đang nối, các mạng
  khác xuống sau nó, để việc kế tiếp không bị danh sách mạng đẩy khỏi màn. Board có chủ mà mất mạng thì tiêu đề là
  **Cài đặt**. Nhãn trạng thái dưới tiêu đề nói đúng một trong bốn: Chưa có Wi-Fi, Chưa nối máy chủ, Đã nối máy chủ, Mất
  kết nối với board (không dùng "đang nối" cho trạng thái đã nối). Trang mở qua Wi-Fi riêng khi board đã vào mạng nhà
  thì địa chỉ mới chỉ nói một lần, trong khung giải thích. Một việc người dùng bấm (Thu, Dừng thu, nối mạng, quên mạng,
  thêm, sửa, xoá người dùng, âm lượng, Bluetooth) lúc trang mất kết nối với board thì một hộp nói vậy, không lặng im; việc trang tự hỏi
  (quét Wi-Fi, xin link) thì không.
- **Cài đặt** (E16-T26), sau mật khẩu cài đặt, phiên 30 phút gia hạn mỗi lần dùng. Danh sách gốc như Cài đặt của iPhone,
  mỗi dòng một icon màu, tên, giá trị và dấu ›: **Wi-Fi** (mạng đang nối), **Bluetooth** chỉ ở S31, **Người dùng** (số người;
  trang con liệt kê từng người với giới, vùng, năm sinh, bấm một người mở tấm trượt sửa có dòng **Giọng** với **Đăng ký giọng**
  (§10.18) và **Xoá người này** hỏi lại, dòng
  **Thêm người dùng** mở tấm trượt thêm có ô đồng ý, mờ khi đủ 8 người), **âm lượng** là thanh
  kéo ngay trong nhóm, mức phần trăm ở đầu nhóm (thả tay thì board kêu một tiếng ở mức mới), **giới thiệu** (mã board, bản firmware, nối máy chủ
  chưa) và **khoá cài đặt**. Trang là của người dùng cuối nên không có gì của kỹ sư (chủ repo 05/12): ngưỡng `wake` và
  mọi ngưỡng model, cập nhật, ảnh model, RAM chỉ `ADMIN`, `ENGINEER` chỉnh và xem, trên hệ web (§10.4); board từ chối
  mọi `SET` của trang ngoài âm lượng. Trang Wi-Fi như iPhone: mạng đang nối có dấu ✓,
  ổ khoá, icon sóng hình quạt và nút (i); nhóm **Mạng đã nhớ**; nhóm **Mạng** (các mạng quét được còn lại) có vòng xoay khi
  đang quét; dòng **Khác…** để gõ tên mạng ẩn. Bấm một mạng lạ có mật khẩu thì một tấm trượt lên, "Huỷ" bên trái, "Kết
  nối" bên phải, để nhập mật khẩu; mạng mở hay mạng đã nhớ thì nối ngay; nối hỏng thì một hộp thông báo nói vì sao. Nút (i)
  mở **thông tin mạng**: địa chỉ IP, mặt nạ mạng, router, DNS, kênh, BSSID, kiểu bảo mật, sóng, và **Quên mạng này** (§7.2).
  Âm lượng đi đúng đường `SET_CONFIG` của máy chủ (§7.3): trang gửi, `dieu_task` áp dụng, `net_task` ghi, nên hai nơi đổi
  một giá trị như nhau. Không lên trang (tự quyết 05/12): broker, vì đổi sai là board mất đường về máy chủ mà không
  ai cầm cáp sửa được, nên chỉ đổi bằng console (`make wifi-point`, §7.2); múi giờ, vì nó chỉ đặt ngày giờ file trên thẻ,
  theo `clock.tz`; bật tắt cảm biến, vì chúng bật lúc dựng (`APP_SENSORS_ENABLE`).
  **Bluetooth chỉ có ở S31** (chủ repo 05/12): ghép tai nghe ở trang của board S31, làm ở repo `esp-sr-s31`, cùng khuôn
  với Wi-Fi: **Thiết bị của tôi** (các tai nghe đã ghép; mỗi dòng nói đã kết nối, đang kết nối, không nối được hay chưa kết
  nối, và pin khi tai nghe báo; bấm dòng chưa nối là nối, bấm dòng đang nối là hỏi **Ngắt kết nối**; (i) với **Quên thiết bị
  này**) và **Thiết bị khác** có vòng xoay lúc đang tìm (ADR-1006 của `esp-sr-s31`). S3 không dùng Bluetooth: board S3 không gửi khối ấy nên trang không có mục ấy,
  `BT_ENABLED` tắt (§6.5).
- **Liên kết tài khoản** (E16-T36, §10.6): bước 2 của Lần đầu. Trang xin khi board nối máy chủ, `svc_web` gửi `up/claim`;
  `down/claim` trả link và hạn, hay `OWNED`; không lời trả lời nào trong 15 s thì trang báo và cho thử lại; link hết hạn
  thì trang xin link mới. Board chưa nối máy chủ thì trang chờ, không gửi.
- **Board nào có trang** (05/12): `APP_WEB_ENABLE` không cần camera. Board không camera vẫn có Lần đầu và Cài đặt; tab Thu mẫu chỉ có việc khi `api` giao (board có `samples`), board khác thấy "Chưa có việc thu nào". Mặc định bật ở board C, tắt ở board B (bàn thử, cấp Wi-Fi bằng console), bật ở S31 (repo `esp-sr-s31`). Bluetooth của S31 đi qua móc chung của `svc_web`: `q_bt` (`app_bt_req_t`: tìm, ghép, quên theo địa chỉ) tới phần tai nghe của `main` fork ấy, và `svc_web_note_headset` đưa danh sách thiết bị về trang; board không có `q_bt` trả `NO_BLUETOOTH`.
- **Board nghe nói qua tai nghe mà chưa nối tai nghe** (S31; chủ repo 18/12: "tất cả thao tác thu, điều khiển voice, phát voice đều bị
  ngắt khi không có kết nối với tai nghe"). `svc_web` coi board không có đường tiếng khi trang có khối tai nghe mà không tai nghe
  nào đang nối; board S3 không gửi khối ấy nên luôn có. Lúc ấy `RECORD`, `ENROL` và `ENROL_START` bị từ chối bằng `NO_HEADSET`, trang
  khoá nút Thu và Đăng ký giọng và nói nối tai nghe ở Cài đặt. Tai nghe mất giữa chừng thì ô đang thu dừng như bấm Dừng thu, lần đăng
  ký chip đang chạy của trang bị huỷ bằng `ENROL_CANCEL`, và trang nói vì sao. Nghe và nói tự ngắt ở tầng dưới: không có khung micro
  thì `thu_task` không có bước nào, kênh thoại đóng thì `svc_speak` ghi lỗi ngay nên câu đang nói dừng và câu chờ bị bỏ (KẾ HOẠCH S31 §2).
- Trang là file tĩnh trong flash, nén gzip lúc dựng firmware; `svc_web` phục vụ nó qua `esp_http_server` và một WebSocket,
  một kết nối mỗi lúc. Trang mở sau chiếm WebSocket: `trang_task` gửi trang trước `web_error` `PAGE_TAKEN` rồi đóng socket
  của nó, và trang ấy không tự nối lại mà hiện "Trang đang mở ở máy khác" với nút Dùng ở đây, nên hai máy cùng mở không
  giành nhau mỗi lần nối lại. Lúc `link up` khối RAM nội liền lớn nhất chỉ còn 27 648 B trong khi vùng mượn của `detect` cần
  32 768 B (`measurements/board_c.md` §4.15), nên task của máy chủ web có ngăn xếp ở PSRAM (`task_caps`), bộ đệm ở PSRAM,
  và `detect` đo lại khi trang bật (E16-T24) 🔬. Khi Wi-Fi riêng bật, `trang_task` trả lời DNS (UDP 53) mọi tên về
  `192.168.4.1`, `AAAA` không bản ghi để điện thoại dùng IPv4, còn `httpd` trả 302 về `http://192.168.4.1/` cho mọi đường
  lạ, nên phép kiểm mạng của Android, iOS, Windows thấy trang.

**Giao tiếp: hai chặng, cả hai theo `contracts/`** (chủ repo 05/12). Mỗi tin có schema ở `contracts/schema/` và code sinh
cho mọi bên đọc ghi nó (`tools/gen_contracts.py`), như mọi tin MQTT; không bên nào tự định nghĩa lại một khuôn.

| Chặng | Đường | Tin |
|---|---|---|
| Máy chủ ↔ board | chỉ MQTT (§7.3): máy chủ không gọi HTTP vào board, board không mở đường nào khác về máy chủ | xuống: `sample_plan` (retained), `sample_result`, `recorder_answer`, `ack`, `SET_CONFIG` `web/pin`; lên: `note` (khúc WAV), `record` (`SAMPLE`, `sampleId` là `takeId`), `recorder_ask` (thêm, sửa, xoá một người dùng, mở phần đăng ký giọng của một người, §10.18), `status` (`ip`), `event` (`ERROR` `SAMPLE_FAIL`) |
| Trang của board ↔ board | HTTP và một WebSocket trên LAN hay Wi-Fi riêng; trang không gọi thẳng máy chủ, mọi thứ đi qua board | `GET /api/ws` mở WebSocket, không cần mã: board đẩy `web_state`, thành các khung WebSocket phân mảnh, mỗi khi một phần đổi và mỗi 5 s: mã board, board có nối máy chủ không, board có mật khẩu cài đặt chưa, việc thu nguyên như `sample_plan`, lần đang thu, 8 kết quả mới nhất nguyên như `sample_result`, mạng (Wi-Fi đang nối hay đang thử, địa chỉ, tín hiệu, lần thử hỏng vì sao, Wi-Fi riêng và số giây tới lúc tắt, các mạng đã nhớ, và thông tin của mạng đang nối: mặt nạ, router, DNS, kênh, BSSID, kiểu bảo mật), 16 mạng của lần quét cuối, lần liên kết (`ASKING`, `OFFERED` kèm link và số giây còn, `OWNED`, `FAILED`), việc người dùng đang chờ (`op`, `ASKING`, `ADDED` kèm mã, `EDITED`, `REMOVED`, `FULL`, `NOT_FOUND`, `NO_OWNER`, `REFUSED`, `FAILED`), giá trị cài đặt cùng khoảng của chúng, tình trạng. Trang gửi `web_action`: `RECORD` với `takeId`, `STOP`, `SCAN`, `JOIN` với `ssid`, `pass`, `FORGET` với `ssid`, `CLAIM`, `SET` với `key` (`VOLUME`) và `value`, `PERSON_ADD` với `name`, `gender` (`MALE`, `FEMALE`), `region` (`BAC`, `TRUNG`, `NAM`), `birthYear` và `consent`, `PERSON_EDIT` với `code` và các trường ấy trừ `consent`, `PERSON_REMOVE` với `code`; `ENROL` và `ENROL_START` với `code`, `ENROL_CANCEL` (đăng ký giọng, §10.18), và `web_state` mang khối `enrol`. Board có mật khẩu cài đặt thì mọi việc trừ `RECORD`, `STOP` mang `token` của `web_session`: `POST /api/login` thân `web_login` (`pin`) trả `web_session` (`token`, hạn). `GET /api/enrol` trả nguyên văn `enrol_text` board giữ trên thẻ, chữ các đoạn văn đăng ký giọng (§10.18), không cần mã. Lỗi là `web_error` (`code`) |

Mã lỗi và trạng thái là một bảng chung: lý do của `sample_result` như §10.8; mã của trang board: `PIN_UNSET` (board chưa có
mã), `PIN_WRONG`, `PIN_LOCKED` (sai 5 lần, khoá 5 phút), `TOKEN_EXPIRED` (việc cần mật khẩu cài đặt mà không có
`token`, `token` sai, hay phiên 30 phút không dùng), `TAKE_UNKNOWN` (`takeId` không có trong việc thu đang giữ),
`VISION_BUSY` (board đang chụp hay đang thu), `NOT_RECORDING`, `SAMPLE_FAIL` (không có thẻ hay ghi thẻ hỏng), `BOARD_BUSY`
(board đang quét, đang thử mạng, hay hàng lệnh đầy), `SET_REFUSED` (giá trị ngoài khoảng), `CLAIM_OFFLINE` và `PERSON_OFFLINE` (board chưa nối
máy chủ); lần thử mạng hỏng vì `WRONG_PASSWORD`, `NO_NETWORK` hay `TIMEOUT`. Hệ web và trang board đổi mã ra câu tiếng Việt; tin không bao giờ mang chữ cho người đọc.

| Nguồn | Đường đi | Ghi chú |
|---|---|---|
| `board` | việc thu hệ web giao (`down/sample_plan`); người thu bấm Thu và Dừng trên trang của board; board thu **sau AFE**, đúng tín hiệu bộ nhận dạng nghe, mono 16 kHz, tới khi bấm Dừng hay đủ `seconds`; mẫu đi như mục nhật ký không ảnh: `up/note` theo khúc có crc32, bản ghi `SAMPLE` ở `up/record` mang `takeId`, giữ trên thẻ tới `down/ack` (§3.19); kết quả về `down/sample_result`. Chỉ board có thẻ và camera (board C) thu được | nguồn chính để học và chấm: chọn model bằng số trên tập thu qua board (CLAUDE.md §4.3) |
| `import` | `ADMIN`, `ENGINEER` tải zip lên, hay nhập một thư mục đã chép vào `/data/raw` của máy chủ; mỗi lần nhập ghi nguồn và giấy phép | kho tải về; đi qua `srpipe` sàng lọc (`screen`) trước khi vào dữ liệu (§10.9) |

Một phiên thu trên board là một người nói (có phiếu đồng ý) với các câu, các kiểu đọc và số lần của việc thu của board;
đủ số mẫu mỗi câu thì phiên đóng. Bảy kiểu đọc: `NORMAL`, `LOUD`, `SOFT`, `LOW_PITCH` (trầm),
`HIGH_PITCH` (bổng), `FAR`, `NEAR`; mặc định khai ở cấu hình của web, không trong code: `SAMPLE_STYLES` (mặc định
`NORMAL,LOUD,SOFT,FAR,NEAR`) và `SAMPLE_TAKES` của `api`. Câu gần giống của phiên (`nearIds`) mỗi câu một ô: câu thứ k,
kiểu thứ k mod số kiểu, lần 1 (§10.7 Giao thu). Một ô của phiên (câu, kiểu, lần) đã đầy khi có mẫu
`ACCEPTED` hay `REVIEW`; mẫu `REJECTED` thì ô ấy phải thu lại.

**Mẫu từ board vào `api`.** Bản ghi `SAMPLE` tới đủ phần thì `api` tìm `BoardTake` theo `sampleId` của đúng board. Lần thu
chưa có mẫu thì `api` chép WAV từ bucket `captures` sang `samples` dưới `<spk_NNN>/<phiên>/<mẫu>.wav`, tạo `Sample` nguồn
`BOARD` có `deviceId`, đưa vào hàng kiểm như mẫu điện thoại và đánh dấu lần thu `RECORDED`. Ô đã có mẫu khác giữ
(`SLOT_TAKEN`), người nói hết phiếu (`CONSENT_MISSING`) hay tệp không phải WAV đúng khuôn (`WAV_INVALID`) thì lần thu
`FAILED` với mã ấy và `sample_result` báo lại. Dù thế nào, bản ở `captures` cùng các dòng `CaptureArrival` của nó bị xoá
để tiếng người chỉ nằm một chỗ mà xoá giọng tới được, rồi `down/ack`. `takeId` lạ (như mẫu `console`) hay lần thu đã có
mẫu thì chỉ ack.

**Trang Việc thu** (`/record`). Mỗi board có việc là một thẻ, mới trước: tên board, tiến độ chung, và từng người thu với tiến độ, số
mẫu đạt, phải thu lại, chờ người nghe của riêng họ (chủ repo 05/12: biết đúng được bao nhiêu); tối đa 8 người một board nên thẻ bày
hết, không phải mở ra mới thấy. Nhiều hơn ba việc thì thẻ gập còn dòng đầu. Bấm một người mở một hộp trên chính trang với từng ô (câu,
kiểu, lần), mẫu và kết quả kiểm, nghe lại được; đường dẫn mang `?session=` mở thẳng hộp ấy. Chưa có việc nào thì trang là ba bước thu và
nút Giao thu. Hệ web không thu: `POST /recording/sessions` và `POST /recording/sessions/:id/samples` (WAV 16 kHz
một kênh 16 bit, không quá `SAMPLE_MAX_SECONDS`, người nói còn phiếu) chỉ còn cho công cụ và e2e, không có trên web.

### 10.8 Kiểm mẫu

Mỗi mẫu mới vào hàng `transcribe` của `api` (như lời ghi chú) và được kiểm một lần:

1. **Nghe và so** ở `POST /check` của service `asr`: WAV và câu mẫu vào; ra chữ có mốc của Whisper, chữ máy nghe và câu
   mẫu đã qua cùng một luật chuẩn hoá của `lang_vi` (chính `srpipe.lang.normalize`: NFC, chữ thường, số đọc thành chữ, bỏ
   dấu câu), CER giữa hai chuỗi ấy tính theo ký tự kể cả dấu cách, và `alike`: những giọng vùng của `lang_vi` đọc hai chuỗi
   ấy giống hệt nhau, mà §10.17 dùng để nghe lại giọng máy đọc. Mẫu không qua luật sàng lọc kho tải
   về (`configs/common/screen.yaml`): đọc nhỏ, đứng xa là kiểu đọc cố ý, và việc "có đọc đúng câu không" do CER trả lời.
2. **Xếp trạng thái** ở `api`: máy không nghe ra chữ nào thì `REJECTED` (`NOTHING_HEARD`); CER tới `SAMPLE_ACCEPT_CER` thì
   `ACCEPTED`, từ `SAMPLE_REJECT_CER` thì `REJECTED` (`WRONG_WORDS`), ở giữa thì `REVIEW` cho người duyệt. Hai ngưỡng ở cấu
   hình của `api`, chốt sau khi chấm thử trên mẫu có nhãn 🔬.
3. **Mốc của câu mẫu.** Mẫu `ACCEPTED` thì chữ đúng là câu mẫu: `api` gửi câu mẫu và tiếng sang `align`, `transcript`
   thành mốc căn với `source` `PHRASE`; `align` từ chối hay không chạy thì giữ chữ và mốc của Whisper.

Người duyệt nghe mẫu `REVIEW` ở trang Mẫu lọc theo Chờ nghe và nhận hay bỏ (một hay nhiều mẫu một lần). Đang lọc thế thì đầu trang
là thẻ **Nghe lần lượt** (chủ repo 05/12: duyệt phải nhanh); lọc khác mà có mẫu chờ thì chỗ ấy là một dòng mời vào nghe. Mẫu đầu hàng tự phát, câu mẫu to, chữ máy nghe và độ sai khác bên dưới, hai nút Nhận,
Bỏ (phím N, B; phím cách nghe lại), quyết xong thì tự sang mẫu kế; bảng dưới thẻ giữ cách chọn nhiều dòng. Nhận thì căn câu mẫu như bước 3,
lý do của mẫu bị bỏ tay là `PERSON`. Mỗi lần duyệt một dòng kiểm toán `sample.review`.

"LLM" trong yêu cầu ban đầu chính là bước chuyển tiếng thành chữ này: quyết định "có đọc đúng câu không" chỉ cần ASR và
phép so chữ. Không gọi dịch vụ ngoài miễn phí, vì tiếng người dùng không được rời máy chủ công ty.

**Chữ có mốc giây cho mọi bản thu** (chủ repo 04/12). Mọi bản thu web giữ có chữ gán đúng giây, như phụ đề: mẫu của phiên
thu (`wake`, `command`, nguồn `board`) và lời ghi chú của lần `JOURNAL` (§10.6). Có mốc thì nghe lại theo
chữ được, và bản thu vào được tập học như một kho tải về sau `make spans` (§1.2): tiếng thu qua board là nguồn duy nhất
đúng miền thiết bị (§1), và `command` đã học trên lời nói thường có mốc từ (ViMD, LSVSC).

- **Khuôn** `contracts/schema/transcript.schema.json`, `api` (TypeScript) và `worker` (Python) sinh từ đó: `text`;
  `segments[]` (`startMs`, `endMs`, `text`, tối đa 256) và `words[]` (`startMs`, `endMs`, `word`, `segment` là thứ tự
  đoạn chứa từ, tối đa 2 048), hai mảng phẳng để mọi bộ sinh đọc được; `source` là `ASR` (chữ máy
  nghe), `PHRASE` (câu mẫu căn vào tiếng) hay `PERSON` (người đã sửa); `model` là model sinh chữ và mốc, ghim bản.
  `Sample` và `Capture` giữ nó ở cột `transcript`; `noteText` của `Capture` là `text` của nó, để tìm.
- **Hai service.** `asr` chạy Zipformer transducer 30M tiếng Việt (`sherpa-onnx-zipformer-vi-30M-int8-2026-02-09`, gói
  sherpa-onnx của `hynt/Zipformer-30M-RNNT-6000h`), ghim ở mục `asr_service` của `ml/configs/common/tts.yaml` cùng sha256
  từng file, qua sherpa-onnx trên CPU. Chủ repo chọn nó 09/12 để chạy thử, theo `measurements/tts_engines.md` §9:
  - đúng nhất ở mọi bộ có chữ đúng;
  - đọc được bản thu xa của board (CER 10 %), chỗ PhoWhisper ra rỗng vì bộ lọc VAD bỏ tiếng nhỏ;
  - không bịa câu, nhanh gấp mấy lần PhoWhisper trên GPU.

  Giấy phép của nó là CC BY-NC-ND 4.0; chủ repo nhận phần ấy (`docs/DU_LIEU.md`). PhoWhisper ở mục `asr_fast` vẫn là bộ nghe
  kiểm mẩu tổng hợp của `ml/` (§3.11), không đổi.
- **`asr` dựng bản ghi thế nào.**
  - WAV cắt thành khúc tối đa `asr_service.chunk_s` ở khung lặng nhất gần mỗi chỗ cắt, mỗi khúc giải mã riêng.
  - Mốc từ: từ bắt đầu lúc token đầu của nó. Khoảng lặng giữa hai từ đo trên chính WAV: đoạn dài nhất giữa hai lúc bắt đầu
    mà mức tiếng ở dưới nền của lời (`srpipe.subtitle.pauses`); từ hết ở đầu khoảng ấy. Căn (dưới) thay các mốc này.
  - Dấu và viết hoa: model §3.21 đọc cả lời cùng khoảng lặng sau mỗi từ, cho mỗi từ một dấu theo sau (không, phẩy, chấm, hai
    chấm, hỏi) và một kiểu chữ. Từ trong bản ghi là từ như hiển thị, có dấu và viết hoa, nên các từ của một câu nối lại đúng
    là câu ấy.
  - `segments` là **câu phụ đề** (dưới), không phải dòng cắt theo số từ.
- **`align`** chạy bộ căn của §3.11 (mục `align` của `tts.yaml`: Montreal Forced Aligner, `vietnamese_mfa` 3.0.0, đúng image và
  model `make spans` dùng, model chép từ cache của nó): cả bản ghi và chữ của từng dòng vào, chuẩn hoá bằng chính
  `srpipe.lang.normalize`, căn một lần, mốc từng từ ra theo dòng.
- **Câu phụ đề** (chủ repo 15/12: chuẩn như phụ đề chuyên nghiệp). Giới hạn ở `contracts/subtitle.yaml`, theo hướng dẫn phụ đề
  tiếng Việt của Netflix: mỗi câu tối đa 2 dòng, mỗi dòng 42 ký tự, 17 ký tự mỗi giây, hiện từ 5/6 tới 7 giây.
  - **Cắt như người.** Cắt sau một từ có xác suất `σ(s)`, với `s` là tổng log-odds học ở §3.21: điểm cắt của mạng, dấu sau từ,
    khoảng lặng sau từ, số ký tự và thời lượng kể từ đầu câu. Cách chia có xác suất lớn nhất trong mọi cách giữ giới hạn
    thắng, tìm cho cả lời một lần bằng quy hoạch động (`srpipe.subtitle.cues`), không cắt tham lam từng câu.
  - Khoảng lặng từ `cut.pause_ms` thì luôn cắt: câu không treo qua một quãng im. Từ trước quãng ấy mà không có dấu nào thì
    mang `…`, và lời hết mà không dấu thì mang dấu chấm.
  - Không cắt giữa tên riêng (các từ viết hoa liền nhau) hay giữa từ ghép của §3.21, trừ khi không còn cách nào giữ giới hạn.
    Chúng nối bằng dấu cách không ngắt (U+00A0) trong chữ của câu, để trình duyệt cũng không ngắt dòng giữa chúng. Chữ cả
    bản ghi (`text`) dùng dấu cách thường, vì ô tìm so chữ ấy.
  - **Số** viết như phụ đề tiếng Việt (`srpipe.subtitle.numbers`): trên 10 viết chữ số, tới 10 viết chữ, trừ trong ngày
    tháng, giờ, số thập phân và phần trăm ("ngày 5 tháng 3", "8 giờ 30", "3,5", "5%"); đầu câu thì viết chữ. Chỉ đổi khi
    `lang_vi` đọc chữ số ấy ra đúng các từ đã nói, nên `align`, phép so mẫu với câu mẫu và nhãn để học vẫn gặp cùng một lời;
    số nói tắt ("hai không hai sáu", "trăm hai") và lời đếm ("một hai ba bốn…") thì giữ chữ. Số là một từ của bản ghi,
    dài bằng lúc đọc nó.
  - Câu dài hơn một dòng xuống dòng ở chỗ người hay cắt nhất mà hai dòng vẫn cân: cùng điểm ở trên, cộng giá của dòng trên
    dài hơn dòng dưới và của dòng trên chỉ có một hai từ.
  - Thước: F1 chỗ cắt so với phụ đề người làm trên phần thử của `punct/qed1`, và tỉ lệ câu giữ đủ mọi giới hạn.
- **Xem phụ đề** (chủ repo 15/12), chung cho lời ghi chú và mẫu thu:
  - Phụ đề chạy trên ảnh khi phát, như xem phim: tối đa 2 dòng cân nhau, chữ trắng trên nền tối mờ, tắt được. Câu hiện từ lúc
    từ đầu bắt đầu tới `cue.hold_ms` sau từ cuối, không đè câu sau, ít nhất 5/6 giây.
  - Nói tới từ nào thì từ ấy **đậm và đổi màu**, không gạch chân (chủ repo 15/12), ở cả phụ đề trên ảnh lẫn danh sách câu. Chữ
    đậm không được làm dòng chữ xê dịch: bề rộng của từ giữ nguyên.
  - Một trình phát cho mọi bản thu của web: phát, dừng, lùi và tới 5 giây, câu trước và câu sau, tốc độ 0,75 tới 2 lần, tắt bật
    phụ đề trên ảnh, thanh thời gian ngắt quãng ở đầu mỗi câu. Phím: cách hoặc K phát và dừng, J và L lùi, tới 5 giây, `,` và
    `.` câu trước, câu sau, C tắt bật phụ đề; ←/→ vẫn sang lần chụp khác, trừ khi đang ở thanh thời gian thì đi 1 giây.
  - Danh sách câu: mốc giờ và chữ, câu đang nói nổi lên và tự cuộn vào giữa ô, bấm một câu thì phát từ đó. Người xem tự cuộn
    thì danh sách thôi đi theo, tới khi bấm Tới câu đang nói.
  - Menu tải tiếng `.wav` và phụ đề `.srt` cùng một tên, và chép chữ; `.srt` dựng ngay ở trang từ bản ghi bằng cùng luật hiển
    thị. Bản thu chưa có chữ chỉ có tải tiếng.
- **Bỏ dòng không phải lời.**
  - Dòng chỉ có từ đệm (`asr_service.fillers`) hay token không phải chữ (`<…>`) thì bỏ: Zipformer ra đúng một từ như thế trên
    đoạn im (§9 nói trên).
  - Dòng có từ 3 từ mà nhiều hơn 8 từ mỗi giây trên khoảng của chính nó cũng bỏ. Lời đọc nhanh nhất đo được 3,9–5,0 từ mỗi giây,
    câu Whisper bịa từ 10,6 tới 47,6 (`measurements/tts_engines.md` §8): luật ấy giữ cho model nào cũng vậy.
  - Dòng bị bỏ không vào chữ, không vào mốc; số dòng bỏ ghi vào log của service.
- **Ai ra mốc.** Bản thu mới vào hàng `transcribe` của `api` (BullMQ, việc ngắn, §10.2) qua hai việc nối nhau, để chữ hiện
  ngay mà không chờ phần căn, thứ chậm hơn phần nghe nhiều lần (`measurements/tts_engines.md` §10; chủ repo 15/12). Việc
  nghe: `api` đọc WAV từ MinIO, gửi `asr`, ghi ngay `transcript` với `source` `ASR`, mốc của model nghe và `model` là model
  nghe, báo trang, rồi xếp việc căn. Với lời ghi chú, việc nghe gửi cùng WAV ấy cho service `speaker` cùng lúc và chấm người nói (§10.18). Việc căn: chữ các dòng sang `align`, mốc từ thay bằng mốc căn, `model` thành model
  nghe và model căn nối bằng `|`. `align` từ chối (chữ không khớp tiếng, như Whisper bịa câu) thì giữ mốc của model nghe và
  `model` ghi thêm `|unaligned` để không hỏi lại; `align` không chạy thì việc căn hỏng và lượt quét xếp lại sau. Người đã
  sửa chữ trước lúc căn thì việc căn bỏ qua. Lượt quét của hàng `transcribe` căn lại khi `align` có mặt: lời ghi chú `ASR`
  mà `model` chưa có `|` vào hàng lần nữa chỉ để căn, không nghe lại. Lời ghi chú đã có chữ thì không nghe lại khi đổi model
  nghe. Mẫu có câu mẫu được `accepted` (bước 3 trên) thì chữ đúng đã biết: `api` gửi câu mẫu và tiếng sang `align`, `source`
  thành `PHRASE`.
  Lời ghi chú không có câu mẫu giữ chữ của `asr` tới khi người sửa.
- **Người sửa.** `ADMIN`, `ENGINEER` sửa phụ đề trong một hộp, mỗi câu một ô: sửa chữ và chỗ xuống dòng, tách câu ở con trỏ,
  gộp với câu sau; mỗi dòng hiện số ký tự trên 42. Lưu thì `api` gửi cả bản ghi và chữ mọi câu sang `align`, mốc của câu lấy
  từ từ đầu tới từ cuối của nó, `source` thành `PERSON`; số câu đổi được, mỗi câu tối đa hai dòng. `align` từ chối, hay một
  câu không có từ nào căn được, thì không lưu gì (`ALIGN_FAILED`), vì chữ ấy không khớp tiếng. Mỗi lần sửa một dòng kiểm
  toán `transcript.edit`.
- **Vào tập học.** Mẫu của phiên thu vào tập học qua `Dataset` (§10.9); lời ghi chú của Nhật ký vào qua Nhập kho, đóng gói
  ngay ở trang Nhật ký (§10.9 Đóng gói ghi chú, chủ repo 07/12). Chỉ bản thu có phiếu đồng ý còn hiệu lực cho vai nó nhận
  được chọn (§1.4). Nhãn của mẫu `ACCEPTED` là câu mẫu (`PHRASE`), hay chữ người đã sửa
  (`PERSON`); chữ `ASR` chưa ai sửa chỉ vào `train` khi người đóng băng bật, ghi trong manifest, và không bao giờ vào `val`
  hay `test`. Lần dựng chép bản thu thành một kho của `raw/`: tệp WAV đúng byte của MinIO ở `raw/app/<dataset>/` và
  `raw/app/<dataset>.tsv` mang người nói, vai, nguồn, nguồn chữ, loại câu, phòng, độ dài, chữ và mốc từng từ (§10.9). Layout `app` của
  `screen.yaml` cắt bản thu dài hơn `max_s` bằng `runs()` của `srpipe/core/spans.py` trên mốc có sẵn, như `spans` cắt trên
  mốc vừa căn, nên không căn lại; bản ngắn giữ nguyên, bản dài không có mốc thì bỏ.

### 10.9 Dữ liệu và huấn luyện trên web

- **Phiên bản dữ liệu.** `ENGINEER` tạo một `Dataset` ở trang `/datasets/new` bằng bộ lọc trên mẫu `ACCEPTED` — loại
  câu, câu, người nói, khoảng ngày thu — cùng tỉ lệ người nói cho `val` và `test` (mặc định `DATASET_VAL_SHARE`,
  `DATASET_TEST_SHARE` của `api`). Form không có ô nguồn: mọi mẫu giọng thu qua micro của board (chủ repo 05/12), nên
  `sources` của `api` chỉ còn cho công cụ và e2e, và trang một dataset chỉ hiện nguồn khi luật của nó có. Loại câu là một
  bộ chọn một chạm (Tất cả, câu đánh thức, câu lệnh); câu đánh thức lấy cả câu gần giống, mẫu âm của nó. Ô câu chỉ đưa câu của loại ấy, và mỗi câu, mỗi người nói kèm số mẫu đã
  nhận. Tên điền sẵn theo loại câu (`voice`, `wake`, `command`) tới khi người dùng gõ tên của mình, nên trang hiện trước ngay
  lúc mở: tổng và từng vai số bản thu, người nói, giờ, cùng số bản thu bị bỏ kèm lý do, và tỉ lệ mặc định hiện mờ trong ô tỉ
  lệ (chủ repo 07/12: phần chọn mẫu phải tiện). Nút Huỷ và Đóng băng nằm ngay dưới phần xem trước, ở cột phải khi trang đủ
  rộng và sau phần xem trước khi cột phải xuống dưới, nên không bấm được Đóng băng trước khi thấy con số. Bấm Đóng băng thì web chụp đúng tập ấy: không có bản nháp, dataset sinh ra đã đóng băng và không bao giờ sửa;
  muốn khác thì tạo bản mới. Tên chữ thường; mỗi lần tạo cùng tên là phiên bản kế (`v1`, `v2`…), thư mục của nó
  `<tên>_v<N>`. Lời ghi chú của Nhật ký không vào đây mà thành một kho của Nhập kho (Đóng gói ghi chú dưới đây).
- **Chia theo người nói** (§1.3). Người nói xếp theo sha256 của `<tên>:<mã người nói>`; mỗi người lần lượt nhận vai đầu
  tiên còn chỗ trong thứ tự `test`, `val`, `train` mà phiếu cho phép — `test` cần mục đích `EVALUATION`, `val` và
  `train` cần `TRAINING` — hết chỗ thì `train`, hay `test` với người chỉ có phiếu thử. Số chỗ của `test`, `val` là tỉ lệ
  nhân số người nói, làm tròn. Bản mới của cùng tên giữ vai của mọi người nói đã có ở bản trước và chỉ xếp người mới,
  nên một người không bao giờ đổi phía giữa các bản; người mà phiếu nay không còn cho vai cũ thì bị bỏ, không dời. Bản
  thu `ASR` của người nói ở `val`, `test` bị bỏ, không dời sang `train`; tiếng tổng hợp chỉ vào `train`.
- **Luật phòng** (§1.3). Bản xem trước kể các board của `test` và báo khi mọi board ấy cũng góp mẫu vào `train` hay `val`.
  Khi ấy Đóng băng bị từ chối (`DATASET_ROOM_SEEN`), vì `make app-split` và split của nhánh sẽ trượt luật ấy. Cách gỡ: thu
  người thử ở một board khác, hay đặt tỉ lệ thử 0.
- **Manifest.** Một JSON ở bucket `datasets` (`<thư mục>/manifest.json`): luật chia và tỉ lệ, rồi mỗi bản thu một dòng
  xếp theo tệp — tệp, bucket và khoá MinIO, sha256, người nói, nguồn, vai, nguồn chữ, loại câu (`WAKE`, `WAKE_NEAR`,
  `COMMAND`; để `wake` tách mẫu dương khỏi mẫu âm), câu đánh thức của câu ấy (`wake`: chữ của câu `WAKE` mà câu `WAKE` hay
  `WAKE_NEAR` thuộc về, để `wake` chỉ coi câu gần giống của đúng từ đang học là âm bản khó), phòng, chữ, mốc từng từ, độ dài. Phòng của mẫu thu qua board là mã
  board ấy, vì một board nằm yên một chỗ; mẫu không qua board để trống. `Dataset`
  giữ sha256 của nó, `DatasetItem` giữ từng dòng để web đếm và lọc. Xoá giọng (§10.14) đánh dấu mọi dataset chứa giọng
  ấy là đã rút (`withdrawnAt` và mã người nói), huỷ lần dựng đang chờ của nó và không cho dựng nữa; trang dataset kể các
  máy đã dựng nó, nơi bản chép ở `raw/app/` phải xoá tay. Lần dựng cũng bị từ chối khi phiếu của một người nói không còn
  cho vai của họ (`CONSENT_MISSING`).
- **Đưa dữ liệu tới `worker`.** Dựng là job `app-split DATASET=<thư mục>` của danh mục; lệnh ấy khai `"dataset": true`
  nên chỉ tạo được từ trang dataset, không từ tab Nâng cao. Trước khi chạy `make`, `worker` (`materialize.py`) đọc
  manifest và chép mỗi tệp từ MinIO xuống `raw/app/<thư mục>/<người nói>/<sha256>.wav` dưới `SRPIPE_DATA_ROOT`, giữ
  nguyên byte: tên là sha256 của tệp, nên tệp đã có thì bỏ qua và kiểm lại được bất cứ lúc nào; tệp tải về lệch sha256
  thì job lỗi (`SHA256_MISMATCH`), thiếu thì `OBJECT_MISSING`. Rồi `worker` ghi `raw/app/<thư mục>.tsv` từ manifest, xếp
  theo tệp, nên dựng hai lần cùng dataset ra cùng byte. `make app-split` cắt split của dataset vào
  `interim/app/<thư mục>/` (`train.txt`, `val.txt`, `test.txt`, `SPLIT.md`) bằng layout `app` và kiểm luật §1.3 cộng
  luật chữ `ASR` chỉ ở `train`. Một nhánh dùng dataset bằng **dấu Dùng để học** (chủ repo 08/12, `DatasetUse`), không bằng commit:
  ở trang một dataset, `ADMIN`, `ENGINEER` bật Lệnh, hay từng câu đánh thức có mẫu trong nó, mỗi dấu kèm số mẫu nó góp (từ
  đánh thức: mẫu đọc đúng từ, câu gần giống của từ ấy, câu khác). Bấm Huấn luyện lại thì `api` chụp các dataset đang bật
  cho mô hình ấy (wake: bật cho đúng từ của config mà `worker` báo; command: bật Lệnh), xếp theo thư mục, thêm vào chuỗi
  `APP=<thư mục>,…`, `SPLIT_AS=<split gốc>+<6 chữ hex đầu của sha256 chuỗi "gốc|thư mục:sha256 manifest|…">` và `SET` trỏ mọi
  khoá split của chuỗi vào `SPLIT_AS` (không gọi `AS`: make có sẵn biến ấy cho trình hợp dịch, và biến
  dòng lệnh vào môi trường của mọi bước). Bước đầu `app-join` chép các dataset xuống `raw/app/` như `app-split`, rồi dựng
  `ml/data/splits/<nhánh>/<AS>/`: chép nguyên byte mọi file của split gốc, thêm file `*_app*` theo luật của nhánh (§3.11,
  §3.12), và `SPLIT.md` ghi split gốc, từng dataset với sha256 manifest, sha256 từng file. File gốc giống hệt nên bước dựng
  đặc trưng nối lại bản đã dựng, chỉ dựng phần mới. Split dẫn xuất không commit (`.gitignore`): nó dựng lại được từ split
  gốc đã commit và các manifest, và run ghi tên nó cùng `split.lock`. Không dataset nào bật thì `api` bỏ bước `app-join`
  và chuỗi học split gốc như trước; `SET` người bấm gửi đã nêu một khoá split thì cũng vậy, vì kỹ sư đã chọn split bằng
  tay. `app-join` lấy split gốc từ chính tên `SPLIT_AS` (phần trước dấu `+`), vì mọi bước của chuỗi nhận cùng `SET`, và kiểm
  luật §1.3 trên split dẫn xuất: gộp nhiều dataset có thể làm mọi board của tập thử cũng góp vào tập học dù từng dataset
  đều qua luật lúc đóng băng; khi ấy chuỗi dừng ở bước đầu và log ghi luật bị phạm. `api` cảnh báo trước: `worker` báo
  các board (`room` của dòng `board`) của tập thử và của tập học trong split gốc (`rooms` trong dữ liệu chuỗi), `api` tính
  luật phòng trên chúng cộng các dataset đang bật (người nói ở vai chặt nhất, chữ `ASR` chưa sửa bỏ khỏi `val`, `test`)
  và hiện cảnh báo kèm các board ấy ở thẻ mô hình, hộp Huấn luyện lại và dòng Dùng để học của dataset (dòng ấy tính như
  thể dataset đang bật). Chỉ cảnh báo, không chặn: bước ghép còn bỏ mẩu nói lệnh chưa học, việc `api` không làm, nên nó
  là trọng tài cuối. Dataset đã rút thôi được chụp; run cũ học từ nó không dựng lại y hệt được nữa, đúng
  luật xoá giọng (§10.14). Thẻ mô hình ở Huấn luyện ghi split gốc cộng số dataset đang bật và số mẫu của chúng. Kho lớn
  tải về nằm sẵn ở `/data/raw`, không qua MinIO, và vào split có commit (§1.3).
- **Nhập kho** (`/imports`, E16-T15). `ADMIN`, `ENGINEER` ghi một lần nhập (`POST /imports`): tên thư mục
  (`^[a-z0-9_]{2,40}$`, không trùng, `IMPORT_TAKEN`), loại (`SPEECH`, `NOISE`, `RIR`), nguồn và giấy phép (bắt buộc), và cách
  đưa lên. `SERVER`: thư mục đã chép sẵn vào `raw/import/<tên>/` của máy chủ, job sàng lọc xếp ngay. `FETCH`: `worker` tải
  kho từ nguồn ngoài (dưới đây), job sàng lọc xếp ngay. `UPLOAD`: lần nhập ở
  trạng thái `UPLOADING` tới khi `POST /imports/:id/zip` nhận zip, như gói `detect`: thân request đi thẳng vào bucket
  `imports` dưới `<tên>/<mã lần tải>.zip` theo dòng, nên hai lần tải cùng lúc không đè nhau và lần nào ghi trước thì thắng
  (`IMPORT_HAS_ZIP` cho lần kia), tới `IMPORT_MAX_BYTES` (`BODY_TOO_LARGE`), rồi mục lục được đọc bằng đoạn byte: không
  phải zip thì `IMPORT_NOT_ZIP`; đường tuyệt đối, `..`, liên kết, mục mã hoá hay tổng cỡ khi giải quá `IMPORT_MAX_BYTES` thì
  `IMPORT_UNSAFE`; không có tệp âm thanh nào (`.wav`, `.flac`, `.mp3`) và không có `.parquet` thì `IMPORT_EMPTY`.
  Rồi `api` đọc phần chứa chữ của dạng kho (dưới đây) ngay trong zip và kiểm như layout `import` sẽ đọc. Nó đọc các bảng chữ và
  `.txt` của từng cặp bằng `zipEntryBytes`, nhiều tệp cùng lúc. Với parquet, nó đọc phần chân (`zipEntryTail`): schema thrift
  có tên cột và số dòng. Các mã từ chối (chủ repo 07/12: sợ người ta tải linh tinh lên):
  - bảng hay `.txt` không phải UTF-8: `IMPORT_LISTING_ENCODING`;
  - dòng không đọc được (JSON hỏng, ngoặc kép không đóng, `.txt` quá `PAIR_TEXT_MAX_BYTES`): `IMPORT_LISTING_FORMAT`;
  - bảng thiếu cột tệp, hay kho lời nói không có cột chữ: `IMPORT_LISTING_COLUMNS`;
  - đường ra ngoài kho: `IMPORT_LISTING_UNSAFE`;
  - tệp không có trong zip: `IMPORT_LISTING_MISSING`;
  - kho lời nói có dòng hay `.txt` không chữ: `IMPORT_LISTING_TEXT`;
  - parquet không có phần chân đọc được: `IMPORT_PARQUET_UNREADABLE`;
  - parquet không có cột `audio` chứa `bytes`: `IMPORT_PARQUET_AUDIO`.

  Trang không đợi `api` mới báo. Hộp tải zip có hướng dẫn theo loại kho và theo dạng: cây thư mục mẫu của từng dạng, mẫu bảng
  chép được, và zip mẫu tải về. `GET /imports/samples/:layout` dựng zip mẫu cho `tsv`, `hf`, `pairs` bằng `zip-write.ts`, với
  tiếng bíp thay tiếng người; parquet không có zip mẫu. Chọn zip xong, trình duyệt đọc mục lục và phần chứa chữ ngay trên máy
  (`lib/zip-check.ts`), chưa gửi gì. Trang hiện dạng nhận ra, số tệp âm thanh, số mẩu, các cột, năm mẩu đầu (với parquet là
  số dòng và các cột của từng tệp). Lỗi chặn Tải lên là đúng các điều `api` kiểm, kể tên tệp và số dòng. Cảnh báo không chặn:
  - kho lời nói không có chữ ở dạng nào;
  - `metadata.tsv` không ở gốc;
  - tệp âm thanh mà dạng không kể tới nên bị bỏ qua;
  - tệp khác bị bỏ qua, như `.txt` không có âm thanh cùng tên.

  Zip bị từ chối không để lại gì,
  lần nhập vẫn chờ zip khác; zip nhận thì `api` ghi cỡ và sha256 vào `ImportBatch`, một manifest `imports/<tên>.json` (khoá,
  sha256, cỡ zip và cỡ khi giải) cho `worker`, rồi xếp job. Mỗi lần nhập là một job `import-screen IMPORT=<tên> KIND=<loại>`
  của danh mục; lệnh ấy khai `"import": true` nên chỉ tạo được từ trang Nhập kho (`GOAL_NEEDS_IMPORT` ở tab Nâng cao).
  Trước `make`, `worker` (`imports.py`) giải zip vào `raw/import/<tên>/` sau khi so sha256 với manifest (`SHA256_MISMATCH`),
  qua `unzip.py` với trần là cỡ khi giải của manifest; thư mục đã có thì không giải lại; không có manifest thì thư mục phải
  có sẵn (`IMPORT_MISSING`). `worker` và chỉ nó ghi `raw/import/`, như `raw/app/`. Layout `import` đọc kho theo dạng dưới đây.
  Đường ra ngoài kho, bảng thiếu cột tệp hay parquet thiếu cột âm thanh thì job lỗi. `make import-screen` đo từng mẩu như `make screen` rồi xét bằng luật của loại ở `screen.yaml`
  (`decode`, `silent`, `text`, `rate`, `duplicate` trong kho), ghi `interim/screen/import/<tên>.tsv` (mẩu, giây, lý do; trống
  là giữ) và in tổng theo lý do. Job xong thì `worker` đẩy bảng ấy lên `imports/<tên>/report.tsv` (thiếu thì job lỗi,
  `IMPORT_REPORT_MISSING`); `api` đọc nó lần đầu trang mở lần nhập đã xong, ghi số mẩu, giữ, loại, số theo lý do và 200 mẩu
  bị loại đầu tiên vào `ImportBatch`. Trạng thái một lần nhập là `UPLOADING`, `UNQUEUED` khi kho đã sẵn mà job chưa xếp được (không máy nào đang chạy
  `import-screen`), hay trạng thái job của nó; `POST /imports/:id/screen` xếp lại job khi chưa có hay job trước hỏng, bị huỷ. Trang Nhập kho là
  một danh sách như mọi danh sách (tìm theo tên, nguồn; lọc theo loại và trạng thái có số đếm); một dòng mở tại chỗ: nguồn,
  giấy phép, cỡ, job, và khi xong thì số mẩu giữ, loại theo từng lý do và các mẩu bị loại đầu tiên. Kho đã sàng chỉ vào dữ
  liệu học khi một split khai nó (§1.3), như mọi kho.
- **Tải từ nguồn ngoài** (`FETCH`, chủ repo 07/12: kỹ sư tải thẳng từ ngoài, ngoài cách tải lên từ máy). Nguồn là một
  trong hai thứ:
  - mã một bộ dữ liệu trên Hugging Face (`chủ/tên`) kèm commit ghim, đủ 40 ký tự hex, và có thể kèm mẫu đường như
    `data/train-*` để chỉ tải phần cần;
  - một URL `https` tới một tệp zip, kèm sha256 của tệp ấy.

  `api` kiểm khuôn (`VALIDATION_FAILED`), ghi manifest `imports/<tên>.json` mang nguồn, ghim và trần `IMPORT_MAX_BYTES`,
  rồi xếp job `import-screen` ngay như `SERVER`. Trước `make`, `worker` (`fetch.py`) tải về `raw/import/<tên>/` qua một
  thư mục tạm, chỉ đổi tên khi mọi tệp đã đủ:
  - HF: đọc danh sách tệp của đúng commit ấy (API `tree` của Hub, theo trang) và giữ tệp khớp mẫu. Tổng cỡ quá trần thì
    `FETCH_TOO_LARGE`. Từng tệp tải ở đúng commit rồi so với mã Hub giữ: sha256 với tệp LFS, mã blob git với tệp thường;
    lệch thì `SHA256_MISMATCH`. Commit hay bộ không có thì `REVISION_NOT_FOUND`; bộ cần đăng nhập mà máy không có quyền
    thì `FETCH_DENIED`.
  - URL: tải tệp, chỉ từ máy có địa chỉ công khai (`FETCH_BLOCKED`, §10.14) và dừng khi quá trần (`FETCH_TOO_LARGE`), so
    sha256 (`SHA256_MISMATCH`), rồi giải như zip tải lên (`unzip.py`, cùng trần).

  Xong thì `worker` ghi `raw/import/<tên>.fetch.json`: nguồn, ghim, mỗi tệp với cỡ và sha256. Bộ cần đăng nhập dùng
  `WORKER_HF_TOKEN` trong `worker/.env` của máy ấy, không bao giờ lưu trên web, và như mọi biến `WORKER_` không tới job
  nào; `WORKER_HF_ENDPOINT` đổi máy chủ của Hub. Lỗi mạng
  khác là `FETCH_FAILED`. Huỷ job dừng giữa hai tệp; thư mục đã có thì đọc nguyên như mọi kho.
- **Dạng của một kho nhập** (chủ repo 07/12: "cứ up data như trên HF là được", "như bộ VLSP up lên là được"). Layout
  `import`, lần kiểm của `api` và lần kiểm của trang đọc theo cùng một luật. Kho thuộc dạng đầu tiên nó có, theo thứ tự:
  1. `metadata.tsv` ở gốc (tab, không ngoặc kép, cột tệp `file`): dạng của repo và của Đóng gói ghi chú.
  2. Thư mục âm thanh của HF: mọi `metadata.csv` (dấu phẩy, ngoặc kép như RFC 4180) hay `metadata.jsonl`, ở thư mục nào
     cũng được. Cột tệp là `file_name`, tính từ thư mục chứa bảng ấy.
  3. Parquet của HF: mọi tệp `.parquet`. Cột âm thanh là `audio`, nhóm có `bytes`, như kho tải về. Mỗi dòng là một mẩu
     `<tệp>#<dòng>`.
  4. Cặp cùng tên như VLSP: tệp âm thanh có `.txt` cùng tên nằm bên cạnh. Chữ là nội dung tệp `.txt`, gộp khoảng trắng.
  5. Còn lại: mọi tệp âm thanh, chưa có chữ.

  Luật chung cho các dạng:
  - Cột chữ là cột đầu tiên có trong `text`, `transcription`, `sentence`, `transcript`.
  - Cột người nói là cột đầu tiên có trong `speaker`, `speaker_id`, `client_id`; không có thì để trống.
  - Mọi bảng và `.txt` đọc bằng UTF-8, bỏ BOM ở đầu.
  - Tệp âm thanh mà dạng không kể tới (không có trong bảng, không có `.txt`, nằm cạnh parquet) bị bỏ qua.
  - Kho `NOISE`, `RIR` không cần cột chữ hay chữ.
- **Đóng gói ghi chú** (chủ repo 07/12: đóng gói ở trang Nhật ký, nhập như Nhập kho). Ở trang Nhật ký, `ADMIN`, `ENGINEER`
  bấm Đóng gói ghi chú ở đầu trang: mọi mục `JOURNAL` có lời ghi chú và chữ, khớp bộ lọc của trang (board, chữ tìm) và
  khoảng ngày của hộp thoại, điền sẵn từ khoảng ngày của trang, để trống là mọi ngày, tính theo ngày chụp. Mặc định chỉ lấy
  chữ người đã sửa (`PERSON`); một công tắc lấy cả chữ máy nghe chưa sửa (`ASR`). Hộp thoại ghi rõ board nào và từ ngày nào
  tới ngày nào, đếm lại ngay khi đổi ngày hay công tắc: số ghi chú, số giây, số bị bỏ vì chưa có chữ hay chỉ có chữ máy nghe;
  rồi hỏi tên kho (như Nhập kho) và nguồn (điền sẵn từ board và ngày, sửa được, chỉ để mô tả). Không có ô giấy phép: `api` ghi
  `Dữ liệu nội bộ: ghi chú nhật ký` (chủ repo 07/12 bỏ ô cơ sở đồng ý). `POST /imports/notes` tạo một
  lần nhập `SPEECH` cách `UPLOAD` rồi `api` tự dựng zip theo dòng vào bucket `imports` (`common/storage/zip-write.ts`, kiểu
  lưu không nén): `notes/<mã lần chụp>.wav` đúng byte của bucket `captures`, và `metadata.tsv` (`file`, `text`, `speaker`,
  `text_source`) với người nói là mã board, nên mọi lời của một nhà nằm cùng một phía khi chia. Zip đi tiếp đúng đường của
  zip tải lên: kiểm mục lục, manifest, job `import-screen`. Quá `NOTES_PACK_MAX` ghi chú hay quá trần của zip không mở rộng
  (4 GiB) thì từ chối (`NOTES_TOO_MANY`): lọc hẹp lại theo ngày. Không ghi chú nào thì `IMPORT_EMPTY`, không tạo lần nhập.
- **Job huấn luyện là lệnh `make` của repo**, đúng luật của §4.4.2: chỉ đọc repo và `SRPIPE_DATA_ROOT`, tham số `TÊN=giá
  trị`, SIGINT gửi cho cả nhóm tiến trình khi huỷ, học tất định. Danh mục lệnh được phép là
  `ml/configs/common/server_goals.json` (§4.4.2), nên web, máy chủ CadPro và máy phát triển chạy cùng một bộ lệnh. Job
  chạy trong môi trường của máy như lệnh gõ ở terminal: không mang virtualenv hay biến `WORKER_*` của `worker`.
- **Chuỗi học** (chủ repo 04/12): một lần bấm chạy cả nhánh từ dựng đặc trưng tới `.espdl`, mỗi bước là một job có nhật
  ký riêng. Bước sau chỉ được nhận khi mọi bước trước đã `DONE`. Cả chuỗi chạy trên **một máy**, máy nhận bước đầu, vì
  đặc trưng và run nằm trên đĩa của máy ấy; máy ấy phải có mọi lệnh của chuỗi trong danh mục và có GPU nếu một bước cần.
  Bước ra run xong thì `worker` ghi đường dẫn run ấy vào chuỗi và thêm `RUN=<run>` cho các bước nhận run; ra không đúng
  một run mới thì bước ấy lỗi (`RUN_UNCLEAR`), không đoán. Bước cần giá trị người chọn — hàng int8 `ROW=` của
  `ctc-thresholds` và `*-deploy`, chọn theo số sau int8 trên tập thu qua board (§1.3) — ở trạng thái `WAITING` tới khi
  người nhập trên trang chuỗi; nhập sẵn lúc tạo thì chuỗi chạy thẳng tới `.espdl`. Một bước lỗi hay bị huỷ thì các bước
  sau thành `CANCELLED` (`CHAIN_STOPPED`) và chuỗi dừng. **Chạy lại từ bước hỏng** tạo chuỗi mới gồm bước ấy và các bước
  sau, ghim cùng máy, mang theo run đã có: PTQ lỗi không bắt học lại mấy giờ.
- **Bị dừng thì làm tiếp, tự hỏng thì làm lại.** Bước dựng dữ liệu luôn làm tiếp từ các shard đã xong. Lệnh học khai
  `resumes` (§4.4.2) lưu trạng thái trong run của nó ở mỗi lần chấm và khi bị dừng; `worker` ghi run ấy vào
  `Job.resumeFrom` ở mỗi nhịp báo sống, nên máy chết đột ngột web vẫn biết. Chạy lại một job hay một chuỗi bị huỷ hoặc
  mất máy thì bước ấy học tiếp từ đó và ra cùng trọng số với một lượt không đứt (§4.4.2 luật 4); bước tự hỏng thì
  `worker` xoá `resumeFrom`, chạy lại là từ đầu, vì học tiếp từ đúng chỗ ấy sẽ hỏng y như cũ. Run không còn trên máy
  nhận job thì học từ đầu và nhật ký nói vậy.
- **Người dùng nghĩ theo mô hình, không theo lệnh; chuỗi cố định** (chủ repo 04/12, gọn lại 08/12): trang Huấn luyện là
  mỗi mô hình một khối mang tên tiếng Việt của nó (Lệnh, Từ đánh thức, Nhận diện vật thể; không hiện tên chuỗi trần) và
  ba cột — bản đang trên board (ngày học, hàng int8; với `detect` thêm gói, số lớp và mAP int8 trên val đọc từ
  `firmware/models/detect/meta.json`), dữ liệu học (split mà config của mô hình chỉ, số mẩu và giờ của tập học, kiểm,
  thử đọc từ bảng của `SPLIT.md`; với `detect`, chuỗi học từ gói chọn lúc bấm, nên cột này đếm các gói đã tải và có nút
  Tải gói lên ngay trên thẻ), lượt học: lượt đang chạy, không thì lượt xong gần nhất; lượt bị huỷ chỉ nằm ở danh sách
  lượt, lượt lỗi sau lượt xong thêm một dòng đỏ. Nút Huấn luyện lại là nút phụ, mỗi khối một nút, không nút nào mang màu
  thương hiệu vì trang không có một việc chính. Nút Huấn luyện lại chạy chuỗi đúng như danh mục chốt và chỉ hỏi chip
  (danh sách của `configs/common/chip.yaml`): số bước học theo config của mô hình, hàng int8 là `"fixed"` của chuỗi, hôm
  nay là hàng mà `models.lock.json` đang deploy (wake `kl`, command `percentile`). Chip khác chip mặc định thêm
  `SRPIPE_CHIP=` cho mọi bước và bỏ các bước `"deploys"`, vì chúng ghi `firmware/` của repo S3; bản xuất S31 deploy ở
  `esp-sr-s31` (§4.4.2). Kỹ
  sư thử biến thể bằng lệnh lẻ ở tab Nâng cao; biến thể thắng thì sửa chuỗi trong danh mục, một commit. Sau bước
  `ladder`, `worker` đọc `<run>/int8/ladder.yaml` (`int8_<chip>/` với chip khác S3, ADR-0046) và ghi các hàng vào chuỗi
  để trang lượt học hiện số của từng hàng. Bước chờ giá trị chỉ xảy ra với chuỗi không cố định giá trị ấy; khi ấy bảng
  hàng có nút chọn; hộp Huấn luyện lại chỉ hiện dòng hàng int8 với chuỗi có hàng. Bản đang trên board của mỗi mô hình là
  dòng của nó trong `models.lock.json` ở thư mục của máy, cùng `meta.json` của nhánh; `worker` đọc lại hai tệp ấy mỗi lần
  báo sống, nên một `detect-deploy` hay một lần sửa tay hiện ở trang ngay lần báo kế, không đợi khởi động lại `worker`.
- **Nhật ký và tiến độ.** `worker` đẩy từng dòng log lên MinIO theo khúc và ghi tiến độ vào `Job`. Một lệnh báo tiến độ
  và số đo bằng hai khuôn dòng, in qua `srpipe.core.logger` ở đúng chỗ vòng học đã in một hàng lịch sử: `PROGRESS <đã>/<tổng>`
  (như `PROGRESS 500/20000`) và `METRIC step=<n> <tên>=<số> …` (tên `^[a-z][a-z0-9_]{0,39}$`, như `METRIC step=500
  loss=0.12 recall=0.97`). `worker` đọc chúng trong lúc đẩy log: `PROGRESS` thành cột `progress` ở nhịp báo sống kế tiếp,
  `METRIC` thành một hàng của `jobs/<id>/metrics.json` ở bucket nhật ký, ghi lại ở mỗi lần đẩy khúc khi có hàng mới, tối đa
  2 000 hàng (quá thì bỏ một hàng cách một hàng, giữ hàng cuối). `GET /jobs/:id/metrics` trả các hàng ấy; thẻ Số đo của
  một job, ở trang và ở hộp mở tại chỗ, vẽ mỗi số đo một biểu đồ đường theo bước, con trỏ chỉ số của từng bước. Dòng
  sai khuôn chỉ là một dòng log.
- **Kết quả.** Run mới trong `ml/artifacts` được đăng ký thành `Model` kèm `config.resolved.yaml`, `split.lock`, số
  đo int8 của từng chip. Job `ptq` và `deploy` chạy một lần cho mỗi chip (`SRPIPE_CHIP=esp32s31` cho S31, ADR-0046).
- **Bước phát hành** (chủ repo 04/12): chuỗi `wake` và `command` kết thúc bằng `models-pack` (`"release": true`), sau bước
  `"deploys"`, trên cùng máy. Nó đóng `contracts/models.lock.json` vừa deploy thành ảnh model của từng board (B, C; mạng
  `ns` theo lớp của board, §4.5.8) dưới `ml/artifacts/release/` bằng `srpipe.export.pack_models`, và in cho mỗi ảnh một
  dòng `RELEASE kind=MODELS chip=… board=… min_fw=… file=…`. Bước thoát 0 thì `worker` gửi từng ảnh các dòng ấy khai lên
  `api` bằng vé của máy (§10.10), kèm chuỗi và commit của job; `api` chép run của chuỗi vào bản, và ảnh đã là bản của
  đúng đích ấy thì nối chuỗi với bản ấy. Bước không khai ảnh nào, hay `api` từ chối một ảnh, thì bước lỗi
  (`RELEASE_FAILED`, mã của `api` ở nhật ký); chạy lại từ bước hỏng chỉ đóng và gửi lại. Chip khác chip mặc định bỏ bước
  này cùng các bước `"deploys"`, vì ảnh đóng từ `firmware/models/` của repo S3; danh mục từ chối chuỗi có bước phát hành
  đứng trước mọi bước `"deploys"`. Trang lượt học hiện các bản chuỗi ra, dẫn tới trang của từng bản.
- **Model `detect` (YOLO26n).** Repo không học nó (§3.18): nơi học giao một gói như §3.18, `model.pt` và `data/` khuôn
  YOLO có `data.yaml` mang tên lớp, đóng thành một tệp `.zip` mà gốc là `model.pt` và `data/`. `ADMIN`, `ENGINEER` tải
  gói lên ở khối `detect` của tab Huấn luyện: hộp **Tải gói lên** nhận tệp, đặt tên gói (`^[a-z0-9_]{2,40}$`, không
  trùng, gợi ý từ tên tệp), gửi nguyên tệp và hiện tiến độ. Chưa chọn tệp thì hộp hiện **hướng dẫn** khuôn gói của
  Ultralytics (chủ repo 08/12): cây thư mục, `model.pt` là `best.pt` của một lần học YOLO26n bằng Ultralytics đổi tên,
  một dòng nhãn mẫu (số lớp, tâm x, tâm y, rộng, cao, đã chia cho cỡ ảnh) và một `data.yaml` mẫu có `names_vi` để chép. `POST /packages?name=` đẩy thân request thẳng sang MinIO theo
  dòng (bucket `models`, khoá `packages/detect/<mã gói>.zip`), không giữ cả tệp trong bộ nhớ, tính sha256 trên đường đi
  và dừng ở `PACKAGE_MAX_BYTES` (`BODY_TOO_LARGE`); thân request được nhận tới `REQUEST_TIMEOUT_S`. Rồi `api` đọc mục
  lục của zip bằng các đoạn byte (cả zip64), không giải nén: không phải zip thì `PACKAGE_NOT_ZIP`; thiếu `model.pt`,
  `data/data.yaml` hay ảnh và nhãn của `train` và `val` thì `PACKAGE_LAYOUT`; đường tuyệt đối, `..`, liên kết, mục mã
  hoá, hay tổng cỡ khi giải quá `PACKAGE_MAX_BYTES` thì `PACKAGE_UNSAFE`; `names` của `data.yaml` (danh sách, hay bảng
  số thứ tự sang tên) không đọc được thì `PACKAGE_NAMES`. Gói bị từ chối thì object vừa ghi bị xoá. Gói nhận thì `api`
  ghi `DetectPackage`, một manifest `packages/detect/<tên>.json` (khoá zip, sha256, cỡ zip và cỡ khi giải, tên lớp) cho `worker`, và một
  dòng kiểm toán `package.upload`. Gói đã nhận không sửa, không xoá, để run nào cũng tìm lại được đúng gói của nó.
- **Nhãn tiếng Việt của lớp đi theo gói** (chủ repo 08/12; dịch máy đã thử và bỏ vì dịch sai). `data.yaml` có thể mang
  `names_vi`, cùng khuôn với `names` và cùng thứ tự; có mà không đọc được hay khác số lớp thì `PACKAGE_NAMES_VI`. Nhãn ở
  bảng `DetectLabel`, một bảng chung cho mọi model theo tên lớp, nên gói chỉ điền lớp chưa có nhãn, nhãn đã có giữ nguyên.
  Tải xong, hộp **Tải gói lên** sang bước **Nhãn tiếng Việt**: mỗi lớp của gói một ô, lớp chưa có nhãn đứng đầu, ô điền
  sẵn nhãn đang có; lưu thì `PUT /packages/<mã>/labels` ghi nhãn người sửa và một dòng kiểm toán `package.labels`. Khối
  `detect` có nút **Sửa nhãn lớp** cho gói đang chọn. `GET /detect-labels` trả cả bảng cho mọi vai đã đăng nhập; web dùng
  nó để hiện và tìm lớp bằng tiếng Việt, giao diện tiếng Anh hiện tên lớp của model, lớp chưa có nhãn hiện tên ấy.
- **Học lại `detect`** hỏi chip và gói: các gói đã tải, mới trước, hay gói của `detect.yaml` (thư mục có sẵn dưới
  `interim/`, như gói COCO thử); gói chọn thành `SET="package=detect/<tên>"` của chuỗi. Lệnh `detect-import` khai
  `"package": "detect"` trong danh mục, nên trước `make`, `worker` (`packages.py`) đọc manifest của gói ấy. Có manifest
  thì nó tải zip về, so sha256 (`SHA256_MISMATCH`), giải vào `interim/detect/<tên>/` qua một thư mục tạm, chặn như kho
  nhập (`unzip.py`) với trần là cỡ khi giải của manifest, rồi ghi `.package.json` để lần sau thấy đúng sha256 thì không tải lại; không có manifest thì thư mục
  phải có sẵn (`PACKAGE_MISSING`). Chuỗi `detect` của danh mục: `detect-import` (ra run), `detect-ptq` (GPU),
  `detect-eval` với `SPLIT=val` cố định, `detect-deploy` (`"deploys"`: từ chối run trượt cổng mAP, nên bước lỗi, chuỗi
  dừng và không có bản), rồi `vision-pack` (`"release": true`): đóng dòng `detect` của `models.lock.json` thành ảnh thị
  giác của mỗi board có camera (board C) dưới `ml/artifacts/release/` và in dòng `RELEASE kind=VISION …` như
  `models-pack`. `make vision-release` dùng chính bước đóng ấy.
- **Vòng của sản phẩm** (thu mẫu → kiểm → học → nạp lại) dựng trên các bước trên. Lệnh mới là chữ nên thêm lệnh chỉ cần
  gửi bộ lệnh mới; mẫu của người dùng trước hết dùng để kiểm và chỉnh ngưỡng; học lại theo một người chỉ làm khi số đo
  cho thấy chỉnh ngưỡng không đủ.
- **GPU hay CPU.** Mỗi lệnh trong danh mục khai có cần GPU không. `worker` khai `WORKER_GPU=true` nhận mọi job; không thì
  chỉ nhận job không cần GPU. Máy chủ CadPro (`docs/TRIEN_KHAI_HUAN_LUYEN.md`) có thể thành một nơi chạy nữa sau này, qua
  API "Chạy code" của họ.

### 10.10 Phát hành và OTA

| Loại | Ai đưa lên | Phiên bản | Chặn sai chip |
|---|---|---|---|
| `FIRMWARE` | `make release BOARD=<board>` (B hay C) ở máy phát triển hay CI của mỗi repo (S3, S31): dựng đúng ảnh `make product` nạp cho board ấy (profile `bench` với lớp của board, §4.5.8), ký (§7.6), rồi gửi lên `api` bằng vé của máy | `PROJECT_VER` dạng MAJOR.MINOR.PATCH, để `minFwVersion` so được; đối lại với `esp_app_desc_t` trong ảnh | khoá gồm chip và board; lúc nhận `api` đọc chip id trong header ảnh app (`ESP_CHIP_ID_*`) và từ chối ảnh dựng cho chip khác chip máy khai; `api` từ chối rollout tới board khác chip |
| `MODELS` | bước `models-pack` cuối chuỗi học (§10.9), hay `make models-release BOARD=<board>` ở máy phát triển | `img-<crc32 header>` như face attendance §7.7: CRC-32 (zlib) của 1 024 B header của ảnh, 8 chữ số hex thường; board tính lúc khởi động và báo ở `models` | header khuôn 12 không ghi chip, nên chip là chip máy khai (chip mặc định của `configs/common/chip.yaml`) và `api` không kiểm được; chặn bằng header cần thêm trường chip vào `storage_model_header_t` (đổi khuôn, §6.3) |
| `VISION` | ảnh thị giác của `detect` (§3.18): `make vision-release BOARD=C` đóng dòng `detect` của `models.lock.json` như `make vision-flash` rồi gửi, hay job trên web | `vis-<crc32 của header 4 KB>`, như board tính lúc khởi động và báo ở `vision` | chip là chip máy khai như `MODELS`; đích là chip và board, nên chỉ tới loại board có camera; đi `down/ota` loại `VISION` qua app cứu hộ (§7.6), board báo `vision` mới |

**Chỉ máy đưa bản lên** (chủ repo 04/12). Web không có đường tải lên: danh sách và trang một bản chỉ đọc, và nói bản từ
đâu ra (§10.12). Mỗi máy được phát hành — máy phát triển, máy chủ GPU, CI — giữ một **vé riêng**: 32 byte ngẫu nhiên viết
hex, ở `WORKER_API_TOKEN` của `worker/.env`, cạnh `WORKER_API_URL` (CI: secret cùng tên). `api` chỉ giữ sha256 của từng
vé kèm tên máy, ở `RELEASE_PUBLISHERS` (`tên:sha256`, cách nhau dấu phẩy), so trong thời gian hằng: như vé phát hành của
face attendance §7.7, nhưng mỗi máy một vé để biết máy nào gửi; tên là `WORKER_NAME` của máy ấy. `make release-token`
chạy trên chính máy ấy tạo vé một lần, ghi vào `worker/.env` và in dòng cần thêm vào `RELEASE_PUBLISHERS`; vé không rời
máy, chỉ sha256 đi tới `api`. `POST /releases` chỉ nhận vé máy: thiếu vé, vé lạ, hay phiên đăng nhập của bất kỳ ai, kể cả
`ADMIN`, đều nhận `PUBLISH_TOKEN_REJECTED` (401); `RELEASE_PUBLISHERS` rỗng thì `PUBLISHING_OFF` (403). Mỗi lần gửi để
lại một dòng kiểm toán `release.publish` mang tên máy (`meta.machine`), không người làm. Vé không vào môi trường của job:
`worker` lọc mọi biến `WORKER_*` khỏi `make` (§10.9).

**Nhận bản.** Tệp đi nguyên thân yêu cầu (`application/octet-stream`); loại, chip, board, commit dựng ra tệp, và khi có
thì phiên bản khai, `minFwVersion`, ghi chú, chuỗi học ở query. Ảnh app phải có magic `0xE9`, `esp_app_desc_t`, checksum
và sha256 nối sau ảnh khớp; ảnh model phải mở bằng `SRMD` và mọi mục nằm trong tệp, khớp sha256 header ghi, vì một mục
hỏng nạp thành model vắng mà không còn ảnh cũ để quay về (§7.6). Phiên bản khai khác phiên bản trong tệp thì
`RELEASE_VERSION_MISMATCH`; tệp quá `RELEASE_MAX_BYTES` (mặc định 8 MiB, `models_0` của S3) bị từ chối. `api` cất tệp vào
bucket `firmware` hay `models` dưới `releases/<id>.bin` rồi mới ghi dòng `Release`, kèm máy, commit, và với bản từ chuỗi
học thì chuỗi ấy cùng run của nó. Đích của một bản là (loại, chip, board), và **một tệp cho một đích chỉ là một bản**: gửi
lại đúng tệp ấy cho đúng đích thì `api` trả bản đã có (`existing`) và nối chuỗi học kèm theo với bản ấy, không báo lỗi;
tệp giống hệt cho đích khác là bản riêng của đích ấy. Mỗi đích chỉ có một tệp cho một phiên bản (`RELEASE_VERSION_TAKEN`),
vì board báo phiên bản chứ không báo sha256. Chuỗi học kèm theo phải ghim vào chính máy gửi (`CHAIN_OTHER_MACHINE`), vì
chỉ máy ấy giữ run của chuỗi.

**`make release BOARD=<board>`** gửi ảnh kèm `PROJECT_VER` khai, để `api` đối lại với ảnh. Nó từ chối khi `firmware/` hay
`contracts/` còn thay đổi chưa commit (trừ `firmware/models/` và `models.lock.json`, vốn không vào ảnh app), vì bản ghi
commit dựng ra nó; khi `sdkconfig.secrets` không bật ký; và khi `espsecure verify-signature` không nhận ảnh bằng khoá ở
đó, vì app cứu hộ của board từ chối ảnh ký sai khoá (§7.6). Ảnh mang giờ dựng, nên dựng lại cùng `PROJECT_VER` ra tệp
khác và nhận `RELEASE_VERSION_TAKEN`: tăng `PROJECT_VER` trong một commit. `make models-release BOARD=<board>` và
`make vision-release BOARD=<board>` đóng ảnh như bước `models-pack`, `vision-pack` (§10.9) rồi gửi với `minFwVersion` là
`PROJECT_VER` của commit, hay `MIN_FW=`; bước phát hành của chuỗi học luôn gửi `PROJECT_VER`. Số ấy là firmware chắc chạy
được ảnh, vì dựng từ cùng commit nên có mọi op ảnh dùng, chứ không phải bản thấp nhất chạy được: ảnh có thể chạy trên
firmware cũ hơn mà `api` không biết.

**Rollout** (chủ repo 04/12, như face attendance §7.7: một nút cho cả đội, một nút cho một máy, cả hai nằm ở Thiết bị).
Một board **cũ hơn** một bản khi: firmware so theo số `X.Y.Z`, nên board chạy bản mới hơn bản phát hành mới nhất (dựng
tay rồi nạp qua cáp hay `make ota`) không bao giờ bị mời hạ bản (05/12: board C chạy 0.1.2 bị mời 0.1.0); ảnh model và ảnh
thị giác mang mã nội dung, không thứ tự, nên khác bản mới nhất là cũ hơn.
`ADMIN` hay `ENGINEER` bấm ở bốn chỗ, và chỉ bốn chỗ:

- **Thẻ Bản mới nhất** ở cột phải của danh sách Thiết bị: mỗi đích (chip và board, như ESP32-S3 · board C) vài dòng bản
  `FIRMWARE`, `MODELS`, `VISION` mới nhất của đích ấy, mỗi dòng dẫn tới trang của bản; dưới là số board chạy bản cũ hơn,
  đang cập nhật, offline của mọi đích, ghi chú của bản mới nhất, và một nút **Cập nhật cả đội (N)**; hộp xác nhận nêu từng
  board với bước đầu của nó. `POST /rollouts/update` (chip và board tuỳ chọn, để trống là mọi đích) mời mọi board mời được.
  Danh sách đang lọc theo một dự án thì thẻ chỉ tính board của dự án ấy (`GET /rollouts/fleet?projectId=`) và nút thành
  **Cập nhật cả dự án (N)** (`projectId` của `POST /rollouts/update`): rollout theo dự án đi qua đúng thẻ này, không thêm chỗ
  bấm thứ tư.
- **Thẻ Cập nhật** của một board, đầu tab Tình trạng: một câu nói board làm gì khi được mời, rồi "Board đang chạy bản mới
  nhất", hay "Có bản cập nhật: Firmware 0.1.3 · Ảnh model img-…" kèm ghi chú và nút Cập nhật
  (`POST /rollouts/:deviceId/update`); cuối thẻ là dải trạng thái của lời mời gần nhất, cả khi đã xong.
- **Nút Đổi ở từng dòng phiên bản** trong thẻ Thông tin của một board có `ota` (chủ repo 08/12): cạnh Firmware, Ảnh model,
  và Ảnh thị giác ở board có `camera`. Hộp Đổi liệt kê mọi bản loại ấy của chip và board của board, mới trước, tìm theo
  phiên bản và ghi chú, mỗi bản kèm lúc nhận, ghi chú, firmware tối thiểu, số lớp với ảnh thị giác, và lý do chưa mời được
  ngay trên dòng (`GET /rollouts/:deviceId/releases?kind=`). Chọn một bản thì chỉ board ấy được mời
  (`POST /releases/:id/offer`), kể cả bản cũ hơn bản nó đang chạy: đây là đường đưa **một** board về bản cũ, như đưa board C
  từ ảnh thị giác nông nghiệp về COCO.
- **Thẻ Board của trang một bản** (trang riêng lẫn hộp mở tại chỗ ở Phát hành; chủ repo 08/12, gọn như danh sách tick của
  phiên bản dữ liệu): mọi board đã nhận cùng chip và board với bản, một dòng mỗi board gồm tên, mã, phiên bản loại ấy nó
  đang chạy, rồi tình trạng: Đang chạy bản này, lời mời bản này đang chạy hay lỗi, hay lý do chưa mời được bằng chữ đỏ như
  hộp Đổi (lý do về chính board, như offline, bằng chữ xám); board chưa mời được thì ô tick khoá. Đầu thẻ một dòng đếm số
  board mời được trên tổng (`/boards/counts`); ô tìm theo tên và mã chỉ hiện khi danh sách dài hơn một trang
  (`GET /releases/:id/boards`). Cuối thẻ một nút: **Mời N board đã chọn** (`POST /releases/:id/offer`), hay sau
  **Chọn mọi board mời được** thì **Mời mọi board mời được (N)** (`POST /releases/:id/offer-all`); hộp xác nhận nêu tên
  từng board. Bản không phải bản mới nhất vẫn mời được: đây là đường đưa **nhiều** board về bản cũ. Đầu trang không có nút
  mời: nút nằm cạnh danh sách để người bấm thấy board nào sẽ đi. Mời nhiều board làm trên máy tính.

Ba loại bản đi chung một đường và một luật: firmware, ảnh model tiếng nói, ảnh thị giác đều cập nhật bằng nút Cập nhật,
đổi cho một board bằng hộp Đổi và cho nhiều board bằng thẻ Board của bản, cùng một luật từ chối (đoạn
`POST /releases/:id/offer` bên dưới).

**Một lần bấm Cập nhật đưa board lên đủ** (như face attendance §7.7). `api` tính đường của board: firmware mới nhất nếu
chưa chạy, rồi ảnh model mới nhất, rồi ảnh thị giác mới nhất, vì ảnh model và ảnh thị giác có thể cần firmware mới. Nó mời
bước đầu và ghi lần bấm lên `Device`: lúc bấm, người bấm, và bước kế để thẻ nói "sau đó board tự cài …". Khi `up/status`
cho thấy board đã lên bước ấy, `api` tính lại đường từ bản board đang chạy và mời bước kế, mang tên người bấm; lần bấm
được xoá trước khi gửi, có điều kiện trên lúc bấm, nên hai status liền nhau không mời hai lần. Bước kết thúc mà chưa lên
bản (`FAILED`, `ROLLED_BACK`, `INTERRUPTED`, `EXPIRED`) dừng lần bấm. Mời một bản nêu tên (trang một bản) không kèm lần bấm.

**Tiến độ nằm ở danh sách Thiết bị**, không ở trang riêng: với `ADMIN`, `ENGINEER`, cột Trạng thái của mỗi board mang
thêm nhãn Có bản cập nhật, Đang cập nhật…, hay Cập nhật lỗi, nên nhãn còn cả trên thẻ của điện thoại, và bộ lọc trạng
thái có lựa chọn **Có bản cập nhật** (`show=update`) với số đếm trong lựa chọn. `api` so bản board báo với bản mới
nhất của đích ngay trong SQL, nên lọc và đếm đúng cả với 5 000 board. Địa chỉ cũ `/rollouts` chỉ còn chuyển sang danh
sách ấy đã lọc Có bản cập nhật, để link đã lưu vẫn mở đúng chỗ.
`POST /releases/:id/offer` nhận một lô board nêu tên (tối đa `BATCH_MAX`) cho hộp Đổi của một board, công cụ và e2e; mọi đường mời
trả số board đã mời cùng mã từ chối của từng board còn lại. Board chỉ được mời khi nó đã nhận (`DEVICE_NOT_ACTIVE`), đang online (`DEVICE_OFFLINE`, vì `down/ota`
không giữ lại), đúng chip và board của bản (`RELEASE_WRONG_TARGET`: bản S3 không tới board S31), chưa chạy đúng bản ấy
(`RELEASE_ALREADY_RUNNING`; thẻ Cập nhật của board và nút Cập nhật chỉ mời bản mới hơn, nên board chạy firmware mới hơn theo
X.Y.Z thấy bản cũ là `RELEASE_ALREADY_RUNNING`, còn mời một bản ở trang bản ấy hay ở hộp Đổi vẫn đưa board về bản cũ
được), với bản `MODELS` hay `VISION` đang chạy firmware từ `minFwVersion` của bản trở lên (`RELEASE_NEEDS_FIRMWARE`), với bản
`VISION` không để ảnh nào của bộ việc board đang dùng hay đang chờ hết vật model nhận ra (`RELEASE_LACKS_OBJECTS`, §3.22), với bản
`FIRMWARE` không kéo board xuống dưới mức ảnh nó đang giữ (`RELEASE_BELOW_IMAGES`), và không đang cập nhật
(`OTA_IN_PROGRESS`). Board đang ở app cứu hộ được mời bản `FIRMWARE`: đó là đường sửa firmware hỏng.

**Đổi model thị giác mà luật vật đi theo, một lần bấm** (E16-T78, chủ repo 18/12 và 19/12). Trong hộp Đổi bản `VISION` của một
board, bản chỉ vướng `RELEASE_LACKS_OBJECTS` có nút Sửa việc rồi đổi. Hộp có hai cách, chọn một:
- **Sửa ảnh bị trống**: hộp kể từng ảnh của bộ việc board đang dùng mà model mới sẽ để trống vật (việc, ảnh thứ mấy, vật đang đòi).
  Mỗi ảnh có một danh sách tick các vật của model mới, ít nhất một, và hai câu của ảnh ấy (Máy mời chụp, Máy báo chưa thấy vật): câu
  tự viết hiện sẵn để sửa, ô trống là câu tự ghép tên các vật đã tick, hiện mờ trong ô. Luồng không tự sửa câu tự viết, nên câu nêu
  tên vật cũ phải sửa ngay ở đây.
- **Đổi sang bộ việc khác**: chọn một bộ việc đã soạn ở trang Việc, nơi thêm việc mới cần vật của model mới, bỏ việc hay đổi câu như
  mọi lần sửa. Hộp kể mỗi bộ có việc kèm số ảnh model mới sẽ để trống; bộ còn ảnh trống không chọn được. Những sửa không dính tới
  model (thứ tự, phép kiểm ảnh, câu vào, câu kết) chỉ nằm ở trang Việc.

`POST /rollouts/:deviceId/vision-switch` mang `picks` hoặc `setId`, đúng một trong hai. Nó kiểm phạm vi, bản ấy mời được nếu không
vì vật, board chưa có chuỗi nào đang chạy (`VISION_SWITCH_RUNNING`), rồi:
- Với `picks`: mọi ảnh sẽ trống đều có vật chọn, mọi vật chọn nằm trong lớp của bản (`VISION_PICKS_INVALID`), câu mới đọc được
  (`LINE_CHARS`, `LINE_LONG`). Trong một giao dịch **thêm** vật chọn vào hành động (vật cũ và câu cũ giữ nguyên) và ghi
  `VisionSwitch` ở bước `SET` cùng câu mới. Sau đó gửi bộ của board như nút Gửi (chờ giọng, §10.17).
- Với `setId`: bộ ấy có việc, khác bộ board đang dùng, và model mới nhận ra ít nhất một vật của mọi ảnh
  (`VISION_SET_LACKS_OBJECTS`). Ghi `VisionSwitch` ở bước `SET` mang bộ đích và mời ảnh thị giác ngay.

Câu của bộ sau cùng (vật cũ đã bỏ, câu mới) được đọc giọng ngay lúc bấm: `wantedLines` tính cả câu ấy của mọi chuỗi đang chạy, nên
bước cuối không phải chờ đọc. Mỗi bước đi tiếp khi board báo, đọc ngay trong tin của board chứ không đọc `Device`:
1. `SET`: với `picks`, `heartbeat.activitiesVersion` lớn hơn bản lúc bấm; với `setId`, tin bất kỳ của board. Khi ấy mời ảnh thị giác
   (`rollouts.offer`; đường `setId` bỏ qua `RELEASE_LACKS_OBJECTS` vì bộ đích tới ngay sau ảnh) và sang `OTA`. Board ngoại tuyến hay
   đang cập nhật thì chờ tin sau.
2. `OTA`: `vision.version` của `heartbeat` hay `status` bằng bản thị giác của bản phát hành thì sang `PRUNE`.
3. `PRUNE`:
   - Với `picks`: bỏ khỏi mỗi hành động đã chọn các vật cũ model mới không biết và ghi câu mới. Ngoại lệ là khi một board khác có bộ
     mang việc ấy còn chạy model không biết vật chọn nào: board ấy còn cần vật cũ, nên vật cũ ở lại và câu cũ ở lại theo.
   - Với `setId`: chuyển board sang bộ đích.

   Rồi gửi bộ như nút Gửi, xét vật theo model board vừa báo, chờ `heartbeat` báo bản mới hơn, rồi `DONE`. Không có gì đổi thì `DONE`
   ngay.

Ở mọi bước board giữ một cặp model và luật hợp lệ:
- Với `picks`, giữa `SET` và `PRUNE` mỗi ảnh mang cả vật cũ lẫn vật mới. Câu cũ ở lại tới `PRUNE`, vì model cũ còn chạy tới khi ảnh
  mới vào.
- Với `setId`, giữa `OTA` và `PRUNE` board chạy model mới với bộ cũ, và firmware không mở việc có ảnh không còn vật nào (dưới).

Mất mạng thì chuỗi đứng chờ tin sau của board. OTA hỏng hay quá hạn thì chuỗi ở lại `OTA`, board chạy model cũ, trang board có Mời
lại. Huỷ dừng chuỗi ở bước đang tới; vật đã thêm vẫn đúng với cả hai model. Trang board có dòng Đổi model kể bước, cập nhật qua
socket.

Lúc mở một việc, ảnh đòi vật mà model đang chạy không nhận ra vật nào trong số ấy thì firmware không mở lượt. Không có model, như khi
khe `vision_0` đang ghi, cũng tính là không nhận ra. Board nói câu `updating` của bộ việc ("Máy đang cập nhật model, chưa làm việc có
ảnh được."). Nhờ vậy không lúc nào board nhận một ảnh bất kỳ hay bắt chụp mãi một vật nó không thấy.

**Hạ firmware không bỏ rơi ảnh đang chạy** (chủ repo 08/12). Mức của board là `minFwVersion` cao nhất trong ảnh model và
ảnh thị giác nó đang giữ, đọc từ bản phát hành cùng chip và board mang đúng phiên bản board báo; ảnh không do bản nào đưa
lên, như ảnh nạp bằng `make`, không có mức. Bản `FIRMWARE` dưới mức bị từ chối chỉ khi firmware board đang chạy đạt mức:
board đã dưới mức không mất gì thêm, và board ở app cứu hộ báo `recovery-…` không so được nên vẫn được mời firmware để
sửa. Muốn hạ firmware thì đổi ảnh về bản có mức thấp hơn trước, ở chính hộp Đổi. Mức là firmware dựng cùng commit với
ảnh (Nhận bản ở trên) nên luật chặt hơn điều ảnh thật cần; đổi lại không lần hạ nào để board chạy ảnh mà firmware không
đọc được. Lớp chặn cuối là chính board: header ảnh thị giác sai magic, `format_ver` hay sha256 thì tắt `detect` (§3.18).

**Lời mời.** Mỗi board giữ lời mời mới nhất trên `Device`: bản, lúc mời, người mời, hạn link, báo cuối của board sau
lời mời, và lần bấm Cập nhật còn dở. `api` ghi lời mời có điều kiện trên lời mời cũ rồi mới gửi `down/ota`, nên hai lần
bấm cùng lúc chỉ một lần đi; gửi hỏng thì trả lại lời mời cũ. Mỗi lời mời một dòng kiểm toán `release.offer` mang người mời.

**Link tải.** `<BOARD_API_URL>/releases/<id>/image/<deviceId>?exp=…&sig=…`, ký bằng `storage/signed-link.ts` như ảnh
của Nhật ký (§10.14), mở được từ một tới hai cửa sổ `RELEASE_LINK_SECONDS` (mặc định 3 600 s). Route công khai, chỉ mở
khi chữ ký khớp, link còn hạn và bản ấy còn là lời mời của board ấy; `api` đọc tệp từ MinIO và gửi nguyên với
`Content-Length`, vì app cứu hộ chỉ xoá khe khi cỡ khớp (§7.6). `BOARD_API_URL` là địa chỉ board tới được `api`, như
`http://<IP LAN của máy chạy web>:8080/api`; người dùng mở web qua địa chỉ khác (`localhost`), nên đây là biến riêng.
Không có nó thì không mời được (`OTA_OFF`). Máy bàn thử đổi địa chỉ theo hotspot, nên `make wifi-point` và `make wifi`
viết lại máy trong biến này cùng lúc trỏ broker của board (§7.2).

**Trạng thái của lời mời**, suy lúc đọc từ `Device` và chỉ từ các `up/status` `ONLINE` tới sau lời mời (bản broker giữ lại
có từ trước). Dòng đầu tiên đúng là trạng thái:

| Trạng thái | Khi |
|---|---|
| `DONE` Xong | board chạy đúng phiên bản của bản: `fw` với `FIRMWARE`, `models` với `MODELS` |
| `WAITING` Đã mời | chưa có báo nào sau lời mời và link còn hạn; trong `OTA_WAIT_SECONDS` (mặc định 300) đầu tiên board coi như đang bận |
| `EXPIRED` Hết hạn | chưa có báo nào sau lời mời và link đã hết hạn |
| `STUCK` Kẹt ở app cứu hộ | báo cuối từ app cứu hộ, kết quả khác `ROLLED_BACK`, và board đã ở app cứu hộ quá `OTA_STUCK_MINUTES` (tính từ báo đầu tiên của nó, `otaRecoverySince`) |
| `UPDATING` Đang cập nhật | báo cuối từ app cứu hộ (`fw` là `recovery-<phiên bản>`), kết quả khác `ROLLED_BACK`; kèm phần trăm đã tải (`otaProgressPct`) |
| `ROLLED_BACK` Bị quay về | báo cuối mang kết quả `ROLLED_BACK` |
| `FAILED` Lỗi | báo cuối từ firmware sản phẩm mang một kết quả lỗi của §7.6, mã lỗi hiện kèm |
| `INTERRUPTED` Bị ngắt | báo cuối từ firmware sản phẩm, chưa chạy bản, kết quả `NONE` hay `OK`: board quay về bản cũ mà không có kết quả mới |

Board bận khi `WAITING` trong `OTA_WAIT_SECONDS`, hay `UPDATING` khi link còn hạn. Board quay về `ota_0` báo kết quả qua
`up/status` lúc nối MQTT; board ghi yêu cầu mới thì kết quả về `NONE` (§7.6 bước 1), nên kết quả nó báo luôn nói về lời
mời gần nhất. Board chạy firmware cũ hơn luật ấy có thể báo kết quả của lần cập nhật trước, và `api` đọc thành `FAILED`
hay `INTERRUPTED` cho tới khi board lên firmware mới.

**Mời lại.** Mỗi phút (một instance `api` qua khoá Redis) và mỗi lần board báo từ app cứu hộ, board online đang ở app cứu
hộ mà link của lời mời đã hết hạn được gửi lại đúng bản ấy với link mới, dòng kiểm toán `release.reoffer` không người làm.
App cứu hộ nhận `down/ota` giữa hai lần thử và yêu cầu mới thay yêu cầu cũ (§7.6), nên board đứng chờ vì link hết hạn hay
vì firmware ở `ota_0` hỏng đi tiếp được mà không ai phải bấm. Lời mời đổi thì `api` báo `rollout` qua socket cho `ADMIN`,
`ENGINEER`; web đọc lại thẻ và tab Rollout.

### 10.11 Thông báo

Một hệ thông báo cho cả hệ web và cả ba vai, chép trung tâm thông báo của face attendance (§9.21.4 và epic E27 của repo
ấy) rồi cắt cho vừa esp-sr (chủ repo 07/12). Hệ tự sinh mọi thông báo, cho đúng người theo vai và theo board người ấy giữ;
không có luật do người dùng tự đặt (chủ repo 07/12 bỏ trình đặt luật nhắc: thông báo như face attendance, mỗi người chỉ
bật tắt từng loại). Mỗi tài khoản có một chuông trên thanh trên, một mục **Thông báo** trên thanh bên, tin đẩy tới điện thoại
hay máy tính đã bật, và chọn nhận loại nào ở Cài đặt › Thông báo.

**Tin và việc là hai thứ.**

| | Tin | Việc |
|---|---|---|
| Nói gì | một chuyện đã xảy ra: board đã cập nhật xong, một lượt học đã xong, một tài khoản vừa bị khoá | một việc còn chờ: board có việc thu, mẫu chờ người nghe quá lâu, board chờ nhận, thẻ nhớ sắp đầy, máy chạy job mất liên lạc |
| Lưu ở | một dòng `Notification` mỗi người nhận | **một** dòng `NoticeItem` cho việc, cộng một dòng `Notification` mỗi người nhận trỏ vào nó |
| Trạng thái | của riêng người đọc: chưa đọc, đã đọc, đã cất | của chính việc: `OPEN` rồi `DONE` (kèm kết quả và người làm), `CLEARED` (tình trạng tự hết) hay `EXPIRED` (việc không còn nghĩa) |

Đã đọc là *tôi đã thấy*; xong là *việc đã được làm*, và mọi người nhận thấy cùng một kết quả. Việc đóng đúng một lần, bằng
`UPDATE … WHERE state = 'OPEN'`; dòng của mọi người nhận thành đã đọc, rời tab Cần làm và đọc "Đã xong lúc T", "Đã được X
xử lý lúc T" hay "Tự hết lúc T"; một tin realtime tới mọi máy đang mở của họ, nên người thứ hai không bấm vào một việc đã
xong.

**Bảng nghiệp vụ là sự thật; việc chỉ là bóng của nó.** Board, việc thu, mẫu, job và Sức khoẻ quyết một việc còn mở hay
không. Việc mở và đóng ngay sau lần ghi nghiệp vụ hay ngay khi tin của board tới, và lỗi ở bước ấy chỉ ghi log: một thông
báo hỏng không làm hỏng việc nó mô tả, và không làm cầu MQTT gửi lại tin. Bù lại, lượt quét mỗi `NOTICE_SWEEP_SECONDS`
(mặc định 60) mở việc còn thiếu, đóng việc mà tình trạng đã hết, và tính lại người nhận của mọi việc đang mở.

**Các loại.** Mỗi loại một dòng ở bảng tra `notifications/notice-kinds.ts` của `api` (nhóm, mức, tin hay việc, người
nhận, khoá `facts` được phép, đóng tay được không) và một dòng ở `components/notifications/kinds.ts` của web (biểu tượng,
câu, trang mở); thêm một loại là một giá trị enum, hai dòng bảng tra và các câu ở hai catalogue, cả câu màn khoá. Người
nhận chỉ có ba dạng: một số vai; **chủ board**, tức tài khoản `USER` đang giữ board ấy, nên `USER` chỉ nghe về board của
mình; và **người tạo**, tức người chạy job. Không gì của kỹ sư tới `USER` (§10.4): tin về board của họ không nêu phiên bản,
RAM hay mã lỗi.
Ngưỡng là biến `NOTICE_*` của `api` (§4.9), không gõ vào code; ngưỡng thẻ nhớ là `outbox.card_free_min_pct` của
`vision.yaml`, đúng ngưỡng board bắt đầu dọn thẻ.

| `kind` | Tin hay việc | Mức | Tới ai | Mở khi | Đóng khi | Mở trang |
|---|---|---|---|---|---|---|
| `BOARD_OFFLINE` | việc `board-offline:<board>`, mở lại được | `WARNING` | chủ board, `ADMIN`, `ENGINEER` | board đã nhận offline quá `NOTICE_OFFLINE_MINUTES` (mặc định 30) | board online lại → `CLEARED`; người nhận đóng tay | trang board |
| `BOARD_CARD` | việc `board-card:<board>`, mở lại được | `WARNING` | chủ board, `ADMIN`, `ENGINEER` | `heartbeat` có khối `sd` nói: không gắn được thẻ, còn trống dưới `OUTBOX_CARD_FREE_MIN_PCT`, hay có lần ghi thẻ hỏng từ lúc khởi động | một `heartbeat` cho thấy thẻ ổn → `CLEARED`; người nhận đóng tay | trang board, mục Sức khoẻ mở sẵn với quản trị |
| `BOARD_GPS` | việc `board-gps:<board>`, mở lại được | `WARNING` | chủ board, `ADMIN`, `ENGINEER` | `up/sensors` nói anten GPS hở, hay board vẫn gửi số đo mà không có vị trí suốt `NOTICE_GPS_LOST_MINUTES` (mặc định 30) | có vị trí lại và anten không hở → `CLEARED`; người nhận đóng tay | trang board, mục Cảm biến mở sẵn |
| `BOARD_RAM_LOW` | việc `board-ram:<board>`, mở lại được | `WARNING` | `ADMIN`, `ENGINEER` | `heartbeat` có RAM trong thấp nhất từ lúc khởi động (`heapInternalMin`) dưới `NOTICE_RAM_MIN_KIB` (mặc định 4, dưới hẳn đáy thường của board ở `measurements/board_c.md`) | một `heartbeat` trên ngưỡng, tức board đã khởi động lại → `CLEARED`; người nhận đóng tay | trang board, mục Sức khoẻ |
| `BOARD_RESET` | tin, một dòng mỗi lần khởi động | `WARNING` | `ADMIN`, `ENGINEER` | `heartbeat` mang `resetReason` của một lần sập: `PANIC`, `INT_WDT`, `TASK_WDT`, `WDT`, `CPU_LOCKUP`, `BROWNOUT`, `PWR_GLITCH`; lần khởi động cũ hơn một ngày không còn là tin | — | trang board, mục Sức khoẻ |
| `BOARD_UPDATE` | tin, một dòng mỗi board | `INFO` | chủ board | board được mời cập nhật, đã cập nhật xong, hay cập nhật không xong (§10.10); dòng nổi lại ở mỗi bước, không nêu phiên bản | — | trang board |
| `UPDATE_FAILED` | việc `update-failed:<board>`, mở lại được | `WARNING` | `ADMIN`, `ENGINEER` | lời mời của board kết thúc `FAILED`, `ROLLED_BACK` hay `INTERRUPTED` (§10.10) | board chạy được bản ấy, hay có lời mời mới → `CLEARED`; người nhận đóng tay | trang board, mục Cập nhật |
| `BOARD_PENDING` | việc `board-pending:<board>` | `ACTION` | `ADMIN`, `ENGINEER` | một board chưa có trong sổ nối broker (`PENDING`, §10.6) | nhận vào sổ, hay một người dùng nhận qua link → `DONE` (`ACCEPTED`), kèm người nhận | trang board |
| `BOARD_CLAIMED` | tin | `INFO` | `ADMIN`, `ENGINEER` | một người dùng nhận board qua link nhận máy (§10.6) | — | trang board |
| `CAPTURE_STUCK` | việc `capture-stuck:<board>`, mở lại được | `WARNING` | `ADMIN`, `ENGINEER` | board có bản ghi lần chụp chờ đủ tệp quá `NOTICE_CAPTURE_STUCK_HOURS` (mặc định 6, §10.6) | mọi lần chụp ấy đã đủ → `CLEARED`; người nhận đóng tay | Nhật ký lọc theo board |
| `CAPTURE_RETAKE` | tin, mỗi board một dòng đang mở | `INFO` | chủ board | một lần chụp mới nhất được chấm của board ấy chưa đạt (`quality`, §3.19) và tới server trong `NOTICE_RETAKE_MINUTES` phút kể từ lúc bấm máy (mặc định 10), gửi bù hay không; `facts` là các mã lý do | lần chụp được chấm kế tiếp, cũng trong chừng ấy phút: đạt thì dòng cũ cất đi, chưa đạt thì dòng mới thay nó | Nhật ký mở đúng lần chụp |
| `SAMPLE_REQUEST` | việc `sample-request:<việc thu>` | `ACTION` | chủ board | quản trị giao việc thu cho board (§10.7) | mọi người dùng có phần đã thu đủ → `DONE` (`COMPLETED`); việc thu bị huỷ, bị việc mới thay, hay board trao tay → `EXPIRED` | trang board, mục Người thu mở sẵn |
| `SAMPLE_AGAIN` | tin, một dòng mỗi việc thu | `INFO` | chủ board | một mẫu của việc thu bị loại, do máy kiểm hay người duyệt (§10.8); dòng nổi lại khi số câu phải thu lại đổi | — | trang board, mục Người thu |
| `SAMPLES_WAITING` | việc `samples-waiting`, mở lại được | `ACTION` | `ADMIN`, `ENGINEER` | có mẫu `REVIEW` chờ người nghe quá `NOTICE_REVIEW_WAIT_HOURS` (mặc định 24) | không mẫu nào còn chờ quá ngần ấy → `DONE` (`COMPLETED`) | Chờ duyệt |
| `JOB_DONE` | tin, một dòng mỗi lượt học hay job lẻ | `INFO` | người tạo, khi còn là `ADMIN`, `ENGINEER` | một chuỗi học hay một job ngoài chuỗi kết thúc `DONE` | — | lượt học hay job |
| `JOB_FAILED` | tin, một dòng mỗi lượt học hay job lẻ | `WARNING` | `ADMIN`, `ENGINEER` | một chuỗi học hay một job ngoài chuỗi kết thúc `FAILED`; bị huỷ thì không | — | lượt học hay job |
| `SYSTEM_ALERT` | việc `system-alert:<phép kiểm>`, mở lại được | `CRITICAL` | `ADMIN` | một phép kiểm của trang Sức khoẻ thành xấu: Redis, MinIO hay cầu MQTT `DOWN`; một máy chạy job im quá `WORKER_LOST_SECONDS`; job chờ mà không máy nào nhận được; ổ MinIO dưới `DISK_FREE_MIN_PCT`; thiếu phân vùng tháng sau (§10.5) | phép kiểm ấy tốt lại → `CLEARED`; `ADMIN` đóng tay | Sức khoẻ |
| `ACCOUNT_LOCKED` | tin, một dòng mỗi tài khoản | `WARNING` | `ADMIN` | một tài khoản bị khoá đăng nhập ở mọi nơi sau `LOGIN_NAME_MISSES` lần sai từ mọi địa chỉ cộng lại (§10.14); khoá ở một địa chỉ không báo; lần khoá sau nổi lại dòng ấy | — | Tài khoản, tìm sẵn tài khoản ấy |

Job xong và job hỏng là hai loại vì người cần biết khác nhau: lượt học mình chạy đã xong chỉ người chạy chờ, còn một lượt
hỏng là việc của cả đội. Lượt quét chỉ nói về chuỗi, job kết thúc trong 24 giờ qua, nên lần triển khai đầu không đổ ra cả lịch
sử. Lần chụp chưa đủ tệp, RAM thấp và lần sập là việc của kỹ sư, nên không tới `USER`; board offline, thẻ nhớ và GPS tới
cả chủ board, vì họ cắm lại điện, thay thẻ hay dời board được. Ảnh chưa đạt tới chủ board, người chụp lại được; lần chụp tới
server muộn hơn `NOTICE_RETAKE_MINUTES` thì không báo, vì lúc ấy chụp lại đã muộn, còn rớt mạng vài giây thì vẫn báo. Lần chụp
cũ tới sau một lần chụp mới hơn đã được chấm cũng không báo: người ta đã chụp lại rồi.

**Việc của một tình trạng lặp lại mở lại được dưới đúng khoá cũ** (các dòng ghi "mở lại được"). Khi phép kiểm thấy tình
trạng đã hết, việc đang mở thành `CLEARED`, và việc đã đóng dưới khoá ấy chuyển sang khoá `<khoá>:<lúc đóng, mili giây>`,
giữ nguyên ai đã xử lý và lúc nào; lần tình trạng quay lại thì việc mới mở dưới khoá cũ. Việc đóng tay mà tình trạng chưa
hết thì vẫn giữ khoá, nên lượt quét không mở lại nó: đóng tay là "tôi biết rồi", và chỉ được báo lại khi chuyện ấy hết rồi
tái phát. Việc mỗi lần một chủ thể riêng (`SAMPLE_REQUEST`, `BOARD_PENDING`) đã đóng là đóng hẳn.

**Ai nhận, tính lại khi nào.** Một hàm `audienceOf` tính người nhận của mọi việc từ dòng của nó ở bảng tra: tài khoản còn
mở đúng vai; chủ hiện tại của board; người tạo. Lúc việc mở, người trong nhóm nhận một dòng chưa đọc và một tin realtime.
Lượt quét, và mỗi lần board trao tay (§10.6), tính lại nhóm của mọi việc đang mở: người mới vào nhóm nhận dòng như lúc việc
vừa mở; người ra khỏi nhóm (đổi vai, tài khoản bị khoá, chủ cũ của board) thì dòng ghi `leftAt`, hiện "Đã chuyển" và thôi
tính vào mọi số đếm. Tin không tính lại: nó đã nói xong với người nhận lúc ấy.

**Chi tiết dựng lúc đọc, qua phạm vi của người đọc lúc ấy.** Dòng không có cột chữ tự do: `kind`, chủ thể (`subjectType`,
`subjectId`, board) và `facts`, một `jsonb` nhỏ chỉ mang mã và số mà bảng tra khai cho loại ấy (mã sự cố thẻ, số MiB còn
trống, số câu phải thu lại, bước của lần cập nhật); bộ ghi kiểm `facts` theo khai báo trước khi ghi. Tên board, tên tài
khoản, tên lượt học dựng lúc đọc: board người đọc không còn thấy (`USER` đã trao board đi) thành `hidden`, không tên, không
đường mở, như mọi thứ ngoài phạm vi (§10.4). Câu hiển thị dựng ở web từ `messages/{vi,en}.json`; tin không mang chữ.

**Mỗi người chọn nhận gì** (như face attendance). Cài đặt › Thông báo liệt kê đúng những loại vai ấy nhận, chia theo nhóm
(Board, Thu mẫu, Huấn luyện, Hệ thống), mỗi loại một ô cho mỗi kênh: **trong web** (chuông và trang Thông báo) và **đẩy tới
máy** (mục Đẩy tới máy bên dưới); mặc định mọi ô bật. Tắt một loại tin trong web thì dòng vẫn được ghi nhưng ở dạng đã
cất: nó là thứ chống trùng và là câu trả lời cho "ai đã được báo"; người tắt không thấy nó ở chuông, Cần làm hay Chưa đọc,
chỉ ở tab Đã cất, và không nhận đẩy của nó. Ô trong web của một loại việc khoá bật (`NOTICE_CHANNEL_LOCKED`): việc mình
đang giữ không tắt được, chỉ tắt được tiếng của nó, tức ô đẩy. `NotificationPreference` (người, loại, kênh, bật) chỉ giữ ô
người ấy đã đổi; ô chưa đổi theo mặc định của bảng tra.

**Đánh dấu.**

| Ai | Thao tác | Kết quả |
|---|---|---|
| người đọc | đọc · chưa đọc · đọc hết theo đúng bộ lọc đang xem | chỉ dòng của chính họ |
| người đọc | cất · bỏ cất | dòng rời chuông và Chưa đọc; việc còn mở vẫn ở tab Cần làm của người khác trong nhóm — cất là dọn mắt, không phải giao việc đi |
| người trong nhóm | Xong, một hay nhiều việc | chỉ loại có "đóng tay" ở bảng trên; việc thành `DONE` (`RESOLVED`) kèm người làm, một dòng kiểm toán `notice.resolve` |
| hệ | người đọc mở trang một board | mọi dòng của họ về board ấy thành đã đọc |
| hệ | việc đóng | dòng của mọi người nhận thành đã đọc |
| hệ | người nhận ra khỏi nhóm | dòng ghi `leftAt`, hiện "Đã chuyển" |

**Ba con số.** Số trên chuông là dòng chưa đọc, chưa cất, chưa rời nhóm. Số của tab Cần làm là việc đang mở mà người xem
đang ở trong nhóm và chưa cất. Với `ADMIN`, chuông đỏ khi còn một việc `CRITICAL` đang mở: một dịch vụ chết không chìm
giữa hai mươi dòng khác; số chưa đọc đổi đỏ, hết chưa đọc thì một chấm đỏ đứng đúng chỗ ấy.

**Dữ liệu.**

```
NoticeItem              id · key (duy nhất) · kind · subjectType · subjectId · deviceId · level · state · outcome
                        · actorId · facts · openedAt · closedAt
Notification            id · userId · kind · itemId · subjectType · subjectId · deviceId · dedupKey · facts · readAt
                        · archivedAt · leftAt · remindCount · raisedAt · createdAt
NotificationPreference  userId · kind · channel · on
PushSubscription        id · userId · endpoint (duy nhất) · p256dh · auth · userAgent · locale · createdAt · lastSentAt
```

- `level`: `INFO` · `ACTION` · `WARNING` · `CRITICAL`. `outcome`: `COMPLETED` · `ACCEPTED` · `RESOLVED`. `subjectType`:
  `DEVICE` · `WORK` · `QUEUE` · `JOB` · `CHAIN` · `USER` · `SYSTEM`. `channel`: `IN_APP` · `PUSH`, `PUSH` thêm bằng
  `ALTER TYPE … ADD VALUE` ở migration riêng như face attendance. Nhóm của một loại suy từ bảng tra, không lưu.
- `PushSubscription` là một trình duyệt nhận đẩy cho một tài khoản (mục Đẩy tới máy); `locale` là `vi` hay `en`, một
  `CHECK` giữ hai giá trị ấy; `lastSentAt` là lần dịch vụ đẩy nhận tin gần nhất.
- `dedupKey` của dòng việc là khoá của việc; của tin là `<loại>:<chủ thể>`, như `board-update:device:<board>`, thêm phần
  phân biệt khi mỗi lần là một tin riêng (`board-reset:<board>:<phút khởi động>`).
- Chống trùng nằm ở cơ sở dữ liệu: `unique(userId, dedupKey)` cộng `ON CONFLICT`, nên tin giao hai lần hay hai lượt quét
  song song vẫn ra một dòng mỗi người. Một tin ghi lại với `facts` khác thì dòng ấy thành chưa đọc, ra khỏi chỗ cất nếu
  loại ấy đang bật, lên đầu (`raisedAt`) và tăng `remindCount`; cùng `facts` thì không gì đổi.
- Một `CHECK` giữ `closedAt` có khi và chỉ khi việc không còn `OPEN`. Board bị xoá khỏi sổ kéo theo việc và dòng về nó
  (`ON DELETE CASCADE`); tài khoản bị xoá kéo theo dòng, lựa chọn và các máy nhận đẩy của nó.
- Chỉ mục: `NoticeItem(state, kind)`, `NoticeItem(deviceId, state)`, `Notification(itemId)`, `Notification(userId,
  raisedAt, id)`, `unique(userId, dedupKey)`, và chỉ mục từng phần viết tay `(userId) WHERE "readAt" IS NULL AND
  "archivedAt" IS NULL AND "leftAt" IS NULL` cho số trên chuông.
- Lần đổi này co luôn, không giữ cột cũ cho bản trước (§10.5): bảng luật nhắc bỏ hẳn theo chủ repo, nên bản trước không còn
  chạy được trên lược đồ mới dù giữ gì. Trước khi bỏ, dòng cũ nhận `dedupKey` theo chính id, `facts` từ `detail` và chủ thể
  từ board; `SAMPLE_REQUEST` của board còn việc thu mở thành việc của việc thu ấy. Migration bỏ `Rule`, `RuleFire` tự dừng
  nếu hai bảng còn dòng nào.

**API.** Mọi đường nằm dưới `/notifications`; người gọi chỉ đọc và ghi dòng của chính mình, dòng của người khác trả
`NOTICE_NOT_FOUND`.

| Đường | Làm gì |
|---|---|
| `GET /notifications` | `status` (`action` · `unread` · `all` · `archived`), `category`, `search` theo tên hay mã board, `cursor`, `take` → `{ rows, total, totalIsExact, next }`, qua phép thử năm nghìn dòng (§10.12). Mỗi dòng mang việc (trạng thái, kết quả, người xử lý, lúc xong, đóng tay được không) và chủ thể dựng lúc đọc |
| `GET /notifications/counts` | `{ unread, action, critical }` |
| `GET /notifications/:id` | một dòng |
| `POST /notifications/read` · `/unread` · `/archive` · `/unarchive` | nhận `ids`, hay `all` kèm bộ lọc đang xem, hay `subject` (trang một board gọi lúc mở); trả số dòng đổi và ba con số |
| `POST /notifications/resolve` | Xong các việc của những dòng nêu tên, tối đa `BATCH_MAX`; dòng không đóng tay được bỏ qua kèm mã (`NOTICE_ITEM_NOT_RESOLVABLE`, `NOTICE_ITEM_CLOSED`) |
| `GET`, `POST /notifications/preferences` | chỉ loại vai ấy nhận, mỗi loại một ô cho mỗi kênh, mỗi ô kèm `mutable`; ghi một ô vai ấy không nhận trả `NOTICE_NOT_FOUND`, ô đã khoá trả `NOTICE_CHANNEL_LOCKED` |
| `GET /notifications/push-key` | khoá công khai VAPID của `api`, `null` khi đẩy tắt; web đọc nó lúc bật đẩy |
| `POST /notifications/subscribe` | ghi đăng ký đẩy của trình duyệt này (`endpoint`, `p256dh`, `auth`, `userAgent`, `locale`), ghi lại thì cập nhật; endpoint ngoài `PUSH_ENDPOINT_HOSTS` trả `PUSH_ENDPOINT_REFUSED`, endpoint tài khoản khác đang giữ `PUSH_ENDPOINT_TAKEN`, `api` chưa có khoá `PUSH_OFF` |
| `DELETE /notifications/subscribe?endpoint=` | gỡ đúng máy này của chính mình; thiếu endpoint là `PUSH_ENDPOINT_REQUIRED`, không bao giờ là "mọi máy" |
| `GET /notifications/subscriptions` · `DELETE /notifications/subscriptions/:id` | các máy đang nhận đẩy của chính mình, mới bật trước, không kèm khoá; gỡ từng máy; máy của người khác trả `PUSH_DEVICE_NOT_FOUND` như máy không có |
| `POST /notifications/sweeps/:name` | `ADMIN` chạy ngay một lượt: `sweep`, `retain` hay `health` |

**Realtime: tin chỉ mang tham chiếu, và chỉ tới người đang giữ dòng.** Tin `notice` của socket có ba dạng: `new` (`id`,
`kind`) tới đúng một tài khoản; `item` (`key`, `id` của việc, `state`) tới mọi tài khoản đang giữ một dòng của việc ấy;
`read` tới các máy của tài khoản vừa đánh dấu. Web đọc lại chuông và trang đang mở, không tải lại cả trang; việc đã đóng thì
web đang mở còn đóng tin đẩy của việc ấy trên màn khoá của chính máy ấy (thẻ của tin là `id` của việc).

**Lượt quét và canh.** Hàng BullMQ `notify`, một lịch cho mọi tiến trình `api`: `sweep` mỗi `NOTICE_SWEEP_SECONDS` (board
offline, GPS không vị trí, board chờ nhận, lần chụp chưa đủ, mẫu chờ quá lâu, việc thu đã đóng, job đã kết thúc, tính lại
người nhận), `retain` mỗi đêm 02:40 theo `APP_TIMEZONE`. Sức khoẻ có canh riêng trong module `system`, mỗi
`HEALTH_WATCH_SECONDS` (mặc định 60), bằng hẹn giờ của tiến trình chứ không qua Redis, để Redis chết vẫn báo được; nó gọi
đúng các phép thử của `GET /system/health`, nên chuông và trang Sức khoẻ không bao giờ nói hai điều khác nhau. Thẻ nhớ, RAM
và lần sập xét ngay khi `heartbeat` tới, anten GPS khi `up/sensors` tới, lời mời cập nhật khi `up/status` tới. Lượt nào chạy
hai lần, chạy song song hay chạy sau một lần lỡ cũng nói đúng một lần, vì khoá việc và `dedupKey` là duy nhất.

**Giữ bao lâu.** Dòng `Notification` sống `NOTICE_KEEP_DAYS` ngày (mặc định 180), tính từ lúc đọc hay từ lúc việc của nó
đóng; việc đang mở và các dòng của nó không bao giờ bị xoá; việc đã đóng không còn dòng nào và đóng quá ngần ấy ngày thì xoá.
Chuông là chỗ xem lại, không phải sổ: sổ là bảng nghiệp vụ và nhật ký kiểm toán.

**Chuông và trang Thông báo** (như face attendance). Trên máy tính chuông mở một bảng 400 px với ba tab Cần làm, Chưa đọc,
Tất cả, mở ở tab đầu có việc. Mỗi dòng: chấm chưa đọc, biểu tượng của loại, một câu gọi tên board và việc, một dòng phụ (số,
lý do nói bằng lời), nhãn trạng thái có chữ ("Chưa xong · 3 ngày", "Đã xong · 08:12", "Đã được Trần B xử lý · 08:12", "Tự hết
· 08:12", "Đã chuyển"), lúc nào, và menu ⋯ (đã đọc hay chưa đọc, cất, Xong ở loại đóng tay được); chân bảng có Đánh dấu đã
đọc hết và Xem tất cả. Bấm một dòng thì nó thành đã đọc và mở đúng trang ở cột Mở trang. Trên điện thoại chuông là đường tới
trang. Trang Thông báo có bốn tab gạch chân kèm số (Cần làm, Chưa đọc, Tất cả, Đã cất), tìm theo board, lọc theo nhóm, chọn
nhiều dòng để đánh dấu đã đọc, chưa đọc, cất hay Xong, thẻ thay bảng trên điện thoại, Tải thêm kèm tổng; không cột phải.

**Đẩy tới máy** (web push, như face attendance §9.21.4; E16-T56). Tin tới điện thoại hay máy tính cả khi không mở trang, qua
service worker của web và dịch vụ đẩy của trình duyệt (FCM của Chrome và Android, Mozilla, Apple, Windows).

- **Một máy là một đăng ký, và đăng ký đi theo phiên.** `PushSubscription` khoá theo `endpoint`: điện thoại và máy tính của
  một người là hai đăng ký; một endpoint tài khoản khác đang giữ không đổi chủ (`PUSH_ENDPOINT_TAKEN`). Đăng xuất gửi endpoint
  của máy ấy kèm `POST /auth/logout` (`pushEndpoint`): `api` gỡ đúng đăng ký ấy của chính người ấy, trình duyệt huỷ đăng ký
  của nó, để một máy dùng chung không đưa tin của người trước lên màn khoá cho người sau. Trình duyệt còn giữ đăng ký của một
  tài khoản khác (phiên ấy hết hạn mà không đăng xuất) thì Cài đặt huỷ đăng ký ấy khi `api` trả `PUSH_ENDPOINT_TAKEN`, và lần
  gửi sau dịch vụ đẩy trả `410` nên dòng của nó tự đi. Khoá tài khoản gỡ mọi đăng ký của tài khoản ấy cùng lúc với việc cắt
  phiên. Dịch vụ đẩy trả `404` hay `410` là đăng ký đã chết: xoá ngay, không thử lại, vì nó không bao giờ sống lại.
- **Khoá VAPID chỉ ở `api`.** `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` đọc ở `config/env.schema.ts` và kiểm
  lúc khởi động: hai khoá đi cùng nhau, đúng khuôn base64url của khoá P-256, có khoá thì phải có `VAPID_SUBJECT` (`mailto:`
  hay `https:`), chỗ dịch vụ đẩy liên hệ người gửi theo chuẩn VAPID, không lấy địa chỉ giả mặc định. Không khoá là tắt đẩy,
  chuông vẫn chạy. Web hỏi khoá công khai qua `GET /notifications/push-key` thay vì một biến `NEXT_PUBLIC_` như face
  attendance: image `web` dựng không tham số (§10.13), và một khoá khai ở hai nơi thì sớm muộn lệch nhau (§4.9).
- **Chỉ gửi tới dịch vụ đẩy đã biết.** `endpoint` phải là `https:` trên một máy của `PUSH_ENDPOINT_HOSTS` (mặc định bốn dịch vụ
  trên; chấm đầu nhận cả máy con), không thì `PUSH_ENDPOINT_REFUSED`: `api` không bao giờ POST tới chỗ người dùng tự chỉ
  (§10.14).
- **Đẩy lúc nào.** Đúng lúc tin `new` của socket đi: một dòng mới, một dòng nổi lại vì `facts` đổi, hay một người vừa vào nhóm
  của việc đang mở; và chỉ khi dòng ấy hiện trong chuông (tin đã tắt trong web thì không đẩy) và ô đẩy của loại ấy bật.
  Đổi `facts` lặng lẽ của việc đang mở (`restate`) không đẩy. Việc đóng thì không đẩy thêm — một tin "đã xong" lúc nửa đêm
  chỉ đánh thức người không còn việc gì — còn web đang mở trên máy ấy thì đóng tin đẩy của việc vừa đóng.
- **Đẩy đi qua hàng đợi, không đi trong request hay trong tin của board.** `api` thêm job `notice-fanout` vào hàng `notify`,
  lô 1 000 dòng; job gửi cho 50 người một lúc, mỗi lần gửi chờ tối đa 10 s, nên dịch vụ không trả lời không giữ hàng. Dịch vụ
  bận hay hỏng (`429`, `5xx`, không tới được) thì đúng những máy ấy gửi lại sau 30, 60 rồi 120 s rồi thôi, bỏ dòng người
  ấy đã đọc, đã cất, đã rời nhóm hay việc đã đóng trong lúc chờ; lỗi khác là lỗi của chính lời gửi, chỉ ghi log và giữ đăng
  ký. Đẩy hỏng không làm hỏng thông báo nó đi kèm, như mọi bước của hệ thông báo.
- **Thân tin là tham chiếu**: `{ v, id, kind, category, count, locale, tag, renotify }`, tin gom thêm `gathered` (`work`,
  `news` hay `mixed`). Không tên board, tên người, tên máy, không số của `facts`: màn khoá là chỗ người cầm máy hộ cũng đọc
  được, chi tiết nằm sau lần đăng nhập. Một schema zod `strict` kiểm thân tin trước khi gửi. `tag` là `id` của việc (chung
  cho mọi người nhận, nên tin sau của cùng việc thay tin trước trên màn khoá), `id` của dòng với tin, hay `gathered` với tin
  gom; không lấy khoá việc làm thẻ như face attendance, vì khoá của esp-sr mang mã board và tên máy chạy job. `renotify` bật
  khi dòng nổi lại, để máy vẫn rung dù màn khoá đang có tin cùng thẻ.
- **`ADMIN`, `ENGINEER` nhận đẩy đã gom.** Tin cho hai vai ấy gom trong `NOTICE_PUSH_GATHER_SECONDS` (mặc định 120) thành
  một tin "N việc mới đang chờ bạn": hai mươi board mất điện cùng lúc là một lần rung. Mức `CRITICAL` không bao giờ gom hay
  chờ; `USER` nhận ngay từng tin, vì tin của họ chỉ về board của chính họ. `0` là không gom.
- **Chạm là mở `/[locale]/notifications/open/<id>`**: trang ấy đánh dấu đã đọc rồi chuyển tới đúng trang bằng bảng đường mở của
  `components/notifications/kinds.ts`, không có bảng thứ hai trong service worker để lệch; tin gom mở tab Chưa đọc của trang
  Thông báo. Dòng không còn, hay không phải của người đang đăng nhập, thì trang nói thẳng vậy và chỉ đường về.
- **Chữ màn khoá sinh lúc build** từ mục `push` của `messages/{vi,en}.json` ra `public/sw-words.js` bằng
  `tools/gen_sw_words.py`, mang ba dòng đầu của file sinh (CLAUDE.md §2.9); không ai gõ câu vào service worker. Mỗi loại một
  câu không chỗ trống; chỉ ba câu của tin gom có `{count}`. `check_notice_kinds.py` soát câu của mỗi loại có ở hai catalogue
  và ở `sw-words.js` và không có chỗ trống; `gen_sw_words.py --check` (pre-commit, CI) soát file sinh khớp catalogue. Tên
  trên tin là `app.name`. Ngôn ngữ là của trang đã bật đẩy (`locale` của đăng ký); công tắc ghi lại đăng ký mỗi lần Cài đặt
  mở, nên đổi ngôn ngữ rồi mở Cài đặt là màn khoá đổi theo.
- **Service worker chỉ nhận đẩy và mở trang** (`public/sw.js`): không giữ bản sao trang hay câu trả lời như face attendance
  §9.21.3, vì esp-sr không có chế độ mạng yếu; nên nó đăng ký ở mọi bản dựng, kể cả `next dev`, vì không có gì của nó cũ đi.
- **Cần trang an toàn.** Trình duyệt chỉ mở service worker và Push API trên HTTPS hay `localhost`: ở LAN demo chỉ cổng
  HTTPS đẩy được, trên máy đã cài CA của bàn thử, và Cài đặt nói thẳng vậy ở cổng HTTP (§10.14). iPhone (iOS 16.4 trở lên) chỉ đẩy tới ứng dụng đã
  thêm vào màn hình chính: Safari ngoài ứng dụng ấy không có `PushManager`, nên Cài đặt hiện các bước cài thay cho công tắc.
- **Cài đặt › Thông báo** có ba thẻ liền nhau như face attendance: **Thông báo đẩy** — công tắc của chính máy này, hay một câu
  nói vì sao chưa bật được (trình duyệt đã chặn, máy không hỗ trợ, trang chưa HTTPS, máy chủ chưa bật, iPhone cần cài);
  **Máy đang nhận thông báo đẩy** — mỗi máy một dòng (trình duyệt và hệ điều hành, lần đẩy gần nhất hay lúc bật), máy đang
  dùng mang nhãn "Máy này" và tắt bằng công tắc, máy khác gỡ bằng nút thùng rác; **Thông báo** — bảng các loại với hai cột
  Trong web và Đẩy tới máy.

**Phép thử bắt buộc.** E2e `test/notices.e2e-spec.ts`: mỗi loại một ca, kèm đối chứng âm ở chỗ có nghĩa — người ngoài nhóm
không nhận, `USER` không nghe về board của người khác, lượt quét chạy hai lần chỉ nói một lần, tình trạng hết thì việc đóng và
mọi người nhận thấy cùng kết quả, đóng tay ở loại không cho thì bị từ chối, tắt một loại tin thì dòng ghi ở dạng đã cất, ô
của việc không tắt được. E2e `test/notices-push.e2e-spec.ts` với dịch vụ đẩy giả (gửi thay ngay trong tiến trình test,
endpoint trên miền `.invalid`, không bao giờ tới dịch vụ thật): thân tin qua schema `strict` và không mang tên board, tên chủ
hay số của `facts`; tắt ô đẩy của một loại thì không đẩy mà chuông vẫn có, bật lại thì đẩy; tin tắt trong web không đẩy; tin
cho `ADMIN`, `ENGINEER` gom thành một, `CRITICAL` đi ngay; `410` xoá đăng ký, lỗi `400` giữ; đăng xuất gỡ đúng máy ấy, máy
kia còn; `USER` không gỡ được máy của người khác; khoá tài khoản gỡ mọi máy; endpoint ngoài danh sách bị từ chối.
`tools/check_notice_kinds.py` (pre-commit, CI) soát enum `NoticeKind`, hai bảng tra, các câu của web, câu màn khoá và hai
catalogue cùng khớp nhau, như face attendance.

### 10.12 Giao diện

Theo face attendance §9.12, §9.15, §9.21: Kumo, chữ Inter, icon Phosphor, sáng tối, tiếng Việt và tiếng Anh, thanh bên
trái, trang chủ là các thẻ việc cần làm. Màn thu mẫu thiết kế cho điện thoại trước: nút lớn, một câu một màn, kết quả hiện
ngay.

**Kiến trúc thông tin: mục theo việc, tab phụ cho trang anh em** (chủ repo 03/12, theo face attendance §9.15). Hai trang
cùng trả lời một câu hỏi về cùng một thứ là hai góc nhìn của **một** mục trên thanh bên, nối nhau bằng thanh tab phụ;
trang là một việc khác hẳn thì là một mục riêng. Một trang lọc được thì trạng thái là lựa chọn của bộ lọc, không phải
một tab: board chờ nhận là "Chờ nhận" trong bộ lọc của Thiết bị, như kiosk chờ duyệt ở face attendance. Thanh bên của
`ADMIN` có 11 mục cho 20 trang, không phải 20 dòng ngang hàng, chia năm nhóm theo việc; không nhóm nào chỉ chứa một mục
trùng tên nó. Điều board nghe và nói là vận hành, việc thu giọng người để dạy model là dạy máy: hai việc khác nhau nên ở hai nhóm
(chủ repo 17/12: mục Mẫu giọng cũ trộn cả hai, "rất là ngu"):

| Nhóm | Mục trên thanh bên | Tab phụ (đường dẫn) | Vai | Nội dung |
|---|---|---|---|---|
| Hôm nay | Tổng quan | — (`/overview`) | mọi vai | như trang chủ của face attendance (chủ repo 06/12: các thẻ chồng nhau, nửa số thẻ chỉ nói "không có gì"): một thẻ **Cần xem**, mỗi đống việc một tab mang số (Chờ nhận, Offline, Mẫu chờ duyệt, Job đang chạy; `USER` chỉ có Offline nên thẻ không có tab), tab đang mở là tất cả thẻ hiện, mặc định là tab đầu có việc, đầu thẻ dẫn tới cả danh sách khi còn hơn số dòng hiện; dưới nó Ảnh mới (bốn lần chụp mới nhất mọi board, hai trên điện thoại, mỗi ô ghi board); cột phải là Thiết bị (online, offline, chờ nhận, có bản cập nhật), mỗi số dẫn tới danh sách lọc theo nó |
| Vận hành | Thiết bị | Thiết bị (`/devices`) · Dự án (`/devices/projects`, chỉ `ADMIN`, `ENGINEER`, §10.6) | mọi vai, `USER` chỉ board của mình; board chờ nhận chỉ `ADMIN`, `ENGINEER` thấy | một danh sách như trang kiosk của face attendance: tìm theo mã, tên, chủ; lọc theo trạng thái (online, offline, chờ nhận, có bản cập nhật), dự án và chip, số đếm nằm trong lựa chọn; cột Dự án cho `ADMIN`, `ENGINEER`; nhãn cập nhật trong cột Trạng thái (§10.10); chọn nhiều dòng để nhận cả loạt hay đổi chủ cả loạt |
| | Nhật ký | — (`/captures`) | mọi vai, `USER` chỉ của board mình; xoá chỉ `ADMIN` | Một lưới mọi lần chụp, cả hai loại, mỗi lượt board dẫn là một ô, mới trước, chia theo ngày (Hôm nay, Hôm qua, rồi thứ và ngày), mỗi ngày một dòng đầu dính khi cuộn: ảnh có khung, giờ, board, các lớp; ô có lời ghi chú mang dấu loa; lọc theo việc (Chưa gắn việc, từng việc), board, loại (Chụp ảnh, Ghi nhật ký), lớp nhận diện, model nhận diện (phiên bản ảnh thị giác, để biết ảnh nào do model nào thấy khi đổi model), chất lượng ảnh (Ảnh chưa đạt, Ảnh đạt; ảnh không được chấm không vào lựa chọn nào), khoảng ngày, số đếm nằm trong lựa chọn; ô ảnh chưa đạt mang nhãn kèm lý do đầu, khung xem nêu mọi lý do và việc nên làm (§3.19); tìm theo board, lớp, chữ của ghi chú, ngày gõ. Bấm một ô mở **khung xem** ngay trên danh sách (chủ repo 04/12): ảnh lớn với hai nút tròn ‹ › ở hai mép, bật tắt khung, bấm vào ảnh thì mở **ảnh đầy màn hình** (dưới bảng); dưới tiêu đề là board (dẫn tới trang board), loại và nhãn gửi bù khi có, model đã nhận diện; các lớp gộp theo tên (ghế ×3 kèm điểm cao nhất); lời ghi chú khi có: trình phát và phụ đề của §10.8 (Xem phụ đề), phụ đề chạy ngay trên ảnh; `ADMIN`, `ENGINEER` sửa chữ từng đoạn ngay đó; cảm biến lúc chụp; ‹ › và phím ←/→ sang lần chụp trước, sau trong cùng tập lọc, tải thêm trang khi tới cuối; `?open=<id>` trên địa chỉ nên gửi link được và Back đóng khung; điện thoại thì khung phủ màn; trang `/captures/[id]` vẫn là bản đầy đủ để mở riêng. `ADMIN` bật Chọn ở dòng ngay trên lưới, đánh dấu nhiều ô, thanh ghim dưới đáy màn mang Xoá, xoá trong một hộp xác nhận nêu số lần chụp và rằng ảnh, ghi chú mất hẳn, board không gửi lại. Không tab, tên mục do chủ repo chọn 04/12: một loại chỉ khác ở chỗ có lời ghi chú. Tên lớp hiện bằng tiếng Việt qua bảng `DetectLabel` (§10.9), lớp chưa có nhãn hiện tên gốc của model; web đổi chữ gõ thành các tên lớp có nhãn khớp (gập dấu) và gửi kèm khi tìm |
| | Lệnh và giọng | Bộ lệnh (`/command-sets`) · Loại việc (`/activities`) · Giọng (`/voices`) | `ADMIN`, `ENGINEER` | board nghe gì và nói gì (§10.17). **Bộ lệnh**: mỗi bộ một dòng với loại (Lệnh, Việc), vài câu đầu của nó, board đang dùng và board còn bản cũ. **Loại việc**: câu gọi, hành động, các bộ có nó, giọng đã đủ chưa. **Giọng**: một bảng mọi câu board nói, mỗi câu một dòng dù nhiều nơi dùng, tìm theo chữ, lọc theo nơi dùng (câu chung, từng loại việc, từng bộ) và trạng thái; câu không đọc được đứng đầu; nghe tại dòng; ⋯ có Sửa chữ (dùng ở nhiều nơi thì chọn nơi sửa), Đọc lại, Về câu gốc |
| | Phát hành | — (`/releases`) | `ADMIN`, `ENGINEER` | sổ mọi bản firmware, ảnh model, ảnh thị giác do máy gửi (§10.10), mới trước, chỉ đọc, không nút tải lên; tìm theo phiên bản, board, máy, ghi chú, commit, lọc theo loại và chip; cột Đang chạy đếm board chạy đúng bản ấy; mỗi dòng nói nguồn (lượt huấn luyện, hay `make release` trên máy nào); danh sách trống nói bản tự hiện khi một lượt huấn luyện xong bước phát hành hay khi máy phát triển chạy `make release`, `make models-release`, `make vision-release`. Cập nhật board không nằm ở đây mà ở Thiết bị (§10.10) |
| Dạy máy | Thu mẫu | Việc thu (`/record`, trang con `/record/give`) · Mẫu (`/samples`) · Câu cần thu (`/phrases`) · Người thu (`/speakers`) | `ADMIN`, `ENGINEER` (người thu là người dùng của board, chủ board thêm ở Cài đặt của trang board, rồi thu ở đó, E16-T27, E16-T53) | một mục cho mọi việc thu, các tab theo thứ tự làm (chủ repo 05/12: bốn mục rời bắt đi lòng vòng). **Việc thu**: mỗi board một thẻ với từng người thu và tiến độ (§10.7); board chưa có người dùng thì thẻ nói thế; Mở trang board và Huỷ việc thu ở thẻ, chọn nhiều thẻ để huỷ cả loạt. **Mẫu**: một bảng mọi mẫu, mới trước, tìm theo câu, người, lọc theo trạng thái, kiểu đọc, board; mẫu chờ người nghe là một lựa chọn của bộ lọc, không phải một tab (chủ repo 17/12: "có lọc r kia mà để cái đó thôi"), và là nhãn cam trên tab, trên mục ở thanh bên. **Câu cần thu**: từ đánh thức, mỗi từ một khối với các câu gần giống của nó, thêm, sửa, tắt, xoá ngay trong khối; dưới nó bảng câu lệnh lấy từ các bộ (§10.7): câu, bộ đang dùng nó, số mẫu đạt, ít mẫu trước để thấy câu thiếu dữ liệu, lọc theo bộ, chọn nhiều câu để Giao thu đúng những câu ấy; không có nút thêm câu lệnh vì câu lệnh thêm ở bộ. **Người thu**: lọc theo phiếu, giới, vùng với số đếm trong từng lựa chọn, chọn nhiều người để rút phiếu cả loạt hay xoá giọng cả loạt (`ADMIN`, hộp hỏi lại nói rõ số người và không lấy lại được), không có nút thêm người: người thu chỉ vào sổ khi chủ board thêm họ ở Cài đặt › Người dùng trên trang board (chủ repo 05/12, 07/12; `POST /speakers` còn cho công cụ và e2e). Bấm một người ở Người thu hay ở hộp nghe mẫu mở hộp của người ấy ngay trên trang (giọng, phiếu và rút phiếu, board đang thu, mẫu, sửa, xoá giọng; không thêm phiếu tay: phiếu là ô người thu tích khi chủ board thêm họ trên board, thêm lại là phiếu mới) chứ không sang trang khác (chủ repo 05/12: nhảy trang khó thao tác) |
| | Dữ liệu | Phiên bản (`/datasets`) · Nhập kho (`/imports`) | `ADMIN`, `ENGINEER` | dữ liệu đóng băng, manifest; kho tải về |
| | Huấn luyện | Huấn luyện (`/training`) · Nâng cao (`/jobs`) | `ADMIN`, `ENGINEER` | mỗi mô hình một thẻ mang tên tiếng Việt: bản đang trên board, dữ liệu học (với `detect`: các gói đã tải và nút Tải gói lên), lượt đang chạy hay lượt xong gần nhất, nút phụ Huấn luyện lại chạy chuỗi đã chốt, không hỏi gì ngoài chip (và gói với `detect`) (§10.9); các bản đã học của mô hình; các lượt học gần đây, lọc được theo mô hình. Nâng cao: một lệnh make lẻ của danh mục cho kỹ sư, nhật ký trực tiếp. Sổ model không là trang riêng (chủ repo 05/12): một bản đã học là một lượt chuỗi xong, mới trước, với chip, hàng int8 và giờ, mỗi bản mở lượt học ấy tại chỗ |
| Quản trị | Hệ thống | Tài khoản (`/users`) · Kiểm toán (`/audit`) · Sức khoẻ (`/system`) | `ADMIN` | tài khoản, vai và liên hệ, tìm theo tên, email, số điện thoại; nhật ký; Sức khoẻ: mỗi thẻ một trạng thái tốt hay xấu, tự đọc lại vài giây một lần, không nút làm mới — dịch vụ `api` cần (Postgres, Redis, MinIO, cầu MQTT) và độ trễ phép thử, số tin board gửi mà cầu MQTT từ chối vì sai khuôn, theo topic, từ lúc `api` chạy, máy chạy job (GPU vắng là xấu; vắng theo `WORKER_LOST_SECONDS`), hàng đợi job, ổ của MinIO theo số đo của chính MinIO (sắp đầy dưới `DISK_FREE_MIN_PCT`) và cỡ cơ sở dữ liệu, bảng lớn dần (§10.5), board online |
| Cá nhân | Thông báo · Cài đặt | — (`/notifications`, `/me`) | mọi vai | Thông báo: hộp thư của chính mình như chuông trên thanh trên, bốn tab Cần làm, Chưa đọc, Tất cả, Đã cất (§10.11). Cài đặt: như trang Cài đặt của face attendance, cùng tên với mục Cài đặt của menu tài khoản: mỗi phần một thẻ có tiêu đề và một câu dẫn, mục lục Trên trang này ở cột phải trên máy bàn: Tài khoản (tên và liên hệ của chính mình: số điện thoại, email, địa chỉ; vai; nút sửa), Mật khẩu (đổi, đăng xuất), Thông báo (mỗi loại vai ấy nhận một ô bật tắt, chia theo nhóm, §10.11), Giao diện, Ngôn ngữ |

**Địa chỉ nhập theo danh mục** ở mọi form có nó (Nhận máy, Tài khoản, Cài đặt): chọn tỉnh/thành, rồi phường/xã của tỉnh
ấy, gõ để lọc kể cả không dấu, rồi một dòng số nhà, đường, thôn, ấp. Không có ô huyện: cấp huyện đã bỏ từ 01/7/2025.

Ngoài khung, cạnh trang đăng nhập, có trang **Nhận máy** (`/claim?code=…`, §10.6): ai cầm link cũng mở được, một cột
như cửa đăng nhập. Nó hiện mã board của link, rồi theo người đang mở: đã đăng nhập bằng `USER` thì một nút thêm board
vào tài khoản ấy; chưa đăng nhập thì hai tab Tạo tài khoản và Đã có tài khoản; `ADMIN`, `ENGINEER` thì một câu chỉ sang
trang Thiết bị. Tạo tài khoản chỉ bày tên, số điện thoại và mật khẩu; email và địa chỉ, không bắt buộc, nằm sau một nút
(chúng tự mở khi đã gõ hay bị từ chối), vì người nhận board thường cầm điện thoại đứng cạnh board. Lời từ chối nằm ngay
trên nút gửi, nơi mắt người bấm đang nhìn; số điện thoại hay email đã có tài khoản thì lời ấy mang nút Đăng nhập, mở
tab Đã có tài khoản với số ấy điền sẵn. Link hỏng nói rõ cách lấy link mới.

**Mọi danh sách chọn được nhiều dòng** (chủ repo 05/12: trang nào cũng cần): thao tác áp được lên nhiều bản ghi thì có ở
thanh chọn của bảng, gửi `POST …/<việc>-many` với các mã (tối đa `BATCH_MAX`), `api` làm từng mã trong phạm vi người gọi
bằng đúng hàm đơn lẻ, mỗi mã một dòng kiểm toán, trả số làm được và số bỏ qua kèm lý do; thao tác không lấy lại được hỏi
lại kèm số bản ghi. Câu cần thu: giao thu, xoá câu không bộ nào dùng; Người thu: rút phiếu, xoá giọng; Việc thu: huỷ việc; Bộ lệnh: xoá bộ không
board nào dùng; Tài khoản: khoá, mở khoá; Job và Huấn luyện: huỷ; Thông báo: đã đọc, chưa đọc, cất, Xong (§10.11).
Bản phát hành, phiên bản dữ liệu và nhật ký kiểm toán không có, vì chúng đóng băng hay chỉ đọc.

Năm luật đi kèm, như face attendance §9.15, đều đọc từ `lib/nav.ts`: tab lọc theo vai như mục, mục còn một tab thì không
vẽ thanh tab phụ; mục trỏ tới tab đầu tiên vai ấy mở được và sáng lên ở bất kỳ tab nào của nó; một trang ở trên thanh bên
hoặc trong thanh tab phụ, không ở cả hai; nhóm rỗng với vai đang xem thì ẩn, không làm mờ; **thanh bên, thanh tab dưới
đáy và ô tìm kiếm chỉ có trang đã dựng**: bảng trên là đích, một trang vào `lib/nav.ts` trong chính task dựng nó, nên
không link nào dẫn tới trang chưa có; mục gắn một khoá tính năng chỉ hiện khi người xem có board có khoá ấy (§10.6); một vai mở địa chỉ trang nó không có (gõ tay, link cũ, link người khác gửi) thì
về Tổng quan như `allows` của face attendance, không vào một trang toàn lời từ chối. Số đếm việc chờ nằm ngay trên mục: Thu mẫu (mẫu `review`), Thiết bị (board chờ nhận).
Hai mục Thu mẫu và Lệnh và giọng không dùng thanh tab phụ (chủ repo 05/12: bốn tab nhỏ dồn một góc khó bấm, mà bốn ô to thì trông thô):
các trang của mục chung một đầu trang, tiêu đề là tên mục kèm một câu của tab đang mở và nút chính của nó, dưới tiêu đề là thanh tab
gạch chân của `PageHeader` chạy hết bề ngang nội dung; cạnh tên mỗi tab một số nhỏ (số bản ghi của nó), việc đang chờ người (mẫu chờ
nghe, câu không đọc được) là nhãn cam; điện thoại cuộn thanh ấy sang ngang.

**Mỗi thứ có đúng một trang "về nó"**, bố cục như trang một kiosk của face attendance: đầu trang mang tên, trạng thái
và mã; cột chính là các thẻ, mỗi thẻ một khía cạnh, xếp dọc; cột phải là thẻ Thông tin (các trường của bản ghi) và thẻ
Quản lý (sửa, gỡ). Khía cạnh mọi board đều có mà chưa gửi thì thẻ ấy nói một câu, không ẩn; thẻ và lệnh của một tính năng
(ảnh, cảm biến, thu mẫu, loa, trang của board, cập nhật) chỉ hiện ở board báo khoá ấy (§10.6), không theo loại board. Tab gạch chân dưới đầu trang chỉ dùng
khi các thẻ không còn vừa một trang, như trang một nhân viên của face attendance; không bao giờ một thanh tab trên một
thẻ lẻ loi:

**Bấm một dòng mở bản ghi ngay tại chỗ** (chủ repo 05/12: bấm một lượt huấn luyện mà sang trang khác thì khó thao tác):
một hộp lớn trên chính danh sách, trên điện thoại là tấm trượt từ đáy, mang đủ thẻ đọc được và các thao tác thường dùng
của bản ghi; đóng hộp là về đúng chỗ đang xem trong danh sách. Chỉ chỗ làm việc không gói được trong một hộp mới là trang
riêng: Một board (nhiều thẻ, ảnh, lệnh nhanh), Một bộ lệnh (sửa nhiều dòng lệnh), Giao thu, tạo một phiên bản dữ liệu. Lượt
huấn luyện, job, bản phát hành, phiên bản dữ liệu, lần nhập kho, lần chụp và người thu mở tại chỗ; đường dẫn trang riêng của chúng
vẫn còn cho link từ chỗ khác (thông báo, tìm kiếm). Bảng dưới là nội dung của từng thứ, dù ở hộp hay ở trang:

| Trang một thứ | Thẻ ở cột chính | Cột phải |
|---|---|---|
| Một board (`/devices/[id]`) | một trang gọn, không tab (chủ repo 05/12: bốn tab như bốn trang khác nhau, mà dồn mọi thẻ ra một trang thì rối): trên cùng là Nhật ký gần nhất, dải bốn lần chụp mới nhất của board (ba trên điện thoại, để chữ của ô không bị cắt), mỗi ô ảnh có khung, giờ, dấu loa khi có lời ghi chú, các lớp; bấm một ô mở khung xem trên Nhật ký lọc theo board, nên ‹ › đi tiếp được; đầu thẻ dẫn tới cả Nhật ký của board. Dưới nó là một danh sách gọn như Cài đặt của iPhone: mỗi mục một dòng gồm tên và một dòng tóm tắt, bấm thì mục ấy mở chi tiết ngay tại chỗ, bấm lại thì gập; mở trang thì mọi mục gập. Các mục theo thứ tự: Cập nhật, chỉ `ADMIN`, `ENGINEER` và chỉ khi có việc (§10.10): có bản mới kèm ghi chú và nút Cập nhật đưa board lên đủ các bước, hay câu nói vì sao chưa mời được, đang cập nhật với dải trạng thái, hay lần trước hỏng · Bộ lệnh · Người nói · Người thu trên board này ở board có `samples` (§10.7): việc thu đang có với Giao thu và Huỷ việc thu, người dùng của board với giới, vùng, phiếu còn hiệu lực không, kiểu đọc đang tới và tiến độ; chủ board chỉ xem · Cài đặt board: âm lượng ở board có `speaker`, Wi-Fi ở board có `board_page` (§10.6) · Sự kiện (12 sự kiện mới nhất, mã lý do board gửi hiện bằng lời, không hiện mã trơn) · Sức khoẻ, chỉ `ADMIN`, `ENGINEER`; ở board có thẻ thêm dòng thẻ nhớ: còn trống bao nhiêu trên bao nhiêu, nhãn Sắp đầy khi dưới `outbox.card_free_min_pct`, Không có thẻ khi không gắn được, số mục chờ gửi, số mục đã dọn, lần ghi thẻ hỏng (nhãn xấu khi lớn hơn 0) (§3.19) · Phần cứng, chỉ `ADMIN`, `ENGINEER`: chip, loại board, flash, PSRAM, mỗi linh kiện với mẫu, số lượng và driver lên hay không (không lên thì nhãn đỏ), rồi chân gom theo linh kiện, đúng như board báo ở `up/hardware` (§10.6); board chưa báo thì một câu · Đang nghe chỉ khi có `telemetry` · Cảm biến ở board có `sensors`: chỉ số đo mới nhất bằng chữ (vị trí kèm ± mét và nguồn, đứng yên bao lâu hay đang đi bộ, chạy, đi xe với tốc độ nào, số bước, hướng đi, độ cao, góc máy ảnh, vệ tinh, anten, hồng ngoại, nhiệt độ IMU, kênh ADC), không biểu đồ, không bản đồ vẽ (chủ repo 05/12); dưới nó Hành trình của 24 giờ gần nhất, các chặng của vết đi (§3.20); vị trí là link mở Google Maps khi người xem bấm (chủ repo 07/12), không tải ô bản đồ ngoài vì dịch vụ bản đồ sẽ biết vị trí board mỗi lần xem | Thông tin (chủ, dự án, chip và loại board như board báo, tính năng, firmware, ảnh model, ảnh thị giác ở board có `camera`, nghe lần cuối; với `ADMIN`, `ENGINEER` ở board có `ota`, mỗi dòng phiên bản kèm nút Đổi mở hộp chọn bản của loại ấy, §10.10) · Trang của board ở board có `board_page` (§10.7) · Thao tác như thẻ Chăm sóc của face attendance, mỗi việc một nút rộng bằng thẻ: các lệnh nhanh (chụp ảnh, ghi nhật ký ở board có `camera`, đặt giờ; board offline thì mờ kèm một câu), dưới nó các việc quản lý (đổi tên, chủ, dự án; link nhận máy; đổi thông số NVS, việc của kỹ sư, khác thẻ Cài đặt board của chủ; gỡ khỏi sổ), cuối cùng Gỡ vé tách khỏi các nút thường dùng (§10.6) |
| Một lần chụp (`/captures/[id]`) | ảnh với đúng các nút của khung xem (bật tắt khung, ảnh đầy màn hình), trừ ‹ › vì trang chỉ có một lần chụp; danh sách khung (lớp, điểm); lời ghi chú nghe được và phụ đề có mốc giây của nó như khung xem, chỉ khi lần chụp có lời ghi chú | Thông tin: board, loại, giờ và nguồn giờ, gửi bù hay không, `detect` mất bao lâu · số đo cảm biến lúc chụp (vị trí lúc bấm, hồng ngoại, nhiệt độ IMU, ADC) như thẻ Cảm biến, vị trí là link Google Maps |
| Một người nói (`/speakers/[id]`) | Mẫu · Thu trên board (việc thu đang mở của họ trên từng board, tiến độ, Gỡ khỏi board) · Board có giọng họ | Phiếu đồng ý |
| Một bộ lệnh (`/command-sets/[id]`) | Bộ lệnh: bảng hai cột Người nói và Board đáp, sửa ngay tại ô, câu đáp nghe được tại dòng, thêm, bỏ; lỗi trùng và câu nghe na ná chỉ thẳng dòng; mã lệnh tự đặt từ chữ của câu, chỉ hiện khi bật Mã lệnh. Bộ việc: các loại việc tick vào bộ, mỗi việc kèm câu gọi và các hành động. Đang sửa thì thanh đáy có Bỏ thay đổi, Lưu, và Lưu rồi gửi khi có board dùng bộ | Board đang dùng, mỗi board đang ở bước nào của lần gửi · Quản lý (đổi tên, ghi chú, xoá khi không board nào dùng) |
| Một lượt huấn luyện (`/training/[id]`) | Các bước tên tiếng Việt (Dựng đặc trưng, Học, Lượng tử int8, Chọn ngưỡng, Xuất .espdl) với trạng thái và thời gian; bảng hàng int8 (ngưỡng, bắt đúng, báo nhầm mỗi giờ…) để xem, có nút chọn chỉ khi chuỗi không cố định hàng; nhật ký của một bước mở khi bấm; với chuỗi có bước phát hành, thẻ Bản phát hành: các bản chuỗi ra hay gặp lại, mỗi bản dẫn tới trang của nó, trước khi có thì một câu | Thông tin (mô hình, máy, chip, hàng int8, run, người tạo, giờ, chạy lại từ lượt nào) · Thao tác: huỷ; chạy lại từ bước hỏng |
| Một job (`/jobs/[id]`) | Nhật ký · Số đo | Kết quả, lệnh và tham số; chuỗi chứa nó và bước thứ mấy |
| Một phiên bản dữ liệu (`/datasets/[id]`) | Các vai, nút Dựng · Dùng để học: Lệnh và từng câu đánh thức có mẫu trong dataset, mỗi dòng bật tắt được kèm số mẫu nó góp (§10.9) · Các lần dựng · Bản thu | Chi tiết · Thao tác: phiên bản mới, tải manifest |
| Một mô hình (khối của nó ở Huấn luyện, không trang riêng) | Bản đang trên board · dữ liệu học · lượt gần nhất · các bản đã học, mỗi bản mở lượt học tại chỗ | — |
| Một bản phát hành (`/releases/[id]`) | Nội dung đọc từ header của tệp (firmware: dự án, ESP-IDF, lúc dựng, chữ ký; ảnh model: khuôn, `grid_hash`, các mục; ảnh thị giác: model, cỡ ảnh vào, các lớp bằng nhãn tiếng Việt); với `ADMIN`, `ENGINEER`, thẻ Board của đích: danh sách tick chọn, mời board đã chọn hay mời cả đích lên bản này (§10.10), không nút mời ở đầu trang | Thông tin, gồm số board đang chạy bản này, nguồn (lượt huấn luyện dẫn tới trang của nó và run, hay `make release`, `make models-release` trên máy nào), máy và commit; chặn sai chip |

Thẻ đọc được thì ghi được ngay trên thẻ ấy: thẻ Bộ lệnh của một board có nút đổi bộ, thẻ Người nói có nút gửi lại.

**Danh sách chịu được nhiều bản ghi** (face attendance §9.9, §9.12). Hệ phải trông được hàng trăm board và hàng chục
nghìn mẫu, nên mọi danh sách qua **phép thử năm nghìn dòng**: giữa 5 000 dòng, người dùng tìm ra một dòng trong hai thao
tác. Danh sách không qua phép thử là chưa xong, kể cả khi hôm nay nó mới có ba dòng:

- **Tìm, lọc, sắp chạy ở `api`**, không ở trình duyệt. Tìm theo mã và tên trên chữ đã gập dấu (`f_unaccent(lower(x))`,
  gõ "phong" ra "Phòng"); `%` và `_` gõ vào chỉ khớp chính nó. Sắp chỉ khi endpoint nhận `sort` từ một danh sách cho
  phép; sắp trên những dòng đã tải là nói dối khi trang mới hiện 50 trên 5 000.
- **Phân trang ở `api`**, trả `{ rows, total, totalIsExact, next }`. Danh sách nông sắp theo một khoá ổn định (board) đi
  bằng `skip`, `take` có trần `MAX_OFFSET`; danh sách dài theo thời gian (sự kiện, mẫu, ảnh, job) đi bằng con trỏ trên
  cặp `(khoá, id)`. Đếm dừng ở `COUNT_CEILING` và nói là đếm chưa hết. Web hiện "Tải thêm" kèm tổng, không bao giờ cắt
  im lặng, không bao giờ tải cả bảng.
- **Số đếm theo lựa chọn** của bộ lọc từ một route `counts` gộp bằng `groupBy`; số chờ trên mục của thanh bên đọc
  cùng route ấy.
- **Ngày trong bộ lọc là ngày theo múi giờ của hệ** (`APP_TIMEZONE`, mặc định `Asia/Ho_Chi_Minh`), không theo UTC:
  đồng hồ máy chủ là UTC, còn "hôm nay" của người xem thì không. `api` đổi một ngày thành hai mốc UTC ở đúng một chỗ
  (`common/local-day.ts`).
- **Ảnh đầy màn hình** (chủ repo 15/12), một cho khung xem và trang riêng của một lần chụp: ảnh gốc của board trên nền tối ở
  cả hai giao diện, mở ra vừa màn. Mở bằng bấm vào ảnh, có nút ở góc ảnh để biết là bấm được.
  - Phóng tới 400 % (100 % là mỗi điểm ảnh gốc một điểm màn hình): lăn chuột hay chụm hai ngón thì phóng quanh đúng chỗ trỏ;
    bấm đúp hay chạm đúp qua lại giữa vừa màn và 100 %, bấm vào con số cỡ đang xem cũng vậy; nút −, + hai bên con số ấy, và
    phím `+`, `−`, `0`.
  - Đang phóng thì kéo để dời, hay phím ↑ ↓ và Shift cùng phím mũi tên; ảnh không hở mép nào mà nó còn phủ được. Vừa màn thì
    trên màn cảm ứng vuốt ngang sang lần chụp bên cạnh, vuốt xuống để đóng.
  - Mọi thứ khác giữ đúng nghĩa như ở khung xem, và là một với nó: ‹ › và phím ←/→ sang lần chụp khác thì khung xem bên dưới
    sang theo; tắt khung ở đâu cũng là tắt ở cả hai; lời ghi chú đang nghe chạy tiếp, trình phát nằm dưới ảnh, phụ đề nằm trên
    ảnh. Nhãn, nét khung và phụ đề không phóng theo ảnh.
  - ✕, Esc, bấm ra nền hay Back đều đóng đúng lớp này, về lần chụp đang xem. `zoom=1` trên địa chỉ nên gửi link được.
- **Tìm, lọc, sắp nằm trên đường dẫn** (`lib/url-state.ts`): Back từ một bản ghi trả về đúng góc nhìn đang lọc, và
  một đường dẫn gửi cho người khác mở ra đúng góc nhìn ấy.
- **Chọn nhiều dòng** ở mọi danh sách có thao tác hàng loạt: thanh thao tác hiện số đã chọn; web gửi mã, `api` giải
  chúng trong phạm vi người gọi, tối đa `BATCH_MAX` mỗi lần, ghi kiểm toán từng bản ghi và trả về những mã đã làm.
- **Cập nhật trực tiếp không phá trang đang xem**: tin của board vá dòng đã tải tại chỗ; thay đổi làm một dòng đổi
  nhóm lọc thì đọc lại danh sách và số đếm, gom trong một nhịp ngắn, không đọc lại theo từng tin.

**Thanh trên** như face attendance §9.12: vệt điều hướng sát lề trái (mục, rồi tab, rồi tên của thứ đang mở); sát lề phải
là **ô tìm kiếm**, chuông thông báo, menu tài khoản. Trên điện thoại vệt nhường chỗ cho ô tìm kiếm.

**Tìm kiếm toàn cục.** Một ô (`/` hay Ctrl K) mở bảng lệnh của Kumo, tìm mọi thứ người đang xem mở được, gập dấu (gõ
"cau" ra "câu"). Trang tìm ngay ở trình duyệt; bản ghi tìm qua `GET /api/search` của module `search`, module chỉ đọc,
không giữ bảng nào, đi qua guard phạm vi như mọi module, vì tìm kiếm là đường rò dữ liệu dễ quên nhất:

| Loại | Khớp theo | Ai thấy |
|---|---|---|
| Trang | tên trang theo ngôn ngữ đang dùng | trang vai ấy mở được |
| Board | `deviceId`, tên, chủ | `ADMIN`, `ENGINEER`; `USER` board của mình |
| Câu | chữ của câu | `ADMIN`, `ENGINEER` |
| Bộ lệnh | tên | `ADMIN`, `ENGINEER` |
| Người nói | tên | `ADMIN`, `ENGINEER` |
| Mẫu | mã mẫu, chữ của câu | `ADMIN`, `ENGINEER`; `USER` mẫu của mình |
| Job | mã, lệnh `make`, run | `ADMIN`, `ENGINEER` |
| Lượt huấn luyện | mã, mô hình, run | `ADMIN`, `ENGINEER` |
| Model | nhánh, run, `modelsVersion` | `ADMIN`, `ENGINEER` |
| Bản phát hành | phiên bản, chip, board | `ADMIN`, `ENGINEER` |
| Nhật ký | lớp nhận diện (tên tiếng Việt hay tiếng Anh), board, ngày, chữ của ghi chú | `ADMIN`, `ENGINEER`; `USER` lần chụp của board mình |

Module nào thêm một loại bản ghi thì thêm loại ấy vào `search` trong cùng việc.

**Cột phải** theo đúng luật của face attendance §9.12: chỉ khi khối nội dung rộng từ 1 024 px, rộng 380 px, không cuộn
riêng, hẹp hơn thì xuống sau cột chính; chỉ chứa bốn loại thứ (việc treo của chính danh sách, dẫn thẳng tới chỗ xử lý ·
tổng của cả tập đang lọc · công cụ phụ của cả danh sách · điều cần biết mà không biết thì làm sai); không chứa bộ lọc,
không lặp số đếm. Trang không có gì thuộc bốn loại ấy thì không có cột phải, bảng chiếm trọn bề ngang:

| Trang | Cột phải |
|---|---|
| Tổng quan | thẻ Thiết bị: số board online, offline, chờ nhận và (`ADMIN`, `ENGINEER`) có bản cập nhật, mỗi số dẫn tới danh sách đã lọc đúng số ấy |
| Thiết bị | việc treo: board chờ nhận (`ADMIN`, `ENGINEER`), bấm là lọc "Chờ nhận"; thẻ Bản mới nhất (`ADMIN`, `ENGINEER`, §10.10): bản mới nhất của mỗi chip và board, số board chạy bản cũ hơn, đang cập nhật, offline, ghi chú, nút Cập nhật cả đội (N); board offline, lâu nhất trước, vài dòng đầu, bấm mở board |
| Nhật ký | không có cột phải (chủ repo 04/12): lưới lấy cả bề ngang; `ADMIN`, `ENGINEER` có nút Đóng gói ghi chú ở đầu trang (§10.9); tổng của tập đang lọc nằm ở dòng trên lưới cạnh nút Chọn, số từng board nằm trong bộ lọc Board, board còn ảnh chưa gửi bù là một dòng nhắc trên lưới chỉ khi có |
| Một board | thẻ Thông tin; thẻ Thao tác: lệnh nhanh, rồi các việc quản lý |
| Thu mẫu · Việc thu, Mẫu, Câu cần thu; Giao thu | không có |
| Thu mẫu · Người thu | tổng của tập đang lọc: số người theo giọng nam, nữ và theo vùng, để biết thiếu giọng nào |
| Lệnh và giọng | không có ở ba danh sách; trang một bộ: board đang dùng và Quản lý |
| Huấn luyện · Job | job đang chạy và hàng chờ theo GPU, CPU; điều cần biết: `worker` vắng |
| Dữ liệu, Model, Phát hành, Thông báo, Hệ thống | không có |

**Máy tính và điện thoại là hai mô hình, không phải một cái thu nhỏ** (chủ repo 03/12: theo đúng luật của face attendance
§9.12, §9.21). Luật mang sang nguyên, chỉ đổi tên mục cho hệ này:

| | Màn rộng (máy tính) | Màn hẹp (điện thoại) |
|---|---|---|
| Khung | năm tầng của dashboard Cloudflare: thanh bên, thanh trên, tab phụ, đầu trang, thân; khối nội dung tối đa 1 400 px (`--width-shell`), không trang nào tự bó hẹp hơn | không thanh bên; thanh trên gọn còn chuông và tài khoản |
| Điều hướng chính | thanh bên chia nhóm, gập được | **thanh tab dưới đáy, tối đa 5 ô**. `USER`: Trang chủ · Thiết bị · Nhật ký, đủ mọi màn của họ nên không có **Thêm** (họ thu mẫu trên web của board); Thông báo mở từ chuông và Cài đặt từ nút tài khoản trên thanh trên, như face attendance §9.21.1. `ENGINEER`: Trang chủ · Thu mẫu · Thiết bị · Huấn luyện · Thêm. `ADMIN`: Trang chủ · Thiết bị · Huấn luyện · Phát hành · Thêm. **Thêm** mở phần còn lại, chia nhóm như thanh bên |
| Hành động chính | nút trong trang, bên phải đầu trang | **neo ở đáy, trong tầm ngón cái**; nút Thu và Xong của màn thu mẫu nằm ở đáy |
| Bảng | nhiều cột | **mỗi dòng một thẻ** mang ba thông tin chính, chạm để mở; không cuộn ngang |
| Bộ lọc | đúng một chỗ: thanh công cụ trên bảng, số đếm nằm trong chính lựa chọn ("Online · 3") | **tấm trượt lên từ đáy** (`LayerDialog`) |
| Cột phải | chỉ khi khối nội dung rộng từ 1 024 px và chỉ cho bốn loại thứ của face attendance §9.12: việc treo của danh sách, tổng của tập đang lọc, công cụ phụ, điều cần biết | xuống **sau** cột chính |

- **Đích chạm 44 × 44 px theo loại con trỏ**, không theo bề ngang màn: nút, ô nhập, ô chọn 44 px dưới `pointer-coarse`, 40
  px với chuột. Hành động phá huỷ (xoá giọng, huỷ job, lùi bản) không nằm cạnh hành động thường dùng.
- **Màn nào lên điện thoại, nói thẳng.** Thiết bị, Nhật ký và Thông báo thiết kế cho điện thoại trước: đó là mọi màn của
  `USER`, và kỹ sư dùng chúng khi đứng cạnh board. Màn hỏng được dữ liệu ở quy mô lớn **chỉ có trên màn rộng**: tạo
  job học, rollout OTA cho nhiều board, xoá hàng loạt. Trên điện thoại chúng hiện một câu nói rõ điều ấy, không vỡ âm
  thầm. Đóng băng dữ liệu làm được trên điện thoại (chủ repo 08/12): nó chỉ tạo một phiên bản mới, không xoá hay sửa gì;
  phần xem trước nằm sau bộ lọc, nút Đóng băng neo ở đáy màn.
- **Back không đưa người đã đăng xuất về trang cần đăng nhập** (face attendance §9.12). Đăng xuất gấp mọi mục lịch sử
  của app trong tab về một mục là trang đăng nhập, nên Back từ đó rời site; đã đăng xuất thì Back sang trang cần đăng
  nhập đứng yên, đang đăng nhập thì Back về trang đăng nhập cũng đứng yên. Một dấu `sr_signed` (`in`, `out`) nhớ việc
  chủ động đăng xuất, để cookie làm mới còn sót không âm thầm mở lại phiên.
- **Màn hình cập nhật trực tiếp, không cần tải lại** (face attendance §9.4). Tin của board tới web qua socket.io ở `/ws`;
  mỗi socket chỉ nghe những board người ấy được thấy (`USER`: board của mình). Socket mất thì trang nói rõ và tự nối
  lại; nối lại xong thì tải lại dữ liệu, vì tin gửi lúc socket đứt không bao giờ tới.
- **Mọi thao tác kết thúc bằng một trong hai câu** (face attendance §9.12): thông báo nổi nói đã xong gì, hay câu lỗi
  ngay trong hộp đang mở. `api` chỉ trả mã lỗi; `lib/fault.ts` là chỗ duy nhất đổi mã thành câu, theo ngôn ngữ đang
  dùng. Một ô đang báo lỗi vẫn giữ tên của nó cho trình đọc màn hình. Trên máy tính thông báo nổi ở góc dưới phải như
  Kumo đặt; trên điện thoại nó rơi từ trên xuống (06/12: ở đáy nó che đúng nút của tấm trượt vừa mở, như Nối hay Quên).
- **Lúc tải không có khung trắng và bố cục không nhảy** (face attendance §9.21.6). Trong lúc phiên mở lại, khung app vẽ
  bằng skeleton đúng như sẽ có: thanh bên, thanh trên, thanh tab đáy cùng kích thước bản thật; CSS chọn kiểu điện thoại
  hay máy tính, và cookie `role` nhớ vai lần trước chỉ để vẽ cho đúng số ô, quyền vẫn do token. Phiên mở xong thì chỉ
  phần nội dung đổi. Trong một trang, cột phải có mặt từ khung hình đầu: lúc chờ là skeleton, không có gì treo thì thẻ
  nói một câu, không biến mất; các phần của trang hỏi dữ liệu song song, không phần nào chờ phần khác về rồi mới hiện.
- **Mạng yếu là trạng thái thường.** Mẫu thu bằng trình duyệt lúc mất mạng xếp hàng trong IndexedDB, mang `clientKey` do
  máy sinh; `api` gặp khoá trùng thì trả lại đúng mẫu đã có, không báo lỗi; trang nói rõ "đang chờ gửi". Mỗi mẫu trong
  hàng chỉ gửi bằng phiên của chính người đã thu.
- **Cài lên màn hình chính như một ứng dụng** (PWA): manifest, không khung trắng lúc mở, đệm `safe-area`, `100dvh`,
  bàn phím không đè ô đang gõ, thông báo đẩy. Chuyển động theo đường cong của Kumo với ba nhịp 120, 200, 250 ms; người dùng
  bật giảm chuyển động thì tắt hết.

### 10.13 Docker: từ máy phát triển sang máy chủ công ty

- **Hai tệp compose, vì có thể là hai máy** (chủ repo 15/12). `docker-compose.yml` là máy web: không profile chỉ có `emqx`,
  nên `make broker-up` vẫn chỉ bật broker cho bàn thử; `web`: `traefik`, `web`, `api`, `postgres`, `redis`, `minio`; `cpu`:
  `asr`, `align` và `speaker`, không cần GPU (§3.21, §10.18). `worker.yml` là máy GPU: chỉ `worker`, đọc riêng `worker/.env`, nên máy
  ấy không giữ secret nào của web và tắt đi thì web, board, phụ đề vẫn chạy, job nằm chờ. `voice.yml` cũng thế cho container đọc
  giọng: chỉ `voice`, đọc riêng `worker/voice/.env`. Code của mọi phần tính toán nằm ở `worker/`, mỗi việc một thư mục; tệp compose
  nằm ở `deploy/`. Một máy thì chạy cả: `make web-up`, `make speech-up`, `make worker-up`, `make voice-up`. Image `asr` mang model ASR đã tải sẵn: máy chủ không gọi mạng ngoài.
- **Image `worker` là môi trường, không phải code.** Nó có thư viện của ba khoá `ml/uv.lock` (mọi extra), `worker/uv.lock`,
  `host/uv.lock` trên Ubuntu 24.04 và python của nó, tức cùng glibc với máy phát triển, để bản soi gương ra cùng từng bit
  (§4.4.2 luật 5). Repo gắn vào lúc chạy, vì job đọc và ghi chính cây ấy: trọng số model đang dùng ở `firmware/models/` và
  run ở `ml/artifacts/` không nằm trong git, bước deploy sửa khoá model rồi bước sau mới đóng ảnh; đóng code vào image thì
  mỗi lần dựng lại là mất chúng. Repo và kho dữ liệu nằm ở đúng đường dẫn của máy, `worker` chạy bằng đúng người dùng của
  máy, nên `RUN=` của một chuỗi, `ml/.env` và tệp job ghi ra đọc như nhau trong và ngoài container.
- **Cập nhật `worker`.** Code: `git pull` là đủ, `worker` thấy repo sang commit khác thì tự chạy lại ở lần nghỉ kế tiếp,
  không bao giờ giữa một job. Thư viện: commit đổi một khoá thì `worker` từ chối nhận job và nói chạy `make worker-up`,
  lệnh dựng lại image rồi thay container; image mang nhãn là tổng kiểm của các tệp làm nên nó, nên không gì đổi thì lệnh
  ấy không dựng gì. Commit đổi cả bảng job thì cập nhật máy web trước: `worker` mới gặp bảng cũ sẽ dừng rồi tự bật lại
  tới khi bảng có cột nó cần. `make worker-up` không cắt ngang một job đang chạy: nó nói tên job rồi dừng, `WAIT=1` thì
  chờ job xong.
- **Dừng `worker`.** `make worker-down`, `docker stop` hay SIGTERM: job nhận SIGINT, lưu dở dang và về lại hàng chờ, nên
  `worker` bật lại là tự làm tiếp (§10.9). Máy chết đột ngột, hay tắt cùng lúc với máy web, thì không kịp trả: job thành
  mất sau `WORKER_LOST_SECONDS` và người bấm Chạy lại, vẫn làm tiếp như thế. Máy chết không tự chạy lại job vì chính job
  ấy có thể là thứ đã làm máy chết.
- **Máy GPU mới** cần Docker, NVIDIA Container Toolkit, git và make: `git clone`, điền `worker/.env` (địa chỉ của máy web nhìn
  từ máy ấy) và `SRPIPE_DATA_ROOT` của `ml/.env`, chép kho dữ liệu cùng trọng số ở `firmware/models/` và run ở `ml/artifacts/`
  sang, rồi `make worker-up`. Phía máy web phải mở Postgres và MinIO cho riêng máy ấy, có TLS; hôm nay cả hai chỉ ở loopback.
- **Đường tới web có thể đứt.** Postgres hay MinIO không trả lời thì job vẫn chạy, `worker` nối lại và gửi nốt nhật ký, kết
  quả. Im quá `WORKER_LOST_SECONDS` thì web vẫn coi job là mất (§10.9).
- **Volume.** `pgdata`, `minio-data`, `emqx-data`; `worker` gắn thư mục repo và `SRPIPE_DATA_ROOT` của `ml/.env`.
- **Cấu hình.** Mọi secret và địa chỉ trong `deploy/.env` (mẫu ở `.env.example`); `api` đọc biến môi trường ở đúng một
  file (`config/env.schema.ts`, zod), `worker` ở `worker/src/srworker/config.py`.
- **Chuyển máy.** Cùng hai tệp compose, cùng image. Máy web: chép `.env` và đổi địa chỉ; `pg_dump` rồi khôi phục; `mc
  mirror` MinIO; `make web-up`, `make speech-up`. Máy học: như mục Máy GPU mới. `make web-move-check` kiểm sau khi
  chuyển: đủ bảng, đủ object theo sha256, `worker` thấy GPU, `asr` trả lời.
- **Dựng image.** Pha demo dựng ở máy (`make web-build`). Pha máy chủ dựng ở CI rồi đẩy lên registry của Gitea, máy chủ
  chỉ kéo về, như face attendance §4.8.
- **Sao lưu** theo face attendance §9.22 ở bản gọn: mỗi đêm `pg_dump` và `mc mirror` sang ổ khác, giữ 14 ngày, một lần
  khôi phục thử mỗi tháng.

### 10.14 Bảo mật và riêng tư

- **Đăng nhập** như face attendance §7.2, §9.4, §9.23, không MFA ở demo:
  - access JWT ngắn hạn (`JWT_ACCESS_TTL`, 15 phút) chỉ nằm trong bộ nhớ trình duyệt; refresh dài hạn trong cookie
    httpOnly, SameSite strict, đường `/api/auth`, xoay vòng mỗi lần làm mới; một refresh cũ dùng lại thì phiên ấy đóng;
  - tên đăng nhập là email hay số điện thoại (§10.5), một ô cho cả hai; sai mật khẩu nhiều lần thì khoá theo tên đăng
    nhập ấy ở địa chỉ đã sai, theo tên ấy ở mọi nơi khi nhiều địa chỉ cùng sai, và theo địa chỉ IP (Giới hạn tần suất,
    dưới đây); tên lạ và mật khẩu sai nhận cùng một câu trả lời;
  - đổi vai, khoá tài khoản hay đặt lại mật khẩu cắt ngay mọi phiên và mọi access token của người ấy; tự đổi mật khẩu
    cũng đóng mọi phiên, kể cả trình duyệt đang dùng, rồi người ấy đăng nhập lại bằng mật khẩu mới;
  - **một trình duyệt giữ một phiên** (lỗi chủ repo báo 04/12: tab admin cũ hiện board của admin dưới tài khoản USER vừa
    đăng nhập ở tab khác): đăng nhập hay đăng xuất ở một tab thì các tab khác bỏ ngay dữ liệu đã đọc của tài khoản cũ và
    mở lại theo cookie; mọi dữ liệu đã tải gắn với tài khoản đọc nó, đổi tài khoản là xoá; một thao tác bấm dưới tài
    khoản cũ không bao giờ gửi lại dưới tài khoản mới (`ACCOUNT_CHANGED`); tab đang ẩn chờ được hiện mới làm mới cookie,
    để hai tab không xoay cùng một refresh;
  - guard toàn cục: route không khai `@Public()` thì phải đăng nhập, và vai, phạm vi xét ở mọi route; `USER` chạm thứ
    ngoài phạm vi thì nhận 404 như thứ không tồn tại;
  - cookie `secure` bật bằng `COOKIE_SECURE` khi chỉ có TLS (máy chủ công ty); LAN demo còn HTTP. Cờ ấy cũng quyết chỉ thị
    `upgrade-insecure-requests` trong CSP của `api`: chỉ có khi có TLS, vì trên HTTP trình duyệt đổi mọi tệp con của trang
    tài liệu API sang https và trang trắng trơn. ADMIN đầu tiên do
    `prisma/seed.ts` tạo từ biến môi trường, không có mật khẩu mặc định.
- **Link nhận máy** (§10.6): mã 32 byte ngẫu nhiên, `api` chỉ giữ sha256 của nó trong Redis kèm hạn; tiêu bằng một lệnh
  nguyên tử, nên hai người bấm cùng lúc chỉ một người được; mã lạ, hết hạn và đã dùng nhận cùng `CLAIM_INVALID`. Mỗi địa
  chỉ IP thử sai quá `LOGIN_IP_MISSES` lần thì bị chặn một lúc như cửa đăng nhập; một board xin link dồn dập chỉ được trả
  lời mỗi `CLAIM_ASK_SECONDS`. Trang Nhận máy chỉ hiện mã board, không hiện gì về chủ cũ hay tài khoản khác; email hay
  số điện thoại đã có tài khoản thì báo để người ấy đăng nhập, và một link chỉ chịu vài lần đăng ký hỏng rồi hết hiệu lực.
- Số điện thoại, email và địa chỉ của một tài khoản là dữ liệu cá nhân: `ADMIN` và chính người ấy xem đủ; `ENGINEER` chỉ
  thấy tên và một cách liên lạc (email, không có thì số điện thoại) của chủ board để hỗ trợ; địa chỉ không hiện ở trang
  nào khác. Nhật ký kiểm toán giữ tên đăng nhập như giữ email, ghi địa chỉ đổi mà không ghi nó.
- Board xác thực qua `api` (§10.6, Tài khoản board): EMQX hỏi `POST /api/mqtt/auth` trước, vé thiết bị là JWT, client ID
  bằng username; tài khoản `svc-*`, `srhost` và board cũ ở bảng nội bộ nạp từ `users.csv` (§4.7). `srhost` (công cụ của
  `host/`) nghe mọi `sr/+/up/#` và ra lệnh mọi board, nên chỉ có ở máy phát triển: `users.csv` của máy chủ công ty chỉ có
  `svc-api`. Board đã nối bằng vé thì dòng mật khẩu tĩnh cũ của nó bị gỡ khỏi bảng nội bộ.
- **Giới hạn tần suất** (chủ repo 08/12 hỏi rate limit):
  - Traefik giới hạn theo IP của người gọi (`ratelimit` ở `traefik/dynamic.yml`): `/api` trung bình 100 request/s, dồn
    tới 300; `/ws` 5/s, dồn tới 20. Vượt thì 429 chữ trơn trước khi tới `api`, web đọc nó như `RATE_LIMITED`. Docker
    Desktop đưa mọi người gọi trong LAN tới Traefik dưới một địa chỉ (cổng mạng của Docker, phiên đăng nhập ghi
    `172.20.0.1`), nên ở máy phát triển mọi giới hạn theo địa chỉ, của Traefik lẫn của đăng nhập, là một giới hạn chung
    cho cả LAN; Docker trên máy chủ Linux giữ địa chỉ thật.
  - `api` giới hạn theo tài khoản (guard toàn cục, đếm ở Redis theo phút): `RATE_ACCOUNT_PER_MINUTE` request cho mọi
    route, `RATE_HEAVY_PER_MINUTE` cho mỗi route nặng (`@Heavy()`: tìm kiếm, xem trước dataset, đếm và đóng gói ghi chú).
    Vượt thì `429 RATE_LIMITED` kèm `Retry-After`. Redis không trả lời thì không chặn.
  - Đăng nhập: sai `LOGIN_LOCK_AFTER` lần thì khoá tên ấy **từ địa chỉ ấy**, nên người lạ không khoá được chủ tài khoản ở
    máy khác; cùng một tên sai `LOGIN_NAME_MISSES` lần từ mọi địa chỉ thì khoá tên ấy ở mọi nơi (đoán từ nhiều máy), và
    chỉ lúc ấy mới có dòng kiểm toán và thông báo khoá tài khoản; một địa chỉ sai `LOGIN_IP_MISSES` lần với mọi tên thì
    bị chặn.
  - EMQX: phát hiện kết nối chập chờn (15 lần nối trong 1 phút thì cấm 5 phút), mỗi cổng tối đa 2 048 kết nối và 50 lần
    nối mỗi giây.
- **Cứng hoá:**
  - `asr` và `align` nghe bản thu của người dùng nên ở mạng `speech` riêng của `deploy/docker-compose.yml`, `internal: true`:
    chỉ `api` gọi tới được, và chúng không có đường ra ngoài, kể cả khi một thư viện tự gọi về hãng (ONNX Runtime từ 1.30
    gửi số liệu sử dụng, đo 15/12; image và `Makefile` tắt bằng `ORT_DISABLE_TELEMETRY`). Model nằm sẵn trong image.
  - Tải từ nguồn ngoài (§10.9) chỉ nối tới máy có địa chỉ công khai: tên máy của URL, hay của nơi nó chuyển hướng tới,
    phân giải ra địa chỉ không công khai (loopback, mạng riêng, link-local, CGNAT, multicast, dành riêng) thì
    `FETCH_BLOCKED`, để `worker` không bị dùng chọc vào mạng nội bộ của máy học. Kết nối đi thẳng tới địa chỉ vừa kiểm nên
    lần phân giải thứ hai không chen được địa chỉ khác vào, không qua proxy, và chuyển hướng phải giữ `https`. Máy chủ Hub
    (`WORKER_HF_ENDPOINT`) do chính máy khai nên không bị chặn.
  - CSP của web không có `'unsafe-inline'` cho script: `proxy.ts` sinh một nonce mỗi request, CSP mang nonce ấy cùng
    `'strict-dynamic'`, và Next gắn nonce vào script của nó lẫn hai script nhỏ của layout. Trang không dùng eval: zod chạy
    `jitless` nên không thử `new Function`, lần thử mà CSP vẫn báo là vi phạm. Service worker có policy riêng ở
    `next.config.ts`.
  - Thư viện: workflow `audit` chạy hằng tuần và mỗi khi một lockfile hay chính sách đổi, gọi `tools/check_audit.py
    <khối>` cho `backend`, `frontend`, `worker`, `host`, `ml`: `npm audit --omit=dev` cho khối npm, `pip-audit` trên bản
    ghim của `uv.lock` cho khối Python. Đỏ khi có lỗ hổng npm từ mức `level` của `tools/audit_policy.json` trở lên, hoặc
    bất kỳ lỗ hổng Python nào (pip-audit không chấm mức), trừ lỗ hổng mà `audit_policy.json` chấp nhận: mỗi mục ghi khối,
    gói, các mã lỗ hổng, vì sao code của repo không chạm tới, và ngày phải soát lại. Mục quá ngày, hoặc mã không còn khớp
    lỗ hổng nào, cũng đỏ.
- **TLS** (chủ repo 08/12: mqtts và TLS thật để lúc có tên miền, tiện hơn): khi có tên miền, Traefik lấy cert thật qua
  ACME cho web, và board nối `mqtts://` tới tên miền ấy, tin cert bằng gói CA công khai của ESP-IDF: không CA riêng phải
  cài lên điện thoại hay nhúng vào firmware; lúc ấy bật `COOKIE_SECURE` và chuyển HTTP sang HTTPS. Trong lúc chờ, Traefik
  có thêm cổng HTTPS thử `WEB_TLS_PORT` (mặc định 8443) bằng `certs/web/`, do `deploy/gen_certs.sh <IP hay tên>...` ký
  bằng CA của bàn thử, chỉ cho ai muốn thử web push trên LAN và đã cài `certs/ca/ca.crt`; không ai bắt buộc cài, cổng
  HTTP 8080 giữ nguyên. Cert ấy là cert mặc định của Traefik, vì điện thoại mở bằng IP không gửi SNI; chưa có nó thì
  Traefik ghi một dòng lỗi và HTTPS không bắt tay được, HTTP vẫn chạy. `COOKIE_SECURE` tắt vì HTTP vẫn chạy, và
  `WEB_ORIGIN` kê cả hai origin vì socket.io kiểm origin.
- Tiếng lệnh lúc học giọng (§3.17): chỉ gửi khi chủ board bật học giọng kèm phiếu cho cả nhà; giữ tới khi xoá tay, kể cả
  nhóm chưa đặt tên (chủ repo 04/12). Chủ board nghe và xoá được mọi câu của board mình, quản trị cũng vậy. Phiếu của một
  người cho cả nhà, gồm khách, có đủ với Nghị định 13/2023 không là việc pháp lý còn kiểm 🔬 (E11-T2).
- Tiếng người là dữ liệu cá nhân: chỉ lưu khi người nói có phiếu đồng ý còn hiệu lực; xoá theo yêu cầu xoá cả object
  MinIO và dòng `Sample`, và đánh dấu đã rút mọi `Dataset` chứa nó để không dựng nữa (§10.9); không gửi tiếng ra dịch vụ
  ngoài; mẫu giọng nhận người nói không lên máy chủ huấn luyện (§3.17).
- Dấu giọng máy chủ và tên người nói của lời ghi chú (§10.18) là dữ liệu sinh trắc: chỉ tính cho người còn phiếu `SPEAKER_ID`;
  xoá giọng hay rút phiếu ấy xoá mọi `Voiceprint` của người ấy và bỏ tên họ khỏi mọi `NoteSpeaker`. Embedding của một lời ghi chú
  đi theo lời ghi chú, xoá cùng nó. Người rời board không mất gì trong số ấy (chủ repo 18/12): rời board không phải xoá giọng.
- Ảnh và ghi chú giọng của board C cũng là dữ liệu cá nhân (mặt người, tiếng người): chỉ nằm trên máy chủ công ty, xem qua
  URL ký có hạn, `USER` chỉ thấy của board mình, xoá theo yêu cầu xoá cả object và dòng `Capture`. Ảnh không vào dữ liệu
  học; ghi chú giọng chỉ vào dữ liệu học qua Đóng gói ghi chú (§10.9), do `ADMIN`, `ENGINEER`, có dòng Kiểm toán của lần nhập.
  Chủ repo 07/12 bỏ ô cơ sở đồng ý lúc đóng gói; phiếu của một người cho cả nhà, gồm khách, có đủ với Nghị định 13/2023 không
  vẫn là việc pháp lý còn kiểm 🔬 (E11-T2).
  MinIO chỉ ở loopback, nên URL ký trỏ vào route của chính `api` (`/api/captures/<id>/image`, `/note`): chữ ký HMAC-SHA256
  trên đường và hạn, khoá dẫn từ `JWT_ACCESS_SECRET` cho riêng việc này; `api` chỉ phát URL cho lần chụp người gọi được
  thấy. Hạn rơi vào mốc tròn của `CAPTURE_LINK_SECONDS`, nên một ảnh giữ cùng URL suốt khung ấy và trình duyệt dùng lại
  bản đã tải thay vì tải lại mỗi lần danh sách đọc lại. Web không tải ô bản đồ ngoài: vị trí chỉ là link mở Google Maps
  khi người xem bấm; máy chủ không gọi ra ngoài.
  Ô lưới và dải ảnh tải đúng ảnh gốc board gửi, không bản thu nhỏ nào (chủ repo 08/12: ảnh nhỏ 240×320 làm trang Nhật ký
  mờ, "giữ nguyên chất lượng gốc"); trình duyệt chỉ tải ô đang thấy (`loading="lazy"`).
- **Đẩy tới máy** (§10.11): `api` chỉ gửi tới endpoint `https:` của dịch vụ đẩy có trong `PUSH_ENDPOINT_HOSTS`, nên một
  đăng ký không biến `api` thành chỗ gửi request tới máy trong mạng; thân tin không mang tên hay số, vì màn khoá ai cầm máy
  cũng đọc được; khoá riêng VAPID chỉ nằm trong `deploy/.env` của `api`; đăng xuất gỡ đăng ký của máy ấy, khoá tài khoản gỡ
  mọi đăng ký. Trình duyệt chỉ cho đẩy trên HTTPS, nên đẩy ở máy chủ công ty chờ HTTPS của nó.
- **Vé máy phát hành** (§10.10): mỗi máy một vé 32 byte; `api` chỉ giữ sha256 kèm tên máy và so trong thời gian hằng;
  phiên của người không mở `POST /releases`. Vé nằm trong `worker/.env` của máy ấy, không vào môi trường của job, không
  vào log hay câu trả lời. Lộ vé thì bỏ dòng của nó khỏi `RELEASE_PUBLISHERS` và khởi động lại `api`, rồi trên máy ấy xoá
  dòng `WORKER_API_TOKEN` và chạy lại `make release-token`.
- File tải về (firmware, ảnh model, ảnh thị giác) qua URL ký có hạn của MinIO; firmware ký như §7.6.

### 10.15 Thay đổi phía hợp đồng và firmware

| Chỗ | Thay đổi |
|---|---|
| `contracts/schema/status` và `heartbeat` | thêm `chip`, `board`, phiên bản ảnh model `models` (`img-<crc32>`, §10.10; `heartbeat` có sẵn trường ấy); `status` thêm `lastOtaResult` |
| `contracts/schema/capture` | `mode` thêm `SAMPLE`, thêm `sampleId` (`takeId` của việc thu): mẫu thu qua board đi đường của mục nhật ký không ảnh (`up/note`, `up/record`, `down/ack`, §3.19), không có topic riêng |
| `contracts/schema/status` | thêm `ip`: địa chỉ của board trên mạng nó nối, để hệ web chỉ trang của board |
| `contracts/mqtt_topics.yaml`, `contracts/schema/sample` | `sr/{deviceId}/up/sample` và bản ghi `sample` chỉ cho tiếng lệnh lúc học giọng trên board không thẻ (E16-T37): cửa sổ xác minh gửi thẳng từ RAM theo khúc như `up/note`; bản ghi mang `boot`, `uptimeMs`, `utcMs`, cỡ, `commandId` và `seq` của lệnh (§3.17) |
| `contracts/schema/speaker_set`, `speaker_roster` | cờ `learn`; mỗi người thêm `voiceprint` (float32 base64, `ai_engine_speaker_dims()` số) và `modelId` của ảnh tính ra nó; roster báo lại `learn` |
| `contracts/schema/ota_manifest.schema.json` | loại `VISION` của `down/ota`, và `vision` của `status`, `heartbeat`: web phát bản `VISION` qua đúng đường OTA (§7.6, chủ repo 04/12) |
| `tools/gen_contracts.py` | phát thêm TypeScript cho `backend/` và `frontend/`: kiểu payload, schema, topic, hằng của `vision.yaml` và `sensing.yaml` |
| `contracts/mqtt_topics.yaml`, `contracts/schema` | `sr/{deviceId}/up/claim` (`claim_ask`: board xin link nhận máy) và `sr/{deviceId}/down/claim` (`claim_offer`: `OFFERED` kèm `url`, `expiresInS`, hay `OWNED`) của §10.6 |
| `contracts/mqtt_topics.yaml`, `contracts/schema` | `sr/{deviceId}/down/sample_plan` (retained, `sample_plan`: `version`, `seconds`, `work` khi board có việc: số câu, số kiểu, số lần; tới 8 người, mỗi người tới 16 ô có `takeId`) và `sr/{deviceId}/down/sample_result` (`sample_result`: `takeId`, `verdict`, lý do, chữ máy nghe) (§10.7) |
| `contracts/mqtt_topics.yaml`, `contracts/schema` | `sr/{deviceId}/up/recorder` (`recorder_ask`: `op` `ADD`, `EDIT`, `REMOVE`, mã với sửa và xoá, tên, giới, vùng, năm sinh, `consent` khi thêm) và `sr/{deviceId}/down/recorder` (`recorder_answer`: `op`, `ADDED` kèm mã, `EDITED`, `REMOVED`, `FULL`, `NOT_FOUND`, `NO_OWNER`, `REFUSED`): người dùng của board, chủ board giữ ở Cài đặt của trang board (§10.7); `sample_plan.people` mang giới, vùng, năm sinh |
| `contracts/schema/web_*` | khuôn tin giữa trang của board và board (§10.7): `web_login`, `web_session`, `web_state` (trỏ `sample_plan`, `sample_result` bằng `$ref`; khối mạng có mạng đã nhớ và thông tin của mạng đang nối, mạng quét được, lần liên kết, cài đặt, tình trạng; khối `headset` chỉ board S31 gửi: tới 8 thiết bị Bluetooth với địa chỉ, tên, đã ghép chưa, đang nối chưa, và cờ đang tìm), `web_action` (mười ba việc: thêm `BT_SEARCH`, `BT_PAIR` và `BT_FORGET` theo địa chỉ, board S3 trả `NO_BLUETOOTH`; `PERSON_ADD`, `PERSON_EDIT`, `PERSON_REMOVE` với mã, tên, giới, vùng, năm sinh, đồng ý; `token` cho việc của Cài đặt, Người dùng và Liên kết tài khoản), khối `person` của `web_state` (việc người dùng đang chờ và lời trả lời), `web_error`; `tools/gen_contracts.py` sinh C cho `svc_web` như các tin MQTT |
| `contracts/enrol/vi.json`, `contracts/schema/*`, `contracts/mqtt_topics.yaml` | đăng ký giọng trên trang board (§10.18): ba đoạn văn mặc định, `passage_seconds`, `card_file`; `web_action` thêm `ENROL`, `ENROL_START` (mã người), `ENROL_CANCEL`; `web_state` thêm `enrol` (có mạng `speaker` không, thu được ô không, người có mẫu giọng chip, lần đăng ký chip đang chạy hay vừa xong); `recorder_ask` thêm `op` `ENROL`, `recorder_answer` thêm `OPENED`, khối `person` của `web_state` theo đó; `sample_plan` thêm `enrol` (người), mỗi ô `enrol`, `part`, `seconds`, mỗi người `voiceprint`; topic `sr/{deviceId}/down/enrol` (retained, `enrol_text`: `version`, các đoạn) mang chữ các đoạn xuống thẻ của board |
| firmware | `svc_capture` và `svc_note` thêm loại mẫu: thu sau AFE tới khi trang bấm Dừng hay đủ `seconds`, WAV trên thẻ, gửi và giữ như mục nhật ký (§3.19); `net_mqtt` nhận `sample_plan`, `sample_result` vào `q_plan`, `q_result`; `status` mang `ip`; `SET_CONFIG` `web/pin`. Khi `learn` bật, cửa sổ xác minh của mỗi lệnh nhận được gửi thẳng từ RAM qua `up/sample`; `xac_task` cài dấu giọng đến trong danh sách người nói (§3.17). `svc_web`: máy chủ web trên board của §10.7, có nút **Liên kết tài khoản**: gửi `up/claim`, hiện `url` của `down/claim` thành nút mở link, không QR; **Cài đặt › Người dùng** gửi `up/recorder` (thêm, sửa, xoá), lời trả lời `down/recorder` qua `q_signup`. KẾ HOẠCH §3, §5 và `FREERTOS.md` sửa trước khi viết code |

Repo `esp-sr-s31` lấy các thay đổi hợp đồng và firmware này qua merge từ repo S3 như mọi thay đổi khác.

### 10.16 Thứ tự làm

| Pha | Việc | Xong khi |
|---|---|---|
| 0 | khung repo, compose lõi, sinh TypeScript từ `contracts/`, đăng nhập, sổ thiết bị trực tiếp | đăng nhập được, board C hiện online với `heartbeat` và `sensors` mới nhất |
| 1 | CSDL câu, người nói và phiếu, thu mẫu từ điện thoại (micro của điện thoại), kiểm mẫu bằng ASR; ảnh, nhận diện, nhật ký và cảm biến của board C | một phiên thu trên điện thoại ra mẫu `accepted` và `rejected` đúng |
| 2 | Giao thu cho nhiều board, việc thu và kết quả xuống board, người dùng của board giữ ở Cài đặt của trang board, thu bằng micro của board trên trang ấy (Thu, Dừng); web trên board S3: cài đặt | chủ board thêm hai người dùng ở Cài đặt của board C, hai người ấy thu xong việc của board trên trang của nó, mẫu qua AFE có `utcMs`; một câu bị đòi thu lại rồi đạt |
| 3 | phiên bản dữ liệu, job `build`, `train`, `ptq`, `pack` qua `worker`, sổ model theo chip | một run `wake` học trên web, int8 cho cả S3 và S31, ảnh model |
| 4 | phát hành và rollout OTA, cả bản `VISION` của `detect` | một bản `MODELS` lên board C qua web, board báo bản mới |
| 5 | thông báo, kiểm toán, màn tài khoản | board offline quá ngưỡng báo đúng người, đúng một lần, tới khi board online lại |
| 6 | chuyển sang máy chủ GPU của công ty, xác thực board qua `api`, TLS, sao lưu | `make web-move-check` qua trên máy chủ; một job học chạy GPU ở đó |

Backlog chi tiết là epic E16 của `docs/TASKS.md`.

### 10.17 Nhật ký theo loại việc và giọng của board

Phần board ở §3.22, lý do ở ADR-0055. Bốn phân hệ của `api`: `commands` giữ các bộ và gửi xuống board; `activities` giữ loại việc, dựng bộ việc, gắn và
đổi việc; `captures` gom lần chụp thành lượt; `voices` giữ giọng. Cả đường đi, mỗi bước một nơi lo và một cách hỏng thấy được:

| Bước | Ai | Trục trặc thì |
|---|---|---|
| Soạn việc: câu gọi, hành động, vật phải thấy | trang Loại việc | vật chọn từ lớp của mọi ảnh thị giác đã phát hành, kèm số board chưa nhận ra vật ấy, nên soạn trước được bộ việc cho model mới (§10.10); không gõ tay; hai câu nghe gần giống nhau thì báo lúc gõ |
| Xếp việc vào một bộ | trang Bộ lệnh, bộ loại Việc | bộ chỉ một loại: lệnh hay việc |
| Gửi bộ tới board | hộp Gửi, soát từng board | nói đúng thứ còn thiếu: firmware, model nhận vật, thẻ, giọng |
| Board nhận, đổi sang nghe bộ ấy | `nhan_task` (§3.22) | từ chối cả bộ, giữ bộ cũ, `ERROR` hiện ngay trên web |
| Board báo bản đang giữ | `heartbeat` | web ghi "chờ board nhận" tới khi số bản khớp |
| Làm việc, chụp, chấm theo luật | `svc_journal`, `svc_vision` | câu báo lỗi; quá `skipAfter` lần thì cho bỏ qua |
| Lượt về web | `captures` | tới lộn thứ tự hay gửi bù vẫn thành một ô; nhầm việc thì đổi việc |

**Bộ.** Một `CommandSet` thuộc một loại: `COMMANDS` là các lệnh làm ngay (§10.6), `ACTIVITIES` là tới 12 loại việc, không trộn, không đổi loại về sau (chủ
repo 17/12: "1 lúc 1 cái thôi"). Mỗi board dùng một bộ; gửi bộ khác là thay hẳn. Vì thế mọi thứ đã có của bộ lệnh dùng được cho việc: mặc định của một dự án,
gửi nhiều board một lúc, board chưa có bản mới, và câu để giao thu, gồm câu gọi của từng việc và các cách nói trong lượt (`words`, §10.7). Hệ mới
có sẵn bộ "Nhật ký" với "Việc khác".

Bộ `ACTIVITIES` nào cũng có "Việc khác" (`other.key` của `journal.yaml`), vì nút của board mở chính việc ấy (§3.22, chủ repo 20/12). `api` tự thêm nó khi
tạo hay sửa một bộ, kể cả khi không chọn việc nào; web hiện nó đã chọn sẵn và không bỏ được. Nó tính vào 12 việc của bộ.

**Loại việc.** Trang Loại việc (`ADMIN`, `ENGINEER`) liệt kê, thêm, sửa, xoá. Một loại việc có tên, câu gọi, danh sách hành động thêm bớt và đổi thứ tự được
(chủ repo 17/12: "note việc và note hành động cho việc đấy"), và các bộ có nó. Chụp ảnh có các vật phải thấy (một vật bất kỳ trong đó là đủ, để trống là ảnh
gì cũng được), các lỗi được chấm (tối, chói, chưa rõ nét, quá xa, cắt mép), số lần chưa đạt trước khi cho bỏ qua, và hai câu máy nói: lời mời, và lời báo
chưa thấy vật. Ghi chú có lời mời.
- Vật để chọn là tên lớp của các ảnh thị giác đang nằm trên board có camera (`release-image` đọc từ header), kèm nhãn tiếng Việt của `DetectLabel`. Vật nào
  có board không nhận ra thì ghi rõ tên board ấy bằng màu lỗi.
- `key` sinh từ tên, không đổi về sau: nó là mã câu gọi trên board và mã việc trong bản ghi. Trùng tên, trùng mã hay trùng câu gọi với việc khác thì từ chối.
- Các câu máy nói dựng từ khuôn của `journal.yaml` theo câu gọi và vật: vào việc, mời chụp, chưa thấy vật, mời ghi chú, đã ghi xong. Câu nào người ta viết
  lại thì dùng câu ấy; không viết thì tên vật đổi là câu đổi theo. Chín câu chung (ảnh đạt, năm lỗi ảnh, cách bỏ qua, đã dừng, chưa xong) sửa ở trang Giọng.
  Câu nào cũng được đưa về chữ chuẩn trước khi lưu: NFC, một dấu cách, viết hoa đầu câu, dấu câu sát chữ trước và cách chữ sau, hết bằng dấu chấm, hỏi
  hay than. Câu chỉ gồm chữ và `, . ? !`; số viết bằng chữ, vì máy nghe lại so từng chữ.
- Xoá một loại việc không xoá nhật ký: lượt cũ giữ tên và luật của lúc ấy. "Việc khác" không xoá được và không rời bộ nào (`ACTIVITY_BUILT_IN`); tên, câu
  gọi, hành động và câu nói của nó vẫn sửa được.

**Gửi xuống board: một lần, cả bộ, đủ giọng** (chủ repo 17/12: "phải đợi giọng chứ nếu k board nói chim gì, gửi trong 1 lượt"). Thêm, sửa, xoá một
lệnh hay một việc chỉ đổi bộ trên máy chủ; board đổi khi người bấm gửi, và đổi cả bộ một lúc, không lúc nào nửa cũ nửa mới hay thiếu giọng:

| Bước | Ai | Web ghi ở board ấy |
|---|---|---|
| Bấm gửi mà còn câu chưa có giọng | `api` giữ lần gửi (`Device.setQueuedAt`), container đọc nốt; câu cuối xong thì tự gửi | Chờ đọc giọng |
| Bộ đủ giọng: đăng retained lên `down/commands`, `down/activities` | `api` | Đã gửi; board offline thì nhận khi nối lại |
| Board tải các câu còn thiếu về thẻ, vẫn chạy bộ cũ | `svc_voice`, `nhan_task` (§3.22) | Đang tải giọng 12/33 (`heartbeat.clips`) |
| Đủ câu cuối: đổi sang bộ mới trong một nhịp, ghi flash, xoá giọng không còn dùng | `nhan_task` | Đang dùng |

- Câu đọc ba lần không được (`FAILED`) giữ lần gửi lại: web chỉ đúng câu ấy để sửa chữ, sửa xong đọc được thì lần gửi tự đi. Gửi bộ khác cho board thì
  lần gửi đang giữ bị thay. Hệ không cấu hình máy đọc giọng (`VOICE_WORKER_TOKEN` trống) thì gửi ngay, và board bíp.
- Câu đọc lại (Đọc lại ở trang Giọng) có bản mới thì `api` tự gửi lại cho đúng các board đang có bản mới nhất của bộ; board chưa có bản mới thì chờ người
  bấm.
- Trạng thái một board với bộ của nó: **chưa có bản mới** (bộ đã sửa sau lần gửi), **chờ đọc giọng**, **đã gửi** (số bản trong `heartbeat` chưa khớp),
  **đang dùng**, hay **từ chối** kèm lý do.

Hộp Gửi mở từ một bộ thì chọn board, mở từ một hay nhiều board thì chọn bộ; cả hai soát trước khi bấm (`POST /command-sets/:id/check`), mỗi board một dòng
nói nó đang dùng bộ nào và gửi xong sẽ ra sao. Board không nhận được thì mờ kèm lý do ngay lúc mở hộp, không phải tick rồi mới biết; board đã có bản mới
nhất thì nói thế; chọn sẵn board đang dùng bộ mà còn bản cũ. Bấm gửi xong hộp ở lại, mỗi board hiện đang ở bước nào của bảng trên cho tới Đang dùng.

| Soát | Thiếu thì |
|---|---|
| Firmware có tính năng `activities` | không gửi được cho board ấy (`FEATURE_MISSING`), dẫn tới cập nhật firmware |
| Mỗi ảnh đòi vật còn ít nhất một vật model của board nhận ra | không gửi được cho board ấy (`SET_LACKS_OBJECTS`, §3.22); nói ảnh của việc nào trống vật, kèm bản model nhận ra đủ nếu đã phát hành |
| Model nhận ra mọi vật của bộ | vẫn gửi được; ghi tên vật model chưa nhận ra, ảnh đòi chúng vẫn đạt nhờ vật khác của nó |
| Có thẻ nhớ (`heartbeat.sd`) | vẫn gửi được; board chỉ bíp và không ghi được lời |
| Giọng của bộ đã đọc xong | vẫn bấm được; lần gửi chờ tới khi đủ giọng |

`api` dựng `activity_set` từ các việc của bộ rồi đăng retained, ghi `ActivitySend`, nhớ ở `Device` số bản, lúc gửi và dấu của bộ; gửi bộ lệnh thì xoá các việc
trên board bằng một `activity_set` rỗng. Trang một loại việc vừa lưu mà có board đang dùng nó thì hiện ngay số board ấy và nút gửi bản mới. Trang một board có
thẻ Board đang nghe: bộ đang dùng và bước của lần gửi, các câu gọi, vật model không biết, và bắt đầu một việc từ web (`START_ACTIVITY`).

**Lượt làm việc.** Bản ghi có khối `entry` thì `captures` tìm hay tạo `JournalEntry` của khoá ấy trong cùng giao dịch, lấy tên và luật từ `ActivitySend` của
`version`; các lần chụp tới theo thứ tự nào cũng được, kể cả bản gửi bù. `end` của một lần chụp đóng lượt. Hành động không có ảnh đạt hay không có lời ghi
chú trong lượt đã đóng là còn thiếu, và web ghi thế. Bản ghi đóng lượt không ảnh không tiếng thì chỉ đổi trạng thái của lượt, không thành một `Capture`. Ảnh
trong lượt không bao giờ mở thông báo `CAPTURE_RETAKE`: board đã nói với người chụp.

**Trên web, một lượt là một ô của Mọi lần chụp** (chủ repo 17/12: "mọi lần chụp có lọc r kia mà để cái đó thôi"), không có trang riêng. Ô lấy ảnh đạt cuối
cùng của lượt, chưa ảnh nào đạt thì ảnh cuối, không có ảnh thì lời ghi chú; mang tên việc, chữ ghi chú, và cái còn thiếu (Thiếu ảnh, Thiếu ghi chú, hay
Đang làm trong 15 phút đầu của lượt chưa đóng). Lời ghi chú của lượt đi với mọi ảnh của nó, như ghi chú của "ghi nhật ký". Khung xem thêm từng hành động đã
làm hay còn thiếu, các lần chụp của lượt để xem từng lần, và **Đổi việc** khi board nghe nhầm tên: ảnh và ghi chú giữ nguyên, xếp lại vào hành động của
việc đúng theo vật nhìn thấy, mọi vai, `USER` với lượt của mình. Tìm theo tên việc, chữ ghi chú cũng ra lượt. Số đếm của bộ lọc đếm ô. Xoá một ô là xoá cả
lượt. Luật chọn ảnh đại diện là một câu SQL trong `captures`, nên lượt đủ ảnh hay đổi ảnh đại diện không cần cột nào giữ đồng bộ.

**Gắn việc.** Ảnh chụp ngoài lượt (nút, "chụp ảnh", "ghi nhật ký") chưa có việc: lọc "Chưa gắn việc", chọn nhiều ảnh rồi Gắn việc, mọi vai, `USER` với lần
chụp của mình. Mỗi lần chụp gắn tay giữ ô riêng của nó, chỉ thêm tên việc. Khi ảnh có vật mà đúng một loại việc đòi, web gợi ý loại ấy; không bao giờ tự
gắn. Bỏ gắn được; lần chụp của lượt board dẫn thì không, chỉ đổi việc được cả lượt.

**Giọng của board.** Theo `voices` của face attendance, cùng model, cùng giọng nữ, cùng luật; khác ở chỗ việc phải làm là câu, không phải người.

| Nơi | Việc |
|---|---|
| Container `worker/voice/` trên máy có GPU | hỏi `POST /voices/claim`, đọc câu bằng giọng nữ của kiosk, tự kiểm phần nghe được trên sóng âm, nộp WAV hay báo hỏng; rảnh 5 phút thì trả GPU |
| `voices` của `api` | việc phải làm suy ra từ dữ liệu: mọi câu mà các việc nằm trong một bộ, các câu chung và câu đáp của các lệnh cần mà chưa có giọng; nghe lại từng bản nộp bằng service `asr` của hệ (§10.8) trước khi nhận; giữ file ở bucket `voices` của MinIO, sổ ở `VoiceClip` |
| Board | xin từng khúc của câu còn thiếu qua `up/clip_ask`, giữ ở thẻ (§3.22) |

- Một lần nhận việc có mã và hạn 10 phút; nộp phải mang đúng mã ấy, và câu phải còn được cần. Hỏng ba lần thì câu là `FAILED`, chờ người sửa chữ. Câu không
  ai cần nữa, cả ở các bộ việc board đang giữ, thì `sweep` xoá dòng và file ở mỗi lần hỏi việc.
- Giọng là đúng giọng nữ của kiosk (chủ repo 17/12): cùng model, cùng câu mẫu, cùng seed, mọi câu nhân từ câu mẫu ấy. Mỗi lần nhận, container đọc nhiều bản
  với seed khác nhau, bỏ bản không qua phép kiểm trên sóng âm: có ngắt ở mỗi dấu câu trong câu và không ngắt ở chỗ khác, nhịp đọc trong khoảng của giọng
  mẫu, không vỡ tiếng. Các bản còn lại cắt về cùng khoảng lặng đầu và cuối, cùng độ to, để nối hai đoạn nghe như một người nói liền, rồi nộp lần lượt từ
  bản ít lệch nhất so với các bản kia về cao độ, âm sắc và độ dài.
- `api` cho `asr` nghe bản nộp (`/check`, như một mẫu thu) và chỉ nhận khi chữ nghe được đọc lên giống hệt câu ấy trong giọng Bắc, giọng của máy đọc: giọng
  Bắc nói "chai" và "trai" là một tiếng, nên máy nghe viết chữ nào cũng là đọc đúng. Sai thì trả `VOICE_MISHEARD` kèm chữ nghe được và container nộp bản
  kế; không bản nào đúng thì chữ ấy hiện cạnh câu cho người sửa. `asr` đang tắt thì `DEPENDENCY_DOWN`, container chờ rồi nộp lại. Số của các phép kiểm nằm
  ở `voice/speech.yaml`, kết quả đo ở `docs/measurements/voice.md`.
- WAV 16 kHz, 16 bit, một kênh, tối đa 256 KiB; sai khuôn thì `VOICE_CLIP_INVALID`.
- **Thêm, sửa, xoá giọng** (chủ repo 17/12: "thêm xóa sửa voice ở trên server và dưới board"). Giọng là tab của mục Lệnh và giọng (§10.12), cạnh Bộ lệnh: Bộ lệnh là
  câu máy nghe, Giọng là câu máy nói. Mỗi câu sửa chữ được ngay ở đó, ở trang việc hay trang bộ lệnh của nó; **Đọc lại** lấy bản khác khi chữ đúng mà nghe
  chưa ưng (seed khác hẳn các lần trước, bản cũ dùng tới khi có bản mới), và **Về câu gốc** xoá câu tự viết. Thêm hay xoá một việc, một ảnh, một vật thì các
  câu của nó tự thêm, tự mất. Board đổi theo khi bộ được gửi lại, cả bộ một lần: tải câu mới, đổi, rồi xoá file không câu nào cần (§3.22).
- **Câu đáp của lệnh** đi cùng đường: mỗi lệnh có thể có một câu máy đáp, viết bằng chữ ở trang Bộ lệnh ("Đã bật đèn."). Bộ lệnh gửi xuống mang mã câu
  bên cạnh mỗi lệnh; board hiểu lệnh nào có câu trên thẻ thì đọc câu ấy thay hai tiếng bíp, chưa có thì bíp như cũ.
- `voices` trả khúc cho board đã nhận (`ACTIVE`), chỉ câu nằm trong bộ việc hay bộ lệnh gửi cho chính board ấy. File mất khỏi MinIO thì câu về `PENDING`.
- `VOICE_WORKER_TOKEN` so bằng băm trong thời gian không đổi; để trống thì phân hệ tắt và câu mới nằm chờ. Web hiện câu đang chờ, đang đọc, đã có (nghe thử
  qua URL ký), hay không đọc được, và báo khi máy đọc giọng đang tắt.

### 10.18 Đăng ký giọng trên trang board, người nói của lời ghi chú

Chủ repo 18/12: người dùng của board đăng ký giọng ngay trên trang của board, đọc các lệnh rồi một đoạn văn dài; mọi bản thu lên
máy chủ; máy chủ dùng dấu giọng của đoạn văn để biết ai nói mỗi lời ghi chú của Nhật ký, chạy cạnh ASR. Mỗi người vì thế có hai dấu
giọng, ở hai không gian khác nhau, không so được với nhau:

| Dấu giọng | Tính ở đâu, từ gì | Dùng làm gì, nằm ở đâu |
|---|---|---|
| chip | board, mạng `speaker` của ảnh model (ReDimNet2 b0 hay b3, §3.17), từ `enrol_commands` (10) lệnh board giữ lúc người ấy đọc | board chặn lệnh của người lạ (§3.17); NVS của từng board |
| máy chủ | service `speaker` (`worker/speaker/`), bộ trích ghim ở `speaker_service` (ReDimNet M, chủ repo chọn tạm 18/12), từ ba đoạn văn | gọi tên người nói của mỗi lời ghi chú (dưới); bảng `Voiceprint`, một bản cho mọi board của người ấy |

**Trên trang của board.** Cài đặt › Người dùng, bấm một người: tấm sửa có dòng **Giọng** với trạng thái và nút **Đăng ký giọng**
(đã có thì **Đăng ký lại**). Nó nằm sau mật khẩu cài đặt vì dấu giọng chip quyết ai ra lệnh được: người cầm trang mà không có mật
khẩu không đăng ký giọng mình vào tên người khác. Trạng thái là một trong bốn: Đã đăng ký (cả hai dấu giọng), Đã đăng ký trên board
(máy chủ chưa có: đang tính, hay board không gửi được tiếng), Board chưa có giọng (máy chủ có, board thì chưa, như sau khi đổi ảnh
`speaker`), Chưa đăng ký. Đăng ký là một trang con ba bước:

1. **Chuẩn bị.** Một câu: đứng cách board khoảng 1 m, chỗ yên, đọc giọng thường, chừng ba phút. Bấm **Bắt đầu**: trang gửi
   `web_action` `ENROL` kèm mã người, board hỏi máy chủ bằng `recorder_ask` `ENROL`. Board chưa nối máy chủ thì trang báo
   `PERSON_OFFLINE` như khi thêm người. Máy chủ trả `recorder_answer` `OPENED` rồi gửi lại `sample_plan` mang phần đăng ký của người
   ấy (dưới); `NOT_FOUND`, `NO_OWNER` như thêm người, `REFUSED` khi người ấy hết phiếu `SPEAKER_ID`. Không lời trả lời nào trong 15 s
   thì trang báo và cho thử lại.
2. **Đọc lệnh.** Trang gửi `ENROL_START`: board mở lần đăng ký trên chip cho người ấy (`q_spk`, §3.17). Mỗi câu là từ đánh thức rồi
   lệnh, "Vừng ơi, chụp ảnh", như lúc dùng thật (ADR-0059). Trang chạy lần lượt các ô lệnh của phần đăng ký, không cần bấm: hiện câu,
   gửi `RECORD`, board kêu hai tiếng rồi thu như mọi ô.
   Lúc chip đang đăng ký, `nhan_task` đưa mỗi hop vừa vào bản thu vừa vào bộ nghe (§3.19, §5.2), nên một lần đọc vừa thành mẫu gửi máy
   chủ vừa thành một lệnh chip giữ. Chip giữ lệnh thì `svc_web` dừng ô ấy ngay; không giữ thì ô dừng ở `seconds` hay khi người đọc
   bấm Dừng thu, và trang sang câu kế. Hết ô mà chip chưa đủ `enrol_commands` lệnh thì trang mời nói tiếp các câu trong danh sách,
   không thu, tới khi đủ. Lần đăng ký chip hết hạn (`CONFIG_SVC_LISTEN_ENROL_WINDOW_S`) trước khi đủ thì trang nói vậy và có nút
   **Đọc lại phần lệnh**: một `ENROL_START` mới bắt đầu lại từ lệnh đầu. Board không có mạng `speaker` thì bước này chỉ thu, và trang
   nói board này không kiểm giọng lệnh.
3. **Đọc đoạn văn.** Ba ô, mỗi ô một đoạn văn máy chủ giữ, tối đa `passage_seconds` (30 s): bấm **Thu**, đọc, bấm **Dừng thu**,
   như Thu mẫu. Xong thì trang về tấm của người ấy với trạng thái mới.

Chỉ bước 1 cần máy chủ. Mất mạng tới máy chủ giữa chừng không dừng việc: phần đăng ký đã nằm trong `sample_plan` board giữ, ô thu
vào thẻ rồi đi khi có mạng lại (§3.19), chip đăng ký tại chỗ, và trang nói mẫu đã lưu trên thẻ. Rời trang con giữa chừng theo đoạn
**Rời giữa chừng** dưới. Board không thu
được (không thẻ hay không camera, như S31 hiện nay; tính năng `samples` của §10.6): máy chủ vẫn mở phần đăng ký với các ô lệnh để
trang có chữ của lệnh, nhưng không mở ô đoạn văn; trang thấy `records` tắt nên chạy bước 2 như đọc tự do, bỏ bước 3, và nói máy chủ
chưa có giọng vì board chưa gửi được tiếng.

**Rời giữa chừng** (chủ repo 18/12: "10 lệnh và 3 đoạn văn đang là 1 luồng liên tục và thoát web giữa chừng thì sao"). Mười lệnh
là một khối, ba đoạn văn thì từng đoạn: chip chỉ làm mẫu giọng khi giữ đủ `enrol_commands` lệnh trong một lần, còn mỗi đoạn văn là
một mẫu máy chủ giữ riêng. **Huỷ** hay quay lại gửi `ENROL_CANCEL`; đóng tab hay mất trang thì lần chip tự hết hạn sau
`CONFIG_SVC_LISTEN_ENROL_WINDOW_S`. Cả hai bỏ các lệnh chip đang giữ dở, mẫu giọng chip cũ còn nguyên, mẫu đã thu vẫn ở máy chủ.
Vào lại và bấm **Bắt đầu**:
- dở ở bước 2: máy chủ mở phần mới, đọc lại đủ mười lệnh, có thu; mẫu lệnh của lần dở vẫn là mẫu học;
- dở ở bước 3: máy chủ trả lại phần cũ, chỉ còn các đoạn chưa thu; chip đã có mẫu giọng của người ấy nên trang không mở lần chip mà
  đi thẳng tới đoạn đang dở.

Trang chọn đường khi `sample_plan` đã mang phần đăng ký của người ấy: còn ô lệnh thì gửi `ENROL_START`; hết ô lệnh mà chip có mẫu
giọng của người ấy thì sang bước 3; hết ô lệnh mà chip chưa có (chip mất mẫu sau khi máy chủ đủ ô) thì vẫn gửi `ENROL_START` và mời
nói tự do như cuối bước 2.

**Phần đăng ký trong `sample_plan`.** `enrol` mang người (thứ tự trong `people`). Mỗi ô của nó trong `items` mang `enrol`
(`COMMAND` hay `PASSAGE`), `part` (thứ tự câu hay đoạn, từ 1) và `seconds` của riêng ô; ô lệnh mang cả câu phải nói, từ đánh thức
rồi lệnh.
Chữ của đoạn văn nằm trên thẻ của board, không trong `sample_plan`: chuỗi tiếng Việt của hợp đồng chiếm 4 byte mỗi ký tự trong C,
nên ba đoạn trong `sample_plan` thêm chừng 5 KB PSRAM cho mỗi bản chép board giữ. `people` mang thêm `voiceprint`: người ấy có dấu giọng máy chủ của model đang chạy.
Một board có một phần đăng ký mở mỗi lúc. `web_state` mang `enrol` của board: có mạng `speaker` không, có thu được ô không
(`records`), những người có mẫu giọng chip, và lần đăng ký chip đang chạy hay vừa xong (mã người, số lệnh đã giữ trên số cần,
`LISTENING`, `DONE` hay `ENDED`), từ danh sách người nói `xac_task` báo (§3.17).

**Máy chủ mở phần đăng ký** (`api`, khi `recorder_ask` `ENROL` tới):
- Người ấy phải đang trong danh sách người dùng của board và còn phiếu `SPEAKER_ID`; board có chủ.
- Một `RecordingSession` mục đích `ENROL`. Câu lệnh là `enrol_commands` (10) lệnh của bộ board đang dùng, theo thứ tự trong bộ, lệnh
  thường trước câu gọi việc, thiếu thì quay vòng. Câu phải nói là `ENROL_WAKE` rồi lệnh; `ENROL_WAKE` sinh từ `word` của dòng `wake` ở
  khoá model, nên đổi từ đánh thức là đổi luôn câu đăng ký. Ba đoạn là các `Phrase` loại `PASSAGE` đang dùng (dưới). Mỗi ô kiểu `NORMAL`, lần
  1; ô lệnh dài `SAMPLE_MAX_SECONDS`, ô đoạn `passage_seconds` của `contracts/enrol/vi.json`.
- Mở phần mới đóng phần đăng ký đang mở của board; mẫu đã thu vẫn giữ. Người ấy còn phần dở ở board này mà mọi ô lệnh đã có mẫu thì
  trả lại đúng phần ấy; dở giữa các ô lệnh thì đóng nó và mở phần mới (**Rời giữa chừng**).
- Mẫu tới đi đúng đường mẫu của board (§10.7, §10.8): kiểm bằng `asr`, ô có mẫu `REJECTED` phải thu lại. Mẫu lệnh là mẫu `COMMAND`
  của lệnh ấy, chữ để kiểm, để căn từ và để học là cả câu đã nói, từ đánh thức rồi lệnh; nó vào được tập học theo phiếu của người ấy. Mẫu đoạn văn chỉ bị `REJECTED` khi máy không nghe ra lời (`NOTHING_HEARD`),
  còn lại `ACCEPTED` kèm CER: dấu giọng cần tiếng của đúng người, không cần đọc đúng từng chữ, và board chạy firmware cũ có thể
  hiện đoạn khác bản của `api`.

**Đoạn văn: máy chủ giữ, board giữ trên thẻ** (chủ repo 18/12: "lưu ở thẻ rồi đổi được ở server, khỏi cần nạp firmware").
- Ba đoạn là các `Phrase` loại `PASSAGE` đang dùng. `api` dựng chúng lần đầu từ `contracts/enrol/vi.json`; `ADMIN`, `ENGINEER`
  sửa ở Thu mẫu › Câu cần thu (khối Đoạn văn đăng ký giọng, ba ô chữ). Sửa thì câu cũ tắt và giữ mẫu, như câu lệnh (§10.7).
- `api` gửi `down/enrol` (retained, `enrol_text`: `version` là giờ Unix lúc sửa, các đoạn theo thứ tự) tới mọi board đã nhận
  mỗi khi đoạn đổi, và lại mỗi khi một board báo `ONLINE`, vì broker có thể đã quên bản retained.
- Board có thẻ: `net_mqtt` kiểm tin theo schema rồi chuyển nguyên văn sang `svc_voice` qua `q_enrol`; `svc_voice` ghi nó thành
  `card_file` của `contracts/enrol/vi.json` trên thẻ, mỗi lần tin tới. Trang đọc ở `GET /api/enrol` của board, `svc_web` đọc thẻ
  và trả nguyên văn. Board không thẻ bỏ tin, và cũng không có bước 3.
- Đổi đoạn giữa lúc có người đang đăng ký thì mẫu của họ mang câu cũ; dấu giọng không vì thế mà sai, vì mẫu đoạn văn chỉ cần
  tiếng (trên).

**Dấu giọng máy chủ.** Khi mọi ô đoạn văn của một phần đăng ký có mẫu không `REJECTED`, `api` xếp việc `voiceprint` vào hàng
`transcribe`: mỗi mẫu đoạn văn qua `POST /embed` của service `speaker` ra một embedding đơn vị; dấu giọng là tổng các embedding ấy chuẩn hoá về
độ dài 1, đúng phép của chip (§3.17). Nó vào `Voiceprint` (người, model), thay bản cũ của cùng model, rồi các lời ghi chú của mọi
board có người ấy được chấm lại (dưới). Mẫu lệnh không vào dấu giọng máy chủ: mỗi câu chỉ chừng một giây lời.

**Người nói của lời ghi chú.** Việc nghe một lời ghi chú (§10.8) gửi WAV cho `/transcribe` của `asr` và `/embed` của `speaker` cùng
lúc. Embedding vào
`NoteSpeaker` (lần chụp, model). Ứng viên là người dùng của board lúc chấm, còn phiếu `SPEAKER_ID`, có dấu giọng của cùng model;
người có cosine cao nhất được gọi tên khi cosine từ `NOTE_SPEAKER_MIN_SCORE` của `api` trở lên, không thì lời ghi chú là **Không
rõ** người nói. Mỗi lời ghi chú chỉ so với người của chính board ghi nó, không so với người của board khác: càng nhiều người để so,
giọng người lạ càng dễ trùng nhầm một ai, và lời của nhà này không bao giờ mang tên người nhà khác. Ngưỡng là 0,6: trên mọi người lạ
và xa dưới mọi người đúng khi lời ghi chú dài so với dấu giọng ba đoạn văn trên tiếng sạch (`measurements/speaker.md` §8.3); đo lại
trên lời ghi chú qua board khi có người đăng ký 🔬. Một người của board có dấu giọng mới thì `api`
chấm lại các lời ghi chú của board ấy đang Không rõ hay đang mang tên người ấy, chỉ bằng tích vô hướng trên embedding đã giữ, không
chạy lại mạng. Người rời board không làm chấm lại: lời họ nói lúc còn ở board giữ tên họ.

**Model của đường máy chủ đổi được** (chủ repo 18/12: chọn tạm M, model bàn sau). Bộ trích ghim ở mục `speaker_service` của
`ml/configs/common/tts.yaml`: tên bộ trích của `ml/configs/scenes/speaker.yaml`. `make speaker-onnx` xuất nó
(`ml/spk_ref/redimnet/export.py`) vào kho dữ liệu, và chỉ ghi khi embedding của bản ONNX khớp torch tới `min_cosine` trên tiếng VIVOS
`test`. Tên model là tên bộ trích cộng 8 ký tự đầu sha256 của checkpoint; `speaker` trả nó cùng mỗi embedding. Đổi bộ trích là đổi tên ấy: lượt quét của hàng `transcribe` tính lại dấu giọng của mọi người từ mẫu đoạn
văn đã giữ, tính lại embedding của mọi lời ghi chú, rồi chấm lại; không ai phải đọc lại. Bản của model cũ nằm lại, không dùng.

**Người rời board, người quay lại** (chủ repo 18/12):
- Xoá một người ở trang board: board xoá mẫu giọng chip của người ấy, vì danh sách người nói gửi xuống không còn họ (§10.6). Máy chủ
  giữ nguyên người ấy, mẫu, dấu giọng máy chủ và tên trên lời ghi chú cũ; hệ web ghi người ấy **đã thôi dùng board** từ ngày ấy
  (`DeviceRecorder.removedAt`). Đổi chủ làm thế với cả danh sách (§10.7).
- Thêm lại đúng người ấy về sau là **một người mới**, mã mới, đăng ký giọng lại từ đầu. Người mới nối về người cũ
  (`Speaker.formerId`), để phép tách theo người nói (§1.3, §10.9) đặt mọi mã của một người vào cùng một vai.
- Sửa tên, giới, vùng giữ cả hai dấu giọng.
- Xoá giọng (`ADMIN`, §10.14) và rút phiếu `SPEAKER_ID` xoá mọi `Voiceprint` của người ấy và bỏ tên họ khỏi mọi lời ghi chú.

**Hệ web.** Nhật ký: mỗi lời ghi chú có dòng **Người nói** (tên, hay Không rõ) ở khung xem và ở ô của lượt. Người thu: hộp một
người có **Dấu giọng** (có hay chưa, model, bao nhiêu giây lời, ngày; board nào giữ mẫu giọng chip của họ) và các board họ đã dùng,
board đã thôi dùng kèm ngày. Thẻ Người thu trên board này: mỗi người hai dấu (board, máy chủ); người đã thôi dùng board nằm ở một
dòng gập cuối thẻ.

**Service `speaker`** (`worker/speaker/`, chủ repo 18/12: tách khỏi `asr`, cùng khuôn với `asr` và `align`). `POST /embed`: WAV 16 kHz
một kênh vào, `model`, `dims` và `vector` đơn vị ra; ONNX Runtime trên CPU; `GET /health`. Container riêng nên nghe và trích chạy song
song, và đổi bộ trích không đụng tới phần nghe. Bộ trích nằm sẵn trong ảnh, `make speech-up` đưa vào cùng `asr` và `align`, không
tải gì lúc chạy; nó chỉ ở mạng `speech`, như `asr`.

---

## Nguồn tham khảo

**Nền tảng Espressif**: [ESP-SR](https://github.com/espressif/esp-sr) · [Audio Front-end của ESP-SR cho ESP32-S3](https://docs.espressif.com/projects/esp-sr/en/latest/esp32s3/audio_front_end/README.html) · [esp-dl](https://github.com/espressif/esp-dl) · [dl_fft](https://github.com/espressif/esp-dl/tree/master/esp-dl/tools/dl_fft) · [esp-dsp](https://github.com/espressif/esp-dsp) · [I2S trên ESP32-S3](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/api-reference/peripherals/i2s.html) · [Bảng phân vùng](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/api-guides/partition-tables.html)

**Khử vọng**: Soo, Pang — *Multidelay block frequency domain adaptive filter*, IEEE Trans. ASSP, 1990 · Valin — *On adjusting the learning rate in frequency domain echo cancellation with double-talk*, IEEE TASLP, 2007 · [SpeexDSP](https://github.com/xiph/speexdsp) (bản MDF tham chiếu, BSD)

**Không gian**: Knapp, Carter — *The generalized correlation method for estimation of time delay*, IEEE Trans. ASSP, 1976 · Hoshuyama, Sugiyama, Hirano — *A robust adaptive beamformer for microphone arrays with a blocking matrix using constrained adaptive filters*, IEEE Trans. SP, 1999 · Ono — *Stable and fast update rules for independent vector analysis based on auxiliary function technique*, WASPAA 2011 · Ono — *Fast stereo independent vector analysis and its implementation on mobile phone*, IWAENC 2012 · Taniguchi và cộng sự — *An auxiliary-function approach to online independent vector analysis for real-time blind source separation*, HSCMA 2014 · Araki và cộng sự — *The fundamental limitation of frequency domain blind source separation for convolutive mixtures of speech*, IEEE TSAP, 2003 · [pyroomacoustics](https://github.com/LCAV/pyroomacoustics)

**Dìm nhiễu**: Cohen, Berdugo — *Speech enhancement for non-stationary noise environments*, Signal Processing, 2001 · Cohen — *Noise spectrum estimation in adverse environments: improved minima controlled recursive averaging*, IEEE TSAP, 2003 · Valin — *A hybrid DSP/deep learning approach to real-time full-band speech enhancement*, 2018 · [RNNoise](https://github.com/xiph/rnnoise) · Xia và cộng sự — *Weighted speech distortion losses for neural-network-based real-time speech enhancement* (NSNet), ICASSP 2020 · Braun, Tashev — *Data augmentation and loss normalization for deep noise suppression* (NSNet2), SPECOM 2020 · Reddy, Gopal, Cutler — *DNSMOS P.835: A non-intrusive perceptual objective speech quality metric to evaluate noise suppressors*, ICASSP 2022 · [DNS Challenge](https://github.com/microsoft/DNS-Challenge) · [WebRTC audio processing](https://webrtc.googlesource.com/src/+/refs/heads/main/modules/audio_processing/)

**Nhận dạng và tổng hợp**: Graves và cộng sự — *Connectionist temporal classification*, ICML 2006 · Zhang, Suda, Lai,
Chandra — *Hello Edge: Keyword spotting on microcontrollers*, arXiv:1711.07128, 2017 · [sanoTTS](https://arxiv.org/abs/2608.21378) — mốc TTS chưng cất trên ESP32-S3

**Dữ liệu**: [Common Voice](https://commonvoice.mozilla.org) · [VIVOS](https://ailab.hcmus.edu.vn/vivos) · [MUSAN](https://www.openslr.org/17/) · [OpenSLR 28](https://www.openslr.org/28/)
