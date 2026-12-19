// GENERATED FILE - DO NOT EDIT.
// Source: contracts/enrol/vi.json
// Regenerate: python3 tools/gen_contracts.py

/** Commands a person says to enrol their voice: speaker.yaml's enrol_commands (KEHOACH 3.17, 10.18). */
export const ENROL_COMMANDS = 10;

/** The wake word of the locked models, said ahead of each of them (KEHOACH 10.18, ADR-0059). */
export const ENROL_WAKE = "vừng ơi";

/** The longest take of one passage, in seconds. */
export const ENROL_PASSAGE_SECONDS = 30;

/** The passages a person reads to enrol their voice, in order (KEHOACH 10.18). */
export const ENROL_PASSAGES = [
  "Sáng nay trời trong xanh, gió nhẹ thổi qua cánh đồng lúa đang trổ bông. Tôi dậy từ sớm, pha một ấm trà nóng rồi ra vườn xem rau cải, cà chua và mấy luống đậu mới gieo. Đàn gà chạy theo sau, kêu inh ỏi đòi ăn. Bà hàng xóm gọi với sang, hỏi tôi có cần thêm giống ngô nếp không.",
  "Buổi trưa nắng gắt, mọi người nghỉ dưới gốc cây bàng, ăn cơm với cá kho, canh bí và dưa muối. Anh Hải kể chuyện năm ngoái bão lớn làm đổ cả dãy nhà lưới, phải mất gần một tháng mới dựng lại được. Ai cũng bảo phải chuẩn bị kỹ hơn trước mùa mưa, nhất là cột chống và dây buộc.",
  "Chiều xuống, tôi ghi lại số liệu trong ngày: nhiệt độ ba mươi hai độ, độ ẩm chừng bảy mươi phần trăm, tưới nước hai lần. Ngày mai sẽ bón phân cho ruộng phía bắc, hái dưa leo và gửi hàng cho khách ở chợ huyện. Mọi việc vẫn ổn, chỉ mong thời tiết đừng đổi bất ngờ.",
] as const;
