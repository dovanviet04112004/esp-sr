# `vad` (E7-T3)

## 1. So với ngưỡng năng lượng trần trên tiếng Việt có nhãn

`make eval-vad` (`srpipe.scenes.vad`, `ml/configs/afe/vad.yaml`) tại `7edbdbb`, bản Python soi gương; hai lần chạy cho số trùng từng chữ.

| Mục | Giá trị |
|---|---|
| Tiếng | VIVOS `test`: 760 câu đọc, 19 người nói, 16 kHz (`manifests/speech/vivos.yaml`) |
| Cảnh | 48 = 6 nhiễu × 4 SNR × 2 mức; mỗi cảnh 120 s tiếng đọc chọn ngẫu nhiên, trước mỗi câu một khoảng im 0,5–2 s |
| Nhiễu | `_background_noise_` của Speech Commands: rửa bát, xe đạp tập, mèo kêu, ồn hồng, vòi nước, ồn trắng; lặp từ điểm ngẫu nhiên |
| SNR | 20, 10, 5, 0 dB: mức tiếng trên các bước nói so với mức nhiễu cả cảnh |
| Mức | −26 và −40 dBFS trên các bước nói, bình phương toàn thang, trước `agc` |
| Nhãn | mỗi bước 16 ms từ câu sạch: trong 40 dB dưới bước to nhất của câu **và** trên 10 dB so với nền của chính câu (phân vị 10) |
| Tổng | 227 430 bước nói, 267 847 bước im, ≈ 2,2 giờ |
| Máy dò trần | năng lượng bước so một ngưỡng cố định; ngưỡng được quét −80 … −10 dBFS và lấy giá trị cho F1 tốt nhất trên **toàn bộ** cảnh — đối thủ mạnh nhất nó có thể có |

Ô: F1 (% bỏ sót / % báo nhầm), gộp mọi cảnh của cột.

**Kéo dài 240 ms, như `dsp_afe` ra** (cả hai máy dò cùng kéo dài):

| Máy dò | tất cả | SNR 20 dB | SNR 10 dB | SNR 5 dB | SNR 0 dB | mức −26 dBFS | mức −40 dBFS |
|---|---|---|---|---|---|---|---|
| vad GMM, aggressiveness 0 | 0,775 (3,3 / 44,7) | 0,817 (0,9 / 36,4) | 0,819 (1,6 / 36,1) | 0,783 (2,7 / 43,7) | 0,689 (8,2 / 62,9) | 0,748 (0,9 / 56,2) | 0,807 (5,8 / 33,3) |
| vad GMM, aggressiveness 1 | 0,780 (6,9 / 38,8) | 0,828 (1,0 / 33,7) | 0,833 (2,5 / 31,6) | 0,806 (6,5 / 32,9) | 0,658 (17,7 / 57,3) | 0,766 (1,4 / 49,9) | 0,795 (12,3 / 27,8) |
| vad GMM, aggressiveness 2 | 0,791 (13,8 / 26,8) | 0,837 (1,2 / 31,3) | 0,841 (5,2 / 26,6) | 0,785 (18,7 / 22,0) | 0,688 (30,5 / 27,4) | 0,809 (7,1 / 31,3) | 0,772 (20,6 / 22,4) |
| vad GMM, aggressiveness 3 | 0,765 (24,1 / 19,2) | 0,860 (3,4 / 23,5) | 0,818 (14,4 / 20,5) | 0,734 (30,8 / 16,4) | 0,607 (48,1 / 16,1) | 0,796 (15,0 / 24,3) | 0,728 (33,2 / 14,0) |
| năng lượng trần, ngưỡng tốt nhất −42 dBFS | 0,717 (4,6 / 60,1) | 0,831 (8,1 / 24,5) | 0,720 (6,8 / 56,8) | 0,706 (2,9 / 66,4) | 0,641 (0,6 / 93,4) | 0,673 (0,2 / 82,6) | 0,772 (9,1 / 37,8) |

**Quyết định thô**, không kéo dài:

| Máy dò | tất cả | SNR 20 dB | SNR 10 dB | SNR 5 dB | SNR 0 dB | mức −26 dBFS | mức −40 dBFS |
|---|---|---|---|---|---|---|---|
| vad GMM, aggressiveness 0 | 0,798 (18,7 / 19,0) | 0,911 (6,1 / 10,2) | 0,868 (16,2 / 7,9) | 0,800 (24,6 / 11,1) | 0,632 (28,1 / 46,9) | 0,798 (9,8 / 30,6) | 0,798 (27,7 / 7,5) |
| vad GMM, aggressiveness 1 | 0,765 (27,5 / 14,4) | 0,913 (8,1 / 8,0) | 0,828 (24,9 / 5,4) | 0,725 (38,7 / 6,6) | 0,595 (38,6 / 38,0) | 0,790 (16,7 / 23,5) | 0,733 (38,4 / 5,4) |
| vad GMM, aggressiveness 2 | 0,711 (41,6 / 5,1) | 0,912 (9,8 / 6,4) | 0,768 (35,2 / 3,4) | 0,583 (57,3 / 3,3) | 0,495 (64,3 / 7,3) | 0,750 (35,4 / 6,5) | 0,668 (47,7 / 3,7) |
| vad GMM, aggressiveness 3 | 0,606 (55,3 / 2,5) | 0,849 (23,9 / 2,7) | 0,648 (51,0 / 2,0) | 0,476 (68,1 / 1,8) | 0,342 (78,5 / 3,7) | 0,685 (45,6 / 3,8) | 0,513 (65,0 / 1,2) |
| năng lượng trần, ngưỡng tốt nhất −45 dBFS | 0,697 (12,4 / 54,2) | 0,812 (21,7 / 12,2) | 0,691 (18,0 / 47,8) | 0,685 (7,4 / 66,0) | 0,639 (2,1 / 91,4) | 0,681 (0,8 / 78,7) | 0,720 (23,9 / 29,8) |

## 2. Đọc bảng

- GMM hơn máy dò trần ở **mọi** `aggressiveness` khi gộp mọi cảnh: F1 0,765–0,791 so với 0,717 có kéo dài; 0,798 so với 0,697 ở
  mức 0 thô. Đó là điều kiện xong của E7-T3.
- Chỗ máy dò trần thua là mức tiếng đổi: một ngưỡng phải phục vụ cả −26 và −40 dBFS, nên ở −26 dBFS nó báo nhầm 82,6%. GMM
  học mức nhiễu nền theo thời gian nên không cần biết trước mức.
- Ở SNR 20 dB máy dò trần có ngưỡng tốt nhất ngang mức 0 và 1 (0,831 so với 0,817 và 0,828), thua mức 2 và 3.
- `aggressiveness` đổi bỏ sót lấy báo nhầm: có kéo dài, mức 0 bỏ sót 3,3% và báo nhầm 44,7%, mức 3 bỏ sót 24,1% và báo
  nhầm 19,2%. Báo nhầm cao phần lớn do kéo dài phủ khoảng nghỉ: bỏ kéo dài, mức 0 còn 19,0%.
- Mức mặc định của chuỗi (`afe/vad_mode`) chưa chốt ở đây: `agc` chỉ thích nghi khi `vad = 1` (E7-T4) và thước cuối là của bộ
  nhận dạng (KẾ HOẠCH §3.15), nên chọn mức khi có số của hai thứ ấy.

## 3. Độ trung thành với WebRTC

Bản soi gương chạy khung 20 ms kèm bộ đếm kéo dài của WebRTC, so từng khung với gói `webrtcvad` (bản dựng sẵn của
`py-webrtcvad`) trên tiếng tổng hợp giống lời nói, ba mức, ồn trắng, hồng, nâu, SNR 20 và 5 dB, 18 cảnh × 12 s mỗi mức:
khớp **99,6%, 99,5%, 99,4%, 99,3%** số khung ở mức 0–3. Phần lệch nằm ở tín hiệu rất nhỏ và lúc mô hình nhiễu đang hội tụ,
nơi số học nguyên của WebRTC làm tròn bước cập nhật nhỏ về 0. `ml/tests/test_vad.py` giữ phép so này với ngưỡng 97%.

## 4. Giới hạn: nền ồn to

WebRTC chặn trung bình mô hình nhiễu ở 67–72 dB thang `int16` mỗi dải (`noise_mean_max_db`), nên nền ồn to hơn cỡ
−40 dBFS không được học thành nhiễu và bị gọi là lời nói. Trong phép đo `agc` (`agc.md`), lời nói −10 dBFS trên ồn trắng
SNR 20 dB (nền −30 dBFS) bị `vad` mức 0 gắn cờ nói gần như suốt cảnh. Mức 2 chịu được mọi cảnh ở đó; đó là lý do mức
gieo cho `afe/vad_mode` là 2.

## 5. Mức thấp của board B (E7-T6)

