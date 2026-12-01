# esp-sr trên CadPro ML: trạng thái triển khai và việc phía backend

Cập nhật 01/12/2026. Dự án âm thanh **ESP_SR** (dự án 3) trên CadPro ML, repo `vanviet/esp-sr` trên Gitea `192.168.40.80`.
Luật mà mọi lệnh chạy trên máy chủ phải giữ nằm ở KẾ HOẠCH §4.4.2; file này ghi trạng thái và việc phía backend (E4-T9).

## 1. Tóm tắt

- **Phía repo đã sẵn sàng.** Toàn bộ chuỗi, từ file âm thanh có sẵn tới model int8 và file `.espdl`, là các lệnh `make` của
  repo. Các lệnh này chạy không cần board, không cần ESP-IDF, không gọi mạng (ngoài lúc cài môi trường), và nhận tham số
  qua biến make. Commit mới nhất: `070c8b13` trên nhánh `main`.
- **Phía nền tảng chưa chạy được job nào.** Còn 4 việc chặn, đều ở backend: token đọc Gitea, máy GPU `ai-audio`, quyền
  ghi thư mục dữ liệu, và danh mục lệnh kèm tham số.

## 2. Trạng thái nền tảng (kiểm ngày 01/12/2026)

| Mục | Trạng thái |
|---|---|
| Đồng bộ repo | "Chưa đồng bộ lần nào"; trang báo thiếu `PIPELINE_ESP_SR_TOKEN` trong `.env` của máy chủ chính |
| Máy GPU `ai-audio` | "chưa trực tuyến" (ngày 17/11 còn "sẵn sàng") |
| Job | chỉ có #49 "Đồng bộ repo" (15/11, xong) và #50 `check-env` (15/11, lỗi: chưa có bản sao repo trên worker) |
| Kết quả | chưa có lượt nào trong `/data/ext/esp-sr/artifacts` |
| Tab "Chạy lệnh" | chưa có ô chọn lệnh, vì chưa có bản sao repo |

## 3. Phía repo đã làm

| Việc | Commit |
|---|---|
| Kế hoạch: cách repo chạy trên máy chủ huấn luyện, gồm 5 luật cho mọi lệnh chạy ở đó (KẾ HOẠCH §4.4.2) | `16c69ec8`, `ba6d27e7` |
| Dữ liệu được phép nằm trên máy chủ công ty, chỉ thành viên dự án được đọc (KẾ HOẠCH §1.4 luật 5) | `d806dcad` |
| `wake-train` và `ctc-train` chỉ đọc đặc trưng đã dựng, không liệt kê kho thô: bảng đơn vị câu `units.json` nằm cạnh bản dựng | `e451ffbd`, `92695e02` |
| Học tất định: cùng seed, cùng máy cho ra cùng trọng số | `c8c5f6eb` |
| Lượng tử theo chip: mặc định ESP32-S3; thêm `SRPIPE_CHIP=esp32s31` thì ra bản cho ESP32-S31, ghi riêng vào `int8_esp32s31/` (ADR-0046) | `8b79ef25`, `a2540ff5` |
| Các lệnh nhận `SET="khoá=giá trị"` để đổi config mà không sửa file | `4c42334e`, `a7a3a407` |
| `make server-data`: liệt kê đúng dữ liệu đầu vào chuỗi cần và rsync lên máy chủ; chạy ngay trên máy chủ thì thành phép kiểm đủ hay thiếu | `e300c4ea`, `070c8b13` |

Danh sách đầu vào hiện tại: **125 033 file, 95,30 GiB** dưới thư mục dữ liệu, cộng **1 lượt** dưới `ml/artifacts`
(`pitch/runs/20261028_eb08333-dirty_9ab2ce`, 4,7 MB). Đây là lượt SwiftF0 int8 mà đặc trưng của command lấy 3 chiều cao
độ từ đó.

## 4. Việc phía backend

### 4.1 Đồng bộ repo

- Chủ repo tạo một token Gitea **chỉ có quyền đọc** repo `vanviet/esp-sr` và gửi riêng (không gửi qua nhóm chat).
- Backend đặt token vào `PIPELINE_ESP_SR_TOKEN` trong `.env` của máy chủ chính, rồi bấm "Đồng bộ repo".
- Job phải checkout **đúng commit** được chọn, vì các lượt train ghi `gitsha` vào tên thư mục run.

### 4.2 Máy GPU và môi trường chạy

