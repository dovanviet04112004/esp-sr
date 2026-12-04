import { ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";

import { MAX_OFFSET } from "./cursor.dto.js";

const MAX_PAGE_SIZE = 200;
const MAX_CURSOR_LENGTH = 256;

class PageSizeDto {
  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE, default: 50, description: "Số dòng tối đa của một trang", example: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  take: number = 50;
}

/** Paging for a list that only resumes after the row a page ended on. */
export class CursorPageDto extends PageSizeDto {
  @ApiPropertyOptional({ description: "Đi tiếp sau dòng mà trang trước dừng, đúng như api trả trong next", example: "eyJzb3J0VmFsdWUiOiIyMDI2In0" })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CURSOR_LENGTH)
  cursor?: string;
}

/** Paging for a shallow list sorted by a stable key, counted off the top (KEHOACH 10.12). */
export class OffsetPageDto extends PageSizeDto {
  @ApiPropertyOptional({ minimum: 0, maximum: MAX_OFFSET, default: 0, description: "Số dòng bỏ qua trước khi trang bắt đầu", example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_OFFSET)
  skip: number = 0;
}

/** One page of rows, a total the pager can size itself from, and the cursor
 *  that resumes it. An absent `totalIsExact` means the total is exact.
 */
export interface Page<T> {
  rows: T[];
  total: number;
  totalIsExact?: boolean;
  next?: string | null;
}