Lời nói trên board B ở −57 … −52 dBFS trước `agc` (`measurements/command.md` §12.4), dưới cả hai mức của §1. Cùng cảnh
của §1 (VIVOS test, nền `speech_commands`, nghỉ 0,5–2 s), thêm mức −50, −55, −60, −65 dBFS; `vad` mức 2 với 240 ms kéo
dài, đầu vào như chuỗi đưa hay nhân một độ lợi cố định chỉ cho `vad`. Đo 05/10 bằng script chẩn đoán chạy một lần; mỗi ô
gộp mọi nền của một mức và một SNR. Câu không chạm: câu của nhãn không bước `vad` nào chạm.

| Mức, SNR | F1 ở 0 / +6 / +12 / +18 / +24 dB | Bước có tiếng bị sót ở 0 / +12 / +24 dB | Báo nhầm ở 0 / +12 / +24 dB | Câu không chạm ở 0 / +12 / +24 dB |
|---|---|---|---|---|
| −40, 20 dB | 0,846 / 0,845 / 0,844 / 0,841 / 0,840 | 1,3 / 1,3 / 1,1% | 29,5 / 30,0 / 31,2% | 2 / 2 / 2 trên 232 |
| −40, 5 dB | 0,763 / 0,768 / 0,813 / 0,810 / 0,643 | 25,1 / 14,2 / 0,2% | 18,5 / 21,7 / 95,0% | 6 / 1 / 0 trên 221 |
| −40, 0 dB | 0,592 / 0,630 / 0,727 / 0,652 / 0,640 | 51,1 / 27,1 / 0,0% | 14,6 / 24,4 / 99,7% | 50 / 16 / 0 trên 227 |
| −50, 10 dB | 0,835 / 0,848 / 0,848 / 0,847 / 0,850 | 9,6 / 5,1 / 3,6% | 22,8 / 25,2 / 26,5% | 3 / 1 / 1 trên 224 |
| −55, 10 dB | 0,761 / 0,840 / 0,842 / 0,842 / 0,842 | 26,3 / 7,1 / 6,6% | 17,0 / 23,6 / 24,2% | 12 / 0 / 0 trên 231 |
| −60, 10 dB | 0,647 / 0,782 / 0,839 / 0,842 / 0,841 | 45,1 / 6,1 / 4,5% | 12,9 / 26,1 / 27,5% | 47 / 1 / 1 trên 230 |
| −60, 5 dB | 0,442 / 0,624 / 0,745 / 0,757 / 0,758 | 68,6 / 26,8 / 23,6% | 8,9 / 19,3 / 20,9% | 112 / 21 / 15 trên 231 |
| −65, 10 dB | 0,454 / 0,654 / 0,815 / 0,842 / 0,847 | 68,5 / 14,8 / 5,0% | 6,3 / 21,2 / 26,0% | 82 / 6 / 0 trên 217 |
| −65, 20 dB | 0,802 / 0,864 / 0,850 / 0,849 / 0,846 | 22,5 / 1,6 / 1,4% | 14,0 / 29,1 / 30,2% | 4 / 0 / 0 trên 223 |

Ở mức của board, đầu vào như chuỗi đưa sót phần lớn tiếng khi SNR từ 10 dB trở xuống, và nâng 12–24 dB đưa F1 về mức của
−40 dBFS. Ở −40 dBFS, nâng từ 18 dB làm nền ồn của SNR 5 và 0 dB thành tiếng nói (báo nhầm 94–100%); ở −26 dBFS của §1
còn tệ hơn. Không có một độ lợi cố định cho mọi mức: độ lợi cho `vad` phải theo mức của chính tín hiệu, ví dụ đưa nền
ồn về quanh −58 … −70 dBFS rồi chặn trần, mà mọi ô trên đều hợp: nền −45 dBFS của −40 dBFS SNR 5 không được nâng, nền
−70 dBFS của −60 dBFS SNR 10 được nâng 12 dB.

Độ lợi theo mức của chính tín hiệu: nền ồn là cực tiểu trượt nhân quả 1,5 s của năng lượng bước đã làm mượt (hệ số 0,25),
độ lợi cho `vad` bước sau = mức tham chiếu trừ nền, kẹp 0 … 24 dB (tham chiếu −58 … −70) hay 0 … 30 dB (−42 … −54);
cùng cảnh, thêm mức −26 dBFS của §1. Trung bình F1 của 4 SNR (20, 10, 5, 0 dB) mỗi mức, rồi của các mức trong cột:

| Tham chiếu nền | F1 ở −26 và −40 dBFS | F1 ở −50 dBFS | F1 ở −55 … −65 dBFS | Câu không chạm, −55 … −65 dBFS | Ô −26/−40 tụt nhất |
|---|---|---|---|---|---|
| như chuỗi đưa | 0,785 | 0,733 | 0,536 | 872 / 2 705 | — |
| −70 | 0,784 | 0,731 | 0,586 | 744 | 0,004 |
| −66 | 0,784 | 0,727 | 0,620 | 643 | 0,002 |
| −62 | 0,784 | 0,724 | 0,648 | 542 | 0,003 |
| −58 | 0,783 | 0,730 | 0,681 | 424 | 0,004 |
| −54 | 0,782 | 0,725 | 0,708 | 310 | 0,007 |
| −50 | 0,779 | 0,732 | 0,729 | 245 | 0,010 |
| −46 | 0,776 | 0,737 | 0,736 | 208 | 0,015 |
| −42 | 0,773 | 0,744 | 0,744 | 184 | 0,026 |

Tham chiếu càng cao càng đưa `vad` tới lời nhỏ, nhưng ở −26 và −40 dBFS cực tiểu trượt có lúc thấp hơn nền thật, nên
nâng một chút và báo nhầm thêm: F1 tụt tới 0,007 ở −54. Điều kiện xong của E7-T6 đòi F1 trên cảnh của §1 không kém, nên
bộ ước nền phải không bao giờ nâng cảnh to.

Độ lợi bám đỉnh: đỉnh là năng lượng bước lớn nhất, giữ rồi nhả 2 dB/s; độ lợi bước sau = đích trừ đỉnh, kẹp 0 … 30 dB, nên
không bao giờ nâng cảnh có đỉnh trên đích. Cùng cảnh và cùng cột với bảng trên:

| Đích đỉnh | F1 ở −26 và −40 dBFS | F1 ở −50 dBFS | F1 ở −55 … −65 dBFS | Câu không chạm, −55 … −65 dBFS | Ô −26/−40 tụt nhất |
|---|---|---|---|---|---|
| như chuỗi đưa | 0,785 | 0,733 | 0,536 | 872 / 2 705 | — |
| −40 | 0,782 | 0,702 | 0,703 | 358 | 0,016 |
| −36 | 0,771 | 0,698 | 0,707 | 353 | 0,050 |
| −32 | 0,765 | 0,708 | 0,719 | 290 | 0,083 |

Thua tham chiếu nền −54 ở mọi cột, và kéo −50 dBFS xuống 0,03 (−50 dBFS SNR 5 dB: 0,735 → 0,680, bỏ sót 30,0 → 37,8%).

Độ lợi theo phân vị: phân vị 10 (nền) và 90 (lời) của năng lượng các bước trong 6 s trước bước, nhân quả; độ lợi = tham
chiếu nền trừ nền, hay nhỏ hơn nữa nếu tham chiếu lời trừ lời nhỏ hơn, kẹp 0 … 30 dB; một biến thể đổi độ lợi không quá
6 dB/s. Cùng cảnh, cùng cột, chạy lại cả hai bộ ước trên (số trùng); thêm độ lợi trung bình trên bước có tiếng / bước im
của nhãn ở −40 dBFS SNR 20 dB:

| Bộ ước | F1 ở −26 và −40 dBFS | F1 ở −50 dBFS | F1 ở −55 … −65 dBFS | Câu không chạm, −55 … −65 dBFS | Ô −26/−40 tụt nhất | Độ lợi tiếng / im, dB |
|---|---|---|---|---|---|---|
| như chuỗi đưa | 0,785 | 0,733 | 0,536 | 872 / 2 705 | — | 0 / 0 |
| cực tiểu trượt, nền −54 | 0,782 | 0,725 | 0,708 | 310 | 0,007 | 6,6 / 8,1 |
| bám đỉnh, đích −40 | 0,782 | 0,702 | 0,703 | 358 | 0,016 | 0,1 / 1,1 |
| phân vị, nền −54 | 0,785 | 0,738 | 0,718 | 315 | 0,001 | 9,0 / 9,0 |
| phân vị, nền −54, lời −36 | 0,785 | 0,738 | 0,718 | 315 | 0,001 | 2,9 / 3,7 |
| phân vị, nền −54, lời −32 | 0,785 | 0,738 | 0,718 | 315 | 0,002 | 6,2 / 6,6 |
| phân vị, nền −54, lời −36, 6 dB/s | 0,785 | 0,741 | 0,721 | 313 | 0,001 | 3,0 / 3,6 |
| phân vị, nền −50, lời −36 | 0,784 | 0,742 | 0,738 | 245 | 0,003 | 3,0 / 3,9 |
| phân vị, nền −50, lời −32 | 0,783 | 0,743 | 0,739 | 244 | 0,005 | 6,7 / 7,6 |

