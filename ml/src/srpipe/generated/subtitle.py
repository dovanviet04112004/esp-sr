# GENERATED FILE - DO NOT EDIT.
# Source: contracts/subtitle.yaml
# Regenerate: python3 tools/gen_contracts.py

LINE_CHARS = 42
LINE_COUNT = 2
CUE_MIN_MS = 833
CUE_MAX_MS = 7000
CUE_CHARS_PER_S = 17.0
CUE_HOLD_MS = 500
CUE_GAP_MS = 83
PAUSE_MS = 700
CRUMB_CHARS = 12
TOP_WORDS = 2
COST = {'cue': 3.0, 'through': 3.0, 'none': 10.0, 'comma': 3.0, 'colon': 1.0, 'pause': 6.0, 'before': 2.0, 'bond': 30.0, 'fast': 1.0, 'short': 4.0, 'crumb': 3.0, 'line': 0.35, 'top_longer': 0.06, 'top_shorter': 0.02, 'top_thin': 3.0}
WORDS_BEFORE = frozenset(('bằng', 'bởi', 'cho', 'còn', 'cùng', 'do', 'dưới', 'giữa', 'hay', 'hoặc', 'khi', 'mà', 'ngoài', 'như', 'nhưng', 'nên', 'nếu', 'qua', 'sau', 'theo', 'thì', 'trong', 'trên', 'trước', 'tại', 'tới', 'từ', 'và', 'vì', 'về', 'với', 'đến', 'để', 'ở'))
WORDS_BIND_NEXT = frozenset(('bài', 'bằng', 'bị', 'bởi', 'bức', 'chiếc', 'cho', 'chưa', 'chẳng', 'con', 'cuốn', 'cuộc', 'các', 'cái', 'câu', 'cây', 'cùng', 'cũng', 'cần', 'của', 'cực', 'do', 'dưới', 'hay', 'hoặc', 'hơi', 'khi', 'khá', 'không', 'là', 'muốn', 'mà', 'mấy', 'mọi', 'mỗi', 'một', 'mới', 'như', 'nhưng', 'những', 'niềm', 'nên', 'nếu', 'nỗi', 'phải', 'quả', 'rất', 'sắp', 'sẽ', 'sự', 'theo', 'thì', 'trong', 'trái', 'trên', 'tại', 'tấm', 'tới', 'từ', 'từng', 'việc', 'và', 'vài', 'vì', 'vẫn', 'về', 'với', 'vừa', 'đang', 'đã', 'đến', 'đều', 'để', 'đừng', 'ở'))
WORDS_BIND_PREV = frozenset(('chứ', 'hả', 'hết', 'kia', 'luôn', 'lên', 'lại', 'lắm', 'nha', 'nhá', 'nhé', 'nhỉ', 'này', 'nọ', 'nữa', 'quá', 'ra', 'rồi', 'thôi', 'thế', 'vào', 'vậy', 'xong', 'xuống', 'à', 'đó', 'đấy', 'ư', 'ạ', 'ấy'))
