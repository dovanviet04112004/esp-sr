/** Text with its marks and đ folded away, lower case, so "cau" finds "Câu" (KEHOACH 10.12). */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
}