Cái hại không nằm ở mức nâng mà ở độ lợi lệch giữa lúc nói và lúc im. Ở −40 dBFS SNR 20 dB, nền phân vị nâng 9,0 dB đều
cả hai loại bước và F1 giữ 0,833 như chuỗi đưa; cực tiểu trượt nâng ít hơn nhưng lúc im cao hơn lúc nói 1,5 dB, F1 tụt
0,827. Bám đỉnh lên trong khoảng nghỉ rồi sập ở bước to đầu câu: lúc im cao hơn lúc nói 1,0 dB ở đây, 2,0 dB ở −50 dBFS
SNR 5 dB (4,8 / 6,8), 2,5 dB ở −60 dBFS SNR 10 dB (15,4 / 17,9). Mô hình nhiễu của GMM học nền đã nâng, lời nói tới với
độ lợi thấp hơn, nên tiếng bị sót thêm đúng ở các ô SNR thấp.

Nền phân vị −54 giữ F1 trên cảnh của §1 ở 0,785 (lệch dưới 0,0005), ô tụt nhất 0,001, và hơn cực tiểu trượt ở mọi cột;
thêm tham chiếu lời −36 không đổi số mà bớt nâng cảnh vốn đủ to (9,0 → 2,9 dB ở −40 dBFS SNR 20 dB); giới hạn 6 dB/s nhích
thêm ở mức thấp. Nền −50 tới được lời nhỏ hơn (câu không chạm 245 so với 315) nhưng F1 trên §1 tụt 0,001–0,002. Ở
−55 … −65 dBFS câu không chạm còn 11,6%, gần hết ở SNR 5 và 0 dB. Thước quyết định là của E7-T6: các bộ ước này chạy trong
chuỗi trên 198 phiên `val` của `command/v5`, cắt như board (`measurements/command.md` §12.6).

## 6. Trong chuỗi, cắt như board trên `val` (E7-T6)

198 phiên `val` của `command/v5` (1 583 mẩu) dựng lại từng phiên qua đường mô phỏng board, chuỗi sản phẩm và luật cắt
cửa sổ của `contracts/listen.yaml` trên `vad` của chuỗi, như `measurements/command.md` §12.6; script chẩn đoán chạy một lần
05/10 trên code hiện tại. Bộ ước của §5 đưa đầu vào đã nâng cho `vad` của chuỗi (phân vị trên tần suất 1 dB của năng lượng
bước trong 6 s); `agc` vẫn theo `vad` ấy. Phiên lấy nhiễu với xác suất 0,85, SNR 0 … 30 dB, từ bốn kho: ồn `musan` (trọng
số 3), DEMAND (2), nhạc `musan` (1), người nói `musan` (1) (`configs/scenes/device.yaml`).

Mẩu mất vì gộp là mẩu thứ hai trở đi của một cửa sổ nhiều mẩu: board chỉ quyết định 3,75 s cuối của câu. Mẩu một mình, đủ
tiếng là mẩu đứng một mình trong cửa sổ, tiếng sau điểm kết không quá 15 bước và không có tiếng trước điểm mở.

| Đầu vào `vad` | Mẩu không chạm | Cửa sổ mất > 15 bước tiếng cuối | Mẩu mất vì gộp | Cửa sổ dài hơn 12 s | Đủ 2,0 s trước câu | Mẩu một mình, đủ tiếng |
|---|---|---|---|---|---|---|
| như chuỗi đưa | 50 (3,2%) | 12,9% | 6,9% | 40 | 70,9% | 74,7% |
| nền −50 | 0 | 2,8% | 21,4% | 118 | 39,5% | 67,0% |
| nền −54 | 0 | 2,9% | 21,7% | 119 | 39,2% | 66,3% |
| nền −58 | 0 | 3,0% | 21,9% | 116 | 38,8% | 66,1% |
| nền −62 | 0 | 3,1% | 21,4% | 116 | 40,6% | 66,8% |
| nền −54, lời −36, 6 dB/s | 0 | 3,5% | 14,2% | 71 | 52,7% | 76,2% |
| nền −58, lời −36, 6 dB/s | 0 | 3,5% | 14,1% | 70 | 52,6% | 76,2% |
| nền −62, lời −36, 6 dB/s | 0 | 3,5% | 14,0% | — | — | 76,4% |
| nền −58, lời −40, 6 dB/s | 0 | 3,5% | 13,5% | — | — | 77,2% |
| nền −58, lời −44, 6 dB/s | 0 | 3,7% | 12,8% | — | — | 77,8% |

Tách theo kho nhiễu, mẩu mất vì gộp / mẩu một mình, đủ tiếng:

| Kho (phiên, mẩu) | như chuỗi đưa | nền −54 | nền −58, lời −44, 6 dB/s |
|---|---|---|---|
| không nhiễu (34, 271) | 0,0% / 84,1% (không chạm 5,2%) | 2,2% / 92,6% | 0,0% / 94,8% |
| DEMAND (49, 392) | 1,5% / 83,2% | 15,3% / 72,4% | 5,6% / 86,2% |
| ồn `musan` (72, 576) | 10,1% / 71,0% | 21,0% / 68,1% | 15,5% / 75,3% |
| nhạc `musan` (19, 152) | 5,9% / 67,8% | 46,1% / 37,5% | 21,7% / 65,8% |
| người nói `musan` (24, 192) | 18,8% / 60,9% | 45,3% / 34,4% | 30,2% / 53,6% |

Nâng chữa đúng hai lỗi E7-T6 nhắm tới: không mẩu nào bị sót, mất tiếng cuối từ 12,9% còn 3%. Ở phòng im nó là lợi thật,
84,1 → 92,6%. Nhưng nó đưa cả nền vào vùng GMM nghe được, và GMM không tách được người nói với nhạc hay tiếng người nền:
ở mọi kho có nhiễu `vad` bật trong khoảng nghỉ 1,2–3,0 s giữa hai mẩu, nối chúng thành một cửa sổ. Ở SNR 20–30 dB vẫn mất
18,2% vì gộp, so với 3,0% của chuỗi đưa: chuỗi hiện tại không nghe nền nhỏ, và chính sự điếc ấy giữ cửa sổ của nó gọn.
Mức tham chiếu nền −50 … −62 không đổi gì; giới hạn theo lời bớt nâng khi phân vị 90 đã cao, tức đúng ở phiên có nhạc hay
người nói nền. Tham chiếu lời càng thấp càng gọn: −36 cho 76,2%, −44 cho 77,8%, hơn chuỗi đưa 3,1 điểm, gần hết nhờ phòng
im và ồn không phải tiếng người; với nhạc và người nói nền vẫn thua chuỗi đưa 2 và 7 điểm.

Kết luận 05/10: nâng đầu vào chỉ đổi sự điếc với lời nhỏ lấy sự điếc với nền nhỏ, vì GMM chỉ phân biệt theo mức và phổ
thô, không tách được người dùng với tiếng người hay nhạc ở nền. Mức lợi trên thước gián tiếp (3 điểm) không đáng một lượt
dựng lại mọi đặc trưng; chủ repo chốt giữ `vad` như hiện tại và chuyển câu hỏi sang `vad` học, đầu VAD của RNNoise-16k ở
E9, đo bằng chính bảng trên. Cửa 3 với chuỗi nâng không chạy.

RNNoise gốc của xiph (`pyrnnoise` 0.4.5, `ml/afe_ref/rnnoise`) cũng phụ thuộc mức. Trên phiên `val` đầu tiên (người nói
nền `musan` ở SNR 6,9 dB; người dùng −75 dBFS trước `agc`, nền −86 dBFS), xác suất tiếng nói của nó lớn nhất 0,49 với
đầu vào như chuỗi đưa. Nâng đầu vào cố định, bước có tiếng người dùng / bước khác vượt 0,5: +10 dB 1% / 0%, +20 dB 18% /
3%, +30 dB 38% / 9%, +40 dB 47% / 13%. Nên `vad` học cũng phải được đưa về mức nó học, hoặc học ở mọi mức. Bảng trên cho
RNNoise gốc, như chuỗi đưa và nâng như dòng nền −58, lời −44, chạy sau khi xong `command/v5` vì tốn CPU.

## 7. VAD học công khai so với GMM (E9-T14, thử 10/12)

Chạy thử trên máy tính, bản float của từng model, chưa lượng tử, chưa qua chuỗi. Cảnh dựng như §1 (VIVOS `test`, nghỉ 0,5–2 s,
nhãn từ câu sạch), mỗi cảnh 60 s lời đọc, thêm nền và mức:

