import React from 'react';
import { useTranslation } from 'react-i18next';
import { FiDownload } from 'react-icons/fi';
import type { DownloadTask } from '../types';

interface PlaylistProgressProps {
  tasks: Array<DownloadTask | undefined>;
  retryRound: number;
  maxRetries: number;
  onClear: () => void;
}

export const PlaylistProgress: React.FC<PlaylistProgressProps> = ({
  tasks,
  retryRound,
  maxRetries,
  onClear,
}) => {
  const { t } = useTranslation();
  const doneCount = tasks.filter((item) => item && (item.status === 'completed' || item.status === 'failed')).length;
  const activeTitles = tasks
    .filter((item) => item?.status === 'downloading')
    .map((item) => item!.title)
    .join(', ');
  const pct = tasks.length > 0 ? (doneCount / tasks.length) * 100 : 0;

  return (
    <div className="extraction-progress-card glass-panel">
      <div className="progress-header">
        <span className="progress-title">
          <FiDownload /> {t('download.playlistProgress')}
        </span>
        <span className="progress-status">
          {retryRound > 0 && `${t('download.retryStatus', { round: retryRound, max: maxRetries })} • `}
          {doneCount} / {tasks.length}
        </span>
      </div>

      <div className="progress-track">
        <div className="progress-fill" style={{ width: `${pct}%` }} />
      </div>

      <div className="progress-footer">
        <span className="progress-footer-label">
          {doneCount < tasks.length
            ? t('download.downloadingList', { titles: activeTitles })
            : t('download.completed')}
        </span>
        {doneCount === tasks.length && (
          <button className="btn-ghost" onClick={onClear}>
            {t('common.clear')}
          </button>
        )}
      </div>
    </div>
  );
};
