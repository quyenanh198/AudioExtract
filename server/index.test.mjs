import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fss from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp, inside } from './index.mjs';

const makeStubBin = async (dir, name, scriptBody) => {
  const binPath = path.join(dir, name);
  await fs.writeFile(binPath, `#!/usr/bin/env node\n${scriptBody}\n`, { mode: 0o755 });
  return binPath;
};

const listenApp = (app) =>
  new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });

const closeServer = (server) => new Promise((resolve) => server.close(resolve));

const waitForTask = async (baseUrl, taskId, timeoutMs = 5000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/api/tasks/${encodeURIComponent(taskId)}`);
    const data = await res.json();
    if (data.status === 'finished') return data.event;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`Task ${taskId} did not finish within ${timeoutMs}ms`);
};

describe('server/index.mjs', () => {
  let tmpDir;
  let binDir;
  let argsLog;
  let appCtx;
  let server;
  let baseUrl;

  const startTestServer = async (opts = {}) => {
    appCtx = createApp({
      dataDir: path.join(tmpDir, 'data'),
      ytdlpBin: await makeStubBin(
        binDir,
        'yt-dlp-stub',
        `
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(argsLog)}, JSON.stringify({ bin: 'yt-dlp', args }) + '\\n');
if (args.includes('https://hang.example/video')) {
  setTimeout(() => process.exit(0), 10000);
} else {
  const oIdx = args.indexOf('-o');
  if (oIdx !== -1) {
    const outTpl = args[oIdx + 1];
    const dir = path.dirname(outTpl);
    const fmtIdx = args.indexOf('--audio-format');
    const ext = fmtIdx !== -1 ? args[fmtIdx + 1] : 'mp3';
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'track.' + ext), 'audio-bytes');
  }
  process.exit(0);
}
        `,
      ),
      ffmpegBin: await makeStubBin(
        binDir,
        'ffmpeg-stub',
        `
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(argsLog)}, JSON.stringify({ bin: 'ffmpeg', args }) + '\\n');
const out = args[args.length - 1];
fs.writeFileSync(out, 'trimmed-bytes');
        `,
      ),
      ffprobeBin: await makeStubBin(
        binDir,
        'ffprobe-stub',
        `