| Mục | Giá trị |
|---|---|
| Nền | 6 nền `speech_commands` của §1 (gộp thành "ồn khác"); nhạc `musan` và người nói `musan`, mỗi cảnh một đoạn ngẫu nhiên; DEMAND `PCAFETER` (căng tin), `DLIVING` (phòng khách), `TCAR` (trong xe), kênh 1 |
| SNR, mức | 20, 10, 5, 0 dB; −26, −40, −55 dBFS trên các bước nói, trước `agc` |
| Tổng | 132 cảnh, 3,08 giờ |
| GMM | bản soi gương `srpipe.dsp.afe.vad`, quyết định thô từng bước, bốn mức |
| Silero VAD 6.3 | `silero_vad.onnx` của gói PyPI (sha256 `f6f4407b41e05e27…`), onnxruntime, khung 512 mẫu (32 ms) kèm 64 mẫu ngữ cảnh, trạng thái LSTM giữ suốt cảnh; xác suất một khung gán cho hai bước 16 ms |
| TEN VAD 1.0.6.10 | thư viện của gói PyPI (`libten_vad.so` sha256 `5abfe6bf6e9a4fce…`), bước 256 mẫu đúng lưới, PCM `int16` |
| FireRedVAD 0.0.2 | model streaming `Stream-VAD` (`model.pth.tar` sha256 `ec88a8ae8ac5f004…`), torch CPU, khung 10 ms; xác suất một bước là lớn nhất của các khung bắt đầu trong bước |
| Chấm | như §1: cả bốn bộ kéo dài 240 ms như `dsp_afe`; model ở ngưỡng 0,5 và ở một ngưỡng tốt nhất trên mọi cảnh (quét 0,05–0,95) |

Ô: F1 (% bỏ sót / % báo nhầm), gộp mọi cảnh của cột.

| Bộ dò | tất cả | ồn khác | nhạc | người nói nền | căng tin | phòng khách | trong xe | SNR 20 | SNR 10 | SNR 5 | SNR 0 | −26 dBFS | −40 dBFS | −55 dBFS |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| GMM mức 0 | 0,753 (3,3 / 52,2) | 0,786 (5,3 / 40,2) | 0,679 (0,7 / 81,2) | 0,651 (0,1 / 90,6) | 0,722 (1,4 / 66,6) | 0,753 (1,5 / 54,7) | 0,808 (0,6 / 39,3) | 0,783 (0,9 / 46,4) | 0,771 (1,7 / 50,6) | 0,762 (2,3 / 52,2) | 0,698 (8,3 / 59,5) | 0,714 (0,6 / 66,8) | 0,771 (2,7 / 49,3) | 0,779 (6,5 / 40,1) |
| GMM mức 1 | 0,761 (5,4 / 47,0) | 0,786 (8,6 / 35,8) | 0,688 (1,3 / 76,7) | 0,653 (0,1 / 89,7) | 0,755 (2,6 / 54,4) | 0,784 (2,4 / 44,4) | 0,819 (0,7 / 36,5) | 0,795 (1,1 / 42,9) | 0,783 (2,3 / 46,1) | 0,775 (5,0 / 44,6) | 0,690 (13,2 / 54,1) | 0,731 (0,9 / 60,8) | 0,777 (5,3 / 43,6) | 0,777 (9,7 / 36,2) |
| GMM mức 2 | 0,765 (10,6 / 38,4) | 0,779 (16,1 / 27,4) | 0,700 (4,1 / 67,9) | 0,663 (0,2 / 85,6) | 0,791 (8,9 / 35,2) | 0,802 (5,9 / 35,0) | 0,831 (0,9 / 33,3) | 0,810 (1,4 / 38,4) | 0,793 (4,1 / 40,9) | 0,765 (14,0 / 34,2) | 0,685 (23,1 / 40,0) | 0,764 (2,8 / 48,3) | 0,784 (8,3 / 37,6) | 0,745 (20,7 / 29,1) |
| GMM mức 3 | 0,656 (39,8 / 20,3) | 0,658 (42,3 / 15,4) | 0,594 (40,9 / 34,6) | 0,635 (27,8 / 46,6) | 0,624 (46,3 / 16,5) | 0,653 (42,1 / 16,8) | 0,764 (26,0 / 16,6) | 0,727 (30,6 / 18,3) | 0,673 (37,1 / 21,2) | 0,634 (43,6 / 19,1) | 0,582 (47,8 / 22,8) | 0,789 (5,3 / 38,3) | 0,775 (21,9 / 20,9) | 0,145 (92,0 / 1,5) |
| silero 0,5 | 0,821 (2,9 / 34,2) | 0,853 (3,7 / 25,7) | 0,817 (2,6 / 35,6) | 0,671 (0,5 / 82,1) | 0,785 (2,5 / 45,5) | 0,836 (2,5 / 30,8) | 0,855 (1,6 / 26,9) | 0,839 (1,6 / 30,8) | 0,824 (1,7 / 35,7) | 0,823 (1,9 / 35,6) | 0,797 (6,3 / 34,6) | 0,821 (2,1 / 34,2) | 0,823 (2,6 / 35,2) | 0,820 (3,9 / 33,1) |
| silero tốt nhất 0,80 | 0,831 (5,6 / 28,4) | 0,855 (6,4 / 22,0) | 0,839 (6,4 / 25,8) | 0,682 (0,9 / 77,4) | 0,832 (7,6 / 26,6) | 0,849 (5,4 / 24,5) | 0,857 (2,2 / 25,5) | 0,850 (2,3 / 27,6) | 0,838 (2,8 / 31,0) | 0,840 (4,2 / 28,7) | 0,795 (13,1 / 26,5) | 0,833 (3,7 / 29,5) | 0,835 (4,5 / 29,6) | 0,826 (8,5 / 26,1) |
| ten 0,5 | 0,781 (5,4 / 41,4) | 0,817 (8,2 / 28,8) | 0,758 (2,4 / 52,3) | 0,657 (0,3 / 87,7) | 0,713 (2,2 / 68,4) | 0,788 (3,0 / 42,5) | 0,834 (2,1 / 31,1) | 0,811 (1,9 / 37,5) | 0,788 (3,3 / 43,3) | 0,786 (4,4 / 42,2) | 0,737 (11,9 / 42,6) | 0,782 (3,4 / 42,6) | 0,792 (4,1 / 41,4) | 0,769 (8,6 / 40,1) |
| ten tốt nhất 0,65 | 0,801 (10,2 / 29,8) | 0,817 (14,7 / 20,4) | 0,807 (7,2 / 32,4) | 0,672 (1,0 / 80,8) | 0,793 (6,1 / 38,4) | 0,839 (5,7 / 26,4) | 0,848 (3,6 / 25,9) | 0,839 (3,3 / 29,0) | 0,820 (5,8 / 31,7) | 0,808 (8,9 / 30,4) | 0,732 (22,9 / 28,0) | 0,810 (6,7 / 31,4) | 0,813 (8,5 / 30,1) | 0,780 (15,4 / 27,8) |
| firered 0,5 | 0,787 (13,9 / 28,3) | 0,799 (18,5 / 19,5) | 0,795 (9,7 / 32,1) | 0,695 (2,2 / 70,6) | 0,754 (13,0 / 39,2) | 0,798 (12,3 / 27,7) | 0,853 (4,6 / 23,8) | 0,835 (7,3 / 25,2) | 0,798 (12,5 / 28,2) | 0,778 (14,9 / 29,7) | 0,735 (21,0 / 30,1) | 0,807 (2,5 / 37,3) | 0,826 (4,4 / 32,0) | 0,712 (34,8 / 15,5) |
| firered tốt nhất 0,35 | 0,800 (7,2 / 34,0) | 0,827 (9,7 / 24,4) | 0,790 (5,6 / 38,9) | 0,683 (0,8 / 76,9) | 0,753 (6,2 / 49,7) | 0,800 (6,1 / 35,3) | 0,853 (2,1 / 26,6) | 0,837 (3,0 / 29,8) | 0,813 (4,8 / 34,7) | 0,797 (7,1 / 35,7) | 0,752 (13,9 / 35,9) | 0,790 (2,0 / 42,3) | 0,816 (3,4 / 35,7) | 0,792 (16,1 / 24,0) |

- **Silero dẫn**: 0,821 ở ngưỡng mặc định, 0,831 ở ngưỡng tốt nhất 0,80, so với 0,765 của GMM mức 2; vừa bỏ sót ít hơn vừa báo nhầm
  ít hơn. Hơn nhiều nhất ở nhạc (+14 điểm), SNR 0 dB (+11) và lời nhỏ −55 dBFS (+8), đúng hai chỗ yếu của §5, §6.
- **Không bộ nào tách người nói nền**: cột ấy 0,66–0,70 ở mọi bộ, báo nhầm 70–90%. Model chung chỉ biết có tiếng người hay không;
  nhãn của cảnh chỉ tính người dùng. Đây là phần §6 thấy làm gộp mẩu, và không model nào trong bảng chữa được.
- TEN hơn GMM ít (0,801 ở ngưỡng tốt nhất) và thua Silero ở mọi cột trừ "người nói nền" (ngang).
- FireRedVAD streaming phụ thuộc mức: ở −55 dBFS bỏ sót 35% tại 0,5 (chuẩn hoá đặc trưng cố định của nó), nên tổng chỉ 0,787–0,800.
- Báo nhầm của mọi bộ cao một phần vì nhãn: khoảng nghỉ giữa các từ trong câu tính là im, và 240 ms kéo dài phủ lên đó; phần ấy như
  nhau cho mọi bộ.
