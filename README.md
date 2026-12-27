# AudioExtract

Web app for extracting and trimming audio from YouTube, Facebook, TikTok URLs or uploaded media files. Built with React 19 + Vite, backed by an Express 5 server driving `yt-dlp` and `ffmpeg`/`ffprobe`, designed to run on **Docker (OrbStack)** behind **Cloudflare Tunnel + Cloudflare Access**.

## Features

- Extract audio (`MP3`, `FLAC`, `WAV`, `M4A`, `Opus`) from video URLs and playlists with bounded concurrency and retry passes
- Upload local video/audio files via 8 MB **chunked uploads** with async server assembly and `ffprobe` duration detection (bypasses Cloudflare's 100 MB body and 100s timeout limits)
- Trim both URL downloads (`--download-sections`) and local files (async `/api/trim` honoring selected quality bitrate; stream-copy fast path for same-container lossless formats)
- Live progress over SSE with polling fallback, inline audio preview player, server-synced Library (`GET /api/files`), rename, download, and bulk clear (`DELETE /api/files`)
- Optional `cookies.txt` upload for YouTube bot/login walls and optional **Add to Musik** integration over a shared Docker network
- Vietnamese and English UI (`i18next`), dark / light / system theme

## Run on Docker (OrbStack)

1. Copy env file and create the shared external network (skip `network create` if Musik already created it):

   ```bash
   cp .env.example .env
   mkdir -p data
   docker network create musik || true
   ```

2. Start AudioExtract (bound to `127.0.0.1:3000` only):

   ```bash
   docker compose up -d --build
   ```

3. Expose remotely with Cloudflare Tunnel (optional sidecar):

   - In **Cloudflare Zero Trust > Networks > Tunnels**, create a tunnel and point a public hostname (e.g. `audio.example.com`) to `http://audioextract:3000`.
   - Protect that hostname with **Cloudflare Access** (Email OTP / Google SSO / etc.). Express runs unauthenticated internally so **Musik** can access `GET /api/files` directly on the Docker network.
   - Put the tunnel token in `.env` as `CLOUDFLARE_TUNNEL_TOKEN` and start:

     ```bash
     docker compose --profile tunnel up -d
     ```

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Host port bound to `127.0.0.1` |
| `AUDIOEXTRACT_DATA_DIR` | `/data` | Persistent storage for outputs, uploads, `cookies.txt`, and writable `bin/yt-dlp` |
| `MAX_PARALLEL_DOWNLOADS` | `2` | Max concurrent `yt-dlp` / `ffmpeg` / upload-assembly jobs |
| `KEEP_DAYS` | `7` | Days to retain extracted output files |
| `MAX_UPLOAD_MB` | `2048` | Max uploaded file size (MB) across chunks |
| `DOWNLOAD_TIMEOUT_MS` | `1800000` | Kill timeout for hung `yt-dlp` / `ffmpeg` jobs (ms) |
| `YTDLP_AUTO_UPDATE` | `1` | Set `0` to disable daily `yt-dlp -U` |
| `RATE_LIMIT_HEAVY` | `30` | Requests/min per IP (`CF-Connecting-IP` fallback `req.ip`) on heavy routes |
| `MUSIK_NETWORK` | `musik` | External Docker network name shared with Musik |
| `MUSIK_URL` | *(empty)* | Base URL of Musik server on Docker network; hides Musik UI when unset |
| `CLOUDFLARE_TUNNEL_TOKEN` | *(empty)* | Required only when starting `--profile tunnel` |

## Local Development

```bash
npm install
npm --prefix server install
node server/index.mjs   # terminal 1 (API on :3000)
npm run dev             # terminal 2 (Vite proxy /api -> :3000)
```

## Testing & Build

```bash
npm test            # Frontend unit tests (Vitest)
npm run test:server # Backend API tests (node --test)
npm run test:all    # Both frontend and backend tests
npm run build       # TypeScript check + Vite production build
```

## License

MIT — see [LICENSE](LICENSE).
