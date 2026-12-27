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

  it('recreates EventSource if previous instance is CLOSED', async () => {
    const created: TrackedEventSource[] = [];
    class TrackedEventSource extends FakeEventSource {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super(url);
        created.push(this);
      }
    }
    vi.stubGlobal('EventSource', TrackedEventSource);

    const { api } = await import('./client');
    const unsub1 = api.subscribe({ onProgress: () => {}, onFinished: () => {}, onError: () => {} });
    expect(created).toHaveLength(1);
    created[0].readyState = 2;

    const unsub2 = api.subscribe({ onProgress: () => {}, onFinished: () => {}, onError: () => {} });
    expect(created).toHaveLength(2);
    unsub1();
    unsub2();
  });

  it('does not double-fire onFinished when SSE settles while poll is in flight', async () => {
    vi.useFakeTimers();
    try {
      let resolvePoll!: (res: Response) => void;
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) => {
          if (url === '/api/download') {
            return Promise.resolve(
              new Response(JSON.stringify({ taskId: 'dl-race', queued: 0 }), {
                status: 202,
                headers: { 'content-type': 'application/json' },
              }),
            );
          }
          if (url === '/api/tasks/dl-race') {
            return new Promise<Response>((resolve) => {
              resolvePoll = resolve;
            });
          }
          throw new Error(`Unexpected fetch: ${url}`);
        }),
      );

      const { api } = await import('./client');
      const onFinished = vi.fn();
      const unsub = api.subscribe({ onProgress: () => {}, onFinished, onError: () => {} });

      const promise = api.startDownload({
        taskId: 'dl-race',
        url: 'https://example.com/v',
        format: 'mp3',
        quality: '192K',
      });

      // Trigger the 10s fallback poll so fetch(/api/tasks/dl-race) is in flight.
      await vi.advanceTimersByTimeAsync(10_000);
      // SSE finishes the task while the poll request is still pending.
      FakeEventSource.instance?.emit('download-finished', {
        taskId: 'dl-race',
        success: true,
        outputPath: 'dl-race/a.mp3',
        fileSize: 100,
      });
      await promise;

      // Now the stale in-flight poll resolves.
      resolvePoll(
        new Response(
          JSON.stringify({
            status: 'finished',
            event: { taskId: 'dl-race', success: true, outputPath: 'dl-race/a.mp3', fileSize: 100 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
      await Promise.resolve();
      await Promise.resolve();

      expect(onFinished).toHaveBeenCalledTimes(1);
      unsub();
    } finally {
      vi.useRealTimers();
    }
  });
});
