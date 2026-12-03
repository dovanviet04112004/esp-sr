# Huấn luyện esp-sr trên CadPro ML: hướng triển khai

Cập nhật 03/12/2026. Dự án âm thanh **ESP_SR** trên CadPro ML, repo `vanviet/esp-sr` trên Gitea. Luật chi tiết cho mọi lệnh
chạy trên máy chủ nằm ở KẾ HOẠCH §4.4.2; việc theo dõi ở task E4-T9.

## Hướng làm

```
máy phát triển ── git push ───────────────► Gitea vanviet/esp-sr ── webhook, đồng bộ ──► bản sao repo
máy phát triển ── make server-data SEND=1 ─────────────┐
board ── MQTT theo khúc ──► host/ (dịch vụ board) ─────┼──► API Kho âm thanh ──► /data/ext/esp-sr/data
người dùng web ── tải WAV lên ─────────────────────────┘
                                           job: make <lệnh> ở commit đã chọn, trên máy GPU
                                             → /data/ext/esp-sr/artifacts: model, int8, .espdl, ảnh model
board ◄── down/ota (MQTT), tải ảnh model qua HTTP ── host/ ◄── API: tải kết quả
```

- **Một cổng vào, một cổng ra.** Mọi file âm thanh vào máy chủ qua API của Kho âm thanh: máy phát triển gọi thẳng, board
  gửi qua MQTT để `host/` gọi thay, người dùng tải lên trên web. Mọi model ra từ `artifacts` qua API và tới board bằng
  OTA. Không cần tài khoản SSH hay thư mục chia sẻ.
- **Repo tự quyết lệnh chạy.** Nền tảng chỉ chạy lệnh `make` của repo ở một commit được chọn, và đọc danh mục lệnh từ
  chính commit ấy (`ml/configs/common/server_goals.json`). Thêm lệnh, đổi config, gửi dữ liệu, chạy job, lấy kết quả đều
  làm từ phía repo. Nền tảng chỉ cần người khi máy GPU, ổ đĩa hay chính nền tảng hỏng.
- **Chuỗi trên máy chủ:** dựng đặc trưng qua mô phỏng board và AFE → học → lượng tử int8 → chấm → xuất `.espdl`, cho cả
  ESP32-S3 lẫn ESP32-S31. Học float dùng chung; lượng tử chạy riêng cho mỗi chip (`SRPIPE_CHIP=esp32s31` cho S31).
- **Đầu vào** chỉ là file âm thanh có sẵn: kho tải về, bản thu qua board, clip TTS đã sinh, mẫu người dùng.
- **Vẫn làm ở máy phát triển:** việc cần board hay ESP-IDF (nạp, đo trên chip), tổng hợp TTS, và commit kết quả `deploy`.

## Trạng thái

| Phía | Trạng thái |
|---|---|
| Repo | Các lệnh ML chạy không cần board, không cần mạng, nhận tham số qua biến make. `make server-data` liệt kê dữ liệu cần gửi (khoảng 95 GiB); hiện gửi bằng rsync, chuyển sang API khi nền tảng có. `server_goals.json` làm khi có khuôn `esp-sr.json`. |
| Nền tảng | Chưa chạy được job nào: chưa đồng bộ repo, máy GPU `ai-audio` chưa trực tuyến. Kho âm thanh (P8-10) đang "sắp có". Danh mục lệnh còn nằm ở repo nền tảng. |
| Board | Đã có OTA ảnh model (KẾ HOẠCH §7.6), bộ lệnh đổi bằng chữ qua `down/commands`, và gửi lời ghi chú `.WAV` theo khúc qua MQTT, giữ trên thẻ tới khi có `down/ack` (KẾ HOẠCH §3.19). Chưa có web thu mẫu. |

## Cần phía nền tảng, làm một lần

**Để chạy job đầu tiên:**

1. Đặt token đọc Gitea vào `PIPELINE_ESP_SR_TOKEN` trên máy chủ chính, rồi đồng bộ repo. Thêm webhook của Gitea để mỗi
   lần push là tự đồng bộ. Token gửi riêng, không ghi vào tài liệu hay repo.
2. Bật máy GPU `ai-audio`.
3. **API của Kho âm thanh** (P8-10), thay cho tài khoản SSH:
   - Xác thực bằng token theo dự án. Token phát triển đọc và ghi được `data/`, `artifacts/`. Token của `host/` chỉ ghi
     được thư mục mẫu của board và đọc được `artifacts/`.
   - **Liệt kê:** đường dẫn, cỡ, sha256 của các file dưới một thư mục, để bên gửi chỉ gửi phần còn thiếu.
   - **Tải lên** theo đường dẫn tương đối, theo từng khúc; đứt mạng thì gửi tiếp. Kiểm sha256 xong mới đưa file vào chỗ,
     nên job không bao giờ đọc phải file dở. File đã có không bị ghi đè bằng nội dung khác: dữ liệu thô chỉ thêm, không
     sửa. Đường dẫn ra ngoài thư mục dự án bị từ chối.
   - **Tải xuống** file trong `data/` và `artifacts/` theo đường dẫn, kèm sha256.
