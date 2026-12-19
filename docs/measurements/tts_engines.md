# Bộ TTS trên máy tính (E11-T7)

## 1. Pilot: ai đọc được "chào mi na"

`make eval-tts` (`srpipe.tasks.wake.synth pilot`) tại `ddbf97d`. Bộ và bản ghim ở `ml/configs/common/tts.yaml`,
chữ, giọng và seed ở mục `synth` của `ml/configs/models/wake.yaml`.

| Mục | Giá trị |
|---|---|
| Máy | RTX 3050 Laptop 4 GB, cả ba bộ trên GPU |
| VieNeu-TTS v3 Turbo | PyTorch, float32 (độ chính xác của checkpoint), 48 kHz; 25 giọng có sẵn và 5 giọng nhân bản; không gieo seed |
| F5-TTS ViVoice | f5-tts 1.1.22, float16 (mặc định của nó trên GPU), 24 kHz; 5 giọng nhân bản × seed 0, 1, 2; độ dài theo nhịp âm tiết của câu mẫu |
| Giọng nhân bản | VIVOS `train`: VIVOSSPK01, 05, 12, 27, 40; mẩu đầu tiên dài 4–7,5 s của mỗi người, kèm câu của nó |
| Chấm | PhoWhisper-large, float16, nghe lại từng mẩu. **Qua** khi chữ nghe được trùng chữ đưa vào sau khi bỏ hoa/thường, khoảng trắng và dấu câu, **giữ dấu thanh**: "Chào Mina!" trùng "chào mi na", "chào mí na" thì không |
| Thời gian | VieNeu 60 mẩu ~45 s kể cả nạp; F5 ~4,5 s mỗi mẩu; PhoWhisper ~3 phút mỗi lượt, phần lớn là nạp 3 GB từ E: |

| Bộ | Giọng | Chữ đưa vào | Qua PhoWhisper | Dài (s): ngắn nhất / trung vị / dài nhất |
|---|---|---|---|---|
| VieNeu | 25 có sẵn | chào mi na | 17/25 | 0,64 / 0,96 / 1,84 (cả hai câu) |
| VieNeu | 25 có sẵn | Chào Mina! | 14/25 | |
| VieNeu | 5 nhân bản | chào mi na | 3/5 | 0,88 / 0,96 / 1,20 (cả hai câu) |
| VieNeu | 5 nhân bản | Chào Mina! | 4/5 | |
| F5 | 5 nhân bản × 3 seed | chào mi na | 11/15 | 0,62 / 0,69 / 0,89 |

## 2. Đọc bảng

- Hai bộ ngang nhau ở cỡ mẫu này: 62–73% số mẩu qua, trong khi 15 mẩu chỉ cho khoảng tin cậy rộng ±20 điểm. Không bỏ
  bộ nào: bộ dương dùng cả hai; mẩu nào được giữ thì theo §3.
- F5 tự tính độ dài theo số byte UTF-8 của hai câu. Chữ có dấu tốn 2–3 byte nên "chào mi na", ít dấu hơn câu mẫu VIVOS,
  chỉ dài 0,34–0,48 s và qua 0/15 ("chào mấy", "chào mẹ"). Tính theo nhịp âm tiết của câu mẫu thì dài 0,62–0,89 s
  và qua 11/15.
- VieNeu, giọng có sẵn: 8 giọng qua cả hai câu, 15 giọng qua một, Quang Sơn (Trung) và Thanh Bình trượt cả hai. Nghe
  nhầm hay gặp nhất là "chào mỹ na" (4 lần, lệch thanh ở "mi") và "chào min à" (4 lần, nối "min" với "a").
- VieNeu chưa gieo seed nên mỗi lần chạy mỗi khác: cùng cấu hình được 37 (ONNX trên CPU), 34 và 38 trên 60 mẩu.
- PhoWhisper nghe ba âm tiết không có ngữ cảnh. Một mẩu trượt có thể do bộ nghe chứ không do bộ đọc, và bảng này chưa
  tách được hai lỗi đó; muốn tách thì phải nghe thật. Cách lọc vẫn đúng hướng: mẩu không qua thì không vào tập học.
- Mẩu nằm ở `$SRPIPE_DATA_ROOT/interim/wake/synth_pilot/{vieneu,f5}/`; `manifest.yaml` ghi chữ nghe được, độ dài và
  sha256 của từng mẩu.

## 3. Bộ đủ: dương và âm bản gần âm

`make wake-synth` tại `a597aa7`: sàng lọc (`data_screen.md`), sinh `positives` và `negatives`, rồi `select`. Cấu hình ở
mục `synth` của `ml/configs/models/wake.yaml`.

