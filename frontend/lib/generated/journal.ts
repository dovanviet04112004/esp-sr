// GENERATED FILE - DO NOT EDIT.
// Source: contracts/journal.yaml
// Regenerate: python3 tools/gen_contracts.py

/** Command ids a board keeps for the words it hears while an entry runs: no activity may take one. */
export const JOURNAL_WORD_IDS = ["viec_chup", "viec_bo_qua", "viec_dung"] as const;

/** The words of the lines every kind of work shares, by their key in activity_set (KEHOACH 3.22). */
export const JOURNAL_LINES = {
  good: "Ảnh đạt rồi.",
  dark: "Ảnh tối quá, mời chụp lại.",
  bright: "Ảnh chói quá, mời chụp lại.",
  blurry: "Ảnh chưa rõ nét, mời chụp lại.",
  small: "Chụp xa quá, mời lại gần rồi chụp lại.",
  cut: "Ảnh bị cắt mép, mời chụp lại.",
  skip: "Muốn bỏ qua ảnh này, hãy nói bỏ qua.",
  stopped: "Đã dừng ghi.",
  unfinished: "Chưa ghi xong, mời ghi lại sau.",
} as const;

export type JournalLineKey = keyof typeof JOURNAL_LINES;

/** An activity's own lines while nobody words them: {viec} its phrase, {vat} what a picture must show (KEHOACH 10.17). */
export const JOURNAL_TEMPLATES = {
  open: "Bắt đầu ghi {viec}.",
  ask: "Mời chụp ảnh {vat}.",
  askPlain: "Mời chụp ảnh.",
  askMore: "Mời chụp thêm ảnh.",
  missing: "Chưa thấy {vat}, mời chụp lại.",
  note: "Mời bạn nói ghi chú.",
  done: "Đã ghi xong {viec}.",
} as const;

export const CLIP_MAX_BYTES = 262144;
export const CLIP_PAYLOAD_BYTES = 4096;
