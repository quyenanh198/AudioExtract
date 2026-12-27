import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FiAlertCircle, FiCheck, FiDownload, FiEdit2, FiSave, FiX } from 'react-icons/fi';
import { api } from '../api/client';
import { useDownloadStore } from '../store/downloadStore';
import { useSettingsStore } from '../store/settingsStore';
import type { DownloadTask, UploadedFile, VideoInfo } from '../types';
import { DEFAULT_SETTINGS } from '../utils/constants';
import { formatDuration, formatFileSize } from '../utils/formatUtils';
import { AudioPreviewPlayer } from './AudioPreviewPlayer';
import { ExtractionOptions } from './ExtractionOptions';
import { PlaylistProgress } from './PlaylistProgress';
import { SendToMusik } from './SendToMusik';
import { URLInput } from './URLInput';

const mapDefaultQuality = (raw: string): string => {
  const q = raw.toLowerCase();
  if (q.includes('64') || q.includes('low')) return '64';
  if (q.includes('128') || q.includes('standard')) return '128';
  if (q.includes('192') || q.includes('high')) return '192';
  return '320';
};

export const ExtractWorkspace: React.FC = () => {
  const { t } = useTranslation();
  const settings = useSettingsStore((s) => s.settings);
  const { addTask, updateTask, failTask, updateHistoryItem } = useDownloadStore();
  const storeTasks = useDownloadStore((s) => s.tasks);

  const [videoInfo, setVideoInfo] = useState<VideoInfo | null>(null);
  const [playlistItems, setPlaylistItems] = useState<VideoInfo[] | null>(null);
  const [isLoadingInfo, setIsLoadingInfo] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [currentUrl, setCurrentUrl] = useState('');
  const [localFilePath, setLocalFilePath] = useState<string | null>(null);

  const [selectedFormat, setSelectedFormat] = useState(settings.defaultFormat.toUpperCase());
  const [selectedQuality, setSelectedQuality] = useState(mapDefaultQuality(settings.defaultQuality));
  const [startTime, setStartTime] = useState(0);
  const [endTime, setEndTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [useFullTrack, setUseFullTrack] = useState(true);

  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [batchTaskIds, setBatchTaskIds] = useState<string[] | null>(null);
  const [retryRound, setRetryRound] = useState(0);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearResetTimer = () => {
    if (resetTimerRef.current !== null) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  };

  useEffect(() => () => clearResetTimer(), []);

  useEffect(() => {
    setSelectedFormat(settings.defaultFormat.toUpperCase());
    setSelectedQuality(mapDefaultQuality(settings.defaultQuality));
  }, [settings.defaultFormat, settings.defaultQuality]);

  const currentTask: DownloadTask | null = activeTaskId
    ? (storeTasks.find((task) => task.id === activeTaskId) ?? null)
    : null;
  const batchTasks = batchTaskIds?.map((id) => storeTasks.find((task) => task.id === id)) ?? null;
  const isPlaylist = Boolean(playlistItems && playlistItems.length > 1);

  const previewAudioUrl =
    currentTask?.status === 'completed' && currentTask.outputPath ? api.fileUrl(currentTask.outputPath) : null;
  const previewDownloadUrl =
    currentTask?.status === 'completed' && currentTask.outputPath ? api.downloadUrl(currentTask.outputPath) : null;

  const handleUrlSubmit = async (url: string) => {
    clearResetTimer();
    setCurrentUrl(url);
    setLocalFilePath(null);
    setIsLoadingInfo(true);
    setVideoInfo(null);
    setPlaylistItems(null);
    setErrorMsg(null);

    try {
      const infoList = await api.fetchVideoInfo(url);
      setPlaylistItems(infoList.length > 1 ? infoList : null);
      setVideoInfo(infoList[0]);
      setDuration(infoList[0].duration);
      setStartTime(0);
      setEndTime(infoList[0].duration);
      setUseFullTrack(true);
    } catch (error) {
      setErrorMsg(t('download.fetchError', { error: (error as Error).message }));
    } finally {
      setIsLoadingInfo(false);
    }
  };

  const handleFileSelected = (file: UploadedFile) => {
    clearResetTimer();
    setLocalFilePath(file.path);
    setCurrentUrl('');
    setPlaylistItems(null);
    setErrorMsg(null);
    setDuration(file.duration);
    setStartTime(0);
    setEndTime(file.duration);
    setUseFullTrack(true);
    setVideoInfo({
      id: file.path,
      title: file.name,
      duration: file.duration,
      uploader: t('queue.localFile'),
      platform: 'local',
    });
  };

  const handleReset = () => {
    clearResetTimer();
    setVideoInfo(null);
    setPlaylistItems(null);
    setCurrentUrl('');
    setLocalFilePath(null);
    setActiveTaskId(null);
    setBatchTaskIds(null);
    setRetryRound(0);
    setStartTime(0);
    setEndTime(0);
    setDuration(0);
    setUseFullTrack(true);
    setErrorMsg(null);
  };

  const handleExtractAudio = async () => {
    if (!videoInfo || (!currentUrl && !localFilePath)) return;
    clearResetTimer();

    if (!isPlaylist && !useFullTrack && endTime <= startTime) {
      setErrorMsg(t('options.invalidTrimRange'));
      return;
    }
    setErrorMsg(null);

    const format = selectedFormat.toLowerCase();
    const ytQuality = `${selectedQuality}K`;
    const trimRange = !isPlaylist && !useFullTrack ? { startTime, endTime } : undefined;

    if (currentUrl) {
      if (isPlaylist && playlistItems) {
        const taskIds = playlistItems.map(() => crypto.randomUUID());
        playlistItems.forEach((item, i) =>
          addTask({
            id: taskIds[i],
            url: item.originalUrl || currentUrl,
            title: item.title,
            status: 'queued',
            createdAt: Date.now(),
          }),
        );
        setBatchTaskIds(taskIds);

        const runPass = async (indices: number[]) => {
          let next = 0;
          const worker = async () => {
            while (next < indices.length) {
              const i = indices[next++];
              updateTask(taskIds[i], { status: 'downloading' });
              try {
                await api.startDownload({
                  taskId: taskIds[i],
                  url: playlistItems[i].originalUrl || currentUrl,
                  format,
                  quality: ytQuality,
                });
              } catch (err) {
                failTask(taskIds[i], (err as Error).message || String(err));
              }
            }
          };
          const concurrency = Math.min(Math.max(1, settings.concurrentDownloads || 1), indices.length);
          await Promise.all(Array.from({ length: concurrency }, worker));
        };

        const maxRetries = settings.maxRetries ?? DEFAULT_SETTINGS.maxRetries;
        let pending = playlistItems.map((_, i) => i);
        for (let attempt = 0; attempt <= maxRetries && pending.length > 0; attempt++) {
          if (attempt > 0) {
            setRetryRound(attempt);
            pending.forEach((i) =>
              updateTask(taskIds[i], { status: 'queued', progress: undefined, error: undefined }),
            );
          }
          await runPass(pending);
          const tasks = useDownloadStore.getState().tasks;
          pending = pending.filter((i) => tasks.find((task) => task.id === taskIds[i])?.status !== 'completed');
        }

        if (pending.length === 0) {
          resetTimerRef.current = setTimeout(() => {
            resetTimerRef.current = null;
            handleReset();
          }, 2000);
        }
        return;
      }

      const singleTaskId = crypto.randomUUID();
      setActiveTaskId(singleTaskId);
      addTask({
        id: singleTaskId,
        url: currentUrl,
        title: videoInfo.title,
        status: 'queued',
        createdAt: Date.now(),
      });

      try {
        updateTask(singleTaskId, { status: 'downloading' });
        await api.startDownload({
          taskId: singleTaskId,
          url: currentUrl,
          format,
          quality: ytQuality,
          ...trimRange,
        });
      } catch (err) {
        failTask(singleTaskId, (err as Error).message || String(err));
      }
      return;
    }

    if (localFilePath) {
      const singleTaskId = crypto.randomUUID();
      setActiveTaskId(singleTaskId);
      addTask({
        id: singleTaskId,
        url: localFilePath,
        title: videoInfo.title,
        status: 'queued',
        createdAt: Date.now(),
      });

      try {
        updateTask(singleTaskId, { status: 'processing' });
        const baseName = videoInfo.title.replace(/\.[^.]+$/, '') || videoInfo.title;
        await api.trimAudio({
          taskId: singleTaskId,
          inputPath: localFilePath,
          outputPath: `${baseName}_extracted.${format}`,
          startTime: useFullTrack ? 0 : startTime,
          endTime: useFullTrack ? duration : endTime,
          quality: `${selectedQuality}k`,
        });
      } catch (err) {
        failTask(singleTaskId, (err as Error).message || String(err));
      }
    }
  };

  const handleRenameResult = async (task: DownloadTask) => {
    if (!task.outputPath) return;
    const current = task.outputPath.split('/').pop()?.replace(/\.[^.]+$/, '') ?? task.title ?? '';
    const name = window.prompt(t('history.renamePrompt'), current)?.trim();
    if (!name || name === current) return;
    try {
      const renamed = await api.renameFile(task.outputPath, name);
      const title = renamed.name.replace(/\.[^.]+$/, '');
      updateTask(task.id, { outputPath: renamed.path, title });
      updateHistoryItem(task.id, { outputPath: renamed.path, title });
    } catch (e) {
      window.alert((e as Error).message);
    }
  };

  const activeDuration = isPlaylist || useFullTrack ? duration : Math.max(0, endTime - startTime);
  const estimatedSize = formatFileSize(((parseInt(selectedQuality, 10) || 192) * 1000 * activeDuration) / 8);

  return (
    <div className="extract-grid">
      <div className="left-panel">
        {!videoInfo && (
          <URLInput
            onUrlSubmit={handleUrlSubmit}
            onFileSelected={handleFileSelected}
            isLoading={isLoadingInfo}
          />
        )}
        {errorMsg && (
          <div className="error-banner glass-panel" role="alert">
            <FiAlertCircle /> {errorMsg}
          </div>
        )}

        {videoInfo && (
          <div className="imported-file-card glass-panel">
            <div className="queue-card-header">
              <span>{t('queue.title', { count: (playlistItems || [videoInfo]).length })}</span>
            </div>

            <div className="queue-items-list">
              {(playlistItems || [videoInfo]).map((item, idx) => {
                const task = batchTasks?.[idx];
                return (
                  <div key={item.id || idx} className="queue-item-row">
                    {item.thumbnailUrl ? (
                      <img src={item.thumbnailUrl} alt={item.title} className="queue-item-thumb" />
                    ) : (
                      <div className="queue-item-thumb-placeholder">🎵</div>
                    )}
                    <div className="queue-item-body">
                      <div className="queue-item-title">{item.title}</div>
                      <div className="queue-item-meta">
                        {formatDuration(item.duration)} • {item.platform} • {item.uploader}
                      </div>
                    </div>
                    {task && (
                      <span className={`queue-item-status ${task.status === 'failed' ? 'failed' : ''}`}>
                        {task.status === 'queued' && t('queue.queued')}
                        {task.status === 'downloading' && `${task.progress?.percent ?? 0}%`}
                        {task.status === 'completed' && (
                          <>
                            <FiCheck /> {t('queue.done')}
                          </>
                        )}
                        {task.status === 'failed' && (
                          <>
                            <FiX /> {t('queue.failed')}
                          </>
                        )}
                      </span>
                    )}
                    {task?.status === 'failed' && task.error && (
                      <span className="queue-item-error" title={task.error}>
                        {task.error}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {batchTasks && (
          <PlaylistProgress
            tasks={batchTasks}
            retryRound={retryRound}
            maxRetries={settings.maxRetries ?? DEFAULT_SETTINGS.maxRetries}
            onClear={handleReset}
          />
        )}

        {currentTask && (
          <div className="extraction-progress-card glass-panel">
            <div className="progress-header">
              <span className="progress-title">
                {currentTask.status === 'downloading' ? <FiDownload /> : <FiAlertCircle />} {t('download.progress')}
              </span>
              <span className="progress-status">
                {currentTask.status === 'queued' && t('download.queued')}
                {currentTask.status === 'downloading' &&
                  t('download.processing', { percent: currentTask.progress?.percent ?? 0 })}
                {currentTask.status === 'processing' && t('download.extracting')}
                {currentTask.status === 'completed' && t('download.completed')}
                {currentTask.status === 'failed' && t('download.error')}
              </span>
            </div>

            <div className="progress-track">
              <div
                className="progress-fill"
                style={{
                  width: `${currentTask.progress?.percent ?? (currentTask.status === 'completed' ? 100 : 0)}%`,
                }}
              />
            </div>

            <div className="progress-footer">
              <span className="progress-footer-label">
                {currentTask.status === 'completed' && currentTask.outputPath
                  ? currentTask.outputPath.split('/').pop()
                  : t('download.extractingTarget', { title: videoInfo?.title ?? '' })}
              </span>
              <span>{t('download.meta', { format: selectedFormat, quality: selectedQuality })}</span>
            </div>

            {currentTask.status === 'failed' && currentTask.error && (
              <div className="progress-error">{currentTask.error}</div>
            )}

            {(currentTask.status === 'completed' || currentTask.status === 'failed') && (
              <div className="progress-actions">
                {currentTask.status === 'completed' && currentTask.outputPath && (
                  <>
                    <button
                      className="btn-secondary"
                      onClick={() => void handleRenameResult(currentTask)}
                      title={t('history.rename')}
                    >
                      <FiEdit2 /> {t('history.rename')}
                    </button>
                    <SendToMusik key={currentTask.outputPath} outputPath={currentTask.outputPath} />
                    <a
                      className="btn-primary progress-download-link"
                      href={api.downloadUrl(currentTask.outputPath)}
                      download
                    >
                      <FiSave /> {t('history.download')}
                    </a>
                  </>
                )}
                <button className="btn-secondary" onClick={handleReset}>
                  {t('common.newExtraction')}
                </button>
              </div>
            )}
          </div>
        )}

        {previewAudioUrl && previewDownloadUrl && (
          <AudioPreviewPlayer
            audioUrl={previewAudioUrl}
            downloadUrl={previewDownloadUrl}
            duration={activeDuration}
          />
        )}
      </div>

      <ExtractionOptions
        selectedFormat={selectedFormat}
        onFormatChange={setSelectedFormat}
        selectedQuality={selectedQuality}
        onQualityChange={setSelectedQuality}
        useFullTrack={useFullTrack}
        onUseFullTrackChange={setUseFullTrack}
        startTime={startTime}
        onStartTimeChange={setStartTime}
        endTime={endTime}
        onEndTimeChange={setEndTime}
        estimatedSize={estimatedSize}
        isPlaylist={isPlaylist}
        canExtract={Boolean(videoInfo) && !activeTaskId && !batchTaskIds}
        onExtract={() => void handleExtractAudio()}
      />
    </div>
  );
};
