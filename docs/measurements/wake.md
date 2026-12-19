# `wake` (E11)

Mục 1–5 đo từ đánh thức "chào mi na" (ADR-0007), đã thay bằng "trợ lý" (ADR-0011); các bài học về mốc, ngưỡng,
âm bản khó và việc phụ CTC dùng tiếp cho từ mới.

## 1. `wake/v1`: lượt học đầu

Run `ml/artifacts/wake/runs/20260929_08b3d06-dirty_b33b0b` (`make wake-train` tại `08b3d06`; phần chưa commit của cây là
`bss`, không đụng `wake`). Split `wake/v1` (`ml/data/splits/wake/v1/SPLIT.md`): 3 466 mẩu dương TTS mô phỏng 8 lượt,
100 giờ lời nói của kho học cộng 370 mẩu gần âm TTS làm âm bản. Mục `train` của `ml/configs/models/wake.yaml`: 20 000
bước, lô 128, 25% cửa sổ dương, cửa sổ 256 bước, seed 20260928. Học hết khoảng 10 phút trên RTX 3050 4 GB.

| Tập | Ngưỡng | Bắt | Báo nhầm |
|---|---|---|---|
| `val`: 118 mẩu dương TTS, 3,76 giờ âm bản đã mô phỏng | 0,975 | **77,1%** (91/118) | 0,80/giờ (3 lần) |
| `test_neg`: Common Voice + VIVOS `test`, 26,49 giờ đã mô phỏng | 0,975 | chưa có `test_pos` | **0,45/giờ** (12 lần) |

Ngưỡng là điểm làm việc chọn trên `val`: bắt nhiều nhất mà báo nhầm ≤ 1/giờ. Giữa các mốc 1 000 bước, bắt trên `val` nhảy
từ 41% tới 77% trong khi loss giảm đều, vì chỉ vài âm bản điểm cao đã đẩy ngưỡng lên 0,915–0,985. Mạng giữ là mốc
18 000. Các âm bản ấy phần lớn là câu đọc số:

| Âm bản `val_neg` | Điểm | Câu |
|---|---|---|
| VIVOSSPK13_229 | 0,994 | sáu mươi bốn sáu mươi lăm |
| VIVOSSPK15_228 | 0,986 | sáu mươi hai sáu mươi ba |
| VIVOSSPK13_256 | 0,983 | đây là vòng đua cuối cùng |
| VIVOSSPK15_223, VIVOSSPK15_238, VIVOSSPK13_239 | 0,93–0,96 | năm/tám mươi hai … ba, tám mươi bốn … lăm |

## 2. `wake/v1` trên bản thu qua board B

`cd ml && uv run --extra train python -m srpipe.tasks.wake.eval board artifacts/wake/runs/20260929_08b3d06-dirty_b33b0b`,
cấu hình mục `eval.board` của `ml/configs/models/wake.yaml`. Phiên của `ml/data/manifests/device/board_b.csv` ở
`pcm_shift` 13: thu 28/09 ở nhà, một người nói (phiếu C001), firmware `capture@contract-v1-368-gc786e8f`. Mỗi phiên đi
qua chuỗi của sản phẩm (`device.listen`: `dsp_afe`, hệ số cân bằng của board, log-mel). Một đoạn là một chuỗi `vad`
liền, nối qua chỗ ngắt ≤ 0,4 s, dài ≥ 0,25 s; điểm của đoạn là đỉnh điểm làm trơn từ đầu đoạn tới 0,3 s sau cuối.

| Phiên | Nói | Khoảng cách, hướng | Đoạn | Trung vị | Đỉnh | ≥ 0,975 | ≥ 0,9 | ≥ 0,85 |
|---|---|---|---|---|---|---|---|---|
| 034 | chào mi na | 1 m, 90° chính diện | 11 | 0,87 | 0,94 | 0 | 5 | 7 |
| 035 | chào mi na, giọng nhỏ | 1 m, 90° | 12 | 0,68 | 0,88 | 0 | 0 | 2 |
| 036 | chào mi na | 1 m, 0° dọc trục mic | 14 | 0,74 | 0,88 | 0 | 0 | 5 |
| 037 | chào mi na | 3 m, 90° | 12 | 0,84 | 0,95 | 0 | 3 | 6 |
| 038 | chào mi na | 3 m, 45° | 11 | 0,74 | 0,94 | 0 | 2 | 2 |
| **Năm phiên từ đánh thức** | | | **60** | **0,77** | | **0** | **10** | **22** |
| 039 | mười cụm gần âm, mỗi cụm hai lần (§3.3) | 1 m, 90° | 20 | | 0,92 | 0 | 1 | 5 |
| 032 | lệnh và cụm gần lệnh ("bật điện", "đóng góp"…) | 1 m, 90° | 11 | | 0,21 | 0 | 0 | 0 |
| 033 | nói tự do | 1 m, 90° | 13 | | 0,28 | 0 | 0 | 0 |

Báo nhầm trên 39 phiên không có từ đánh thức (0,39 giờ: 20 phiên lệnh, 3 phiên âm bản gồm 039, 3 phiên ồn, 13 phiên phát
loa): **0** ở ngưỡng 0,975.

- **Không bắt được lần nào.** Đỉnh mỗi phiên nói đúng từ chỉ 0,88–0,95, dưới ngưỡng 0,975 chọn trên `val`.
- **Hạ ngưỡng không cứu được.** Ở 0,9, bắt 10 đoạn và một cụm gần âm qua. Ở 0,85, bắt 22 đoạn nhưng 5/20 lần đọc cụm gần
  âm cũng qua.
- Phiên nói nhỏ (035) và phiên nói dọc trục mic (036) thấp nhất.
- Mỗi phiên có 11–14 đoạn `vad`, nhiều hơn số lần nói. Các đoạn điểm dưới 0,2 có lẽ là tiếng thở hay tiếng động; chưa
  nghe lại để chắc.

## 3. Nguyên nhân, không dùng bản tự thu để học

Mọi phép dò chấm bằng mạng của §1, bản thu board đi qua cùng chuỗi như ở §2. §3.1, §3.2 và §3.4 chạy bằng script
một lần ngoài repo; chỉ lệnh ở §2 dựng lại được từ repo.

### 3.1 Mức: không phải; phổ lệch cỡ hai nhóm mô phỏng với nhau

Thống kê trên các bước có tiếng (`vad` = 1). Log-mel là log tự nhiên của công suất, một đơn vị ≈ 4,3 dB. Cột dải là
trung bình log-mel của 8 trong 40 dải, trừ đi của mẩu dương mô phỏng.

| Nhóm | Bước có tiếng | Mức | Gain `agc` | Log-mel TB | Chênh 8 dải so với dương mô phỏng |
|---|---|---|---|---|---|
| Thật, "chào mi na" 1 m (034, 036) | 37% | −54 dBFS | +21 dB | −9,78 | +2,1 +1,0 +1,6 −0,7 −0,8 −0,4 +1,1 +0,0 |
| Thật, "chào mi na" 3 m (037, 038) | 32% | −54 dBFS | +19 dB | −9,83 | +2,0 +1,8 +1,6 −0,7 −1,1 −0,6 +0,8 +0,0 |
| Loa phát VIVOS 1 m (040) | 57% | −55 dBFS | +19 dB | −9,26 | −0,4 +0,5 +3,1 −0,5 −0,7 +1,3 +2,6 +1,5 |
| Dương TTS mô phỏng (`train_pos`) | 67% | −57 dBFS | +15 dB | −10,10 | 0 |
| Âm bản kho mô phỏng (`train_neg`) | 78% | −56 dBFS | +22 dB | −8,78 | +1,4 +2,2 +1,8 +1,6 +0,9 +1,2 +1,3 +0,4 |

Giọng thật lệch dương mô phỏng tới 2,1 đơn vị ở các dải thấp, cỡ độ lệch giữa hai nhóm mô phỏng với nhau (tới 2,2);
chưa thử bù riêng từng dải. Dời cả log-mel của bản thu đi một mức cố định không đưa lần nói nào qua ngưỡng:

| Dời | 034: trung vị điểm, số lần ≥ 0,975 | 037: trung vị, số lần ≥ 0,975 | 039: đỉnh |
|---|---|---|---|
| −9 dB | 0,738, 0/11 | 0,758, 0/12 | 0,895 |
| −6 dB | 0,838, 0/11 | 0,817, 0/12 | 0,909 |
| −3 dB | 0,864, 0/11 | 0,825, 0/12 | 0,925 |
| 0 | 0,865, 0/11 | 0,835, 0/12 | 0,922 |
| +3 dB | 0,720, 0/11 | 0,837, 0/12 | 0,919 |

### 3.2 Giọng TTS và giọng người: không phải

Cặp đối chứng: 38 câu VIVOS `test` (5–12 từ, hai câu mỗi người nói), người đọc và TTS đọc lại bằng giọng của mẫu dương
(19 VieNeu, 19 F5), cùng qua đường mô phỏng board hai lượt. Không câu nào có từ đánh thức, nên điểm cao chỉ có thể do
mạng nghe ra "chất TTS".

| Người đọc | Số lượt | Trung vị | Trung bình | Phân vị 90 | > 0,5 | > 0,9 |
|---|---|---|---|---|---|---|
| TTS | 76 | 0,001 | 0,061 | 0,200 | 5% | 0% |
| Người | 76 | 0,001 | 0,049 | 0,151 | 3% | 0% |

### 3.3 Cụm gần âm: nguyên nhân

Phiên 039 đọc mười cụm, mỗi cụm hai lần liền nhau; 20 đoạn `vad` ghép với cụm theo thứ tự và độ dài (cụm hai âm tiết
0,74–0,93 s, ba âm tiết 1,17–1,71 s). Điểm là của lệnh ở §2. Cột "Trong `v1`" là cụm có trong 69 chữ của `synth_neg`.

| Cụm | Trong `v1` | Điểm hai lần |
|---|---|---|
| chào mi | có | 0,65 0,48 |
| mi na | có | 0,84 0,21 |
| mi na ơi | có | 0,03 0,08 |
| chào chị na | có | 0,44 0,05 |
| chào mi nhé | có | 0,06 0,89 |
| **chào minh** | không | **0,86 0,88** |
| **chào mẹ** | không | **0,92 0,89** |
| bang mi na | có | 0,03 0,00 |
| và vi na | có | 0,05 0,02 |
| chào bạn | không | 0,01 0,00 |

- Cụm đã học thì mạng đẩy xuống gần 0 ("mi na ơi", "bang mi na", "và vi na"). "chào" + một âm tiết mở đầu bằng "m" chưa
  từng có trong tập học, và lên 0,86–0,92, ngang đỉnh của giọng thật nói đúng từ (0,88–0,95). "chào bạn" không lên: lỗi nằm ở
  âm đầu "m", không ở mọi cụm "chào X".
- 69 chữ của `synth_neg` chọn theo khoảng cách thành phần âm tiết (`candidates`) và "chào X Y" hay gặp. Cả hai cách đều
  không sinh ra "chào" + âm tiết "m", hay số đọc "…mươi lăm / ba".
- Mạng hầu như không gặp cụm gần âm: 370 mẩu ngắn giữa 122 483 âm bản dài 100 giờ, cửa sổ rút theo độ dài, nên chỉ
  khoảng 0,1% cửa sổ âm là cụm gần âm. Loss vẫn thấp dù mạng không phân biệt chúng.

### 3.4 Tốc độ đọc: không phải, giữ mẩu đọc nhanh

Độ dài phần có tiếng: mẩu dương TTS trung vị 1,06 s (phân vị 5 / 25 / 75 / 95: 0,63 / 0,85 / 1,22 / 1,59 s; F5 ở tốc độ
0,85 / 1,0 / 1,15 là 1,18 / 1,01 / 0,88 s; VieNeu 1,06 s), giọng thật trên board trung vị 1,19 s (48 đoạn `vad`, có thể lẫn
đoạn không phải lần nói; 1,12–1,27 s phân vị 25–75). Dưới 0,5 s chỉ có ≤ 1% mẩu mỗi nhóm.

Học lại `wake/v1` cùng seed và số bước, bỏ 7 164 trên 27 728 mẩu dương đã mô phỏng (26%) có tiếng ngắn hơn 0,85 s, rồi
chấm trên board bằng cùng hàm của §2:

| | Bắt trên `val` | Ngưỡng | Trung vị 60 đoạn từ đánh thức | Đỉnh của chúng | Đỉnh 039 |
|---|---|---|---|---|---|
| `wake/v1` | 77,1% | 0,975 | 0,77 | 0,95 | 0,92 |
| Bỏ mẩu đọc nhanh | 60,2% | 0,925 | 0,54 | 0,82 | 0,85 |

Bỏ mẩu đọc nhanh hạ điểm của cả giọng thật lẫn cụm gần âm mà không tách chúng ra, nên không phải nguyên nhân và mẩu
đọc nhanh được giữ.

Cách sửa là âm bản khó của `wake/v2`, ở KẾ HOẠCH §3.11.

## 4. `wake/v2`: âm bản khó

`make wake-synth` phần `hard`, rồi split `wake/v2` (`ml/data/splits/wake/v2/SPLIT.md`); năm file của `wake/v1` giữ
nguyên sha256 nên bản mô phỏng của chúng là liên kết cứng. Bộ TTS `synth_hard` đọc 101 cụm, mỗi cụm 4 giọng VieNeu và
3 giọng F5; giữ theo luật của âm bản gần âm (`tts_engines.md` §3: nghe đúng chữ, cách "chào mi na" hơn 15,40 nat):

| Họ | Cụm | Mẩu | Nghe đúng chữ | Giữ |
|---|---|---|---|---|
| chào {x} | 28 | 196 | 101 | 101 |
| chào mi {x} | 30 | 210 | 50 | 32 |
| chào {x} na | 28 | 196 | 73 | 66 |
| {x} mi na | 15 | 105 | 53 | 50 |
| **Tổng** | **101** | **707** | **277** | **249** |

Mẩu nghe sai chữ phần lớn vẫn là âm bản dùng được ("chào và" nghe thành "chào bà", "chào mà" thành "chào má") và
cách "chào mi na" 20–50 nat, nhưng luật hiện tại bỏ chúng. `train_hard` có 2 590 mẩu, 4,19 giờ: 241 mẩu `synth_hard`,
370 mẩu `synth_neg`, 1 979 câu kho học khớp một mẫu của `split.hard`; mô phỏng 4 lượt. `val_hard` chỉ giữ 8 mẩu
`synth_hard` mà `val_neg` chưa có.

Hai run cùng split, seed và số bước, chỉ khác số kênh: `20260929_4f8d92d-dirty_7d719b` (32) và
`20260929_8aa9737-dirty_f578c6` (`--set model.channels=64`). Board chấm bằng lệnh của §2.

| | `wake/v1`, 32 | `wake/v2`, 32 | `wake/v2`, 64 |
|---|---|---|---|
| Loss cuối | 0,049 | 0,054 | 0,025 |
| Mốc giữ | 18 000 | 3 000 | 5 000 |
| Ngưỡng chọn trên `val` | 0,975 | 0,785 | 0,830 |
| Bắt trên `val` (TTS) | 77,1% | 93,2% | 94,1% |
| Báo nhầm `test_neg` ở ngưỡng ấy | 0,45/giờ | **2,34/giờ** (62 lần) | **1,89/giờ** (50 lần) |
| Board, 60 đoạn "chào mi na": trung vị / phân vị 75 / đỉnh | 0,77 / 0,88 / 0,95 | **0,21 / 0,38 / 0,67** | **0,14 / 0,27 / 0,71** |
| Board, "chào minh" hai lần | 0,86 0,88 | 0,27 0,18 | 0,16 0,28 |
| Board, "chào mẹ" hai lần | 0,92 0,89 | 0,22 0,15 | 0,05 0,01 |
| Board, "chào mi" / "mi na" | 0,65 0,48 / 0,84 0,21 | 0,49 0,13 / 0,57 0,22 | 0,16 0,01 / 0,03 0,01 |
| Board, lệnh và nói tự do, đỉnh | 0,28 | 0,15 | 0,16 |
| Board, lần nói qua ngưỡng / báo nhầm trên 39 phiên | 0 / 0 | 0 / 0 | 0 / 0 |

- **Âm bản khó tổng quát được**: "chào mẹ", "chào minh" không có trong tập học mà vẫn tụt từ ~0,9 xuống ≤ 0,28.
- **Nhưng giọng thật nói đúng từ tụt theo**, từ trung vị 0,77 xuống 0,21 và 0,14, và lại chồng lên cụm gần âm ở mức
  thấp hơn. Mạng bị ép phân biệt tinh hơn thì bám vào "chào mi na" kiểu TTS; giọng thật nằm ngoài vùng ấy. Mẫu dương
  toàn TTS là giới hạn gốc (KẾ HOẠCH §3.11).
- **64 kênh không giúp**: khớp tập học chặt hơn (loss 0,025 so với 0,054), bắt trên `val` TTS ngang, nhưng điểm giọng
  thật còn thấp hơn. Thiếu là thiếu dữ liệu giọng thật, không phải sức chứa.
- **Cách chọn mốc và ngưỡng không tin được**: `val` có 3,76 giờ âm bản, "≤ 1 lần/giờ" là ≤ 3 lần, nên ngưỡng do câu
  âm bản thứ 4 quyết định và nhảy 0,785–0,95 giữa các mốc. Giữ mốc có tỉ lệ bắt cao nhất trong 20 lần đo nhiễu là giữ
  lần may: mốc 3 000 và 5 000, còn ở đầu lịch học, và ngưỡng của chúng cho 1,9–2,3 lần/giờ trên `test_neg`.

## 5. `wake/v3`: mốc cuối, `val` lớn hơn, việc phụ CTC

Split `wake/v3` (`ml/data/splits/wake/v3/SPLIT.md`): dữ liệu học y hệt `wake/v2`; 40% người nói Common Voice rời
`test_neg` sang `val_neg`, nên `val_neg` 10,92 giờ và `test_neg` 19,33 giờ đã mô phỏng. Mỗi run giữ trọng số của bước
cuối và lưu mọi mốc chấm ở `checkpoints/`. Việc phụ CTC (KẾ HOẠCH §3.11): 32 câu người thật mỗi bước, trọng số 0,1,
117 981 câu của `train_neg`. Ba run cùng seed và số bước; board chấm bằng lệnh của §2.

| | v3, 32, không CTC | v3, 32, CTC | v3, 64, CTC |
|---|---|---|---|
| Run | `20260929_5ad9f0c-dirty_8e233b` | `…_a74c64` | `…_0801aa` |
| Mất mát CTC cuối, mỗi đơn vị | | 2,12 | 1,82 |
| Ngưỡng chọn trên `val` | 0,940 | 0,895 | 0,925 |
| Bắt trên `val` (TTS) / báo nhầm `val` | 83,1% / 0,92 lần/giờ | 86,4% / 0,55 | 94,1% / 0,92 |
| Báo nhầm `test_neg` ở ngưỡng ấy | 1,09/giờ (21 lần) | 1,50/giờ (29 lần) | 1,50/giờ (29 lần) |
| Board, 60 đoạn "chào mi na": trung vị / phân vị 75 / đỉnh | 0,48 / 0,68 / 0,98 | 0,38 / 0,57 / 0,84 | **0,71 / 0,86 / 0,95** |
| Board, qua ngưỡng đã chọn | 2 | 0 | 5 |
| Board, "chào minh" / "chào mẹ" | 0,05 0,09 / 0,02 0,03 | 0,05 0,06 / 0,10 0,04 | 0,43 0,24 / 0,02 0,00 |
| Board, "chào mi nhé" hai lần | 0,06 0,77 | 0,05 0,74 | 0,03 **0,93** |
| Board, lệnh và nói tự do, đỉnh | 0,47 | 0,05 | 0,02 |

Đoạn qua ngưỡng / số lần đọc cụm gần âm của 039 qua ngưỡng, quét ngưỡng trên cùng các đoạn:

| Ngưỡng | v1 | v3, 32, không CTC | v3, 32, CTC | v3, 64, CTC |
|---|---|---|---|---|
| 0,5 | 45 / 7 | 29 / 1 | 22 / 1 | 38 / 1 |
| 0,6 | 41 / 7 | 21 / 1 | 12 / 1 | 34 / 1 |
| 0,7 | 38 / 6 | 15 / 1 | 7 / 1 | 30 / 1 |
| 0,8 | 25 / 6 | 8 / 0 | 2 / 0 | 22 / 1 |
| 0,9 | 10 / 1 | 2 / 0 | 0 / 0 | 7 / 1 |

- **Mốc cuối thay mốc may** là thay đổi lớn nhất giữa v2 và v3 32 không CTC (cùng dữ liệu): giọng thật trung vị 0,21 lên
  0,48; ngưỡng chọn trên `val` 10,92 giờ đoán đúng `test_neg` (0,92 so với 1,09 lần/giờ) thay vì lệch gấp ba.
- **CTC ở 32 kênh không giúp**: mạng dè dặt với mọi thứ, giọng thật cũng tụt; mất mát CTC 2,12 cho thấy thân mạng không
  đủ sức gánh hai việc.
- **CTC ở 64 kênh là cấu hình tốt nhất đến giờ**: giọng thật gần mức của v1 (≥ 0,7 ở 30/60 đoạn so với 38) trong khi cụm
  gần âm chỉ còn một lần qua (v1: 6–7), lời nói thường ≤ 0,02. Mỗi cấu hình mới chạy một seed trên một người nói, nên
  chênh giữa các cột chưa tách được khỏi dao động giữa các lần học.
