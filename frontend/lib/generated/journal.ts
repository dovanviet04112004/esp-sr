// GENERATED FILE - DO NOT EDIT.
// Source: contracts/journal.yaml
// Regenerate: python3 tools/gen_contracts.py

/** Command ids a board keeps for the words it hears while an entry runs: no activity may take one. */
export const JOURNAL_WORD_IDS = ["viec_chup", "viec_bo_qua", "viec_dung"] as const;

/** The key of the kind of work every set of work holds: one press of a board's button begins it (KEHOACH 3.22). */
export const JOURNAL_OTHER_KEY = "viec_khac";

/** Every way to say each of those words, which a board hears only while an entry runs (KEHOACH 3.22). */
export const JOURNAL_PHRASES = [
  { id: "viec_chup", text: "chụp ảnh" },
  { id: "viec_chup", text: "chụp lại" },
  { id: "viec_chup", text: "chụp hình" },
  { id: "viec_chup", text: "chụp đi" },
  { id: "viec_bo_qua", text: "bỏ qua" },
  { id: "viec_dung", text: "dừng lại" },
] as const;

/** What a command's response id says, as responses/vi.json words it (KEHOACH 10.17). */
export const RESPONSES: Readonly<Record<string, string>> = {
  da_nghe: "dạ",
  noi_lai: "xin nói lại",
  da_bat_den: "đã bật đèn",
  da_tat_den: "đã tắt đèn",
  da_bat_quat: "đã bật quạt",
  da_tat_quat: "đã tắt quạt",
  da_mo_cua: "đã mở cửa",
  da_dong_cua: "đã đóng cửa",
  da_tang: "đã tăng âm lượng",
  da_giam: "đã giảm âm lượng",
  da_dung: "đã dừng",
  da_chup_anh: "đã chụp ảnh",
  anh_dat: "Ảnh đạt rồi.",
  anh_toi: "Ảnh tối quá, mời chụp lại.",
  anh_choi: "Ảnh chói quá, mời chụp lại.",
  anh_mo: "Ảnh chưa rõ nét, mời chụp lại.",
  anh_xa: "Chụp xa quá, mời lại gần rồi chụp lại.",
  anh_cat_mep: "Ảnh bị cắt mép, mời chụp lại.",
  cach_bo_qua: "Muốn bỏ qua ảnh này, hãy nói bỏ qua.",
  da_dung_ghi: "Đã dừng ghi.",
  dang_cap_nhat_model: "Máy đang cập nhật model, chưa làm việc có ảnh được.",
  chua_ghi_xong: "Chưa ghi xong, mời ghi lại sau.",
  dang_chup_anh: "Đang chụp ảnh.",
  da_bo_qua: "Đã bỏ qua ảnh này.",
  chua_bo_qua_duoc: "Chưa bỏ qua được, hãy chụp thử thêm.",
  khong_bo_qua_duoc: "Ảnh này không bỏ qua được.",
};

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
  shooting: "Đang chụp ảnh.",
  skipped: "Đã bỏ qua ảnh này.",
  skip_later: "Chưa bỏ qua được, hãy chụp thử thêm.",
  skip_never: "Ảnh này không bỏ qua được.",
  updating: "Máy đang cập nhật model, chưa làm việc có ảnh được.",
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