| Mục | Giá trị |
|---|---|
| Giọng nhân bản | 356 giọng, chỉ lấy từ vật liệu học (KẾ HOẠCH §1.3) và chỉ từ mẩu đã qua sàng lọc: 46 người nói VIVOS `train`, 80 mẩu FPT, 80 VLSP, 150 Bud500. Mẩu parquet rút theo seed 20260928, mỗi lượt vào một tệp lấy một mẩu ở một nhóm dòng ngẫu nhiên |
| Dương | VieNeu: 25 giọng có sẵn × 2 chữ × seed 0–2, và 356 giọng nhân bản × 2 chữ × seed 0–1. F5: 356 giọng nhân bản × 2 chữ × tốc độ 0,85 / 1,0 / 1,15. Tổng 3 710 mẩu |
| Âm bản gần âm | 69 cụm: 34 cụm của kho cách "chào mi na" ≤ 3 thành phần âm tiết, 30 cụm "chào X Y" hay gặp nhất, 5 cụm viết tay. Mỗi cụm do 6 giọng VieNeu và 4 giọng F5 đọc, rút theo seed. Tổng 690 mẩu |
| Chấm | PhoWhisper-large nghe lại từng mẩu, rồi chấm log-xác suất của chữ phải nói và của "chào mi na" khi biết mẩu. **Độ chênh** = log-xác suất của chữ nghe được trừ log-xác suất của chữ đích |
| Ngưỡng | phân vị 1% của độ chênh tới "chào mi na" trên các âm bản nghe đúng chữ của chính nó: **15,40 nat**. Nghĩa là chỉ 1% âm bản gần âm lọt thành dương |
| Giữ | dương: nghe đúng chữ, hoặc độ chênh ≤ ngưỡng. Âm bản: nghe đúng chữ của nó, và độ chênh tới "chào mi na" > ngưỡng. Mẩu trùng byte với một mẩu đã giữ thì bỏ (lần này không có) |

| Bộ | Nguồn giọng | Dương | Nghe đúng chữ | Giữ | Âm bản | Giữ |
|---|---|---|---|---|---|---|
| F5 | VIVOS | 276 | 212 (77%) | 275 | 38 | 30 |
| F5 | Bud500 | 900 | 667 (74%) | 864 | 119 | 78 |
| F5 | FPT | 480 | 290 (60%) | 465 | 63 | 31 |
| F5 | VLSP | 480 | 240 (50%) | 456 | 56 | 24 |
| VieNeu | VIVOS | 184 | 134 (73%) | 182 | 58 | 37 |
| VieNeu | Bud500 | 600 | 369 (62%) | 590 | 167 | 92 |
| VieNeu | có sẵn | 150 | 75 (50%) | 142 | 19 | 8 |
| VieNeu | FPT | 320 | 136 (43%) | 303 | 88 | 46 |
| VieNeu | VLSP | 320 | 129 (40%) | 307 | 82 | 38 |
| **Tổng** | | **3 710** | **2 252 (61%)** | **3 584** | **690** | **384** |

- **F5 rõ hơn VieNeu**: nghe đúng chữ 66% so với 54%. Nghe thật cũng cho cùng nhận xét, nên bộ dương dựa nhiều vào F5.
  F5 đọc chậm thì rõ hơn: 71% ở tốc độ 0,85, 66% ở 1,0, 61% ở 1,15. Chữ "chào mi na" rõ hơn "chào mi na!": F5 76% so
  với 56%, VieNeu 58% so với 49%.
- **Giọng mẫu sạch thì bản nhân bản rõ**: VIVOS và Bud500 cho 62–77% mẩu nghe đúng chữ, FPT và VLSP chỉ 40–60%. Mẩu mẫu
  của hai kho này ồn hơn, và bộ TTS chép cả tiếng ồn.
- **1 332 mẩu dương được giữ dù PhoWhisper nghe không đúng hẳn**. Độ chênh của chúng: trung vị 2,35 nat, phân vị 90%
  là 10,45 nat, trong khi âm bản gần âm có trung vị 34,5 nat. Chữ nghe được phần lớn là cách viết khác của cùng một
  tiếng: "chào mỹ na" 154 mẩu, "chào minah" 86, "chào mỹ nam" 76, "chào minào" 50, "chào minh na" 43. Bị bỏ là những
  mẩu nghe ra câu khác hẳn: "với", "chào mẹ", "cabina".
- **Giọng mẫu câm**: ba mẩu FPT Set002 toàn số 0 từng làm giọng mẫu, và F5 nhân bản chúng thành tiếng rác bão hoà,
  giống hệt nhau từng byte với mọi câu. Từ khi có sàng lọc, giọng mẫu chỉ rút từ mẩu không bị loại. Chỉ các giọng
  thay thế phải sinh lại: 40 mẩu dương và 12 mẩu âm, nhờ dấu vân tay của từng mẩu (`work/made.jsonl`).
- Tốc độ trên RTX 3050 4 GB: F5 khoảng 2,2 s mỗi mẩu, PhoWhisper khoảng 0,5 s mỗi mẩu. Kết quả nghe được lưu theo
  sha256 của mẩu ở `cache/tts/heard.jsonl`, nên chạy lại chỉ nghe mẩu mới.
- Mẩu nằm ở `$SRPIPE_DATA_ROOT/interim/wake/synth_{pos,neg}/{vieneu,f5}/`; `manifest.yaml` ghi mỗi mẩu: chữ, giọng,
  seed, tốc độ, chữ nghe được, độ chênh, `kept`, sha256. Không mẩu nào vào tập thử (KẾ HOẠCH §1.3).

## 4. Bộ nghe kiểm nhanh cho việc cắt mẩu (29/09)

