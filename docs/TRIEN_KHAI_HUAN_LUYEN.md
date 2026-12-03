# Huấn luyện esp-sr trên CadPro ML

| | |
|---|---|
| Ngày | 03/12/2026 |
| Dự án | ESP_SR, dự án âm thanh trên CadPro ML |
| Repo | `vanviet/esp-sr` trên Gitea |
| Liên quan | KẾ HOẠCH §4.4.2 (luật chạy trên máy chủ), §3.19 (gửi tiếng theo khúc), §7.6 (OTA); task E4-T9 |

## 1. Mục đích

Tài liệu mô tả cách repo esp-sr chạy chuỗi huấn luyện trên máy chủ CadPro ML: dữ liệu vào bằng đường nào, job chạy ra
sao, model về board bằng đường nào, và nền tảng cần cung cấp những gì. Luật cho từng lệnh chạy trên máy chủ nằm ở KẾ
HOẠCH §4.4.2.

## 2. Kiến trúc

```
máy phát triển ── git push ───────────────► Gitea vanviet/esp-sr ── webhook, đồng bộ ──► bản sao repo
máy phát triển ── make server-data SEND=1 ─────────────┐
board ── MQTT theo khúc ──► host/ (dịch vụ board) ─────┼──► API Kho âm thanh ──► /data/ext/esp-sr/data
người dùng web ── tải WAV lên ─────────────────────────┘
                                           job: make <lệnh> ở commit đã chọn, trên máy GPU
                                             → /data/ext/esp-sr/artifacts: model, int8, .espdl, ảnh model
board ◄── down/ota (MQTT), tải ảnh model qua HTTP ── host/ ◄── API: tải kết quả
```

| Thành phần | Vai trò |
|---|---|
| Repo `esp-sr` | Code, config, danh mục lệnh `ml/configs/common/server_goals.json`, khoá môi trường `ml/uv.lock` |
| Gitea | Nguồn của repo; webhook báo nền tảng mỗi lần push |
| CadPro ML | Hàng đợi job, máy GPU `ai-audio`, log, huỷ job, API Kho âm thanh, API job |
| Thư mục dữ liệu | `/data/ext/esp-sr/data`, là `SRPIPE_DATA_ROOT` của job |
| Thư mục kết quả | `/data/ext/esp-sr/artifacts`, là `ml/artifacts` của job |
| `host/` | Dịch vụ board của repo: nhận mẫu qua MQTT, gọi API, gửi model xuống board |
| Board | Thu tiếng qua mic và AFE, gửi mẫu qua MQTT, nhận model qua OTA |

Nguyên tắc:

- Nền tảng chỉ chạy lệnh `make` của repo ở commit được chọn. Không có code riêng cho máy chủ: cùng một lệnh chạy như nhau
  ở máy phát triển và ở đó.
- Mọi file âm thanh vào qua API Kho âm thanh; mọi model ra từ thư mục kết quả.
- Repo tự quyết lệnh chạy: thêm lệnh, đổi config, gửi dữ liệu, chạy job, lấy kết quả đều làm từ phía repo. Nền tảng chỉ
  cần người khi máy GPU, ổ đĩa hay chính nền tảng hỏng.

## 3. Luồng

### 3.1 Dữ liệu vào

| Nguồn | Đường đi | Ghi chú |
|---|---|---|
| Máy phát triển | `make server-data SEND=1` gọi API | Chỉ gửi file chưa có, so theo sha256; lần đầu khoảng 95 GiB |
| Board | MQTT theo khúc → `host/` → API | Kèm bảng kê của từng đoạn (§6) |
| Người dùng | Tải WAV lên trang Kho âm thanh | |

Đầu vào chỉ là file âm thanh có sẵn: kho tải về, bản thu qua board, clip TTS đã sinh, mẫu người dùng. Đặc trưng
(`processed/`) dựng lại trên máy chủ. `configs/common/server.yaml` kê split, cấu hình mô phỏng, phiên board và thư mục
mà máy chủ cần; `make server-data` chạy trên máy chủ thì kiểm dữ liệu đã đủ.

### 3.2 Chạy job

