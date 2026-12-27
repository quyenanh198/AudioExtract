// AudioExtract web backend: yt-dlp + ffmpeg behind an Express 5 API.
// Hardened for Docker (OrbStack) and Cloudflare Tunnel + Access:
// - chunked-only uploads with async completion (avoids 100 MB body & 100s 524 limits)
// - async /api/trim & /api/download with timeouts and shared concurrency queue
// - streaming Musik import (fs.openAsBlob) and CF-aware sliding-window rate limiter
import express from 'express';
import multer from 'multer';
import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CHUNK_SIZE = 8 * 1024 * 1024;
const DEFAULT_DIST_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const FORMATS = new Set(['mp3', 'm4a', 'wav', 'flac', 'opus', 'aac', 'ogg', 'vorbis', 'best']);
const LOSSLESS_FORMATS = new Set(['flac', 'wav']);
const AUDIO_TYPES = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  flac: 'audio/flac',
  opus: 'audio/ogg',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  webm: 'audio/webm',
  mka: 'audio/x-matroska',
};
const TASK_ID_RE = /^[\w-]{1,64}$/;
const BITRATE_RE = /^(\d{2,3})[kK]?$/;
const PROGRESS_RE = /\[download\]\s+(\d+\.?\d*)%\s+of\s+~?\s*([\d.]+\w+)\s+at\s+([\d.]+\w+\/s)\s+ETA\s+(\d+:\d+)/;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const run = (cmd, args, opts = {}) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
  });

/** Resolve a client-supplied relative path inside `root`, refusing traversal. */
export const inside = (root, rel) => {
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new HttpError(400, 'Invalid path');
  return abs;
};

const safeName = (name) => (name || 'audio').replace(/[\\/\0]/g, '_').replace(/^\.+/, '_').slice(0, 200);

const parseProgressLine = (line) => {
  const m = PROGRESS_RE.exec(line);
  return m ? { percent: parseFloat(m[1]) || 0, speed: m[3], eta: m[4] } : null;
};

const normalizeBitrate = (raw) => {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const s = String(raw).trim();
  const m = BITRATE_RE.exec(s);
  return m ? `${m[1]}k` : null;
};

/** Ensure yt-dlp lives in a writable directory under non-root USER node so `-U` works. */
const resolveYtDlpBin = (dataDir, explicitBin) => {
  if (explicitBin) return explicitBin;
  const systemBin = '/usr/local/bin/yt-dlp';
  const writableBin = path.join(dataDir, 'bin', 'yt-dlp');
  try {
    const hasSystem = fs.existsSync(systemBin);
    const hasWritable = fs.existsSync(writableBin);
    if (hasWritable) {
      if (hasSystem && fs.statSync(systemBin).mtimeMs > fs.statSync(writableBin).mtimeMs) {
        fs.copyFileSync(systemBin, writableBin);
        fs.chmodSync(writableBin, 0o755);
      }
      return writableBin;
    }
    if (hasSystem) {
      fs.mkdirSync(path.dirname(writableBin), { recursive: true });
      fs.copyFileSync(systemBin, writableBin);
      fs.chmodSync(writableBin, 0o755);
      return writableBin;
    }
  } catch {
    /* fall back to PATH / system bin */
  }
  return fs.existsSync(systemBin) ? systemBin : 'yt-dlp';
};

