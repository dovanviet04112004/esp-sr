# wake/vung2

Dựng bằng `python -m srpipe.tasks.wake.data` (`make splits`), seed 20260928, cấu hình mục `split` của
`ml/configs/models/wake.yaml`. Luật ở KẾ HOẠCH §1.3:

- Chỉ mẩu qua sàng lọc (`interim/screen/rejects.tsv`); không âm bản nào có lời đọc như "vừng ơi" theo giọng
  Bắc, dù viết cách nào.
- Dương: mẩu TTS có `kept` của `interim/wake/synth_pos`, cắt bỏ khoảng lặng sau từ (`@0-cuối`); âm bản gần
  âm: của `interim/wake/synth_neg`. Mẩu dương nào cũng chỉ có từ đánh thức và dừng ở âm cuối của nó.
- 20% người nói VIVOS train và 20% giọng có sẵn của VieNeu vào `val`
  trọn vẹn, cùng mọi giọng nhân bản từ họ; giọng nhân bản từ kho không có mã người nói chỉ vào `train`.
- `train_neg` rút 100 giờ lời nói ngẫu nhiên từ speech/vivos/train/, speech/fpt_open/, speech/vlsp/, speech/lsvsc/, speech/vimd/.
- `test_neg` là speech/common_voice_vi/, speech/vivos/test/: không kho nào đã làm giọng mẫu cho TTS. Đủ 24 giờ khi thêm nền phòng
  thu qua board (E11-T6); `test_pos` cũng chờ bản thu ấy.
- 40% người nói của speech/common_voice_vi/ rời `test_neg` sang `val_neg` trọn vẹn, rút theo seed, để mục tiêu báo nhầm của
  `val` dựa trên nhiều lần vượt (KẾ HOẠCH §3.11).
- `train_hard`, `val_hard` (KẾ HOẠCH §3.11): mẩu TTS có `kept` của `interim/wake/synth_hard`, âm bản gần âm của
  `interim/wake/synth_neg`, và câu của kho học có lời khớp một mẫu của `split.hard`; không câu nào chứa
  , để phiên gần âm thu qua board đo được mô hình tổng quát hoá. `val_hard` bỏ mẩu đã có trong
  `val_neg`, vì `val` chấm báo nhầm trên cả hai file và mỗi mẩu chỉ được đếm một lần.

| File | Mẩu | Giờ | Mẩu TTS |
|---|---|---|---|
| `train_pos.txt` | 3051 | 0.94 | 3051 |
| `train_neg.txt` | 59939 | 100.03 | 72 |
| `val_pos.txt` | 412 | 0.13 | 412 |
| `val_neg.txt` | 18494 | 27.60 | 6 |
| `test_neg.txt` | 14669 | 16.82 | 0 |
| `train_hard.txt` | 1107 | 1.28 | 462 |
| `val_hard.txt` | 40 | 0.01 | 40 |

- train_pos.txt: 4ee6bced53d54e97bff87f8024426ab3d231fb7428323e4156108f78bad5f81f
- train_neg.txt: 4087b9d0044f5a8489827fce34b1872402940572ff6e0495fabab6381b22e0f7
- val_pos.txt: 1b65f1fa56dc3e143abcc37137ad035376d0c40bdf72dc89ab509410e417c146
- val_neg.txt: 02a0a2b585088ce04f6249ecde28df567840014220ff861ec35c97b0d7336b6a
- test_neg.txt: 3c20564d6cf0cef04c32b49c9fec4fbe80a099aeda37f14787d04d84ba425f69
- train_hard.txt: 32cd78f17533c5c90992e2f486d6e8b4b202f40a6bd2a009d21f9184703fe111
- val_hard.txt: 842021dc4360591cefeef323c80bb0476ae3d3f20a32429331e58880d721f3e1
