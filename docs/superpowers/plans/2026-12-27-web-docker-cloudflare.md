# AudioExtract Web-Only (Docker/OrbStack + Cloudflare) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Convert AudioExtract from a dual Tauri+Web codebase into a clean, hardened Web-only app running smoothly on Docker (OrbStack) behind Cloudflare Tunnel + Cloudflare Access.

**Architecture:** Remove `src-tauri/` and all unused desktop/refactor leftovers, collapse `src/platform/` into a single `src/api/client.ts` backed by a modular React UI, and harden `server/index.mjs` with chunked-only async uploads, async `/api/trim` honoring quality, `yt-dlp` download timeouts and section trimming, streaming Musik import, and CF-aware rate limiting. Package as a non-root multi-arch Docker image with `docker-compose.yml` binding `127.0.0.1:3000:3000`, external `musik` network, and an optional `tunnel` profile for `cloudflared`.

**Tech Stack:** React 19, TypeScript 5.8, Vite 7, Zustand 5, i18next, Express 5, Node.js 22 (`node --test`), Vitest, Docker (`node:22-bookworm-slim`), `yt-dlp`, `ffmpeg`/`ffprobe`, `cloudflared`.

**Spec:** [docs/superpowers/specs/2026-12-27-web-docker-cloudflare-design.md](../specs/2026-12-27-web-docker-cloudflare-design.md)

## Global Constraints

- No synchronous HTTP request may exceed Cloudflare's 100s timeout (both `/api/trim` and `/api/upload/complete/:uploadId` must return `202 Accepted` and complete asynchronously via SSE + `/api/tasks/:taskId` polling).
- All file uploads use chunked 8 MB chunks (`POST /api/upload/init`, `PUT /api/upload/chunk/:uploadId/:index`, `POST /api/upload/complete/:uploadId`); legacy `POST /api/upload` is removed.
- Authentication is handled exclusively by Cloudflare Access at the edge; Express runs unauthenticated internally so Musik can access `GET /api/files` and `/api/files/*`.
- Host port binds `127.0.0.1:3000:3000`; `cloudflared` is the sole proxy hop (`app.set('trust proxy', 1)`).
- Container runs as non-root `USER node`; `yt-dlp` copies to `$AUDIOEXTRACT_DATA_DIR/bin/yt-dlp` on startup if missing so auto-update works without root.
- Preserve Musik API contract (`GET /api/files`, `GET /api/musik/playlists`, `POST /api/musik/import`).
- No dead components, no unused dependencies, no `backend.kind === 'tauri'` branches.
- All code and docs on branch `feat/web-docker-cloudflare`; do not push to remote.

## Review Focus

1. **Path traversal on chunked upload / rename / delete / trim**: `uploadId` and `index` parameters must be validated strictly (`/^[\w-]{1,64}$/` and integer bounds `0 <= index < totalChunks`), and relative paths must pass `inside()`.
2. **Hung or slow `yt-dlp`/`ffmpeg` processes**: `DOWNLOAD_TIMEOUT_MS` must kill the child process with `SIGKILL`, remove it from `running`/`known`, emit `download-finished` (`success: false`), and pump the next queued job so `MAX_PARALLEL_DOWNLOADS` slots never leak.
3. **Concurrent `DELETE /api/files` during active task**: Folders whose name is in `running` must be skipped so active downloads/trims are not corrupted.
4. **Partial or out-of-order upload chunks**: `POST /api/upload/complete/:uploadId` must reject missing chunks with `400` instead of concatenating corrupted files or hanging.
5. **Cloudflare rate-limit IP spoofing / missing header**: Rate limiter must prefer `CF-Connecting-IP` (first trimmed string) and fall back to `req.ip` when running locally on OrbStack without Cloudflare.

---

### Task 1: Prune Tauri, Dead Code, Unused Dependencies & Repo Bloat

**Files:**
- Delete: `src-tauri/`, `.claude/skills/counterpoint-workspace/`, `public/tauri.svg`, `public/vite.svg`, `src/assets/react.svg`
- Delete: `src/components/Layout/*`, `src/components/AudioTrimmer.*`, `src/components/FormatPicker.*`, `src/components/VideoInfo.*`, `src/components/DownloadQueue.*`, `src/components/DownloadProgress.*`, `src/utils/urlValidator.ts`, `src/hooks/useDownload.ts`
- Modify: `package.json`, `vite.config.ts`, `src/utils/constants.ts`, `src/types/index.ts`

