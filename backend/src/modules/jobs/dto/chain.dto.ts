import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { JobStatus, ReleaseKind } from "@prisma/client";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEnum, IsOptional, IsString, Matches, MaxLength } from "class-validator";

import { OffsetPageDto } from "../../../common/dto/pagination.dto.js";

const CHAIN = /^[a-z][a-z0-9-]{0,63}$/;
const CHIP = /^[a-z][a-z0-9]{0,31}$/;
// RUN= is the chain's own: the step that makes the run hands it to the steps that take it (KEHOACH 10.9).
const CHAIN_PARAM = /^(?!RUN=)[A-Z][A-Z0-9_]*=[^\n]{0,200}$/;
const PARAMS_MAX = 16;
const VALUES_MAX = 8;
const SEARCH_MAX = 64;

export class CreateChainDto {
  @ApiProperty({ description: "Tên chuỗi trong danh mục ml/configs/common/server_goals.json của một máy đang chạy", example: "wake" })
  @Matches(CHAIN)
  chain!: string;

  @ApiPropertyOptional({
    description: "Chip lượng tử cho, một tên của ml/configs/common/chip.yaml; mặc định là chip mặc định ở đó. Chip khác bỏ các bước deploy, vì chúng ghi firmware/ của repo này",
    example: "esp32s31",
  })
  @IsOptional()
  @Matches(CHIP)
  chip?: string;