Bước `cut` của `srpipe.core.extract` cho PhoWhisper-large nghe lại từng mẩu cắt, mỗi mẩu được đệm thành cửa sổ 30 s.
Trên RTX 3050 Laptop 4 GB, bản float16 qua transformers nghe khoảng **1 mẩu/giây**, và với hàng chục nghìn cụm thì đây
là nút thắt của cả chuỗi trích. Cùng trọng số (`vinai/PhoWhisper-large@b9136a44`) được chuyển sang CTranslate2
int8_float16 (1,55 GB, bằng nửa bản float16), chạy tham lam, chỉ lấy chữ (`ml/tts/asr_ct2`).

400 mẩu cắt mà bản float16 đã nghe ra đúng cụm, rút ngẫu nhiên (seed 0), vuốt 10 ms và đệm 0,3 s lặng như bước `cut`:

| Lô | Thời gian cho 400 mẩu, tính cả nạp mô hình | Mẩu/giây | Cùng chữ với bản float16 | Vẫn nghe ra đúng cụm |
|---|---|---|---|---|
| 1 | 224 s | 1,8 | 392 | 393 |
| 2 | 206 s | 1,9 | 394 | 394 |
| **4** | **197 s** | **2,0** | **394** | **394** |
| 8 | hết bộ nhớ GPU | — | — | — |

Sáu mẩu lệch đều là bản int8 nghe sai thứ bản float16 nghe đúng ("dừng lại" thành "đứng lại" hai lần, "đóng cửa" thành
"đống cửa", một lần nghe ra cả câu không có trong mẩu), tức nó chỉ bỏ oan chừng 1,5% mẩu tốt. Phép đo chưa có mẩu mà
bản float16 từ chối, nên chưa biết bản int8 có nhận nhầm mẩu nào bản float16 bỏ hay không. Bước `cut` dùng bản int8,
lô 4 (`asr_fast` của `ml/configs/common/tts.yaml`); bước chọn mẩu TTS vẫn dùng bản float16, vì cần log-xác suất.

## 5. Pilot lệnh (30/09): VieNeu sạch, F5 cụt đuôi và chạm trần

`make command-synth-pilot` tại `f06b90d` (`srpipe.tasks.command.synth pilot`, mục `synth.pilot` của
`configs/models/command.yaml`): ba lệnh "bật đèn", "tăng âm lượng", "dừng lại" ở hai dạng chữ, 5 giọng có sẵn và 8 giọng
nhân bản, 4 âm bản mỗi loại (gần âm, mở đầu, nửa lệnh, danh sách tay); 254 mẩu trên RTX 3050 4 GB. Mép đo bằng
`clips.edges`: khung 10 ms, im lặng là dưới đỉnh 40 dB.

| Bộ | Mẩu | Sinh (s, kể cả nạp) | Nghe lại (s, kể cả nạp) | Chạm trần | 30 ms cuối so với đỉnh, trung vị | Lặng đầu / cuối, trung vị (s) |
|---|---|---|---|---|---|---|
| VieNeu | 126 | 57,9 | 103,8 | 0 | −90 dB | 0,03–0,06 / 0,12–0,27 |
| F5 | 128 | 331,5 | 130,2 | 18 mẩu | **−22 dB** | 0,06–0,15 / **0,00** |

| Lệnh | VieNeu giọng có sẵn | VieNeu nhân bản | F5 nhân bản |
|---|---|---|---|
| bật đèn | 2/10 ("bật đền", "bớt đen") | 9/16 | 18/32 |
| tăng âm lượng | 10/10 | 12/16 | 26/32 |
| dừng lại | 10/10 | 16/16 | 10/32 ("đừng lại", câu dài không liên quan) |

F5 đặt độ dài theo tốc độ đọc của câu mẫu, nên một lệnh hai âm tiết chỉ được khoảng 0,35 s: mẩu dừng khi âm cuối còn
kêu (30 ms cuối chỉ dưới đỉnh 22 dB), và có mẩu bị đọc lan ra câu khác. Ghi PCM 16 bit không chặn đỉnh nên 18 mẩu chạm
trần. Sửa ở `ml/tts/f5/run.py` với `engines.f5.timing` của `common/tts.yaml`: mỗi âm tiết ít nhất 0,3 s (VieNeu đọc lệnh
khoảng 0,26 s một âm tiết, trừ lặng hai đầu), thêm 0,25 s đuôi, đỉnh chặn ở −1 dBFS. Pilot F5 phải chạy lại để nghe
trước khi chạy bộ đủ; đổi `run.py` và cấu hình cũng đổi dấu vân tay của mẩu F5 của `wake`, nên chạy lại `wake-synth` sẽ
sinh lại chúng.

Pilot F5 chạy lại sau bản sửa (`f7f07c4`), cùng giọng, cùng chữ; mẩu VieNeu giữ nguyên dấu vân tay nên không sinh lại:

| F5 | Trước sửa | Sau sửa |
|---|---|---|
| "bật đèn" nghe đúng | 18/32 | **31/32** |
| "tăng âm lượng" nghe đúng | 26/32 | **32/32** |
| "dừng lại" nghe đúng | 10/32 | 16/32, 13 mẩu nghe thành "đừng lại" |
| âm bản nghe đúng | 15/32 | 26/32 |
| chạm trần | 18 mẩu | 0, đỉnh −1 dBFS |
| 30 ms cuối so với đỉnh, trung vị / tệ nhất | −22 dB / −2,6 dB | −48 dB / −17 dB |
| độ dài trung vị | 0,54 s | 0,91 s, lặng đầu 0,26–0,38 s |
| sinh (kể cả nạp) | 331,5 s | 378,6 s cho 128 mẩu, khoảng 2,9 s một mẩu |