**Interfaces:**
- Produces:
  - `AppSettings`, `DownloadAudioParams`, `TrimAudioParams`, `ServerFile`, `UploadedFile` in `src/types/index.ts`
  - `SUPPORTED_FORMATS`, `QUALITY_OPTIONS`, `DEFAULT_SETTINGS` in `src/utils/constants.ts`
  - npm scripts: `test`, `test:server`, `test:all`, `build`

- [ ] **Step 1:** Remove `src-tauri/`, `.claude/skills/counterpoint-workspace/`, scaffold SVGs, dead components, `urlValidator.ts`, and `useDownload.ts`.
- [ ] **Step 2:** Update `package.json` (drop `@tauri-apps/*`, `wavesurfer.js`, `uuid`, `@types/uuid`, `"tauri"` script; add `test:server` and `test:all`), `vite.config.ts` (drop Tauri-specific options), `src/utils/constants.ts`, and `src/types/index.ts`.
- [ ] **Step 3:** Run `npm install` and `npm --prefix server install`.
- [ ] **Step 4:** Commit: `chore: remove Tauri desktop, dead components, unused deps and eval bloat`.

---

### Task 2: Harden & Refactor `server/index.mjs` (TDD)

**Files:**
- Modify: `server/index.mjs`
- Create: `server/index.test.mjs`

**Interfaces:**
- Produces:
  - `export function inside(root, rel): string`
  - `export function createApp(opts?): { app, close }`
  - Routes: `GET /api/health`, `GET /api/status`, `GET /api/events`, `GET /api/info`, `POST /api/download`, `POST /api/trim`, `POST /api/cancel`, `GET /api/tasks/:taskId`, `POST /api/upload/init`, `PUT /api/upload/chunk/:uploadId/:index`, `POST /api/upload/complete/:uploadId`, `GET /api/files`, `GET /api/files/{*rel}`, `POST /api/files/rename`, `DELETE /api/files/{*rel}`, `DELETE /api/files`, `GET/POST/DELETE /api/cookies`, `GET /api/musik/playlists`, `POST /api/musik/import`.

- [ ] **Step 1:** Write failing tests in `server/index.test.mjs` covering `inside()`, rate limiter (`CF-Connecting-IP` -> `429`), chunked upload lifecycle (incl. missing chunk `400`, legacy `POST /api/upload` `404`, oversize `413`), async `POST /api/trim` (`-b:a 192k` for lossy, `-c:a copy` for lossless same-container), `POST /api/download` (`--download-sections` + timeout kill), and `DELETE /api/files` (skipping active dirs).
- [ ] **Step 2:** Run `npm run test:server` — verify RED.
- [ ] **Step 3:** Implement hardened `server/index.mjs` (`trust proxy = 1`, sliding-window rate limiter, writable `yt-dlp` bootstrap in `<dataDir>/bin/yt-dlp`, chunked-only async upload + `ffprobe` duration, async trim honoring `quality`, `yt-dlp` section trim + `DOWNLOAD_TIMEOUT_MS`, `DELETE /api/files`, `fs.openAsBlob` Musik import, chunk housekeeping).
- [ ] **Step 4:** Run `npm run test:server` — verify GREEN.
- [ ] **Step 5:** Commit: `feat(server): harden Express API for Docker/Cloudflare (chunked upload, async trim, timeouts, rate-limit)`.

---

### Task 3: Unified Web API Client (`src/api/client.ts`) & Store Updates (TDD)

**Files:**
- Delete: `src/platform/`, `src/hooks/useSettings.ts`
- Create: `src/api/client.ts`, `src/api/client.test.ts`
- Modify: `src/store/settingsStore.ts`, `src/store/downloadStore.ts`
- Create: `src/store/settingsStore.test.ts`, `src/store/downloadStore.test.ts`

