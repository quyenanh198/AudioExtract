import type {
  DownloadAudioParams,
  DownloadProgress,
  ServerFile,
  TrimAudioParams,
  UploadedFile,
  VideoInfo,
} from '../types';

export interface DownloadFinished {
  taskId: string;
  success: boolean;
  outputPath?: string;
  fileSize?: number;
  error?: string;
}

export interface UploadFinished {
  taskId: string;
  success: boolean;
  path?: string;
  name?: string;
  size?: number;
  duration?: number;
  error?: string;
}

export interface ApiEvents {
  onProgress: (taskId: string, progress: DownloadProgress) => void;
  onFinished: (event: DownloadFinished) => void;
  onError: (taskId: string, error: string) => void;
}

export interface CookiesStatus {
  present: boolean;
  size?: number;
  updatedAt?: string;
}

export interface ServerStatus {
  musik: boolean;
  cookies: CookiesStatus;
  keepDays?: number;
}

export interface MusikPlaylist {
  id: number;
  name: string;
  trackCount: number;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body && typeof body.error === 'string') message = body.error;
    } catch {
      /* not json */
    }
    throw new Error(message);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

// Single SSE stream shared across UI listeners and async task waiters.
const subscribers = new Set<ApiEvents>();
const downloadWaiters = new Map<string, (event: DownloadFinished) => void>();
const uploadWaiters = new Map<string, (event: UploadFinished) => void>();
let source: EventSource | null = null;

const settleDownload = (event: DownloadFinished) => {
  const resolve = downloadWaiters.get(event.taskId);
  if (resolve) {
    downloadWaiters.delete(event.taskId);
    resolve(event);
  }
};

const settleUpload = (event: UploadFinished) => {
  const resolve = uploadWaiters.get(event.taskId);
  if (resolve) {
    uploadWaiters.delete(event.taskId);
    resolve(event);
  }
};

const CLOSED_STATE = 2;