Không mẩu nào còn đọc lan ra câu khác. "đừng lại" nằm trong âm bản gần âm của "dừng lại", nên ngưỡng độ chênh của `select`
quyết mẩu nào đủ gần "dừng lại" để giữ. Bộ đủ theo cấu hình hiện tại: dương 7 668 mẩu VieNeu và 6 318 mẩu F5 cho 9 lệnh,
351 giọng nhân bản (41 người VIVOS mà split `command` giữ ở `train`, cộng 310 mẩu parquet) và 25 giọng có sẵn; âm bản 84 cụm
(26 gần âm, 35 mở đầu, 16 nửa lệnh, 7 danh sách tay) × 10 giọng = 840 mẩu. Theo tốc độ pilot (VieNeu khoảng 0,9 s, F5
khoảng 3,5 s một mẩu kể cả nghe lại) là khoảng 8,5 giờ trên RTX 3050 🔬.

## 6. KhanhTTS-OmniVoice cho "vừng ơi" (31/10, ADR-0040)

`kjanh/KhanhTTS-OmniVoice@20d056b8`: OmniVoice của k2-fsa tinh chỉnh trên ~1 500 giờ tiếng Việt và tiếng Anh, Apache 2.0,
0,6 tỉ tham số, ra 24 kHz. Chạy float16 trên RTX 3050 Laptop 4 GB, `num_step` 32 mặc định.

**Pilot nghe thử.** 13 giọng × 4 chữ ("vừng ơi", "Vừng ơi!", "trợ lý", "Trợ lý!"), 52 mẩu trong 190 s gồm cả nạp model:
- 8 giọng nhân bản từ người nói VIVOS train, 4 nam, 4 nữ, mỗi người mẩu đầu dài 4–7,5 s cùng câu của nó;
- 4 giọng thiết kế theo giới, tuổi, độ cao;
- giọng mặc định.

Phần có tiếng 0,84–1,43 s một mẩu. Ba mẩu dưới 0,5 s nghi cụt: nhân bản VIVOSSPK27 "trợ lý", thiết kế nam trẻ trầm
"Trợ lý!", thiết kế nam trung niên "Vừng ơi!". Chủ repo nghe cả bộ và nhận: "nghe ok". Chủ repo bỏ bước nghe lại bằng
PhoWhisper cho bản thử, vì bộ nghe ấy hay sai trên cụm ngắn đứng riêng (§2).

**Sinh theo lô** (một lời gọi `generate` nhiều mẩu, cùng chữ "vừng ơi", giọng nhân bản khác nhau):

| Lô | Thời gian một mẩu | GPU cao nhất |
|---|---|---|
| 1 | 3,62 s, kể cả lượt chạy đầu | 2 008 MiB |
| 4 | 1,53 s | 2 195 MiB |
| 8 | 1,53 s | 2 455 MiB |
| 16 | 1,54 s | 2 963 MiB |

Từ lô 4 GPU đã đầy. Trên cả bộ, mẩu tham chiếu parquet dài hơn làm lô 8 đẩy GPU tới 3,95 GB trên 4 GB và mỗi mẩu mất
3,1 s, gấp đôi, vì card đầy tràn sang RAM chung. Nên `run.py` của bộ chạy lô 4.

**Bộ nhớ giữ lại sau giọng mẫu (17/12).** Bước mã hoá một giọng mẫu giữ 4,4 GB trong bộ cấp phát của torch, quá card 4 GB, nên các lượt sinh
sau đó chạy tràn sang RAM chung: 30–40 s một lô bốn mẩu. Trả bộ nhớ (`torch.cuda.empty_cache()`) ngay sau bước ấy thì còn 8 s một lô, 2 s một
mẩu, GPU ~2,5 GB; đo khi 6 worker mô phỏng chạy cạnh. Đặt `garbage_collection_threshold` không giúp (9,6 s một mẩu), tắt hẳn việc giữ bộ nhớ
thì chậm hơn nữa (14 s một mẩu).

## 7. Mốc từ của bộ nghe và của bộ căn trên lời ghi chú thật (04/12, E16-T39)

Service `asr` (PhoWhisper-large CTranslate2 int8 của `asr_fast`, CPU, `word_timestamps`, lọc VAD) nghe 7 lời ghi chú thật của
board C (2,5–12 s); service `align` (MFA `vietnamese_mfa` 3.0.0, đúng bộ của `make spans`) căn lại chính chữ ấy vào tiếng.

| Lời ghi chú | `asr` | `align` |
|---|---|---|
| 10,8 s, 14 từ | 11/14 từ cùng một mốc 1 870 ms: mốc chú ý của Whisper sụp | 14 từ trải 470–9 030 ms theo nhịp nói |
| 2,5 s, 25 từ | Whisper bịa một câu dài không có trong tiếng | từ chối (`ALIGN_FAILED`): không xếp nổi 25 âm tiết vào 2,5 s |
| 5,9 s | không ra lời nào | — |

