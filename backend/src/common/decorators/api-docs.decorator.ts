import { applyDecorators, HttpStatus } from "@nestjs/common";
import { ApiResponse } from "@nestjs/swagger";

import { ErrorBody } from "../dto/error-body.dto.js";

interface ErrorDoc {
  meaning: string; // Vietnamese: people read it (KEHOACH 4.10)
  code: string;
  fields?: string[];
}

/** The security schemes the reference declares; the reference builder sets them from the guards' metadata. */
export const API_AUTH = {
  user: "bearer",
  refresh: "refresh",
  publisher: "publisher",
  voiceWorker: "voiceWorker",
} as const;

const ERRORS: Partial<Record<HttpStatus, ErrorDoc>> = {
  [HttpStatus.BAD_REQUEST]: {
    meaning: "VALIDATION_FAILED kèm các trường sai, BODY_INVALID khi body không đọc được, hay mã riêng của thao tác",
    code: "VALIDATION_FAILED",
    fields: ["phrase", "styles.2"],
  },
  [HttpStatus.UNAUTHORIZED]: {
    meaning:
      "Chưa đăng nhập (UNAUTHENTICATED), token hỏng (TOKEN_INVALID) hay phiên đã đóng (SESSION_CLOSED); ở đăng nhập là CREDENTIALS_REJECTED; " +
      "ở route của máy phát hành là PUBLISH_TOKEN_REJECTED, của container đọc giọng là VOICE_TOKEN_REJECTED",
    code: "UNAUTHENTICATED",
  },
  [HttpStatus.FORBIDDEN]: {
    meaning:
      "FORBIDDEN_ROLE: vai của người gọi không được làm việc này; ở route của máy phát hành, PUBLISHING_OFF khi api chưa khai máy nào; " +
      "ở route của container đọc giọng, VOICE_WORKER_OFF khi api chưa có VOICE_WORKER_TOKEN",
    code: "FORBIDDEN_ROLE",
  },
  [HttpStatus.NOT_FOUND]: {
    meaning: "Không có thứ mà đường dẫn chỉ tới, hay nó nằm ngoài phạm vi của người gọi: mã dạng <LOẠI>_NOT_FOUND",
    code: "USER_NOT_FOUND",
  },
  [HttpStatus.CONFLICT]: {
    meaning: "Trạng thái hiện tại không cho việc này: EMAIL_TAKEN, LAST_ADMIN, hay mã riêng của thao tác",
    code: "EMAIL_TAKEN",
  },
  [HttpStatus.PAYLOAD_TOO_LARGE]: { meaning: "BODY_TOO_LARGE: body vượt cỡ cho phép", code: "BODY_TOO_LARGE" },
  [HttpStatus.UNPROCESSABLE_ENTITY]: {
    meaning: "Đúng khuôn mà không dùng được: ALIGN_FAILED khi chữ không khớp tiếng của bản ghi, hay mã riêng của thao tác",
    code: "ALIGN_FAILED",
  },
  [HttpStatus.TOO_MANY_REQUESTS]: {
    meaning:
      "RATE_LIMITED: tài khoản đã gửi quá số request cho phép trong phút này, hay quá hạn riêng của route nặng; header Retry-After " +
      "ghi số giây phải chờ. Ở đăng nhập: AUTH_LOCKED khi tên đăng nhập sai quá nhiều lần, RATE_LIMITED khi địa chỉ thử quá nhiều tên",
    code: "RATE_LIMITED",
  },
  [HttpStatus.SERVICE_UNAVAILABLE]: {
    meaning: "DEPENDENCY_DOWN: một dịch vụ api cần không trả lời",
    code: "DEPENDENCY_DOWN",
  },
};

/** What an error answer means and its example in the ErrorBody shape, path left for the reference builder to fill. */
export function errorDoc(status: HttpStatus): { description: string; example: ErrorBody } {
  const known = ERRORS[status];
  return {
    description: known?.meaning ?? HttpStatus[status],
    example: {
      statusCode: status,
      message: known?.code ?? HttpStatus[status],
      ...(known?.fields ? { fields: known.fields } : {}),
      path: "",
      ts: "2026-12-03T03:15:42.120Z",
    },
  };
}

/** Document the error answers of a controller, or of one handler, each in the ErrorBody shape with its own example;
 *  the reference builder fills in the example's path. */
export function ApiErrors(...statuses: HttpStatus[]): ReturnType<typeof applyDecorators> {
  return applyDecorators(...statuses.map((status) => ApiResponse({ status, type: ErrorBody, ...errorDoc(status) })));
}
