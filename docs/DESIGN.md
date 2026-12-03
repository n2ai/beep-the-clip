# Beep the Clip: Design

Tài liệu này mô tả cách thiết kế và triển khai dự án. Cập nhật khi có quyết định mới. Mục "Trạng thái" và "Known issues" phản ánh code tại thời điểm viết.

## 1. Mục tiêu

Ứng dụng beep lời nói tục trong video. User upload video, hệ thống chuyển lời nói thành chữ (Transcribe), so với danh sách từ cấm của user, rồi đánh dấu các đoạn cần beep kèm timestamp và confidence để review trên dashboard. Hiện chỉ phân tích tiếng Anh.

Phạm vi giai đoạn này: auth, quản lý workspace, upload video, pipeline phân tích, hiển thị kết quả. Chưa làm: render bản "Edited" (beep/cắt), thanh toán, tier trả phí.

## 2. Quyết định đã chốt

| Chủ đề | Quyết định | Lý do |
|---|---|---|
| Frontend | React + Vite + TypeScript, Tailwind v4, shadcn/ui, React Router | Đã dựng |
| Hosting frontend | Amplify Hosting | Chỉ phục vụ file tĩnh, không nằm trong VPC |
| Auth | Cognito User Pool, đăng nhập bằng email hoặc username | Đã chạy |
| SDK auth | `aws-amplify` v6 | Tự lưu và refresh token |
| Backend | FastAPI (Python 3.12), SQLAlchemy 2, Alembic | Layered architecture, không DDD |
| Database | PostgreSQL (RDS khi deploy, Docker khi local) | |
| Upload | Browser PUT thẳng lên S3 bằng presigned URL | Video không đi qua backend, không tốn băng thông ECS |
| Định dạng video | **Chỉ MP4** | Transcribe batch không nhận MOV (đã kiểm tra docs AWS). Chuyển định dạng (MediaConvert/ffmpeg) để sau |
| Khớp từ cấm | Trong Lambda, không dùng vocabulary filter của Transcribe | Filter giới hạn 100 cái mỗi account (không tăng được), chỉ khớp từ đơn, không khớp cụm. Danh sách từ đi kèm tin nhắn SQS nên Lambda không cần gọi backend để lấy |
| Ngôn ngữ phân tích | **Chỉ `en-US`** | Transcribe không tự nhận diện được tiếng Việt và tiếng Thụy Điển. Popup upload báo cho user. Lưu ở `analysis_jobs.language_code` và gửi kèm tin nhắn SQS. Tiếng Việt cắm vào placeholder ở `beep-the-clip-infra/lambda/analyze_transcript/detection/vietnamese.py` |
| Kích thước tối đa | 2 GB mỗi file | |
| Xử lý nền | S3 → SQS (có DLQ) → EventBridge Pipe → Step Functions | Bền, có retry, backend không biết state machine |
| Phân tích | Chỉ Transcribe (lời nói). **Bỏ Rekognition** | Rekognition chỉ phân tích hình, không bắt được lời tục, và giá khoảng $0,10/phút so với $0,006/phút của Transcribe (ví dụ trên trang giá, us-east-1). Cột `flagged_segments.source` giữ lại nếu sau này thêm kiểm duyệt hình |
| IaC | AWS CDK (TypeScript), thư mục `beep-the-clip-infra` | |
| Region | `us-east-2` | Transcribe batch có ở Ohio (đã kiểm tra trang endpoint) |
| Quota | Giới hạn workspace theo tier (free = 3) | Lưu ở `users.workspace_limit` |

Backend dùng layered architecture (không DDD): controller (`app/api`) chỉ nhận request, gọi service, trả response. Logic nghiệp vụ nằm ở `app/services`. Gọi AWS nằm ở `app/integrations`. Xem mục 6.

## 3. Kiến trúc tổng thể

```mermaid
flowchart LR
    U[Browser] -->|HTTPS| AMP[Amplify Hosting<br/>file tĩnh]
    U -->|đăng nhập| COG[Cognito]
    U -->|Bearer access token| API[FastAPI<br/>ECS Fargate]
    U -->|PUT presigned URL| S3[(S3 private)]
    API --> DB[(PostgreSQL<br/>RDS)]
    API -->|presigned URL| S3
    API -->|SendMessage| SQS[SQS]
    SQS -->|sau 5 lần lỗi| DLQ[DLQ]
    SQS --> PIPE[EventBridge Pipe]
    PIPE --> SFN[Step Functions]
    SFN --> TRX[Transcribe en-US]
    SFN --> LMB[Lambda detect]
    LMB -->|segments + trạng thái| API
```