console.log('123.45');
        `,
      ),
      autoUpdate: false,
      downloadTimeoutMs: 5000,
      rateLimitHeavy: 30,
      maxUploadMb: 10,
      ...opts,
    });
    ({ server, baseUrl } = await listenApp(appCtx.app));
  };

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-test-'));
    binDir = path.join(tmpDir, 'bin');
    await fs.mkdir(binDir, { recursive: true });
    argsLog = path.join(tmpDir, 'args.jsonl');
    await fs.writeFile(argsLog, '');
  });

  afterEach(async () => {
    if (appCtx) appCtx.close();
    if (server) await closeServer(server);
    appCtx = null;
    server = null;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const readArgsLog = async () => {
    const raw = await fs.readFile(argsLog, 'utf8');
    return raw
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  };

  test('inside() allows valid relative paths and rejects traversal', () => {
    const root = path.resolve(tmpDir, 'root');
    assert.equal(inside(root, 'abc/file.mp3'), path.join(root, 'abc', 'file.mp3'));
    assert.throws(() => inside(root, '../secret'), (err) => err.status === 400);
    assert.throws(() => inside(root, '/etc/passwd'), (err) => err.status === 400);
  });

  test('rate limiter keys on CF-Connecting-IP and returns 429 on heavy routes', async () => {
    await startTestServer({ rateLimitHeavy: 2 });
    const reqInit = { headers: { 'cf-connecting-ip': '203.0.113.9' } };
    const r1 = await fetch(`${baseUrl}/api/info?url=bad`, reqInit);
    const r2 = await fetch(`${baseUrl}/api/info?url=bad`, reqInit);
    const r3 = await fetch(`${baseUrl}/api/info?url=bad`, reqInit);
    assert.equal(r1.status, 400);
    assert.equal(r2.status, 400);
    assert.equal(r3.status, 429);

    // Different CF IP is still allowed.
    const rOther = await fetch(`${baseUrl}/api/info?url=bad`, {
      headers: { 'cf-connecting-ip': '203.0.113.10' },
    });
    assert.equal(rOther.status, 400);

    // Health endpoint bypasses rate limit.
    const health = await fetch(`${baseUrl}/api/health`, reqInit);
    assert.equal(health.status, 200);
  });

  test('legacy POST /api/upload is removed and oversize init returns 413', async () => {
    await startTestServer({ maxUploadMb: 1 });
    const legacy = await fetch(`${baseUrl}/api/upload`, { method: 'POST' });
    assert.equal(legacy.status, 404);

    const tooBig = await fetch(`${baseUrl}/api/upload/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'big.mp4', size: 2 * 1024 * 1024, totalChunks: 1 }),
    });
    assert.equal(tooBig.status, 413);
  });

  test('chunked upload validates id/index, rejects missing chunk, and completes async with duration', async () => {
    await startTestServer();

    const badChunk = await fetch(`${baseUrl}/api/upload/chunk/..%2Fevil/0`, { method: 'PUT' });
    assert.ok(badChunk.status === 400 || badChunk.status === 404);

    const part0 = Buffer.alloc(8 * 1024 * 1024, 'a');
    const part1 = Buffer.from('world');
    const totalSize = part0.length + part1.length;

    const initRes = await fetch(`${baseUrl}/api/upload/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'sample.mp3', size: totalSize, totalChunks: 2 }),
    });
    assert.equal(initRes.status, 201);
    const { uploadId, chunkSize } = await initRes.json();
    assert.equal(chunkSize, 8 * 1024 * 1024);

    // Uploading only chunk 0 then calling complete must fail with 400.
    const c0 = await fetch(`${baseUrl}/api/upload/chunk/${uploadId}/0`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: part0,
    });
    assert.equal(c0.status, 204);

    const incomplete = await fetch(`${baseUrl}/api/upload/complete/${uploadId}`, { method: 'POST' });
    assert.equal(incomplete.status, 400);

    // Upload chunk 1 and complete asynchronously.
    const c1 = await fetch(`${baseUrl}/api/upload/chunk/${uploadId}/1`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: part1,
    });
    assert.equal(c1.status, 204);

    const compRes = await fetch(`${baseUrl}/api/upload/complete/${uploadId}`, { method: 'POST' });
    assert.equal(compRes.status, 202);
    const { taskId } = await compRes.json();
    const event = await waitForTask(baseUrl, taskId);
    assert.equal(event.success, true);
    assert.equal(event.name, 'sample.mp3');
    assert.equal(event.size, totalSize);
    assert.equal(event.duration, 123.45);
    const saved = await fs.readFile(path.join(tmpDir, 'data', 'in', event.path));
    assert.equal(saved.length, totalSize);
    assert.equal(saved.subarray(saved.length - 5).toString('utf8'), 'world');
  });

  test('async POST /api/trim honors lossy bitrate and lossless stream copy', async () => {
    await startTestServer();
    const inSub = path.join(tmpDir, 'data', 'in', 'u1');
    await fs.mkdir(inSub, { recursive: true });
    await fs.writeFile(path.join(inSub, 'src.mp3'), 'x');
    await fs.writeFile(path.join(inSub, 'src.flac'), 'x');

    // Lossy MP3 -> must transcode with -vn -b:a 192k
    const r1 = await fetch(`${baseUrl}/api/trim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        taskId: 'trim-mp3',
        inputPath: 'u1/src.mp3',
        outputPath: 'out.mp3',
        startTime: 5,
        endTime: 15,
        quality: '192k',
      }),
    });
    assert.equal(r1.status, 202);
    const e1 = await waitForTask(baseUrl, 'trim-mp3');
    assert.equal(e1.success, true);

    // Same-container FLAC -> must use -c:a copy
    const r2 = await fetch(`${baseUrl}/api/trim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        taskId: 'trim-flac',
        inputPath: 'u1/src.flac',
        outputPath: 'out.flac',
        startTime: 0,
        endTime: 10,
        quality: '320k',
      }),
    });
    assert.equal(r2.status, 202);
    const e2 = await waitForTask(baseUrl, 'trim-flac');
    assert.equal(e2.success, true);

    const calls = (await readArgsLog()).filter((c) => c.bin === 'ffmpeg');
    assert.equal(calls.length, 2);
    assert.ok(calls[0].args.includes('-vn'));
    assert.equal(calls[0].args[calls[0].args.indexOf('-b:a') + 1], '192k');
    assert.equal(calls[1].args[calls[1].args.indexOf('-c:a') + 1], 'copy');
  });

  test('POST /api/download passes section trim args and kills hung process on timeout', async () => {
    await startTestServer({ downloadTimeoutMs: 250 });

    const r1 = await fetch(`${baseUrl}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        taskId: 'dl-trim',
        url: 'https://example.com/v1',
        format: 'mp3',
        quality: '64K',
        startTime: 10,
        endTime: 25,
      }),
    });
    assert.equal(r1.status, 202);
    const e1 = await waitForTask(baseUrl, 'dl-trim');
    assert.equal(e1.success, true);

    const dlCalls = (await readArgsLog()).filter((c) => c.bin === 'yt-dlp');
    const args1 = dlCalls[0].args;
    assert.equal(args1[args1.indexOf('--download-sections') + 1], '*10-25');
    assert.ok(args1.includes('--force-keyframes-at-cuts'));
    assert.equal(args1[args1.indexOf('--audio-quality') + 1], '64K');

    // Hung process should be killed by timeout.
    const r2 = await fetch(`${baseUrl}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        taskId: 'dl-hang',
        url: 'https://hang.example/video',
        format: 'mp3',
        quality: '192K',
      }),
    });
    assert.equal(r2.status, 202);
    const e2 = await waitForTask(baseUrl, 'dl-hang', 3000);
    assert.equal(e2.success, false);
    assert.match(e2.error, /timed out/i);
  });

  test('DELETE /api/files deletes finished dirs and skips active running dirs', async () => {
    await startTestServer({ downloadTimeoutMs: 5000 });
    const outDir = path.join(tmpDir, 'data', 'out');
    await fs.mkdir(path.join(outDir, 'done-1'), { recursive: true });
    await fs.writeFile(path.join(outDir, 'done-1', 'old.mp3'), 'old');

    // Start a slow download so its dir is in `running`.
    await fetch(`${baseUrl}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        taskId: 'active-dir',
        url: 'https://hang.example/video',
        format: 'mp3',
        quality: '128K',
      }),
    });
    await new Promise((r) => setTimeout(r, 100));

    const delRes = await fetch(`${baseUrl}/api/files`, { method: 'DELETE' });
    assert.equal(delRes.status, 204);
    assert.equal(fss.existsSync(path.join(outDir, 'done-1')), false);
    assert.equal(fss.existsSync(path.join(outDir, 'active-dir')), true);

    await fetch(`${baseUrl}/api/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ taskId: 'active-dir' }),
    });
  });

  test('GET /api/info aborts on infoTimeoutMs and returns 502', async () => {
    await startTestServer({
      infoTimeoutMs: 150,
      ytdlpBin: await makeStubBin(
        binDir,
        'yt-dlp-slow-info',
        `setTimeout(() => process.exit(0), 5000);`,
      ),
    });
    const started = Date.now();
    const res = await fetch(`${baseUrl}/api/info?url=https://example.com/slow`);
    const elapsed = Date.now() - started;
    assert.equal(res.status, 502);
    assert.ok(elapsed < 1500, `Expected info timeout well under 1500ms, got ${elapsed}ms`);
  });

  test('POST /api/upload/init rejects inflated totalChunks and duplicate complete returns 409', async () => {
    await startTestServer();
    const inflated = await fetch(`${baseUrl}/api/upload/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'tiny.mp3', size: 10, totalChunks: 5 }),
    });
    assert.equal(inflated.status, 400);

    const initRes = await fetch(`${baseUrl}/api/upload/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'dup.mp3', size: 5, totalChunks: 1 }),
    });
    const { uploadId } = await initRes.json();
    await fetch(`${baseUrl}/api/upload/chunk/${uploadId}/0`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.from('hello'),
    });
    const [c1, c2] = await Promise.all([
      fetch(`${baseUrl}/api/upload/complete/${uploadId}`, { method: 'POST' }),
      fetch(`${baseUrl}/api/upload/complete/${uploadId}`, { method: 'POST' }),
    ]);
    const statuses = [c1.status, c2.status].sort();
    assert.deepEqual(statuses, [202, 409]);
  });

  test('DELETE /api/files/:rel and POST /api/files/rename return 409 for active running task', async () => {
    await startTestServer({ downloadTimeoutMs: 5000 });
    const outFile = path.join(tmpDir, 'data', 'out', 'active-op', 'track.mp3');
    await fs.mkdir(path.dirname(outFile), { recursive: true });
    await fs.writeFile(outFile, 'x');

    await fetch(`${baseUrl}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        taskId: 'active-op',
        url: 'https://hang.example/video',
        format: 'mp3',
        quality: '128K',
      }),
    });
    await new Promise((r) => setTimeout(r, 100));

    const delRes = await fetch(`${baseUrl}/api/files/active-op/track.mp3`, { method: 'DELETE' });
    assert.equal(delRes.status, 409);
    const renRes = await fetch(`${baseUrl}/api/files/rename`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'active-op/track.mp3', name: 'newname' }),
    });
    assert.equal(renRes.status, 409);

    await fetch(`${baseUrl}/api/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ taskId: 'active-op' }),
    });
  });

  test('POST /api/trim rejects non-numeric and reversed trim ranges with 400', async () => {
    await startTestServer();
    const inSub = path.join(tmpDir, 'data', 'in', 'u2');
    await fs.mkdir(inSub, { recursive: true });
    await fs.writeFile(path.join(inSub, 'src.mp3'), 'x');

    const badNum = await fetch(`${baseUrl}/api/trim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ taskId: 't-bad-1', inputPath: 'u2/src.mp3', outputPath: 'out.mp3', startTime: 'abc', endTime: 10 }),
    });
    assert.equal(badNum.status, 400);

    const reversed = await fetch(`${baseUrl}/api/trim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ taskId: 't-bad-2', inputPath: 'u2/src.mp3', outputPath: 'out.mp3', startTime: 20, endTime: 10 }),
    });
    assert.equal(reversed.status, 400);
  });

  test('POST /api/download uses its own rate limit bucket separate from rateLimitHeavy', async () => {
    await startTestServer({ rateLimitHeavy: 1 });
    const d1 = await fetch(`${baseUrl}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ taskId: 'rl-1', url: 'https://example.com/1', format: 'mp3', quality: '128K' }),
    });
    const d2 = await fetch(`${baseUrl}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ taskId: 'rl-2', url: 'https://example.com/2', format: 'mp3', quality: '128K' }),
    });
    assert.equal(d1.status, 202);
    assert.equal(d2.status, 202);
    await waitForTask(baseUrl, 'rl-1');
    await waitForTask(baseUrl, 'rl-2');
  });
});