4. **Đọc danh mục lệnh từ repo:** `ml/configs/common/server_goals.json` ở đúng commit của job, cùng khuôn với
   `ai/pipelines/esp-sr.json` hiện tại. Nhờ gửi khuôn file ấy để repo làm khớp. Ô tham số nhập tự do dạng `TÊN=giá trị`,
   tên chữ hoa; lệnh `make` chạy không qua shell. Danh mục chỉ để hiện lệnh và chặn chạy nhầm: ranh giới an toàn là môi
   trường job, không mạng ngoài, chỉ ghi `data/`, `artifacts/` và thư mục của job.
5. Môi trường theo đúng `ml/uv.lock`, cả bản torch đã khoá thay cho torch của image NVIDIA, để kết quả khớp máy phát
   triển.

**Cho vòng sản phẩm:**

6. API job: tạo job (lệnh, commit, tham số), đọc trạng thái và log, huỷ. `host/` dùng nó để tự chạy chuỗi khi đủ mẫu,
   không cần người bấm.

## Danh mục lệnh

Hai bảng dưới là nội dung ban đầu của `server_goals.json`. Test của repo giữ mọi lệnh trong danh mục có thật ở `Makefile`
và giữ các nhóm "không cho phép" ra ngoài.

| Cho phép | Lệnh | Tham số thường dùng |
|---|---|---|
| Kiểm | `server-data`, `test` | — |
| Dữ liệu | `screen`, `splits`, `wake-noise-split`, `ns-data`, `kws-split` | — |
| Wake | `wake-features`, `wake-train`, `wake-ptq`, `wake-board`, `wake-noise`, `wake-deploy` | `SET`, `RUN`, `ROW`, `TH`, `CALIBRATIONS`, `SRPIPE_CHIP` |
| Command | `ctc-*`, `kws-features`, `kws-train`, `rnnt-ptq`, `command-eval` | `SET`, `RUN`, `ROW`, `RESUME`, `CONTRACT`, `KALDI`, `HOLD`, `CHECK`, `STEPS`, `BUILD`, `TRACK`, `SRPIPE_CHIP` |
| Khử nhiễu | `ns-train`, `ns-resume`, `ns-eval`, `ns-bench`, `ns-smoke`, `ns-gtcrn-deploy`, `ns-ulunas-deploy` | `RUN`, `EPOCH`, `RESUME` |
| Người nói | `speaker-ptq`, `speaker-int16`, `speaker-timing`, `speaker-same-int8`, `speaker-deploy`, `speaker-music`, `speaker-use` | `RUN`, `ROW`, `WORKERS`, `CALIB`, `AGAINST`, `SPEAKER`, `SRPIPE_CHIP` |
| Cao độ | `pitch-import`, `pitch-ptq`, `pitch-rebuild`, `pitch-deploy`, `pitch-timing`, `pitch-same-int8` | `RUN`, `ROW`, `FILES`, `SRPIPE_CHIP` |
| Vật thể | `detect-import`, `detect-ptq`, `detect-eval`, `detect-deploy` | `RUN`, `SPLIT`, `LIMIT`, `SRPIPE_CHIP` |
| Chấm AFE | `eval-vad`, `eval-agc`, `eval-ns`, `eval-doa`, `eval-bss`, `eval-pitch` | — |

| Không cho phép | Lệnh | Vì sao |
|---|---|---|
| Cần board hay ESP-IDF | `fw-*`, `product`, `ai-unit-*`, `ai-probe`, `ai-profile`, `listen-unit`, `bench-*`, `vision-flash` | máy chủ không có board |
| Tổng hợp TTS | `*-synth`, `eval-tts` | cần model TTS, chạy ở máy phát triển |
| Docker | `spans` | bộ căn chạy trong Docker |
| Tải qua mạng | `extract-*`, `speaker-import` | máy chủ không gọi mạng ngoài |
| Làm file để người nghe | `ns-pilot`, `wake-noise-pilot`, `screen-audit` | kết quả để chủ repo nghe ở máy |

`make server-data` hiện gửi dữ liệu cho wake và command `v9`. Nhánh khác (ns, người nói, cao độ, kws, vật thể) cần thêm
split và dữ liệu của nó vào `configs/common/server.yaml` trước khi chạy trên máy chủ.