Mạng khi deploy: `Internet → ALB (public subnet) → ECS (private subnet) → RDS (private subnet)`. Amplify, Cognito, S3, SQS, Step Functions, Transcribe là dịch vụ có endpoint public, không cần VPC. Chỉ ECS, RDS và (nếu có) Lambda chạm RDS nằm trong VPC.

## 4. Trạng thái hiện tại

Đã chạy end-to-end ở local:

- Frontend: Register, Confirm, Login, Dashboard, Workspace, dark/light/system theme, protected route (`AppLayout` kiểm tra session).
- Backend: verify JWT Cognito, tự tạo `users` khi login lần đầu, CRUD workspace có quota, `upload-url` và `confirm` cho video.
- Database: 5 bảng, migration `0001`.
- Upload UI: chọn file (MP4/MOV), kiểm tra loại và dung lượng, progress bar (XHR), gọi `confirm`. Đã chạy thật trên S3.
- `confirm` kiểm tra file trên S3 (`HEAD`), tạo `analysis_job` ở `queued` và gửi tin vào SQS. Đã kiểm tra tin xuất hiện trong queue.
- Code CDK cho Phase 2c đã viết và có test (chưa deploy): xem mục 11b.
- Local: Docker Compose chạy `db` và `api`.

Chưa làm: gọi Transcribe trong state machine, Lambda detect, ghi `flagged_segments`, hiển thị segment, bản Edited, deploy backend lên AWS.

## 5. Frontend

Cấu trúc `src/`:

```
lib/amplify-config.ts      cấu hình Cognito (createConfigurationBuilder)
lib/api-client.ts          fetch wrapper, gắn Authorization: Bearer <access token>
lib/api/workspaces.ts      workspace API
lib/api/videos.ts          upload-url, confirm, uploadToS3 (XHR)
contexts/theme-context.tsx theme light/dark/system
layouts/app-layout.tsx     kiểm tra session, sidebar + Outlet
pages/                     Login, Register, Confirm, Dashboard, Workspace
```

Quy ước:
- `Amplify.configure()` gọi một lần trong `main.tsx`, trước khi render.
- Token do Amplify lưu trong `localStorage` và tự refresh. `fetchAuthSession()` đọc cache, chỉ gọi mạng khi token hết hạn.
- Biến môi trường: `VITE_COGNITO_USER_POOL_ID`, `VITE_COGNITO_CLIENT_ID`, `VITE_API_URL` trong `.env.local` (đã nằm trong `.gitignore`). Khi deploy, đặt trong Amplify Console, mục Environment variables.
- Route: `/login`, `/register`, `/confirm`, `/dashboard`, `/workspace/:id`.

## 6. Backend

```
app/
  api/
    errors.py      map lỗi của service sang HTTP (404, 409, 403, 422, 502), dạng {"detail": "..."}
    v1/            controller: workspaces, videos, presets, internal, router
  services/        logic nghiệp vụ: workspace, video, preset, job, user, errors
  integrations/    storage.py (S3), queue.py (SQS); bọc boto3, ném lỗi riêng
  core/            config.py, auth.py (verify JWT), words.py (chuẩn hóa danh sách từ)
  db/              base.py, session.py
  models/          user, workspace, video, analysis_job, flagged_segment, censor_preset
  schemas/         Pydantic request/response
  jobs/cleanup.py  dọn dẹp hằng ngày
alembic/versions/  0001, 0002 (preset, censor_words, failure_reason), 0003 (language_code)
```

Quy tắc phân tầng:
- **Controller** (`app/api/v1`): đọc request, gọi đúng một hàm service, trả response. Không truy vấn DB trực tiếp. Hai ngoại lệ là kiểm tra danh tính: `get_current_user` (JWT) và `require_internal_token`.
- **Service** (`app/services`): kiểm tra quyền sở hữu, quy tắc nghiệp vụ, transaction. Không import FastAPI. Báo lỗi bằng `NotFoundError`, `ConflictError`, `LimitExceededError`, `InvalidInputError`, `UpstreamError`; `app/api/errors.py` đổi sang mã HTTP.
- **Integration** (`app/integrations`): nơi duy nhất gọi boto3. Ném `StorageError` hoặc `QueueError`, service quyết định thông báo cho user.

