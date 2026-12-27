# AudioExtract Web-Only (Docker/OrbStack + Cloudflare) — Design Doc

## 1. Mục tiêu và Lý do (Intent & Why)

Chuyển đổi AudioExtract từ kiến trúc dual-target (Tauri desktop Rust + Express web) sang kiến trúc **Web-only** gọn nhẹ, tập trung vận hành ổn định trên **Docker (OrbStack)** và truy cập từ xa qua **Cloudflare Tunnel + Cloudflare Access**.

Trước đây, dự án giữ song song mã nguồn desktop và web nhưng giao diện thực tế đã được viết lại thành monolith trong `src/App.tsx`, để lại ~25% dead code (1,337 LOC), 7 dependencies thừa, 860 KB eval logs trong Git, và một số điểm nghẽn nghiêm trọng khi chạy sau Cloudflare (timeout 100s ở `/api/trim`, giới hạn body 100 MB ở `/api/upload`, thiếu timeout cho `yt-dlp`, thiếu auth/rate-limit, `Dockerfile` chạy root). Việc cắt bỏ hoàn toàn Tauri/Rust giúp giảm đáng kể chi phí bảo trì và tập trung nguồn lực vào độ ổn định cho luồng triển khai thực tế.

## 2. Goals, Non-Goals, Anti-Goals

### Goals
- **Tinh lược triệt để**:
  - Xóa hoàn toàn `src-tauri/`, các package `@tauri-apps/*`, `src/platform/tauri.ts`.
  - Xóa 1,337 LOC dead code: `src/components/Layout/*`, `AudioTrimmer.*`, `FormatPicker.*`, `VideoInfo.*`, `DownloadQueue.*` (kèm `DownloadQueue.test.tsx`), `DownloadProgress.*`, `src/utils/urlValidator.ts`, `src/hooks/useDownload.ts`, các export thừa trong `src/utils/constants.ts`.
  - Xóa dependencies thừa (`wavesurfer.js`, `uuid`, `@types/uuid`, `@tauri-apps/plugin-{fs,notification,opener,dialog,shell}`, `@tauri-apps/api`, `@tauri-apps/cli`).
  - Xóa 860 KB `.claude/skills/counterpoint-workspace/` và 3 file SVG scaffold (`public/tauri.svg`, `public/vite.svg`, `src/assets/react.svg`).
- **Đơn giản hóa và sửa lỗi Frontend**:
  - Bỏ tầng trừu tượng `src/platform/`; gộp `src/platform/{index,types,web,webExtras}.ts` thành 1 API client duy nhất `src/api/client.ts` dùng chung 1 hàm `request()`.
  - Tách `src/App.tsx` (840 LOC) thành các module rõ ràng: `ExtractWorkspace`, `PlaylistProgress`, `AudioPreviewPlayer`, `ExtractionOptions`. Chuyển inline styles sang CSS chuẩn.
  - Sửa toàn bộ bug đã audit:
    - `SettingsPanel.tsx`: gọi `i18n.changeLanguage()` khi đổi ngôn ngữ; bỏ toggle `autoUpdate` không còn tác dụng (do server tự cập nhật `yt-dlp` qua env `YTDLP_AUTO_UPDATE`).
    - `theme: 'system'`: resolve theo `window.matchMedia('(prefers-color-scheme: dark)')` và lắng nghe sự kiện `change`.
    - `App.tsx`: bỏ `activeTaskId` khỏi dependency array của `useEffect` subscribe SSE; tách mapping quality `64` kbps khỏi `128` kbps; dùng `crypto.randomUUID()` thay cho `Math.random()`; bỏ các nút preview stub (`Prev`, `Next`, `More`) và ô `End Time` disabled bị trùng.
    - Hợp nhất `formatBytes()` trong `DownloadHistory.tsx` về dùng `formatFileSize()` trong `src/utils/formatUtils.ts`.
    - Chuẩn hóa chuỗi UI qua `i18n` (`en.json` / `vi.json`), loại bỏ hardcoded EN/VI lẫn lộn.
    - `SendToMusik.tsx`: sửa ternary có 2 nhánh giống hệt ở `className`.
  - Library tab đồng bộ danh sách file thật từ `GET /api/files` kết hợp metadata từ `localStorage` (nếu có), để mở từ nhiều trình duyệt/thiết bị vẫn thấy đầy đủ file trên server. Khi bấm `Clear All`, gửi yêu cầu xóa file thật trên server.