Job checkout đúng commit, dựng môi trường theo `ml/uv.lock`, chạy `make <lệnh> TÊN=giá trị…` và ghi log. Chuỗi gồm dựng
đặc trưng qua mô phỏng board và AFE → học → lượng tử int8 → chấm → xuất `.espdl`, cho cả ESP32-S3 lẫn ESP32-S31: học
float dùng chung, lượng tử chạy riêng cho mỗi chip (`SRPIPE_CHIP=esp32s31` cho S31).

Huỷ job là SIGINT gửi cho cả nhóm tiến trình (§4.4): lượt học dừng sau bước đang chạy và chạy tiếp bằng `RESUME=<run>`. Lệnh sửa file trong repo không tự
commit; nền tảng lưu `repo.diff` của job.

Việc cần board hay ESP-IDF, tổng hợp TTS, bộ căn chạy trong Docker và tải qua mạng chạy ở máy phát triển (§5).

### 3.3 Model ra

Kết quả nằm ở thư mục kết quả: model float, int8 của từng chip, `.espdl`, ảnh model. Máy phát triển lấy về qua API rồi
commit kết quả `deploy`; board nhận ảnh model qua `host/` và OTA (§6).

## 4. Yêu cầu với nền tảng

Các mục dưới làm một lần. Mục 4.1 tới 4.5 cần cho job đầu tiên; mục 4.6 cho vòng sản phẩm.

### 4.1 Đồng bộ repo

- Token đọc Gitea đặt ở `PIPELINE_ESP_SR_TOKEN` trên máy chủ chính. Token trao riêng, không nằm trong tài liệu hay repo.
- Webhook của Gitea gọi đồng bộ mỗi lần push.

### 4.2 Máy GPU

Máy `ai-audio` trực tuyến và nhận job.

### 4.3 API Kho âm thanh

| Thao tác | Mô tả |
|---|---|
| Xác thực | Tài khoản web, gửi kèm mỗi lần gọi (HTTP Basic) hay qua một endpoint đăng nhập riêng cho API, không qua form của trang web. Quyền như trên web: thành viên "Kỹ sư" của dự án ESP_SR đọc và ghi `data/`, `artifacts/`. Máy phát triển dùng tài khoản của người phát triển; `host/` dùng một tài khoản dịch vụ riêng (ví dụ `esp-sr-host`), chỉ là thành viên dự án ESP_SR |
| Liệt kê | Đường dẫn, cỡ, sha256 của các file dưới một thư mục |
| Tải lên | Theo đường dẫn tương đối, theo từng khúc, gửi tiếp được khi đứt mạng. File chỉ vào chỗ sau khi khớp sha256. File đã có không bị ghi đè bằng nội dung khác. Đường dẫn ra ngoài thư mục dự án bị từ chối |
| Tải xuống | File trong `data/` và `artifacts/` theo đường dẫn, kèm sha256 |

### 4.4 Danh mục lệnh và khuôn chạy lệnh

**Danh mục.** Nền tảng đọc `ml/configs/common/server_goals.json` ở đúng commit của job. Khuôn file theo
`ai/pipelines/esp-sr.json` hiện tại của nền tảng, và cần ghi được:

| Trường | Nội dung |
|---|---|
| Tên lệnh | Đúng như trong `Makefile`, từng lệnh một, không ký tự đại diện |
| Mô tả | Một dòng cho menu, lấy từ chú thích `##` của lệnh trong `Makefile` |
| Tham số gợi ý | Tuỳ chọn: tên các tham số thường dùng, để gợi ý trên web; tham số vẫn nhập tự do |
| Cần GPU | Tuỳ chọn: lệnh chỉ chạy CPU (`test`, `screen`, `splits`…) không giữ máy GPU |

Danh mục chỉ để hiện lệnh và chặn chạy nhầm. Ranh giới an toàn là môi trường job: không mạng ngoài, chỉ ghi `data/`,
`artifacts/` và thư mục của job.

**Khuôn chạy lệnh.**

1. Chạy ở thư mục gốc của repo: `make <lệnh> TÊN=giá trị…`, mỗi đối số truyền thẳng, không qua shell. Ô tham số nhập tự
   do dạng `TÊN=giá trị`, tên chữ hoa.
2. Biến môi trường `SRPIPE_DATA_ROOT=/data/ext/esp-sr/data`; `ml/artifacts` trỏ tới `/data/ext/esp-sr/artifacts`.
3. Mã thoát 0 là xong, khác 0 là lỗi. Log gồm cả stdout lẫn stderr.
4. Huỷ job gửi SIGINT cho **cả nhóm tiến trình** của job (`kill -INT -<pgid>`), như Ctrl-C ở terminal. `make` chạy Python
   ở tiến trình con: chỉ `make` nhận tín hiệu thì Python chạy tiếp hay bị giết mà không lưu trạng thái, và `RESUME=`
   không chạy tiếp được.