  @ApiPropertyOptional({
    type: [String],
    maxItems: PARAMS_MAX,
    description: "Tham số TÊN=giá trị cho mọi bước, tên chữ hoa; không có RUN=, vì chuỗi tự chuyển run",
    example: ["SET=train.epochs=5", "ROW=kl"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PARAMS_MAX)
  @Matches(CHAIN_PARAM, { each: true })
  params?: string[];
}

export class GiveValuesDto {
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: VALUES_MAX,
    description: "Giá trị TÊN=giá trị cho các bước đang chờ, như hàng int8 ROW= chọn theo số trên tập thu qua board",
    example: ["ROW=kl"],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(VALUES_MAX)
  @Matches(CHAIN_PARAM, { each: true })
  params!: string[];
}

export class ListChainsDto extends OffsetPageDto {
  @ApiPropertyOptional({ maxLength: SEARCH_MAX, description: "Tìm trong tên chuỗi, đường dẫn run, hay đầu mã", example: "wake" })
  @IsOptional()
  @IsString()
  @MaxLength(SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({ enum: JobStatus, enumName: "JobStatus", description: "Chỉ chuỗi ở trạng thái này", example: "RUNNING" })
  @IsOptional()
  @IsEnum(JobStatus)
  status?: JobStatus;

  @ApiPropertyOptional({ description: "Chỉ lượt của chuỗi này, tức của một mô hình; DONE cùng nó là các bản đã học của mô hình", example: "wake" })
  @IsOptional()
  @Matches(CHAIN)
  chain?: string;
}

export class ChainCountsView {
  @ApiProperty({ description: "Mọi lượt", example: 12 })
  all!: number;

  @ApiProperty({ description: "Số lượt theo từng trạng thái", example: { RUNNING: 1, DONE: 9, FAILED: 2 } })
  byStatus!: Record<string, number>;

  @ApiProperty({ description: "Số lượt theo chuỗi, tức theo mô hình", example: { wake: 7, command: 5 } })
  byChain!: Record<string, number>;
}

export class ChainStepRowView {
  @ApiProperty({ description: "Lệnh make của bước", example: "wake-train" })
  goal!: string;

  @ApiProperty({ description: "Bước cần máy có GPU", example: true })
  gpu!: boolean;

  @ApiPropertyOptional({ nullable: true, enum: ["makes", "takes"], description: "makes: bước ra run của chuỗi; takes: bước nhận run ấy qua RUN=", example: "makes" })
  run!: "makes" | "takes" | null;

  @ApiProperty({ type: [String], description: "Tên giá trị người phải chọn trước khi bước chạy", example: ["ROW"] })
  needs!: string[];

  @ApiProperty({ description: "Bước ra bảng hàng int8 trong ladder.yaml của run", example: false })
  ladder!: boolean;

  @ApiProperty({ description: "Bước ghi firmware/ của repo, chỉ chạy với chip mặc định", example: false })
  deploys!: boolean;

  @ApiProperty({ description: "Bước đóng ảnh model rồi worker gửi lên api thành bản phát hành, chỉ chạy với chip mặc định", example: false })
  release!: boolean;

  @ApiProperty({ description: "Bước đầu ghép split gốc với các dataset web bật Dùng để học; bỏ khi không dataset nào bật", example: false })
  app!: boolean;
}

export class ChainChipsView {
  @ApiProperty({ description: "Chip mặc định của chip.yaml", example: "esp32s3" })
  default!: string;

  @ApiProperty({ type: [String], description: "Mọi chip ESP-PPQ lượng tử được", example: ["esp32s3", "esp32s31"] })
  names!: string[];
}

class SplitFileView {
  @ApiProperty({ description: "File danh sách mẩu của split", example: "train_neg.txt" })
  file!: string;

  @ApiProperty({ description: "Số mẩu", example: 59939 })
  clips!: number;

  @ApiProperty({ description: "Số giờ âm thanh", example: 100.03 })
  hours!: number;
}

export class ChainRoomsView {
  @ApiProperty({ type: [String], description: "Board của các file test", example: [] })
  test!: string[];

  @ApiProperty({ type: [String], description: "Board của các file train, val, calib", example: ["sr-30eda01e4630"] })
  learning!: string[];
}

export class ChainDataView {
  @ApiProperty({ description: "Split mô hình học, như config của nó chỉ", example: "wake/vung1" })
  split!: string;

  @ApiProperty({ type: [SplitFileView], description: "Từng file của split theo bảng trong SPLIT.md" })
  files!: SplitFileView[];

  @ApiPropertyOptional({ description: "Tên split gốc trong config, phần trước dấu + của split dẫn xuất", example: "vung1" })
  base?: string;

  @ApiPropertyOptional({ type: [String], description: "Mọi khoá config trỏ split mà các bước đọc; chuỗi ghép thì SET trỏ chúng vào split dẫn xuất", example: ["simulate.split", "train.split"] })
  split_keys?: string[];

  @ApiPropertyOptional({ description: "Từ đánh thức trong config của wake: dataset bật cho đúng câu ấy mới được ghép", example: "vừng ơi" })
  word?: string;

  @ApiPropertyOptional({ type: ChainRoomsView, description: "Các board của dòng board trong tập thử và tập học của split gốc" })
  rooms?: ChainRoomsView;
}


export class ChainJoinView {
  @ApiProperty({ description: "Số dataset web đang bật Dùng để học cho mô hình, chưa rút", example: 2 })
  datasets!: number;

  @ApiProperty({ description: "Tổng số bản thu của các dataset ấy", example: 840 })
  items!: number;

  @ApiProperty({ description: "Ghép như thế thì mọi board của tập thử cũng góp vào tập học (luật phòng §1.3): bước ghép sẽ dừng chuỗi", example: false })
  roomSeen!: boolean;

  @ApiProperty({ type: [String], description: "Các board của tập thử khi ghép", example: ["sr-30eda01e4630"] })
  testBoards!: string[];
}

export class DeployedModelView {
  @ApiProperty({ description: "Run của model đang khoá trong contracts/models.lock.json", example: "20261113_8ac386e_ffbc12" })
  run!: string;

  @ApiPropertyOptional({ description: "Hàng int8 đã deploy", example: "kl" })
  row?: string;

  @ApiPropertyOptional({ description: "Từ đánh thức của model, nếu có", example: "vừng ơi" })
  word?: string;

  @ApiPropertyOptional({ description: "Gói model đã học, theo meta.json của chính run ấy; chỉ model học từ gói như detect", example: "coco2017_yolo26n" })
  package?: string;

  @ApiPropertyOptional({ description: "Số lớp model nhận ra, theo meta.json", example: 80 })
  classes?: number;

  @ApiPropertyOptional({ description: "Số ảnh của tập val đã chấm mAP, theo meta.json", example: 2500 })
  valImages?: number;

  @ApiPropertyOptional({ description: "mAP50-95 của bản int8 trên tập val, theo meta.json", example: 0.3507 })
  map50_95?: number;
}

export class ChainOfferView {
  @ApiProperty({ description: "Tên chuỗi", example: "wake" })
  chain!: string;

  @ApiProperty({ description: "Nhóm trong danh mục", example: "wake" })
  group!: string;

  @ApiProperty({ description: "Mô tả một dòng trong danh mục", example: "Wake from its split to the .espdl of one int8 row" })
  description!: string;

  @ApiProperty({ description: "Mô hình chuỗi học, khoá của contracts/models.lock.json", example: "wake" })
  model!: string;

  @ApiProperty({ type: [String], description: "Giá trị TÊN=giá trị chuỗi cố định cho mọi bước, như hàng int8 nó xuất", example: ["ROW=kl"] })
  fixed!: string[];

  @ApiPropertyOptional({ type: ChainDataView, nullable: true, description: "Dữ liệu chuỗi học: split và số mẩu, số giờ của từng file" })
  data!: ChainDataView | null;

  @ApiProperty({ type: ChainChipsView, description: "Các chip chọn được khi huấn luyện" })
  chips!: ChainChipsView;

  @ApiProperty({ description: "Loại gói chuỗi đọc, chọn khi học lại và gửi thành SET=package=<loại>/<tên>; trống khi chuỗi không đọc gói", example: "detect" })
  package!: string;

  @ApiPropertyOptional({ type: DeployedModelView, nullable: true, description: "Bản model của mô hình này đang khoá trong repo, tức bản nạp lên board" })
  deployed!: DeployedModelView | null;

  @ApiPropertyOptional({ type: ChainJoinView, nullable: true, description: "Dataset web chuỗi sẽ ghép nếu bấm Huấn luyện lại; null khi chuỗi không có bước ghép" })
  joins!: ChainJoinView | null;

  @ApiProperty({ type: [String], description: "Tên tham số hay dùng", example: ["SET", "ROW"] })
  params!: string[];

  @ApiProperty({ description: "Một bước cần GPU, nên cả chuỗi cần máy có GPU", example: true })
  gpu!: boolean;

  @ApiProperty({ type: [ChainStepRowView], description: "Các bước theo thứ tự" })
  steps!: ChainStepRowView[];

  @ApiProperty({ type: [String], description: "Máy đang sống chạy được cả chuỗi", example: ["dev-pc"] })
  workers!: string[];
}

class ChainAuthorView {
  @ApiProperty({ format: "uuid", description: "Mã tài khoản tạo chuỗi", example: "5f0c2a7e-1d2b-4c3a-9e8f-1a2b3c4d5e6f" })
  id!: string;

  @ApiProperty({ description: "Tên người tạo", example: "Kỹ sư Một" })
  name!: string;
}

export class ChainCurrentView {
  @ApiProperty({ description: "Thứ tự bước, từ 0", example: 1 })
  step!: number;

  @ApiProperty({ description: "Lệnh make của bước", example: "wake-train" })
  goal!: string;

  @ApiProperty({ enum: JobStatus, enumName: "JobStatus", description: "Trạng thái của bước", example: "RUNNING" })
  status!: JobStatus;
}

export class ChainView {
  @ApiProperty({ format: "uuid", description: "Mã chuỗi", example: "7a1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d" })
  id!: string;

  @ApiProperty({ description: "Tên chuỗi trong danh mục", example: "wake" })
  chain!: string;

  @ApiProperty({ description: "Nhóm trong danh mục", example: "wake" })
  group!: string;

  @ApiProperty({ type: [String], description: "Tham số chung của mọi bước", example: ["ROW=kl"] })
  params!: string[];

  @ApiProperty({ description: "Chuỗi cần máy có GPU", example: true })
  gpu!: boolean;

  @ApiProperty({ enum: JobStatus, enumName: "JobStatus", description: "Trạng thái gộp từ các bước", example: "RUNNING" })
  status!: JobStatus;

  @ApiPropertyOptional({ nullable: true, description: "Máy chạy chuỗi, ghim từ bước đầu", example: "dev-pc" })
  host!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "Đường dẫn run bước học tạo ra, trên đĩa của máy ấy", example: "/repo/ml/artifacts/wake/runs/20261204_c70ea94_1f2e3d" })
  run!: string | null;

  @ApiProperty({ description: "Số bước", example: 4 })
  steps!: number;

  @ApiProperty({ description: "Số bước đã xong", example: 1 })
  done!: number;

  @ApiPropertyOptional({ type: ChainCurrentView, nullable: true, description: "Bước đầu tiên chưa xong" })
  current!: ChainCurrentView | null;

  @ApiPropertyOptional({ type: ChainAuthorView, nullable: true, description: "Người tạo chuỗi" })
  createdBy!: ChainAuthorView | null;

  @ApiProperty({ format: "date-time", description: "Lúc tạo, giờ UTC", example: "2026-12-04T09:15:42.120Z" })
  createdAt!: string;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc bước đầu bắt đầu", example: "2026-12-04T09:15:45.000Z" })
  startedAt!: string | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc chuỗi kết thúc", example: "2026-12-04T13:02:11.000Z" })
  finishedAt!: string | null;
}

export class ChainStepView {
  @ApiProperty({ format: "uuid", description: "Mã job của bước", example: "0b8f1c3e-7d2a-4f6b-9a1e-3c5d7e9f1a2b" })
  id!: string;

