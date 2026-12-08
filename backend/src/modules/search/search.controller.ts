import { Controller, Get, HttpStatus, Query } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { Heavy } from "../../common/decorators/heavy.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { SearchQueryDto, SearchReplyView } from "./dto/search.dto.js";
import { SearchService, type Found } from "./search.service.js";

@ApiTags("search")
@ApiErrors(HttpStatus.UNAUTHORIZED)
@Controller("search")
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Heavy()
  @Get()
  @ApiOperation({
    summary: "Mọi bản ghi người gọi mở được mà chữ tìm khớp: board, bộ lệnh, tài khoản, job, lượt huấn luyện, ảnh",
    description:
      "Chỉ đọc, không giữ bảng nào. USER chỉ thấy board và ảnh của mình; bộ lệnh, job và lượt huấn luyện chỉ cho ADMIN và ENGINEER, " +
      "tài khoản chỉ cho ADMIN. Job khớp theo đầu mã, lệnh make, thư mục run mới; lượt huấn luyện theo đầu mã, tên mô hình, đường dẫn run; " +
      "ảnh như ô tìm của trang Ảnh chụp: board, lớp nhận diện, chữ của ghi chú, ngày.",
  })
  @ApiOkResponse({ type: SearchReplyView, description: "Tối đa năm kết quả mỗi loại, và dòng xem tất cả cho loại có thêm" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  find(@CurrentViewer() viewer: Viewer, @Query() query: SearchQueryDto): Promise<Found> {
    return this.search.find(viewer, query.q ?? "", query.labels);
  }
}