### 4.5 Môi trường

Môi trường dựng đúng theo `ml/uv.lock`, kể cả bản torch, để kết quả khớp máy phát triển.

### 4.6 API job

Các thao tác job mà trang web đã có, gọi được từ chương trình thay cho bấm tay. Sau API vẫn là hàng đợi và máy GPU hiện
có. Xác thực và quyền như API Kho âm thanh (§4.3).

| Thao tác | Vào | Ra |
|---|---|---|
| Tạo job | Lệnh, commit (sha hay tên nhánh, chốt thành sha lúc tạo), danh sách `TÊN=giá trị` | Số job. Từ chối khi lệnh không có trong `server_goals.json` của commit ấy, hay tên tham số không phải chữ hoa |
| Xem job | Số job | Trạng thái (chờ, đang chạy, xong, lỗi, đã huỷ), lúc tạo, bắt đầu, kết thúc, mã thoát, lệnh, commit, tham số, các thư mục run mới |
| Đọc log | Số job, vị trí đã đọc | Phần log từ vị trí ấy |
| Huỷ | Số job | Gửi SIGINT; quá thời gian chờ mà chưa dừng thì buộc dừng |
| Liệt kê | Lọc theo trạng thái, theo lệnh | Danh sách job, mới nhất trước |
| Lấy `repo.diff` | Số job | Diff của job, khi lệnh có sửa file trong repo |

Thư mục run mới là các thư mục mà job tạo dưới `artifacts/`, lấy bằng cách so danh sách thư mục trước và sau khi job
chạy; bên gọi dựa vào đó để biết model vừa học nằm ở đâu.

Ví dụ:

```
POST /api/projects/ESP_SR/jobs   (kèm tài khoản)
  lệnh wake-train, commit main, tham số ["SET=train.epochs=5"]
→ job 51

GET /api/jobs/51
→ xong, run mới: wake/runs/20261203_ab12cd_ef34
```

Đường dẫn trong ví dụ chỉ để minh hoạ; nền tảng đặt theo quy ước của mình. Nối nhiều job thành chuỗi và báo khi job xong
do bên gọi lo: máy phát triển và `host/` tạo job kế tiếp sau khi hỏi thấy job trước đã xong.

## 5. Danh mục lệnh

Bảng "Cho phép" là nội dung của `server_goals.json`; bảng viết gọn bằng `*`, file kê đủ từng lệnh. Test của repo kiểm
mọi lệnh trong danh mục có ở `Makefile` và không lệnh nào thuộc bảng "Không cho phép".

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

| Không cho phép | Lệnh | Lý do |
|---|---|---|
| Cần board hay ESP-IDF | `fw-*`, `product`, `ai-unit-*`, `ai-probe`, `ai-profile`, `listen-unit`, `bench-*`, `vision-flash` | máy chủ không có board |
| Tổng hợp TTS | `*-synth`, `eval-tts` | cần model TTS, chạy ở máy phát triển |
| Docker | `spans` | bộ căn chạy trong Docker |
| Tải qua mạng | `extract-*`, `speaker-import` | máy chủ không gọi mạng ngoài |
| Làm file để người nghe | `ns-pilot`, `wake-noise-pilot`, `screen-audit` | kết quả để chủ repo nghe ở máy |

Dữ liệu `make server-data` kê hiện phủ wake và command `v9`. Nhánh khác (ns, người nói, cao độ, kws, vật thể) cần thêm
split và dữ liệu của nó vào `configs/common/server.yaml` trước khi chạy trên máy chủ.

## 6. Vòng sản phẩm: thu mẫu, học, nạp lại

1. Điện thoại mở trang web do board phát ra. Người dùng chọn câu trong danh sách (bộ lệnh của board và từ đánh thức,
   như "bật đèn", "tắt đèn", "bật quạt", "vừng ơi"), bấm **Thu** rồi **Xong**. Board nhắc đọc to, nhỏ, xa, gần.