- Tốc độ trên máy tính (một nhân, gồm cả Python): Silero 318, FireRedVAD 293, TEN 169 lần thời gian thực; chưa nói gì về chip.
- Chưa có: VADNet của ESP-SR (chỉ chạy trên chip, qua app `espsr_compare` trên board B); MarbleNet (cần NeMo); Cửa 3; cỡ và
  chi phí int8 trên esp-dl. Thước của chuỗi ở §8. Script thử nằm ngoài repo, ở `interim/vad_bench/tools/` dưới data root,
  chưa thành bước `make`.

## 8. Silero trong chuỗi, cắt như board trên `test` (E9-T14, thử 10/12)

250 phiên `test` của `command/v9` (2 000 mẩu, 8 mẩu một phiên) dựng lại như bản dựng đã dựng: đường mô phỏng board, chuỗi sản
phẩm, `vad` GMM của chuỗi. Silero 6.3 float (onnxruntime, như §7) chạy trên tiếng ra của chuỗi theo hai cách: trước `agc`
(tiếng ra chia độ lợi `agc` từng bước, cái GMM nghe) và sau `agc` (tiếng ra như chuỗi đưa). Cờ của nó kéo dài 240 ms như
`dsp_afe`, rồi cửa sổ cắt theo luật `contracts/listen.yaml` như §6. Thước như §6, tiếng của người dùng là `heard`: GMM chạy
trên tiếng người nói không nhiễu ở micro, đưa về đích `agc` (`device.talker_vad`, cái bản dựng cắt theo).

| Đầu vào `vad` | Mẩu không chạm | Cửa sổ mất > 15 bước tiếng cuối | Mẩu mất vì gộp | Cửa sổ dài hơn 12 s | Đủ 2,0 s trước câu | Mẩu một mình, đủ tiếng |
|---|---|---|---|---|---|---|
| GMM như chuỗi đưa | 56 (2,8%) | 27,8% | 8,3% | 46 | 70,6% | 60,4% |
| Silero trước `agc`, 0,3 | 13 (0,7%) | 17,3% | 5,5% | 34 | 77,9% | 74,9% |
| Silero trước `agc`, 0,5 | 55 (2,8%) | 22,3% | 4,0% | 28 | 83,5% | 70,2% |
| Silero trước `agc`, 0,8 | 204 (10,2%) | 31,2% | 2,4% | 12 | 89,2% | 58,3% |
| Silero sau `agc`, 0,3 | 0 | 14,0% | 7,2% | 42 | 73,6% | 76,5% |
| Silero sau `agc`, 0,5 | 3 (0,1%) | 17,9% | 5,7% | 32 | 79,8% | 75,0% |
| Silero sau `agc`, 0,8 | 24 (1,2%) | 24,6% | 4,4% | 25 | 86,4% | 69,2% |

Tách theo kho nhiễu, mẩu mất vì gộp / mẩu một mình, đủ tiếng:

| Kho (phiên, mẩu) | GMM như chuỗi đưa | Silero trước `agc`, 0,3 | Silero sau `agc`, 0,5 |
|---|---|---|---|
| không nhiễu (41, 328) | 0,0% / 67,7% | 0,0% / 82,3% | 0,0% / 81,4% |
| DEMAND (60, 480) | 2,7% / 63,5% | 2,9% / 74,6% | 4,6% / 71,5% |
| ồn `musan` (97, 776) | 9,1% / 62,1% | 0,6% / 81,3% | 0,1% / 82,2% |
| nhạc `musan` (23, 184) | 13,0% / 53,8% | 3,8% / 77,2% | 0,0% / 83,7% |
| người nói `musan` (29, 232) | 25,4% / 42,7% | 36,6% / 41,8% | 38,8% / 41,8% |

- Mẩu một mình, đủ tiếng từ 60,4% lên 75–76,5%; hơn ở mọi kho trừ người nói nền (ngang). Lợi lớn nhất ở nhạc (+23…+30 điểm),
  ồn `musan` (+19…+20) và phòng im (+14…+15): GMM ở đó vừa gộp mẩu qua nền vừa tắt trước khi lời nhỏ hết.
- Người nói nền gộp nhiều hơn (25,4% → 37–39%): Silero nghe tiếng người nền mà GMM điếc với nó. Như §7, phần này cần biết người
  dùng ở đâu hay là ai, không phải một `vad` chung.
- Ngưỡng trong chuỗi thấp hơn ngưỡng tốt nhất trên cảnh (0,80 ở §7): trước `agc` tiếng người dùng nhỏ (§6), xác suất của Silero
  thấp theo, và ở 0,8 sót 10% mẩu. Sau `agc` mức đã chuẩn, ngưỡng 0,5 mặc định sót 0,1%.
- Chưa đạt điều kiện xong của E9-T14: người nói nền không hơn GMM, mất tiếng cuối 14–18% (dưới 3% là đích). Thước này nghiêng về
  GMM vì `heard` chính là GMM trên tiếng sạch, cùng cách bám đuôi câu; nên phần mất tiếng cuối là cận trên.
- Sau `agc` ở đây là độ lợi do GMM gác; Silero gác `agc` thì độ lợi khác. Đặt `vad` học sau `agc` là đổi thứ tự của KẾ HOẠCH
  §3.10 (`agc` đọc `vad` của bước trước), chưa đề xuất.
- Tốc độ: 250 phiên, 3,1 giờ tiếng, 38 s trên máy tính (onnxruntime nhiều luồng).

Cùng 250 phiên, cùng hạt giống, khe `ns` chạy GTCRN không sàn (`SRPIPE_NS=gtcrn`, `SRPIPE_NS_FLOOR_DB=-128`, bản soi gương
trên blob khoá), thử 14/12:

| Đầu vào `vad` | Mẩu không chạm | Cửa sổ mất > 15 bước tiếng cuối | Mẩu mất vì gộp | Cửa sổ dài hơn 12 s | Đủ 2,0 s trước câu | Mẩu một mình, đủ tiếng |
|---|---|---|---|---|---|---|
| GMM như chuỗi đưa | 100 (5,0%) | 33,4% | 4,8% | 28 | 82,3% | 57,8% |
| Silero trước `agc`, 0,3 | 45 (2,2%) | 21,5% | 2,8% | 19 | 83,9% | 72,9% |
| Silero trước `agc`, 0,5 | 125 (6,2%) | 27,4% | 2,3% | 16 | 88,2% | 64,5% |
| Silero sau `agc`, 0,3 | 5 (0,2%) | 17,8% | 4,5% | 25 | 80,0% | 76,6% |
| Silero sau `agc`, 0,5 | 17 (0,9%) | 20,2% | 4,2% | 26 | 83,5% | 74,2% |

| Kho (phiên, mẩu) | GMM như chuỗi đưa | Silero trước `agc`, 0,3 | Silero sau `agc`, 0,5 |
|---|---|---|---|
| không nhiễu (41, 328) | 0,0% / 62,5% | 0,0% / 75,6% | 0,0% / 79,6% |
| DEMAND (60, 480) | 1,2% / 57,9% | 1,0% / 70,6% | 1,5% / 72,5% |
| ồn `musan` (97, 776) | 3,6% / 60,8% | 0,0% / 77,8% | 0,1% / 80,0% |
| nhạc `musan` (23, 184) | 5,4% / 58,7% | 1,6% / 77,2% | 3,8% / 80,4% |
| người nói `musan` (29, 232) | 22,4% / 40,1% | 20,7% / 53,9% | 29,7% / 45,7% |

- GTCRN không sàn làm GMM kém đi: không chạm 2,8% → 5,0%, mất tiếng cuối 27,8% → 33,4%, mẩu một mình đủ tiếng 60,4% →
  57,8%. Gộp giảm 8,3% → 4,8% vì nền bị dìm, nhưng không bù được phần đuôi câu bị cắt.
- Silero gần như giữ nguyên: 72,9–76,6% so với 74,9–76,5% trên chuỗi OM-LSA.
- Người nói nền là chỗ duy nhất có lợi: Silero trước `agc` 41,8% → 53,9%, gộp 36,6% → 20,7%; GTCRN dìm một phần tiếng người
  ở xa.
- Trên thước cắt cửa sổ, bỏ sàn không có lợi; thước quyết định vẫn là bộ nhận dạng học lại trên chuỗi ấy (KẾ HOẠCH §3.15).

## 9. Silero lượng tử bằng ESP-PPQ (E9-T14, thử 14/12)

Đồ thị dựng lại bằng torch từ trọng số của `silero_vad_16k_op15.onnx`, một khung 32 ms một lần gọi:

| Mục | Giá trị |
|---|---|
| Vào | 640 mẫu (64 mẫu ngữ cảnh, 512 mới, 64 đệm phản xạ như đồ thị gốc), `h` và `c` của LSTM, mỗi cái 128 |
| Thân | STFT bằng hai conv 129 kênh (nhân 256, bước 128, 4 khung), độ lớn, 4 conv và ReLU, LSTMCell 128 tách thành Gemm và cổng, Gemm ra và sigmoid |
| Khớp onnxruntime | 3,2·10⁻⁵ trên xác suất và trạng thái, 300 khung một cảnh |
| Cỡ, phép tính | 309 633 tham số; ~680 nghìn phép nhân-cộng một khung, ~21 triệu một giây |
| Op | đều có trong esp-dl 3.3.14 (`pad`, `conv`, `pow`, `sqrt`, `gemm`, `sigmoid`, `tanh`, `split`) |
| Lượng tử | `ptq_espdl.quantize_named` của repo, thang `ns` (`kl`, cân bằng trọng số, sửa bias); hiệu chỉnh trên 12 đoạn 160 khung (6 phiên, 6 cảnh) với trạng thái float đưa ngược lại |
| Chấm | bản mô phỏng ESP-PPQ chạy từng khung, trạng thái lượng tử đưa ngược lại; 33 cảnh của §7 và 40 phiên của §8 rút ngẫu nhiên, cắt như §8 |

