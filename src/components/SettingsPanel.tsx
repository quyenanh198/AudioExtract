import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FiCheck, FiSave } from 'react-icons/fi';
import { api } from '../api/client';
import { useSettingsStore } from '../store/settingsStore';
import type { AppSettings } from '../types';
import { SUPPORTED_FORMATS } from '../utils/constants';
import { CookiesSettings } from './CookiesSettings';
import './SettingsPanel.css';

const QUALITY_OPTIONS: Array<{ value: string; labelKey: string }> = [
  { value: '320', labelKey: 'settings.qualityBest' },
  { value: '192', labelKey: 'settings.qualityHigh' },
  { value: '128', labelKey: 'settings.qualityStandard' },
  { value: '64', labelKey: 'settings.qualityLow' },
];

const THEMES: Array<{ value: AppSettings['theme']; labelKey: string }> = [
  { value: 'dark', labelKey: 'settings.themeDark' },
  { value: 'light', labelKey: 'settings.themeLight' },
  { value: 'system', labelKey: 'settings.themeSystem' },
];

export const SettingsPanel: React.FC = () => {
  const { t } = useTranslation();
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const [localSettings, setLocalSettings] = useState<AppSettings>(settings);
  const [isSaved, setIsSaved] = useState(false);
  const [keepDays, setKeepDays] = useState(7);

  useEffect(() => {
    setLocalSettings(settings);
  }, [settings]);

  useEffect(() => {
    api
      .serverStatus()
      .then((status) => {
        if (typeof status.keepDays === 'number' && status.keepDays > 0) setKeepDays(status.keepDays);
      })
      .catch(() => {});
  }, []);

  const handleSave = () => {
    updateSettings(localSettings);
    setIsSaved(true);
    setTimeout(() => setIsSaved(false), 2000);
  };

  const handleLanguageClick = (language: AppSettings['language']) => {
    setLocalSettings((prev) => ({ ...prev, language }));
    updateSettings({ language });
  };

  const handleThemeClick = (theme: AppSettings['theme']) => {
    setLocalSettings((prev) => ({ ...prev, theme }));
    updateSettings({ theme });
  };

  return (
    <div className="settings-panel glass-panel">
      <h3>{t('settings.title')}</h3>

      <div className="settings-form">
        <div className="form-group">
          <label>{t('settings.storageTitle')}</label>
          <p className="settings-hint">{t('settings.serverStorage', { days: keepDays })}</p>
        </div>

        <div className="form-row">
          <div className="form-group">
            <label htmlFor="default-format">{t('settings.defaultFormat')}</label>
            <select
              id="default-format"
              className="input-field select-field"
              value={localSettings.defaultFormat}
              onChange={(e) => setLocalSettings({ ...localSettings, defaultFormat: e.target.value })}
            >
              {SUPPORTED_FORMATS.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label htmlFor="default-quality">{t('settings.defaultQuality')}</label>
            <select
              id="default-quality"
              className="input-field select-field"
              value={localSettings.defaultQuality}
              onChange={(e) => setLocalSettings({ ...localSettings, defaultQuality: e.target.value })}
            >
              {QUALITY_OPTIONS.map((q) => (
                <option key={q.value} value={q.value}>
                  {t(q.labelKey)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="form-row">
          <div className="form-group">
            <label>{t('settings.theme')}</label>
            <div className="segmented-control">
              {THEMES.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  className={`segment ${localSettings.theme === item.value ? 'active' : ''}`}
                  onClick={() => handleThemeClick(item.value)}
                >
                  {t(item.labelKey)}
                </button>
              ))}
            </div>
          </div>

          <div className="form-group">
            <label>{t('settings.language')}</label>
            <div className="segmented-control">
              <button
                type="button"
                className={`segment ${localSettings.language === 'en' ? 'active' : ''}`}
                onClick={() => handleLanguageClick('en')}
              >
                EN
              </button>
              <button
                type="button"
                className={`segment ${localSettings.language === 'vi' ? 'active' : ''}`}
                onClick={() => handleLanguageClick('vi')}
              >
                VI
              </button>
            </div>
          </div>
        </div>

        <div className="form-row">
          <div className="form-group">
            <label htmlFor="concurrent-downloads">{t('settings.concurrent')}</label>
            <input
              id="concurrent-downloads"
              type="number"
              className="input-field"
              min="1"
              max="5"
              value={localSettings.concurrentDownloads}
              onChange={(e) =>
                setLocalSettings({
                  ...localSettings,
                  concurrentDownloads: Math.min(5, Math.max(1, parseInt(e.target.value, 10) || 1)),
                })
              }
            />
          </div>

          <div className="form-group">
            <label htmlFor="max-retries">{t('settings.maxRetries')}</label>
            <input
              id="max-retries"
              type="number"
              className="input-field"
              min="0"
              max="20"
              value={localSettings.maxRetries}
              onChange={(e) =>
                setLocalSettings({
                  ...localSettings,
                  maxRetries: Math.min(20, Math.max(0, parseInt(e.target.value, 10) || 0)),
                })
              }
            />
          </div>
        </div>

        <CookiesSettings />

        <div className="settings-actions">
          <button className="btn-primary" onClick={handleSave}>
            {isSaved ? <FiCheck /> : <FiSave />} {isSaved ? t('common.saved') : t('common.save')}
          </button>
        </div>
      </div>
    </div>
  );
};
