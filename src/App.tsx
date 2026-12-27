import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { api } from './api/client';
import { DownloadHistory } from './components/DownloadHistory';
import { ExtractWorkspace } from './components/ExtractWorkspace';
import { SettingsPanel } from './components/SettingsPanel';
import { useDownloadStore } from './store/downloadStore';
import { useSettingsStore } from './store/settingsStore';
import type { DownloadProgress } from './types';
import './index.css';
import './App.css';

type PageState = 'home' | 'history' | 'settings';

export default function App() {
  const { t } = useTranslation();
  const [currentPage, setCurrentPage] = useState<PageState>('home');
  const theme = useSettingsStore((s) => s.settings.theme);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const [resolvedTheme, setResolvedTheme] = useState<'dark' | 'light'>(() => {
    if (theme !== 'system') return theme;
    return typeof window.matchMedia === 'function' && !window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'light'
      : 'dark';
  });

  // Resolve dark / light / system theme and react to OS changes when set to 'system'.
  useEffect(() => {
    const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    const apply = () => {
      const resolved: 'dark' | 'light' = theme === 'system' ? (mq?.matches ? 'dark' : 'light') : theme;
      setResolvedTheme(resolved);
      document.documentElement.setAttribute('data-theme', resolved);
    };
    apply();
    if (theme === 'system' && mq) {
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
  }, [theme]);

  // Subscribe once to server SSE events for the lifetime of the app.
  useEffect(() => {
    const { updateTask, completeTask, failTask } = useDownloadStore.getState();
    return api.subscribe({
      onProgress: (taskId, progress: DownloadProgress) => {
        updateTask(taskId, { status: 'downloading', progress });
      },
      onFinished: (event) => {
        if (event.success) {
          completeTask(event.taskId, event.outputPath || '', event.fileSize || 0);
        } else {
          failTask(event.taskId, event.error || 'Unknown error');
        }
      },
      onError: (taskId, error) => {
        failTask(taskId, error || 'Error');
      },
    });
  }, []);

  const isLight = resolvedTheme === 'light';

  return (
    <div className="app-layout">
      <header className="app-header">
        <div className="logo-section">
          <div className="avatar logo-icon">🎙️</div>
          <span className="text-gradient">
            {t('header.title')} <span className="logo-pro">Pro</span>
          </span>
        </div>

        <nav className="nav-tabs">
          <button
            className={`nav-tab ${currentPage === 'home' ? 'active' : ''}`}
            onClick={() => setCurrentPage('home')}
          >
            {t('nav.home')}
          </button>
          <button
            className={`nav-tab ${currentPage === 'history' ? 'active' : ''}`}
            onClick={() => setCurrentPage('history')}
          >
            {t('nav.history')}
          </button>
          <button
            className={`nav-tab ${currentPage === 'settings' ? 'active' : ''}`}
            onClick={() => setCurrentPage('settings')}
          >
            {t('nav.settings')}
          </button>
        </nav>

        <div className="header-right">
          <button
            className="btn-ghost theme-toggle"
            title={t('header.toggleTheme')}
            onClick={() => updateSettings({ theme: isLight ? 'dark' : 'light' })}
          >
            {isLight ? '🌙' : '☀️'}
          </button>
        </div>
      </header>

      <main className="app-body">
        <AnimatePresence mode="wait">
          {currentPage === 'home' && (
            <motion.div
              key="extract"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              style={{ flex: 1, display: 'flex', overflow: 'hidden', height: '100%' }}
            >
              <ExtractWorkspace />
            </motion.div>
          )}

          {currentPage === 'history' && (
            <motion.div
              key="history"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="page-content-scroll"
            >
              <DownloadHistory />
            </motion.div>
          )}

          {currentPage === 'settings' && (
            <motion.div
              key="settings"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="page-content-scroll"
            >
              <SettingsPanel />
            </motion.div>
          )}
        </AnimatePresence>
      </main>
    </div>
  );
}