  @ApiProperty({ description: "Thứ tự bước, từ 0", example: 0 })
  step!: number;

  @ApiProperty({ description: "Lệnh make", example: "wake-features" })
  goal!: string;

  @ApiProperty({ description: "Bước cần máy có GPU", example: false })
  gpu!: boolean;

  @ApiProperty({ enum: JobStatus, enumName: "JobStatus", description: "Trạng thái", example: "DONE" })
  status!: JobStatus;

  @ApiProperty({ type: [String], description: "Tham số bước chạy với, kể cả RUN= chuỗi chuyển tới", example: ["RUN=/repo/ml/artifacts/wake/runs/20261204_x"] })
  params!: string[];

  @ApiProperty({ type: [String], description: "Tên giá trị còn chờ người chọn", example: [] })
  needs!: string[];

  @ApiProperty({ description: "Bước ra run của chuỗi", example: false })
  makesRun!: boolean;

  @ApiProperty({ description: "Bước nhận run của chuỗi", example: true })
  takesRun!: boolean;

  @ApiProperty({ description: "Bước ra bảng hàng int8", example: false })
  makesLadder!: boolean;

  @ApiProperty({ description: "Bước đóng ảnh model mà worker gửi lên thành bản phát hành", example: false })
  makesRelease!: boolean;

