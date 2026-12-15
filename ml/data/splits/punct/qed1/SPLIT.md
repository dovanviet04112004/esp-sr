# punct/qed1

Phụ đề tiếng Việt do người làm của kho QED (`raw/text/qed/QED/raw/vi`), mỗi câu có giờ: nơi học và đo chỗ cắt câu
phụ đề (KẾ HOẠCH §3.21). Trong 3383 bản chỉ giữ bản theo đúng giới hạn của nghề, các ngưỡng ở mục `cues` của
`configs/models/punct.yaml`.

Chia theo bài nói, cùng với `punct/ted1`: bản chứa một bài của khối `val` hay `test` bên ấy thì
theo vai ấy; trong các bản không khối nào chứa, 30 bản vào `val` và 30 bản vào `test`
(seed 20261215). Bản của `train` có hơn 5% số cụm 8 từ trùng với
`val` hay `test` thì bỏ. `docs.json` giữ tên từng bản. Dữ liệu đã gán nhãn ở `processed/punct/qed1/`,
dựng lại bằng `make punct-split`.

- `train`: 708 bản, 197869 câu phụ đề, 1742896 từ
- `val`: 42 bản, 13510 câu phụ đề, 115811 từ
- `test`: 58 bản, 14468 câu phụ đề, 130280 từ

- test.jsonl: 7e40b5dd5b668957d8eeb6b0864880e12f4920eb992df88006259f08ef7a69bb
- train.jsonl: 8713145e533f667bbff5020ac7004b943cb12f91b5309142f94c373b583d86fc
- val.jsonl: ccebf474998a2343243a107d9dcc0ff82e3760b86528c046fed9fc70659b2eb9