- **Lần qua còn lại là "chào mi nhé"**, lần đọc thứ hai. PhoWhisper nghe lần ấy là "chào my nhé" (cách "chào mi na"
  15,9 nat) còn lần thứ nhất là "chào đi nhé", nên đây là cụm gần âm thật, chỉ khác âm tiết cuối. Tập học gần như không
  có họ này: trong 80 mẩu TTS "chào mi n…" của `synth_neg` và `synth_hard` chỉ 6 mẩu được giữ, vì luật chọn bỏ mẩu nghe
  sai chữ và mẩu cách "chào mi na" dưới 15,40 nat, đúng vùng của cụm ấy.

## 6. Cuối từ của mẫu dương: căn cưỡng bức và khoảng lặng TTS (29/09)

Nhãn của một mẫu dương đặt ở cuối mẩu (KẾ HOẠCH §3.11), nên mẩu phải dừng ngay sau âm cuối của từ đánh thức.
Mục này đo hai chỗ lệch: khoảng lặng TTS để lại sau từ, và độ đúng của mốc cuối từ khi cắt câu thật trong kho.

**Khoảng lặng TTS.** Mẩu dương "chào mi na" của `synth_pos` (một mẩu trong mười), bước 16 ms, âm tính là còn trong
40 dB so với bước to nhất:

| Bộ | Mẩu | Dài p5 / p50 / p95 (s) | Lặng đầu (s) | Lặng cuối (s) |
|---|---|---|---|---|
| VieNeu | 158 | 0,80 / 1,04 / 1,36 | 0,00 / 0,05 / 0,08 | 0,00 / 0,16 / 0,39 |
| F5 | 214 | 0,59 / 0,97 / 1,64 | 0,08 / 0,21 / 0,69 | 0,00 / 0,00 / 0,18 |

Nhãn đặt ở cuối mẩu nghĩa là với VieNeu, nhãn trễ trung vị 0,16 s sau từ, có mẩu tới 0,4 s.