const safeParse = <T>(raw: string): T | null => {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

const ensureSource = () => {
  if (source && source.readyState !== CLOSED_STATE) return source;
  const es = new EventSource('/api/events');
  source = es;
  es.addEventListener('error', () => {
    if (source === es && es.readyState === CLOSED_STATE) source = null;
  });
  es.addEventListener('download-progress', (e) => {
    const data = safeParse<{ taskId: string; progress: DownloadProgress }>((e as MessageEvent).data);
    if (data) subscribers.forEach((h) => h.onProgress(data.taskId, data.progress));
  });
  es.addEventListener('download-finished', (e) => {
    const event = safeParse<DownloadFinished>((e as MessageEvent).data);
    if (!event) return;
    subscribers.forEach((h) => h.onFinished(event));
    settleDownload(event);
  });
  es.addEventListener('download-error', (e) => {
    const data = safeParse<{ taskId: string; error: string }>((e as MessageEvent).data);
    if (data) subscribers.forEach((h) => h.onError(data.taskId, data.error));
  });
  es.addEventListener('upload-finished', (e) => {
    const event = safeParse<UploadFinished>((e as MessageEvent).data);
    if (event) settleUpload(event);
  });
  return es;
};

/** Fallback poll in case SSE disconnects during a long job. Returns stop(). */
const pollUntilFinished = <T extends { taskId: string; success: boolean; error?: string }>(
  taskId: string,
  onDone: (event: T) => void,
) => {
  let done = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    done = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const tick = async () => {
    if (done) return;
    try {
      const task = await request<{ status: string; event?: T }>(`/api/tasks/${encodeURIComponent(taskId)}`);
      if (done) return;
      if (task.status === 'finished' && task.event) {
        stop();
        onDone(task.event);
        return;
      }
      if (task.status === 'unknown') {
        stop();
        onDone({ taskId, success: false, error: 'Task vanished on the server' } as T);
        return;
      }
    } catch {
      /* server temporarily unreachable; retry on next tick */
    }
    if (!done) timer = setTimeout(tick, 10_000);
  };
  timer = setTimeout(tick, 10_000);
  return stop;
};

const DEFAULT_CHUNK_SIZE = 8 * 1024 * 1024;

export const api = {
  fetchVideoInfo: (url: string) => request<VideoInfo[]>(`/api/info?url=${encodeURIComponent(url)}`),

  startDownload: async (params: DownloadAudioParams): Promise<void> => {
    ensureSource();
    const finished = new Promise<DownloadFinished>((resolve) => downloadWaiters.set(params.taskId, resolve));
    try {
      await request<{ taskId: string; queued: number }>('/api/download', json('POST', params));
    } catch (err) {
      downloadWaiters.delete(params.taskId);
      throw err;
    }
    const stopPoll = pollUntilFinished<DownloadFinished>(params.taskId, (ev) => {
      subscribers.forEach((h) => h.onFinished(ev));
      settleDownload(ev);
    });
    const event = await finished;
    stopPoll();
    if (!event.success) throw new Error(event.error || 'Download failed');
  },

  cancelDownload: async (taskId: string): Promise<void> => {
    await request<void>('/api/cancel', json('POST', { taskId }));
    settleDownload({ taskId, success: false, error: 'Cancelled' });
  },

  trimAudio: async (params: TrimAudioParams): Promise<{ outputPath: string; fileSize: number }> => {
    ensureSource();
    const finished = new Promise<DownloadFinished>((resolve) => downloadWaiters.set(params.taskId, resolve));
    try {
      await request<{ taskId: string; queued: number }>('/api/trim', json('POST', params));
    } catch (err) {
      downloadWaiters.delete(params.taskId);
      throw err;
    }
    const stopPoll = pollUntilFinished<DownloadFinished>(params.taskId, (ev) => {
      subscribers.forEach((h) => h.onFinished(ev));
      settleDownload(ev);
    });
    const event = await finished;
    stopPoll();
    if (!event.success || !event.outputPath) throw new Error(event.error || 'Trim failed');
    return { outputPath: event.outputPath, fileSize: event.fileSize ?? 0 };
  },

  uploadFile: async (file: File, onProgress?: (percent: number) => void): Promise<UploadedFile> => {
    ensureSource();
    const chunkSize = DEFAULT_CHUNK_SIZE;
    const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));
    const init = await request<{ uploadId: string; chunkSize: number }>(
      '/api/upload/init',
      json('POST', { name: file.name, size: file.size, totalChunks }),
    );
    const effectiveChunk = init.chunkSize || chunkSize;

    for (let i = 0; i < totalChunks; i++) {
      const start = i * effectiveChunk;
      const slice = file.slice(start, Math.min(file.size, start + effectiveChunk));
      await request<void>(`/api/upload/chunk/${encodeURIComponent(init.uploadId)}/${i}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/octet-stream' },
        body: slice,
      });
      onProgress?.(Math.round(((i + 1) / totalChunks) * 100));
    }

    const { taskId } = await request<{ taskId: string }>(
      `/api/upload/complete/${encodeURIComponent(init.uploadId)}`,
      { method: 'POST' },
    );

    const finished = new Promise<UploadFinished>((resolve) => uploadWaiters.set(taskId, resolve));
    const stopPoll = pollUntilFinished<UploadFinished>(taskId, settleUpload);
    const event = await finished;
    stopPoll();
    if (!event.success || !event.path || !event.name) {
      throw new Error(event.error || 'Upload failed');
    }
    return {
      path: event.path,
      name: event.name,
      size: event.size ?? file.size,
      duration: event.duration ?? 0,
    };
  },

  subscribe: (handlers: ApiEvents) => {
    ensureSource();
    subscribers.add(handlers);
    return () => {
      subscribers.delete(handlers);
    };
  },

  listFiles: () => request<ServerFile[]>('/api/files'),

  renameFile: (path: string, name: string) =>
    request<{ path: string; name: string }>('/api/files/rename', json('POST', { path, name })),

  deleteFile: (path: string) => request<void>(`/api/files/${encodePath(path)}`, { method: 'DELETE' }),

  clearFiles: () => request<void>('/api/files', { method: 'DELETE' }),

  fileUrl: (path: string) => `/api/files/${encodePath(path)}`,

  downloadUrl: (path: string) => `/api/files/${encodePath(path)}?download=1`,

  triggerDownload: (path: string) => {
    const a = document.createElement('a');
    a.href = `/api/files/${encodePath(path)}?download=1`;
    a.download = path.split('/').pop() || 'audio';
    document.body.appendChild(a);
    a.click();
    a.remove();
  },

  serverStatus: () => request<ServerStatus>('/api/status'),

  cookiesStatus: () => request<CookiesStatus>('/api/cookies'),

  uploadCookies: (file: File) => {
    const form = new FormData();
    form.append('file', file, file.name);
    return request<CookiesStatus>('/api/cookies', { method: 'POST', body: form });
  },

  deleteCookies: () => request<void>('/api/cookies', { method: 'DELETE' }),

  musikPlaylists: () => request<MusikPlaylist[]>('/api/musik/playlists'),

  importToMusik: (path: string, playlistId?: number) =>
    request<{ track: { id: number; title: string }; playlist: { id: number; name: string } | null }>(
      '/api/musik/import',
      json('POST', { path, playlistId: playlistId ?? null }),
    ),
};