Mỗi lần căn mất ~15 s trên CPU, phần lớn là MFA khởi động, gần như không đổi theo độ dài ghi chú ngắn. Kết luận: mốc từ của
Whisper không đủ tin kể cả cho phụ đề; chữ của `asr` cần căn lại bằng `align` ngay sau khi nghe, và lần căn hỏng là dấu hiệu
chữ không khớp tiếng (KẾ HOẠCH §10.8).

Đo lại 04/12 tối với service `align` đúng bản chạy trên web (gom âm tiết về từ viết, cùng beam mặc định 10/40 như
`make spans`), trên 5 lời ghi chú thật có chữ của `asr`:

| Lời ghi chú | Từ `asr` | Kết quả `align` | Thời gian căn |
|---|---|---|---|
| 10,8 s | 14 | căn được: "học trò tiếp theo…" trải 470–5 300 ms cho 10 từ đầu | 15,6 s |
| 4,3 s | 19 | căn được: "một hai ba bốn năm…" mỗi từ ~0,2 s nối nhau | 15,3 s |
| 2,5 s | 25 | từ chối (MFA không căn được câu nào) | 16,2 s |
| 7,0 s | 16 | từ chối | 13,2 s |
| 7,1 s | 41 | từ chối | 12,9 s |

2/5 căn được; 3/5 bị từ chối giữ mốc của Whisper. Hai trong ba ca từ chối có số từ không thể nói kịp (25 từ trong 2,5 s, 41 từ
trong 7 s), nên chữ là Whisper bịa; ca 7,0 s / 16 từ chưa biết vì sao, cần người nghe lại (sửa chữ rồi căn lại sẽ trả lời).

## 8. Câu Whisper bịa trong lời ghi chú: đo trên 17 lời thật (09/12)

Chủ repo thấy lời ghi chú 4,1 s chỉ đếm "một hai… mười" mà phụ đề có thêm dòng "nhiều bức tranh triển vọng của người dân…
đường nguyễn minh thiên… giao thông", 32 từ trong 3,10–4,12 s. Cả 17 lời ghi chú của board C (122 s) cho chạy lại qua đúng
image `sr-asr` (PhoWhisper-large CTranslate2 int8, beam 5, lọc VAD, `word_timestamps`, không nối chữ lời trước), in từng đoạn.

| Loại đoạn | Số đoạn | Từ mỗi giây trên khoảng của đoạn | `avg_logprob` | `no_speech_prob` |
|---|---|---|---|---|
| Lời thật (đếm số, câu ngắn chủ repo nói) | 9 | 1,2–5,0 | −0,11 … −0,81 | 0 |
| Câu bịa: tin tức nghe như báo, không có trong tiếng | 7 | 10,6–47,6 | −0,54 … −0,73 | 0 |
| Chưa rõ: 16 từ trong 2,8 s, câu kiểu tin tức | 1 | 5,7 | −0,72 | 0 |

- Câu bịa có ở 6/17 lời ghi chú, thường nối sau phần đếm số hay lấp khoảng lặng cuối. 4/17 lời không ra chữ nào (VAD thấy 0 s
  tiếng nói).
- `hallucination_silence_threshold` của faster-whisper 1.2.1 không giúp: ở 1,0 s mọi đoạn y nguyên; ở 0,5 s đúng một câu bịa
  đổi thành câu bịa khác (14 từ trong 1,02 s).
- `no_speech_prob` bằng 0 ở mọi đoạn, `compression_ratio` 0,5–1,84 trùng nhau giữa hai loại, `avg_logprob` chồng lên nhau
  (lời thật xuống −0,81, câu bịa lên −0,54): ba thước của Whisper không tách được.
- Tốc độ tách sạch: lời đọc nhanh nhất đo được (đếm số) 3,9–5,0 từ mỗi giây, câu bịa từ 10,6. Ngưỡng 8 từ mỗi giây, chỉ xét
  đoạn từ 3 từ (một từ lẻ có khoảng ngắn vẫn là lời thật), bỏ cả 7 câu bịa và giữ cả 9 đoạn thật (KẾ HOẠCH §10.8).
- Mốc từ không dùng làm thước: lời thật 10,8 s ở §7 có 11/14 từ cùng một mốc.

## 9. PhoWhisper-large so với Zipformer tiếng Việt của sherpa-onnx (09/12)

Chủ repo hỏi có thay bộ nghe của `asr` bằng Zipformer transducer của sherpa-onnx được không. Đo trên máy phát triển, cùng
chuẩn hoá `srpipe.lang.normalize` cho chữ đúng và chữ nghe.

| Mục | Giá trị |
|---|---|
| PhoWhisper-large | CTranslate2 int8_float16, 1,5 GB, GPU RTX 3050 Laptop; đúng thiết lập của `asr`: beam 5, lọc VAD, `word_timestamps`, không nối chữ lời trước, bỏ đoạn quá 8 từ mỗi giây |
| Zipformer vi 2025-04-20 | `sherpa-onnx-zipformer-vi-2025-04-20` (fp32, 259 MB) và bản int8 (75 MB), sherpa-onnx 2.0.3, CPU 8 luồng, `modified_beam_search` 4 đường; học trên ~70 000 giờ (VietASR, nhãn giả) |
| Zipformer vi 30M 2026-02-09 | `sherpa-onnx-zipformer-vi-30M-int8-2026-02-09` (34 MB, từ `hynt/Zipformer-30M-RNNT-6000h`), cùng cách chạy; học ~6 000 giờ (VLSP, FPT, Bud500, ViVoice, FLEURS, GigaSpeech2…, thẻ không liệt kê VIVOS hay Common Voice); **giấy phép CC BY-NC-ND 4.0: không dùng thương mại** |
| VIVOS test | 760 câu, 2 686 s |
| Common Voice vi 27.0 test | 400 câu đầu theo tên file, 1 500 s |
| Board B, loa phát VIVOS cách 1 m | 5 bản × 75 s, RMS −46 … −50 dBFS |
| Tiếng ồn | 46 đoạn × 10 s (phiên `noise`/`probe` của board B, DEMAND); 33 đoạn không có lời, 13 đoạn có lời thật (loa đọc văn, lệnh chủ repo nói, tiếng người trong DEMAND) |
| Lời ghi chú | 17 lời của board C, 122 s, không có chữ đúng |