| Bản | `.espdl` | Số mũ `x` / `h` / `c` | Lệch xác suất trên 40 phiên, trung bình / p95 | F1 33 cảnh ở 0,5 (float 0,814) | 40 phiên ở 0,5: mẩu không chạm / một mình, đủ tiếng |
|---|---|---|---|---|---|
| float, trước `agc` | — | — | — | 0,814 | 9 / 66,9% |
| int8, trước `agc` | 334 544 B | −9 / −7 / −4 | 0,354 / 0,980 | 0,632 | 232 / 6,6% |
| STFT, độ lớn và conv đầu int16, trước `agc` | 451 296 B | −15 / −7 / −4 | 0,276 / 0,868 | 0,748 | 107 / 26,3% |
| float, sau `agc` | — | — | — | — | 0 / 68,8% |
| int8, sau `agc` | 334 528 B | −9 / −7 / −4 | 0,222 / 0,757 | 0,684 (cảnh ở mức gốc) | 33 / 49,1% |

- Int8 thuần trước `agc` không dùng được: người dùng ở −60 dBFS nằm dưới một bước của đầu vào (2⁻⁹), phần lớn mẩu không chạm.
- Đưa phần đầu lên int16 cho đầu vào bước 2⁻¹⁵ nhưng các lớp int8 sau đó vẫn nhận kích hoạt tỉ lệ với mức vào: còn 107/320
  mẩu không chạm.
- Sau `agc` mức đã chuẩn mà int8 vẫn lệch 0,22 trung bình: lỗi không chỉ ở mức vào.
- Toàn bộ đồ thị ở int16, sau `agc`: `.espdl` 649 968 B, số mũ `x` / `h` / `c` −16 / −15 / −9, vẫn lệch 0,150 trung bình;
  F1 33 cảnh 0,696, 40 phiên 38 mẩu không chạm / 55,9%. Lỗi nằm ở cấu trúc: bình phương dưới căn của độ lớn STFT có dải
  động gấp đôi biên độ tính bằng dB, vượt cả int16.

**STFT ra khỏi đồ thị.** Ma trận STFT của Silero đúng là cửa sổ Hann tuần hoàn nhân DFT 256 điểm (lệch 3·10⁻⁸), nên độ lớn
tính bằng FFT float32 ngoài đồ thị (`dsp_spec/silero_front`, KẾ HOẠCH §3.10), khớp tích chập gốc tới 5·10⁻⁷; mạng nhận độ
lớn, phần sau STFT còn 243 585 tham số. Cùng cách chấm như bảng trên, chỉ lượng tử phần thân:

| Phần thân | `.espdl` | Số mũ độ lớn / `h` / `c` | Lệch trên 40 phiên, trung bình | F1 33 cảnh (float 0,814) | 40 phiên: không chạm / một mình, đủ tiếng |
|---|---|---|---|---|---|
| float, sau `agc` | — | — | — | 0,814 | 0 / 68,8% |
| int8, sau `agc` | 263 872 B | −4 / −7 / −4 | 0,093 | 0,795 | 6 / 68,8% |
| int8, conv đầu int16, sau `agc` | | −11 / −7 / −4 | 0,104 | 0,778 | 16 / 65,6% |
| int8, ô LSTM int16, sau `agc` | | −4 / −15 / −9 | 0,073 | 0,808 | 7 / 65,9% |
| int8, trước `agc` (ngưỡng 0,3; float 1 / 72,2%) | | −4 / −7 / −4 | 0,325 | 0,630 | 146 / 21,6% |

- Đưa STFT ra là bước lớn nhất: F1 trên cảnh 0,684 → 0,795, mẩu không chạm sau `agc` 33 → 6.
- Trước `agc` vẫn hỏng: độ lớn int8 bước 2⁻⁴ thì lời ở −60 dBFS về 0. Nhánh đọc tiếng sau `agc` (`quant.input`).
- Ô LSTM ở int16 (bước của `c` 2⁻⁹ thay 2⁻⁴) giảm lệch xác suất 0,093 → 0,073 và đưa F1 cảnh lên 0,808; số mẩu trên 40
  phiên dao động vài mẩu giữa các bản (6, 16, 7), cỡ một sai số đếm.

**Thang chính thức** (`make vad-ptq`, run `20261214_e99208d-dirty_6e91e2`, bậc 2 của KẾ HOẠCH §3.14): hiệu chuẩn trên 8
phiên `train` của `command/v9` mô phỏng lại (4 499 lượt, mỗi lượt thứ tư), chấm trên 40 phiên `val` mô phỏng lại, đọc tiếng
sau `agc`, ngưỡng 0,5, trạng thái vào buộc chung lưới với trạng thái ra:

| Hàng | Không chạm | Mất tiếng cuối | Gộp | Dài hơn 12 s | Đủ 2 s trước câu | Một mình, đủ tiếng | Lệch, trung bình / p95 | Qua cửa |
|---|---|---|---|---|---|---|---|---|
| float | 0,6% | 7,4% | 1,9% | 1 | 79,2% | 89,7% | — | — |
| `kl` | 0% | 8,0% | 10,0% | 13 | 50,0% | 76,6% | 0,141 / 0,587 | không |
| `percentile` | 8,4% | 9,7% | 1,6% | 2 | 79,9% | 80,6% | 0,184 / 0,649 | không |
| `minmax` | 0,3% | 7,6% | 9,1% | 11 | 56,9% | 78,4% | 0,184 / 0,666 | không |
| `mse` | 0,3% | 6,1% | 7,5% | 10 | 57,0% | 82,5% | 0,150 / 0,617 | không |

- Không hàng int8 thuần nào qua cửa (kém float tối đa 1 điểm ở mẩu một mình đủ tiếng, 0,5 điểm ở mẩu không chạm). Ba hàng
  giữ cờ quá lâu nên gộp mẩu, `percentile` thì ngược lại, bỏ sót.
- Phiên `val` dễ hơn phiên `test` của §8 (float 89,7% so với 68,8%), nên hai bảng không so số tuyệt đối với nhau.
- Bậc 3 kế tiếp: cả ô LSTM ở int16. Phép xếp hạng sai số từng lớp của ESP-PPQ chỉ đo một lượt, không thấy sai số của
  trạng thái dồn qua các lượt.
- Script thử nằm ngoài repo, `interim/vad_bench/tools/silero_int8.py`, `silero_body_int8.py` dưới data root; thang là
  `make vad-ptq` của repo.

**Bản dò trên board C** (`make ai-unit-vad ROW=timing BOARD=C`, hàng đo giờ: mọi op int16, bảng sigmoid và tanh bước
32, 64 lượt liền của một phiên `val`, trạng thái đưa ngược):

| Phép thử | Kết quả |
|---|---|
| `model->test()` của đồ thị và hai bản cắt | khớp ESP-PPQ (esp-dl cho lệch 1 bước) |
| 64 lượt, `h` và `c` của board đưa ngược | `h_next` lệch 12 bước ở lượt 3, 885 ở lượt 5, 1 851 ở lượt 11 |
| Giờ một lượt 32 ms | 6 126 µs trung bình, 6 168 µs đỉnh; dựng 27 ms; PSRAM 26 920 B, RAM nội 1 284 B |

- ESP-PPQ tính tích và tổng int16 bằng float32, giữ được 24 bit; chip giữ tích 16 × 16 bit và tổng đúng trong QACC rồi
  làm tròn một lần. Gần nửa bước hai bên làm tròn cách nhau một bước: `Mul` của ô LSTM, `Gemm` của các cổng, `Conv` của
  phần mã hoá.
- Lệch một bước của `c` (lưới 2⁻¹⁰) có thể đưa đầu vào bảng tanh bước 32 sang ô kế bên: tới ~512 bước của tanh (2⁻¹⁴),
  cỡ 1 000 bước của `h` (2⁻¹⁵). Trạng thái đưa ngược lại nên lệch lớn dần qua các lượt.
- Bộ xuất của ESP-PPQ biến `Relu` đứng riêng thành bảng (bước 256 khi không được bảo khác), mô phỏng thì tính thẳng: bản
  cắt sau `h_next` ra 2 304 trên board, 2 295 trong mô phỏng.
