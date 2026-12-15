# punct/ted1

Phụ đề TED tiếng Việt, mỗi dòng một câu, các bài nói nối nhau theo thứ tự trong `raw/text/ted2020/vi.txt.gz`. Mỗi vai một
khối dòng liền nhau, cách nhau 200 dòng không vai nào nhận, nên một bài nói không bao giờ nằm ở hai vai
(KẾ HOẠCH §3.21). `blocks.json` giữ khoảng dòng. Chữ đã gán nhãn, 500 đoạn thử (seed 20261215) và
7826 từ ghép, đếm trên `train` và lời các kho tiếng nói của repo, ở `processed/punct/ted1/`, dựng lại bằng
`make punct-split`.

- `train`: dòng 0 tới 326356, 6562036 từ
- `val`: dòng 326557 tới 335387, 180473 từ
- `test`: dòng 335588 tới 353250, 357481 từ

- vi.txt.gz: a48e2a73a928d4f728152feade227c061e88fb5b1348759c416c88d702a546e2
- compounds.txt: c85cf71491d54280f4d37cfd59f87947a3601b8a83bf1d41ba4958d90cbcd281
- test.jsonl: c468505a9142241ff4342e7eab6304f6c22d4c46c3aef30e9db0a58d022732d8
- test_passages.jsonl: 181df36a97d3be1faf788a5729ca312219fde62264afd268b83f8ec89c807ff0
- train.jsonl: f0bea1a756afe8d8e4b82ec1a9d49194c193d5b8b8150a6226bad4d0ee7b757e
- val.jsonl: fa5a44a940e253605deed8261fdf79dd016e598e167d9b5894ffc202407e9d12