const killProcessTree = (child) => {
  if (!child) return;
  if (process.platform !== 'win32' && child.pid) {
    try {
      process.kill(-child.pid, 'SIGKILL');
      return;
    } catch {
      /* fall through to direct kill */
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    /* already exited */
  }
};

export function createApp(opts = {}) {
  const dataDir = path.resolve(opts.dataDir ?? process.env.AUDIOEXTRACT_DATA_DIR ?? './data');
  const outDir = path.join(dataDir, 'out');
  const inDir = path.join(dataDir, 'in');
  const chunksDir = path.join(inDir, 'chunks');
  const distDir = path.resolve(opts.distDir ?? DEFAULT_DIST_DIR);
  const ytdlp = resolveYtDlpBin(dataDir, opts.ytdlpBin ?? process.env.YTDLP_BIN);
  const ffmpeg = opts.ffmpegBin ?? process.env.FFMPEG_BIN ?? 'ffmpeg';
  const ffprobe = opts.ffprobeBin ?? process.env.FFPROBE_BIN ?? 'ffprobe';
  const maxParallel = Number(opts.maxParallel ?? process.env.MAX_PARALLEL_DOWNLOADS ?? 2);
  const keepDays = Number(opts.keepDays ?? process.env.KEEP_DAYS ?? 7);
  const maxUploadMb = Number(opts.maxUploadMb ?? process.env.MAX_UPLOAD_MB ?? 2048);
  const maxUploadBytes = maxUploadMb * 1024 * 1024;
  const infoTimeoutMs = Number(opts.infoTimeoutMs ?? process.env.INFO_TIMEOUT_MS ?? 85_000);
  const downloadTimeoutMs = Number(opts.downloadTimeoutMs ?? process.env.DOWNLOAD_TIMEOUT_MS ?? 30 * 60_000);
  const rateLimitHeavy = Number(opts.rateLimitHeavy ?? process.env.RATE_LIMIT_HEAVY ?? 30);
  const rateLimitDownload = Number(opts.rateLimitDownload ?? process.env.RATE_LIMIT_DOWNLOAD ?? 120);
  const cookiesFile = path.join(dataDir, 'cookies.txt');
  const musikUrl = String(opts.musikUrl ?? process.env.MUSIK_URL ?? '').replace(/\/$/, '');
  const autoUpdate = opts.autoUpdate ?? process.env.YTDLP_AUTO_UPDATE !== '0';

  for (const dir of [outDir, inDir, chunksDir]) fs.mkdirSync(dir, { recursive: true });

  const app = express();
  app.disable('x-powered-by');
  // cloudflared is the sole proxy hop in front of Express.
  app.set('trust proxy', 1);
  app.use(express.json());

  const cookieArgs = () => (fs.existsSync(cookiesFile) ? ['--cookies', cookiesFile] : []);

  /** Turn yt-dlp's stderr into one line the UI can act on. */
  const explain = (stderr, fallback) => {
    const text = String(stderr || '').trim();
    if (/Sign in to confirm you.re not a bot|confirm your age|This video is age-restricted/i.test(text)) {
      return fs.existsSync(cookiesFile)
        ? 'YouTube is asking for a login and the uploaded cookies were rejected — export a fresh cookies.txt (Settings) from a logged-in browser.'
        : 'YouTube is asking for a login ("confirm you\'re not a bot"). Upload a cookies.txt in Settings, then retry.';
    }
    if (/Private video|Video unavailable|has been removed/i.test(text)) {
      return 'Video unavailable (private, removed or region-locked).';
    }
    const last = text.split('\n').filter((l) => /error/i.test(l)).pop() || text.split('\n').pop();
    return (last || fallback || 'yt-dlp failed').replace(/^ERROR:\s*/i, '');
  };

  // ---------- sliding-window rate limiter (keyed on CF-Connecting-IP || req.ip) ----------
  const rateBuckets = new Map(); // `${group}:${ip}` -> number[] (timestamps)
  const WINDOW_MS = 60_000;

  const clientIp = (req) => {
    const cf = req.headers['cf-connecting-ip'];
    if (typeof cf === 'string' && cf.trim()) return cf.trim().split(',')[0].trim();
    return req.ip || req.socket?.remoteAddress || 'unknown';
  };

  const rateLimitGroup = (req) => {
    const p = req.path;
    if (p === '/api/health') return null;
    if (p.startsWith('/api/upload/chunk/')) return { group: 'chunk', max: 600 };
    if (p === '/api/download') return { group: 'download', max: rateLimitDownload };
    if (
      p === '/api/info' ||
      p === '/api/trim' ||
      p === '/api/upload/init' ||
      p.startsWith('/api/upload/complete/')
    ) {
      return { group: 'heavy', max: rateLimitHeavy };
    }
    if (p.startsWith('/api/')) return { group: 'default', max: 120 };
    return null;
  };

  app.use((req, _res, next) => {
    const spec = rateLimitGroup(req);
    if (!spec) return next();
    const now = Date.now();
    const key = `${spec.group}:${clientIp(req)}`;
    const recent = (rateBuckets.get(key) || []).filter((ts) => now - ts < WINDOW_MS);
    if (recent.length >= spec.max) {
      return next(new HttpError(429, 'Too many requests, please slow down'));
    }
    recent.push(now);
    rateBuckets.set(key, recent);
    next();
  });

  // ---------- server-sent events ----------
  const clients = new Set();
  const clientPings = new Set();
  const emit = (event, payload) => {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of clients) {
      if (res.writableEnded || res.destroyed) {
        clients.delete(res);
        continue;
      }
      try {
        res.write(chunk);
      } catch {
        clients.delete(res);
      }
    }
  };

  app.get('/api/events', (req, res) => {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(': hi\n\n');
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
    clientPings.add(ping);
    req.on('close', () => {
      clearInterval(ping);
      clientPings.delete(ping);
      clients.delete(res);
    });
  });

  // ---------- video info ----------
  app.get('/api/info', async (req, res, next) => {
    const ac = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) ac.abort();
    };
    req.on('close', onClose);
    try {
      const url = String(req.query.url || '').trim();
      if (!/^https?:\/\//i.test(url)) throw new HttpError(400, 'A http(s) URL is required');
      let stdout;
      try {
        ({ stdout } = await run(
          ytdlp,
          ['-j', '--flat-playlist', '--no-warnings', ...cookieArgs(), url],
          { timeout: infoTimeoutMs, signal: ac.signal },
        ));
      } catch (err) {
        if (ac.signal.aborted && res.writableEnded) return;
        throw new HttpError(502, explain(err.stderr, err.message));
      }
      const videos = [];
      for (const line of stdout.split('\n')) {
        const t = line.trim();
        if (!t.startsWith('{')) continue;
        try {
          const v = JSON.parse(t);
          videos.push({
            id: String(v.id ?? ''),
            title: v.title ?? 'Unknown',
            duration: typeof v.duration === 'number' ? v.duration : 0,
            thumbnailUrl: v.thumbnail ?? undefined,
            uploader: v.uploader ?? v.channel ?? 'Unknown',
            platform: v.extractor ?? 'Unknown',
            originalUrl: v.webpage_url ?? v.url ?? undefined,
          });
        } catch {
          /* skip non-json lines */
        }
      }
      if (videos.length === 0) throw new HttpError(502, 'yt-dlp returned no video info');
      res.json(videos);
    } catch (err) {
      if (!res.writableEnded) next(err);
    } finally {
      req.off('close', onClose);
    }
  });

  // ---------- shared async job queue (downloads, trims, upload assembly) ----------
  const running = new Map(); // taskId -> { kill: () => void }
  const queue = []; // pending jobs
  const known = new Set(); // taskIds accepted (cancelled if removed)
  const results = new Map(); // taskId -> { at, event }
  const completingUploads = new Set(); // uploadIds already queued/running assembly

  const remember = (eventName, event) => {
    results.set(event.taskId, { at: Date.now(), event });
    emit(eventName, event);
  };

  const finishedFileIn = async (dir) => {
    const names = (await fsp.readdir(dir)).filter((n) => !n.startsWith('.') && !/\.(part|ytdl|temp)$/i.test(n));
    if (names.length === 0) return null;
    const stats = await Promise.all(names.map(async (n) => ({ n, s: await fsp.stat(path.join(dir, n)) })));
    stats.sort((a, b) => b.s.mtimeMs - a.s.mtimeMs);
    return stats[0];
  };

  const enqueueJob = (job) => {
    known.add(job.taskId);
    results.delete(job.taskId);
    queue.push(job);
    pump();
    return running.has(job.taskId) ? 0 : queue.length;
  };

  const pump = () => {
    while (running.size < maxParallel && queue.length) {
      const job = queue.shift();
      if (!known.has(job.taskId)) continue;
      if (job.kind === 'download') startDownloadJob(job);
      else if (job.kind === 'trim') startTrimJob(job);
      else if (job.kind === 'upload-complete') void startUploadCompleteJob(job);
    }
  };

  const startDownloadJob = ({ taskId, url, format, quality, startTime, endTime }) => {
    const dir = path.join(outDir, taskId);
    fs.mkdirSync(dir, { recursive: true });
    const args = [
      '--newline',
      '--no-playlist',
      '--no-warnings',
      ...cookieArgs(),
      '--extract-audio',
      '--audio-format',
      format,
      '--audio-quality',
      quality,
      ...(path.isAbsolute(ffmpeg) ? ['--ffmpeg-location', ffmpeg] : []),
    ];
    if (endTime !== undefined && startTime !== undefined && endTime > startTime) {
      args.push('--download-sections', `*${startTime}-${endTime}`, '--force-keyframes-at-cuts');
    }
    args.push('-o', path.join(dir, '%(title).150s.%(ext)s'), url);

    const child = spawn(ytdlp, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, downloadTimeoutMs);
    timer.unref?.();

    running.set(taskId, { kill: () => killProcessTree(child) });
    let errorMsg = '';
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        const progress = parseProgressLine(line);
        if (progress) emit('download-progress', { taskId, progress });
        if (/\[ExtractAudio\]/.test(line)) {
          emit('download-progress', { taskId, progress: { percent: 100, speed: '', eta: '0:00' } });
        }
      }
    });
    child.stderr.on('data', (d) => {
      const s = d.toString();
      if (/error/i.test(s)) errorMsg += s;
    });
    child.on('error', (err) => {
      errorMsg += err.message;
    });
    child.on('close', async (code) => {
      clearTimeout(timer);
      running.delete(taskId);
      const cancelled = !known.has(taskId);
      known.delete(taskId);
      if (cancelled) {
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      } else if (timedOut) {
        const error = `yt-dlp timed out after ${Math.round(downloadTimeoutMs / 1000)}s`;
        emit('download-error', { taskId, error });
        remember('download-finished', { taskId, success: false, error });
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      } else if (code !== 0) {
        const error = explain(errorMsg, `yt-dlp exited with code ${code}`);
        emit('download-error', { taskId, error });
        remember('download-finished', { taskId, success: false, error });
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      } else {
        const file = await finishedFileIn(dir).catch(() => null);
        if (!file) {
          remember('download-finished', { taskId, success: false, error: 'No output file produced' });
        } else {
          remember('download-finished', { taskId, success: true, outputPath: `${taskId}/${file.n}`, fileSize: file.s.size });
        }
      }
      pump();
    });
  };

  const startTrimJob = ({ taskId, input, outName, ext, startTime, endTime, quality }) => {
    const dir = path.join(outDir, taskId);
    fs.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, outName);
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', input];
    if (startTime > 0) args.push('-ss', String(startTime));
    if (endTime > startTime) args.push('-to', String(endTime));

    const sameContainer = path.extname(input).slice(1).toLowerCase() === ext;
    const shouldCopy = sameContainer && (LOSSLESS_FORMATS.has(ext) || quality === 'copy');
    if (shouldCopy) {
      args.push('-vn', '-c:a', 'copy');
    } else {
      args.push('-vn');
      if (!LOSSLESS_FORMATS.has(ext)) {
        const bitrate = normalizeBitrate(quality);
        if (bitrate) args.push('-b:a', bitrate);
      }
    }
    args.push(out);

    const child = spawn(ffmpeg, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      detached: process.platform !== 'win32',
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, downloadTimeoutMs);
    timer.unref?.();

    running.set(taskId, { kill: () => killProcessTree(child) });
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('error', (err) => {
      stderr += err.message;
    });
    child.on('close', async (code) => {
      clearTimeout(timer);
      running.delete(taskId);
      const cancelled = !known.has(taskId);
      known.delete(taskId);
      if (cancelled) {
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      } else if (timedOut) {
        const error = `ffmpeg timed out after ${Math.round(downloadTimeoutMs / 1000)}s`;
        emit('download-error', { taskId, error });
        remember('download-finished', { taskId, success: false, error });
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      } else if (code !== 0) {
        const msg = stderr.trim().split('\n').pop() || `ffmpeg exited with code ${code}`;
        const error = `ffmpeg trim failed: ${msg}`;
        emit('download-error', { taskId, error });
        remember('download-finished', { taskId, success: false, error });
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      } else {
        try {
          const stat = await fsp.stat(out);
          remember('download-finished', { taskId, success: true, outputPath: `${taskId}/${outName}`, fileSize: stat.size });
        } catch (err) {
          const error = `ffmpeg produced no output: ${err.message}`;
          remember('download-finished', { taskId, success: false, error });
        }
      }
      pump();
    });
  };

  const probeDuration = async (filePath) => {
    try {
      const { stdout } = await run(
        ffprobe,
        ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
        { timeout: 30_000 },
      );
      const val = parseFloat(stdout.trim());
      return Number.isFinite(val) && val > 0 ? val : 0;
    } catch {
      return 0;
    }
  };

  const startUploadCompleteJob = async ({ taskId, uploadId, chunkDir, meta }) => {
    let aborted = false;
    let activeRs = null;
    running.set(taskId, {
      kill: () => {
        aborted = true;
        activeRs?.destroy(new Error('Cancelled'));
      },
    });
    const destDir = path.join(inDir, uploadId);
    const destPath = path.join(destDir, meta.name);
    try {
      await fsp.mkdir(destDir, { recursive: true });
      const outStream = fs.createWriteStream(destPath);
      await new Promise((resolve, reject) => {
        const fail = (err) => {
          if (aborted) return;
          aborted = true;
          activeRs?.destroy();
          outStream.destroy();
          reject(err);
        };
        outStream.on('error', fail);
        outStream.on('open', async () => {
          try {
            let written = 0;
            for (let i = 0; i < meta.totalChunks; i++) {
              if (aborted) throw new Error('Cancelled');
              const partPath = path.join(chunkDir, `${i}.part`);
              await new Promise((resPipe, rejPipe) => {
                const rs = fs.createReadStream(partPath);
                activeRs = rs;
                rs.on('data', (chunk) => {
                  written += chunk.length;
                  if (written > maxUploadBytes) {
                    rs.destroy(new HttpError(413, `File exceeds ${maxUploadMb} MB limit`));
                  }
                });
                rs.on('error', rejPipe);
                rs.on('end', () => {
                  activeRs = null;
                  resPipe();
                });
                rs.pipe(outStream, { end: false });
              });
            }
            if (!aborted) outStream.end(resolve);
          } catch (err) {
            fail(err);
          }
        });
      });

      const stat = await fsp.stat(destPath);
      const duration = await probeDuration(destPath);
      await fsp.rm(chunkDir, { recursive: true, force: true }).catch(() => {});

      const rel = path.relative(inDir, destPath).split(path.sep).join('/');
      remember('upload-finished', { taskId, success: true, path: rel, name: meta.name, size: stat.size, duration });
    } catch (err) {
      await fsp.rm(destDir, { recursive: true, force: true }).catch(() => {});
      await fsp.rm(chunkDir, { recursive: true, force: true }).catch(() => {});
      remember('upload-finished', { taskId, success: false, error: err.message || 'Upload assembly failed' });
    } finally {
      completingUploads.delete(uploadId);
      running.delete(taskId);
      known.delete(taskId);
      pump();
    }
  };

  // ---------- download / trim / cancel routes ----------
  app.post('/api/download', (req, res, next) => {
    try {
      const { taskId, url, format, quality, startTime, endTime } = req.body ?? {};
      if (typeof taskId !== 'string' || !TASK_ID_RE.test(taskId)) throw new HttpError(400, '"taskId" is required');
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new HttpError(400, 'A http(s) "url" is required');
      const fmt = String(format || 'mp3').toLowerCase();
      if (!FORMATS.has(fmt)) throw new HttpError(400, `Unsupported format: ${fmt}`);
      const q = String(quality ?? '320K');
      if (!/^(\d{1,2}|\d{2,3}[kK]?)$/.test(q)) throw new HttpError(400, 'Invalid quality');
      if (known.has(taskId)) throw new HttpError(409, 'Task already exists');

      let s;
      let e;
      if (startTime !== undefined || endTime !== undefined) {
        s = Number(startTime ?? 0);
        e = Number(endTime ?? 0);
        if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || (e > 0 && e <= s)) {
          throw new HttpError(400, 'Invalid trim range');
        }
      }

      const queued = enqueueJob({ kind: 'download', taskId, url, format: fmt, quality: q, startTime: s, endTime: e });
      res.status(202).json({ taskId, queued });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/trim', (req, res, next) => {
    try {
      const { taskId, inputPath, outputPath, startTime, endTime, quality } = req.body ?? {};
      const id = typeof taskId === 'string' && TASK_ID_RE.test(taskId) ? taskId : randomUUID();
      if (known.has(id)) throw new HttpError(409, 'Task already exists');
      if (typeof inputPath !== 'string' || !inputPath) throw new HttpError(400, '"inputPath" is required');
      const input = inside(inDir, inputPath);
      if (!fs.existsSync(input)) throw new HttpError(404, 'Uploaded file not found (uploads expire after a day)');
      const outName = safeName(path.basename(String(outputPath || 'audio.mp3')));
      const ext = path.extname(outName).slice(1).toLowerCase();
      if (!ext) throw new HttpError(400, 'Output name needs an extension');
      const s = startTime === undefined || startTime === '' ? 0 : Number(startTime);
      const e = endTime === undefined || endTime === '' ? 0 : Number(endTime);
      if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || (e > 0 && e <= s)) {
        throw new HttpError(400, 'Invalid trim range');
      }

      const q = quality === 'copy' ? 'copy' : quality !== undefined ? String(quality) : undefined;
      if (q && q !== 'copy' && !normalizeBitrate(q)) throw new HttpError(400, 'Invalid quality');

      const queued = enqueueJob({ kind: 'trim', taskId: id, input, outName, ext, startTime: s, endTime: e, quality: q });
      res.status(202).json({ taskId: id, queued });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/tasks/:taskId', (req, res) => {
    const { taskId } = req.params;
    if (running.has(taskId)) return res.json({ status: 'running' });
    if (known.has(taskId)) return res.json({ status: 'queued' });
    const done = results.get(taskId);
    if (done) return res.json({ status: 'finished', event: done.event });
    res.json({ status: 'unknown' });
  });

  app.post('/api/cancel', (req, res, next) => {
    try {
      const { taskId } = req.body ?? {};
      if (typeof taskId !== 'string' || !known.has(taskId)) throw new HttpError(404, 'Task not found');
      known.delete(taskId);
      const handle = running.get(taskId);
      if (handle) handle.kill();
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  // ---------- chunked-only upload + async completion ----------
  app.post('/api/upload/init', async (req, res, next) => {
    try {
      const { name, size, totalChunks } = req.body ?? {};
      const cleanName = safeName(String(name || 'upload'));
      const totalSize = Number(size);
      const chunks = Number(totalChunks);
      if (!Number.isFinite(totalSize) || totalSize <= 0) throw new HttpError(400, 'Valid file "size" is required');
      if (totalSize > maxUploadBytes) throw new HttpError(413, `File exceeds ${maxUploadMb} MB limit`);
      const expectedChunks = Math.ceil(totalSize / CHUNK_SIZE);
      if (!Number.isInteger(chunks) || chunks !== expectedChunks) {
        throw new HttpError(400, 'Invalid "totalChunks"');
      }

      const uploadId = randomUUID();
      const chunkDir = inside(chunksDir, uploadId);
      await fsp.mkdir(chunkDir, { recursive: true });
      await fsp.writeFile(
        path.join(chunkDir, 'meta.json'),
        JSON.stringify({ name: cleanName, size: totalSize, totalChunks: chunks, createdAt: Date.now() }),
      );
      res.status(201).json({ uploadId, chunkSize: CHUNK_SIZE });
    } catch (err) {
      next(err);
    }
  });

  app.put(
    '/api/upload/chunk/:uploadId/:index',
    express.raw({ type: '*/*', limit: '9mb' }),
    async (req, res, next) => {
      try {
        const { uploadId, index } = req.params;
        if (!TASK_ID_RE.test(uploadId)) throw new HttpError(400, 'Invalid uploadId');
        const idx = Number(index);
        if (!Number.isInteger(idx) || idx < 0) throw new HttpError(400, 'Invalid chunk index');
        const chunkDir = inside(chunksDir, uploadId);
        const metaRaw = await fsp.readFile(path.join(chunkDir, 'meta.json'), 'utf8').catch(() => null);
        if (!metaRaw) throw new HttpError(404, 'Upload session not found');
        const meta = JSON.parse(metaRaw);
        if (idx >= meta.totalChunks) throw new HttpError(400, 'Chunk index out of range');
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'Empty chunk body');
        if (req.body.length > CHUNK_SIZE) throw new HttpError(413, 'Chunk exceeds maximum size');
        await fsp.writeFile(path.join(chunkDir, `${idx}.part`), req.body);
        res.status(204).end();
      } catch (err) {
        next(err);
      }
    },
  );

  app.post('/api/upload/complete/:uploadId', async (req, res, next) => {
    let claimed = false;
    const { uploadId } = req.params;
    try {
      if (!TASK_ID_RE.test(uploadId)) throw new HttpError(400, 'Invalid uploadId');
      if (completingUploads.has(uploadId)) throw new HttpError(409, 'Upload completion already in progress');
      completingUploads.add(uploadId);
      claimed = true;

      const chunkDir = inside(chunksDir, uploadId);
      const metaRaw = await fsp.readFile(path.join(chunkDir, 'meta.json'), 'utf8').catch(() => null);
      if (!metaRaw) throw new HttpError(404, 'Upload session not found');
      const meta = JSON.parse(metaRaw);

      for (let i = 0; i < meta.totalChunks; i++) {
        if (!fs.existsSync(path.join(chunkDir, `${i}.part`))) {
          throw new HttpError(400, `Missing chunk ${i}`);
        }
      }

      const taskId = randomUUID();
      enqueueJob({ kind: 'upload-complete', taskId, uploadId, chunkDir, meta });
      claimed = false; // ownership transferred to startUploadCompleteJob finally block
      res.status(202).json({ taskId });
    } catch (err) {
      if (claimed) completingUploads.delete(uploadId);
      next(err);
    }
  });

  // ---------- serving, renaming & deleting results ----------
  /** Every finished result on disk (newest first) — what Musik's "import from AudioExtract" lists. */
  app.get('/api/files', async (_req, res, next) => {
    try {
      const out = [];
      for (const dir of await fsp.readdir(outDir).catch(() => [])) {
        const abs = path.join(outDir, dir);
        const st = await fsp.stat(abs).catch(() => null);
        if (!st?.isDirectory() || running.has(dir)) continue;
        for (const name of await fsp.readdir(abs).catch(() => [])) {
          if (name.startsWith('.') || /\.(part|ytdl|temp)$/i.test(name)) continue;
          const fst = await fsp.stat(path.join(abs, name)).catch(() => null);
          if (!fst?.isFile()) continue;
          out.push({ path: `${dir}/${name}`, name, size: fst.size, updatedAt: fst.mtime.toISOString() });
        }
      }
      out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  /** Delete all finished task directories while skipping active running jobs. */
  app.delete('/api/files', async (_req, res, next) => {
    try {
      for (const dir of await fsp.readdir(outDir).catch(() => [])) {
        if (running.has(dir)) continue;
        await fsp.rm(path.join(outDir, dir), { recursive: true, force: true }).catch(() => {});
      }
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/files/{*rel}', (req, res, next) => {
    try {
      const rel = [].concat(req.params.rel ?? []).join('/');
      const abs = inside(outDir, rel);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new HttpError(404, 'File not found');
      if (req.query.download !== undefined) {
        res.setHeader('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(abs))}`);
      }
      res.sendFile(abs, { acceptRanges: true });
    } catch (err) {
      next(err);
    }
  });

  /** Rename a result in place: `{ path, name }` -> new name keeps the original extension. */
  app.post('/api/files/rename', async (req, res, next) => {
    try {
      const { path: rel, name } = req.body ?? {};
      if (typeof rel !== 'string' || !rel) throw new HttpError(400, '"path" is required');
      const abs = inside(outDir, rel);
      const taskDir = path.relative(outDir, abs).split(path.sep)[0];
      if (running.has(taskDir)) throw new HttpError(409, 'Task is still running');
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new HttpError(404, 'File not found');
      const ext = path.extname(abs);
      let base = safeName(String(name ?? '').trim());
      if (!base || base === '_') throw new HttpError(400, '"name" is required');
      if (path.extname(base).toLowerCase() === ext.toLowerCase()) base = base.slice(0, -ext.length);
      const nextPath = path.join(path.dirname(abs), `${base}${ext}`);
      if (nextPath !== abs && fs.existsSync(nextPath)) throw new HttpError(409, 'A file with that name already exists');
      if (nextPath !== abs) await fsp.rename(abs, nextPath);
      const newRel = path.relative(outDir, nextPath).split(path.sep).join('/');
      const dirId = newRel.split('/')[0];
      const r = results.get(dirId);
      if (r?.event?.outputPath === rel) r.event.outputPath = newRel;
      res.json({ path: newRel, name: path.basename(nextPath) });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/files/{*rel}', async (req, res, next) => {
    try {
      const rel = [].concat(req.params.rel ?? []).join('/');
      const abs = inside(outDir, rel);
      const dir = path.dirname(abs);
      if (dir === outDir) throw new HttpError(400, 'Invalid path');
      const taskDir = path.relative(outDir, abs).split(path.sep)[0];
      if (running.has(taskDir)) throw new HttpError(409, 'Task is still running');
      await fsp.rm(dir, { recursive: true, force: true });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  // ---------- cookies.txt for yt-dlp ----------
  const cookiesStatus = () => {
    try {
      const st = fs.statSync(cookiesFile);
      return { present: true, size: st.size, updatedAt: st.mtime.toISOString() };
    } catch {
      return { present: false };
    }
  };

  app.get('/api/cookies', (_req, res) => res.json(cookiesStatus()));

  app.post(
    '/api/cookies',
    multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 } }).single('file'),
    async (req, res, next) => {
      try {
        if (!req.file) throw new HttpError(400, 'No file uploaded');
        const text = req.file.buffer.toString('utf8');
        const looksRight = /^# (Netscape )?HTTP Cookie File/m.test(text) || text.split('\n').some((l) => l.split('\t').length >= 7);
        if (!looksRight) throw new HttpError(400, 'Not a Netscape cookies.txt file');
        await fsp.writeFile(cookiesFile, text, { mode: 0o600 });
        res.status(201).json(cookiesStatus());
      } catch (err) {
        next(err);
      }
    },
  );

  app.delete('/api/cookies', async (_req, res, next) => {
    try {
      await fsp.rm(cookiesFile, { force: true });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  // ---------- push results into Musik (streamed via fs.openAsBlob) ----------
  const musikFetch = async (route, init) => {
    if (!musikUrl) throw new HttpError(404, 'Musik is not configured');
    let res;
    try {
      res = await fetch(`${musikUrl}${route}`, init);
    } catch (err) {
      throw new HttpError(502, `Musik unreachable: ${err.message}`);
    }
    if (!res.ok) {
      let msg = `${res.status} ${res.statusText}`;
      try {
        const body = await res.json();
        if (body && typeof body.error === 'string') msg = body.error;
      } catch {
        /* not json */
      }
      throw new HttpError(502, `Musik: ${msg}`);
    }
    return res.status === 204 ? null : res.json();
  };

  app.get('/api/musik/playlists', async (_req, res, next) => {
    try {
      res.json(await musikFetch('/api/playlists'));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/musik/import', async (req, res, next) => {
    try {
      const { path: rel, playlistId } = req.body ?? {};
      if (typeof rel !== 'string' || !rel) throw new HttpError(400, '"path" is required');
      const abs = inside(outDir, rel);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new HttpError(404, 'File not found');
      const name = path.basename(abs);
      const type = AUDIO_TYPES[path.extname(name).slice(1).toLowerCase()];
      if (!type) throw new HttpError(415, `Musik cannot play .${path.extname(name).slice(1)}`);
      const form = new FormData();
      const blob = await fs.openAsBlob(abs, { type });
      form.append('file', blob, name);
      const track = await musikFetch('/api/tracks', { method: 'POST', body: form });
      let playlist = null;
      if (playlistId !== undefined && playlistId !== null && playlistId !== '') {
        const id = Number(playlistId);
        if (!Number.isInteger(id)) throw new HttpError(400, 'Invalid playlistId');
        playlist = await musikFetch(`/api/playlists/${id}/tracks`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ trackIds: [track.id] }),
        });
      }
      res.status(201).json({ track, playlist: playlist ? { id: playlist.id, name: playlist.name } : null });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/status', (_req, res) => res.json({ musik: Boolean(musikUrl), cookies: cookiesStatus(), keepDays }));
  app.get('/api/health', (_req, res) => res.json({ ok: true, running: running.size, queued: queue.length }));

  // ---------- housekeeping ----------
  const sweep = async (root, maxAgeMs, skipNames = new Set()) => {
    const now = Date.now();
    for (const name of await fsp.readdir(root).catch(() => [])) {
      if (skipNames.has(name) || running.has(name)) continue;
      const p = path.join(root, name);
      const st = await fsp.stat(p).catch(() => null);
      if (st && now - st.mtimeMs > maxAgeMs) await fsp.rm(p, { recursive: true, force: true }).catch(() => {});
    }
  };

  const housekeeping = () => {
    const now = Date.now();
    void sweep(outDir, keepDays * 86_400_000);
    void sweep(inDir, 86_400_000, new Set(['chunks']));
    void sweep(chunksDir, 86_400_000);
    for (const [id, r] of results) if (now - r.at > 3_600_000) results.delete(id);
    for (const [key, list] of rateBuckets) {
      const fresh = list.filter((ts) => now - ts < WINDOW_MS);
      if (fresh.length === 0) rateBuckets.delete(key);
      else rateBuckets.set(key, fresh);
    }
  };

  const updateYtDlp = () =>
    run(ytdlp, ['-U'], { timeout: 120_000 })
      .then(({ stdout }) => console.log('[yt-dlp]', stdout.trim().split('\n').pop()))
      .catch((err) => console.warn('[yt-dlp] update failed:', (err.stderr || err.message || '').trim().split('\n').pop()));

  housekeeping();
  const intervals = [setInterval(housekeeping, 3_600_000).unref()];
  if (autoUpdate) {
    updateYtDlp();
    intervals.push(setInterval(updateYtDlp, 86_400_000).unref());
  }

  // ---------- SPA ----------
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir, { index: 'index.html' }));
    app.get('/{*any}', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.use((err, _req, res, _next) => {
    const status = err.status || (err.code === 'LIMIT_FILE_SIZE' || err.type === 'entity.too.large' ? 413 : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({ error: err.message || 'Internal error' });
  });

  const close = () => {
    intervals.forEach(clearInterval);
    clientPings.forEach(clearInterval);
    clientPings.clear();
    for (const res of clients) res.end();
    clients.clear();
    for (const [, handle] of running) handle.kill();
    running.clear();
  };

  return { app, close, dataDir };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const { app, dataDir } = createApp();
  app.listen(port, () => console.log(`AudioExtract server on :${port}, data in ${dataDir}`));
}
