# GENERATED FILE - DO NOT EDIT.
# Source: contracts/vision.yaml
# Regenerate: python3 tools/gen_contracts.py

import struct

COMMAND_PHOTO = "chup_anh"
COMMAND_JOURNAL = "ghi_nhat_ki"
NOTE_MAX_S = 30.0
CHUNK_MAGIC_U32 = 0x4d495253
CHUNK_VERSION = 1
CHUNK_HEADER_BYTES = 28
CHUNK_PAYLOAD_BYTES = 16384
CHUNK_FLAG_PREVIEW = 1
CHUNK_FLAG_FULL = 2
CHUNK_FLAG_LATE = 4
PREVIEW_HOLD_MS = 5000
CLOCK_WINDOW_S = 600
CHUNK_HEADER = struct.Struct("<IHHHHIIII")
CHUNK_HEADER_FIELDS = ('magic', 'version', 'index', 'count', 'flags', 'boot', 'seq', 'total_bytes', 'crc32')
NAV_LOG_MAX_S = 7200
FILE_KINDS = {'NAV': 1, 'TRACK': 2}