**Interfaces:**
- Produces:
  - `api` object and `ApiEvents`, `DownloadFinished`, `UploadFinished`, `CookiesStatus`, `ServerStatus`, `MusikPlaylist` types in `src/api/client.ts`
  - `useSettingsStore` (syncs `i18n.changeLanguage` on `updateSettings` and rehydration)
  - `useDownloadStore.syncServerFiles(files: ServerFile[])`

- [ ] **Step 1:** Write failing tests in `settingsStore.test.ts`, `downloadStore.test.ts`, and `client.test.ts`.
- [ ] **Step 2:** Run `npm test` — verify RED.
- [ ] **Step 3:** Delete `src/platform/` and `src/hooks/useSettings.ts`; implement `src/api/client.ts`, updated `settingsStore.ts`, and `downloadStore.ts`.
- [ ] **Step 4:** Run `npm test` — verify GREEN.
- [ ] **Step 5:** Commit: `refactor(client): unify web API client with chunked upload and server-synced stores`.

---

### Task 4: Modularize `App.tsx` & Fix All Frontend Bugs (TDD)

**Files:**
- Create: `src/components/ExtractionOptions.tsx`, `src/components/AudioPreviewPlayer.tsx`, `src/components/PlaylistProgress.tsx`, `src/components/ExtractWorkspace.tsx`
- Create: `src/components/ExtractionOptions.test.tsx`, `src/components/SettingsPanel.test.tsx`
- Modify: `src/App.tsx`, `src/App.css`, `src/components/URLInput.tsx`, `src/components/DownloadHistory.tsx`, `src/components/SettingsPanel.tsx`, `src/components/CookiesSettings.tsx`, `src/components/SendToMusik.tsx`, `src/i18n/en.json`, `src/i18n/vi.json`

- [ ] **Step 1:** Write failing tests in `ExtractionOptions.test.tsx` and `SettingsPanel.test.tsx`.
- [ ] **Step 2:** Run `npm test` — verify RED.
- [ ] **Step 3:** Implement extracted components, refactor `App.tsx` (single `api.subscribe` with `[]` deps, `prefers-color-scheme` system theme resolution with listener), migrate inline styles to `src/App.css`, update existing components to use `api` / `formatFileSize` / `crypto.randomUUID()` / `i18n`.
- [ ] **Step 4:** Run `npm test && npm run build` — verify GREEN and clean build.
- [ ] **Step 5:** Commit: `refactor(ui): modularize App, fix i18n/theme/trim/quality bugs and sync library with server`.

---

### Task 5: Docker, OrbStack, Cloudflare Compose, CI & Docs

**Files:**
- Modify: `Dockerfile`, `.dockerignore`, `.github/workflows/build.yml`, `README.md`
- Create: `docker-compose.yml`, `.env.example`

- [ ] **Step 1:** Update `Dockerfile` (`USER node`, `chown -R node:node /data /app`), create `docker-compose.yml` (`127.0.0.1:${PORT:-3000}:3000`, `./data:/data`, external `musik` network, `tunnel` profile `cloudflared`), create `.env.example`, update `.dockerignore`.
- [ ] **Step 2:** Update `.github/workflows/build.yml` (Ubuntu-only: `npm ci`, `npm --prefix server ci`, `npm run test:all`, `npm run build`, `docker build`).
- [ ] **Step 3:** Update `README.md` with Web-only OrbStack/Docker Compose + Cloudflare Tunnel & Access setup and env var reference.
- [ ] **Step 4:** Verify `npm run test:all && npm run build` and validate `docker compose config` if available.
- [ ] **Step 5:** Commit: `chore(infra): add non-root Dockerfile, OrbStack/Cloudflare docker-compose, CI and docs`.

---

### Task 6: Final Whole-Branch Review & Verification

- [ ] **Step 1:** Run full test & build suite: `npm run test:all && npm run build`.
- [ ] **Step 2:** Dispatch fresh `research` reviewer over `git diff main..HEAD` against the spec.
- [ ] **Step 3:** Fix any Critical/Important findings using TDD (RED->GREEN), re-run `npm run test:all && npm run build`, and commit.
- [ ] **Step 4:** Confirm clean `git status` and report summary + `<!-- GOAL_COMPLETE -->`.
