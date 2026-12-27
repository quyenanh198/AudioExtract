export interface DownloadTask {
  id: string;
  url: string;
  title?: string;
  status: 'queued' | 'downloading' | 'processing' | 'completed' | 'failed' | 'cancelled';
  progress?: DownloadProgress;
  outputPath?: string;
  fileSize?: number;
  error?: string;
  createdAt: number;
}

export interface DownloadProgress {
  percent: number;
  speed: string;
  eta: string;
}

export interface DownloadHistoryItem {
  id: string;
  title: string;
  url: string;
  outputPath: string;
  fileSize: number;
  completedAt: number;
}

export interface AppSettings {
  defaultFormat: string;
  defaultQuality: string;
  theme: 'dark' | 'light' | 'system';
  language: 'vi' | 'en';
  concurrentDownloads: number;
  maxRetries: number;
}

export interface VideoInfo {
  id: string;
  title: string;
  duration: number;
  uploader: string;
  platform: string;
  thumbnailUrl?: string;
  originalUrl?: string;
}

export interface DownloadAudioParams {
  taskId: string;
  url: string;
  format: string;
  quality: string;
  startTime?: number;
  endTime?: number;
}

export interface TrimAudioParams {
  taskId: string;
  inputPath: string;
  outputPath: string;
  startTime: number;
  endTime: number;
  quality?: string;
}

export interface ServerFile {
  path: string;
  name: string;
  size: number;
  updatedAt: string;
}

export interface UploadedFile {
  path: string;
  name: string;
  size: number;
  duration: number;
}