- Bật lại worker `ai-audio`.
- Worker cần: Python 3.12, `uv`, `make`, `bash`, `find`, `rsync`.
- **Lưu ý về torch:** mỗi lệnh `make` tự gọi `cd ml && uv run --extra <…>`, nên uv sẽ đưa môi trường về đúng `ml/uv.lock`.
  Các extra được dùng:

  | Extra | Có gì | Lệnh dùng |
  |---|---|---|
  | `train` | torch 2.14.0 (PyPI) | `*-train`, `*-ptq`, `ctc-features`, `command-eval` |
  | `espdl` | esp-ppq 1.3.11 | `*-ptq`, `*-deploy`, `ctc-thresholds`, `ctc-features` |
  | `praat` | Praat (parselmouth) | `wake-features` (bảng F0) |
  | `swiftf0` | swift-f0 0.3.0 | `ctc-features`, `command-eval` |

  Đề xuất: **để uv cài đúng bản đã khoá**, kể cả torch, thay vì ép dùng torch của image NVIDIA. Như vậy kết quả trên máy
  chủ khớp với máy phát triển, nhất là phần giả lập lượng tử của ESP-PPQ (chạy trên torch). Việc này cần worker truy cập
  được PyPI, hoặc một mirror hay bộ đệm uv có sẵn các gói. Nếu bắt buộc dùng torch của image thì cần báo lại để thống nhất,
  vì khi đó phải so lại kết quả lượng tử giữa hai máy.
- Các thư mục bộ đệm ghi được và giữ lại giữa các job: `UV_CACHE_DIR`, và bộ đệm numba (`NUMBA_CACHE_DIR`).
- Biến môi trường của mỗi job: `SRPIPE_DATA_ROOT=/data/ext/esp-sr/data`; `ml/artifacts` của bản checkout trỏ tới
  `/data/ext/esp-sr/artifacts`.

### 4.3 Dữ liệu

- Cấp **một tài khoản SSH** (đăng nhập bằng khoá) trên máy chủ giữ `/data`, có quyền ghi vào `/data/ext/esp-sr/data` và
  `/data/ext/esp-sr/artifacts`.
- Phía dự án gửi bằng `make server-data SEND=1`. rsync chỉ gửi file mới hoặc đã đổi, và gửi tiếp được khi bị ngắt.
- **Dung lượng:**
  - đầu vào khoảng 95 GiB;
  - đặc trưng dựng trên máy chủ: wake khoảng 10 GiB; command `v9` khoảng 18 GiB cho mỗi chip (S3 và S31 dựng riêng, vì
    cao độ lấy từ model int8 của từng chip) 🔬 (ước lượng theo bản dựng ở máy phát triển);
  - cộng kết quả các lượt train.

  Tổng khoảng 140 GiB, trong khi trang Hệ thống báo `/data` còn khoảng 160 GB trống. Đủ, nhưng không dư nhiều; nên tính
  thêm chỗ.
- Bản thu giọng người là dữ liệu cá nhân: chỉ thành viên dự án ESP_SR được đọc; xoá theo yêu cầu thì xoá cả ở máy chủ.

### 4.4 Danh mục lệnh (`ai/pipelines/esp-sr.json`)

Mọi lệnh chạy từ thư mục gốc của repo, dạng `make <lệnh> [BIẾN=giá trị …]`. Tham số cần cho truyền: `RUN`, `ROW`, `TH`,
`SET`, `RESUME`, `CALIBRATIONS`, `TRACK`, `CONTRACT`, `KALDI`, `HOLD`, và **`SRPIPE_CHIP`**. Make tự chuyển biến đặt trên
dòng lệnh xuống thành biến môi trường cho lệnh con.

| Lệnh | Tham số | Chạy trên | Ghi chú |
|---|---|---|---|
| `server-data` | — | CPU | phép kiểm: thiếu file đầu vào hay lượt cao độ thì báo và trả mã lỗi |
| `test` | — | CPU | test và golden của bản soi gương; chạy trước lần dựng đặc trưng đầu tiên trên một CPU mới |
| `wake-features` | `SET` | CPU, nhiều worker | dựng đặc trưng wake qua mô phỏng board |
| `wake-train` | `SET` | GPU | |
| `wake-ptq` | `RUN`, `CALIBRATIONS`, `SRPIPE_CHIP` | CPU | |
| `wake-board`, `wake-noise` | `RUN`, `ROW`, `TH`, `SRPIPE_CHIP` | CPU, nhiều worker | chấm như chip |
| `wake-deploy` | `RUN`, `ROW` | CPU | ra `.espdl`; sửa file trong repo, nên phải trả về `repo.diff` |
| `ctc-features` | `SET`, `SRPIPE_CHIP` | CPU, nhiều worker | dựng đặc trưng command, có cao độ |
| `ctc-train` | `SET`, `RESUME` | GPU | |
| `ctc-ptq`, `ctc-thresholds` | `RUN`, `ROW`, `CONTRACT`, `KALDI`, `HOLD`, `SRPIPE_CHIP` | CPU | |
| `ctc-qat` | `RUN`, … | GPU | |
| `ctc-deploy` | `RUN`, `ROW` | CPU | ra `.espdl`; trả về `repo.diff` |
| `command-eval` | `TRACK`, `RUN`, `SET`, `CONTRACT`, `KALDI`, `HOLD` | CPU | chấm Gate 3 trên phiên thu qua board |
| `screen`, `splits`, `wake-noise-split` | — | CPU | chỉ khi đã có trọn kho thô trên máy chủ; `splits` sửa file trong repo, trả về `repo.diff` |