Models là cấu trúc bảng (SQLAlchemy). Schemas là hợp đồng request/response của API (Pydantic). Hai thứ tách riêng để không lộ cấu trúc DB ra API.

Auth:
1. Tải JWKS của User Pool, cache trong memory.
2. Verify chữ ký RS256, hạn dùng và issuer của token trong header `Authorization: Bearer`.
3. Lấy `sub`, tìm hoặc tạo dòng `users` theo `cognito_sub`.

Endpoint hiện có (tiền tố `/api/v1`):

| Method | Path | Mô tả |
|---|---|---|
| GET | `/health` | Health check, không cần auth |
| POST | `/workspaces` | Tạo workspace (`hidden`), kiểm tra quota |
| GET | `/workspaces` | Danh sách, bỏ `archived` |
| GET | `/workspaces/{id}` | Chi tiết, chỉ của chủ sở hữu |
| DELETE | `/workspaces/{id}` | Soft delete (`archived`) |
| POST | `/videos/upload-url` | Kiểm tra, tạo bản ghi `pending`, trả presigned PUT |
| PATCH | `/videos/{id}/confirm` | `pending → uploaded`, workspace `hidden → active` |
| GET | `/videos/{id}` | Chi tiết video |
| GET | `/workspaces/{id}/videos` | Video của workspace, mới nhất trước. Frontend poll mỗi 3 giây khi có video `uploaded` hoặc `processing` |
| GET | `/videos/{id}/playback-url` | Presigned GET 15 phút để `<video>` đọc thẳng từ S3 private |
| GET, POST | `/workspaces/{id}/presets` | Danh sách, tạo preset (tối đa 50 mỗi workspace, tên không trùng) |
| PATCH, DELETE | `/workspaces/{id}/presets/{preset_id}` | Sửa, xóa preset |
| GET | `/videos/{id}/segments` | Đoạn bị cờ của lần phân tích hoàn tất gần nhất, theo thứ tự thời gian |
| POST | `/internal/jobs/{id}/status` | Chỉ cho Lambda. Header `X-Internal-Token` thay cho JWT. Nhận `running` hoặc `failed` |
| POST | `/internal/jobs/{id}/results` | Chỉ cho Lambda. Lưu segment và hoàn tất job trong cùng một transaction |

Quy tắc của endpoint nội bộ:
- `status`: chỉ cho phép `queued → running`, hoặc `failed` từ `queued`/`running`. Không nhận `completed`: job chỉ hoàn tất qua `results`, để segment và trạng thái luôn đi cùng nhau.
- `results`: job phải đang `running`. Video thành `flagged` nếu có ít nhất một segment, ngược lại `ready`. Gọi lại khi job đã `completed` thì trả 200 và không đổi gì, nên không bao giờ bị nhân đôi segment. Tối đa 20.000 segment mỗi lần.
- Gửi lại đúng trạng thái hiện tại trả 200 (không đổi gì). Chuyển trạng thái không hợp lệ trả 409. Khi `INTERNAL_API_TOKEN` chưa đặt, mọi lời gọi trả 401.

## 7. Data model

```mermaid
erDiagram
    USERS ||--o{ WORKSPACES : owns
    WORKSPACES ||--o{ VIDEOS : contains
    VIDEOS ||--o{ ANALYSIS_JOBS : has
    ANALYSIS_JOBS ||--o{ FLAGGED_SEGMENTS : produces
    VIDEOS ||--o{ FLAGGED_SEGMENTS : has
```

Trạng thái:

| Thực thể | Giá trị |
|---|---|
| `workspaces.status` | `hidden` (mới tạo, chưa có video), `active`, `archived` |
| `videos.status` | `pending`, `uploaded`, `processing`, `ready` (không có cờ), `flagged`, `failed` |
| `analysis_jobs.status` | `queued`, `running`, `completed`, `failed` |

