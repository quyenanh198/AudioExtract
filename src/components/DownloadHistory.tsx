import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import { FiDownload, FiEdit2, FiPlay, FiSearch, FiTrash2 } from 'react-icons/fi';
import { api } from '../api/client';
import { useDownloadStore } from '../store/downloadStore';
import { formatFileSize } from '../utils/formatUtils';
import { SendToMusik } from './SendToMusik';
import './DownloadHistory.css';

export const DownloadHistory: React.FC = () => {
  const { t } = useTranslation();
  const { history, removeFromHistory, clearHistory, updateHistoryItem, syncServerFiles } = useDownloadStore();
  const [searchQuery, setSearchQuery] = useState('');
  const [syncError, setSyncError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .listFiles()
      .then((files) => {
        if (!active) return;
        syncServerFiles(files);
        setSyncError(null);
      })
      .catch((err) => {
        if (!active) return;
        setSyncError(t('history.syncError', { error: (err as Error).message }));
      });
    return () => {
      active = false;
    };
  }, [syncServerFiles, t]);

  const formatDate = (timestamp: number) =>
    new Date(timestamp).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

  const filteredHistory = history.filter((item) =>
    item.title.toLowerCase().includes(searchQuery.toLowerCase()),
  );

  const handleOpenFile = (path: string) => {
    window.open(api.fileUrl(path), '_blank', 'noopener');
  };

  const handleRename = async (id: string, title: string, outputPath: string) => {
    const name = window.prompt(t('history.renamePrompt'), title)?.trim();
    if (!name || name === title) return;
    try {
      const renamed = await api.renameFile(outputPath, name);
      updateHistoryItem(id, { title: renamed.name.replace(/\.[^.]+$/, ''), outputPath: renamed.path });
    } catch (e) {
      window.alert((e as Error).message);
    }
  };

  const handleRemove = async (id: string, path: string) => {
    try {
      if (path) await api.deleteFile(path);
      removeFromHistory(id);
    } catch (e) {
      window.alert((e as Error).message);
    }
  };

  const handleClearAll = async () => {
    if (!window.confirm(t('history.clearConfirm'))) return;
    try {
      await api.clearFiles();
      clearHistory();
    } catch (e) {
      window.alert((e as Error).message);
    }
  };

  return (
    <div className="history-container glass-panel">
      <div className="history-header">
        <h3>{t('history.title')}</h3>
        <div className="history-actions">
          <div className="search-bar">
            <FiSearch />
            <input
              type="text"
              placeholder={t('common.search')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="input-field"
            />
          </div>
          {history.length > 0 && (
            <button className="btn-danger" onClick={() => void handleClearAll()}>
              {t('history.clear')}
            </button>
          )}
        </div>
      </div>

      {syncError && <p className="progress-error">{syncError}</p>}

      <div className="history-list">
        <AnimatePresence>
          {filteredHistory.length === 0 ? (
            <motion.div className="empty-state" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
              <p>{t('history.empty')}</p>
            </motion.div>
          ) : (
            filteredHistory.map((item) => (
              <motion.div
                key={item.outputPath}
                layout
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.9 }}
                className="history-item card"
              >
                <div className="history-item-info">
                  <h4>{item.title}</h4>
                  <div className="history-meta">
                    <span className="badge">{formatFileSize(item.fileSize)}</span>
                    <span>{formatDate(item.completedAt)}</span>
                  </div>
                </div>

                <div className="history-item-actions">
                  {item.outputPath && (
                    <button
                      className="btn-secondary"
                      onClick={() => void handleRename(item.id, item.title, item.outputPath)}
                      title={t('history.rename')}
                    >
                      <FiEdit2 />
                    </button>
                  )}
                  {item.outputPath && <SendToMusik key={item.outputPath} outputPath={item.outputPath} compact />}
                  <button
                    className="btn-secondary"
                    onClick={() => handleOpenFile(item.outputPath)}
                    title={t('history.openFile')}
                  >
                    <FiPlay />
                  </button>
                  <button
                    className="btn-secondary"
                    onClick={() => api.triggerDownload(item.outputPath)}
                    title={t('history.download')}
                  >
                    <FiDownload />
                  </button>
                  <button
                    className="btn-ghost text-danger"
                    onClick={() => handleRemove(item.id, item.outputPath)}
                    title={t('history.delete')}
                  >
                    <FiTrash2 />
                  </button>
                </div>
              </motion.div>
            ))
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};
