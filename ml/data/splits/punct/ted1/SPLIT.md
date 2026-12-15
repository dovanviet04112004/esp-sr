# punct/ted1

Phụ đề TED tiếng Việt, mỗi dòng một câu, các bài nói nối nhau theo thứ tự trong `raw/text/ted2020/vi.txt.gz`. Mỗi vai một
khối dòng liền nhau, cách nhau 200 dòng không vai nào nhận, nên một bài nói không bao giờ nằm ở hai vai
(KẾ HOẠCH §3.21). `blocks.json` giữ khoảng dòng. Dòng không có dấu kết câu mà dòng sau viết hoa là chỗ người dịch
quên chấm: dấu của từ cuối để không rõ (-100), không học, không chấm. Chữ đã gán nhãn, 500
đoạn thử (seed 20261215) và 8388 từ ghép, đếm trên `train` và lời các kho tiếng nói của repo, ở
`processed/punct/ted1/`, dựng lại bằng `make punct-split`.

- `train`: dòng 0 tới 326356, 6562036 từ
- `val`: dòng 326557 tới 335387, 180473 từ
- `test`: dòng 335588 tới 353250, 357481 từ

- vi.txt.gz: a48e2a73a928d4f728152feade227c061e88fb5b1348759c416c88d702a546e2
- compounds.txt: 1474b2fa21e513a10c24855093130526d2f7214e6694557d1c59f336f5352a6c
- test.jsonl: 1480b81975986a78339e422360eebf5bffd5f3d86e07bc206b120634e9c1a33e
- test_passages.jsonl: 181df36a97d3be1faf788a5729ca312219fde62264afd268b83f8ec89c807ff0
- train.jsonl: bdb06a1524a7501445df18948165f2991de256d5dc78792d8020dd2050eea045
- val.jsonl: b39574ec183c5571fc177ab6f16dd3378aee84ea286759b35baf004f48a159bc
