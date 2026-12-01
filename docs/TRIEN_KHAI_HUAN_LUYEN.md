# Huấn luyện esp-sr trên CadPro ML: hướng triển khai

Cập nhật 01/12/2026. Dự án âm thanh **ESP_SR** trên CadPro ML, repo `vanviet/esp-sr` trên Gitea. Luật chi tiết cho mọi lệnh
chạy trên máy chủ nằm ở KẾ HOẠCH §4.4.2; việc theo dõi ở task E4-T9.

## Hướng làm

Máy chủ CadPro ML chạy **chính các lệnh `make` của repo**, ở một commit được chọn, trên máy GPU. Không có code riêng cho máy
chủ: cùng một lệnh chạy như nhau ở máy phát triển và ở đó.

```
máy phát triển                    Gitea                     CadPro ML
──────────────                    ─────                     ─────────
code, config  ── git push ──►  vanviet/esp-sr  ── đồng bộ ──►  bản sao repo
file âm thanh ── make server-data SEND=1 (rsync) ──────────►  /data/ext/esp-sr/data
                                                            job: make <lệnh> ở commit đã chọn
                                                              → ml/artifacts: model, int8, .espdl
                                                              → repo.diff khi lệnh sửa file repo
```

- **Đầu vào** chỉ là file âm thanh có sẵn: kho tải về, bản thu qua board, clip TTS đã sinh. Máy chủ tự dựng đặc trưng qua
  mô phỏng board và AFE.
- **Chuỗi trên máy chủ:** dựng đặc trưng → train → lượng tử int8 → chấm → xuất `.espdl`, cho cả ESP32-S3 lẫn ESP32-S31.
  Train float dùng chung; lượng tử thì chạy riêng cho mỗi chip (`SRPIPE_CHIP=esp32s31` cho S31).
- **Vẫn làm ở máy phát triển:** việc cần board hay ESP-IDF (nạp, đo trên chip), tổng hợp TTS, và commit kết quả `deploy`.

## Trạng thái

| Phía | Trạng thái |
|---|---|
| Repo | Sẵn sàng: các lệnh chạy không cần board, không cần mạng, nhận tham số qua biến make; `make server-data` liệt kê dữ liệu cần gửi (khoảng 95 GiB). |
| Nền tảng | Chưa chạy được job nào: chưa đồng bộ repo, máy GPU `ai-audio` chưa trực tuyến. |

## Cần phía nền tảng

1. Đặt token đọc Gitea vào `PIPELINE_ESP_SR_TOKEN` trên máy chủ chính, rồi đồng bộ repo.
2. Bật máy GPU `ai-audio`.
3. Cấp tài khoản SSH có quyền ghi vào `/data/ext/esp-sr/data` và `/data/ext/esp-sr/artifacts`, để gửi dữ liệu bằng rsync.
4. Danh mục lệnh `ai/pipelines/esp-sr.json`: cho phép **mọi lệnh `make` phần ML** của repo, trừ các nhóm ở bảng dưới;
   ô tham số nhập tự do dạng `TÊN=giá trị` (tên chữ hoa), vì mỗi nhánh dùng tham số riêng. Môi trường theo đúng
   `ml/uv.lock` (cả bản torch đã khoá), để kết quả khớp máy phát triển.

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

## Chạy thử đầu tiên

1. `make server-data`: kiểm dữ liệu trên máy chủ đã đủ.
2. `make test`: kiểm bản soi gương khớp golden trên CPU của máy chủ.
3. `make wake-features`, rồi một lượt `wake-train` ngắn.
4. `make wake-ptq` cho cả hai chip, so kết quả với máy phát triển.
5. `make wake-deploy`: ra file `.espdl`.

## Hướng tiếp

- **Dữ liệu mới:** đặt file vào thư mục dữ liệu, cắt split mới, trỏ config sang đó rồi push; `make server-data SEND=1` chỉ
  gửi phần mới.
- **Giảm dung lượng gửi** (khoảng 95 GiB xuống khoảng 40 GiB): cắt sẵn các đoạn đang dùng từ những file gốc dài.
- **ESP32-S31:** đưa model S31 vào firmware trong repo `esp-sr-s31` (task S31-T6).