- **Sửa tính năng Trim & Local File**:
  - Đọc `duration` thật cho local file bằng `ffprobe` trên server khi hoàn tất upload (fallback đọc metadata qua `<audio>`/`<video>` trên trình duyệt nếu cần).
  - Hỗ trợ trim thật cho cả local file lẫn URL download (dùng `--download-sections` của `yt-dlp` hoặc post-trim bằng `ffmpeg`).
  - Chuyển `POST /api/trim` sang **async job** trả về `202 Accepted` kèm `taskId`, phát tiến trình qua SSE và tra cứu qua `GET /api/tasks/:taskId` giống `/api/download` để không bao giờ bị lỗi Cloudflare 524 (>100s).
- **Hardening `server/index.mjs` cho Docker & Cloudflare**:
  - Bật `app.set('trust proxy', 1)` (`cloudflared` là proxy duy nhất đứng trước container).
  - Xác thực hoàn toàn qua **Cloudflare Access (Zero Trust)** ở tầng edge; Express chạy không auth trên mạng Docker nội bộ để tích hợp `Musik` gọi `GET /api/files` và `/api/files/*` trực tiếp không lỗi `401`.
  - Thêm basic in-memory rate-limit theo IP (`req.headers['cf-connecting-ip'] || req.ip`, cửa sổ trượt, phân biệt endpoint nặng `/api/info`, `/api/download`, `/api/trim`, `/api/upload/init`, `/api/upload/complete`).
  - Thêm timeout cho tiến trình `yt-dlp` download (mặc định 30 phút, cấu hình qua `DOWNLOAD_TIMEOUT_MS`), tự kill tiến trình treo và giải phóng slot `MAX_PARALLEL_DOWNLOADS`.
  - Chuyển upload sang `Musik` (`POST /api/musik/import`) sang streaming thay vì `fsp.readFile()` đọc toàn bộ file vào RAM.
  - Xóa hẳn `POST /api/upload` cũ; đổi sang **chunked upload** duy nhất (mặc định 8 MB/chunk) kèm bước hoàn tất **async `202`** để vượt giới hạn 100 MB request body và 100s timeout của Cloudflare Free/Pro.
- **Docker, OrbStack & CI**:
  - Cập nhật `Dockerfile`: chạy container bằng non-root user `node`; lưu binary `yt-dlp` tự cập nhật trong `$AUDIOEXTRACT_DATA_DIR/bin/yt-dlp` (copy từ `/usr/local/bin/yt-dlp` khi khởi động nếu chưa có hoặc cũ hơn) để auto-update không bị lỗi quyền ghi. Cài sẵn `ffprobe` (đi kèm gói `ffmpeg` trên Debian bookworm).
  - Thêm `docker-compose.yml`: mount volume `./data:/data`, bind cổng host `127.0.0.1:3000:3000` (tránh expose API không auth ra LAN, `cloudflared` gọi nội bộ `http://audioextract:3000`), khai báo external/shared network cho `Musik` (cấu hình qua `MUSIK_NETWORK`, mặc định `musik`), healthcheck, và profile `tunnel` cho sidecar `cloudflared`.
  - Thêm `.env.example` ghi rõ các biến môi trường (`PORT`, `AUDIOEXTRACT_DATA_DIR`, `MAX_PARALLEL_DOWNLOADS`, `KEEP_DAYS`, `MAX_UPLOAD_MB`, `DOWNLOAD_TIMEOUT_MS`, `YTDLP_AUTO_UPDATE`, `MUSIK_URL`, `MUSIK_NETWORK`, `CLOUDFLARE_TUNNEL_TOKEN`).
  - Cập nhật `.github/workflows/build.yml`: bỏ job Windows Tauri, giữ/thêm `npm test`, `node --test`, `npm run build`, và kiểm tra `docker build`.
  - Cập nhật `README.md` phản ánh đúng kiến trúc Web-only, cách chạy bằng OrbStack/Docker Compose và Cloudflare Tunnel + Cloudflare Access.