## Vòng sản phẩm: thu mẫu, học, nạp lại

1. Điện thoại mở trang web do board phát ra. Người dùng chọn câu trong danh sách (bộ lệnh của board và từ đánh thức,
   như "bật đèn", "tắt đèn", "bật quạt", "vừng ơi"), bấm **Thu** rồi **Xong**. Board nhắc đọc to, nhỏ, xa, gần.
2. Board gửi từng đoạn qua MQTT theo khúc có crc32, như lời ghi chú `up/note` (KẾ HOẠCH §3.19). Đoạn nằm trên thẻ tới khi
   có `down/ack`; mất mạng thì board gửi bù sau.
3. `host/` ghép khúc, kiểm đủ, gọi API tải lên kèm bảng kê của từng đoạn (board, câu mẫu, kiểu đọc, phiên, giờ), rồi mới
   gửi `down/ack`. Nhờ bảng kê, kho thành CSDL: lọc được theo câu, theo người, theo board, và cắt split theo người nói.
4. Đủ mẫu thì `host/` tạo job qua API. Lệnh `make` của repo chuyển tiếng thành chữ ngay trên máy chủ, không gọi mạng.
   Đoạn khớp câu mẫu thì nhận; đoạn không khớp thì bỏ, và board mời đọc lại.
5. Chỉnh hay học lại → int8 → `.espdl` → đóng ảnh model. Bước đóng ảnh (`srpipe.export.pack_models`) là Python thuần nên
   chạy được trên máy chủ.
6. `host/` lấy ảnh model qua API, phục vụ nó qua HTTP như `make ota`, rồi gửi `down/ota` loại `MODELS`. App cứu hộ của
   board tải ảnh vào `models_0` và kiểm sha256 (KẾ HOẠCH §7.6).
7. Người dùng thử lại. Board không nhận ra thì đoạn đó lên như bước 2, rồi quay lại bước 4, tới khi đạt.

Nguyên tắc:

- **Thu bằng mic của board**, điện thoại chỉ là giao diện: mẫu đi qua đúng mic và AFE như lúc board chạy thật.
- **Board chỉ nói MQTT.** Board không giữ token của API, nên thêm board không phải cấp khoá mới; token nằm ở `host/`.
- **Lệnh mới là chữ.** Thêm "bật quạt" chỉ cần gửi bộ lệnh mới qua `down/commands`, không học lại. Mẫu người dùng dùng
  để kiểm board đã nhận được câu ấy chưa, để chỉnh ngưỡng, và để góp vào dữ liệu chung cho lượt học sau. Bộ lệnh hiện
  chưa mang ngưỡng riêng cho từng câu; thêm thì phải đổi hợp đồng `command_set`.
- **Học lại theo một người** chỉ làm khi số đo cho thấy chỉnh ngưỡng không đủ: vài chục mẫu của một người dễ làm model
  học thuộc lòng. Hợp nhất với từ đánh thức; cần đo trước khi hứa 🔬.
- **Mỗi ảnh model gửi xuống** mang phiên bản và sha256. `models_0` không giữ bản cũ, nên cập nhật hỏng thì board chạy
  thiếu model ấy tới lần cập nhật sau.
- **Tiếng người dùng** chỉ nằm trên máy chủ công ty (KẾ HOẠCH §1.4 luật 5), không vào git. Mẫu giọng để nhận người nói
  không lên máy chủ huấn luyện.

Việc của repo:

- `server_goals.json` và test của nó (KẾ HOẠCH §4.4.2), khi có khuôn `esp-sr.json`.
- `make server-data SEND=1` gửi qua API thay cho rsync, khi API đã chốt (sửa KẾ HOẠCH §4.4.2 cùng lúc).

Việc phải vào KẾ HOẠCH trước khi viết code:

- Firmware: trang web thu mẫu trên board, topic MQTT cho mẫu (`contracts/mqtt_topics.yaml`).
- `host/`: nhận mẫu, ghi bảng kê, gọi API tải lên và API job, gửi `down/ota`.
- ml: lệnh nhận mẫu (kiểm bằng chuyển tiếng thành chữ, xếp theo người nói), lệnh chỉnh ngưỡng hay học lại, lệnh đóng ảnh
  model cho một board.

## Chạy thử đầu tiên

1. Gửi dữ liệu: `make server-data SEND=1` ở máy phát triển.
2. `make server-data` trên máy chủ: kiểm dữ liệu đã đủ.
3. `make test`: kiểm bản soi gương khớp golden trên CPU của máy chủ.
4. `make wake-features`, rồi một lượt `wake-train` ngắn.
5. `make wake-ptq` cho cả hai chip, so kết quả với máy phát triển.
6. `make wake-deploy`: ra file `.espdl`.
