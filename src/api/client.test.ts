import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

class FakeEventSource {
  static instance: FakeEventSource | null = null;
  listeners = new Map<string, Array<(e: MessageEvent) => void>>();
  constructor(public url: string) {
    FakeEventSource.instance = this;
  }
  addEventListener(type: string, cb: (e: MessageEvent) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(cb);
    this.listeners.set(type, arr);
  }
  emit(type: string, data: unknown) {
    const evt = { data: JSON.stringify(data) } as MessageEvent;
    for (const cb of this.listeners.get(type) ?? []) cb(evt);
  }
  close() {}
}

describe('src/api/client', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('EventSource', FakeEventSource);
    FakeEventSource.instance = null;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uploadFile slices a 9 MB file into 2 chunks and resolves on upload-finished SSE', async () => {
    const calls: Array<{ url: string; method: string; bodyLen?: number }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        let bodyLen: number | undefined;
        if (init?.body instanceof Blob) bodyLen = init.body.size;
        calls.push({ url, method, bodyLen });

        if (url === '/api/upload/init') {
          return new Response(JSON.stringify({ uploadId: 'u-1', chunkSize: 8 * 1024 * 1024 }), {
            status: 201,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.startsWith('/api/upload/chunk/u-1/')) {
          return new Response(null, { status: 204 });
        }
        if (url === '/api/upload/complete/u-1') {
          setTimeout(() => {
            FakeEventSource.instance?.emit('upload-finished', {
              taskId: 't-up',
              success: true,
              path: 'u-1/big.mp3',
              name: 'big.mp3',
              size: 9 * 1024 * 1024,
              duration: 42.5,
            });
          }, 0);
          return new Response(JSON.stringify({ taskId: 't-up' }), {
            status: 202,
            headers: { 'content-type': 'application/json' },
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    const { api } = await import('./client');
    const nineMb = new File([new Uint8Array(9 * 1024 * 1024)], 'big.mp3', { type: 'audio/mpeg' });
    const progress: number[] = [];
    const uploaded = await api.uploadFile(nineMb, (pct) => progress.push(pct));

    expect(uploaded).toEqual({
      path: 'u-1/big.mp3',
      name: 'big.mp3',
      size: 9 * 1024 * 1024,
      duration: 42.5,
    });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST /api/upload/init',
      'PUT /api/upload/chunk/u-1/0',
      'PUT /api/upload/chunk/u-1/1',
      'POST /api/upload/complete/u-1',
    ]);
    expect(progress[progress.length - 1]).toBe(100);
  });

  it('trimAudio posts to /api/trim and resolves on download-finished SSE', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        expect(url).toBe('/api/trim');
        expect(init?.method).toBe('POST');
        setTimeout(() => {
          FakeEventSource.instance?.emit('download-finished', {
            taskId: 'trim-1',
            success: true,
            outputPath: 'trim-1/out.mp3',
            fileSize: 555,
          });
        }, 0);
        return new Response(JSON.stringify({ taskId: 'trim-1', queued: 0 }), {
          status: 202,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const { api } = await import('./client');
    const res = await api.trimAudio({
      taskId: 'trim-1',
      inputPath: 'u-1/big.mp3',
      outputPath: 'out.mp3',
      startTime: 2,
      endTime: 10,
      quality: '192k',
    });
    expect(res).toEqual({ outputPath: 'trim-1/out.mp3', fileSize: 555 });
  });
});
