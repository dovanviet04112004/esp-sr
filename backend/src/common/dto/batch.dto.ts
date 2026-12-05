import { HttpException } from "@nestjs/common";
import { ApiProperty } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsUUID } from "class-validator";

/** The most records one many-row action takes (KEHOACH 10.12). */
export const BATCH_MAX = 500;
const ID_EXAMPLE = "3e2d1c0b-9a8f-4e7d-8c6b-5a4f3e2d1c0b";

export class IdsDto {
  @ApiProperty({ type: [String], description: `Mã các bản ghi, 1 tới ${BATCH_MAX} một lô`, example: [ID_EXAMPLE] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_MAX)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  ids!: string[];
}

export class IdsStateDto extends IdsDto {
  @ApiProperty({ description: "true bật, false tắt", example: false })
  @Type(() => Boolean)
  @IsBoolean()
  active!: boolean;
}

export class SkippedView {
  @ApiProperty({ format: "uuid", description: "Mã bản ghi bị bỏ qua", example: ID_EXAMPLE })
  id!: string;

  @ApiProperty({ description: "Mã lý do, như lời từ chối của thao tác đơn lẻ", example: "PHRASE_HAS_SAMPLES" })
  reason!: string;
}

export class BatchView {
  @ApiProperty({ description: "Số bản ghi đã làm", example: 12 })
  done!: number;

  @ApiProperty({ type: [SkippedView], description: "Bản ghi bỏ qua, mỗi cái kèm mã lý do" })
  skipped!: SkippedView[];
}

// A refusal names its code in the body's message; anything else is not a refusal and stops the batch.
function reasonOf(error: unknown): string {
  if (!(error instanceof HttpException)) {
    throw error;
  }
  const body = error.getResponse();
  return typeof body === "string" ? body : String((body as { message?: unknown }).message ?? error.message);
}

/** Do one action per id through the single-record path, in order; an id it refuses is skipped with the code, the
 *  rest go on (KEHOACH 10.12). */
export async function eachOf(ids: string[], act: (id: string) => Promise<unknown>): Promise<BatchView> {
  const view: BatchView = { done: 0, skipped: [] };
  for (const id of ids) {
    try {
      await act(id);
      view.done += 1;
    } catch (error) {
      view.skipped.push({ id, reason: reasonOf(error) });
    }
  }
  return view;
}