`flagged_segments`: `start_time`, `end_time` (giây), `source` (hiện chỉ `transcribe`; giữ cột để sau này thêm nguồn khác), `violation_type`, `confidence` (0 đến 100), `raw_response` (JSONB để debug). Có cả `video_id` và `job_id` để truy vấn theo video mà không cần join qua job.

`analysis_jobs` tách khỏi `videos` vì một video có thể phân tích lại nhiều lần.

Khóa S3: `videos/{workspace_id}/{video_id}/{filename}`. Backend quyết định khóa trước, lưu vào DB, rồi mới ký URL.

## 8. Upload flow

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as FastAPI
    participant D as PostgreSQL
    participant S as S3
    B->>A: POST /videos/upload-url (workspace_id, filename, type, size)
    A->>A: Kiểm tra JWT, quyền sở hữu, loại file, dung lượng
    A->>D: INSERT video (pending, s3_key)
    A->>S: Ký presigned PUT (15 phút)
    A-->>B: video_id, upload_url
    B->>S: PUT file (XHR, có progress)
    B->>A: PATCH /videos/{id}/confirm
    A->>S: HEAD object, kiểm tra tồn tại và dung lượng
    A->>D: video=uploaded, tạo analysis_job=queued
    A->>A: gửi SQS
    A-->>B: video
```

Quy tắc:
- Loại file cho phép: `video/mp4`, `video/quicktime`. Tối đa 2 GB.
- Bucket luôn private. Truy cập chỉ qua presigned URL.
- Bucket cần CORS cho `PUT` từ origin của frontend (`http://localhost:5173` và domain Amplify khi deploy).
- Presigned URL ký cả `Content-Type`. Browser phải gửi đúng giá trị đã ký.

## 9. Pipeline xử lý

### 9.1 Kích hoạt

`confirm` thực hiện theo thứ tự:

1. Kiểm tra quyền sở hữu video.
2. `HEAD` object trên S3. File phải tồn tại và dung lượng khớp `file_size_bytes`.
3. Một transaction: `video = uploaded`, tạo `analysis_job = queued`. Commit.
4. Gửi tin nhắn SQS. Nếu lỗi, trả 502 và để user thử lại.

Gửi SQS sau commit để worker không nhận tin khi DB chưa có job. Giai đoạn sau thêm job quét các `analysis_job` ở `queued` quá lâu.

Tin nhắn chỉ chứa định danh:

```json
{
  "job_id": "uuid",
  "video_id": "uuid",
  "bucket": "beep-the-clip-videos",
  "s3_key": "videos/{workspace_id}/{video_id}/{filename}"
}
```

### 9.2 Hàng đợi

- SQS standard queue, giao ít nhất một lần, nên **worker phải idempotent**. Trước khi chạy, kiểm tra job chưa ở `running` hoặc `completed`. Nếu không, bạn trả tiền Transcribe hai lần cho một video.
- DLQ với `maxReceiveCount = 5` (docs AWS khuyên ít nhất 5 để Pipe bị throttle không đẩy nhầm tin tốt vào DLQ). CloudWatch alarm khi DLQ có tin.
- DLQ không tự cập nhật DB. Cần một cơ chế đánh dấu job `failed` khi tin vào DLQ (Lambda nhỏ đọc DLQ, hoặc job quét job treo).
- EventBridge Pipe: poll SQS, khởi động state machine, xóa tin khi `StartExecution` thành công. Pipe chỉ là ống nối, không đọc hay xử lý video. Với Standard workflow, Pipe chỉ gọi bất đồng bộ, nên tin bị xóa ngay khi execution bắt đầu, không phải khi xử lý xong. Retry và DLQ của SQS chỉ bảo vệ bước khởi động. Lỗi trong lúc xử lý phải xử lý bằng `Retry` và `Catch` trong state machine (mục 9.3). Cần kiểm tra lại điểm này trên docs EventBridge Pipes khi dựng CDK.
- Transcribe tự đọc video từ S3 qua địa chỉ truyền vào, bằng quyền của role state machine. Video không đi qua backend, Pipe hay Lambda.

### 9.3 State machine (Standard)

