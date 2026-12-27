import type { AppSettings } from '../types';

export const SUPPORTED_FORMATS = ['MP3', 'FLAC', 'WAV', 'M4A', 'Opus'] as const;
export const QUALITY_OPTIONS = ['64', '128', '192', '320'] as const;

export const DEFAULT_SETTINGS: AppSettings = {
  defaultFormat: 'MP3',
  defaultQuality: '320',
  theme: 'dark',
  language: 'vi',
  concurrentDownloads: 3,
  maxRetries: 5,
};