- Sửa: `gemm_s16_as_espdl` và `mul_s16_as_espdl` cạnh `conv_s16_as_espdl` (tích và tổng int16 đúng, làm tròn một lần như
  chip: nửa lên ở S3, nửa về chẵn ở S31); xuất bằng `NO_INT16_TABLES`, chỉ sigmoid và tanh thành bảng, `Relu` chạy kernel
  int16 của esp-dl, `.espdl` 524 432 B với 3 bảng 2 049 giá trị. Có các vá, giá trị ESP-PPQ lưu cho `model->test()` trùng
  mô phỏng đến từng số nguyên, nên bản dò giờ đòi 0 bước ở cả giá trị lưu lẫn 64 lượt chạy dòng.

| Sau sửa, board C | Kết quả |
|---|---|
| `model->test()` của đồ thị và hai bản cắt | khớp |
| 64 lượt, `h` và `c` của board đưa ngược | lệch 0 bước ở `p`, `h_next`, `c_next` mọi lượt |
| Mỗi lượt từ trạng thái 0 (đối chứng âm) | lệch tới 39 522 bước từ lượt 1 |
| Giờ một lượt 32 ms | 6 092 µs trung bình, 6 152 µs đỉnh; dựng 27 ms; PSRAM 26 788 B, RAM nội 1 284 B |

**Giờ từng op trên board C** (`profile_module` của esp-dl trong bản dò, `make ai-profile`; hàng đo giờ với
`cache_sized_convolutions` thử thêm, 6,3 ms một lượt):

| Op | Giờ | Đọc |
|---|---|---|
| `/hh/Gemm`, `/ih/Gemm` | 1 719 µs, 1 653 µs | 128 KB trọng số int16 mỗi cái, đọc từ PSRAM một lần mỗi lượt: ~77 MB/s, 6,2 chu kỳ một phép nhân-cộng |
| `enc.0` (4 lát 32 kênh ra) | 1 370 µs | 129 kênh vào, kernel không thẳng hàng của esp-dl: 1,6–1,8 chu kỳ một phép nhân-cộng |
| `enc.1`, `enc.2`, `enc.3` | 628, 226, 221 µs | |
| `/out/Gemm` | 115 µs | |
| bảng tra, `Mul`, `Add`, `Split`, `Relu`, chép bố cục | ~370 µs | |

- `cache_sized_convolutions` không nhanh hơn (6 150 µs so với 6 092 µs): `enc.0` chậm ở kernel không thẳng hàng,
  không ở dcache. Bỏ khỏi `vad.yaml`.
- Thử chất lượng (hàng `minmax`, bảng bước 32, chưa vào thang chính thức): trọng số int8 với kích hoạt int16 (W8A16)
  trên mọi conv và Gemm cho 3,8% mẩu không chạm và 85,9% một mình đủ tiếng (toàn int16: 0,3% và 87,8%), lệch xác suất
  0,050 so với 0,0032: không dùng được. Chỉ `ih` và `hh` ở W8A16, còn lại int16: 0,3% và 90,3%, lệch 0,0047, qua cửa;
  phần mã hoá cần trọng số 16 bit, LSTM thì không.
- Hàng đo giờ với `ih`, `hh` ở W8A16 trên board C: 64 lượt khớp mô phỏng 0 bước (đối chứng âm lệch 38 900), 4 622 µs
  trung bình, 4 712 µs đỉnh một lượt; hai Gemm còn 949 và 914 µs.
- Đệm 129 độ lớn thành 144 kênh lúc xuất (một `Pad` int16 trước `enc.0`, trọng số thêm kênh 0): vẫn khớp 0 bước,
  nhưng 4 869 µs một lượt, chậm hơn. `enc.0` thẳng hàng vẫn 1 452 µs (1,6 chu kỳ một phép nhân-cộng như khi không thẳng
  hàng), `Pad` thêm 152 µs: giới hạn là kernel 1 × 3 int16 của esp-dl, không phải độ thẳng hàng. Bỏ bản vá.

**Bậc 3 trên `minmax`, mô phỏng khớp chip** (run như trên, 40 phiên `val`, 320 mẩu; float 0,6% không chạm, 89,7% một
mình đủ tiếng):

| Hàng | Bảng | Không chạm | Một mình, đủ tiếng | Lệch xác suất, trung bình | Đổi quyết định |
|---|---|---|---|---|---|
| int16 trên 2 / 4 / 8 / 16 op xếp đầu | 32 | 1,6 / 0 / 0 / 0% | 82,2 / 81,3 / 76,6 / 76,6% | 0,13–0,15 | 10–12% |
| mọi op int16 | 32 | 0,3% | 87,8% | 0,0032 | 0,27% |
| mọi op int16 | 16 / 8 / 4 / 2 / 1 | 0,6% | 88,4% | 0,0026 / 0,0024 / 0,0023 / 0,0023 / 0,0022 | 0,25–0,21% |
| `ih`, `hh` W8A16 | 32 / 16 / 8 | 0,6% | 90,9 / 90,0 / 90,3% | 0,0047 / 0,0043 / 0,0042 | 0,39–0,32% |

- Bảng mịn hơn chỉ bớt chút lệch xác suất; thước cửa sổ đứng yên. Phần lệch còn lại không ở bảng.
- Trên 320 mẩu, một điểm của cửa là ba mẩu: các hàng cách nhau vài mẩu, W8A16 còn cao hơn float. `make vad-confirm` chấm
  lại trên cả 198 phiên `val` (1 583 mẩu; float 0,32% không chạm, 83,39% một mình đủ tiếng): mọi op int16 bảng 16 ra
  0,32% và 83,20%, kém float 0,19 điểm, qua cửa; `ih`, `hh` W8A16 bảng 16 ra 0,38% và 83,70%, lệch 0,0048, qua cửa.
- Thử W8A16 thêm cho phần mã hoá (bảng 32, 40 phiên): thêm `enc.0` ra 0,6% và 90,6%, lệch 0,0073; thêm cả `enc.3`
  0,9% và 89,1%, lệch 0,0113; thêm cả `enc.1` 2,5% và 87,5%, lệch 0,043, trượt. `enc.0`, 99 KB trọng số, chịu được
  trọng số 8 bit; thành hàng `lstm_enc0` của thang.

**Op riêng `LstmCell`** (KẾ HOẠCH §3.14 bước 2.5, bản vá `lstm_cell`): thay `Transpose`, `Reshape`, hai `Gemm` W8A16,
`Add`, `Split`, sáu bảng, ba `Mul`, `Add`, `Relu` và `Gemm` đầu ra bằng một op. Hai tích ma trận–vectơ chạy nhân
`gemv_w8a16` trên khối 16 KB trọng số, nạp trước hai khối sau vào dcache; phần còn lại bằng C vô hướng. Trên máy tính,
bản tham chiếu số nguyên của op trùng giá trị ESP-PPQ lưu cho `model->test()` ở cả `p`, `h_next`, `c_next`. Hàng đo
giờ với `ih`, `hh` và `enc.0` ở W8A16 trên board C:

| Phép thử | Kết quả |
|---|---|
| `model->test()` của đồ thị và hai bản cắt | khớp |
| 64 lượt, trạng thái của board đưa ngược | lệch 0 bước; mỗi lượt từ trạng thái 0 lệch tới 38 595 (đối chứng âm) |
| Giờ một lượt 32 ms | 3 698 µs trung bình, 3 727 µs đỉnh; dựng 19 ms; PSRAM 21 504 B, RAM nội 0 B |
| Giờ từng module | `enc.0` 877 µs (W8A16, từ 1 452), `enc.1` 613, `enc.2` 228, `enc.3` 224, `LstmCell` 1 818 µs (thay ~2 210) |

| Bước | Một lượt 32 ms |
|---|---|
| Mọi op int16, khớp từng số nguyên | 6 092 µs |
| `ih`, `hh` W8A16 | 4 622 µs |
| `enc.0` W8A16 và `LstmCell` | 3 698 µs, −39% |

- `LstmCell` 1 818 µs, trong đó hai tích 1 608 µs theo dòng đo giờ của `make ai-kernels` (1 656 µs không nạp trước:
  đọc PSRAM sát trần ~80 MB/s, nạp trước chỉ lợi 3%), ~210 µs các bước từng phần tử bằng C.
- Còn lại, mỗi thứ vài phần trăm: `enc.0` W8A16 chạy kernel không thẳng hàng của esp-dl (129 kênh vào), chậm hơn trần
  đọc 50 KB của nó; các bước từng phần tử của `LstmCell` bằng PIE và đệm trong RAM nội.

## 10. VADNet của ESP-SR trên board C (E9-T14, đo 14/12)

App `espsr_compare` với job `VADNET` (`vadnet1_medium` của esp-sr 2.5.5, `esp_vadn_iface`), nạp tạm lên board C; tiếng gửi qua
Wi-Fi, board trả một cờ mỗi khung. Hai cách đặt: theo ví dụ trong hướng dẫn của Espressif (mức 1, ngưỡng và cổng năng lượng
của nó, giữ lời 128 ms, giữ im 1 000 ms), và thô (mức 1, ngưỡng của nó, cổng năng lượng tắt, giữ lời và giữ im một khung
32 ms). Bàn chấm thêm 240 ms kéo dài như mọi bộ khác.