| Bộ | PhoWhisper-large: CER / WER | Zipformer fp32 | Zipformer int8 | Zipformer 30M |
|---|---|---|---|---|
| VIVOS test | 2,19 % / 4,69 % | 3,38 % / 6,16 % | 3,31 % / 6,11 % | 2,14 % / 4,53 % |
| Common Voice test | 4,61 % / 8,37 % | 5,04 % / 7,95 % | 5,17 % / 8,09 % | 2,30 % / 4,32 % |
| Board B, 1 m | 99,7 % / 99,8 % | 20,2 % / 25,0 % | 20,7 % / 25,2 % | 10,3 % / 15,7 % |
| Đoạn không lời: đoạn ra chữ / số từ | 0 / 33, 0 từ | 33 / 33, 33 từ | 33 / 33, 35 từ | 33 / 33, 34 từ |
| Hệ số thời gian thực trên cả 1 228 file | 0,258 (GPU) | 0,046 (CPU) | 0,042 (CPU) | 0,032 (CPU) |

- WER 4,69 % trên VIVOS khớp số của bài PhoWhisper (4,67 %), nên khung đo dựng lại đúng. Common Voice 27.0 chia lại tập mỗi bản,
  nên câu thử có thể đã nằm trong tập học của cả hai; không biết tập học của Zipformer có chạm VIVOS test hay không.
- **Board B ở 1 m:** Whisper ra rỗng 4/5 bản vì VAD Silero của faster-whisper thấy 0 s tiếng nói ở −48 dBFS. Đưa khung to của
  từng bản lên −20 dBFS thì VAD thấy 22–56 s trên 75 s, Whisper vẫn CER 79,7 %, còn Zipformer 18,8 %.
- **Đoạn không lời:** Zipformer luôn ra đúng một từ đệm ("ừ", "ừm", "à"; bản int8 có thêm "không", "đúng"), không bao giờ một
  câu. Whisper không ra chữ nào.
- **Lời ghi chú:** Whisper, sau bộ lọc 8 từ mỗi giây, còn một câu kiểu tin tức (16 từ trong 2,8 s) ở lời mà Zipformer chỉ nghe
  "ừ"; 8/17 lời ra rỗng. Nâng mức tiếng thì Whisper bịa thêm câu ở 4 lời vốn im, có câu 20 từ. Zipformer không bịa câu ở lời
  nào: 8/17 lời chỉ ra một từ đệm, phần đếm số khớp Whisper.
- Zipformer ra chữ hoa, không dấu câu, không chia đoạn; mốc là lúc phát từng token, không có lúc hết từ.
- Bản int8 ngang bản fp32 trên mọi bộ, nhỏ hơn 3,5 lần.
- **Zipformer 30M** đúng nhất trên mọi bộ có chữ đúng, nửa lỗi của bản 70 000 giờ ở board B (nâng mức tiếng: 9,7 %), nhanh
  nhất. Ở đoạn im nó ra token `<` hay một từ ngắn ("chào", "dạ"). Giấy phép CC BY-NC-ND 4.0 của nó không cho sản phẩm dùng
  khi tác giả chưa cho phép riêng.

## 10. Thời gian từng bước của chuỗi chữ cho lời ghi chú trên web (15/12)

Sáu lời ghi chú mới nhất của board C (04–09/12, 4,1–15,6 s), tải qua `api`, gửi thẳng tới service `asr` và `align` bên
trong container của chúng như `api` gửi, máy đang chạy bản dựng `command/v9_esp32s31_ulunas` 6 worker.

| Bước | Thời gian mỗi lời |
|---|---|
| `asr`, Zipformer 30M, 4 luồng | 0,11–0,59 s; lần đầu sau khi service rảnh 1,28 s |
| `align`, `mfa align` một corpus một câu, như service đang gọi | 19,0–24,5 s, gần như không đổi theo độ dài |
| `mfa align_one` trên cùng lời 4,1 s | 5,8–6,6 s; mốc từ trùng tới 10 ms, nhưng 3 trong 10 từ ("sáu", "bảy", "tám") ra `<unk>` |
| `mfa align_one` với từ điển chỉ các âm tiết của câu | 6,7 s |

- Phần nghe chỉ chiếm vài phần trăm; người xem chờ chữ chủ yếu vì phần căn. MFA chạy sqlite (`use_postgres: false`),
  nên không có máy cơ sở dữ liệu nào để giữ sẵn; ~18 s là lúc khởi động của chính `mfa align`.
