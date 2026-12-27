# Multi-stage Web build of AudioExtract: React UI + Express server (yt-dlp/ffmpeg/ffprobe).
# Runs as non-root `node`; yt-dlp is copied into /data/bin/yt-dlp at startup so `-U` works cleanly.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build

FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg python3 ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* \
 && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
 && chmod +x /usr/local/bin/yt-dlp \
 && yt-dlp --version \
 && ffprobe -version | head -n 1

WORKDIR /app
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev
COPY server ./server
COPY --from=build /app/dist ./dist
RUN mkdir -p /data && chown -R node:node /data /app

ENV PORT=3000 \
    AUDIOEXTRACT_DATA_DIR=/data \
    NODE_ENV=production
VOLUME ["/data"]
EXPOSE 3000
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD curl -fsS http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "server/index.mjs"]