| Mục | Giá trị |
|---|---|
| Khung | 512 mẫu, 32 ms |
| Mặc định của nó | ngưỡng 0,4, cổng năng lượng −60 dBFS (báo cáo của app; hàm đặt nhận ngưỡng 0,5–0,9999) |
| Giờ trên board C | 1 163 µs trung bình, 1 792 µs đỉnh mỗi bước 16 ms; 21 KB RAM trong, 306 KB PSRAM |
| Trọng số | 286 700 B (`vadn1_data`) |

Trên 132 cảnh của §7, F1 (% bỏ sót / % báo nhầm):

| Bộ dò | tất cả | nhạc | người nói nền | SNR 0 | −26 dBFS | −55 dBFS |
|---|---|---|---|---|---|---|
| GMM mức 2 | 0,765 (10,6 / 38,4) | 0,700 | 0,663 | 0,685 | 0,764 | 0,745 |
| VADNet thô | 0,761 (8,5 / 42,4) | 0,749 | 0,657 | 0,726 | 0,754 | 0,766 |
| VADNet theo hướng dẫn | 0,663 (9,4 / 71,7) | 0,655 | 0,636 | 0,644 | 0,656 | 0,663 |
| Silero 0,5 | 0,821 (2,9 / 34,2) | 0,817 | 0,671 | 0,797 | 0,821 | 0,820 |

Độ trễ so với nhãn (F1 khi dời quyết định sớm lên tới khi F1 lớn nhất, cùng 240 ms kéo dài):

| Bộ dò | F1 đúng giờ | F1 dời | Trễ |
|---|---|---|---|
| GMM mức 2 | 0,765 | 0,772 | 48 ms |
| Silero | 0,821 | 0,829 | 112 ms |
| TEN | 0,781 | 0,794 | 144 ms |
| FireRedVAD | 0,787 | 0,797 | 112 ms |
| VADNet thô | 0,761 | 0,798 | 240 ms |
| VADNet theo hướng dẫn | 0,663 | 0,716 | 400 ms |

- VADNet thô ngang GMM trên tổng; hơn GMM ở nhạc, SNR 0 và lời nhỏ, kém ở −26 dBFS; thua Silero ở mọi cột, kể cả khi mỗi
  bộ được dời bù độ trễ của mình.
- Giữ im 1 000 ms của ví dụ trong hướng dẫn làm báo nhầm lên 71,7%.
- VADNet trễ 240 ms, gấp đôi Silero.

Trên 250 phiên của §8, cắt như board, VADNet thô đọc tiếng trước `agc` như GMM:

| Đầu vào `vad` | Không chạm | Mất tiếng cuối | Gộp | Dài hơn 12 s | Đủ 2 s trước câu | Một mình, đủ tiếng |
|---|---|---|---|---|---|---|
| GMM như chuỗi đưa | 56 (2,8%) | 27,8% | 8,3% | 46 | 70,6% | 60,4% |
| VADNet thô, trước `agc` | 18 (0,9%) | 17,6% | 5,1% | 32 | 80,3% | 75,1% |
| Silero, trước `agc`, 0,3 (§8) | 13 (0,7%) | 17,3% | 5,5% | 34 | 77,9% | 74,9% |
| Silero, sau `agc`, 0,5 (§8) | 3 (0,1%) | 17,9% | 5,7% | 32 | 79,8% | 75,0% |

| Kho | GMM | VADNet thô | Silero sau `agc`, 0,5 |
|---|---|---|---|
| không nhiễu | 0,0% / 67,7% | 0,0% / 82,9% | 0,0% / 81,4% |
| DEMAND | 2,7% / 63,5% | 2,5% / 74,6% | 4,6% / 71,5% |
| ồn `musan` | 9,1% / 62,1% | 0,3% / 83,4% | 0,1% / 82,2% |
| nhạc `musan` | 13,0% / 53,8% | 4,9% / 72,3% | 0,0% / 83,7% |
| người nói `musan` | 25,4% / 42,7% | 33,6% / 39,7% | 38,8% / 41,8% |

- Trên thước của chuỗi, VADNet ngang Silero (75,1% so với 74,9–75,0%), dù F1 từng khung kém hơn: cửa sổ mở trước bước `vad`
  đầu 2 s, nên độ trễ 240 ms của nó gần như không mất gì; nó đọc được tiếng trước `agc` mà không cần đưa về mức.
- Nhạc là chỗ Silero hơn rõ (83,7% so với 72,3%); người nói nền thì cả hai đều gộp như nhau.
- VADNet vẫn là thư viện đóng, không vào sản phẩm (CLAUDE.md §6): đây là mốc giờ và chất lượng cho nhánh `vad`.

## 11. Hàng deploy và ghép vào sản phẩm board C (E9-T14, đo 14/12)

Hàng `post_agc/minmax_w8a16_lstm_enc0_lut16` của run `20261214_e99208d-dirty_6e91e2` (ADR-0052): int16, `ih`, `hh`, `enc.0`
W8A16, `LstmCell`, bảng sigmoid và tanh bước 16; `make vad-deploy` ra `vad_silero.espdl` 354 992 B và cửa sổ 1 024 B.

**`make vad-confirm` trên 198 phiên `val`** (1 583 mẩu):

| Cách rải quyết định của lượt lên bước | | Không chạm | Mất tiếng cuối | Đủ 2 s trước câu | Một mình, đủ tiếng |
|---|---|---|---|---|---|
| lượt phủ cả hai bước của nó | float | 0,32% | 10,4% | 80,4% | 83,39% |
| | hàng | 0,32% | 10,3% | 81,2% | 83,39% |
| như `nhan_task`: từ bước cuối của lượt | float | 0,32% | 9,5% | 80,4% | 84,27% |
| | hàng | 0,32% | 9,4% | 81,3% | 84,27% |

- Hàng bằng float ở cả hai cách rải. Cách rải nhân quả mà board chạy hơn 0,9 điểm, vì quyết định lời trễ một bước kéo đuôi câu
  dài thêm một bước.

**250 phiên `test` của §8, rải nhân quả như `nhan_task`:**

| Cờ cắt câu | Không chạm | Mất tiếng cuối | Gộp | Dài hơn 12 s | Đủ 2 s trước câu | Một mình, đủ tiếng |
|---|---|---|---|---|---|---|
| GMM như chuỗi đưa | 56 (2,8%) | 27,8% | 8,3% | 46 | 70,6% | 60,4% |
| Silero float, sau `agc`, 0,5 | 3 (0,1%) | 17,0% | 5,7% | 32 | 79,8% | 75,8% |
| hàng deploy | 2 (0,1%) | 17,4% | 5,7% | 32 | 80,4% | 75,4% |

| Kho | GMM | hàng deploy |
|---|---|---|
| không nhiễu | 0,0% / 67,7% | 0,0% / 82,3% |
| DEMAND | 2,7% / 63,5% | 4,6% / 72,3% |
| ồn `musan` | 9,1% / 62,1% | 0,1% / 82,5% |
| nhạc `musan` | 13,0% / 53,8% | 0,0% / 83,7% |
| người nói `musan` | 25,4% / 42,7% | 38,8% / 41,8% |

- Mỗi ô kho là mẩu bị gộp / mẩu một mình đủ tiếng. Người nói nền vẫn gộp như mọi bộ dò của §7, §10.

**Bản dò trên board C** (`make ai-unit-vad BOARD=C`, cùng hàng):

| Phép thử | Kết quả |
|---|---|
| `model->test()` của đồ thị và hai bản cắt | khớp ESP-PPQ |
| 64 lượt, trạng thái của board đưa ngược | lệch 0 bước; 3 710 µs trung bình, 3 724 µs đỉnh; mỗi lượt từ trạng thái 0 lệch tới 38 846 (đối chứng âm) |
| Đường của nhánh trên PCM thật của 64 lượt: `silero_front` → `ai_engine_vad_step` | lệch bản soi gương 0,00000, 0 lượt quyết khác (dung sai `probe.pcm_prob_gap` 0,01) |
| Như trên, trạng thái xoá mỗi lượt | lệch 0,6405 (đối chứng âm) |
| Dựng nhánh | 15 ms, PSRAM 21 508 B; RAM nội 5 920 B ở app thử, nơi nó là mạng esp-dl đầu tiên, 0 B trong sản phẩm |
| Hàng đo giờ của §9, đồ thị và bản cắt đọc thẳng từ flash (`IN_FLASH=1`) | khớp mô phỏng 0 bước; 8 959 µs một lượt, so với 3 698 µs khi chép vào PSRAM; PSRAM 21,5 KB chỉ cho tensor |

**Trong sản phẩm board C** (`measurements/board_c.md` §9): `windows cut by the vad net (afe/vad_engine 1, vad net built)`;
`SET_CONFIG afe/vad_engine` đổi qua lại GMM và mạng không khởi động lại. PSRAM lúc nghỉ còn 165 612 B; một lần chụp xuống
8 324 B và 2/4 ảnh đầy đủ không gửi ngay được. Chặng `detect` của một lần chụp 6,9–7,4 s khi mạng chạy, 4,7–4,8 s với GMM.
Chủ repo giữ như vậy (14/12): board C chủ yếu chạy âm thanh, sản phẩm về sau chạy trên S31.