**Mẩu ghép có đáp án.** 120 mẩu TTS ấy, cắt ở cuối âm, đặt sau 0,3–1,0 s lặng, rồi hoặc để lặng 0,5 s ("đứng một
mình"), hoặc nối ngay một câu VIVOS train đã bỏ lặng đầu ("có từ nói nối sau"), hai phần cùng mức RMS. Đáp án là
cuối âm của mẩu TTS. Bộ căn: Montreal Forced Aligner 3.4 (image Docker `v3.4.2`), mô hình âm học và từ điển
`vietnamese_mfa` 3.0.0, lời đã chuẩn hoá. 464 mẩu (240 ghép và 224 câu thật) căn trong 37 s với 8 tiến trình; mọi
mẩu đều căn được.

Mốc cuối "na" của bộ căn trừ đáp án, tính theo ngưỡng của đáp án (âm tụt bao nhiêu dB dưới đỉnh):

| Mẩu | Đáp án | p5 | p50 | p95 | Sớm > 0,1 s | Muộn > 0,1 s |
|---|---|---|---|---|---|---|
| đứng một mình | −15 dB | −0,070 | +0,031 | +0,189 | 3% | 23% |
| đứng một mình | −25 dB | −0,111 | +0,002 | +0,140 | 6% | 11% |
| đứng một mình | −30 dB | −0,124 | −0,005 | +0,098 | 7% | 5% |
| đứng một mình | −40 dB | −0,174 | −0,022 | −0,004 | 10% | 0% |
| có từ nói nối sau | −30 dB | −0,160 | −0,016 | +0,028 | | |
| có từ nói nối sau | −40 dB | −0,202 | −0,038 | −0,002 | | |

Bộ căn đặt cuối từ ở lúc âm tụt khoảng 30 dB (lệch trung vị 5–16 ms). Đáp án −40 dB tính thêm đuôi rất nhỏ nên muộn
hơn bộ căn vài chục ms. Khi có từ nói nối sau, sai số lệch về phía sớm, 5% sớm hơn 0,16 s.

**Mốc đầu từ.** 120 mẩu khác: một câu VIVOS train đã bỏ lặng cuối, nối ngay một mẩu TTS "chào mi na" đã bỏ lặng hai
đầu; đáp án là chỗ nối. Mốc đầu "chào" trừ đáp án: p5 / p25 / p50 / p75 / p95 = −0,032 / −0,022 / −0,014 / −0,006 /
+0,012 s. Mốc đầu chuẩn hơn mốc cuối nhiều.

**Mẩu cắt chỉ lấy hai tiếng.** Mép cắt so với chỗ nối, tức đáp án −40 dB:

| Mép | Cách cắt | Lệch ≤ 20 ms | Lệch ≤ 40 ms | Cụt từ | Dính từ bên cạnh > 30 ms |
|---|---|---|---|---|---|
| đầu | **đúng mốc** | **66%** | **93%** | 4% quá 30 ms | **9%** |
| đầu | mốc − 0,01 s | 29% | 87% | 4% quá 30 ms | 30% |
| cuối | đúng mốc | 23% | 47% | 44% quá 50 ms | 2% |
| cuối | mốc + 0,02 s | 42% | 63% | 29% quá 50 ms | 3% |
| cuối | **mốc + 0,03 s** | **42%** | **68%** | **27% quá 50 ms** | **7%** |
| cuối | mốc + 0,05 s | 32% | 61% | 24% quá 50 ms | 25% |

"Cụt quá 50 ms" ở mép cuối tính tới đáp án −40 dB, nên gồm cả đuôi rất nhỏ dưới −30 dB. Dời mép cắt về chỗ âm nhỏ nhất
trong ±0,1 s quanh mốc không hơn: mép cuối trung vị về 0 nhưng tản rộng hơn (p5 / p95 −0,162 / +0,072 s), mép đầu tệ đi
(p5 −0,101 s).

**Câu thật khác mẩu ghép ở mép đầu.** Cắt 224 câu kho từ đúng mốc đầu "trợ" đến mốc cuối "lý" + 0,03 s, vuốt 10 ms hai
mép, đệm 0,3 s lặng hai đầu như đường mô phỏng đặt mẩu, rồi cho PhoWhisper nghe: chỉ 107 mẩu ra đúng "trợ lý". Phần còn
lại nghe ra cả từ đứng trước ("chị trợ lý" 11, "những trợ lý" 11, "cựu trợ lý" 8, "các trợ lý" 5): trong lời nói liền,
nguyên âm của từ trước chạy vào quãng ngậm của "tr", điều mẩu ghép không có. Không đệm lặng thì 133 mẩu đúng, nhưng
PhoWhisper ghi "unk" cho mẩu âm lạ đầu mẩu, nên phép nghe có đệm mới là phép đo đúng. Dời mép đầu vào trong "tr":

| Mép đầu | Nghe đúng "trợ lý" |
|---|---|
| đúng mốc | 107 / 224 |
| mốc + 0,02 s | 163 |
| mốc + 0,04 s | 182 |
| mốc + 0,06 s | 182, bắt đầu mất "trợ" (nghe ra "lý" 6) |
| mỗi câu thử lần lượt 0 / 0,02 / 0,04 / 0,06 s, lấy lần đầu nghe đúng | **205** |

Chọn: **mép đầu thử lần lượt dời 0 / 0,02 / 0,04 / 0,06 s, mép cuối mốc + 0,03 s** (mục `cut` của
`configs/common/extract.yaml`), mẩu chỉ được giữ khi PhoWhisper nghe ra đúng "trợ lý", không thừa tiếng nào.
`data corpus` giữ **205 / 224**: Bud500 180, VLSP 24, FPT 1,
dài 0,30 / 0,39 / 0,58 s (p5 / p50 / p95); độ dời dùng 0 s ở 107 mẩu, 0,02 s ở 61, 0,04 s ở 24, 0,06 s ở 13. Mẩu TTS
dừng ở bước cuối còn trong **40 dB** (`split.tts_pos`), đúng đáp án các mép trên được đo theo. Hai mép mọi câu vuốt
10 ms (`talker.edge_ramp_s`).

**Câu thật.** Cả 224 câu kho học nói "trợ lý" đều căn được, tìm thấy "trợ lý" ở cả 224. Độ dài hai âm tiết p5 / p50 /
p95 là 0,25 / 0,38 / 0,58 s.

**Bao nhiêu giọng.** Đếm trên 218 câu, những câu PhoWhisper nghe ra "trợ lý" khi cắt kèm 2 s ngữ cảnh trước từ. Các
kho không có mã người nói, nên đếm bằng vân giọng (Resemblyzer, GE2E) của câu nguyên, cosin giữa hai mẩu. Hiệu chuẩn trên VIVOS train, 30 người × 6 câu: cùng người 0,727 / 0,867 / 0,944
(p5 / p50 / p95), khác người 0,500 / 0,635 / 0,785; gom cụm liên kết trung bình ở 0,8 ra 40 cụm cho 30 người, ở 0,75 ra
23 cụm và gộp nhầm. Trên 218 mẩu: cosin giữa hai mẩu 0,451 / 0,638 / 0,815, ngang hai người khác nhau của VIVOS; gom ở
0,8 ra **97 giọng**, giọng lớn nhất 15 mẩu (7%), năm giọng lớn nhất 31%. 8,1% cặp đạt 0,8, tức khoảng 6% cặp cùng
giọng theo tỉ lệ của VIVOS, nên kể cả khi dồn cả vào một người thì người ấy cũng chỉ giữ tối đa 25% số mẩu. Tên hay đứng
sau "trợ lý" ("minh" 8, "quân" 7, "nam" 6) cho thấy vài truyện audio góp mỗi truyện một cụm giọng.

**Mốc từ của PhoWhisper không dùng.** Chế độ mốc từng từ (chú ý chéo, kernel eager) trên card 4 GB đầy bộ nhớ (3,9 GB)
và tràn sang RAM: 240 mẩu ghép chưa xong sau 25 phút, tức hơn 6 s mỗi mẩu, nên không có số. Theo WhisperX (Bain và
cộng sự, 2023), mốc từ của Whisper kém căn cưỡng bức, và họ cũng căn lại bằng mô hình âm vị.

**Luật lặng hai bên giữ khoảng 1% (01/10).** Đếm trên bản ghi bước cắt của `hf_extract` (36 552 câu đã tải và cắt). "Tìm
thấy" là chỗ nói cụm mà bộ căn đặt được mốc, "cách" là chỗ bộ căn đặt từ trước và sau cách mốc ≥ 80 ms, "lặng" là chỗ có
thêm quãng lặng ≥ 80 ms mỗi bên, "giữ" là mẩu PhoWhisper nghe ra đúng cụm.

| Cụm | Câu | Trong đó kho trên đĩa | Tìm thấy | Cách | Lặng | Giữ |
|---|---|---|---|---|---|---|
| dừng lại | 14 428 | 944 | 14 584 | 596 | 150 | 142 |
| mở cửa | 11 675 | 756 | 11 832 | 354 | 78 | 76 |
| đóng cửa | 7 122 | 353 | 7 182 | 250 | 63 | 57 |
| trợ lý | 2 155 | 224 | 2 224 | 89 | 26 | 25 |
| bật đèn | 731 | 63 | 736 | 25 | 14 | 11 |
| tắt đèn | 612 | 64 | 616 | 62 | 33 | 34 |
| giảm âm lượng | 46 | 22 | 47 | 2 | 4 | 3 |
| bật quạt | 40 | 3 | 43 | 4 | 2 | 2 |
| tăng âm lượng | 39 | 17 | 39 | 2 | 1 | 1 |
| tắt quạt | 7 | 2 | 7 | 0 | 2 | 1 |

Cột "lặng" có chỗ lớn hơn "cách" vì bản ghi chia đều số đếm cho các cụm cùng câu. Các cụm hầu như luôn nằm giữa câu,
nên luật giờ chỉ bắt lặng ở mép sau (KẾ HOẠCH §3.11). Audio của các câu Hugging Face đã xóa sau lần cắt ấy, nên chỉ kho
trên đĩa cắt lại được ngay.

## 7. Phễu cắt "trợ lý" của `hf_extract` (13/10)

Đếm trên bản ghi cắt của `hf_extract` (`cache/extract/hf_extract/cut/`, mỗi câu một bản ghi). Chỉ tính câu nói mỗi
"trợ lý", luật `sides: after`.

| Bước | Câu | Rơi ở đâu |
|---|---|---|
| Khớp chữ khi quét | 3 336 | |
| Đã tải và đưa vào bộ căn | 2 149 | YODAS2 939 (đang hoãn, 2,1 TB), ba kho đã bỏ khỏi cấu hình 248 |
| Bộ căn tìm thấy cụm | 2 145 | |
| Từ sau cách mốc cuối ≥ 80 ms | 129 | 59 bản ghi cũ hơn không có trường này |
| Có quãng lặng thật sau cụm | 41 | |
| Giữ | 40 | `cut.hear` tắt |

Theo chữ đứng sau "trợ lý" trong lời của câu:

| Sau cụm | Câu | Cách ≥ 80 ms | Lặng | Giữ |
|---|---|---|---|---|
| Từ khác nói liền | 1 990 | 84 | 37 | 36 |
| Hết câu | 116 | 41 | 1 | 1 |
| Dấu câu | 38 | 4 | 3 | 3 |

- **94% chỗ nói "trợ lý" nằm trong cụm danh từ dài hơn:** "của" theo sau 385 lần, "ảo" 128, "cho" 79, "tổng" 45,
  "phó" 45, "bộ" 44, "ngoại" 36. Luật ngắt hơi loại chúng, đúng như luật định.
- **Câu kết thúc bằng "trợ lý" gần như mất hết.** Phép thử mức cần 80 ms lặng sau khoảng đệm 30 ms, mà audio của các
  kho thường dừng sát sau từ cuối.
- **Dấu phẩy sau "trợ lý" hiếm khi thành khoảng cách ở bộ căn:** 4 trong 38 câu.
- Từ đây, kho `hf_wake` cắt mọi chỗ bộ căn tìm thấy cụm và ghi mẩu nào có quãng lặng (KẾ HOẠCH §3.11).

**Đếm trên `hf_wake`** (13/10, `scan` 64 phút trên 26 kho, 5 782 phần văn bản):
- các kho của `hf_extract`, trừ `nampdn-ai/vietspeech` và `LanguaMan/vieneu-tts-140h-dataset`: `.arrow` của chúng (476 và
  20 GB) phải tải trọn mới có lời;
- trừ cả `bud500`, đã xoá.

| Cụm | Câu | Giọng thật | Trong YODAS2 (audio 2,1 TB, đang hoãn) | Ngoài YODAS2 |
|---|---|---|---|---|
| "trợ lý" | 2 898 | 2 754 | 939 | 1 959 |
| "vừng ơi" | 17 | 16 | 8 | 9 |

- "vừng ơi" gần như chỉ có trong "Vừng ơi mở ra" của truyện Alibaba, tên nhà hàng "Vừng Ơi", hay "muối vừng". Cắt hết
  cũng chỉ ~16 mẩu giọng thật, không đủ học một từ đánh thức.

**Cắt thử `hf_wake`, mép rộng 50 ms, không có bộ nghe** (13/10): 44 câu, mọi chỗ bộ căn thấy cụm đều cắt. PhoWhisper
(`asr_fast`) nghe lại từng mẩu, đệm lặng hai đầu:
- "trợ lý" trơn: 15/40;
- mang đuôi từ trước: 18/40, như "cô trợ lý", "chị trợ lý", "phó trợ lý", "hỗ trợ lý";
- mang đầu từ sau: 5/40, như "trợ lý giáo", "trợ lý do";
- bộ căn lệch hẳn: 5/40, như "ly", "chợ ly", "tới chợ lấy".

Chủ repo nghe và bác cả lô. Giữa câu, từ trước chạy sát vào "trợ", nên 50 ms trước mốc đầu đã có tiếng của nó. Cách cắt
đổi sang thử nhiều mép quanh mốc, giữ mép đầu tiên bộ nghe nghe ra đúng cụm (KẾ HOẠCH §3.11).

**Cắt thử lần 2, nhiều cách cắt và bộ nghe** (13/10, `86038f5`), trên đúng các câu ấy:
- bộ nghe giữ 36/40 mẩu "trợ lý";
- 18 mẩu rộng thêm 30 ms mỗi bên, 10 mẩu cắt sát mốc đầu, 6 mẩu ăn vào trong mốc đầu 30 ms, 4 mẩu ở quãng lặng thật.
- Chủ repo nghe và vẫn bác.
- Mức 10–30 ms sát mép, dưới đỉnh của mẩu (trung vị; mẩu to nhất):

| Mẩu | Mép đầu | Mép cuối |
|---|---|---|
| Ở quãng lặng thật (4) | −64 dB; −35 dB | −42 dB; −29 dB |
| Cắt giữa câu (32) | −21 dB; −2 dB | −13 dB; −0,7 dB |

- **Giữa câu, mép nằm giữa tiếng nói:** người nói không ngừng ở ranh giới từ, nên cắt ở đâu mẩu cũng mở và đóng giữa
  một nguyên âm, nghe như bị chặt.
- **Bộ nghe không thấy lỗi này:** PhoWhisper vẫn đoán ra cụm nhờ ngữ cảnh.
- Mẩu nghe được chỉ có ở chỗ người nói ngắt hơi, đúng như luật của `hf_extract`.

**Cắt thử lần 3, luật ngắt hơi, hết câu tính là quãng nghỉ** (13/10, `affc8b1`, chỉ "trợ lý" từ `c7a977c`). 191 câu
từ 19 kho, 25 phút cả tải, căn và cắt:

| Bước | Chỗ "trợ lý" |
|---|---|
| Bộ căn tìm thấy | 192 |
| Từ sau cách mốc cuối ≥ 80 ms | 32 |
| Có quãng lặng sau cụm, hoặc lặng tới hết câu | 13 |
| Giữ (`cut.hear` tắt) | 13 (7%), từ 5 kho |

- Mẩu dài 0,56 / 0,65 / 0,88 s (p5 / p50 / p95).
- Lặng giữ lại trước cụm 30 / 40 ms (p5 / p50), sau cụm 62 / 150 ms.
- Chỗ của 13 mẩu: 5 ở cuối câu, 3 trước dấu câu, 5 giữa câu nhưng người đọc ngắt hơi thật. 2 mẩu cuối câu, lặng sau
  50 và 70 ms, chỉ qua được nhờ luật hết câu.
- **Ước cho cả kho, nếu giữ tỉ lệ 7%:** 1 959 câu ngoài YODAS2 và 369 câu trong 100 GB YODAS2 cho chừng 160 mẩu.

Chủ repo nghe 13 mẩu: chỉ 3 mẩu `thivux/phoaudiobook` nghe ổn, 10 mẩu kia nghe như chỉ có "lý". PhoWhisper nghe lại
từng mẩu, đệm lặng hai đầu:

| Mẩu | Lặng trước mốc đầu | 30–60 ms đầu mẩu, dưới đỉnh | PhoWhisper nghe |
|---|---|---|---|
| 3 mẩu `thivux` | 150–160 ms | −60 dB | "trợ lý" ×3 |
| 10 mẩu kia | 30–70 ms | 0 đến −10 dB | đuôi từ trước + "trợ lý" ×5 ("có", "cám", "cổ", "bạn", "các đoàn"), "chợ lý", "xử lý", "trợ lý" ×3 |

- **`sides: after` để mép đầu rơi vào đuôi từ trước:** không có quãng nghỉ trước cụm thì mẩu bắt đầu 30 ms trước mốc đầu
  bộ căn đặt. Ở hai mẩu soi kỹ, mốc ấy còn sớm hơn chỗ khép miệng của "tr" 20–30 ms.
- Mẩu nghe được là mẩu có lặng thật ở **cả hai** phía.

**Cận trên của cắt vào chỗ khép miệng** (13/10). Tải lại đúng 191 câu ấy, căn lại (192 chỗ "trợ lý"). Mỗi mép cần một
quãng ≥ 30 ms toàn khung dưới đỉnh cụm Q dB. Quãng trước cụm kết thúc trong khoảng 80 ms trước tới 100 ms sau mốc đầu;
quãng sau cụm bắt đầu trong khoảng 20 ms trước tới 80 ms sau mốc cuối. Quãng ấy có thể là:
- chỗ ngắt hơi;
- chỗ khép miệng của "tr", hay của phụ âm tắc mở đầu từ sau;
- đầu, cuối file.

Mẩu bắt đầu và kết thúc giữa quãng ấy.

| Hai mép | Mẩu | Kho | PhoWhisper nghe khác "trợ lý" |
|---|---|---|---|
| Ngắt hơi ≥ 80 ms cả hai phía (như 3 mẩu `thivux`) | 3 (1,6%) | 1 | 0 |
| Q = 30 dB | 18 (9%) | 8 | 3: "chợ lý" / "chợ lí", cùng một kho |
| 25 dB ≤ Q < 30 dB | 16 (8%) | 8 | 2: "chợ liệ", "chịu nghị" |
| 20 dB ≤ Q < 25 dB | 20 (10%) | 10 | 5: "chợ liếc", "chợ ly", "chuyện ly", "triệu lý", "xử lý" |

- **Nền ồn chặn phần lớn:** nền của câu (p5 mức khung) dưới đỉnh cụm 73 / 37 / 21 dB (p10 / p50 / p90). Ở câu ồn,
  chỗ khép miệng không bao giờ xuống tới 25–30 dB.
- 18 trong 192 chỗ "trợ lý" đứng đầu file; 7 trong số đó có quãng lặng trước đủ 30 ms ở mức 30 dB.
- Từ sau mở bằng "c": 7/20 chỗ có quãng khép miệng đủ 30 ms ở mức 30 dB.
- **Mốc đầu có khi sớm hơn chỗ khép miệng của "tr" 50 ms.** Cửa sổ chỉ tới 60 ms sau mốc đầu thì ở một câu bắt nhầm
  chỗ khép miệng của "c" trong "có" đứng trước, và PhoWhisper nghe ra "có trợ lý". Nới tới 100 ms là hết.
- **Chủ repo nghe ba mức:** 20 dB và 25 dB tệ. Ở 30 dB chỉ vài mẩu nghe tạm ổn, còn lại vẫn tệ. Cắt ở chỗ khép miệng
  không cứu được cụm nói liền trong câu.

**Trần của kho Hugging Face theo luật sạch** (13/10): ngắt hơi thật ở cả hai phía, như 3 mẩu `thivux` nghe ổn.

| Kho | "trợ lý" khi quét | Trong lần thử 3 | Ngắt hơi cả hai phía |
|---|---|---|---|
| `thivux/phoaudiobook` (sách nói, nhân vật gọi "Trợ lý, …") | 317 | 17 | 3 |
| YODAS2, `gigaspeech2`, ba kho YouTube | 1 788 | 53 | 0 |
| 14 kho còn lại | 793 | 122 | 0 |

- Cả kho cho tối đa chừng 50 mẩu sạch, gần hết của một kho sách nói. Không đủ để học từ đánh thức.
- Chủ repo dừng việc trích "trợ lý" từ Hugging Face ngày 13/10.
- Bốn cách cắt giữa câu đều bị bác: mép rộng, bộ nghe chọn mép, chỉ ngắt hơi sau cụm, mép ở chỗ khép miệng.
  Ở các kho này người nói hầu như không bao giờ ngắt hơi quanh "trợ lý". Đây là giới hạn của dữ liệu, không phải của
  luật cắt.

## 8. Từ tạm "on": nhịp học trên `wake/on1` (29/10)

`processed/wake/on1` dựng xong 16:31: 7 file, `train_neg` 233 shard 3,8 GB float16, `train_pos` 0,36 GB,
`val_neg` 0,76 GB và `test_neg` 1,4 GB float32. RAM của WSL là ~9,9 GB.

| Lượt (`make wake-train`) | Đặc trưng nằm ở | RAM tiến trình | Nhịp |
|---|---|---|---|
| 16:38, dừng tay | đọc hết vào RAM, `astype` chép thêm | 6,2 GB trước bước đầu, RAM sẵn còn 1,2 GB | chưa tới bước 1 |
| 16:44, dừng ở bước 3 000 | ánh xạ từ ổ E: (`mmap_mode="r"`, `852b233f`) | RAM sẵn 5,9 GB | 1 000 bước mỗi 2–3,6 phút, ~4,6–7,8 bước/s |
| `v3`, `v4` (29/09, 01/10) | RAM | — | 20 000 bước trong 10–12 phút, ~30 bước/s |

- Lượt ánh xạ đọc 11,3 GB từ ổ E: trong 9 phút cho 4,7 GB dữ liệu: page cache không giữ trang ánh xạ qua 9p của WSL
  (`cache=5`), mỗi cửa sổ 40 KB thành chừng mười lần đọc trang. Đọc trước cả file bằng `cat` (62 s) không giúp.
  Tiến trình dùng 81–100% một nhân, GPU 12–42%.
- Ở bước 1 000–3 000 (float, chưa xong lịch học): `val` bắt 85,1–85,9% ở báo nhầm 2,95 lần/giờ.
- Sửa (`b7c67102`): `train` giữ trong RAM (4,08 GB float16, nạp 41 s), `val` và `test` ánh xạ, đọc tuần tự ~110 MB/s.
  Lượt học lại 17:29: 1 000 bước mỗi ~50 s, GPU 77–83%, RAM sẵn ~2,1 GB; 20 000 bước xong 17:44.

**Hai split, cùng `val` và `test`, cùng 20 000 bước** (`val`: 396 mẩu "on" dương, 11,18 giờ âm bản; `test`: 19,33 giờ):

| Split | Âm bản khó `train` | `val` bắt, float | Ngưỡng | `val` báo nhầm/giờ | `test` báo nhầm/giờ |
|---|---|---|---|---|---|
| `on1` | 3 000, mỗi mẩu ~213 lần | 67,7% | 0,975 | 2,42 | 3,67 |
| `on2` | 30 000, mỗi mẩu ~21 lần | **80,1%** | 0,915 | 2,95 | 3,41 |

- `on1` bắt 85–89% ở bước 1 000–6 000 rồi tụt dần về 64–74% từ bước 15 000: thuộc lòng âm bản khó. `on2` giữ 80–90%
  suốt lịch học.
- Thang int8, chấm như chip (bảng ‰, làm trơn số nguyên), ngưỡng thấp nhất giữ báo nhầm `val` ≤ 3 lần/giờ:

| Dòng | `on1`: ngưỡng, `val` bắt, `test` báo nhầm/giờ | `on2`: ngưỡng, `val` bắt, `test` báo nhầm/giờ |
|---|---|---|
| `kl` | 970‰, 73,2%, 3,98 | 930‰, 79,3%, 2,74 |
| `percentile` | 970‰, 73,0%, 3,67 | 925‰, 79,3%, 3,05 |
| `minmax` | 960‰, 78,5%, 3,73 | **920‰, 83,6%, 3,52** |
| `mse` | 970‰, 74,2%, 4,09 | 915‰, 83,3%, 3,16 |

- Deploy `on2` dòng `minmax` (`e8bbdc37`). Nhánh `wake` của `ai_engine` trên board B (`make ai-unit-wake STEP=8`):
  256 khung log-mel thô qua `ai_engine_wake_step`, **0 điểm lệch** `chip_scores`, 2 345 µs lượt chạy mạng, đối chứng
  không `reset` lệch 123.
- Thử sống đầu tiên của chủ repo (18:13, `host-live`): `WAKE` 0,97–0,98 rồi `COMMAND` bật quạt, chụp ảnh, tắt đèn; hai
  lần `WAKE` ra `REJECT PART` và `LOW_SCORE`: cửa sổ mở cho đuôi chữ "on" còn trong câu `vad` đưa máy về `NGHE`. Sửa
  ở `4e53f4da`; chưa đo lại.
- Thử sống thứ hai (18:36–18:47, `on2` ở 920‰, `LENH` không tính lần vượt ngưỡng): 72 `WAKE`. Số in trong sự kiện
  `WAKE` là điểm ở bước đầu tiên vượt ngưỡng, không phải đỉnh của chữ. Làm tròn 0,01, `on1` ở 960‰ in cao hơn ngưỡng
  0 / 0,01 / 0,02 / 0,03 ở 15 / 31 / 15 / 7 trên 68 lần; `on2` ở 920‰ cao hơn 0 … 0,06 ở 19 / 26 / 13 / 9 / 2 / 2 / 1
  trên 72 lần. Hai phân bố cùng dạng, sát ngưỡng: `on2` in thấp hơn vì ngưỡng thấp hơn, số in không đo độ chắc của
  model. Lần nói "on" không ra `WAKE` không có trong sự kiện; so `on1` với `on2` trên giọng chủ repo cần phiên thu qua
  board.
- 18:50 chủ repo bảo hạ ngưỡng: `kws/wake_th` 900‰ qua console, board đọc "after the wake at 900 permille". `on2` dòng
  `minmax` chấm như chip ở ngưỡng thấp hơn (script chẩn đoán chạy một lần; hàng 920‰ khớp `ladder.yaml`):

| Ngưỡng | `val` bắt | `val` báo nhầm/giờ | `test` báo nhầm/giờ |
|---|---|---|---|
| 850‰ | 91,7% | 4,83 | 7,14 |
| 870‰ | 90,2% | 4,56 | 6,16 |
| 880‰ | 88,4% | 4,21 | 5,69 |
| 890‰ | 87,6% | 4,03 | 5,23 |
| **900‰** | **87,1%** | **3,85** | **4,50** |
| 910‰ | 85,6% | 3,22 | 3,93 |
| 920‰ (ảnh) | 83,6% | 2,77 | 3,52 |

- Bước vượt ngưỡng đầu tiên so với cuối chữ "on" (cuối nhãn của 396 mẩu `val_pos`, cùng dòng, cùng cách chấm), số
  dương là trước cuối chữ: 900‰ trung vị 32 ms, p10 −160 ms, p90 176 ms; 920‰ 16 / −160 / 160 ms; 960‰ −16 / −208 /
  144 ms. Hạ 920‰ xuống 900‰ đưa mốc chặn k + 1 của cửa sổ lệnh sớm thêm chừng 16 ms.
- Sau mỗi `WAKE` từ 18:44 (đăng ký lại giọng) tới 19:04, 52 lần: 22 `COMMAND`, 6 không có quyết định nào, 13
  `LOW_SCORE`, 4 `LOW_SYLLABLE` (lúc δ₃ 70‰), 3 `LOW_MARGIN`, 3 `PART`, 1 `SPEAKER`. Console 19:02–19:04: cửa sổ lệnh
  đầu tiên bắt đầu ở k + 1 và dài 112–131 bước; khi tiếng nói liền, `LENH` kéo dài, cửa sổ bị cắt ở 233 bước và quyết
  định ra 3,5 s sau khi câu đóng.
- 19:09:46 board B ngừng quyết định sau 7 phút nói thử: `COMMAND` bật đèn rồi `WAKE` ở bước 27 228 trong câu đang có
  cửa sổ, từ đó không `WAKE` nào, mọi câu "window queue full" tới khi khởi động lại 19:13. Cửa sổ thứ hai mở chồng lên
  cửa sổ đang mở, cái đầu không bao giờ đóng nên chặn hàng đợi 4 cửa sổ. Sửa ở `3115469d`, nạp 19:16.
- Sau bản sửa, 19:16–19:30, δ 300 / 10 / 65 535, 900‰: 59 `WAKE`, 36 `COMMAND`, 0 không có quyết định, 9 `PART`,
  7 `LOW_SCORE`, 7 `SPEAKER`.
- 22:04, bản chẩn đoán in điểm cao nhất của mỗi lần điểm làm trơn lên quá 300‰ và mỗi câu `vad`: chủ repo nói riêng
  "on" 12 lần, cách nhau 2–3 s, mỗi lần là một câu `vad`. Điểm cao nhất: 912 và 901 (`WAKE`); 909 nói chưa tới 2 s sau
  `WAKE` trước, nên trong `LENH` thành cửa sổ lệnh, `REJECT LOW_SCORE`; 883, 853; 664, 634, 612, 585, 539, 432, 412.
  `on2` ở 900‰ bắt 2/12 lần "on" của chủ repo qua board, 850‰ thì 4/12: giọng thật xa vật liệu học (Speech Commands
  tiếng Anh qua mô phỏng). Không phải firmware treo hay chuỗi làm sạch trôi.
- 22:09, on1 nạp lại vào board B cùng bản chẩn đoán, chủ repo nói "on" lặp lại như trên: 8 trong 11 lần đầu
  `WAKE` ở 960‰, điểm cao nhất 965–999; các lần trượt 906, 948, 802. on1 nghe giọng chủ repo cao hơn on2 rõ.
- Phiên `20261029_home_001` (board B, 200 s, ch0, ch1 và tiếng sạch, chủ repo nói "on" mỗi 2–3 s ở 1 m, có đoạn
  nghỉ ~30 s), on1 hàng `minmax` chấm như chip trên tiếng sạch của board: 38 lần "on", 17 lần ≥ 960, 20 lần ≥ 900,
  25 lần ≥ 800; điểm trải 590–1 000 suốt phiên, 13/23 trong 88 s đầu và 4/16 sau đó ở 960. Cho mỗi lần nói chạy lại
  qua chuỗi làm sạch mới (bản soi gương) từ 3 s trước, điểm lúc cao lúc thấp hơn điểm của board (791 → 707,
  774 → 953, 901 → 672): trạng thái chuỗi không làm điểm tụt; AGC 0–9 dB, DOA 104–118° suốt phiên. Điểm thấp nằm
  trong tiếng của từng lần nói, nên cách sửa là học thêm giọng chủ repo; chỉnh ngưỡng không đủ.
- Chủ repo giữ on2 ở 900‰ (22:41).
- 23:00 chủ repo thấy nói "on" giọng trầm thì ăn, nói to và cao thì tệ dần. Kiểm trên phiên `20261029_home_001`: 41 câu
  `vad` có tiếng nói, 38 câu đo được cao độ (F0 của Praat, trung vị mỗi câu); điểm int8 chấm như chip trên tiếng sạch
  của board, on1 ở 960‰, on2 ở 900‰.
  - Giọng chủ repo: F0 p10 / p50 / p90 là 125 / 158 / 179 Hz. Ở on1, nửa câu F0 dưới 158 Hz qua ngưỡng 11/19 lần,
    nửa trên 6/19; nửa nhỏ hơn −27,8 dBFS ở mic 11/21, nửa to hơn 6/20. Tương quan hạng từng câu gần 0 (F0 +0,01,
    mức −0,07): mỗi câu còn lệch vì nhiều thứ khác, nên phải thử từng thứ một.
  - 100 s đầu so với từ giây 120: F0 trung vị 149 → 162 Hz, mức −28,3 → −26,8 dBFS, on1 13/24 → 4/17 lần qua ngưỡng
    (trung vị 969 → 804). Gọi trượt thì gọi to và cao hơn, điểm càng tụt: đó là cảm giác board "ngu dần".

Mỗi phép thử đổi đúng một thứ rồi chấm lại cả 41 câu. Ô là trung vị điểm cao nhất, rồi số câu qua ngưỡng. Hàng cao độ
0 nửa cung là đối chứng: dựng lại qua PSOLA mà không đổi cao độ.

| Phép thử | on1 | on2 |
|---|---|---|
| Tiếng sạch của board, int8 | 888, 17/41 | 643, 6/41 |
| Như trên, float | 903, 19/41 | 631, 6/41 |
| Mức vào chuỗi (mic thô) −12 / −6 / 0 / +6 dB | 958 / 909 / 845 / 836; 20 / 19 / 18 / 14 | 641 / 585 / 640 / 485; 7 / 5 / 5 / 4 |
| Mức vào model (tiếng sạch) −6 / +6 dB | 959, 20 / 836, 15 | 641, 4 / 592, 5 |
| Cao độ (Praat PSOLA, giữ formant) −4 / −2 / 0 / +2 / +4 nửa cung | 974 / 972 / 874 / 957 / 959; 25 / 22 / 16 / 20 / 20 | 821 / 800 / 550 / 432 / 500; 16 / 11 / 7 / 4 / 4 |
| Độ nghiêng phổ trên 1 kHz −3 / +3 dB/octave | 932, 18 / 862, 16 | 677, 7 / 603, 4 |

- int8 và float cùng dạng: không phải do lượng tử hoá. on2 (đang chạy trên board) hạ giọng 4 nửa cung thì 7 lên 16/41,
  nâng 2 nửa cung còn 4/41. on1 khá lên với mọi lần dịch so với đối chứng, nhiều nhất khi hạ (25/41); hạ mức vào model
  6 dB đưa nửa câu to từ 802 lên 954. Tiếng sáng hơn (giọng gắng sức) kéo cả hai xuống.

Vật liệu học của `on2` so với giọng chủ repo. Cao độ là F0 trung vị mỗi mẩu, đo trên tiếng gốc; mức là trung bình
log-mel (log tự nhiên của công suất dải) ở bước to nhất, đầu vào model trước thống kê dải, đo trên shard đã dựng:

| Tập | F0 p10 / p50 / p90 (Hz) | Trên 158 Hz | Mức p10 / p50 / p90 |
|---|---|---|---|
| "on" của chủ repo qua board | 125 / 158 / 179 | 50% | −8,0 / −7,0 / −5,8 |
| `train_pos`: "on" của Speech Commands, 3 064 mẩu | 92 / 122 / 199 | 26% | −11,8 / −8,8 / −5,8 (trong chữ) |
| `train_hard`: từ khác của Speech Commands, 1 471 mẩu rút | 96 / 129 / 218 | 32% | −11,8 / −8,4 / −5,2 |
| `train_neg`: 100 giờ tiếng Việt, 150 mẩu mỗi kho, trộn theo tỉ lệ | 112 / 167 / 249 | 53% | −10,7 / −6,3 / −4,5 |

- F0 trung vị từng kho tiếng Việt: VIVOS 226, VLSP 207, FPT 182, LSVSC 162, ViMD 127 Hz.
- Nguyên nhân: vật liệu học gắn cao độ và độ to với nhãn.
  - Mẫu dương là "on" tiếng Anh, phần lớn giọng trầm, mỗi mẩu một từ.
  - Âm bản tiếng Việt giọng cao hơn và là câu dài. Ở bước to nhất, đầu vào model của âm bản cao hơn chữ "on" của mẫu
    dương 2,5 đơn vị log ở trung vị, chừng 10 dB. Mức vào chuỗi ở bước ấy gần như bằng nhau (trung vị −53 dBFS ở dương
    và âm bản khó, −52 ở âm bản), còn `agc` cho âm bản 23 dB, dương 18 dB, âm bản khó 17 dB: câu dài đủ lâu để `agc`
    kéo lên mức đích, từ đứng riêng thì không. Phần còn lại của chênh chưa tách.
  - Model học thêm luật tắt "cao và to thì không phải 'on'". Giọng chủ repo đã nằm ở phần trên của mẫu dương: F0 ở phân
    vị 74, mức ở phân vị 77. Nói to và cao đẩy nó sang vùng của âm bản.
- Chưa sửa, theo ý chủ repo. Hướng sửa để chọn:
  - đưa "on" của chủ repo đủ ba giọng (trầm, thường, to cao) vào mẫu dương;
  - dịch cao độ mẫu dương khi học;
  - cân mức chữ dương với âm tiết to nhất của âm bản.
- Chủ repo chọn không thu thêm, sửa bằng hai hướng sau.
- Thử dời cao độ mẩu "on" bằng PSOLA của Praat (`cache/pilot_on3`: 3 giọng, mỗi giọng dời −3, +4, +8 nửa cung).
  - Đo được: F0 dời đúng số nửa cung, không bão hoà, HNR không kém bản gốc.
  - Nhưng chủ repo nghe thấy nhiều file như rác, nhất là giọng khàn sẵn (HNR 8 dB, dài 0,5 s).
  - Bỏ cách ấy, thay bằng rút mẫu theo trọng số cao độ trên bản dựng `on2` (KẾ HOẠCH §3.11).
- Bảng F0 của `train_pos` (Praat, mẩu sạch): p10 / p50 / p90 là 92 / 122 / 199 Hz; 9 / 3 086 mẩu không có F0. Rút theo
  trọng số thì thành 111 / 164 / 232 Hz, 55% số lần rút trên 158 Hz (26% khi rút đều), số mẫu hiệu dụng 13 910 /
  24 688.
- Lượt học `on3` (run `20261029_f740a15-dirty_ac56bc`): split `on2`, cùng seed, 20 000 bước; mẫu dương và âm bản khó
  rút theo trọng số cao độ (âm bản khó hiệu dụng 18 550 / 30 000), cửa sổ của chúng to thêm 0–20 dB. Float: `val` bắt
  83,8% ở 0,935, 2,77 báo nhầm/giờ (`on2` 80,1% ở 2,95); `test` 3,62/giờ (`on2` 3,41).

| Hàng int8 của `on3` | Ngưỡng | `val` bắt | `val` báo nhầm/giờ | `test` báo nhầm/giờ |
|---|---|---|---|---|
| `kl` | 930‰ | 86,4% | 2,86 | 4,24 |
| `percentile` | 925‰ | 86,4% | 2,86 | 4,29 |
| `minmax` | 920‰ | 85,1% | 2,95 | 4,29 |
| `mse` | 925‰ | 87,9% | 2,77 | 4,81 |

Hàng `minmax` của `on3` ở các ngưỡng, cùng 41 câu của phiên `20261029_home_001` chấm như chip. Ở 850–930‰ `on2` qua
3–7 câu, `on1` 19–21 câu:

| Ngưỡng | `val` bắt | `val` báo nhầm/giờ | `test` báo nhầm/giờ | Câu qua ngưỡng |
|---|---|---|---|---|
| 850‰ | 92,4% | 5,73 | 7,40 | 28 / 41 |
| 900‰ | 88,6% | 3,58 | 5,33 | 24 / 41 |
| 910‰ | 87,4% | 3,22 | 4,81 | 22 / 41 |
| 920‰ | 85,1% | 2,95 | 4,29 | 22 / 41 |
| 930‰ | 84,6% | 2,68 | 3,78 | 21 / 41 |

Cùng các phép thử đổi từng thứ ở trên. Ô là số câu qua ngưỡng: `on1` ở 960‰, `on2` ở 900‰, `on3` ở 920‰.

| Phép thử | `on1` | `on2` | `on3` |
|---|---|---|---|
| Tiếng sạch của board | 17 / 41 | 6 / 41 | **22 / 41** |
| Nửa F0 cao / nửa F0 thấp | 6 / 11 trên 19 | 3 / 3 trên 19 | **12 / 10** trên 19 |
| Nửa to / nửa nhỏ | 6 / 20, 11 / 21 | 4 / 20, 2 / 21 | **12 / 20**, 10 / 21 |
| Mức vào chuỗi −12 / −6 / 0 / +6 dB | 20 / 19 / 18 / 14 | 7 / 5 / 5 / 4 | 20 / 22 / 21 / 21 |
| Mức vào model −6 / +6 dB | 20 / 15 | 4 / 5 | 17 / 23 |
| Cao độ −4 / −2 / 0 / +2 / +4 nửa cung | 25 / 22 / 16 / 20 / 20 | 16 / 11 / 7 / 4 / 4 | 16 / 16 / 21 / 18 / 13 |
| Độ nghiêng −3 / +3 dB/octave | 18 / 16 | 7 / 4 | 25 / 22 |

- Hai đường tắt đã mất. Giọng cao và to qua ngưỡng ngang hoặc hơn giọng trầm, nhỏ. Mức vào chuỗi không còn kéo điểm
  xuống. Hạ giọng không còn giúp: dịch bên nào cũng tụt so với đối chứng 0 nửa cung, có lẽ do dấu vết PSOLA.
- `on3` thiên nhẹ về tiếng to ở đầu vào model (−6 dB: 17, +6 dB: 23). Giọng chủ repo ở 1 m đã nằm ở phía to.
- Deploy hàng `minmax` của `on3`, ngưỡng gợi ý 920‰ như `on2`, nên NVS của board giữ 900‰ chủ repo đặt: phiên
  `20261029_home_001` qua 24 / 41 câu, `test` 5,33 báo nhầm/giờ.
- 30/10 chủ repo hạ `kws/wake_th` xuống 850‰ (console; board đọc "after the wake at 850 permille, delta1 300,
  delta2 10, delta3 65535"): phiên `20261029_home_001` qua 28 / 41 câu, `test` 7,40 báo nhầm/giờ.

## 9. Dữ liệu cho một từ đánh thức khác "on" (31/10)

Chủ repo thấy "on" nhiều lúc nhận kém và hỏi từ nào, tiếng Anh hay tiếng Việt, có nhiều dữ liệu. Số mẩu của Speech Commands
v0.02 đếm trên `raw/speech/speech_commands/` (từ nói riêng, ~2 600 người nói, CC-BY 4.0); của MSWC từ `metadata.json.gz`
của MLCommons (từ cắt khỏi câu đọc của Common Voice bằng căn cưỡng bức, CC-BY 4.0, chỉ từ từ ba chữ cái):

| Từ | Âm tiết | Speech Commands | MSWC `en` | Cộng |
|---|---|---|---|---|
| on | 1 | 3 845 | — | 3 845 |
| happy | 2 | 2 054 | 1 911 | 3 965 |
| forward | 2 | 1 557 | 1 034 | 2 591 |
| follow | 2 | 1 579 | 939 | 2 518 |
| marvin | 2 | 2 100 | 36 | 2 136 |
| sheila | 2 | 2 022 | 20 | 2 042 |
| visual | 3 | 1 592 | 247 | 1 839 |
| computer | 3 | — | 1 427 | 1 427 |
| firefox | 3 | — | 931 | 931 |
| jarvis, alexa | 2, 3 | — | 17, 7 | — |

- Tiếng Việt: MSWC `vi` có 47 từ, 350 mẩu cả bộ; không tìm thấy bộ từ đánh thức tiếng Việt công khai nào. Phễu "trợ lý"
  của `hf_extract` dừng ở chừng 50 mẩu sạch (§7).
- Hey Snips (Sonos): 69 582 câu, 1 774 người nói, làm riêng cho từ đánh thức, nhưng giấy phép chỉ cho nghiên cứu.
- Common Voice có đoạn "Single Word" (chữ số, yes, no, hey, Firefox; 64 giờ hợp lệ, 18 ngôn ngữ, CC0), thu "hey" và
  "Firefox" thành hai mẩu riêng; Firefox là nhãn hiệu.
- Trong các từ nói riêng, "on" đã là từ nhiều dữ liệu nhất của Speech Commands ngoài chữ số; các từ hai âm tiết có chừng
  một nửa. Mẩu MSWC cắt khỏi câu, gần như mẩu `hf_extract` đã gặp ở §7, chưa được nghe thử.

## 10. Cuối từ "happy" so với lúc điểm vượt và rơi ngưỡng (31/10)

Run `20261031_5e5921a-dirty_72c36d` (`happy1`, đang ở board B), mạng float, điểm làm trơn 5 bước như chip, ngưỡng 0,88; 183
mẩu `val_pos` bắt được. Cuối từ là cuối phần có tiếng của mẩu, như nhãn học (`train.label_s` 0,2 s trước tới 0,3 s sau).
Đơn vị là bước 16 ms, số âm là trước cuối từ.

| Bước so với cuối từ | p10 | p25 | Trung vị | p75 | p90 |
|---|---|---|---|---|---|
| vượt ngưỡng đầu tiên, k | −14 | −9,5 | −6 | −1,5 | +6 |
| điểm rơi lại dưới ngưỡng, j | +2 | +12 | +18 | +20 | +21 |
| đỉnh điểm giữa k và j | −6,6 | 0 | +6 | +11 | +14 |

Mốc chặn của cửa sổ lệnh theo từng luật; mốc trước cuối từ hơn 2 bước là đuôi "-py" lọt vào cửa sổ:

| Mốc | Trước cuối từ > 2 bước | Trong [−2, +6] | p10 | Trung vị | p90 |
|---|---|---|---|---|---|
| k + 1 | 68% | 19% | −13 | −5 | +7 |
| j − 14 | 23% | 60% | −12 | +4 | +7 |
| **max(k + 1, j − 14)** | **21%** | 56% | −7 | +4 | +8 |
| max(k + 1, j − 16) | 27% | 60% | −9 | +2 | +7 |
| max(k + 1, j − 18) | 34% | 54% | −10 | 0 | +7 |

- Điểm rơi ngưỡng bám cuối từ chặt hơn lúc vượt ngưỡng, vì nhãn học giữ điểm cao tới 0,3 s sau từ: p25–p90 của j trải 9
  bước, của k 15,5 bước. Đuôi sớm của j (p10 +2) là điểm dao động xuống dưới ngưỡng giữa từ; max với k + 1 chặn nó.
- `SVC_LISTEN_WAKE_END_MS` 224 ms, tức 14 bước, lấy từ hàng in đậm. Mẩu là "happy" tiếng Anh nói riêng qua mô phỏng; số trên
  lời chủ repo, nhất là khi lệnh nói liền, chưa đo 🔬.

## 11. Phiên chủ repo nói "vừng ơi" và "trợ lý" qua board B (31/10)

`make session-plan PLAN=host/plans/wake_vi.tsv` (E11-T41, ADR-0040): firmware `bench` 0.1.0+03fd0e52-dirty, luồng mode 5,
`pcm_shift` 13, `spk_001`, phòng ở nhà, chính diện 1 m, mỗi phiên 40 s, chủ repo nói 10 lần cách 2–3 s. Bản product chỉ
stream sau lệnh console `stream 5`, nên mỗi phiên có một lệnh như thế gửi tới board ngay khi máy thu bắt đầu ghi.

| Phiên | Nói | Đoạn có tiếng | Độ dài đoạn |
|---|---|---|---|
| `20261031_home_004` | "vừng ơi" | 11 | 0,42–1,10 s |
| `20261031_home_005` | "vừng ơi" | 13 | 0,46–1,28 s |
| `20261031_home_006` | "trợ lý" | 14 | 0,62–1,41 s |
| `20261031_home_007` | "trợ lý" | 16 | 0,32–1,12 s |

Đoạn có tiếng đếm bằng năng lượng của kênh sạch, 15 dB trên phân vị 20, nối qua chỗ ngắt dưới 0,4 s; số dư so với 10 lần
nói có lẽ là tiếng thở hay tiếng động, chưa nghe lại. `20261031_home_003` là phiên thử 10 s không lời của đường thu.

## 12. "vừng ơi" học từ OmniVoice, chấm trên giọng chủ repo (01/11)

Run `20261101_9ea480d-dirty_44afb0`, split `vung1` (ADR-0040): 13 408 mẩu dương OmniVoice, 826 âm bản khó, công thức học
của `happy1`, 20 000 bước trong 69 phút trên RTX 3050. Float: `val` bắt 88,2% ở 0,905, 2,99 báo nhầm/giờ trên 30,77 giờ;
`test` 6,05/giờ trên 19,33 giờ.

| Hàng int8 | Ngưỡng | `val` bắt | `val` báo nhầm/giờ | `test` báo nhầm/giờ |
|---|---|---|---|---|
| `kl` | 900‰ | 88,2% | 2,89 | 5,43 |
| `percentile` | 895‰ | 88,2% | 2,99 | 6,05 |
| `minmax` | 865‰ | 89,7% | 2,99 | 6,21 |
| `mse` | 880‰ | 91,2% | 2,99 | 6,31 |

Phiên của §11 qua chuỗi của sản phẩm, mạng float (`python -m srpipe.tasks.wake.eval board`). `vad` cắt 10 và 12 đoạn ở
hai phiên "vừng ơi", 15 và 16 ở hai phiên "trợ lý"; đoạn đầu của `home_004` bắt đầu ở 0,02 s, lúc luồng vừa mở.

| Ngưỡng | `val` bắt | `val` báo nhầm/giờ | `test` báo nhầm/giờ | Đoạn "vừng ơi" qua ngưỡng |
|---|---|---|---|---|
| 0,750 | 91,2% | 7,86 | 16,30 | 13 / 22 |
| 0,800 | 91,2% | 6,17 | 13,09 | 10 / 22 |
| 0,850 | 91,2% | 4,45 | 9,21 | 8 / 22 |
| 0,880 | 89,7% | 3,70 | 7,35 | 7 / 22 |
| **0,905** | 88,2% | 2,99 | 6,05 | **6 / 22** |

- Điểm từng đoạn: `home_004` 0,24 0,96 0,11 0,99 0,61 0,05 0,85 0,29 0,85 0,96; `home_005` 0,99 0,90 0,26 0,76 0,54 0,82
  0,78 0,72 0,91 0,76 0,95 0,20. Độ dài đoạn (0,62–1,86 s) và mức log-mel cao nhất không tách đoạn bắt được với đoạn trượt.
- Hai phiên "trợ lý" cao nhất 0,36. 85 phiên không có từ (1,30 giờ, gồm "chào mi na" và hai phiên nói tự do 31/10): 2 lần
  vượt 0,905; đoạn cao nhất 0,82, một câu "chào mi na".
- 9 / 22 đoạn nằm giữa 0,72 và 0,90: mạng gần nhận ra giọng chủ repo mà chưa qua ngưỡng. Hạ ngưỡng mua thêm câu bằng báo
  nhầm: 13 / 22 ở 0,75 với `test` 16/giờ. Mẫu dương toàn tổng hợp vẫn là giới hạn của §3, nhẹ hơn VieNeu và F5 cho "chào mi
  na" (0 / 60).
- `test_neg` của `vung1` trùng byte với của `happy1` và `v4`, nên báo nhầm trên `test` so thẳng được: `happy1` 4,29/giờ ở
  hàng int8 `minmax` 925‰ của board B, 5,02/giờ float ở 0,94; `vung1` cao hơn ở mọi hàng. `val` của `vung1` có thêm ViMD
  (30,8 giờ âm bản so với 11,2). Chưa có phiên chủ repo nói "happy", nên tỉ lệ bắt của ADR-0040 điểm 3 chưa so được.

**Học thêm giọng chủ repo** (script một lần ngoài repo, KẾ HOẠCH §1.3: phiên của người dùng thật vào `train`). Tiếp từ mạng
trên 3 000 bước, `learning_rate` 2e-4 giảm cosine về 5e-5, không việc phụ CTC. Các đoạn `vad` của một phiên là mẫu dương
thật (`real_share` 0,05), cuối từ là bước cuối cách bước to nhất của đoạn không quá 25 dB. Phiên còn lại để chấm. Lượt đối
chứng học ngần ấy bước, không có giọng chủ repo. Ngưỡng chọn lại trên `val` ở 3 báo nhầm/giờ như mọi lượt.

| Lượt | Ngưỡng | `val` bắt | `test` báo nhầm/giờ | `home_004` | `home_005` | "trợ lý" cao nhất | Báo nhầm trên 85 phiên |
|---|---|---|---|---|---|---|---|
| Mạng gốc | 0,905 | 88,2% | 6,05 | 3 / 10 | 3 / 12 | 0,36 | 2 |
| Đối chứng | 0,930 | 86,8% | 5,95 | 3 / 10 | 2 / 12 | 0,39 | 1 |
| Học `home_004` | 0,930 | 83,8% | 5,54 | *9 / 10* | **12 / 12** | 0,33 | 3 |
| Học `home_005` | 0,940 | 83,8% | 4,86 | **6 / 10** | *12 / 12* | 0,14 | 2 |

Ô nghiêng là phiên đã học, ô đậm là phiên chưa học: cùng người nói, cùng phòng, khác phiên, thu cách nhau vài phút.

- Học một phiên đưa phiên kia từ 2–3 / 12 lên 12 / 12 và từ 3 / 10 lên 6 / 10 mà báo nhầm không tăng. Học thêm ngần ấy bước
  không có giọng thật (đối chứng) không đổi gì.
- Bốn đoạn của `home_004` thấp ở mọi lượt không học nó: đoạn ở 0,02 s, 7,17 s, 18,80 s và 26,13 s. Chưa nghe lại để biết là
  cách đọc khác hay không phải "vừng ơi".
- Ở cùng ngưỡng 0,93, `val` bắt của hai lượt học giọng thật kém đối chứng 1–2 mẩu trên 68 (83,8% và 85,3% so với 86,8%),
  trong tầm dao động của 68 mẩu. Giọng người khác chưa đo 🔬; số trên không thay số của người chưa học (KẾ HOẠCH §1.3).

**Cuối từ trên phiên board.** Tiếng sạch của chuỗi trên bốn phiên "vừng ơi" 01/11 (`home_001`, `005`, `007`, `009`):
bước to nhất của mỗi đoạn `vad` chỉ cao hơn trung vị các bước lặng 16 / 34 / 40 dB (p10 / trung vị / p90). Số bước từ
cuối từ tới cuối đoạn `vad`, cuối từ là bước cuối còn trong ngưỡng so với bước to nhất của đoạn:

| Ngưỡng | p10 | Trung vị | p90 | Rơi đúng cuối đoạn `vad` |
|---|---|---|---|---|
| 20 dB | 10 | 15 | 19 | 4% |
| 25 dB | 0 | 13 | 15 | 19% |
| 30 dB | 0 | 0 | 14 | 52% |
| 40 dB (luật của mẩu TTS) | 0 | 0 | 0 | 94% |

- Luật 40 dB rơi vào nền phòng, nên cuối từ thành cuối đoạn `vad`, muộn hơn chừng 240 ms. Mẩu TTS có lặng số nên luật
  ấy đúng với chúng.
- Ở 20 dB, cuối từ cách cuối đoạn đúng 15 bước ở trung vị, bằng hangover 240 ms của `vad` (`contracts/afe.yaml`). Cuối
  đoạn trừ hangover là cuối tiếng nói như chính `vad` của board quyết định, và không phụ thuộc mức nền của từng phiên.

**Học sáu phiên của chủ repo** (run `20261101_276f9f6-dirty_85b9fe`, split `vung1`, cùng seed và 20 000 bước như mạng chỉ
học TTS): `home_001`, `002` (1 m), `005` (nói nhỏ), `006` (bên cạnh), `007` (3 m), `009` (3 m, gọi to) của 01/11, 76 đoạn
`vad` ở `real_share` 0,05, mỗi đoạn được rút chừng 421 lần. Float: `val` bắt 85,3% ở 0,92, 2,83 báo nhầm/giờ; `test`
5,64/giờ. Hàng int8: `kl` 915‰ 85,3% / 5,85, `percentile` 915‰ 85,3% / 6,05, `minmax` 930‰ 86,8% / 5,95, `mse` 925‰
86,8% / 5,95 (`val` bắt / `test` báo nhầm mỗi giờ).

Phiên không học, mạng float ở 0,92, cùng người nói, cùng phòng, khác phiên:

| Phiên | Chỉ học TTS (0,905) | Học sáu phiên (0,92) |
|---|---|---|
| "vừng ơi" 1 m, 31/10 (`home_004`, `005`) | 6 / 22 | 21 / 22 |
| "vừng ơi" 3 m chéo, 01/11 (`home_008`) | 5 / 12 (int8 850‰) | 12 / 12 |
| "trợ lý", sáu phiên 31/10 và 01/11 | 0 lần thức | 0 lần thức |
| Các cụm gần âm 01/11 (`home_010`) | 0 / 21 đoạn qua ngưỡng | **12 / 21**, 13 lần thức |
| "dừng lại" 28/09 (`home_020`, `030`) | 0 | **4 lần thức** |
| Lần thức trên 89 phiên không có từ (1,35 giờ) | 2 | **19** |

- Đoạn trượt duy nhất của 31/10 là đoạn ở 0,02 s, lúc luồng vừa mở.
- Hai lần thức còn lại nằm ở một phiên đọc câu có nhạc nền và một phiên demo.
- Mạng chỉ thấy giọng chủ repo khi người ấy nói từ đánh thức, nên học lối tắt "giọng ấy cộng vần -ừng hay 'ơi' là thức".
  Âm bản gần âm TTS "{x} ơi" không chặn được, vì chúng đọc bằng giọng khác.

**Thêm âm bản của chủ repo** (run `20261101_74723e4-dirty_96d0b2`): như trên, cộng 24 phiên không nói từ đánh thức của chủ
repo làm âm bản khó. 276 đoạn `vad` trong 0,4–2,0 s (38 đoạn ngoài khoảng ấy bị bỏ) rút chung với 826 mẩu của
`train_hard`, mỗi mẩu chừng 581 lần. Float: `val` bắt 83,8% ở 0,92, 2,73 báo nhầm/giờ; `test` 5,59/giờ. Hàng int8: `kl`
925‰ 82,4% / 5,79, `percentile` 930‰ 83,8% / 5,48, `minmax` 940‰ 85,3% / 4,76, `mse` 935‰ 85,3% / 5,43.

| Phiên không học, float ở 0,92 | Học sáu phiên | Thêm âm bản của chủ repo |
|---|---|---|
| "vừng ơi" 1 m, 31/10 | 21 / 22 | 17 / 22 |
| "vừng ơi" 3 m chéo, 01/11 | 12 / 12 | 12 / 12 |
| Các cụm gần âm 01/11 (`home_010`) | 12 / 21 | 5 / 21 |
| Lần thức trên các phiên không có từ | 19 trong 1,35 giờ | 5 trong 1,06 giờ, cả 5 ở `home_010` |

Cùng mạng ở các ngưỡng, trên các phiên không học: 34 đoạn có từ đánh thức, 21 đoạn gần âm, 1,04 giờ các phiên khác. Phần
1,04 giờ ấy gồm lượt lệnh thứ hai 28/09 có "dừng lại", các phiên 01/10 và 07/10, "chào mi na", đọc câu và ba phiên "trợ lý":

| Ngưỡng | Từ đánh thức | Gần âm qua ngưỡng | Lần thức ở phiên khác |
|---|---|---|---|
| 0,80 | 30 / 34 | 6 / 21 | 0 |
| 0,85–0,88 | 30 / 34 | 5 / 21 | 0 |
| 0,90–0,94 | 29 / 34 | 5 / 21 | 0 |
| 0,96 | 28 / 34 | 5 / 21 | 0 |

- Âm bản của chủ repo xoá mọi lần thức ngoài phiên gần âm, kể cả "dừng lại" ở lượt chưa học. Đổi lại, phiên 1 m của 31/10
  tụt từ 9/10 xuống 5/10: bốn đoạn ở 0,36–0,88.
- Năm đoạn gần âm vẫn ≥ 0,96 ở mọi ngưỡng. Theo thứ tự đọc, đó là các cụm đầu phiên, chừng "mừng ơi", "dừng ơi", "rừng
  ơi"; chưa nghe lại.
  Không cụm "{x} ơi" nào của chủ repo nằm trong tập học, và đây là phiên gần âm duy nhất của người ấy.

**Thêm phiên gần âm, `real_share` 0,1** (run `20261101_c6e0527-dirty_4cd687`): như trên, cộng `home_010` vào âm bản (297
đoạn của 25 phiên), mỗi đoạn của chủ repo nói từ đánh thức được rút chừng 842 lần. Float: `val` bắt 82,4% ở 0,91, 2,92
báo nhầm/giờ; `test` 5,90/giờ. Hàng int8: `kl` 910‰ 77,9% / 5,64, `percentile` 910‰ 85,3% / 5,54, `minmax` 905‰
82,4% / 5,95, `mse` 915‰ 77,9% / 5,90.

Hàng int8 chấm như chip trên các phiên không học: 34 đoạn có từ đánh thức, 1,04 giờ các phiên khác. Không còn phiên gần âm
nào để chấm.

| Hàng | 850‰ | 880‰ | 900–920‰ | 940‰ |
|---|---|---|---|---|
| `kl` | 32/34, 2 | 32/34, 2 | 31/34, 1 | 31/34, 1 |
| `percentile` | 32/34, 2 | 32/34, 1 | **32/34, 1** | 31/34, 1 |
| `minmax` | 32/34, 2 | 32/34, 2 | 31/34, 2 | 31/34, 1 |
| `mse` | 31/34, 2 | 31/34, 1 | 31/34, 1 | 31/34, 1 |

Ô là đoạn bắt được, rồi số lần thức ở phiên khác.

- So với lượt chưa học phiên gần âm, float ở 0,91: 31/34 thay cho 29/34. Phiên 1 m của 31/10 hồi lại.
- Lần thức còn lại nằm ở phiên demo `20261002_001`; ở ngưỡng thấp hơn có thêm `20261002_003` và phiên nhạc không lời
  `20260928_010`.
- `test` báo nhầm cao hơn "happy" trên cùng `test_neg`: 5,54/giờ so với 4,29/giờ. Lượt chưa học phiên gần âm có hàng
  `minmax` 940‰ ở 4,76/giờ.
- Hàng `percentile` 910‰ nạp thử lên board B 01/11 lúc 13:56, NVS 910 / 300 / 10 / 65 535; sản phẩm vẫn là "happy" theo
  ADR-0040. Muốn biết phiên gần âm có tổng quát hoá không thì cần một phiên gần âm mới của chủ repo 🔬.

**Chuỗi ấm và đoạn không phải từ** (01/11, bản rà của agent). Năm phiên của chủ repo qua chuỗi một lượt và hai lượt (lượt
đầu bỏ đi). Ô là mức log-mel to nhất của đoạn so với trung vị các đoạn của phiên, nat:

| Phiên | Một lượt: câu đầu → câu cuối | Hai lượt: các câu | Hai lượt: đoạn không phải từ |
|---|---|---|---|
| `20261101_home_001` | −3,3 → 0,0 | −0,8 … +0,7 | 0,0 s và 1,0 s, 0,3–0,4 s dài: −5,5, −5,2 |
| `20261101_home_005` (nói nhỏ) | −2,8 → +3,1 | −0,4 … +0,6 | — |
| `20261101_home_007` (3 m) | −4,1 → +1,3 | −0,4 … +0,4 | — |
| `20261101_home_012` (cao, to) | −2,3 → +0,8 | −1,0 … +1,5 | 8,9 s và 17,3 s: −8,8, −6,2 |
| `20261031_home_004` | −3,2 → +1,8 | −0,5 … +1,1 | 36,1 s, 0,4 s dài: −1,4 |

- Một lượt, `agc` leo dần trong phiên, nên câu đầu nhỏ hơn câu cuối tới 7 nat. Hai lượt thì các câu chỉ lệch nhau
  dưới ±1,5 nat.
- Hai lượt, đoạn không phải từ thấp hơn trung vị 5–9 nat. Ngưỡng 3 nat (chừng 13 dB) tách hết chúng ở năm phiên này.
- Ở phiên gọi to, hai lượt nối nhiều lần gọi thành đoạn 2,4–3,1 s. Đoạn như thế dài quá `max_s`, có thể chứa từ đánh
  thức, nên bị che khỏi mất mát.
- Nhãn mẩu TTS tràn qua cuối mẩu ở 226/1024 mẩu của bốn shard `train_pos`. Phần tràn rơi vào nền đầu mẩu kế, như nền
  sau từ ngoài đời, nên giữ.

**Học phiên giọng cao, to; cắt lại phiên board; nhân dữ liệu** (01/11 tối). Mọi lượt dưới chấm bằng chuỗi ấm
(`python -m srpipe.tasks.wake.eval board`, `python -m srpipe.tasks.wake.quant board`), trên các phiên không học: 35 đoạn
"vừng ơi" (`20261031_home_004`, `005`, `20261101_home_008`), 64 phiên khác (1,04 giờ).

| Lượt | Khác lượt trước | `val` bắt | `test` báo nhầm/giờ | Từ đánh thức | Thức ở phiên khác |
|---|---|---|---|---|---|
| 4: `c6e0527-dirty_4cd687`, `percentile` 910‰ int8 | (đang trên board tới 19:50) | 85,3% | 5,54 | 32 / 35 | 1 |
| 5: `59fb21e-dirty_fc7f5a`, float 0,915 | + phiên cao, to `home_012`, cắt một lượt | 82,4% | 4,81 | 27 / 35 | 2 |
| 6: `528604f-dirty_b4b1a4`, `percentile` 800‰ int8 | cắt hai lượt, bỏ đoạn rác, che đoạn dài, nhân dữ liệu | 88,2% | 5,69 | 32 / 35 | 1 |

- Lượt 4 trên phiên giọng cao, to (chưa học nó), int8 910‰: 3/14 đoạn qua ngưỡng, nhiều đoạn ở 0,85–0,92.
- Lượt 5 tụt vì học phiên cao, to bằng cách cắt cũ: các đoạn tiếng thở giữa phiên thành mẫu dương.
- Lượt 6 bắt giọng TTS không học tốt hơn (88,2% so với 85,3%), báo nhầm `test` cao hơn chút (5,69 so với 5,54), phiên của
  chủ repo ngang lượt 4. Không còn phiên cao, to nào giữ riêng để chấm 🔬.
- Hàng `percentile` 800‰ của lượt 6 nạp lên board B lúc 19:50, cùng firmware ADR-0041, NVS 800 / 300 / 10 / 65 535.
- `make listen-unit` (kiểm firmware trước khi nạp) đã xoá ba ngưỡng lệnh trong NVS và đặt danh sách người nói về kiểm
  giọng tắt. Ngưỡng đặt lại bằng console; danh sách bật kiểm giọng gửi lại qua `make speakers`, giữ trên broker cho tới khi
  board vào lại mạng. Lần sau chạy `make nvs-save` trước app thử.

## 13. Báo nhầm trên tiếng động không người nói (E11-T55, 13/11)

`make wake-noise RUN=artifacts/wake/runs/20261101_528604f-dirty_b4b1a4 ROW=percentile` tại `942d304f` cộng hai nhóm đối
chứng của mục `eval.noise`: hàng `percentile` 800‰ của lượt 6, sản phẩm hiện tại, chấm như chip trên mô phỏng board B. Mỗi
nhóm 12 phiên × 5 phút, mẩu 55–85 dB SPL ở 1 m, lặng 1–5 s giữa hai mẩu. Log ở `interim/wake/noise/` của data root; chạy
8 giờ tiếng hết khoảng 5 phút với 6 worker.

| Nhóm | Mẩu | Báo nhầm | Mỗi giờ |
|---|---|---|---|
| cửa (DNS `door_`) | 5 692 | 59 | 59 |
| ghế kêu (`squeak_`) | 967 | 55 | 55 |
| kéo đồ (`dragging_`) | 74 | 95 | 95 |
| cưa (AudioSet Sawing, Chainsaw) | 843 | 46 | 46 |
| dụng cụ (Power tool, Drill, Tools…) | 961 | 61 | 61 |
| đập gõ (Whack, Knock, Slam…) | 523 | 33 | 33 |
| đối chứng: quạt (`fan_`) | 1 599 | 45 | 45 |
| đối chứng: nhiễu MUSAN đã học | 842 | 47 | 47 |

- Ngay cả tiếng quạt đều và nhiễu MUSAN mà dữ liệu học đã trộn cũng báo nhầm 45–47 lần/giờ. Tiếng động trong nhà không tệ
  hơn bao nhiêu, trừ kéo đồ (95, hai mẩu chiếm 42 lần). Lỗ hổng không riêng ở tiếng va đập: mạng ít nghe những quãng dài
  chỉ có nhiễu. Trong dữ liệu học, nhiễu chỉ đứng một mình ở 3 s đầu phiên và giữa các câu, ở mức dưới người nói theo SNR
  0–30 dB, và chạy suốt phiên, không bao giờ dừng giữa chừng.
- Phiên chỉ có nền micro (không mẩu nào): 0 lần trong 1 giờ. Lặng và `agc` một mình không gây báo nhầm.
- Báo nhầm rơi trong mẩu hay trong 1 s sau khi mẩu dứt: quạt 30 trong mẩu, 24 sau; MUSAN 36 / 7; cửa 49 / 11. Tiếng dứt
  rồi lặng giống mẫu dương (từ đánh thức rồi lặng), kiểu mà nhiễu của dữ liệu học chưa bao giờ có.
- Bản thu thật qua board B chỉ có nền: 23 phiên, 49 phút (quạt 60 s, nhạc 60 s, phòng yên, demo): 1 lần, ở phiên nhạc nền
  có người nói. Quạt thật đạt điểm cao nhất 0,51, dưới ngưỡng. Chưa có bản thu thật nào của tiếng động trong nhà, nên mô
  phỏng có phóng đại hay không chưa biết 🔬: mức 55–85 dB rút đều có thể to hơn quạt thật.
- Nâng ngưỡng của chính hàng ấy (cùng phiên, 8 giờ): 0,85 → 36 lần/giờ, 0,90 → 21, 0,93 → 12, 0,95 → 6,9, 0,97 → 2,9,
  0,98 → 1,5, 0,99 → 0,9. Phải lên 0,97 mới về mục tiêu, cái giá là bắt hụt từ đánh thức; chủ repo không chọn cách này
  (13/11), mạng học lại với âm bản chỉ có nhiễu (E11-T56). Bảng này là mốc so cho lượt mới.
- Trước khi học lại: thu qua board 10–15 phút tiếng động thật (đóng cửa, kéo ghế, gõ bàn, tiếng cưa, khoan phát từ loa)
  và chấm cùng đường này. Nếu báo nhầm thật cũng cao, âm bản học cần phiên chỉ có nhiễu, có lúc bắt đầu và dứt, gồm cả
  tiếng động trong nhà (sửa KẾ HOẠCH §3.11 trước).

## 14. Học lại với âm bản chỉ có nhiễu (E11-T56, 13/11)

Run `ml/artifacts/wake/runs/20261113_e550d0a_ff6af0` (`make wake-train` tại `e550d0a4`): split `vung1` như lượt 6, thêm
`train_noise` 20 giờ và `val_noise` 4 giờ của split `wake/noise1`, `train.noise_share` 0,25, ngưỡng thấp nhất mà báo nhầm
trên lời nói và trên `val_noise` đều ≤ 3 lần/giờ. 20 000 bước hết khoảng 40 phút trên RTX 3050; tiến trình giữ 7 GB
RAM, RAM trống thấp nhất 0,7 GB, swap 0,8 GB.

- Bản float ở bước cuối: ngưỡng 0,96, `val` bắt 58,8%, báo nhầm 0,16/giờ trên lời nói, 2,75/giờ trên `val_noise`;
  `test_neg` 0,62/giờ. Giữa hai lần chấm liền nhau, bắt được nhảy 59–82%: ngưỡng do vài lần báo nhầm của `val_noise`
  quyết.
- Ở ngưỡng 0,96, cả 11 lần báo nhầm của `val_noise` đến từ nhóm MUSAN: 9 lần do một mẩu `noise-free-sound-0298`
  (32 s), 2 lần do `noise-free-sound-0811` (8 s). Bảy nhóm còn lại (cửa, ghế kêu, kéo đồ, cưa, dụng cụ, đập gõ, quạt)
  0 lần trong 0,5 giờ mỗi nhóm.
- Bỏ các bước của hai mẩu ấy (cả 2 s sau mỗi mẩu) khỏi `val_noise`: ngưỡng 0,79, `val` bắt **92,6%**, lời nói
  2,96/giờ, nhiễu 1,25/giờ trên 3,99 giờ. Lượt 6 ở bước cuối: 0,785, 89,7%, 2,96/giờ, và 55/giờ trên nhiễu (§13).
- PhoWhisper đọc ra câu tiếng Việt ở cả hai mẩu và ở hai mẩu MUSAN không gây báo nhầm: nó bịa chữ trên nhiễu, nên
  không nói được mẩu nào có tiếng người. Hai mẩu chép ở `interim/wake/noise/culprits/` của data root để nghe.

Lượt 2 với split nhiễu `noise2` (thêm bíp, chuông, rung điện thoại, chuông cửa, đồ điện và MUSAN `sound-bible`), run
`20261113_b63da1b_c28428`: dựng 24 giờ nhiễu hết 6 phút với 10 worker (lượt trước 22 phút với 6), học 20 000 bước hết
26 phút.
- Bước cuối: ngưỡng 0,915, `val` bắt 73,5%, lời nói 0,81/giờ, nhiễu 2,75/giờ.
- Ở ngưỡng ấy, 10 trong 11 lần báo nhầm của `val_noise` do một bản ghi kéo đồ, `dragging_Freesound_validated_50701_0`;
  lần còn lại do một mẩu AudioSet `Buzzer`. Tiếng rung và tút điện thoại của lượt trước: 0 lần. Mười nhóm kia 0 lần.
- Bỏ bản ghi kéo đồ ấy: ngưỡng 0,795, bắt 85,3%, lời nói 2,99/giờ, nhiễu 2,81/giờ.
- Bản ghi 50701 cũng là thủ phạm số một của lượt 6 trên mô phỏng (§13). Nhóm kéo đồ chỉ có 74 mẩu từ 35 bản ghi: 31 để
  học, 3 cho `val`, 1 cho `test`; bản 50701 nằm ở `val`, mạng chưa nghe nó. AudioSet trên đĩa còn Rub 180, Squeak 21,
  Walk/footsteps 399 mẩu không lời nói.
- Hai lượt liền, gần hết báo nhầm của `val_noise` đến từ một bản ghi: 4 giờ `val_noise` với vài bản ghi mỗi nhóm nhỏ
  để một bản ghi khó quyết ngưỡng.

Lượt 3 với split nhiễu `noise3` (thêm cọ xát, kèn kẹt, bước chân, chén bát; `val_noise` 8 giờ), run
`20261113_8ac386e_ffbc12`: dựng 28 giờ nhiễu hết 6,5 phút, học hết 25 phút, RAM trống thấp nhất 1,27 GB.

| Bản float, bước cuối | Lượt 3 | Lượt 6 (sản phẩm) |
|---|---|---|
| Ngưỡng | 0,83 | 0,785 |
| `val` bắt | 89,7% | 89,7% |
| Lời nói `val` / `test`, lần mỗi giờ | 2,57 / 4,55 | 2,96 / 6,52 |
| `val_noise`, lần mỗi giờ | 2,94 trên 8,17 giờ | (§13: 33–95 trên mô phỏng, mẩu đã có trong `noise2` trở về trước) |

- Ở ngưỡng 0,83, báo nhầm của `val_noise` rải ra: còi cảnh sát MUSAN `sound-bible` "Police" 10, một mẩu MUSAN 4, ghế kêu 3,
  "Missile Alert" 2, cửa 2, dụng cụ, chuông gió, lò vi sóng mỗi thứ 1. Kéo đồ, cọ xát, bước chân, bíp và rung điện thoại,
  quạt: 0.

Int8 của lượt 3 (`make wake-ptq`, `wake-board`, `wake-noise`), chấm như chip; `wake-noise` trên 14 giờ mẩu `test` của
`noise3`, lượt 6 chấm trên cùng mẩu. `val` bắt 89,7% ở cả bốn hàng.

| Hàng | Ngưỡng | "vừng ơi" của chủ repo | Phiên khác (66, 1,13 giờ) | `test_neg` / giờ | Nhiễu `test` / giờ |
|---|---|---|---|---|---|
| Lượt 3 `kl` | 830‰ | 33 / 35 | 0 | 4,14 | 3,7 |
| Lượt 3 `percentile` | 840‰ | 32 / 35 | 0 | 4,14 | 3,9 |
| Lượt 3 `minmax` | 785‰ | 33 / 35 | 0 | 5,38 | 5,1 |
| Lượt 3 `mse` | 835‰ | 32 / 35 | 0 | 4,14 | 5,8 |
| Lượt 6 `percentile` (sản phẩm) | 800‰ | 32 / 35 | 1 (64 phiên) | 5,69 | 60,6 |

- Hàng `kl` hơn lượt 6 ở mọi cột: bắt thêm một câu, không thức nhầm trên phiên board, lời nói ít hơn 27%, nhiễu ít hơn 16 lần.
- Ở mọi hàng, phần lớn báo nhầm trên nhiễu `test` đến từ một bản ghi kéo đồ, `dragging_Freesound_validated_221650_0`:
  35 trong 52 lần của `kl`, 283 trong 848 của lượt 6. Bỏ nó, `kl` còn 17 lần trong 14 giờ. Kéo đồ vẫn là chỗ yếu nhất:
  `test` của nhóm chỉ có 2 mẩu.
- 18/11 chủ repo hạ ngưỡng của board C xuống 800‰ (NVS `kws/wake_th`, giữ qua khởi động tới khi ảnh model đề xuất ngưỡng
  khác). `make wake-board ROW=kl TH=800`: 33/35 câu, 0 lần thức trên 66 phiên khác (1,13 giờ), như ở 830‰; hai câu sót có
  điểm 0,33 và 0,06, dưới cả hai ngưỡng. Nhiễu `test` ở 800‰ chưa chấm 🔬.

## 15. Thời gian một lượt học (E11-T57, 16/11)

Lượt `20261113_8ac386e_ffbc12` học 20 000 bước hết 1 423 s; theo giờ ghi checkpoint, mỗi 1 000 bước (gồm một lần chấm
`val`) hết 40–131 s.

- Một lần chấm như `train` chạy, trên `val_pos`, `val_neg`, `val_hard` 30,8 giờ và `val_noise` 8,2 giờ (8,8 triệu bước,
  80 dải float32 đọc từ file trên ổ E:): lạnh 37,7 s, trong đó đọc file 31,1 s (2,8 GB, ~90 MB/s), GPU 5,6 s, đếm lần
  kích ở 198 ngưỡng 0,9 s. Khi file đã nằm trong page cache: 5,0 s.
- Khoảng ngắn nhất giữa hai checkpoint là 40 s, tức khoảng 35 s học cộng một lần chấm ấm. Vậy phần học chiếm khoảng
  700 s và 20 lần chấm khoảng 720 s, hơn nửa lượt: tập `train` (~5 GB) nằm trong RAM nên page cache không giữ được tập
  `val` giữa hai lần chấm.

Từ `d74dc94c`, `val_pos`, `val_neg`, `val_hard` và `val_noise` được chuẩn hoá một lần đầu lượt và nằm trên GPU suốt lượt
(2,62 GiB). Trên cả 20 checkpoint của lượt `20261113_8ac386e_ffbc12`, mọi mảng quét trùng tuyệt đối với cách đọc file, và
mọi hàng lịch sử trong `metrics.yaml` của lượt ấy ra lại đúng; một lần chấm hết 2,9 s.

Lượt đo `20261116_d74dc94-dirty_ffbc12` (cùng cấu hình và dữ liệu với lượt trên; "dirty" là một sửa tài liệu chưa commit):

| | Lượt `8ac386e`, đọc file | Lượt `d74dc94`, `val` trên GPU |
|---|---|---|
| Từ lúc tạo thư mục run tới `model.pt` | 1 423 s | 1 016 s |
| Mỗi 1 000 bước, từ bước 1 000 | 40–121 s | 39–52 s, trung bình 41,8 s |
| GPU bận lúc học | ~33% | 72,5% (mẫu 10 s) |
| VRAM cao nhất | | 3 519 MiB của 4 096 |
| RAM trống thấp nhất | 1,27 GB | 1,27 GB |

- Đoạn tới bước 1 000 hết 174 s (lượt trước 131 s): gồm thống kê dải, dựng cửa sổ và lần đưa `val` lên GPU (~25 s đọc
  file lạnh). Trước thư mục run còn ~1 phút nạp tập `train`; cả `make wake-train` hết 17 phút 56 s.
- Chỗ nghẽn còn lại là chính bước học, ~40 ms mỗi bước với GPU bận ~73%.
- Hai lượt cùng cấu hình không cho cùng trọng số: bước GPU không lặp lại từng bit. Ở bước cuối, lượt `d74dc94` có ngưỡng
  0,875, `val` bắt 80,9% (55/68), lời nói 1,33/giờ, nhiễu 2,82/giờ, `test_neg` 3,16/giờ; lượt `8ac386e` có 0,83, 89,7%
  (61/68), 2,57, 2,94 và 4,55. So hai biến thể bằng `val` bắt ở bước cuối thì chênh vài câu trong 68 nằm trong dao động
  giữa hai lượt.
- Chỗ lệch do nhánh CTC phụ: học 200 bước hai lần từ cùng seed, có CTC thì loss lệch từ bước 4 và trọng số lệch tới
  0,025; bỏ CTC thì hai lần trùng từng bit. Bật `cudnn.deterministic` vẫn lệch (0,0054): `ctc_loss` lan ngược trên CUDA
  không tất định.
- Từ `c8c5f6eb`, `ctc_loss` tính trên CPU và cuDNN chỉ dùng kernel tất định; ở mạng tí hon của test, chỉ chuyển CTC thì
  trọng số còn lệch 1,5e-8, thêm cờ cuDNN thì 0, và `use_deterministic_algorithms` không báo op nào khác. Hai lượt
  `train()` 1 000 bước trên `vung1` và `noise3` từ cùng seed: trọng số lệch 0, lịch sử trùng.
- Giá: mỗi 1 000 bước ổn định 54,2–55,6 s, trước đó 41,8 s. CTC trên CPU một mình 52,6 s; một lần `ctc_loss` xuôi và
  ngược trên batch phụ (32 câu, 500 bước, 45 lớp) hết 12,2 ms trên CPU, 2,2 ms trên GPU. Một lượt 20 000 bước ước
  ~1 270 s từ thư mục run tới `model.pt`, chưa chạy đủ.

## 16. Học lại trên âm bản nhiễu `noise4` (E11-T60, 21/11)

Split `wake/noise4` (`ml/data/splits/wake/noise4/`): 32 nhóm, gồm 16 nhóm của `noise3` và 16 nhóm mới từ DNS, FSD50K (chỉ
CC0, CC-BY), nhạc MUSAN, QUT-NOISE HOME, The Sounds of Home. Mọi mẩu đã cắt về chỗ có tiếng. Có 75,6 / 10,8 / 9,5 giờ cho
`train` / `val` / `test`. Chủ repo giữ cả 32 nhóm, không nghe thử. Run `ml/artifacts/wake/runs/20261121_8837ff2_cfdb67`
(`make wake-features`, rồi `make wake-train` tại `8837ff29`): split `vung1` như lượt 3, `train_noise` 40 giờ (1,25 giờ
mỗi nhóm như lượt 3), `val_noise` 8 giờ, `train.noise_share` 0,25. Dựng nhiễu hết 12 phút, học 20 000 bước hết 23 phút.

- Bản float ở bước cuối: ngưỡng 0,835, `val` bắt 89,7%, lời nói 2,60 lần/giờ, `val_noise` của `noise4` 3,0 lần/giờ.
  Lượt 3 ở bước cuối: 0,83, 89,7%, 2,57 lần/giờ.

Int8 chấm như chip ở ngưỡng sản phẩm 800‰. Cột nhiễu tính trên 30 giờ mẩu `test` của `noise4`, 1 giờ mỗi nhóm có mẩu
(30 nhóm; cả 4 bản ghi QUT rơi vào `train`). Lượt 3 chấm trên cùng mẩu.

| Hàng | "vừng ơi" của chủ repo | Phiên khác (66, 1,13 giờ) | Nhiễu `test`, số lần (lần/giờ) |
|---|---|---|---|
| Lượt 3 `kl` (sản phẩm, §14) | **33 / 35** | 0 | **104 (3,5)** |
| `noise4` `kl` | 32 / 35 | 0 | 119 (4,0) |
| `noise4` `percentile` | 32 / 35 | 0 | 105 (3,5) |
| `noise4` `minmax` | 32 / 35 | 0 | 109 (3,6) |
| `noise4` `mse` | 32 / 35 | 0 | 121 (4,0) |

So từng nhóm, lượt 3 `kl` rồi `noise4` `kl`:

| Thay đổi | Nhóm |
|---|---|
| Ít báo nhầm hơn | đập gõ 12 → 6, thú nuôi 18 → 13, chuông FSD50K 11 → 7, cửa 4 → 1, tiếng cười 2 → 0 |
| Nhiều hơn | kéo đồ 2 → 29, bước chân 1 → 4, nhạc 5 → 7 |
| Như nhau hoặc lệch một | cọ xát 10, chuông AudioSet 8, hơi thở 7, tiếng cơ thể 4, mặt bàn 4 → 5 |

- Học trên 32 nhóm **không làm báo nhầm ít đi**. Run mới không hơn lượt 3 ở hàng nào: cùng lắm ngang trên nhiễu
  (`percentile` 3,5/giờ) và kém một câu "vừng ơi". Lượt 3 vẫn là sản phẩm.
- 29 lần kéo đồ của `kl` mới đều do một bản ghi, `dragging_Freesound_validated_50701_0`, cùng bản ghi gây 10 trong 11 lần
  báo nhầm của `noise2` (§14). Cả hai run chưa từng nghe nó: `noise4` xếp nó vào `test`. Lượt 3 chỉ báo nhầm 2 lần trên nó.
  Bỏ nó ra thì `kl` mới còn 90 lần, lượt 3 còn 102.
- Nhóm mới vẫn báo nhầm trên mẩu `test`, dù nhóm đã có trong lúc học: thú nuôi 13, chuông 7, mặt bàn 5, đồ gỗ 5. Với
  `noise_share` 0,25, mỗi batch có 25% cửa sổ nhiễu trong số cửa sổ âm bản không neo đầu câu, chia cho 32 nhóm. Chưa thử
  tăng tỉ lệ ấy.

Lượt 2 (22/11): `train.noise_share` 0,5, chủ repo chọn. Run `ml/artifacts/wake/runs/20261122_fe06352_c4755b` (`make
wake-train` tại `fe063527`, cùng đặc trưng như lượt 1), học hết 24 phút. Bản float ở bước cuối: ngưỡng 0,835, `val` bắt
85,3%, lời nói 2,93 lần/giờ, `val_noise` 1,55 lần/giờ.

| Hàng, 800‰ | "vừng ơi" của chủ repo | Phiên khác (66, 1,13 giờ) | Nhiễu `test` `noise4`, số lần (lần/giờ) |
|---|---|---|---|
| Lượt 3 `kl` (sản phẩm) | **33 / 35** | 0 | 104 (3,5) |
| Lượt 2 `kl` | 30 / 35 | 0 | 55 (1,8) |
| Lượt 2 `percentile` | 30 / 35 | 0 | 58 (1,9) |
| Lượt 2 `minmax` | 30 / 35 | 0 | 49 (1,6) |
| Lượt 2 `mse` | 30 / 35 | 0 | **44 (1,5)** |

- Báo nhầm trên nhiễu `test` giảm còn 42–56% của sản phẩm. Ở `mse`: kéo đồ 2 → 0, chuông 11 → 1, thú nuôi 18 → 5, đập gõ
  12 → 5, nhạc 5 → 1, hơi thở 7 → 3. Cọ xát 10 → 12 và chuông AudioSet 8 → 5 vẫn là hai nhóm báo nhầm nhiều nhất.
- Cả bốn hàng đều hụt ở cùng một phiên, `20261031_home_004`: 6 / 11, sản phẩm 9 / 11. Hai phiên kia 12 / 12. Ở hàng `kl`,
  bốn câu hụt có điểm 0,67, 0,78, 0,42, 0,55.

Cùng cách chấm như `make wake-ptq`, quét ngưỡng trên `val` và `test_neg` (lời nói, lần/giờ). `val_noise` của mỗi run là
của split nó học, nên cột ấy không so được giữa hai run:

| Hàng | Ngưỡng | `val` bắt | Lời nói `val` | `test_neg` | `val_noise` |
|---|---|---|---|---|---|
| Lượt 3 `kl` (sản phẩm) | 800‰ | 89,7% | 3,09 | 4,97 | 3,92 (`noise3`) |
| Lượt 3 `kl` (sản phẩm) | 600‰ | 94,1% | 8,77 | 14,69 | 11,76 (`noise3`) |
| Lượt 2 `kl` | 800‰ | 92,6% | 3,64 | 5,17 | 2,17 (`noise4`) |
| Lượt 2 `minmax` | 800‰ | 92,6% | 3,83 | 4,76 | 1,86 (`noise4`) |
| Lượt 2 `mse` | 800‰ | 89,7% | 3,51 | 4,60 | 1,76 (`noise4`) |
| Lượt 2 `mse` | 600‰ | 94,1% | 9,29 | 13,86 | 4,76 (`noise4`) |

- Ở 800‰, lượt 2 bắt trên `val` ngang hoặc hơn sản phẩm, báo nhầm trên lời nói ngang sản phẩm (`test_neg` 4,60–5,17 so với
  4,97). Lượt 2 chỉ kém ở giọng chủ repo, phiên 004.
- Hạ ngưỡng của lượt 2 xuống 550–600‰ thì bắt lại 33 / 35 câu trên board, nhưng báo nhầm trên lời nói `test_neg` tăng lên
  gần gấp ba (13,9–19,3 lần/giờ). Cách ấy không dùng được.

## 17. Học lại trên chuỗi có GTCRN (E11-T61, 30/11)

Run `ml/artifacts/wake/runs/20261130_1fe10f4_dbbaa3`: `make wake-features`, `wake-train`, `wake-ptq`, `wake-board`,
`wake-noise` với `SRPIPE_NS=gtcrn` tại `1fe10f40`, split `wake/vung1_gtcrn` và `wake/noise4_gtcrn` (ADR-0049). Mọi đặc
trưng đi qua chuỗi có GTCRN trong khe `ns` với sàn chung −12 dB (ADR-0048). Cấu hình như lượt 2 của §16 (`noise_share`
0,5). Đặc trưng dựng trong nhiều lần chạy tiếp từ 26/11 tới 30/11; lần cuối hết 5 giờ 21 phút với 10 worker. Học 20 000
bước hết 22 phút, mỗi 1 000 bước 55 s như §15. GPU bận 48%, VRAM 3,6 GB. Tiến trình giữ 7,4 GB RAM, RAM trống thấp nhất
0,6 GB.

- Bản float ở bước cuối: ngưỡng 0,785, `val` bắt 94,1% (64/68), lời nói 2,96 lần/giờ, `val_noise` 2,28 lần/giờ trên
  9,67 giờ, `test_neg` 5,33 lần/giờ.
- Thang int8 của `make wake-ptq`, mỗi hàng ở ngưỡng nó chọn trên `val`:

| Hàng | Ngưỡng | `val` bắt | Lời nói `val` / `test_neg`, lần/giờ | `val_noise`, lần/giờ |
|---|---|---|---|---|
| `kl` | 790‰ | 91,2% | 2,99 / 4,60 | 2,38 |
| `percentile` | 785‰ | 91,2% | 2,93 / 4,40 | 1,76 |
| `minmax` | 790‰ | 89,7% | 2,96 / 5,02 | 2,28 |
| `mse` | 795‰ | 89,7% | 2,93 / 4,29 | 1,76 |

Int8 chấm như chip ở 800‰. Mỗi run qua chuỗi của nó: run này qua chuỗi có GTCRN, sản phẩm qua chuỗi có sàn (§14, §16).
Cột nhiễu tính trên cùng 30 giờ mẩu `test` của `noise4` như §16.

| Hàng, 800‰ | "vừng ơi" của chủ repo | Phiên khác (66, 1,13 giờ) | Nhiễu `test` `noise4`, số lần (lần/giờ) |
|---|---|---|---|
| Lượt 3 `kl` (sản phẩm, chuỗi có sàn) | 33 / 35 | 0 | 104 (3,5) |
| Lượt 2 `kl` (§16, chuỗi có sàn) | 30 / 35 | 0 | 55 (1,8) |
| GTCRN `kl` | **34 / 35** | 0 | 51 (1,7) |
| GTCRN `percentile` | **34 / 35** | 0 | **44 (1,5)** |
| GTCRN `minmax` | **34 / 35** | 0 | 56 (1,9) |
| GTCRN `mse` | **34 / 35** | 0 | 49 (1,6) |

- Cả bốn hàng hơn sản phẩm ở mọi cột. Bắt thêm một câu "vừng ơi", không thức nhầm trên phiên board. Trên nhiễu, các hàng
  báo nhầm bằng 42–54% của sản phẩm, ít nhất là `percentile`.

Board C chạy chuỗi có sàn, vì bản dựng của nó không mang mạng `ns`. Khoá giữ một `wake` cho mọi board, nên run này cũng
được chấm qua chuỗi có sàn (`SRPIPE_NS` bỏ trống), cùng phiên, cùng mẩu nhiễu, ở 800‰:

| Hàng, chuỗi có sàn | "vừng ơi" của chủ repo | Phiên khác (66, 1,13 giờ) | Nhiễu `test` `noise4`, số lần (lần/giờ) |
|---|---|---|---|
| Lượt 3 `kl` (sản phẩm) | 33 / 35 | 0 | 104 (3,5) |
| GTCRN `kl` | **34 / 35** | 0 | 68 (2,3) |
| GTCRN `percentile` | **34 / 35** | 0 | **60 (2,0)** |
| GTCRN `minmax` | **34 / 35** | 0 | 66 (2,2) |
| GTCRN `mse` | **34 / 35** | 0 | 66 (2,2) |

- Trên chuỗi có sàn, run này vẫn hơn sản phẩm ở mọi cột của bảng, chỉ kém chính nó trên chuỗi GTCRN 10–17 lần báo nhầm.
  Nhưng trên lời nói `test_neg` của chuỗi có sàn nó báo nhầm nhiều hơn sản phẩm (§18), nên nó hợp board chạy GTCRN, không
  hợp board C.
- Hai chuỗi bắt cùng các câu, kể cả câu thứ 11 của phiên 004 vẫn ở 0,00. Cọ xát `_Gc4FE8H9h4`, bước chân `SVy8fhM_DRo` và
  chuông `g7mPRZt94P8` là ba bản ghi báo nhầm nhiều nhất trên chuỗi có sàn.
- Cùng cấu hình học, lượt 2 trên chuỗi có sàn chỉ bắt 30 / 35. Chuỗi GTCRN gỡ đúng chỗ lượt 2 hụt: phiên 004 lên 10 / 11
  ở mọi hàng, lượt 2 được 6 / 11.
- Ở phiên 004, sản phẩm sót câu thứ 6 (điểm 0,33) và câu thứ 11 (0,06). Run này đưa câu thứ 6 lên 1,00, nhưng câu thứ 11
  vẫn 0,00 ở cả bốn hàng.
- So từng nhóm nhiễu, sản phẩm `kl` rồi GTCRN `kl`:

| Thay đổi | Nhóm |
|---|---|
| Ít báo nhầm hơn | thú nuôi 18 → 4, đập gõ 12 → 4, chuông FSD50K 11 → 8, chuông AudioSet 8 → 1, hơi thở 7 → 2, cửa 4 → 0, mặt bàn 4 → 0, tiếng cơ thể 4 → 1, đồ gỗ 3 → 0, MUSAN 3 → 0 |
| Nhiều hơn | bước chân 1 → 3, kèn kẹt 0 → 1, quạt 1 → 2, nhóm `home` 0 → 1 |
| Như nhau hoặc lệch một | cọ xát 10 → 8, nhạc 5 → 4, đồ điện 2 → 1, kéo đồ 2, bíp 2, nước 2, tiếng cười 2 |

- Cọ xát vẫn là nhóm báo nhầm nhiều nhất, và cả 8 lần của nó do một bản ghi, `_Gc4FE8H9h4`.
- `command`, chưa học lại, chấm trên chuỗi có GTCRN cùng sàn (`afe/ns.md` §10.5): mọi lệnh 77% so với 76% của sàn, lời
  không phải lệnh bị từ chối 95–98% như sàn, nhưng lệnh kém nhất chỉ 45% ("đóng cửa", 5/11) so với 60% của sàn.

## 18. Nghe lại lần thức bằng mạng lệnh (16/12)

Board C đôi lúc thức vì tiếng ho và tiếng động (chủ repo 16/12). Phép thử ngoại tuyến này hỏi: trước khi thức, cho mạng `ctc`
của `command` đang có trên chip chấm lại đoạn vừa nghe với một lệnh duy nhất là "vừng ơi", thì bỏ được bao nhiêu lần báo
nhầm. Không học lại gì. Chạy một lần bằng script ngoài repo.

- Hai mạng sản phẩm, đều float, trên chuỗi có sàn của board C: `wake` `20261113_8ac386e_ffbc12`, `command`
  `20261007_439d763-dirty_f438bd`.
- Ở mỗi đỉnh điểm `wake`, đoạn chấm lại là log-mel từ 1,66 s trước đỉnh tới 0,13 s sau, tức 7 khúc 256 ms; ba chiều cao độ giữ
  ở trung bình lúc học. `ctc_score.decide` chấm nó như chip; `gap` là chỗ "vừng ơi" hụt so với vòng âm tự do (KẾ HOẠCH
  §3.12), phần nghìn nat mỗi khung.
- Báo nhầm đếm trên `val_noise` của `noise4` (9,67 giờ, 32 nhóm) và `test_neg` của `vung1` (19,33 giờ lời nói). Bắt đếm trên 35
  câu của chủ repo ở ba phiên mạng chưa học, và 68 mẩu TTS của `val_pos` đã qua phòng và nhiễu mô phỏng.

| Luật thức | Chủ repo | `val_pos` | Nhiễu, lần (mỗi giờ) | Lời nói, lần (mỗi giờ) |
|---|---|---|---|---|
| điểm ≥ 0,80, luật hiện nay | 33 / 35 | 61 / 68 | 34 (3,5) | 105 (5,4) |
| ≥ 0,80 và `gap` ≤ 180 | 33 / 35 | 59 / 68 | 7 (0,7) | 48 (2,5) |
| ≥ 0,80 và `gap` ≤ 160 | 33 / 35 | 57 / 68 | 3 (0,3) | 35 (1,8) |
| ≥ 0,98 thức ngay; 0,80–0,98 cần `gap` ≤ 160 | 33 / 35 | 58 / 68 | **3 (0,3)** | **36 (1,9)** |
| ≥ 0,98 thức ngay; 0,70–0,98 cần `gap` ≤ 160 | 33 / 35 | 60 / 68 | 7 (0,7) | 65 (3,4) |
| ≥ 0,80, `gap` ≤ 180, cả từ hơn từng phần của nó | 28 / 35 | 31 / 68 | 0 | 10 (0,5) |

- Tiếng động qua được `wake` mà không qua được chuỗi âm: `gap` của 34 lần nhầm có trung vị 306, của 33 câu chủ repo từ 2 tới 85.
  Nhóm tiếng cơ thể (ho, hắt hơi, thở dài, vỗ tay) nhầm 4 lần, `gap` 253–375, bị loại cả bốn.
- 25 trong 33 câu chủ repo bắt được có điểm ≥ 0,98 nên thức ngay. Câu còn lại chờ 7 khúc, ~0,85 s ở S3 🔬, tính từ 121,6 ms
  mỗi khúc (`latency.md`).
- Đoạn ngắn hơn không dùng được: với 1,28 s, ngưỡng `gap` giữ 59 / 68 mẩu TTS để lọt 2,7 lần nhiễu mỗi giờ thay vì 0,7.
- Làm trơn 10 khung thay 5 ở ngưỡng 0,7 bắt 62 / 68 mẩu TTS, nhiễu 3,3 và lời nói 4,3 lần mỗi giờ, so với 61 / 68, 4,0 và 5,5
  của 5 khung ở 0,8, đếm mọi lần vượt: bớt chừng một phần năm, ít hơn nhiều so với nghe lại.
- Run `20261130_1fe10f4_dbbaa3` (§17) đếm cùng cách, không nghe lại: 34 / 35, 61 / 68, nhiễu 19 lần (2,0), lời nói 156 lần
  (8,1). Nó hơn sản phẩm trên nhiễu và kém trên lời nói.
- Giới hạn: hai mạng float; nhiễu và lời nói đều mô phỏng; 35 câu là của một người trong phòng yên; chưa chạy trên board.
- Ngoài đời, board C ghi 130 lần thức từ 04/12 tới 16/12: 29 lần có lệnh trong 12 s sau, 72 lần chỉ có câu bị từ chối, 29 lần
  không có gì. Sự kiện không cho biết lần nào là thức nhầm, lần nào là gọi thử.

## 19. Báo nhầm trên dữ liệu đã học và chưa học (16/12)

Mạng float của hai run, điểm làm trơn 5 khung, khoá 2 s sau mỗi lần vượt, đếm trên shard rút theo seed. Run `20261122_fe06352_c4755b`
(§16, lượt 2) học trên `noise4`, nên `noise4/train_noise` là tiếng nó đã nghe; sản phẩm `20261113_8ac386e_ffbc12` học trên `noise3`.

| Lần mỗi giờ ở 0,8 (ở 0,6) | Giờ | `20261122_fe06352_c4755b` | Sản phẩm |
|---|---|---|---|
| `noise4/train_noise` | 10,0 | 1,0 (5,2), đã học | 4,5 (12,8) |
| `noise4/val_noise` | 9,7 | 2,1 (8,3) | 4,0 (12,1) |
| `vung1/train_neg` | 12,5 | 1,4 (5,0), đã học | 0,9 (4,5), đã học |
| `vung1/test_neg` | 12,1 | 6,6 (17,7) | 5,3 (16,6) |

- Trên chính tiếng động đã học, mạng vẫn báo nhầm một lần mỗi giờ: nó không đủ sức tách, không chỉ là thiếu tiếng để học.
- Tiếng động lạ nhầm gấp đôi tiếng đã học, lời nói lạ gấp bốn tới sáu lần, nên phần khái quát cũng còn chỗ.
- Mất mát của việc phụ CTC đứng ở 2,17–2,20 mỗi đơn vị từ bước 15 000 ở cả ba run gần nhất: thân mạng 64 kênh đoán âm rất kém.
- Bắt được trên `val` ở ngưỡng từng lần chấm nhảy từ 0,81 tới 0,93 trong 3 000 bước cuối của một run: trọng số của một bước là số
  may rủi.

## 20. Cách dạy mới và khối có cổng (E11-T65, 17/12)

Ba lượt học 20 000 bước trên `vung1` cộng `noise4`, chuỗi có sàn của board C, qua trang web. Chung `train.peak.weight=1
train.noise_changed=true train.average=0.999 train.word_label_alone=true` (KẾ HOẠCH §3.11); lượt 1 giữ mạng sản phẩm, lượt 2 thêm
`model.unit=gated`, lượt 3 thêm cổng và 10 khối. `train.mapped=[train_noise]` chỉ để đủ RAM. Đếm như §18: mạng float, làm trơn 5 khung,
khoá 2 s sau mỗi lần thức, 35 câu của chủ repo ở ba phiên chưa học, 68 mẩu TTS của `val_pos`, 9,67 giờ `noise4/val_noise`, 19,33 giờ
`vung1/test_neg`. Mỗi hàng ở ngưỡng cao nhất mà mạng bắt không kém sản phẩm trên cả hai bộ từ.

| Mạng | Trọng số | Ngưỡng | Chủ repo | `val_pos` | Nhiễu, mỗi giờ | Lời nói, mỗi giờ |
|---|---|---|---|---|---|---|
| Sản phẩm `20261113_8ac386e_ffbc12` | 104 321 | 0,83 | 33 / 35 | 61 / 68 | 2,69 | 4,55 |
| `20261122_fe06352_c4755b`, `noise4`, cách dạy cũ | 104 321 | 0,58 | 33 / 35 | 64 / 68 | 9,31 | 19,04 |
| Lượt 1, `20261217_940b4b1-dirty_20268c` | 104 321 | 0,98 | 33 / 35 | 63 / 68 | **0,10** | **2,28** |
| Lượt 2, có cổng, `20261217_f834146_23f40b` | 153 473 | 0,98 | 33 / 35 | 62 / 68 | 0,21 | 1,86 |
| Lượt 3, có cổng, 10 khối, `20261217_8716e20_2cf1e0` | 252 289 | 0,98 | 33 / 35 | 61 / 68 | 0,21 | 3,83 |

- Lượt 1 đạt luật của KẾ HOẠCH §3.11: nhiễu còn một phần hai mươi sáu, lời nói còn một nửa, với đúng mạng đang chạy trên chip. Trong 9,67
  giờ tiếng động nó thức nhầm một lần, sản phẩm 26 lần.
- Phần hơn đến từ cách dạy, không từ tập nhiễu: run `20261122_fe06352_c4755b` học cùng `noise4` mà báo nhầm nhiều hơn sản phẩm.
- Điểm của lượt 1 dồn về hai đầu: ở 0,80 nó bắt 33 và 67 mà lời nói nhầm 8,4 lần mỗi giờ, nên ngưỡng phải chọn lại, không giữ 0,80 của
  sản phẩm.
- Cổng không hơn rõ: lượt 2 thức nhầm vì lời nói 36 lần so với 44, vì tiếng động 2 lần so với 1, trong nhiễu đếm, mà mạng nặng hơn 47%. Ở
  ngưỡng 0,95 nó còn nhầm 3,4 lần mỗi giờ trên tiếng động, lượt 1 0,21, nhưng phần lớn là khởi động nguội của từng file (§23).
- 10 khối kém 6 khối: lượt 3 thức nhầm vì lời nói 74 lần, lượt 1 44 lần, với 2,4 lần trọng số.
- Chọn lượt 1: đạt luật, nhẹ nhất, và giữ đúng mạng cùng số ms mỗi lượt đang chạy trên chip. Chưa làm: chọn hàng int8 và ngưỡng, các phiên
  thu qua board (`make wake-board`, có câu gần giống), nghe thử trên board C 🔬.
- Cây mã của lượt 1 lúc học chỉ bẩn ở `docs/`.

## 21. Soát tập dương của `vung1` (17/12)

Mẩu "vừng ơi" giọng máy được giữ mà không nghe lại từng câu (`synth.heard_back: false`, ADR-0040). Phép soát này cho mạng `command` sản phẩm
`20261007_439d763-dirty_f438bd` chấm từng mẩu với riêng từ ấy như §18, cao độ giữ ở trung bình; mỗi mẩu tính theo bản rõ nhất trong tám lần
mô phỏng của nó. Đo thêm trên file tiếng gốc: đỉnh, độ phẳng phổ. Script chẩn đoán chạy một lần.

Tập dương có 1 744 mẩu TTS của 230 giọng (160 giọng mẫu từ kho, 46 người VIVOS, 24 giọng có sẵn) và 89 bản thu qua board của một người, chủ
repo. 68 mẩu TTS của 11 giọng nằm ở `val_pos`.

| `gap` của bản rõ nhất | Mẩu | Đỉnh file gốc, trung vị | Độ phẳng phổ, trung vị |
|---|---|---|---|
| tới 60 ‰ | 1 465 | 0,35 | 0,005 |
| 60–100 | 189 | 0,49 | 0,007 |
| 100–160 | 37 | 0,42 | 0,007 |
| 160–250 | 28 | 0,04 | 0,014 |
| trên 250 | 25 | 0,02 | 0,178 |

- 53 mẩu trên 160 (49 ở `train_pos`, 4 ở `val_pos`) mạng không nghe ra từ. 38 mẩu trong đó gần như câm, đỉnh dưới 0,06, chỉ còn tiếng rè hay
  ù rất nhỏ; 15 mẩu kia to bình thường mà đọc không ra từ. Mô phỏng kéo mọi mẩu về mức nói của người thật, nên cả tiếng rè cũng vào học to
  như lời và mang nhãn "vừng ơi": 2,9% mẩu dương, chừng một cửa sổ mỗi lô. Chưa có người nghe xác nhận.
- Lỗi dồn vào vài giọng mẫu: `fpt_open` `00001_003_00059`, `00001_000_00087`, `00000_038_00034`, `00000_024_00045` và `vlsp` `00033_001_00076`
  chiếm 30 trong 53 mẩu.
- Từ của chủ repo dài trung vị 0,64 s (0,59–0,70 ở khoảng giữa), của TTS 0,91 s (0,66–1,22), đo cùng cách: các khung trong 20 dB của khung to
  nhất. `train.word_tempo` đổi nhịp 0,85–1,15 không bù hết chỗ chênh ấy.
- `val_hard` chỉ có 11 mẩu và `val_pos` 68, trong đó 4 mẩu hỏng: một mạng đúng cũng không thể bắt đủ 68.
- Âm bản thì dày: 110 giờ lời nói của chừng 7 600 người, 40 giờ tiếng động từ 31 625 mẩu, trong đó 1 732 mẩu tiếng cơ thể (ho, hắt hơi…).
  Chỗ mỏng là tập dương.
- Ba run của §20 học trên đúng tập này. Chưa học lại trên tập đã bỏ mẩu hỏng nên chưa biết chúng làm mất bao nhiêu 🔬.

## 22. Run `20261217_940b4b1-dirty_20268c` sau int8 và trên board C (17/12)

Thang int8 S3 của lượt 1 ở §20, như chip chấm, đếm như §18:

| Hàng, ngưỡng ‰ | Chủ repo | `val_pos` | Nhiễu, mỗi giờ | Lời nói, mỗi giờ |
|---|---|---|---|---|
| Sản phẩm cũ, float, 800 | 33 / 35 | 61 / 68 | 4,03 | 5,54 |
| `percentile`, 800 | 33 / 35 | 67 / 68 | 1,76 | 8,69 |
| `percentile`, 900 | 33 / 35 | 67 / 68 | 0,62 | 5,28 |
| `percentile`, 950 | 33 / 35 | 66 / 68 | 0,31 | 3,57 |
| `percentile`, 970 | 33 / 35 | 65 / 68 | 0,10 | 2,64 |
| `kl`, 970 | 33 / 35 | 63 / 68 | 0,10 | 2,90 |

- int8 bằng float (§20). Hàng `percentile` nhỉnh hơn `kl` một hai mẩu, nên được khoá.
- Ngưỡng theo `val` của hàng `percentile`: 885 ở tối đa 3 lần mỗi giờ (mức của cấu hình), 940 ở 2, 965 ở 1,5, 991 ở 1 lần, khi ấy bắt được còn
  89,7%.
- `make wake-board` ở 950, các phiên thu qua board mà run không học: "vừng ơi" 33/35, gần hết ở 1,00; 1,13 giờ lời khác không vượt ngưỡng lần
  nào, điểm cao nhất 0,17. Các phiên ấy gồm "trợ lý", "chào mi na", nói tự do; phiên "mừng ơi, dừng ơi…" nằm trong tập học.
- Board C nhận ảnh `img-9c8381f8` qua OTA lúc 09:31 ngày 17/12, khoảng 70 s từ lúc mời tới lúc chạy lại. Chủ repo giữ ngưỡng 800 qua
  `SET_CONFIG kws/wake_th`, biết rằng ở mức ấy lời nói báo nhầm nhiều hơn mạng cũ. Chưa có số nghe thật trên board 🔬.

## 23. Ba lượt của §20 tìm tới gốc (17/12)

Mạng float của ba lượt và của sản phẩm cũ `20261113_8ac386e_ffbc12`, chuỗi có sàn, ngưỡng 0,80, làm trơn 5 khung, khoá 2 s; script chẩn đoán
chạy một lần.

**Khởi động nguội.** Hai mạng có cổng vượt ngưỡng ngay khung đầu của mỗi file, khi trước nó toàn số 0: 29 lần trong 29 file `val_noise`, 46 và
51 lần trong 58 file `test_neg`. Mạng 6 khối thường không lần nào. Bỏ các lần ấy, lượt 2 nhầm vì tiếng động 0,41 lần mỗi giờ ở 0,95, không
phải 3,4 như §20 ghi; kết luận của §20 ở 0,98 không đổi. Máy thật chỉ gặp nó một lần mỗi khi luồng bắt đầu lại.

**Nửa từ.** Trên 33 câu của chủ repo mạng chưa học và 66 mẩu `val_pos`, bỏ hay thay một âm tiết (ranh giới theo phép căn của mạng `command`),
hoặc đặt lời khác ngay trước từ. Mỗi ô: phần vượt 0,80 của chủ repo / của TTS.

| Cửa sổ | Sản phẩm cũ | Lượt 1 | Lượt 2 | Lượt 3 |
|---|---|---|---|---|
| đủ từ | 94% / 89% | 94% / 98% | 97% / 94% | 94% / 95% |
| chỉ "ơi" | 0% / 6% | 3% / **70%** | 9% / 53% | 3% / 48% |
| âm tiết khác + "ơi" | 9% / 20% | 0% / 62% | 6% / 44% | 12% / 35% |
| chỉ "vừng" | 0% / 14% | 18% / **82%** | 39% / 59% | 12% / 59% |
| "vừng" + lời khác | 6% / 15% | **55%** / 79% | 64% / 67% | 55% / 58% |
| lời khác ngay trước từ | 61% / 77% | **70%** / 88% | 70% / 88% | 67% / 89% |

- Không phải mạng nhận chất giọng máy: 26 mẩu "trợ lý" của cùng bộ TTS, sáu lượt mô phỏng mỗi mẩu, không mạng nào thức lần nào.
- Cách dạy của §20 gây ra một phần: `word_label_alone` bỏ mọi bước ngoài nhãn khỏi mất mát, nên cửa sổ dương thôi dạy rằng mới "vừng" thì chưa
  thức. Nhãn lại bắt đầu 0,2 s trước cuối từ, trong khi "ơi" của chủ repo dài 0,21 s (0,16–0,26), nên mạng bị dạy trả lời lúc vừa hết "vừng".
- Phía TTS chỉ có 198 mẩu không phải từ, so với 1 744 mẩu dương, và mỗi cửa sổ khó (1 121 mẩu, cả bản thu qua board) lặp chừng 570
  lần trong một lượt.
- Mẩu dương nào cũng đứng sau khoảng lặng, nên gọi khi đang nói thì số bắt được tụt 24 điểm ở chủ repo.

**Học thuộc.** Báo nhầm mỗi giờ ở 0,80, bỏ khởi động nguội:

| Tiếng | Giờ | Sản phẩm cũ | Lượt 1 | Lượt 2 | Lượt 3 |
|---|---|---|---|---|---|
| `noise4/train_noise` | 6,0 | 4,17 (chưa học) | 1,00 | 1,00 | 1,33 |
| `noise4/val_noise` | 9,7 | 4,03 | 2,28 | 2,17 | 3,10 |
| `vung1/train_neg` | 8,1 | 1,61 | 1,61 | 1,36 | **0,50** |
| `vung1/test_neg` | 8,2 | 5,73 | 7,93 | 7,56 | **9,75** |

- Lời lạ nhầm gấp 5 lời đã học ở lượt 1 và gấp 20 ở lượt 3: mạng 10 khối thua vì học thuộc. Tiếng động chỉ chênh hơn hai lần.
- Từ, mẩu khó và tiếng động đều bị đổi ngẫu nhiên lúc học, câu nói của `train_neg` thì không. Câu nói vì thế lặp lại y nguyên, và dấu vết của
  phép đổi thành dấu hiệu của từ.
- 162 lần nhầm của lượt 1 trên `test_neg`: 85% nằm giữa dòng nói, 10% sau quãng lặng trên 0,5 s. Âm tiết cuối hay gặp nhất là "người", "ơi",
  "ấy", "rồi", "tôi": vần mở có bán âm cuối như "ơi".
- Hai câu của chủ repo mà lượt 1 bỏ sót dài 0,91 và 0,99 s, to hơn nền 38 và 36 dB, không khác các câu bắt được; chưa rõ vì sao.

Công thức mới ở KẾ HOẠCH §3.11 sửa từng gốc ấy.

## 24. Lượt học thử của cách dạy mới, và chỗ từ thật sự hết (17/12)

Run `20261217_2251e69-dirty_0dfe0c`: 20 000 bước trên `vung1` cộng `noise4`, chuỗi có sàn, đúng mạng 6 khối của lượt 1 ở §20, cách dạy của
commit `bfbd87f1`. Cây mã chỉ bẩn ở `ml/tests/`. Đếm như §18 và §20.

| Mạng | Ngưỡng | Chủ repo | `val_pos` | Nhiễu, mỗi giờ | Lời nói, mỗi giờ |
|---|---|---|---|---|---|
| Lượt 1 | 0,98 | **33 / 35** | **63 / 68** | **0,10** | 2,28 |
| Lượt thử | 0,60 | 32 / 35 | 63 / 68 | 4,03 | 6,47 |
| Lượt thử | 0,80 | 30 / 35 | 57 / 68 | 1,24 | 2,17 |
| Lượt thử | 0,95 | 29 / 35 | 47 / 68 | 0,62 | 0,41 |

Không ngưỡng nào của nó bắt bằng lượt 1, nên lượt thử bị loại. Ba phép thử của §23, ở 0,80, chủ repo / TTS:

| Cửa sổ | Lượt 1 | Lượt thử |
|---|---|---|
| đủ từ | **94% / 98%** | 88% / 85% |
| chỉ "ơi" | 3% / 70% | **0% / 0%** |
| âm tiết khác + "ơi" | 0% / 62% | 0% / **5%** |
| chỉ "vừng" | 18% / 82% | **0% / 0%** |
| "vừng" + lời khác | 55% / 79% | **3% / 2%** |
| lời khác ngay trước từ | 70% / 88% | **79%** / 88% |
| báo nhầm mỗi giờ, lời đã học / lời lạ | 1,61 / 7,93 | 1,49 / **2,07** |

Nửa từ và học thuộc đã chữa được: lời lạ báo nhầm gấp 1,4 lời đã học, trước là gấp 4,9. Nhưng lượt thử bỏ sót cả những câu nó đã học. Trên
1 376 câu của `train_pos`, ở bước 19 000, nó bắt 86,4%, lượt 1 bắt 96,9% (ngưỡng 0,86 và 0,975). Chia theo đuôi im giữa lúc từ nghe hết và
cuối `speech_frames`, 1 293 câu to hơn nền từ 25 dB:

| Đuôi im | Câu | Lượt 1 | Lượt thử |
|---|---|---|---|
| tới 0,05 s | 690 | 99,0% | 93,5% |
| 0,05–0,12 s | 213 | 100% | 97,2% |
| 0,12–0,20 s | 172 | 100% | 96,5% |
| 0,20–0,30 s | 103 | 100% | 88,3% |
| trên 0,30 s | 115 | 99,1% | **73,0%** |

Gốc: `speech_frames` hết ở khung cuối còn trong 40 dB của đỉnh (`split.end_below_peak_db`), còn tai người và mạng hết nghe từ trước đó. Đuôi
ấy dài 0, 0,05 và 0,32 s ở 10, 50 và 90% của 13 408 câu `train_pos`. Cả nhãn lẫn chỗ cắt âm tiết đều tính từ cuối `speech_frames`, nên dữ
liệu tự mâu thuẫn:

- Chỗ cắt ở 0,55–0,75 của quãng ấy chứ không phải của phần nghe thấy. Theo phép căn của mạng `command`, 29% lần cắt để lại "vừng" còn hơn nửa
  "ơi", 8% còn nguyên từ; với từ nghe thấy dưới 0,5 s là 53% và 29%, với câu của chủ repo 65% và 10%. Tất cả mang nhãn "không phải từ".
- Nhãn bắt đầu 0,1 s trước cuối `speech_frames`, và với `peak.ahead` mọi đỉnh trước nhãn là sai. Cùng một tiếng "vừng ơi" vừa dứt vì thế là 1 ở
  mẩu không đuôi và 0 ở mẩu đuôi dài.

Sửa ở `b86442cd`: `load_set` tìm khung cuối còn trong 20 dB của khung to nhất, ở lần mô phỏng rõ nhất của mẩu, rồi nhãn và chỗ cắt tính theo
đó. Giữ "vừng" thì cắt ở 0,4–0,6, giữ "ơi" thì cắt ở 0,6–0,8, chỉ trên câu to hơn nền từ 20 dB. Trên 661 câu của `train_pos`, không lần cắt
nào còn hơn nửa âm tiết kia, 2% còn hơn một phần ba.

## 25. Lượt học thử thứ hai và bộ chấm 641 câu người lạ (17/12)

Run `20261217_b86442c-dirty_3f94da`: như §24 với chỗ từ hết đã sửa (`b86442cd`), cây mã chỉ bẩn ở `docs/`. Đếm như §18:

| Ngưỡng | Chủ repo | `val_pos` | Nhiễu, mỗi giờ | Lời nói, mỗi giờ |
|---|---|---|---|---|
| 0,80 | 32 / 35 | 60 / 68 | 1,86 | 4,24 |
| 0,90 | 31 / 35 | 56 / 68 | 0,31 | 2,22 |
| 0,95 | 30 / 35 | 53 / 68 | 0,21 | 1,09 |

Nó bắt lại 93% câu `train_pos` đã học (lượt thử đầu 88%, lượt 1 98%); câu đuôi dài trên 0,3 s lên 88% từ 70%.

Hai trong 35 câu của chủ repo không đủ từ: phiên 004 câu 0 và câu 10, `gap` của mạng `command` là 329 và 544 ‰, 33 câu kia từ 83 trở xuống.
Câu 10 dài 0,35 s; lượt 1 thức với nó ở 0,99, lượt thử 0,14. Trên 33 câu đủ từ, lượt 1 ở 0,98 và lượt thử ở 0,80 cùng bắt 31.

Chấm trên 35 và 68 câu không phân được hai cách dạy, nên thêm một bộ: 700 mẩu `_s2_` rút theo seed từ 240 người ViMD, chưa run nào của S3
nghe, hai lời, bốn tốc độ; 641 mẩu mạng `command` nghe ra từ (`gap` tới 100 ‰); một lần mô phỏng qua chuỗi có sàn. Mỗi mạng ở ngưỡng cho lời
nói `vung1/test_neg` (19,33 giờ) nhầm chừng 2 lần mỗi giờ. "Sau lời" là cùng câu ấy với lời người khác tới sát trước từ, to bằng từ.

| Mạng | Chủ repo: yên / sau lời | `val_pos`: yên / sau lời | Người lạ: yên / sau lời | Người lạ, yên, ở 0,9 / 1,1 / 1,3 / 1,5 lần | Nhiễu, mỗi giờ |
|---|---|---|---|---|---|
| Sản phẩm cũ `20261113_8ac386e_ffbc12` | 89% / 29% | 81% / 49% | 62% / 32% | 71 / 72 / 57 / 47% | 0,93 |
| Lượt 1 | **94%** / 71% | **90%** / 62% | **81%** / 48% | 82 / 83 / **81 / 79%** | **0,10** |
| Lượt thử đầu (§24) | 86% / 74% | 84% / 82% | 69% / 53% | 77 / 77 / 65 / 56% | 1,14 |
| Lượt thử thứ hai | 91% / **89%** | 82% / 81% | 69% / **54%** | 76 / 76 / 61 / 62% | 0,31 |

- Cách dạy mới hơn khi gọi lúc đang nói chuyện và không thức vì nửa từ (chủ repo: "vừng" + lời khác 3% so với 30% ở ngưỡng riêng từng
  mạng), nhưng mất 12 điểm ở giọng lạ lúc yên, nặng nhất khi nói nhanh.
- Giọng lạ là chỗ yếu chung: lượt 1 bắt 94% của chủ repo mà chỉ 81% của người lạ. Tập `vung1` không có mẩu nào nhanh hơn 1,1 lần và không
  có giọng ViMD; `vung2` có cả hai.

## 26. Bốn lượt nhỏ tách cách dạy khỏi độ sâu (17/12)

Mười nghìn bước mỗi lượt, cùng seed, chuỗi có sàn, chấm bằng ba bộ của §25, mỗi mạng ở ngưỡng cho lời nói `vung1/test_neg` nhầm chừng 2 lần mỗi giờ. Để vừa
RAM cạnh việc dựng dữ liệu của S31, script chẩn đoán chỉ nạp **một phần ba** `train_neg`, **một nửa** `train_noise`, và giữ log-mel ở 8 bit; không để lại run.
"Yên / sau lời" như §25.

| Lượt | Khác gì | Chủ repo | `val_pos` | Người lạ | Nhiễu, mỗi giờ |
|---|---|---|---|---|---|
| `old6` | cách dạy của lượt 1: nhãn 0,2–0,3 s, không cắt âm tiết, không lời xung quanh, câu nói không đổi, không `peak.ahead` | 91% / 57% | **85%** / 49% | **74%** / 36% | **0,21** |
| `new6` | cách dạy mới của §25 | 91% / 83% | 75% / **74%** | 62% / 45% | 0,41 |
| `new10` | cách dạy mới, mười khối | 83% / 86% | 75% / 72% | 60% / **48%** | **0,21** |
| `noparts6` | cách dạy mới, bỏ phần cắt âm tiết (`train.parts`) | 91% / **89%** | 74% / 62% | 63% / 45% | 0,52 |

Ít dữ liệu và ít bước không phải lý do chính. Chấm lại hai run học đủ ở bước 10 000 và 20 000, bộ người lạ rút lại (830 câu cùng cách dựng của §25):

| Run học đủ | Chủ repo | `val_pos` | Người lạ | Nhiễu, mỗi giờ |
|---|---|---|---|---|
| Lượt 1 (cách cũ), bước 10 000 | 91% / 71% | 85% / 56% | 77% / 38% | 0,10 |
| Lượt 1, bước 20 000 | 94% / 71% | 90% / 62% | **79%** / 42% | **0,10** |
| Lượt thử hai (cách mới), bước 10 000 | 91% / 91% | 79% / 71% | 64% / 42% | 0,41 |
| Lượt thử hai, bước 20 000 | 91% / 89% | 82% / 81% | 66% / **49%** | 0,31 |

- Cùng 10 000 bước, học đủ và học một phần chỉ lệch 0–4 điểm lúc yên, 4–14 điểm sau lời. Học thêm 10 000 bước được 2–5 điểm. Cách dạy mới mất 12–13
  điểm ở người lạ lúc yên dù học kiểu nào, và nhầm vì tiếng động gấp 3–4 lần.
- Chỗ mất không nằm ở việc cắt âm tiết: bỏ nó thì số lúc yên đứng nguyên. Mạng mười khối cũng không hơn mạng sáu khối.
- Giọng lạ yếu ở mọi lượt: `vung1` không có giọng ViMD và không có mẩu nhanh hơn 1,1 lần; nói nhanh 1,5 lần thì lượt thử hai còn 52%.

**Độ to lệch lúc học.** Khung to nhất của mỗi mẩu, như mạng nghe, trung vị (p10–p90):

| Tập | dB |
|---|---|
| `train_pos`, từ đánh thức mô phỏng | −0,3 (−19,9–12,3) |
| `train_neg`, câu nói lúc học | 10,1 (−10,5–15,9) |
| `val_neg`, `test_neg`, câu nói lúc chấm | 7,6 và 4,5 |
| 35 câu của chủ repo | 11,0 (9,7–13,4) |
| `train_pos` sau `word_gain_db` 0–20 dB | 9,7 (−11,0–25,2) |
| `train_neg` sau cùng phép ấy (`speech_changed`) | **17,9** (−2,1–30,3) |

`word_gain_db` có để nâng từ lẻ lên bằng câu nói (§8). `speech_changed` đem đúng phép ấy áp cho câu nói, và `noise_changed` áp cho tiếng động, nên âm bản lúc
học to hơn âm bản thật 10–13 dB, còn từ thì ở đúng mức của câu nói thật: "nhỏ hơn" thành dấu hiệu của từ. Lời đặt trước từ (`talk_share`) cũng lấy nguyên mức
của câu nói, to hơn từ ~10 dB, trong khi một người nói liền thì hai thứ ngang nhau. Sửa và chấm lại ở §28.

## 27. Giọng lạ: bắt được nhờ cả từ hay nhờ nửa từ (17/12)

Phép "nửa từ" của §23 trên bộ người lạ rút lại ở §26: 824 trong 830 câu tìm được ranh giới hai âm tiết. Mỗi mạng ở ngưỡng riêng, chỗ lời nói
`vung1/test_neg` nhầm chừng 2 lần mỗi giờ. Mỗi ô là phần câu làm mạng thức.

| Cửa sổ | Lượt 1 (cách cũ, đang ở board C), 0,98 | Lượt thử hai (cách mới), 0,90 | Sản phẩm cũ `20261113_8ac386e_ffbc12`, 0,83 |
|---|---|---|---|
| đủ từ | 81% | 67% | 71% |
| chỉ "ơi" | 58% | **0%** | 1% |
| âm tiết khác + "ơi" | 42% | **0%** | 3% |
| chỉ "vừng" | 71% | **1%** | 11% |
| "vừng" + lời khác | 70% | **4%** | 24% |
| lời khác ngay trước từ | 53% | **63%** | 48% |
| thức khi đủ từ, và không thức khi thay một nửa | 11% | **62%** | 45% |

- 86% số câu lượt 1 bắt được ở giọng lạ là câu nó vẫn thức khi một nửa từ bị thay bằng lời khác; ở lượt thử hai là 6%, ở sản phẩm cũ 36%. Con số
  79–81% của lượt 1 ở §25 và §26 vì thế không phải nhận ra "vừng ơi" mà là nhận ra một âm tiết, và mười ba điểm cách mới "mất" là phần ấy.
- Với người thật chỉ đo được ở chủ repo (§23): lượt 1 thức vì "vừng" + lời khác 55%, vì âm tiết khác + "ơi" 0%. Người lạ thật gọi "em ơi" thì
  chưa đo được 🔬.
- Từ đây mỗi lượt chấm bằng cả hai số: bắt khi đủ từ, và phần còn lại sau khi bỏ câu thức vì nửa từ.

## 28. Sửa độ to lệch: lượt nhỏ chấm lại (17/12)

Lượt nhỏ `gaintalk6`: cách dạy mới của §25 cộng `train.other_gain_db` ±10 dB và `train.talk_over_db` −10 tới 5 dB, còn lại đúng như `new6` của §26
(một phần ba câu nói, một nửa tiếng động, 10 000 bước, cùng seed). Ở ngưỡng cho lời nói nhầm chừng 2 lần mỗi giờ, "yên / sau lời" như §25:

| Lượt | Chủ repo | `val_pos` | Người lạ | Người lạ, yên, ở 0,9 / 1,1 / 1,3 / 1,5 lần | Nhiễu, mỗi giờ |
|---|---|---|---|---|---|
| `new6`, chưa sửa | 91% / 83% | 75% / 74% | 62% / 45% | — | 0,41 |
| `gaintalk6`, đã sửa | 89% / **89%** | 76% / **79%** | **68%** / **54%** | 74 / 77 / 64 / 54% | 0,41 |
| `tempo6`, đã sửa, thêm `train.word_tempo` 0,8–1,5 | 91% / **94%** | 79% / **82%** | **69%** / **59%** | 71 / 73 / 65 / **66%** | **1,14** |
| Lượt thử hai (§25), học đủ, bước 10 000 | 91% / 91% | 79% / 71% | 64% / 42% | 72 / 72 / 60 / 52% | 0,41 |

Báo nhầm mỗi giờ khi hạ, giữ và nâng mức của 8 giờ `test_neg` và 8 giờ `val_noise`:

| Mạng, ngưỡng riêng | Lời nói ở −10 / 0 / +10 dB | Tiếng động ở −10 / 0 / +10 dB |
|---|---|---|
| Lượt 1, 0,95 | 4,34 / 3,85 / 5,34 | 1,00 / 0,25 / 0,75 |
| Lượt thử hai, 0,85 | **5,96** / 3,48 / 2,11 | **1,88** / 0,88 / 0,50 |
| `gaintalk6`, 0,83 | 1,37 / 2,23 / 2,36 | 0,62 / 0,38 / 0,62 |

Ở ngưỡng 800 ‰ mà chủ repo giữ trên board:

| Mạng | Lời nói, mỗi giờ | Nhiễu, mỗi giờ | Chủ repo: yên / sau lời | Người lạ: yên / sau lời |
|---|---|---|---|---|
| Lượt 1, đang ở board B và C | 8,38 | 2,17 | 94% / 80% | 86% / 55% |
| `gaintalk6` | **2,38** | **0,62** | 89% / 89% | 70% / 57% |

- Độ to thôi là dấu hiệu của từ: câu nói nhỏ đi 10 dB không còn nhầm nhiều hơn. Đúng 830 câu của người lạ ấy hạ và nâng 10 dB thì số bắt chỉ đi từ
  67% sang 66% và 68%; câu to vẫn kém câu nhỏ 12 điểm vì thứ khác đi kèm trong mô phỏng, lượt 1 cũng vậy.
- Phần được rõ nhất là gọi lúc đang có người nói, 9 điểm ở người lạ. Nửa từ vẫn như §24: thay một âm tiết thì chỉ 3–5% còn thức.
- Chỗ hụt còn lại: nói nhanh (54% ở 1,5 lần), nền ồn (60% khi tiếng to hơn nền dưới 15 dB, 70% ở trên), và 19% số giọng mạng không nghe ra ở mọi
  tốc độ. `vung2` thêm giọng ViMD và mẩu nhanh.
- Đổi nhịp rộng tới 1,5 lần bù được 12 điểm ở câu nhanh nhất, nhưng nhầm vì tiếng động từ 4 lên 11 lần trong 9,67 giờ: kéo nhanh bằng cách bỏ
  khung làm tiếng va ngắn giống từ hơn. `vung2` có mẩu đọc nhanh thật, nên `word_tempo` giữ 0,85–1,15.
- Cách dạy này vào `wake.yaml`; lượt học đủ trên `vung2` chấm lại bằng các bảng trên.

**Theo vùng của giọng** (830 câu ấy, giọng nhái từ ViMD, mỗi mạng ở ngưỡng riêng):

| Vùng | Câu | `gaintalk6` | Lượt 1 | Sản phẩm cũ `20261113_8ac386e_ffbc12` |
|---|---|---|---|---|
| Bắc | 363 | 74% | 88% | 77% |
| Bắc Trung Bộ | 86 | 77% | 94% | 76% |
| Nam Trung Bộ, Tây Nguyên | 197 | 67% | 86% | 72% |
| Nam Bộ | 184 | **50%** | **58%** | **55%** |

- Mọi mạng từ trước tới nay đều hụt giọng Nam Bộ. `vung1` không có giọng nào được chọn theo vùng.
- Không phải vì âm đầu: chấm 1 907 mẩu `_s2_` bằng mạng `command` theo cách đọc Bắc ("v") và Nam ("d"), chỉ 0–1% mẩu nghe ra cách Nam, ở cả 307
  mẩu giọng Nam Bộ. Giọng nhái giữ chất giọng mà đọc "vừng" như người Bắc, nên người Nam thật nói "dừng ơi" thì chưa bộ nào có 🔬.

## 29. Lượt học đủ trên `vung2` (18/12)

`synth select` giữ 3 463 trong 3 760 mẩu "vừng ơi" và 430 trong 480 mẩu gần âm mà mạng `command` nghe ra đúng chữ (`gap` tới 100 ‰). `wake/vung2`:
`train_pos` 3 051 mẩu của 413 giọng, trong đó 347 mẩu giọng Nam Bộ; `val_pos` 412 mẩu của 55 giọng không vào `train`; `train_hard` 1 107. Ba file câu nói
giống `vung1` từng byte nên đặc trưng của chúng là liên kết; cả bản dựng hết 10 phút.

Run `20261217_a7fd9f0-dirty_499656`: cách dạy của KẾ HOẠCH §3.11, `vung2` cộng `noise4`, chuỗi có sàn, 20 000 bước, 63 phút (GPU giữ 330 MHz). Chấm trên
`val_pos` của `vung2`, giọng không mạng nào trong bảng đã học, 35 câu của chủ repo như §25, mỗi mạng ở ngưỡng cho lời nói `vung1/test_neg` nhầm chừng
2 lần mỗi giờ:

| Mạng | Chủ repo: yên / sau lời | Người lạ: yên / sau lời | Người lạ, nghe đủ từ | Nhiễu, mỗi giờ |
|---|---|---|---|---|
| Sản phẩm trước `20261113_8ac386e_ffbc12`, 0,91 | 89% / 29% | 68% / 33% | 50% | 0,93 |
| Lượt 1, đang ở board B và C, 0,99 | **94%** / 71% | 86% / 50% | 13% | **0,10** |
| `gaintalk6` (§28), 0,83 | 89% / **89%** | 75% / 58% | 67% | 0,41 |
| Lượt này, 0,80 | 91% / **89%** | **92,5%** / **86%** | **78%** | **0,10** |

"Nghe đủ từ" là phần câu làm mạng thức mà không thức khi một âm tiết bị thay bằng lời khác (§27). Theo vùng và nhịp, lúc yên:

| Mạng | Bắc | Bắc Trung Bộ | Nam Trung Bộ, Tây Nguyên | Nam Bộ | 0,9 / 1,1 / 1,3 / 1,5 lần |
|---|---|---|---|---|---|
| Lượt 1 | 91% | 96% | 89% | 69% | 88 / 88 / 84 / 83% |
| `gaintalk6` | 78% | 91% | 86% | 61% | 79 / 80 / 73 / 66% |
| Lượt này | **93%** | **100%** | **99%** | **87%** | **90 / 94 / 94 / 91%** |

Ở ngưỡng 800 ‰ mà chủ repo giữ trên board:

| Mạng | Lời nói, mỗi giờ | Nhiễu, mỗi giờ | Chủ repo: yên / sau lời | Người lạ: yên / sau lời |
|---|---|---|---|---|
| Lượt 1 | 8,38 | 2,17 | 94% / 80% | 91% / 60% |
| Lượt này | **1,97** | **0,10** | 91% / **89%** | **92,5%** / **85%** |

- Đạt cả ba điều của KẾ HOẠCH §3.11: nghe đủ từ 78% so với 13%; chủ repo kém một câu lúc yên, hơn sáu câu sau lời khác; ở 800 ‰ lời nói còn một phần
  tư, tiếng động còn một phần hai mươi.
- Giọng và nhịp là phần thiếu của `vung1`: cùng cách dạy, đổi sang `vung2` thì người lạ từ 75% lên 92,5%, câu nhanh nhất từ 66% lên 91%, Nam Bộ từ 61%
  lên 87%. Nam Bộ và VIVOS vẫn là chỗ thấp nhất, 87% và 85%.
- Nửa từ còn một đường: "vừng" rồi lời khác thức 12% ở giọng máy, 3% ở chủ repo (một câu); âm tiết khác + "ơi" 2% và 6%.
- Điểm không dồn về hai đầu như lượt 1: ngưỡng cho 2 lần mỗi giờ nằm đúng ở 0,80, nên giữ được mức chủ repo đã đặt.

**Sau int8, hàng `percentile`** (`make wake-ptq`, `make wake-board`):

| | float | int8 `percentile` |
|---|---|---|
| Ngưỡng `val` chọn ở tối đa 3 lần mỗi giờ | 735 ‰ | 735 ‰ |
| `val_pos` bắt được | 93,9% | 93,7% |
| Lời nói `val` / `test_neg`, mỗi giờ | 2,92 / 2,74 | 2,99 / 2,90 |
| `val_noise`, mỗi giờ | 0,21 | 0,21 |

Các phiên thu qua board mà run không học, ở 800 ‰: "vừng ơi" 32/35 (phiên 004 8/11, hai phiên kia đủ), điểm trung vị 1,00; 66 phiên không có từ,
1,13 giờ, thức nhầm một lần, trong khi lượt 1 không lần nào (§22). Ba câu hụt ở 0,71, 0,56 và 0,00; câu cuối là câu 10 dài 0,35 s của §25.

Mạng float theo ngưỡng, để chọn mức đặt trên board:

| Ngưỡng ‰ | Lời nói, mỗi giờ | Nhiễu, mỗi giờ | Chủ repo: yên / sau lời | Người lạ: yên / sau lời |
|---|---|---|---|---|
| 600 | 4,29 | 0,83 | 94% / 94% | 94,9% / 91% |
| 700 | 3,10 | 0,21 | 91% / 94% | 94,2% / 89% |
| 735 | 2,74 | 0,21 | 91% / 91% | 93,7% / 88% |
| 800 | 1,97 | 0,10 | 91% / 89% | 92,5% / 85% |
| 900 | 0,52 | 0,10 | 89% / 83% | 89,1% / 78% |

**Tiếng động `test` của `noise5`**, 36 nhóm, một giờ mỗi nhóm, int8 chấm như chip ở 800 ‰ (`make wake-noise`). Sáu nhóm ngoài trời chưa run nào học:

| Nhóm | Lượt 1 | Lượt này |
|---|---|---|
| Cả 36 giờ | 110 lần, 3,1 mỗi giờ | **15 lần, 0,4 mỗi giờ** |
| Ngoài trời: động cơ 8, thời tiết 2, chim 2, côn trùng 2, sân vườn 2, gia súc 0 | 16 lần trong 6 giờ | **1 lần** (thời tiết) |
| Nhạc | 15 | 0 |
| Bước chân, nước, hơi thở, gõ cửa, cười | 9, 9, 7, 7, 6 | 1, 1, 0, 0, 0 |
| Cọ xát (một bản ghi, `_Gc4FE8H9h4`) | 8 | 6 |

- Board B nhận ảnh `img-3514b2d6` qua OTA lúc 00:44 ngày 18/12, board C ảnh `img-e4c72941` lúc 07:58 (44 s từ lúc mời), cả hai giữ `kws/wake_th` 800.
  Từ 00:44 tới 07:26 board B, để trong phòng chủ repo, không thức lần nào; lượt 1 trong cùng phòng thức 7 lần từ 22:00 tới 00:43 🔬.
- Hàng này vào khoá ngày 18/12 thay lượt 1. Ảnh gợi ý 735; mức 800 chủ repo đã chọn vẫn hợp: hạ xuống 700 thêm 1–4 điểm bắt được, đổi lấy hơn một
  lần nhầm mỗi giờ.

## 30. Cùng cách dạy trên chuỗi UL-UNAS không sàn, cho S31 (18/12)

Run `20261218_24326d9_17c3d7`: `vung2_ulunas` cộng `noise4_ulunas` (`SRPIPE_NS=ulunas`, `SRPIPE_NS_FLOOR_DB=-128`), còn lại như §29, 46 phút. Đặc trưng
dựng hết 35 phút: ba file câu nói liên kết từ `vung1_ulunas`. Chấm như §29 trên chính chuỗi ấy, mỗi mạng ở ngưỡng cho lời nói `vung1_ulunas/test_neg`
nhầm chừng 2 lần mỗi giờ; "chủ repo" là 34 câu `vad` của chuỗi này cắt ra.

| Mạng | Chủ repo: yên / sau lời | Người lạ: yên / sau lời | Người lạ, nghe đủ từ | Nam Bộ | Nhiễu, mỗi giờ |
|---|---|---|---|---|---|
| Đang ở khoá S31, `20261113_8ac386e_ffbc12`, 0,85 | 82% / 47% | 73% / 35% | 54% | 56% | 1,14 |
| Lượt này, 0,80 | **97% / 97%** | **90%** / 76% | **82%** | **88%** | **0,31** |
| Mạng S3 của §29, đưa sang chuỗi này, 0,55 | 91% / 94% | 91,5% / **85%** | — | 84% | 1,34 |

- Đạt cả ba điều của KẾ HOẠCH §3.11 so với mạng trong khoá của S31. Nửa từ: "vừng" rồi lời khác thức 6%, âm tiết khác + "ơi" 2%; ở chủ repo 0% và 3%.
- Mạng S3 chạy thẳng trên chuỗi S31 gần bằng, nhưng cần ngưỡng 0,55 và nhầm vì tiếng động gấp bốn. Mỗi chuỗi vẫn một mạng riêng.
- Gọi khi đang có người nói kém lượt của §29 (76% so với 86%), chưa rõ vì sao 🔬.
- Đầu vào mô phỏng vẫn là micro INMP441 trong phòng. Board S31 nghe bằng micro tai nghe Bluetooth (ADR-1004 của fork), chưa bộ nào có kênh ấy 🔬.
- Sau int8 cho `esp32s31`, hàng `percentile`: ngưỡng `val` 700 ‰, bắt 92,5%, lời nói `test_neg` 2,95, `val_noise` 0,52 lần mỗi giờ; bản float 92,2%, 0,52.

## 31. "Vừng ơi" qua tai nghe, hai mạng của khoá (19/12)

Chủ repo thu 12 lần "vừng ơi" qua tai nghe, một file 28 s. Chạy qua chuỗi của từng chip, hàng int8 `percentile` trong khoá, ngưỡng đang
dùng, mỗi kênh của file một lượt, ở ba mức (0, −12, −24 dB). Chấm trên máy tính 🔬.

| Mạng | Ngưỡng ‰ | Kênh trái | Kênh phải | Điểm thấp nhất |
|---|---|---|---|---|
| S31 `20261218_24326d9_17c3d7`, UL-UNAS không sàn | 700 | **12/12** | **12/12** | 0,96 |
| S3 `20261217_a7fd9f0-dirty_499656` | 800 | 10/12 | 11/12 | 0,61 |

- Kết quả giống nhau ở cả ba mức, không lần báo nào ngoài 12 lời. S3 hụt lời thứ tư (0,61–0,77) và, ở kênh trái, lời thứ sáu (0,66).
- ASR 30M nghe mẩu cắt rời đúng "vừng ơi" 4/12, còn lại "vươn ơi", "vân ơi"; nghe cả file thì đúng 11/12.
- Lời có tiếng trên 12 kHz, hơn lúc lặng 28 dB, nên bản thu không đi qua đường gọi Bluetooth (mSBC 16 kHz hay CVSD 8 kHz) mà board S31
  dùng. Số này nói về giọng và mạng, chưa nói về đường tai nghe của board.