- `align_one` nhanh gấp ba nhưng đổi chữ thành `<unk>` ở từ mà `mfa align` nhận được, nên chưa dùng.
- Mức tiếng của sáu lời (khung 0,5 s): hai lời 5,0 s và 7,3 s mọi khung dưới −40 dBFS, không ai nói, và cả hai model ra
  rỗng là đúng; hai lời 08/12 có 9–10 s tiếng −22 đến −33 dBFS, đỉnh −3 dBFS, mà Zipformer ra rỗng hay 3 từ và PhoWhisper
  ra rỗng: chưa nghe lại để biết là lời người hay TV, nhạc 🔬.

## 11. Dấu câu, viết hoa và chỗ cắt câu phụ đề (15/12, E16-T66)

Phần thử không model nào học: 500 đoạn 3–6 câu liền nhau của khối `test` của `punct/ted1` (2 105 chỗ hết câu, 1 486 dấu phẩy,
182 dấu hỏi, 918 tên riêng) và 58 bản phụ đề người làm, 14 468 câu, của `punct/qed1`. Chữ vào là chữ thường không dấu như bộ
nghe viết. Mọi số là F1.

**Model có sẵn**, chấm trước khi quyết định học thêm, mỗi model theo cách chạy của chính nó:

| Model | Hết câu | Phẩy | Hỏi | Tên riêng | Mỗi đoạn, CPU | RAM |
|---|---|---|---|---|---|---|
| `dragonSwing/vibert-capu` | 0,788 | 0,546 | 0,716 | 0,753 | 190 ms | 1,6 GB |
| `dragonSwing/xlm-roberta-capu` | 0,790 | 0,538 | 0,751 | 0,771 | — | 3,6 GB |
| CunCAPU | 0,539 | 0,223 | 0,217 | 0,395 | 5 ms | 83 MB |

Không model nào nói được một người sẽ cắt câu phụ đề ở đâu. Lấy `vibert-capu` làm trọng số khởi đầu: ngang bản lớn hơn, nhẹ bằng
nửa.

**Học thêm**: run `20261215_a203faf-dirty_6bbeaa`, 19 000 bước, RTX 3050 4 GB, 1 giờ 38 phút có việc khác chạy cạnh; bản tốt nhất
trên `val` ở bước 16 000. Hai model dưới đây chạy cùng một đường: cửa sổ 64 từ gối 16, từ cuối lời mang dấu chấm khi mạng không
nói gì, như service.

| | Hết câu | Phẩy | Hỏi | Tên riêng | Trung bình | Mỗi đoạn, CPU |
|---|---|---|---|---|---|---|
| `vibert-capu`, float | 0,780 | 0,539 | 0,706 | 0,775 | 0,700 | 209 ms, máy đang học |
| Học thêm, float | 0,833 | 0,598 | 0,785 | 0,859 | 0,769 | 67 ms |
| **Học thêm, int8**, service đang chạy | **0,831** | **0,592** | **0,788** | **0,858** | **0,767** | **23 ms** |

- Dòng TED không có dấu kết câu chiếm 12–13 %, 72 % trong số ấy dòng sau viết hoa: người dịch quên chấm. Học chúng như "không có
  dấu" thì mạng bỏ dấu chấm theo; nay nhãn ấy để không rõ.
- Chấm mà quên rằng service luôn đóng lời bằng dấu chấm thì sai hẳn kết luận: trên phần `val`, chỗ hết câu của lượt học đầu đọc
  ra 0,684 so với 0,713 của model gốc, tưởng là kém; đóng lại như service thì 0,807 so với 0,773.
- 182 dấu hỏi là ít: ba câu hỏi đổi bên là 0,01 F1, nên cửa int8 xét trung bình các dấu, chỗ hết câu và chỗ cắt.

**Chỗ cắt câu phụ đề** so với chỗ người làm cắt, cùng chữ đã chấm câu bằng model trên:

| Cách cắt | Mọi chỗ | Bên trong một câu nói |
|---|---|---|
| Đầy 42 ký tự hay hết câu thì cắt | 0,456 | 0,182 |
| Quy hoạch động theo luật đặt tay (`1babc055`) | 0,606 | 0,374 |
| **Quy hoạch động theo xác suất học từ người** | **0,781** | **0,644** |

- Người làm phụ đề cắt rất có quy luật. Ở chỗ không có dấu (tỉ lệ cắt chung 4,7 %), họ cắt trước "nhưng" gấp 15 lần mức chung,
  trước "và" 8 lần, "để" 6 lần, "nếu" 6 lần; sau "nhau" 8 lần, "nữa" 7 lần, "này" 5 lần; gần như không bao giờ sau "bây",
  "nghiên", hay trước "nhé", "ạ", "ấy". Vài từ của luật đặt tay ngược hẳn với người: họ vẫn cắt sau "mới" (3 lần mức chung),
  trước "rồi", "vào".
- Học từ nhiều bản phụ đề hơn mà cẩu thả hơn thì kém đi (mô hình nhỏ trên từ lân cận, cùng phần thử): 668 bản giữ giới hạn nghề
  0,736; 1 298 bản 0,726; 1 792 bản 0,724; mọi bản tiếng Việt, 2 557, 0,712.
- Câu người cắt: trung vị 39 ký tự, 2,9 giây, 14 ký tự mỗi giây.