- **Kiểm thử thực tế**:
  - Vitest cho active store và UI components (`downloadStore`, `settingsStore`, `ExtractionOptions`, `SettingsPanel`).
  - `node --test` cho `server/index.mjs` (validation, path traversal `inside()`, chunked upload init/chunk/async complete, async download/trim lifecycle kèm `quality`, rate limit key, rename/delete).

### Non-Goals
- Không duy trì bản desktop Tauri hay trình cài đặt Windows/macOS/Linux.
- Không xây dựng hệ thống user accounts, đăng ký/đăng nhập OAuth nội bộ (sử dụng Cloudflare Access ở tầng edge).
- Không khôi phục trình cắt waveform `wavesurfer.js` (dùng input `startTime`/`endTime` kết hợp thẻ `<audio>` preview nhẹ).

### Anti-Goals
- Không để bất kỳ HTTP request nào xử lý đồng bộ quá 100s (tránh lỗi Cloudflare 524).
- Không giữ lại dead component, dead dependency hoặc nhánh code `backend.kind === 'tauri'`.
- Không phá vỡ hợp đồng API tích hợp `Musik` hiện có (`GET /api/files`, `GET /api/musik/playlists`, `POST /api/musik/import`).

## 3. Ràng buộc kỹ thuật (Constraints)
- **Môi trường chạy**: Docker trên **OrbStack** (macOS Apple Silicon ARM64 hoặc Intel AMD64). Image nền `node:22-bookworm-slim` hỗ trợ multi-arch; `yt-dlp` dùng bản python zipapp độc lập kiến trúc.
- **Cloudflare edge**:
  - Timeout phản hồi origin: **100 giây** (Free/Pro).
  - Giới hạn request body upload: **100 MB** (Free/Pro).
  - SSE (`/api/events`): cần header `x-accel-buffering: no` và ping keep-alive (hiện 25s, giữ nguyên hoặc giảm xuống 20s nếu cần).
  - TLS terminated tại Cloudflare; `cloudflared` là proxy duy nhất đứng trước container qua HTTP nội bộ.
- **Tích hợp Musik**: Người dùng có dùng `Musik` cùng môi trường Docker; kết nối qua external/shared network cấu hình bằng `MUSIK_NETWORK` và `MUSIK_URL`.

## 4. Approaches Considered

| Phương án | Mô tả | Đánh đổi | Quyết định |
|---|---|---|---|
| **Approach A: Web-only + Docker/OrbStack + Cloudflare** | Xóa hẳn `src-tauri/`, gộp `src/platform/` thành `src/api/client.ts`, dọn dead code, hardening `server/index.mjs` cho Cloudflare (async trim, async chunked upload, timeout, rate-limit), tối ưu `Dockerfile` non-root + `docker-compose.yml`. | Bỏ bản desktop Tauri và installer Windows/macOS. Đổi lại repo gọn hơn ~50%, CI nhanh, chỉ bảo trì 1 backend Node. | **Đã chọn** (người dùng xác nhận) |
| **Approach B: Giữ song song Tauri desktop + Web Docker** | Giữ `src-tauri/` và `src/platform/`, chỉ dọn dead code và sửa bug song song trên cả Rust (`download.rs`, `trim.rs`) lẫn Node (`server/index.mjs`). | Tốn công bảo trì 2 backend, giữ CI Windows, giữ các nhánh `if (backend.kind === 'web')`. Không cần thiết vì mục tiêu chỉ chạy Docker + Cloudflare. | Loại |

## 5. Thiết kế chi tiết & Các quyết định đã chốt (Design Details & Calls Made)

Các điểm về **auth** (chỉ Cloudflare Access, không `API_TOKEN`), **Musik** (có sử dụng qua Docker network), và **proxy** (`cloudflared` duy nhất) đã được người dùng xác nhận. Các mục gắn *(call)* là quyết định kỹ thuật do người viết doc chốt để người dùng kiểm tra khi duyệt:

1. **Chunked-only Upload (8 MB/chunk) + Async Complete (`202`)** *(call)*:
   - Xóa hẳn endpoint `POST /api/upload` cũ để chỉ bảo trì 1 luồng upload duy nhất (file nhỏ = 1 chunk).
   - Do Cloudflare giới hạn body 100 MB và timeout 100s (với file tối đa `MAX_UPLOAD_MB = 2048` MB trên VirtioFS), frontend chia file thành từng chunk 8 MB:
     - `POST /api/upload/init` `{ name, size, totalChunks }` -> `201 { uploadId, chunkSize }` (kiểm tra tổng dung lượng <= `MAX_UPLOAD_MB`).
     - `PUT /api/upload/chunk/:uploadId/:index` (raw binary 8 MB) -> `204`.
     - `POST /api/upload/complete/:uploadId` -> `202 { taskId }` (dùng chung hàng đợi task). Background worker ghép chunk theo stream, chạy `ffprobe` lấy `duration`, xóa thư mục tạm chunk, rồi phát SSE `upload-finished` (`{ taskId, success, path, name, size, duration, error }`) và lưu vào `results` cho polling fallback `GET /api/tasks/:taskId`.
   - Housekeeping tự dọn thư mục chunk dở dang quá 24 giờ.

2. **Thống nhất Async Job cho `/api/trim` + Tôn trọng `quality`** *(call)*:
   - Dùng chung `queue`, `running`, `known`, `results` và giới hạn `MAX_PARALLEL_DOWNLOADS` với `/api/download`.
   - `POST /api/trim` nhận `{ taskId, inputPath, outputPath, startTime, endTime, quality }`, trả về `202 { taskId, queued }`.
   - Logic `ffmpeg`:
     - Nếu `sameContainer` là `true` **và** (định dạng lossless `flac`/`wav` hoặc `quality === 'copy'`), dùng `-c:a copy` (nhanh, giữ nguyên stream).
     - Với định dạng lossy (`mp3`, `m4a`, `opus`, `aac`), luôn truyền `-vn -b:a <quality>` (ví dụ `64k`, `128k`, `192k`, `320k`) để khớp với thanh chọn Quality / Estimated Size trên UI và cắt chính xác khung hình.
   - Khi `ffmpeg` chạy xong, phát SSE `download-finished` (`{ taskId, success, outputPath, fileSize, error }`) và lưu vào `results` để polling fallback (`GET /api/tasks/:taskId`) hoạt động giống hệt download.
   - Frontend gửi `taskId` do `crypto.randomUUID()` tạo ra; bỏ logic "complete immediately" cũ ở `App.tsx`.

3. **Trim cho URL Download** *(call)*:
   - Nếu người dùng tắt `Use full track` và nhập `startTime`/`endTime` hợp lệ (`endTime > startTime`), backend truyền `--download-sections "*<start>-<end>"` kèm `--force-keyframes-at-cuts` cho `yt-dlp`.
   - Với `playlistItems` (>1 item), ẩn/vô hiệu hóa Trim Audio (chỉ áp dụng cho 1 video hoặc 1 file local) vì start/end không hợp lý cho cả playlist.
   - Chọn truyền bitrate tường minh `'64K'`, `'128K'`, `'192K'`, `'320K'` cho `yt-dlp --audio-quality` để khớp với hiển thị trên UI (tách `64` kbps khỏi `128` kbps).

4. **Tầng bảo mật: Cloudflare Access duy nhất + Docker network binding** *(đã chốt với người dùng)*:
   - Cloudflare Access (Zero Trust) là lớp xác thực duy nhất ở edge cho mọi traffic từ ngoài vào qua `cloudflared`.
   - Express **không** dùng `API_TOKEN` hay cookie auth riêng, giữ nguyên nội bộ không auth để `Musik` đọc `GET /api/files` và tải `/api/files/*` không lỗi `401`.
   - Trong `docker-compose.yml`, cổng host bind **`127.0.0.1:3000:3000`** (truy cập được từ máy Mac OrbStack, không expose thẳng API không auth ra LAN), còn `cloudflared` gọi nội bộ `http://audioextract:3000`.
   - Container tham gia external/shared Docker network (`${MUSIK_NETWORK:-musik}`) để kết nối với `Musik` qua `MUSIK_URL`.
   - `cloudflared` là proxy duy nhất: đặt `app.set('trust proxy', 1)`.