```
ParseMessage → MarkRunning (job=running, video=processing)
  → StartTranscription (tên job beep-{job_id}, LanguageCode = message.language_code,
                        ghi kết quả vào s3://<bucket>/transcripts/{job_id}.json)
      ConflictException (job đã được bắt đầu trước đó) → vào thẳng vòng chờ
  → vòng chờ: Wait 20s → GetTranscription → Choice
      COMPLETED → AnalyzeTranscript (Lambda): đọc transcript từ S3, detect,
                  POST /internal/jobs/{id}/results → job=completed, video=flagged hoặc ready
      FAILED    → MarkFailed (error_message = FailureReason của Transcribe)
      còn lại   → đếm vòng, tối đa 150 vòng (50 phút) rồi MarkFailed (TranscriptionTimedOut)
  Lỗi ở bất kỳ bước nào → MarkFailed → job=failed, video=failed
  State machine tự dừng sau 60 phút.
```

Transcript được giữ trong bucket ở `transcripts/`. Khi user sửa preset, có thể chạy lại phần detect trên transcript cũ mà không phải trả tiền Transcribe lần nữa (chưa làm). Transcribe đọc video và ghi transcript bằng quyền của role state machine: `s3:GetObject`, `s3:ListBucket` trên `videos/*`, và `s3:PutObject` trên `transcripts/*`. `StartTranscriptionJob` và `GetTranscriptionJob` không có resource type trong IAM, nên quyền Transcribe là `Resource: "*"`.

Mỗi `Task` cần `Retry` cho lỗi tạm thời (throttling, lỗi dịch vụ) và `Catch` dẫn tới state `MarkFailed`. Đây là lớp chịu lỗi chính của pipeline, vì SQS không retry khi execution đã bắt đầu.

Transcribe chạy bất đồng bộ nên cần vòng lặp Wait/Get/Choice. Cần giới hạn số vòng để tránh lặp vô hạn.

### 9.4 Lambda detect

Code: `beep-the-clip-infra/lambda/analyze_transcript/` (`handler.py`, `backend.py`, thư mục `detection/`). Chỉ dùng thư viện chuẩn, cộng boto3 có sẵn trong runtime Lambda để đọc S3. Unit test ở `test/lambda/`. Lambda đọc transcript từ S3 thay vì nhận qua state machine, vì transcript của video dài vượt giới hạn 256 KB của Step Functions.

- `parse_transcribe_output`: lấy các từ (`pronunciation`) kèm `start_time`, `end_time`, confidence từ kết quả Transcribe, bỏ dấu câu.
- `get_detector(language_code)`: chọn bộ detect theo ngôn ngữ của job. Chỉ đăng ký `en-US`; `vi-VN` trả `UnsupportedLanguageError`.
- `EnglishWordListDetector`: so khớp nguyên từ, không phân biệt hoa thường, bỏ dấu câu ở hai đầu từ, khớp cụm trên các từ liên tiếp, ưu tiên mục dài nhất, không stemming. Confidence của đoạn là confidence thấp nhất của các từ, nhân 100.
- Từ bị Transcribe tự che (từ nhạy cảm về chủng tộc) được đánh cờ `masked_by_transcribe`. Giả định: từ bị che hiện là dấu `*`. **Chưa kiểm chứng**, cần xem transcript thật.
- `VietnameseDetector` là placeholder (`NotImplementedError`), ghi sẵn các lưu ý: giữ dấu khi so, âm tiết, teencode, video trộn ngôn ngữ, độ chính xác chưa biết.

### 9.5 Quyền

Mỗi thành phần một role, quyền tối thiểu:
- Backend (ECS task role): `sqs:SendMessage` trên một queue, `s3:PutObject` và `s3:GetObject` trên `videos/*`.
- Pipe: đọc SQS, `states:StartExecution`.
- State machine: Transcribe, `s3:GetObject`, `lambda:InvokeFunction`.
- Local dev dùng access key của IAM user `beep-the-clip-backend` trong `.env.docker`. Khi deploy lên ECS, xóa các biến `AWS_*` và dùng task role.

## 10. Bảo mật

- Secret (access key, `.env*`) không commit và không dán vào chat hay log. Đã có trong `.gitignore`.
- Mọi endpoint (trừ `/health`) cần JWT hợp lệ. Mọi truy vấn lọc theo `owner_id` của user hiện tại.
- Bucket private, block public access, truy cập qua presigned URL ngắn hạn.
- CORS backend chỉ cho `FRONTEND_ORIGIN`. Thêm domain Amplify khi deploy.
- Deploy cần HTTPS cho API (ALB + domain + chứng chỉ ACM), vì trang HTTPS không gọi được API HTTP.

