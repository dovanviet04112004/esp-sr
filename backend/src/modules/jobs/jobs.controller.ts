import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";

import { ApiErrors } from "../../common/decorators/api-docs.decorator.js";
import { AuditedInService } from "../../common/decorators/audited.decorator.js";
import { Roles } from "../../common/decorators/roles.decorator.js";
import { CurrentViewer, type Viewer } from "../../common/decorators/viewer.decorator.js";
import { BatchView, eachOf, IdsDto } from "../../common/dto/batch.dto.js";
import type { Page } from "../../common/dto/pagination.dto.js";
import {
  CreateJobDto,
  GoalView,
  JobCountsView,
  JobLogDto,
  JobLogView,
  JobMetricsView,
  JobPageView,
  JobView,
  ListJobsDto,
  WorkerView,
} from "./dto/job.dto.js";
import { JobsService } from "./jobs.service.js";

const JOB_PARAM = { name: "id", description: "Mã job", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" } as const;

@ApiTags("jobs")
@ApiErrors(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
@Roles("ADMIN", "ENGINEER")
@Controller("jobs")
export class JobsController {
  constructor(private readonly jobs: JobsService) {}

  @Get()
  @ApiOperation({ summary: "Job theo trang, mới nhất trước: tìm theo lệnh, lọc theo trạng thái và nhóm", description: "Job của máy đã thôi báo quá WORKER_LOST_SECONDS thành FAILED, lý do WORKER_LOST." })
  @ApiOkResponse({ type: JobPageView, description: "Một trang job và tổng số" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  list(@Query() query: ListJobsDto): Promise<Page<JobView>> {
    return this.jobs.list(query);
  }

  @Get("counts")
  @ApiOperation({ summary: "Số job theo trạng thái, cho các lựa chọn của bộ lọc" })
  @ApiOkResponse({ type: JobCountsView, description: "Số đếm trên mọi job" })
  counts(): Promise<JobCountsView> {
    return this.jobs.counts();
  }

  @Get("goals")
  @ApiOperation({ summary: "Các lệnh chạy được bây giờ: danh mục của những máy còn sống", description: "Mỗi lệnh kèm mô tả từ Makefile, có cần GPU, tham số hay dùng và các máy chạy được nó." })
  @ApiOkResponse({ type: [GoalView], description: "Lệnh theo nhóm" })
  goals(): Promise<GoalView[]> {
    return this.jobs.goals();
  }

  @Get("workers")
  @ApiOperation({ summary: "Các máy chạy job đã từng báo, máy còn sống trước" })
  @ApiOkResponse({ type: [WorkerView], description: "Máy và lần cuối nó báo" })
  workers(): Promise<WorkerView[]> {
    return this.jobs.workers();
  }

  @Get(":id")
  @ApiParam(JOB_PARAM)
  @ApiOperation({ summary: "Một job" })
  @ApiOkResponse({ type: JobView, description: "Job cùng trạng thái, máy chạy và kết quả của nó" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND)
  get(@Param("id", ParseUUIDPipe) id: string): Promise<JobView> {
    return this.jobs.get(id);
  }

  @Get(":id/log")
  @ApiParam(JOB_PARAM)
  @ApiOperation({ summary: "Nhật ký của job từ một khúc", description: "Đọc tiếp bằng next; MinIO không trả lời thì DEPENDENCY_DOWN." })
  @ApiOkResponse({ type: JobLogView, description: "Phần nhật ký và chỗ đọc tiếp" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.SERVICE_UNAVAILABLE)
  log(@Param("id", ParseUUIDPipe) id: string, @Query() query: JobLogDto): Promise<JobLogView> {
    return this.jobs.log(id, query.from ?? 0);
  }

  @Get(":id/metrics")
  @ApiParam(JOB_PARAM)
  @ApiOperation({
    summary: "Số đo job đã báo bằng các dòng METRIC, cho thẻ Số đo",
    description: "Mỗi dòng METRIC một hàng, worker giữ tối đa 2 000 hàng (KẾ HOẠCH §10.9); MinIO không trả lời thì DEPENDENCY_DOWN.",
  })
  @ApiOkResponse({ type: JobMetricsView, description: "Các hàng số đo theo bước" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.SERVICE_UNAVAILABLE)
  metrics(@Param("id", ParseUUIDPipe) id: string): Promise<JobMetricsView> {
    return this.jobs.metrics(id);
  }

  @Post()
  @AuditedInService()
  @ApiOperation({
    summary: "Xếp một lệnh make vào hàng job",
    description:
      "Lệnh phải nằm trong danh mục của một máy còn sống, không thì GOAL_UNAVAILABLE. Lệnh cần GPU chờ máy có GPU. " +
      "Lệnh dựng dataset chỉ tạo từ trang dataset (GOAL_NEEDS_DATASET), lệnh sàng lọc kho nhập chỉ từ trang Nhập kho (GOAL_NEEDS_IMPORT).",
  })
  @ApiCreatedResponse({ type: JobView, description: "Job vừa xếp, QUEUED" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT)
  create(@Body() body: CreateJobDto, @CurrentViewer() viewer: Viewer): Promise<JobView> {
    return this.jobs.create(body, viewer);
  }

  @Post(":id/retry")
  @ApiParam(JOB_PARAM)
  @AuditedInService()
  @ApiOperation({
    summary: "Chạy lại một job đã kết thúc",
    description:
      "Xếp job mới cùng lệnh và tham số. Lượt học bị dừng giữa chừng (huỷ, máy mất liên lạc) mà lệnh của nó lưu được trạng thái thì học tiếp từ đó; " +
      "job tự hỏng hay đã xong thì chạy từ đầu (KẾ HOẠCH §10.9). Job chưa kết thúc trả JOB_NOT_ENDED; bước của một chuỗi chạy lại từ chuỗi (JOB_OF_CHAIN).",
  })
  @ApiCreatedResponse({ type: JobView, description: "Job vừa xếp, QUEUED" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  retry(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<JobView> {
    return this.jobs.retry(id, viewer);
  }

  @Post(":id/cancel")
  @ApiParam(JOB_PARAM)
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Huỷ một job",
    description: "Job đang chờ thành CANCELLED ngay; job đang chạy thành CANCELLING và máy gửi SIGINT cho cả nhóm tiến trình của nó. Job đã xong trả JOB_NOT_RUNNING.",
  })
  @ApiOkResponse({ type: JobView, description: "Job sau khi huỷ" })
  @ApiErrors(HttpStatus.BAD_REQUEST, HttpStatus.NOT_FOUND, HttpStatus.CONFLICT)
  cancel(@Param("id", ParseUUIDPipe) id: string, @CurrentViewer() viewer: Viewer): Promise<JobView> {
    return this.jobs.cancel(id, viewer);
  }

  @Post("cancel-many")
  @AuditedInService()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Huỷ nhiều job",
    description: "Job đang chờ thành CANCELLED, job đang chạy thành CANCELLING; job đã xong bỏ qua (JOB_NOT_RUNNING). Tối đa 500 mã một lô; mã bị từ chối nằm trong skipped kèm mã lý do (KẾ HOẠCH §10.12).",
  })
  @ApiOkResponse({ type: BatchView, description: "Số đã làm và các mã bỏ qua" })
  @ApiErrors(HttpStatus.BAD_REQUEST)
  cancelMany(@Body() body: IdsDto, @CurrentViewer() viewer: Viewer): Promise<BatchView> {
    return eachOf(body.ids, (id) => this.jobs.cancel(id, viewer));
  }
}