**Khoảng lặng sau một từ** nói gì về dấu, 2 616 câu LSVSC nghe bằng chính Zipformer và phép đo của service:

| Dấu thật | 0 ms | 1–149 ms | 150–399 ms | từ 400 ms |
|---|---|---|---|---|
| không có dấu | 77 % | 17 % | 5 % | 0,8 % |
| dấu phẩy | 23 % | 11 % | 52 % | 14 % |

Fit cạnh điểm của mạng, trên 524 câu giữ riêng: F1 chỗ có dấu bất kỳ 0,665 → 0,681, riêng dấu phẩy 0,593 → 0,599: độ đúng tăng
0,541 → 0,599, độ tìm được giảm 0,658 → 0,599. Cộng chồng lên điểm của mạng thay vì fit cạnh nó thì dấu phẩy kém đi, vì chữ và
khoảng lặng nói phần lớn cùng một điều.

**Trên máy đang chạy:** `asr` cả nghe lẫn chấm câu, cắt câu 0,23–0,52 giây mỗi lời ghi chú thật 4–16 giây; RAM 400 MB lúc rảnh,
tới 790 MB. `align` nhận chữ có dấu, số, xuống dòng và U+00A0, mỗi từ hiển thị về đúng một từ có mốc, 23–33 giây mỗi lời khi
máy đang học. Sáu lời ghi chú có sẵn quá ít lời để chấm chỗ cắt (hai lời đếm số, bốn lời gần như không ai nói); đọc bằng mắt
12 đoạn 18–31 giây của ViMD, nông dân và cán bộ nói tự nhiên: cắt ở đầu mệnh đề, trước "và", "để", "thì".

**Khoảng lặng nặng bao nhiêu trong chỗ cắt.** Cộng nguyên điều khoảng lặng nói thì người nói ngập ngừng bị cắt vụn ("chủ yếu là
gà, | rồi trâu.", "Và thứ ba đó là do | chưa biết…"). Đo ở dấu câu có thật của LSVSC, phần khoảng lặng nói thêm so với chữ chỉ
là 0,56 của điều nó nói một mình; nhân bảng của chỗ cắt với tỉ lệ ấy:

| | Câu | Trung vị | Dưới 1,2 giây |
|---|---|---|---|
| 12 đoạn ViMD và một lời đếm số, cộng nguyên | 124 | 1,98 s | 18 % |
| như trên, tỉ lệ 0,56 | 118 | 2,09 s | 12 % |
| người làm phụ đề, `val` của `punct/qed1` | 13 510 | 2,09 s | 11 % |

Lời liền mạch của VLSP hầu như không đổi: trung bình 8,7 từ mỗi câu ở cả hai, người 8,6.

**ONNX Runtime 1.30 tự gửi số liệu sử dụng** tới `mobile.events.data.microsoft.com`: container `asr` bản đầu có 3 kết nối HTTPS ra
ngoài trong 5 phút đầu chạy, nội dung không đọc được. `onnxruntime` đi kèm sherpa-onnx 2.0.3 không có đường gửi ấy. Cách chặn ở
KẾ HOẠCH §10.14; sau khi chặn, thử nối ra ngoài từ cả hai container đều hỏng.

## 12. OmniVoice đọc các câu cốt lõi của lệnh, nghe lại bằng Zipformer 30M (19/12, E16-T83)

Bộ nghe là Zipformer 30M của dịch vụ `asr`; đúng là nghe ra nguyên câu, không thừa không thiếu tiếng.

**Bản thử, giọng có sẵn.** 18 câu, 4 giọng có sẵn đầu tiên, tốc độ 0,9 và 1,1: đúng 64/144.

| Giọng | 1,1 | 0,9 |
|---|---|---|
| 00 | 18/18 | 14/18 |
| 01 | 13/18 | 8/18 |
| 02 | 0/18, đoạn nào cũng có một tiếng lạ ở đầu | 0/18 |
| 03 | 9/18 | 2/18, phần lớn đọc lặp câu |

Lỗi chủ yếu không phải đọc sai: 44 đoạn có tiếng lạ ở đầu ("hay pick", "hai phích"), 32 đoạn đọc lặp hay thừa đuôi, 4 đoạn
đọc sai thật. Đọc chậm lặp nhiều hơn.

**Bước `voices`.** 24 giọng có sẵn, mỗi giọng 5 câu ở 1,1: giữ 7 giọng đúng từ 4/5 trở lên, 3 nữ, 4 nam; 120 đoạn nghe mất
6,3 s, tạo mất 291 s.

**Bước `core`, 316 đoạn đầu, đều là giọng nhân bản.** Đúng 288/316 (91%), không đoạn nào có tiếng lạ ở đầu hay đọc lặp. Ba
giọng 83–86/88, một giọng 35/52. Câu kém nhất là "tắt quạt" 7/16 ("cắt quạt", "tách quạt") và "bật quạt" 10/16 ("bạch
quạt"), đúng cặp mạng lệnh hay lẫn (`command.md` §27); các câu khác 10–16 trên 12–16. Một đoạn giọng nhân bản mất khoảng
8 s trên card 4 GB, gấp ba giọng có sẵn, vì OmniVoice đọc cả đoạn mẫu: 47 giọng đủ hai cách viết và hai tốc độ là khoảng 8 giờ.