## 11. Môi trường local

```powershell
# Backend + DB (cần Docker Desktop đang chạy)
cd beep-the-clip-backend
docker compose up -d
docker exec beep-the-clip-api python -m alembic upgrade head
# Swagger: http://localhost:8000/docs

# Đổi .env.docker thì phải tạo lại container
docker compose up -d --force-recreate api

# Frontend
cd beep-the-clip-frontend
npm run dev    # http://localhost:5173
```

Ghi chú:
- Dùng Python 3.12. Python 3.14 chưa có wheel cho `pydantic-core`.
- `psycopg` không có extra `[binary]` trên máy host vì Application Control chặn DLL. Chạy backend và migration trong Docker.
- Truy vấn DB: `docker exec -it beep-the-clip-db psql -U beep -d beeptheclip`, hoặc TablePlus/DBeaver tới `localhost:5432`.

## 11a. Preset, snapshot từ cấm và dọn dẹp hằng ngày

**Preset:** bảng `censor_presets` (`workspace_id` có `ON DELETE CASCADE`, tên duy nhất trong workspace, `words` là JSONB). Mỗi mục có thể là từ hoặc cụm từ. Backend chuẩn hóa: NFC, chữ thường, gộp khoảng trắng, bỏ trùng (tối đa 500 mục, mỗi mục 100 ký tự).

**Upload:** popup cho chọn nhiều preset và gõ thêm từ riêng cho video. `confirm` nhận `preset_ids` và `extra_words`, gộp lại, rồi **chụp** vào `analysis_jobs.censor_words`. Sửa hoặc xóa preset sau đó không đổi kết quả của video cũ. Tin nhắn SQS mang theo `censor_words`. Frontend nhớ preset đã chọn lần trước trong `localStorage` (`beep:lastPresets:{workspaceId}`).

**Timestamp kết quả:** lưu ở `flagged_segments` (có sẵn từ migration 0001, nối với `job_id` và `video_id`). Phase 2d có thể thêm cột lưu từ khớp được.

**Workspace UI:** cột trái là danh sách video và nút Add video, Presets. Bên phải là video đang chọn (player, trạng thái phân tích). Video đang chọn lưu ở `localStorage` (`beep:selectedVideo:{workspaceId}`).

**Dọn dẹp hằng ngày** (`app/jobs/cleanup.py`, service `cleanup` trong `docker-compose.yml`, 23:59 `America/Chicago`):

| Đối tượng | Điều kiện | Hành động |
|---|---|---|
| Job `running` | quá 1 giờ | `failed`, `failure_reason = stuck_running`, video sang `failed` |
| Job `queued` | quá 1 giờ | `failed`, `failure_reason = stuck_queued`, video sang `failed` |
| Video `pending` | quá 24 giờ | Xóa object S3 rồi xóa dòng. Nếu xóa S3 lỗi thì giữ dòng |
| Workspace `hidden` không có video | quá 24 giờ | Xóa (preset bị xóa theo) |

Job `failed` được giữ lại để xem lý do. Job lỗi trong pipeline có `failure_reason = pipeline_error`. Các ngưỡng là biến môi trường `CLEANUP_*` trong `app/core/config.py`. Chạy tay: `python -m app.jobs.cleanup --once --dry-run`. Xóa object S3 cần quyền `s3:DeleteObject` trên `videos/*`.

## 11b. Hạ tầng AWS (CDK) và tunnel khi dev

Thư mục `beep-the-clip-infra` (CDK TypeScript, region `us-east-2`). Stack `BeepTheClipInfra` tạo: queue SQS và DLQ, alarm DLQ, EventBridge Pipe, state machine Standard, Lambda `update_job_status` (Python, chỉ dùng thư viện chuẩn).

Luồng: `SQS → Pipe → state machine → Transcribe → Lambda → backend`. Chi tiết state machine ở mục 9.3. Hai Lambda: `UpdateJobStatusFn` (báo `running`/`failed`) và `AnalyzeTranscriptFn` (detect, gửi kết quả). Cả hai báo lỗi tạm thời (mạng, 5xx) bằng `TransientBackendError`, và state machine retry 3 lần. Lỗi 4xx dùng `PermanentBackendError`, không retry. Stack nhận thêm `videoBucketName` (mặc định `beep-the-clip-videos`, đổi bằng biến `VIDEO_BUCKET_NAME`).

