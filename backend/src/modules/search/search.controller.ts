import { Controller, Get, HttpStatus, Query } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { SearchQueryDto, SearchReplyView } from "./dto/search.dto.js";
import { SearchService, type Found } from "./search.service.js";

@ApiTags("search")
@ApiErrors(HttpStatus.UNAUTHORIZED)
@Controller("search")
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get()
  @ApiOperation({
    summary: "Mọi bản ghi người gọi mở được mà chữ tìm khớp: board, bộ lệnh, tài khoản",
    description: "Chỉ đọc, không giữ bảng nào. USER chỉ thấy board của mình; bộ lệnh chỉ cho ADMIN và ENGINEER, tài khoản chỉ cho ADMIN.",
  })
  @ApiOkResponse({ type: SearchReplyView, description: "Tối đa năm kết quả mỗi loại, và dòng xem tất cả cho loại có thêm" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  find(@CurrentViewer() viewer: Viewer, @Query() query: SearchQueryDto): Promise<Found> {
    return this.search.find(viewer, query.q ?? "");
  }
}
