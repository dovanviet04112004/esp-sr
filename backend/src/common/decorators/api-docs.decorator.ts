import { applyDecorators, HttpStatus } from "@nestjs/common";
import { ApiResponse } from "@nestjs/swagger";

import { ErrorBody } from "../dto/error-body.dto.js";

interface ErrorDoc {
  meaning: string; // Vietnamese: people read it (KEHOACH 4.10)
  code: string;
  fields?: string[];
}

const ERRORS: Partial<Record<HttpStatus, ErrorDoc>> = {
  [HttpStatus.BAD_REQUEST]: {
    meaning: "VALIDATION_FAILED kèm các trường sai, BODY_INVALID khi body không đọc được, hay mã riêng của thao tác",
    code: "VALIDATION_FAILED",
    fields: ["phrase", "styles.2"],
  },
  [HttpStatus.PAYLOAD_TOO_LARGE]: { meaning: "BODY_TOO_LARGE: body vượt cỡ cho phép", code: "BODY_TOO_LARGE" },
  [HttpStatus.SERVICE_UNAVAILABLE]: {
    meaning: "DEPENDENCY_DOWN: một dịch vụ api cần không trả lời",
    code: "DEPENDENCY_DOWN",
  },
};

/** Document the error answers of a controller, or of one handler, each in the ErrorBody shape with its own example;
 *  the reference builder fills in the example's path. */
export function ApiErrors(...statuses: HttpStatus[]): ReturnType<typeof applyDecorators> {
  return applyDecorators(
    ...statuses.map((status) => {
      const known = ERRORS[status];
      return ApiResponse({
        status,
        type: ErrorBody,
        description: known?.meaning ?? HttpStatus[status],
        example: {
          statusCode: status,
          message: known?.code ?? HttpStatus[status],
          ...(known?.fields ? { fields: known.fields } : {}),
          path: "",
          ts: "2026-12-03T03:15:42.120Z",
        },
      });
    }),
  );
}