**Không đưa vào danh mục:** lệnh cần board hay ESP-IDF; `*-synth` (TTS); `spans` (chạy trong Docker). Các bước này vẫn
làm ở máy phát triển.

### 4.5 Tài nguyên

- Bước dựng đặc trưng chạy song song nhiều worker CPU. Mỗi worker cần khoảng 0,5–0,7 GB RAM, nên số worker đặt theo máy
  bằng `SET="simulate.workers=N"`.
- Bước train dùng một GPU. Một lượt wake trên máy phát triển cần tối đa khoảng 3,5 GiB VRAM.
- `*-ptq`, `*-deploy`, `ctc-thresholds` tự giấu GPU (`CUDA_VISIBLE_DEVICES=`) và chạy trên CPU.

### 4.6 Huỷ và chạy tiếp

- Huỷ job thì gửi **SIGINT** tới cả nhóm tiến trình (giống Ctrl-C), không phải SIGKILL. Lượt train sẽ dừng sau bước đang
  chạy; bước dựng đặc trưng giữ các shard đã xong.
- `ctc-train` chạy tiếp được bằng `RESUME=<run>`; một lượt `wake-train` ngắn (khoảng 17 phút) thì chạy lại từ đầu.

### 4.7 Kết quả

- Các lượt train nằm ở `/data/ext/esp-sr/artifacts/<nhánh>/runs/<ngày>_<gitsha>_<cfghash>/`; kết quả cho S31 nằm trong
  `int8_esp32s31/` của cùng thư mục run.
- Các lệnh sửa file trong repo (`*-deploy`, `splits`): nền tảng lưu `repo.diff` để người phát triển xem rồi commit.

## 5. Thứ tự chạy thử đầu tiên và tiêu chí đạt

1. `make server-data` trên máy chủ: báo đủ 125 033 file và 1 lượt, không thiếu gì.
2. `make test`: xanh, tức bản soi gương khớp golden trên CPU của máy chủ.
3. `make wake-features`: dựng lại `vung1` và `noise4`; sha256 các shard trùng bản ở máy phát triển.
4. `make wake-train SET="train.steps=2000"`: chạy hết, không lỗi.
5. `make wake-ptq RUN=<run>`, chạy hai lần: lần đầu như vậy (ESP32-S3), lần sau thêm `SRPIPE_CHIP=esp32s31`. Có `int8/` và
   `int8_esp32s31/`. Chạy cùng lệnh trên cùng một lượt ở máy phát triển, `ladder.yaml` phải cho cùng ngưỡng và cùng điểm.
6. `make wake-deploy RUN=<run> ROW=<row>`: ra `wake.espdl` và một `repo.diff`.

## 6. Hướng đi tiếp

- **Dữ liệu âm thanh mới** (kho mới, bản thu mới qua board):
  1. đặt file vào `raw/` và thêm dòng mô tả ở `ml/data/manifests/`;
  2. sàng lọc và cắt split mới (ra phiên bản split mới);
  3. trỏ config và `configs/common/server.yaml` sang split mới, rồi push;
  4. `make server-data SEND=1` chỉ gửi phần mới;
  5. trên web: dựng đặc trưng → train → lượng tử → deploy.

  Bản thu mới qua board chỉ cần thêm phiên vào manifest là được gửi lên.
- **Hai chip:** một lượt train float dùng chung; lượng tử, chấm, và dựng đặc trưng command (vì có cao độ int8) chạy riêng
  cho mỗi chip. Việc đưa model S31 vào firmware làm trong repo `esp-sr-s31` (task S31-T6, chưa chốt).
- **Giảm dung lượng xuống khoảng 40 GiB:** gần 57 GiB của danh sách là các file chứa lớn mà chỉ dùng vài đoạn: 110 bản
  ghi dài của Sounds of Home (35 GiB), parquet của VLSP và LSVSC (21,6 GiB). Cắt sẵn đúng các đoạn đang dùng thành file
  riêng (như đã làm với ViMD) sẽ giảm mạnh dung lượng. Nhưng việc này đổi tên item trong split và buộc dựng lại đặc trưng,
  nên để sau khi chuỗi đã chạy được.