  @ApiPropertyOptional({ nullable: true, description: "Mã thoát của make", example: 0 })
  exitCode!: number | null;

  @ApiPropertyOptional({ nullable: true, description: "Vì sao không xong: FAILED, CANCELLED, CHAIN_STOPPED, RUN_UNCLEAR, RELEASE_FAILED, WORKER_LOST", example: null })
  reason!: string | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc máy nhận bước", example: "2026-12-04T09:15:45.000Z" })
  startedAt!: string | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true, description: "Lúc bước kết thúc", example: "2026-12-04T09:40:11.000Z" })
  finishedAt!: string | null;
}

export class LadderRowView {
  @ApiProperty({ description: "Tên hàng, giá trị của ROW=", example: "kl" })
  row!: string;

  @ApiProperty({ description: "Hàng chọn được; hàng float chỉ để so", example: true })
  choosable!: boolean;

  @ApiProperty({ description: "Các số của hàng trong ladder.yaml", example: { threshold_permille: 790, val_recall: 0.9118, val_fa_per_hour: 2.99 } })
  figures!: Record<string, number | string>;
}

export class ChainReleaseView {
  @ApiProperty({ format: "uuid", description: "Mã bản phát hành", example: "3c1e9f2a-5b7d-4e8f-a1b2-c3d4e5f6a7b8" })
  id!: string;

  @ApiProperty({ enum: ReleaseKind, enumName: "ReleaseKind", description: "Loại bản", example: "MODELS" })
  kind!: ReleaseKind;

  @ApiProperty({ description: "Chip bản dành cho", example: "esp32s3" })
  chip!: string;

  @ApiProperty({ description: "Loại board bản dành cho", example: "C" })
  board!: string;

  @ApiProperty({ description: "Phiên bản của bản", example: "img-3662f803" })
  version!: string;

  @ApiProperty({ description: "true khi chính lượt này ra bản; false khi tệp nó đóng đã là bản ấy từ trước", example: true })
  madeHere!: boolean;
}

export class ChainDetailView extends ChainView {
  @ApiProperty({ type: [ChainStepView], description: "Các bước theo thứ tự" })
  stepRows!: ChainStepView[];

  @ApiProperty({ type: [LadderRowView], description: "Các hàng int8 bước lượng tử ghi ra; rỗng khi bước ấy chưa xong" })
  ladder!: LadderRowView[];

  @ApiPropertyOptional({ format: "uuid", nullable: true, description: "Chuỗi hỏng mà chuỗi này chạy lại từ bước hỏng", example: null })
  retryOfId!: string | null;

  @ApiProperty({ type: [ChainReleaseView], description: "Các bản bước phát hành của chuỗi đã gửi, theo thứ tự gửi; rỗng khi bước ấy chưa xong" })
  releases!: ChainReleaseView[];
}

export class ChainPageView {
  @ApiProperty({ type: [ChainView], description: "Một trang chuỗi, mới nhất trước" })
  rows!: ChainView[];

  @ApiProperty({ description: "Số chuỗi khớp bộ lọc, dừng ở trần đếm", example: 12 })
  total!: number;

  @ApiProperty({ description: "false khi số đếm đã chạm trần", example: true })
  totalIsExact!: boolean;
}