Lambda không gọi được `localhost`, nên backend local mở ra bằng tunnel HTTPS. Lambda gửi token chia sẻ trong header `X-Internal-Token`. Hạ tầng từ chối URL không phải `https://` và token ngắn hơn 32 ký tự.

Lần đầu:
1. Xóa hai queue tạo tay (`beep-the-clip-analysis` và `beep-the-clip-analysis-dlq`) trong SQS Console, rồi chờ khoảng 60 giây (SQS không cho tạo lại cùng tên ngay). CDK tạo lại với cùng tên nên `SQS_QUEUE_URL` và policy IAM của backend giữ nguyên.
2. `aws login` (session hiện tại hết hạn). Tài khoản dùng để deploy cần quyền tạo IAM role, Lambda, SQS, Step Functions, Pipes, CloudWatch. Không dùng key của user `beep-the-clip-backend`.
3. `npx cdk bootstrap aws://<account-id>/us-east-2` (một lần cho mỗi account và region).
4. Mở tunnel: `cloudflared tunnel --url http://localhost:8000` rồi lấy URL `https://...trycloudflare.com`.
5. Trong `beep-the-clip-infra`: `.\deploy.ps1 -BackendUrl <url>`. Script đọc `INTERNAL_API_TOKEN` từ `beep-the-clip-backend\.env.docker`, `cdk deploy` sẽ hỏi xác nhận trước khi tạo tài nguyên IAM.

Mỗi lần tunnel đổi URL (quick tunnel đổi mỗi lần chạy), chạy lại `deploy.ps1` với URL mới.

Kiểm tra: upload một clip, mở Step Functions Console và xem execution. Trong DB, job đi `queued → running → completed` và video thành `ready`. Nếu `ParseMessage` lỗi, xem input thật của execution trong console (cấu trúc `body` có thể khác giả định).

Lưu ý bảo mật (chỉ chấp nhận cho dev):
- Tunnel mở **toàn bộ** backend ra internet. Endpoint nội bộ chỉ được bảo vệ bằng token. Chỉ bật tunnel khi test.
- Token nằm trong template CloudFormation và biến môi trường của Lambda, ai có quyền đọc Lambda đều thấy. Khi backend lên AWS, đổi sang gọi nội bộ trong VPC và dùng Secrets Manager.
- Dọn dẹp: `npx cdk destroy` xóa toàn bộ stack.

## 12. Lộ trình

| Phase | Nội dung | Trạng thái |
|---|---|---|
| 0 | Auth, workspace, upload cơ bản | Xong, chờ kiểm thử upload trên S3 |
| 1 + 3 | Liệt kê video, presigned GET, player, polling 3 giây, preset, snapshot từ cấm, cron dọn dẹp | Xong. Migration 0002, 0003 đã chạy, endpoint đã test bằng TestClient. Giao diện chưa test trên trình duyệt |
| — | Tách service layer và integration layer ở backend | Xong, hành vi endpoint không đổi |
| 2a | SQS, DLQ (tạo tay trên console, sẽ do CDK quản lý ở 2c), alarm DLQ chưa có | Xong phần queue |
| 2b | `confirm` gửi SQS, kiểm tra tin trong SQS Console | Xong |
| 2c | CDK: queue + DLQ + alarm + Pipe + state machine (chỉ đổi trạng thái job) + Lambda gọi backend qua tunnel | Xong. Đã deploy (stack `BeepTheClipInfra`) và test end-to-end: upload → job `completed`, video `ready` trong khoảng 13 giây |
| 2d | Transcribe (en-US) trong state machine, Lambda detect, ghi `flagged_segments`, hiện segment trên UI | Đã deploy (stack `UPDATE_COMPLETE`). Migration 0004 đã chạy, endpoint `results` và `segments` đã test. Chưa test end-to-end với video thật |
| 3 | Frontend poll trạng thái, timeline marker theo segment | Chưa |
| 4 | Bản Edited (beep/cắt), cleanup workspace `hidden`, deploy, tier | Chưa |