2. Board gửi từng đoạn qua MQTT theo khúc có crc32, như lời ghi chú `up/note` (KẾ HOẠCH §3.19). Đoạn nằm trên thẻ tới khi
   có `down/ack`; mất mạng thì board gửi bù sau.
3. `host/` ghép khúc, kiểm đủ, gọi API tải lên kèm bảng kê của từng đoạn (board, câu mẫu, kiểu đọc, phiên, giờ), rồi mới
   gửi `down/ack`. Bảng kê làm kho thành CSDL: lọc được theo câu, theo người, theo board, và cắt split theo người nói.
4. Đủ mẫu thì `host/` tạo job qua API. Lệnh `make` của repo chuyển tiếng thành chữ ngay trên máy chủ, không gọi mạng.
   Đoạn khớp câu mẫu thì nhận; đoạn không khớp thì bỏ, và board mời đọc lại.
5. Chỉnh hay học lại → int8 → `.espdl` → đóng ảnh model. Bước đóng ảnh (`srpipe.export.pack_models`) là Python thuần nên
   chạy được trên máy chủ.
6. `host/` lấy ảnh model qua API, phục vụ nó qua HTTP như `make ota`, rồi gửi `down/ota` loại `MODELS`. App cứu hộ của
   board tải ảnh vào `models_0` và kiểm sha256 (KẾ HOẠCH §7.6).
7. Người dùng thử lại. Board không nhận ra thì đoạn đó lên như bước 2, rồi quay lại bước 4, tới khi đạt.

Nguyên tắc:

- **Thu bằng mic của board**, điện thoại chỉ là giao diện: mẫu đi qua đúng mic và AFE như lúc board chạy thật.
- **Board chỉ nói MQTT.** Board không giữ tài khoản của API, nên thêm board không phải cấp tài khoản mới; tài khoản dịch
  vụ nằm ở `host/`.
- **Lệnh mới là chữ.** Thêm "bật quạt" chỉ cần gửi bộ lệnh mới qua `down/commands`, không học lại. Mẫu người dùng dùng
  để kiểm board đã nhận được câu ấy chưa, để chỉnh ngưỡng, và để góp vào dữ liệu chung cho lượt học sau. Bộ lệnh chưa
  mang ngưỡng riêng cho từng câu; thêm thì phải đổi hợp đồng `command_set`.
- **Học lại theo một người** chỉ làm khi số đo cho thấy chỉnh ngưỡng không đủ: vài chục mẫu của một người dễ làm model
  học thuộc lòng. Hợp nhất với từ đánh thức; cần đo trước khi hứa 🔬.
- **Mỗi ảnh model gửi xuống** mang phiên bản và sha256. `models_0` không giữ bản cũ, nên cập nhật hỏng thì board chạy
  thiếu model ấy tới lần cập nhật sau.
- **Tiếng người dùng** chỉ nằm trên máy chủ công ty (KẾ HOẠCH §1.4 luật 5), không vào git. Mẫu giọng để nhận người nói
  không lên máy chủ huấn luyện.

## 7. Trạng thái

| Phía | Đã có | Chưa có |
|---|---|---|
| Repo | Lệnh ML chạy không cần board, không cần mạng, nhận tham số qua biến make; `make server-data` kê dữ liệu cần gửi | `server_goals.json` và test của nó; `make server-data SEND=1` gửi qua API |
| Nền tảng | Trang huấn luyện âm thanh của ESP_SR, hàng đợi job | Đồng bộ repo, máy GPU `ai-audio` trực tuyến, API Kho âm thanh (P8-10), đọc danh mục lệnh từ repo, API job |
| Board | OTA ảnh model (KẾ HOẠCH §7.6); bộ lệnh đổi bằng chữ qua `down/commands`; gửi `.WAV` theo khúc qua MQTT, giữ trên thẻ tới khi có `down/ack` (KẾ HOẠCH §3.19) | Trang web thu mẫu, topic MQTT cho mẫu |

## 8. Chạy thử đầu tiên

1. `make server-data SEND=1` ở máy phát triển: gửi dữ liệu.
2. `make server-data` trên máy chủ: kiểm dữ liệu đã đủ.
3. `make test`: kiểm bản soi gương khớp golden trên CPU của máy chủ.
4. `make wake-features`, rồi một lượt `wake-train` ngắn.
5. `make wake-ptq` cho cả hai chip, so kết quả với máy phát triển.
6. `make wake-deploy`: ra file `.espdl`.