5. **Non-root Container & Writable `yt-dlp`** *(call)*:
   - `Dockerfile` chuyển sang `USER node`, tạo và `chown node:node` cho `/data`.
   - Khi khởi động server, copy `/usr/local/bin/yt-dlp` vào `$AUDIOEXTRACT_DATA_DIR/bin/yt-dlp` nếu chưa tồn tại; `YTDLP` trỏ vào đường dẫn này để `yt-dlp -U` cập nhật được mà không cần quyền root (có thể override bằng env `YTDLP_BIN`).
   - Trên bind mount `./data:/data` trên OrbStack, Docker/OrbStack xử lý UID mapping tốt; tài liệu README sẽ ghi rõ lệnh `mkdir -p data` nếu cần.

6. **Đồng bộ Library với Server (`GET /api/files`)** *(call)*:
   - Tab Library gọi `GET /api/files` khi mở tab (và sau khi task hoàn tất / rename / delete).
   - Hợp nhất theo `path` với thông tin bổ sung từ `localStorage` (nếu có, như URL gốc). File đã bị xóa trên server (hoặc hết hạn `KEEP_DAYS`) tự biến mất khỏi danh sách.
   - `Clear All` gọi endpoint mới `DELETE /api/files` để xóa sạch `OUT_DIR` (trừ các thư mục đang trong `running`) trong 1 request.

7. **Giữ tích hợp `Musik` dạng optional/mặc định qua env** *(call)*:
   - Giữ nguyên các endpoint `GET /api/files`, `GET /api/musik/playlists`, `POST /api/musik/import` và component `SendToMusik.tsx`.
   - Đổi `POST /api/musik/import` sang stream file (`fs.openAsBlob` của Node 22) thay vì `fsp.readFile()` để không ngốn RAM với file audio lớn.
   - Khi không đặt `MUSIK_URL`, UI tự ẩn hoàn toàn `SendToMusik`.

8. **Streamline `src/api/client.ts` & Modular UI** *(call)*:
   - Xóa `src/platform/` sau khi chuyển toàn bộ hàm sang `src/api/client.ts`.
   - Tách `src/App.tsx` thành:
     - `src/components/ExtractWorkspace.tsx` (điều phối màn hình chính Extract)
     - `src/components/PlaylistProgress.tsx` (hiển thị tiến trình batch + retry)
     - `src/components/AudioPreviewPlayer.tsx` (player preview `<audio>` đã bỏ các nút stub)
     - `src/components/ExtractionOptions.tsx` (format, quality, trim, nút Extract)
   - `SettingsPanel.tsx`: bỏ `Output Directory` (thay bằng ghi chú cố định lưu trên server theo `KEEP_DAYS`), bỏ `autoUpdate`, giữ `defaultFormat`, `defaultQuality`, `theme`, `language`, `concurrentDownloads`, `maxRetries`, và `CookiesSettings`.

9. **Rate limiting** *(call)*:
   - In-memory sliding window theo IP (`req.headers['cf-connecting-ip'] || req.ip`, nhờ `cloudflared` là proxy duy nhất và `trust proxy = 1`) — không thêm dependency nặng:
     - Nhóm nặng (`/api/info`, `/api/download`, `/api/trim`, `/api/upload/init`, `/api/upload/complete`): mặc định 30 req / phút (cấu hình được qua `RATE_LIMIT_HEAVY`).
     - Nhóm upload chunk (`/api/upload/chunk/*`): 600 req / phút (cho phép file lớn upload nhanh).
     - Nhóm đọc/khác: 120 req / phút.

## 6. Những gì để lại cho Builder (What's Left to the Builder)
- Tên CSS class cụ thể và tổ chức stylesheet khi tách `App.tsx` và bỏ inline styles.
- Chi tiết retry/backoff khi 1 chunk upload bị lỗi mạng tạm thời trên frontend.
- Chi tiết kịch bản test cụ thể trong Vitest (`src/**/*.test.ts(x)`) và `node --test` (`server/*.test.mjs`).
- Refactor nội bộ `server/index.mjs` (có thể giữ 1 file hoặc tách nhỏ helper nếu quá dài, miễn giữ contract API rõ ràng và dễ test).
- Thiết lập exact `docker-compose.yml` YAML formatting và profile name `tunnel`.