Mỗi bước kiểm tra được độc lập trước khi sang bước sau.

### Quyết định còn mở

1. **Lambda gửi segment về backend**: qua endpoint nội bộ (giống endpoint trạng thái) hay ghi JSON vào S3 rồi để backend đọc. Nghiêng về endpoint nội bộ, đã có sẵn cơ chế token.
2. **Tiếng Việt**: Transcribe `vi-VN` (user chọn ngôn ngữ, chạy thêm job cho video trộn) hay model khác (Whisper, PhoWhisper). Đề xuất thử nghiệm trên 3 đến 5 clip thật trước khi chọn.
3. **Giới hạn độ dài video theo tier**, để chặn chi phí Transcribe.

## 13. Known issues

Các lỗi hoặc điểm yếu đã biết trong code hiện tại:

1. `videos.file_size_bytes` là `Integer` (32-bit), tối đa 2.147.483.647 byte. File đúng 2 GiB (2.147.483.648 byte) vượt giới hạn này. Đổi sang `BigInteger` bằng một migration.
2. Job có thể kẹt ở `queued` hoặc `running` (gửi SQS lỗi, tunnel tắt). Cron hằng ngày đánh dấu chúng `failed`, nhưng tới 23:59 mới chạy, nên UI có thể hiện "Queued" hoặc "Analyzing" tới gần một ngày.
3. Nút "New upload" ở sidebar điều hướng tới `/workspace/new`. `WorkspacePage` gọi API với id `new` và nhận lỗi 422. Cần mở dialog đặt tên như trên Dashboard.
4. Đăng nhập với tài khoản chưa xác nhận chuyển sang `/confirm` chỉ với email, trong khi `ConfirmPage` cần cả `username` và sẽ đẩy về `/register`.
5. Sidebar dùng `MOCK_USER` cố định. Cần lấy từ Cognito (`fetchUserAttributes`) hoặc từ backend.
6. Backend dùng `jwt.decode(..., audience=COGNITO_CLIENT_ID)` trên access token. Access token của Cognito dùng claim `client_id`, không có `aud`. Cần kiểm tra lại, và nên tự kiểm tra `token_use == "access"` và `client_id`.
7. Video mới dùng tên file đã chuẩn hóa trong khóa S3 (chỉ chữ, số, `.`, `_`, `-`). Video upload trước thay đổi này vẫn giữ khóa cũ, có thể chứa dấu cách. Chưa kiểm chứng Transcribe có nhận khóa có dấu cách không.
12. Từ bị Transcribe tự che được giả định hiện ra dưới dạng `***`. Chưa kiểm chứng trên transcript thật.
13. Transcript trong `transcripts/` không bao giờ bị xóa. Cron dọn dẹp chưa xử lý, và bucket chưa có lifecycle rule.
8. Link "Settings" ở sidebar chưa có route. Mọi đường dẫn không khớp chuyển về `/dashboard`.
9. Mật khẩu người dùng DB local (`beep/beep`) chỉ dùng cho dev. Không dùng cho môi trường thật.
10. Chưa có test tự động ở backend và frontend (chỉ có unit test cho detection và test CDK).
11. Lỗi ký presigned PUT ở `upload-url` giờ trả 502 (trước là 500, và không còn để lộ nội dung lỗi của AWS trong `detail`).

## 14. Chi phí (ước lượng, cần kiểm tra lại trên trang giá AWS)

- Cognito: 50.000 MAU miễn phí mỗi tháng.
- Dữ liệu vào AWS (upload) miễn phí. Dữ liệu ra internet (xem video) tính tiền. CloudFront phía trước S3 rẻ hơn S3 trực tiếp, nên cân nhắc khi cho user xem video.
- Transcribe batch tính theo giây, ví dụ trên trang giá là $0,006/phút (us-east-1; chưa đọc được bảng giá Ohio). Video 10 phút khoảng $0,06.
- NAT Gateway khoảng $32 mỗi tháng nếu chạy liên tục, chưa tính phí dữ liệu.
- RDS và ECS Fargate tốn tiền theo giờ khi chạy. Chỉ bật khi cần. Budget alert chỉ cảnh báo, không tự chặn chi tiêu.
- `cdk destroy` xóa toàn bộ stack khi muốn dừng chi phí.
